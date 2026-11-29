'use strict';
/**
 * 极简 APK 安装器（拖入 / 命令行 / 选择文件三条入口共用）。
 *
 * 与原版 installer.js 的区别：
 *   - 不生成桌面快捷方式、不写 ICO、不注册文件关联
 *   - 不做应用清单管理（只记 package / label / abi，供 --launch 校验）
 *   - 保留最有价值的两步：**离线解析预检** + **ARM-only 自动切镜像**
 *
 * 为什么保留离线解析：不是为了做应用管理，是因为不知道 APK 的 ABI，
 * 就只能等 adb install 报 INSTALL_FAILED_NO_MATCHING_ABIS 再回头处理——
 * 那时候已经浪费了一次完整的安装尝试，用户看到的是「装到一半失败」。
 */

const fs = require('fs');
const path = require('path');

const store = require('./store');
const errcodes = require('./errcodes');

class InstallerLite {
  /**
   * @param {object} runtime  (core/engine 的 Runtime 实例)
   * @param {object} [opts]   { log }
   */
  constructor(runtime, opts = {}) {
    this.runtime = runtime;
    this.log = opts.log || (() => {});
  }

  /** 本地缓存的 APK 路径（供下次自动重装） */
  cachePath(pkg) {
    return path.join(store.APK_DIR, `${pkg}.apk`);
  }

  /**
   * 安装一个 APK。
   * @param {string} filePath
   * @param {object} [hooks] { onStage(stage, message), onProgress(percent) }
   * @returns {Promise<{ok:boolean, package?:string, label?:string, code?:string, detail?:object}>}
   */
  async install(filePath, hooks = {}) {
    const onStage = hooks.onStage || (() => {});
    const onProgress = hooks.onProgress || (() => {});

    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, code: 'E2701', detail: errcodes.describe('E2701'), message: '文件不存在' };
    }

    const ext = path.extname(filePath).toLowerCase();
    if (!['.apk', '.xapk', '.apks'].includes(ext)) {
      return { ok: false, code: 'E2701', detail: errcodes.describe('E2701'), message: '不是 APK 文件' };
    }

    // ---- 1. 离线解析预检 ----
    onStage('parse', '正在解析安装包…');
    let meta = null;
    try {
      const { parseApk } = require('./apk');
      meta = parseApk(filePath);
    } catch (e) {
      this.log(`parse failed: ${e.message}`);
      // 拆分包（.xapk/.apks）解析失败是正常的，它们结构不同，交给 adb 处理
      if (ext === '.apk') {
        return {
          ok: false,
          code: 'E2701',
          detail: errcodes.describe('E2701'),
          message: e.message,
        };
      }
    }
    onProgress(10);

    const pkg = meta && meta.package;
    const label = (meta && (meta.label || meta.package)) || path.basename(filePath);
    this.log(`install ${label} pkg=${pkg || '?'} abi=${(meta && meta.abis) || '?'}`);

    // ---- 2. 确保运行时就绪 ----
    onStage('runtime', '正在准备 Android 环境…');
    const rt = await this.runtime.ensure({
      onLog: (m) => onStage('runtime', m),
    });
    if (!rt.ok) {
      const d = rt.diagnosis || errcodes.diagnose(rt.report && rt.report.logLines) || errcodes.describe('UNKNOWN');
      return { ok: false, code: d.code || 'UNKNOWN', detail: d, message: rt.error || '运行时不可用' };
    }
    onProgress(35);

    const client = rt.client;

    // ---- 3. ARM-only 预检：先判断再装，不要等 adb 报错 ----
    const armOnly = isArmOnly(meta);
    if (armOnly) {
      onStage('image', '这个应用只含 ARM 原生库，正在检查转译层…');
      const hasBridge = await this._hasArmBridge(client);
      if (!hasBridge) {
        const d = errcodes.describe('E2302');
        return {
          ok: false,
          code: 'E2302',
          detail: d,
          message: '当前镜像不含 ARM 转译层，需要切换到 Android 14 Play 镜像',
          needsCompatImage: true,
          label,
        };
      }
    }
    onProgress(45);

    // ---- 4. 安装 ----
    onStage('install', `正在安装 ${label}…`);
    try {
      if (ext === '.apk') {
        await client.install(filePath);
      } else {
        // .xapk / .apks：拆分包需要 install-multiple
        const files = await this._extractSplit(filePath);
        await client.installMultiple(files);
      }
    } catch (e) {
      this.log(`install error: ${e.message}`);
      const d = errcodes.fromInstallError(e.message);
      return {
        ok: false,
        code: d.code,
        detail: d,
        message: e.message,
        label,
      };
    }
    onProgress(85);

    // ---- 5. 记录元数据 + 缓存 APK ----
    if (pkg) {
      try {
        store.upsertApp({
          package: pkg,
          label,
          abi: (meta && meta.abis) || '',
          apkPath: this.cachePath(pkg),
        });
        fs.mkdirSync(store.APK_DIR, { recursive: true });
        if (ext === '.apk') fs.copyFileSync(filePath, this.cachePath(pkg));
      } catch (e) {
        // 缓存失败不影响「已经装成功」这个事实
        this.log(`cache apk failed: ${e.message}`);
      }
    }

    onProgress(100);
    onStage('done', `${label} 安装完成`);
    return { ok: true, package: pkg, label, detail: null };
  }

  /** 镜像里有没有 ARM 转译层（native bridge） */
  async _hasArmBridge(client) {
    try {
      // Play 镜像自带 ndk_translation；AOSP 镜像没有
      const out = await client.shell(
        'ls /system/lib64/libndk_translation.so /system/lib64/arm64/libndk_translation.so 2>/dev/null; '
        + 'getprop ro.product.cpu.abilist',
        { timeout: 8000 },
      );
      const s = String(out || '');
      if (/ndk_translation/.test(s)) return true;
      // abilist 里带 arm64-v8a 说明有桥接
      if (/arm64-v8a/.test(s)) return true;
      return false;
    } catch (_) {
      // 判不出来时保守放行：让 adb install 自己去失败，比误拦用户好
      return true;
    }
  }

  /** 从 .xapk / .apks 里取出所有 split APK */
  async _extractSplit(filePath) {
    const { ZipFile } = require('./zip');
    const outDir = path.join(require('os').tmpdir(), `zhl-split-${Date.now()}`);
    fs.mkdirSync(outDir, { recursive: true });

    const zip = new ZipFile(filePath);
    const out = [];
    try {
      const names = zip.names().filter((n) => /\.apk$/i.test(n));
      for (const name of names) {
        const buf = zip.read(name);
        if (!buf) continue;
        // 只取 basename，且再核一次没有路径分隔符（拆分包来自外部，不可信）
        const base = path.basename(name);
        if (!base || base.includes('..')) continue;
        const target = path.join(outDir, base);
        fs.writeFileSync(target, buf);
        out.push(target);
      }
    } finally {
      try { zip.close(); } catch (_) { /* ignore */ }
    }
    if (!out.length) throw new Error('拆分包里没有找到 APK');
    return out;
  }

  /** 已装应用能否直接拉起（供 --launch 预检） */
  async isLaunchable(client, pkg) {
    try {
      const path = await client.shell(`pm path ${pkg}`, { timeout: 8000 });
      return /package:/.test(String(path || ''));
    } catch (_) {
      return false;
    }
  }
}

/** APK 是否只含 ARM 原生库（没有 x86 / x86_64） */
function isArmOnly(meta) {
  if (!meta) return false;
  const abis = meta.abis || meta.abi || '';
  const list = Array.isArray(abis) ? abis : String(abis).split(/[,\s]+/).filter(Boolean);
  if (!list.length) return false;
  const hasArm = list.some((a) => /arm/i.test(a));
  const hasX86 = list.some((a) => /x86/i.test(a));
  return hasArm && !hasX86;
}

module.exports = { InstallerLite, isArmOnly };