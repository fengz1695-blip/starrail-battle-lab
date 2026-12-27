import { ENDGAME, getEndgameBuff, type EndgamePeakBoss, type EndgamePeakGroup, type EndgamePeakLevel } from '../../data/src/index.ts';
import type { BattleState, Ctx, Module, Stats } from '../../engine/src/index.ts';
import { modState } from './helpers.ts';
import type { ScenarioContext } from './scenarioEndgame.ts';

/**
 * Anomaly Arbitration (異相仲裁): the stage mechanics of a level (the "special mechanic" bar,
 * MazeBuff rows listed in the level's TagList, or in the king level's HardTagList at 絕境) and the
 * level structure of a season (three knight levels, then the king level).
 *
 * Every modelled mechanic is keyed by its MazeBuff id and checked against the wording it was
 * written for; its numbers come from the row's ParamList. Rows that are not in the table are
 * reported as unmodelled, never approximated.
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
  | 'drByCount';

export interface PeakMechanic {
  id: number;
  kind: PeakMechanicKind;
  name: string;
  params: number[];
  /** 韧甲+ / ++ and 鳞甲 restore their layers when a boss changes phase. */
  resetOnPhase: boolean;
  /** The crawled text without colour markup (shown next to the rule in the UI). */
  desc: string;
}

const MECHANICS: Record<number, readonly [PeakMechanicKind, string]> = {
  3033001: ['armor', '层【韧甲】，每层使敌方目标受到的伤害降低'],
  3033028: ['armor', '层【韧甲+】，每层使敌方目标受到的伤害降低'],
  3033029: ['armor', '层【韧甲++】，每层使敌方目标受到的伤害降低'],
  3033071: ['guardLayers', '每层使敌方目标受到的伤害降低#2[i]%，敌方目标每次受到攻击后降低1层'],
  3033072: ['guardLayers', '每层使敌方目标受到的伤害降低#2[i]%，敌方目标每次受到攻击后降低1层'],
  3033005: ['drain', '每次受到攻击后都会使攻击者能量降低'],
  3033012: ['drain', '每次受到攻击后都会使攻击者能量降低'],
  3033013: ['drain', '每次受到攻击后都会使攻击者能量降低'],
  3033003: ['backlash', '攻击者都会损失自身最大生命值'],
  3033010: ['backlash', '攻击者都会损失自身最大生命值'],
  3033023: ['provoke', '次攻击后立即行动，该计数在敌方目标回合开始时清空'],
  3033024: ['provoke', '次攻击后立即行动，该计数在敌方目标回合开始时清空'],
  3033025: ['harass', '的行动延后'],
  3033026: ['harass', '的行动延后'],
  3033017: ['crack', '效果，每层使持有者在受到攻击后额外损失最大生命值'],
  3033018: ['crack', '效果，每层使持有者在受到攻击后额外损失最大生命值'],
  3033019: ['crack', '效果，每层使持有者在受到攻击后额外损失最大生命值'],
  3033056: ['allySteady', '我方全体目标造成的伤害降低'],
  3033057: ['allySteady', '我方全体目标造成的伤害降低'],
  3033058: ['allyTurnHpLoss', '我方目标回合开始时损失'],
  3033059: ['allyTurnHpLoss', '我方目标回合开始时损失'],
  3033093: ['startHpLoss', '战斗开始时，我方全体角色损失自身最大生命值'],
  3033094: ['startHpLoss', '战斗开始时，我方全体角色损失自身最大生命值'],
  3033090: ['memoCritDown', '我方忆灵的暴击伤害降低'],
  3033092: ['healDown', '我方全体目标治疗量降低'],
  3033051: ['speedShift', '速度最高的'],
  3033052: ['speedShift', '速度最高的'],
  3033041: ['ultStacks', '每次施放终结技后移除1层该效果'],
  3033042: ['ultStacks', '每次施放终结技后移除1层该效果'],
  3033046: ['ultStacks', '每次施放终结技后移除1层该效果'],
  3033069: ['speedStacks', '每层使敌方目标的速度提高'],
  3033070: ['speedStacks', '每层使敌方目标的速度提高'],
  3033085: ['drByCount', '每多1个目标，使该效果的数值降低'],
};

const KIND_LABEL: Record<PeakMechanicKind, string> = {
  armor: '韌甲', guardLayers: '鱗甲', drain: '吸能', backlash: '反相', provoke: '挑釁', harass: '滋擾', crack: '龜裂', allySteady: '沉毅', allyTurnHpLoss: '血嗜',
  startHpLoss: '殘穢', memoCritDown: '忘卻', healDown: '破軍', speedShift: '均衡', ultStacks: '桎梏', speedStacks: '激怒', drByCount: '合勢',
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
  /** Mechanics of the level that have no model yet. */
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
    if (!buff || !known || !desc.includes(known[1]) || buff.params.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      out.unmodelled.push({ id, name: buff?.name ?? String(id), desc });
      continue;
    }
    out.mechanics.push({
      id,
      kind: known[0],
      name: buff.name || KIND_LABEL[known[0]],
      params: buff.params,
      resetOnPhase: desc.includes('每个阶段重置') || desc.includes('阶段转换时重置'),
      desc: fillParams(desc, buff.params),
    });
  }
  return out;
}

/** A game text without its colour / unbreak markup, keeping the `#N[i]` parameter citations. */
export function plainDesc(desc: string): string {
  return desc.replace(/<\/?color[^>]*>|<\/?unbreak>/g, '');
}

/**
 * A plain game text with its `#N[i]` / `#N[fK]` citations replaced by the row's parameters; a
 * citation followed by `%` is a ratio shown times 100 ("降低#2[i]%" with 0.15 → "降低15%").
 */
export function fillParams(desc: string, params: readonly number[]): string {
  return desc.replace(/#(\d+)\[(?:i|f(\d))\](%?)/g, (match, index: string, decimals: string | undefined, percent: string) => {
    const value = params[Number(index) - 1];
    if (typeof value !== 'number' || !Number.isFinite(value)) return match;
    const scaled = percent ? value * 100 : value;
    const text = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(decimals ? Number(decimals) : 2).replace(/\.?0+$/, '');
    return text + percent;
  });
}

const ARMOR_STATUS = 'scenario:peakArmor';
const CRACK_STATUS = 'scenario:peakCrack';
const DAMP_STATUS = 'scenario:peakDamp';
const HASTE_STATUS = 'scenario:peakHaste';
const SHIFT_STATUS = 'scenario:peakShift';

interface PeakUnitState {
  armor?: number;
  guard?: number;
  provoke?: number;
  crack?: number;
}

const stateCache = new WeakMap<BattleState, PeakUnitState[]>();

/** Per-unit mechanic state (韌甲 layers, 挑釁 counts…), looked up per battle so clones stay independent. */
function stateOf(ctx: Ctx, unit: number): PeakUnitState {
  let list = stateCache.get(ctx.st);
  if (!list) stateCache.set(ctx.st, (list = []));
  return (list[unit] ??= modState<PeakUnitState>(ctx, unit, PEAK_MODULE_ID));
}

/** Layers an enemy still holds for a mechanic before anything changed them: the row's initial count. */
function layerCount(current: number | undefined, mechanic: PeakMechanic): number {
  return current ?? mechanic.params[0];
}

/** The ally that holds the Energy an attack of `unit` draws on (a summon's master). */
function energyHolderOf(ctx: Ctx, unit: number): number {
  if (ctx.def(unit).maxEnergy > 0) return unit;
  const master = ctx.masterOf(unit);
  return master !== undefined && master >= 0 ? master : -1;
}

function onFieldAllies(ctx: Ctx): number {
  let count = 0;
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side === 'ally' && !def.countdown && ctx.alive(i)) count += 1;
  }
  return count;
}

/** Re-stack a display status to exactly `stacks`. */
function setStacks(ctx: Ctx, unit: number, spec: Parameters<Ctx['apply']>[1], stacks: number): void {
  ctx.removeStatus(unit, spec.id);
  for (let k = 0; k < stacks; k++) ctx.apply(unit, spec, -1);
}

export function buildPeakModule(mechanics: readonly PeakMechanic[]): Module | undefined {
  if (mechanics.length === 0) return undefined;
  const of = (kind: PeakMechanicKind): PeakMechanic[] => mechanics.filter((mechanic) => mechanic.kind === kind);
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
  const armorSpec = (mechanic: PeakMechanic) => ({ id: ARMOR_STATUS, name: mechanic.name, kind: 'buff' as const, maxStacks: mechanic.params[0], durationLabel: '韌性歸零時 −1 層' });
  const crackSpec = (mechanic: PeakMechanic) => ({ id: CRACK_STATUS, name: mechanic.name, kind: 'debuff' as const, maxStacks: 99999, durationLabel: '不可驅散' });
  const ultSpec = (mechanic: PeakMechanic) => ({ id: DAMP_STATUS, name: mechanic.name, kind: 'debuff' as const, maxStacks: mechanic.params[0], stats: { DMG_P: -mechanic.params[1] } });
  const hasteSpec = (mechanic: PeakMechanic) => ({ id: HASTE_STATUS, name: mechanic.name, kind: 'buff' as const, maxStacks: mechanic.params[1], stats: { SPD_P: mechanic.params[0] } });

  const syncArmor = (ctx: Ctx, unit: number): void => {
    for (const mechanic of armor) {
      const layers = ctx.alive(unit) ? layerCount(stateOf(ctx, unit).armor, mechanic) : 0;
      if ((ctx.status(unit, ARMOR_STATUS)?.stacks ?? 0) !== layers) setStacks(ctx, unit, armorSpec(mechanic), layers);
    }
  };

  const clearCrack = (ctx: Ctx, unit: number): boolean => {
    const state = stateOf(ctx, unit);
    if (!state.crack) return false;
    delete state.crack;
    ctx.removeStatus(unit, CRACK_STATUS);
    return true;
  };

  return {
    id: PEAK_MODULE_ID,
    name: '異相仲裁・關卡機制',
    createState: (): PeakUnitState => ({}),
    stats: (ctx, self): Stats | undefined => {
      const out: Stats = {};
      if (ctx.def(self).side === 'enemy') {
        const state = stateOf(ctx, self);
        for (const mechanic of armor) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + layerCount(state.armor, mechanic) * mechanic.params[1];
        for (const mechanic of guard) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + layerCount(state.guard, mechanic) * mechanic.params[1];
        for (const mechanic of drByCount) out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + Math.max(0, mechanic.params[0] - Math.max(0, onFieldAllies(ctx) - 4) * mechanic.params[1]);
      } else if (ctx.def(self).side === 'ally') {
        for (const mechanic of allySteady) {
          out.DMG_P = (out.DMG_P ?? 0) - mechanic.params[0];
          out.DMG_REDUCTION = (out.DMG_REDUCTION ?? 0) + mechanic.params[1];
        }
        for (const mechanic of memoCritDown) if (ctx.def(self).memosprite) out.CD = (out.CD ?? 0) - mechanic.params[0];
        for (const mechanic of healDown) out.OHB = (out.OHB ?? 0) - mechanic.params[0];
      }
      return Object.keys(out).length ? out : undefined;
    },
    on: (event, ctx, self) => {
      // Attached to every unit for the stat hook; every mechanic resolves once, through unit 0.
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
          if (armor.length) for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') syncArmor(ctx, i);
          break;
        }
        case 'afterAttack': {
          const side = ctx.def(event.unit).side;
          if (side === 'ally') {
            const holder = energyHolderOf(ctx, event.unit);
            for (const target of event.targets) {
              if (!ctx.alive(target)) continue;
              const state = stateOf(ctx, target);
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
            }
          } else if (side === 'enemy') {
            for (const target of event.targets) {
              if (!ctx.alive(target) || ctx.def(target).side !== 'ally') continue;
              for (const mechanic of crack) {
                const state = stateOf(ctx, target);
                state.crack = (state.crack ?? 0) + 1;
                ctx.apply(target, crackSpec(mechanic), -1);
                ctx.consumeHp(target, state.crack * mechanic.params[0] * ctx.unit(target).maxHp, target);
              }
              for (const mechanic of harass) ctx.delay(target, ctx.random() < 0.5 ? mechanic.params[0] : mechanic.params[1]);
            }
          }
          break;
        }
        case 'break':
          if (ctx.def(event.target).side !== 'enemy') break;
          for (const mechanic of armor) {
            const state = stateOf(ctx, event.target);
            state.armor = Math.max(0, layerCount(state.armor, mechanic) - 1);
            ctx.touch(event.target);
            ctx.note(`【${mechanic.name}】${ctx.def(event.target).name} 韌性歸零，剩餘 ${state.armor} 層`);
          }
          syncArmor(ctx, event.target);
          break;
        case 'phaseChange':
          if (ctx.def(event.unit).side !== 'enemy') break;
          if (armor.some((mechanic) => mechanic.resetOnPhase)) delete stateOf(ctx, event.unit).armor;
          if (guard.length) delete stateOf(ctx, event.unit).guard;
          ctx.touch(event.unit);
          syncArmor(ctx, event.unit);
          break;
        case 'turnStart': {
          const side = ctx.def(event.unit).side;
          if (side === 'enemy') {
            // Statuses do not survive the phase change, so the display of 韌甲 is reconciled here too.
            if (provoke.length) stateOf(ctx, event.unit).provoke = 0;
            if (speedStacks.length && ctx.status(event.unit, HASTE_STATUS)) ctx.removeStatus(event.unit, HASTE_STATUS);
            syncArmor(ctx, event.unit);
          } else if (side === 'ally') {
            for (const mechanic of allyTurnHpLoss) ctx.environmentHit(event.unit, mechanic.params[0], { name: mechanic.name });
          }
          break;
        }
        case 'ult': {
          if (ctx.def(event.unit).side !== 'ally') break;
          for (const mechanic of ultStacks) {
            const stacks = (ctx.status(event.unit, DAMP_STATUS)?.stacks ?? 0) - 1;
            setStacks(ctx, event.unit, ultSpec(mechanic), Math.max(0, stacks));
          }
          for (const mechanic of speedStacks) for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy' && ctx.alive(i)) ctx.apply(i, hasteSpec(mechanic), -1);
          break;
        }
        case 'unitDown':
          if (ctx.def(event.unit).side !== 'enemy' || event.source < 0 || ctx.def(event.source).side !== 'ally') break;
          for (const mechanic of drain) {
            const holder = energyHolderOf(ctx, event.source);
            if (holder >= 0 && ctx.alive(holder)) ctx.restoreEnergy(holder, mechanic.params[1], mechanic.name);
          }
          break;
        case 'heal':
        case 'shieldApplied':
          if (event.source < 0 || event.source === event.target) break;
          if (ctx.def(event.source).side !== 'ally' || ctx.def(event.target).side !== 'ally') break;
          if (crack.length === 0) break;
          const holderCleared = clearCrack(ctx, event.target);
          const giverCleared = clearCrack(ctx, event.source);
          if (holderCleared || giverCleared) ctx.note(`【${crack[0].name}】獲得其他友方的治療／護盾，雙方解除`);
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
  return buff.desc.includes(known[1]) ? 'modelled' : 'unmodelled';
}

/** Cycle limits of a scenario selection for the simulation options (undefined outside Anomaly Arbitration). */
export function peakScenarioLimits(ctx?: ScenarioContext): { cycleLimit: number; hard: boolean } | undefined {
  const selection = peakSelection(ctx);
  return selection ? { cycleLimit: peakCycleLimit(selection), hard: selection.hard } : undefined;
}
