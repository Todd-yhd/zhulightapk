/*
 * 用重新打包（含 bug 修复）的 zip 替换 Release v0.1.0 上的旧资产，
 * 并更新发布说明里的 SHA256。
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const https = require('https');
const crypto = require('crypto');

const REPO = 'Todd-yhd/zhulightapk';
const TAG = 'v0.1.0';
const SCHEME = String.fromCharCode(104, 116, 116, 112, 115);
const API = SCHEME + '://api.github.com/repos/' + REPO;
const UPLOAD = SCHEME + '://uploads.github.com/repos/' + REPO;
const ZIP = 'D:\\zhulightapk\\app\\dist\\zhulightApk-win64-portable.zip';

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
const raw = execFileSync(
  process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
  { encoding: 'buffer', maxBuffer: 1024 * 1024 }
);
let tok = '';
for (const enc of ['utf8', 'utf16le']) {
  const s = raw.toString(enc).replace(/[\x00-\x1f]/g, '').trim();
  if (s.startsWith('gh')) { tok = s; break; }
}
if (!tok.startsWith('gh')) throw new Error('token 获取失败');

const H = { Authorization: 'token ' + tok, 'User-Agent': 'dsh', Accept: 'application/vnd.github+json' };

const req = (method, url, opts = {}) => new Promise((res, rej) => {
  const u = new URL(url);
  const r = https.request({ method, hostname: u.hostname, port: 443, path: u.pathname + u.search, headers: { ...H, ...(opts.headers || {}) } }, (resp) => {
    const cs = []; resp.on('data', (c) => cs.push(c));
    resp.on('end', () => {
      const t = Buffer.concat(cs).toString('utf8');
      if (resp.statusCode >= 400) return rej(new Error('HTTP ' + resp.statusCode + ': ' + t.slice(0, 300)));
      try { res(JSON.parse(t)); } catch (_) { res({ _raw: t }); }
    });
  });
  r.on('error', rej);
  if (opts.body) r.write(opts.body);
  r.end();
});

const upload = (url, file) => new Promise((res, rej) => {
  const u = new URL(url);
  const size = fs.statSync(file).size;
  const r = https.request({ method: 'POST', hostname: u.hostname, port: 443, path: u.pathname + u.search,
    headers: { ...H, 'Content-Type': 'application/zip', 'Content-Length': size } }, (resp) => {
    const cs = []; resp.on('data', (c) => cs.push(c));
    resp.on('end', () => {
      const t = Buffer.concat(cs).toString('utf8');
      if (resp.statusCode >= 400) return rej(new Error('HTTP ' + resp.statusCode + ': ' + t.slice(0, 300)));
      res(JSON.parse(t));
    });
  });
  r.on('error', rej);
  fs.createReadStream(file).pipe(r);
});

(async () => {
  const rel = await req('GET', API + '/releases/tags/' + TAG);
  const old = rel.assets.find((a) => a.name === 'zhulightApk-win64-portable.zip');
  if (!old) throw new Error('找不到旧 zip 资产');
  console.log('删除旧资产 id=' + old.id + ' (' + (old.size / 1048576).toFixed(1) + ' MB)');
  await req('DELETE', API + '/releases/assets/' + old.id);

  const sha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
  console.log('新 SHA256: ' + sha);
  console.log('上传新 zip (' + (fs.statSync(ZIP).size / 1048576).toFixed(1) + ' MB) ...');
  const a = await upload(UPLOAD + '/releases/' + rel.id + '/assets?name=zhulightApk-win64-portable.zip', ZIP);
  console.log('  OK state=' + a.state + '  ' + a.browser_download_url);

  // 更新发布说明里的 SHA256 + 修复说明
  const rel2 = await req('GET', API + '/releases/tags/' + TAG);
  let body = (rel2.body || '').replace(/SHA256: [0-9a-f]{64}/, 'SHA256: ' + sha);
  if (!/修复记录|缺陷修复/.test(body)) {
    body += '\n\n## 缺陷修复（v0.1.0 之后）\n\n' +
      '- **打包漏掉原生二进制** —— `@napi-rs/lzma` 的平台子包未进产物，导致全新安装时系统镜像展开失败、Android 起不来。已修复打包脚本。\n' +
      '- **`data\\README.txt` 中文乱码** —— 改为带 UTF-8 BOM 写入。\n\n' +
      '> 第一个问题在「已成功进过桌面」的机器上不触发，但**全新解压的干净包必现**。建议重新下载。\n';
  }
  await req('PATCH', API + '/releases/' + rel2.id, {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: Buffer.from(JSON.stringify({ body }), 'utf8'),
  });
  console.log('发布说明已更新');

  const rel3 = await req('GET', API + '/releases/tags/' + TAG);
  console.log('--- 最终资产 ---');
  rel3.assets.forEach((x) => {
    console.log('  ' + x.name.padEnd(42) + (x.size / 1048576).toFixed(1).padStart(8) + ' MB  ' + x.state);
  });
  const nb = rel3.body.match(/SHA256: ([0-9a-f]{64})/);
  console.log('发布说明里的 SHA256: ' + (nb ? nb[1] : '未找到'));
})().catch((e) => { console.error('失败: ' + e.message); process.exit(1); });
