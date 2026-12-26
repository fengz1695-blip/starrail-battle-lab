import {
  advance,
  autoDriver,
  cloneBattle,
  legalActions,
  legalUlts,
  type ActionCommand,
  type Battle,
  type BattleOptions,
  type Driver,
  type UltCommand,
} from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from '../../kits/src/index.ts';

/** One decision in a plan. `ult` steps happen in the ultimate window, `turn` steps are a unit's turn action. */
export interface PlanStep {
  kind: 'ult' | 'turn';
  /** Unit index in the battle's `defs`. */
  unit: number;
  ability: string;
  targets: number[];
  /**
   * Absolute decision counter (`BattleState.steps`) at which this step was chosen in the search.
   * Replay uses it to keep ultimates in order relative to unrecorded enemy/summon turns.
   */
  atStep?: number;
}

export interface OptimizeOptions {
  /** Beam width: how many partial sequences survive each expansion round. */
  beamWidth?: number;
  /** Maximum number of plan steps explored. */
  maxDepth?: number;
  /** Action-value horizon after which the search stops extending a branch. */
  maxAv?: number;
  /** Skip Ultimate branches that only re-order buffs? Not implemented – all are explored. */
  options?: BattleOptions;
}

export interface OptimizeResult {
  plan: PlanStep[];
  outcome: 'win' | 'lose' | 'limit';
  /** Highest evaluation reached by any leaf (higher is better). */
  score: number;
  /** Action value elapsed after the final step of the plan. */
  totalAv: number;
  steps: number;
  /** Sum of HP left on the enemy side (deployed: current HP; not yet deployed: full HP). */
  enemyRemainingHp: number;
  /** Total HP of every enemy at the start. */
  enemyStartHp: number;
  /** Number of candidate plans evaluated. */
  expanded: number;
  /** Plan steps annotated with a human-readable description (ability name, targets, cycle). */
  readable: { cycle: number; av: number; unit: string; ability: string; targets: string[] }[];
}

/**
 * Sum of enemy HP left: current HP plus every phase bar still ahead for deployed enemies, and the
 * full HP of enemies still waiting in later waves.
 */
export function enemyRemainingHp(b: Battle): number {
  let remaining = 0;
  for (let i = 0; i < b.defs.length; i++) {
    const def = b.defs[i];
    if (def.side !== 'enemy') continue;
    const u = b.st.units[i];
    const phases = def.enemy?.phases;
    const totalPhaseHp = phases ? phases.reduce((sum, value) => sum + value, 0) : (def.base.HP ?? 0);
    if (!u.deployed) {
      remaining += totalPhaseHp;
      continue;
    }
    if (!u.alive) continue;
    const futurePhases = phases ? phases.slice(u.phase + 1).reduce((sum, value) => sum + value, 0) : 0;
    remaining += Math.max(0, u.hp) + futurePhases;
  }
  return remaining;
}

function evaluate(b: Battle): number {
  const st = b.st;
  const remaining = enemyRemainingHp(b);
  if (st.outcome === 'win') return 1e15 - st.totalAv * 1e3 - st.steps * 1e-6;
  if (st.outcome === 'lose') return -1e15 - remaining - st.steps;
  // Small tie-breaker for support setup: energy progress, active buffs, broken enemies and
  // toughness damage. It is tiny compared with HP, but keeps zero-damage setup skills alive
  // when several branches are nearly equal (e.g. before a slow main DPS gets a turn).
  let setup = 0;
  for (let i = 0; i < b.defs.length; i++) {
    const def = b.defs[i];
    const u = st.units[i];
    if (!u.alive || def.summon) continue;
    if (def.side === 'ally') {
      if (def.maxEnergy > 0) setup += 0.35 * (u.energy / def.maxEnergy);
      setup += 0.08 * u.statuses.filter((x) => x.kind === 'buff').length;
    } else if (def.enemy) {
      if (u.broken) setup += 0.25;
      if (def.enemy.maxToughness > 0) setup += 0.15 * Math.max(0, 1 - u.toughness / def.enemy.maxToughness);
    }
  }
  return -remaining + Math.max(0, 30000 - st.totalAv) * 1e-3 + setup * 1e-4;
}

/** Stable, type-preserving serialization for the plain-data battle state. */
function stableSerialize(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return `string:${JSON.stringify(value)}`;
  if (typeof value === 'boolean') return `boolean:${value ? '1' : '0'}`;
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'number:NaN';
    if (value === Number.POSITIVE_INFINITY) return 'number:+Infinity';
    if (value === Number.NEGATIVE_INFINITY) return 'number:-Infinity';
    if (Object.is(value, -0)) return 'number:-0';
    return `number:${value}`;
  }
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`;
  }
  // Runtime module state is contractually plain JSON. Keep an explicit fallback so a future
  // accidental non-JSON value cannot silently collide with a different primitive type.
  return `${typeof value}:${String(value)}`;
}

/**
 * Fingerprint of every mutable value that can affect a future decision or simulation result.
 * Logs and cache bookkeeping are excluded: they do not affect combat decisions, and their values
 * can differ solely because two equivalent branches requested stats in a different order. Module
 * state, complete statuses, RNG, queued follow-ups, punchlines, and extra-turn scheduling remain
 * included by serializing the complete semantic BattleState rather than maintaining a fragile list.
 */
export function stateFingerprint(b: Battle): string {
  const { log: _log, statsEpoch: _statsEpoch, ...state } = b.st;
  const semanticState = {
    ...state,
    units: state.units.map(({ version: _version, cache: _cache, ...unit }) => unit),
  };
  return stableSerialize(semanticState);
}

function keepBestState(map: Map<string, Node>, node: Node): void {
  const key = stateFingerprint(node.battle);
  const old = map.get(key);
  if (!old || node.plan.length < old.plan.length || (node.plan.length === old.plan.length && node.score > old.score)) {
    map.set(key, node);
  }
}

type Decision =
  | { kind: 'ult'; cmd: UltCommand }
  | { kind: 'turn'; unit: number; ability: string; targets: number[] }
  | { kind: 'auto' };

interface Node {
  battle: Battle;
  plan: PlanStep[];
  score: number;
}

function driverFor(decision: Decision): Driver {
  if (decision.kind === 'ult') {
    const cmd = decision.cmd;
    return {
      ults: () => [cmd],
      action: () => {
        throw new Error('optimizer: unexpected turn after an ultimate decision');
      },
    };
  }
  if (decision.kind === 'turn') {
    const { ability, targets } = decision;
    return { ults: () => [], action: () => ({ ability, targets }) };
  }
  return autoDriver({ ults: 'never' });
}

function decisionsAt(b: Battle): Decision[] {
  const list: Decision[] = [];
  if (b.st.outcome) return list;
  const next = b.st.next;
  const def = b.defs[next];
  if (!def) return list;
  const playerTurn = def.side === 'ally' && !def.summon;
  if (playerTurn) {
    // Ultimates can be inserted before the turn starts.
    for (const cmd of legalUlts(b)) list.push({ kind: 'ult', cmd });
    // Turn actions of the unit about to act.
    for (const cmd of legalActions(b, next)) list.push({ kind: 'turn', unit: next, ability: cmd.ability, targets: cmd.targets });
  } else {
    // Summon or enemy: either cut in with an ultimate or let it act on its own.
    for (const cmd of legalUlts(b)) list.push({ kind: 'ult', cmd });
    list.push({ kind: 'auto' });
  }
  return list;
}

function stepOf(decision: Decision): PlanStep | null {
  if (decision.kind === 'ult') return { kind: 'ult', unit: decision.cmd.unit, ability: decision.cmd.ability, targets: decision.cmd.targets };
  if (decision.kind === 'turn') return { kind: 'turn', unit: decision.unit, ability: decision.ability, targets: decision.targets };
  return null;
}

function autoStep(b: Battle, unit: number): ActionCommand {
  const own = b.defs[unit].kit.decide?.(b.ctx, unit);
  if (own) return own;
  const options = legalActions(b, unit);
  if (!options.length) throw new Error(`no legal action for ${b.defs[unit].name}`);
  return options[options.length - 1];
}

function ultStillLegal(b: Battle, step: PlanStep): boolean {
  const def = b.defs[step.unit];
  if (!def || def.side !== 'ally') return false;
  const u = b.st.units[step.unit];
  if (!u || !u.alive) return false;
  const ability = def.kit.abilities[step.ability];
  if (!ability || ability.kind !== 'ult') return false;
  const cost = ability.energyCost ?? def.maxEnergy;
  return u.energy >= cost - 1e-9;
}

/** Replay a plan step by step: a driver that consumes `plan` in order (auto-playing other units). */
export function planDriver(plan: PlanStep[]): Driver {
  let cursor = 0;
  const fallback = autoDriver();
  return {
    ults: (b, next) => {
      // Drop steps whose decision index already passed (e.g. an ultimate that became illegal at replay).
      const cur = b.st.steps;
      while (cursor < plan.length) {
        const s = plan[cursor];
        if (s.atStep !== undefined && s.atStep < cur) cursor++;
        else break;
      }
      if (cursor >= plan.length) return fallback.ults?.(b, next) ?? [];
      const step = plan[cursor];
      if (step && step.kind === 'ult' && (step.atStep === undefined || b.st.steps === step.atStep) && ultStillLegal(b, step)) {
        cursor++;
        return [{ ability: step.ability, targets: step.targets, unit: step.unit }];
      }
      return [];
    },
    action: (b, unit) => {
      const cur = b.st.steps - 1;
      while (cursor < plan.length) {
        const s = plan[cursor];
        if (s.atStep === undefined) break;
        if (s.atStep < cur || (s.atStep === cur && s.kind === 'ult')) cursor++;
        else break;
      }
      const step = plan[cursor];
      if (step && step.kind === 'turn' && step.unit === unit && (step.atStep === undefined || b.st.steps - 1 === step.atStep)) {
        cursor++;
        return { ability: step.ability, targets: step.targets };
      }
      // Once the recorded plan ends (e.g. maxDepth reached before victory), hand the rest of the
      // battle back to the regular auto policy — including auto ultimate usage.
      if (cursor >= plan.length) return fallback.action?.(b, unit) ?? autoStep(b, unit);
      return autoStep(b, unit);
    },
  };
}

/**
 * A turn ability flagged `keepTurn` (Blade's 地獄變, Qingque's 海底撈月, DHIL's 龍力自在) leaves the
 * same unit's turn open. Scoring such an intermediate state by its damage would prune every
 * setup action before it pays off, so explore the rest of that turn locally and emit only the
 * states where the turn actually ends (or the local ply limit is reached).
 */
function turnContinuations(
  start: Node,
  depthLeft: number,
  out: Node[],
  counter: { expanded: number },
): void {
  const b = start.battle;
  if (b.st.outcome || b.st.current < 0 || depthLeft <= 0) {
    out.push({ ...start, score: evaluate(b) });
    return;
  }
  const decisions = decisionsAt(b).filter((d) => !(d.kind === 'turn' && d.ability === 'cancel'));
  if (decisions.length === 0) {
    out.push({ ...start, score: evaluate(b) });
    return;
  }
  const atStep = b.st.steps;
  for (const d of decisions) {
    const child = cloneBattle(b);
    counter.expanded++;
    advance(child, driverFor(d));
    const step = stepOf(d);
    if (step) step.atStep = atStep;
    const plan = step ? [...start.plan, step] : start.plan;
    turnContinuations({ battle: child, plan, score: 0 }, depthLeft - 1, out, counter);
  }
}

/** Record the regular auto policy's player decisions as a replayable plan. */
function recordAutoPlan(config: SimConfig, options: BattleOptions = {}): PlanStep[] {
  const battle = createSimulation(config, { ...options, log: false });
  const auto = autoDriver();
  const plan: PlanStep[] = [];
  const driver: Driver = {
    ults: (b, next) => {
      const commands = auto.ults?.(b, next) ?? [];
      if (!commands.length) return [];
      const cmd = commands[0];
      plan.push({ kind: 'ult', unit: cmd.unit, ability: cmd.ability, targets: cmd.targets, atStep: b.st.steps });
      return [cmd];
    },
    action: (b, unit) => {
      const cmd = auto.action!(b, unit);
      const def = b.defs[unit];
      if (def.side === 'ally' && !def.summon) {
        plan.push({ kind: 'turn', unit, ability: cmd.ability, targets: cmd.targets, atStep: b.st.steps - 1 });
      }
      return cmd;
    },
  };
  let guard = 0;
  while (!battle.st.outcome && guard++ < 10000) advance(battle, driver);
  return plan;
}

/**
 * Beam search for the action sequence with the highest evaluation.
 *
 * The battle model is deterministic (expected-value crits by default), so a sequence of choices
 * replays to the same result. Enemy turns, DoTs, hit energy regeneration and other variables
 * are part of every cloned state, which means the search accounts for their downstream effects
 * automatically: when a branch benefits from being hit (energy gain), the branch that leads into
 * that situation scores higher and survives the beam.
 */
export function optimizeActions(config: SimConfig, options: OptimizeOptions = {}): OptimizeResult {
  const beamWidth = options.beamWidth ?? 24;
  const maxDepth = options.maxDepth ?? 60;
  const maxAv = options.maxAv ?? 20000;
  const engineOptions: BattleOptions = { critMode: 'expectation', seed: 1, log: false, maxSteps: 4000, maxAv: Infinity, ...options.options };

  const start = createSimulation(config, { ...engineOptions, maxAv });
  const enemyStartHp = enemyRemainingHp(start);
  let beam: Node[] = [{ battle: start, plan: [], score: evaluate(start) }];
  let best: Node = beam[0];
  let expanded = 0;
  const finished: Node[] = [];

  interface ExpandContext {
    next: Node[];
    finished: Node[];
  }
  const expandState = (node: Node, ctx: ExpandContext, autoBudget: number): void => {
    if (node.battle.st.outcome) {
      ctx.finished.push(node);
      if (node.score > best.score) best = node;
      return;
    }
    const decisions = decisionsAt(node.battle);
    const atStep = node.battle.st.steps;
    for (const decision of decisions) {
      const child = cloneBattle(node.battle);
      expanded++;
      advance(child, driverFor(decision));
      if (decision.kind === 'auto') {
        // Enemy / summon turns do not consume a plan step. Follow the chain within the same
        // expansion round, still branching on any ultimate that could cut in before them.
        if (autoBudget <= 0) {
          const candidate: Node = { battle: child, plan: node.plan, score: evaluate(child) };
          ctx.next.push(candidate);
          continue;
        }
        const nextNode: Node = { battle: child, plan: node.plan, score: 0 };
        expandState(nextNode, ctx, autoBudget - 1);
        continue;
      }
      const step = stepOf(decision);
      if (step) step.atStep = atStep;
      const plan = step ? [...node.plan, step] : node.plan;
      if (decision.kind === 'ult') {
        // Ultimates cost no action value, so they are free interleavings within the same depth.
        if (autoBudget <= 0) {
          ctx.next.push({ battle: child, plan, score: evaluate(child) });
          continue;
        }
        expandState({ battle: child, plan, score: evaluate(child) }, ctx, autoBudget - 1);
        continue;
      }
      if (decision.kind === 'turn' && child.st.current >= 0 && !child.st.outcome) {
        // The ability kept the turn open: finish the whole turn locally so the state is scored
        // after the setup actions have had their payoff.
        const counter = { expanded: 0 };
        const ends: Node[] = [];
        turnContinuations({ battle: child, plan, score: 0 }, 8, ends, counter);
        expanded += counter.expanded;
        for (const end of ends) {
          ctx.next.push(end);
          if (end.battle.st.outcome === 'win' && end.score > best.score) best = end;
          if (end.battle.st.outcome) ctx.finished.push(end);
        }
        continue;
      }
      const score = evaluate(child);
      const candidate: Node = { battle: child, plan, score };
      ctx.next.push(candidate);
      if (child.st.outcome === 'win' && score > best.score) best = candidate;
      if (child.st.outcome) ctx.finished.push(candidate);
    }
  };

  for (let depth = 0; depth < maxDepth && beam.length > 0; depth++) {
    const ctx: ExpandContext = { next: [], finished: [] };
    for (const node of beam) expandState(node, ctx, 40);
    ctx.next.sort((a, b) => b.score - a.score || a.plan.length - b.plan.length);
    // De-duplicate identical states reached through different orderings of equal-value choices.
    const deduped = new Map<string, Node>();
    for (const candidate of ctx.next) keepBestState(deduped, candidate);
    const sorted = [...deduped.values()].sort((a, b) => b.score - a.score || a.plan.length - b.plan.length);
    beam = sorted.slice(0, beamWidth);
    finished.push(...ctx.finished);
    const top = beam[0];
    if (top && !top.battle.st.outcome && top.score > best.score) best = top;
    for (const f of finished) if (f.score > best.score) best = f;
    if (beam.length && beam.every((n) => n.score >= 1e15)) break; // every survivor already won
  }

  // At the search horizon, prefer candidates whose auto-tail actually finishes better
  // (win/AV/remaining HP) instead of relying only on the heuristic leaf score.
  let finalPlan = best.plan;
  let finalReplay = simulatePlan(config, finalPlan, options.options ?? {});
  let finalScore = evaluate(finalReplay.battle);
  for (const node of beam) {
    if (node.battle.st.outcome) continue;
    const rep = simulatePlan(config, node.plan, options.options ?? {});
    const score = evaluate(rep.battle);
    if (score > finalScore) {
      finalScore = score;
      finalPlan = node.plan;
      finalReplay = rep;
    }
  }
  // Beam search is bounded by maxDepth, so on long battles an early greedy horizon can be
  // slightly worse than simply auto-playing. Return the better of the two (recorded as an
  // explicit plan so the UI can still replay it step by step).
  const autoPlan = recordAutoPlan(config, options.options ?? {});
  const autoReplay = simulatePlan(config, autoPlan, options.options ?? {});
  const autoScore = evaluate(autoReplay.battle);
  if (autoScore > finalScore) {
    finalScore = autoScore;
    finalPlan = autoPlan;
    finalReplay = autoReplay;
  }
  const final = finalReplay.battle;
  return {
    plan: finalPlan,
    outcome: final.st.outcome ?? 'limit',
    score: finalScore,
    totalAv: final.st.totalAv,
    steps: final.st.steps,
    enemyRemainingHp: enemyRemainingHp(final),
    enemyStartHp,
    expanded,
    readable: finalReplay.perStep,
  };
}


/** Run a plan on a fresh, logged battle; returns the battle and a readable row per plan step. */
export function simulatePlan(config: SimConfig, plan: PlanStep[], options: BattleOptions = {}): { battle: Battle; perStep: OptimizeResult['readable'] } {
  const battle = createSimulation(config, { ...options, log: true });
  const perStep: OptimizeResult['readable'] = [];
  let cursor = 0;
  const driver: Driver = {
    ults: (b) => {
      const step = plan[cursor];
      if (step && step.kind === 'ult' && (step.atStep === undefined || b.st.steps === step.atStep) && ultStillLegal(b, step)) {
        return [{ ability: step.ability, targets: step.targets, unit: step.unit }];
      }
      return [];
    },
    action: (b, unit) => {
      const step = plan[cursor];
      if (step && step.kind === 'turn' && step.unit === unit && (step.atStep === undefined || b.st.steps - 1 === step.atStep)) {
        return { ability: step.ability, targets: step.targets };
      }
      return autoStep(b, unit);
    },
  };
  while (cursor < plan.length && !battle.st.outcome) {
    const step = plan[cursor];
    const beforeLog = battle.st.log.length;
    const r = advance(battle, driver);
    if (r.kind === 'done') break;
    let matched = false;
    if (r.kind === 'ult') matched = step.kind === 'ult' && step.unit === r.unit && step.ability === r.ability;
    else if (r.kind === 'action') matched = step.kind === 'turn' && step.unit === r.unit && step.ability === r.ability;
    if (!matched) continue; // an automatic turn (enemy or summon) played outside the plan
    cursor++;
    const added = battle.st.log.slice(beforeLog);
    const cast = added.find((entry) => entry.text.includes('施放【'));
    // The step timestamp is the cumulative action value once the step has resolved: an ultimate
    // used in the window keeps the current value (it costs no time); a turn action carries the
    // actor's waiting distance up to the end of that turn. A 100% action advance therefore makes
    // the freed ally act at the same cumulative value as the turn that advanced it.
    const avAfter = battle.st.totalAv;
    perStep.push({
      cycle: battle.st.cyclesUsed + 1,
      av: avAfter,
      unit: battle.defs[step.unit].name,
      ability: cast ? cast.text.slice(cast.text.indexOf('【') + 1, cast.text.indexOf('】')) : step.ability,
      targets: step.targets.map((t) => battle.defs[t]?.name ?? String(t)),
    });
  }
  // Whatever the plan did not cover, the auto policy finishes.
  for (;;) {
    const r = advance(battle, autoDriver());
    if (r.kind === 'done') break;
  }
  return { battle, perStep };
}
