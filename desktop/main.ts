/**
 * Desktop-App (Electron): startet den lokalen Server mit Editor und API und zeigt ihn in einem Fenster.
 * Der Claude-API-Schlüssel wird mit safeStorage (macOS-Schlüsselbund) verschlüsselt im Benutzerordner abgelegt
 * und gelangt nie in die Weboberfläche.
 */
import { app, BrowserWindow, ipcMain, Menu, safeStorage, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { cpSync, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { loadDotEnv } from '../server/api.ts';
import { resetClient } from '../server/generate.ts';
import { setPrinterKey } from '../server/printer.ts';
import { createAppServer } from '../server/static.ts';
import { PRINTER_KEY_PATTERN } from '../shared/printer.ts';

process.env.TEXT2STL_DESKTOP = '1';

/** Fester Port, damit die automatische Sicherung (localStorage, je Adresse) beim nächsten Start wieder da ist. */
const PREFERRED_PORT = 51807;
const KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{20,}$/;

type KeySource = 'app' | 'env' | 'none';
let keySource: KeySource = 'none';
let origin = '';
let win: BrowserWindow | null = null;

const keyFile = () => join(app.getPath('userData'), 'api-key.bin');

async function loadStoredKey(): Promise<void> {
  try {
    const data = await readFile(keyFile());
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
    const { result } = await safeStorage.decryptStringAsync(data);
    if (KEY_PATTERN.test(result)) {
      process.env.ANTHROPIC_API_KEY = result;
      keySource = 'app';
    }
  } catch {
    // Keine oder unlesbare Datei → kein gespeicherter Schlüssel.
  }
}

async function storeKey(key: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Verschlüsselter Speicher (Schlüsselbund) ist nicht verfügbar.');
  }
  const encrypted = await safeStorage.encryptStringAsync(key);
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(keyFile(), encrypted, { mode: 0o600 });
  process.env.ANTHROPIC_API_KEY = key;
  keySource = 'app';
  resetClient();
}

async function clearKey(): Promise<void> {
  await rm(keyFile(), { force: true });
  delete process.env.ANTHROPIC_API_KEY;
  keySource = 'none';
  resetClient();
}

// ---------- API-Schlüssel des Druckers (OctoPrint/Moonraker) ----------
const printerKeyFile = () => join(app.getPath('userData'), 'printer-key.bin');
let hasPrinterKey = false;

async function loadPrinterKey(): Promise<void> {
  try {
    const data = await readFile(printerKeyFile());
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return;
    const { result } = await safeStorage.decryptStringAsync(data);
    if (PRINTER_KEY_PATTERN.test(result)) {
      setPrinterKey(result);
      hasPrinterKey = true;
    }
  } catch {
    // Kein gespeicherter Drucker-Schlüssel.
  }
}

async function storePrinterKey(key: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Verschlüsselter Speicher (Schlüsselbund) ist nicht verfügbar.');
  }
  const encrypted = await safeStorage.encryptStringAsync(key);
  await mkdir(app.getPath('userData'), { recursive: true });
  await writeFile(printerKeyFile(), encrypted, { mode: 0o600 });
  setPrinterKey(key);
  hasPrinterKey = true;
}

async function clearPrinterKey(): Promise<void> {
  await rm(printerKeyFile(), { force: true });
  setPrinterKey(null);
  hasPrinterKey = false;
}

/** IPC nur von der eigenen Oberfläche annehmen. */
function fromApp(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  return origin !== '' && (url === origin || url.startsWith(origin + '/'));
}

function registerIpc(): void {
  ipcMain.handle('apikey:status', (event) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    return { source: keySource };
  });
  ipcMain.handle('apikey:set', async (event, value: unknown) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    const key = typeof value === 'string' ? value.trim() : '';
    if (!KEY_PATTERN.test(key)) {
      return { ok: false, error: 'Das ist kein gültiger API-Schlüssel. Er beginnt mit „sk-ant-“ (nicht die Schlüssel-ID „apikey_…“).' };
    }
    try {
      await storeKey(key);
      return { ok: true, source: keySource };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Speichern fehlgeschlagen.' };
    }
  });
  ipcMain.handle('apikey:clear', async (event) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    await clearKey();
    return { ok: true, source: keySource };
  });
  ipcMain.handle('printerkey:status', (event) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    return { stored: hasPrinterKey };
  });
  ipcMain.handle('printerkey:set', async (event, value: unknown) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    const key = typeof value === 'string' ? value.trim() : '';
    if (!PRINTER_KEY_PATTERN.test(key)) return { ok: false, error: 'Der Drucker-Schlüssel hat ein ungültiges Format.' };
    try {
      await storePrinterKey(key);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Speichern fehlgeschlagen.' };
    }
  });
  ipcMain.handle('printerkey:clear', async (event) => {
    if (!fromApp(event)) throw new Error('Nicht erlaubt.');
    await clearPrinterKey();
    return { ok: true };
  });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startServer(): Promise<string> {
  const server = createAppServer(join(app.getAppPath(), 'dist'));
  let port: number;
  try {
    port = await listen(server, PREFERRED_PORT);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err;
    // Port belegt (anderes Programm) → freien Port nehmen; die Browser-Sicherung ist dann leer.
    console.warn(`[desktop] Port ${PREFERRED_PORT} ist belegt, weiche auf einen freien Port aus.`);
    port = await listen(server, 0);
  }
  app.on('will-quit', () => server.close());
  return `http://127.0.0.1:${port}`;
}

function openSettings(): void {
  win?.webContents.send('open-settings');
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: `Über ${app.name}` },
              { type: 'separator' },
              { label: 'Einstellungen …', accelerator: 'CmdOrCtrl+,', click: openSettings },
              { type: 'separator' },
              { role: 'hide', label: `${app.name} ausblenden` },
              { role: 'hideOthers', label: 'Andere ausblenden' },
              { role: 'unhide', label: 'Alle einblenden' },
              { type: 'separator' },
              { role: 'quit', label: `${app.name} beenden` },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'Bearbeiten',
      submenu: [
        // Im 3D-Editor fängt die Oberfläche ⌘Z/⌘A selbst ab; in Textfeldern greifen diese Einträge.
        { role: 'undo', label: 'Widerrufen' },
        { role: 'redo', label: 'Wiederholen' },
        { type: 'separator' },
        { role: 'cut', label: 'Ausschneiden' },
        { role: 'copy', label: 'Kopieren' },
        { role: 'paste', label: 'Einfügen' },
        { role: 'selectAll', label: 'Alles auswählen' },
      ],
    },
    {
      label: 'Darstellung',
      submenu: [
        { role: 'resetZoom', label: 'Originalgröße' },
        { role: 'zoomIn', label: 'Vergrößern' },
        { role: 'zoomOut', label: 'Verkleinern' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Vollbild' },
        ...(app.isPackaged
          ? []
          : ([{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] satisfies MenuItemConstructorOptions[])),
      ],
    },
    {
      label: 'Fenster',
      submenu: [
        { role: 'minimize', label: 'Im Dock ablegen' },
        { role: 'zoom', label: 'Zoomen' },
        ...(process.platform === 'darwin' ? [] : [{ label: 'Einstellungen …', accelerator: 'CmdOrCtrl+,', click: openSettings }]),
        { role: 'close', label: 'Fenster schließen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: app.name,
    backgroundColor: '#14161b',
    show: false,
    webPreferences: {
      preload: join(app.getAppPath(), 'desktop', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(origin);
}

function hardenContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    // Nur die eigene Oberfläche im Fenster; Links nach außen öffnen im Standardbrowser.
    contents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      try {
        const u = new URL(url);
        if (u.protocol === 'https:') setImmediate(() => void shell.openExternal(u.toString()));
      } catch {
        /* ungültige URL ignorieren */
      }
      return { action: 'deny' };
    });
  });
}

/**
 * Die App hieß früher „Text to STL“. Deren Daten (automatische Sicherung, Einstellungen) einmalig übernehmen.
 * Der API-Schlüssel ist an den alten Schlüsselbundeintrag gebunden und muss neu eingetragen werden.
 */
function migrateOldUserData(): void {
  const target = app.getPath('userData');
  const old = join(app.getPath('appData'), 'Text to STL');
  if (existsSync(target) || !existsSync(old)) return;
  try {
    cpSync(old, target, { recursive: true, filter: (src) => !src.endsWith('api-key.bin') && !/Singleton/.test(src) });
  } catch (err) {
    console.warn('[desktop] Alte Daten konnten nicht übernommen werden:', err);
  }
}

// Vor der Einzelinstanz-Sperre, denn die legt den neuen Datenordner bereits an.
migrateOldUserData();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.setName('FormForge');
  hardenContents();
  registerIpc();

  app
    .whenReady()
    .then(async () => {
      // Beim Entwickeln (npm run desktop) gilt auch die .env im Projektordner.
      if (!app.isPackaged) loadDotEnv(app.getAppPath());
      if (process.env.ANTHROPIC_API_KEY) keySource = 'env';
      await loadStoredKey();
      await loadPrinterKey();
      origin = await startServer();
      buildMenu();
      createWindow();
    })
    .catch((err) => {
      console.error('[desktop] Start fehlgeschlagen:', err);
      app.quit();
    });

  app.on('activate', () => {
    if (!win && origin) createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
