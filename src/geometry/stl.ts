import type { MeshData } from './build.ts';

/** Schreibt ein binäres STL (80 Byte Kopf, Dreiecksanzahl, je Dreieck 50 Byte). */
export function writeBinaryStl(meshes: readonly Pick<MeshData, 'positions' | 'indices'>[], header = 'text-to-stl'): ArrayBuffer {
  const triCount = meshes.reduce((sum, m) => sum + m.indices.length / 3, 0);
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buffer);
  const head = new TextEncoder().encode(header.slice(0, 79));
  new Uint8Array(buffer, 0, 80).set(head);
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (const { positions: p, indices } of meshes) {
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] * 3;
      const b = indices[t + 1] * 3;
      const c = indices[t + 2] * 3;
      const ux = p[b] - p[a];
      const uy = p[b + 1] - p[a + 1];
      const uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a];
      const vy = p[c + 1] - p[a + 1];
      const vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);
      offset += 12;
      for (const v of [a, b, c]) {
        view.setFloat32(offset, p[v], true);
        view.setFloat32(offset + 4, p[v + 1], true);
        view.setFloat32(offset + 8, p[v + 2], true);
        offset += 12;
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return buffer;
}

const MAX_TRIANGLES = 5_000_000;

/** Liest binäres oder ASCII-STL und gibt eine Dreiecksliste (9 Werte je Dreieck) zurück. */
export function parseStl(data: ArrayBuffer): Float32Array {
  if (data.byteLength < 15) throw new Error('Datei ist zu klein für ein STL.');
  const view = new DataView(data);
  if (data.byteLength >= 84) {
    const count = view.getUint32(80, true);
    // Binär, wenn die Größe exakt passt (auch wenn der Kopf mit „solid“ beginnt).
    if (84 + count * 50 === data.byteLength) {
      if (count > MAX_TRIANGLES) throw new Error('STL hat zu viele Dreiecke.');
      const out = new Float32Array(count * 9);
      for (let i = 0; i < count; i++) {
        const base = 84 + i * 50 + 12;
        for (let k = 0; k < 9; k++) out[i * 9 + k] = view.getFloat32(base + k * 4, true);
      }
      return validate(out);
    }
  }
  const text = new TextDecoder().decode(data);
  if (!/^\s*solid/i.test(text)) throw new Error('Unbekanntes STL-Format.');
  const values: number[] = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    values.push(Number(m[1]), Number(m[2]), Number(m[3]));
    if (values.length > MAX_TRIANGLES * 9) throw new Error('STL hat zu viele Dreiecke.');
  }
  if (values.length === 0 || values.length % 9 !== 0) throw new Error('ASCII-STL enthält keine vollständigen Dreiecke.');
  return validate(new Float32Array(values));
}

function validate(tris: Float32Array): Float32Array {
  if (tris.length === 0) throw new Error('STL enthält keine Dreiecke.');
  for (let i = 0; i < tris.length; i++) {
    if (!Number.isFinite(tris[i])) throw new Error('STL enthält ungültige Koordinaten.');
  }
  return tris;
}

export function float32ToBase64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToFloat32(b64: string): Float32Array {
  const binary = atob(b64);
  if (binary.length % 4 !== 0) throw new Error('Beschädigte Netzdaten im Projekt.');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}
