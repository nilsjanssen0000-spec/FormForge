import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { GeneratedSceneSchema, makeNode, validateNodes, type SceneNode } from '../shared/scene.ts';
import { worldMatrix } from '../src/geometry/transform.ts';
import { duplicateNodes, groupNodes, moveSibling, removeNodes, reparent, scaleRoots, translateRoots, ungroup } from '../src/editor/operations.ts';

const shape = (id: string, extra: Partial<SceneNode> = {}) =>
  makeNode({ id, kind: 'shape', shape: { type: 'box', width: 10, depth: 10, height: 10, rounding: 0 }, ...extra });

const worldPos = (nodes: SceneNode[], id: string) => new Vector3().setFromMatrixPosition(worldMatrix(nodes, id));

describe('validateNodes', () => {
  it('repariert doppelte IDs, fehlende Eltern, Zyklen und ungültige Werte', () => {
    const nodes: SceneNode[] = [
      shape('a'),
      shape('a'),
      shape('b', { parentId: 'gibt-es-nicht' }),
      makeNode({ id: 'g1', kind: 'group', parentId: 'g2' }),
      makeNode({ id: 'g2', kind: 'group', parentId: 'g1' }),
      makeNode({ id: 'neg', kind: 'shape', color: 'blau', scale: { x: 0, y: 1, z: 1 }, shape: { type: 'sphere', radius: -5 } }),
    ];
    const { nodes: out, warnings } = validateNodes(nodes);
    expect(new Set(out.map((n) => n.id)).size).toBe(out.length);
    expect(out.find((n) => n.id === 'b')!.parentId).toBeNull();
    expect(out.some((n) => n.parentId === null && (n.id === 'g1' || n.id === 'g2'))).toBe(true);
    const neg = out.find((n) => n.id === 'neg')!;
    expect(neg.shape).toEqual({ type: 'sphere', radius: 0.01 });
    expect(neg.color).toBe('#4f8cff');
    expect(neg.scale.x).toBe(1);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('entfernt Netze mit unbekannter meshId (KI darf keine erfinden)', () => {
    const n = makeNode({ id: 'm', kind: 'shape', shape: { type: 'mesh', meshId: 'erfunden' } });
    expect(validateNodes([n]).nodes).toHaveLength(0);
    expect(validateNodes([n], new Set(['erfunden'])).nodes).toHaveLength(1);
  });

  it('begrenzt den Kantenradius auf die halbe kleinste Seite', () => {
    const n = makeNode({ id: 'r', kind: 'shape', shape: { type: 'box', width: 10, depth: 4, height: 10, rounding: 9 } });
    const s = validateNodes([n]).nodes[0].shape;
    expect(s?.type === 'box' && s.rounding).toBeLessThan(2);
  });

  it('das KI-Antwortschema akzeptiert eine gültige Szene', () => {
    const parsed = GeneratedSceneSchema.safeParse({ title: 't', summary: 's', notes: '', nodes: [shape('x')] });
    expect(parsed.success).toBe(true);
  });
});

describe('Editor-Operationen', () => {
  it('Gruppieren als Differenz: zuerst gewähltes Objekt ist der Grundkörper; Weltlage bleibt', () => {
    const nodes = [shape('cutter', { position: { x: 5, y: 0, z: 0 } }), shape('base', { position: { x: -3, y: 2, z: 1 } })];
    const { nodes: out, groupId } = groupNodes(nodes, ['base', 'cutter'], 'difference');
    const kids = out.filter((n) => n.parentId === groupId).map((n) => n.id);
    expect(kids).toEqual(['base', 'cutter']);
    expect(worldPos(out, 'base').toArray()).toEqual([-3, 2, 1]);
  });

  it('Umhängen in eine verschobene/gedrehte Gruppe erhält die Weltposition', () => {
    const nodes = [
      makeNode({ id: 'g', kind: 'group', position: { x: 10, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 90 }, scale: { x: 2, y: 2, z: 2 } }),
      shape('a', { position: { x: 3, y: 4, z: 0 } }),
    ];
    const out = reparent(nodes, 'a', 'g');
    expect(out.find((n) => n.id === 'a')!.parentId).toBe('g');
    const p = worldPos(out, 'a');
    expect(p.x).toBeCloseTo(3);
    expect(p.y).toBeCloseTo(4);
    expect(p.z).toBeCloseTo(0);
  });

  it('Umhängen verhindert Zyklen', () => {
    const nodes = [makeNode({ id: 'g', kind: 'group' }), makeNode({ id: 'h', kind: 'group', parentId: 'g' })];
    expect(reparent(nodes, 'g', 'h').find((n) => n.id === 'g')!.parentId).toBeNull();
  });

  it('Gruppe auflösen erhält die Lage der Kinder', () => {
    const nodes = [makeNode({ id: 'g', kind: 'group', position: { x: 10, y: 0, z: 0 } }), shape('a', { parentId: 'g', position: { x: 1, y: 2, z: 3 } })];
    const { nodes: out, childIds } = ungroup(nodes, 'g');
    expect(childIds).toEqual(['a']);
    expect(out).toHaveLength(1);
    expect(out[0].parentId).toBeNull();
    expect(out[0].position).toEqual({ x: 11, y: 2, z: 3 });
  });

  it('Duplizieren kopiert Unterbäume mit neuen IDs', () => {
    const nodes = [makeNode({ id: 'g', kind: 'group' }), shape('a', { parentId: 'g' }), shape('b')];
    const { nodes: out, newIds } = duplicateNodes(nodes, ['g']);
    expect(out).toHaveLength(5);
    expect(newIds).toHaveLength(1);
    const copyKids = out.filter((n) => n.parentId === newIds[0]);
    expect(copyKids).toHaveLength(1);
    expect(copyKids[0].id).not.toBe('a');
    expect(new Set(out.map((n) => n.id)).size).toBe(5);
  });

  it('Löschen entfernt Nachfahren', () => {
    const nodes = [makeNode({ id: 'g', kind: 'group' }), shape('a', { parentId: 'g' }), shape('b')];
    expect(removeNodes(nodes, ['g']).map((n) => n.id)).toEqual(['b']);
  });

  it('Reihenfolge unter Geschwistern ändern', () => {
    const nodes = [shape('a'), shape('b'), shape('c')];
    expect(moveSibling(nodes, 'c', -1).map((n) => n.id)).toEqual(['a', 'c', 'b']);
    expect(moveSibling(nodes, 'a', 1).map((n) => n.id)).toEqual(['b', 'a', 'c']);
  });

  it('Verschieben verschachtelter Knoten in Weltkoordinaten', () => {
    const nodes = [makeNode({ id: 'g', kind: 'group', rotation: { x: 0, y: 0, z: 90 } }), shape('a', { parentId: 'g' })];
    const out = translateRoots(nodes, ['a'], 0, 0, 5);
    expect(worldPos(out, 'a').z).toBeCloseTo(5);
    expect(worldPos(out, 'a').x).toBeCloseTo(0);
  });

  it('Gesamtgröße skalieren um einen Punkt', () => {
    const nodes = [shape('a', { position: { x: 10, y: 0, z: 0 } })];
    const out = scaleRoots(nodes, { x: 2, y: 2, z: 2 }, { x: 0, y: 0, z: 0 });
    expect(out[0].position.x).toBeCloseTo(20);
    expect(out[0].scale.x).toBeCloseTo(2);
  });
});
