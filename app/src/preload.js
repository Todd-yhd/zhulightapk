'use strict';
/**
 * 状态页与主进程之间的桥。
 *
 * 暴露面刻意做小：状态页只能读状态、触发固定动作、拖入 APK。
 * 没有文件系统读写、没有任意命令执行。
 *
 * ⚠️ 关于拖放取文件路径（实测踩过的坑）：
 *   Electron 32 移除了 File.path，33 又**没有** webUtils.getPathForFile
 *   （实测 `typeof webUtils === 'undefined'`）。所以「拖进来直接拿路径」
 *   这条路在当前版本上根本走不通 —— 早期写法让拖放永远静默失败。
 *
 *   现在的做法：渲染层用 FileReader 把文件读成 ArrayBuffer，通过
 *   `saveDroppedFile(name, buffer)` 交给主进程写到临时目录，再安装。
 *   代价是文件内容要走一次 IPC（几百 MB 的包会慢一点），但这是唯一
 *   在 Electron 33 上稳定工作的方式。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zhl', {
  // 读状态
  state: {
    current: () => ipcRenderer.invoke('state:current'),
    onChange: (cb) => {
      const h = (_e, s) => cb(s);
      ipcRenderer.on('state', h);
      return () => ipcRenderer.removeListener('state', h);
    },
  },

  // 固定动作
  retry: () => ipcRenderer.invoke('action:retry'),
  restart: () => ipcRenderer.invoke('action:restart'),
  prepare: () => ipcRenderer.invoke('action:prepare'),
  stop: () => ipcRenderer.invoke('action:stop'),
  openLog: () => ipcRenderer.invoke('action:openLog'),
  openPluginDir: () => ipcRenderer.invoke('action:openPluginDir'),
  openKeymap: () => ipcRenderer.invoke('action:openKeymap'),

  // 卸载
  uninstall: {
    scan: () => ipcRenderer.invoke('uninstall:scan'),
    run: (purgeData) => ipcRenderer.invoke('uninstall:run', purgeData),
  },

  // 性能 / 内存
  perf: {
    status: () => ipcRenderer.invoke('perf:status'),
    setMode: (mode) => ipcRenderer.invoke('perf:setMode', mode),
  },

  // 硬件（摄像头 / 蓝牙 / 屏幕方向）
  hardware: {
    probe: () => ipcRenderer.invoke('hw:probe'),
    setCamera: (mode, device, facing) => ipcRenderer.invoke('hw:setCamera', mode, device, facing),
    setOrientation: (mode) => ipcRenderer.invoke('hw:setOrientation', mode),
  },

  // 插件管理
  plugins: {
    list: () => ipcRenderer.invoke('plugins:list'),
    install: (payload) => ipcRenderer.invoke('plugins:install', payload),
    setEnabled: (id, on) => ipcRenderer.invoke('plugins:setEnabled', id, on),
    restoreBuiltin: () => ipcRenderer.invoke('plugins:restoreBuiltin'),
    remove: (id) => ipcRenderer.invoke('plugins:remove', id),
    saveDropped: (name, buffer) => ipcRenderer.invoke('plugins:saveDropped', name, buffer),
  },
  copyDiagnostics: () => ipcRenderer.invoke('action:copyDiagnostics'),

  // APK
  installApk: (p) => ipcRenderer.invoke('action:installApk', p),
  pickApk: () => ipcRenderer.invoke('action:pickApk'),
  /**
   * 拖放：把文件内容交给主进程落盘再安装。
   * @param {string} name 原始文件名（用来判断扩展名和命名临时文件）
   * @param {ArrayBuffer} buffer 文件内容
   */
  saveDroppedFile: (name, buffer) => ipcRenderer.invoke('action:saveDroppedFile', name, buffer),

  // 窗口控制
  minimize: () => ipcRenderer.send('window:minimize'),
  hide: () => ipcRenderer.send('window:close'),

  // 版本
  version: () => ipcRenderer.invoke('app:version'),
});