'use strict';
/**
 * 安装态检查项（阶段 1 的全部内容）。
 *
 * 四项检查对应项目目标的四条：权限 / 虚拟化 / 系统镜像 / ARM 转译层。
 * 每项独立，互不阻塞——某一项探测失败只报「不知道」，绝不瞎报有问题。
 *
 * 这个模块刻意做成纯探测 + 纯数据：不弹窗、不改设置、不执行修复。
 * 怎么展示、要不要修，由状态页决定。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');
const preflight = require('./preflight');

const LEVEL = { OK: 'ok', WARN: 'warn', BAD: 'bad', UNKNOWN: 'unknown' };

/**
 * 检查项 1：数据目录可写。
 * 排在第一位，因为后面所有东西（镜像、快照、日志）都要往这里写。
 */
function checkPermission() {
  const dir = store.DATA_DIR;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.wtest-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return {
      key: 'permission',
      level: LEVEL.OK,
      title: '数据目录可写',
      detail: dir,
    };
  } catch (e) {
    return {
      key: 'permission',
      level: LEVEL.BAD,
      title: '数据目录不可写',
      detail: `${dir}：${e.message}`,
      code: 'E1101',
    };
  }
}

/** 检查项 2：磁盘余量。不足 3GB 时安卓起不来（写镜像/快照会失败）。 */
function checkDisk() {
  try {
    const doctor = require('./doctor');
    const freeMB = doctor.freeDiskMB(store.DATA_DIR);
    if (!freeMB) {
      return { key: 'disk', level: LEVEL.UNKNOWN, title: '读不到磁盘剩余空间', detail: '' };
    }
    const gb = (freeMB / 1024).toFixed(1);
    if (freeMB < 3072) {
      return {
        key: 'disk',
        level: LEVEL.BAD,
        title: '磁盘空间不足',
        detail: `只剩 ${gb} GB，Android 镜像与快照至少需要 3 GB`,
        code: 'E1102',
      };
    }
    return { key: 'disk', level: LEVEL.OK, title: `磁盘剩余 ${gb} GB`, detail: '' };
  } catch (e) {
    return { key: 'disk', level: LEVEL.UNKNOWN, title: '磁盘检查失败', detail: e.message };
  }
}

/**
 * 检查项 3：CPU 虚拟化 + Windows 侧加速。
 *
 * 特别注意「开了也很慢」和「真的没有」的区别：
 *   VT 在 BIOS 开着，但 Windows 的 HypervisorPlatform 没勾 → 用户以为开了虚拟化，
 *   实际只能软件模拟。这是最常见的困惑，所以要单独一条文案。
 */
async function checkVirtualization(env) {
  let hw = null;
  try {
    hw = await preflight.collect({ accel: env && env.accel });
  } catch (_) { /* 探测失败不阻塞 */ }

  const v = (hw && hw.virtualization) || {};
  const cpu = (hw && hw.cpu) || {};
  const accelOk = !!(env && env.accel && env.accel.ok) || v.accelOk === true;
  const accelKind = (env && env.accel && env.accel.kind) || v.accelKind || 'none';
  const accelName = accelKind === 'aehd' ? 'AEHD' : 'WHPX';

  if (accelOk) {
    return {
      key: 'virtualization',
      level: LEVEL.OK,
      title: `硬件加速可用（${accelName}）`,
      detail: hw && hw.cpu && hw.cpu.name ? `${hw.cpu.name} · ${hw.cpu.cores || '?'} 核` : '',
    };
  }

  // 没有加速：区分「CPU 不支持」「BIOS 没开」「Windows 功能没开」三种
  if (cpu.vtSupported === false) {
    return {
      key: 'virtualization',
      level: LEVEL.BAD,
      title: '这颗 CPU 不支持硬件虚拟化',
      detail: '只能软件模拟，速度会慢 5~10 倍。轻量应用还能用，大型游戏不建议。',
      code: 'E2202',
    };
  }
  if (cpu.vtFirmware === false) {
    return {
      key: 'virtualization',
      level: LEVEL.BAD,
      title: 'CPU 虚拟化在 BIOS 里没开',
      detail: '重启进 BIOS/UEFI，把 Intel VT-x（Intel）或 SVM Mode（AMD）设为 Enabled，保存后回来重试。',
      code: 'E2203',
    };
  }

  // VT 开着或未知，但 Windows 侧没启用——最常见的情况
  const hp = String(v.hypervisorPlatform || 'unknown');
  const featureOff = hp !== 'enabled';
  return {
    key: 'virtualization',
    level: LEVEL.WARN,
    title: featureOff ? 'Windows 虚拟机监控程序平台未启用' : '暂时拿不到硬件加速',
    detail: featureOff
      ? 'CPU 虚拟化已开，但 Windows 侧功能没开。按 Win+R 输入 optionalfeatures，'
        + '勾选「Windows 虚拟机监控程序平台」与「虚拟机平台」，确定后重启电脑。'
        + '注意别只开「虚拟机平台」——那是 WSL2 用的，模拟器要的是前者。'
      : '可以继续启动，会先用软件模拟保证能跑；速度比硬件加速慢 5~10 倍。',
    code: 'E2201',
    // 这一项是「警告」不是「失败」：没加速也能跑，只是慢
    blocking: false,
  };
}

/** 检查项 4：系统镜像 + ARM 转译层。 */
function checkImages(env) {
  const adb = (env && env.adb) || {};
  const emulator = (env && env.emulator) || {};
  const sysimg = (env && env.sysimg) || {};
  const play = (env && env.playImage) || {};

  // ---- 运行时组件本体 ----
  if (!emulator.ok) {
    return {
      key: 'runtime',
      level: LEVEL.BAD,
      title: 'Android 运行时引擎未安装',
      detail: '需要下载 Android Emulator（约 440MB）。首次准备会自动完成。',
      code: 'E2402',
    };
  }
  if (!adb.ok) {
    return {
      key: 'runtime',
      level: LEVEL.BAD,
      title: 'adb 组件未安装',
      detail: '需要下载 platform-tools（约 8MB）。首次准备会自动完成。',
      code: 'E2402',
    };
  }

  // ---- 系统镜像 ----
  const sysOk = sysimg.ok || play.ok;
  if (!sysOk) {
    return {
      key: 'image',
      level: LEVEL.BAD,
      title: 'Android 系统镜像未安装',
      detail: (sysimg.note || '') || '需要下载 Android 14 系统镜像（约 1.1GB，只需一次）。',
      code: 'E2301',
    };
  }

  // ---- ARM 转译层：Play 镜像自带 native bridge ----
  // 只有 Play 镜像（Android 14 API34）才内置 ndk_translation。
  // AOSP 镜像没有，ARM-only 的 APK 装不上。
  const hasArmBridge = !!play.ok;
  const imageLabel = sysimg.ok
    ? `Android ${sysimg.api || '?'}`
    : `Android ${(env.playImage && env.playImage.api) || '?'}`;

  if (!hasArmBridge) {
    return {
      key: 'armbridge',
      level: LEVEL.WARN,
      title: '当前镜像不含 ARM 转译层',
      detail: `镜像是 ${imageLabel}（AOSP），只含 x86 原生库的应用能跑，`
        + '但仅含 ARM 原生库的应用装不上。需要切换到 Android 14 Play 镜像。',
      code: 'E2302',
      blocking: false,
    };
  }

  const sizeGB = sysimg.size ? (sysimg.size / 1073741824).toFixed(2) : '';
  return {
    key: 'armbridge',
    level: LEVEL.OK,
    title: `镜像就绪（${imageLabel}${sizeGB ? ` · ${sizeGB} GB` : ''}）`,
    detail: '内置 ARM 转译层，ARM-only 应用也可以安装运行。',
    compressed: !!(env && env.needsExtract),
  };
}

/**
 * 跑完四项检查。
 * @param {object} [opts] { env } 已经拿到 checkEnv 结果时传入，避免重复探测
 * @returns {Promise<{items:Array, blocking:Array, ready:boolean}>}
 */
async function run(opts = {}) {
  const items = [];

  items.push(checkPermission());
  // 数据目录不可写时后面全都无意义，直接返回
  if (items[0].level === LEVEL.BAD) {
    return { items, blocking: items.filter((i) => i.level === LEVEL.BAD), ready: false };
  }

  items.push(checkDisk());

  let env = opts.env || null;
  if (!env) {
    try {
      const { Provisioner } = require('./provision');
      const appRoot = path.join(__dirname, '..', '..');
      env = await new Provisioner(appRoot).checkEnv();
    } catch (e) {
      env = null;
    }
  }

  items.push(await checkVirtualization(env));

  if (env) {
    items.push(checkImages(env));
    // 运行时组件缺失也记一条
    if (env.emulator && env.emulator.ok && env.adb && env.adb.ok) {
      items.push(...extraRuntimeItems(env));
    }
  } else {
    items.push({
      key: 'image',
      level: LEVEL.UNKNOWN,
      title: '读不到运行时状态',
      detail: '首次启动会先准备运行时组件，这一步可能需要下载约 1.5GB 数据。',
    });
  }

  const blocking = items.filter((i) => i.level === LEVEL.BAD && i.blocking !== false);
  return { items, blocking, ready: blocking.length === 0, env };
}

/** 运行时已有的附加信息（只报，不阻塞） */
function extraRuntimeItems(env) {
  const out = [];
  if (env.needsExtract) {
    out.push({
      key: 'extract',
      level: LEVEL.OK,
      title: '镜像为包内压缩版',
      detail: '首次启动需要展开到用户目录（约 1 分钟，只做一次），不需要联网。',
    });
  }
  const emu = env.emulator || {};
  if (emu.version) {
    out.push({
      key: 'emulator-version',
      level: LEVEL.OK,
      title: `Emulator ${emu.version}`,
      detail: '',
    });
  }
  return out;
}

module.exports = { LEVEL, run, checkPermission, checkDisk, checkVirtualization, checkImages };