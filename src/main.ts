import './styles.css';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import { Matrix4 } from 'three';
import { SHAPE_LABELS, type SceneNode, type ShapeType } from '../shared/scene.ts';
import { SceneBuilder, type BuildResult } from './geometry/build.ts';
import { loadManifold } from './geometry/manifold.ts';
import { decompose, parentWorldMatrix, worldMatrix } from './geometry/transform.ts';
import { Actions } from './editor/actions.ts';
import { download, fmt, h, safeFilename, toast } from './editor/dom.ts';
import { mountAiPanel, mountOutliner, mountPrintCheck, mountProperties, mountTemplates } from './editor/panels.ts';
import { Store } from './editor/store.ts';
import { mountDesktopSettings } from './desktop.ts';
import { mountSlicer } from './editor/slicerPanel.ts';
import { mountGenerators } from './editor/generatorPanel.ts';
import { mountViewTools } from './editor/viewTools.ts';
import { Viewport, type GizmoMode, type ViewName } from './editor/viewport.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

async function main(): Promise<void> {
  const status = $('#statusbar');
  status.textContent = 'Geometrie-Engine wird geladen …';
  const wasm = await loadManifold(wasmUrl);
  const builder = new SceneBuilder(wasm);
  const store = new Store();
  const restored = store.restoreLocal();

  let lastBuild: BuildResult | null = null;
  const actions = new Actions(store, builder, () => lastBuild);

  // ---------- 3D-Ansicht ----------
  const viewport = new Viewport($('#viewport'), store.settings, {
    onPick(nodeId, { additive, deep }) {
      if (!nodeId) {
        if (!additive) store.select([]);
        return;
      }
      // Pfad von der obersten Ebene bis zur Grundform
      const path: string[] = [];
      let cur: SceneNode | undefined = store.node(nodeId);
      while (cur) {
        path.unshift(cur.id);
        cur = cur.parentId ? store.node(cur.parentId) : undefined;
      }
      let target = path[0];
      if (deep) target = path[path.length - 1];
      else {
        const idx = store.primary ? path.indexOf(store.primary.id) : -1;
        if (idx >= 0 && idx < path.length - 1) target = path[idx + 1];
        else if (idx === path.length - 1) target = path[idx];
      }
      if (additive) store.toggleSelect(target);
      else store.select([target]);
    },
    onDragStart: () => store.beginTransient(),
    onDrag(world: Matrix4) {
      const n = store.primary;
      if (!n) return;
      const local = parentWorldMatrix(store.nodes, n).invert().multiply(world);
      const t = decompose(local);
      store.updateTransient(store.nodes.map((x) => (x.id === n.id ? { ...x, ...t } : x)));
    },
    onDragEnd: () => store.commitTransient(),
  });

  // ---------- Neuberechnung ----------
  let buildPending = false;
  let fitAfterBuild = restored;
  const refreshOutliner = mountOutliner($('#outliner'), store, actions, () => lastBuild);
  const refreshProps = mountProperties($('#properties'), store, actions, () => lastBuild);
  const refreshPrint = mountPrintCheck($('#printcheck'), store, actions, () => lastBuild);
  mountSlicer($('#slicer'), store, viewport, () => lastBuild, wasmUrl);
  mountAiPanel($('#ai'), store, actions);
  mountTemplates($('#templates'), actions);
  mountGenerators($('#generators'), actions);
  const viewTools = mountViewTools($('.viewport-wrap'), viewport, store, actions);

  const updateSelectionVisuals = () => {
    const n = store.primary;
    viewport.attachGizmo(n ? worldMatrix(store.nodes, n.id) : null);
    viewport.setGhost(n ? builder.buildSingle(store.nodes, n.id, actions.buildOptions()) : null);
  };

  const rebuild = () => {
    buildPending = false;
    const t0 = performance.now();
    lastBuild = builder.build(store.nodes, actions.buildOptions());
    const ms = performance.now() - t0;
    viewport.setModel(lastBuild.mesh, store.nodes);
    updateSelectionVisuals();
    refreshPrint();
    refreshOutliner();
    refreshProps();
    $('#empty-hint').hidden = store.nodes.length > 0;
    const s = lastBuild.stats;
    status.textContent = s.bounds
      ? `${store.nodes.length} Objekte · ${s.triangles.toLocaleString('de-DE')} Dreiecke · berechnet in ${fmt(ms, 0)} ms`
      : store.nodes.length
        ? 'Kein sichtbares Volumen.'
        : 'Bereit.';
    if (fitAfterBuild) {
      fitAfterBuild = false;
      viewport.setView('iso');
    }
  };
  const scheduleBuild = () => {
    if (buildPending) return;
    buildPending = true;
    requestAnimationFrame(rebuild);
  };

  store.on('scene', scheduleBuild);
  store.on('selection', () => {
    if (!viewport.isDragging) updateSelectionVisuals();
  });
  document.addEventListener('fit-view', () => {
    fitAfterBuild = true;
    scheduleBuild();
  });

  // ---------- Kopfzeile ----------
  const title = $<HTMLInputElement>('#title');
  const syncTitle = () => {
    title.value = store.title;
    document.title = `${store.title} · FormForge`;
  };
  title.addEventListener('change', () => store.setTitle(title.value));
  title.addEventListener('keydown', (e) => e.key === 'Enter' && title.blur());
  store.on('title', syncTitle);
  syncTitle();

  const undoBtn = $<HTMLButtonElement>('[data-action="undo"]');
  const redoBtn = $<HTMLButtonElement>('[data-action="redo"]');
  const syncHistory = () => {
    undoBtn.disabled = !store.canUndo;
    redoBtn.disabled = !store.canRedo;
  };
  store.on('history', syncHistory);
  syncHistory();

  // ---------- Werkzeuge ----------
  let space: 'world' | 'local' = 'world';
  const setMode = (mode: GizmoMode) => {
    viewport.setGizmoMode(mode);
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
      b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    });
  };
  const toggleSpace = () => {
    space = space === 'world' ? 'local' : 'world';
    viewport.setGizmoSpace(space);
    $('[data-action="space"]').textContent = space === 'world' ? 'Welt' : 'Lokal';
  };

  const addMenu = $('#add-menu');
  (['box', 'cylinder', 'sphere', 'torus', 'tube', 'polygon', 'revolve', 'thread'] as Exclude<ShapeType, 'mesh'>[]).forEach((type) =>
    addMenu.append(
      h('button', {
        onclick: () => {
          actions.addShape(type);
          (addMenu.closest('details') as HTMLDetailsElement).open = false;
        },
      }, SHAPE_LABELS[type]),
    ),
  );

  const settingsDialog = $<HTMLDialogElement>('#settings-dialog');
  const openSettings = () => {
    const f = settingsDialog.querySelector('form')!;
    const s = store.settings;
    (f.elements.namedItem('bedX') as HTMLInputElement).value = String(s.bed.x);
    (f.elements.namedItem('bedY') as HTMLInputElement).value = String(s.bed.y);
    (f.elements.namedItem('bedZ') as HTMLInputElement).value = String(s.bed.z);
    (f.elements.namedItem('quality') as HTMLSelectElement).value = s.quality;
    (f.elements.namedItem('density') as HTMLInputElement).value = String(s.density);
    (f.elements.namedItem('overhang') as HTMLInputElement).value = String(s.overhangAngle);
    (f.elements.namedItem('snap') as HTMLInputElement).value = String(s.snap || 1);
    refreshDesktopSettings();
    settingsDialog.showModal();
  };
  const refreshDesktopSettings = mountDesktopSettings(settingsDialog, openSettings);
  settingsDialog.addEventListener('close', () => {
    if (settingsDialog.returnValue !== 'ok') return;
    const f = settingsDialog.querySelector('form')!;
    const num = (name: string, lo: number, hi: number, fallback: number) => {
      const v = Number((f.elements.namedItem(name) as HTMLInputElement).value);
      return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
    };
    const s = store.settings;
    store.updateSettings({
      bed: { x: num('bedX', 10, 2000, s.bed.x), y: num('bedY', 10, 2000, s.bed.y), z: num('bedZ', 10, 2000, s.bed.z) },
      quality: (f.elements.namedItem('quality') as HTMLSelectElement).value as typeof s.quality,
      density: num('density', 0.1, 20, s.density),
      overhangAngle: num('overhang', 10, 85, s.overhangAngle),
      snap: s.snap > 0 ? num('snap', 0.1, 50, s.snap) : 0,
    });
  });

  let prevSettings = JSON.stringify(store.settings);
  store.on('settings', () => {
    const prev = JSON.parse(prevSettings) as typeof store.settings;
    prevSettings = JSON.stringify(store.settings);
    viewport.applySettings(store.settings, JSON.stringify(prev.bed) !== JSON.stringify(store.settings.bed));
    $('[data-action="snap"]').classList.toggle('active', store.settings.snap > 0);
    $('[data-action="edges"]').classList.toggle('active', store.settings.showEdges);
    scheduleBuild();
  });
  $('[data-action="snap"]').classList.toggle('active', store.settings.snap > 0);
  $('[data-action="edges"]').classList.toggle('active', store.settings.showEdges);

  let lastSnap = store.settings.snap || 1;
  const handlers: Record<string, () => void> = {
    new: () => {
      store.newProject();
      toast('Neues Projekt – Strg+Z holt das alte zurück.');
    },
    open: () => void actions.openProject(),
    save: () => actions.saveProject(),
    import: () => void actions.importStl(),
    undo: () => store.undo(),
    redo: () => store.redo(),
    settings: openSettings,
    export: () => actions.exportStl('all'),
    'export-parts': () => actions.exportStl('parts'),
    screenshot: () => download(dataUrlToBlob(viewport.screenshot()), `${safeFilename(store.title)}.png`, 'image/png'),
    space: toggleSpace,
    snap: () => {
      if (store.settings.snap > 0) lastSnap = store.settings.snap;
      store.updateSettings({ snap: store.settings.snap > 0 ? 0 : lastSnap });
    },
    edges: () => store.updateSettings({ showEdges: !store.settings.showEdges }),
    section: () => viewTools.toggleSection(),
    measure: () => viewTools.toggleMeasure(),
    cut: () => viewTools.openCut(),
  };
  document.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-mode],[data-view]');
    if (!target) return;
    if (target.dataset.action) handlers[target.dataset.action]?.();
    if (target.dataset.mode) setMode(target.dataset.mode as GizmoMode);
    if (target.dataset.view) viewport.setView(target.dataset.view as ViewName);
    const menu = target.closest('details.menu') as HTMLDetailsElement | null;
    if (menu && target.tagName === 'BUTTON') menu.open = false;
  });
  // Menüs bei Klick außerhalb schließen
  document.addEventListener('pointerdown', (e) => {
    document.querySelectorAll<HTMLDetailsElement>('details.menu[open]').forEach((d) => {
      if (!d.contains(e.target as Node)) d.open = false;
    });
  });

  // ---------- Tastatur ----------
  document.addEventListener('keydown', (e) => {
    const el = e.target instanceof Element ? e.target : document.body;
    const typing = el.closest('input, textarea, select, dialog[open], [contenteditable="true"]');
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 's') {
      e.preventDefault();
      actions.saveProject();
      return;
    }
    if (mod && key === 'e') {
      e.preventDefault();
      actions.exportStl('all');
      return;
    }
    if (key === 'escape' && !el.closest('dialog[open]:modal') && viewTools.escape()) {
      e.preventDefault();
      return;
    }
    if (typing) return;
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
    } else if (mod && key === 'y') {
      e.preventDefault();
      store.redo();
    } else if (mod && key === 'd') {
      e.preventDefault();
      actions.duplicate();
    } else if (mod && key === 'g') {
      e.preventDefault();
      if (e.shiftKey) actions.ungroup();
      else actions.group(e.altKey ? 'difference' : 'union');
    } else if (mod && key === 'a') {
      e.preventDefault();
      store.select(store.nodes.filter((n) => n.parentId === null).map((n) => n.id));
    } else if (mod) {
      return;
    } else if (key === 'delete' || key === 'backspace') {
      e.preventDefault();
      actions.remove();
    } else if (key === 'escape') {
      store.select([]);
    } else if (key === 'w') setMode('translate');
    else if (key === 'e') setMode('rotate');
    else if (key === 'r') setMode('scale');
    else if (key === 'q') toggleSpace();
    else if (key === 'b') actions.dropToBed();
    else if (key === 's') viewTools.toggleSection();
    else if (key === 'm') viewTools.toggleMeasure();
    else if (key === 'f') viewport.setView('iso');
    else if (key === '0') viewport.setView('iso');
    else if (key === '7') viewport.setView('top');
    else if (key === '1') viewport.setView('front');
    else if (key === '3') viewport.setView('right');
  });

  rebuild();
  if (!restored) viewport.setView('iso');
  if (restored) toast('Letzter Stand wiederhergestellt.');
}

function dataUrlToBlob(url: string): Blob {
  const [head, data] = url.split(',');
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: head.slice(5, head.indexOf(';')) });
}

main().catch((err) => {
  console.error(err);
  const s = document.querySelector('#statusbar');
  if (s) s.textContent = 'Start fehlgeschlagen: ' + (err instanceof Error ? err.message : String(err));
  toast('Die Geometrie-Engine konnte nicht geladen werden. Bitte Seite neu laden.', 'error', 10000);
});
