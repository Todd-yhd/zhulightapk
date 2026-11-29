/* 多分辨率居中验证：同一场景在不同视口下都应居中 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HTML = 'file:///D:/zhulightapk/promo/zhulightApk-promo.html';
const OUT = 'D:\\zhulightapk\\promo\\check-res';
const SCHEME = String.fromCharCode(104, 116, 116, 112);

fs.mkdirSync(OUT, { recursive: true });

const sizes = [
  [1920, 1080, '1920x1080'],
  [1536, 960, '1536x960'],
  [2560, 1440, '2560x1440'],
  [1366, 768, '1366x768'],
  [1280, 1024, '1280x1024'],
];

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const port = 9400 + Math.floor(Math.random() * 100);
  const profile = path.join(process.env.TEMP, 'zhl_res_' + port);
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--window-size=1920,1080', HTML,
  ], { stdio: 'ignore' });

  const get = (url) => new Promise((res, rej) => {
    http.get(url, (r) => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej);
  });

  let target = null;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try {
      const list = await get(SCHEME + '://127.0.0.1:' + port + '/json/list');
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

  for (const [w, h, label] of sizes) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: w, height: h, deviceScaleFactor: 1, mobile: false,
    });
    await send('Runtime.evaluate', { expression: 'window.__seekTo(6.0)' });
    await sleep(600);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const out = path.join(OUT, label + '.png');
    fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
    console.log(`${label.padEnd(12)} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
  }

  ws.close(); chrome.kill(); await sleep(400);
  console.log('done'); process.exit(0);
})();
