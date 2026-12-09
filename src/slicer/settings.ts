/**
 * Slicer-Einstellungen, Drucker- und Materialprofile.
 * Die Standardwerte folgen dem Cura-Profil des Creality Ender-3 S1 Pro.
 */

export type PrinterId = 'ender3s1pro' | 'generic';
export type MaterialId = 'pla' | 'petg' | 'abs' | 'tpu';
export type InfillPattern = 'grid' | 'lines' | 'triangles';
export type Adhesion = 'none' | 'skirt' | 'brim';
export type SupportMode = 'none' | 'everywhere' | 'buildplate';

export interface PrinterProfile {
  name: string;
  /** Bauraum in mm; null = aus den Editor-Einstellungen. */
  bed: { x: number; y: number; z: number } | null;
  nozzle: number;
  filamentDiameter: number;
  maxNozzleTemp: number;
  maxBedTemp: number;
  /** Beschleunigung für die Zeitschätzung (mm/s²). */
  acceleration: number;
  retractLength: number;
  retractSpeed: number;
  /** Platzhalter: {nozzle} {bed} {bedX} {bedY} {bedZ}. */
  startGcode: string;
  endGcode: string;
}

export const PRINTERS: Record<PrinterId, PrinterProfile> = {
  ender3s1pro: {
    name: 'Creality Ender-3 S1 Pro',
    bed: { x: 220, y: 220, z: 270 },
    nozzle: 0.4,
    filamentDiameter: 1.75,
    maxNozzleTemp: 300,
    maxBedTemp: 110,
    acceleration: 500,
    retractLength: 0.8,
    retractSpeed: 40,
    startGcode: [
      '; Ender-3 S1 Pro Start-G-Code',
      'M82 ; absolute Extrusion für die Reinigungslinie',
      'G92 E0 ; Extruder zurücksetzen',
      'M140 S{bed} ; Bett vorheizen',
      'M104 S{nozzle} ; Düse vorheizen',
      'G28 ; alle Achsen referenzieren',
      'G1 Z10.0 F3000 ; Z etwas anheben',
      'G1 X0 Y0',
      'M190 S{bed} ; auf Betttemperatur warten',
      'M109 S{nozzle} ; auf Düsentemperatur warten',
      'G1 X0.1 Y20 Z0.3 F5000.0 ; zur Startposition',
      'G1 X0.1 Y200.0 Z0.3 F1500.0 E15 ; erste Reinigungslinie',
      'G1 X0.4 Y200.0 Z0.3 F5000.0 ; etwas zur Seite',
      'G1 X0.4 Y20 Z0.3 F1500.0 E30 ; zweite Reinigungslinie',
      'G92 E0 ; Extruder zurücksetzen',
      'G1 Z2.0 F3000 ; Z anheben',
      'G1 X5 Y20 Z0.3 F5000.0 ; vom Faden wegfahren',
    ].join('\n'),
    endGcode: [
      '; Ender-3 S1 Pro End-G-Code',
      'G91 ; relative Positionierung',
      'G1 E-2 F2700 ; etwas zurückziehen',
      'G1 E-2 Z0.2 F2400 ; zurückziehen und Z anheben',
      'G1 X5 Y5 F3000 ; abstreifen',
      'G1 Z10 ; Z weiter anheben',
      'G90 ; absolute Positionierung',
      'G1 X0 Y{bedY} ; Druck präsentieren',
      'M106 S0 ; Lüfter aus',
      'M104 S0 ; Düse aus',
      'M140 S0 ; Bett aus',
      'M84 X Y E ; Motoren außer Z aus',
    ].join('\n'),
  },
  generic: {
    name: 'Eigener Drucker (Marlin)',
    bed: null,
    nozzle: 0.4,
    filamentDiameter: 1.75,
    maxNozzleTemp: 280,
    maxBedTemp: 110,
    acceleration: 500,
    retractLength: 2,
    retractSpeed: 35,
    startGcode: [
      '; Allgemeiner Marlin-Start-G-Code',
      'M82 ; absolute Extrusion für die Reinigungslinie',
      'M140 S{bed}',
      'M104 S{nozzle}',
      'G28 ; alle Achsen referenzieren',
      'M190 S{bed}',
      'M109 S{nozzle}',
      'G92 E0',
      'G1 Z2.0 F3000',
      'G1 X5 Y10 Z0.3 F5000',
      'G1 X5 Y100 Z0.3 F1500 E10 ; Reinigungslinie',
      'G1 X5.4 Y100 Z0.3 F5000',
      'G1 X5.4 Y10 Z0.3 F1500 E20',
      'G92 E0',
      'G1 Z2.0 F3000',
    ].join('\n'),
    endGcode: [
      'G91',
      'G1 E-2 F2700',
      'G1 Z10 F3000',
      'G90',
      'G1 X0 Y{bedY} F3000',
      'M106 S0',
      'M104 S0',
      'M140 S0',
      'M84',
    ].join('\n'),
  },
};

export interface MaterialProfile {
  name: string;
  nozzleTemp: number;
  bedTemp: number;
  fan: number;
  /** g/cm³ */
  density: number;
}

export const MATERIALS: Record<MaterialId, MaterialProfile> = {
  pla: { name: 'PLA', nozzleTemp: 205, bedTemp: 60, fan: 100, density: 1.24 },
  petg: { name: 'PETG', nozzleTemp: 235, bedTemp: 80, fan: 50, density: 1.27 },
  abs: { name: 'ABS', nozzleTemp: 245, bedTemp: 100, fan: 0, density: 1.04 },
  tpu: { name: 'TPU (flexibel)', nozzleTemp: 225, bedTemp: 50, fan: 60, density: 1.21 },
};

export interface SlicerSettings {
  printer: PrinterId;
  material: MaterialId;
  layerHeight: number;
  firstLayerHeight: number;
  lineWidth: number;
  walls: number;
  topLayers: number;
  bottomLayers: number;
  /** Prozent 0–100 */
  infillDensity: number;
  infillPattern: InfillPattern;
  nozzleTemp: number;
  bedTemp: number;
  /** Prozent 0–100, ab der zweiten Schicht */
  fan: number;
  /** mm/s */
  printSpeed: number;
  firstLayerSpeed: number;
  travelSpeed: number;
  retractLength: number;
  retractSpeed: number;
  adhesion: Adhesion;
  brimWidth: number;
  /** Mindestzeit je Schicht in s (kleine Teile kühlen sonst nicht ab). */
  minLayerTime: number;
  /** Stützstrukturen: aus, überall oder nur vom Druckbett aus. */
  supportMode: SupportMode;
  /** Überhänge flacher als dieser Winkel (° von der Senkrechten) werden gestützt. */
  supportAngle: number;
  /** Fülldichte der Stützen in % */
  supportDensity: number;
  /** Abstand Stütze–Modell oben (mm, wird auf ganze Schichten gerundet) */
  supportZGap: number;
  /** Seitlicher Abstand Stütze–Modell (mm) */
  supportXYGap: number;
  /** Vasenmodus: Boden massiv, darüber eine einzige spiralförmig steigende Außenwand. */
  vaseMode: boolean;
  /** Glätten (Ironing): Deckflächen ein zweites Mal mit wenig Material überfahren. */
  ironing: boolean;
  /** Kosten: Filamentpreis €/kg */
  filamentPrice: number;
  /** Kosten: mittlere Leistungsaufnahme des Druckers in W */
  printerPower: number;
  /** Kosten: Strompreis €/kWh */
  electricityPrice: number;
}

/** Startwerte = dein Cura-Profil (Ender-3 S1 Pro, PETG 225/90 °C, 30 % Füllung, 50 mm/s). */
export const DEFAULT_SLICER: SlicerSettings = {
  printer: 'ender3s1pro',
  material: 'petg',
  layerHeight: 0.2,
  firstLayerHeight: 0.2,
  lineWidth: 0.4,
  walls: 2,
  topLayers: 4,
  bottomLayers: 4,
  infillDensity: 30,
  infillPattern: 'grid',
  nozzleTemp: 225,
  bedTemp: 90,
  fan: 50,
  printSpeed: 50,
  firstLayerSpeed: 25,
  travelSpeed: 120,
  retractLength: 0.8,
  retractSpeed: 40,
  adhesion: 'skirt',
  brimWidth: 8,
  minLayerTime: 10,
  supportMode: 'none',
  supportAngle: 50,
  supportDensity: 15,
  supportZGap: 0.2,
  supportXYGap: 0.7,
  vaseMode: false,
  ironing: false,
  filamentPrice: 25,
  printerPower: 150,
  electricityPrice: 0.35,
};

const clamp = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(hi, Math.max(lo, n));
};
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback;

/** Prüft und begrenzt Einstellungen (z. B. aus dem Browser-Speicher) auf sinnvolle Werte. */
export function normalizeSlicerSettings(input: Partial<SlicerSettings> | undefined): SlicerSettings {
  const s = { ...DEFAULT_SLICER, ...(input ?? {}) };
  const d = DEFAULT_SLICER;
  const printer = PRINTERS[oneOf(s.printer, ['ender3s1pro', 'generic'] as const, d.printer)];
  const lineWidth = clamp(s.lineWidth, 0.2, 1.2, d.lineWidth);
  const layerHeight = clamp(s.layerHeight, 0.05, lineWidth * 0.8, d.layerHeight);
  return {
    printer: oneOf(s.printer, ['ender3s1pro', 'generic'] as const, d.printer),
    material: oneOf(s.material, ['pla', 'petg', 'abs', 'tpu'] as const, d.material),
    layerHeight,
    firstLayerHeight: clamp(s.firstLayerHeight, 0.1, lineWidth * 0.8, d.firstLayerHeight),
    lineWidth,
    walls: Math.round(clamp(s.walls, 1, 10, d.walls)),
    topLayers: Math.round(clamp(s.topLayers, 0, 20, d.topLayers)),
    bottomLayers: Math.round(clamp(s.bottomLayers, 0, 20, d.bottomLayers)),
    infillDensity: clamp(s.infillDensity, 0, 100, d.infillDensity),
    infillPattern: oneOf(s.infillPattern, ['grid', 'lines', 'triangles'] as const, d.infillPattern),
    nozzleTemp: clamp(s.nozzleTemp, 150, printer.maxNozzleTemp, d.nozzleTemp),
    bedTemp: clamp(s.bedTemp, 0, printer.maxBedTemp, d.bedTemp),
    fan: clamp(s.fan, 0, 100, d.fan),
    printSpeed: clamp(s.printSpeed, 5, 300, d.printSpeed),
    firstLayerSpeed: clamp(s.firstLayerSpeed, 5, 100, d.firstLayerSpeed),
    travelSpeed: clamp(s.travelSpeed, 20, 500, d.travelSpeed),
    retractLength: clamp(s.retractLength, 0, 10, d.retractLength),
    retractSpeed: clamp(s.retractSpeed, 5, 100, d.retractSpeed),
    adhesion: oneOf(s.adhesion, ['none', 'skirt', 'brim'] as const, d.adhesion),
    brimWidth: clamp(s.brimWidth, 1, 30, d.brimWidth),
    minLayerTime: clamp(s.minLayerTime, 0, 60, d.minLayerTime),
    supportMode: oneOf(s.supportMode, ['none', 'everywhere', 'buildplate'] as const, d.supportMode),
    supportAngle: clamp(s.supportAngle, 20, 80, d.supportAngle),
    supportDensity: clamp(s.supportDensity, 5, 50, d.supportDensity),
    supportZGap: clamp(s.supportZGap, 0.1, 1, d.supportZGap),
    supportXYGap: clamp(s.supportXYGap, 0.2, 3, d.supportXYGap),
    vaseMode: bool(s.vaseMode, d.vaseMode),
    ironing: bool(s.ironing, d.ironing),
    filamentPrice: clamp(s.filamentPrice, 0, 500, d.filamentPrice),
    printerPower: clamp(s.printerPower, 0, 3000, d.printerPower),
    electricityPrice: clamp(s.electricityPrice, 0, 5, d.electricityPrice),
  };
}
