/**
 * Offline-Vorlagen: funktionieren ohne KI und dienen als Startpunkt.
 */
import { makeNode, type SceneNode, type Vec2 } from '../shared/scene.ts';

export interface Template {
  id: string;
  name: string;
  description: string;
  build(): SceneNode[];
}

const CUT = '#ff5a5a';

function gearProfile(teeth: number, module: number): Vec2[] {
  const pitchR = (teeth * module) / 2;
  const outerR = pitchR + module;
  const rootR = pitchR - 1.25 * module;
  const pts: Vec2[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    // Trapezförmiger Zahn: Fuß breiter als Kopf
    const shape: [number, number][] = [
      [rootR, -0.3],
      [outerR, -0.14],
      [outerR, 0.14],
      [rootR, 0.3],
    ];
    for (const [r, f] of shape) {
      const ang = a + f * step;
      pts.push({ x: +(r * Math.cos(ang)).toFixed(4), y: +(r * Math.sin(ang)).toFixed(4) });
    }
  }
  return pts;
}

export const TEMPLATES: Template[] = [
  {
    id: 'pen-holder',
    name: 'Stifthalter',
    description: 'Sechseckiger Becher, 80 × 100 mm',
    build: () => [
      makeNode({ id: 'cup', kind: 'group', operation: 'difference', name: 'Stifthalter', color: '#4f8cff' }),
      makeNode({ id: 'body', parentId: 'cup', kind: 'shape', name: 'Körper', color: '#4f8cff', shape: { type: 'cylinder', radiusBottom: 40, radiusTop: 42, height: 100, segments: 6 } }),
      makeNode({ id: 'inner', parentId: 'cup', kind: 'shape', name: 'Innenraum', color: CUT, position: { x: 0, y: 0, z: 2.5 }, shape: { type: 'cylinder', radiusBottom: 37.5, radiusTop: 39.5, height: 100, segments: 6 } }),
    ],
  },
  {
    id: 'phone-stand',
    name: 'Handyständer',
    description: 'Geneigter Ständer mit Kabeldurchführung',
    build: () => [
      makeNode({ id: 'stand', kind: 'group', operation: 'difference', name: 'Handyständer', color: '#46a758' }),
      makeNode({
        id: 'profile',
        parentId: 'stand',
        kind: 'shape',
        name: 'Seitenprofil',
        color: '#46a758',
        rotation: { x: 90, y: 0, z: 0 },
        position: { x: 0, y: 35, z: 0 },
        shape: {
          type: 'polygon',
          height: 70,
          twist: 0,
          scaleTop: 1,
          points: [
            { x: -45, y: 0 },
            { x: 45, y: 0 },
            { x: 45, y: 5 },
            { x: -5, y: 5 },
            { x: 30, y: 75 },
            { x: 24, y: 78 },
            { x: -16, y: 5 },
            { x: -32, y: 5 },
            { x: -32, y: 18 },
            { x: -38, y: 18 },
            { x: -38, y: 5 },
            { x: -45, y: 5 },
          ],
        },
      }),
      makeNode({ id: 'cable', parentId: 'stand', kind: 'shape', name: 'Kabelschlitz', color: CUT, position: { x: -20, y: 0, z: -1 }, shape: { type: 'box', width: 14, depth: 12, height: 20, rounding: 0 } }),
    ],
  },
  {
    id: 'vase',
    name: 'Vase',
    description: 'Gedrehte Vase mit Boden, 140 mm hoch',
    build: () => {
      const outer: Vec2[] = [];
      const inner: Vec2[] = [];
      const h = 140;
      for (let i = 0; i <= 28; i++) {
        const z = (i / 28) * h;
        const r = 32 + 10 * Math.sin((z / h) * Math.PI * 1.4) - (z / h) * 8;
        outer.push({ x: +r.toFixed(3), y: +z.toFixed(3) });
        if (z >= 2) inner.unshift({ x: +(r - 1.8).toFixed(3), y: +z.toFixed(3) });
      }
      return [
        makeNode({
          id: 'vase',
          kind: 'shape',
          name: 'Vase',
          color: '#e5484d',
          shape: { type: 'revolve', angle: 360, profile: [{ x: 0, y: 0 }, ...outer, ...inner, { x: 0, y: 2 }] },
        }),
      ];
    },
  },
  {
    id: 'gear',
    name: 'Zahnrad',
    description: '20 Zähne, Modul 2, Bohrung 5 mm',
    build: () => [
      makeNode({ id: 'gear', kind: 'group', operation: 'difference', name: 'Zahnrad', color: '#ffb224' }),
      makeNode({ id: 'teeth', parentId: 'gear', kind: 'shape', name: 'Zahnkranz', color: '#ffb224', shape: { type: 'polygon', points: gearProfile(20, 2), height: 8, twist: 0, scaleTop: 1 } }),
      makeNode({ id: 'bore', parentId: 'gear', kind: 'shape', name: 'Bohrung', color: CUT, position: { x: 0, y: 0, z: -1 }, shape: { type: 'cylinder', radiusBottom: 2.6, radiusTop: 2.6, height: 10, segments: 0 } }),
    ],
  },
  {
    id: 'keychain',
    name: 'Schlüsselanhänger',
    description: 'Abgerundete Plakette mit Öse',
    build: () => [
      makeNode({ id: 'tag', kind: 'group', operation: 'difference', name: 'Anhänger', color: '#8e4ec6' }),
      makeNode({ id: 'plate', parentId: 'tag', kind: 'shape', name: 'Platte', color: '#8e4ec6', shape: { type: 'box', width: 55, depth: 28, height: 4, rounding: 1.5 } }),
      makeNode({ id: 'eye', parentId: 'tag', kind: 'shape', name: 'Öse', color: CUT, position: { x: -20, y: 0, z: -1 }, shape: { type: 'cylinder', radiusBottom: 2.5, radiusTop: 2.5, height: 6, segments: 0 } }),
      makeNode({ id: 'pocket', parentId: 'tag', kind: 'shape', name: 'Vertiefung', color: CUT, position: { x: 6, y: 0, z: 3 }, shape: { type: 'box', width: 34, depth: 18, height: 2, rounding: 0.9 } }),
    ],
  },
  {
    id: 'nut',
    name: 'Sechskantmutter M8',
    description: 'SW 13, Höhe 6,5 mm (ohne Gewinde)',
    build: () => [
      makeNode({ id: 'nut', kind: 'group', operation: 'difference', name: 'Mutter M8', color: '#9aa4b2' }),
      makeNode({ id: 'hex', parentId: 'nut', kind: 'shape', name: 'Sechskant', color: '#9aa4b2', shape: { type: 'cylinder', radiusBottom: 7.505, radiusTop: 7.505, height: 6.5, segments: 6 } }),
      makeNode({ id: 'hole', parentId: 'nut', kind: 'shape', name: 'Bohrung', color: CUT, position: { x: 0, y: 0, z: -1 }, shape: { type: 'cylinder', radiusBottom: 4.2, radiusTop: 4.2, height: 8.5, segments: 0 } }),
    ],
  },
  {
    id: 'box-lid',
    name: 'Box mit Deckel',
    description: '60 × 40 × 30 mm, Steckdeckel mit 0,25 mm Spiel',
    build: () => [
      makeNode({ id: 'box', kind: 'group', operation: 'difference', name: 'Box', color: '#4f8cff', position: { x: -35, y: 0, z: 0 } }),
      makeNode({ id: 'boxOuter', parentId: 'box', kind: 'shape', name: 'Außen', color: '#4f8cff', shape: { type: 'box', width: 60, depth: 40, height: 30, rounding: 2 } }),
      makeNode({ id: 'boxInner', parentId: 'box', kind: 'shape', name: 'Innen', color: CUT, position: { x: 0, y: 0, z: 2 }, shape: { type: 'box', width: 56, depth: 36, height: 30, rounding: 0 } }),
      makeNode({ id: 'lid', kind: 'group', operation: 'union', name: 'Deckel', color: '#46a758', position: { x: 35, y: 0, z: 0 } }),
      makeNode({ id: 'lidTop', parentId: 'lid', kind: 'shape', name: 'Deckelplatte', color: '#46a758', shape: { type: 'box', width: 60, depth: 40, height: 2, rounding: 0.9 } }),
      makeNode({ id: 'lidLip', parentId: 'lid', kind: 'group', operation: 'difference', name: 'Steckrand', color: '#46a758', position: { x: 0, y: 0, z: 2 } }),
      makeNode({ id: 'lipOuter', parentId: 'lidLip', kind: 'shape', name: 'Rand außen', color: '#46a758', shape: { type: 'box', width: 55.5, depth: 35.5, height: 4, rounding: 0 } }),
      makeNode({ id: 'lipInner', parentId: 'lidLip', kind: 'shape', name: 'Rand innen', color: CUT, position: { x: 0, y: 0, z: -1 }, shape: { type: 'box', width: 51.5, depth: 31.5, height: 6, rounding: 0 } }),
    ],
  },
  {
    id: 'cable-clip',
    name: 'Kabelclip',
    description: 'Für Kabel bis 6 mm, zum Ankleben',
    build: () => [
      makeNode({ id: 'clip', kind: 'group', operation: 'union', name: 'Kabelclip', color: '#12a594' }),
      makeNode({ id: 'base', parentId: 'clip', kind: 'shape', name: 'Fuß', color: '#12a594', shape: { type: 'box', width: 20, depth: 10, height: 2, rounding: 0.8 } }),
      makeNode({ id: 'ring', parentId: 'clip', kind: 'group', operation: 'difference', name: 'Ring', color: '#12a594', position: { x: 0, y: 5, z: 6.5 }, rotation: { x: 90, y: 0, z: 0 } }),
      makeNode({ id: 'ringTube', parentId: 'ring', kind: 'shape', name: 'Rohr', color: '#12a594', shape: { type: 'tube', outerRadius: 5, innerRadius: 3.2, height: 10, segments: 0 } }),
      makeNode({ id: 'slot', parentId: 'ring', kind: 'shape', name: 'Einführschlitz', color: CUT, position: { x: 0, y: 4, z: -1 }, rotation: { x: 0, y: 0, z: 0 }, shape: { type: 'box', width: 4.5, depth: 4, height: 12, rounding: 0 } }),
    ],
  },
];
