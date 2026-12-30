import type { OptimizeOptions, OptimizeResult } from '../../../packages/optimizer/src/index.ts';
import type { SimConfig } from '../../../packages/kits/src/index.ts';

interface OptimizeRequest {
  requestId: number;
  config: SimConfig;
  options: OptimizeOptions;
}
interface OptimizeResponse {
  requestId: number;
  result?: OptimizeResult;
  error?: string;
}
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<OptimizeRequest>) => void) | null;
  postMessage(message: OptimizeResponse): void;
};
workerScope.onmessage = async (event) => {
  const { requestId, config, options } = event.data;
  try {
    const { loadCharacterDataForIds, loadEnemyDataForIds } = await import('../../../packages/data/src/index.ts');
    const { loadEnemyWikiData } = await import('../../../packages/data/src/enemyWiki-loader.ts');
    const { loadCharacterKits } = await import('../../../packages/kits/src/registry.ts');
    const teamIds = config.team.map((member) => member.characterId);
    await Promise.all([
      loadCharacterDataForIds(teamIds),
      loadEnemyDataForIds(config.enemies.map((enemy) => enemy.enemyId)),
      loadEnemyWikiData(),
      loadCharacterKits(teamIds),
    ]);
    const { optimizeActions } = await import('../../../packages/optimizer/src/index.ts');
    const result = optimizeActions(config, options);
    workerScope.postMessage({ requestId, result });
  } catch (error) {
    workerScope.postMessage({ requestId, error: error instanceof Error ? error.message : String(error) });
  }
};
