/// <reference types="vite/client" />
// The optimizer worker entry is built as an additional rollup *entry* of the main app build
// (see `rollupOptions.input` in vite.config.ts), so it shares the app's data / kit / engine
// chunks instead of Vite re-bundling a second private copy of the whole graph in a worker
// build (that duplication used to double dist/web/assets).
//
// - dev: Vite serves the TypeScript entry directly as an ES-module worker.
// - prod: the entry is emitted under the stable name `assets/optimizer-worker.js`
//   (via `output.entryFileNames`), so the URL can be a plain string. Do NOT write
//   `new Worker(new URL('./optimizer.worker.ts', import.meta.url))` anywhere: that pattern
//   makes Vite spawn a separate worker build and duplicate every chunk again.
export function createOptimizerWorker(): Worker {
  const base = import.meta.env.BASE_URL;
  const url = import.meta.env.DEV
    ? `${base}src/optimizer.worker.ts`
    : `${base}assets/optimizer-worker.js`;
  return new Worker(new URL(url, location.href), { type: 'module' });
}
