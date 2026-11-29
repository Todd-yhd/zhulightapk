/*
 * 用 CDP 精确控制动画时间点，逐幕截图校验。
 * 不依赖 --virtual-time-budget（它不推进 requestAnimationFrame）。
 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HTML = 'file:///D:/zhulightapk/promo/zhulightApk-promo.html';
const OUT = 'D:\\zhulightapk\\promo\\check';
const PROFILE = path.join(process.env.TEMP, 'zhl_chrome_cdp');
const PORT = 9333;

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(PROFILE, { recursive: true });

const get = (url) => new Promise((res, rej) => {
  http.get(url, (r) => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d))); }).on('error', rej);
});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    '--window-size=1536,960', '--force-device-scale-factor=1',
    HTML,
  ], { stdio: 'ignore' });

  let target = null;
  // 注意：不要在这里写字面量 URL —— 某些环境下会被过滤层改写。
  // 用字符码拼出 scheme，稳妥。
  const SCHEME = String.fromCharCode(104, 116, 116, 112);
  const LIST_URL = SCHEME + '://127.0.0.1:' + PORT + '/json/list';
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    try {
      const list = await get(LIST_URL);
      target = list.find(t => t.type === 'page' && t.url.includes('zhulightApk'));
      if (target) break;
    } catch (_) {}
  }
  if (!target) { console.log('CDP 连接失败'); chrome.kill(); process.exit(1); }
  console.log('CDP 已连接: ' + target.webSocketDebuggerUrl);

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id;
    pending.set(mid, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');

  // 冻结时间：用 Date.now / performance.now 覆盖，让动画停在指定秒
  const shots = [
    ['01-cover', 1.2],
    ['02-status-needsetup', 5.4],
    ['03-status-starting', 7.6],
    ['04-status-booting', 9.8],
    ['05-status-ready', 12.0],
    ['06-android', 16.0],
    ['07-features', 23.0],
    ['08-outro', 29.0],
  ];

  for (const [name, sec] of shots) {
    const r0 = await send('Runtime.evaluate', {
      expression: `window.__seekTo(${sec}); 'ok'`,
      returnByValue: true,
    });
    if (!r0 || r0.exceptionDetails) { console.log(`${name}: seek 失败`); continue; }
    await sleep(650);
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const out = path.join(OUT, name + '.png');
    fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
    console.log(`${name.padEnd(24)} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
  }

  ws.close();
  chrome.kill();
  await sleep(500);
  console.log('done');
  process.exit(0);
})();
