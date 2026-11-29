'use strict';

/*
 * 本文件保留自 ApkStart（https://github.com/RoutineMiku/apkstart）。
 * Copyright (c) 2026 ApkStart contributors — MIT License。
 * 完整许可文本见项目根目录的 LICENSE 文件。
 * 修改时请保留本声明。
 */

/**
 * 本地持久化：应用清单 + 设置
 *
 * 数据目录：**便携包内**（<程序目录>\data），便携目录不可写才回退
 * %APPDATA%\zhulightapk（MSIX/商店版见下面的 STORE_BUILD 说明）。
 * 可用环境变量 ZHULIGHTAPK_DATA_DIR 显式指定。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { safeFilePart } = require('./pkgname');

/**
 * 是不是 Microsoft Store（MSIX / APPX）打包版？
 *
 * MSIX 的 full-trust 应用会把 `%APPDATA%` / `%LOCALAPPDATA%` 下的**写入**
 * 重定向到 `%LOCALAPPDATA%\Packages\<PackageFamilyName>\LocalCache\...`，
 * 但环境变量和 API 返回的仍然是被重定向前的「真路径」。这会造成两类事故：
 *   1. 我们从 %APPDATA%\zhulightapk 里 spawn 出来的 emulator/adb/qemu 若没有包身份，
 *      按真路径去找文件会「文件不存在」；
 *   2. 用户点「打开数据目录」看到的是空目录。
 * 所以商店版直接把数据目录放到 AppData **之外**（%USERPROFILE%\zhulightapk），
 * 完全不进虚拟化范围，父子进程看到的是同一份真实文件。
 *
 * process.windowsStore 由 Electron 在 MSIX/APPX 环境下注入（普通 node 下是 undefined）。
 */
const STORE_BUILD = (() => {
  try { return !!require('electron').app?.isPackaged && !!process.windowsStore; } catch (_) { return false; }
})();

/** Electron 的 app 对象；在纯 node 下 require('electron') 返回的是路径字符串。 */
function electronApp() {
  try {
    const m = require('electron');
    return (m && m.app) || null;
  } catch (_) {
    return null;
  }
}

/**
 * 程序目录（安装根目录）—— 便携包被解压到的那个文件夹。
 *
 * 注意和 main.js 的 `APP_ROOT` 区分：
 *   APP_ROOT      = <包>\resources\app   （源码 / 内置插件所在，只读发布内容）
 *   INSTALL_ROOT  = <包>                 （exe 所在，卸载删的是它，数据也放它下面）
 */
const EXE_DIR = path.dirname(process.execPath);
const INSTALL_ROOT = (() => {
  const app = electronApp();
  if (app && app.isPackaged) return EXE_DIR;
  // 开发模式（electron .）：exe 是 node_modules 里的 electron.exe，不能当根用
  return path.resolve(__dirname, '..', '..');
})();

const APPDATA_BASE = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
/** 旧版（以及开发模式）的数据目录。迁移源 / 卸载残留清理目标。 */
const LEGACY_DATA_DIR = path.join(APPDATA_BASE, 'zhulightapk');

/**
 * 目录可写探测。
 *
 * 便携包可能被解压到 Program Files、只读网络盘、或者受控文件夹（Windows 的
 * 「受控文件夹访问」会拦掉 exe 旁边一切写入）。这种情况必须退回 %APPDATA%，
 * 宁可数据出包，也不能启动即失败。
 */
function dirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * 数据目录：**默认放进便携包内**（<程序目录>\data），做到「数据不出便携包」。
 *
 * 判定顺序：
 *   1. ZHULIGHTAPK_DATA_DIR 环境变量 —— 显式指定，给测试/多实例/换盘用
 *   2. 商店（MSIX）版 —— 仍放用户目录（见上面的 STORE_BUILD 说明）
 *   3. 已打包且 <exe目录> 可写 —— <exe目录>\data
 *   4. 已打包但不可写 —— 回退 %APPDATA%\zhulightapk（并给出原因，界面提示）
 *   5. 开发模式（electron .）—— %APPDATA%\zhulightapk，不污染源码目录
 */
const ENV_DATA_DIR = String(process.env.ZHULIGHTAPK_DATA_DIR || '').trim();
const IS_PACKAGED = !!(electronApp() && electronApp().isPackaged);

let DATA_DIR;
let PORTABLE = false;
let DATA_FALLBACK_REASON = '';

if (STORE_BUILD) {
  DATA_DIR = path.join(os.homedir(), 'zhulightapk', 'data');
} else if (ENV_DATA_DIR) {
  DATA_DIR = path.resolve(ENV_DATA_DIR);
  PORTABLE = true;
} else if (IS_PACKAGED) {
  const portableDir = path.join(INSTALL_ROOT, 'data');
  if (dirWritable(portableDir)) {
    DATA_DIR = portableDir;
    PORTABLE = true;
  } else {
    DATA_DIR = LEGACY_DATA_DIR;
    DATA_FALLBACK_REASON = `便携目录不可写：${portableDir}`;
  }
} else {
  DATA_DIR = LEGACY_DATA_DIR;
}

const ICON_DIR = path.join(DATA_DIR, 'icons');
const APK_DIR = path.join(DATA_DIR, 'apks');
const APPS_FILE = path.join(DATA_DIR, 'apps.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

const DEFAULT_SETTINGS = {
  // 界面语言：auto = 跟随系统；zh / en / ru / vi / es / pt / ja / ko = 固定。
  // 老用户升级时若配置里没有这个字段，会迁移成 zh（保持升级前的中文界面）。
  uiLanguage: 'auto',
  // 首次语言选择引导是否已处理：全新安装为 false，UI 首次打开弹出选择卡后置 true。
  uiLanguageSelected: true,
  adbPath: '',
  device: '127.0.0.1:5555',
  /**
   * 驱动（兼容补丁）扩展：用户自己写的 JSON 补丁放在数据目录的 drivers/ 下。
   * 这里只记「被用户关掉的 id」——默认全开，坏了能一键关，不用删文件。
   */
  drivers: { state: {}, disabled: [] },
  engine: {
    // 只有一个运行时：自带运行时（builtin）。字段保留是为了兼容老 settings.json 的合并，
    // 读设置时会被强制写回 'builtin'（见 getSettings 的迁移）。
    mode: 'builtin',
    qemuPath: '',
    systemImage: '',
    memoryMB: 0,             // 0 = 由 doctor 按机器内存自动决定
    cores: 0,                // 0 = 自动
    autoMemory: true,        // 零配置：自动推导内存/核心/磁盘/渲染参数
    idleShutdownMinutes: 15,
    startVisible: true,
    // 必须带窗口：无头模式 SurfaceFlinger 不出 VSYNC，应用进程活着但屏幕上什么都没有。
    // 带窗口的模拟器是原生 60fps + 原生鼠标键盘，zhulightapk 只负责把它打扮成应用窗口。
    headless: false,
    gpuMode: 'auto',         // auto = 按 emulator 版本自动挑后端并逐级降级
    // 独显/核显偏好：auto=系统默认 | discrete=独显优先 | integrated=核显优先。
    // 通过 Windows UserGpuPreferences 给 emulator.exe 指定，让 host 渲染真正吃到目标 GPU。
    gpuPreference: 'auto',
    // 上次「拉起就崩」的渲染后端（格式 `<emulator版本>|<gpu>`）；auto 模式下下次把它排到最后，
    // 免得每次开机都先白等 20 多秒再退到软件渲染。升级运行时会自动失效。
    badGpu: '',
    forceTcg: false,         // 保留给高级排障；正常路径已由 doctor 自动回退
    audio: true,             // 安卓应用的声音（提示音/视频）。关闭可省一点 CPU
    // 麦克风输入：默认开启，让应用能用 PC 麦克风（语音/通话/录音）。
    // 关掉后 config.ini 写 hw.audioInput=none，guest 里查不到录音设备。
    microphone: true,
    // ---- 轻量容器（默认全开省资源，用户可逐项关掉）----
    liteMode: true,          // 收敛 vCPU 配额，避免 qemu 占满物理核拖慢 Windows
    // 一句话策略：save（省资源）/ balanced（均衡）/ smooth（流畅，视频·游戏优先）。
    // 界面上只暴露这一个选项，保存时自动翻译成 liteMode / priorityMode / renderSize，
    // 底部仍然保留细项开关给高级用户。
    resourceMode: 'balanced',
    // 数据分区容量（GB）：应用、游戏缓存和它们的更新包都装在这里。
    // 0 = 自动（按磁盘剩余给 6/8GB）。改大后在下次开安卓时**就地扩容**，不丢已装应用。
    dataPartitionGB: 0,
    // 渲染分辨率：越低越流畅、越省电；auto = 按加速状态选 720x1280 / 540x960
    renderSize: 'auto',
    // 网络加速：给模拟器指定国内公共 DNS。安卓默认的 10.0.2.3 要走主机 DNS，
    // VPN / 公司网 / 某些运营商下解析会拖到几百毫秒，视频类应用首屏会明显发卡。
    fastDns: true,
    // 系统语言：开机时由 emulator -prop 注入（guest 里 setprop 会被 SELinux 拒绝）。
    // 默认简体中文。设成 en-US 或 off 就回到镜像原生英文。
    locale: 'zh-CN',
    // 中文输入法：随包带 AOSP 谷歌拼音输入法，开机后静默安装并启用。
    // 系统镜像只带 LatinIME（英文键盘），不装就打不了中文。
    chineseIme: true,
    chineseImeDefault: true,
    // 快照：quickboot 内存快照让二次启动只要几秒，代价是磁盘上多一份约 2~3GB 的
    // ram.bin。磁盘紧张时可以关掉（只影响启动速度，不影响应用数据）。
    keepSnapshot: true,
    // ---- 硬件直通 ----
    // 相机：none=关闭 | webcam=直通主机摄像头 | emulated=模拟相机
    // 默认 emulated：不碰用户摄像头（隐私），但应用不会报「没有相机」。
    camera: 'emulated',
    cameraDevice: 'webcam0',   // 来自 emulator -webcam-list 的 label
    cameraFacing: 'back',      // back | front | both
    // 蓝牙：模拟器不支持主机蓝牙直通，这里只记录「是否显示提示」。
    // 不提供 enable 开关 —— 那会是个永远不生效的假开关。
    bluetoothHint: true,
    // 日志上限（KB）：超过就滚动备份一份，避免长期使用把磁盘写满
    logLimitKB: 2048,
    // 鼠标键位：左键由模拟器原生映射为「确认/点击」，无需开关。
    // 右键返回与平滑滚轮需要低级钩子，但只在应用窗口前台时装，失焦即卸载。
    mouseRightBack: true,    // 右键 = 安卓返回（拦下 Qt 默认的「右键也当点击」误触）
    mouseWheelMode: 'smooth', // smooth = 合并后注入一次滑动 | native = 交给 Qt | off = 不处理
    mouseSideButtons: false, // 侧键返回/前进：默认关闭，开启才多装一项映射
    deepTrim: false,         // 深度裁剪系统后台包（Play 商店/向导等），默认不动系统
    // balanced=让出前台 | performance=qemu Normal | game=qemu High + 低延迟输入
  priorityMode: 'balanced',
    // 预热：启动 zhulightapk 后在后台把安卓环境引导好，第一次点应用几乎不用等。
    // 代价是常驻约 1GB 内存（和 WSA / 应用宝电脑版一样的取舍），可随时关掉。
    prewarm: true,
    // 多窗口（B 方案）：允许同时打开多个应用、各自独立窗口。默认关闭，
    // 保持「开新停旧」的单窗口行为；开启后靠墓碑机制回收后台，资源可控。
    multiWindow: false,
    // 多窗口时保留最近几个后台应用不墓碑化（便于秒切回、不掉登录态）。
    // 0 = 最省内存（只留前台），默认 1。
    keepBackground: 1,
    // 按键映射（游戏键盘→触屏）：默认开启，用户可在设置里关
    keymapEnabled: true,
    // 每应用的按键映射表：{ "com.example.game": [{key:'w',action:'tap',x:0.15,y:0.75}, ...] }
    keymaps: {},
  },
  runtime: {
    dir: '',                 // 空 = <数据目录>\runtime
    qemuUrl: '',             // 手动指定 QEMU 安装包地址
    isoUrl: '',              // 手动指定系统镜像地址
    isoPath: '',             // 系统镜像（ISO）路径（遗留 QEMU 安装模式）
    // 自定义系统镜像目录：指向含 system.img + kernel-ranchu 的目录（Android SDK
    // system-images 结构），优先于内置镜像，配置了就不再联网下载镜像。
    customSysImgDir: '',
    diskPath: '',            // 安装系统的虚拟磁盘
    diskSizeGB: 24,
    headless: false,         // 不显示虚拟机窗口（仅调试）
    installMode: 'guided',   // guided（引导手动安装） | auto（实验性自动安装）
    emulatorUrl: '',         // 手动指定 emulator 包地址（空 = 自动从 SDK 索引解析最新版）
    sysimgUrl: '',           // 手动指定系统镜像包地址
    compatImage: false,      // ARM 兼容模式：改用 Google Play 镜像（内置 native bridge，可装 ARM-only 应用）
    deployFailedAt: 0,       // 上次自动部署失败的时间戳（0=无失败）。失败后 30 分钟内不再自动重下
    // 轻量版的运行时整包：默认从本项目 GitHub Release 下载（与「软件更新」同源），
    // 拿不到时自动退回 dl.google.com 分组件下载。可在这里换成自建镜像地址。
    preferGithubRuntime: false,
    runtimePackUrl: '',
    // GitHub 加速镜像前缀（可选）。国内直连 GitHub Releases 经常只有几十 KB/s，
    // 填成 https://ghfast.top/ 之类的镜像前缀即可把 downloads 请求转过去。
    // 留空 = 直连（也会先用 8 线程分块试，能跑满带宽）。
    mirrorPrefix: '',
    // 下载并发数：分块下载的连接数。默认 8，弱网/被限速时可调到 16。
    downloadConnections: 8,
    // 更新/下载的源选择。auto = 同时问 GitHub 与 Gitee、并对每个下载地址实测
    // 128KB 速度，谁快用谁；也可以强制只走某一边（企业网络只放行一个域名时有用）。
    sourcePreference: 'auto',
    // 自动尝试公共 GitHub 加速镜像（ghfast / gh-proxy）。关掉后只用直连 + 自定义前缀。
    // 这两个是第三方服务，只是转发公开的 release 文件，不涉及账号信息。
    autoMirror: true,
    // Gitee 的 releases 接口对公开仓库也要求 access_token（无 token 直接 404），
    // 想用 Gitee 作为更新源就在这里填一个只读 token；留空则只用 GitHub + 镜像。
    giteeToken: '',
  },
  // 与 Android 共享的文件夹：默认放在数据目录里，随便携包一起走
  sharedDir: path.join(DATA_DIR, 'shared'),
  deviceSharedDir: '/sdcard/zhulightapkShared',
  autoConnect: true,
  createShortcutOnInstall: true,
  createStartMenuShortcut: true, // 开始菜单快捷方式 = 让 Windows 搜索能搜到应用
  shortcutDir: '',           // 空 = 桌面
  freeform: false,           // 共享一个运行时窗口，不再用 Android freeform 小窗
  hideAfterLaunch: false,    // 主进程必须常驻，否则一退出就把 Android 运行时杀掉了
  notifyOnInstall: true,
  autoStart: true,           // 开机自启，默认开启，用户无需设置
  autoDeploy: true,          // 首次运行自动完成全部部署，不再分 1~5 步
  // 启动欢迎卡：lastDate 记录上次自动弹出的日期（手动打开时一天最多一次），
  // disabled = 用户勾了「不再自动弹出」。
  welcome: { lastDate: '', disabled: false },
  /**
   * 自动检测（自动 debug）：定时把机器状态采一遍，把问题清单推给界面。
   * auto = 是否定时跑；intervalMin = 间隔（分钟）；
   * notify = 出现「新的严重问题」时弹系统通知（老问题不重复打扰）。
   */
  debug: { auto: true, intervalMin: 10, notify: true },
  /**
   * 插件开关状态。
   *
   * state: { "<plugin-id>": true|false } —— 用户在状态页对单条插件的显式开关。
   * 它优先于插件文件里的 `enabled` 字段：内置示例默认 enabled:false，
   * 用户点一下「启用」就写进这里，不需要去改安装目录的 JSON
   * （便携包解压后可能被放在只读位置，改不了）。
   *
   * 为什么存在 settings 里而不是插件目录：插件是「跟程序走」的声明式补丁，
   * 但「这台机器上我开哪几条」是用户偏好，属于数据。
   */
  plugins: { state: {} },
  display: {
    mode: 'window',          // window（竖屏窗口，可自由拉伸） | fullscreen（自动适配屏幕）
    portrait: '900x1600',    // 窗口模式的竖屏分辨率，可在设置里调大小
    density: 0,              // 0 = 按分辨率自动推导
    rememberBounds: true,    // 记住每个应用的窗口位置/大小
    autoFullscreenOnLaunch: false,
    // 横屏 = 把 AVD 物理面板换成 1280x720 并重启（唯一能得到正立+铺满的方式）。
    // 持久化在这里，重启 zhulightapk 后仍按这个方向开机。
    landscape: false,
    // 屏幕方向策略：
    //   auto      = 按应用自己声明的方向自动换物理面板（推荐，只有这样画面才能铺满窗口）
    //   landscape = 强制横屏面板
    //   portrait  = 强制竖屏面板
    // 上面的 landscape 字段在 auto 模式下退化成「当前面板实际方向」这个事实，
    // 由 restartForOrientation 写入，不再当偏好去覆盖应用自己的方向。
    orientationMode: 'auto',
    // 平板排版：把 guest 的逻辑密度覆盖成 190dpi（720 宽 → sw606dp ≥ 600dp，
    // 越过 Android 的平板断点）。红果短剧这类应用只有在平板排版下才有双列剧集页，
    // 也是用户要的「平板模式」。关掉就回到镜像默认密度（手机排版）。
    tabletMode: true,
    // 窗口承载方式：false=让模拟器开自己的原生窗口（Qt 直接渲染，方向/缩放/输入
    // 全由它自己管，帧率和拖动都跟手）；
    // true=把安卓画面用 SetParent 塞进 zhulightapk 的壳窗口（观感统一，标题栏带
    // 旋转/最小化/最大化/关闭按钮）。
    // 0.6.0 起默认原生窗口：嵌入模式要把别人的窗口重新布局进自己客户区，
    // 在缩放、旋转、切换应用时会掉帧，还常伴随黑边/坐标错位/铺不满 ——
    // 这类问题在嵌入方式下无法根治，原生窗口从根上绕开。
    // 两种模式仍然都能在设置里选（display.windowEmbed）。
    windowEmbed: false,
    // 镜像内「自动旋转」开关：默认打开（写 guest 的 accelerometer_rotation=1），
    // 面板方向仍由 wm user-rotation lock + set-ignore-orientation-request 决定，
    // 不会被传感器带歪。关掉可回到旧的强制锁定行为。
    autoRotate: true,
  },
};

function ensureDirs() {
  for (const d of [DATA_DIR, ICON_DIR, APK_DIR]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

function readJson(file, fallback) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    // 去掉可能的 UTF-8 BOM。带 BOM 时 JSON.parse 会直接抛错，于是整个配置
    // 静默回落到默认值 —— 用户会看到「设置全丢了」，却完全不知道为什么。
    // 这个文件会被设置页、同步工具、甚至用户手工编辑，必须容忍 BOM。
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  } catch (_) {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDirs();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** 把「旧数据目录下的路径」换算到新数据目录；不在旧目录里就原样返回 */
function remapLegacyPath(p) {
  const raw = String(p || '').trim();
  if (!raw || !PORTABLE) return raw;
  const oldBase = path.resolve(LEGACY_DATA_DIR).toLowerCase();
  const cur = path.resolve(raw).toLowerCase();
  if (cur === oldBase) return DATA_DIR;
  if (!cur.startsWith(oldBase + path.sep)) return raw;
  const rest = path.resolve(raw).slice(path.resolve(LEGACY_DATA_DIR).length);
  return path.join(DATA_DIR, rest.replace(/^[\\/]+/, ''));
}

// ---------------- 旧数据迁移 ----------------

/**
 * Chromium / Electron 自己的 profile 项。
 * 搬迁时要放进 <数据目录>\electron\，跟 app 的 settings.json / runtime 分开，
 * 否则 userData 目录里会混进一堆不认识的文件。
 */
const ELECTRON_PROFILE_NAMES = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache',
  'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache', 'Local Storage',
  'Session Storage', 'Network', 'blob_storage', 'Dictionaries',
  'Shared Dictionary', 'SharedStorage', 'SharedStorage-wal', 'Preferences',
  'Local State', 'lockfile', 'Crashpad', 'WebStorage', 'IndexedDB',
  'File System', 'Service Worker', 'Sync Data',
]);

function dirSizeOf(dir) {
  let n = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(full);
        else n += fs.statSync(full).size;
      } catch (_) { /* 跳过读不到的 */ }
    }
  };
  walk(dir);
  return n;
}

function copyTree(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) copyTree(path.join(src, name), path.join(dst, name));
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

/** 优先 rename（同盘瞬移），跨盘时退回「复制 + 删源」 */
function moveEntry(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    fs.renameSync(src, dst);
    return;
  } catch (e) {
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
    if (e.code === 'EPERM') throw e; // 占用：交给上层记为失败，别复制一半
  }
  copyTree(src, dst);
  fs.rmSync(src, { recursive: true, force: true });
}

/**
 * 把旧版 `%APPDATA%\zhulightapk` 的数据一次性搬进便携包里的 data\。
 *
 * 只在**便携模式 + 便携数据目录还是空的**时执行，绝不覆盖用户现有数据。
 * 同盘用 rename（几 GB 也是瞬间）；跨盘且体积大时不自动搬 ——
 * 启动时静默搬几 GB、窗口半天不出来，用户会以为程序卡死。
 *
 * @param {(msg:string)=>void} [log]
 * @returns {{ok:boolean, migrated:boolean, reason?:string, moved?:number, failed?:string[], bytes?:number}}
 */
function migrateLegacyData(log = () => {}) {
  if (!PORTABLE) return { ok: true, migrated: false, reason: '非便携模式' };
  if (path.resolve(LEGACY_DATA_DIR).toLowerCase() === path.resolve(DATA_DIR).toLowerCase()) {
    return { ok: true, migrated: false, reason: '数据目录就是旧目录' };
  }
  if (!fs.existsSync(LEGACY_DATA_DIR)) return { ok: true, migrated: false, reason: '没有旧数据' };

  const hasCurrent = ['settings.json', 'apps.json', 'runtime', 'avd', 'system-images']
    .some((n) => fs.existsSync(path.join(DATA_DIR, n)));
  if (hasCurrent) return { ok: true, migrated: false, reason: '便携数据已存在，不覆盖' };

  let entries = [];
  try { entries = fs.readdirSync(LEGACY_DATA_DIR); } catch (e) {
    return { ok: false, migrated: false, reason: `读不到旧数据目录：${e.message}` };
  }
  if (!entries.length) {
    try { fs.rmdirSync(LEGACY_DATA_DIR); } catch (_) { /* ignore */ }
    return { ok: true, migrated: false, reason: '旧目录是空的' };
  }

  const bytes = dirSizeOf(LEGACY_DATA_DIR);
  const sameVolume = path.parse(path.resolve(LEGACY_DATA_DIR)).root.toLowerCase()
    === path.parse(path.resolve(DATA_DIR)).root.toLowerCase();
  if (!sameVolume && bytes > 800 * 1024 * 1024) {
    return {
      ok: false,
      migrated: false,
      reason: `旧数据 ${(bytes / 1073741824).toFixed(1)}GB 在另一个盘，自动搬会卡住启动，已跳过`,
    };
  }

  const moved = [];
  const failed = [];
  for (const name of entries) {
    const src = path.join(LEGACY_DATA_DIR, name);
    const dst = ELECTRON_PROFILE_NAMES.has(name)
      ? path.join(DATA_DIR, 'electron', name)
      : path.join(DATA_DIR, name);
    try { moveEntry(src, dst); moved.push(name); } catch (e) {
      failed.push(`${name}（${e.code || e.message}）`);
    }
  }
  // 搬空后连同旧目录一起删掉；删不掉（个别文件被占用）就留着，用户重启后可清
  try { fs.rmdirSync(LEGACY_DATA_DIR); } catch (_) { /* ignore */ }

  log(`migrate legacy: moved=${moved.length} failed=${failed.length} bytes=${bytes}`);
  for (const f of failed) log(`migrate skipped: ${f}`);
  return { ok: failed.length === 0, migrated: moved.length > 0, moved: moved.length, failed, bytes };
}

/**
 * 资源策略 → 具体开关。
 *   save     ：2 vCPU + 低优先级 + 540x960，老笔记本 / 挂机用；
 *   balanced ：vCPU 取物理核的一半（2~4）+ 让出前台 + 720x1280；
 *   smooth   ：不限制 vCPU + 与前台同优先级 + 720x1280，视频与游戏优先。
 * 分辨率先不动 1080p：quickboot 快照指纹与它绑定，改一次就要重冷启动，而 720p
 * 在手机比例的窗口里已经看不出区别，性能却差一档。
 */
function resourcePreset(mode) {
  switch (String(mode || '')) {
    case 'save':
      return { resourceMode: 'save', liteMode: true, priorityMode: 'balanced', renderSize: '540x960' };
    case 'smooth':
      return { resourceMode: 'smooth', liteMode: false, priorityMode: 'game', renderSize: '720x1280' };
    case 'balanced':
    default:
      return { resourceMode: 'balanced', liteMode: true, priorityMode: 'balanced', renderSize: 'auto' };
  }
}

const store = {
  DATA_DIR, ICON_DIR, APK_DIR,
  // 程序目录（便携包根）。卸载删它；数据在它下面的 data\ 里。
  INSTALL_ROOT,
  /** 数据是否落在便携包内（true = 整个包里搬走就是全部数据） */
  PORTABLE,
  /** 便携模式取不到可写目录时的回退原因（空 = 正常） */
  DATA_FALLBACK_REASON,
  /** 旧版数据目录（迁移来源 / 卸载时清理残留用） */
  LEGACY_DATA_DIR,
  IS_PACKAGED,
  // 商店（MSIX）打包版标记：main.js 据此关掉自更新、跳过需要管理员权限的内核驱动安装
  STORE_BUILD,
  migrateLegacyData,

  getSettings() {
    const existing = readJson(SETTINGS_FILE, {});
    const s = deepMerge(DEFAULT_SETTINGS, existing);
    /**
     * 界面语言迁移：设置文件里没有 uiLanguage 的是老用户，保持他们看到的
     * 中文界面；全新安装（没有 settings.json）才默认 auto，按系统语言选。
     * 非法值一律回落到中文，避免手改配置把界面搞成空白。
     */
    const VALID_LANGS = ['auto', 'zh', 'en', 'ru', 'vi', 'es', 'pt', 'ja', 'ko'];
    const freshInstall = !fs.existsSync(SETTINGS_FILE);
    if (existing.uiLanguage === undefined) {
      s.uiLanguage = freshInstall ? 'auto' : 'zh';
    } else if (!VALID_LANGS.includes(s.uiLanguage)) {
      s.uiLanguage = 'zh';
    }
    /**
     * 首次语言选择引导：全新安装且用户还没选过语言时置 false，UI 会在第一次
     * 打开时弹出语言选择卡。老用户/已选过的保持 true，不重复打扰。
     */
    if (existing.uiLanguageSelected === undefined) {
      s.uiLanguageSelected = freshInstall ? false : true;
    }
    /**
     * 0.5.6 起没有第三方底座了：老配置里的 mode=mumu / fydeos / attach，
     * 或者手改出来的任何其它值，一律当 builtin 处理，并把残留的第三方字段删掉。
     *
     * 只在读的时候改内存里的对象，不立刻回写磁盘：设置文件是用户的，等他下次
     * 保存设置时自然落盘；这样「打开一次 zhulightapk 就改了他的 settings.json」不会发生。
     */
    s.engine.mode = 'builtin';
    for (const k of ['mumuPath', 'mumuIndex', 'mumuRenderProfile', 'mumuMemoryGB', 'mumuCores', 'fydeosHost']) {
      delete s.engine[k];
    }
    // 旧版本默认无头运行：应用进程能起来但屏幕上没有窗口，等效于「打不开」。
    // 无条件迁移到带窗口模式，且不再允许通过旧配置把它关掉。
    s.engine.headless = false;
    // 旧版本退出壳层时会杀掉整个 Android 运行时，导致桌面图标点开闪一下就没了。
    s.hideAfterLaunch = false;
    // 旧版本用 Android freeform 小窗，现在整个模拟器窗口就是应用窗口，
    // 应用必须铺满这块屏幕，否则会出现「窗口里再套一个小窗」。
    s.freeform = false;

    /**
     * 数据目录搬进便携包之后的路径纠偏。
     * 老 settings.json 里可能写死了 %APPDATA%\zhulightapk 下的路径
     * （sharedDir / runtime.dir / runtime.avdDir），不改的话运行时和共享目录
     * 还是会往 C 盘写 —— 等于数据又跑出便携包了。
     */
    if (PORTABLE) {
      const OLD_SHARED_DEFAULT = path.join(os.homedir(), 'zhulightapkShared');
      if (!s.sharedDir || s.sharedDir === OLD_SHARED_DEFAULT) {
        s.sharedDir = path.join(DATA_DIR, 'shared');
      } else {
        s.sharedDir = remapLegacyPath(s.sharedDir);
      }
      s.runtime.dir = remapLegacyPath(s.runtime.dir);
      s.runtime.avdDir = remapLegacyPath(s.runtime.avdDir);
    }

    /**
     * 窗口承载方式的最终裁决：**默认必须是模拟器原生窗口**。
     *
     * 0.5.9 曾把所有人强制迁到嵌入模式，结果嵌入方式（SetParent + 反复
     * SetWindowPos 重排别人的窗口）在缩放/旋转/切应用时掉帧，并伴随黑边、
     * 坐标错位、铺不满，是用户反馈最集中的一类问题。原生窗口由模拟器自己
     * 渲染和排布，这些问题不存在，所以默认改回它。
     *
     * 这里不再只看「迁移标记」：只要用户**没有在设置页主动选过**
     * （windowEmbedChosen 由设置页写入），读到的值一律纠正为原生，并存回磁盘。
     * 之前的写法只要 windowEmbedMigrated2 已经是 true 就放手不管，于是老配置里
     * 那句 windowEmbed:true 会一直生效 —— 用户升级后启动看到的仍是美化壳窗口，
     * 却以为「默认设置没改」。判定基准只认「有没有主动选过」，其它标记都不算数。
     */
    try {
      const raw = readJson(SETTINGS_FILE, {});
      const d = (raw && raw.display) || {};
      if (d.windowEmbedChosen !== true && d.windowEmbed !== false) {
        s.display.windowEmbed = false;
        s.display.windowEmbedMigrated2 = true;
        // 立刻回写，保证配置文件本身也回到原生；用户其它字段原样保留。
        writeJson(SETTINGS_FILE, {
          ...raw,
          // 全新安装首次读设置时这里会写盘；把刚算出的语言字段一起落盘，
          // 否则第二次读会把「自己刚创建的文件」误判成老用户配置，语言被迁成中文。
          uiLanguage: s.uiLanguage,
          uiLanguageSelected: s.uiLanguageSelected,
          display: { ...d, windowEmbed: false, windowEmbedMigrated2: true },
        });
      }
    } catch (_) { /* 迁移失败不影响启动，保持读到的值 */ }

    return s;
  },

  saveSettings(patch) {
    const next = deepMerge(this.getSettings(), patch);
    // 只改了「资源策略」时，把它翻译成具体的三个开关，避免两套配置各说各话
    if (patch && patch.engine && patch.engine.resourceMode) {
      Object.assign(next.engine, resourcePreset(next.engine.resourceMode));
    }
    writeJson(SETTINGS_FILE, next);
    return next;
  },

  getApps() {
    const data = readJson(APPS_FILE, { apps: [] });
    return Array.isArray(data.apps) ? data.apps : [];
  },

  saveApps(apps) {
    writeJson(APPS_FILE, { apps });
  },

  upsertApp(app) {
    const apps = this.getApps();
    const i = apps.findIndex((a) => a.package === app.package);
    if (i >= 0) apps[i] = { ...apps[i], ...app };
    else apps.push(app);
    this.saveApps(apps);
    return app;
  },

  removeApp(pkg) {
    const apps = this.getApps().filter((a) => a.package !== pkg);
    this.saveApps(apps);
  },

  getApp(pkg) {
    return this.getApps().find((a) => a.package === pkg) || null;
  },

  iconPath(pkg) {
    // 第二层防御：pkg 来自外部解析的 APK / apps.json，必须锁在数据目录内。
    // 即使有旧版本写入的坏记录，也不能让它拼出 ICON_DIR 之外的路径（issue #2 P0-1）。
    return path.join(ICON_DIR, `${safeFilePart(pkg)}.png`);
  },

  apkPath(pkg, version = 'cur') {
    const v = /^[A-Za-z0-9_-]+$/.test(String(version)) ? version : 'cur';
    return path.join(APK_DIR, `${safeFilePart(pkg)}-${v}.apk`);
  },

  ensureDirs,
  DEFAULT_SETTINGS,
};

module.exports = store;
