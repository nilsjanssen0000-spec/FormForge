/**
 * Werkzeuge in der 3D-Ansicht: Schnittansicht, Messen und „Modell teilen“.
 */
import type { Actions } from './actions.ts';
import { clear, fmt, h, toast } from './dom.ts';
import type { Store } from './store.ts';
import type { Axis, Measurement, Viewport } from './viewport.ts';

const AXES: Axis[] = ['x', 'y', 'z'];

export interface ViewTools {
  toggleSection(): void;
  toggleMeasure(): void;
  openCut(): void;
  /** Esc: offene Werkzeuge schließen; true, wenn etwas geschlossen wurde. */
  escape(): boolean;
}

export function mountViewTools(wrap: HTMLElement, viewport: Viewport, store: Store, actions: Actions): ViewTools {
  const sectionBtn = wrap.querySelector<HTMLButtonElement>('[data-action="section"]')!;
  const measureBtn = wrap.querySelector<HTMLButtonElement>('[data-action="measure"]')!;
  const setPressed = (btn: HTMLButtonElement, on: boolean) => {
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  };

  // ---------- Schnittansicht ----------
  const sectionPanel = h('div', { class: 'vp-float', role: 'group', 'aria-label': 'Schnittansicht', hidden: true });
  wrap.append(sectionPanel);
  let section = { axis: 'z' as Axis, frac: 0.5, flip: false };

  const applySection = () => {
    const b = viewport.modelBounds();
    if (!b) {
      viewport.setSection(null);
      return;
    }
    const k = section.axis;
    const pos = b.min[k] + (b.max[k] - b.min[k]) * section.frac;
    viewport.setSection({ axis: section.axis, pos, flip: section.flip });
    valueLabel.textContent = `${section.axis.toUpperCase()} = ${fmt(pos, 1)} mm`;
  };
  const valueLabel = h('span', { class: 'small mono' });
  const slider = h('input', { type: 'range', min: '0', max: '1', step: '0.002', value: '0.5', 'aria-label': 'Lage der Schnittebene' });
  slider.addEventListener('input', () => {
    section.frac = Number(slider.value);
    applySection();
  });
  const axisButtons = AXES.map((a) =>
    h('button', {
      class: `btn small${a === section.axis ? ' active' : ''}`,
      type: 'button',
      'aria-pressed': String(a === section.axis),
      onclick: () => {
        section.axis = a;
        axisButtons.forEach((b, i) => setPressed(b, AXES[i] === a));
        applySection();
      },
    }, a.toUpperCase()),
  );
  const flipBtn = h('button', {
    class: 'btn small',
    type: 'button',
    title: 'Andere Seite zeigen',
    onclick: () => {
      section.flip = !section.flip;
      setPressed(flipBtn, section.flip);
      applySection();
    },
  }, '⇅ Seite');
  sectionPanel.append(
    h('div', { class: 'vp-float-head' }, h('strong', {}, '◧ Schnitt'), h('span', { class: 'seg' }, ...axisButtons), flipBtn, h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Schnittansicht schließen', onclick: () => toggleSection() }, '×')),
    slider,
    h('div', { class: 'small muted' }, valueLabel, ' · Schnittflächen rot'),
  );
  // Modell geändert → Ebene an neue Größe anpassen
  store.on('scene', () => {
    if (!sectionPanel.hidden) requestAnimationFrame(applySection);
  });

  function toggleSection(): void {
    const on = sectionPanel.hidden === true;
    if (on && !viewport.modelBounds()) {
      toast('Kein Modell vorhanden.');
      return;
    }
    sectionPanel.hidden = !on;
    setPressed(sectionBtn, on);
    if (on) {
      section = { ...section };
      slider.value = String(section.frac);
      applySection();
    } else viewport.setSection(null);
  }

  // ---------- Messen ----------
  const measurePanel = h('div', { class: 'vp-float vp-float-right', role: 'status', 'aria-live': 'polite', hidden: true });
  wrap.append(measurePanel);
  const renderMeasure = (m: Measurement | null) => {
    clear(measurePanel);
    measurePanel.append(
      h('div', { class: 'vp-float-head' }, h('strong', {}, '📏 Messen'), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Messen beenden', onclick: () => toggleMeasure() }, '×')),
    );
    if (!m) {
      measurePanel.append(h('p', { class: 'small muted' }, 'Ersten Punkt auf dem Modell anklicken. Ecken rasten ein. Esc beendet.'));
      return;
    }
    const p = (v: { x: number; y: number; z: number }) => `${fmt(v.x, 2)} / ${fmt(v.y, 2)} / ${fmt(v.z, 2)}`;
    if (!m.b) {
      measurePanel.append(h('p', { class: 'small' }, `Punkt 1: ${p(m.a)} mm`), h('p', { class: 'small muted' }, 'Zweiten Punkt anklicken.'));
      return;
    }
    const d = m.b.clone().sub(m.a);
    measurePanel.append(
      h('div', { class: 'measure-value' }, `${fmt(d.length(), 2)} mm`),
      h('dl', { class: 'stats' }, h('dt', {}, 'ΔX'), h('dd', {}, `${fmt(Math.abs(d.x), 2)} mm`), h('dt', {}, 'ΔY'), h('dd', {}, `${fmt(Math.abs(d.y), 2)} mm`), h('dt', {}, 'ΔZ'), h('dd', {}, `${fmt(Math.abs(d.z), 2)} mm`)),
      h('p', { class: 'small muted' }, 'Nächster Klick beginnt eine neue Messung.'),
    );
  };

  function toggleMeasure(): void {
    const on = !viewport.isMeasuring;
    if (on && viewport.isPreviewActive) {
      toast('Messen geht nur am Modell – zuerst die G-Code-Vorschau ausschalten.');
      return;
    }
    viewport.setMeasureMode(on, on ? renderMeasure : null);
    measurePanel.hidden = !on;
    setPressed(measureBtn, on);
    if (on) renderMeasure(null);
  }

  // ---------- Modell teilen ----------
  let cutDialog: HTMLDialogElement | null = null;
  const cutState = { axis: 'z' as Axis, frac: 0.5, layFlat: true, pins: true, pinDiameter: 5, pinLength: 10, clearance: 0.15 };

  function openCut(): void {
    if (cutDialog) return;
    const b = viewport.modelBounds();
    if (!b) {
      toast('Kein Modell vorhanden.');
      return;
    }
    const posOf = () => {
      const k = cutState.axis;
      return +(b.min[k] + (b.max[k] - b.min[k]) * cutState.frac).toFixed(2);
    };
    const preview = () => viewport.setCutPreview({ axis: cutState.axis, pos: posOf() });
    const posInput = h('input', { type: 'number', step: '0.5', 'aria-label': 'Lage der Schnittebene in mm' });
    const posSlider = h('input', { type: 'range', min: '0.01', max: '0.99', step: '0.005', value: String(cutState.frac), 'aria-label': 'Lage der Schnittebene' });
    const syncPos = () => {
      posInput.value = String(posOf());
      posSlider.value = String(cutState.frac);
      preview();
    };
    posSlider.addEventListener('input', () => {
      cutState.frac = Number(posSlider.value);
      syncPos();
    });
    posInput.addEventListener('change', () => {
      const k = cutState.axis;
      const v = Number(posInput.value.replace(',', '.'));
      if (Number.isFinite(v) && b.max[k] > b.min[k]) cutState.frac = Math.min(0.99, Math.max(0.01, (v - b.min[k]) / (b.max[k] - b.min[k])));
      syncPos();
    });
    const axisSelect = h(
      'select',
      { 'aria-label': 'Schnittrichtung' },
      h('option', { value: 'z', selected: cutState.axis === 'z' }, 'Waagerecht (Höhe Z)'),
      h('option', { value: 'x', selected: cutState.axis === 'x' }, 'Senkrecht, quer zu X'),
      h('option', { value: 'y', selected: cutState.axis === 'y' }, 'Senkrecht, quer zu Y'),
    );
    axisSelect.addEventListener('change', () => {
      cutState.axis = axisSelect.value as Axis;
      syncPos();
    });
    const check = (label: string, key: 'layFlat' | 'pins', title: string) => {
      const input = h('input', { type: 'checkbox', checked: cutState[key] });
      input.addEventListener('change', () => {
        cutState[key] = input.checked;
        pinFields.hidden = !cutState.pins;
      });
      return h('label', { class: 'check', title }, input, label);
    };
    const num = (label: string, key: 'pinDiameter' | 'pinLength' | 'clearance', min: number, max: number, step: number) => {
      const input = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(cutState[key]), 'aria-label': label });
      input.addEventListener('input', () => {
        const v = Number(input.value.replace(',', '.'));
        if (Number.isFinite(v)) cutState[key] = Math.min(max, Math.max(min, v));
      });
      return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input, h('span', { class: 'unit' }, 'mm'));
    };
    const pinFields = h('div', { class: 'grid3', hidden: !cutState.pins }, num('Stift-Ø', 'pinDiameter', 2, 20, 0.5), num('Stiftlänge', 'pinLength', 4, 60, 1), num('Spiel', 'clearance', 0, 0.6, 0.05));

    const dialog = h('dialog', { class: 'gen-dialog cut-dialog', 'aria-label': 'Modell teilen' });
    const close = () => dialog.close();
    const submit = h('button', {
      class: 'btn primary',
      type: 'button',
      onclick: () => {
        if (actions.cutModel({ axis: cutState.axis, position: posOf(), layFlat: cutState.layFlat, pins: cutState.pins, pinDiameter: cutState.pinDiameter, pinLength: cutState.pinLength, clearance: cutState.clearance })) close();
      },
    }, '✂ Teilen');
    dialog.append(
      h(
        'div',
        { class: 'settings-form' },
        h('h3', {}, '✂ Modell teilen'),
        h('p', { class: 'muted small' }, 'Zu große Modelle in zwei druckbare Teile zerlegen. Die gelbe Fläche zeigt den Schnitt.'),
        h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Richtung'), axisSelect),
        h('div', { class: 'layer-slider' }, posSlider, h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Lage'), posInput, h('span', { class: 'unit' }, 'mm'))),
        h('div', { class: 'check-row' }, check('Schnittfläche nach unten legen', 'layFlat', 'Beide Teile so drehen, dass die Schnittfläche auf dem Bett liegt'), check('Passstifte', 'pins', 'Löcher für Passstifte in beide Schnittflächen, Stifte werden mit erzeugt')),
        pinFields,
        h('div', { class: 'btn-row end' }, h('button', { class: 'btn', type: 'button', onclick: close }, 'Abbrechen'), submit),
      ),
    );
    dialog.addEventListener('close', () => {
      viewport.setCutPreview(null);
      dialog.remove();
      cutDialog = null;
    });
    wrap.append(dialog);
    dialog.show();
    cutDialog = dialog;
    syncPos();
  }

  return {
    toggleSection,
    toggleMeasure,
    openCut,
    escape(): boolean {
      if (cutDialog) {
        cutDialog.close();
        return true;
      }
      if (viewport.isMeasuring) {
        toggleMeasure();
        return true;
      }
      return false;
    },
  };
}
