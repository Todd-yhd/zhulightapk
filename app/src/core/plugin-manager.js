'use strict';
/**
 * 插件管理（给状态页用的增删改查）。
 *
 * 与 plugins/lib/registry.js 的分工：
 *   registry —— 加载、校验、匹配、叠加（启动路径上的热路径，纯只读）
 *   本模块   —— 安装、启停、删除、列出（用户操作路径，会写文件）
 *
 * 三条纪律：
 *  1. **安装前必须校验**。校验不过的插件直接拒绝并给出原因码，
 *     不让它进 plugins/ 目录 —— 否则下次启动会多一条 E30xx 噪音。
 *  2. **停用是移动不是删除**。停用的插件移到 plugins/disabled/，
 *     用户反悔时能一键恢复；只有「删除」才真删。
 *  3. **id 冲突要覆盖而不是并存**。同名插件两份会让 resolve 行为不确定。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');

let registry = null;
function reg() {
  if (!registry) registry = require(path.join(__dirname, '..', '..', 'plugins', 'lib', 'registry'));
  return registry;
}

/** 插件根目录（与 registry.defaultDirs 保持一致，取第一个可写目录） */
function pluginRoot(appRoot) {
  return reg().defaultDirs(appRoot)[0];
}

function disabledDir(appRoot) {
  return path.join(pluginRoot(appRoot), 'disabled');
}

/** 内置插件的原始备份目录（只读，绝不改动） */
function pristineDir(appRoot) {
  return path.join(pluginRoot(appRoot), 'pristine');
}

/**
 * 内置插件的 id 白名单。
 *
 * 按 id 判断而不是按文件位置判断：之前的实现用 relPath 前缀推断
 * 「是不是内置」，一旦用户在编辑器里把它挪到根目录（停用再启用），
 * 它就不算内置了，于是可以被物理删除 —— 用户清空后再也找不回来。
 *
 * 白名单从两处取并集：
 *   1. pristine/ 里有哪些（随包分发的原始副本）
 *   2. examples/ + keymaps/ 里现有哪些
 */
function builtinIds(appRoot) {
  const ids = new Set();

  const collect = (dir) => {
    if (!fs.existsSync(dir)) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { collect(full); continue; }
      if (!/\.json$/i.test(e.name)) continue;
      const r = readPluginFile(full);
      if (r.plugin && r.plugin.id) ids.add(r.plugin.id);
    }
  };

  collect(pristineDir(appRoot));
  collect(path.join(pluginRoot(appRoot), 'examples'));
  collect(path.join(pluginRoot(appRoot), 'keymaps'));
  return ids;
}

/**
 * 恢复内置插件：把 pristine/ 里的原始副本还原到正式位置。
 *
 * 这是「用户清空后怎么办」的答案 —— 不用重装整个程序。
 * 只恢复缺失的，不覆盖用户已修改的（万一他改过坐标想保留）。
 */
function restoreBuiltin(appRoot) {
  const pris = pristineDir(appRoot);
  if (!fs.existsSync(pris)) {
    return { ok: false, error: '找不到内置插件备份（pristine 目录缺失）', restored: [] };
  }
  const root = pluginRoot(appRoot);
  const restored = [];
  const skipped = [];

  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!/\.json$/i.test(e.name)) continue;
      const rel = path.relative(pris, full).replace(/\\/g, '/');
      const dest = path.join(root, ...rel.split('/'));
      if (fs.existsSync(dest)) { skipped.push(rel); continue; }
      // 同时检查 disabled/ 里有没有同名（已停用就别再放一份）
      const disPath = path.join(disabledDir(appRoot), e.name);
      if (fs.existsSync(disPath)) { skipped.push(rel + '（已在停用区）'); continue; }
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(full, dest);
        restored.push(rel);
      } catch (err) {
        skipped.push(rel + '（' + err.message + '）');
      }
    }
  };
  walk(pris);

  return { ok: true, restored, skipped };
}

function ensureDirs(appRoot) {
  const root = pluginRoot(appRoot);
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(disabledDir(appRoot), { recursive: true });
  return root;
}

/** 读一个插件文件，返回 { ok, plugin, errors } */
function readPluginFile(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const raw = JSON.parse(text);
    if (!raw || raw.format !== 'zhl-plugin/1') {
      return { ok: false, errors: [{ code: 'E3001', message: '不是 zhulightApk 插件（缺 format 字段）' }] };
    }
    const r = reg().check(raw);
    return { ok: r.ok, plugin: raw, errors: r.errors };
  } catch (e) {
    return { ok: false, errors: [{ code: 'E3001', message: `读取失败：${e.message}` }] };
  }
}

/**
 * 列出所有插件（含启用状态、来源文件、是否被用户显式开关过）。
 *
 * 扫描范围必须与 registry.load() 一致（递归，最多 3 层），否则会出现
 * 「启动时说命中了 3 条插件，状态页却显示 0 条」这种对不上的情况。
 * 实测踩过：examples/ 子目录里的插件在启动时生效，但管理界面看不到。
 *
 * 管理用的子目录（disabled / lib / bin / schema）要排除，它们不是插件。
 * @param {string} appRoot
 * @param {object} [host] 传入时顺带算出「本机是否命中」
 */
function list(appRoot, host) {
  const state = (store.getSettings().plugins || {}).state || {};
  const out = [];
  const root = pluginRoot(appRoot);
  const dis = disabledDir(appRoot);
  const SKIP = new Set(['disabled', 'lib', 'bin', 'schema', 'node_modules', 'pristine']);

  const collect = (dir, disabled, depth) => {
    if (depth > 3) return;
    if (!fs.existsSync(dir)) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth === 0 && SKIP.has(e.name)) continue;
        collect(full, disabled, depth + 1);
        continue;
      }
      if (!e.isFile() || !/\.json$/i.test(e.name)) continue;

      const r = readPluginFile(full);
      if (!r.plugin) continue;

      const id = r.plugin.id;
      const forced = typeof state[id] === 'boolean' ? state[id] : null;
      const enabledHere = !disabled && (forced === null ? r.plugin.enabled !== false : forced);
      let matched = null;
      if (host && r.ok) {
        const m = reg().matchHost(r.plugin.match, host);
        matched = { ok: m.ok, why: m.ok ? m.hits.join(', ') : (m.reason || '') };
      }

      // 内置 = 位于 examples/ 或内置子目录（随包分发，删了重装会回来）
      const relFromRoot = path.relative(root, full).replace(/\\/g, '/');
      // 随包分发的目录都算内置：examples（机器适配示例）、keymaps（游戏键位）
      const builtin = /^(examples|keymaps|builtin)\//.test(relFromRoot);

      out.push({
        id,
        builtin,
        raw: r.plugin,        // 原始 JSON，remove() 要读它来清 keymap 残留
        name: r.plugin.name || id,
        version: r.plugin.version || '',
        kind: r.plugin.kind || '',
        priority: r.plugin.priority || 0,
        author: r.plugin.author || '',
        description: r.plugin.description || '',
        evidence: r.plugin.evidence || null,
        file: full,
        fileName: e.name,
        relPath: path.relative(root, full).replace(/\\/g, '/'),
        disabled,
        forced,
        enabled: enabledHere,
        valid: r.ok,
        errors: r.errors || [],
        matched,
      });
    }
  };

  collect(root, false, 0);
  collect(dis, true, 0);
  return out;
}

/** 生成一个安全的文件名 */
function safeName(id) {
  return String(id || 'plugin').replace(/[^\w.-]/g, '_') + '.json';
}

/**
 * 安装一个插件（从渲染层传进来的 JSON 文本或对象）。
 * @returns {{ok:boolean, id?:string, file?:string, errors?:Array, overwrote?:boolean}}
 */
function install(appRoot, payload) {
  let raw;
  try {
    raw = typeof payload === 'string' ? JSON.parse(payload) : payload;
  } catch (e) {
    return { ok: false, errors: [{ code: 'E3001', message: `不是合法 JSON：${e.message}` }] };
  }
  if (!raw || raw.format !== 'zhl-plugin/1') {
    return { ok: false, errors: [{ code: 'E3001', message: '不是 zhulightApk 插件（缺 format 字段）' }] };
  }

  // 安装前校验：不过就不落盘，避免污染插件目录
  const check = reg().check(raw);
  if (!check.ok) return { ok: false, errors: check.errors, id: raw.id };

  ensureDirs(appRoot);
  const dir = pluginRoot(appRoot);
  const file = path.join(dir, safeName(raw.id));
  const overwrote = fs.existsSync(file);

  // 同名 id 在 disabled/ 里也有的话，一并清掉，避免两份并存
  const dup = path.join(disabledDir(appRoot), safeName(raw.id));
  if (fs.existsSync(dup)) { try { fs.rmSync(dup, { force: true }); } catch (_) { /* ignore */ } }

  fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf8');

  // keymap 插件：立即写进 keymaps 表，不等下次启动。
  // 不然用户装完看不到任何变化，会以为「装了没用」。
  let keymapApplied = false;
  try {
    if (raw.kind === 'keymap' && raw.effect && raw.effect.keymap) {
      const km = raw.effect.keymap;
      if (km.package && Array.isArray(km.mappings) && km.mappings.length) {
        const cur = { ...((store.getSettings().engine || {}).keymaps || {}) };
        // 用户手工调过同一应用就不覆盖（现场调整优先）
        if (!cur[km.package] || !cur[km.package].length) {
          cur[km.package] = km.mappings;
          writeKeymaps(cur);
          keymapApplied = true;
        }
      }
    }
  } catch (_) { /* 写不进去不影响插件安装本身 */ }

  return { ok: true, id: raw.id, file, overwrote, keymapApplied };
}

/**
 * 找到某个 id 的实际文件路径（可能在 examples/ 等子目录里）。
 * @returns {{file:string, disabled:boolean, relPath:string}|null}
 */
function locate(appRoot, id) {
  const all = list(appRoot);
  return all.find((p) => p.id === id) || null;
}

/**
 * 启用 / 停用。
 *
 * 停用 = 把文件移到 disabled/（保持可恢复）；启用 = 移回原来的位置。
 * 同时也写 settings 里的 state（覆盖文件里的 enabled 字段）——
 * 这样即使目录只读、文件挪不动，开关意图也能生效。
 */
function setEnabled(appRoot, id, enabled) {
  const root = pluginRoot(appRoot);
  const dis = disabledDir(appRoot);
  ensureDirs(appRoot);

  const found = locate(appRoot, id);
  if (!found) return { ok: false, error: `找不到插件 ${id}` };

  let moved = false;
  let target = found.file;

  if (enabled) {
    // 启用：按停用时记下的原始相对路径还原
    if (found.disabled) {
      const originRel = readOrigins()[id] || found.fileName;
      // 只允许还原到 plugins/ 内的合法相对路径（防路径穿越）
      const safeRel = String(originRel).replace(/\\/g, '/');
      const dest = /^[\w.-]+(\/[\w.-]+)*$/.test(safeRel) && !safeRel.includes('..')
        ? path.join(root, ...safeRel.split('/'))
        : path.join(root, found.fileName);
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(found.file, dest);
        target = dest;
        moved = true;
        writeOrigin(id, null);   // 还原成功就清掉记录
      } catch (e) {
        return { ok: false, error: `移动文件失败：${e.message}` };
      }
    }
  } else if (!found.disabled) {
    // 停用：先记住当前位置，再移到 disabled/
    const rel = path.relative(root, found.file).replace(/\\/g, '/');
    const dest = path.join(dis, found.fileName);
    try {
      fs.renameSync(found.file, dest);
      target = dest;
      moved = true;
      if (rel && !rel.startsWith('..')) writeOrigin(id, rel);
    } catch (e) {
      return { ok: false, error: `移动文件失败：${e.message}` };
    }
  }

  // 记进 settings（无论如何都记，保证开关意图持久化）
  const s = store.getSettings();
  const state = { ...((s.plugins || {}).state || {}) };
  state[id] = !!enabled;
  writeState(state);

  return { ok: true, id, enabled: !!enabled, moved, file: target };
}

/**
 * 写插件开关状态。
 *
 * ⚠️ 不能直接 `store.saveSettings({ plugins: { state } })`：那个走 deepMerge，
 * 空对象 `{}` 会**合并**进已有对象而不是替换，于是删掉的键永远删不掉
 * （实测：remove 之后 settings 里还留着 `{"id": true}`，以后重装同名插件
 * 会继承一个意外的开关状态）。
 *
 * 这里绕过 merge：先读出完整设置，整体替换 plugins.state，再写盘。
 */
function writeState(next) {
  const file = path.join(store.DATA_DIR, 'settings.json');
  let all = {};
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    all = JSON.parse(text) || {};
  } catch (_) {
    all = store.getSettings();   // 读不到就走内存里的合并结果
  }
  all.plugins = { ...(all.plugins || {}), state: next };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return all.plugins.state;
}

/**
 * 记录/读取「停用前的原始相对路径」。
 *
 * 不记的话，启用时只能盲目移回 plugins/ 根目录 ——
 * 内置插件（examples/、keymaps/）会因此变成「用户插件」，
 * 下次删除就能被物理删掉，违背「内置插件不可删」的规则。
 */
function readOrigins() {
  const s = store.getSettings();
  const o = (s.plugins || {}).origin;
  return o && typeof o === 'object' ? { ...o } : {};
}

function writeOrigin(id, relPath) {
  const file = path.join(store.DATA_DIR, 'settings.json');
  let all = {};
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    all = JSON.parse(text) || {};
  } catch (_) {
    all = store.getSettings();
  }
  const origin = { ...((all.plugins || {}).origin || {}) };
  if (relPath) origin[id] = relPath;
  else delete origin[id];
  all.plugins = { ...(all.plugins || {}), origin };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return origin;
}

/**
 * 写 keymaps 表（整体替换，绕过 deepMerge）。
 *
 * 和 writeState 同样的坑：store.saveSettings 走 deepMerge，
 * 空对象 {} 会合并进已有对象而不是替换，于是删掉的键永远删不掉。
 */
function writeKeymaps(maps) {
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
  return maps;
}

/**
 * 真删（文件 + settings 记录 + 它造成的影响）。
 *
 * 「它造成的影响」是关键：keymap 类型插件会把映射写进
 * settings.engine.keymaps，如果只删文件不清映射，用户会看到
 * 「插件已经没了，但按键映射还在生效」——这是实测反馈的「删不掉」。
 *
 * 内置插件（plugins/examples/ 下）不给物理删除：那是随包分发的，
 * 删了下次重装又会回来，反而让人困惑。对它们改为「停用」。
 */
function remove(appRoot, id) {
  const found = locate(appRoot, id);
  let removed = false;

  // 内置插件不可物理删除，改为停用。
  // 用 id 白名单判断（不是 relPath）—— 文件被挪到任何地方都认得出来。
  const isBuiltin = found && (found.builtin || builtinIds(appRoot).has(id));
  if (isBuiltin) {
    const dis = setEnabled(appRoot, id, false);
    return {
      ok: !!(dis && dis.ok),
      id,
      removed: false,
      disabled: true,
      builtin: true,
      message: '这是内置插件，已停用（不能物理删除，否则重装后会回来）',
    };
  }

  // 真删文件
  if (found && fs.existsSync(found.file)) {
    try { fs.rmSync(found.file, { force: true }); removed = true; } catch (_) { /* ignore */ }
  }
  // 顺带清掉根目录与 disabled/ 里可能的同名残留
  for (const p of [
    path.join(pluginRoot(appRoot), safeName(id)),
    path.join(disabledDir(appRoot), safeName(id)),
  ]) {
    if (fs.existsSync(p)) {
      try { fs.rmSync(p, { force: true }); removed = true; } catch (_) { /* ignore */ }
    }
  }

  // settings 记录无条件清掉：即使文件早已不在，这条 state 也该消失。
  const s = store.getSettings();
  const state = { ...((s.plugins || {}).state || {}) };
  let stateCleared = false;
  if (id in state) {
    delete state[id];
    writeState(state);
    stateCleared = true;
  }

  // 清掉这个插件写进 keymaps 的映射。
  // 只删它声明过的那个包，别碰用户手工配的其它应用。
  let keymapCleared = false;
  try {
    if (found && found.raw && found.raw.effect && found.raw.effect.keymap) {
      const pkg = found.raw.effect.keymap.package;
      if (pkg) {
        const maps = { ...((store.getSettings().engine || {}).keymaps || {}) };
        if (pkg in maps) {
          delete maps[pkg];
          const file = path.join(store.DATA_DIR, 'settings.json');
          let all = {};
          try {
            let txt = fs.readFileSync(file, 'utf8');
            if (txt.charCodeAt(0) === 0xfeff) txt = txt.slice(1);
            all = JSON.parse(txt) || {};
          } catch (_) { all = store.getSettings(); }
          all.engine = { ...(all.engine || {}), keymaps: maps };
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = `${file}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(all, null, 2), 'utf8');
          fs.renameSync(tmp, file);
          keymapCleared = true;
        }
      }
    }
  } catch (_) { /* 清不掉不影响文件删除结果 */ }

  return { ok: removed || stateCleared, id, removed, stateCleared, keymapCleared };
}

/** 把插件目录里的文件路径列出来（给「打开目录」用） */
function paths(appRoot) {
  const root = pluginRoot(appRoot);
  const dis = disabledDir(appRoot);
  ensureDirs(appRoot);
  return { root, disabled: dis, writable: reg().dirWritable(root) };
}

module.exports = {
  list, install, setEnabled, remove, paths, readPluginFile,
  pluginRoot, disabledDir, pristineDir, builtinIds, restoreBuiltin,
};