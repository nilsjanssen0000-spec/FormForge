/**
 * Startet einen Slicer-Auftrag im Worker. Ein neuer Auftrag oder `cancel()` beendet den laufenden.
 */
import type { SliceJob, SliceOutcome, WorkerMessage } from './protocol.ts';

export class SlicerClient {
  private worker: Worker | null = null;
  private reject: ((err: Error) => void) | null = null;

  get busy(): boolean {
    return this.worker !== null;
  }

  run(job: SliceJob, onProgress: (fraction: number) => void): Promise<SliceOutcome> {
    this.cancel();
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'formforge-slicer' });
    this.worker = worker;
    return new Promise<SliceOutcome>((resolve, reject) => {
      this.reject = reject;
      const finish = () => {
        worker.terminate();
        if (this.worker === worker) {
          this.worker = null;
          this.reject = null;
        }
      };
      worker.addEventListener('message', (event: MessageEvent<WorkerMessage>) => {
        const msg = event.data;
        if (msg.type === 'progress') onProgress(msg.fraction);
        else if (msg.type === 'done') {
          finish();
          resolve(msg);
        } else {
          finish();
          reject(new Error(msg.message));
        }
      });
      worker.addEventListener('error', (event) => {
        finish();
        reject(new Error(`Slicer konnte nicht gestartet werden: ${event.message || 'unbekannter Fehler'}`));
      });
      // Die Netzdaten werden kopiert (nicht übertragen), weil der Editor sie weiter braucht.
      worker.postMessage(job);
    });
  }

  cancel(): void {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    const reject = this.reject;
    this.reject = null;
    reject?.(new CancelledError());
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Abgebrochen.');
  }
}
