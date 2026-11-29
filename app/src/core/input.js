'use strict';
/**
 * 输入与窗口压制。
 *
 * 这一层做三件事，都是「桌面模式」特有的：
 *  1. **压黑窗**：emulator 拉起 qemu 时会开一个控制台窗口（Win11 上是 Windows
 *     Terminal），netsimd 还会再弹一个。这些窗口属于 conhost.exe，pid 和 qemu 对不上，
 *     只能靠窗口代理按类名/标题压。必须在 spawn **之前**就把压制闸门打开，
 *     否则会看到一闪而过的黑框。
 *  2. **鼠标键位**：右键＝安卓返回，滚轮合并成一条 swipe。
 *  3. **键盘映射**：WASD→摇杆、J/K/L→技能。
 *
 * 第 2、3 项都靠 Win32 低级钩子。钩子是**全局**的：Windows 会同步等回调，
 * 所以必须装在专用消息线程上（agent.ps1 里已保证），且回调只处理目标事件，
 * 其余一次 CallNextWinHookEx 放行。历史上的「整机鼠标卡 4 秒」就是钩子挂在
 * 阻塞线程上导致的，这条纪律不能破。
 */

const path = require('path');
const { EventEmitter } = require('events');

const store = require('./store');
const pointer = require('./pointer');
const { KeymapEngine } = require('./keymap-engine');

class InputBridge extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.appRoot
   * @param {Function} o.getClient   返回 AdbClient（可能为 null）
   * @param {Function} [o.log]
   */
  constructor({ appRoot, getClient, log = () => {} }) {
    super();
    this.appRoot = appRoot;
    this.getClient = getClient;
    this.log = log;

    this.agent = null;
    this.wheelRouter = null;
    this.keymap = null;
    this._armed = false;
    this._disposed = false;

    // 滚轮合并器：一个时间窗内的滚动只注入一条 input swipe
    this.wheelRouter = new pointer.WheelRouter({
      getSize: () => this._deviceSize(),
      inject: (cmd) => this._inject(cmd),
    });

    // 键盘映射引擎：每个应用一张映射表
    this.keymap = new KeymapEngine({
      execInput: (cmd) => this._inject(cmd),
      getSize: () => this._deviceSize(),
    });
    this._loadKeymaps();
  }

  // ---------------- 生命周期 ----------------

  /** 懒加载窗口代理：只有真的要压窗口 / 装钩子时才拉起进程 */
  _ensureAgent() {
    if (this.agent) return this.agent;
    const { WinAgent } = require('./agent');
    const agent = new WinAgent();
    agent.on('exit', () => {
      // 代理意外退出：重建并重新上膛，否则键鼠会静默失效。
      // 原版就是在这里丢了钩子，表现是「用一会儿就没反应了」。
      if (this._disposed) return;
      this.log('win agent exited, respawning');
      this.agent = null;
      this._armed = false;
      this.arm().catch(() => {});
    });
    this.agent = agent;
    return agent;
  }

  /** 我们允许代理碰的目录：运行时根目录 + 随包 engine 目录 */
  _scopeDirs() {
    const dirs = [];
    for (const d of [store.getSettings()?.runtime?.dir, path.join(this.appRoot, 'runtime')]) {
      if (d && typeof d === 'string' && d.trim()) dirs.push(d);
    }
    try {
      const { Provisioner } = require('./provision');
      const root = new Provisioner(this.appRoot).paths().root;
      if (root) dirs.push(root);
    } catch (_) { /* 运行时还没部署时拿不到，不影响 */ }
    return [...new Set(dirs.filter(Boolean))];
  }

  /**
   * 上膛：scope + boothide（开压制闸门）。
   * **必须在 emulator spawn 之前调用**，否则控制台黑窗会先亮一下。
   */
  async arm() {
    if (this._disposed) return { ok: false };
    const agent = this._ensureAgent();
    try {
      await agent.ensure();
      const dirs = this._scopeDirs();
      await agent.scope(dirs, process.pid).catch(() => null);
      if (!dirs.length) this.log('agent scope empty: 不压制任何窗口（避免误伤其它软件）');
      const r = await agent.bootHide().catch(() => ({ ok: false }));
      this._armed = true;
      this.log(`input armed dirs=${dirs.length} bootHide=${r && r.ok}`);
      return { ok: true };
    } catch (e) {
      this.log(`arm failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  /**
   * 预热：把「屏幕尺寸」和「当前前台应用」先查好。
   *
   * 为什么必须预热：按键映射是**同步**路径（键盘钩子回调里不能 await），
   * 而尺寸/包名要异步查 adb。如果等到第一次按键才查，第一个键必然用错
   * 分辨率、或者因拿不到包名而直接丢掉。
   *
   * 在引擎就绪时查一次，之后靠 invalidateSize() / 2 秒缓存维持新鲜度。
   */
  async warmup() {
    const t0 = Date.now();
    await Promise.all([
      this._querySize().catch(() => {}),
      this._queryForegroundPkg().catch(() => {}),
    ]);
    this.log(`warmup ${Date.now() - t0}ms size=${JSON.stringify(this._size)} pkg=${this._pkgCache || '(空)'}`);
    return { size: this._size || null, pkg: this._pkgCache || '' };
  }

  /** 引擎就绪后：钩子装上，键鼠开始工作 */
  async startHooks() {
    const agent = this.agent;
    if (!agent) return { ok: false };
    const p = pointer.pointerOptions(store.getSettings());
    const hasKeymap = this._hasAnyKeymap();
    const r = await agent.setHook(p.enabled || hasKeymap, {
      rightBack: p.rightBack,
      wheel: p.wheel,
      side: p.side,
      keys: hasKeymap,
      anyKey: hasKeymap,
    }).catch((e) => ({ ok: false, error: e.message }));
    this._kbInstalled = !!(r && r.kbHooked);
    this.log(`hooks ${JSON.stringify(r)}`);
    return r;
  }

  async stopHooks() {
    if (!this.agent || !this.agent.hooked) return { ok: true };
    return this.agent.setHook(false).catch(() => ({ ok: false }));
  }

  async dispose() {
    this._disposed = true;
    try { await this.stopHooks(); } catch (_) { /* ignore */ }
    try { this.wheelRouter?.dispose(); } catch (_) { /* ignore */ }
    try { this.agent?.dispose(); } catch (_) { /* ignore */ }
  }

  // ---------------- 键鼠事件 ----------------

  /** 由 main.js 在 agent 就绪后挂上 */
  bind() {
    const agent = this.agent;
    if (!agent) return;

    agent.on('back', () => {
      this._adb('keyBack').catch(() => {});
    });
    agent.on('forward', () => {
      this._adb('keyForward').catch(() => {});
    });
    agent.on('wheel', (m) => {
      const p = pointer.pointerOptions(store.getSettings());
      if (p.wheel === 'smooth') this.wheelRouter.push(m);
    });
    agent.on('key', (m) => {
      const pkg = this._currentPkg();
      if (!pkg) return;
      this.keymap.handleKey(m.key, pkg).catch(() => {});
    });
  }

  // ---------------- 内部 ----------------

  _client() {
    try { return this.getClient(); } catch (_) { return null; }
  }

  async _inject(cmd) {
    const c = this._client();
    if (!c) return false;
    return c.input(cmd).catch(() => false);
  }

  async _adb(method) {
    const c = this._client();
    if (!c || typeof c[method] !== 'function') return false;
    return c[method]().catch(() => false);
  }

  /**
   * 当前 LCD 逻辑尺寸。
   *
   * 以前这里是硬编码 720x1280 —— 横屏或改过 wm size 之后所有坐标全错，
   * 映射点会按错误的分辨率换算成像素。现在向 adb 查一次真实值并缓存，
   * 转屏 / 改分辨率时由 invalidateSize() 让它失效。
   */
  _deviceSize() {
    if (this._size) return this._size;
    // 还没查到：先用设置里的方向推一个合理值，同时异步去查真值
    const s = store.getSettings();
    const land = !!(s.display && s.display.landscape);
    if (!this._sizePending) {
      this._sizePending = true;
      this._querySize().catch(() => {});
    }
    return land ? { width: 1280, height: 720 } : { width: 720, height: 1280 };
  }

  /** 真查一次尺寸（异步，成功后替换缓存） */
  async _querySize() {
    const c = this._client();
    if (!c || typeof c.displaySize !== 'function') { this._sizePending = false; return; }
    try {
      const s = await c.displaySize();
      if (s && s.w > 0 && s.h > 0) {
        this._size = { width: s.w, height: s.h };
        this.log(`device size = ${s.w}x${s.h}`);
      }
    } catch (_) { /* 查不到就用兜底值 */ } finally {
      this._sizePending = false;
    }
  }

  /** 尺寸可能变了（转屏 / 改 wm size），下次取时重新查 */
  invalidateSize() {
    this._size = null;
    this._sizePending = false;
  }

  /**
   * 当前前台应用包名。
   *
   * 这是之前最严重的 bug：`setCurrentPkg()` 从来没有被任何地方调用过，
   * 所以 handleKey 拿到的一直是空字符串 → 所有按键映射静默失效。
   *
   * 现在改为**主动查**：向 Android 要当前 focused activity 的包名，
   * 缓存 2 秒（按键连发时不会每次都起一个 dumpsys）。
   */
  _currentPkg() {
    if (this.currentPkg) return this.currentPkg;
    const now = Date.now();
    if (this._pkgCache && now - this._pkgCacheAt < 2000) return this._pkgCache;
    // 缓存过期：先用旧值，同时异步刷新（不阻塞这次按键）
    if (!this._pkgPending) {
      this._pkgPending = true;
      this._queryForegroundPkg().catch(() => {});
    }
    return this._pkgCache || '';
  }

  /** 向 adb 查当前前台应用 */
  async _queryForegroundPkg() {
    const c = this._client();
    if (!c || typeof c.shell !== 'function') { this._pkgPending = false; return; }
    try {
      // 只取 focused 那条：比 `dumpsys activity activities` 全量输出小得多
      const out = await c.shell(
        "dumpsys window 2>/dev/null | grep -E 'mCurrentFocus|mFocusedApp' | head -2",
        { timeout: 4000 },
      ).catch(() => '');
      const s = String(out || '');
      // 形如：mCurrentFocus=Window{abc u0 com.tencent.mobileqq/com.tencent.X}
      const m = /(?:mCurrentFocus|mFocusedApp)=.*?\s([a-zA-Z][\w.]*)\/([\w.$]+)/.exec(s);
      if (m && m[1]) {
        this._pkgCache = m[1];
        this._pkgCacheAt = Date.now();
      }
    } catch (_) { /* 查不到就沿用旧值 */ } finally {
      this._pkgPending = false;
    }
  }

  /**
   * 手工指定当前应用（--launch 时用，比查询更即时）。
   * 这是「优化路径」而不是「唯一路径」——没设置也能靠自动查询工作。
   */
  setCurrentPkg(pkg) {
    this.currentPkg = pkg || '';
    if (pkg) {
      this._pkgCache = pkg;
      this._pkgCacheAt = Date.now();
    }
  }

  _loadKeymaps() {
    const maps = (store.getSettings().engine || {}).keymaps || {};
    for (const [pkg, list] of Object.entries(maps)) {
      if (Array.isArray(list) && list.length) this.keymap.setMap(pkg, list);
    }
    this.keymap.enable(store.getSettings().engine?.keymapEnabled !== false);
  }

  _hasAnyKeymap() {
    const maps = (store.getSettings().engine || {}).keymaps || {};
    return Object.values(maps).some((v) => Array.isArray(v) && v.length > 0);
  }

  /**
   * 映射表变了之后重新加载。
   *
   * 关键：不只是重读数据，还要**重新判断要不要装键盘钩子**。
   * 之前用户在图编辑器里加完映射要重启程序才生效 —— 因为钩子是在
   * 引擎就绪那一刻按「当时有没有映射表」决定的。
   */
  reload() {
    this._loadKeymaps();
    // 有映射表 ⇄ 需要键盘钩子。切换时立刻装卸，不用重启。
    const need = this._hasAnyKeymap();
    if (this.agent && !this.agent.isDestroyed?.() && need !== this._kbInstalled) {
      const p = pointer.pointerOptions(store.getSettings());
      this.agent.setHook(p.enabled || need, {
        rightBack: p.rightBack,
        wheel: p.wheel,
        side: p.side,
        keys: need,
        anyKey: need,
      }).then((r) => {
        this._kbInstalled = !!(r && r.kbHooked);
        this.log(`hooks reloaded kbHooked=${this._kbInstalled}`);
      }).catch(() => {});
    }
  }
}

module.exports = { InputBridge };