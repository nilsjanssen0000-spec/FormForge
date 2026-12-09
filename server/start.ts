/**
 * Produktionsserver: liefert den gebauten Editor (dist/) aus und stellt die API bereit.
 * Start: npm run build && npm start
 */
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './api.ts';
import { createAppServer } from './static.ts';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
loadDotEnv(root);

const port = Number(process.env.PORT) || 5180;
const host = process.env.HOST || '127.0.0.1';

let server;
try {
  server = createAppServer(join(root, 'dist'));
} catch (err) {
  console.error(err instanceof Error ? err.message : err, '(Zum Entwickeln: „npm run dev“.)');
  process.exit(1);
}

server.listen(port, host, () => {
  console.log(`FormForge läuft auf http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
});
