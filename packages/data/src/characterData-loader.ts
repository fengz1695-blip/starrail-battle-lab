export interface CharacterDetails {
  skills: Record<string, { desc: string; descZhTw: string }>;
  bonusAbilities: { name: string; desc: string; req: string }[];
  eidolons: { rank: number; name: string; desc: string; nameZhTw?: string; descZhTw?: string }[];
  extraEidolon: { name: string; desc: string } | null;
  enhanced: unknown;
  servant?: unknown;
}

type ShardModule = { default: { characters: Record<string, CharacterDetails> } };
type ShardLoader = () => Promise<ShardModule>;
const SHARD_LOADERS: ShardLoader[] = [
  () => import('./generated/characterDetailShards/00.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/01.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/02.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/03.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/04.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/05.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/06.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/07.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/08.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/09.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/10.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/11.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/12.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/13.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/14.json', { with: { type: 'json' } }) as Promise<ShardModule>,
  () => import('./generated/characterDetailShards/15.json', { with: { type: 'json' } }) as Promise<ShardModule>,
];

const loaded = new Map<string, CharacterDetails>();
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
    for (const [id, data] of Object.entries(module.default.characters)) loaded.set(id, data);
  }).catch((error) => {
    shardPromises.delete(index);
    throw error;
  });
  shardPromises.set(index, pending);
  return pending;
}

export async function loadCharacterDetailsForIds(
  ids: readonly string[],
  apply: (id: string, details: CharacterDetails) => void,
): Promise<void> {
  const requested = [...new Set(ids.map(String).filter(Boolean))];
  const indexes = [...new Set(requested.map(shardIndex))];
  await Promise.all(indexes.map(loadShard));
  for (const id of requested) {
    const data = loaded.get(id);
    if (data) apply(id, data);
  }
}

export async function loadAllCharacterDetails(apply: (id: string, details: CharacterDetails) => void): Promise<void> {
  await Promise.all(SHARD_LOADERS.map((_loader, index) => loadShard(index)));
  for (const [id, details] of loaded) apply(id, details);
}
