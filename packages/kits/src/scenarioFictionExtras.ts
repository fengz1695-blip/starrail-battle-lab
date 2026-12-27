import type { Ctx, DamageKind, HitMods, HitSpec, Module, StatKey, Stats } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { adjacentFoes, detonateDotStatus, detonateDots, modState } from './helpers.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';
import { FICTION_MODULE_ID, fictionGainEcho, fictionState } from './scenarioFiction.ts';
import { plainDesc } from './scenarioEndgame.ts';

/**
 * The named extra effects of a 虛構敘事 season (狂想, 觸技, 賦格…): every effect the crawler lists
 * besides the theme's 戰意機制 / 戰熄潮平 / 戰意洶湧 rows.
 *
 * These texts have no MazeBuff row of their own, so each one is matched by its name AND its exact
 * crawled text, and its numbers are the ones that text prints. An effect is described as a list of
 * `FictionPiece`s the module executes; a clause with no model is named in `note`.
 */

type Side = 'allies' | 'enemies' | 'memosprites' | 'aha';

export type FictionPiece =
  /** A stat bonus (fever: only while 戰意洶湧 lasts). */
  | { k: 'stat'; side: Side; stat: StatKey; value: number; fever?: boolean }
  /** A damage-zone bonus for some attack kinds (fever: only while 戰意洶湧 lasts; first: only the first character). */
  | { k: 'hit'; kinds: readonly DamageKind[]; zone: 'dmgBoost' | 'resPen' | 'critDmg'; value: number; fever?: boolean; first?: boolean }
  /** Gain Punchlines on a trigger. */
  | { k: 'punchlines'; on: 'basicOrSkill' | 'memoAttack' | 'breakDamage' | 'killWithDots'; amount: number }
  /** When 戰意洶湧 begins: Skill Points, Punchlines, every enemy broken, or the first character's ultimate "activated". */
  | { k: 'feverEntry'; sp?: number; punchlines?: number; breakAll?: boolean; activateFirst?: boolean }
  /** When 戰意洶湧 ends: Energy for every ally (capped). */
  | { k: 'feverExit'; energy: number }
  /** 觸技: 【沮喪】 adds this many layers at a time, up to `max`. */
  | { k: 'despair'; stacks: number; max: number }
  /** Attacks of these kinds put a stacking debuff on every enemy they hit. */
  | { k: 'debuff'; kinds: readonly DamageKind[]; stat: StatKey; value: number; turns: number; max: number; id: string; name: string }
  /** Attacks of these kinds also hit the adjacent enemies for `atk` × ATK + `hp` × their max HP. */
  | { k: 'extra'; kinds: readonly DamageKind[]; atk: number; hp: number; fever: boolean }
  /** Attacks of these kinds deal `share` of their damage again as true damage. */
  | { k: 'trueShare'; kinds: readonly DamageKind[]; share: number; fever: boolean }
  /** 【回音】 layers on a trigger (only in a theme that has 回音). */
  | { k: 'echo'; on: 'fua' | 'skill' | 'killChance'; chance?: number; fever: boolean }
  /** When 回音 is consumed: Skill Points, or a DMG bonus for the allies for some turns. */
  | { k: 'echoConsume'; sp?: number; dmgTurns?: number }
  /** A stack per trigger during 戰意洶湧, lost when it ends. */
  | { k: 'feverStacks'; on: 'ult' | 'dotTick'; stat: StatKey; value: number; max: number }
  /** Skills cost a share of HP during 戰意洶湧 and heal a share of max HP afterwards. */
  | { k: 'skillHp'; costOf: 'current' | 'max'; cost: number; heal: number }
  /** The character who breaks an enemy is advanced. */
  | { k: 'breakAdvance'; value: number; fever: boolean }
  /** When a memosprite disappears its master is advanced. */
  | { k: 'memoGone'; advance: number; fever: boolean }
  /** Attacks reduce Toughness on enemies without the matching Weakness, at this fraction. */
  | { k: 'nonWeakToughness'; value: number }
  /** After an attack, one DoT on each hit enemy fires at this fraction of a tick. */
  | { k: 'detonate'; fraction: number }
  /** 【熱潮】: a layer per enemy hit by a Skill / Ultimate; each layer adds `dmg` to Skill / Ultimate DMG and `spd` SPD. */
  | { k: 'heat'; dmg: number; spd: number; max: number }
  /** After an ultimate: the caster is advanced and deals more damage for `turns`. */
  | { k: 'ultBuff'; dmg: number; advance: number; turns: number }
  /** After attacks of these kinds every ally is advanced. */
  | { k: 'advanceOnHit'; kinds: readonly DamageKind[]; value: number }
  /** An Elation Skill puts a damage-taken bonus on its targets (separate per caster). */
  | { k: 'elationVuln'; value: number; turns: number }
  /** While the team holds `count` characters of one of these Paths: ally DMG and SPD up. */
  | { k: 'pathTeam'; paths: readonly string[]; count: number; dmg: number; spd: number }
  /** Whenever an enemy takes DoT damage: the ally lowest in HP% is healed and advanced. */
  | { k: 'dotHeal'; heal: number; advance: number }
  /** After an ultimate every DoT on the hit enemies fires at 60 / 100 / 150% by how many they hold. */
  | { k: 'ultDetonate'; fractions: readonly number[] }
  /** Enemies cannot be controlled. */
  | { k: 'immuneControl' };

export interface FictionExtraSpec {
  /** The crawled text, verified in full. */
  text: string;
  pieces: FictionPiece[];
  /** A clause of the text that has no model. */
  note?: string;
  /** A reading that rests on something other than the text itself. */
  inferred?: string;
}

const ULT_FUA: readonly DamageKind[] = ['ult', 'fua'];
const ALL_ATTACKS: readonly DamageKind[] = ['basic', 'skill', 'ult'];
const DOT_TICK: FictionPiece = { k: 'feverStacks', on: 'dotTick', stat: 'DOT_BOOST', value: 0.01, max: 99 };

export const FICTION_EXTRAS: Readonly<Record<string, FictionExtraSpec>> = {
  狂想: { text: '我方目标施放普攻或战技后，获得1个笑点；「战意汹涌」期间，我方目标造成的伤害提高50%。', pieces: [{ k: 'punchlines', on: 'basicOrSkill', amount: 1 }, { k: 'stat', side: 'allies', stat: 'DMG_P', value: 0.5, fever: true }] },
  谜狂: { text: '我方忆灵施放攻击后，获得2个笑点；「战意汹涌」期间，我方忆灵造成的伤害提高50%。', pieces: [{ k: 'punchlines', on: 'memoAttack', amount: 2 }, { k: 'stat', side: 'memosprites', stat: 'DMG_P', value: 0.5, fever: true }] },
  狂欢: { text: '「战意汹涌」期间，敌方目标受到的欢愉伤害提高30%，阿哈时刻的速度额外提高20点。', pieces: [{ k: 'stat', side: 'enemies', stat: 'ELATION_VULN', value: 0.3, fever: true }, { k: 'stat', side: 'aha', stat: 'SPD_C', value: 20, fever: true }] },
  触技: { text: '我方目标造成的终结技和追加攻击伤害提高40%，「战意汹涌」期间，敌方目标每次陷入【沮丧】效果时改为叠加2层该效果，【沮丧】效果的叠加上限提高到50层。', pieces: [{ k: 'hit', kinds: ULT_FUA, zone: 'dmgBoost', value: 0.4 }, { k: 'despair', stacks: 2, max: 50 }] },
  笑韵: { text: '我方角色施放欢愉技攻击敌方目标后，使受到攻击的敌方目标陷入【享乐】效果，使该目标受到的伤害提高15%，持续2回合，每个角色施加的该效果独立存在。进入「战意汹涌」时，我方获得40个笑点。', pieces: [{ k: 'elationVuln', value: 0.15, turns: 2 }, { k: 'feverEntry', punchlines: 40 }] },
  赋格: { text: '「战意汹涌」期间，我方目标施放攻击后，额外使受到攻击的目标当前承受的随机1个持续伤害类负面效果立即产生相当于原伤害400%的伤害。', pieces: [{ k: 'detonate', fraction: 4 }] },
  暴言: { text: '造成的追加攻击伤害的全属性抗性穿透提高30%，「战意汹涌」期间，我方目标施放追加攻击攻击敌方目标后，额外对每个被攻击的敌方目标相邻的目标造成攻击者40%攻击力+20%生命上限的附加伤害，该伤害被视为追加攻击伤害。', pieces: [{ k: 'hit', kinds: ['fua'], zone: 'resPen', value: 0.3 }, { k: 'extra', kinds: ['fua'], atk: 0.4, hp: 0.2, fever: true }] },
  高论: { text: '「战意汹涌」期间，我方目标施放终结技时造成的暴击伤害提高60%，「战意汹涌」结束时，我方全体恢复20%能量。', pieces: [{ k: 'hit', kinds: ['ult'], zone: 'critDmg', value: 0.6, fever: true }, { k: 'feverExit', energy: 0.2 }] },
  快嘴: { text: '我方全体速度提高20%。「战意汹涌」期间敌方目标受到的伤害额外提高30%。', pieces: [{ k: 'stat', side: 'allies', stat: 'SPD_P', value: 0.2 }, { k: 'stat', side: 'enemies', stat: 'VULN', value: 0.3, fever: true }] },
  变奏: { text: '我方目标施放普攻、战技或终结技攻击敌方目标后，有100%的基础概率使受到攻击的敌方目标的防御力降低3%，持续2回合，该效果最多叠加10次。', pieces: [{ k: 'debuff', kinds: ALL_ATTACKS, stat: 'DEF_P', value: -0.03, turns: 2, max: 10, id: 'scenario:fictionExposed', name: '防禦力降低' }] },
  即兴: { text: '「战意汹涌」期间，敌方目标受到的持续伤害提高50%，敌方目标被消灭时，每陷入1个持续伤害效果使我方获得1个笑点。', pieces: [{ k: 'stat', side: 'enemies', stat: 'DOT_VULN', value: 0.5, fever: true }, { k: 'punchlines', on: 'killWithDots', amount: 1 }] },
  犹记: { text: '进入「战意汹涌」时，立即恢复3个战技点。「战意汹涌」期间，敌方目标受到的持续伤害提高30%。', pieces: [{ k: 'feverEntry', sp: 3 }, { k: 'stat', side: 'enemies', stat: 'DOT_VULN', value: 0.3, fever: true }] },
  奏雅: { text: '进入「战意汹涌」时，立即恢复3个战技点。「战意汹涌」期间，敌方目标受到的持续伤害提高30%。', pieces: [{ k: 'feverEntry', sp: 3 }, { k: 'stat', side: 'enemies', stat: 'DOT_VULN', value: 0.3, fever: true }] },
  喧哗: { text: '「战意汹涌」期间，我方目标造成的追加攻击伤害提高50%，我方目标施放追加攻击后为我方全体附上1层【回音】。', pieces: [{ k: 'hit', kinds: ['fua'], zone: 'dmgBoost', value: 0.5, fever: true }, { k: 'echo', on: 'fua', fever: true }] },
  骚动: { text: '「战意汹涌」期间，我方全体速度提高35%，消耗所有【回音】攻击时恢复1个战技点。', pieces: [{ k: 'stat', side: 'allies', stat: 'SPD_P', value: 0.35, fever: true }, { k: 'echoConsume', sp: 1 }] },
  狂斥: { text: '我方目标施放攻击造成击破伤害后，获得1个笑点；「战意汹涌」期间，敌方目标受到的击破伤害提高30%。', pieces: [{ k: 'punchlines', on: 'breakDamage', amount: 1 }, { k: 'stat', side: 'enemies', stat: 'BREAK_VULN', value: 0.3, fever: true }] },
  孤韵: { text: '「战意汹涌」期间，我方施放战技攻击敌方目标后，对每个被攻击的敌方目标额外造成等同于原伤害30%的真实伤害。', pieces: [{ k: 'trueShare', kinds: ['skill'], share: 0.3, fever: true }] },
  狂言: { text: '进入「战意汹涌」时，击破所有敌方目标并恢复4个战技点，「战意汹涌」期间，敌方目标受到的击破伤害提高50%。', pieces: [{ k: 'feverEntry', sp: 4, breakAll: true }, { k: 'stat', side: 'enemies', stat: 'BREAK_VULN', value: 0.5, fever: true }] },
  谣曲: { text: '「战意汹涌」期间，忆灵造成的伤害提高30%，当忆灵消失时，使忆师行动提前15%。', pieces: [{ k: 'stat', side: 'memosprites', stat: 'DMG_P', value: 0.3, fever: true }, { k: 'memoGone', advance: 0.15, fever: true }] },
  直叙: { text: '「战意汹涌」期间，我方目标造成的持续伤害无视目标20%的全属性抗性，敌方目标受到持续伤害后，使我方全体造成的持续伤害提高1%，最多叠加99层，持续至「战意汹涌」结束。', pieces: [{ k: 'hit', kinds: ['dot'], zone: 'resPen', value: 0.2, fever: true }, DOT_TICK] },
  追想: { text: '「战意汹涌」期间，我方目标施放终结技后使我方全体造成的伤害提高15%，最多叠加5层，持续至「战意汹涌」结束。', pieces: [{ k: 'feverStacks', on: 'ult', stat: 'DMG_P', value: 0.15, max: 5 }] },
  颖悟: { text: '「战意汹涌」期间，我方全体速度提高20%，施放战技后为我方全体附上1层【回音】。', pieces: [{ k: 'stat', side: 'allies', stat: 'SPD_P', value: 0.2, fever: true }, { k: 'echo', on: 'skill', fever: true }] },
  共相: { text: '「战意汹涌」期间，我方全体速度提高40%，消耗所有【回音】攻击时恢复1个战技点。', pieces: [{ k: 'stat', side: 'allies', stat: 'SPD_P', value: 0.4, fever: true }, { k: 'echoConsume', sp: 1 }] },
  悖论: { text: '我方全体攻击没有对应属性弱点的敌人也能削减韧性，效果等同于原削韧值的50%，无法与其他无视弱点属性削韧效果叠加。「战意汹涌」期间，敌方目标受到的击破伤害提高30%。', pieces: [{ k: 'nonWeakToughness', value: 0.5 }, { k: 'stat', side: 'enemies', stat: 'BREAK_VULN', value: 0.3, fever: true }] },
  神谱: { text: '消耗【回音】造成伤害后，我方全体造成的伤害提高60%，持续1回合。', pieces: [{ k: 'echoConsume', dmgTurns: 0.6 }] },
  肤廓: {
    text: '「战意汹涌」期间，我方全体战技不消耗战技点。角色施放战技或终结技后，每击中1个敌方目标获得1层【热潮】，每层使该角色造成的战技和终结技伤害提高4%，速度提高4%，最多叠加10层。',
    pieces: [{ k: 'heat', dmg: 0.04, spd: 0.04, max: 10 }],
    note: '戰意洶湧期間「戰技不消耗戰技點」（引擎沒有戰技點消耗的攔截點）',
  },
  圣显: { text: '「战意汹涌」期间我方全体施放战技时消耗等同于自身20%生命上限的生命值，并在施放战技后回复自身20%生命上限的生命值。', pieces: [{ k: 'skillHp', costOf: 'max', cost: 0.2, heal: 0.2 }] },
  神智: { text: '「战意汹涌」期间，我方全体施放战技时消耗等同于自身当前生命值20%的生命值，并在施放战技后回复等同于自身生命上限20%的生命值。', pieces: [{ k: 'skillHp', costOf: 'current', cost: 0.2, heal: 0.2 }] },
  空头: { text: '「战意汹涌」期间，敌方目标受到的击破伤害提高30%，我方角色击破敌方目标弱点时，自身行动提前12%。', pieces: [{ k: 'stat', side: 'enemies', stat: 'BREAK_VULN', value: 0.3, fever: true }, { k: 'breakAdvance', value: 0.12, fever: true }] },
  辉光: { text: '「战意汹涌」期间，敌方目标被任意单位消灭后，有50%概率为我方全体附上1层【回音】。', pieces: [{ k: 'echo', on: 'killChance', chance: 0.5, fever: true }] },
  潜在: {
    text: '进入「战意汹涌」时，激活我方编队中第一位角色的终结技，并使其在「战意汹涌」期间施放终结技造成的伤害提高50%。',
    pieces: [{ k: 'feverEntry', activateFirst: true }, { k: 'hit', kinds: ['ult'], zone: 'dmgBoost', value: 0.5, fever: true, first: true }],
    inferred: '「激活終結技」讀為終結技能量充滿（依社群攻略的說明，未經實測）',
  },
  乌有: { text: '「战意汹涌」期间，我方全体造成的追加攻击伤害提高40%，发动追加攻击后，对每个被攻击的敌方目标及其相邻目标造成固定数值的伤害。', pieces: [{ k: 'hit', kinds: ['fua'], zone: 'dmgBoost', value: 0.4, fever: true }], note: '追加攻擊後對目標及其相鄰目標造成的固定數值傷害' },
  // The 2.x stages (no 戰意值): what can run without the 怪誕逸聞 / 爆裂 charge effects.
  辨伪: { text: '我方队伍中存在3名或以上的[虚无] 命途角色时，我方全体造成的伤害提高60%，速度提高30%。', pieces: [{ k: 'pathTeam', paths: ['Nihility'], count: 3, dmg: 0.6, spd: 0.3 }] },
  画境: { text: '追加攻击造成的伤害提高50%，追加攻击的弱点击破效率提高50%。', pieces: [{ k: 'hit', kinds: ['fua'], zone: 'dmgBoost', value: 0.5 }], note: '追加攻擊的弱點擊破效率 +50%' },
  喷溅: { text: '角色施放终结技进行攻击后，行动提前25%，且造成的伤害提高100%，持续1回合。', pieces: [{ k: 'ultBuff', dmg: 1, advance: 0.25, turns: 1 }] },
  献谄: { text: '角色的追加攻击造成的伤害提高50%，且触发【怪诞逸闻】的效果后会额外再触发1次效果。', pieces: [{ k: 'hit', kinds: ['fua'], zone: 'dmgBoost', value: 0.5 }], note: '【怪誕逸聞】額外觸發 1 次' },
  便侫: { text: '角色施放追加攻击击中敌方目标时，我方全体行动提前14%。该效果每次攻击只能触发1次。', pieces: [{ k: 'advanceOnHit', kinds: ['fua'], value: 0.14 }] },
  诋訾: { text: '敌方受到持续伤害时，为当前生命值百分比最低的我方目标恢复等同于生命上限10%的生命值，并使其行动提前8%。', pieces: [{ k: 'dotHeal', heal: 0.1, advance: 0.08 }] },
  醉话: { text: '我方目标施放终结技攻击敌方目标后，若目标当前承受1/2/3种持续伤害状态，则会使其当前承受的每种持续伤害状态立即产生相当于原伤害60%/100%/150%的伤害。', pieces: [{ k: 'ultDetonate', fractions: [0.6, 1, 1.5] }] },
  噱头: {
    text: '我方全体击破特攻提高30%，击破敌方目标时会令敌方全体陷入风化状态，每回合开始时受到固定数值的风属性持续伤害。\n敌方全体免疫控制类负面状态。',
    pieces: [{ k: 'stat', side: 'allies', stat: 'BE', value: 0.3 }, { k: 'immuneControl' }],
    note: '擊破時施加的風化（固定數值的持續傷害）',
  },
};

export const FICTION_EXTRAS_MODULE_ID = 'scenario:fictionExtras';

/** The extra effect an effect text names — only when its name and its whole text are in the table. */
export function fictionExtraOf(effect: ScenarioEffectEntry): FictionExtraSpec | undefined {
  const spec = FICTION_EXTRAS[plainDesc(effect.name).trim()];
  if (!spec) return undefined;
  return plainDesc(effect.desc).trim() === spec.text.trim() ? spec : undefined;
}

const SIDE_LABEL: Record<Side, string> = { allies: '我方全體', enemies: '敵方目標', memosprites: '我方憶靈', aha: '阿哈時刻' };
const STAT_LABEL: Partial<Record<StatKey, string>> = {
  DMG_P: '造成的傷害', SPD_P: '速度', SPD_C: '速度', VULN: '受到的傷害', BREAK_VULN: '受到的擊破傷害', DOT_VULN: '受到的持續傷害', DOT_BOOST: '造成的持續傷害',
  ELATION_VULN: '受到的歡愉傷害', BE: '擊破特攻', DEF_P: '防禦力',
};
const KIND_LABEL: Record<string, string> = { basic: '普攻', skill: '戰技', ult: '終結技', fua: '追加攻擊', dot: '持續傷害', elation: '歡愉' };
const ZONE_LABEL: Record<'dmgBoost' | 'resPen' | 'critDmg', string> = { dmgBoost: '傷害', resPen: '全屬性抗性穿透', critDmg: '暴擊傷害' };
const pct = (value: number): string => `${Number.isInteger(value * 100) ? value * 100 : Number((value * 100).toFixed(2))}%`;
const kindsOf = (kinds: readonly DamageKind[]): string => kinds.map((kind) => KIND_LABEL[kind] ?? kind).join('與');
const during = (fever?: boolean): string => (fever ? '戰意洶湧期間' : '');

function pieceText(piece: FictionPiece): string {
  switch (piece.k) {
    case 'stat': return `${during(piece.fever)}${SIDE_LABEL[piece.side]}${STAT_LABEL[piece.stat] ?? piece.stat} ${piece.value < 0 ? '−' : '+'}${piece.stat === 'SPD_C' ? `${Math.abs(piece.value)} 點` : pct(Math.abs(piece.value))}`;
    case 'hit': return `${during(piece.fever)}${piece.first ? '編隊第一位角色' : '我方'}${kindsOf(piece.kinds)}的${ZONE_LABEL[piece.zone]} +${pct(piece.value)}`;
    case 'punchlines': return { basicOrSkill: '我方施放普攻或戰技後獲得 1 個笑點', memoAttack: '我方憶靈攻擊後獲得 2 個笑點', breakDamage: '我方造成擊破傷害後獲得 1 個笑點', killWithDots: '敵方被消滅時每帶 1 個持續傷害獲得 1 個笑點' }[piece.on];
    case 'feverEntry': {
      const parts: string[] = [];
      if (piece.sp) parts.push(`恢復 ${piece.sp} 個戰技點`);
      if (piece.punchlines) parts.push(`獲得 ${piece.punchlines} 個笑點`);
      if (piece.breakAll) parts.push('擊破所有敵方目標');
      if (piece.activateFirst) parts.push('編隊第一位角色的終結技能量充滿');
      return `進入戰意洶湧時${parts.join('、')}`;
    }
    case 'feverExit': return `戰意洶湧結束時我方全體恢復 ${pct(piece.energy)} 能量`;
    case 'despair': return `戰意洶湧期間【沮喪】改為每次 ${piece.stacks} 層、上限 ${piece.max} 層`;
    case 'debuff': return `${kindsOf(piece.kinds)}命中後使目標${STAT_LABEL[piece.stat] ?? piece.stat} ${pct(piece.value)}，${piece.turns} 回合，最多 ${piece.max} 層`;
    case 'extra': return `戰意洶湧期間${kindsOf(piece.kinds)}後對相鄰目標造成攻擊者 ${pct(piece.atk)} 攻擊力＋${pct(piece.hp)} 生命上限的追加攻擊傷害`;
    case 'trueShare': return `戰意洶湧期間${kindsOf(piece.kinds)}後對每個受擊目標額外造成原傷害 ${pct(piece.share)} 的真實傷害`;
    case 'echo': return `戰意洶湧期間${piece.on === 'fua' ? '追加攻擊後' : piece.on === 'skill' ? '施放戰技後' : `敵方被消滅時有 ${pct(piece.chance ?? 0)} 機率`}我方全體獲得 1 層【回音】`;
    case 'echoConsume': return [piece.sp ? `消耗【回音】時恢復 ${piece.sp} 個戰技點` : '', piece.dmgTurns ? `消耗【回音】造成傷害後我方全體造成的傷害 +${pct(piece.dmgTurns)}，持續 1 回合` : ''].filter(Boolean).join('；');
    case 'feverStacks': return `戰意洶湧期間每次${piece.on === 'ult' ? '我方施放終結技' : '敵方受到持續傷害'}，我方全體${STAT_LABEL[piece.stat]} +${pct(piece.value)}（最多 ${piece.max} 層，戰意洶湧結束時清空）`;
    case 'skillHp': return `戰意洶湧期間戰技消耗自身${piece.costOf === 'current' ? '當前' : '上限'}生命值的 ${pct(piece.cost)}，施放後回復生命上限的 ${pct(piece.heal)}`;
    case 'breakAdvance': return `戰意洶湧期間我方擊破敵方弱點時自身行動提前 ${pct(piece.value)}`;
    case 'memoGone': return `戰意洶湧期間憶靈消失時憶師行動提前 ${pct(piece.advance)}`;
    case 'nonWeakToughness': return `攻擊沒有對應弱點的敵人也能削韌，效果為原削韌值的 ${pct(piece.value)}`;
    case 'detonate': return `戰意洶湧期間我方攻擊後，受擊目標隨機 1 個持續傷害立即產生原傷害 ${pct(piece.fraction)} 的傷害`;
    case 'heat': return `戰技或終結技每命中 1 個敵方目標獲得 1 層【熱潮】（最多 ${piece.max} 層），每層戰技與終結技傷害 +${pct(piece.dmg)}、速度 +${pct(piece.spd)}`;
    case 'ultBuff': return `施放終結技後行動提前 ${pct(piece.advance)}，造成的傷害 +${pct(piece.dmg)}，持續 ${piece.turns} 回合`;
    case 'advanceOnHit': return `${kindsOf(piece.kinds)}命中後我方全體行動提前 ${pct(piece.value)}`;
    case 'elationVuln': return `歡愉技命中後使目標受到的傷害 +${pct(piece.value)}，持續 ${piece.turns} 回合（每個角色獨立）`;
    case 'pathTeam': return `隊伍中有 ${piece.count} 名以上虛無命途角色時，我方全體造成的傷害 +${pct(piece.dmg)}、速度 +${pct(piece.spd)}`;
    case 'dotHeal': return `敵方受到持續傷害時，當前生命百分比最低的我方回復生命上限的 ${pct(piece.heal)}並行動提前 ${pct(piece.advance)}`;
    case 'ultDetonate': return `終結技命中後，目標身上的持續傷害按 ${piece.fractions.map(pct).join('／')}（1／2／3 種以上）立即產生傷害`;
    case 'immuneControl': return '敵方全體免疫控制類負面狀態';
  }
}

/** How much of a 虛構敘事 extra effect is modelled; undefined when the text is not one of them. */
export function fictionExtraSupport(effect: ScenarioEffectEntry): ScenarioEffectSupportInfo | undefined {
  const spec = fictionExtraOf(effect);
  if (!spec) return undefined;
  const done = spec.pieces.map(pieceText);
  const missing = [spec.note, spec.inferred ? `推定：${spec.inferred}` : undefined].filter((item): item is string => item !== undefined);
  const full = spec.note === undefined;
  return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done.join('；')}。${missing.length ? `${spec.note ? '尚未建模：' : ''}${missing.join('；')}。` : ''}` };
}

interface ExtraState {
  /** Damage dealt to each target by the attack in progress (true damage shares read it). */
  dealt: Record<number, number>;
  inAttack: boolean;
  /** 狂斥: a break of this attack has already paid out. */
  breakPaid: boolean;
  /** DoT statuses each enemy held just before the latest hit (read when it dies). */
  dots: Record<number, number>;
  /** Neighbours of the targets when the attack in progress began (a target may die from it). */
  neighbours: number[];
  ultStacks: number;
  dotStacks: number;
}

const HEAT_STATUS = 'scenario:fictionHeat';
const JOY_STATUS = 'scenario:fictionJoy';
const BONUS_STATUS = 'scenario:fictionBonus';

const hasFiction = (ctx: Ctx): boolean => ctx.def(0).modules?.some((module) => module.id === FICTION_MODULE_ID) === true;
/** 戰意洶湧 is in progress (never in the 2.x stages, which have no gauge). */
const inFever = (ctx: Ctx): boolean => hasFiction(ctx) && fictionState(ctx).fever;
const isAllyCharacter = (ctx: Ctx, unit: number): boolean => {
  const def = ctx.def(unit);
  return def.side === 'ally' && !def.summon && !def.memosprite && !def.countdown;
};
const livingAllies = (ctx: Ctx): number[] => {
  const out: number[] = [];
  for (let i = 0; i < ctx.count(); i++) if (isAllyCharacter(ctx, i) && ctx.alive(i)) out.push(i);
  return out;
};
const livingEnemies = (ctx: Ctx): number[] => ctx.enemiesOf(0);
const firstCharacter = (ctx: Ctx): number => {
  for (let i = 0; i < ctx.count(); i++) if (isAllyCharacter(ctx, i)) return i;
  return -1;
};
const pick = <T,>(ctx: Ctx, list: readonly T[]): T | undefined => (list.length ? list[Math.min(list.length - 1, Math.floor(ctx.random() * list.length))] : undefined);

export function buildFictionExtrasModule(effects: readonly ScenarioEffectEntry[]): Module | undefined {
  const specs = effects.map(fictionExtraOf).filter((spec): spec is FictionExtraSpec => spec !== undefined);
  if (specs.length === 0) return undefined;
  const pieces = specs.flatMap((spec) => spec.pieces);
  const of = <K extends FictionPiece['k']>(kind: K): Extract<FictionPiece, { k: K }>[] => pieces.filter((piece): piece is Extract<FictionPiece, { k: K }> => piece.k === kind);
  const stats = of('stat');
  const hits = of('hit');
  const extra = of('extra');
  const trueShares = of('trueShare');
  const debuffs = of('debuff');
  const heat = of('heat')[0];
  const feverStacks = of('feverStacks');
  const pathTeams = of('pathTeam');
  const dotHeals = of('dotHeal');
  const nonWeak = of('nonWeakToughness')[0];
  const paysPerDotHeld = of('punchlines').some((piece) => piece.on === 'killWithDots');
  const one = (stat: StatKey, value: number): Stats => ({ [stat]: value }) as Stats;
  const stateOf = (ctx: Ctx): ExtraState => modState<ExtraState>(ctx, 0, FICTION_EXTRAS_MODULE_ID);
  const livingTargets = (ctx: Ctx, targets: readonly number[]): number[] => targets.filter((target) => ctx.alive(target));
  const dotCount = (ctx: Ctx, target: number): number => ctx.unit(target).statuses.filter((status) => status.dot !== undefined).length;
  const pathCount = (ctx: Ctx, paths: readonly string[]): number => {
    let count = 0;
    for (const unit of livingAllies(ctx)) {
      const path = getCharacter(ctx.def(unit).key.split(':')[0])?.path;
      if (path && paths.includes(path)) count += 1;
    }
    return count;
  };

  return {
    id: FICTION_EXTRAS_MODULE_ID,
    name: '虛構敘事・附加效果',
    createState: (): ExtraState => ({ dealt: {}, inAttack: false, breakPaid: false, dots: {}, neighbours: [], ultStacks: 0, dotStacks: 0 }),
    stats: (ctx, self): Stats | undefined => {
      const def = ctx.def(self);
      const fever = inFever(ctx);
      const state = stateOf(ctx);
      const out: Stats = {};
      for (const piece of stats) {
        const side = piece.side === 'allies' ? def.side === 'ally' && !def.countdown : piece.side === 'enemies' ? def.side === 'enemy' : piece.side === 'memosprites' ? def.memosprite === true : def.kit.id === 'aha-instant';
        if (side && (!piece.fever || fever)) out[piece.stat] = (out[piece.stat] ?? 0) + piece.value;
      }
      if (fever && def.side === 'ally' && !def.countdown) {
        for (const piece of feverStacks) {
          const stacks = piece.on === 'ult' ? state.ultStacks : state.dotStacks;
          if (stacks > 0) out[piece.stat] = (out[piece.stat] ?? 0) + piece.value * stacks;
        }
      }
      for (const piece of pathTeams) {
        if (def.side === 'ally' && !def.countdown && pathCount(ctx, piece.paths) >= piece.count) {
          out.DMG_P = (out.DMG_P ?? 0) + piece.dmg;
          out.SPD_P = (out.SPD_P ?? 0) + piece.spd;
        }
      }
      return Object.keys(out).length ? out : undefined;
    },
    // 悖論: offered for the whole team; the engine keeps the best single offer, so it never stacks with another source.
    teamNonWeakToughness: nonWeak ? (ctx, self) => (ctx.def(self).side === 'ally' && ctx.alive(self) ? nonWeak.value : undefined) : undefined,
    immune: of('immuneControl').length > 0 ? (ctx, self, spec) => ctx.def(self).side === 'enemy' && spec.kind === 'control' : undefined,
    modifyHit: (ctx, self, mods: HitMods, _target: number, hit: HitSpec) => {
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return;
      const fever = inFever(ctx);
      for (const piece of hits) {
        if (!piece.kinds.includes(hit.kind) || (piece.fever && !fever) || (piece.first && self !== firstCharacter(ctx))) continue;
        mods[piece.zone] += piece.value;
      }
      if (heat && (hit.kind === 'skill' || hit.kind === 'ult')) mods.dmgBoost += heat.dmg * (ctx.status(self, HEAT_STATUS)?.stacks ?? 0);
    },
    on: (event, ctx, self) => {
      // Attached to every unit for the hooks; the shared effects resolve once, through unit 0.
      if (self !== 0) return;
      const state = stateOf(ctx);
      const fever = inFever(ctx);
      switch (event.type) {
        case 'targeted':
          if (event.tag === 'fiction:feverEnter') {
            for (const piece of of('feverEntry')) {
              if (piece.sp) ctx.changeSp(piece.sp);
              if (piece.punchlines) ctx.addPunchlines(piece.punchlines, 0);
              // "擊破所有敵方目標": a real break, with its delay and break effects.
              if (piece.breakAll) for (const enemy of livingEnemies(ctx)) ctx.toughness(0, enemy, 1e9, ctx.def(0).element, true);
              if (piece.activateFirst) activateUltimate(ctx, firstCharacter(ctx));
            }
            // 觸技 raises the 沮喪 layers; the Fiction module reads them off its own state.
            for (const piece of of('despair')) if (hasFiction(ctx)) Object.assign(fictionState(ctx), { despairStacks: piece.stacks, despairMax: piece.max });
          } else if (event.tag === 'fiction:feverExit') {
            state.ultStacks = 0;
            state.dotStacks = 0;
            touchAllies(ctx);
            for (const piece of of('feverExit')) for (const ally of livingAllies(ctx)) ctx.restoreEnergy(ally, piece.energy * ctx.def(ally).maxEnergy, '戰意洶湧結束');
          } else if (event.tag === 'fiction:echoConsumed') {
            for (const piece of of('echoConsume')) {
              if (piece.sp) ctx.changeSp(piece.sp);
              if (piece.dmgTurns) for (const ally of livingAllies(ctx)) ctx.apply(ally, { id: BONUS_STATUS, name: '回音・振奮', kind: 'buff', turns: 1, stats: one('DMG_P', piece.dmgTurns) }, -1);
            }
          }
          break;
        case 'beforeAttack':
          if (!isAllySide(ctx, event.unit)) break;
          state.inAttack = true;
          state.dealt = {};
          state.breakPaid = false;
          state.neighbours = [...new Set(event.targets.flatMap((target) => adjacentFoes(ctx, 0, target)))].filter((next) => ctx.alive(next) && !event.targets.includes(next));
          break;
        case 'afterAttack': {
          if (!isAllySide(ctx, event.unit)) break;
          const attacker = ctx.def(event.unit);
          const targets = livingTargets(ctx, event.targets);
          for (const piece of of('punchlines')) {
            if (piece.on === 'basicOrSkill' && (event.kind === 'basic' || event.kind === 'skill')) ctx.addPunchlines(piece.amount, event.unit);
            if (piece.on === 'memoAttack' && attacker.memosprite) ctx.addPunchlines(piece.amount, event.unit);
          }
          for (const piece of debuffs) {
            if (!piece.kinds.includes(event.kind)) continue;
            for (const target of targets) ctx.apply(target, { id: piece.id, name: piece.name, kind: 'debuff', maxStacks: piece.max, turns: piece.turns, stats: one(piece.stat, piece.value) }, -1);
          }
          if (heat && (event.kind === 'skill' || event.kind === 'ult') && isAllyCharacter(ctx, event.unit)) {
            for (let k = 0; k < Math.min(heat.max, targets.length); k++) ctx.apply(event.unit, { id: HEAT_STATUS, name: '熱潮', kind: 'buff', maxStacks: heat.max, stats: one('SPD_P', heat.spd), durationLabel: '持續至戰鬥結束' }, -1);
          }
          for (const piece of of('ultBuff')) {
            if (event.kind !== 'ult') continue;
            ctx.advance(event.unit, piece.advance);
            ctx.apply(event.unit, { id: BONUS_STATUS, name: '噴濺', kind: 'buff', turns: piece.turns, stats: one('DMG_P', piece.dmg) }, -1);
          }
          for (const piece of of('advanceOnHit')) if (piece.kinds.includes(event.kind)) for (const ally of livingAllies(ctx)) ctx.advance(ally, piece.value);
          for (const piece of of('ultDetonate')) {
            if (event.kind !== 'ult') continue;
            for (const target of targets) {
              const count = dotCount(ctx, target);
              if (count > 0) detonateDots(ctx, target, piece.fractions[Math.min(count, piece.fractions.length) - 1]);
            }
          }
          if (fever) {
            for (const piece of extra) {
              if (!piece.kinds.includes(event.kind)) continue;
              // Taken when the attack began: a target it has just defeated still counts as attacked.
              for (const next of state.neighbours) {
                if (ctx.alive(next)) ctx.hit(event.unit, next, { element: attacker.element, kind: 'fua', scaling: { ATK: piece.atk }, flat: piece.hp * ctx.unit(next).maxHp, name: '暴言・附加傷害' });
              }
            }
            for (const piece of trueShares) {
              if (!piece.kinds.includes(event.kind)) continue;
              for (const target of targets) {
                const damage = piece.share * (state.dealt[target] ?? 0);
                if (damage > 0) ctx.hit(event.unit, target, { kind: 'additional', element: attacker.element, baseOverride: damage, trueDamage: true, boost: 'none', name: '孤韻・真實傷害' });
              }
            }
            for (const piece of of('detonate')) {
              for (const target of targets) {
                const dot = pick(ctx, ctx.unit(target).statuses.filter((status) => status.dot && status.source >= 0));
                if (dot) detonateDotStatus(ctx, target, dot, piece.fraction);
              }
            }
            for (const piece of of('echo')) if ((piece.on === 'fua' && event.kind === 'fua') || (piece.on === 'skill' && event.kind === 'skill')) fictionGainEcho(ctx, 1);
          }
          state.inAttack = false;
          break;
        }
        case 'damage':
          if (state.inAttack && ctx.def(event.source).side === 'ally') state.dealt[event.target] = (state.dealt[event.target] ?? 0) + event.amount;
          // 狂斥: one Punchline per attack that dealt break damage.
          if (state.inAttack && !state.breakPaid && (event.kind === 'break' || event.kind === 'superBreak') && ctx.def(event.source).side === 'ally' && of('punchlines').some((piece) => piece.on === 'breakDamage')) {
            state.breakPaid = true;
            ctx.addPunchlines(1, event.source);
          }
          if (event.kind === 'dot' && ctx.def(event.target).side === 'enemy') {
            const tick = feverStacks.find((piece) => piece.on === 'dotTick');
            if (fever && tick) {
              state.dotStacks = Math.min(tick.max, state.dotStacks + 1);
              touchAllies(ctx);
            }
            for (const piece of dotHeals) {
              const lowest = livingAllies(ctx).sort((a, b) => ctx.unit(a).hp / ctx.unit(a).maxHp - ctx.unit(b).hp / ctx.unit(b).maxHp)[0];
              if (lowest !== undefined) {
                ctx.heal(lowest, lowest, {}, piece.heal * ctx.unit(lowest).maxHp);
                ctx.advance(lowest, piece.advance);
              }
            }
          }
          break;
        case 'beforeHit':
          // 即興 pays per DoT the dying enemy held: remember them before the hit that may kill it.
          if (paysPerDotHeld) for (const enemy of livingEnemies(ctx)) state.dots[enemy] = dotCount(ctx, enemy);
          break;
        case 'unitDown':
          if (ctx.def(event.unit).side !== 'enemy') break;
          for (const piece of of('punchlines')) if (piece.on === 'killWithDots') ctx.addPunchlines(piece.amount * (state.dots[event.unit] ?? 0), 0);
          if (fever) for (const piece of of('echo')) if (piece.on === 'killChance' && ctx.random() < (piece.chance ?? 0)) fictionGainEcho(ctx, 1);
          break;
        case 'ult':
          if (isAllyCharacter(ctx, event.unit) && fever) {
            const stack = feverStacks.find((piece) => piece.on === 'ult');
            if (stack) {
              state.ultStacks = Math.min(stack.max, state.ultStacks + 1);
              touchAllies(ctx);
            }
          }
          break;
        case 'elationSkill':
          for (const piece of of('elationVuln')) for (const target of event.targets) {
            if (ctx.alive(target)) ctx.apply(target, { id: JOY_STATUS, name: '享樂', kind: 'debuff', turns: piece.turns, stats: one('VULN', piece.value) }, event.unit);
          }
          break;
        case 'break':
          if (fever && isAllyCharacter(ctx, event.source)) for (const piece of of('breakAdvance')) ctx.advance(event.source, piece.value);
          break;
        case 'memospriteDisappear':
          if (fever) {
            for (const piece of of('memoGone')) {
              const master = ctx.masterOf(event.unit) ?? event.master;
              if (master >= 0 && ctx.alive(master)) ctx.advance(master, piece.advance);
            }
          }
          break;
        case 'abilityStart':
          if (fever && event.via === 'turn' && event.kind === 'skill' && isAllyCharacter(ctx, event.unit)) {
            for (const piece of of('skillHp')) {
              const unit = ctx.unit(event.unit);
              const base = piece.costOf === 'current' ? unit.hp : unit.maxHp;
              // Never lethal: the cost is skipped when it would take the unit down.
              if (base * piece.cost < unit.hp) ctx.consumeHp(event.unit, base * piece.cost, event.unit);
            }
          }
          break;
        case 'abilityEnd':
          if (fever && event.kind === 'skill' && isAllyCharacter(ctx, event.unit)) {
            for (const piece of of('skillHp')) ctx.heal(event.unit, event.unit, {}, piece.heal * ctx.unit(event.unit).maxHp);
          }
          break;
        default:
      }
    },
  };
}

/** The stacks live in module state, outside the stat cache: every ally re-reads its stats. */
function touchAllies(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'ally') ctx.touch(i);
}

/** Any ally unit that can attack (characters, summons, memosprites), but not an action-bar marker. */
function isAllySide(ctx: Ctx, unit: number): boolean {
  const def = ctx.def(unit);
  return def.side === 'ally' && !def.countdown;
}

/** "激活終結技": the ultimate is ready at once, read as Energy filled to the cap. */
function activateUltimate(ctx: Ctx, unit: number): void {
  if (unit < 0 || !ctx.alive(unit) || ctx.def(unit).maxEnergy <= 0) return;
  const amount = ctx.def(unit).maxEnergy - ctx.unit(unit).energy;
  if (amount <= 0) return;
  ctx.unit(unit).energy = ctx.def(unit).maxEnergy;
  ctx.touch(unit);
  ctx.emit({ type: 'energy', unit, amount, attempted: amount, reason: '激活終結技' });
}
