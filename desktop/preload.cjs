// Schmale Brücke zwischen Oberfläche und Desktop-App (läuft in der Sandbox, daher CommonJS).
// API-Schlüssel (Claude und Drucker) werden nur hineingegeben, nie zurückgelesen.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('textToStlDesktop', {
  getKeyStatus: () => ipcRenderer.invoke('apikey:status'),
  setKey: (key) => ipcRenderer.invoke('apikey:set', String(key)),
  clearKey: () => ipcRenderer.invoke('apikey:clear'),
  getPrinterKeyStatus: () => ipcRenderer.invoke('printerkey:status'),
  setPrinterKey: (key) => ipcRenderer.invoke('printerkey:set', String(key)),
  clearPrinterKey: () => ipcRenderer.invoke('printerkey:clear'),
  onOpenSettings: (callback) => {
    ipcRenderer.on('open-settings', () => callback());
  },
});
