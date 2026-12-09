/**
 * Reine Funktionen auf der Knotenliste (gut testbar, ohne DOM/WebGL).
 * Alle Funktionen geben neue Arrays zurück und verändern die Eingabe nicht.
 */
import { Matrix4 } from 'three';
import { descendantIds, makeNode, newId, type Operation, type SceneNode } from '../../shared/scene.ts';
import { decompose, localMatrix, worldMatrix } from './../geometry/transform.ts';
import type { Bounds } from '../geometry/build.ts';
import type { Axis, Point3 } from '../geometry/cut.ts';

export function cloneNodes(nodes: readonly SceneNode[]): SceneNode[] {
  return nodes.map((n) => structuredClone(n));
}

/** Entfernt Knoten samt Nachfahren. */
export function removeNodes(nodes: readonly SceneNode[], ids: readonly string[]): SceneNode[] {
  const drop = new Set<string>();
  for (const id of ids) {
    drop.add(id);
    for (const d of descendantIds(nodes, id)) drop.add(d);
  }
  return nodes.filter((n) => !drop.has(n.id));
}

/** Nur die obersten Knoten einer Auswahl (Nachfahren ausgewählter Knoten fallen weg). */
export function topLevelSelection(nodes: readonly SceneNode[], ids: readonly string[]): string[] {
  const set = new Set(ids);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return ids.filter((id) => {
    let p = byId.get(id)?.parentId;
    while (p) {
      if (set.has(p)) return false;
      p = byId.get(p)?.parentId ?? null;
    }
    return byId.has(id);
  });
}

/** Index hinter dem letzten Nachfahren eines Knotens. */
function subtreeEnd(nodes: readonly SceneNode[], id: string): number {
  const desc = descendantIds(nodes, id);
  let end = nodes.findIndex((n) => n.id === id);
  nodes.forEach((n, i) => {
    if (desc.has(n.id)) end = Math.max(end, i);
  });
  return end + 1;
}

export function duplicateNodes(nodes: readonly SceneNode[], ids: readonly string[], offset = 10): { nodes: SceneNode[]; newIds: string[] } {
  let result = cloneNodes(nodes);
  const newIds: string[] = [];
  for (const id of topLevelSelection(nodes, ids)) {
    const subtree = [id, ...descendantIds(result, id)];
    const idMap = new Map(subtree.map((old) => [old, newId()]));
    const copies = result
      .filter((n) => idMap.has(n.id))
      .map((n) => {
        const c = structuredClone(n);
        c.id = idMap.get(n.id)!;
        if (n.id === id) {
          c.name = `${n.name} (Kopie)`;
          c.position = { ...c.position, x: c.position.x + offset };
        } else {
          c.parentId = idMap.get(n.parentId!) ?? c.parentId;
        }
        return c;
      });
    const at = subtreeEnd(result, id);
    result = [...result.slice(0, at), ...copies, ...result.slice(at)];
    newIds.push(idMap.get(id)!);
  }
  return { nodes: result, newIds };
}

/**
 * Hängt einen Knoten unter einen neuen Elternknoten (null = oberste Ebene), ohne
 * dass er sich in der Welt bewegt. beforeId: vor diesem Geschwister einfügen.
 */
export function reparent(nodes: readonly SceneNode[], id: string, newParentId: string | null, beforeId: string | null = null): SceneNode[] {
  const node = nodes.find((n) => n.id === id);
  if (!node) return [...nodes];
  if (newParentId === id || (newParentId && descendantIds(nodes, id).has(newParentId))) return [...nodes];
  if (newParentId && nodes.find((n) => n.id === newParentId)?.kind !== 'group') return [...nodes];

  const world = worldMatrix(nodes, id);
  const parentWorld = newParentId ? worldMatrix(nodes, newParentId) : new Matrix4();
  const local = parentWorld.clone().invert().multiply(world);
  const moved: SceneNode = { ...structuredClone(node), parentId: newParentId, ...decompose(local) };

  const subtree = new Set([id, ...descendantIds(nodes, id)]);
  const block = nodes.filter((n) => subtree.has(n.id)).map((n) => (n.id === id ? moved : structuredClone(n)));
  const rest = nodes.filter((n) => !subtree.has(n.id)).map((n) => structuredClone(n));
  let at = rest.length;
  if (beforeId && !subtree.has(beforeId)) {
    const idx = rest.findIndex((n) => n.id === beforeId);
    if (idx >= 0) at = idx;
  }
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/**
 * Fasst Knoten zu einer Gruppe zusammen. Reihenfolge = Auswahlreihenfolge
 * (bei „Abziehen“ ist das zuerst gewählte Objekt der Grundkörper).
 */
export function groupNodes(nodes: readonly SceneNode[], ids: readonly string[], operation: Operation): { nodes: SceneNode[]; groupId: string | null } {
  const top = topLevelSelection(nodes, ids);
  if (top.length === 0) return { nodes: [...nodes], groupId: null };
  const first = nodes.find((n) => n.id === top[0])!;
  const parentId = first.parentId;
  const names: Record<Operation, string> = { union: 'Vereinigung', difference: 'Differenz', intersection: 'Schnittmenge' };
  const group = makeNode({ kind: 'group', parentId, operation, name: names[operation], color: first.color });

  const firstIndex = nodes.findIndex((n) => n.id === top[0]);
  let result = [...nodes.slice(0, firstIndex), group, ...nodes.slice(firstIndex)].map((n) => structuredClone(n));
  for (const id of top) result = reparent(result, id, group.id);
  return { nodes: result, groupId: group.id };
}

/** Löst eine Gruppe auf; Kinder behalten ihre Lage in der Welt. */
export function ungroup(nodes: readonly SceneNode[], groupId: string): { nodes: SceneNode[]; childIds: string[] } {
  const group = nodes.find((n) => n.id === groupId);
  if (!group || group.kind !== 'group') return { nodes: [...nodes], childIds: [] };
  const groupLocal = localMatrix(group);
  const childIds: string[] = [];
  const result = nodes
    .filter((n) => n.id !== groupId)
    .map((n) => {
      if (n.parentId !== groupId) return structuredClone(n);
      childIds.push(n.id);
      const local = groupLocal.clone().multiply(localMatrix(n));
      return { ...structuredClone(n), parentId: group.parentId, ...decompose(local) };
    });
  return { nodes: result, childIds };
}

/** Verschiebt einen Knoten unter seinen Geschwistern nach oben (-1) oder unten (+1). */
export function moveSibling(nodes: readonly SceneNode[], id: string, dir: -1 | 1): SceneNode[] {
  const node = nodes.find((n) => n.id === id);
  if (!node) return [...nodes];
  const siblings = nodes.filter((n) => n.parentId === node.parentId);
  const idx = siblings.findIndex((n) => n.id === id);
  const target = siblings[idx + dir];
  if (!target) return [...nodes];
  if (dir === -1) return reparent(nodes, id, node.parentId, target.id);
  const after = siblings[idx + 2];
  return reparent(nodes, id, node.parentId, after ? after.id : null);
}

/** Verschiebt Wurzelknoten um einen Vektor (z. B. aufs Druckbett absetzen). */
export function translateRoots(nodes: readonly SceneNode[], ids: readonly string[], dx: number, dy: number, dz: number): SceneNode[] {
  const set = new Set(ids);
  return nodes.map((n) => {
    const c = structuredClone(n);
    if (set.has(n.id)) {
      if (n.parentId === null) {
        c.position = { x: n.position.x + dx, y: n.position.y + dy, z: n.position.z + dz };
      } else {
        // Verschiebung in Weltkoordinaten → in das Elternsystem umrechnen.
        const parentWorld = worldMatrix(nodes, n.parentId);
        const world = worldMatrix(nodes, n.id);
        world.premultiply(new Matrix4().makeTranslation(dx, dy, dz));
        Object.assign(c, decompose(parentWorld.invert().multiply(world)));
      }
    }
    return c;
  });
}

/** Skaliert alle Wurzelknoten gleichmäßig um einen Punkt (Gesamtgröße ändern). */
export function scaleRoots(nodes: readonly SceneNode[], factor: { x: number; y: number; z: number }, center: { x: number; y: number; z: number }): SceneNode[] {
  const m = new Matrix4()
    .makeTranslation(center.x, center.y, center.z)
    .multiply(new Matrix4().makeScale(factor.x, factor.y, factor.z))
    .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
  return nodes.map((n) => {
    const c = structuredClone(n);
    if (n.parentId === null) Object.assign(c, decompose(m.clone().multiply(localMatrix(n))));
    return c;
  });
}

/** Spiegelt einen Knoten an seiner eigenen Achse. */
export function mirrorNode(nodes: readonly SceneNode[], id: string, axis: 'x' | 'y' | 'z'): SceneNode[] {
  return nodes.map((n) => {
    const c = structuredClone(n);
    if (n.id === id) c.scale = { ...c.scale, [axis]: -c.scale[axis] };
    return c;
  });
}

/**
 * Kopiert ganze Teilbäume mit neuen IDs (Reihenfolge bleibt erhalten, wichtig für „Abziehen“).
 * Die Wurzeln der Kopien hängen unter newParentId; Weltlage bleibt gleich, wenn der neue Elternknoten
 * keine eigene Transformation hat.
 */
export function cloneSubtrees(nodes: readonly SceneNode[], rootIds: readonly string[], newParentId: string | null): SceneNode[] {
  const include = new Set<string>();
  for (const id of rootIds) {
    include.add(id);
    for (const d of descendantIds(nodes, id)) include.add(d);
  }
  const idMap = new Map([...include].map((id) => [id, newId()]));
  const roots = new Set(rootIds);
  return nodes
    .filter((n) => include.has(n.id))
    .map((n) => {
      const c = structuredClone(n);
      c.id = idMap.get(n.id)!;
      c.parentId = roots.has(n.id) ? newParentId : (idMap.get(n.parentId!) ?? newParentId);
      return c;
    });
}

export interface CutParams {
  axis: Axis;
  /** Lage der Schnittebene (Weltkoordinate entlang der Achse, mm) */
  position: number;
  /** Teile mit der Schnittfläche nach unten legen */
  layFlat: boolean;
  pins: boolean;
  pinDiameter: number;
  pinLength: number;
  /** Spiel je Seite im Stiftloch (mm) */
  clearance: number;
}

/**
 * Baut für „Modell teilen“ zwei Teile als nicht-destruktive Gruppen:
 *   Teil = Differenz[ Schnittmenge[ Kopie des Modells, Halbraum-Quader ], Stiftlöcher ]
 * plus je ein Passstift pro Stelle in `spots`. Die Originalknoten bleiben unverändert.
 */
export function buildCutParts(
  nodes: readonly SceneNode[],
  rootIds: readonly string[],
  b: Bounds,
  spots: readonly Point3[],
  p: CutParams,
): { created: SceneNode[]; partIds: string[]; pinIds: string[] } {
  const ax = { x: 0, y: 1, z: 2 }[p.axis];
  const holeR = p.pinDiameter / 2 + p.clearance;
  const m = 5;
  const size = [b.max[0] - b.min[0] + 2 * m, b.max[1] - b.min[1] + 2 * m, b.max[2] - b.min[2] + 2 * m];
  const center = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
  const cutter = (side: 'lo' | 'hi', parentId: string): SceneNode => {
    const from = side === 'lo' ? b.min[ax] - m : p.position;
    const to = side === 'lo' ? p.position : b.max[ax] + m;
    const dims = { width: size[0], depth: size[1], height: size[2] };
    const pos = { x: center[0], y: center[1], z: b.min[2] - m };
    if (p.axis === 'x') {
      dims.width = to - from;
      pos.x = (from + to) / 2;
    } else if (p.axis === 'y') {
      dims.depth = to - from;
      pos.y = (from + to) / 2;
    } else {
      dims.height = to - from;
      pos.z = from;
    }
    return makeNode({ parentId, kind: 'shape', name: 'Schnitt-Halbraum', color: '#ff5a5a', position: pos, shape: { type: 'box', ...dims, rounding: 0 } });
  };
  // Stiftloch: Zylinder (Grundfläche bei z=0) mittig über die Schnittebene legen
  const hl = p.pinLength / 2 + 0.5;
  const hole = (spot: Point3, parentId: string, k: number): SceneNode => {
    const position = { x: spot[0], y: spot[1], z: spot[2] };
    const rotation = { x: 0, y: 0, z: 0 };
    if (p.axis === 'x') {
      position.x -= hl;
      rotation.y = 90;
    } else if (p.axis === 'y') {
      position.y -= hl;
      rotation.x = -90;
    } else position.z -= hl;
    return makeNode({ parentId, kind: 'shape', name: `Stiftloch ${k + 1}`, color: '#ff5a5a', position, rotation, shape: { type: 'cylinder', radiusBottom: holeR, radiusTop: holeR, height: 2 * hl, segments: 0 } });
  };
  // Drehung, damit die Schnittfläche unten liegt
  const flat: Record<'lo' | 'hi', { x: number; y: number; z: number }> =
    p.axis === 'z'
      ? { lo: { x: 0, y: 0, z: 0 }, hi: { x: 180, y: 0, z: 0 } }
      : p.axis === 'x'
        ? { lo: { x: 0, y: 90, z: 0 }, hi: { x: 0, y: -90, z: 0 } }
        : { lo: { x: -90, y: 0, z: 0 }, hi: { x: 90, y: 0, z: 0 } };

  const created: SceneNode[] = [];
  const partIds: string[] = [];
  (['lo', 'hi'] as const).forEach((side, i) => {
    const partId = newId('part');
    const isectId = spots.length ? newId('isect') : partId;
    const bodyId = newId('body');
    created.push(
      makeNode({ id: partId, kind: 'group', operation: spots.length ? 'difference' : 'intersection', name: `Teil ${i + 1}`, color: i ? '#46a758' : '#4f8cff', rotation: p.layFlat ? flat[side] : undefined }),
    );
    if (spots.length) created.push(makeNode({ id: isectId, parentId: partId, kind: 'group', operation: 'intersection', name: 'Schnitt', color: '#4f8cff' }));
    created.push(makeNode({ id: bodyId, parentId: isectId, kind: 'group', operation: 'union', name: 'Original', color: '#4f8cff' }));
    created.push(...cloneSubtrees(nodes, rootIds, bodyId));
    created.push(cutter(side, isectId));
    spots.forEach((spot, k) => created.push(hole(spot, partId, k)));
    partIds.push(partId);
  });
  const pinIds = spots.map((_, k) => {
    const pin = makeNode({ kind: 'shape', name: `Passstift ${k + 1}`, color: '#ffb224', shape: { type: 'cylinder', radiusBottom: p.pinDiameter / 2, radiusTop: p.pinDiameter / 2, height: p.pinLength, segments: 0 } });
    created.push(pin);
    return pin.id;
  });
  return { created, partIds, pinIds };
}
