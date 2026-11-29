'use strict';
/**
 * 卸载。
 *
 * 便携版没有安装器，所以「卸载」要自己实现。要处理三件麻烦事：
 *
 *  1. **程序正在运行，删不掉自己**。Windows 会锁住正在执行的 exe。
 *     解法：写一个临时 bat，等主进程退出后再删。bat 自己最后也删掉。
 *
 *  2. **adb 进程可能杀不掉**。某些情况下 adb 由更高权限启动，
 *     Stop-Process / taskkill 都被拒绝访问。解法：留给重启后清理，
 *     并在结果里如实告知用户「有多少没删掉」。
 *
 *  3. **数据可能很大**。用户明确「不要保留」：一律全删（程序 + 数据 + 运行时）。
 *     所以卸载只做一件事：删光，不再分「保留运行时」档。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

const store = require('./store');

/** 数据目录里哪些是「运行时」（体积大、可重下） */
const RUNTIME_DIRS = ['runtime'];

/** 哪些是「用户数据」（应用、设置、日志） */
const USER_DIRS = ['avd', 'apks', 'icons', 'logs'];

/** 归一化路径：用于「是否在某个目录里面」的判断 */
function norm(p) {
  return path.resolve(String(p || '')).toLowerCase().replace(/[\\/]+$/, '');
}

function sameDir(a, b) {
  return norm(a) === norm(b) && !!norm(a);
}

/** child 是否就是 parent 或在 parent 里面 */
function isInside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(p + path.sep);
}

function dirSize(p) {
  let n = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(full);
        else n += fs.statSync(full).size;
      } catch (_) { /* 读不到就不算 */ }
    }
  };
  walk(p);
  return n;
}

function fileSize(p) {
  try { return fs.statSync(p).size; } catch (_) { return 0; }
}

/**
 * 目录看起来像不像本程序的安装根？
 *
 * 便携版允许用户把包解压到任意位置（甚至 D:\安卓 这种浅路径），
 * 所以不能只靠「路径够深」判断安全 —— 但也绝不能因为放宽规则而删掉 D:\。
 * 用**特征文件**兜底：只有确认这就是本程序目录，才允许浅路径。
 */
function looksLikeInstallRoot(dir) {
  const marks = [
    'zhulightApk.exe',
    path.join('resources', 'app', 'package.json'),
    path.join('resources', 'app', 'src', 'main.js'),
    // 开发模式（源码根）
    path.join('src', 'main.js'),
  ];
  try {
    return marks.some((m) => fs.existsSync(path.join(dir, m)));
  } catch (_) {
    return false;
  }
}

/**
 * 校验程序目录是否可安全删除。
 *
 * **必须在任何文件 IO 之前调用**。原实现先 scan() 再检查，
 * 传 'C:\' 会先遍历整个 C 盘才报错 —— 实测卡死两分钟。
 *
 * 拒绝条件：
 *   - 盘符根（C:\）
 *   - 层级太浅且**不像**本程序目录（C:\Temp、C:\Users 这种，误删风险高）
 *   - 系统关键目录
 *   - 用户主目录本身
 *
 * @returns {{ok:boolean, error?:string, resolved?:string}}
 */
function validateRoot(appRoot) {
  if (!appRoot || typeof appRoot !== 'string') {
    return { ok: false, error: '程序目录未提供' };
  }
  let resolved;
  try { resolved = path.resolve(appRoot); } catch (e) {
    return { ok: false, error: `路径无法解析：${e.message}` };
  }

  // 盘符根：C:\ 这种 split 后只剩 1 段 —— 无论如何都拒绝
  const parts = resolved.split(path.sep).filter(Boolean);
  if (parts.length < 2) {
    return { ok: false, error: `拒绝删除盘符根：${resolved}` };
  }
  // 只有 1 层子目录（D:\xxx）时，必须能认出是本程序目录
  if (parts.length < 3 && !looksLikeInstallRoot(resolved)) {
    return { ok: false, error: `路径太浅且不像本程序目录，拒绝删除：${resolved}` };
  }

  const low = resolved.toLowerCase();
  const FORBIDDEN = [
    'c:\\windows', 'c:\\program files', 'c:\\program files (x86)',
    'c:\\users', 'c:\\programdata',
  ];
  for (const f of FORBIDDEN) {
    if (low === f || low === f + '\\') {
      return { ok: false, error: `拒绝删除系统目录：${resolved}` };
    }
  }
  // 用户主目录本身（不是它下面的子目录）
  const home = (os.homedir() || '').toLowerCase();
  if (home && low === home) {
    return { ok: false, error: `拒绝删除用户主目录：${resolved}` };
  }

  return { ok: true, resolved };
}

/**
 * 统计卸载会清掉多少东西。
 *
 * 便携版的数据在程序目录里（<程序目录>\data），所以「程序」和「数据」会有重叠：
 * 删程序目录本身就把数据带走了。这里分开算，是为了让界面能说清楚
 * 「其中多少是数据、多少是程序」，而不是把同一份字节数报两遍。
 *
 * @param {string} appRoot 程序目录（便携包根）
 * @returns {{appRoot:string, dataDir:string, legacyDir:string, insideApp:boolean,
 *            appBytes:number, dataBytes:number, runtimeBytes:number, legacyBytes:number,
 *            items:Array, invalid?:string}}
 */
function scan(appRoot) {
  const dataDir = store.DATA_DIR;
  const legacyDir = store.LEGACY_DATA_DIR;
  const empty = {
    appRoot: '',
    dataDir,
    legacyDir,
    insideApp: isInside(dataDir, appRoot),
    appBytes: 0,
    dataBytes: 0,
    runtimeBytes: 0,
    legacyBytes: 0,
    items: [],
  };

  // 先校验，再碰文件系统
  const v = validateRoot(appRoot);
  if (!v.ok) return { ...empty, invalid: v.error };

  const root = v.resolved;
  const insideApp = isInside(dataDir, root);
  const items = [];
  let dataBytes = 0;
  let runtimeBytes = 0;

  try {
    if (fs.existsSync(dataDir)) {
      for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
        const full = path.join(dataDir, e.name);
        const size = e.isDirectory() ? dirSize(full) : fileSize(full);
        dataBytes += size;
        if (RUNTIME_DIRS.includes(e.name)) runtimeBytes += size;
        items.push({ name: e.name, size, isDir: e.isDirectory() });
      }
    }
  } catch (_) { /* 读不到就当 0 */ }

  // 程序目录总大小；数据在里面时扣掉，避免同一份字节算两次
  const rootBytes = dirSize(root);
  const appBytes = Math.max(0, rootBytes - (insideApp ? dataBytes : 0));

  // 旧版残留在 %APPDATA%，不跟程序目录重叠；数据目录本身在旧目录时（回退模式）不算残留
  let legacyBytes = 0;
  if (legacyDir && !sameDir(legacyDir, dataDir) && !isInside(legacyDir, root)) {
    try { if (fs.existsSync(legacyDir)) legacyBytes = dirSize(legacyDir); } catch (_) { legacyBytes = 0; }
  }

  return {
    appRoot: root,
    dataDir,
    legacyDir,
    insideApp,
    appBytes,
    dataBytes,
    runtimeBytes,
    legacyBytes,
    items,
  };
}

/**
 * 结束所有相关进程。
 *
 * 返回成功停掉的与停不掉的 —— 停不掉的要如实告诉用户，
 * 不能假装卸载干净了然后留下 8 MB 删不掉的垃圾。
 *
 * @returns {Promise<{stopped:string[], failed:string[]}>}
 */
function killProcesses() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      return resolve({ stopped: [], failed: [] });
    }
    // 先试 adb kill-server（比强杀温和，能带走 adb 的子进程）。
    // 数据在便携包内，adb 也跟着在包里；旧版/开发模式则在 %APPDATA%，两处都试。
    const adbCandidates = [
      path.join(store.DATA_DIR, 'runtime', 'platform-tools', 'adb.exe'),
      path.join(store.LEGACY_DATA_DIR, 'runtime', 'platform-tools', 'adb.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    ];
    const adbExe = adbCandidates.find((p) => {
      try { return !!p && fs.existsSync(p); } catch (_) { return false; }
    });
    const afterAdb = () => {
      const names = ['qemu-system-x86_64', 'emulator', 'netsimd', 'adb'];
      // 注意：catch 里的 `$_` 是错误记录，不是进程对象 —— 必须先存进 $p，
      // 否则 FAIL: 后面拼出来是空字符串（实测：卸载提示「这些进程没能结束：」后面啥都没有）。
      const ps = `$n = @(${names.map((x) => `'${x}'`).join(',')}); `
        + 'Get-Process -Name $n -ErrorAction SilentlyContinue | '
        + 'ForEach-Object { $p = $_; try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; '
        + 'Write-Output ("OK:" + $p.ProcessName) } catch { Write-Output ("FAIL:" + $p.ProcessName) } }';
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { timeout: 15000, windowsHide: true }, (_err, stdout) => {
          const stopped = [];
          const failed = [];
          for (const line of String(stdout || '').split(/\r?\n/)) {
            const t = line.trim();
            if (t.startsWith('OK:')) stopped.push(t.slice(3));
            else if (t.startsWith('FAIL:')) failed.push(t.slice(5) || '未知进程');
          }
          resolve({ stopped, failed: [...new Set(failed)] });
        });
    };

    if (fs.existsSync(adbExe)) {
      execFile(adbExe, ['kill-server'], { timeout: 8000, windowsHide: true }, () => afterAdb());
    } else {
      afterAdb();
    }
  });
}

/**
 * 生成「主进程退出后再删自己」的脚本。
 *
 * 为什么必须这样：Windows 不允许删除正在运行的 exe。
 * bat 先等几秒（让主进程退出、释放所有文件句柄），
 * 再用 rmdir 删程序目录，最后删掉自己。
 *
 * @param {object} o
 * @param {string} o.appRoot    程序目录
 * @param {boolean} o.purgeData 是否连数据（运行时）一起删
 * @param {string} o.dataDir    数据目录
 * @param {string} o.legacyDir  旧版数据目录（%APPDATA%）
 * @param {boolean} o.insideApp 数据目录是否就在程序目录里
 * @returns {string} bat 的路径
 */
function buildRemovalScript({ appRoot, purgeData, dataDir, legacyDir, insideApp }) {
  const batPath = path.join(os.tmpdir(), `zhl-uninstall-${Date.now()}.bat`);
  // 数据就在程序目录里时，删程序目录就等于全删；包外才需要单独处理。
  const dataOutside = !insideApp && dataDir && !sameDir(dataDir, appRoot);
  const legacyOutside = legacyDir && !sameDir(legacyDir, dataDir) && !isInside(legacyDir, appRoot);
  const lines = [
    '@echo off',
    // 显式声明代码页 936（GBK），与 bat 文件的编码保持一致。
    // 不声明的话依赖系统默认值，虽然中文 Windows 也是 936，
    // 但显式写出来更可靠（用户可能改过区域设置）。
    'chcp 936 >nul 2>&1',
    'title zhulightApk 卸载',
    'echo.',
    'echo 正在等待程序退出...',
    'timeout /t 4 /nobreak >nul',
    '',
    'echo 清理运行中的进程...',
    'taskkill /F /IM qemu-system-x86_64.exe /T >nul 2>&1',
    'taskkill /F /IM emulator.exe /T >nul 2>&1',
    'taskkill /F /IM netsimd.exe /T >nul 2>&1',
    'taskkill /F /IM adb.exe /T >nul 2>&1',
    'timeout /t 2 /nobreak >nul',
    '',
  ];

  if (dataOutside) {
    // 「不要保留」：数据在程序目录外（回退模式）时也要整目录删除。
    lines.push(
      `echo 删除数据目录（${dataDir}）...`,
      `rmdir /s /q "${dataDir}" >nul 2>&1`,
      'if exist "' + dataDir + '" (',
      '  echo   ! 部分文件被占用，将在重启后可删',
      ') else (',
      '  echo   完成',
      ')',
      '',
    );
  }

  // 旧版 %APPDATA% 残留：便携迁移后通常只剩空壳/被占用的文件，顺手清掉
  if (legacyOutside) {
    lines.push(
      `echo 清理旧版数据残留（${legacyDir}）...`,
      `rmdir /s /q "${legacyDir}" >nul 2>&1`,
      'echo   完成',
      '',
    );
  }

  lines.push(
    'echo 删除程序目录...',
    `cd /d "%TEMP%"`,
    `rmdir /s /q "${appRoot}" >nul 2>&1`,
    'if exist "' + appRoot + '" (',
    '  echo   ! 部分文件被占用，将在重启后可删',
    '  echo   可手动删除: ' + appRoot,
    ') else (',
    '  echo   完成',
    ')',
    '',
    'echo.',
    'echo 卸载完成。',
    'echo.',
    'echo 如有残留（被占用的文件），重启电脑后可手动删除。',
    'timeout /t 6 /nobreak >nul',
    '',
    // 自删：del 自己会失败（正被 cmd 执行），用 start 起一个新 cmd 删旧的
    'start "" /b cmd /c "timeout /t 2 >nul & del /f /q "%~f0" >nul 2>&1"',
  );

  // 编码：必须用 GBK（系统 ANSI，中文 Windows 是 936）。
  //
  // cmd.exe 读取 bat 时按系统代码页解析，不认 UTF-8。路径里只要有中文，
  // 用 UTF-8 写盘的话 rmdir 拿到的就是乱码路径，什么都删不掉
  // （实测：C:\...\卸载测试 用 UTF-8 写 bat 完全失效）。
  //
  // 中文提示文字会因此显示成乱码 —— 可以接受，路径正确才是关键。
  // 需要看懂提示的场景走程序内的对话框，不走 bat。
  const body = lines.join('\r\n') + '\r\n';

  // 编码转换：UTF-8 → GBK(936)。
  //
  // 坑在哪：PowerShell 的 `Get-Content -Encoding UTF8` 读 **无 BOM** 文件时
  // 会按系统 ANSI（936）解析，于是中文在字符串层面就已经是乱码，
  // 再编码成 GBK 等于二次损坏 —— 实测生成的 bat 里「卸载测试」变成了 12 字节
  // 的垃圾（正确应为 8 字节），rmdir 拿到的路径根本不存在。
  //
  // 正确做法：用 WriteAllText 直接写 936 编码的**字符串**，不经过
  // 读文件那一步。字符串通过 stdin 传入，避免任何编码猜测。
  let written = false;
  try {
    const ps = [
      '$ErrorActionPreference = "Stop"',
      '$gbk = [System.Text.Encoding]::GetEncoding(936)',
      // 从 stdin 读 UTF-8 文本（PowerShell 默认按 UTF-8 读 stdin）
      '$text = [System.IO.StreamReader]::new([System.Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8).ReadToEnd()',
      `[System.IO.File]::WriteAllText('${batPath.replace(/'/g, "''")}', $text, $gbk)`,
    ].join('; ');
    const { spawnSync } = require('child_process');
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      input: body,              // Node 会以 UTF-8 写进 stdin
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    written = r.status === 0;
  } catch (_) {
    written = false;
  }

  if (!written) {
    // 兜底：UTF-8 写盘 + 保留 chcp 936 会让中文路径失效，
    // 所以兜底时改成 chcp 65001 版本（英文路径仍可用）
    const fallback = ['@echo off', 'chcp 65001 >nul 2>&1']
      .concat(lines.slice(1).filter((l) => !/^chcp /.test(l)))
      .join('\r\n') + '\r\n';
    try { fs.writeFileSync(batPath, fallback, { encoding: 'utf8' }); } catch (_) { /* ignore */ }
  }
  return batPath;
}

/** 这次卸载实际会释放多少（用于对话框/CLI 显示） */
function estimateFreed(info, purgeData) {
  if (!info || info.invalid) return 0;
  if (info.insideApp) {
    // 数据在包内：删程序目录 = 全删
    return info.appBytes + info.dataBytes + info.legacyBytes;
  }
  const data = purgeData ? info.dataBytes : Math.max(0, info.dataBytes - info.runtimeBytes);
  return info.appBytes + data + info.legacyBytes;
}

/**
 * 执行卸载。
 *
 * 「不要保留」：一律删光 —— 程序 + 数据 + 运行时 + 旧版 %APPDATA% 残留。
 * purgeData 参数保留（API 兼容），但所有入口都传 true；保留分支已移除。
 *
 * @param {object} o
 * @param {string} o.appRoot
 * @param {boolean} [o.purgeData]  忽略（恒为全删）
 * @param {boolean} [o.dryRun]     只算不删（给确认弹窗用）
 * @returns {Promise<{ok:boolean, killed:object, script?:string, freed:number, error?:string}>}
 */
async function uninstall({ appRoot, purgeData = true, dryRun = false }) {
  // 先校验路径，再扫描（顺序很重要，见 validateRoot 注释）
  const v = validateRoot(appRoot);
  if (!v.ok) return { ok: false, error: v.error };

  const info = scan(v.resolved);

  if (dryRun) {
    return { ok: true, dryRun: true, info, freed: estimateFreed(info, purgeData) };
  }

  const resolved = v.resolved;

  const killed = await killProcesses();

  const script = buildRemovalScript({
    appRoot: resolved,
    purgeData,
    dataDir: info.dataDir,
    legacyDir: info.legacyDir,
    insideApp: info.insideApp,
  });

  // 用 detached + unref 起 bat，让它在主进程退出后继续跑
  try {
    spawn('cmd.exe', ['/c', script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }).unref();
  } catch (e) {
    return { ok: false, error: `无法启动卸载脚本：${e.message}`, killed };
  }

  return { ok: true, killed, script, freed: estimateFreed(info, purgeData), info };
}

module.exports = {
  scan,
  uninstall,
  killProcesses,
  buildRemovalScript,
  validateRoot,
  estimateFreed,
  isInside,
  RUNTIME_DIRS,
  USER_DIRS,
};