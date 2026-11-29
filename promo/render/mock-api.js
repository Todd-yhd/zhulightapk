/*
 * 真实状态页渲染器 —— 只做一件事：给真实 status.html 注入一个 window.zhl 适配层。
 *
 * UI（status.html / status.css / status.js）是从 app/src/ui 原样复制过来的源码原件，
 * 没有改动一个像素。这里提供的状态快照全部是**真实运行 zhulightApk 采集到的**，
 * 只有「数据目录」这一项按便携模式改写成通用写法（避免把个人路径放进宣传素材）。
 */
(function () {
  const noop = () => Promise.resolve({ ok: true });
  const listener = { fn: null };

  // —— 真实采集的快照（来源：zhulightApk v0.1.0，portable=1，状态 need-setup，错误码 E2402）——
  const SNAP = {
    state: 'need-setup',
    stage: 'need-setup',
    message: 'Android 运行时引擎未安装',
    code: 'E2402',
    checks: [
      { key: 'data', title: '数据目录可写', level: 'ok', detail: '<程序目录>\\data' },
      { key: 'disk', title: '磁盘剩余 62.1 GB', level: 'ok', detail: '' },
      { key: 'hyperv', title: 'Windows 虚拟机监控程序平台未启用', level: 'warn', detail: 'CPU 虚拟化已开，但 Windows 侧功能没开' },
      { key: 'runtime', title: 'Android 运行时引擎未安装', level: 'bad', detail: '点下方「开始准备」自动下载（约 1.5 GB，只下载一次）' },
    ],
    plugins: { applied: [], skipped: 0, rejected: [], notes: [] },
    perf: { mode: 'auto' },
    network: { online: true, latencyMs: 42 },
  };

  window.zhl = {
    state: {
      current: () => Promise.resolve(SNAP),
      onChange: (fn) => { listener.fn = fn; return () => {}; },
    },
    minimize: noop,
    hide: noop,
    openLog: noop,
    openPluginDir: noop,
    openKeymap: noop,
    retry: noop,
    prepare: noop,
    restart: noop,
    stop: noop,
    copyDiagnostics: () => Promise.resolve({ ok: true, text: '' }),
    hardware: { probe: () => Promise.resolve(null), setCamera: noop, setOrientation: noop },
    perf: { status: () => Promise.resolve(null), setMode: noop },
    plugins: {
      list: () => Promise.resolve({ ok: true, plugins: [] }),
      install: noop,
      remove: noop,
      setEnabled: noop,
      restoreBuiltin: noop,
      saveDropped: noop,
    },
    installApk: noop,
    pickApk: noop,
    saveDroppedFile: noop,
    uninstall: { scan: () => Promise.resolve(null), run: noop },
    app: { version: () => Promise.resolve({ version: '0.1.0' }) },
  };

  // 供渲染脚本查询渲染完成
  window.__RENDER_READY__ = false;
  window.addEventListener('load', () => {
    setTimeout(() => { window.__RENDER_READY__ = true; }, 120);
  });
})();
