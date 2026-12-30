import type { Ability, ActionCommand, Ctx, Element, HitSpec, Kit, Stats, UnitDef } from '../../engine/src/index.ts';
import { addStats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, pick, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 遐蝶 Castorice (1407, Remembrance, Quantum) and her memosprite (憖靈) 死龍•玻呂刻斯 (the Netherwing).
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community tables for everything the generated data lacks: the enhanced Skill
 * 骸爪，冥龍之環擁 (140709), the technique 悲鳴，賜死之先聲 (140707) and 死龍's memosprite skills / talents
 * (1140701, 1140702, 1140703, 1140705, 1140706), all in `.cache/raw/mar7th/index_min/cht/character_skills.json`.
 * Energy / Skill Point / toughness columns, the bonus-ability parameters and the 新蕊 cap are not in either table;
 * they are taken from the Bilibili Wiki (`.cache/out/castorice-bili.txt`): 新蕊 cap 34000, Basic 10 toughness,
 * Skill / enhanced Skill 20 toughness, 憖靈技 10 toughness, 晦翼 5 toughness, 收容的暗潮 100% / 12%,
 * 倒置的火炬 50% / 40%, 西風的駐足 30% × 6. Both Skills are assumed to cost 1 Skill Point and nothing
 * regenerates through abilities (the meter only fills from lost HP and converted healing).
 *
 * How it plays out:
 *   - 【新蕊】 is the Energy gauge of this kit (`maxEnergy` 34000 is set in `team.ts`, the generated data carries a
 *     placeholder 120). Allies losing 1 HP grants 1 新蕊; the Ultimate needs the full meter. While 死龍 is on the
 *     field the lost HP heals 死龍 instead.
 *   - Every time an ally loses HP, 遐蝶 and 死龍 deal +10–25% DMG per stack (max 3, 3 turns).
 *   - The Skill spends 30% of every ally's current HP; while 死龍 is on the field it is replaced by the joint
 *     attack 骸爪，冥龍之環擁 (40% of the allies' HP).
 *   - The Ultimate summons 死龍 (165 SPD, Max HP = the 新蕊 cap), advances it 100% and opens the domain
 *     【遺世冥域】 (all enemies −10–25% all-type RES). 死龍 acts as backup: ally HP can only drop to 1, the excess
 *     is taken by 死龍 at 500%. On its turn 死龍 casts 擘裂冥茫的爪痕 and then repeats 燎盡黯澤的焰息, each
 *     breath spending 25% of its Max HP, until it runs dry and triggers 灼掠幽墟的晦翼 on the way out.
 *   - 月繭之庇 (team trait): once per battle an ally about to fall keeps acting under 【月繭】; at its next turn
 *     start it survives only if its HP went up or it gained a shield.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1407'] = castoriceKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1407'] = { e3: { ult: 2, talent: 2 }, e5: { skill: 2, basic: 1 } }`.
 *   2. `team.ts`: `buildAllyUnit` gives 1407 `maxEnergy` 34000; `buildTeamDefs` pushes
 *      `castoriceNetherwingDef(i, 80, getCharacter(cfg.characterId)!)` after the allies; `TECHNIQUE_TYPE_OVERRIDE`
 *      lists 1407 as attack-type.
 *
 * Approximations / known gaps:
 *   - 死龍's turn dumps every breath at once (the community rotation); the player may also spread them over its
 *     3 turns.
 *   - Non-memosprite summons (e.g. countdown markers) do not pay the Skills' HP cost; every ally target
 *     (characters and deployed memosprites, 死龍 excluded) does.
 *   - Damage that scales with 遐蝶's Max HP is dealt by 死龍 through `baseOverride` (its own HP pool is the 新蕊
 *     cap), so 死龍's hits use its inherited CRIT / DMG panel.
 *   - E1 is evaluated per target before each hit; hits that carry it are resolved one `ctx.attack` per target.
 *   - 倒置的火炬's 死龍 SPD +100% (only when a breath kills every enemy) is not modelled.
 *   - 月繭之庇 needs 遐蝶 to be alive, and an ally that is not healed / shielded by its next turn start is removed
 *     directly (no interaction with revival effects). The 月繭 check runs at every turn start of the holder.
 *   - A boss phase change clears enemy statuses and with them the domain debuff (re-applied on the next summon).
 */

/** Kit id of the 死龍 memosprite unit (the memomaster's kit is `char:1407`). */
export const NETHERWING_KIT_ID = 'castorice-netherwing';
/** 新蕊 cap at Lv80 (Bilibili Wiki infobox 能量上限; the generated `maxSp` is a placeholder). */
export const NEWBUD_CAP = 34000;
/** 昔漣 獻予「生死」之詩: allows 新蕊 to overflow to 200% and boosts the next summoned 死龍's 晦翼. */
export const CASTORICE_POEM = 'castorice:poem';

const TECHNIQUE_NAME = '悲鳴，賜死之先聲';

/** Status ids. */
const DOMAIN = 'castorice:domain';
const TALENT_STACK = 'castorice:talent';
const ROAR = 'castorice:roar';
const E4_HEAL = 'castorice:e4';
const E6_SELF = 'castorice:e6';
const E6_DRAGON = 'castorice:e6dragon';
const MOON = 'castorice:moon';

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 140709 骸爪，冥龍之環擁 (enhanced Skill), levels 1–15: [HP cost ratio, 遐蝶 HP%, 死龍 HP%]. */
const ENHANCED_SKILL: number[][] = [[0.4, 0.15, 0.25], [0.4, 0.165, 0.275], [0.4, 0.18, 0.3], [0.4, 0.195, 0.325], [0.4, 0.21, 0.35], [0.4, 0.225, 0.375], [0.4, 0.2437, 0.4062], [0.4, 0.2625, 0.4375], [0.4, 0.2812, 0.4688], [0.4, 0.3, 0.5], [0.4, 0.315, 0.525], [0.4, 0.33, 0.55], [0.4, 0.345, 0.575], [0.4, 0.36, 0.6], [0.4, 0.375, 0.625]];
/** 1140701 擘裂冥茫的爪痕 (Memosprite Skill), levels 1–10: 遐蝶 Max HP%. */
const CLAW: number[] = [0.2, 0.24, 0.28, 0.32, 0.36, 0.4, 0.44, 0.48, 0.52, 0.56];
/** 1140702 燎盡黯澤的焰息 (Memosprite Skill), levels 1–10: [HP cost ratio, first HP%, second HP%, third+ HP%, self-destruct threshold]. */
const BREATH: number[][] = [[0.25, 0.12, 0.14, 0.17, 0.25], [0.25, 0.144, 0.168, 0.204, 0.25], [0.25, 0.168, 0.196, 0.238, 0.25], [0.25, 0.192, 0.224, 0.272, 0.25], [0.25, 0.216, 0.252, 0.306, 0.25], [0.25, 0.24, 0.28, 0.34, 0.25], [0.25, 0.264, 0.308, 0.374, 0.25], [0.25, 0.288, 0.336, 0.408, 0.25], [0.25, 0.312, 0.364, 0.442, 0.25], [0.25, 0.336, 0.392, 0.476, 0.25]];
/** 1140706 灼掠幽墟的晦翼 (Memosprite Talent), levels 1–10: [HP% per hit, hits, heal HP%, heal flat]. */
const WING: number[][] = [[0.2, 6, 0.03, 400], [0.24, 6, 0.036, 480], [0.28, 6, 0.042, 560], [0.32, 6, 0.048, 640], [0.36, 6, 0.054, 720], [0.4, 6, 0.06, 800], [0.44, 6, 0.066, 880], [0.48, 6, 0.072, 960], [0.52, 6, 0.078, 1040], [0.56, 6, 0.084, 1120]];
/** 1140703 月繭廕庇的身軀: the excess an ally would lose is taken by 死龍 at 500% (same at every level). */
const BACKUP_RATIO = 5;
/** 1140705 震徹寂壤的怒嘯: on summon all allies deal +10% DMG for 3 turns (same at every level). */
const ROAR_DMG = 0.1;
const ROAR_TURNS = 3;
/** 1141517 獻予「生死」之詩: [per 1% overflow, extra per 1% overflow when ≤2 enemies], levels 1–10; threshold 2. */
const POEM_OVERFLOW_RATE: number[] = [0.0012, 0.0014, 0.0017, 0.0019, 0.0022, 0.0024, 0.0026, 0.0029, 0.0031, 0.0034];
const POEM_OVERFLOW_RATE_LOW_FOE: number[] = [0.0024, 0.0029, 0.0034, 0.0038, 0.0043, 0.0048, 0.0053, 0.0058, 0.0062, 0.0067];
const POEM_LOW_FOE_THRESHOLD = 2;

/** 140707 悲鳴，賜死之先聲 (technique): [allies' HP cost, 死龍 HP ratio of the cap, seconds, 新蕊 when 死龍 is not summoned]. */
const TECHNIQUE_PARAMS: number[] = [0.4, 0.5, 20, 0.3];
/** 1407101 收容的暗潮 (A2): [healing converted, per-target cap as a share of the 新蕊 cap]. */
const A2_PARAMS: number[] = [1, 0.12];
/** 1407102 倒置的火炬 (A4): [HP threshold, SPD%]. */
const A4_PARAMS: number[] = [0.5, 0.4];
/** 1407103 西風的駐足 (A6): [DMG per breath, max stacks]. */
const A6_PARAMS: number[] = [0.3, 6];
/** Eidolon constants. */
const E1_THRESHOLDS: number[] = [0.8, 0.5];
const E1_BOOSTS: number[] = [0.2, 0.4];
const E2_ZEAL = 2;
const E2_BUD = 0.3;
const E4_HEAL_RECEIVED = 0.2;
const E6_RES_PEN = 0.2;
const E6_EXTRA_WING_HITS = 3;

/** Toughness (Bilibili Wiki ability headers). */
const BASIC_TOUGHNESS = 10;
const SKILL_TOUGHNESS = 20;
const CLAW_TOUGHNESS = 10;
const BREATH_TOUGHNESS = 10;
const WING_TOUGHNESS = 5;
/** Safety bound for the breath loop (4 breaths without E2, 6 with it). */
const MAX_BREATHS = 12;
/** Level of 死龍's memosprite traces with every trace node taken; E3 adds +1 to the skill, E5 +1 to the talent. */
const MEMO_BASE_LEVEL = 6;

// ---------------------------------------------------------------------------------------------
// State and shared helpers
// ---------------------------------------------------------------------------------------------

interface CastoriceState {
  /** E2 以撲翼繁花加冕: 【熾意】 stacks that pay for 燎盡黯澤的焰息 instead of HP (max 2). */
  zeal: number;
  /** E2: the next enhanced Skill grants 新蕊 equal to 30% of the cap. */
  e2BudPending: boolean;
  /** Breath tier reached (0 first, 1 second, 2 third+); kept until 死龍 disappears. */
  breathTier: number;
  /** A6 西風的駐足 stacks gained in the current 死龍 turn. */
  a6: number;
  /** Turns 死龍 has taken (it disappears after 3). */
  dragonTurns: number;
  /** A2 收容的暗潮: healing converted per ally since the last unit acted. */
  converted: Record<string, number>;
  /** 灼掠幽墟的晦翼 is owed (死龍 disappeared inside another ability) / already resolved for this 死龍. */
  wingPending: boolean;
  wingDone: boolean;
  /** 月繭之庇: allies that already used it this battle, and the HP / shield state when 【月繭】 was granted. */
  moonUsed: Record<string, boolean>;
  moonHp: Record<string, number>;
  moonShield: Record<string, boolean>;
  /** Technique 悲鳴，賜死之先聲 pending at battle start. */
  tech: boolean;
  /** The generic starting-Energy ratio has been cleared (the meter only holds 新蕊). */
  started: boolean;
  /** 獻予「生死」之詩: 德謬歌's memosprite-skill level when the poem was cast (0 = inactive). */
  poemLv: number;
  /** 獻予「生死」之詩: bonus fraction applied to the next summoned 死龍's 晦翼 damage. */
  poemWingBonus: number;
}

// Guards kept outside the battle state: the optimizer structured-clones the state, and a guard that happened to
// be `true` at that instant would stay latched in the clone.
let busyDepth = 0;
let syncing = false;

/** Index of 死龍 belonging to `master` (looked up by kit id + master), or -1 when the battle has none. */
function dragonOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === NETHERWING_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** Index of 死龍 while it is on the field, else -1. */
function dragonOnField(ctx: Ctx, master: number): number {
  const dragon = dragonOf(ctx, master);
  return dragon >= 0 && ctx.alive(dragon) && ctx.unit(dragon).deployed ? dragon : -1;
}

/** The kit state lives on 遐蝶. */
function stateOf(ctx: Ctx, master: number): CastoriceState {
  return modState<CastoriceState>(ctx, master, 'char:1407');
}

/** 獻予「生死」之詩 1141517: wing multiplier increase for the overflow 新蕊 spent at a summon. */
function castoricePoemWingBonus(poemLv: number, overflowPct: number, enemiesAtSummon: number): number {
  if (poemLv <= 0 || overflowPct <= 0) return 0;
  const idx = Math.min(POEM_OVERFLOW_RATE.length, Math.max(1, Math.round(poemLv))) - 1;
  const per = POEM_OVERFLOW_RATE[idx] + (enemiesAtSummon <= POEM_LOW_FOE_THRESHOLD ? POEM_OVERFLOW_RATE_LOW_FOE[idx] : 0);
  return overflowPct * per;
}

/** 昔漣 獻予「生死」之詩: 新蕊 may overflow to 200% for the rest of the battle. */
export function castoriceApplyPoem(ctx: Ctx, target: number, poemLv: number, source = -1): void {
  if (!ctx.alive(target)) return;
  const st = stateOf(ctx, target);
  st.poemLv = Math.min(10, Math.max(1, Math.round(poemLv)));
  ctx.apply(target, { id: CASTORICE_POEM, name: '獻予「生死」之詩', kind: 'buff', manualTurns: true, durationLabel: '整場生效' }, source);
  ctx.touch(target);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: ult +2, talent +2; E5: skill +2, basic +1). */
function castoriceLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 3 ? 2 : 0));
}

/** 憖靈技 level of 死龍 (爪痕 / 焰息): base 6, +1 at E3 (`skillLevels.skill` of the memosprite overrides the base). */
function memoSkillLv(ctx: Ctx, master: number, dragon: number): number {
  const base = ctx.def(dragon).skillLevels?.skill ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** 憖靈天賦 level of 死龍 (晦翼): base 6, +1 at E5 (`skillLevels.talent` overrides the base). */
function memoTalentLv(ctx: Ctx, master: number, dragon: number): number {
  const base = ctx.def(dragon).skillLevels?.talent ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** E1 雪地的聖女，付記憶入殮: extra final DMG against targets at or below 80% / 50% HP. */
function e1Boost(ctx: Ctx, master: number, target: number): number {
  if (eid(ctx, master) < 1) return 0;
  const u = ctx.unit(target);
  const ratio = u.hp / Math.max(1e-9, u.maxHp);
  for (let k = E1_THRESHOLDS.length - 1; k >= 0; k--) {
    if (ratio <= E1_THRESHOLDS[k] + 1e-9) return E1_BOOSTS[k];
  }
  return 0;
}

/** Add 新蕊 (the Energy gauge of this kit); the meter is capped at `maxEnergy` (200% with 獻予「生死」之詩). */
function addBud(ctx: Ctx, master: number, amount: number): void {
  if (amount <= 0 || !ctx.alive(master)) return;
  const st = stateOf(ctx, master);
  const cap = ctx.def(master).maxEnergy * (st.poemLv > 0 ? 2 : 1);
  const u = ctx.unit(master);
  u.energy = Math.min(cap, u.energy + amount);
  ctx.touch(master);
}

/** 天賦 掌心淌過的荒蕪: an ally lost HP → +1 stack of DMG for 遐蝶 and 死龍 (max 3, 3 turns). */
function addTalentStack(ctx: Ctx, master: number, char: CharacterData): void {
  const tl = castoriceLv(ctx, master, char, 'talent');
  const per = sv(char, 'talent', tl, 1);
  const max = Math.round(sv(char, 'talent', tl, 2));
  const turns = Math.round(sv(char, 'talent', tl, 3));
  const inst = ctx.status(master, TALENT_STACK);
  if (inst && inst.stacks >= max) {
    inst.remaining = turns;
    ctx.touch(master);
    return;
  }
  ctx.apply(master, { id: TALENT_STACK, name: '掌心淌過的荒蕪', kind: 'buff', stats: { DMG_P: per }, maxStacks: max, turns }, master);
}

/** An ally lost HP: 新蕊 (or 死龍's HP while it is on the field) and a Talent stack. */
function onAllyHpLoss(ctx: Ctx, master: number, char: CharacterData, unit: number, amount: number): void {
  if (amount <= 0 || !ctx.alive(master)) return;
  addTalentStack(ctx, master, char);
  const dragon = dragonOnField(ctx, master);
  if (dragon < 0) {
    addBud(ctx, master, amount);
    return;
  }
  // 除死龍以外我方全體每損失1點生命值會轉化為死龍同等的生命值.
  if (unit === dragon) return;
  const d = ctx.unit(dragon);
  d.hp = Math.min(d.maxHp, d.hp + amount);
  ctx.touch(dragon);
}

/** Spread the current Talent stacks to 死龍 (domain effect of the Ultimate). */
function talentBoost(ctx: Ctx, master: number): number {
  const inst = ctx.status(master, TALENT_STACK);
  if (!inst) return 0;
  return (inst.stacks ?? 1) * (inst.stats?.DMG_P ?? 0);
}

/** 遺世冥域: all enemies lose all-type RES while 死龍 is on the field. */
function syncDomain(ctx: Ctx, master: number, char: CharacterData): void {
  if (syncing) return;
  syncing = true;
  try {
    const dragon = dragonOnField(ctx, master);
    const value = dragon >= 0 ? sv(char, 'ult', castoriceLv(ctx, master, char, 'ult'), 3) : 0;
    for (let i = 0; i < ctx.count(); i++) {
      if (!ctx.isEnemy(i)) continue;
      const inst = ctx.status(i, DOMAIN);
      if (value > 0) {
        if (inst) {
          if (Math.abs((inst.stats?.RES_PEN ?? 0) - value) > 1e-12) {
            inst.stats = { RES_PEN: value };
            ctx.touch(i);
          }
        } else {
          ctx.apply(i, { id: DOMAIN, name: '遺世冥域', kind: 'debuff', stats: { RES_PEN: value }, manualTurns: true, durationLabel: '死龍在場' }, master);
        }
      } else if (inst) {
        ctx.removeStatus(i, DOMAIN);
      }
    }
  } finally {
    syncing = false;
  }
}

/** E4 擁悲憐哀歌安眠: while 遐蝶 is in the team, ally targets receive 20% more healing. */
function syncE4(ctx: Ctx, master: number): void {
  if (eid(ctx, master) < 4) return;
  for (const a of ctx.teamTargetsOf(master)) {
    if (ctx.alive(a) && !ctx.status(a, E4_HEAL)) ctx.apply(a, { id: E4_HEAL, name: '擁悲憐哀歌安眠', kind: 'buff', stats: { HEAL_RECEIVED: E4_HEAL_RECEIVED }, manualTurns: true, durationLabel: '遐蝶在場' }, master);
  }
}

/** Bring 死龍 onto the field (or refill it), advance it 100%, open the domain and apply the summon effects. */
function summonDragon(ctx: Ctx, master: number, char: CharacterData, hpRatio = 1, overflowPct = 0): void {
  const st = stateOf(ctx, master);
  const dragon = dragonOf(ctx, master);
  if (dragon < 0) return;
  st.wingDone = false;
  st.wingPending = false;
  st.breathTier = 0;
  st.a6 = 0;
  st.dragonTurns = 0;
  // 獻予「生死」之詩: the overflow 新蕊 consumed at this summon raises this 死龍's 晦翼 multiplier.
  st.poemWingBonus = castoricePoemWingBonus(st.poemLv, overflowPct, ctx.enemiesOf(master).filter((e) => ctx.alive(e)).length);
  let fresh: boolean;
  if (ctx.alive(dragon) && ctx.unit(dragon).deployed) {
    ctx.unit(dragon).hp = ctx.unit(dragon).maxHp;
    ctx.touch(dragon);
    fresh = false;
  } else {
    fresh = ctx.summonMemosprite(dragon, { hpRatio });
    if (!fresh) return;
  }
  ctx.advance(dragon, 1);
  syncDomain(ctx, master, char);
  if (eid(ctx, master) >= 6) ctx.apply(dragon, { id: E6_DRAGON, name: '待流年奔湧破繭', kind: 'buff', stats: { Quantum_RES_PEN: E6_RES_PEN }, manualTurns: true, durationLabel: '死龍在場' }, master);
  if (fresh) {
    // 震徹寂壤的怒嘯: 死龍被召喚時，我方全體造成的傷害提高10%，持續3回合（含死龍自身與其他憶靈）.
    for (const a of ctx.teamTargetsOf(master)) {
      if (ctx.alive(a)) ctx.apply(a, { id: ROAR, name: '震徹寂壤的怒嘯', kind: 'buff', stats: { DMG_P: ROAR_DMG }, turns: ROAR_TURNS }, master);
    }
    // E2 以撲翼繁花加冕: 2 層【熾意】 and 遐蝶 advances 100%.
    if (eid(ctx, master) >= 2) {
      st.zeal = E2_ZEAL;
      ctx.advance(master, 1);
    }
  }
}

/** 灼掠幽墟的晦翼: when 死龍 disappears, random single-target hits plus a team heal. */
function runWing(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  st.wingPending = false;
  st.wingDone = true;
  if (!ctx.alive(master)) return;
  const dragon = dragonOf(ctx, master);
  const row = WING[(dragon >= 0 ? memoTalentLv(ctx, master, dragon) : MEMO_BASE_LEVEL) - 1];
  const wingMult = row[0] * (1 + st.poemWingBonus);
  st.poemWingBonus = 0;
  const hits = Math.round(row[1]) + (eid(ctx, master) >= 6 ? E6_EXTRA_WING_HITS : 0);
  const name = '灼掠幽墟的晦翼';
  for (let n = 0; n < hits; n++) {
    const t = pick(ctx, ctx.enemiesOf(master));
    if (t === undefined) break;
    const boost = e1Boost(ctx, master, t);
    ctx.attack(master, t, { element: 'Quantum', kind: 'fua', scaling: { HP: wingMult }, toughness: WING_TOUGHNESS, ...(boost > 0 ? { finalDmg: boost } : {}), name }, 'fua', name);
  }
  // 同時為我方全體回復等同於遐蝶 #3[i]% 生命上限 + #4[i] 點的生命值.
  for (const a of ctx.teamTargetsOf(master)) {
    if (ctx.alive(a)) ctx.heal(master, a, { HP: row[2] }, row[3]);
  }
  ctx.note(`天賦·灼掠幽墟的晦翼：${hits} 次隨機單體傷害，並為全體回復生命`);
}

/** Resolve a deferred 晦翼 when no other ability is resolving. */
function flushWing(ctx: Ctx, master: number): void {
  const st = stateOf(ctx, master);
  if (st.wingPending && busyDepth === 0) runWing(ctx, master);
}

/** Take HP from 死龍; at 0 it disappears (and owes a 晦翼). */
function hurtDragon(ctx: Ctx, master: number, dragon: number, amount: number): void {
  const u = ctx.unit(dragon);
  if (!u.alive) return;
  u.hp -= amount;
  ctx.touch(dragon);
  if (u.hp <= 1e-9) ctx.dismissMemosprite(dragon);
  void master;
}

/** Both Skills: consume `ratio` of every ally target's current HP (never below 1; 死龍 excluded). Returns the HP lost in total. */
function drainAllies(ctx: Ctx, master: number, ratio: number): number {
  const dragon = dragonOf(ctx, master);
  let total = 0;
  for (const a of ctx.teamTargetsOf(master)) {
    if (!ctx.alive(a) || a === dragon) continue;
    total += ctx.consumeHp(a, ctx.unit(a).hp * ratio, master);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------
// 死龍's inherited stats
// ---------------------------------------------------------------------------------------------

/** 死龍's panel: the memomaster's out-of-combat panel (traces, relics, light cone) except HP (the 新蕊 cap) and SPD (fixed 165). */
function dragonStats(ctx: Ctx, self: number): Stats | undefined {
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
  // 死龍初始擁有等同於【新蕊】上限100%的固定生命上限.
  out.HP_C = ctx.def(master).maxEnergy;
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

function dragonStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    // base.HP is 0; percentage Max HP buffs (e.g. 風堇's 雨過天晴, 救世主 4pc) scale the 新蕊-based HP.
    HP_C: ctx.def(master).maxEnergy * (pool.HP_P ?? 0),
  };
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/**
 * 死龍•玻呂刻斯 (Netherwing), the memosprite of 遐蝶. Not on the field at battle start: the kit's Ultimate /
 * technique summon it. `summon: true` + `memosprite: true`: enemies can target it and it backs the allies up.
 * Its damage is emitted with kind 'fua' (the engine has no memosprite-skill kind).
 */
export function castoriceNetherwingDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Quantum';

  /**
   * 死龍's turn: 擘裂冥茫的爪痕 once, then 燎盡黯澤的焰息 repeated until its HP runs out — the last breath drops
   * it to 1 HP and triggers 灼掠幽墟的晦翼. Each breath costs 25% of its Max HP (E2 【熾意】 pays for it instead).
   */
  const onslaught: Ability = {
    id: 'onslaught',
    kind: 'fua',
    name: '擘裂冥茫的爪痕',
    sp: 0,
    energy: 0,
    use: (ctx, dragon) => {
      const master = ctx.def(dragon).master ?? -1;
      if (master < 0 || !ctx.alive(master) || !ctx.unit(dragon).alive) return;
      const st = stateOf(ctx, master);
      const e6 = eid(ctx, master) >= 6;
      const maxHp = ctx.unit(master).maxHp;
      const clawName = '擘裂冥茫的爪痕';
      const breathName = '燎盡黯澤的焰息';
      const hitAll = (mult: number, toughness: number, kind: 'fua' | 'skill', name: string, extra: Partial<HitSpec>): void => {
        for (const t of ctx.enemiesOf(dragon)) {
          if (!ctx.alive(t)) continue;
          const boost = e1Boost(ctx, master, t);
          ctx.attack(dragon, t, { element: el, kind, baseOverride: maxHp * mult, toughness, ...(e6 ? { toughnessFactor: 1 } : {}), ...(boost > 0 ? { finalDmg: boost } : {}), ...extra, name }, kind, name);
        }
      };
      // 擘裂冥茫的爪痕: 20–56% of 遐蝶's Max HP to all enemies.
      hitAll(CLAW[memoSkillLv(ctx, master, dragon) - 1], CLAW_TOUGHNESS, 'fua', clawName, {});
      const row = BREATH[memoSkillLv(ctx, master, dragon) - 1];
      const u = ctx.unit(dragon);
      for (let n = 0; n < MAX_BREATHS && u.alive && ctx.enemiesOf(dragon).length > 0; n++) {
        const mult = st.breathTier <= 0 ? row[1] : st.breathTier === 1 ? row[2] : row[3];
        const a6Boost = A6_PARAMS[0] * st.a6;
        // 現有生命值小於等於自身生命上限25%時，發動該技能會主動將生命值降至1點後觸發晦翼.
        const last = u.hp <= u.maxHp * row[4] + 1e-9;
        if (last) {
          u.hp = 1;
          ctx.touch(dragon);
        } else if (st.zeal > 0) {
          st.zeal -= 1;
        } else {
          hurtDragon(ctx, master, dragon, u.maxHp * row[0]);
          if (!u.alive) break;
        }
        hitAll(mult, BREATH_TOUGHNESS, 'fua', breathName, a6Boost > 0 ? { dmgBoost: a6Boost } : {});
        st.breathTier = Math.min(2, st.breathTier + 1);
        // A6 西風的駐足: each breath adds +30% DMG (max 6) until the end of this turn.
        st.a6 = Math.min(Math.round(A6_PARAMS[1]), st.a6 + 1);
        ctx.emit({ type: 'memospriteSkill', unit: dragon, master, targets: ctx.enemiesOf(dragon), allyTargeted: false });
        if (last) {
          ctx.dismissMemosprite(dragon);
          break;
        }
      }
    },
  };

  const kit: Kit = {
    id: NETHERWING_KIT_ID,
    name: '死龍',
    stats: (ctx, self) => dragonStats(ctx, self),
    statsFrom: (ctx, self, pool) => dragonStatsFrom(ctx, self, pool),
    // 月繭廕庇的身軀: while 死龍 is on the field it backs the allies up — HP an ally would lose below 1 is
    // taken by 死龍 at 500%.
    absorbExcessHpLoss: (ctx, self, target, excess) => {
      if (target === self || !ctx.unit(self).alive) return excess;
      hurtDragon(ctx, ctx.def(self).master ?? -1, self, excess * BACKUP_RATIO);
      return 0;
    },
    abilities: { onslaught },
    options: () => [{ ability: 'onslaught', targets: [] }],
    decide: () => ({ ability: 'onslaught', targets: [] }),
  };

  return {
    key: `${NETHERWING_KIT_ID}:${masterIndex}`,
    name: '死龍',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: HP is the 新蕊 cap (stats hook), SPD is the fixed 165; the rest is inherited.
    base: { HP: 0, ATK: 0, DEF: 0, SPD: sv(char, 'ult', 1, 0) },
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
// 遐蝶
// ---------------------------------------------------------------------------------------------

export function castoriceKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';

  /** 哀悼，死海之漣漪: Quantum DMG equal to #1[i]% of 遐蝶's Max HP to one enemy. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 0,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', castoriceLv(ctx, self, char, 'basic'), 0) }, toughness: BASIC_TOUGHNESS, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 緘默，幽蝶之輕撫: 30% of every ally's current HP; Blast scaled from 遐蝶's Max HP. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: -1,
    use: (ctx, self, targets) => {
      const l = castoriceLv(ctx, self, char, 'skill');
      drainAllies(ctx, self, sv(char, 'skill', l, 0));
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      ctx.attack(self, t, { element: el, kind: 'skill', scaling: { HP: sv(char, 'skill', l, 1) }, toughness: SKILL_TOUGHNESS, name: char.skills.skill?.name }, 'skill', char.skills.skill?.name);
      const adjacent = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      if (adjacent.length) ctx.attack(self, adjacent, { element: el, kind: 'skill', scaling: { HP: sv(char, 'skill', l, 2) }, toughness: SKILL_TOUGHNESS / 2, name: `${char.skills.skill?.name}·相鄰` }, 'skill', `${char.skills.skill?.name}·相鄰`);
    },
  };

  /** 骸爪，冥龍之環擁: 40% of the allies' current HP; joint attack of 遐蝶 and 死龍 on all enemies. */
  const skillEnh: Ability = {
    id: 'skillEnh',
    kind: 'skill',
    name: '骸爪，冥龍之環擁',
    energy: 0,
    sp: -1,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const row = ENHANCED_SKILL[castoriceLv(ctx, self, char, 'skill') - 1];
      drainAllies(ctx, self, row[0]);
      const dragon = dragonOnField(ctx, self);
      const name = '骸爪，冥龍之環擁';
      for (const t of ctx.enemiesOf(self)) {
        if (!ctx.alive(t)) continue;
        const boost = e1Boost(ctx, self, t);
        ctx.attack(self, t, { element: el, kind: 'skill', scaling: { HP: row[1] }, toughness: SKILL_TOUGHNESS / 2, ...(boost > 0 ? { finalDmg: boost } : {}), name: `${name}·遐蝶` }, 'skill', `${name}·遐蝶`);
        if (dragon >= 0 && ctx.unit(dragon).alive) {
          ctx.attack(dragon, t, { element: el, kind: 'skill', baseOverride: ctx.unit(self).maxHp * row[2], toughness: SKILL_TOUGHNESS / 2, ...(boost > 0 ? { finalDmg: boost } : {}), name: `${name}·死龍` }, 'skill', `${name}·死龍`);
        }
      }
      // E2: the next enhanced Skill after a summon grants 新蕊 equal to 30% of the cap.
      if (st.e2BudPending) {
        st.e2BudPending = false;
        addBud(ctx, self, E2_BUD * ctx.def(self).maxEnergy);
      }
    },
  };

  /** 亡喉怒哮，甦生之頌鈴: summon 死龍 (advanced 100%) and open 【遺世冥域】. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 0,
    energyCost: NEWBUD_CAP,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      // 獻予「生死」之詩: the Ultimate still costs 100% 新蕊; the remaining meter (the overflow above
      // 100%, up to another 100%) is consumed when the summon pulls 死龍 in, boosting its 晦翼.
      let overflowPct = 0;
      if (st.poemLv > 0) {
        const u = ctx.unit(self);
        const overflow = Math.min(NEWBUD_CAP, Math.max(0, u.energy));
        if (overflow > 0) {
          u.energy = 0;
          ctx.touch(self);
          overflowPct = (overflow / NEWBUD_CAP) * 100;
        }
      }
      summonDragon(ctx, self, char, sv(char, 'ult', castoriceLv(ctx, self, char, 'ult'), 2), overflowPct);
      if (eid(ctx, self) >= 2) st.e2BudPending = true;
      ctx.note(`終結技·亡喉怒哮，甦生之頌鈴：召喚死龍並展開境界【遺世冥域】（敵方全抗 −${(sv(char, 'ult', castoriceLv(ctx, self, char, 'ult'), 3) * 100).toFixed(1)}%）`);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·悲鳴，賜死之先聲：進入戰鬥後召喚死龍（新蕊上限 50% 生命）並展開境界【遺世冥域】');
    },
  };

  const dragonReady = (ctx: Ctx, self: number): boolean => dragonOnField(ctx, self) >= 0;

  return {
    id,
    name: char.name,
    createState: (): CastoriceState => ({ zeal: 0, e2BudPending: false, breathTier: 0, a6: 0, dragonTurns: 0, converted: {}, wingPending: false, wingDone: false, moonUsed: {}, moonHp: {}, moonShield: {}, tech: false, started: false, poemLv: 0, poemWingBonus: 0 }),
    abilities: { basic, skill, skillEnh, ult, technique },
    // 新蕊 is not ordinary Energy: nothing regenerates through abilities, being hit or kills.
    meterLabel: '新蕊',
    specialGauge: {
      label: '新蕊',
      ultThreshold: NEWBUD_CAP,
      maxCap: (ctx, self) => NEWBUD_CAP * (stateOf(ctx, self).poemLv > 0 ? 2 : 1),
      acceptsExternalEnergy: false,
      activateFillAmount: NEWBUD_CAP,
    },
    energyGain: () => 0,
    // 獻予「生死」之詩: 新蕊 may overflow to 200%, while the Ultimate still needs and spends 100%.
    maxEnergy: (ctx, self) => ctx.def(self).maxEnergy * (stateOf(ctx, self).poemLv > 0 ? 2 : 1),
    ultThreshold: () => NEWBUD_CAP,
    options: (ctx, self): ActionCommand[] => {
      const skillAbility = dragonReady(ctx, self) ? 'skillEnh' : 'skill';
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: skillAbility, targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) return { ability: dragonReady(ctx, self) ? 'skillEnh' : 'skill', targets: [foes[0]] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    stats: (ctx, self): Stats | undefined => {
      // A4 倒置的火炬: 現有生命值 ≥ 50% 時，速度提高 40%.
      const u = ctx.unit(self);
      return u.hp >= u.maxHp * A4_PARAMS[0] - 1e-9 ? { SPD_P: A4_PARAMS[1] } : undefined;
    },
    modifyHit: (ctx, self, mods) => {
      mods.dmgBoost += talentBoost(ctx, self);
    },
    modifyMemospriteHit: (ctx, self, _memo, mods) => {
      // 遺世冥域: 若遐蝶持有天賦的造成傷害提高效果，使該效果擴散至死龍.
      if (dragonOnField(ctx, self) >= 0) mods.dmgBoost += talentBoost(ctx, self);
    },
    // 月繭之庇 (team trait): once per battle an ally about to be defeated keeps acting under 【月繭】.
    preventDeath: (ctx, self, target) => {
      const st = stateOf(ctx, self);
      if (!ctx.alive(self) || st.moonUsed[String(target)] || ctx.status(target, MOON)) return false;
      st.moonUsed[String(target)] = true;
      ctx.unit(target).hp = 1;
      st.moonHp[String(target)] = 1;
      st.moonShield[String(target)] = false;
      ctx.apply(target, { id: MOON, name: '月繭', kind: 'buff', manualTurns: true, durationLabel: '下次回合開始時檢查' }, self);
      ctx.note(`月繭之庇：${ctx.def(target).name} 暫時延後陷入無法戰鬥狀態（本場戰鬥僅 1 次）`);
      return true;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart':
          // The meter only holds 新蕊: clear the generic starting-Energy ratio.
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          if (eid(ctx, self) >= 6) ctx.apply(self, { id: E6_SELF, name: '待流年奔湧破繭', kind: 'buff', stats: { Quantum_RES_PEN: E6_RES_PEN }, manualTurns: true, durationLabel: '常駐' }, self);
          syncE4(ctx, self);
          if (st.tech) {
            st.tech = false;
            summonDragon(ctx, self, char, TECHNIQUE_PARAMS[1]);
            // 進入戰鬥後，消耗除死龍以外的我方全體 40% 現有生命值.
            drainAllies(ctx, self, TECHNIQUE_PARAMS[0]);
          }
          break;
        case 'waveStart':
          syncE4(ctx, self);
          syncDomain(ctx, self, char);
          break;
        case 'memospriteSummon':
          // E4 covers memosprites summoned mid-battle too.
          syncE4(ctx, self);
          break;
        case 'enemyEnter':
          syncDomain(ctx, self, char);
          break;
        case 'hpLoss': {
          const d = ctx.def(event.unit);
          // 我方全體（含其他憶靈）每損失 1 點生命值：天賦層數 + 新蕊／死龍生命轉化.
          if (d.side !== 'ally' || (d.summon && !d.memosprite)) break;
          onAllyHpLoss(ctx, self, char, event.unit, event.amount);
          break;
        }
        case 'heal': {
          // A2 收容的暗潮: healing received by allies (死龍 excluded) becomes 新蕊 / 死龍 HP, 12% of the cap per ally.
          if (event.amount <= 0) break;
          const t = event.target;
          const d = ctx.def(t);
          if (d.side !== 'ally' || (d.summon && !d.memosprite) || d.kit.id === NETHERWING_KIT_ID || !ctx.alive(self)) break;
          const cap = A2_PARAMS[1] * ctx.def(self).maxEnergy;
          const key = String(t);
          const room = Math.max(0, cap - (st.converted[key] ?? 0));
          const value = Math.min(room, event.amount * A2_PARAMS[0]);
          if (value <= 0) break;
          st.converted[key] = (st.converted[key] ?? 0) + value;
          const dragon = dragonOnField(ctx, self);
          if (dragon < 0) addBud(ctx, self, value);
          else {
            const du = ctx.unit(dragon);
            du.hp = Math.min(du.maxHp, du.hp + value);
            ctx.touch(dragon);
          }
          break;
        }
        case 'abilityStart':
          // Another unit's ability is resolving: a 晦翼 owed in the meantime waits for it to finish.
          if (event.unit !== self) busyDepth += 1;
          break;
        case 'abilityEnd':
          if (event.unit !== self) busyDepth = Math.max(0, busyDepth - 1);
          flushWing(ctx, self);
          break;
        case 'memospriteDisappear': {
          const dragon = dragonOf(ctx, self);
          if (event.unit !== dragon) break;
          st.zeal = 0;
          syncDomain(ctx, self, char);
          if (!st.wingDone) {
            st.wingPending = true;
            flushWing(ctx, self);
          }
          break;
        }
        case 'turnStart':
          busyDepth = 0;
          flushWing(ctx, self);
          // 月繭之庇: at the holder's next turn start it survives only if its HP went up or it gained a shield.
          if (ctx.status(event.unit, MOON) && event.unit !== self) {
            const key = String(event.unit);
            const u = ctx.unit(event.unit);
            const saved = u.hp > (st.moonHp[key] ?? 1) + 1e-9 || st.moonShield[key] === true;
            ctx.removeStatus(event.unit, MOON);
            if (!saved && ctx.alive(event.unit)) {
              u.hp = 0;
              u.alive = false;
              u.statuses = [];
              ctx.touch(event.unit);
              for (const m of ctx.memospritesOf(event.unit)) ctx.dismissMemosprite(m);
              ctx.note(`${ctx.def(event.unit).name} 的【月繭】解除：生命值未提高且未獲得護盾，陷入無法戰鬥狀態`);
              ctx.emit({ type: 'unitDown', unit: event.unit, source: -1 });
            }
          }
          break;
        case 'turnEnd':
          // A2: 任意單位行動後重置所有單位累積的轉化值.
          st.converted = {};
          busyDepth = 0;
          if (event.unit === dragonOnField(ctx, self)) {
            st.a6 = 0;
            st.dragonTurns += 1;
            // 死龍 3 個回合後消失.
            if (st.dragonTurns >= Math.round(sv(char, 'ult', castoriceLv(ctx, self, char, 'ult'), 1))) ctx.dismissMemosprite(event.unit);
          }
          flushWing(ctx, self);
          break;
        case 'shieldApplied':
          if (ctx.status(event.target, MOON)) st.moonShield[String(event.target)] = true;
          break;
        default:
          break;
      }
    },
  };
}
