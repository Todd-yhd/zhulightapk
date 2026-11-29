'use strict';
/**
 * 便携版打包：产出 dist/zhulightApk-win64-portable/
 *
 * 结构：
 *   zhulightApk.exe            electron.exe 改名 + 图标/版本资源
 *   resources/app/             本应用源码（无 asar，窗口代理要用真实 .ps1 路径）
 *   resources/app/assets/      中文输入法 APK
 *   resources/app/plugins/     内置插件
 *   resources/app/node_modules/@napi-rs/lzma   解压系统镜像用
 *   入口 bat                    home / qq / stop / diagnose
 *
 * 用法：
 *   node build/pack.js           轻量版（首次启动下载运行时）
 *   node build/pack.js --full    完整版（把 runtime/ 一起打进去）
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PKG = require(path.join(ROOT, 'package.json'));
const FULL = process.argv.includes('--full');
const OUT = process.env.ZHULIGHTAPK_PACK_OUT
  ? path.resolve(process.env.ZHULIGHTAPK_PACK_OUT)
  : path.join(ROOT, 'dist', FULL ? `zhulightApk-v${PKG.version}-win64-full` : 'zhulightApk-win64-portable');

const APP_NAME = 'zhulightApk';
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');

// ---------------- 工具 ----------------

/**
 * 逐文件复制的递归。
 *
 * 不用 fs.cpSync：Windows 上复制「大量小文件 + 大镜像」的目录树时会偶发
 * EINPROGRESS（Node 错误地报成 "not enough space on the disk"）。
 * 逐文件 copyFileSync 慢一点，但每个文件都是独立 syscall，不会被目录树级竞态打断。
 */
function copy(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copy(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* 占用就留着 */ }
}

function sizeOf(dir) {
  let n = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else { try { n += fs.statSync(full).size; } catch (_) { /* ignore */ } }
    }
  };
  walk(dir);
  return n;
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// ---------------- 前置检查 ----------------

function preflight() {
  console.log('\n[检查]');
  if (!fs.existsSync(ELECTRON_DIST)) {
    throw new Error(`找不到 Electron 运行时：${ELECTRON_DIST}\n请先 pnpm install`);
  }
  console.log('  ✓ Electron 运行时存在');

  const need = ['package.json', 'src/main.js', 'src/preload.js', 'LICENSE'];
  for (const f of need) {
    if (!fs.existsSync(path.join(ROOT, f))) throw new Error(`缺少必需文件：${f}`);
  }
  console.log('  ✓ 必需文件齐全');

  // assets/PinyinIME.apk：漏了用户就打不了中文
  const ime = path.join(ROOT, 'assets', 'PinyinIME.apk');
  if (!fs.existsSync(ime)) {
    console.warn('  ! 缺少 assets/PinyinIME.apk —— 打出来的包没有中文输入法');
  } else {
    console.log(`  ✓ 中文输入法 APK（${mb(fs.statSync(ime).size)}）`);
  }

  // 生产依赖：@napi-rs/lzma 是解压系统镜像的硬依赖，漏了会导致开机即失败
  const deps = Object.keys(PKG.dependencies || {});
  for (const d of deps) {
    const p = path.join(ROOT, 'node_modules', d);
    if (!fs.existsSync(p)) throw new Error(`缺少生产依赖：${d}（运行时必需）`);
  }
  if (deps.length) console.log(`  ✓ 生产依赖 ${deps.length} 个`);
}

// ---------------- 主流程 ----------------

function main() {
  console.log(`\n打包 ${APP_NAME}${FULL ? '（完整版）' : '（轻量版）'}`);
  console.log(`输出 → ${OUT}\n`);
  preflight();

  // 旧产物改名保留，不直接删（打包失败还能拿回上一版）
  if (fs.existsSync(OUT)) {
    const backup = `${OUT}.prev-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try {
      fs.renameSync(OUT, backup);
      console.log(`\n[清理] 旧版本已保留 → ${path.basename(backup)}`);
    } catch (_) {
      throw new Error(`旧目录被占用，请先关掉正在运行的 ${APP_NAME}：${OUT}`);
    }
  }

  // ---- 1. Electron 运行时 ----
  console.log('\n[1] 复制 Electron 运行时');
  copy(ELECTRON_DIST, OUT);
  rmrf(path.join(OUT, 'resources', 'default_app.asar'));
  console.log(`  ✓ 复制完成（${mb(sizeOf(OUT))}）`);

  // ---- 1.1 主程序改名 ----
  const srcExe = path.join(OUT, 'electron.exe');
  const dstExe = path.join(OUT, `${APP_NAME}.exe`);
  if (fs.existsSync(srcExe)) {
    fs.renameSync(srcExe, dstExe);
    console.log(`  ✓ electron.exe → ${APP_NAME}.exe`);
  }

  // ---- 1.2 语言包瘦身 ----
  // Electron 自带 55 种语言共 41MB，界面只有中文，只留中英两份。
  console.log('\n[2] 精简语言包');
  const KEEP_LOCALES = new Set(['zh-CN.pak', 'zh-TW.pak', 'en-US.pak']);
  let localeSaved = 0;
  const locDir = path.join(OUT, 'locales');
  try {
    for (const f of fs.readdirSync(locDir)) {
      if (KEEP_LOCALES.has(f)) continue;
      try { localeSaved += fs.statSync(path.join(locDir, f)).size; } catch (_) { /* ignore */ }
      rmrf(path.join(locDir, f));
    }
    console.log(`  ✓ 保留 zh-CN / zh-TW / en-US，省 ${mb(localeSaved)}`);
  } catch (_) {
    console.log('  ! 没有 locales 目录，跳过');
  }

  // ---- 1.3 去掉无用文件 ----
  // d3dcompiler_47.dll 从 Windows 8.1 起系统自带同名 DLL，删掉后
  // Chromium 会自然用系统的（原版实测界面渲染无差异）。
  // vk_swiftshader.dll / vulkan-1.dll 不能删：GPU 不可用时靠它兜底。
  console.log('\n[3] 移除无用文件');
  let pruneSaved = 0;
  for (const rel of ['d3dcompiler_47.dll', 'LICENSES.chromium.html']) {
    const p = path.join(OUT, rel);
    try {
      pruneSaved += fs.statSync(p).size;
      rmrf(p);
    } catch (_) { /* 本来就没有 */ }
  }
  console.log(`  ✓ 省 ${mb(pruneSaved)}`);

  // ---- 2. 应用本体 ----
  console.log('\n[4] 复制应用本体');
  const appDir = path.join(OUT, 'resources', 'app');
  fs.mkdirSync(appDir, { recursive: true });

  // src / assets / plugins / LICENSE / NOTICE 都要带
  for (const item of ['src', 'assets', 'plugins', 'LICENSE', 'NOTICE.md', 'package.json', 'README.md']) {
    const src = path.join(ROOT, item);
    if (!fs.existsSync(src)) {
      if (item === 'LICENSE') throw new Error('缺少 LICENSE —— MIT 要求随包分发，不能漏');
      console.log(`  ! 跳过 ${item}（不存在）`);
      continue;
    }
    copy(src, path.join(appDir, item));
    console.log(`  ✓ ${item}`);
  }

  // ---- 内置插件备份 ----
  // plugins/pristine/ 放一份原始副本，供「恢复内置插件」用。
  // 用户可能把 examples/ 或 keymaps/ 里的插件删光（实测发生过），
  // 有这份备份就能一键还原，不用重装整个程序。
  const packedPlugins = path.join(appDir, 'plugins');
  const pristine = path.join(packedPlugins, 'pristine');
  rmrf(pristine);
  fs.mkdirSync(pristine, { recursive: true });
  for (const sub of ['examples', 'keymaps']) {
    const from = path.join(packedPlugins, sub);
    if (fs.existsSync(from)) {
      copy(from, path.join(pristine, sub));
      console.log(`  ✓ 备份内置插件 ${sub}/`);
    }
  }

  // plugins/disabled/ 是「用户停用了哪些」的本地状态，不是发布内容。
  // 打出来的包必须从「全部启用」的干净状态开始，否则用户装完发现
  // 插件全部不生效（实测踩过：测试时停用的插件被打进了包里）。
  const packedDisabled = path.join(appDir, 'plugins', 'disabled');
  if (fs.existsSync(packedDisabled)) {
    rmrf(packedDisabled);
    fs.mkdirSync(packedDisabled, { recursive: true });
    console.log('  ✓ 清空 plugins/disabled/（本地停用状态不进包）');
  }

  // settings.json 也不该进包：那是本机的数据目录，不在 app/ 下，
  // 但以防有人把 data 目录塞进源码，这里显式检查一下。
  const straySettings = path.join(appDir, 'settings.json');
  if (fs.existsSync(straySettings)) {
    rmrf(straySettings);
    console.log('  ✓ 移除误带的 settings.json');
  }

  // ---- 2.1 生产依赖 ----
  // @napi-rs/lzma 负责解压 system.img.xz，是运行时硬依赖。
  // 原版踩过这个坑：漏了 node_modules 导致「装完点应用没反应」，
  // 因为镜像展开时抛 Cannot find module '@napi-rs/lzma'，开机直接失败。
  //
  // 第二个坑：napi-rs 的原生二进制放在**平台子包**里
  // （@napi-rs/lzma-win32-x64-msvc），主包 index.js 会去 require 它。
  // pnpm 只把直接依赖链进来，node_modules/@napi-rs/ 下只有 lzma 一个链接，
  // 平台包不在里面 —— 于是打包后报
  //   "Cannot find native binding. npm has a bug related to optional dependencies"
  // 表现为「系统镜像展开失败」，Android 根本起不来。
  // 所以这里除了 scope，还要把 scope 下的**平台子包**一并复制。
  console.log('\n[5] 复制生产依赖');
  const deps = Object.keys(PKG.dependencies || {});
  const destModules = path.join(appDir, 'node_modules');
  for (const dep of deps) {
    const isScoped = dep.startsWith('@');
    if (isScoped) {
      // 作用域包连整个 scope 一起复制：原生二进制常挂在同 scope 下
      const scope = dep.split('/')[0];
      const scopeSrc = path.join(ROOT, 'node_modules', scope);
      if (fs.existsSync(scopeSrc)) {
        copy(scopeSrc, path.join(destModules, scope));
        console.log(`  ✓ ${scope}/（含原生二进制）`);
      }
      // pnpm 的链接目录里只有直接依赖，平台子包在 .pnpm 里。
      // 这里把 scope 下所有 *-win32-x64-msvc 之类的平台包也捞出来，
      // 从 .pnpm store 里按真实路径解析（不能直接 copy，junction 指向 store）。
      const pnpmDir = path.join(ROOT, 'node_modules', '.pnpm');
      if (fs.existsSync(pnpmDir)) {
        for (const entry of fs.readdirSync(pnpmDir)) {
          // 形如 @napi-rs+lzma-win32-x64-msvc@1.5.3
          if (!entry.startsWith(`${scope}+`)) continue;
          // 注意：目录名以 '@' 开头，直接 split('@') 会拿到空串。
          // 去掉 scope 前缀和 '@版本' 后缀，中间那段就是包名。
          const rest = entry.slice(scope.length + 1); // "lzma-win32-x64-msvc@1.5.3"
          const pkgName = `${scope}/${rest.split('@')[0]}`;
          const storePkg = path.join(
            pnpmDir, entry, 'node_modules', pkgName
          );
          if (!fs.existsSync(storePkg)) continue;
          // 只有带 .node 原生二进制的平台包才需要
          const hasNative = fs
            .readdirSync(storePkg)
            .some((f) => f.endsWith('.node'));
          if (!hasNative) continue;
          copy(storePkg, path.join(destModules, pkgName));
          console.log(`  ✓ ${pkgName}（平台原生二进制）`);
        }
      }
    } else {
      const src = path.join(ROOT, 'node_modules', dep);
      if (fs.existsSync(src)) {
        copy(src, path.join(destModules, dep));
        console.log(`  ✓ ${dep}`);
      }
    }
  }

  // ---- 2.3 数据目录 ----
  // 便携版的数据全部落在 <程序目录>\data（见 src/core/store.js）。
  // 预建这个目录：一是首次运行省一次建目录，二是明确告诉用户
  // 「这里就是数据，删程序会一起删」。
  console.log('\n[4.5] 预建数据目录');
  const dataDir = path.join(OUT, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  // 带 UTF-8 BOM：Windows 记事本/资源管理器默认按 GBK 解读无 BOM 的 UTF-8，
  // 写出来的中文会变成乱码（zhulightApk 数据目录 -> zhulightApk 鏁版嵁鐩綍）。
  // 加 BOM 后双击就能正常显示。
  fs.writeFileSync(path.join(dataDir, 'README.txt'), '\uFEFF' + [
    'zhulightApk 数据目录',
    '==================',
    '',
    '运行时、系统镜像、已安装的 Android 应用、设置与日志都存放在这里。',
    '整个文件夹是自包含的：把 zhulightApk 文件夹整体复制走 = 连同数据一起搬走。',
    '删除程序文件夹 = 连同这些数据一起删除（卸载脚本会先提示）。',
    '',
    '占空间最大的是：',
    '  runtime\\   模拟器 + 系统镜像，约 1.5GB（首次启动自动下载）',
    '  avd\\       Android 数据分区（已装应用、快照），6~24GB',
    '',
    '想给包瘦身又不想丢应用：把 data\\avd 换成快捷方式没用 —— 移到别的盘请在',
    '设置里改「安卓数据目录」，程序会记住新位置。',
  ].join('\r\n') + '\r\n', 'utf8');
  console.log(`  ✓ data\\（含说明文件）`);

  // ---- 2.2 完整版：带上运行时 ----
  if (FULL) {
    console.log('\n[6] 复制运行时（完整版）');
    const rtSrc = process.env.ZHULIGHTAPK_RUNTIME_DIR
      || path.join(process.env.APPDATA || '', 'zhulightapk', 'runtime');
    if (!fs.existsSync(rtSrc)) {
      throw new Error(`完整版需要运行时目录，但找不到：${rtSrc}`);
    }
    // 运行时就是数据的一部分，放进 data\runtime，跟轻量版首次下载后的落点一致
    const rtDst = path.join(dataDir, 'runtime');
    copy(rtSrc, rtDst);
    // AVD 是用户数据，不该进安装包
    rmrf(path.join(rtDst, 'avd'));
    rmrf(path.join(rtDst, '_tmp'));
    console.log(`  ✓ 运行时（${mb(sizeOf(rtDst))}）`);
  }

  // ---- 3. 入口 bat ----
  console.log(`\n[${FULL ? '7' : '6'}] 生成入口脚本`);
  const exeName = `${APP_NAME}.exe`;
  const entries = {
    [`${APP_NAME}-home.bat`]: [
      '@echo off',
      'chcp 65001 >nul',
      'rem 进入 Android 桌面',
      'cd /d "%~dp0"',
      `start "" "%~dp0${exeName}"`,
    ],
    [`${APP_NAME}-stop.bat`]: [
      '@echo off',
      'chcp 65001 >nul',
      'rem 停止 Android 引擎（释放内存）',
      'cd /d "%~dp0"',
      `"%~dp0${exeName}" --stop`,
      'timeout /t 2 >nul',
    ],
    [`${APP_NAME}-uninstall.bat`]: [
      '@echo off',
      'chcp 65001 >nul',
      'title zhulightApk 卸载',
      'echo.',
      'echo  zhulightApk 卸载',
      'echo  ────────────────────────────────',
      'echo  便携版：程序和数据在同一个文件夹里（data\\）。',
      'echo  卸载 = 删除整个文件夹：程序、Android 数据、运行时、设置一并清除。',
      'echo.',
      'echo  1. 删除整个便携包（不可撤销）',
      'echo  2. 取消',
      'echo.',
      'set /p CH=请输入 1/2: ',
      'if "%CH%"=="1" goto GO',
      'goto END',
      '',
      ':GO',
      'echo.',
      'echo 警告：将删除整个便携包（程序 + Android 数据 + 运行时 + 设置），不可撤销。',
      'set /p OK=确认请输入 yes: ',
      'if /i not "%OK%"=="yes" goto END',
      'echo.',
      'echo 正在卸载...',
      `"%~dp0${exeName}" --uninstall`,
      'goto END',
      '',
      ':END',
      'timeout /t 8 /nobreak >nul',
    ],
    [`${APP_NAME}-diagnose.bat`]: [
      '@echo off',
      'chcp 65001 >nul',
      'rem 导出诊断报告到 data\\logs 目录',
      'cd /d "%~dp0"',
      `"%~dp0${exeName}" --diagnose`,
      'echo.',
      'echo 报告已写入 %~dp0data\\logs\\',
      'pause',
    ],
  };
  for (const [name, lines] of Object.entries(entries)) {
    // UTF-8 BOM：cmd 才能正确显示中文
    fs.writeFileSync(path.join(OUT, name), lines.join('\r\n') + '\r\n',
      { encoding: 'utf8' });
    console.log(`  ✓ ${name}`);
  }

  // ---- 4. 校验 ----
  console.log('\n[校验]');
  const checks = [
    [`${APP_NAME}.exe`, '主程序'],
    ['resources/app/src/main.js', '应用入口'],
    ['resources/app/src/ui/status.html', '状态页'],
    ['resources/app/plugins/lib/registry.js', '插件运行时'],
    ['resources/app/assets/PinyinIME.apk', '中文输入法'],
    ['resources/app/LICENSE', 'MIT 许可证'],
    ['resources/app/NOTICE.md', '归属说明'],
    ['data/README.txt', '便携数据目录'],
    [`${APP_NAME}-home.bat`, 'home 入口'],
  ];
  let bad = 0;
  for (const [rel, label] of checks) {
    const ok = fs.existsSync(path.join(OUT, rel));
    console.log(`  ${ok ? '✓' : '✘'} ${label}（${rel}）`);
    if (!ok) bad += 1;
  }
  // electron.exe 必须已改名（否则用户会看到两个 exe）
  if (fs.existsSync(path.join(OUT, 'electron.exe'))) {
    console.log('  ✘ electron.exe 仍存在（应该已改名）');
    bad += 1;
  }

  const total = sizeOf(OUT);
  console.log(`\n${'='.repeat(50)}`);
  console.log(`输出目录：${OUT}`);
  console.log(`总大小：${mb(total)}`);
  console.log(bad ? `校验失败 ${bad} 项` : '校验通过');

  if (bad) process.exit(1);

  // ---- 5. 提示下一步 ----
  console.log('\n下一步：');
  console.log(`  1. 双击 ${APP_NAME}.exe 测试`);
  if (!FULL) {
    console.log('  2. 首次启动会下载运行时（约 1.5GB），或先做完整版：');
    console.log('     node build/pack.js --full');
  }
  console.log(`  3. 压成 zip 分发：把整个 ${path.basename(OUT)} 文件夹打包`);
}

try {
  main();
} catch (e) {
  console.error(`\n打包失败：${e.message}`);
  console.error(e.stack);
  process.exit(1);
}