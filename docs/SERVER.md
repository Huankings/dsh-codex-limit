# 何时更新远程服务器

联网插件和服务器独立编号。插件 1.0.0 对应服务端 2.0.2，插件 1.1.0 的托管图表需要服务端 2.0.3 或具备相同能力的版本。2.0.3 兼容旧客户端，沿用原有 v1 设备接口、证书和账本，不需要新公网端口。

验收时先确认服务端本机健康检查版本。再用隔离测试授权检查 5 小时和每周比例、24 小时及 7 天和 30 天历史、不同计量口径、重置后历史与用户隔离。旧服务若只返回整数余额，客户端会提示百分比历史暂不可用。

| 改动 | 发布顺序 |
| --- | --- |
| 样式、文案、图表、本地显示和安装说明 | 仅发布插件，文档单独修订可只推 GitHub |
| 后台页面、限流、管理权限、兼容现有协议的服务端修复 | 先测试服务端，再更新受影响的服务，原插件继续使用 |
| 新增托管字段、推送事件、额度操作和结算协议 | 先部署能同时接收旧请求和新请求的服务端，再发布插件。旧设备升级前保留兼容逻辑 |
| 数据库结构变化 | 写可重复执行的迁移，在副本演练升级和回退，再安排维护窗口 |
| 服务域名、端口或根证书变化 | 先验证新入口，重新生成联网配置和插件。明确通知重新绑定、处理旧账本和待结算请求。普通叶证书续签且根及地址不变时无需重新发包 |

## 一、在维护机准备

服务器源码及运维工具在独立的私有工程 dsh-limit-server。这个公开仓库不包含生产管理端和私钥。下面的命令适用于已有的 Windows Server 单端口部署。维护者应从私有工程取得对应版本的升级包。

```powershell
Set-Location ..\dsh-limit-server
npm.cmd ci
npm.cmd run check
npm.cmd run build
npm.cmd test
npm.cmd run smoke
npm.cmd run test:release
```

1. 为目标版本新建升级目录，更新原版本、目标版本、服务健康检查、文件白名单、旧文件及新文件 SHA256、回退路径和对应的公开证书核验。每个增量包只处理指定的起止版本，升级前核对实际基线，禁止直接重跑旧脚本。
2. API 源文件位于 app/api，管理端构建产物位于 app/dist。数据库脚本放在 app/database。依赖发生变化时生成对应的完整运行时依赖，不要只改 package.json。若仅升级服务端，保留原插件与证书。
3. 在隔离环境用相同安装基线测试升级、错误回退和冷备恢复。升级包应包括 Upgrade.ps1、manifest.json、payload 和 Test-Port.mjs。不得包含生产数据库、设备证明或证书私钥。把升级包哈希通过可信渠道保存。
4. 选择维护时段，提醒用户先完成任务。通过远程桌面把已核验的升级压缩包复制到服务器的独立目录。不要向当前运行目录直接覆盖解压，也不要运行首次安装器。

## 二、服务器端预检和备份

在远程 Windows Server 中打开管理员 PowerShell。现有程序目录为 `D:\DSHLimit`，维护脚本位于 `D:\DCL-Setup`。以下例子先让维护者输入本次升级目录。先逐条运行预检，检查源版本、安装位置、空间、证书、任务和文件哈希。

```powershell
$update = Read-Host '输入本次升级包解压目录完整路径'
$script = Join-Path $update 'Upgrade.ps1'
Get-ScheduledTask -TaskName 'DSHLimit-API','DSHLimit-HTTPS' | Select-Object TaskName,State
Invoke-RestMethod http://127.0.0.1:47821/health
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $script -CheckOnly
```

预检失败时不要停服，先解决版本或文件不匹配。正式更新前需要程序、代理配置、数据库的可恢复备份。若本次升级脚本已包含停机冷备和校验，按该版本流程执行，避免重复停机。若只有数据库备份脚本，可在维护时间单独运行以下命令。它会短暂停止并重启额度 API。

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File D:\DCL-Setup\Backup.ps1
$b = Get-ChildItem 'D:\DSHLimit\backups\database-*.tgz' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
& 'D:\DSHLimit\app\node.exe' 'D:\DCL-Setup\Check-Backup.mjs' $b.FullName
```

确认返回 PASS，并将管理员、套餐、绑定和订单数量与预期核对。校验只在隔离副本中进行。证书目录和私钥另做受保护的加密异机备份，禁止上传到公开仓库。

## 三、执行更新与验收

确认预检通过、备份方案和维护窗口已就绪，再执行匹配当前源版本的脚本。

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $script
Get-ScheduledTask -TaskName 'DSHLimit-API','DSHLimit-HTTPS' | Select-Object TaskName,State
Invoke-RestMethod http://127.0.0.1:47821/health
```

升级脚本应先停入口，再正常停止 API，确认进程退出后冷备并校验，再更新文件，依次启动 API 和 HTTPS。失败时停止继续升级，保留错误和备份。确认两个任务均为 Running，服务器本机健康检查版本为目标版本。通过远程服务器本机浏览器重新登录控制台，核对原套餐、授权、库存和历史记录。

回到维护机，在插件工程运行 `npm.cmd run check:service`，再用配套私有工具对已下载的联网包做公网验收。

```powershell
$v = (Get-Content package.json -Raw | ConvertFrom-Json).version
node ..\dsh-limit-server\deploy\port\Test-Port.mjs --external ".\releases\dsh-codex-limit-$v.tgz"
```

- 公网健康检查应为 200，管理首页与管理接口为 404，未授权的订阅和状态请求为 401。管理端口仅供服务器本机访问。
- 同时验证旧包与新包。用短期测试密钥在隔离配置检查预览、激活、托管、一次模拟调用、通知、单用户免卡重置及解绑。重置不扣卡，累计记录保留。真实模型调用可能产生费用。
- 如果启用了统计，等待一个心跳周期后核对在线人数。关闭统计不会解除授权。

## 四、失败回退

优先使用该次升级包配套的自动回退。如果自动回退失败，先暂停公网任务，在维护窗口中正常停止 API，等待 server.pid 消失。保留故障现场，恢复同一份备份里的程序和配置。没有数据结构变化时，保留最新的在线库。若结构已不兼容，先在隔离环境验证反向迁移或备份恢复，并核对备份之后的结算、密钥撤销与库存变化。不得让两个实例同时打开同一个数据库。恢复后重新走本机与公网验收，再通知用户。
