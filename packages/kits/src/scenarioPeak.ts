import { ENDGAME, getEndgameBuff, type EndgamePeakBoss, type EndgamePeakGroup, type EndgamePeakLevel } from '../../data/src/index.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';
import { isAttack, type BattleState, type Ctx, type DamageKind, type Element, type HitMods, type HitSpec, type Module, type StatKey, type Stats, type StatusSpec } from '../../engine/src/index.ts';
import { hasAnyShield, hasEnergyGauge, modState } from './helpers.ts';
import { fillParams, plainDesc, type ScenarioContext } from './scenarioEndgame.ts';

/**
 * Anomaly Arbitration (異相仲裁): the stage mechanics of a level (the "special mechanic" bar,
 * MazeBuff rows listed in the level's TagList, or in the king level's HardTagList at 絕境) and the
 * level structure of a season (three knight levels, then the king level).
 *
 * Every modelled mechanic is keyed by its MazeBuff id and checked against the wording it was
 * written for; its numbers come from the row's ParamList. Rows that are not in the table are
 * reported as unmodelled, never approximated. A row may be partly modelled: `partial` then names
 * the clause that is not.
 *
 * The same table serves the season's plugin effects (`ChallengePeakBattle_BaseAbility_Plugins_*`,
 * listed in the catalog as the season's effects): `peakPluginMechanics` recognises them by their
 * text and they run on a second instance of the module.
 */

export const PEAK_MODULE_ID = 'scenario:peak';
/** Stage key of the king level at its 絕境 difficulty in the hsr-trend catalog. */
export const PEAK_HARD_KEY = 'boss_hard';

export type PeakMechanicKind =
  /** 韧甲: enemies start with N layers, each lowering their damage taken; a layer drops whenever toughness reaches 0. */
  | 'armor'
  /** 鳞甲 (0021): 20 layers of damage reduction, one removed per attack received, reset on phase change. */
  | 'guardLayers'
  /** 吸能: the attacker loses Energy per enemy hit and regains a fixed amount on a kill. */
  | 'drain'
  /** 反相: the attacker loses max HP share per enemy hit (never lethal). */
  | 'backlash'
  /** 挑衅: an enemy acts at once after receiving N attacks; the count restarts at its turn. */
  | 'provoke'
  /** 滋扰: after an enemy attack, each target is delayed by one of two fractions at random. */
  | 'harass'
  /** 龟裂: allies hit by enemy attacks stack HP loss on their next hit; a shield / heal from another ally clears it. */
  | 'crack'
  /** 沉毅 (0017): allies deal less and take less damage. */
  | 'allySteady'
  /** 血嗜 (0018): allies lose a flat amount of HP at turn start (can be lethal). */
  | 'allyTurnHpLoss'
  /** 残秽 (0030): allies lose a share of max HP when the battle starts. */
  | 'startHpLoss'
  /** 忘却 (0027): memosprite CRIT DMG down. */
  | 'memoCritDown'
  /** 破军 (0029): ally healing down. */
  | 'healDown'
  /** 均衡 (0016): the fastest allies are slowed and the slowest sped up when the battle starts. */
  | 'speedShift'
  /** 桎梏 (0014): allies start with N damage-down layers, one removed per ultimate cast. */
  | 'ultStacks'
  /** 激怒 (0020): every ultimate speeds all enemies up, cleared at the enemy turn. */
  | 'speedStacks'
  /** 合势 (0025): enemy damage reduction that shrinks by each ally beyond four on the field. */
  | 'drByCount'
  /** 淬火 (0002): the more HP an enemy is missing, the less CRIT DMG it takes. */
  | 'quench'
  /** 守护 (0004): non-elite enemies cannot lose HP or Toughness while an elite lives; they fall with the last elite. */
  | 'ward'
  /** 百煉 (0012, 0035 / 0036): enemies stack damage reduction when attacked, cleared at their turn or on break. */
  | 'stackGuard'
  /** 破勢 (0019, 0063 / 0064): enemies stack damage reduction when attacked; a follow-up attack (or the end of an Aha Instant) strips N layers. */
  | 'breakGuard'
  /** 失能 (0013, 0038 / 0040): the party opens with less Energy and regains less off-turn. */
  | 'openingDrain'
  /** 0015 (0047): allies open with layers of CRIT DMG down, one removed per Skill Point spent. */
  | 'critDull'
  /** 0022 (0076): an ally that attacks N times is Imprisoned and loses Energy; the count restarts at the turn. */
  | 'shackle'
  /** 0023 (0078, 0079): an enemy hits +N% harder when its target holds a shield. */
  | 'shieldPunish'
  /** 0024 (0080): an enemy gains a shield of N% max HP whenever it is attacked. */
  | 'hitShield'
  /** 0026 (0088): enemy Toughness cannot be reduced; they take less Break DMG. */
  | 'toughLock'
  /** (0049, 0068): an enemy takes more damage for N turns after a follow-up attack. */
  | 'fuaVuln'
  /** (0032): ally Break Effect up; every break raises the target's Break DMG taken. */
  | 'breakVuln'
  /** (0054): enemy Break DMG taken up; every break advances the party. */
  | 'breakAdvance'
  /** (0062): ally DMG up; each kill raises the killer's DMG further. */
  | 'killStacks'
  /** (0087): ally DMG up by the number of memosprites on the field. */
  | 'memoCountDmg'
  /** (0008): a shield / heal from another ally grants damage reduction and RES PEN for N turns. */
  | 'allyGift'
  /** (0074): the first ally turn restores the party's Energy once; Skill / Ultimate DMG up. */
  | 'firstEnergy'
  /** (0095): +N Punchlines the first time each character casts an ultimate. */
  | 'ultPunchline'
  /** (0034): ally DMG up; attacks implant the attacker's element, removed when the target recovers. */
  | 'implant'
  /** A row of plain stat bonuses (crit DMG, RES PEN, DMG…), some limited to attack kinds or the first character. */
  | 'allyStat'
  /** Elation-flavoured gifts: Elation stat, elation RES PEN / DEF PEN, Punchlines or Energy around Aha Instant. */
  | 'elationGift';

/** A plain stat bonus of an `allyStat` / `elationGift` / `killStacks` row. */
export interface PeakStatMod {
  who: 'allies' | 'first';
  stat: StatKey;
  value: number;
  /** When set, the bonus applies to these damage kinds only (through the hit modifiers). */
  hitKinds?: readonly DamageKind[];
}

export interface PeakMechanic {
  id: number;
  kind: PeakMechanicKind;
  name: string;
  params: number[];
  /** 韧甲+ / ++ and 鳞甲 restore their layers when a boss changes phase. */
  resetOnPhase: boolean;
  /** Stat bonuses of the row (see `PeakStatMod`). */
  mods: PeakStatMod[];
  /** Extra numbers of a row, named by its kind (see `parse` in the table). */
  data: Readonly<Record<string, number>>;
  /** The clause of the row that has no model; the mechanic is then partly modelled. */
  partial?: string;
  /** The crawled text without colour markup, parameters filled in (shown next to the rule in the UI). */
  desc: string;
}

interface PeakEntry {
  kind: PeakMechanicKind;
  /** Verified fragment of the crawled row (plain text, `#N[i]` citations kept). */
  fragment: string;
  /** Fills `mods` / `data` from the row's parameters, for the kinds whose layout is per row. */
  parse?: (p: number[]) => Pick<PeakMechanic, 'mods' | 'data'>;
}

const STACK_GUARD_FRAGMENT = '最多叠加#2[i]层，该效果在敌方目标回合开始或进入弱点击破状态时清空层数';
const DRAIN_FRAGMENT = '进入战斗时，固定降低我方目标#1[i]%的能量，并使我方目标在自身回合外的能量恢复效率降低';
const FUA_VULN_FRAGMENT = '敌方目标受到来自我方的追加攻击后，受到的伤害提高#1[i]%，持续#2[i]回合';
const FIRST_PIERCE_FRAGMENT = '我方编队中第一位角色造成的战技和终结技伤害的全属性抗性穿透提高#1[i]%';

/** The clauses that a partly modelled row leaves out. */
const PARTIAL: Record<number, string> = {
  3033033: '施放【遙遠地平的長音】時的攻擊力提高',
  3033045: '處於主戰場的我方目標速度提高',
  3033050: '「合金保姆」的速度提高',
  3033055: '【極樂顛倒•邪願蓮華主】及其召喚物的抗性降低',
  3033020: '【治愈的虹彩】的生命上限加成',
  3033021: '【治愈的虹彩】的攻击力提高',
  3033022: '【治愈的虹彩】的速度提高',
  3033096: '普攻傷害轉化【饕噬】的效率',
  3033073: '施放歡愉技時抗性穿透翻倍',
  3033095: '【机铠剑界•破空斩】的能量恢復',
  3033043: '關卡的特殊歡愉技（阿哈時刻的 15 次虛數屬性歡愉傷害）',
  3033076: '參數第 3、4 個值（0.1／0.2）的含義未知，未使用',
};

const all = (stat: StatKey, value: number, hitKinds?: readonly DamageKind[]): PeakStatMod => ({ who: 'allies', stat, value, hitKinds });
const first = (stat: StatKey, value: number, hitKinds?: readonly DamageKind[]): PeakStatMod => ({ who: 'first', stat, value, hitKinds });
const data = (values: Record<string, number>): Pick<PeakMechanic, 'mods' | 'data'> => ({ mods: [], data: values });
const ATTACKS: readonly DamageKind[] = ['basic', 'skill', 'ult'];

const MECHANICS: Record<number, PeakEntry> = {
  3033001: { kind: 'armor', fragment: '层【韧甲】，每层使敌方目标受到的伤害降低' },
  3033028: { kind: 'armor', fragment: '层【韧甲+】，每层使敌方目标受到的伤害降低' },
  3033029: { kind: 'armor', fragment: '层【韧甲++】，每层使敌方目标受到的伤害降低' },
  3033071: { kind: 'guardLayers', fragment: '每层使敌方目标受到的伤害降低#2[i]%，敌方目标每次受到攻击后降低1层' },
  3033072: { kind: 'guardLayers', fragment: '每层使敌方目标受到的伤害降低#2[i]%，敌方目标每次受到攻击后降低1层' },
  3033005: { kind: 'drain', fragment: '每次受到攻击后都会使攻击者能量降低' },
  3033012: { kind: 'drain', fragment: '每次受到攻击后都会使攻击者能量降低' },
  3033013: { kind: 'drain', fragment: '每次受到攻击后都会使攻击者能量降低' },
  3033003: { kind: 'backlash', fragment: '攻击者都会损失自身最大生命值' },
  3033010: { kind: 'backlash', fragment: '攻击者都会损失自身最大生命值' },
  3033023: { kind: 'provoke', fragment: '次攻击后立即行动，该计数在敌方目标回合开始时清空' },
  3033024: { kind: 'provoke', fragment: '次攻击后立即行动，该计数在敌方目标回合开始时清空' },
  3033025: { kind: 'harass', fragment: '的行动延后' },
  3033026: { kind: 'harass', fragment: '的行动延后' },
  3033017: { kind: 'crack', fragment: '效果，每层使持有者在受到攻击后额外损失最大生命值' },
  3033018: { kind: 'crack', fragment: '效果，每层使持有者在受到攻击后额外损失最大生命值' },
  3033019: { kind: 'crack', fragment: '效果，每层使持有者在受到攻击后额外损失最大生命值' },
  3033056: { kind: 'allySteady', fragment: '我方全体目标造成的伤害降低' },
  3033057: { kind: 'allySteady', fragment: '我方全体目标造成的伤害降低' },
  3033058: { kind: 'allyTurnHpLoss', fragment: '我方目标回合开始时损失' },
  3033059: { kind: 'allyTurnHpLoss', fragment: '我方目标回合开始时损失' },
  3033093: { kind: 'startHpLoss', fragment: '战斗开始时，我方全体角色损失自身最大生命值' },
  3033094: { kind: 'startHpLoss', fragment: '战斗开始时，我方全体角色损失自身最大生命值' },
  3033090: { kind: 'memoCritDown', fragment: '我方忆灵的暴击伤害降低' },
  3033092: { kind: 'healDown', fragment: '我方全体目标治疗量降低' },
  3033051: { kind: 'speedShift', fragment: '速度最高的' },
  3033052: { kind: 'speedShift', fragment: '速度最高的' },
  3033041: { kind: 'ultStacks', fragment: '每次施放终结技后移除1层该效果' },
  3033042: { kind: 'ultStacks', fragment: '每次施放终结技后移除1层该效果' },
  3033046: { kind: 'ultStacks', fragment: '每次施放终结技后移除1层该效果' },
  3033069: { kind: 'speedStacks', fragment: '每层使敌方目标的速度提高' },
  3033070: { kind: 'speedStacks', fragment: '每层使敌方目标的速度提高' },
  3033085: { kind: 'drByCount', fragment: '每多1个目标，使该效果的数值降低' },
  3033063: { kind: 'breakGuard', fragment: '该效果在敌方目标受到追加攻击后或阿哈时刻结束时改为降低#4[i]层' },
  3033064: { kind: 'breakGuard', fragment: '该效果在敌方目标受到追加攻击后或阿哈时刻结束时改为降低#4[i]层' },
  3033002: { kind: 'quench', fragment: '敌方目标生命值每降低1%，我方对其造成的暴击伤害降低' },
  3033004: { kind: 'ward', fragment: '所有非精英敌方目标不会被削减生命值和韧性' },
  3033035: { kind: 'stackGuard', fragment: STACK_GUARD_FRAGMENT },
  3033036: { kind: 'stackGuard', fragment: STACK_GUARD_FRAGMENT },
  3033038: { kind: 'openingDrain', fragment: DRAIN_FRAGMENT },
  3033040: { kind: 'openingDrain', fragment: DRAIN_FRAGMENT },
  3033047: { kind: 'critDull', fragment: '每层使自身暴击伤害降低#2[i]%，该效果不可解除；我方任意目标每消耗1个战技点' },
  3033076: { kind: 'shackle', fragment: '达到#1[i]层后使该目标陷入持续1回合的【禁锢】状态，并固定降低#2[i]%能量' },
  3033078: { kind: 'shieldPunish', fragment: '如果受到攻击的我方目标持有护盾，则使敌方目标造成的伤害提高' },
  3033079: { kind: 'shieldPunish', fragment: '如果受到攻击的我方目标持有护盾，则使敌方目标造成的伤害提高' },
  3033080: { kind: 'hitShield', fragment: '敌方目标受到攻击时，获得相当于自身#1[f1]%生命上限的护盾' },
  3033088: { kind: 'toughLock', fragment: '敌方目标韧性无法被削减，且受到的击破伤害降低' },
  3033049: { kind: 'fuaVuln', fragment: FUA_VULN_FRAGMENT },
  3033068: { kind: 'fuaVuln', fragment: FUA_VULN_FRAGMENT },
  3033032: { kind: 'breakVuln', fragment: '我方全体目标击破特攻提高#1[i]%；每次将敌方目标韧性削减为0时，使该目标受到的击破伤害提高#2[i]%' },
  3033054: { kind: 'breakAdvance', fragment: '敌方目标受到的击破伤害提高#1[i]%，敌方目标每次陷入弱点击破状态时，使我方全体行动提前#2[i]%' },
  3033062: { kind: 'killStacks', fragment: '我方全体目标造成的伤害提高#1[i]%；我方目标每次消灭敌方目标后，使自身造成的伤害额外提高#2[i]%', parse: (p) => ({ mods: [all('DMG_P', p[0])], data: { perKill: p[1] } }) },
  3033087: { kind: 'memoCountDmg', fragment: '我方忆灵数量等于1/2/3/4时，我方全体目标造成的伤害提高' },
  3033008: { kind: 'allyGift', fragment: '获得除自身外的友方目标施加的护盾效果或治疗后，自身受到的伤害降低#1[i]%' },
  3033074: { kind: 'firstEnergy', fragment: '我方任意目标回合开始时，我方全体目标固定恢复#1[i]%能量，该效果全场只触发1次。我方全体目标造成的战技和终结技伤害提高#2[i]%' },
  3033095: { kind: 'ultPunchline', fragment: '我方角色施放终结技时获得#1[i]个笑点，该效果每位角色只触发1次', parse: (p) => data({ punchlines: p[0] }) },
  3033034: { kind: 'implant', fragment: '我方目标施放攻击后，对被攻击的敌方目标添加自身属性对应的弱点，该效果在敌方目标从弱点击破状态恢复时移除', parse: (p) => ({ mods: [all('DMG_P', p[0])], data: {} }) },
  3033020: { kind: 'allyStat', fragment: '我方全体目标暴击伤害提高#1[i]%', parse: (p) => ({ mods: [all('CD', p[0])], data: {} }) },
  3033021: { kind: 'allyStat', fragment: '我方全体目标造成的普攻、战技、终结技伤害提高#1[i]%', parse: (p) => ({ mods: [all('DMG_P', p[0], ATTACKS)], data: {} }) },
  3033022: { kind: 'allyStat', fragment: '我方全体目标造成的持续伤害的全属性抗性穿透提高#1[i]%', parse: (p) => ({ mods: [all('RES_PEN', p[0], ['dot'])], data: {} }) },
  3033096: { kind: 'allyStat', fragment: '我方角色造成的普攻伤害的全属性抗性穿透提高#1[i]%', parse: (p) => ({ mods: [all('RES_PEN', p[0], ['basic'])], data: {} }) },
  3033066: { kind: 'allyStat', fragment: FIRST_PIERCE_FRAGMENT, parse: (p) => ({ mods: [first('RES_PEN', p[0], ['skill', 'ult'])], data: {} }) },
  3033083: { kind: 'allyStat', fragment: FIRST_PIERCE_FRAGMENT, parse: (p) => ({ mods: [first('RES_PEN', p[0], ['skill', 'ult'])], data: {} }) },
  3033067: { kind: 'allyStat', fragment: '我方全体目标的全属性抗性穿透提高#1[i]%，造成的欢愉伤害的全属性抗性穿透额外提高#2[i]%', parse: (p) => ({ mods: [all('RES_PEN', p[0]), all('RES_PEN', p[1], ['elation'])], data: {} }) },
  3033073: { kind: 'allyStat', fragment: '我方全体目标欢愉度提高#1[i]%，造成的欢愉伤害的全属性抗性穿透提高#2[i]%', parse: (p) => ({ mods: [all('ELATION', p[0]), all('RES_PEN', p[1], ['elation'])], data: {} }) },
  3033033: { kind: 'allyStat', fragment: '我方全体目标攻击力提高#1[i]%', parse: (p) => ({ mods: [all('ATK_P', p[0])], data: {} }) },
  3033045: { kind: 'allyStat', fragment: '我方全体目标造成的伤害提高#1[i]%', parse: (p) => ({ mods: [all('DMG_P', p[0])], data: {} }) },
  3033050: { kind: 'allyStat', fragment: '我方全体目标造成的伤害提高#1[i]%', parse: (p) => ({ mods: [all('DMG_P', p[0])], data: {} }) },
  3033055: { kind: 'allyStat', fragment: '我方全体目标造成的伤害提高#1[i]%', parse: (p) => ({ mods: [all('DMG_P', p[0])], data: {} }) },
  3033048: { kind: 'elationGift', fragment: '我方全体目标的欢愉度提高#1[i]%，阿哈时刻结束时，我方角色固定恢复#2[i]%能量', parse: (p) => ({ mods: [all('ELATION', p[0])], data: { ahaEndEnergy: p[1] } }) },
  3033060: { kind: 'elationGift', fragment: '我方全体目标欢愉度提高#1[i]%，阿哈时刻开始时，我方额外获得#2[i]个笑点', parse: (p) => ({ mods: [all('ELATION', p[0])], data: { ahaStart: p[1] } }) },
  3033053: { kind: 'elationGift', fragment: '我方目标造成的欢愉伤害无视目标#1[i]%防御力，我方角色回合开始时获得#2[i]个笑点', parse: (p) => ({ mods: [all('DEF_PEN', p[0], ['elation'])], data: { turnPunchlines: p[1] } }) },
  3033043: { kind: 'elationGift', fragment: '阿哈时刻结束时，我方全体目标获得#3[i]%全属性抗性穿透，持续#4[i]回合', parse: (p) => ({ mods: [], data: { ahaEndPierce: p[2], ahaEndTurns: p[3] } }) },
};

const KIND_LABEL: Record<PeakMechanicKind, string> = {
  armor: '韌甲', guardLayers: '鱗甲', drain: '吸能', backlash: '反相', provoke: '挑釁', harass: '滋擾', crack: '龜裂', allySteady: '沉毅', allyTurnHpLoss: '血嗜',
  startHpLoss: '殘穢', memoCritDown: '忘卻', healDown: '破軍', speedShift: '均衡', ultStacks: '桎梏', speedStacks: '激怒', drByCount: '合勢',
  quench: '淬火', ward: '守護', stackGuard: '百煉', breakGuard: '破勢', openingDrain: '失能', critDull: '礪劍', shackle: '閉鎖', shieldPunish: '洞穿', hitShield: '不屈', toughLock: '剛毅',
  fuaVuln: '落井下石', breakVuln: '不破不立', breakAdvance: '摧枯拉朽', killStacks: '破堅摧剛', memoCountDmg: '蜂群憶質', allyGift: '錘砧戰術', firstEnergy: '終結之吻',
  ultPunchline: '無上喜悅', implant: '乘間擊瑕', allyStat: '屬性加成', elationGift: '歡愉加成',
};

export interface PeakSelection {
  group: EndgamePeakGroup;
  level: EndgamePeakLevel;
  boss: EndgamePeakBoss | undefined;
  /** The king level at 絕境 difficulty. */
  hard: boolean;
}

/** The season group and level a scenario selection refers to (season id = group id; stage key = level id, or `boss_hard`). */
export function peakSelection(ctx?: ScenarioContext): PeakSelection | undefined {
  const groupId = Number(ctx?.seasonId);
  const group = ENDGAME.peak.groups.find((entry) => entry.id === groupId);
  if (!group) return undefined;
  const key = String(ctx?.stageId ?? group.bossLevelId);
  const hard = ctx?.peak?.hard === true || key === PEAK_HARD_KEY;
  const boss = ENDGAME.peak.bosses.find((entry) => entry.id === group.bossLevelId);
  const level = hard
    ? ENDGAME.peak.levels.find((entry) => entry.id === group.bossLevelId)
    : (ENDGAME.peak.levels.find((entry) => String(entry.id) === key) ?? ENDGAME.peak.levels.find((entry) => entry.id === group.bossLevelId));
  return level ? { group, level, boss, hard } : undefined;
}

/** Cycle limit of a level: 2 for the king at 絕境, 6 otherwise (ChallengePeakConst). */
export function peakCycleLimit(selection: PeakSelection): number {
  const consts = ENDGAME.peak.consts;
  if (selection.hard) return consts.hardBossTurnLimit;
  return selection.level.id === selection.group.bossLevelId ? consts.bossTurnLimit : consts.mobTurnLimit;
}

/** Level ids a season is played in: the three knight levels, then the king level. */
export function peakChain(selection: PeakSelection): number[] {
  return [...selection.group.preLevelIds, selection.group.bossLevelId];
}

/**
 * Star rating of a cleared level by the cycles it took, from the level's ProgressValueList
 * (e.g. `[3, 5]`: three stars within 3 cycles, two within 5). A candidate reading of the list,
 * documented in the release notes; 0 when the level was not cleared.
 */
export function peakStars(progress: readonly number[], cleared: boolean, cyclesUsed: number | undefined): number {
  if (!cleared || cyclesUsed === undefined) return 0;
  return 1 + progress.filter((value) => value > 0 && cyclesUsed <= value).length;
}

export interface PeakResolvedMechanics {
  mechanics: PeakMechanic[];
  /** Mechanics of the level that have no model. */
  unmodelled: { id: number; name: string; desc: string }[];
}

/** The level's stage mechanics that are modelled, each verified against its crawled row. */
export function resolvePeakMechanics(selection: PeakSelection): PeakResolvedMechanics {
  const tagIds = ((selection.hard ? selection.boss?.hardTags : selection.level.tags) ?? []) as (number | string)[];
  const out: PeakResolvedMechanics = { mechanics: [], unmodelled: [] };
  const seen = new Set<number>();
  for (const raw of tagIds) {
    const id = Number(raw);
    if (!(id > 0) || seen.has(id)) continue;
    seen.add(id);
    const buff = getEndgameBuff(id);
    const known = MECHANICS[id];
    // Parameters are cited as "#1[i]" inside colour markup; compare and display the plain text.
    const desc = plainDesc(buff?.desc ?? '');
    const valid = buff !== undefined && buff.params.every((value) => typeof value === 'number' && Number.isFinite(value));
    if (!buff || !known || !valid || !desc.includes(known.fragment)) {
      out.unmodelled.push({ id, name: buff?.name ?? String(id), desc });
      continue;
    }
    const extra = known.parse ? known.parse(buff.params) : { mods: [], data: {} };
    out.mechanics.push({
      id,
      kind: known.kind,
      name: buff.name || KIND_LABEL[known.kind],
      params: buff.params,
      resetOnPhase: desc.includes('每个阶段重置') || desc.includes('阶段转换时重置'),
      mods: extra.mods,
      data: extra.data,
      partial: PARTIAL[id],
      desc: fillParams(desc, buff.params),
    });
  }
  return out;
}

/** Module id of the instance that carries a season's plugin effects. */
export const PEAK_PLUGIN_MODULE_ID = 'scenario:peakPlugins';

/** MazeBuff ids of the season plugins (the rows whose binding key contains `_Plugins_`). */
const PLUGIN_IDS: readonly number[] = Object.keys(MECHANICS).map(Number).filter((id) => getEndgameBuff(id)?.bindingKey?.includes('_Plugins_'));

/** The plugin row an effect text describes, with its parameters — undefined for any other text. */
export function peakPluginOf(effect: ScenarioEffectEntry): PeakMechanic | undefined {
  const text = plainDesc(effect.desc).trim();
  for (const id of PLUGIN_IDS) {
    const buff = getEndgameBuff(id);
    const known = MECHANICS[id];
    if (!buff || !known || !buff.params.every((value) => typeof value === 'number' && Number.isFinite(value))) continue;
    const filled = fillParams(plainDesc(buff.desc), buff.params).trim();
    if (text !== filled) continue;
    const extra = known.parse ? known.parse(buff.params) : { mods: [], data: {} };
    return { id, kind: known.kind, name: buff.name || KIND_LABEL[known.kind], params: buff.params, resetOnPhase: false, mods: extra.mods, data: extra.data, partial: PARTIAL[id], desc: filled };
  }
  return undefined;
}

/** The season's plugin effects that have a model. */
export function peakPluginMechanics(effects: readonly ScenarioEffectEntry[]): PeakMechanic[] {
  return effects.map(peakPluginOf).filter((mechanic): mechanic is PeakMechanic => mechanic !== undefined);
}

/** How much of a plugin effect is modelled; undefined when the text is not one of them. */
export function peakPluginSupport(effect: ScenarioEffectEntry): ScenarioEffectSupportInfo | undefined {
  const mechanic = peakPluginOf(effect);
  if (!mechanic) return undefined;
  const value = (stat: StatKey, amount: number): string => `${PLUGIN_STAT_LABEL[stat] ?? stat} ${amount < 0 ? '−' : '+'}${pctText(Math.abs(amount))}`;
  const kindText = KIND_TEXT[mechanic.kind];
  const done: string[] = kindText ? [kindText(mechanic.params)] : [];
  done.push(...mechanic.mods.map((mod) => `${mod.who === 'first' ? '編隊第一位角色' : '我方全體'}${mod.hitKinds ? PLUGIN_KIND_LABEL[mod.hitKinds.join('+')] ?? '' : ''}${value(mod.stat, mod.value)}`));
  const data = mechanic.data;
  if (data.perKill !== undefined) done.push(`每消滅 1 個敵方目標，自身造成的傷害額外 +${pctText(data.perKill)}（可疊加）`);
  if (data.punchlines !== undefined) done.push(`每位角色首次施放終結技時獲得 ${data.punchlines} 個笑點`);
  if (data.ahaEndEnergy !== undefined) done.push(`阿哈時刻結束時我方角色固定恢復 ${pctText(data.ahaEndEnergy)} 能量`);
  if (data.ahaStart !== undefined) done.push(`阿哈時刻開始時額外獲得 ${data.ahaStart} 個笑點`);
  if (data.turnPunchlines !== undefined) done.push(`我方角色回合開始時獲得 ${data.turnPunchlines} 個笑點`);
  if (data.ahaEndPierce !== undefined) done.push(`阿哈時刻結束時我方全體獲得 ${pctText(data.ahaEndPierce)} 全屬性抗性穿透，持續 ${data.ahaEndTurns} 回合`);
  const full = mechanic.partial === undefined;
  return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done.join('；')}。${mechanic.partial ? `尚未建模：${mechanic.partial}。` : ''}` };
}

/** The rows whose numbers are read by position rather than through `parse`. */
const KIND_TEXT: Partial<Record<PeakMechanicKind, (p: readonly number[]) => string>> = {
  fuaVuln: (p) => `敵方目標受到我方的追加攻擊後，受到的傷害提高 ${pctText(p[0])}，持續 ${p[1]} 回合，最多 ${p[2]} 層`,
  breakVuln: (p) => `我方全體擊破特攻 +${pctText(p[0])}；每次將敵方韌性削減為 0，該目標受到的擊破傷害提高 ${pctText(p[1])}（最多 ${p[2]} 層）`,
  breakAdvance: (p) => `敵方受到的擊破傷害提高 ${pctText(p[0])}；每次敵方被擊破，我方全體行動提前 ${pctText(p[1])}`,
  memoCountDmg: (p) => `我方憶靈數量為 1／2／3／4 時，我方全體造成的傷害分別提高 ${p.slice(0, 4).map(pctText).join('／')}`,
  allyGift: (p) => `獲得其他友方目標施加的護盾或治療後，自身受到的傷害降低 ${pctText(p[0])}、全屬性抗性穿透提高 ${pctText(p[1])}，持續 ${p[2]} 回合`,
  firstEnergy: (p) => `首個我方回合開始時，我方全體固定恢復 ${pctText(p[0])} 能量（全場 1 次）；我方戰技與終結技傷害提高 ${pctText(p[1])}`,
  implant: (p) => `我方全體造成的傷害提高 ${pctText(p[0])}；我方攻擊後為未有該弱點的受擊目標添加攻擊者屬性的弱點，目標從弱點擊破狀態恢復時移除`,
};

const pctText = (amount: number): string => `${Number.isInteger(amount * 100) ? amount * 100 : Number((amount * 100).toFixed(2))}%`;
const PLUGIN_STAT_LABEL: Partial<Record<StatKey, string>> = { CD: '暴擊傷害', ATK_P: '攻擊力', DMG_P: '造成的傷害', RES_PEN: '全屬性抗性穿透', DEF_PEN: '防禦力無視', ELATION: '歡愉度', MERRYMAKE: '增笑' };
const PLUGIN_KIND_LABEL: Record<string, string> = { basic: '的普攻傷害', 'basic+skill+ult': '的普攻、戰技、終結技傷害', 'skill+ult': '的戰技、終結技傷害', dot: '的持續傷害', elation: '的歡愉傷害' };

const ARMOR_STATUS = 'scenario:peakArmor';
const CRACK_STATUS = 'scenario:peakCrack';
const DAMP_STATUS = 'scenario:peakDamp';
const HASTE_STATUS = 'scenario:peakHaste';
const SHIFT_STATUS = 'scenario:peakShift';
const GUARD_STATUS = 'scenario:peakGuard';
const BREAK_GUARD_STATUS = 'scenario:peakBreakGuard';
const DRAIN_STATUS = 'scenario:peakDrain';
const DULL_STATUS = 'scenario:peakDull';
const SHACKLE_STATUS = 'scenario:peakShackle';
const SHELL_STATUS = 'scenario:peakShell';
const FUA_VULN_STATUS = 'scenario:peakFuaVuln';
const BREAK_VULN_STATUS = 'scenario:peakBreakVuln';
const KILL_STACK_STATUS = 'scenario:peakKillStacks';
const GIFT_STATUS = 'scenario:peakGift';


interface PeakUnitState {
  armor?: number;
  guard?: number;
  provoke?: number;
  crack?: number;
  /** 乘間擊瑕: the element this mechanic implanted on the enemy. */
  implanted?: Element;
  /** Set on break; read at the enemy's next turn start, when it has recovered. */
  wasBroken?: boolean;
  /** Unit 0 only: bookkeeping of the once-per-battle effects. */
  firstEnergyUsed?: boolean;
  ultPunchlineUnits?: number[];
}

/** Per-battle, per-module instance unit states, so clones stay independent. */
const stateCache = new WeakMap<BattleState, Map<string, PeakUnitState[]>>();

/** Per-unit mechanic state (韌甲 layers, 挑釁 counts…), looked up per battle so clones stay independent. */
function stateOf(ctx: Ctx, unit: number, id: string): PeakUnitState {
  let byModule = stateCache.get(ctx.st);
  if (!byModule) stateCache.set(ctx.st, (byModule = new Map()));
  let list = byModule.get(id);
  if (!list) byModule.set(id, (list = []));
  return (list[unit] ??= modState<PeakUnitState>(ctx, unit, id));
}

/** Layers an enemy still holds for a mechanic before anything changed them: the row's initial count. */
function layerCount(current: number | undefined, mechanic: PeakMechanic): number {
  return current ?? mechanic.params[0];
}

/** The ally that holds the Energy an attack of `unit` draws on (a summon's master). */
function energyHolderOf(ctx: Ctx, unit: number): number {
  if (hasEnergyGauge(ctx.def(unit))) return unit;
  const master = ctx.masterOf(unit);
  return master !== undefined && master >= 0 && hasEnergyGauge(ctx.def(master)) ? master : -1;
}

/** The first character of the lineup ("編隊中的第一位角色"). */
function firstCharacter(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side === 'ally' && !def.summon && !def.memosprite && !def.countdown) return i;
  }
  return -1;
}

function isAllyCharacter(ctx: Ctx, unit: number): boolean {
  const def = ctx.def(unit);
  return def.side === 'ally' && !def.summon && !def.memosprite && !def.countdown;
}

function onFieldAllies(ctx: Ctx): number {
  let count = 0;
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side === 'ally' && !def.countdown && ctx.alive(i)) count += 1;
  }
  return count;
}

function isElite(ctx: Ctx, unit: number): boolean {
  const rank = ctx.def(unit).enemy?.rank;
  return rank === 'elite' || rank === 'boss';
}

/** Re-stack a display status to exactly `stacks`. */
function setStacks(ctx: Ctx, unit: number, spec: StatusSpec, stacks: number): void {
  ctx.removeStatus(unit, spec.id);
  for (let k = 0; k < stacks; k++) ctx.apply(unit, spec, -1);
}

/** Hit-modifier zone a stat bonus goes through when it is limited to attack kinds. */
const ZONE_OF: Partial<Record<StatKey, 'dmgBoost' | 'resPen' | 'defIgnore' | 'critDmg' | 'critRate'>> = {
  DMG_P: 'dmgBoost', RES_PEN: 'resPen', DEF_PEN: 'defIgnore', CD: 'critDmg', CR: 'critRate',
};

const modAppliesTo = (ctx: Ctx, unit: number, mod: PeakStatMod): boolean => (mod.who === 'first' ? unit === firstCharacter(ctx) : ctx.def(unit).side === 'ally' && !ctx.def(unit).countdown);

export function buildPeakModule(mechanics: readonly PeakMechanic[], id: string = PEAK_MODULE_ID): Module | undefined {
  if (mechanics.length === 0) return undefined;
  const of = (kind: PeakMechanicKind): PeakMechanic[] => mechanics.filter((mechanic) => mechanic.kind === kind);
  const one = (kind: PeakMechanicKind): PeakMechanic | undefined => of(kind)[0];
  const armor = of('armor');
  const guard = of('guardLayers');
  const drain = of('drain');
  const backlash = of('backlash');
  const provoke = of('provoke');
  const harass = of('harass');
  const crack = of('crack');
  const allySteady = of('allySteady');
  const allyTurnHpLoss = of('allyTurnHpLoss');
  const startHpLoss = of('startHpLoss');
  const memoCritDown = of('memoCritDown');
  const healDown = of('healDown');
  const speedShift = of('speedShift');
  const ultStacks = of('ultStacks');
  const speedStacks = of('speedStacks');
  const drByCount = of('drByCount');
  const quench = of('quench');
  const ward = one('ward');
  const stackGuard = of('stackGuard');
  const breakGuard = of('breakGuard');
  const openingDrain = of('openingDrain');
  const critDull = one('critDull');
  const shackle = one('shackle');
  const shieldPunish = of('shieldPunish');
  const hitShield = of('hitShield');
  const toughLock = of('toughLock');
  const fuaVuln = of('fuaVuln');
  const breakVuln = of('breakVuln');
  const breakAdvance = of('breakAdvance');
  const killStacks = of('killStacks');
  const memoCountDmg = one('memoCountDmg');
  const allyGift = of('allyGift');
  const firstEnergy = one('firstEnergy');
  const ultPunchline = one('ultPunchline');
  const implant = one('implant');
  const elationGifts = of('elationGift');
  const statRows = mechanics.filter((mechanic) => mechanic.mods.length > 0);
  const armorSpec = (mechanic: PeakMechanic) => ({ id: ARMOR_STATUS, name: mechanic.name, kind: 'buff' as const, dispelable: false, maxStacks: mechanic.params[0], durationLabel: '韌性歸零時 −1 層' });
  const crackSpec = (mechanic: PeakMechanic) => ({ id: CRACK_STATUS, name: mechanic.name, kind: 'debuff' as const, maxStacks: 99999, durationLabel: '不可驅散' });
  const ultSpec = (mechanic: PeakMechanic) => ({ id: DAMP_STATUS, name: mechanic.name, kind: 'debuff' as const, maxStacks: mechanic.params[0], stats: { DMG_P: -mechanic.params[1] } });
  const hasteSpec = (mechanic: PeakMechanic) => ({ id: HASTE_STATUS, name: mechanic.name, kind: 'buff' as const, dispelable: false, maxStacks: mechanic.params[1], stats: { SPD_P: mechanic.params[0] } });
  const guardSpec = (mechanic: PeakMechanic) => ({ id: GUARD_STATUS, name: mechanic.name, kind: 'buff' as const, dispelable: false, maxStacks: mechanic.params[1], stats: { DMG_REDUCTION: mechanic.params[0], CD_TAKEN: -mechanic.params[2] }, durationLabel: '回合開始或被擊破時清空' });
  const breakGuardSpec = (mechanic: PeakMechanic) => ({ id: BREAK_GUARD_STATUS, name: mechanic.name, kind: 'buff' as const, dispelable: false, maxStacks: mechanic.params[2], stats: { DMG_REDUCTION: mechanic.params[0], CD_TAKEN: -mechanic.params[1] } });
  /** 破勢: a follow-up attack (or the end of an Aha Instant) strips layers instead of adding one. */
  const stripBreakGuard = (ctx: Ctx, target: number, mechanic: PeakMechanic): void => {
    const stacks = ctx.status(target, BREAK_GUARD_STATUS)?.stacks ?? 0;
    if (stacks > 0) setStacks(ctx, target, breakGuardSpec(mechanic), Math.max(0, stacks - mechanic.params[3]));
  };
  const dullSpec = critDull ? { id: DULL_STATUS, name: critDull.name, kind: 'debuff' as const, maxStacks: critDull.params[0], stats: { CD: -critDull.params[1] }, durationLabel: '每消耗 1 個戰技點 −1 層' } : undefined;
  const shackleSpec = shackle ? { id: SHACKLE_STATUS, name: shackle.name, kind: 'debuff' as const, maxStacks: shackle.params[0], durationLabel: '回合開始時清空' } : undefined;

  const syncArmor = (ctx: Ctx, unit: number): void => {
    for (const mechanic of armor) {
      const layers = ctx.alive(unit) ? layerCount(stateOf(ctx, unit, id).armor, mechanic) : 0;
      if ((ctx.status(unit, ARMOR_STATUS)?.stacks ?? 0) !== layers) setStacks(ctx, unit, armorSpec(mechanic), layers);
    }
  };

  const clearCrack = (ctx: Ctx, unit: number): boolean => {
    const state = stateOf(ctx, unit, id);
    if (!state.crack) return false;
    delete state.crack;
    ctx.removeStatus(unit, CRACK_STATUS);
    return true;
  };

  /** 守護: the immunity only exists while there is an elite to protect the others — and an elite to begin with. */
  const wardActive = (ctx: Ctx): boolean => {
    let eliteExists = false;
    let eliteAlive = false;
    for (let i = 0; i < ctx.count(); i++) {
      if (ctx.def(i).side !== 'enemy' || !isElite(ctx, i)) continue;
      eliteExists = true;
      if (ctx.alive(i)) eliteAlive = true;
    }
    return eliteExists && eliteAlive;
  };
  const otherEliteAlive = (ctx: Ctx, dying: number): boolean => {
    for (let i = 0; i < ctx.count(); i++) if (i !== dying && ctx.def(i).side === 'enemy' && isElite(ctx, i) && ctx.alive(i)) return true;
    return false;
  };
  const warded = (ctx: Ctx, unit: number): boolean => ward !== undefined && ctx.def(unit).side === 'enemy' && !isElite(ctx, unit) && wardActive(ctx);

  return {
    id,
    name: '異相仲裁・關卡機制',
    createState: (): PeakUnitState => ({}),
    stats: (ctx, self): Stats | undefined => {
      const side = ctx.def(self).side;
      const state = stateOf(ctx, self, id);
      const out: Stats = {};
      if (side === 'enemy') {
        for (const mechanic of armor) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + layerCount(state.armor, mechanic) * mechanic.params[1];
        for (const mechanic of guard) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + layerCount(state.guard, mechanic) * mechanic.params[1];
        for (const mechanic of drByCount) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + Math.max(0, mechanic.params[0] - Math.max(0, onFieldAllies(ctx) - 4) * mechanic.params[1]);
        for (const mechanic of breakAdvance) out.BREAK_VULN = (out.BREAK_VULN ?? 0) + mechanic.params[0];
        for (const mechanic of toughLock) out.BREAK_VULN = (out.BREAK_VULN ?? 0) - mechanic.params[0];
        if (warded(ctx, self) && ward) {
          out.DMG_REDUCTION = 1;
          out.EFFECT_RES = (out.EFFECT_RES ?? 0) + ward.params[0];
        }
      } else if (side === 'ally') {
        for (const mechanic of allySteady) {
          out.DMG_P = (out.DMG_P ?? 0) - mechanic.params[0];
          out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + mechanic.params[1];
        }
        for (const mechanic of memoCritDown) if (ctx.def(self).memosprite) out.CD = (out.CD ?? 0) - mechanic.params[0];
        for (const mechanic of healDown) out.OHB = (out.OHB ?? 0) - mechanic.params[0];
        for (const mechanic of breakVuln) out.BE = (out.BE ?? 0) + mechanic.params[0];
        if (memoCountDmg) {
          const count = ctx.memospritesOf().length;
          if (count >= 1 && count <= 4 && !ctx.def(self).countdown) out.DMG_P = (out.DMG_P ?? 0) + memoCountDmg.params[count - 1];
        }
        for (const mechanic of statRows) {
          for (const mod of mechanic.mods) {
            if (!mod.hitKinds && modAppliesTo(ctx, self, mod)) out[mod.stat] = (out[mod.stat] ?? 0) + mod.value;
          }
        }
      }
      return Object.keys(out).length ? out : undefined;
    },
    toughnessImmune: (ctx, self) => ctx.def(self).side === 'enemy' && (toughLock.length > 0 || warded(ctx, self)),
    /** 洩能 (0013): Energy regained outside the unit's own turn is halved for the first turns. */
    energyGain: (ctx, self, base, _reason) => {
      if (!openingDrain.length || ctx.st.current === self || !ctx.status(self, DRAIN_STATUS)) return base;
      let factor = 1;
      for (const mechanic of openingDrain) factor *= 1 - mechanic.params[1];
      return base * factor;
    },
    modifyHit: (ctx, self, mods: HitMods, target: number, hit: HitSpec) => {
      const side = ctx.def(self).side;
      if (side === 'enemy') {
        for (const mechanic of shieldPunish) if (isAttack(hit.kind) && ctx.def(target).side === 'ally' && hasAnyShield(ctx, target)) mods.dmgBoost += mechanic.params[0];
        return;
      }
      if (side !== 'ally' || ctx.def(self).countdown) return;
      for (const mechanic of statRows) {
        for (const mod of mechanic.mods) {
          const zone = mod.hitKinds?.includes(hit.kind) ? ZONE_OF[mod.stat] : undefined;
          if (zone && modAppliesTo(ctx, self, mod)) mods[zone] += mod.value;
        }
      }
      if (firstEnergy && (hit.kind === 'skill' || hit.kind === 'ult')) mods.dmgBoost += firstEnergy.params[1];
    },
    modifyIncoming: (ctx, self, mods: HitMods, _source: number, _hit: HitSpec) => {
      if (ctx.def(self).side !== 'enemy') return;
      for (const mechanic of quench) {
        const unit = ctx.unit(self);
        mods.critDmg -= mechanic.params[0] * (1 - unit.hp / unit.maxHp) * 100;
      }
    },
    on: (event, ctx, self) => {
      // Attached to every unit for the stat hooks; every mechanic resolves once, through unit 0.
      if (self !== 0) return;
      switch (event.type) {
        case 'battleStart': {
          for (const mechanic of startHpLoss) {
            for (let i = 0; i < ctx.count(); i++) {
              const def = ctx.def(i);
              if (def.side === 'ally' && !def.summon && ctx.alive(i)) ctx.consumeHp(i, mechanic.params[0] * ctx.unit(i).maxHp, i);
            }
            ctx.note(`【${mechanic.name}】戰鬥開始：我方全體損失 ${Math.round(mechanic.params[0] * 100)}% 最大生命值`);
          }
          for (const mechanic of speedShift) {
            const [fast, slowDown, slow, speedUp] = mechanic.params;
            const characters: number[] = [];
            for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'ally' && !ctx.def(i).summon && ctx.alive(i)) characters.push(i);
            characters.sort((a, b) => (ctx.stats(b).SPD ?? 0) - (ctx.stats(a).SPD ?? 0));
            const shifted = [...characters.slice(0, fast).map((unit) => [unit, -slowDown] as const), ...characters.slice(-slow).map((unit) => [unit, speedUp] as const)];
            ctx.note(`【${mechanic.name}】速度最高的 ${fast} 名我方角色速度降低 ${Math.round(slowDown * 100)}%，速度最低的 ${slow} 名提高 ${Math.round(speedUp * 100)}%`);
            for (const [unit, value] of shifted) ctx.apply(unit, { id: SHIFT_STATUS, name: mechanic.name, kind: value < 0 ? 'debuff' : 'buff', stats: { SPD_P: value } }, -1);
          }
          for (const mechanic of ultStacks) {
            for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'ally' && !ctx.def(i).countdown && ctx.alive(i)) setStacks(ctx, i, ultSpec(mechanic), mechanic.params[0]);
            ctx.note(`【${mechanic.name}】我方目標獲得 ${mechanic.params[0]} 層，每次施放終結技後移除 1 層`);
          }
          for (const mechanic of openingDrain) {
            for (let i = 0; i < ctx.count(); i++) {
              const def = ctx.def(i);
              if (def.side !== 'ally' || def.countdown || !hasEnergyGauge(def) || !ctx.alive(i)) continue;
              ctx.unit(i).energy = Math.max(0, ctx.unit(i).energy - mechanic.params[0] * def.maxEnergy);
              ctx.apply(i, { id: DRAIN_STATUS, name: mechanic.name, kind: 'debuff', turns: mechanic.params[2] }, -1);
              ctx.touch(i);
            }
            ctx.note(`【${mechanic.name}】我方全體能量固定降低 ${Math.round(mechanic.params[0] * 100)}%，${mechanic.params[2]} 回合內自身回合外的能量恢復效率降低 ${Math.round(mechanic.params[1] * 100)}%`);
          }
          if (dullSpec && critDull) {
            for (let i = 0; i < ctx.count(); i++) if (isAllyCharacter(ctx, i) && ctx.alive(i)) setStacks(ctx, i, dullSpec, critDull.params[0]);
            ctx.note(`【${critDull.name}】我方目標獲得 ${critDull.params[0]} 層，每消耗 1 個戰技點移除 1 層`);
          }
          if (armor.length) for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') syncArmor(ctx, i);
          break;
        }
        case 'afterAttack': {
          const side = ctx.def(event.unit).side;
          if (side === 'ally' && !ctx.def(event.unit).countdown) {
            const holder = energyHolderOf(ctx, event.unit);
            for (const target of event.targets) {
              if (!ctx.alive(target)) continue;
              const state = stateOf(ctx, target, id);
              // Layer counts feed the stat hook, so the unit's stat cache is invalidated with every change.
              if (guard.length) {
                state.guard = Math.max(0, layerCount(state.guard, guard[0]) - 1);
                ctx.touch(target);
              }
              for (const mechanic of drain) {
                if (holder < 0 || !ctx.alive(holder) || ctx.unit(holder).energy >= ctx.def(holder).maxEnergy) continue;
                ctx.unit(holder).energy = Math.max(0, ctx.unit(holder).energy - mechanic.params[0]);
                ctx.touch(holder);
              }
              for (const mechanic of backlash) if (ctx.alive(event.unit)) ctx.consumeHp(event.unit, mechanic.params[0] * ctx.unit(event.unit).maxHp, event.unit);
              for (const mechanic of provoke) {
                const hits = (state.provoke ?? 0) + 1;
                if (hits >= mechanic.params[0]) {
                  state.provoke = 0;
                  ctx.note(`【${mechanic.name}】${ctx.def(target).name} 已受到 ${mechanic.params[0]} 次攻擊，立即行動`);
                  ctx.extraTurn(target);
                } else state.provoke = hits;
              }
              // 疊盾: stacks only while the enemy is not broken.
              for (const mechanic of stackGuard) if (!ctx.unit(target).broken) ctx.apply(target, guardSpec(mechanic), -1);
              for (const mechanic of breakGuard) {
                if (event.kind === 'fua') stripBreakGuard(ctx, target, mechanic);
                else ctx.apply(target, breakGuardSpec(mechanic), -1);
              }
              for (const mechanic of hitShield) ctx.addShield(target, { id: SHELL_STATUS, name: mechanic.name, amount: mechanic.params[0] * ctx.unit(target).maxHp });
              for (const mechanic of fuaVuln) if (event.kind === 'fua') ctx.apply(target, { id: FUA_VULN_STATUS, name: mechanic.name, kind: 'debuff', maxStacks: mechanic.params[2], turns: mechanic.params[1], stats: { VULN: mechanic.params[0] } }, -1);
              if (implant) {
                const element = ctx.def(event.unit).element;
                if (!(ctx.def(target).enemy?.weaknesses.includes(element) ?? false)) {
                  ctx.implantWeakness(target, element);
                  state.implanted = element;
                }
              }
            }
            if (shackleSpec && shackle && isAllyCharacter(ctx, event.unit)) {
              ctx.apply(event.unit, shackleSpec, -1);
              const stacks = ctx.status(event.unit, SHACKLE_STATUS)?.stacks ?? 0;
              if (stacks >= shackle.params[0]) {
                ctx.removeStatus(event.unit, SHACKLE_STATUS);
                ctx.apply(event.unit, { id: 'scenario:peakLock', name: '禁錮', kind: 'control', control: 'imprison', turns: 1 }, -1);
                if (hasEnergyGauge(ctx.def(event.unit))) ctx.unit(event.unit).energy = Math.max(0, ctx.unit(event.unit).energy - shackle.params[1] * ctx.def(event.unit).maxEnergy);
                ctx.touch(event.unit);
                ctx.note(`【${shackle.name}】${ctx.def(event.unit).name} 疊至 ${shackle.params[0]} 層：陷入禁錮 1 回合，能量固定降低 ${Math.round(shackle.params[1] * 100)}%`);
              }
            }
          } else if (side === 'enemy') {
            for (const target of event.targets) {
              if (!ctx.alive(target) || ctx.def(target).side !== 'ally') continue;
              for (const mechanic of crack) {
                const state = stateOf(ctx, target, id);
                state.crack = (state.crack ?? 0) + 1;
                ctx.apply(target, crackSpec(mechanic), -1);
                ctx.consumeHp(target, state.crack * mechanic.params[0] * ctx.unit(target).maxHp, target);
              }
              for (const mechanic of harass) ctx.delay(target, ctx.random() < 0.5 ? mechanic.params[0] : mechanic.params[1]);
            }
          }
          break;
        }
        case 'break': {
          if (ctx.def(event.target).side !== 'enemy') break;
          const state = stateOf(ctx, event.target, id);
          for (const mechanic of armor) {
            state.armor = Math.max(0, layerCount(state.armor, mechanic) - 1);
            ctx.touch(event.target);
            ctx.note(`【${mechanic.name}】${ctx.def(event.target).name} 韌性歸零，剩餘 ${state.armor} 層`);
          }
          if (stackGuard.length) ctx.removeStatus(event.target, GUARD_STATUS);
          for (const mechanic of breakVuln) ctx.apply(event.target, { id: BREAK_VULN_STATUS, name: mechanic.name, kind: 'debuff', maxStacks: mechanic.params[2], stats: { BREAK_VULN: mechanic.params[1] } }, -1);
          for (const mechanic of breakAdvance) for (let i = 0; i < ctx.count(); i++) if (ctx.alive(i) && isAllyCharacter(ctx, i)) ctx.advance(i, mechanic.params[1]);
          if (implant) state.wasBroken = true;
          syncArmor(ctx, event.target);
          break;
        }
        case 'phaseChange':
          if (ctx.def(event.unit).side !== 'enemy') break;
          if (armor.some((mechanic) => mechanic.resetOnPhase)) delete stateOf(ctx, event.unit, id).armor;
          if (guard.length) delete stateOf(ctx, event.unit, id).guard;
          ctx.touch(event.unit);
          syncArmor(ctx, event.unit);
          break;
        case 'turnStart': {
          const side = ctx.def(event.unit).side;
          if (side === 'enemy') {
            const state = stateOf(ctx, event.unit, id);
            // Statuses do not survive the phase change, so the display of 韌甲 is reconciled here too.
            if (provoke.length) state.provoke = 0;
            if (speedStacks.length && ctx.status(event.unit, HASTE_STATUS)) ctx.removeStatus(event.unit, HASTE_STATUS);
            if (stackGuard.length) ctx.removeStatus(event.unit, GUARD_STATUS);
            // 銘刻弱點 leaves with the recovery from break (the engine clears `broken` just before this event).
            if (implant && state.wasBroken) {
              state.wasBroken = false;
              if (state.implanted) {
                ctx.removeWeaknessImplant(event.unit, state.implanted);
                delete state.implanted;
                ctx.touch(event.unit);
              }
            }
            syncArmor(ctx, event.unit);
          } else if (side === 'ally') {
            for (const mechanic of allyTurnHpLoss) ctx.environmentHit(event.unit, mechanic.params[0], { name: mechanic.name });
            if (shackleSpec) ctx.removeStatus(event.unit, SHACKLE_STATUS);
            const lead = stateOf(ctx, 0, id);
            if (firstEnergy && isAllyCharacter(ctx, event.unit) && !lead.firstEnergyUsed) {
              lead.firstEnergyUsed = true;
              for (let i = 0; i < ctx.count(); i++) {
                if (ctx.def(i).side !== 'ally' || ctx.def(i).countdown || !hasEnergyGauge(ctx.def(i)) || !ctx.alive(i)) continue;
                ctx.restoreEnergy(i, firstEnergy.params[0] * ctx.def(i).maxEnergy, firstEnergy.name);
              }
              ctx.note(`【${firstEnergy.name}】首個我方回合開始：我方全體固定恢復 ${Math.round(firstEnergy.params[0] * 100)}% 能量`);
            }
            for (const mechanic of elationGifts) if (mechanic.data.turnPunchlines && isAllyCharacter(ctx, event.unit)) ctx.addPunchlines(mechanic.data.turnPunchlines, event.unit);
          }
          break;
        }
        case 'ult': {
          if (!isAllyCharacter(ctx, event.unit)) break;
          for (const mechanic of ultStacks) {
            const stacks = (ctx.status(event.unit, DAMP_STATUS)?.stacks ?? 0) - 1;
            setStacks(ctx, event.unit, ultSpec(mechanic), Math.max(0, stacks));
          }
          for (const mechanic of speedStacks) for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy' && ctx.alive(i)) ctx.apply(i, hasteSpec(mechanic), -1);
          if (ultPunchline) {
            const lead = stateOf(ctx, 0, id);
            const used = lead.ultPunchlineUnits ?? (lead.ultPunchlineUnits = []);
            if (!used.includes(event.unit)) {
              used.push(event.unit);
              ctx.addPunchlines(ultPunchline.data.punchlines, event.unit);
            }
          }
          break;
        }
        case 'sp':
          // 鈍鋒: every Skill Point spent removes a layer from the whole party.
          if (event.delta >= 0 || !dullSpec || !critDull) break;
          for (let i = 0; i < ctx.count(); i++) {
            if (!isAllyCharacter(ctx, i) || !ctx.alive(i) || !ctx.status(i, DULL_STATUS)) continue;
            setStacks(ctx, i, dullSpec, Math.max(0, (ctx.status(i, DULL_STATUS)?.stacks ?? 0) + event.delta));
          }
          break;
        case 'unitDown': {
          const enemy = ctx.def(event.unit).side === 'enemy';
          // 守護: when the last elite falls (the dying one no longer counts), the rest fall with it.
          if (enemy && ward && isElite(ctx, event.unit) && !otherEliteAlive(ctx, event.unit)) {
            for (let i = 0; i < ctx.count(); i++) {
              if (ctx.def(i).side === 'enemy' && !isElite(ctx, i) && ctx.alive(i)) ctx.environmentHit(i, ctx.unit(i).hp, { name: ward.name });
            }
            ctx.note(`【${ward.name}】精英目標全部被消滅，剩餘敵方目標隨之被消滅`);
          }
          if (!enemy || event.source < 0 || !isAllyCharacter(ctx, event.source)) break;
          for (const mechanic of drain) {
            const holder = energyHolderOf(ctx, event.source);
            if (holder >= 0 && ctx.alive(holder)) ctx.restoreEnergy(holder, mechanic.params[1], mechanic.name);
          }
          for (const mechanic of killStacks) ctx.apply(event.source, { id: KILL_STACK_STATUS, name: mechanic.name, kind: 'buff', maxStacks: 99999, stats: { DMG_P: mechanic.data.perKill }, durationLabel: '持續至戰鬥結束' }, -1);
          break;
        }
        case 'heal':
        case 'shieldApplied':
          if (event.source < 0 || event.source === event.target) break;
          if (ctx.def(event.source).side !== 'ally' || ctx.def(event.target).side !== 'ally') break;
          for (const mechanic of allyGift) ctx.apply(event.target, { id: GIFT_STATUS, name: mechanic.name, kind: 'buff', turns: mechanic.params[2], stats: { DMG_REDUCTION: mechanic.params[0], RES_PEN: mechanic.params[1] } }, -1);
          if (crack.length === 0) break;
          const holderCleared = clearCrack(ctx, event.target);
          const giverCleared = clearCrack(ctx, event.source);
          if (holderCleared || giverCleared) ctx.note(`【${crack[0].name}】獲得其他友方的治療／護盾，雙方解除`);
          break;
        case 'ahaInstantStart':
          for (const mechanic of elationGifts) if (mechanic.data.ahaStart) ctx.addPunchlines(mechanic.data.ahaStart, 0);
          break;
        case 'ahaInstantEnd':
          for (const mechanic of breakGuard) for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy' && ctx.alive(i)) stripBreakGuard(ctx, i, mechanic);
          for (const mechanic of elationGifts) {
            for (let i = 0; i < ctx.count(); i++) {
              if (!isAllyCharacter(ctx, i) || !ctx.alive(i)) continue;
              if (mechanic.data.ahaEndEnergy && hasEnergyGauge(ctx.def(i))) ctx.restoreEnergy(i, mechanic.data.ahaEndEnergy * ctx.def(i).maxEnergy, mechanic.name);
              if (mechanic.data.ahaEndPierce) ctx.apply(i, { id: GIFT_STATUS, name: mechanic.name, kind: 'buff', turns: mechanic.data.ahaEndTurns, stats: { RES_PEN: mechanic.data.ahaEndPierce } }, -1);
            }
          }
          break;
        default:
      }
    },
  };
}

/** Whether a stage mechanic row is modelled (for the support report). */
export function peakMechanicStatus(id: number): 'modelled' | 'unmodelled' | 'unknown' {
  const buff = getEndgameBuff(id);
  const known = MECHANICS[id];
  if (!buff || !known) return 'unknown';
  return plainDesc(buff.desc).includes(known.fragment) ? 'modelled' : 'unmodelled';
}

/** Cycle limits of a scenario selection for the simulation options (undefined outside Anomaly Arbitration). */
export function peakScenarioLimits(ctx?: ScenarioContext): { cycleLimit: number; hard: boolean } | undefined {
  const selection = peakSelection(ctx);
  return selection ? { cycleLimit: peakCycleLimit(selection), hard: selection.hard } : undefined;
}
