/**
 * Seitenpanels: Objektbaum, Eigenschaften, Druck-Check, KI-Generator, Vorlagen.
 */
import { childrenOf, OPERATION_LABELS, SHAPE_LABELS, type Operation, type SceneNode, type Shape, type Vec2 } from '../../shared/scene.ts';
import type { BuildResult } from '../geometry/build.ts';
import { TEMPLATES } from '../templates.ts';
import type { Actions } from './actions.ts';
import { clear, fmt, h, numberField, toast } from './dom.ts';
import { reparent } from './operations.ts';
import type { Store } from './store.ts';

/** Bündelt mehrere Aktualisierungen pro Frame. */
function rafDebounce(fn: () => void): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      fn();
    });
  };
}

const OP_ICON: Record<Operation, string> = { union: '∪', difference: '−', intersection: '∩' };
const SHAPE_ICON: Record<Shape['type'], string> = {
  box: '▣',
  cylinder: '◉',
  sphere: '●',
  torus: '◎',
  tube: '◌',
  polygon: '⬠',
  revolve: '⌾',
  thread: '⌇',
  mesh: '△',
};

// ---------------------------------------------------------------- Objektbaum

export function mountOutliner(host: HTMLElement, store: Store, actions: Actions, getBuild: () => BuildResult | null): () => void {
  const list = h('div', { class: 'tree', role: 'tree', 'aria-label': 'Objekte' });
  const toolbar = h(
    'div',
    { class: 'tree-tools' },
    h('button', { class: 'icon-btn', title: 'Vereinigen (Strg+G)', 'aria-label': 'Ausgewählte vereinigen', onclick: () => actions.group('union') }, '∪'),
    h('button', { class: 'icon-btn', title: 'Abziehen: zuerst gewähltes minus die anderen (Strg+Alt+G)', 'aria-label': 'Abziehen', onclick: () => actions.group('difference') }, '−'),
    h('button', { class: 'icon-btn', title: 'Schnittmenge', 'aria-label': 'Schnittmenge', onclick: () => actions.group('intersection') }, '∩'),
    h('button', { class: 'icon-btn', title: 'Gruppe auflösen (Strg+Umschalt+G)', 'aria-label': 'Gruppe auflösen', onclick: () => actions.ungroup() }, '⊟'),
    h('span', { class: 'spacer' }),
    h('button', { class: 'icon-btn', title: 'Nach oben', 'aria-label': 'Nach oben', onclick: () => actions.move(-1) }, '↑'),
    h('button', { class: 'icon-btn', title: 'Nach unten', 'aria-label': 'Nach unten', onclick: () => actions.move(1) }, '↓'),
  );
  host.append(toolbar, list);

  let dragId: string | null = null;

  const render = rafDebounce(() => {
    clear(list);
    const errors = getBuild()?.errors ?? new Map<string, string>();
    if (store.nodes.length === 0) {
      list.append(h('p', { class: 'muted small' }, 'Noch keine Objekte. Beschreibe oben eine Idee, wähle eine Vorlage oder füge Grundformen hinzu.'));
      return;
    }
    const walk = (parentId: string | null, depth: number) => {
      for (const n of childrenOf(store.nodes, parentId)) {
        const selected = store.selection.includes(n.id);
        const err = errors.get(n.id);
        const parent = n.parentId ? store.node(n.parentId) : undefined;
        const role = parent?.kind === 'group' && parent.operation === 'difference' && childrenOf(store.nodes, parent.id)[0]?.id !== n.id ? 'cut' : '';
        const row = h(
          'div',
          {
            class: `tree-row${selected ? ' selected' : ''}${n.visible ? '' : ' hidden-node'}${role ? ' is-cut' : ''}`,
            role: 'treeitem',
            'aria-selected': String(selected),
            tabIndex: 0,
            draggable: true,
            style: { paddingLeft: `${8 + depth * 16}px` },
            title: err ?? (role ? 'Wird vom ersten Objekt der Gruppe abgezogen' : ''),
            onclick: (e: MouseEvent) => (e.shiftKey || e.metaKey || e.ctrlKey ? store.toggleSelect(n.id) : store.select([n.id])),
            onkeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                store.select([n.id]);
              }
            },
            ondragstart: (e: DragEvent) => {
              dragId = n.id;
              e.dataTransfer?.setData('text/plain', n.id);
            },
            ondragover: (e: DragEvent) => {
              if (!dragId || dragId === n.id) return;
              e.preventDefault();
              row.classList.toggle('drop-into', n.kind === 'group');
              row.classList.toggle('drop-before', n.kind !== 'group');
            },
            ondragleave: () => row.classList.remove('drop-into', 'drop-before'),
            ondrop: (e: DragEvent) => {
              e.preventDefault();
              row.classList.remove('drop-into', 'drop-before');
              if (!dragId || dragId === n.id) return;
              const next = n.kind === 'group' ? reparent(store.nodes, dragId, n.id) : reparent(store.nodes, dragId, n.parentId, n.id);
              store.setNodes(next, { selection: [dragId] });
              dragId = null;
            },
          },
          h('span', { class: `tree-icon${n.kind === 'group' ? ' op' : ''}` }, n.kind === 'group' ? OP_ICON[n.operation] : SHAPE_ICON[n.shape!.type]),
          h('span', { class: 'swatch', style: { background: n.color } }),
          h('span', { class: 'tree-name' }, n.name),
          err ? h('span', { class: 'badge-error', 'aria-label': `Fehler: ${err}` }, '!') : null,
          h(
            'button',
            {
              class: 'eye',
              title: n.visible ? 'Ausblenden' : 'Einblenden',
              'aria-label': n.visible ? `${n.name} ausblenden` : `${n.name} einblenden`,
              onclick: (e: MouseEvent) => {
                e.stopPropagation();
                store.updateNode(n.id, { visible: !n.visible });
              },
            },
            n.visible ? '👁' : '◌',
          ),
        );
        list.append(row);
        if (n.kind === 'group') walk(n.id, depth + 1);
      }
    };
    walk(null, 0);
    // Ablegen in leerem Bereich → oberste Ebene
    list.append(
      h('div', {
        class: 'tree-drop-root',
        ondragover: (e: DragEvent) => dragId && e.preventDefault(),
        ondrop: (e: DragEvent) => {
          e.preventDefault();
          if (dragId) store.setNodes(reparent(store.nodes, dragId, null), { selection: [dragId] });
          dragId = null;
        },
      }),
    );
  });
  store.on('scene', render);
  store.on('selection', render);
  render();
  return render;
}

// ---------------------------------------------------------------- Eigenschaften

const PARAM_LABELS: Record<string, [string, string?, number?]> = {
  width: ['Breite (X)', 'mm', 0.5],
  depth: ['Tiefe (Y)', 'mm', 0.5],
  height: ['Höhe (Z)', 'mm', 0.5],
  rounding: ['Kantenradius', 'mm', 0.2],
  radiusBottom: ['Radius unten', 'mm', 0.5],
  radiusTop: ['Radius oben', 'mm', 0.5],
  segments: ['Segmente (0 = rund)', '', 1],
  radius: ['Radius', 'mm', 0.5],
  majorRadius: ['Ringradius', 'mm', 0.5],
  minorRadius: ['Rohrradius', 'mm', 0.2],
  outerRadius: ['Außenradius', 'mm', 0.5],
  innerRadius: ['Innenradius', 'mm', 0.5],
  twist: ['Verdrehung', '°', 5],
  scaleTop: ['Skalierung oben', '×', 0.05],
  angle: ['Drehwinkel', '°', 5],
  diameter: ['Nenndurchmesser', 'mm', 0.5],
  pitch: ['Steigung', 'mm', 0.05],
  length: ['Länge', 'mm', 1],
  tolerance: ['Spiel je Seite', 'mm', 0.05],
};

const BOOL_LABELS: Record<string, [string, string]> = {
  internal: ['Innengewinde (zum Abziehen)', 'Schneidkörper für ein Gewindeloch – in einer Abziehen-Gruppe verwenden'],
  chamfer: ['Enden anfasen', 'Fase bzw. Senkung an beiden Enden für leichteres Eindrehen'],
};

function pointsToText(points: Vec2[]): string {
  return points.map((p) => `${+p.x.toFixed(3)}; ${+p.y.toFixed(3)}`).join('\n');
}

function textToPoints(text: string): Vec2[] | null {
  const pts: Vec2[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(/[;\t]|\s+/).filter(Boolean).map((v) => Number(v.replace(',', '.')));
    if (parts.length !== 2 || !parts.every(Number.isFinite)) return null;
    pts.push({ x: parts[0], y: parts[1] });
  }
  return pts.length >= 3 ? pts : null;
}

export function mountProperties(host: HTMLElement, store: Store, actions: Actions, getBuild: () => BuildResult | null): () => void {
  const render = rafDebounce(() => {
    // Während des Tippens nicht neu aufbauen (Fokus würde verloren gehen)
    const active = document.activeElement;
    if (active && host.contains(active) && (active as HTMLElement).dataset.keep === '1') return;
    clear(host);
    const n = store.primary;
    if (!n) {
      host.append(
        h('p', { class: 'muted small' }, store.nodes.length ? 'Objekt anklicken, um es zu bearbeiten. Doppelklick wählt die einzelne Grundform; Umschalt-Klick wählt mehrere.' : 'Noch nichts ausgewählt.'),
      );
      return;
    }
    if (store.selection.length > 1) host.append(h('p', { class: 'muted small' }, `${store.selection.length} Objekte gewählt – Eigenschaften des zuletzt gewählten:`));

    const update = (patch: Partial<SceneNode>, key: string) => store.updateNode(n.id, patch, key);

    const nameInput = h('input', { type: 'text', value: n.name, 'aria-label': 'Name', maxLength: 80 });
    nameInput.addEventListener('change', () => update({ name: nameInput.value.trim() || n.name }, 'name'));
    const colorInput = h('input', { type: 'color', value: n.color, 'aria-label': 'Farbe' });
    colorInput.addEventListener('change', () => update({ color: colorInput.value }, 'color'));

    host.append(
      h('div', { class: 'prop-head' }, nameInput, colorInput),
      h('div', { class: 'muted small' }, n.kind === 'group' ? `Gruppe · ${OPERATION_LABELS[n.operation]}` : SHAPE_LABELS[n.shape!.type]),
    );
    const err = getBuild()?.errors.get(n.id);
    if (err) host.append(h('div', { class: 'alert alert-error' }, err));

    if (n.kind === 'group') {
      const select = h('select', { 'aria-label': 'Verknüpfung' }, ...(['union', 'difference', 'intersection'] as Operation[]).map((op) => h('option', { value: op, selected: op === n.operation }, OPERATION_LABELS[op])));
      select.addEventListener('change', () => update({ operation: select.value as Operation }, 'op'));
      host.append(h('h4', {}, 'Verknüpfung'), h('label', { class: 'field wide' }, select));
    } else if (n.shape && n.shape.type !== 'mesh') {
      const shape = n.shape;
      const section = h('div', { class: 'grid2' });
      host.append(h('h4', {}, 'Maße'), section);
      for (const [key, value] of Object.entries(shape)) {
        if (typeof value === 'boolean') {
          const [label, title] = BOOL_LABELS[key] ?? [key, ''];
          section.append(
            h(
              'label',
              { class: 'check wide', title },
              h('input', { type: 'checkbox', checked: value, onchange: () => update({ shape: { ...shape, [key]: !value } as Shape }, `shape.${key}`) }),
              label,
            ),
          );
          continue;
        }
        if (typeof value !== 'number') continue;
        const [label, unit, step] = PARAM_LABELS[key] ?? [key, '', 1];
        section.append(
          numberField({
            label,
            unit,
            step,
            value,
            onChange: (v) => update({ shape: { ...shape, [key]: v } as Shape }, `shape.${key}`),
          }),
        );
      }
      if (shape.type === 'polygon' || shape.type === 'revolve') {
        const pts = shape.type === 'polygon' ? shape.points : shape.profile;
        const area = h('textarea', { rows: 6, class: 'mono', 'aria-label': 'Punkte', dataset: { keep: '1' } }, pointsToText(pts));
        const apply = h('button', {
          class: 'btn small',
          onclick: () => {
            const parsed = textToPoints(area.value);
            if (!parsed) return toast('Je Zeile „x; y“ – mindestens 3 Punkte.', 'error');
            area.blur();
            update({ shape: shape.type === 'polygon' ? { ...shape, points: parsed } : { ...shape, profile: parsed } }, 'points');
          },
        }, 'Punkte übernehmen');
        host.append(h('h4', {}, shape.type === 'polygon' ? 'Umriss (x; y je Zeile)' : 'Profil (Radius; Höhe je Zeile)'), area, apply);
      }
    }

    const vec = (title: string, key: 'position' | 'rotation' | 'scale', unit: string, step: number) => {
      const row = h('div', { class: 'grid3' });
      for (const axis of ['x', 'y', 'z'] as const) {
        row.append(
          numberField({
            label: axis.toUpperCase(),
            unit,
            step,
            value: n[key][axis],
            onChange: (v) => update({ [key]: { ...n[key], [axis]: v } } as Partial<SceneNode>, `${key}.${axis}`),
          }),
        );
      }
      host.append(h('h4', {}, title), row);
    };
    vec('Position', 'position', 'mm', 1);
    vec('Drehung', 'rotation', '°', 15);
    vec('Skalierung', 'scale', '×', 0.1);

    host.append(
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn small', onclick: () => actions.duplicate(), title: 'Strg+D' }, 'Duplizieren'),
        h('button', { class: 'btn small', onclick: () => actions.dropToBed(), title: 'Unterkante auf z = 0' }, 'Auf Bett absetzen'),
        h('button', { class: 'btn small danger', onclick: () => actions.remove(), title: 'Entf' }, 'Löschen'),
      ),
      h(
        'div',
        { class: 'btn-row' },
        h('span', { class: 'muted small' }, 'Spiegeln:'),
        ...(['x', 'y', 'z'] as const).map((a) => h('button', { class: 'btn small', onclick: () => actions.mirror(a) }, a.toUpperCase())),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: n.visible, onchange: () => update({ visible: !n.visible }, 'visible') }), 'sichtbar'),
      ),
    );
  });
  store.on('selection', render);
  store.on('scene', render);
  render();
  return render;
}

// ---------------------------------------------------------------- Druck-Check

export function mountPrintCheck(host: HTMLElement, store: Store, actions: Actions, getBuild: () => BuildResult | null): () => void {
  const render = () => {
    const active = document.activeElement;
    if (active && host.contains(active) && active.tagName === 'INPUT') return;
    clear(host);
    const build = getBuild();
    const stats = build?.stats;
    if (!stats || !stats.bounds) {
      host.append(h('p', { class: 'muted small' }, 'Kein druckbares Modell.'));
      if (build?.errors.size) host.append(h('div', { class: 'alert alert-error' }, `${build.errors.size} Objekt(e) mit Fehlern – siehe Objektliste.`));
      return;
    }
    const b = stats.bounds;
    const size = { x: b.max[0] - b.min[0], y: b.max[1] - b.min[1], z: b.max[2] - b.min[2] };
    const volumeCm3 = stats.volume / 1000;
    const bed = store.settings.bed;

    const issues: { kind: 'error' | 'warn' | 'ok'; text: string }[] = [];
    if (b.min[2] < -0.05) issues.push({ kind: 'error', text: `Ragt ${fmt(-b.min[2], 2)} mm unter das Druckbett.` });
    else if (b.min[2] > 0.05) issues.push({ kind: 'warn', text: `Schwebt ${fmt(b.min[2], 2)} mm über dem Druckbett.` });
    if (size.x > bed.x || size.y > bed.y || size.z > bed.z) issues.push({ kind: 'error', text: `Größer als der Bauraum (${bed.x} × ${bed.y} × ${bed.z} mm).` });
    else if (b.min[0] < -bed.x / 2 || b.max[0] > bed.x / 2 || b.min[1] < -bed.y / 2 || b.max[1] > bed.y / 2) issues.push({ kind: 'warn', text: 'Liegt teilweise außerhalb des Druckbetts – zentrieren.' });
    if (stats.parts > 1) issues.push({ kind: 'warn', text: `${stats.parts} getrennte Teile – prüfen, ob gewollt.` });
    if (build.errors.size) issues.push({ kind: 'error', text: `${build.errors.size} Objekt(e) mit Fehlern werden ignoriert.` });
    if (issues.length === 0) issues.push({ kind: 'ok', text: 'Geschlossen (wasserdicht) und druckbereit.' });

    const sizeInputs = (['x', 'y', 'z'] as const).map((axis) =>
      h('input', { type: 'number', step: '0.5', min: '0.1', value: size[axis].toFixed(2), 'aria-label': `Größe ${axis.toUpperCase()}` }),
    );
    const lock = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Proportional' });
    sizeInputs.forEach((input, i) =>
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (!(v > 0)) return;
        const axis = (['x', 'y', 'z'] as const)[i];
        const f = v / size[axis];
        const target = lock.checked ? { x: size.x * f, y: size.y * f, z: size.z * f } : { ...size, [axis]: v };
        input.blur();
        actions.resizeModel(target);
      }),
    );

    host.append(
      h(
        'dl',
        { class: 'stats' },
        h('dt', {}, 'Größe'),
        h('dd', {}, `${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)} mm`),
        h('dt', {}, 'Volumen'),
        h('dd', {}, `${fmt(volumeCm3, 2)} cm³`),
        h('dt', {}, 'Gewicht (massiv)'),
        h('dd', {}, `≈ ${fmt(volumeCm3 * store.settings.density, 1)} g`),
        h('dt', {}, 'Dreiecke'),
        h('dd', {}, stats.triangles.toLocaleString('de-DE')),
      ),
      h('ul', { class: 'issues' }, ...issues.map((i) => h('li', { class: `issue-${i.kind}` }, i.text))),
      h('h4', {}, 'Gesamtgröße ändern (mm)'),
      h('div', { class: 'size-row' }, ...sizeInputs, h('label', { class: 'check', title: 'Proportional skalieren' }, lock, '🔗')),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn small', onclick: () => actions.dropToBed(true) }, 'Auf Bett legen & zentrieren'),
        h(
          'button',
          {
            class: `btn small${store.settings.showOverhangs ? ' active' : ''}`,
            'aria-pressed': String(store.settings.showOverhangs),
            onclick: () => store.updateSettings({ showOverhangs: !store.settings.showOverhangs }),
          },
          'Überhänge zeigen',
        ),
        h('button', { class: 'btn small', 'data-action': 'cut', title: 'Modell in zwei Teile schneiden, z. B. wenn es zu groß für das Druckbett ist' }, '✂ Modell teilen'),
      ),
    );
  };
  store.on('settings', render);
  render();
  return render;
}

// ---------------------------------------------------------------- KI-Generator

interface GenerationEntry {
  prompt: string;
  title: string;
  nodes: SceneNode[];
  at: Date;
}

const EXAMPLES = [
  'Handyständer für ein iPhone 15 mit Ladekabel-Durchführung',
  'Wandhaken für Kopfhörer mit zwei Schraubenlöchern (4 mm)',
  'Untersetzer-Set: runder Untersetzer 100 mm mit Wabenmuster',
  'Organizer für den Schreibtisch mit 3 Fächern und Stiftehalter',
  'Ersatz-Drehknopf, 30 mm, für 6-mm-D-Welle',
];

export function mountAiPanel(host: HTMLElement, store: Store, actions: Actions): void {
  const history: GenerationEntry[] = [];
  let image: { mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'; data: string; url: string } | null = null;
  let controller: AbortController | null = null;

  const prompt = h('textarea', {
    rows: 4,
    placeholder: 'Beschreibe dein Objekt … z. B. „Kabelhalter für den Schreibtischrand, 25 mm Plattenstärke, für 5 Kabel“',
    'aria-label': 'Beschreibung des Modells',
    maxLength: 4000,
  });
  const imagePreview = h('div', { class: 'image-preview' });
  const status = h('div', { class: 'ai-status', role: 'status', 'aria-live': 'polite' });
  const result = h('div', { class: 'ai-result' });
  const historyList = h('div', { class: 'gen-history' });

  const btnCreate = h('button', { class: 'btn primary', onclick: () => run('create') }, '✨ Neu erzeugen');
  const btnModify = h('button', { class: 'btn', onclick: () => run('modify'), title: 'Ändert das aktuelle Modell gemäß der Beschreibung' }, '✎ Aktuelles ändern');
  const btnImage = h('button', { class: 'btn small ghost', onclick: () => pickImage(), title: 'Skizze oder Foto als Vorlage' }, '🖼 Bild');
  const btnCancel = h('button', { class: 'btn small danger', onclick: () => controller?.abort(), hidden: true }, 'Abbrechen');

  const renderImage = () => {
    clear(imagePreview);
    if (!image) return;
    imagePreview.append(
      h('img', { src: image.url, alt: 'Referenzbild' }),
      h('button', { class: 'icon-btn', 'aria-label': 'Bild entfernen', onclick: () => ((image = null), renderImage()) }, '×'),
    );
  };

  const loadImage = async (file: File) => {
    const types = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
    if (!types.includes(file.type as (typeof types)[number])) return toast('Bitte PNG, JPEG, WebP oder GIF verwenden.', 'error');
    if (file.size > 5 * 1024 * 1024) return toast('Bild ist zu groß (max. 5 MB).', 'error');
    const url = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
    image = { mediaType: file.type as (typeof types)[number], data: url.slice(url.indexOf(',') + 1), url };
    renderImage();
  };

  const pickImage = () => {
    const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif' });
    input.addEventListener('change', () => input.files?.[0] && loadImage(input.files[0]));
    input.click();
  };

  prompt.addEventListener('dragover', (e) => e.preventDefault());
  prompt.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file?.type.startsWith('image/')) {
      e.preventDefault();
      loadImage(file);
    }
  });
  prompt.addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (file) {
      e.preventDefault();
      loadImage(file);
    }
  });
  prompt.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      run(store.nodes.length && e.shiftKey ? 'modify' : 'create');
    }
  });

  const renderHistory = () => {
    clear(historyList);
    if (!history.length) return;
    historyList.append(h('h4', {}, 'Erzeugte Versionen'));
    history.forEach((entry, i) =>
      historyList.append(
        h(
          'button',
          {
            class: 'gen-entry',
            title: entry.prompt,
            onclick: () => {
              store.loadScene(entry.title, structuredClone(entry.nodes));
              toast(`Version ${i + 1} wiederhergestellt.`);
            },
          },
          h('strong', {}, `${i + 1}. ${entry.title}`),
          h('span', { class: 'muted small' }, `${entry.at.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · ${entry.prompt.slice(0, 50)}`),
        ),
      ),
    );
  };

  const setBusy = (busy: boolean) => {
    btnCreate.disabled = busy;
    btnModify.disabled = busy || store.nodes.length === 0;
    btnImage.disabled = busy;
    prompt.disabled = busy;
    btnCancel.hidden = !busy;
    host.classList.toggle('busy', busy);
  };

  async function run(mode: 'create' | 'modify') {
    const text = prompt.value.trim();
    if (!text) {
      prompt.focus();
      return toast('Bitte zuerst beschreiben, was erzeugt werden soll.');
    }
    if (mode === 'modify' && store.nodes.length === 0) mode = 'create';
    controller = new AbortController();
    setBusy(true);
    clear(result);
    const started = Date.now();
    const tick = setInterval(() => {
      status.textContent = `${mode === 'create' ? 'Modell wird entworfen' : 'Modell wird geändert'} … ${Math.round((Date.now() - started) / 1000)} s`;
    }, 500);
    status.textContent = 'Anfrage wird gesendet …';
    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          prompt: text,
          mode,
          scene: mode === 'modify' ? { title: store.title, nodes: store.nodes } : null,
          image: image ? { mediaType: image.mediaType, data: image.data } : null,
        }),
      });
      const data = await res.json().catch(() => ({ error: `Serverfehler (${res.status}).` }));
      if (!res.ok) throw new Error(data.error ?? `Fehler ${res.status}`);
      const warnings = actions.applyGenerated(data.title, data.nodes);
      history.push({ prompt: text, title: data.title, nodes: structuredClone(store.nodes), at: new Date() });
      renderHistory();
      status.textContent = `Fertig in ${Math.round((Date.now() - started) / 1000)} s.`;
      const allWarnings: string[] = [...(data.warnings ?? []), ...warnings];
      result.append(h('p', {}, data.summary));
      if (data.notes) result.append(h('p', { class: 'muted small' }, `💡 ${data.notes}`));
      if (allWarnings.length) result.append(h('p', { class: 'alert alert-warn small' }, allWarnings.join(' ')));
      if (mode === 'create') prompt.value = '';
      prompt.placeholder = 'Änderungswunsch … z. B. „Mach es 20 % größer und füge zwei Schraubenlöcher hinzu“';
      document.dispatchEvent(new CustomEvent('fit-view'));
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        status.textContent = 'Abgebrochen.';
      } else {
        status.textContent = '';
        result.append(h('div', { class: 'alert alert-error' }, err instanceof Error ? err.message : 'Unbekannter Fehler.'));
      }
    } finally {
      clearInterval(tick);
      controller = null;
      setBusy(false);
    }
  }

  host.append(
    prompt,
    imagePreview,
    h('div', { class: 'btn-row' }, btnCreate, btnModify),
    h('div', { class: 'btn-row' }, btnImage, btnCancel, h('span', { class: 'muted small hint' }, 'Strg+Enter = erzeugen')),
    status,
    result,
    h(
      'details',
      { class: 'examples' },
      h('summary', {}, 'Beispiele'),
      ...EXAMPLES.map((ex) => h('button', { class: 'chip', onclick: () => ((prompt.value = ex), prompt.focus()) }, ex)),
    ),
    historyList,
  );
  store.on('scene', () => {
    btnModify.disabled = Boolean(controller) || store.nodes.length === 0;
  });
  setBusy(false);
}

// ---------------------------------------------------------------- Vorlagen

export function mountTemplates(host: HTMLElement, actions: Actions): void {
  host.append(
    h(
      'div',
      { class: 'template-grid' },
      ...TEMPLATES.map((t) =>
        h('button', { class: 'template', onclick: () => actions.loadTemplate(t.id), title: t.description }, h('strong', {}, t.name), h('span', { class: 'muted small' }, t.description)),
      ),
    ),
  );
}
