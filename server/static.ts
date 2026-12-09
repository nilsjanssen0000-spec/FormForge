/**
 * HTTP-Server für den gebauten Editor (dist/) plus API.
 * Genutzt von `npm start` (server/start.ts) und der Desktop-App (desktop/main.ts).
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { handleApi } from './api.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

export function createAppServer(dist: string): Server {
  if (!existsSync(join(dist, 'index.html'))) {
    throw new Error(`${dist} enthält keinen gebauten Editor – bitte zuerst „npm run build“ ausführen.`);
  }
  return createServer(async (req, res) => {
    try {
      if (await handleApi(req, res)) return;
      const url = new URL(req.url ?? '/', 'http://localhost');
      let file = normalize(join(dist, decodeURIComponent(url.pathname)));
      if (!file.startsWith(dist + sep) && file !== dist) {
        res.writeHead(403).end();
        return;
      }
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
      res.writeHead(200, {
        'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
      });
      createReadStream(file).pipe(res);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500).end('Serverfehler');
    }
  });
}
