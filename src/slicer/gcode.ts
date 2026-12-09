/**
 * Wandelt die Werkzeugbahnen in Marlin-G-Code um (relative Extrusion, M83) und schätzt Druckzeit und
 * Filamentverbrauch. Liefert zusätzlich kompakte Daten für die Schichtvorschau.
 */
import { MATERIALS, PRINTERS, type SlicerSettings } from './settings.ts';
import type { PathType, SliceResult } from './slice.ts';

export const PATH_TYPES: PathType[] = ['wall-outer', 'wall-inner', 'skin', 'infill', 'skirt', 'support', 'ironing'];
const TYPE_COMMENT: Record<PathType, string> = {
  'wall-outer': 'WALL-OUTER',
  'wall-inner': 'WALL-INNER',
  skin: 'SKIN',
  infill: 'FILL',
  skirt: 'SKIRT',
  support: 'SUPPORT',
  ironing: 'IRONING',
};

export interface GcodeStats {
  /** geschätzte Druckzeit in s (ohne Aufheizen) */
  seconds: number;
  filamentMm: number;
  filamentGrams: number;
  layers: number;
}

export interface PreviewData {
  /** Liniensegmente x0,y0,z0,x1,y1,z1 im Szenenraum */
  positions: Float32Array;
  /** Typ je Segment (Index in PATH_TYPES) */
  types: Uint8Array;
  /** Segmentanzahl bis einschließlich Schicht i */
  layerEnds: Uint32Array;
  layerZ: Float32Array;
}

export interface GcodeOutput {
  gcode: string;
  stats: GcodeStats;
  preview: PreviewData;
}

const RETRACT_MIN_TRAVEL = 1.5; // mm
const MIN_SPEED = 10; // mm/s bei Verlangsamung für die Mindestschichtzeit
const Z_SPEED = 10; // mm/s
const IRONING_SPEED = 20; // mm/s

/** Zeit für eine Bewegung mit Anfahren und Abbremsen (Trapezprofil). */
function moveTime(length: number, speed: number, accel: number): number {
  if (length <= 0) return 0;
  const accelDist = (speed * speed) / accel; // Weg für Beschleunigen + Bremsen
  return length >= accelDist ? length / speed + speed / accel : 2 * Math.sqrt(length / accel);
}

/** Polylinie an scharfen Ecken (> 60°) in Abschnitte teilen; jede Ecke bremst die Düse ab. */
function polylineTime(pts: number[], closed: boolean, speed: number, accel: number): number {
  const n = pts.length / 2;
  const count = closed ? n : n - 1;
  let time = 0;
  let run = 0;
  let prevDx = 0;
  let prevDy = 0;
  for (let k = 0; k < count; k++) {
    const a = k;
    const b = (k + 1) % n;
    const dx = pts[b * 2] - pts[a * 2];
    const dy = pts[b * 2 + 1] - pts[a * 2 + 1];
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    if (run > 0) {
      const cos = (dx * prevDx + dy * prevDy) / (len * Math.hypot(prevDx, prevDy));
      if (cos < 0.5) {
        time += moveTime(run, speed, accel);
        run = 0;
      }
    }
    run += len;
    prevDx = dx;
    prevDy = dy;
  }
  return time + moveTime(run, speed, accel);
}

const f3 = (v: number) => (Math.round(v * 1000) / 1000).toString();
const f5 = (v: number) => (Math.round(v * 100000) / 100000).toString();

export function writeGcode(
  result: SliceResult,
  s: SlicerSettings,
  opts: { bed: { x: number; y: number; z: number }; title: string; version?: string },
): GcodeOutput {
  const printer = PRINTERS[s.printer];
  const material = MATERIALS[s.material];
  const bed = printer.bed ?? opts.bed;
  const ox = bed.x / 2;
  const oy = bed.y / 2;
  const accel = printer.acceleration;
  const filamentArea = Math.PI * (printer.filamentDiameter / 2) ** 2;
  const w = s.lineWidth;

  const speedFor = (type: PathType, layer: number): number => {
    if (layer === 0) return s.firstLayerSpeed;
    switch (type) {
      case 'wall-outer':
      case 'skin':
        return Math.max(MIN_SPEED, s.printSpeed / 2);
      case 'skirt':
        return s.firstLayerSpeed;
      case 'ironing':
        return Math.min(s.printSpeed, IRONING_SPEED);
      default:
        return s.printSpeed;
    }
  };

  const body: string[] = [];
  const layerSeconds: number[] = [];
  let totalE = 0;
  let x = Number.NaN;
  let y = Number.NaN;
  let retracted = false;
  let lastF = 0;

  // Vorschau
  const segPos: number[] = [];
  const segType: number[] = [];
  const layerEnds: number[] = [];

  const feed = (mmPerS: number) => {
    const f = Math.round(mmPerS * 60);
    if (f === lastF) return '';
    lastF = f;
    return ` F${f}`;
  };

  let prevZ = 0;
  result.layers.forEach((layer, li) => {
    const ePerMm = (w * layer.height) / filamentArea;
    const spiral = layer.spiral === true;
    // Mindestschichtzeit: Druckgeschwindigkeit verringern, wenn die Schicht zu schnell fertig wäre.
    let extrudeTime = 0;
    let travelTime = 0;
    {
      let px = x;
      let py = y;
      for (const p of layer.paths) {
        if (Number.isFinite(px)) travelTime += moveTime(Math.hypot(p.points[0] - px, p.points[1] - py), s.travelSpeed, accel);
        extrudeTime += polylineTime(p.points, p.closed, speedFor(p.type, li), accel);
        const last = p.closed ? 0 : p.points.length - 2;
        px = p.points[last];
        py = p.points[last + 1];
      }
    }
    let slow = 1;
    if (li > 0 && s.minLayerTime > 0 && extrudeTime > 0 && extrudeTime + travelTime < s.minLayerTime) {
      slow = Math.max(extrudeTime / Math.max(0.1, s.minLayerTime - travelTime), 0);
    }
    const speedOf = (type: PathType) => {
      const v = speedFor(type, li);
      return slow < 1 ? Math.max(Math.min(v, MIN_SPEED), v * slow) : v;
    };

    let t = 0;
    body.push(`;LAYER:${li}`);
    body.push(`@PROGRESS@${li}`);
    if (li === 0) body.push('M107 ; Lüfter aus (erste Schicht)');
    if (li === 1 && s.fan > 0) body.push(`M106 S${Math.round((s.fan / 100) * 255)} ; Bauteillüfter ${s.fan} %`);
    // Im Vasenmodus steigt Z während der Bahn; kein Rückzug, kein Z-Sprung.
    if (!spiral) {
      if (!retracted && li > 0 && s.retractLength > 0) {
        body.push(`G1 E-${f5(s.retractLength)} F${Math.round(s.retractSpeed * 60)}`);
        retracted = true;
        lastF = 0;
        t += (2 * s.retractLength) / s.retractSpeed;
      }
      body.push(`G0 Z${f3(layer.z)} F${Z_SPEED * 60}`);
      lastF = Z_SPEED * 60;
      t += li === 0 ? layer.z / Z_SPEED : layer.height / Z_SPEED;
    }

    let currentType: PathType | null = null;
    for (const path of layer.paths) {
      const pts = path.points;
      const sx = pts[0];
      const sy = pts[1];
      // Leerfahrt zum Startpunkt
      const travel = Number.isFinite(x) ? Math.hypot(sx - x, sy - y) : Infinity;
      if (travel > 1e-3) {
        if (travel > RETRACT_MIN_TRAVEL && !retracted && s.retractLength > 0) {
          body.push(`G1 E-${f5(s.retractLength)} F${Math.round(s.retractSpeed * 60)}`);
          lastF = 0;
          retracted = true;
          t += s.retractLength / s.retractSpeed;
        }
        body.push(`G0${feed(s.travelSpeed)} X${f3(sx + ox)} Y${f3(sy + oy)}`);
        t += Number.isFinite(travel) ? moveTime(travel, s.travelSpeed, accel) : 2;
      }
      if (retracted) {
        body.push(`G1 E${f5(s.retractLength)} F${Math.round(s.retractSpeed * 60)}`);
        lastF = 0;
        retracted = false;
        t += s.retractLength / s.retractSpeed;
      }
      if (path.type !== currentType) {
        body.push(`;TYPE:${TYPE_COMMENT[path.type]}`);
        currentType = path.type;
      }
      const v = speedOf(path.type);
      const n = pts.length / 2;
      const count = path.closed ? n : n - 1;
      let px = sx;
      let py = sy;
      const typeIndex = PATH_TYPES.indexOf(path.type);
      const flow = path.flow ?? 1;
      // Spirale: Gesamtlänge für die gleichmäßige Z-Steigung
      let spiralLen = 0;
      if (spiral) {
        for (let k = 1; k <= count; k++) {
          const a = (k - 1) % n;
          const b = k % n;
          spiralLen += Math.hypot(pts[b * 2] - pts[a * 2], pts[b * 2 + 1] - pts[a * 2 + 1]);
        }
      }
      let walked = 0;
      let pz = spiral ? prevZ : layer.z;
      for (let k = 1; k <= count; k++) {
        const idx = k % n;
        const qx = pts[idx * 2];
        const qy = pts[idx * 2 + 1];
        const len = Math.hypot(qx - px, qy - py);
        if (len < 1e-4) continue;
        const e = len * ePerMm * flow;
        totalE += e;
        if (spiral) {
          walked += len;
          const qz = prevZ + (layer.z - prevZ) * Math.min(1, walked / Math.max(spiralLen, 1e-6));
          body.push(`G1${feed(v)} X${f3(qx + ox)} Y${f3(qy + oy)} Z${f3(qz)} E${f5(e)}`);
          segPos.push(px, py, pz, qx, qy, qz);
          pz = qz;
        } else {
          body.push(`G1${feed(v)} X${f3(qx + ox)} Y${f3(qy + oy)} E${f5(e)}`);
          segPos.push(px, py, layer.z, qx, qy, layer.z);
        }
        segType.push(typeIndex);
        px = qx;
        py = qy;
      }
      t += polylineTime(pts, path.closed, v, accel);
      x = px;
      y = py;
    }
    layerSeconds.push(t);
    layerEnds.push(segType.length);
    prevZ = layer.z;
  });

  const total = layerSeconds.reduce((a, b) => a + b, 0);
  const filamentMm = totalE;
  const filamentGrams = (filamentMm * filamentArea * material.density) / 1000;

  // Fortschrittsanzeige am Drucker (M73: Prozent und Restminuten)
  let elapsed = 0;
  const progress = layerSeconds.map((sec) => {
    const line = `M73 P${Math.floor((elapsed / Math.max(total, 1)) * 100)} R${Math.ceil((total - elapsed) / 60)}`;
    elapsed += sec;
    return line;
  });
  const bodyText = body.map((l) => (l.startsWith('@PROGRESS@') ? progress[Number(l.slice(10))] : l)).join('\n');

  const fill = (template: string) =>
    template
      .replaceAll('{nozzle}', String(Math.round(s.nozzleTemp)))
      .replaceAll('{bed}', String(Math.round(s.bedTemp)))
      .replaceAll('{bedX}', String(bed.x))
      .replaceAll('{bedY}', String(bed.y))
      .replaceAll('{bedZ}', String(bed.z));

  const b = result.bounds;
  const header = [
    ';FLAVOR:Marlin',
    `;TIME:${Math.round(total)}`,
    `;Filament used: ${(filamentMm / 1000).toFixed(4)}m`,
    `;Layer height: ${s.layerHeight}`,
    `;MINX:${f3(b.minX + ox)}`,
    `;MINY:${f3(b.minY + oy)}`,
    ';MINZ:0',
    `;MAXX:${f3(b.maxX + ox)}`,
    `;MAXY:${f3(b.maxY + oy)}`,
    `;MAXZ:${f3(b.height)}`,
    `;TARGET_MACHINE.NAME:${printer.name}`,
    `;Generated with FormForge ${opts.version ?? ''}`.trimEnd(),
    `; Modell: ${opts.title.replace(/[\r\n]/g, ' ')}`,
    `; ${material.name}, Düse ${s.nozzleTemp} °C, Bett ${s.bedTemp} °C, Schicht ${s.layerHeight} mm, Wände ${s.walls}, ` +
      `Füllung ${s.infillDensity} % (${s.infillPattern}), Boden/Deckel ${s.bottomLayers}/${s.topLayers}, ${s.printSpeed} mm/s`,
    `; Stützen: ${s.supportMode === 'none' ? 'aus' : `${s.supportMode === 'buildplate' ? 'nur vom Bett' : 'überall'}, ${s.supportAngle}°, ${s.supportDensity} %`}` +
      `${s.vaseMode ? ', Vasenmodus' : ''}${s.ironing ? ', Glätten' : ''}`,
  ];
  const gcode = [
    ...header,
    fill(printer.startGcode),
    'G92 E0',
    'M83 ; relative Extrusion',
    'M107',
    `;LAYER_COUNT:${result.layers.length}`,
    bodyText,
    ';TIME_ELAPSED:' + Math.round(total),
    'M73 P100 R0',
    fill(printer.endGcode),
    '',
  ].join('\n');

  return {
    gcode,
    stats: { seconds: total, filamentMm, filamentGrams, layers: result.layers.length },
    preview: {
      positions: new Float32Array(segPos),
      types: Uint8Array.from(segType),
      layerEnds: Uint32Array.from(layerEnds),
      layerZ: Float32Array.from(result.layers.map((l) => l.z)),
    },
  };
}
