import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d';
import { loadManifold } from '../src/geometry/manifold.ts';
import { autoSegments, boundsOf, SceneBuilder, weldTriangles, type BuildOptions } from '../src/geometry/build.ts';
import { base64ToFloat32, float32ToBase64, parseStl, writeBinaryStl } from '../src/geometry/stl.ts';
import { makeNode, type SceneNode } from '../shared/scene.ts';
import { TEMPLATES } from '../src/templates.ts';

let wasm: ManifoldToplevel;
const opts: BuildOptions = { quality: 'normal', meshes: new Map() };

beforeAll(async () => {
  wasm = await loadManifold();
});

const box = (id: string, w: number, d: number, h: number, extra: Partial<SceneNode> = {}) =>
  makeNode({ id, kind: 'shape', shape: { type: 'box', width: w, depth: d, height: h, rounding: 0 }, ...extra });

describe('SceneBuilder', () => {
  it('Würfel hat exaktes Volumen und liegt auf z = 0', () => {
    const r = new SceneBuilder(wasm).build([box('a', 20, 30, 10)], opts);
    expect(r.stats.volume).toBeCloseTo(6000, 3);
    expect(r.stats.bounds).toEqual({ min: [-10, -15, 0], max: [10, 15, 10] });
    expect(r.stats.parts).toBe(1);
    expect(r.errors.size).toBe(0);
  });

  it('Differenz zieht den Zylinder ab und ordnet Dreiecke den Ursprungsformen zu', () => {
    const nodes = [
      makeNode({ id: 'g', kind: 'group', operation: 'difference' }),
      box('b', 20, 20, 10, { parentId: 'g' }),
      makeNode({ id: 'c', kind: 'shape', parentId: 'g', position: { x: 0, y: 0, z: -1 }, shape: { type: 'cylinder', radiusBottom: 5, radiusTop: 5, height: 12, segments: 0 } }),
    ];
    const r = new SceneBuilder(wasm).build(nodes, { ...opts, quality: 'fine' });
    expect(r.stats.volume).toBeGreaterThan(4000 - Math.PI * 25 * 10 - 5);
    expect(r.stats.volume).toBeLessThan(4000 - Math.PI * 25 * 10 + 15);
    expect(new Set(r.mesh!.nodeIds)).toEqual(new Set(['b', 'c']));
    expect(Array.from(r.mesh!.triNode).every((i) => i >= 0)).toBe(true);
  });

  it('Schnittmenge, Vereinigung und Transformation der Gruppe', () => {
    const nodes = [
      makeNode({ id: 'g', kind: 'group', operation: 'intersection', position: { x: 100, y: 0, z: 0 } }),
      box('a', 20, 20, 20, { parentId: 'g' }),
      box('b', 20, 20, 20, { parentId: 'g', position: { x: 10, y: 0, z: 0 } }),
    ];
    const r = new SceneBuilder(wasm).build(nodes, opts);
    expect(r.stats.volume).toBeCloseTo(10 * 20 * 20, 3);
    expect(r.stats.bounds!.min[0]).toBeCloseTo(100, 5);
    expect(r.stats.bounds!.max[0]).toBeCloseTo(110, 5);
  });

  it('Rotation folgt der OpenSCAD-Konvention (erst X, dann Y, dann Z)', () => {
    // Quader 10×2×2 erst um X (ändert nichts an X-Länge), dann um Z um 90° → liegt entlang Y
    const node = box('a', 10, 2, 2, { rotation: { x: 90, y: 0, z: 90 } });
    const r = new SceneBuilder(wasm).build([node], opts);
    const b = r.stats.bounds!;
    expect(b.max[1] - b.min[1]).toBeCloseTo(10, 4);
    expect(b.max[0] - b.min[0]).toBeCloseTo(2, 4);
  });

  it('unsichtbare Knoten werden nicht gedruckt, aber einzeln darstellbar', () => {
    const nodes = [box('a', 10, 10, 10), box('h', 10, 10, 10, { visible: false, position: { x: 50, y: 0, z: 0 } })];
    const b = new SceneBuilder(wasm);
    expect(b.build(nodes, opts).stats.volume).toBeCloseTo(1000, 3);
    const single = b.buildSingle(nodes, 'h', opts)!;
    expect(boundsOf(single.positions)!.min[0]).toBeCloseTo(45, 4);
  });

  it('meldet Fehler für ungültige Formen ohne abzustürzen', () => {
    const bad = makeNode({ id: 'p', kind: 'shape', shape: { type: 'polygon', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], height: 5, twist: 0, scaleTop: 1 } });
    const r = new SceneBuilder(wasm).build([bad, box('ok', 5, 5, 5)], opts);
    expect(r.errors.has('p')).toBe(true);
    expect(r.stats.volume).toBeCloseTo(125, 3);
  });

  it('Rotationskörper, Torus, Rohr, abgerundeter Quader und Sechskant sind wasserdicht', () => {
    const shapes: SceneNode[] = [
      makeNode({ id: 'rev', kind: 'shape', shape: { type: 'revolve', profile: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 8, y: 20 }, { x: 0, y: 20 }], angle: 360 } }),
      makeNode({ id: 'tor', kind: 'shape', position: { x: 40, y: 0, z: 5 }, shape: { type: 'torus', majorRadius: 10, minorRadius: 3 } }),
      makeNode({ id: 'tube', kind: 'shape', position: { x: 80, y: 0, z: 0 }, shape: { type: 'tube', outerRadius: 10, innerRadius: 8, height: 10, segments: 0 } }),
      makeNode({ id: 'rbox', kind: 'shape', position: { x: 120, y: 0, z: 0 }, shape: { type: 'box', width: 20, depth: 20, height: 20, rounding: 3 } }),
      makeNode({ id: 'hex', kind: 'shape', position: { x: 160, y: 0, z: 0 }, shape: { type: 'cylinder', radiusBottom: 10, radiusTop: 10, height: 5, segments: 6 } }),
    ];
    const r = new SceneBuilder(wasm).build(shapes, opts);
    expect(r.errors.size).toBe(0);
    expect(r.stats.parts).toBe(5);
    // Sechskant: 6 gleichseitige Dreiecke mit Seitenlänge 10 → Fläche 259,8 × 5 mm
    const hex = new SceneBuilder(wasm).build([shapes[4]], opts);
    expect(hex.stats.volume).toBeCloseTo(((3 * Math.sqrt(3)) / 2) * 100 * 5, 2);
  });

  it('importiertes Netz wird übernommen; offenes Netz liefert Fehler', () => {
    const cube = new SceneBuilder(wasm).build([box('a', 10, 10, 10)], opts).mesh!;
    const tris = new Float32Array(cube.indices.length * 3);
    cube.indices.forEach((v, i) => tris.set(cube.positions.subarray(v * 3, v * 3 + 3), i * 3));
    const meshes = new Map([
      ['m1', tris],
      ['open', tris.slice(0, tris.length - 9)],
    ]);
    const node = makeNode({ id: 'imp', kind: 'shape', shape: { type: 'mesh', meshId: 'm1' } });
    expect(new SceneBuilder(wasm).build([node], { quality: 'normal', meshes }).stats.volume).toBeCloseTo(1000, 2);
    const open = makeNode({ id: 'o', kind: 'shape', shape: { type: 'mesh', meshId: 'open' } });
    expect(new SceneBuilder(wasm).build([open], { quality: 'normal', meshes }).errors.has('o')).toBe(true);
  });

  it.each(TEMPLATES.map((t) => [t.name, t] as const))('Vorlage „%s“ ist fehlerfrei und liegt auf dem Bett', (_name, t) => {
    const r = new SceneBuilder(wasm).build(t.build(), opts);
    expect(r.errors.size).toBe(0);
    expect(r.stats.volume).toBeGreaterThan(0);
    expect(r.stats.bounds!.min[2]).toBeCloseTo(0, 3);
  });

  it('automatische Segmentzahl wächst mit dem Radius und der Qualität', () => {
    expect(autoSegments(1, 'normal')).toBe(24);
    expect(autoSegments(50, 'normal')).toBeGreaterThan(autoSegments(5, 'normal'));
    expect(autoSegments(20, 'fine')).toBeGreaterThan(autoSegments(20, 'draft'));
  });
});

describe('STL', () => {
  const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0]);

  it('binäres STL: Schreiben und Lesen ergibt dieselben Dreiecke', () => {
    const { positions, indices } = weldTriangles(tri);
    const buf = writeBinaryStl([{ positions, indices }]);
    expect(buf.byteLength).toBe(84 + 2 * 50);
    expect(Array.from(parseStl(buf))).toEqual(Array.from(tri));
  });

  it('Normale zeigt nach außen (rechte Hand)', () => {
    const { positions, indices } = weldTriangles(tri.slice(0, 9));
    const view = new DataView(writeBinaryStl([{ positions, indices }]));
    expect(view.getFloat32(84 + 8, true)).toBeCloseTo(1); // n.z
  });

  it('ASCII-STL wird gelesen', () => {
    const ascii = `solid test
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid test`;
    expect(Array.from(parseStl(new TextEncoder().encode(ascii).buffer as ArrayBuffer))).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  });

  it('lehnt ungültige Dateien ab', () => {
    expect(() => parseStl(new ArrayBuffer(5))).toThrow();
    expect(() => parseStl(new TextEncoder().encode('kein stl, sondern text mit inhalt').buffer as ArrayBuffer)).toThrow();
  });

  it('Base64-Kodierung der Netze ist verlustfrei', () => {
    expect(Array.from(base64ToFloat32(float32ToBase64(tri)))).toEqual(Array.from(tri));
  });
});
