import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import {
  addCertifiedBanger,
  certifiedBangerOf,
  charIdOf,
  findAhaUnit,
  getAhaAscension,
  invokeElationSkill,
} from './elation.ts';

/**
 * 砂金•戲浪 Aventurine • Waveflair (1513, Elation, Quantum) — an Elation DPS who links the whole team's
 * attacks into 【熱意】, immediately casts 【舉杯！敬熾烈一夏】 at 熱意 thresholds and enhances his next
 * Aha-Instant Elation Skill to 【All in！敬熾烈一夏】.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and, for the rows the generated data lacks, from the raw community tables in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`: the Elation Skills 舉杯！敬熾烈一夏 (151320) and
 * All in！敬熾烈一夏 (151321), the ascension trace 歡愉萬相★三賭牌局 (151329) and the technique 於靜水掀起風浪
 * (151307); the bonus parameters come from the skill tree (1513101–1513103) and the wiki text from
 * Bilibili (`.cache/out/shajin-bili.txt`).
 *
 * How it plays out:
 *   - 【熱意】 (max 30; E2: 50): Skill +4, Ultimate +8, technique +2, every teammate attack +1 (Talent),
 *     every teammate basic/skill/ult/FUA +2 (A3, up to 6 times, reset by his Skill). When 熱意 reaches 10
 *     (E1: also 20 / 30; E2: also 40 / 50) he immediately casts 【舉杯！敬熾烈一夏】 counting a fixed 20 笑點,
 *     and afterwards his next Elation Skill during Aha Instant becomes 【All in！敬熾烈一夏】.
 *   - 【舉杯！敬熾烈一夏】: AoE 30–75% (Lv10 60%) + 10 random hits of 9–22.5% (Lv10 18%) Quantum Elation DMG,
 *     Toughness 10, 5 Energy. 【All in！敬熾烈一夏】 consumes all 熱意 and adds one random hit of
 *     10.5–26.25% (Lv10 21%) per 熱意 point. A2 縱享驚濤: when he is the only Elation-path character, his
 *     Elation Skill damage counts as a follow-up attack (`tags: ['fua']`).
 *   - Skill 絕殺，熱砂沸騰: AoE 120–240% ATK Quantum (Toughness 10), +4 笑點, +4 熱意, 30 Energy, −1 SP;
 *     holding 好活當賞 → additional AoE 20–50% (Lv10 40%) Quantum Elation DMG (Talent #2). E4: applies
 *     【無需同陽光交易】 to all allies (their damage ignores 18% DEF for 3 turns); casting the Skill resets
 *     A3's trigger count.
 *   - Ultimate 勝局，凌越颶浪之上 (130 Energy): AoE 240–480% ATK Quantum (Toughness 20), +6 笑點, +8 熱意,
 *     SPD +12–39% (Lv10 30%) for 4 turns; holding 好活當賞 → additional AoE 36–90% (Lv10 72%) Quantum
 *     Elation DMG (Talent #3).
 *   - Basic 激流，正中紅心: 50–140% ATK Quantum, 20 Energy, +1 SP.
 *   - Talent 拋注，聽深淵回響: 好活當賞 lasts +1 turn (`elation.ts`).
 *   - A1 極樂派對: SPD ≥ 140 → 歡愉度 +30%, +1% per SPD over (max 200 counted).
 *   - A2 縱享驚濤: with another Elation-path character in the party, all allies' 歡愉度 +20% and 砂金
 *     +80% more while he is on the field; after every teammate attack he gains 2 好活當賞 and 1 笑點 and
 *     raises 阿哈's SPD by 25 until the next Aha Instant (the `aha-instant` unit's `bonusSpd`).
 *   - A3 舊夢淘金: CRIT DMG +48%; after a teammate's basic / skill / follow-up / ultimate, all allies get
 *     CRIT DMG +48% for 3 turns and 砂金 gains +2 熱意 (6 times, reset by his Skill).
 *   - E1: RES PEN +24%; thresholds also at 20 / 30 熱意. E2: 熱意 cap 50, thresholds 40 / 50, +4 熱意 after
 *     every Elation Skill. E6: own Elation DMG 增笑 +25%; after 2 Elation Skills all of his Elation Skills
 *     are 【All in！敬熾烈一夏】, and 【All in！】 cast outside Aha Instant does not consume 熱意.
 *   - 歡愉萬相★三賭牌局 (ascended): when 阿哈 is the only other Elation-path teammate, the single-Elation
 *     effects of A2 also apply and are enhanced — all allies' SPD +15% / 25%, and after a teammate attack
 *     砂金 gains an extra +1 / +2 熱意 and +1 / +2 爽點 (笑點).
 *   - Technique 於靜水掀起風浪: AoE 100% ATK Quantum (Toughness 20), +2 熱意, +20 好活當賞.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1513'] = shajinKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1513'] = { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } }`.
 *   2. `team.ts`: `teamAuraModules` pushes `shajinTeamAura()` when 1513 is in the team (A2 team 歡愉度,
 *      ascension team SPD, E4 allies' DEF ignore) and `TECHNIQUE_TYPE_OVERRIDE['1513'] = 'attack'`
 *      (the generated data classifies the technique as `buff`).
 *
 * Approximations / known gaps:
 *   - "隊友" attacks / abilities are allied units except 砂金 himself; memosprites count, countdown /
 *     阿哈 marker summons do not; attack `afterAttack` events of kinds basic/skill/ult/fua/elation count
 *     for the Talent / A2 trigger (technique attacks excluded).
 *   - The 阿哈 speed buff writes the `aha-instant` unit's `bonusSpd` (SPD_C +25); the engine's Aha Instant
 *     consumption resets it at the next 阿哈 turn (it "lasts until the end of the Aha Instant").
 *   - 熱意 thresholds trigger once per crossing; consuming 熱意 (【All in！】 in Aha Instant or without E6)
 *     resets them. The 熱意-triggered 【舉杯！】 counts a fixed 20 笑點 (does not consume 笑點) and its
 *     `allInArmed` flag strengthens the next Elation Skill cast inside Aha Instant.
 *   - E6's "all future Elation Skills are 【All in！】" is checked by count of Elation Skills cast by 砂金
 *     (2 or more → forced); outside Aha Instant with E6 the 熱意-consuming hits don't clear 熱意.
 *   - The FUA treatment (`tags: ['fua']`) only matters for follow-up vulnerability and similar hooks
 *     that read `tags` / `kind`; the hit kind stays `elation` so the Elation damage formula applies.
 *   - A3 is tracked on the teammate's `abilityEnd` (kinds basic/skill/ult/fua); E2's +4 熱意 and the
 *     threshold casts are resolved after the current Elation Skill finishes (deferred pump).
 *   - E4's DEF ignore is provided by the team aura to allied characters only (memosprites excluded).
 *   - Technique cast assumes an enemy is hit (the 0-cost miss case is not modelled).
 */

export const SHAJIN_KIT_ID = 'char:1513';

const E4_STATUS = 'sj:e4';
const A3_STATUS = 'sj:a3';
const A3_TRIGGER_LIMIT = 6;
const A2_BANGER = 2;
const AHA_SPD_KEY = 'aha-instant';
const ELATION_ENERGY = 5;
const ELATION_BASE_LEVEL = 10;

/** 151320 舉杯！敬熾烈一夏 (Elation Skill), levels 1–15: [AoE Elation scaling, random hits, random Elation scaling]. */
const ELATION_NORMAL: number[][] = [
  [0.3, 10, 0.09], [0.33, 10, 0.099], [0.36, 10, 0.108], [0.39, 10, 0.117], [0.42, 10, 0.126],
  [0.45, 10, 0.135], [0.4875, 10, 0.1462], [0.525, 10, 0.1575], [0.5625, 10, 0.1688], [0.6, 10, 0.18],
  [0.63, 10, 0.189], [0.66, 10, 0.198], [0.69, 10, 0.207], [0.72, 10, 0.216], [0.75, 10, 0.225],
];
/** 151321 All in！敬熾烈一夏 (enhanced Elation Skill), levels 1–15: [AoE Elation scaling, per-熱意 Elation scaling, random hits, random Elation scaling]. */
const ELATION_ALLIN: number[][] = [
  [0.3, 0.105, 10, 0.09], [0.33, 0.1155, 10, 0.099], [0.36, 0.126, 10, 0.108], [0.39, 0.1365, 10, 0.117],
  [0.42, 0.147, 10, 0.126], [0.45, 0.1575, 10, 0.135], [0.4875, 0.1706, 10, 0.1462],
  [0.525, 0.1837, 10, 0.1575], [0.5625, 0.1969, 10, 0.1688], [0.6, 0.21, 10, 0.18],
  [0.63, 0.2205, 10, 0.189], [0.66, 0.231, 10, 0.198], [0.69, 0.2415, 10, 0.207],
  [0.72, 0.252, 10, 0.216], [0.75, 0.2625, 10, 0.225],
];
/** 151329 歡愉萬相★三賭牌局 (ascension tier 1 / 2): [0, all-allies SPD%, extra 熱意, extra 爽點]. */
const ASCEND: number[][] = [[0, 0.15, 1, 1], [0, 0.25, 2, 2]];
/** 1513101 極樂派對 (A1): [SPD threshold, 歡愉度 share, per SPD step, per-step share, max extra SPD counted]. */
const A1_PARAMS: number[] = [140, 0.3, 1, 0.01, 200];
/** 1513102 縱享驚濤 (A2): [砂金 extra 歡愉度, 好活當賞 per attack, 阿哈 SPD, 笑點 per attack, team 歡愉度]. */
const A2_PARAMS: number[] = [0.8, 2, 25, 1, 0.2];
/** 1513103 舊夢淘金 (A3): [self CRIT DMG, team CRIT DMG, turns, 熱意, max triggers]. */
const A3_PARAMS: number[] = [0.48, 0.48, 3, 2, 6];
/** 151307 於靜水掀起風浪 (technique): [ATK scaling, 熱意, 好活當賞]. */
const TECH_PARAMS: number[] = [1, 2, 20];
/** 熱意 threshold Elation Skill counts a fixed 20 笑點. */
const THRESHOLD_FIXED_PUNCHLINES = 20;
const E4_DEF_IGNORE = 0.18;
const E4_TURNS = 3;
const E6_MERRYMAKE = 0.25;
const E6_FORCED_AFTER = 2;
const ELATION_SKILL_TOUGHNESS = 10;

interface ShajinState {
  /** 熱意 (max 30; E2: 50). */
  heat: number;
  /** 熱意 thresholds already triggered since the last 熱意 reset. */
  triggered: number[];
  /** Queued immediate 【舉杯！】 casts waiting for the pump. */
  castQueue: number;
  pumping: boolean;
  /** Nesting depth of the elationSkill callback (defers the pump). */
  inCast: number;
  /** The next Elation Skill cast during Aha Instant becomes 【All in！】. */
  allInArmed: boolean;
  /** Elation Skills cast by 砂金 (E6: after 2 all are 【All in！】). */
  elaCount: number;
  /** A3 triggers since his last Skill. */
  a3Count: number;
  /** E4 ally DEF-ignore: remaining 砂金 turns. */
  e4Turns: number;
  started: boolean;
}

export function shajinKit(char: CharacterData): Kit {
  const id = SHAJIN_KIT_ID;
  const el: Element = 'Quantum';

  const stateOf = (ctx: Ctx, self: number): ShajinState => modState<ShajinState>(ctx, self, id);

  /** Skill level with the eidolon bumps (E3: skill +2, talent +2; E5: ult +2, basic +1). */
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };

  /** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
  const elationLv = (ctx: Ctx, self: number): number => {
    const e = eid(ctx, self);
    return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
  };

  /** Elation-path characters in the team other than `self` (characters only, dead included, 阿哈 included). */
  const otherElationChars = (ctx: Ctx, self: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (i === self || d.side !== 'ally' || d.summon || d.memosprite) continue;
      if (getCharacter(charIdOf(ctx, i))?.path === 'Elation' || d.kit.elationSkill !== undefined) out.push(i);
    }
    return out;
  };

  /** Ascension 三賭牌局: 阿哈 is the only other Elation-path teammate (and the path is ascended). */
  const ascAhaOnly = (ctx: Ctx, self: number): boolean => {
    if (getAhaAscension(ctx) <= 0) return false;
    const others = otherElationChars(ctx, self);
    return others.length === 1 && ctx.def(others[0]).kit.id === 'char:1511';
  };

  /** A2 縱享驚濤: Elation Skill damage counts as a follow-up attack (only Elation character, or ascended with only 阿哈). */
  const fuaMode = (ctx: Ctx, self: number): boolean => {
    const others = otherElationChars(ctx, self);
    if (others.length === 0) return true;
    return ascAhaOnly(ctx, self);
  };

  const heatCap = (ctx: Ctx, self: number): number => {
    const tl = lv(ctx, self, 'talent');
    const base = Math.round(sv(char, 'talent', tl, 3)); // #4 = 30
    return eid(ctx, self) >= 2 ? 50 : base;
  };

  const heatThresholds = (ctx: Ctx, self: number): number[] => {
    const e = eid(ctx, self);
    const list = [Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 0))]; // #1 = 10
    if (e >= 1) list.push(20, 30);
    if (e >= 2) list.push(40, 50);
    return list;
  };

  /** Queue immediate 【舉杯！敬熾烈一夏】 casts for newly crossed 熱意 thresholds. */
  const maybeTrigger = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    for (const t of heatThresholds(ctx, self)) {
      if (st.heat >= t - 1e-9 && !st.triggered.includes(t)) {
        st.triggered.push(t);
        st.castQueue += 1;
        ctx.note(`拋注，聽深淵回響：【熱意】達到 ${t}，立即施放【舉杯！敬熾烈一夏】`);
      }
    }
  };

  /** Drain queued threshold casts (each counts a fixed 20 笑點 and arms the next Aha-Instant Elation Skill). */
  const pumpCasts = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.pumping || st.inCast > 0 || !ctx.alive(self)) return;
    st.pumping = true;
    try {
      let guard = 0;
      while (st.castQueue > 0 && guard++ < 20 && ctx.alive(self)) {
        st.castQueue -= 1;
        invokeElationSkill(ctx, self, THRESHOLD_FIXED_PUNCHLINES, { inAhaInstant: false, extraAhaTurn: false });
        // 發動後使自身下一次在阿哈時刻中發動的歡愉技強化為【All in！敬熾烈一夏】.
        st.allInArmed = true;
      }
      if (st.castQueue < 0) st.castQueue = 0;
    } finally {
      st.pumping = false;
    }
  };

  /** Gain 熱意 (clamped to the cap) and fire any newly crossed thresholds. */
  const gainHeat = (ctx: Ctx, self: number, amount: number): void => {
    if (amount <= 0 || !ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    st.heat = Math.min(heatCap(ctx, self), st.heat + amount);
    maybeTrigger(ctx, self);
    if (st.inCast === 0) pumpCasts(ctx, self);
  };

  /** 激流，正中紅心: 50–140% ATK Quantum, 20 Energy, +1 SP, Toughness 10. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', l, 0) }, toughness: 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 絕殺，熱砂沸騰: AoE 120–240% ATK Quantum, +4 笑點, +4 熱意; holding 好活當賞 → +Talent #2 Elation DMG; E4 team DEF ignore; resets A3. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const tl = lv(ctx, self, 'talent');
      const name = '絕殺，熱砂沸騰';
      // 施放戰技時重置 A3 可觸發次數.
      stateOf(ctx, self).a3Count = 0;
      ctx.addPunchlines(Math.round(sv(char, 'skill', l, 1)), self);
      gainHeat(ctx, self, Math.round(sv(char, 'skill', l, 2)));
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 0) }, toughness: 10, name }, 'skill', name);
        if (certifiedBangerOf(ctx, self) > 0) {
          const p = certifiedBangerOf(ctx, self);
          for (const t of foes) {
            if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', tl, 1), punchlines: p, name: '拋注，聽深淵回響·戰技' });
          }
        }
      }
      // E4 無需同陽光交易: all allies' damage ignores 18% DEF for 3 turns.
      if (eid(ctx, self) >= 4) {
        for (const a of ctx.teamTargetsOf(self)) {
          if (ctx.alive(a)) ctx.apply(a, { id: E4_STATUS, name: '無需同陽光交易', kind: 'buff', manualTurns: true, durationLabel: `${E4_TURNS} 回合` }, self);
        }
        stateOf(ctx, self).e4Turns = E4_TURNS;
      }
    },
  };

  /** 勝局，凌越颶浪之上: AoE 240–480% ATK Quantum, +6 笑點, +8 熱意, SPD +12–39% 4 turns; holding 好活當賞 → +Talent #3 Elation DMG. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const tl = lv(ctx, self, 'talent');
      const name = '勝局，凌越颶浪之上';
      ctx.addPunchlines(Math.round(sv(char, 'ult', l, 2)), self);
      gainHeat(ctx, self, Math.round(sv(char, 'ult', l, 1)));
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) }, toughness: 20, name }, 'ult', name);
        if (certifiedBangerOf(ctx, self) > 0) {
          const p = certifiedBangerOf(ctx, self);
          for (const t of foes) {
            if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', tl, 2), punchlines: p, name: '拋注，聽深淵回響·終結技' });
          }
        }
      }
      ctx.apply(self, { id: 'sj:spd', name: '勝局，凌越颶浪之上', kind: 'buff', stats: { SPD_P: sv(char, 'ult', l, 3) }, turns: Math.round(sv(char, 'ult', l, 4)) }, self);
    },
  };

  /** 於靜水掀起風浪: AoE 100% ATK Quantum (Toughness 20), +2 熱意, +20 好活當賞. */
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '於靜水掀起風浪',
    use: (ctx, self) => {
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'technique', scaling: { ATK: TECH_PARAMS[0] }, toughness: 20, name: '於靜水掀起風浪' }, 'technique', '於靜水掀起風浪');
      }
      gainHeat(ctx, self, TECH_PARAMS[1]);
      addCertifiedBanger(ctx, self, TECH_PARAMS[2], self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): ShajinState => ({
      heat: 0,
      triggered: [],
      castQueue: 0,
      pumping: false,
      inCast: 0,
      allInArmed: false,
      elaCount: 0,
      a3Count: 0,
      e4Turns: 0,
      started: false,
    }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const foes = ctx.enemiesOf(self);
      const out: ActionCommand[] = foes.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) for (const t of foes) out.push({ ability: 'skill', targets: [t] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) return { ability: 'skill', targets: [foes[0]] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A3 舊夢淘金: CRIT DMG +48%; E1: RES PEN +24%.
    stats: (ctx, self): Stats => {
      const out: Stats = { CD: A3_PARAMS[0] };
      if (eid(ctx, self) >= 1) out.RES_PEN = 0.24;
      return out;
    },
    statsFrom: (ctx, self, pool): Stats | undefined => {
      const out: Stats = {};
      // A1 極樂派對: SPD ≥ 140 → 歡愉度 +30%, +1% per SPD over (max 200 counted).
      const baseSpd = ctx.def(self).base.SPD ?? 0;
      const spd = baseSpd * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      if (spd >= A1_PARAMS[0] - 1e-9) {
        out.ELATION = A1_PARAMS[1] + Math.min(A1_PARAMS[4], spd - A1_PARAMS[0]) * A1_PARAMS[3];
      }
      // E6: his Elation DMG 增笑 +25%.
      if (eid(ctx, self) >= 6) out.MERRYMAKE = E6_MERRYMAKE;
      return Object.keys(out).length ? out : undefined;
    },
    elationSkill: (ctx, self, punchlines, info) => {
      const st = stateOf(ctx, self);
      const l = elationLv(ctx, self);
      const e6 = eid(ctx, self) >= 6;
      const inAha = Boolean(info?.inAhaInstant);
      // E6: after 2 Elation Skills cast, all later ones are 【All in！】; otherwise the armed flag enhances the next Aha-Instant cast.
      const forced = e6 && st.elaCount >= E6_FORCED_AFTER;
      const useAllIn = forced || (st.allInArmed && inAha);
      if (useAllIn && inAha) st.allInArmed = false;
      st.elaCount += 1;
      st.inCast += 1;
      try {
        const name = useAllIn ? 'All in！敬熾烈一夏' : '舉杯！敬熾烈一夏';
        const tags = fuaMode(ctx, self) ? ['fua'] : undefined;
        const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
        let targets: number[] = [];
        if (foes.length) {
          if (useAllIn) {
            const row = ELATION_ALLIN[Math.max(1, Math.min(ELATION_ALLIN.length, l)) - 1];
            ctx.attack(self, foes, { element: el, kind: 'elation', elationScaling: row[0], punchlines, toughness: ELATION_SKILL_TOUGHNESS, name, tags }, 'elation', name);
            targets = [...foes];
            const randHits = Math.round(row[2]);
            for (let k = 0; k < randHits; k++) {
              const t = randomFoe(ctx, self);
              if (t < 0) break;
              ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[3], punchlines, name: `${name}·隨機`, tags });
            }
            // 消耗所有【熱意】，每點額外 1 次 #2 歡愉傷害（E6 在阿哈時刻外施放時不消耗）.
            const heat = Math.floor(st.heat + 1e-9);
            if (heat > 0) {
              for (let k = 0; k < heat; k++) {
                const t = randomFoe(ctx, self);
                if (t < 0) break;
                ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[1], punchlines, name: `${name}·ALL IN`, tags });
              }
              if (inAha || !e6) {
                st.heat = 0;
                st.triggered = [];
              }
            }
          } else {
            const row = ELATION_NORMAL[Math.max(1, Math.min(ELATION_NORMAL.length, l)) - 1];
            ctx.attack(self, foes, { element: el, kind: 'elation', elationScaling: row[0], punchlines, toughness: ELATION_SKILL_TOUGHNESS, name, tags }, 'elation', name);
            targets = [...foes];
            const randHits = Math.round(row[1]);
            for (let k = 0; k < randHits; k++) {
              const t = randomFoe(ctx, self);
              if (t < 0) break;
              ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[2], punchlines, name: `${name}·隨機`, tags });
            }
          }
        }
        ctx.gainEnergy(self, ELATION_ENERGY, `歡愉技·${name}`);
        // E2: after casting an Elation Skill, gain +4 熱意 (applied after this cast resolves).
        if (eid(ctx, self) >= 2) {
          st.heat = Math.min(heatCap(ctx, self), st.heat + 4);
          maybeTrigger(ctx, self);
        }
        return { name, targets };
      } finally {
        st.inCast -= 1;
        if (st.inCast === 0) pumpCasts(ctx, self);
      }
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'afterAttack': {
          // 隊友發動攻擊後: Talent +1 熱意 +1 笑點; A2 +2 好活當賞 +1 笑點 + 阿哈速度 +25; ascension extra.
          const u = event.unit;
          if (u === self || !ctx.alive(self)) break;
          const d = ctx.def(u);
          if (d.side !== 'ally' || (d.summon && !d.memosprite)) break;
          if (event.kind === 'technique') break;
          const tl = lv(ctx, self, 'talent');
          gainHeat(ctx, self, Math.round(sv(char, 'talent', tl, 6))); // #7 熱意 per teammate attack
          ctx.addPunchlines(Math.round(sv(char, 'talent', tl, 5)), self); // #6 笑點
          addCertifiedBanger(ctx, self, A2_BANGER, self);
          ctx.addPunchlines(A2_PARAMS[3], self);
          const aha = findAhaUnit(ctx);
          if (aha >= 0) {
            modState<{ bonusSpd: number }>(ctx, aha, AHA_SPD_KEY).bonusSpd = A2_PARAMS[2];
            ctx.touch(aha);
          }
          if (ascAhaOnly(ctx, self)) {
            const row = ASCEND[getAhaAscension(ctx) - 1];
            gainHeat(ctx, self, row[2]);
            ctx.addPunchlines(row[3], self);
          }
          break;
        }
        case 'abilityEnd': {
          // A3 舊夢淘金: teammate basic / skill / follow-up / ultimate → all allies CRIT DMG +48% 3 turns and +2 熱意 (6 times; reset by 砂金's Skill).
          const u = event.unit;
          if (u === self) break;
          const d = ctx.def(u);
          if (d.side !== 'ally' || (d.summon && !d.memosprite)) break;
          if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult' && event.kind !== 'fua') break;
          if (!ctx.alive(self) || st.a3Count >= A3_TRIGGER_LIMIT) break;
          st.a3Count += 1;
          for (const a of ctx.teamTargetsOf(self)) {
            if (ctx.alive(a)) ctx.apply(a, { id: A3_STATUS, name: '舊夢淘金', kind: 'buff', stats: { CD: A3_PARAMS[1] }, turns: A3_PARAMS[2] }, self);
          }
          gainHeat(ctx, self, A3_PARAMS[3]);
          break;
        }
        case 'turnEnd': {
          // E4's ally DEF-ignore status is managed manually (3 of 砂金's turns).
          if (event.unit === self && st.e4Turns > 0) {
            st.e4Turns -= 1;
            if (st.e4Turns <= 0) {
              st.e4Turns = 0;
              for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E4_STATUS);
            }
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E4_STATUS);
            st.e4Turns = 0;
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/**
 * 砂金•戲浪 team aura (attached to every allied character by `team.ts` when 1513 is in the party):
 *  - A2 縱享驚濤: while he is on the field and another Elation-path character is in the team, all allies'
 *    歡愉度 +20%, 砂金 +80% more.
 *  - Ascension 三賭牌局: when 阿哈 is the only other Elation-path teammate, all allies' SPD +15% / 25%.
 *  - E4 無需同陽光交易: allies carrying the `sj:e4` status ignore 18% DEF.
 */
export function shajinTeamAura(): Module {
  const shajinOf = (ctx: Ctx): number => {
    for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === SHAJIN_KIT_ID && ctx.alive(i)) return i;
    return -1;
  };
  const othersOf = (ctx: Ctx, s: number): number[] => {
    const out: number[] = [];
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (i === s || d.side !== 'ally' || d.summon || d.memosprite) continue;
      if (getCharacter(charIdOf(ctx, i))?.path === 'Elation' || d.kit.elationSkill !== undefined) out.push(i);
    }
    return out;
  };
  return {
    id: 'aura:1513',
    name: '砂金•戲浪·縱享驚濤',
    stats: (ctx, self) => {
      const s = shajinOf(ctx);
      if (s < 0) return undefined;
      const out: Stats = {};
      const others = othersOf(ctx, s);
      if (others.length > 0) {
        out.ELATION = A2_PARAMS[4] + (self === s ? A2_PARAMS[0] : 0);
      }
      const tier = getAhaAscension(ctx);
      const selfDef = ctx.def(self);
      if (tier > 0 && others.length === 1 && ctx.def(others[0]).kit.id === 'char:1511' && (!selfDef.summon || selfDef.memosprite)) {
        out.SPD_P = (out.SPD_P ?? 0) + ASCEND[tier - 1][1];
      }
      return Object.keys(out).length ? out : undefined;
    },
    modifyHit: (ctx, self, mods) => {
      if (ctx.status(self, E4_STATUS)) mods.defIgnore += E4_DEF_IGNORE;
    },
  };
}
