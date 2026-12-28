import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { cleanseOne, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';
import {
  addCertifiedBanger,
  certifiedBangerOf,
  charIdOf,
  consumeCertifiedBanger,
  getAhaAscension,
} from './elation.ts';

/**
 * 真珠 Pearl (1503, Elation, Ice) — DEF-scaling healer/support built around 【好活當賞】 as a damage
 * shield (抵禦值) and 【深度學習】 (enhanced Basics) with the 【美學底本】 target.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent) and, for the rows it
 * lacks, from the raw community tables in `.cache/raw/mar7th/index_min/cht/character_skills.json`: the
 * enhanced Basics 行筆，幻造星月 (150308) / 行筆，繪製末浪 (150310), the Elation Skill 渲染理性，解構歡愉
 * (150320), the ascension trace 歡愉萬相★躍然紙上 (150329) and the technique 凝潤珠光，復刻真跡 (150307);
 * the bonus-ability parameters come from the skill tree (1503101–1503103) and the wiki text from Bilibili
 * (`.cache/out/zhenzhu-bili.txt`).
 *
 * How it plays out:
 *   - Basic 行筆，臨摹斷水: 45–126% DEF Ice damage, 20 Energy, +1 SP. While 【深度學習】 has charges it
 *     becomes an enhanced Basic hitting all enemies and healing all allies (twice the lowest-HP% ally):
 *     行筆，幻造星月 when the 美學底本 is an Elation-path character (extra Elation hit scaled by the
 *     美學底本's stats, 10–20% at Lv1–10, plus 240% at E6), else 行筆，繪製末浪. Each enhanced Basic spends
 *     1 charge and ends 【深度學習】 at 0.
 *   - Skill 補綴生命的柔光: +15 好活當賞, heals all allies (twice the lowest-HP% ally) by DEF, cleanses 1
 *     debuff from every ally (A2 感知容差), 30 Energy, −1 SP.
 *   - Ultimate 鑑映靈魂的底色: +20 好活當賞, 【深度學習】 a non-self ally as the 【美學底本】 (3 charges);
 *     with 1 / 2 / 3+ Elation characters the 美學底本 advances 10% / 15% / 30%, with 4+ it also gets an
 *     extra turn whose start grants it 30 好活當賞 + 60 笑點 (E2 doubles both and advances the other
 *     Elation-path allies too). The extra turn's 好活當賞 / 笑點 are removed at its end, keeping 10% / 20%
 *     when the Elation path is ascended (150329).
 *   - Talent 吞納沙礫，重塑生機: 好活當賞 doubles as 抵禦值 (200 per point) that blocks 60% of each hit
 *     on an ally by consuming the points; allies at ≤ 50% HP take 15–37.5% less damage. Her 好活當賞 has
 *     infinite duration and a 50 (75 ascended) cap (handled in `elation.ts`).
 *   - 歡愉技 渲染理性，解構歡愉: every ally's next attack deals extra Elation DMG of that attack's element
 *     (5–10% / 7.5–15% / 10–20% / 20–40% at Lv1–10, scaling by the count of Elation characters; E4 ×2).
 *   - Traces: A1 洞察萬物 (DEF ≥ 2400 → 歡愉度 +32%, +3% per 100 DEF over, up to 3600 counted; OHB +20%
 *     of her 歡愉度); A2 感知容差 (RES +50% while she holds 好活當賞; each ally turn start gives her 5
 *     好活當賞 up to 50 per cycle, reset at her turn start; enhanced Basic / Skill cleanse 1 debuff from
 *     every ally); A3 藝術壁壘 (at battle start and after her Ultimate, when the 美學底本 is an
 *     Elation-path character, its next Ultimate restores 90 Energy to 真珠).
 *   - E1: with 2 / 3 / 4+ Elation characters all allies get +10% / 20% / 60% 歡愉度; an ally facing
 *     lethal damage instead heals to 50% max HP (2 times per battle). E2: allies' Elation DMG 增笑 +15%;
 *     the Ultimate's advance also applies to the other Elation-path allies; the extra turn's 好活當賞 and
 *     笑點 ×2. E6: during 【深度學習】 all allies get RES PEN +20%; the enhanced Basic's extra Elation DMG
 *     becomes 240%.
 *   - Technique 凝潤珠光，復刻真跡: at battle start she gains 20 好活當賞 and enters 【深度學習】 (2
 *     charges) on the 美學底本 (the default holder is the highest-ATK other ally — see approximations).
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1503'] = zhenzhuKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1503'] = { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } }`
 *      (the Elation Skill +1 at E3/E5 is handled here: `elationLv`).
 *   2. `team.ts` `teamAuraModules`: `pearlTeamAura()` (A2 RES, E1 歡愉度 + lethal prevention, E2 MERRYMAKE,
 *      E6 RES PEN, Talent 抵禦值 block + low-HP damage reduction).
 *
 * Approximations / known gaps:
 *   - "我方全體目標" uses `ctx.teamTargetsOf` (characters + memosprites); the team aura only attaches to
 *     allied characters, so memosprites do not get the 抵禦值 block, the RES buffs or E1's lethal prevention.
 *   - 抵禦值 consumption: a blocked 60% hit consumes 1.5 × the damage that came through (undoes the 60%
 *     reduction so the equivalent raw damage is charged); the pool is 好活當賞 × 200 抵禦值 and whole
 *     points of 好活當賞 are consumed as the 抵禦值 is used up.
 *   - 抵禦值 is applied automatically whenever it is available (the text says 真珠 "可" block).
 *   - The 深度學習 target defaults to the highest-ATK other ally when no target is passed (the in-game
 *     technique lets the player switch the 美學底本 to the current acting character).
 *   - The enhanced Basics' Toughness is assumed to be a normal Basic's 10.
 *   - The extra-turn bonus removes 好活當賞 / 笑點 at the end of the extra turn from the 美學底本 / the
 *     team's 笑點 by the amounts granted (retaining 10% / 20% when ascended); 笑點 gained by others during
 *     the extra turn are not distinguished.
 *   - 歡愉技's "next attack" extra damage uses the attacker's element and stats with 真珠's 歡愉度 as a
 *     floor (`minElation`); it triggers once per attack ability of the marked ally (memos included).
 */

const PEARL_KIT_ID = 'char:1503';
const PEARL_BASE = 'pearl:base';
const NEXT_HIT = 'pearl:nextHit';

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

/** 150308 行筆，幻造星月 (enhanced Basic vs. an Elation 美學底本), levels 1–10: [DEF scaling, heal DEF%, 1, flat heal, Elation scaling]. */
const ENHANCED_ELATION: number[][] = [
  [0.5, 0.04, 1, 80, 0.1], [0.6, 0.048, 1, 96, 0.11], [0.7, 0.056, 1, 112, 0.12], [0.8, 0.064, 1, 128, 0.13],
  [0.9, 0.072, 1, 144, 0.14], [1, 0.08, 1, 160, 0.15], [1.1, 0.088, 1, 176, 0.1625], [1.2, 0.096, 1, 192, 0.175],
  [1.3, 0.104, 1, 208, 0.1875], [1.4, 0.112, 1, 224, 0.2],
];
/** 150310 行筆，繪製末浪 (enhanced Basic vs. a non-Elation 美學底本), levels 1–10: [DEF scaling, heal DEF%, 1, flat heal]. */
const ENHANCED_FALLBACK: number[][] = [
  [0.5, 0.04, 1, 80], [0.6, 0.048, 1, 96], [0.7, 0.056, 1, 112], [0.8, 0.064, 1, 128],
  [0.9, 0.072, 1, 144], [1, 0.08, 1, 160], [1.1, 0.088, 1, 176], [1.2, 0.096, 1, 192],
  [1.3, 0.104, 1, 208], [1.4, 0.112, 1, 224],
];
/** 150320 渲染理性，解構歡愉 (Elation Skill), levels 1–15: [1, 2, 3, 4+ Elation-path characters → Elation scaling]. */
const ELATION_SKILL: number[][] = [
  [0.05, 0.075, 0.1, 0.2], [0.055, 0.0825, 0.11, 0.22], [0.06, 0.09, 0.12, 0.24], [0.065, 0.0975, 0.13, 0.26],
  [0.07, 0.105, 0.14, 0.28], [0.075, 0.1125, 0.15, 0.3], [0.0813, 0.1219, 0.1625, 0.325],
  [0.0875, 0.1313, 0.175, 0.35], [0.0938, 0.1406, 0.1875, 0.375], [0.1, 0.15, 0.2, 0.4],
  [0.105, 0.1575, 0.21, 0.42], [0.11, 0.165, 0.22, 0.44], [0.115, 0.1725, 0.23, 0.46],
  [0.12, 0.18, 0.24, 0.48], [0.125, 0.1875, 0.25, 0.5],
];
/** 150329 歡愉萬相★躍然紙上 (ascension tier 1 / 2): [好活當賞 cap, extra-turn 好活當賞 retain, extra-turn 笑點 retain]. */
const ASCEND_RETAIN: number[] = [0, 0.1, 0.2];
/** 1503101 洞察萬物 (A1): [DEF threshold, 歡愉度 share, per DEF step, per-step share, max extra DEF counted, OHB share]. */
const A1_PARAMS: number[] = [2400, 0.32, 100, 0.03, 3600, 0.2];
/** 1503102 感知容差 (A2): [好活當賞 per ally turn start, max per cycle, RES share, debuffs cleansed]. */
const A2_PARAMS: number[] = [5, 50, 0.5, 1];
/** 1503103 藝術壁壘 (A3): fixed Energy restored to 真珠 when the 美學底本 casts its next Ultimate. */
const A3_ENERGY = 90;
/** Technique 150307 凝潤珠光，復刻真跡: [深度學習 charges at battle start, 好活當賞 granted]. */
const TECH_PARAMS: number[] = [2, 20];
/** E1: Elation-path count → all allies' 歡愉度; lethal prevention heals 50% max HP, 2 times per battle. */
const E1_ELATION: number[] = [0.1, 0.2, 0.6];
const E1_LETHAL_HEAL = 0.5;
const E1_LETHAL_USES = 2;
/** E2: allies' Elation DMG 增笑 +15%; extra-turn 好活當賞 / 笑點 ×2. */
const E2_MERRYMAKE = 0.15;
const E2_EXTRA_FACTOR = 2;
/** E4: 歡愉技 ratio ×2. */
const E4_FACTOR = 2;
/** E6: during 深度學習 allies' RES PEN +20%; enhanced Basic extra Elation DMG 240%. */
const E6_RES_PEN = 0.2;
const E6_ELATION_EXTRA = 2.4;
const ELATION_ENERGY = 5;
const ELATION_BASE_LEVEL = 10;
const TECHNIQUE_NAME = '凝潤珠光，復刻真跡';
const TOPPLES_BASIC = 10;

// ---------------------------------------------------------------------------------------------
// State and helpers
// ---------------------------------------------------------------------------------------------

interface PearlState {
  /** 【深度學習】 charges left (0 = not in 深度學習). */
  charges: number;
  /** 【美學底本】 target (−1 = none); kept after 深度學習 ends until the target dies. */
  base: number;
  /** A2: 好活當賞 granted by 感知容差 since 真珠's last turn start. */
  a2Gained: number;
  /** 抵禦值 spent from the current 好活當賞 pool (0 ≤ x < the per-point 抵禦值). */
  defendUsed: number;
  /** Incoming hits being blocked by 抵禦值 (count per target index). */
  blockPending: Record<string, number>;
  /** A3: the 美學底本's next Ultimate restores 90 Energy to 真珠. */
  a3Pending: boolean;
  /** Ultimate extra turn: 好活當賞 / 笑點 granted at its start, removed at its end. */
  ultExtra: { target: number; banger: number; punch: number; active: boolean } | null;
  /** 歡愉技: Elation scaling of the marked allies' next attack. */
  nextHitRatio: number;
  /** E1: lethal preventions used this battle. */
  e1Used: number;
  /** Technique pending at battle start. */
  tech: boolean;
  started: boolean;
}

function stateOf(ctx: Ctx, self: number): PearlState {
  return modState<PearlState>(ctx, self, PEARL_KIT_ID);
}

function pearlIndex(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).kit.id === PEARL_KIT_ID && ctx.alive(i)) return i;
  }
  return -1;
}

/** Whether `unit` is an Elation-path character (memos / summons are not). */
function isElationChar(ctx: Ctx, unit: number): boolean {
  const d = ctx.def(unit);
  if (d.side !== 'ally' || d.summon || d.memosprite) return false;
  return getCharacter(charIdOf(ctx, unit))?.path === 'Elation' || d.kit.elationSkill !== undefined;
}

/** Elation-path characters in the team (alive or not, excluding memos / summons). */
function elationPathCount(ctx: Ctx): number {
  let n = 0;
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side !== 'ally' || d.summon || d.memosprite) continue;
    if (getCharacter(charIdOf(ctx, i))?.path === 'Elation' || d.kit.elationSkill !== undefined) n += 1;
  }
  return n;
}

/** 真珠's skill level with her eidolon bumps (E3: ult +2, basic +1; E5: skill +2, talent +2). */
function plLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'talent') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
function elationLv(ctx: Ctx, self: number): number {
  const e = eid(ctx, self);
  return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
}

/** 抵禦值 remaining: 好活當賞 × 200 (Talent #5) minus what was already spent. */
function defendPool(ctx: Ctx, self: number, char: CharacterData): number {
  const st = stateOf(ctx, self);
  const per = sv(char, 'talent', plLv(ctx, self, char, 'talent'), 4);
  return certifiedBangerOf(ctx, self) * per - st.defendUsed;
}

/** Heal every ally target by DEF ratio + flat, then the lowest-HP% ally once more. */
function healAll(ctx: Ctx, self: number, ratio: number, flat: number): void {
  for (const t of ctx.teamTargetsOf(self)) if (ctx.alive(t)) ctx.heal(self, t, { DEF: ratio }, flat);
  let low = -1;
  let lowPct = Infinity;
  for (const t of ctx.teamTargetsOf(self)) {
    if (!ctx.alive(t)) continue;
    const u = ctx.unit(t);
    const pct = u.hp / Math.max(1, u.maxHp);
    if (pct < lowPct - 1e-12) {
      lowPct = pct;
      low = t;
    }
  }
  if (low >= 0) ctx.heal(self, low, { DEF: ratio }, flat);
}

/** A2 感知容差: cleanse 1 debuff from every ally target. */
function cleanseAll(ctx: Ctx, self: number): void {
  for (const t of ctx.teamTargetsOf(self)) if (ctx.alive(t)) cleanseOne(ctx, t);
}

/** Default 美學底本 candidate: the highest-ATK other living character. */
function defaultBase(ctx: Ctx, self: number): number {
  let best = -1;
  let bestAtk = -1;
  for (const a of ctx.alliesOf(self)) {
    if (a === self || !ctx.alive(a)) continue;
    const atk = ctx.stats(a).ATK ?? 0;
    if (atk > bestAtk) {
      bestAtk = atk;
      best = a;
    }
  }
  if (best < 0) for (const a of ctx.alliesOf(self)) if (a !== self && ctx.alive(a)) return a;
  return best;
}

function clearBaseStatus(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) if (ctx.status(i, PEARL_BASE)) ctx.removeStatus(i, PEARL_BASE);
}

/** 終結技 / 秘技: make `target` the 【美學底本】 and enter 【深度學習】 with `charges` charges. */
function deepLearn(ctx: Ctx, self: number, target: number, charges: number): void {
  const st = stateOf(ctx, self);
  clearBaseStatus(ctx);
  st.base = target;
  st.charges = Math.max(0, Math.round(charges));
  if (target >= 0 && ctx.alive(target)) {
    ctx.apply(target, { id: PEARL_BASE, name: '美學底本', kind: 'buff', manualTurns: true, durationLabel: '深度學習期間' }, self);
  }
  // A3 藝術壁壘: entering battle / casting the Ultimate sets the pending 90 Energy restore when the 美學底本 is Elation.
  st.a3Pending = target >= 0 && isElationChar(ctx, target);
  ctx.touch(self);
}

/** 深度學習 charges are used up: the enhanced Basic reverts to the normal one (the 美學底本 status stays). */
function endDeepLearn(ctx: Ctx, self: number): void {
  const st = stateOf(ctx, self);
  st.charges = 0;
  ctx.note('【深度學習】充能耗盡，結束');
  ctx.touch(self);
}

// ---------------------------------------------------------------------------------------------
// Team aura: Talent 抵禦值 / low-HP DR, A2 RES, E1, E2, E6
// ---------------------------------------------------------------------------------------------

/** 真珠's team aura, attached to all allied characters by `team.ts` when she is in the party. */
export function pearlTeamAura(): Module {
  return {
    id: 'aura:1503',
    name: '真珠·吞納沙礫，重塑生機',
    stats: (ctx) => {
      const p = pearlIndex(ctx);
      const ch = getCharacter('1503');
      if (p < 0 || !ch) return undefined;
      const st = stateOf(ctx, p);
      const out: Stats = {};
      // A2 感知容差: holding 好活當賞 → all allies' RES +50%.
      if (certifiedBangerOf(ctx, p) > 0) out.RES = A2_PARAMS[2];
      // E1: with 2 / 3 / 4+ Elation-path characters all allies' 歡愉度 +10% / 20% / 60%.
      if (eid(ctx, p) >= 1) {
        const n = elationPathCount(ctx);
        const bonus = n >= 4 ? E1_ELATION[2] : n === 3 ? E1_ELATION[1] : n === 2 ? E1_ELATION[0] : 0;
        if (bonus > 0) out.ELATION = bonus;
      }
      // E2: all allies' Elation DMG 增笑 +15%.
      if (eid(ctx, p) >= 2) out.MERRYMAKE = E2_MERRYMAKE;
      // E6: during 深度學習 all allies' RES PEN +20%.
      if (eid(ctx, p) >= 6 && st.charges > 0) out.RES_PEN = E6_RES_PEN;
      return Object.keys(out).length ? out : undefined;
    },
    modifyIncoming: (ctx, self, mods, source) => {
      const p = pearlIndex(ctx);
      const ch = getCharacter('1503');
      if (p < 0 || !ch || ctx.def(source).side !== 'enemy') return;
      const st = stateOf(ctx, p);
      const l = plLv(ctx, p, ch, 'talent');
      const u = ctx.unit(self);
      let moduleDr = 0;
      // Talent: allies at ≤ 50% HP take 15–37.5% less damage.
      if (u.maxHp > 0 && u.hp / u.maxHp <= sv(ch, 'talent', l, 0) + 1e-9) {
        moduleDr = sv(ch, 'talent', l, 3);
      }
      // Talent: 抵禦值 blocks 60% of the hit while the pool lasts (stacks multiplicatively with low-HP DR).
      if (defendPool(ctx, p, ch) > 1e-9) {
        const blockDr = sv(ch, 'talent', l, 1);
        moduleDr = 1 - (1 - moduleDr) * (1 - blockDr);
        st.blockPending[String(self)] = (st.blockPending[String(self)] ?? 0) + 1;
      }
      if (moduleDr > 0) mods.dmgReduction = (mods.dmgReduction ?? 0) + moduleDr;
    },
    preventDeath: (ctx, _self, target) => {
      const p = pearlIndex(ctx);
      if (p < 0 || ctx.def(target).side !== 'ally') return false;
      const st = stateOf(ctx, p);
      if (eid(ctx, p) < 1 || st.e1Used >= E1_LETHAL_USES) return false;
      st.e1Used += 1;
      const u = ctx.unit(target);
      u.hp = Math.min(u.maxHp, Math.max(1, u.maxHp * E1_LETHAL_HEAL));
      ctx.touch(target);
      ctx.note(`真珠 星魂1「珍珠，藏在海的留白處」：${ctx.def(target).name} 受到致命傷害，回復 50% 生命上限（${st.e1Used}/${E1_LETHAL_USES}）`);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 真珠
// ---------------------------------------------------------------------------------------------

export function zhenzhuKit(char: CharacterData): Kit {
  const id = PEARL_KIT_ID;
  const el: Element = 'Ice';

  /** Enhanced Basic while 【深度學習】 has charges: 行筆，幻造星月 vs. an Elation 美學底本, else 行筆，繪製末浪. */
  const castEnhancedBasic = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const l = plLv(ctx, self, char, 'basic');
    const isEl = isElationChar(ctx, st.base);
    const row = isEl ? ENHANCED_ELATION[Math.max(1, Math.min(10, l)) - 1] : ENHANCED_FALLBACK[Math.max(1, Math.min(10, l)) - 1];
    const name = isEl ? '行筆，幻造星月' : '行筆，繪製末浪';
    const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
    if (foes.length) {
      ctx.attack(self, foes, { element: el, kind: 'basic', scaling: { DEF: row[0] }, toughness: TOPPLES_BASIC, name }, 'basic', name);
    }
    healAll(ctx, self, row[1], row[3]);
    const selfBanger = certifiedBangerOf(ctx, self);
    // 150308 行筆，幻造星月：真珠持有好活當賞時，額外造成 10–20%（Lv6 15%）冰屬性歡愉傷害.
    if (isEl && selfBanger > 0) {
      for (const t of ctx.enemiesOf(self)) {
        if (ctx.alive(t)) {
          ctx.hit(self, t, {
            element: el,
            kind: 'elation',
            elationScaling: row[4],
            punchlines: selfBanger,
            name: '行筆，幻造星月·好活當賞',
          });
        }
      }
    }
    // 150303 鑑映靈魂的底色：美學底本為歡愉命途時，攻擊後額外造成 30–75%（Lv10 60%）冰屬性歡愉傷害（使用美學底本屬性值計算）.
    if (isEl && st.base >= 0 && ctx.alive(st.base)) {
      const ultMult = sv(char, 'ult', plLv(ctx, self, char, 'ult'), 1);
      const baseBanger = Math.max(certifiedBangerOf(ctx, st.base), selfBanger);
      for (const t of ctx.enemiesOf(self)) {
        if (ctx.alive(t)) {
          ctx.hit(st.base, t, {
            element: el,
            kind: 'elation',
            elationScaling: ultMult,
            punchlines: baseBanger,
            name: '行筆，幻造星月·歡愉',
          });
        }
      }
    }
    // E6 用一副軀殼，演算生命：強化普攻額外造成 240% 冰屬性歡愉傷害（使用美學底本屬性值計算）.
    if (eid(ctx, self) >= 6 && st.base >= 0 && ctx.alive(st.base)) {
      const baseBanger = Math.max(certifiedBangerOf(ctx, st.base), selfBanger);
      const e6Name = isEl ? '行筆，幻造星月·星魂6' : '行筆，繪製末浪·歡愉';
      for (const t of ctx.enemiesOf(self)) {
        if (ctx.alive(t)) {
          ctx.hit(st.base, t, {
            element: el,
            kind: 'elation',
            elationScaling: E6_ELATION_EXTRA,
            punchlines: baseBanger,
            name: e6Name,
          });
        }
      }
    }
    // A2 感知容差: casting an enhanced Basic cleanses 1 debuff from every ally target.
    cleanseAll(ctx, self);
    // 消耗 1 點充能，行動後若無充能則結束【深度學習】.
    st.charges -= 1;
    ctx.touch(self);
    if (st.charges <= 0) endDeepLearn(ctx, self);
  };

  /** 行筆，臨摹斷水: 45–126% DEF Ice DMG, 20 Energy, +1 SP. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = plLv(ctx, self, char, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { DEF: sv(char, 'basic', l, 0) }, toughness: TOPPLES_BASIC, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** Enhanced Basic (深度學習): 行筆，幻造星月 / 行筆，繪製末浪 — AoE DEF damage + heal. */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: '行筆，幻造星月',
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self) => castEnhancedBasic(ctx, self),
  };

  /** 補綴生命的柔光: +15 好活當賞, heals all allies (lowest-HP% twice) by DEF, cleanses 1 debuff. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: -1,
    use: (ctx, self) => {
      const l = plLv(ctx, self, char, 'skill');
      addCertifiedBanger(ctx, self, Math.round(sv(char, 'skill', l, 0)), self);
      healAll(ctx, self, sv(char, 'skill', l, 1), sv(char, 'skill', l, 2));
      cleanseAll(ctx, self);
      ctx.note(`戰技·${char.skills.skill?.name}：獲得 ${Math.round(sv(char, 'skill', l, 0))} 點好活當賞，為我方全體回復生命`);
    },
  };

  /** 鑑映靈魂的底色: +20 好活當賞, 深度學習 the 美學底本, advance (1/2/3+ Elation → 10%/15%/30%), extra turn at 4+. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const l = plLv(ctx, self, char, 'ult');
      addCertifiedBanger(ctx, self, Math.round(sv(char, 'ult', l, 2)), self);
      const chosen = targets.find((x) => x !== self && ctx.def(x).side === 'ally' && !ctx.def(x).summon && ctx.alive(x));
      const t = chosen ?? defaultBase(ctx, self);
      if (t < 0) return;
      deepLearn(ctx, self, t, Math.round(sv(char, 'ult', l, 0)));
      // 隊伍中「歡愉」命途角色數量等於 1/2/3 以上 → 行動提前 10%/15%/30%（4 以上亦為 30% 並觸發額外回合）.
      const n = elationPathCount(ctx);
      const adv = n >= 3 ? sv(char, 'ult', l, 5) : n === 2 ? sv(char, 'ult', l, 4) : n === 1 ? sv(char, 'ult', l, 3) : 0;
      if (adv > 0) {
        ctx.advance(t, adv);
        // E2: the advance also applies to the other Elation-path allies besides 真珠 and the 美學底本.
        if (eid(ctx, self) >= 2) {
          for (const a of ctx.alliesOf(self)) {
            if (a !== self && a !== t && ctx.alive(a) && isElationChar(ctx, a)) ctx.advance(a, adv);
          }
        }
      }
      // 4 名以上「歡愉」命途角色 → 美學底本獲得 1 個額外回合；該回合開始時 +30 好活當賞、+60 笑點，結束時移除.
      if (n >= 4) {
        const mult = eid(ctx, self) >= 2 ? E2_EXTRA_FACTOR : 1;
        st.ultExtra = {
          target: t,
          banger: Math.round(sv(char, 'ult', l, 7)) * mult,
          punch: Math.round(sv(char, 'ult', l, 6)) * mult,
          active: false,
        };
        ctx.extraTurn(t);
      }
      ctx.note(`終結技·${char.skills.ult?.name}：【深度學習】${ctx.def(t).name}（美學底本，${Math.round(sv(char, 'ult', l, 0))} 點充能）`);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note(`秘技·${TECHNIQUE_NAME}：進入戰鬥時獲得 ${TECH_PARAMS[1]} 點好活當賞，並【深度學習】美學底本（${TECH_PARAMS[0]} 點充能）`);
    },
  };

  const enhancedReady = (ctx: Ctx, self: number): boolean => {
    const st = stateOf(ctx, self);
    return st.charges > 0 && st.base >= 0 && ctx.alive(st.base);
  };

  return {
    id,
    name: char.name,
    createState: (): PearlState => ({
      charges: 0,
      base: -1,
      a2Gained: 0,
      defendUsed: 0,
      blockPending: {},
      a3Pending: false,
      ultExtra: null,
      nextHitRatio: 0,
      e1Used: 0,
      tech: false,
      started: false,
    }),
    abilities: { basic, basicEnh, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const foes = ctx.enemiesOf(self);
      const out: ActionCommand[] = [];
      const enh = enhancedReady(ctx, self);
      if (enh) out.push({ ability: 'basicEnh', targets: [] });
      else for (const t of foes) out.push({ ability: 'basic', targets: [t] });
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => {
      const others = ctx.alliesOf(self).filter((a) => a !== self && ctx.alive(a));
      if (others.length) return others.map((a) => ({ ability: 'ult', targets: [a] }));
      return [{ ability: 'ult', targets: [] }];
    },
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        let lowPct = 1;
        for (const a of ctx.teamTargetsOf(self)) {
          if (!ctx.alive(a)) continue;
          const u = ctx.unit(a);
          lowPct = Math.min(lowPct, u.hp / Math.max(1, u.maxHp));
        }
        // Keep the 抵禦值 pool up / heal when someone is hurt; otherwise save SP while enhanced Basics are available.
        if (lowPct < 0.7 || certifiedBangerOf(ctx, self) < 5 || !enhancedReady(ctx, self)) return { ability: 'skill', targets: [] };
      }
      if (enhancedReady(ctx, self)) return { ability: 'basicEnh', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A1 洞察萬物: DEF ≥ 2400 → 歡愉度 +32%, +3% per 100 DEF over (up to 3600 counted); OHB = 歡愉度 × 20%.
    statsFrom: (ctx, self, pool) => {
      const baseDef = ctx.def(self).base.DEF ?? 0;
      const def = baseDef * (1 + (pool.DEF_P ?? 0)) + (pool.DEF_F ?? 0) + (pool.DEF_C ?? 0);
      let add = 0;
      if (def >= A1_PARAMS[0] - 1e-9) {
        add += A1_PARAMS[1] + (Math.min(A1_PARAMS[4], def - A1_PARAMS[0]) / A1_PARAMS[2]) * A1_PARAMS[3];
      }
      const totalEl = (pool.ELATION ?? 0) + add;
      const out: Stats = {};
      if (add > 0) out.ELATION = add;
      if (totalEl > 0) out.OHB = totalEl * A1_PARAMS[5];
      return Object.keys(out).length ? out : undefined;
    },
    elationSkill: (ctx, self) => {
      const st = stateOf(ctx, self);
      const name = '渲染理性，解構歡愉';
      const n = elationPathCount(ctx);
      if (n <= 0) return { name, targets: [], allyTargeted: true };
      const l = elationLv(ctx, self);
      const row = ELATION_SKILL[Math.max(1, Math.min(ELATION_SKILL.length, l)) - 1];
      const k = Math.min(4, n) - 1;
      const mult = eid(ctx, self) >= 4 ? E4_FACTOR : 1;
      st.nextHitRatio = row[k] * mult;
      for (const a of ctx.teamTargetsOf(self)) {
        if (!ctx.alive(a)) continue;
        ctx.apply(a, { id: NEXT_HIT, name, kind: 'buff', manualTurns: true, durationLabel: '下一次攻擊後' }, self);
      }
      ctx.gainEnergy(self, ELATION_ENERGY, `歡愉技·${name}`);
      ctx.note(`歡愉技·${name}：我方全體下一次攻擊額外造成 ${(st.nextHitRatio * 100).toFixed(1)}% 對應屬性歡愉傷害`);
      return { name, targets: [], allyTargeted: true };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            if (st.tech) {
              st.tech = false;
              addCertifiedBanger(ctx, self, TECH_PARAMS[1], self);
              const t = defaultBase(ctx, self);
              if (t >= 0) deepLearn(ctx, self, t, TECH_PARAMS[0]);
              else st.a3Pending = st.base >= 0 && isElationChar(ctx, st.base);
            }
          }
          break;
        }
        case 'turnStart': {
          // 額外回合開始時：美學底本獲得 好活當賞 + 笑點（終結技提供）.
          if (st.ultExtra && event.unit === st.ultExtra.target && event.extra && !st.ultExtra.active) {
            st.ultExtra.active = true;
            if (ctx.alive(self)) ctx.addPunchlines(st.ultExtra.punch, self);
            addCertifiedBanger(ctx, event.unit, st.ultExtra.banger, self);
          }
          // A2 感知容差: each ally target's turn start → 真珠 gains 5 好活當賞 (max 50 per cycle, reset at her turn start).
          const d = ctx.def(event.unit);
          if (d.side === 'ally' && !d.summon && !d.memosprite && ctx.alive(self) && ctx.alive(event.unit)) {
            if (event.unit === self) st.a2Gained = 0;
            const gain = Math.min(A2_PARAMS[0], Math.max(0, A2_PARAMS[1] - st.a2Gained));
            if (gain > 0) {
              addCertifiedBanger(ctx, self, gain, self);
              st.a2Gained += gain;
            }
          }
          break;
        }
        case 'turnEnd': {
          // 額外回合結束時移除 好活當賞 / 笑點（歡愉萬相升格時保留 10%/20%）.
          if (st.ultExtra && st.ultExtra.active && event.unit === st.ultExtra.target && event.extra) {
            const keep = ASCEND_RETAIN[getAhaAscension(ctx)];
            const banger = st.ultExtra.banger;
            const punch = st.ultExtra.punch;
            st.ultExtra = null;
            if (keep < 1) {
              if (banger > 0) consumeCertifiedBanger(ctx, event.unit, Math.ceil(banger * (1 - keep)));
              if (punch > 0) ctx.st.punchlines = Math.max(0, ctx.st.punchlines - Math.ceil(punch * (1 - keep)));
            }
          }
          break;
        }
        case 'ult': {
          // A3 藝術壁壘: the 美學底本's next Ultimate restores 90 Energy to 真珠 (non-stacking).
          if (st.a3Pending && event.unit === st.base && ctx.alive(self)) {
            st.a3Pending = false;
            ctx.restoreEnergy(self, A3_ENERGY, '藝術壁壘');
            ctx.note(`藝術壁壘：${ctx.def(event.unit).name} 施放終結技，真珠固定恢復 ${A3_ENERGY} 點能量`);
          }
          break;
        }
        case 'afterAttack': {
          // 歡愉技: the marked ally's next attack deals extra Elation DMG of its element to the attacked targets.
          const u = event.unit;
          if (ctx.def(u).side !== 'ally' || st.nextHitRatio <= 0) break;
          if (!ctx.status(u, NEXT_HIT)) break;
          ctx.removeStatus(u, NEXT_HIT);
          const element = (ctx.def(u).element ?? el) as Element;
          const ratio = st.nextHitRatio;
          for (const t of event.targets) {
            if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
            ctx.hit(u, t, {
              element,
              kind: 'elation',
              elationScaling: ratio,
              punchlines: Math.max(certifiedBangerOf(ctx, u), certifiedBangerOf(ctx, self)),
              minElation: ctx.stats(self).ELATION ?? 0,
              name: '渲染理性，解構歡愉',
            });
          }
          break;
        }
        case 'afterHit': {
          // 抵禦值: a blocked hit consumes 抵禦值 equal to 1.5 × the post-reduction hit damage (60% blocked, before shields).
          const key = String(event.target);
          if ((st.blockPending[key] ?? 0) <= 0) break;
          st.blockPending[key] -= 1;
          if (st.blockPending[key] <= 0) delete st.blockPending[key];
          if (ctx.def(event.source).side !== 'enemy') break;
          if (event.damage <= 0) break;
          st.defendUsed += event.damage * 1.5;
          const per = sv(char, 'talent', plLv(ctx, self, char, 'talent'), 4);
          const points = Math.floor(st.defendUsed / per);
          if (points > 0) {
            const consumed = consumeCertifiedBanger(ctx, self, points);
            st.defendUsed = Math.max(0, st.defendUsed - consumed * per);
            if (consumed < points) st.defendUsed = 0; // pool exhausted
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            st.charges = 0;
            st.base = -1;
            st.a3Pending = false;
            st.ultExtra = null;
            st.nextHitRatio = 0;
            st.blockPending = {};
            clearBaseStatus(ctx);
            for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, NEXT_HIT);
          } else if (event.unit === st.base) {
            st.base = -1;
            st.charges = 0;
            st.a3Pending = false;
            if (st.ultExtra && st.ultExtra.target === event.unit) st.ultExtra = null;
          }
          break;
        }
        default:
          break;
      }
    },
  };
}
