/**
 * Zusatzfunktionen, wenn der Editor in der Desktop-App läuft (Brücke aus desktop/preload.cjs).
 * Im Browser ist `window.textToStlDesktop` nicht vorhanden; dann passiert hier nichts.
 */
type KeySource = 'app' | 'env' | 'none';
type KeyResult = { ok: boolean; source?: KeySource; error?: string };

interface DesktopBridge {
  getKeyStatus(): Promise<{ source: KeySource }>;
  setKey(key: string): Promise<KeyResult>;
  clearKey(): Promise<KeyResult>;
  getPrinterKeyStatus(): Promise<{ stored: boolean }>;
  setPrinterKey(key: string): Promise<{ ok: boolean; error?: string }>;
  clearPrinterKey(): Promise<{ ok: boolean }>;
  onOpenSettings(callback: () => void): void;
}

declare global {
  interface Window {
    textToStlDesktop?: DesktopBridge;
  }
}

const STATUS_TEXT: Record<KeySource, string> = {
  app: '✓ Ein Schlüssel ist gespeichert. Zum Ersetzen einen neuen eintragen.',
  env: '✓ Ein Schlüssel aus der Umgebung (.env) wird verwendet.',
  none: 'Noch kein Schlüssel gespeichert. Ohne Schlüssel funktionieren Editor, Vorlagen und Export, nur der KI-Generator nicht.',
};

/**
 * Bindet den Abschnitt „Claude-API-Schlüssel“ im Einstellungsdialog an.
 * Gibt eine Funktion zurück, die den Status beim Öffnen des Dialogs auffrischt.
 */
export function mountDesktopSettings(dialog: HTMLDialogElement, openSettings: () => void): () => void {
  const bridge = window.textToStlDesktop;
  if (!bridge) return () => {};

  const section = dialog.querySelector<HTMLFieldSetElement>('#desktop-key')!;
  const status = section.querySelector<HTMLElement>('#desktop-key-status')!;
  const input = section.querySelector<HTMLInputElement>('input[name="apiKey"]')!;
  const saveBtn = section.querySelector<HTMLButtonElement>('[data-key="save"]')!;
  const clearBtn = section.querySelector<HTMLButtonElement>('[data-key="clear"]')!;
  section.hidden = false;

  const show = (text: string, isError = false) => {
    status.textContent = text;
    status.classList.toggle('error-text', isError);
  };
  const refresh = () => {
    input.value = '';
    bridge
      .getKeyStatus()
      .then(({ source }) => {
        show(STATUS_TEXT[source]);
        clearBtn.disabled = source !== 'app';
      })
      .catch(() => show('Status konnte nicht gelesen werden.', true));
  };

  const save = async () => {
    saveBtn.disabled = true;
    try {
      const result = await bridge.setKey(input.value);
      if (result.ok) {
        input.value = '';
        show('✓ Schlüssel gespeichert. Der KI-Generator ist bereit.');
        clearBtn.disabled = false;
      } else {
        show(result.error ?? 'Speichern fehlgeschlagen.', true);
      }
    } catch {
      show('Speichern fehlgeschlagen.', true);
    } finally {
      saveBtn.disabled = false;
    }
  };

  saveBtn.addEventListener('click', () => void save());
  // Enter im Feld würde sonst den Dialog über „Abbrechen“ schließen.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    }
  });
  clearBtn.addEventListener('click', async () => {
    if (!confirm('Gespeicherten API-Schlüssel aus der App entfernen?')) return;
    try {
      await bridge.clearKey();
      refresh();
    } catch {
      show('Entfernen fehlgeschlagen.', true);
    }
  });
  // Menü „Einstellungen …“ (⌘,) der Desktop-App.
  bridge.onOpenSettings(() => {
    if (!dialog.open) openSettings();
  });
  return refresh;
}
