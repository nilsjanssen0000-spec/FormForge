/**
 * „An Drucker senden“: Drucker einrichten (OctoPrint / Moonraker) und G-Code hochladen.
 *
 * Der API-Schlüssel des Druckers wird
 * - in der Desktop-App verschlüsselt im Schlüsselbund-geschützten Speicher abgelegt,
 * - im Browser nur bis zum Schließen der Seite im Arbeitsspeicher gehalten.
 * Adresse und Art des Druckers stehen in den Einstellungen (localStorage).
 */
import { normalizePrinterUrl, PRINTER_KEY_PATTERN, PRINTER_KINDS, printerFilename, type PrinterKind, type PrinterLink } from '../../shared/printer.ts';
import { h, toast } from './dom.ts';
import type { Store } from './store.ts';

/** Nur im Browser: Schlüssel für diese Sitzung. */
let sessionKey: string | null = null;

async function postJson<T>(path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Error('Der FormForge-Server ist nicht erreichbar.');
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Fehler ${res.status}.`);
  return json as T;
}

/** Schlüssel, der mitgeschickt wird (Desktop: keiner – der Server kennt ihn schon). */
const requestKey = (typed?: string) => (typed ? typed : (sessionKey ?? undefined));

function modal(title: string, ...body: (HTMLElement | null)[]): HTMLDialogElement {
  const dialog = h('dialog', { class: 'gen-dialog', 'aria-label': title });
  dialog.append(h('div', { class: 'settings-form' }, h('h3', {}, title), ...body.filter((x): x is HTMLElement => x !== null)));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Dialog „Drucker einrichten“. Ruft `onSaved` mit der gespeicherten Verbindung auf. */
export function openPrinterSettings(store: Store, onSaved?: (link: PrinterLink) => void): void {
  const bridge = window.textToStlDesktop;
  const current = store.settings.printer;
  const kind = h(
    'select',
    { 'aria-label': 'Druckersoftware' },
    ...(Object.entries(PRINTER_KINDS) as [PrinterKind, string][]).map(([v, label]) => h('option', { value: v, selected: (current?.kind ?? 'octoprint') === v }, label)),
  );
  const url = h('input', { type: 'text', value: current?.url ?? '', placeholder: 'z. B. http://octopi.local oder http://192.168.1.50', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Adresse des Druckers' });
  const key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'API-Schlüssel des Druckers' });
  const keyStatus = h('p', { class: 'small muted' });
  const clearKeyBtn = h('button', { class: 'btn small', type: 'button', hidden: true }, 'Gespeicherten Schlüssel entfernen');
  const status = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const hint = h('p', { class: 'small muted' });

  const updateHint = () => {
    hint.textContent =
      kind.value === 'octoprint'
        ? 'OctoPrint: Schlüssel unter Einstellungen → Application Keys (oder API) anlegen.'
        : 'Moonraker: Ein Schlüssel ist nur nötig, wenn die Anmeldung aktiviert ist (moonraker.conf → [authorization]).';
  };
  kind.addEventListener('change', updateHint);
  updateHint();

  const refreshKeyStatus = () => {
    if (bridge) {
      bridge
        .getPrinterKeyStatus()
        .then(({ stored }) => {
          keyStatus.textContent = stored ? '✓ Ein Schlüssel ist verschlüsselt gespeichert. Zum Ersetzen neu eintragen.' : 'Noch kein Schlüssel gespeichert. Er wird verschlüsselt im Schlüsselbund abgelegt.';
          clearKeyBtn.hidden = !stored;
        })
        .catch(() => (keyStatus.textContent = 'Status konnte nicht gelesen werden.'));
    } else {
      keyStatus.textContent = sessionKey
        ? '✓ Schlüssel für diese Sitzung gesetzt. Er wird nicht gespeichert und ist nach dem Schließen der Seite weg.'
        : 'Der Schlüssel wird im Browser nicht gespeichert – nur bis zum Schließen der Seite.';
      clearKeyBtn.hidden = !sessionKey;
    }
  };
  refreshKeyStatus();
  clearKeyBtn.addEventListener('click', async () => {
    if (bridge) await bridge.clearPrinterKey().catch(() => undefined);
    else sessionKey = null;
    refreshKeyStatus();
  });

  /** Eingaben prüfen; null bei Fehler (Meldung steht dann in `status`). */
  const readForm = (): { link: PrinterLink; typedKey: string } | null => {
    let normalized: string;
    try {
      normalized = normalizePrinterUrl(url.value);
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : 'Ungültige Adresse.';
      status.className = 'small error-text';
      url.focus();
      return null;
    }
    const typedKey = key.value.trim();
    if (typedKey && !PRINTER_KEY_PATTERN.test(typedKey)) {
      status.textContent = 'Der API-Schlüssel hat ein ungültiges Format (8–200 Zeichen, keine Leerzeichen).';
      status.className = 'small error-text';
      key.focus();
      return null;
    }
    return { link: { kind: kind.value as PrinterKind, url: normalized }, typedKey };
  };

  const testBtn = h('button', { class: 'btn', type: 'button' }, 'Verbindung testen');
  testBtn.addEventListener('click', async () => {
    const form = readForm();
    if (!form) return;
    testBtn.disabled = true;
    status.className = 'small muted';
    status.textContent = 'Verbinde …';
    try {
      const r = await postJson<{ info: string }>('/api/printer/test', { target: form.link, apiKey: requestKey(form.typedKey) });
      status.className = 'small success-text';
      status.textContent = `✓ ${r.info}`;
    } catch (err) {
      status.className = 'small error-text';
      status.textContent = err instanceof Error ? err.message : 'Test fehlgeschlagen.';
    } finally {
      testBtn.disabled = false;
    }
  });

  const saveBtn = h('button', { class: 'btn primary', type: 'button' }, 'Speichern');
  const dialog = modal(
    '🖨 Drucker einrichten',
    h('p', { class: 'muted small' }, 'FormForge lädt den G-Code direkt auf deinen Drucker. Erlaubt sind nur Drucker im lokalen Netz.'),
    h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Druckersoftware'), kind),
    h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'Adresse'), url),
    h('label', { class: 'field wide' }, h('span', { class: 'field-label' }, 'API-Schlüssel'), key),
    hint,
    keyStatus,
    clearKeyBtn,
    status,
    h('div', { class: 'btn-row end' }, testBtn, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Abbrechen'), saveBtn),
  );
  saveBtn.addEventListener('click', async () => {
    const form = readForm();
    if (!form) return;
    if (form.typedKey) {
      if (bridge) {
        const r = await bridge.setPrinterKey(form.typedKey).catch(() => ({ ok: false, error: 'Speichern fehlgeschlagen.' }));
        if (!r.ok) {
          status.className = 'small error-text';
          status.textContent = r.error ?? 'Speichern fehlgeschlagen.';
          return;
        }
      } else sessionKey = form.typedKey;
    }
    store.updateSettings({ printer: form.link });
    dialog.close();
    toast('Drucker gespeichert.', 'success');
    onSaved?.(form.link);
  });
}

/** Bestätigungsdialog und Upload. */
export function sendToPrinter(store: Store, gcode: string, title: string): void {
  const link = store.settings.printer;
  if (!link) {
    openPrinterSettings(store, () => sendToPrinter(store, gcode, title));
    return;
  }
  const filename = printerFilename(title);
  const start = h('input', { type: 'checkbox' });
  const warn = h('p', { class: 'small issue-warn', hidden: true }, '⚠ Vorher prüfen: Druckbett leer und sauber, richtiges Filament eingelegt.');
  start.addEventListener('change', () => (warn.hidden = !start.checked));
  const status = h('p', { class: 'small', role: 'status', 'aria-live': 'polite' });
  const sendBtn = h('button', { class: 'btn primary', type: 'button' }, '📤 Senden');
  const sizeMb = (new Blob([gcode]).size / 1024 / 1024).toFixed(1).replace('.', ',');
  const dialog = modal(
    '📤 An Drucker senden',
    h(
      'dl',
      { class: 'stats' },
      h('dt', {}, 'Drucker'),
      h('dd', {}, `${PRINTER_KINDS[link.kind].split(' ')[0]} · ${link.url}`),
      h('dt', {}, 'Datei'),
      h('dd', {}, `${filename} (${sizeMb} MB)`),
    ),
    h('div', { class: 'check-row' }, h('label', { class: 'check' }, start, 'Druck sofort starten')),
    warn,
    status,
    h(
      'div',
      { class: 'btn-row end' },
      h('button', { class: 'btn', type: 'button', onclick: () => { dialog.close(); openPrinterSettings(store); } }, 'Drucker ändern'),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, 'Abbrechen'),
      sendBtn,
    ),
  );
  sendBtn.addEventListener('click', async () => {
    sendBtn.disabled = true;
    status.className = 'small muted';
    status.textContent = 'Wird hochgeladen …';
    try {
      const r = await postJson<{ message: string }>('/api/printer/upload', { target: link, apiKey: requestKey(), filename, gcode, start: start.checked });
      dialog.close();
      toast(r.message, 'success', 6000);
    } catch (err) {
      status.className = 'small error-text';
      status.textContent = err instanceof Error ? err.message : 'Senden fehlgeschlagen.';
      sendBtn.disabled = false;
    }
  });
}
