import type { EnemyWikiData } from './index.ts';

type EnemyWikiModule = { default: { enemyWiki: Record<string, EnemyWikiData> } };

const enemyWikiIndex: Record<string, EnemyWikiData> = {};
let pending: Promise<void> | undefined;

/**
 * Enemy wiki enrichment is only needed after a battle enemy is selected. Keep the 350 KB+
 * localized skill/rank supplement out of the first UI request and load it with battle data.
 */
export function loadEnemyWikiData(): Promise<void> {
  if (Object.keys(enemyWikiIndex).length > 0) return Promise.resolve();
  if (pending) return pending;
  pending = import('./generated/enemyWiki.json', { with: { type: 'json' } }).then((module) => {
    Object.assign(enemyWikiIndex, (module as unknown as EnemyWikiModule).default.enemyWiki);
  }).catch((error) => {
    pending = undefined;
    throw error;
  });
  return pending;
}

export function getEnemyWikiIndex(): Record<string, EnemyWikiData> {
  return enemyWikiIndex;
}
