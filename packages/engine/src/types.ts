/** A unit's side in battle. */
export type Side = 'ally' | 'enemy';

/** The seven combat types, named as in the game's config tables. */
export type Element = 'Physical' | 'Fire' | 'Ice' | 'Lightning' | 'Wind' | 'Quantum' | 'Imaginary';
export const ELEMENTS: readonly Element[] = ['Physical', 'Fire', 'Ice', 'Lightning', 'Wind', 'Quantum', 'Imaginary'];

/** Plain JSON: the only kind of runtime value kits may keep in battle state (so state can be cloned). */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Abilities a unit can choose on its turn, plus the attacks it can make outside its turn. */
export type AbilityKind = 'basic' | 'skill' | 'ult' | 'technique' | 'fua';
/** What kind of attack a damage instance belongs to; drives trigger categories ("after attack", "after ult"...). */
export type DamageKind = 'basic' | 'skill' | 'ult' | 'fua' | 'technique' | 'dot' | 'break' | 'superBreak' | 'additional' | 'elation';

/** True when the kind counts as an "attack" for talents that listen for attacks. */
export function isAttack(kind: DamageKind): boolean {
  return kind === 'basic' || kind === 'skill' || kind === 'ult' || kind === 'fua' || kind === 'technique' || kind === 'elation';
}

export function isUlt(kind: DamageKind): boolean {
  return kind === 'ult';
}

/**
 * Stat keys. Percent-style stats are fractions (0.25 = 25%).
 *
 * Stacking zones (per the game's rules, see README "Damage and stats"):
 *   final = (base + pre-flat) × (1 + percent) + post-flat
 * where pre-flat is equipment/traces, percent is the additive percent zone, and post-flat is
 * in-combat flat buffs and conversions from other stats.
 */
export type StatKey =
  // core stats (results)
  | 'HP'
  | 'ATK'
  | 'DEF'
  | 'SPD'
  // percent zone
  | 'HP_P'
  | 'ATK_P'
  | 'DEF_P'
  | 'SPD_P'
  // flat before the percent product
  | 'HP_F'
  | 'ATK_F'
  | 'DEF_F'
  | 'SPD_F'
  // flat after the percent product
  | 'HP_C'
  | 'ATK_C'
  | 'DEF_C'
  | 'SPD_C'
  // uncapped combat stats
  | 'CD'
  | 'BE'
  | 'EHR'
  | 'ERR'
  | 'RES'
  | 'OHB'
  /** Increases healing the unit receives (e.g. Blade's 無盡形壽 below 50% HP). */
  | 'HEAL_RECEIVED'
  // crit rate (capped at 100% when used) and per-hit crit boosts
  | 'CR'
  | 'CR_BOOST'
  | 'CD_BOOST'
  // damage boost zones
  | 'DMG_P'
  | 'Physical_DMG'
  | 'Fire_DMG'
  | 'Ice_DMG'
  | 'Lightning_DMG'
  | 'Wind_DMG'
  | 'Quantum_DMG'
  | 'Imaginary_DMG'
  // penetration
  | 'DEF_PEN'
  | 'RES_PEN'
  | 'Physical_RES_PEN'
  | 'Fire_RES_PEN'
  | 'Ice_RES_PEN'
  | 'Lightning_RES_PEN'
  | 'Wind_RES_PEN'
  | 'Quantum_RES_PEN'
  | 'Imaginary_RES_PEN'
  // target-side zones
  | 'VULN'
  /** CRIT DMG taken increase carried by the target (e.g. Aventurine's 驚惶: allies hitting it deal +15% CRIT DMG). */
  | 'CD_TAKEN'
  // element-specific vulnerability (e.g. "takes +10% Fire DMG") and DoT modifiers
  | 'Physical_VULN' | 'Fire_VULN' | 'Ice_VULN' | 'Lightning_VULN' | 'Wind_VULN' | 'Quantum_VULN' | 'Imaginary_VULN'
  | 'DOT_BOOST'
  | 'DOT_VULN'
  /** Target takes increased damage from follow-up attacks (e.g. Topaz's 負債證明). */
  | 'FUA_VULN'
  /** Target takes increased damage from ultimate attacks (e.g. Acheron E4). */
  | 'ULT_VULN'
  /** Damage taken increase that only applies during the target's own turn (e.g. Black Swan's 揭露). */
  | 'TURN_VULN'
  /** Target takes increased Break DMG (e.g. Lingsha's 醇醉). */
  | 'BREAK_VULN'
  | 'DMG_REDUCTION'
  /** Outgoing damage reduction debuff on the attacker (e.g. Natasha technique −30%, Luocha E4 −12%). */
  | 'WEAKEN'
  | 'FINAL_DMG'
  // misc
  | 'AGGRO'
  | 'EFFECT_RES'
  /** Effect RES reduction carried by a debuff (e.g. Silver Wolf E2: −20% Effect RES). */
  | 'EFFECT_RES_DOWN'
  // increases toughness damage dealt (distinct from Break Effect, which raises break damage)
  | 'BREAK_EFF'
  /** Increases Break and Super Break DMG dealt (e.g. Fugue E4, LC 21056, LC 23050). */
  | 'BREAK_DMG_BOOST'
  /** Target takes increased Basic ATK DMG (e.g. Ellen's 咬痕). */
  | 'BASIC_VULN'
  /** Target takes increased Skill DMG (e.g. Apocalyptic Shadow Skill vulnerability). */
  | 'SKILL_VULN'
  /** Increases Memosprite Skill DMG dealt. */
  | 'MEMOSPRITE_DMG_P'
  /** Target takes increased Memosprite Skill DMG (e.g. Apocalyptic Shadow Memosprite vulnerability). */
  | 'MEMOSPRITE_VULN'
  /** Increases Counterattack DMG dealt. */
  | 'COUNTER_DMG_P'
  /** Target takes increased Counterattack DMG (e.g. Apocalyptic Shadow Counter vulnerability). */
  | 'COUNTER_VULN'
  /** Elation stat (歡愉度) scaling Elation DMG: × (1 + ELATION). */
  | 'ELATION'
  /** Target takes increased Elation DMG (受到的歡愉傷害提高). */
  | 'ELATION_VULN'
  /** Dedicated multiplicative Merrymake zone (增笑) on Elation DMG: × (1 + MERRYMAKE). */
  | 'MERRYMAKE'
  /** Increases the amount of shields granted by this unit (e.g. Guard of Wuthering Snow / Longevous Disciple). */
  | 'SHIELD_BOOST';

export type Stats = { [K in StatKey]?: number };

export const ELEMENTAL_DMG: Record<Element, StatKey> = {
  Physical: 'Physical_DMG',
  Fire: 'Fire_DMG',
  Ice: 'Ice_DMG',
  Lightning: 'Lightning_DMG',
  Wind: 'Wind_DMG',
  Quantum: 'Quantum_DMG',
  Imaginary: 'Imaginary_DMG',
};

export const ELEMENTAL_VULN: Record<Element, StatKey> = {
  Physical: 'Physical_VULN',
  Fire: 'Fire_VULN',
  Ice: 'Ice_VULN',
  Lightning: 'Lightning_VULN',
  Wind: 'Wind_VULN',
  Quantum: 'Quantum_VULN',
  Imaginary: 'Imaginary_VULN',
};

export const ELEMENTAL_RES_PEN: Record<Element, StatKey> = {
  Physical: 'Physical_RES_PEN',
  Fire: 'Fire_RES_PEN',
  Ice: 'Ice_RES_PEN',
  Lightning: 'Lightning_RES_PEN',
  Wind: 'Wind_RES_PEN',
  Quantum: 'Quantum_RES_PEN',
  Imaginary: 'Imaginary_RES_PEN',
};

export type ScalingStat = 'ATK' | 'HP' | 'DEF';
export type Scaling = Partial<Record<ScalingStat, number>>;

/** Describes one damage instance template; `hits` repeats it. */
export interface HitSpec {
  /** Display name in the log; defaults to the attack's name. */
  name?: string;
  element: Element;
  kind: DamageKind;
  /** Multipliers of the attacker's stats. */
  scaling?: Scaling;
  /** Optional unit index whose core stats are used for `scaling` instead of `src` (e.g. Castorice/Dan Heng PT cross-scaling). */
  scalingUnit?: number;
  /** Elation DMG ability multiplier (`kind: 'elation'`): scales `2 × breakBase(level)`. */
  elationScaling?: number;
  /** Punchlines / Certified Banger stacks counted for `kind: 'elation'` (`1 + 5P / (P + 240)`). */
  punchlines?: number;
  /** Minimum Elation stat override for `kind: 'elation'` (uses `max(attacker ELATION, minElation)`). */
  minElation?: number;
  /** Flat base damage added after scaling. */
  flat?: number;
  /** Number of damage instances; each is crit separately. Default 1. */
  hits?: number;
  /** Toughness damage per instance before Break Effect. Default 0. */
  toughness?: number;
  /**
   * Which DMG boost zones apply. 'all' (default for attacks and additional damage): all-type +
   * elemental. 'dmgOnly': all-type only. 'none': neither; only this hit's own `dmgBoost` (break / elation).
   */
  boost?: 'all' | 'dmgOnly' | 'none';
  /** Whether this hit can score a critical hit (default: true except for DoT and Break/Super Break). */
  canCrit?: boolean;
  /** Replaces Σ scaling × stat as the base damage (break damage, fixed-damage effects). */
  baseOverride?: number;
  /** Crit is forced on/off regardless of stats. */
  forcedCrit?: boolean;
  /** Overrides crit rate / crit damage for this hit (used by kits with "guaranteed crit at X%"). */
  critRate?: number;
  critDmg?: number;
  /** When true, `critRate` / `critDmg` replace the attacker's crit stats instead of adding to them. */
  critOverride?: boolean;
  /** Reduces toughness even when the target is not weak to `element`. */
  ignoreWeakness?: boolean;
  /** Overrides the non-weakness toughness factor for this hit (e.g. Firefly's 55% while burning). */
  toughnessFactor?: number;
  /** Extra RES PEN against this target for this hit only (fraction). */
  resPen?: number;
  /** Extra DEF ignore for this hit only (fraction of the target's DEF). */
  defIgnore?: number;
  /** Extra damage-taken (vulnerability) applied for this hit only (fraction). */
  vuln?: number;
  /** Extra DMG boost applied for this hit only (fraction, additive to the DMG boost zone). */
  dmgBoost?: number;
  /** Extra true-damage multiplier for this hit (fraction). */
  finalDmg?: number;
  /** True damage: the base value is dealt directly, bypassing every zone (crit / DEF / RES / DMG / vuln / reduction). */
  trueDamage?: boolean;
  /** Free-form tags kits can test for ("fua", "ult", "enhanced", ...). */
  tags?: string[];
}

/** Modifiers collected for one damage instance while it is being evaluated. */
export interface HitMods {
  dmgBoost: number;
  critRate: number;
  critDmg: number;
  defIgnore: number;
  resPen: number;
  vuln: number;
  finalDmg: number;
  forcedCrit?: boolean;
  /** Multiplier on the base (Σ scaling × stat) before zones; for conditional ATK%/DEF% effects. */
  baseMult?: number;
  /** Extra incoming damage reduction for this instance (fraction). */
  dmgReduction?: number;
  /** Clamp damage so the target cannot be reduced below this HP (used by scripted nonlethal units). */
  minHp?: number;
}

/** Every zone of the damage formula, as applied to one instance. Exposed in the log for inspection. */
export interface Breakdown {
  /** Σ scaling × stat, before any zone. */
  base: number;
  critRate: number;
  critDmg: number;
  crit: boolean;
  critMulti: number;
  dmgBoost: number;
  def: number;
  defMulti: number;
  res: number;
  resPen: number;
  resMulti: number;
  vuln: number;
  dmgReduction: number;
  weaken: number;
  universal: number;
  finalDmg: number;
  damage: number;
}

export interface HitResult {
  source: number;
  target: number;
  kind: DamageKind;
  element: Element;
  damage: number;
  crit: boolean;
  /** True when this instance brought the target to 0 HP. */
  killed: boolean;
  /** True when this instance broke the target's toughness. */
  broke: boolean;
  /** Effective toughness reduction this instance dealt (absent for hits without toughness): already multiplied by Break Efficiency and the weakness factor. */
  toughness?: number;
  breakdown: Breakdown;
}
