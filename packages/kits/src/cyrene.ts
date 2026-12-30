import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { addStats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { detonateDots, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';
import { aglaeaRaiseStacks } from './aglaea.ts';
import { mydeiApplyPoem } from './mydei.ts';
import { castoriceApplyPoem } from './castorice.ts';
import { phainonApplyPoem } from './phainon.ts';
import { evernightApplyPoem } from './evernight.ts';
import { danhengApplyPoem } from './danhengPermansor.ts';
import { activateUltimate } from './scenarioEndgame.ts';

/**
 * 昔漣 Cyrene (1415, Remembrance, Ice) and her memosprite (憖靈) 德謬歌 (Demiurge).
 *
 * Numbers come from the official character data (Basic / Enhanced Basic / Skill / Ultimate / Talent: the
 * generated `CharacterData`) and from the raw community tables for everything the generated data lacks: the
 * enhanced Ultimate 一如初見的重逢 (141514), 德謬歌's memosprite skills / talents (1141501, 1141502, 1141503,
 * 1141505, 1141513–1141526) and the technique 西風盡頭，寧謐永恆 (141507) in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`; the bonus-ability parameters come from the skill tree
 * (1415101–1415103) and the tooltip table from the Bilibili Wiki (`.cache/out/cyrene-bili.txt`). The Skill is
 * assumed to cost 1 Skill Point (the wiki lists none); the ultimates cost 追憶 only.
 *
 * How it plays out:
 *   - 【追憶】 is the Energy gauge (`maxEnergy` 27 = the overflow cap; the Ultimate needs 24, or 12 once
 *     【往昔的漣漪】 is up). It only rises from the enumerated sources (`energyGain: () => 0`).
 *   - 【未來】: at battle start and after 昔漣 acts, the other allies and their memosprites gain 未來. When a
 *     character holding 未來 acts it is consumed and 昔漣 gains 1 追憶; memosprites hold 未來 without spending it.
 *   - The Skill opens the field 盛放吧，來世的樂土 for 2 turns: every damage instance dealt by an ally deals
 *     extra true DMG equal to 12–30% of it. The Ultimate turns the field permanent.
 *   - The Ultimate (once per battle) summons 德謬歌 (Max HP = 昔漣's Max HP, 0 SPD, 界外), gives it an extra
 *     turn, fills the other allies' Energy (so their Ultimates are ready), raises CRIT Rate of 昔漣 and 德謬歌
 *     and enters 【往昔的漣漪】: only the enhanced Basic 向著愛與明天♪, and the Ultimate becomes 一如初見的重逢.
 *   - 德謬歌 acts only on extra turns: 花與箭的舞曲 (all enemies, 30–84% of its Max HP) or 此詩，獻予一切生命
 *     (an ally: non-黃金裔 get +20–56% DMG for 2 turns; 黃金裔 get their own special effect — see below).
 *   - 真我之詩: 德謬歌's 花與箭的舞曲 also bounces once per distinct teammate who gave 昔漣 追憶 (E1: +12
 *     bounces and +6 追憶 when it triggers). 故事 reaches 3 (Ultimates and summons) → 德謬歌 acts at once.
 *
 * 黃金裔 special effects modelled: 阿格萊雅 1402 (【浪漫】), 緹寶 1403, 萬敵 1404, 那刻夏 1405, 賽飛兒 1406,
 * 遐蝶 1407, 白厄 1408, 風堇 1409, 海瑟音 1410, 刻律德菈 1412, 長夜月 1413, 丹恆•騰荒 1414, 開拓者•記憶
 * 8007/8008, and 昔漣 herself.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1415'] = cyreneKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1415'] = { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } }`.
 *   2. `team.ts`: `buildAllyUnit` gives 1415 `maxEnergy` 27 (the generated `maxSp` 24 equals the normal ult
 *      cost, not the overflow cap); `buildTeamDefs` pushes `cyreneDemiurgeDef(i, 80, getCharacter(cfg.characterId)!)`
 *      after the allies; `teamAuraModules` adds `cyreneTeamDmgAura()` (A3: +20% DMG for all allies while her SPD
 *      is ≥ 180).
 *
 * Approximations / known gaps:
 *   - "啟動全體隊友的終結技" calls each other ally's `activateUltimate` hook (ordinary Energy is filled to its
 *     cap; special meters such as 白厄's 火種 are filled by their own kits).
 *   - The field's true DMG triggers on every `afterHit` of an ally except other true-damage instances; DoT ticks
 *     count; the 12–30% ratio is raised by E2 (+6% per distinct ally buffed by 德謬歌's memosprite skill, max 4).
 *   - 德謬歌's auto policy: casts 此詩，獻予一切生命 on the highest-ATK ally that would gain a new effect
 *     (whole-battle poems are skipped while active; repeatable one-shot poems and expired 2-turn buffs are
 *     eligible), otherwise 花與箭的舞曲.
 *   - E4: bounce multiplier +6% of 德謬歌's Max HP per 花與箭的舞曲 cast (max 24 stacks, additive from 30%).
 *   - 故事: +1 on every Ultimate cast and every summon of 德謬歌; at 3 → 德謬歌 gets an extra turn that casts
 *     花與箭的舞曲 (and 故事 resets).
 *   - 阿格萊雅's 浪漫: 衣匠's SPD stacks are filled to the cap; the first attack by Aglaea or 衣匠 consumes the
 *     one-time trigger to restore 70 Energy, while the DMG / DEF-ignore buffs remain on both until 至高之姿 ends.
 *   - 那刻夏's 真知: SP +1, immediate action and flat ATK for Erudition allies until his next turn start; the
 *     "+3 Skill hit count" and "+20–56% Skill DMG" parts are not modelled.
 *   - 刻律德菈's 律法: +15–42% CRIT DMG applied on the cast to allies holding 【軍功】; holders changing later
 *     and the charge after 奇襲 are not modelled.
 *   - 海瑟音's 海洋: DMG% and basic/skill DoT detonation (30–84% / 40–112%) last for the whole battle;
 *     【暖流】 separately restores 60 Energy once after her next attack.
 *   - 緹寶's 門徑: DEF ignore for the whole battle; the extra Zone additional-damage instance is not modelled.
 *   - 風堇's 天空: +12–33.6 Energy on the cast; each 德謬歌 memosprite skill adds 2 stacks of 獻予「天空」之詩;
 *     healing by 風堇 / 小伊卡 while she holds stacks counts 36–100.8% more toward her cumulative healing
 *     (implemented in `hyacine.ts`); her Skill / Ultimate consumes one stack.
 *   - 賽飛兒's 詭計: DMG% for the whole battle and a DEF-down status on each enemy when the poem is cast (the
 *     【老主顧】 share is read from `cipher:patron` at that moment).
 *   - 開拓者•記憶: flat ATK (8–22.4% of 德謬歌's Max HP) and CRIT Rate (36–100.8% of 德謬歌's CRIT Rate) for the
 *     whole battle; after the enhanced Basic, 德謬歌 takes an extra turn and casts 花與箭的舞曲.
 *   - 「界外」: 德謬歌 is `offField`, so it is untargetable and never appears on the action bar; it acts only
 *     through extra turns.
 */

/** Kit id of the 德謬歌 memosprite unit (the memomaster's kit is `char:1415`). */
export const DEMIURGE_KIT_ID = 'cyrene-demiurge';
const CYRENE_KIT_ID = 'char:1415';
const TECHNIQUE_NAME = '西風盡頭，寧謐永恆';

/** Status ids. */
const FUTURE = 'cyrene:future';
const FIELD = 'cyrene:field';
const RIPPLE_CR = 'cyrene:rippleCr';
const MEMO_HP = 'cyrene:memoHp';
const POEM = 'cyrene:poem';
const POEM_DMG = 'cyrene:poemDmg';
const SKY_POEM = 'cyrene:skyPoem';
const ROMANCE = 'cyrene:romance';
const LAW = 'cyrene:law';
const WARM = 'cyrene:warm';
const OCEAN = 'cyrene:ocean';
const TRUTH = 'cyrene:truth';
const PATRON_SHARE = 'cyrene:patronShare';
const OTHER_SHARE = 'cyrene:otherShare';
const SEAL = 'cyrene:seal';

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 141508 向著愛與明天♪ (enhanced Basic), levels 1–10: [AoE HP%, motes gained, single-target HP%]. */
const ENHANCED_BASIC: number[][] = [[0.15, 3, 0.15], [0.18, 3, 0.18], [0.21, 3, 0.21], [0.24, 3, 0.24], [0.27, 3, 0.27], [0.3, 3, 0.3], [0.33, 3, 0.33], [0.36, 3, 0.36], [0.39, 3, 0.39], [0.42, 3, 0.42]];
/** 141502 盛放吧，來世的樂土 (Skill), levels 1–15: [true DMG ratio, turns, motes gained]. */
const FIELD_TRUE_DMG: number[][] = [[0.12, 2, 3], [0.132, 2, 3], [0.144, 2, 3], [0.156, 2, 3], [0.168, 2, 3], [0.18, 2, 3], [0.195, 2, 3], [0.21, 2, 3], [0.225, 2, 3], [0.24, 2, 3], [0.252, 2, 3], [0.264, 2, 3], [0.276, 2, 3], [0.288, 2, 3], [0.3, 2, 3]];
/** 141503 詩的「◦」誓約的「∞」 (Ultimate), levels 1–15: [德謬歌 HP ratio, 24 (threshold), CRIT Rate, 12 (ripple cost)]. */
const ULT_ROWS: number[][] = [[1, 24, 0.25, 12], [1, 24, 0.275, 12], [1, 24, 0.3, 12], [1, 24, 0.325, 12], [1, 24, 0.35, 12], [1, 24, 0.375, 12], [1, 24, 0.4062, 12], [1, 24, 0.4375, 12], [1, 24, 0.4688, 12], [1, 24, 0.5, 12], [1, 24, 0.525, 12], [1, 24, 0.55, 12], [1, 24, 0.575, 12], [1, 24, 0.6, 12], [1, 24, 0.625, 12]];
/** 141504 眾願啊，匯流如歌 (Talent), levels 1–15: [motes per 未來, team DMG%, overflow cap 27, threshold 24, ripple cost 12]. */
const TALENT_ROWS: number[][] = [[1, 0.1, 27, 24, 12], [1, 0.11, 27, 24, 12], [1, 0.12, 27, 24, 12], [1, 0.13, 27, 24, 12], [1, 0.14, 27, 24, 12], [1, 0.15, 27, 24, 12], [1, 0.1625, 27, 24, 12], [1, 0.175, 27, 24, 12], [1, 0.1875, 27, 24, 12], [1, 0.2, 27, 24, 12], [1, 0.21, 27, 24, 12], [1, 0.22, 27, 24, 12], [1, 0.23, 27, 24, 12], [1, 0.24, 27, 24, 12], [1, 0.25, 27, 24, 12]];
/** 1141501 花與箭的舞曲 (Memosprite Skill), levels 1–10: [Max HP%]. */
const DANCE: number[] = [0.3, 0.36, 0.42, 0.48, 0.54, 0.6, 0.66, 0.72, 0.78, 0.84];
/** 1141502 此詩，獻予一切生命 (Memosprite Skill), levels 1–10: [12 (unused), DMG% for non-黃金裔, turns]. */
const POEM_DMG_ROWS: number[][] = [[12, 0.2, 2], [12, 0.24, 2], [12, 0.28, 2], [12, 0.32, 2], [12, 0.36, 2], [12, 0.4, 2], [12, 0.44, 2], [12, 0.48, 2], [12, 0.52, 2], [12, 0.56, 2]];
/** 1141503 等待於所有的過去 (Memosprite Talent), levels 1–10: [Max HP% of 昔漣 and 德謬歌 while it is on the field]. */
const MEMO_HP_ROWS: number[] = [0.12, 0.144, 0.168, 0.192, 0.216, 0.24, 0.264, 0.288, 0.312, 0.336];
/** 1141526 獻予「真我」之詩 (Memosprite Skill), levels 1–10: [bounce Max HP%, 故事 threshold 3]. */
const TRUE_SELF_ROWS: number[][] = [[0.3, 3], [0.36, 3], [0.42, 3], [0.48, 3], [0.54, 3], [0.6, 3], [0.66, 3], [0.72, 3], [0.78, 3], [0.84, 3]];
/** 1415102 歲月的旅人 (A2): 追憶 at battle start for 1 / 2 / 3+ 黃金裔 or 記憶 teammates (excluding 昔漣). */
const A2_MOTES: number[] = [2, 3, 6];
/** 1415103 三相的因果 (A3): [SPD threshold, team DMG%, Ice RES PEN per SPD, max SPD counted]. */
const A3_PARAMS: number[] = [180, 0.2, 0.02, 60];
/** Eidolon constants. */
const E1_MOTES = 6;
const E1_BOUNCES = 12;
const E2_START_MOTES = 12;
const E2_TRUE_PER_ALLY = 0.06;
const E2_MAX_ALLIES = 4;
const E4_PER_STACK = 0.06;
const E4_MAX_STACKS = 24;
const E6_DEF_DOWN = 0.2;
const E6_ADVANCE = 0.24;

/** Toughness (Bilibili Wiki ability headers). */
const BASIC_TOUGHNESS = 10;
const DANCE_TOUGHNESS = 10;
/** Level of 德謬歌's memosprite traces with every trace node taken; E3 adds +1 to the skill. */
const MEMO_BASE_LEVEL = 6;
/** 黃金裔 (Amphoreus) character ids + criteria for the poem's special effects. */
const GOLDEN_HEIRS = new Set(['1402', '1403', '1404', '1405', '1406', '1407', '1408', '1409', '1410', '1412', '1413', '1414', '1415', '8007', '8008']);

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

/** Re-entrancy guard for the field's true-damage proc (kept outside the cloned battle state). */
let fieldBusy = false;

interface CyreneState {
  /** 【往昔的漣漪】 is active (the Ultimate was cast). */
  ripples: boolean;
  /** Field turns left (0 = the field is not up); `-1` = permanent (after the Ultimate). */
  fieldTurns: number;
  /** 故事 stacks on 德謬歌. */
  stories: number;
  /** 德謬歌 must cast 花與箭的舞曲 on its next turn (故事 / 開拓者•記憶 / Ultimate). */
  forceDance: boolean;
  /** Distinct teammates who gave 昔漣 追憶 (through 未來). */
  tellers: Record<string, boolean>;
  /** Distinct allies buffed by 德謬歌's 此詩，獻予一切生命 (E2). */
  poemHeld: Record<string, boolean>;
  /** E4 stacks (花與箭的舞曲 casts). */
  e4Stacks: number;
  /** E6: 真我之詩 trigger count. */
  e6Count: number;
  /** E6 defence-down status on the enemies is due (the first 真我之詩 trigger). */
  e6DefDown: boolean;
  /** 阿格萊雅's 浪漫: spend Aglaea's 70 Energy on her next attack. */
  romanceHeld: boolean;
  /** 那刻夏's 【真知】: true once Anaxa has completed his first non-extra turn after receiving the buff. */
  truthTurnDone: boolean;
  /** 海瑟音's 獻予「海洋」之詩 level (0 = not applied yet; its DoT detonation is permanent). */
  oceanLv: number;
  /** 海瑟音's 暖流 (one-time 60 Energy). */
  warmHeld: boolean;
  /** 開拓者•記憶: the enhanced Basic is resolving. */
  tbEnh: boolean;
  /** Technique 西風盡頭，寧謐永恆 pending at battle start. */
  tech: boolean;
  /** The generic starting-Energy ratio has been cleared (the meter only holds 追憶). */
  started: boolean;
}

function stateOf(ctx: Ctx, self: number): CyreneState {
  return modState<CyreneState>(ctx, self, CYRENE_KIT_ID);
}

/** Index of 德謬歌 belonging to `master`, or -1. */
function demiurgeOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === DEMIURGE_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** Index of 德謬歌 while it is on the field, else -1. */
function demiurgeOnField(ctx: Ctx, master: number): number {
  const m = demiurgeOf(ctx, master);
  return m >= 0 && ctx.alive(m) && ctx.unit(m).deployed ? m : -1;
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: ult +2, talent +2; E5: skill +2, basic +1). */
function cyreneLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 3 ? 2 : 0));
}

/** 憖靈技 level of 德謬歌: base 6, +1 at E3 (`skillLevels.skill` overrides the base). */
function memoSkillLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.skill ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** 憖靈天賦 level of 德謬歌: base 6, +1 at E5. */
function memoTalentLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.talent ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** Gain 【追憶】 (never ERR-scaled; capped at the unit's max Energy, the overflow cap). */
function gainMotes(ctx: Ctx, self: number, n: number, reason = '追憶'): void {
  if (n <= 0 || !ctx.alive(self)) return;
  ctx.restoreEnergy(self, n, reason, true);
}

/** Distinct ally ids that satisfy "黃金裔 or 記憶" for A2. */
function isGoldenHeir(charId: string): boolean {
  return GOLDEN_HEIRS.has(charId);
}

/** Give 【未來】 to every other ally and their memosprites (never to 德謬歌). */
function giveFuture(ctx: Ctx, self: number): void {
  const memo = demiurgeOf(ctx, self);
  const spec: StatusSpec = { id: FUTURE, name: '未來', kind: 'buff', manualTurns: true, durationLabel: '持有者行動時消耗' };
  for (const a of ctx.alliesOf(self)) {
    if (!ctx.alive(a)) continue;
    ctx.apply(a, spec, self);
    for (const m of ctx.memospritesOf(a)) if (m !== memo && ctx.alive(m)) ctx.apply(m, spec, self);
  }
}

/** Field true-damage ratio: Skill Lv ratio + E2 (per distinct ally buffed by 德謬歌's memosprite skill). */
function fieldRatio(ctx: Ctx, self: number, char: CharacterData): number {
  const l = cyreneLv(ctx, self, char, 'skill');
  const base = FIELD_TRUE_DMG[l - 1][0];
  if (eid(ctx, self) < 2) return base;
  const n = Math.min(E2_MAX_ALLIES, Object.keys(stateOf(ctx, self).poemHeld).length);
  return base + E2_TRUE_PER_ALLY * n;
}

/** Sync the field status on 昔漣 and the 【雨過天晴】-like Max HP bonus of 德謬歌 (等待於所有的過去). */
function syncMemoHp(ctx: Ctx, self: number): void {
  const memo = demiurgeOnField(ctx, self);
  const want = memo >= 0 ? MEMO_HP_ROWS[memoTalentLv(ctx, self, memo) - 1] : 0;
  const inst = ctx.status(self, MEMO_HP);
  if (want > 0) {
    if (inst) {
      if (Math.abs((inst.stats?.HP_P ?? 0) - want) > 1e-12) {
        inst.stats = { HP_P: want };
        ctx.touch(self);
        if (memo >= 0) ctx.touch(memo);
      }
    } else {
      ctx.apply(self, { id: MEMO_HP, name: '等待於所有的過去', kind: 'buff', stats: { HP_P: want }, manualTurns: true, durationLabel: '德謬歌在場' }, self);
    }
  } else if (inst) {
    ctx.removeStatus(self, MEMO_HP);
  }
}

/** Open (or refresh) the field: 2 turns from the Skill, permanent after the Ultimate. */
function openField(ctx: Ctx, self: number, char: CharacterData): void {
  const st = stateOf(ctx, self);
  if (st.ripples) {
    st.fieldTurns = -1;
  } else {
    st.fieldTurns = Math.round(sv(char, 'skill', cyreneLv(ctx, self, char, 'skill'), 1));
  }
  ctx.apply(self, { id: FIELD, name: '盛放吧，來世的樂土', kind: 'buff', manualTurns: true, durationLabel: st.fieldTurns < 0 ? '永久（往昔的漣漪）' : `${st.fieldTurns} 回合` }, self);
}

/** Close the field (昔漣 falls). */
function closeField(ctx: Ctx, self: number): void {
  stateOf(ctx, self).fieldTurns = 0;
  ctx.removeStatus(self, FIELD);
}

/** Have 德謬歌 act now (界外: it never takes a turn, so its abilities are queued as follow-ups). */
function queueDemiurge(ctx: Ctx, self: number, forceDance: boolean): void {
  const memo = demiurgeOnField(ctx, self);
  if (memo < 0) return;
  const poemTarget = forceDance ? undefined : pickPoemTarget(ctx, self);
  if (poemTarget !== undefined) ctx.queueFua(memo, 'poem', [poemTarget]);
  else ctx.queueFua(memo, 'dance');
}

/** Force 德謬歌 to cast 花與箭的舞曲 as its next action. */
function requestDance(ctx: Ctx, self: number): void {
  const st = stateOf(ctx, self);
  st.forceDance = true;
  queueDemiurge(ctx, self, true);
}

/** 【故事】 +1 (Ultimate cast or summon); at 3 德謬歌 acts at once (花與箭的舞曲). Returns true when that happened. */
function addStory(ctx: Ctx, self: number, n: number): boolean {
  const st = stateOf(ctx, self);
  const need = TRUE_SELF_ROWS[memoSkillLv(ctx, self, Math.max(0, demiurgeOf(ctx, self))) - 1][1];
  st.stories += n;
  if (st.stories < need) return false;
  st.stories = 0;
  if (demiurgeOnField(ctx, self) < 0) return false;
  requestDance(ctx, self);
  return true;
}

// ---------------------------------------------------------------------------------------------
// 黄金裔 special effects (此詩，獻予一切生命)
// ---------------------------------------------------------------------------------------------

/** Value helper: a base + per-level step. */
const lvScale = (l: number, base: number, step: number): number => base + step * (l - 1);

/** Apply 此詩，獻予一切生命's effect on `target`. */
function applyPoem(ctx: Ctx, self: number, target: number, memo: number): void {
  const st = stateOf(ctx, self);
  const l = memoSkillLv(ctx, self, memo);
  const key = String(target);
  const cid = ctx.def(target).key.split(':')[0];
  st.poemHeld[key] = true;
  const memoMaxHp = memo >= 0 ? ctx.unit(memo).maxHp : 0;
  const memoCr = memo >= 0 ? ctx.stats(memo).CR ?? 0 : 0;
  switch (cid) {
    case '8007':
    case '8008': {
      // 開拓者•記憶: ATK + 8–22.4% of 德謬歌's Max HP, CRIT Rate + 36–100.8% of 德謬歌's CRIT Rate (whole battle).
      const stats: Stats = { ATK_C: memoMaxHp * lvScale(l, 0.08, 0.016), CR: memoCr * lvScale(l, 0.36, 0.072) };
      const spec: StatusSpec = { id: POEM, name: '獻予「創世」之詩', kind: 'buff', stats, manualTurns: true, durationLabel: '整場生效' };
      ctx.apply(target, spec, self);
      // 該效果對迷迷也生效 (later summons receive it through memospriteSummon).
      for (const m of ctx.memospritesOf(target)) if (ctx.alive(m)) ctx.apply(m, spec, self);
      break;
    }
    case '1402': {
      // 阿格萊雅: 【浪漫】 — 衣匠's SPD stacks to the cap; DMG% and 18–50.4% DEF ignore until she leaves 至高之姿.
      st.romanceHeld = true;
      const spec: StatusSpec = { id: ROMANCE, name: '獻予「浪漫」之詩', kind: 'buff', stats: { DMG_P: lvScale(l, 0.36, 0.072), DEF_PEN: lvScale(l, 0.18, 0.036) }, manualTurns: true, durationLabel: '至退出至高之姿' };
      ctx.apply(target, spec, self);
      // 阿格萊雅與衣匠都獲得增傷與無視防禦，直到阿格萊雅退出【至高之姿】.
      for (const m of ctx.memospritesOf(target)) if (ctx.alive(m)) ctx.apply(m, spec, self);
      const aglaeaChar = getCharacter('1402');
      if (aglaeaChar) aglaeaRaiseStacks(ctx, target, aglaeaChar);
      break;
    }
    case '1403': {
      // 緹寶: all damage ignores 6–16.8% DEF (whole battle).
      ctx.apply(target, { id: POEM, name: '獻予「門徑」之詩', kind: 'buff', stats: { DEF_PEN: lvScale(l, 0.06, 0.012) }, manualTurns: true, durationLabel: '整場生效' }, self);
      break;
    }
    case '1404': {
      // 萬敵: cleanse control debuffs; in 【血仇】 a free 弒神登神 with +100–280% CRIT DMG; otherwise advance 100%.
      mydeiApplyPoem(ctx, target, lvScale(l, 1, 0.2));
      break;
    }
    case '1405': {
      // 那刻夏: +1 SP, immediate action; 【真知】 on the next Basic / Skill (ATK% for Erudition allies).
      st.truthTurnDone = false;
      ctx.changeSp(1, self);
      ctx.advance(target, 1);
      for (const a of ctx.alliesOf(self)) {
        const ac = getCharacter(ctx.def(a).key.split(':')[0]);
        if (a !== target && ac?.path === 'Erudition' && ctx.alive(a)) applyTruth(ctx, self, target, a, lvScale(l, 0.3, 0.06));
      }
      applyTruth(ctx, self, target, target, lvScale(l, 0.3, 0.06));
      break;
    }
    case '1406': {
      // 賽飛兒: DMG% whole battle; enemies DEF down (老主顧 share 10–28% / others 6–16.8%).
      ctx.apply(target, { id: POEM, name: '獻予「詭計」之詩', kind: 'buff', stats: { DMG_P: lvScale(l, 0.18, 0.036) }, manualTurns: true, durationLabel: '整場生效' }, self);
      const pat = lvScale(l, 0.1, 0.02);
      const oth = lvScale(l, 0.06, 0.012);
      for (const foe of ctx.enemiesOf(self)) {
        if (!ctx.alive(foe)) continue;
        const isPatron = ctx.status(foe, 'cipher:patron') !== undefined;
        ctx.apply(foe, { id: isPatron ? PATRON_SHARE : OTHER_SHARE, name: '獻予「詭計」之詩', kind: 'debuff', stats: { DEF_P: isPatron ? -pat : -oth }, manualTurns: true, durationLabel: '整場生效' }, self);
      }
      break;
    }
    case '1407': {
      // 遐蝶: 新蕊 may overflow to 200% (whole battle); the overflow is spent on summoning 死龍 to boost 晦翼.
      castoriceApplyPoem(ctx, target, l, self);
      break;
    }
    case '1408': {
      // 白厄: +6 火種; on transforming 【永續的燃燒】 with CR/CD, refreshed extra turns and extra Fire hits.
      phainonApplyPoem(ctx, target, l, self);
      break;
    }
    case '1409': {
      // 風堇: Energy + 12–33.6 on the cast; 【獻予「天空」之詩】 stacks come from 德謬歌's memosprite skills.
      ctx.restoreEnergy(target, lvScale(l, 12, 2.4), '獻予「天空」之詩');
      break;
    }
    case '1410': {
      // 海瑟音: DMG% and basic/skill DoT detonation last for the whole battle; 【暖流】 is the one-time 60 Energy.
      st.oceanLv = l;
      st.warmHeld = true;
      ctx.apply(target, { id: OCEAN, name: '獻予「海洋」之詩', kind: 'buff', stats: { DMG_P: lvScale(l, 0.6, 0.12) }, manualTurns: true, durationLabel: '整場生效' }, self);
      ctx.apply(target, { id: WARM, name: '暖流', kind: 'buff', manualTurns: true, durationLabel: '下次攻擊後消耗' }, self);
      break;
    }
    case '1412': {
      // 刻律德菈: holders of 【軍功】 gain CRIT DMG for the rest of the battle (snapshot of the holders at the cast).
      const cd = lvScale(l, 0.15, 0.03);
      for (const a of ctx.alliesOf(self)) {
        if (!ctx.alive(a)) continue;
        if (ctx.status(a, 'cerydra:merit') !== undefined || ctx.status(a, 'cerydra:noble') !== undefined) {
          ctx.apply(a, { id: LAW, name: '獻予「律法」之詩', kind: 'buff', stats: { CD: cd }, manualTurns: true, durationLabel: '整場生效' }, self);
        }
      }
      break;
    }
    case '1413': {
      // 長夜月: 迷夢 +9–25.2% DMG; Skill/Ultimate +1 憶質; Skill's memosprite CRIT DMG share +6–16.8% of her CD.
      evernightApplyPoem(ctx, target, l, self);
      break;
    }
    case '1414': {
      // 丹恆•騰荒: advance 龍靈 100%; its next action gets the Ultimate enhancement (150% shield, free).
      danhengApplyPoem(ctx, target, l, self);
      break;
    }
    default: {
      if (cid === '1415') {
        // 昔漣 herself: nothing special beyond the generic poem (真我之詩 is handled on 花與箭的舞曲).
        ctx.apply(target, { id: POEM_DMG, name: '獻予「真我」之詩', kind: 'buff', stats: { DMG_P: POEM_DMG_ROWS[l - 1][1] }, turns: Math.round(POEM_DMG_ROWS[l - 1][2]) }, self);
      } else {
        // Non-黃金裔: DMG +20–56% for 2 turns (the target's memosprite gets it too).
        const spec: StatusSpec = { id: POEM_DMG, name: '此詩，獻予一切生命', kind: 'buff', stats: { DMG_P: POEM_DMG_ROWS[l - 1][1] }, turns: Math.round(POEM_DMG_ROWS[l - 1][2]) };
        ctx.apply(target, spec, self);
        for (const m of ctx.memospritesOf(target)) if (ctx.alive(m)) ctx.apply(m, spec, self);
      }
      break;
    }
  }
}

/** 那刻夏's 【真知】: ATK% for Erudition allies until his next turn start. */
function applyTruth(ctx: Ctx, self: number, holder: number, target: number, value: number): void {
  ctx.apply(target, { id: TRUTH, name: '真知', kind: 'buff', stats: { ATK_P: value }, manualTurns: true, durationLabel: '至那刻夏下個回合開始' }, self);
  ctx.touch(holder);
}

/** Remove every 【真知】 status (那刻夏's next turn start). */
function clearTruth(ctx: Ctx): void {
  for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, TRUTH);
}

/** 阿格萊雅 leaves 【至高之姿】: 浪漫's DMG / DEF ignore ends for her and 衣匠. */
function clearRomance(ctx: Ctx, master: number): void {
  ctx.removeStatus(master, ROMANCE);
  for (const m of ctx.memospritesOf(master)) if (ctx.status(m, ROMANCE)) ctx.removeStatus(m, ROMANCE);
  const st = stateOf(ctx, master);
  if (st.romanceHeld) {
    st.romanceHeld = false;
    ctx.touch(master);
  }
}

// ---------------------------------------------------------------------------------------------
// 德謬歌's inherited stats and skills
// ---------------------------------------------------------------------------------------------

/** 德謬歌's panel: the memomaster's out-of-combat panel, Max HP = 昔漣's Max HP (incl. 等待於所有的過去). */
function demiurgeStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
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
  // 德謬歌初始擁有等同於昔漣 100% 生命上限的生命上限 (the talent's +% on 昔漣 already sits in her stored maxHp).
  out.HP_C = ctx.unit(master).maxHp ?? 0;
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  void char;
  return out;
}

function demiurgeStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    // base.HP is 0; percentage Max HP buffs scale the derived Max HP (昔漣's Max HP).
    HP_C: (ctx.unit(master).maxHp ?? 0) * (pool.HP_P ?? 0),
    // A3 三相的因果: 昔漣 & 德謬歌 Ice RES PEN per SPD above 180 (max 60).
    Ice_RES_PEN: A3_PARAMS[2] * Math.min(A3_PARAMS[3], Math.max(0, (ctx.stats(master).SPD ?? 0) - A3_PARAMS[0])),
  };
}

/** 風堇: whenever 德謬歌 casts a memosprite skill (either ability), she gains 2 stacks of 獻予「天空」之詩. */
function grantSkyPoem(ctx: Ctx, master: number): void {
  for (const a of ctx.alliesOf(master)) {
    if (ctx.def(a).key.split(':')[0] !== '1409' || !ctx.alive(a)) continue;
    const have = ctx.status(a, SKY_POEM);
    const stacks = Math.min(99, (have?.stacks ?? 0) + 2);
    ctx.apply(a, { id: SKY_POEM, name: '獻予「天空」之詩', kind: 'buff', maxStacks: 99, manualTurns: true, durationLabel: '風堇戰技／終結技後消耗 1 層' }, master);
    const inst = ctx.status(a, SKY_POEM);
    if (inst) {
      inst.stacks = stacks;
      ctx.touch(a);
    }
  }
}

/** 花與箭的舞曲: all enemies take 30–84% of 德謬歌's Max HP, then 真我之詩's bounces. */
function castDance(ctx: Ctx, master: number, memo: number, char: CharacterData): void {
  const st = stateOf(ctx, master);
  const l = memoSkillLv(ctx, master, memo);
  const maxHp = ctx.unit(memo).maxHp;
  const foes = ctx.enemiesOf(memo);
  if (foes.length) {
    ctx.attack(memo, foes, { element: 'Ice', kind: 'fua', baseOverride: maxHp * DANCE[l - 1], toughness: DANCE_TOUGHNESS, name: '花與箭的舞曲' }, 'fua', '花與箭的舞曲');
  }
  ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: foes, allyTargeted: false });
  grantSkyPoem(ctx, master);
  // 獻予「真我」之詩: one bounce per distinct teammate who gave 昔漣 追憶 (E4 stacks from earlier casts raise them).
  let bounces = Object.keys(st.tellers).length;
  if (bounces > 0) {
    if (eid(ctx, master) >= 1) {
      bounces += E1_BOUNCES;
      gainMotes(ctx, master, E1_MOTES, '星魂1·獻予「真我」之詩');
    }
    const row = TRUE_SELF_ROWS[l - 1];
    // E4 raises the bounce multiplier by +6 percentage points per stack (additive to the multiplier).
    const mult = row[0] + E4_PER_STACK * st.e4Stacks;
    for (let n = 0; n < bounces; n++) {
      const alive = ctx.enemiesOf(memo);
      if (!alive.length) break;
      const t = alive[Math.floor(ctx.random() * alive.length)];
      ctx.hit(memo, t, { element: 'Ice', kind: 'additional', baseOverride: maxHp * mult, name: '獻予「真我」之詩' });
    }
    // E6: 真我之詩 trigger count.
    if (eid(ctx, master) >= 6) {
      st.e6Count += 1;
      if (st.e6Count === 1) st.e6DefDown = true;
      if (st.e6Count >= 2) {
        for (const a of ctx.alliesOf(master)) if (ctx.alive(a)) ctx.advance(a, E6_ADVANCE);
      }
      syncE6DefDown(ctx, master);
    }
  }
  // E4: each 花與箭的舞曲 raises the bounce multiplier (+6% of 德謬歌's Max HP, max 24 stacks).
  if (eid(ctx, master) >= 4) st.e4Stacks = Math.min(E4_MAX_STACKS, st.e4Stacks + 1);
  // 等待於所有的過去: 德謬歌施放技能後使自身所有持續效果持續回合數減 1 (no statuses live on it).
  void char;
}

/** E6: while 德謬歌 is on the field after the first 真我之詩 trigger, enemies lose 20% DEF. */
function syncE6DefDown(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  const on = st.e6DefDown && demiurgeOnField(ctx, master) >= 0;
  for (let i = 0; i < ctx.count(); i++) {
    if (!ctx.isEnemy(i)) continue;
    const has = ctx.status(i, SEAL) !== undefined;
    if (on && !has) ctx.apply(i, { id: SEAL, name: '獻予「真我」之詩', kind: 'debuff', stats: { DEF_P: -E6_DEF_DOWN }, manualTurns: true, durationLabel: '德謬歌在場' }, master);
    else if (!on && has) ctx.removeStatus(i, SEAL);
  }
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/**
 * 德謬歌 (Demiurge), the memosprite of 昔漣. 0 SPD and 界外 (`offField`): never on the action bar and not
 * targetable; it acts only through extra turns granted by the kit.
 */
export function cyreneDemiurgeDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Ice';
  const masterOf = (ctx: Ctx, memo: number): number => ctx.def(memo).master ?? -1;

  /** 花與箭的舞曲. */
  const dance: Ability = {
    id: 'dance',
    kind: 'fua',
    name: '花與箭的舞曲',
    sp: 0,
    energy: 0,
    use: (ctx, memo) => {
      const master = masterOf(ctx, memo);
      if (master < 0 || !ctx.alive(master) || !ctx.unit(memo).alive) return;
      stateOf(ctx, master).forceDance = false;
      castDance(ctx, master, memo, char);
    },
  };

  /** 此詩，獻予一切生命. */
  const poem: Ability = {
    id: 'poem',
    kind: 'fua',
    name: '此詩，獻予一切生命',
    sp: 0,
    energy: 0,
    use: (ctx, memo, targets) => {
      const master = masterOf(ctx, memo);
      if (master < 0 || !ctx.alive(master) || !ctx.unit(memo).alive) return;
      const target = targets[0] ?? pickPoemTarget(ctx, master);
      if (target === undefined || !ctx.alive(target)) return;
      applyPoem(ctx, master, target, memo);
      ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: [target], allyTargeted: true });
      grantSkyPoem(ctx, master);
    },
  };

  const kit: Kit = {
    id: DEMIURGE_KIT_ID,
    name: '德謬歌',
    stats: (ctx, self) => demiurgeStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => demiurgeStatsFrom(ctx, self, pool),
    // 等待於所有的過去: 德謬歌的速度保持為 0 且在場時為界外.
    offField: () => true,
    abilities: { dance, poem },
    options: (ctx, self) => {
      const master = masterOf(ctx, self);
      if (master < 0 || !ctx.alive(master)) return [];
      const poemTarget = stateOf(ctx, master).forceDance ? undefined : pickPoemTarget(ctx, master);
      const out: ActionCommand[] = [];
      if (poemTarget !== undefined) out.push({ ability: 'poem', targets: [poemTarget] });
      out.push({ ability: 'dance', targets: [] });
      return out;
    },
    decide: (ctx, self) => {
      const master = masterOf(ctx, self);
      if (master >= 0 && !stateOf(ctx, master).forceDance) {
        const target = pickPoemTarget(ctx, master);
        if (target !== undefined) return { ability: 'poem', targets: [target] };
      }
      return { ability: 'dance', targets: [] };
    },
  };

  return {
    key: `${DEMIURGE_KIT_ID}:${masterIndex}`,
    name: '德謬歌',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: HP is 昔漣's Max HP (stats hook); SPD is fixed 0.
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

/** Auto policy: the highest-ATK ally that would gain a new effect from 此詩 right now. */
function pickPoemTarget(ctx: Ctx, master: number): number | undefined {
  const pool = ctx.alliesOf(master).filter((a) => a !== master && ctx.alive(a) && poemWanted(ctx, master, a));
  if (!pool.length) return undefined;
  return [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0];
}

/** True when casting 此詩 on `target` would apply a new or refreshed effect worth an automatic cast. */
function poemWanted(ctx: Ctx, master: number, target: number): boolean {
  const st = stateOf(ctx, master);
  const cid = ctx.def(target).key.split(':')[0];
  switch (cid) {
    case '8007':
    case '8008':
      return !ctx.status(target, POEM);
    case '1402':
      return !(st.romanceHeld && ctx.status(target, ROMANCE) !== undefined);
    case '1403':
      return !ctx.status(target, POEM);
    case '1404':
    case '1405':
      return true;
    case '1406':
      return !ctx.status(target, POEM);
    case '1407':
      return !ctx.status(target, 'castorice:poem');
    case '1408':
      return !ctx.status(target, 'phainon:poem');
    case '1409':
      return ctx.unit(target).energy < (ctx.def(target).maxEnergy ?? 0) - 1e-6;
    case '1410':
      return ctx.status(target, WARM) === undefined;
    case '1412': {
      for (const a of ctx.alliesOf(master)) {
        if (!ctx.alive(a)) continue;
        if ((ctx.status(a, 'cerydra:merit') || ctx.status(a, 'cerydra:noble')) && !ctx.status(a, LAW)) return true;
      }
      return false;
    }
    case '1413':
      return !ctx.status(target, 'evernight:poem');
    case '1414':
      return true;
    case '1415':
      return ctx.status(target, POEM_DMG) === undefined;
    default:
      return ctx.status(target, POEM_DMG) === undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Team aura (A3)
// ---------------------------------------------------------------------------------------------

/** A3 三相的因果: while 昔漣 is alive with SPD ≥ 180, all allies deal +20% DMG. */
export function cyreneTeamDmgAura(): Module {
  return {
    id: 'aura:1415',
    name: '昔漣·眾願啊，匯流如歌',
    modifyHit: (ctx, _self, mods, target) => {
      if (!ctx.isEnemy(target)) return;
      for (let i = 0; i < ctx.count(); i++) {
        const d = ctx.def(i);
        if (d.kit.id !== CYRENE_KIT_ID || !ctx.alive(i)) continue;
        // 天賦: 昔漣在場時，我方全體目標造成的傷害提高 10–25%（天賦 Lv，E3 +2）.
        const lv = Math.min(15, (d.skillLevels?.talent ?? 10) + ((d.eidolon ?? 0) >= 3 ? 2 : 0));
        mods.dmgBoost += TALENT_ROWS[Math.max(0, lv - 1)][1];
        // A3 三相的因果: 速度 ≥ 180 時我方全體造成傷害提高 20%.
        if ((ctx.stats(i).SPD ?? 0) >= A3_PARAMS[0] - 1e-9) mods.dmgBoost += A3_PARAMS[1];
        break;
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 昔漣
// ---------------------------------------------------------------------------------------------

export function cyreneKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';

  /** 看！是希望的起始！: +1 追憶, single-target Ice DMG equal to 25–70% of Max HP. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 0,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      gainMotes(ctx, self, 1, '普攻·看！是希望的起始！');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', cyreneLv(ctx, self, char, 'basic'), 0) }, toughness: BASIC_TOUGHNESS, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 向著愛與明天♪: +3 追憶, single-target then all-enemy 15–42% of Max HP (no Skill Point). */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: '向著愛與明天♪',
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const l = cyreneLv(ctx, self, char, 'basic');
      const row = ENHANCED_BASIC[l - 1];
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      gainMotes(ctx, self, Math.round(row[1]), '普攻·向著愛與明天♪');
      if (t === undefined || !ctx.alive(t)) return;
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: row[2] }, toughness: BASIC_TOUGHNESS, name: '向著愛與明天♪·單體' }, 'basic', '向著愛與明天♪·單體');
      const foes = ctx.enemiesOf(self);
      if (foes.length) ctx.attack(self, foes, { element: el, kind: 'basic', scaling: { HP: row[0] }, toughness: 0, name: '向著愛與明天♪·全體' }, 'basic', '向著愛與明天♪·全體');
    },
  };

  /** 盛放吧，來世的樂土: +3 追憶 and open the field for 2 turns. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: -1,
    use: (ctx, self) => {
      const l = cyreneLv(ctx, self, char, 'skill');
      gainMotes(ctx, self, Math.round(sv(char, 'skill', l, 2)), '戰技·盛放吧，來世的樂土');
      openField(ctx, self, char);
    },
  };

  /** 詩的「◦」誓約的「∞」: summon 德謬歌, enter 【往昔的漣漪】; usable once per battle. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 0,
    energyCost: 24,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const l = cyreneLv(ctx, self, char, 'ult');
      const memo = demiurgeOf(ctx, self);
      if (memo >= 0 && (!ctx.unit(memo).deployed || !ctx.alive(memo))) ctx.summonMemosprite(memo);
      // 解除自身所有負面效果.
      for (const s of [...ctx.unit(self).statuses]) if (s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control') ctx.removeStatus(self, s.id);
      // 激活全體隊友的終結技: each ally's ultimate becomes ready at once (special meters use their kit hook).
      for (const a of ctx.alliesOf(self)) {
        if (a === self || !ctx.alive(a)) continue;
        activateUltimate(ctx, a);
      }
      st.ripples = true;
      const cr = ULT_ROWS[l - 1][2];
      const spec: StatusSpec = { id: RIPPLE_CR, name: '往昔的漣漪', kind: 'buff', stats: { CR: cr }, manualTurns: true, durationLabel: '往昔的漣漪期間' };
      ctx.apply(self, spec, self);
      if (memo >= 0 && ctx.unit(memo).deployed) ctx.apply(memo, spec, self);
      openField(ctx, self, char);
      // 昔漣與德謬歌的暴擊率提高，普通攻擊強化為【向著愛與明天♪】且僅能使用該普通攻擊.
      // 德謬歌立即行動 (its first action is 此詩 when someone has not received it yet); a 故事 trigger replaces it.
      if (!addStory(ctx, self, 1)) queueDemiurge(ctx, self, false);
      if (eid(ctx, self) >= 6) for (const a of ctx.teamTargetsOf(self)) if (ctx.alive(a)) ctx.advance(a, 1);
      syncMemoHp(ctx, self);
    },
  };

  /** 一如初見的重逢: 德謬歌 immediately gets an extra turn. */
  const ultReunion: Ability = {
    id: 'ultReunion',
    kind: 'ult',
    name: '一如初見的重逢',
    energy: 0,
    energyCost: 12,
    sp: 0,
    use: (ctx, self) => {
      if (!addStory(ctx, self, 1)) queueDemiurge(ctx, self, false);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·西風盡頭，寧謐永恆：進入戰鬥後展開戰技的結界');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): CyreneState => ({ ripples: false, fieldTurns: 0, stories: 0, forceDance: false, tellers: {}, poemHeld: {}, e4Stacks: 0, e6Count: 0, e6DefDown: false, romanceHeld: false, truthTurnDone: false, oceanLv: 0, warmHeld: false, tbEnh: false, tech: false, started: false }),
    abilities: { basic, basicEnh, skill, ult, ultReunion, technique },
    // 追憶 is not ordinary Energy: nothing regenerates through abilities, being hit or kills.
    meterLabel: '追憶',
    specialGauge: {
      label: '追憶',
      ultThreshold: (ctx, self) => {
        const st = stateOf(ctx, self);
        return st.ripples ? TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][4] : TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][3];
      },
      maxCap: 27,
      acceptsExternalEnergy: false,
      activateFillAmount: (ctx, self) => {
        const st = stateOf(ctx, self);
        return st.ripples ? TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][4] : TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][3];
      },
    },
    energyGain: () => 0,
    ultThreshold: (ctx, self) => {
      const st = stateOf(ctx, self);
      return st.ripples ? TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][4] : TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][3];
    },
    ultOptions: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (!ctx.enemiesOf(self).length) return [];
      return [{ ability: st.ripples ? 'ultReunion' : 'ult', targets: [] }];
    },
    options: (ctx, self): ActionCommand[] => {
      const st = stateOf(ctx, self);
      const foes = ctx.enemiesOf(self);
      if (st.ripples) return foes.map((t) => ({ ability: 'basicEnh', targets: [t] }));
      const out: ActionCommand[] = foes.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    decide: (ctx, self): ActionCommand => {
      const st = stateOf(ctx, self);
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      // 往昔的漣漪: only the enhanced Basic may be used.
      if (st.ripples) return { ability: 'basicEnh', targets: [foes[0]] };
      // Auto policy: open the field with the Skill when it is down and SP allows; otherwise the Basic.
      if (ctx.st.sp >= 1 && st.fieldTurns <= 0) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    statsFrom: (ctx, self, pool) => {
      // A3: Ice RES PEN per SPD over 180 (max 60).
      const spd = (ctx.def(self).base.SPD ?? 0) * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      return { Ice_RES_PEN: A3_PARAMS[2] * Math.min(A3_PARAMS[3], Math.max(0, spd - A3_PARAMS[0])) };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          // A2 歲月的旅人: 2 / 3 / 6 追憶 at battle start per 黃金裔 or 記憶 teammate (excluding 昔漣).
          let mates = 0;
          for (const a of ctx.alliesOf(self)) {
            if (a === self) continue;
            const cid = ctx.def(a).key.split(':')[0];
            if (isGoldenHeir(cid) || getCharacter(cid)?.path === 'Remembrance') mates += 1;
          }
          if (mates > 0) gainMotes(ctx, self, A2_MOTES[Math.min(A2_MOTES.length - 1, mates - 1)], '行跡·歲月的旅人');
          if (eid(ctx, self) >= 2) gainMotes(ctx, self, E2_START_MOTES, '星魂2·十三種光彩，倒映明天');
          giveFuture(ctx, self);
          if (st.tech) {
            st.tech = false;
            openField(ctx, self, char);
          }
          break;
        }
        case 'turnStart': {
          if (event.unit === self) {
            // 結界持續 2 回合，昔漣每回合開始時持續回合數減 1.
            if (!event.extra && st.fieldTurns > 0) {
              st.fieldTurns -= 1;
              const inst = ctx.status(self, FIELD);
              if (st.fieldTurns <= 0) closeField(ctx, self);
              else if (inst) inst.durationLabel = `${st.fieldTurns} 回合`;
            }
            syncMemoHp(ctx, self);
            // 浪漫: once 至高之姿 is gone the 浪漫 buffs end for Aglaea and 衣匠.
            for (let i = 0; i < ctx.count(); i++) {
              if (ctx.def(i).kit.id === 'char:1402' && !ctx.status(i, 'aglaea:supreme')) clearRomance(ctx, i);
            }
            break;
          }
          // 那刻夏: after his immediate turn finishes, his next non-extra turn start removes 【真知】.
          if (!event.extra && ctx.def(event.unit).kit.id === 'char:1405' && st.truthTurnDone) {
            st.truthTurnDone = false;
            clearTruth(ctx);
          }
          break;
        }
        case 'beforeAction':
        case 'ult': {
          // 未來: a character holding it spends it when actually acting (skipped/controlled turns do not consume it) → 昔漣 gains 追憶.
          if (ctx.alive(self) && event.unit !== self && ctx.status(event.unit, FUTURE)) {
            const d = ctx.def(event.unit);
            if (d.side === 'ally' && !d.memosprite && !d.summon) {
              ctx.removeStatus(event.unit, FUTURE);
              st.tellers[String(event.unit)] = true;
              gainMotes(ctx, self, TALENT_ROWS[cyreneLv(ctx, self, char, 'talent') - 1][0], '未來');
            } else if (d.memosprite && d.master === self) {
              ctx.removeStatus(event.unit, FUTURE);
            }
          }
          break;
        }
        case 'turnEnd':
          if (!event.extra && ctx.def(event.unit).kit.id === 'char:1405' && ctx.status(event.unit, TRUTH) !== undefined) {
            st.truthTurnDone = true;
          }
          // 昔漣行動後，我方其他角色及其憶靈獲得【未來】.
          if (event.unit === self) {
            giveFuture(ctx, self);
            syncMemoHp(ctx, self);
          }
          break;
        case 'afterHit': {
          // 結界: every damage instance dealt by an ally deals extra true DMG equal to 12–30% of it.
          if (st.fieldTurns === 0 || fieldBusy || !ctx.alive(self)) break;
          const src = event.source;
          const d = ctx.def(src);
          if (d.side !== 'ally' || event.damage <= 0) break;
          fieldBusy = true;
          try {
            const ratio = fieldRatio(ctx, self, char);
            ctx.hit(src, event.target, { element: ctx.def(src).element, kind: 'additional', trueDamage: true, baseOverride: event.damage * ratio, name: '結界·真實傷害' });
          } finally {
            fieldBusy = false;
          }
          break;
        }
        case 'memospriteSummon': {
          const memo = demiurgeOf(ctx, self);
          if (event.unit === memo) {
            // 「你好，世界♪」: 德謬歌被召喚時，解除我方全體控制類負面狀態（含憶靈）.
            for (const a of ctx.teamTargetsOf(self)) {
              for (const s of [...ctx.unit(a).statuses]) if (s.kind === 'control') ctx.removeStatus(a, s.id);
            }
            syncMemoHp(ctx, self);
            addStory(ctx, self, 1);
          } else {
            // A1 記憶的淨子: 隊友的憶靈被召喚時獲得【未來】 (never consumed).
            ctx.apply(event.unit, { id: FUTURE, name: '未來', kind: 'buff', manualTurns: true, durationLabel: '憶靈持有不消耗' }, self);
            // Master-held 此詩 / 浪漫 buffs also cover a memosprite summoned after the poem.
            const poemMaster = event.master;
            if (poemMaster >= 0 && ctx.alive(poemMaster)) {
              const copy = (id: string): void => {
                const src = ctx.status(poemMaster, id);
                if (!src) return;
                const spec: StatusSpec = {
                  id,
                  name: src.name,
                  kind: src.kind,
                  stats: src.stats ? { ...src.stats } : undefined,
                  manualTurns: true,
                  durationLabel: src.durationLabel,
                };
                ctx.apply(event.unit, spec, self);
              };
              const mcid = ctx.def(poemMaster).key.split(':')[0];
              if (mcid === '8007' || mcid === '8008') copy(POEM);
              if (mcid === '1402') copy(ROMANCE);
              const dmg = ctx.status(poemMaster, POEM_DMG);
              if (dmg) {
                const spec: StatusSpec = { id: POEM_DMG, name: dmg.name, kind: 'buff', stats: dmg.stats ? { ...dmg.stats } : undefined };
                if (dmg.remaining !== undefined) spec.turns = dmg.remaining;
                else {
                  spec.manualTurns = true;
                  spec.durationLabel = dmg.durationLabel;
                }
                ctx.apply(event.unit, spec, self);
              }
            }
          }
          break;
        }
        case 'memospriteDisappear': {
          if (event.unit === demiurgeOf(ctx, self)) syncMemoHp(ctx, self);
          if (ctx.def(event.unit).kit.id === 'aglaea-garmentmaker') {
            const ag = ctx.masterOf(event.unit) ?? -1;
            if (ag >= 0 && ctx.def(ag).kit.id === 'char:1402') clearRomance(ctx, ag);
          }
          break;
        }
        case 'unitDown':
          if (event.unit === self) closeField(ctx, self);
          break;
        case 'abilityStart': {
          const cid = ctx.def(event.unit).key.split(':')[0];
          // 風堇: 施放戰技／終結技後，消耗 1 層【獻予「天空」之詩】.
          if (cid === '1409' && (event.ability === 'skill' || event.ability === 'ult')) {
            const inst = ctx.status(event.unit, SKY_POEM);
            if (inst) {
              if (inst.stacks > 1) inst.stacks -= 1;
              else ctx.removeStatus(event.unit, SKY_POEM);
              ctx.touch(event.unit);
            }
          }
          // 開拓者•記憶: 施放強化普攻後，德謬歌立即獲得 1 個額外回合并自動施放【花與箭的舞曲】.
          if ((cid === '8007' || cid === '8008') && event.ability === 'basicEnh') st.tbEnh = true;
          // 那刻夏: 下一次施放普攻、戰技時獲得【真知】 (ATK% applied on the cast).
          break;
        }
        case 'afterAttack': {
          const cid = ctx.def(event.unit).key.split(':')[0];
          // 阿格萊雅 or 衣匠 attack → consume 浪漫's one-time trigger → restore 70 Energy to Aglaea.
          // The DMG / DEF ignore buff itself persists until she leaves 【至高之姿】.
          if (st.romanceHeld && (cid === '1402' || ctx.def(event.unit).kit.id === 'aglaea-garmentmaker')) {
            let aglaea = event.unit;
            if (ctx.def(event.unit).kit.id === 'aglaea-garmentmaker') aglaea = ctx.masterOf(event.unit) ?? -1;
            if (aglaea >= 0 && ctx.status(aglaea, ROMANCE)) {
              st.romanceHeld = false;
              ctx.restoreEnergy(aglaea, 70, '獻予「浪漫」之詩');
            }
          }
          // 海瑟音: 暖流 → +60 Energy on her next attack (one-time per poem).
          if (st.warmHeld && cid === '1410' && event.kind !== 'fua' && event.kind !== 'technique' && ctx.status(event.unit, WARM)) {
            ctx.removeStatus(event.unit, WARM);
            st.warmHeld = false;
            ctx.restoreEnergy(event.unit, 60, '獻予「海洋」之詩');
          }
          // 海瑟音: after 獻予「海洋」之詩, basic/skill attacks detonate DoTs for the rest of the battle.
          if (st.oceanLv > 0 && cid === '1410' && (event.kind === 'basic' || event.kind === 'skill')) {
            const frac = event.kind === 'skill' ? lvScale(st.oceanLv, 0.4, 0.08) : lvScale(st.oceanLv, 0.3, 0.06);
            for (const t of event.targets) if (ctx.alive(t) && ctx.isEnemy(t)) detonateDots(ctx, t, frac);
          }
          // 開拓者•記憶 enhanced Basic → 德謬歌 extra turn + auto 花與箭的舞曲.
          if (st.tbEnh && (cid === '8007' || cid === '8008')) {
            st.tbEnh = false;
            if (demiurgeOnField(ctx, self) >= 0) requestDance(ctx, self);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}
