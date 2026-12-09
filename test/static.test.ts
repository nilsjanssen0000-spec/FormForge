import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppServer } from '../server/static.ts';

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 't2s-static-'));
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>index</title>');
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dir, 'geheim.txt'), 'nicht ausliefern');
  server = createAppServer(dist);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe('App-Server (npm start und Desktop-App)', () => {
  it('liefert Dateien mit passendem Typ aus', async () => {
    const res = await fetch(`${base}/assets/app.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(await res.text()).toBe('console.log(1)');
  });

  it('unbekannte Pfade erhalten die Startseite', async () => {
    expect(await (await fetch(`${base}/gibt/es/nicht`)).text()).toContain('<title>index</title>');
  });

  it('gibt keine Dateien außerhalb von dist/ heraus', async () => {
    for (const path of ['/../geheim.txt', '/%2e%2e/geheim.txt', '/assets/%2e%2e%2f%2e%2e%2fgeheim.txt']) {
      const res = await fetch(`${base}${path}`);
      expect(await res.text()).not.toContain('nicht ausliefern');
    }
  });

  it('beantwortet die API', async () => {
    const body = await (await fetch(`${base}/api/health`)).json();
    expect(body.ok).toBe(true);
  });

  it('verweigert den Start ohne gebauten Editor', () => {
    expect(() => createAppServer(join(dir, 'fehlt'))).toThrow(/npm run build/);
  });
});
