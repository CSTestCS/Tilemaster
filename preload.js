'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tilemaster', {
  openImages: (opts) => ipcRenderer.invoke('open-images', opts),
  savePng: (defaultName, bytes) => ipcRenderer.invoke('save-png', defaultName, bytes),
});
