# 关于「让 Android 模拟器连上真实蓝牙」

> 这份文档记录了一次完整的技术调查，结论是**做不到**，以及为什么做不到、
> 有没有替代方案。留着避免以后重复研究。

## 一句话结论

Android Emulator 的蓝牙是 **RootCanal 纯软件控制器**，它只仿真蓝牙协议栈，
**没有任何通往主机蓝牙硬件的通路**。这不是配置问题，是架构决定的。

---

## 实测证据

### 1. 模拟器没有蓝牙启动参数

```
$ emulator -help-all | grep -i bluetooth
  bluetooth       Log bluetooth details.        ← 只是日志开关
```

`-feature-list` 里也没有任何 `Bluetooth` / `Netsim` / `Rootcanal` 相关条目。

### 2. 二进制里没有 Windows 蓝牙 API 调用

对 `netsimd.exe`（26MB）做字符串扫描，以下 API 一个都没有：

| 检查项 | 结果 |
|---|---|
| `BthSetServiceState` / `BluetoothFindFirstRadio` / `BluetoothAPIs.dll` | 无 |
| `ws2bth` / `AF_BTH` / `BTHPROTO_RFCOMM`（WinSock 蓝牙地址族） | 无 |
| `BTPROTO_HCI` / `HCI_CHANNEL` / `/dev/vhci`（Linux HCI socket） | 无 |

反过来，能看到大量 `rootcanal::` 命名空间的符号：

```
.?AV?$__Func_impl_no_alloc@P8DualModeController@rootcanal@@...
.?AV?$__Func_base@XV?$shared_ptr@VLinkLayerPacketBuilder@packets@model@@@std@@W4Type@Phy@rootcanal@@...
"rootcanal Controller Properties"
"Activate assertion checks in RootCanal for missing RootCanal features"
```

**RootCanal 是一个完整的蓝牙控制器软件仿真实现** —— 基带、链路层、HCI 全在用户态
跑完。它不需要真实硬件，也没打算连真实硬件。

### 3. guest 里的蓝牙「是开着的」，但那是虚拟的

```
$ adb shell dumpsys bluetooth_manager
  enabled: true
  state: ON
  address: 01:00:00:BB:BB:BB      ← 这个地址是 RootCanal 的标识
  name: sdk_gphone64_x86_64
  0 BLE apps registered
```

所以「Android 里显示蓝牙已开启」这件事是真的，但它的射频不指向任何真实设备。

### 4. netsimd 的 `--connector-instance` 不是硬件桥

```
-c, --connector-instance <CONNECTOR_INSTANCE>
        Enables connector mode to forward packets to another instance
```

「another instance」指的是**另一个 netsim 实例**（多开模拟器时让它们的虚拟蓝牙
互相配对），不是主机蓝牙。

---

## netsim 实际能做什么

从 `netsimd.exe` 内置的 gRPC API 文档提取：

| 能力 | 说明 |
|---|---|
| `BleBeacon` / `ble_beacon` / `beacon-chip-1` | **创建模拟 BLE 信标** |
| `"Creates a simulated device (such as a BLE beacon)"` | 通过 gRPC 注册虚拟蓝牙设备 |
| `EmulatedBluetoothService`（见 `emulated_bluetooth.proto`） | 注册仿真蓝牙外设，模拟器主动连它 |
| PCAP 抓包 | 可以抓虚拟链路的包 |

**这意味着**：如果目标是「测试一个 BLE 应用能不能发现设备」，可以写一个 gRPC 客户端
注册虚拟 beacon —— 不需要真实硬件。

但如果是「让 Android 里的音乐 App 连我的蓝牙耳机」，做不到。

---

## 为什么架构上就不可能

模拟器的蓝牙从 guest 到"外界"的路径是：

```
Android App
  ↓ BluetoothAdapter
  ↓ Bluetooth Stack (guest 内，AOSP)
  ↓ HCI 字符设备
  ↓ [virtio-serial / qemu pipe]
  ↓ netsimd (Host)
  ↓ RootCanal (软件控制器)
  ↓ BLE / BR-EDR 数据包 —— 到此为止，全是内存里的模拟
  ✗ 没有下一步
```

要连真实硬件，需要把最下面那层换成 **HCI 到物理适配器的直通**，也就是：

- **Linux**：`btvirt` / `hciattach` 把 HCI socket 接到 BlueZ，可以用 `vhci`
  （Android Emulator 在 Linux 上理论上也不支持这条路，但至少内核有接口）
- **Windows**：没有 `vhci` 等价物。Windows 的蓝牙协议栈不对外暴露 HCI 层，
  第三方程序只能通过 `bthprops.cpl` 的 Profile 接口（RFCOMM/HFP 等）通信，
  **拿不到原始 HCI 包**。

这就是根本障碍：**Windows 不给你 HCI 层**。而 Android 需要的是 HCI。

---

## 替代方案

### 方案 A：用 WSA（Windows Subsystem for Android）

WSA 的蓝牙也是仿真的（通过 `bthserv` 桥接有限能力），**同样连不上真实耳机**。
WSA 已于 2025 年停止支持。

### 方案 B：真机 + scrcpy

如果目的是「在电脑上用 Android 应用 + 用电脑的蓝牙外设」：

- 一台真安卓手机，USB 连电脑
- `scrcpy` 投屏到电脑，键鼠可用
- 手机自己的蓝牙连耳机，电脑只是显示器

这是**唯一能真正用上蓝牙的路径**，代价是需要一台手机。

### 方案 C：虚拟 BLE 设备（如果只是开发/测试）

用 netsim 的 gRPC 接口注册模拟 BLE beacon。适合：

- 测试 BLE 扫描逻辑
- 测试蓝牙配对流程
- 不涉及音频传输

我可以做一个插件来实现这个，但它**只能仿真设备，不能连真实硬件**。

---

## 我目前的做法

界面上的蓝牙一栏显示：

```
主机蓝牙可用（你的适配器名）。但 Android 模拟器不支持把主机蓝牙直通给 guest ——
guest 内的蓝牙是虚拟控制器，只能仿真配对，连不上真实耳机/手环。
```

**没有做「开启蓝牙直通」的开关** —— 那会是个永远不生效的假开关。
给用户一个假开关比明确说"不支持"更糟：他会花几个小时调设置，最后发现是骗人的。

---

## 如果将来想推进

唯一可能的路径是等 **Windows 暴露 HCI 层**，或者 Google 给 emulator 加
`-bluetooth host` 之类的参数。目前（emulator 37.4.2，2026-11）两者都没有。

可以定期查：

```
emulator -help-all | grep -i bluetooth
```

如果哪天出现类似 `-bluetooth-adapter <name>` 的参数，那就是支持了。