#!/usr/bin/env node
'use strict';
/**
 * 静态一致性检查（不启动 Electron，纯文本分析）。
 *
 * 检查四件事，这四件事是「界面点了没反应」类 bug 的全部来源：
 *   1. main.js 里的 require 路径全部存在
 *   2. ipcMain.handle 的通道 ↔ preload 的 invoke 一一对应
 *   3. status.js 里 api.xxx 调用 ↔ preload 暴露的方法
 *   4. status.js 里 $('id') 引用的 id ↔ status.html 里真实存在
 *
 * 用法：node plugins/bin/check-wiring.js [appRoot]
 */

const fs = require('fs');
const path = require('path');

// 默认 appRoot = 本脚本所在 plugins/bin 往上两级
const appRoot = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
let errors = 0;
let warns = 0;

function fail(msg) { console.log(`  ✘ ${msg}`); errors += 1; }
function warn(msg) { console.log(`  ! ${msg}`); warns += 1; }
function ok(msg) { console.log(`  ✔ ${msg}`); }

function read(rel) {
  return fs.readFileSync(path.join(appRoot, rel), 'utf8');
}

function exists(rel) {
  return fs.existsSync(path.join(appRoot, rel));
}

// ---------------- 1. require 路径 ----------------

console.log('\n[1] require 路径');
{
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.js$/.test(e.name)) files.push(full);
    }
  };
  walk(path.join(appRoot, 'src'));
  walk(path.join(appRoot, 'plugins'));

  let bad = 0;
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const re = /require\('(\.[^']+)'\)/g;
    let m;
    while ((m = re.exec(text))) {
      const rel = m[1];
      const base = path.join(path.dirname(f), rel);
      const cands = [base, `${base}.js`, `${base}.json`, path.join(base, 'index.js')];
      if (!cands.some((c) => fs.existsSync(c))) {
        fail(`${path.relative(appRoot, f)} → ${rel}`);
        bad += 1;
      }
    }
  }
  if (!bad) ok(`${files.length} 个文件的相对 require 全部可解析`);
}

// ---------------- 2. IPC 通道 ----------------

console.log('\n[2] IPC 通道对应');
let mainChannels = new Set();
let preloadInvokes = new Map();
{
  const main = read('src/main.js');
  const re = /ipcMain\.handle\('([^']+)'/g;
  let m;
  while ((m = re.exec(main))) mainChannels.add(m[1]);

  // 两个 preload 都要扫：主状态页用 src/preload.js，
  // 按键映射编辑器用 src/keymap-preload.js（独立窗口，能力集不同）。
  const pres = ['src/preload.js', 'src/keymap-preload.js'].filter((p) => exists(p));
  const allInvokes = new Set();
  for (const rel of pres) {
    const pre = read(rel);
    const re2 = /invoke\('([^']+)'/g;
    while ((m = re2.exec(pre))) {
      const fn = /(\w+)\s*:\s*[^,]*invoke\(/.exec(pre.slice(Math.max(0, m.index - 120), m.index + 10));
      preloadInvokes.set(m[1], fn ? fn[1] : '(anonymous)');
      allInvokes.add(m[1]);
    }
  }

  // main 有 handler 但 preload 没暴露 → 状态页调不到，属于死通道
  for (const ch of mainChannels) {
    if (!preloadInvokes.has(ch)) warn(`main 注册了 ${ch}，但 preload 没有 invoke 它`);
  }
  // preload 暴露了但 main 没注册 → 点了会 reject
  for (const ch of preloadInvokes.keys()) {
    if (!mainChannels.has(ch)) fail(`preload invoke ${ch}，但 main.js 没有对应 handler`);
  }
  if (mainChannels.size) ok(`main ${mainChannels.size} 个通道 / preload ${preloadInvokes.size} 个 invoke`);
}

// ---------------- 3. status.js 的 api 调用 ----------------

console.log('\n[3] 状态页 → preload 方法');
{
  const pre = read('src/preload.js');
  const ui = read('src/ui/status.js');

  // 收集 preload 里 exposeInMainWorld 之后的所有 key（含嵌套一层）
  const exposed = new Set();
  // 顶层：形如 `  name: ...`
  for (const m of pre.matchAll(/^\s{2}(\w+):/gm)) exposed.add(m[1]);
  // 嵌套：`  ns: {` 之后的两级
  let currentNs = null;
  for (const line of pre.split('\n')) {
    const nsOpen = /^\s{2}(\w+):\s*\{/.exec(line);
    if (nsOpen) { currentNs = nsOpen[1]; continue; }
    if (currentNs && /^\s{2}\},\s*$/.test(line)) { currentNs = null; continue; }
    if (currentNs) {
      const inner = /^\s{4}(\w+):/.exec(line);
      if (inner) exposed.add(`${currentNs}.${inner[1]}`);
      // 多行箭头函数也算
    }
  }
  // 再补一遍：ns 下的方法可能是 `    name: () => ...`
  let ns = null;
  let depth = 0;
  for (const line of pre.split('\n')) {
    if (/^\s{2}(\w+):\s*\{\s*$/.test(line)) { ns = /^\s{2}(\w+):/.exec(line)[1]; depth = 1; continue; }
    if (ns) {
      if (/^\s{2}\}/.test(line)) { ns = null; continue; }
      const m = /^\s{4,}(\w+)\s*:/.exec(line);
      if (m) exposed.add(`${ns}.${m[1]}`);
    }
  }

  const calls = new Set();
  for (const m of ui.matchAll(/api\.(\w+)(?:\.(\w+))?/g)) {
    calls.add(m[2] ? `${m[1]}.${m[2]}` : m[1]);
  }

  let bad = 0;
  for (const c of calls) {
    if (!exposed.has(c)) { fail(`status.js 调用了 api.${c}，但 preload 没有暴露`); bad += 1; }
  }
  if (!bad) ok(`${calls.size} 个 api 调用全部有对应实现：${[...calls].sort().join(', ')}`);
}

// ---------------- 4. DOM id ----------------

console.log('\n[4] DOM id 引用');
{
  const html = read('src/ui/status.html');
  const ui = read('src/ui/status.js');

  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) ids.add(m[1]);

  const refs = new Set();
  for (const m of ui.matchAll(/\$\('([^']+)'\)/g)) refs.add(m[1]);

  let bad = 0;
  for (const r of refs) {
    if (!ids.has(r)) { fail(`status.js 引用 #${r}，但 HTML 里没有这个 id`); bad += 1; }
  }
  // 反向：HTML 有但 JS 没用到（只提示，可能是样式用的）
  const unused = [...ids].filter((i) => !refs.has(i) && !/^(dropOverlay|phases|checkPanel|pluginPanel)$/.test(i));
  if (unused.length) warn(`HTML 里这些 id 未被 JS 引用：${unused.join(', ')}`);
  if (!bad) ok(`${refs.size} 个 id 引用全部存在`);
}

// ---------------- 5. 关键文件存在 ----------------

console.log('\n[5] 关键文件');
{
  const need = [
    'package.json', 'src/main.js', 'src/preload.js',
    'src/ui/status.html', 'src/ui/status.js', 'src/ui/status.css',
    'src/ui/assets/logo.png', 'src/ui/assets/logo-32.png', 'src/ui/assets/appicon.ico',
    'src/core/bootstrap.js', 'src/core/checklist.js', 'src/core/errcodes.js',
    'src/core/deploy.js', 'src/core/installer-lite.js',
    'plugins/lib/registry.js', 'plugins/schema/zhl-plugin-1.schema.json',
  ];
  let bad = 0;
  for (const f of need) {
    if (!exists(f)) { fail(`缺文件 ${f}`); bad += 1; }
  }
  if (!bad) ok(`${need.length} 个关键文件齐全`);
}

// ---------------- 汇总 ----------------

console.log(`\n${'='.repeat(50)}`);
if (errors) {
  console.log(`结果：${errors} 个错误，${warns} 个警告`);
  process.exit(1);
}
console.log(`结果：通过（${warns} 个警告）`);
process.exit(0);