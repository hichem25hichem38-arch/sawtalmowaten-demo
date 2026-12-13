'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { RealmStore } = require('./realm-store');

let mainWindow;
let store;

function registerDatabaseIpc() {
  ipcMain.on('db:request', (event, request) => {
    try {
      let result;
      if (request.action === 'get') result = store.get(request.collection);
      else if (request.action === 'put') { store.put(request.collection, request.value); result = true; }
      else if (request.action === 'export') result = store.exportAll();
      else if (request.action === 'import') { store.importAll(request.value); result = true; }
      else throw new Error(`Unknown database action: ${request.action}`);
      event.returnValue = { ok: true, result };
    } catch (error) {
      event.returnValue = { ok: false, error: error.message };
    }
  });
  ipcMain.handle('report:pdf', async (_event, html) => {
    const save = await dialog.showSaveDialog(mainWindow, { title: 'حفظ تقرير الحالات المكتملة', defaultPath: 'completed-complaints-report.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (save.canceled || !save.filePath) return { canceled: true };
    const reportWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    try {
      await reportWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      const pdf = await reportWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: true, margins: { marginType: 'default' } });
      await fs.promises.writeFile(save.filePath, pdf);
      return { canceled: false, filePath: save.filePath };
    } finally { reportWindow.close(); }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1050,
    minHeight: 680,
    backgroundColor: '#F4F6F9',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'phase1index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('mailto:') || url.startsWith('https://')) { shell.openExternal(url); return { action: 'deny' }; }
    return { action: 'allow' };
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  if (process.argv.includes('--dev')) mainWindow.webContents.openDevTools();
}

app.whenReady().then(() => {
  store = new RealmStore(path.join(app.getPath('userData'), 'citizen-complaints.realm'));
  registerDatabaseIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (store) store.close(); });
