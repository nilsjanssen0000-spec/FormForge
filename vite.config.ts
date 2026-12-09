import { defineConfig, type Plugin } from 'vite';
import { handleApi, loadDotEnv } from './server/api.ts';

/** Stellt die /api-Endpunkte auch im Entwicklungsserver bereit. */
function apiPlugin(): Plugin {
  return {
    name: 'text-to-stl-api',
    configureServer(server) {
      loadDotEnv(server.config.root);
      server.middlewares.use((req, res, next) => {
        handleApi(req, res)
          .then((handled) => {
            if (!handled) next();
          })
          .catch(next);
      });
    },
  };
}

export default defineConfig({
  plugins: [apiPlugin()],
  server: { port: 5180, host: 'localhost', strictPort: true },
  preview: { port: 5180, host: 'localhost' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  // Der Slicer läuft als ES-Modul-Worker (lädt Manifold/WASM selbst).
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
