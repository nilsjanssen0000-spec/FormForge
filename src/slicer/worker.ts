/// <reference lib="webworker" />
/**
 * Web Worker: slict im Hintergrund, damit die Oberfläche bedienbar bleibt.
 */
import { loadManifold } from '../geometry/manifold.ts';
import { writeGcode } from './gcode.ts';
import { normalizeSlicerSettings } from './settings.ts';
import { SliceError, sliceMesh } from './slice.ts';
import type { SliceJob, WorkerMessage } from './protocol.ts';

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => (self as DedicatedWorkerGlobalScope).postMessage(msg, transfer);

self.addEventListener('message', async (event: MessageEvent<SliceJob>) => {
  const job = event.data;
  try {
    const wasm = await loadManifold(job.wasmUrl);
    const settings = normalizeSlicerSettings(job.settings);
    const sliced = sliceMesh(wasm, { positions: job.positions, indices: job.indices, bed: job.bed }, settings, (p) =>
      post({ type: 'progress', fraction: p * 0.9 }),
    );
    const out = writeGcode(sliced, settings, { bed: job.bed, title: job.title, version: job.version });
    const p = out.preview;
    post({ type: 'done', gcode: out.gcode, stats: out.stats, preview: p, warnings: sliced.warnings }, [
      p.positions.buffer,
      p.types.buffer,
      p.layerEnds.buffer,
      p.layerZ.buffer,
    ]);
  } catch (err) {
    const message = err instanceof SliceError ? err.message : 'Slicen fehlgeschlagen: ' + (err instanceof Error ? err.message : String(err));
    if (!(err instanceof SliceError)) console.error('[slicer]', err);
    post({ type: 'error', message });
  }
});
