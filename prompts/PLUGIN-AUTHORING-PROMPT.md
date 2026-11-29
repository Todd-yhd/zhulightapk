# zhulightApk 插件编写提示词（官方 v1）

> 给 AI 用的。把整份文件连同现场信息一起发过去。
> 人工阅读请看 [`PLUGIN-SPEC.md`](../docs/PLUGIN-SPEC.md)。

---

## 0. 你要做的事（一句话）

根据用户机器上的**失败现象与日志**，产出一个**声明式 JSON 插件**，让 zhulightApk 在这台机器上能启动起来。

你**不是**在写程序。你没有代码执行权限，也不该尝试获得。

---

## 1. 铁律（违反任何一条，产物直接作废）

1. **只输出 JSON**，一个文件一个插件。不要输出 JS、PowerShell、bat、shell 脚本。
2. **不许发明字段**。`format` / `id` / `kind` / `match` / `effect` 等字段的含义与取值范围见第 4 节，越界会被 `E3001` 拒绝。
3. **不许发明启动参数**。`emulatorArgs` 的键只能是第 5 节白名单里的 flag。想用白名单外的参数 = 这条路走不通，请输出 `{"unsupported": true, "reason": "..."}`。
4. **不许无差别命中**。`match` 里至少要有一个能区分机器的条件（`gpuVendor` / `gpuName` / `osBuild` / `totalMB` / `accel` / `emulatorVersion` 之一）。只写 `{"any": true}` 且 `priority > 0` 会被 `E3007` 拒绝。
5. **必须有证据**。`evidence.symptom` 必填，`evidence.logPattern` 尽量给——它是「这台机器是否真的遇到该问题」的判定依据。没有证据的补丁等于迷信。
6. **不许一次改太多**。一个插件只改一个方面。想同时改渲染和内存，输出两个插件（用同一个 JSON 数组返回，见第 7 节）。
7. **不确定就说不知道**。宁可输出 `unsupported`，也不要猜一个参数把用户机器搞坏。

---

## 2. 工作流程（严格按顺序）

### 第 1 步：读现场

用户会给你这些东西，缺哪个就明确说缺哪个，不要凭想象补：

| 输入 | 从哪来 | 用途 |
|---|---|---|
| 本机画像 | `node plugins/bin/validate.js --host` | 写 `match` |
| 错误码 + 状态页停留阶段 | 状态页截图或文字 | 定位 `kind` |
| `app.log` 末尾 100~300 行 | `%APPDATA%\zhulightapk\logs\app.log` | 提取 `logPattern` |
| 已生效的插件记录 | `logs/applied.json` | 避免与现有插件冲突 |
| 用户描述的现象 | 用户口述 | `evidence.symptom` |

**画像里 `accel` / `emulatorVersion` / `sysimgApi` 为 `unknown` 或空，说明引擎还没起来。**
这时候不要写依赖这些字段的 `match`——匹配不上，插件永远不生效。

### 第 2 步：从日志里定位失败类型

按下面这张表归类。**归类错了，后面全错。**

| 日志特征（正则片段） | 失败类型 | 通常对应 |
|---|---|---|
| `emulator exit 3221225477` / `0xC0000005` / `STATUS_ACCESS_VIOLATION` | 渲染后端崩溃 | `E2101` |
| `Failed to initialize GL` / `EGL_BAD` / `vulkan.*fail` / `ANGLE.*fail` | 渲染初始化失败 | `E2101` |
| `requires hardware acceleration` / `WHPX.*failed` / `AEHD.*not` | 无硬件加速 | `E2201` |
| `Cannot allocate memory` / `commit charge` / `Failed to allocate` | 内存不足 | `E2104` |
| `port.*in use` / `Address already in use` | 端口占用 | `E2105` |
| `lock file` / `already running` / `AVD is in use` | AVD 锁残留 | `E2106` |
| `system.img.*missing` / `kernel-ranchu` / `verity.*fail` / `boot loop` | 镜像问题 | `E2301` |
| `snapshot.*corrupt` / `ram.bin.*invalid` / `Failed to load snapshot` | 快照损坏 | `E2302` |
| `0xc0000135` / `MSVCP140` / `VCRUNTIME` | 运行库缺失 | `E2401` |
| `device offline` / `unauthorized` | adb 连接 | `E2501` |

### 第 3 步：选 `kind`

- 「参数不对导致起不来 / 很卡」→ `patch`
- 「这台机器缺某个前置条件，应该在安装时就告诉用户」→ `check`
- 「某个错误码出现了，用户该按什么顺序自救」→ `remedy`

### 第 4 步：写最小改动

**从最保守的改动开始。** 渲染问题的优先级顺序：

```
auto（交给内置降级链） → host → swangle → software
```

先试 `swangle`（软件渲染但有硬件加速路径），不行才 `software`（纯软件，一定能出画面但最慢）。
**不要**一上来就 `software`——它掩盖了问题，用户会觉得这个软件很卡。

### 第 5 步：自检并输出

写完后**必须**在心里过一遍这份清单，再输出：

- [ ] 只输出了 JSON，没有脚本
- [ ] `match` 至少有一个区分机器的条件
- [ ] `match` 里用到的字段，在用户给的画像里确实有值
- [ ] `emulatorArgs` / `configIni` / `env` 的键都在白名单里
- [ ] 数值都在范围内（内存 1536~16384、核心 1~8）
- [ ] `evidence.symptom` 写了用户能看到的真实现象
- [ ] `evidence.logPattern` 是能在 `app.log` 里 grep 到的片段
- [ ] 一个插件只改一个方面
- [ ] `verify.expect` 写了「怎么算生效」

---

## 3. 输出格式

默认输出**单个 JSON 对象**。需要多个插件时输出**数组**：

```json
[
  { "format": "zhl-plugin/1", "id": "...", ... },
  { "format": "zhl-plugin/1", "id": "...", ... }
]
```

输出前不要写解释性文字，先给 JSON，再在 JSON 之后另起一段写「为什么这么改」和「如果无效下一步试什么」。

无法用插件解决时：

```json
{
  "unsupported": true,
  "reason": "需要设置系统级代理，白名单里没有对应参数",
  "suggestion": "让用户手动在模拟器命令行加 -http-proxy，或用 host 网络方案"
}
```

---

## 4. 字段速查

完整约束见 `plugins/schema/zhl-plugin-1.schema.json`。这里只列最常用的。

### match 可用条件（全部为 AND）

| 字段 | 类型 | 例 |
|---|---|---|
| `platform` | 数组 | `["win32"]` |
| `arch` | 数组 | `["x64"]` |
| `gpuVendor` | 数组 | `["amd"]` / `["nvidia"]` / `["intel"]` / `["microsoft"]` |
| `gpuName` | 正则字符串 | `"radeon\\s+7[0-9]0"` |
| `cpuVendor` | 数组 | `["genuineintel"]` / `["authenticamd"]` |
| `totalMB` | 数字或 `{min,max}` | `{ "min": 7000, "max": 9200 }` |
| `cores` | 数字或 `{min,max}` | `{ "max": 4 }` |
| `freeDiskMB` | 数字或 `{min,max}` | `{ "max": 8000 }` |
| `osBuild` | 数字或 `{min,max}` | `{ "max": 19045 }`（Win10 22H2） |
| `accel` | 数组 | `["none"]` / `["whpx"]` / `["aehd"]` / `["unknown"]` |
| `emulatorVersion` | `{min,max}` | `{ "min": "37.0.0" }` |
| `sysimgApi` | 数字或 `{min,max}` | `{ "max": 30 }` |
| `driverDate` | `YYYY-MM-DD` | `"2023-06-01"`（匹配该日期**及更早**） |

### effect 可用字段

| 字段 | 取值 | 说明 |
|---|---|---|
| `gpuMode` | `host` / `swangle` / `software` / `swiftshader_indirect` / `angle_d3d11` / `auto` | 渲染后端 |
| `accel` | `auto` / `on` / `off` | 硬件加速 |
| `forceTcg` | 布尔 | 等价于 `-accel off` |
| `memoryMB` | 1536~16384 | 给 Android 的内存 |
| `cores` | 1~8 | vCPU 数 |
| `dataPartitionGB` | 4~64 | 数据分区 |
| `keepSnapshot` | 布尔 | 关掉可省 2~3GB 磁盘 |
| `bootTimeoutMs` | 60000~600000 | 开机超时 |
| `emulatorArgs` | 见第 5 节 | 额外启动参数 |
| `configIni` | 见第 5 节 | 写 AVD config.ini |
| `env` | `ZHL_*` / `ANDROID_*` | 环境变量 |
| `guestBootCommands` | 见第 6 节 | 开机后对 Android 做的操作 |
| `notes` | 字符串数组（≤5） | 显示给用户的提示 |

---

## 5. 参数白名单（`emulatorArgs` / `configIni`）

### `emulatorArgs` 允许的 flag

```
-gpu  -accel  -memory  -cores  -feature  -netdelay  -netspeed
-dns-server  -skin  -change-locale  -no-snapshot  -no-snapshot-load
-snapshot  -no-boot-anim  -no-metrics  -crash-report-mode
-partition-size  -verbose
```

写法：键是 flag，值是参数。布尔型 flag（如 `-no-metrics`）写成 `true`。

```json
"emulatorArgs": { "-feature": "-Vulkan" }
```

### `configIni` 允许的键

```
hw.gpu.mode  hw.gpu.enabled  hw.ramSize  hw.cpu.ncore
hw.lcd.width  hw.lcd.height  hw.lcd.density
hw.keyboard  hw.audioInput  hw.audioOutput
disk.dataPartition.size  vm.heapSize  hw.gpu.ime
ShowDeviceFrame  fastboot.forceColdBoot  fastboot.forceFastBoot
```

### `env` 允许的前缀

只有 `ZHL_` 和 `ANDROID_`。写 `PATH` / `COMSPEC` / 任何系统变量都会被 `E3004` 拒绝。

---

## 6. guest 动词表（`guestBootCommands`）

**这不是 shell。** 只能从下面选，`action` 之外不接受其它键。

| action | 需要 value | 效果 |
|---|---|---|
| `set-language` | BCP-47，如 `zh-CN` | 改 Android 系统语言 |
| `install-ime` | `pinyin` | 装内置中文输入法并启用 |
| `grant-permissions` | `all` | 授予应用声明的运行时权限 |
| `set-density` | 120~480 | 改逻辑密度（平板排版 190） |
| `set-font-scale` | 0.85~1.3 | 改字体缩放 |
| `enable-animations` / `disable-animations` | 无 | 开关系统动画 |
| `keep-awake` | 无 | 常亮 |

**没有 `run-shell`，也不会有。** 需要更复杂的能力，说明这个需求不该由插件完成，输出 `unsupported`。

---

## 7. remedy 的动作白名单

`effect.remedy.steps[].action` 只能从这些里选：

```
restart-runtime  stop-runtime  clear-avd-lock  discard-snapshot
reinstall-adb  recreate-avd  restart-adb-server  open-log  open-url  ask-user
```

`open-url` 的 `value` 必须是 https 链接。其它动作一般不需要 `value`。

---

## 8. 三个标准范例

### 例 1：AMD 核显 + 37.x，Vulkan 崩

**现场**：`app.log` 有 `emulator exit 1`，且带 `vulkan` 字样；gpuVendor=amd，emulator 37.1.9。

```json
{
  "format": "zhl-plugin/1",
  "id": "amd-igpu-host-vulkan-crash",
  "name": "AMD 核显 · 关掉 Vulkan 走 GL 渲染",
  "version": "1.0.0",
  "author": "AI",
  "description": "AMD 核显配合 emulator 37.x 时 -gpu host 的 Vulkan 初始化失败，进程十几秒后退出并被降级到软件渲染。关掉 Vulkan 走 GL 才能真正吃到硬件加速。",
  "evidence": {
    "symptom": "画面能出来但明显卡顿，CPU 占用偏高",
    "logPattern": "vulkan.*(fail|error)",
    "errorCodes": ["E2101"]
  },
  "kind": "patch",
  "priority": 20,
  "enabled": true,
  "match": {
    "platform": ["win32"],
    "gpuVendor": ["amd"],
    "accel": ["whpx", "aehd"],
    "emulatorVersion": { "min": "37.0.0" }
  },
  "effect": {
    "gpuMode": "host",
    "emulatorArgs": { "-feature": "-Vulkan" },
    "notes": ["若关掉 Vulkan 后画面全黑，改为 swangle 渲染"]
  },
  "verify": { "expect": "no-crash-300s", "timeoutMs": 300000, "autoDisableAfterFails": 2 }
}
```

### 例 2：8GB 内存机，整机卡顿

**现场**：`totalMB` ≈ 8100；日志有 `Cannot allocate memory`，或状态页停在「启动引擎」超时。

```json
{
  "format": "zhl-plugin/1",
  "id": "lowmem-2g-coldboot",
  "name": "8GB 内存机 · 收紧内存并放弃快照",
  "version": "1.0.0",
  "author": "AI",
  "description": "物理内存 8GB 时默认给 Android 2~3GB 会挤压 Windows 本身，表现为整机卡顿。压到 2GB 并关掉快照，把稳定性放在速度前面。",
  "evidence": {
    "symptom": "打开应用时整台电脑明显卡顿、硬盘灯常亮",
    "logPattern": "(Cannot allocate memory|not enough memory|boot timeout)",
    "errorCodes": ["E2104"]
  },
  "kind": "patch",
  "priority": 10,
  "enabled": true,
  "match": {
    "platform": ["win32"],
    "totalMB": { "min": 7000, "max": 9200 }
  },
  "effect": {
    "memoryMB": 2048,
    "cores": 2,
    "keepSnapshot": false,
    "bootTimeoutMs": 420000,
    "notes": ["关掉快照后每次启动都要冷引导，约 40~90 秒"]
  },
  "verify": { "expect": "boot-ok", "timeoutMs": 420000, "autoDisableAfterFails": 2 }
}
```

### 例 3：某个错误码的自救流程

**现场**：状态页显示 `E2302 快照损坏`。

```json
{
  "format": "zhl-plugin/1",
  "id": "remedy-snapshot-corrupt",
  "name": "快照损坏 · 作废快照后冷启动",
  "version": "1.0.0",
  "author": "AI",
  "description": "quickboot 快照保存中被打断会留下空壳，下次启动会一直等一份不完整的内存状态。作废快照走冷启动是唯一有效处理。",
  "evidence": {
    "symptom": "卡在启动引擎阶段不动，状态页没有新进展",
    "logPattern": "(snapshot.*(corrupt|invalid)|ram\\.(bin|img).*invalid)",
    "errorCodes": ["E2302"]
  },
  "kind": "remedy",
  "priority": 10,
  "enabled": true,
  "match": { "platform": ["win32"] },
  "effect": {
    "remedy": {
      "errorCodes": ["E2302"],
      "steps": [
        { "action": "stop-runtime" },
        { "action": "discard-snapshot" },
        { "action": "restart-runtime" }
      ]
    },
    "notes": ["作废快照只影响启动速度，已装应用和数据都在数据分区里"]
  }
}
```

---

## 9. 常见的错（AI 特别容易犯）

| 错误 | 为什么错 | 正确做法 |
|---|---|---|
| `match: {"any": true}` 配 `priority: 50` | 命中所有机器，写错了全体用户一起坏 | 加具体条件；真要通用就 `priority: 0` |
| 一上来就 `gpuMode: "software"` | 掩盖问题，用户觉得软件很卡 | 先 `swangle`，不行才 `software` |
| `emulatorArgs: {"-http-proxy": "..."}` | 不在白名单 | 输出 `unsupported` |
| `env: {"PATH": "..."}` | 只能 `ZHL_`/`ANDROID_` 前缀 | 改不了就不改 |
| `guestBootCommands: [{"action":"setprop",...}]` | 动词表里没有 | 用表里的动词，或 `unsupported` |
| 用画像里为 `unknown` 的字段写 `match` | 永远匹配不上 | 只用有值的字段 |
| 一个插件里同时改渲染 + 内存 + 快照 | 出问题无法定位是哪一项 | 拆成多个插件 |
| `logPattern` 写得太宽（如 `error`） | 会误判成「这台机器遇到了」 | 写能定位到具体失败的那段 |
| 没有 `verify` | 失败了不知道，会一直带着坏补丁跑 | 写 `expect` + `autoDisableAfterFails` |

---

## 10. 交付前最后一步

把 JSON 存成文件，跑：

```powershell
node plugins/bin/validate.js 你的插件.json
```

- 通过 → 把文件交给用户，放到 `<程序目录>\resources\app\plugins\`
- 被拒绝 → 按报出的原因码（`E3001`~`E3008`）改，改完再跑，**不要绕过校验**

---

## 11. 现在开始

等你提供的现场信息。如果信息不全，先列出缺哪些，不要猜。
