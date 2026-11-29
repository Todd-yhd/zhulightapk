#!/usr/bin/env node
'use strict';
/**
 * 插件校验命令行 —— AI 写完插件后第一件事就是跑这个。
 *
 *   node plugins/bin/validate.js <文件或目录> [...]
 *   node plugins/bin/validate.js --host          # 打印本机画像（写 match 时用）
 *   node plugins/bin/validate.js --json x.json   # 机器可读输出
 *
 * 退出码：0 全部通过；1 有插件被拒绝；2 用法错误。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const reg = require('../lib/registry');

const args = process.argv.slice(2);
const wantHost = args.includes('--host');
const jsonOut = args.includes('--json');
const targets = args.filter((a) => !a.startsWith('--'));

function printHost() {
  const host = {
    platform: process.platform,
    arch: process.arch,
    totalMB: Math.round(os.totalmem() / 1024 / 1024),
    cores: os.cpus().length,
    cpuVendor: (os.cpus()[0] && os.cpus()[0].model || '').toLowerCase().includes('amd')
      ? 'authenticamd' : 'genuineintel',
    gpuVendor: 'unknown',
    gpuName: '',
    osBuild: 0,
    driverDate: '',
    accel: 'unknown',
    emulatorVersion: '',
    freeDiskMB: 0,
    sysimgApi: 0,
  };
  // 尽力而为地补全（失败不报错，AI 拿到部分信息也够写 match）
  try {
    const ps = [
      'Get-CimInstance Win32_VideoController | Select-Object -First 1 Name,DriverDate | ConvertTo-Json -Compress',
    ].join('; ');
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 8000 });
    const g = JSON.parse(out);
    const name = String(g.Name || '');
    host.gpuName = name;
    host.gpuVendor = /nvidia/i.test(name) ? 'nvidia'
      : /amd|radeon/i.test(name) ? 'amd'
        : /intel|arc/i.test(name) ? 'intel'
          : /microsoft|basic/i.test(name) ? 'microsoft' : 'unknown';
    const d = String(g.DriverDate || '');
    const m = /\/Date\((\d+)\)\//.exec(d);
    if (m) host.driverDate = new Date(Number(m[1])).toISOString().slice(0, 10);
  } catch (_) { /* 读不到就留空 */ }
  try {
    host.osBuild = Number(os.release().split('.')[2] || 0);
  } catch (_) { /* ignore */ }

  if (jsonOut) {
    console.log(JSON.stringify(host, null, 2));
  } else {
    console.log('本机画像（可直接贴进 match）：');
    for (const [k, v] of Object.entries(host)) console.log(`  ${k.padEnd(16)} ${v}`);
    console.log('\n提示：accel / emulatorVersion / sysimgApi 需要引擎就绪后才有值，');
    console.log('      写 match 时若不确定，只匹配 gpuVendor / gpuName / osBuild 即可。');
  }
}

function collectFiles(p) {
  const out = [];
  const st = fs.statSync(p);
  if (st.isFile()) return [p];
  const walk = (d, depth) => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (/\.json$/i.test(e.name)) out.push(full);
    }
  };
  walk(p, 0);
  return out;
}

function main() {
  if (wantHost) { printHost(); return 0; }
  if (!targets.length) {
    console.error('用法：node plugins/bin/validate.js <插件.json | 插件目录> [...]');
    console.error('      node plugins/bin/validate.js --host          打印本机画像');
    return 2;
  }

  let total = 0;
  let failed = 0;
  const report = [];

  for (const t of targets) {
    if (!fs.existsSync(t)) {
      console.error(`找不到路径：${t}`);
      failed += 1;
      continue;
    }
    const files = collectFiles(t);
    for (const file of files) {
      let raw;
      try {
        let text = fs.readFileSync(file, 'utf8');
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
        raw = JSON.parse(text);
      } catch (e) {
        continue; // 非 JSON 或解析失败交给下面的 check 报（或直接跳过非插件文件）
      }
      if (!raw || raw.format !== 'zhl-plugin/1') continue;

      total += 1;
      const r = reg.check(raw);
      const entry = { file, id: raw.id || '(无 id)', ok: r.ok, errors: r.errors };
      report.push(entry);
      if (!r.ok) failed += 1;

      if (!jsonOut) {
        if (r.ok) {
          console.log(`✔ ${entry.id}`);
          console.log(`  ${raw.name} · kind=${raw.kind} · priority=${raw.priority || 0}`);
        } else {
          console.log(`✘ ${entry.id}  (${file})`);
          for (const e of r.errors) console.log(`  [${e.code}] ${e.field}: ${e.message}`);
        }
      }
    }
  }

  if (jsonOut) {
    console.log(JSON.stringify({ total, failed, report }, null, 2));
  } else {
    console.log(`\n${total - failed}/${total} 通过${failed ? `，${failed} 个被拒绝` : ''}`);
  }
  return failed ? 1 : 0;
}

process.exit(main());
