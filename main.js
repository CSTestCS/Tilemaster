'use strict';
const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'ico', 'avif'];
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', bmp: 'image/bmp',
  gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', avif: 'image/avif',
};

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1b1d22',
    title: 'Tilemaster',
    icon: path.join(__dirname, 'src', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  // Keep navigation inside the app.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win.webContents.toggleDevTools();
    }
  });
}

ipcMain.handle('open-images', async (_e, opts = {}) => {
  const res = await dialog.showOpenDialog(win, {
    title: opts.title || 'Open texture',
    properties: opts.multi ? ['openFile', 'multiSelections'] : ['openFile'],
    filters: [{ name: 'Images', extensions: IMAGE_EXTS }, { name: 'All files', extensions: ['*'] }],
  });
  if (res.canceled) return [];
  const out = [];
  for (const file of res.filePaths) {
    const buf = await fs.readFile(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    out.push({
      name: path.basename(file),
      dataUrl: `data:${MIME[ext] || 'application/octet-stream'};base64,${buf.toString('base64')}`,
    });
  }
  return out;
});

ipcMain.handle('save-png', async (_e, defaultName, bytes) => {
  const res = await dialog.showSaveDialog(win, {
    title: 'Export PNG',
    defaultPath: defaultName || 'texture.png',
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return null;
  let file = res.filePath;
  if (!/\.png$/i.test(file)) file += '.png';
  await fs.writeFile(file, Buffer.from(bytes));
  return file;
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
