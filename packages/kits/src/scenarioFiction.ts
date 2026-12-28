import type { BattleState } from '../../engine/src/index.ts';
import type { Ctx, DamageKind, Module, Stats } from '../../engine/src/index.ts';
import { getEndgameBuffsForSeason, type EndgameBuff } from '../../data/src/index.ts';
import { adjacentFoes, detonateDots, hasEnergyGauge, modState } from './helpers.ts';
import { triggerAhaInstant } from './elation.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';
import { buffParam, fictionBuffs, pct, plainDesc, type FictionBuffs, type FictionOptions, type ScenarioContext } from './scenarioEndgame.ts';

/**
 * Pure Fiction (虛構敘事): the 戰意值 gauge, 戰意洶湧, and the theme's 戰意機制 / 戰熄潮平 / 戰意洶湧 rules.
 *
 * The gauge belongs to the mode (every theme shares the same unnamed base row of MazeBuff), the
 * mechanic to the theme (`…_BaseAddOn`, `…_BeforeFever`, `…_EnterFever`), and the texts are matched
 * by name plus verified description fragments. `matchFictionEffect` is the single place that maps a
 * text to a rule; `resolveFictionRules` says which number comes from where.
 */

export const FICTION_MODULE_ID = 'scenario:fiction';
export const BURST_STATUS_ID = 'scenario:burst';
export const DESPAIR_STATUS_ID = 'scenario:despair';
export const ECHO_STATUS_ID = 'scenario:echo';
/** Kit id of the 阿哈 action-bar marker (`ahaCountdownDef`). */
const AHA_KIT_ID = 'aha-instant';

interface BurstRule {
  max: number;
  /**
   * True damage per stack, as a fraction of the target's max HP. The text only says "根據【爆裂】層數
   * 對該目標造成真實傷害"; the row's single free parameter is read as that ratio (inferred).
   */
  perStackHp: number;
  /** Attack kinds of "我方施放…攻擊敵方目標時" that attach 【爆裂】. */
  kinds: readonly DamageKind[];
}

/** 戰熄潮平 variant "additional damage to every target of a follow-up attack / ultimate" (構事生意). */
interface AdditionalRule {
  kinds: readonly DamageKind[];
  /** Share of the attacker's ATK. */
  atk: number;
  /** Share of the target's max HP. */
  hp: number;
}

/** 戰熄潮平 variant "enemies lose Effect RES; those burdened with debuffs take more damage" (取象為文). */
interface DebuffsRule {
  res: number;
  needed: number;
  vuln: number;
}

export type FictionCalm =
  | ({ kind: 'burst' } & BurstRule)
  | ({ kind: 'additional' } & AdditionalRule)
  | ({ kind: 'debuffs' } & DebuffsRule)
  /** 回音 (虚境成章): a team-wide count that the fever entry consumes; its damage value is not in any table. */
  | { kind: 'echo'; threshold: number };

export interface FeverRule {
  /** Damage taken increase of every enemy while 戰意洶湧 lasts. */
  vuln: number;
  /** Energy restored to every ally on entering 戰意洶湧 (`overcap`: "可以超出目標的能量上限"). */
  energy?: { ratio: number; overcap: boolean };
  /**
   * Fraction of a triggered 【爆裂】 that adjacent targets also take while 戰意洶湧 lasts. The text
   * only says the trigger "對該目標及其相鄰目標造成真實傷害"; the third parameter is read as that
   * fraction (inferred).
   */
  spread?: number;
  /** 史詩集群: every ally's action advances by this fraction on entering 戰意洶湧. */
  advance?: number;
  /** 程式句法: enemies deal less damage while 戰意洶湧 lasts. */
  weaken?: number;
  /** 程式句法: enemy Speed up while 戰意洶湧 lasts. */
  enemySpd?: number;
  /** 程式句法: every DoT on every enemy fires at this fraction of a tick when 戰意洶湧 begins. */
  detonate?: number;
  /** 取象為文: a debuff applied during 戰意洶湧 adds a stack of 【沮喪】 (all-type RES −`res`) for `turns` turns, up to `max`. */
  despair?: { res: number; turns: number; max: number };
  /** 構事生意: the 戰熄潮平 additional damage is multiplied by (1 + bonus) and counts as follow-up attack damage. */
  calmBonus?: number;
  /** 虚事成理: on entering 戰意洶湧 Aha gets an extra turn counting a fixed `turn` Punchlines; the 阿哈 marker gains `speed` SPD while it lasts. */
  aha?: { turn: number; speed: number };
}

export type FictionMechanic =
  /** Gain per enemy hit by one of `kinds`. */
  | { kind: 'hit'; kinds: readonly DamageKind[]; gain: number }
  /** 程式句法: gain each time an enemy takes DoT damage. */
  | { kind: 'dot'; gain: number }
  /** 取象為文: gain per debuff an ally applies, at most `perEnemy` times per enemy. */
  | { kind: 'debuff'; gain: number; perEnemy: number }
  /** 虚事成理: gain each time the team gains Punchlines. */
  | { kind: 'punchline'; gain: number };

/** 恶语钝刀 (the 2.x stages): everything with a number in it; the rest of those stages is not modelled. */
export interface LegacyDotRule {
  dotVuln: number;
  weaken: number;
  advance: number;
}

export interface FictionRules {
  /** 戰意值 needed to enter 戰意洶湧 (base row parameter 1); 0 for the 2.x stages that have no gauge. */
  gaugeMax: number;
  /** 戰意值 per defeated enemy (base row parameter 3 × gauge max). */
  killGain: number;
  /** 戰潮復歸: gauge banked during 戰意洶湧 is returned on exit, up to this (base row parameter 2 × gauge max). */
  reflowCap: number;
  /** The theme's 戰意機制. */
  mechanic?: FictionMechanic;
  calm?: FictionCalm;
  fever?: FeverRule;
  /** 顯化: during 戰意洶湧, a Skill / follow-up attack on a target that holds 【爆裂】 triggers it. */
  manifestation?: boolean;
  /** 灵知: enemy Break DMG taken increase during 戰意洶湧. */
  loreBreakVuln?: number;
  /** 虚事成理: defeating an enemy grants this many Punchlines. */
  killPunchlines?: number;
  legacy?: LegacyDotRule;
  /** Action value one 戰意洶湧 lasts. Not in any crawled table; see `FictionOptions`. */
  feverDurationAv: number;
  /** Energy from defeating an enemy relative to ordinary battles. See `FictionOptions`. */
  killEnergyRatio: number;
  /** Clauses of the theme's rows that have no model (support note). */
  unmodelled: string[];
}

export type FictionRuleKind = 'mechanic' | 'burst' | 'fever' | 'manifestation' | 'lore' | 'additional' | 'debuffs' | 'echo';

interface Matched {
  kind: FictionRuleKind | 'unsupported';
  mechanic?: FictionMechanic;
  calm?: FictionCalm;
  fever?: FeverRule;
  unmodelled: string[];
}

interface FictionState {
  gauge: number;
  reflow: number;
  fever: boolean;
  feverEndAv: number;
  fevers: number;
  bursts: number;
  /** 【爆裂】 stacks per unit; statuses are wiped before `unitDown` arrives, so the count is kept here. */
  burst: Record<number, number>;
  /** 【回音】 stacks held by the team. */
  echo: number;
  /** 取象為文: debuff applications counted per enemy, for the per-enemy limit. */
  debuffHits: Record<number, number>;
  /** 【回音】 layers that trigger a consumption during 戰意洶湧; 0 in themes without 回音. */
  echoThreshold: number;
  /** 【沮喪】 layers per debuff and the cap; a season's extra effect may raise both (触技). */
  despairStacks: number;
  despairMax: number;
  /** Copies of the rules' gauge numbers, for readouts that have no access to the rules object. */
  gaugeMax: number;
  reflowCap: number;
}

const MECHANIC_GAIN = '攻击敌方目标后，每击中1个敌方目标，使我方额外积累';
const BURST_TEXT = '攻击敌方目标时，为目标附上【爆裂】，最多叠加';
const BURST_TAIL = '目标的回合开始或被任意单位消灭时，根据【爆裂】层数对该目标造成真实伤害';
const FEVER_OVERCAP = '该效果恢复的能量可以超出目标的能量上限';
const FEVER_SPREAD = '且触发【爆裂】时会对该目标及其相邻目标造成真实伤害';
const MANIFESTATION_TEXT = '「战意汹涌」期间，我方对处于【爆裂】的敌方目标施放战技或发动追加攻击后可以直接触发【爆裂】';
const LORE_TEXT = '「战意汹涌」期间，敌方目标受到的击破伤害提高30%';

/** Opening words of "我方施放…攻擊敵方目標" and the attack kinds they name. */
const ATTACK_KINDS: readonly (readonly [prefix: string, readonly DamageKind[]])[] = [
  ['我方施放普攻或终结技', ['basic', 'ult']],
  ['我方施放战技', ['skill']],
  ['我方施放终结技', ['ult']],
  ['我方目标施放追加攻击', ['fua']],
];

/** Attack kinds named by a "我方施放…攻擊敵方目標…" text, or undefined when it names no supported kind. */
function attackKinds(desc: string): readonly DamageKind[] | undefined {
  const at = desc.indexOf('攻击敌方目标');
  if (at < 0) return undefined;
  const head = desc.slice(0, at);
  return ATTACK_KINDS.find(([prefix]) => head === prefix)?.[1];
}

/** The theme family (the four-digit code in the binding keys, e.g. `2310`) of a season's buff rows. */
function familyOf(buffs: FictionBuffs): string | undefined {
  const key = buffs.mechanic?.bindingKey ?? buffs.calm?.bindingKey ?? buffs.fever?.bindingKey ?? '';
  return /_(\d{4})_(?:BaseAddOn|BeforeFever|EnterFever)$/.exec(key)?.[1];
}

function matchMechanic(desc: string, buffs: FictionBuffs): Matched | undefined {
  const gain = buffParam(buffs.mechanic, 0);
  if (gain === undefined) return undefined;
  if (desc.startsWith('敌方目标每次受到持续伤害后') && desc.includes(`额外积累${gain}点「战意值」`)) return { kind: 'mechanic', mechanic: { kind: 'dot', gain }, unmodelled: [] };
  const perEnemy = buffParam(buffs.mechanic, 1);
  if (desc.startsWith('我方目标为敌方目标施加负面效果时') && desc.includes(`额外累积${gain}点「战意值」`) && perEnemy !== undefined && perEnemy > 0 && desc.includes(`该效果每个敌方目标最多触发${perEnemy}次`)) {
    return { kind: 'mechanic', mechanic: { kind: 'debuff', gain, perEnemy }, unmodelled: [] };
  }
  if (desc.startsWith('每次获得笑点时') && desc.includes(`使我方额外积累${gain}点「战意值」`)) return { kind: 'mechanic', mechanic: { kind: 'punchline', gain }, unmodelled: [] };
  const kinds = attackKinds(desc);
  if (desc.includes(MECHANIC_GAIN) && kinds && desc.includes(`额外积累${gain}点「战意值」`)) return { kind: 'mechanic', mechanic: { kind: 'hit', kinds, gain }, unmodelled: [] };
  return undefined;
}

function matchCalm(desc: string, family: string | undefined, buffs: FictionBuffs): Matched | undefined {
  const at = (index: number): number | undefined => buffParam(buffs.calm, index);
  switch (family) {
    case '2110': {
      const max = at(0);
      const perStackHp = at(1);
      const kinds = attackKinds(desc);
      if (desc.includes(BURST_TEXT) && desc.includes(BURST_TAIL) && max !== undefined && perStackHp !== undefined && kinds && desc.includes(`${BURST_TEXT}${max}层`)) {
        return { kind: 'burst', calm: { kind: 'burst', max, perStackHp, kinds }, unmodelled: [] };
      }
      return undefined;
    }
    case '2310': {
      const atk = at(0);
      const hp = at(1);
      if (atk !== undefined && hp !== undefined && desc.startsWith('我方目标施放追加攻击或终结技后，对每个被攻击的敌方目标造成攻击者') && desc.includes(`造成攻击者${pct(atk)}攻击力+${pct(hp)}生命上限的附加伤害`)) {
        return { kind: 'additional', calm: { kind: 'additional', kinds: ['fua', 'ult'], atk, hp }, unmodelled: [] };
      }
      return undefined;
    }
    case '2260': {
      const res = at(0);
      const vuln = at(1);
      const needed = at(2);
      if (res !== undefined && vuln !== undefined && needed !== undefined && desc.startsWith('敌方目标的效果抵抗降低') && desc.includes(`敌方目标的效果抵抗降低${pct(res)}`) && desc.includes(`陷入大于等于${needed}个负面效果的敌方目标受到的伤害提高${pct(vuln)}`)) {
        return { kind: 'debuffs', calm: { kind: 'debuffs', res, needed, vuln }, unmodelled: [] };
      }
      return undefined;
    }
    case '2060':
      // The 回音 damage ("固定數值的傷害") has no value in any crawled table: only the count is kept.
      return desc.includes('敌方目标被任意单位消灭后，为我方全体附上1层【回音】')
        ? { kind: 'echo', calm: { kind: 'echo', threshold: buffParam(buffs.fever, 0) ?? 0 }, unmodelled: ['每層【回音】造成的固定數值傷害（數值不在設定表中）'] }
        : undefined;
    default:
      return undefined;
  }
}

function matchFever(desc: string, family: string | undefined, buffs: FictionBuffs): Matched | undefined {
  const at = (index: number): number | undefined => buffParam(buffs.fever, index);
  switch (family) {
    case '2110': {
      const energy = at(0);
      const vuln = at(1);
      const spread = at(2);
      if (desc.includes(FEVER_OVERCAP) && desc.includes(FEVER_SPREAD) && energy !== undefined && vuln !== undefined && spread !== undefined && desc.includes(`恢复${pct(energy)}能量`) && desc.includes(`受到的伤害提高${pct(vuln)}`)) {
        return { kind: 'fever', fever: { vuln, energy: { ratio: energy, overcap: true }, spread }, unmodelled: [] };
      }
      return undefined;
    }
    case '2310': {
      const energy = at(0);
      const vuln = at(1);
      const bonus = at(2);
      if (energy !== undefined && vuln !== undefined && bonus !== undefined && desc.includes(`恢复${pct(energy)}能量`) && desc.includes(`受到的伤害提高${pct(vuln)}`) && desc.includes(`造成的附加伤害提高${pct(bonus)}`)) {
        return { kind: 'fever', fever: { vuln, energy: { ratio: energy, overcap: false }, calmBonus: bonus }, unmodelled: [] };
      }
      return undefined;
    }
    case '2260': {
      const vuln = at(1);
      const res = at(2);
      const turns = at(3);
      const max = at(4);
      if (vuln !== undefined && res !== undefined && turns !== undefined && max !== undefined && desc.includes(`受到的伤害提高${pct(vuln)}`) && desc.includes(`陷入1层【沮丧】效果，全属性抗性降低${pct(res)}，持续${turns}回合，该效果最多加${max}层`)) {
        return { kind: 'fever', fever: { vuln, despair: { res, turns, max } }, unmodelled: ['進入時「敵方目標每陷入 1 個負面效果，對其造成 1 次固定數值的傷害」（數值不在設定表中）'] };
      }
      return undefined;
    }
    case '2060': {
      const threshold = at(0);
      const vuln = at(2);
      if (threshold !== undefined && vuln !== undefined && desc.includes(`当【回音】叠加至${threshold}层或以上时`) && desc.includes(`受到的伤害提高${pct(vuln)}`)) {
        return { kind: 'fever', fever: { vuln }, unmodelled: ['消耗【回音】時每層造成的固定數值傷害（數值不在設定表中）'] };
      }
      return undefined;
    }
    case '2010': {
      const advance = at(0);
      const vuln = at(1);
      if (advance !== undefined && vuln !== undefined && desc.includes(`行动提前${pct(advance)}`) && desc.includes(`受到的伤害提高${pct(vuln)}`)) {
        return { kind: 'fever', fever: { vuln, advance }, unmodelled: ['施放戰技後對相鄰目標造成的固定數值傷害（數值不在設定表中）'] };
      }
      return undefined;
    }
    case '2160': {
      const detonate = at(0);
      const vuln = at(1);
      const weaken = at(2);
      const enemySpd = at(3);
      if (detonate !== undefined && vuln !== undefined && weaken !== undefined && enemySpd !== undefined && desc.includes(`受到的伤害提高${pct(vuln)}`) && desc.includes(`造成的伤害降低${pct(weaken)}`) && desc.includes(`速度提高${pct(enemySpd)}`)) {
        return { kind: 'fever', fever: { vuln, weaken, enemySpd, detonate }, unmodelled: ['【迷音】特殊風化（數值不在設定表中）'] };
      }
      return undefined;
    }
    case '2210': {
      const turn = at(0);
      const vuln = at(2);
      const speed = at(3);
      if (turn !== undefined && vuln !== undefined && speed !== undefined && desc.includes(`受到的伤害提高${pct(vuln)}`) && desc.includes(`阿哈时刻的速度提升${speed}点`)) {
        return { kind: 'fever', fever: { vuln, aha: { turn, speed } }, unmodelled: ['額外回合中歡愉技傷害為原傷害的 50%（歡愉技未建模）'] };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The rule an effect text describes, with its numbers from the theme's buff rows. Returns
 * undefined when the text is not a Pure Fiction rule, and `kind: 'unsupported'` when it is one
 * (a 戰意機制 / 戰熄潮平 / 戰意洶湧 rule) whose variant is not modelled.
 */
export function matchFictionEffect(effect: ScenarioEffectEntry, buffs: FictionBuffs): Matched | undefined {
  const desc = plainDesc(effect.desc);
  const name = plainDesc(effect.name).trim();
  const family = familyOf(buffs);
  if (name === '战熄潮平') return matchCalm(desc, family, buffs) ?? { kind: 'unsupported', unmodelled: [] };
  if (name === '战意汹涌') return matchFever(desc, family, buffs) ?? { kind: 'unsupported', unmodelled: [] };
  if (name === '显化') return desc.includes(MANIFESTATION_TEXT) ? { kind: 'manifestation', unmodelled: [] } : { kind: 'unsupported', unmodelled: [] };
  if (name === '灵知') return desc.includes(LORE_TEXT) ? { kind: 'lore', unmodelled: ['持有【爆裂】的目標被消滅時對相鄰目標的 10 點無視弱點削韌'] } : { kind: 'unsupported', unmodelled: [] };
  if (name === '神智') return { kind: 'unsupported', unmodelled: [] };
  if (desc.includes('「战意值」')) return matchMechanic(desc, buffs) ?? { kind: 'unsupported', unmodelled: [] };
  return undefined;
}

/** 恶语钝刀 of the 2.x stages, when the season's rows carry it. */
function legacyDotRule(ctx?: ScenarioContext): LegacyDotRule | undefined {
  if (!ctx?.seasonId && !ctx?.stageId) return undefined;
  const buff: EndgameBuff | undefined = getEndgameBuffsForSeason('fiction', ctx.seasonId ?? ctx.stageId).find((entry) => entry.id === 3031002);
  const desc = plainDesc(buff?.desc ?? '');
  const text = '敌方目标受到的持续伤害提高#1[i]%。受到持续伤害的敌方目标造成的伤害降低#2[i]%，被攻击后行动提前#3[i]%';
  const params = buff?.params ?? [];
  if (!buff || desc.replace(/。$/, '') !== text || params.length < 3 || !params.every((value) => typeof value === 'number' && Number.isFinite(value))) return undefined;
  return { dotVuln: params[0], weaken: params[1], advance: params[2] };
}

/** The Pure Fiction rules the selected effects describe, or undefined when none of them is modelled. */
export function resolveFictionRules(effects: readonly ScenarioEffectEntry[], ctx?: ScenarioContext): FictionRules | undefined {
  const options: FictionOptions = ctx?.fiction ?? {};
  const buffs = fictionBuffs(ctx);
  const base = buffs.base?.params ?? [];
  // Base row, identical for every theme: [gauge max, 戰潮復歸 cap ratio, kill gain ratio, ?, ?, score per kill].
  // Positions 1–3 agree with community write-ups (gauge of 100, 戰潮復歸 capped at 30, 3 per kill);
  // positions 4–5 have no confirmed meaning and are not used.
  const gaugeMax = base[0] > 0 ? base[0] : 100;
  const rules: FictionRules = {
    gaugeMax,
    killGain: base[2] > 0 ? base[2] * gaugeMax : 3,
    reflowCap: base[1] > 0 ? base[1] * gaugeMax : 30,
    feverDurationAv: options.feverDurationAv ?? 100,
    killEnergyRatio: options.killEnergyRatio ?? 0.5,
    unmodelled: [],
  };
  let matched = false;
  for (const effect of effects) {
    const desc = plainDesc(effect.desc);
    const found = matchFictionEffect(effect, buffs);
    if (!found || found.kind === 'unsupported') {
      // A 戰熄潮平 of another variant may still carry a number the text states by itself.
      if (plainDesc(effect.name).trim() === '战熄潮平' && found?.kind === 'unsupported') {
        const killPunchlines = buffParam(buffs.calm, 2);
        if (killPunchlines !== undefined && desc.includes(`敌方目标被任意目标消灭时，获得${killPunchlines}笑点`)) rules.killPunchlines = killPunchlines;
        if (desc.includes('关卡拥有特殊的欢愉技')) rules.unmodelled.push('關卡的特殊歡愉技（進入阿哈時刻的 N 次虛數屬性歡愉傷害未建模）');
      }
      continue;
    }
    matched = true;
    if (found.mechanic) rules.mechanic = found.mechanic;
    if (found.calm) rules.calm = found.calm;
    if (found.fever) rules.fever = { ...rules.fever, ...found.fever };
    if (found.kind === 'manifestation') rules.manifestation = true;
    if (found.kind === 'lore') rules.loreBreakVuln = 0.3;
    rules.unmodelled.push(...found.unmodelled);
  }
  if (!matched) {
    const legacy = legacyDotRule(ctx);
    if (!legacy) return undefined;
    rules.legacy = legacy;
    rules.gaugeMax = 0;
    rules.killGain = 0;
    rules.reflowCap = 0;
    return rules;
  }
  return rules;
}

/** The modelled rule an effect text maps to ('unsupported' for a Pure Fiction text of another variant), for the support report. */
export function fictionRuleOf(effect: ScenarioEffectEntry, ctx?: ScenarioContext): FictionRuleKind | 'unsupported' | undefined {
  return matchFictionEffect(effect, fictionBuffs(ctx))?.kind;
}

const ATTACK_LABEL: Record<string, string> = { 'basic+ult': '普攻或終結技', ult: '終結技', skill: '戰技', fua: '追加攻擊' };
const label = (kinds: readonly DamageKind[]): string => ATTACK_LABEL[kinds.join('+')] ?? kinds.join('／');

function mechanicText(mechanic: FictionMechanic): string {
  switch (mechanic.kind) {
    case 'hit': return `${label(mechanic.kinds)}每命中 1 個敵方目標獲得 ${mechanic.gain} 點戰意值`;
    case 'dot': return `敵方目標每次受到持續傷害後獲得 ${mechanic.gain} 點戰意值`;
    case 'debuff': return `我方為敵方目標施加負面效果時獲得 ${mechanic.gain} 點戰意值（每個敵方目標最多觸發 ${mechanic.perEnemy} 次）`;
    case 'punchline': return `每次獲得笑點時獲得 ${mechanic.gain} 點戰意值`;
  }
}

function calmText(calm: FictionCalm): string {
  switch (calm.kind) {
    case 'burst': return `${label(calm.kinds)}命中敵方目標時附上【爆裂】（最多 ${calm.max} 層）；目標回合開始或被消滅時，每層造成其生命上限 ${pct(calm.perStackHp)} 的真實傷害（文本僅寫「依據層數造成真實傷害」，比例為推定）`;
    case 'additional': return `我方施放${label(calm.kinds)}後，對每個被攻擊的敵方目標造成攻擊者攻擊力 ${pct(calm.atk)}＋目標生命上限 ${pct(calm.hp)} 的附加傷害`;
    case 'debuffs': return `敵方目標效果抵抗降低 ${pct(calm.res)}；陷入 ${calm.needed} 個以上負面效果的敵方目標受到的傷害提高 ${pct(calm.vuln)}`;
    case 'echo': return `敵方目標被消滅後我方全體獲得 1 層【回音】（層數已記錄；戰意洶湧期間額外 +1，疊至 ${calm.threshold} 層時消耗）`;
  }
}

function feverText(fever: FeverRule): string {
  const parts = [`期間敵方受到的傷害提高 ${pct(fever.vuln)}`];
  if (fever.energy) parts.push(`進入時我方全體恢復 ${pct(fever.energy.ratio)} 能量${fever.energy.overcap ? '（可超出上限）' : ''}`);
  if (fever.spread !== undefined) parts.push(`【爆裂】觸發時波及相鄰目標（承受 ${pct(fever.spread)}，比例為推定）`);
  if (fever.advance !== undefined) parts.push(`進入時我方全體行動提前 ${pct(fever.advance)}`);
  if (fever.weaken !== undefined) parts.push(`敵方造成的傷害降低 ${pct(fever.weaken)}`);
  if (fever.enemySpd !== undefined) parts.push(`敵方速度提高 ${pct(fever.enemySpd)}`);
  if (fever.detonate !== undefined) parts.push(`進入時敵方全體當前承受的持續傷害立即產生原傷害 ${pct(fever.detonate)} 的傷害`);
  if (fever.despair) parts.push(`期間敵方陷入負面效果時獲得 1 層【沮喪】（全屬性抗性 −${pct(fever.despair.res)}，持續 ${fever.despair.turns} 回合，最多 ${fever.despair.max} 層）`);
  if (fever.calmBonus !== undefined) parts.push(`戰熄潮平的附加傷害提高 ${pct(fever.calmBonus)}，並視為追加攻擊傷害`);
  if (fever.aha) parts.push(`進入時使阿哈立即獲得 1 個固定計入 ${fever.aha.turn} 笑點的額外回合（不消耗笑點），期間阿哈時刻速度提升 ${fever.aha.speed} 點`);
  return parts.join('；');
}

/** How much of a Pure Fiction effect is modelled; undefined when the text is not one of the mode's rules. */
export function fictionEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo | undefined {
  const name = plainDesc(effect.name).trim();
  const matched = matchFictionEffect(effect, fictionBuffs(ctx));
  if (!matched) {
    if (ctx?.mode !== 'fiction') return undefined;
    return { status: 'none', label: '未建模', note: name === '神智' ? '「神智」的戰技生命值消耗與回復尚未建模。' : '此虛構敘事機制尚未建模。' };
  }
  const rules = resolveFictionRules([effect], ctx);
  const kind = matched.kind;
  if (kind === 'unsupported' || !rules) return { status: 'none', label: '未建模', note: '此虛構敘事機制的這個變體尚未建模。' };
  const gauge = `戰意值上限 ${rules.gaugeMax.toFixed(0)}，擊敗敵人 +${rules.killGain.toFixed(0)}；充滿後進入「戰意洶湧」，持續 ${rules.feverDurationAv} 行動值（官方僅寫「一定行動值」，預設值可覆寫），結束時返還戰潮復歸（上限 ${rules.reflowCap.toFixed(0)}）`;
  const report = (done: string, missing: string[]): ScenarioEffectSupportInfo => {
    const full = missing.length === 0;
    return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done}。${missing.length ? `尚未建模：${missing.join('；')}。` : ''}` };
  };
  const unmodelledVariant = (): ScenarioEffectSupportInfo => ({ status: 'none', label: '未建模', note: '此虛構敘事機制的這個變體尚未建模。' });
  switch (kind) {
    case 'mechanic':
      return rules.mechanic ? report(`${mechanicText(rules.mechanic)}；${gauge}`, []) : unmodelledVariant();
    case 'burst':
    case 'additional':
    case 'debuffs':
      return matched.calm ? report(calmText(matched.calm), []) : unmodelledVariant();
    case 'echo':
      return matched.calm ? report(calmText(matched.calm), matched.unmodelled) : unmodelledVariant();
    case 'fever':
      return matched.fever ? report(feverText(matched.fever), matched.unmodelled) : unmodelledVariant();
    case 'manifestation':
      return report('「戰意洶湧」期間，我方對持有【爆裂】的敵方目標施放戰技或追加攻擊後立即觸發【爆裂】。', []);
    case 'lore':
      return report('「戰意洶湧」期間敵方受到的擊破傷害 +30%。', matched.unmodelled);
    default:
      return unmodelledVariant();
  }
}

const cache = new WeakMap<BattleState, FictionState>();

/** The shared gauge state. Battles are cloned by state, so the state object is looked up per battle. */
export function fictionState(ctx: Ctx): FictionState {
  let state = cache.get(ctx.st);
  if (!state) {
    state = modState<FictionState>(ctx, 0, FICTION_MODULE_ID);
    cache.set(ctx.st, state);
  }
  return state;
}

/** The module's state for the UI: undefined when the battle has no Pure Fiction rules. */
export function fictionGauges(ctx: Ctx): FictionState | undefined {
  return ctx.def(0).modules?.some((module) => module.id === FICTION_MODULE_ID) ? fictionState(ctx) : undefined;
}

/** Number of negative statuses (debuff / DoT / control) on `unit`. */
function debuffCount(ctx: Ctx, unit: number): number {
  return ctx.unit(unit).statuses.filter((status) => status.kind === 'debuff' || status.kind === 'dot' || status.kind === 'control').length;
}

function enterFever(ctx: Ctx, rules: FictionRules, state: FictionState): void {
  state.fever = true;
  state.fevers += 1;
  state.reflow = 0;
  state.feverEndAv = ctx.st.totalAv + rules.feverDurationAv;
  ctx.note(`【戰意洶湧】開始（記錄為持續 ${rules.feverDurationAv} 行動值）`);
  const fever = rules.fever;
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side !== 'ally' || def.summon || def.countdown || !ctx.alive(i)) continue;
    if (fever?.energy && hasEnergyGauge(def)) {
      const amount = fever.energy.ratio * def.maxEnergy;
      if (fever.energy.overcap) {
        // The rule's own wording lets this restore exceed the Energy cap, so it bypasses `restoreEnergy`.
        ctx.unit(i).energy += amount;
        ctx.touch(i);
        ctx.emit({ type: 'energy', unit: i, amount, attempted: amount, reason: '戰意洶湧' });
      } else ctx.restoreEnergy(i, amount, '戰意洶湧');
    }
    if (fever?.advance !== undefined) ctx.advance(i, fever.advance);
  }
  if (fever?.detonate !== undefined) {
    for (const enemy of ctx.enemiesOf(0)) detonateDots(ctx, enemy, fever.detonate);
    ctx.note(`【戰意洶湧】敵方全體當前承受的持續傷害立即產生 ${pct(fever.detonate)} 的傷害`);
  }
  if (rules.calm?.kind === 'echo' && state.echo > 0) {
    // Each layer would deal fixed damage to a random enemy; the value is not in any crawled table.
    ctx.note(`【回音】消耗 ${state.echo} 層（每層的固定數值傷害未建模，未計入）`);
    state.echo = 0;
    ctx.signal(0, 'fiction:echoConsumed');
  }
  if (fever?.aha && teamHasElation(ctx)) {
    triggerAhaInstant(ctx, { fixedPunchlines: fever.aha.turn, consumePunchlines: false, extraTurn: true });
    ctx.note(`【戰意洶湧】阿哈立即獲得 1 個固定計入 ${fever.aha.turn} 笑點的額外回合`);
  }
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') ctx.touch(i);
  // The season's extra effects (scenarioFictionExtras) hang on these signals.
  ctx.signal(0, 'fiction:feverEnter');
}

function exitFever(ctx: Ctx, rules: FictionRules, state: FictionState): void {
  state.fever = false;
  state.gauge = state.reflow;
  state.reflow = 0;
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy' || ctx.def(i).kit.id === AHA_KIT_ID) ctx.touch(i);
  ctx.note(`【戰意洶湧】結束，返回「戰熄潮平」（戰潮復歸返還 ${state.gauge.toFixed(0)} 點戰意值）`);
  ctx.signal(0, 'fiction:feverExit');
  if (state.gauge >= rules.gaugeMax) enterFever(ctx, rules, state);
}

function addGauge(ctx: Ctx, rules: FictionRules, state: FictionState, amount: number, why: string): void {
  if (rules.gaugeMax <= 0) return;
  if (state.fever) {
    const before = state.reflow;
    state.reflow = Math.min(rules.reflowCap, state.reflow + amount);
    if (state.reflow > before) ctx.note(`【戰潮復歸】+${(state.reflow - before).toFixed(0)}（${why}）→ ${state.reflow.toFixed(0)}/${rules.reflowCap.toFixed(0)}`);
    return;
  }
  const before = state.gauge;
  state.gauge = Math.min(rules.gaugeMax, state.gauge + amount);
  if (state.gauge > before) ctx.note(`【戰意值】+${(state.gauge - before).toFixed(0)}（${why}）→ ${state.gauge.toFixed(0)}/${rules.gaugeMax.toFixed(0)}`);
  if (state.gauge >= rules.gaugeMax) enterFever(ctx, rules, state);
}

/** 【回音】: a layer for the team; the fever phase consumes them once the threshold is reached. */
export function fictionGainEcho(ctx: Ctx, amount: number): void {
  // Only the theme module knows the theme; without it (the 2.x stages) there is no 回音 to gain.
  if (ctx.def(0).modules?.some((module) => module.id === FICTION_MODULE_ID) !== true) return;
  const state = fictionState(ctx);
  if (!(state.echoThreshold > 0)) return;
  state.echo += amount;
  for (const ally of ctx.teamTargetsOf(0)) ctx.apply(ally, { id: ECHO_STATUS_ID, name: '回音', kind: 'buff', maxStacks: 99, durationLabel: '戰熄潮平' }, -1);
  if (state.fever && state.echo >= state.echoThreshold) {
    ctx.note(`【回音】疊至 ${state.echo} 層，消耗全部【回音】（每層的固定數值傷害未建模，未計入）`);
    state.echo = 0;
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, ECHO_STATUS_ID);
    ctx.signal(0, 'fiction:echoConsumed');
  }
}

function addBurst(ctx: Ctx, rule: BurstRule, state: FictionState, target: number): void {
  state.burst[target] = Math.min(rule.max, (state.burst[target] ?? 0) + 1);
  ctx.apply(target, { id: BURST_STATUS_ID, name: '爆裂', kind: 'debuff', maxStacks: rule.max, durationLabel: '戰熄潮平' }, -1);
}

/** 【爆裂】 goes off on `target`: true damage by its stacks, spread to adjacent enemies during 戰意洶湧. */
function triggerBurst(ctx: Ctx, rules: FictionRules, state: FictionState, target: number, why: string): void {
  if (rules.calm?.kind !== 'burst') return;
  const rule = rules.calm;
  const stacks = state.burst[target] ?? 0;
  if (stacks <= 0) return;
  delete state.burst[target];
  ctx.removeStatus(target, BURST_STATUS_ID);
  state.bursts += 1;
  const damage = stacks * rule.perStackHp * ctx.unit(target).maxHp;
  const dealt = ctx.environmentHit(target, damage, { name: '爆裂' });
  ctx.note(`【爆裂】${ctx.def(target).name} ${why}，${stacks} 層 → 真實傷害 ${Math.round(dealt)}`);
  if (state.fever && rules.fever?.spread !== undefined) {
    for (const next of adjacentFoes(ctx, 0, target)) {
      if (ctx.alive(next)) ctx.environmentHit(next, damage * rules.fever.spread, { name: '爆裂・波及' });
    }
  }
}

/** True while a living ally can cast an Elation Skill (an Aha extra turn has an actor). */
function teamHasElation(ctx: Ctx): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally' && ctx.alive(i) && ctx.def(i).kit.elationSkill) return true;
  }
  return false;
}

/** The 戰熄潮平 additional damage of 構事生意: ATK share + target max-HP share per attacked enemy. */
function additionalDamage(ctx: Ctx, rules: FictionRules, state: FictionState, unit: number, targets: readonly number[]): void {
  const calm = rules.calm;
  if (calm?.kind !== 'additional') return;
  const duringFever = state.fever && rules.fever?.calmBonus !== undefined;
  for (const target of targets) {
    if (!ctx.alive(target)) continue;
    ctx.hit(unit, target, {
      element: ctx.def(unit).element,
      kind: duringFever ? 'fua' : 'additional',
      scaling: { ATK: calm.atk },
      flat: calm.hp * ctx.unit(target).maxHp,
      finalDmg: duringFever ? rules.fever?.calmBonus : undefined,
      name: '戰熄潮平・附加傷害',
    });
  }
}

export function buildFictionModule(rules: FictionRules): Module {
  const despair = rules.fever?.despair;
  const despairSpec = despair ? { id: DESPAIR_STATUS_ID, name: '沮喪', kind: 'debuff' as const, maxStacks: despair.max, turns: despair.turns, stats: { RES: -despair.res } } : undefined;
  return {
    id: FICTION_MODULE_ID,
    name: '虛構敘事・戰意值',
    createState: (): FictionState => ({
      gauge: 0, reflow: 0, fever: false, feverEndAv: 0, fevers: 0, bursts: 0, burst: {}, echo: 0, debuffHits: {},
      echoThreshold: rules.calm?.kind === 'echo' ? rules.calm.threshold : 0,
      despairStacks: 1, despairMax: rules.fever?.despair?.max ?? 0,
      gaugeMax: rules.gaugeMax, reflowCap: rules.reflowCap,
    }),
    stats: (ctx, self): Stats | undefined => {
      const def = ctx.def(self);
      const state = fictionState(ctx);
      const out: Stats = {};
      if (def.side === 'enemy') {
        if (rules.calm?.kind === 'debuffs') {
          out.EFFECT_RES = (out.EFFECT_RES ?? 0) - rules.calm.res;
          if (debuffCount(ctx, self) >= rules.calm.needed) out.VULN = (out.VULN ?? 0) + rules.calm.vuln;
        }
        if (state.fever) {
          if (rules.fever) out.VULN = (out.VULN ?? 0) + rules.fever.vuln;
          if (rules.fever?.weaken !== undefined) out.WEAKEN = (out.WEAKEN ?? 0) + rules.fever.weaken;
          if (rules.fever?.enemySpd !== undefined) out.SPD_P = (out.SPD_P ?? 0) + rules.fever.enemySpd;
          if (rules.loreBreakVuln) out.BREAK_VULN = rules.loreBreakVuln;
        }
        if (rules.legacy) {
          out.DOT_VULN = (out.DOT_VULN ?? 0) + rules.legacy.dotVuln;
          if (ctx.unit(self).statuses.some((status) => status.dot)) out.WEAKEN = (out.WEAKEN ?? 0) + rules.legacy.weaken;
        }
      } else if (state.fever && rules.fever?.aha && def.kit.id === AHA_KIT_ID) {
        out.SPD_C = rules.fever.aha.speed;
      }
      return Object.keys(out).length ? out : undefined;
    },
    energyGain: (_ctx, _self, base, reason) => (reason === '擊敗敵人' ? base * rules.killEnergyRatio : base),
    on: (event, ctx, self) => {
      // Attached to every unit for the stat / Energy hooks; the shared gauge resolves once, through unit 0.
      if (self !== 0) return;
      const state = fictionState(ctx);
      // Action value only advances between turns, so the first event of a turn is where the clock is checked.
      if (state.fever && ctx.st.totalAv >= state.feverEndAv) exitFever(ctx, rules, state);
      switch (event.type) {
        case 'beforeAttack': {
          const kind = event.kind;
          const calm = rules.calm;
          if (calm?.kind === 'burst' && kind && ctx.def(event.unit).side === 'ally' && calm.kinds.includes(kind)) {
            for (const target of event.targets) addBurst(ctx, calm, state, target);
          }
          break;
        }
        case 'afterAttack': {
          if (ctx.def(event.unit).side !== 'ally') break;
          const mechanic = rules.mechanic;
          if (mechanic?.kind === 'hit' && mechanic.kinds.includes(event.kind) && event.targets.length > 0) {
            addGauge(ctx, rules, state, mechanic.gain * event.targets.length, `${ctx.def(event.unit).name}命中 ${event.targets.length} 個敵方目標`);
          }
          if (rules.calm?.kind === 'additional' && rules.calm.kinds.includes(event.kind)) additionalDamage(ctx, rules, state, event.unit, event.targets);
          if (rules.manifestation && state.fever && (event.kind === 'skill' || event.kind === 'fua')) {
            for (const target of [...event.targets]) triggerBurst(ctx, rules, state, target, '被戰技／追加攻擊命中');
          }
          if (rules.legacy) {
            // 恶语钝刀: an enemy that suffers a DoT is pulled forward after being attacked.
            for (const target of event.targets) if (ctx.alive(target) && ctx.def(target).side === 'enemy' && ctx.unit(target).statuses.some((status) => status.dot)) ctx.advance(target, rules.legacy.advance);
          }
          break;
        }
        case 'statusApplied': {
          if (ctx.def(event.target).side !== 'enemy' || event.source < 0 || ctx.def(event.source).side !== 'ally') break;
          if (event.id === DESPAIR_STATUS_ID) break;
          const status = ctx.status(event.target, event.id);
          if (!status || status.kind === 'buff') break;
          if (rules.mechanic?.kind === 'debuff') {
            const hits = (state.debuffHits[event.target] ?? 0) + 1;
            state.debuffHits[event.target] = hits;
            if (hits <= rules.mechanic.perEnemy) addGauge(ctx, rules, state, rules.mechanic.gain, `施加負面效果 ${event.target}`);
          }
          if (state.fever && despairSpec) {
            const spec = { ...despairSpec, maxStacks: state.despairMax || despairSpec.maxStacks };
            for (let k = 0; k < state.despairStacks; k++) ctx.apply(event.target, spec, -1);
          }
          break;
        }
        case 'damage':
          if (event.kind === 'dot' && ctx.def(event.target).side === 'enemy' && rules.mechanic?.kind === 'dot') addGauge(ctx, rules, state, rules.mechanic.gain, '敵方受到持續傷害');
          break;
        case 'punchlineGain':
          if (rules.mechanic?.kind === 'punchline') addGauge(ctx, rules, state, rules.mechanic.gain, '獲得笑點');
          break;
        case 'turnStart':
          if (ctx.def(event.unit).side === 'enemy') triggerBurst(ctx, rules, state, event.unit, '回合開始');
          break;
        case 'unitDown': {
          if (ctx.def(event.unit).side !== 'enemy') break;
          addGauge(ctx, rules, state, rules.killGain, `擊敗 ${ctx.def(event.unit).name}`);
          triggerBurst(ctx, rules, state, event.unit, '被消滅');
          fictionGainEcho(ctx, state.fever ? 2 : 1);
          if (rules.killPunchlines !== undefined) ctx.addPunchlines(rules.killPunchlines, 0);
          delete state.debuffHits[event.unit];
          break;
        }
        default:
      }
    },
  };
}
