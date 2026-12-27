/**
 * Endgame-mode configuration extracted from Dimbreath/TurnBasedGameData (crawl via
 * `npm run crawl:endgame`, build via `npm run build:data`): per-season stage lists of
 * Memory of Chaos / Pure Fiction / Apocalyptic Shadow with their MazeBuff environment
 * buffs (记忆紊流, the PF fever family, 坚防守备), Anomaly Arbitration peak metadata and
 * the MoC invasion debuffs. When the crawl has not run, the generated file holds a
 * `version: 'not-crawled'` marker and empty lists; every helper then returns nothing.
 */
import endgameJson from './generated/endgame.json' with { type: 'json' };

export interface EndgameBuff {
  id: number;
  name: string;
  /** Raw game text; keeps the #1[i] placeholders and markup for the mechanics layer to fill. */
  desc: string;
  params: number[];
  modifierName: string;
  bindingType: string;
  bindingKey: string;
  mazeBuffType: string;
}

export interface EndgameMocStage {
  id: number;
  groupId: number;
  name: string;
  floor: number;
  stageNum: number;
  /** Cycle limit (ChallengeCountDown); null when the table row does not carry one. */
  cycleLimit: number | null;
  mazeBuffId: number;
  challengeTargetIds: number[];
}

export interface EndgameFictionStage {
  id: number;
  groupId: number;
  name: string;
  floor: number;
  stageNum: number;
  mazeBuffId: number;
  turnLimit: number | null;
  clearScore: number | null;
  battleTargetIds: number[];
  challengeTargetIds: number[];
}

export interface EndgameDoomStage {
  id: number;
  groupId: number;
  name: string;
  floor: number;
  stageNum: number;
  mazeBuffId: number;
  bossIds: number[];
  challengeTargetIds: number[];
}

export interface EndgamePeakLevel {
  id: number;
  title: string;
  normalTargets: (number | string)[];
  damageTypes: string[];
  eventIds: number[];
  /** MazeBuff ids of the level's stage mechanics (see EndgamePeakBoss.hardTags for the 绝境 variants). */
  tags: (number | string)[];
  progress: number[];
  hpProgress: number[];
}

export interface EndgamePeakGroup {
  id: number;
  title: string;
  /** The three knight levels that must be cleared before the boss level. */
  preLevelIds: number[];
  bossLevelId: number;
}

export interface EndgamePeakBoss {
  id: number;
  hardTitle: string;
  buffIds: number[];
  hardTarget: number | null;
  hardEventIds: number[];
  hardTags: (number | string)[];
}

export type EndgameMode = 'moc' | 'fiction' | 'doom';
export type EndgameStage = EndgameMocStage | EndgameFictionStage | EndgameDoomStage;

export interface EndgameData {
  version: string;
  source: { project: string; revision: string; url: string; license: string };
  generatedAt: string;
  buffs: EndgameBuff[];
  stages: { moc: EndgameMocStage[]; fiction: EndgameFictionStage[]; doom: EndgameDoomStage[] };
  peak: {
    levels: EndgamePeakLevel[];
    groups: EndgamePeakGroup[];
    bosses: EndgamePeakBoss[];
    consts: { mobTurnLimit: number; bossTurnLimit: number; hardBossTurnLimit: number };
  };
  invasions: { id: number; mazeBuffId: number; desc: string }[];
}

export const ENDGAME = endgameJson as unknown as EndgameData;

export function getEndgameBuff(id: number): EndgameBuff | undefined {
  return ENDGAME.buffs.find((buff) => buff.id === id);
}

export function getEndgameStages(mode: EndgameMode, seasonId: string | number | undefined): EndgameStage[] {
  if (seasonId == null) return [];
  const groupId = Number(seasonId);
  const stages: readonly EndgameStage[] = ENDGAME.stages[mode];
  return stages.filter((stage) => stage.groupId === groupId);
}

const FEVER_PREFIX = 'FantasticStory_BaseAbility_';
/** A season block root: the bare `FantasticStory_BaseAbility_<n>` key the stage table references. */
const FEVER_ROOT_KEY = /^FantasticStory_BaseAbility_\d+$/;

/**
 * The whole PF fever family of one theme: the stage's root MazeBuff row plus the contiguous rows
 * that follow it (…_BaseAddOn / …_BeforeFever / …_EnterFever) up to the next block root (a bare
 * `FantasticStory_BaseAbility_<n>` key with n divisible by 50) or the first row whose bindingKey
 * leaves the FantasticStory_BaseAbility_ prefix. `buffs` must be sorted by id.
 */
function feverFamily(rootId: number, buffs: EndgameBuff[]): EndgameBuff[] {
  const start = buffs.findIndex((buff) => buff.id === rootId);
  if (start < 0) return [];
  const family = [buffs[start]];
  for (let i = start + 1; i < buffs.length; i++) {
    const buff = buffs[i];
    if (buff.id !== buffs[i - 1].id + 1) break;
    if (!buff.bindingKey.startsWith(FEVER_PREFIX)) break;
    const isNextRoot = FEVER_ROOT_KEY.test(buff.bindingKey) && Number(buff.bindingKey.slice(FEVER_PREFIX.length)) % 50 === 0;
    if (isNextRoot) break;
    family.push(buff);
  }
  return family;
}

/**
 * Buff rows referenced by one season's stages. For Pure Fiction the stage rows point at the
 * season's fever root only, so the contiguous root → _BaseAddOn → _BeforeFever → _EnterFever
 * family is walked out (deduped by id). Returns [] when the crawl has not run.
 */
export function getEndgameBuffsForSeason(mode: EndgameMode, seasonId: string | number | undefined): EndgameBuff[] {
  const ids = new Set<number>();
  for (const stage of getEndgameStages(mode, seasonId)) {
    if (!stage.mazeBuffId) continue;
    ids.add(stage.mazeBuffId);
    if (mode === 'fiction') for (const buff of feverFamily(stage.mazeBuffId, ENDGAME.buffs)) ids.add(buff.id);
  }
  return ENDGAME.buffs.filter((buff) => ids.has(buff.id));
}
