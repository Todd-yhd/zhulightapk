# 一键提示词模板（复制粘贴用）

> 面向普通用户：不用理解插件规范，把这段发给任何 AI，附上日志即可。
> 完整规范见 [`PLUGIN-AUTHORING-PROMPT.md`](PLUGIN-AUTHORING-PROMPT.md)。

---

## A. 最简版（推荐，直接复制）

```
你是 zhulightApk 的插件工程师。zhulightApk 是一个 Windows 上的 Android 运行器。
我的 zhulightApk 启动不起来 / 很卡，需要你写一个插件来修。

规则（必须遵守）：
1. 只输出 JSON，不要写脚本、不要写代码。
2. 不许发明字段和启动参数，只能从下面给的清单里选。
3. match 必须至少有一个能区分机器的条件，不许写 {"any": true}。
4. 必须有 evidence.symptom，尽量给 evidence.logPattern（能在日志里 grep 到的片段）。
5. 一个插件只改一个方面。
6. 不确定就输出 {"unsupported": true, "reason": "..."}，不要猜。

【本机画像】
（把 node plugins/bin/validate.js --host 的输出贴这里）

【状态页显示】
停留阶段：
错误码：

【日志末尾 300 行】
（把 %APPDATA%\zhulightapk\logs\app.log 的末尾贴这里）

【我已启用的插件】
（把 %APPDATA%\zhulightapk\logs\applied.json 的内容贴这里，没有就写"无"）

【允许的插件字段】
match 可用：platform / arch / gpuVendor / gpuName / cpuVendor / totalMB / cores /
  freeDiskMB / osBuild / accel / emulatorVersion / sysimgApi / driverDate
effect 可用：gpuMode / accel / forceTcg / memoryMB / cores / dataPartitionGB /
  keepSnapshot / bootTimeoutMs / emulatorArgs / configIni / env / guestBootCommands / notes
kind：patch（改参数）/ check（加检查项）/ remedy（配修复步骤）/ keymap（按键映射）

【允许的启动参数】
-gpu -accel -memory -cores -feature -netdelay -netspeed -dns-server -skin
-change-locale -no-snapshot -no-snapshot-load -snapshot -no-boot-anim -no-metrics
-crash-report-mode -partition-size -verbose

【允许的 guest 动作】（这不是 shell）
set-language / install-ime / grant-permissions / set-density / set-font-scale /
enable-animations / disable-animations / keep-awake

【修复动作白名单】
restart-runtime / stop-runtime / clear-avd-lock / discard-snapshot / reinstall-adb /
recreate-avd / restart-adb-server / open-log / open-url / ask-user

先给 JSON，JSON 之后另起一段写「为什么这么改」「如果无效下一步试什么」。
```

---

## B. 采集现场信息（在 zhulightApk 目录下运行）

```powershell
# 1. 本机画像
node plugins/bin/validate.js --host

# 2. 日志末尾（发 300 行足够）
Get-Content "$env:APPDATA\zhulightapk\logs\app.log" -Tail 300

# 3. 上次启动用了哪些插件
Get-Content "$env:APPDATA\zhulightapk\logs\applied.json" -ErrorAction SilentlyContinue

# 4. 校验 AI 给你的插件
node plugins/bin/validate.js 下载来的插件.json
```

通过后把 JSON 文件放进：

```
<程序目录>\resources\app\plugins\
```

重启 zhulightApk，状态页会显示这条插件是否命中、为什么命中。

---

## C. 分场景提示词

### C1. 启动失败（有明确错误码）

在上面 A 的基础上，把这段加在【日志】后面：

```
补充要求：
- 先判断失败类型（渲染崩溃 / 无加速 / 内存不足 / 端口占用 / 锁残留 / 镜像损坏 / 快照损坏 / 运行库缺失）。
- 如果是渲染问题，gpuMode 请按 swangle → software 的顺序升级，不要直接 software。
- 这条插件属于 patch 还是 remedy，请说明理由。
```

### C2. 能启动但很卡

```
补充要求：
- 先确认是「真卡」还是「被降级到软件渲染」：看日志里有没有 exit 3221225477 或 vulkan fail。
- 如果在软件渲染，优先修渲染路径；只有确实没有硬件加速时才考虑降分辨率/降内存。
- 不要用降低分辨率来掩盖渲染崩溃。
```

### C3. 安装阶段提示缺条件

```
补充要求：
- kind 用 check。
- detail 写清楚「去哪开、叫什么名字、开完要不要重启」。
- 注意区分「Windows 虚拟机监控程序平台（HypervisorPlatform）」和
  「虚拟机平台（VirtualMachinePlatform）」——模拟器要的是前者。
```

### C4. 让 AI 审阅已有插件

```
你是 zhulightApk 的插件审阅者。下面这个插件可能有问题，请指出：
1. match 是否过宽（会不会命中不该命中的机器）；
2. effect 是否有互相冲突的字段（如 gpuMode=host 配 forceTcg=true）；
3. 是否一次改了太多方面；
4. evidence.logPattern 是否会误判；
5. verify 是否足以判定「生效」。
只指出问题，不要重写；如果我要求重写再给新的 JSON。

【插件】
（贴 JSON）
```

---

## D. 让 AI 批量生成候选插件

```
请为本机生成 2~3 个互斥的候选插件，每个只改一个方面，id 以 -v1 / -v2 结尾。
我会逐个启用测试，所以它们不能同时生效（用相同的 match 但不同的 priority 不行，
请用 priority 相同但 enabled 不同的方式让我手动切换）。

输出 JSON 数组，并在数组后给出「建议的试错顺序」和「每个方案的代价」。
```

---

## E. 安全提醒（给用户的）

- 插件**只能改启动参数**，不能执行任意代码。这是设计上的硬边界，不是权限没给够。
- 但**仍然不要运行来路不明的插件包**——配置错了会让程序起不来（不会损坏系统，但会浪费时间）。
- 每条插件在状态页都能看到 `author` 与「为什么命中」，可疑就停用。
- 插件出问题时，删掉 `<程序目录>\resources\app\plugins\` 下对应文件即可完全恢复默认行为。
