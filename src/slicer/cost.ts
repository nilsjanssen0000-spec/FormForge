/**
 * Druckkosten aus Filamentverbrauch, Druckzeit und Stromverbrauch.
 */
import type { SlicerSettings } from './settings.ts';

export interface CostBreakdown {
  /** € für Filament */
  material: number;
  /** € für Strom (Druckzeit plus Aufheizen) */
  energy: number;
  total: number;
  /** verbrauchte Energie in kWh */
  kWh: number;
}

/** Angenommene Aufheizzeit (Bett und Düse) in s; sie zählt beim Strom mit. */
export const HEATUP_SECONDS = 300;

export function printCost(
  stats: { seconds: number; filamentGrams: number },
  s: Pick<SlicerSettings, 'filamentPrice' | 'printerPower' | 'electricityPrice'>,
): CostBreakdown {
  const material = (Math.max(0, stats.filamentGrams) / 1000) * s.filamentPrice;
  const hours = (Math.max(0, stats.seconds) + HEATUP_SECONDS) / 3600;
  const kWh = (s.printerPower / 1000) * hours;
  const energy = kWh * s.electricityPrice;
  return { material, energy, total: material + energy, kWh };
}
