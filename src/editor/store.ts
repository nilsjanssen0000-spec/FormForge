/**
 * Zentraler Editor-Zustand mit Rückgängig/Wiederholen und automatischer Sicherung.
 */
import { emptyProject, ProjectSchema, validateNodes, type Project, type SceneNode } from '../../shared/scene.ts';
import type { Quality } from '../geometry/build.ts';
import { base64ToFloat32, float32ToBase64 } from '../geometry/stl.ts';
import { PrinterLinkSchema, type PrinterLink } from '../../shared/printer.ts';
import { DEFAULT_SLICER, normalizeSlicerSettings, type SlicerSettings } from '../slicer/settings.ts';

export interface Settings {
  bed: { x: number; y: number; z: number };
  quality: Quality;
  /** Materialdichte g/cm³ (PLA ≈ 1,24). */
  density: number;
  /** Maximal druckbarer Überhang in Grad (von der Senkrechten). */
  overhangAngle: number;
  showOverhangs: boolean;
  showEdges: boolean;
  /** Rasterweite beim Verschieben (mm), 0 = aus. */
  snap: number;
  /** Einstellungen des eingebauten Slicers (G-Code). */
  slicer: SlicerSettings;
  /** Verbindung für „An Drucker senden“ (ohne Schlüssel). */
  printer: PrinterLink | null;
}

export const DEFAULT_SETTINGS: Settings = {
  bed: { x: 220, y: 220, z: 250 },
  quality: 'normal',
  density: 1.24,
  overhangAngle: 45,
  showOverhangs: false,
  showEdges: true,
  snap: 1,
  slicer: DEFAULT_SLICER,
  printer: null,
};

interface Snapshot {
  title: string;
  nodes: SceneNode[];
}

type StoreEvent = 'scene' | 'selection' | 'settings' | 'history' | 'title';

const PROJECT_KEY = 'text-to-stl:project';
const SETTINGS_KEY = 'text-to-stl:settings';
const HISTORY_LIMIT = 150;

export class Store {
  title = 'Neues Modell';
  nodes: SceneNode[] = [];
  /** Importierte Netze (meshId → Dreiecksliste). */
  meshes = new Map<string, Float32Array>();
  selection: string[] = [];
  settings: Settings = structuredClone(DEFAULT_SETTINGS);

  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private lastCoalesce: { key: string; at: number } | null = null;
  private transient: Snapshot | null = null;
  private listeners = new Map<StoreEvent, Set<() => void>>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private quotaWarned = false;

  on(event: StoreEvent, fn: () => void): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(fn);
  }

  private emit(...events: StoreEvent[]): void {
    for (const e of events) this.listeners.get(e)?.forEach((fn) => fn());
  }

  get primary(): SceneNode | null {
    const id = this.selection[this.selection.length - 1];
    return id ? (this.nodes.find((n) => n.id === id) ?? null) : null;
  }

  node(id: string): SceneNode | undefined {
    return this.nodes.find((n) => n.id === id);
  }

  private snapshot(): Snapshot {
    return { title: this.title, nodes: structuredClone(this.nodes) };
  }

  private pushUndo(snap: Snapshot): void {
    this.undoStack.push(snap);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  /**
   * Ersetzt die Knotenliste. coalesceKey fasst schnelle Folgeänderungen
   * (z. B. Tippen in einem Zahlenfeld) zu einem Rückgängig-Schritt zusammen.
   */
  setNodes(nodes: SceneNode[], opts: { coalesceKey?: string; selection?: string[] } = {}): void {
    const now = Date.now();
    const coalesce = opts.coalesceKey && this.lastCoalesce?.key === opts.coalesceKey && now - this.lastCoalesce.at < 1500;
    if (!coalesce && !this.transient) this.pushUndo(this.snapshot());
    this.lastCoalesce = opts.coalesceKey ? { key: opts.coalesceKey, at: now } : null;
    this.nodes = nodes;
    if (opts.selection) this.selection = opts.selection;
    this.pruneSelection();
    this.emit('scene', 'selection', 'history');
    this.scheduleSave();
  }

  /** Einzelnen Knoten ändern. */
  updateNode(id: string, patch: Partial<SceneNode>, coalesceKey?: string): void {
    this.setNodes(
      this.nodes.map((n) => (n.id === id ? { ...structuredClone(n), ...structuredClone(patch) } : n)),
      { coalesceKey: coalesceKey ? `${id}:${coalesceKey}` : undefined },
    );
  }

  /** Für Ziehen mit dem Gizmo: ein Rückgängig-Schritt für die ganze Bewegung. */
  beginTransient(): void {
    this.transient = this.snapshot();
  }

  updateTransient(nodes: SceneNode[]): void {
    this.nodes = nodes;
    this.emit('scene');
  }

  commitTransient(): void {
    if (!this.transient) return;
    const before = this.transient;
    this.transient = null;
    if (JSON.stringify(before.nodes) !== JSON.stringify(this.nodes)) {
      this.pushUndo(before);
      this.lastCoalesce = null;
      this.emit('scene', 'selection', 'history');
      this.scheduleSave();
    }
  }

  setTitle(title: string): void {
    const t = title.trim().slice(0, 120) || 'Unbenannt';
    if (t === this.title) return;
    this.pushUndo(this.snapshot());
    this.title = t;
    this.emit('title', 'history');
    this.scheduleSave();
  }

  /** Lädt ein Projekt oder KI-Ergebnis (rückgängig machbar). */
  loadScene(title: string, nodes: SceneNode[], meshes?: Map<string, Float32Array>): void {
    this.pushUndo(this.snapshot());
    if (meshes) for (const [k, v] of meshes) this.meshes.set(k, v);
    this.title = title;
    this.nodes = nodes;
    this.selection = [];
    this.lastCoalesce = null;
    this.emit('scene', 'selection', 'history', 'title');
    this.scheduleSave();
  }

  select(ids: string[]): void {
    this.selection = ids.filter((id) => this.node(id));
    this.emit('selection');
  }

  toggleSelect(id: string): void {
    this.select(this.selection.includes(id) ? this.selection.filter((s) => s !== id) : [...this.selection, id]);
  }

  private pruneSelection(): void {
    this.selection = this.selection.filter((id) => this.node(id));
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) return;
    this.redoStack.push(this.snapshot());
    this.restore(snap);
  }

  redo(): void {
    const snap = this.redoStack.pop();
    if (!snap) return;
    this.undoStack.push(this.snapshot());
    this.restore(snap);
  }

  private restore(snap: Snapshot): void {
    this.title = snap.title;
    this.nodes = snap.nodes;
    this.lastCoalesce = null;
    this.pruneSelection();
    this.emit('scene', 'selection', 'history', 'title');
    this.scheduleSave();
  }

  updateSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* Speichern optional */
    }
    this.emit('settings');
  }

  // ---------- Projektdatei ----------

  toProject(): Project {
    const used = new Set(this.nodes.flatMap((n) => (n.shape?.type === 'mesh' ? [n.shape.meshId] : [])));
    const meshes: Record<string, string> = {};
    for (const id of used) {
      const data = this.meshes.get(id);
      if (data) meshes[id] = float32ToBase64(data);
    }
    return { format: 'text-to-stl-project', version: 1, title: this.title, nodes: this.nodes, meshes };
  }

  /** Liest eine Projektdatei; wirft mit verständlicher Meldung bei Fehlern. */
  static parseProject(json: unknown): { title: string; nodes: SceneNode[]; meshes: Map<string, Float32Array>; warnings: string[] } {
    const parsed = ProjectSchema.safeParse(json);
    if (!parsed.success) throw new Error('Keine gültige Projektdatei (text-to-stl-project).');
    const meshes = new Map<string, Float32Array>();
    for (const [id, b64] of Object.entries(parsed.data.meshes)) meshes.set(id, base64ToFloat32(b64));
    const { nodes, warnings } = validateNodes(parsed.data.nodes, new Set(meshes.keys()));
    return { title: parsed.data.title, nodes, meshes, warnings };
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveLocal(), 600);
  }

  private saveLocal(): void {
    try {
      localStorage.setItem(PROJECT_KEY, JSON.stringify(this.toProject()));
    } catch {
      // Speicher voll (z. B. große importierte Netze) → ohne Netze sichern.
      try {
        localStorage.setItem(PROJECT_KEY, JSON.stringify({ ...this.toProject(), nodes: this.nodes.filter((n) => n.shape?.type !== 'mesh'), meshes: {} }));
      } catch {
        /* ignorieren */
      }
      if (!this.quotaWarned) {
        this.quotaWarned = true;
        console.warn('Automatische Sicherung ohne importierte Netze (Browser-Speicher voll). Projekt bitte als Datei speichern.');
      }
    }
  }

  /** Stellt die letzte automatische Sicherung und die Einstellungen wieder her. */
  restoreLocal(): boolean {
    try {
      const s = localStorage.getItem(SETTINGS_KEY);
      if (s) {
        const saved = JSON.parse(s);
        const printer = PrinterLinkSchema.safeParse(saved?.printer);
        this.settings = {
          ...structuredClone(DEFAULT_SETTINGS),
          ...saved,
          slicer: normalizeSlicerSettings(saved?.slicer),
          printer: printer.success ? printer.data : null,
        };
      }
    } catch {
      /* Standardwerte */
    }
    try {
      const raw = localStorage.getItem(PROJECT_KEY);
      if (!raw) return false;
      const { title, nodes, meshes } = Store.parseProject(JSON.parse(raw));
      this.title = title;
      this.nodes = nodes;
      this.meshes = meshes;
      this.emit('scene', 'selection', 'history', 'title', 'settings');
      return nodes.length > 0;
    } catch {
      return false;
    }
  }

  newProject(): void {
    const p = emptyProject();
    this.loadScene(p.title, []);
  }
}
