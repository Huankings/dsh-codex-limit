# 插件开发与测试

## 工程边界

本仓库是联网插件的独立工程。服务端、管理后台、数据库、运维账号与证书私钥在仓库外维护。插件版本从 1.0.0 起，API 路径为 v1。客户端仅为自己的 HTTPS 请求使用包内公开根证书，不向系统证书库写入内容。

| 位置 | 修改内容 |
| --- | --- |
| `src/client.jsx`、`src/styles.css` | 侧栏圆环、菜单、悬浮、设置、计费页和插件停用后的界面清理 |
| `src/authorization.jsx`、`src/management.jsx` | 激活、托管同意、等待退出和服务消息 |
| `src/host.js`、`cordis.patch.yml` | DSH 宿主注册、模型钩子、权限、生命周期 |
| `src/ledger.js`、`src/rules.js` | 本地记账、双周期、卡片、价格及限额执行 |
| `src/history.js`、`src/chart-data.js`、`src/display.js` | 用量归类、历史聚合、金额与 Token 展示 |
| `src/network.js`、`src/license.js`、`src/telemetry.js` | HTTPS 校验、设备授权、推送及自愿统计 |
| `src/managed.js` | 托管时锁定设置、额度预留、结算补偿和明细权限 |
| `src/managed-history.js` | 托管历史百分比、分页游标、按授权与版本缓存、会话与工作区本地关联 |
| `scripts/build.mjs` | 生成 lib/host.js 和 lib/client.js。改源文件后重新构建 |
| `scripts/package.mjs`、`scripts/release-files.mjs`、`scripts/verify.mjs` | 版本、打包白名单、证书与服务标识校验、归档核验 |

## 首次准备

开发建议使用 Node.js 24 LTS、npm 11、Git 和支持 gzip 的 tar。Windows 桌面联调另需 Edge 和对应版本的 DSH。包内没有需要安装的运行时依赖。

```powershell
git clone https://github.com/Huankings/dsh-codex-limit.git
Set-Location .\dsh-codex-limit
npm.cmd ci
npm.cmd test
npm.cmd run build
npm.cmd run verify
```

verify 比对当前版本归档、哈希及源码，适合干净检出和打包后使用。对源码动过手后，应先升版本、打包新版本再核验。使用 npm 11.19.0 和锁定依赖可以另外执行 `npm.cmd run package -- --compare` 核查整包字节。比较失败时应先检查 npm 版本、依赖和换行符。

## 配置隔离

根目录的 `service.json` 仅用于开发测试，origin 为 null，开发接口绑定回环地址。根项目标为 private，以避免把这一配置误发到 npm。正式压缩包由白名单生成，包含编译产物和独立的联网配置，不带开发脚本、测试用户或服务器代码。对外只分发 releases 目录中的联网包。

打包器按以下优先级读取联网配置，只取 origin 与 rootCA 两个公开字段。

1. 环境变量 `DCL_SERVICE_FILE` 指向的已核验旧版联网 tgz 或本地 JSON。
2. 被 Git 忽略的 `.local/service.json`。
3. 当前版本已提交的 releases 归档，用于重复构建。

仓库文本不硬编码生产域名。安装包可以被解压，不能充当保密手段。服务识别码用于发现误配，认证仍依赖 TLS 证书链和主机名。迁移域名或根证书会改变账本与凭据的隔离标识。切换前先处理未结算记录，再规划重新绑定，见 [服务器维护](SERVER.md)。

## 在隔离配置中联调

```powershell
$env:DSH_INSTALL = 'D:\dsh'
npm.cmd run smoke:local
npm.cmd run smoke
npm.cmd run check:service
```

- smoke:local 在临时 DSH_HOME 中安装回环开发包和离线模拟模型，测试圆环、图表、卡片、设置、限额和停用清理。生成的 dist 包只用于本机开发。
- smoke 安装 releases 中的实际联网包，校验安装后文件、界面、服务识别码和域名泄露。测试中拒绝统计，不创建授权。
- check:service 只发一次 HTTPS 健康检查，不提交密钥、对话或心跳。
- 维护者另有同级私有服务端工程时，可先在该工程安装依赖并构建管理端，再运行 `npm.cmd run smoke:server`。它使用临时端口、独立数据库和离线模型，不连接生产库。没有服务端工程也可完成前面三项。
- smoke:registry 在 npm 发布后验证裸包名安装。运行结果应是此次版本且各文件与归档一致。

首次安装或切换包前，先结束生成中的任务并检查结算队列。请勿删除本地账本或直接编辑 DSH 凭据。开发截图、日志和临时配置分别留在 artifacts、.test-home 与 .local，提交前复查 git status。

## 托管计费页的百分比

1. 计费页仅在托管时改用 percentHistory。服务端按授权身份和当前套餐计算每笔消耗相对于单次限额的比例。当前周期已用、预留、剩余与所选日期范围的历史累计分开呈现。重置不删除历史。
2. 查询返回本机请求的关联编号和必要分类数据。只用本机账本关联会话与工作区，其他设备的相关信息合并显示。用量占比按选中查询范围内的消耗合计计算。空时段和无法定价的记录需分别处理。
3. 核对常规文本、悬浮和 aria-label。托管时不允许通过旧统计接口、原始数值选项或导出按钮获取明细。不要改动非托管页的金额及 Token 展示。回归时覆盖四种分组、三种排行、单开与双开、缓存失效和跨页查询。

## 合并前检查

1. 显示格式改变不影响原始价格与 Token 计算。双周期分别重置，免卡重置保留库存和历史。
2. 统计默认等待用户选择，撤回后不再发送。激活不自动开启托管。
3. 托管时不能在本地切换用量详情或发卡。停用插件后所有入口和提示一起消失。
4. 断线暂停新托管请求，恢复后使用原请求编号重试，重复结算不重复计费。
5. 验证导出、截图和错误提示不泄露凭据。不要提交 .npmrc、私人服务配置、数据库、运维包或原始日志。
