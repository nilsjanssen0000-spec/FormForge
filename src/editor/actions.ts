/**
 * Editor-Aktionen (von Werkzeugleiste, Tastatur und Panels genutzt).
 */
import { defaultShape, makeNode, newId, SHAPE_LABELS, validateNodes, type Operation, type SceneNode, type ShapeType } from '../../shared/scene.ts';
import { boundsOf, type BuildOptions, type BuildResult, type SceneBuilder } from '../geometry/build.ts';
import { parseStl, writeBinaryStl } from '../geometry/stl.ts';
import { TEMPLATES } from '../templates.ts';
import { findPinSpots } from '../geometry/cut.ts';
import { download, pickFile, safeFilename, toast } from './dom.ts';
import {
  buildCutParts,
  type CutParams,
  duplicateNodes,
  groupNodes,
  mirrorNode,
  moveSibling,
  removeNodes,
  scaleRoots,
  topLevelSelection,
  translateRoots,
  ungroup,
} from './operations.ts';
import { Store } from './store.ts';

export type { CutParams } from './operations.ts';

export class Actions {
  private readonly store: Store;
  private readonly builder: SceneBuilder;
  private readonly getLastBuild: () => BuildResult | null;

  constructor(store: Store, builder: SceneBuilder, getLastBuild: () => BuildResult | null) {
    this.store = store;
    this.builder = builder;
    this.getLastBuild = getLastBuild;
  }

  buildOptions(): BuildOptions {
    return { quality: this.store.settings.quality, meshes: this.store.meshes };
  }

  addShape(type: Exclude<ShapeType, 'mesh'>): void {
    const s = this.store;
    const primary = s.primary;
    // In eine gewählte Gruppe einfügen, sonst oben
    const parentId = primary?.kind === 'group' ? primary.id : (primary?.parentId ?? null);
    const count = s.nodes.filter((n) => n.shape?.type === type).length + 1;
    const node = makeNode({
      kind: 'shape',
      parentId,
      name: `${SHAPE_LABELS[type]} ${count}`,
      shape: defaultShape(type),
      color: ['#4f8cff', '#46a758', '#ffb224', '#e5484d', '#8e4ec6', '#12a594'][count % 6],
      position: type === 'sphere' ? { x: 0, y: 0, z: 10 } : type === 'torus' ? { x: 0, y: 0, z: 4 } : { x: 0, y: 0, z: 0 },
    });
    s.setNodes([...s.nodes, node], { selection: [node.id] });
  }

  duplicate(): void {
    const s = this.store;
    if (!s.selection.length) return;
    const { nodes, newIds } = duplicateNodes(s.nodes, s.selection);
    s.setNodes(nodes, { selection: newIds });
  }

  remove(): void {
    const s = this.store;
    if (!s.selection.length) return;
    s.setNodes(removeNodes(s.nodes, s.selection), { selection: [] });
  }

  group(op: Operation): void {
    const s = this.store;
    const top = topLevelSelection(s.nodes, s.selection);
    if (top.length === 0) return toast('Bitte zuerst Objekte auswählen (Umschalt-Klick für mehrere).');
    if (op !== 'union' && top.length < 2) return toast('Für Abziehen/Schnittmenge mindestens zwei Objekte wählen.');
    const { nodes, groupId } = groupNodes(s.nodes, top, op);
    s.setNodes(nodes, { selection: groupId ? [groupId] : [] });
  }

  ungroup(): void {
    const s = this.store;
    const g = s.primary;
    if (!g || g.kind !== 'group') return toast('Bitte eine Gruppe auswählen.');
    const { nodes, childIds } = ungroup(s.nodes, g.id);
    s.setNodes(nodes, { selection: childIds });
  }

  move(dir: -1 | 1): void {
    const p = this.store.primary;
    if (p) this.store.setNodes(moveSibling(this.store.nodes, p.id, dir));
  }

  mirror(axis: 'x' | 'y' | 'z'): void {
    const p = this.store.primary;
    if (p) this.store.setNodes(mirrorNode(this.store.nodes, p.id, axis));
  }

  /** Legt Auswahl (oder ganzes Modell) aufs Druckbett und zentriert es bei Bedarf. */
  dropToBed(center = false): void {
    const s = this.store;
    const top = topLevelSelection(s.nodes, s.selection);
    if (top.length && !center) {
      let nodes = s.nodes;
      for (const id of top) {
        const mesh = this.builder.buildSingle(nodes, id, this.buildOptions());
        const b = mesh ? boundsOf(mesh.positions) : null;
        if (b) nodes = translateRoots(nodes, [id], 0, 0, -b.min[2]);
      }
      s.setNodes(nodes);
      return;
    }
    const b = this.getLastBuild()?.stats.bounds;
    if (!b) return toast('Kein Modell vorhanden.');
    const roots = s.nodes.filter((n) => n.parentId === null).map((n) => n.id);
    const dx = center ? -(b.min[0] + b.max[0]) / 2 : 0;
    const dy = center ? -(b.min[1] + b.max[1]) / 2 : 0;
    s.setNodes(translateRoots(s.nodes, roots, dx, dy, -b.min[2]));
  }

  /** Skaliert das gesamte Modell auf neue Außenmaße. */
  resizeModel(target: { x: number; y: number; z: number }): void {
    const b = this.getLastBuild()?.stats.bounds;
    if (!b) return;
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const f = { x: target.x / size[0], y: target.y / size[1], z: target.z / size[2] };
    if (![f.x, f.y, f.z].every((v) => Number.isFinite(v) && v > 0)) return toast('Ungültige Größe.', 'error');
    const center = { x: (b.min[0] + b.max[0]) / 2, y: (b.min[1] + b.max[1]) / 2, z: b.min[2] };
    this.store.setNodes(scaleRoots(this.store.nodes, f, center));
  }

  /**
   * Legt die angegebenen Wurzelknoten auf das Bett und reiht sie in X nebeneinander
   * (Start bei startX; null = Reihe mittig um x = 0). Gibt die neue Knotenliste zurück.
   */
  private arrangeInRow(nodes: SceneNode[], rootIds: string[], startX: number | null, gap = 10): SceneNode[] {
    const opts = this.buildOptions();
    const boxes = rootIds.map((id) => {
      const mesh = this.builder.buildSingle(nodes, id, opts);
      return mesh ? boundsOf(mesh.positions) : null;
    });
    const widths = boxes.map((b) => (b ? b.max[0] - b.min[0] : 0));
    const total = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, rootIds.length - 1);
    let cursor = startX ?? -total / 2;
    rootIds.forEach((id, i) => {
      const b = boxes[i];
      if (!b) return;
      nodes = translateRoots(nodes, [id], cursor - b.min[0], -(b.min[1] + b.max[1]) / 2, -b.min[2]);
      cursor += widths[i] + gap;
    });
    return nodes;
  }

  /**
   * Fügt erzeugte Teile (Generatoren) hinzu: jedes Teil auf das Bett gelegt und rechts neben das
   * vorhandene Modell gereiht (ohne Modell: mittig).
   */
  insertGenerated(title: string, generated: SceneNode[]): void {
    const s = this.store;
    const { nodes: valid } = validateNodes(generated, new Set(s.meshes.keys()));
    const roots = valid.filter((n) => n.parentId === null).map((n) => n.id);
    const existing = this.getLastBuild()?.stats.bounds;
    const placed = this.arrangeInRow(valid, roots, existing ? existing.max[0] + 10 : null);
    s.setNodes([...s.nodes, ...placed], { selection: roots });
    if (!existing) s.setTitle(title);
    document.dispatchEvent(new CustomEvent('fit-view'));
    toast(`„${title}“ hinzugefügt – alle Maße bleiben im Editor änderbar.`, 'success');
  }

  /**
   * Teilt das sichtbare Modell an einer achsparallelen Ebene in zwei Teile. Die Teile bleiben
   * parametrisch (Schnittmenge mit einem Halbraum-Quader), werden auf Wunsch mit der Schnittfläche
   * nach unten gelegt und bekommen Löcher für Passstifte.
   */
  cutModel(p: CutParams): boolean {
    const s = this.store;
    const b = this.getLastBuild()?.stats.bounds;
    if (!b) {
      toast('Kein Modell vorhanden.', 'error');
      return false;
    }
    const ax = { x: 0, y: 1, z: 2 }[p.axis];
    if (!(p.position > b.min[ax] + 0.5 && p.position < b.max[ax] - 0.5)) {
      toast('Die Schnittebene muss das Modell schneiden (mindestens 0,5 mm vom Rand).', 'error');
      return false;
    }
    const opts = this.buildOptions();
    const roots = s.nodes.filter((n) => n.parentId === null && n.visible).map((n) => n.id);
    const holeR = p.pinDiameter / 2 + p.clearance;
    const spots = p.pins
      ? (this.builder.withModel(s.nodes, opts, (model, wasm) => findPinSpots(wasm, model, p.axis, p.position, holeR, 2, 4)) ?? [])
      : [];
    if (p.pins && spots.length === 0) toast('Schnittfläche ist zu schmal für Passstifte – Teile ohne Stifte erzeugt.', 'info', 5000);

    const { created, partIds, pinIds } = buildCutParts(s.nodes, roots, b, spots, p);
    const remaining = removeNodes(s.nodes, roots);
    const arranged = this.arrangeInRow([...remaining, ...created], [...partIds, ...pinIds], null);
    s.setNodes(arranged, { selection: partIds });
    document.dispatchEvent(new CustomEvent('fit-view'));
    toast(`Modell in 2 Teile geteilt${spots.length ? ` mit ${spots.length} Passstift(en) Ø ${p.pinDiameter} mm` : ''}. Strg+Z macht es rückgängig.`, 'success', 5000);
    return true;
  }

  loadTemplate(id: string): void {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) return;
    this.store.loadScene(t.name, t.build());
    document.dispatchEvent(new CustomEvent('fit-view'));
    toast(`Vorlage „${t.name}“ geladen – Strg+Z macht es rückgängig.`, 'success');
  }

  // ---------- Dateien ----------

  exportStl(mode: 'all' | 'parts'): void {
    const s = this.store;
    const name = safeFilename(s.title);
    if (mode === 'all') {
      const result = this.builder.build(s.nodes, this.buildOptions());
      if (!result.mesh) return toast('Nichts zu exportieren – das Modell ist leer.', 'error');
      download(writeBinaryStl([result.mesh], s.title), `${name}.stl`, 'model/stl');
      toast(`STL exportiert (${result.stats.triangles.toLocaleString('de-DE')} Dreiecke).`, 'success');
      return;
    }
    const parts = this.builder.buildRoots(s.nodes, this.buildOptions());
    if (!parts.length) return toast('Nichts zu exportieren – das Modell ist leer.', 'error');
    parts.forEach((p, i) => {
      setTimeout(() => download(writeBinaryStl([p.mesh], p.name), `${name}_${i + 1}_${safeFilename(p.name)}.stl`, 'model/stl'), i * 250);
    });
    toast(`${parts.length} Teile werden als einzelne STL-Dateien gespeichert.`, 'success');
  }

  async importStl(): Promise<void> {
    const file = await pickFile('.stl,model/stl');
    if (!file) return;
    if (file.size > 200 * 1024 * 1024) return toast('Datei ist zu groß (max. 200 MB).', 'error');
    try {
      const tris = parseStl(await file.arrayBuffer());
      // Auf dem Bett zentrieren
      const b = boundsOf(tris)!;
      const cx = (b.min[0] + b.max[0]) / 2;
      const cy = (b.min[1] + b.max[1]) / 2;
      for (let i = 0; i < tris.length; i += 3) {
        tris[i] -= cx;
        tris[i + 1] -= cy;
        tris[i + 2] -= b.min[2];
      }
      const meshId = newId('m');
      this.store.meshes.set(meshId, tris);
      const node = makeNode({
        kind: 'shape',
        name: file.name.replace(/\.stl$/i, '').slice(0, 60) || 'Import',
        color: '#9aa4b2',
        shape: { type: 'mesh', meshId },
      });
      const nodes: SceneNode[] = [...this.store.nodes, node];
      this.store.setNodes(nodes, { selection: [node.id] });
      const check = this.builder.buildSingle(nodes, node.id, this.buildOptions());
      if (!check) toast('Das Netz ist nicht wasserdicht und kann nicht kombiniert oder exportiert werden.', 'error', 6000);
      else toast(`„${file.name}“ importiert (${(tris.length / 9).toLocaleString('de-DE')} Dreiecke).`, 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'STL konnte nicht gelesen werden.', 'error');
    }
  }

  saveProject(): void {
    const s = this.store;
    download(JSON.stringify(s.toProject(), null, 1), `${safeFilename(s.title)}.t2s.json`, 'application/json');
  }

  async openProject(): Promise<void> {
    const file = await pickFile('.json,application/json');
    if (!file) return;
    try {
      if (file.size > 300 * 1024 * 1024) throw new Error('Datei ist zu groß.');
      const { title, nodes, meshes, warnings } = Store.parseProject(JSON.parse(await file.text()));
      this.store.loadScene(title, nodes, meshes);
      document.dispatchEvent(new CustomEvent('fit-view'));
      toast(`Projekt „${title}“ geöffnet.`, 'success');
      if (warnings.length) toast(warnings.join(' '), 'info', 6000);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Projekt konnte nicht geöffnet werden.', 'error');
    }
  }

  /** Übernimmt ein KI-Ergebnis (nochmals lokal validiert). */
  applyGenerated(title: string, nodes: SceneNode[]): string[] {
    const { nodes: valid, warnings } = validateNodes(nodes, new Set(this.store.meshes.keys()));
    this.store.loadScene(title, valid);
    return warnings;
  }
}
