import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { addStats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 長夜月 Evernight (1413, Remembrance, Ice) and her memosprite (憖靈) 「長夜」.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community tables for everything the generated data lacks: 「長夜」's
 * memosprite skills / talents (1141301, 1141303, 1141305, 1141306, 1141307) and the technique 願有冷雨落下
 * (141307) in `.cache/raw/mar7th/index_min/cht/character_skills.json`; the Energy / toughness columns are from
 * the Bilibili Wiki ability headers (`.cache/out/evernight-bili.txt`). The Skill is assumed to cost 1 Skill
 * Point (the wiki lists none).
 *
 * How it plays out:
 *   - 【長夜】 is summoned at battle start (talent), has 160 SPD and 50% of her Max HP, acts immediately when
 *     summoned, is control-immune and, while on the field, raises both units' DMG.
 *   - 【憶質】 (motes) rise whenever either of them loses HP (once per attack per target), when a Skill is
 *     cast and when 「長夜」 or any allied memosprite acts. At 16+ 長夜月 is control-immune and 「長夜」 acts
 *     at once; its enhanced skill 迷夢，流失，如露 then spends every mote (and all of its HP) for a big hit
 *     and it disappears, speeding 長夜月 up on the way out.
 *   - The Ultimate summons 「長夜」, has it attack every enemy and enters 【至暗之謎】 (2 charges): enemies
 *     take more DMG, both units deal more DMG and are control-immune until the charges are spent by 迷夢 casts.
 *   - Her skills cost 5–10% of her current HP and raise both units' CRIT DMG (and every allied memosprite's).
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1413'] = evernightKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1413'] = { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } }`.
 *   2. `team.ts` `buildTeamDefs`: push `evernightNightDef(i, 80, getCharacter(cfg.characterId)!)` after the
 *      allies, add `evernightMemospriteAura()` to every allied memosprite unit and `evernightAllyAura()` to
 *      the team auras.
 *
 * Approximations / known gaps:
 *   - The talent's "once per attack" rule is keyed on attacks and on ability starts: the Skill's 10% and the
 *     A2's 5% HP cost of the same ability trigger it once, two abilities in a row trigger it twice.
 *   - The talent's CRIT DMG stacks accumulate without a cap and tick on each holder's own turns.
 *   - The Skill's memosprite CRIT DMG buff snapshots her CRIT DMG at cast time and ends at her second turn
 *     start; A6 counts Remembrance characters with a modelled kit (`char:` ids) plus herself.
 *   - 迷夢，流失，如露 always picks 長夜月's last attacked enemy as the main target.
 *   - 「長夜」's higher aggro is modelled as twice the Remembrance taunt weight.
 */

/** Kit id of the 「長夜」 memosprite unit (the memomaster's kit is `char:1413`). */
export const NIGHT_KIT_ID = 'evernight-night';
const EVERNIGHT_KIT_ID = 'char:1413';
const TECHNIQUE_NAME = '願有冷雨落下';

/** Status ids. */
const TALENT_CD = 'evernight:talentCd';
const A2_CD = 'evernight:a2Cd';
const MYSTERY = 'evernight:mystery';
const MYSTERY_VULN = 'evernight:mysteryVuln';
const MYSTERY_DMG = 'evernight:mysteryDmg';
const SKILL_CD = 'evernight:skillCd';
const EXIT_SPD = 'evernight:exitSpd';
/** 昔漣 獻予「歲月」之詩 status (whole battle). */
export const EVERNIGHT_POEM = 'evernight:poem';
const EVERNIGHT_POEM_MOTES = 1;

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 1141301 追憶，蹁躚，如雨 (Memosprite Skill), levels 1–10: [HP%, extra HP% per 4 motes, motes per step, motes gained]. */
const RECALL: number[][] = [[0.25, 0.05, 4, 1], [0.3, 0.06, 4, 1], [0.35, 0.07, 4, 1], [0.4, 0.08, 4, 1], [0.45, 0.09, 4, 1], [0.5, 0.1, 4, 1], [0.55, 0.11, 4, 1], [0.6, 0.12, 4, 1], [0.65, 0.13, 4, 1], [0.7, 0.14, 4, 1]];
/** 1141303 孤獨，浮游，漆黑 (Memosprite Talent), levels 1–10: DMG% for both units while 「長夜」 is on the field. */
const NIGHT_TALENT: number[] = [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7];
/** 1141306 與你，再見，無期: [SPD%, extra SPD% per mote spent on 迷夢, max motes] (same at every level). */
const EXIT_PARAMS: number[] = [0.1, 0.01, 40];
/** 1141307 迷夢，流失，如露 (enhanced Memosprite Skill), levels 1–10: [HP% per mote on the main target, HP% on the others, motes needed]. */
const DREAM: number[][] = [[0.06, 0.03, 16], [0.072, 0.036, 16], [0.084, 0.042, 16], [0.096, 0.048, 16], [0.108, 0.054, 16], [0.12, 0.06, 16], [0.132, 0.066, 16], [0.144, 0.072, 16], [0.156, 0.078, 16], [0.168, 0.084, 16]];
/** 141307 願有冷雨落下 (technique): motes gained (the buff is the Skill's). */
const TECHNIQUE_MOTES = 1;
/** 1413101 天黑黑，月寂寂 (A2): [CRIT Rate, current HP spent per skill, CRIT DMG, turns]. */
const A2_PARAMS: number[] = [0.35, 0.05, 0.15, 2];
/** 1413102 燭火起，燭火熄 (A4): [motes per skill cast, Energy at battle start, motes at battle start, Energy per skill cast]. */
const A4_PARAMS: number[] = [1, 70, 1, 5];
/** 1413103 天亮了，雨落了 (A6): extra memosprite CRIT DMG with 1 / 2 / 3 / 4+ Remembrance characters. */
const A6_PARAMS: number[] = [0.05, 0.15, 0.5, 0.65];
/** Eidolon constants. */
const E1_MULTS: number[] = [1.2, 1.25, 1.3, 1.5]; // 4+, 3, 2, 1 enemies
const E2_CD = 0.4;
const E2_MOTES = 2;
const E2_CHARGES = 2;
const E4_BE = 0.25;
const E4_NIGHT_BE = 0.25;
const E6_RES_PEN = 0.2;
const E6_MOTES_BACK = 0.3;

/** Energy / toughness (Bilibili Wiki ability headers). */
const SKILL_ENERGY = 30;
const RECALL_ENERGY = 20;
const DREAM_ENERGY = 10;
const DREAM_TOUGHNESS = 30;
/** Level of 「長夜」's memosprite traces with every trace node taken; E3 adds +1 to the talent, E5 +1 to the skill. */
const MEMO_BASE_LEVEL = 6;
/** Taunt weight of 「長夜」 (被攻擊的機率提高). */
const NIGHT_TAUNT = 2;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface EvernightState {
  /** 【憶質】 held. */
  motes: number;
  /** 【至暗之謎】 charges left (0 = not active). */
  charges: number;
  /** The "act immediately" trigger is spent until 「長夜」 casts 迷夢. */
  triggered: boolean;
  /** Enemy 長夜月 attacked last (迷夢's main target). */
  lastTarget: number;
  /** Talent deduplication: the attack sequence each unit last triggered on. */
  lossMark: Record<string, number>;
  attackSeq: number;
  /** Motes the last 迷夢 spent (for the SPD buff on the way out). */
  lastSpent: number;
  /** Turn starts left on the Skill's memosprite buff. */
  skillTurns: number;
  /** Technique 願有冷雨落下 pending at battle start. */
  tech: boolean;
  /** 獻予「歲月」之詩: 德謬歌's memosprite-skill level when cast (0 = inactive). */
  poemLv: number;
}

function stateOf(ctx: Ctx, self: number): EvernightState {
  return modState<EvernightState>(ctx, self, EVERNIGHT_KIT_ID);
}

const poemNum = (l: number): number => Math.min(10, Math.max(1, l));
/** 1141524 獻予「歲月」之詩: 迷夢 damage bonus / Skill CRIT DMG share per level. */
const poemDreamDmg = (l: number): number => 0.09 + 0.018 * (poemNum(l) - 1);
const poemSkillCdShare = (l: number): number => 0.06 + 0.012 * (poemNum(l) - 1);

/** 昔漣 獻予「歲月」之詩: 迷夢 damage +, Skill/Ultimate extra 憶質, Skill CRIT DMG share for the battle. */
export function evernightApplyPoem(ctx: Ctx, target: number, poemLv: number, source = -1): void {
  if (!ctx.alive(target)) return;
  const st = stateOf(ctx, target);
  st.poemLv = poemNum(Math.round(poemLv));
  ctx.apply(target, { id: EVERNIGHT_POEM, name: '獻予「歲月」之詩', kind: 'buff', manualTurns: true, durationLabel: '整場生效' }, source);
  ctx.touch(target);
}

function nightOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === NIGHT_KIT_ID && d.master === master) return i;
  }
  return -1;
}

function nightOnField(ctx: Ctx, master: number): number {
  const n = nightOf(ctx, master);
  return n >= 0 && ctx.alive(n) && ctx.unit(n).deployed ? n : -1;
}

/** True while a 長夜月 is alive on the field. */
export function evernightAlive(ctx: Ctx): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).kit.id === EVERNIGHT_KIT_ID && ctx.alive(i)) return true;
  }
  return false;
}

function evernightEidolon(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).kit.id === EVERNIGHT_KIT_ID && ctx.alive(i)) return eid(ctx, i);
  }
  return 0;
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, basic +1; E5: ult +2, talent +2). */
function evernightLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** 憖靈技 level of 「長夜」: base 6, +1 at E5 (`skillLevels.skill` overrides the base). */
function memoSkillLv(ctx: Ctx, master: number, night: number): number {
  const base = ctx.def(night).skillLevels?.skill ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** 憖靈天賦 level of 「長夜」: base 6, +1 at E3 (`skillLevels.talent` overrides the base). */
function memoTalentLv(ctx: Ctx, master: number, night: number): number {
  const base = ctx.def(night).skillLevels?.talent ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** Motes needed for 迷夢，流失，如露 / the control immunity (Talent params[5]). */
function moteThreshold(ctx: Ctx, self: number, char: CharacterData): number {
  return Math.round(sv(char, 'talent', evernightLv(ctx, self, char, 'talent'), 5));
}

/** True while 長夜月 cannot be controlled: 16+ motes or 【至暗之謎】 active. */
function controlImmune(ctx: Ctx, self: number, char: CharacterData): boolean {
  const st = stateOf(ctx, self);
  return st.charges > 0 || st.motes >= moteThreshold(ctx, self, char);
}

/** Gain 【憶質】 (E2: +2 more per gain); at the threshold 「長夜」 acts at once. */
function gainMotes(ctx: Ctx, self: number, char: CharacterData, amount: number): void {
  const st = stateOf(ctx, self);
  st.motes += amount + (eid(ctx, self) >= 2 ? E2_MOTES : 0);
  if (st.motes < moteThreshold(ctx, self, char)) return;
  // 解除並免疫控制類負面狀態.
  for (const s of [...ctx.unit(self).statuses]) if (s.kind === 'control') ctx.removeStatus(self, s.id);
  requestNight(ctx, self);
}

/** 天賦: 若憖靈「長夜」在場，使其立即行動 (100% action advance, once per 迷夢). */
function requestNight(ctx: Ctx, self: number): void {
  const st = stateOf(ctx, self);
  const night = nightOnField(ctx, self);
  if (night < 0 || st.triggered) return;
  st.triggered = true;
  ctx.advance(night, 1);
  ctx.note(`天賦·今夜與我同行：【憶質】${st.motes} 點 → 「長夜」立即行動`);
}

/** 天賦 今夜與我同行: each loss of HP raises both units' CRIT DMG for 2 turns and grants motes. */
function onHpLoss(ctx: Ctx, self: number, char: CharacterData): void {
  const tl = evernightLv(ctx, self, char, 'talent');
  const spec: StatusSpec = { id: TALENT_CD, name: '今夜與我同行', kind: 'buff', stats: { CD: sv(char, 'talent', tl, 1) }, maxStacks: 99, turns: Math.round(sv(char, 'talent', tl, 2)) };
  ctx.apply(self, spec, self);
  const night = nightOnField(ctx, self);
  if (night >= 0) ctx.apply(night, spec, self);
  gainMotes(ctx, self, char, Math.round(sv(char, 'talent', tl, 0)));
}

/** Enter 【至暗之謎】: enemies take more DMG, both units deal more DMG and are control-immune. */
function enterMystery(ctx: Ctx, self: number, char: CharacterData): void {
  const st = stateOf(ctx, self);
  const l = evernightLv(ctx, self, char, 'ult');
  st.charges = Math.round(sv(char, 'ult', l, 1)) + (eid(ctx, self) >= 2 ? E2_CHARGES : 0);
  const dmg: StatusSpec = { id: MYSTERY_DMG, name: '至暗之謎', kind: 'buff', stats: { DMG_P: sv(char, 'ult', l, 2) }, manualTurns: true, durationLabel: '至暗之謎期間' };
  ctx.apply(self, dmg, self);
  const night = nightOnField(ctx, self);
  if (night >= 0) ctx.apply(night, dmg, self);
  for (const t of ctx.enemiesOf(self)) ctx.apply(t, { id: MYSTERY_VULN, name: '至暗之謎', kind: 'debuff', stats: { VULN: sv(char, 'ult', l, 3) }, manualTurns: true, durationLabel: '至暗之謎期間' }, self);
  ctx.apply(self, { id: MYSTERY, name: '至暗之謎', kind: 'buff', manualTurns: true, durationLabel: `${st.charges} 點充能` }, self);
}

/** Leave 【至暗之謎】. */
function exitMystery(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) {
    ctx.removeStatus(i, MYSTERY);
    ctx.removeStatus(i, MYSTERY_VULN);
    ctx.removeStatus(i, MYSTERY_DMG);
  }
}

/** Allied memosprites on the field. */
function alliedMemosprites(ctx: Ctx, self: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side === 'ally' && d.memosprite && ctx.alive(i) && i !== self) out.push(i);
  }
  return out;
}

/** The Skill's buff: every allied memosprite gains CRIT DMG equal to a share of hers (A6 adds a flat share). */
function applySkillBuff(ctx: Ctx, self: number, char: CharacterData): void {
  const l = evernightLv(ctx, self, char, 'skill');
  let remembrancers = 1;
  for (const a of ctx.alliesOf(self)) {
    if (a !== self && getCharacter(ctx.def(a).key.split(':')[0])?.path === 'Remembrance') remembrancers += 1;
  }
  const st = stateOf(ctx, self);
  const cdShare = sv(char, 'skill', l, 0) + (st.poemLv > 0 ? poemSkillCdShare(st.poemLv) : 0);
  const value = (ctx.stats(self).CD ?? 0) * cdShare + A6_PARAMS[Math.min(A6_PARAMS.length - 1, remembrancers - 1)];
  for (const m of alliedMemosprites(ctx, self)) {
    ctx.apply(m, { id: SKILL_CD, name: '白晝悄然離去', kind: 'buff', stats: { CD: value }, manualTurns: true, durationLabel: '長夜月回合開始時遞減' }, self);
  }
  stateOf(ctx, self).skillTurns = 2;
}

/** Remove the Skill's buff everywhere (it has lasted two of her turn starts). */
function clearSkillBuff(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, SKILL_CD);
}

/** A2 天黑黑，月寂寂: casting a skill spends 5% of her current HP to raise both units' CRIT DMG. */
function a2OnSkill(ctx: Ctx, self: number): void {
  ctx.consumeHp(self, ctx.unit(self).hp * A2_PARAMS[1], self);
  const spec: StatusSpec = { id: A2_CD, name: '天黑黑，月寂寂', kind: 'buff', stats: { CD: A2_PARAMS[2] }, turns: A2_PARAMS[3] };
  ctx.apply(self, spec, self);
  const night = nightOnField(ctx, self);
  if (night >= 0) ctx.apply(night, spec, self);
}

/** Summon 「長夜」 (it acts at once when summoned); the talent trigger fires if the motes are already there. */
function summonNight(ctx: Ctx, self: number, char: CharacterData): void {
  const night = nightOf(ctx, self);
  if (night < 0) return;
  if (!ctx.summonMemosprite(night)) return;
  ctx.advance(night, 1);
  if (stateOf(ctx, self).motes >= moteThreshold(ctx, self, char)) requestNight(ctx, self);
}

// ---------------------------------------------------------------------------------------------
// 「長夜」's inherited stats
// ---------------------------------------------------------------------------------------------

/** 「長夜」's panel: the memomaster's out-of-combat panel, 50% of her Max HP, fixed 160 SPD, +35% CRIT Rate (A2). */
function nightStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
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
  out.HP_C = (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', evernightLv(ctx, master, char, 'talent'), 4);
  out.CR = (out.CR ?? 0) + A2_PARAMS[0];
  // E2 聽，沉眠中的囈語: both units' CRIT DMG +40%.
  if (eid(ctx, master) >= 2) out.CD = (out.CD ?? 0) + E2_CD;
  out.AGGRO = NIGHT_TAUNT;
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

function nightStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  const hpBase = (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', evernightLv(ctx, master, char, 'talent'), 4);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    // base.HP is 0; percentage Max HP buffs scale the derived Max HP.
    HP_C: hpBase * (pool.HP_P ?? 0),
  };
}

// ---------------------------------------------------------------------------------------------
// Team auras (attached by team.ts)
// ---------------------------------------------------------------------------------------------

/** E1 / E4 for every allied memosprite: bonus DMG by enemy count and Weakness Break Efficiency. */
export function evernightMemospriteAura(): Module {
  return {
    id: 'aura:1413memo',
    name: '長夜月·今夜與我同行',
    stats: (ctx, self) => {
      const e = evernightEidolon(ctx);
      if (!evernightAlive(ctx) || e < 4) return undefined;
      return { BREAK_EFF: E4_BE + (ctx.def(self).kit.id === NIGHT_KIT_ID ? E4_NIGHT_BE : 0) };
    },
    modifyHit: (ctx, self, mods, target) => {
      if (!ctx.isEnemy(target) || evernightEidolon(ctx) < 1) return;
      const n = ctx.enemiesOf(self).length;
      mods.finalDmg += (n >= 4 ? E1_MULTS[0] : n === 3 ? E1_MULTS[1] : n === 2 ? E1_MULTS[2] : E1_MULTS[3]) - 1;
    },
  };
}

/** E6 就這樣，一直: all allies gain 20% all-type RES PEN while 長夜月 is on the field. */
export function evernightAllyAura(): Module {
  return {
    id: 'aura:1413e6',
    name: '長夜月·就這樣，一直',
    stats: (ctx) => (evernightAlive(ctx) ? { RES_PEN: E6_RES_PEN } : undefined),
  };
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/** 迷夢，流失，如露: spend every mote (and all HP) for a big hit; 「長夜」 disappears. */
function castDream(ctx: Ctx, master: number, night: number): void {
  if (!ctx.alive(master) || !ctx.unit(night).alive) return;
  const st = stateOf(ctx, master);
  const row = DREAM[memoSkillLv(ctx, master, night) - 1];
  if (st.motes < row[2]) return;
  const name = '迷夢，流失，如露';
  const foes = ctx.enemiesOf(night);
  // Every mote held right now is spent by this cast.
  const spent = st.motes;
  // 主目標: the enemy 長夜月 attacked last (else the first enemy).
  const mainTarget = st.lastTarget >= 0 && foes.includes(st.lastTarget) ? st.lastTarget : foes[0];
  const poemDmg = st.poemLv > 0 ? poemDreamDmg(st.poemLv) : 0;
  for (const t of foes) {
    if (!ctx.alive(t)) continue;
    const main = t === mainTarget;
    ctx.attack(night, t, { element: 'Ice', kind: 'fua', scaling: { HP: (main ? row[0] : row[1]) * spent }, toughness: DREAM_TOUGHNESS / Math.max(1, foes.length), ...(poemDmg > 0 ? { dmgBoost: poemDmg } : {}), name: main ? `${name}·主目標` : `${name}·其他` }, 'fua', name);
  }
  st.lastSpent = spent;
  // 施放後，消耗全部【憶質】 (motes gained by the cast itself, e.g. A4, are kept; E6 returns 30% of the spent ones).
  st.motes = Math.max(0, st.motes - spent) + (eid(ctx, master) >= 6 ? Math.round(spent * E6_MOTES_BACK) : 0);
  ctx.emit({ type: 'memospriteSkill', unit: night, master, targets: foes, allyTargeted: false });
  st.triggered = false;
  // 【至暗之謎】的充能：「長夜」施放後消耗 1 點.
  st.charges = Math.max(0, st.charges - 1);
  // A2: 憖靈「長夜」施放迷夢後，為我方恢復 1 個戰技點.
  ctx.changeSp(1, master);
  ctx.gainEnergy(master, DREAM_ENERGY, `憖靈技·${name}`);
  // 施放後，消耗全部【憶質】和生命值，並使「長夜」消失.
  ctx.dismissMemosprite(night);
}

export function evernightNightDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Ice';

  /** 追憶，蹁躚，如雨: single hit on 長夜月's last target, stronger with every 4 motes. */
  const recall: Ability = {
    id: 'recall',
    kind: 'fua',
    name: '追憶，蹁躚，如雨',
    sp: 0,
    energy: 0,
    use: (ctx, night) => {
      const master = ctx.def(night).master ?? -1;
      if (master < 0 || !ctx.alive(master) || !ctx.unit(night).alive) return;
      const st = stateOf(ctx, master);
      const row = RECALL[memoSkillLv(ctx, master, night) - 1];
      const foes = ctx.enemiesOf(night);
      const t = st.lastTarget >= 0 && foes.includes(st.lastTarget) ? st.lastTarget : foes[0];
      if (t === undefined) return;
      const extra = Math.floor(st.motes / row[2]) * row[1];
      ctx.attack(night, t, { element: el, kind: 'fua', scaling: { HP: row[0] + extra }, toughness: 10, name: '追憶，蹁躚，如雨' }, 'fua', '追憶，蹁躚，如雨');
      ctx.emit({ type: 'memospriteSkill', unit: night, master, targets: [t], allyTargeted: false });
      gainMotes(ctx, master, char, row[3]);
      ctx.gainEnergy(master, RECALL_ENERGY, '憖靈技·追憶，蹁躚，如雨');
    },
  };

  const dream: Ability = {
    id: 'dream',
    kind: 'fua',
    name: '迷夢，流失，如露',
    sp: 0,
    energy: 0,
    use: (ctx, night) => castDream(ctx, ctx.def(night).master ?? -1, night),
  };

  const canDream = (ctx: Ctx, night: number): boolean => {
    const master = ctx.def(night).master ?? -1;
    return master >= 0 && !ctx.unit(master).statuses.some((s) => s.control === 'frozen' || s.control === 'stun') && stateOf(ctx, master).motes >= DREAM[memoSkillLv(ctx, master, night) - 1][2];
  };

  const kit: Kit = {
    id: NIGHT_KIT_ID,
    name: '長夜',
    stats: (ctx, self) => nightStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => nightStatsFrom(ctx, self, pool, char),
    // 孤獨，浮游，漆黑: 「長夜」免疫控制類負面狀態.
    immune: (_ctx, _self, spec) => spec.kind === 'control',
    // 孤獨，浮游，漆黑: 「長夜」在場時，長夜月和「長夜」造成的傷害提高.
    modifyHit: (ctx, self, mods, target) => {
      if (!ctx.isEnemy(target)) return;
      const master = ctx.def(self).master ?? -1;
      if (master >= 0) mods.dmgBoost += NIGHT_TALENT[memoTalentLv(ctx, master, self) - 1];
    },
    abilities: { recall, dream },
    options: (ctx, self) => [{ ability: canDream(ctx, self) ? 'dream' : 'recall', targets: [] }],
    decide: (ctx, self) => ({ ability: canDream(ctx, self) ? 'dream' : 'recall', targets: [] }),
  };

  return {
    key: `${NIGHT_KIT_ID}:${masterIndex}`,
    name: '長夜',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: HP is half of 長夜月's Max HP (stats hook), SPD is the fixed 160.
    base: { HP: 0, ATK: 0, DEF: 0, SPD: sv(char, 'talent', 1, 3) },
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
// 長夜月
// ---------------------------------------------------------------------------------------------

export function evernightKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';

  /** 從此歲月朦朧: Ice DMG equal to #1[i]% of her Max HP to one enemy. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      stateOf(ctx, self).lastTarget = t;
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', evernightLv(ctx, self, char, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
      a2OnSkill(ctx, self);
    },
  };

  /** 白晝悄然離去: 10% of her current HP; summon (or heal) 「長夜」, buff the memosprites, gain motes. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: SKILL_ENERGY,
    sp: -1,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const l = evernightLv(ctx, self, char, 'skill');
      // 消耗長夜月當前 10% 的生命值.
      ctx.consumeHp(self, ctx.unit(self).hp * sv(char, 'skill', l, 5), self);
      const night = nightOnField(ctx, self);
      if (night >= 0) {
        // 若憖靈「長夜」已在場，為其回復等同於其生命上限 50% 的生命值.
        ctx.heal(self, night, {}, ctx.unit(night).maxHp * sv(char, 'skill', l, 3));
      } else {
        summonNight(ctx, self, char);
      }
      applySkillBuff(ctx, self, char);
      // 施放時，獲得 2 點【憶質】，若處於【至暗之謎】狀態，額外獲得 12 點.
      gainMotes(ctx, self, char, Math.round(sv(char, 'skill', l, 1)) + (st.charges > 0 ? Math.round(sv(char, 'skill', l, 4)) : 0));
      a2OnSkill(ctx, self);
      // 獻予「歲月」之詩: 施放戰技後額外獲得 1 點【憶質】.
      if (st.poemLv > 0) gainMotes(ctx, self, char, EVERNIGHT_POEM_MOTES);
    },
  };

  /** 晚安——全世界無眠: summon 「長夜」, it attacks every enemy, enter 【至暗之謎】. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      summonNight(ctx, self, char);
      const night = nightOnField(ctx, self);
      const foes = ctx.enemiesOf(self);
      if (night >= 0 && foes.length) {
        ctx.attack(night, foes, { element: el, kind: 'ult', scaling: { HP: sv(char, 'ult', evernightLv(ctx, self, char, 'ult'), 0) }, toughness: char.skills.ult?.toughness ?? 30, name: '晚安——全世界無眠' }, 'ult', '晚安——全世界無眠');
      }
      enterMystery(ctx, self, char);
      a2OnSkill(ctx, self);
      // 獻予「歲月」之詩: 施放終結技後額外獲得 1 點【憶質】.
      if (stateOf(ctx, self).poemLv > 0) gainMotes(ctx, self, char, EVERNIGHT_POEM_MOTES);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·願有冷雨落下：下一場戰鬥開始時獲得戰技的憖靈暴傷提高效果與 1 點【憶質】');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): EvernightState => ({ motes: 0, charges: 0, triggered: false, lastTarget: -1, lossMark: {}, attackSeq: 0, lastSpent: 0, skillTurns: 0, tech: false, poemLv: 0 }),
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
      // Auto policy: keep 「長夜」 out through the Skill whenever it is missing (or SP is plentiful).
      if (ctx.st.sp >= 1 && (nightOnField(ctx, self) < 0 || ctx.st.sp >= 4)) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A2 天黑黑，月寂寂: CRIT Rate +35%; E2: CRIT DMG +40%.
    stats: (ctx, self): Stats => ({ CR: A2_PARAMS[0], ...(eid(ctx, self) >= 2 ? { CD: E2_CD } : {}) }),
    // 16+ motes or 【至暗之謎】: immune to control.
    immune: (ctx, self, spec) => spec.kind === 'control' && controlImmune(ctx, self, char),
    // 孤獨，浮游，漆黑: 「長夜」在場時，長夜月造成的傷害提高（與「長夜」自身的份相同）.
    modifyHit: (ctx, self, mods, target) => {
      if (!ctx.isEnemy(target)) return;
      const night = nightOnField(ctx, self);
      if (night >= 0) mods.dmgBoost += NIGHT_TALENT[memoTalentLv(ctx, self, night) - 1];
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart':
          // A4 燭火起，燭火熄: 戰鬥開始時，恢復 70 點能量並獲得 1 點【憶質】.
          ctx.restoreEnergy(self, A4_PARAMS[1], '行跡·燭火起，燭火熄');
          gainMotes(ctx, self, char, A4_PARAMS[2]);
          // 天賦: 進入戰鬥時召喚憖靈「長夜」.
          summonNight(ctx, self, char);
          if (st.tech) {
            st.tech = false;
            applySkillBuff(ctx, self, char);
            gainMotes(ctx, self, char, TECHNIQUE_MOTES);
          }
          break;
        case 'waveStart': {
          // 【至暗之謎】: new wave enemies also take +VULN while the state is active.
          if (ctx.alive(self) && ctx.status(self, MYSTERY)) {
            const vuln = sv(char, 'ult', evernightLv(ctx, self, char, 'ult'), 3);
            for (const t of ctx.enemiesOf(self)) {
              if (ctx.alive(t)) ctx.apply(t, { id: MYSTERY_VULN, name: '至暗之謎', kind: 'debuff', stats: { VULN: vuln }, manualTurns: true, durationLabel: '至暗之謎期間' }, self);
            }
          }
          break;
        }
        case 'enemyEnter': {
          if (ctx.alive(self) && ctx.status(self, MYSTERY) && ctx.isEnemy(event.unit) && ctx.alive(event.unit)) {
            const vuln = sv(char, 'ult', evernightLv(ctx, self, char, 'ult'), 3);
            ctx.apply(event.unit, { id: MYSTERY_VULN, name: '至暗之謎', kind: 'debuff', stats: { VULN: vuln }, manualTurns: true, durationLabel: '至暗之謎期間' }, self);
          }
          break;
        }
        case 'turnStart':
          if (event.unit === self) {
            // 加速效果無法疊加，長夜月下個回合開始時移除.
            ctx.removeStatus(self, EXIT_SPD);
            if (st.skillTurns > 0) {
              st.skillTurns -= 1;
              if (st.skillTurns <= 0) clearSkillBuff(ctx);
            }
            // 長夜月回合開始時，若無剩餘充能，退出【至暗之謎】狀態.
            if (st.charges <= 0 && ctx.status(self, MYSTERY)) exitMystery(ctx);
          }
          break;
        case 'afterAttack':
          st.attackSeq += 1;
          break;
        case 'hpLoss': {
          const night = nightOf(ctx, self);
          if (event.unit !== self && event.unit !== night) break;
          // 該效果每個目標每次受到攻擊最多觸發 1 次.
          const key = String(event.unit);
          if (st.lossMark[key] === st.attackSeq) break;
          st.lossMark[key] = st.attackSeq;
          onHpLoss(ctx, self, char);
          break;
        }
        case 'abilityStart':
          // A new ability is a new "attack" for the talent's once-per-attack rule.
          st.attackSeq += 1;
          // A4: 長夜月施放技能時，恢復 5 點能量並獲得 1 點【憶質】.
          if (event.unit === self && event.kind !== 'technique') {
            ctx.restoreEnergy(self, A4_PARAMS[3], '行跡·燭火起，燭火熄');
            gainMotes(ctx, self, char, A4_PARAMS[0]);
          }
          break;
        case 'memospriteSkill':
          // A4: 我方憖靈（含「長夜」）施放技能時.
          if (ctx.def(event.unit).side === 'ally') {
            ctx.restoreEnergy(self, A4_PARAMS[3], '行跡·燭火起，燭火熄');
            gainMotes(ctx, self, char, A4_PARAMS[0]);
          }
          break;
        case 'memospriteDisappear': {
          if (event.unit !== nightOf(ctx, self)) break;
          st.triggered = false;
          if (!ctx.alive(self)) break;
          // 與你，再見，無期: 消失時速度提高 10%（因迷夢消失時，每消耗 1 點【憶質】額外 +1%，最多 40 點）.
          const spd = EXIT_PARAMS[0] + Math.min(EXIT_PARAMS[2], st.lastSpent) * EXIT_PARAMS[1];
          st.lastSpent = 0;
          ctx.apply(self, { id: EXIT_SPD, name: '與你，再見，無期', kind: 'buff', stats: { SPD_P: spd }, manualTurns: true, durationLabel: '長夜月下個回合開始時移除' }, self);
          break;
        }
        case 'unitDown':
          if (event.unit === self) exitMystery(ctx);
          break;
        default:
          break;
      }
    },
  };
}
