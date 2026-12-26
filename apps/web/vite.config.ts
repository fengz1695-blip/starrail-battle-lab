import { defineConfig } from 'vite';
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
  // Enemy skill shards are intentionally separate dynamic chunks. Do not fold them into the
  // static game-data chunk, or the browser will download all 13+ MB on first paint again.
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

export default defineConfig({
  root,
  plugins: [react()],
  server: { port: 5173, strictPort: false, fs: { allow: [path.resolve(root, '..', '..')] } },
  worker: {
    format: 'es',
    rollupOptions: { output: { manualChunks: manualChunkForModule } },
  },
  build: {
    outDir: path.resolve(root, '..', '..', 'dist', 'web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: { manualChunks: manualChunkForModule },
    },
  },
});
