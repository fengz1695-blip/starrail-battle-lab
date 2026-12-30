import type { Ability, Ctx, Element, HitResult, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, hasWeakness, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 白厄 Phainon (1408) — Destruction / Physical.
 *
 * 火種 (Coreflame) is his meter: the energy pool holds it (maxEnergy = char.maxSp = 12),
 * `energyGain` is 0 (abilities grant no ordinary Energy), the Ultimate unlocks at 12 and costs 12,
 * and points gained past 12 are kept as overflow (3 max; E6 uncapped) and converted back into
 * 火種 when the transformation ends.
 *
 * Ultimate 永劫燔世，其將背負 transforms him into 卡厄斯蘭那, opens the domain 【時墟鐵墓】
 * (all enemies always have Physical Weakness), gives him 8 extra turns at 60% of his base SPD
 * (E1: 66% + 1.5% per enemy defeated this battle, cap 84%) and at the start of the last extra
 * turn launches the final strike (params[0] ATK split evenly among all enemies). During the
 * form he uses the transformed kit from raw skills 140805/140808/140809/140811 (not present in
 * the generated CharacterData): 創生•血棘渡亡 (enhanced Basic), 災厄•弒魂焚詔 and 支柱•死星天裁.
 *
 * Approximations / omissions (also listed in the final report):
 *  - The domain's "other teammates leave the field and cannot act" is applied by `aura:1408domain`
 *    in team.ts (`offField` + `cannotAct` on the other allies; the engine treats an off-field
 *    unit's summons the same way). Battles built without `buildTeamDefs` only get Phainon's
 *    side is modelled: the domain status, the Physical Weakness implanted on every enemy
 *    (re-implanted on new enemies/waves and removed when the form ends — removal is an
 *    interpretation), the extra-turn sequence and the final strike.
 *  - Khaslana's "8 extra turns" are scheduled with `ctx.scheduleExtraTurn` at 10000 / transformed
 *    SPD, so the time between them elapses on the action bar (60% of base SPD; 66%–84% with E1)
 *    and enemies act in between. The engine does not consume turn-based status durations on
 *    extra turns.
 *  - "If it is currently an ally's turn, extend that ally's buffs by 1 turn and end that turn":
 *    the buff extension is implemented when the Ultimate is used during a kept turn
 *    (`ctx.st.current` is another ally); ending that ally's turn is not possible from the Ctx API.
 *  - 火種 is treated as not accumulating while transformed (interpretation; Khaslana's talent
 *    replaces Phainon's talent, so 此身為炬's +1 火種 / CD buff do not trigger in the form).
 *  - The final strike's 20 toughness is applied to every enemy (the Ultimate lists toughness 20;
 *    the split itself is listed once).
 *  - Multi-hit toughness distribution is not in the data: 創生•血棘渡亡 main 30 / adjacent 15
 *    (wiki lists 30 only; adjacent halves like other Blast attacks), 黎明創世 main 20 / adjacent
 *    10 (CharacterData lists 20 only), 災厄•弒魂焚詔's counter 10 / bounces 0, 支柱•死星天裁's 20
 *    on its first hit only.
 *  - 創生•血棘渡亡 grants no Skill Point (the wiki template leaves its SP field empty; assumed 0).
 *  - E2's extra turn is an immediate 0-AV bonus turn taken right after the extra turn that
 *    consumed 4 毀傷 (it is not scheduled at the transformed SPD).
 *  - The technique's "technique point cap +3" and "costs 2 technique points" need rules/team
 *    integration; `TECHNIQUE_TYPE_OVERRIDE` classifies it as 'attack', so the engine runs it only
 *    when Phainon initiates the battle. The technique's 20 toughness (from the data's technique
 *    entry) is applied to the wave-start 200% damage (approximation).
 *  - A teammate's Energy-restoring ability is detected through the `energyRestore` event while that
 *    teammate's ability frame is open; the raw Energy restore is undone (the meter is not Energy)
 *    and replaced by A4's +1 火種, which therefore also triggers at the 12/12 cap.
 */

/** Raw 140805 命運•此軀即神 (Khaslana's Talent), copied verbatim from mar7th character_skills. */
const KHASLANA_TALENT_TABLE: number[][] = [
  [4, 0.25, 0.125, 0.4, 1.35, 0.15, 0.2],
  [4, 0.25, 0.125, 0.44, 1.485, 0.15, 0.2],
  [4, 0.25, 0.125, 0.48, 1.62, 0.15, 0.2],
  [4, 0.25, 0.125, 0.52, 1.755, 0.15, 0.2],
  [4, 0.25, 0.125, 0.56, 1.89, 0.15, 0.2],
  [4, 0.25, 0.125, 0.6, 2.025, 0.15, 0.2],
  [4, 0.25, 0.125, 0.65, 2.1938, 0.15, 0.2],
  [4, 0.25, 0.125, 0.7, 2.3625, 0.15, 0.2],
  [4, 0.25, 0.125, 0.75, 2.5312, 0.15, 0.2],
  [4, 0.25, 0.125, 0.8, 2.7, 0.15, 0.2],
  [4, 0.25, 0.125, 0.84, 2.835, 0.15, 0.2],
  [4, 0.25, 0.125, 0.88, 2.97, 0.15, 0.2],
  [4, 0.25, 0.125, 0.92, 3.105, 0.15, 0.2],
  [4, 0.25, 0.125, 0.96, 3.24, 0.15, 0.2],
  [4, 0.25, 0.125, 1, 3.375, 0.15, 0.2],
];

/** Raw 140808 創生•血棘渡亡 (enhanced Basic): [main % ATK, adjacent % ATK, 毀傷 gained]. */
const KHASLANA_BASIC_TABLE: number[][] = [
  [1.25, 0.375, 2],
  [1.5, 0.45, 2],
  [1.75, 0.525, 2],
  [2, 0.6, 2],
  [2.25, 0.675, 2],
  [2.5, 0.75, 2],
  [2.75, 0.825, 2],
  [3, 0.9, 2],
  [3.25, 0.975, 2],
  [3.5, 1.05, 2],
];

/**
 * Raw 140809 災厄•弒魂焚詔: [AoE % ATK, DMG taken reduction, extra hits,
 * extra hit % ATK, counter multiplier increase per 弒魂之熾 stack].
 */
const CALAMITY_TABLE: number[][] = [
  [0.2, 0.75, 4, 0.15, 0.2],
  [0.22, 0.75, 4, 0.165, 0.2],
  [0.24, 0.75, 4, 0.18, 0.2],
  [0.26, 0.75, 4, 0.195, 0.2],
  [0.28, 0.75, 4, 0.21, 0.2],
  [0.3, 0.75, 4, 0.225, 0.2],
  [0.325, 0.75, 4, 0.2437, 0.2],
  [0.35, 0.75, 4, 0.2625, 0.2],
  [0.375, 0.75, 4, 0.2812, 0.2],
  [0.4, 0.75, 4, 0.3, 0.2],
  [0.42, 0.75, 4, 0.315, 0.2],
  [0.44, 0.75, 4, 0.33, 0.2],
  [0.46, 0.75, 4, 0.345, 0.2],
  [0.48, 0.75, 4, 0.36, 0.2],
  [0.5, 0.75, 4, 0.375, 0.2],
];

/**
 * Raw 140811 支柱•死星天裁: [%(ATK) split evenly among all enemies when 4 毀傷 are consumed,
 * % ATK per hit, hits per 毀傷 consumed, 毀傷 threshold for the split, max total % ATK].
 */
const PILLAR_TABLE: number[][] = [
  [2.25, 0.225, 4, 4, 5.85],
  [2.475, 0.2475, 4, 4, 6.435],
  [2.7, 0.27, 4, 4, 7.02],
  [2.925, 0.2925, 4, 4, 7.605],
  [3.15, 0.315, 4, 4, 8.19],
  [3.375, 0.3375, 4, 4, 8.775],
  [3.6562, 0.3656, 4, 4, 9.5062],
  [3.9375, 0.3937, 4, 4, 10.2375],
  [4.2188, 0.4219, 4, 4, 10.9688],
  [4.5, 0.45, 4, 4, 11.7],
  [4.725, 0.4725, 4, 4, 12.285],
  [4.95, 0.495, 4, 4, 12.87],
  [5.175, 0.5175, 4, 4, 13.455],
  [5.4, 0.54, 4, 4, 14.04],
  [5.625, 0.5625, 4, 4, 14.625],
];

/** Raw 140807 終結之始 (technique): [wave-start % ATK, 毀傷, ally Energy, Skill Points]. */
const TECHNIQUE_ATK = 2.0;
const TECHNIQUE_RUIN = 2;
const TECHNIQUE_ENERGY = 25;
const TECHNIQUE_SP = 1;

/** Talent 140804 params[3]: 火種 needed to activate the Ultimate. */
const ULT_COST = 12;
/** 毀傷 cap (wiki: biligame / hsrarchive); retained outside the transformation. */
const RUIN_CAP = 7;
/** Talent params[2]: overflow cap without E6. */
const OVERFLOW_CAP = 3;
/** E6 removes the overflow cap; finite stand-in so battle state stays JSON-serialisable. */
const E6_OVERFLOW_LIMIT = 999;

/** Trace 1408101 (A2): battle start +params[1] 火種, transform end +params[0] 火種. */
const A2_START = 1;
const A2_END = 3;
/** Trace 1408102 (A4): params [DMG %, turns, 火種 from ally Energy restore]. */
const A4_DMG = 0.45;
const A4_TURNS = 4;
const A4_ENERGY_KINDLING = 1;
/** Trace 1408103 (A6): params [ATK %, max stacks]. */
const A6_ATK = 0.5;
const A6_MAX_STACKS = 2;

/** Toughness values from biligame (削韧值); see the approximation notes above. */
const KHASLANA_BASIC_TOUGHNESS = 30;
const KHASLANA_BASIC_ADJ_TOUGHNESS = 15;
const SKILL_ADJ_TOUGHNESS = 10;
const CALAMITY_TOUGHNESS = 10;
const PILLAR_TOUGHNESS = 20;
const TECHNIQUE_TOUGHNESS = 20;

/** E1: extra-turn speed ratio 66% + 1.5% per enemy defeated this battle, capped at 84%. */
const E1_SPEED_BASE = 0.66;
const E1_SPEED_PER_DEFEAT = 0.015;
const E1_SPEED_CAP = 0.84;
const E1_CD = 0.5;
const E1_CD_TURNS = 3;
/** E2: Physical RES PEN while transformed and the 毀傷 cost that grants the extra turn. */
const E2_RES_PEN = 0.2;
const E2_EXTRA_TURN_COST = 4;
/** E4: extra 弒魂之熾 stacks on casting 災厄•弒魂焚詔. */
const E4_STACKS = 4;
/** E6: extra 火種 at battle start and true damage ratio after 支柱•死星天裁. */
const E6_START = 6;
const E6_TRUE_RATIO = 0.36;

const DOMAIN = 'phainon:domain';
const TALENT_CD = 'phainon:talentCd';
const A4 = 'phainon:a4';
const A6 = 'phainon:a6';
const E1 = 'phainon:e1';
const SOULSCORCH = 'phainon:soulscorch';
const FINAL_LOCK = 'phainon:finalLock';
const END_SPD = 'phainon:endSpd';
const PHAINON_KIT_ID = 'char:1408';
const PHAINON_POEM = 'phainon:poem';
const PHAINON_BURN = 'phainon:burn';

const NAME_BASIC = '逐火救世，行則將至';
const NAME_KHASLANA_BASIC = '創生•血棘渡亡';
const NAME_CALAMITY = '災厄•弒魂焚詔';
const NAME_PILLAR = '支柱•死星天裁';
const NAME_FINAL_STRIKE = '最後一擊';
const NAME_TECHNIQUE = '終結之始';
const NAME_E6_TRUE = '星魂6·蝕火殘陽';

export interface PhainonState {
  /** 火種 gained past the 12-point meter cap (0–3; E6 uncapped, stored with a large finite cap). */
  overflow: number;
  /** 毀傷, 0–RUIN_CAP; retained outside the transformation. */
  ruin: number;
  /** 卡厄斯蘭那 form active. */
  transformed: boolean;
  /** Khaslana extra turns still to run (8 from the Ultimate; E2 adds one). */
  extraTurnsLeft: number;
  /** 弒魂之熾 stacks. */
  soulscorch: number;
  /** Enemies forced to act by 災厄•弒魂焚詔 that have not finished their turn yet. */
  forcedPending: number[];
  /** A 災厄•弒魂焚詔 counter is waiting for those enemies to finish acting. */
  awaitingCounter: boolean;
  /** Enemies defeated this battle (E1 speed ratio). */
  defeated: number;
  /** The generic starting-energy ratio has been cleared (the meter only holds 火種). */
  started: boolean;
  /** Technique was used: enter-battle and wave-start effects are active. */
  tech: boolean;
  /** Open ability frames, for "becomes the target of another unit's ability" detection. */
  frames: { actor: number; targetedSelf: boolean }[];
  /** `turnSeq` of the last A4 trigger (once per turn). */
  a4Turn: number;
  /** E2: next extra turn granted by consuming 4 毀傷 is an immediate 0-AV bonus turn. */
  e2ImmediateNext?: boolean;
  /** Our own 火種 restore is emitting an `energy` event; ignore it. */
  internalGain: boolean;
  /** Enemies whose Physical weakness the domain implanted. */
  implanted: number[];
  /** 獻予「負世」之詩: 德謬歌's memosprite-skill level when cast (0 = inactive). */
  poemLv: number;
  /** 【永續的燃燒】 active for the current Khaslana transformation. */
  everlastingBurn: boolean;
  /** CRIT DMG from 火種 above 12 at transformation (獻予「負世」之詩). */
  poemTransformCd: number;
}

/** 1141521 獻予「負世」之詩 constants / level curves (德謬歌 memosprite-skill level 1–10). */
const POEM_KINDLING = 6;
const POEM_RUIN = 4;
const POEM_HP_COST = 0.15;
const POEM_HITS = 5;
const poemCr = (l: number): number => 0.08 + 0.016 * (Math.min(10, Math.max(1, l)) - 1);
const poemHitAtk = (l: number): number => 0.05 + 0.01 * (Math.min(10, Math.max(1, l)) - 1);
const poemCdPer = (l: number): number => 0.06 + 0.012 * (Math.min(10, Math.max(1, l)) - 1);
const poemCdMax = (l: number): number => 0.36 + 0.072 * (Math.min(10, Math.max(1, l)) - 1);

function phainonStateOf(ctx: Ctx, self: number): PhainonState {
  return modState<PhainonState>(ctx, self, PHAINON_KIT_ID);
}

/** CRIT DMG at transformation from 火種 above 12 (per excess point, capped). */
function phainonPoemCdBonus(overflow: number, poemLv: number): number {
  if (poemLv <= 0) return 0;
  return Math.min(poemCdMax(poemLv), Math.max(0, overflow) * poemCdPer(poemLv));
}

/** Add 火種 to the meter (energy pool, capped at maxEnergy) and to overflow past the cap. */
function phainonAddKindling(ctx: Ctx, self: number, amount: number, reason: string): void {
  if (amount <= 0 || !ctx.alive(self)) return;
  const st = phainonStateOf(ctx, self);
  // 火種 does not accumulate while Khaslana is on the field (interpretation).
  if (st.transformed) {
    ctx.note(`卡厄斯蘭那形態下【火種】不累積（${reason}）`);
    return;
  }
  const max = ctx.def(self).maxEnergy;
  const room = Math.max(0, max - ctx.unit(self).energy);
  const toMeter = Math.min(room, amount);
  const excess = amount - toMeter;
  const prev = st.internalGain;
  st.internalGain = true;
  try {
    if (toMeter > 0) ctx.restoreEnergy(self, toMeter, reason, true);
  } finally {
    st.internalGain = prev;
  }
  if (excess > 1e-9) {
    const cap = eid(ctx, self) >= 6 ? E6_OVERFLOW_LIMIT : OVERFLOW_CAP;
    const before = st.overflow;
    st.overflow = Math.min(cap, st.overflow + excess);
    if (st.overflow > before) {
      ctx.note(`【火種】溢出 +${(st.overflow - before).toFixed(1)}（${st.overflow}/${cap === E6_OVERFLOW_LIMIT ? '無上限' : cap}）`);
    }
    ctx.touch(self);
  }
}

/** 昔漣 獻予「負世」之詩: grant 6 火種; Khaslana gains 【永續的燃燒】 on transforming. */
export function phainonApplyPoem(ctx: Ctx, target: number, poemLv: number, source = -1): void {
  if (!ctx.alive(target)) return;
  const st = phainonStateOf(ctx, target);
  st.poemLv = Math.min(10, Math.max(1, Math.round(poemLv)));
  ctx.apply(target, { id: PHAINON_POEM, name: '獻予「負世」之詩', kind: 'buff', manualTurns: true, durationLabel: '整場生效' }, source);
  ctx.touch(target);
  phainonAddKindling(ctx, target, POEM_KINDLING, '獻予「負世」之詩');
  if (st.transformed) {
    st.everlastingBurn = true;
    st.poemTransformCd = Math.max(st.poemTransformCd, phainonPoemCdBonus(st.overflow, st.poemLv));
    if (!ctx.status(target, PHAINON_BURN)) {
      ctx.apply(target, { id: PHAINON_BURN, name: '永續的燃燒', kind: 'buff', manualTurns: true, durationLabel: '變身期間' }, source);
    }
    ctx.touch(target);
  }
}

export function phainonKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';

  // E3: Ultimate +2, Basic +1. E5: Skill +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): PhainonState => phainonStateOf(ctx, self);

  // ---------------------------------------------------------------------------------------------
  // 火種 / 毀傷 / 弒魂之熾 helpers
  // ---------------------------------------------------------------------------------------------
  const addKindling = (ctx: Ctx, self: number, amount: number, reason: string): void => phainonAddKindling(ctx, self, amount, reason);

  /** Gain 毀傷 (cap 7, retained outside the transformation). */
  const addRuin = (ctx: Ctx, self: number, amount: number): void => {
    if (amount <= 0) return;
    const st = stateOf(ctx, self);
    st.ruin = Math.min(RUIN_CAP, st.ruin + amount);
    ctx.touch(self);
    ctx.note(`【毀傷】+${amount} → ${st.ruin}/${RUIN_CAP}`);
  };

  const applySoulscorch = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'skill');
    ctx.apply(
      self,
      {
        id: SOULSCORCH,
        name: '弒魂之熾',
        kind: 'buff',
        stats: { DMG_REDUCTION: svp(CALAMITY_TABLE, l, 1) },
        durationLabel: '直到反擊',
      },
      self,
    );
  };

  const clearSoulscorch = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.soulscorch = 0;
    st.awaitingCounter = false;
    st.forcedPending = [];
    ctx.removeStatus(self, SOULSCORCH);
    ctx.touch(self);
  };

  /** Khaslana's Talent: after launching an attack, heal params[6] (20%) Max HP. */
  const healAfterAttack = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const tl = lv(ctx, self, 'talent');
    const maxHp = ctx.unit(self).maxHp;
    const ratio = svp(KHASLANA_TALENT_TABLE, tl, 6);
    if (ratio > 0 && maxHp > 0) ctx.heal(self, self, {}, ratio * maxHp);
  };

  // ---------------------------------------------------------------------------------------------
  // Khaslana form: domain, transformation and the final strike
  // ---------------------------------------------------------------------------------------------
  /** Domain 【時墟鐵墓】: every enemy has Physical Weakness while the form is active. */
  const domainImplant = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    if (hasWeakness(ctx, target, el)) return;
    if (ctx.implantWeakness(target, el, self)) {
      const st = stateOf(ctx, self);
      if (!st.implanted.includes(target)) {
        st.implanted.push(target);
        ctx.touch(self);
      }
    }
  };

  /**
   * Final strike: params[0] ATK Physical Ultimate DMG split evenly among all enemies. Each
   * remaining Khaslana extra turn lowers the multiplier by params[2] (12.5%) of the original.
   */
  const performFinalStrike = (ctx: Ctx, self: number, remainingExtraTurns: number): void => {
    const ul = lv(ctx, self, 'ult');
    const tl = lv(ctx, self, 'talent');
    const baseMult = sv(char, 'ult', ul, 0);
    const reduction = svp(KHASLANA_TALENT_TABLE, tl, 2);
    const factor = Math.max(0, 1 - reduction * Math.max(0, remainingExtraTurns));
    const enemies = ctx.enemiesOf(self);
    if (enemies.length === 0 || baseMult <= 0) return;
    const each = (baseMult * factor) / enemies.length;
    ctx.attack(
      self,
      [...enemies],
      {
        element: el,
        kind: 'ult',
        scaling: { ATK: each },
        // Ult toughness 20; the split is a single listed value, approximated as 20 per enemy.
        toughness: char.skills.ult?.toughness ?? 20,
        name: NAME_FINAL_STRIKE,
      },
      'ult',
      NAME_FINAL_STRIKE,
    );
    ctx.note(
      `最後一擊：${(baseMult * factor * 100).toFixed(0)}% 攻擊力由 ${enemies.length} 名敵人平分（剩餘額外回合 ${Math.max(0, remainingExtraTurns)}，倍率係數 ${factor.toFixed(3)}）`,
    );
    healAfterAttack(ctx, self);
  };

  /** End the transformation: domain closes, overflow 火種 returns, A2 +3 火種, A6 stack, ally SPD. */
  const endTransform = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.transformed) return;
    const tl = lv(ctx, self, 'talent');
    st.transformed = false;
    st.extraTurnsLeft = 0;
    st.awaitingCounter = false;
    st.forcedPending = [];
    st.soulscorch = 0;
    st.everlastingBurn = false;
    st.poemTransformCd = 0;
    ctx.removeStatus(self, DOMAIN);
    ctx.removeStatus(self, SOULSCORCH);
    ctx.removeStatus(self, PHAINON_BURN);
    // Withdraw the domain's Physical weakness claims (keeps implants still held by other sources).
    for (const t of st.implanted) {
      if (t < 0 || t >= ctx.count()) continue;
      ctx.removeWeaknessImplant(t, el);
      ctx.touch(t);
    }
    st.implanted = [];
    const selfUnit = ctx.unit(self);
    selfUnit.extraNext = false;
    selfUnit.resumeAv = undefined;
    selfUnit.scheduledExtraAv = undefined;
    ctx.touch(self);
    // 此身為炬: when the transformation ends, 火種 is regained from the overflow points.
    const overflow = st.overflow;
    if (overflow > 0) {
      st.overflow = 0;
      addKindling(ctx, self, overflow, '火種·溢出返還');
    }
    // A2 行向世界終點: +3 火種 when the transformation ends.
    addKindling(ctx, self, A2_END, '行跡·行向世界終點');
    // A6 照見英雄本色: ATK +50% when the transformation ends (max 2 stacks).
    ctx.apply(self, { id: A6, name: '照見英雄本色', kind: 'buff', stats: { ATK_P: A6_ATK }, maxStacks: A6_MAX_STACKS }, self);
    // Khaslana's Talent: all allies' SPD +15% for 1 turn. Extra turns do not tick status durations,
    // so only extend to 2 turns if applied during `a`'s non-extra turn.
    const spdP = svp(KHASLANA_TALENT_TABLE, tl, 5);
    for (const a of ctx.alliesOf(self)) {
      ctx.apply(
        a,
        { id: END_SPD, name: '命運•此軀即神·速度提升', kind: 'buff', stats: { SPD_P: spdP }, turns: ctx.st.current === a && !ctx.st.currentIsExtra ? 2 : 1 },
        self,
      );
    }
    ctx.note('變身結束：返還溢出【火種】、行跡 +3【火種】、A6 攻擊力 +50%、我方全體速度 +15%');
  };

  /** Cast the Ultimate: transform into Khaslana and open the domain. */
  const enterTransform = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.transformed) return;
    const ul = lv(ctx, self, 'ult');
    const tl = lv(ctx, self, 'talent');
    // "If it is currently an ally target's turn, extend all of that target's buffs by 1 turn and
    // end that turn." In this engine an ultimate can only be inserted during a kept turn
    // (`ctx.st.current` is that ally); the buff extension is applied, ending the turn is not
    // possible from the Ctx API and is noted as an approximation.
    const cur = ctx.st.current;
    if (cur >= 0 && cur !== self && ctx.def(cur).side === 'ally') {
      let extended = 0;
      for (const s of ctx.unit(cur).statuses) {
        if (s.kind === 'buff' && s.remaining !== undefined && !s.manualTurns) {
          s.remaining += 1;
          extended += 1;
        }
      }
      if (extended > 0) ctx.touch(cur);
      ctx.note(`卡厄斯蘭那登場：${ctx.def(cur).name} 的 ${extended} 個增益延長 1 回合（未模擬結束其回合）`);
    }
    st.transformed = true;
    st.extraTurnsLeft = Math.max(1, Math.round(sv(char, 'ult', ul, 3))); // 8 extra turns
    st.awaitingCounter = false;
    st.forcedPending = [];
    ctx.touch(self);
    // Domain 【時墟鐵墓】: every enemy always has Physical Weakness.
    ctx.apply(self, { id: DOMAIN, name: '時墟鐵墓', kind: 'buff', durationLabel: '變身期間' }, self);
    for (const t of ctx.enemiesOf(self)) domainImplant(ctx, self, t);
    // Khaslana's Talent: gains params[0] (4) 毀傷 on transforming.
    addRuin(ctx, self, Math.round(svp(KHASLANA_TALENT_TABLE, tl, 0)));
    // 獻予「負世」之詩: 【永續的燃燒】 on transforming; excess 火種 above 12 raises Khaslana's CRIT DMG.
    st.everlastingBurn = st.poemLv > 0;
    st.poemTransformCd = st.poemLv > 0 ? phainonPoemCdBonus(st.overflow, st.poemLv) : 0;
    if (st.everlastingBurn) {
      ctx.apply(self, { id: PHAINON_BURN, name: '永續的燃燒', kind: 'buff', manualTurns: true, durationLabel: '變身期間' }, self);
      ctx.note(`獻予「負世」之詩：獲得【永續的燃燒】，暴擊率 +${(poemCr(st.poemLv) * 100).toFixed(1)}%，暴擊傷害 +${(st.poemTransformCd * 100).toFixed(1)}%`);
    }
    // E1: CRIT DMG +50% for 3 turns when casting the Ultimate.
    if (eid(ctx, self) >= 1) {
      ctx.apply(self, { id: E1, name: '火與光，善惡的化身', kind: 'buff', stats: { CD: E1_CD }, turns: E1_CD_TURNS }, self);
    }
    ctx.note(`變身為卡厄斯蘭那，展開境界【時墟鐵墓】：${st.extraTurnsLeft} 個額外回合，最後一擊由敵方全體均分`);
    // First Khaslana extra turn (the remaining ones are chained at each extra turn's end).
    ctx.extraTurn(self);
  };

  // ---------------------------------------------------------------------------------------------
  // 災厄•弒魂焚詔: forced enemy actions and the follow-up counter
  // ---------------------------------------------------------------------------------------------
  /** Counter: AoE params[0] + params[2] bounces of params[3], multiplied by (1 + params[4]×stacks). */
  const performCalamityCounter = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.soulscorch <= 0 || !ctx.alive(self)) return;
    const stacks = st.soulscorch;
    const l = lv(ctx, self, 'skill');
    const baseAoe = svp(CALAMITY_TABLE, l, 0);
    const bounceCount = Math.max(0, Math.round(svp(CALAMITY_TABLE, l, 2)));
    const baseBounce = svp(CALAMITY_TABLE, l, 3);
    const perStack = svp(CALAMITY_TABLE, l, 4);
    const factor = 1 + perStack * stacks;
    const enemies = ctx.enemiesOf(self);
    if (enemies.length > 0) {
      ctx.attack(
        self,
        [...enemies],
        {
          element: el,
          kind: 'skill',
          scaling: { ATK: baseAoe * factor },
          toughness: CALAMITY_TOUGHNESS,
          name: NAME_CALAMITY,
        },
        'skill',
        NAME_CALAMITY,
      );
      for (let k = 0; k < bounceCount; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.attack(
          self,
          t,
          { element: el, kind: 'skill', scaling: { ATK: baseBounce * factor }, toughness: 0, name: `${NAME_CALAMITY}·彈射` },
          'skill',
          `${NAME_CALAMITY}·彈射`,
        );
      }
    }
    clearSoulscorch(ctx, self);
    ctx.note(`【弒魂之熾】反擊（${stacks} 層，傷害倍率 ×${factor.toFixed(2)}）`);
    healAfterAttack(ctx, self);
  };

  /** Remove `enemy` from the forced-action list; once nobody is left, counter and resume extra turns. */
  const removeForced = (ctx: Ctx, self: number, enemy: number): void => {
    const st = stateOf(ctx, self);
    if (!st.forcedPending.includes(enemy)) return;
    st.forcedPending = st.forcedPending.filter(
      (x) => x !== enemy && x >= 0 && x < ctx.count() && ctx.isEnemy(x) && ctx.alive(x),
    );
    ctx.touch(self);
    if (st.forcedPending.length === 0 && st.awaitingCounter) {
      performCalamityCounter(ctx, self);
      if (st.transformed && st.extraTurnsLeft > 0 && ctx.alive(self)) {
        const spd = ctx.stats(self).SPD ?? 1;
        ctx.scheduleExtraTurn(self, spd > 0 ? ctx.rules.cycleAv / spd : 0);
      }
    }
  };

  /** Start of a Khaslana extra turn: final strike on the last one, otherwise counter if holding 弒魂之熾. */
  const handleKhaslanaTurnStart = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    // 獻予「負世」之詩: at the start of every extra turn Khaslana consumes 15% of current HP.
    if (st.everlastingBurn && ctx.alive(self)) ctx.consumeHp(self, ctx.unit(self).hp * POEM_HP_COST, self);
    st.extraTurnsLeft = Math.max(0, st.extraTurnsLeft - 1);
    ctx.touch(self);
    if (st.extraTurnsLeft === 0) {
      if (st.everlastingBurn && ctx.alive(self)) {
        // 【永續的燃燒】: extra turns exhausted → do not end the transformation; reset all extra turns and gain 4 毀傷.
        const ul = lv(ctx, self, 'ult');
        st.extraTurnsLeft = Math.max(1, Math.round(sv(char, 'ult', ul, 3)));
        addRuin(ctx, self, POEM_RUIN);
        ctx.touch(self);
        ctx.note(`永續的燃燒：額外回合耗盡 → 不結束變身，重置 ${st.extraTurnsLeft} 個額外回合並獲得 ${POEM_RUIN} 點【毀傷】`);
      } else {
        // Last extra turn: the final strike happens immediately and the transformation ends.
        ctx.note('最後的卡厄斯蘭那額外回合：立即發動最後一擊並結束變身');
        performFinalStrike(ctx, self, 0);
        endTransform(ctx, self);
        // The final strike replaces this turn's action: lock the turn with a turn-long control
        // status so the driver is not asked for an action (engine workaround).
        ctx.apply(self, { id: FINAL_LOCK, name: '最後一擊', kind: 'control', control: 'stun', turns: 'turnEnd' }, self);
        return;
      }
    }
    // "If Khaslana still holds 弒魂之熾 at the start of his extra turn, counter immediately."
    if (st.soulscorch > 0) performCalamityCounter(ctx, self);
  };

  // ---------------------------------------------------------------------------------------------
  // Target detection and A4
  // ---------------------------------------------------------------------------------------------
  const markTargeted = (st: PhainonState): void => {
    const top = st.frames[st.frames.length - 1];
    if (top && top.actor !== -1) top.targetedSelf = true;
  };

  /** A4 身承炎炬萬千: teammate healing/shielding → DMG +45% for 4 turns (once per turn). */
  const triggerA4 = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.a4Turn === ctx.st.turnSeq) return;
    st.a4Turn = ctx.st.turnSeq;
    ctx.touch(self);
    ctx.apply(self, { id: A4, name: '身承炎炬萬千', kind: 'buff', stats: { DMG_P: A4_DMG }, turns: A4_TURNS }, self);
    ctx.note(`行跡·身承炎炬萬千：受到隊友治療/護盾 → 造成的傷害提高 ${(A4_DMG * 100).toFixed(0)}%，持續 ${A4_TURNS} 回合`);
  };

  // ---------------------------------------------------------------------------------------------
  // Technique helpers
  // ---------------------------------------------------------------------------------------------
  const techniqueWave = (ctx: Ctx, self: number): void => {
    const enemies = ctx.enemiesOf(self);
    if (enemies.length === 0) return;
    ctx.attack(
      self,
      [...enemies],
      {
        element: el,
        kind: 'technique',
        scaling: { ATK: TECHNIQUE_ATK },
        toughness: char.skills.technique?.toughness ?? TECHNIQUE_TOUGHNESS,
        name: NAME_TECHNIQUE,
      },
      'technique',
      NAME_TECHNIQUE,
    );
  };

  /** Technique entry effects: teammates +25 Energy, 2 毀傷, +1 SP, wave-start 200% AoE. */
  const applyTechniqueEntry = (ctx: Ctx, self: number): void => {
    for (const a of ctx.alliesOf(self)) {
      // Teammates only: Phainon's pool holds 火種, not ordinary Energy.
      if (a !== self) ctx.restoreEnergy(a, TECHNIQUE_ENERGY, '秘技·終結之始');
    }
    addRuin(ctx, self, TECHNIQUE_RUIN);
    ctx.changeSp(TECHNIQUE_SP, self);
    techniqueWave(ctx, self);
    ctx.note('秘技·終結之始：隊友回復 25 能量、獲得 2 點【毀傷】與 1 個戰技點，每波開始對敵方全體造成 200% 攻擊力物理傷害');
  };

  // ---------------------------------------------------------------------------------------------
  // Abilities
  // ---------------------------------------------------------------------------------------------
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name ?? NAME_BASIC,
    energy: 0,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(
        self,
        t,
        {
          element: el,
          kind: 'basic',
          scaling: { ATK: sv(char, 'basic', l, 0) },
          toughness: char.skills.basic?.toughness ?? 10,
        },
        'basic',
        char.skills.basic?.name,
      );
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const l = lv(ctx, self, 'skill');
      // "獲得 #3 點【火種】" first, then the Blast damage.
      addKindling(ctx, self, Math.round(sv(char, 'skill', l, 2)), '戰技·黎明創世，地闢天開');
      const adj = adjacentFoes(ctx, self, main);
      const name = char.skills.skill?.name ?? 'skill';
      ctx.attack(
        self,
        main,
        {
          element: el,
          kind: 'skill',
          scaling: { ATK: sv(char, 'skill', l, 0) },
          toughness: char.skills.skill?.toughness ?? 20,
          name,
        },
        'skill',
        name,
      );
      for (const a of adj) {
        if (!ctx.alive(a)) continue;
        ctx.attack(
          self,
          a,
          { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 1) }, toughness: SKILL_ADJ_TOUGHNESS, name: `${name}·相鄰` },
          'skill',
          `${name}·相鄰`,
        );
      }
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    // No Energy regenerates after the Ultimate; the cost is the 12-point 火種 meter.
    energy: 0,
    energyCost: ULT_COST,
    sp: 0,
    use: (ctx, self) => {
      if (stateOf(ctx, self).transformed) return;
      enterTransform(ctx, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: NAME_TECHNIQUE,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·終結之始（施放時消耗 2 點秘技點、秘技點上限 +3 未模擬）');
    },
  };

  /** Khaslana 創生•血棘渡亡 (140808): enhanced Basic — +2 毀傷, Blast, then heal 20% Max HP. */
  const khaslanaBasic: Ability = {
    id: 'khaslanaBasic',
    kind: 'basic',
    name: NAME_KHASLANA_BASIC,
    energy: 0,
    // The wiki template leaves the enhanced Basic's Skill Point entry empty (assumed 0).
    sp: 0,
    use: (ctx, self, targets) => {
      if (!stateOf(ctx, self).transformed) return;
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const l = lv(ctx, self, 'basic');
      addRuin(ctx, self, Math.round(svp(KHASLANA_BASIC_TABLE, l, 2)));
      const adj = adjacentFoes(ctx, self, main);
      ctx.attack(
        self,
        main,
        {
          element: el,
          kind: 'basic',
          scaling: { ATK: svp(KHASLANA_BASIC_TABLE, l, 0) },
          toughness: KHASLANA_BASIC_TOUGHNESS,
          name: NAME_KHASLANA_BASIC,
        },
        'basic',
        NAME_KHASLANA_BASIC,
      );
      for (const a of adj) {
        if (!ctx.alive(a)) continue;
        ctx.attack(
          self,
          a,
          {
            element: el,
            kind: 'basic',
            scaling: { ATK: svp(KHASLANA_BASIC_TABLE, l, 1) },
            toughness: KHASLANA_BASIC_ADJ_TOUGHNESS,
            name: `${NAME_KHASLANA_BASIC}·相鄰`,
          },
          'basic',
          `${NAME_KHASLANA_BASIC}·相鄰`,
        );
      }
      healAfterAttack(ctx, self);
    },
  };

  /**
   * Khaslana 災厄•弒魂焚詔 (140809): gain 毀傷 equal to the enemy count and 1 弒魂之熾 stack
   * (E4: +4), then every enemy immediately acts; each enemy action adds a stack; after all of
   * them acted, counter for AoE + 4 bounces scaled by (1 + 20%×stacks).
   */
  const calamity: Ability = {
    id: 'calamity',
    kind: 'skill',
    name: NAME_CALAMITY,
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (!st.transformed) return;
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      addRuin(ctx, self, enemies.length);
      st.soulscorch += 1 + (eid(ctx, self) >= 4 ? E4_STACKS : 0);
      st.awaitingCounter = true;
      st.forcedPending = [...enemies];
      ctx.touch(self);
      applySoulscorch(ctx, self);
      // "使敵方全體立即行動": grant each enemy an extra turn right after this action.
      for (const t of enemies) ctx.extraTurn(t);
      ctx.note(`災厄•弒魂焚詔：獲得 ${enemies.length} 點【毀傷】與 ${st.soulscorch} 層【弒魂之熾】，敵方全體立即行動`);
    },
  };

  /**
   * Khaslana 支柱•死星天裁 (140811): cleanse all debuffs, consume up to 4 毀傷; each 毀傷 gives
   * 4 random hits (params[1] ATK each); consuming 4 adds params[0] ATK split evenly among all
   * enemies. E2: consuming 4 grants an extra turn. E6: after the attack, 36% of its total
   * damage as True DMG to the highest-HP enemy.
   */
  const pillar: Ability = {
    id: 'pillar',
    kind: 'skill',
    name: NAME_PILLAR,
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (!st.transformed) return;
      const l = lv(ctx, self, 'skill');
      // "解除自身所有負面效果" (excluding uncleanseable encounter statuses)
      for (const s of [...ctx.unit(self).statuses]) {
        if ((s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control') && !s.uncleanseable) ctx.removeStatus(self, s.id);
      }
      const threshold = Math.max(1, Math.round(svp(PILLAR_TABLE, l, 3))); // 4
      const consume = Math.min(threshold, Math.floor(st.ruin));
      st.ruin -= consume;
      ctx.touch(self);
      const hitsPerRuin = Math.max(0, Math.round(svp(PILLAR_TABLE, l, 2))); // 4
      const hitMult = svp(PILLAR_TABLE, l, 1);
      const splitMult = svp(PILLAR_TABLE, l, 0);
      const results: HitResult[] = [];
      let firstHit = true;
      for (let p = 0; p < consume; p++) {
        for (let k = 0; k < hitsPerRuin; k++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          // The ability's 20 toughness is applied on its first hit only (distribution unknown).
          results.push(
            ...ctx.attack(
              self,
              t,
              { element: el, kind: 'skill', scaling: { ATK: hitMult }, toughness: firstHit ? PILLAR_TOUGHNESS : 0, name: NAME_PILLAR },
              'skill',
              NAME_PILLAR,
            ),
          );
          firstHit = false;
        }
      }
      if (consume >= threshold) {
        const enemies = ctx.enemiesOf(self);
        if (enemies.length > 0) {
          const each = splitMult / enemies.length;
          results.push(
            ...ctx.attack(
              self,
              [...enemies],
              { element: el, kind: 'skill', scaling: { ATK: each }, toughness: 0, name: `${NAME_PILLAR}·均分` },
              'skill',
              `${NAME_PILLAR}·均分`,
            ),
          );
        }
        // E2 天與地，世間的泡沫: consuming 4 毀傷 in one cast grants an immediate 0-AV extra turn.
        if (eid(ctx, self) >= 2 && consume >= E2_EXTRA_TURN_COST) {
          st.extraTurnsLeft += 1;
          st.e2ImmediateNext = true;
          ctx.touch(self);
          ctx.note('星魂2·天與地，世間的泡沫：單次消耗 4 點【毀傷】→ 獲得 1 個額外回合');
        }
      }
      // E6 亙古長升，蝕火殘陽: after the attack, True DMG equal to 36% of this attack's total
      // damage to the highest-HP enemy.
      let total = 0;
      for (const r of results) total += r.damage;
      if (eid(ctx, self) >= 6 && total > 0) {
        let best = -1;
        for (const t of ctx.enemiesOf(self)) {
          if (!ctx.alive(t)) continue;
          if (best < 0 || ctx.unit(t).hp > ctx.unit(best).hp) best = t;
        }
        if (best >= 0) {
          ctx.hit(self, best, {
            element: el,
            kind: 'additional',
            baseOverride: total * E6_TRUE_RATIO,
            trueDamage: true,
            name: NAME_E6_TRUE,
          });
          ctx.note(`星魂6·亙古長升，蝕火殘陽：對生命值最高的 ${ctx.def(best).name} 造成 ${(total * E6_TRUE_RATIO).toFixed(0)} 真實傷害`);
        }
      }
      if (results.length > 0 || consume > 0) healAfterAttack(ctx, self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): PhainonState => ({
      overflow: 0,
      ruin: 0,
      transformed: false,
      extraTurnsLeft: 0,
      soulscorch: 0,
      forcedPending: [],
      awaitingCounter: false,
      defeated: 0,
      started: false,
      tech: false,
      frames: [],
      a4Turn: -1,
      internalGain: false,
      implanted: [],
      poemLv: 0,
      everlastingBurn: false,
      poemTransformCd: 0,
    }),
    meterLabel: '火種',
    specialGauge: { label: '火種', ultThreshold: ULT_COST, maxCap: ULT_COST, acceptsExternalEnergy: false, activateFillAmount: ULT_COST },
    // 火種 is not ordinary Energy: nothing regenerates through abilities, being hit or kills.
    energyGain: () => 0,
    ultThreshold: () => ULT_COST,
    // 「激活終結技」 fills 火種 to its cap: a raw Energy restore is undone below (it would only
    // earn the A4 point), so the meter is filled through the kit's own addKindling.
    activateUltimate: (ctx, self) => {
      addKindling(ctx, self, ctx.def(self).maxEnergy - ctx.unit(self).energy, '激活終結技');
      return true;
    },
    abilities: { basic, skill, ult, technique, khaslanaBasic, calamity, pillar },
    stats: (ctx, self): Stats | undefined => {
      const st = stateOf(ctx, self);
      if (!st.transformed) return undefined;
      const tl = lv(ctx, self, 'talent');
      const out: Stats = {
        // Khaslana's Talent: ATK +params[3], Max HP +params[4].
        ATK_P: svp(KHASLANA_TALENT_TABLE, tl, 3),
        HP_P: svp(KHASLANA_TALENT_TABLE, tl, 4),
      };
      // E2: Khaslana's Physical RES PEN +20%.
      if (eid(ctx, self) >= 2) out.Physical_RES_PEN = E2_RES_PEN;
      // 獻予「負世」之詩: 【永續的燃燒】 raises CRIT Rate; excess 火種 at transformation raises CRIT DMG.
      if (st.everlastingBurn) out.CR = poemCr(st.poemLv);
      if (st.poemTransformCd > 0) out.CD = st.poemTransformCd;
      return out;
    },
    statsFrom: (ctx, self, pool): Stats | undefined => {
      const st = stateOf(ctx, self);
      if (!st.transformed) return undefined;
      const base = ctx.def(self).base.SPD;
      if (base <= 0) return undefined;
      // SPD is fixed at 60% of base SPD (E1: 66% + 1.5% per enemy defeated this battle, cap 84%).
      const ratio = eid(ctx, self) >= 1 ? Math.min(E1_SPEED_CAP, E1_SPEED_BASE + E1_SPEED_PER_DEFEAT * st.defeated) : 0.6;
      const current = base * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      return { SPD_P: (base * ratio - current) / base };
    },
    // Khaslana is immune to control debuffs while transformed.
    immune: (ctx, self, spec) => stateOf(ctx, self).transformed && spec.kind === 'control',
    /**
     * Lethal protection as Khaslana: never falls; heals params[1] (25%) Max HP and immediately
     * launches the final strike (multiplier reduced by params[2] per remaining extra turn), then
     * the transformation ends.
     */
    preventDeath: (ctx, self, target) => {
      if (target !== self) return false;
      const st = stateOf(ctx, self);
      if (!st.transformed) return false;
      const tl = lv(ctx, self, 'talent');
      const healRatio = svp(KHASLANA_TALENT_TABLE, tl, 1);
      const maxHp = ctx.unit(self).maxHp;
      ctx.heal(self, self, {}, healRatio * maxHp);
      const remaining = Math.max(0, st.extraTurnsLeft);
      ctx.note(
        `卡厄斯蘭那受到致命攻擊：回復 ${(healRatio * 100).toFixed(0)}% 生命並立即發動最後一擊（剩餘額外回合 ${remaining} → 倍率係數 ${Math.max(0, 1 - svp(KHASLANA_TALENT_TABLE, tl, 2) * remaining).toFixed(3)}）`,
      );
      clearSoulscorch(ctx, self);
      performFinalStrike(ctx, self, remaining);
      endTransform(ctx, self);
      return true;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      const st = stateOf(ctx, self);
      if (st.transformed) {
        return [
          ...enemies.map((t) => ({ ability: 'khaslanaBasic', targets: [t] })),
          { ability: 'calamity', targets: [...enemies] },
          ...enemies.map((t) => ({ ability: 'pillar', targets: [t] })),
        ];
      }
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => {
      if (stateOf(ctx, self).transformed) return [];
      return ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] }));
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.transformed) {
        // Simple rotation: spend 4+ 毀傷 with 支柱•死星天裁, otherwise build with 災厄 or the Basic.
        if (st.ruin >= 4) return { ability: 'pillar', targets: [enemies[0]] };
        if (st.extraTurnsLeft <= 2 && st.ruin > 0) return { ability: 'pillar', targets: [enemies[0]] };
        if (st.ruin + enemies.length <= RUIN_CAP) return { ability: 'calamity', targets: [...enemies] };
        return { ability: 'khaslanaBasic', targets: [enemies[0]] };
      }
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // The meter only holds 火種: clear the generic starting-energy ratio.
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          // A2 行向世界終點: +1 火種 at battle start.
          addKindling(ctx, self, A2_START, '行跡·行向世界終點');
          // E6: +6 火種 at battle start.
          if (eid(ctx, self) >= 6) addKindling(ctx, self, E6_START, '星魂6·亙古長升，蝕火殘陽');
          // A6 照見英雄本色: ATK +50% when entering battle (max 2 stacks).
          ctx.apply(self, { id: A6, name: '照見英雄本色', kind: 'buff', stats: { ATK_P: A6_ATK }, maxStacks: A6_MAX_STACKS }, self);
          if (st.tech) applyTechniqueEntry(ctx, self);
          return;
        }
        case 'waveStart': {
          if (st.transformed) for (const t of ctx.enemiesOf(self)) domainImplant(ctx, self, t);
          if (st.tech) techniqueWave(ctx, self);
          return;
        }
        case 'enemyEnter':
        case 'phaseChange': {
          if (st.transformed) domainImplant(ctx, self, event.unit);
          return;
        }
        case 'abilityStart': {
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          st.frames.push({ actor: event.unit, targetedSelf: false });
          return;
        }
        case 'beforeAttack': {
          if (event.unit !== self && event.targets.includes(self)) markTargeted(st);
          return;
        }
        case 'targeted': {
          if (event.target === self && event.source !== self) markTargeted(st);
          return;
        }
        case 'statusApplied': {
          if (event.target === self && event.source >= 0 && event.source !== self) markTargeted(st);
          return;
        }
        case 'heal': {
          if (event.target === self && event.source >= 0 && event.source !== self) {
            markTargeted(st);
            if (ctx.def(event.source).side === 'ally' && event.amount > 0) triggerA4(ctx, self);
          }
          return;
        }
        case 'shieldApplied': {
          if (event.target === self && event.source >= 0 && event.source !== self) {
            markTargeted(st);
            if (ctx.def(event.source).side === 'ally' && event.amount > 0) triggerA4(ctx, self);
          }
          return;
        }
        case 'energyRestore': {
          if (event.unit !== self || st.internalGain || event.attempted <= 0) return;
          // 火種 is not ordinary Energy: undo any raw Energy restore aimed at Phainon.
          if (event.gained > 0) {
            const u = ctx.unit(self);
            u.energy = Math.max(0, u.energy - event.gained);
            ctx.touch(self);
          }
          // A4 身承炎炬萬千: targeted by a teammate's Energy-restoring ability → +1 火種 (even at 12/12).
          const top = st.frames[st.frames.length - 1];
          if (top && top.actor !== self && top.actor >= 0) {
            const actorDef = ctx.def(top.actor);
            if (actorDef.side === 'ally' && !actorDef.summon) {
              ctx.note(`行跡·身承炎炬萬千：受到隊友的回能技能效果 → 【火種】+${A4_ENERGY_KINDLING}`);
              addKindling(ctx, self, A4_ENERGY_KINDLING, '行跡·身承炎炬萬千');
            }
          }
          return;
        }
        case 'skill':
        case 'ult': {
          if (event.unit !== self && event.targets.includes(self)) markTargeted(st);
          return;
        }
        case 'afterAttack': {
          if (event.unit !== self || !st.transformed || !st.everlastingBurn || !ctx.alive(self)) return;
          // 獻予「負世」之詩: after attacking, 5 additional Fire hits of #4% ATK each to random enemies.
          const hitMult = poemHitAtk(st.poemLv);
          for (let n = 0; n < POEM_HITS; n++) {
            const t = randomFoe(ctx, self);
            if (t < 0) break;
            ctx.hit(self, t, { element: 'Fire', kind: 'additional', scaling: { ATK: hitMult }, name: '永續的燃燒' });
          }
          return;
        }
        case 'abilityEnd': {
          let frame: { actor: number; targetedSelf: boolean } | undefined;
          for (let k = st.frames.length - 1; k >= 0; k--) {
            if (st.frames[k].actor === event.unit) {
              frame = st.frames.splice(k, 1)[0];
              break;
            }
          }
          if (!frame || frame.actor === self || !ctx.alive(self)) return;
          const actorDef = ctx.def(frame.actor);
          const teammate = actorDef.side === 'ally' && !actorDef.summon;
          // 此身為炬 is Phainon's talent; Khaslana has his own talent, so it is inactive while
          // transformed (interpretation).
          if (st.transformed) return;
          if (frame.targetedSelf) {
            addKindling(ctx, self, 1, '天賦·此身為炬');
            if (teammate) {
              const tl = lv(ctx, self, 'talent');
              ctx.apply(
                self,
                {
                  id: TALENT_CD,
                  name: '此身為炬',
                  kind: 'buff',
                  stats: { CD: sv(char, 'talent', tl, 0) },
                  turns: Math.max(1, Math.round(sv(char, 'talent', tl, 1))),
                },
                self,
              );
            }
          }
          return;
        }
        case 'turnStart': {
          if (event.unit !== self || !ctx.alive(self)) return;
          if (st.transformed) handleKhaslanaTurnStart(ctx, self);
          return;
        }
        case 'turnEnd': {
          if (event.unit === self) {
            // Schedule the next Khaslana extra turn at 10000 / khaslanaSpd (or 0 AV for E2's immediate extra turn).
            if (st.transformed && st.extraTurnsLeft > 0 && !st.awaitingCounter && ctx.alive(self)) {
              if (st.e2ImmediateNext) {
                st.e2ImmediateNext = false;
                ctx.extraTurn(self);
              } else {
                const spd = ctx.stats(self).SPD ?? 1;
                ctx.scheduleExtraTurn(self, spd > 0 ? ctx.rules.cycleAv / spd : 0);
              }
            }
            return;
          }
          if (ctx.isEnemy(event.unit)) {
            // 弒魂之熾: every enemy action adds a stack while Khaslana holds the status.
            if (st.soulscorch > 0 && st.awaitingCounter && ctx.alive(event.unit) && ctx.alive(self)) {
              st.soulscorch += 1;
              ctx.touch(self);
            }
            if (st.forcedPending.includes(event.unit)) removeForced(ctx, self, event.unit);
          }
          return;
        }
        case 'unitDown': {
          if (ctx.isEnemy(event.unit)) {
            st.defeated += 1;
            if (st.transformed) ctx.touch(self); // E1 speed depends on enemies defeated this battle
            if (st.forcedPending.includes(event.unit)) removeForced(ctx, self, event.unit);
          } else if (event.unit === self) {
            // Defeated outside the Khaslana form: clear transient state.
            st.transformed = false;
            st.extraTurnsLeft = 0;
            st.soulscorch = 0;
            st.forcedPending = [];
            st.awaitingCounter = false;
            st.frames = [];
            st.implanted = [];
          }
          return;
        }
        default:
          return;
      }
    },
  };
}
