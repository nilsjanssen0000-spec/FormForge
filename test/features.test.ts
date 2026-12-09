/**
 * Tests der Profi-Funktionen: Stützen, Vasenmodus, Glätten, Kosten, Gewinde,
 * Aufbewahrungsboxen und „Modell teilen“.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d';
import { loadManifold } from '../src/geometry/manifold.ts';
import { SceneBuilder, type BuildResult } from '../src/geometry/build.ts';
import { findPinSpots, sectionOf } from '../src/geometry/cut.ts';
import { profileRadius, threadRadii } from '../src/geometry/thread.ts';
import { makeNode, sanitizeShape, type SceneNode } from '../shared/scene.ts';
import { sliceMesh, type SliceResult } from '../src/slicer/slice.ts';
import { writeGcode } from '../src/slicer/gcode.ts';
import { printCost, HEATUP_SECONDS } from '../src/slicer/cost.ts';
import { DEFAULT_SLICER, normalizeSlicerSettings, type SlicerSettings } from '../src/slicer/settings.ts';
import { generateThread, ISO_SIZES, THREAD_PARTS } from '../src/generators/threads.ts';
import { BOX_KINDS, DEFAULT_BOX, generateBox, normalizeBox } from '../src/generators/boxes.ts';
import { buildCutParts, cloneSubtrees } from '../src/editor/operations.ts';

const BED = { x: 220, y: 220, z: 270 };
let wasm: ManifoldToplevel;

beforeAll(async () => {
  wasm = await loadManifold();
});

function build(nodes: SceneNode[], quality: 'draft' | 'normal' = 'normal'): BuildResult {
  return new SceneBuilder(wasm).build(nodes, { quality, meshes: new Map() });
}

function slice(nodes: SceneNode[], settings: Partial<SlicerSettings> = {}): { result: SliceResult; s: SlicerSettings } {
  const s = normalizeSlicerSettings({ ...DEFAULT_SLICER, ...settings });
  const r = build(nodes);
  if (!r.mesh) throw new Error('Testmodell ergibt kein Netz');
  return { result: sliceMesh(wasm, { positions: r.mesh.positions, indices: r.mesh.indices, bed: BED }, s), s };
}

const has = (r: SliceResult, i: number, type: string) => r.layers[i].paths.some((p) => p.type === type);

/** „T“: 10-mm-Säule (20 mm hoch) mit 40 mm breitem Balken obendrauf → Überhänge links und rechts. */
const tShape = (): SceneNode[] => [
  makeNode({ id: 'g', kind: 'group' }),
  makeNode({ id: 'stem', kind: 'shape', parentId: 'g', shape: { type: 'box', width: 10, depth: 10, height: 20, rounding: 0 } }),
  makeNode({ id: 'top', kind: 'shape', parentId: 'g', position: { x: 0, y: 0, z: 20 }, shape: { type: 'box', width: 40, depth: 10, height: 4, rounding: 0 } }),
];

const box = (w: number, d: number, hgt: number): SceneNode[] => [makeNode({ id: 'b', kind: 'shape', shape: { type: 'box', width: w, depth: d, height: hgt, rounding: 0 } })];

// ---------------------------------------------------------------- Slicer

describe('Stützstrukturen', () => {
  it('warnt ohne Stützen vor Überhängen', () => {
    const { result } = slice(tShape());
    expect(result.layers.some((l) => l.paths.some((p) => p.type === 'support'))).toBe(false);
    expect(result.warnings.join(' ')).toMatch(/Überhänge/);
  });

  it('stützt nur die Überhänge, mit Abstand zum Modell', () => {
    const { result, s } = slice(tShape(), { supportMode: 'everywhere' });
    expect(has(result, 0, 'support')).toBe(true);
    expect(has(result, 50, 'support')).toBe(true);
    // Linien bleiben außerhalb der Säule (±5 mm) plus seitlicher Abstand
    const xs = result.layers[50].paths.filter((p) => p.type === 'support').flatMap((p) => p.points.filter((_, i) => i % 2 === 0));
    for (const x of xs) {
      expect(Math.abs(x)).toBeGreaterThanOrEqual(5 + s.supportXYGap - 0.05);
      expect(Math.abs(x)).toBeLessThanOrEqual(20.05);
    }
    // Oberer Abstand: direkt unter dem Balken (z = 20) bleibt eine Schicht frei
    const idx = result.layers.findIndex((l) => Math.abs(l.z - 20) < 1e-6);
    expect(has(result, idx, 'support')).toBe(false);
    expect(has(result, idx - 1, 'support')).toBe(true);
    // Darüber keine Stützen mehr
    expect(result.layers.slice(idx).some((l) => l.paths.some((p) => p.type === 'support'))).toBe(false);
    expect(result.warnings.join(' ')).not.toMatch(/Überhänge, die Stützen/);
  });

  it('„nur vom Bett“ stützt nicht auf dem Modell', () => {
    // Brücke über einem Sockel: der Überhang über dem Sockel bekommt im Bett-Modus keine Stütze
    const nodes: SceneNode[] = [
      makeNode({ id: 'g', kind: 'group' }),
      makeNode({ id: 'base', kind: 'shape', parentId: 'g', shape: { type: 'box', width: 40, depth: 10, height: 4, rounding: 0 } }),
      makeNode({ id: 'col', kind: 'shape', parentId: 'g', position: { x: -15, y: 0, z: 4 }, shape: { type: 'box', width: 10, depth: 10, height: 10, rounding: 0 } }),
      makeNode({ id: 'arm', kind: 'shape', parentId: 'g', position: { x: 0, y: 0, z: 14 }, shape: { type: 'box', width: 40, depth: 10, height: 3, rounding: 0 } }),
    ];
    const every = slice(nodes, { supportMode: 'everywhere' }).result;
    const plate = slice(nodes, { supportMode: 'buildplate' }).result;
    const mid = every.layers.findIndex((l) => Math.abs(l.z - 9) < 1e-6);
    expect(has(every, mid, 'support')).toBe(true);
    expect(has(plate, mid, 'support')).toBe(false);
  });

  it('schreibt Stützen als eigenen Typ in den G-Code', () => {
    const { result, s } = slice(tShape(), { supportMode: 'everywhere' });
    const out = writeGcode(result, s, { bed: BED, title: 'T' });
    expect(out.gcode).toContain(';TYPE:SUPPORT');
  });
});

describe('Vasenmodus', () => {
  it('druckt nach dem Boden nur eine Außenwand mit stetig steigendem Z', () => {
    const vase = [makeNode({ id: 'v', kind: 'shape', shape: { type: 'cylinder', radiusBottom: 20, radiusTop: 25, height: 20, segments: 0 } })];
    const { result, s } = slice(vase, { vaseMode: true });
    const B = Math.max(1, s.bottomLayers);
    expect(result.layers[B - 1].spiral).toBeFalsy();
    for (const layer of result.layers.slice(B)) {
      expect(layer.spiral).toBe(true);
      expect(layer.paths.map((p) => p.type)).toEqual(['wall-outer']);
    }
    const out = writeGcode(result, s, { bed: BED, title: 'Vase' });
    const body = out.gcode.slice(out.gcode.indexOf(';LAYER:0'), out.gcode.indexOf(';TIME_ELAPSED'));
    const zs = body
      .split('\n')
      .filter((l) => /^G[01] .*Z/.test(l))
      .map((l) => Number(/Z([\d.]+)/.exec(l)![1]));
    expect(zs.length).toBeGreaterThan(result.layers.length);
    for (let i = 1; i < zs.length; i++) expect(zs[i]).toBeGreaterThanOrEqual(zs[i - 1] - 1e-9);
  });
});

describe('Glätten', () => {
  it('glättet nur die oberste Fläche', () => {
    const { result, s } = slice(box(30, 20, 5), { ironing: true });
    const last = result.layers.length - 1;
    expect(has(result, last, 'ironing')).toBe(true);
    for (let i = 0; i < last; i++) expect(has(result, i, 'ironing')).toBe(false);
    const ironing = result.layers[last].paths.filter((p) => p.type === 'ironing');
    expect(ironing.every((p) => p.flow !== undefined && p.flow < 0.5)).toBe(true);
    expect(writeGcode(result, s, { bed: BED, title: 'Box' }).gcode).toContain(';TYPE:IRONING');
  });

  it('ohne Glätten keine Glättbahnen', () => {
    const { result } = slice(box(30, 20, 5));
    expect(result.layers.some((l) => l.paths.some((p) => p.type === 'ironing'))).toBe(false);
  });
});

describe('Kostenrechner', () => {
  it('rechnet Filament und Strom inklusive Aufheizen', () => {
    const c = printCost({ seconds: 3600 - HEATUP_SECONDS, filamentGrams: 100 }, { filamentPrice: 25, printerPower: 200, electricityPrice: 0.4 });
    expect(c.material).toBeCloseTo(2.5, 9);
    expect(c.kWh).toBeCloseTo(0.2, 9);
    expect(c.energy).toBeCloseTo(0.08, 9);
    expect(c.total).toBeCloseTo(2.58, 9);
  });

  it('negative Werte zählen nicht', () => {
    const c = printCost({ seconds: -5, filamentGrams: -1 }, { filamentPrice: 25, printerPower: 0, electricityPrice: 0.4 });
    expect(c.total).toBe(0);
  });
});

describe('Slicer-Einstellungen (neue Felder)', () => {
  it('setzt Standardwerte und begrenzt Eingaben', () => {
    const d = normalizeSlicerSettings({});
    expect(d.supportMode).toBe('none');
    expect(d.vaseMode).toBe(false);
    expect(d.ironing).toBe(false);
    // Absichtlich falsche Typen (z. B. aus manipuliertem localStorage)
    const s = normalizeSlicerSettings({
      supportMode: 'kaputt',
      supportAngle: 5,
      supportDensity: 99,
      supportZGap: 9,
      supportXYGap: 0,
      vaseMode: 'ja',
      ironing: true,
      filamentPrice: -3,
      printerPower: 99999,
      electricityPrice: 7,
    } as unknown as Partial<SlicerSettings>);
    expect(s.supportMode).toBe('none');
    expect(s.supportAngle).toBe(20);
    expect(s.supportDensity).toBe(50);
    expect(s.supportZGap).toBe(1);
    expect(s.supportXYGap).toBe(0.2);
    expect(s.vaseMode).toBe(false);
    expect(s.ironing).toBe(true);
    expect(s.filamentPrice).toBe(0);
    expect(s.printerPower).toBe(3000);
    expect(s.electricityPrice).toBe(5);
  });
});

// ---------------------------------------------------------------- Gewinde

describe('Gewinde', () => {
  it('Profil bleibt zwischen Kern- und Außenradius und ist über eine Steigung geschlossen', () => {
    const { major, minor } = threadRadii({ diameter: 8, pitch: 1.25, tolerance: 0, internal: false });
    expect(major).toBeCloseTo(4, 9);
    expect(major - minor).toBeCloseTo(0.6134 * 1.25, 3);
    for (let u = 0; u < 1.25; u += 0.05) {
      const r = profileRadius(u, 1.25, major, minor);
      expect(r).toBeGreaterThanOrEqual(minor - 1e-9);
      expect(r).toBeLessThanOrEqual(major + 1e-9);
    }
    // stetig am Periodenende (u → P) und am Anfang: beide Male Außenradius
    expect(profileRadius(1.25 - 1e-9, 1.25, major, minor)).toBeCloseTo(major, 6);
    expect(profileRadius(0, 1.25, major, minor)).toBeCloseTo(major, 9);
  });

  it('M8-Gewindestange ist dicht und hat ein plausibles Volumen', () => {
    const shape = sanitizeShape({ type: 'thread', diameter: 8, pitch: 1.25, length: 20, tolerance: 0, internal: false, chamfer: false });
    const r = build([makeNode({ id: 't', kind: 'shape', shape })]);
    expect(r.errors.size).toBe(0);
    expect(r.stats.parts).toBe(1);
    const { major, minor } = threadRadii({ diameter: 8, pitch: 1.25, tolerance: 0, internal: false });
    expect(r.stats.volume).toBeGreaterThan(Math.PI * minor * minor * 20);
    expect(r.stats.volume).toBeLessThan(Math.PI * major * major * 20);
    expect(r.stats.bounds!.max[2]).toBeCloseTo(20, 3);
  });

  it('Innengewinde als Bohrung ergibt ein Loch mit Gewinde', () => {
    const shape = sanitizeShape({ type: 'thread', diameter: 8, pitch: 1.25, length: 10, tolerance: 0.2, internal: true, chamfer: true });
    const nodes = [
      makeNode({ id: 'g', kind: 'group', operation: 'difference' }),
      makeNode({ id: 'b', kind: 'shape', parentId: 'g', position: { x: 0, y: 0, z: 0 }, shape: { type: 'box', width: 16, depth: 16, height: 10, rounding: 0 } }),
      makeNode({ id: 't', kind: 'shape', parentId: 'g', shape }),
    ];
    const r = build(nodes);
    expect(r.errors.size).toBe(0);
    expect(r.stats.parts).toBe(1);
    expect(r.stats.volume).toBeLessThan(16 * 16 * 10 - Math.PI * 3.2 * 3.2 * 10);
  });

  it('begrenzt unsinnige Gewindeparameter', () => {
    const s = sanitizeShape({ type: 'thread', diameter: 4, pitch: 50, length: -1, tolerance: 9, internal: 'x' as unknown as boolean, chamfer: true });
    expect(s.type).toBe('thread');
    if (s.type !== 'thread') return;
    expect(s.pitch).toBeLessThanOrEqual(2);
    expect(s.length).toBeGreaterThanOrEqual(0.5);
    expect(s.tolerance).toBeLessThanOrEqual(2);
    expect(s.internal).toBe(false);
  });

  it.each(THREAD_PARTS.map(([part]) => part))('Generator „%s“ (M6) baut fehlerfrei', (part) => {
    const g = generateThread({ size: 'M6', part, length: 12, clearance: 0.3 });
    expect(g.nodes.length).toBeGreaterThan(0);
    const r = build(g.nodes, 'draft');
    expect(r.errors.size).toBe(0);
    expect(r.mesh).not.toBeNull();
    expect(r.stats.volume).toBeGreaterThan(0);
  });

  it('kennt die ISO-Regelgewinde M3–M20', () => {
    const pitch = (name: string) => ISO_SIZES.find((x) => x.name === name)?.pitch;
    expect(pitch('M8')).toBe(1.25);
    expect(pitch('M3')).toBe(0.5);
    expect(pitch('M20')).toBe(2.5);
  });
});

// ---------------------------------------------------------------- Boxen

describe('Aufbewahrungsboxen', () => {
  it.each(BOX_KINDS.map(([kind]) => kind))('„%s“ baut fehlerfrei und passt zu den Außenmaßen', (kind) => {
    const g = generateBox({ ...DEFAULT_BOX, kind, width: 80, depth: 60, height: 30 });
    const r = build(g.nodes, 'draft');
    expect(r.errors.size).toBe(0);
    expect(r.mesh).not.toBeNull();
    expect(r.stats.volume).toBeGreaterThan(0);
    // Volumen kleiner als ein voller Block derselben Fläche (Box ist hohl)
    expect(r.stats.volume).toBeLessThan(80 * 60 * 30 * 2);
  });

  it('Fächerbox hat die angegebenen Außenmaße', () => {
    const g = generateBox({ ...DEFAULT_BOX, kind: 'compartments', width: 100, depth: 70, height: 35, rounding: 0 });
    const b = build(g.nodes, 'draft').stats.bounds!;
    expect(b.max[0] - b.min[0]).toBeCloseTo(100, 1);
    expect(b.max[1] - b.min[1]).toBeCloseTo(70, 1);
    expect(b.max[2] - b.min[2]).toBeCloseTo(35, 1);
  });

  it('normalizeBox begrenzt Eingaben', () => {
    const b = normalizeBox({ ...DEFAULT_BOX, kind: 'sliding', wall: 0.5, cols: 99, rows: 0 });
    expect(b.wall).toBeGreaterThanOrEqual(2.4);
    expect(b.cols).toBeLessThan(99);
    expect(b.rows).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------- Modell teilen

describe('Modell teilen', () => {
  const block = (): SceneNode[] => [makeNode({ id: 'blk', kind: 'shape', shape: { type: 'box', width: 40, depth: 20, height: 30, rounding: 0 } })];

  it('sectionOf bildet Schnittpunkte richtig in Weltkoordinaten ab', () => {
    const nodes = [makeNode({ id: 'blk', kind: 'shape', position: { x: 10, y: -5, z: 0 }, shape: { type: 'box', width: 40, depth: 20, height: 30, rounding: 0 } })];
    for (const axis of ['x', 'y', 'z'] as const) {
      const pos = { x: 12, y: -3, z: 15 }[axis];
      const res = new SceneBuilder(wasm).withModel(nodes, { quality: 'normal', meshes: new Map() }, (model) => {
        const { section, toWorld } = sectionOf(model, axis, pos);
        const pts = section.toPolygons().flat().map(([u, v]) => toWorld(u, v));
        section.delete();
        return pts;
      })!;
      expect(res.length).toBeGreaterThanOrEqual(4);
      for (const [x, y, z] of res) {
        expect(x).toBeGreaterThanOrEqual(-10 - 1e-6);
        expect(x).toBeLessThanOrEqual(30 + 1e-6);
        expect(y).toBeGreaterThanOrEqual(-15 - 1e-6);
        expect(y).toBeLessThanOrEqual(5 + 1e-6);
        expect(z).toBeGreaterThanOrEqual(-1e-6);
        expect(z).toBeLessThanOrEqual(30 + 1e-6);
        expect({ x, y, z }[axis]).toBeCloseTo(pos, 6);
      }
    }
  });

  it('findPinSpots legt Stifte mit Rand in die Schnittfläche', () => {
    const spots = new SceneBuilder(wasm).withModel(block(), { quality: 'normal', meshes: new Map() }, (model, w) => findPinSpots(w, model, 'z', 15, 2.65))!;
    expect(spots.length).toBe(2);
    for (const [x, y, z] of spots) {
      expect(z).toBeCloseTo(15, 6);
      expect(Math.abs(x)).toBeLessThanOrEqual(20 - 2.65 - 2 + 1e-6);
      expect(Math.abs(y)).toBeLessThanOrEqual(10 - 2.65 - 2 + 1e-6);
    }
    const d = Math.hypot(spots[0][0] - spots[1][0], spots[0][1] - spots[1][1]);
    expect(d).toBeGreaterThan(2 * 2.65 + 4);
  });

  it('kein Platz für Stifte → keine Stellen', () => {
    const thin = [makeNode({ id: 't', kind: 'shape', shape: { type: 'box', width: 4, depth: 4, height: 20, rounding: 0 } })];
    const spots = new SceneBuilder(wasm).withModel(thin, { quality: 'normal', meshes: new Map() }, (model, w) => findPinSpots(w, model, 'z', 10, 2.65))!;
    expect(spots).toEqual([]);
  });

  it.each(['x', 'y', 'z'] as const)('Teile entlang %s ergeben zusammen das Original minus Stiftlöcher', (axis) => {
    const nodes = block();
    const original = build(nodes).stats;
    const b = original.bounds!;
    const pos = { x: 5, y: 2, z: 12 }[axis];
    const params = { axis, position: pos, layFlat: true, pins: true, pinDiameter: 5, pinLength: 10, clearance: 0.15 };
    const spots = new SceneBuilder(wasm).withModel(nodes, { quality: 'normal', meshes: new Map() }, (model, w) => findPinSpots(w, model, axis, pos, 2.65))!;
    expect(spots.length).toBeGreaterThan(0);
    const { created, partIds, pinIds } = buildCutParts(nodes, ['blk'], b, spots, params);
    expect(partIds).toHaveLength(2);
    expect(pinIds).toHaveLength(spots.length);
    // Original bleibt unverändert (neue IDs)
    expect(created.some((n) => n.id === 'blk')).toBe(false);

    const vol = (rootId: string) => {
      const sub = created.filter((n) => n.id === rootId || isDescendant(created, n, rootId)).map((n) => (n.id === rootId ? { ...n, parentId: null } : n));
      const r = build(sub);
      expect(r.errors.size).toBe(0);
      expect(r.stats.parts).toBe(1);
      return r.stats;
    };
    const p1 = vol(partIds[0]);
    const p2 = vol(partIds[1]);
    const holeVol = spots.length * Math.PI * 2.65 * 2.65 * 11; // Lochlänge = Stift + 2 × 0,5 mm
    expect(p1.volume + p2.volume).toBeCloseTo(original.volume - holeVol, -1);
    // flach gelegt: Schnittfläche liegt bei beiden Teilen unten (gleiche Höhe wie Schnitt-Abstand)
    const lowSize = pos - b.min[{ x: 0, y: 1, z: 2 }[axis]];
    expect(p1.bounds!.max[2] - p1.bounds!.min[2]).toBeCloseTo(lowSize, 1);
  });

  it('ohne Stifte entstehen reine Schnittmengen', () => {
    const nodes = block();
    const b = build(nodes).stats.bounds!;
    const { created, pinIds } = buildCutParts(nodes, ['blk'], b, [], { axis: 'z', position: 10, layFlat: false, pins: false, pinDiameter: 5, pinLength: 10, clearance: 0.15 });
    expect(pinIds).toEqual([]);
    const parts = created.filter((n) => n.parentId === null);
    expect(parts.map((n) => n.operation)).toEqual(['intersection', 'intersection']);
  });

  it('cloneSubtrees kopiert mit neuen IDs und gleicher Reihenfolge', () => {
    const nodes: SceneNode[] = [
      makeNode({ id: 'g', kind: 'group', operation: 'difference' }),
      makeNode({ id: 'a', kind: 'shape', parentId: 'g', shape: { type: 'box', width: 10, depth: 10, height: 10, rounding: 0 } }),
      makeNode({ id: 'c', kind: 'shape', parentId: 'g', shape: { type: 'sphere', radius: 3 } }),
    ];
    const copy = cloneSubtrees(nodes, ['g'], 'neu');
    expect(copy).toHaveLength(3);
    expect(copy.map((n) => n.kind)).toEqual(['group', 'shape', 'shape']);
    expect(copy[0].parentId).toBe('neu');
    expect(copy[1].parentId).toBe(copy[0].id);
    expect(new Set(copy.map((n) => n.id)).size).toBe(3);
    expect(copy.some((n) => ['g', 'a', 'c'].includes(n.id))).toBe(false);
  });
});

function isDescendant(nodes: readonly SceneNode[], n: SceneNode, rootId: string): boolean {
  let cur: SceneNode | undefined = n;
  while (cur?.parentId) {
    if (cur.parentId === rootId) return true;
    cur = nodes.find((x) => x.id === cur!.parentId);
  }
  return false;
}
