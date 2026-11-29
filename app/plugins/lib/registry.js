'use strict';
/**
 * 插件注册表：加载 / 校验 / 匹配 / 叠加。
 *
 * 设计要点：
 *  1. 单条插件出错只跳过它，不影响其它插件，也不影响程序启动；
 *  2. 所有 effect 在合并前已经过白名单校验，运行时拿到的一定是安全值；
 *  3. 每次解析结果都留下「为什么命中」的可读理由，供状态页与 applied.json 使用；
 *  4. 本模块不依赖 Electron，可被主进程、CLI 校验器、单元测试共用。
 */

const fs = require('fs');
const path = require('path');
const { validate } = require('./jsonschema-lite');
const SCHEMA = require('../schema/zhl-plugin-1.schema.json');

// 插件被拒绝的原因码（与 docs/PLUGIN-SPEC.md 第 4 节一致）
const REJECT = {
  SCHEMA: 'E3001',
  FLAG: 'E3002',
  INI: 'E3003',
  ENV: 'E3004',
  GUEST: 'E3005',
  RANGE: 'E3006',
  BROAD: 'E3007',
  EVIDENCE: 'E3008',
};

// effect 里这些字段的合法值由 schema 的 enum 兜底，这里只留运行时要用的映射
const GPU_ARG = {
  host: 'host',
  software: 'software',
  swangle: 'swangle_indirect',
  swiftshader_indirect: 'swiftshader_indirect',
  angle_d3d11: 'angle_indirect',
};

function parseVer(v) {
  return String(v || '').split(/[.\-+]/).map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
}

function cmpVer(a, b) {
  const x = parseVer(a);
  const y = parseVer(b);
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function inRange(value, range) {
  const n = Number(value);
  if (!Number.isFinite(n)) return false;
  if (typeof range === 'number') return n === range;
  if (!range || typeof range !== 'object') return true;
  if (range.min !== undefined && n < range.min) return false;
  if (range.max !== undefined && n > range.max) return false;
  return true;
}

function safeRegex(pattern) {
  try {
    return new RegExp(String(pattern), 'i');
  } catch (_) {
    return null;
  }
}

// ---------------- 校验 ----------------

/**
 * 在 schema 之外再做一层语义校验（schema 表达不了的规则）。
 * @returns {Array<{code:string, field:string, message:string}>}
 */
function semanticCheck(p) {
  const out = [];
  const eff = p.effect || {};

  // 证据必填
  if (!p.evidence || !p.evidence.symptom) {
    out.push({ code: REJECT.EVIDENCE, field: 'evidence.symptom', message: '必须说明症状，否则无从判断补丁是否对症' });
  }

  // 宽泛匹配限制：命中所有机器且优先级过高 → 会连累所有用户
  const keys = Object.keys(p.match || {}).filter((k) => k !== 'any');
  const onlyAny = keys.length === 0;
  if (onlyAny && (p.priority || 0) > 0) {
    out.push({
      code: REJECT.BROAD,
      field: 'match',
      message: '无差别命中所有机器的插件，priority 必须是 0 或负数（否则会覆盖掉针对性的补丁）',
    });
  }

  // kind 与 effect 的对应关系
  if (p.kind === 'patch' && !('gpuMode' in eff) && !('accel' in eff) && !('forceTcg' in eff)
      && !('memoryMB' in eff) && !('cores' in eff) && !('emulatorArgs' in eff)
      && !('configIni' in eff) && !('env' in eff) && !('keepSnapshot' in eff)
      && !('dataPartitionGB' in eff) && !('bootTimeoutMs' in eff) && !('guestBootCommands' in eff)) {
    out.push({ code: REJECT.RANGE, field: 'effect', message: 'kind=patch 但 effect 里没有任何可生效的字段' });
  }
  if (p.kind === 'check' && !eff.check) {
    out.push({ code: REJECT.RANGE, field: 'effect.check', message: 'kind=check 必须提供 effect.check' });
  }
  if (p.kind === 'remedy' && !eff.remedy) {
    out.push({ code: REJECT.RANGE, field: 'effect.remedy', message: 'kind=remedy 必须提供 effect.remedy' });
  }
  if (p.kind === 'keymap' && !eff.keymap) {
    out.push({ code: REJECT.RANGE, field: 'effect.keymap', message: 'kind=keymap 必须提供 effect.keymap' });
  }
  // keymap 的逐条动作校验：不同 action 要求的坐标字段不同，
  // schema 里没法表达「action=tap 时必须有 x/y」，只能在这里补。
  if (p.kind === 'keymap' && eff.keymap) {
    const ms = eff.keymap.mappings;
    if (!Array.isArray(ms) || !ms.length) {
      out.push({ code: REJECT.RANGE, field: 'effect.keymap.mappings', message: '至少要有 1 条映射' });
    } else {
      const seen = new Set();
      ms.forEach((m, i) => {
        const at = 'effect.keymap.mappings[' + i + ']';
        const need = m.action === 'tap' ? ['x', 'y']
          : m.action === 'swipe' ? ['x1', 'y1', 'x2', 'y2']
            : m.action === 'keyevent' ? ['code'] : [];
        for (const f of need) {
          if (m[f] === undefined) {
            out.push({ code: REJECT.RANGE, field: at + '.' + f,
              message: 'action=' + m.action + ' 需要 ' + f });
          }
        }
        if (m.key && seen.has(m.key)) {
          out.push({ code: REJECT.RANGE, field: at + '.key',
            message: '按键 "' + m.key + '" 重复，同一个键只能绑定一个动作' });
        }
        if (m.key) seen.add(m.key);
      });
    }
  }

  // 互斥组合：gpuMode 与 forceTcg 同时给会互相打架以外的歧义，这里只提示一个真实冲突
  if (eff.gpuMode === 'host' && eff.forceTcg === true) {
    out.push({
      code: REJECT.RANGE,
      field: 'effect',
      message: 'gpuMode=host 与 forceTcg=true 冲突：软件模拟下不存在 host 渲染',
    });
  }

  // guest 命令的 value 与 action 配套检查
  for (const [i, g] of (eff.guestBootCommands || []).entries()) {
    const needValue = ['set-language', 'set-density', 'set-font-scale', 'install-ime'];
    const forbidValue = ['enable-animations', 'disable-animations', 'keep-awake'];
    if (needValue.includes(g.action) && (g.value === undefined || g.value === '')) {
      out.push({ code: REJECT.GUEST, field: `effect.guestBootCommands[${i}].value`, message: `${g.action} 需要 value` });
    }
    if (forbidValue.includes(g.action) && g.value) {
      out.push({ code: REJECT.GUEST, field: `effect.guestBootCommands[${i}].value`, message: `${g.action} 不接受 value` });
    }
    if (g.action === 'set-density' && !inRange(Number(g.value), { min: 120, max: 480 })) {
      out.push({ code: REJECT.GUEST, field: `effect.guestBootCommands[${i}].value`, message: 'density 必须在 120~480' });
    }
    if (g.action === 'set-font-scale' && !inRange(Number(g.value), { min: 0.85, max: 1.3 })) {
      out.push({ code: REJECT.GUEST, field: `effect.guestBootCommands[${i}].value`, message: 'font scale 必须在 0.85~1.3' });
    }
  }

  // 版本门槛
  if (p.limits && p.limits.minAppVersion && p.limits.maxAppVersion
      && cmpVer(p.limits.minAppVersion, p.limits.maxAppVersion) > 0) {
    out.push({ code: REJECT.RANGE, field: 'limits', message: 'minAppVersion 大于 maxAppVersion' });
  }

  return out;
}

/**
 * 把 schema 的通用报错映射成规范里承诺的细分原因码。
 * 这样 AI 拿到的是「哪里违反了什么规则」，而不是笼统的「结构错误」。
 */
function classify(field, message) {
  const f = String(field || '');
  const m = String(message || '');
  if (/^effect\.emulatorArgs/.test(f)) return REJECT.FLAG;
  if (/^effect\.configIni/.test(f)) return REJECT.INI;
  if (/^effect\.env/.test(f)) return REJECT.ENV;
  if (/^effect\.guestBootCommands/.test(f)) return REJECT.GUEST;
  if (/^evidence/.test(f)) return REJECT.EVIDENCE;
  if (/^match/.test(f)) return /宽泛|priority/.test(m) ? REJECT.BROAD : REJECT.SCHEMA;
  if (/^effect\.(memoryMB|cores|dataPartitionGB|bootTimeoutMs)/.test(f)) return REJECT.RANGE;
  if (/不能大于|不能小于|必须大于|至少|最多/.test(m)
      && /^effect\./.test(f)) return REJECT.RANGE;
  return REJECT.SCHEMA;
}

/**
 * 完整校验一个插件对象。
 * @param {any} plugin
 * @param {{appVersion?:string}} ctx
 * @returns {{ok:boolean, errors:Array}}
 */
function check(plugin, ctx = {}) {
  const errors = validate(SCHEMA, plugin, SCHEMA, '').map((e) => ({
    code: classify(e.path, e.message),
    field: e.path || '(root)',
    message: e.message,
  }));
  if (errors.length) return { ok: false, errors };

  errors.push(...semanticCheck(plugin));

  // 版本门槛
  const lim = plugin.limits || {};
  if (ctx.appVersion && lim.minAppVersion && cmpVer(ctx.appVersion, lim.minAppVersion) < 0) {
    errors.push({
      code: REJECT.SCHEMA,
      field: 'limits.minAppVersion',
      message: `需要程序版本 >= ${lim.minAppVersion}，当前 ${ctx.appVersion}`,
    });
  }
  if (ctx.appVersion && lim.maxAppVersion && cmpVer(ctx.appVersion, lim.maxAppVersion) > 0) {
    errors.push({
      code: REJECT.SCHEMA,
      field: 'limits.maxAppVersion',
      message: `仅适用于程序版本 <= ${lim.maxAppVersion}，当前 ${ctx.appVersion}`,
    });
  }

  return { ok: errors.length === 0, errors };
}

// ---------------- 匹配 ----------------

/**
 * @param {object} match
 * @param {object} host 由 collectHost() 产出
 * @returns {{ok:boolean, hits:string[]}}
 */
function matchHost(match, host) {
  if (!match || typeof match !== 'object') return { ok: false, hits: [] };
  const hits = [];
  const miss = (why) => ({ ok: false, hits: [], reason: why });

  if (match.platform && !match.platform.includes(host.platform)) return miss(`platform=${host.platform}`);
  if (match.platform) hits.push(`platform=${host.platform}`);

  if (match.arch && !match.arch.includes(host.arch)) return miss(`arch=${host.arch}`);
  if (match.arch) hits.push(`arch=${host.arch}`);

  if (match.gpuVendor && !match.gpuVendor.includes(host.gpuVendor)) return miss(`gpu=${host.gpuVendor}`);
  if (match.gpuVendor) hits.push(`gpu=${host.gpuVendor}`);

  if (match.gpuName) {
    const re = safeRegex(match.gpuName);
    if (!re || !re.test(host.gpuName || '')) return miss(`gpuName !~ /${match.gpuName}/`);
    hits.push(`gpuName≈${match.gpuName}`);
  }

  if (match.cpuVendor && !match.cpuVendor.includes(host.cpuVendor)) return miss(`cpu=${host.cpuVendor}`);
  if (match.cpuVendor) hits.push(`cpu=${host.cpuVendor}`);

  if (match.accel && !match.accel.includes(host.accel)) return miss(`accel=${host.accel}`);
  if (match.accel) hits.push(`accel=${host.accel}`);

  for (const k of ['totalMB', 'cores', 'freeDiskMB', 'osBuild', 'sysimgApi']) {
    if (match[k] === undefined) continue;
    if (!inRange(host[k], match[k])) return miss(`${k}=${host[k]}`);
    hits.push(`${k}=${host[k]}`);
  }

  if (match.emulatorVersion) {
    const v = host.emulatorVersion;
    if (!v) return miss('emulatorVersion 未知');
    const r = match.emulatorVersion;
    if (r.min && cmpVer(v, r.min) < 0) return miss(`emu=${v} < ${r.min}`);
    if (r.max && cmpVer(v, r.max) > 0) return miss(`emu=${v} > ${r.max}`);
    hits.push(`emu=${v}`);
  }

  if (match.driverDate) {
    // 只匹配该日期及更早（老的驱动才有问题）
    const d = String(host.driverDate || '');
    if (!d) return miss('driverDate 未知');
    if (d > match.driverDate) return miss(`driver=${d} > ${match.driverDate}`);
    hits.push(`driver=${d}`);
  }

  if (match.any && hits.length === 0) hits.push('any');
  return { ok: hits.length > 0, hits };
}

/** 条件越多越具体：同 priority 时泛化的先叠，具体的后叠（覆盖它） */
function specificity(match) {
  return Object.keys(match || {}).filter((k) => k !== 'any').length;
}

/**
 * 把命中的插件叠成一份最终 effect。后面的覆盖前面的。
 * @param {Array} plugins 已按 「泛化→具体→priority」排好序
 */
function mergeEffects(plugins) {
  const out = {
    gpuMode: '',
    accel: '',
    forceTcg: null,
    memoryMB: 0,
    cores: 0,
    dataPartitionGB: 0,
    keepSnapshot: null,
    bootTimeoutMs: 0,
    emulatorArgs: {},
    configIni: {},
    env: {},
    guestBootCommands: [],
    notes: [],
    sources: [],
    // kind=keymap 的插件不参与启动参数叠加，单独收集给 keymap-store 用
    keymaps: [],
  };

  for (const p of plugins) {
    const e = p.effect || {};
    if (e.gpuMode) out.gpuMode = e.gpuMode;
    if (e.accel) out.accel = e.accel;
    if (e.forceTcg !== undefined) out.forceTcg = e.forceTcg;
    if (e.memoryMB) out.memoryMB = e.memoryMB;
    if (e.cores) out.cores = e.cores;
    if (e.dataPartitionGB) out.dataPartitionGB = e.dataPartitionGB;
    if (e.keepSnapshot !== undefined) out.keepSnapshot = e.keepSnapshot;
    if (e.bootTimeoutMs) out.bootTimeoutMs = e.bootTimeoutMs;
    Object.assign(out.emulatorArgs, e.emulatorArgs || {});
    Object.assign(out.configIni, e.configIni || {});
    Object.assign(out.env, e.env || {});
    if (e.guestBootCommands) out.guestBootCommands.push(...e.guestBootCommands);
    if (e.keymap) out.keymaps.push({ id: p.id, name: p.name, ...e.keymap });
    for (const n of e.notes || []) out.notes.push(`${p.name}：${n}`);
    out.sources.push({ id: p.id, name: p.name, priority: p.priority || 0 });
  }
  return out;
}

// ---------------- 加载 ----------------

/**
 * 插件目录约定：**只有软件本体目录下一个位置**。
 *
 *   <程序目录>/plugins/            ← 内置 + 用户/AI 生成，同一个地方
 *   <程序目录>/plugins/disabled/   ← 停用的插件挪到这里（不加载，但保留文件）
 *
 * 为什么不做 %APPDATA% 双目录：本项目的定位是便携包，用户会把整个文件夹
 * 拷到 U 盘 / 另一台机器。插件跟程序走才是符合直觉的——换个地方解压，
 * 连带适配好的补丁一起过去。
 *
 * 唯一的例外：程序目录不可写（装到了 Program Files 且没提权）时，
 * 退回 %APPDATA%\zhulightapk\plugins 并置 __readonlyFallback，
 * 状态页据此提示用户「插件目录已回退」。
 */
function defaultDirs(appRoot) {
  const local = path.join(appRoot, 'plugins');
  const dirs = [local];
  if (!dirWritable(local)) {
    const fallback = path.join(
      process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'),
      'zhulightapk', 'plugins',
    );
    dirs.push(fallback);
  }
  return dirs;
}

function dirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.writetest');
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

function readJsonFile(file) {
  let text = fs.readFileSync(file, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return JSON.parse(text);
}

/**
 * 收集插件文件。
 *
 * 排除两个管理用目录：
 *   pristine/  —— 内置插件的原始备份，只在「恢复内置」时用，不参与加载
 *   bin/ lib/  —— 工具与运行时，不是插件
 *
 * 不排除 pristine 会导致每个内置插件被加载两次（备份一份 + 正式一份），
 * 状态页上出现重复条目，applied 数量翻倍 —— 实测踩过。
 */
function listPluginFiles(dir) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const SKIP_TOP = new Set(['pristine', 'bin', 'lib', 'node_modules']);
  const walk = (d, depth) => {
    if (depth > 3) return;
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && SKIP_TOP.has(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && /\.json$/i.test(e.name)) {
        out.push(full);
      }
    }
  };
  walk(dir, 0);
  return out;
}

/**
 * 从若干目录加载插件。同名 id 后者覆盖前者。
 * @param {string[]} dirs 优先级从低到高
 * @param {{appVersion?:string, state?:object}} ctx state: {id: true/false} 用户显式开关
 * @returns {{plugins:Array, rejected:Array}}
 */
function load(dirs, ctx = {}) {
  const byId = new Map();
  const rejected = [];
  const state = ctx.state || {};

  for (const dir of dirs) {
    for (const file of listPluginFiles(dir)) {
      let raw;
      try {
        raw = readJsonFile(file);
      } catch (e) {
        rejected.push({ file, id: '', code: REJECT.SCHEMA, message: `JSON 解析失败：${e.message}` });
        continue;
      }
      // 目录里可能混进 package.json 之类，明确只认 format 标记
      if (!raw || raw.format !== 'zhl-plugin/1') continue;

      const r = check(raw, ctx);
      if (!r.ok) {
        rejected.push({
          file,
          id: String(raw.id || ''),
          code: r.errors[0].code,
          message: r.errors.map((e) => `${e.field}: ${e.message}`).join('；'),
          errors: r.errors,
        });
        continue;
      }

      const forced = typeof state[raw.id] === 'boolean' ? state[raw.id] : null;
      const enabled = forced === null ? raw.enabled !== false : forced;
      byId.set(raw.id, { ...raw, __file: file, __enabled: enabled, __forced: forced });
    }
  }

  return { plugins: [...byId.values()], rejected };
}

/**
 * 解析出这台机器最终要用的效果。
 * @param {object} o { plugins, host, includeDisabled? }
 * @returns {{applied:Array, skipped:Array, effect:object}}
 */
function resolve({ plugins = [], host = {} } = {}) {
  const applied = [];
  const skipped = [];

  for (const p of plugins) {
    if (!p.__enabled) {
      skipped.push({ id: p.id, why: 'disabled' });
      continue;
    }
    const m = matchHost(p.match, host);
    if (!m.ok) {
      skipped.push({ id: p.id, why: m.reason || 'no-match' });
      continue;
    }
    applied.push({ plugin: p, why: m.hits.join(', ') });
  }

  applied.sort((a, b) => {
    const sa = specificity(a.plugin.match);
    const sb = specificity(b.plugin.match);
    if (sa !== sb) return sa - sb;
    return (a.plugin.priority || 0) - (b.plugin.priority || 0);
  });

  const effect = mergeEffects(applied.map((a) => a.plugin));
  return {
    applied: applied.map((a) => ({ id: a.plugin.id, name: a.plugin.name, why: a.why, priority: a.plugin.priority || 0 })),
    skipped,
    effect,
  };
}

/** 把 effect 翻译成模拟器启动参数（只产出白名单内的 flag） */
function toEmulatorArgs(effect) {
  const args = [];
  const push = (flag, value) => {
    if (value === undefined || value === null || value === '') args.push(flag);
    else args.push(flag, String(value));
  };
  if (effect.gpuMode && GPU_ARG[effect.gpuMode]) push('-gpu', GPU_ARG[effect.gpuMode]);
  if (effect.forceTcg === true || effect.accel === 'off') push('-accel', 'off');
  if (effect.memoryMB) push('-memory', effect.memoryMB);
  if (effect.cores) push('-cores', effect.cores);
  if (effect.keepSnapshot === false) push('-no-snapshot');
  for (const [flag, value] of Object.entries(effect.emulatorArgs || {})) {
    if (value === true) push(flag);
    else if (value === false || value === '') continue;
    else push(flag, value);
  }
  return args;
}

/** 生成本次启动的 applied 记录（写进 %APPDATA%\zhulightapk\logs\applied.json） */
function appliedRecord({ host, resolved, result }) {
  return {
    at: new Date().toISOString(),
    app: 'zhulightApk',
    host,
    applied: resolved.applied,
    skipped: resolved.skipped,
    effect: resolved.effect,
    result: result || 'unknown',
  };
}

module.exports = {
  REJECT,
  check,
  load,
  resolve,
  matchHost,
  mergeEffects,
  toEmulatorArgs,
  appliedRecord,
  defaultDirs,
  dirWritable,
  cmpVer,
  inRange,
};
