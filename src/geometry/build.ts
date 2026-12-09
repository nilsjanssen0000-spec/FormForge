/**
 * Wandelt die Szene mit Manifold (robuste Boolesche Operationen) in ein
 * wasserdichtes Dreiecksnetz um. Läuft im Browser und in Node (Tests).
 */
import type { Manifold, ManifoldToplevel, Vec2 as MVec2 } from 'manifold-3d';
import { Matrix4 } from 'three';
import { childrenOf, type SceneNode, type Shape } from '../../shared/scene.ts';
import { threadManifold } from './thread.ts';
import { localMatrix, parentWorldMatrix, toMat4 } from './transform.ts';

export type Quality = 'draft' | 'normal' | 'fine';

export interface BuildOptions {
  quality: Quality;
  /** meshId → Dreiecksliste (x,y,z je Ecke, 9 Werte je Dreieck). */
  meshes: ReadonlyMap<string, Float32Array>;
}

export interface MeshData {
  /** Eckpunkte x,y,z. */
  positions: Float32Array;
  /** Dreiecke als Indizes in positions (je 3). */
  indices: Uint32Array;
  /** Je Dreieck: Index in nodeIds (Ursprungsform), -1 = unbekannt. */
  triNode: Int32Array;
  nodeIds: string[];
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface BuildStats {
  volume: number; // mm³
  surfaceArea: number; // mm²
  triangles: number;
  parts: number;
  bounds: Bounds | null;
}

export interface BuildResult {
  mesh: MeshData | null;
  stats: BuildStats;
  /** Fehler je Knoten (z. B. ungültiges Polygon). */
  errors: Map<string, string>;
}

const QUALITY: Record<Quality, { edge: number; min: number; max: number }> = {
  draft: { edge: 1.6, min: 16, max: 64 },
  normal: { edge: 0.6, min: 24, max: 160 },
  fine: { edge: 0.25, min: 48, max: 360 },
};

export function autoSegments(radius: number, quality: Quality): number {
  const q = QUALITY[quality];
  const n = Math.ceil((2 * Math.PI * Math.max(radius, 0.01)) / q.edge);
  return Math.max(q.min, Math.min(q.max, Math.ceil(n / 4) * 4));
}

/** Verschweißt eine Dreiecksliste zu indizierten Eckpunkten. */
export function weldTriangles(tris: Float32Array, tolerance = 1e-4): { positions: Float32Array; indices: Uint32Array } {
  const map = new Map<string, number>();
  const pos: number[] = [];
  const indices = new Uint32Array(tris.length / 3);
  const inv = 1 / tolerance;
  for (let i = 0; i < tris.length / 3; i++) {
    const x = tris[i * 3];
    const y = tris[i * 3 + 1];
    const z = tris[i * 3 + 2];
    const key = `${Math.round(x * inv)},${Math.round(y * inv)},${Math.round(z * inv)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = pos.length / 3;
      map.set(key, idx);
      pos.push(x, y, z);
    }
    indices[i] = idx;
  }
  return { positions: new Float32Array(pos), indices };
}

export class SceneBuilder {
  private readonly wasm: ManifoldToplevel;
  private pool: { delete(): void }[] = [];
  private idMap = new Map<number, string>();
  private errors = new Map<string, string>();
  private welded = new Map<Float32Array, { positions: Float32Array; indices: Uint32Array }>();

  constructor(wasm: ManifoldToplevel) {
    this.wasm = wasm;
  }

  private track<T extends { delete(): void }>(obj: T): T {
    this.pool.push(obj);
    return obj;
  }

  private release(): void {
    for (const obj of this.pool) {
      try {
        obj.delete();
      } catch {
        /* bereits freigegeben */
      }
    }
    this.pool = [];
  }

  /** Baut alle sichtbaren Wurzelknoten und vereinigt sie (= druckbares Modell). */
  build(nodes: readonly SceneNode[], options: BuildOptions): BuildResult {
    this.reset();
    try {
      const roots = childrenOf(nodes, null)
        .filter((n) => n.visible)
        .map((n) => this.evalNode(nodes, n, options))
        .filter((m): m is Manifold => m !== null);
      const combined = this.unionAll(roots);
      return { mesh: combined ? this.toMeshData(combined) : null, stats: this.stats(combined), errors: this.errors };
    } finally {
      this.release();
    }
  }

  /** Jeder sichtbare Wurzelknoten einzeln (für den Export einzelner Teile). */
  buildRoots(nodes: readonly SceneNode[], options: BuildOptions): { id: string; name: string; mesh: MeshData }[] {
    this.reset();
    try {
      const out: { id: string; name: string; mesh: MeshData }[] = [];
      for (const root of childrenOf(nodes, null)) {
        if (!root.visible) continue;
        const m = this.evalNode(nodes, root, options);
        if (m && !m.isEmpty()) out.push({ id: root.id, name: root.name, mesh: this.toMeshData(m) });
      }
      return out;
    } finally {
      this.release();
    }
  }

  /** Ruft fn mit dem vereinigten sichtbaren Modell auf (z. B. für Querschnitte); gibt danach alles frei. */
  withModel<T>(nodes: readonly SceneNode[], options: BuildOptions, fn: (model: Manifold, wasm: ManifoldToplevel) => T): T | null {
    this.reset();
    try {
      const roots = childrenOf(nodes, null)
        .filter((n) => n.visible)
        .map((n) => this.evalNode(nodes, n, options))
        .filter((m): m is Manifold => m !== null);
      const combined = this.unionAll(roots);
      return combined && !combined.isEmpty() ? fn(combined, this.wasm) : null;
    } finally {
      this.release();
    }
  }

  /**
   * Einzelner Knoten in Weltkoordinaten – auch unsichtbare und abgezogene Teile
   * (für die Auswahl-Hervorhebung).
   */
  buildSingle(nodes: readonly SceneNode[], id: string, options: BuildOptions): MeshData | null {
    this.reset();
    try {
      const node = nodes.find((n) => n.id === id);
      if (!node) return null;
      const m = this.evalNode(nodes, node, options, true);
      if (!m) return null;
      const world = this.track(m.transform(toMat4(parentWorldMatrix(nodes, node))));
      return world.isEmpty() ? null : this.toMeshData(world);
    } finally {
      this.release();
    }
  }

  private reset(): void {
    this.release();
    this.idMap = new Map();
    this.errors = new Map();
  }

  private unionAll(list: Manifold[]): Manifold | null {
    if (list.length === 0) return null;
    if (list.length === 1) return list[0];
    return this.track(this.wasm.Manifold.union(list));
  }

  /** Knoten im Koordinatensystem seines Elternknotens. */
  private evalNode(nodes: readonly SceneNode[], node: SceneNode, options: BuildOptions, includeHidden = false, depth = 0): Manifold | null {
    if (depth > 64) {
      this.errors.set(node.id, 'Zu tief verschachtelt.');
      return null;
    }
    let local: Manifold | null;
    if (node.kind === 'group') {
      const kids = childrenOf(nodes, node.id)
        .filter((c) => c.visible || includeHidden)
        .map((c) => this.evalNode(nodes, c, options, includeHidden, depth + 1))
        .filter((m): m is Manifold => m !== null);
      if (kids.length === 0) return null;
      const { Manifold } = this.wasm;
      if (node.operation === 'difference') {
        const [first, ...rest] = kids;
        local = rest.length ? this.track(first.subtract(this.unionAll(rest)!)) : first;
      } else if (node.operation === 'intersection') {
        local = kids.length > 1 ? this.track(Manifold.intersection(kids)) : kids[0];
      } else {
        local = this.unionAll(kids);
      }
    } else {
      if (!node.shape) return null;
      try {
        const prim = this.primitive(node.shape, options);
        if (!prim || prim.isEmpty()) {
          this.errors.set(node.id, 'Form ergibt keine Geometrie (Maße oder Punkte prüfen).');
          return null;
        }
        const status = prim.status();
        if (status !== 'NoError') {
          this.errors.set(node.id, `Geometriefehler: ${status}`);
          return null;
        }
        local = this.track(prim.asOriginal());
        this.idMap.set(local.originalID(), node.id);
      } catch (err) {
        this.errors.set(node.id, err instanceof Error ? err.message : 'Form konnte nicht erzeugt werden.');
        return null;
      }
    }
    if (!local) return null;
    return this.track(local.transform(toMat4(localMatrix(node))));
  }

  private primitive(shape: Shape, options: BuildOptions): Manifold | null {
    const { Manifold, CrossSection } = this.wasm;
    const q = options.quality;
    switch (shape.type) {
      case 'box': {
        const { width: w, depth: d, height: h, rounding: r } = shape;
        if (r <= 0.001) return this.track(this.track(Manifold.cube([w, d, h], false)).translate([-w / 2, -d / 2, 0]));
        const sphere = this.track(Manifold.sphere(r, Math.max(16, autoSegments(r, q))));
        const corners: Manifold[] = [];
        for (const sx of [-1, 1])
          for (const sy of [-1, 1])
            for (const z of [r, h - r])
              corners.push(this.track(sphere.translate([sx * (w / 2 - r), sy * (d / 2 - r), z])));
        return this.track(Manifold.hull(corners));
      }
      case 'cylinder': {
        const r = Math.max(shape.radiusBottom, shape.radiusTop);
        const segs = shape.segments >= 3 ? shape.segments : autoSegments(r, q);
        return this.track(Manifold.cylinder(shape.height, shape.radiusBottom, shape.radiusTop, segs, false));
      }
      case 'sphere':
        return this.track(Manifold.sphere(shape.radius, autoSegments(shape.radius, q)));
      case 'torus': {
        const circle = this.track(CrossSection.circle(shape.minorRadius, autoSegments(shape.minorRadius, q)));
        const moved = this.track(circle.translate([shape.majorRadius, 0]));
        return this.track(Manifold.revolve(moved, autoSegments(shape.majorRadius + shape.minorRadius, q), 360));
      }
      case 'tube': {
        const segs = shape.segments >= 3 ? shape.segments : autoSegments(shape.outerRadius, q);
        if (shape.innerRadius <= 0.001) return this.track(Manifold.cylinder(shape.height, shape.outerRadius, shape.outerRadius, segs, false));
        const ring: MVec2[] = [
          [shape.innerRadius, 0],
          [shape.outerRadius, 0],
          [shape.outerRadius, shape.height],
          [shape.innerRadius, shape.height],
        ];
        return this.track(Manifold.revolve(this.track(new CrossSection([ring], 'NonZero')), segs, 360));
      }
      case 'polygon': {
        if (shape.points.length < 3) throw new Error('Polygon braucht mindestens 3 Punkte.');
        const cs = this.track(new CrossSection([shape.points.map((p): MVec2 => [p.x, p.y])], 'NonZero'));
        if (cs.isEmpty()) throw new Error('Polygon hat keine Fläche.');
        const divisions = shape.twist !== 0 ? Math.min(256, Math.ceil(Math.abs(shape.twist) / 5)) : 0;
        return this.track(Manifold.extrude(cs, shape.height, divisions, shape.twist, [shape.scaleTop, shape.scaleTop], false));
      }
      case 'revolve': {
        if (shape.profile.length < 3) throw new Error('Profil braucht mindestens 3 Punkte.');
        const cs = this.track(new CrossSection([shape.profile.map((p): MVec2 => [p.x, p.y])], 'NonZero'));
        if (cs.isEmpty()) throw new Error('Profil hat keine Fläche (x = Radius muss > 0 sein).');
        const maxR = Math.max(...shape.profile.map((p) => p.x));
        return this.track(Manifold.revolve(cs, autoSegments(maxR, q), shape.angle));
      }
      case 'thread':
        return threadManifold(this.wasm, shape, q, (m) => this.track(m));
      case 'mesh': {
        const tris = options.meshes.get(shape.meshId);
        if (!tris) throw new Error('Importiertes Netz fehlt.');
        let welded = this.welded.get(tris);
        if (!welded) {
          welded = weldTriangles(tris);
          this.welded.set(tris, welded);
        }
        const mesh = new this.wasm.Mesh({ numProp: 3, vertProperties: welded.positions, triVerts: welded.indices });
        mesh.merge();
        try {
          return this.track(new Manifold(mesh));
        } catch {
          throw new Error('Das importierte Netz ist nicht geschlossen (nicht wasserdicht) und kann nicht kombiniert werden.');
        }
      }
    }
  }

  private toMeshData(m: Manifold): MeshData {
    const mesh = m.getMesh();
    const numProp = mesh.numProp;
    const vertCount = mesh.vertProperties.length / numProp;
    const positions = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i++) {
      positions[i * 3] = mesh.vertProperties[i * numProp];
      positions[i * 3 + 1] = mesh.vertProperties[i * numProp + 1];
      positions[i * 3 + 2] = mesh.vertProperties[i * numProp + 2];
    }
    const triCount = mesh.triVerts.length / 3;
    const triNode = new Int32Array(triCount).fill(-1);
    const nodeIds: string[] = [];
    const nodeIndex = new Map<string, number>();
    const runIndex = mesh.runIndex;
    const runOriginalID = mesh.runOriginalID;
    for (let r = 0; r < runOriginalID.length; r++) {
      const nodeId = this.idMap.get(runOriginalID[r]);
      if (nodeId === undefined) continue;
      let idx = nodeIndex.get(nodeId);
      if (idx === undefined) {
        idx = nodeIds.length;
        nodeIds.push(nodeId);
        nodeIndex.set(nodeId, idx);
      }
      const end = r + 1 < runIndex.length ? runIndex[r + 1] : mesh.triVerts.length;
      triNode.fill(idx, runIndex[r] / 3, end / 3);
    }
    return { positions, indices: new Uint32Array(mesh.triVerts), triNode, nodeIds };
  }

  private stats(m: Manifold | null): BuildStats {
    if (!m || m.isEmpty()) return { volume: 0, surfaceArea: 0, triangles: 0, parts: 0, bounds: null };
    const parts = m.decompose();
    parts.forEach((p) => this.track(p));
    const box = m.boundingBox();
    return {
      volume: m.volume(),
      surfaceArea: m.surfaceArea(),
      triangles: m.numTri(),
      parts: parts.length,
      bounds: { min: [box.min[0], box.min[1], box.min[2]], max: [box.max[0], box.max[1], box.max[2]] },
    };
  }
}

/** Achsparallele Hülle einer Punktliste nach Transformation (für schnelle Platzierung). */
export function boundsOf(positions: Float32Array, matrix?: Matrix4): Bounds | null {
  if (positions.length < 3) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const e = matrix?.elements;
  for (let i = 0; i < positions.length; i += 3) {
    let x = positions[i];
    let y = positions[i + 1];
    let z = positions[i + 2];
    if (e) {
      const nx = e[0] * x + e[4] * y + e[8] * z + e[12];
      const ny = e[1] * x + e[5] * y + e[9] * z + e[13];
      const nz = e[2] * x + e[6] * y + e[10] * z + e[14];
      x = nx;
      y = ny;
      z = nz;
    }
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return { min, max };
}
