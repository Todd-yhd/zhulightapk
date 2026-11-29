'use strict';
/**
 * 硬件直通：摄像头、蓝牙、屏幕方向。
 *
 * 这三件事的共同点：都是「把主机的硬件能力交给 Android」，
 * 但可行性完全不同，必须分开对待 —— 不能为了让功能列表好看就假装都能做。
 *
 * 摄像头：**真能直通**。emulator 支持 `-camera-back webcam0` 把主机 USB 摄像头
 *         喂给 guest。需要先枚举、确认名字，且同一摄像头不能被别的程序占用。
 *
 * 蓝牙：**模拟器不支持主机蓝牙直通**。Android Emulator 没有 `-bluetooth` 之类的
 *       开关，guest 里的蓝牙是 netsim 虚拟控制器（只能跟其他模拟器配对）。
 *       所以这里只能检测状态 + 解释清楚，不能假装能连用户的蓝牙耳机。
 *
 * 横屏：**只是换面板尺寸**。`-skin 1280x720` 即可，但必须在启动时定，
 *       运行中换要重启运行时（原版就是这样，代价约 40 秒）。
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const store = require('./store');

// ---------------- 摄像头 ----------------

/**
 * 枚举主机上可供模拟器使用的摄像头。
 *
 * 用 `emulator -webcam-list` 而不是自己枚举 DirectShow 设备：
 * 模拟器认得的名字才是能直接传给 `-camera-back` 的名字，
 * 自己拼一个 "Integrated Camera" 进去可能因为格式不支持而失败。
 *
 * @param {string} emulatorExe
 * @returns {Promise<{ok:boolean, cameras:Array<{name,id,format,label}>, error?:string}>}
 */
function listCameras(emulatorExe) {
  return new Promise((resolve) => {
    if (!emulatorExe || !fs.existsSync(emulatorExe)) {
      return resolve({ ok: false, cameras: [], error: '找不到模拟器' });
    }
    execFile(emulatorExe, ['-webcam-list'], { timeout: 15000, windowsHide: true },
      (err, stdout, stderr) => {
        const text = `${stdout || ''}\n${stderr || ''}`;
        const cameras = [];
        // 形如：Camera 'Integrated Camera' can be specified by label as 'webcam0'
        //       or by id as '\\?\usb#...' and will use pixel format 'NV12'
        const re = /Camera\s+'([^']+)'\s+can be specified by label as\s+'([^']+)'/gi;
        let m;
        while ((m = re.exec(text))) {
          const name = m[1];
          const label = m[2];
          const fmt = new RegExp(`'${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'[\\s\\S]{0,300}?pixel format\\s+'([^']+)'`, 'i').exec(text);
          cameras.push({ name, label, format: fmt ? fmt[1] : '' });
        }
        resolve({ ok: true, cameras, raw: text.trim() });
      });
  });
}

/**
 * 摄像头该用什么参数。
 * @param {object} s settings
 * @param {Array} cameras listCameras() 的结果
 * @returns {{args:string[], note:string}}
 */
function cameraArgs(s, cameras) {
  const e = (s && s.engine) || {};
  const mode = String(e.camera || 'none');       // none | webcam | emulated
  const which = String(e.cameraDevice || 'webcam0');
  const facing = String(e.cameraFacing || 'back');  // back | front | both

  if (mode === 'none') return { args: [], note: '相机已关闭' };

  if (mode === 'emulated') {
    // 模拟器内置的假相机：没有真实画面，但应用不会因为「没有相机」报错
    return {
      args: ['-camera-back', 'emulated', '-camera-front', 'emulated'],
      note: '使用模拟相机（不是真实画面）',
    };
  }

  // mode === 'webcam'：直通主机摄像头
  const has = Array.isArray(cameras) && cameras.some((c) => c.label === which);
  // 调试用：显式记录判断依据（出问题时可从日志看出是「没枚举到」还是「名字对不上」）
  if (!has) {
    const labels = (cameras || []).map((c) => c.label).join(',') || '(空)';
    // eslint-disable-next-line no-console
    if (process.env.ZHULIGHTAPK_DEBUG_HW === '1') {
      console.log(`[hw] camera want=${which} have=${labels}`);
    }
  }
  if (!has) {
    return {
      args: ['-camera-back', 'emulated', '-camera-front', 'emulated'],
      note: cameras && cameras.length
        ? `指定摄像头 ${which} 不存在，已回退到模拟相机`
        : '主机没有可用摄像头，已回退到模拟相机',
    };
  }
  const args = [];
  if (facing === 'back' || facing === 'both') args.push('-camera-back', which);
  if (facing === 'front' || facing === 'both') args.push('-camera-front', which);
  // 只选了一面时，另一面用模拟相机，避免应用调用另一面时直接崩
  if (facing === 'back') args.push('-camera-front', 'emulated');
  if (facing === 'front') args.push('-camera-back', 'emulated');
  return { args, note: `直通主机摄像头 ${which}（${facing === 'both' ? '前后都用' : facing === 'back' ? '后置' : '前置'}）` };
}

// ---------------- 蓝牙 ----------------

/**
 * 蓝牙状态。
 *
 * ⚠️ 必须诚实：Android Emulator **不支持**把主机蓝牙直通给 guest。
 * emulator 37.x 没有蓝牙开关，guest 里的 BluetoothAdapter 由 netsim 提供，
 * 只能仿真「配对另一台模拟器」。所以这里只做两件事：
 *   1. 报告主机蓝牙是否可用（让用户知道硬件本身有没有）
 *   2. 解释为什么 guest 里连不上真实设备
 *
 * 不提供「开启蓝牙直通」的开关 —— 那会是个永远不生效的假开关。
 */
function bluetoothStatus() {
  const result = {
    hostAvailable: false,
    hostName: '',
    emulatorSupport: false,
    note: '',
  };

  // 主机侧：用 PowerShell 查一次蓝牙适配器（失败不影响主流程）
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      result.note = '仅 Windows 支持蓝牙状态检测';
      return resolve(result);
    }
    const ps = 'Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | '
      + 'Where-Object { $_.Status -eq "OK" } | Select-Object -First 1 -ExpandProperty FriendlyName';
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        const name = String(stdout || '').trim();
        if (!err && name) {
          result.hostAvailable = true;
          result.hostName = name;
        }
        // 文案要讲清「为什么」而不只是「不支持」，
        // 否则用户会以为是没配好，反复折腾设置（实测反馈就是这样）。
        result.note = result.hostAvailable
          ? `主机蓝牙可用（${name}）。但 Android 模拟器连不上真实蓝牙设备，原因是`
            + '模拟器用的是 RootCanal 软件蓝牙控制器（纯内存仿真），'
            + '而 Windows 不向第三方程序暴露 HCI 层 —— 没有这条通路，'
            + '改任何设置都不会生效。Android 里显示「蓝牙已打开」是真的，'
            + '但它的射频不指向任何真实设备。'
          : '主机没有检测到蓝牙适配器。即使有，Android 模拟器也连不上真实蓝牙设备：'
            + '它用的是 RootCanal 软件控制器，Windows 不提供 HCI 直通。'
          + ' 详细技术分析见程序文档 BLUETOOTH-LIMITATION.md。';
        resolve(result);
      });
  });
}

// ---------------- 屏幕方向 ----------------

/**
 * 屏幕方向 → 面板尺寸。
 *
 * Android 模拟器的画面形状由 `-skin WxH` 决定，没有运行时旋转命令
 * （`adb emu rotate` 只转画面不改面板，会横躺）。
 * 所以换方向必须重启运行时 —— 这个代价要如实告诉用户。
 *
 * @param {string} mode landscape | portrait | auto
 * @param {number} [baseW] 竖屏基准宽度
 * @param {number} [baseH] 竖屏基准高度
 */
function orientationPlan(mode, baseW = 720, baseH = 1280) {
  const m = String(mode || 'portrait');
  if (m === 'landscape') {
    return {
      landscape: true,
      lcd: { w: Math.max(baseW, baseH), h: Math.min(baseW, baseH) },
      args: [`-skin ${Math.max(baseW, baseH)}x${Math.min(baseW, baseH)}`],
      note: '横屏 1280×720',
      requiresRestart: true,
    };
  }
  if (m === 'auto') {
    return {
      landscape: null,     // 由调用方按应用方向决定
      lcd: null,
      args: [],
      note: '跟随应用（每个应用首次启动可能需要重启一次运行时）',
      requiresRestart: true,
    };
  }
  return {
    landscape: false,
    lcd: { w: Math.min(baseW, baseH), h: Math.max(baseW, baseH) },
    args: [`-skin ${Math.min(baseW, baseH)}x${Math.max(baseW, baseH)}`],
    note: '竖屏 720×1280',
    requiresRestart: true,
  };
}

/** 汇总当前硬件能力，给状态页显示 */
async function probe(emulatorExe) {
  const s = store.getSettings();
  const cam = await listCameras(emulatorExe).catch(() => ({ ok: false, cameras: [] }));
  const e = (s.engine || {});
  return {
    camera: {
      available: cam.ok && cam.cameras.length > 0,
      list: cam.cameras || [],
      mode: e.camera || 'none',
      facing: e.cameraFacing || 'back',
      device: e.cameraDevice || 'webcam0',
      supported: true,   // 摄像头是真支持的
    },
    orientation: {
      mode: (s.display || {}).orientationMode || 'portrait',
      current: (s.display || {}).landscape ? 'landscape' : 'portrait',
    },
  };
}

module.exports = {
  listCameras, cameraArgs,
  bluetoothStatus,
  orientationPlan,
  probe,
};