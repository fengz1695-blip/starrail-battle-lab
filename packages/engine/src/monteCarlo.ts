import { run, type BattleOptions, type Driver, type Outcome } from './battle.ts';
import type { Battle } from './internal.ts';

export interface MonteCarloRunSummary {
  seed: number;
  outcome: Outcome;
  totalAv: number;
  cyclesUsed: number;
  totalAllyDamage: number;
  remainingEnemyHp: number;
}

export interface MonteCarloResult {
  runs: number;
  seeds: number[];
  winCount: number;
  winRate: number;
  avMean: number;
  avStd: number;
  avMin: number;
  avP10: number;
  avP50: number;
  avP90: number;
  avMax: number;
  damageMean: number;
  damageStd: number;
  samples: MonteCarloRunSummary[];
}

export interface MonteCarloConfig {
  /** Factory creating a fresh Battle for a given deterministic seed. */
  create: (seed: number, options?: Pick<BattleOptions, 'seed' | 'log'>) => Battle;
  /** Driver executing decisions during each run. */
  driver: Driver | ((seed: number) => Driver);
  /** Explicit seed list, or number of deterministic seeds to generate (default 32). */
  seeds?: readonly number[] | number;
}

/** Generate `count` well-dispersed positive 31-bit deterministic seeds via SplitMix32 mixing. */
export function generateDeterministicSeeds(count: number, baseSeed = 1): number[] {
  const n = Math.max(1, Math.floor(count));
  const out: number[] = [];
  let state = (baseSeed >>> 0) || 1;
  for (let i = 0; i < n; i++) {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    z = (z ^ (z >>> 16)) >>> 0;
    out.push((z & 0x7fffffff) || (i + 1));
  }
  return out;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo] * (1 - frac) + sorted[hi] * frac;
}

/**
 * Evaluate non-crit combat randomness (effect hit rolls, bounce landing, blind-box draws, enemy aggro)
 * across multiple deterministic seeds without sacrificing per-battle bit-exact reproducibility.
 */
export function runMonteCarlo(config: MonteCarloConfig): MonteCarloResult {
  const seedList =
    typeof config.seeds === 'number'
      ? generateDeterministicSeeds(config.seeds)
      : config.seeds && config.seeds.length > 0
        ? [...config.seeds]
        : generateDeterministicSeeds(32);

  const samples: MonteCarloRunSummary[] = [];
  for (const seed of seedList) {
    const battle = config.create(seed, { seed, log: false });
    const drv = typeof config.driver === 'function' ? config.driver(seed) : config.driver;
    const st = run(battle, drv);
    let totalAllyDamage = 0;
    let remainingEnemyHp = 0;
    for (let i = 0; i < battle.defs.length; i++) {
      const def = battle.defs[i];
      const u = st.units[i];
      if (def.side === 'ally') totalAllyDamage += u.damageDealt;
      else if (def.side === 'enemy' && !def.countdown && u.alive) {
        let rem = u.hp;
        const phases = def.enemy?.phases;
        if (phases && phases.length > 1) {
          for (let p = u.phase + 1; p < phases.length; p++) rem += phases[p];
        }
        remainingEnemyHp += rem;
      }
    }
    samples.push({
      seed,
      outcome: st.outcome ?? 'limit',
      totalAv: st.totalAv,
      cyclesUsed: st.cyclesUsed,
      totalAllyDamage,
      remainingEnemyHp,
    });
  }

  const n = samples.length;
  const winCount = samples.filter((s) => s.outcome === 'win').length;
  const avs = samples.map((s) => s.totalAv).sort((a, b) => a - b);
  const dmgs = samples.map((s) => s.totalAllyDamage);
  const avMean = avs.reduce((acc, v) => acc + v, 0) / n;
  const avVariance = avs.reduce((acc, v) => acc + (v - avMean) * (v - avMean), 0) / n;
  const damageMean = dmgs.reduce((acc, v) => acc + v, 0) / n;
  const damageVariance = dmgs.reduce((acc, v) => acc + (v - damageMean) * (v - damageMean), 0) / n;

  return {
    runs: n,
    seeds: seedList,
    winCount,
    winRate: winCount / n,
    avMean,
    avStd: Math.sqrt(avVariance),
    avMin: avs[0] ?? 0,
    avP10: quantile(avs, 0.1),
    avP50: quantile(avs, 0.5),
    avP90: quantile(avs, 0.9),
    avMax: avs[avs.length - 1] ?? 0,
    damageMean,
    damageStd: Math.sqrt(damageVariance),
    samples,
  };
}
