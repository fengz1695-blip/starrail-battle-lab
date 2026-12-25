import type { Ability, Ctx, Element, Kit, Stats, UnitDef } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 千冶•刃 (1507) — Nihility / Fire. Max-HP-scaling bruiser/support who consumes his own HP to
 * open a Zone (結界) and enter 【無量忿怒】 (Infinite Fury), then empowers his Basic, unlocks his
 * Skill, replaces his Ultimate with 【千冶鑄一，萬劫燼滅】, shreds enemy DEF/vulnerability with
 * 【煞火纏身】 and builds Charge from allied attacks for free extra Skills (treated as follow-up
 * attacks).
 *
 * Numbers from the generated CharacterData (raw 150701–150707), the raw skill table for the
 * alternate skills missing from CharacterData (150708 淬鋒，斷魄 / 150709 extra Skill / 150714
 * 千冶鑄一，萬劫燼滅) and the community wiki where the data has no field (Basic Energy 20,
 * enhanced-Ultimate toughness 20 from Biligame/Fribbels; see notes below).
 *
 * Approximations (also listed in the final report):
 *  - Basic Energy is missing from CharacterData (`energy: undefined`); wiki (Biligame / Gachabase)
 *    lists 20. Enhanced Basic reuses 20 and Basic's 10 toughness (Bittopup lists 30 toughness).
 *  - Skill's 4 bounce hits deal 0 toughness (CharacterData only has the single `toughness: 10`).
 *  - Talent's extra Skill (raw 150709, params [0.1]) reuses the Skill 150702 multipliers and
 *    10% Max-HP cost; its ability Energy is 0 (not present in the raw entry — the Talent's flat
 *    Energy restore is separate).
 *  - 【煞火纏身】's duration for Talent/A4 applications reuses the Ultimate's 2 turns (only the
 *    Ultimate states a duration).
 *  - 千冶鑄一，萬劫燼滅 toughness 20 (wiki Biligame/Fribbels; Bittopup says 60) and post-cast
 *    energy 5 (raw 150714 has no `energy` field; same as 骸骨當爐，血肉即薪's 5 in the data).
 *  - A4's raw params are [10, 0.5, 0.5]; the unreferenced 10 is taken as AGGRO +10 ("被攻擊的
 *    機率提高", following the repo convention where Clara's 5 is AGGRO +5).
 *  - E2's "ally Ultimate count as follow-up attacks" is modelled for damage as +75% FUA
 *    vulnerability AND +75% ULT vulnerability on enemies (so ally Ultimates receive the FUA
 *    boost). Retyping ally Ultimate hit events to `fua` for other kits' FUA triggers is not
 *    possible from this kit; a team-wide module would be needed.
 *  - A6's Ult-DMG branch is likewise a ULT_VULN debuff on enemies while the Zone is active.
 *  - A2 overflow is intercepted for engine `gainEnergy` paths and this kit's own fixed restores;
 *    fixed `ctx.restoreEnergy` from other kits cannot be intercepted by a Module.
 *  - The extra Skill's attack is queued through `ctx.queueFua` with ability/hit kind `fua`.
 */
export const QIANYE_COUNTDOWN_ID = 'qianye-countdown';
const QIANYE_KIT_ID = 'char:1507';

const QIANYE_ZONE = 'qianye:zone';
const QIANYE_BALEFIRE = 'qianye:balefire';
const QIANYE_TAUNT = 'qianye:taunt';
const QIANYE_A6 = 'qianye:a6';
const QIANYE_A6_ULT = 'qianye:a6ult';
const QIANYE_E1 = 'qianye:e1';
const QIANYE_E2 = 'qianye:e2';
const QIANYE_TECH = 'qianye:tech';

/** A2 百煉骨: up to 80 overflow Energy (raw skill tree 1507101 params [0.75, 80]). */
const OVERFLOW_CAP = 80;
const A2_FLOOR = 0.75;
/** A4 raw params [10, 0.5, 0.5]: aggro 10, DMG taken −50%, healing received +50%. */
const A4_AGGRO = 10;
const A4_REDUCTION = 0.5;
const A4_HEAL = 0.5;
/** 十方無赦 (raw 150707 params [[0.9, 2]]): DMG taken −90% for 2 turns. */
const TECH_DR = 0.9;
const TECH_TURNS = 2;
/** Enhanced Ultimate toughness: wiki Biligame / Fribbels 20 (raw 150714 has no toughness field). */
const ENH_ULT_TOUGHNESS = 20;

/**
 * 千冶鑄一，萬劫燼滅 multipliers per level (raw character_skills 150714: 210% → 350% at Lv10 →
 * 420% at Lv15 of Max HP).
 */
const ENH_ULT_TABLE: number[][] = [
  [2.1],
  [2.24],
  [2.38],
  [2.52],
  [2.66],
  [2.8],
  [2.975],
  [3.15],
  [3.325],
  [3.5],
  [3.64],
  [3.78],
  [3.92],
  [4.06],
  [4.2],
];

interface CountdownState {
  active: boolean;
}

export interface QianyeBladeState {
  /** 結界 open and 【無量忿怒】 active (entered and exited together). */
  fury: boolean;
  /** Talent Charge, 0 to cap (9; E2 lowers it to 7). */
  charge: number;
  /** A2 百煉骨 accumulated overflow Energy, 0–80. */
  overflow: number;
  /** E6: the Charge trigger is ready (reset after any unit's turn ends). */
  e6Ready: boolean;
}

/** Index of 千冶•刃's 【無量忿怒】 countdown owned by `master`, or -1. */
function countdownOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.summon && d.master === master && d.kit.id === QIANYE_COUNTDOWN_ID) return i;
  }
  return -1;
}

/** Close the Zone and leave 【無量忿怒】 (shared by the kit, the countdown and lethal protection). */
function exitQianyeFury(ctx: Ctx, master: number): void {
  const state = modState<QianyeBladeState>(ctx, master, QIANYE_KIT_ID);
  if (!state.fury) return;
  state.fury = false;
  state.e6Ready = false;
  ctx.touch(master);
  ctx.removeStatus(master, QIANYE_ZONE);
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side === 'ally') {
      ctx.removeStatus(i, QIANYE_A6);
    } else {
      ctx.removeStatus(i, QIANYE_E1);
      ctx.removeStatus(i, QIANYE_A6_ULT);
    }
  }
  const cd = countdownOf(ctx, master);
  if (cd >= 0) {
    const cst = modState<CountdownState>(ctx, cd, QIANYE_COUNTDOWN_ID);
    cst.active = false;
    ctx.touch(cd);
    // When the countdown itself is acting, endTurn resets its AV from its new 0 SPD; writing ∞
    // here would corrupt the action-value wheel.
    if (ctx.st.current !== cd) ctx.unit(cd).av = Number.POSITIVE_INFINITY;
  }
  // A2 百煉骨: when the Zone closes, if Energy is below 75% restore it to 75% immediately.
  const max = ctx.def(master).maxEnergy;
  const u = ctx.unit(master);
  if (ctx.alive(master) && max > 0 && u.energy < A2_FLOOR * max - 1e-9) {
    ctx.restoreEnergy(master, A2_FLOOR * max - u.energy, '百鍊骨');
  }
  ctx.note('結界解除，退出【無量忿怒】');
}

export function qianyeBladeKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';

  // E3 身渡彼岸，現忿怒本相: Ultimate +2, Talent +2; E5 自斷苦己，知死所由生: Skill +2, Basic +1.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): QianyeBladeState => modState<QianyeBladeState>(ctx, self, id);
  const maxHpOf = (ctx: Ctx, self: number): number => ctx.unit(self).maxHp;

  /** Charge cap: 9 (Talent params[0]); E2 lowers it to 7. */
  const chargeCap = (ctx: Ctx, self: number): number => {
    if (eid(ctx, self) >= 2) return 7;
    return Math.max(1, Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 0)));
  };

  /** Living, non-summon ally characters other than 千冶•刃 whose Path is Nihility. */
  const hasOtherNihility = (ctx: Ctx, self: number): boolean => {
    for (let i = 0; i < ctx.count(); i++) {
      if (i === self) continue;
      const d = ctx.def(i);
      if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
      const cid = d.key.split(':')[0];
      if (cid !== char.id && getCharacter(cid)?.path === 'Nihility') return true;
    }
    return false;
  };

  /** 【煞火纏身】 (Balefire Bind): DEF −params[6]%, DMG taken +params[3]%, params[7] (2) turns. */
  const applyBalefire = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    const l = lv(ctx, self, 'ult');
    ctx.apply(
      target,
      {
        id: QIANYE_BALEFIRE,
        name: '煞火纏身',
        kind: 'debuff',
        stats: { DEF_P: -sv(char, 'ult', l, 6), VULN: sv(char, 'ult', l, 3) },
        turns: Math.max(1, Math.round(sv(char, 'ult', l, 7))),
      },
      self,
    );
  };

  const applyTaunt = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    ctx.apply(target, { id: QIANYE_TAUNT, name: '嘲諷', kind: 'debuff', turns: 1 }, self);
  };

  /** E2 心若死灰，而爐火未熄: FUA DMG +75% (and ally Ultimates count as FUA → +75% Ultimate DMG). */
  const applyE2 = (ctx: Ctx, self: number, target: number): void => {
    if (eid(ctx, self) < 2 || !ctx.alive(self) || !ctx.alive(target) || !ctx.isEnemy(target)) return;
    if (ctx.status(target, QIANYE_E2)) return;
    ctx.apply(
      target,
      {
        id: QIANYE_E2,
        name: '心若死灰，而爐火未熄',
        kind: 'debuff',
        stats: { FUA_VULN: 0.75, ULT_VULN: 0.75 },
        durationLabel: '星魂2',
      },
      self,
    );
  };

  const syncE2Enemies = (ctx: Ctx, self: number): void => {
    if (eid(ctx, self) < 2 || !ctx.alive(self)) return;
    for (const t of ctx.enemiesOf(self)) applyE2(ctx, self, t);
  };

  /** Zone-bound enemy debuffs: E1 All-Type RES −20%, A6 ally Ultimate DMG +75% (other Nihility). */
  const ensureZoneDebuff = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    const st = stateOf(ctx, self);
    if (!st.fury) return;
    if (eid(ctx, self) >= 1 && !ctx.status(target, QIANYE_E1)) {
      ctx.apply(
        target,
        {
          id: QIANYE_E1,
          name: '我歿之前，我仍未成形',
          kind: 'debuff',
          stats: { RES_PEN: 0.2 },
          durationLabel: '結界持續期間',
        },
        self,
      );
    }
    const other = hasOtherNihility(ctx, self);
    const ultVuln = ctx.status(target, QIANYE_A6_ULT);
    if (other && !ultVuln) {
      ctx.apply(
        target,
        {
          id: QIANYE_A6_ULT,
          name: '萬淬心·終結技易傷',
          kind: 'debuff',
          stats: { ULT_VULN: 0.75 },
          durationLabel: '結界持續期間',
        },
        self,
      );
    } else if (!other && ultVuln) {
      ctx.removeStatus(target, QIANYE_A6_ULT);
    }
  };

  /** Sync all Zone-wide effects: A6 ally DMG (+50%, +50% more with E4), E1/A6 enemy debuffs, E2. */
  const syncZoneAuras = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.fury || !ctx.alive(self)) return;
    const allyDmg = 0.5 + (eid(ctx, self) >= 4 ? 0.5 : 0);
    for (const a of ctx.alliesOf(self)) {
      const inst = ctx.status(a, QIANYE_A6);
      if (inst) {
        if ((inst.stats?.DMG_P ?? 0) !== allyDmg) {
          inst.stats = { DMG_P: allyDmg };
          ctx.touch(a);
        }
      } else {
        ctx.apply(
          a,
          { id: QIANYE_A6, name: '萬淬心', kind: 'buff', stats: { DMG_P: allyDmg }, durationLabel: '結界持續期間' },
          self,
        );
      }
    }
    for (let i = 0; i < ctx.count(); i++) {
      if (!ctx.isEnemy(i)) continue;
      if (!ctx.alive(i)) continue;
      ensureZoneDebuff(ctx, self, i);
      applyE2(ctx, self, i);
    }
  };

  const enterFury = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.fury) return;
    st.fury = true;
    st.e6Ready = true;
    ctx.touch(self);
    ctx.apply(self, { id: QIANYE_ZONE, name: '無量忿怒', kind: 'buff', durationLabel: '結界持續期間' }, self);
    const cd = countdownOf(ctx, self);
    if (cd >= 0) {
      const cst = modState<CountdownState>(ctx, cd, QIANYE_COUNTDOWN_ID);
      cst.active = true;
      ctx.touch(cd);
      // Fixed countdown speed params[4] (70). The countdown base SPD is 70; active adds SPD_C 0.
      const spd = sv(char, 'ult', lv(ctx, self, 'ult'), 4) || 70;
      ctx.unit(cd).av = ctx.rules.cycleAv / spd;
    }
    syncZoneAuras(ctx, self);
    ctx.note('消耗生命展開結界，進入【無量忿怒】');
  };

  /** A2 百煉骨: fixed Energy restores that would exceed the cap bank the excess (including Talent). */
  const restoreWithOverflow = (ctx: Ctx, self: number, amount: number, reason: string): void => {
    if (amount <= 0 || !ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    const max = ctx.def(self).maxEnergy;
    const u = ctx.unit(self);
    if (max > 0) {
      const room = Math.max(0, max - u.energy);
      const excess = Math.max(0, amount - room);
      if (excess > 1e-9) {
        st.overflow = Math.min(OVERFLOW_CAP, st.overflow + excess);
        ctx.touch(self);
      }
    }
    ctx.restoreEnergy(self, amount, reason);
  };

  /** A2 百煉骨: on casting an Ultimate, clear the stored overflow and restore that much Energy. */
  const releaseOverflow = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.overflow <= 0) return;
    const amount = st.overflow;
    st.overflow = 0;
    ctx.touch(self);
    ctx.restoreEnergy(self, amount, '百鍊骨·溢出能量');
    ctx.note(`行跡·百鍊骨：歸還溢出能量 ${amount.toFixed(1)}`);
  };

  /**
   * Gain Charge (Talent 因果盡償). At the cap, if current HP > 1: consume the Charge, restore
   * Talent params[1] Energy (15–30, Lv10 25) and cast one extra Skill as a follow-up attack.
   */
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    if (!st.fury) return;
    const cap = chargeCap(ctx, self);
    st.charge = Math.min(cap, st.charge + n);
    ctx.touch(self);
    if (st.charge < cap - 1e-9) return;
    if (ctx.unit(self).hp <= 1 + 1e-9) return;
    st.charge = Math.max(0, st.charge - cap);
    ctx.touch(self);
    const tl = lv(ctx, self, 'talent');
    const energy = sv(char, 'talent', tl, 1);
    restoreWithOverflow(ctx, self, energy, '天賦·因果盡償');
    ctx.note(`天賦·因果盡償：充能 ${cap}/${cap} → 回復 ${energy.toFixed(1)} 能量，額外施放 1 次戰技（視為追加攻擊）`);
    if (ctx.enemiesOf(self).length > 0) ctx.queueFua(self, 'talentSkill');
  };

  /** 刃下，歸葬: consume 10% Max HP (floored at 1), AoE + 4 random bounces; `extra` = Talent FUA. */
  const castSkill = (ctx: Ctx, self: number, extra: boolean): boolean => {
    const st = stateOf(ctx, self);
    if (!ctx.alive(self) || !st.fury) return false;
    if (!extra && ctx.unit(self).hp <= 1 + 1e-9) return false;
    const l = lv(ctx, self, 'skill');
    // 10% Max HP consumed before damage; ctx.consumeHp floors at 1 HP.
    ctx.consumeHp(self, sv(char, 'skill', l, 3) * maxHpOf(ctx, self));
    const enemies = ctx.enemiesOf(self);
    if (!enemies.length) return true;
    const kind = extra ? ('fua' as const) : ('skill' as const);
    const name = char.skills.skill?.name ?? '刃下，歸葬';
    const mainMult = sv(char, 'skill', l, 0);
    const bounceCount = Math.max(0, Math.round(sv(char, 'skill', l, 1)));
    const bounceMult = sv(char, 'skill', l, 2);
    const tough = char.skills.skill?.toughness ?? 10;
    ctx.attack(
      self,
      [...enemies],
      { element: el, kind, scaling: { HP: mainMult }, toughness: tough, name },
      kind,
      name,
    );
    for (let k = 0; k < bounceCount; k++) {
      const t = randomFoe(ctx, self);
      if (t < 0) break;
      ctx.attack(
        self,
        t,
        // Bounce toughness is not in the data (Skill toughness 10 covers the main hit; approximation: 0).
        { element: el, kind, scaling: { HP: bounceMult }, toughness: 0, name: `${name}·額外` },
        kind,
        `${name}·額外`,
      );
    }
    return true;
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    // Energy is missing from CharacterData; wiki (Biligame / Gachabase): 20.
    energy: char.skills.basic?.energy ?? 20,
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
          scaling: { HP: sv(char, 'basic', l, 0) },
          toughness: char.skills.basic?.toughness ?? 10,
        },
        'basic',
        char.skills.basic?.name,
      );
      applyTaunt(ctx, self, t);
    },
  };

  const enhBasic: Ability = {
    id: 'enhBasic',
    kind: 'basic',
    name: '淬鋒，斷魄',
    // Enhanced Basic entry 150708 has no energy field; same 20 as Basic (wiki).
    energy: 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      // Raw 150708 table is exactly 2× the Basic table at every level (50% → 140% Max HP).
      const mult = 2 * sv(char, 'basic', l, 0);
      ctx.attack(
        self,
        t,
        {
          element: el,
          kind: 'basic',
          scaling: { HP: mult },
          // Enhanced basic toughness is not in the data; reused Basic's 10 (approx; Bittopup says 30).
          toughness: char.skills.basic?.toughness ?? 10,
        },
        'basic',
        '淬鋒，斷魄',
      );
      applyTaunt(ctx, self, t);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    // Official Skill text: 施放戰技時不消耗戰技點 (+0). Data omits `sp`.
    sp: 0,
    use: (ctx, self) => {
      castSkill(ctx, self, false);
    },
  };

  const talentSkill: Ability = {
    id: 'talentSkill',
    kind: 'fua',
    name: char.skills.skill?.name,
    // Extra Skill from the Talent: raw 150709 only carries the 10% HP cost; ability energy not
    // listed → modelled as 0 (the Talent's flat Energy restore is separate).
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const cast = castSkill(ctx, self, true);
      // E1 我歿之前，我仍未成形: after the Talent's extra Skill, delay the countdown 15%.
      if (cast && eid(ctx, self) >= 1 && stateOf(ctx, self).fury) {
        const cd = countdownOf(ctx, self);
        if (cd >= 0) {
          ctx.delay(cd, 0.15);
          ctx.note('星魂1·我歿之前，我仍未成形：額外戰技後【無量忿怒】倒數計時延後 15%');
        }
      }
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (st.fury) return;
      releaseOverflow(ctx, self);
      const l = lv(ctx, self, 'ult');
      for (const t of ctx.enemiesOf(self)) applyBalefire(ctx, self, t);
      // Consume params[0] (20%) Max HP (floors at 1 HP) then open the Zone and enter 【無量忿怒】.
      ctx.consumeHp(self, sv(char, 'ult', l, 0) * maxHpOf(ctx, self));
      if (!ctx.alive(self)) return;
      enterFury(ctx, self);
    },
  };

  const ultVendetta: Ability = {
    id: 'ultVendetta',
    kind: 'ult',
    name: '千冶鑄一，萬劫燼滅',
    // Raw 150714 has no energy field; uses the Ultimate's 5 (same as 骸骨當爐，血肉即薪 in data).
    energy: 5,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (!st.fury) return;
      releaseOverflow(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const l = lv(ctx, self, 'ult');
      const mult = svp(ENH_ULT_TABLE, l, 0) * (eid(ctx, self) >= 6 ? 1.5 : 1);
      ctx.attack(
        self,
        [...enemies],
        { element: el, kind: 'ult', scaling: { HP: mult }, toughness: ENH_ULT_TOUGHNESS, name: '千冶鑄一，萬劫燼滅' },
        'ult',
        '千冶鑄一，萬劫燼滅',
      );
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    // Real 秘技 is 十方無赦 (raw 150707; matches the generated simplified desc). CharacterData's
    // technique entry is 斷念一斬 (raw 150706, the overworld swing) carrying the toughness 20.
    name: '十方無赦',
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const tough = char.skills.technique?.toughness ?? 20;
      for (const t of enemies) {
        applyTaunt(ctx, self, t);
        if (tough > 0) ctx.toughness(self, t, tough, el);
      }
      ctx.apply(
        self,
        {
          id: QIANYE_TECH,
          name: '十方無赦',
          kind: 'buff',
          stats: { DMG_REDUCTION: TECH_DR },
          turns: TECH_TURNS,
        },
        self,
      );
    },
  };

  return {
    id,
    name: char.name,
    createState: (): QianyeBladeState => ({ fury: false, charge: 0, overflow: 0, e6Ready: true }),
    abilities: { basic, enhBasic, skill, talentSkill, ult, ultVendetta, technique },
    stats: (ctx, self): Stats | undefined => {
      const st = stateOf(ctx, self);
      if (!st.fury || !ctx.alive(self)) return undefined;
      const l = lv(ctx, self, 'ult');
      return {
        // 【無量忿怒】: CRIT Rate +params[1] (20%), CRIT DMG +params[2] (30% → 75%).
        CR: sv(char, 'ult', l, 1),
        CD: sv(char, 'ult', l, 2),
        // A4 千鍛魂: increased chance to be attacked, DMG taken −50%, healing received +50%.
        AGGRO: A4_AGGRO,
        DMG_REDUCTION: A4_REDUCTION,
        HEAL_RECEIVED: A4_HEAL,
      };
    },
    modifyHit: (ctx, self, mods) => {
      // A6 萬淬心 (no other Nihility ally): 千冶•刃's own DMG +75% more while the Zone is active.
      if (stateOf(ctx, self).fury && !hasOtherNihility(ctx, self)) mods.dmgBoost += 0.75;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      const st = stateOf(ctx, self);
      if (st.fury) {
        const out = enemies.map((t) => ({ ability: 'enhBasic', targets: [t] }));
        if (ctx.unit(self).hp > 1 + 1e-9) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
        return out;
      }
      return enemies.map((t) => ({ ability: 'basic', targets: [t] }));
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      return stateOf(ctx, self).fury
        ? [{ ability: 'ultVendetta', targets: [...enemies] }]
        : [{ ability: 'ult', targets: [...enemies] }];
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.fury) {
        return ctx.unit(self).hp > 1 + 1e-9
          ? { ability: 'skill', targets: [enemies[0]] }
          : { ability: 'enhBasic', targets: [enemies[0]] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    /**
     * Taunt (Basic / enhanced Basic / Technique) forces enemy single-target attacks onto 千冶•刃.
     * Like Mydei / Trailblazer•Preservation / Yunli, the engine's `taunt` hook has no attacker
     * argument, so any living enemy carrying 千冶's taunt enables it (approximation for
     * single-target taunt on only the target).
     */
    taunt: (ctx, self) => {
      if (!ctx.alive(self)) return false;
      for (let i = 0; i < ctx.count(); i++) {
        if (!ctx.isEnemy(i) || !ctx.alive(i)) continue;
        const s = ctx.status(i, QIANYE_TAUNT);
        if (s && s.source === self) return true;
      }
      return false;
    },
    /**
     * Lethal protection in 【無量忿怒】: instead of being knocked out, exit the Zone / 【無量忿怒】
     * and heal params[5] (50%) Max HP. Outside the Zone normal defeat applies.
     */
    preventDeath: (ctx, self, target) => {
      if (target !== self) return false;
      const st = stateOf(ctx, self);
      if (!st.fury) return false;
      const l = lv(ctx, self, 'ult');
      const healRatio = sv(char, 'ult', l, 5);
      const maxHp = maxHpOf(ctx, self);
      exitQianyeFury(ctx, self);
      if (ctx.alive(self)) {
        ctx.heal(self, self, {}, healRatio * maxHp);
        ctx.note(`受到致命攻擊：不陷入無法戰鬥，解除結界並回復 ${(healRatio * 100).toFixed(0)}% 生命上限`);
      }
      return true;
    },
    /** A2 百煉骨: energy gained beyond the maximum accumulates as overflow (up to 80). */
    energyGain: (ctx, self, base) => {
      const st = stateOf(ctx, self);
      const u = ctx.unit(self);
      const max = ctx.def(self).maxEnergy;
      if (base > 0 && max > 0 && ctx.alive(self)) {
        const scaled = base * (1 + (ctx.stats(self).ERR ?? 0));
        const room = Math.max(0, max - u.energy);
        const excess = Math.max(0, scaled - room);
        if (excess > 1e-9) {
          st.overflow = Math.min(OVERFLOW_CAP, st.overflow + excess);
          ctx.touch(self);
          ctx.note(`行跡·百鍊骨：溢出能量 +${excess.toFixed(1)}（${st.overflow.toFixed(1)}/${OVERFLOW_CAP}）`);
        }
      }
      return base;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // A2 百煉骨: at battle start, if Energy is below 75% restore it to 75% immediately.
          const max = ctx.def(self).maxEnergy;
          const u = ctx.unit(self);
          if (ctx.alive(self) && max > 0 && u.energy < A2_FLOOR * max - 1e-9) {
            ctx.restoreEnergy(self, A2_FLOOR * max - u.energy, '百煉骨');
          }
          syncE2Enemies(ctx, self);
          break;
        }
        case 'waveStart': {
          syncE2Enemies(ctx, self);
          if (st.fury) syncZoneAuras(ctx, self);
          break;
        }
        case 'enemyEnter': {
          applyE2(ctx, self, event.unit);
          if (st.fury) ensureZoneDebuff(ctx, self, event.unit);
          break;
        }
        case 'phaseChange': {
          applyE2(ctx, self, event.unit);
          if (st.fury) ensureZoneDebuff(ctx, self, event.unit);
          break;
        }
        case 'turnStart': {
          if (event.unit === self && ctx.alive(self)) {
            syncE2Enemies(ctx, self);
            if (st.fury) syncZoneAuras(ctx, self);
          }
          break;
        }
        case 'turnEnd': {
          // E6 神若當殞，自誓弒壽瘟: the Charge effect can trigger again after any unit's turn ends.
          if (!st.e6Ready) {
            st.e6Ready = true;
            ctx.touch(self);
          }
          break;
        }
        case 'hpLoss': {
          // E6: while the Zone is active, taking DMG or consuming HP grants 1 Charge (once per turn window).
          if (
            event.unit === self &&
            event.amount > 0 &&
            st.fury &&
            eid(ctx, self) >= 6 &&
            st.e6Ready &&
            ctx.alive(self)
          ) {
            st.e6Ready = false;
            ctx.touch(self);
            ctx.note('星魂6·神若當殞，自誓弒壽瘟：受到傷害或消耗生命 → 充能 +1');
            addCharge(ctx, self, 1);
          }
          break;
        }
        case 'energy': {
          // A2 百煉骨: when Energy is restored to its maximum, cleanse all debuffs on 千冶•刃.
          if (event.unit === self && ctx.alive(self)) {
            const max = ctx.def(self).maxEnergy;
            if (max > 0 && ctx.unit(self).energy >= max - 1e-9) {
              let cleansed = 0;
              for (const s of [...ctx.unit(self).statuses]) {
                if (s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control') {
                  ctx.removeStatus(self, s.id);
                  cleansed += 1;
                }
              }
              if (cleansed > 0) ctx.note(`行跡·百鍊骨：能量恢復至上限，解除 ${cleansed} 個負面效果`);
            }
          }
          break;
        }
        case 'afterAttack': {
          if (!st.fury || !ctx.alive(self)) break;
          const attacker = ctx.def(event.unit);
          if (attacker.side === 'ally') {
            // Talent 因果盡償: after any allied target attacks an enemy, those enemies get 【煞火纏身】
            // and 千冶•刃 gains 1 Charge.
            for (const t of event.targets) {
              if (ctx.isEnemy(t) && ctx.alive(t)) applyBalefire(ctx, self, t);
            }
            ctx.note('天賦·因果盡償：我方目標攻擊敵方 → 【煞火纏身】與充能 +1');
            addCharge(ctx, self, 1);
          } else if (event.targets.includes(self)) {
            // A4 千鍛魂: after being attacked while the Zone is active, the attacker gets 【煞火纏身】
            // and 千冶•刃 gains 1 Charge.
            if (ctx.isEnemy(event.unit) && ctx.alive(event.unit)) applyBalefire(ctx, self, event.unit);
            ctx.note('行跡·千鍛魂：受到攻擊 → 攻擊者陷入【煞火纏身】與充能 +1');
            addCharge(ctx, self, 1);
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            exitQianyeFury(ctx, self);
            if (eid(ctx, self) >= 2) {
              for (let i = 0; i < ctx.count(); i++) if (ctx.isEnemy(i)) ctx.removeStatus(i, QIANYE_E2);
            }
          } else if (st.fury) {
            syncZoneAuras(ctx, self);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/** 千冶•刃's 【無量忿怒】 countdown: fixed 70 SPD while active, inactive (0 SPD, cannot act) otherwise. */
export function qianyeCountdownDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const kit: Kit = {
    id: QIANYE_COUNTDOWN_ID,
    name: '無量忿怒倒數',
    createState: (): CountdownState => ({ active: false }),
    stats: (ctx, self) => {
      const st = modState<CountdownState>(ctx, self, QIANYE_COUNTDOWN_ID);
      // Base SPD is 70: active → 70, inactive → 0 (never gets a natural turn).
      return { SPD_C: st.active ? 0 : -70 };
    },
    cannotAct: (ctx, self) => !modState<CountdownState>(ctx, self, QIANYE_COUNTDOWN_ID).active,
    abilities: {
      expire: {
        id: 'expire',
        kind: 'fua',
        name: '無量忿怒結束',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const cst = modState<CountdownState>(ctx, self, QIANYE_COUNTDOWN_ID);
          if (!cst.active) return;
          cst.active = false;
          ctx.touch(self);
          const master = ctx.def(self).master!;
          const mState = modState<QianyeBladeState>(ctx, master, QIANYE_KIT_ID);
          if (mState.fury) {
            exitQianyeFury(ctx, master);
          } else {
            ctx.note('無量忿怒倒數結束');
          }
        },
      },
    },
    options: (ctx, self) =>
      modState<CountdownState>(ctx, self, QIANYE_COUNTDOWN_ID).active ? [{ ability: 'expire', targets: [] }] : [],
    decide: () => ({ ability: 'expire', targets: [] }),
  };
  return {
    key: `qianye-countdown:${masterIndex}`,
    name: '無量忿怒倒數',
    side: 'ally',
    order: 104 + masterIndex,
    element: char.element,
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 70 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    countdown: true,
    master: masterIndex,
    kit,
  };
}
