/**
 * Slicer-Kern: zerlegt ein geschlossenes Dreiecksnetz in Schichten und erzeugt je Schicht Werkzeugbahnen
 * (Wände, Boden/Deckel, Füllung, Skirt/Brim, Stützen, Glätten; optional Vasenmodus).
 * Polygonoperationen laufen über Manifold/Clipper2.
 * Koordinaten bleiben im Szenenraum (mm, Bettmitte = 0/0); die G-Code-Ausgabe verschiebt sie aufs Bett.
 */
import type { CrossSection, ManifoldToplevel, SimplePolygon } from 'manifold-3d';
import type { SlicerSettings } from './settings.ts';

export type PathType = 'wall-outer' | 'wall-inner' | 'skin' | 'infill' | 'skirt' | 'support' | 'ironing';

export interface ToolPath {
  type: PathType;
  /** x0,y0,x1,y1,… */
  points: number[];
  /** Geschlossene Schleife (der letzte Punkt verbindet zurück zum ersten). */
  closed: boolean;
  /** Materialfaktor (1 = normal; Glätten ≈ 0,1). */
  flow?: number;
}

export interface SliceLayer {
  /** Oberkante der Schicht (Düsenhöhe) in mm. */
  z: number;
  height: number;
  paths: ToolPath[];
  /** Vasenmodus: Z steigt entlang der einzigen Bahn von der vorigen Schicht bis z. */
  spiral?: boolean;
}

export interface SliceResult {
  layers: SliceLayer[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number; height: number };
  warnings: string[];
}

export interface SliceInput {
  positions: Float32Array;
  indices: Uint32Array;
  /** Bauraum (mm), Bettmitte = Szenenursprung. */
  bed: { x: number; y: number; z: number };
}

export class SliceError extends Error {}

type Pt = [number, number];

/** Linienabstand und Materialfaktor beim Glätten (wie Cura). */
export const IRONING_SPACING = 0.1;
export const IRONING_FLOW = 0.1;

/** Hält alle WASM-Objekte einer Schicht und gibt sie gesammelt frei. */
class Pool {
  private items: { delete(): void }[] = [];
  t<T extends { delete(): void }>(x: T): T {
    this.items.push(x);
    return x;
  }
  free(): void {
    for (const x of this.items) x.delete();
    this.items = [];
  }
}

const signedArea = (p: SimplePolygon): number => {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return a / 2;
};

/**
 * Parallele Linien im Winkel `angle` (Grad) mit Abstand `spacing`, beschnitten auf das Gebiet `polys`
 * (Außenkonturen und Löcher, Gerade-Ungerade-Regel). Phase 0 = Linien durch den Ursprung,
 * damit Gitter über alle Schichten deckungsgleich liegen.
 */
export function clipLines(polys: SimplePolygon[], angle: number, spacing: number, phase = 0, minLength = 0.2): Pt[][] {
  if (polys.length === 0 || !(spacing > 0)) return [];
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  // In ein Koordinatensystem drehen, in dem die Linien waagerecht verlaufen.
  const edges: number[] = [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of polys) {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = poly[i];
      const [x1, y1] = poly[(i + 1) % n];
      const ay = -s * x0 + c * y0;
      const by = -s * x1 + c * y1;
      edges.push(c * x0 + s * y0, ay, c * x1 + s * y1, by);
      if (ay < minY) minY = ay;
      if (ay > maxY) maxY = ay;
    }
  }
  const segs: Pt[][] = [];
  const kStart = Math.ceil((minY - phase) / spacing);
  const kEnd = Math.floor((maxY - phase) / spacing);
  const xs: number[] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const y = phase + k * spacing;
    xs.length = 0;
    for (let e = 0; e < edges.length; e += 4) {
      const ay = edges[e + 1];
      const by = edges[e + 3];
      if (ay <= y !== by <= y) {
        const ax = edges[e];
        xs.push(ax + ((y - ay) * (edges[e + 2] - ax)) / (by - ay));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] < minLength) continue;
      // zurückdrehen
      segs.push([
        [c * xs[i] - s * y, s * xs[i] + c * y],
        [c * xs[i + 1] - s * y, s * xs[i + 1] + c * y],
      ]);
    }
  }
  return segs;
}

const dist2 = (a: Pt, b: Pt) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/** Reihenfolge der Linien: jeweils das nächstgelegene Ende (kurze Leerfahrten). */
export function orderSegments(segs: Pt[][], start: Pt): { ordered: Pt[][]; end: Pt } {
  if (segs.length > 3000) {
    // Sehr viele Linien: Zickzack in Erzeugungsreihenfolge ist schnell und kaum schlechter.
    const ordered = segs.map((s, i) => (i % 2 ? [s[1], s[0]] : s));
    return { ordered, end: ordered.length ? ordered[ordered.length - 1][1] : start };
  }
  const used = new Uint8Array(segs.length);
  const ordered: Pt[][] = [];
  let pos = start;
  for (let n = 0; n < segs.length; n++) {
    let best = -1;
    let bestD = Infinity;
    let flip = false;
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const d0 = dist2(pos, segs[i][0]);
      const d1 = dist2(pos, segs[i][1]);
      if (d0 < bestD) {
        bestD = d0;
        best = i;
        flip = false;
      }
      if (d1 < bestD) {
        bestD = d1;
        best = i;
        flip = true;
      }
    }
    used[best] = 1;
    const seg = flip ? [segs[best][1], segs[best][0]] : segs[best];
    ordered.push(seg);
    pos = seg[1];
  }
  return { ordered, end: pos };
}

/** Schleife so drehen, dass sie am gewünschten Punkt beginnt. */
function rotateLoop(poly: SimplePolygon, startIndex: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < poly.length; k++) {
    const p = poly[(startIndex + k) % poly.length];
    out.push(p[0], p[1]);
  }
  return out;
}

function nearestIndex(poly: SimplePolygon, p: Pt): number {
  let best = 0;
  let bestD = Infinity;
  poly.forEach((q, i) => {
    const d = dist2(q, p);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/** Naht hinten: Punkt mit größtem Y (bei Gleichstand nahe der Modellmitte). */
function backIndex(poly: SimplePolygon, centerX: number): number {
  let best = 0;
  for (let i = 1; i < poly.length; i++) {
    const [x, y] = poly[i];
    const [bx, by] = poly[best];
    if (y > by + 1e-3 || (Math.abs(y - by) <= 1e-3 && Math.abs(x - centerX) < Math.abs(bx - centerX))) best = i;
  }
  return best;
}

interface InfillSpec {
  angles: number[];
  spacing: number;
}

function sparsePattern(settings: SlicerSettings, layerIndex: number): InfillSpec | null {
  const d = settings.infillDensity / 100;
  if (d <= 0) return null;
  const w = settings.lineWidth;
  switch (settings.infillPattern) {
    case 'lines':
      return { angles: [layerIndex % 2 ? 135 : 45], spacing: w / d };
    case 'triangles':
      return { angles: [0, 60, 120], spacing: (3 * w) / d };
    case 'grid':
    default:
      return { angles: [45, 135], spacing: (2 * w) / d };
  }
}

/**
 * Zerlegt das Netz in Schichten. Wirft SliceError mit verständlicher Meldung,
 * wenn das Modell nicht druckbar platziert ist.
 */
export function sliceMesh(
  wasm: ManifoldToplevel,
  input: SliceInput,
  settings: SlicerSettings,
  onProgress?: (fraction: number) => void,
): SliceResult {
  const { Manifold, Mesh, CrossSection: CS } = wasm;
  const w = settings.lineWidth;
  const warnings: string[] = [];
  if (input.indices.length < 12) throw new SliceError('Kein druckbares Modell vorhanden.');

  const mesh = new Mesh({ numProp: 3, vertProperties: input.positions, triVerts: input.indices });
  mesh.merge();
  let solid;
  try {
    solid = new Manifold(mesh);
  } catch {
    throw new SliceError('Das Modell ist nicht geschlossen (nicht wasserdicht) und kann nicht geslict werden.');
  }
  const keep = new Pool();
  try {
    keep.t(solid);
    const box = solid.boundingBox();
    const [minX, minY, minZ] = box.min;
    const [maxX, maxY, maxZ] = box.max;
    const height = maxZ - minZ;
    if (!(height > 0)) throw new SliceError('Das Modell hat keine Höhe.');
    const bed = input.bed;
    const tol = 0.01;
    if (minX < -bed.x / 2 - tol || maxX > bed.x / 2 + tol || minY < -bed.y / 2 - tol || maxY > bed.y / 2 + tol) {
      throw new SliceError(`Das Modell ragt über das Druckbett (${bed.x} × ${bed.y} mm) hinaus. Bitte zentrieren oder verkleinern.`);
    }
    if (height > bed.z + tol) throw new SliceError(`Das Modell ist höher als der Bauraum (${bed.z} mm).`);
    if (Math.abs(minZ) > 0.01) warnings.push(`Modell lag nicht auf dem Bett (${minZ.toFixed(2)} mm) und wurde abgesenkt.`);
    const model = Math.abs(minZ) > 1e-6 ? keep.t(solid.translate([0, 0, -minZ])) : solid;

    // ---------- Schichthöhen ----------
    const tops: number[] = [];
    let z = Math.min(settings.firstLayerHeight, height);
    tops.push(z);
    while (z < height - settings.layerHeight * 0.5) {
      z = Math.min(z + settings.layerHeight, height);
      tops.push(z);
    }
    const n = tops.length;

    // ---------- Umrisse aller Schichten ----------
    const outlines: CrossSection[] = [];
    for (let i = 0; i < n; i++) {
      const bottom = i === 0 ? 0 : tops[i - 1];
      const mid = (bottom + tops[i]) / 2;
      const section = keep.t(model.slice(mid));
      outlines.push(keep.t(section.simplify(0.005)));
      if (i % 20 === 0) onProgress?.((0.3 * i) / n);
    }

    const vase = settings.vaseMode;
    const supports = vase ? new Array<CrossSection | null>(n).fill(null) : computeSupports(outlines, settings, keep);
    onProgress?.(0.35);

    const layers: SliceLayer[] = [];
    const centerX = (minX + maxX) / 2;
    let pos: Pt = [minX, minY];
    let thinLayers = 0;
    let vaseIslands = 0;
    let supportLayers = 0;
    const ov = 0.12 * w; // Überlappung Füllung/Haut mit der innersten Wand
    // Vasenmodus: kein Deckel, keine Füllung, eine Wand; der Boden bleibt massiv.
    const T = vase ? 0 : settings.topLayers;
    const B = vase ? Math.max(1, settings.bottomLayers) : settings.bottomLayers;
    const wallCount = vase ? 1 : settings.walls;

    for (let i = 0; i < n; i++) {
      const pool = new Pool();
      const paths: ToolPath[] = [];
      const outline = outlines[i];
      const layerHeight = tops[i] - (i === 0 ? 0 : tops[i - 1]);

      // ---------- Skirt / Brim (nur erste Schicht) ----------
      if (i === 0 && settings.adhesion !== 'none' && !outline.isEmpty()) {
        const loops: SimplePolygon[] = [];
        const base = supports[0] ? pool.t(outline.add(supports[0])) : outline;
        if (settings.adhesion === 'skirt') {
          const hull = pool.t(base.hull());
          for (let k = 2; k >= 0; k--) loops.push(...pool.t(hull.offset(10 + w / 2 + k * w, 'Round')).toPolygons());
        } else {
          const count = Math.max(1, Math.round(settings.brimWidth / w));
          for (let k = count - 1; k >= 0; k--) {
            loops.push(...pool.t(base.offset(w / 2 + k * w, 'Round')).toPolygons().filter((p) => signedArea(p) > 0));
          }
        }
        for (const loop of loops) {
          if (loop.length < 3) continue;
          const start = nearestIndex(loop, pos);
          paths.push({ type: 'skirt', points: rotateLoop(loop, start), closed: true });
          pos = loop[start];
        }
        const skirtBounds = paths.flatMap((p) => p.points);
        for (let k = 0; k < skirtBounds.length; k += 2) {
          if (Math.abs(skirtBounds[k]) > bed.x / 2 || Math.abs(skirtBounds[k + 1]) > bed.y / 2) {
            warnings.push(`${settings.adhesion === 'skirt' ? 'Skirt' : 'Brim'} reicht über den Bettrand – Modell weiter zur Mitte schieben oder Haftung abschalten.`);
            break;
          }
        }
      }

      // ---------- Vasenmodus: nur die Außenwand der größten Insel ----------
      if (vase && i >= B) {
        const islands = outline.decompose().map((c) => pool.t(c));
        const big = islands.filter((isl) => isl.area() > w * w);
        if (big.length > 1) vaseIslands++;
        const largest = islands.reduce<CrossSection | null>((a, b) => (!a || b.area() > a.area() ? b : a), null);
        const loop = largest
          ? pool.t(largest.offset(-w / 2, 'Round'))
              .toPolygons()
              .filter((p) => p.length >= 3 && signedArea(p) > w * w)
              .sort((a, b) => signedArea(b) - signedArea(a))[0]
          : undefined;
        if (loop) {
          const start = layers.some((l) => l.spiral) ? nearestIndex(loop, pos) : backIndex(loop, centerX);
          paths.push({ type: 'wall-outer', points: rotateLoop(loop, start), closed: true });
          pos = loop[start];
        }
        layers.push({ z: tops[i], height: layerHeight, paths, spiral: true });
        pool.free();
        if (i % 5 === 0) onProgress?.(0.35 + (0.65 * i) / n);
        continue;
      }

      // ---------- Boden/Deckel-Bereiche ----------
      // Gebiet, das oben und unten von genügend Schichten bedeckt ist → dünne Füllung; Rest → massiv.
      let covered: CrossSection | null = null;
      const above = T > 0 ? (i + T >= n ? null : pool.t(CS.intersection(outlines.slice(i + 1, i + 1 + T)))) : undefined;
      const below = B > 0 ? (i - B < 0 ? null : pool.t(CS.intersection(outlines.slice(i - B, i)))) : undefined;
      if (above !== null && below !== null) {
        if (above && below) covered = pool.t(above.intersect(below));
        else covered = above ?? below ?? outline;
      }

      // ---------- Inseln ----------
      const islands = outline.decompose().map((c) => pool.t(c));
      const islandBoxes = islands.map((isl) => isl.bounds());
      const remaining = islands.map((_, k) => k);
      while (remaining.length) {
        // nächstgelegene Insel zuerst
        let pick = 0;
        let bestD = Infinity;
        remaining.forEach((k, idx) => {
          const b = islandBoxes[k];
          const cx = Math.min(Math.max(pos[0], b.min[0]), b.max[0]);
          const cy = Math.min(Math.max(pos[1], b.min[1]), b.max[1]);
          const d = dist2(pos, [cx, cy]);
          if (d < bestD) {
            bestD = d;
            pick = idx;
          }
        });
        const island = islands[remaining.splice(pick, 1)[0]];

        // Wände: von innen nach außen
        const rings: SimplePolygon[][] = [];
        for (let k = 0; k < wallCount; k++) {
          const ring = pool.t(island.offset(-(w / 2 + k * w), 'Round'));
          if (ring.isEmpty()) break;
          rings.push(ring.toPolygons().filter((p) => p.length >= 3 && Math.abs(signedArea(p)) > w * w * 0.25));
        }
        if (rings.length === 0 || rings[0].length === 0) {
          if (island.area() > w * w) thinLayers++;
          continue;
        }
        // Prüfen, ob schmale Bereiche ohne Wand bleiben
        const reached = pool.t(pool.t(island.offset(-w / 2, 'Round')).offset(w / 2, 'Round'));
        if (island.area() - reached.area() > Math.max(1, island.area() * 0.05)) thinLayers++;

        for (let k = rings.length - 1; k >= 0; k--) {
          for (const loop of rings[k]) {
            const start = k === 0 ? backIndex(loop, centerX) : nearestIndex(loop, pos);
            paths.push({ type: k === 0 ? 'wall-outer' : 'wall-inner', points: rotateLoop(loop, start), closed: true });
            pos = loop[start];
          }
        }

        // Innenbereich (bis zur innersten Wand, leicht überlappend)
        const innerEdge = -(rings.length * w);
        const core = pool.t(island.offset(innerEdge, 'Round'));
        if (core.isEmpty()) continue;
        const coreOv = pool.t(island.offset(innerEdge + ov, 'Round'));
        const sparse = covered ? pool.t(core.intersect(covered)) : null;
        const solidArea = sparse ? pool.t(core.subtract(sparse)) : core;

        // Haut (massiv), Richtung je Schicht abwechselnd
        if (!solidArea.isEmpty()) {
          const region = pool.t(pool.t(solidArea.offset(ov, 'Round')).intersect(coreOv));
          const segs = clipLines(region.toPolygons(), i % 2 ? 135 : 45, w, w / 2, w * 0.5);
          const { ordered, end } = orderSegments(segs, pos);
          for (const seg of ordered) paths.push({ type: 'skin', points: [seg[0][0], seg[0][1], seg[1][0], seg[1][1]], closed: false });
          pos = end;
        }

        // Dünne Füllung
        const pattern = sparse && !sparse.isEmpty() ? sparsePattern(settings, i) : null;
        if (sparse && pattern) {
          const region = pool.t(pool.t(sparse.offset(ov, 'Round')).intersect(coreOv));
          const polys = region.toPolygons();
          const segs = pattern.angles.flatMap((a) => clipLines(polys, a, pattern.spacing, 0, w));
          const { ordered, end } = orderSegments(segs, pos);
          for (const seg of ordered) paths.push({ type: 'infill', points: [seg[0][0], seg[0][1], seg[1][0], seg[1][1]], closed: false });
          pos = end;
        }

        // Glätten: nur oberste Flächen (von der nächsten Schicht nicht bedeckt)
        if (settings.ironing && !vase) {
          const top = i + 1 < n ? pool.t(core.subtract(outlines[i + 1])) : core;
          // schmale Ränder weglassen, Düse bleibt eine halbe Linie vom Rand weg
          const region = pool.t(pool.t(top.offset(-w, 'Round')).offset(w / 2, 'Round'));
          if (!region.isEmpty() && region.area() > 4 * w * w) {
            const segs = clipLines(region.toPolygons(), i % 2 ? 45 : 135, IRONING_SPACING, 0, w * 0.5);
            const { ordered, end } = orderSegments(segs, pos);
            for (const seg of ordered) {
              paths.push({ type: 'ironing', points: [seg[0][0], seg[0][1], seg[1][0], seg[1][1]], closed: false, flow: IRONING_FLOW });
            }
            pos = end;
          }
        }
      }

      // ---------- Stützen ----------
      const support = supports[i];
      if (support && !support.isEmpty()) {
        const spacing = w / (settings.supportDensity / 100);
        // gleiche Richtung in allen Schichten: stabile, leicht lösbare Wände
        const segs = clipLines(support.toPolygons(), 0, spacing, 0, w);
        if (segs.length) supportLayers++;
        const { ordered, end } = orderSegments(segs, pos);
        for (const seg of ordered) paths.push({ type: 'support', points: [seg[0][0], seg[0][1], seg[1][0], seg[1][1]], closed: false });
        pos = end;
      }

      layers.push({ z: tops[i], height: layerHeight, paths });
      pool.free();
      if (i % 5 === 0) onProgress?.(0.35 + (0.65 * i) / n);
    }

    if (vaseIslands > 0) {
      warnings.push(`Vasenmodus: In ${vaseIslands} Schicht(en) gibt es mehrere getrennte Bereiche – nur der größte wird gedruckt.`);
    }
    if (settings.supportMode === 'none' && !vase && hasSteepOverhangs(outlines, settings)) {
      warnings.push('Das Modell hat Überhänge, die Stützen brauchen könnten. Unter „Stützen“ einschalten oder das Modell drehen.');
    }
    if (settings.supportMode !== 'none' && !vase && supportLayers === 0) {
      warnings.push('Keine Überhänge gefunden – es wurden keine Stützen erzeugt.');
    }

    if (thinLayers > 0) {
      warnings.push(`In ${thinLayers} Schicht(en) sind Bereiche schmaler als eine Linienbreite (${w} mm). Sie werden nicht oder nur teilweise gedruckt.`);
    }
    onProgress?.(1);
    return { layers, bounds: { minX, maxX, minY, maxY, height }, warnings: [...new Set(warnings)] };
  } finally {
    keep.free();
  }
}

/**
 * Stützbereiche je Schicht. Überhang = Teil der Schicht, der über die (um den zulässigen Überhangwinkel
 * erweiterte) Schicht darunter hinausragt. Von oben nach unten wird die Fläche weitergereicht, bis sie das
 * Bett oder (Modus „überall“) das Modell erreicht. Abstand zum Modell: oben `supportZGap`, seitlich `supportXYGap`.
 */
function computeSupports(outlines: CrossSection[], s: SlicerSettings, keep: Pool): (CrossSection | null)[] {
  const n = outlines.length;
  const result = new Array<CrossSection | null>(n).fill(null);
  if (s.supportMode === 'none' || n < 3) return result;
  const w = s.lineWidth;
  const allowed = s.layerHeight * Math.tan((s.supportAngle * Math.PI) / 180);
  const gap = Math.max(1, Math.round(s.supportZGap / s.layerHeight));

  const overhang = new Array<CrossSection | null>(n).fill(null);
  for (let i = 1; i < n; i++) {
    if (outlines[i].isEmpty()) continue;
    const grown = keep.t(outlines[i - 1].offset(allowed, 'Round'));
    const raw = keep.t(outlines[i].subtract(grown));
    if (raw.isEmpty()) continue;
    // Streifen schmaler als eine Linie sind keine echten Überhänge (schräge Wände)
    const cleaned = keep.t(keep.t(raw.offset(-w / 2, 'Round')).offset(w / 2, 'Round'));
    if (!cleaned.isEmpty() && cleaned.area() > w * w * 2) overhang[i] = cleaned;
  }

  // Für „nur vom Bett“: alles, was bis zur Schicht i irgendwo Modell ist, blockiert die Säule darüber.
  const below = new Array<CrossSection | null>(n).fill(null);
  if (s.supportMode === 'buildplate') {
    let acc: CrossSection | null = null;
    for (let i = 0; i < n; i++) {
      acc = acc ? keep.t(acc.add(outlines[i])) : outlines[i];
      if (i % 10 === 9) acc = keep.t(acc.simplify(0.01));
      below[i] = acc;
    }
  }

  let column: CrossSection | null = null;
  for (let i = n - 1; i >= 0; i--) {
    const j = i + 1 + gap;
    if (j < n && overhang[j]) column = column ? keep.t(column.add(overhang[j]!)) : overhang[j];
    if (!column || column.isEmpty()) continue;
    let area = keep.t(column.subtract(keep.t(outlines[i].offset(s.supportXYGap, 'Round'))));
    if (s.supportMode === 'buildplate') {
      area = keep.t(area.subtract(keep.t(below[i]!.offset(s.supportXYGap, 'Round'))));
    } else {
      // Säule endet auf dem Modell; eine Schicht Abstand nach unten
      if (i > 0) area = keep.t(area.subtract(outlines[i - 1]));
      column = keep.t(column.subtract(outlines[i]));
    }
    // Reste schmaler als zwei Linien weglassen
    area = keep.t(keep.t(area.offset(-w, 'Round')).offset(w, 'Round'));
    if (!area.isEmpty()) result[i] = keep.t(area.simplify(0.02));
  }
  return result;
}

/** Grobe Prüfung, ob es Überhänge gibt, die ohne Stützen durchhängen würden. */
function hasSteepOverhangs(outlines: CrossSection[], s: SlicerSettings): boolean {
  const allowed = s.layerHeight * Math.tan((s.supportAngle * Math.PI) / 180);
  const w = s.lineWidth;
  for (let i = 1; i < outlines.length; i++) {
    const grown = outlines[i - 1].offset(allowed + 2 * w, 'Round');
    const rest = outlines[i].subtract(grown);
    const big = rest.area() > 25; // > 5 × 5 mm frei hängend
    grown.delete();
    rest.delete();
    if (big) return true;
  }
  return false;
}
