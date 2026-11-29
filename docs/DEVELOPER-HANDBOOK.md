# zhulightApk 开发者开发手册

> 适用代码版本：`app/package.json` 中的 `version: 0.1.0`（本文与当前仓库源码同步校对）。
> 面向读者：想改核心代码、写适配插件、做构建与发版的人。
> 许可：MIT，`Copyright (c) 2026 ApkStart contributors`（上游 ApkStart 的裁剪重做版）。
>
> 阅读约定：本文中凡是写「见源码 `xxx.js`」的地方，表示该行为由源码决定、且可能随代码演进；
> 命令、IPC 名、状态名、错误码均直接抄自源码，不要凭记忆改写。

## 目录

- [1. 概述与边界](#1-概述与边界)
- [2. 技术栈与运行环境](#2-技术栈与运行环境)
- [3. 仓库结构与模块职责](#3-仓库结构与模块职责)
- [4. 本地开发](#4-本地开发)
- [5. 启动流程与状态机](#5-启动流程与状态机)
- [6. IPC 与前后端边界](#6-ipc-与前后端边界)
- [7. 数据目录与便携化](#7-数据目录与便携化)
- [8. 插件系统](#8-插件系统)
- [9. 构建与打包](#9-构建与打包)
- [10. 自检与测试](#10-自检与测试)
- [11. 编码约定](#11-编码约定)
- [12. 发布流程](#12-发布流程)
- [13. 常见坑与排障](#13-常见坑与排障)
- [14. 贡献指引](#14-贡献指引)
- [附录 A. 关键文件索引](#附录-a-关键文件索引)
- [附录 B. 命令速查](#附录-b-命令速查)
- [附录 C. 文档与源码不一致清单](#附录-c-文档与源码不一致清单)

---

## 1. 概述与边界

zhulightApk 是 Windows 上的 Android **启动器**：双击进入 Android 桌面，把 APK 拖进窗口即安装。
它由「Electron 外壳 + 内置 Google Android Emulator 运行时」组成，外壳刻意做得很薄。

### 1.1 它能做什么

| 能力 | 实现位置 |
|---|---|
| 双击启动 → 自动检查环境 → 拉起 Android 引擎 → 进桌面 | `app/src/core/bootstrap.js` + `app/src/core/engine.js` |
| 拖入 `.apk` / `.xapk` / `.apks` 安装 | `app/src/main.js`（`action:saveDroppedFile`）+ `app/src/core/installer-lite.js` |
| `--launch <包名>` 直接打开指定应用 | `app/src/main.js`（`parseArgs`）+ `bootstrap.launch()` |
| 状态页：阶段条、检查项、错误码、插件面板、性能/硬件面板、关于与卸载 | `app/src/ui/status.html|js|css` |
| 声明式适配插件（JSON，不含可执行代码） | `app/plugins/` + `app/src/core/plugin-manager.js` |
| 按键映射（键盘/鼠标钩子 → adb input） | `app/src/core/input.js`、`keymap-engine.js`、`keymap-store.js` |
| 便携化：程序 + 数据 + 运行时全在一个文件夹 | `app/src/core/store.js` |
| 便携版自卸载（删整个包） | `app/src/core/uninstall.js` |

### 1.2 它明确**不做**什么

| 不做 | 原因 / 证据 |
|---|---|
| 不重写模拟器内核 | 直接托管 Google 官方 emulator（`app/src/core/emulator.js` 头部注释）；本项目只负责编排 |
| 不保证 QQ / 微信等大型应用可运行 | ARM 转译兼容性有限，README「常见问题」明确「只保证启动器 + 装 APK 这条链路」 |
| 不做图形化管理器 | 没有应用网格、没有九类设置页、没有应用级窗口；主进程头部注释写明「不负责：应用管理、完整设置页、应用级窗口、在线更新」 |
| 不做在线更新 | `sources.js` 只服务运行时组件下载，不含版本更新链 |
| 不做蓝牙直通 | 架构上不可能，见 `docs/BLUETOOTH-LIMITATION.md` |
| 不注册 `.apk` 文件关联 / 不生成应用桌面快捷方式 | `docs/ARCH-A-LAUNCH-FLOW.md`「不做的事」 |
| 不让插件执行代码/命令 | 插件是 JSON + 白名单参数，见 `docs/PLUGIN-SPEC.md` |
| 不把 Android 画面嵌进壳窗口 | 默认由模拟器原生窗口承载画面（`store.DEFAULT_SETTINGS.display.windowEmbed = false`；嵌入模式仅作为可选设置保留） |

一句话边界：**外壳只做「检查—启动—安装—状态展示—适配」这五件事，Android 内部的画面、音频、输入语义交给模拟器。**

---

## 2. 技术栈与运行环境

### 2.1 技术栈

| 项 | 值 | 来源 |
|---|---|---|
| 运行时外壳 | Electron `^33.4.11` | `app/package.json` devDependencies |
| 语言/模块体系 | Node.js CommonJS（`require`），`'use strict'`，无 TypeScript、无打包器 | 全部源码 |
| Node 版本要求 | `>=20` | `app/package.json` `engines.node` |
| 目标平台 | `win32`（x64） | `app/package.json` `os: ["win32"]` |
| 生产依赖 | 仅 `@napi-rs/lzma ^1.5.3`（解压 `.img.xz` 系统镜像） | `app/package.json` + `app/src/core/provision.js` |
| 构建工具 | `electron-builder ^26.18.0`（可选 NSIS 安装包）、自研 `app/build/pack.js`（主用便携包） | `app/package.json` scripts |
| 包管理器 | pnpm（仓库带 `app/pnpm-lock.yaml`） | `app/pnpm-lock.yaml` |
| 运行时引擎 | Google Android Emulator（首次启动由 `provision.js` 从官方源下载，不随仓库分发） | `docs/NOTICE.md` |

### 2.2 「零第三方依赖」原则

- 核心逻辑只用 Node 内置模块（`fs` / `path` / `child_process` / `http` / `zlib` / `crypto` 等）。
- 唯一的运行时依赖是 `@napi-rs/lzma`，用于把压缩系统镜像展开；漏打它会导致开机即失败（`build/pack.js` 的第 5 步专门处理）。
- 新增依赖的成本很高：要同时改 `app/build/pack.js`（依赖复制）和 `app/electron-builder.yml`（`files` 白名单），
  还会破坏「随手 clone 就能读完全部代码」的定位。**能用内置模块写的，不要引包。**

### 2.3 机器要求（面向最终用户）

| 项 | 要求 | 对应错误码 |
|---|---|---|
| Windows | 10 build 19041（2004）及以上 / 11，x64 | `E1103` |
| 虚拟化 | 需要 WHPX / Hyper-V（BIOS 开 VT-x / AMD-V）；不可用时只能软件模拟 | `E2201`~`E2203` |
| 内存 | 8 GB 起，16 GB 更稳 | 检查项 / `E2104` |
| 磁盘 | ≥ 10 GB（运行时时约 1.5 GB + Android 数据分区） | `E1102` / `E2407` |
| 网络 | 首次启动需联网下载运行时 | `E2403`~`E2406` |

### 2.4 Windows 专属设计约束

- `app/src/core/win/agent.ps1`：常驻 PowerShell 窗口代理，负责压黑窗、鼠标/键盘低级钩子。
  它必须能以**真实文件路径**被 spawn，所以项目**不用 asar 打包**（`app/electron-builder.yml` 里 `asar: false`，
  `app/build/pack.js` 直接复制源码目录）。不要假设 `__dirname` 在 asar 内。
- 进程优先级：`app/src/core/win/priority.ps1`，只调整命令行里含本项目 AVD 名的 qemu/emulator 进程。
- 路径敏感：QEMU 对非 ASCII 路径敏感，`doctor.shortPath()` 负责中文/空格路径转换。

---

## 3. 仓库结构与模块职责

### 3.1 顶层目录（实际结构）

```
zhulightApk/                    # 仓库根（当前不是 git 仓库，发 GitHub 前需 git init）
├─ app\                          # Electron 应用本体（npm 项目根，所有 npm 命令在此执行）
│  ├─ package.json               # 0.1.0；scripts/依赖/engines/os
│  ├─ src\
│  │  ├─ main.js                 # 主进程：单实例/IPC/托盘/生命周期/CLI（约 828 行）
│  │  ├─ preload.js              # 状态页安全桥（暴露 window.zhl）
│  │  ├─ keymap-preload.js       # 按键映射编辑器安全桥
│  │  ├─ core\                   # 引擎层与基础设施（见 3.2）
│  │  ├─ ui\                     # 状态页 status.html/js/css、keymap.*、assets 图标
│  │  └─ core\win\*.ps1          # Windows 原生辅助（窗口代理、进程优先级）
│  ├─ plugins\                   # 插件运行时 + 内置插件 + 校验工具（见 3.3）
│  ├─ build\pack.js              # 便携包打包脚本
│  ├─ entries\*.bat              # 四个入口 bat（home/stop/diagnose/uninstall）
│  ├─ assets\PinyinIME.apk       # 内置 AOSP 拼音输入法（1.59MB）
│  ├─ electron-builder.yml       # 备选的 NSIS 安装包配置
│  ├─ dist\                      # 打包产物（.gitignore）
│  ├─ node_modules\              # pnpm 安装结果（.gitignore）
│  ├─ LICENSE / NOTICE.md / README.md
├─ docs\                         # 架构/规范文档（本手册所在）
├─ prompts\                      # 给 AI 的插件编写提示词
├─ brand\                        # Logo 源文件与生成脚本 make_logo.py
├─ test-plugins\                 # 本地手测插件 JSON（.gitignore）
├─ _src\apkstart-main\           # 上游 ApkStart 源码参考副本（.gitignore）
├─ LICENSE / NOTICE.md / README.md
└─ .gitignore
```

### 3.2 `app/src/core/*` 一句话职责

> 标注「保留自上游」的文件带 ApkStart 版权头；标注「自研」的文件不得带上游头（`check-license.js` 第 5 项会强制检查）。

**自研（本项目新写）**

| 文件 | 职责 |
|---|---|
| `bootstrap.js` | 启动状态机：5 阶段推进、11 状态广播、各阶段超时、插件加载与 effect 注入、retry/prepare/stop/restart/installApk/launch |
| `checklist.js` | 阶段 1 的环境检查四项（数据目录可写 / 虚拟化 / 系统镜像 / ARM 转译层），纯探测不改设置 |
| `deploy.js` | 运行时部署（首次准备/修复缺件），含 30 分钟失败冷却（`COOLDOWN_MS`） |
| `installer-lite.js` | 极简 APK 安装器：离线解析预检、ARM-only 自动切镜像、装完记元数据 |
| `errcodes.js` | 错误码表 `CODES`（47 个具名码 + `UNKNOWN`）、日志归因表 `RULES`、`diagnose()/describe()/fromInstallError()` |
| `plugin-effect.js` | 插件 effect 适配层：把插件 JSON 转成旧 `drivers.js` 形状，保证 `emulator.js` 改动面最小 |
| `plugin-manager.js` | 插件管理（写文件路径）：安装/启停/删除/列表/恢复内置 |
| `input.js` | 输入桥：窗口压制 `arm()`、钩子安装、键鼠事件路由到 adb |
| `keymap-store.js` | 按键映射数据后端：按包名存表、截图底图、与 settings 持久化 |
| `hardware.js` | 摄像头枚举/设置、屏幕方向设置（蓝牙只解释不可用） |
| `perf.js` | 内存压力：启动前评估、运行时监测、占用 TOP 进程（状态页性能面板由 `main.js` 的 `perf:*` IPC 暴露） |
| `uninstall.js` | 便携版自卸载：进程清理、GBK 卸载 bat、删除前路径安全校验 |
| `store.js` | 设置/应用清单持久化、数据目录解析、旧数据迁移（文件头保留上游声明） |
| `logfile.js` | 日志写入 + 按大小滚动（只保留一份 `.1.log`，文件头保留上游声明） |

**保留自上游 ApkStart（引擎层与工具）**

| 文件 | 职责 |
|---|---|
| `engine.js` | `Runtime`：运行时生命周期（ensure/stop/client/waitAndroidReady/内存监测等） |
| `emulator.js` | `EmulatorEngine`：AVD/config.ini、启动参数、GPU 降级重试、快照 |
| `provision.js` | 运行时组件下载/校验/展开（adb、emulator、system-images、qemu） |
| `adb.js` | `AdbClient`：安装/启动/停止/卸载/文件同步/截图/dumpsys 解析 |
| `doctor.js` | 参数自动推导 `chooseProfile()/autoProfile()`、降级方案 `planVariants()`、诊断、短路径 |
| `preflight.js` | 本机体检与自动配置（虚拟化 / Hyper-V / GPU / 内存磁盘） |
| `resources.js` | 内存/CPU/存储分配的纯逻辑（宿主至少留 25%） |
| `userdata.js` | 生成合法的最小 ext4 userdata 镜像（跳过 `avdmanager` 的坑） |
| `layers.js` | 分层模型：只读基础镜像 + 可写差量层 + 可回收临时层（默认 dryRun） |
| `container.js` | 应用级容器计算层（引导一次、墓碑回收等的纯逻辑） |
| `download.js` | 下载器：重定向、断点续传、进度、SHA-256 校验 |
| `zip.js` | 极简 ZIP 读取器（含 Zip64），只读不写 |
| `axml.js` / `arsc.js` / `apk.js` | 离线解析 AndroidManifest / resources.arsc / APK 元信息 |
| `sources.js` | 运行时下载源候选 + 实测测速排序（不含在线更新） |
| `version.js` | 版本号比较 |
| `pkgname.js` | 包名合法性校验与安全文件名（防路径穿越/命令注入） |
| `orientation.js` | 屏幕方向决策纯函数 |
| `keymap.js` / `keymap-engine.js` / `pointer.js` | 键位映射纯数据、运行时注入、鼠标键位纯计算 |
| `backends/base.js` / `builtin.js` / `index.js` | 后端适配层；注册表固定只有 `builtin` 一个底座 |
| `win/agent.ps1` | 常驻窗口代理：压制黑窗、鼠标/键盘钩子，TCP 一行一个 JSON |
| `win/priority.ps1` | 调整本项目 qemu/emulator 进程优先级 |

### 3.3 `app/src/ui/` 与 preload

| 文件 | 职责 |
|---|---|
| `ui/status.html` | 单页状态界面：阶段条、英雄区、检查项、错误面板、插件面板、性能/硬件面板、关于/卸载弹层 |
| `ui/status.js` | 状态渲染 + 交互转发 + 拖放处理；**不做业务判断**，错误文案全部来自主进程快照 |
| `ui/status.css`、`ui/keymap.css` | 样式 |
| `ui/keymap.html` / `ui/keymap.js` | 独立按键映射编辑窗口（需要用截图对照 Android 画面） |
| `ui/assets/` | logo、tray 图标、`appicon.ico` |
| `preload.js` | 状态页桥：`window.zhl`，只暴露读状态、固定动作、插件/APK 操作；**无文件系统读写、无任意命令执行** |
| `keymap-preload.js` | 映射编辑器桥：`window.zhl.keymap` + `closeEditor`，权限集比状态页更小 |

### 3.4 `app/plugins/`（运行时插件目录）

```
app/plugins/
├─ lib/registry.js          # 加载/校验/匹配/叠加（热路径，纯只读，不依赖 Electron）
├─ lib/jsonschema-lite.js   # 自带的最小 JSON Schema 校验器（零依赖）
├─ schema/zhl-plugin-1.schema.json   # 插件硬约束
├─ bin/validate.js          # 插件校验 CLI（--host 打印本机画像）
├─ bin/selftest.js          # 插件机制自测（31 项）
├─ bin/check-wiring.js      # 静态接线检查（require/IPC/preload/DOM id）
├─ bin/check-license.js     # MIT 合规自检（15 项）
├─ examples/                # 4 个内置适配示例（随包分发）
├─ keymaps/                 # 2 个内置按键映射插件（随包分发）
├─ pristine/                # 内置插件的只读原始备份（打包时生成，不参与加载）
└─ disabled/                # 用户停用的插件移到这里（不加载，文件保留）
```

### 3.5 插件目录只有一个：`app/plugins/`

- **仓库里只有一份插件实现**：`app/plugins/`（运行时 `lib/`、schema、校验脚本 `bin/`、内置插件 `examples/`/`keymaps/`）。
  `app/package.json` 的 scripts 工作目录是 `app/`，`registry.js`/`plugin-manager.js` 定位到 `<APP_ROOT>/plugins`，
  开发模式下 `APP_ROOT` 就是 `app/`。
- 早期仓库根下曾有一份**旧副本** `plugins/`（registry 不支持 `kind: keymap`、schema 也是旧的），
  它不参与运行、也不是打包输入，已删除以免误改。
- 结论：改插件运行时、跑插件工具、写文档，**一律以 `app/plugins/` 为准**，不存在需要手动同步的第二份。

### 3.6 其他目录

| 目录/文件 | 作用 |
|---|---|
| `app/build/pack.js` | 便携包打包（见第 9 章） |
| `app/entries/*.bat` | 分发的四个双击入口：home / stop / diagnose / uninstall |
| `app/assets/PinyinIME.apk` | 内置拼音输入法；缺失时 `pack.js` 只告警，但用户打不了中文 |
| `brand/` | Logo 源与 `make_logo.py`；`brand/out/` 被 gitignore |
| `docs/` | 架构/规范文档；本手册以及 `PLUGIN-SPEC.md`、`ARCH-A-*.md`、`BLUETOOTH-LIMITATION.md` |
| `prompts/` | `PLUGIN-AUTHORING-PROMPT.md`（给 AI 写完整插件）与 `QUICK-PROMPT.md` |
| `test-plugins/` | 本地手测用（正常/无效插件各一），已被 gitignore |
| `_src/apkstart-main/` | 上游源码参考，已被 gitignore，不随仓库分发 |

---

## 4. 本地开发

### 4.1 安装依赖

```powershell
cd app
pnpm install
```

- 仓库带 `app/pnpm-lock.yaml`，**优先用 pnpm**；用 npm 会生成/覆盖 lockfile，提交前注意别混。
- 需要网络下载 Electron 二进制与 `@napi-rs/lzma` 预编译包。
- 只跑插件自检（第 10 章）不需要 Electron，普通 Node（>=20）即可。

### 4.2 启动

```powershell
cd app

# 关键：先清掉可能被开发环境注入的 ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

npm start          # 等价于 electron .
npm run dev        # 等价于 electron . --dev（会打开 detached DevTools）
```

也可以直接调用 Electron 二进制：

```powershell
.\node_modules\electron\dist\electron.exe .
```

### 4.3 重要坑：`ELECTRON_RUN_AS_NODE` 必须为空

某些开发环境（本项目 README 明确点名 DSH 之类的宿主）会设置 `ELECTRON_RUN_AS_NODE=1`。
此时 `electron.exe` 会退化成普通 Node 进程：

| 现象 | 说明 |
|---|---|
| `electron --version` 输出 `v20.x` / `v24.x` 这种 Node 版本号 | 而不是 Electron 版本 |
| 启动后立刻退出 / `require('electron').app` 是 `undefined` | Electron 模块未被加载 |
| 状态页不出现、无主进程日志 | 因为根本没进 Electron 主进程 |

处理：

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
# 或者仅本次进程清除：
Remove-Item Env:ELECTRON_RUN_AS_NODE
```

打包后的 `zhulightApk.exe` 不受该环境变量影响（`pack.js` 复制的是完整 Electron 运行时）。

### 4.4 开发模式**不是**便携模式

这是最容易误解的一点。`app/src/core/store.js` 的判定：

| | 开发模式（`electron .`） | 打包版（`zhulightApk.exe`） |
|---|---|---|
| `store.IS_PACKAGED` | `false`（`app.isPackaged === false`） | `true` |
| `store.DATA_DIR` | `%APPDATA%\zhulightapk` | `<程序目录>\data`（不可写时回退 `%APPDATA%\zhulightapk`） |
| `store.PORTABLE` | `false` | `true`（或回退时 `false`） |
| Electron profile 重定向 | 不做 | `userData`→`<data>\electron`、`crashDumps`→`<data>\crash`、logs→`<data>\logs` |
| 旧数据迁移 `migrateLegacyData()` | 直接跳过（非便携模式） | 首次便携启动时执行 |
| 插件根目录 | `app/plugins`（源码目录，可写） | `<安装根>\resources\app\plugins` |
| `INSTALL_ROOT` | `app` | exe 所在目录（整个便携包根） |

**为什么开发模式不写 `app/data`**：避免跑一次开发就污染源码树（会被 git 误提交），也避免
`uninstall.js` 这类危险逻辑对着源码目录工作。代价是开发时数据仍会写 `%APPDATA%\zhulightapk`。

想在开发时模拟「便携 + 指定数据目录」，设置环境变量即可（`ZHULIGHTAPK_DATA_DIR` 优先于一切判定，
且会把 `PORTABLE` 置为 `true`，但 `IS_PACKAGED` 仍是 false，`migrateLegacyData` 会执行）：

```powershell
$env:ZHULIGHTAPK_DATA_DIR = 'D:\zhl-dev-data'
npm start
```

> 注意：开发模式下 `INSTALL_ROOT` 仍然是 `app/`，所以 `uninstall` 相关动作不要在开发模式里随手点。
> `uninstall.validateRoot()` 会拒绝盘符根、浅目录、系统目录和用户主目录，但它防不了「你自己的源码目录」。

### 4.5 调试常用开关

| 开关 | 作用 | 源码 |
|---|---|---|
| `--dev` | 打开 detached DevTools；同时影响 `argv` 切片起点 | `main.js` `IS_DEV` |
| `--status` | 只跑环境检查，不开引擎（检查完置 `ready`） | `bootstrap.start()` 的 `statusOnly` |
| `--diagnose` | 输出诊断文本到 stdout，并写 `data\logs\diagnostic-*.txt`，不开窗口 | `main.js` `buildDiagnostics()` |
| `--stop` | 停引擎后退出，不开窗口 | `main.js` |
| `ZHULIGHTAPK_HWACCEL=1` | 保留硬件加速（默认壳层调用 `app.disableHardwareAcceleration()`） | `main.js` 第 49 行 |
| `ANDROID_ADB_SERVER_PORT` | 覆盖 adb server 端口（默认 5044） | `adb.js` / `emulator.js` |

### 4.6 关于 Node 与 Electron 的版本

- 仓库的 `engines.node >= 20`；Electron 33 内置的是 Node 20.x。
- `plugins/bin/*.js`、`build/pack.js` 都是**纯 Node 脚本**，用系统 Node 或 pnpm 的 node 跑即可（不加载 Electron）。
- 业务入口（`app/src/main.js`）必须由 `electron.exe` 执行，不能用 `node app/src/main.js`。
- `@napi-rs/lzma` 是 N-API 原生模块，Node 与 Electron 都可加载；但不要用它去替换 Electron 环境做整机验证。

---

## 5. 启动流程与状态机

源码：`app/src/core/bootstrap.js`（状态机）、`app/src/main.js`（把状态转发给 UI/托盘/日志）。

### 5.1 11 个状态（`STATE`）

| 状态 | 含义 | 阶段条位置（`ui/status.js` `STATE_PHASE`） |
|---|---|---|
| `idle` | 未启动 / 已停止 | -1 |
| `checking` | 正在检查环境 | 0 |
| `need-setup` | 环境未就绪，需要准备或用户处理 | 0 |
| `starting` | 加载插件 + 启动引擎（含部署运行时） | 1 |
| `waiting-adb` | 等待 adb 连接 | 2 |
| `booting` | 等待 Android 开机完成 | 3 |
| `ready` | 已就绪（可安装/启动/拖放） | 4 |
| `installing` | 正在安装 APK | 4 |
| `launching` | 正在拉起应用 | 4 |
| `error` | 失败 | -1 |
| `stopping` | 正在停止 | -1 |

阶段条共 5 段：`check → engine → adb → boot → ready`（`PHASE_KEYS`）。
`stage` 是比 `state` 更细的粒度，实际出现过的值包括：`checking`、`need-setup`、`plugins`、`engine`、`deploy`、
`adb`、`booting`、`ready`、`installing`、`install`、`launching`、`launch`、`stopping`、`idle`。
状态页把 `stage` 映射回阶段条以便高亮失败段（见 `ui/status.js` `renderPhases()`）。

### 5.2 主链路与超时

```
start()
  └─ _phaseChecking()        checking  ──(不通过)──► need-setup（抛 SetupRequired）
       │                      超时 25_000 ms
       ├─ statusOnly? ──────► ready（"环境检查完成（--status 模式，未启动引擎）"）
       ▼
     _phaseStarting()        starting  ──► 加载插件 → 记 applied.json → 内存评估
       │                      → arm 窗口压制 → rt.ensure()
       │                      超时 = 插件 effect.bootTimeoutMs || 600_000 ms
       ▼
     _phaseWaitingAdb()      waiting-adb   超时 180_000 ms（失败归因 E2501）
       ▼
     _phaseBooting()         booting       超时 300_000 ms（归因不到具体原因时 E2303）
       ▼
     _phaseReady()           ready
       └─ 输入桥 bind/warmup/startHooks → 内存监测 → 安装命令行 APK → --launch
```

超时常量（`bootstrap.js` `TIMEOUT`）：

| 阶段 | 值 | 备注 |
|---|---|---|
| `checking` | 25000 | 旧文档写 20s，以源码为准 |
| `starting` | 600000 | 冷启动 + 可能的镜像展开；可被插件 `effect.bootTimeoutMs`（60000~600000）覆盖 |
| `waitingAdb` | 180000 | |
| `booting` | 300000 | |
| `launching` | 60000 | 常量存在，但 `launch()` 内部没有用 `withTimeout` 包，实际不生效（见附录 C） |

设计约束（源码头部注释）：每个阶段都有超时、绝不无限等待；状态只通过 `onState` 回调出去（CLI/测试可复用）；
`retry()` 幂等（已下载的运行时不会重复下载）；插件在 `starting` 阶段加载，插件出错只记日志、不阻塞启动。

### 5.3 `need-setup` 与 `SetupRequired`

`checklist.run()` 返回 `{ items, blocking, ready, env }`。当 `ready === false` 时：

1. `bootstrap` 置 `need-setup`，`detail` 取第一个 blocking 项的 `errcodes.describe(item.code)`；
2. 计算 `canPrepare = isDeployFixable(item)`：
   - `item.key` 属于 `['runtime', 'image', 'extract']`，或 `item.code` 属于 `['E2402', 'E2301']` → `true`；
   - 其余（权限/虚拟化/BIOS 等只能用户动手）→ `false`；
3. 抛出控制流信号 `SetupRequired`（**不是错误**）。`bootstrap()` 工厂会吞掉它，绝不能再覆盖成 `error`。

状态页据此决定显示「开始准备」按钮还是「修复步骤 + 重试」按钮（`ui/status.js` `renderError()`）。

### 5.4 对外动作语义

| 方法 | 行为 |
|---|---|
| `start({launch, apks})` | 入口：跑完整链路；`--status` 时检查完直接 `ready` |
| `prepare()` | 用户点「开始准备」：`deploy({force:true})` → 成功后自动 `retry()` 重走链路；失败给出具体错误码（冷却→`E2403`，其他→`E2402` 或日志归因） |
| `retry()` | 从 `checking` 重来；先 `_safeStop()`、清空 runtime/installer/`_bootLines` |
| `stop()` | 置 `stopping` → `_safeStop()` → `idle` |
| `restart()` | `stop()` 后重新 `start(this._target)` |
| `installApk(filePath)` | 置 `installing` → `installer.install()` → 成功回 `ready`，失败置 `error`（`stage: 'install'`） |
| `launch(pkg)` | 置 `launching` → 检查是否可启动（否则 `E2601`）→ `client.startApp()` → 回 `ready`；异常归因失败 |
| `reloadPlugins()` | 重新加载插件并注入运行时，**不重启运行时**（新参数下次启动引擎生效） |
| `reloadKeymaps()` | 重新加载输入桥映射，不重启运行时 |
| `_busy` | 防重入：`prepare()` / `retry()` 正在跑时返回 `{ok:false, error:'正在忙'}` |

### 5.5 状态快照（`onState` 的 payload）

`main.js` 把它广播到渲染层 `state` 通道，并写托盘/日志：

```js
{
  state, stage, message,
  detail,            // { code, title, hint } 或 null
  checks,            // checklist items 数组
  plugins,           // { applied, skipped(数字), rejected, notes }
  progress,          // 0~100，部署/安装时可能有
  canPrepare, prepareHint,
  dataDir, logPath, at,   // logPath = <data>/logs/app.log
}
```

> 注意：`onState` 里 `detail.code` 存在时不一定是错误——`need-setup` 也带 `detail.code`，
> 主进程日志会区分 `error` 与 `setup` 两种标签（`main.js` `onState()`）。

### 5.6 错误码体系

源码权威：`app/src/core/errcodes.js`。当前共 **47 个具名错误码 + `UNKNOWN`**，分七段：

| 分段 | 范围 | 主题 | 示例 |
|---|---|---|---|
| E1xxx | `E1101`~`E1103` | 环境与权限 | 数据目录不可写、磁盘不足、系统版本过低 |
| E2xxx | `E2101`~`E2305` | 引擎与运行时 | 渲染崩溃、参数不接受、无硬件加速、镜像缺失、开机超时 |
| E3xxx | `E3001`~`E3008` | 插件（校验拒绝原因） | 结构/白名单/越界/宽泛/缺证据 |
| E4xxx（实际码 `E24xx`） | `E2401`~`E2407` | 依赖库与部署下载 | VC++ 缺失、运行时组件不完整、下载冷却/中断/校验 |
| E5xxx（实际码 `E25xx`） | `E2501`~`E2504` | 设备连接 | adb 超时/offline/未授权/版本冲突 |
| E6xxx（实际码 `E26xx`） | `E2601`~`E2604` | 应用启动 | 未安装、启动即退、找不到入口、转译层断言 |
| E7xxx（实际码 `E27xx`） | `E2701`~`E2707` | APK 安装 | 无法解析、ABI 不匹配、降级/空间/签名、超时 |

三个使用入口：

```js
errcodes.describe('E2101')        // → { code, title, hint }（按码取文案，未知码回落 UNKNOWN）
errcodes.diagnose(logText)        // → { code, title, hint, matched }（按 RULES 正则从日志归因）
errcodes.fromInstallError(raw)    // → 把 adb install 报错原文映射成错误码
```

`RULES` 的顺序就是优先级：从上往下第一个命中生效；每条都只匹配「失败语境」，避免正常日志里出现
`vulkan` / `EGL` 字样就误报。当前有 16 条规则。

### 5.7 如何新增一个错误码

1. 在 `errcodes.js` 的 `CODES` 里加条目（`title` 一句话、`hint` 给用户可执行的下一步）。
2. 如果它需要从日志文本自动归因，在 `RULES` 里加正则，并想清楚**插入位置**：
   - 具体规则优先于笼统规则（例如 `ACCESS_VIOLATION` 必须排在 GPU 初始化失败之前）；
   - 只匹配失败语境（带 `fail` / `error` / `exit code` 等）；
   - 部署/下载类规则放在最后，避免抢「启动后」规则的位。
3. 在调用点用 `errcodes.describe(...)` / `diagnose(...)` 生成 `detail`，不要手写中文文案。
4. 更新 `docs/ARCH-A-ERROR-CODES.md`（错误码对照表）——该文档不参与运行，但对外承诺必须一致。
5. 状态页无需改动：错误面板直接渲染 `detail.code/title/hint`。

---

## 6. IPC 与前后端边界

### 6.1 两个窗口、两个 preload

| 窗口 | 页面 | preload | 安全设置 |
|---|---|---|---|
| 状态页（主窗口） | `src/ui/status.html` | `src/preload.js`（`window.zhl`） | `contextIsolation: true`、`nodeIntegration: false`、`sandbox: false`、`spellcheck: false` |
| 按键映射编辑器（按需） | `src/ui/keymap.html` | `src/keymap-preload.js`（`window.zhl`） | 同上，且暴露面更小 |

两个窗口都禁用 `nodeIntegration`；渲染层拿不到 `require`、`fs`、任意命令。
渲染层的所有外部能力都必须经过 preload + IPC 白名单。

### 6.2 实际注册的 IPC 通道

主进程 `main.js` 的 `registerIpc()` 里注册了 **33 个 `ipcMain.handle`** + **4 个 `ipcMain.on`**。

**`handle`（请求/响应，渲染层用 `invoke`）**

| 分组 | 通道 |
|---|---|
| 状态 | `state:current` |
| 固定动作 | `action:retry`、`action:restart`、`action:prepare`、`action:stop`、`action:openLog`、`action:openKeymap`、`action:openPluginDir`、`action:copyDiagnostics`、`action:installApk`、`action:saveDroppedFile`、`action:pickApk` |
| 卸载 | `uninstall:scan`、`uninstall:run` |
| 性能/内存 | `perf:status`、`perf:setMode` |
| 硬件 | `hw:probe`、`hw:setCamera`、`hw:setOrientation` |
| 按键映射 | `keymap:choices`、`keymap:list`、`keymap:installed`、`keymap:get`、`keymap:set`、`keymap:remove`、`keymap:screenshot` |
| 插件 | `plugins:list`、`plugins:install`、`plugins:restoreBuiltin`、`plugins:setEnabled`、`plugins:remove`、`plugins:saveDropped` |
| 版本 | `app:version` |

**`on`（单向，渲染层用 `send`）**

| 通道 | 发送方 | 接收方行为 |
|---|---|---|
| `window:minimize` | `preload.minimize()` | 最小化主窗口 |
| `window:close` | `preload.hide()` | 隐藏主窗口（不退出，引擎继续跑） |
| `keymap:close` | `keymap-preload.closeEditor()` | 关闭映射编辑窗口 |
| `drag:apk` | 当前 preload 未使用 | 主进程仍保留的兼容入口：收到文件路径数组就逐个安装（见 `main.js`） |

**主进程 → 渲染层广播**

| 通道 | 内容 |
|---|---|
| `state` | 每次状态变化推送完整快照（`onState()` → `webContents.send('state', snap)`） |

### 6.3 `preload.js` 暴露的 `window.zhl` 形状

```js
window.zhl = {
  state: {
    current: () => invoke('state:current'),
    onChange: (cb) => { /* 订阅 'state'，返回取消订阅函数 */ },
  },
  retry, restart, prepare, stop, openLog, openPluginDir, openKeymap,
  uninstall: { scan, run(purgeData) },
  perf: { status, setMode(mode) },
  hardware: { probe, setCamera(mode, device, facing), setOrientation(mode) },
  plugins: { list, install(payload), setEnabled(id, on), restoreBuiltin, remove(id), saveDropped(name, buffer) },
  copyDiagnostics,
  installApk(path), pickApk(),
  saveDroppedFile(name, buffer),
  minimize(), hide(),
  version(),
}
```

`keymap-preload.js` 暴露：

```js
window.zhl = {
  keymap: { choices, list, installed, get(pkg), set(pkg, mappings), remove(pkg), screenshot },
  closeEditor(),
}
```

### 6.4 `ui/status.js` 如何调用

- 启动时先 `api.state.current().then(render)` 补一次当前快照，再 `api.state.onChange(render)` 订阅后续推送。
- 所有按钮只做「调用 preload 方法 → 等待结果 → 必要时更新提示」，不自己判断业务状态。
- 错误面板、阶段条、插件列表全部由快照渲染；`heroTitle` 等文案只是兜底。
- 拖放：渲染层拿不到真实路径（Electron 33 没有 `webUtils`、32 起没有 `File.path`），
  所以用 `file.arrayBuffer()` 读内容，再 `api.saveDroppedFile(name, buffer)` 让主进程落盘安装
  （主进程写到 `<data>/incoming`，安装完即删）。
- 插件 JSON 拖入走 `api.plugins.install(text)`，主进程先校验再落盘。

### 6.5 新增一个 IPC 的完整流程

1. `main.js` 的 `registerIpc()` 里加 `ipcMain.handle('ns:action', ...)`；
2. `src/preload.js`（或 `keymap-preload.js`）里加对应 `invoke('ns:action')`，挂到 `window.zhl` 的合适命名空间；
3. `ui/status.js` 里用 `api.ns.action(...)` 调用；需要展示的 DOM id 同步加到 `status.html`；
4. 跑 `npm run check:wiring`（见第 10 章），它会静态核对：
   - `main.js` 的 `ipcMain.handle` 与两个 preload 的 `invoke` 是否一一对应；
   - `status.js` 里的 `api.xxx` 是否都在 preload 暴露；
   - `status.js` 里 `$('id')` 是否都在 HTML 中存在。
5. 如果是需要广播的事件，用 `webContents.send`，并在 preload 里包一个 `onChange(cb)` 式订阅接口。

命名约定：`state:` 读状态、`action:` 固定动作、`plugins:`/`keymap:`/`perf:`/`hw:`/`uninstall:` 按域分组。

---

## 7. 数据目录与便携化

源码：`app/src/core/store.js`。便携化是本项目最重要的产品约束之一：**整个文件夹搬走 = 程序和全部数据一起搬走**。

### 7.1 数据目录解析优先级（源码顺序）

```js
if (STORE_BUILD)                      // 1. MSIX/商店版：<用户主目录>\zhulightapk\data
else if (ZHULIGHTAPK_DATA_DIR)        // 2. 环境变量显式指定（PORTABLE = true）
else if (IS_PACKAGED)                 // 3. 已打包：<INSTALL_ROOT>\data，可写才用（PORTABLE = true）
else                                  //    不可写 → %APPDATA%\zhulightapk（记录 DATA_FALLBACK_REASON）
                                      // 4. 开发模式：%APPDATA%\zhulightapk
```

关键常量与语义：

| 名称 | 含义 |
|---|---|
| `INSTALL_ROOT` | 便携包根。已打包 = exe 所在目录；开发模式 = `app`（不能拿 electron.exe 的路径当根） |
| `APP_ROOT`（`main.js`） | 应用源码根 = `<包>\resources\app`；内置插件在这里，卸载删的是 `INSTALL_ROOT` |
| `PORTABLE` | 数据是否在便携包内。`true` 时才做 Electron profile 重定向与旧数据迁移 |
| `IS_PACKAGED` | `app.isPackaged` |
| `STORE_BUILD` | `app.isPackaged && process.windowsStore`。商店版数据放到 `%USERPROFILE%\zhulightapk\data`，绕开 MSIX 的写重定向 |
| `DATA_FALLBACK_REASON` | 便携目录不可写时的原因，`--diagnose` 与状态页可见 |
| `LEGACY_DATA_DIR` | `%APPDATA%\zhulightapk`。旧版数据目录，也是迁移源/卸载残留 |

便携目录可写探测 `dirWritable()` 会实际 `mkdir` + 写探针文件 + 删探针，能识别
「Program Files / 只读网络盘 / 受控文件夹访问」这类情况。不可写时宁可数据出包，也不让程序启动即失败。

### 7.2 Electron 自己的 profile 也跟着走

`main.js` 在 **`app.whenReady()` 之前**（`setPath` 必须早于 ready）执行：

```js
if (store.PORTABLE) {
  app.setPath('userData',   path.join(store.DATA_DIR, 'electron'));
  app.setPath('crashDumps', path.join(store.DATA_DIR, 'crash'));
  app.setAppLogsPath(path.join(store.DATA_DIR, 'logs'));
}
```

不设的话 Chromium 会把 Cache / Local Storage / Crashpad 写进 `%APPDATA%`，数据就出包了，
「整个文件夹搬走就是全部」也不成立。`setPath` 失败只记 console，不影响主流程。

### 7.3 典型数据目录布局

```
<程序目录>\data\                 （DATA_DIR；开发模式对应 %APPDATA%\zhulightapk）
├─ settings.json                 设置（deepMerge 默认值后使用；手改也容忍 BOM）
├─ apps.json                     已装应用元数据（package / label / abi 等）
├─ runtime\                      运行时（settings.runtime.dir 为空时）
│  ├─ emulator\                  Google emulator.exe
│  ├─ platform-tools\            adb.exe
│  ├─ system-images\             展开后的系统镜像
│  ├─ qemu\  images\  _tmp\      qemu、临时镜像/中间产物
│  ├─ aehd\                      AEHD 驱动文件（若使用）
│  └─ avd\                       AVD（运行时目录在数据目录内时，见 provision.paths()）
├─ avd\                          运行时目录被指到数据目录外时的 AVD 落点
├─ logs\
│  ├─ app.log                    主进程滚动日志（超过上限滚成 app.1.log）
│  ├─ emulator.log               emulator/qemu 输出
│  ├─ applied.json               本次启动命中的插件与原因
│  └─ diagnostic-*.txt           --diagnose 产物
├─ apks\                         已装 APK 的本地副本（供重装/核对）
├─ icons\                        APK 图标缓存
├─ incoming\                     拖入文件的临时落点（安装完即删）
├─ shared\                       与 Android 共享的目录
├─ electron\                     Chromium profile（仅便携模式）
└─ crash\                        Crashpad（仅便携模式）
```

> AVD 的最终位置由 `provision.js` 的 `paths()` 决定，不是硬编码：
> 运行时目录在数据目录内时用 `<runtime>\avd`；否则用 `<data>\avd`；
> 还可用设置 `runtime.avdDir` 单独指定（这是「包放 U 盘、数据放本机」的口子）。

### 7.4 旧数据迁移规则（`migrateLegacyData()`）

只在**便携模式 + 便携数据目录还是空的**时执行，绝不覆盖用户现有数据：

1. 非 `PORTABLE` → 跳过（`reason: '非便携模式'`）；
2. `LEGACY_DATA_DIR === DATA_DIR` → 跳过；
3. 旧目录不存在 → 跳过；
4. 新目录里已有 `settings.json` / `apps.json` / `runtime` / `avd` / `system-images` 任一 → 跳过（`'便携数据已存在，不覆盖'`）；
5. 旧目录为空 → 删除空目录；
6. 统计旧数据大小；**不同盘且 > 800MB → 跳过**（避免启动时静默搬几 GB、窗口半天不出来）；
7. 逐项搬迁：`moveEntry()` 优先 `rename`（同盘瞬移），跨盘 `EXDEV` 时回退「复制 + 删源」，
   遇 `EPERM`（被占用）直接记失败、不复制一半；
8. **Chromium profile 项**（`ELECTRON_PROFILE_NAMES`：Cache、Local Storage、Preferences、Crashpad…）
   搬进 `<data>\electron\`，其余搬进 `<data>\`，避免 userData 目录混进不认识的文件；
9. 搬空后删除旧目录；删不掉（个别文件被占用）就留着，记日志。

另外 `store.getSettings()` 里对旧 `settings.json` 做路径纠偏（`remapLegacyPath()`）：
`sharedDir`、`runtime.dir`、`runtime.avdDir` 若写死在旧 `%APPDATA%` 路径下，读设置时会改算到新数据目录，
避免「数据又跑出便携包」。

> 迁移只发生在**首次便携启动**。开发模式（`%APPDATA%` 本身就是数据目录）不会执行迁移。

---

## 8. 插件系统

设计目标与规范见 `docs/PLUGIN-SPEC.md`；运行时权威实现是 `app/plugins/lib/registry.js`。
一句话：**插件是声明式的机器适配补丁，不是代码**——只回答「这台机器什么症状」「改哪些参数」「怎么算改好了」。

### 8.1 三种插件（规范）与四种 `kind`（实现）

规范文档目前写「三种插件」，但 schema 与实现已支持 **4 种**：

| `kind` | 作用 | `effect` 必填 | 当前消费情况（重要） |
|---|---|---|---|
| `patch` | 改启动参数 | 至少一个可生效字段 | **已接入**：`bootstrap`/`emulator` 会消费 |
| `check` | 增加一条安装态检查项 | `effect.check` | 仅校验 + 进入 applied 记录；**状态机尚未消费**（`bootstrap` 的检查阶段只用 `checklist` 内置项） |
| `remedy` | 给错误码配修复步骤 | `effect.remedy` | 仅校验 + 进入 applied 记录；**未执行**（源码中没有消费方） |
| `keymap` | 给某个应用提供按键映射方案 | `effect.keymap` | **已接入**：安装/加载时写入 `settings.engine.keymaps`，由 `keymap-engine` 生效 |

> 写插件前先确认你要的 `kind` 是否真的被消费。`patch` 与 `keymap` 是当前可用路径；
> `check` / `remedy` 目前属于「规范先行、运行时待补」（欢迎贡献，见第 14 章）。

`patch` 可用的 `effect` 字段与消费方：

| 字段 | 范围 | 消费方 |
|---|---|---|
| `gpuMode` | `host/software/swangle/swiftshader_indirect/angle_d3d11/auto` | `emulator.js`（固定每轮降级的 GPU 后端） |
| `forceTcg` / `accel` | boolean；`accel=off` 等价 | `emulator.js`（强制软件模拟 `-accel off`） |
| `memoryMB` | 1536~16384 | `emulator.js`（覆盖 `profile.memoryMB`） |
| `cores` | 1~8 | `emulator.js`（覆盖 `profile.cores`） |
| `keepSnapshot` | boolean | `emulator.js`（`false` 时关快照） |
| `dataPartitionGB` | 4~64 | `bootstrap._applyEffect()` 写入本次设置副本 → `emulator.js` 读 `settings.engine.dataPartitionGB` |
| `bootTimeoutMs` | 60000~600000 | `bootstrap._phaseStarting()` 的 `rt.ensure()` 超时 |
| `emulatorArgs` | 18 个白名单 flag | `emulator.js`（拼进 argv） |
| `configIni` | 16 个白名单键 | `emulator.js`（覆盖 AVD `config.ini`） |
| `env` | 仅 `ZHL_` / `ANDROID_` 前缀 | `emulator.js`（spawn 环境变量） |
| `guestBootCommands` | 8 个动词 | **当前仅解析与校验，运行时代码未执行** |
| `notes` | 最多 5 条 | 状态页/启动日志显示 |

### 8.2 校验流水线（拒绝即跳过，不影响其它插件/启动）

`registry.check(plugin, ctx)` = `schema` 校验 + `semanticCheck` 语义校验 + `limits` 版本门槛。

| 检查 | 规则 | 拒绝码 |
|---|---|---|
| 结构 | 通过 `app/plugins/schema/zhl-plugin-1.schema.json` | `E3001` |
| 启动参数 | `emulatorArgs` 键必须在 `allowedFlag` 白名单 | `E3002` |
| config.ini 键 | 必须在 `allowedIniKey` 白名单 | `E3003` |
| 环境变量 | 只允许 `ZHL_` / `ANDROID_` 前缀 | `E3004` |
| guest 命令 | 只允许固定动词表，不接受 shell 管道 | `E3005` |
| 数值范围 | 内存/核心/分区/超时等越界 | `E3006` |
| 匹配宽泛度 | `match` 为空或只有 `any` 且 `priority > 0` | `E3007` |
| 证据 | 必须有 `evidence.symptom`（≥8 字符） | `E3008` |

`semanticCheck` 还检查「kind 与 effect 是否配套」、keymap 逐条动作的必填坐标、重复按键、
`gpuMode=host` 与 `forceTcg=true` 冲突、guest 动词的 value 配套与范围、`limits.minAppVersion > maxAppVersion` 等。

> schema 里还有 `verify`（`expect/timeoutMs/autoDisableAfterFails`）与 `evidence.logPattern` 字段，
> 但**运行时尚未实现**验证与失败自动禁用（见附录 C）。

### 8.3 `match`：全部条件 AND

| 条件 | 类型 | 匹配语义 |
|---|---|---|
| `any` | boolean | 兜底：没有任何其它条件命中时算命中 |
| `platform` / `arch` | string[] | 包含即命中 |
| `gpuVendor` | `nvidia/amd/intel/microsoft/unknown`[] | 包含即命中 |
| `gpuName` | 正则字符串（不分大小写） | 作用于显卡名 |
| `cpuVendor` | `genuineintel/authenticamd/unknown`[] | 包含即命中 |
| `totalMB` / `cores` / `freeDiskMB` / `osBuild` / `sysimgApi` | 整数或 `{min,max}` | 区间包含 |
| `accel` | `whpx/aehd/none/unknown`[] | 包含即命中 |
| `emulatorVersion` | `{min,max}` 版本区间 | 版本比较 |
| `driverDate` | `YYYY-MM-DD` | **只匹配该日期及更早**（老驱动才有问题） |

本机画像（host）采集有两条路径：

- 启动路径：`bootstrap._collectHost()`（GPU 厂商真探测、accel 来自 checklist、sysimgApi 来自已装镜像）；
- CLI：`node plugins/bin/validate.js --host`（自带 PowerShell 读显卡名/驱动日期；accel/emulatorVersion/sysimgApi
  需要引擎就绪后才有值，写 match 时不确定就只匹配 `gpuVendor` / `gpuName` / `osBuild`）。

匹配不到时 `skipped` 会带原因字符串（如 `gpu=intel`、`emu=36.0.0 < 37.0.0`、`emulatorVersion 未知`）。

### 8.4 叠加顺序：具体度 → priority

```js
// registry.resolve()
applied.sort((a, b) => {
  const sa = specificity(a.plugin.match);     // match 里非 any 条件个数
  const sb = specificity(b.plugin.match);
  if (sa !== sb) return sa - sb;              // 泛化的先叠
  return (a.plugin.priority || 0) - (b.plugin.priority || 0); // 同具体度，priority 小的先叠
});
```

`mergeEffects()` 逐条覆盖：**后面的覆盖前面的**。因此最终效果是：

- 条件越具体，越晚叠加、优先级越高；
- 同样具体时 `priority` 越大越优先；
- 通用补丁必须 `priority <= 0`（否则 `E3007`）；
- `guestBootCommands` 是**追加**（不是覆盖），`notes` 也追加；
- `effect.sources` 记录每条命中的 `id/name/priority`。

> README 里「按 priority 从高到低应用」的说法不准确，以源码排序为准（见附录 C）。

### 8.5 插件目录、可写性与加载

`registry.defaultDirs(appRoot)`：

1. 首选 `<APP_ROOT>/plugins`（开发模式 = `app/plugins`；打包 = `<包>\resources\app\plugins`）；
2. 该目录不可写时**追加** `%APPDATA%\zhulightapk\plugins` 到加载列表（后者同 id 覆盖前者）。

加载规则（`registry.load()`）：

- 递归扫描，最大深度 3；只认 `.json` 且 `format === 'zhl-plugin/1'` 的文件；
- 顶层排除 `pristine`、`bin`、`lib`、`node_modules`（`pristine` 被加载两次会导致 applied 数量翻倍——实测踩过）；
- 同一 `id` 后加载的覆盖先加载的；
- 单条校验失败只记入 `rejected`，跳过该条；
- `enabled` 解析：`settings.plugins.state[id]`（用户在状态页的显式开关）优先，否则看文件里的 `enabled !== false`。

> 可写回退的边界：**回退目录只参与「加载」**。`plugin-manager.pluginRoot()` 固定取 `defaultDirs()[0]`，
> 所以安装/启停/删除等写操作始终写首选目录；首选目录只读时这些操作会失败。
> 见 `app/src/core/plugin-manager.js` 第 29~31 行与 `registry.js` 第 358~369 行。

### 8.6 安装 / 停用 / 删除 / 恢复内置

`app/src/core/plugin-manager.js`（用户操作路径，会写文件）：

| 操作 | 语义 |
|---|---|
| `install(payload)` | 先 `registry.check()`，不过不落盘；同一 id 在 `disabled/` 里有副本会清掉；写 `<pluginRoot>/<safeName(id)>.json`；`kind=keymap` 立即写入 `settings.engine.keymaps`（若用户已自定义同一应用则跳过） |
| `setEnabled(id, on)` | 停用 = 文件移到 `plugins/disabled/` 并在 `settings.plugins.origin[id]` 记下原相对路径；启用 = 按 origin 还原（有路径穿越防护）；无论文件是否挪动成功，都写 `settings.plugins.state[id]` 让开关意图生效 |
| `remove(id)` | 内置插件（`builtin` 或 id 在 pristine/examples/keymaps 白名单）→ 改为停用；用户插件 → 真删文件、清根目录/disabled 同名残留、删 state 记录、按插件声明的 `keymap.package` 清掉它写入的按键映射 |
| `restoreBuiltin()` | 从 `plugins/pristine/` 还原缺失的内置插件；目标已存在或同名在 `disabled/` 的跳过，不覆盖用户改动 |
| `list(appRoot, host)` | 扫描根目录与 `disabled/`，带 `enabled/builtin/valid/errors/matched/forced` 等状态；按 id 判内置，不按文件位置 |
| `paths(appRoot)` | 返回 `{root, disabled, writable}`（writable 用探针实测） |

关于 `settings.plugins` 的两个坑（源码注释记录）：

- **不能用 `store.saveSettings({plugins:{state}})`** 写插件开关：`deepMerge` 会把空对象合并而非替换，
  删掉的键永远删不掉。所以 `writeState()` / `writeOrigin()` / `writeKeymaps()` 都是「读完整 settings.json →
  整体替换对应字段 → tmp 文件 + rename 原子写」。
- keymap 插件删除后必须清映射，否则会出现「插件已删、按键还在生效」。

### 8.7 内置插件与 `pristine`

- 内置插件放在 `app/plugins/examples/`（4 个）与 `app/plugins/keymaps/`（2 个），随包分发。
- `app/build/pack.js` 打包时把 `examples/`、`keymaps/` 复制到 `plugins/pristine/`，并清空 `plugins/disabled/`
  （本地停用状态不进包，否则用户装完发现插件全不生效）。
- `pristine/` 是只读备份、不参与加载、管理列表也跳过；「恢复内置」按钮从它还原。
- 内置插件的判定：`plugin-manager.list()` 用 relPath 前缀，`remove()` 用 id 白名单（pristine ∪ examples ∪ keymaps），
  所以插件被挪到任何位置都认得出来，只能停用、不能物理删除。

### 8.8 `applied.json`：排障时最有价值的一条记录

每次 `starting` 阶段加载插件后写 `<data>/logs/applied.json`：

```json
{
  "at": "…ISO 时间…",
  "app": "zhulightApk",
  "host":  { "gpuVendor": "amd", "gpuName": "…", "accel": "…", "emulatorVersion": "…" },
  "applied":  [ { "id": "…", "name": "…", "why": "gpu=amd", "priority": 20 } ],
  "skipped":  [ { "id": "…", "why": "gpu=intel" } ],
  "effect":   { "gpuMode": "…", "memoryMB": 2048, "…": "…" },
  "result":   "pending"
}
```

`--diagnose` / 「复制诊断信息」会把该文件内容打印出来。注意：`result` 当前固定写 `pending`，
没有任何代码把它更新成 `boot-ok`（验证链路未实现，见附录 C）。

### 8.9 写一个插件（最小可用流程）

1. 读规范：`docs/PLUGIN-SPEC.md`；让 AI 代写时用 `prompts/PLUGIN-AUTHORING-PROMPT.md`。
2. 采画像：`node plugins/bin/validate.js --host`。
3. 写 JSON。字段名必须与 schema 一致（`format` 不是 `schema`；数组字段要写成数组）：

```json
{
  "format": "zhl-plugin/1",
  "id": "amd-igpu-host-vulkan-crash",
  "name": "AMD 核显 · 关闭 host Vulkan",
  "version": "1.0.0",
  "author": "your-name",
  "description": "AMD 核显上 host 渲染在初始化 Vulkan 时崩溃，改用 swangle 后端。",
  "kind": "patch",
  "priority": 20,
  "match": { "platform": ["win32"], "gpuVendor": ["amd"] },
  "effect": { "gpuMode": "swangle", "notes": ["关闭 Vulkan 后帧率略低，但能稳定进入桌面"] },
  "evidence": { "symptom": "启动时黑屏后退出，日志含 Failed to initialize GL emulation" }
}
```

4. 校验：`node plugins/bin/validate.js <你的.json>`（通过输出 `✔ <id>`，退出码 0）。
5. 安装：把 JSON 拖进状态页，或放进 `app/plugins/`（同名 id 覆盖）。
6. 生效验证：启动引擎后看状态页「适配插件」面板命中理由，或读 `<data>/logs/applied.json` 与 `logs/app.log`。

---

## 9. 构建与打包

主构建脚本：`app/build/pack.js`（便携包，默认发布方式）；`app/electron-builder.yml` 是备选的 NSIS 安装包配置。

### 9.1 `pack.js` 的前置检查

运行前它会检查（`preflight()`）：

- `app/node_modules/electron/dist` 存在（否则提示先 `pnpm install`）；
- `package.json`、`src/main.js`、`src/preload.js`、`LICENSE` 齐全；
- `assets/PinyinIME.apk` 存在（缺失只 **警告**：打出来的包没有中文输入法）；
- `package.json.dependencies` 里的生产依赖在 `node_modules` 里（缺了运行时必需组件会直接报错）。

### 9.2 轻量版 vs 完整版

| | `npm run pack` | `npm run pack:full` |
|---|---|---|
| 产物目录 | `app/dist/zhulightApk-win64-portable` | `app/dist/zhulightApk-v<version>-win64-full` |
| 运行时 | 不打包，首次启动下载约 1.5GB | 把 `runtime/` 一起打进 `data/runtime` |
| 运行时来源 | — | `ZHULIGHTAPK_RUNTIME_DIR`，否则 `%APPDATA%\zhulightapk\runtime` |
| 适用 | 常规发布 / 体积小 | 离线分发 / 首次即用 |

可用环境变量：`ZHULIGHTAPK_PACK_OUT`（覆盖输出目录）、`ZHULIGHTAPK_RUNTIME_DIR`（完整版运行时来源）。

### 9.3 `pack.js` 做什么（按源码顺序）

1. **旧产物备份**：目标目录已存在时重命名为 `<OUT>.prev-<ISO 时间>`，不直接删（打包失败还能拿回上一版）；
2. **复制 Electron 运行时**：`node_modules/electron/dist` → 输出目录，删除 `resources/default_app.asar`；
3. **主程序改名**：`electron.exe` → `zhulightApk.exe`；
4. **语言包瘦身**：只保留 `zh-CN.pak` / `zh-TW.pak` / `en-US.pak`；
5. **删除无用文件**：`d3dcompiler_47.dll`（系统自带同名 DLL）、`LICENSES.chromium.html`；
   注意 `vk_swiftshader.dll` / `vulkan-1.dll` 不能删，那是 GPU 不可用时的兜底；
6. **复制应用本体**：`src`、`assets`、`plugins`、`LICENSE`、`NOTICE.md`、`package.json`、`README.md`
   → `<OUT>/resources/app/`；重建 `plugins/pristine/`（从 examples/keymaps 复制）；清空 `plugins/disabled/`；
   移除误带的 `resources/app/settings.json`；
7. **复制生产依赖**：`package.json.dependencies` 逐个复制；作用域包（`@napi-rs/lzma`）整段 scope 复制，
   原生二进制常挂在同 scope 下；
8. **预建数据目录**：`<OUT>/data/` + `data/README.txt`（说明「这里就是数据，删程序会一起删」）；
9. **完整版**：复制运行时到 `data/runtime`，并删除 `avd`、`_tmp`（用户数据不该进安装包）；
10. **生成入口 bat**：`zhulightApk-home.bat`、`-stop.bat`、`-uninstall.bat`、`-diagnose.bat`，
    UTF-8（带 BOM）+ `chcp 65001`，注释写明用途；
11. **产物校验**：见 9.5，任一项失败 `process.exit(1)`；
12. **提示下一步**：轻量版提示首次启动要下载运行时，并给出 `--full` 的用法；最后提示压 zip 分发。

### 9.4 产物目录结构（轻量版）

```
zhulightApk-win64-portable\
├─ zhulightApk.exe               ← electron.exe 改名
├─ *.dll / *.pak / *.bin / *.dat / locales\ / …   ← Electron 运行时
├─ resources\app\
│  ├─ src\                       ← 源码（无 asar）
│  ├─ plugins\                   ← 内置插件 + lib/bin/schema/pristine/disabled
│  ├─ assets\PinyinIME.apk
│  ├─ node_modules\@napi-rs\lzma\…
│  ├─ package.json / LICENSE / NOTICE.md / README.md
├─ data\
│  └─ README.txt                 ← 首次运行后 runtime/ avd/ logs/ settings.json… 出现
├─ zhulightApk-home.bat
├─ zhulightApk-stop.bat
├─ zhulightApk-uninstall.bat
└─ zhulightApk-diagnose.bat
```

### 9.5 产物校验清单

`pack.js` 末尾逐项检查（缺一项即失败）：

| 检查项 | 路径 |
|---|---|
| 主程序 | `zhulightApk.exe` |
| 应用入口 | `resources/app/src/main.js` |
| 状态页 | `resources/app/src/ui/status.html` |
| 插件运行时 | `resources/app/plugins/lib/registry.js` |
| 中文输入法 | `resources/app/assets/PinyinIME.apk` |
| MIT 许可证 | `resources/app/LICENSE` |
| 归属说明 | `resources/app/NOTICE.md` |
| 便携数据目录 | `data/README.txt` |
| home 入口 | `zhulightApk-home.bat` |

额外检查：`electron.exe` 必须已改名（否则用户会看到两个 exe）。最后打印输出目录与总大小。

### 9.6 备选：electron-builder（NSIS 安装包）

`app/electron-builder.yml` 定义了 NSIS 安装包构建：`appId: com.zhulight.apk`、`asar: false`、
`files` 白名单（含 `LICENSE`、`NOTICE.md`、`@napi-rs/lzma` 两个包）、`electronLanguages: zh-CN/en-US`、
`requestedExecutionLevel: asInvoker`。它不是默认发布路径（默认是便携 zip），但 `check-license.js` 会检查
该文件的 `files` 白名单是否包含 `LICENSE`、`copyright` 是否提及上游。

### 9.7 打包注意事项

- **先完全退出正在运行的 zhulightApk**，否则旧产物目录被占用，`pack.js` 会直接报「旧目录被占用」；
- 不要把本地 `data/`、`settings.json` 塞进 `resources/app/`（`pack.js` 会兜底删 `settings.json`，但 `data/` 不会自动清）；
- `app/dist/` 已被 `.gitignore` 忽略，发布产物不要提交仓库；
- 打包只读源码目录，不会修改源码树（但会写 `app/dist/`）。

---

## 10. 自检与测试

项目没有引入 Jest/Vitest 等测试框架，自检就是四个纯 Node 脚本 + 手工冒烟。所有命令都在 `app/` 目录执行
（`package.json` 的 scripts 工作目录是 `app/`）。

### 10.1 自检命令（4 条检查 + 1 条画像）

| npm script | 实际命令 | 检查什么 | 当前预期结果 |
|---|---|---|---|
| `npm run plugins:check` | `node plugins/bin/validate.js plugins` | 校验所有插件 JSON 是否符合 schema 与语义规则 | `12/12 通过`，退出码 0 |
| `npm run plugins:host` | `node plugins/bin/validate.js --host` | 打印本机画像（写 `match` 用） | 打印 `platform/arch/totalMB/cores/gpuVendor/…` |
| `npm run plugins:selftest` | `node plugins/bin/selftest.js` | 插件机制自测：校验/匹配/叠加/参数翻译/版本比较 | `31 通过 / 0 失败`，退出码 0 |
| `npm run check:wiring` | `node plugins/bin/check-wiring.js` | 静态接线：require 路径、IPC↔preload、preload↔status.js、DOM id、关键文件 | `结果：通过（1 个警告）`，退出码 0 |
| `npm run check:license` | `node plugins/bin/check-license.js` | MIT 合规 6 组 15 项 | `结果：全部通过（15 项）`，退出码 0 |

**为什么 `plugins:check` 是 12/12 而不是 6/6**：`app/plugins/` 下实际有 4 个 `examples/` + 2 个 `keymaps/`
共 6 个正式插件；`pristine/` 里还有同样 6 个备份。`validate.js` 的目录遍历**不排除 pristine**，
所以会重复校验，共 12 个。如果只想校验正式插件：

```powershell
node plugins/bin/validate.js plugins/examples plugins/keymaps
# 预期 6/6 通过
```

`check:wiring` 当前唯一的警告是「HTML 里这些 id 未被 JS 引用：`hero`, `heroLogo`, `aboutTitle`」，
属于样式/结构用的 id，不是错误。

### 10.2 各脚本的检查项（源码）

| 脚本 | 检查内容 |
|---|---|
| `validate.js` | 收集目标文件/目录（深度 ≤3）里所有 `format === 'zhl-plugin/1'` 的 JSON，逐个 `registry.check()`；输出 `✔/✘`、错误码与字段；`--json` 输出机器可读报告；退出码 0 全过 / 1 有拒绝 / 2 用法错误 |
| `selftest.js` | ① 合法插件通过；② 7 种非法插件被拒且原因码正确（E3002~E3008）；③ 9 项 match 语义；④ 4 项叠加顺序；⑤ 3 项禁用/不匹配；⑥ 4 项参数只产出白名单 flag；⑦ 3 项版本比较 |
| `check-wiring.js` | ① `src/`+`plugins/` 里 51 个文件的相对 `require` 全部可解析；② main 的 33 个 handle ↔ 两个 preload 的 33 个 invoke；③ status.js 的 26 个 `api.xxx` 调用 ↔ preload 暴露；④ status.js 的 62 个 `$('id')` ↔ HTML id；⑤ 16 个关键文件存在 |
| `check-license.js` | ① LICENSE 存在、版权行 `Copyright (c) 2026 ApkStart contributors`、MIT 全文三项条款；② package.json `license: MIT` + contributors 含 ApkStart contributors；③ electron-builder.yml `files` 含 LICENSE、`copyright` 提及上游（分发副本无构建配置时跳过）；④ status.html 显示 ApkStart / MIT / 完整版权行 / 上游地址；⑤ `src/core` 保留文件全部带来源声明、自研文件未被误标；⑥ `provision.js`/`sources.js` 的上游地址未被批量改名 |

### 10.3 手工冒烟清单（每次改动主流程后）

1. `npm run dev` 能打开状态页，DevTools 无报错；
2. `--status` 能显示检查项并停在 `need-setup` / `ready`；
3. 点「开始准备」能进入 `starting → … → ready`（本机缺运行时的情况下）；
4. 就绪后拖入一个 APK 能安装成功（看 `installing → ready` 与 `logs/app.log`）；
5. 状态页「停止引擎」后回到 `idle`；托盘菜单「重新启动引擎」可用；
6. 关窗口只隐藏不退出；托盘右键「退出」才真正退出；
7. 改一条插件后 `applied.json` 的 `applied`/`why` 符合预期；
8. 跑一遍第 10.1 的四条命令。

---

## 11. 编码约定

### 11.1 注释与许可头

- 注释用中文，解释**为什么**这么做、踩过什么坑，而不是复述代码。现有代码大量保留「实测踩过」的记录，改代码时不要删。
- 保留自上游的文件必须带文件头：

```js
/*
 * 本文件保留自 ApkStart（https://github.com/RoutineMiku/apkstart）。
 * Copyright (c) 2026 ApkStart contributors — MIT License。
 * 完整许可文本见项目根目录的 LICENSE 文件。
 * 修改时请保留本声明。
 */
```

- 本项目新写的文件**不要**带这个头；`check-license.js` 第 5 项会双向检查
  （保留文件缺声明、自研文件误标都会失败）。自研文件白名单见该脚本的 `OURS` 集合；
  新增自研文件记得同步加入 `OURS`，否则会被当成「保留文件」要求带声明。

### 11.2 依赖与模块

- 保持零依赖倾向：能用 Node 内置模块就不引包；确需新增运行时依赖，同步修改 `build/pack.js` 与 `electron-builder.yml`。
- 纯逻辑模块（`resources.js`、`orientation.js`、`pointer.js`、`keymap.js`、`doctor.js`、`pkgname.js` 等）
  刻意不依赖 Electron，便于 CLI/CI 直接 `require` 做单测。新模块尽量沿用这个分层。
- `'use strict'` 必写；CommonJS 导出，不做 ESM 混用。

### 11.3 错误处理

- **错误必须能归因到错误码**：面向用户的失败走 `errcodes.describe()` / `diagnose()`，生成 `{code,title,hint}`；
  不要把手写英文异常直接扔到状态页。
- 状态机只通过 `this.set(state, {detail})` 暴露失败；`detail` 是唯一文案来源。
- 失败不能拖垮主流程：插件/日志/通知/输入钩子等非关键路径的异常要 `try/catch` 并记日志（现有代码大量如此）。
- 超时必须有：用 `bootstrap.withTimeout()`，并 `timer.unref()` + `clearTimeout()`，避免进程被吊住。

### 11.4 日志

- 主进程日志统一走 `main.js` 的 `appLog()` → `core/logfile.append()`，写到 `<DATA_DIR>/logs/app.log`；
  超过上限（默认 2048KB，`append` 第三个参数）滚动为 `app.1.log`。
- 日志里要带 `state/stage`、错误码、以及关键决策原因（例如插件命中、迁移结果、spawn 失败）。
- 不要把日志写到程序目录或仓库目录（便携化后它们可能是只读的）。

### 11.5 文件与路径安全

- 任何来自外部的字符串（APK 包名、插件字段、拖入文件名）都不能直接拼路径/拼 shell 命令：
  用 `core/pkgname.js` 的 `validPackageName()` / `safeFilePart()`；文件名清洗参考 `main.js` 的
  `action:saveDroppedFile`（替换 `\ / : * ? " < > |`）。
- 删除/递归删除前先校验根路径：`uninstall.validateRoot()` 的规则（拒绝盘符根、浅目录、系统目录、用户主目录）
  是对所有危险 IO 的模板；`scan()` 必须在 `validateRoot()` 之后调用。
- JSON 读写：读取要容忍 UTF-8 BOM（`charCodeAt(0) === 0xfeff` 时 `slice(1)`），写盘用
  `tmp + rename` 原子替换；不要用 `deepMerge` 写「需要整体替换的空对象字段」（见 8.6 的坑）。

### 11.6 子进程与 Windows

- spawn 外部命令一律 `windowsHide: true` + 合理 `timeout`；
- 高频操作不要每次起 PowerShell（`agent.ps1` 常驻 + 本机 TCP JSON 协议，单次往返 <2ms）；
- 异步清理用 `detached + unref`（卸载 bat）；
- 不要依赖 asar：`agent.ps1`、`assets/PinyinIME.apk` 都需要真实路径。

### 11.7 状态页约定

- 渲染层只渲染 + 转发，不做业务判断；`STATE_TEXT`/`STATE_PHASE` 是状态到 UI 的唯一映射，新增状态要同步改。
- 新增 DOM id 后跑 `check:wiring`；新增 `api.xxx` 调用必须有 preload 实现。
- 不要在渲染层直接用 Node（`nodeIntegration: false`），需要什么能力就加 IPC 白名单。

### 11.8 版本与文案

- 用户可见文案用中文；错误提示必须给「下一步怎么办」（见 `CODES[*].hint`）。
- 版本号遵循 semver，改在 `app/package.json`；`pack.js` 的完整版目录名会带上版本号。
- 不要引入「永远不生效的假开关」：做不了的功能（如蓝牙）宁可从界面移除并写文档解释。

---

## 12. 发布流程

### 12.1 版本号

- 唯一权威版本号：`app/package.json` 的 `"version": "0.1.0"`。
- 升级时同步检查：`README`/文档里出现的版本引用、`app/electron-builder.yml` 的打包版本（自动取 package.json）、
  `app/dist/` 旧产物不需要改（gitignore）。
- 建议每次发布在 GitHub Release 里写「相对上一版改了什么 / 数据是否需要迁移」。

### 12.2 发布前检查清单

```powershell
cd app

# 1) 插件与接线自检（全部退出码 0）
node plugins/bin/check-wiring.js
node plugins/bin/selftest.js
node plugins/bin/validate.js plugins
node plugins/bin/check-license.js

# 2) 打包
npm run pack            # 或 npm run pack:full

# 3) 产物校验（看 [校验] 段是否全 ✓、最后是否“校验通过”）
# 4) 手工冒烟（见 10.3）
# 5) 压 zip 分发
Compress-Archive -Path app\dist\zhulightApk-win64-portable -DestinationPath app\dist\zhulightApk-win64-portable.zip -Force
```

### 12.3 打包与校验

- 轻量版产物名：`app/dist/zhulightApk-win64-portable/`；完整版：`app/dist/zhulightApk-v<version>-win64-full/`。
- 以 `pack.js` 的 `[校验]` 段为准：9 项必需文件 + `electron.exe` 已改名。失败会 `exit 1`。
- 分发前确认 `data/README.txt` 存在、`resources/app/LICENSE` 与 `NOTICE.md` 存在。
- 不带 `data/` 以外的用户数据；完整版记得 `data/runtime` 里没有 `avd` 与 `_tmp`（`pack.js` 已删）。

### 12.4 分发

- GitHub Releases 上传 zip（整个文件夹压缩，用户解压即用）。
- 发布说明建议包含：系统要求、首次启动需下载运行时（轻量版）、升级时「换程序不换 data」的提醒。
- 升级原则：**换程序，不换数据**——覆盖 `zhulightApk.exe`、`*.dll`、`resources\`、`locales\`、
  入口 bat、`LICENSE`、`NOTICE.md` 等程序文件，保留下 `data\`。
  注意：用户自装插件实际在 `resources\app\plugins\` 根目录下，整目录覆盖 `resources\` 会丢，
  升级前请提示用户备份 `resources\app\plugins\` 根目录里的自定义 JSON（`examples/`、`keymaps/` 会被新版覆盖）。

### 12.5 MIT 合规要点（必须逐条满足）

1. **LICENSE 全文保留**，版权行必须是 `Copyright (c) 2026 ApkStart contributors`，
   不能替换成自己的名字；MIT 三条关键条款不能删：
   `Permission is hereby granted`、`The above copyright notice and this permission notice shall be included`、
   `THE SOFTWARE IS PROVIDED "AS IS"`。
2. `app/package.json`：`license: "MIT"`，`contributors` 保留 ApkStart contributors 与 RoutineMiku。
3. 打包配置：`electron-builder.yml` 的 `files` 白名单包含 `LICENSE`；`copyright` 字段提及上游。
4. 界面可见归属：`status.html` 显示 ApkStart、MIT、完整版权行与 `RoutineMiku/apkstart` 链接（「关于」入口可达）。
5. 源码文件头：保留文件带上游声明；自研文件不误标。
6. 上游地址：`provision.js`/`sources.js` 不要出现 `RoutineMiku/zhulightapk` 这种批量改名错误。
7. 以上全部由 `node plugins/bin/check-license.js` 自动检查（15 项），发布前必须全过。

第三方组件（见 `NOTICE.md`）：Electron（MIT）、@napi-rs/lzma（MIT）、AOSP 拼音输入法（Apache-2.0）；
Android Emulator 与系统镜像由用户首次启动时从 Google 官方源下载，本项目不分发。

---

## 13. 常见坑与排障

### 13.1 开发环境类

| 坑 | 现象 | 处理 |
|---|---|---|
| `ELECTRON_RUN_AS_NODE` 被注入 | Electron 退化成 Node，启动即退/`app` undefined | 见 4.3；`$env:ELECTRON_RUN_AS_NODE = $null` |
| 找不到 `node` 命令 | `node plugins/bin/*.js` 报「无法识别」 | 把 Node 安装目录加进 PATH，或使用完整 Node 安装/IDE 终端；自检脚本本身不依赖 Electron |
| 开发模式数据在 `%APPDATA%` | 改了设置/删了数据却「没变化」 | 确认当前模式：`--diagnose` 的「数据目录」段会打印 `便携 / 用户目录`；开发模式数据在 `%APPDATA%\zhulightapk` |
| 跑 `check:*` 报错 | 常见是没在 `app/` 目录执行 | `cd app` 再跑；脚本默认 appRoot 是 `app/` |
| DevTools 没开 | `npm start` 不打开 | 用 `npm run dev`（`--dev` 才开 detached DevTools） |

### 13.2 编码类（最容易踩）

| 文件 | 正确编码 | 原因 |
|---|---|---|
| `src/core/win/agent.ps1`、`priority.ps1` | **UTF-8 with BOM** | PowerShell 5.1 读无 BOM 的 `.ps1` 会按系统 ANSI（936）解析，中文注释可能吃掉换行，导致 `Add-Type` 编译报「标记 { 无效」 |
| 分发的入口 bat（`pack.js` 生成） | **UTF-8 with BOM + `chcp 65001`** | 让 cmd 正确显示中文 |
| `uninstall.js` 生成的一次性卸载 bat | **GBK（代码页 936）** | cmd 按系统代码页解析 bat；中文路径下 UTF-8 写入的 `rmdir` 会拿到乱码路径、什么都删不掉。源码用 PowerShell `WriteAllText(..., GetEncoding(936))` 从 stdin 写入；失败兜底为 UTF-8 + `chcp 65001`（此时中文路径不可用） |

> 两套 bat 编码**不要混用**：入口 bat 是「给人看的中文提示」+ UTF-8；卸载 bat 是「给 rmdir 用的中文路径」+ GBK。

### 13.3 运行/便携类

| 坑 | 说明 |
|---|---|
| 便携目录不可写 | 落在 `Program Files`、只读网络盘、受控文件夹时，数据自动回退 `%APPDATA%\zhulightapk`（`DATA_FALLBACK_REASON` 记录原因）。此时不再是完全便携；插件目录同理回退 `%APPDATA%\zhulightapk\plugins`（仅加载生效） |
| 跨盘迁移被跳过 | 旧数据在新数据目录的另一个盘且 >800MB 时**不自动搬**（避免启动卡几分钟），需手动搬或把程序放到同盘 |
| 文件被占用 | `rename/rm` 报 `EPERM`：adb/qemu/emulator 进程还在跑。卸载脚本会把删不掉的如实报告，重启后可删；打包时旧产物被占用会直接报错，先退出程序 |
| 单实例锁 | `app.requestSingleInstanceLock()`；第二次启动不会开新实例，而是把 `--launch` / APK 参数交给已有实例，无参数则唤起状态页（见 `main.js` `second-instance`） |
| adb 端口冲突 | 本项目用 **5044**（刻意避开系统 5037），仍有冲突时看 `E2105`/`E2501` 提示；可用 `ANDROID_ADB_SERVER_PORT` 覆盖 |
| 中文/空格路径 | QEMU 对非 ASCII 路径敏感，`doctor.shortPath()` 会转短路径；不要把包放到很深的纯中文路径下排障 |
| 杀软/受控文件夹 | 可能拦截 `runtime` 写入或下载的组件，表现为 `E2402`/`E1101`；把包放到排除目录再试 |
| 大 APK 拖放 | Electron 33 拿不到路径，只能把内容经 IPC 传主进程；几百 MB 的包会占内存、速度慢，属已知取舍（`preload.js` 注释） |
| 状态页不自动隐藏 | 就绪后状态页**故意留在原地**（拖装 APK 与停止引擎的入口都在它上面）；关掉只是隐藏到托盘，引擎继续跑 |

### 13.4 已知源码问题（排障时别误判）

| 问题 | 证据 | 影响 |
|---|---|---|
| 通知不弹 | `main.js` 顶部解构没有 `Notification`，但 `notify()` 里直接使用 `new Notification(...)`；异常被 `try/catch` 吞掉。Electron 33 主进程不把 `Notification` 暴露为全局，按源码推断通知不会出现 | 「Android 已就绪」「仍在后台运行」等系统通知实际不出现；修法是在顶部从 `electron` 解构 `Notification` |
| 退出码未实现 | 全仓库没有 `process.exitCode`/`process.exit(n)`（除打包脚本失败时 `exit 1`） | `ARCH-A-CLI.md` 里的 0/10/20/30/40/50/60 退出码目前不存在，脚本不要依赖 |
| `--diagnose` 不含日志尾部 | `buildDiagnostics()` 只输出本机/数据目录/plugins applied，不读 app.log | 与旧文档「日志末尾 300 行」不符；需要日志时另行打开 `data\logs\app.log` |
| 插件 `verify` / 自动禁用未实现 | schema 有 `verify.autoDisableAfterFails`，代码中无消费方 | 插件失败不会自动禁用；`applied.json.result` 恒为 `pending` |
| `check`/`remedy` 插件未接入状态机 | `bootstrap` 的检查只用 `checklist`；错误路径不查 remedy | 写这类插件目前只校验、不产生实际行为 |

### 13.5 排障入口速查

| 想看什么 | 去哪 |
|---|---|
| 主进程日志 | `<data>\logs\app.log`（状态页「打开日志」/ 托盘「打开日志目录」） |
| 本次命中的插件与原因 | `<data>\logs\applied.json`；状态页插件面板 |
| 引擎/模拟器输出 | `<data>\logs\emulator.log` |
| 本机画像 + 数据目录模式 + 插件记录 | `zhulightApk --diagnose` 或状态页「复制诊断信息」 |
| 环境检查详情 | 状态页检查项列表（`checking`/`need-setup`/`error` 时显示） |

---

## 14. 贡献指引

### 14.1 仓库现状与首次开源

当前目录 **不是 git 仓库**（没有 `.git`），但 `.gitignore` 已经按开源仓库准备好。首次上传建议：

```powershell
cd zhulightApk
git init
git add .
git status        # 确认 node_modules / app/dist / _src / test-plugins / brand/out / data 未被加入
git commit -m "chore: initial import of zhulightApk"
git branch -M main
git remote add origin https://github.com/<you>/zhulightapk.git
git push -u origin main
```

> `.gitignore` 已忽略：`node_modules/`、`app/node_modules/`、`app/dist/`、`brand/out/`、`_src/`、
> `data/`、`*.log`、`test-plugins/`、`*.tmp`、`*.chunks.json`、系统/编辑器目录。
> 提交前务必确认 `data/` 与运行时没有被误提交（体积巨大且含个人数据）。

### 14.2 分支与提交建议

- `main` 保持可发布；功能用 `feat/<topic>`，修 bug 用 `fix/<topic>`，文档用 `docs/<topic>`。
- 提交信息建议 `type(scope): 摘要`，例如：
  - `feat(plugin): 实现 remedy 步骤执行`
  - `fix(bootstrap): waiting-adb 超时后错误码归因到 E2501`
  - `docs(handbook): 补充插件加载目录说明`
- 一次提交只做一件事；涉及行为变化时在 PR 描述里写清「改前/改后/如何验证」。

### 14.3 提交前必须跑

```powershell
cd app
node plugins/bin/check-wiring.js    # 动了 IPC/preload/UI 必须
node plugins/bin/selftest.js        # 动了插件运行时必须
node plugins/bin/validate.js plugins  # 动了内置插件必须
node plugins/bin/check-license.js   # 动了 LICENSE/package.json/status.html/文件头必须
```

另外：动了打包相关（`build/pack.js`、`entries/`、`assets/`）要实际跑一次 `npm run pack` 并检查 `[校验]` 全过；
动了启动链路要做 10.3 的手工冒烟。

### 14.4 代码审查关注点

1. **许可**：新增/修改文件头是否符合「保留 vs 自研」规则；`check-license` 是否仍全过。
2. **错误归因**：新失败路径是否落到错误码；提示是否给用户下一步。
3. **状态机**：新状态/阶段是否同步 `STATE`、`ui/status.js` 的 `STATE_PHASE`/`STATE_TEXT`、文档。
4. **IPC**：通道是否两边都注册；preload 是否按最小权限暴露；`check-wiring` 是否仍通过。
5. **数据安全**：是否只在 `DATA_DIR` 内读写；路径是否校验；是否遵守便携化（不要写 `%APPDATA%` 以外的散落文件）。
6. **零依赖**：新依赖是否必要；打包两处配置是否同步。
7. **Windows 兼容**：编码、路径、子进程 `windowsHide`、文件占用。

### 14.5 如何写插件并贡献

1. 读 `docs/PLUGIN-SPEC.md`，用 `prompts/PLUGIN-AUTHORING-PROMPT.md` 让 AI 起草；
2. `node plugins/bin/validate.js --host` 采集本机画像；
3. 写 JSON（`format` / `id` / `kind` / `match` / `effect` / `evidence` 必填，字段名以 schema 为准）；
4. `node plugins/bin/validate.js <file>` 通过后，再考虑放进 `app/plugins/examples/`（机器适配）或
   `app/plugins/keymaps/`（按键映射）并同时复制到 `app/plugins/pristine/`（打包时 `pack.js` 会重建 pristine，
   但本地仓库保持一份便于「恢复内置」）；
5. 跑 `node plugins/bin/selftest.js`（它读 `examples/amd-igpu-host-vulkan-crash.json` 做自测，改动该文件要谨慎）；
6. PR 里附上：命中条件、证据（日志/现象）、预期效果、验证方式。

### 14.6 欢迎补的缺口（当前未完成项）

- 消费 `kind: check`：把插件检查项并入 `checklist` 结果（注意：`checklist` 在插件加载之前跑，需要调序或二次检查）。
- 消费 `kind: remedy`：错误路径按 `effect.remedy.errorCodes` 查插件，展示 `steps`。
- 执行 `effect.guestBootCommands`：在引擎就绪后按固定动词表执行 adb 命令（**不要**放开任意 shell）。
- `verify` + `autoDisableAfterFails`：启动结果回写 `applied.json.result`，失败累计后自动停用插件。
- CLI 退出码（`ARCH-A-CLI.md` 已定义，代码未实现）。
- 状态页通知：修 `main.js` 的 `Notification` 引用。
- 单元测试框架化（目前是四个纯 Node 脚本，可在此基础上扩展）。

---

## 附录 A. 关键文件索引

| 想做的事 | 先读这个 |
|---|---|
| 启动链路 / 状态机 | `app/src/core/bootstrap.js`、`app/src/main.js` |
| 环境检查项 | `app/src/core/checklist.js`、`app/src/core/preflight.js` |
| 运行时部署/下载 | `app/src/core/deploy.js`、`provision.js`、`sources.js`、`download.js` |
| 引擎/模拟器参数与降级 | `app/src/core/engine.js`、`emulator.js`、`doctor.js` |
| APK 安装 | `app/src/core/installer-lite.js`、`apk.js`、`axml.js`、`arsc.js`、`zip.js` |
| 错误码与归因 | `app/src/core/errcodes.js`、`docs/ARCH-A-ERROR-CODES.md` |
| 数据目录/设置/迁移 | `app/src/core/store.js` |
| 插件运行时 | `app/plugins/lib/registry.js`、`app/plugins/schema/zhl-plugin-1.schema.json` |
| 插件管理（增删启停） | `app/src/core/plugin-manager.js`、`app/src/core/plugin-effect.js` |
| 状态页 | `app/src/ui/status.html|js|css`、`app/src/preload.js` |
| 按键映射 | `app/src/core/input.js`、`keymap-engine.js`、`keymap-store.js`、`app/src/ui/keymap.*` |
| 打包 | `app/build/pack.js`、`app/electron-builder.yml`、`app/entries/*.bat` |
| 卸载 | `app/src/core/uninstall.js`、`app/src/main.js`（`--uninstall` / `uninstall:*` IPC） |
| 自检 | `app/plugins/bin/*.js` |

## 附录 B. 命令速查

```powershell
# 开发
cd app
pnpm install
$env:ELECTRON_RUN_AS_NODE = $null
npm start
npm run dev

# CLI（打包后的 exe 或 electron . 后接参数）
zhulightApk.exe                       # 进 Android 桌面
zhulightApk.exe <路径.apk>            # 启动 + 安装（可多个）
zhulightApk.exe --launch <包名>       # 启动 + 拉起应用
zhulightApk.exe --status              # 只开状态页，不启动引擎
zhulightApk.exe --stop                # 停引擎
zhulightApk.exe --diagnose            # 诊断报告
zhulightApk.exe --uninstall           # 删除整个便携包（不可撤销）

# 自检
node plugins/bin/check-wiring.js
node plugins/bin/selftest.js
node plugins/bin/validate.js plugins
node plugins/bin/validate.js --host
node plugins/bin/check-license.js

# 打包
npm run pack
npm run pack:full

# 便携数据目录模拟（开发时）
$env:ZHULIGHTAPK_DATA_DIR = 'D:\zhl-dev-data'
```

## 附录 C. 文档与源码不一致清单

> 以下为编写本手册时逐项对照源码发现的不一致，供维护者修正其他文档（`README.md`、`docs/ARCH-A-*.md`、`docs/PLUGIN-SPEC.md`）。
> 本手册以源码为准；如源码后续变更，请同步更新本附录。

| # | 文档位置 | 文档说法 | 源码事实 |
|---|---|---|---|
| 1 | `README.md` 插件示例（**已修正**） | `"schema": "zhl-plugin/1"`；`"match": { "gpuVendor": "amd" }` | schema 要求 `"format": "zhl-plugin/1"`，`gpuVendor` 是数组（`["amd"]`）；照抄该示例会被 `E3001` 拒绝 |
| 2 | `README.md` / `PLUGIN-SPEC.md`（**已修正**） | 「三种插件」 | 实现支持 4 种 `kind`（patch/check/remedy/keymap）；schema `kind` 枚举四项 |
| 3 | `README.md` 插件顺序（**已修正**） | 「多条插件按 priority 从高到低应用」 | `resolve()` 先按 match 具体度升序、再按 priority 升序排序，**后面的覆盖前面的**（即具体度高、priority 大者最终生效） |
| 4 | `ARCH-A-CLI.md`、根 `README.md`（**已修正**） | 用户插件目录 `<程序目录>\plugins\` | 实际 `pluginRoot = APP_ROOT/plugins`，打包后是 `<安装根>\resources\app\plugins`；升级整目录覆盖 `resources\` 会丢用户插件 |
| 5 | `ARCH-A-CLI.md` §2 | 定义了 0/1/2/10/20/30/40/50/60 退出码 | 源码没有任何 `process.exitCode` 设置，退出码不成立 |
| 6 | `ARCH-A-LAUNCH-FLOW.md` §1 | 阶段 1 超时 20s；就绪后「隐藏状态页到托盘」 | `TIMEOUT.checking = 25000`；`main.js` 明确改为就绪后**不自动隐藏**（注释解释了原因） |
| 7 | `ARCH-A-LAUNCH-FLOW.md` §2 | 阶段 5'「拉起指定应用」超时 60s | `TIMEOUT.launching = 60000` 常量存在但 `launch()` 未使用 `withTimeout`，实际无超时 |
| 8 | `ARCH-A-CLI.md` §4.1 | 单实例收尾靠 `owner.pid` 比对 | 源码没有 `owner.pid`；只有 `second-instance` 参数分发 |
| 9 | `ARCH-A-CLI.md` §4 | AUMID `zhulightapk.app` | 源码无 AUMID；`electron-builder.yml` 的 `appId` 是 `com.zhulight.apk` |
| 10 | `ARCH-A-CLI.md` §1.1 / §5 | `--diagnose` 含「日志末尾 300 行」；APK 缓存路径 `%APPDATA%\zhulightapk\apks\<pkg>.apk` | `buildDiagnostics()` 不读日志；APK 缓存在 `<DATA_DIR>\apks\`，`installer-lite` 用 `<pkg>.apk`、`store.apkPath()` 另有 `<pkg>-<version>.apk` 形式 |
| 11 | `PLUGIN-SPEC.md` §5 / `ARCH-A-CLI.md` §6 | 插件「启动成功标记生效 / 失败按 `verify.autoDisableAfterFails` 自动禁用」，`applied.json.result: boot-ok` | 无 verify/自动禁用实现；`applied.json.result` 固定 `pending` |
| 12 | `PLUGIN-SPEC.md` §7 | `kind=check` 追加检查项、`kind=remedy` 给错误码配修复步骤 | 两者仅被校验/记录，状态机无消费方；`guestBootCommands` 同样只解析未执行 |
| 13 | `app/README.md`「目录」/「已验证项」 | `errcodes.js` 38 个错误码；检查超时 20s 等 | `CODES` 实际 47 个具名码 + `UNKNOWN` |
| 14 | `ARCH-A-ERROR-CODES.md` §E4xxx | 只列 `E2401`/`E2402` | 源码 `E2401`~`E2407` 共 7 个（下载冷却/中断/不稳定/不完整/空间不足等） |
| 15 | 仓库根 `plugins/` 旧副本 | 已删除 | 旧副本的 `registry.js`/schema 过期、不参与运行与打包；仓库只保留 `app/plugins/` |
| 16 | `docs/ARCH-A-CLI.md` / `README.md` 插件可写回退 | 「插件目录不可写时回退 `%APPDATA%\zhulightapk\plugins`」 | 回退只对**加载**生效；管理界面的写操作固定写首选目录（`plugin-manager.pluginRoot()`），只读时会失败 |
| 17 | `app/src/core/provision.js` 头部注释 | 运行时文件「都放在 `%APPDATA%\zhulightapk\runtime`」 | 实际由 `store.DATA_DIR` 派生（便携时在包内 `data\runtime`，可用 `settings.runtime.dir` 改） |
| 18 | `app/src/core/win/agent.ps1` 头部注释 | 「ASCII only」 | 文件实际是带 BOM 的 UTF-8（含中文注释），且 PowerShell 5.1 需要 BOM |
| 19 | 本手册任务描述中的路径 | `plugins\bin\check-wiring.js` / `check-license.js`（仓库根） | 这两个脚本只在 `app/plugins/bin/` 下 |

**已知源码问题（非文档不一致，但排障会撞上）**：

- `app/src/main.js` 的 `notify()` 使用未解构导入的 `Notification`（顶部只解构了
  `app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, dialog`）。按源码推断会抛
  `ReferenceError` 并被 `try/catch` 吞掉，系统通知因此不出现；修复方式是补上 `Notification` 的解构导入。
- `app/src/main.js` 的 `ipcMain.on('drag:apk')` 没有任何 preload 发送方使用，属保留的兼容入口。

---

*本手册由源码逐文件核对后编写；若你修改了第 5/6/7/8/9 章涉及的行为，请同步更新对应章节与附录 C。*
