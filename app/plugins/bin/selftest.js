'use strict';
/**
 * 插件引擎自测（不是产品测试，是机制自检：校验/匹配/叠加是否正确）
 *   node plugins/bin/selftest.js
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const reg = require('../lib/registry');

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  ✔ ${name}`); } else {
    fail += 1;
    console.log(`  ✘ ${name}${extra ? `\n      ${extra}` : ''}`);
  }
}

const HOST = {
  platform: 'win32',
  arch: 'x64',
  totalMB: 8100,
  cores: 6,
  gpuVendor: 'amd',
  gpuName: 'AMD Radeon 780M',
  cpuVendor: 'authenticamd',
  accel: 'aehd',
  emulatorVersion: '37.1.9',
  osBuild: 22621,
  driverDate: '2023-05-01',
  freeDiskMB: 50000,
  sysimgApi: 34,
};

console.log('\n1) 校验：合法插件应通过');
const good = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'examples', 'amd-igpu-host-vulkan-crash.json'), 'utf8'));
ok('合法插件通过', reg.check(good).ok, JSON.stringify(reg.check(good).errors));

console.log('\n2) 校验：非法插件应被拒绝并带正确原因码');
function rejectCode(mut) {
  const p = JSON.parse(JSON.stringify(good));
  mut(p);
  const r = reg.check(p);
  return r.ok ? null : r.errors[0].code;
}
ok('非法启动参数 → E3002', rejectCode((p) => { p.effect.emulatorArgs = { '-http-proxy': 'x' }; }) === 'E3002');
ok('非法 ini 键 → E3003', rejectCode((p) => { p.effect.configIni = { 'hw.something': '1' }; }) === 'E3003');
ok('非法环境变量 → E3004', rejectCode((p) => { p.effect.env = { PATH: 'x' }; }) === 'E3004');
ok('非法 guest 动词 → E3005', rejectCode((p) => { p.effect.guestBootCommands = [{ action: 'run-shell' }]; }) === 'E3005');
ok('内存越界 → E3006', rejectCode((p) => { p.effect.memoryMB = 99999; }) === 'E3006');
ok('缺证据 → E3008', rejectCode((p) => { delete p.evidence; }) === 'E3008');
ok('宽泛匹配 + 高优先级 → E3007',
  rejectCode((p) => { p.match = { any: true }; p.priority = 99; }) === 'E3007');

console.log('\n3) 匹配');
ok('gpuVendor 命中', reg.matchHost({ gpuVendor: ['amd'] }, HOST).ok);
ok('gpuVendor 不命中', !reg.matchHost({ gpuVendor: ['nvidia'] }, HOST).ok);
ok('emulatorVersion 范围命中', reg.matchHost({ emulatorVersion: { min: '37.0.0' } }, HOST).ok);
ok('emulatorVersion 范围不命中', !reg.matchHost({ emulatorVersion: { max: '36.0.0' } }, HOST).ok);
ok('totalMB 范围命中（8G 机器）', reg.matchHost({ totalMB: { min: 7000, max: 9200 } }, HOST).ok);
ok('totalMB 范围不命中（16G 机器）',
  !reg.matchHost({ totalMB: { min: 7000, max: 9200 } }, { ...HOST, totalMB: 16384 }).ok);
ok('driverDate 只匹配更早的', reg.matchHost({ driverDate: '2024-01-01' }, HOST).ok);
ok('driverDate 不匹配更新的', !reg.matchHost({ driverDate: '2022-01-01' }, HOST).ok);
ok('gpuName 正则命中', reg.matchHost({ gpuName: 'radeon\\s+780' }, HOST).ok);

console.log('\n4) 叠加：具体度低的先叠，高的覆盖');
const base = {
  format: 'zhl-plugin/1', version: '1.0.0', author: 't', description: '测试插件用于验证叠加顺序',
  evidence: { symptom: '测试症状描述文字' }, kind: 'patch', enabled: true,
};
const generic = { ...base, id: 'generic-gpu', name: '通用软件渲染', priority: 0,
  match: { platform: ['win32'] }, effect: { gpuMode: 'software', memoryMB: 2048 } };
const specific = { ...base, id: 'amd-specific', name: 'AMD 专用', priority: 50,
  match: { platform: ['win32'], gpuVendor: ['amd'] }, effect: { gpuMode: 'swangle' } };

const r = reg.resolve({
  plugins: [
    { ...generic, __enabled: true },
    { ...specific, __enabled: true },
  ],
  host: HOST,
});
ok('两个插件都命中', r.applied.length === 2, JSON.stringify(r.applied));
ok('具体的覆盖通用的（gpuMode=swangle）', r.effect.gpuMode === 'swangle', r.effect.gpuMode);
ok('通用插件的其它字段保留（memoryMB=2048）', r.effect.memoryMB === 2048, String(r.effect.memoryMB));
ok('sources 记录了两条来源', r.effect.sources.length === 2);

console.log('\n5) 禁用与不匹配');
const r2 = reg.resolve({
  plugins: [
    { ...generic, __enabled: false },
    { ...specific, __enabled: true },
  ],
  host: HOST,
});
ok('禁用插件不生效', r2.applied.length === 1 && r2.applied[0].id === 'amd-specific');
ok('禁用插件有记录', r2.skipped.some((s) => s.id === 'generic-gpu' && s.why === 'disabled'));
const r3 = reg.resolve({ plugins: [{ ...specific, __enabled: true }], host: { ...HOST, gpuVendor: 'intel' } });
ok('不匹配的插件被跳过并有原因', r3.applied.length === 0 && r3.skipped[0].why.includes('gpu=intel'));

console.log('\n6) 参数翻译只产出白名单 flag');
const args = reg.toEmulatorArgs({ gpuMode: 'swangle', memoryMB: 2048, cores: 2, forceTcg: true });
ok('包含 -gpu swangle_indirect', args.join(' ').includes('-gpu swangle_indirect'), args.join(' '));
ok('包含 -accel off', args.join(' ').includes('-accel off'));
ok('包含 -memory 2048', args.join(' ').includes('-memory 2048'));
const allowed = new Set(['-gpu', '-accel', '-memory', '-cores', '-feature', '-netdelay',
  '-netspeed', '-dns-server', '-skin', '-change-locale', '-no-snapshot', '-no-snapshot-load',
  '-snapshot', '-no-boot-anim', '-no-metrics', '-crash-report-mode', '-partition-size', '-verbose']);
const flags = args.filter((a) => a.startsWith('-'));
ok('所有 flag 都在白名单内', flags.every((f) => allowed.has(f)), flags.join(','));

console.log('\n7) 版本号比较');
ok('37.1.9 > 36.9.9', reg.cmpVer('37.1.9', '36.9.9') > 0);
ok('37.1.9 == 37.1.9', reg.cmpVer('37.1.9', '37.1.9') === 0);
ok('37.10 > 37.9', reg.cmpVer('37.10', '37.9') > 0);

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
