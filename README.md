<p align="center">
  <img src="brand/zhulightApk-icon/png/logo-256.png" width="120" alt="" />
</p>

<h1 align="center">zhulightApk</h1>

<p align="center">
  <b>Windows 上双击即进 Android 桌面的便携启动器</b><br />
  把 APK 拖进窗口就装，程序和全部数据装在一个文件夹里。
</p>

<p align="center">
  <img src="docs/shots/android-desktop.png" width="230" alt="Android 桌面" />
</p>

<p align="center">
  <sub>
    双击 <code>zhulightApk.exe</code> 之后就是这个样子 —— 真机实拍，Android 14 桌面（720×1280）
  </sub>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#插件安装区">插件安装区</a> ·
  <a href="#升级区">升级区</a> ·
  <a href="docs/DEVELOPER-HANDBOOK.md">开发者手册</a> ·
  <a href="#许可与致谢">许可</a>
</p>

> 本项目基于 [ApkStart](https://github.com/RoutineMiku/apkstart) 裁剪重做，遵循 MIT 许可发布。
> Copyright (c) 2026 ApkStart contributors。完整许可见 [LICENSE](LICENSE)，上游归属与修改说明见 [NOTICE.md](NOTICE.md)。

---

## 这是什么

zhulightApk 是一个 Windows 上的 Android 启动器：

- **它是启动器，不是模拟器** —— 底层直接用 Google 官方的 Android Emulator 引擎（首次使用时从官方源下载），不重写内核；
- **没有前端管理系统** —— 去掉了原版 ApkStart 的应用网格、九类设置页和多语言，只保留一个轻量状态页；
- **便携优先** —— 程序、运行时、系统镜像、AVD、设置、日志全都在 `<程序目录>\data`，整个文件夹拷走就是完整搬迁。

## 与 ApkStart 相比

上游 [ApkStart](https://github.com/RoutineMiku/apkstart) 的定位是 **「安卓应用运行器：让安卓应用像 Windows 原生软件一样被安装和使用」** —— 双击 `.apk` 装、每个应用一个桌面图标、一个独立窗口、文件互通、多语言。

zhulightApk 换了一条路：**双击进 Android 桌面，把 APK 拖进来装**。两者底层引擎是同一套，差别在壳层。

### 优点（相对原版）

| 优点 | 说明 |
|---|---|
| **双击进桌面，而不是进一个应用窗口** | 原版每次只打开一个应用的壳窗口；本版启动即进 Android 桌面，能同时看到所有应用，接近真手机体验。 |
| **拖拽安装，不依赖系统文件关联** | 原版要注册 `.apk` 关联、生成桌面 `.lnk`、建开始菜单分组，安装流程长且会改注册表；本版把 APK 拖进窗口就是安装，不写 HKCU，也不留快捷方式垃圾。 |
| **真·便携** | 原版数据在 `%APPDATA%\apkstart` 和 `%USERPROFILE%\ApkStartShared`；本版程序 + 运行时 + 镜像 + AVD + 设置 + 日志全在 `data\`，文件夹搬走 = 数据一起走。 |
| **体积与常驻开销更低** | 删掉前端管理系统、应用级窗口层、在线更新、定时巡检（`autodebug`）；`src/` 下 JS 从 55 个 / 约 2.2 万行降到 45 个 / 约 1.65 万行，且没有后台轮询。 |
| **错误可归因** | 启动失败不再是一串 `INSTALL_FAILED_*` 或 `UNKNOWN`，而是落到具体错误码（`E1101`~`E2707`、插件段 `E30xx`），并给出修复建议。 |
| **声明式插件替代 `drivers.js`** | 原版机器适配靠 `drivers.js` + 手写 JSON 驱动表；本版用 `zhl-plugin/1` 插件（`patch` / `check` / `remedy` / `keymap`），可校验、可停用、可回滚，能交给 AI 生成，且不含可执行代码。 |
| **按键映射在默认配置下真的能用** | 原版键盘映射监听壳窗口的 `keydown`，但默认 `windowEmbed=false` 时键盘被 Qt 吃掉 —— 功能空转。本版改到低级键盘钩子（`WH_KEYBOARD_LL`），只在模拟器窗口前台时生效。 |
| **横屏 / 摄像头 / 性能档位直接在状态页切换** | 原版散在设置页里；本版状态页就能选竖屏/横屏、摄像头三档、资源模式。 |
| **界面只有中文但很轻** | 原版有 7 个 i18n JSON（约 476KB）与多语言面板；本版界面只保留中文，错误文案统一走错误码表，界面开销小。 |
| **升级/卸载语义清晰** | 便携版卸载就是删整个文件夹；升级只覆盖程序文件、保留 `data\`。原版升级链路（双源测速/增量替换）更复杂。 |

### 缺点（相对原版）

| 缺点 | 说明 |
|---|---|
| **没有应用图标 / 桌面快捷方式** | 原版会从 APK 离线提取图标、转成多尺寸 ICO、生成桌面和开始菜单 `.lnk`；本版只在状态页显示图标，装完后要在 Android 桌面里找应用。 |
| **没有文件互通** | 原版的 `%USERPROFILE%\ApkStartShared` ↔ Android `/sdcard/ApkStartShared` 双向同步被删掉了；本版数据只在 Android 里。 |
| **没有图形化管理** | 原版有应用列表、九类设置页（Wi-Fi/音量/字体/密度等）、内置手册；本版只有状态页 + 硬件/性能/插件几块，改 Wi-Fi 之类的只能进 Android 设置。 |
| **没有多语言** | 原版可切换英文界面；本版只有中文。 |
| **没有在线更新** | 原版有双源测速、增量替换；本版靠手动下载新包覆盖程序文件。 |
| **没有定时巡检 / 系统通知** | 原版有 `autodebug` 定时巡检与通知；本版只在状态页按需探测 —— 更省开销，但问题不会主动提醒。 |
| **不保证大型应用可跑** | 两者底层一样（ARM 转译层），但本版只保证「启动器 + 装 APK」这条链路；QQ/微信能否登录仍要实测。 |
| **蓝牙缺失** | 模拟器走 RootCanal 软件蓝牙，而 Windows 不向第三方程序暴露 HCI 层，两者平台上都做不到；本版把选项直接移除，避免留下永远不生效的开关。 |
| **改名带来一次重部署** | 数据目录改名后，机器上已有的 ApkStart AVD 不复用，首次启动要重新部署镜像（约 1.1GB）。 |
| **插件系统有一部分还没接通** | `check` / `remedy` 只被校验和记录，状态机尚未消费；`guestBootCommands` 只解析未执行；`applied.json.result` 恒为 `pending`。这点手册里也如实标注了。 |

### 一句话总结

| 如果你要… | 选 |
|---|---|
| 像 Windows 软件一样：双击 APK 装、桌面图标、应用独立窗口、文件互通、多语言 | **ApkStart** |
| 像手机一样：双击直接进 Android 桌面、拖 APK 就装、整包搬走 | **zhulightApk** |

两者共享同一套 Android 引擎，所以「能不能跑某个应用」的答案基本一致；差别在壳层体验与开销。

## 特性

| 特性 | 说明 |
|---|---|
| **双击进桌面** | 启动即进 Android 桌面；`--launch <包名>` 可直接打开指定应用 |
| **拖拽安装** | `.apk` / `.xapk` / `.apks` 拖进窗口即装；离线解析预检，ARM-only 应用自动切镜像 |
| **真·便携** | 数据全部在 `data\`，不写 `%APPDATA%`（不可写时才回退） |
| **声明式插件** | JSON 描述「什么机器 → 加什么启动参数」，不含可执行代码 |
| **按键映射** | 鼠标/键盘低级钩子 + adb 注入，游戏可配键位 |
| **横屏 / 摄像头** | `1280×720` 横屏、主机摄像头直通 |
| **轻量状态页** | 启动阶段、错误码、日志路径、一键重试 / 诊断 |
| **零第三方依赖** | 除原生 lzma 解压外不引第三方包 |

## 系统要求

| 项 | 要求 |
|---|---|
| 系统 | Windows 10 / 11 x64 |
| 虚拟化 | 需开启（WHPX / Hyper-V），BIOS 中开启 VT-x / AMD-V |
| 内存 | 8 GB 起，16 GB 更稳（瓶颈通常在整机内存） |
| 磁盘 | ≥ 10 GB 可用（运行时代 ~1.5 GB + 数据分区） |
| 网络 | 首次使用需联网下载 Android 运行时（约 1.5 GB） |

## 快速开始

1. 到 [Releases](../../releases) 下载 `zhulightApk-win64-portable.zip`；
2. 解压到**可写目录**（例如 `D:\zhulightApk`）；
   > 放在 `Program Files`、只读盘或受控文件夹也能跑，但数据会自动回退到 `%APPDATA%\zhulightapk`，此时不再是完全便携。
3. 双击 `zhulightApk.exe`；
4. 首次启动点「开始准备」，等待运行时就位（约 1.5 GB，只下载一次）；
5. 进入 Android 桌面后，把 APK 拖进窗口即可安装；之后每次双击都直接进桌面。

### 界面

状态页只有一屏，把「现在到哪一步、还差什么、下一步做什么」讲清楚。
下面四张是真实运行时的状态页：

<table>
<tr>
<td align="center"><img src="docs/shots/status-need-setup.png" width="230" alt="检查环境" /><br /><sub>检查环境 · 运行时未安装</sub></td>
<td align="center"><img src="docs/shots/status-starting.png" width="230" alt="启动引擎" /><br /><sub>启动引擎 · 展开系统镜像</sub></td>
</tr>
<tr>
<td align="center"><img src="docs/shots/status-booting.png" width="230" alt="正在开机" /><br /><sub>正在开机 · 等 adb 连上</sub></td>
<td align="center"><img src="docs/shots/status-ready.png" width="230" alt="已就绪" /><br /><sub>已就绪 · 拖 APK 进来装</sub></td>
</tr>
</table>

<p align="center">
  <img src="docs/shots/android-desktop.png" width="200" alt="Android 桌面" />
  <br /><sub>双击启动后就是 Android 14 桌面（真机实拍，720×1280）</sub>
</p>

### 命令行

```bat
zhulightApk.exe                     :: 进 Android 桌面
zhulightApk.exe --launch <包名>      :: 直接打开指定应用，如 --launch com.tencent.mobileqq
zhulightApk.exe --status            :: 只打开状态页
zhulightApk.exe --stop              :: 停止引擎
zhulightApk.exe --diagnose          :: 输出诊断报告到 data\logs
zhulightApk.exe --uninstall         :: 删除整个便携包（不可撤销）
```

---

## 插件安装区

插件用来做**机器适配**：同一套引擎跑在不同显卡 / CPU / 内存 / 驱动上，需要不同的启动参数、不同的自检、不同的补救动作。插件不是代码，是 JSON —— 只改启动参数，不引入可执行脚本。

### 三种安装方式

| 方式 | 操作 |
|---|---|
| **拖拽** | 把插件 `.json` 文件直接拖到 zhulightApk 窗口上 |
| **按钮** | 状态页「适配插件」面板 → **安装插件** → 选择 JSON 文件 |
| **手动** | 把 JSON 放进插件目录后重启程序（开发模式是 `app\plugins\`） |

> **插件目录**：打包版是 `<程序目录>\resources\app\plugins\`，开发模式是 `app\plugins\`。
> 该目录不可写时（如程序放在 `Program Files` 且未提权），自动回退 `%APPDATA%\zhulightapk\plugins`，
> 状态页会提示「插件目录已回退」。

### 插件是什么

```jsonc
{
  "format": "zhl-plugin/1",
  "id": "amd-igpu-host-vulkan-crash",
  "name": "AMD 核显 · 关掉 Vulkan 走 GL 渲染",
  "kind": "patch",
  "priority": 20,
  "match": {
    "platform": ["win32"],
    "gpuVendor": ["amd"]
  },
  "effect": {
    "gpuMode": "host",
    "emulatorArgs": { "-feature": "-Vulkan" }
  }
}
```

- `match` 命中后叠加 `effect`。多条插件同时命中时：**先按 match 具体度从泛到具体，再按 `priority` 从小到大**，后应用的覆盖前面的 —— 所以针对性补丁写大 priority，宽泛兜底写 0 或负数（无差别命中的插件 priority 必须 ≤ 0）；
- `kind` 支持 4 种：`patch`（改启动参数）、`check`（自检项）、`remedy`（补救动作）、`keymap`（按键映射）；
- 内置插件随包分发（`examples/`、`keymaps/`、`pristine/`），**只能停用不能物理删除**；删掉的也可以用「恢复内置」还原，自己装的插件可以真删。

完整规范见 [docs/PLUGIN-SPEC.md](docs/PLUGIN-SPEC.md)。

### 自己写插件

把 [prompts/PLUGIN-AUTHORING-PROMPT.md](prompts/PLUGIN-AUTHORING-PROMPT.md) 丢给任意 AI，它就知道怎么写；写完用仓库里的校验器跑一遍：

```bat
npm run plugins:check      :: 校验插件 JSON 是否符合 schema
npm run plugins:selftest   :: 用内置样例跑一遍匹配逻辑
```

---

## 升级区

便携版的升级原则：**换程序，不换数据。**

### 从旧版本升级

1. **完全退出** zhulightApk（托盘图标右键退出，或运行 `zhulightApk.exe --stop` 后关闭窗口）；
2. 下载新版 `zhulightApk-win64-portable.zip` 并解压；
3. 用新版覆盖旧目录里的**程序文件**：
   - `zhulightApk.exe`、`*.dll`、`*.pak`、`*.bin`、`*.dat`
   - `resources\`、`locales\`
   - `zhulightApk-*.bat`、`LICENSE`、`NOTICE.md`、`version`
4. **保留 `data\` 目录** —— Android 应用、已装 APK、运行时、镜像、设置都在里面；
5. 重新双击 `zhulightApk.exe` 即可。

> 升级时**不要删 `data\`**：删了等于重装，已装应用、登录态、运行时都要重来。
> 想干净重装的人，直接删整个文件夹再解压新版即可。

### 数据在 `%APPDATA%` 的回退模式

如果之前把程序放在了不可写目录，数据会存在 `%APPDATA%\zhulightapk`。升级时同样只覆盖程序文件即可，数据目录不用动。

### 从旧版数据迁移

新版首次以便携模式启动时，如果检测到 `%APPDATA%\zhulightapk` 有旧数据，会**一次性搬进** `data\`（同盘 rename，跨盘体积过大则跳过并写日志）。以后就都在包里了。

### 插件与升级

插件和程序放在一起，不在 `data\` 里，所以升级时要多一步：

- **内置插件**在 `resources\app\plugins\{examples,keymaps,pristine}\`，跟着新版一起更新；
- **自己装的插件**在 `resources\app\plugins\` 根目录（`*.json`）；
- 覆盖 `resources\` 会把自装插件一起覆盖 —— 升级前先把 `resources\app\plugins\` 下的 `*.json` 复制出来，升级后放回即可；或者只覆盖 `resources\app\src`、`resources\app\assets`、`resources\app\package.json` 等程序文件，保留整个 `resources\app\plugins\`（代价是内置插件不会更新）。
- 插件目录不可写回退到 `%APPDATA%\zhulightapk\plugins` 时，升级也不动它。

### v0.1.0 修复记录

以下是 v0.1.0 之后修掉的几个真实缺陷。如果你用的是 v0.1.0 的便携包，**建议重新下载最新版**：

| 问题 | 症状 | 原因 | 修复 |
|---|---|---|---|
| **打包漏掉原生二进制** | 全新安装后一直卡在「需要准备运行时」，展开系统镜像失败，Android 起不来 | `@napi-rs/lzma` 的原生二进制在**平台子包** `@napi-rs/lzma-win32-x64-msvc` 里；pnpm 只把直接依赖链进 `node_modules`，平台包没进打包产物 | `build/pack.js` 改为从 `.pnpm` store 里按需捞出带 `.node` 的平台包一并复制 |
| **`data\README.txt` 中文乱码** | 记事本打开是一堆 `鏁版嵁鐩綍` | 文件写成无 BOM 的 UTF-8，Windows 记事本/资源管理器默认按 GBK 解读 | 写入时加 UTF-8 BOM |
| 文档与实现不符 | 手册里写「不是 git 仓库」「三种插件」`plugins/` 目录写错位置 | 文档写于开源前 | 已逐条更正（见开发者手册附录 C） |

> 第一个问题特别说明：它在**已装好的机器上不会触发**（旧包已展开过镜像），
> 但**新下载的干净包必现**。所以如果你的包是「全新解压、从没成功进过桌面」，
> 那多半就是这个原因，请下载最新版。

---

## 目录结构

```
zhulightApk/
├─ app/                     Electron 主体
│  ├─ src/
│  │  ├─ main.js            主进程：窗口、IPC、生命周期、CLI
│  │  ├─ preload.js         渲染进程 API 边界
│  │  ├─ core/              引擎层（bootstrap / engine / emulator / provision / adb / …）
│  │  └─ ui/                轻量状态页（status.html / status.js / status.css）
│  ├─ plugins/              插件运行时 + 内置插件 + 校验工具
│  ├─ build/pack.js         便携包打包 + 产物自检
│  └─ package.json
├─ docs/                    架构、插件规范、开发者开发手册
├─ prompts/                 AI 写插件提示词
├─ brand/                   Logo 源文件与生成脚本
├─ LICENSE                  MIT 许可全文
└─ NOTICE.md                上游归属与修改说明
```

## 开发

想改代码、写插件或自己发版，先看 **[开发者开发手册](docs/DEVELOPER-HANDBOOK.md)**，里面覆盖：

- 本地开发环境与 `electron .` 启动（含 `ELECTRON_RUN_AS_NODE` 的坑）
- 状态机、错误码、IPC 通道清单
- 数据目录与便携化实现
- 插件系统内部结构
- 构建打包与发布流程
- 编码约定与常见坑

更多架构文档见 [docs/](docs/)：

| 文档 | 内容 |
|---|---|
| [ARCH-A-LAUNCH-FLOW.md](docs/ARCH-A-LAUNCH-FLOW.md) | 启动流程与状态机 |
| [ARCH-A-ERROR-CODES.md](docs/ARCH-A-ERROR-CODES.md) | 错误码对照表 |
| [ARCH-A-CLI.md](docs/ARCH-A-CLI.md) | 命令行与数据目录 |
| [PLUGIN-SPEC.md](docs/PLUGIN-SPEC.md) | 插件规范 `zhl-plugin/1` |
| [ARCH-A-TRIM-LIST.md](docs/ARCH-A-TRIM-LIST.md) | 相对上游的裁剪清单 |
| [BLUETOOTH-LIMITATION.md](docs/BLUETOOTH-LIMITATION.md) | 为什么没有蓝牙（证据链） |

## 常见问题

**能跑 QQ / 微信吗？**
不保证。引擎走 ARM 转译，大型应用兼容性有限；能不能装、能不能登录以实测为准。本项目只保证「启动器 + 安装 APK」这条链路。

**为什么没有蓝牙？**
架构上做不到：模拟器用 RootCanal 软件蓝牙控制器，而 Windows 不向第三方程序暴露 HCI 层。查证过程与证据见 [docs/BLUETOOTH-LIMITATION.md](docs/BLUETOOTH-LIMITATION.md)。界面上留一个永远不生效的开关比不做更糟，所以直接移除。

**提示虚拟化未开启（WHPX）？**
进 BIOS 打开 VT-x / AMD-V，Windows 里勾选「Hyper-V」或「虚拟机平台」组件，然后重跑 `zhulightApk.exe --diagnose` 看检查项。

**数据到底存在哪？**
默认全在 `<程序目录>\data`。程序放在不可写目录时回退 `%APPDATA%\zhulightapk`，`--diagnose` 的「数据目录」段会写明当前模式。

**怎么卸载？**
`zhulightApk.exe --uninstall`，或状态页「关于」→「删除整个便携包」。便携模式下卸载就是删掉整个文件夹（程序 + 数据 + 运行时 + 设置），不可撤销。

**能放 U 盘里带走吗？**
可以，整个文件夹拷走即可；但 Android 数据分区对随机读写速度敏感，U 盘体验会明显变慢，建议放在本机 SSD。

## 许可与致谢

本项目遵循 **MIT License**，版权声明为 `Copyright (c) 2026 ApkStart contributors`，完整全文见 [LICENSE](LICENSE)。

- 上游项目：[ApkStart](https://github.com/RoutineMiku/apkstart)（作者 RoutineMiku 与 ApkStart contributors）
- 修改与删除内容见 [NOTICE.md](NOTICE.md)
- 第三方组件：Electron（MIT）、[@napi-rs/lzma](https://github.com/napi-rs/napi-rs)（MIT）、AOSP 拼音输入法（Apache-2.0）
- Android Emulator 与系统镜像由 Google 提供，首次使用时从官方源下载，不随本项目分发

MIT 许可要求在所有副本中保留版权与许可声明，所以程序内「基于 ApkStart · MIT」入口、`LICENSE`、`NOTICE.md` 都会随包分发。
