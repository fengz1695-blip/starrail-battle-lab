import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats, UnitDef } from '../../engine/src/index.ts';
import { addStats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 知更鳥•晴歌 Robin • Summeretto (1512, Remembrance, Wind) and her three memosprites (憖靈)
 * 「晴空樂手」貝茜 / 啾米 / 派丁.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community tables for everything the generated data lacks: the memosprite
 * skill 嘰嘰啾啾四重奏 (1151201) and the memosprite talents 撲翅雀躍的和聲 / 貼近海的心跳 / 乘上夏夜晚風
 * (1151203, 1151205, 1151206) in `.cache/raw/mar7th/index_min/cht/character_skills.json`; the bonus-ability
 * parameters come from the skill tree (1512101–1512103) and the technique 我們自成旋律 from the Bilibili Wiki
 * (`.cache/out/robinQingge-bili.txt`). The Technique's numbers are not in any table: 20% advance, 6 氣氛 and
 * +30% DMG for 2 turns are the wiki's values.
 *
 * How it plays out:
 *   - 【氣氛值】 is a kit meter (not Energy; cap 50, 70 with E2). It rises when an ally attacks (+1), the first
 *     time per turn an ally provides healing or a shield (+1), the Skill on an existing 晴空樂手 (+6) and a
 *     【特邀嘉賓】 holder's attacks (+2).
 *   - The Skill summons 貝茜; while 貝茜 is on the field 氣氛 ≥ 6 summons 啾米 and ≥ 12 summons 派丁 at once.
 *     With all three on stage the team enters 【Fever】: control debuffs are cleansed, a field makes allies
 *     ignore DEF (10–15% + 氣氛×0.5%), enemies take more DMG by member count (4–11.2% / 6–16.8% / 8–22.4% with
 *     1 / 2 / 3 「晴空樂手」), 知更鳥•晴歌 and the 「晴空樂手」 deal more DMG (30% + 氣氛 per point), the three
 *     「晴空樂手」 and a 140-SPD countdown appear on the action bar and 知更鳥•晴歌 does not enter her own turns.
 *   - Each 「晴空樂手」 casts 嘰嘰啾啾四重奏 (75–150%–210% of its Max HP to all enemies, Lv1–10) on its turn start.
 *     The countdown takes 50% of the current 氣氛 (at least 12) at its turn start; at 0 氣氛 all three
 *     disappear and Fever ends.
 *   - The Ultimate advances another ally 100% and restores 12–20% of their max Energy, then marks them 【特邀嘉賓】.
 */

/** The three 晴空樂手 units (all share the kit behaviour). */
export const ROBIN_SUMMER_MEMO_KINDS = ['bessie', 'jumi', 'paddy'] as const;
export type RobinSummerMemoKind = (typeof ROBIN_SUMMER_MEMO_KINDS)[number];
export const ROBIN_SUMMER_MEMO_IDS: Record<RobinSummerMemoKind, string> = {
  bessie: 'robinSummer-bessie',
  jumi: 'robinSummer-jumi',
  paddy: 'robinSummer-paddy',
};
export const ROBIN_SUMMER_MEMO_NAMES: Record<RobinSummerMemoKind, string> = { bessie: '晴空樂手•貝茜', jumi: '晴空樂手•啾米', paddy: '晴空樂手•派丁' };
/** Kit id of the Fever countdown unit. */
export const ROBIN_SUMMER_COUNTDOWN_ID = 'robinSummer-countdown';

const ROBIN_SUMMER_KIT_ID = 'char:1512';
const TECHNIQUE_NAME = '我們自成旋律';
const MEMO_BASE_LEVEL = 6;

/** Status ids. */
const FIELD = 'robinSummer:field';
const FEVER_VULN = 'robinSummer:feverVuln';
const FEVER_DMG = 'robinSummer:feverDmg';
const GUEST = 'robinSummer:guest';
const A1_ATK = 'robinSummer:a1atk';
const A1_CD = 'robinSummer:a1cd';
const E2_ALLRES = 'robinSummer:e2res';
const TECH_DMG = 'robinSummer:techDmg';

// ---------------------------------------------------------------------------------------------
// Raw tables
// ---------------------------------------------------------------------------------------------

/** 1151201 嘰嘰啾啾四重奏 (Memosprite Skill), levels 1–10: Max HP% to all enemies. */
const MEMO_SKILL: number[] = [0.75, 0.9, 1.05, 1.2, 1.35, 1.5, 1.65, 1.8, 1.95, 2.1];
/**
 * 1151203 撲翅雀躍的和聲 (Memosprite Talent), levels 1–10: [DMG base, DMG per 氣氛 point,
 * enemy vulnerability for 1 / 2 / 3 晴空樂手 (params[2..4]), min 氣氛 deducted, 0, 0, countdown SPD, fraction deducted].
 */
const MEMO_TALENT: number[][] = [
  [0.3, 0.01, 0.04, 0.06, 0.08, 12, 0, 0, 140, 0.5],
  [0.36, 0.012, 0.048, 0.072, 0.096, 12, 0, 0, 140, 0.5],
  [0.42, 0.014, 0.056, 0.084, 0.112, 12, 0, 0, 140, 0.5],
  [0.48, 0.016, 0.064, 0.096, 0.128, 12, 0, 0, 140, 0.5],
  [0.54, 0.018, 0.072, 0.108, 0.144, 12, 0, 0, 140, 0.5],
  [0.6, 0.02, 0.08, 0.12, 0.16, 12, 0, 0, 140, 0.5],
  [0.66, 0.022, 0.088, 0.132, 0.176, 12, 0, 0, 140, 0.5],
  [0.72, 0.024, 0.096, 0.144, 0.192, 12, 0, 0, 140, 0.5],
  [0.78, 0.026, 0.104, 0.156, 0.208, 12, 0, 0, 140, 0.5],
  [0.84, 0.028, 0.112, 0.168, 0.224, 12, 0, 0, 140, 0.5],
];
/** 1151205 貼近海的心跳: Energy restored to 知更鳥•晴歌 when a 晴空樂手 is summoned (20 at every level). */
const MEMO_SUMMON_ENERGY = 20;
/** 1151206 乘上夏夜晚風: 知更鳥•晴歌's action advance when a 晴空樂手 disappears (0.5 at every level). */
const MEMO_DISAPPEAR_ADVANCE = 0.5;
/** 1151201 Energy (to the memomaster) and toughness from the wiki headers. */
const MEMO_SKILL_ENERGY = 20;
const MEMO_SKILL_TOUGHNESS = 10;
/** 1512101 偏離和弦 (A1): [Max HP% ATK, per-氣氛 ATK%, CD base, per-氣氛 CD%, turns]. */
const A1_PARAMS: number[] = [0.16, 0.004, 0.4, 0.015, 2];
/** 1512102 即興藍調 (A2): [rhythm gained (cap 12), Energy restored, cap]. */
const A2_PARAMS: number[] = [12, 3, 12];
/** 1512103 重構諧樂 (A3): CRIT Rate for 知更鳥•晴歌 and 晴空樂手. */
const A3_CR = 0.5;
/** Technique 我們自成旋律: [advance, 氣氛 gained, DMG%, turns]. */
const TECHNIQUE_PARAMS: number[] = [0.2, 6, 0.3, 2];
/** 1151203 撲翅雀躍的和聲 params[8]: countdown SPD; params[9]: fraction of 氣氛 deducted at its turn start. */
const COUNTDOWN_SPD = 140;
/** Eidolon constants. */
const E1_TRUE_BASE = 0.11;
const E1_ATMO_FACTOR = 0.001;
const E2_RES_PEN = 0.18;
const E2_CAP_BONUS = 20;
const E2_SKILL_BONUS = 2;
const E4_ATMO = 12;
const E4_SPD = 0.2;
const E4_SPD_PER_ATMO = 0.005;
const E6_SKILL_FACTOR = 2;
const E6_ENERGY = 140;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface RobinSummerState {
  /** 氣氛值 (cap 50, +20 with E2). */
  atmo: number;
  /** 【Fever】 is active. */
  fever: boolean;
  /** A2 即興藍調: 【律動】 stacks (max 12). */
  rhythm: number;
  /** `turnSeq` of the last 氣氛 gain (first-in-turn rules). */
  atmoTurn: number;
  /** `turnSeq` of the last heal / shield support point. */
  supportTurn: number;
  /** E1: recorded non-true damage dealt by allies. */
  record: number;
  /** E6: the first-Fever Energy restore is spent. */
  e6FeverDone: boolean;
  /** E6: the Ultimate cast stored during the current Fever. */
  e6Store: boolean;
  /** Technique 我們自成旋律 pending at battle start. */
  tech: boolean;
  /** Battle start handled once. */
  started: boolean;
}

interface MemoState {
  /** Initial SPD: 180% of 知更鳥•晴歌's SPD at summon time. */
  baseSpd: number;
}

interface CountdownState {
  active: boolean;
}

/** Re-entrancy guards kept outside the cloned battle state. */
let syncing = false;
let recording = false;
let feverBusy = false;

function stateOf(ctx: Ctx, master: number): RobinSummerState {
  return modState<RobinSummerState>(ctx, master, ROBIN_SUMMER_KIT_ID);
}

/** Index of one 晴空樂手 owned by `master`, or -1. */
function memoIdx(ctx: Ctx, master: number, which: RobinSummerMemoKind): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === ROBIN_SUMMER_MEMO_IDS[which] && d.master === master) return i;
  }
  return -1;
}

/** Index of an on-field 晴空樂手 of the given kind, or -1. */
function memoOnField(ctx: Ctx, master: number, which: RobinSummerMemoKind): number {
  const i = memoIdx(ctx, master, which);
  return i >= 0 && ctx.alive(i) && ctx.unit(i).deployed ? i : -1;
}

/** True for any of the three 晴空樂手 kit ids. */
function isOwnMemo(ctx: Ctx, i: number): boolean {
  const id = ctx.def(i).kit.id;
  return id === ROBIN_SUMMER_MEMO_IDS.bessie || id === ROBIN_SUMMER_MEMO_IDS.jumi || id === ROBIN_SUMMER_MEMO_IDS.paddy;
}

function countdownIdx(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === ROBIN_SUMMER_COUNTDOWN_ID && d.master === master) return i;
  }
  return -1;
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, talent +2; E5: ult +2, basic +1). */
function rslLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 3 ? 2 : 0));
}

/** 憖靈技 level of 晴空樂手: base 6, +1 at E5 (`skillLevels.skill` overrides the base). */
function memoSKillLv(ctx: Ctx, master: number, memo: number): number {
  return Math.min(10, (ctx.def(memo).skillLevels?.skill ?? MEMO_BASE_LEVEL) + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** 憖靈天賦 level of 晴空樂手: base 6, +1 at E3 (`skillLevels.talent` overrides the base). */
function memoTalentLv(ctx: Ctx, master: number, memo: number): number {
  return Math.min(10, (ctx.def(memo).skillLevels?.talent ?? MEMO_BASE_LEVEL) + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** 氣氛值 cap: talent params[4] (50) + E2 (+20). */
function atmoCap(ctx: Ctx, master: number, char: CharacterData): number {
  const tl = rslLv(ctx, master, char, 'talent');
  return Math.round(sv(char, 'talent', tl, 4)) + (eid(ctx, master) >= 2 ? E2_CAP_BONUS : 0);
}

/** Fever DMG bonus / enemy vulnerability numbers from the memosprite talent of any owned 晴空樂手. */
function memoTalentRow(ctx: Ctx, master: number): number[] {
  let lv = Math.min(10, MEMO_BASE_LEVEL + (eid(ctx, master) >= 3 ? 1 : 0));
  for (const k of ROBIN_SUMMER_MEMO_KINDS) {
    const i = memoIdx(ctx, master, k);
    if (i >= 0) { lv = memoTalentLv(ctx, master, i); break; }
  }
  return MEMO_TALENT[lv - 1];
}

/** Set, refresh or clear a manual status carrying `stats` (never ticks on its own). */
function syncStatus(ctx: Ctx, target: number, id: string, name: string, kind: 'buff' | 'debuff', want: boolean, stats: Stats, master: number, label: string): void {
  const inst = ctx.status(target, id);
  if (want) {
    if (inst) {
      let diff = false;
      for (const k of Object.keys(stats) as Array<keyof Stats>) {
        if (Math.abs((inst.stats?.[k] ?? 0) - (stats[k] ?? 0)) > 1e-12) { diff = true; break; }
      }
      if (diff) { inst.stats = { ...stats }; ctx.touch(target); }
    } else {
      ctx.apply(target, { id, name, kind, stats: { ...stats }, manualTurns: true, durationLabel: label }, master);
    }
  } else if (inst) {
    ctx.removeStatus(target, id);
  }
}

/**
 * Fever statuses: ally DEF ignore (field), Fever DMG bonus on 知更鳥•晴歌 / 晴空樂手 and the enemies'
 * vulnerability by the number of on-field 晴空樂手 (params[2..4]: 1 / 2 / 3 members, 4–22.4% at Lv1–10).
 */
function syncFever(ctx: Ctx, master: number, char: CharacterData): void {
  if (syncing) return;
  syncing = true;
  try {
    const st = stateOf(ctx, master);
    const active = st.fever && ctx.alive(master);
    let members = 0;
    for (const k of ROBIN_SUMMER_MEMO_KINDS) if (memoOnField(ctx, master, k) >= 0) members += 1;
    const row = memoTalentRow(ctx, master);
    const tl = rslLv(ctx, master, char, 'talent');
    const defBase = sv(char, 'talent', tl, 7);
    const defPer = sv(char, 'talent', tl, 8);
    const dmgBonus = row[0] + st.atmo * row[1];
    const vuln = members <= 0 ? 0 : row[Math.min(4, 2 + members - 1)];
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      const alive = ctx.alive(i);
      if (d.side === 'ally') {
        syncStatus(ctx, i, FIELD, 'Fever 結界', 'buff', active && alive, { DEF_PEN: defBase + st.atmo * defPer }, master, 'Fever 結界');
        const isSinger = i === master || isOwnMemo(ctx, i);
        syncStatus(ctx, i, FEVER_DMG, 'Fever', 'buff', active && alive && isSinger, { DMG_P: dmgBonus }, master, 'Fever');
      } else if (alive) {
        syncStatus(ctx, i, FEVER_VULN, '晴空樂手', 'debuff', active && members > 0, { VULN: vuln }, master, '晴空樂手');
      } else {
        ctx.removeStatus(i, FEVER_VULN);
      }
    }
  } finally {
    syncing = false;
  }
}

/** Clear every Fever-bound status once the state ends or 知更鳥•晴歌 falls. */
function clearFeverStatuses(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) {
    ctx.removeStatus(i, FIELD);
    ctx.removeStatus(i, FEVER_DMG);
    ctx.removeStatus(i, FEVER_VULN);
  }
}

/** Summon one 晴空樂手 (no-op when it is already on the field). */
function summonMemo(ctx: Ctx, master: number, which: RobinSummerMemoKind): boolean {
  const idx = memoIdx(ctx, master, which);
  if (idx < 0) return false;
  if (ctx.alive(idx) && ctx.unit(idx).deployed) return false;
  return ctx.summonMemosprite(idx);
}

/** Enter 【Fever】 once all three 晴空樂手 are on the field. */
function enterFever(ctx: Ctx, master: number, char: CharacterData): void {
  const st = stateOf(ctx, master);
  if (feverBusy || st.fever || !ctx.alive(master)) return;
  for (const k of ROBIN_SUMMER_MEMO_KINDS) if (memoOnField(ctx, master, k) < 0) return;
  feverBusy = true;
  try {
    st.fever = true;
    st.e6Store = false;
    if (eid(ctx, master) >= 4) st.atmo = Math.min(atmoCap(ctx, master, char), st.atmo + E4_ATMO);
    const cleanse = (u: number): void => {
      if (!ctx.alive(u)) return;
      for (const s of [...ctx.unit(u).statuses]) if (s.kind === 'control') ctx.removeStatus(u, s.id);
    };
    cleanse(master);
    for (const k of ROBIN_SUMMER_MEMO_KINDS) {
      const m = memoOnField(ctx, master, k);
      if (m < 0) continue;
      cleanse(m);
      const mk = modState<MemoState>(ctx, m, ROBIN_SUMMER_MEMO_IDS[k]);
      if (!mk.baseSpd) mk.baseSpd = (ctx.stats(master).SPD ?? 0) * sv(char, 'talent', rslLv(ctx, master, char, 'talent'), 1);
      ctx.touch(m);
      const spd = ctx.stats(m).SPD ?? 0;
      ctx.unit(m).av = spd > 0 ? ctx.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
    }
    const cd = countdownIdx(ctx, master);
    if (cd >= 0) {
      modState<CountdownState>(ctx, cd, ROBIN_SUMMER_COUNTDOWN_ID).active = true;
      ctx.touch(cd);
      ctx.unit(cd).av = ctx.rules.cycleAv / COUNTDOWN_SPD;
    }
    ctx.touch(master);
    syncFever(ctx, master, char);
    if (eid(ctx, master) >= 6 && !st.e6FeverDone) {
      st.e6FeverDone = true;
      ctx.restoreEnergy(master, E6_ENERGY, '星魂6·唱一首未命名的歌');
    }
    ctx.note(`${char.name} 進入【Fever】`);
  } finally {
    feverBusy = false;
  }
}

/** Leave 【Fever】: 氣氛 resets, every 晴空樂手 disappears and the countdown stops. */
function exitFever(ctx: Ctx, master: number, char: CharacterData): void {
  const st = stateOf(ctx, master);
  if (!st.fever) return;
  st.fever = false;
  st.atmo = 0;
  st.e6Store = false;
  for (const k of [...ROBIN_SUMMER_MEMO_KINDS].reverse()) {
    const m = memoOnField(ctx, master, k);
    if (m >= 0) ctx.dismissMemosprite(m);
  }
  const cd = countdownIdx(ctx, master);
  if (cd >= 0) {
    modState<CountdownState>(ctx, cd, ROBIN_SUMMER_COUNTDOWN_ID).active = false;
    ctx.touch(cd);
    if (ctx.st.current !== cd) ctx.unit(cd).av = Number.POSITIVE_INFINITY;
  }
  clearFeverStatuses(ctx);
  ctx.touch(master);
  ctx.note(`${char.name} 的【Fever】結束`);
}

/** Threshold summons and Fever entry after 氣氛 or the field changed. */
function refresh(ctx: Ctx, master: number, char: CharacterData): void {
  if (feverBusy || !ctx.alive(master)) return;
  const st = stateOf(ctx, master);
  if (!st.fever) {
    if (memoOnField(ctx, master, 'bessie') >= 0) {
      const tl = rslLv(ctx, master, char, 'talent');
      if (st.atmo >= Math.round(sv(char, 'talent', tl, 5)) && memoOnField(ctx, master, 'jumi') < 0) summonMemo(ctx, master, 'jumi');
      if (st.atmo >= Math.round(sv(char, 'talent', tl, 6)) && memoOnField(ctx, master, 'paddy') < 0) summonMemo(ctx, master, 'paddy');
    }
    let all = true;
    for (const k of ROBIN_SUMMER_MEMO_KINDS) if (memoOnField(ctx, master, k) < 0) all = false;
    if (all) enterFever(ctx, master, char);
  }
  if (!feverBusy) syncFever(ctx, master, char);
}

/** Gain 氣氛值 (capped); applies the first-in-turn rules, A1's buff and the summon thresholds. */
function gainAtmo(ctx: Ctx, master: number, char: CharacterData, amount: number, sourceUnit = -1, viaSkill = false): void {
  if (amount <= 0 || !ctx.alive(master)) return;
  const st = stateOf(ctx, master);
  const firstInTurn = st.atmoTurn !== ctx.st.turnSeq;
  let add = amount;
  if (firstInTurn && viaSkill && eid(ctx, master) >= 2) add += E2_SKILL_BONUS;
  st.atmo = Math.min(atmoCap(ctx, master, char), st.atmo + add);
  if (firstInTurn) {
    st.atmoTurn = ctx.st.turnSeq;
    // A2 即興藍調: first 氣氛 gain of the turn consumes one 【律動】 for a fixed 3 Energy.
    if (st.rhythm > 0) {
      st.rhythm -= 1;
      ctx.restoreEnergy(master, A2_PARAMS[1], '行跡·即興藍調');
    }
  }
  // A1 偏離和弦: the ally that gave 氣氛 gets an ATK (Max HP share) or CRIT DMG buff for 2 turns.
  if (sourceUnit >= 0 && sourceUnit !== master && ctx.alive(sourceUnit) && ctx.def(sourceUnit).side === 'ally') {
    const stronger = (ctx.stats(sourceUnit).ATK ?? 0) > (ctx.stats(master).ATK ?? 0);
    if (stronger) {
      ctx.apply(sourceUnit, { id: A1_ATK, name: '偏離和弦', kind: 'buff', stats: { ATK_C: ctx.unit(master).maxHp * (A1_PARAMS[0] + st.atmo * A1_PARAMS[1]) }, turns: A1_PARAMS[4] }, master);
    } else {
      ctx.apply(sourceUnit, { id: A1_CD, name: '偏離和弦', kind: 'buff', stats: { CD: A1_PARAMS[2] + st.atmo * A1_PARAMS[3] }, turns: A1_PARAMS[4] }, master);
    }
  }
  refresh(ctx, master, char);
}

/** A2 即興藍調: receiving a teammate's heal or shield refills 【律動】 to its cap. */
function restoreRhythm(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  st.rhythm = Math.min(A2_PARAMS[2], Math.max(st.rhythm, A2_PARAMS[0]));
  ctx.touch(master);
}

/** A teammate's heal/shield first in the turn grants 1 氣氛. */
function onSupport(ctx: Ctx, master: number, char: CharacterData, source: number, target: number): void {
  const st = stateOf(ctx, master);
  if (ctx.def(source).side !== 'ally') return;
  // A2: 知更鳥•晴歌 or a 晴空樂手 receiving a teammate's heal / shield.
  if (target === master || isOwnMemo(ctx, target)) restoreRhythm(ctx, master);
  if (st.supportTurn === ctx.st.turnSeq) return;
  st.supportTurn = ctx.st.turnSeq;
  gainAtmo(ctx, master, char, 1, source);
}

// ---------------------------------------------------------------------------------------------
// 晴空樂手's inherited stats and kit
// ---------------------------------------------------------------------------------------------

/** 晴空樂手's panel: the memomaster's out-of-combat panel, Max HP = 70% of hers, SPD = 180% of hers in Fever. */
function memoStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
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
  const tl = rslLv(ctx, master, char, 'talent');
  out.HP_C = (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', tl, 0);
  const st = stateOf(ctx, master);
  const mk = modState<MemoState>(ctx, self, ctx.def(self).kit.id);
  let spd = st.fever && mk.baseSpd > 0 ? mk.baseSpd : 0;
  if (spd > 0 && eid(ctx, master) >= 4) spd *= 1 + E4_SPD + st.atmo * E4_SPD_PER_ATMO;
  out.SPD_C = spd;
  // A3 重構諧樂: 知更鳥•晴歌 與 晴空樂手 暴擊率 +50%.
  out.CR = (out.CR ?? 0) + A3_CR;
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

function memoStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  const tl = rslLv(ctx, master, char, 'talent');
  const st = stateOf(ctx, master);
  const mk = modState<MemoState>(ctx, self, ctx.def(self).kit.id);
  let spd = st.fever && mk.baseSpd > 0 ? mk.baseSpd : 0;
  if (spd > 0 && eid(ctx, master) >= 4) spd *= 1 + E4_SPD + st.atmo * E4_SPD_PER_ATMO;
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    HP_C: (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', tl, 0) * (pool.HP_P ?? 0),
    // base.SPD is 0; percentage SPD buffs scale the derived 晴空樂手 speed.
    SPD_C: spd * (pool.SPD_P ?? 0),
  };
}

/**
 * One of the three 晴空樂手 memosprites of 知更鳥•晴歌. `which` selects 貝茜 / 啾米 / 派丁.
 * 0 SPD outside 【Fever】 (off the action bar); in Fever its SPD is 180% of 知更鳥•晴歌's at summon time.
 */
export function robinSummerettoMemoDef(masterIndex: number, level: number, char: CharacterData, which: RobinSummerMemoKind): UnitDef {
  const el: Element = 'Wind';

  /** 嘰嘰啾啾四重奏: all enemies take 75–210% (Lv1–10) of this 晴空樂手's Max HP; 20 Energy to 知更鳥•晴歌. */
  const recital: Ability = {
    id: 'recital',
    kind: 'fua',
    name: '嘰嘰啾啾四重奏',
    energy: 0,
    sp: 0,
    use: (ctx, memo) => {
      const master = ctx.def(memo).master ?? -1;
      if (master < 0 || !ctx.alive(master) || !ctx.unit(memo).alive) return;
      const l = memoSKillLv(ctx, master, memo);
      const mult = MEMO_SKILL[l - 1] * (eid(ctx, master) >= 6 ? E6_SKILL_FACTOR : 1);
      const st = stateOf(ctx, master);
      // E1: the record as it stands when the cast starts; this cast's own damage is added afterwards and halved.
      const recordAtCast = st.record;
      const foes = ctx.enemiesOf(memo);
      if (foes.length) {
        ctx.attack(memo, foes, { element: el, kind: 'fua', baseOverride: ctx.unit(memo).maxHp * mult, toughness: MEMO_SKILL_TOUGHNESS, name: '嘰嘰啾啾四重奏' }, 'fua', '嘰嘰啾啾四重奏');
      }
      ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: foes, allyTargeted: false });
      ctx.gainEnergy(master, MEMO_SKILL_ENERGY, '憶靈技·嘰嘰啾啾四重奏');
      // E1 夏日離群飛鳥: the recorded share of allies' damage becomes true damage on the highest-HP enemy.
      if (eid(ctx, master) >= 1) {
        if (recordAtCast > 0) {
          const alive = ctx.enemiesOf(memo);
          const top = [...alive].sort((a, b) => ctx.unit(b).hp - ctx.unit(a).hp)[0];
          if (top !== undefined) {
            recording = true;
            try {
              ctx.hit(master, top, { element: el, kind: 'additional', trueDamage: true, baseOverride: recordAtCast * (E1_TRUE_BASE + st.atmo * E1_ATMO_FACTOR), name: '夏日離群飛鳥·真實傷害' });
            } finally {
              recording = false;
            }
          }
        }
        st.record *= 0.5;
        ctx.touch(master);
      }
    },
  };

  const kit: Kit = {
    id: ROBIN_SUMMER_MEMO_IDS[which],
    name: ROBIN_SUMMER_MEMO_NAMES[which],
    createState: (): MemoState => ({ baseSpd: 0 }),
    stats: (ctx, self) => memoStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => memoStatsFrom(ctx, self, pool, char),
    // 處於【Fever】狀態時，知更鳥•晴歌與「晴空樂手」免疫控制類負面狀態.
    immune: (ctx, self, spec) => spec.kind === 'control' && stateOf(ctx, ctx.def(self).master ?? -1).fever,
    abilities: { recital },
    options: () => [{ ability: 'recital', targets: [] }],
    decide: () => ({ ability: 'recital', targets: [] }),
  };

  return {
    key: `${ROBIN_SUMMER_MEMO_IDS[which]}:${masterIndex}`,
    name: ROBIN_SUMMER_MEMO_NAMES[which],
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: HP and SPD come from the hooks; 0 SPD keeps it off the action bar outside Fever.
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

/**
 * The 【Fever】 countdown: fixed 140 SPD while Fever lasts, inactive (0 SPD) otherwise. At its turn start it
 * deducts 50% of the current 氣氛 (at least 12); at zero all 晴空樂手 disappear and Fever ends.
 */
export function robinSummerettoCountdownDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const kit: Kit = {
    id: ROBIN_SUMMER_COUNTDOWN_ID,
    name: 'Fever 倒數計時',
    createState: (): CountdownState => ({ active: false }),
    stats: (ctx, self) => ({ SPD_C: modState<CountdownState>(ctx, self, ROBIN_SUMMER_COUNTDOWN_ID).active ? 0 : -COUNTDOWN_SPD }),
    cannotAct: (ctx, self) => !modState<CountdownState>(ctx, self, ROBIN_SUMMER_COUNTDOWN_ID).active,
    abilities: {
      tick: {
        id: 'tick',
        kind: 'fua',
        name: 'Fever 倒數',
        energy: 0,
        sp: 0,
        use: (ctx, self) => {
          if (!modState<CountdownState>(ctx, self, ROBIN_SUMMER_COUNTDOWN_ID).active) return;
          const master = ctx.def(self).master ?? -1;
          if (master < 0 || !ctx.alive(master)) return;
          const st = stateOf(ctx, master);
          const row = memoTalentRow(ctx, master);
          // E6: 本場戰鬥中第一次進入【Fever】狀態後或【Fever】倒數計時回合開始時，固定恢復 140 點能量.
          if (eid(ctx, master) >= 6) ctx.restoreEnergy(master, E6_ENERGY, '星魂6·唱一首未命名的歌');
          st.atmo = Math.max(0, st.atmo - Math.max(row[5], st.atmo * row[9]));
          ctx.touch(master);
          if (st.atmo <= 1e-9) exitFever(ctx, master, char);
          else syncFever(ctx, master, char);
        },
      },
    },
    options: (ctx, self) => (modState<CountdownState>(ctx, self, ROBIN_SUMMER_COUNTDOWN_ID).active ? [{ ability: 'tick', targets: [] }] : []),
    decide: () => ({ ability: 'tick', targets: [] }),
  };
  return {
    key: `${ROBIN_SUMMER_COUNTDOWN_ID}:${masterIndex}`,
    name: 'Fever 倒數計時',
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

/**
 * 【特邀嘉賓】 restriction: the holder (and its summons) cannot make any other allied target
 * gain action advance while the status is held.
 */
export function robinSummerettoGuestAura(): Module {
  return {
    id: 'aura:1512guest',
    name: '知更鳥•晴歌·特邀嘉賓',
    preventActionAdvance: (ctx, self, target) => {
      if (ctx.def(target).side !== 'ally') return false;
      let holder = -1;
      if (ctx.status(self, GUEST)) holder = self;
      else if (ctx.def(self).summon) {
        // Use the live dynamic master (e.g. 龍靈's current 【同袍】), not the initial static owner.
        const master = ctx.masterOf(self) ?? -1;
        if (master >= 0 && ctx.status(master, GUEST)) holder = master;
      }
      if (holder < 0) return false;
      return target !== holder && target !== self;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 知更鳥•晴歌
// ---------------------------------------------------------------------------------------------

export function robinSummerettoKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';

  /** 音浪，為海風定調: single enemy Wind DMG = #1% of Max HP. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = rslLv(ctx, self, char, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', l, 0) }, toughness: 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 盛夏是靈魂的樂手: summon 貝茜; with any 晴空樂手 on the field, heal it and gain 6 氣氛. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: -1,
    use: (ctx, self) => {
      const l = rslLv(ctx, self, char, 'skill');
      let onField = -1;
      for (const k of ROBIN_SUMMER_MEMO_KINDS) {
        const m = memoOnField(ctx, self, k);
        if (m >= 0) { onField = m; break; }
      }
      if (onField < 0) {
        summonMemo(ctx, self, 'bessie');
        return;
      }
      ctx.heal(self, onField, {}, ctx.unit(onField).maxHp * sv(char, 'skill', l, 0));
      gainAtmo(ctx, self, char, Math.round(sv(char, 'skill', l, 1)), -1, true);
    },
  };

  /** 躍入這片蔚藍狂想: advance another ally 100%, restore 12–20% of their max Energy, mark them 特邀嘉賓. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const l = rslLv(ctx, self, char, 'ult');
      let target = targets[0] ?? -1;
      if (target < 0 || target === self || !ctx.alive(target)) {
        const pool = ctx.alliesOf(self).filter((a) => a !== self && ctx.alive(a));
        target = [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0] ?? -1;
      }
      if (target >= 0) {
        ctx.advance(target, Math.round(sv(char, 'ult', l, 0)));
        ctx.restoreEnergy(target, ctx.def(target).maxEnergy * sv(char, 'ult', l, 2), '躍入這片蔚藍狂想');
        const guestTurns = Math.round(sv(char, 'ult', l, 1));
        ctx.apply(target, { id: GUEST, name: '特邀嘉賓', kind: 'buff', turns: guestTurns, manualTurns: true, durationLabel: `${guestTurns} 回合（持有者回合開始遞減）` }, self);
      }
      // E6: during Fever the Ultimate stores a second cast.
      const st = stateOf(ctx, self);
      if (eid(ctx, self) >= 6 && st.fever && !st.e6Store) {
        st.e6Store = true;
        ctx.restoreEnergy(self, E6_ENERGY, '星魂6·唱一首未命名的歌');
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·我們自成旋律：進入戰鬥時行動提前 20%、獲得 6 點氣氛值，我方全體造成的傷害提高 30%（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): RobinSummerState => ({ atmo: 0, fever: false, rhythm: 0, atmoTurn: -1, supportTurn: -1, record: 0, e6FeverDone: false, e6Store: false, tech: false, started: false }),
    abilities: { basic, skill, ult, technique },
    // 處於【Fever】狀態時，知更鳥•晴歌不會進入自己的回合.
    cannotAct: (ctx, self) => stateOf(ctx, self).fever,
    // 處於【Fever】狀態時免疫控制類負面狀態.
    immune: (ctx, self, spec) => spec.kind === 'control' && stateOf(ctx, self).fever,
    options: (ctx, self): ActionCommand[] => {
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => {
      const pool = ctx.alliesOf(self).filter((a) => a !== self && ctx.alive(a));
      const ordered = [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0));
      return ordered.map((t) => ({ ability: 'ult', targets: [t] }));
    },
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      // Auto policy: summon 貝茜 / heal + gain 氣氛 with the Skill whenever 氣氛 is not capped yet.
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1 && st.atmo < atmoCap(ctx, self, char)) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A3 重構諧樂: CRIT Rate +50%.
    stats: (): Stats => ({ CR: A3_CR }),
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            if (eid(ctx, self) >= 2) {
              for (const a of ctx.teamTargetsOf(self)) {
                if (ctx.alive(a)) ctx.apply(a, { id: E2_ALLRES, name: '心似一片湖水', kind: 'buff', stats: { RES_PEN: E2_RES_PEN }, manualTurns: true, durationLabel: '整場生效' }, self);
              }
            }
          }
          if (st.tech) {
            st.tech = false;
            ctx.advance(self, TECHNIQUE_PARAMS[0]);
            for (const a of ctx.teamTargetsOf(self)) {
              if (ctx.alive(a)) ctx.apply(a, { id: TECH_DMG, name: TECHNIQUE_NAME, kind: 'buff', stats: { DMG_P: TECHNIQUE_PARAMS[2] }, turns: TECHNIQUE_PARAMS[3] }, self);
            }
            gainAtmo(ctx, self, char, TECHNIQUE_PARAMS[1], -1, false);
          }
          break;
        }
        case 'turnStart': {
          // 該角色每回合開始時持續回合數減1: decrement a holder's 【特邀嘉賓】 at its own natural turn start.
          if (event.extra) break;
          const guest = ctx.status(event.unit, GUEST);
          if (guest) {
            if (guest.remaining !== undefined) guest.remaining -= 1;
            if (guest.remaining !== undefined && guest.remaining <= 0) {
              ctx.removeStatus(event.unit, GUEST);
              ctx.note(`${ctx.def(event.unit).name} 的【特邀嘉賓】結束`);
            } else {
              ctx.touch(event.unit);
            }
          }
          break;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || ctx.def(event.unit).side !== 'ally') break;
          const u = event.unit;
          const ud = ctx.def(u);
          // 我方目標施放攻擊時：氣氛 +1. E2: an ability cast (basic / skill / ult, or a memosprite skill) that
          // grants the first 氣氛 of the turn gives 2 more (follow-up attacks and support triggers do not).
          const viaSkill = event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult' || ud.memosprite === true;
          gainAtmo(ctx, self, char, 1, u, viaSkill);
          // 特邀嘉賓: the holder and its summons give 2 more 氣氛.
          const master = ud.summon ? ctx.masterOf(u) ?? -1 : u;
          if (master >= 0 && ctx.status(master, GUEST)) gainAtmo(ctx, self, char, 2, u, false);
          break;
        }
        case 'afterHit': {
          // E1 夏日離群飛鳥: record the allies' non-true damage.
          if (eid(ctx, self) < 1 || recording || event.damage <= 0 || !ctx.alive(self)) break;
          if (ctx.def(event.source).side !== 'ally' || !ctx.isEnemy(event.target)) break;
          st.record += event.damage;
          ctx.touch(self);
          break;
        }
        case 'heal': {
          if (event.amount <= 0) break;
          onSupport(ctx, self, char, event.source, event.target);
          break;
        }
        case 'shieldApplied': {
          if (event.amount <= 0) break;
          onSupport(ctx, self, char, event.source, event.target);
          break;
        }
        case 'memospriteSummon': {
          if (!isOwnMemo(ctx, event.unit)) break;
          const mk = modState<MemoState>(ctx, event.unit, ctx.def(event.unit).kit.id);
          const tl = rslLv(ctx, self, char, 'talent');
          mk.baseSpd = (ctx.stats(self).SPD ?? 0) * sv(char, 'talent', tl, 1);
          ctx.touch(event.unit);
          // 貼近海的心跳: summoned → 知更鳥•晴歌 restores 20 Energy.
          ctx.restoreEnergy(self, MEMO_SUMMON_ENERGY, '貼近海的心跳');
          if (eid(ctx, self) >= 2) ctx.apply(event.unit, { id: E2_ALLRES, name: '心似一片湖水', kind: 'buff', stats: { RES_PEN: E2_RES_PEN }, manualTurns: true, durationLabel: '整場生效' }, self);
          refresh(ctx, self, char);
          break;
        }
        case 'memospriteDisappear': {
          if (!isOwnMemo(ctx, event.unit)) break;
          // 乘上夏夜晚風: 晴空樂手 disappears → 知更鳥•晴歌 advances 50%.
          if (ctx.alive(self)) ctx.advance(self, MEMO_DISAPPEAR_ADVANCE);
          if (!st.fever) refresh(ctx, self, char);
          break;
        }
        case 'unitDown': {
          if (event.unit !== self) break;
          st.fever = false;
          st.atmo = 0;
          const cd = countdownIdx(ctx, self);
          if (cd >= 0) {
            modState<CountdownState>(ctx, cd, ROBIN_SUMMER_COUNTDOWN_ID).active = false;
            ctx.touch(cd);
            ctx.unit(cd).av = Number.POSITIVE_INFINITY;
          }
          clearFeverStatuses(ctx);
          break;
        }
        default:
          break;
      }
    },
  };
}
