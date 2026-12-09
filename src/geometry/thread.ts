/**
 * Metrisches Gewinde (ISO-Grundprofil, 60°) als Manifold.
 *
 * Rechtsgängig, eingängig; Spiel für den 3D-Druck über `tolerance`.
 */
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Shape } from '../../shared/scene.ts';
import type { Quality } from './build.ts';

type ThreadShape = Extract<Shape, { type: 'thread' }>;

/** Kantenlänge am Umfang (mm), Grenzen für Punkte je Umdrehung und Ringe je Steigung. */
const RESOLUTION: Record<Quality, { edge: number; min: number; max: number; rings: number }> = {
  draft: { edge: 0.8, min: 24, max: 40, rings: 12 },
  normal: { edge: 0.45, min: 32, max: 64, rings: 16 },
  fine: { edge: 0.2, min: 48, max: 144, rings: 32 },
};
const MAX_RINGS = 6000;

/** Gewindetiefe: Außengewinde 0,6134·P (ISO, Spiel am Grund), Innengewinde 0,5413·P. */
export function threadRadii(shape: Pick<ThreadShape, 'diameter' | 'pitch' | 'tolerance' | 'internal'>): { major: number; minor: number; depth: number } {
  const depth = (shape.internal ? 0.5413 : 0.6134) * shape.pitch;
  const major = shape.diameter / 2 + (shape.internal ? shape.tolerance : -shape.tolerance);
  return { major, minor: major - depth, depth };
}

/** Radius des Profils an der Stelle u ∈ [0, P): Spitze P/8, Flanken je 5P/16, Grund P/4. */
export function profileRadius(u: number, pitch: number, major: number, minor: number): number {
  const crest = pitch / 8;
  const flank = (5 * pitch) / 16;
  const root = pitch / 4;
  const depth = major - minor;
  if (u < crest) return major;
  if (u < crest + flank) return major - (depth * (u - crest)) / flank;
  if (u < crest + flank + root) return minor;
  return minor + (depth * (u - crest - flank - root)) / flank;
}

/**
 * Baut das Gewinde direkt als Netz: Ringe übereinander, Radius je Punkt aus dem Profil an der Stelle
 * u = (z − P·θ/2π) mod P (Rechtsgewinde). Fase bzw. Senkung werden als Radiusgrenze eingerechnet,
 * dadurch sind keine Booleschen Operationen nötig (schnell auch bei langen, feinen Gewinden).
 */
export function threadManifold(
  wasm: ManifoldToplevel,
  shape: ThreadShape,
  quality: Quality,
  track: <T extends { delete(): void }>(obj: T) => T,
): Manifold {
  const P = shape.pitch;
  const { major, minor, depth } = threadRadii(shape);
  if (!(minor > 0.2)) throw new Error('Steigung ist für diesen Durchmesser zu groß.');
  const res = RESOLUTION[quality];
  const N = Math.max(res.min, Math.min(res.max, Math.ceil((2 * Math.PI * major) / res.edge)));

  // Innengewinde (Schneidkörper) ragt eine Steigung über beide Enden hinaus: saubere Schnitte.
  const extra = shape.internal ? P : 0;
  const z0 = -extra;
  const z1 = shape.length + extra;
  const rings = Math.min(MAX_RINGS, Math.max(2, Math.ceil(((z1 - z0) / P) * res.rings)));

  const L = shape.length;
  const outer = major + 0.5;
  const fase = outer - minor; // 45°-Fase (Außengewinde)
  const useFase = shape.chamfer && !shape.internal && L > 2 * fase;
  const sinkTop = major + depth; // Senkung (Innengewinde) beginnt außerhalb des Gewindes
  const radiusAt = (theta: number, z: number): number => {
    const u = (((z - (P * theta) / (2 * Math.PI)) % P) + P) % P;
    let r = profileRadius(u, P, major, minor);
    if (useFase) r = Math.min(r, minor + z, minor + (L - z));
    else if (shape.chamfer && shape.internal) r = Math.max(r, sinkTop - z, sinkTop - (L - z));
    return Math.max(r, 0.05);
  };

  const ringCount = rings + 1;
  const verts = new Float32Array((ringCount * N + 2) * 3);
  const cos = new Float64Array(N);
  const sin = new Float64Array(N);
  for (let k = 0; k < N; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / N);
    sin[k] = Math.sin((2 * Math.PI * k) / N);
  }
  for (let j = 0; j < ringCount; j++) {
    const z = z0 + ((z1 - z0) * j) / rings;
    for (let k = 0; k < N; k++) {
      const r = radiusAt((2 * Math.PI * k) / N, z);
      const v = (j * N + k) * 3;
      verts[v] = r * cos[k];
      verts[v + 1] = r * sin[k];
      verts[v + 2] = z;
    }
  }
  const bottom = ringCount * N;
  const top = bottom + 1;
  verts.set([0, 0, z0], bottom * 3);
  verts.set([0, 0, z1], top * 3);

  const tris = new Uint32Array((rings * N * 2 + 2 * N) * 3);
  let t = 0;
  const tri = (a: number, b: number, c: number) => {
    tris[t++] = a;
    tris[t++] = b;
    tris[t++] = c;
  };
  for (let j = 0; j < rings; j++) {
    for (let k = 0; k < N; k++) {
      const k1 = (k + 1) % N;
      const a = j * N + k;
      const b = j * N + k1;
      const c = (j + 1) * N + k1;
      const d = (j + 1) * N + k;
      tri(a, b, c);
      tri(a, c, d);
    }
  }
  for (let k = 0; k < N; k++) {
    const k1 = (k + 1) % N;
    tri(bottom, k1, k);
    tri(top, rings * N + k, rings * N + k1);
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: verts, triVerts: tris });
  return track(new wasm.Manifold(mesh));
}
