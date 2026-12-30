import { combineReduction } from './stats.ts';
import type { Element, Scaling, Stats } from './types.ts';

export type StatusKind = 'buff' | 'debuff' | 'dot' | 'control';

/**
 * Control a status exerts on its owner. `frozen` and `stun` stop the owner from acting;
 * `entangle` and `imprison` let it act but alter its action value.
 */
export type Control = 'frozen' | 'stun' | 'entangle' | 'imprison';

export const BLOCKING_CONTROLS: readonly Control[] = ['frozen', 'stun'];

/** Damage of one damage-over-time tick, evaluated against the applier's stats when it ticks. */
export interface DotSpec {
  element: Element;
  name?: string;
  scaling?: Scaling;
  flat?: number;
  /**
   * Damage per stack before Break Effect, for DoTs caused by weakness break. Multiplied by
   * (1 + the applier's Break Effect) at tick time.
   */
  breakAmount?: number;
  /** If set, base DoT damage is target max HP × this ratio instead of scaling × applier stats (e.g. Luka's 裂傷 24% target max HP). */
  targetMaxHpRatio?: number;
  /** Caps a target-max-HP-based DoT at applier ATK × this ratio (e.g. Luka's 338% ATK cap). */
  atkCapRatio?: number;
  /** Caps a Physical Break Bleed DoT (before Break Effect) at `2 × breakBase × (0.5 + maxToughness/120)`. */
  breakCap?: number;
  /** True for Weakness-Break DoTs: skips DMG Boost / Elemental DMG / DoT Boost zones (`boost: 'none'`). */
  isBreakDot?: boolean;
  /** Skip the automatic turn-start tick (the kit resolves this DoT manually, but detonations still see it). */
  noAutoTick?: boolean;
}

/** What a kit asks the engine to attach to a unit. */
export interface StatusSpec {
  /** Identity for stacking: the same id from the same source is one status. */
  id: string;
  name?: string;
  kind: StatusKind;
  /** Stat contributions, per stack. */
  stats?: Stats;
  /**
   * Lifetime counted in the owner's turns: decremented at the end of each of the owner's turns,
   * including the turn it was applied in. `'turnEnd'` lasts until the end of the owner's current
   * turn. Omitted: stays until removed.
   */
  turns?: number | 'turnEnd';
  maxStacks?: number;
  /** Re-applying refreshes the remaining turns. Default true. */
  refresh?: boolean;
  /** Non-stackable across different sources ("該效果無法疊加"): matches by `id` regardless of `source`. */
  unique?: boolean;
  /**
   * Duration is managed by the kit instead of the engine's holder-turn tick (e.g. Robin's skill
   * counts down at Robin's own turn start while it sits on every ally). The engine still stores
   * and displays `remaining`, but never decrements or expires it automatically.
   */
  manualTurns?: boolean;
  /** Free-form duration text shown when there is no numeric turn count (e.g. "協奏期間"). */
  durationLabel?: string;
  /** Do not decrement at the end of the owner's current turn (for buffs granted during the owner's own turn). */
  skipTick?: boolean;
  /** True for encounter/mechanic statuses that cannot be removed by ally dispel/cleanse effects (`CanDispel: false`). */
  uncleanseable?: boolean;
  /** Explicit dispel/cleanse permission (`false` prevents both ally cleanse and buff dispel; defaults to `true` unless `uncleanseable` is set). */
  dispelable?: boolean;
  /** Elemental weaknesses maintained on the holder for as long as this status remains active (reference-counted across multiple sources). */
  implantedElements?: readonly Element[];
  control?: Control;
  /** Damage over time; ticks at the start of the owner's turn. */
  dot?: DotSpec;
  /** Break-scaled additional damage on turn start for non-DoT break controls (Ice Freeze, Quantum Entanglement), per stack before `(1 + BE)`. */
  breakDamage?: number;
  /** Heal over time; ticks at the start of the owner's turn. */
  hot?: { scaling?: Scaling; flat?: number };
  /** Maximum fraction of max HP the unit can be healed up to while this status is active. Lowest active ratio wins. */
  healableHpCapRatio?: number;
  tags?: string[];
}

/** A status living on a unit. Plain data, so battle state stays cloneable. */
export interface StatusInstance {
  id: string;
  name: string;
  kind: StatusKind;
  stats?: Stats;
  stacks: number;
  maxStacks: number;
  /** Remaining owner turns; absent when permanent; `0` means "until end of the owner's current turn". */
  remaining?: number;
  refresh: boolean;
  manualTurns?: boolean;
  durationLabel?: string;
  control?: Control;
  dot?: DotSpec;
  /** Break-scaled additional damage on turn start for non-DoT break controls, per stack before `(1 + BE)`. */
  breakDamage?: number;
  /** Heal over time; ticks at the start of the owner's turn. */
  hot?: { scaling?: Scaling; flat?: number };
  /** Maximum fraction of max HP the unit can be healed up to while this status is active. Lowest active ratio wins. */
  healableHpCapRatio?: number;
  /** Remaining shield value, absorbed before HP damage (shield statuses only). */
  shield?: number;
  tags: string[];
  /** Unit that applied it; -1 for the environment. */
  source: number;
  /** Application order; stable identity for logs and for kits that inspect their own statuses. */
  seq: number;
  /** Do not decrement at the end of the turn in which it was applied (end-of-turn effects). */
  skipTick?: boolean;
  /** True for encounter/mechanic statuses that cannot be removed by ally dispel/cleanse effects. */
  uncleanseable?: boolean;
  /** Explicit dispel/cleanse permission (`false` prevents removal by cleanse/dispel). */
  dispelable?: boolean;
  /** Elemental weaknesses maintained on the holder while this status is active. */
  implantedElements?: Element[];
}

export function isStatusDispelable(status: Pick<StatusInstance, 'dispelable' | 'uncleanseable'>): boolean {
  return status.dispelable !== false && !status.uncleanseable;
}

export function toInstance(spec: StatusSpec, source: number, seq: number): StatusInstance {
  const locked = spec.uncleanseable === true || spec.dispelable === false;
  return {
    id: spec.id,
    name: spec.name ?? spec.id,
    kind: spec.kind,
    stats: spec.stats ? { ...spec.stats } : undefined,
    stacks: 1,
    maxStacks: spec.maxStacks ?? 1,
    remaining: spec.turns === undefined ? undefined : spec.turns === 'turnEnd' ? 0 : spec.turns,
    refresh: spec.refresh ?? true,
    manualTurns: spec.manualTurns === true ? true : undefined,
    durationLabel: spec.durationLabel,
    skipTick: spec.skipTick === true ? true : undefined,
    uncleanseable: locked ? true : undefined,
    dispelable: locked ? false : undefined,
    implantedElements: spec.implantedElements?.length ? [...spec.implantedElements] : undefined,
    control: spec.control,
    dot: spec.dot ? { ...spec.dot } : undefined,
    breakDamage: spec.breakDamage,
    hot: spec.hot ? { ...spec.hot } : undefined,
    healableHpCapRatio: spec.healableHpCapRatio,
    tags: spec.tags ? [...spec.tags] : [],
    source,
    seq,
  };
}

/** Add the per-stack stat contributions of a status into `into`. */
export function statusStats(into: Stats, status: StatusInstance): void {
  if (!status.stats) return;
  for (const key in status.stats) {
    const value = status.stats[key as keyof Stats];
    if (!value) continue;
    if (key === 'DMG_REDUCTION' && value > 0) {
      const factor = status.stacks === 1 ? Math.min(1, value) : 1 - Math.pow(1 - Math.min(1, value), status.stacks);
      into.DMG_REDUCTION = combineReduction(into.DMG_REDUCTION ?? 0, factor);
    } else {
      into[key as keyof Stats] = (into[key as keyof Stats] ?? 0) + value * status.stacks;
    }
  }
}
