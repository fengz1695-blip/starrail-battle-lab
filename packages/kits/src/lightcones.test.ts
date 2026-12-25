import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, previewAllyStats, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.05 };
const sim = (team: SimConfig['team'], enemies: SimConfig['enemies'] = [enemy]) => createSimulation({ team, enemies }, { log: false });

describe('light cone superimposition (S1–S5 parameter tables)', () => {
  it('stat passives scale with superimposition: 23001 CR, 23003 ERR, 22000 EHR, 21009 DMG reduction', () => {
    // In the Night (23001): CR +18% (S1) → +30% (S5)
    expect(previewAllyStats({ characterId: '1102', lightConeId: '23001', superimposition: 1 })!.CR!).toBeCloseTo(0.05 + 0.18, 9);
    expect(previewAllyStats({ characterId: '1102', lightConeId: '23001', superimposition: 5 })!.CR!).toBeCloseTo(0.05 + 0.30, 9);
    // But the Battle Isn't Over (23003, Harmony): ERR +10% → +18%
    expect(previewAllyStats({ characterId: '1101', lightConeId: '23003', superimposition: 1 })!.ERR!).toBeCloseTo(0.1, 9);
    expect(previewAllyStats({ characterId: '1101', lightConeId: '23003', superimposition: 5 })!.ERR!).toBeCloseTo(0.18, 9);
    // Before the Tutorial Mission Starts (22000, Nihility): EHR +20% → +40% (Pela has +10% trace EHR)
    expect(previewAllyStats({ characterId: '1106', lightConeId: '22000', superimposition: 1 })!.EHR!).toBeCloseTo(0.1 + 0.2, 9);
    expect(previewAllyStats({ characterId: '1106', lightConeId: '22000', superimposition: 5 })!.EHR!).toBeCloseTo(0.1 + 0.4, 9);
    // Landau's Choice (21009, Preservation): DMG taken −16% → −24%
    expect(previewAllyStats({ characterId: '1001', lightConeId: '21009', superimposition: 1 })!.DMG_REDUCTION!).toBeCloseTo(0.16, 9);
    expect(previewAllyStats({ characterId: '1001', lightConeId: '21009', superimposition: 5 })!.DMG_REDUCTION!).toBeCloseTo(0.24, 9);
    // Off-path light cone: base stats still apply, passive does not activate.
    expect(previewAllyStats({ characterId: '1102', lightConeId: '23003', superimposition: 5 })!.ERR ?? 0).toBeCloseTo(0, 9);
    const onPath = previewAllyStats({ characterId: '1101', lightConeId: '23003', superimposition: 5 })!;
    const offPath = previewAllyStats({ characterId: '1102', lightConeId: '23003', superimposition: 5 })!;
    expect(onPath.ERR!).toBeGreaterThan(0.17);
    expect(offPath.ERR ?? 0).toBeLessThan(0.01);
  });

  it('In the Night (23001): SPD above 100 grants 1 stack per 10 SPD; Basic/Skill DMG and Ultimate CRIT DMG scale with S', () => {
    const make = (superimposition: number) => sim([{ characterId: '1102', technique: false, lightConeId: '23001', superimposition }]);
    const s1 = make(1);
    const s5 = make(5);
    const idx = s1.defs.findIndex((d) => d.side === 'enemy');
    // Seele has 115 SPD → 1 stack.
    const b1 = s1.ctx.hit(0, idx, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    const b5 = s5.ctx.hit(0, idx, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(b5.dmgBoost - b1.dmgBoost).toBeCloseTo(0.10 - 0.06, 9);
    const u1 = s1.ctx.hit(0, idx, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown;
    const u5 = s5.ctx.hit(0, idx, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown;
    expect(u5.critDmg - u1.critDmg).toBeCloseTo(0.20 - 0.12, 9);
  });

  it('Dance! Dance! Dance! (21018): after the wearer ultimates, all allies are advanced 16% (S1) vs 24% (S5)', () => {
    const delta = (superimposition: number): number => {
      const b = sim([
        { characterId: '1101', technique: false, lightConeId: '21018', superimposition },
        { characterId: '1102', technique: false },
      ]);
      const spd = b.ctx.stats(1).SPD!;
      const before = b.st.units[1].av;
      b.st.units[0].energy = 120;
      advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
      return (before - b.st.units[1].av) / (10000 / spd);
    };
    expect(delta(1)).toBeCloseTo(0.16, 6);
    expect(delta(5)).toBeCloseTo(0.24, 6);
  });

  it('Good Night and Sleep Well (21001): DMG per debuff is 12% (S1) vs 24% (S5), max 3 stacks', () => {
    const make = (superimposition: number) => sim([{ characterId: '1108', technique: false, lightConeId: '21001', superimposition }]);
    const s1 = make(1);
    const s5 = make(5);
    const idx = s1.defs.findIndex((d) => d.side === 'enemy');
    const base1 = s1.ctx.hit(0, idx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const base5 = s5.ctx.hit(0, idx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(base5).toBeCloseTo(base1, 9); // no debuffs yet: no bonus
    for (const b of [s1, s5]) {
      b.ctx.apply(idx, { id: 'test:debuff', name: '測試減益', kind: 'debuff' }, 0);
    }
    const d1 = s1.ctx.hit(0, idx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const d5 = s5.ctx.hit(0, idx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(d1 - base1).toBeCloseTo(0.12, 9);
    expect(d5 - base5).toBeCloseTo(0.24, 9);
  });
});
