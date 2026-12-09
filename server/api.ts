/**
 * HTTP-Endpunkte (genutzt vom Vite-Dev-Server und vom Produktionsserver).
 *   GET  /api/health    → Modell / Einstellungen
 *   POST /api/generate  → Szene aus Text erzeugen oder ändern
 *   POST /api/printer/test   → Verbindung zu OctoPrint/Moonraker prüfen
 *   POST /api/printer/upload → G-Code an den Drucker senden
 */
import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { config, generateScene, GenerateError, GenerateRequestSchema } from './generate.ts';
import { MAX_GCODE, PrinterError, PrinterTestSchema, PrinterUploadSchema, testPrinter, uploadToPrinter } from './printer.ts';

const MAX_BODY = 12 * 1024 * 1024;
/** G-Code plus JSON-Hülle. */
const MAX_PRINTER_BODY = MAX_GCODE + 1024 * 1024;

let envLoaded = false;
/** Lädt .env aus dem Projektordner (vorhandene Umgebungsvariablen haben Vorrang). */
export function loadDotEnv(dir = process.cwd()): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = resolve(dir, '.env');
  if (existsSync(file)) {
    try {
      process.loadEnvFile(file);
    } catch (err) {
      console.warn('[env] .env konnte nicht gelesen werden:', err instanceof Error ? err.message : err);
    }
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new GenerateError(413, 'Anfrage ist zu groß.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Schutz vor Anfragen fremder Webseiten an den lokalen Server (die sonst
 * auf Kosten des Nutzers die API aufrufen könnten).
 */
function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // z. B. curl oder gleiche Herkunft ohne Origin-Header
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** Gibt true zurück, wenn die Anfrage beantwortet wurde. */
export async function handleApi(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (!url.pathname.startsWith('/api/')) return false;

  if (url.pathname === '/api/health' && req.method === 'GET') {
    const { model, effort } = config();
    sendJson(res, 200, { ok: true, model, effort });
    return true;
  }

  if (url.pathname === '/api/generate') {
    if (!checkPost(req, res)) return true;
    try {
      const json = parseJsonBody(await readBody(req));
      const parsed = GenerateRequestSchema.safeParse(json);
      if (!parsed.success) {
        throw new GenerateError(400, parsed.error.issues[0]?.message ?? 'Ungültige Anfrage.');
      }
      const started = Date.now();
      const result = await generateScene(parsed.data);
      console.log(`[generate] ${parsed.data.mode} „${parsed.data.prompt.slice(0, 60)}“ → ${result.nodes.length} Knoten in ${((Date.now() - started) / 1000).toFixed(1)} s` +
          ` (Tokens: ${result.usage.inputTokens} ein, ${result.usage.outputTokens} aus, Cache ${result.usage.cacheReadTokens} gelesen/${result.usage.cacheWriteTokens} geschrieben)`);
      sendJson(res, 200, result);
    } catch (err) {
      const status = err instanceof GenerateError ? err.status : 500;
      const message = err instanceof GenerateError ? err.message : 'Interner Fehler.';
      if (!(err instanceof GenerateError)) console.error('[api] Fehler:', err);
      if (!res.headersSent) sendJson(res, status, { error: message });
    }
    return true;
  }

  if (url.pathname === '/api/printer/test' || url.pathname === '/api/printer/upload') {
    if (!checkPost(req, res)) return true;
    const upload = url.pathname.endsWith('/upload');
    try {
      const json = parseJsonBody(await readBody(req, upload ? MAX_PRINTER_BODY : 64 * 1024));
      if (upload) {
        const parsed = PrinterUploadSchema.safeParse(json);
        if (!parsed.success) throw new PrinterError(400, parsed.error.issues[0]?.message ?? 'Ungültige Anfrage.');
        const result = await uploadToPrinter(parsed.data);
        console.log(`[printer] ${parsed.data.target.kind}: ${result.filename} hochgeladen${result.started ? ', Druck gestartet' : ''}`);
        sendJson(res, 200, { ok: true, ...result });
      } else {
        const parsed = PrinterTestSchema.safeParse(json);
        if (!parsed.success) throw new PrinterError(400, parsed.error.issues[0]?.message ?? 'Ungültige Anfrage.');
        sendJson(res, 200, { ok: true, ...(await testPrinter(parsed.data)) });
      }
    } catch (err) {
      const known = err instanceof PrinterError || err instanceof GenerateError;
      if (!known) console.error('[printer] Fehler:', err);
      if (!res.headersSent) sendJson(res, known ? err.status : 500, { error: known ? err.message : 'Interner Fehler.' });
    }
    return true;
  }

  sendJson(res, 404, { error: 'Unbekannter Endpunkt.' });
  return true;
}

/** Methode, Herkunft und Inhaltstyp prüfen; antwortet selbst bei Fehlern. */
function checkPost(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Nur POST erlaubt.' });
    return false;
  }
  if (!isSameOrigin(req)) {
    sendJson(res, 403, { error: 'Anfrage von fremder Herkunft abgelehnt.' });
    return false;
  }
  if (!req.headers['content-type']?.includes('application/json')) {
    sendJson(res, 415, { error: 'Erwarte JSON.' });
    return false;
  }
  return true;
}

function parseJsonBody(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new GenerateError(400, 'Ungültiges JSON.');
  }
}
