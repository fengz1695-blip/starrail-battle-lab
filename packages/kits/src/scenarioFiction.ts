import type { BattleState } from '../../engine/src/index.ts';
import type { Ctx, DamageKind, Module, Stats } from '../../engine/src/index.ts';
import { adjacentFoes, modState } from './helpers.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';
import { buffParam, fictionBuffs, pct, type FictionBuffs, type FictionOptions, type ScenarioContext } from './scenarioEndgame.ts';

/**
 * Pure Fiction (虛構敘事): the 戰意值 gauge, 戰意洶湧, and the theme's 戰意機制 / 戰熄潮平 / 戰意洶湧 rules.
 *
 * The gauge belongs to the mode (every theme shares the same unnamed base row of MazeBuff), the
 * mechanic to the theme (`…_BaseAddOn`), and the texts are matched by name plus verified
 * description fragments. `matchFictionEffect` is the single place that maps a text to a rule;
 * `resolveFictionRules` says which number comes from where.
 */

export const FICTION_MODULE_ID = 'scenario:fiction';
export const BURST_STATUS_ID = 'scenario:burst';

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

interface FeverRule {
  /** Energy restored to every ally on entering 戰意洶湧, as a fraction of max Energy (may exceed the cap). */
  energy: number;
  /** Damage taken increase of every enemy while 戰意洶湧 lasts. */
  vuln: number;
  /**
   * Fraction of a triggered 【爆裂】 that adjacent targets also take while 戰意洶湧 lasts. The text
   * only says the trigger "對該目標及其相鄰目標造成真實傷害"; the third parameter is read as that
   * fraction (inferred).
   */
  spread: number;
}

export interface FictionRules {
  /** 戰意值 needed to enter 戰意洶湧 (base row parameter 1). */
  gaugeMax: number;
  /** 戰意值 per defeated enemy (base row parameter 3 × gauge max). */
  killGain: number;
  /** 戰潮復歸: gauge banked during 戰意洶湧 is returned on exit, up to this (base row parameter 2 × gauge max). */
  reflowCap: number;
  /** The theme's 戰意機制: gain per enemy hit by one of `kinds`. */
  mechanic?: { kinds: readonly DamageKind[]; gain: number };
  /** 戰熄潮平 variant that attaches 【爆裂】. */
  burst?: BurstRule;
  /** 戰意洶湧 variant "restore Energy beyond the cap + enemies take more damage + 爆裂 spreads". */
  fever?: FeverRule;
  /** 顯化: during 戰意洶湧, a Skill / follow-up attack on a target that holds 【爆裂】 triggers it. */
  manifestation?: boolean;
  /** 灵知: enemy Break DMG taken increase during 戰意洶湧. */
  loreBreakVuln?: number;
  /** Action value one 戰意洶湧 lasts. Not in any crawled table; see `FictionOptions`. */
  feverDurationAv: number;
  /** Energy from defeating an enemy relative to ordinary battles. See `FictionOptions`. */
  killEnergyRatio: number;
}

export type FictionRuleKind = 'mechanic' | 'burst' | 'fever' | 'manifestation' | 'lore';

interface Matched {
  kind: FictionRuleKind | 'unsupported';
  mechanic?: FictionRules['mechanic'];
  burst?: BurstRule;
  fever?: FeverRule;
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

/**
 * The rule an effect text describes, with its numbers from the theme's buff rows. Returns
 * undefined when the text is not a Pure Fiction rule, and `kind: 'unsupported'` when it is one
 * (a 戰意機制 / 戰熄潮平 / 戰意洶湧 / extra rule) whose variant is not modelled.
 */
export function matchFictionEffect(effect: ScenarioEffectEntry, buffs: FictionBuffs): Matched | undefined {
  const desc = effect.desc;
  const name = effect.name.trim();
  if (name === '战熄潮平') {
    const max = buffParam(buffs.calm, 0);
    const perStackHp = buffParam(buffs.calm, 1);
    const kinds = attackKinds(desc);
    if (desc.includes(BURST_TEXT) && desc.includes(BURST_TAIL) && max !== undefined && perStackHp !== undefined && kinds && desc.includes(`${BURST_TEXT}${max}层`)) {
      return { kind: 'burst', burst: { max, perStackHp, kinds } };
    }
    return { kind: 'unsupported' };
  }
  if (name === '战意汹涌') {
    const energy = buffParam(buffs.fever, 0);
    const vuln = buffParam(buffs.fever, 1);
    const spread = buffParam(buffs.fever, 2);
    if (desc.includes(FEVER_OVERCAP) && desc.includes(FEVER_SPREAD) && energy !== undefined && vuln !== undefined && spread !== undefined && desc.includes(`恢复${pct(energy)}能量`) && desc.includes(`受到的伤害提高${pct(vuln)}`)) {
      return { kind: 'fever', fever: { energy, vuln, spread } };
    }
    return { kind: 'unsupported' };
  }
  if (name === '显化') return desc.includes(MANIFESTATION_TEXT) ? { kind: 'manifestation' } : { kind: 'unsupported' };
  if (name === '灵知') return desc.includes(LORE_TEXT) ? { kind: 'lore' } : { kind: 'unsupported' };
  if (name === '神智') return { kind: 'unsupported' };
  if (desc.includes('「战意值」')) {
    const gain = buffParam(buffs.mechanic, 0);
    const kinds = attackKinds(desc);
    if (desc.includes(MECHANIC_GAIN) && gain !== undefined && kinds && desc.includes(`额外积累${gain}点「战意值」`)) {
      return { kind: 'mechanic', mechanic: { kinds, gain } };
    }
    return { kind: 'unsupported' };
  }
  return undefined;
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
  };
  let matched = false;
  for (const effect of effects) {
    const found = matchFictionEffect(effect, buffs);
    if (!found || found.kind === 'unsupported') continue;
    matched = true;
    if (found.mechanic) rules.mechanic = found.mechanic;
    if (found.burst) rules.burst = found.burst;
    if (found.fever) rules.fever = found.fever;
    if (found.kind === 'manifestation') rules.manifestation = true;
    if (found.kind === 'lore') rules.loreBreakVuln = 0.3;
  }
  return matched ? rules : undefined;
}

/** The modelled rule an effect text maps to ('unsupported' for a Pure Fiction text of another variant), for the support report. */
export function fictionRuleOf(effect: ScenarioEffectEntry, ctx?: ScenarioContext): FictionRuleKind | 'unsupported' | undefined {
  return matchFictionEffect(effect, fictionBuffs(ctx))?.kind;
}

const ATTACK_LABEL: Record<string, string> = { 'basic+ult': '普攻或終結技', ult: '終結技', skill: '戰技', fua: '追加攻擊' };

/** How much of a Pure Fiction effect is modelled; undefined when the text is not one of the mode's rules. */
export function fictionEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo | undefined {
  const name = effect.name.trim();
  const kind = fictionRuleOf(effect, ctx);
  if (kind === undefined) {
    if (ctx?.mode !== 'fiction') return undefined;
    return { status: 'none', label: '未建模', note: name === '神智' ? '「神智」的戰技生命值消耗與回復尚未建模。' : '此虛構敘事機制尚未建模。' };
  }
  const rules = resolveFictionRules([effect], ctx);
  if (!rules) return { status: 'none', label: '未建模', note: '此虛構敘事機制的這個變體尚未建模。' };
  const gauge = `戰意值上限 ${rules.gaugeMax.toFixed(0)}，擊敗敵人 +${rules.killGain.toFixed(0)}；充滿後進入「戰意洶湧」，持續 ${rules.feverDurationAv} 行動值（官方僅寫「一定行動值」，預設值可覆寫），結束時返還戰潮復歸（上限 ${rules.reflowCap.toFixed(0)}）`;
  const full = (note: string): ScenarioEffectSupportInfo => ({ status: 'full', label: '已建模', note });
  const { mechanic, burst, fever } = rules;
  switch (kind) {
    case 'mechanic':
      if (!mechanic) break;
      return full(`已建模：${ATTACK_LABEL[mechanic.kinds.join('+')] ?? ''}每命中 1 個敵方目標獲得 ${mechanic.gain} 點戰意值；${gauge}。`);
    case 'burst':
      if (!burst) break;
      return full(`已建模：${ATTACK_LABEL[burst.kinds.join('+')] ?? ''}命中敵方目標時附上【爆裂】（最多 ${burst.max} 層）；目標回合開始或被消滅時，每層造成其生命上限 ${pct(burst.perStackHp)} 的真實傷害（文本僅寫「依據層數造成真實傷害」，比例為推定）；${gauge}。`);
    case 'fever':
      if (!fever) break;
      return full(`已建模：進入「戰意洶湧」時我方全體恢復 ${pct(fever.energy)} 能量（可超出上限），期間敵方受到的傷害提高 ${pct(fever.vuln)}，【爆裂】觸發時波及相鄰目標（承受 ${pct(fever.spread)}，比例為推定）；${gauge}。`);
    case 'manifestation':
      return full('已建模：「戰意洶湧」期間，我方對持有【爆裂】的敵方目標施放戰技或追加攻擊後立即觸發【爆裂】。');
    case 'lore':
      return { status: 'partial', label: '部分建模', note: '已建模：「戰意洶湧」期間敵方受到的擊破傷害 +30%。尚未建模：持有【爆裂】的目標被消滅時對相鄰目標的 10 點無視弱點削韌。' };
    default:
  }
  return { status: 'none', label: '未建模', note: '此虛構敘事機制的這個變體尚未建模。' };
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

function enterFever(ctx: Ctx, rules: FictionRules, state: FictionState): void {
  state.fever = true;
  state.fevers += 1;
  state.reflow = 0;
  state.feverEndAv = ctx.st.totalAv + rules.feverDurationAv;
  ctx.note(`【戰意洶湧】開始（記錄為持續 ${rules.feverDurationAv} 行動值）`);
  if (rules.fever) {
    for (let i = 0; i < ctx.count(); i++) {
      const def = ctx.def(i);
      if (def.side !== 'ally' || def.summon || def.countdown || def.maxEnergy <= 0 || !ctx.alive(i)) continue;
      const amount = rules.fever.energy * def.maxEnergy;
      // The rule's own wording lets this restore exceed the Energy cap, so it bypasses `restoreEnergy`.
      ctx.unit(i).energy += amount;
      ctx.touch(i);
      ctx.emit({ type: 'energy', unit: i, amount, attempted: amount, reason: '戰意洶湧' });
    }
  }
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') ctx.touch(i);
}

function exitFever(ctx: Ctx, rules: FictionRules, state: FictionState): void {
  state.fever = false;
  state.gauge = state.reflow;
  state.reflow = 0;
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') ctx.touch(i);
  ctx.note(`【戰意洶湧】結束，返回「戰熄潮平」（戰潮復歸返還 ${state.gauge.toFixed(0)} 點戰意值）`);
  if (state.gauge >= rules.gaugeMax) enterFever(ctx, rules, state);
}

function addGauge(ctx: Ctx, rules: FictionRules, state: FictionState, amount: number, why: string): void {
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

function addBurst(ctx: Ctx, rule: BurstRule, state: FictionState, target: number): void {
  state.burst[target] = Math.min(rule.max, (state.burst[target] ?? 0) + 1);
  ctx.apply(target, { id: BURST_STATUS_ID, name: '爆裂', kind: 'debuff', maxStacks: rule.max, durationLabel: '戰熄潮平' }, -1);
}

/** 【爆裂】 goes off on `target`: true damage by its stacks, spread to adjacent enemies during 戰意洶湧. */
function triggerBurst(ctx: Ctx, rules: FictionRules, state: FictionState, target: number, why: string): void {
  const rule = rules.burst;
  if (!rule) return;
  const stacks = state.burst[target] ?? 0;
  if (stacks <= 0) return;
  delete state.burst[target];
  ctx.removeStatus(target, BURST_STATUS_ID);
  state.bursts += 1;
  const damage = stacks * rule.perStackHp * ctx.unit(target).maxHp;
  const dealt = ctx.environmentHit(target, damage, { name: '爆裂' });
  ctx.note(`【爆裂】${ctx.def(target).name} ${why}，${stacks} 層 → 真實傷害 ${Math.round(dealt)}`);
  if (state.fever && rules.fever) {
    for (const next of adjacentFoes(ctx, 0, target)) {
      if (ctx.alive(next)) ctx.environmentHit(next, damage * rules.fever.spread, { name: '爆裂・波及' });
    }
  }
}

export function buildFictionModule(rules: FictionRules): Module {
  return {
    id: FICTION_MODULE_ID,
    name: '虛構敘事・戰意值',
    createState: (): FictionState => ({ gauge: 0, reflow: 0, fever: false, feverEndAv: 0, fevers: 0, bursts: 0, burst: {}, gaugeMax: rules.gaugeMax, reflowCap: rules.reflowCap }),
    stats: (ctx, self): Stats | undefined => {
      if (ctx.def(self).side !== 'enemy' || !fictionState(ctx).fever) return undefined;
      const out: Stats = {};
      if (rules.fever) out.VULN = rules.fever.vuln;
      if (rules.loreBreakVuln) out.BREAK_VULN = rules.loreBreakVuln;
      return out;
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
          if (rules.burst && kind && ctx.def(event.unit).side === 'ally' && rules.burst.kinds.includes(kind)) {
            for (const target of event.targets) addBurst(ctx, rules.burst, state, target);
          }
          break;
        }
        case 'afterAttack': {
          if (ctx.def(event.unit).side !== 'ally') break;
          if (rules.mechanic && rules.mechanic.kinds.includes(event.kind) && event.targets.length > 0) {
            addGauge(ctx, rules, state, rules.mechanic.gain * event.targets.length, `${ctx.def(event.unit).name}命中 ${event.targets.length} 個敵方目標`);
          }
          if (rules.manifestation && state.fever && (event.kind === 'skill' || event.kind === 'fua')) {
            for (const target of [...event.targets]) triggerBurst(ctx, rules, state, target, '被戰技／追加攻擊命中');
          }
          break;
        }
        case 'turnStart':
          if (ctx.def(event.unit).side === 'enemy') triggerBurst(ctx, rules, state, event.unit, '回合開始');
          break;
        case 'unitDown':
          if (ctx.def(event.unit).side !== 'enemy') break;
          addGauge(ctx, rules, state, rules.killGain, `擊敗 ${ctx.def(event.unit).name}`);
          triggerBurst(ctx, rules, state, event.unit, '被消滅');
          break;
        default:
      }
    },
  };
}
