import type { Json } from './types.ts';

/** One line of the battle log: enough to replay the battle step by step and show every number. */
export interface LogEntry {
  /** Sequence number, starting at 1. */
  i: number;
  /** Action value elapsed since battle start when this happened. */
  av: number;
  /** 1-based cycle: `floor(av / cycleAv) + 1`. */
  cycle: number;
  kind: 'turn' | 'action' | 'hit' | 'heal' | 'status' | 'break' | 'energy' | 'sp' | 'death' | 'info' | 'wave';
  /** Unit the entry is about (actor, source...). */
  unit?: number;
  target?: number;
  text: string;
  /** Structured details (per-hit breakdown, status spec...). */
  data?: Json;
}

/** Per-unit mutable state. Plain data so the whole battle can be cloned with structuredClone. */
export interface UnitState {
  hp: number;
  maxHp: number;
  energy: number;
  /** Action value: distance to the unit's next turn. */
  av: number;
  /** Speed at the time `av` was last reconciled. */
  spd: number;
  toughness: number;
  broken: boolean;
  /**
   * Extra toughness pool (e.g. Fugue's 雲火昭): while the enemy is broken, further toughness damage
   * reduces this pool; when it is depleted the enemy takes Break DMG again. Absent / 0: none.
   */
  extraToughness?: number;
  /** Size the extra toughness pool is restored to when the enemy recovers from Weakness Break. */
  extraToughnessMax?: number;
  /** Weaknesses added during battle (e.g. Silver Wolf's Skill); combined with `EnemyDef.weaknesses`. */
  extraWeaknesses: import('./types.ts').Element[];
  /** Weaknesses explicitly added via `Ctx.implantWeakness` (independent of timed status implants). */
  manualWeaknesses?: import('./types.ts').Element[];
  /** Weaknesses currently derived from active `StatusInstance.implantedElements` on this unit. */
  statusImplantedWeaknesses?: import('./types.ts').Element[];
  /** Current phase index of a multi-phase enemy (0-based). */
  phase: number;
  alive: boolean;
  deployed: boolean;
  /** True once an enemy has entered the battlefield (distinguishes unspawned reserves from defeated enemies). */
  spawned: boolean;
  /** Set at turn start when the unit skips its turn due to Freeze; triggers 50% action advance when Freeze expires at turn end. */
  thawing: boolean;
  statuses: import('./status.ts').StatusInstance[];
  /** Runtime state of each module, in module order. */
  mods: unknown[];
  /** Bumped whenever something may have changed this unit's stats. */
  version: number;
  /** Cached computed stats, valid while both the unit version and battle-wide epoch match. */
  cache: { version: number; epoch: number; stats: import('./types.ts').Stats } | undefined;
  /** The unit's next turn is an extra turn (acts immediately after the current one, or at `scheduledExtraAv`). */
  extraNext: boolean;
  /** Optional action-value distance for a scheduled extra turn (e.g. Khaslana's 8 extra turns); defaults to 0. */
  scheduledExtraAv?: number;
  /** Natural action bar remaining when an out-of-turn immediate extra turn overwrote av; restored when it ends. */
  resumeAv?: number;
  /** Dynamic summon/memosprite owner index (defaults to `UnitDef.master`; updated e.g. when 丹恆•騰荒 switches 【同袍】). */
  master?: number;
  /** Action-advance fraction for the unit's next natural turn, accumulated while it is acting. */
  nextAdvance: number;
  turns: number;
  /** Total damage this unit has dealt to the other side. */
  damageDealt: number;
  /** Non-true damage this unit has dealt to the other side (for Aha Instant non-true damage tallies). */
  nonTrueDamageDealt: number;
  /** True after a memosprite has been summoned at least once in this battle. */
  summonedOnce?: boolean;
}

export type Phase = 'window' | 'done';

export interface BattleState {
  units: UnitState[];
  sp: number;
  /** Technique points left (consumed one per technique at battle start). */
  techniquePoints: number;
  /** Indices of the units whose technique actually resolved at battle start. */
  techniquesCast: number[];
  totalAv: number;
  /** Completed MoC-style cycles (`T`: 0 during 0T [first 150 AV], +1 for each further 100 AV). */
  cyclesUsed: number;
  /** Remaining action value in the current cycle before `cyclesUsed` increments. */
  cycleAvLeft: number;
  steps: number;
  /** Number of turns taken by anyone; identifies "the turn in which a status was applied". */
  turnSeq: number;
  /**
   * Global stat-cache epoch. Any unit state change that may affect another unit's conditional
   * stats invalidates every cached panel, including cross-unit auras and statsFrom conversions.
   */
  statsEpoch: number;
  /** Seeded generator state for crit rolls. */
  rng: { s: number };
  phase: Phase;
  /** Index of the unit whose turn comes next. */
  next: number;
  /** Index of the unit whose turn is in progress, -1 outside a turn. */
  current: number;
  currentIsExtra: boolean;
  /** True while turn-end status ticking runs: statuses applied now skip their first tick. */
  ticking: boolean;
  wave: number;
  fuaQueue: { unit: number; ability: string; targets?: number[] }[];
  log: LogEntry[];
  statusSeq: number;
  /** Current shared Elation Punchlines (笑點 / 爽點). */
  punchlines: number;
  /** Cumulative Elation Punchlines gained across the whole battle. */
  totalPunchlines: number;
  /** True while Aha Instant (阿哈時刻) is actively resolving. */
  ahaInstantActive: boolean;
  /** Unit index currently resolving an Elation Skill (`invokeElationSkill`), or -1. */
  elationSkillActor?: number;
  outcome: 'win' | 'lose' | 'limit' | undefined;
  outcomeReason: string;
}
