import { useEffect, useMemo, useRef, useState } from 'react';
import { advance, autoDriver, type Battle, type Driver, type StatKey } from '../../../packages/engine/src/index.ts';
import {
  CHARACTERS, CAVERN_SLOTS, ENEMIES, LIGHT_CONES, MAIN_STATS_5, MODES, RELIC_SETS,
  SCENARIO_MODES, SCENARIO_MODE_LABEL, loadScenarioCatalog,
  getCharacter, getLightCone, getEnemySkillSet, relicMainValue, relicSetCounts, computeEnemyStats, DATA_VERSION, ENEMY_SKILLS_VERSION, ENEMY_SKILLS_COVERAGE, loadCharacterDataForIds, loadEnemyDataForIds, loadEnemyWikiData, isEnemyDataLoaded,
  type EnemyData, type RelicLoadout, type RelicPiece, type RelicSlot, type ScenarioMode, type ScenarioGroup,
} from '../../../packages/data/src/index.ts';
import {
  SUPPORTED_CHARACTER_IDS, loadCharacterKits, createSimulation, effectiveSkillLevel, effectiveTechniqueType, getScenarioEffectSupport, isTrailblazeFellowship, previewAllyStats, previewStatSources, speedBreakpoints, turnTimes, SPEED_EFFECTS, relicThresholdChecks,
  PEAK_HARD_KEY, bossScriptStatus, peakChain, peakCycleLimit, peakSelection, peakStars, resolvePeakMechanics, scenarioContextOf, scenarioGauges,
  type AllyBuildConfig, type SimConfig, type ScenarioConfig, type ScenarioGaugeRow,
} from '../../../packages/kits/src/index.ts';
import type { OptimizeResult } from '../../../packages/optimizer/src/index.ts';
import { createOptimizerWorker } from './optimizerWorker.ts';

// ---------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------
const SLOT_ORDER: RelicSlot[] = ['head', 'hands', 'body', 'feet', 'sphere', 'rope'];
const SLOT_LABEL: Record<RelicSlot, string> = { head: '頭部', hands: '手部', body: '軀幹', feet: '腳部', sphere: '位面球', rope: '連結繩' };

const SUB_DEFS: { key: StatKey; label: string; pct: boolean }[] = [
  { key: 'SPD', label: '速度', pct: false },
  { key: 'ATK_F', label: '攻擊', pct: false },
  { key: 'HP_F', label: '生命', pct: false },
  { key: 'DEF_F', label: '防禦', pct: false },
  { key: 'ATK_P', label: '攻擊%', pct: true },
  { key: 'HP_P', label: '生命%', pct: true },
  { key: 'DEF_P', label: '防禦%', pct: true },
  { key: 'CR', label: '暴擊率', pct: true },
  { key: 'CD', label: '暴擊傷害', pct: true },
  { key: 'EHR', label: '效果命中', pct: true },
  { key: 'RES', label: '效果抵抗', pct: true },
  { key: 'BE', label: '擊破特攻', pct: true },
];
const SUB_IS_PCT: Partial<Record<StatKey, boolean>> = Object.fromEntries(SUB_DEFS.map((s) => [s.key, s.pct]));

const STAT_LABEL: Partial<Record<StatKey, string>> = {
  HP: '生命', ATK: '攻擊', DEF: '防禦', SPD: '速度', CR: '暴擊率', CD: '暴擊傷害', ERR: '能量恢復效率', BE: '擊破特攻', EHR: '效果命中', RES: '效果抵抗', OHB: '治療量加成', DMG_P: '全屬性增傷',
  Physical_DMG: '物理增傷', Fire_DMG: '火增傷', Ice_DMG: '冰增傷', Lightning_DMG: '雷增傷', Wind_DMG: '風增傷', Quantum_DMG: '量子增傷', Imaginary_DMG: '虛數增傷',
  VULN: '易傷', DOT_VULN: '持續傷害易傷', DOT_BOOST: '持續傷害增傷', ULT_VULN: '終結技易傷', TURN_VULN: '自身回合易傷', BREAK_VULN: '擊破易傷',
  CD_TAKEN: '暴傷易傷', FUA_VULN: '追加攻擊易傷', DEF_PEN: '防禦穿透', RES_PEN: '抗性穿透', EFFECT_RES_DOWN: '效果抵抗降低',
  FINAL_DMG: '最終傷害', DMG_REDUCTION: '傷害減免', AGGRO: '仇恨', BREAK_EFF: '擊破效率', BREAK_DMG_BOOST: '擊破/超擊破增傷', BASIC_VULN: '普攻易傷', ELATION: '歡愉度', ELATION_VULN: '歡愉易傷', MERRYMAKE: '增笑', SHIELD_BOOST: '護盾量提高', HEAL_RECEIVED: '受治療加成', WEAKEN: '虛弱（傷害降低）',
  Physical_RES_PEN: '物理抗性穿透', Fire_RES_PEN: '火抗性穿透', Ice_RES_PEN: '冰抗性穿透', Lightning_RES_PEN: '雷抗性穿透',
  Wind_RES_PEN: '風抗性穿透', Quantum_RES_PEN: '量子抗性穿透', Imaginary_RES_PEN: '虛數抗性穿透',
};
const ELEMENT_ICON_FILE: Record<string, string> = { Physical: 'Physical', Fire: 'Fire', Ice: 'Ice', Lightning: 'Thunder', Wind: 'Wind', Quantum: 'Quantum', Imaginary: 'Imaginary' };
const elementIconUrl = (el: string): string => `/assets/elements/${ELEMENT_ICON_FILE[el] ?? el}.png`;
const pathIconUrl = (p: string): string => `/assets/paths/${p}.png`;
const avatarUrl = (id?: string): string => (id ? `/assets/avatars/${id}.png` : '');
const CLONE_DRAFT = (d: AllyDraft): AllyDraft => JSON.parse(JSON.stringify(d)) as AllyDraft;
const PERCENT_STATS = new Set<StatKey>(['CR', 'CD', 'ERR', 'BE', 'EHR', 'RES', 'OHB', 'DMG_P', 'Physical_DMG', 'Fire_DMG', 'Ice_DMG', 'Lightning_DMG', 'Wind_DMG', 'Quantum_DMG', 'Imaginary_DMG', 'SHIELD_BOOST', 'BREAK_DMG_BOOST', 'BASIC_VULN', 'ELATION', 'ELATION_VULN', 'MERRYMAKE']);
const STAT_COLS: StatKey[] = ['HP', 'ATK', 'DEF', 'SPD', 'CR', 'CD', 'ERR', 'BE', 'EHR', 'RES'];
const fmtStat = (k: StatKey, v: number | undefined): string => {
  if (v === undefined || Math.abs(v) < 1e-9) return '—';
  return PERCENT_STATS.has(k) ? `${(v * 100).toFixed(1)}%` : v.toFixed(1);
};
const ELEMENT_LABEL: Record<string, string> = { Physical: '物理', Fire: '火', Ice: '冰', Lightning: '雷', Wind: '風', Quantum: '量子', Imaginary: '虛數' };
const PATH_LABEL: Record<string, string> = { Destruction: '毀滅', Hunt: '巡獵', Erudition: '智識', Harmony: '同諧', Nihility: '虛無', Preservation: '存護', Abundance: '豐饒', Remembrance: '記憶', Elation: '歡愉' };
const elZh = (e: string): string => ELEMENT_LABEL[e] ?? e;
const pathZh = (p: string): string => PATH_LABEL[p] ?? p;
const TECH_LABEL: Record<string, string> = { attack: '攻擊開場', field: '場地', buff: '強化' };
/** In-game kind of a summoned unit: 憖靈 for memosprites, 召喚物 for other summons, '' for characters and enemies. */
const summonLabel = (u: UnitSnap): string => (u.memosprite ? '憖靈' : u.summon ? '召喚物' : '');
/** Alternate forms of one character that cannot be in the same team: March 7th (Preservation / Hunt) and the Trailblazer's paths. */
const SAME_CHARACTER_FORMS: string[][] = [['1001', '1224'], ['8001', '8002', '8003', '8004', '8005', '8006', '8007', '8008', '8009', '8010']];
/** Every character id that is the same character as `id` (just `id` when it has no alternate forms). */
function formIdsOf(id: string): string[] {
  return SAME_CHARACTER_FORMS.find((group) => group.includes(id)) ?? [id];
}
/** Characters whose kit owns a summon / memosprite in battle (countdown timers excluded), for the summon checks of sets 318 / 323. */
const SUMMON_OWNER_IDS = new Set(['1204', '1112', '1222', '1414', '1402', '1407', '1409', '1413', '1415', '1512', '1514', '8007', '8008']);
/** Characters whose kit specifically summons an allied memosprite (憶靈), for set 323 永恆之地翁法羅斯. */
const MEMOSPRITE_OWNER_IDS = new Set(['1402', '1407', '1409', '1413', '1415', '1512', '8007', '8008']);
/** Characters whose Ultimate uses a special meter instead of ordinary Energy (`hasEnergyGauge === false`). */
const NON_ENERGY_CHAR_IDS = new Set(['1220', '1308', '1407', '1408', '1415', '1506', '1511']);

// ---------------------------------------------------------------------------------------------
// configuration drafts
// ---------------------------------------------------------------------------------------------
interface SubDraft { stat: StatKey | ''; value: number }
interface PieceDraft { setId: string; level: number; main: StatKey; subs: SubDraft[] }

interface AllyDraft {
  characterId: string;
  eidolon: number;
  extraEidolon: boolean;
  /** 角色加強 (enhanced kit) toggle; only meaningful when the character data has an enhanced version. */
  enhanced: boolean;
  levels: { basic: number; skill: number; ult: number; talent: number };
  lightConeId: string;
  superimposition: number;
  pieces: PieceDraft[];
  technique: boolean;
}

const LEVEL_KINDS = [
  { key: 'basic', label: '普攻', max: 10 },
  { key: 'skill', label: '戰技', max: 15 },
  { key: 'ult', label: '終結技', max: 15 },
  { key: 'talent', label: '天賦', max: 15 },
] as const;

function defaultMainFor(slot: RelicSlot, element: string): StatKey {
  switch (slot) {
    case 'head': return 'HP';
    case 'hands': return 'ATK';
    case 'body': return 'CR';
    case 'feet': return 'SPD';
    case 'sphere': return `${element}_DMG` as StatKey;
    default: return 'ATK_P';
  }
}

function defaultPieces(element: string): PieceDraft[] {
  return SLOT_ORDER.map((slot) => ({
    setId: '',
    level: 15,
    main: defaultMainFor(slot, element),
    subs: [{ stat: '' as const, value: 0 }, { stat: '' as const, value: 0 }, { stat: '' as const, value: 0 }, { stat: '' as const, value: 0 }],
  }));
}

/** Reference builds used by the demo presets: 4pc cavern set, 2pc planar set and main stats per slot. */
const STANDARD_BUILD: Record<string, { set4: string; set2: string; mains: Partial<Record<RelicSlot, StatKey>>; lightCone?: string }> = {
  '1102': { set4: '108', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ATK_P' }, lightCone: '23001' },
  '1101': { set4: '114', set2: '308', mains: { body: 'CD', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ERR' }, lightCone: '23003' },
  '1202': { set4: '102', set2: '302', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' }, lightCone: '21018' },
  '1106': { set4: '104', set2: '310', mains: { body: 'EHR', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ERR' }, lightCone: '21001' },
  '1204': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' }, lightCone: '23000' },
  '1009': { set4: '114', set2: '302', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' } },
  '1002': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ATK_P' } },
  '1001': { set4: '103', set2: '310', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'Ice_DMG', rope: 'DEF_P' }, lightCone: '21009' },
  '1105': { set4: '101', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '21000' },
  '1003': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ATK_P' }, lightCone: '23000' },
  '1013': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ATK_P' }, lightCone: '23000' },
  '1103': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' }, lightCone: '23000' },
  '1005': { set4: '102', set2: '303', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' }, lightCone: '21015' },
  '1306': { set4: '102', set2: '302', mains: { body: 'CD', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23003' },
  '1303': { set4: '114', set2: '302', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23019' },
  '1309': { set4: '114', set2: '302', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'ATK_P', rope: 'ERR' }, lightCone: '23026' },
  '1107': { set4: '105', set2: '301', mains: { body: 'CR', feet: 'ATK_P', sphere: 'Physical_DMG', rope: 'ATK_P' }, lightCone: '23002' },
  '1304': { set4: '106', set2: '301', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'DEF_P', rope: 'ERR' }, lightCone: '23023' },
  '1206': { set4: '111', set2: '307', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'BE' }, lightCone: '24001' },
  '1212': { set4: '104', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ATK_P' }, lightCone: '23014' },
  '1205': { set4: '113', set2: '301', mains: { body: 'CR', feet: 'HP_P', sphere: 'Wind_DMG', rope: 'HP_P' }, lightCone: '23014' },
  '1201': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'ATK_P', sphere: 'Quantum_DMG', rope: 'ATK_P' }, lightCone: '23000' },
  '1208': { set4: '106', set2: '302', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23011' },
  '1217': { set4: '114', set2: '302', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23017' },
  '1006': { set4: '108', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ERR' }, lightCone: '21015' },
  '1112': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ATK_P' }, lightCone: '24001' },
  '1203': { set4: '101', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'ATK_P', rope: 'ERR' }, lightCone: '23008' },
  '1211': { set4: '101', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '21000' },
  '1308': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' }, lightCone: '24003' },
  '1213': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ATK_P' }, lightCone: '23014' },
  '1004': { set4: '102', set2: '303', mains: { body: 'CR', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ERR' }, lightCone: '23004' },
  '1307': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ATK_P' }, lightCone: '23004' },
  '1310': { set4: '119', set2: '302', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'ATK_P', rope: 'BE' }, lightCone: '23014' },
  '1305': { set4: '117', set2: '306', mains: { body: 'CR', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ATK_P' }, lightCone: '23020' },
  '1218': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' }, lightCone: '23024' },
  '1222': { set4: '114', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'ATK_P', rope: 'ERR' }, lightCone: '23013' },
  '1209': { set4: '104', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ATK_P' }, lightCone: '23012' },
  '1104': { set4: '103', set2: '304', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'DEF_P', rope: 'DEF_P' }, lightCone: '23005' },
  '1210': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ATK_P' }, lightCone: '21015' },
  '1108': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ATK_P' }, lightCone: '21015' },
  '1207': { set4: '114', set2: '308', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ERR' }, lightCone: '23003' },
  '1109': { set4: '107', set2: '301', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ATK_P' }, lightCone: '23002' },
  '1110': { set4: '101', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '21000' },
  '1111': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' }, lightCone: '23004' },
  '1215': { set4: '114', set2: '308', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '21018' },
  '1214': { set4: '119', set2: '307', mains: { body: 'CR', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'BE' }, lightCone: '23014' },
  '1301': { set4: '101', set2: '302', mains: { body: 'OHB', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '21000' },
  '1312': { set4: '104', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ERR' }, lightCone: '23002' },
  '1008': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' } },
  '1223': { set4: '115', set2: '303', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' } },
  '1224': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ATK_P' } },
  '1302': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' } },
  '1221': { set4: '117', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' } },
  '1314': { set4: '108', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ATK_P' } },
  // Later additions: common community builds (signature cone only where it is unambiguous).
  '1402': { set4: '123', set2: '323', mains: { body: 'CD', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' }, lightCone: '23036' },
  '1407': { set4: '124', set2: '319', mains: { body: 'CD', feet: 'HP_P', sphere: 'HP_P', rope: 'HP_P' }, lightCone: '23040' },
  '1409': { set4: '125', set2: '320', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'HP_P' }, lightCone: '23042' },
  '1413': { set4: '127', set2: '323', mains: { body: 'CD', feet: 'HP_P', sphere: 'Ice_DMG', rope: 'HP_P' }, lightCone: '23049' },
  '1415': { set4: '130', set2: '323', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'HP_P' }, lightCone: '23052' },
  '1512': { set4: '121', set2: '323', mains: { body: 'HP_P', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23063' },
  '1511': { set4: '129', set2: '325', mains: { body: 'CD', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ATK_P' } },
  '1502': { set4: '129', set2: '325', mains: { body: 'CD', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ERR' } },
  '1503': { set4: '129', set2: '325', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'DEF_P', rope: 'ERR' } },
  '1505': { set4: '129', set2: '325', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' } },
  '1506': { set4: '129', set2: '325', mains: { body: 'CR', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'ATK_P' } },
  '1513': { set4: '129', set2: '325', mains: { body: 'CR', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ATK_P' } },
  '1014': { set4: '122', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ERR' } },
  '1015': { set4: '115', set2: '326', mains: { body: 'CD', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ATK_P' } },
  '1220': { set4: '120', set2: '306', mains: { body: 'CR', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ATK_P' }, lightCone: '23031' },
  '1225': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'BE' }, lightCone: '23035' },
  '1313': { set4: '121', set2: '317', mains: { body: 'CD', feet: 'SPD', sphere: 'ATK_P', rope: 'ERR' }, lightCone: '23034' },
  '1315': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Physical_DMG', rope: 'BE' }, lightCone: '23027' },
  '1317': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'BE' }, lightCone: '23033' },
  '1321': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'BE' } },
  '1401': { set4: '122', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ERR' }, lightCone: '23037' },
  '1403': { set4: '113', set2: '302', mains: { body: 'CD', feet: 'SPD', sphere: 'HP_P', rope: 'ERR' }, lightCone: '23038' },
  '1404': { set4: '113', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'HP_P', rope: 'HP_P' }, lightCone: '23045' },
  '1405': { set4: '122', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ATK_P' }, lightCone: '23041' },
  '1406': { set4: '116', set2: '303', mains: { body: 'CD', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ERR' }, lightCone: '23043' },
  '1408': { set4: '126', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' }, lightCone: '23044' },
  '1410': { set4: '116', set2: '303', mains: { body: 'EHR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ERR' }, lightCone: '23047' },
  '1412': { set4: '114', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Wind_DMG', rope: 'ERR' } },
  '1414': { set4: '128', set2: '304', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'DEF_P', rope: 'ERR' }, lightCone: '23051' },
  '1501': { set4: '134', set2: '324', mains: { body: 'CD', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' }, lightCone: '23053' },
  '1504': { set4: '115', set2: '306', mains: { body: 'CR', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ATK_P' } },
  '1507': { set4: '132', set2: '302', mains: { body: 'CD', feet: 'SPD', sphere: 'HP_P', rope: 'HP_P' }, lightCone: '23059' },
  '1508': { set4: '108', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Quantum_DMG', rope: 'ERR' } },
  '1509': { set4: '120', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' }, lightCone: '23062' },
  '1510': { set4: '131', set2: '301', mains: { body: 'CD', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' }, lightCone: '23060' },
  '1514': { set4: '134', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ATK_P' }, lightCone: '23066' },
  '1515': { set4: '114', set2: '302', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'ATK_P', rope: 'ERR' }, lightCone: '23067' },
  '8001': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' } },
  '8002': { set4: '102', set2: '301', mains: { body: 'CR', feet: 'SPD', sphere: 'Physical_DMG', rope: 'ATK_P' } },
  '8003': { set4: '103', set2: '304', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' } },
  '8004': { set4: '103', set2: '304', mains: { body: 'DEF_P', feet: 'SPD', sphere: 'Fire_DMG', rope: 'ERR' } },
  '8005': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'BE' } },
  '8006': { set4: '111', set2: '307', mains: { body: 'ATK_P', feet: 'SPD', sphere: 'Imaginary_DMG', rope: 'BE' } },
  '8007': { set4: '123', set2: '323', mains: { body: 'CD', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ERR' } },
  '8008': { set4: '123', set2: '323', mains: { body: 'CD', feet: 'SPD', sphere: 'Ice_DMG', rope: 'ERR' } },
  '8009': { set4: '129', set2: '325', mains: { body: 'CD', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' } },
  '8010': { set4: '129', set2: '325', mains: { body: 'CD', feet: 'SPD', sphere: 'Lightning_DMG', rope: 'ERR' } },
};

function equipStandardRelics(d: AllyDraft, withLightCone = false): AllyDraft {
  const build = STANDARD_BUILD[d.characterId];
  if (!build) return d;
  return {
    ...d,
    lightConeId: withLightCone && build.lightCone ? build.lightCone : d.lightConeId,
    pieces: d.pieces.map((p, i) => {
      const slot = SLOT_ORDER[i];
      return { ...p, setId: i < 4 ? build.set4 : build.set2, main: build.mains[slot] ?? p.main };
    }),
  };
}

function unequipAll(d: AllyDraft): AllyDraft {
  return { ...d, pieces: d.pieces.map((p) => ({ ...p, setId: '' })) };
}

function defaultDraft(characterId: string, standard = false): AllyDraft {
  const c = getCharacter(characterId)!;
  const base: AllyDraft = {
    characterId,
    eidolon: 0,
    extraEidolon: false,
    enhanced: false,
    levels: { basic: 6, skill: 10, ult: 10, talent: 10 },
    lightConeId: '',
    superimposition: 1,
    pieces: defaultPieces(c.element),
    technique: true,
  };
  return standard ? equipStandardRelics(base, true) : base;
}

function toRelicLoadout(d: AllyDraft): RelicLoadout {
  const pieces: RelicPiece[] = d.pieces.map((p, i) => ({
    slot: SLOT_ORDER[i],
    setId: p.setId || null,
    level: p.level,
    main: p.main,
    subs: p.subs.filter((s) => s.stat !== '' && s.value !== 0).map((s) => ({ stat: s.stat as StatKey, value: s.value })),
  }));
  return { pieces };
}

function toAllyConfig(d: AllyDraft): AllyBuildConfig {
  return {
    name: displayCharName(d.characterId),
    characterId: d.characterId,
    eidolon: d.eidolon,
    extraEidolon: d.extraEidolon,
    enhanced: d.enhanced,
    skillLevels: { ...d.levels },
    lightConeId: d.lightConeId || null,
    superimposition: d.superimposition,
    relics: toRelicLoadout(d),
    technique: d.technique,
  };
}

interface EnemyDraft { enemyId: string; level: number; growth: number; count: number; wave: number; hpMult: number; unitHp?: number; name?: string; hardGroup?: number; eliteGroup?: number }

const ENEMY_OPTIONS: EnemyData[] = (() => {
  const seen = new Set<string>();
  const out: EnemyData[] = [];
  for (const e of Object.values(ENEMIES)) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    out.push(e);
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
})();
const RANK_LABEL: Record<string, string> = { Minion: '小怪', MinionLv2: '小怪', Elite: '精英', LittleBoss: '首領', BigBoss: '首領' };

function defaultEnemy(): EnemyDraft {
  return { enemyId: '501211002', level: 85, growth: 1, count: 1, wave: 0, hpMult: 1 };
}

function presetSeele() {
  return { team: ['1102', '1101', '1202', '1106'].map((id) => defaultDraft(id, true)), enemies: [defaultEnemy()] };
}

// ---------------------------------------------------------------------------------------------
// frames: one snapshot per decision step for the replay player
// ---------------------------------------------------------------------------------------------
interface StatusSnap {
  id: string;
  name: string;
  stacks: number;
  remaining?: number;
  durationLabel?: string;
  kind: string;
  shield?: number;
  control?: string;
  stats?: { key: string; value: number }[];
}
interface UnitSnap {
  index: number;
  characterId?: string;
  name: string;
  side: 'ally' | 'enemy';
  element: string;
  summon: boolean;
  memosprite: boolean;
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  av: number;
  toughness: number;
  maxToughness: number;
  broken: boolean;
  /** Extra toughness pool (e.g. Fugue's 雲火昭) and its full size. */
  extraToughness?: number;
  extraToughnessMax?: number;
  alive: boolean;
  deployed: boolean;
  phase: number;
  phaseCount: number;
  statuses: StatusSnap[];
  stats: Record<string, number>;
  meterLabel?: string;
}
interface Frame {
  step: number;
  kind: string;
  label: string;
  actor?: number;
  ability?: string;
  targets?: number[];
  avBefore: number;
  totalAv: number;
  cycle: number;
  t: number;
  sp: number;
  techniquePoints: number;
  /** Elation (歡愉) resources: current 笑點 and whether 阿哈時刻 is resolving. */
  punchlines: number;
  ahaInstant: boolean;
  /** Live readouts of the mode mechanics (記憶紊流 segments, 戰意值…); empty outside those modes. */
  gauges: ScenarioGaugeRow[];
  log: Battle['st']['log'];
  units: UnitSnap[];
  outcome?: string;
}

function snapshot(b: Battle): UnitSnap[] {
  const out: UnitSnap[] = [];
  for (let i = 0; i < b.defs.length; i++) {
    const d = b.defs[i];
    const u = b.st.units[i];
    let st: Record<string, number> = {};
    try {
      st = Object.fromEntries(Object.entries(b.ctx.stats(i)).filter(([, v]) => typeof v === 'number')) as Record<string, number>;
    } catch { /* ignore unavailable stats */ }
    out.push({
      index: i,
      characterId: d.side === 'ally' && !d.summon ? d.key.split(':')[0] : undefined,
      name: d.name,
      side: d.side,
      element: d.element,
      summon: d.summon === true,
      memosprite: d.memosprite === true,
      hp: u.hp,
      maxHp: u.maxHp || d.base.HP,
      energy: u.energy,
      maxEnergy: d.maxEnergy,
      av: u.av,
      toughness: u.toughness,
      maxToughness: d.enemy?.maxToughness ?? 0,
      broken: u.broken,
      extraToughness: u.extraToughness,
      extraToughnessMax: u.extraToughnessMax,
      alive: u.alive,
      deployed: u.deployed,
      phase: u.phase,
      phaseCount: d.enemy?.phases?.length ?? 1,
      statuses: u.statuses.map((s) => ({
        id: s.id,
        name: s.name,
        stacks: s.stacks,
        remaining: s.remaining,
        durationLabel: s.durationLabel,
        kind: s.kind,
        shield: s.shield,
        control: s.control,
        stats: s.stats ? Object.entries(s.stats).filter(([, v]) => typeof v === 'number' && Math.abs(v) > 1e-12).map(([key, value]) => ({ key, value: value as number })) : undefined,
      })),
      stats: st,
      meterLabel: d.kit.meterLabel ?? (d.kit.id === 'char:1308' ? '殘夢' : d.maxEnergy > 0 ? '能量' : undefined),
    });
  }
  return out;
}

function runFrames(b: Battle, driver: Driver, maxSteps = 4000): Frame[] {
  const frames: Frame[] = [];
  for (let n = 0; n < maxSteps; n++) {
    const before = b.st.log.length;
    const avBefore = b.st.totalAv;
    const t = b.st.cyclesUsed;
    const cycle = t + 1;
    const r = advance(b, driver);
    const log = b.st.log.slice(before);
    const units = snapshot(b);
    if (r.kind === 'done') {
      frames.push({ step: n, kind: 'done', label: `戰鬥結束：${r.reason}（${r.outcome === 'win' ? '勝利' : r.outcome === 'lose' ? '戰敗' : r.reason.includes('輪數上限') ? '輪數用盡' : '未分勝負'}）`, avBefore, totalAv: b.st.totalAv, cycle, t, sp: b.st.sp, techniquePoints: b.st.techniquePoints, punchlines: b.st.punchlines, ahaInstant: b.st.ahaInstantActive, gauges: scenarioGauges(b.ctx), log, units, outcome: r.outcome });
      break;
    }
    const def = b.defs[r.unit];
    const cast = log.find((e) => e.text.includes('施放【'));
    const ability = r.kind === 'skip' ? undefined : r.ability;
    const targets = r.kind === 'action' || r.kind === 'ult' ? r.targets : undefined;
    const label = r.kind === 'skip' ? `${def.name} 無法行動（${r.reason}）` : cast ? cast.text : r.kind === 'ult' ? `${def.name} 終結技【${ability}】` : `${def.name}：${ability}`;
    frames.push({ step: n, kind: r.kind, label, actor: r.unit, ability, targets, avBefore, totalAv: b.st.totalAv, cycle, t, sp: b.st.sp, techniquePoints: b.st.techniquePoints, punchlines: b.st.punchlines, ahaInstant: b.st.ahaInstantActive, gauges: scenarioGauges(b.ctx), log, units });
  }
  return frames;
}

interface Summary {
  outcome: string;
  cycles: number;
  totalAv: number;
  t: number;
  steps: number;
  techniquePointsLeft: number;
  damage: { name: string; dmg: number }[];
  /** Anomaly Arbitration only: stars of a cleared level by its ProgressValueList (candidate reading). */
  stars?: number;
}

function summarize(b: Battle, scenario?: ScenarioConfig): Summary {
  const level = scenario?.mode === 'peak' ? peakSelection(scenarioContextOf(scenario)) : undefined;
  return {
    outcome: b.st.outcome ?? 'limit',
    stars: level ? peakStars(level.level.progress, b.st.outcome === 'win', b.st.cyclesUsed) : undefined,
    cycles: b.st.cyclesUsed + 1,
    totalAv: b.st.totalAv,
    t: b.st.cyclesUsed,
    steps: b.st.steps,
    techniquePointsLeft: b.st.techniquePoints,
    damage: b.defs.map((d, i) => ({ name: d.name, dmg: b.st.units[i].damageDealt })).filter((x) => x.dmg > 0).sort((a, b2) => b2.dmg - a.dmg),
  };
}

/** One level of an Anomaly Arbitration chain run. */
interface ChainRow {
  title: string;
  hard: boolean;
  outcome: string;
  reason: string;
  cycles: number;
  limit: number;
  stars: number;
  remaining: number;
}

// ---------------------------------------------------------------------------------------------
// presentational components
// ---------------------------------------------------------------------------------------------
function NumInput({ value, onChange, step = 1, min, max, width }: { value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; width?: number }) {
  return <input type="number" value={value} step={step} min={min} max={max} style={width ? { width } : undefined} onChange={(e) => onChange(Number(e.target.value))} />;
}

function PctInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return <NumInput value={Math.round(value * 10000) / 100} step={0.1} width={62} onChange={(v) => onChange(v / 100)} />;
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '∞';
  return Math.round(n).toLocaleString('en-US');
}

function SubValueInput({ stat, value, onChange }: { stat: StatKey | ''; value: number; onChange: (v: number) => void }) {
  const pct = stat !== '' && SUB_IS_PCT[stat] === true;
  return (
    <NumInput
      value={pct ? Math.round(value * 10000) / 100 : Math.round(value * 100) / 100}
      step={pct ? 0.1 : 1}
      width={54}
      onChange={(v) => onChange(pct ? v / 100 : v)}
    />
  );
}

function RelicPieceEditor({ slot, piece, cavernSets, planarSets, onChange }: { slot: RelicSlot; piece: PieceDraft; cavernSets: { id: string; name: string }[]; planarSets: { id: string; name: string }[]; onChange: (p: PieceDraft) => void }) {
  const cavernSlot = CAVERN_SLOTS.includes(slot);
  const sets = cavernSlot ? cavernSets : planarSets;
  const fixedMain = slot === 'head' || slot === 'hands';
  const mainOptions = cavernSlot ? (slot === 'body' || slot === 'feet' ? MAIN_STATS_5[slot] : []) : MAIN_STATS_5[slot];
  const equipped = piece.setId !== '';
  const set = (patch: Partial<PieceDraft>) => onChange({ ...piece, ...patch });
  return (
    <div className="relic-piece" style={{ opacity: equipped ? 1 : 0.72 }}>
      <div className="row" style={{ margin: '2px 0' }}>
        <span className="slot-name">{SLOT_LABEL[slot]}</span>
        <select value={piece.setId} onChange={(e) => set({ setId: e.target.value })} style={{ maxWidth: 190 }}>
          <option value="">（未裝備）</option>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
        <label>
          +<NumInput value={piece.level} min={0} max={15} width={46} onChange={(v) => set({ level: Math.max(0, Math.min(15, v)) })} />
        </label>
        {fixedMain ? (
          <span className="statbox">主詞條：{STAT_LABEL[piece.main] ?? piece.main} <b>{relicMainValue(piece.main, piece.level).toFixed(1)}</b></span>
        ) : (
          <label>
            主
            <select value={piece.main} onChange={(e) => set({ main: e.target.value as StatKey })}>
              {mainOptions.map((stat) => (
                <option key={stat} value={stat}>{STAT_LABEL[stat] ?? stat}</option>
              ))}
            </select>
            <span className="note">{PERCENT_STATS.has(piece.main) ? `${(relicMainValue(piece.main, piece.level) * 100).toFixed(1)}%` : relicMainValue(piece.main, piece.level).toFixed(1)}</span>
          </label>
        )}
      </div>
      <div className="subs-row">
        {piece.subs.map((sub, i) => (
          <span key={i} className="sub-cell">
            <select
              value={sub.stat}
              disabled={!equipped}
              onChange={(e) => {
                const next = piece.subs.slice();
                next[i] = { stat: e.target.value as StatKey | '', value: e.target.value === '' ? 0 : sub.value };
                set({ subs: next });
              }}
            >
              <option value="">副詞條</option>
              {SUB_DEFS.map((s) => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>
            <SubValueInput
              stat={sub.stat}
              value={sub.value}
              onChange={(v) => {
                const next = piece.subs.slice();
                next[i] = { stat: sub.stat, value: v };
                set({ subs: next });
              }}
            />
          </span>
        ))}
      </div>
    </div>
  );
}

function Portrait({ id, name, size = 64, className = '' }: { id?: string; name: string; size?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const src = avatarUrl(id);
  if (!src || failed) {
    return <div className={`portrait portrait-fallback ${className}`} style={{ width: size, height: size }}>{name.slice(0, 1)}</div>;
  }
  return <img className={`portrait ${className}`} src={src} alt={name} width={size} height={size} loading="lazy" style={{ width: size, height: size }} onError={() => setFailed(true)} />;
}

function PictureIcon({ src, alt, className = '' }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img src={src} alt={alt} className={className} onError={() => setFailed(true)} />;
}

function UnitPortrait({ unit, size = 58 }: { unit: UnitSnap; size?: number }) {
  if (unit.side === 'ally' && unit.characterId) {
    return <Portrait id={unit.characterId} name={unit.name} size={size} className="battle-portrait" />;
  }
  return (
    <div className={`enemy-portrait ${unit.side}`} style={{ width: size, height: size }} title={unit.name}>
      <PictureIcon src={elementIconUrl(unit.element)} alt={elZh(unit.element)} className="enemy-el-icon" />
      <span>{unit.name.slice(0, 1)}</span>
    </div>
  );
}

function statusKindLabel(kind: string): string {
  return ({ buff: '增益', debuff: '減益', dot: '持續傷害', control: '控制' } as Record<string, string>)[kind] ?? kind;
}

function statusStatText(stat: { key: string; value: number }): string {
  const key = stat.key as StatKey;
  const label = STAT_LABEL[key] ?? stat.key;
  const coreFlat = new Set(['HP_F', 'ATK_F', 'DEF_F', 'SPD_F', 'HP_C', 'ATK_C', 'DEF_C', 'SPD_C', 'AGGRO']);
  const isPct = PERCENT_STATS.has(key) || key.endsWith('_P') || key.endsWith('_VULN') || key === 'VULN' || key === 'DMG_REDUCTION' || key.endsWith('_PEN') || key === 'EFFECT_RES_DOWN' || key === 'FINAL_DMG' || key === 'DOT_VULN' || key === 'DOT_BOOST' || key === 'BREAK_EFF';
  if (isPct) return `${label} ${stat.value >= 0 ? '+' : ''}${(stat.value * 100).toFixed(1)}%`;
  if (coreFlat.has(stat.key)) return `${label} ${stat.value >= 0 ? '+' : ''}${Math.round(stat.value)}`;
  return `${label} ${stat.value >= 0 ? '+' : ''}${stat.value.toFixed(2)}`;
}

// ---------------------------------------------------------------------------------------------
// team detail editor (basic / relics / stats tabs)
// ---------------------------------------------------------------------------------------------
interface TeamInfo { allyCount: number; samePathAllies: number; hasSummon: boolean; hasMemosprite?: boolean; position: number; maxEnergy: number; isFellowship?: boolean; otherFellowshipAllies?: number }

function AllyEditor({
  draft, onChange, onRemove, onSave, saved, teamInfo, blockedIds, kitLoadEpoch,
}: {
  draft: AllyDraft;
  onChange: (d: AllyDraft) => void;
  onRemove: () => void;
  onSave: () => void;
  saved: boolean;
  teamInfo: TeamInfo;
  blockedIds: Set<string>;
  kitLoadEpoch: number;
}) {
  const char = getCharacter(draft.characterId);
  const [tab, setTab] = useState<'basic' | 'relic' | 'stats'>('basic');
  useEffect(() => { setTab('basic'); }, [draft.characterId]);
  const set = (patch: Partial<AllyDraft>) => onChange({ ...draft, ...patch });
  const lc = getLightCone(draft.lightConeId || null);
  const stats = useMemo(() => {
    try {
      return previewAllyStats(toAllyConfig(draft));
    } catch {
      return undefined;
    }
  }, [draft, kitLoadEpoch]);
  const counts = useMemo(() => relicSetCounts(toRelicLoadout(draft)), [draft]);
  const checks = useMemo(() => (stats ? relicThresholdChecks(toRelicLoadout(draft), stats, teamInfo) : []), [draft, stats, teamInfo]);
  const sources = useMemo(() => {
    try {
      return previewStatSources(toAllyConfig(draft));
    } catch {
      return undefined;
    }
  }, [draft, kitLoadEpoch]);
  if (!char) return null;
  const cavernSets = Object.values(RELIC_SETS).filter((s) => s.type === 'cavern').map((s) => ({ id: s.id, name: s.name }));
  const planarSets = Object.values(RELIC_SETS).filter((s) => s.type === 'planar').map((s) => ({ id: s.id, name: s.name }));
  const lcs = Object.values(LIGHT_CONES).filter((c) => c.skill && c.path === char.path).sort((a, b) => b.rarity - a.rarity || (a.name < b.name ? -1 : 1));
  const bonusFor = (k: 'basic' | 'skill' | 'ult' | 'talent'): number => effectiveSkillLevel(draft.characterId, k, draft.levels[k], draft.eidolon) - draft.levels[k];
  const setSummary = [
    ...Object.entries(counts.cavern).map(([id, c]) => `${RELIC_SETS[id].name}×${c}${c >= 4 ? '（4件套生效）' : c >= 2 ? '（2件套生效）' : ''}`),
    ...Object.entries(counts.planar).map(([id, c]) => `${RELIC_SETS[id].name}×${c}${c >= 2 ? '（2件套生效）' : ''}`),
  ].join('、');

  return (
    <div className="ally-detail">
      <div className="ally-detail-head">
        <div className="detail-identity">
          <Portrait id={draft.characterId} name={displayCharName(draft.characterId)} size={58} />
          <div>
            <div className="detail-name-row">
              <span className="detail-name">{displayCharName(draft.characterId)}</span>
              <span className="stars">{'★'.repeat(char.rarity)}</span>
              {saved && <span className="saved-pill">已保存</span>}
            </div>
            <div className="detail-sub">
              <PictureIcon src={elementIconUrl(char.element)} alt={elZh(char.element)} className="inline-ico" />
              {elZh(char.element)}・
              <PictureIcon src={pathIconUrl(char.path)} alt={pathZh(char.path)} className="inline-ico" />
              {pathZh(char.path)}・Lv.80
            </div>
          </div>
        </div>
        <div className="detail-actions">
          <button className={`hsr-btn small ${saved ? 'saved' : 'gold'}`} onClick={onSave}>{saved ? '✓ 已保存（點擊更新）' : '💾 保存角色配置'}</button>
          <button className="hsr-btn small ghost" onClick={onRemove}>✕ 移出小隊</button>
        </div>
      </div>

      <div className="editor-tabs">
        {([
          ['basic', '基本配置'],
          ['relic', '遺器配置'],
          ['stats', '屬性與套裝'],
        ] as const).map(([key, label]) => (
          <button key={key} className={`editor-tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>

      {tab === 'basic' && (
        <div className="editor-pane">
          <div className="row">
            <label>更換角色
              <select value={draft.characterId} onChange={(e) => { if (!blockedIds.has(e.target.value)) onChange(defaultDraft(e.target.value)); }}>
                {SUPPORTED_CHARACTER_IDS.map((id) => {
                  const c = CHARACTERS[id];
                  const blocked = blockedIds.has(id);
                  return (
                    <option key={id} value={id} disabled={blocked}>
                      {displayCharName(id)}（{c.rarity}★ {pathZh(c.path)}・{elZh(c.element)}）{blocked ? '・已在隊中' : ''}
                    </option>
                  );
                })}
              </select>
            </label>
            <label>星魂
              <select value={draft.eidolon} onChange={(e) => set({ eidolon: Number(e.target.value) })}>
                {[0, 1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>{n === 0 ? '無（E0）' : `E${n}`}</option>
                ))}
              </select>
            </label>
            {char.extraEidolon && (
              <label title={char.extraEidolon.desc}>
                <input type="checkbox" checked={draft.extraEidolon} onChange={(e) => set({ extraEidolon: e.target.checked })} />
                奇緣星魂（{char.extraEidolon.name}）
              </label>
            )}
            {char.enhanced && (
              <label title="使用官方 Wiki「加強後」的技能倍率與機制（角色加強）">
                <input type="checkbox" checked={draft.enhanced} onChange={(e) => set({ enhanced: e.target.checked })} />
                角色加強
              </label>
            )}
          </div>
          {char.enhanced && draft.enhanced && (
            <details className="note fold-box">
              <summary>角色加強內容（{char.enhanced.changes.length} 項調整）</summary>
              {char.enhanced.changes.map((c, k) => (
                <div key={k} style={{ marginTop: 2 }}>
                  <b>{c.title}</b>：{c.detail.replace(/\s+/g, ' ').slice(0, 200)}…
                </div>
              ))}
            </details>
          )}

          <div className="row">
            {LEVEL_KINDS.map(({ key, label, max }) => {
              const bonus = bonusFor(key);
              return (
                <label key={key} title="輸入基礎等級；星魂 E3／E5 的技能等級加成會自動加上">
                  {label}
                  <NumInput value={draft.levels[key]} min={1} max={max} width={48} onChange={(v) => set({ levels: { ...draft.levels, [key]: Math.max(1, Math.min(max, v)) } })} />
                  {bonus > 0 && <span className="bonus">+{bonus} → {Math.min(key === 'basic' ? 10 : 15, draft.levels[key] + bonus)}</span>}
                </label>
              );
            })}
            <label title={char.skills.technique?.desc ?? ''}>
              <input type="checkbox" checked={draft.technique} onChange={(e) => set({ technique: e.target.checked })} />
              使用秘技
              <span className="badge timing">{TECH_LABEL[effectiveTechniqueType(char.id, char.techniqueType)] ?? '強化'}</span>
            </label>
          </div>

          <div className="grid2">
            <label>
              光錐
              <select value={draft.lightConeId} onChange={(e) => set({ lightConeId: e.target.value })}>
                <option value="">（無）</option>
                {lcs.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}（{c.rarity}★ {pathZh(c.path)}）</option>
                ))}
              </select>
            </label>
            <label>
              疊影
              <NumInput value={draft.superimposition} min={1} max={5} width={48} onChange={(v) => set({ superimposition: Math.max(1, Math.min(5, v)) })} />
              <span className="note">{lc?.skill ? `${lc.skill.name}：${lc.skill.desc.replace(/<[^>]+>/g, '').replace(/#\d\[[if]\d?\]/g, '…').slice(0, 40)}…` : ''}</span>
            </label>
          </div>

          {char.extraEidolon && draft.extraEidolon && (
            <div className="note info-box"><b>奇緣星魂：</b>{char.extraEidolon.name} — {char.extraEidolon.desc}</div>
          )}
          {char.enhanced && draft.enhanced && (
            <div className="note info-box">已套用加強版技能倍率與機制；詳細取捨見 docs/VALIDATION.md。</div>
          )}
        </div>
      )}

      {tab === 'relic' && (
        <div className="editor-pane">
          <div className="relic-head">
            <h3>遺器（逐件配置，5★ +15）</h3>
            <div className="row" style={{ margin: 0 }}>
              {STANDARD_BUILD[draft.characterId] && <button className="hsr-btn small" onClick={() => onChange(equipStandardRelics(draft))}>套用推薦套裝</button>}
              <button className="hsr-btn small" onClick={() => onChange(unequipAll(draft))}>卸下全部</button>
            </div>
          </div>
          <div className="note" style={{ marginBottom: 4 }}>隧洞遺器（頭／手／軀幹／腳）→ 4 件同套裝生效；位面飾品（球／繩）→ 2 件生效。2+2 可由兩套隧洞各 2 件組成。</div>
          {SLOT_ORDER.map((slot, i) => (
            <RelicPieceEditor
              key={slot}
              slot={slot}
              piece={draft.pieces[i]}
              cavernSets={cavernSets}
              planarSets={planarSets}
              onChange={(p) => onChange({ ...draft, pieces: draft.pieces.map((x, k) => (k === i ? p : x)) })}
            />
          ))}
          {setSummary && <div className="note" style={{ marginTop: 4 }}>套裝件數：{setSummary}</div>}
        </div>
      )}

      {tab === 'stats' && (
        <div className="editor-pane">
          {stats && (
            <div className="stat-chip-grid">
              {(['HP', 'ATK', 'DEF', 'SPD', 'CR', 'CD', 'ERR', 'BE', 'EHR', 'RES'] as StatKey[]).map((k) => {
                const v = stats[k] ?? 0;
                return (
                  <span key={k} className="statbox">
                    {STAT_LABEL[k] ?? k} <b>{PERCENT_STATS.has(k) ? `${(v * 100).toFixed(1)}%` : v.toFixed(1)}</b>
                  </span>
                );
              })}
              {(stats.ELATION ?? 0) > 0 && <span className="statbox">歡愉度 <b>{((stats.ELATION ?? 0) * 100).toFixed(1)}%</b></span>}
            </div>
          )}
          {sources && (
            <details className="note fold-box" open>
              <summary>屬性來源明細（基礎×百分比＋固定值；隊友光環與戰鬥觸發效果不列入面板）</summary>
              <div style={{ overflowX: 'auto' }}>
                <table className="src-table">
                  <thead>
                    <tr><th>來源</th>{STAT_COLS.map((k) => <th key={k}>{STAT_LABEL[k] ?? k}</th>)}</tr>
                  </thead>
                  <tbody>
                    {sources.rows.map((row, i) => (
                      <tr key={i}>
                        <td>{row.label}{row.note && <div className="muted" style={{ fontSize: 11 }}>{row.note}</div>}</td>
                        {STAT_COLS.map((k) => <td key={k}>{fmtStat(k, row.stats[k])}</td>)}
                      </tr>
                    ))}
                    <tr className="src-total">
                      <td>面板總計</td>
                      {STAT_COLS.map((k) => <td key={k}>{fmtStat(k, sources.total[k])}</td>)}
                    </tr>
                  </tbody>
                </table>
              </div>
              {(sources.total.ELATION ?? 0) > 0 && (
                <div className="muted" style={{ fontSize: 11 }}>
                  歡愉度 {((sources.total.ELATION ?? 0) * 100).toFixed(1)}%：{sources.rows.filter((row) => Math.abs(row.stats.ELATION ?? 0) > 1e-12).map((row) => `${row.label} ${((row.stats.ELATION ?? 0) * 100).toFixed(1)}%`).join('＋')}（戰鬥中的歡愉度增益不列入面板）
                </div>
              )}
              <div className="muted" style={{ fontSize: 11 }}>
                副詞條請輸入遊戲顯示值；遊戲內部值可能有更多小數，因此總計可能相差 0.1～1。光錐只自動計入「無條件」屬性（如暴擊率／攻擊％／擊破特攻）；條件式被動與觸發效果僅部分建模。
              </div>
            </details>
          )}
          {checks.length > 0 && (
            <div className="note checks-box">
              <b>套裝門檻／條件檢查：</b>
              {checks.map((c, k) => (
                <span key={k} className="cond-chip" data-ok={c.met === true ? '1' : c.met === false ? '0' : '2'}>
                  {c.setName}：{c.label} → {c.met === null ? c.detail : c.met ? `✓ 生效（${c.detail}）` : `✗ 未達標（${c.detail}）`}
                </span>
              ))}
            </div>
          )}
          {char.eidolons.length > 0 && draft.eidolon > 0 && (
            <details className="note fold-box" open>
              <summary>星魂效果（E1–E{draft.eidolon}）</summary>
              {char.eidolons.filter((e) => e.rank <= draft.eidolon).map((e) => (
                <div key={e.rank} style={{ marginTop: 3 }}>
                  <b>E{e.rank} {e.name}</b>：{(e.descZhTw ?? e.desc).replace(/\s+/g, ' ')}
                </div>
              ))}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// roster + team slot cards
// ---------------------------------------------------------------------------------------------
function displayCharName(id: string): string {
  const c = CHARACTERS[id];
  if (!c) return id;
  if (id === '1001') return '三月七・存護';
  if (id === '1224') return '三月七・巡獵';
  if (id === '1514') return '艾蓮';
  if (id === '1515') return '耀嘉音';
  return c.name.includes('{NICKNAME}') ? `開拓者・${pathZh(c.path)}` : c.name;
}

const ROSTER_IDS: string[] = (() => {
  const seenTrailblazer = new Set<string>();
  return Object.keys(CHARACTERS)
    .filter((id) => /^\d+$/.test(id))
    .filter((id) => {
      const c = CHARACTERS[id];
      if (!c.name.includes('{NICKNAME}')) return true;
      const k = `${c.path}:${c.element}`;
      if (seenTrailblazer.has(k)) return false;
      seenTrailblazer.add(k);
      return true;
    })
    .sort((a, b) => {
      const ca = CHARACTERS[a];
      const cb = CHARACTERS[b];
      return cb.rarity - ca.rarity || (displayCharName(a) < displayCharName(b) ? -1 : displayCharName(a) > displayCharName(b) ? 1 : 0);
    });
})();

function RosterCard({
  id, saved, inTeam, onPick, onDeleteSaved, savedMode = false,
}: {
  id: string;
  saved?: boolean;
  inTeam?: boolean;
  onPick: () => void;
  onDeleteSaved?: () => void;
  savedMode?: boolean;
}) {
  const c = CHARACTERS[id];
  if (!c) return null;
  const supported = SUPPORTED_CHARACTER_IDS.includes(id);
  const shownName = displayCharName(id);
  return (
    <div
      className={`roster-card rarity-${c.rarity} ${supported ? '' : 'locked'} ${savedMode ? 'saved-card' : ''} ${saved ? 'is-saved' : ''} ${inTeam ? 'in-team' : ''}`}
      role="button"
      tabIndex={0}
      title={supported ? `${shownName}・${pathZh(c.path)}・${elZh(c.element)}（點擊加入／替換）` : `${shownName}：戰鬥腳本尚未建模（僅資料入庫）`}
      onClick={onPick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(); } }}
    >
      <div className="roster-art">
        <Portrait id={id} name={shownName} size={92} className="roster-portrait" />
        <span className="roster-el"><PictureIcon src={elementIconUrl(c.element)} alt={elZh(c.element)} /></span>
        <span className="roster-path"><PictureIcon src={pathIconUrl(c.path)} alt={pathZh(c.path)} /></span>
        {!supported && <span className="roster-lock">未建模</span>}
        {saved && <span className="roster-saved-mark">已保存</span>}
        {inTeam && <span className="roster-inteam-mark">小隊中</span>}
        {savedMode && onDeleteSaved && (
          <button className="roster-del" title="刪除此保存配置" onClick={(e) => { e.stopPropagation(); onDeleteSaved(); }}>✕</button>
        )}
      </div>
      <div className="roster-meta">
        <span className="roster-name">{shownName}</span>
        <span className="roster-stars">{'★'.repeat(c.rarity)}</span>
      </div>
    </div>
  );
}

function RosterPanel({
  savedBuilds, query, setQuery, teamIds, onPick, onDeleteSaved,
}: {
  savedBuilds: Record<string, AllyDraft>;
  query: string;
  setQuery: (v: string) => void;
  teamIds: string[];
  onPick: (id: string, useSaved: boolean) => void;
  onDeleteSaved: (id: string) => void;
}) {
  const lowered = query.trim().toLowerCase();
  const matches = (id: string): boolean => {
    if (!lowered) return true;
    const c = CHARACTERS[id];
    if (!c) return false;
    return `${displayCharName(id)} ${c.name} ${c.nameEn} ${id} ${pathZh(c.path)} ${elZh(c.element)}`.toLowerCase().includes(lowered);
  };
  const savedIds = Object.keys(savedBuilds).filter((id) => CHARACTERS[id]).filter(matches);
  const allIds = ROSTER_IDS.filter(matches).filter((id) => !savedBuilds[id]);
  const supportedCount = ROSTER_IDS.filter((id) => SUPPORTED_CHARACTER_IDS.includes(id)).length;
  return (
    <div className="roster-panel glass-panel">
      <div className="section-head">
        <div>
          <div className="eyebrow">CHARACTERS</div>
          <h2>角色選擇</h2>
        </div>
        <span className="count-pill">{supportedCount} 可出戰 / {ROSTER_IDS.length} 角色</span>
      </div>
      <div className="roster-search">
        <span className="search-ico">⌕</span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜尋角色名稱、命途、屬性…" />
        {query && <button className="clear-search" onClick={() => setQuery('')}>✕</button>}
      </div>
      {savedIds.length > 0 && (
        <section className="saved-section">
          <div className="roster-group-title"><span>★ 已保存</span><small>已保存的角色在此區；點擊卡片套用配置</small></div>
          <div className="roster-grid saved-grid">
            {savedIds.map((id) => (
              <RosterCard key={`saved-${id}`} id={id} saved savedMode inTeam={teamIds.includes(id)} onPick={() => onPick(id, true)} onDeleteSaved={() => onDeleteSaved(id)} />
            ))}
          </div>
        </section>
      )}
      <div className="roster-group-title"><span>全部角色</span><small>{savedIds.length > 0 ? '未保存的角色；已保存者已移至上方' : '點擊可出戰角色加入小隊；未建模角色僅供預覽'}</small></div>
      <div className="roster-grid">
        {allIds.map((id) => (
          <RosterCard key={id} id={id} saved={!!savedBuilds[id]} inTeam={teamIds.includes(id)} onPick={() => onPick(id, false)} />
        ))}
      </div>
      {allIds.length === 0 && <div className="note">沒有符合「{query}」的角色。</div>}
    </div>
  );
}

function TeamSlotCard({
  draft, index, selected, saved, onSelect, onRemove, kitLoadEpoch,
}: {
  draft: AllyDraft | null;
  index: number;
  selected: boolean;
  saved: boolean;
  onSelect: () => void;
  onRemove: () => void;
  kitLoadEpoch: number;
}) {
  const char = draft ? getCharacter(draft.characterId) : undefined;
  const stats = useMemo(() => {
    if (!draft) return undefined;
    try { return previewAllyStats(toAllyConfig(draft)); } catch { return undefined; }
  }, [draft, kitLoadEpoch]);
  return (
    <div
      className={`slot-card ${selected ? 'selected' : ''} ${draft ? '' : 'empty'}`}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
    >
      {draft && char ? (
        <>
          <span className="slot-index">{index + 1}</span>
          <Portrait id={draft.characterId} name={displayCharName(draft.characterId)} size={58} />
          <div className="slot-meta">
            <div className="slot-name-row">
              <span className="slot-name">{displayCharName(draft.characterId)}</span>
              {saved && <span className="saved-dot">已保存</span>}
            </div>
            <div className="slot-sub">{elZh(char.element)}・{pathZh(char.path)}・E{draft.eidolon}・{char.rarity}★</div>
            {stats && <div className="slot-stats">HP {fmt(stats.HP ?? 0)} · ATK {fmt(stats.ATK ?? 0)} · SPD {(stats.SPD ?? 0).toFixed(1)}</div>}
          </div>
          <button className="slot-remove" title="移出小隊" onClick={(e) => { e.stopPropagation(); onRemove(); }}>✕</button>
        </>
      ) : (
        <div className="slot-empty">
          <span className="plus">＋</span>
          <span>選擇角色</span>
          <small>點擊左側頭像加入</small>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// battle result view
// ---------------------------------------------------------------------------------------------
function Breakdown({ data }: { data: Record<string, unknown> }) {
  const items: [string, string][] = [
    ['基礎', fmt(Number(data.base ?? 0))],
    ['暴擊率/暴傷', `${(Number(data.critRate ?? 0) * 100).toFixed(1)}% / ${(Number(data.critDmg ?? 0) * 100).toFixed(1)}%`],
    ['暴擊乘區', Number(data.critMulti ?? 1).toFixed(4)],
    ['增傷乘區', (1 + Number(data.dmgBoost ?? 0)).toFixed(4)],
    ['防禦乘區', Number(data.defMulti ?? 1).toFixed(4)],
    ['抗性乘區', Number(data.resMulti ?? 1).toFixed(4)],
    ['易傷乘區', (1 + Number(data.vuln ?? 0)).toFixed(3)],
    ['減傷乘區', (1 - Number(data.dmgReduction ?? 0)).toFixed(3)],
    ['未擊破係數', Number(data.universal ?? 1).toFixed(2)],
    ['終傷乘區', (1 + Number(data.finalDmg ?? 0)).toFixed(3)],
    ['傷害', fmt(Number(data.damage ?? 0))],
  ];
  if (Number(data.weaken ?? 0) > 0) {
    items.splice(8, 0, ['虛弱乘區', (1 - Number(data.weaken)).toFixed(3)]);
  }
  return (
    <div className="bd">
      {items.map(([k, v]) => (
        <span key={k}>{k}：<b>{v}</b></span>
      ))}
    </div>
  );
}

function BattleUnitCard({ unit, active, onDetail }: { unit: UnitSnap; active: boolean; onDetail: () => void }) {
  const hpPct = Math.max(0, Math.min(100, (unit.hp / Math.max(1, unit.maxHp)) * 100));
  const enPct = unit.maxEnergy > 0 ? Math.max(0, Math.min(100, (unit.energy / unit.maxEnergy) * 100)) : 0;
  const toughPct = unit.maxToughness > 0 ? Math.max(0, Math.min(100, (unit.toughness / unit.maxToughness) * 100)) : 0;
  return (
    <div className={`battle-unit ${unit.side} ${unit.alive ? '' : 'dead'} ${active ? 'acting' : ''} ${unit.broken ? 'broken' : ''} ${unit.summon ? 'summon' : ''}`}>
      <div className="bu-top">
        <div className="bu-avatar-wrap">
          <UnitPortrait unit={unit} size={64} />
          {unit.side === 'ally' && unit.maxEnergy > 0 && (
            <div className="energy-orb" style={{ background: `conic-gradient(#ffd36e ${enPct}%, rgba(10,18,32,.9) 0)` }} title={`${unit.meterLabel ?? '能量'} ${unit.energy.toFixed(1)}/${unit.maxEnergy}`}>
              <span>{Math.round(unit.energy)}</span>
            </div>
          )}
        </div>
        <div className="bu-meta">
          <div className="bu-name">
            {unit.name}
            {unit.summon && <small>{summonLabel(unit)}</small>}
            {unit.side === 'enemy' && unit.phaseCount > 1 && <small>階段 {unit.phase + 1}/{unit.phaseCount}</small>}
          </div>
          <div className="bu-element">
            <PictureIcon src={elementIconUrl(unit.element)} alt={elZh(unit.element)} className="inline-ico" />
            {elZh(unit.element)}
            {unit.side === 'enemy' && unit.broken && <span className="broken-tag">已擊破</span>}
          </div>
          <div className="bar hp"><div style={{ width: `${hpPct}%` }} /></div>
          <div className="bar-label"><span>HP {fmt(unit.hp)}</span><span>/ {fmt(unit.maxHp)}</span></div>
          {unit.maxEnergy > 0 && (
            <>
              <div className="bar energy"><div style={{ width: `${enPct}%` }} /></div>
              <div className="bar-label small"><span>{unit.meterLabel ?? '能量'} {unit.energy.toFixed(1)}</span><span>/ {unit.maxEnergy}</span></div>
            </>
          )}
          {unit.side === 'enemy' && unit.maxToughness > 0 && (
            <>
              <div className="bar tough"><div style={{ width: `${toughPct}%` }} /></div>
              <div className="bar-label small"><span>韌性 {Math.round(unit.toughness)}</span><span>/ {Math.round(unit.maxToughness)}</span></div>
            </>
          )}
          {unit.side === 'enemy' && (unit.extraToughnessMax ?? 0) > 0 && (
            <>
              <div className="bar extra-tough" title="額外韌性（雲火昭）"><div style={{ width: `${Math.max(0, Math.min(100, ((unit.extraToughness ?? 0) / (unit.extraToughnessMax ?? 1)) * 100))}%` }} /></div>
              <div className="bar-label small"><span>額外韌性 {Math.round(unit.extraToughness ?? 0)}</span><span>/ {Math.round(unit.extraToughnessMax ?? 0)}</span></div>
            </>
          )}
        </div>
      </div>
      <div className="bu-status-row">
        {unit.statuses.length === 0 ? <span className="no-status">無狀態</span> : unit.statuses.slice(0, 7).map((s, k) => (
          <span key={`${s.id}-${k}`} className={`st-chip kind-${s.kind}`} title={`${s.name}${s.remaining !== undefined ? `・剩餘 ${s.remaining} 回合` : s.durationLabel ? `・${s.durationLabel}` : ''}${s.stats?.length ? `・${s.stats.map(statusStatText).join('，')}` : ''}`}>
            {s.name}{s.stacks > 1 ? `×${s.stacks}` : ''}{s.remaining !== undefined && s.remaining <= 1 ? <i>{s.remaining === 0 ? '!' : '1'}</i> : null}
          </span>
        ))}
        {unit.statuses.length > 7 && <span className="st-more">+{unit.statuses.length - 7}</span>}
      </div>
      <button className="detail-btn" onClick={(e) => { e.stopPropagation(); onDetail(); }}>🔎 詳情</button>
    </div>
  );
}

function UnitDetailDrawer({ frame, unit, onClose }: { frame: Frame; unit: UnitSnap; onClose: () => void }) {
  const detailStats: { key: string; label: string }[] = [
    { key: 'ATK', label: '攻擊力' }, { key: 'DEF', label: '防禦力' }, { key: 'SPD', label: '速度' },
    { key: 'CR', label: '暴擊率' }, { key: 'CD', label: '暴擊傷害' }, { key: 'ERR', label: '能量恢復效率' },
    { key: 'BE', label: '擊破特攻' }, { key: 'EHR', label: '效果命中' }, { key: 'RES', label: '效果抵抗' },
    { key: 'OHB', label: '治療量加成' }, { key: 'DMG_P', label: '全屬性增傷' },
  ];
  const elDmgKey = `${unit.element}_DMG` as StatKey;
  const relatedLog = frame.log.filter((entry) => entry.unit === unit.index || entry.target === unit.index);
  const shieldTotal = unit.statuses.reduce((n, s) => n + (s.shield ?? 0), 0);
  return (
    <div className="detail-overlay" onClick={onClose}>
      <aside className="unit-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <div className="drawer-id">
            <UnitPortrait unit={unit} size={64} />
            <div>
              <div className="eyebrow">UNIT DETAIL</div>
              <h2>{unit.name}</h2>
              <div className="note">{unit.side === 'ally' ? '我方' : '敵方'}・{elZh(unit.element)}{unit.summon ? `・${summonLabel(unit)}` : ''}{unit.side === 'enemy' ? `・階段 ${unit.phase + 1}/${unit.phaseCount}` : ''}</div>
            </div>
          </div>
          <button className="drawer-close" onClick={onClose}>✕</button>
        </div>

        <div className="drawer-section">
          <h3>核心數值</h3>
          <div className="drawer-vitals">
            <div><span>生命值</span><b>{fmt(unit.hp)} / {fmt(unit.maxHp)}</b></div>
            <div><span>護盾</span><b>{fmt(shieldTotal)}</b></div>
            <div><span>{unit.meterLabel ?? '能量'}</span><b>{unit.energy.toFixed(1)} / {unit.maxEnergy}</b></div>
            <div><span>行動值 AV</span><b>{Number.isFinite(unit.av) ? unit.av.toFixed(1) : '∞'}</b></div>
            {unit.side === 'enemy' && <div><span>韌性</span><b>{Math.round(unit.toughness)} / {Math.round(unit.maxToughness)}{unit.broken ? '（已擊破）' : ''}</b></div>}
            {unit.side === 'enemy' && (unit.extraToughnessMax ?? 0) > 0 && <div><span>額外韌性</span><b>{Math.round(unit.extraToughness ?? 0)} / {Math.round(unit.extraToughnessMax ?? 0)}</b></div>}
            <div><span>目前步數</span><b>第 {frame.step + 1} 步・輪次 {frame.cycle}</b></div>
          </div>
        </div>

        <div className="drawer-section">
          <h3>戰鬥面板屬性</h3>
          <div className="drawer-stat-grid">
            {[...detailStats, { key: elDmgKey, label: `${elZh(unit.element)}屬性增傷` }].map(({ key, label }) => {
              const v = unit.stats[key];
              if (v === undefined) return null;
              const isPct = PERCENT_STATS.has(key as StatKey) || key.endsWith('_DMG');
              return (
                <div key={key} className="drawer-stat">
                  <span>{label}</span>
                  <b>{isPct ? `${(v * 100).toFixed(1)}%` : key === 'SPD' ? v.toFixed(1) : fmt(v)}</b>
                </div>
              );
            })}
          </div>
        </div>

        <div className="drawer-section">
          <h3>增益 / 減益 / 持續傷害 <span className="count-pill">{unit.statuses.length}</span></h3>
          {unit.statuses.length === 0 ? <div className="note">目前沒有狀態效果。</div> : (
            <div className="status-detail-list">
              {unit.statuses.map((s, k) => (
                <div key={`${s.id}-${k}`} className={`status-detail kind-${s.kind}`}>
                  <div className="status-detail-head">
                    <b>{s.name}</b>
                    <span className={`kind-tag kind-${s.kind}`}>{statusKindLabel(s.kind)}</span>
                    {s.stacks > 1 && <span className="stack-tag">×{s.stacks}</span>}
                    <span className="remain-tag">{s.remaining !== undefined ? (s.remaining === 0 ? '本次行動內' : `剩餘 ${s.remaining} 回合`) : (s.durationLabel ?? '永久')}</span>
                  </div>
                  {s.shield && s.shield > 0 && <div className="status-line">護盾吸收量：<b>{fmt(s.shield)}</b></div>}
                  {s.control && <div className="status-line">控制類型：<b>{s.control}</b></div>}
                  {s.stats && s.stats.length > 0 && (
                    <div className="status-mod-list">
                      {s.stats.map((st, j) => <span key={j} className="status-mod">{statusStatText(st)}</span>)}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {relatedLog.length > 0 && (
          <div className="drawer-section">
            <h3>本步相關事件</h3>
            <div className="drawer-log">
              {relatedLog.slice(-14).map((entry, k) => {
                const data = (entry.data ?? undefined) as Record<string, unknown> | undefined;
                const isHit = entry.kind === 'hit' && data && typeof data.damage === 'number';
                return (
                  <div key={k} className={`log-entry ${entry.kind}`}>
                    <span className="av">{entry.av.toFixed(1)}</span>
                    <span>{entry.text}</span>
                    {isHit && <Breakdown data={data} />}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}

function BattleView({
  frames, index, setIndex, summary, plan, resultMode, detailUnit, setDetailUnit, onBack,
}: {
  frames: Frame[];
  index: number;
  setIndex: (i: number) => void;
  summary: Summary | null;
  plan: OptimizeResult | null;
  resultMode: 'auto' | 'optimal';
  detailUnit: number | null;
  setDetailUnit: (i: number | null) => void;
  onBack: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => { setPlaying(false); }, [frames]);
  useEffect(() => {
    if (!playing) return;
    if (index >= frames.length - 1) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setIndex(index + 1), 950);
    return () => window.clearTimeout(timer);
  }, [playing, index, frames.length, setIndex]);
  const frame = frames[Math.min(frames.length - 1, Math.max(0, index))];
  if (!frame) return null;
  // Inactive countdown summons (Robin/Firefly/Lingsha) sit at AV ∞ until their kit activates them.
  const activeSummon = (u: UnitSnap): boolean => !u.summon || Number.isFinite(u.av);
  const deployed = frame.units.filter((u) => u.deployed && u.alive && activeSummon(u) && !u.statuses.some((s) => s.id === 'robin:concerto'));
  const actorUnit = frame.actor !== undefined ? deployed.find((u) => u.index === frame.actor) : undefined;
  const orderUnits = [
    ...(actorUnit ? [actorUnit] : []),
    ...deployed.filter((u) => !actorUnit || u.index !== actorUnit.index).sort((a, b) => (Number.isFinite(a.av) ? a.av : 1e18) - (Number.isFinite(b.av) ? b.av : 1e18) || a.index - b.index),
  ];
  const allies = frame.units.filter((u) => u.side === 'ally' && u.deployed && !u.summon);
  const summons = frame.units.filter((u) => u.side === 'ally' && u.deployed && u.summon && activeSummon(u));
  const enemies = frame.units.filter((u) => u.side === 'enemy' && u.deployed);
  const detail = detailUnit !== null ? frame.units.find((u) => u.index === detailUnit) : undefined;
  const kindLabel = (k: string): string => ({ ult: '終結技', action: '回合行動', skip: '無法行動', done: '戰鬥結束' } as Record<string, string>)[k] ?? k;
  const outcome = summary?.outcome ?? '';
  const won = outcome.startsWith('win');
  const lost = outcome.startsWith('lose');

  return (
    <div className="battle-page">
      <header className="battle-topbar glass-panel">
        <div className="battle-top-left">
          <button className="hsr-btn ghost" onClick={onBack}>← 返回配置</button>
          <div className="battle-title-block">
            <div className="eyebrow">BATTLE REPORT・{resultMode === 'optimal' ? 'OPTIMAL ROUTE' : 'AUTO SIMULATION'}</div>
            <h1>戰鬥模擬結果</h1>
          </div>
        </div>
        <div className="battle-summary">
          <span className={`outcome-pill ${won ? 'win' : lost ? 'lose' : 'limit'}`}>{won ? '勝利' : lost ? '戰敗' : '未分勝負'}</span>
          {summary && (
            <>
              <span className="stat-pill">用時 <b>{summary.t} T</b></span>
              <span className="stat-pill">總行動值 <b>{summary.totalAv.toFixed(1)}</b></span>
              <span className="stat-pill">輪次 <b>{summary.cycles}</b></span>
              <span className="stat-pill">決策步數 <b>{summary.steps}</b></span>
              {summary.stars !== undefined && <span className="stat-pill gold" title="依關卡 ProgressValueList 推定：3 輪內 ★★★、5 輪內 ★★、通關 ★">通關星數 <b>{'★'.repeat(summary.stars)}{'☆'.repeat(3 - summary.stars)}</b>（候選）</span>}
              <span className="stat-pill">剩餘秘技點 <b>{summary.techniquePointsLeft}</b></span>
            </>
          )}
          {plan && resultMode === 'optimal' && (
            <span className="stat-pill gold">已評估 <b>{plan.expanded.toLocaleString()}</b>・敵剩餘 HP <b>{fmt(plan.enemyRemainingHp)}</b></span>
          )}
        </div>
      </header>

      <div className="battle-layout">
        <aside className="order-panel glass-panel">
          <div className="order-head">
            <div>
              <div className="eyebrow">ACTION ORDER</div>
              <h2>行動軸</h2>
            </div>
            <span className="order-step">STEP {index + 1}/{frames.length}</span>
          </div>
          <div className="order-list">
            {orderUnits.slice(0, 11).map((u, k) => (
              <button key={`${u.index}-${k}`} className={`order-card ${u.index === frame.actor ? 'active' : ''} ${u.side} ${u.summon ? 'summon' : ''}`} onClick={() => setDetailUnit(u.index)} title={`${u.name}・AV ${Number.isFinite(u.av) ? u.av.toFixed(1) : '∞'}`}>
                <span className="order-pos">{k === 0 && u.index === frame.actor ? '▶' : ''}</span>
                <UnitPortrait unit={u} size={46} />
                <div className="order-meta">
                  <span className="order-name">{u.name}</span>
                  <span className="order-sub">{u.side === 'ally' ? '我方' : '敵方'}{u.summon ? `・${summonLabel(u)}` : ''}</span>
                </div>
                <span className="order-av">{u.index === frame.actor ? 'NOW' : Number.isFinite(u.av) ? Math.max(0, u.av).toFixed(0) : '∞'}</span>
              </button>
            ))}
          </div>
          <div className="order-footer">
            <span>輪次 {frame.cycle}</span>
            <span>戰技點 {frame.sp}</span>
            <span>秘技點 {frame.techniquePoints}</span>
            {(frame.punchlines > 0 || frame.ahaInstant) && <span>笑點 {frame.punchlines}{frame.ahaInstant ? '・阿哈時刻' : ''}</span>}
          </div>
          {frame.gauges.length > 0 && (
            <div className="gauge-list">
              {frame.gauges.map((g) => (
                <div key={g.id} className="gauge-row" title={g.text}>
                  <span className="gauge-label">{g.label}</span>
                  {g.max > 1 ? (
                    <span className="gauge-track"><span className="gauge-fill" style={{ width: `${Math.min(100, (g.value / g.max) * 100)}%` }} /></span>
                  ) : null}
                  <span className="gauge-text">{g.text}</span>
                </div>
              ))}
            </div>
          )}
        </aside>

        <main className="battle-main">
          <section className="battle-stage">
            <div className="stage-glow" />
            <div className="stage-topbar">
              <div className="stage-av-chip"><span>用時</span><b>{frame.t} T</b><small>AV {frame.avBefore.toFixed(1)}</small></div>
              <div className="stage-banner" title={frame.label}>{frame.label}</div>
              <div className="stage-av-chip right"><span>回合</span><b>{frame.cycle}</b><small>SP {frame.sp}</small></div>
            </div>
            <div className="stage-arena">
              <div className="arena-side allies-side">
                {allies.map((u) => (
                  <BattleUnitCard key={u.index} unit={u} active={frame.actor === u.index} onDetail={() => setDetailUnit(u.index)} />
                ))}
                {summons.length > 0 && (
                  <div className="summon-strip">
                    {summons.map((u) => (
                      <button key={u.index} className={`summon-chip ${u.alive ? '' : 'dead'}`} onClick={() => setDetailUnit(u.index)}>
                        <UnitPortrait unit={u} size={26} /><span>{u.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="arena-center">
                <div className="vs-orb">VS</div>
                <div className="arena-caption">T {frame.t}・輪次 {frame.cycle}</div>
              </div>
              <div className="arena-side enemies-side">
                {enemies.map((u) => (
                  <BattleUnitCard key={u.index} unit={u} active={frame.actor === u.index} onDetail={() => setDetailUnit(u.index)} />
                ))}
              </div>
            </div>
            <div className="stage-bottom-bar">
              <span>🔎 點擊任一角色卡或「詳情」查看完整數值與 Buff / Debuff</span>
              <span>行動值 {frame.totalAv.toFixed(1)}・T {frame.t}</span>
            </div>
          </section>

          <section className="battle-controls glass-panel">
            <div className="playback-row">
              <button className="hsr-btn small" onClick={() => { setPlaying(false); setIndex(0); }} disabled={index <= 0}>⏮ 開場</button>
              <button className="hsr-btn small" onClick={() => { setPlaying(false); setIndex(Math.max(0, index - 1)); }} disabled={index <= 0}>◀ 上一步</button>
              <button className={`hsr-btn small ${playing ? 'gold' : 'primary'}`} onClick={() => setPlaying((p) => !p)}>
                {playing ? '❚❚ 暫停' : '▶ 播放'}
              </button>
              <button className="hsr-btn small" onClick={() => { setPlaying(false); setIndex(Math.min(frames.length - 1, index + 1)); }} disabled={index >= frames.length - 1}>下一步 ▶</button>
              <button className="hsr-btn small" onClick={() => { setPlaying(false); setIndex(frames.length - 1); }} disabled={index >= frames.length - 1}>結算 ⏭</button>
              <span className="step-counter">第 {index + 1} / {frames.length} 步</span>
            </div>
            <div className="current-action-card">
              <span className={`step-kind ${frame.kind}`}>{kindLabel(frame.kind)}</span>
              <b>{frame.label}</b>
              <span className="step-meta">輪次 {frame.cycle}・AV {frame.totalAv.toFixed(1)}・T {frame.t}・戰技點 {frame.sp}</span>
            </div>
          </section>

          <div className="battle-lower">
            <section className="glass-panel plan-panel">
              <div className="section-head compact">
                <div>
                  <div className="eyebrow">ACTION PLAN</div>
                  <h2>詳細行動方案</h2>
                </div>
                {resultMode === 'optimal' && <span className="saved-pill gold">最優解</span>}
              </div>
              <p className="note">
                {resultMode === 'optimal'
                  ? '已依尋優器計算出的最佳操作序列自動回放；點擊任一列可跳到該步查看數值、狀態與傷害乘區。'
                  : '依角色自動策略完成戰鬥；點擊任一列可跳到該步查看數值、狀態與傷害乘區。'}
              </p>
              <div className="plan-table-wrap">
                <table className="plan-table">
                  <thead>
                    <tr><th>#</th><th>輪次</th><th>T</th><th>行動值</th><th>類型</th><th>角色</th><th>行動</th></tr>
                  </thead>
                  <tbody>
                    {frames.map((f, k) => (
                      <tr key={k} className={k === index ? 'current' : ''} onClick={() => { setPlaying(false); setIndex(k); }}>
                        <td>{k + 1}</td>
                        <td>{f.cycle}</td>
                        <td>{f.t}T</td>
                        <td>{f.avBefore.toFixed(1)}</td>
                        <td>{f.kind === 'done' ? '—' : kindLabel(f.kind)}</td>
                        <td>{f.actor !== undefined ? f.units[f.actor]?.name ?? '—' : '—'}</td>
                        <td>{f.label}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {summary && (
                <details className="damage-details">
                  <summary>傷害統計（本場）</summary>
                  <div className="damage-grid">
                    {summary.damage.map((d, k) => (
                      <div key={k} className="damage-row"><span>{d.name}</span><b>{fmt(d.dmg)}</b></div>
                    ))}
                  </div>
                </details>
              )}
            </section>

            <section className="glass-panel log-panel">
              <div className="section-head compact">
                <div>
                  <div className="eyebrow">BATTLE LOG</div>
                  <h2>本步戰鬥日誌與乘區明細</h2>
                </div>
                <span className="count-pill">{frame.log.length} 筆</span>
              </div>
              <div className="log">
                {frame.log.map((entry, k) => {
                  const data = (entry.data ?? undefined) as Record<string, unknown> | undefined;
                  const isHit = entry.kind === 'hit' && data && typeof data.damage === 'number';
                  return (
                    <div key={k} className={`log-entry ${entry.kind} ${isHit ? 'hit' : ''}`}>
                      <span className="av">{entry.av.toFixed(1)}</span>
                      <span className={isHit && data?.crit ? 'crit-text' : ''}>{entry.text}</span>
                      {isHit && data?.crit ? <span className="badge crit">暴擊</span> : null}
                      {isHit && data?.broke ? <span className="badge timing">擊破</span> : null}
                      {isHit && data?.killed ? <span className="badge timing">擊殺</span> : null}
                      {isHit && <Breakdown data={data!} />}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        </main>
      </div>

      {detail && <UnitDetailDrawer frame={frame} unit={detail} onClose={() => setDetailUnit(null)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// main app
// ---------------------------------------------------------------------------------------------
const SAVED_BUILD_KEY = 'hsr-battle-lab:saved-builds:v1';
const TEAM_KEY = 'hsr-battle-lab:team:v1';

function loadSavedBuilds(): Record<string, AllyDraft> {
  try {
    const raw = localStorage.getItem(SAVED_BUILD_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, AllyDraft>;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* ignore corrupt storage */ }
  return {};
}

function loadTeam(): AllyDraft[] {
  try {
    const raw = localStorage.getItem(TEAM_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AllyDraft[];
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((d) => d && typeof d.characterId === 'string' && Array.isArray(d.pieces) && d.pieces.length === 6)) return parsed.slice(0, 4);
    }
  } catch { /* ignore corrupt storage */ }
  return presetSeele().team;
}

export function App() {
  const [view, setView] = useState<'builder' | 'battle'>('builder');
  const [team, setTeam] = useState<AllyDraft[]>(() => loadTeam());
  const [kitLoadEpoch, setKitLoadEpoch] = useState(0);
  const [selectedSlot, setSelectedSlot] = useState(0);
  const [savedBuilds, setSavedBuilds] = useState<Record<string, AllyDraft>>(() => loadSavedBuilds());
  const [rosterQuery, setRosterQuery] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [enemies, setEnemies] = useState<EnemyDraft[]>(() => presetSeele().enemies);
  const [critMode, setCritMode] = useState<'expectation' | 'roll'>('expectation');
  const [seed, setSeed] = useState(1);
  const [startEnergyRatio, setStartEnergyRatio] = useState(0.5);
  const [startSp, setStartSp] = useState(3);
  const [techniquePoints, setTechniquePoints] = useState(5);
  const [techInitiator, setTechInitiator] = useState<number | null>(null);
  const [scMode, setScMode] = useState<ScenarioMode>('moc');
  const [scSeasonId, setScSeasonId] = useState('');
  const [scStageKey, setScStageKey] = useState('');
  const [scGroupKey, setScGroupKey] = useState('');
  const [scenarioNote, setScenarioNote] = useState<string | null>(null);
  const [chainRows, setChainRows] = useState<ChainRow[] | null>(null);
  /** Cycle length overrides (Anomaly Arbitration lengthens its first cycle; the value is not in the crawl). Empty = engine defaults. */
  const [scFirstCycleAv, setScFirstCycleAv] = useState('');
  const [scLaterCycleAv, setScLaterCycleAv] = useState('');
  const [beamWidth, setBeamWidth] = useState(24);
  const [maxDepth, setMaxDepth] = useState(40);
  const [allyDmgBoost, setAllyDmgBoost] = useState(0);
  const [allyDmgReduction, setAllyDmgReduction] = useState(0);
  const [enemyHpMult, setEnemyHpMult] = useState(1);
  const [enemyDmgBoost, setEnemyDmgBoost] = useState(0);
  const [frames, setFrames] = useState<Frame[] | null>(null);
  const [frameIdx, setFrameIdx] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [plan, setPlan] = useState<OptimizeResult | null>(null);
  const [resultMode, setResultMode] = useState<'auto' | 'optimal'>('auto');
  const [detailUnit, setDetailUnit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scenarioCatalog, setScenarioCatalog] = useState<Record<string, import('../../../packages/data/src/index.ts').ScenarioSeason[]>>({
    moc: [], fiction: [], doom: [], peak: [],
  });
  const [scenarioCatalogLoaded, setScenarioCatalogLoaded] = useState(false);
  const optimizerWorkerRef = useRef<Worker | null>(null);
  const optimizeRequestIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    void loadScenarioCatalog().then((catalog) => {
      if (active) {
        setScenarioCatalog(catalog);
        setScenarioCatalogLoaded(true);
      }
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? `載入終局場景資料失敗：${cause.message}` : String(cause));
    });
    return () => { active = false; };
  }, []);

  const enemySkillIdsKey = useMemo(() => [...new Set(enemies.map((enemy) => enemy.enemyId))].sort().join(','), [enemies]);
  useEffect(() => {
    if (!enemySkillIdsKey) return;
    void loadEnemyDataForIds(enemySkillIdsKey.split(',')).then(() => {
      setKitLoadEpoch((value) => value + 1);
    }).catch((cause) => {
      setError(cause instanceof Error ? `載入敵人戰鬥資料失敗：${cause.message}` : String(cause));
    });
  }, [enemySkillIdsKey]);
  const teamCharacterIdsKey = useMemo(
    () => [...new Set([...team.map((member) => member.characterId), ...Object.keys(savedBuilds)])].sort().join(','),
    [team, savedBuilds],
  );
  useEffect(() => {
    if (!teamCharacterIdsKey) return;
    let active = true;
    const ids = teamCharacterIdsKey.split(',');
    void loadCharacterDataForIds(ids).then(() => {
      if (active) setKitLoadEpoch((value) => value + 1);
    });
    void loadCharacterKits(ids).then(() => {
      if (active) setKitLoadEpoch((value) => value + 1);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? `載入角色戰鬥腳本失敗：${cause.message}` : String(cause));
    });
    return () => { active = false; };
  }, [teamCharacterIdsKey]);
  useEffect(() => { try { localStorage.setItem(TEAM_KEY, JSON.stringify(team)); } catch { /* ignore quota */ } }, [team]);
  useEffect(() => () => { optimizerWorkerRef.current?.terminate(); optimizerWorkerRef.current = null; }, []);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'auto' }); }, [view]);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (selectedSlot > Math.max(0, team.length - 1)) setSelectedSlot(Math.max(0, team.length - 1));
  }, [team.length, selectedSlot]);

  const modeInfo = useMemo(() => Object.fromEntries(Object.entries(MODES).map(([k, list]) => [k, list[list.length - 1]])), []);

  const speedRows = useMemo(() => {
    const rows: { name: string; spd: number; av: number; times: number[]; side: 'ally' | 'enemy' }[] = [];
    for (const d of team) {
      try {
        const st = previewAllyStats(toAllyConfig(d));
        const spd = st?.SPD ?? 0;
        rows.push({ name: displayCharName(d.characterId), spd, av: spd > 0 ? 10000 / spd : Number.POSITIVE_INFINITY, times: turnTimes(spd, 450), side: 'ally' });
      } catch { /* skip invalid draft */ }
    }
    for (const e of enemies) {
      const info = ENEMIES[e.enemyId];
      if (!info) continue;
      const st = computeEnemyStats(e.enemyId, { level: e.level, growth: e.growth, hardGroup: e.hardGroup, eliteGroup: e.eliteGroup });
      const spd = st?.spd ?? 0;
      rows.push({ name: `${info.name}${e.count > 1 ? `×${e.count}` : ''}`, spd, av: spd > 0 ? 10000 / spd : Number.POSITIVE_INFINITY, times: turnTimes(spd, 450), side: 'enemy' });
    }
    return rows.sort((a, b) => a.av - b.av);
  }, [team, enemies, kitLoadEpoch]);
  const breakpointRows = useMemo(() => speedBreakpoints(3, 4), []);

  const attackTechAllies = team.map((d, i) => ({ i, char: getCharacter(d.characterId) })).filter((x) => x.char && effectiveTechniqueType(x.char.id, x.char.techniqueType) === 'attack' && team[x.i].technique);
  const fieldTechAllies = team.map((d, i) => ({ i, char: getCharacter(d.characterId) })).filter((x) => x.char && effectiveTechniqueType(x.char.id, x.char.techniqueType) === 'field' && team[x.i].technique);
  const effInitiator = attackTechAllies.find((x) => x.i === techInitiator)?.i ?? attackTechAllies[0]?.i;

  const scSeasons = scenarioCatalog[scMode] ?? [];
  const scSeason = scSeasons.find((s) => s.id === scSeasonId) ?? scSeasons[0];
  const scStages = scSeason?.stages ?? [];
  const scStage = scStages.find((st) => st.key === scStageKey) ?? scStages[0];
  const scGroups = scStage?.groups ?? [];
  const scGroup = scGroups.find((g) => g.key === scGroupKey) ?? scGroups[0];
  // The stage row of the selection supplies the numbers the effect texts leave out.
  const scScenarioCtx = scenarioContextOf({ mode: scMode, seasonId: scSeason?.id, stageId: scStage?.key, peak: { hard: scStage?.key === PEAK_HARD_KEY } });
  const scPeak = scMode === 'peak' ? peakSelection(scScenarioCtx) : undefined;
  const scPeakMechanics = scPeak ? resolvePeakMechanics(scPeak) : undefined;
  const bossTitle = scPeak ? (peakSelection({ mode: 'peak', seasonId: scSeason?.id, stageId: String(scPeak.group.bossLevelId) })?.level.title ?? '王棋') : '';

  const teamIds = team.map((d) => d.characterId);
  const selectedDraft = team[Math.min(selectedSlot, Math.max(0, team.length - 1))];
  const activeSlot = team.length === 0 ? 0 : Math.min(selectedSlot, team.length - 1);

  function toastMsg(msg: string): void {
    setToast(msg);
  }

  function removeFromTeam(index: number): void {
    const next = team.filter((_, k) => k !== index);
    setTeam(next);
    setSelectedSlot(Math.max(0, Math.min(next.length > 0 ? next.length - 1 : 0, index >= next.length ? next.length - 1 : index)));
  }

  function pickCharacter(id: string, useSaved: boolean): void {
    const char = CHARACTERS[id];
    if (!char) return;
    if (!SUPPORTED_CHARACTER_IDS.includes(id)) {
      toastMsg(`${displayCharName(id)} 的戰鬥腳本尚未建模（僅資料入庫，見 COVERAGE.md）`);
      return;
    }
    const saved = savedBuilds[id];
    const draft = useSaved && saved ? CLONE_DRAFT(saved) : defaultDraft(id);
    // Alternate forms of one character (March 7th Preservation / Hunt, the Trailblazer's paths) replace each other.
    const forms = formIdsOf(id);
    const otherIdx = team.findIndex((x) => x.characterId !== id && forms.includes(x.characterId));
    if (otherIdx >= 0) {
      const otherForm = team[otherIdx].characterId;
      const next = team.slice();
      next[otherIdx] = draft;
      setTeam(next);
      setSelectedSlot(otherIdx);
      toastMsg(`${displayCharName(id)} 與 ${displayCharName(otherForm)} 為同一角色，已替換第 ${otherIdx + 1} 位隊員`);
      return;
    }
    const existing = team.findIndex((x) => x.characterId === id);
    if (existing >= 0) {
      if (useSaved) {
        const next = team.slice();
        next[existing] = draft;
        setTeam(next);
        setSelectedSlot(existing);
        toastMsg(`已套用「${displayCharName(id)}」的保存配置`);
      } else {
        setSelectedSlot(existing);
        toastMsg(`「${displayCharName(id)}」已在小隊中，已選取該位置`);
      }
      return;
    }
    if (team.length < 4) {
      setTeam([...team, draft]);
      setSelectedSlot(team.length);
      toastMsg(useSaved ? `已套用「${displayCharName(id)}」的保存配置並加入小隊` : `已將「${displayCharName(id)}」加入小隊`);
    } else {
      const idx = Math.max(0, Math.min(3, selectedSlot));
      const next = team.slice();
      next[idx] = draft;
      setTeam(next);
      setSelectedSlot(idx);
      toastMsg(useSaved ? `已套用「${displayCharName(id)}」的保存配置（第 ${idx + 1} 位）` : `已用「${displayCharName(id)}」替換第 ${idx + 1} 位隊員`);
    }
  }

  function saveBuild(draft: AllyDraft): void {
    const char = CHARACTERS[draft.characterId];
    const next = { ...savedBuilds, [draft.characterId]: CLONE_DRAFT(draft) };
    setSavedBuilds(next);
    try { localStorage.setItem(SAVED_BUILD_KEY, JSON.stringify(next)); } catch { /* ignore quota */ }
    toastMsg(`已保存「${char?.name ?? draft.characterId}」的詳細配置`);
  }

  function deleteSaved(id: string): void {
    const next = { ...savedBuilds };
    delete next[id];
    setSavedBuilds(next);
    try { localStorage.setItem(SAVED_BUILD_KEY, JSON.stringify(next)); } catch { /* ignore quota */ }
    toastMsg(`已刪除「${CHARACTERS[id]?.name ?? id}」的保存配置`);
  }

  /** The roster of a crawled node as simulator enemies; monsters missing from the enemy table are skipped and named. */
  function rosterOf(group: ScenarioGroup): { list: EnemyDraft[]; missing: string[] } {
    const list: EnemyDraft[] = [];
    const missing: string[] = [];
    for (const w of [...group.waves].sort((a, b) => a.waveIndex - b.waveIndex)) {
      for (const m of w.monsters) {
        if (!ENEMIES[m.id]) {
          missing.push(`${m.name}(${m.id})`);
          continue;
        }
        list.push({
          enemyId: m.id, name: m.name, level: m.level, growth: w.waveMultiplier || 1, count: m.count, wave: w.waveIndex - 1, hpMult: 1, unitHp: m.unitHp,
          hardGroup: m.hardLevelGroup, eliteGroup: m.eliteGroup,
        });
      }
    }
    return { list, missing };
  }

  const enemyConfig = (e: EnemyDraft): SimConfig['enemies'][number] => ({
    enemyId: e.enemyId, level: e.level, growth: e.growth, count: e.count, wave: e.wave, hpMult: e.hpMult,
    ...(e.unitHp !== undefined ? { unitHp: e.unitHp } : {}),
    ...(e.name && e.name !== ENEMIES[e.enemyId]?.name ? { name: e.name } : {}),
    ...(e.hardGroup !== undefined ? { hardGroup: e.hardGroup } : {}),
    ...(e.eliteGroup !== undefined ? { eliteGroup: e.eliteGroup } : {}),
  });

  function loadScenario() {
    if (!scSeason || !scStage || !scGroup) return;
    const { list, missing } = rosterOf(scGroup);
    if (list.length === 0) {
      setError('此節點沒有可載入的敵人');
      return;
    }
    setEnemies(list);
    setEnemyHpMult(1);
    const monsters = scGroup.waves.reduce((n, w) => n + w.monsters.reduce((k, m) => k + m.count, 0), 0);
    const base = `${SCENARIO_MODE_LABEL[scMode]} #${scSeason.id} ${scSeason.label}${scStages.length > 1 ? `・${scStage.name}` : ''}・${scGroup.name}：${scGroup.waves.length} 波 / ${monsters} 隻 / 總 HP ${fmt(scGroup.sideHp)}`;
    setScenarioNote(missing.length ? `${base}（略過不在 4.8 敵人表的：${missing.join('、')}）` : base);
    setError(null);
    toastMsg('已載入場景敵人與單體 HP');
  }

  function buildConfig(): SimConfig {
    return {
      team: team.map(toAllyConfig),
      enemies: enemies.map(enemyConfig),
      scenario: {
        mode: scMode, allyDmgBoost, allyDmgReduction, enemyHpMult, enemyDmgBoost,
        // Only activate season effects after an actual scenario node has been loaded.
        effects: scenarioNote && scSeason ? scSeason.effects : [],
        // The loaded season / stage selects the crawled row behind the effects.
        ...(scenarioNote && scSeason ? { seasonId: scSeason.id, stageId: scStage?.key, peak: { hard: scStage?.key === PEAK_HARD_KEY } } : {}),
        ...(Number(scFirstCycleAv) > 0 ? { firstCycleAv: Number(scFirstCycleAv) } : {}),
        ...(Number(scLaterCycleAv) > 0 ? { laterCycleAv: Number(scLaterCycleAv) } : {}),
      },
    };
  }

  function battleOptions() {
    return { critMode, seed, startEnergyRatio, startSp, techniquePoints, techniques: true, techniqueInitiator: effInitiator };
  }

  async function handleRun() {
    setError(null);
    try {
      const cfg = buildConfig();
      await Promise.all([
        loadCharacterKits(cfg.team.map((member) => member.characterId)),
        loadEnemyDataForIds(cfg.enemies.map((enemy) => enemy.enemyId)),
        loadEnemyWikiData(),
      ]);
      const b = createSimulation(cfg, { ...battleOptions(), log: true });
      const fs = runFrames(b, autoDriver());
      setFrames(fs);
      setFrameIdx(0);
      setSummary(summarize(b, cfg.scenario));
      setPlan(null);
      setResultMode('auto');
      setDetailUnit(null);
      setView('battle');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Anomaly Arbitration runs as a chain: the three knight levels with the current team, then the
   * king level and its 絕境 difficulty. Each level is one battle on the stage's first node.
   */
  /** The levels a chain run covers: those of the season whose stage has a node to load. */
  function chainLevels(): { key: string; hard: boolean }[] {
    if (!scPeak || !scSeason) return [];
    return [...peakChain(scPeak).map((id) => ({ key: String(id), hard: false })), { key: PEAK_HARD_KEY, hard: true }].filter((level) => scSeason!.stages.some((st) => st.key === level.key));
  }

  async function handleRunChain() {
    if (!scSeason || !scPeak) return;
    setError(null);
    setBusy(true);
    try {
      const stages = (key: string) => scSeason!.stages.find((st) => st.key === key);
      const levels = [
        ...peakChain(scPeak).map((id) => ({ id, key: String(id), hard: false })),
        { id: scPeak.group.bossLevelId, key: PEAK_HARD_KEY, hard: true },
      ].filter((level) => stages(level.key)?.groups[0]);
      const rosters = levels.map((level) => rosterOf(stages(level.key)!.groups[0]!).list);
      await Promise.all([
        loadCharacterKits(team.map((d) => d.characterId)),
        loadEnemyDataForIds(rosters.flat().map((e) => e.enemyId)),
        loadEnemyWikiData(),
      ]);
      const rows: ChainRow[] = [];
      for (const [k, level] of levels.entries()) {
        const info = peakSelection({ mode: 'peak', seasonId: scSeason!.id, stageId: level.key, peak: { hard: level.hard } })!;
        const scenario: ScenarioConfig = { mode: 'peak', seasonId: scSeason!.id, stageId: level.key, peak: { hard: level.hard }, effects: scSeason!.effects };
        const b = createSimulation({ team: team.map(toAllyConfig), enemies: rosters[k]!.map(enemyConfig), scenario }, { ...battleOptions(), log: false, maxSteps: 4000 });
        const driver = autoDriver();
        for (let n = 0; n < 4000; n++) if (advance(b, driver).kind === 'done') break;
        const cleared = b.st.outcome === 'win';
        rows.push({
          title: `${info.level.title}${level.hard ? '・絕境' : ''}`, hard: level.hard, outcome: b.st.outcome ?? 'limit', reason: b.st.outcomeReason,
          cycles: b.st.cyclesUsed, limit: peakCycleLimit(info), stars: peakStars(info.level.progress, cleared, b.st.cyclesUsed),
          remaining: b.st.units.filter((_, i) => b.defs[i].side === 'enemy' && b.st.units[i].deployed).reduce((n, u) => n + Math.max(0, u.hp), 0),
        });
      }
      setChainRows(rows);
      toastMsg(`連續挑戰完成：${rows.length} 個關卡`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleOptimize() {
    setError(null);
    optimizerWorkerRef.current?.terminate();
    try {
      const cfg = buildConfig();
      await loadCharacterKits(cfg.team.map((member) => member.characterId));
      await loadEnemyDataForIds(cfg.enemies.map((enemy) => enemy.enemyId));
      const simOptions = battleOptions();
      const requestId = ++optimizeRequestIdRef.current;
      const worker = createOptimizerWorker();
      optimizerWorkerRef.current = worker;
      setBusy(true);

      worker.onmessage = (event: MessageEvent<{ requestId: number; result?: OptimizeResult; error?: string }>) => {
        if (event.data.requestId !== optimizeRequestIdRef.current) return;
        worker.terminate();
        if (optimizerWorkerRef.current === worker) optimizerWorkerRef.current = null;
        setBusy(false);
        if (event.data.error || !event.data.result) {
          setError(event.data.error ?? '尋優工作執行失敗');
          return;
        }
        void (async () => {
          try {
            const { planDriver } = await import('../../../packages/optimizer/src/plan-driver.ts');
            await loadEnemyWikiData();
            const res = event.data.result!;
            const b = createSimulation(cfg, { ...simOptions, log: true });
            const fs = runFrames(b, planDriver(res.plan));
            const s = summarize(b, cfg.scenario);
            setPlan(res);
            setFrames(fs);
            setFrameIdx(0);
            setSummary({ ...s, outcome: `${s.outcome}（最優方案）` });
            setResultMode('optimal');
            setDetailUnit(null);
            setView('battle');
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        })();
      };
      worker.onerror = (event) => {
        worker.terminate();
        if (optimizerWorkerRef.current === worker) optimizerWorkerRef.current = null;
        setBusy(false);
        setError(event.message || '尋優 Worker 發生錯誤');
      };
      worker.postMessage({
        requestId,
        config: cfg,
        options: { beamWidth, maxDepth, options: { ...simOptions, log: false } },
      });
    } catch (e) {
      optimizerWorkerRef.current?.terminate();
      optimizerWorkerRef.current = null;
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function handleCancelOptimize() {
    optimizerWorkerRef.current?.terminate();
    optimizerWorkerRef.current = null;
    optimizeRequestIdRef.current++;
    setBusy(false);
    setToast('已取消尋優計算');
  }

  if (view === 'battle' && frames) {
    return (
      <div className="hsr-app battle-root">
        <BattleView
          frames={frames}
          index={frameIdx}
          setIndex={setFrameIdx}
          summary={summary}
          plan={plan}
          resultMode={resultMode}
          detailUnit={detailUnit}
          setDetailUnit={setDetailUnit}
          onBack={() => setView('builder')}
        />
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  return (
    <div className="hsr-app">
      <header className="hsr-topbar glass-panel">
        <div className="brand-block">
          <div className="brand-emblem">✦</div>
          <div>
            <div className="eyebrow">HONKAI: STAR RAIL・BATTLE LAB</div>
            <h1>星穹鐵道 戰鬥實驗室</h1>
            <div className="brand-sub">資料版本 {DATA_VERSION}・官方 Wiki + StarRailRes + Bilibili Wiki + 遊戲設定表</div>
          </div>
        </div>
        <nav className="mode-tabs" aria-label="終局玩法">
          {SCENARIO_MODES.map((m) => (
            <button
              key={m}
              className={`mode-tab ${scMode === m ? 'active' : ''} mode-${m}`}
              onClick={() => { setScMode(m); setScSeasonId(''); setScStageKey(''); setScGroupKey(''); setScenarioNote(null); }}
            >
              <span className="mode-icon">{m === 'moc' ? '🌌' : m === 'fiction' ? '📖' : m === 'doom' ? '☄' : '⚔'}</span>
              <span>{SCENARIO_MODE_LABEL[m]}</span>
              <small>{scenarioCatalogLoaded ? `${scenarioCatalog[m]?.length ?? 0} 期` : '載入中…'}</small>
            </button>
          ))}
        </nav>
        <div className="topbar-meta">
          <span className="saved-count">★ 已保存 {Object.keys(savedBuilds).filter((id) => CHARACTERS[id]).length}</span>
        </div>
      </header>

      <div className="builder-layout">
        <RosterPanel
          savedBuilds={savedBuilds}
          query={rosterQuery}
          setQuery={setRosterQuery}
          teamIds={teamIds}
          onPick={pickCharacter}
          onDeleteSaved={deleteSaved}
        />

        <main className="builder-right">
          <section className="glass-panel team-panel">
            <div className="section-head">
              <div>
                <div className="eyebrow">SQUAD SETUP</div>
                <h2>4 人小隊詳細配置</h2>
              </div>
              <span className="hint">{team.length === 4 ? '點擊左側角色可替換目前選取的隊員' : '點擊左側頭像加入小隊，最多 4 人'}</span>
            </div>
            <div className="team-slots">
              {[0, 1, 2, 3].map((slot) => (
                <TeamSlotCard
                  key={slot}
                  index={slot}
                  draft={team[slot] ?? null}
                  selected={activeSlot === slot}
                  saved={!!team[slot] && !!savedBuilds[team[slot].characterId]}
                  kitLoadEpoch={kitLoadEpoch}
                  onSelect={() => setSelectedSlot(slot)}
                  onRemove={() => removeFromTeam(slot)}
                />
              ))}
            </div>
            {selectedDraft ? (
              <AllyEditor
                key={activeSlot}
                draft={selectedDraft}
                saved={!!savedBuilds[selectedDraft.characterId]}
                kitLoadEpoch={kitLoadEpoch}
                blockedIds={new Set(
                  team
                    .filter((_, k) => k !== activeSlot)
                    .flatMap((x) => formIdsOf(x.characterId)),
                )}
                teamInfo={{
                  allyCount: team.length,
                  samePathAllies: team.filter((x) => x !== selectedDraft && getCharacter(x.characterId)?.path === getCharacter(selectedDraft.characterId)?.path).length,
                  hasSummon: SUMMON_OWNER_IDS.has(selectedDraft.characterId),
                  hasMemosprite: MEMOSPRITE_OWNER_IDS.has(selectedDraft.characterId),
                  position: activeSlot,
                  maxEnergy: NON_ENERGY_CHAR_IDS.has(selectedDraft.characterId) ? 0 : (getCharacter(selectedDraft.characterId)?.maxSp ?? 0),
                  isFellowship: isTrailblazeFellowship(selectedDraft.characterId),
                  otherFellowshipAllies: team.filter((x) => x !== selectedDraft && isTrailblazeFellowship(x.characterId)).length,
                }}
                onChange={(next) => setTeam(team.map((x, k) => (k === activeSlot ? next : x)))}
                onRemove={() => removeFromTeam(activeSlot)}
                onSave={() => saveBuild(selectedDraft)}
              />
            ) : (
              <div className="empty-detail">
                <div className="empty-emblem">✦</div>
                <p>小隊目前是空的。從左側角色列表點擊一位角色開始配置。</p>
              </div>
            )}
          </section>

          <section className="glass-panel scenario-panel">
            <div className="section-head">
              <div>
                <div className="eyebrow">SCENARIO・{SCENARIO_MODE_LABEL[scMode]}</div>
                <h2>敵人與場景選擇</h2>
              </div>
              <span className={`mode-chip mode-${scMode}`}>{SCENARIO_MODE_LABEL[scMode]}・{scSeasons.length} 期</span>
            </div>
            <div className="scenario-box">
              <div className="scenario-controls">
                <label>期數
                  <select value={scSeason?.id ?? ''} onChange={(e) => { setScSeasonId(e.target.value); setScStageKey(''); setScGroupKey(''); setScenarioNote(null); }}>
                    {scSeasons.map((s, idx) => <option key={s.id} value={s.id}>#{s.id} {s.label}{idx === 0 ? '（最新）' : ''}</option>)}
                  </select>
                </label>
                {scStages.length > 1 && (
                  <label>關卡
                    <select value={scStage?.key ?? ''} onChange={(e) => { setScStageKey(e.target.value); setScGroupKey(''); setScenarioNote(null); }}>
                      {scStages.map((st) => <option key={st.key} value={st.key}>{st.name}</option>)}
                    </select>
                  </label>
                )}
                <label>節點
                  <select value={scGroup?.key ?? ''} onChange={(e) => { setScGroupKey(e.target.value); setScenarioNote(null); }}>
                    {scGroups.map((g) => <option key={g.key} value={g.key}>{g.name}（{g.waves.length} 波・HP {fmt(g.sideHp)}）</option>)}
                  </select>
                </label>
                <button className="hsr-btn gold" onClick={loadScenario} disabled={!scenarioCatalogLoaded || !scGroup}>載入此節點為場景</button>
                <label title="行動值預算：預設首輪 150、後續每輪 100。異相仲裁會加長首輪，但具體數值不在匯入資料中。">首輪行動值
                  <input type="number" min={1} placeholder="150" value={scFirstCycleAv} onChange={(e) => setScFirstCycleAv(e.target.value)} />
                </label>
                <label title="留空使用預設值 100。">後續輪行動值
                  <input type="number" min={1} placeholder="100" value={scLaterCycleAv} onChange={(e) => setScLaterCycleAv(e.target.value)} />
                </label>
              </div>
              {scenarioNote && <div className="loaded-note">✓ 已載入：{scenarioNote}</div>}
              {scSeason && scSeason.effects.length > 0 && (
                <details className="note fold-box">
                  <summary>本期環境／buff 效果（{scSeason.effects.length} 項；依項目顯示建模狀態）</summary>
                  {scSeason.effects.map((ef, k) => {
                    const support = getScenarioEffectSupport(ef, scScenarioCtx);
                    return <div key={k} className="scenario-effect-row"><b>{ef.name}</b> <span className={`scenario-effect-status status-${support.status}`}>{support.label}</span>：{ef.desc}<small>{support.note}</small></div>;
                  })}
                </details>
              )}
              {scMode === 'peak' && scPeak && (
                <details className="note fold-box" open>
                  <summary>關卡結構與機制（{scPeak.group.title}：{scPeak.group.preLevelIds.length} 個騎士關卡 → {bossTitle}{scPeak.hard ? '・絕境' : ''}；本關輪數上限 {peakCycleLimit(scPeak)}）</summary>
                  <div className="peak-chain">
                    {[...peakChain(scPeak).map((id) => ({ key: String(id), hard: false })), { key: PEAK_HARD_KEY, hard: true }].map((level) => {
                      const info = peakSelection({ mode: 'peak', seasonId: scSeason.id, stageId: level.key, peak: { hard: level.hard } })!;
                      const resolved = resolvePeakMechanics(info);
                      const active = (scStage?.key === level.key);
                      return (
                        <button key={level.key} className={`peak-chain-step ${active ? 'active' : ''} ${level.hard ? 'hard' : ''}`}
                          title={`輪數上限 ${peakCycleLimit(info)}・已建模 ${resolved.mechanics.length}／未建模 ${resolved.unmodelled.length} 項機制`}
                          onClick={() => { setScStageKey(level.key); setScGroupKey(''); setScenarioNote(null); }}>
                          <b>{info.level.title}{level.hard ? '・絕境' : ''}</b>
                          <small>上限 {peakCycleLimit(info)} 輪・機制 {resolved.mechanics.length}/{resolved.mechanics.length + resolved.unmodelled.length}</small>
                        </button>
                      );
                    })}
                  </div>
                  {scPeakMechanics && (
                    <>
                      {scPeakMechanics.mechanics.map((m) => <div key={m.id} className="scenario-effect-row"><b>{m.name}</b> <span className={`scenario-effect-status status-${m.partial ? 'partial' : 'full'}`}>{m.partial ? '部分建模' : '已建模'}</span>：{m.desc}{m.partial && <small>尚未建模：{m.partial}</small>}</div>)}
                      {scPeakMechanics.unmodelled.map((m) => <div key={m.id} className="scenario-effect-row"><b>{m.name}</b> <span className="scenario-effect-status status-none">未建模</span>：{m.desc}</div>)}
                      {scPeakMechanics.mechanics.length === 0 && scPeakMechanics.unmodelled.length === 0 && <div className="scenario-effect-row">此關卡沒有關卡機制。</div>}
                    </>
                  )}
                  <div className="note">星數規則為候選推定（依關卡 ProgressValueList）：3 輪內通關 ★★★、5 輪內 ★★、其餘通關 ★。首輪行動值加長的具體數值未在匯入資料中，可在下方「首輪／後續輪行動值」覆寫。</div>
                  <button className="hsr-btn gold" onClick={handleRunChain} disabled={busy || chainLevels().length === 0}>以目前隊伍連續挑戰 {chainLevels().length} 個關卡</button>
                  {chainRows && (
                    <table className="chain-table">
                      <thead><tr><th>關卡</th><th>結果</th><th>用時</th><th>星數</th><th>敵方剩餘 HP</th></tr></thead>
                      <tbody>
                        {chainRows.map((row) => (
                          <tr key={row.title} className={row.outcome}>
                            <td>{row.title}</td>
                            <td title={row.reason}>{row.outcome === 'win' ? '通關' : row.outcome === 'lose' ? '失敗' : '未分勝負'}</td>
                            <td>{row.cycles} / {row.limit} 輪</td>
                            <td>{'★'.repeat(row.stars)}{'☆'.repeat(3 - row.stars)}</td>
                            <td>{fmt(row.remaining)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </details>
              )}
              {scGroup?.invasion && <div className="note info-box">節點污染：{scGroup.invasion.name} Lv.{scGroup.invasion.level}（比例 {Math.round(scGroup.invasion.ratio * 100)}%，共 {scGroup.invasion.totalCount} 隻）— 機制未建模，HP 以場景表為準。</div>}
              <div className="note">場景資料：hsr-trend.cduyzh.top 各期頁面，共 {scenarioCatalog.moc.length + scenarioCatalog.fiction.length + scenarioCatalog.doom.length + scenarioCatalog.peak.length} 期（混沌回憶 {scenarioCatalog.moc.length}／虛構敘事 {scenarioCatalog.fiction.length}／末日幻影 {scenarioCatalog.doom.length}／異相仲裁 {scenarioCatalog.peak.length}），逐波敵人、等級、數量與單體 HP 原樣匯入。</div>
            </div>

            <div className="enemy-editor-head">
              <h3>目前場景敵人（{enemies.reduce((n, e) => n + e.count, 0)} 隻／{enemies.length} 組）</h3>
              <button className="hsr-btn small" onClick={() => setEnemies([...enemies, defaultEnemy()])}>＋ 新增敵人</button>
            </div>
            {ENEMY_SKILLS_VERSION === 'not-crawled' && (
              <div className="note info-box">尚未匯入遊戲原始敵方技能／AI 資料。於專案根目錄執行 `npm run crawl:enemy-skills`，再執行 `npm run build:data`，即可顯示逐技能參數、階段適用範圍與 AI 決策摘要。</div>
            )}
            <div className="enemy-list">
              {enemies.map((e, i) => {
                const info = ENEMIES[e.enemyId];
                const enemyDetailsLoaded = isEnemyDataLoaded(e.enemyId);
                const set = (patch: Partial<EnemyDraft>) => setEnemies(enemies.map((x, k) => (k === i ? { ...x, ...patch } : x)));
                const phaseCount = info?.phases?.length ?? 1;
                const enemySkillSet = getEnemySkillSet(e.enemyId);
                return (
                  <div key={i} className="enemy-row">
                    <div className="enemy-row-top">
                      <select value={e.enemyId} onChange={(ev) => set({ enemyId: ev.target.value, unitHp: undefined, name: undefined, hardGroup: undefined, eliteGroup: undefined })}>
                        {info && !ENEMY_OPTIONS.some((en) => en.id === e.enemyId) && (
                          <option value={info.id}>
                            {e.name ?? info.name}（{RANK_LABEL[info.rank] ?? info.rank}{info.phases && info.phases.length > 1 ? `・${info.phases.length}階段` : ''}・{info.id}）
                          </option>
                        )}
                        {ENEMY_OPTIONS.map((en) => (
                          <option key={en.id} value={en.id}>
                            {en.name}（{RANK_LABEL[en.rank] ?? en.rank}{en.phases && en.phases.length > 1 ? `・${en.phases.length}階段` : ''}・{en.id}）
                          </option>
                        ))}
                      </select>
                      <label>Lv <NumInput value={e.level} min={1} max={95} width={50} onChange={(v) => set({ level: v, unitHp: undefined })} /></label>
                      <label>成長 <NumInput value={e.growth} step={0.5} min={0.5} width={52} onChange={(v) => set({ growth: v, unitHp: undefined })} /></label>
                      <label>血量 <NumInput value={e.hpMult} step={0.1} min={0.05} width={52} onChange={(v) => set({ hpMult: v })} /></label>
                      <label>數量 <NumInput value={e.count} min={1} max={30} width={44} onChange={(v) => set({ count: v })} /></label>
                      <label>波次 <NumInput value={e.wave} min={0} max={3} width={42} onChange={(v) => set({ wave: v })} /></label>
                      <button className="mini-del" onClick={() => setEnemies(enemies.filter((_, k) => k !== i))} title="移除此敵人">✕</button>
                    </div>
                    {info && enemyDetailsLoaded && (
                      <div className="enemy-info">
                        <span className="enemy-el-badge">弱點：{info.weaknesses.map(elZh).join('、') || '—'}</span>
                        <span>韌性 {Math.round((info.stanceBase * info.mods.stance) / 3)}</span>
                        <span>速度 {Math.round(info.spdBase * info.mods.spd + info.mods.spdAdd)}</span>
                        {e.unitHp !== undefined && <span className="hp-hint">場景單體 HP {fmt(e.unitHp)}（{e.name ?? info.name}）</span>}
                        {phaseCount > 1 && <span className="phase-hint">{phaseCount} 階段（{info.phases!.map((p) => `${Math.round(p.phase_max_hp_ratio * 100)}%`).join(' + ')}；轉階段清狀態、重置韌性並立即行動）</span>}
                      </div>
                    )}
                    {info && !enemyDetailsLoaded && <div className="note">正在載入敵人詳細資料…</div>}
                    {!enemySkillSet && ENEMY_SKILLS_VERSION !== 'not-crawled' && (
                      <div className="note">此敵人尚未關聯到目前匯入的原始技能資料；目前使用通用 AI 估算。</div>
                    )}
                    {enemySkillSet && (
                      <details className="note fold-box enemy-skill-inspector">
                        <summary>原始敵方技能資料（{enemySkillSet.skills.length} 項；遊戲資料版本 {enemySkillSet.id ? ENEMY_SKILLS_VERSION : '—'}）</summary>
                        {ENEMY_SKILLS_COVERAGE && (
                          <div className="scenario-effect-row">
                            <b>本次匯入品質</b>：已解析 {ENEMY_SKILLS_COVERAGE.namedSkillCount}/{ENEMY_SKILLS_COVERAGE.skillRecordCount} 技能名稱、{ENEMY_SKILLS_COVERAGE.describedSkillCount}/{ENEMY_SKILLS_COVERAGE.skillRecordCount} 技能描述；AIName 与路径标识不同（可能复用）{ENEMY_SKILLS_COVERAGE.identityWarningCount} 个敌人。
                          </div>
                        )}
                        <div className="scenario-effect-row">
                          <b>AI 配置</b>：{enemySkillSet.aiPath || '未指定獨立 AI 路徑'}；模板 {enemySkillSet.templateId || '—'}；技能序列 {enemySkillSet.overrideAiSkillSequence.length ? '敵人覆寫' : enemySkillSet.aiSkillSequence.length ? '模板序列' : '未提供'}。
                          {' '}<b>身份校验</b>：{enemySkillSet.aiProfileStatus === 'matched' ? '匹配' : enemySkillSet.aiProfileStatus === 'mismatch' ? 'AIName 指向其他实体（可能复用模板）' : enemySkillSet.aiProfileStatus === 'generic' ? '通用模板（未验证）' : '缺失'}；<b>技能键关联</b>：{enemySkillSet.aiSkillLinkStatus === 'complete' ? '完整' : enemySkillSet.aiSkillLinkStatus === 'partial' ? '部分匹配' : '无可用关联'}。
                        </div>
                        {(() => {
                          // A boss with a behaviour script casts its own skills in order instead of the generic AI.
                          const script = bossScriptStatus(enemySkillSet.id);
                          if (script.state === 'none') return null;
                          const order = Object.entries(script.script.rotation).map(([phase, keys]) => `階段 ${phase}：${keys.join(' → ')}`).join('；');
                          return (
                            <div className={`scenario-effect-row ${script.state === 'scripted' ? '' : 'warning'}`}>
                              <b>行為腳本</b>：
                              {script.state === 'scripted'
                                ? <>已建模，{script.script.name}依序施放自己的技能（{order}；行動順序{script.script.rotationSource === 'aiCycle' ? '來自已核對的 AI 循環' : '為推定'}，蓄力後的技能緊接著施放）。未建模：{script.script.unmodelled.length ? script.script.unmodelled.join('、') : '無'}。</>
                                : <>腳本參數與技能資料不符，已退回通用 AI：{script.problems.join('；')}。</>}
                            </div>
                          );
                        })()}
                        {(enemySkillSet.aiSkillCycles ?? []).length > 0 && (
                          <div className="scenario-effect-row">
                            <b>解析出的 AIFlag 技能循环（仅简单状态链）</b>
                            {(enemySkillSet.aiSkillCycles ?? []).map((cycle, cycleIndex) => (
                              <small key={`ai-cycle-${cycle.phase}-${cycleIndex}`}>
                                阶段 {cycle.phase}：{cycle.skills.join(' → ')}{cycle.loop ? '（循环）' : '（非循环分支）'}
                              </small>
                            ))}
                            <small>当前模拟器已将呼雷的阶段循环接入行动；其他敌人的循环暂作可核查数据展示，条件决策仍需逐敌人验证。</small>
                          </div>
                        )}
                        {(enemySkillSet.aiProfileWarnings ?? []).map((warning, warningIndex) => (
                          <div className="scenario-effect-row warning" key={`ai-warning-${warningIndex}`}>⚠ {warning}</div>
                        ))}
                        {(enemySkillSet.sequenceSkillIds ?? []).length > 0 && (
                          <div className="scenario-effect-row"><b>遊戲原生技能序列</b>：{(enemySkillSet.sequenceSkillIds ?? []).join(' → ')}（已對照本敵人 SkillList；僅單一 UseSequencedSkill 決策會按序列逐回合執行）。</div>
                        )}
                        {(enemySkillSet.aiDecisions ?? []).length > 0 && (
                          <div className="scenario-effect-row">
                            <b>原始 AI 决策（用于核对权重、条件与技能选择；未接入的规则仅展示）</b>
                            {(enemySkillSet.aiDecisions ?? []).map((decision, index) => (
                              <div key={`${decision.decisionName}-${index}`} className="scenario-effect-row">
                                <b>{decision.decisionName}</b> <small>權重 {decision.weight ?? '—'}・技能 {decision.skillNames.join(' / ') || (decision.sequenceBased ? '序列技能' : '未直接指定')}・任務 {decision.taskTypes.join(', ') || '—'}</small>
                                {decision.axes.map((axis, axisIndex) => (
                                  <small key={`${axis.type}-${axisIndex}`}>{axis.type || 'Axis'}{axis.skillName ? ` ${axis.skillName}` : ''}{axis.initialCd !== null || axis.cd !== null ? `・初始 CD ${axis.initialCd ?? '—'} / CD ${axis.cd ?? '—'}` : ''}{axis.checkScore !== null ? `・Check ${axis.checkScore}` : ''}{axis.successScore !== null ? `・成功分數 ${axis.successScore}` : ''}</small>
                                ))}
                                {decision.targetSelectors.length > 0 && <small>目標選擇器：{decision.targetSelectors.join('、')}</small>}
                              </div>
                            ))}
                          </div>
                        )}
                        {enemySkillSet.skills.map((skill) => (
                          <div key={skill.id} className="scenario-effect-row">
                            <b>{skill.name || `技能 ${skill.id}`}</b> <small>#{skill.id}・触发键 {skill.triggerKey || '—'}・{skill.tag || skill.attackType || '未分類'}・{skill.damageType || '无伤害属性'}・阶段 {skill.phaseList.length ? skill.phaseList.join('/') : '未限制'}</small>
                            <div>{skill.desc || '暂无技能描述'}</div>
                            <small>ParamList [{skill.paramList.join(', ')}]・削韧 {skill.spHitBase ?? '—'}・AI_CD {skill.aiCd ?? '—'} / AI_ICD {skill.aiIcd ?? '—'}{skill.directMultiplierCandidate !== null ? `・候选倍率 ${skill.directMultiplierCandidate}` : ''}・ModifierList ${skill.modifierList?.length ?? 0} 项・ExtraEffect ${skill.extraEffectIds.join('/') || '—'}</small>
                            <small>{skill.multiplierEvidence}</small>
                          </div>
                        ))}
                        <small>说明：候选倍率不等于已验证的实战倍率；多参数技能保留原始参数，不进行猜测。</small>
                      </details>
                    )}
                  </div>
                );
              })}
              {enemies.length === 0 && <div className="note">尚未加入敵人，請新增或從上方場景載入。</div>}
            </div>

            <details className="fold-box settings-fold">
              <summary>場景增減傷與倍率</summary>
              <div className="row" style={{ marginTop: 8 }}>
                <label>我方增傷 <PctInput value={allyDmgBoost} onChange={setAllyDmgBoost} /></label>
                <label>我方減傷 <PctInput value={allyDmgReduction} onChange={setAllyDmgReduction} /></label>
                <label>敵人血量倍率（全體） <NumInput value={enemyHpMult} step={0.1} min={0.05} onChange={setEnemyHpMult} /></label>
                <label>敵人增傷 <PctInput value={enemyDmgBoost} onChange={setEnemyDmgBoost} /></label>
              </div>
              <div className="note">敵人數值 = 設定表基礎值 × HardLevelGroup 等級成長 × EliteGroup 精英倍率 × 成長倍率 × 血量倍率；多階段 Boss 各階段為獨立血條。終局模式期數（僅名稱）示例：{Object.entries(modeInfo).map(([k, m]) => `${k}:${(m as { name: string }).name}`).join('、')}。</div>
            </details>
          </section>

          <section className="glass-panel launch-panel">
            <div className="launch-buttons">
              <button className="hsr-btn primary big" onClick={handleRun} disabled={busy || team.length === 0}>
                <span>▶</span><div><b>模擬戰鬥</b><small>自動策略・逐步回放與乘區明細</small></div>
              </button>
              <button className="hsr-btn gold big" onClick={handleOptimize} disabled={busy || team.length === 0}>
                <span>✦</span><div><b>{busy ? '尋優計算中…' : '計算最優行動方案'}</b><small>Beam search 最佳操作與回放</small></div>
              </button>
            </div>
            {busy && <button className="hsr-btn small" onClick={handleCancelOptimize}>取消尋優計算</button>}
            {error && <div className="err">錯誤：{error}</div>}
            <details className="fold-box settings-fold">
              <summary>進階模擬參數</summary>
              <div className="row" style={{ marginTop: 8 }}>
                <label>
                  暴擊模式
                  <select value={critMode} onChange={(e) => setCritMode(e.target.value as 'expectation' | 'roll')}>
                    <option value="expectation">期望值（每擊依暴擊率加權）</option>
                    <option value="roll">擲骰（以種子決定暴擊）</option>
                  </select>
                </label>
                <label>種子 <NumInput value={seed} onChange={setSeed} /></label>
                <label title="黃泉沒有一般能量：殘夢開場固定 0（行跡·赤鬼再 +5），不受此比例影響">開場能量比例 <PctInput value={startEnergyRatio} onChange={setStartEnergyRatio} /></label>
                <label>開場戰技點 <NumInput value={startSp} min={0} max={5} width={48} onChange={setStartSp} /></label>
                <label title="開場可用的秘技點（上限 5）；每施放 1 個秘技消耗 1 點">秘技點 <NumInput value={techniquePoints} min={0} max={5} width={48} onChange={(v) => setTechniquePoints(Math.max(0, Math.min(5, v)))} /></label>
              </div>
              {attackTechAllies.length > 0 && (
                <div className="row">
                  <label>攻擊開場先手
                    <select value={effInitiator ?? ''} onChange={(e) => setTechInitiator(Number(e.target.value))}>
                      {attackTechAllies.map((x) => <option key={x.i} value={x.i}>{displayCharName(x.char!.id)}（{x.char!.skills.technique?.name ?? '攻擊秘技'}）</option>)}
                    </select>
                  </label>
                  <span className="note">攻擊開場類秘技只有先手觸發並施放；其餘攻擊型秘技不施放、不扣秘技點。</span>
                </div>
              )}
              {fieldTechAllies.length > 1 && (
                <div className="note">場地類秘技最多存在 1 個（官方文字）：由隊伍順序最後的 {displayCharName(fieldTechAllies[fieldTechAllies.length - 1].char!.id)} 生效，{fieldTechAllies.slice(0, -1).map((x) => displayCharName(x.char!.id)).join('、')} 的場地秘技會被覆蓋且不施放。</div>
              )}
              <div className="row">
                <label>尋優 Beam 寬度 <NumInput value={beamWidth} min={4} max={128} onChange={setBeamWidth} /></label>
                <label>最大步數 <NumInput value={maxDepth} min={4} max={200} onChange={setMaxDepth} /></label>
              </div>
            </details>
            <details className="fold-box settings-fold">
              <summary>配速參考（面板速度／行動條）</summary>
              <div className="note">僅計配置面板速度（含遺器／光錐與開場常駐加成）；戰鬥中的速度 buff、拉條、推條在模擬與回放中逐事件計算。</div>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>單位</th><th>速度</th><th>單次行動 AV</th><th>0T 內行動次數</th><th>前 4 次自然行動時刻（AV）</th></tr></thead>
                  <tbody>
                    {speedRows.map((r, i) => (
                      <tr key={i}>
                        <td>{r.name}</td>
                        <td>{r.spd.toFixed(2)}</td>
                        <td>{Number.isFinite(r.av) ? r.av.toFixed(2) : '∞'}</td>
                        <td>{r.times.filter((t) => t <= 150).length}</td>
                        <td>{r.times.slice(0, 4).map((t) => t.toFixed(1)).join('、') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <h4 style={{ marginTop: 8 }}>速度斷點：在該期限內行動 k 次所需最低速度（SPD ≥ 10000×k ÷ AV）</h4>
              <div style={{ overflowX: 'auto' }}>
                <table>
                  <thead><tr><th>期限</th><th>AV</th><th>1 次</th><th>2 次</th><th>3 次</th><th>4 次</th></tr></thead>
                  <tbody>
                    {breakpointRows.map((r) => (
                      <tr key={r.t}><td>{r.t}T</td><td>{r.av}</td>{r.need.map((v, k) => <td key={k}>{v}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <details className="note" style={{ marginTop: 6 }}>
                <summary>已建模的拉條／推條／速度效果（{SPEED_EFFECTS.length} 項）</summary>
                <div style={{ overflowX: 'auto' }}>
                  <table>
                    <thead><tr><th>來源</th><th>類型</th><th>觸發</th><th>數值</th><th>目標</th></tr></thead>
                    <tbody>
                      {SPEED_EFFECTS.map((ef, i) => (
                        <tr key={i}><td>{ef.owner}</td><td>{ef.kind === 'advance' ? '拉條（提前）' : ef.kind === 'delay' ? '推條（延後）' : '速度'}</td><td>{ef.trigger}</td><td>{ef.value}</td><td>{ef.target}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </details>
          </section>
        </main>
      </div>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
