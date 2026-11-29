'use strict';
/**
 * 启动状态机。
 *
 * 一个入口（start）驱动整条链路：
 *   checking → [need-setup] → starting → waiting-adb → booting → ready
 *                                  ↓ 任一步失败
 *                                error → 用户点重试 → checking
 *
 * 设计约束：
 *  1. 每个阶段都有超时，**绝不无限等待**。用户宁可看到明确的「超时了」，
 *     也不要对着一个转圈的界面猜。
 *  2. 状态变化只通过 onState 回调出去，不直接碰 UI。这样 CLI/测试也能用同一套。
 *  3. 重试是幂等的：`retry()` 从 checking 重来，已经下载好的运行时不会被重复下载。
 *  4. 插件在 starting 阶段加载；插件出错只记日志，**不阻塞启动**。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');
const checklist = require('./checklist');
const errcodes = require('./errcodes');
const { InstallerLite } = require('./installer-lite');

const STATE = {
  IDLE: 'idle',
  CHECKING: 'checking',
  NEED_SETUP: 'need-setup',
  STARTING: 'starting',
  WAITING_ADB: 'waiting-adb',
  BOOTING: 'booting',
  READY: 'ready',
  INSTALLING: 'installing',
  LAUNCHING: 'launching',
  ERROR: 'error',
  STOPPING: 'stopping',
};

// 各阶段超时（毫秒）
const TIMEOUT = {
  checking: 25000,
  starting: 600000,   // 冷启动 + 可能的镜像展开
  waitingAdb: 180000,
  booting: 300000,
  launching: 60000,
};

class Bootstrap {
  constructor(opts = {}) {
    this.appRoot = opts.appRoot || path.join(__dirname, '..', '..');
    this.onState = opts.onState || (() => {});
    this.log = opts.log || (() => {});
    this.statusOnly = !!opts.statusOnly;

    this.state = STATE.IDLE;
    this.stage = '';
    this.message = '';
    this.detail = null;
    this.checks = [];

    this.runtime = null;
    this.installer = null;
    this.plugins = null;
    this._busy = false;
    this._stopped = false;
    this._bootLines = [];
  }

  // ---------------- 状态广播 ----------------

  /**
   * @param {string} state
   * @param {object} [patch] { stage, message, detail, checks, plugins }
   */
  set(state, patch = {}) {
    this.state = state;
    if (patch.stage !== undefined) this.stage = patch.stage;
    if (patch.message !== undefined) this.message = patch.message;
    if (patch.detail !== undefined) this.detail = patch.detail;
    if (patch.checks !== undefined) this.checks = patch.checks;
    if (patch.plugins !== undefined) this.plugins = patch.plugins;
    if (patch.progress !== undefined) this.progress = patch.progress;
    if (patch.canPrepare !== undefined) this.canPrepare = patch.canPrepare;
    if (patch.prepareHint !== undefined) this.prepareHint = patch.prepareHint;

    const snap = {
      state: this.state,
      stage: this.stage,
      message: this.message,
      detail: this.detail,
      checks: this.checks,
      plugins: this.plugins,
      progress: this.progress,
      canPrepare: !!this.canPrepare,
      prepareHint: this.prepareHint || '',
      dataDir: store.DATA_DIR,
      logPath: path.join(store.DATA_DIR, 'logs', 'app.log'),
      at: Date.now(),
    };
    try { this.onState(snap); } catch (_) { /* UI 出错不能影响状态机 */ }
  }

  // ---------------- 运行时与插件 ----------------

  _ensureRuntime() {
    if (this.runtime) return this.runtime;
    const { Runtime } = require('./engine');
    this.runtime = new Runtime(this.appRoot);
    this.installer = new InstallerLite(this.runtime, { log: (m) => this.log(m) });
    return this.runtime;
  }

  /** 输入桥：窗口压制 + 键鼠钩子。引擎启动前就要可用。 */
  _ensureInput() {
    if (this.input) return this.input;
    const { InputBridge } = require('./input');
    this.input = new InputBridge({
      appRoot: this.appRoot,
      log: (m) => this.log(`input ${m}`),
      getClient: () => {
        try { return this.runtime ? this.runtime.client() : null; } catch (_) { return null; }
      },
    });
    return this.input;
  }

  /**
   * 加载插件并把 effect 合进设置。
   *
   * 关键：插件只影响启动参数，不改用户长期设置——用完即弃，
   * 避免「一次适配把用户设置永久改了」这种事。
   */
  _loadPlugins() {
    try {
      const dirs = require('../../plugins/lib/registry').defaultDirs(this.appRoot);
      const reg = require('../../plugins/lib/registry');
      const { plugins, rejected } = reg.load(dirs, {
        appVersion: require(path.join(this.appRoot, 'package.json')).version,
        state: (store.getSettings().plugins || {}).state || {},
      });

      const host = this._collectHost();
      this.lastHost = host;
      const resolved = reg.resolve({ plugins, host });

      // 写 applied.json：这是排障时最有价值的一条记录
      try {
        const file = path.join(store.DATA_DIR, 'logs', 'applied.json');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(
          reg.appliedRecord({ host, resolved, result: 'pending' }), null, 2,
        ), 'utf8');
      } catch (_) { /* 写不进去不影响启动 */ }

      if (rejected.length) {
        for (const r of rejected) this.log(`plugin rejected ${r.id || r.file}: [${r.code}] ${r.message}`);
      }
      this.log(`plugins applied=${resolved.applied.length} skipped=${resolved.skipped.length}`);

      // 把 effect 转成 emulator 认识的老形状（configIni→ini、emulatorArgs→args 数组）
      const pe = require('./plugin-effect');
      const norm = pe.emptyEffect();
      if (resolved.effect) {
        norm.gpuMode = resolved.effect.gpuMode || '';
        norm.forceTcg = resolved.effect.forceTcg === null ? null
          : (resolved.effect.forceTcg === true || resolved.effect.accel === 'off');
        norm.ini = resolved.effect.configIni || {};
        norm.env = resolved.effect.env || {};
        norm.notes = resolved.effect.notes || [];
        norm.memoryMB = resolved.effect.memoryMB || 0;
        norm.cores = resolved.effect.cores || 0;
        norm.keepSnapshot = resolved.effect.keepSnapshot;
        norm.dataPartitionGB = resolved.effect.dataPartitionGB || 0;
        norm.bootTimeoutMs = resolved.effect.bootTimeoutMs || 0;
        norm.guestBootCommands = resolved.effect.guestBootCommands || [];
        for (const [flag, value] of Object.entries(resolved.effect.emulatorArgs || {})) {
          if (value === true) norm.args.push({ flag, value: '' });
          else if (value === false || value === '' || value == null) continue;
          else norm.args.push({ flag, value: String(value) });
        }
      }

      // keymap 插件：把映射合并进 settings.engine.keymaps。
      // 不覆盖用户手工编辑过的同一应用映射 —— 用户的现场调整优先。
      try {
        const kms = (resolved.effect && resolved.effect.keymaps) || [];
        if (kms.length) {
          const store2 = require('./store');
          const cur = (store2.getSettings().engine || {}).keymaps || {};
          let changed = 0;
          for (const km of kms) {
            if (!km.package || !Array.isArray(km.mappings)) continue;
            if (cur[km.package] && cur[km.package].length) continue;  // 用户已自定义，跳过
            cur[km.package] = km.mappings;
            changed += 1;
          }
          if (changed) {
            store2.saveSettings({ engine: { keymaps: cur } });
            this.log(`keymap plugins applied: ${changed} 个应用`);
          }
        }
      } catch (e) {
        this.log(`keymap plugin merge failed: ${e.message}`);
      }

      return {
        resolved,
        rejected,
        effect: norm,
        host,
        errors: rejected.map((x) => ({
          file: x.file || '', id: x.id || '', code: x.code, message: x.message,
        })),
      };
    } catch (e) {
      this.log(`plugin load failed: ${e.message}`);
      return {
        resolved: { applied: [], skipped: [] },
        rejected: [],
        effect: require('./plugin-effect').emptyEffect(),
        host: null,
        errors: [{ file: '', message: e.message }],
      };
    }
  }

  /**
   * 插件目录被改动后热重载（安装 / 启停 / 删除）。
   *
   * 只重新解析插件并注入引擎，**不重启运行时** —— 用户装个插件不该
   * 把正在跑的应用停掉。新参数在下次启动引擎时生效（这是合理预期：
   * 插件改的就是启动参数）。
   */
  async reloadPlugins() {
    try {
      const p = this._loadPlugins();
      this.set(this.state, {
        plugins: {
          applied: p.resolved.applied,
          skipped: p.resolved.skipped.length,
          rejected: p.rejected,
          notes: (p.effect && p.effect.notes) || [],
        },
      });
      if (this.runtime && typeof this.runtime.setPluginEffect === 'function') {
        this.runtime.setPluginEffect({
          effect: p.effect,
          applied: p.resolved.applied,
          errors: p.errors,
          host: p.host,
        });
      }
      this.log(`plugins reloaded: applied=${p.resolved.applied.length} rejected=${p.rejected.length}`);
      return { ok: true, applied: p.resolved.applied.length };
    } catch (e) {
      this.log(`reloadPlugins failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  /** 按键映射改了之后热重载，不重启运行时 */
  async reloadKeymaps() {
    try {
      if (this.input) this.input.reload();
      return { ok: true };
    } catch (e) {
      this.log(`reloadKeymaps failed: ${e.message}`);
      return { ok: false, error: e.message };
    }
  }

  /** 组装本机画像（插件 match 的输入） */
  _collectHost() {
    const os = require('os');
    const host = {
      platform: process.platform,
      arch: process.arch,
      totalMB: Math.round(os.totalmem() / 1048576),
      cores: (os.cpus() || []).length || 1,
      cpuVendor: /amd/i.test((os.cpus()[0] || {}).model || '') ? 'authenticamd' : 'genuineintel',
      gpuVendor: 'unknown',
      gpuName: '',
      osBuild: Number((os.release() || '').split('.')[2] || 0),
      driverDate: '',
      accel: 'unknown',
      emulatorVersion: '',
      freeDiskMB: 0,
      sysimgApi: 0,
    };

    // 显卡厂商：必须真探测。写死 'unknown' 会让所有按 gpuVendor 匹配的
    // 插件永远不生效（实测踩过：AMD/Intel 补丁全部跳过）。
    try {
      const doctor = require('./doctor');
      host.gpuVendor = String(doctor.detectGpuVendor() || 'unknown').toLowerCase();
      host.freeDiskMB = doctor.freeDiskMB(store.DATA_DIR) || 0;
    } catch (_) { /* ignore */ }

    // 硬件加速类型：优先用引擎已探测的缓存（checkEnv 会填），
    // 没有就同步跑一次 emulator -accel-check。
    try {
      if (this._accelCache) {
        host.accel = String(this._accelCache.kind || 'none').toLowerCase();
      } else if (this.runtime && this.runtime.provisioner) {
        // 不阻塞：用已知的 emulator 版本 + 上次的探测结果
        const st = this.runtime.provisioner;
        if (st._adbCache || st._envCache) {
          host.accel = 'unknown';   // 交给下次 reloadPlugins 时修正
        }
      }
      if (this._emuVersion) host.emulatorVersion = this._emuVersion;
    } catch (_) { /* ignore */ }

    // 系统镜像 API（按已装镜像填，供 match.sysimgApi 使用）
    try {
      const info = this.runtime && this.runtime.provisioner
        ? this.runtime.provisioner.playImageInfo()
        : null;
      if (info && info.ok && info.api) host.sysimgApi = Number(info.api) || 0;
    } catch (_) { /* ignore */ }

    return host;
  }

  /** 把插件 effect 应用成一次性的启动覆盖（不改 settings.json） */
  _applyEffect(effect) {
    if (!effect) return;
    // 注意：这里改的是 store 返回的内存副本，不落盘。
    // 插件是「这台机器这次跑的参数」，不能变成用户的永久设置——
    // 否则换机器/换显卡后旧补丁会一直粘着，而用户根本不知道它存在。
    const s = store.getSettings();
    if (effect.memoryMB) s.engine.memoryMB = effect.memoryMB;
    if (effect.cores) s.engine.cores = effect.cores;
    if (effect.keepSnapshot !== null && effect.keepSnapshot !== undefined) {
      s.engine.keepSnapshot = effect.keepSnapshot;
    }
    if (effect.dataPartitionGB) s.engine.dataPartitionGB = effect.dataPartitionGB;
    if (effect.forceTcg === true) s.engine.forceTcg = true;
    if (effect.gpuMode) s.engine.gpuMode = effect.gpuMode;
  }

  // ---------------- 主流程 ----------------

  /**
   * @param {object} opts { launch?: string, apks?: string[] }
   */
  async start(opts = {}) {
    this._stopped = false;
    this._target = { launch: opts.launch || null, apks: opts.apks || [] };

    try {
      await this._phaseChecking();
      if (this._stopped) return;

      if (this.statusOnly) {
        this.set(STATE.READY, {
          stage: 'ready',
          message: '环境检查完成（--status 模式，未启动引擎）',
        });
        return;
      }

      await this._phaseStarting();
      if (this._stopped) return;

      await this._phaseWaitingAdb();
      if (this._stopped) return;

      await this._phaseBooting();
      if (this._stopped) return;

      await this._phaseReady();
    } catch (e) {
      // SetupRequired 不是故障：_phaseChecking 已经把状态设成 need-setup，
      // 这里必须原样抛给最外层，绝不能再覆盖成 error。
      if (e instanceof SetupRequired) throw e;
      this.log(`fatal: ${e && (e.stack || e.message)}`);
      this._fail(errorsFrom(e));
    }
  }

  // ---- 阶段 1：检查环境 ----
  async _phaseChecking() {
    this.set(STATE.CHECKING, { stage: 'checking', message: '正在检查运行环境…', detail: null });

    const result = await withTimeout(
      checklist.run(),
      TIMEOUT.checking,
      '环境检查超时',
    ).catch((e) => ({ items: [], blocking: [], ready: false, error: e }));

    this.set(STATE.CHECKING, {
      checks: result.items || [],
      message: result.ready ? '环境检查通过' : '有检查项未通过',
    });

    // 记下硬件加速状态：插件匹配要用（accel 是 match 的常用条件之一）。
    // checklist 已经把 emulator -accel-check 跑过了，直接取结果，不重复探测。
    try {
      const env = result.env;
      if (env && env.accel) {
        this._accelCache = {
          ok: !!env.accel.ok,
          kind: env.accel.ok ? (env.accel.kind || 'whpx') : 'none',
        };
      }
      if (env && env.emulator && env.emulator.version) {
        this._emuVersion = env.emulator.version;
      }
    } catch (_) { /* ignore */ }

    if (!result.ready) {
      const first = (result.blocking && result.blocking[0]) || null;
      // 「运行时组件缺失」和「权限/虚拟化不满足」是两种不同的事：
      // 前者程序能自己解决（下载），后者必须用户操作。
      // 状态页据此决定显示「开始准备」还是「修复步骤」。
      const fixable = isDeployFixable(first);
      this.set(STATE.NEED_SETUP, {
        stage: 'need-setup',
        message: first ? first.title : '需要先准备运行环境',
        detail: first && first.code
          ? errcodes.describe(first.code)
          : { code: 'UNKNOWN', title: '环境未就绪', hint: first ? first.detail : '' },
        canPrepare: fixable,
        prepareHint: fixable ? '程序可以自动下载并配置所需组件（约 1.5GB，只需一次）' : '',
      });
      throw new SetupRequired();
    }
  }

  // ---- 阶段 2：加载插件 + 启动引擎 ----
  async _phaseStarting() {
    this.set(STATE.STARTING, { stage: 'plugins', message: '正在加载适配插件…' });

    const p = this._loadPlugins();
    this.set(STATE.STARTING, {
      plugins: {
        applied: p.resolved.applied,
        skipped: p.resolved.skipped.length,
        rejected: p.rejected,
        notes: (p.effect && p.effect.notes) || [],
      },
    });
    this._applyEffect(p.effect);

    // 启动前做一次内存评估。
    //
    // 这一步能挡掉最常见的「卡到没法用」：整机内存已经被别的程序吃光，
    // 再开 Android 就会让 Windows 疯狂换页。与其等 90 秒开机后才发现卡，
    // 不如现在就告诉用户该关什么。
    try {
      const perf = require('./perf');
      const memMB = (store.getSettings().engine || {}).memoryMB || 2048;
      const chk = perf.checkBeforeBoot(memMB);
      if (chk.advice) {
        this.log(`memory ${chk.level}: free=${chk.snapshot.freeMB}MB need=${chk.needMB}MB after=${chk.afterMB}MB`);
        this.set(STATE.STARTING, { stage: 'engine', message: chk.advice });
      }
      this._memCheck = chk;
    } catch (_) { /* 内存模块出错不影响启动 */ }

    this.set(STATE.STARTING, { stage: 'engine', message: '正在启动 Android 引擎…（首次约 40~90 秒）' });

    const rt = this._ensureRuntime();

    // 把插件效果交给引擎。走这条路径的匹配用的是异步采到的完整画像
    // （显卡名、驱动日期），比 emulator 自己同步兜底解析更准。
    try {
      if (typeof rt.setPluginEffect === 'function') {
        rt.setPluginEffect({
          effect: p.effect,
          applied: p.resolved.applied,
          errors: p.errors,
          host: p.host,
        });
      }
    } catch (e) {
      this.log(`inject plugin effect failed: ${e.message}`);
    }

    // 窗口压制必须在 emulator spawn **之前**打开，否则 qemu 控制台与 netsimd
    // 的黑窗会先亮一下。这是原版踩过的坑，顺序不能反。
    const input = this._ensureInput();
    try {
      await input.arm();
    } catch (e) {
      this.log(`input arm failed: ${e.message}`);
    }

    const timeout = (p.effect && p.effect.bootTimeoutMs) || TIMEOUT.starting;

    const r = await withTimeout(
      rt.ensure({
        onLog: (m) => {
          this._bootLines.push(m);
          this.set(STATE.STARTING, { stage: 'engine', message: m });
        },
      }),
      timeout,
      '启动引擎超时',
    );

    if (!r || !r.ok) {
      const text = this._bootLines.join('\n');
      const d = (r && r.diagnosis) || errcodes.diagnose(text);
      const err = new Error((r && r.error) || d.title);
      err.zhlDetail = d;
      throw err;
    }

    this._rt = r;
  }

  // ---- 阶段 3：等待 adb ----
  async _phaseWaitingAdb() {
    this.set(STATE.WAITING_ADB, { stage: 'adb', message: '正在等待 adb 连接…' });

    const rt = this._ensureRuntime();
    const client = rt.client();

    const r = await withTimeout(
      rt.waitAndroidReady(client, TIMEOUT.waitingAdb, (m) => this.set(STATE.WAITING_ADB, { message: m })),
      TIMEOUT.waitingAdb,
      'adb 连接超时',
    ).catch((e) => ({ ok: false, error: e.message }));

    if (!r || !r.ok) {
      const d = errcodes.describe('E2501');
      const err = new Error((r && r.error) || d.title);
      err.zhlDetail = d;
      throw err;
    }
  }

  // ---- 阶段 4：等 Android 就绪 ----
  async _phaseBooting() {
    this.set(STATE.BOOTING, { stage: 'booting', message: 'Android 正在开机…' });
    // waitAndroidReady 内部已经等到 pm path android，这里只做一次确认
    const rt = this._ensureRuntime();
    const client = rt.client();
    const ok = await withTimeout(
      rt.waitAndroidReady(client, TIMEOUT.booting, (m) => this.set(STATE.BOOTING, { message: m })),
      TIMEOUT.booting,
      '开机超时',
    ).catch(() => ({ ok: false }));

    if (!ok || !ok.ok) {
      const text = this._bootLines.join('\n');
      const d = errcodes.diagnose(text);
      // 归因不到具体原因时报开机超时
      const final = d.code === 'UNKNOWN' ? errcodes.describe('E2303') : d;
      const err = new Error(final.title);
      err.zhlDetail = final;
      throw err;
    }
  }

  // ---- 阶段 5：就绪 + 执行目标动作 ----
  async _phaseReady() {
    this.set(STATE.READY, { stage: 'ready', message: 'Android 已就绪' });

    // 引擎起来了：窗口代理从「压制」切到「压住多余窗口 + 装钩子」。
    // 钩子装上后，右键/滚轮/按键映射才会真正生效。
    try {
      const input = this._ensureInput();
      input.bind();
      // 必须先预热：尺寸与前台包名要异步查 adb，而按键处理是同步路径。
      // 不预热的话，用户按下的第一个键要么用错分辨率、要么因拿不到包名被丢掉。
      const warm = await input.warmup().catch(() => null);
      if (warm) this.log(`input warmup size=${JSON.stringify(warm.size)} pkg=${warm.pkg || '(空)'}`);
      const h = await input.startHooks();
      this.log(`hooks ready ${JSON.stringify(h)}`);
    } catch (e) {
      this.log(`hooks failed: ${e.message}`);
    }

    // 运行时内存监测：掉到危险水位提醒一次（不自动处置）
    try {
      const perf = require('./perf');
      if (this._memMonitor) this._memMonitor.stop();
      this._memMonitor = perf.startMonitor({
        intervalMs: 60000,
        cooldownMs: 120000,
        onWarn: (w) => {
          this.log(`memory ${w.level}: ${w.snapshot.freeMB}MB free`);
          this.set(STATE.READY, { message: w.advice });
        },
      });
      this.log('memory monitor started');
    } catch (_) { /* ignore */ }

    // 拖入 / 命令行带的 APK 先装
    for (const apk of this._target.apks) {
      // eslint-disable-next-line no-await-in-loop
      await this.installApk(apk);
    }

    // --launch 最后执行，保证它在前台
    if (this._target.launch) {
      await this.launch(this._target.launch);
    }
  }

  /**
   * 设置单项字段（状态页需要 canPrepare 这类附加信息）。
   * set() 的 patch 只认白名单字段，这里补一个通用的。
   */
  _patch(extra) {
    Object.assign(this._extra || (this._extra = {}), extra);
    this.set(this.state, {});
  }

  // ---------------- 对外动作 ----------------

  /** 准备运行时（首次 / 修复缺失组件）。用户点「开始准备」时调用。 */
  async prepare() {
    if (this._busy) return { ok: false, error: '正在忙' };
    this._busy = true;
    try {
      this.log('prepare runtime requested');
      this.set(STATE.STARTING, {
        stage: 'deploy',
        message: '正在准备运行时…',
        detail: null,
        canPrepare: false,
      });

      const { deploy } = require('./deploy');
      const r = await deploy({
        appRoot: this.appRoot,
        onLog: (m) => this.log(m),
        onProgress: (p) => {
          this.set(STATE.STARTING, {
            stage: 'deploy',
            message: p.message || '正在准备运行时…',
            progress: p.percent != null ? p.percent : undefined,
          });
        },
        force: true,   // 用户手动触发，忽略冷却
      });

      if (!r.ok) {
        // 部署失败要给出**具体**错误码，不能一律 UNKNOWN——
        // 用户拿到「未知错误」等于没拿到任何信息，也没法据此写插件。
        let detail;
        if (r.skipped === 'cooldown') {
          detail = {
            code: 'E2403',
            title: '下载失败后的冷却期',
            hint: `上次下载失败，${r.cooldownMinutes || 30} 分钟内不会自动重试。`
              + '确认网络正常后可以点「重试」立即重新开始。',
          };
        } else {
          const d = errcodes.diagnose(r.error || '');
          detail = d.code === 'UNKNOWN'
            ? {
              code: 'E2402',
              title: '运行时准备失败',
              hint: (r.error ? `${r.error}\n\n` : '')
                + '常见原因：网络中断、磁盘空间不足、杀毒软件拦截了下载的组件。'
                + '重试通常能解决；若反复失败，请把日志发给开发者。',
            }
            : d;
        }
        const err = new Error(r.error || detail.title);
        err.zhlDetail = detail;
        throw err;
      }

      // 准备好之后立刻重走一遍完整链路
      this._busy = false;
      return await this.retry();
    } catch (e) {
      this._fail(e.zhlDetail || errcodes.diagnose(e.message));
      return { ok: false, error: e.message };
    } finally {
      this._busy = false;
    }
  }

  /** 重试：从检查环境重来。已下载的运行时不会重复下载。 */
  async retry() {
    if (this._busy) return { ok: false, error: '正在忙' };
    this._busy = true;
    try {
      this.log('retry requested');
      // 出错后运行时可能已经死了，先清掉引用让它重建
      await this._safeStop();
      this._bootLines = [];
      this.runtime = null;
      this.installer = null;
      await this.start(this._target || {});
      return { ok: true };
    } finally {
      this._busy = false;
    }
  }

  async stop() {
    this._stopped = true;
    this.set(STATE.STOPPING, { stage: 'stopping', message: '正在停止引擎…' });
    await this._safeStop();
    this.set(STATE.IDLE, { stage: 'idle', message: '已停止', detail: null });
    return { ok: true };
  }

  async restart() {
    await this.stop();
    this._stopped = false;
    return this.start(this._target || {});
  }

  async _safeStop() {
    try {
      if (this._memMonitor) { this._memMonitor.stop(); this._memMonitor = null; }
    } catch (_) { /* ignore */ }
    try {
      if (this.input) await this.input.stopHooks();
    } catch (_) { /* ignore */ }
    try {
      if (this.runtime) await this.runtime.stop({ graceful: true });
    } catch (e) {
      this.log(`stop failed: ${e.message}`);
    }
  }

  /** 安装 APK（拖入 / 命令行 / 选择文件都走这里） */
  async installApk(filePath) {
    if (!this.installer) this._ensureRuntime();
    const prev = { state: this.state, stage: this.stage, message: this.message };

    this.set(STATE.INSTALLING, {
      stage: 'installing',
      message: `正在安装 ${path.basename(filePath)}…`,
      detail: null,
    });

    let r;
    try {
      r = await this.installer.install(filePath, {
        onStage: (stage, message) => this.set(STATE.INSTALLING, { stage, message }),
        onProgress: (pct) => this.set(STATE.INSTALLING, { progress: pct }),
      });
    } catch (e) {
      r = { ok: false, code: 'UNKNOWN', detail: errcodes.describe('UNKNOWN'), message: e.message };
    }

    if (r.ok) {
      this.set(STATE.READY, {
        stage: 'ready',
        message: `${r.label || r.package} 已安装`,
        detail: null,
      });
    } else {
      this.set(STATE.ERROR, {
        stage: 'install',
        message: r.message || '安装失败',
        detail: r.detail || errcodes.describe(r.code || 'UNKNOWN'),
      });
    }
    return r;
  }

  /** 拉起指定应用 */
  async launch(pkg) {
    this.set(STATE.LAUNCHING, { stage: 'launch', message: `正在启动 ${pkg}…`, detail: null });
    try {
      const rt = this._ensureRuntime();
      const client = rt.client();

      const installed = await this.installer.isLaunchable(client, pkg).catch(() => false);
      if (!installed) {
        const d = errcodes.describe('E2601');
        this.set(STATE.ERROR, { stage: 'launch', message: `${pkg} 还没安装`, detail: d });
        return { ok: false, code: 'E2601', detail: d };
      }

      const app = store.getApp(pkg);
      await client.startApp(pkg, app && app.activity, { freeform: false, forceStop: false });
      // 立刻告诉输入桥「现在前台是哪个应用」，比等它的 dumpsys 轮询更即时。
      // 只是优化路径：没这一步它也会自己查出来。
      try {
        if (this.input) this.input.setCurrentPkg(pkg);
      } catch (_) { /* ignore */ }
      this.set(STATE.READY, { stage: 'ready', message: `${(app && app.label) || pkg} 已启动` });
      return { ok: true };
    } catch (e) {
      const d = errcodes.diagnose(e.message);
      const final = d.code === 'UNKNOWN' ? errcodes.describe('E2602') : d;
      this.set(STATE.ERROR, { stage: 'launch', message: e.message, detail: final });
      return { ok: false, code: final.code, detail: final };
    }
  }

  // ---------------- 失败处理 ----------------

  _fail(detail) {
    this.set(STATE.ERROR, {
      stage: this.stage || 'error',
      message: detail.title || '启动失败',
      detail,
    });
  }
}

/** 环境未通过时用的控制流信号，不是真错误 */
class SetupRequired extends Error {
  constructor() { super('setup required'); this.name = 'SetupRequired'; }
}

/**
 * 这一项检查失败，程序能不能自己修好？
 * 能自动修的只有「缺组件」（下载即可）；权限/虚拟化/BIOS 都必须用户动手。
 */
function isDeployFixable(item) {
  if (!item) return false;
  const KEY = ['runtime', 'image', 'extract'];
  if (KEY.includes(item.key)) return true;
  const CODE = ['E2402', 'E2301'];
  return CODE.includes(item.code);
}

function errorsFrom(e) {
  if (e instanceof SetupRequired) {
    // _phaseChecking 已经把状态设成 NEED_SETUP 了，不要覆盖成 error
    const err = new Error('setup required');
    err.__setup = true;
    return { code: 'NEED_SETUP', title: '', hint: '' };
  }
  if (e && e.zhlDetail) return e.zhlDetail;
  return errcodes.diagnose(e && (e.stack || e.message));
}

/**
 * 带超时的等待。超时抛错，由上层归因。
 * 注意要清理定时器，否则进程会被吊住。
 */
function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(label || `超时（${ms}ms）`)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 供 main.js 使用的工厂 */
function bootstrap(opts) {
  const b = new Bootstrap(opts);
  // 状态机自己也要能被 main.js 统一处理：SetupRequired 不应该冒到最外层
  const origStart = b.start.bind(b);
  b.start = async (o) => {
    try {
      await origStart(o);
    } catch (e) {
      // _phaseChecking 抛的 SetupRequired 已经设置过 NEED_SETUP，这里吞掉
      if (!(e instanceof SetupRequired)) throw e;
    }
  };
  return b;
}

module.exports = { bootstrap, Bootstrap, STATE, TIMEOUT, SetupRequired, withTimeout, isDeployFixable };