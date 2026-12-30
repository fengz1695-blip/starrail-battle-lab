import type { Ability, ActionCommand, Ctx, Element, Kit, Stats, UnitDef } from '../../engine/src/index.ts';
import { addStats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { cleanseOne, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';
import { DEMIURGE_KIT_ID } from './cyrene.ts';

/**
 * 風堇 Hyacine (1409, Remembrance, Wind) and her memosprite (憖靈) 小伊卡 (Ica).
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community tables for everything the generated data lacks: 小伊卡's memosprite
 * skill / talents (1140901, 1140903, 1140905, 1140906) and the technique 天氣正好，萬物可愛！ (140907) in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`, the bonus-ability parameters from the skill tree
 * (1409101–1409103) and the Energy / Skill Point / toughness columns from the Bilibili Wiki ability headers
 * (`.cache/out/hyacine-bili.txt`).
 *
 * How it plays out:
 *   - The Skill summons 小伊卡 and heals everyone; the Ultimate summons / refills 小伊卡, heals and puts 風堇 into
 *     【雨過天晴】 (3 turns): every ally's Max HP goes up. While it lasts, 小伊卡 gets an extra turn after each of
 *     風堇's abilities and automatically casts 烏雲烏雲快走開！.
 *   - 小伊卡 has 0 SPD (never on the action bar except for those extra turns), is immune to debuffs, and has
 *     50% of 風堇's Max HP. Whenever an ally lost HP, it pays 4% of its own Max HP to heal them at the next turn
 *     start / after the next action.
 *   - All healing done by 風堇 and 小伊卡 accumulates; 烏雲烏雲快走開！ deals 10–28% of that total to all enemies
 *     and then clears 50% of it (E6: 12%).
 *   - 療癒世間的晨曦: each heal by either of them adds a DMG stack on 小伊卡 (max 3, 2 turns).
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1409'] = hyacineKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1409'] = { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } }`.
 *   2. `team.ts` `buildTeamDefs`: push `hyacineIcaDef(i, 80, getCharacter(cfg.characterId)!)` after the allies.
 *
 * Approximations / known gaps:
 *   - 小伊卡's talent heal is checked at every unit's turn start and turn end (the text says "any target's turn
 *     start or after acting"); a heal that would be triggered by a follow-up attack mid-turn waits for the turn end.
 *   - 小伊卡 only ever takes extra turns, and the engine does not tick turn-based statuses on extra turns, so its
 *     療癒世間的晨曦 stacks effectively last until it disappears (they are capped at 3).
 *   - Heals scaled from 風堇's Max HP are passed as flat amounts so that the source (風堇 or 小伊卡) only lends its
 *     healing bonuses.
 *   - 小伊卡 can still be targeted by enemy attacks in the engine; its HP cost never drops it below 1.
 *   - "小伊卡施放技能後使自身所有持續效果持續回合數減1" has nothing to act on in this kit.
 *   - The E6 RES PEN and 【雨過天晴】 Max HP statuses are re-applied to allies present at summon / cast time.
 */

/** Kit id of the 小伊卡 memosprite unit (the memomaster's kit is `char:1409`). */
export const ICA_KIT_ID = 'hyacine-ica';

const TECHNIQUE_NAME = '天氣正好，萬物可愛！';

/** Status ids. */
const SKY = 'hyacine:sky';
const SKY_ALLY = 'hyacine:skyAlly';
const TALENT = 'hyacine:talent';
const E2_SPD = 'hyacine:e2';
const E6_AURA = 'hyacine:e6';
const TECH_HP = 'hyacine:tech';

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 1140901 烏雲烏雲快走開！ (Memosprite Skill), levels 1–10: [cumulative healing %, share of it cleared]. */
const ICA_SKILL: number[][] = [[0.1, 0.5], [0.12, 0.5], [0.14, 0.5], [0.16, 0.5], [0.18, 0.5], [0.2, 0.5], [0.22, 0.5], [0.24, 0.5], [0.26, 0.5], [0.28, 0.5]];
/** 1140903 牽起晴空的手 (Memosprite Talent), levels 1–10: [own HP cost, heal %, heal flat, extra heal %, extra heal flat]. */
const ICA_TALENT: number[][] = [[0.04, 0.01, 10, 0.01, 10], [0.04, 0.012, 12, 0.012, 12], [0.04, 0.014, 14, 0.014, 14], [0.04, 0.016, 16, 0.016, 16], [0.04, 0.018, 18, 0.018, 18], [0.04, 0.02, 20, 0.02, 20], [0.04, 0.022, 22, 0.022, 22], [0.04, 0.024, 24, 0.024, 24], [0.04, 0.026, 26, 0.026, 26], [0.04, 0.028, 28, 0.028, 28]];
/** 1140905 展翼，奔向日輝: Energy restored to 風堇 when 小伊卡 is summoned (+30 the first time; same at every level). */
const ICA_SUMMON_ENERGY: number[] = [15, 30];
/** 1140906 墜落，然後飛翔: 風堇's action advance when 小伊卡 disappears (same at every level). */
const ICA_DISAPPEAR_ADVANCE = 0.3;
/** 140907 天氣正好，萬物可愛！ (technique): [heal HP%, heal flat, Max HP%, turns]. */
const TECHNIQUE_PARAMS: number[] = [0.3, 600, 0.2, 2];
/** 1409101 陰雲莞爾 (A2): [CRIT Rate, HP threshold, healing bonus]. */
const A2_PARAMS: number[] = [1, 0.5, 0.25];
/** 1409102 雷雨輕柔 (A4): [RES, debuffs cleansed]. */
const A4_PARAMS: number[] = [0.5, 1];
/** 1409103 暴風停歇 (A6): [SPD threshold, Max HP%, SPD step, healing per step, max SPD counted]. */
const A6_PARAMS: number[] = [200, 0.2, 1, 0.01, 200];
/** Eidolon constants. */
const E1_HP_P = 0.5;
const E1_SELF_HEAL = 0.08;
const E2_SPD_P = 0.3;
const E2_TURNS = 2;
const E4_CD_PER_SPD = 0.02;
const E6_CLEAR = 0.12;
const E6_RES_PEN = 0.2;

/** Energy / toughness (Bilibili Wiki ability headers). */
const SKILL_ENERGY = 30;
const ICA_SKILL_ENERGY = 5;
const ICA_SKILL_TOUGHNESS = 10;
/** Level of 小伊卡's memosprite traces with every trace node taken; E3 adds +1 to the skill, E5 +1 to the talent. */
const MEMO_BASE_LEVEL = 6;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface HyacineState {
  /** Healing done by 風堇 and 小伊卡 so far this battle (the base of 烏雲烏雲快走開！). */
  pool: number;
  /** Allies whose HP went down since 小伊卡's last talent heal. */
  hurt: Record<string, boolean>;
  /** 展翼，奔向日輝: the first summon of this battle restores extra Energy. */
  summonedOnce: boolean;
  /** Technique 天氣正好，萬物可愛！ pending at battle start. */
  tech: boolean;
  /** 【雨過天晴】 turns left (decremented at 風堇's turn start). */
  skyTurns: number;
}

function stateOf(ctx: Ctx, master: number): HyacineState {
  return modState<HyacineState>(ctx, master, 'char:1409');
}

/** Index of 小伊卡 belonging to `master`, or -1 when the battle has none. */
function icaOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === ICA_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** Index of 小伊卡 while it is on the field, else -1. */
function icaOnField(ctx: Ctx, master: number): number {
  const ica = icaOf(ctx, master);
  return ica >= 0 && ctx.alive(ica) && ctx.unit(ica).deployed ? ica : -1;
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: ult +2, basic +1; E5: skill +2, talent +2). */
function hyacineLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** 憖靈技 level of 烏雲烏雲快走開！: base 6, +1 at E3. */
function memoSkillLv(ctx: Ctx, master: number, ica: number): number {
  return Math.min(10, (ctx.def(ica).skillLevels?.skill ?? MEMO_BASE_LEVEL) + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** 憖靈天賦 level of 牽起晴空的手: base 6, +1 at E5. */
function memoTalentLv(ctx: Ctx, master: number, ica: number): number {
  return Math.min(10, (ctx.def(ica).skillLevels?.talent ?? MEMO_BASE_LEVEL) + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** 風堇's final SPD from the additive pool (safe to call from a stats hook). */
function pooledSpd(base: number, pool: Readonly<Stats>): number {
  return base * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
}

/** A6 暴風停歇: SPD above 200 that counts (at most 200). */
function spdOver(spd: number): number {
  return Math.max(0, Math.min(A6_PARAMS[4], spd - A6_PARAMS[0]));
}

/** Healing bonus of 風堇 / 小伊卡 for a heal on `target`: A2 (target at ≤50% HP) and A6 (1% per SPD above 200). */
function healBonus(ctx: Ctx, master: number, target: number): number {
  const u = ctx.unit(target);
  const lowHp = u.hp <= u.maxHp * A2_PARAMS[1] + 1e-9 ? A2_PARAMS[2] : 0;
  return lowHp + spdOver(ctx.stats(master).SPD ?? 0) * A6_PARAMS[3];
}

/** A heal whose amount reads 風堇's Max HP; `src` is the healer (風堇 or 小伊卡). */
function healFrom(ctx: Ctx, src: number, master: number, target: number, hpRatio: number, flat: number): void {
  if (!ctx.alive(target)) return;
  ctx.heal(src, target, {}, ctx.unit(master).maxHp * hpRatio + flat, healBonus(ctx, master, target));
}

/** 雷雨輕柔 (A4): the Skill and the Ultimate cleanse one debuff from every ally target. */
function cleanseTeam(ctx: Ctx, master: number): void {
  for (const a of ctx.teamTargetsOf(master)) if (ctx.alive(a)) cleanseOne(ctx, a);
}

/** Bring 小伊卡 onto the field; 展翼，奔向日輝 restores 15 Energy (+30 the first time). */
function summonIca(ctx: Ctx, master: number): void {
  const ica = icaOf(ctx, master);
  if (ica < 0) return;
  if (ctx.alive(ica) && ctx.unit(ica).deployed) return;
  if (!ctx.summonMemosprite(ica)) return;
  const st = stateOf(ctx, master);
  const first = !st.summonedOnce;
  st.summonedOnce = true;
  ctx.restoreEnergy(master, ICA_SUMMON_ENERGY[0] + (first ? ICA_SUMMON_ENERGY[1] : 0), '展翼，奔向日輝');
}

/** 【雨過天晴】: every ally's Max HP goes up (E1: by another 50%) while the status on 風堇 lasts. */
function enterSky(ctx: Ctx, master: number, char: CharacterData): void {
  const st = stateOf(ctx, master);
  const l = hyacineLv(ctx, master, char, 'ult');
  const hpP = sv(char, 'ult', l, 2) + (eid(ctx, master) >= 1 ? E1_HP_P : 0);
  ctx.apply(master, { id: SKY, name: '雨過天晴', kind: 'buff', manualTurns: true, durationLabel: `${Math.round(sv(char, 'ult', l, 4))} 回合（風堇回合開始遞減）` }, master);
  for (const a of ctx.teamTargetsOf(master)) {
    if (ctx.alive(a)) ctx.apply(a, { id: SKY_ALLY, name: '雨過天晴', kind: 'buff', stats: { HP_P: hpP, HP_C: sv(char, 'ult', l, 3) }, manualTurns: true, durationLabel: '雨過天晴期間' }, master);
  }
  st.skyTurns = Math.round(sv(char, 'ult', l, 4));
}

/** Leave 【雨過天晴】: drop the allies' Max HP statuses. */
function exitSky(ctx: Ctx, master: number): void {
  ctx.removeStatus(master, SKY);
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally') ctx.removeStatus(i, SKY_ALLY);
  }
}

/** 烏雲烏雲快走開！: damage from the accumulated healing, then part of it is cleared. */
function castIcaSkill(ctx: Ctx, master: number, ica: number): void {
  const st = stateOf(ctx, master);
  const row = ICA_SKILL[memoSkillLv(ctx, master, ica) - 1];
  const foes = ctx.enemiesOf(ica);
  if (foes.length) ctx.attack(ica, foes, { element: 'Wind', kind: 'fua', baseOverride: st.pool * row[0], toughness: ICA_SKILL_TOUGHNESS, name: '烏雲烏雲快走開！' }, 'fua', '烏雲烏雲快走開！');
  // E6: clears 12% of the total instead of 50%.
  st.pool *= 1 - (eid(ctx, master) >= 6 ? E6_CLEAR : row[1]);
  ctx.emit({ type: 'memospriteSkill', unit: ica, master, targets: foes, allyTargeted: false });
  ctx.gainEnergy(master, ICA_SKILL_ENERGY, '憖靈技·烏雲烏雲快走開！');
}

/** 牽起晴空的手: heal every ally target whose HP went down, paying 4% of 小伊卡's Max HP. */
function icaTalentHeal(ctx: Ctx, master: number, ica: number): void {
  const st = stateOf(ctx, master);
  if (!ctx.unit(ica).alive) return;
  const hurt = ctx.teamTargetsOf(master).filter((a) => a !== ica && ctx.alive(a) && st.hurt[String(a)]);
  if (!hurt.length) return;
  const row = ICA_TALENT[memoTalentLv(ctx, master, ica) - 1];
  ctx.consumeHp(ica, ctx.unit(ica).maxHp * row[0], master);
  for (const a of hurt) {
    st.hurt[String(a)] = false;
    healFrom(ctx, ica, master, a, row[1], row[2]);
  }
  // During 【雨過天晴】 the talent also heals everyone else.
  if (ctx.status(master, SKY)) {
    for (const a of ctx.teamTargetsOf(master)) {
      if (ctx.alive(a) && !hurt.includes(a)) healFrom(ctx, ica, master, a, row[3], row[4]);
    }
  }
}

/** While 【雨過天晴】 lasts, 小伊卡 gets an extra turn after each of 風堇's abilities. */
function requestIcaTurn(ctx: Ctx, master: number): void {
  const ica = icaOnField(ctx, master);
  if (ica >= 0 && ctx.status(master, SKY)) ctx.extraTurn(ica);
}

// ---------------------------------------------------------------------------------------------
// 小伊卡's inherited stats
// ---------------------------------------------------------------------------------------------

/** 小伊卡's panel: the memomaster's out-of-combat panel, 50% of her Max HP (天賦), no SPD, +100% CRIT Rate (A2). */
function icaStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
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
  out.HP_C = (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', hyacineLv(ctx, master, char, 'talent'), 0);
  out.CR = (out.CR ?? 0) + A2_PARAMS[0];
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

/** Second half of 小伊卡's inheritance: percent zones scale 風堇's base ATK / DEF and the derived Max HP. */
function icaStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  const hpBase = (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', hyacineLv(ctx, master, char, 'talent'), 0);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    // 小伊卡's base.HP is 0: HP_P buffs on it must scale the derived Max HP instead.
    HP_C: hpBase * (pool.HP_P ?? 0),
    // E4 送你一顆橙暉琥珀: 小伊卡's CRIT DMG rises with 風堇's SPD above 200.
    CD: eid(ctx, master) >= 4 ? E4_CD_PER_SPD * spdOver(ctx.stats(master).SPD ?? 0) : 0,
  };
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/** 小伊卡 (Ica), the memosprite of 風堇: 0 SPD, immune to debuffs, off the action bar except for its extra turns. */
export function hyacineIcaDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Wind';

  const cloud: Ability = {
    id: 'cloud',
    kind: 'fua',
    name: '烏雲烏雲快走開！',
    sp: 0,
    energy: 0,
    use: (ctx, ica) => {
      const master = ctx.def(ica).master ?? -1;
      if (master < 0 || !ctx.alive(master)) return;
      castIcaSkill(ctx, master, ica);
    },
  };

  const kit: Kit = {
    id: ICA_KIT_ID,
    name: '小伊卡',
    stats: (ctx, self) => icaStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => icaStatsFrom(ctx, self, pool, char),
    // 小伊卡的速度保持為0，免疫負面效果.
    immune: (_ctx, _self, spec) => spec.kind !== 'buff',
    abilities: { cloud },
    options: () => [{ ability: 'cloud', targets: [] }],
    decide: () => ({ ability: 'cloud', targets: [] }),
  };

  return {
    key: `${ICA_KIT_ID}:${masterIndex}`,
    name: '小伊卡',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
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

// ---------------------------------------------------------------------------------------------
// 風堇
// ---------------------------------------------------------------------------------------------

export function hyacineKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';

  /** 當微風輕吻雲沫: Wind DMG equal to #1[i]% of 風堇's Max HP to one enemy. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', hyacineLv(ctx, self, char, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
      // E1 呵護黑夜中的燭火: 施放攻擊後立即回復等同於風堇 8% 生命上限的生命值 while 【雨過天晴】 lasts.
      if (eid(ctx, self) >= 1 && ctx.status(self, SKY)) healFrom(ctx, self, self, self, E1_SELF_HEAL, 0);
      requestIcaTurn(ctx, self);
    },
  };

  /** 愛在虹光灑落時: summon 小伊卡 and heal the team (and 小伊卡). */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: SKILL_ENERGY,
    sp: -1,
    use: (ctx, self) => {
      const l = hyacineLv(ctx, self, char, 'skill');
      summonIca(ctx, self);
      cleanseTeam(ctx, self);
      const ica = icaOnField(ctx, self);
      for (const a of ctx.teamTargetsOf(self)) {
        if (a !== ica) healFrom(ctx, self, self, a, sv(char, 'skill', l, 0), sv(char, 'skill', l, 1));
      }
      if (ica >= 0) healFrom(ctx, self, self, ica, sv(char, 'skill', l, 2), sv(char, 'skill', l, 3));
      requestIcaTurn(ctx, self);
    },
  };

  /** 飛入晨昏的我們: summon 小伊卡, heal, enter 【雨過天晴】. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const l = hyacineLv(ctx, self, char, 'ult');
      summonIca(ctx, self);
      cleanseTeam(ctx, self);
      const ica = icaOnField(ctx, self);
      for (const a of ctx.teamTargetsOf(self)) {
        if (a !== ica) healFrom(ctx, self, self, a, sv(char, 'ult', l, 0), sv(char, 'ult', l, 1));
      }
      if (ica >= 0) healFrom(ctx, self, self, ica, sv(char, 'ult', l, 5), sv(char, 'ult', l, 6));
      enterSky(ctx, self, char);
      requestIcaTurn(ctx, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·天氣正好，萬物可愛！：下一場戰鬥開始時回復全體生命並提高生命上限');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): HyacineState => ({ pool: 0, hurt: {}, summonedOnce: false, tech: false, skyTurns: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      // Auto policy: keep 小伊卡 out, heal when someone is below 70% HP or Skill Points are plentiful.
      const wounded = ctx.alliesOf(self).some((a) => ctx.alive(a) && ctx.unit(a).hp < ctx.unit(a).maxHp * 0.7);
      if (ctx.st.sp >= 1 && (icaOnField(ctx, self) < 0 || wounded || ctx.st.sp >= 4)) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A2 陰雲莞爾: CRIT Rate +100%; A4 雷雨輕柔: RES +50%.
    stats: (): Stats => ({ CR: A2_PARAMS[0], RES: A4_PARAMS[0] }),
    statsFrom: (ctx, self, pool) => {
      // A6 暴風停歇: above 200 SPD her Max HP rises by 20%; E4 also adds CRIT DMG per point of SPD above 200.
      const spd = pooledSpd(ctx.def(self).base.SPD, pool);
      return { HP_P: spd > A6_PARAMS[0] ? A6_PARAMS[1] : 0, CD: eid(ctx, self) >= 4 ? E4_CD_PER_SPD * spdOver(spd) : 0 };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart':
          if (st.tech) {
            st.tech = false;
            for (const a of ctx.alliesOf(self)) {
              if (!ctx.alive(a)) continue;
              healFrom(ctx, self, self, a, TECHNIQUE_PARAMS[0], TECHNIQUE_PARAMS[1]);
              ctx.apply(a, { id: TECH_HP, name: TECHNIQUE_NAME, kind: 'buff', stats: { HP_P: TECHNIQUE_PARAMS[2] }, turns: TECHNIQUE_PARAMS[3] }, self);
            }
          }
          break;
        case 'memospriteSummon':
          if (event.unit === icaOf(ctx, self) && eid(ctx, self) >= 6) {
            // E6: while 小伊卡 is on the field, every ally target gains 20% all-type RES PEN.
            for (const a of ctx.teamTargetsOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: E6_AURA, name: '天空…應我的祈願', kind: 'buff', stats: { RES_PEN: E6_RES_PEN }, manualTurns: true, durationLabel: '小伊卡在場' }, self);
            }
          }
          break;
        case 'memospriteDisappear':
          if (event.unit === icaOf(ctx, self)) {
            // 墜落，然後飛翔: 消失時，使風堇行動提前 30%.
            if (ctx.alive(self)) ctx.advance(self, ICA_DISAPPEAR_ADVANCE);
            for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E6_AURA);
          }
          break;
        case 'hpLoss': {
          const d = ctx.def(event.unit);
          if (d.side !== 'ally' || event.unit === icaOf(ctx, self) || event.amount <= 0) break;
          // E2 請來我的庭院坐坐: 我方目標生命值降低時，速度提高 30%，持續 2 回合.
          if (eid(ctx, self) >= 2) ctx.apply(self, { id: E2_SPD, name: '請來我的庭院坐坐', kind: 'buff', stats: { SPD_P: E2_SPD_P }, turns: E2_TURNS }, self);
          if (ctx.alive(self)) st.hurt[String(event.unit)] = true;
          break;
        }
        case 'heal': {
          const src = event.source;
          if ((src !== self && src !== icaOf(ctx, self)) || event.amount <= 0) break;
          // The base of 烏雲烏雲快走開！ is every heal of 風堇 and 小伊卡. While she holds 【獻予「天空」之詩】
          // (from Cyrene's 德謬歌), the share counted toward 小伊卡's skill rises by 36–100.8% of this heal.
          let counted = event.amount;
          if (ctx.status(self, 'cyrene:skyPoem')) {
            // 獻予「天空」之詩's ratio sits on 德謬歌's memosprite skill 1141519 (Lv6 = 72%; E3 raises it to Lv7).
            let l = 6;
            for (let k = 0; k < ctx.count(); k++) {
              const dk = ctx.def(k);
              if (dk.kit.id !== DEMIURGE_KIT_ID) continue;
              const owner = dk.master ?? -1;
              l = Math.min(10, (dk.skillLevels?.skill ?? 6) + (owner >= 0 && (ctx.def(owner).eidolon ?? 0) >= 3 ? 1 : 0));
              break;
            }
            counted += event.amount * (0.36 + 0.072 * (l - 1));
          }
          st.pool += counted;
          // 天賦 療癒世間的晨曦: each heal adds a DMG stack on 小伊卡 (max 3, 2 turns).
          const ica = icaOnField(ctx, self);
          if (ica >= 0) {
            const tl = hyacineLv(ctx, self, char, 'talent');
            const max = Math.round(sv(char, 'talent', tl, 4));
            const turns = Math.round(sv(char, 'talent', tl, 3));
            const inst = ctx.status(ica, TALENT);
            if (inst && inst.stacks >= max) {
              inst.remaining = turns;
              ctx.touch(ica);
            } else {
              ctx.apply(ica, { id: TALENT, name: '療癒世間的晨曦', kind: 'buff', stats: { DMG_P: sv(char, 'talent', tl, 2) }, maxStacks: max, turns }, self);
            }
          }
          break;
        }
        case 'turnStart': {
          // 【雨過天晴】 lasts on 風堇's turns.
          if (event.unit === self && ctx.status(self, SKY) && (st.skyTurns ?? 0) > 0) {
            st.skyTurns -= 1;
            if (st.skyTurns <= 0) exitSky(ctx, self);
          }
          const ica = icaOnField(ctx, self);
          if (ica >= 0 && ctx.alive(self)) icaTalentHeal(ctx, self, ica);
          break;
        }
        case 'turnEnd': {
          const ica = icaOnField(ctx, self);
          if (ica >= 0 && ctx.alive(self)) icaTalentHeal(ctx, self, ica);
          break;
        }
        case 'unitDown':
          if (event.unit === self) exitSky(ctx, self);
          break;
        default:
          break;
      }
    },
  };
}
