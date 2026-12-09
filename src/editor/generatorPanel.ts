/**
 * Panel „Generatoren“: Gewinde/Schrauben und Aufbewahrungsboxen per Dialog erzeugen.
 */
import { BOX_KINDS, DEFAULT_BOX, generateBox, normalizeBox, type BoxKind, type BoxParams } from '../generators/boxes.ts';
import { DEFAULT_THREAD, generateThread, ISO_SIZES, THREAD_PARTS, type ThreadParams, type ThreadPart } from '../generators/threads.ts';
import type { Actions } from './actions.ts';
import { fmt, h } from './dom.ts';

let threadParams: ThreadParams = { ...DEFAULT_THREAD };
let boxParams: BoxParams = { ...DEFAULT_BOX };

/** Modaler Dialog mit Formular; schließt sich nach „Erzeugen“. */
function formDialog(title: string, body: HTMLElement[], onSubmit: () => boolean): HTMLDialogElement {
  const dialog = h('dialog', { class: 'gen-dialog', 'aria-label': title });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Erzeugen');
  const cancel = h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Abbrechen');
  const form = h('form', { class: 'settings-form', method: 'dialog' }, h('h3', {}, title), ...body, h('div', { class: 'btn-row end' }, cancel, submit));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (onSubmit()) dialog.close();
  });
  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

function numberInput(label: string, value: number, opts: { min: number; max: number; step: number; unit?: string }, onChange: (v: number) => void): HTMLLabelElement {
  const input = h('input', { type: 'number', value: String(value), min: String(opts.min), max: String(opts.max), step: String(opts.step), 'aria-label': label });
  input.addEventListener('input', () => {
    const v = Number(input.value.replace(',', '.'));
    if (Number.isFinite(v)) onChange(v);
  });
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, opts.unit ? h('span', { class: 'unit' }, opts.unit) : null);
}

function selectInput<T extends string>(label: string, value: T, options: [T, string][], onChange: (v: T) => void): HTMLLabelElement {
  const select = h('select', { 'aria-label': label }, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
  select.addEventListener('change', () => onChange(select.value as T));
  return h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, label), select);
}

function openThreadDialog(actions: Actions): void {
  const p = { ...threadParams };
  const info = h('p', { class: 'muted small' });
  const lengthField = numberInput('Gewindelänge', p.length, { min: 2, max: 300, step: 1, unit: 'mm' }, (v) => (p.length = v));
  const sync = () => {
    const iso = ISO_SIZES.find((x) => x.name === p.size)!;
    lengthField.hidden = p.part === 'nut';
    info.textContent =
      `${iso.name}: Steigung ${fmt(iso.pitch, 2)} mm · Schlüsselweite ${fmt(iso.s, 1)} mm · Mutterhöhe ${fmt(iso.m, 1)} mm. ` +
      (p.part === 'tap'
        ? 'Den Schneidkörper ins Bauteil schieben und mit „Abziehen“ (−) verknüpfen.'
        : 'Schrauben stehend auf dem Kopf drucken, Muttern flach; 0,2 mm Schichthöhe oder feiner.');
  };
  formDialog(
    'Gewinde & Schrauben',
    [
      h(
        'div',
        { class: 'grid2' },
        selectInput('Größe', p.size, ISO_SIZES.map((s) => [s.name, `${s.name} (${fmt(s.pitch, 2)} mm)`] as [string, string]), (v) => ((p.size = v), sync())),
        selectInput<ThreadPart>('Teil', p.part, THREAD_PARTS, (v) => ((p.part = v), sync())),
        lengthField,
        numberInput('Spiel je Seite', p.clearance, { min: 0, max: 1, step: 0.05, unit: 'mm' }, (v) => (p.clearance = v)),
      ),
      info,
      h('p', { class: 'muted small' }, 'Das Spiel wird aufgeteilt: ⅓ macht das Außengewinde dünner, ⅔ das Innengewinde weiter. Klemmt es, Spiel erhöhen (0,4–0,5 mm).'),
    ],
    () => {
      threadParams = p;
      const { title, nodes } = generateThread(p);
      actions.insertGenerated(title, nodes);
      return true;
    },
  );
  sync();
}

function openBoxDialog(actions: Actions): void {
  const p = { ...boxParams };
  const desc = h('p', { class: 'muted small' });
  const sync = () => {
    desc.textContent = BOX_KINDS.find(([k]) => k === p.kind)?.[2] ?? '';
  };
  formDialog(
    'Aufbewahrungsbox',
    [
      selectInput<BoxKind>('Art', p.kind, BOX_KINDS.map(([k, name]) => [k, name] as [BoxKind, string]), (v) => ((p.kind = v), sync())),
      desc,
      h('h4', {}, 'Außenmaße'),
      h(
        'div',
        { class: 'grid3' },
        numberInput('Breite', p.width, { min: 20, max: 400, step: 1, unit: 'mm' }, (v) => (p.width = v)),
        numberInput('Tiefe', p.depth, { min: 20, max: 400, step: 1, unit: 'mm' }, (v) => (p.depth = v)),
        numberInput('Höhe', p.height, { min: 10, max: 300, step: 1, unit: 'mm' }, (v) => (p.height = v)),
      ),
      h('h4', {}, 'Fächer'),
      h(
        'div',
        { class: 'grid2' },
        numberInput('Spalten (X)', p.cols, { min: 1, max: 12, step: 1 }, (v) => (p.cols = v)),
        numberInput('Reihen (Y)', p.rows, { min: 1, max: 12, step: 1 }, (v) => (p.rows = v)),
      ),
      h('h4', {}, 'Details'),
      h(
        'div',
        { class: 'grid2' },
        numberInput('Wandstärke', p.wall, { min: 1.2, max: 10, step: 0.2, unit: 'mm' }, (v) => (p.wall = v)),
        numberInput('Bodenstärke', p.floor, { min: 0.8, max: 10, step: 0.2, unit: 'mm' }, (v) => (p.floor = v)),
        numberInput('Kantenradius', p.rounding, { min: 0, max: 30, step: 0.5, unit: 'mm' }, (v) => (p.rounding = v)),
        numberInput('Spiel (Deckel/Fuß)', p.clearance, { min: 0, max: 1.5, step: 0.05, unit: 'mm' }, (v) => (p.clearance = v)),
      ),
    ],
    () => {
      boxParams = normalizeBox(p);
      const { title, nodes } = generateBox(boxParams);
      actions.insertGenerated(title, nodes);
      return true;
    },
  );
  sync();
}

export function mountGenerators(host: HTMLElement, actions: Actions): void {
  host.append(
    h(
      'div',
      { class: 'template-grid' },
      h(
        'button',
        { class: 'template', type: 'button', onclick: () => openThreadDialog(actions), title: 'Metrische Schrauben, Muttern, Gewindestangen und Gewindelöcher M3–M20' },
        h('strong', {}, '🔩 Gewinde'),
        h('span', { class: 'muted small' }, 'Schrauben, Muttern, Gewindelöcher M3–M20'),
      ),
      h(
        'button',
        { class: 'template', type: 'button', onclick: () => openBoxDialog(actions), title: 'Fächerbox, Stapelbox, Schiebedeckel, Steckdeckel, Schublade' },
        h('strong', {}, '📦 Boxen'),
        h('span', { class: 'muted small' }, 'Fächer-, Stapel-, Deckelboxen, Schublade'),
      ),
    ),
  );
}
