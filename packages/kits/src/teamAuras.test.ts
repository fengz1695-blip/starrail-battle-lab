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

describe('team auras and scenario buffs on allied memosprites', () => {
  it('衣匠 (Aglaea) receives 停雲 軍勢 +10% DMG and the scenario ally buff like the characters do', () => {
    const withAura = createSimulation({
      team: [{ characterId: '1402', technique: false }, { characterId: '1101', technique: false }],
      enemies: [enemy],
      scenario: { mode: 'peak', allyDmgBoost: 0.25 },
    }, { log: false, startSp: 3, startEnergyRatio: 0 });
    const alone = sim([{ characterId: '1402', technique: false }]);
    const memo = withAura.defs.findIndex((d) => d.memosprite);
    const memoSolo = alone.defs.findIndex((d) => d.memosprite);
    expect(memo).toBeGreaterThanOrEqual(0);
    expect(memoSolo).toBeGreaterThanOrEqual(0);
    expect(withAura.defs[memo].modules?.some((m) => m.id === 'aura:1101')).toBe(true);
    expect(withAura.defs[memo].modules?.some((m) => m.id === 'scenario:ally')).toBe(true);
    expect(alone.defs[memoSolo].modules?.some((m) => m.id === 'aura:1101')).toBe(false);
    expect(alone.defs[memoSolo].modules?.some((m) => m.id === 'scenario:ally')).toBe(false);
    expect((withAura.ctx.stats(memo).DMG_P ?? 0) - (alone.ctx.stats(memoSolo).DMG_P ?? 0)).toBeCloseTo(0.1 + 0.25, 9);
    // The aura is not attached twice to a memosprite that an E6 / 長夜月 special case also targets.
    const withSunday = createSimulation({
      team: [{ characterId: '1402', technique: false }, { characterId: '1313', technique: false, eidolon: 6 }],
      enemies: [enemy],
    }, { log: false, startSp: 3, startEnergyRatio: 0 });
    const sundayMemo = withSunday.defs.findIndex((d) => d.memosprite);
    expect(withSunday.defs[sundayMemo].modules?.filter((m) => m.id === 'aura:1313e6')).toHaveLength(1);
  });
});
