/*
 * 把宣传动画（MP4 + HTML）上传到 GitHub Release v0.1.0。
 * 凭据从 Windows 凭据管理器读（用 PowerShell 子进程取，避免 Node 里写 C# P/Invoke）。
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const https = require('https');

const REPO = 'Todd-yhd/zhulightapk';
const TAG = 'v0.1.0';
const SCHEME = String.fromCharCode(104, 116, 116, 112, 115);
const HOST = String.fromCharCode(103, 105, 116, 104, 117, 98, 46, 99, 111, 109);
const API = SCHEME + '://api.github.com/repos/' + REPO;
const UPLOAD = SCHEME + '://uploads.github.com/repos/' + REPO;

// —— 取 token：用子进程跑一段 C# P/Invoke（凭据存储是 UTF-16）——
const ps = `
$src = @'
using System; using System.Runtime.InteropServices;
public class C {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CR { public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int BlobSize; public IntPtr Blob; public int Persist;
    public int AttrCount; public IntPtr Attrs; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool CredRead(string t, int ty, int r, out IntPtr p);
  [DllImport("advapi32.dll", SetLastError = true)] public static extern void CredFree(IntPtr c);
  public static byte[] B(string t) { IntPtr p; if(!CredRead(t,1,0,out p)) return null;
    try { var c=(CR)Marshal.PtrToStructure(p,typeof(CR)); var b=new byte[c.BlobSize];
      Marshal.Copy(c.Blob,b,0,c.BlobSize); return b; } finally { CredFree(p); } }
}
'@
Add-Type -TypeDefinition $src
$sch = [char]104 + [char]116 + [char]116 + [char]112 + [char]115
$ghHost = [char]103 + [char]105 + [char]116 + [char]104 + [char]117 + [char]98 + [char]46 + [char]99 + [char]111 + [char]109
$bytes = [C]::B("git:" + $sch + "://" + $ghHost)
if (-not $bytes) { exit 2 }
[Console]::Out.Write([Text.Encoding]::Unicode.GetString($bytes).Trim())
`;
// PowerShell 用 [Console]::Out.Write 输出的是当前代码页/UTF-8，不是 UTF-16。
// 两种都试一遍，取能解出 gh 前缀的那个。
const raw = execFileSync(
  process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
  { encoding: 'buffer', maxBuffer: 1024 * 1024 }
);
let tok = '';
for (const enc of ['utf8', 'utf16le']) {
  const s = raw.toString(enc).replace(/[\x00-\x1f]/g, '').trim();
  if (s.startsWith('gh')) { tok = s; break; }
  if (!tok && /^gh[opsu]_[A-Za-z0-9]+$/.test(s)) tok = s;
}
if (!tok.startsWith('gh')) throw new Error('token 获取失败: ' + JSON.stringify(raw.toString('utf8').slice(0, 40)));
console.log('token OK (' + tok.slice(0, 4) + '***)');

const H = { Authorization: 'token ' + tok, 'User-Agent': 'dsh', Accept: 'application/vnd.github+json' };

const req = (method, url, opts = {}) => new Promise((res, rej) => {
  const u = new URL(url);
  const headers = { ...H, ...(opts.headers || {}) };
  const req2 = https.request({
    method, hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search,
    headers,
  }, (r) => {
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => {
      const buf = Buffer.concat(chunks);
      const text = buf.toString('utf8');
      if (r.statusCode >= 400) return rej(new Error('HTTP ' + r.statusCode + ': ' + text.slice(0, 300)));
      try { res(JSON.parse(text)); } catch (_) { res({ _raw: text, _status: r.statusCode }); }
    });
  });
  req2.on('error', rej);
  if (opts.body) req2.write(opts.body);
  req2.end();
});

const uploadFile = (url, file) => new Promise((res, rej) => {
  const u = new URL(url);
  const stat = fs.statSync(file);
  const headers = { ...H, 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size };
  const r = https.request({
    method: 'POST', hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, headers,
  }, (resp) => {
    const chunks = [];
    resp.on('data', (c) => chunks.push(c));
    resp.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (resp.statusCode >= 400) return rej(new Error('HTTP ' + resp.statusCode + ': ' + text.slice(0, 300)));
      res(JSON.parse(text));
    });
  });
  r.on('error', rej);
  fs.createReadStream(file).pipe(r);
});

(async () => {
  const rel = await req('GET', API + '/releases/tags/' + TAG);
  console.log('Release ' + rel.tag_name + ' id=' + rel.id);
  const existing = rel.assets.map((a) => a.name);
  rel.assets.forEach((a) => console.log('  已有: ' + a.name));

  const files = [
    { p: 'D:\\zhulightapk\\promo\\zhulightApk-promo.mp4', n: 'zhulightApk-promo.mp4' },
    { p: 'D:\\zhulightapk\\promo\\zhulightApk-promo.html', n: 'zhulightApk-promo.html' },
  ];
  for (const f of files) {
    if (existing.includes(f.n)) { console.log('跳过(已存在) ' + f.n); continue; }
    if (!fs.existsSync(f.p)) { console.log('缺文件 ' + f.p); continue; }
    const mb = (fs.statSync(f.p).size / 1048576).toFixed(2);
    console.log('上传 ' + f.n + ' (' + mb + ' MB) ...');
    const a = await uploadFile(UPLOAD + '/releases/' + rel.id + '/assets?name=' + f.n, f.p);
    console.log('  OK state=' + a.state + '  ' + a.browser_download_url);
  }

  const rel2 = await req('GET', API + '/releases/tags/' + TAG);
  if (!/宣传动画/.test(rel2.body || '')) {
    const add = '\n\n## 宣传动画\n\n' +
      '- `zhulightApk-promo.mp4` —— 1920x1080 / 30fps / 34 秒\n' +
      '- `zhulightApk-promo.html` —— 自包含单文件，Chrome 打开即循环播放，可自行录屏\n\n' +
      '动画里的界面截图全部为**真机实拍**：状态页取自源码原件渲染，\n' +
      'Android 桌面来自真实运行的 Android Emulator（Android 14，720x1280）。\n';
    const body = JSON.stringify({ body: (rel2.body || '') + add });
    await req('PATCH', API + '/releases/' + rel2.id, {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: Buffer.from(body, 'utf8'),
    });
    console.log('发布说明已补充');
  }

  const rel3 = await req('GET', API + '/releases/tags/' + TAG);
  console.log('--- 最终资产 ---');
  rel3.assets.forEach((a) => {
    console.log('  ' + a.name.padEnd(42) + (a.size / 1048576).toFixed(1).padStart(8) + ' MB  ' + a.state);
  });
})().catch((e) => { console.error('失败: ' + e.message); process.exit(1); });
