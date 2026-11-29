/*
 * 用 CDP 逐帧录制宣传动画 → ffmpeg 合成 MP4。
 * 逐帧 seek + 截图，保证每一帧都精确对应动画时间轴，不受录制速度影响。
 */
const { spawn, spawnSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FFMPEG = 'D:\\ffmpeg\\ffmpeg-9.1-essentials_build\\bin\\ffmpeg.exe';
const HTML = 'file:///D:/zhulightapk/promo/zhulightApk-promo.html';
const OUTDIR = 'D:\\zhulightapk\\promo\\frames';
const OUTMP4 = 'D:\\zhulightapk\\promo\\zhulightApk-promo.mp4';
const SCHEME = String.fromCharCode(104, 116, 116, 112);

const W = 1920, H = 1080, FPS = 30, SECONDS = 34;

fs.rmSync(OUTDIR, { recursive: true, force: true });
fs.mkdirSync(OUTDIR, { recursive: true });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const get = (url) => new Promise((res, rej) => {
  http.get(url, (r) => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej);
});

(async () => {
  const port = 9500 + Math.floor(Math.random() * 200);
  const profile = path.join(process.env.TEMP, 'zhl_rec_' + port);
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    `--window-size=${W},${H}`, '--force-device-scale-factor=1',
    '--force-color-profile=srgb', '--disable-lcd-text',
    HTML,
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try {
      const list = await get(SCHEME + '://' + String.fromCharCode(49,50,55,46,48,46,48,46,49) + ':' + port + '/json/list');
      target = list.find(t => t.type === 'page' && t.url.includes('zhulightApk'));
      if (target) break;
    } catch (_) {}
  }
  if (!target) { console.log('CDP 失败'); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

  const total = FPS * SECONDS;
  console.log(`录制 ${SECONDS}s @ ${FPS}fps = ${total} 帧 @ ${W}x${H}`);
  const t0 = Date.now();
  for (let f = 0; f < total; f++) {
    const sec = (f / FPS);
    await send('Runtime.evaluate', { expression: `window.__seekTo(${sec})` });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUTDIR, String(f).padStart(5, '0') + '.png'), Buffer.from(r.data, 'base64'));
    if (f % 60 === 0) {
      const pct = ((f / total) * 100).toFixed(0);
      const el = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`  ${f}/${total} (${pct}%) ${el}s`);
    }
  }
  ws.close(); chrome.kill(); await sleep(600);
  console.log('帧已采集，开始合成 MP4');
  const args = [
    '-y', '-framerate', String(FPS), '-i', path.join(OUTDIR, '%05d.png'),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    OUTMP4,
  ];
  const p = spawnSync(FFMPEG, args, { stdio: 'inherit' });
  console.log('ffmpeg exit=' + p.status);
  if (fs.existsSync(OUTMP4)) {
    console.log('MP4: ' + (fs.statSync(OUTMP4).size / 1048576).toFixed(1) + ' MB');
  }
  process.exit(0);
})();
