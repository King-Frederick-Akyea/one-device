const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  onSettings: (fn) => ipcRenderer.on('settings', (_e, s) => fn(s)),
  pairInfo: () => ipcRenderer.invoke('pair:info'),
  resetPairing: () => ipcRenderer.invoke('pair:reset'),
  sharePaths: (paths) => ipcRenderer.invoke('share:paths', paths),
  sharePick: () => ipcRenderer.invoke('share:pick'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  reveal: (id) => ipcRenderer.invoke('item:reveal', id),
  open: (id) => ipcRenderer.invoke('item:open', id),
  copy: (id) => ipcRenderer.invoke('item:copy', id),
  drag: (id) => ipcRenderer.send('item:drag', id),
  relayStatus: () => ipcRenderer.invoke('relay:status'),
  onRelay: (fn) => ipcRenderer.on('relay', (_e, s) => fn(s)),
  platform: process.platform,
});
