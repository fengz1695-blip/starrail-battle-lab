/**
 * Normalize Dimbreath's endgame-mode configuration tables into one generated JSON: the per-season
 * stage lists of Memory of Chaos (混沌回憶), Pure Fiction (虛構敘事) and Apocalyptic Shadow
 * (末日幻影) plus their MazeBuff environment buffs (记忆紊流 / fever / 坚防守备), the Anomaly
 * Arbitration (異相仲裁) peak levels, groups and bosses, and the MoC invasion debuff texts.
 * Stage text hashes are resolved through TextMapCHS; descriptions keep the raw #1[i] placeholders.
 * Buff rows are kept to the union the endgame modes actually reference so the file stays focused.
 */
import { DIMBREATH_LICENSE, DIMBREATH_PROJECT_URL } from '../lib/dimbreath.ts';
import { PINNED_DATA_VERSION } from '../lib/version.ts';

export interface EndgameBuff {
  id: number;
  name: string;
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
  /** MazeBuff ids of the level's stage mechanics (see peak.bosses.hardTags for the 绝境 variants). */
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

type JsonRow = Record<string, any>;

function textHash(value: unknown, textMap: Record<string, unknown>): string {
  const hash = value && typeof value === 'object' ? (value as JsonRow).Hash : value;
  if (hash == null) return '';
  const mapped = textMap[String(hash)];
  return typeof mapped === 'string' ? mapped : '';
}

function numberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'number' ? item : (item && typeof item === 'object' ? (item as JsonRow).Value : undefined)))
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
}

/** Peak tables mix numeric ids and enum strings; keep each entry's own type. */
function scalarList(value: unknown): (number | string)[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'number' || typeof item === 'string') as (number | string)[];
}

function stageBase(row: JsonRow, textMap: Record<string, unknown>): { id: number; groupId: number; name: string; floor: number; stageNum: number; mazeBuffId: number; challengeTargetIds: number[] } {
  return {
    id: Number(row.ID),
    groupId: Number(row.GroupID),
    name: textHash(row.Name, textMap),
    floor: Number(row.Floor ?? 0),
    stageNum: Number(row.StageNum ?? 0),
    mazeBuffId: Number(row.MazeBuffID ?? 0),
    challengeTargetIds: numberList(row.ChallengeTargetID),
  };
}

export function buildEndgame(args: {
  mazeBuff: unknown[];
  challengeMazeConfig: unknown[];
  challengeStoryMazeConfig: unknown[];
  challengeStoryMazeExtra: unknown[];
  challengeBossMazeConfig: unknown[];
  challengeBossMazeExtra: unknown[];
  challengePeakConfig: unknown[];
  challengePeakGroupConfig: unknown[];
  challengePeakBossConfig: unknown[];
  challengePeakCommonConst: unknown[];
  stageInvasionBuff: unknown[];
  textMapCHS: Record<string, unknown>;
  revision: string;
}): EndgameData {
  const textMap = args.textMapCHS ?? {};
  const mazeBuff = args.mazeBuff.map((value) => (value && typeof value === 'object' ? value as JsonRow : {}));

  // Buff selection: everything the endgame modes reference — stage MazeBuffIDs, peak boss buff
  // lists, invasion debuffs, the whole FantasticStory (PF fever) binding family, and the peak
  // stage mechanics tagged in ChallengePeakConfig / ChallengePeakBossConfig (3033xxx ids that no
  // MazeBuffID column points at).
  const wanted = new Set<number>();
  for (const rows of [args.challengeMazeConfig, args.challengeStoryMazeConfig, args.challengeBossMazeConfig, args.stageInvasionBuff]) {
    for (const value of rows) {
      const row = value && typeof value === 'object' ? value as JsonRow : {};
      if (row.MazeBuffID) wanted.add(Number(row.MazeBuffID));
    }
  }
  for (const value of args.challengePeakBossConfig) {
    const row = value && typeof value === 'object' ? value as JsonRow : {};
    for (const id of numberList(row.BuffList)) wanted.add(id);
    for (const id of scalarList(row.HardTagList)) if (typeof id === 'number') wanted.add(id);
  }
  for (const value of args.challengePeakConfig) {
    const row = value && typeof value === 'object' ? value as JsonRow : {};
    for (const id of scalarList(row.TagList)) if (typeof id === 'number') wanted.add(id);
  }
  for (const row of mazeBuff) {
    if (String(row.InBattleBindingKey ?? '').startsWith('FantasticStory_BaseAbility_')) wanted.add(Number(row.ID));
  }

  const buffs = mazeBuff
    .filter((row) => wanted.has(Number(row.ID)))
    .map((row) => ({
      id: Number(row.ID),
      name: textHash(row.BuffName, textMap),
      desc: textHash(row.BuffDesc, textMap) || textHash(row.BuffDescBattle, textMap),
      params: numberList(row.ParamList),
      modifierName: String(row.ModifierName ?? ''),
      bindingType: String(row.InBattleBindingType ?? ''),
      bindingKey: String(row.InBattleBindingKey ?? ''),
      mazeBuffType: String(row.MazeBuffType ?? ''),
    }))
    .sort((a, b) => a.id - b.id);

  const storyExtraById = new Map(args.challengeStoryMazeExtra.map((value) => [Number((value as JsonRow).ID), value as JsonRow]));
  const fiction: EndgameFictionStage[] = args.challengeStoryMazeConfig.map((value) => {
    const row = value as JsonRow;
    const extra = storyExtraById.get(Number(row.ID));
    return {
      ...stageBase(row, textMap),
      turnLimit: extra && typeof extra.TurnLimit === 'number' ? extra.TurnLimit : null,
      clearScore: extra && typeof extra.ClearScore === 'number' ? extra.ClearScore : null,
      battleTargetIds: numberList(extra?.BattleTargetID),
    };
  }).sort((a, b) => a.id - b.id);

  const bossExtraById = new Map(args.challengeBossMazeExtra.map((value) => [Number((value as JsonRow).ID), value as JsonRow]));
  const doom: EndgameDoomStage[] = args.challengeBossMazeConfig.map((value) => {
    const row = value as JsonRow;
    const extra = bossExtraById.get(Number(row.ID));
    const bossIds = extra
      ? Object.keys(extra)
        .filter((key) => /^MonsterID\d+$/.test(key) && typeof extra[key] === 'number' && extra[key] > 0)
        .sort((a, b) => Number(a.slice('MonsterID'.length)) - Number(b.slice('MonsterID'.length)))
        .map((key) => extra[key])
      : [];
    return { ...stageBase(row, textMap), bossIds };
  }).sort((a, b) => a.id - b.id);

  const peakConstByName = new Map(args.challengePeakCommonConst.map((value) => [String((value as JsonRow).ConstValueName ?? ''), value as JsonRow]));
  const peakConst = (name: string): number => {
    const value = peakConstByName.get(name)?.Value;
    return value && typeof value === 'object' && typeof (value as JsonRow).IntValue === 'number' ? (value as JsonRow).IntValue : 0;
  };

  return {
    version: PINNED_DATA_VERSION,
    source: { project: 'Dimbreath / TurnBasedGameData', revision: args.revision, url: DIMBREATH_PROJECT_URL, license: DIMBREATH_LICENSE },
    generatedAt: new Date().toISOString(),
    buffs,
    stages: {
      moc: args.challengeMazeConfig.map((value) => ({ ...stageBase(value as JsonRow, textMap), cycleLimit: typeof (value as JsonRow).ChallengeCountDown === 'number' ? (value as JsonRow).ChallengeCountDown : null })).sort((a, b) => a.id - b.id),
      fiction,
      doom,
    },
    peak: {
      levels: args.challengePeakConfig.map((value) => {
        const row = value as JsonRow;
        return {
          id: Number(row.ID),
          title: textHash(row.Title, textMap),
          normalTargets: scalarList(row.NormalTargetList),
          damageTypes: scalarList(row.DamageType).filter((item): item is string => typeof item === 'string'),
          eventIds: numberList(row.EventIDList),
          tags: scalarList(row.TagList),
          progress: numberList(row.ProgressValueList),
          hpProgress: numberList(row.HPProgressValueList),
        };
      }).sort((a, b) => a.id - b.id),
      groups: args.challengePeakGroupConfig.map((value) => {
        const row = value as JsonRow;
        return { id: Number(row.ID), title: textHash(row.Title, textMap), preLevelIds: numberList(row.PreLevelIDList), bossLevelId: Number(row.BossLevelID ?? 0) };
      }).sort((a, b) => a.id - b.id),
      bosses: args.challengePeakBossConfig.map((value) => {
        const row = value as JsonRow;
        return {
          id: Number(row.ID),
          hardTitle: textHash(row.HardTitle, textMap),
          buffIds: numberList(row.BuffList),
          hardTarget: typeof row.HardTarget === 'number' ? row.HardTarget : null,
          hardEventIds: numberList(row.HardEventIDList),
          hardTags: scalarList(row.HardTagList),
        };
      }).sort((a, b) => a.id - b.id),
      consts: {
        mobTurnLimit: peakConst('ChallengePeak_Mob_Turn_Limit'),
        bossTurnLimit: peakConst('ChallengePeak_Boss_Turn_Limit'),
        hardBossTurnLimit: peakConst('ChallengePeak_HardBoss_Turn_Limit'),
      },
    },
    invasions: args.stageInvasionBuff.map((value) => {
      const row = value as JsonRow;
      return { id: Number(row.InvasionID), mazeBuffId: Number(row.MazeBuffID ?? 0), desc: textHash(row.InvasionDesc, textMap) };
    }).sort((a, b) => a.id - b.id),
  };
}
