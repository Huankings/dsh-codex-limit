# 发布与更新流程

GitHub 保存源码、版本标签和可下载归档。DSH 输入纯包名时通过 npm 注册表查询 latest。两处使用同一个归档，分开检查发布结果。

## 1. 准备新版本

以下以补丁更新为例。先完成修改、更新 CHANGELOG.md 和 README.md，并确保新版本号没有发布过。发布新功能时可将示例里的 patch 改为 minor。不要覆盖已经发布的 tgz。

```powershell
git status --short
git pull --ff-only
npm.cmd ci
$old = (Get-Content package.json -Raw | ConvertFrom-Json).version
$env:DCL_SERVICE_FILE = (Resolve-Path ".\releases\dsh-codex-limit-$old.tgz").Path
if ((Get-FileHash -LiteralPath $env:DCL_SERVICE_FILE).Hash -ne ((Get-Content "$env:DCL_SERVICE_FILE.sha256") -split ' ')[0]) { throw '旧包校验失败' }
npm.cmd version patch --no-git-tag-version
$v = (Get-Content package.json -Raw | ConvertFrom-Json).version
$pkg = ".\releases\dsh-codex-limit-$v.tgz"
npm.cmd test
npm.cmd run package
npm.cmd run verify
npm.cmd run smoke
npm.cmd run check:service
```

在 PowerShell 中每一步检查退出码，失败时先停下排查。若同时修改接口、服务端策略或计费逻辑，先按 [远程维护文档](SERVER.md) 完成向后兼容的服务器更新和联调。

## 2. 审核归档

```powershell
tar.exe -tzf $pkg
Get-FileHash $pkg -Algorithm SHA256
npm.cmd publish $pkg --dry-run --ignore-scripts --access public --tag latest --registry=https://registry.npmjs.org/
git add src scripts tests docs README.md CHANGELOG.md package.json package-lock.json $pkg "$pkg.sha256"
git diff --cached --stat
git diff --cached --check
```

检查实际变更列表，按需添加图标、工作流或清单。严禁把服务器文件、密钥、私钥、截图缓存或用户数据加入提交。安装包包含联网目标和公开证书，任何下载者均可检查。

## 3. 发布 GitHub

```powershell
git commit -m "Release dsh-codex-limit v$v"
git tag -a "v$v" -m "dsh-codex-limit v$v"
git push --atomic origin main "v$v"
git ls-remote origin refs/heads/main "refs/tags/v$v"
```

使用普通快进推送。若远端已经更新，先整合其变更并重新验证。标签与归档版本必须一致。推送 v 开头的正式标签后，仓库的 GitHub Actions 会核对归档并尝试创建带附件的 Release。若 Actions 未启用，可从仓库的 releases 目录直接下载，或在有发布权限的维护机上用 GitHub CLI 手工创建。

```powershell
gh release create "v$v" $pkg "$pkg.sha256" --verify-tag --title "dsh-codex-limit v$v" --notes-file CHANGELOG.md
```

## 4. 发布 npm 并验收

在维护者自己的终端登录及完成双重验证，不把令牌、一次性验证码、恢复码写进命令文件或仓库。请明确发布已经核验的 tgz，不能在项目根目录直接运行裸 npm publish。

```powershell
npm.cmd whoami --registry=https://registry.npmjs.org/
npm.cmd publish $pkg --access public --tag latest --ignore-scripts --auth-type=web --registry=https://registry.npmjs.org/
npm.cmd view dsh-codex-limit version dist.integrity --prefer-online --registry=https://registry.npmjs.org/
npm.cmd run smoke:registry
```

若提示未登录，先运行 `npm.cmd login --auth-type=web --registry=https://registry.npmjs.org/`。若收到 E403，检查发布账户、包名归属和双重验证。发布超时后先查远端版本及完整性，不要立刻重复上传。

安装验收从全新配置开始。DSH → 插件 → 添加插件，输入 `dsh-codex-limit`。核对版本、服务识别码和启用状态。新版本同步至镜像可能需要时间，pnpm 也可能对新发布版本设有等待期。可在提示允许时指定确切版本或选择已核对哈希的 tgz，不要全局关闭供应链保护。

## 5. 回退

用户先停用插件，保留账本，安装上一份已核验的联网包。首版之前没有公开的旧版本时，暂停分发，修复后使用新的补丁版本号。已有可用旧版本时，维护者可将 npm 的 latest 指回已验证版本，并在发布说明中写明影响范围。已安装用户仍需自行切换版本。数据库和服务端应独立决定是否回退。

参考 [npm 发布说明](https://docs.npmjs.com/cli/v11/commands/npm-publish/)、[npm 双重验证](https://docs.npmjs.com/configuring-two-factor-authentication/) 和 [GitHub Release](https://cli.github.com/manual/gh_release_create)。
