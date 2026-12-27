import type { Element, StatKey, Stats } from '../../engine/src/types.ts';
import charactersJson from './generated/characters.json' with { type: 'json' };
import lightConesJson from './generated/lightCones.json' with { type: 'json' };
import relicSetsJson from './generated/relicSets.json' with { type: 'json' };
import enemiesJson from './generated/enemies.json' with { type: 'json' };
import { getEnemyWikiIndex } from './enemyWiki-loader.ts';
export { loadEnemyWikiData } from './enemyWiki-loader.ts';
import enemyTablesJson from './generated/enemyTables.json' with { type: 'json' };
import enemySkillsMetaJson from './generated/enemySkills.meta.json' with { type: 'json' };
import { getLoadedEnemySkillSet, loadEnemySkillDataForIds } from './enemySkills-loader.ts';
import { loadCharacterDetailsForIds, loadAllCharacterDetails } from './characterData-loader.ts';
import { loadEnemyDetailsForIds, loadAllEnemyDetails } from './enemyData-loader.ts';
export { loadEnemySkillDataForIds } from './enemySkills-loader.ts';
import modesJson from './generated/modes.json' with { type: 'json' };
import provenanceJson from './generated/provenance.json' with { type: 'json' };

export const DATA_VERSION: string = provenanceJson.version;
export const PROVENANCE = provenanceJson;

export interface SkillData {
  id: string | null;
  name: string;
  tag: string;
  desc: string;
  descZhTw: string;
  energy?: number;
  sp?: number;
  toughness?: number;
  maxEnergy?: number;
  params: number[][];
  maxLevel: number;
}

export interface EidolonData {
  rank: number;
  name: string;
  desc: string;
  nameZhTw?: string;
  descZhTw?: string;
}

export interface EnhancedSkillData {
  name: string;
  desc: string;
  /** Level-major parameter table (rows = levels, columns = parameter slots) of the enhanced version. */
  params: number[][];
  /** All sub-entries of this point (e.g. 支離劍 + 無間劍樹, 無罅飛光 + 寒川映月). */
  subs: { name: string; desc: string }[];
  tags: string[];
}

/** 角色加強 (enhanced version) data from the official wiki's 加強後 section. */
export interface EnhancedData {
  skills: Partial<Record<'basic' | 'skill' | 'ult' | 'talent' | 'technique', EnhancedSkillData>>;
  bonusAbilities: { name: string; desc: string; req: string }[];
  /** Change list: each entry's title and the stripped 加強前 / 加強後 text. */
  changes: { title: string; detail: string }[];
}

export interface CharacterData {
  id: string;
  /** Technique category classified from the official technique text. */
  techniqueType: 'attack' | 'field' | 'buff';
  name: string;
  nameEn: string;
  rarity: number;
  path: string;
  element: Element;
  maxSp: number;
  stats: { HP: number; ATK: number; DEF: number; SPD: number; 'CRIT Rate': number; 'CRIT DMG': number };
  traces: Stats;
  skills: Partial<Record<'basic' | 'skill' | 'ult' | 'talent' | 'technique', SkillData>>;
  bonusAbilities: { name: string; desc: string; req: string }[];
  eidolons: EidolonData[];
  extraEidolon: { name: string; desc: string } | null;
  /** Present for characters that received the in-game 角色加強 enhancement. */
  enhanced: EnhancedData | null;
  hasMiyousheData: boolean;
}

export interface LightConeData {
  id: string;
  name: string;
  nameEn: string;
  rarity: number;
  path: string;
  stats: { HP: number; ATK: number; DEF: number };
  skill?: { name: string; desc: string; params: number[][] };
}

export interface RelicSetEffect {
  pieces: number;
  desc: string;
  stats: Stats;
}
export interface RelicSetData {
  id: string;
  name: string;
  type: 'cavern' | 'planar';
  effects: RelicSetEffect[];
}

export interface EnemyMods {
  hp: number;
  atk: number;
  def: number;
  spd: number;
  spdAdd: number;
  stance: number;
  eliteGroup: number;
  hardLevelGroup: number;
}

export interface EnemyData {
  id: string;
  parent: string;
  name: string;
  nameEn: string;
  rank: string;
  weaknesses: Element[];
  hpBase: number;
  atkBase: number;
  defBase: number;
  spdBase: number;
  stanceBase: number;
  statusResBase: number;
  maxPhase: number;
  phases: { phase_num: number; phase_max_hp_ratio: number }[] | null;
  mods: EnemyMods;
}

export interface EnemySkillRecordData {
  id: string;
  name: string;
  tag: string;
  desc: string;
  typeDesc: string;
  attackType: string;
  damageType: string;
  skillEffect: string;
  triggerKey: string;
  aiCd: number | null;
  aiIcd: number | null;
  phaseList: number[];
  paramList: number[];
  simpleParamList: number[];
  spHitBase: number | null;
  delayRatio: number | null;
  isThreat: boolean;
  extraEffectIds: string[];
  modifierList: unknown[];
  directMultiplierCandidate: number | null;
  multiplierEvidence: string;
}

export interface EnemyAIAxisData {
  type: string;
  skillName: string;
  initialCd: number | null;
  cd: number | null;
  checkScore: number | null;
  successScore: number | null;
}

export interface EnemyAIDecisionData {
  decisionName: string;
  weight: number | null;
  skillNames: string[];
  taskTypes: string[];
  targetSelectors: string[];
  axes: EnemyAIAxisData[];
  sequenceBased: boolean;
}

export interface EnemySkillSetData {
  id: string;
  name: string;
  skillIds: string[];
  summonIds: string[];
  templateId: string;
  aiPath: string;
  aiProfileStatus?: 'matched' | 'generic' | 'mismatch' | 'missing';
  aiSkillLinkStatus?: 'complete' | 'partial' | 'none';
  aiProfileWarnings?: string[];
  aiSkillCycles?: { phase: number; skills: string[]; transitions: { from: number; to: number; skillName: string }[]; loop: boolean }[];
  aiSkillSequence: unknown[];
  overrideAiSkillSequence: unknown[];
  sequenceSkillIds: string[];
  monsterStrategy: unknown[];
  overrideSkillParams: unknown[];
  dynamicValues: unknown[];
  customValues: unknown[];
  customValueTags: string[];
  aiDecisions: EnemyAIDecisionData[];
  skills: EnemySkillRecordData[];
}

export interface EnemyWikiData {
  type: string;
  attackElement?: Element;
  weaknesses?: Element[];
  /** Skill sets that replace the base set from the given phase (1-based phase number) onward. */
  skillPhases?: { phase: number; skills: { name: string; tag: string; desc: string }[] }[];
  series: string;
  speed: string;
  toughness?: number;
  resistances: Partial<Record<Element, number>>;
  skills: { name: string; tag: string; desc: string }[];
}

export const CHARACTERS = charactersJson.characters as unknown as Record<string, CharacterData>;
const loadedCharacterDetails = new Set<string>();

/** Load descriptive character data only for the characters present in the current team. */
export async function loadCharacterDataForIds(ids: readonly string[]): Promise<void> {
  await loadCharacterDetailsForIds(ids, (id, details) => {
    const character = CHARACTERS[id];
    if (!character) return;
    for (const [kind, text] of Object.entries(details.skills ?? {})) {
      const skill = character.skills[kind as keyof CharacterData['skills']];
      if (skill) { skill.desc = text.desc; skill.descZhTw = text.descZhTw; }
    }
    character.bonusAbilities = details.bonusAbilities;
    character.eidolons = details.eidolons;
    character.extraEidolon = details.extraEidolon;
    character.enhanced = details.enhanced as EnhancedData | null;
    loadedCharacterDetails.add(id);
  });
}

/** Test and offline export helper; normal browser flows should load team IDs only. */
export async function loadAllCharacterData(): Promise<void> {
  await loadAllCharacterDetails((id, details) => {
    const character = CHARACTERS[id];
    if (!character) return;
    for (const [kind, text] of Object.entries(details.skills ?? {})) {
      const skill = character.skills[kind as keyof CharacterData['skills']];
      if (skill) { skill.desc = text.desc; skill.descZhTw = text.descZhTw; }
    }
    character.bonusAbilities = details.bonusAbilities;
    character.eidolons = details.eidolons;
    character.extraEidolon = details.extraEidolon;
    character.enhanced = details.enhanced as EnhancedData | null;
    loadedCharacterDetails.add(id);
  });
}

export const LIGHT_CONES = lightConesJson.lightCones as unknown as Record<string, LightConeData>;
export const RELIC_SETS = relicSetsJson.relicSets as unknown as Record<string, RelicSetData>;
export const MAIN_AT15 = relicSetsJson.mainAt15 as unknown as Record<string, number>;
export const RELIC_SLOTS = relicSetsJson.slots as unknown as Record<'head' | 'hands' | 'body' | 'feet' | 'sphere' | 'rope', StatKey[]>;
export const SUB_ROLLS = relicSetsJson.subRolls as unknown as Record<string, number[]>;
export const ENEMIES = enemiesJson.enemies as unknown as Record<string, EnemyData>;
const loadedEnemyDetails = new Set<string>();

/** Load enemy stats, resistance and weakness data plus all recursively referenced summon prototypes. */
export async function loadEnemyDataForIds(enemyIds: readonly string[]): Promise<void> {
  let pending = [...new Set(enemyIds.map(String).filter(Boolean))];
  const visited = new Set<string>();
  for (let depth = 0; pending.length > 0 && depth < 6; depth++) {
    const current = pending.filter((id) => !visited.has(id));
    if (current.length === 0) break;
    current.forEach((id) => visited.add(id));
    await loadEnemySkillDataForIds(current);
    await loadEnemyDetailsForIds(current, (id, details) => {
      const enemy = ENEMIES[id];
      if (!enemy) return;
      Object.assign(enemy, details);
      loadedEnemyDetails.add(id);
    });
    pending = current.flatMap((id) => getLoadedEnemySkillSet(id)?.summonIds ?? []);
  }
}

/** Test and offline export helper; browser flows should use loadEnemyDataForIds. */
export async function loadAllEnemyData(): Promise<void> {
  await loadAllEnemyDetails((id, details) => {
    const enemy = ENEMIES[id];
    if (!enemy) return;
    Object.assign(enemy, details);
    loadedEnemyDetails.add(id);
  });
}
export const ENEMY_WIKI = getEnemyWikiIndex();
export const ENEMY_SKILLS_VERSION: string = enemySkillsMetaJson.version;
export const ENEMY_SKILLS_COVERAGE = (enemySkillsMetaJson.coverage ?? null) as null | {
  enemyCount: number;
  aiProfileCount: number;
  skillRecordCount: number;
  namedSkillCount: number;
  describedSkillCount: number;
  taggedSkillCount: number;
  typedSkillCount: number;
  identityWarningCount: number;
  aiSkillCycleCount: number;
};
export const MAIN_STATS_5 = {
  head: ['HP'] as StatKey[],
  hands: ['ATK'] as StatKey[],
  body: RELIC_SLOTS.body,
  feet: RELIC_SLOTS.feet,
  sphere: RELIC_SLOTS.sphere,
  rope: RELIC_SLOTS.rope,
};
export const MODES = modesJson.modes as unknown as Record<string, { id: string; name: string; nameEn: string; begin: string; end: string }[]>;

// ---------------------------------------------------------------------------------------------
// endgame mode config (Dimbreath stage tables: MoC / Pure Fiction / Apocalyptic Shadow / Peak)
// ---------------------------------------------------------------------------------------------
export { ENDGAME, getEndgameBuff, getEndgameStages, getEndgameBuffsForSeason } from './endgame.ts';
export type { EndgameData, EndgameMode, EndgameStage, EndgameBuff, EndgameMocStage, EndgameFictionStage, EndgameDoomStage, EndgamePeakLevel, EndgamePeakGroup, EndgamePeakBoss } from './endgame.ts';

// ---------------------------------------------------------------------------------------------
// endgame scenario presets (crawled from hsr-trend.cduyzh.top prerender-state)
// ---------------------------------------------------------------------------------------------
export interface ScenarioMonster { id: string; name: string; level: number; count: number; unitHp: number; hpMultiplier: number; waveMultiplier: number; hardLevelGroup: number; eliteGroup: number; spd: number; toughness: number; weak: Element[]; resist: Element[] }
export interface ScenarioWave { waveIndex: number; waveMultiplier: number; waveHp: number; eliteGroup: number; hpEliteGroup: number; monsters: ScenarioMonster[] }
export interface ScenarioGroup { key: string; name: string; sideHp: number; waves: ScenarioWave[]; invasion: { level: number; ratio: number; name: string; desc: string; totalCount: number } | null }
export interface ScenarioStage { key: string; name: string; stageNo: number; isBossStage: boolean; totalHp: number; groups: ScenarioGroup[] }
export interface ScenarioSeason { id: string; label: string; ver: string; isStar: boolean; hasInvasion: boolean; effects: { name: string; desc: string }[]; stages: ScenarioStage[] }
export const SCENARIO_MODES = ['moc', 'fiction', 'doom', 'peak'] as const;
export type ScenarioMode = (typeof SCENARIO_MODES)[number];
export const SCENARIO_MODE_LABEL: Record<ScenarioMode, string> = { moc: '混沌回憶', fiction: '虛構敘事', doom: '末日幻影', peak: '異相仲裁' };
/** Load the large scenario catalog on demand; sync-only fixtures live in scenarios-static.ts. */
let scenarioCatalogPromise: Promise<Record<ScenarioMode, ScenarioSeason[]>> | null = null;
export function loadScenarioCatalog(): Promise<Record<ScenarioMode, ScenarioSeason[]>> {
  if (!scenarioCatalogPromise) {
    scenarioCatalogPromise = import('./generated/scenarios.json', { with: { type: 'json' } })
      .then((module) => module.default.modes as unknown as Record<ScenarioMode, ScenarioSeason[]>);
  }
  return scenarioCatalogPromise;
}

export function getCharacter(id: string): CharacterData | undefined {
  return CHARACTERS[id];
}
export function getLightCone(id: string | null | undefined): LightConeData | undefined {
  return id ? LIGHT_CONES[id] : undefined;
}
export function getRelicSet(id: string | number | null | undefined): RelicSetData | undefined {
  return id == null ? undefined : RELIC_SETS[String(id)];
}
export function getEnemy(id: string): EnemyData | undefined {
  return ENEMIES[id];
}

export function isEnemyDataLoaded(id: string): boolean {
  return loadedEnemyDetails.has(id);
}
export function getEnemyWiki(name: string): EnemyWikiData | undefined {
  return ENEMY_WIKI[name];
}
export function getEnemySkillSet(enemyId: string): EnemySkillSetData | undefined {
  return getLoadedEnemySkillSet(enemyId);
}

/**
 * Value of one light-cone superimposition parameter: the tables are level-major
 * (`params[superimposition - 1][slot]`, 5 rows for S1–S5), matching the generated data.
 */
export function scalingParam(params: number[][] | undefined, variant: number, superimposition: number): number {
  if (!params || params.length === 0) return 0;
  const row = params[Math.min(params.length - 1, Math.max(0, superimposition - 1))];
  return row?.[variant] ?? 0;
}

/** Value of a skill parameter at a given skill level (1-based): `params[level-1][variant]`. */
export function skillParam(params: number[][] | undefined, level: number, variant = 0): number {
  if (!params || params.length === 0) return 0;
  const row = params[Math.min(params.length - 1, Math.max(0, level - 1))];
  return row?.[variant] ?? 0;
}

/** Reachable base skill level without eidolon level-ups: Basic 6, Skill / Ultimate / Talent 10. */
export const BASE_SKILL_LEVEL: Record<'basic' | 'skill' | 'ult' | 'talent', number> = { basic: 6, skill: 10, ult: 10, talent: 10 };

/**
 * Skill level to read from the param table. `requested` is clamped to the table (the game's
 * data holds up to 10 levels for Basic and 15 for the others, reachable with eidolon bonuses).
 */
export function skillLevel(character: CharacterData, kind: 'basic' | 'skill' | 'ult' | 'talent', requested?: number): number {
  const skill = character.skills[kind];
  const cap = skill?.maxLevel ?? 15;
  return Math.max(1, Math.min(cap, requested ?? BASE_SKILL_LEVEL[kind]));
}

// ---------------------------------------------------------------------------------------------
// relics (per-piece, game-style)
// ---------------------------------------------------------------------------------------------
export type RelicSlot = 'head' | 'hands' | 'body' | 'feet' | 'sphere' | 'rope';
export const RELIC_SLOTS_ALL: RelicSlot[] = ['head', 'hands', 'body', 'feet', 'sphere', 'rope'];
export const CAVERN_SLOTS: RelicSlot[] = ['head', 'hands', 'body', 'feet'];
export const PLANAR_SLOTS: RelicSlot[] = ['sphere', 'rope'];

export interface RelicSubStat {
  stat: StatKey;
  /** Final value shown in game (fraction for percent stats, flat for HP/ATK/DEF/SPD). */
  value: number;
}

export interface RelicPiece {
  slot: RelicSlot;
  /** Relic set id; null / undefined means the slot is empty. Cavern sets go on head/hands/body/feet, planar ornaments on sphere/rope. */
  setId?: string | null;
  /** Enhancement level 0–15 (5★ relic). Default 15. */
  level?: number;
  /** Main stat (ignored for head = flat HP and hands = flat ATK, which are fixed). */
  main?: StatKey;
  /** Up to 4 sub-stats with their final values. */
  subs?: RelicSubStat[];
}

export interface RelicLoadout {
  pieces?: RelicPiece[];
}

const MAIN_BASE = relicSetsJson.mainBase as unknown as Record<string, { base: number; inc: number }>;

/** Main-stat value of a 5★ relic at enhancement level `level` (0–15). */
export function relicMainValue(stat: StatKey, level = 15): number {
  const entry = MAIN_BASE[stat];
  if (!entry) return 0;
  const lv = Math.max(0, Math.min(15, level));
  return Math.round((entry.base + entry.inc * lv) * 1e6) / 1e6;
}

/** Main stat of a slot: fixed for head (HP) and hands (ATK); the chosen one otherwise (falls back to the first option). */
export function relicMainStat(piece: RelicPiece): StatKey {
  if (piece.slot === 'head') return 'HP';
  if (piece.slot === 'hands') return 'ATK';
  const allowed = RELIC_SLOTS[piece.slot];
  const chosen = piece.main ?? allowed[0];
  return allowed.includes(chosen) ? chosen : allowed[0];
}

/** Flat HP / ATK / DEF / SPD from relics are pre-flat (equipment) stats: HP_F / ATK_F / DEF_F / SPD_F. */
const FLAT_TO_EQUIP: Partial<Record<StatKey, StatKey>> = { HP: 'HP_F', ATK: 'ATK_F', DEF: 'DEF_F', SPD: 'SPD_F' };
function addStatValue(out: Stats, stat: StatKey, value: number): void {
  if (!value) return;
  const key: StatKey = FLAT_TO_EQUIP[stat] ?? stat;
  out[key] = (out[key] ?? 0) + value;
}

/**
 * Pieces per set. Only the four cavern slots count toward cavern sets and only the two planar
 * slots toward planar (ornament) sets, so 2+2 cavern splits and 4+2 builds both work.
 */
export function relicSetCounts(loadout: RelicLoadout): { cavern: Record<string, number>; planar: Record<string, number> } {
  const cavern: Record<string, number> = {};
  const planar: Record<string, number> = {};
  for (const piece of loadout.pieces ?? []) {
    if (!piece.setId) continue;
    const set = getRelicSet(piece.setId);
    if (!set) continue;
    if (set.type === 'cavern' && CAVERN_SLOTS.includes(piece.slot)) cavern[set.id] = (cavern[set.id] ?? 0) + 1;
    if (set.type === 'planar' && PLANAR_SLOTS.includes(piece.slot)) planar[set.id] = (planar[set.id] ?? 0) + 1;
  }
  return { cavern, planar };
}

/** Per-piece main and sub stats (no set effects). */
export function relicPieceStats(loadout: RelicLoadout): Stats {
  const out: Stats = {};
  for (const piece of loadout.pieces ?? []) {
    if (!piece.setId) continue;
    const main = relicMainStat(piece);
    addStatValue(out, main, relicMainValue(main, piece.level ?? 15));
    for (const sub of piece.subs ?? []) addStatValue(out, sub.stat, sub.value);
  }
  return out;
}

/** Stat-only parts of active relic set effects (conditional/threshold sets live in relicConditions.ts). */
export function relicSetStats(loadout: RelicLoadout): Stats {
  const out: Stats = {};
  const { cavern, planar } = relicSetCounts(loadout);
  const applySet = (id: string, count: number): void => {
    const set = getRelicSet(id);
    for (const effect of set?.effects ?? []) {
      if (count < effect.pieces) continue;
      for (const [stat, value] of Object.entries(effect.stats)) addStatValue(out, stat as StatKey, value);
    }
  };
  for (const [id, count] of Object.entries(cavern)) applySet(id, count);
  for (const [id, count] of Object.entries(planar)) applySet(id, count);
  return out;
}

/** Stat contributions of a relic loadout: per-piece main (at the piece's level) + sub-stats + active set stat bonuses. */
export function relicStats(loadout: RelicLoadout): Stats {
  const out: Stats = {};
  for (const part of [relicPieceStats(loadout), relicSetStats(loadout)]) {
    for (const [key, value] of Object.entries(part)) {
      if (value) out[key as StatKey] = (out[key as StatKey] ?? 0) + value;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// enemies
// ---------------------------------------------------------------------------------------------
export interface EnemyStatOptions {
  level: number;
  /** Wave growth multiplier ("成長加成"); 1 = no extra multiplier. */
  growth?: number;
  /** Override HardLevelGroup. */
  hardGroup?: number;
  /** Override EliteGroup. */
  eliteGroup?: number;
}

export interface ComputedEnemyStats {
  /** Total HP across all phases. */
  hp: number;
  /** HP bar of each phase, in order (length 1 for single-phase enemies). */
  phaseHps: number[];
  atk: number;
  def: number;
  spd: number;
  /** Display toughness (the unit of the wiki's "韌性" and skill "削韌" tags). */
  maxToughness: number;
  weaknesses: Element[];
  resistances: Partial<Record<Element, number>>;
  effectRes: number;
  rank: string;
  wikiType: string;
}

export interface EnemyTables {
  hardTable: Record<string, { atk: number; def: number; hp: number; spd: number; stance: number; statusRes?: number; statusProb?: number }>;
  eliteTable: Record<string, { atk: number; def: number; hp: number; spd: number; stance: number }>;
}
const tables = enemyTablesJson as unknown as EnemyTables;

/** Resolve an enemy prototype to concrete stats for a scenario (level, growth and group multipliers). */
export function computeEnemyStats(enemyId: string, options: EnemyStatOptions): ComputedEnemyStats | undefined {
  const enemy = ENEMIES[enemyId];
  if (!enemy || !loadedEnemyDetails.has(enemyId)) return undefined;
  const hard = tables.hardTable[`${options.hardGroup ?? enemy.mods.hardLevelGroup}:${options.level}`];
  const elite = tables.eliteTable[String(options.eliteGroup ?? enemy.mods.eliteGroup)] ?? { atk: 1, def: 1, hp: 1, spd: 1, stance: 1 };
  const hardRatio = hard ?? { atk: 1, def: 1, hp: 1, spd: 1, stance: 1, statusRes: 0 };
  const growth = options.growth ?? 1;
  const wiki = getEnemyWiki(enemy.name);
  // Multi-phase bosses: each phase is its own HP bar = unit HP × phase_max_hp_ratio.
  const unitHp = enemy.hpBase * enemy.mods.hp * hardRatio.hp * elite.hp * growth;
  const phaseHps = enemy.phases && enemy.phases.length > 1 ? enemy.phases.map((phase) => Math.round(unitHp * phase.phase_max_hp_ratio)) : [Math.round(unitHp)];
  return {
    hp: phaseHps.reduce((sum, value) => sum + value, 0),
    phaseHps,
    atk: Math.round(enemy.atkBase * enemy.mods.atk * hardRatio.atk * elite.atk),
    def: Math.round(enemy.defBase * enemy.mods.def * hardRatio.def * elite.def),
    spd: Math.round(enemy.spdBase * enemy.mods.spd + enemy.mods.spdAdd),
    maxToughness: Math.round((enemy.stanceBase * enemy.mods.stance * hardRatio.stance * elite.stance / 3) * 100) / 100,
    weaknesses: enemy.weaknesses,
    resistances: wiki?.resistances ?? {},
    effectRes: Math.min(1, (enemy.statusResBase ?? 0) + (hardRatio.statusRes ?? 0)),
    rank: enemy.rank,
    wikiType: wiki?.type ?? '',
  };
}

/** Search enemy prototypes by (simplified) Chinese or English name; returns the most distinct hits. */
export function searchEnemies(query: string, limit = 40): EnemyData[] {
  const q = query.trim().toLowerCase();
  const hits: EnemyData[] = [];
  const seen = new Set<string>();
  for (const enemy of Object.values(ENEMIES)) {
    if (q && !enemy.name.toLowerCase().includes(q) && !enemy.nameEn.toLowerCase().includes(q)) continue;
    // One representative per (name, hp multiplier) keeps the list readable.
    const key = `${enemy.name}:${enemy.mods?.hp ?? 'index'}:${enemy.rank}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push(enemy);
    if (hits.length >= limit) break;
  }
  return hits;
}

/** Ranks ordered weakest → strongest, for generic enemy AI. */
export const ENEMY_RANK_POWER: Record<string, number> = { Minion: 1, MinionLv2: 2, Elite: 3, LittleBoss: 4, BigBoss: 5 };
