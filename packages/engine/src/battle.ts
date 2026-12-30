import { changeSp, createContext, gainEnergy, maxEnergyOf, onAttackCompleted, resync, syncImplantedWeaknesses, takeToughness, tickBreakControl, tickDot, tickHot } from './combat.ts';
import { alive, blocked, cannotAct, emit, foes, isOffField, push, stats, touch, type Battle, type ResolvedOptions } from './internal.ts';
import type { ActionCommand, Ability, AssistCommand, Ctx, Rules, UnitDef } from './kit.ts';
import { makeRng } from './rng.ts';
import type { StatusInstance } from './status.ts';
import type { BattleState } from './state.ts';

export { stats as getStats, alive as isAlive };

/**
 * Numbers of the universal rules. The data package replaces these with sourced, verified values;
 * the defaults let the engine run and be tested on its own.
 */
export const DEFAULT_RULES: Rules = {
  cycleAv: 10000,
  firstCycleAv: 150,
  laterCycleAv: 100,
  waveResetsCycle: false,
  maxEnemiesOnField: 5,
  maxSp: 5,
  basicEnergyFew: 20,
  basicEnergyMany: 30,
  basicManyTargets: 3,
  ultEnergy: 5,
  hitEnergy: 10,
  killEnergy: 10,
  techniqueEnergy: 0,
  breakDelay: 0.25,
  nonWeaknessToughnessFactor: 0,
  techniquePointsMax: 5,
  breakBase: (level) => 3767.5533 * (breakCurve(level) / breakCurve(80)),
  breakElementScaling: { Physical: 2, Fire: 2, Ice: 1, Lightning: 1, Wind: 1.5, Quantum: 0.5, Imaginary: 0.5 },
  breakHitUniversal: 0.9,
  breakEffects: {},
};

/** Level term of break damage: 33.37 + 0.1303·L + 0.0008875·L² + 0.00000075·L³. */
export function breakCurve(level: number): number {
  return 33.37 + 0.1303 * level + 0.0008875 * level * level + 0.00000075 * level * level * level;
}

export interface BattleOptions {
  /** Seed for crit rolls. */
  seed?: number;
  critMode?: 'roll' | 'expectation';
  /** `auto` (default): Assist Skills fire via kit auto-rules. `manual`: controlled exclusively via `Driver.assists`. */
  assistMode?: 'auto' | 'manual';
  /** Record the battle log. Turn off for bulk search. */
  log?: boolean;
  /** Stop after this many decisions, whatever the state. Safety net against infinite loops. */
  maxSteps?: number;
  /** Stop once this much action value has elapsed. */
  maxAv?: number;
  /**
   * Cycle limit of a timed challenge (混沌回憶 / 虛構敘事 / 異相仲裁): once the limit is used up and the
   * field is still not cleared, the battle ends. A field cleared by the turn that paid for the
   * last cycle still counts as a win.
   */
  maxCycles?: number;
  /**
   * How reaching `maxCycles` with the field uncleared is recorded: `lose` (default; 混沌回憶 /
   * 異相仲裁 end the challenge) or `limit` (虛構敘事 only stops the clock and settles the score).
   */
  cycleLimitOutcome?: 'lose' | 'limit';
  /** Technique points available before battle (default 5, capped by `rules.techniquePointsMax`). */
  techniquePoints?: number;
  /** Unit index of the attack-type technique that starts the battle (default: first attack-type ally). */
  techniqueInitiator?: number;
  startSp?: number;
  /** Fraction of max energy characters start with. */
  startEnergyRatio?: number;
  /** Apply techniques before the first turn. */
  techniques?: boolean;
  /** Emit the `battleStart` event (default true). Off for out-of-combat panel previews. */
  battleStart?: boolean;
}

export interface Driver {
  /** Called before `nextUnit`'s turn begins and again after each ultimate. Return ultimates to use now, in order. */
  ults?: (b: Battle, nextUnit: number) => UltCommand[];
  /** Optional window callback for Assist Skills (`assistMode: 'manual'`), checked when no ultimate cuts in. */
  assists?: (b: Battle, nextUnit: number) => AssistCommand[];
  /** Called when it is `unit`'s turn. */
  action: (b: Battle, unit: number) => ActionCommand;
}

/** An ultimate used outside the unit's own turn, so the command names its caster. */
export interface UltCommand extends ActionCommand {
  unit: number;
}

export type Outcome = 'win' | 'lose' | 'limit';

export type StepResult =
  | { kind: 'ult'; unit: number; ability: string; targets: number[] }
  | { kind: 'assist'; unit: number; owner: number; ability: string; targets: number[] }
  | { kind: 'action'; unit: number; ability: string; targets: number[] }
  | { kind: 'skip'; unit: number; reason: string }
  | { kind: 'done'; outcome: Outcome; reason: string };

const TIE = 1e-9;

function resolveOptions(options: BattleOptions): ResolvedOptions {
  return {
    seed: options.seed ?? 1,
    critMode: options.critMode ?? 'roll',
    assistMode: options.assistMode ?? 'auto',
    log: options.log ?? true,
    maxSteps: options.maxSteps ?? 4000,
    maxAv: options.maxAv ?? Number.POSITIVE_INFINITY,
    maxCycles: options.maxCycles ?? 0,
    cycleLimitOutcome: options.cycleLimitOutcome ?? 'lose',
    techniquePoints: options.techniquePoints ?? 5,
    techniqueInitiator: options.techniqueInitiator,
    startSp: options.startSp ?? 3,
    startEnergyRatio: options.startEnergyRatio ?? 0.5,
    techniques: options.techniques ?? true,
    battleStart: options.battleStart ?? true,
  };
}

function mergeRules(base: Rules, override: Partial<Rules>): Rules {
  return {
    ...base,
    ...override,
    breakElementScaling: { ...base.breakElementScaling, ...override.breakElementScaling },
    breakEffects: { ...base.breakEffects, ...override.breakEffects },
  };
}

function createState(defs: UnitDef[], seed: number, firstCycleAv: number): BattleState {
  return {
    units: defs.map((def) => ({
      hp: 0,
      maxHp: 0,
      energy: 0,
      av: 0,
      spd: 0,
      toughness: def.enemy?.maxToughness ?? 0,
      broken: false,
      extraWeaknesses: [],
      phase: 0,
      alive: def.memosprite || def.initiallyDormant ? false : true,
      deployed: def.side !== 'enemy' && !def.memosprite,
      spawned: def.side !== 'enemy' && !def.memosprite,
      summonedOnce: false,
      thawing: false,
      statuses: [],
      mods: [def.kit, ...(def.modules ?? [])].map((m) => (m.createState ? m.createState() : null)),
      version: 0,
      cache: undefined,
      extraNext: false,
      master: def.master,
      nextAdvance: 0,
      turns: 0,
      damageDealt: 0,
      nonTrueDamageDealt: 0,
    })),
    sp: 0,
    techniquePoints: 0,
    techniquesCast: [],
    totalAv: 0,
    cyclesUsed: 0,
    cycleAvLeft: firstCycleAv,
    steps: 0,
    turnSeq: 0,
    statsEpoch: 0,
    rng: makeRng(seed),
    phase: 'window',
    next: -1,
    current: -1,
    currentIsExtra: false,
    ticking: false,
    wave: 0,
    fuaQueue: [],
    log: [],
    statusSeq: 0,
    punchlines: 0,
    totalPunchlines: 0,
    ahaInstantActive: false,
    elationSkillActor: -1,
    outcome: undefined,
    outcomeReason: '',
  };
}

/**
 * Create a battle. Techniques resolve and everyone is placed on the action-value wheel, so the
 * first call to `advance` already faces a decision (whose turn it is, and any ready ultimates).
 */
export function createBattle(defs: UnitDef[], options: BattleOptions = {}, rules: Partial<Rules> = {}): Battle {
  const resolved = resolveOptions(options);
  const mergedRules = mergeRules(DEFAULT_RULES, rules);
  const copiedDefs = defs.slice();
  const b: Battle = {
    defs: copiedDefs,
    mods: copiedDefs.map((def) => (def.modules ? [def.kit, ...def.modules] : [def.kit])),
    options: resolved,
    rules: mergedRules,
    st: createState(copiedDefs, resolved.seed, mergedRules.firstCycleAv ?? 150),
    ctx: undefined as unknown as Ctx,
    trace: { actor: -1, effectOwner: -1, enemiesHit: [], inEmit: false, coalesce: null, toughLog: [], inTurnAction: false, statsDepth: [] },
  };
  b.ctx = createContext(b);
  b.refillWave = () => void spawnWaveEnemies(b, b.st.wave, true);
  startBattle(b);
  return b;
}

/**
 * An independent copy: state is deep-cloned, unit definitions are shared. Dynamic mid-battle spawns
 * (`spawnDynamicEnemy`) replace `defs` / `mods` copy-on-write, so branches stay isolated.
 */
export function cloneBattle(b: Battle): Battle {
  const clone: Battle = {
    ...b,
    st: structuredClone(b.st),
    trace: { actor: -1, effectOwner: -1, enemiesHit: [], inEmit: false, coalesce: null, toughLog: [], inTurnAction: false, statsDepth: [] },
  };
  clone.ctx = createContext(clone);
  clone.refillWave = () => void spawnWaveEnemies(clone, clone.st.wave, true);
  return clone;
}

/** 1-based cycle the battle is in: cycle 1 covers the first 150 AV (0T), each subsequent cycle covers 100 AV. */
export function cycleOf(b: Battle): number {
  return b.st.cyclesUsed + 1;
}

/** 0-based MoC-style cycle count (`T`): 0 during the first 150 AV, +1 for each further 100 AV (honoring MoC wave resets when enabled). */
export function tOfBattle(b: Battle): number {
  return b.st.cyclesUsed;
}

/** True when the unit's ultimate is ready to use (at or above its minimum threshold). */
export function ultReady(b: Battle, i: number): boolean {
  if (b.defs[i].side !== 'ally' || !alive(b, i) || (isOffField(b, i) && cannotAct(b, i)) || maxEnergyOf(b, i) <= 0) return false;
  const sg = b.defs[i].kit.specialGauge;
  let need = sg !== undefined
    ? (typeof sg.ultThreshold === 'function' ? sg.ultThreshold(b.ctx, i) : sg.ultThreshold)
    : maxEnergyOf(b, i);
  const mods = b.mods[i];
  for (let k = 0; k < mods.length; k++) {
    const t = mods[k].ultThreshold?.(b.ctx, i);
    if (t !== undefined) need = Math.min(need, t);
  }
  return b.st.units[i].energy >= need - 1e-9;
}

function abilityOf(b: Battle, i: number, id: string): Ability {
  const ability = b.defs[i].kit.abilities[id];
  if (!ability) throw new Error(`unit "${b.defs[i].name}" has no ability "${id}"`);
  return ability;
}

function assertCommand(b: Battle, i: number, cmd: ActionCommand, via: 'turn' | 'ult'): void {
  const ability = abilityOf(b, i, cmd.ability);
  if (!alive(b, i)) throw new Error(`${b.defs[i].name} cannot act: not on the field`);
  if (via === 'ult') {
    if (ability.kind !== 'ult') throw new Error(`"${cmd.ability}" is not an ultimate`);
    if (!ultReady(b, i)) throw new Error(`${b.defs[i].name} used an ultimate without enough energy`);
    const cost = ability.energyCost ?? maxEnergyOf(b, i);
    if (b.st.units[i].energy < cost - 1e-9) throw new Error(`${b.defs[i].name} used "${cmd.ability}" without enough energy (${b.st.units[i].energy.toFixed(1)}/${cost})`);
  } else if (ability.kind !== 'basic' && ability.kind !== 'skill' && !(b.defs[i].summon && ability.kind === 'fua')) {
    throw new Error(`"${cmd.ability}" cannot be used as a turn action`);
  }
  if ((ability.sp ?? 0) < 0 && b.st.sp + ability.sp! < 0) throw new Error(`not enough skill points for "${cmd.ability}" (${b.st.sp})`);
  for (const t of cmd.targets) if (!alive(b, t)) throw new Error(`target ${t} of "${cmd.ability}" is not on the field`);
}

/** The default targets of an ability when a caller gives none: enemies for attacks, self otherwise. */
function defaultTargets(b: Battle, i: number, ability: Ability): number[] {
  const enemies = foes(b, i);
  if (ability.kind === 'ult' || ability.kind === 'basic' || ability.kind === 'skill' || ability.kind === 'fua') return enemies.length ? [enemies[0]] : [];
  return [i];
}

/** Resolve a queued follow-up attack. Follow-ups are full abilities, just not turn actions. */
function drainFua(b: Battle): void {
  let guard = 0;
  while (b.st.fuaQueue.length) {
    if (++guard > 50) {
      b.st.fuaQueue.length = 0;
      break;
    }
    const job = b.st.fuaQueue.shift()!;
    if (!alive(b, job.unit)) continue;
    const ability = abilityOf(b, job.unit, job.ability);
    perform(b, job.unit, ability, job.targets ?? defaultTargets(b, job.unit, ability), 'fua');
  }
}

/** Execute one ability end to end: its effects, queued follow-ups, then skill points and energy. */
function perform(b: Battle, i: number, ability: Ability, targets: number[], via: 'turn' | 'ult' | 'fua' | 'technique'): void {
  const outer = { actor: b.trace.actor, effectOwner: b.trace.effectOwner, enemiesHit: b.trace.enemiesHit, inTurnAction: b.trace.inTurnAction };
  b.trace.actor = i;
  b.trace.effectOwner = i;
  b.trace.enemiesHit = [];
  if (via === 'turn') b.trace.inTurnAction = true;
  const evKind = ability.kind as 'basic' | 'skill' | 'ult' | 'fua' | 'technique';
  const evVia = via as 'turn' | 'ult' | 'fua' | 'technique';
  emit(b, { type: 'abilityStart', unit: i, ability: ability.id, kind: evKind, via: evVia });

  if (via === 'turn') emit(b, { type: 'beforeAction', unit: i });
  if (ability.kind === 'ult') {
    // The ultimate spends its energy cost before it resolves (default: the whole bar).
    const cost = ability.energyCost ?? maxEnergyOf(b, i);
    b.st.units[i].energy = Math.max(0, b.st.units[i].energy - cost);
    touch(b, i);
    emit(b, { type: 'ult', unit: i, targets });
  }
  const label = ability.name ?? ability.id;
  push(b, 'action', `${b.defs[i].name} 施放【${label}】${targets.length ? ` → ${targets.map((t) => b.defs[t].name).join('、')}` : ''}`, {
    unit: i,
    data: { ability: ability.id, kind: ability.kind, via, targets, av: b.st.totalAv, cycle: cycleOf(b) },
  });

  const outerCoalesce = b.trace.coalesce;
  const toughMark = b.trace.toughLog.length;
  const frame: NonNullable<Battle['trace']['coalesce']> = {
    actor: i,
    attacker: i,
    kind: null,
    beforeTargets: [],
    afterTargets: [],
  };
  b.trace.coalesce = frame;
  try {
    ability.use(b.ctx, i, targets);
  } finally {
    b.trace.coalesce = outerCoalesce;
  }
  if (frame.kind !== null && frame.afterTargets.length > 0) {
    onAttackCompleted(b, frame.attacker, frame.afterTargets);
    // Every toughness entry recorded during the frame belongs to this attack (nested attacks took theirs already).
    const toughness = takeToughness(b, toughMark, i, true);
    emit(b, toughness ? { type: 'afterAttack', unit: frame.attacker, kind: frame.kind, targets: frame.afterTargets, toughness } : { type: 'afterAttack', unit: frame.attacker, kind: frame.kind, targets: frame.afterTargets });
  }
  drainFua(b);
  if (ability.sp) changeSp(b, ability.sp, i);
  const energy = typeof ability.energy === 'function' ? ability.energy(b.trace.enemiesHit.length) : (ability.energy ?? 0);
  if (energy) gainEnergy(b, i, energy, label);
  if (via === 'turn') {
    const actKind: 'basic' | 'skill' | 'ult' | 'fua' =
      ability.kind === 'skill' || ability.kind === 'ult' || ability.kind === 'fua' ? ability.kind : 'basic';
    if (!ability.notSkill) {
      emit(b, { type: 'afterAction', unit: i, kind: actKind });
      if (ability.kind === 'skill') emit(b, { type: 'skill', unit: i, targets });
    }
    drainFua(b);
  }
  resync(b);
  emit(b, { type: 'abilityEnd', unit: i, ability: ability.id, kind: evKind, via: evVia });
  b.trace.toughLog.length = 0;
  b.trace.actor = outer.actor;
  b.trace.effectOwner = outer.effectOwner;
  b.trace.enemiesHit = outer.enemiesHit;
  b.trace.inTurnAction = outer.inTurnAction;
}

/** Spawn unspawned enemies of `wave` up to `rules.maxEnemiesOnField` (default 5). */
function spawnWaveEnemies(b: Battle, wave: number, isRefill: boolean): number {
  const cap = b.rules.maxEnemiesOnField ?? 5;
  let onField = 0;
  let unspawnedInWave = 0;
  for (let i = 0; i < b.defs.length; i++) {
    if (b.defs[i].side !== 'enemy') continue;
    if (alive(b, i)) onField++;
    if (!b.defs[i].enemySummon && (b.defs[i].wave ?? 0) === wave && !b.st.units[i].spawned) unspawnedInWave++;
  }
  if (unspawnedInWave === 0) return 0;
  if (isRefill && onField < cap) {
    // Clear defeated enemy cards from the stage so replaced slots stay within the 5-unit cap.
    for (let i = 0; i < b.defs.length; i++) {
      if (b.defs[i].side === 'enemy' && b.st.units[i].spawned && !b.st.units[i].alive) b.st.units[i].deployed = false;
    }
  }
  const spawned: number[] = [];
  for (let i = 0; i < b.defs.length && onField < cap; i++) {
    const def = b.defs[i];
    if (def.side !== 'enemy' || def.enemySummon || (def.wave ?? 0) !== wave) continue;
    const u = b.st.units[i];
    if (u.spawned) continue;
    u.spawned = true;
    u.deployed = true;
    u.alive = true;
    u.hp = stats(b, i).HP ?? 0;
    u.maxHp = u.hp;
    u.spd = stats(b, i).SPD ?? 0;
    u.av = u.spd > 0 ? b.rules.cycleAv / u.spd : Number.POSITIVE_INFINITY;
    u.toughness = def.enemy?.maxToughness ?? 0;
    onField++;
    spawned.push(i);
  }
  if (isRefill && spawned.length > 0) {
    for (const idx of spawned) {
      push(b, 'info', `${b.defs[idx].name} 補位登場`, { target: idx });
      emit(b, { type: 'enemyEnter', unit: idx });
    }
  }
  return spawned.length;
}

/** Put the next enemy wave on the field when every enemy of the current wave is down. */
function deployNextWave(b: Battle): boolean {
  if (b.defs.some((def, i) => def.side === 'enemy' && ((def.wave ?? 0) === b.st.wave ? b.st.units[i].alive : alive(b, i)))) return false;
  const next = b.st.wave + 1;
  if (!b.defs.some((def, i) => def.side === 'enemy' && def.wave === next && !b.st.units[i].spawned)) return false;
  b.st.wave = next;
  if (b.rules.waveResetsCycle) {
    const firstAv = b.rules.firstCycleAv ?? 150;
    const laterAv = b.rules.laterCycleAv ?? 100;
    b.st.cycleAvLeft = b.st.cyclesUsed === 0 ? firstAv : laterAv;
    for (let i = 0; i < b.defs.length; i++) {
      const def = b.defs[i];
      const u = b.st.units[i];
      if (def.side !== 'ally' || !u.deployed || !u.alive) continue;
      // Clear immediate 0-AV extra turns and stale pre-extra action bars from the previous wave;
      // speed-spaced extra-turn sequences (e.g. Khaslana's transformation) keep `extraNext`.
      if (u.extraNext && u.av <= TIE) u.extraNext = false;
      u.resumeAv = undefined;
      u.scheduledExtraAv = undefined;
      u.nextAdvance = 0;
      if (isOffField(b, i)) {
        u.av = Number.POSITIVE_INFINITY;
        continue;
      }
      const spd = stats(b, i).SPD ?? 0;
      u.spd = spd;
      u.av = spd > 0 ? b.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
    }
  }
  // Remove previous wave's defeated corpses before deploying the new wave.
  for (let i = 0; i < b.defs.length; i++) {
    if (b.defs[i].side === 'enemy' && b.st.units[i].spawned && !b.st.units[i].alive) b.st.units[i].deployed = false;
  }
  const count = spawnWaveEnemies(b, next, false);
  if (count <= 0) return false;
  push(b, 'wave', `第 ${next + 1} 波敵人登場${b.rules.waveResetsCycle ? '（重置本輪行動值）' : ''}`, { data: { wave: next } });
  emit(b, { type: 'waveStart', wave: next });
  resync(b);
  return true;
}

/** Enemies still to come count as unfinished business; the battle is over when none is left. */
function enemiesRemain(b: Battle): boolean {
  for (let i = 0; i < b.defs.length; i++) if (b.defs[i].side === 'enemy' && b.st.units[i].alive) return true;
  return false;
}

function alliesRemain(b: Battle): boolean {
  // Summons are not counted: they stay on the field after their master falls.
  for (let i = 0; i < b.defs.length; i++) if (b.defs[i].side === 'ally' && !b.defs[i].summon && alive(b, i)) return true;
  return false;
}

/** Set the outcome when the battle has ended; returns true if it has. */
function checkOutcome(b: Battle): boolean {
  const st = b.st;
  if (st.outcome) return true;
  if (!alliesRemain(b)) return finish(b, 'lose', '我方全員倒下');
  deployNextWave(b);
  if (!enemiesRemain(b)) return finish(b, 'win', '敵方全員被擊敗');
  if (st.steps >= b.options.maxSteps) return finish(b, 'limit', `達到步數上限 ${b.options.maxSteps}`);
  if (st.totalAv >= b.options.maxAv) return finish(b, 'limit', `達到行動值上限 ${b.options.maxAv}`);
  return false;
}

function finish(b: Battle, outcome: Outcome, reason: string): boolean {
  b.st.outcome = outcome;
  b.st.outcomeReason = reason;
  b.st.phase = 'done';
  push(b, 'info', `戰鬥結束：${reason}（${cycleOf(b)} 輪，AV ${b.st.totalAv.toFixed(1)}）`, { data: { outcome } });
  return true;
}

/**
 * Who acts next: the smallest action value; ties go to the earlier lineup position. Speeds are
 * reconciled first, so a unit whose speed changed while waiting keeps its distance to act.
 */
function chooseNext(b: Battle): void {
  resync(b);
  let best = -1;
  for (let i = 0; i < b.defs.length; i++) {
    if (!alive(b, i) || cannotAct(b, i) || isOffField(b, i)) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    const cand = b.st.units[i];
    const cur = b.st.units[best];
    if (cand.av < cur.av - TIE) best = i;
    else if (Math.abs(cand.av - cur.av) <= TIE) {
      // Ties go to a unit waiting for an extra turn (granted the immediate action), then lineup order.
      if (cand.extraNext && !cur.extraNext) best = i;
      else if (cand.extraNext === cur.extraNext && b.defs[i].order < b.defs[best].order) best = i;
    }
  }
  b.st.next = best;
}

function startBattle(b: Battle): void {
  const st = b.st;
  st.sp = b.options.startSp;
  // Seed every deployed unit with its base HP before evaluating any conditional module stats.
  // Cross-unit auras may inspect teammates' HP / HP ratio; initializing and calculating units in
  // one pass made early units observe later allies at 0 HP and cache the wrong opening panel.
  for (let i = 0; i < b.defs.length; i++) {
    const def = b.defs[i];
    const u = st.units[i];
    if (!u.deployed) continue;
    u.maxHp = def.base.HP;
    u.hp = def.base.HP;
  }
  // Deploy the opening enemy wave before final panel calculation. Enemy presence / HP can itself
  // affect team auras, so the ally cache must be stabilized against the actual opening battlefield.
  spawnWaveEnemies(b, 0, false);
  // A stat module may change its owner's Max HP, which in turn affects another unit's conditional
  // stats. Repeat until a complete pass no longer changes the global cache epoch (bounded).
  for (let pass = 0; pass <= b.defs.length; pass++) {
    const epoch = st.statsEpoch;
    for (let i = 0; i < b.defs.length; i++) {
      if (st.units[i].deployed) stats(b, i);
    }
    if (st.statsEpoch === epoch) break;
  }
  // With all HP-dependent modules reconciled, initialize action bars from the stable panels.
  for (let i = 0; i < b.defs.length; i++) {
    const def = b.defs[i];
    const u = st.units[i];
    if (!u.deployed) continue;
    const s = stats(b, i);
    u.maxHp = s.HP ?? 0;
    u.hp = Math.min(u.maxHp, u.hp);
    u.spd = s.SPD ?? 0;
    u.av = u.spd > 0 ? b.rules.cycleAv / u.spd : Number.POSITIVE_INFINITY;
    u.energy = def.maxEnergy * b.options.startEnergyRatio;
    u.toughness = def.enemy?.maxToughness ?? 0;
  }
  // Techniques resolve before anything counted as "the battle".
  // Techniques resolve before anything counted as "the battle". Rules (from the game's technique text):
  //  - every technique costs one technique point (max 5 by default);
  //  - field-type techniques ("我方製造的領域效果最多存在 1 個"): only the last one cast (later party
  //    order) stays active; overwritten ones are not cast and cost no point;
  //  - attack-type techniques ("立即攻擊敵人，進入戰鬥後…"): only the initiator, the character who
  //    actually attacks to start the battle, triggers theirs; others are not cast.
  st.techniquePoints = Math.min(b.rules.techniquePointsMax, Math.max(0, Math.floor(b.options.techniquePoints)));
  if (b.options.techniques) {
    const holders: { i: number; type: 'attack' | 'field' | 'buff' }[] = [];
    for (let i = 0; i < b.defs.length; i++) {
      const def = b.defs[i];
      if (def.side !== 'ally' || !def.technique || !def.kit.abilities.technique) continue;
      holders.push({ i, type: def.techniqueType ?? 'buff' });
    }
    const active = new Set<number>();
    const fields = holders.filter((h) => h.type === 'field');
    for (const h of holders) if (h.type !== 'field' && h.type !== 'attack') active.add(h.i);
    if (fields.length > 0) {
      const keep = fields[fields.length - 1];
      active.add(keep.i);
      for (const f of fields.slice(0, -1)) {
        push(b, 'info', `場地類秘技最多存在 1 個：${b.defs[keep.i].name} 的領域覆蓋了 ${b.defs[f.i].name} 的秘技（未施放）`, { unit: f.i });
      }
    }
    const attacks = holders.filter((h) => h.type === 'attack');
    if (attacks.length > 0) {
      const chosen = attacks.find((h) => h.i === b.options.techniqueInitiator) ?? attacks[0];
      active.add(chosen.i);
      for (const h of attacks) {
        if (h.i !== chosen.i) push(b, 'info', `攻擊開場類秘技僅先手觸發（先手：${b.defs[chosen.i].name}），${b.defs[h.i].name} 的秘技未施放`, { unit: h.i });
      }
    }
    for (const h of holders) {
      if (!active.has(h.i)) continue;
      const i = h.i;
      const ability = b.defs[i].kit.abilities.technique!;
      if (st.techniquePoints <= 0) {
        push(b, 'info', `秘技點不足，${b.defs[i].name} 的秘技未施放`, { unit: i });
        continue;
      }
      if (!ability.noTechniquePoint) {
        st.techniquePoints -= 1;
        push(b, 'info', `秘技點 −1（剩餘 ${st.techniquePoints}）`, { unit: i, data: { techniquePoints: st.techniquePoints } });
      }
      perform(b, i, ability, defaultTargets(b, i, ability), 'technique');
      st.techniquesCast.push(i);
    }
  }
  // Action values were set from the initial speeds above, so battle-start effects (e.g. action
  // advance from a relic set) apply on top of them. Speeds changed by techniques or battle-start
  // effects rescale the waiting unit's remaining action value.
  if (b.options.battleStart) emit(b, { type: 'battleStart' });
  resync(b);
  checkOutcome(b);
  chooseNext(b);
  if (!st.outcome) st.phase = 'window';
}

/** Begin a unit's turn: recover from break, tick DoTs, fire turn-start effects. Returns whether it may act. */
function beginTurn(b: Battle, i: number): boolean {
  const st = b.st;
  const u = st.units[i];
  const def = b.defs[i];
  st.current = i;
  st.currentIsExtra = u.extraNext;
  u.extraNext = false;
  st.turnSeq++;
  u.turns++;
  if (def.enemy && u.broken) {
    // Weakness break lasts until the enemy's turn comes round; toughness then refills.
    // Modules may extend the break state from the recovery attempt (Ruan Mei's 殘梅綻).
    let keptBroken = false;
    for (let k = 0; k < b.mods.length; k++) {
      const mods = b.mods[k];
      for (let j = 0; j < mods.length; j++) {
        if (mods[j].onBreakRecover?.(b.ctx, k, i)) keptBroken = true;
      }
    }
    if (!keptBroken) {
      u.broken = false;
      u.toughness = def.enemy.maxToughness;
      // The extra toughness pool (e.g. Fugue's 雲火昭) is restored together with the toughness bar.
      if ((u.extraToughnessMax ?? 0) > 0) u.extraToughness = u.extraToughnessMax;
    }
  }
  push(b, 'turn', `${def.name} 的回合${st.currentIsExtra ? '（額外回合）' : ''}`, { unit: i, data: { av: st.totalAv, cycle: cycleOf(b), extra: st.currentIsExtra } });

  for (const status of [...u.statuses]) {
    if (status.breakDamage) tickBreakControl(b, i, status);
    if (status.dot) {
      if (!status.dot.noAutoTick) tickDot(b, i, status);
    } else if (status.hot) tickHot(b, i, status);
  }
  if (!alive(b, i)) return false;
  // DoT ticks at turn start may have queued follow-up attacks (e.g. Blade's talent charges); resolve them now.
  drainFua(b);
  if (!alive(b, i)) return false;
  emit(b, { type: 'turnStart', unit: i, extra: st.currentIsExtra });
  if (!alive(b, i)) return false;
  if (u.statuses.some((s) => s.control === 'frozen')) u.thawing = true;
  if (blocked(b, i)) {
    push(b, 'info', `${def.name} 無法行動`, { unit: i });
    return false;
  }
  return true;
}

/** End a unit's turn: turn-end effects, status durations, then advance the action-value wheel. */
function endTurn(b: Battle, i: number): void {
  const st = b.st;
  const u = st.units[i];

  // Statuses granted by turn-end effects must last their full duration: they skip this tick.
  st.ticking = true;
  emit(b, { type: 'turnEnd', unit: i, extra: st.currentIsExtra });
  st.ticking = false;

  const kept: StatusInstance[] = [];
  const expired: StatusInstance[] = [];
  for (const status of u.statuses) {
    if (status.remaining === undefined) kept.push(status); // permanent
    else if (status.manualTurns) kept.push(status); // kit-owned duration (counts down elsewhere)
    else if (status.remaining === 0) expired.push(status); // "until end of turn": it is the end of the turn
    else if (st.currentIsExtra) kept.push(status); // extra turns do not consume turn-based status durations
    else if (status.skipTick) {
      status.skipTick = false;
      kept.push(status);
    } else {
      status.remaining -= 1;
      if (status.remaining > 0) kept.push(status);
      else expired.push(status);
    }
  }
  if (expired.length > 0) {
    u.statuses = kept;
    syncImplantedWeaknesses(b, i);
    touch(b, i);
    for (const s of expired) {
      emit(b, { type: 'statusRemoved', target: i, source: s.source, id: s.id, kind: s.kind, reason: 'expire', prevStacks: s.stacks });
    }
  }
  if (u.thawing) {
    u.thawing = false;
    // Recovering from Freeze advances the unit's next turn by 50%.
    if (!u.statuses.some((s) => s.control === 'frozen')) {
      u.nextAdvance = Math.min(1, u.nextAdvance + 0.5);
    }
  }

  // Cycle boundaries this turn's action value crossed; "每個輪開始時" effects fire once the wheel is reconciled.
  let cyclesCrossed = 0;
  if (u.deployed) {
    // Taking a turn consumes its place on the action-value wheel even if a turn-start effect
    // (most notably a lethal DoT) defeated the actor before it could choose an action.
    // Keep AV advancement separate from scheduling the actor's next turn: a defeated unit
    // advances everyone else's clocks, but must not receive a fresh action bar.
    const elapsed = u.av;
    for (let k = 0; k < st.units.length; k++) {
      if (k === i || !st.units[k].deployed || isOffField(b, k)) continue;
      st.units[k].av = Math.max(0, st.units[k].av - elapsed);
      if (st.units[k].resumeAv !== undefined) st.units[k].resumeAv = Math.max(0, st.units[k].resumeAv! - elapsed);
    }
    st.totalAv += elapsed;
    let rem = elapsed;
    const laterAv = b.rules.laterCycleAv ?? 100;
    while (rem > st.cycleAvLeft + TIE) {
      rem -= st.cycleAvLeft;
      st.cyclesUsed += 1;
      st.cycleAvLeft = laterAv;
      cyclesCrossed += 1;
    }
    st.cycleAvLeft = Math.max(0, st.cycleAvLeft - rem);
    resync(b);
    if (u.alive) {
      const spd = stats(b, i).SPD ?? 0;
      if (u.extraNext) {
        u.av = u.scheduledExtraAv ?? 0; // the accumulated advance waits for the natural turn after this extra one
        u.scheduledExtraAv = undefined;
      } else if (st.currentIsExtra && u.resumeAv !== undefined) {
        // Immediate extra turn over: restore the natural action bar and apply advances/delays from the extra turn.
        const advance = Math.min(1, Math.max(-1, u.nextAdvance));
        const fullBar = spd > 0 ? b.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
        u.av = Number.isFinite(fullBar) ? Math.max(0, u.resumeAv - advance * fullBar) : Number.POSITIVE_INFINITY;
        u.resumeAv = undefined;
        u.nextAdvance = 0;
      } else {
        // nextAdvance may be negative (delays applied to the current actor); clamp to one full bar.
        const advance = Math.min(1, Math.max(-1, u.nextAdvance));
        u.av = spd > 0 ? (b.rules.cycleAv / spd) * (1 - advance) : Number.POSITIVE_INFINITY;
        u.nextAdvance = 0;
      }
      // Off-field units (Moze's 離場) stay out of the action order until the kit brings them back.
      if (isOffField(b, i)) u.av = Number.POSITIVE_INFINITY;
    } else {
      // A defeated unit remains deployed for logs/target history, but never acts again.
      u.av = Number.POSITIVE_INFINITY;
      u.extraNext = false;
      u.resumeAv = undefined;
      u.scheduledExtraAv = undefined;
      u.nextAdvance = 0;
    }
  }
  st.current = -1;
  st.currentIsExtra = false;
  // A cycle boundary settles a timed challenge first: everything the paying turn defeated counts, so
  // only a field still uncleared when the limit is used up ends the battle.
  if (cyclesCrossed > 0 && b.options.maxCycles > 0 && st.cyclesUsed + 1 > b.options.maxCycles && !checkOutcome(b)) {
    finish(b, b.options.cycleLimitOutcome, `超過輪數上限 ${b.options.maxCycles}（第 ${st.cyclesUsed + 1} 輪開始）`);
  }
  // A new cycle opens after the turn that paid for it has fully ended: every action bar is already
  // reconciled, and the cycle-start effects (extra turns, advances, 記憶紊流 hits…) settle before
  // the next actor is chosen and the outcome is checked.
  for (let k = cyclesCrossed - 1; k >= 0 && !st.outcome; k--) {
    const cycle = st.cyclesUsed + 1 - k;
    push(b, 'info', `第 ${cycle} 輪開始`, { data: { cycle, av: st.totalAv } });
    emit(b, { type: 'cycleStart', cycle });
  }
  checkOutcome(b);
  chooseNext(b);
  if (!st.outcome) st.phase = 'window';
}

/** Shared tail of a turn action: keep the turn alive (`keepTurn`), otherwise end it. */
function finishTurnAction(b: Battle, i: number, ability: Ability): void {
  const st = b.st;
  if (ability.keepTurn && !st.outcome) {
    checkOutcome(b);
    if (!st.outcome) st.next = i;
    return;
  }
  endTurn(b, i);
}

function performAssist(b: Battle, cmd: AssistCommand): StepResult {
  const ownerDef = b.defs[cmd.owner];
  if (!ownerDef || !alive(b, cmd.owner)) throw new Error(`Assist provider ${cmd.owner} is not active`);
  if (!alive(b, cmd.unit)) throw new Error(`Assist activator ${cmd.unit} is not on the field`);
  if (!ownerDef.kit.executeAssist) throw new Error(`${ownerDef.name} does not support executeAssist`);
  b.st.steps++;
  const outer = { actor: b.trace.actor, effectOwner: b.trace.effectOwner };
  b.trace.actor = cmd.unit;
  b.trace.effectOwner = cmd.owner;
  try {
    push(b, 'action', `${b.defs[cmd.unit].name} 發動助戰技【${cmd.ability}】`, {
      unit: cmd.unit,
      data: { ability: cmd.ability, kind: 'assist', owner: cmd.owner, targets: cmd.targets, av: b.st.totalAv, cycle: cycleOf(b) },
    });
    ownerDef.kit.executeAssist(b.ctx, cmd.owner, cmd);
    drainFua(b);
    resync(b);
  } finally {
    b.trace.actor = outer.actor;
    b.trace.effectOwner = outer.effectOwner;
  }
  return { kind: 'assist', unit: cmd.unit, owner: cmd.owner, ability: cmd.ability, targets: cmd.targets };
}

/**
 * Run exactly one decision: an ultimate or assist skill at a window, a unit's whole turn, or the
 * continuation of a turn whose previous ability did not end it (`keepTurn`).
 */
export function advance(b: Battle, driver: Driver): StepResult {
  const st = b.st;
  if (st.phase === 'done') return { kind: 'done', outcome: st.outcome ?? 'limit', reason: st.outcomeReason };

  // A turn is in progress because the unit used an ability with `keepTurn`: same unit acts again.
  if (st.current >= 0) {
    const i = st.current;
    st.next = i;
    // Ultimates may still be inserted between the kept actions.
    const commands = driver.ults?.(b, i) ?? [];
    if (commands.length) {
      const cmd = commands[0];
      assertCommand(b, cmd.unit, cmd, 'ult');
      st.steps++;
      perform(b, cmd.unit, abilityOf(b, cmd.unit, cmd.ability), cmd.targets, 'ult');
      checkOutcome(b);
      if (!st.outcome) st.next = i;
      return { kind: 'ult', unit: cmd.unit, ability: cmd.ability, targets: cmd.targets };
    }
    const assists = driver.assists?.(b, i) ?? [];
    if (assists.length) {
      const res = performAssist(b, assists[0]);
      checkOutcome(b);
      if (!st.outcome) st.next = i;
      return res;
    }
    st.steps++;
    const cmd = driver.action(b, i);
    assertCommand(b, i, cmd, 'turn');
    const ability = abilityOf(b, i, cmd.ability);
    perform(b, i, ability, cmd.targets, 'turn');
    finishTurnAction(b, i, ability);
    return { kind: 'action', unit: i, ability: cmd.ability, targets: cmd.targets };
  }

  // Anything may have changed between steps (a kit or a test touching state): re-pick who is next.
  chooseNext(b);
  // Ultimate window: the player may cut in before the next unit's turn begins.
  const commands = driver.ults?.(b, st.next) ?? [];
  if (commands.length) {
    const cmd = commands[0];
    assertCommand(b, cmd.unit, cmd, 'ult');
    st.steps++;
    perform(b, cmd.unit, abilityOf(b, cmd.unit, cmd.ability), cmd.targets, 'ult');
    checkOutcome(b);
    chooseNext(b);
    return { kind: 'ult', unit: cmd.unit, ability: cmd.ability, targets: cmd.targets };
  }
  const assists = driver.assists?.(b, st.next) ?? [];
  if (assists.length) {
    const res = performAssist(b, assists[0]);
    checkOutcome(b);
    chooseNext(b);
    return res;
  }

  st.steps++;
  const i = st.next;
  if (beginTurn(b, i)) {
    const cmd = driver.action(b, i);
    assertCommand(b, i, cmd, 'turn');
    const ability = abilityOf(b, i, cmd.ability);
    perform(b, i, ability, cmd.targets, 'turn');
    finishTurnAction(b, i, ability);
    return { kind: 'action', unit: i, ability: cmd.ability, targets: cmd.targets };
  }
  const reason = !alive(b, i) ? '不在場上' : blocked(b, i) ? '被控制' : '無法行動';
  endTurn(b, i);
  return { kind: 'skip', unit: i, reason };
}

/** Run until the battle ends (or a limit is hit). Returns the final state. */
export function run(b: Battle, driver: Driver): BattleState {
  for (;;) {
    const result = advance(b, driver);
    if (result.kind === 'done') return b.st;
  }
}

/** Every turn action the unit may take right now: its kit's own list, or basic / skill on the first enemy. */
export function legalActions(b: Battle, i: number): ActionCommand[] {
  const kit = b.defs[i].kit;
  let options: ActionCommand[];
  if (kit.options) {
    options = kit.options(b.ctx, i);
  } else {
    const enemies = foes(b, i);
    if (!enemies.length) return [];
    options = [{ ability: 'basic', targets: [enemies[0]] }];
    if (kit.abilities.skill) options.push({ ability: 'skill', targets: [enemies[0]] });
  }
  // Actions the unit can actually afford right now (skill points).
  return options.filter((cmd) => {
    const ability = kit.abilities[cmd.ability];
    if (!ability) return false;
    return !((ability.sp ?? 0) < 0 && b.st.sp + (ability.sp ?? 0) < 0);
  });
}

/** Every ultimate that can be used right now, one command per ready unit. */
export function legalUlts(b: Battle): UltCommand[] {
  const out: UltCommand[] = [];
  for (let i = 0; i < b.defs.length; i++) {
    if (!ultReady(b, i)) continue;
    const kit = b.defs[i].kit;
    if (kit.ultOptions) {
      out.push(...kit.ultOptions(b.ctx, i).map((cmd) => ({ ...cmd, unit: i })));
    } else {
      const targets = defaultTargets(b, i, kit.abilities.ult);
      if (targets.length) out.push({ ability: 'ult', targets, unit: i });
    }
  }
  return out;
}

/** Every Assist Skill command that can be activated in the current window. */
export function legalAssists(b: Battle): AssistCommand[] {
  const out: AssistCommand[] = [];
  for (let i = 0; i < b.defs.length; i++) {
    if (b.defs[i].side !== 'ally' || !alive(b, i)) continue;
    const list = b.defs[i].kit.assistOptions?.(b.ctx, i);
    if (list?.length) out.push(...list);
  }
  return out;
}

export interface AutoPolicy {
  /** `asap`: use each ultimate the moment it is ready. `never`: hold all ultimates. */
  ults?: 'asap' | 'never';
}

/** A driver that plays each unit by its kit's own judgement. */
export function autoDriver(policy: AutoPolicy = {}): Driver {
  return {
    ults: policy.ults === 'never' ? undefined : (b) => (b.st.phase === 'window' ? legalUlts(b) : []),
    action: (b, i) => {
      const own = b.defs[i].kit.decide?.(b.ctx, i);
      if (own) return own;
      const options = legalActions(b, i);
      if (!options.length) throw new Error(`${b.defs[i].name} has no legal action`);
      return options[options.length - 1];
    },
  };
}

export type { Ctx };
