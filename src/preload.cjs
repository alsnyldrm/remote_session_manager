const { contextBridge, ipcRenderer, webUtils } = require('electron');

function on(channel, handler) {
  if (typeof handler !== 'function') return () => {};
  const event = (_sender, data) => handler(data);
  ipcRenderer.on(channel, event);
  return () => ipcRenderer.removeListener(channel, event);
}

contextBridge.exposeInMainWorld('desktop', Object.freeze({
  request: (method, route, body) => ipcRenderer.invoke('rsm:request', method, route, body),
  photo: (action) => ipcRenderer.invoke('rsm:photo', action),
  transfer: (action, body) => ipcRenderer.invoke('rsm:transfer', action, body),
  setLanguage: (code, applyNow) => ipcRenderer.invoke('rsm:language', code, applyNow),
  exit: () => ipcRenderer.invoke('rsm:exit'),
  windowState: (action) => ipcRenderer.invoke('rsm:window', action),
  onWindowLayout: (handler) => on('rsm:window-layout', handler),
  betaUpdates: (enabled) => ipcRenderer.invoke('rsm:beta', enabled),
  pendingUpdate: () => ipcRenderer.invoke('rsm:update-pending'),
  decideUpdate: (id, approved) => ipcRenderer.invoke('rsm:update-decision', id, approved),
  onUpdateOffer: handler => on('rsm:update-offer', handler),
  onUpdateProgress: handler => on('rsm:update-progress', handler),
  checkUpdates: () => ipcRenderer.invoke('rsm:update'),
  clipboard: () => ipcRenderer.invoke('rsm:clipboard'),
  terminal: (action, detail) => ipcRenderer.invoke('rsm:terminal',action,detail),
  // Only native File objects can supply local paths. Never expose a path reader.
  uploadDrop: (detail, files) => ipcRenderer.invoke('rsm:sftp-drop', detail,
    Array.isArray(files) ? Array.from(files, file => webUtils.getPathForFile(file)) : []),
  external: (url) => ipcRenderer.invoke('rsm:external',url),
  onTerminal: (handler) => on('rsm:terminal-event',handler),
  rdp: (action, detail) => ipcRenderer.invoke('rsm:rdp', action, detail),
  pointer: (detail) => ipcRenderer.send('rsm:rdp-pointer', detail),
  media: (action, detail) => ipcRenderer.invoke('rsm:media', action, detail),
  activity: () => ipcRenderer.send('rsm:activity'),
  onRdp: (handler) => on('rsm:rdp-event', handler),
  onPresence: (handler) => on('rsm:presence', handler),
  onMedia: (handler) => on('rsm:media-event', handler),
}));
