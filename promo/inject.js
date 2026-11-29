const fs = require('fs');
const path = require('path');

const HTML = 'D:\\zhulightapk\\promo\\zhulightApk-promo.html';
const OUT = 'D:\\zhulightapk\\promo\\render\\out';
const BRAND = 'D:\\zhulightapk\\brand\\zhulightApk-icon\\png\\logo-512.png';

const b64 = (p) => {
  if (!fs.existsSync(p)) throw new Error('missing: ' + p);
  return fs.readFileSync(p).toString('base64');
};

let t = fs.readFileSync(HTML, 'utf8');
const map = {
  '__LOGO_B64__': b64(BRAND),
  '__IMG_NEEDSETUP__': b64(path.join(OUT, 'need-setup.png')),
  '__IMG_STARTING__': b64(path.join(OUT, 'starting.png')),
  '__IMG_BOOTING__': b64(path.join(OUT, 'booting.png')),
  '__IMG_READY__': b64(path.join(OUT, 'ready.png')),
  '__IMG_ANDROID__': b64(path.join(OUT, 'android-home.png')),
};

for (const [k, v] of Object.entries(map)) {
  const n = t.split(k).length - 1;
  if (!n) throw new Error('placeholder not found: ' + k);
  t = t.split(k).join(v);
  console.log(k.padEnd(22) + ' x' + n);
}
const left = (t.match(/__[A-Z_]+__/g) || []).length;
fs.writeFileSync(HTML, t, 'utf8');
console.log('remaining placeholders: ' + left);
console.log('size: ' + (fs.statSync(HTML).size / 1024).toFixed(0) + ' KB');
