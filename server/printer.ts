/**
 * „An Drucker senden“: lädt G-Code zu OctoPrint oder Moonraker (Klipper) hoch.
 *
 * Sicherheit:
 * - Nur Ziele im lokalen Netz (private, Loopback-, Link-Local- und CGNAT-Adressen).
 *   Geprüft wird beim Verbindungsaufbau selbst (eigene DNS-Auflösung), damit ein
 *   Name nicht zwischen Prüfung und Verbindung auf eine andere Adresse zeigen kann.
 * - Feste Pfade je Druckersoftware, keine Weiterleitungen, Zeit- und Größenlimits.
 * - Der API-Schlüssel wird nie protokolliert oder zurückgegeben.
 */
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { normalizePrinterUrl, PRINTER_KEY_PATTERN, PrinterLinkSchema, printerFilename, type PrinterLink } from '../shared/printer.ts';

/** Größter G-Code, der angenommen wird (Zeichen). */
export const MAX_GCODE = 100 * 1024 * 1024;
const MAX_RESPONSE = 1024 * 1024;
const TEST_TIMEOUT = 6000;
const UPLOAD_TIMEOUT = 180_000;

export class PrinterError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const KeySchema = z.string().regex(PRINTER_KEY_PATTERN, 'Der API-Schlüssel hat ein ungültiges Format.');

export const PrinterTestSchema = z.object({
  target: PrinterLinkSchema,
  apiKey: KeySchema.optional(),
});

export const PrinterUploadSchema = PrinterTestSchema.extend({
  filename: z.string().min(1).max(200),
  gcode: z.string().min(1, 'Kein G-Code.').max(MAX_GCODE, 'Der G-Code ist zu groß.'),
  start: z.boolean(),
});

export type PrinterTestRequest = z.infer<typeof PrinterTestSchema>;
export type PrinterUploadRequest = z.infer<typeof PrinterUploadSchema>;

// ---------------------------------------------------------------- Schlüssel der Desktop-App

let storedKey: string | null = null;

/** Von der Desktop-App gesetzt (verschlüsselt gespeicherter Schlüssel). */
export function setPrinterKey(key: string | null): void {
  storedKey = key && PRINTER_KEY_PATTERN.test(key) ? key : null;
}

// ---------------------------------------------------------------- Adressprüfung

function isLocalV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** true für Adressen im lokalen Netz bzw. auf diesem Rechner. */
export function isLocalAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isLocalV4(ip);
  if (version !== 6) return false;
  const lower = ip.toLowerCase().replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return isLocalV4(mapped[1]);
  if (lower === '::1') return true;
  const first = parseInt(lower.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 /* fc00::/7 */ || (first & 0xffc0) === 0xfe80 /* fe80::/10 */;
}

const NOT_LOCAL = 'EFORMFORGE_NOT_LOCAL';

/** DNS-Auflösung, die nur lokale Adressen durchlässt. */
function guardedLookup(
  hostname: string,
  options: LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => !isLocalAddress(a.address))) {
      return callback(Object.assign(new Error('Ziel liegt nicht im lokalen Netz.'), { code: NOT_LOCAL }), '');
    }
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

// ---------------------------------------------------------------- HTTP

interface Reply {
  status: number;
  body: string;
}

function send(base: string, path: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: Buffer; timeoutMs: number }): Promise<Reply> {
  const url = new URL(base + path);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // IP-Adressen werden ohne DNS verbunden → hier direkt prüfen.
  if (isIP(host) && !isLocalAddress(host)) return Promise.reject(Object.assign(new Error('nicht lokal'), { code: NOT_LOCAL }));
  const mod = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      {
        method: init.method,
        headers: { ...init.headers, ...(init.body ? { 'Content-Length': String(init.body.length) } : {}) },
        lookup: guardedLookup as unknown as http.RequestOptions['lookup'],
        timeout: init.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_RESPONSE) {
            req.destroy(Object.assign(new Error('Antwort zu groß'), { code: 'ERESPONSE' }));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('Zeitüberschreitung'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end(init.body);
  });
}

/** Netzwerkfehler in verständliche Meldungen übersetzen (ohne interne Details). */
function networkError(err: unknown): PrinterError {
  const code = (err as NodeJS.ErrnoException)?.code ?? '';
  if (code === NOT_LOCAL) {
    return new PrinterError(400, 'Aus Sicherheitsgründen sind nur Drucker im lokalen Netz erlaubt (z. B. 192.168.x.x oder octopi.local).');
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new PrinterError(502, 'Die Drucker-Adresse wurde nicht gefunden. Stimmt der Name bzw. die IP-Adresse?');
  if (code === 'ECONNREFUSED') return new PrinterError(502, 'Der Drucker lehnt die Verbindung ab. Läuft OctoPrint/Moonraker unter dieser Adresse und diesem Port?');
  if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return new PrinterError(504, 'Der Drucker antwortet nicht. Ist er eingeschaltet und im selben Netz?');
  if (code.startsWith('ERR_TLS') || code.includes('CERT') || code === 'DEPTH_ZERO_SELF_SIGNED_CERT') {
    return new PrinterError(502, 'Das HTTPS-Zertifikat des Druckers ist nicht vertrauenswürdig. Im Heimnetz stattdessen http:// verwenden.');
  }
  if (code === 'ERESPONSE') return new PrinterError(502, 'Der Drucker hat eine unerwartet große Antwort gesendet.');
  return new PrinterError(502, 'Verbindung zum Drucker fehlgeschlagen.');
}

function httpError(kind: PrinterLink['kind'], status: number): PrinterError {
  const name = kind === 'octoprint' ? 'OctoPrint' : 'Moonraker';
  if (status === 401 || status === 403) return new PrinterError(502, `${name} hat den Zugriff abgelehnt – API-Schlüssel fehlt oder ist falsch.`);
  if (status === 404) return new PrinterError(502, `Unter dieser Adresse wurde kein ${name} gefunden. Druckersoftware richtig gewählt?`);
  if (status === 409) return new PrinterError(502, 'Der Drucker ist nicht bereit (läuft gerade ein Druck oder ist er nicht verbunden?).');
  if (status === 413) return new PrinterError(502, 'Der Drucker hat die Datei als zu groß abgelehnt.');
  if (status >= 300 && status < 400) return new PrinterError(502, 'Der Drucker leitet weiter – bitte die endgültige Adresse eintragen (z. B. mit https://).');
  return new PrinterError(502, `${name} meldet einen Fehler (HTTP ${status}).`);
}

function parseJson(body: string): Record<string, unknown> {
  try {
    const v = JSON.parse(body);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function authHeaders(apiKey: string | undefined): Record<string, string> {
  const key = apiKey ?? storedKey ?? undefined;
  return { Accept: 'application/json', 'User-Agent': 'FormForge', ...(key ? { 'X-Api-Key': key } : {}) };
}

function multipart(fields: Record<string, string>, file: { name: string; content: string }): { body: Buffer; type: string } {
  const boundary = `----FormForge${randomBytes(12).toString('hex')}`;
  const parts: Buffer[] = [];
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    Buffer.from(file.content, 'utf8'),
    Buffer.from('\r\n'),
  );
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

function baseUrl(target: PrinterLink): string {
  try {
    return normalizePrinterUrl(target.url);
  } catch (err) {
    throw new PrinterError(400, err instanceof Error ? err.message : 'Ungültige Adresse.');
  }
}

async function call(target: PrinterLink, path: string, init: Parameters<typeof send>[2]): Promise<Reply> {
  const base = baseUrl(target);
  let reply: Reply;
  try {
    reply = await send(base, path, init);
  } catch (err) {
    throw networkError(err);
  }
  if (reply.status < 200 || reply.status >= 300) throw httpError(target.kind, reply.status);
  return reply;
}

// ---------------------------------------------------------------- Öffentliche Funktionen

/** Verbindung prüfen; liefert eine kurze Beschreibung des Druckers. */
export async function testPrinter(req: PrinterTestRequest): Promise<{ info: string }> {
  const headers = authHeaders(req.apiKey);
  if (req.target.kind === 'octoprint') {
    const reply = await call(req.target, '/api/version', { method: 'GET', headers, timeoutMs: TEST_TIMEOUT });
    const json = parseJson(reply.body);
    const version = typeof json.server === 'string' ? json.server : '?';
    return { info: `OctoPrint ${version} erreichbar.` };
  }
  const reply = await call(req.target, '/server/info', { method: 'GET', headers, timeoutMs: TEST_TIMEOUT });
  const json = parseJson(reply.body);
  const result = (json.result ?? {}) as Record<string, unknown>;
  const version = typeof result.moonraker_version === 'string' ? result.moonraker_version : '?';
  const state = typeof result.klippy_state === 'string' ? result.klippy_state : 'unbekannt';
  return { info: `Moonraker ${version} erreichbar, Klipper-Status: ${state}.` };
}

/** G-Code hochladen und auf Wunsch sofort drucken. */
export async function uploadToPrinter(req: PrinterUploadRequest): Promise<{ message: string; filename: string; started: boolean }> {
  const filename = printerFilename(req.filename);
  const headers = authHeaders(req.apiKey);
  const flag = req.start ? 'true' : 'false';
  const isOcto = req.target.kind === 'octoprint';
  const form = multipart(isOcto ? { select: flag, print: flag } : { root: 'gcodes', print: flag }, { name: filename, content: req.gcode });
  const reply = await call(req.target, isOcto ? '/api/files/local' : '/server/files/upload', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': form.type },
    body: form.body,
    timeoutMs: UPLOAD_TIMEOUT,
  });
  const json = parseJson(reply.body);
  let started = req.start;
  if (!isOcto) {
    const result = (json.result ?? json) as Record<string, unknown>;
    if (typeof result.print_started === 'boolean') started = result.print_started;
  }
  const where = isOcto ? 'OctoPrint' : 'Moonraker';
  return {
    filename,
    started,
    message: started ? `„${filename}“ an ${where} gesendet – der Druck startet.` : `„${filename}“ an ${where} gesendet. Starten kannst du den Druck dort.`,
  };
}
