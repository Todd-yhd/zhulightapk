'use strict';
/**
 * 插件效果适配层。
 *
 * 把 plugins/ 下的声明式插件解析成**与旧 drivers.js 完全相同的 effect 形状**，
 * 这样 emulator.js 只需要换一个数据来源，其余逻辑（buildArgs / config.ini 覆盖 /
 * env 注入 / 日志）一行都不用改。
 *
 * 形状对照：
 *   drivers.js          plugin-effect
 *   effect.gpuMode   ←  effect.gpuMode        （同名同义）
 *   effect.forceTcg  ←  effect.forceTcg / accel=off
 *   effect.ini       ←  effect.configIni      （重命名）
 *   effect.env       ←  effect.env
 *   effect.args[{flag,value}] ← effect.emulatorArgs{flag:value}（转数组）
 *   （无）           ←  memoryMB / cores / keepSnapshot / bootTimeoutMs / guestBootCommands
 *
 * 为什么保留旧形状而不是让 emulator 直接读插件格式：改动面最小、回滚最容易。
 * 以后要彻底去 drivers.js 时，删掉这个适配层即可。
 */

const os = require('os');
const path = require('path');

const store = require('./store');

let registry = null;
function reg() {
  if (!registry) {
    // 插件运行时住在程序目录的 plugins/lib 下
    registry = require(path.join(__dirname, '..', '..', 'plugins', 'lib', 'registry'));
  }
  return registry;
}

/** 空 effect：没有任何插件生效时的基线 */
function emptyEffect() {
  return {
    gpuMode: '',
    forceTcg: null,
    ini: {},
    env: {},
    args: [],
    notes: [],
    // 插件独有的覆盖项（旧 drivers.js 没有）
    memoryMB: 0,
    cores: 0,
    keepSnapshot: null,
    dataPartitionGB: 0,
    bootTimeoutMs: 0,
    guestBootCommands: [],
  };
}

/**
 * 组装本机画像。字段与 PLUGIN-SPEC 的 match 一一对应。
 * @param {object} [o] { accel, emulatorVersion, hw, gpuName, gpuVendor, driverDate }
 */
function buildHost(o = {}) {
  const hw = o.hw || null;
  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0] && cpus[0].model) || '';
  const osBuild = (() => {
    const m = /(\d+)\s*$/.exec(os.release() || '');
    return m ? Number(m[1]) : 0;
  })();

  let freeDiskMB = 0;
  try {
    freeDiskMB = require('./doctor').freeDiskMB(store.DATA_DIR) || 0;
  } catch (_) { /* ignore */ }

  return {
    platform: process.platform,
    arch: process.arch,
    totalMB: Math.round(os.totalmem() / 1048576),
    cores: cpus.length || 1,
    cpuVendor: /amd/i.test(cpuModel) ? 'authenticamd' : 'genuineintel',
    gpuVendor: String(o.gpuVendor || (hw && hw.gpu && hw.gpu.vendor) || 'unknown').toLowerCase(),
    gpuName: String(o.gpuName || (hw && hw.gpu && hw.gpu.name) || ''),
    driverDate: String(o.driverDate || (hw && hw.gpu && hw.gpu.driverDate) || ''),
    osBuild,
    accel: String(o.accel || 'unknown').toLowerCase(),
    emulatorVersion: String(o.emulatorVersion || ''),
    freeDiskMB,
    sysimgApi: Number(o.sysimgApi || 0) || 0,
  };
}

/**
 * 解析本机要用的插件效果。
 *
 * @param {object} o
 * @param {string} o.appRoot
 * @param {object} o.host               buildHost() 的产物
 * @param {string} [o.appVersion]
 * @returns {{effect:object, applied:Array, skipped:Array, rejected:Array, errors:Array, host:object}}
 */
function resolve({ appRoot, host, appVersion }) {
  const R = reg();
  const dirs = R.defaultDirs(appRoot);

  // 用户在状态页/设置里对单条插件的显式开关
  const st = (store.getSettings().plugins || {}).state || {};

  const { plugins, rejected } = R.load(dirs, { appVersion, state: st });
  const r = R.resolve({ plugins, host });

  // ---- 旧的 args 数组形状 ----
  const args = [];
  for (const [flag, value] of Object.entries(r.effect.emulatorArgs || {})) {
    if (value === true) args.push({ flag, value: '' });
    else if (value === false || value === '' || value === null || value === undefined) continue;
    else args.push({ flag, value: String(value) });
  }

  const effect = {
    // kind=keymap 的插件：把映射收集起来，交给 keymap-store 合并
    keymaps: Array.isArray(r.effect.keymaps) ? r.effect.keymaps : [],
    gpuMode: r.effect.gpuMode || '',
    forceTcg: r.effect.forceTcg === null ? null
      : (r.effect.forceTcg === true || r.effect.accel === 'off'),
    ini: r.effect.configIni || {},
    env: r.effect.env || {},
    args,
    notes: r.effect.notes || [],
    memoryMB: r.effect.memoryMB || 0,
    cores: r.effect.cores || 0,
    keepSnapshot: r.effect.keepSnapshot,
    dataPartitionGB: r.effect.dataPartitionGB || 0,
    bootTimeoutMs: r.effect.bootTimeoutMs || 0,
    guestBootCommands: r.effect.guestBootCommands || [],
  };

  // 校验失败的插件转成旧的 errors 形状（供诊断报告显示）
  const errors = rejected.map((x) => ({
    file: x.file || '',
    id: x.id || '',
    code: x.code,
    message: x.message,
  }));

  return {
    effect,
    applied: r.applied,
    skipped: r.skipped,
    rejected,
    errors,
    host,
  };
}

/** 写 applied.json（本次启动用了哪些插件、为什么） */
function writeAppliedRecord({ host, resolved, result }) {
  try {
    const R = reg();
    const file = path.join(store.DATA_DIR, 'logs', 'applied.json');
    require('fs').mkdirSync(path.dirname(file), { recursive: true });
    require('fs').writeFileSync(
      file,
      JSON.stringify(R.appliedRecord({ host, resolved: {
        applied: resolved.applied,
        skipped: resolved.skipped,
        effect: resolved.effect,
      }, result }), null, 2),
      'utf8',
    );
    return file;
  } catch (_) {
    return null;
  }
}

/** 给状态页用的精简插件列表 */
function summarize(resolved) {
  return {
    applied: (resolved.applied || []).map((a) => ({
      id: a.id, name: a.name, why: a.why, priority: a.priority,
    })),
    skipped: (resolved.skipped || []).length,
    rejected: (resolved.rejected || []).map((r) => ({
      id: r.id, file: r.file, code: r.code, message: r.message,
    })),
    notes: (resolved.effect && resolved.effect.notes) || [],
  };
}

module.exports = { emptyEffect, buildHost, resolve, writeAppliedRecord, summarize };