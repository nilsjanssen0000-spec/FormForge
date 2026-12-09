/**
 * Panel „Slicer · G-Code“: Einstellungen, Slicen im Hintergrund, Ergebnis, Vorschau und Speichern.
 */
import type { BuildResult } from '../geometry/build.ts';
import { CancelledError, SlicerClient } from '../slicer/client.ts';
import { printCost } from '../slicer/cost.ts';
import { PATH_TYPES } from '../slicer/gcode.ts';
import type { SliceOutcome } from '../slicer/protocol.ts';
import {
  MATERIALS,
  PRINTERS,
  normalizeSlicerSettings,
  type Adhesion,
  type InfillPattern,
  type MaterialId,
  type PrinterId,
  type SlicerSettings,
  type SupportMode,
} from '../slicer/settings.ts';
import { clear, download, fmt, h, safeFilename, toast } from './dom.ts';
import { openPrinterSettings, sendToPrinter } from './printerPanel.ts';
import type { Store } from './store.ts';
import { TOOLPATH_COLORS, type Viewport } from './viewport.ts';

const TYPE_LABELS: Record<(typeof PATH_TYPES)[number], string> = {
  'wall-outer': 'Außenwand',
  'wall-inner': 'Innenwand',
  skin: 'Boden/Deckel',
  infill: 'Füllung',
  skirt: 'Skirt/Brim',
  support: 'Stützen',
  ironing: 'Glätten',
};

const LAYER_HEIGHTS: [number, string][] = [
  [0.12, '0,12 mm (fein)'],
  [0.16, '0,16 mm'],
  [0.2, '0,20 mm (Standard)'],
  [0.24, '0,24 mm'],
  [0.28, '0,28 mm (schnell)'],
];

export function formatDuration(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(min / 60);
  return hours > 0 ? `${hours} h ${String(min % 60).padStart(2, '0')} min` : `${min} min`;
}

interface FieldDef<K extends keyof SlicerSettings> {
  key: K;
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
}

export function mountSlicer(
  host: HTMLElement,
  store: Store,
  viewport: Viewport,
  getBuild: () => BuildResult | null,
  wasmUrl: string,
): void {
  const client = new SlicerClient();
  let result: SliceOutcome | null = null;
  let staleReason = '';

  const settings = () => normalizeSlicerSettings(store.settings.slicer);
  const update = (patch: Partial<SlicerSettings>) => {
    store.updateSettings({ slicer: normalizeSlicerSettings({ ...settings(), ...patch }) });
    invalidate('Einstellungen geändert – bitte neu slicen.');
    syncForm();
  };

  // Druckbett an das gewählte Druckerprofil angleichen.
  const syncBed = () => {
    const bed = PRINTERS[settings().printer].bed;
    const cur = store.settings.bed;
    if (bed && (bed.x !== cur.x || bed.y !== cur.y || bed.z !== cur.z)) store.updateSettings({ bed: { ...bed } });
  };
  syncBed();

  // ---------- Formular ----------
  const inputs = new Map<keyof SlicerSettings, HTMLInputElement | HTMLSelectElement>();

  const checkbox = <K extends keyof SlicerSettings>(key: K, label: string, title: string, onChange?: (on: boolean) => void) => {
    const el = h('input', { type: 'checkbox', 'aria-label': label });
    el.addEventListener('change', () => {
      update({ [key]: el.checked } as Partial<SlicerSettings>);
      onChange?.(el.checked);
    });
    inputs.set(key, el);
    return h('label', { class: 'check', title }, el, label);
  };

  const select = <K extends keyof SlicerSettings>(key: K, label: string, options: [string, string][], onChange: (v: string) => void) => {
    const el = h('select', { 'aria-label': label }, ...options.map(([v, text]) => h('option', { value: v }, text)));
    el.addEventListener('change', () => onChange(el.value));
    inputs.set(key, el);
    return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), el);
  };

  const number = <K extends keyof SlicerSettings>(def: FieldDef<K>) => {
    const el = h('input', {
      type: 'number',
      step: String(def.step ?? 1),
      min: def.min !== undefined ? String(def.min) : undefined,
      max: def.max !== undefined ? String(def.max) : undefined,
      'aria-label': def.label,
    });
    el.addEventListener('change', () => {
      const v = Number(el.value.replace(',', '.'));
      if (el.value.trim() === '' || !Number.isFinite(v)) {
        syncForm();
        return;
      }
      update({ [def.key]: v } as Partial<SlicerSettings>);
    });
    inputs.set(def.key, el);
    return h(
      'label',
      { class: 'field' },
      h('span', { class: 'field-label' }, def.label),
      el,
      def.unit ? h('span', { class: 'unit' }, def.unit) : null,
    );
  };

  const shells = h('input', { type: 'number', min: '0', max: '20', step: '1', 'aria-label': 'Boden- und Deckschichten' });
  shells.addEventListener('change', () => {
    const v = Math.round(Number(shells.value));
    if (Number.isFinite(v)) update({ topLayers: v, bottomLayers: v });
    else syncForm();
  });

  const form = h(
    'div',
    { class: 'slicer-form' },
    select('printer', 'Drucker', Object.entries(PRINTERS).map(([id, p]) => [id, p.name]), (v) => {
      const p = PRINTERS[v as PrinterId];
      update({ printer: v as PrinterId, retractLength: p.retractLength, retractSpeed: p.retractSpeed });
      syncBed();
    }),
    h(
      'div',
      { class: 'grid2' },
      select('material', 'Material', Object.entries(MATERIALS).map(([id, m]) => [id, m.name]), (v) => {
        const m = MATERIALS[v as MaterialId];
        update({ material: v as MaterialId, nozzleTemp: m.nozzleTemp, bedTemp: m.bedTemp, fan: m.fan });
        store.updateSettings({ density: m.density });
      }),
      select('layerHeight', 'Schichthöhe', LAYER_HEIGHTS.map(([v, t]) => [String(v), t]), (v) => update({ layerHeight: Number(v), firstLayerHeight: Math.max(0.2, Number(v)) })),
      number({ key: 'infillDensity', label: 'Füllung', unit: '%', min: 0, max: 100, step: 5 }),
      select('infillPattern', 'Muster', [
        ['grid', 'Gitter'],
        ['lines', 'Linien'],
        ['triangles', 'Dreiecke'],
      ], (v) => update({ infillPattern: v as InfillPattern })),
      number({ key: 'walls', label: 'Wände', min: 1, max: 10 }),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Boden/Deckel'), shells, h('span', { class: 'unit' }, 'Schichten')),
    ),
    h(
      'div',
      { class: 'grid2' },
      select('adhesion', 'Haftung', [
        ['skirt', 'Skirt (Umrandung)'],
        ['brim', 'Brim (Krempe)'],
        ['none', 'Keine'],
      ], (v) => update({ adhesion: v as Adhesion })),
      select('supportMode', 'Stützen', [
        ['none', 'Keine'],
        ['buildplate', 'Nur vom Bett'],
        ['everywhere', 'Überall'],
      ], (v) => update({ supportMode: v as SupportMode })),
    ),
    h(
      'div',
      { class: 'check-row' },
      checkbox('vaseMode', 'Vasenmodus', 'Massiver Boden, darüber eine einzige spiralförmig steigende Wand – für Vasen, Becher, Lampenschirme', (on) => {
        if (on) toast('Vasenmodus: Boden massiv, darüber nur eine Außenwand ohne Deckel und Füllung.', 'info', 5000);
      }),
      checkbox('ironing', 'Glätten', 'Deckflächen ein zweites Mal mit sehr wenig Material überfahren – glattere Oberseiten, längere Druckzeit'),
    ),
    h(
      'details',
      { class: 'slicer-advanced' },
      h('summary', {}, 'Stützen-Details'),
      h(
        'div',
        { class: 'grid2' },
        number({ key: 'supportAngle', label: 'Ab Überhang', unit: '°', min: 20, max: 80, step: 5 }),
        number({ key: 'supportDensity', label: 'Dichte', unit: '%', min: 5, max: 50, step: 5 }),
        number({ key: 'supportZGap', label: 'Abstand oben', unit: 'mm', min: 0.1, max: 1, step: 0.05 }),
        number({ key: 'supportXYGap', label: 'Abstand seitlich', unit: 'mm', min: 0.2, max: 3, step: 0.1 }),
      ),
      h('p', { class: 'muted small' }, 'Überhang in Grad von der Senkrechten: Flächen, die flacher als dieser Winkel überhängen, bekommen Stützen.'),
    ),
    h(
      'details',
      { class: 'slicer-advanced' },
      h('summary', {}, 'Temperatur, Geschwindigkeit, Rückzug'),
      h(
        'div',
        { class: 'grid2' },
        number({ key: 'nozzleTemp', label: 'Düse', unit: '°C', min: 150, max: 300, step: 5 }),
        number({ key: 'bedTemp', label: 'Bett', unit: '°C', min: 0, max: 120, step: 5 }),
        number({ key: 'fan', label: 'Lüfter', unit: '%', min: 0, max: 100, step: 10 }),
        number({ key: 'printSpeed', label: 'Druck', unit: 'mm/s', min: 5, max: 300, step: 5 }),
        number({ key: 'firstLayerSpeed', label: 'Erste Schicht', unit: 'mm/s', min: 5, max: 100, step: 5 }),
        number({ key: 'travelSpeed', label: 'Leerfahrt', unit: 'mm/s', min: 20, max: 500, step: 10 }),
        number({ key: 'retractLength', label: 'Rückzug', unit: 'mm', min: 0, max: 10, step: 0.1 }),
        number({ key: 'retractSpeed', label: 'Rückzug', unit: 'mm/s', min: 5, max: 100, step: 5 }),
        number({ key: 'brimWidth', label: 'Brim-Breite', unit: 'mm', min: 1, max: 30, step: 1 }),
        number({ key: 'minLayerTime', label: 'Min. Schichtzeit', unit: 's', min: 0, max: 60, step: 1 }),
      ),
    ),
    h(
      'details',
      { class: 'slicer-advanced' },
      h('summary', {}, 'Kosten'),
      h(
        'div',
        { class: 'grid2' },
        number({ key: 'filamentPrice', label: 'Filament', unit: '€/kg', min: 0, max: 500, step: 1 }),
        number({ key: 'electricityPrice', label: 'Strom', unit: '€/kWh', min: 0, max: 5, step: 0.01 }),
        number({ key: 'printerPower', label: 'Drucker-Leistung', unit: 'W', min: 0, max: 3000, step: 10 }),
      ),
    ),
  );

  function syncForm(): void {
    const s = settings();
    for (const [key, el] of inputs) {
      if (el === document.activeElement) continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') el.checked = Boolean(s[key]);
      else el.value = String(s[key]);
    }
    if (shells !== document.activeElement) shells.value = String(s.topLayers);
  }

  // ---------- Aktionen und Ergebnis ----------
  const sliceBtn = h('button', { class: 'btn primary', type: 'button' }, '✂ Slicen');
  const cancelBtn = h('button', { class: 'btn', type: 'button', hidden: true }, 'Abbrechen');
  const progress = h('progress', { max: '1', value: '0', hidden: true, 'aria-label': 'Fortschritt' });
  const resultBox = h('div', { class: 'slicer-result', 'aria-live': 'polite' });

  const setBusy = (busy: boolean) => {
    sliceBtn.disabled = busy;
    cancelBtn.hidden = !busy;
    progress.hidden = !busy;
    if (busy) progress.value = 0;
  };

  function invalidate(reason: string): void {
    if (client.busy) {
      client.cancel();
      toast('Slicen abgebrochen, weil sich das Modell geändert hat.', 'info');
    }
    if (result) {
      result = null;
      staleReason = reason;
      viewport.setToolpaths(null);
      renderResult();
    }
  }

  function renderResult(): void {
    clear(resultBox);
    if (!result) {
      if (staleReason) resultBox.append(h('p', { class: 'muted small' }, staleReason));
      return;
    }
    const { stats, warnings, preview } = result;
    const s = settings();
    const layerCount = preview.layerEnds.length;
    const slider = h('input', { type: 'range', min: '0', max: String(layerCount - 1), step: '1', value: String(layerCount - 1), 'aria-label': 'Schicht' });
    const layerLabel = h('span', { class: 'small muted' });
    const showLayer = () => {
      const i = Number(slider.value);
      viewport.setPreviewLayer(i);
      layerLabel.textContent = `Schicht ${i + 1} / ${layerCount} · ${fmt(preview.layerZ[i], 2)} mm`;
    };
    slider.addEventListener('input', showLayer);
    const toggle = h('button', { class: `btn small${viewport.isPreviewActive ? ' active' : ''}`, type: 'button', 'aria-pressed': String(viewport.isPreviewActive) }, 'Vorschau');
    toggle.addEventListener('click', () => {
      viewport.setPreviewActive(!viewport.isPreviewActive);
      toggle.classList.toggle('active', viewport.isPreviewActive);
      toggle.setAttribute('aria-pressed', String(viewport.isPreviewActive));
    });
    const save = h('button', { class: 'btn primary small', type: 'button' }, '⤓ G-Code speichern');
    save.addEventListener('click', () => {
      if (!result) return;
      download(result.gcode, `${safeFilename(store.title)}.gcode`, 'text/x-gcode');
    });

    const sendBtn = h('button', { class: 'btn small', type: 'button', title: 'G-Code direkt an OctoPrint oder Klipper/Moonraker senden' }, '📤 An Drucker');
    sendBtn.addEventListener('click', () => {
      if (result) sendToPrinter(store, result.gcode, store.title);
    });
    const printerBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Drucker einrichten', 'aria-label': 'Drucker einrichten' }, '⚙');
    printerBtn.addEventListener('click', () => openPrinterSettings(store));

    const cost = printCost(stats, s);
    const warningList = warnings.length ? [h('ul', { class: 'issues' }, ...warnings.map((w) => h('li', { class: 'issue-warn' }, w)))] : [];
    resultBox.append(
      h(
        'dl',
        { class: 'stats' },
        h('dt', {}, 'Druckzeit'),
        h('dd', {}, `≈ ${formatDuration(stats.seconds)}`),
        h('dt', {}, 'Filament'),
        h('dd', {}, `${fmt(stats.filamentMm / 1000, 2)} m · ${fmt(stats.filamentGrams, 0)} g`),
        h('dt', {}, 'Schichten'),
        h('dd', {}, String(stats.layers)),
        h('dt', {}, 'Material'),
        h('dd', {}, `${MATERIALS[s.material].name} · ${s.nozzleTemp}/${s.bedTemp} °C`),
        h('dt', {}, 'Kosten'),
        h(
          'dd',
          { title: `Filament ${fmt(cost.material, 2)} € · Strom ${fmt(cost.energy, 2)} € (${fmt(cost.kWh, 2)} kWh inkl. 5 min Aufheizen)` },
          `≈ ${fmt(cost.total, 2)} €`,
        ),
      ),
      h('p', { class: 'muted small' }, `Filament ${fmt(cost.material, 2)} € + Strom ${fmt(cost.energy, 2)} € – Preise unter „Kosten“ anpassen.`),
      ...warningList,
      h('div', { class: 'btn-row' }, save, sendBtn, printerBtn, toggle),
      h('div', { class: 'layer-slider' }, slider, layerLabel),
      h(
        'ul',
        { class: 'toolpath-legend' },
        ...PATH_TYPES.map((t) => h('li', {}, h('span', { class: 'swatch', style: { background: TOOLPATH_COLORS[t] } }), TYPE_LABELS[t])),
      ),
      h('p', { class: 'muted small' }, 'Zeit ohne Aufheizen geschätzt; der Drucker kann abweichen.'),
    );
    showLayer();
  }

  sliceBtn.addEventListener('click', async () => {
    const build = getBuild();
    if (!build?.mesh || build.mesh.indices.length === 0) {
      toast('Kein druckbares Modell vorhanden.', 'error');
      return;
    }
    if (build.errors.size) toast(`${build.errors.size} fehlerhafte(s) Objekt(e) werden nicht gedruckt.`, 'info');
    const s = settings();
    const bed = PRINTERS[s.printer].bed ?? store.settings.bed;
    setBusy(true);
    staleReason = '';
    try {
      const outcome = await client.run(
        {
          wasmUrl,
          positions: build.mesh.positions,
          indices: build.mesh.indices,
          bed,
          settings: s,
          title: store.title,
          version: '',
        },
        (f) => (progress.value = f),
      );
      result = outcome;
      viewport.setToolpaths(outcome.preview);
      viewport.setPreviewActive(true);
      renderResult();
      toast(`G-Code fertig: ≈ ${formatDuration(outcome.stats.seconds)}, ${fmt(outcome.stats.filamentGrams, 0)} g Filament.`, 'success');
    } catch (err) {
      if (!(err instanceof CancelledError)) toast(err instanceof Error ? err.message : 'Slicen fehlgeschlagen.', 'error', 6000);
    } finally {
      setBusy(client.busy);
    }
  });
  cancelBtn.addEventListener('click', () => client.cancel());

  host.append(form, h('div', { class: 'btn-row' }, sliceBtn, cancelBtn), progress, resultBox);
  syncForm();
  renderResult();

  store.on('scene', () => invalidate('Modell geändert – bitte neu slicen.'));
}
