# AGENTS.md · dsh-codex-limit 联网版开发交接

本文供第一次接手仓库的开发者和新会话使用。先读「快速定位」和与当前任务相关的章节，再看对应实现和测试。遇到文档与工作树不一致时，先查当前分支、未提交变更、安装来源与实际运行版本，记录差异，保留用户已有修改。

## 1. 快速定位

**项目目标**是在 DeepSeek Harness（DSH）中，让用户自行管理模型预算，也可以自愿接受服务器分配的共享额度。覆盖模型调用拦截、侧栏剩余额度、使用历史、重置卡、可选统计和授权托管。额度属于插件内部预算，不能用它判断供应商账户的实际余额。停用插件或改用其他客户端后，插件无法约束那些请求。

**最关键的目录区别**如下。两个压缩包文件名相同，仅凭文件名无法判断是否联网。

| 路径 | 用途 | 判定方法 |
| --- | --- | --- |
| `src/` | 修改业务代码和界面 | 单元测试直接导入这里的模块 |
| `lib/` | esbuild 输出，由 DSH 加载 | 重新构建生成。不要手改产物 |
| 根目录 `service.json` | 供开发和单测使用，默认 `origin: null` | 回环配置，不含生产地址 |
| `dist/dsh-codex-limit-<版本>.tgz` | 本地开发和隔离联调 | 由 `smoke:local` 或 `smoke:server` 生成，不对外分发 |
| `releases/dsh-codex-limit-<版本>.tgz` | 正式联网包，另附同名 `.sha256` | 由 `npm run package` 生成，必须通过 `npm run verify` |
| `.local/`、`.test-home/`、`artifacts/` | 私人配置、测试配置与截图 | 被 Git 忽略，不进公开提交和发布包 |

### 1.1.0 起的交接重点

1.1.0 的托管图表需要配套服务 2.0.3 或兼容实现。用户已验收隔离预览。上线顺序为先更新服务，再验证候选安装包，最后从相同归档发布 GitHub 和 npm。参考 [1.1.0 归档校验文件](releases/dsh-codex-limit-1.1.0.tgz.sha256)。

- 托管计费页的概览、分析、悬浮、排行榜和无障碍说明只显示百分比。无论套餐明细如何设置，托管期间都要拒绝原始 stats 和 history，隐藏导出。侧栏菜单继续遵循服务端的明细策略。本地自定义模式沿用原有展示。
- [managed-history.js](src/managed-history.js) 用 percentHistory 获取同一授权的结算比例，按当前单次限额折算，跨重置的历史合计允许超过 100%。本期占比以所选时段的用量合计为分母。会话和工作区只在本机关联，不能为分类向服务器上传标题。
- 历史按修订号和绑定缓存。切换授权、断线或重连时，不得把迟到结果展示给另一个用户。保留 [隔离与分页测试](tests/managed-history.test.js)。旧服务未提供 report 时提示服务需要升级，不可用取整后的剩余比例倒推消耗。

### 首发时的可复查记录

| 项目 | 2026-12-22 首发记录 |
| --- | --- |
| 包名与仓库 | [dsh-codex-limit](https://www.npmjs.com/package/dsh-codex-limit) · [Huankings/dsh-codex-limit](https://github.com/Huankings/dsh-codex-limit) |
| 版本线 | 联网版 1.0.0，服务端 2.0.2，设备协议 v1。旧本地项目曾有 2.x 版本，与公开版本线分开 |
| 标签和归档 | [v1.0.0](https://github.com/Huankings/dsh-codex-limit/releases/tag/v1.0.0) · [首发包校验文件](releases/dsh-codex-limit-1.0.0.tgz.sha256) |
| 归档 SHA-256 | `da993005effe2206900b91d48a22b17255b063dbe8ebe27f23435252a8f8aee3` |
| 服务识别码 | `C17485F1`，来自服务地址和规范化公开根证书的组合。只用于核对目标 |
| 已验证环境 | Windows x64，DSH 0.3.0-rc.4，Node 24.21.0，npm 11.19.0，Microsoft Edge |
| 版权 | [LICENSE](LICENSE) 为 All Rights Reserved，npm 元数据为 UNLICENSED。不要擅自更换许可 |

首发验收曾通过 39 项插件单元测试、隔离 DSH 与临时服务端联调、实际联网包界面检查、纯包名安装以及公开标签的干净重建。测试计数会变化。不要将历史通过记录作为当前改动已验证的证据。

### 新会话先做什么

1. 从仓库根目录运行下列只读检查。工作区中若有两个同名工程，用仓库地址、`private`、脚本和目录结构交叉确认。
2. 对照用户本轮意图，分清「只分析」「改源码并测试」「替换本机插件」「公开发布」「维护生产服务」。这些是不同的操作，按明确要求完成。提交源码不会改变正在运行的 DSH 或远程进程。
3. 看[用户说明](README.md)、[版本记录](CHANGELOG.md)和相关测试。开发、发布、运维的完整操作分别见 [DEVELOPMENT.md](docs/DEVELOPMENT.md)、[RELEASE.md](docs/RELEASE.md)、[SERVER.md](docs/SERVER.md)。
4. 记录复现条件，包括宿主版本、插件版本、来源、模式、计量单位、周期和是否允许展示明细。避免记录用户的对话内容、完整激活密钥或令牌。

```powershell
Get-Location
git status --short --branch
git log -3 --oneline
git rev-parse --show-object-format
git tag --list --sort=-version:refname | Select-Object -First 5
node --version
npm.cmd --version
$pkg = Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json
$pkg | Select-Object name,version,private
$pkg.scripts
```

## 2. 架构与代码地图

```text
DSH 客户端插槽  →  React 界面  →  同源 POST /dsh-codex-limit/api
                                            ↓
DSH agent / llm / tools 钩子  →  Monitor 与宿主请求处理
                                 ├─ Ledger + rules       本地 SQLite、周期、卡片与历史
                                 ├─ Managed              托管锁、预留、结算、补偿
                                 │    └─ LicenseClient   授权、设备会话、推送
                                 └─ Telemetry            独立的自愿统计
                                            ↓
                          network.js 固定目标与 HTTPS 校验
                                            ↓
                   私有服务端 v1 设备接口  →  共享额度与持久化
```

### 修改点与联动范围

| 任务 | 先读的文件和符号 | 需要一起检查 |
| --- | --- | --- |
| 注册插件、加载失败、客户端注入 | [package.json](package.json)、[cordis.patch.yml](cordis.patch.yml)、[build.mjs](scripts/build.mjs) | npm 包白名单、DSH 注入模块、构建目标 |
| 限额拦截、模型请求或误停任务 | [host.js](src/host.js) 中的 `apply`、`Monitor.step`、`stream`、`enforce`、`handler` | [ledger.js](src/ledger.js)、[managed.js](src/managed.js)、[ledger.test.js](tests/ledger.test.js) |
| 计价、Token 范围、显示精度 | [rules.js](src/rules.js) 中的 `config`、`price`、`measure`、`amount`、`view` 和 [display.js](src/display.js) | 本地、托管计算来源分开，显示改动只在展示层做 |
| 分析图、区间、占比、分类和排行 | [history.js](src/history.js)、[chart-data.js](src/chart-data.js)、[client.jsx](src/client.jsx) 中的 `Chart`、`Analysis`、`Recent` | [history.test.js](tests/history.test.js)、[chart.test.js](tests/chart.test.js)、[chart.mjs](tests/chart.mjs) |
| 圆环、悬浮气泡、设置、输入锁 | [client.jsx](src/client.jsx) 中的 `Indicator`、`QuotaTooltip`、`WindowCard`、`SettingsForm`、`Dock` 和 [styles.css](src/styles.css) | [indicator.mjs](tests/indicator.mjs)、多窗口、窄侧栏、宿主更新提示 |
| 插件关闭后残留界面 | `createStore`、`mountUI`、客户端 `apply`、宿主 `Monitor.close` | [lifecycle.mjs](tests/lifecycle.mjs)、断线重连、异步迟到响应 |
| 设备授权和连接问题 | [authorization.jsx](src/authorization.jsx)、[license.js](src/license.js)、[network.js](src/network.js) | [license.test.js](tests/license.test.js)、[release.test.js](tests/release.test.js) |
| 托管规则、退出、隐私及重试 | [management.jsx](src/management.jsx)、[managed.js](src/managed.js) 中的 `mode`、`sync`、`snapshot`、`visibleInfo`、`flush` | [managed.test.js](tests/managed.test.js)、[linked.mjs](tests/linked.mjs) 和私有服务端预算模块 |
| 联网人数、统计同意 | [telemetry.js](src/telemetry.js)、客户端 `Notice` 和统计设置 | [telemetry.test.js](tests/telemetry.test.js)、服务端心跳和在线窗口 |

宿主是 Node ESM。客户端使用 DSH 提供的 React 与 ReactDOM，构建时保留为外部依赖。`scripts/build.mjs` 把客户端包装成 DSH 的模块加载格式并内联 CSS。若新增模块、依赖或资源，必须检查 `package.json`、`scripts/release-files.mjs` 和最终解包目录。根目录 npm 清单会在出包时去掉 private、scripts 和 devDependencies。

### 一次模型调用的路径

1. `agent/pre-step` 处理明确的重置指令和当前限制。`tools.guard` 检查工具执行条件。`llm/stream` 把模型、提供方、用途、工作区及轮次关联起来。
2. 本地模式由 `Ledger.begin` 检查预估输入并占用进行中额度，流式生成时更新预估，`finish` 优先使用实际 usage。服务端托管则走 `Managed.stream`。
3. 托管先写待结算记录，再请求 `reserve`。需要更多额度时执行 `extend`，最终以原请求 ID 执行 `settle`。响应丢失后由 `flush` 重试。不要为同一笔重试创建新 ID。
4. 已结束、取消或卸载的请求都要释放本地占用。额度耗尽时，只处理 DSH 管理的相关任务。保留作业归属校验，不能用系统级终止进程代替。
5. 同一条用户消息可能同时产生对话、标题、子智能体等多次模型调用。看起来扣了两次时，先核对请求 ID 和 purpose，再判断是否重复结算。

## 3. 业务规则与不可丢失的行为

### 本地预算和显示

- 新账本默认展示 Pro，额度限制总开关默认关闭，仍记录用量。5 小时和每周均默认按金额计量，上限分别为 5 元和 30 元。免费、Plus、Pro 是本地选择项，不代表真实服务授权。
- 两个周期独立。每周按 168 小时计算。周期从请求开始记时，不能用日历周一替代。窗口代次用于隔离重置前的在途请求，迟到结算不得扣到新周期。任一启用的限制耗尽都要拦截。
- 金额使用整数保存，1 元等于 1,000,000,000 个内部单位。单价按每百万 Token 表达，区分缓存命中、未命中和输出。峰谷判断按北京时间，具体模型别名和节假日以 `rules.js` 为准。
- Token 口径 `all` 统计总量，`miss` 统计未命中输入和输出，`output` 仅统计输出。未知模型价格不能静默当作免费放行金额限制。显示两位小数、K/M 简写、百分比取整不能参与原始计算。
- 圆环双开时上方短弧对应 5 小时，下方长弧对应每周。单开任一周期时使用完整圆环。菜单的悬浮说明要避开指针，图表悬浮同步日期、数值和当前柱高亮，避免原生 title 遮挡。
- 区分 `Ledger.stats` 的滚动统计与 `historyPeriod` 的历史分桶。分析页有 24 小时、7 天和 30 天，按功能、模型、界面、轮次发起方式分组。7 天与 30 天按本地自然日处理。检查空日期、跨月、边界时刻、翻页与不足 0.1% 的占比。本地用量保留窗口为 90 天。

### 激活、托管、统计是独立状态

| 操作 | 实际变化 | 不应顺带发生 |
| --- | --- | --- |
| 自愿参与统计 | 发送随机安装标识、插件版本、DSH 版本和当天是否有模型调用 | 激活、托管、发送聊天正文或模型密钥 |
| 验证密钥 | 获得临时预览，显示套餐、期限和设备名额 | 占用设备、启动试用计时 |
| 确认激活 | 绑定设备并同步授权 | 自动开启统计、自动接受托管 |
| 确认托管 | 使用服务器共享预算、卡片和策略 | 清除本地配置、把本地卡加入服务器库存 |
| 申请退出 | 进入 24 小时等待期，可以撤销 | 立即解除限制 |
| 紧急退出 | 用户输入指定确认词后恢复本地控制，离线情况下稍后同步 | 自动删除设备凭据或密钥 |

- 授权暂停、撤销、到期、解绑与删除具有不同语义。到期或失效按授权配置回退为免费套餐或本地模式，暂停应保持限制。服务器删除密钥后，设备同步时清理绑定并恢复本地模式。试用解绑不恢复已消耗的激活次数。
- 托管策略中 `detailed`、`hoverDetails`、`compactHoverMoney`、`compactHoverTokens` 由服务器决定，缺失时默认关闭。前两项单独控制详细消耗和悬浮详情。收回权限后立即收起已展开的明细，离线缓存同样要过滤。禁止仅靠 CSS 隐藏，检查本机 API、快照、统计、历史与导出。
- 托管期间本地不能改额度、价格、卡片库存、调试模拟或上述展示开关。入口可见性和自愿统计仍由用户决定。可见性更新要覆盖已有密钥，不能把所有套餐修改无差别同步给历史授权。
- 助手代用重置卡默认关闭。仅在已允许、满足限额条件、适用周期剩余不超过 10%、有适用卡且用户本人单独发出明确指令时处理一次。例如 `请使用重置卡` 或 `/额度重置`。拒绝转述、工具输出和重复调用。保持请求去重，不能在低额度时自动用卡。
- 管理员「免卡直接重置」与使用重置卡分开。支持个人、指定套餐和全体，按 5 小时、每周或两者执行。重置不消耗卡片，不清除累计用量。预览名单、二次验证和审计属于服务端职责。

## 4. 数据、网络和权限边界

### 宿主与数据

- 界面通过同源 `POST /dsh-codex-limit/api` 请求宿主，使用 JSON 和 `x-dsh-limit: 1`。宿主注册路由要求认证，并检查 owner 身份。面板操作必须由宿主再次校验，不能信任前端传来的权限、套餐或余额。
- `apply` 通过延迟注入等待 DSH 的 `credentials` 服务。设备证明交给 DSH 凭据服务保存，短期令牌和预览票据留在宿主内存里。不要将它们传给界面、写入 SQLite 或放入测试输出。
- 数据根目录按 `DSH_HOME` 解析，缺省使用当前用户的 `.dsh`。回环账本为 `dsh-codex-limit/ledger.sqlite`，联网账本在 `dsh-codex-limit/remote/<scopeId>/ledger.sqlite`。`scopeId` 由服务目标和规范化证书计算。八位识别码仅用于显示，不能直接当作目录名或认证依据。
- SQLite 使用 WAL。`state` 保存配置和窗口，`usage` 与 `usage_meta` 保存消耗和分类，`cards`、`history`、`blocks`、`commands` 分别负责库存、操作历史、拦截与指令去重。`telemetry` 保存选择与安装标识，`managed_view` 保存托管状态，`settlements` 保存待结算请求。
- 账本初始化时清理超过 90 天的使用记录、365 天的操作历史、30 天的拦截和过期卡。排查数据时优先只读打开副本。直接实例化 `Ledger` 会执行建表与清理。
- 托管缓存用于记录约束，不能作为离线放行依据。未同步时暂停新调用。流式生成不得超出有效预留。托管调用可以进入本地分析历史，但不得再扣本地周期额度。修改计量时同时测试中断、重试、过期和跨重置的迟到响应。

### 服务协议

| 入口 | 作用 | 回归时关注 |
| --- | --- | --- |
| `GET /health` | 公网只给健康状态 | HTTPS 校验成功且返回 `{"ok":true}`。它不能单独证明托管能正常结算 |
| `POST /api/v1/heartbeat` | 自愿统计 | 未选择或已拒绝时不发送。允许后通常每 52～58 秒一次，当天首次模型活动可额外更新。统计在线窗口为 90 秒 |
| `POST /api/v1/license/preview`、`activate` | 预览及绑定 | 预览有效期约 5 分钟。激活响应丢失后可以用设备证明恢复，不要重复分配名额 |
| `POST /api/v1/license/session`、`status`、`release` | 换取会话、核对状态、解绑 | 401 优先检查会话更新及绑定。托管期间先处理退出 |
| `POST /api/v1/license/quota` | 托管、预留、追加、结算、重置 | 同一请求 ID 的重复结算不重复扣费。共享账户并发时不能超出预算 |
| `GET /api/v1/changes` | 已认证的 SSE 变更通知 | 推送只提示重新同步，不执行远程代码。正常连接时约 150 秒核对一次，断开后约 30 秒轮询，期限临近可提前同步。持续错误按退避策略处理 |

- 服务端可见的模型数据限定在结算所需的模型与提供方标识、请求标识、预估和实际用量等信息。不要向额度服务传递聊天正文、文件内容、模型 API Key 或本地会话标题。安装统计、授权用户数和托管设备数的口径不同。
- 正式包固定 HTTPS 目标，校验证书链和主机名。只在该连接使用自带公开根证书。保留 TLS 校验，不向系统信任库安装证书。公网管理首页和管理 API 应返回 404，未授权的设备订阅和状态请求应返回 401。
- 日常界面、错误提示、开发文档、截图和日志不展示真实域名。联网版压缩包需要 `service.json`，下载者解压后能看到目标地址和公开证书。地址的低可见性不能代替限流和权限校验。私钥、后台程序、数据库、登录凭据及生产运维脚本均不得加入公开仓库。
- 宿主状态刷新与外网同步是两条不同的路径。排查网络开销时先确定调用目标，避免把界面的本机轮询次数算作远程请求。收到 429 时应遵守 Retry-After，不要用高频重试掩盖故障。

### 插件停用与宿主更新

`mountUI` 挂载主页面、侧边栏、设置、提示和输入区。`ctx.effect` 清理插槽、样式、监听器和计时器。多窗口利用 `pluginChanges`、`BroadcastChannel` 和插件管理器状态同步。路由返回 404、405 或 410 时界面有卸载兜底。新增组件要纳入同一生命周期，包括 portal、异步请求和迟到响应。再次启用时应只出现一份入口，不能遗留输入锁。

## 5. 开发与验收

以下命令从本仓库根目录执行。Node 引擎下限见 [package.json](package.json)，建议开发统一使用 Node 24、npm 11 和系统 tar。Windows 用 `npm.cmd` 可避免 PowerShell 选到同名脚本。每个步骤检查退出码，失败时保留错误并先诊断。

### A. 先做本机验证

干净检出或锁文件变化后安装依赖。已有完整依赖时可跳过 `npm.cmd ci`，该命令会重建 node_modules。

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
```

`npm.cmd test` 只运行 `tests/*.test.js`。浏览器、真实 DSH 加载和服务端联调需要另行测试。按改动范围选用下表。

| 命令 | 运行对象和前置条件 | 通过标准 |
| --- | --- | --- |
| `npm.cmd run smoke:local` | Windows、Edge、DSH。临时 Web 配置和离线模型，自动构建开发包 | 额度、图表、卡片、流式中止、界面清理通过 |
| `npm.cmd run smoke:server` | 同上，另需相邻的私有服务端已安装依赖、构建管理端 | 临时服务和隔离数据库通过授权、托管、推送、重置和撤销测试 |
| `npm.cmd run verify` | 当前版本的源码、lib、联网包及校验文件 | 文件白名单、归档哈希、服务标识、构建内容和敏感内容检查通过 |
| `npm.cmd run package -- --compare` | 已有同版本正式包和匹配的构建环境 | 重新打包的字节与存档相同，不覆盖存档 |
| `npm.cmd run smoke` | 实际 releases 联网包、DSH 和 Edge | 在新配置离线装包，逐文件核验，确认主要界面和本机状态不显示域名。测试选择不参与，不占用真实授权 |
| `npm.cmd run check:service` | 已有联网包，允许访问目标服务 | 先验证归档，再用专用公开证书请求健康检查，无需登录 |
| `npm.cmd run smoke:registry` | 已完成 npm 发布，注册表可见目标版本 | 在干净的 DSH 配置中只用包名安装，核对版本、每个文件和界面 |

运行 `scripts/smoke.mjs` 前，可将 `DSH_INSTALL` 设为本机包含 `DeepSeek Harness.exe` 的安装目录。测试模型 `Local Test Flash` 来自 `tests/fake-provider.js`。一条模拟对话和自动标题都运行时可产生两笔各 1,500 Token 的记录。不要在真实用户配置里批量生成测试数据。

需要覆盖客户端无法热更新的场景时，先运行一次 `smoke:server` 生成开发包，再执行下列命令。

```powershell
node scripts/smoke.mjs --with-server --no-client-hmr
```

### B. 准备下一版

**先保存上一版的已核验联网包路径，再升级版本。** 打包配置优先级为 `DCL_SERVICE_FILE`、`.local/service.json`、当前版本的 releases 归档。干净克隆后通常没有 .local，升版本后新归档也尚不存在，容易在这里误用开发包。下面示例只准备补丁版本，按用户要求选择版本号。

```powershell
$old = (Get-Content -LiteralPath .\package.json -Raw | ConvertFrom-Json).version
$archive = (Resolve-Path -LiteralPath ".\releases\dsh-codex-limit-$old.tgz").Path
$expected = ((Get-Content -LiteralPath "$archive.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) { throw '旧版归档校验失败' }
$env:DCL_SERVICE_FILE = $archive
npm.cmd version patch --no-git-tag-version
```

先完成代码、测试、README 和 CHANGELOG 的修改，再执行下列命令。若版本已按本轮目标改好，不要重复升版。

```powershell
npm.cmd test
npm.cmd run package
npm.cmd run verify
npm.cmd run smoke
```

- 开发清单中的 `private: true` 可以防止把根目录误发到 npm。不要为了发布而改成 false。只能发布核验后的正式 tgz。
- 归档包含 README、CHANGELOG、LICENSE、图标、注册清单、宿主与客户端产物、src 下的 JS、运行清单及联网配置。`AGENTS.md`、`docs/` 和测试脚本不在归档内。仅更新这些文件通常无需升版或重新发布。
- `verify` 比较当前源码与归档。即使只改了会被打进归档的 README 或 CHANGELOG，也会产生差异。修改开发中的源码后先用单测和开发包验证，再按版本流程生成新归档。不要覆盖旧包或为了让 CI 通过而移除校验。
- `.github/workflows/release.yml` 在已有归档时也会对分支或拉取请求运行校验。当前归档与源码需配套。脚本中的服务标识固定为首发目标，迁移时必须有明确的地址、根证书、授权和账本迁移方案。

### C. 发布和替换

完整命令在 [RELEASE.md](docs/RELEASE.md)。发布前确认本轮确实需要对外发布。只更新文档、整理源码或本机测试不需要触发 npm 发布。

1. 复查 `git status`、`git diff --cached --stat`、`git diff --cached --check` 和 tgz 文件列表，保留现有许可。将源码、锁文件、版本归档和校验文件放入同一个发布提交。
2. 推送 main 和匹配 `package.json` 版本的 `vX.Y.Z` 标签。GitHub Actions 自动跑单测、构建与校验，再核对标签归档，创建缺失的 Release 并附上安装包和哈希。该工作流不发布 npm。
3. 对同一个 tgz 先做发布预演，再通过维护者完成双重验证的 npm 账号发布。核对 latest、完整性和纯包名安装。不要把密码、访问令牌或一次性验证码记录在仓库、命令示例和聊天中。
4. 用户要替换本机版本时，先备份配置、锁文件和正确作用域的 SQLite 一致快照。等在途请求及待结算处理完，再用 DSH 插件管理器安装。优先刷新并只热切换本插件。若确实需要重启 DSH，提前告知影响。
5. 完成后分别记录 Git 提交与标签、Release 附件、npm 版本、桌面实际依赖、界面识别码、服务端是否更新。不要以其中一项成功推断其余项也已完成。

## 6. 服务端协作和常见故障

公开仓库可以独立构建插件。只有运行 `smoke:server` 等跨端联调时才需要配套的私有服务端工程。遇到以下变更按影响范围处理。

| 变更 | 对应服务端 | 交付顺序 |
| --- | --- | --- |
| 样式、图表、侧栏、金额格式、本地缓存 | 一般不涉及服务器 | 验证插件，按需更新桌面或发布 |
| 新的托管设置、价格、权限字段 | 授权、预算和套餐管理 | 先兼容旧请求、明确缺省值，再上线服务端和新插件 |
| 重置、卡片、公告和批量操作 | 批量操作、预算和审计记录 | 先用隔离用户验证名单、重试、幂等与审计，再安排维护 |
| 认证、心跳、限流、在线统计 | 请求校验、访问控制和设备统计 | 检查管理员与设备接口隔离及正常结算容量，避免在生产做压力测试 |
| 持久化结构或反向代理 | 数据迁移和部署配置 | 演练迁移、冷备和回退，安排维护窗口，按 [SERVER.md](docs/SERVER.md) 操作 |

服务端由维护者单独部署。升级前确认备份可恢复，保留原配置与证书。按对应版本的私有运维手册操作，切勿用首次安装脚本覆盖运行目录。维护期间需要用户登录或改密时，先暂停屏幕捕获。

### 从症状开始排查

| 症状 | 先检查 | 下一步 |
| --- | --- | --- |
| 装上后显示「本机额度服务」 | 安装来源是 dist、源码目录还是 releases | 用已核验的联网归档替换，检查服务识别码 |
| 文件已更新，界面仍旧 | DSH 活跃配置、插件开关、客户端缓存和窗口数 | 刷新列表，单独关闭再启用本插件，确认旧入口完全卸载 |
| 账单和卡片像是清空了 | 当前作用域、原账本是否存在、是否切换托管 | 只读比对两个账本。未经核实不要搬迁数据库或合并库存 |
| 有授权用户，概览在线数仍为零 | 是否选择参与统计、最近心跳、90 秒在线口径 | 区分安装实例、设备绑定和托管人数，不代替用户开启统计 |
| 密钥有效但无法发起调用 | 暂停、到期回退、任一周期耗尽、未知模型价格、待结算、TLS | 检查服务健康和同步授权，再检查对应用户的用量与记录 |
| 统计或明细不显示 | 当前托管策略、离线状态和服务端授权 | 同时验证 UI、本机接口与导出权限，保留默认关闭行为 |
| 新版在 npm 搜不到 | 核对包名、发布账号、版本、latest 与镜像 | 首发曾短暂返回 `0.0.0-stage`。先核对远端处理状态，不要重复上传或安装占位包 |
| DSH 安装到旧版本 | 检查当前配置固定的版本、镜像缓存和 pnpm 的发布时间策略 | 优先等同步、使用明确版本或已校验的 tgz，保留全局供应链保护 |
| CI 在 git checkout 阶段退出 128 | 该仓库使用 SHA-256 对象格式 | 保留已支持该格式的检出组件，查看失败步骤。不要因此重建仓库或移动发布标签 |
| 普通浏览器提示证书不受信任 | 该服务使用插件专用公开根证书 | 用 `check:service` 验证实际插件链路，不关闭 TLS 验证或修改系统信任 |

## 7. 新会话结束时如何交接

面向用户使用中文，区分「已在源码修改」「已在隔离环境通过」「已替换桌面」「已公开发布」「已更新服务端」。只报告有证据支持的结论。写出与本轮有关的限制、仍需完成的人工步骤和可回退位置。

可直接沿用下面的交接提纲，省略不适用项。

- **目标与范围**　要解决哪个问题，涉及哪些工程，哪些环境维持原样。
- **实际改动**　入口文件、数据或协议兼容性、默认值变化。
- **版本与状态**　源码分支和提交、发布包版本及 SHA-256、GitHub 和 npm 状态、桌面运行版本、服务端版本。
- **验证证据**　运行过的命令、通过数量、实际 UI 或 API 结果、没测的分支及原因。
- **用户数据**　是否备份、备份位置、是否发生授权、统计、库存或真实模型费用变化。
- **接手点**　仍未解决的具体问题、下一条安全的检查命令、失败时回退方法。

重要默认值、版本基线、构建脚本或维护流程变化后，按实际范围同步更新本文与 docs。公开交接只保留可公开的信息。本机目录、账户、真实服务地址、用户记录和生产备份位置留在私有维护资料中。
