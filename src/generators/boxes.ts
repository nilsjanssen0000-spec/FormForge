/**
 * Generator für Aufbewahrungsboxen: Fächerbox, stapelbare Box, Box mit Schiebedeckel, Box mit Steckdeckel
 * und Schublade mit Gehäuse. Alles wird aus Grundformen aufgebaut und bleibt im Editor bearbeitbar.
 */
import { makeNode, type SceneNode } from '../../shared/scene.ts';

export type BoxKind = 'compartments' | 'stackable' | 'sliding' | 'lid' | 'drawer';

export const BOX_KINDS: [BoxKind, string, string][] = [
  ['compartments', 'Fächerbox', 'Offene Box mit Trennwänden (Spalten × Reihen)'],
  ['stackable', 'Stapelbox', 'Mit Fuß, der in die Öffnung der Box darunter passt'],
  ['sliding', 'Box mit Schiebedeckel', 'Deckel gleitet in Nuten, Griffleiste zum Öffnen'],
  ['lid', 'Box mit Steckdeckel', 'Deckel mit umlaufendem Steckrand'],
  ['drawer', 'Schublade mit Gehäuse', 'Gehäuse (liegend gedruckt, ohne Brücken) und Schublade mit Griff'],
];

export interface BoxParams {
  kind: BoxKind;
  /** Außenmaße in mm */
  width: number;
  depth: number;
  height: number;
  wall: number;
  floor: number;
  /** Kantenradius außen */
  rounding: number;
  /** Fächer in X (Spalten) und Y (Reihen) */
  cols: number;
  rows: number;
  /** Spiel je Seite für Deckel, Fuß und Schublade */
  clearance: number;
}

export const DEFAULT_BOX: BoxParams = {
  kind: 'compartments',
  width: 120,
  depth: 80,
  height: 40,
  wall: 2,
  floor: 2,
  rounding: 3,
  cols: 3,
  rows: 2,
  clearance: 0.3,
};

const CUT = '#ff5a5a';
const COLORS = ['#4f8cff', '#46a758', '#ffb224', '#8e4ec6'];
let seq = 0;
const uid = (base: string) => `${base}${++seq}${Math.floor(Math.random() * 1e4).toString(36)}`;
const clamp = (v: number, lo: number, hi: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);

/** Prüft die Eingaben und bringt sie in druckbare Bereiche. */
export function normalizeBox(p: BoxParams): BoxParams {
  const width = clamp(p.width, 20, 400);
  const depth = clamp(p.depth, 20, 400);
  const height = clamp(p.height, 10, 300);
  // Schiebedeckel braucht Wände, in die eine Nut passt
  const wall = clamp(p.wall, p.kind === 'sliding' ? 2.4 : 1.2, 10);
  const floor = clamp(p.floor, 0.8, 10);
  return {
    kind: (['compartments', 'stackable', 'sliding', 'lid', 'drawer'] as const).includes(p.kind) ? p.kind : 'compartments',
    width,
    depth,
    height,
    wall,
    floor,
    rounding: clamp(p.rounding, 0, Math.min(width, depth) / 4),
    cols: Math.round(clamp(p.cols, 1, 12)),
    rows: Math.round(clamp(p.rows, 1, 12)),
    clearance: clamp(p.clearance, 0, 1.5),
  };
}

/** Rechteckige Wanne: Außenquader minus Innenraum (Innenraum oben offen, ragt 1 mm über). */
function tub(parentId: string | null, name: string, color: string, w: number, d: number, h: number, wall: number, floor: number, r: number, z0 = 0): SceneNode[] {
  const id = uid('tub');
  const rIn = Math.max(0, r - wall);
  return [
    makeNode({ id, parentId, kind: 'group', operation: 'difference', name, color, position: { x: 0, y: 0, z: z0 } }),
    makeNode({ parentId: id, kind: 'shape', name: 'Außen', color, shape: { type: 'box', width: w, depth: d, height: h, rounding: r } }),
    makeNode({
      parentId: id,
      kind: 'shape',
      name: 'Innenraum',
      color: CUT,
      position: { x: 0, y: 0, z: floor },
      shape: { type: 'box', width: w - 2 * wall, depth: d - 2 * wall, height: h - floor + rIn + 1, rounding: rIn },
    }),
  ];
}

/** Trennwände im Innenraum (iw × id), Unterkante z0, Höhe h. */
function dividers(parentId: string, color: string, iw: number, id: number, cols: number, rows: number, thickness: number, z0: number, h: number, y0 = 0): SceneNode[] {
  const out: SceneNode[] = [];
  if (h <= 1) return out;
  for (let k = 1; k < cols; k++) {
    out.push(
      makeNode({
        parentId,
        kind: 'shape',
        name: `Trennwand X${k}`,
        color,
        position: { x: -iw / 2 + (iw * k) / cols, y: y0, z: z0 - 0.2 },
        shape: { type: 'box', width: thickness, depth: id + 0.4, height: h + 0.2, rounding: 0 },
      }),
    );
  }
  for (let k = 1; k < rows; k++) {
    out.push(
      makeNode({
        parentId,
        kind: 'shape',
        name: `Trennwand Y${k}`,
        color,
        position: { x: 0, y: y0 - id / 2 + (id * k) / rows, z: z0 - 0.2 },
        shape: { type: 'box', width: iw + 0.4, depth: thickness, height: h + 0.2, rounding: 0 },
      }),
    );
  }
  return out;
}

export function generateBox(input: BoxParams): { title: string; nodes: SceneNode[] } {
  const p = normalizeBox(input);
  const { width: W, depth: D, height: H, wall, floor, rounding: r, cols, rows, clearance: c } = p;
  const iw = W - 2 * wall;
  const id = D - 2 * wall;
  const divT = Math.max(1.2, Math.min(wall, 2));
  const size = `${Math.round(W)}×${Math.round(D)}×${Math.round(H)}`;
  const [col1, col2] = COLORS;

  switch (p.kind) {
    case 'compartments': {
      const box = uid('box');
      return {
        title: `Fächerbox ${size}`,
        nodes: [
          makeNode({ id: box, kind: 'group', operation: 'union', name: `Fächerbox ${cols}×${rows}`, color: col1 }),
          ...tub(box, 'Wanne', col1, W, D, H, wall, floor, r),
          ...dividers(box, col1, iw, id, cols, rows, divT, floor, H - floor - 1),
        ],
      };
    }
    case 'stackable': {
      const lip = 4;
      const box = uid('box');
      const footW = iw - 2 * c;
      const footD = id - 2 * c;
      return {
        title: `Stapelbox ${size}`,
        nodes: [
          makeNode({ id: box, kind: 'group', operation: 'union', name: `Stapelbox ${cols}×${rows}`, color: col1 }),
          makeNode({
            parentId: box,
            kind: 'shape',
            name: 'Stapelfuß',
            color: col1,
            shape: { type: 'box', width: footW, depth: footD, height: lip + 0.4, rounding: Math.min(Math.max(0, r - wall), footW / 4, 1.5) },
          }),
          ...tub(box, 'Wanne', col1, W, D, H - lip, wall, floor, r, lip),
          // Oben bleibt eine Fußhöhe frei, damit die nächste Box einrastet
          ...dividers(box, col1, iw, id, cols, rows, divT, lip + floor, H - lip - floor - lip - 0.5),
        ],
      };
    }
    case 'sliding': {
      const t = 2; // Deckelstärke
      const g = wall / 2; // Nuttiefe
      const gh = t + 2 * c; // Nuthöhe
      const zt = H - 1.2; // Oberkante Nut
      const zb = zt - gh;
      const box = uid('box');
      const shell = uid('shell');
      const backY = D / 2 - wall + g; // Ende der Nut (hinten geschlossen)
      const frontY = -D / 2 - 1;
      const slotY1 = -D / 2 + wall + 0.5;
      const lid = uid('lid');
      const lidW = iw + 2 * g - 2 * c;
      const lidD = backY - c - -D / 2;
      return {
        title: `Box mit Schiebedeckel ${size}`,
        nodes: [
          makeNode({ id: box, kind: 'group', operation: 'union', name: 'Box', color: col1 }),
          makeNode({ id: shell, parentId: box, kind: 'group', operation: 'difference', name: 'Wanne mit Nut', color: col1 }),
          makeNode({ parentId: shell, kind: 'shape', name: 'Außen', color: col1, shape: { type: 'box', width: W, depth: D, height: H, rounding: r } }),
          makeNode({
            parentId: shell,
            kind: 'shape',
            name: 'Innenraum',
            color: CUT,
            position: { x: 0, y: 0, z: floor },
            shape: { type: 'box', width: iw, depth: id, height: H - floor + 1, rounding: 0 },
          }),
          makeNode({
            parentId: shell,
            kind: 'shape',
            name: 'Deckelnut',
            color: CUT,
            position: { x: 0, y: (backY + frontY) / 2, z: zb },
            shape: { type: 'box', width: iw + 2 * g, depth: backY - frontY, height: gh, rounding: 0 },
          }),
          makeNode({
            parentId: shell,
            kind: 'shape',
            name: 'Einschub vorne',
            color: CUT,
            position: { x: 0, y: (frontY + slotY1) / 2, z: zb },
            shape: { type: 'box', width: iw + 2 * g, depth: slotY1 - frontY, height: H - zb + 1, rounding: 0 },
          }),
          ...dividers(box, col1, iw, id, cols, rows, divT, floor, zb - floor - 0.6),
          makeNode({ id: lid, kind: 'group', operation: 'union', name: 'Schiebedeckel', color: col2 }),
          makeNode({ parentId: lid, kind: 'shape', name: 'Deckelplatte', color: col2, shape: { type: 'box', width: lidW, depth: lidD, height: t, rounding: 0 } }),
          makeNode({
            parentId: lid,
            kind: 'shape',
            name: 'Griffleiste',
            color: col2,
            position: { x: 0, y: -lidD / 2 + 4, z: t - 0.2 },
            shape: { type: 'box', width: Math.min(40, lidW * 0.5), depth: 2.4, height: 1.8, rounding: 0 },
          }),
        ],
      };
    }
    case 'lid': {
      const t = 2;
      const lipH = 4;
      const lipWall = 1.6;
      const box = uid('box');
      const lid = uid('lid');
      const lip = uid('lip');
      const lipW = iw - 2 * c;
      const lipD = id - 2 * c;
      return {
        title: `Box mit Steckdeckel ${size}`,
        nodes: [
          makeNode({ id: box, kind: 'group', operation: 'union', name: 'Box', color: col1 }),
          ...tub(box, 'Wanne', col1, W, D, H, wall, floor, r),
          ...dividers(box, col1, iw, id, cols, rows, divT, floor, H - floor - lipH - 0.6),
          makeNode({ id: lid, kind: 'group', operation: 'union', name: 'Deckel', color: col2 }),
          makeNode({ parentId: lid, kind: 'shape', name: 'Deckelplatte', color: col2, shape: { type: 'box', width: W, depth: D, height: t, rounding: Math.min(r, 0.9) } }),
          makeNode({ id: lip, parentId: lid, kind: 'group', operation: 'difference', name: 'Steckrand', color: col2, position: { x: 0, y: 0, z: t - 0.2 } }),
          makeNode({ parentId: lip, kind: 'shape', name: 'Rand außen', color: col2, shape: { type: 'box', width: lipW, depth: lipD, height: lipH + 0.2, rounding: 0 } }),
          makeNode({
            parentId: lip,
            kind: 'shape',
            name: 'Rand innen',
            color: CUT,
            position: { x: 0, y: 0, z: -1 },
            shape: { type: 'box', width: lipW - 2 * lipWall, depth: lipD - 2 * lipWall, height: lipH + 2.2, rounding: 0 },
          }),
        ],
      };
    }
    case 'drawer': {
      const housing = uid('housing');
      // Gehäuse: vorne offen; liegt beim Druck auf dem Rücken (Öffnung oben) → keine Brücke
      const cavD = D - wall + 1;
      const dW = iw - 2 * c;
      const dD = D - wall - c;
      const dH = H - 2 * wall - 2 * c;
      const drawer = uid('drawer');
      const front = 2;
      return {
        title: `Schublade ${size}`,
        nodes: [
          makeNode({ id: housing, kind: 'group', operation: 'difference', name: 'Gehäuse', color: col1, rotation: { x: -90, y: 0, z: 0 } }),
          makeNode({ parentId: housing, kind: 'shape', name: 'Außen', color: col1, shape: { type: 'box', width: W, depth: D, height: H, rounding: Math.min(r, wall) } }),
          makeNode({
            parentId: housing,
            kind: 'shape',
            name: 'Schubfach',
            color: CUT,
            position: { x: 0, y: -D / 2 - 1 + cavD / 2, z: wall },
            shape: { type: 'box', width: iw, depth: cavD, height: H - 2 * wall, rounding: 0 },
          }),
          makeNode({ id: drawer, kind: 'group', operation: 'union', name: 'Schublade', color: col2 }),
          ...tub(drawer, 'Lade', col2, dW, dD, dH, Math.max(1.2, wall - 0.4), floor, Math.min(1, r)),
          ...dividers(drawer, col2, dW - 2 * Math.max(1.2, wall - 0.4), dD - 2 * Math.max(1.2, wall - 0.4), cols, rows, divT, floor, dH - floor - 1),
          makeNode({
            parentId: drawer,
            kind: 'shape',
            name: 'Front',
            color: col2,
            position: { x: 0, y: -dD / 2 - front / 2 + 0.2, z: 0 },
            shape: { type: 'box', width: W - 1, depth: front + 0.4, height: dH + wall, rounding: 0 },
          }),
          makeNode({
            parentId: drawer,
            kind: 'shape',
            name: 'Griff',
            color: col2,
            position: { x: 0, y: -dD / 2 - front - 3 + 0.4, z: (dH + wall) / 2 - 4 },
            shape: { type: 'box', width: Math.min(40, W * 0.4), depth: 6, height: 8, rounding: 1.5 },
          }),
        ],
      };
    }
  }
}
