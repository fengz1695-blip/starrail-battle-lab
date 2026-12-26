import type { EnemySkillSetData } from './index.ts';
type EnemySkillShardModule = { default: { enemies: Record<string, EnemySkillSetData> } };
type ShardLoader = () => Promise<EnemySkillShardModule>;
const SHARD_LOADERS: ShardLoader[] = [
  () => import('./generated/enemySkillShards/00.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/01.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/02.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/03.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/04.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/05.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/06.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/07.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/08.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/09.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/10.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/11.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/12.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/13.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/14.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/15.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/16.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/17.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/18.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/19.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/20.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/21.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/22.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/23.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/24.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/25.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/26.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/27.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/28.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/29.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/30.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
  () => import('./generated/enemySkillShards/31.json', { with: { type: 'json' } }) as Promise<EnemySkillShardModule>,
];

const loadedEnemySkills = new Map<string, EnemySkillSetData>();
const loadedShardPromises = new Map<number, Promise<void>>();

function shardIndexForEnemyId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % SHARD_LOADERS.length;
}

async function loadShard(index: number): Promise<void> {
  if (index < 0 || index >= SHARD_LOADERS.length) return;
  const existing = loadedShardPromises.get(index);
  if (existing) return existing;
  const promise = SHARD_LOADERS[index]().then((module) => {
    for (const [id, record] of Object.entries(module.default.enemies)) loadedEnemySkills.set(id, record);
  }).catch((error) => {
    loadedShardPromises.delete(index);
    throw error;
  });
  loadedShardPromises.set(index, promise);
  return promise;
}

/** Load only the enemy skill shards required by a battle, including recursively referenced summons. */
export async function loadEnemySkillDataForIds(enemyIds: readonly string[]): Promise<void> {
  let pending = [...new Set(enemyIds.map(String).filter(Boolean))];
  const visited = new Set<string>();
  for (let depth = 0; pending.length > 0 && depth < 5; depth++) {
    const current = pending.filter((id) => !visited.has(id));
    if (current.length === 0) break;
    for (const id of current) visited.add(id);
    const shardIndexes = [...new Set(current.map(shardIndexForEnemyId))];
    await Promise.all(shardIndexes.map(loadShard));
    pending = current.flatMap((id) => loadedEnemySkills.get(id)?.summonIds ?? []);
  }
}

/** Test / data-maintenance helper; browser code should use loadEnemySkillDataForIds. */
export async function loadAllEnemySkillData(): Promise<void> {
  await Promise.all(SHARD_LOADERS.map((_load, index) => loadShard(index)));
}

export function getLoadedEnemySkillSet(enemyId: string): EnemySkillSetData | undefined {
  return loadedEnemySkills.get(enemyId);
}

export function getLoadedEnemySkillShardCount(): number {
  return loadedShardPromises.size;
}
