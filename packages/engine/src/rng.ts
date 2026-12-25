/**
 * Seeded PRNG (mulberry32). The whole generator is one 32-bit integer kept in battle state, so a
 * battle can be cloned cheaply and two runs with the same seed and decisions are bit-identical.
 */
export interface Rng {
  s: number;
}

export function makeRng(seed: number): Rng {
  return { s: seed >>> 0 };
}

/** Uniform float in [0, 1). */
export function nextRandom(rng: Rng): number {
  rng.s = (rng.s + 0x6d2b79f5) | 0;
  let t = Math.imul(rng.s ^ (rng.s >>> 15), 1 | rng.s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
