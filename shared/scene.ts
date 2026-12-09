/**
 * Szenenmodell – wird von Server (KI-Ausgabe) und Browser (Editor) gemeinsam genutzt.
 *
 * Die Szene ist eine flache Knotenliste mit parentId (keine Rekursion, damit das
 * Schema für Structured Outputs nutzbar bleibt). Einheiten: Millimeter, Grad.
 * Koordinatensystem: Z zeigt nach oben, das Druckbett ist die Ebene z = 0.
 */
import { z } from 'zod';

export const Vec3Schema = z.object({ x: z.number(), y: z.number(), z: z.number() });
export const Vec2Schema = z.object({ x: z.number(), y: z.number() });

export const BoxShape = z.object({
  type: z.literal('box'),
  width: z.number().describe('Ausdehnung in X (mm)'),
  depth: z.number().describe('Ausdehnung in Y (mm)'),
  height: z.number().describe('Ausdehnung in Z (mm)'),
  rounding: z.number().describe('Kantenradius (mm), 0 = scharfe Kanten'),
});

export const CylinderShape = z.object({
  type: z.literal('cylinder'),
  radiusBottom: z.number(),
  radiusTop: z.number().describe('0 ergibt einen Kegel'),
  height: z.number(),
  segments: z.number().describe('0 = automatisch rund; 3..12 = regelmäßiges Prisma (z. B. 6 = Sechskant)'),
});

export const SphereShape = z.object({
  type: z.literal('sphere'),
  radius: z.number(),
});

export const TorusShape = z.object({
  type: z.literal('torus'),
  majorRadius: z.number().describe('Abstand Mitte bis Rohrmitte'),
  minorRadius: z.number().describe('Rohrradius'),
});

export const TubeShape = z.object({
  type: z.literal('tube'),
  outerRadius: z.number(),
  innerRadius: z.number(),
  height: z.number(),
  segments: z.number().describe('0 = automatisch rund'),
});

export const PolygonShape = z.object({
  type: z.literal('polygon'),
  points: z.array(Vec2Schema).describe('Umriss in der XY-Ebene, mindestens 3 Punkte, ohne Selbstüberschneidung'),
  height: z.number(),
  twist: z.number().describe('Verdrehung der Oberseite in Grad, normal 0'),
  scaleTop: z.number().describe('Skalierung der Oberseite, normal 1 (0 = Spitze)'),
});

export const RevolveShape = z.object({
  type: z.literal('revolve'),
  profile: z.array(Vec2Schema).describe('Geschlossenes Profil mit x = Radius (>= 0), y = Höhe z; wird um die Z-Achse gedreht'),
  angle: z.number().describe('Drehwinkel in Grad, normal 360'),
});

export const ThreadShape = z.object({
  type: z.literal('thread'),
  diameter: z.number().describe('Nenndurchmesser (mm), z. B. 8 für M8'),
  pitch: z.number().describe('Steigung (mm), metrisches Regelgewinde: M3 0.5, M4 0.7, M5 0.8, M6 1, M8 1.25, M10 1.5, M12 1.75, M16 2, M20 2.5'),
  length: z.number().describe('Gewindelänge entlang Z (mm), von z = 0 bis length'),
  tolerance: z.number().describe('Spiel je Seite (mm) für den 3D-Druck; Außengewinde wird dünner, Innengewinde weiter. Üblich 0.1–0.3'),
  internal: z.boolean().describe('true = Innengewinde-Schneidkörper (zum Abziehen in einer difference-Gruppe), false = Außengewinde (Bolzen)'),
  chamfer: z.boolean().describe('Gewindeenden anfasen (Außen: Fase, Innen: Senkung) für leichteres Eindrehen'),
});

export const MeshShape = z.object({
  type: z.literal('mesh'),
  meshId: z.string().describe('Verweis auf ein importiertes Netz – niemals neu erfinden, nur unverändert übernehmen'),
});

export const ShapeSchema = z.discriminatedUnion('type', [
  BoxShape,
  CylinderShape,
  SphereShape,
  TorusShape,
  TubeShape,
  PolygonShape,
  RevolveShape,
  ThreadShape,
  MeshShape,
]);

export const OperationSchema = z.enum(['union', 'difference', 'intersection']);

export const NodeSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string(),
  kind: z.enum(['shape', 'group']),
  shape: ShapeSchema.nullable().describe('Nur bei kind = "shape", sonst null'),
  operation: OperationSchema.describe('Nur bei Gruppen wirksam: difference = erstes Kind minus alle weiteren'),
  position: Vec3Schema,
  rotation: Vec3Schema.describe('Grad; erst um X, dann Y, dann Z (feste Achsen, wie OpenSCAD rotate)'),
  scale: Vec3Schema,
  color: z.string().describe('Hex-Farbe wie #4f8cff'),
  visible: z.boolean(),
});

/** Antwortformat der KI. */
export const GeneratedSceneSchema = z.object({
  title: z.string().describe('Kurzer Name des Modells'),
  summary: z.string().describe('1–3 Sätze, was erzeugt bzw. geändert wurde'),
  notes: z.string().describe('Drucktipps (Ausrichtung, Stützen, Toleranzen), kurz'),
  nodes: z.array(NodeSchema),
});

export type Vec3 = z.infer<typeof Vec3Schema>;
export type Vec2 = z.infer<typeof Vec2Schema>;
export type Shape = z.infer<typeof ShapeSchema>;
export type ShapeType = Shape['type'];
export type Operation = z.infer<typeof OperationSchema>;
export type SceneNode = z.infer<typeof NodeSchema>;
export type GeneratedScene = z.infer<typeof GeneratedSceneSchema>;

export const ProjectSchema = z.object({
  format: z.literal('text-to-stl-project'),
  version: z.literal(1),
  title: z.string(),
  nodes: z.array(NodeSchema),
  /** Importierte Netze: meshId → Base64-kodiertes Float32Array (Dreiecksliste x,y,z …). */
  meshes: z.record(z.string(), z.string()),
});
export type Project = z.infer<typeof ProjectSchema>;

export function emptyProject(title = 'Neues Modell'): Project {
  return { format: 'text-to-stl-project', version: 1, title, nodes: [], meshes: {} };
}

const MIN_SIZE = 0.01;
const MAX_SIZE = 10000;
const MAX_NODES = 2000;
const MAX_POINTS = 2000;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(hi, Math.max(lo, v));
}
function size(v: number): number {
  return clamp(v, MIN_SIZE, MAX_SIZE);
}
function finite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? clamp(v, -MAX_SIZE * 10, MAX_SIZE * 10) : fallback;
}
function vec3(v: Vec3, fallback = 0): Vec3 {
  return { x: finite(v.x, fallback), y: finite(v.y, fallback), z: finite(v.z, fallback) };
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const DEFAULT_COLOR = '#4f8cff';

/** Bringt Formparameter in gültige Bereiche (z. B. keine negativen Maße). */
export function sanitizeShape(shape: Shape): Shape {
  switch (shape.type) {
    case 'box': {
      const width = size(shape.width);
      const depth = size(shape.depth);
      const height = size(shape.height);
      const maxRound = Math.min(width, depth, height) / 2 - MIN_SIZE;
      return { type: 'box', width, depth, height, rounding: clamp(shape.rounding, 0, Math.max(0, maxRound)) };
    }
    case 'cylinder': {
      const segments = Math.round(clamp(shape.segments, 0, 512));
      return {
        type: 'cylinder',
        radiusBottom: size(shape.radiusBottom),
        radiusTop: clamp(shape.radiusTop, 0, MAX_SIZE),
        height: size(shape.height),
        segments: segments > 0 && segments < 3 ? 3 : segments,
      };
    }
    case 'sphere':
      return { type: 'sphere', radius: size(shape.radius) };
    case 'torus': {
      const majorRadius = size(shape.majorRadius);
      return { type: 'torus', majorRadius, minorRadius: clamp(shape.minorRadius, MIN_SIZE, Math.max(MIN_SIZE, majorRadius - MIN_SIZE)) };
    }
    case 'tube': {
      const outerRadius = size(shape.outerRadius);
      const segments = Math.round(clamp(shape.segments, 0, 512));
      return {
        type: 'tube',
        outerRadius,
        innerRadius: clamp(shape.innerRadius, 0, Math.max(0, outerRadius - MIN_SIZE)),
        height: size(shape.height),
        segments: segments > 0 && segments < 3 ? 3 : segments,
      };
    }
    case 'polygon':
      return {
        type: 'polygon',
        points: shape.points.slice(0, MAX_POINTS).map((p) => ({ x: finite(p.x), y: finite(p.y) })),
        height: size(shape.height),
        twist: clamp(shape.twist, -3600, 3600),
        scaleTop: clamp(shape.scaleTop, 0, 100),
      };
    case 'revolve':
      return {
        type: 'revolve',
        profile: shape.profile.slice(0, MAX_POINTS).map((p) => ({ x: clamp(p.x, 0, MAX_SIZE), y: finite(p.y) })),
        angle: clamp(shape.angle, 1, 360),
      };
    case 'thread': {
      const diameter = clamp(shape.diameter, 1, 200);
      return {
        type: 'thread',
        diameter,
        pitch: clamp(shape.pitch, 0.2, Math.max(0.2, Math.min(10, diameter / 2))),
        length: clamp(shape.length, 0.5, 1000),
        tolerance: clamp(shape.tolerance, 0, 2),
        internal: shape.internal === true,
        chamfer: shape.chamfer !== false,
      };
    }
    case 'mesh':
      return { type: 'mesh', meshId: shape.meshId };
  }
}

export interface ValidationResult {
  nodes: SceneNode[];
  /** Hinweise zu reparierten Problemen (für Anzeige). */
  warnings: string[];
}

/**
 * Prüft und repariert eine Knotenliste:
 * eindeutige IDs, existierende Eltern (nur Gruppen), keine Zyklen, gültige Parameter.
 * Wirft nur, wenn die Szene unbrauchbar ist (leer oder zu groß).
 */
export function validateNodes(input: SceneNode[], knownMeshIds: ReadonlySet<string> = new Set()): ValidationResult {
  const warnings: string[] = [];
  if (input.length > MAX_NODES) throw new Error(`Zu viele Objekte (${input.length}, maximal ${MAX_NODES}).`);

  const seen = new Set<string>();
  const nodes: SceneNode[] = [];
  for (const raw of input) {
    let id = (raw.id || '').trim() || 'n';
    if (seen.has(id)) {
      let i = 2;
      while (seen.has(`${id}_${i}`)) i++;
      warnings.push(`Doppelte ID „${id}“ umbenannt.`);
      id = `${id}_${i}`;
    }
    seen.add(id);

    let kind = raw.kind;
    let shape = raw.shape ? sanitizeShape(raw.shape) : null;
    if (kind === 'shape' && !shape) {
      warnings.push(`„${raw.name}“ hatte keine Form und wurde zur Gruppe.`);
      kind = 'group';
    }
    if (kind === 'group') shape = null;
    if (shape?.type === 'mesh' && !knownMeshIds.has(shape.meshId)) {
      warnings.push(`„${raw.name}“ verweist auf ein unbekanntes Netz und wurde entfernt.`);
      seen.delete(id);
      continue;
    }

    nodes.push({
      id,
      parentId: raw.parentId,
      name: (raw.name || '').trim().slice(0, 80) || (shape ? shape.type : 'Gruppe'),
      kind,
      shape,
      operation: raw.operation,
      position: vec3(raw.position),
      rotation: vec3(raw.rotation),
      scale: vec3(raw.scale, 1),
      color: HEX_COLOR.test(raw.color) ? raw.color.toLowerCase() : DEFAULT_COLOR,
      visible: raw.visible !== false,
    });
  }

  // Eltern prüfen: müssen existieren und Gruppen sein.
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    if (n.parentId === null) continue;
    const parent = byId.get(n.parentId);
    if (!parent || parent.kind !== 'group' || parent.id === n.id) {
      warnings.push(`„${n.name}“ hatte einen ungültigen Elternknoten und liegt jetzt oben.`);
      n.parentId = null;
    }
  }
  // Zyklen auflösen.
  for (const n of nodes) {
    const visited = new Set<string>([n.id]);
    let p = n.parentId ? byId.get(n.parentId) : undefined;
    while (p) {
      if (visited.has(p.id)) {
        warnings.push(`Zyklische Verschachtelung bei „${n.name}“ aufgelöst.`);
        n.parentId = null;
        break;
      }
      visited.add(p.id);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
  }
  // Nullskalierung vermeiden (macht Geometrie entartet).
  for (const n of nodes) {
    for (const axis of ['x', 'y', 'z'] as const) {
      if (Math.abs(n.scale[axis]) < 1e-4) n.scale[axis] = 1;
    }
  }
  return { nodes, warnings };
}

/** Kinder eines Knotens in Listenreihenfolge. */
export function childrenOf(nodes: readonly SceneNode[], parentId: string | null): SceneNode[] {
  return nodes.filter((n) => n.parentId === parentId);
}

/** Alle Nachfahren (ohne den Knoten selbst). */
export function descendantIds(nodes: readonly SceneNode[], id: string): Set<string> {
  const result = new Set<string>();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const n of nodes) {
      if (n.parentId === cur && !result.has(n.id)) {
        result.add(n.id);
        stack.push(n.id);
      }
    }
  }
  return result;
}

let idCounter = 0;
export function newId(prefix = 'n'): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function makeNode(partial: Partial<SceneNode> & Pick<SceneNode, 'kind'>): SceneNode {
  return {
    id: partial.id ?? newId(),
    parentId: partial.parentId ?? null,
    name: partial.name ?? (partial.kind === 'group' ? 'Gruppe' : 'Objekt'),
    kind: partial.kind,
    shape: partial.shape ?? null,
    operation: partial.operation ?? 'union',
    position: partial.position ?? { x: 0, y: 0, z: 0 },
    rotation: partial.rotation ?? { x: 0, y: 0, z: 0 },
    scale: partial.scale ?? { x: 1, y: 1, z: 1 },
    color: partial.color ?? DEFAULT_COLOR,
    visible: partial.visible ?? true,
  };
}

/** Standardform je Typ (für „Objekt hinzufügen“). */
export function defaultShape(type: Exclude<ShapeType, 'mesh'>): Shape {
  switch (type) {
    case 'box':
      return { type, width: 20, depth: 20, height: 20, rounding: 0 };
    case 'cylinder':
      return { type, radiusBottom: 10, radiusTop: 10, height: 20, segments: 0 };
    case 'sphere':
      return { type, radius: 10 };
    case 'torus':
      return { type, majorRadius: 15, minorRadius: 4 };
    case 'tube':
      return { type, outerRadius: 10, innerRadius: 8, height: 20, segments: 0 };
    case 'polygon':
      return {
        type,
        points: [
          { x: -10, y: -8 },
          { x: 10, y: -8 },
          { x: 0, y: 10 },
        ],
        height: 10,
        twist: 0,
        scaleTop: 1,
      };
    case 'revolve':
      return {
        type,
        profile: [
          { x: 0, y: 0 },
          { x: 15, y: 0 },
          { x: 12, y: 20 },
          { x: 0, y: 20 },
        ],
        angle: 360,
      };
    case 'thread':
      return { type, diameter: 8, pitch: 1.25, length: 20, tolerance: 0.15, internal: false, chamfer: true };
  }
}

export const SHAPE_LABELS: Record<ShapeType, string> = {
  box: 'Quader',
  cylinder: 'Zylinder / Kegel',
  sphere: 'Kugel',
  torus: 'Torus (Ring)',
  tube: 'Rohr',
  polygon: 'Extrudiertes Polygon',
  revolve: 'Rotationskörper',
  thread: 'Gewinde (metrisch)',
  mesh: 'Importiertes Netz',
};

export const OPERATION_LABELS: Record<Operation, string> = {
  union: 'Vereinigen',
  difference: 'Abziehen (erstes minus Rest)',
  intersection: 'Schnittmenge',
};
