'use strict';
/**
 * zhulightApk 主进程
 *
 * 职责边界（刻意收窄）：
 *   - 单实例与命令行分发
 *   - 状态页窗口（启动期间显示，就绪后隐藏到托盘）
 *   - 托盘
 *   - 把 bootstrap 状态机的状态转发给状态页
 *
 * 不负责：应用管理、完整设置页、应用级窗口、在线更新。
 * 画面由模拟器自己的原生窗口承载，壳层不碰。
 */

const {
  app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, dialog,
} = require('electron');
const fs = require('fs');
const path = require('path');

const store = require('./core/store');
const { bootstrap, STATE } = require('./core/bootstrap');
const { describe: describeError } = require('./core/errcodes');

const APP_ROOT = path.join(__dirname, '..');
/** 便携包根（开发模式下 = app 源码根）。卸载删的是它，数据也在它下面。 */
const INSTALL_ROOT = store.INSTALL_ROOT;
const IS_DEV = process.argv.includes('--dev');
const LOGO_DIR = path.join(__dirname, 'ui', 'assets');

// ---------------- 便携：Electron 自己的 profile 也关进便携包 ----------------
// 不设的话 Chromium 会把 Cache / Local Storage / Crashpad 写进
// %APPDATA%\zhulightapk —— 数据就出包了，「整个文件夹搬走就是全部」也不成立。
// setPath 必须在 app ready 之前调用。
try {
  if (store.PORTABLE) {
    app.setPath('userData', path.join(store.DATA_DIR, 'electron'));
    app.setPath('crashDumps', path.join(store.DATA_DIR, 'crash'));
    app.setAppLogsPath(path.join(store.DATA_DIR, 'logs'));
  }
} catch (e) {
  // 路径不可写时沿用 Electron 默认，不影响主流程（数据会落在默认位置）
  try { console.error('setPath failed:', e.message); } catch (_) { /* ignore */ }
}

// 壳层画面只有一页状态界面。共用模拟器子窗口时 Chromium 的
// DirectComposition 图层会盖住嵌入的子窗口，所以统一走软件合成。
// 一页状态界面用软件渲染没有任何可感知的开销。
if (process.env.ZHULIGHTAPK_HWACCEL !== '1') app.disableHardwareAcceleration();

// ---------------- 日志 ----------------

function appLog(line) {
  try {
    const dir = path.join(store.DATA_DIR, 'logs');
    const limit = 2048;
    require('./core/logfile').append(
      path.join(dir, 'app.log'),
      `${new Date().toISOString()} ${line}`,
      limit,
    );
  } catch (_) { /* 日志失败不能影响主流程 */ }
}

process.on('uncaughtException', (e) => appLog(`UNCAUGHT ${e && (e.stack || e.message)}`));
process.on('unhandledRejection', (e) => appLog(`REJECT ${e && (e.stack || e.message || e)}`));
process.on('exit', (code) => appLog(`process exit code=${code}`));

// ---------------- 图标 ----------------

function loadIcon(size) {
  const file = path.join(LOGO_DIR, size && size <= 32 ? 'logo-32.png' : 'logo.png');
  try {
    if (fs.existsSync(file)) {
      const img = nativeImage.createFromPath(file);
      return size ? img.resize({ width: size, height: size, quality: 'best' }) : img;
    }
  } catch (_) { /* 落到空图标 */ }
  return nativeImage.createEmpty();
}

function loadTrayIcon() {
  for (const name of ['tray-16.png', 'logo-32.png']) {
    try {
      const p = path.join(LOGO_DIR, name);
      if (fs.existsSync(p)) return nativeImage.createFromPath(p);
    } catch (_) { /* 试下一个 */ }
  }
  return nativeImage.createEmpty();
}

// ---------------- 命令行 ----------------

/**
 * 只认四种输入：无参数 / --launch <pkg> / <apk 路径> / --status|--stop|--diagnose。
 * Electron 会往 argv 里塞自己的开关，包名用正则从后续参数里捞，不按位置取。
 */
function parseArgs(argv) {
  const args = argv.slice(IS_DEV ? 2 : 1).filter((a) => !a.startsWith('--allow-file-access'));
  const out = { apks: [], launch: null, statusOnly: false, stop: false, diagnose: false, uninstall: false, purge: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--status') out.statusOnly = true;
    else if (a === '--stop') out.stop = true;
    else if (a === '--diagnose') out.diagnose = true;
    else if (a === '--uninstall') out.uninstall = true;
    else if (a === '--purge') out.purge = true;
    else if (a === '--launch') {
      const v = args.slice(i + 1).find((x) => x && /^[a-zA-Z][\w]*(\.[\w]+)+$/.test(x));
      if (v) out.launch = v;
    } else if (/\.(apk|xapk|apks)$/i.test(a) && !a.startsWith('--')) {
      out.apks.push(a);
    }
  }
  return out;
}

// ---------------- 窗口 ----------------

let mainWindow = null;
let tray = null;
let quitting = false;
let engine = null;          // bootstrap 返回的控制器
let lastSnapshot = { state: STATE.IDLE, stage: '', message: '', detail: null };
let readyNotified = false;   // 就绪通知只弹一次
let keymapWin = null;        // 按键映射编辑窗口（独立，按需打开）

function createWindow({ show = true } = {}) {
  mainWindow = new BrowserWindow({
    width: 760,
    height: 620,
    minWidth: 640,
    minHeight: 520,
    show: false,
    backgroundColor: '#0e1116',
    frame: false,
    title: 'zhulightApk',
    icon: loadIcon(256),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'ui', 'status.html'));
  if (show) mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('file://')) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // 关窗口 = 隐藏。引擎还在跑，直接销毁窗口会让用户失去唯一的观察入口。
  mainWindow.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    mainWindow.hide();
    notify('zhulightApk 仍在后台运行', '点托盘图标可重新打开；右键托盘可退出。');
  });

  if (IS_DEV) mainWindow.webContents.openDevTools({ mode: 'detach' });
  return mainWindow;
}

function showWindow() {
  if (!mainWindow) createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * 打开按键映射编辑器。
 *
 * 独立窗口而不是内嵌在状态页里：编辑映射时用户需要对照 Android 画面，
 * 两个窗口并排看比挤在一页里清楚得多。
 */
function openKeymapEditor() {
  if (keymapWin && !keymapWin.isDestroyed()) {
    keymapWin.show();
    keymapWin.focus();
    return keymapWin;
  }
  keymapWin = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    show: false,
    backgroundColor: '#0e1116',
    frame: false,
    title: '按键映射',
    icon: loadIcon(256),
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'keymap-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  keymapWin.loadFile(path.join(__dirname, 'ui', 'keymap.html'));
  keymapWin.once('ready-to-show', () => keymapWin.show());
  keymapWin.on('closed', () => { keymapWin = null; });
  return keymapWin;
}

function notify(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (_) { /* 通知失败不影响主流程 */ }
}

function send(channel, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  } catch (_) { /* 窗口可能已关 */ }
}

/** 状态变化统一从这里出去：窗口 + 托盘 + 日志 */
function onState(snap) {
  lastSnapshot = snap;
  send('state', snap);
  updateTray();
  appLog(`state=${snap.state} stage=${snap.stage} ${snap.message || ''}`);
  if (snap.detail && snap.detail.code) {
    // 注意：need-setup 也带 detail.code，但它不是故障（只是缺前置条件），
    // 日志里要区分清楚，否则排障时会把「等用户装运行时」误读成「出错了」。
    const tag = snap.state === STATE.ERROR ? 'error' : 'setup';
    appLog(`${tag} ${snap.detail.code} ${snap.detail.title || ''}`);
  }

  // 就绪时给一次提示，然后**不自动隐藏**状态页。
  //
  // 之前这里会在就绪 1.2 秒后 mainWindow.hide()，想法是「用户要的是 Android
  // 桌面，不是状态页」。但状态页还承担两个职责：拖入 APK 安装、停止引擎。
  // 把它藏掉等于把这两个入口一起藏了 —— 实测用户第一反应就是
  // 「APK 拖不进去」「关不掉模拟器」。
  //
  // 现在：就绪后窗口留在原地（用户自己关它才隐藏），托盘照常可打开。
  if (snap.state === STATE.READY && !readyNotified) {
    readyNotified = true;
    notify('Android 已就绪', '把 APK 拖进状态页即可安装；关掉状态页不影响模拟器运行。');
  }
}

// ---------------- 托盘 ----------------

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const st = lastSnapshot.state;
  const label = {
    [STATE.IDLE]: '未启动',
    [STATE.CHECKING]: '检查环境',
    [STATE.NEED_SETUP]: '需要准备',
    [STATE.STARTING]: '启动引擎',
    [STATE.WAITING_ADB]: '等待连接',
    [STATE.BOOTING]: '正在开机',
    [STATE.READY]: '已就绪',
    [STATE.INSTALLING]: '安装中',
    [STATE.LAUNCHING]: '启动应用',
    [STATE.ERROR]: '出错',
    [STATE.STOPPING]: '停止中',
  }[st] || st;
  tray.setToolTip(`zhulightApk — ${label}`);

  const busy = [STATE.CHECKING, STATE.STARTING, STATE.WAITING_ADB,
    STATE.BOOTING, STATE.INSTALLING, STATE.LAUNCHING].includes(st);

  const menu = Menu.buildFromTemplate([
    { label: `状态：${label}`, enabled: false },
    { type: 'separator' },
    { label: '打开状态页', click: () => showWindow() },
    {
      label: '重新启动引擎',
      enabled: !busy,
      click: () => { engine?.restart().catch(() => {}); },
    },
    {
      label: '停止引擎',
      enabled: st !== STATE.IDLE && !busy,
      click: () => { engine?.stop().catch(() => {}); },
    },
    { type: 'separator' },
    { label: '打开日志目录', click: () => shell.openPath(path.join(store.DATA_DIR, 'logs')) },
    { label: '打开插件目录', click: () => shell.openPath(path.join(APP_ROOT, 'plugins')) },
    { type: 'separator' },
    {
      label: '退出',
      click: () => { quitting = true; app.quit(); },
    },
  ]);
  tray.setContextMenu(menu);
}

function buildTray() {
  try {
    tray = new Tray(loadTrayIcon());
  } catch (e) {
    appLog(`tray failed: ${e.message}`);
    return;
  }
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  updateTray();
}

// ---------------- IPC ----------------

function registerIpc() {
  ipcMain.handle('state:current', () => lastSnapshot);

  ipcMain.handle('action:retry', async () => {
    if (!engine) return { ok: false };
    await engine.retry();
    return { ok: true };
  });

  ipcMain.handle('action:restart', async () => {
    if (!engine) return { ok: false };
    await engine.restart();
    return { ok: true };
  });

  ipcMain.handle('action:prepare', async () => {
    if (!engine) return { ok: false };
    const r = await engine.prepare();
    return r || { ok: true };
  });

  ipcMain.handle('action:stop', async () => {
    if (!engine) return { ok: false };
    await engine.stop();
    return { ok: true };
  });

  ipcMain.handle('action:openLog', () => {
    const dir = path.join(store.DATA_DIR, 'logs');
    const file = path.join(dir, 'app.log');
    if (fs.existsSync(file)) shell.openPath(file);
    else shell.openPath(dir);
    return { ok: true, path: file };
  });

  // ---------------- 卸载 ----------------

  ipcMain.handle('uninstall:scan', () => {
    try {
      const un = require('./core/uninstall');
      return { ok: true, ...un.scan(INSTALL_ROOT) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('uninstall:run', async (_e, _purgeData) => {
    try {
      const un = require('./core/uninstall');
      // 用户明确要求「不要保留」：卸载就是删光一切（程序 + 数据 + 运行时 + 旧版残留）。
      // 这个动作不可撤销，所以先确认一次。
      const r = await dialog.showMessageBox(mainWindow || undefined, {
        type: 'warning',
        title: '确认卸载',
        message: '将删除整个便携包：程序、Android 数据、运行时、设置一并清除',
        detail: `数据目录就在包里（${store.DATA_DIR}），删除程序 = 连数据一起删。\n`
          + '这一步不可撤销，删除后需要重新下载约 1.5GB 运行时才能再用。',
        buttons: ['确认卸载', '取消'],
        defaultId: 1,
        cancelId: 1,
      });
      if (r.response !== 0) return { ok: false, canceled: true };

      const res = await un.uninstall({ appRoot: INSTALL_ROOT, purgeData: true });
      if (res.ok) {
        // 主进程马上退出，把删除交给后台 bat
        quitting = true;
        setTimeout(() => app.quit(), 600);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---------------- 性能 / 内存 ----------------

  ipcMain.handle('perf:status', async () => {
    try {
      const perf = require('./core/perf');
      const s = perf.snapshot();
      const top = await perf.topConsumers(5).catch(() => []);
      const memMB = (store.getSettings().engine || {}).memoryMB || 2048;
      const chk = perf.checkBeforeBoot(memMB);
      return {
        ok: true,
        snapshot: s,
        top,
        check: chk,
        priority: (store.getSettings().engine || {}).priorityMode || 'balanced',
        resourceMode: (store.getSettings().engine || {}).resourceMode || 'balanced',
        liteMode: (store.getSettings().engine || {}).liteMode !== false,
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('perf:setMode', (_e, mode) => {
    // save=省资源 | balanced=均衡 | smooth=流畅
    try {
      const preset = {
        save:     { liteMode: true,  priorityMode: 'balanced', resourceMode: 'save' },
        balanced: { liteMode: true,  priorityMode: 'balanced', resourceMode: 'balanced' },
        smooth:   { liteMode: false, priorityMode: 'performance', resourceMode: 'smooth' },
      }[mode] || null;
      if (!preset) return { ok: false, error: '未知模式' };
      store.saveSettings({ engine: preset });
      return { ok: true, needRestart: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // ---------------- 硬件（摄像头 / 蓝牙 / 方向） ----------------

  ipcMain.handle('hw:probe', async () => {
    try {
      const hw = require('./core/hardware');
      const emu = engine && engine.runtime
        ? engine.runtime.provisioner.paths().emulatorExe
        : '';
      return { ok: true, ...(await hw.probe(emu)) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('hw:setCamera', (_e, mode, device, facing) => {
    try {
      store.saveSettings({ engine: {
        camera: String(mode || 'emulated'),
        cameraDevice: String(device || 'webcam0'),
        cameraFacing: String(facing || 'back'),
      } });
      return { ok: true, needRestart: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('hw:setOrientation', (_e, mode) => {
    try {
      store.saveSettings({ display: {
        orientationMode: String(mode || 'portrait'),
        landscape: mode === 'landscape',
      } });
      return { ok: true, needRestart: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------- 按键映射 ----------------

  ipcMain.handle('action:openKeymap', () => {
    openKeymapEditor();
    return { ok: true };
  });

  ipcMain.on('keymap:close', () => {
    if (keymapWin && !keymapWin.isDestroyed()) keymapWin.close();
  });

  ipcMain.handle('keymap:choices', () => {
    const ks = require('./core/keymap-store');
    return { keys: ks.KEY_CHOICES, keyevents: ks.KEYEVENTS, actions: ks.ACTIONS };
  });

  ipcMain.handle('keymap:list', () => {
    try {
      return { ok: true, apps: require('./core/keymap-store').list() };
    } catch (e) {
      return { ok: false, error: e.message, apps: [] };
    }
  });

  ipcMain.handle('keymap:installed', async () => {
    if (!engine) return { ok: false, apps: [] };
    try {
      const rt = engine.runtime;
      if (!rt) return { ok: false, apps: [] };
      const apps = await require('./core/keymap-store').listInstalled(rt.client());
      return { ok: true, apps };
    } catch (e) {
      return { ok: false, error: e.message, apps: [] };
    }
  });

  ipcMain.handle('keymap:get', (_e, pkg) => {
    try { return { ok: true, mappings: require('./core/keymap-store').get(pkg) }; }
    catch (e) { return { ok: false, error: e.message, mappings: [] }; }
  });

  ipcMain.handle('keymap:set', (_e, pkg, mappings) => {
    try {
      const r = require('./core/keymap-store').set(pkg, mappings);
      // 立即让运行时生效：改了映射不该要求重启
      if (r.ok && engine) engine.reloadKeymaps().catch(() => {});
      return r;
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('keymap:remove', (_e, pkg) => {
    try {
      const r = require('./core/keymap-store').remove(pkg);
      if (r.ok && engine) engine.reloadKeymaps().catch(() => {});
      return r;
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('keymap:screenshot', async () => {
    if (!engine || !engine.runtime) return { ok: false, error: '引擎未运行' };
    try {
      return await require('./core/keymap-store').screenshot(engine.runtime.client());
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------- 插件管理 ----------------

  ipcMain.handle('plugins:list', () => {
    try {
      const pm = require('./core/plugin-manager');
      const pe = require('./core/plugin-effect');
      const host = engine ? (engine.lastHost || pe.buildHost({})) : pe.buildHost({});
      return { ok: true, plugins: pm.list(APP_ROOT, host), paths: pm.paths(APP_ROOT) };
    } catch (e) {
      return { ok: false, error: e.message, plugins: [] };
    }
  });

  ipcMain.handle('plugins:install', async (_e, payload) => {
    try {
      const pm = require('./core/plugin-manager');
      const r = pm.install(APP_ROOT, payload);
      // 装好后立刻重载，状态页不用重启就能看到
      if (r.ok && engine) engine.reloadPlugins().catch(() => {});
      return r;
    } catch (e) {
      return { ok: false, errors: [{ code: 'E3001', message: e.message }] };
    }
  });

  ipcMain.handle('plugins:restoreBuiltin', async () => {
    try {
      const pm = require('./core/plugin-manager');
      const r = pm.restoreBuiltin(APP_ROOT);
      if (r.ok && r.restored.length && engine) engine.reloadPlugins().catch(() => {});
      return r;
    } catch (e) {
      return { ok: false, error: e.message, restored: [] };
    }
  });

  ipcMain.handle('plugins:setEnabled', async (_e, id, on) => {
    try {
      const pm = require('./core/plugin-manager');
      const r = pm.setEnabled(APP_ROOT, id, on);
      if (r.ok && engine) engine.reloadPlugins().catch(() => {});
      return r;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('plugins:remove', async (_e, id) => {
    try {
      const pm = require('./core/plugin-manager');
      const r = pm.remove(APP_ROOT, id);
      if (r.ok && engine) engine.reloadPlugins().catch(() => {});
      return r;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('plugins:saveDropped', async (_e, name, buffer) => {
    try {
      const text = Buffer.from(buffer).toString('utf8');
      const pm = require('./core/plugin-manager');
      const r = pm.install(APP_ROOT, text);
      if (r.ok && engine) engine.reloadPlugins().catch(() => {});
      return { ...r, fileName: name };
    } catch (e) {
      return { ok: false, errors: [{ code: 'E3001', message: e.message }] };
    }
  });

  ipcMain.handle('action:openPluginDir', () => {
    shell.openPath(path.join(APP_ROOT, 'plugins'));
    return { ok: true };
  });

  ipcMain.handle('action:copyDiagnostics', async () => {
    const text = buildDiagnostics();
    const { clipboard } = require('electron');
    clipboard.writeText(text);
    return { ok: true, length: text.length };
  });

  ipcMain.handle('action:installApk', async (_e, filePath) => {
    if (!engine) return { ok: false, error: '引擎未初始化' };
    return engine.installApk(filePath);
  });

  /**
   * 接收渲染层拖进来的文件内容，落盘后安装。
   *
   * 为什么走这条路：Electron 32 移除了 File.path，33 又没有 webUtils
   * （实测 undefined），渲染层拿不到真实路径。只能把内容传过来自己写。
   */
  ipcMain.handle('action:saveDroppedFile', async (_e, name, buffer) => {
    if (!engine) return { ok: false, error: '引擎未初始化' };
    try {
      const base = String(name || 'drop.apk').replace(/[\\/:*?"<>|]/g, '_');
      if (!/\.(apk|xapk|apks)$/i.test(base)) {
        return { ok: false, error: '不是 APK 文件' };
      }
      const dir = path.join(store.DATA_DIR, 'incoming');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${Date.now()}-${base}`);
      fs.writeFileSync(target, Buffer.from(buffer));
      appLog(`dropped file saved: ${target} (${(fs.statSync(target).size / 1048576).toFixed(1)}MB)`);
      const r = await engine.installApk(target);
      // 装完删掉临时文件（apks/ 里已经有一份缓存了）
      try { fs.rmSync(target, { force: true }); } catch (_) { /* ignore */ }
      return r;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('app:version', () => app.getVersion());

  ipcMain.handle('action:pickApk', async () => {
    const r = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '选择 APK',
      filters: [{ name: 'Android 应用', extensions: ['apk', 'xapk', 'apks'] }],
      properties: ['openFile', 'multiSelections'],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
    const results = [];
    for (const p of r.filePaths) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await engine.installApk(p).catch((e) => ({ ok: false, error: e.message })));
    }
    return { ok: true, results };
  });

  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:close', () => mainWindow?.hide());
  ipcMain.on('drag:apk', (_e, files) => {
    if (!engine || !Array.isArray(files)) return;
    for (const f of files) {
      if (/\.(apk|xapk|apks)$/i.test(f)) engine.installApk(f).catch(() => {});
    }
  });
}

/** 诊断文本：用户把这段贴给 AI 就能写插件，这是排障的主通道 */
function buildDiagnostics() {
  const lines = [];
  lines.push('=== zhulightApk 诊断 ===');
  lines.push(`时间：${new Date().toLocaleString()}`);
  lines.push(`版本：${app.getVersion()}`);
  lines.push(`状态：${lastSnapshot.state} / ${lastSnapshot.stage}`);
  if (lastSnapshot.detail) {
    lines.push(`错误：${lastSnapshot.detail.code} ${lastSnapshot.detail.title || ''}`);
    if (lastSnapshot.detail.hint) lines.push(`建议：${lastSnapshot.detail.hint}`);
  }
  lines.push('');
  lines.push('--- 本机 ---');
  try {
    const os = require('os');
    lines.push(`系统：${process.platform} ${process.arch} build=${os.release()}`);
    lines.push(`内存：${Math.round(os.totalmem() / 1048576)} MB`);
    lines.push(`核心：${os.cpus().length}`);
    lines.push(`CPU：${(os.cpus()[0] || {}).model || ''}`);
  } catch (_) { /* ignore */ }
  lines.push('');
  lines.push('--- 数据目录 ---');
  lines.push(`模式：${store.PORTABLE ? '便携（数据在程序目录内）' : '用户目录（%APPDATA%）'}`);
  if (store.DATA_FALLBACK_REASON) lines.push(`回退原因：${store.DATA_FALLBACK_REASON}`);
  lines.push(`程序根：${INSTALL_ROOT}`);
  lines.push(`数据根：${store.DATA_DIR}`);
  if (store.LEGACY_DATA_DIR !== store.DATA_DIR) lines.push(`旧版残留：${store.LEGACY_DATA_DIR}`);
  lines.push('');
  lines.push('--- 生效的插件 ---');
  try {
    const file = path.join(store.DATA_DIR, 'logs', 'applied.json');
    if (fs.existsSync(file)) lines.push(fs.readFileSync(file, 'utf8'));
    else lines.push('（无记录）');
  } catch (_) { lines.push('（读取失败）'); }
  return lines.join('\n');
}

// ---------------- 生命周期 ----------------

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_evt, argv) => {
    const args = parseArgs(argv);
    if (args.launch) { engine?.launch(args.launch).catch(() => {}); return; }
    if (args.apks.length) {
      for (const p of args.apks) engine?.installApk(p).catch(() => {});
      return;
    }
    showWindow();
  });

  app.whenReady().then(async () => {
    // 旧版数据一次性搬进便携包（只搬一次；便携数据已存在就不动）
    try {
      const mig = store.migrateLegacyData((m) => appLog(m));
      if (mig.migrated) {
        appLog(`便携化迁移完成：${mig.moved} 项 / ${((mig.bytes || 0) / 1048576).toFixed(1)}MB`
          + (mig.failed && mig.failed.length ? `，${mig.failed.length} 项未搬` : ''));
      } else if (mig.reason) {
        appLog(`便携化迁移跳过：${mig.reason}`);
      }
    } catch (e) {
      appLog(`便携化迁移失败：${e.message}`);
    }

    store.ensureDirs();
    appLog(`start v${app.getVersion()} data=${store.DATA_DIR}`
      + ` portable=${store.PORTABLE ? 1 : 0} pid=${process.pid}`);

    registerIpc();
    buildTray();

    const args = parseArgs(process.argv);

    if (args.stop) {
      // --stop 只停引擎，不开窗口
      quitting = true;
      try {
        const rt = require('./core/engine');
        await new (rt.Runtime)(APP_ROOT).stop({ graceful: true });
      } catch (e) { appLog(`stop failed: ${e.message}`); }
      app.quit();
      return;
    }

    if (args.uninstall) {
      // 命令行卸载：不开窗口，直接干活。
      // 「不要保留」：一律删光 —— 程序 + 数据 + 运行时 + 旧版 %APPDATA% 残留。
      quitting = true;
      try {
        const un = require('./core/uninstall');
        const info = un.scan(INSTALL_ROOT);
        console.log('');
        console.log('zhulightApk 卸载');
        console.log('  程序目录：' + INSTALL_ROOT);
        console.log('  数据目录：' + info.dataDir + (info.insideApp ? '（在程序目录内，随包删除）' : ''));
        console.log('  将释放：' + ((info.appBytes + info.dataBytes + info.legacyBytes) / 1048576).toFixed(1) + ' MB');
        if (info.legacyBytes > 0) {
          console.log('  另有旧版残留：' + (info.legacyBytes / 1048576).toFixed(1) + ' MB（' + info.legacyDir + '）');
        }
        console.log('');
        const r = await un.uninstall({ appRoot: INSTALL_ROOT, purgeData: true });
        if (r.ok) {
          console.log('卸载脚本已启动，窗口马上关闭。');
          if (r.killed && r.killed.failed && r.killed.failed.length) {
            console.log('注意：这些进程没能结束（需要重启后清理）：' + r.killed.failed.join(', '));
          }
        } else {
          console.error('卸载失败：' + r.error);
        }
      } catch (e) {
        console.error('卸载失败：' + e.message);
      }
      app.quit();
      return;
    }

    if (args.diagnose) {
      const text = buildDiagnostics();
      const file = path.join(store.DATA_DIR, 'logs',
        `diagnostic-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
      try { fs.writeFileSync(file, text, 'utf8'); } catch (_) { /* ignore */ }
      console.log(text);
      console.log(`\n报告已写入：${file}`);
      quitting = true;
      app.quit();
      return;
    }

    createWindow({ show: true });

    engine = bootstrap({
      appRoot: APP_ROOT,
      onState,
      log: appLog,
      statusOnly: args.statusOnly,
    });

    // 三种入口共用一个状态机：无参数只是不传 launch/install
    engine.start({
      launch: args.launch,
      apks: args.apks,
    }).catch((e) => appLog(`bootstrap failed: ${e && (e.stack || e.message)}`));
  });

  app.on('window-all-closed', () => { /* 托盘常驻，不退出 */ });

  app.on('before-quit', async () => {
    quitting = true;
    appLog('before-quit');
  });
}
