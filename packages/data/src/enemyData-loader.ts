export type EnemyDetails = Pick<
  import('./index.ts').EnemyData,
  'weaknesses' | 'hpBase' | 'atkBase' | 'defBase' | 'spdBase' | 'stanceBase' | 'statusResBase' | 'mods'
>;

type ShardModule = { default: { enemies: Record<string, EnemyDetails> } };
type ShardLoader = () => Promise<ShardModule>;
const SHARD_LOADERS: ShardLoader[] = [
  () => import('./generated/enemyDataShards/00.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/01.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/02.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/03.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/04.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/05.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/06.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/07.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/08.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/09.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/10.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/11.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/12.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/13.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/14.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/15.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/16.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/17.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/18.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/19.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/20.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/21.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/22.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/23.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/24.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/25.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/26.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/27.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/28.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/29.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/30.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/enemyDataShards/31.json', { with: { type: 'json' } }) as Promise<ShardModule>,
];

const loaded = new Map<string, EnemyDetails>();
const shardPromises = new Map<number, Promise<void>>();
function shardIndex(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % SHARD_LOADERS.length;
}
async function loadShard(index: number): Promise<void> {
  const existing = shardPromises.get(index);
  if (existing) return existing;
  const pending = SHARD_LOADERS[index]().then((module) => {
    for (const [id, data] of Object.entries(module.default.enemies)) loaded.set(id, data);
  }).catch((error) => {
    shardPromises.delete(index);
    throw error;
  });
  shardPromises.set(index, pending);
  return pending;
}

export async function loadEnemyDetailsForIds(
  ids: readonly string[],
  apply: (id: string, details: EnemyDetails) => void,
): Promise<void> {
  const requested = [...new Set(ids.map(String).filter(Boolean))];
  const indexes = [...new Set(requested.map(shardIndex))];
  await Promise.all(indexes.map(loadShard));
  for (const id of requested) {
    const data = loaded.get(id);
    if (data) apply(id, data);
  }
}

export async function loadAllEnemyDetails(apply: (id: string, details: EnemyDetails) => void): Promise<void> {
  await Promise.all(SHARD_LOADERS.map((_loader, index) => loadShard(index)));
  for (const [id, details] of loaded) apply(id, details);
}
