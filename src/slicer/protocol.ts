/** Nachrichten zwischen Oberfläche und Slicer-Worker. */
import type { GcodeStats, PreviewData } from './gcode.ts';
import type { SlicerSettings } from './settings.ts';

export interface SliceJob {
  wasmUrl: string;
  positions: Float32Array;
  indices: Uint32Array;
  bed: { x: number; y: number; z: number };
  settings: SlicerSettings;
  title: string;
  version: string;
}

export type WorkerMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; gcode: string; stats: GcodeStats; preview: PreviewData; warnings: string[] }
  | { type: 'error'; message: string };

export type SliceOutcome = Extract<WorkerMessage, { type: 'done' }>;
