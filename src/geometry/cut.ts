/**
 * Hilfen für „Modell teilen“: Lage der Passstifte auf der Schnittfläche.
 */
import type { CrossSection, Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d';

export type Axis = 'x' | 'y' | 'z';
export type Point3 = [number, number, number];

function inside(polys: SimplePolygon[], x: number, y: number): boolean {
  let hit = false;
  for (const poly of polys) {
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
  }
  return hit;
}

/** Querschnitt des Modells an der Ebene (2D in Ebenenkoordinaten) und Rückweg in Weltkoordinaten. */
export function sectionOf(model: Manifold, axis: Axis, pos: number): { section: CrossSection; toWorld: (u: number, v: number) => Point3 } {
  if (axis === 'z') return { section: model.slice(pos), toWorld: (u, v) => [u, v, pos] };
  if (axis === 'x') {
    // Drehung um Y um −90°: neue z = x, neue x = −z
    const turned = model.rotate([0, -90, 0]);
    const section = turned.slice(pos);
    turned.delete();
    return { section, toWorld: (u, v) => [pos, v, -u] };
  }
  // Drehung um X um +90°: neue z = y, neue y = −z
  const turned = model.rotate([90, 0, 0]);
  const section = turned.slice(pos);
  turned.delete();
  return { section, toWorld: (u, v) => [u, pos, -v] };
}

/**
 * Stellen für Passstifte: mindestens `margin` mm Material rund um jedes Loch. Die größte Fläche bekommt zwei
 * möglichst weit auseinanderliegende Stifte (gegen Verdrehen), weitere Flächen je einen.
 */
export function findPinSpots(_wasm: ManifoldToplevel, model: Manifold, axis: Axis, pos: number, holeRadius: number, margin = 2, maxPins = 4): Point3[] {
  const { section, toWorld } = sectionOf(model, axis, pos);
  const inner = section.offset(-(holeRadius + margin), 'Round');
  const islands = inner.decompose().sort((a, b) => b.area() - a.area());
  const spots: [number, number][] = [];
  try {
    for (const [index, island] of islands.entries()) {
      if (spots.length >= maxPins) break;
      const polys = island.toPolygons();
      const b = island.bounds();
      const candidates: [number, number][] = [];
      const steps = 24;
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps; j++) {
          const x = b.min[0] + ((b.max[0] - b.min[0]) * i) / steps;
          const y = b.min[1] + ((b.max[1] - b.min[1]) * j) / steps;
          if (inside(polys, x, y)) candidates.push([x, y]);
        }
      }
      if (candidates.length === 0) continue;
      if (index === 0 && maxPins - spots.length >= 2) {
        let best: [[number, number], [number, number]] | null = null;
        let bestD = 2 * holeRadius + 4; // Stifte nicht zu dicht nebeneinander
        for (let i = 0; i < candidates.length; i++) {
          for (let j = i + 1; j < candidates.length; j++) {
            const d = Math.hypot(candidates[i][0] - candidates[j][0], candidates[i][1] - candidates[j][1]);
            if (d > bestD) {
              bestD = d;
              best = [candidates[i], candidates[j]];
            }
          }
        }
        if (best) {
          // etwas zur Mitte hin, damit die Stifte nicht am Rand der Fläche sitzen
          const [p, q] = best;
          const mx = (p[0] + q[0]) / 2;
          const my = (p[1] + q[1]) / 2;
          const pull = (a: [number, number]): [number, number] => {
            const c: [number, number] = [a[0] + (mx - a[0]) * 0.15, a[1] + (my - a[1]) * 0.15];
            return inside(polys, c[0], c[1]) ? c : a;
          };
          spots.push(pull(p), pull(q));
          continue;
        }
      }
      const cx = (b.min[0] + b.max[0]) / 2;
      const cy = (b.min[1] + b.max[1]) / 2;
      candidates.sort((a, c) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(c[0] - cx, c[1] - cy));
      spots.push(candidates[0]);
    }
  } finally {
    islands.forEach((i) => i.delete());
    inner.delete();
    section.delete();
  }
  return spots.map(([u, v]) => toWorld(u, v));
}
