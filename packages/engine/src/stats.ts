import type { Scaling, StatKey, Stats } from './types.ts';

const PRE_FLAT: Record<'HP' | 'ATK' | 'DEF' | 'SPD', StatKey> = { HP: 'HP_F', ATK: 'ATK_F', DEF: 'DEF_F', SPD: 'SPD_F' };
const PERCENT: Record<'HP' | 'ATK' | 'DEF' | 'SPD', StatKey> = { HP: 'HP_P', ATK: 'ATK_P', DEF: 'DEF_P', SPD: 'SPD_P' };
const POST_FLAT: Record<'HP' | 'ATK' | 'DEF' | 'SPD', StatKey> = { HP: 'HP_C', ATK: 'ATK_C', DEF: 'DEF_C', SPD: 'SPD_C' };
const CORE = ['HP', 'ATK', 'DEF', 'SPD'] as const;

export interface CoreStats {
  HP: number;
  ATK: number;
  DEF: number;
  SPD: number;
}

/** Multiplicative stacking of two damage-reduction fractions in [0, 1]: 1 − (1 − a)(1 − b). */
export function combineReduction(current: number, added: number): number {
  const c = Math.min(1, Math.max(0, current));
  const a = Math.min(1, Math.max(0, added));
  return 1 - (1 - c) * (1 - a);
}

/** `into += from × mult`, key by key (`DMG_REDUCTION` stacks multiplicatively). Zero and absent values are skipped. */
export function addStats(into: Stats, from: Stats | undefined, mult = 1): void {
  if (!from) return;
  for (const key in from) {
    const value = from[key as StatKey];
    if (!value) continue;
    if (key === 'DMG_REDUCTION' && value > 0) {
      const factor = mult === 1 ? Math.min(1, value) : 1 - Math.pow(1 - Math.min(1, value), Math.max(0, mult));
      into.DMG_REDUCTION = combineReduction(into.DMG_REDUCTION ?? 0, factor);
    } else {
      into[key as StatKey] = (into[key as StatKey] ?? 0) + value * mult;
    }
  }
}

/** Sum of `scaling` × stat for the stats the scaling names. */
export function scaleStats(scaling: Scaling | undefined, stats: CoreStats): number {
  if (!scaling) return 0;
  return (scaling.ATK ?? 0) * stats.ATK + (scaling.HP ?? 0) * stats.HP + (scaling.DEF ?? 0) * stats.DEF;
}

/**
 * Resolve the four core stats from an accumulation of every zone:
 *   final = base × (1 + percent) + pre-flat + post-flat
 * `base` is the character base plus the light cone base (the game's "Base ATK/HP/DEF/SPD" that
 * percentage bonuses scale); flat stats from relics, traces and flat buffs are added afterwards.
 * All other keys are copied through unchanged.
 */
export function finalize(acc: Stats, base: CoreStats): Stats {
  const out: Stats = { ...acc };
  for (const key of CORE) {
    const preFlat = acc[PRE_FLAT[key]] ?? 0;
    const percent = acc[PERCENT[key]] ?? 0;
    const postFlat = acc[POST_FLAT[key]] ?? 0;
    out[key] = Math.max(0, base[key] * (1 + percent) + preFlat + postFlat);
  }
  return out;
}
