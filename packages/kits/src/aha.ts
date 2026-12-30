import type { Ability, ActionCommand, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { certifiedBangerOf, findAhaUnit, isAhaAscended, sumTeammateCertifiedBanger, triggerAhaInstant } from './elation.ts';

/**
 * 星神★阿哈 Aeon ★ Aha (1511, Elation, Quantum) — the Aeon of Elation as a playable character.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent) and, for the rows the
 * generated data lacks, from the raw community tables in `.cache/raw/mar7th/index_min/cht/character_skills.json`:
 * the Elation Skill 滿月，是神在的時間 (151120), the minor trace 歡愉萬相★無中生有 (151129), the second talent
 * 阿哈正傳 (151131, 歡愉負債) and the technique ABRACADABRA！ (151107); the bonus-ability parameters come from
 * the skill tree (1511101–1511103) and the tooltips from the Bilibili Wiki (`.cache/out/aha-bili.txt`).
 * The Elation damage formula and the Aha Instant live in `elation.ts` / the engine.
 *
 * How it plays out:
 *   - 【願力】 is the Energy gauge (`maxEnergy` 10 = the overflow cap, Ultimate at 8, set in team.ts).
 *     It rises by 1 after his Basic, Skill and Elation Skill, by 1 the first time the team's 笑點 reaches 40
 *     (re-armable after his own turn ends), by A2 on the first ally heal / shield per Ultimate, and E1's +5 at
 *     battle start.
 *   - The Skill marks another ally as 【「歡愉」令使】 (as long as it is the latest target): their 歡愉度 rises,
 *     each of their turn starts grants him 1 願力, and a follow-up attack hits every enemy. A1 adds an extra
 *     hit of the holder's own Elation DMG (not an attack) and restores 1 Skill Point.
 *   - The Ultimate advances him 20%, grants 【歡愉萬相】 for 3 turns — the `aha:faces` status that elevates the
 *     Elation path (`getAhaAscension`: tier 1 / tier 2 with E2; +30/60% DEF ignore and +12/20% CRIT Rate for
 *     him while it lasts, 10% 笑點 refunded after Aha Instant) — and deals 160%–240% + 5 random hits.
 *   - His Elation Skill 滿月，是神在的時間 always runs last in Aha Instant: all enemies take 45–75% of his
 *     Elation DMG and then 20% of the non-true damage dealt during that Aha Instant as true DMG split among
 *     them (E4: ×1.25).
 *   - 阿哈正傳 accumulates 【歡愉負債】 on every enemy struck by him or an ally (25% of the HP lost, max 10% of
 *     the enemy's Max HP; kept across boss phases; E6: always at least 20%).
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1511'] = ahaKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1511'] = { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } }`.
 *   2. `team.ts` `buildAllyUnit`: `maxEnergy` 10 for 1511 (the generated `maxSp` 8 is the Ultimate threshold).
 *
 * Approximations / known gaps:
 *   - 【歡愉負債】 only accumulates (the texts here do not state what it does when paid; no consumer is modelled).
 *   - The Ultimate's "advance 阿哈 20%" is applied to 星神★阿哈 himself.
 *   - The A1 extra Elation DMG is resolved by the 令使 holder with its own element / stats and is not an attack.
 *   - E4: his Elation DMG uses current 笑點 + 100% of the other allies' Certified Banger as its P; E4's true-DMG
 *     ratio is 20% × 1.25 = 25%.
 *   - The technique triggers the Aha Instant at battle start with a fixed 20 笑點 without consuming 笑點.
 *   - `elationSkill`'s true-DMG tally comes from the framework's `ahaDamageTally` (all allied damage since the
 *     Aha Instant started, true damage included); when the Elation Skill is invoked outside Aha Instant by
 *     another character's Ultimate the tally is 0 unless that caller passes one.
 *   - A3 reads the final SPD from the pool inside `statsFrom`; the 30% advance and E1's +5 願力 happen at
 *     battle start (E1's MERRYMAKE aura is applied to the allies present, and to memosprites as they are
 *     summoned, and removed when he falls).
 */

const AHA_KIT_ID = 'char:1511';
/** 【歡愉萬相】 status read by `getAhaAscension` (elation.ts). */
const FACES = 'aha:faces';
const ENVOY = 'aha:envoy';
const TALENT_CD = 'aha:talentCd';
const E1_AURA = 'aha:e1';
const TECHNIQUE_NAME = 'ABRACADABRA！';

// ---------------------------------------------------------------------------------------------
// Raw tables
// ---------------------------------------------------------------------------------------------

/** 151120 滿月，是神在的時間 (Elation Skill), levels 1–15: [AoE elationScaling, true-DMG ratio of the tally]. */
const FULL_MOON: number[][] = [[0.3, 0.2], [0.33, 0.2], [0.36, 0.2], [0.39, 0.2], [0.42, 0.2], [0.45, 0.2], [0.4875, 0.2], [0.525, 0.2], [0.5625, 0.2], [0.6, 0.2], [0.63, 0.2], [0.66, 0.2], [0.69, 0.2], [0.72, 0.2], [0.75, 0.2]];
/** 151129 歡愉萬相★無中生有 (ascension tiers E0–E1 / E2+): [refund ratio, DEF ignore, CRIT Rate]. */
const FACE_PATH: number[][] = [[0.1, 0.3, 0.12], [0.1, 0.6, 0.2]];
/** 151131 阿哈正傳 (歡愉負債): [share of HP lost, 1, cap as a share of the enemy's Max HP]. */
const DEBT_PARAMS: number[] = [0.25, 1, 0.1];
/** 1511101 愚弄眾神的玩笑 (A1): [令使's Elation DMG scaling, 3, Skill Points restored]. */
const A1_PARAMS: number[] = [0.2, 3, 1];
/** 1511102 戲中人的異想國 (A2): [願力 on an ally heal / shield, triggers per Ultimate]. */
const A2_PARAMS: number[] = [1, 1];
/** 1511103 盒中蘊藏的世界 (A3): [SPD threshold 1, SPD threshold 2, 歡愉度 1, 歡愉度 2, battle-start advance]. */
const A3_PARAMS: number[] = [125, 150, 1.2, 1.5, 0.3];
/** 151107 ABRACADABRA！ (technique): [fixed 笑點 counted, seconds (out of battle)]. */
const TECH_PARAMS: number[] = [20, 20];
/** E1: 願力 at battle start; MERRYMAKE (增笑) for all allies while he is on the field. */
const E1_WISH = 5;
const E1_MERRYMAKE = 0.15;
/** E4: 滿月's true-DMG ratio ×1.25. */
const E4_TRUE_FACTOR = 1.25;
/** E6: enemies always hold at least this share of 歡愉負債; the first Ultimate advances 100% and grants 100 笑點. */
const E6_DEBT_FLOOR = 0.2;
const E6_FIRST_ULT_PUNCHLINES = 100;
/** Elation Skill base level (Lv1–15 table); E3 / E5 each add +1. */
const ELATION_BASE_LEVEL = 10;
const ELATION_TOUGHNESS = 10;
const BASIC_TOUGHNESS = 10;
const SKILL_TOUGHNESS = 10;
const ULT_TOUGHNESS = 20;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface AhaState {
  /** The 【「歡愉」令使】 holder, or -1. */
  envoy: number;
  /** The 笑點-reached talent trigger is ready again (reset at the end of his own turns). */
  cdReady: boolean;
  /** A2: the ally heal / shield 願力 trigger has been used since the last Ultimate. */
  a2Used: boolean;
  /** E6: the first Ultimate has been cast. */
  e6UltUsed: boolean;
  /** 阿哈正傳: accumulated 【歡愉負債】 per enemy index. */
  debt: Record<string, number>;
  /** 【歡愉萬相】 turns left. */
  facesTurns: number;
  /** Technique pending at battle start. */
  tech: boolean;
  /** Battle start handled once. */
  started: boolean;
}

function stateOf(ctx: Ctx, self: number): AhaState {
  return modState<AhaState>(ctx, self, AHA_KIT_ID);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: ult +2, basic +1; E5: skill +2, talent +2). */
function ahaLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
function elationLv(ctx: Ctx, self: number): number {
  const e = eid(ctx, self);
  return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
}

/** Active ascension tier (0 when 【歡愉萬相】 is not held). */
function faceTier(ctx: Ctx, self: number): 0 | 1 | 2 {
  return ctx.status(self, FACES) ? (eid(ctx, self) >= 2 ? 2 : 1) : 0;
}

/** Gain 【願力】 (never ERR-scaled; capped at the unit's max Energy, the overflow cap). */
function addWish(ctx: Ctx, self: number, n: number, reason = '願力'): void {
  if (n <= 0 || !ctx.alive(self)) return;
  ctx.restoreEnergy(self, n, reason, true);
}

/**
 * Certified Banger count used by Aeon ★ Aha's own non-Aha-Instant Elation DMG: his own Certified Banger plus,
 * at E4, 100% of the other allies' Certified Banger.
 */
function ahaPunchlines(ctx: Ctx, self: number): number {
  const base = certifiedBangerOf(ctx, self);
  return eid(ctx, self) >= 4 ? base + sumTeammateCertifiedBanger(ctx, self) : base;
}

/** One of Aeon ★ Aha's Elation attacks (Elation DMG scaled by `scaling`). */
function elationAttack(ctx: Ctx, self: number, targets: number[], scaling: number, actionKind: 'basic' | 'skill' | 'ult' | 'fua' | 'elation', name: string, toughness: number, pLines?: number): void {
  const els = (ctx.def(self).element ?? 'Quantum') as Element;
  ctx.attack(self, targets, { element: els, kind: 'elation', elationScaling: scaling, punchlines: pLines ?? ahaPunchlines(ctx, self), toughness, name }, actionKind, name);
}

/** A single Elation hit that is not an attack (no `afterAttack`). */
function elationHit(ctx: Ctx, src: number, target: number, scaling: number, name: string, element?: Element): void {
  const els = element ?? (ctx.def(src).element as Element);
  const p = ctx.def(src).kit.id === AHA_KIT_ID ? ahaPunchlines(ctx, src) : certifiedBangerOf(ctx, src);
  ctx.hit(src, target, { element: els, kind: 'elation', elationScaling: scaling, punchlines: p, name });
}

/** Highest-ATK living ally other than 阿哈 (auto target of the Skill's 【令使】). */
function pickEnvoy(ctx: Ctx, self: number): number {
  const pool = ctx.alliesOf(self).filter((a) => a !== self && ctx.alive(a));
  if (!pool.length) return -1;
  return [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0];
}

/** Apply (or refresh) the E1 MERRYMAKE aura on one ally. */
function applyE1Aura(ctx: Ctx, self: number, target: number): void {
  if (eid(ctx, self) < 1 || !ctx.alive(target)) return;
  ctx.apply(target, { id: E1_AURA, name: '誰在太初噤聲時笑場', kind: 'buff', stats: { MERRYMAKE: E1_MERRYMAKE }, manualTurns: true, durationLabel: '星神★阿哈在場' }, self);
}

/** Clamp an enemy's current HP to its Max HP suppressed by 【歡愉負債】 (`maxHp - debt`). */
function enforceDebtCap(ctx: Ctx, self: number, target: number): void {
  if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
  const debt = stateOf(ctx, self).debt[String(target)] ?? 0;
  if (debt <= 0) return;
  const u = ctx.unit(target);
  const ceiling = Math.max(1, u.maxHp - debt);
  if (u.hp > ceiling) {
    u.hp = ceiling;
    ctx.touch(target);
  }
}

/** 阿哈正傳: raise the 【歡愉負債】 of `target` (E6 floor: 20% of its Max HP) and suppress its HP ceiling. */
function raiseDebt(ctx: Ctx, self: number, target: number, amount: number): void {
  if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
  const st = stateOf(ctx, self);
  const maxHp = ctx.unit(target).maxHp;
  const floor = eid(ctx, self) >= 6 ? maxHp * E6_DEBT_FLOOR : 0;
  const cap = Math.max(maxHp * DEBT_PARAMS[2], floor);
  const key = String(target);
  st.debt[key] = Math.min(cap, Math.max(floor, (st.debt[key] ?? 0) + amount));
  enforceDebtCap(ctx, self, target);
}

/** Ensure every enemy currently holds the 歡愉負債 the rules require (E6 floor / existing). */
function syncDebts(ctx: Ctx, self: number): void {
  const st = stateOf(ctx, self);
  for (const t of ctx.enemiesOf(self)) {
    if (!ctx.alive(t)) continue;
    const key = String(t);
    if (eid(ctx, self) >= 6) raiseDebt(ctx, self, t, 0);
    else if (st.debt[key] === undefined) st.debt[key] = 0;
    else enforceDebtCap(ctx, self, t);
  }
}

// ---------------------------------------------------------------------------------------------
// 星神★阿哈
// ---------------------------------------------------------------------------------------------

export function ahaKit(char: CharacterData): Kit {
  const id = AHA_KIT_ID;
  const el: Element = 'Quantum';

  /** 點星，開幕！: Elation DMG equal to #1% to one enemy; after use 願力 +1. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 0,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = ahaLv(ctx, self, char, 'basic');
      elationAttack(ctx, self, [t], sv(char, 'basic', l, 0), 'basic', char.skills.basic?.name ?? '點星，開幕！', BASIC_TOUGHNESS);
      addWish(ctx, self, 1, '天賦·與祂共演，奇跡新篇');
    },
  };

  /** 此乃令使，阿哈認證™: mark another ally as 【「歡愉」令使】, then a follow-up attack on all enemies. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: -1,
    use: (ctx, self, targets) => {
      const l = ahaLv(ctx, self, char, 'skill');
      const st = stateOf(ctx, self);
      let t = targets[0] ?? -1;
      if (t < 0 || t === self || !ctx.alive(t)) t = pickEnvoy(ctx, self);
      if (t >= 0) {
        if (st.envoy >= 0 && st.envoy !== t) ctx.removeStatus(st.envoy, ENVOY);
        st.envoy = t;
        ctx.apply(t, { id: ENVOY, name: '「歡愉」令使', kind: 'buff', stats: { ELATION: sv(char, 'skill', l, 0) }, manualTurns: true, durationLabel: '整場（切換目標時轉移）' }, self);
        ctx.touch(self);
      }
      const foes = ctx.enemiesOf(self);
      if (foes.length) {
        const name = char.skills.skill?.name ?? '此乃令使，阿哈認證™';
        elationAttack(ctx, self, foes, sv(char, 'skill', l, 1), 'fua', name, SKILL_TOUGHNESS);
        // A1 愚弄眾神的玩笑: the follow-up also deals 20% of the holder's Elation DMG in the holder's element
        // (not counted as an attack) and restores 1 Skill Point.
        if (t >= 0 && ctx.alive(t)) {
          const holder = ctx.def(t);
          const hEl = holder.element as Element;
          for (const foe of ctx.enemiesOf(self)) {
            if (ctx.alive(foe)) elationHit(ctx, t, foe, A1_PARAMS[0], '愚弄眾神的玩笑·額外歡愉', hEl);
          }
          ctx.changeSp(Math.round(A1_PARAMS[2]), self);
        }
      }
      addWish(ctx, self, 1, '天賦·與祂共演，奇跡新篇');
    },
  };

  /** 啊哈！宇宙笑點大爆炸: advance 20%, 【歡愉萬相】 3 turns, 160–240% AoE + 5 random hits of 48–96%. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 0,
    energyCost: 8,
    sp: 0,
    use: (ctx, self) => {
      const l = ahaLv(ctx, self, char, 'ult');
      const st = stateOf(ctx, self);
      const ahaUnit = findAhaUnit(ctx);
      if (ahaUnit >= 0) ctx.advance(ahaUnit, sv(char, 'ult', l, 4));
      // 【歡愉萬相】: 3 turns (decremented at his own turn starts); elevates the Elation path (aha:faces).
      st.facesTurns = Math.round(sv(char, 'ult', l, 5));
      ctx.apply(self, { id: FACES, name: '歡愉萬相', kind: 'buff', manualTurns: true, durationLabel: `${st.facesTurns} 回合（星神★阿哈回合開始遞減）` }, self);
      const name = char.skills.ult?.name ?? '啊哈！宇宙笑點大爆炸';
      const foes = ctx.enemiesOf(self);
      if (foes.length) {
        elationAttack(ctx, self, foes, sv(char, 'ult', l, 1), 'ult', name, ULT_TOUGHNESS);
        const hits = Math.round(sv(char, 'ult', l, 2));
        for (let n = 0; n < hits; n++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          elationHit(ctx, self, t, sv(char, 'ult', l, 3), `${name}·彈射`);
        }
      }
      // A2 戲中人的異想國: the heal / shield 願力 trigger resets after the Ultimate.
      st.a2Used = false;
      // E6 因為神說：你就是歡愉: the first Ultimate advances 阿哈 (aha-instant) 100% and grants 100 笑點.
      if (eid(ctx, self) >= 6 && !st.e6UltUsed) {
        st.e6UltUsed = true;
        ctx.addPunchlines(E6_FIRST_ULT_PUNCHLINES, self);
        if (ahaUnit >= 0) ctx.advance(ahaUnit, 1);
      }
      ctx.touch(self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·ABRACADABRA！：進入戰鬥後使阿哈立即獲得 1 個固定計入 20 笑點的額外回合（該回合不消耗笑點）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): AhaState => ({ envoy: -1, cdReady: true, a2Used: false, e6UltUsed: false, debt: {}, facesTurns: 0, tech: false, started: false }),
    abilities: { basic, skill, ult, technique },
    // 願力 is not ordinary Energy: nothing regenerates through abilities, being hit or kills.
    meterLabel: '願力',
    specialGauge: { label: '願力', ultThreshold: 8, maxCap: 10, acceptsExternalEnergy: false, activateFillAmount: 8 },
    energyGain: () => 0,
    ultThreshold: () => 8,
    options: (ctx, self): ActionCommand[] => {
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) {
        const holder = pickEnvoy(ctx, self);
        if (holder >= 0) out.push({ ability: 'skill', targets: [holder] });
      }
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      const holder = pickEnvoy(ctx, self);
      // Auto policy: keep a living ally marked as 令使 with the Skill while Skill Points allow.
      if (ctx.st.sp >= 1 && holder >= 0) return { ability: 'skill', targets: [holder] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    elationSkill: (ctx, self, counted, info) => {
      const l = elationLv(ctx, self);
      const row = FULL_MOON[Math.max(0, Math.min(FULL_MOON.length - 1, l - 1))];
      const foes = ctx.enemiesOf(self);
      // P = the 笑點 counted for this Aha Instant (+ E4: 100% of the other allies' Certified Banger).
      const p = counted + (eid(ctx, self) >= 4 ? sumTeammateCertifiedBanger(ctx, self) : 0);
      if (foes.length) elationAttack(ctx, self, foes, row[0], 'elation', '滿月，是神在的時間', ELATION_TOUGHNESS, p);
      // True DMG equal to the ratio of the non-true damage dealt by the team during this Aha Instant, split evenly.
      const tally = info.ahaDamageTally ?? 0;
      const ratio = row[1] * (eid(ctx, self) >= 4 ? E4_TRUE_FACTOR : 1);
      const targets = ctx.enemiesOf(self);
      if (tally > 0 && ratio > 0 && targets.length) {
        const each = (tally * ratio) / targets.length;
        for (const t of targets) {
          if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'additional', trueDamage: true, baseOverride: each, name: '滿月，是神在的時間·真實傷害' });
        }
      }
      addWish(ctx, self, 1, '天賦·與祂共演，奇跡新篇');
      return { name: '滿月，是神在的時間', targets: foes };
    },
    stats: (ctx, self): Stats | undefined => {
      const tier = faceTier(ctx, self);
      return tier > 0 ? { CR: FACE_PATH[tier - 1][2] } : undefined;
    },
    statsFrom: (ctx, self, pool) => {
      // A3 盒中蘊藏的世界: SPD ≥ 125 / 150 → 歡愉度 +120% / +150%.
      const base = ctx.def(self).base.SPD ?? 0;
      const spd = base * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      if (spd >= A3_PARAMS[1] - 1e-9) return { ELATION: A3_PARAMS[3] };
      if (spd >= A3_PARAMS[0] - 1e-9) return { ELATION: A3_PARAMS[2] };
      return undefined;
    },
    modifyHit: (ctx, self, mods, target) => {
      // 歡愉萬相★無中生有: while 【歡愉萬相】 lasts his damage ignores 30% (E2+: 60%) DEF.
      if (!ctx.isEnemy(target)) return;
      const tier = faceTier(ctx, self);
      if (tier > 0) mods.defIgnore += FACE_PATH[tier - 1][1];
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            st.cdReady = true;
            // A3: battle start action advance 30%.
            ctx.advance(self, A3_PARAMS[4]);
            // E1: +5 願力 at battle start.
            if (eid(ctx, self) >= 1) addWish(ctx, self, E1_WISH, '星魂1·誰在太初噤聲時笑場');
            if (eid(ctx, self) >= 1) for (const a of ctx.teamTargetsOf(self)) applyE1Aura(ctx, self, a);
            syncDebts(ctx, self);
          }
          if (st.tech) {
            st.tech = false;
            triggerAhaInstant(ctx, { fixedPunchlines: TECH_PARAMS[0], consumePunchlines: false });
          }
          break;
        }
        case 'memospriteSummon':
          if (eid(ctx, self) >= 1) applyE1Aura(ctx, self, event.unit);
          break;
        case 'punchlineGain': {
          // 天賦: 我方笑點首次達到 40 點 → +1 願力 and all allies' CRIT DMG +20–40% (3 turns); re-armable
          // after his own turn ends.
          const tl = ahaLv(ctx, self, char, 'talent');
          const need = Math.round(sv(char, 'talent', tl, 1));
          if (!st.cdReady || event.total < need || !ctx.alive(self)) break;
          st.cdReady = false;
          addWish(ctx, self, Math.round(sv(char, 'talent', tl, 2)), '天賦·與祂共演，奇跡新篇');
          const cd = sv(char, 'talent', tl, 8);
          const turns = Math.round(sv(char, 'talent', tl, 9));
          for (const a of ctx.teamTargetsOf(self)) {
            if (ctx.alive(a)) ctx.apply(a, { id: TALENT_CD, name: '與祂共演，奇跡新篇', kind: 'buff', stats: { CD: cd }, turns }, self);
          }
          break;
        }
        case 'turnStart': {
          if (event.unit === self) {
            // 【歡愉萬相】: 3 turns, decremented at his own turn starts.
            if (ctx.status(self, FACES) && st.facesTurns > 0) {
              st.facesTurns -= 1;
              if (st.facesTurns <= 0) {
                ctx.removeStatus(self, FACES);
                ctx.touch(self);
              } else {
                const inst = ctx.status(self, FACES);
                if (inst) inst.durationLabel = `${st.facesTurns} 回合（星神★阿哈回合開始遞減）`;
              }
            }
          } else if (event.unit === st.envoy && st.envoy >= 0 && ctx.alive(self)) {
            // 【「歡愉」令使】: at the holder's turn start 願力 +1.
            const l = ahaLv(ctx, self, char, 'skill');
            addWish(ctx, self, Math.max(1, Math.round(sv(char, 'skill', l, 5))), '「歡愉」令使');
          }
          break;
        }
        case 'ahaInstantEnd':
          // 天賦: 阿哈回合結束後可再次觸發 40 笑點獎勵.
          st.cdReady = true;
          break;
        case 'heal':
        case 'shieldApplied': {
          // 阿哈正傳: an enemy healed above its debt-suppressed HP ceiling is clamped back down.
          if (event.type === 'heal' && ctx.isEnemy(event.target) && ctx.alive(self)) enforceDebtCap(ctx, self, event.target);
          // A2 戲中人的異想國: the first ally heal / shield received after each Ultimate grants 1 願力.
          if (event.type === 'heal' && event.amount <= 0) break;
          if (event.type === 'shieldApplied' && event.amount <= 0) break;
          if (event.target !== self || event.source === self || ctx.def(event.source).side !== 'ally') break;
          if (st.a2Used || !ctx.alive(self)) break;
          st.a2Used = true;
          addWish(ctx, self, A2_PARAMS[0], '行跡·戲中人的異想國');
          break;
        }
        case 'afterHit': {
          // 阿哈正傳: 阿哈 and his allies dealing damage raise the target's 【歡愉負債】.
          if (event.damage <= 0 || !ctx.alive(self)) break;
          if (ctx.def(event.source).side !== 'ally' || !ctx.isEnemy(event.target)) break;
          raiseDebt(ctx, self, event.target, event.damage * DEBT_PARAMS[0]);
          break;
        }
        case 'phaseChange':
          // 阿哈正傳: 敵方目標階段轉換時保留【歡愉負債】，壓制新階段生命上限.
          if (ctx.isEnemy(event.unit) && ctx.alive(self)) raiseDebt(ctx, self, event.unit, 0);
          break;
        case 'waveStart':
        case 'enemyEnter':
          syncDebts(ctx, self);
          break;
        case 'unitDown': {
          if (event.unit === self) {
            for (let i = 0; i < ctx.count(); i++) {
              ctx.removeStatus(i, E1_AURA);
              ctx.removeStatus(i, TALENT_CD);
            }
            if (st.envoy >= 0) ctx.removeStatus(st.envoy, ENVOY);
            ctx.removeStatus(self, FACES);
          } else if (event.unit === st.envoy) {
            st.envoy = -1;
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/** Expose the accumulated 歡愉負債 of enemy `target` (for tests and UI notes). */
export function ahaDebtOf(ctx: Ctx, self: number, target: number): number {
  return stateOf(ctx, self).debt[String(target)] ?? 0;
}

/** True when `self` currently holds 【歡愉萬相】 and the Elation path is ascended. */
export function isAhaFaceActive(ctx: Ctx, self: number): boolean {
  return isAhaAscended(ctx) && ctx.status(self, FACES) !== undefined;
}
