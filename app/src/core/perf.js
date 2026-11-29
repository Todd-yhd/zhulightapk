'use strict';
/**
 * 内存压力监测。
 *
 * 为什么需要这个：实测发现「用起来卡」的真正原因往往**不是** Android 拿得多，
 * 而是整机内存已经被别的程序吃光（浏览器、IDE、聊天软件）。
 * 这台测试机 11.6GB 总内存，Android 只占 2.4GB，但整机可用只剩 0.8GB
 * —— Windows 疯狂换页到硬盘，表现就是「处处卡顿」，
 * 而用户会以为是模拟器的问题。
 *
 * 所以这里做三件事：
 *   1. 启动前检查：内存不够就提前警告（别等开机 90 秒后才发现）
 *   2. 运行时监测：掉到危险水位给出提示（每 2 分钟最多一次）
 *   3. **不自动降 Android 内存**：2048MB 对 11.6GB 机器很合理，
 *      自动砍到 1536 只会让应用更容易被杀、体验更差。
 *      真正该做的是告诉用户「该关什么」。
 */

const os = require('os');
const { execFile } = require('child_process');

/** 内存水位（MB） */
const LEVELS = {
  ok: 2048,        // 可用 > 2GB：正常
  tight: 1024,     // 可用 < 1GB：偏紧，提醒
  critical: 512,   // 可用 < 512MB：危险，强烈建议关程序
};

/** 读一次内存状态 */
function snapshot() {
  const totalMB = Math.round(os.totalmem() / 1048576);
  const freeMB = Math.round(os.freemem() / 1048576);
  const usedMB = totalMB - freeMB;
  const usedPct = totalMB ? Math.round((usedMB / totalMB) * 100) : 0;

  let level = 'ok';
  if (freeMB < LEVELS.critical) level = 'critical';
  else if (freeMB < LEVELS.tight) level = 'tight';

  return { totalMB, freeMB, usedMB, usedPct, level };
}

/**
 * 找出吃内存最多的进程（Windows）。
 * 只在前台提示时调用，不进轮询热路径。
 * @returns {Promise<Array<{name:string, mb:number}>>}
 */
function topConsumers(limit = 5) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const ps = 'Get-Process | Sort-Object WorkingSet64 -Descending | '
      + `Select-Object -First ${limit} Name,@{n='MB';e={[int]($_.WorkingSet64/1MB)}} | `
      + 'ConvertTo-Json -Compress';
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) return resolve([]);
        try {
          const raw = JSON.parse(String(stdout).trim());
          const arr = Array.isArray(raw) ? raw : [raw];
          resolve(arr.map((x) => ({ name: String(x.Name || ''), mb: Number(x.MB) || 0 }))
            .filter((x) => x.mb > 0));
        } catch (_) {
          resolve([]);
        }
      });
  });
}

/**
 * 启动前评估：现在开 Android 会不会把机器压垮。
 *
 * 判据不是「总内存够不够」，而是「开完之后还剩多少」。
 * 经验值：Android 起来后占 memoryMB + 约 400MB 宿主侧开销（qemu 线程、adb 等）。
 *
 * @param {number} memoryMB 打算给 Android 的内存
 * @returns {{ok:boolean, level:string, snapshot:object, advice:string}}
 */
function checkBeforeBoot(memoryMB) {
  const s = snapshot();
  const need = Number(memoryMB || 2048) + 400;
  const afterMB = s.freeMB - need;

  let ok = true;
  let advice = '';

  if (afterMB < 0) {
    ok = false;
    advice = `当前可用 ${s.freeMB}MB，Android 需要约 ${need}MB，`
      + `开机后宿主会严重不足（可能卡死或换页到硬盘）。`
      + '建议先关掉一些程序再启动。';
  } else if (afterMB < LEVELS.critical) {
    advice = `开机后宿主只剩约 ${Math.max(0, afterMB)}MB，`
      + '可能明显卡顿。建议关掉占内存的程序（浏览器标签、IDE、聊天软件）。';
  } else if (afterMB < LEVELS.tight) {
    advice = `开机后宿主约剩 ${Math.round(afterMB)}MB，偏紧但能用。`;
  }

  return { ok, level: s.level, snapshot: s, needMB: need, afterMB, advice };
}

/**
 * 运行时监测器：定期看内存，掉到危险水位就回调一次。
 *
 * 不自动做任何处置 —— 只通知。自动降内存/杀进程会让用户
 * 在不知情的情况下丢数据，比卡顿更糟。
 *
 * @param {object} o
 * @param {Function} o.onWarn ({level, snapshot, advice}) => void
 * @param {number} [o.intervalMs]
 * @param {number} [o.cooldownMs] 两次提示的最小间隔
 */
function startMonitor({ onWarn, intervalMs = 60000, cooldownMs = 120000 } = {}) {
  let lastWarnAt = 0;
  let timer = null;

  const tick = () => {
    const s = snapshot();
    if (s.level === 'ok') return;
    const now = Date.now();
    if (now - lastWarnAt < cooldownMs) return;
    lastWarnAt = now;
    try {
      onWarn({
        level: s.level,
        snapshot: s,
        advice: s.level === 'critical'
          ? `内存严重不足（可用 ${s.freeMB}MB / 共 ${s.totalMB}MB）。请立即关掉一些程序，否则整机会卡。`
          : `内存偏紧（可用 ${s.freeMB}MB / 共 ${s.totalMB}MB）。关掉一些程序会更流畅。`,
      });
    } catch (_) { /* 回调出错不影响监测 */ }
  };

  timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();

  return {
    stop() { if (timer) clearInterval(timer); timer = null; },
    check: tick,
  };
}

module.exports = { LEVELS, snapshot, topConsumers, checkBeforeBoot, startMonitor };