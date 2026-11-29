const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('huida', {
  platform: process.platform,
  windowControl: command => ipcRenderer.invoke('huida:window-control', command),
  call: (action, args) => ipcRenderer.invoke('huida:call', action, args),
  wechatFolder: () => ipcRenderer.invoke('huida:wechat-folder'),
  wechatState: () => ipcRenderer.invoke('huida:wechat-state'),
  wechatSetup: accountId => ipcRenderer.invoke('huida:wechat-setup', accountId),
  wechatInstallTools: () => ipcRenderer.invoke('huida:wechat-install-tools'),
  onWechatSetupProgress: callback => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('huida:wechat-setup-progress', listener);
    return () => ipcRenderer.removeListener('huida:wechat-setup-progress', listener);
  },
  wechatImport: chatId => ipcRenderer.invoke('huida:wechat-import', chatId),
  wechatMessages: (chatId, before) => ipcRenderer.invoke('huida:wechat-messages', chatId, before),
  wechatRemove: chatId => ipcRenderer.invoke('huida:wechat-remove', chatId),
  draftGenerate: (chatId, requestId, manual = false) => ipcRenderer.invoke('huida:draft-generate', chatId, requestId, manual),
  draftLatest: chatId => ipcRenderer.invoke('huida:draft-latest', chatId),
  clipboardCopy: value => ipcRenderer.invoke('huida:clipboard-copy', value)
});
