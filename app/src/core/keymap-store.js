'use strict';
/**
 * 按键映射管理（给状态页的编辑器用的后端）。
 *
 * 设计要点：
 *  1. **以截图做底图**。用户要在「真实的 Android 画面」上点位置，而不是
 *     对着一个空白方块猜坐标。截图来自 `adb exec-out screencap -p`。
 *  2. **坐标存归一化值**（0~1），不存像素。面板方向/分辨率变了映射仍然有效。
 *  3. **按包名存表**。同一个键在不同应用里可以做不同事。
 *  4. 后端只管数据增删改查，不做任何输入注入 —— 注入由 keymap-engine 负责。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');

/** 允许的动作类型（与 keymap.js 的 toCommand 对应） */
const ACTIONS = ['tap', 'swipe', 'keyevent'];

/** 常用按键预置，给编辑器做下拉用 */
const KEY_CHOICES = [
  { key: 'w', label: 'W' }, { key: 'a', label: 'A' },
  { key: 's', label: 'S' }, { key: 'd', label: 'D' },
  { key: 'j', label: 'J' }, { key: 'k', label: 'K' },
  { key: 'l', label: 'L' }, { key: 'i', label: 'I' },
  { key: ' ', label: '空格' }, { key: 'Enter', label: '回车' },
  { key: 'Shift', label: 'Shift' }, { key: 'q', label: 'Q' },
  { key: 'e', label: 'E' }, { key: 'r', label: 'R' },
  { key: 'f', label: 'F' }, { key: 'g', label: 'G' },
  { key: '1', label: '1' }, { key: '2', label: '2' },
  { key: '3', label: '3' }, { key: '4', label: '4' },
  { key: 'ArrowUp', label: '↑' }, { key: 'ArrowDown', label: '↓' },
  { key: 'ArrowLeft', label: '←' }, { key: 'ArrowRight', label: '→' },
];

/** 常用 keyevent 码，给「映射成系统键」用 */
const KEYEVENTS = [
  { code: 4, label: '返回' },
  { code: 3, label: '主页' },
  { code: 187, label: '最近任务' },
  { code: 19, label: '音量+' },
  { code: 20, label: '音量-' },
  { code: 24, label: '音量+' },
  { code: 25, label: '音量-' },
];

/** 读全部映射表 */
function allMaps() {
  const s = store.getSettings();
  return { ...((s.engine || {}).keymaps || {}) };
}

/** 写全部映射表（整体替换，避免 deepMerge 删不掉键的老问题） */
function writeMaps(maps) {
  const file = path.join(store.DATA_DIR, 'settings.json');
  let all = {};
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    all = JSON.parse(text) || {};
  } catch (_) {
    all = store.getSettings();
  }
  all.engine = { ...(all.engine || {}), keymaps: maps };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** 列表：每个应用有几条映射 */
function list() {
  const maps = allMaps();
  const apps = store.getApps() || [];
  const labelOf = (pkg) => {
    const a = apps.find((x) => x.package === pkg);
    return (a && a.label) || pkg;
  };
  return Object.entries(maps)
    .filter(([, v]) => Array.isArray(v) && v.length)
    .map(([pkg, v]) => ({
      package: pkg,
      label: labelOf(pkg),
      count: v.length,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** 取某个应用的映射表 */
function get(pkg) {
  if (!pkg) return [];
  const maps = allMaps();
  return Array.isArray(maps[pkg]) ? maps[pkg] : [];
}

/** 整体替换某个应用的映射表 */
function set(pkg, mappings) {
  if (!pkg) return { ok: false, error: '缺少包名' };
  const maps = allMaps();
  const clean = sanitize(mappings);
  if (!clean.length) delete maps[pkg];
  else maps[pkg] = clean;
  writeMaps(maps);
  return { ok: true, package: pkg, count: clean.length };
}

/** 删除某个应用的整张表 */
function remove(pkg) {
  const maps = allMaps();
  const had = pkg in maps;
  delete maps[pkg];
  writeMaps(maps);
  return { ok: had, package: pkg };
}

/**
 * 清洗一条映射，防止脏数据进设置。
 * 坐标一律归一化到 0~1，动作只允许白名单里的。
 */
function sanitize(mappings) {
  if (!Array.isArray(mappings)) return [];
  const out = [];
  const seen = new Set();
  for (const m of mappings) {
    if (!m || typeof m !== 'object') continue;
    // 注意：不能对空格键 trim() —— ' '.trim() === ''，会把「空格映射」丢掉。
    // 空格是最常用的键之一（跳跃/确认），这里只去掉首尾的不可见控制字符。
    const rawKey = String(m.key == null ? '' : m.key).replace(/^[\r\n\t]+|[\r\n\t]+$/g, '');
    const key = rawKey === '' ? '' : rawKey;
    if (!key && rawKey !== ' ') continue;
    if (!key) continue;
    const action = ACTIONS.includes(m.action) ? m.action : 'tap';

    const clamp01 = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return null;
      return Math.max(0, Math.min(1, n));
    };

    if (action === 'tap') {
      const x = clamp01(m.x);
      const y = clamp01(m.y);
      if (x === null || y === null) continue;
      out.push({ key, action: 'tap', x, y });
    } else if (action === 'swipe') {
      const x1 = clamp01(m.x1);
      const y1 = clamp01(m.y1);
      const x2 = clamp01(m.x2);
      const y2 = clamp01(m.y2);
      if ([x1, y1, x2, y2].some((v) => v === null)) continue;
      const dur = Math.max(30, Math.min(2000, Number(m.duration) || 100));
      out.push({ key, action: 'swipe', x1, y1, x2, y2, duration: dur });
    } else {
      const code = Number(m.code);
      if (!Number.isInteger(code) || code < 1 || code > 300) continue;
      out.push({ key, action: 'keyevent', code });
    }
    seen.add(key);
  }
  // 同一个键只保留第一条，避免行为不确定
  return out.filter((m, i) => out.findIndex((x) => x.key === m.key) === i);
}

/** 取一张当前的 Android 截图（base64 PNG），给编辑器做底图 */
async function screenshot(client) {
  if (!client) return { ok: false, error: '引擎未就绪' };
  try {
    const buf = await client.screenshot();
    if (!buf || !buf.length) return { ok: false, error: '截图返回空' };
    const size = await client.displaySize().catch(() => null);
    return {
      ok: true,
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
      width: size ? size.w : 720,
      height: size ? size.h : 1280,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** 已装第三方应用（给编辑器选目标） */
async function listInstalled(client) {
  if (!client) return [];
  try {
    const pkgs = await client.listPackages();
    const apps = store.getApps() || [];
    return pkgs.map((pkg) => {
      const a = apps.find((x) => x.package === pkg);
      return { package: pkg, label: (a && a.label) || pkg };
    }).sort((a, b) => a.label.localeCompare(b.label));
  } catch (_) {
    return [];
  }
}

module.exports = {
  ACTIONS, KEY_CHOICES, KEYEVENTS,
  list, get, set, remove, sanitize,
  screenshot, listInstalled, allMaps,
};