# zhulightApk 架构裁剪清单

> 基线：apkstart-main v0.6.4（`src/` 55 个 JS，23,346 行，1.08MB）
> 目标：双击进 Android 桌面 + 拖入 APK 安装 + 轻量状态页 + 插件适配
> 结论：**删 13,300 行（57%），留 9,000 行，新写 1,000 行**

---

## 1. 总表

| 类别 | 文件数 | 行数 | 处理 |
|---|---|---|---|
| 引擎层（emulator/provision/doctor/adb/userdata/download） | 8 | ~4,100 | **全留** |
| 输入映射（keymap/pointer/钩子） | 3 | ~1,700 | **全留，且需增强** |
| APK 解析（zip/axml/arsc/apk） | 4 | ~920 | **留** |
| 状态与日志（store/logfile/version/pkgname） | 4 | ~360 | **留** |
| 前端管理系统 | 7 | ~6,100 | **删** |
| 应用级窗口体验 | 5 | ~2,200 | **删** |
| 分发与诊断外围 | 6 | ~2,500 | **删** |
| 编排层 main.js | 1 | 2,875 | **重写为 ~700** |
| 新增（状态页/状态机/插件运行时/拖放安装） | — | — | **+1,000** |

---

## 2. 删除清单

### 2.1 前端管理系统（-6,100 行）

| 文件 | 行数 | 理由 |
|---|---|---|
| `src/ui/index.html` | 969 | 应用列表 + 9 类设置页 + 手册入口 + 欢迎卡 + 语言选择，整体无必要 |
| `src/ui/app.js` | 2,742 | 上述页面的全部逻辑 |
| `src/ui/style.css` | 942 | 大界面样式 |
| `src/ui/theme.css` | 392 | 主题系统（含深色模式），状态页用不到 |
| `src/ui/manual.html` + `src/core/manual.js` | 295 + 116 | 内置手册是完整产品的东西 |
| `src/ui/i18n-dom.js` + `src/core/i18n.js` | 181 + 230 | 界面多语言；错误文案统一走错误码表 |
| `src/i18n/*.json`（7 个） | 486 KB | 同上，只留中文 |

### 2.2 应用级窗口体验（-2,200 行）

| 文件 | 行数 | 理由 |
|---|---|---|
| `src/core/appwin.js` | 503 | 每应用一个壳窗口 + 自绘标题栏 + 尺寸记忆。**桌面模式下画面在模拟器自己的窗口里，壳层不碰画面** |
| `src/core/windowctl.js` + `win/windowctl.ps1` | 72 + 105 | 窗口重排/置顶，同上 |
| `src/core/win/agent.ps1` 的 embed/fit/layout/rotate/setTitle/setIcon | 1,405 中约 -900 | 只保留「压住黑窗」相关（见 3.2） |
| `src/core/geometry.js` / `display.js` / `orientation.js` | 22 + 45 + 49 | 面板方向推导、窗口几何。桌面模式由 Android 自己决定方向 |
| `src/core/android.js` | 164 | 安卓设置面板（Wi-Fi/音量/字体/密度），属于图形化管理 |
| `src/core/notify.js` | 118 | 安卓通知桥，只在应用窗口存在时有意义 |

> **`keymap.js` / `keymap-engine.js` / `pointer.js` 不在此列，全部保留**（见 3.3）。

### 2.3 分发与诊断外围（-2,500 行）

| 文件 | 行数 | 理由 |
|---|---|---|
| `src/core/updater.js` | 483 | 在线更新（双源测速/Gitee token/增量替换） |
| `src/core/sources.js` | 435 | 发布源测速与镜像候选 |
| `src/core/incremental.js` | 79 | 增量更新校验 |
| `src/core/drivers.js` | 580 | 被**插件机制**取代（能力更强，见 `PLUGIN-SPEC.md`） |
| `src/core/leftovers.js` | 268 | 清理旧版残留，新项目没有旧版 |
| `src/core/autodebug.js` + `autodebug-probe.js` | 397 + 232 | 定时巡检 + 系统通知。**违反「降低常驻开销」**；其探测逻辑择优并入状态页按需调用 |
| `src/core/layers.js` / `resources.js` | 157 + 186 | 只留「磁盘占用」一项，其余裁剪 |
| `src/core/assoc.js` | 98 | `.apk` 文件关联（写 HKCU）。改为拖放，不再注册系统关联 |
| `src/core/shortcut.js` | 214 | 图标转 ICO + 每应用 `.lnk` |
| `test/`（48 个）、`tools/`（14 个）、`.github/` | — | 测试由用户执行；发布链不在范围内 |
| `build/msix.js` / `store-*` / `docs/store-*` | — | 不上商店 |

---

## 3. 保留清单

### 3.1 引擎层（-4,100 行，一行不动）

| 文件 | 行数 | 为什么一个字节都不能删 |
|---|---|---|
| `core/emulator.js` | 1,328 | `planVariants()` 失败自动降级重试；AVD 锁清理；快照校验；`describeExitCode()` 错误归因 |
| `core/engine.js` | 1,325 | `ensure()` / `adoptExisting()` 接管常驻实例；空闲看门狗 |
| `core/provision.js` | 1,212 | 组件下载校验；`.xz` 镜像展开；Play 镜像与 ARM 转译层判定 |
| `core/adb.js` | 968 | 裁掉 freeform/窗口部分（约 -120），其余全留 |
| `core/userdata.js` | 206 | **自己生成 `/data` ext4**。不做这步会掉进 recovery 重启循环，表现为「等几分钟也打不开」 |
| `core/doctor.js` | 480 | 按机器推导参数 + `RULES` 错误归因表 → **错误码表的原料** |
| `core/download.js` | 563 | 8 线程分块 + 断点续传，已踩过坑 |
| `core/zip.js` | 323 | 运行时解压 + APK 解析都要 |

### 3.2 窗口压制（`agent.ps1` 约 500 行）

**不能整个删。** 它负责在 `emulator.exe` spawn **之前**就压住三类黑窗：

- 模拟器 Qt 主窗（`Android Emulator - <avd>`）
- qemu 控制台（属于 `conhost.exe`，pid 对不上，只能按类名/标题抓）
- `netsimd` 自己弹的窗口

删掉就会在桌面上看到黑框一闪而过。保留：`QuietSweep` / `bootHide` / `hide` / `consoles`。
删除：`embed` / `fit` / `layout` / `rotate` / `setTitle` / `setIcon` / `detach`。

### 3.3 输入映射（-1,700 行，全部保留 **并增强**）

| 文件 | 行数 | 现状问题 | 处理 |
|---|---|---|---|
| `core/keymap.js` | 98 | 纯数据层，无问题 | 留 |
| `core/keymap-engine.js` | 56 | 依赖壳窗口 `keydown` | 留，改事件源 |
| `core/pointer.js` | 144 | 滚轮合并/右键返回 | 留 |
| `core/win/agent.ps1` 钩子部分 | ~350 | 只有 `WH_MOUSE_LL` | 留，**新增 `WH_KEYBOARD_LL`** |

**关键发现**：原版键盘映射监听的是**壳窗口的 `keydown`**（`shell.js:23` → `shell:keyEvent`），
而壳窗口只在 `display.windowEmbed=true` 的嵌入模式下承载画面。默认配置是
`windowEmbed=false`（模拟器原生窗口），此时键盘事件由 Qt 直接吃掉，**根本到不了
`keymapEngine`** —— 也就是说这个功能在默认配置下是空转的。

新版方案：键盘钩子装到 `agent.ps1`，**只在模拟器窗口处于前台时安装**，失焦立即卸载。
复用原版对鼠标钩子踩过的坑所做的一切修复：

- 专用消息线程（`GetMessage` 循环），不占用服务线程
- 服务主循环 `Poll(50)` 而非 `Poll(4000)`
- 回调只处理目标键，其余一次 `CallNextHookEx` 放行
- 注入走 `AdbClient.input()` 常驻 `adb shell`（带 `__ZHL_<id>__` 回包与背压）

**这条约束必须守住**，否则就是重演历史上那个「整机鼠标卡 4 秒」的 bug。

### 3.4 APK 解析（-920 行，全留）

| 文件 | 行数 | 用途 |
|---|---|---|
| `core/zip.js` | 323 | ZIP 中央目录读取（按需解压） |
| `core/axml.js` | 143 | Android 二进制 XML 解析 |
| `core/arsc.js` | 205 | `resources.arsc` 资源表 |
| `core/apk.js` | 246 | 元信息聚合 |

**保留理由不是「做应用管理」**，而是两件无法绕过的事：

1. **判断是否 ARM-only** → 决定要不要切 Play 镜像 / ARM 转译层是否可用。这是 4 条检查项之一，必须知道 APK 的 ABI。
2. **安装前预检** → 解析失败就立刻说「这个 APK 装不了」，而不是等 `adb install` 报一串 `INSTALL_FAILED_*`。

裁剪：只保留 `package` / `abi` / `minSdk` / `label` 四个字段，
砍掉与「图标转 ICO」「写 `.lnk`」的耦合（约 -120 行）。

### 3.5 状态与日志（-360 行）

`store.js`（267，设置与数据目录）、`logfile.js`（41，滚动日志）、`version.js`（32）、`pkgname.js`（18）。

---

## 4. 新增清单（+1,000 行）

| 模块 | 预估行数 | 职责 |
|---|---|---|
| `ui/status.html` + `status.js` + `status.css` | 450 | 阶段条、错误码、诊断复制、打开日志、重试、APK 拖放区 |
| `core/bootstrap.js`（状态机） | 200 | 检查环境 → 启动引擎 → 等 adb → 进桌面，含超时与重试 |
| `core/errcodes.js` | 120 | 错误码表 + 日志正则归因 + 修复建议文案 |
| `core/checklist.js` | 100 | 权限 / 虚拟化 / 镜像 / ARM 转译层 四项检查（吸收 `preflight.js`） |
| `core/installer-lite.js` | 130 | APK 拖放安装：解析预检 → 必要时切 Play 镜像 → `adb install` → 进度回报 |
| 插件运行时接入（`plugins/lib/registry.js` 已交付） | — | 接进 bootstrap |

---

## 5. 目录结构（裁剪后）

```
zhulightApk/
├─ zhulightApk.exe
├─ plugins/                       ← 插件（跟程序走）
│  ├─ *.json                      ← 内置 + AI 生成的补丁
│  ├─ disabled/                   ← 停用的插件
│  ├─ schema/zhl-plugin-1.schema.json
│  ├─ lib/registry.js             ← 加载 / 校验 / 匹配 / 叠加
│  └─ bin/validate.js             ← 命令行校验器
├─ runtime/                       ← 可选：内置运行时（emulator + 镜像）
├─ src/
│  ├─ main.js                     ~700 行（单实例 / CLI / 托盘 / IPC）
│  ├─ preload.js                  ~60 行
│  ├─ core/
│  │  ├─ engine.js  emulator.js  provision.js  adb.js
│  │  ├─ doctor.js  userdata.js  download.js  zip.js
│  │  ├─ axml.js  arsc.js  apk.js
│  │  ├─ keymap.js  keymap-engine.js  pointer.js
│  │  ├─ bootstrap.js  errcodes.js  checklist.js  installer-lite.js
│  │  ├─ store.js  logfile.js  version.js  pkgname.js
│  │  └─ win/agent.ps1（~500 行）  priority.ps1
│  └─ ui/
│     ├─ status.html  status.js  status.css
│     └─ assets/ （logo / tray / appicon）
└─ zhulightApk-home.bat  zhulightApk-stop.bat  zhulightApk-diagnose.bat  zhulightApk-uninstall.bat
```

数据目录（**在便携包内**，`<程序目录>\data\`；整个文件夹搬走 = 数据一起走）：

```
<程序目录>\data\
├─ runtime/        emulator / platform-tools / system-images
├─ avd/            AVD 与快照
├─ system-images/  展开后的系统镜像
├─ logs/           app.log / applied.json
├─ icons/          （仅状态页显示 APK 图标用）
├─ apks/           已装 APK 的本地副本
├─ electron/       Chromium profile
└─ settings.json
```

---

## 6. 命名替换清单（318 处命中）

| 位置 | 原值 | 新值 |
|---|---|---|
| `store.js` `DATA_DIR` | `%APPDATA%\apkstart` | `<便携包>\data`（不可写时回退 `%APPDATA%\zhulightapk`） |
| `emulator.js` `AVD_NAME` | `apkstart` | `zhulightapk` |
| `emulator.js` `SNAPSHOT_NAME` | `apkstart` | `zhulightapk` |
| `adb` 端口 | `5044` | `5044`（不变，与系统 5037 隔离） |
| `main.js` `APP_AUMID` | `RoutineMiku.ApkStart` | `zhulightapk.app` |
| `package.json` name/productName | `apkstart` / `ApkStart` | `zhulightapk` / `zhulightApk` |
| `electron-builder.yml` appId | `com.apkstart.win` | `com.zhulight.apk` |
| 共享目录 | `%USERPROFILE%\ApkStartShared` | 删除（文件互通不在范围内） |
| 窗口标题 / 托盘 tooltip / 日志前缀 | `ApkStart` | `zhulightApk` |

**代价**：数据目录改名后，用户机器上已有的 ApkStart AVD 不会被复用，首次启动要重新部署约 1.1GB 镜像。
对便携包这是正确取舍——彻底隔离，避免两套程序抢同一个 AVD 锁。

---

## 7. 分阶段实施顺序

| 阶段 | 内容 | 可验证点 |
|---|---|---|
| 1 | 建骨架：复制保留文件，改命名，删前端 | `node src/main.js` 能起空窗口 |
| 2 | 状态机 + 错误码表 + 状态页 | 状态页能跑完检查环境 → 启动引擎 → 进桌面 |
| 3 | 插件运行时接入 | `applied.json` 有记录；停用插件后行为回退 |
| 4 | APK 拖放安装 | 拖入 APK 能装进 Android 桌面 |
| 5 | 键盘/鼠标映射钩子 | 游戏里 WASD 能操作 |
| 6 | 打包 + bat 入口 + 文档 | 便携包能在干净机器上跑起来 |

每阶段结束都交给用户实测，Agent 不跑自动测试。
