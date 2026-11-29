# zhulightApk 插件规范 v1

> 一句话：插件是**声明式的机器适配补丁**，不是代码。它只回答三个问题——「这台机器什么症状」「改哪些参数」「怎么算改好了」。
>
> 不含可执行代码，所以 AI 可以放心生成，用户机器不会被任意脚本接管。

---

## 1. 为什么是插件模式

一个 Android 模拟器运行器要面对的现实：**没有任何一套启动参数能在所有电脑上跑通。**

失败的组合几乎无穷：显卡驱动版本、核显/独显切换、WHPX 与 AEHD 的可用性、Hyper-V 是否抢占、内存与核心数、磁盘速度、系统 build、杀软拦截。原 ApkStart 用两种手段对抗：

1. 内置的**自动降级重试**（`planVariants()`：GPU 后端 → 软件渲染 → 最小内存冷启动，最多 4 组）
2. 手工写的**驱动补丁 JSON**（`src/core/drivers.js`：`match` + `effect`，白名单校验）

第 1 种是通用兜底，第 2 种是精准射击。插件模式就是把第 2 种做成第一等公民：

- 自动降级是「我猜」，插件是「我知道」
- AI 擅长从日志里认出「这是 AMD 核显 + 37.x 模拟器的 Vulkan 崩溃」，然后写出一条精准补丁
- 补丁可校验、可回滚、可分享，比让用户去改 JSON 靠谱得多

**关键约束：插件不允许是代码。** 一旦允许 JS/命令，AI 生成的脚本就变成了在用户机器上执行的任意代码，安全边界彻底消失。所以这里用「白名单参数 + 固定动作表」把表达力限制在一个**可证明安全**的子集里。

---

## 2. 四种插件

| kind | 作用 | 典型场景 |
|---|---|---|
| `patch` | 改启动参数 | 「AMD 核显 + emulator 37.x 开 host 会崩，改 swangle」 |
| `check` | 加一条安装态检查项 | 「这台机器 VT-x 开了但 WHPX 没开，提示用户去开」 |
| `remedy` | 给错误码配修复步骤 | 「E2103 = 快照损坏 → 作废快照并冷启动」 |
| `keymap` | 给指定应用配按键映射 | 「PUBG 用 WASD 走位，映射到触屏摇杆」 |

一个插件只做一件事。要同时改参数又加检查，写两个。

---

## 3. 文件位置与加载顺序

**只有软件本体目录下一个位置**（便携包定位，插件跟着程序走）：

```
<程序目录>\resources\app\plugins\              ← 内置插件 + 用户/AI 生成，同一个地方
<程序目录>\resources\app\plugins\disabled\     ← 停用的挪到这里（不加载，文件保留）
```

（开发模式下就是 `app\plugins\`。该目录不可写时，加载会回退 `%APPDATA%\zhulightapk\plugins`。）

这是刻意的选择：本项目是便携包，用户会把整个文件夹拷到 U 盘或另一台机器。
如果插件放在 `%APPDATA%`，换台机器适配好的补丁就丢了，得重新生成一遍。

**唯一例外**：程序目录不可写（装进了 `Program Files` 又没提权）时，自动回退到
`%APPDATA%\zhulightapk\plugins`，并在状态页显示一条提示。便携使用不会遇到。

同名 `id` 时后加载的覆盖先加载的。加载时按 `priority` 升序、`match` 具体度升序叠加，
越靠后越优先（同 flag 后者覆盖前者）。

**插件坏了不能拖垮程序**：任何一个插件校验失败，只跳过它并在状态页记一条
`E3001 插件被拒绝`，其它插件照常生效。

---

## 4. 校验的硬边界

这是整套机制能成立的前提。以下任一不满足，插件被**拒绝加载**（不是警告）：

| 检查 | 规则 | 拒绝原因码 |
|---|---|---|
| 结构 | 必须通过 `schema/zhl-plugin-1.schema.json` | E3001 |
| 启动参数 | 只能出现在 `allowedFlag` 白名单里 | E3002 |
| config.ini 键 | 只能出现在 `allowedIniKey` 白名单里 | E3003 |
| 环境变量 | 只允许 `ZHL_` / `ANDROID_` 前缀 | E3004 |
| guest 命令 | 只能从固定动词表里选，不能带 shell 管道 | E3005 |
| 数值范围 | 内存 1536~16384、核心 1~8、超时 60~600s | E3006 |
| 匹配宽泛度 | `match` 为空或只有 `any:true` 且 `priority>0` → 拒绝 | E3007 |
| 证据 | 必须有 `evidence.symptom` | E3008 |

**为什么「过于宽泛」也要拒绝**：一条 `match: {any: true}` 的补丁会命中所有机器。如果它写错了，就是全体用户一起坏。AI 最容易犯这个错——「保险起见全匹配上」。所以规则是：无差别命中只允许 `priority <= 0`（垫底位置，会被任何具体补丁覆盖）。

---

## 5. 生效与回滚

```
加载 → 校验 → 匹配本机 → 叠加 effect → 注入启动参数
                                    ↓
                          记录到 applied.json（含每条补丁的命中理由）
                                    ↓
        启动成功 → 标记生效        启动失败 → 按 verify.autoDisableAfterFails 自动禁用
```

每次启动都在 `applied.json` 里留一条可读记录：

```json
{
  "at": "2026-11-29T10:40:12+08:00",
  "host": { "gpuVendor": "amd", "gpuName": "Radeon 780M", "accel": "aehd", "emulatorVersion": "37.1.9" },
  "applied": [
    { "id": "amd-igpu-host-crash", "why": "gpu=amd, emu=37.1.9", "effect": { "gpuMode": "swangle" } }
  ],
  "rejected": [],
  "result": "boot-ok"
}
```

状态页把它渲染成「本次启动用了哪几条补丁、为什么」。这一条记录是排障时最有价值的信息——用户把这段贴出来，就能判断是不是补丁的问题。

---

## 6. 唯一允许的「命令」：guest 动词表

`effect.guestBootCommands` 是插件唯一能影响 Android 内部的通道。它不是 shell，是一组**语义化的原子操作**，程序侧自己拼 adb 命令：

| action | 实际执行 | 允许的 value |
|---|---|---|
| `set-language` | `-change-locale` 启动参数 | BCP-47，如 `zh-CN` |
| `install-ime` | `adb install` 内置输入法 + `ime enable` | `pinyin` |
| `grant-permissions` | `pm grant` 应用声明的运行时权限 | `all` |
| `set-density` | `wm density` | 120~480 整数 |
| `set-font-scale` | `settings put system font_scale` | 0.85~1.3 |
| `enable-animations` / `disable-animations` | `settings put global *_animation_scale` | 无 |
| `keep-awake` | `svc power stayon true` | 无 |

**没有 `run-shell`，也不会有。** 需要更复杂的能力就加动词，而不是放开命令执行。

---

## 7. 与状态机的关系

插件挂在启动状态机的两个位置：

```
检查环境 ──┬─ kind=check 插件追加检查项
           └─ 内置检查（权限/虚拟化/镜像/转译层）
    ↓
启动引擎 ── patch 插件注入参数
    ↓
等待 adb
    ↓
启动桌面 ── 失败 → 按错误码查 remedy 插件 → 状态页显示修复步骤
```

`remedy` 的 `steps` 也只能选动作白名单（`restart-runtime` / `clear-avd-lock` / `discard-snapshot` / …），AI 描述意图，程序决定怎么执行。这样即使用户点错也不会执行危险操作。

---

## 8. 安全边界总结

| 威胁 | 防护 |
|---|---|
| AI 生成恶意脚本 | 没有代码执行路径；参数与动作全白名单 |
| 补丁写错导致全体用户起不来 | 宽泛匹配限制 + 失败自动禁用 + 单条插件独立加载 |
| 补丁里塞路径穿越 | `env` 只允许前缀，`configIni` 只允许键名白名单，无文件路径字段 |
| 补丁互相打架 | 按 priority 叠加 + `applied.json` 记录最终值与来源 |
| 用户不知道该信谁 | 状态页显示每条补丁的 `author` / `evidence` / 命中理由，可单条停用 |

---

## 9. 版本演进

`format: "zhl-plugin/1"` 是硬版本。新增可选字段不升版本；新增枚举值（比如新的 `action`）升到 `/2`，同时程序保留对 `/1` 的加载能力。

**发布插件包时**带上 `minAppVersion`，让老版本程序直接拒绝新插件，而不是行为未定义。
