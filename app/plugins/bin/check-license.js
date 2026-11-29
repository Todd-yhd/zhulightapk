#!/usr/bin/env node
'use strict';
/**
 * MIT 许可合规自检。
 *
 * MIT 的核心义务只有一条：
 *   The above copyright notice and this permission notice shall be included
 *   in all copies or substantial portions of the Software.
 *
 * 也就是两件事必须做到：
 *   1. LICENSE 文件存在，且版权行是**原作者**（不能换成自己的名字）
 *   2. 分发时把这个文件带上，界面上也能看到归属
 *
 * 这个脚本检查 6 项，任何一项不过就退出码 1 —— 放到 CI 或打包前跑都行。
 *
 * 用法：node plugins/bin/check-license.js [appRoot]
 */

const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));

const EXPECT = {
  holder: 'ApkStart contributors',
  marker: 'Copyright (c) 2026 ApkStart contributors',
  upstream: 'github.com/RoutineMiku/apkstart',
};

let pass = 0;
let fail = 0;

function ok(msg) { console.log(`  ✔ ${msg}`); pass += 1; }
function bad(msg) { console.log(`  ✘ ${msg}`); fail += 1; }

function read(rel) {
  try { return fs.readFileSync(path.join(appRoot, rel), 'utf8'); } catch (_) { return ''; }
}

console.log(`\nMIT 合规自检：${appRoot}\n`);

// ---------------- 1. LICENSE 存在且版权行正确 ----------------
console.log('[1] LICENSE 文件');
{
  const lic = read('LICENSE');
  if (!lic) {
    bad('缺少 LICENSE 文件 —— MIT 要求许可全文随软件分发');
  } else {
    ok('LICENSE 存在');
    if (lic.includes(EXPECT.marker)) ok(`版权行保留原作者：${EXPECT.marker}`);
    else bad(`版权行不是 "${EXPECT.marker}" —— 不能替换成自己的名字`);
    if (/MIT License/i.test(lic)) ok('许可类型为 MIT');
    else bad('未识别到 MIT License 标题');
    // 完整性：MIT 的关键条款
    const must = [
      'Permission is hereby granted',
      'The above copyright notice and this permission notice shall be included',
      'THE SOFTWARE IS PROVIDED "AS IS"',
    ];
    const missing = must.filter((s) => !lic.includes(s));
    if (!missing.length) ok('许可条款完整（授权/保留声明/免责三项）');
    else bad(`许可条款不完整，缺：${missing.join(' / ')}`);
  }
}

// ---------------- 2. package.json 的 license 与 contributors ----------------
console.log('\n[2] package.json');
{
  const raw = read('package.json');
  let pkg = null;
  try { pkg = JSON.parse(raw); } catch (_) { /* ignore */ }

  if (!pkg) {
    bad('package.json 无法解析');
  } else {
    if (pkg.license === 'MIT') ok('license 字段为 MIT');
    else bad(`license 字段是 "${pkg.license}"，应为 MIT`);

    const all = JSON.stringify(pkg.contributors || []) + JSON.stringify(pkg.author || '');
    if (all.includes(EXPECT.holder)) ok(`contributors 保留上游归属（${EXPECT.holder}）`);
    else bad(`contributors 里没有 "${EXPECT.holder}" —— 上游归属丢失`);
  }
}

// ---------------- 3. 打包配置带上 LICENSE ----------------
console.log('\n[3] 打包配置');
{
  const yml = read('electron-builder.yml');
  // 打包产物里没有 build/ 目录 —— 那是分发副本，构建配置本来就不随包走。
  // 分发副本的许可义务由 [1] 的 LICENSE 实体文件 + [4] 的界面归属承担。
  const isDist = !fs.existsSync(path.join(appRoot, 'build', 'pack.js'));
  if (!yml) {
    if (isDist) ok('分发副本：构建配置不随包分发（LICENSE 已随包，见 [1]）');
    else bad('缺少 electron-builder.yml');
  } else {
    if (/^\s*-\s*LICENSE\s*$/m.test(yml)) ok('files 白名单包含 LICENSE');
    else bad('files 白名单没有 LICENSE —— 打出来的包里会缺许可文件');

    // copyright 字段也应该提上游
    const m = /^copyright:\s*(.+)$/m.exec(yml);
    if (m && m[1].includes('ApkStart')) ok('copyright 字段提及上游');
    else if (m) bad(`copyright 字段是 "${m[1].trim()}"，应提及 ApkStart contributors`);
    else bad('缺少 copyright 字段');
  }
}

// ---------------- 4. 界面可见归属 ----------------
console.log('\n[4] 界面归属');
{
  const html = read('src/ui/status.html');
  if (!html) {
    bad('缺少状态页 status.html');
  } else {
    if (/ApkStart/.test(html)) ok('状态页显示上游项目名');
    else bad('状态页没有提到 ApkStart');

    if (/MIT/.test(html)) ok('状态页提到 MIT');
    else bad('状态页没有提到 MIT');

    if (/ApkStart contributors/.test(html)) ok('状态页显示完整版权行');
    else bad('状态页缺少 ApkStart contributors 版权行');

    if (/RoutineMiku\/apkstart/.test(html)) ok('状态页给出上游项目地址');
    else bad('状态页缺少上游地址链接');
  }
}

// ---------------- 5. 保留文件带来源声明 ----------------
console.log('\n[5] 保留文件的来源声明');
{
  const coreDir = path.join(appRoot, 'src', 'core');
  const MARK = 'Copyright (c) 2026 ApkStart contributors';

  // 这几个是明确自研的，不该带上游声明
  const OURS = new Set([
    'bootstrap.js', 'errcodes.js', 'plugin-effect.js', 'plugin-manager.js',
    'input.js', 'keymap-store.js', 'checklist.js', 'deploy.js', 'installer-lite.js',
    'hardware.js', 'perf.js', 'uninstall.js',
  ]);

  let kept = 0;
  let keptWithMark = 0;
  let oursWithMark = [];

  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full); continue; }
      if (!e.name.endsWith('.js')) continue;
      const text = fs.readFileSync(full, 'utf8');
      const mine = OURS.has(e.name);
      if (mine) {
        if (text.includes(MARK)) oursWithMark.push(e.name);
        continue;
      }
      kept += 1;
      if (text.includes(MARK)) keptWithMark += 1;
    }
  };
  walk(coreDir);

  if (kept > 0 && keptWithMark === kept) {
    ok(`${kept} 个保留文件全部带来源声明`);
  } else if (keptWithMark > 0) {
    bad(`${kept} 个保留文件里只有 ${keptWithMark} 个带声明`);
  } else {
    bad('保留文件没有任何来源声明');
  }

  if (oursWithMark.length) {
    bad(`自研文件被误标为上游代码：${oursWithMark.join(', ')}`);
  } else {
    ok('自研文件未被误标');
  }
}

// ---------------- 6. 仓库地址指向真实的上游 ----------------
console.log('\n[6] 上游地址正确性');
{
  const prov = read('src/core/provision.js') + read('src/core/sources.js');
  if (!prov) {
    bad('读不到 provision.js / sources.js');
  } else {
    // 常见错误：把路径里的 apkstart 批量替换成自己的名字，指向不存在的仓库
    if (/RoutineMiku\/zhulightapk/.test(prov)) {
      bad('上游地址被改成了 RoutineMiku/zhulightapk（不存在的仓库）');
    } else if (/RoutineMiku\/apkstart/.test(prov)) {
      ok('上游地址指向 RoutineMiku/apkstart');
    } else {
      // 没有引用上游也可以接受（纯官方源）
      ok('未硬编码上游地址（只用官方源）');
    }
  }
}

// ---------------- 汇总 ----------------
console.log(`\n${'='.repeat(52)}`);
if (fail) {
  console.log(`结果：${fail} 项不合规，${pass} 项通过`);
  console.log('MIT 要求在所有副本中保留原作者版权与许可声明，请先修正再分发。');
  process.exit(1);
}
console.log(`结果：全部通过（${pass} 项）`);
process.exit(0);