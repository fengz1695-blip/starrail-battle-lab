import type { GameEvent } from './events.ts';
import type { Ctx, Module, Rules, UnitDef } from './kit.ts';
import { addStats, finalize, type CoreStats } from './stats.ts';
import { statusStats } from './status.ts';
import type { BattleState, LogEntry, UnitState } from './state.ts';
import type { Stats } from './types.ts';

export interface ResolvedOptions {
  seed: number;
  /** `roll`: each damage instance rolls its crit. `expectation`: crit rate is averaged in. */
  critMode: 'roll' | 'expectation';
  /** `auto`: Assist Skills may fire via kit auto-rules. `manual`: Assist Skills are controlled exclusively via `Driver.assists`. */
  assistMode: 'auto' | 'manual';
  /** Record the battle log. Off for bulk search. */
  log: boolean;
  /** Stop after this many decisions, whatever the state. Safety net against infinite loops. */
  maxSteps: number;
  /** Stop once this much action value has elapsed. */
  maxAv: number;
  /** End the battle once this many cycles have been used up (0: unlimited). */
  maxCycles: number;
  /** Outcome recorded when the cycle limit ends an uncleared battle. */
  cycleLimitOutcome: 'lose' | 'limit';
  startSp: number;
  /** Technique points available before battle (one per technique used). */
  techniquePoints: number;
  /** Unit index of the attack-type technique initiator. */
  techniqueInitiator?: number;
  /** Fraction of max energy characters start with. */
  startEnergyRatio: number;
  /** Apply techniques before the first turn. */
  techniques: boolean;
  /** Emit the `battleStart` event (default true). Off for out-of-combat panel previews. */
  battleStart: boolean;
}

/**
 * A battle: static definitions plus mutable state.
 * `defs` and `mods` are shared by clones; everything that changes lives in `st`, so a battle is
 * cloned by structured-cloning `st` alone.
 */
export interface Battle {
  defs: UnitDef[];
  /** Modules per unit, the kit first. */
  mods: Module[][];
  options: ResolvedOptions;
  rules: Rules;
  st: BattleState;
  ctx: Ctx;
  /** Bookkeeping for the ability being executed. Not cloned: it never outlives a step. */
  trace: {
    /** Unit using the ability that is currently resolving. */
    actor: number;
    /** Module owner whose callback (or ability) is currently resolving, used as the source of action advances. */
    effectOwner: number;
    /** Enemies hit by that ability so far (basic attacks regenerate more energy against crowds). */
    enemiesHit: number[];
    /** True while inside `emit()`, so reactive attacks in `on()` handlers run as distinct attack actions. */
    inEmit: boolean;
    /** Active coalescing frame during `ability.use()` so multi-target / multi-segment loops emit one `afterAttack`. */
    coalesce: {
      actor: number;
      attacker: number;
      kind: 'basic' | 'skill' | 'ult' | 'fua' | 'technique' | 'elation' | null;
      beforeTargets: number[];
      afterTargets: number[];
    } | null;
    /** Effective toughness reductions recorded since the current attack began (see `takeToughness`). */
    toughLog: { src: number; target: number; amount: number }[];
    /** True while a unit's own turn action (`perform(..., 'turn')`) is actively executing. */
    inTurnAction: boolean;
    /** Per-unit recursion depth counter for `stats()`, guarding cross-unit / self-probing aura cycles. */
    statsDepth: number[];
  };
  /** Spawns reserve enemies of the active wave up to `rules.maxEnemiesOnField` when a slot opens. */
  refillWave?: () => void;
}

export function touch(b: Battle, i: number): void {
  const u = b.st.units[i];
  if (!u) return;
  u.version++;
  // Module stats are allowed to inspect other units (alive state, statuses, HP, summons, etc.).
  // A per-unit version alone leaves those readers stale when a different unit changes.
  b.st.statsEpoch++;
}

export function unit(b: Battle, i: number): UnitState {
  return b.st.units[i];
}

export function alive(b: Battle, i: number): boolean {
  const u = b.st.units[i];
  return u.deployed && u.alive;
}

/** Whether a control effect currently stops the unit from acting. */
export function blocked(b: Battle, i: number): boolean {
  const def = b.defs[i];
  const master = b.st.units[i]?.master !== undefined ? b.st.units[i].master : def.master;
  // Non-memosprite summons (Lightning-Lord, Numby) cannot act while their master is down or controlled;
  // Memosprites (憶靈) and independent cleanse summons (龍靈, 浮元) are not blocked by master CC.
  if (master !== undefined && master >= 0 && !def.memosprite && !def.countdown && (!alive(b, master) || (!def.independentControl && blocked(b, master)))) return true;
  const statuses = b.st.units[i].statuses;
  for (let k = 0; k < statuses.length; k++) if (statuses[k].control === 'frozen' || statuses[k].control === 'stun') return true;
  return false;
}

/** True while any module of `i` marks the unit as off the field (untargetable, no turns). */
export function isOffField(b: Battle, i: number): boolean {
  const list = b.mods[i];
  if (list) {
    for (let k = 0; k < list.length; k++) if (list[k].offField?.(b.ctx, i)) return true;
  }
  const def = b.defs[i];
  const master = b.st.units[i]?.master !== undefined ? b.st.units[i].master : def.master;
  if (def.summon && !def.countdown && master !== undefined && master >= 0 && isOffField(b, master)) return true;
  return false;
}

/** True while any module of `i` forbids taking turns / extra turns / action advances (Robin in Concerto). */
/** True while any module of `i` hides it from targeting without removing its turns. */
export function isUntargetable(b: Battle, i: number): boolean {
  const list = b.mods[i];
  if (list) {
    for (let k = 0; k < list.length; k++) if (list[k].untargetable?.(b.ctx, i)) return true;
  }
  return false;
}

/** Lowest HP any module of `i` protects from all damage (including true and environment damage). */
export function minimumHpOf(b: Battle, i: number): number {
  let floor = 0;
  const list = b.mods[i];
  if (list) {
    for (let k = 0; k < list.length; k++) {
      const value = list[k].minimumHp?.(b.ctx, i);
      if (value !== undefined && Number.isFinite(value) && value > floor) floor = value;
    }
  }
  return floor;
}

export function cannotAct(b: Battle, i: number): boolean {
  const list = b.mods[i];
  if (!list) return false;
  for (let k = 0; k < list.length; k++) if (list[k].cannotAct?.(b.ctx, i)) return true;
  return false;
}

/** Living units on the other side of `i`. On-field memosprites are targetable by enemies. */
export function foes(b: Battle, i: number): number[] {
  const out: number[] = [];
  const ally = b.defs[i].side === 'ally';
  for (let k = 0; k < b.defs.length; k++) {
    const kd = b.defs[k];
    if ((kd.side === 'ally') !== ally && (!kd.summon || kd.memosprite) && alive(b, k) && !isOffField(b, k) && !isUntargetable(b, k)) out.push(k);
  }
  return out;
}

/** Living non-summon units on the same side as `i`, including itself. */
export function friends(b: Battle, i: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < b.defs.length; k++) if (b.defs[k].side === b.defs[i].side && !b.defs[k].summon && alive(b, k)) out.push(k);
  return out;
}

/** Living units on the same side as `i`, including active deployed memosprites. */
export function teamTargets(b: Battle, i: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < b.defs.length; k++) {
    const kd = b.defs[k];
    if (kd.side === b.defs[i].side && (!kd.summon || kd.memosprite) && alive(b, k)) out.push(k);
  }
  return out;
}

/**
 * Compute a unit's stats from base + traces + equipment + statuses + module conditionals.
 * Result is cached until the unit is touched. As a side effect the unit's max HP (and current HP)
 * is reconciled with the computed max HP.
 */
export function stats(b: Battle, i: number): Stats {
  const u = b.st.units[i];
  if (u.cache && u.cache.version === u.version && u.cache.epoch === b.st.statsEpoch) return u.cache.stats;
  const def = b.defs[i];
  const prevDepth = b.trace.statsDepth[i] ?? 0;
  if (prevDepth >= 2) {
    return u.cache?.stats ?? finalize({ ...def.trace, ...def.equipment }, def.base);
  }
  b.trace.statsDepth[i] = prevDepth + 1;
  try {
    const acc: Stats = {};
    addStats(acc, def.trace);
    addStats(acc, def.equipment);
    for (const s of u.statuses) statusStats(acc, s);
    const mods = b.mods[i];
    for (let k = 0; k < mods.length; k++) {
      const extra = mods[k].stats?.(b.ctx, i);
      if (extra) addStats(acc, extra);
    }
    // Conversions read the finished additive pool (e.g. "CRIT Rate +10% of Break Effect").
    const pool: Readonly<Stats> = acc;
    for (let k = 0; k < mods.length; k++) {
      const conv = mods[k].statsFrom?.(b.ctx, i, pool);
      if (conv) addStats(acc, conv);
    }
    const out = finalize(acc, def.base);
    // Multi-phase enemies: max HP is the current phase's bar (base.HP is the first phase).
    if (def.enemy?.phases) out.HP = def.enemy.phases[Math.min(u.phase, def.enemy.phases.length - 1)];
    if (prevDepth === 0) {
      // Max HP changed under the unit: current HP follows by the same amount, never below 1 while alive.
      const maxHp = out.HP ?? 0;
      if (maxHp !== u.maxHp) {
        u.hp = u.alive ? Math.max(1, u.hp + (maxHp - u.maxHp)) : 0;
        u.maxHp = maxHp;
        // Reconciliation changes HP, which may itself be read by another unit's conditional aura.
        // Invalidate every other cached panel before publishing this cache entry.
        b.st.statsEpoch++;
      }
      u.cache = { version: u.version, epoch: b.st.statsEpoch, stats: out };
    }
    return out;
  } finally {
    b.trace.statsDepth[i] = prevDepth;
  }
}

/**
 * Re-read a unit's speed. A waiting unit keeps its distance to act, so when its speed changes its
 * remaining action value is rescaled: newAV = oldAV × oldSPD / newSPD.
 */
export function syncSpeed(b: Battle, i: number): void {
  const u = b.st.units[i];
  const spd = stats(b, i).SPD ?? 0;
  if (spd === u.spd) return;
  if (u.spd > 0 && spd > 0 && u.deployed) {
    if (i !== b.st.current) u.av = (u.av * u.spd) / spd;
    if (u.resumeAv !== undefined) u.resumeAv = (u.resumeAv * u.spd) / spd;
  }
  u.spd = spd;
}

export function syncAll(b: Battle): void {
  for (let i = 0; i < b.st.units.length; i++) if (b.st.units[i].deployed) syncSpeed(b, i);
}

/** Send an event to every module of every unit. */
export function emit(b: Battle, event: GameEvent): void {
  const prev = b.trace.inEmit;
  const prevOwner = b.trace.effectOwner;
  b.trace.inEmit = true;
  try {
    const mods = b.mods;
    for (let i = 0; i < mods.length; i++) {
      const list = mods[i];
      for (let k = 0; k < list.length; k++) {
        const hook = list[k].on;
        if (!hook) continue;
        b.trace.effectOwner = i;
        hook(event, b.ctx, i);
      }
    }
  } finally {
    b.trace.effectOwner = prevOwner;
    b.trace.inEmit = prev;
  }
}

export function push(b: Battle, kind: LogEntry['kind'], text: string, extra: { unit?: number; target?: number; data?: LogEntry['data'] } = {}): void {
  if (!b.options.log) return;
  b.st.log.push({
    i: b.st.log.length + 1,
    av: b.st.totalAv,
    cycle: b.st.cyclesUsed + 1,
    kind,
    text,
    unit: extra.unit,
    target: extra.target,
    data: extra.data,
  });
}

export function core(s: Stats): CoreStats {
  return { HP: s.HP ?? 0, ATK: s.ATK ?? 0, DEF: s.DEF ?? 0, SPD: s.SPD ?? 0 };
}
