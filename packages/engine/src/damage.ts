import type { Breakdown } from './types.ts';

/**
 * Zone limits of the damage formula.
 *  - RES_PEN can push a target's resistance below zero, down to -100% (up to ×2 damage), and can
 *    lower it to at most 10% (a target with 100% RES still takes ×0.1 from non-piercing hits).
 *  - Damage-taken increases (vulnerability) have no hard cap in the current model.
 *  - Damage against a target that is not weakness-broken is ×0.9.
 * These match the values the community optimizer (fribbels/hsr-optimizer) was verified against.
 */
export const RESISTANCE_FLOOR = -1;
export const RESISTANCE_CAP = 0.9;
export const VULNERABILITY_CAP = Number.POSITIVE_INFINITY;
export const NOT_BROKEN_MULTIPLIER = 0.9;

export interface DamageInput {
  /** Σ scaling × stat (+ flat), before zones. */
  base: number;
  critRate: number;
  critDmg: number;
  forcedCrit?: boolean;
  /** 1 + Σ DMG boost (all-type + elemental, when the damage type uses them). */
  dmgBoost: number;
  /** Target DEF after its own modifiers (an enemy of level L has 10 × (L + 20) DEF). */
  def: number;
  /** Fraction of the target's DEF the attacker ignores. */
  defIgnore: number;
  attackerLevel: number;
  /** Target's resistance to this damage's element. */
  res: number;
  resPen: number;
  vuln: number;
  dmgReduction: number;
  /** Outgoing damage reduction on the attacker (Weaken debuff, fraction in [0, 1]). */
  weaken?: number;
  /** 0.9 against a target that is not weakness-broken, 1.0 otherwise. */
  universal: number;
  finalDmg: number;
  /** When given, crit is rolled with it; otherwise the expected value is used. */
  roll?: () => number;
}

/**
 * Apply every zone of the damage formula to one instance:
 *   DMG = base × crit × (1 + DMG boost) × DEF × RES × (1 + vuln) × (1 − DMG reduction)
 *         × universal (0.9 / 1.0) × (1 + final DMG)
 */
export function computeDamage(input: DamageInput): Breakdown {
  const critRate = Math.min(1, Math.max(0, input.critRate));
  const crit = input.forcedCrit ?? (input.roll ? input.roll() < critRate : false);
  const critMulti = input.roll || input.forcedCrit !== undefined ? 1 + (crit ? input.critDmg : 0) : 1 + critRate * input.critDmg;

  // DEF zone: attackerScale / (targetDEF × (1 − ignore) + attackerScale), attackerScale = 200 + 10 × attacker level.
  // For a character (level 80) against an enemy of level L this is 100 / ((L + 20) × (1 − ignore) + 100);
  // for an enemy hitting a character it is 1 − DEF / (DEF + 200 + 10 × enemy level).
  const attackerScale = 200 + 10 * input.attackerLevel;
  const effectiveDef = Math.max(0, input.def * (1 - Math.min(1, Math.max(0, input.defIgnore))));
  const defMulti = attackerScale / (effectiveDef + attackerScale);

  const resistance = Math.min(RESISTANCE_CAP, Math.max(RESISTANCE_FLOOR, input.res - input.resPen));
  const resMulti = 1 - resistance;

  const vuln = Math.min(VULNERABILITY_CAP, Math.max(0, input.vuln));
  const dmgReduction = Math.min(1, Math.max(0, input.dmgReduction));
  const weaken = Math.min(1, Math.max(0, input.weaken ?? 0));

  const damage =
    input.base *
    critMulti *
    (1 + input.dmgBoost) *
    defMulti *
    resMulti *
    (1 + vuln) *
    (1 - dmgReduction) *
    (1 - weaken) *
    input.universal *
    (1 + input.finalDmg);

  return {
    base: input.base,
    critRate,
    critDmg: input.critDmg,
    crit,
    critMulti,
    dmgBoost: input.dmgBoost,
    def: input.def,
    defMulti,
    res: input.res,
    resPen: input.resPen,
    resMulti,
    vuln,
    dmgReduction,
    weaken,
    universal: input.universal,
    finalDmg: input.finalDmg,
    damage: Math.max(0, damage),
  };
}
