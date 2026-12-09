/**
 * Baut den Electron-Hauptprozess (desktop/main.ts) samt Server-Code und Abhängigkeiten
 * zu einer einzigen Datei. So braucht die fertige App keinen node_modules-Ordner.
 */
import { builtinModules } from 'node:module';
import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'desktop/main.ts',
    outDir: 'dist-desktop',
    emptyOutDir: true,
    target: 'node24',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: ['electron', ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: { format: 'es', entryFileNames: 'main.mjs' },
    },
  },
  ssr: { noExternal: true },
});
