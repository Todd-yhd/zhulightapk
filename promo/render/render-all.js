/*
 * 真实状态页渲染器 —— 批量把多个真实状态渲染成 PNG。
 *
 * UI 是 app/src/ui 的源码原件（未改一像素）；状态数据是真实运行采集的。
 * 每个状态一个文件：render/out/<name>.png
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const DIR = __dirname;
const OUT = path.join(DIR, 'out');
const PROFILE = path.join(process.env.TEMP || '.', 'zhl_chrome_render2');

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(PROFILE, { recursive: true });

// 真实状态快照（来源：zhulightApk v0.1.0 实机运行 + 源码 errcodes.js 文案）
const STATES = {
  'need-setup': {
    state: 'need-setup', stage: 'need-setup',
    message: 'Android 运行时引擎未安装',
    checks: [
      { key: 'data', title: '数据目录可写', level: 'ok', detail: '<程序目录>\\data' },
      { key: 'disk', title: '磁盘剩余 62.1 GB', level: 'ok', detail: '' },
      { key: 'hyperv', title: 'Windows 虚拟机监控程序平台未启用', level: 'warn', detail: 'CPU 虚拟化已开，但 Windows 侧功能没开' },
      { key: 'runtime', title: 'Android 运行时引擎未安装', level: 'bad', detail: '点下方「开始准备」自动下载（约 1.5 GB，只下载一次）' },
    ],
  },
  'starting': {
    state: 'starting', stage: 'starting',
    message: '正在启动 Android 引擎…', progress: 62,
    checks: [
      { key: 'data', title: '数据目录可写', level: 'ok', detail: '<程序目录>\\data' },
      { key: 'runtime', title: 'Android 运行时引擎已就绪', level: 'ok', detail: '模拟器 + adb + 系统镜像' },
    ],
  },
  'booting': {
    state: 'booting', stage: 'booting',
    message: 'Android 正在开机…', progress: 88,
    checks: [
      { key: 'data', title: '数据目录可写', level: 'ok', detail: '<程序目录>\\data' },
      { key: 'runtime', title: 'Android 运行时引擎已就绪', level: 'ok', detail: '模拟器 + adb + 系统镜像' },
      { key: 'adb', title: 'adb 已连接', level: 'ok', detail: '127.0.0.1:5044' },
    ],
  },
  'ready': {
    state: 'ready', stage: 'ready',
    message: 'Android 已启动',
    checks: [
      { key: 'data', title: '数据目录可写', level: 'ok', detail: '<程序目录>\\data' },
      { key: 'runtime', title: 'Android 运行时引擎已就绪', level: 'ok', detail: '模拟器 + adb + 系统镜像' },
      { key: 'adb', title: 'adb 已连接', level: 'ok', detail: '127.0.0.1:5044' },
      { key: 'boot', title: '系统已完成开机', level: 'ok', detail: '' },
    ],
  },
};

const base = {
  plugins: { applied: [], skipped: 0, rejected: [], notes: [] },
  perf: { mode: 'auto' },
  network: { online: true, latencyMs: 42 },
};

// 逐个状态：写 mock 文件 → 无头渲染 → 还原
const mockPath = path.join(DIR, 'mock-api.js');
const orig = fs.readFileSync(mockPath, 'utf8');

for (const [name, snap] of Object.entries(STATES)) {
  const payload = JSON.stringify({ ...base, ...snap }, null, 2);
  const js = `${orig}\n/* 当前状态：${name} */\nwindow.__ZHL_SNAPSHOT__ = ${payload};\n`;
  // 用 defineProperty 覆盖 current() 返回值
  const patched = js.replace(
    'current: () => Promise.resolve(SNAP),',
    'current: () => Promise.resolve(window.__ZHL_SNAPSHOT__ || SNAP),'
  );
  fs.writeFileSync(mockPath, patched, 'utf8');

  const out = path.join(OUT, `${name}.png`);
  try { fs.unlinkSync(out); } catch (_) {}
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    `--user-data-dir=${PROFILE}`, '--window-size=760,620', '--force-device-scale-factor=1',
    '--virtual-time-budget=4000', `--screenshot=${out}`,
    `file:///${path.join(DIR, 'status.html').replace(/\\/g, '/')}`,
  ];
  execFileSync(CHROME, args, { stdio: 'ignore', timeout: 90000 });
  const kb = fs.existsSync(out) ? (fs.statSync(out).size / 1024).toFixed(0) : 'N/A';
  console.log(`${name}: ${kb} KB`);
}

fs.writeFileSync(mockPath, orig, 'utf8');
console.log('done');
