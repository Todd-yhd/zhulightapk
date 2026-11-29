'use strict';
/**
 * 按键映射编辑器（独立窗口）。
 *
 * 交互核心：**在真实的 Android 截图上点位置**。
 *   1. 选目标应用 → 自动截一张当前画面
 *   2. 在图上点一下 → 生成一个映射点（拖拽可微调）
 *   3. 给这个点绑一个键盘键
 *   4. 保存即生效（不重启运行时）
 *
 * 坐标一律存归一化值（0~1），这样面板转屏、改分辨率后映射依然有效。
 */

const api = window.zhl;
const $ = (id) => document.getElementById(id);

// ---------------- 状态 ----------------

let state = {
  pkg: '',                    // 当前编辑的应用
  mappings: [],               // [{key, action, x, y, ...}]
  shot: null,                 // { dataUrl, width, height }
  selected: -1,               // 选中的映射点索引
  drag: null,                 // 拖拽中 {index, startX, startY}
  choices: null,              // { keys, keyevents, actions }
};

// ---------------- 初始化 ----------------

(async () => {
  state.choices = await api.keymap.choices().catch(() => ({ keys: [], keyevents: [], actions: [] }));
  fillKeySelect();
  fillKeyeventSelect();
  await refreshApps();
  bindEvents();
})();

function fillKeySelect() {
  const sel = $('fKey');
  sel.innerHTML = '';
  for (const k of state.choices.keys || []) {
    const o = document.createElement('option');
    o.value = k.key;
    o.textContent = k.label + `  (${k.key === ' ' ? '空格' : k.key})`;
    sel.appendChild(o);
  }
}

function fillKeyeventSelect() {
  const sel = $('fKeyevent');
  sel.innerHTML = '';
  for (const k of state.choices.keyevents || []) {
    const o = document.createElement('option');
    o.value = String(k.code);
    o.textContent = `${k.label}  (${k.code})`;
    sel.appendChild(o);
  }
}

async function refreshApps() {
  const sel = $('selApp');
  sel.innerHTML = '<option value="">— 选择应用 —</option>';

  const installed = await api.keymap.installed().catch(() => ({ apps: [] }));
  const withMap = await api.keymap.list().catch(() => ({ apps: [] }));

  const mapCount = new Map((withMap.apps || []).map((a) => [a.package, a.count]));
  const all = new Map();
  for (const a of installed.apps || []) all.set(a.package, a.label);
  // 已有映射但当前没装（或引擎没起）的也要能选
  for (const a of withMap.apps || []) if (!all.has(a.package)) all.set(a.package, a.label);

  for (const [pkg, label] of all) {
    const o = document.createElement('option');
    o.value = pkg;
    const n = mapCount.get(pkg);
    o.textContent = label === pkg ? pkg : `${label}（${pkg}）${n ? ` · ${n} 个映射` : ''}`;
    sel.appendChild(o);
  }

  $('appHint').textContent = all.size
    ? `已装 ${installed.apps ? installed.apps.length : 0} 个应用`
    : '（引擎未运行或还没装应用）';
}

// ---------------- 应用与截图 ----------------

async function selectApp(pkg) {
  state.pkg = pkg;
  state.selected = -1;
  if (!pkg) {
    $('canvasWrap').hidden = true;
    $('editor').hidden = true;
    return;
  }

  // 读已有映射
  const r = await api.keymap.get(pkg).catch(() => ({ mappings: [] }));
  state.mappings = Array.isArray(r.mappings) ? r.mappings : [];

  $('canvasWrap').hidden = false;
  $('editor').hidden = false;

  // 截图作为底图
  $('shotHint').textContent = '正在截图…';
  const shot = await api.keymap.screenshot().catch(() => null);
  if (shot && shot.ok) {
    state.shot = shot;
    $('shot').src = shot.dataUrl;
    $('shotHint').textContent = `${shot.width} × ${shot.height}`;
  } else {
    state.shot = null;
    $('shot').src = '';
    $('shotHint').textContent = shot && shot.error
      ? `截图失败：${shot.error}（仍可手动添加映射）`
      : '引擎未运行，无法截图（仍可手动添加映射）';
  }

  renderPoints();
  renderList();
}

// ---------------- 画布渲染 ----------------

function renderPoints() {
  const layer = $('pointLayer');
  layer.innerHTML = '';

  state.mappings.forEach((m, i) => {
    if (m.action !== 'tap' && m.action !== 'swipe') return;
    const el = document.createElement('div');
    el.className = 'pt' + (i === state.selected ? ' sel' : '');
    el.style.left = `${m.x * 100}%`;
    el.style.top = `${m.y * 100}%`;

    const label = document.createElement('span');
    label.className = 'pt-key';
    label.textContent = m.key === ' ' ? '空格' : m.key;
    el.appendChild(label);

    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      state.selected = i;
      state.drag = { index: i, moved: false };
      renderPoints();
      renderList();
      syncEditorFromSelected();
    });

    layer.appendChild(el);
  });

  // 点击空白处新增
  $('canvas').addEventListener('mousedown', onCanvasDown);
}

function onCanvasDown(e) {
  if (!state.pkg) return;
  if (e.target !== $('canvas') && e.target !== $('shot')) return;
  const rect = $('canvas').getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;

  // 新点默认绑当前下拉选中的键
  const key = $('fKey').value || 'w';
  // 同键已存在则替换位置，避免重复
  const exist = state.mappings.findIndex((m) => m.key === key && m.action === 'tap');
  if (exist >= 0) {
    state.mappings[exist].x = x;
    state.mappings[exist].y = y;
    state.selected = exist;
  } else {
    state.mappings.push({ key, action: 'tap', x, y });
    state.selected = state.mappings.length - 1;
  }
  renderPoints();
  renderList();
  syncEditorFromSelected();
}

// 拖拽微调
window.addEventListener('mousemove', (e) => {
  if (!state.drag) return;
  const m = state.mappings[state.drag.index];
  if (!m) return;
  const rect = $('canvas').getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  m.x = x; m.y = y;
  state.drag.moved = true;
  const el = $('pointLayer').children[state.drag.index];
  if (el) { el.style.left = `${x * 100}%`; el.style.top = `${y * 100}%`; }
  syncEditorFromSelected();
});

window.addEventListener('mouseup', () => {
  if (state.drag && state.drag.moved) renderPoints();
  state.drag = null;
});

// ---------------- 右侧列表 ----------------

function renderList() {
  const box = $('list');
  box.innerHTML = '';
  if (!state.mappings.length) {
    box.innerHTML = '<li class="empty">还没添加映射。在左边画面上点一下即可添加。</li>';
  }
  state.mappings.forEach((m, i) => {
    const li = document.createElement('li');
    li.className = 'item' + (i === state.selected ? ' sel' : '');

    const kbd = document.createElement('kbd');
    kbd.textContent = m.key === ' ' ? '空格' : m.key;
    li.appendChild(kbd);

    const desc = document.createElement('span');
    desc.className = 'desc';
    if (m.action === 'tap') {
      desc.textContent = `点击 (${(m.x * 100).toFixed(1)}%, ${(m.y * 100).toFixed(1)}%)`;
    } else if (m.action === 'swipe') {
      desc.textContent = `滑动 (${(m.x1 * 100).toFixed(0)}%,${(m.y1 * 100).toFixed(0)}%) → (${(m.x2 * 100).toFixed(0)}%,${(m.y2 * 100).toFixed(0)}%)`;
    } else {
      desc.textContent = `系统键 ${m.code}`;
    }
    li.appendChild(desc);

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = '删除';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      state.mappings.splice(i, 1);
      if (state.selected >= state.mappings.length) state.selected = state.mappings.length - 1;
      renderPoints(); renderList(); syncEditorFromSelected();
    });
    li.appendChild(del);

    li.addEventListener('click', () => {
      state.selected = i;
      renderPoints(); renderList(); syncEditorFromSelected();
    });

    box.appendChild(li);
  });

  $('count').textContent = state.mappings.length ? `${state.mappings.length} 个映射` : '';
}

// ---------------- 编辑选中项 ----------------

function syncEditorFromSelected() {
  const m = state.mappings[state.selected];
  const panel = $('selPanel');
  if (!m) { panel.hidden = true; return; }
  panel.hidden = false;
  $('selDesc').textContent = `编辑：${m.key === ' ' ? '空格' : m.key}`;
  $('fAction').value = m.action;
  $('fKey').value = m.key;
  if (m.action === 'tap') {
    $('fX').value = (m.x * 100).toFixed(1);
    $('fY').value = (m.y * 100).toFixed(1);
  }
  $('tapFields').hidden = m.action !== 'tap';
  $('keyeventFields').hidden = m.action !== 'keyevent';
  if (m.action === 'keyevent') $('fKeyevent').value = String(m.code);
}

function bindEvents() {
  $('selApp').addEventListener('change', (e) => selectApp(e.target.value));

  $('btnShot').addEventListener('click', () => selectApp(state.pkg));

  $('btnAdd').addEventListener('click', () => {
    if (!state.pkg) { $('tip').textContent = '先选一个应用'; return; }
    const key = $('fKey').value || 'w';
    state.mappings.push({ key, action: 'tap', x: 0.5, y: 0.5 });
    state.selected = state.mappings.length - 1;
    renderPoints(); renderList(); syncEditorFromSelected();
  });

  $('fAction').addEventListener('change', () => {
    const m = state.mappings[state.selected];
    if (!m) return;
    const a = $('fAction').value;
    if (a === 'tap') {
      state.mappings[state.selected] = { key: m.key, action: 'tap', x: m.x || 0.5, y: m.y || 0.5 };
    } else if (a === 'keyevent') {
      state.mappings[state.selected] = { key: m.key, action: 'keyevent', code: Number($('fKeyevent').value) || 4 };
    } else {
      state.mappings[state.selected] = {
        key: m.key, action: 'swipe',
        x1: 0.7, y1: 0.5, x2: 0.3, y2: 0.5, duration: 100,
      };
    }
    renderPoints(); renderList(); syncEditorFromSelected();
  });

  $('fKey').addEventListener('change', () => {
    const m = state.mappings[state.selected];
    if (!m) return;
    m.key = $('fKey').value;
    renderPoints(); renderList(); syncEditorFromSelected();
  });

  $('fX').addEventListener('input', () => {
    const m = state.mappings[state.selected];
    if (!m || m.action !== 'tap') return;
    const v = Number($('fX').value);
    if (Number.isFinite(v)) { m.x = Math.max(0, Math.min(1, v / 100)); renderPoints(); }
  });
  $('fY').addEventListener('input', () => {
    const m = state.mappings[state.selected];
    if (!m || m.action !== 'tap') return;
    const v = Number($('fY').value);
    if (Number.isFinite(v)) { m.y = Math.max(0, Math.min(1, v / 100)); renderPoints(); }
  });

  $('fKeyevent').addEventListener('change', () => {
    const m = state.mappings[state.selected];
    if (!m || m.action !== 'keyevent') return;
    m.code = Number($('fKeyevent').value);
    renderList();
  });

  // 预设
  $('btnPreset').addEventListener('click', () => {
    if (!state.pkg) { $('tip').textContent = '先选一个应用'; return; }
    state.mappings = [
      { key: 'w', action: 'tap', x: 0.15, y: 0.75 },
      { key: 'a', action: 'tap', x: 0.08, y: 0.82 },
      { key: 's', action: 'tap', x: 0.15, y: 0.89 },
      { key: 'd', action: 'tap', x: 0.22, y: 0.82 },
      { key: 'j', action: 'tap', x: 0.85, y: 0.75 },
      { key: 'k', action: 'tap', x: 0.92, y: 0.82 },
      { key: ' ', action: 'tap', x: 0.78, y: 0.82 },
    ];
    state.selected = -1;
    renderPoints(); renderList(); syncEditorFromSelected();
    $('tip').textContent = '已套用 FPS 预设，记得按实际画面调整位置';
  });

  // 保存
  $('btnSave').addEventListener('click', async () => {
    if (!state.pkg) { $('tip').textContent = '先选一个应用'; return; }
    const r = await api.keymap.set(state.pkg, state.mappings).catch((e) => ({ ok: false, error: e.message }));
    if (r && r.ok) {
      $('tip').textContent = `已保存 ${r.count} 个映射（立即生效，不用重启）`;
      $('tip').className = 'tip ok';
      await refreshApps();
      $('selApp').value = state.pkg;
    } else {
      $('tip').textContent = '保存失败：' + ((r && r.error) || '未知');
      $('tip').className = 'tip bad';
    }
  });

  $('btnClear').addEventListener('click', async () => {
    if (!state.pkg) return;
    state.mappings = [];
    state.selected = -1;
    renderPoints(); renderList(); syncEditorFromSelected();
    const r = await api.keymap.remove(state.pkg).catch(() => null);
    $('tip').textContent = r && r.ok ? '已清空这个应用的全部映射' : '清空失败';
    $('tip').className = 'tip';
    await refreshApps();
  });

  $('btnClose').addEventListener('click', () => api.closeEditor());
}