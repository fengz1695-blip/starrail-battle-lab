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


describe('cross-unit stat cache invalidation', () => {
  it('invalidates cached stats of other units when a dependency unit is touched', () => {
    const aura: Module = {
      id: 'cross-unit-aura',
      stats: (ctx, self) => (self === 0 && ctx.unit(1).hp < 4000 ? { ATK_P: 0.5 } : undefined),
    };
    const other: UnitDef = { ...ally, key: 'b', name: 'b', order: 1, modules: [] };
    const b = createBattle([{ ...ally, modules: [aura] }, other], { log: false, techniques: false });

    // Prime the second unit's panel so its HP cache/state is initialized before another unit reads it.
    getStats(b, 1);
    expect(getStats(b, 0).ATK_P ?? 0).toBe(0);
    // Simulate a state change on the other unit that affects the first unit's conditional aura.
    b.ctx.unit(1).hp = 3000;
    b.ctx.touch(1);
    expect(getStats(b, 0).ATK_P).toBeCloseTo(0.5, 9);
  });
});


describe('cross-unit stat cache invalidation during max-HP reconciliation', () => {
  it('recomputes opening action speed after a peer gains max HP', () => {
    const hpAura: Module = {
      id: 'conditional-hp-aura',
      stats: (ctx, self) => self === 0 && ctx.unit(1).hp > 8000 ? { SPD_P: 0.25 } : undefined,
    };
    const hpBonus: Module = { id: 'hp-bonus', stats: (_ctx, self) => self === 1 ? { HP_P: 0.5 } : undefined };
    const other: UnitDef = { ...ally, key: 'b-hp', name: 'b-hp', order: 1, modules: [hpBonus] };
    const b = createBattle([{ ...ally, modules: [hpAura] }, other], { log: false, techniques: false });

    // Unit 0 is evaluated before unit 1 gains its HP bonus. The startup stabilization pass must
    // invalidate unit 0's stale panel and use its final speed when initializing its action bar.
    expect(b.st.units[1].hp).toBeGreaterThan(8000);
    expect(getStats(b, 0).SPD).toBeCloseTo(b.st.units[0].spd, 9);
    expect(b.st.units[0].spd).toBeGreaterThan(100);
  });
});
