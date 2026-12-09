/**
 * „An Drucker senden“: Adressprüfung, Schutz vor Zugriffen außerhalb des lokalen Netzes
 * und Upload gegen nachgebaute OctoPrint-/Moonraker-Endpunkte.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleApi } from '../server/api.ts';
import { isLocalAddress, setPrinterKey } from '../server/printer.ts';
import { normalizePrinterUrl, printerFilename } from '../shared/printer.ts';

interface Received {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

let app: Server;
let appBase: string;
let fake: Server;
let fakeBase: string;
let received: Received[] = [];
let fakeStatus = 0;

beforeAll(async () => {
  app = createServer(async (req, res) => {
    if (!(await handleApi(req, res))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
  appBase = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

  // Nachbau der Drucker-Endpunkte
  fake = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const json = (status: number, body: unknown) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (fakeStatus) return json(fakeStatus, { error: 'nein' });
      if (req.url === '/api/version') return json(200, { api: '0.1', server: '1.11.2', text: 'OctoPrint 1.11.2' });
      if (req.url === '/api/files/local') return json(201, { done: true, files: { local: { name: 'x.gcode' } } });
      if (req.url === '/server/info') return json(200, { result: { klippy_state: 'ready', moonraker_version: 'v0.9.3' } });
      if (req.url === '/server/files/upload') return json(201, { result: { item: { path: 'x.gcode' }, print_started: false } });
      if (req.url?.startsWith('/redirect')) return res.writeHead(302, { Location: 'http://example.com/' }).end();
      json(404, {});
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});

afterAll(async () => {
  setPrinterKey(null);
  await new Promise<void>((r) => app.close(() => r()));
  await new Promise<void>((r) => fake.close(() => r()));
});

beforeEach(() => {
  received = [];
  fakeStatus = 0;
  setPrinterKey(null);
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${appBase}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

const GCODE = ';FormForge\nG28\nG1 X10 Y10 E1\n';

describe('Adressen', () => {
  it('normalizePrinterUrl ergänzt http:// und entfernt den Schrägstrich am Ende', () => {
    expect(normalizePrinterUrl('octopi.local')).toBe('http://octopi.local');
    expect(normalizePrinterUrl(' http://192.168.1.50:5000/ ')).toBe('http://192.168.1.50:5000');
    expect(normalizePrinterUrl('https://drucker.fritz.box/octoprint/')).toBe('https://drucker.fritz.box/octoprint');
  });

  it('normalizePrinterUrl lehnt gefährliche oder unklare Adressen ab', () => {
    expect(() => normalizePrinterUrl('')).toThrow();
    expect(() => normalizePrinterUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => normalizePrinterUrl('ftp://drucker')).toThrow(/http/);
    expect(() => normalizePrinterUrl('http://user:pw@octopi.local')).toThrow(/Zugangsdaten/);
    expect(() => normalizePrinterUrl('http://octopi.local/?x=1')).toThrow(/Parameter/);
  });

  it('isLocalAddress erkennt lokale und öffentliche Adressen', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.178.20', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::5', '::ffff:192.168.1.2']) {
      expect(isLocalAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', '0.0.0.0', '2001:4860:4860::8888', '::ffff:8.8.8.8', 'octopi.local', '']) {
      expect(isLocalAddress(ip), ip).toBe(false);
    }
  });

  it('printerFilename erzeugt sichere Dateinamen', () => {
    expect(printerFilename('Mein Modell (v2)')).toBe('Mein_Modell_v2.gcode');
    expect(printerFilename('Größe ä/ö "x"')).toBe('Groesse_ae_oe_x.gcode');
    expect(printerFilename('Café')).toBe('Cafe.gcode');
    expect(printerFilename('')).toBe('formforge.gcode');
    expect(printerFilename('../../etc/passwd')).toBe('etc_passwd.gcode');
    expect(printerFilename('teil.gcode')).toBe('teil.gcode');
  });
});

describe('API /api/printer', () => {
  it('lehnt fremde Herkunft und Nicht-JSON ab', async () => {
    const foreign = await post('/api/printer/test', { target: { kind: 'octoprint', url: fakeBase } }, { Origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    const plain = await fetch(`${appBase}/api/printer/upload`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    expect(plain.status).toBe(415);
    const get = await fetch(`${appBase}/api/printer/test`);
    expect(get.status).toBe(405);
    expect(received).toHaveLength(0);
  });

  it('validiert die Eingaben', async () => {
    expect((await post('/api/printer/test', { target: { kind: 'prusa', url: fakeBase } })).status).toBe(400);
    expect((await post('/api/printer/test', { target: { kind: 'octoprint', url: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await post('/api/printer/test', { target: { kind: 'octoprint', url: fakeBase }, apiKey: 'mit leerzeichen drin' })).status).toBe(400);
    expect((await post('/api/printer/upload', { target: { kind: 'octoprint', url: fakeBase }, filename: 'a', gcode: '', start: false })).status).toBe(400);
    expect(received).toHaveLength(0);
  });

  it('verbindet sich nicht mit Adressen außerhalb des lokalen Netzes', async () => {
    for (const url of ['http://8.8.8.8', 'http://[2001:4860:4860::8888]', 'http://0.0.0.0:5000']) {
      const res = await post('/api/printer/test', { target: { kind: 'octoprint', url } });
      expect(res.status, url).toBe(400);
      expect((await res.json()).error).toMatch(/lokalen Netz/);
    }
  });

  it('prüft auch aufgelöste Namen (localhost ist erlaubt, öffentliche Namen nicht)', async () => {
    const port = (fake.address() as AddressInfo).port;
    const ok = await post('/api/printer/test', { target: { kind: 'octoprint', url: `http://localhost:${port}` } });
    expect(ok.status).toBe(200);
  });

  it('OctoPrint: testet Verbindung und lädt mit Schlüssel hoch, ohne Druck zu starten', async () => {
    const test = await post('/api/printer/test', { target: { kind: 'octoprint', url: fakeBase }, apiKey: 'ABCDEF0123456789' });
    expect(test.status).toBe(200);
    expect((await test.json()).info).toContain('OctoPrint 1.11.2');
    expect(received[0].headers['x-api-key']).toBe('ABCDEF0123456789');

    const up = await post('/api/printer/upload', { target: { kind: 'octoprint', url: fakeBase }, apiKey: 'ABCDEF0123456789', filename: 'Mein Teil', gcode: GCODE, start: false });
    expect(up.status).toBe(200);
    const body = await up.json();
    expect(body).toMatchObject({ ok: true, filename: 'Mein_Teil.gcode', started: false });
    const req = received[1];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/files/local');
    expect(req.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(req.body).toContain('filename="Mein_Teil.gcode"');
    expect(req.body).toContain(GCODE);
    expect(req.body).toMatch(/name="print"\r\n\r\nfalse/);
    expect(req.body).toMatch(/name="select"\r\n\r\nfalse/);
  });

  it('OctoPrint: startet den Druck nur auf ausdrücklichen Wunsch', async () => {
    const up = await post('/api/printer/upload', { target: { kind: 'octoprint', url: fakeBase }, filename: 'x', gcode: GCODE, start: true });
    expect(up.status).toBe(200);
    expect((await up.json()).started).toBe(true);
    expect(received[0].body).toMatch(/name="print"\r\n\r\ntrue/);
  });

  it('Moonraker: Info und Upload in den gcodes-Ordner', async () => {
    const test = await post('/api/printer/test', { target: { kind: 'moonraker', url: fakeBase } });
    expect(test.status).toBe(200);
    expect((await test.json()).info).toContain('Klipper-Status: ready');
    expect(received[0].headers['x-api-key']).toBeUndefined();

    const up = await post('/api/printer/upload', { target: { kind: 'moonraker', url: fakeBase }, filename: 'teil', gcode: GCODE, start: false });
    expect(up.status).toBe(200);
    expect((await up.json()).started).toBe(false);
    expect(received[1].url).toBe('/server/files/upload');
    expect(received[1].body).toMatch(/name="root"\r\n\r\ngcodes/);
  });

  it('nutzt den in der Desktop-App gespeicherten Schlüssel, wenn keiner mitkommt', async () => {
    setPrinterKey('GESPEICHERT-1234');
    await post('/api/printer/test', { target: { kind: 'octoprint', url: fakeBase } });
    expect(received[0].headers['x-api-key']).toBe('GESPEICHERT-1234');
  });

  it('übersetzt Fehler des Druckers in verständliche Meldungen', async () => {
    fakeStatus = 403;
    let res = await post('/api/printer/test', { target: { kind: 'octoprint', url: fakeBase } });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/API-Schlüssel/);
    fakeStatus = 409;
    res = await post('/api/printer/upload', { target: { kind: 'octoprint', url: fakeBase }, filename: 'x', gcode: GCODE, start: true });
    expect((await res.json()).error).toMatch(/nicht bereit/);
    fakeStatus = 0;
    res = await post('/api/printer/test', { target: { kind: 'moonraker', url: `${fakeBase}/nichts` } });
    expect((await res.json()).error).toMatch(/kein Moonraker/);
  });

  it('folgt keinen Weiterleitungen', async () => {
    const res = await post('/api/printer/test', { target: { kind: 'octoprint', url: `${fakeBase}/redirect` } });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/leitet weiter/);
    expect(received).toHaveLength(1);
  });

  it('meldet einen nicht erreichbaren Drucker', async () => {
    const res = await post('/api/printer/test', { target: { kind: 'octoprint', url: 'http://127.0.0.1:1' } });
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/lehnt die Verbindung ab/);
  });
});
