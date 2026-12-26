import type { Ability, ActionCommand, Ctx, Element, Kit, Stats, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { addStats, isAttack } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, pick, skLevel, sv, svp, type SkillKind } from './helpers.ts';

/**
 * 開拓者•記憶 Trailblazer • Remembrance (8007 / 8008, Remembrance, Ice) and the memosprite 迷迷 (Mem).
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and from the raw community-wiki tables `.cache/raw/mar7th/index_min/cht`
 * (`character_skills.json`, `character_skill_trees.json`) for everything the generated data lacks: the
 * enhanced Basic ATK 明天，一同寫下！ (800708), the technique 記憶如往日重現 (800707), 迷迷's memosprite
 * skill / talent (1800701, 1800703, 1800705, 1800706, 1800707) and the bonus-ability parameters
 * (8007101–8007103, 8007501). The tables below were copied mechanically from those files
 * (`.cache/scripts/tbrem-tables.mjs` prints them, `tbrem-verify-tables.mjs` diffs them against this file).
 *
 * General memosprite rules that the character text does not spell out (community wiki "Memosprite" /
 * "Memosprite Skill" overviews, KeqingMains memosprite mechanics):
 *   - a memosprite inherits its memomaster's base stats (relic / light-cone panel stats included); in-combat
 *     statuses are tracked separately; "all allies" effects include memosprites;
 *   - a memosprite has no Energy gauge: using a Memosprite Skill restores 10 base Energy to the memomaster
 *     (the wiki lists "Generation: 10" on both of 迷迷's skills), as does being attacked or defeating an enemy;
 *   - "Summon memosprite" while it is already on the field dispels its crowd-control debuffs.
 *
 * Engine integration this kit needs (nothing else in the repo had to change for the kit itself):
 *   1. `registry.ts`: `KIT_BUILDERS['8007'] = KIT_BUILDERS['8008'] = trailblazerRemembranceKit`, plus
 *      `EIDOLON_SKILL_LEVEL_BONUS['8007' | '8008'] = { e3: { skill: 2, talent: 2 }, e5: { ult: 2, basic: 1 } }`;
 *      `index.ts`: `export * from './trailblazerRemembrance.ts'`.
 *   2. `team.ts` `buildTeamDefs`: after the allies, `if (cfg.characterId === '8007' || cfg.characterId === '8008') defs.push(mimiMemospriteDef(i, 80, getCharacter(cfg.characterId)!))`
 *      (before the enemies, so the master index is the ally index). Without it the kit still runs, but the
 *      Skill / Ultimate cannot summon and the enhanced Basic never becomes available.
 *   3. Optional: a memosprite skill-level control. The memosprite unit reads `skillLevels.skill` /
 *      `skillLevels.talent` of its own def as the 憶靈技 / 憶靈天賦 levels (default 6).
 */

/** Kit id of the 迷迷 memosprite unit (the memomaster's kit is `char:8007` / `char:8008`). */
export const MIMI_KIT_ID = 'tb-mimi';

/** Technique name: the generated data only holds the generic 攻擊 placeholder (MazeNormal); raw 800707. */
const TECHNIQUE_NAME = '記憶如往日重現';

/** Status ids. */
const CHEER = 'tb:rem:cheer';
/** E1 現在的記敘者: the 聲援 of a holder also applies to its memosprite / memomaster. */
const CHEER_LINK = 'tb:rem:cheerLink';
/** Memosprite talent 夥伴！一起！: team-wide CRIT DMG while 迷迷 is on the field. */
const MEMO_CD_AURA = 'tb:rem:memoCd';
/** Tag on a 【迷迷的聲援】 instance that received the E4 +6% bonus. */
const E4_TAG = 'e4';

/**
 * Damage instances that do not proc 【迷迷的聲援】: the proc itself, other additional damage, and break damage.
 * APPROXIMATION: the text only says "every 1 instance of DMG dealt"; DoT ticks and Elation DMG are counted.
 */
const CHEER_EXCLUDED_KINDS = new Set(['additional', 'break', 'superBreak']);

// ---------------------------------------------------------------------------------------------
// Raw tables (level-major; row n = level n)
// ---------------------------------------------------------------------------------------------

/** 800708 明天，一同寫下！ (enhanced Basic ATK), levels 1–10: [Trailblazer ATK%, 迷迷 ATK%, Charge%]. */
const ENHANCED_BASIC: number[][] = [[0.6, 0.6, 0.1], [0.72, 0.72, 0.1], [0.84, 0.84, 0.1], [0.96, 0.96, 0.1], [1.08, 1.08, 0.1], [1.2, 1.2, 0.1], [1.32, 1.32, 0.1], [1.44, 1.44, 0.1], [1.56, 1.56, 0.1], [1.68, 1.68, 0.1]];
/** 1800701 壞人！麻煩！ (Memosprite Skill), levels 1–10: [ATK% per bounce, bounces, AoE ATK%]. */
const MEMO_BADDIES: number[][] = [[0.18, 4, 0.45], [0.216, 4, 0.54], [0.252, 4, 0.63], [0.288, 4, 0.72], [0.324, 4, 0.81], [0.36, 4, 0.9], [0.396, 4, 0.99], [0.432, 4, 1.08], [0.468, 4, 1.17], [0.504, 4, 1.26]];
/** 1800707 我會！幫你！ (Memosprite Skill), levels 1–10: [true DMG %, duration (turns), action advance]. */
const MEMO_HELP: number[][] = [[0.18, 3, 1], [0.2, 3, 1], [0.22, 3, 1], [0.24, 3, 1], [0.26, 3, 1], [0.28, 3, 1], [0.3, 3, 1], [0.32, 3, 1], [0.34, 3, 1], [0.36, 3, 1]];
/** 1800703 夥伴！一起！ (Memosprite Talent), levels 1–10: [× 迷迷 CRIT DMG, + flat CRIT DMG] for all allies. */
const MEMO_TALENT: number[][] = [[0.06, 0.12], [0.072, 0.144], [0.084, 0.168], [0.096, 0.192], [0.108, 0.216], [0.12, 0.24], [0.132, 0.264], [0.144, 0.288], [0.156, 0.312], [0.168, 0.336]];
/** 1800705 迷迷，加油！: Charge gained when 迷迷 is summoned (50% at every level). */
const MEMO_SUMMON_CHARGE = 0.5;
/** 1800706 遺憾……不留: Trailblazer's action advance when 迷迷 disappears (25% at every level). */
const MEMO_DISAPPEAR_ADVANCE = 0.25;
/** 800707 記憶如往日重現 (technique): [dimension seconds (out of combat), enemies' action delay, Trailblazer ATK]. */
const TECHNIQUE_PARAMS: number[] = [10, 0.5, 1];
/** 8007101 追念之權杖 (A2): [Trailblazer's action advance at battle start, 迷迷's Charge on the first summon]. */
const A2_PARAMS: number[] = [0.3, 0.4];
/** 8007102 袖珍的事詩 (A4): 迷迷's Charge when it casts 壞人！麻煩！. */
const A4_CHARGE = 0.05;
/** 8007103 磁石與長鏈 (A6): [Max Energy threshold, per-N Energy, +true DMG, cap]. */
const A6_PARAMS: number[] = [100, 10, 0.02, 0.2];
/** 8007501 未完的尾聲: max stacks of 【史詩】. */
const EPIC_MAX = 2;
/** Eidolon texts: E1 CRIT Rate, E2 Energy, E4 Charge / true DMG bonus. */
const E1_CRIT_RATE = 0.1;
const E2_ENERGY = 8;
const E4_CHARGE = 3;
const E4_TRUE_DMG = 0.06;

/** Base Energy a Memosprite Skill restores to its memomaster (community wiki: "Generation: 10" on both of 迷迷's skills). */
const MEMO_SKILL_ENERGY = 10;
/** 壞人！麻煩！ toughness damage (community wiki ability header: "5 (Per Bounce) 10 (AoE)"). */
const BADDIES_BOUNCE_TOUGHNESS = 5;
const BADDIES_AOE_TOUGHNESS = 10;

/**
 * Level of 迷迷's memosprite traces with every trace node taken: the raw trees 8007301 / 8007302 hold 6 nodes
 * each, under the same "one node = one level" rule the data package uses for Basic ATK (6) and Skill (10).
 * E3 adds +1 to the memosprite talent and E5 +1 to the memosprite skill (capped at 10).
 * APPROXIMATION: the community wiki prints 9 level columns for the two memosprite skills (7 for the talent);
 * the raw trace trees give no source for more than 6 (+1) levels, so 6 is used.
 */
const MEMO_BASE_LEVEL = 6;

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

interface TbRemState {
  /** Team Energy accumulated toward the next 1% Charge (wraps every 10). */
  energyPool: number;
  /** 迷迷's Charge in percent (0–100). */
  charge: number;
  /** Stacks of 【史詩】 (max 2). */
  epic: number;
  /** E2 過往的拾遺者: trigger available until Trailblazer's next turn start. */
  e2Ready: boolean;
}

const createState = (): TbRemState => ({ energyPool: 0, charge: 0, epic: 0, e2Ready: true });

// Re-entrancy guards. Kept outside the battle state: the optimizer structured-clones the state, and a guard
// that happened to be `true` at that instant would stay latched in the clone.
let auraSyncing = false;
let cheerProcDepth = 0;

/** Index of 迷迷 belonging to `master` (looked up by kit id + master), or -1 when the battle has none. */
function memoOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === MIMI_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** Index of 迷迷 while it is on the field, else -1. */
function memoOnField(ctx: Ctx, master: number): number {
  const memo = memoOf(ctx, master);
  return memo >= 0 && ctx.alive(memo) ? memo : -1;
}

/** The kit state lives on the memomaster (one Charge pool per Trailblazer). */
function stateOf(ctx: Ctx, master: number): TbRemState {
  return modState<TbRemState>(ctx, master, ctx.def(master).kit.id);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, talent +2; E5: ult +2, basic +1). */
function tbLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
  return Math.min(15, base + (e >= 3 ? 2 : 0));
}

/**
 * 憶靈技 level of 迷迷 (壞人！麻煩！ / 我會！幫你！): base 6, +1 at E5. The memosprite's `skillLevels.skill`
 * overrides the base for callers that model partial trace investment.
 */
function memoSkillLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.skill ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 5 ? 1 : 0));
}

/** 憶靈天賦 level of 迷迷 (夥伴！一起！): base 6, +1 at E3 (`skillLevels.talent` overrides the base). */
function memoTalentLv(ctx: Ctx, master: number, memo: number): number {
  const base = ctx.def(memo).skillLevels?.talent ?? MEMO_BASE_LEVEL;
  return Math.min(10, base + (eid(ctx, master) >= 3 ? 1 : 0));
}

/** Remove every crowd-control status (kind 'control') from `unit`. */
function dispelControl(ctx: Ctx, unit: number): void {
  for (const s of [...ctx.unit(unit).statuses]) if (s.kind === 'control') ctx.removeStatus(unit, s.id);
}

/**
 * 充能達到100%時迷迷立即行動: queue 迷迷's immediate action (it then casts 我會！幫你！ through `decide`).
 * APPROXIMATION: modelled as an extra turn. A frozen / stunned 迷迷 keeps the 100% Charge and casts it on its
 * own turn instead; per the community wiki, a later Charge gain re-enables the immediate action.
 */
function requestImmediateAction(ctx: Ctx, memo: number): void {
  const u = ctx.unit(memo);
  if (u.statuses.some((s) => s.control === 'frozen' || s.control === 'stun')) return;
  if (u.extraNext) return;
  if (ctx.st.current === memo || u.av > 1e-9) {
    ctx.extraTurn(memo);
    ctx.note('迷迷充能達到100%，立即行動');
  }
}

/**
 * Add Charge to 迷迷 (percent). APPROXIMATION: Charge is capped at 100% (excess is lost) and is only granted
 * while 迷迷 is on the field; the team-Energy tally below 10 carries over across its absence.
 */
function addCharge(ctx: Ctx, master: number, amount: number): void {
  if (amount <= 0) return;
  const memo = memoOnField(ctx, master);
  if (memo < 0) return;
  const st = stateOf(ctx, master);
  st.charge = Math.min(100, st.charge + amount);
  if (st.charge >= 100 - 1e-9) requestImmediateAction(ctx, memo);
}

/** True for allies whose Ultimate is not powered by Energy ("能量上限為0"): `maxEnergy === 0`, or the kit labels a non-Energy meter (`meterLabel`). */
function hasNoEnergyGauge(unit: UnitDef): boolean {
  return unit.maxEnergy === 0 || unit.kit.meterLabel !== undefined;
}

/** The unit whose 【迷迷的聲援】 applies to `unit`: itself, or (E1) its memosprite / memomaster. -1 when none. */
function cheerHolder(ctx: Ctx, master: number, unit: number): number {
  if (ctx.status(unit, CHEER)) return unit;
  if (eid(ctx, master) < 1) return -1;
  const d = ctx.def(unit);
  if (d.side !== 'ally' || !ctx.alive(unit)) return -1;
  if (d.memosprite) {
    const owner = d.master ?? -1;
    return owner >= 0 && ctx.status(owner, CHEER) ? owner : -1;
  }
  if (d.summon) return -1;
  return ctx.memospritesOf(unit).find((m) => ctx.status(m, CHEER) !== undefined) ?? -1;
}

/** True-damage multiplier of 【迷迷的聲援】 for damage dealt by `unit` (0 when the effect is not active). */
function cheerMult(ctx: Ctx, master: number, unit: number): number {
  const holder = cheerHolder(ctx, master, unit);
  if (holder < 0) return 0;
  const memo = memoOf(ctx, master);
  if (memo < 0) return 0;
  let mult = svp(MEMO_HELP, memoSkillLv(ctx, master, memo), 0);
  // E4 繆斯的新舞伴: +6% for the holder (non-stacking, for the current 聲援).
  if (ctx.status(holder, CHEER)?.tags.includes(E4_TAG)) mult += E4_TRUE_DMG;
  // A6 磁石與長鏈: +2% per 10 Max Energy above 100, up to +20%.
  const maxEnergy = ctx.def(holder).maxEnergy;
  if (maxEnergy > A6_PARAMS[0]) mult += Math.min(A6_PARAMS[3], Math.floor((maxEnergy - A6_PARAMS[0]) / A6_PARAMS[1]) * A6_PARAMS[2]);
  return mult;
}

/** Grant 【迷迷的聲援】 to `target` (E1 also adds CRIT Rate +10% and the memosprite / memomaster link). */
function applyCheer(ctx: Ctx, master: number, memo: number, target: number): void {
  const l = memoSkillLv(ctx, master, memo);
  const e1 = eid(ctx, master) >= 1;
  const spec: StatusSpec = { id: CHEER, name: '迷迷的聲援', kind: 'buff', turns: Math.round(svp(MEMO_HELP, l, 1)), ...(e1 ? { stats: { CR: E1_CRIT_RATE } } : {}) };
  const inst = ctx.apply(target, spec, master);
  // A fresh instance: the E4 bonus has to be earned again.
  inst.tags = inst.tags.filter((t) => t !== E4_TAG);
  syncCheerLinks(ctx, master);
}

/** E1: one non-stacking link status on the memosprite / memomaster of every holder that does not hold 聲援 itself. */
function syncCheerLinks(ctx: Ctx, master: number): void {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side !== 'ally') continue;
    let linked = -1;
    if (eid(ctx, master) >= 1 && !ctx.status(i, CHEER) && ctx.alive(i)) {
      if (d.memosprite) {
        const owner = d.master ?? -1;
        if (owner >= 0 && ctx.status(owner, CHEER)) linked = owner;
      } else if (!d.summon) {
        linked = ctx.memospritesOf(i).find((m) => ctx.status(m, CHEER) !== undefined) ?? -1;
      }
    }
    const has = ctx.status(i, CHEER_LINK) !== undefined;
    if (linked >= 0 && !has) {
      ctx.apply(i, { id: CHEER_LINK, name: '迷迷的聲援', kind: 'buff', stats: { CR: E1_CRIT_RATE }, manualTurns: true, durationLabel: 'E1 連動' }, master);
    } else if (linked < 0 && has) {
      ctx.removeStatus(i, CHEER_LINK);
    }
  }
}

/**
 * Memosprite talent 夥伴！一起！: while 迷迷 is on the field, all allies (memosprites included) gain
 * CRIT DMG equal to (a% of 迷迷's CRIT DMG + b%). One status per ally, refreshed whenever 迷迷's CRIT DMG may
 * have changed. APPROXIMATION: read as active only while 迷迷 is on the field, like other memosprite talents.
 */
function syncMemoAura(ctx: Ctx, master: number): void {
  if (auraSyncing) return;
  auraSyncing = true;
  try {
    const memo = memoOnField(ctx, master);
    let value = 0;
    if (memo >= 0) {
      const l = memoTalentLv(ctx, master, memo);
      const own = ctx.status(memo, MEMO_CD_AURA)?.stats?.CD ?? 0;
      // 迷迷's CRIT DMG without this aura (the aura itself also applies to 迷迷).
      const cd = (ctx.stats(memo).CD ?? 0) - own;
      value = cd * svp(MEMO_TALENT, l, 0) + svp(MEMO_TALENT, l, 1);
    }
    const targets = memo >= 0 ? ctx.teamTargetsOf(master) : [];
    for (let i = 0; i < ctx.count(); i++) {
      const inst = ctx.status(i, MEMO_CD_AURA);
      const want = targets.includes(i) ? value : 0;
      if (want > 0) {
        if (inst) {
          if (Math.abs((inst.stats?.CD ?? 0) - want) > 1e-12) {
            inst.stats = { CD: want };
            ctx.touch(i);
          }
        } else {
          ctx.apply(i, { id: MEMO_CD_AURA, name: '夥伴！一起！', kind: 'buff', stats: { CD: want }, manualTurns: true, durationLabel: '迷迷在場' }, master);
        }
      } else if (inst) {
        ctx.removeStatus(i, MEMO_CD_AURA);
      }
    }
  } finally {
    auraSyncing = false;
  }
}

/**
 * Default target of 我會！幫你！ for the auto driver: the highest-ATK ally that does not hold 聲援 yet, else the
 * highest-ATK ally, else 迷迷 itself. APPROXIMATION (policy): in the game the player chooses.
 */
function pickHelpTarget(ctx: Ctx, master: number, memo: number): number {
  const list = ctx.teamTargetsOf(memo).filter((u) => u !== memo);
  const fresh = list.filter((u) => cheerHolder(ctx, master, u) < 0);
  const pool = fresh.length ? fresh : list;
  if (!pool.length) return memo;
  return [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0];
}

/** "Summon 迷迷": bring it onto the field; while it is already on the field, dispel its crowd-control debuffs. */
function summonMimi(ctx: Ctx, memo: number): boolean {
  const summoned = ctx.summonMemosprite(memo);
  if (!summoned && ctx.alive(memo)) dispelControl(ctx, memo);
  return summoned;
}

// ---------------------------------------------------------------------------------------------
// 迷迷's inherited stats
// ---------------------------------------------------------------------------------------------

/**
 * 迷迷's Max HP before its own in-battle modifiers: 天賦 無所不能的夥伴 — Trailblazer Max HP × p1 + p3.
 * Reads the memomaster's reconciled `maxHp` (calling `ctx.stats(master)` from inside a stats hook could recurse
 * through master modules that inspect their memosprite).
 */
function mimiHpBase(ctx: Ctx, master: number, char: CharacterData): number {
  const tl = tbLv(ctx, master, char, 'talent');
  return (ctx.unit(master).maxHp ?? 0) * sv(char, 'talent', tl, 1) + sv(char, 'talent', tl, 3);
}

/**
 * Stats hook of 迷迷: inherits the memomaster's out-of-combat panel (base + traces + relic / light-cone
 * stats) for everything except SPD (fixed 130) and HP (talent formula). In-battle buffs on Trailblazer are
 * NOT inherited; 迷迷 tracks its own statuses.
 *
 * APPROXIMATION: light-cone / relic set *conditional* stat bonuses and in-combat buffs on the memomaster are
 * not inherited (only the static `trace` + `equipment` panel is). Aggro is inherited too (Remembrance 100);
 * the game does not publish 迷迷's own aggro value.
 */
function mimiStats(ctx: Ctx, self: number, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  const out: Stats = {};
  addStats(out, md.trace);
  addStats(out, md.equipment);
  // Also inherit unconditional Light Cone passive stats (`lc:<id>:stats`) on the memomaster's panel.
  for (const m of md.modules ?? []) {
    if (m.id.startsWith('lc:') && m.id.endsWith(':stats')) {
      const lcSt = m.stats?.(ctx, master);
      if (lcSt) addStats(out, lcSt);
    }
  }
  // SPD and HP are set by the talent rather than inherited.
  delete out.SPD_P;
  delete out.SPD_F;
  delete out.SPD_C;
  delete out.HP_P;
  delete out.HP_F;
  delete out.HP_C;
  out.HP_C = mimiHpBase(ctx, master, char);
  // "For any percentage modifiers, the memosprite's base stats are the same as their memomaster's base stats":
  // the master's core base values feed 迷迷's own percent zones (finished in `mimiStatsFrom`).
  out.ATK_C = (out.ATK_C ?? 0) + md.base.ATK;
  out.DEF_C = (out.DEF_C ?? 0) + md.base.DEF;
  return out;
}

/** Second half of the inheritance: 迷迷's percent zones also scale the memomaster's base ATK / DEF and its own HP formula. */
function mimiStatsFrom(ctx: Ctx, self: number, pool: Readonly<Stats>, char: CharacterData): Stats | undefined {
  const master = ctx.def(self).master ?? -1;
  if (master < 0) return undefined;
  const md = ctx.def(master);
  return {
    ATK_C: md.base.ATK * (pool.ATK_P ?? 0),
    DEF_C: md.base.DEF * (pool.DEF_P ?? 0),
    HP_C: mimiHpBase(ctx, master, char) * (pool.HP_P ?? 0),
  };
}

// ---------------------------------------------------------------------------------------------
// The memosprite unit
// ---------------------------------------------------------------------------------------------

/**
 * 迷迷 (Mem), the memosprite of 開拓者•記憶. Not on the field at battle start: the kit's Skill / Ultimate
 * summon it through `ctx.summonMemosprite`. Its Charge and everything else live in the master's kit state.
 *
 * - `summon: true` + `memosprite: true`: enemies can target it, "all allies" APIs (`teamTargetsOf`) include it,
 *   it is left out of character-only lists (`alliesOf`), and the engine lets a summon act with non-basic
 *   abilities. Consequently the master kit dismisses it itself when Trailblazer falls (the engine's generic
 *   dismissal only covers memosprites without the `summon` flag).
 * - Memosprite-skill damage is emitted with damage kind 'fua': the engine has no memosprite-skill kind, and
 *   that is what the Remembrance light-cone modules in this repo already listen for. In the game it is not a
 *   follow-up attack.
 * - `skillLevels.skill` / `skillLevels.talent` set the 憶靈技 / 憶靈天賦 levels (default 6, +1 from E5 / E3).
 */
export function mimiMemospriteDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const el: Element = 'Ice';

  /** 壞人！麻煩！: bounces off random enemies, then an AoE hit. Below 100% Charge this is 迷迷's turn action. */
  const baddies: Ability = {
    id: 'baddies',
    kind: 'fua',
    name: '壞人！麻煩！',
    sp: 0,
    energy: 0,
    use: (ctx, memo) => {
      const master = ctx.def(memo).master ?? -1;
      if (master < 0 || !ctx.alive(master)) return;
      const l = memoSkillLv(ctx, master, memo);
      const bounce = svp(MEMO_BADDIES, l, 0);
      const bounces = Math.round(svp(MEMO_BADDIES, l, 1));
      const hit: number[] = [];
      for (let n = 0; n < bounces; n++) {
        const t = pick(ctx, ctx.enemiesOf(memo));
        if (t === undefined) break;
        hit.push(t);
      }
      if (hit.length) ctx.attack(memo, hit, { element: el, kind: 'fua', scaling: { ATK: bounce }, toughness: BADDIES_BOUNCE_TOUGHNESS }, 'fua', '壞人！麻煩！');
      const foes = ctx.enemiesOf(memo);
      if (foes.length) ctx.attack(memo, foes, { element: el, kind: 'fua', scaling: { ATK: svp(MEMO_BADDIES, l, 2) }, toughness: BADDIES_AOE_TOUGHNESS }, 'fua', '壞人！麻煩！');
      ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: [...hit, ...foes], allyTargeted: false });
      // A4 袖珍的事詩: 迷迷施放【壞人！麻煩！】時，立即獲得5%充能。
      addCharge(ctx, master, A4_CHARGE * 100);
      // A memosprite has no Energy gauge: its skill restores Energy to the memomaster.
      // APPROXIMATION: scaled by the memomaster's Energy Regeneration Rate.
      ctx.gainEnergy(master, MEMO_SKILL_ENERGY, '憶靈技·壞人！麻煩！');
    },
  };

  /** 我會！幫你！: advances one ally by 100% and grants 【迷迷的聲援】. Costs the whole Charge. */
  const help: Ability = {
    id: 'help',
    kind: 'fua',
    name: '我會！幫你！',
    sp: 0,
    energy: 0,
    use: (ctx, memo, targets) => {
      const master = ctx.def(memo).master ?? -1;
      if (master < 0 || !ctx.alive(master)) return;
      const st = stateOf(ctx, master);
      const l = memoSkillLv(ctx, master, memo);
      st.charge = 0;
      const target = targets[0] ?? pickHelpTarget(ctx, master, memo);
      if (target >= 0 && ctx.alive(target)) {
        applyCheer(ctx, master, memo, target);
        // 當對自身施放該技能時，無法觸發行動提前效果。
        if (target !== memo) ctx.advance(target, svp(MEMO_HELP, l, 2));
      }
      ctx.emit({ type: 'memospriteSkill', unit: memo, master, targets: target >= 0 ? [target] : [], allyTargeted: true });
      ctx.gainEnergy(master, MEMO_SKILL_ENERGY, '憶靈技·我會！幫你！');
    },
  };

  const kit: Kit = {
    id: MIMI_KIT_ID,
    name: '迷迷',
    stats: (ctx, self) => mimiStats(ctx, self, char),
    statsFrom: (ctx, self, pool) => mimiStatsFrom(ctx, self, pool, char),
    abilities: { baddies, help },
    options: (ctx, self) => {
      const master = ctx.def(self).master ?? -1;
      if (master < 0 || stateOf(ctx, master).charge < 100 - 1e-9) return [{ ability: 'baddies', targets: [] }];
      return ctx.teamTargetsOf(self).map((t) => ({ ability: 'help', targets: [t] }));
    },
    decide: (ctx, self) => {
      const master = ctx.def(self).master ?? -1;
      if (master >= 0 && stateOf(ctx, master).charge >= 100 - 1e-9) return { ability: 'help', targets: [pickHelpTarget(ctx, master, self)] };
      return { ability: 'baddies', targets: [] };
    },
  };

  return {
    key: `${MIMI_KIT_ID}:${masterIndex}`,
    name: '迷迷',
    side: 'ally',
    order: 106 + masterIndex,
    element: el,
    level,
    // Placeholder core: the talent gives 迷迷 130 SPD; everything else is supplied by the stats hooks
    // (HP from the talent formula, ATK / DEF / CRIT ... inherited from the memomaster).
    base: { HP: 0, ATK: 0, DEF: 0, SPD: sv(char, 'talent', 1, 0) },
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
// 開拓者•記憶
// ---------------------------------------------------------------------------------------------

export function trailblazerRemembranceKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Ice' = 'Ice';
  const basicToughness = char.skills.basic?.toughness ?? 10;

  /** 包在我身上！: Ice DMG equal to #1[i]% of Trailblazer's ATK to one enemy. */
  const basicHit = (ctx: Ctx, self: number, target: number | undefined): void => {
    const t = target ?? ctx.enemiesOf(self)[0];
    if (t === undefined) return;
    ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', tbLv(ctx, self, char, 'basic'), 0) }, toughness: basicToughness }, 'basic', char.skills.basic?.name);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => basicHit(ctx, self, targets[0]),
  };

  /** 明天，一同寫下！: the Basic ATK while holding 【史詩】 with 迷迷 on the field (same level as the Basic ATK). */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: '明天，一同寫下！',
    // APPROXIMATION (not in the data): an enhanced Basic ATK regenerates like one (20 Energy, +1 SP).
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const memo = memoOnField(ctx, self);
      if (st.epic <= 0 || memo < 0) {
        basicHit(ctx, self, targets[0]);
        return;
      }
      const l = tbLv(ctx, self, char, 'basic');
      const enemies = ctx.enemiesOf(self);
      // 消耗1層【史詩】，解除迷迷陷入的所有控制類負面狀態。
      st.epic -= 1;
      dispelControl(ctx, memo);
      // 開拓者與迷迷發起連攜攻擊，對敵方全體分別造成等同於開拓者#1[i]%攻擊力以及迷迷#2[i]%攻擊力的冰屬性傷害:
      // each part is dealt by, and scales off, its own attacker. APPROXIMATION: the 迷迷 part carries no
      // toughness damage (not in the data; the Trailblazer part keeps the Basic ATK's).
      if (enemies.length) {
        ctx.attack(self, enemies, { element: el, kind: 'basic', scaling: { ATK: svp(ENHANCED_BASIC, l, 0) }, toughness: basicToughness }, 'basic', '明天，一同寫下！');
        if (ctx.alive(memo)) ctx.attack(memo, enemies, { element: el, kind: 'basic', scaling: { ATK: svp(ENHANCED_BASIC, l, 1) }, toughness: 0 }, 'basic', '明天，一同寫下！·迷迷');
      }
      // 隨後使迷迷獲得#3[i]%充能。
      addCharge(ctx, self, svp(ENHANCED_BASIC, l, 2) * 100);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const memo = memoOf(ctx, self);
      if (memo < 0) return;
      // 召喚憶靈迷迷 (Charge on summon: 50% 迷迷，加油！ + 40% on the first summon, A2).
      if (summonMimi(ctx, memo)) return;
      if (!ctx.alive(memo)) return;
      // 若迷迷已在場，為迷迷回復等同於迷迷生命上限#1[i]%的生命值，並且使迷迷獲得#2[i]%充能。
      // APPROXIMATION: the heal goes through the engine's heal formula, so Trailblazer's Outgoing Healing Boost applies.
      const l = tbLv(ctx, self, char, 'skill');
      ctx.heal(self, memo, {}, (ctx.stats(memo).HP ?? 0) * sv(char, 'skill', l, 0));
      addCharge(ctx, self, sv(char, 'skill', l, 1) * 100);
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
      const l = tbLv(ctx, self, char, 'ult');
      const memo = memoOf(ctx, self);
      if (memo >= 0) {
        // 召喚憶靈迷迷。使迷迷獲得#2[i]%充能
        summonMimi(ctx, memo);
        if (ctx.alive(memo)) addCharge(ctx, self, sv(char, 'ult', l, 1) * 100);
        // 隨後使迷迷對敵方全體造成等同於迷迷#1[i]%攻擊力的冰屬性傷害 — 迷迷 is the attacker of this ability.
        const foes = ctx.enemiesOf(self);
        if (foes.length) {
          // E6 神啟的轉呈者: 終結技的暴擊率固定為100%。
          ctx.attack(memo, foes, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 20, ...(eid(ctx, self) >= 6 ? { forcedCrit: true } : {}) }, 'ult', char.skills.ult?.name);
        }
      }
      // 未完的尾聲: 施放終結技後，獲得1層【史詩】，最多持有2層。
      st.epic = Math.min(EPIC_MAX, st.epic + 1);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      // 記憶如往日重現 (field): entering battle against time-stopped enemies delays every enemy's action by
      // 50%, then deals Ice DMG equal to 100% of Trailblazer's ATK to all enemies.
      const foes = ctx.enemiesOf(self);
      for (const t of foes) ctx.delay(t, TECHNIQUE_PARAMS[1]);
      if (foes.length) ctx.attack(self, foes, { element: el, kind: 'technique', scaling: { ATK: TECHNIQUE_PARAMS[2] }, toughness: 0 }, 'technique', TECHNIQUE_NAME);
    },
  };

  const canEnhance = (ctx: Ctx, self: number): boolean => stateOf(ctx, self).epic > 0 && memoOnField(ctx, self) >= 0;

  return {
    id,
    name: char.name,
    createState,
    abilities: { basic, basicEnh, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const ability = canEnhance(ctx, self) ? 'basicEnh' : 'basic';
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability, targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => {
      const foes = ctx.enemiesOf(self);
      return foes.length ? [{ ability: 'ult', targets: foes }] : [];
    },
    decide: (ctx, self): ActionCommand => {
      const target = ctx.enemiesOf(self)[0];
      if (target === undefined) return { ability: 'basic', targets: [] };
      // Auto policy (APPROXIMATION): summon first, then spend Skill Points on the Skill only when there are
      // 3+ spare or 迷迷 is below half HP; otherwise the (enhanced) Basic ATK.
      const memo = memoOnField(ctx, self);
      const wounded = memo >= 0 && ctx.unit(memo).hp < ctx.unit(memo).maxHp * 0.5;
      if (ctx.st.sp >= 1 && (memo < 0 || ctx.st.sp >= 3 || wounded)) return { ability: 'skill', targets: [] };
      return { ability: canEnhance(ctx, self) ? 'basicEnh' : 'basic', targets: [target] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'afterHit') {
        // 【迷迷的聲援】: every damage instance dealt by a holder adds 1 instance of true damage equal to X% of
        // the original damage, dealt by the holder. It is the holder's buff: it outlives Trailblazer.
        if (cheerProcDepth > 0 || CHEER_EXCLUDED_KINDS.has(event.kind) || event.damage <= 0) return;
        const src = event.source;
        if (ctx.def(src).side !== 'ally') return;
        const mult = cheerMult(ctx, self, src);
        if (mult <= 0) return;
        cheerProcDepth += 1;
        try {
          ctx.hit(src, event.target, { element: ctx.def(src).element, kind: 'additional', trueDamage: true, baseOverride: event.damage * mult, name: '迷迷的聲援', tags: [CHEER] });
        } finally {
          cheerProcDepth -= 1;
        }
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        // The memosprite disappears with its memomaster (the engine only does this for memosprites without `summon`).
        const memo = memoOf(ctx, self);
        if (memo >= 0) ctx.dismissMemosprite(memo);
        syncMemoAura(ctx, self);
        return;
      }
      if (!ctx.alive(self)) return;
      const e = eid(ctx, self);
      const memo = memoOf(ctx, self);
      switch (event.type) {
        case 'battleStart':
          // A2 追念之權杖: 戰鬥開始時，開拓者的行動提前30%。
          ctx.advance(self, A2_PARAMS[0]);
          break;
        case 'memospriteSummon':
          if (event.unit === memo) {
            // 迷迷，加油！ (50%) + A2 首次召喚迷迷時，使迷迷獲得40%充能。
            st.charge = (MEMO_SUMMON_CHARGE + (event.first ? A2_PARAMS[1] : 0)) * 100;
            ctx.touch(memo);
            syncMemoAura(ctx, self);
          }
          break;
        case 'memospriteDisappear':
          if (event.unit === memo) {
            st.charge = 0;
            // 遺憾……不留: 迷迷消失時，使開拓者行動提前25%。
            ctx.advance(self, MEMO_DISAPPEAR_ADVANCE);
            syncMemoAura(ctx, self);
          }
          break;
        case 'unitDown':
          // A memosprite has no Energy gauge: the Energy it would earn goes to its memomaster.
          if (memo >= 0 && event.source === memo && ctx.isEnemy(event.unit)) ctx.gainEnergy(self, ctx.rules.killEnergy, '迷迷擊敗敵人');
          break;
        case 'damage':
          if (memo >= 0 && event.target === memo && ctx.isEnemy(event.source) && isAttack(event.kind)) ctx.gainEnergy(self, ctx.rules.hitEnergy, '迷迷受到攻擊');
          break;
        case 'energy': {
          // 天賦: 我方全體每累積恢復10點能量，迷迷都會獲得1%充能 (only Energy actually gained counts: the
          // engine's event carries the amount after the Max Energy cap).
          const d = ctx.def(event.unit);
          if (d.side !== 'ally' || d.summon) break;
          st.energyPool += event.amount;
          const per = sv(char, 'talent', tbLv(ctx, self, char, 'talent'), 2);
          const whole = Math.floor((st.energyPool + 1e-9) / per);
          if (whole > 0) {
            st.energyPool -= whole * per;
            addCharge(ctx, self, whole);
          }
          break;
        }
        case 'turnStart':
          if (event.unit === self) st.e2Ready = true;
          // E2 過往的拾遺者: 除迷迷以外的我方憶靈行動時，開拓者恢復8點能量 (once per turn).
          // APPROXIMATION: "行動時" is read as the start of that memosprite's turn.
          else if (e >= 2 && st.e2Ready && event.unit !== memo && ctx.def(event.unit).memosprite && ctx.def(event.unit).side === 'ally') {
            st.e2Ready = false;
            ctx.restoreEnergy(self, E2_ENERGY, '星魂2·過往的拾遺者');
          }
          // Re-read 迷迷's inherited stats (its memomaster's Max HP may have moved) and the auras.
          if (memo >= 0) ctx.touch(memo);
          syncMemoAura(ctx, self);
          syncCheerLinks(ctx, self);
          break;
        case 'turnEnd':
          syncMemoAura(ctx, self);
          syncCheerLinks(ctx, self);
          break;
        case 'statusApplied':
          if (event.target === memo) syncMemoAura(ctx, self);
          break;
        case 'ult':
        case 'afterAction': {
          // E4 繆斯的新舞伴: 使能量上限為0的我方目標主動施放技能時，迷迷獲得3%充能，該目標的聲援真實傷害倍率額外提高6%。
          // APPROXIMATION: "actively uses an ability" is read as the ally's own Basic ATK / Skill / Ultimate
          // (not follow-up or memosprite skills); the +6% is non-stacking and belongs to the current 聲援.
          if (e < 4) break;
          const u = event.unit;
          const d = ctx.def(u);
          if (u === self || d.side !== 'ally' || d.summon || !hasNoEnergyGauge(d) || !ctx.alive(u)) break;
          if (event.type === 'afterAction' && event.kind === 'fua') break;
          addCharge(ctx, self, E4_CHARGE);
          const inst = ctx.status(u, CHEER);
          if (inst && !inst.tags.includes(E4_TAG)) inst.tags.push(E4_TAG);
          break;
        }
        default:
          break;
      }
    },
  };
}
