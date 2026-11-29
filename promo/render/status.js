'use strict';
/**
 * 状态页脚本。
 *
 * 只做三件事：把状态机快照渲染成界面、把用户点按转发给主进程、处理拖放。
 * 不做任何业务判断——错误码文案、阶段推进全部由主进程决定。
 */

const api = window.zhl;
const $ = (id) => document.getElementById(id);

// ---------------- 状态映射 ----------------

/** 状态 → 阶段条上的位置（-1 = 不点亮任何阶段） */
const STATE_PHASE = {
  idle: -1,
  checking: 0,
  'need-setup': 0,
  starting: 1,
  'waiting-adb': 2,
  booting: 3,
  ready: 4,
  installing: 4,
  launching: 4,
  error: -1,
  stopping: -1,
};

const PHASE_KEYS = ['check', 'engine', 'adb', 'boot', 'ready'];

const STATE_TEXT = {
  idle: '未启动',
  checking: '检查环境',
  'need-setup': '需要准备',
  starting: '启动引擎',
  'waiting-adb': '等待连接',
  booting: '正在开机',
  ready: '已就绪',
  installing: '安装中',
  launching: '启动应用',
  error: '出错',
  stopping: '停止中',
};

const BUSY_STATES = new Set(['checking', 'starting', 'waiting-adb', 'booting', 'installing', 'launching']);

// ---------------- 渲染 ----------------

let lastState = null;

function render(snap) {
  if (!snap) return;
  lastState = snap;
  const st = snap.state || 'idle';

  renderHero(snap, st);
  renderPhases(snap, st);
  renderChecks(snap);
  renderPlugins(snap);
  renderError(snap, st);
  renderReady(st);
  renderStatusbar(st);
}

function renderHero(snap, st) {
  const art = $('heroArt');
  art.className = 'hero-art';

  if (BUSY_STATES.has(st)) art.classList.add('busy');
  else if (st === 'ready') art.classList.add('ok');
  else if (st === 'error' || st === 'need-setup') art.classList.add('err');

  // 标题：错误时用错误标题，其余用状态文案 + 阶段信息
  if (st === 'error' && snap.detail) {
    $('heroTitle').textContent = snap.detail.title || '启动失败';
    $('heroSub').textContent = snap.detail.code ? `${snap.detail.code} · ${snap.message || ''}` : (snap.message || '');
    return;
  }
  if (st === 'need-setup') {
    $('heroTitle').textContent = '需要先准备运行环境';
    $('heroSub').textContent = snap.message || '按下面的提示处理后点「重试」';
    return;
  }
  if (st === 'ready') {
    $('heroTitle').textContent = snap.message && snap.message.includes('已启动')
      ? snap.message
      : 'Android 已就绪';
    $('heroSub').textContent = '把 APK 拖进来即可安装';
    return;
  }
  if (st === 'installing' || st === 'launching') {
    $('heroTitle').textContent = snap.message || STATE_TEXT[st];
    $('heroSub').textContent = snap.progress != null ? `${snap.progress}%` : '';
    return;
  }

  // 部署运行时也显示百分比，1.5GB 的下载不给进度用户会以为卡死
  if (snap.progress != null) {
    $('heroTitle').textContent = STATE_TEXT[st] || '正在准备…';
    $('heroSub').textContent = `${snap.message || ''} ${snap.progress}%`.trim();
    return;
  }

  $('heroTitle').textContent = STATE_TEXT[st] || '正在准备…';
  $('heroSub').textContent = snap.message || '';
}

function renderPhases(snap, st) {
  const active = STATE_PHASE[st] != null ? STATE_PHASE[st] : -1;
  const failed = st === 'error';

  document.querySelectorAll('.phase').forEach((el, i) => {
    el.className = 'phase';
    if (failed && i === Math.max(0, active === -1 ? 0 : active)) {
      // 出错时把出错阶段标红。没有精确信息就标第一个未完成的
      if (lastState && lastState.stage) {
        const map = { checking: 0, 'need-setup': 0, plugins: 1, engine: 1, adb: 2, booting: 3, install: 4, launch: 4 };
        const idx = map[lastState.stage];
        if (idx === i) el.classList.add('fail');
      }
      return;
    }
    if (active < 0) return;
    if (i < active) el.classList.add('done');
    else if (i === active) el.classList.add('active');
  });
}

function renderChecks(snap) {
  const panel = $('checkPanel');
  const list = $('checks');
  const items = snap.checks || [];

  // 只在检查阶段或出错时显示
  const show = items.length > 0 && ['checking', 'need-setup', 'error', 'starting'].includes(snap.state);
  panel.hidden = !show;
  if (!show) return;

  list.innerHTML = '';
  for (const it of items) {
    const lv = it.level || 'unknown';
    const li = document.createElement('li');
    li.className = `check ${lv}`;

    const ico = document.createElement('span');
    ico.className = 'check-ico';
    ico.textContent = lv === 'ok' ? '✓' : lv === 'bad' ? '×' : lv === 'warn' ? '!' : '?';

    const body = document.createElement('div');
    body.className = 'check-body';

    const name = document.createElement('div');
    name.className = 'check-name';
    name.textContent = it.title || it.key || '';

    body.appendChild(name);
    if (it.detail) {
      const d = document.createElement('div');
      d.className = 'check-detail';
      d.textContent = it.detail;
      body.appendChild(d);
    }

    li.appendChild(ico);
    li.appendChild(body);
    list.appendChild(li);
  }
}

function renderPlugins(snap) {
  // 插件面板始终显示（即使没有插件，用户也需要「安装插件」入口）
  const panel = $('pluginPanel');
  panel.hidden = false;

  const p = snap.plugins || { applied: [], skipped: 0, rejected: [], notes: [] };
  const applied = p.applied || [];
  const rejected = p.rejected || [];

  $('pluginHint').textContent = applied.length
    ? `${applied.length} 条生效`
    : (rejected.length ? `${rejected.length} 条被拒绝` : '');

  const list = $('plugins');
  list.innerHTML = '';

  if (!applied.length && !rejected.length) {
    const li = document.createElement('li');
    li.className = 'plugin empty';
    li.textContent = '没有需要适配的插件，使用内置默认参数';
    list.appendChild(li);
  }

  for (const a of applied) {
    const li = document.createElement('li');
    li.className = 'plugin';
    const id = document.createElement('span');
    id.className = 'plugin-id';
    id.textContent = a.name || a.id;
    id.title = `${a.id}\n命中：${a.why || '—'}`;
    const why = document.createElement('span');
    why.className = 'plugin-why';
    why.textContent = a.why || '';
    li.appendChild(id);
    li.appendChild(why);
    list.appendChild(li);
  }

  // 被拒绝的插件：明确告诉用户原因，并给出「删除」出口
  for (const r of rejected) {
    const li = document.createElement('li');
    li.className = 'plugin rejected';
    const id = document.createElement('span');
    id.className = 'plugin-id';
    id.textContent = r.id || r.file || '未知插件';
    id.title = r.message || '';
    const why = document.createElement('span');
    why.className = 'plugin-why';
    why.textContent = `${r.code} 已跳过`;
    li.appendChild(id);
    li.appendChild(why);
    list.appendChild(li);
  }

  if (p.notes && p.notes.length) {
    for (const n of p.notes) {
      const li = document.createElement('li');
      li.className = 'plugin empty';
      li.style.borderLeftColor = 'var(--warn)';
      li.textContent = n;
      list.appendChild(li);
    }
  }

  // 异步拉完整清单（含已停用的），填充可管理列表
  refreshPluginManager();
}

/**
 * 拉插件完整清单并渲染成可管理列表。
 *
 * 和上面「本次生效」的列表是两回事：那个来自状态机快照（只含命中的），
 * 这个来自磁盘（含全部插件、含已停用、含未命中的）。
 */
let pluginListCache = [];
async function refreshPluginManager() {
  const r = await api.plugins.list().catch(() => null);
  if (!r || !r.ok) return;
  pluginListCache = r.plugins || [];

  const box = $('pluginManager');
  if (!box) return;
  box.innerHTML = '';

  if (!pluginListCache.length) {
    box.innerHTML = '<li class="pm-empty">还没有安装任何插件。'
      + '点上方「恢复内置」可以还原随程序分发的示例插件。</li>';
    return;
  }

  for (const pl of pluginListCache) {
    const li = document.createElement('li');
    li.className = 'pm-item' + (pl.enabled ? '' : ' off') + (pl.valid ? '' : ' invalid');

    // 开关
    const sw = document.createElement('input');
    sw.type = 'checkbox';
    sw.className = 'pm-switch';
    sw.checked = pl.enabled;
    sw.disabled = !pl.valid;
    sw.title = pl.valid ? (pl.enabled ? '点击停用' : '点击启用') : '插件不合法，无法启用';
    sw.addEventListener('change', async () => {
      sw.disabled = true;
      const res = await api.plugins.setEnabled(pl.id, sw.checked).catch(() => null);
      if (!res || !res.ok) {
        sw.checked = !sw.checked;   // 失败回滚
        $('pluginTip').textContent = res && res.error ? res.error : '操作失败';
      }
      await refreshPluginManager();
    });
    li.appendChild(sw);

    // 名称 + 元信息
    const body = document.createElement('div');
    body.className = 'pm-body';

    const name = document.createElement('div');
    name.className = 'pm-name';
    name.textContent = pl.name || pl.id;
    body.appendChild(name);

    const meta = document.createElement('div');
    meta.className = 'pm-meta';
    const bits = [pl.kind || '—', `v${pl.version || '?'}`];
    if (pl.matched) bits.push(pl.matched.ok ? `命中：${pl.matched.why}` : '本机不适用');
    if (!pl.valid) bits.push('不合法');
    if (pl.disabled) bits.push('已停用');
    if (pl.forced !== null) bits.push('手动设置');
    meta.textContent = bits.join(' · ');
    meta.title = pl.description || '';
    body.appendChild(meta);

    if (!pl.valid && pl.errors && pl.errors.length) {
      const err = document.createElement('div');
      err.className = 'pm-err';
      err.textContent = pl.errors.map((e) => `${e.code} ${e.message}`).join('；');
      body.appendChild(err);
    }

    li.appendChild(body);

    // 删除
    const del = document.createElement('button');
    del.className = 'pm-del';
    del.textContent = '×';
    del.title = '删除这个插件';
    del.addEventListener('click', async () => {
      del.disabled = true;
      const res = await api.plugins.remove(pl.id).catch(() => null);
      if (!res || !res.ok) $('pluginTip').textContent = '删除失败';
      await refreshPluginManager();
    });
    li.appendChild(del);

    box.appendChild(li);
  }
}

function renderError(snap, st) {
  const panel = $('errorPanel');
  const isErr = st === 'error' || st === 'need-setup';
  panel.hidden = !isErr;
  if (!isErr) return;

  const d = snap.detail || {};
  $('errCode').textContent = d.code || 'UNKNOWN';
  $('errTitle').textContent = d.title || snap.message || '出错了';
  $('errHint').textContent = d.hint || '';

  // 缺组件时给「开始准备」，程序自己下载；权限/虚拟化问题只能用户动手
  const btnPrepare = $('btnPrepare');
  const btnRetry = $('btnRetry');
  const hint = $('prepareHint');

  if (snap.canPrepare) {
    btnPrepare.hidden = false;
    btnRetry.hidden = true;
    hint.hidden = !snap.prepareHint;
    hint.textContent = snap.prepareHint || '';
  } else {
    btnPrepare.hidden = true;
    btnRetry.hidden = false;
    hint.hidden = true;
    // need-setup 时「重试」改叫「重新检查」
    btnRetry.textContent = st === 'need-setup' ? '重新检查' : '重试';
  }
}

function renderReady(st) {
  const dz = $('dropzone');
  // 安装/启动中也允许继续拖（排队），避免用户以为卡住
  dz.hidden = !(st === 'ready' || st === 'installing' || st === 'launching');

  // 引擎控制条：就绪后常驻。
  // 之前没有任何地方能关掉模拟器 —— 状态页被自动隐藏、托盘菜单也不明显，
  // 用户只能在任务管理器里杀进程。这是实测反馈最强烈的两个问题之一。
  const bar = $('engineBar');
  const showBar = ['ready', 'installing', 'launching', 'starting', 'booting',
    'waiting-adb', 'error', 'need-setup'].includes(st);
  bar.hidden = !showBar;
  if (!showBar) return;

  const busy = ['starting', 'booting', 'waiting-adb', 'installing', 'launching'].includes(st);
  const running = st === 'ready' || busy;

  $('ebDot').className = 'eb-dot' + (busy ? ' busy' : (running ? '' : ' stopped'));
  $('ebState').textContent = busy ? '运行中（忙碌）' : (running ? '运行中' : '未运行');

  // 忙碌时禁止操作，避免状态机被打断
  $('btnStopEngine').disabled = !running || busy;
  $('btnRestartEngine').disabled = busy;

  // 就绪后探测一次硬件与性能（摄像头枚举要模拟器在跑才有结果）
  if (st === 'ready' && !hwProbed) {
    hwProbed = true;
    refreshHardware().catch(() => {});
    $('perfPanel').hidden = false;
    refreshPerf().catch(() => {});
  }
  if (st !== 'ready') {
    // 引擎停了：面板收起，下次就绪重新探测
    $('hwPanel').hidden = true;
    $('perfPanel').hidden = true;
    hwProbed = false;
  }
}

function renderStatusbar(st) {
  const dot = $('sbDot');
  dot.className = 'sb-dot';
  if (BUSY_STATES.has(st)) dot.classList.add('busy');
  else if (st === 'ready') dot.classList.add('ok');
  else if (st === 'error') dot.classList.add('err');
  else if (st === 'need-setup') dot.classList.add('warn');

  $('sbState').textContent = STATE_TEXT[st] || st;
}

// ---------------- 交互 ----------------

$('btnMin').addEventListener('click', () => api.minimize());
$('btnClose').addEventListener('click', () => api.hide());

$('btnRetry').addEventListener('click', async () => {
  $('btnRetry').disabled = true;
  try { await api.retry(); } finally { $('btnRetry').disabled = false; }
});

$('btnPrepare').addEventListener('click', async () => {
  const btn = $('btnPrepare');
  btn.disabled = true;
  btn.textContent = '准备中…';
  try {
    await api.prepare();
  } finally {
    btn.disabled = false;
    btn.textContent = '开始准备';
  }
});

$('btnCopyDiag').addEventListener('click', async () => {
  const r = await api.copyDiagnostics();
  const btn = $('btnCopyDiag');
  const old = btn.textContent;
  btn.textContent = r && r.ok ? '已复制' : '复制失败';
  setTimeout(() => { btn.textContent = old; }, 1600);
});

$('btnOpenLog').addEventListener('click', () => api.openLog());
$('sbLog').addEventListener('click', () => api.openLog());
$('btnPluginDir').addEventListener('click', () => api.openPluginDir());
$('sbPlugin').addEventListener('click', () => api.openPluginDir());

$('btnPickApk').addEventListener('click', async () => {
  await api.pickApk();
});

// ---------------- 插件管理 ----------------

$('btnPluginInstall').addEventListener('click', async () => {
  // 用隐藏的 file input 选文件：Electron 33 没有 webUtils，
  // 但 <input type="file"> 的 File 对象可以直接读内容，不依赖路径。
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.accept = '.json,application/json';
  inp.multiple = true;
  inp.addEventListener('change', async () => {
    const files = Array.from(inp.files || []);
    for (const f of files) {
      // eslint-disable-next-line no-await-in-loop
      await installPluginFile(f);
    }
  });
  inp.click();
});

$('btnPluginOpenDir').addEventListener('click', () => api.openPluginDir());

// 恢复内置插件：用户把 examples/ 或 keymaps/ 删光后的兜底。
// 从程序目录的 plugins/pristine/ 还原，不用重装整个程序。
$('btnPluginRestore').addEventListener('click', async () => {
  const btn = $('btnPluginRestore');
  btn.disabled = true;
  btn.textContent = '恢复中…';
  try {
    const r = await api.plugins.restoreBuiltin();
    const tip = $('pluginTip');
    if (r && r.ok) {
      if (r.restored && r.restored.length) {
        tip.textContent = `已恢复 ${r.restored.length} 个内置插件：${r.restored.join('、')}`;
        tip.style.color = 'var(--ok)';
      } else {
        tip.textContent = '内置插件都在，无需恢复' + (r.skipped && r.skipped.length ? `（跳过 ${r.skipped.length} 个已存在的）` : '');
        tip.style.color = '';
      }
      await refreshPluginManager();
    } else {
      tip.textContent = '恢复失败：' + ((r && r.error) || '未知');
      tip.style.color = 'var(--bad)';
    }
    setTimeout(() => { tip.style.color = ''; }, 6000);
  } finally {
    btn.disabled = false;
    btn.textContent = '恢复内置';
  }
});

$('btnOpenKeymap').addEventListener('click', () => api.openKeymap());

// ---------------- 性能 / 内存 ----------------

async function refreshPerf() {
  const r = await api.perf.status().catch(() => null);
  if (!r || !r.ok) {
    $('perfHint').textContent = '读取失败';
    return;
  }
  const s = r.snapshot || {};

  // 资源模式：从 settings 里的 resourceMode 读，没有就按 priorityMode 推
  const rm = r.resourceMode || (r.priority === 'performance' ? 'smooth' : 'balanced');
  $('selResourceMode').value = ['save', 'balanced', 'smooth'].includes(rm) ? rm : 'balanced';

  // 内存条
  const usedPct = s.usedPct || 0;
  $('perfMem').textContent = `可用 ${s.freeMB}MB / 共 ${s.totalMB}MB（已用 ${usedPct}%）`;
  const fill = $('memBarFill');
  fill.style.width = `${usedPct}%`;
  fill.className = usedPct >= 92 ? 'crit' : (usedPct >= 85 ? 'warn' : '');

  $('perfHint').textContent = s.level === 'critical' ? '内存严重不足'
    : (s.level === 'tight' ? '内存偏紧' : '内存正常');
  $('perfHint').style.color = s.level === 'critical' ? 'var(--bad)'
    : (s.level === 'tight' ? 'var(--warn)' : '');

  // 建议
  const adv = r.check && r.check.advice;
  $('perfAdvice').hidden = !adv;
  if (adv) {
    $('perfAdvice').textContent = adv;
    $('perfAdvice').style.borderLeftColor = r.check.ok ? 'var(--warn)' : 'var(--bad)';
  }

  // 占用最多的进程
  const top = r.top || [];
  if (top.length) {
    $('perfTopRow').hidden = false;
    $('perfTop').textContent = top.slice(0, 3).map((x) => `${x.name} ${x.mb}MB`).join(' · ');
  } else {
    $('perfTopRow').hidden = true;
  }
}

$('btnPerfRefresh').addEventListener('click', () => refreshPerf());

$('selResourceMode').addEventListener('change', async () => {
  const m = $('selResourceMode').value;
  const r = await api.perf.setMode(m).catch(() => null);
  if (r && r.ok) {
    $('perfHint').textContent = '已保存，重启引擎后生效';
    $('perfHint').style.color = 'var(--warn)';
    setTimeout(() => { $('perfHint').style.color = ''; }, 4000);
  }
});

// ---------------- 硬件 ----------------

let hwCache = null;
let hwProbed = false;

async function refreshHardware() {
  const r = await api.hardware.probe().catch(() => null);
  if (!r || !r.ok) {
    $('hwHint').textContent = '检测失败';
    return;
  }
  hwCache = r;

  // 面板在引擎就绪后才有意义（需要模拟器来枚举摄像头）
  const st = lastState ? lastState.state : '';
  $('hwPanel').hidden = !['ready', 'installing', 'launching'].includes(st);

  // 方向
  $('selOrientation').value = (r.orientation && r.orientation.mode) || 'portrait';

  // 摄像头
  const cam = r.camera || {};
  $('selCamera').value = cam.mode || 'emulated';
  $('selCamFacing').value = cam.facing || 'back';
  $('camFacingRow').hidden = (cam.mode || 'emulated') !== 'webcam';

  if (cam.available) {
    const names = cam.list.map((c) => `${c.name}（${c.label}）`).join('、');
    $('hwHint').textContent = `检测到 ${cam.list.length} 个摄像头`;
    $('camNote').textContent = names;
    $('camNote').style.color = '';
  } else {
    $('hwHint').textContent = '未检测到摄像头';
    $('camNote').textContent = '主机没有可用摄像头，只能用模拟相机';
    $('camNote').style.color = 'var(--warn)';
  }

}

// 事件绑定
$('btnHwRefresh').addEventListener('click', () => refreshHardware());

$('selOrientation').addEventListener('change', async () => {
  const v = $('selOrientation').value;
  const r = await api.hardware.setOrientation(v).catch(() => null);
  if (r && r.ok) {
    $('hwHint').textContent = '方向已保存，重启引擎后生效';
    $('hwHint').style.color = 'var(--warn)';
    setTimeout(() => { $('hwHint').style.color = ''; }, 4000);
  }
});

$('selCamera').addEventListener('change', async () => {
  const mode = $('selCamera').value;
  $('camFacingRow').hidden = mode !== 'webcam';
  const dev = (hwCache && hwCache.camera && hwCache.camera.list[0]
    && hwCache.camera.list[0].label) || 'webcam0';
  const r = await api.hardware.setCamera(mode, dev, $('selCamFacing').value).catch(() => null);
  if (r && r.ok) {
    $('hwHint').textContent = '相机设置已保存，重启引擎后生效';
    $('hwHint').style.color = 'var(--warn)';
    setTimeout(() => { $('hwHint').style.color = ''; }, 4000);
  }
});

$('selCamFacing').addEventListener('change', async () => {
  const dev = (hwCache && hwCache.camera && hwCache.camera.list[0]
    && hwCache.camera.list[0].label) || 'webcam0';
  await api.hardware.setCamera($('selCamera').value, dev, $('selCamFacing').value).catch(() => null);
  $('hwHint').textContent = '朝向已保存，重启引擎后生效';
});

// ---------------- 关于 / 许可 ----------------
// MIT 要求在软件的所有副本中保留版权与许可声明，所以这个入口必须可达。

$('sbCredit').addEventListener('click', () => { $('aboutMask').hidden = false; });
$('btnCloseAbout').addEventListener('click', () => { $('aboutMask').hidden = true; });
$('btnAboutOk').addEventListener('click', () => { $('aboutMask').hidden = true; });

// ---------------- 卸载 ----------------
// 打开关于面板时先算一下会释放多少空间，让用户有数。

async function refreshUninstallInfo() {
  const r = await api.uninstall.scan().catch(() => null);
  const hint = $('uninstallHint');
  const note = $('uninstallNote');
  if (!r || !r.ok) {
    hint.textContent = (r && r.invalid) || '';
    return;
  }
  const mb = (n) => n > 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.round(n / 1048576) + ' MB';
  note.textContent = '卸载即删除整个便携包：程序、Android 数据、运行时、设置一并清除，不可撤销。';
  hint.textContent = `程序 ${mb(r.appBytes)} + 数据 ${mb(r.dataBytes)}`
    + `（其中运行时 ${mb(r.runtimeBytes)}）`
    + (r.legacyBytes > 0 ? ` · 旧版残留 ${mb(r.legacyBytes)}` : '');
}

$('sbCredit').addEventListener('click', () => { refreshUninstallInfo().catch(() => {}); }, true);

$('btnUninstall').addEventListener('click', async () => {
  const btn = $('btnUninstall');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '卸载中…';
  const r = await api.uninstall.run(true).catch((e) => ({ ok: false, error: e.message }));
  if (!r || !r.ok) {
    btn.disabled = false;
    btn.textContent = old;
    if (r && r.canceled) return;
    $('uninstallHint').textContent = '卸载失败：' + ((r && r.error) || '未知');
    $('uninstallHint').style.color = 'var(--bad)';
  }
  // 成功时主进程会自己退出，这里不用做什么
});
$('aboutMask').addEventListener('click', (e) => {
  if (e.target === $('aboutMask')) $('aboutMask').hidden = true;
});

/**
 * 安装一个插件文件（从 <input type=file> 或拖入得到）。
 * 内容读成文本交给主进程，主进程校验后再落盘 —— 校验不过的不会进目录。
 */
async function installPluginFile(file) {
  const tip = $('pluginTip');
  try {
    const text = await file.text();
    const r = await api.plugins.install(text);
    if (r && r.ok) {
      tip.textContent = `已安装：${r.id}${r.overwrote ? '（覆盖了同名插件）' : ''}`;
      tip.style.color = 'var(--ok)';
      await refreshPluginManager();
    } else {
      const errs = (r && r.errors) || [];
      tip.textContent = '插件被拒绝：' + errs.map((e) => `${e.code} ${e.message}`).join('；');
      tip.style.color = 'var(--bad)';
    }
  } catch (e) {
    tip.textContent = '读取文件失败：' + (e.message || e);
    tip.style.color = 'var(--bad)';
  }
  setTimeout(() => { tip.style.color = ''; }, 6000);
}

// ---------------- 引擎控制 ----------------

$('btnStopEngine').addEventListener('click', async () => {
  const btn = $('btnStopEngine');
  btn.disabled = true;
  btn.textContent = '停止中…';
  try {
    await api.stop();
  } catch (e) {
    $('heroSub').textContent = '停止失败：' + (e.message || e);
  } finally {
    btn.textContent = '停止引擎';
  }
});

$('btnRestartEngine').addEventListener('click', async () => {
  const btn = $('btnRestartEngine');
  btn.disabled = true;
  btn.textContent = '重启中…';
  try {
    await api.restart();
  } catch (e) {
    $('heroSub').textContent = '重启失败：' + (e.message || e);
  } finally {
    btn.textContent = '重启引擎';
  }
});

// ---------------- 拖放 ----------------

const overlay = $('dropOverlay');

/** 从 DragEvent 里取出文件对象列表（Electron 里 File 是普通 Blob 的扩展） */
function filesFromEvent(e) {
  const out = [];
  if (e.dataTransfer && e.dataTransfer.files) {
    for (const f of e.dataTransfer.files) out.push(f);
  }
  return out;
}

// 拖入高亮：只在真的带文件时显示
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
    overlay.classList.add('on');
  }
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});

window.addEventListener('dragleave', (e) => {
  // 只有离开窗口本身才收起（子元素之间移动会连续触发）
  if (e.relatedTarget === null || e.clientX <= 0 || e.clientY <= 0
      || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
    overlay.classList.remove('on');
  }
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  overlay.classList.remove('on');

  const files = filesFromEvent(e);
  if (!files.length) return;

  // 只挑 APK（.xapk / .apks 是拆分包，同样放行）
  const apks = files.filter((f) => /\.(apk|xapk|apks)$/i.test(f.name || ''));
  const plugs = files.filter((f) => /\.json$/i.test(f.name || ''));

  // 插件 JSON 走插件管理器（校验后落盘），APK 走安装流程
  for (const f of plugs) {
    // eslint-disable-next-line no-await-in-loop
    await installPluginFile(f);
  }
  for (const f of apks) {
    // eslint-disable-next-line no-await-in-loop
    await installDroppedFile(f);
  }

  if (!apks.length && !plugs.length) {
    $('heroSub').textContent = '只认识 .apk / .xapk / .apks 和插件 .json';
  }
}, false);

/**
 * 安装一个拖入的文件。
 *
 * Electron 32 移除了 File.path，33 又没有 webUtils（实测 undefined），
 * 渲染层拿不到真实路径。所以只能把内容读出来交给主进程落盘。
 *
 * 大文件（几百 MB）走 arrayBuffer 会占内存，但拖入安装是低频操作，
 * 且主进程写完立即删除临时文件，可以接受。
 */
async function installDroppedFile(file) {
  const name = file.name || 'drop.apk';
  const mb = (file.size / 1048576).toFixed(1);
  $('heroSub').textContent = `正在读取 ${name}（${mb}MB）…`;

  let buf;
  try {
    buf = await file.arrayBuffer();
  } catch (err) {
    $('heroSub').textContent = `读取 ${name} 失败：${err.message || err}`;
    return;
  }

  $('heroSub').textContent = `正在安装 ${name}…`;
  const r = await api.saveDroppedFile(name, buf).catch((err) => ({ ok: false, error: err.message }));

  if (!r || !r.ok) {
    // 错误面板由主进程的状态推送负责，这里只补一句说明
    if (r && r.error) $('heroSub').textContent = r.error;
  }
}

// 阻止 Chromium 把拖入的文件当导航打开
window.addEventListener('dragover', (e) => e.preventDefault(), false);

// ---------------- 启动 ----------------

api.state.onChange(render);
api.state.current().then(render).catch(() => {});