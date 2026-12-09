import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { handleApi } from '../server/api.ts';
import { GenerateRequestSchema } from '../server/generate.ts';

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (!(await handleApi(req, res))) res.writeHead(404).end('static');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('API', () => {
  it('health liefert Modell und Aufwand', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(typeof body.model).toBe('string');
  });

  it('lehnt fremde Herkunft ab (Schutz vor Missbrauch des lokalen Servers)', async () => {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ prompt: 'x', mode: 'create' }),
    });
    expect(res.status).toBe(403);
  });

  it('verlangt JSON und validiert die Eingabe', async () => {
    const plain = await fetch(`${base}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    expect(plain.status).toBe(415);
    const empty = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '   ', mode: 'create' }),
    });
    expect(empty.status).toBe(400);
    const broken = await fetch(`${base}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    expect(broken.status).toBe(400);
  });

  it('andere Pfade werden nicht abgefangen', async () => {
    const res = await fetch(`${base}/index.html`);
    expect(await res.text()).toBe('static');
  });
});

describe('Anfrageschema', () => {
  it('akzeptiert Bild nur mit erlaubtem Typ und Base64-Daten', () => {
    const ok = GenerateRequestSchema.safeParse({ prompt: 'Vase', mode: 'create', image: { mediaType: 'image/png', data: 'iVBORw0KGgo=' } });
    expect(ok.success).toBe(true);
    const badType = GenerateRequestSchema.safeParse({ prompt: 'Vase', mode: 'create', image: { mediaType: 'image/svg+xml', data: 'AAAA' } });
    expect(badType.success).toBe(false);
    const badData = GenerateRequestSchema.safeParse({ prompt: 'Vase', mode: 'create', image: { mediaType: 'image/png', data: '<script>' } });
    expect(badData.success).toBe(false);
  });

  it('begrenzt die Länge der Beschreibung', () => {
    expect(GenerateRequestSchema.safeParse({ prompt: 'x'.repeat(4001), mode: 'create' }).success).toBe(false);
  });
});
