'use strict';
/**
 * 错误码表与日志归因。
 *
 * 两条原则（沿用原版 doctor.js 的经验教训）：
 *   1. 失败语境才匹配。正常日志里也常出现 vulkan / EGL 字样，
 *      只匹配带 fail / error 的组合，否则会误判。
 *   2. 具体优先于笼统。ACCESS_VIOLATION 排在 GPU_INIT 前面，因为崩溃日志里
 *      通常也带渲染初始化信息，先判崩溃更准。
 *
 * 匹配不到就报 UNKNOWN 并附完整日志，绝不瞎猜——「探测失败不等于有问题」。
 */

const CODES = {
  // ---- E1xxx 环境与权限 ----
  E1101: {
    title: '数据目录不可写',
    hint: '换到非系统盘目录，或改用便携版；也检查一下杀毒软件是否拦截了写入。',
  },
  E1102: {
    title: '磁盘空间不足',
    hint: 'Android 镜像与快照至少需要 3GB 可用空间。清理磁盘，或把数据目录换到其它盘。',
  },
  E1103: {
    title: '系统版本过低',
    hint: '需要 Windows 10 build 19041（2004）或更高版本。',
  },

  // ---- E2xxx 引擎与运行时 ----
  E2101: {
    title: '渲染后端崩溃',
    hint: '显卡渲染后端在启动瞬间崩溃。程序已自动降级重试；若反复出现，请更新显卡驱动，'
      + '或用插件把 gpuMode 固定为 swangle。',
  },
  E2102: {
    title: '启动参数不被接受',
    hint: '模拟器拒绝了当前启动参数。导出诊断，用 AI 生成插件调整 emulatorArgs。',
  },
  E2103: {
    title: '渲染模式不支持',
    hint: '当前模拟器版本不支持该渲染模式。程序已自动按版本切换；仍失败请更新运行时。',
  },
  E2104: {
    title: '内存分配失败',
    hint: '分配给 Android 的内存超出可用量。关闭占内存的程序，或用插件降低 memoryMB。',
  },
  E2105: {
    title: '端口被占用',
    hint: '程序已自动换端口。若反复出现，请退出其它模拟器（MuMu / 雷电 / 蓝叠）后重启。',
  },
  E2106: {
    title: 'AVD 锁残留',
    hint: '上次运行留下了锁文件，程序已自动清理并重试。',
  },
  E2201: {
    title: '没有可用的硬件加速',
    hint: 'Android 会以软件模拟运行，比硬件加速慢 5~10 倍。'
      + '按 Win+R 输入 optionalfeatures，勾选「Windows 虚拟机监控程序平台」后重启；'
      + '注意别只开「虚拟机平台」，那是 WSL2 用的。这不是启动失败。',
  },
  E2202: {
    title: 'CPU 不支持硬件虚拟化',
    hint: '只能软件模拟，速度会明显偏慢。大型应用不建议使用。',
  },
  E2203: {
    title: 'CPU 虚拟化在 BIOS 里没开',
    hint: '重启进 BIOS/UEFI，把 Intel VT-x（Intel）或 SVM Mode（AMD）设为 Enabled。'
      + '联想/戴尔/华硕一般在 Advanced → CPU Configuration 里。',
  },
  E2301: {
    title: '系统镜像缺失或损坏',
    hint: '在状态页点「重新准备运行时」，程序会重新下载 Android 系统镜像。',
  },
  E2302: {
    title: '没有 ARM 转译层',
    hint: '当前镜像不含 ARM 转译层，仅含 ARM 原生库的应用装不上。'
      + '需要切换到 Android 14 Play 镜像（内置 ndk_translation）。',
  },
  E2303: {
    title: '开机超时',
    hint: 'Android 未在限定时间内完成开机。检查磁盘空间与内存是否充足；'
      + '也可以用插件降低 memoryMB 或关掉快照后重试。',
  },
  E2304: {
    title: '数据分区挂载失败',
    hint: 'Android 掉进了 recovery 重启循环。需要重建数据分区（会清空已安装的应用）。',
  },
  E2305: {
    title: '快速启动快照已损坏',
    hint: '快照在保存过程中被打断，程序会作废快照后走冷启动（已装应用和数据不受影响）。',
  },

  // ---- E3xxx 插件 ----
  E3001: { title: '插件结构不合法', hint: '插件没通过 JSON 校验，已被跳过，不影响其它插件。' },
  E3002: { title: '插件使用了未授权的启动参数', hint: '插件只能使用白名单内的参数，该插件已被跳过。' },
  E3003: { title: '插件使用了未授权的配置项', hint: '插件只能修改白名单内的 config.ini 键，该插件已被跳过。' },
  E3004: { title: '插件设置了未授权的环境变量', hint: '只允许 ZHL_ 与 ANDROID_ 前缀，该插件已被跳过。' },
  E3005: { title: '插件使用了未授权的 guest 命令', hint: '插件只能用固定的动词表，该插件已被跳过。' },
  E3006: { title: '插件数值越界', hint: '内存 / 核心数 / 超时等数值超出允许范围，该插件已被跳过。' },
  E3007: {
    title: '插件匹配范围过宽',
    hint: '无差别命中所有机器的插件必须 priority<=0，否则会覆盖掉针对性补丁。该插件已被跳过。',
  },
  E3008: { title: '插件缺少证据', hint: '插件没有说明要解决什么症状，无法判断是否对症。该插件已被跳过。' },

  // ---- E4xxx 依赖库 ----
  E2401: {
    title: '缺少 Visual C++ 运行库',
    hint: '安装 vc_redist.x64.exe 后重试。模拟器与 qemu 都依赖 msvcp140 / vcruntime140。',
  },
  E2402: {
    title: '运行时组件不完整',
    hint: '模拟器或 adb 缺失/无法运行。点「开始准备」会重新下载并安装；'
      + '若反复失败，检查杀毒软件是否拦截了 runtime 目录。',
  },
  E2403: {
    title: '下载失败后的冷却期',
    hint: '上次下载失败后有一段冷却时间，期间不会自动重试。确认网络正常后点「重试」即可立即开始。',
  },
  E2404: {
    title: '下载中断',
    hint: '下载过程中连接断了。已下载的部分会保留，重试时只补没下完的块，不会从 0 开始。',
  },
  E2405: {
    title: '下载连接不稳定',
    hint: '网络抖动导致部分数据块反复失败。已下载的部分会保留；'
      + '换个网络环境或稍后重试通常就好。',
  },
  E2406: {
    title: '下载内容不完整',
    hint: '下到的文件与服务器声明的大小不符，已作废。重试会重新下载这一部分。',
  },
  E2407: {
    title: '磁盘空间不足',
    hint: '运行时组件与系统镜像需要约 5GB 可用空间。清理磁盘或把数据目录换到其它盘。',
  },

  // ---- E5xxx 设备连接 ----
  E2501: {
    title: 'adb 连接超时',
    hint: '安卓环境已启动但 adb 连不上。重启运行时；也检查是否有其它程序占用 5044 端口。',
  },
  E2502: { title: '设备处于离线状态', hint: '程序会重启 adb server；仍失败则重启运行时。' },
  E2503: {
    title: '调试未授权',
    hint: 'Android 弹出了「允许 USB 调试吗」但没有人点。切到 Android 桌面点「允许」。',
  },
  E2504: { title: 'adb 服务版本冲突', hint: '程序会 kill-server 后重启。' },

  // ---- E6xxx 应用启动 ----
  E2601: { title: '应用未安装', hint: '先把 APK 拖进状态页安装，或用 --status 页面的「选择 APK」。' },
  E2602: {
    title: '应用启动后立即退出',
    hint: '可能是 ABI 不匹配或应用带反模拟检测。诊断信息里有崩溃栈。',
  },
  E2603: { title: '找不到可启动入口', hint: '尝试切换到 ARM 兼容镜像后重试。' },
  E2604: {
    title: '应用与 ARM 转译层不兼容',
    hint: '需要切换到 Android 14 Play 镜像，新版转译层已修复此类断言。',
  },

  // ---- E7xxx APK 安装 ----
  E2701: { title: 'APK 无法解析', hint: '文件可能已损坏，重新下载安装包。' },
  E2702: {
    title: 'ABI 不匹配',
    hint: '应用只含 ARM 原生库，当前镜像跑不了。需要切换到 ARM 兼容镜像（含 native bridge）。',
  },
  E2703: { title: '不允许版本降级', hint: '已安装的版本更高，需要先卸载旧版本。' },
  E2704: { title: '安卓数据分区空间不足', hint: '清理数据分区，或用插件增大 dataPartitionGB。' },
  E2705: { title: '系统拒绝解析 APK', hint: '文件损坏或签名异常。' },
  E2706: { title: '签名冲突', hint: '已安装同名应用但签名不同，需要先卸载旧版本。' },
  E2707: { title: '安装超时', hint: '检查磁盘性能；大体积安装包需要更长时间。' },

  UNKNOWN: {
    title: '未知错误',
    hint: '程序没能识别出具体原因。请点「复制诊断信息」把内容贴给 AI，可以据此生成适配插件。',
  },
};

/**
 * 日志归因表。顺序即优先级：从上往下第一个命中的生效。
 * 每条都只在「失败语境」下匹配，避免正常日志误判。
 */
const RULES = [
  {
    code: 'E2101',
    re: /emulator exit 3221225477|exit code 3221225477|0xC0000005|STATUS_ACCESS_VIOLATION/i,
  },
  {
    code: 'E2106',
    re: /already running|lock file|AVD is in use|emulator is running/i,
  },
  {
    code: 'E2105',
    re: /port.*(in use|busy)|Address already in use|Failed to (setup|bind).*console/i,
  },
  {
    code: 'E2104',
    re: /Cannot allocate memory|not enough memory|commit charge|Failed to allocate|out of memory/i,
  },
  {
    code: 'E2305',
    re: /snapshot.*(corrupt|invalid|failed)|ram\.(bin|img).*(invalid|truncated)|Failed to load snapshot/i,
  },
  {
    code: 'E2301',
    re: /system\.img.*(missing|not found|corrupt)|kernel-ranchu.*(missing|not found)|invalid magic|verity.*fail|boot loop/i,
  },
  {
    code: 'E2304',
    re: /mount.*failed|fs_mgr.*(fail|error)|entering recovery/i,
  },
  {
    code: 'E2401',
    re: /0xc0000135|STATUS_DLL_NOT_FOUND|missing DLL|Qt6.*not found|MSVCP140|VCRUNTIME/i,
  },
  {
    code: 'E2103',
    re: /Unknown option|invalid .*-gpu|Unrecognized .*gpu|Unsupported gpu/i,
  },
  {
    code: 'E2201',
    re: /x86_64 emulation currently requires hardware acceleration|acceleration.*not (installed|available|supported)|WHPX.*(not|failed)|AEHD.*(not|failed)|ERROR_ACCESS_DENIED/i,
  },
  {
    // 渲染初始化失败：必须在 ACCESS_VIOLATION 之后判，且只匹配失败语境
    code: 'E2101',
    re: /Failed to initialize GL emulation|Could not initialize (OpenGL|emulated framebuffer)|Failed to create .*GLES|EGL_(BAD|NOT_INITIALIZED|CONTEXT_LOST)|Failed to (load|initialize) .*vulkan|vulkan.*(failed|error)|ANGLE.*(fail|error)/i,
  },
  {
    code: 'E2604',
    re: /DoBadTrampoline|libndk_translation|UnsatisfiedLinkError|dlopen failed/i,
  },

  // ---- 部署 / 下载阶段 ----
  // 放在最后：前面都是「启动后」的判断，部署阶段的文案不该抢它们的位。
  // 这些规则只在日志里出现下载语境时才命中，不会误伤正常启动。
  {
    // 历史 bug 的痕迹：下载到 99% 时某块重试耗尽，代码把整个文件删了，
    // 上层再 stat 就报 ENOENT。用户看到「找不到文件」完全想不到是下载失败。
    // 现在归到「下载中断」，并且续传已修好（不再删已下好的部分）。
    code: 'E2404',
    re: /所有下载源均失败|ENOENT.*stat.*\.zip|no such file or directory.*\.zip/i,
  },
  {
    code: 'E2407',
    re: /ENOSPC|no space left on device/i,
  },
  {
    code: 'E2406',
    re: /下载不完整|安装包(不完整|损坏)|assertComplete/i,
  },
  {
    code: 'E2405',
    re: /分块(下载)?失败|连接停滞|连接被中断|分块响应超出请求范围|分块未完整返回/i,
  },
];

/**
 * 从日志文本里归因。
 * @param {string|string[]} lines
 * @returns {{code:string, title:string, hint:string, matched:string}}
 */
function diagnose(lines) {
  const text = (Array.isArray(lines) ? lines.join('\n') : String(lines || '')).slice(-24000);
  for (const r of RULES) {
    const m = r.re.exec(text);
    if (m) {
      const meta = CODES[r.code] || CODES.UNKNOWN;
      return { code: r.code, title: meta.title, hint: meta.hint, matched: m[0].slice(0, 200) };
    }
  }
  const meta = CODES.UNKNOWN;
  return { code: 'UNKNOWN', title: meta.title, hint: meta.hint, matched: '' };
}

/** 按错误码取文案 */
function describe(code) {
  const meta = CODES[code] || CODES.UNKNOWN;
  return {
    code: code && CODES[code] ? code : 'UNKNOWN',
    title: meta.title,
    hint: meta.hint,
  };
}

/** 从 adb 安装错误原文映射到错误码 */
function fromInstallError(raw) {
  const s = String(raw || '');
  if (/INSTALL_FAILED_NO_MATCHING_ABIS/i.test(s)) return describe('E2702');
  if (/INSTALL_FAILED_VERSION_DOWNGRADE/i.test(s)) return describe('E2703');
  if (/INSTALL_FAILED_INSUFFICIENT_STORAGE/i.test(s)) return describe('E2704');
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE/i.test(s)) return describe('E2706');
  if (/INSTALL_PARSE_FAILED/i.test(s)) return describe('E2705');
  if (/timeout|超时/i.test(s)) return describe('E2707');
  if (/DoBadTrampoline|libndk_translation|UnsatisfiedLinkError/i.test(s)) return describe('E2604');
  return describe('UNKNOWN');
}

module.exports = { CODES, RULES, diagnose, describe, fromInstallError };
