import Module, { type ManifoldToplevel } from 'manifold-3d';

let instance: Promise<ManifoldToplevel> | null = null;

/**
 * Lädt das Manifold-WASM-Modul einmalig.
 * @param wasmUrl Im Browser die von Vite aufgelöste URL der manifold.wasm; in Node weglassen.
 */
export function loadManifold(wasmUrl?: string): Promise<ManifoldToplevel> {
  if (!instance) {
    instance = Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined).then((wasm) => {
      wasm.setup();
      return wasm;
    });
  }
  return instance;
}
