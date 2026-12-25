import type { Ability, Ctx, Element, HitSpec, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { atkHit, eid, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 遠坂凜 Rin Tohsaka (1508) — Erudition / Quantum.
 *
 * Sources:
 *  - Generated character data (stats, traces, Basic / Skill / Ultimate / Talent 寶石魔術, A2–A6, E1–E6).
 *  - Game data rows absent from the generated `CharacterData` (raw mar7th `character_skills.json`):
 *    150809 第二魔法實驗 (enhanced Skill params), 150805 自在遠坂流 (second Talent: joint follow-up with
 *    Archer), 150807 轉換充能 (Technique; the generated `skills.technique` is the generic 攻擊 placeholder).
 *  - Community wiki (biligame / Fandom) for values the data omits: Toughness (削韧值), the enhanced
 *    Skill's Energy, SP rules and Shadow Gem behaviour, and how 【寶石能量】/【影子寶石】 interact.
 *
 * Kit outline:
 *  - Talent 寶石魔術: enter battle with 20 【寶石能量】. Whenever an allied target consumes or restores
 *    SP (the `sp` event), that ally's CRIT DMG +35–87.5% for 2 turns and Rin gains 1 【寶石能量】 per SP.
 *    At ≥15 【寶石能量】 or ≥7 SP the Skill is replaced by the enhanced Skill 【第二魔法實驗】.
 *  - Enhanced Skill 第二魔法實驗: AoE hit (Toughness 20), then consumes 3 【寶石能量】 per bounce
 *    (Toughness 2 each, max 33) on a random living enemy. When used, SP above 2 is consumed down to 2
 *    and each SP immediately gives 2 【寶石能量】 (on top of the Talent's +1 per SP spent).
 *  - Ultimate: 300–750% ATK to the designated target (Toughness 30) and 100–250% to the others
 *    (Toughness 20), restores 1 SP, makes all enemies take +10–25% DMG for 3 turns; A6 gives 12
 *    【寶石能量】 and E6 gives 24 more plus an extra turn.
 *  - E1: a single enhanced Skill that consumed ≥30 【寶石能量】 grants the same amount of 【影子寶石】.
 *    While holding 【影子寶石】 the Skill is enhanced; that cast consumes ALL 【影子寶石】 instead of
 *    【寶石能量】, does not convert SP into 【寶石能量】 and does not consume 【寶石能量】.
 *  - 自在遠坂流 (second Talent, raw 150805): after Archer (1015) uses his Skill, if SP ≤ 3 after its
 *    cost or it was the 5th Skill in the current 【迴路連接】, Rin and Archer launch a joint follow-up
 *    on all enemies (300% of each's ATK at Talent Lv10, 20 Toughness total) and restore 4 SP. Once per
 *    Rin turn; resets when Rin's turn ends.
 *
 * Approximations / not modelled (all listed in the final report):
 *  - A2's "Archer also gains this effect" and E2's team-wide "all allies' Skill DMG becomes 130% of
 *    original" are team-wide auras: they are provided by `teamAuraModules` in `team.ts`
 *    (`aura:1508a2archer` and `aura:1508e2`) and deliberately NOT duplicated in this kit, which
 *    only implements Rin's own shares.
 *  - E1 Shadow Gem: the official text only says the enhanced cast "consumes all Shadow Gem"; modelling
 *    each bounce as costing 3 Shadow Gem (same as 【寶石能量】, capped at 33 rounds, remainder consumed)
 *    follows community wiki/guide descriptions of the mechanic.
 *  - Enhanced Skill ordering: SP is drained (and the Talent's CRIT DMG buff applied) before the damage
 *    so the converted 【寶石能量】 pays for the same cast's bounces ("immediately gains", wiki rotation
 *    notes); the exact in-game ordering of the Talent buff vs. the hits is not documented.
 *  - Ultimate's DMG-taken debuff is applied after the Ultimate's damage (it does not amplify its own
 *    hit), matching the wiki wording "When used ... increases the DMG taken".
 *  - 自在遠坂流 is emitted as one follow-up attack sourced from Archer with Rin's component scaling on
 *    Rin's ATK via `scalingUnit`; the two components therefore share Archer's CRIT / DMG-boost stats
 *    (an `attack` has a single source) and the single wiki Toughness value 20 is dealt by Archer's
 *    component only. Its wiki Energy (10) is granted to Rin only; Archer's share is not modelled.
 *  - `sp` events emitted without a `unit` (some light-cone / relic triggers) still give Rin 【寶石能量】
 *    but can only attribute the CRIT DMG buff to the currently acting ally (or nobody outside a turn).
 */

interface RinState {
  /** 【寶石能量】 Gem Energy. Starts at params[0] (20) at battle start; no cap is stated in the data. */
  gemEnergy: number;
  /** E1 【影子寶石】 Shadow Gem, equal to the 【寶石能量】 consumed by a single enhanced Skill (≥30). */
  shadowGem: number;
  /** Technique 轉換充能 used → +10 【寶石能量】 at the start of the next battle. */
  tech: boolean;
  /** 自在遠坂流 joint follow-up already triggered since the end of Rin's last turn. */
  jointUsed: boolean;
  /** Archer's Skill cast ordinal in his current 【迴路連接】, captured at `abilityStart` before his state updates. */
  archerCastNo: number;
}

const A2_BUFF = 'rin:a2';
const A4_BUFF = 'rin:a4';
const TALENT_CD = 'rin:talent';
const ULT_VULN = 'rin:ult';
const ENHANCED_NAME = '第二魔法實驗';
const JOINT_NAME = '自在遠坂流';

/** A2 秉持優雅: entering battle, ATK +150% and Quantum RES PEN +15% (bonus-ability text). */
const A2_STATS: Stats = { ATK_P: 1.5, Quantum_RES_PEN: 0.15 };
/** A4 淑女風範: SPD +20% (bonus-ability text), for 3 turns. */
const A4_STATS: Stats = { SPD_P: 0.2 };
const A4_TURNS = 3;
/** Technique 轉換充能: +10 【寶石能量】 at the start of the next battle (raw skill 150807 params[0][0]). */
const TECHNIQUE_GEM = 10;
/** Toughness values from the community wiki (biligame 削韧值): enhanced AoE 20 / bounce 2; Ult single 30 / AoE 20. */
const ENHANCED_TOUGHNESS_AOE = 20;
const ENHANCED_TOUGHNESS_BOUNCE = 2;
const ULT_TOUGHNESS_PRIMARY = 30;
const ULT_TOUGHNESS_OTHER = 20;
/** 自在遠坂流: the wiki lists a single 20 Toughness for the joint attack. */
const JOINT_TOUGHNESS = 20;

/**
 * 第二魔法實驗 params, level-major, from the game data row 150809 (raw mar7th `character_skills.json`;
 * the generated `CharacterData.skills.skill` only carries the normal Skill row 150802).
 * Columns: [0] AoE / [2] bounce ATK multiplier, [1] Gem Energy per bounce (3), [3] SP floor (2),
 * [4] Gem Energy per SP consumed (2), [5] max bounce rounds (33).
 */
const ENHANCED_PARAMS: number[][] = [
  [0.45, 3, 0.45, 2, 2, 33, 0, 1],
  [0.495, 3, 0.495, 2, 2, 33, 0, 1],
  [0.54, 3, 0.54, 2, 2, 33, 0, 1],
  [0.585, 3, 0.585, 2, 2, 33, 0, 1],
  [0.63, 3, 0.63, 2, 2, 33, 0, 1],
  [0.675, 3, 0.675, 2, 2, 33, 0, 1],
  [0.7312, 3, 0.7312, 2, 2, 33, 0, 1],
  [0.7875, 3, 0.7875, 2, 2, 33, 0, 1],
  [0.8438, 3, 0.8438, 2, 2, 33, 0, 1],
  [0.9, 3, 0.9, 2, 2, 33, 0, 1],
  [0.945, 3, 0.945, 2, 2, 33, 0, 1],
  [0.99, 3, 0.99, 2, 2, 33, 0, 1],
  [1.035, 3, 1.035, 2, 2, 33, 0, 1],
  [1.08, 3, 1.08, 2, 2, 33, 0, 1],
  [1.125, 3, 1.125, 2, 2, 33, 0, 1],
];

/**
 * 自在遠坂流 params, level-major, from the game data row 150805 (second Talent, absent from the
 * generated `CharacterData`). Columns: [0] Rin ATK multiplier, [1] SP restored (4), [2] SP threshold (3),
 * [3] Archer ATK multiplier.
 */
const JOINT_PARAMS: number[][] = [
  [1.5, 4, 3, 1.5],
  [1.65, 4, 3, 1.65],
  [1.8, 4, 3, 1.8],
  [1.95, 4, 3, 1.95],
  [2.1, 4, 3, 2.1],
  [2.25, 4, 3, 2.25],
  [2.4375, 4, 3, 2.4375],
  [2.625, 4, 3, 2.625],
  [2.8125, 4, 3, 2.8125],
  [3, 4, 3, 3],
  [3.15, 4, 3, 3.15],
  [3.3, 4, 3, 3.3],
  [3.45, 4, 3, 3.45],
  [3.6, 4, 3, 3.6],
  [3.75, 4, 3, 3.75],
];

export function rinKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';

  // E3 聖杯戰爭：勝利紀念: Skill +2, Basic +1. E5 金星神的青睞: Ultimate +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): RinState => modState<RinState>(ctx, self, id);

  /** Gain 【寶石能量】 (no cap is stated in the data). */
  const addGem = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0) return;
    stateOf(ctx, self).gemEnergy += n;
    ctx.touch(self);
  };

  /** True while the Skill would be the enhanced 【第二魔法實驗】. */
  const isEnhanced = (ctx: Ctx, self: number): boolean => {
    if (!ctx.alive(self)) return false;
    const st = stateOf(ctx, self);
    // E1: holding 【影子寶石】 keeps the Skill enhanced.
    if (eid(ctx, self) >= 1 && st.shadowGem > 0) return true;
    const tl = lv(ctx, self, 'talent');
    // params[4] = 15 【寶石能量】, params[3] = 7 current SP.
    return st.gemEnergy + 1e-9 >= sv(char, 'talent', tl, 4) || ctx.st.sp >= sv(char, 'talent', tl, 3);
  };

  /**
   * Talent 寶石魔術 on an `sp` event: every allied target that consumed or restored SP gets CRIT DMG
   * +params[2] for params[1] (2) turns, and Rin gains 1 【寶石能量】 per SP changed. E4 lets the CRIT
   * DMG buff stack up to 2 times when it applies to Rin herself.
   */
  const onSpChange = (ctx: Ctx, self: number, delta: number, unit: number | undefined): void => {
    if (!ctx.alive(self) || delta === 0) return;
    // Enemy-caused SP changes are not "我方目標消耗或恢復戰技點".
    if (unit !== undefined && ctx.def(unit).side !== 'ally') return;
    addGem(ctx, self, Math.abs(delta));
    // `unit` is absent when the source cannot name the ally (e.g. some light-cone/relic triggers):
    // fall back to the ally whose turn/action is currently resolving when there is one (approximation).
    const target = unit ?? (ctx.st.current >= 0 ? ctx.st.current : undefined);
    if (target === undefined || !ctx.alive(target) || ctx.def(target).side !== 'ally') return;
    const tl = lv(ctx, self, 'talent');
    const cd = sv(char, 'talent', tl, 2); // 35%..87.5%
    const turns = Math.round(sv(char, 'talent', tl, 1)); // 2
    const maxStacks = target === self && eid(ctx, self) >= 4 ? 2 : 1;
    ctx.apply(target, { id: TALENT_CD, name: '寶石魔術', kind: 'buff', stats: { CD: cd }, turns, maxStacks }, self);
  };

  /**
   * 自在遠坂流 (raw skill 150805): after Archer's Skill, if SP ≤ params[2] (3) or it was the 5th Skill
   * in the current 【迴路連接】, Rin and Archer launch a joint follow-up on all enemies and restore
   * params[1] (4) SP. Once per Rin turn (reset at her turn end).
   * The `abilityEnd` event is used because Archer's Skill SP cost is applied before it; the cast
   * ordinal is captured at `abilityStart` (before Archer's kit updates its 迴路連接 state).
   */  const triggerJoint = (ctx: Ctx, self: number, archer: number): void => {
    if (!ctx.alive(self) || !ctx.alive(archer)) return;
    const st = stateOf(ctx, self);
    if (st.jointUsed) return;
    const tl = lv(ctx, self, 'talent');
    const spThreshold = svp(JOINT_PARAMS, tl, 2); // 3
    if (ctx.st.sp > spThreshold + 1e-9 && st.archerCastNo < 5) return;
    const enemies = ctx.enemiesOf(self);
    if (!enemies.length) return;
    st.jointUsed = true;
    st.archerCastNo = 0;
    ctx.touch(self);
    const rinMult = svp(JOINT_PARAMS, tl, 0);
    const archerMult = svp(JOINT_PARAMS, tl, 3);
    const spRestore = Math.round(svp(JOINT_PARAMS, tl, 1));
    // One follow-up attack sourced from Archer so Archer's 心眼（真） (ally attacked → follow-up)
    // does not chain off the joint attack itself; Rin's component scales on Rin's ATK.
    // Approximation: both components use Archer's CRIT / DMG-boost stats and the wiki's single
    // Toughness value 20 is dealt by Archer's component only.
    const specs: HitSpec[] = [
      { element: el, kind: 'fua', scaling: { ATK: archerMult }, toughness: JOINT_TOUGHNESS, name: `${JOINT_NAME}·Archer` },
      { element: el, kind: 'fua', scaling: { ATK: rinMult }, scalingUnit: self, toughness: 0, name: JOINT_NAME },
    ];
    ctx.attack(archer, enemies, specs, 'fua', JOINT_NAME);
    // Restoring 4 SP also triggers the Talent (+4 【寶石能量】 and the CRIT DMG buff on Rin).
    // Approximation: the buff is attributed to Rin (the Talent's owner) rather than to both attackers.
    ctx.changeSp(spRestore, self);
    // Wiki lists 10 Energy for this Talent; modelled for Rin only (Archer's share is not modelled).
    ctx.gainEnergy(self, 10, JOINT_NAME);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      // The -1 SP cost is applied by the engine after `use`, triggering the Talent's +1 【寶石能量】.
      ctx.attack(self, t, atkHit(el, 'skill', sv(char, 'skill', lv(ctx, self, 'skill'), 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
    },
  };

  /**
   * 第二魔法實驗 (enhanced Skill, raw skill 150809 + wiki):
   *  - Opening AoE hit params[0] ATK to all enemies, Toughness 20.
   *  - Each bounce consumes params[1] (3) 【寶石能量】 and deals params[2] ATK to a random living
   *    enemy (Toughness 2), until 【寶石能量】 < 3, no enemies, or params[5] (33) rounds.
   *  - When used, SP above params[3] (2) is consumed down to 2; each SP immediately gives params[4] (2)
   *    【寶石能量】 (on top of the Talent's +1 per SP consumed).
   *  - E1 with 【影子寶石】: consumes all 【影子寶石】 (3 per bounce, approximation), does not convert
   *    SP into 【寶石能量】, does not consume 【寶石能量】, and does not grant new 【影子寶石】.
   *  - A4: SPD +20% for 3 turns after casting.
   *  - No fixed SP cost (`sp: 0`); the SP drain is handled here.
   */
  const enhancedSkill: Ability = {
    id: 'enhancedSkill',
    kind: 'skill',
    name: ENHANCED_NAME,
    // Wiki: 能量 30 (same as the normal Skill's Energy in the data).
    energy: char.skills.skill?.energy ?? 30,
    sp: 0,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'skill');
      const aoeMult = svp(ENHANCED_PARAMS, l, 0);
      const bounceCost = Math.max(1, Math.round(svp(ENHANCED_PARAMS, l, 1))); // 3
      const bounceMult = svp(ENHANCED_PARAMS, l, 2);
      const spFloor = Math.round(svp(ENHANCED_PARAMS, l, 3)); // 2
      const gemPerSp = Math.round(svp(ENHANCED_PARAMS, l, 4)); // 2
      const maxRounds = Math.max(0, Math.round(svp(ENHANCED_PARAMS, l, 5))); // 33

      // E1 【影子寶石】: take priority over 【寶石能量】. The cast consumes all Shadow Gem and
      // pays for bounces with it (3 per bounce, approximation; capped at 33 rounds); no SP drain.
      let shadowRounds = -1;
      let consumedGem = 0;
      if (eid(ctx, self) >= 1 && st.shadowGem > 0) {
        shadowRounds = Math.min(maxRounds, Math.floor(st.shadowGem / bounceCost));
        st.shadowGem = 0;
        ctx.touch(self);
      } else if (ctx.st.sp > spFloor) {
        // SP above 2 → consumed down to 2. The Talent's `sp` handler adds +1 【寶石能量】 per SP and
        // applies its CRIT DMG buff to Rin; the enhanced Skill itself immediately adds +2 per SP.
        // Approximation: done before the damage so the converted energy funds this cast's bounces
        // and the Talent buff is active for its hits (wiki rotation notes: SP conversion first).
        const spend = ctx.st.sp - spFloor;
        ctx.changeSp(-spend, self);
        addGem(ctx, self, gemPerSp * spend);
      }

      // Opening AoE hit.
      ctx.attack(self, enemies, atkHit(el, 'skill', aoeMult, ENHANCED_TOUGHNESS_AOE, { name: ENHANCED_NAME }), 'skill', ENHANCED_NAME);

      // Bounces on random living enemies.
      const limit = shadowRounds >= 0 ? shadowRounds : maxRounds;
      for (let round = 0; round < limit; round++) {
        const bt = randomFoe(ctx, self);
        if (bt < 0) break; // no living enemy
        if (shadowRounds < 0) {
          if (st.gemEnergy + 1e-9 < bounceCost) break;
          st.gemEnergy -= bounceCost;
          consumedGem += bounceCost;
          ctx.touch(self);
        }
        ctx.attack(self, bt, atkHit(el, 'skill', bounceMult, ENHANCED_TOUGHNESS_BOUNCE, { name: `${ENHANCED_NAME}·彈射` }), 'skill', `${ENHANCED_NAME}·彈射`);
      }

      // E1: an enhanced Skill whose 【寶石能量】 consumption reached 30 grants equal 【影子寶石】.
      if (shadowRounds < 0 && eid(ctx, self) >= 1 && consumedGem >= 30) {
        st.shadowGem = consumedGem;
        ctx.note(`星魂1·寶石翁的學徒：本次強化戰技消耗 ${consumedGem} 點【寶石能量】→ 獲得 ${consumedGem} 點【影子寶石】`);
        ctx.touch(self);
      }

      // A4 淑女風範: SPD +20% for 3 turns after casting the enhanced Skill (refresh).
      ctx.apply(self, { id: A4_BUFF, name: '淑女風範', kind: 'buff', stats: A4_STATS, turns: A4_TURNS }, self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const l = lv(ctx, self, 'ult');
      const name = char.skills.ult?.name;
      // Designated target params[0], all other enemies params[1].
      const primary = targets[0] !== undefined && enemies.includes(targets[0]) ? targets[0] : enemies[0];
      const others = enemies.filter((x) => x !== primary);
      // Toughness from the wiki: designated target 30, other targets 20.
      ctx.attack(self, primary, atkHit(el, 'ult', sv(char, 'ult', l, 0), ULT_TOUGHNESS_PRIMARY, { name }), 'ult', name);
      if (others.length) ctx.attack(self, others, atkHit(el, 'ult', sv(char, 'ult', l, 1), ULT_TOUGHNESS_OTHER, { name: `${name}·其他` }), 'ult', `${name}·其他`);

      // When used: restore params[3] (1) SP for allies (also triggers the Talent: +1 【寶石能量】
      // and the CRIT DMG buff on Rin), then make all enemies take +params[4] DMG for params[5] turns.
      // The debuff is applied after the Ultimate's damage (it does not amplify its own hit).
      ctx.changeSp(Math.round(sv(char, 'ult', l, 3)), self);
      const vuln = sv(char, 'ult', l, 4);
      const turns = Math.round(sv(char, 'ult', l, 5));
      for (const e of ctx.enemiesOf(self)) {
        if (ctx.alive(e)) ctx.apply(e, { id: ULT_VULN, name: '山脈震撼', kind: 'debuff', stats: { VULN: vuln }, turns }, self);
      }

      // A6 財源廣進: casting the Ultimate grants 12 【寶石能量】.
      addGem(ctx, self, 12);
      // E6 這次沒漏氣！: also 24 【寶石能量】 and 1 extra turn.
      if (eid(ctx, self) >= 6) {
        addGem(ctx, self, 24);
        ctx.extraTurn(self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '轉換充能',
    use: (ctx, self) => {
      // The generated data's technique is the generic 攻擊 placeholder; the real Technique is
      // raw skill 150807 轉換充能: after use, the next battle starts with 10 extra 【寶石能量】.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·轉換充能：下一次戰鬥開始時獲得 10 點【寶石能量】');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): RinState => ({ gemEnergy: 0, shadowGem: 0, tech: false, jointUsed: false, archerCastNo: 0 }),
    abilities: { basic, skill, enhancedSkill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (isEnhanced(ctx, self)) {
        // Enhanced Skill has no SP cost (it only drains SP above 2), so it is offered at any SP.
        out.push(...enemies.map((t) => ({ ability: 'enhancedSkill', targets: [t] })));
      } else if (ctx.st.sp >= 1) {
        out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      }
      return out;
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      if (isEnhanced(ctx, self)) return { ability: 'enhancedSkill', targets: [enemies[0]] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    // A2 秉持優雅: while Rin is on the field, the SP cap is +2.
    maxSp: (ctx, self) => (ctx.alive(self) ? 2 : 0),
    stats: (ctx, self): Stats | undefined => {
      if (!ctx.alive(self)) return undefined;
      // E6 這次沒漏氣！: All-Type RES PEN +20%.
      return eid(ctx, self) >= 6 ? { RES_PEN: 0.2 } : undefined;
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      if (hit.kind !== 'skill') return;
      // E2 位面的旅行者: Rin's Skill DMG +30% (DMG boost zone).
      if (eid(ctx, self) >= 2) mods.dmgBoost += 0.3;
      // E2's team-wide "all allies' Skill DMG is 130% of original" (final multiplier ×1.3 on Skill
      // hits for every ally while E2 Rin is alive) is applied by `teamAuraModules` in team.ts
      // (`aura:1508e2`) — it cannot be expressed from Rin's kit because `modifyHit` only runs for
      // the attacker's own modules; not duplicated here.
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          const tl = lv(ctx, self, 'talent');
          // Talent 寶石魔術: enter battle with params[0] (20) 【寶石能量】.
          st.gemEnergy += Math.round(sv(char, 'talent', tl, 0));
          // Technique 轉換充能: +10 more at the start of the battle.
          if (st.tech) {
            st.tech = false;
            st.gemEnergy += TECHNIQUE_GEM;
          }
          st.jointUsed = false;
          st.archerCastNo = 0;
          ctx.touch(self);
          // A2 秉持優雅: entering battle, ATK +150% and Quantum RES PEN +15% (permanent for the battle).
          // A2's "Archer also gains this effect when in the team" is applied by `teamAuraModules` in
          // team.ts (`aura:1508a2archer`); kept out of this kit so it is not double-applied.
          ctx.apply(self, { id: A2_BUFF, name: '秉持優雅', kind: 'buff', stats: A2_STATS, durationLabel: '進入戰鬥後' }, self);
          // A4 淑女風範: entering battle, SPD +20% for 3 turns.
          ctx.apply(self, { id: A4_BUFF, name: '淑女風範', kind: 'buff', stats: A4_STATS, turns: A4_TURNS }, self);
          return;
        }
        case 'abilityStart': {
          // Capture Archer's Skill cast ordinal in his current 【迴路連接】 before his kit updates
          // its state (5th cast exits the state, so it cannot be read afterwards).
          if (event.kind === 'skill' && ctx.def(event.unit).kit.id === 'char:1015') {
            const archer = modState<{ active?: boolean; count?: number }>(ctx, event.unit, 'char:1015');
            st.archerCastNo = (archer.active ? archer.count ?? 0 : 0) + 1;
          }
          return;
        }
        case 'abilityEnd': {
          // After Archer's Skill (post SP cost), check 自在遠坂流's trigger.
          if (event.kind === 'skill' && event.ability === 'skill' && ctx.def(event.unit).kit.id === 'char:1015') {
            triggerJoint(ctx, self, event.unit);
          }
          return;
        }
        case 'sp': {
          onSpChange(ctx, self, event.delta, event.unit);
          return;
        }
        case 'turnEnd': {
          if (event.unit === self) {
            // 自在遠坂流's trigger count resets when Rin's turn ends.
            st.jointUsed = false;
            st.archerCastNo = 0;
          }
          return;
        }
        default:
          return;
      }
    },
  };
}
