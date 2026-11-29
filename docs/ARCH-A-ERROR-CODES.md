# zhulightApk 状态机与错误码表

> 对应 Agent A 交付物之三。状态页、日志、插件 `remedy` 三处共用这一套码。

---

## 1. 状态机

### 1.1 状态定义

| 状态 | 含义 | 可停留 | 超时 |
|---|---|---|---|
| `idle` | 程序刚启动，未做任何检查 | 否 | — |
| `checking` | 阶段 1：检查环境（权限/虚拟化/镜像/转译层） | 是 | 20s |
| `need-setup` | 检查未通过，等用户处理 | 是 | 无限 |
| `starting` | 阶段 2：加载插件 + 启动引擎 | 是 | 600s |
| `waiting-adb` | 阶段 3：等 adb 可连接 | 是 | 180s |
| `booting` | 阶段 4：等 `sys.boot_completed` | 是 | 300s |
| `ready` | 已进 Android 桌面 | 是 | — |
| `installing` | 安装 APK 中 | 是 | 按体积 |
| `launching` | 拉起指定应用 | 是 | 60s |
| `error` | 停在某个错误，等用户操作 | 是 | — |
| `stopping` | 主动停止运行时 | 否 | 30s |

### 1.2 迁移表

| 从 | 事件 | 到 | 副作用 |
|---|---|---|---|
| `idle` | `boot` | `checking` | 显示状态页 |
| `checking` | `checks-ok` | `starting` | 加载插件，写 `applied.json` |
| `checking` | `checks-fail` | `need-setup` | 列出未通过项 + 修复建议 |
| `need-setup` | `retry` | `checking` | — |
| `starting` | `spawn-ok` | `waiting-adb` | — |
| `starting` | `spawn-fail` | `error` | `planVariants()` 重试；全部失败才进 error |
| `starting` | `timeout` | `error` | E2303 |
| `waiting-adb` | `device` | `booting` | — |
| `waiting-adb` | `offline` | `waiting-adb` | 30s 后重试一次，再失败 → E2502 |
| `waiting-adb` | `unauthorized` | `error` | E2503 |
| `waiting-adb` | `timeout` | `error` | E2501 |
| `booting` | `boot-completed` | `ready` | 隐藏状态页，显示模拟器窗口 |
| `booting` | `timeout` | `error` | 读日志归因 → E23xx |
| `ready` | `install` | `installing` | — |
| `ready` | `launch` | `launching` | — |
| `installing` / `launching` | `done` | `ready` | 恢复状态页 |
| `installing` / `launching` | `fail` | `error` | E27xx / E26xx |
| `error` | `retry` | `checking` | 保留已下载的运行时 |
| `*` | `stop` | `stopping` → `idle` | 停引擎，不删数据 |

### 1.3 状态机约束

- **同一时刻只允许一个 `installing` 或 `launching`**：双击 APK 连点会排队，不并发。
- **`error` 状态不自动消失**：必须用户点重试或关窗口，否则用户永远不知道出过问题。
- **`need-setup` 与 `error` 区分**：前者是「缺前置条件，耐心可解」，后者是「出故障了」。
  状态页用不同配色（黄色 vs 红色），文案也不同。

---

## 2. 错误码表

编码规则：`E` + 类别位（2 位）+ 序号（2 位）。

| 段 | 类别 |
|---|---|
| `E1xxx` | 环境与权限 |
| `E2xxx` | 引擎与运行时 |
| `E3xxx` | 插件 |
| `E4xxx` | 依赖库 |
| `E5xxx` | 设备连接 |
| `E6xxx` | 应用启动 |
| `E7xxx` | APK 安装 |

---

### E1xxx 环境与权限

| 码 | 标题 | 触发条件 | 用户可见文案 | 修复建议 |
|---|---|---|---|---|
| `E1101` | 数据目录不可写 | `DATA_DIR` 创建或写入失败 | 程序无法在 `{path}` 写入数据 | 换到非系统盘目录，或改用便携版；检查杀软是否拦截 |
| `E1102` | 磁盘空间不足 | 运行时所在盘剩余 < 3GB | 只剩 {n} GB，Android 镜像与快照需要至少 3GB | 清理磁盘，或在设置里把数据目录换到其它盘 |
| `E1103` | 系统版本过低 | Windows build < 19041 | 当前 Windows build {n}，低于最低要求 19041（Win10 2004） | 升级 Windows |

### E2xxx 引擎与运行时

| 码 | 标题 | 触发条件 | 文案 | 修复建议 |
|---|---|---|---|---|
| `E2101` | 渲染后端崩溃 | emulator 退出码 3221225477 / 日志含 `0xC0000005` | 显卡渲染后端在启动瞬间崩溃 | 已自动降级重试；反复出现请更新显卡驱动，或用插件固定 `gpuMode: swangle` |
| `E2102` | 启动参数错误 | 退出码 1 且日志含 `Unknown option` / `invalid` | 模拟器不接受当前启动参数 | 导出诊断，用 AI 生成插件调整 `emulatorArgs` |
| `E2103` | GPU 模式不支持 | 日志含 `Unsupported gpu` / `invalid -gpu` | 当前模拟器版本不支持该渲染模式 | 已自动按版本切换；仍失败请更新运行时 |
| `E2104` | 内存分配失败 | 日志含 `Cannot allocate memory` / `Failed to allocate` | 分配给 Android 的内存超出可用 | 关闭占内存程序，或用插件降低 `memoryMB` |
| `E2105` | 端口被占用 | 日志含 `Address already in use` / `port.*busy` | 模拟器端口被其它程序占用 | 已自动换端口；仍失败请退出其它模拟器后重启 |
| `E2106` | AVD 锁残留 | 日志含 `already running` / `lock file` | 上次运行留下了锁文件 | 已自动清锁并重试 |
| `E2201` | 无硬件加速 | `emulator -accel-check` 失败 | 当前没有可用的硬件加速，Android 会以软件模拟运行（慢 5~10 倍） | 开启「Windows 虚拟机监控程序平台」并重启，或安装 AEHD 驱动。**这不是启动失败** |
| `E2202` | CPU 不支持虚拟化 | CPU 无 VT-x / SVM | 这颗 CPU 不支持硬件虚拟化 | 只能软件模拟；大型应用不建议使用 |
| `E2203` | VT 在 BIOS 中未开启 | CPU 支持但固件关闭 | CPU 虚拟化在 BIOS 里没开 | 重启进 BIOS，把 Intel VT-x / SVM Mode 设为 Enabled |
| `E2301` | 系统镜像缺失或损坏 | `system.img` 不存在 / 校验失败 / `verity.*fail` | Android 系统镜像缺失或损坏 | 状态页「重新下载镜像」 |
| `E2302` | 无 ARM 转译层 | 镜像非 Play 版且无 native bridge | 当前镜像不含 ARM 转译层，ARM-only 应用装不上 | 切换到 Android 14 Play 镜像（内置 ndk_translation） |
| `E2303` | 开机超时 | `sys.boot_completed` 300s 未置位 | Android 在 {n} 秒内没有开机完成 | 导出日志；检查磁盘空间与内存；尝试插件降低 `memoryMB` |
| `E2304` | 数据分区挂载失败 | guest 掉进 recovery 循环 | Android 数据分区无法挂载 | 重建数据分区（会清空已装应用） |
| `E2305` | 快照损坏 | 日志含 `snapshot.*corrupt` / `ram.bin.*invalid` | 快速启动快照已损坏 | 作废快照后冷启动（remedy 插件标准流程） |

### E3xxx 插件

| 码 | 标题 | 触发条件 | 文案 |
|---|---|---|---|
| `E3001` | 插件结构不合法 | 不通过 JSON Schema | 插件 `{id}` 结构不合法：{detail} |
| `E3002` | 插件使用了未授权的启动参数 | `emulatorArgs` 键不在白名单 | 插件 `{id}` 试图使用不允许的参数 `{flag}` |
| `E3003` | 插件使用了未授权的配置项 | `configIni` 键不在白名单 | 同上 |
| `E3004` | 插件设置了未授权的环境变量 | `env` 键非 `ZHL_`/`ANDROID_` 前缀 | 同上 |
| `E3005` | 插件使用了未授权的 guest 命令 | `guestBootCommands.action` 不在动词表 | 同上 |
| `E3006` | 插件数值越界 | 内存/核心/超时超出范围 | 同上 |
| `E3007` | 插件匹配范围过宽 | 无差别命中且 `priority > 0` | 插件 `{id}` 会命中所有机器，必须给出具体匹配条件 |
| `E3008` | 插件缺少证据 | 无 `evidence.symptom` | 插件 `{id}` 没说明要解决什么症状 |

**插件错误的处理原则**：只跳过该插件，**不阻塞启动**。状态页在「已启用插件」区列出被拒绝项。

### E4xxx 依赖库

| 码 | 标题 | 触发条件 | 文案 | 修复建议 |
|---|---|---|---|---|
| `E2401` | VC++ 运行库缺失 | 退出码 3221225781 / 缺 `msvcp140.dll` | 缺少 Visual C++ 运行库 | 安装 vc_redist.x64.exe 后重试 |
| `E2402` | 模拟器文件缺失 | `emulator.exe` 不存在 | 运行时组件不完整 | 重新部署运行时 |

### E5xxx 设备连接

| 码 | 标题 | 触发条件 | 文案 | 修复建议 |
|---|---|---|---|---|
| `E2501` | adb 连接超时 | 180s 内无设备 | 安卓环境已启动，但 adb 连不上 | 重启运行时；检查是否有其它程序占用 5044 端口 |
| `E2502` | 设备 offline | `device state == offline` | 设备处于离线状态 | 自动重启 adb server；仍失败则重启运行时 |
| `E2503` | 调试未授权 | `device state == unauthorized` | 安卓弹出了「允许 USB 调试吗」但没人点 | 切到 Android 桌面点「允许」 |
| `E2504` | adb server 版本冲突 | 日志含 `adb server version` | adb 服务版本不匹配 | 自动 kill-server 后重启 |

### E6xxx 应用启动

| 码 | 标题 | 触发条件 | 文案 | 修复建议 |
|---|---|---|---|---|
| `E2601` | 应用未安装 | `--launch` 的包不在本地 | 应用 `{pkg}` 还没安装 | 先把 APK 拖进来安装 |
| `E2602` | 应用启动即崩溃 | `waitAppAlive` 失败 | 应用 `{label}` 启动后立即退出 | 可能是 ABI 不匹配或反模拟检测；附崩溃栈 |
| `E2603` | 启动入口解析失败 | `resolveLauncher` 空且 monkey 兜底失败 | 找不到应用的可启动入口 | 尝试切换 ARM 兼容镜像 |
| `E2604` | ARM 转译层断言 | 日志含 `DoBadTrampoline` / `libndk_translation` | 应用与 ARM 转译层不兼容 | 切换到 Android 14 Play 镜像（新版转译层已修复此类断言） |

### E7xxx APK 安装

| 码 | 标题 | 触发条件 | 文案 | 修复建议 |
|---|---|---|---|---|
| `E2701` | APK 无法解析 | `parseApk` 抛错 | 这个 APK 无法解析，可能已损坏 | 重新下载安装包 |
| `E2702` | ABI 不匹配 | `INSTALL_FAILED_NO_MATCHING_ABIS` | 应用只含 ARM 原生库，当前镜像跑不了 | 切换到 ARM 兼容镜像（含 native bridge） |
| `E2703` | 版本降级被拒 | `INSTALL_FAILED_VERSION_DOWNGRADE` | 已装版本更高，无法降级安装 | 先卸载旧版本 |
| `E2704` | 存储空间不足 | `INSTALL_FAILED_INSUFFICIENT_STORAGE` | 安卓数据分区空间不足 | 清理数据分区，或增大分区容量 |
| `E2705` | APK 解析失败（系统侧） | `INSTALL_PARSE_FAILED_*` | 系统拒绝解析该 APK | 文件损坏或签名异常 |
| `E2706` | 签名冲突 | `INSTALL_FAILED_UPDATE_INCOMPATIBLE` | 已装同名应用但签名不同 | 先卸载旧版本 |
| `E2707` | 安装超时 | 超时未返回 | 安装超时（{n} 秒） | 检查磁盘性能；大包需要更长时间 |

---

## 3. 错误码与日志正则的对应

`errcodes.js` 的归因表。日志归因**优先于**退出码猜测，因为日志信息更具体。

| 错误码 | 日志正则（按优先级从上到下匹配） |
|---|---|
| `E2101` | `emulator exit 3221225477` \| `0xC0000005` \| `STATUS_ACCESS_VIOLATION` |
| `E2102` | `Unknown option` \| `invalid .*-gpu` \| `Unrecognized` |
| `E2103` | `Unsupported gpu` \| `invalid -gpu` |
| `E2104` | `Cannot allocate memory` \| `not enough memory` \| `commit charge` \| `Failed to allocate` |
| `E2105` | `port.*(in use\|busy)` \| `Address already in use` \| `bind.*failed` |
| `E2106` | `already running` \| `lock file` \| `AVD is in use` |
| `E2201` | `requires hardware acceleration` \| `acceleration.*not (installed\|available)` \| `WHPX.*(not\|failed)` |
| `E2301` | `system\.img.*(missing\|corrupt)` \| `kernel-ranchu.*(missing\|not found)` \| `verity.*fail` |
| `E2303` | `boot_completed` 超时（由状态机判定，非日志） |
| `E2304` | `mount.*failed` \| `recovery` \| `fs_mgr` |
| `E2305` | `snapshot.*(corrupt\|invalid)` \| `ram\.(bin\|img).*invalid` \| `Failed to load snapshot` |
| `E2401` | `0xc0000135` \| `MSVCP140` \| `VCRUNTIME` \| `STATUS_DLL_NOT_FOUND` |
| `E2503` | `unauthorized` |
| `E2502` | `offline` |
| `E2604` | `DoBadTrampoline` \| `libndk_translation` \| `UnsatisfiedLinkError` \| `dlopen failed` |

**归因原则**（沿用原版 `doctor.js` 的经验）：

1. 失败语境才匹配。正常日志里也常出现 `vulkan` / `EGL` 字样，只匹配带 `fail`/`error` 的组合。
2. 具体优先于笼统。`ACCESS_VIOLATION` 排在 `GPU_INIT` 前面，因为崩溃日志里通常也带渲染初始化信息。
3. 匹配不到就报 `UNKNOWN` 并附完整日志，**绝不瞎猜**。

---

## 4. 状态页要展示什么

每个状态下的最小信息集：

| 状态 | 展示 |
|---|---|
| `checking` | 4 项检查逐条勾选（权限/虚拟化/镜像/转译层） |
| `need-setup` | 未通过项 + 逐条修复步骤 + 「重新检查」 |
| `starting` | 当前子步骤（加载插件 / 推导参数 / 启动进程）+ **本次生效的插件列表** |
| `waiting-adb` | 已等待秒数 + 「adb 没响应」的预设解释 |
| `booting` | 进度不确定态 + 已等待秒数 + 提示「首次启动约 40~90 秒」 |
| `ready` | 引擎状态 + APK 拖放区 + 「打开日志」 |
| `error` | **错误码 + 标题 + 一句原因 + 修复建议** + 复制诊断 + 打开日志 + 重试 |
| `installing` | 文件名 + 进度 + 当前步骤（解析/切换镜像/安装） |

**始终可见**：日志路径、复制诊断按钮、重试按钮。
