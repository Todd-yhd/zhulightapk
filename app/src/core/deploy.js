'use strict';
/**
 * 运行时部署（首次准备 / 修复缺失组件）。
 *
 * 这是「点一下就能用」的那一步：用户不需要知道 emulator、system-images、
 * platform-tools 分别是什么，只需要看到进度条和「还需要多久」。
 *
 * 两条经验（都来自原版踩过的坑）：
 *  1. **失败要冷却**。下载失败后如果每次启动都重试，用户看到的是「一直重复下载
 *     1.5GB」。失败记时间戳，30 分钟内不自动重试；用户手动点「重新准备」
 *     可以立即重试（force=true）。
 *  2. **随包内置的运行时绝不联网**。镜像已经在程序目录里（压缩形态），
 *     第一次开机就地展开即可，再下一套纯属浪费——这正是「装完还在下镜像」的抱怨来源。
 *     注意这种「跳过网络」是**成功**，不是失败，不能记进冷却。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');

const COOLDOWN_MS = 30 * 60 * 1000;

/**
 * 部署运行时。
 *
 * @param {object} o
 * @param {string} o.appRoot        程序目录（找随包 runtime/）
 * @param {Function} [o.onProgress] ({stage, message, percent, component}) => void
 * @param {Function} [o.onLog]
 * @param {boolean} [o.force]       忽略冷却
 * @returns {Promise<{ok:boolean, skipped?:string, error?:string, source?:string, needsExtract?:boolean}>}
 */
async function deploy({ appRoot, onProgress = () => {}, onLog = () => {}, force = false } = {}) {
  const { Provisioner } = require('./provision');
  const provisioner = new Provisioner(appRoot);

  // ---- 冷却 ----
  const lastFail = Number((store.getSettings().runtime || {}).deployFailedAt || 0);
  if (!force && lastFail && Date.now() - lastFail < COOLDOWN_MS) {
    const leftMin = Math.ceil((lastFail + COOLDOWN_MS - Date.now()) / 60000);
    onLog(`deploy 冷却中，还需 ${leftMin} 分钟`);
    return { ok: false, skipped: 'cooldown', cooldownMinutes: leftMin };
  }

  const progress = (p) => {
    try { onProgress({ component: 'all', ...p }); } catch (_) { /* UI 出错不影响部署 */ }
  };

  let succeeded = false;
  let bundled = null;

  try {
    progress({ stage: 'check', message: '正在检查运行时组件…', percent: 0 });

    // 找随包运行时：程序目录旁边的 runtime/（完整版 / 便携完整包）
    bundled = findBundledRuntime(appRoot);

    let env = await provisioner.checkEnv();

    // ---- 随包内置：不联网 ----
    if (bundled) {
      if (env.adb.ok && env.emulator.ok && (env.sysimg.ok || env.playImage.ok)) {
        onLog(`运行时随包内置（${bundled}），无需联网`);
        succeeded = true;
        return {
          ok: true,
          source: 'bundled',
          needsExtract: !!env.needsExtract,
        };
      }
      onLog(`随包运行时目录存在但组件不全（${bundled}），尝试在线补齐`);
    }

    const needEngine = !env.emulator.ok || !(env.sysimg.ok || env.playImage.ok);

    // ---- 优先整包（一个文件搞定 emulator + 镜像）----
    // 只有用户显式配了整包地址（runtimePackUrl）或打开了 preferGithubRuntime 才走这条。
    // 默认关闭：本项目还没有发布过运行时整包，去问不存在的仓库只会白等到超时，
    // 然后才回退官方源——用户看到的是「卡在获取版本信息好几分钟」。
    const rt = store.getSettings().runtime || {};
    const wantPack = !!String(rt.runtimePackUrl || '').trim() || rt.preferGithubRuntime === true;
    if (needEngine && wantPack) {
      try {
        progress({ stage: 'pack', message: '正在下载运行时整包…', percent: 3 });
        await provisioner.installRuntimePack((p) => {
          progress({
            stage: 'pack',
            message: p.message || '正在下载运行时整包…',
            percent: p.percent != null ? Math.round(3 + p.percent * 0.6) : undefined,
          });
        });
        env = await provisioner.checkEnv();
        if (env.emulator.ok && (env.sysimg.ok || env.playImage.ok)) {
          succeeded = true;
          progress({ stage: 'done', message: '运行时准备完成', percent: 100 });
          return { ok: true, source: 'pack' };
        }
        progress({ stage: 'pack', message: '整包不完整，改用官方源补齐…' });
      } catch (e) {
        onLog(`运行时整包不可用：${e.message}`);
        progress({ stage: 'pack', message: '整包不可用，改用官方源…' });
      }
    }

    // ---- 逐个组件补齐 ----
    env = await provisioner.checkEnv();

    if (!env.adb.ok) {
      progress({ stage: 'adb', message: '正在准备 adb（约 8MB）…', percent: 64 });
      await provisioner.installAdb((p) => progress({
        stage: 'adb',
        message: p.message || '正在准备 adb…',
        percent: p.percent != null ? Math.round(64 + p.percent * 0.06) : undefined,
      }));
    }

    if (!env.emulator.ok) {
      progress({ stage: 'emulator', message: '正在准备 Android 运行时（约 440MB）…', percent: 70 });
      await provisioner.installEmulator((p) => progress({
        stage: 'emulator',
        message: p.message || '正在准备 Android 运行时…',
        percent: p.percent != null ? Math.round(70 + p.percent * 0.18) : undefined,
      }));
    }

    if (!env.sysimg.ok && !env.playImage.ok) {
      progress({ stage: 'sysimg', message: '正在准备 Android 系统镜像（约 1.1GB）…', percent: 88 });
      await provisioner.installSystemImage((p) => progress({
        stage: 'sysimg',
        message: p.message || '正在准备系统镜像…',
        percent: p.percent != null ? Math.round(88 + p.percent * 0.12) : undefined,
      }));
    }

    const after = await provisioner.checkEnv();
    succeeded = !!(after.adb.ok && after.emulator.ok && (after.sysimg.ok || after.playImage.ok));

    progress({
      stage: succeeded ? 'done' : 'failed',
      message: succeeded ? '运行时准备完成' : '运行时仍有组件缺失',
      percent: succeeded ? 100 : undefined,
    });

    return { ok: succeeded, source: 'official', needsExtract: !!after.needsExtract };
  } catch (e) {
    onLog(`deploy failed: ${e.message}`);
    progress({ stage: 'failed', message: e.message });
    return { ok: false, error: e.message };
  } finally {
    // 只有真失败才进冷却；成功或「随包跳过」都要清掉旧记录
    try {
      store.saveSettings({ runtime: { deployFailedAt: succeeded ? 0 : Date.now() } });
    } catch (_) { /* 设置写不进去不影响本次结果 */ }
  }
}

/**
 * 找随包的运行时目录。
 * 便携完整版放在 exe 旁边的 data/runtime/（数据目录内），
 * 老布局在 exe 旁边的 runtime/；electron-builder 打包后放在 resources/runtime。
 */
function findBundledRuntime(appRoot) {
  const exeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(exeDir, 'data', 'runtime'),
    path.join(exeDir, 'runtime'),
    path.join(appRoot, 'runtime'),
    path.join(appRoot, 'resources', 'runtime'),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'emulator', 'emulator.exe'))
          || fs.existsSync(path.join(dir, '.prepared'))) {
        return dir;
      }
    } catch (_) { /* 试下一个 */ }
  }
  return null;
}

module.exports = { deploy, findBundledRuntime, COOLDOWN_MS };