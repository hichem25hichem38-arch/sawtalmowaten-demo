'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function request(action, collection, value) {
  const response = ipcRenderer.sendSync('db:request', { action, collection, value });
  if (!response || !response.ok) throw new Error(response?.error || 'Database request failed');
  return response.result;
}

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  db: {
    get: collection => request('get', collection),
    put: (collection, value) => request('put', collection, value),
    exportAll: () => request('export'),
    importAll: value => request('import', undefined, value)
  },
  reports: { generatePdf: html => ipcRenderer.invoke('report:pdf', html) }
});
