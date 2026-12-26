# 参与开发 · Contributing to ChatGPT accounts for DSH

[中文说明](README.md) · [English guide](locale/detail.en.md)

## 从源码打包 · Build from source

在仓库根目录使用 Node.js 24 和 npm 11。源码为可直接加载的 ESM 模块，打包前无需安装依赖。先检查清单，再生成本地包。

Run from the repository root with Node.js 24 and npm 11. The ESM sources need no compilation or dependency installation to pack. Review the dry run before creating the archive.

```sh
npm pack --offline --ignore-scripts --dry-run
npm pack --offline --ignore-scripts
```

npm 按内部包 ID 生成 `dsh-chatgpt-accounts-<version>.tgz`，可直接在 DSH 里添加。安装时 DSH 会获取依赖。保留 `package.json`、Cordis 补丁和客户端中的稳定 ID，确保旧安装可以升级。

Install the generated `dsh-chatgpt-accounts-<version>.tgz` in DSH. DSH fetches dependencies at installation. Keep the existing package, Cordis and client identifiers stable for upgrades.

## 离线测试 · Offline tests

完整测试需要匹配版本的 DSH 运行库，单独执行 `npm install` 无法提供这些宿主模块。以下命令适用于 Windows x64、Node.js 24 与 DSH 0.4.0-alpha.1。请从仓库根目录新开 PowerShell 窗口，使用独立的测试数据目录。测试使用模拟登录、模型和图片，无需真实账号。

The tests need a matching DSH runtime with its host modules. Use a fresh PowerShell session at the repository root. These commands target Windows x64, Node.js 24 and DSH 0.4.0-alpha.1. Tests use mock accounts and responses. Keep all data separate from your normal profile.

**1. 准备隔离目录 · Prepare an isolated directory**

```powershell
$lab = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('dsh-test-' + [guid]::NewGuid().ToString('N')))).FullName
$env:DSH_HOME = $env:DSH_TEST_DATA = $env:TEMP = $env:TMP = $env:TMPDIR = $lab
$env:DSH_TEST_CHILD_NODE = (Get-Command node.exe).Source
$env:NODE_DISABLE_COMPILE_CACHE = '1'
Remove-Item Env:DSH_PROFILE,Env:DSH_PROFILE_DIR -ErrorAction SilentlyContinue
```

**2A. 使用桌面版运行库 · Desktop runtime**

输入本机可信的 DSH 可执行文件路径。Electron 的 Node 模式可以直接读取 `app.asar` 内的运行库。普通 Node.js 用于测试的子进程。

Provide the path to your trusted DSH executable. Electron in Node mode can load modules from `app.asar`. A separate Node.js installation runs the child processes.

```powershell
$exe = (Resolve-Path -LiteralPath (Read-Host 'DSH executable')).Path
$env:DSH_TEST_RUNTIME = Join-Path (Split-Path -Parent $exe) 'resources/app.asar/dsh'
$env:ELECTRON_RUN_AS_NODE = '1'
& $exe --import './Tests 测试/runtime.mjs' --test --test-timeout=20000 './Tests 测试/*.test.mjs' | Out-Host
if ($LASTEXITCODE) { throw 'Tests failed' }
```

**2B. 或使用解包运行库 · Alternative for an unpacked runtime**

已解包的运行库根目录应包含 `package.json`、`node_modules/@deepseek-ai` 以及同版运行依赖。完成第 1 步后，可以改用下列命令。

If your unpacked runtime contains `package.json`, `node_modules/@deepseek-ai` and the matching dependencies, use this block after step 1 instead of step 2A.

```powershell
$env:DSH_TEST_RUNTIME = (Resolve-Path -LiteralPath (Read-Host 'Unpacked DSH runtime directory')).Path
npm.cmd test
```

## 提交前 · Before submitting

- 改动用户操作或数据流时，请同步更新中英文说明。Keep both user guides current when changing behavior or data handling.
- 新增运行文件时，更新 `package.json` 的 `files` 清单，检查 `npm pack --dry-run` 的输出。Review the package contents separately from Git’s ignore rules.
- 用 `git diff --cached --check` 检查暂存内容。首次提交前检查本机 Git 作者姓名和邮箱是否适合公开。Check your staged changes and public Git author identity.
- 只用虚构账号和模拟数据复现问题。请勿在公开 Issue、补丁或截图中包含授权链接、回调参数、凭据、真实会话或原始日志。Use fictional data and review diagnostics before sharing. Keep security reports containing private data out of public issues.
