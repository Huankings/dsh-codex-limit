# Codex 额度管理 · DSH 联网版

为 DeepSeek Harness 提供 5 小时和每周限额、用量分析与可选的服务器托管。包名为 `dsh-codex-limit`，联网版从 **1.0.0** 开始独立发布。此前的本机测试版本使用另一套版本号。

## 安装

在 **DSH → 插件 → 添加插件** 的安装来源中输入以下包名并启用。按名称安装使用 npm 注册表。如果当前镜像还没有这个版本，可以从 [releases 目录](https://github.com/Huankings/dsh-codex-limit/tree/main/releases) 下载对应版本的 `.tgz` 和 `.sha256`，核对哈希后直接选择本地压缩包，无需解压。

```text
dsh-codex-limit
```

使用已加入 PATH 的 DSH CLI 也可以安装。

```powershell
dsh plugin --profile desktop add dsh-codex-limit
```

已验证的运行环境为 Windows x64 和 DeepSeek Harness 0.3.0-rc.4。请在重要任务完成后再更新。原测试版 2.x 与本包使用同一插件 ID。若管理器按版本号判断为降级，请明确选择当前联网包。在原配置里切换到同一服务会沿用其账本和已有授权，本机版使用单独的账本。

## 开始使用

1. 在「设置 → Codex 额度管理」选择金额或 Token 计量，设置限额和提醒。只开一个周期时显示整环，同时开启时上段表示 5 小时，下段表示每周。
2. 在「使用情况和计费」查看概览及按功能、模型、界面或轮次发起方式分组的 7 天和 30 天用量。金额为插件估算，实际计费以模型提供方为准。
3. 如需联网授权，打开「套餐授权」，核对 **远程额度服务 · C17485F1**，输入管理员私下提供的密钥。验证和激活后，仍需单独确认才会开启托管。
4. 托管期间，服务器管理额度、重置卡及用量详情的可见性。断线时暂停新托管调用，恢复后补交未完成的结算。可以按界面提示申请退出或紧急退出。插件不会修改模型服务商的账户余额。

## 数据与隐私

- 参与统计由用户选择。开启后约每分钟上报随机安装标识、插件与宿主版本、当天是否调用过模型。关闭后停止上报。关闭统计不会关闭已经同意的授权和托管。
- 激活会提交密钥及设备绑定信息。托管请求会发送设备授权、模型和提供方标识、请求编号、估算及实际 Token 数。额度服务不接收对话正文、文件内容或模型 API Key。
- 联网包的 `service.json` 含固定的 HTTPS 目标和公开根证书。识别码供核对服务使用。证书验证只在插件连接内生效，无需安装系统根证书。请通过可信渠道核对包来源，勿公开密钥、凭据、数据目录或带敏感内容的截图。
- 局部展示、限额和自愿托管是使用管理工具。其他客户端和被停用的插件不受本插件约束。

## 开发与维护

- [开发指南](https://github.com/Huankings/dsh-codex-limit/blob/main/docs/DEVELOPMENT.md)
- [版本发布、按名称安装与回退](https://github.com/Huankings/dsh-codex-limit/blob/main/docs/RELEASE.md)
- [远程服务同步及验收](https://github.com/Huankings/dsh-codex-limit/blob/main/docs/SERVER.md)
- [版本记录](https://github.com/Huankings/dsh-codex-limit/blob/main/CHANGELOG.md)

仓库包含插件源码及对应安装包。开发配置只用于本机测试。发布包在独立目录生成，服务器工程和运维凭据单独管理。

版权归 Huankings 所有，保留所有权利。详见 [LICENSE](https://github.com/Huankings/dsh-codex-limit/blob/main/LICENSE)。
