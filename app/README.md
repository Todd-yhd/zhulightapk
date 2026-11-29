# zhulightApk

> **本项目基于 [ApkStart](https://github.com/RoutineMiku/apkstart) 裁剪重做。**
> Copyright (c) 2026 ApkStart contributors — MIT License。
> 完整的许可文本见 [LICENSE](LICENSE)，上游归属与修改说明见 [NOTICE.md](NOTICE.md)。

**Windows 上的 Android 启动器：双击进入 Android 桌面，把 APK 拖进来就能装。**

去掉了原版 ApkStart 的应用管理系统，只保留底层 Android 运行引擎、轻量状态页
和插件式机器适配。

> **说明**：本文是开发过程记录，里面的「阶段 1 / 阶段 2」「已/未验证」是当时的进度快照，
> 部分后续已有变化。当前功能、用法与已知限制请以[仓库根 README](../README.md) 为准；
> 面向开发者的完整说明见 [开发者手册](../docs/DEVELOPER-HANDBOOK.md)。

---

## 当前状态（阶段 1 + 阶段 2 已完成）

骨架可运行，状态机、插件链路、窗口压制、键鼠映射都已验证。

### 已验证项

| 项 | 结果 |
|---|---|
| 43 个 JS 文件语法 | 全部通过 |
| 14 个纯 Node 模块加载 | 全部通过 |
| 环境检查（真机） | 正确识别「磁盘 66.8GB / WHPX 未开 / 运行时未安装」 |
| 状态机流转 | `checking → need-setup`，`canPrepare=true` 正确置位 |
| 插件加载 + 匹配 | 4 条插件加载成功；模拟 AMD+8G 机型正确叠出 `-gpu host -memory 2048 -cores 2 -no-snapshot -feature -Vulkan` |
| 界面渲染（need-setup） | 4 个检查项、E2402 错误面板、「开始准备」按钮，无 console 错误 |
| 界面渲染（ready） | 阶段条全绿、拖放区显示、插件面板显示 |
| 接线一致性 | require 路径 / IPC 通道 / preload 方法 / DOM id 四处全部对应 |
| `agent.ps1` 编译 | C# 通过 Add-Type 编译，打印 `PORT=` 后常驻 |
| 窗口压制闸门 | `arm()` 626ms 完成，scope 2 个目录，bootHide 生效 |
| 键鼠钩子 | `hooked:true kbHooked:true`；无 keymap 时 **kbHooked:false**（不装键盘钩子） |
| 键映射→adb | `w` → `input tap 108 960`（0.15×720, 0.75×1280）、`ArrowLeft` → `input swipe`、未映射键忽略 |
| 协议兼容 | `embed/fit/rotate/park` 正确回 `unsupported:true` |

### 未验证（需要你实测）

- 真实启动 Android（要先下载 1.5GB 运行时）
- APK 实际安装
- 钩子在真实模拟器前台的拦截效果（本机没有模拟器在跑，`probe` 返回 `emu:0`）

---

## 阶段 2 做的事

### 1. `agent.ps1` 裁剪：1405 → 1096 行

删掉桌面模式用不到的能力（净减 309 行，含新增的 120 行键盘钩子）：

| 删除 | 原因 |
|---|---|
| `Embed` / `Fit` / `Raise` / `Detach` / `EnsureReparent` / `FindChromeRender` | 画面在模拟器原生窗口里，不需要 SetParent 嵌入 |
| `Rotate` | 转屏由 Android 自己管，不需要给窗口发 Ctrl+←/→ |
| `ParkEmulator` | 没有宿主窗口可摘 |
| 7 个 cmd 分支 | 同上，改为回 `unsupported` |

**保留并强化的**：窗口压制三件套（`HideConsoleWindows` / `HideStrayWindows` / `HideToolWindows`）、
`QuietSweep` 常驻巡检、鼠标钩子（右键返回 + 滚轮合并）。

### 2. 新增键盘钩子（`WH_KEYBOARD_LL`）

这是原版**在默认配置下空转**的功能：它监听的是壳窗口的 `keydown`，而壳窗口只在
`windowEmbed=true` 的嵌入模式下承载画面；默认是原生窗口模式，键盘事件被 Qt 直接吃掉。

新方案：钩子装在 `agent.ps1` 的**同一条专用消息线程**上（与鼠标钩子共用），
只在模拟器窗口前台时拦截，失焦/关闭立即放行。三条纪律（都是从「整机鼠标卡 4 秒」那个
历史 bug 里换来的）：

1. 钩子绝不在阻塞线程上（专用 `GetMessage` 循环）
2. 回调只处理目标键，其余一次 `CallNextHookEx`
3. Ctrl / Alt / Win 组合键一律放行（Alt+F4、Ctrl+C 要留给系统）

**按需安装**：没有按键映射表时一个键盘钩子都不装 —— 全局键盘钩子会被部分安全软件
当成键盘记录器告警。实测 `无 keymap → kbHooked:false`，`有 keymap → kbHooked:true`。

### 3. 新增 `core/input.js`（输入桥）

把「窗口压制 + 鼠标 + 键盘 + adb 注入」串成一个模块：

```
引擎 spawn 前 → arm()        打开压制闸门（否则黑窗先亮一下）
引擎就绪后   → startHooks()  装钩子
             → bind()        事件路由：back/forward/wheel/key → adb
```

`arm()` 必须在 spawn **之前**调用，这个顺序反了就会看到 qemu 控制台闪一下。

---

## 已知环境坑

**`ELECTRON_RUN_AS_NODE=1`**：DSH 等开发环境会设这个变量，导致 Electron 退化成普通
Node，表现为 `require('electron').app` 是 `undefined`。运行前清除：

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
```

打包后的 exe 不受影响。

**`agent.ps1` 必须带 UTF-8 BOM**：PowerShell 5.1 读无 BOM 的 .ps1 会按 ANSI 处理，
中文注释会把后面的换行吃掉，导致 C# 编译报「标记 { 无效」。改完这个文件记得保持 BOM。

---

## 目录

```
app/
├─ src/
│  ├─ main.js              主进程（单实例/CLI/托盘/IPC）         ~430 行
│  ├─ preload.js           安全桥（暴露面刻意做小）              ~70 行
│  ├─ core/
│  │  ├─ bootstrap.js      启动状态机（11 状态，5 阶段）        ~520 行
│  │  ├─ checklist.js      四项环境检查                        ~250 行
│  │  ├─ deploy.js         运行时部署（含失败冷却）            ~200 行
│  │  ├─ installer-lite.js APK 拖装（含 ABI 预检）             ~230 行
│  │  ├─ errcodes.js       38 个错误码 + 日志归因表            ~310 行
│  │  ├─ engine.js         运行时生命周期   ← 原版保留
│  │  ├─ emulator.js       QEMU/emulator 托管 ← 原版保留
│  │  ├─ provision.js      组件下载与校验    ← 原版保留
│  │  ├─ adb.js            adb 客户端       ← 原版保留
│  │  ├─ doctor.js         参数推导与归因    ← 原版保留
│  │  ├─ userdata.js       生成 /data ext4  ← 原版保留
│  │  ├─ download.js zip.js axml.js arsc.js apk.js  ← 原版保留
│  │  ├─ keymap.js keymap-engine.js pointer.js     ← 原版保留
│  │  └─ win/agent.ps1     窗口压制 + 输入钩子      ← 待裁剪
│  └─ ui/status.html|js|css  轻量状态页
├─ plugins/                插件（跟程序走）
│  ├─ *.json / examples/   示例插件
│  ├─ schema/              JSON Schema（硬约束）
│  ├─ lib/registry.js      加载/校验/匹配/叠加
│  └─ bin/validate.js      命令行校验器
│                          check-wiring.js  接线检查
├─ entries/                四个 bat 入口
└─ electron-builder.yml    打包配置
```

---

## 开发运行

```powershell
cd app
pnpm install

# 直接跑（注意 PowerShell 里若继承了 ELECTRON_RUN_AS_NODE 会退化成 node）
$env:ELECTRON_RUN_AS_NODE = $null
.\node_modules\electron\dist\electron.exe .
```

### 命令行

```
zhulightApk.exe                        进 Android 桌面
zhulightApk.exe <路径.apk>             启动 + 安装
zhulightApk.exe --launch <包名>        启动 + 拉起应用
zhulightApk.exe --status               只开状态页，不启动引擎
zhulightApk.exe --stop                 停引擎
zhulightApk.exe --diagnose             导出诊断报告
```

### 自检

```powershell
node plugins/bin/check-wiring.js       # 接线一致性（require/IPC/DOM）
node plugins/bin/selftest.js           # 插件机制自测（31 项）
node plugins/bin/validate.js plugins   # 校验插件
node plugins/bin/validate.js --host    # 打印本机画像
```

---

## 数据目录

**全部在便携包内**（`<程序目录>\data\`），整个文件夹搬走 = 连同数据一起搬走：

```
zhulightApk\
├─ zhulightApk.exe
├─ resources\app\          ← 程序本体 + 内置插件
├─ plugins\                ← （内置插件在 resources\app\plugins）
└─ data\                   ← 数据（删程序就一起删）
   ├─ runtime\             emulator / platform-tools / system-images
   ├─ avd\                 AVD 与快照（已装 Android 应用、quickboot）
   ├─ system-images\       展开后的系统镜像
   ├─ logs\                app.log / applied.json / emulator.log
   ├─ icons\  apks\  shared\
   ├─ electron\            Chromium profile（缓存、Local Storage）
   └─ settings.json
```

设计取舍：

- **便携优先**：打包版优先用 `<exe目录>\data`。解压到 Program Files、
  只读盘、受控文件夹等不可写位置时，自动回退 `%APPDATA%\zhulightapk`，
  并在诊断里写明回退原因（不会启动即失败）。
- **旧版迁移**：首次以便携模式启动时，如果 `%APPDATA%\zhulightapk` 里有数据，
  会一次性搬进 `data\`（同盘用 rename，瞬间完成；跨盘且体积大时跳过并记日志）。
- **跨盘不想带数据**：设置里可单独把「安卓数据目录」指到别的盘，
  此时数据就不再随包走 —— 这是给「包放 U 盘、数据放本机」的场景留的口子。

和逐文件核对数据不会外泄，可以看 `--diagnose` 输出的「数据目录」段：
会打印模式（便携/回退）、程序根、数据根、旧版残留路径。

---

## 与 ApkStart 的差别

| 项 | ApkStart | zhulightApk |
|---|---|---|
| 进入方式 | 每应用一个独立窗口 | 直接进 Android 桌面 |
| 应用管理 | 网格 + 9 类设置页 | 拖入 APK 即装 |
| 界面 | 主窗口 + 设置页 + 手册 | 一页状态界面 |
| 机器适配 | 手写 drivers JSON | 插件 + AI 提示词 |
| 在线更新 | 双源测速 + 增量替换 | 无 |
| 多语言 | 9 种 | 中文 |
| 代码量 | 23,346 行 | 见下 |

裁剪进度：原版 23,346 行 → 目前保留的引擎层约 8,000 行 + 新写约 2,000 行 + 待删的旧模块。

---

## 内置 Android 默认简体中文

四条链路共同保证（全部已接通并验证）：

| 环节 | 实现 | 状态 |
|---|---|---|
| 系统语言 | 启动参数 `-change-locale zh-CN`，开机时由 emulator 注入 | ✓ |
| 应用级 locale | `ensureChineseLocale()` 写 `system_locales` + 上海时区 + 24 小时制 | ✓ |
| 中文输入法 | `ensureChineseIme()` 静默安装 `assets/PinyinIME.apk`（1.59MB）并设为默认 | ✓ |
| 旧快照纠正 | 快照是英文时自动作废并冷启动一次（marker 保证只纠正一次） | ✓ |

**默认值**（`store.js`）：`engine.locale = 'zh-CN'` / `chineseIme = true` / `chineseImeDefault = true`。

**为什么必须用 -change-locale**：实测 `-prop persist.sys.locale=zh-CN` 完全无效——
模拟器会拦截 `persist.sys.*` 这类受保护属性，`ro.product.locale` 又被镜像
`build.prop` 覆盖，guest 里 `getprop` 一个都看不到。官方专门给了
`-change-locale`：它真正改系统语言并重启 framework，且写进 `/data`，
从快照恢复也能保留。

**输入法为什么必须随包带**：系统镜像只带 LatinIME（英文键盘），不装第三方输入法
就打不了中文。内置的是 AOSP 谷歌拼音（1.59MB），无需联网。

---
## 按键映射 / 硬件 / 插件

### 按键映射：修了三个真 bug

| bug | 后果 | 修法 |
|---|---|---|
| `setCurrentPkg()` 从未被调用 | **所有按键映射静默失效**（pkg 恒为空） | 改为主动向 adb 查当前前台应用（`dumpsys window` 解析），缓存 2 秒 |
| `_deviceSize()` 硬编码 720×1280 | 横屏/改分辨率后坐标全错 | 向 adb 查真实 `wm size`，转屏时失效重查 |
| 键盘钩子按启动时的映射表决定 | 编辑器里加了映射要重启才生效 | `reload()` 时重新判断并按需装卸钩子 |

**新增预热（warmup）**：按键处理是同步路径（钩子回调里不能 await），而尺寸和包名
要异步查 adb。所以引擎就绪时先查一次，否则用户按的第一个键必然用错分辨率或被丢弃。

实测（模拟 1080x2400 设备）：
```
w -> input tap 162 1800     (0.15x1080, 0.75x2400)  用真实分辨率
j -> input keyevent 4
z -> (未映射，正确忽略)
```

### 按键映射现在是插件

新增 `kind: "keymap"`，可以在社区分享：

```json
{
  "format": "zhl-plugin/1",
  "id": "keymap-mobile-legends",
  "kind": "keymap",
  "match": { "platform": ["win32"] },
  "effect": {
    "keymap": {
      "package": "com.tencent.tmgp.sgame",
      "mappings": [
        { "key": "w", "action": "tap", "x": 0.12, "y": 0.68 },
        { "key": "Tab", "action": "keyevent", "code": 187 }
      ]
    }
  }
}
```

- 装上即写入 `settings.engine.keymaps`，不用手工配
- **不覆盖用户已自定义的同一应用映射**（现场调整优先）
- 内置两个示例：王者荣耀（11 条）、和平精英（12 条）

### 硬件：横屏 / 摄像头 / 蓝牙

| 功能 | 支持情况 | 说明 |
|---|---|---|
| **横屏** | 真支持 | `-skin 1280x720`，切换需重启运行时（约 40 秒）。三档：竖屏/横屏/跟随应用 |
| **摄像头** | 真支持 | `-camera-back webcam0` 直通主机 USB 摄像头。三档：模拟相机/直通/关闭；可选前置/后置/前后 |
| ~~蓝牙~~ | **已移除** | 架构上不可能（Windows 不暴露 HCI 层）。详见 `docs/BLUETOOTH-LIMITATION.md`，界面不再提供该选项 |

**关于蓝牙**：查证后确认架构上做不到 —— 模拟器用 RootCanal 软件蓝牙控制器，
而 Windows 不向第三方程序暴露 HCI 层，没有任何配置能绕过。
完整证据链见 `docs/BLUETOOTH-LIMITATION.md`。

因此**界面上的蓝牙选项已移除**。留一个永远不生效的开关比不做更糟：
用户会花几小时调设置，最后发现是骗人的。

摄像头实测：
```
Integrated Camera -> webcam0 (NV12)
-camera-back webcam0 -camera-front emulated
```

---

## 性能：找到了真正的瓶颈

### 先纠正一个误判

我之前说「liteProfile 没接上」，查了之后发现**判断错了** —— 这些机制一直在生效：

```
qemu 进程优先级 : BelowNormal        （启动 3.5 秒后自动降，代码在 emulator.js:869）
vCPU 配额       : 3 核 / 6 逻辑核    （liteProfile 在 autoProfile 里收敛，doctor.js:221）
```

### 真正的瓶颈是内存，不是 CPU

实测这台测试机：

```
总内存    11,874 MB
可用       1,979 MB
使用率        83%
qemu 占用  2,430 MB
```

**Android 只占 2.4GB，但整机可用只剩 2GB。** 卡顿来自 Windows 换页到硬盘，
不是 qemu 抢 CPU。所以「再降 CPU 优先级」是错的解法。

### 新增 `core/perf.js`

| 能力 | 作用 |
|---|---|
| `checkBeforeBoot(memoryMB)` | 启动前算「开完还剩多少」，不够就提前警告 |
| `snapshot()` | 当前内存水位（ok / tight / critical） |
| `topConsumers()` | 找出吃内存最多的进程，告诉用户该关什么 |
| `startMonitor()` | 运行时每 60 秒检查一次，掉到危险水位提醒（2 分钟内不重复） |

**关键设计：不自动处置。** 不自动砍 Android 内存、不自动杀进程 ——
那会让用户在不知情的情况下丢数据，比卡顿更糟。只提示。

实测输出：
```
可用 1979MB，Android 需要约 2448MB，开机后宿主会严重不足（-469MB）
占用最多: qemu-system-x86_64 2430MB · QQ 443MB · DeepSeek Harness 383MB
```

### 性能面板（状态页）

- 资源模式三档：省资源 / 均衡 / 流畅
- 内存条 + 实时百分比（>85% 变黄，>92% 变红）
- 启动建议（缺口多少 MB、该关什么）
- 占用最多的 3 个进程

---

## 插件删除：修了三个问题

「删不掉」的真实原因不止一个：

| 问题 | 现象 | 修法 |
|---|---|---|
| keymap 插件删除后映射残留 | 插件没了但按键还生效 | 删除时按插件声明的 package 清掉对应映射 |
| 内置插件被物理删除 | 删了重装又回来，或永久找不回 | 内置插件（`examples/`、`keymaps/`）删除改为「停用」 |
| 启用后回到错误位置 | 内置插件被移到根目录，变成「用户插件」 | 停用时记录原相对路径（`settings.plugins.origin`），启用按原路还原 |

另外：**install 时立即应用 keymap 映射**（之前要等下次启动，用户以为装了没用）。

实测：
```
装 keymap 插件  → keymapApplied: true，映射立即 2 条生效
删除            → keymapCleared: true，映射清空，文件删除
内置插件删除    → builtin: true，转为停用，文件移到 disabled/
停用→启用       → 回到 examples/ 原位置，builtin 仍为 true
```

---

## 内置插件被删光怎么办

内置插件（`plugins/examples/`、`plugins/keymaps/`）是**随程序分发**的内容，
不是用户数据。之前的设计允许它们被物理删除 —— 用户清空后只能重装整个程序。

现在三层保护：

| 机制 | 说明 |
|---|---|
| **按 id 白名单判内置** | 不再靠文件位置推断。插件被挪到任何目录都认得出来，只能停用不能删 |
| **`plugins/pristine/` 备份** | 打包时自动把内置插件复制一份到 pristine/，只读、不参与加载 |
| **「恢复内置」按钮** | 插件面板右上角。从 pristine/ 还原缺失的，不覆盖用户改过的 |

实测（清空 → 恢复）：
```
初始        6 个
清空后      0 个   → 提示「点上方「恢复内置」可以还原」
点恢复      6 个   → 「已恢复 6 个内置插件」
```

**注意**：`pristine/` 在插件加载时被排除（`registry.listPluginFiles` 和
`manager.list` 都跳过了它），否则每个内置插件会被加载两次、状态页出现重复条目。

---

## 待办

- [x] 裁剪 `win/agent.ps1`（1405 → 1096 行）
- [x] 给 `agent.ps1` 加 `WH_KEYBOARD_LL` 键盘映射钩子
- [x] 新增 `core/input.js` 输入桥
- [x] 用插件机制替换 `drivers.js`（已删除，580 行）
- [x] 精简 `sources.js`（删掉在线更新链，506 → 327 行）
- [ ] 便携包打包脚本
- [ ] 真实启动验证（需先下载运行时）

---

## 阶段 3 做的事：插件体系接管机器适配

### 1. 删除 `drivers.js`（580 行）

原版用 `src/drivers/*.json` + `drivers.js` 的 `match`/`effect` 做机器适配。插件体系
（`plugins/`）是同一思路的完整版：多一层 schema 校验、支持四种 kind
（`patch`/`check`/`remedy`/`keymap`）、带 `applied.json` 记录。所以旧的可以直接删。

`emulator.js` 的改动只有三处：

| 改动 | 说明 |
|---|---|
| `_resolveDrivers()` 数据源 | `drivers.loadAll()` → `plugin-effect.resolve()` |
| 新增 `setPluginEffect()` | 让 bootstrap 把异步采到的完整画像（显卡名、驱动日期）注入进来 |
| 本地 `gpuModeToArg()` | 原来从 `drivers.js` 导入，现在就地实现（4 行） |

### 2. 新增 `core/plugin-effect.js`（约 200 行）

**适配层**：把插件的 `configIni` / `emulatorArgs{flag:value}` 转成 `emulator.js` 认识的
`ini` / `args[{flag,value}]` 老形状。这样做的好处是 `emulator.js` 的其余逻辑
（`buildArgs` / `_iniWithDrivers` / env 注入）一行都不用改，回滚也容易。

**插件独有的新能力**：旧的 `drivers.js` 只能改渲染后端。插件还能覆盖：

```js
if (eff.memoryMB)      profile.memoryMB = eff.memoryMB;
if (eff.cores)         profile.cores = eff.cores;
if (eff.keepSnapshot === false) profile.snapshot = false;
```

实测的完整链路（模拟 AMD 核显 + 8GB 机型）：

```
命中 3 条插件：lowmem-2g-coldboot / amd-igpu-host-vulkan-crash / remedy-snapshot-corrupt

最终 argv：
  -avd zhulightapk -port 5554 ... -gpu host -memory 2048 -cores 2 \
  -netdelay none -netspeed full -change-locale zh-CN -skin 720x1280 \
  -no-snapshot -feature -Vulkan
```

五项插件效果全部进入真实启动参数：`gpu=host` / `memory=2048` / `cores=2` /
Vulkan 关闭 / 快照关闭。

### 3. 精简 `sources.js`（506 → 327 行）

删掉 `fetchReleases()` / `latest()` / `blockedReason()` / `_syntheticRelease()` /
`reset()` / `_releaseTagFromRedirect()` —— 这些是「查发布页、挑最新版本、选资产」
的链路，随在线更新一起去掉（全项目已无调用方）。

保留 `candidates()` + `rank()`：运行时组件的下载仍需要「镜像前缀候选 + 实测测速排序」。
实测 GitHub 地址能正确展开出 3 个候选（直连 + 2 个镜像），关掉镜像后回到 1 个。

**顺带修了两个隐藏 bug**（都是批量改名时用正则惹的）：

- `process.env.apkstart_MIRROR` → `ZHULIGHTAPK_MIRROR`（环境变量名被改成小写混合）
- `process.env.apkstart_ADB_PORT` → `ZHULIGHTAPK_ADB_PORT`

这类问题不会报错，只会静默失效——用户设了环境变量但不生效，极难排查。