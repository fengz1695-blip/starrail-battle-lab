import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

function manualChunkForModule(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/');
  if (normalized.includes('/node_modules/react/') || normalized.includes('/node_modules/react-dom/') || normalized.includes('/node_modules/scheduler/')) return 'react-vendor';
  if (normalized.endsWith('/packages/optimizer/src/plan-driver.ts')) return 'plan-replay';
  if (normalized.includes('/packages/optimizer/src/')) return 'optimizer-core';
  if (normalized.includes('/packages/engine/src/')) return 'battle-engine';
  // Shard families are intentionally separate dynamic chunks. Do not fold them into the
  // static game-data chunk, or the browser will download all of them on first paint again.
  if (normalized.includes('/packages/data/src/generated/characterDetailShards/')) return undefined;
  if (normalized.includes('/packages/data/src/generated/enemyDataShards/')) return undefined;
  if (normalized.includes('/packages/data/src/generated/enemySkillShards/')) return undefined;
  if (normalized.endsWith('/packages/data/src/generated/characters.json')) return 'character-data';
  if (normalized.endsWith('/packages/data/src/generated/enemies.json')) return 'enemy-base-data';
  if (normalized.endsWith('/packages/data/src/generated/scenarios.json')) return 'scenario-data';
  if (normalized.endsWith('/packages/data/src/generated/enemyWiki.json')) return 'enemy-wiki-data';
  if (normalized.endsWith('/packages/data/src/generated/enemyTables.json')) return 'enemy-tables-data';
  if (normalized.endsWith('/packages/data/src/generated/lightCones.json')) return 'light-cone-data';
  if (normalized.endsWith('/packages/data/src/generated/relicSets.json')) return 'relic-data';
  if (normalized.endsWith('/packages/data/src/generated/modes.json')) return 'mode-data';
  if (normalized.endsWith('/packages/data/src/generated/provenance.json')) return 'provenance-data';
  if (normalized.endsWith('/packages/data/src/generated/enemySkills.meta.json')) return 'enemy-skill-meta';
  if (normalized.includes('/packages/data/src/generated/')) return 'game-data-core';
  if (normalized.includes('/packages/data/src/')) return 'data-runtime';
  if (normalized.includes('/packages/kits/src/registry.ts')) return 'kit-registry';
  if (normalized.includes('/packages/kits/src/team.ts')) return 'team-builder';
  if (normalized.includes('/packages/kits/src/characters.ts')) return 'legacy-character-kits';
  if (normalized.includes('/packages/kits/src/enemies.ts') || normalized.includes('/packages/kits/src/equipment.ts') || normalized.includes('/packages/kits/src/scenarioEffects.ts') || normalized.includes('/packages/kits/src/helpers.ts') || normalized.includes('/packages/kits/src/elation.ts') || normalized.includes('/packages/kits/src/relicConditions.ts') || normalized.includes('/packages/kits/src/analysis.ts')) return 'battle-kits-core';
  return undefined;
}

/**
 * Dev server only. The data package loads JSON on demand with
 * `import('./generated/x.json', { with: { type: 'json' } })`: Node needs the attribute, and a
 * production build turns the file into an ordinary JS module. The dev server, though, rewrites the
 * specifier to `…/x.json?import` (served as JavaScript) and keeps the attribute, so the browser asks
 * for a JSON module, receives `text/javascript` and refuses it ("Expected a JSON module script but
 * the server responded with a MIME type of text/javascript"). Vite already drops the attribute on
 * static JSON imports; this does the same for the dynamic ones.
 */
function devDynamicJsonImports(): Plugin {
  const attribute = /(\.json(?:\?import)?["'])\s*,\s*\{\s*with:\s*\{\s*type:\s*["']json["']\s*\}\s*\}/g;
  return {
    name: 'dev:dynamic-json-imports',
    apply: 'serve',
    enforce: 'post',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').includes('/packages/data/src/') || !/\.json(?:\?import)?["']\s*,\s*\{\s*with:/.test(code)) return null;
      return { code: code.replace(attribute, '$1'), map: null };
    },
  };
}

export default defineConfig({
  root,
  plugins: [react(), devDynamicJsonImports()],
  server: { port: 5173, strictPort: false, fs: { allow: [path.resolve(root, '..', '..')] } },
  build: {
    outDir: path.resolve(root, '..', '..', 'dist', 'web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    // Must stay disabled: with module preloading enabled Vite injects its `__vitePreload`
    // helper (which touches `document` at module top level) into shared chunks. The optimizer
    // worker entry loads those same chunks inside a worker scope where `document` is undefined.
    modulePreload: false,
    rollupOptions: {
      // The optimizer worker is an additional entry of the SAME rollup build, so it shares
      // the app's data / kit / engine chunks. A dedicated Vite worker build (the previous
      // `worker: { rollupOptions: ... }` setup) re-bundles the whole reachable graph into a
      // second private copy of every chunk and doubled dist/web/assets.
      input: {
        main: path.resolve(root, 'index.html'),
        'optimizer-worker': path.resolve(root, 'src', 'optimizer.worker.ts'),
      },
      output: {
        manualChunks: manualChunkForModule,
        entryFileNames: (chunk) => (chunk.name === 'optimizer-worker' ? 'assets/optimizer-worker.js' : 'assets/[name]-[hash].js'),
        // Shard JSON chunks all share basenames like `00`; prefix the family so listings stay readable.
        chunkFileNames: (chunk) => {
          const facade = chunk.facadeModuleId?.replaceAll('\\', '/') ?? '';
          if (facade.includes('/generated/characterDetailShards/')) return 'assets/character-shard-[name]-[hash].js';
          if (facade.includes('/generated/enemyDataShards/')) return 'assets/enemy-shard-[name]-[hash].js';
          if (facade.includes('/generated/enemySkillShards/')) return 'assets/enemy-skill-shard-[name]-[hash].js';
          return 'assets/[name]-[hash].js';
        },
      },
    },
  },
});
