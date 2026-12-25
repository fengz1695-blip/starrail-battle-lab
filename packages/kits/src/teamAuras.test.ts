import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team']) => createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');

describe('team auras (Busitu A6)', () => {
  it('頭狼 grants OTHER allies +40% CRIT DMG and +80% more CRIT DMG on their follow-up attacks', () => {
    const withBusitu = sim([
      { characterId: '1504', technique: false },
      { characterId: '1102', technique: false },
    ]);
    const alone = sim([{ characterId: '1102', technique: false }]);
    // Seele: +40% CRIT DMG from the aura.
    expect((withBusitu.ctx.stats(1).CD ?? 0) - (alone.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.4, 9);
    const eA = foe(withBusitu);
    const eB = foe(alone);
    const fuaA = withBusitu.ctx.hit(1, eA, { element: 'Quantum', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    const fuaB = alone.ctx.hit(0, eB, { element: 'Quantum', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(fuaA - fuaB).toBeCloseTo(0.4 + 0.8, 9);
    // Busitu's own CD stays at the single +40% self share (no double counting).
    const soloBusitu = sim([{ characterId: '1504', technique: false }]);
    expect((withBusitu.ctx.stats(0).CD ?? 0) - (soloBusitu.ctx.stats(0).CD ?? 0)).toBeCloseTo(0, 9);
  });
});
