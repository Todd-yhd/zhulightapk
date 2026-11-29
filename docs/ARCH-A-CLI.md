# zhulightApk 命令行与入口定义

> 对应 Agent A 交付物之四。

---

## 1. CLI 参数

```
zhulightApk.exe                              启动 → 进入 Android 桌面
zhulightApk.exe <路径.apk>                   启动 + 安装该 APK（可多个）
zhulightApk.exe --launch <包名>              启动 → 拉起指定应用
zhulightApk.exe --status                     只打开状态页，不启动引擎
zhulightApk.exe --stop                       停止运行时后退出
zhulightApk.exe --diagnose                   导出诊断报告到 logs/，不进 UI
```

### 1.1 参数细节

| 参数 | 行为 | 备注 |
|---|---|---|
| （无参数） | 检查 → 启动 → 进桌面 | 状态页在启动期间显示，就绪后隐藏到托盘 |
| `<路径.apk>` | 确保引擎就绪 → 解析预检 → `adb install` | 支持多个路径；也支持拖到 exe 图标上 |
| `--launch <pkg>` | 确保引擎就绪 → 拉起应用 | 包名必须形如 `com.foo.bar`；未安装则报 `E2601` |
| `--status` | 只开状态页 | 用于排查「为什么起不来」而不真正启动 |
| `--stop` | 优雅停引擎 | 给 bat 入口用 |
| `--diagnose` | 输出诊断文本 | 内容 = 本机画像 + 插件生效记录 + 日志末尾 300 行 |

### 1.2 参数解析规则

沿用原版 `parseArgs` 的经验与坑：

```
1. 剔除 Electron 自己塞进 argv 的开关（--allow-file-access 等）
2. --launch 后面用正则 ^[a-zA-Z][\w]*(\.[\w]+)+$ 找包名，
   因为 Electron 会在中间插入自己的路径参数
3. .apk / .xapk / .apks 结尾且不以 -- 开头的，视为待安装文件
4. 多个 apk 路径按出现顺序安装；失败即中止并报第一个错误
```

**不做**：`--silent` / `--autostart` 之外的花哨开关。开机自启走启动项，不用命令行区分。

---

## 2. 退出码

| 码 | 含义 | 用途 |
|---|---|---|
| `0` | 正常（进桌面后用户关闭 / `--stop` 成功） | bat 判断 |
| `1` | 未知错误 | — |
| `2` | 参数错误 | 脚本调试 |
| `10` | 环境检查未通过 | bat 可据此提示用户 |
| `20` | 引擎启动失败 | — |
| `30` | adb 连接失败 | — |
| `40` | 开机超时 | — |
| `50` | APK 安装失败 | — |
| `60` | 应用启动失败 | — |

`--diagnose` 成功时返回 0，并把报告路径打到 stdout。

---

## 3. bat 入口

放在程序目录，双击即用：

### `zhulightApk-home.bat`

```bat
@echo off
cd /d "%~dp0"
start "" "%~dp0zhulightApk.exe"
```

进入 Android 桌面。`home` 指 Android 的 HOME 界面。

### `zhulightApk-qq.bat`

```bat
@echo off
cd /d "%~dp0"
start "" "%~dp0zhulightApk.exe" --launch com.tencent.mobileqq
```

### `zhulightApk-stop.bat`（可选）

```bat
@echo off
cd /d "%~dp0"
"%~dp0zhulightApk.exe" --stop
```

> 用 `cd /d "%~dp0"` 保证从任意位置双击都能找到相对路径的 exe。
> 用 `start ""` 而非直接调用，避免 bat 窗口留在前台不关。

---

## 4. 进程与标识

| 项 | 值 | 说明 |
|---|---|---|
| 进程名 | `zhulightApk.exe` | electron.exe 改名 + 写入版本资源 |
| AUMID | `zhulightapk.app` | Windows 任务栏身份 |
| 应用名 | `zhulightApk` | 窗口标题 / 托盘 tooltip |
| 单实例 | `requestSingleInstanceLock()` | 第二次启动唤起已有实例 |
| adb 服务端口 | `5044` | **刻意与系统 5037 隔离**，避免和用户的 Android Studio 抢设备 |

### 4.1 单实例行为

| 第二次启动带什么 | 已有实例做什么 |
|---|---|
| 无参数 | 显示状态页 |
| `--launch <pkg>` | 拉起该应用 |
| `<路径.apk>` | 安装该 APK |

**已知坑**（原版踩过）：旧实例正在退出时新实例接管模拟器，旧实例的收尾会把新实例的设备停掉，
表现为「点两次之后彻底打不开」。解法是写 `owner.pid`，收尾时比对 pid，不是自己就跳过停止运行时。

---

## 5. 数据目录

**默认在便携包内**（`<程序目录>\data\`），整个文件夹搬走 = 连同数据一起走：

```
<程序目录>\
├─ zhulightApk.exe
├─ resources\app\        ← 程序本体 + 内置插件（发布内容，不写）
└─ data\                 ← 数据（删程序就一起删）
   ├─ runtime\           emulator / platform-tools / system-images / AEHD
   ├─ avd\               AVD 定义、差量用户数据、quickboot 快照
   ├─ system-images\     展开后的系统镜像
   ├─ logs\
   │  ├─ app.log         滚动日志（默认上限 2MB）
   │  └─ applied.json    本次启动用了哪些插件
   ├─ apks\              已装 APK 的本地副本（供自动重装）
   ├─ electron\          Chromium profile（Cache / Local Storage / Crashpad）
   └─ settings.json      设置
```

解析优先级（`src/core/store.js`）：

1. `ZHULIGHTAPK_DATA_DIR` 环境变量（测试 / 换盘用）
2. 商店（MSIX）版 → `%USERPROFILE%\zhulightapk\data`（绕开 MSIX 写入重定向）
3. 已打包且 `<exe目录>` 可写 → `<exe目录>\data`
4. 已打包但不可写（Program Files / 只读盘 / 受控文件夹）→ 回退 `%APPDATA%\zhulightapk`，
   并记录回退原因（`--diagnose` 可见）
5. 开发模式（`electron .`）→ `%APPDATA%\zhulightapk`，不污染源码目录

Electron 自己的 profile 也跟着走：启动时 `app.setPath('userData',
<data>\electron)`、`crashDumps` → `<data>\crash`、logs → `<data>\logs`。
不设的话 Cache / Local Storage / Crashpad 会留在 `%APPDATA%`，数据就出包了。

**旧版迁移**：便携模式首次启动时，若 `%APPDATA%\zhulightapk` 有数据而 `data\`
还是空的，一次性搬过去（同盘 rename 瞬移；跨盘且 >800MB 时跳过，避免启动静默卡几分钟）。

**剩下的少量外部文件**（如实说明，不假装）：

- `%USERPROFILE%\.android\adbkey{,.pub}`：platform-tools 的 adb 授权密钥，
  由 emulator/adb 共用。属于主机 SDK 配置（几 KB），不是应用数据；
  强行改它的位置会让 adb 与 guest 的授权对不上，反而导致 device unauthorized。
- `%TEMP%` 下少量系统临时文件（Windows 自身行为）。

**为什么都改名成 `zhulightapk`**：与用户机器上可能存在的 ApkStart 彻底隔离，
避免两套程序抢同一个 AVD 锁。代价是首次启动要重新部署约 1.1GB 镜像。

---

## 6. 与插件的接口

插件运行时在状态机里的接点：

```
checking   → 加载 plugins/*.json（校验失败的跳过，记 E30xx）
starting   → resolve(host) → effect 覆盖 doctor 推导出的参数
             写 logs/applied.json
error      → 按错误码查 kind=remedy 的插件 → 显示自定义修复步骤
```

插件目录由 `plugins/lib/registry.js` 的 `defaultDirs(appRoot)` 决定（`appRoot` 打包后是 `resources/app`）：

1. 首选 `<程序目录>/resources/app/plugins`
2. 不可写时回退 `%APPDATA%\zhulightapk\plugins`，状态页提示用户

> 注意：回退只对**加载**生效；插件管理界面（安装/停用/删除）固定写首选目录，只读时会失败。

校验器可以脱离主程序单独跑：

```powershell
node plugins/bin/validate.js <插件.json|目录>
node plugins/bin/validate.js --host          # 打印本机画像
```
