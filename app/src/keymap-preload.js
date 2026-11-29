'use strict';
/**
 * 按键映射编辑器的 preload。
 *
 * 与主状态页分开：编辑器需要的能力（截图、读写映射表）和主页面不同，
 * 暴露面按最小权限给，编辑器坏了也影响不到主流程。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zhl', {
  keymap: {
    choices: () => ipcRenderer.invoke('keymap:choices'),
    list: () => ipcRenderer.invoke('keymap:list'),
    installed: () => ipcRenderer.invoke('keymap:installed'),
    get: (pkg) => ipcRenderer.invoke('keymap:get', pkg),
    set: (pkg, mappings) => ipcRenderer.invoke('keymap:set', pkg, mappings),
    remove: (pkg) => ipcRenderer.invoke('keymap:remove', pkg),
    screenshot: () => ipcRenderer.invoke('keymap:screenshot'),
  },
  closeEditor: () => ipcRenderer.send('keymap:close'),
});