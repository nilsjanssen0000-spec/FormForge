/**
 * Gemeinsame Typen für „An Drucker senden“ (OctoPrint / Moonraker-Klipper).
 */
import { z } from 'zod';

export type PrinterKind = 'octoprint' | 'moonraker';

export const PRINTER_KINDS: Record<PrinterKind, string> = {
  octoprint: 'OctoPrint',
  moonraker: 'Klipper (Moonraker / Mainsail / Fluidd)',
};

/** Verbindung zum Drucker – ohne Schlüssel, darf im Browser gespeichert werden. */
export interface PrinterLink {
  kind: PrinterKind;
  url: string;
}

export const PrinterLinkSchema = z.object({
  kind: z.enum(['octoprint', 'moonraker']),
  url: z.string().trim().min(1, 'Adresse fehlt.').max(300, 'Adresse ist zu lang.'),
});

/** API-Schlüssel: nur druckbare Zeichen ohne Leerzeichen (keine Header-Injektion). */
export const PRINTER_KEY_PATTERN = /^[\x21-\x7e]{8,200}$/;

/**
 * Prüft und vereinheitlicht die Drucker-Adresse. Erlaubt nur http/https ohne
 * Zugangsdaten, Suchparameter oder Anker; „octopi.local“ wird zu „http://octopi.local“.
 * Gibt die Basisadresse ohne abschließenden Schrägstrich zurück oder wirft einen Fehler.
 */
export function normalizePrinterUrl(raw: string): string {
  let text = raw.trim();
  if (!text) throw new Error('Adresse fehlt.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Die Adresse ist ungültig.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Nur http:// oder https:// ist erlaubt.');
  if (url.username || url.password) throw new Error('Zugangsdaten gehören nicht in die Adresse – bitte den API-Schlüssel verwenden.');
  if (url.search || url.hash) throw new Error('Die Adresse darf keine Parameter (? oder #) enthalten.');
  if (!url.hostname) throw new Error('Die Adresse enthält keinen Rechnernamen.');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

/** Dateiname für den Drucker: nur sichere Zeichen, Endung .gcode. */
export function printerFilename(title: string): string {
  const base =
    title
      .replace(/[äöüÄÖÜß]/g, (c) => UMLAUTS[c])
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^[._]+|_+$/g, '')
      .replace(/\.gcode$/i, '')
      .slice(0, 80) || 'formforge';
  return `${base}.gcode`;
}
