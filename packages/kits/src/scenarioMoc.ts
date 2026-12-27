import type { Ctx, DamageKind, Module } from '../../engine/src/index.ts';
import { getCharacter, type EndgameBuff } from '../../data/src/index.ts';
import { modState } from './helpers.ts';
import { triggerAhaInstant } from './elation.ts';
import { buffParam, isAllyCharacter, isEliteOrAbove, mocTurbulenceBuff, pct, randomEnemy, type ScenarioContext } from './scenarioEndgame.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';

/**
 * Memory of Chaos (混沌回憶): the 記憶紊流 volley and the "每個輪開始時" effects.
 *
 * Rules are keyed by the effect's name and verified against its description text; numbers that the
 * text states are constants here, numbers it does not state come from the crawled MazeBuff row of
 * the stage (`endgame.json`). Nothing is parsed from free text.
 */

/** What a trigger adds to 【記憶紊流】. */
interface TurbulenceRule {
  trigger: 'basic' | 'ultFua' | 'break';
  /** Outgoing DMG bonus granted by the same effect, with the attack kinds it applies to. */
  boost?: { kinds: readonly DamageKind[]; value: number };
  /** Segments added per trigger. */
  segments: number;
  /** Extra segments when the broken target is elite or above (`break` only). */
  eliteBonus: number;
  cap: number;
  /** "且不清除攻擊段數": the volley leaves the segments in place. */
  keep: boolean;
  /**
   * Candidate reading of the damage tail of the MazeBuff ParamList (the description only says
   * "固定數值的傷害" / older "基於目標生命上限的傷害"): every turbulence buff carries the same
   * three descending values after its trigger parameters, whatever its trigger, so each segment
   * is read as dealing `ratio` × target max HP with one ratio per danger class (normal / elite /
   * boss). Official numbers, inferred mapping — see docs/V8_RELEASE_NOTES.md.
   */
  damage?: { normal: number; elite: number; boss: number };
}

const BASIC_KNOWN = '普攻后为【记忆紊流】增加1段攻击段数，最多增加15段';
const ULT_FUA_KNOWN = '施放终结技或追加攻击后为【记忆紊流】增加1段攻击段数，最多叠加15段';
const BREAK_KNOWN = '弱点被击破时，为【记忆紊流】增加1段攻击段数，若目标是精英级别及以上的目标，则额外增加1段攻击段数，最多叠加15段';
const CYCLE_VOLLEY = '每个轮开始时，【记忆紊流】的每段攻击对随机敌方目标造成1次';
const AHA_CYCLE_TURN = '每个轮开始时，使阿哈立即获得1个固定计入20笑点的额外回合，该回合不消耗笑点';
const SWEEP_KNOWN = '每个轮开始时，随机使1名我方「巡猎」或「智识」命途目标立即行动，并使其造成的伤害提高80%，持续1回合';
const NATURAL_SELECTION_ULT = '施放终结技时获得5个笑点';

/** A crawled buff may only supply parameters when it describes the same rule as the effect text. */
function buffOk(buffDesc: string, fragment: string): boolean {
  return buffDesc === '' || buffDesc.includes(fragment);
}

/** The per-segment max-HP ratios by danger class, when the buff's three tail values are usable ratios. */
function damageByRank(buff: EndgameBuff | undefined): TurbulenceRule['damage'] {
  const normal = buffParam(buff, 3);
  const elite = buffParam(buff, 4);
  const boss = buffParam(buff, 5);
  if (normal === undefined || elite === undefined || boss === undefined) return undefined;
  if ([normal, elite, boss].some((ratio) => ratio <= 0 || ratio >= 1)) return undefined;
  return { normal, elite, boss };
}

/** The turbulence rule an effect describes, or undefined when its text is not a verified one. */
export function turbulenceRule(effect: ScenarioEffectEntry, ctx?: ScenarioContext): TurbulenceRule | undefined {
  const desc = effect.desc;
  const name = effect.name.trim();
  if (!desc.includes(CYCLE_VOLLEY)) return undefined;
  const buff = mocTurbulenceBuff(ctx);
  const buffDesc = buff?.desc ?? '';
  const damage = ctx?.turbulenceDamage === 'none' ? undefined : damageByRank(buff);
  const keep = desc.includes('不清除');
  if (name === '漆黑残响' && desc.includes(BASIC_KNOWN) && desc.includes('普攻伤害提高50%') && buffOk(buffDesc, '普攻后为【记忆紊流】增加')) {
    return { trigger: 'basic', boost: { kinds: ['basic'], value: 0.5 }, segments: buffParam(buff, 1) ?? 1, eliteBonus: 0, cap: buffParam(buff, 2) ?? 15, keep, damage };
  }
  if (name === '学院怪谈' && desc.includes(ULT_FUA_KNOWN) && desc.includes('终结技和追加攻击伤害提高50%') && buffOk(buffDesc, '终结技或追加攻击后为【记忆紊流】增加')) {
    return { trigger: 'ultFua', boost: { kinds: ['ult', 'fua'], value: 0.5 }, segments: buffParam(buff, 1) ?? 1, eliteBonus: 0, cap: buffParam(buff, 2) ?? 15, keep, damage };
  }
  if (name === '往生莲华' && desc.includes(BREAK_KNOWN) && buffOk(buffDesc, '弱点被击破时，为【记忆紊流】增加')) {
    return { trigger: 'break', segments: buffParam(buff, 0) ?? 1, eliteBonus: buffParam(buff, 1) ?? 1, cap: buffParam(buff, 2) ?? 15, keep, damage };
  }
  return undefined;
}

/** True while a living ally can cast an Elation Skill (the Aha extra turn has an actor). */
function teamHasElation(ctx: Ctx): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally' && ctx.alive(i) && ctx.def(i).kit.elationSkill) return true;
  }
  return false;
}

interface MocState {
  segments: number;
  cap: number;
  volleys: number;
  ahaTurns: number;
  sweeps: number;
}

export const MOC_MODULE_ID = 'scenario:moc';

/** Which Memory of Chaos rules the effect's text matches (for the support report). */
export function mocRuleKinds(effect: ScenarioEffectEntry, ctx?: ScenarioContext): string[] {
  const out: string[] = [];
  if (turbulenceRule(effect, ctx)) out.push('turbulence');
  if (effect.name.trim() === '物竞天择' && effect.desc.includes(NATURAL_SELECTION_ULT)) out.push('ultPunchlines');
  if (effect.desc.includes(AHA_CYCLE_TURN)) out.push('ahaCycleTurn');
  if (effect.name.trim() === '扫除风暴' && effect.desc.includes(SWEEP_KNOWN)) out.push('sweep');
  return out;
}

const TRIGGER_TEXT: Record<TurbulenceRule['trigger'], string> = {
  basic: '我方角色施放普攻後【記憶紊流】+1 段',
  ultFua: '我方角色施放終結技或追加攻擊後【記憶紊流】+1 段',
  break: '敵方弱點被擊破時【記憶紊流】+1 段，精英及以上額外 +1 段',
};

/** How much of a Memory of Chaos effect is modelled; undefined when the text is not one of its rules. */
export function mocEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo | undefined {
  const kinds = mocRuleKinds(effect, ctx);
  if (kinds.length === 0) return undefined;
  const rule = turbulenceRule(effect, ctx);
  const done: string[] = [];
  const missing: string[] = [];
  if (rule) {
    done.push(`${TRIGGER_TEXT[rule.trigger]}（上限 ${rule.cap} 段${rule.keep ? '，觸發後不清除' : ''}）`);
    done.push('每輪開始每段對隨機敵方目標造成 1 次真實傷害');
    if (rule.damage) done.push(`每段傷害 = 目標生命上限的 ${pct(rule.damage.normal)}（普通）／${pct(rule.damage.elite)}（精英）／${pct(rule.damage.boss)}（首領）；官方文本僅寫「固定數值」，比例映射為推定`);
    else missing.push('每段傷害比例未啟用（需要選擇具體混沌回憶關卡，或已以 turbulenceDamage: none 關閉）');
    if (rule.boost) done.push(`我方全體${rule.boost.kinds.includes('fua') ? '終結技與追加攻擊' : '普攻'}傷害 +50%`);
  }
  if (kinds.includes('ultPunchlines')) done.push('我方目標施放終結技時獲得 5 個笑點');
  if (kinds.includes('ahaCycleTurn')) done.push('每輪開始使阿哈立即獲得 1 個固定計入 20 笑點的額外回合（不消耗笑點）');
  if (kinds.includes('sweep')) done.push('每輪開始隨機 1 名巡獵／智識命途我方目標立即行動，該回合傷害 +80%');
  if (effect.name.trim() === '来生泅渡') missing.push('首位角色的關卡歡愉技【極樂漩渦】尚未建模');
  const full = missing.length === 0;
  return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done.join('；')}。${missing.length ? `尚未建模：${missing.join('；')}。` : ''}` };
}

function addSegments(ctx: Ctx, state: MocState, rule: TurbulenceRule, amount: number): void {
  const before = state.segments;
  state.segments = Math.min(rule.cap, state.segments + amount);
  if (state.segments !== before) ctx.note(`【記憶紊流】+${state.segments - before} 段 → ${state.segments}/${rule.cap}`);
}

/** The 記憶紊流 volley of one cycle: every segment picks a random living enemy. */
function fireTurbulence(ctx: Ctx, self: number, state: MocState, rule: TurbulenceRule, cycle: number): void {
  const segments = state.segments;
  if (segments <= 0) return;
  let total = 0;
  for (let k = 0; k < segments; k++) {
    const target = randomEnemy(ctx, self);
    if (target < 0) break;
    if (!rule.damage) continue;
    const rank = ctx.def(target).enemy?.rank;
    const ratio = rank === 'boss' ? rule.damage.boss : rank === 'elite' ? rule.damage.elite : rule.damage.normal;
    total += ctx.environmentHit(target, ratio * ctx.unit(target).maxHp, { name: '記憶紊流' });
  }
  ctx.note(`【記憶紊流】第 ${cycle} 輪：${segments} 段攻擊隨機敵方目標${rule.damage ? `，真實傷害合計 ${Math.round(total)}` : '（每段傷害比例未啟用，未計入）'}`);
  state.volleys += 1;
  if (!rule.keep) state.segments = 0;
}

/** 掃除風暴: one random 巡獵 / 智識 character acts right away with +80% DMG for that turn. */
function sweep(ctx: Ctx, self: number, state: MocState): void {
  const candidates: number[] = [];
  for (let i = 0; i < ctx.count(); i++) {
    if (!isAllyCharacter(ctx, i) || !ctx.alive(i)) continue;
    const path = getCharacter(ctx.def(i).key.split(':')[0])?.path;
    if (path === 'Hunt' || path === 'Erudition') candidates.push(i);
  }
  if (candidates.length === 0) return;
  const pick = candidates[Math.min(candidates.length - 1, Math.floor(ctx.random() * candidates.length))];
  state.sweeps += 1;
  ctx.extraTurn(pick);
  ctx.apply(pick, { id: 'scenario:sweep', name: '掃除風暴', kind: 'buff', turns: 1, stats: { DMG_P: 0.8 } }, self);
  ctx.note(`【掃除風暴】${ctx.def(pick).name} 立即行動，該回合造成的傷害提高 80%`);
}

export function buildMocModule(effects: readonly ScenarioEffectEntry[], ctx?: ScenarioContext): Module | undefined {
  const rule = effects.map((effect) => turbulenceRule(effect, ctx)).find((found) => found !== undefined);
  const naturalSelection = effects.some((effect) => effect.name.trim() === '物竞天择' && effect.desc.includes(NATURAL_SELECTION_ULT));
  const ahaCycleTurn = effects.some((effect) => effect.desc.includes(AHA_CYCLE_TURN));
  const stormSweep = effects.some((effect) => effect.name.trim() === '扫除风暴' && effect.desc.includes(SWEEP_KNOWN));
  if (!rule && !naturalSelection && !ahaCycleTurn && !stormSweep) return undefined;

  return {
    id: MOC_MODULE_ID,
    name: '混沌回憶・記憶紊流',
    createState: (): MocState => ({ segments: 0, cap: rule?.cap ?? 0, volleys: 0, ahaTurns: 0, sweeps: 0 }),
    modifyHit: (ctx, self, mods, _target, hit) => {
      const boost = rule?.boost;
      if (!boost || !boost.kinds.includes(hit.kind)) return;
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return;
      mods.dmgBoost += boost.value;
    },
    on: (event, ctx, self) => {
      // Attached to every unit for the hit hook; the shared effects resolve once, through unit 0.
      if (self !== 0) return;
      const state = modState<MocState>(ctx, self, MOC_MODULE_ID);
      switch (event.type) {
        case 'afterAction':
          if (rule?.trigger === 'basic' && event.kind === 'basic' && isAllyCharacter(ctx, event.unit)) addSegments(ctx, state, rule, rule.segments);
          break;
        case 'ult':
          if (naturalSelection && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).countdown) ctx.addPunchlines(5, event.unit);
          if (rule?.trigger === 'ultFua' && isAllyCharacter(ctx, event.unit)) addSegments(ctx, state, rule, rule.segments);
          break;
        case 'abilityEnd':
          if (rule?.trigger === 'ultFua' && event.kind === 'fua' && isAllyCharacter(ctx, event.unit)) addSegments(ctx, state, rule, rule.segments);
          break;
        case 'break':
          if (rule?.trigger === 'break' && !event.again) addSegments(ctx, state, rule, rule.segments + (isEliteOrAbove(ctx, event.target) ? rule.eliteBonus : 0));
          break;
        case 'cycleStart': {
          if (rule) fireTurbulence(ctx, self, state, rule, event.cycle);
          if (ahaCycleTurn && teamHasElation(ctx)) {
            state.ahaTurns += 1;
            triggerAhaInstant(ctx, { fixedPunchlines: 20, consumePunchlines: false, extraTurn: true });
          }
          if (stormSweep) sweep(ctx, self, state);
          break;
        }
        default:
      }
    },
  };
}

/** Runtime counters of the module for the UI (unit 0's state); undefined when the battle has none. */
export function mocGauges(ctx: Ctx): MocState | undefined {
  const index = ctx.def(0).modules?.findIndex((module) => module.id === MOC_MODULE_ID) ?? -1;
  if (index < 0) return undefined;
  return ctx.unit(0).mods[index + 1] as MocState | undefined;
}
