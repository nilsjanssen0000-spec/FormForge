/**
 * 3D-Ansicht: Druckbett, Modell, Auswahl-Hervorhebung, Gizmo und Kamera.
 */
import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  GridHelper,
  BoxGeometry,
  DoubleSide,
  BackSide,
  Plane,
  SphereGeometry,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { SceneNode } from '../../shared/scene.ts';
import type { MeshData } from '../geometry/build.ts';
import { PATH_TYPES, type PreviewData } from '../slicer/gcode.ts';
import type { Settings } from './store.ts';

export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type Axis = 'x' | 'y' | 'z';

/** Schnittansicht: alles jenseits der Ebene wird ausgeblendet; flip = die andere Seite zeigen. */
export interface SectionState {
  axis: Axis;
  pos: number;
  flip: boolean;
}

export interface Measurement {
  a: Vector3;
  b: Vector3 | null;
}
export type ViewName = 'iso' | 'top' | 'front' | 'right';

export interface ViewportCallbacks {
  /** Klick auf das Modell: nodeId der getroffenen Grundform (oder null = leer). */
  onPick(nodeId: string | null, opts: { additive: boolean; deep: boolean }): void;
  onDragStart(): void;
  /** Neue Weltmatrix des Gizmo-Objekts während des Ziehens. */
  onDrag(world: Matrix4): void;
  onDragEnd(): void;
}

const OVERHANG_COLOR = new Color('#ff3b30');

/** Farben der Bahnen in der G-Code-Vorschau (ähnlich wie in Cura). */
export const TOOLPATH_COLORS: Record<(typeof PATH_TYPES)[number], string> = {
  'wall-outer': '#ff5a5a',
  'wall-inner': '#4fd17a',
  skin: '#ffd166',
  infill: '#ff9f43',
  skirt: '#5ac8fa',
  support: '#b48cff',
  ironing: '#e8f1ff',
};

export class Viewport {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly orbit: OrbitControls;
  readonly gizmo: TransformControls;
  private readonly proxy = new Object3D();
  private readonly bed = new Group();
  private model: Mesh | null = null;
  private edges: LineSegments | null = null;
  private ghost = new Group();
  private toolpaths: LineSegments | null = null;
  private toolpathData: PreviewData | null = null;
  private previewActive = false;
  private meshData: MeshData | null = null;
  private nodeColors = new Map<string, string>();
  private section: SectionState | null = null;
  private readonly clipPlane = new Plane(new Vector3(0, 0, -1), 0);
  private cap: Mesh | null = null;
  private measureOn = false;
  private measurePts: Vector3[] = [];
  private readonly measureGroup = new Group();
  private onMeasure: ((m: Measurement | null) => void) | null = null;
  private readonly cutPreview = new Group();
  private needsRender = true;
  private settings: Settings;
  private dragging = false;
  private readonly container: HTMLElement;
  private readonly callbacks: ViewportCallbacks;

  constructor(container: HTMLElement, settings: Settings, callbacks: ViewportCallbacks) {
    this.container = container;
    this.settings = settings;
    this.callbacks = callbacks;

    this.renderer = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(new Color('#1b1e24'));
    this.renderer.localClippingEnabled = true;
    container.append(this.renderer.domElement);
    this.renderer.domElement.setAttribute('aria-label', '3D-Ansicht des Modells');
    this.renderer.domElement.tabIndex = 0;

    this.camera = new PerspectiveCamera(40, 1, 0.5, 20000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(220, -260, 200);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.12;
    this.orbit.target.set(0, 0, 20);
    this.orbit.addEventListener('change', () => this.requestRender());

    this.scene.add(new HemisphereLight(0xdde6ff, 0x30343c, 1.4));
    this.scene.add(new AmbientLight(0xffffff, 0.25));
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(150, -200, 300);
    this.scene.add(key);
    const fill = new DirectionalLight(0xffffff, 0.5);
    fill.position.set(-200, 150, 100);
    this.scene.add(fill);

    this.scene.add(this.bed, this.ghost, this.proxy, this.measureGroup, this.cutPreview);

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.9);
    this.gizmo.addEventListener('dragging-changed', (e) => {
      const active = Boolean((e as unknown as { value: boolean }).value);
      this.orbit.enabled = !active;
      this.dragging = active;
      if (active) this.callbacks.onDragStart();
      else this.callbacks.onDragEnd();
    });
    this.gizmo.addEventListener('objectChange', () => {
      this.proxy.updateMatrixWorld(true);
      this.callbacks.onDrag(this.proxy.matrixWorld.clone());
    });
    this.gizmo.addEventListener('change', () => this.requestRender());
    this.scene.add(this.gizmo.getHelper());

    this.buildBed();
    this.applySnap();
    this.setupPicking();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.loop();
  }

  get isDragging(): boolean {
    return this.dragging;
  }

  requestRender(): void {
    this.needsRender = true;
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    const moved = this.orbit.update();
    if (this.needsRender || moved) {
      this.needsRender = false;
      this.renderer.render(this.scene, this.camera);
    }
  };

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  // ---------- Druckbett ----------

  private buildBed(): void {
    this.bed.clear();
    const { x, y, z } = this.settings.bed;
    const plate = new Mesh(
      new PlaneGeometry(x, y),
      new MeshStandardMaterial({ color: '#2a2f38', roughness: 0.95, metalness: 0, side: DoubleSide, transparent: true, opacity: 0.92 }),
    );
    plate.position.z = -0.05;
    plate.renderOrder = -1;
    this.bed.add(plate);

    const step = 10;
    const size = Math.max(x, y);
    const grid = new GridHelper(size, Math.round(size / step), 0x4a5260, 0x343a45);
    grid.rotation.x = Math.PI / 2;
    grid.scale.set(x / size, 1, y / size);
    grid.position.z = 0.01;
    this.bed.add(grid);

    const volume = new LineSegments(
      new EdgesGeometry(new BoxGeometry(x, y, z)),
      new LineBasicMaterial({ color: 0x3d6bd6, transparent: true, opacity: 0.35 }),
    );
    volume.position.z = z / 2;
    this.bed.add(volume);

    // Achsen am Bettursprung (X rot, Y grün)
    const axis = (to: Vector3, color: number) => {
      const g = new BufferGeometry().setFromPoints([new Vector3(0, 0, 0.05), to]);
      return new LineSegments(g, new LineBasicMaterial({ color }));
    };
    this.bed.add(axis(new Vector3(30, 0, 0.05), 0xe5484d), axis(new Vector3(0, 30, 0.05), 0x46a758));
    this.requestRender();
  }

  // ---------- Modell ----------

  setModel(data: MeshData | null, nodes: readonly SceneNode[]): void {
    this.meshData = data;
    this.nodeColors = new Map(nodes.map((n) => [n.id, n.color]));
    if (this.model) {
      this.scene.remove(this.model);
      this.model.geometry.dispose();
      (this.model.material as MeshStandardMaterial).dispose();
      this.model = null;
    }
    if (this.edges) {
      this.scene.remove(this.edges);
      this.edges.geometry.dispose();
      this.edges = null;
    }
    if (this.cap) {
      this.scene.remove(this.cap);
      (this.cap.material as MeshBasicMaterial).dispose();
      this.cap = null;
    }
    if (!data || data.indices.length === 0) {
      this.requestRender();
      return;
    }
    const geometry = this.toGeometry(data, true);
    this.model = new Mesh(
      geometry,
      new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.55, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
    );
    this.model.visible = !this.previewActive;
    this.scene.add(this.model);
    if (this.settings.showEdges) {
      this.edges = new LineSegments(new EdgesGeometry(geometry, 25), new LineBasicMaterial({ color: 0x0b0d12, transparent: true, opacity: 0.55 }));
      this.edges.visible = !this.previewActive;
      this.scene.add(this.edges);
    }
    this.applySection();
    this.requestRender();
  }

  // ---------- Schnittansicht ----------

  /** Schnittebene setzen (null = aus). Schnittflächen erscheinen rot gefüllt. */
  setSection(section: SectionState | null): void {
    this.section = section ? { ...section } : null;
    this.applySection();
  }

  get sectionState(): SectionState | null {
    return this.section;
  }

  private applySection(): void {
    const s = this.section;
    const planes = s ? [this.clipPlane] : [];
    if (s) {
      const n = new Vector3(s.axis === 'x' ? 1 : 0, s.axis === 'y' ? 1 : 0, s.axis === 'z' ? 1 : 0);
      if (s.flip) this.clipPlane.set(n, -s.pos);
      else this.clipPlane.set(n.negate(), s.pos);
    }
    if (this.model) (this.model.material as MeshStandardMaterial).clippingPlanes = planes;
    if (this.edges) (this.edges.material as LineBasicMaterial).clippingPlanes = planes;
    for (const child of this.ghost.children) {
      if (child instanceof Mesh || child instanceof LineSegments) (child.material as MeshBasicMaterial | LineBasicMaterial).clippingPlanes = planes;
    }
    if (s && this.model && !this.cap) {
      // Rückseiten in Signalfarbe: Bei geschlossenen Körpern sieht man so die Schnittfläche gefüllt.
      this.cap = new Mesh(this.model.geometry, new MeshBasicMaterial({ color: 0xe5484d, side: BackSide, clippingPlanes: [this.clipPlane] }));
      this.cap.visible = this.model.visible;
      this.scene.add(this.cap);
    } else if (!s && this.cap) {
      this.scene.remove(this.cap);
      (this.cap.material as MeshBasicMaterial).dispose();
      this.cap = null;
    }
    this.requestRender();
  }

  /** Begrenzungsquader des Modells (für Schieberegler). */
  modelBounds(): { min: Vector3; max: Vector3 } | null {
    if (!this.model) return null;
    this.model.geometry.computeBoundingBox();
    const b = this.model.geometry.boundingBox!;
    return { min: b.min.clone(), max: b.max.clone() };
  }

  // ---------- Messen ----------

  /** Messmodus: Klicks setzen Punkte auf der Oberfläche (Ecken rasten ein). */
  setMeasureMode(on: boolean, onChange: ((m: Measurement | null) => void) | null = null): void {
    this.measureOn = on;
    this.onMeasure = on ? onChange : null;
    this.measurePts = [];
    this.drawMeasure();
    this.renderer.domElement.classList.toggle('measuring', on);
  }

  get isMeasuring(): boolean {
    return this.measureOn;
  }

  private measureClick(e: MouseEvent): void {
    if (!this.model) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObject(this.model, false).filter((hit) => !this.section || this.clipPlane.distanceToPoint(hit.point) >= -1e-6);
    const hit = hits[0];
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return;
    let point = hit.point.clone();
    // Auf nahe Ecke des getroffenen Dreiecks einrasten (≤ 12 px)
    const pos = this.model.geometry.getAttribute('position');
    let best = 12;
    for (let k = 0; k < 3; k++) {
      const v = new Vector3().fromBufferAttribute(pos, hit.faceIndex * 3 + k);
      const p = v.clone().project(this.camera);
      const px = Math.hypot(((p.x - ndc.x) * rect.width) / 2, ((p.y - ndc.y) * rect.height) / 2);
      if (px < best) {
        best = px;
        point = v;
      }
    }
    if (this.measurePts.length >= 2) this.measurePts = [];
    this.measurePts.push(point);
    this.drawMeasure();
  }

  private drawMeasure(): void {
    for (const child of [...this.measureGroup.children]) {
      this.measureGroup.remove(child);
      if (child instanceof Mesh || child instanceof LineSegments) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial).dispose();
      }
    }
    const pts = this.measurePts;
    const size = this.modelBounds();
    const r = size ? Math.max(0.4, size.max.clone().sub(size.min).length() / 250) : 0.8;
    for (const p of pts) {
      const dot = new Mesh(new SphereGeometry(r, 16, 12), new MeshBasicMaterial({ color: 0xffd166, depthTest: false }));
      dot.position.copy(p);
      dot.renderOrder = 20;
      this.measureGroup.add(dot);
    }
    if (pts.length === 2) {
      const line = new LineSegments(new BufferGeometry().setFromPoints(pts), new LineBasicMaterial({ color: 0xffd166, depthTest: false }));
      line.renderOrder = 21;
      this.measureGroup.add(line);
    }
    this.onMeasure?.(pts.length ? { a: pts[0].clone(), b: pts[1]?.clone() ?? null } : null);
    this.requestRender();
  }

  // ---------- Vorschau der Schnittebene („Modell teilen“) ----------

  setCutPreview(plane: { axis: Axis; pos: number } | null): void {
    for (const child of [...this.cutPreview.children]) {
      this.cutPreview.remove(child);
      if (child instanceof Mesh) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial).dispose();
      }
    }
    const b = this.modelBounds();
    if (plane && b) {
      const size = b.max.clone().sub(b.min).addScalar(20);
      const center = b.min.clone().add(b.max).multiplyScalar(0.5);
      const dims = plane.axis === 'x' ? [size.y, size.z] : plane.axis === 'y' ? [size.x, size.z] : [size.x, size.y];
      const mesh = new Mesh(
        new PlaneGeometry(dims[0], dims[1]),
        new MeshBasicMaterial({ color: 0xffb224, transparent: true, opacity: 0.35, side: DoubleSide, depthWrite: false }),
      );
      mesh.position.copy(center);
      mesh.position[plane.axis] = plane.pos;
      if (plane.axis === 'x') mesh.rotation.set(0, Math.PI / 2, Math.PI / 2);
      if (plane.axis === 'y') mesh.rotation.set(Math.PI / 2, 0, 0);
      mesh.renderOrder = 15;
      this.cutPreview.add(mesh);
    }
    this.requestRender();
  }

  /** Nicht indizierte Geometrie mit Farbe je Dreieck. */
  private toGeometry(data: MeshData, colored: boolean): BufferGeometry {
    const triCount = data.indices.length / 3;
    const pos = new Float32Array(triCount * 9);
    const col = colored ? new Float32Array(triCount * 9) : null;
    const colors = data.nodeIds.map((id) => new Color(this.nodeColors.get(id) ?? '#9aa4b2'));
    const fallback = new Color('#9aa4b2');
    const sinLimit = Math.sin(MathUtils.degToRad(this.settings.overhangAngle));
    let minZ = Infinity;
    for (let i = 2; i < data.positions.length; i += 3) minZ = Math.min(minZ, data.positions[i]);
    const a = new Vector3();
    const b = new Vector3();
    const c = new Vector3();
    for (let t = 0; t < triCount; t++) {
      for (let k = 0; k < 3; k++) {
        const v = data.indices[t * 3 + k] * 3;
        pos[t * 9 + k * 3] = data.positions[v];
        pos[t * 9 + k * 3 + 1] = data.positions[v + 1];
        pos[t * 9 + k * 3 + 2] = data.positions[v + 2];
      }
      if (!col) continue;
      let color = data.triNode[t] >= 0 ? colors[data.triNode[t]] : fallback;
      if (this.settings.showOverhangs) {
        a.fromArray(pos, t * 9);
        b.fromArray(pos, t * 9 + 3);
        c.fromArray(pos, t * 9 + 6);
        const n = b.sub(a).cross(c.clone().sub(a)).normalize();
        const onBed = Math.max(a.z, pos[t * 9 + 5], pos[t * 9 + 8]) < minZ + 0.05;
        if (!onBed && n.z < -sinLimit) color = OVERHANG_COLOR;
      }
      for (let k = 0; k < 3; k++) color.toArray(col, t * 9 + k * 3);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    if (col) g.setAttribute('color', new BufferAttribute(col, 3));
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }

  /** Hervorhebung des gewählten Knotens (auch abgezogene/unsichtbare Teile). */
  setGhost(data: MeshData | null): void {
    for (const child of [...this.ghost.children]) {
      this.ghost.remove(child);
      if (child instanceof Mesh || child instanceof LineSegments) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial).dispose();
      }
    }
    if (data && data.indices.length) {
      const g = this.toGeometry(data, false);
      const clippingPlanes = this.section ? [this.clipPlane] : [];
      const fill = new Mesh(g, new MeshBasicMaterial({ color: 0xffb224, transparent: true, opacity: 0.18, depthWrite: false, depthTest: false, clippingPlanes }));
      fill.renderOrder = 10;
      const lines = new LineSegments(new EdgesGeometry(g, 30), new LineBasicMaterial({ color: 0xffb224, transparent: true, opacity: 0.9, depthTest: false, clippingPlanes }));
      lines.renderOrder = 11;
      this.ghost.add(fill, lines);
    }
    this.requestRender();
  }

  // ---------- Gizmo ----------

  attachGizmo(world: Matrix4 | null): void {
    if (this.dragging) return;
    if (!world) {
      this.gizmo.detach();
    } else {
      world.decompose(this.proxy.position, this.proxy.quaternion, this.proxy.scale);
      this.proxy.updateMatrixWorld(true);
      if (this.gizmo.object !== this.proxy) this.gizmo.attach(this.proxy);
    }
    // attach() macht das Gizmo sichtbar; in der G-Code-Vorschau bleibt es verborgen.
    if (this.previewActive) this.gizmo.getHelper().visible = false;
    this.requestRender();
  }

  setGizmoMode(mode: GizmoMode): void {
    this.gizmo.setMode(mode);
    this.requestRender();
  }

  setGizmoSpace(space: 'local' | 'world'): void {
    this.gizmo.setSpace(space);
    this.requestRender();
  }

  applySettings(settings: Settings, bedChanged: boolean): void {
    this.settings = settings;
    if (bedChanged) this.buildBed();
    this.applySnap();
  }

  private applySnap(): void {
    const s = this.settings.snap;
    this.gizmo.setTranslationSnap(s > 0 ? s : null);
    this.gizmo.setRotationSnap(s > 0 ? MathUtils.degToRad(15) : null);
    this.gizmo.setScaleSnap(s > 0 ? 0.05 : null);
  }

  // ---------- Auswahl per Klick ----------

  private setupPicking(): void {
    const el = this.renderer.domElement;
    const down = new Vector2();
    let downTime = 0;
    el.addEventListener('pointerdown', (e) => {
      down.set(e.clientX, e.clientY);
      downTime = performance.now();
    });
    el.addEventListener('pointerup', (e) => {
      if (e.button !== 0 || this.dragging) return;
      if (down.distanceTo(new Vector2(e.clientX, e.clientY)) > 4 || performance.now() - downTime > 500) return;
      if (this.gizmo.axis) return; // Klick auf das Gizmo
      if (this.measureOn) {
        if (!this.previewActive) this.measureClick(e);
        return;
      }
      this.callbacks.onPick(this.pick(e), { additive: e.shiftKey || e.metaKey || e.ctrlKey, deep: e.altKey });
    });
    el.addEventListener('dblclick', (e) => {
      if (this.measureOn) return;
      const id = this.pick(e);
      if (id) this.callbacks.onPick(id, { additive: false, deep: true });
    });
  }

  private pick(e: MouseEvent): string | null {
    if (!this.model || !this.meshData || this.previewActive) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObject(this.model, false)[0];
    if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null;
    const idx = this.meshData.triNode[hit.faceIndex];
    return idx >= 0 ? this.meshData.nodeIds[idx] : null;
  }

  // ---------- Kamera ----------

  private modelBox(): Box3 {
    const box = new Box3();
    if (this.model) box.setFromObject(this.model);
    if (box.isEmpty()) box.set(new Vector3(-40, -40, 0), new Vector3(40, 40, 40));
    return box;
  }

  setView(view: ViewName): void {
    const box = this.modelBox();
    const center = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 20);
    const dist = radius / Math.sin(MathUtils.degToRad(this.camera.fov / 2)) * 1.1;
    const dirs: Record<ViewName, Vector3> = {
      iso: new Vector3(0.75, -1, 0.8),
      top: new Vector3(0, -0.0001, 1),
      front: new Vector3(0, -1, 0.0001),
      right: new Vector3(1, 0, 0.0001),
    };
    this.camera.position.copy(center).addScaledVector(dirs[view].normalize(), dist);
    this.orbit.target.copy(center);
    this.camera.near = Math.max(0.1, dist / 1000);
    this.camera.far = dist * 50;
    this.camera.updateProjectionMatrix();
    this.orbit.update();
    this.requestRender();
  }

  // ---------- G-Code-Vorschau ----------

  /** Werkzeugbahnen setzen (null = verwerfen). */
  setToolpaths(data: PreviewData | null): void {
    if (this.toolpaths) {
      this.scene.remove(this.toolpaths);
      this.toolpaths.geometry.dispose();
      (this.toolpaths.material as LineBasicMaterial).dispose();
      this.toolpaths = null;
    }
    this.toolpathData = data;
    if (data && data.types.length > 0) {
      const colors = new Float32Array(data.types.length * 6);
      const palette = PATH_TYPES.map((t) => new Color(TOOLPATH_COLORS[t]));
      for (let i = 0; i < data.types.length; i++) {
        const c = palette[data.types[i]];
        c.toArray(colors, i * 6);
        c.toArray(colors, i * 6 + 3);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(data.positions, 3));
      g.setAttribute('color', new BufferAttribute(colors, 3));
      g.computeBoundingSphere();
      this.toolpaths = new LineSegments(g, new LineBasicMaterial({ vertexColors: true }));
      this.toolpaths.visible = this.previewActive;
      this.scene.add(this.toolpaths);
      this.setPreviewLayer(data.layerEnds.length - 1);
    }
    if (!data) this.setPreviewActive(false);
    this.requestRender();
  }

  /** Zwischen Modell und G-Code-Vorschau umschalten. */
  setPreviewActive(on: boolean): void {
    this.previewActive = on && this.toolpaths !== null;
    const show = !this.previewActive;
    if (this.model) this.model.visible = show;
    if (this.edges) this.edges.visible = show;
    if (this.cap) this.cap.visible = show;
    this.measureGroup.visible = show;
    this.ghost.visible = show;
    this.gizmo.getHelper().visible = show;
    this.gizmo.enabled = show;
    if (this.toolpaths) this.toolpaths.visible = this.previewActive;
    this.requestRender();
  }

  get isPreviewActive(): boolean {
    return this.previewActive;
  }

  /** Schichten 0…index anzeigen. */
  setPreviewLayer(index: number): void {
    const data = this.toolpathData;
    if (!data || !this.toolpaths || data.layerEnds.length === 0) return;
    const i = Math.max(0, Math.min(data.layerEnds.length - 1, Math.round(index)));
    this.toolpaths.geometry.setDrawRange(0, data.layerEnds[i] * 2);
    this.requestRender();
  }

  /** PNG-Vorschaubild der aktuellen Ansicht (Data-URL). */
  screenshot(): string {
    this.gizmo.getHelper().visible = false;
    this.ghost.visible = false;
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    this.gizmo.getHelper().visible = !this.previewActive;
    this.ghost.visible = !this.previewActive;
    this.requestRender();
    return url;
  }
}
