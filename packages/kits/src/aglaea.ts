import type { Ability, ActionCommand, Ctx, Element, Kit, Stats, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { addStats, isAttack } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, pick, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 阿格萊雅 Aglaea (1402, Remembrance, Lightning) and her memosprite (憖靈) 衣匠 (the Garmentmaker).
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community tables for everything the generated data lacks: the enhanced
 * Basic ATK 孤鋒千吻 (140208), 衣匠's memosprite skill / talents (1140201, 1140203, 1140205, 1140206) and the
 * technique 披星百裂 (140207), all in `.cache/raw/mar7th/index_min/cht/character_skills.json`. Energy / Skill
 * Point / toughness columns and the bonus-ability parameters are not in either table; they are taken from the
 * Bilibili Wiki ability headers (`.cache/out/aglaea-bili.txt`): Skill 20 Energy / −1 SP, enhanced Basic 20 Energy /
 * 0 SP / 20 toughness, 刺紋之陷 10 Energy / 10 toughness, the talent's Additional DMG 10 Energy, 短視之懲 720% /
 * 360%, 織運之竭 1 stack, 飛馳之陽 50% / 50%.
 *
 * How it plays out:
 *   - 【間隙織線】 sits on the latest enemy Aglaea attacked (only one enemy holds it). Aglaea's attacks against the
 *     marked enemy add one instance of Lightning Additional DMG (Talent 金玫之指). E1 makes the marked enemy take
 *     15% more DMG and restores 20 Energy after Aglaea / 衣匠 attack it.
 *   - 衣匠 is a memosprite on the action bar (initial SPD = 35% of Aglaea's SPD, Max HP from the Talent). On its
 *     turn it casts 刺紋之陷, preferring the marked enemy; hitting the marked enemy gives it a flat-SPD stack
 *     (淚水鍛造的匠軀). Being summoned advances it 100% (飛馳之夏); disappearing restores 20 Energy to Aglaea
 *     (枯草之盈).
 *   - The Ultimate summons 衣匠 (or heals it to full), enters 【至高之姿】 (Aglaea gains 衣匠's stacks as SPD%,
 *     her Basic becomes the joint attack 孤鋒千吻, her Skill is locked, 衣匠 is control-immune) and puts a
 *     100-SPD countdown on the action bar. When the countdown's turn starts 衣匠 self-destructs and
 *     【至高之姿】 ends; casting the Ultimate again resets the countdown.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1402'] = aglaeaKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1402'] = { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } }`.
 *   2. `team.ts` `buildTeamDefs`: after the allies, push `aglaeaGarmentDef(i, 80, getCharacter(cfg.characterId)!)`
 *      and then `aglaeaCountdownDef(i, 80, getCharacter(cfg.characterId)!)` (before the enemies, so the master
 *      index is the ally index), and add `'1402': 'attack'` to `TECHNIQUE_TYPE_OVERRIDE`.
 *
 * Approximations / known gaps:
 *   - The mark is applied when the attack starts, so the attack that applies it already deals the Talent's
 *     Additional DMG (community reading of the Talent text).
 *   - Talent Additional DMG, E1 Energy and the 淚水鍛造的匠軀 stack trigger once per attack action, also when the
 *     joint attack is resolved as four `ctx.attack` calls.
 *   - 衣匠's initial SPD is a snapshot of 35% of Aglaea's SPD at summon time; later Aglaea SPD buffs do not feed
 *     back into it. Its Max HP follows Aglaea's reconciled Max HP.
 *   - 刺紋之陷 damage is emitted with kind 'fua' (the engine has no memosprite-skill kind; in the game it is not
 *     a follow-up attack). Its 10 toughness goes to the target, adjacent targets take 5 (not published).
 *   - The joint attack's 20 toughness is split 10 + 10 on the main target and 5 + 5 on adjacent targets
 *     (the wiki lists a single value).
 *   - E2 stacks are gained at the turn start of Aglaea / 衣匠 and reset when any other unit starts an ability on
 *     its own turn or an Ultimate (follow-up attacks and countdown timers do not reset them).
 *   - A boss phase change clears enemy statuses and with them the mark.
 *   - The Skill's heal goes through the engine heal formula (Outgoing Healing Boost applies).
 *   - Auto policy: Ultimate when ready; Skill when 衣匠 is missing (SP ≥ 1) or below half HP (SP ≥ 2); otherwise
 *     the (enhanced) Basic on the marked enemy.
 */

/** Kit id of the 衣匠 memosprite unit (the memomaster's kit is `char:1402`). */
export const AGLAEA_MEMO_KIT_ID = 'aglaea-garmentmaker';
/** Kit id of the self-destruct countdown the Ultimate puts on the action bar. */
export const AGLAEA_COUNTDOWN_ID = 'aglaea-countdown';

/** Technique name: the generated data only holds the generic 攻擊 placeholder (MazeNormal); raw 140207. */
const TECHNIQUE_NAME = '披星百裂';

/** Status ids. */
const MARK = 'aglaea:mark';
const SUPREME = 'aglaea:supreme';
/** E6 盈虛無常的金線 on 衣匠: Lightning RES PEN while 【至高之姿】 lasts. */
const MEMO_E6 = 'aglaea:memoE6';
/** Bonus ability 短視之懲: flat ATK equal to Aglaea SPD × 720% + 衣匠 SPD × 360%. */
const A2_ATK = 'aglaea:a2';

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 140208 孤鋒千吻 (enhanced Basic ATK), levels 1–10: [Aglaea main, Aglaea adjacent, 衣匠 main, 衣匠 adjacent]. */
const ENHANCED_BASIC: number[][] = [[1, 0.45, 1, 0.45], [1.2, 0.54, 1.2, 0.54], [1.4, 0.63, 1.4, 0.63], [1.6, 0.72, 1.6, 0.72], [1.8, 0.81, 1.8, 0.81], [2, 0.9, 2, 0.9], [2.2, 0.99, 2.2, 0.99], [2.4, 1.08, 2.4, 1.08], [2.6, 1.17, 2.6, 1.17], [2.8, 1.26, 2.8, 1.26]];
/** 1140201 刺紋之陷 (Memosprite Skill), levels 1–10: [target ATK%, adjacent ATK%]. */
const MEMO_SNARE: number[][] = [[0.55, 0.33], [0.66, 0.396], [0.77, 0.462], [0.88, 0.528], [0.99, 0.594], [1.1, 0.66], [1.21, 0.726], [1.32, 0.792], [1.43, 0.858], [1.54, 0.924]];
/** 1140203 淚水鍛造的匠軀 (Memosprite Talent), levels 1–10: flat SPD per stack (cap 6, 7 with E4). */
const MEMO_TALENT_SPD: number[] = [44, 46.2, 48.4, 50.6, 52.8, 55, 57.2, 59.4, 61.6, 63.8];
const MEMO_STACK_CAP = 6;

/** 140207 披星百裂 (technique): [ATK%, Energy restored]; 20 toughness from the wiki ability header. */
const TECHNIQUE_PARAMS: number[] = [1, 30];
const TECHNIQUE_TOUGHNESS = 20;
/** 1402101 短視之懲 (A2): [Aglaea SPD ×, 衣匠 SPD ×]. */
const A2_PARAMS: number[] = [7.2, 3.6];
/** 1402102 織運之竭 (A4): stacks kept while 衣匠 is absent. */
const A4_KEPT_STACKS = 1;
/** 1402103 飛馳之陽 (A6): [Energy threshold, Energy restored to]. */
const A6_PARAMS: number[] = [0.5, 0.5];
/** Eidolon constants: E1 vulnerability / Energy, E2 DEF ignore per stack (max 3), E6 RES PEN and joint-attack DMG tiers. */
const E1_VULN = 0.15;
const E1_ENERGY = 20;
const E2_DEF_IGNORE = 0.14;
const E2_MAX_STACKS = 3;
const E6_RES_PEN = 0.2;
const E6_SPEED_TIERS: number[] = [160, 240, 320];
const E6_DMG_TIERS: number[] = [0.1, 0.3, 0.6];

/** Base Energy of each ability (Bilibili Wiki ability headers; the generated data lacks the Skill's row). */
const SKILL_ENERGY = 20;
const ENHANCED_BASIC_ENERGY = 20;
const ENHANCED_BASIC_TOUGHNESS = 20;
const MEMO_SKILL_ENERGY = 10;
const MEMO_SKILL_TOUGHNESS = 10;
/** The talent's Additional DMG restores 10 Energy (wiki: 能量 = 10 on 金玫之指). */
const TALENT_PROC_ENERGY = 10;
/** 1140205 飛馳之夏 / 1140206 枯草之盈 (same at every level). */
const MEMO_SUMMON_ADVANCE = 1;
const MEMO_DISAPPEAR_ENERGY = 20;
/** Speed of the self-destruct countdown: Ultimate params[3] (100 at every level). */
const COUNTDOWN_SPD = 100;

/** Level of 衣匠's memosprite traces with every trace node taken; E3 adds +1 to the talent, E5 +1 to the skill. */
const MEMO_BASE_LEVEL = 6;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface AglaeaState {
  /** 【至高之姿】 is active. */
  supreme: boolean;
  /** The enemy holding 【間隙織線】, or -1. */
  mark: number;
  /** 淚水鍛造的匠軀 stacks on 衣匠 (kept while it is absent, up to A4's cap). */
  stacks: number;
  /** E2 DEF-ignore stacks on Aglaea and 衣匠 (0–3). */
  e2: number;
  /** Technique 披星百裂 pending at battle start. */
  tech: boolean;
  /** Guards for the current attack action: Talent proc, E1 Energy and the SPD stack each trigger once. */
  procDone: boolean;
  e1Done: boolean;
  stackDone: boolean;
}

interface GarmentState {
  /** Initial SPD: 35% of Aglaea's SPD when 衣匠 was summoned. */
  baseSpd: number;
}

interface CountdownState {
  active: boolean;
}

// Re-entrancy guard. Kept outside the battle state: the optimizer structured-clones the state, and a guard that
// happened to be `true` at that instant would stay latched in the clone.
let syncing = false;

/** Index of 衣匠 belonging to `master` (looked up by kit id + master), or -1 when the battle has none. */
function memoOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === AGLAEA_MEMO_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** Index of 衣匠 while it is on the field, else -1. */
function memoOnField(ctx: Ctx, master: number): number {
  const memo = memoOf(ctx, master);
  return memo >= 0 && ctx.alive(memo) ? memo : -1;
}

/** Index of Aglaea's countdown unit, or -1. */
function countdownOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === AGLAEA_COUNTDOWN_ID && d.master === master) return i;
  }
  return -1;
}

/** The kit state lives on Aglaea (one mark / stack pool per memomaster). */
function stateOf(ctx: Ctx, master: number): AglaeaState {
  return modState<AglaeaState>(ctx, master, `char:1402`);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, basic +1; E5: ult +2, talent +2). */
function aglaeaLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** 憖靈技 level of 刺紋之陷: base 6, +1 at E5 (`skillLevels.skill` of the memosprite overrides the base). */
function memoSkillLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.skill ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** 憖靈天賦 level of 淚水鍛造的匠軀: base 6, +1 at E3 (`skillLevels.talent` overrides the base). */
function memoTalentLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.talent ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** Stack cap of 淚水鍛造的匠軀 (E4 大理石內的閃爍: +1). */
function stackCap(ctx: Ctx, master: number): number {
  return MEMO_STACK_CAP + (eid(ctx, master) >= 4 ? 1 : 0);
}

/** The enemy currently holding 【間隙織線】, else -1 (a dead or cleansed target loses it). */
function markedEnemy(ctx: Ctx, master: number): number {
  const st = stateOf(ctx, master);
  if (st.mark < 0) return -1;
  if (!ctx.alive(st.mark) || !ctx.status(st.mark, MARK)) {
    st.mark = -1;
    return -1;
  }
  return st.mark;
}

/** Put 【間隙織線】 on `target`; it only holds on the latest target (E1: the marked enemy takes 15% more DMG). */
function applyMark(ctx: Ctx, master: number, target: number): void {
  if (!ctx.alive(target)) return;
  const st = stateOf(ctx, master);
  if (st.mark >= 0 && st.mark !== target) ctx.removeStatus(st.mark, MARK);
  st.mark = target;
  const spec: StatusSpec = { id: MARK, name: '間隙織線', kind: 'debuff', manualTurns: true, durationLabel: '僅最新目標' };
  if (eid(ctx, master) >= 1) spec.stats = { VULN: E1_VULN };
  ctx.apply(target, spec, master);
}

/** Start of an attack action by Aglaea or 衣匠: the per-attack triggers become available again. */
function beginAttack(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  st.procDone = false;
  st.e1Done = false;
  st.stackDone = false;
}

/** 淚水鍛造的匠軀: +1 flat-SPD stack on 衣匠 while it is on the field. */
function addMemoStack(ctx: Ctx, master: number, char: CharacterData): void {
  const memo = memoOnField(ctx, master);
  if (memo < 0) return;
  const st = stateOf(ctx, master);
  if (st.stacks >= stackCap(ctx, master)) return;
  st.stacks += 1;
  ctx.touch(memo);
  refreshSupreme(ctx, master, char);
  syncA2(ctx, master);
}

/** 【至高之姿】 on Aglaea: 衣匠's stacks as SPD% (E6 also Lightning RES PEN for her). */
function refreshSupreme(ctx: Ctx, master: number, char: CharacterData): void {
  const st = stateOf(ctx, master);
  if (!st.supreme) return;
  const stats: Stats = { SPD_P: st.stacks * sv(char, 'ult', aglaeaLv(ctx, master, char, 'ult'), 0) };
  if (eid(ctx, master) >= 6) stats.Lightning_RES_PEN = E6_RES_PEN;
  const inst = ctx.status(master, SUPREME);
  if (inst) {
    inst.stats = stats;
    ctx.touch(master);
  } else {
    ctx.apply(master, { id: SUPREME, name: '至高之姿', kind: 'buff', stats, manualTurns: true, durationLabel: '衣匠在場' }, master);
  }
}

/** Set (or clear) a flat-ATK status on `unit`, refreshing the stat cache when the value moved. */
function setFlatAtk(ctx: Ctx, master: number, unit: number, value: number): void {
  const inst = ctx.status(unit, A2_ATK);
  if (value > 1e-9) {
    if (inst) {
      if (Math.abs((inst.stats?.ATK_C ?? 0) - value) > 1e-9) {
        inst.stats = { ATK_C: value };
        ctx.touch(unit);
      }
    } else {
      ctx.apply(unit, { id: A2_ATK, name: '短視之懲', kind: 'buff', stats: { ATK_C: value }, manualTurns: true, durationLabel: '至高之姿' }, master);
    }
  } else if (inst) {
    ctx.removeStatus(unit, A2_ATK);
  }
}

/**
 * 短視之懲: while 【至高之姿】 lasts, Aglaea and 衣匠 gain flat ATK equal to Aglaea SPD × 720% + 衣匠 SPD × 360%.
 * Re-synced from events (SPD and stacks move during the turn), never from inside a stats hook.
 */
function syncA2(ctx: Ctx, master: number): void {
  if (syncing) return;
  syncing = true;
  try {
    const st = stateOf(ctx, master);
    const memo = memoOnField(ctx, master);
    const active = st.supreme && memo >= 0 && ctx.alive(master);
    const value = active ? (ctx.stats(master).SPD ?? 0) * A2_PARAMS[0] + (ctx.stats(memo).SPD ?? 0) * A2_PARAMS[1] : 0;
    setFlatAtk(ctx, master, master, value);
    if (memo >= 0) setFlatAtk(ctx, master, memo, value);
  } finally {
    syncing = false;
  }
}

/** Leave 【至高之姿】 (衣匠 disappeared): drop the SPD / ATK / E6 statuses and stop the countdown. */
function leaveSupreme(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  if (!st.supreme) return;
  st.supreme = false;
  ctx.removeStatus(master, SUPREME);
  ctx.removeStatus(master, A2_ATK);
  ctx.touch(master);
  stopCountdown(ctx, master);
}

/** Start (or reset) the self-destruct countdown at its fixed SPD. */
function startCountdown(ctx: Ctx, master: number): void {
  const cd = countdownOf(ctx, master);
  if (cd < 0) return;
  modState<CountdownState>(ctx, cd, AGLAEA_COUNTDOWN_ID).active = true;
  ctx.touch(cd);
  // When the countdown itself is acting, endTurn resets its AV from its new SPD; writing it here is unnecessary.
  if (ctx.st.current !== cd) ctx.unit(cd).av = ctx.rules.cycleAv / COUNTDOWN_SPD;
}

/** Stop the countdown. While it is the acting unit endTurn derives its AV from the new 0 SPD (∞). */
function stopCountdown(ctx: Ctx, master: number): void {
  const cd = countdownOf(ctx, master);
  if (cd < 0) return;
  modState<CountdownState>(ctx, cd, AGLAEA_COUNTDOWN_ID).active = false;
  ctx.touch(cd);
  if (ctx.st.current !== cd) ctx.unit(cd).av = Number.POSITIVE_INFINITY;
}

/** The countdown's turn: 衣匠 self-destructs (the memospriteDisappear event then ends 【至高之姿】). */
function selfDestruct(ctx: Ctx, master: number): void {
  const memo = memoOnField(ctx, master);
  if (memo >= 0) {
    ctx.dismissMemosprite(memo);
    return;
  }
  stopCountdown(ctx, master);
}

/** Summon 衣匠: its initial SPD is 35% of Aglaea's SPD right now. Returns false when it is already on the field. */
function summonGarment(ctx: Ctx, master: number, char: CharacterData): boolean {
  const memo = memoOf(ctx, master);
  if (memo < 0) return false;
  const gs = modState<GarmentState>(ctx, memo, AGLAEA_MEMO_KIT_ID);
  gs.baseSpd = (ctx.stats(master).SPD ?? 0) * sv(char, 'talent', aglaeaLv(ctx, master, char, 'talent'), 3);
  return ctx.summonMemosprite(memo);
}

/** 衣匠's SPD: the summon-time snapshot plus the 淚水鍛造的匠軀 stacks. */
function garmentSpd(ctx: Ctx, master: number, memo: number): number {
  const gs = modState<GarmentState>(ctx, memo, AGLAEA_MEMO_KIT_ID);
  return gs.baseSpd + stateOf(ctx, master).stacks * MEMO_TALENT_SPD[memoTalentLv(ctx, master, memo) - 1];
}

/** Fill 衣匠's 淚水鍛造的匠軀 stacks to their cap at once (Cyrene's 獻予「浪漫」之詩). */
export function aglaeaRaiseStacks(ctx: Ctx, master: number, char: CharacterData): void {
  if (!ctx.alive(master)) return;
  const st = stateOf(ctx, master);
  st.stacks = stackCap(ctx, master);
  ctx.touch(master);
  refreshSupreme(ctx, master, char);
  syncA2(ctx, master);
}

// ---------------------------------------------------------------------------------------------
// 衣匠's inherited stats
// ---------------------------------------------------------------------------------------------

/** 衣匠's Max HP before its own in-battle modifiers: 天賦 金玫之指 — Aglaea Max HP × #5 + #6. */
function garmentHpBase(ctx: Ctx, master: number, char: CharacterData): number {
  const tl = aglaeaLv(ctx, master, char, 'talent');
  return (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', tl, 4) + sv(char, 'talent', tl, 5);
}

/**
 * Stats hook of 衣匠: inherits the memomaster's out-of-combat panel (base + traces + relic / light-cone stats and
 * the light cone's unconditional passive) for everything except SPD (summon-time snapshot + stacks) and HP (talent
 * formula). In-battle buffs on Aglaea are NOT inherited; 衣匠 tracks its own statuses.
 */
function garmentStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  const out: Stats = {};
  addStats(out, md.trace);
  addStats(out, md.equipment);
  for (const m of md.modules ?? []) {
    if (m.id.startsWith('lc:') && m.id.endsWith(':stats')) {
      const lcSt = m.stats?.(ctx, master);
      if (lcSt) addStats(out, lcSt);
    }
  }
  delete out.SPD_P;
  delete out.SPD_F;
  delete out.SPD_C;
  delete out.HP_P;
  delete out.HP_F;
  delete out.HP_C;
  out.HP_C = garmentHpBase(ctx, master, char);
  out.SPD_C = garmentSpd(ctx, master, self);
  // The master's core base values feed 衣匠's own percent zones (finished in `garmentStatsFrom`).
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

/** Second half of the inheritance: 衣匠's percent zones also scale the memomaster's base ATK / DEF and its own HP formula. */
function garmentStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    HP_C: garmentHpBase(ctx, master, char) * (pool.HP_P ?? 0),
    // base.SPD is 0; percentage SPD buffs scale the derived 衣匠 speed.
    SPD_C: garmentSpd(ctx, master, self) * (pool.SPD_P ?? 0),
  };
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/**
 * 衣匠 (Garmentmaker), the memosprite of 阿格萊雅. Not on the field at battle start: the kit's Skill / Ultimate /
 * technique summon it through `ctx.summonMemosprite`.
 *   - `summon: true` + `memosprite: true`: enemies can target it and "all allies" APIs include it.
 *   - Memosprite-skill damage is emitted with kind 'fua' (the engine has no memosprite-skill kind).
 *   - `skillLevels.skill` / `skillLevels.talent` set the 憖靈技 / 憖靈天賦 levels (default 6, +1 from E5 / E3).
 */
export function aglaeaGarmentDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Lightning';

  /** 刺紋之陷: single-target Lightning DMG plus adjacent DMG, preferring the marked enemy. */
  const snare: Ability = {
    id: 'snare',
    kind: 'fua',
    name: '刺紋之陷',
    sp: 0,
    energy: 0,
    use: (ctx, memo) => {
      const master = ctx.def(memo).master ?? -1;
      if (master < 0 || !ctx.alive(master)) return;
      const l = memoSkillLv(ctx, master, memo);
      const foes = ctx.enemiesOf(memo);
      if (!foes.length) return;
      const marked = markedEnemy(ctx, master);
      const t = marked >= 0 && foes.includes(marked) ? marked : foes[0];
      beginAttack(ctx, master);
      ctx.attack(memo, t, { element: el, kind: 'fua', scaling: { ATK: svp(MEMO_SNARE, l, 0) }, toughness: MEMO_SKILL_TOUGHNESS, name: '刺紋之陷' }, 'fua', '刺紋之陷');
      const adjacent = adjacentFoes(ctx, memo, t).filter((a) => ctx.alive(a));
      if (adjacent.length) ctx.attack(memo, adjacent, { element: el, kind: 'fua', scaling: { ATK: svp(MEMO_SNARE, l, 1) }, toughness: MEMO_SKILL_TOUGHNESS / 2, name: '刺紋之陷·相鄰' }, 'fua', '刺紋之陷·相鄰');
      ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: [t, ...adjacent], allyTargeted: false });
      // A memosprite has no Energy gauge: its skill restores Energy to the memomaster.
      ctx.gainEnergy(master, MEMO_SKILL_ENERGY, '憖靈技·刺紋之陷');
    },
  };

  const kit: Kit = {
    id: AGLAEA_MEMO_KIT_ID,
    name: '衣匠',
    createState: (): GarmentState => ({ baseSpd: 0 }),
    stats: (ctx, self) => garmentStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => garmentStatsFrom(ctx, self, pool, char),
    // 至高之姿: 衣匠免疫控制類負面狀態.
    immune: (ctx, self, spec) => {
      const master = ctx.def(self).master ?? -1;
      return spec.kind === 'control' && master >= 0 && stateOf(ctx, master).supreme;
    },
    abilities: { snare },
    options: () => [{ ability: 'snare', targets: [] }],
    decide: () => ({ ability: 'snare', targets: [] }),
  };

  return {
    key: `${AGLAEA_MEMO_KIT_ID}:${masterIndex}`,
    name: '衣匠',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: HP and SPD come from the talent (stats hooks); ATK / DEF / CRIT ... are inherited.
    base: { HP: 0, ATK: 0, DEF: 0, SPD: 0 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    memosprite: true,
    master: masterIndex,
    kit,
  };
}

/** The self-destruct countdown of 共舞吧，命定的衣匠: fixed 100 SPD while active, inactive (0 SPD) otherwise. */
export function aglaeaCountdownDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const kit: Kit = {
    id: AGLAEA_COUNTDOWN_ID,
    name: '衣匠自毀倒數',
    createState: (): CountdownState => ({ active: false }),
    stats: (ctx, self) => ({ SPD_C: modState<CountdownState>(ctx, self, AGLAEA_COUNTDOWN_ID).active ? 0 : -COUNTDOWN_SPD }),
    cannotAct: (ctx, self) => !modState<CountdownState>(ctx, self, AGLAEA_COUNTDOWN_ID).active,
    abilities: {
      expire: {
        id: 'expire',
        kind: 'fua',
        name: '衣匠自毀',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          if (!modState<CountdownState>(ctx, self, AGLAEA_COUNTDOWN_ID).active) return;
          selfDestruct(ctx, ctx.def(self).master ?? -1);
        },
      },
    },
    options: (ctx, self) => (modState<CountdownState>(ctx, self, AGLAEA_COUNTDOWN_ID).active ? [{ ability: 'expire', targets: [] }] : []),
    decide: () => ({ ability: 'expire', targets: [] }),
  };
  return {
    key: `${AGLAEA_COUNTDOWN_ID}:${masterIndex}`,
    name: '衣匠自毀倒數',
    side: 'ally',
    order: 104 + masterIndex,
    element: char.element,
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: COUNTDOWN_SPD },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    countdown: true,
    master: masterIndex,
    kit,
  };
}

// ---------------------------------------------------------------------------------------------
// 阿格萊雅
// ---------------------------------------------------------------------------------------------

export function aglaeaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';

  /** E6 盈虛無常的金線: joint-attack DMG bonus from the attacker's own SPD. */
  const e6Boost = (spd: number): number => {
    let boost = 0;
    for (let k = 0; k < E6_SPEED_TIERS.length; k++) if (spd > E6_SPEED_TIERS[k]) boost = E6_DMG_TIERS[k];
    return boost;
  };

  /** One hit of the joint attack 孤鋒千吻, dealt by Aglaea or by 衣匠 with its own stats. */
  const jointHit = (ctx: Ctx, self: number, unit: number, target: number | undefined, mult: number, toughness: number, name: string): void => {
    if (target === undefined || !ctx.alive(target)) return;
    const boost = eid(ctx, self) >= 6 && stateOf(ctx, self).supreme ? e6Boost(ctx.stats(unit).SPD ?? 0) : 0;
    ctx.attack(unit, target, { element: el, kind: 'basic', scaling: { ATK: mult }, toughness, ...(boost > 0 ? { dmgBoost: boost } : {}), name }, 'basic', name);
  };

  /** 刺紋之蜜: Lightning DMG equal to #1[i]% of Aglaea's ATK to one enemy; the target gets 【間隙織線】. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      beginAttack(ctx, self);
      // 金玫之指: the mark is only inflicted while 衣匠 is on the field.
      if (memoOnField(ctx, self) >= 0) applyMark(ctx, self, t);
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', aglaeaLv(ctx, self, char, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 孤鋒千吻: joint attack of Aglaea and 衣匠 on the target and its neighbours (no Skill Point). */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: '孤鋒千吻',
    energy: ENHANCED_BASIC_ENERGY,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const row = ENHANCED_BASIC[aglaeaLv(ctx, self, char, 'basic') - 1];
      const memo = memoOnField(ctx, self);
      beginAttack(ctx, self);
      if (memo >= 0) applyMark(ctx, self, t);
      jointHit(ctx, self, self, t, row[0], ENHANCED_BASIC_TOUGHNESS / 2, '孤鋒千吻·阿格萊雅');
      if (memo >= 0) jointHit(ctx, self, memo, t, row[2], ENHANCED_BASIC_TOUGHNESS / 2, '孤鋒千吻·衣匠');
      for (const a of adjacentFoes(ctx, self, t)) {
        if (!ctx.alive(a)) continue;
        jointHit(ctx, self, self, a, row[1], ENHANCED_BASIC_TOUGHNESS / 4, '孤鋒千吻·相鄰·阿格萊雅');
        if (memo >= 0) jointHit(ctx, self, memo, a, row[3], ENHANCED_BASIC_TOUGHNESS / 4, '孤鋒千吻·相鄰·衣匠');
      }
    },
  };

  /** 高舉吧，昇華的名諱: heal 衣匠; when it is absent, summon it and act immediately. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: SKILL_ENERGY,
    sp: -1,
    use: (ctx, self) => {
      const memo = memoOnField(ctx, self);
      if (memo < 0) {
        if (summonGarment(ctx, self, char)) ctx.advance(self, 1);
        return;
      }
      ctx.heal(self, memo, {}, ctx.unit(memo).maxHp * sv(char, 'skill', aglaeaLv(ctx, self, char, 'skill'), 0));
    },
  };

  /** 共舞吧，命定的衣匠: summon / fully heal 衣匠, enter 【至高之姿】, start the countdown, act immediately. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const memo = memoOnField(ctx, self);
      if (memo < 0) {
        summonGarment(ctx, self, char);
      } else {
        ctx.unit(memo).hp = ctx.unit(memo).maxHp;
        ctx.touch(memo);
      }
      st.supreme = true;
      ctx.touch(self);
      refreshSupreme(ctx, self, char);
      const onField = memoOnField(ctx, self);
      if (onField >= 0 && eid(ctx, self) >= 6) ctx.apply(onField, { id: MEMO_E6, name: '盈虛無常的金線', kind: 'buff', stats: { Lightning_RES_PEN: E6_RES_PEN }, manualTurns: true, durationLabel: '至高之姿' }, self);
      // 倒數計時存在期間再次施放終結技將重置倒數計時.
      startCountdown(ctx, self);
      ctx.advance(self, 1);
      syncA2(ctx, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·披星百裂：進入戰鬥後召喚憖靈衣匠，恢復 30 點能量並攻擊敵方全體');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): AglaeaState => ({ supreme: false, mark: -1, stacks: 0, e2: 0, tech: false, procDone: false, e1Done: false, stackDone: false }),
    abilities: { basic, basicEnh, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const ability = stateOf(ctx, self).supreme ? 'basicEnh' : 'basic';
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability, targets: [t] }));
      if (ctx.st.sp >= 1 && !stateOf(ctx, self).supreme) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      const marked = markedEnemy(ctx, self);
      const target = marked >= 0 && foes.includes(marked) ? marked : foes[0];
      const memo = memoOnField(ctx, self);
      if (stateOf(ctx, self).supreme) return { ability: 'basicEnh', targets: [target] };
      if (ctx.st.sp >= 1 && memo < 0) return { ability: 'skill', targets: [] };
      if (ctx.st.sp >= 2 && memo >= 0 && ctx.unit(memo).hp < ctx.unit(memo).maxHp * 0.5) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [target] };
    },
    modifyHit: (ctx, self, mods) => {
      // E2 行舟命運的眼瞼: Aglaea and 衣匠 ignore 14% DEF per stack.
      mods.defIgnore += E2_DEF_IGNORE * stateOf(ctx, self).e2;
    },
    modifyMemospriteHit: (ctx, self, _src, mods) => {
      mods.defIgnore += E2_DEF_IGNORE * stateOf(ctx, self).e2;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'afterAttack') {
        if (!ctx.alive(self)) return;
        const marked = markedEnemy(ctx, self);
        if (marked < 0 || !event.targets.includes(marked)) return;
        if (event.unit === self) {
          // E1 飄曳金星的行列: attacking the marked target restores 20 Energy (once per attack action).
          if (!st.e1Done && eid(ctx, self) >= 1) {
            st.e1Done = true;
            ctx.restoreEnergy(self, E1_ENERGY, '星魂1·飄曳金星的行列');
          }
          // E4 大理石內的閃爍: Aglaea's attack on the marked target also gives 衣匠 a SPD stack.
          if (!st.stackDone && eid(ctx, self) >= 4) {
            st.stackDone = true;
            addMemoStack(ctx, self, char);
          }
          // 天賦 金玫之指: after attacking the marked enemy, Additional Lightning DMG equal to #1[i]% ATK,
          // while 衣匠 is on the field.
          if (!st.procDone && memoOnField(ctx, self) >= 0) {
            st.procDone = true;
            ctx.hit(self, marked, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', aglaeaLv(ctx, self, char, 'talent'), 0) }, name: '金玫之指·附加' });
            ctx.gainEnergy(self, TALENT_PROC_ENERGY, '金玫之指');
          }
          return;
        }
        const memo = memoOf(ctx, self);
        if (event.unit !== memo) return;
        // 衣匠 attacked the marked enemy: E1 Energy, and a 淚水鍛造的匠軀 stack.
        if (!st.e1Done && eid(ctx, self) >= 1) {
          st.e1Done = true;
          ctx.restoreEnergy(self, E1_ENERGY, '星魂1·飄曳金星的行列');
        }
        if (!st.stackDone) {
          st.stackDone = true;
          addMemoStack(ctx, self, char);
        }
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        // 衣匠 disappears with its memomaster; nothing is restored to a fallen Aglaea.
        if (st.supreme) leaveSupreme(ctx, self);
        else stopCountdown(ctx, self);
        return;
      }
      if (!ctx.alive(self)) return;
      const e = eid(ctx, self);
      const memo = memoOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // A6 飛馳之陽: 戰鬥開始時，若自身能量不足50%，恢復自身能量至50%.
          const max = ctx.def(self).maxEnergy;
          const floor = A6_PARAMS[1] * max;
          if (ctx.unit(self).energy < floor - 1e-9) ctx.restoreEnergy(self, floor - ctx.unit(self).energy, '行跡·飛馳之陽');
          if (st.tech) {
            st.tech = false;
            summonGarment(ctx, self, char);
            ctx.restoreEnergy(self, TECHNIQUE_PARAMS[1], TECHNIQUE_NAME);
            const foes = ctx.enemiesOf(self);
            if (foes.length) ctx.attack(self, foes, { element: el, kind: 'technique', scaling: { ATK: TECHNIQUE_PARAMS[0] }, toughness: TECHNIQUE_TOUGHNESS, name: TECHNIQUE_NAME }, 'technique', TECHNIQUE_NAME);
            // 隨後使敵方隨機目標陷入【間隙織線】狀態.
            const random = pick(ctx, ctx.enemiesOf(self));
            if (random !== undefined) applyMark(ctx, self, random);
          }
          break;
        }
        case 'memospriteSummon':
          if (event.unit === memo) {
            // 飛馳之夏: 衣匠被召喚時，使自身行動提前100%.
            ctx.advance(memo, MEMO_SUMMON_ADVANCE);
            ctx.touch(memo);
            if (st.supreme) {
              refreshSupreme(ctx, self, char);
              if (e >= 6) ctx.apply(memo, { id: MEMO_E6, name: '盈虛無常的金線', kind: 'buff', stats: { Lightning_RES_PEN: E6_RES_PEN }, manualTurns: true, durationLabel: '至高之姿' }, self);
            }
            syncA2(ctx, self);
          }
          break;
        case 'memospriteDisappear':
          if (event.unit === memo) {
            // A4 織運之竭: up to 1 SPD stack is kept while 衣匠 is absent (E4 raises the cap, not the retention).
            st.stacks = Math.min(st.stacks, A4_KEPT_STACKS);
            leaveSupreme(ctx, self);
            ctx.removeStatus(self, A2_ATK);
            // 枯草之盈: 衣匠消失時，使阿格萊雅恢復20點能量.
            ctx.restoreEnergy(self, MEMO_DISAPPEAR_ENERGY, '枯草之盈');
            ctx.touch(self);
          }
          break;
        case 'unitDown':
          // A memosprite has no Energy gauge: the Energy it would earn goes to its memomaster.
          if (memo >= 0 && event.source === memo && ctx.isEnemy(event.unit)) ctx.gainEnergy(self, ctx.rules.killEnergy, '衣匠擊敗敵人');
          break;
        case 'damage':
          if (memo >= 0 && event.target === memo && ctx.isEnemy(event.source) && isAttack(event.kind)) ctx.gainEnergy(self, ctx.rules.hitEnergy, '衣匠受到攻擊');
          break;
        case 'turnStart':
          // E2 行舟命運的眼瞼: +1 stack when Aglaea or 衣匠 acts.
          if (e >= 2 && (event.unit === self || event.unit === memo) && st.e2 < E2_MAX_STACKS) st.e2 += 1;
          if (memo >= 0) ctx.touch(memo);
          syncA2(ctx, self);
          break;
        case 'abilityStart':
          // E2 lasts until any unit other than Aglaea and 衣匠 actively uses an ability (its own turn or Ultimate).
          if (event.unit !== self && event.unit !== memo && !ctx.def(event.unit).countdown && (event.via === 'turn' || event.via === 'ult') && st.e2 > 0) st.e2 = 0;
          break;
        case 'turnEnd':
          syncA2(ctx, self);
          break;
        case 'statusApplied':
          if (event.target === self || event.target === memo) syncA2(ctx, self);
          break;
        default:
          break;
      }
    },
  };
}
