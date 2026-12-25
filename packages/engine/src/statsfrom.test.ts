import { describe, expect, it } from 'vitest';
import { createBattle, getStats, type Module, type UnitDef } from '../src/index.ts';

const ally: UnitDef = {
  key: 'a',
  name: 'a',
  side: 'ally',
  order: 0,
  element: 'Fire',
  level: 80,
  base: { HP: 8000, ATK: 1000, DEF: 800, SPD: 100 },
  trace: { CR: 0.05, CD: 0.5, BE: 0.373 },
  equipment: {},
  maxEnergy: 0,
  kit: { id: 'k', abilities: {} },
};

describe('Module.statsFrom', () => {
  it('converts from the finished additive pool, seeing other modules and statuses', () => {
    const lc: Module = { id: 'lc', stats: () => ({ BE: 0.4 }) };
    const conv: Module = { id: 'conv', statsFrom: (_ctx, _self, pool) => ({ CR: Math.min(0.3, (pool.BE ?? 0) * 0.1), CD: Math.min(1.5, (pool.BE ?? 0) * 0.5) }) };
    const b = createBattle([{ ...ally, modules: [lc, conv] }], { log: false, battleStart: false, techniques: false });
    // Traces 37.3% + light cone 40% = 77.3% Break Effect → +7.73% CRIT Rate, +38.65% CRIT DMG.
    expect(getStats(b, 0).CR).toBeCloseTo(0.05 + 0.0773, 9);
    expect(getStats(b, 0).CD).toBeCloseTo(0.5 + 0.3865, 9);
    b.ctx.apply(0, { id: 'be', name: 'BE', kind: 'buff', stats: { BE: 3 } }, 0);
    // 377.3% Break Effect would give +37.73% / +188.65%: both capped at +30% / +150%.
    expect(getStats(b, 0).CR).toBeCloseTo(0.35, 9);
    expect(getStats(b, 0).CD).toBeCloseTo(2.0, 9);
  });
});
