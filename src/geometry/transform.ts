import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { SceneNode, Vec3 } from '../../shared/scene.ts';

/**
 * Rotationskonvention: erst X, dann Y, dann Z um feste Achsen (wie OpenSCAD rotate([x,y,z])).
 * Das entspricht der Three.js-Euler-Reihenfolge 'ZYX'.
 */
export const EULER_ORDER = 'ZYX' as const;

export function localMatrix(node: Pick<SceneNode, 'position' | 'rotation' | 'scale'>): Matrix4 {
  const q = new Quaternion().setFromEuler(
    new Euler(
      MathUtils.degToRad(node.rotation.x),
      MathUtils.degToRad(node.rotation.y),
      MathUtils.degToRad(node.rotation.z),
      EULER_ORDER,
    ),
  );
  return new Matrix4().compose(
    new Vector3(node.position.x, node.position.y, node.position.z),
    q,
    new Vector3(node.scale.x, node.scale.y, node.scale.z),
  );
}

/** Weltmatrix eines Knotens (Produkt aller Elternmatrizen). */
export function worldMatrix(nodes: readonly SceneNode[], id: string): Matrix4 {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chain: SceneNode[] = [];
  let cur = byId.get(id);
  const guard = new Set<string>();
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  const m = new Matrix4();
  for (const n of chain) m.multiply(localMatrix(n));
  return m;
}

export function parentWorldMatrix(nodes: readonly SceneNode[], node: SceneNode): Matrix4 {
  return node.parentId ? worldMatrix(nodes, node.parentId) : new Matrix4();
}

const round = (v: number, digits = 4) => {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

/** Zerlegt eine Matrix in Position / Rotation (Grad, Konvention s. o.) / Skalierung. */
export function decompose(m: Matrix4): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const p = new Vector3();
  const q = new Quaternion();
  const s = new Vector3();
  m.decompose(p, q, s);
  const e = new Euler().setFromQuaternion(q, EULER_ORDER);
  return {
    position: { x: round(p.x), y: round(p.y), z: round(p.z) },
    rotation: {
      x: round(MathUtils.radToDeg(e.x), 3),
      y: round(MathUtils.radToDeg(e.y), 3),
      z: round(MathUtils.radToDeg(e.z), 3),
    },
    scale: { x: round(s.x, 5), y: round(s.y, 5), z: round(s.z, 5) },
  };
}

/** Three.js-Matrix (spaltenweise) → Manifold-Mat4. */
export function toMat4(m: Matrix4): [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
] {
  const e = m.elements;
  return [e[0], e[1], e[2], e[3], e[4], e[5], e[6], e[7], e[8], e[9], e[10], e[11], e[12], e[13], e[14], e[15]];
}
