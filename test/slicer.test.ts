import { beforeAll, describe, expect, it } from 'vitest';
import type { ManifoldToplevel } from 'manifold-3d';
import { loadManifold } from '../src/geometry/manifold.ts';
import { SceneBuilder } from '../src/geometry/build.ts';
import { makeNode, type SceneNode } from '../shared/scene.ts';
import { clipLines, orderSegments, SliceError, sliceMesh, type SliceResult } from '../src/slicer/slice.ts';
import { writeGcode } from '../src/slicer/gcode.ts';
import { DEFAULT_SLICER, normalizeSlicerSettings, type SlicerSettings } from '../src/slicer/settings.ts';

const BED = { x: 220, y: 220, z: 270 };
let wasm: ManifoldToplevel;

beforeAll(async () => {
  wasm = await loadManifold();
});

/** 20-mm-Würfel mit senkrechter 8-mm-Bohrung in der Mitte. */
function cubeWithHole(): SceneNode[] {
  return [
    makeNode({ id: 'g', kind: 'group', operation: 'difference' }),
    makeNode({ id: 'b', kind: 'shape', parentId: 'g', shape: { type: 'box', width: 20, depth: 20, height: 20, rounding: 0 } }),
    makeNode({
      id: 'h',
      kind: 'shape',
      parentId: 'g',
      position: { x: 0, y: 0, z: -1 },
      shape: { type: 'cylinder', radiusBottom: 4, radiusTop: 4, height: 22, segments: 0 },
    }),
  ];
}

function meshOf(nodes: SceneNode[]) {
  const r = new SceneBuilder(wasm).build(nodes, { quality: 'normal', meshes: new Map() });
  if (!r.mesh) throw new Error('Testmodell ergibt kein Netz');
  return { positions: r.mesh.positions, indices: r.mesh.indices, volume: r.stats.volume };
}

function slice(nodes: SceneNode[], settings: Partial<SlicerSettings> = {}): { result: SliceResult; s: SlicerSettings } {
  const s = normalizeSlicerSettings({ ...DEFAULT_SLICER, ...settings });
  const m = meshOf(nodes);
  return { result: sliceMesh(wasm, { positions: m.positions, indices: m.indices, bed: BED }, s), s };
}

const typesOf = (r: SliceResult, i: number) => new Set(r.layers[i].paths.map((p) => p.type));

describe('sliceMesh', () => {
  it('erzeugt die erwartete Schichtzahl und Schichthöhen', () => {
    const { result } = slice(cubeWithHole());
    expect(result.layers).toHaveLength(100);
    expect(result.layers[0].z).toBeCloseTo(0.2, 6);
    expect(result.layers.at(-1)!.z).toBeCloseTo(20, 6);
    for (let i = 1; i < result.layers.length; i++) {
      expect(result.layers[i].z).toBeGreaterThan(result.layers[i - 1].z);
      expect(result.layers[i].height).toBeCloseTo(0.2, 6);
    }
    expect(result.warnings).toEqual([]);
  });

  it('druckt Boden und Deckel massiv und die Mitte mit Füllung', () => {
    const { result } = slice(cubeWithHole());
    for (const i of [0, 1, 2, 3, 96, 97, 98, 99]) {
      expect(typesOf(result, i).has('skin'), `Schicht ${i}`).toBe(true);
      expect(typesOf(result, i).has('infill'), `Schicht ${i}`).toBe(false);
    }
    for (const i of [4, 50, 95]) {
      expect(typesOf(result, i).has('infill'), `Schicht ${i}`).toBe(true);
      expect(typesOf(result, i).has('skin'), `Schicht ${i}`).toBe(false);
    }
  });

  it('legt Wände um Außenkontur und Bohrung an der richtigen Stelle', () => {
    const { result } = slice(cubeWithHole());
    const layer = result.layers[50];
    const outer = layer.paths.filter((p) => p.type === 'wall-outer');
    const inner = layer.paths.filter((p) => p.type === 'wall-inner');
    // je eine Außen- und Innenwand für Kontur und Loch
    expect(outer).toHaveLength(2);
    expect(inner).toHaveLength(2);
    expect(outer.every((p) => p.closed)).toBe(true);

    const extent = (pts: number[]) => {
      let max = 0;
      for (let k = 0; k < pts.length; k += 2) max = Math.max(max, Math.abs(pts[k]), Math.abs(pts[k + 1]));
      return max;
    };
    const radius = (pts: number[]) => Math.hypot(pts[0], pts[1]);
    const [contour, hole] = [...outer].sort((a, b) => extent(b.points) - extent(a.points));
    // Mitte der Außenwand liegt eine halbe Linienbreite innerhalb der Modellkante
    expect(extent(contour.points)).toBeCloseTo(10 - 0.2, 1);
    expect(radius(hole.points)).toBeCloseTo(4 + 0.2, 1);
  });

  it('legt eine Umrandung (Skirt) nur in der ersten Schicht an', () => {
    const { result } = slice(cubeWithHole());
    expect(result.layers[0].paths.filter((p) => p.type === 'skirt')).toHaveLength(3);
    expect(result.layers.slice(1).some((l) => l.paths.some((p) => p.type === 'skirt'))).toBe(false);
    const none = slice(cubeWithHole(), { adhesion: 'none' }).result;
    expect(none.layers[0].paths.some((p) => p.type === 'skirt')).toBe(false);
  });

  it('ohne Füllung bleibt die Mitte leer', () => {
    const { result } = slice(cubeWithHole(), { infillDensity: 0 });
    expect(typesOf(result, 50).has('infill')).toBe(false);
    expect(typesOf(result, 50).has('wall-outer')).toBe(true);
  });

  it('lehnt Modelle außerhalb des Druckbetts ab', () => {
    const nodes = [makeNode({ id: 'b', kind: 'shape', shape: { type: 'box', width: 300, depth: 20, height: 10, rounding: 0 } })];
    expect(() => slice(nodes)).toThrow(SliceError);
    expect(() => slice(nodes)).toThrow(/Druckbett/);
  });

  it('lehnt Modelle ab, die höher als der Bauraum sind', () => {
    const nodes = [makeNode({ id: 'b', kind: 'shape', shape: { type: 'box', width: 10, depth: 10, height: 300, rounding: 0 } })];
    expect(() => slice(nodes)).toThrow(/Bauraum/);
  });

  it('senkt schwebende Modelle auf das Bett ab und warnt', () => {
    const nodes = [
      makeNode({ id: 'b', kind: 'shape', position: { x: 0, y: 0, z: 5 }, shape: { type: 'box', width: 10, depth: 10, height: 4, rounding: 0 } }),
    ];
    const { result } = slice(nodes);
    expect(result.layers).toHaveLength(20);
    expect(result.warnings.join(' ')).toMatch(/abgesenkt/);
  });
});

describe('writeGcode', () => {
  const run = (settings: Partial<SlicerSettings> = {}) => {
    const { result, s } = slice(cubeWithHole(), settings);
    return { ...writeGcode(result, s, { bed: BED, title: 'Würfel\nTest', version: '1.0.0' }), result, s };
  };

  it('schreibt Kopfzeilen, Temperaturen und relative Extrusion', () => {
    const { gcode, s } = run();
    const lines = gcode.split('\n');
    expect(lines[0]).toBe(';FLAVOR:Marlin');
    expect(gcode).toContain(';LAYER_COUNT:100');
    expect(gcode).toContain(`M104 S${s.nozzleTemp}`);
    expect(gcode).toContain(`M190 S${s.bedTemp}`);
    expect(gcode).toContain('M83');
    expect(gcode).not.toMatch(/\{(nozzle|bed|bedX|bedY|bedZ)\}/);
    expect(gcode).not.toContain('@PROGRESS@');
    // Zeilenumbruch im Titel darf keine neue G-Code-Zeile erzeugen
    expect(lines.some((l) => l === 'Test')).toBe(false);
    expect(gcode.indexOf('M83')).toBeLessThan(gcode.indexOf(';LAYER:0'));
  });

  it('bleibt mit allen Bewegungen auf dem Druckbett und steigt in Z monoton', () => {
    const { gcode } = run();
    const body = gcode.slice(gcode.indexOf(';LAYER:0'), gcode.indexOf(';TIME_ELAPSED'));
    let lastZ = 0;
    let moves = 0;
    for (const line of body.split('\n')) {
      if (!/^G[01] /.test(line)) continue;
      const x = /X(-?[\d.]+)/.exec(line);
      const y = /Y(-?[\d.]+)/.exec(line);
      const z = /Z(-?[\d.]+)/.exec(line);
      if (x) {
        moves++;
        expect(Number(x[1])).toBeGreaterThanOrEqual(0);
        expect(Number(x[1])).toBeLessThanOrEqual(BED.x);
        // Würfel liegt mittig: Bewegungen nahe der Bettmitte (Skirt 10 mm Abstand)
        expect(Math.abs(Number(x[1]) - BED.x / 2)).toBeLessThan(25);
      }
      if (y) {
        expect(Number(y[1])).toBeGreaterThanOrEqual(0);
        expect(Number(y[1])).toBeLessThanOrEqual(BED.y);
      }
      if (z) {
        expect(Number(z[1])).toBeGreaterThan(lastZ);
        lastZ = Number(z[1]);
      }
    }
    expect(moves).toBeGreaterThan(1000);
    expect(lastZ).toBeCloseTo(20, 3);
  });

  it('gleicht Ein- und Rückzug aus und summiert die Extrusion korrekt', () => {
    const { gcode, stats } = run();
    const body = gcode.slice(gcode.indexOf(';LAYER:0'), gcode.indexOf(';TIME_ELAPSED'));
    let printed = 0;
    let retract = 0;
    for (const line of body.split('\n')) {
      const e = /^G1 .*E(-?[\d.]+)/.exec(line);
      if (!e) continue;
      const v = Number(e[1]);
      if (/X|Y/.test(line)) printed += v;
      else retract += v;
    }
    // Rückzug/Wiedereinzug heben sich auf (höchstens ein offener Rückzug am Ende)
    expect(Math.abs(retract)).toBeLessThanOrEqual(DEFAULT_SLICER.retractLength + 1e-6);
    expect(printed).toBeCloseTo(stats.filamentMm, 0);
  });

  it('liefert plausible Statistik', () => {
    const { stats } = run();
    const volume = meshOf(cubeWithHole()).volume; // mm³
    const filamentVolume = stats.filamentMm * Math.PI * 0.875 ** 2;
    // Füllung 30 % plus Wände und Boden/Deckel: deutlich weniger als massiv, deutlich mehr als nur 30 %
    expect(filamentVolume).toBeGreaterThan(volume * 0.3);
    expect(filamentVolume).toBeLessThan(volume * 1.05);
    expect(stats.filamentGrams).toBeCloseTo((filamentVolume * 1.27) / 1000, 3);
    expect(stats.layers).toBe(100);
    expect(stats.seconds).toBeGreaterThan(10 * 60);
    expect(stats.seconds).toBeLessThan(90 * 60);
  });

  it('mehr Füllung braucht mehr Filament', () => {
    const low = run({ infillDensity: 10 }).stats.filamentMm;
    const high = run({ infillDensity: 60 }).stats.filamentMm;
    expect(high).toBeGreaterThan(low * 1.2);
  });

  it('erzeugt Vorschaudaten passend zu den Schichten', () => {
    const { preview } = run();
    expect(preview.layerEnds).toHaveLength(100);
    expect(preview.layerZ).toHaveLength(100);
    expect(preview.positions.length).toBe(preview.types.length * 6);
    expect(preview.layerEnds.at(-1)).toBe(preview.types.length);
    for (let i = 1; i < preview.layerEnds.length; i++) expect(preview.layerEnds[i]).toBeGreaterThan(preview.layerEnds[i - 1]);
  });

  it('schaltet den Lüfter erst ab Schicht 1 ein', () => {
    const { gcode } = run();
    const fanOn = gcode.indexOf('M106');
    expect(fanOn).toBeGreaterThan(gcode.indexOf(';LAYER:1\n'));
    expect(fanOn).toBeLessThan(gcode.indexOf(';LAYER:2\n'));
  });
});

describe('Hilfsfunktionen', () => {
  const square = (s: number): [number, number][] => [
    [-s, -s],
    [s, -s],
    [s, s],
    [-s, s],
  ];

  it('clipLines füllt ein Quadrat mit parallelen Linien', () => {
    const lines = clipLines([square(5)], 0, 1, 0.5);
    expect(lines).toHaveLength(10);
    for (const [a, b] of lines) {
      expect(a[1]).toBeCloseTo(b[1], 9); // waagerecht
      expect(Math.abs(b[0] - a[0])).toBeCloseTo(10, 6);
    }
  });

  it('clipLines spart Löcher aus (Gerade-Ungerade-Regel)', () => {
    const hole = square(2).reverse();
    const lines = clipLines([square(5), hole], 0, 1, 0.5);
    const total = lines.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
    // 10 Linien × 10 mm minus 4 Linien × 4 mm durch das Loch
    expect(total).toBeCloseTo(100 - 16, 6);
  });

  it('clipLines liefert nichts bei leerem Gebiet oder ungültigem Abstand', () => {
    expect(clipLines([], 45, 1)).toEqual([]);
    expect(clipLines([square(5)], 45, 0)).toEqual([]);
  });

  it('orderSegments beginnt beim nächstgelegenen Segment und behält alle', () => {
    const segs: [number, number][][] = [
      [
        [10, 0],
        [20, 0],
      ],
      [
        [0, 1],
        [5, 1],
      ],
    ];
    const { ordered, end } = orderSegments(segs, [6, 1]);
    expect(ordered).toHaveLength(2);
    expect(ordered[0][0]).toEqual([5, 1]); // umgedreht, weil das Ende näher liegt
    expect(end).toEqual(ordered[1].at(-1));
  });

  it('normalizeSlicerSettings begrenzt ungültige Werte', () => {
    const s = normalizeSlicerSettings({
      layerHeight: 5,
      infillDensity: 250,
      walls: -3,
      nozzleTemp: 999,
      material: 'holz' as never,
      printSpeed: Number.NaN,
    });
    expect(s.layerHeight).toBeLessThanOrEqual(s.lineWidth * 0.8);
    expect(s.infillDensity).toBe(100);
    expect(s.walls).toBe(1);
    expect(s.nozzleTemp).toBeLessThanOrEqual(300);
    expect(s.material).toBe(DEFAULT_SLICER.material);
    expect(s.printSpeed).toBe(DEFAULT_SLICER.printSpeed);
    expect(normalizeSlicerSettings(undefined)).toEqual(DEFAULT_SLICER);
  });
});
