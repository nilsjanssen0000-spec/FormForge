/**
 * Generator für metrische Schrauben, Muttern, Gewindestangen und Gewindelöcher (ISO-Regelgewinde).
 * Erzeugt normale, weiter bearbeitbare Szenenknoten mit der Grundform „thread“.
 */
import { makeNode, type SceneNode } from '../../shared/scene.ts';

export interface IsoSize {
  name: string;
  d: number;
  pitch: number;
  /** Schlüsselweite Sechskant */
  s: number;
  /** Kopfhöhe Sechskantschraube */
  k: number;
  /** Mutterhöhe */
  m: number;
  /** Zylinderkopf-Durchmesser (ISO 4762) */
  dk: number;
  /** Innensechskant-Schlüsselweite */
  key: number;
}

export const ISO_SIZES: IsoSize[] = [
  { name: 'M3', d: 3, pitch: 0.5, s: 5.5, k: 2, m: 2.4, dk: 5.5, key: 2.5 },
  { name: 'M4', d: 4, pitch: 0.7, s: 7, k: 2.8, m: 3.2, dk: 7, key: 3 },
  { name: 'M5', d: 5, pitch: 0.8, s: 8, k: 3.5, m: 4.7, dk: 8.5, key: 4 },
  { name: 'M6', d: 6, pitch: 1, s: 10, k: 4, m: 5.2, dk: 10, key: 5 },
  { name: 'M8', d: 8, pitch: 1.25, s: 13, k: 5.3, m: 6.8, dk: 13, key: 6 },
  { name: 'M10', d: 10, pitch: 1.5, s: 16, k: 6.4, m: 8.4, dk: 16, key: 8 },
  { name: 'M12', d: 12, pitch: 1.75, s: 18, k: 7.5, m: 10.8, dk: 18, key: 10 },
  { name: 'M16', d: 16, pitch: 2, s: 24, k: 10, m: 14.8, dk: 24, key: 14 },
  { name: 'M20', d: 20, pitch: 2.5, s: 30, k: 12.5, m: 18, dk: 30, key: 17 },
];

export type ThreadPart = 'hexBolt' | 'socketBolt' | 'boltAndNut' | 'nut' | 'rod' | 'tap';

export const THREAD_PARTS: [ThreadPart, string][] = [
  ['hexBolt', 'Sechskantschraube'],
  ['socketBolt', 'Zylinderschraube (Innensechskant)'],
  ['boltAndNut', 'Schraube + passende Mutter'],
  ['nut', 'Sechskantmutter'],
  ['rod', 'Gewindestange'],
  ['tap', 'Gewindeloch (Schneidkörper zum Abziehen)'],
];

export interface ThreadParams {
  size: string;
  part: ThreadPart;
  /** Gewindelänge (Schraube, Stange, Gewindeloch) in mm */
  length: number;
  /** Gesamtspiel je Seite zwischen Außen- und Innengewinde: ⅓ am Bolzen, ⅔ an der Mutter */
  clearance: number;
}

export const DEFAULT_THREAD: ThreadParams = { size: 'M8', part: 'hexBolt', length: 20, clearance: 0.3 };

const CUT = '#ff5a5a';
const STEEL = '#9aa4b2';
const hexRadius = (s: number) => s / Math.sqrt(3); // Eckenradius aus Schlüsselweite

let seq = 0;
const uid = (base: string) => `${base}${++seq}${Math.floor(Math.random() * 1e4).toString(36)}`;

export function generateThread(input: ThreadParams): { title: string; nodes: SceneNode[] } {
  const iso = ISO_SIZES.find((x) => x.name === input.size) ?? ISO_SIZES[4];
  const length = Math.min(300, Math.max(iso.pitch * 3, input.length));
  const clearance = Math.min(1, Math.max(0, input.clearance));
  const tolBolt = +(clearance / 3).toFixed(3);
  const tolNut = +((clearance * 2) / 3).toFixed(3);
  const thread = (tol: number, internal: boolean, len: number) =>
    ({ type: 'thread', diameter: iso.d, pitch: iso.pitch, length: len, tolerance: tol, internal, chamfer: true }) as const;

  const bolt = (socket: boolean): SceneNode[] => {
    const id = uid('bolt');
    const headH = socket ? iso.d : iso.k;
    const nodes: SceneNode[] = [makeNode({ id, kind: 'group', operation: 'union', name: `${socket ? 'Zylinderschraube' : 'Schraube'} ${iso.name}×${length}`, color: STEEL })];
    if (socket) {
      const head = uid('head');
      nodes.push(
        makeNode({ id: head, parentId: id, kind: 'group', operation: 'difference', name: 'Kopf', color: STEEL }),
        makeNode({ parentId: head, kind: 'shape', name: 'Zylinderkopf', color: STEEL, shape: { type: 'cylinder', radiusBottom: iso.dk / 2, radiusTop: iso.dk / 2, height: headH, segments: 0 } }),
        // Innensechskant von unten (Kopf liegt beim Druck auf dem Bett, Schlüssel greift unten)
        makeNode({
          parentId: head,
          kind: 'shape',
          name: 'Innensechskant',
          color: CUT,
          position: { x: 0, y: 0, z: -1 },
          shape: { type: 'cylinder', radiusBottom: hexRadius(iso.key + 0.2), radiusTop: hexRadius(iso.key + 0.2), height: 1 + headH * 0.6, segments: 6 },
        }),
      );
    } else {
      nodes.push(makeNode({ parentId: id, kind: 'shape', name: 'Sechskantkopf', color: STEEL, shape: { type: 'cylinder', radiusBottom: hexRadius(iso.s), radiusTop: hexRadius(iso.s), height: headH, segments: 6 } }));
    }
    nodes.push(makeNode({ parentId: id, kind: 'shape', name: `Gewinde ${iso.name}`, color: '#7f8a99', position: { x: 0, y: 0, z: headH - 0.2 }, shape: thread(tolBolt, false, length + 0.2) }));
    return nodes;
  };

  const nut = (): SceneNode[] => {
    const id = uid('nut');
    return [
      makeNode({ id, kind: 'group', operation: 'difference', name: `Mutter ${iso.name}`, color: STEEL }),
      makeNode({ parentId: id, kind: 'shape', name: 'Sechskant', color: STEEL, shape: { type: 'cylinder', radiusBottom: hexRadius(iso.s), radiusTop: hexRadius(iso.s), height: iso.m, segments: 6 } }),
      makeNode({ parentId: id, kind: 'shape', name: `Innengewinde ${iso.name}`, color: CUT, shape: thread(tolNut, true, iso.m) }),
    ];
  };

  switch (input.part) {
    case 'hexBolt':
      return { title: `Schraube ${iso.name}×${length}`, nodes: bolt(false) };
    case 'socketBolt':
      return { title: `Zylinderschraube ${iso.name}×${length}`, nodes: bolt(true) };
    case 'boltAndNut':
      return { title: `Schraube ${iso.name}×${length} mit Mutter`, nodes: [...bolt(false), ...nut()] };
    case 'nut':
      return { title: `Mutter ${iso.name}`, nodes: nut() };
    case 'rod':
      return {
        title: `Gewindestange ${iso.name}×${length}`,
        nodes: [makeNode({ kind: 'shape', name: `Gewindestange ${iso.name}×${length}`, color: STEEL, shape: thread(tolBolt, false, length) })],
      };
    case 'tap':
      return {
        title: `Gewindeloch ${iso.name}`,
        nodes: [makeNode({ kind: 'shape', name: `Gewindeloch ${iso.name} (abziehen)`, color: CUT, shape: thread(tolNut, true, length) })],
      };
  }
}
