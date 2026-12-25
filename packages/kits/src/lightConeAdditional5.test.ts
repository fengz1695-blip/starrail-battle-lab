import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team']) => createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');

describe('additional light cone passives (batch 5)', () => {
  it('23006 只需等待: +24% DMG static; attacks stack SPD +4.8% (max 3) and mark enemies with 遊絲 (Lightning DoT)', () => {
    const withCone = sim([{ characterId: '1225', technique: false, lightConeId: '23006' }]);
    const base = sim([{ characterId: '1225', technique: false }]);
    const e = foe(withCone);
    const eb = foe(base);
    const dA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dA - dB).toBeCloseTo(0.24, 9);
    for (let i = 0; i < 4; i++) withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(withCone.ctx.status(0, 'lc:23006:wind')?.stacks).toBe(3);
    expect(withCone.ctx.status(0, 'lc:23006:wind')?.stats?.SPD_P).toBeCloseTo(0.048, 9);
    expect(withCone.ctx.status(e, 'lc:23006:thread')?.kind).toBe('dot');
    expect(withCone.ctx.status(e, 'lc:23006:thread')?.dot?.element).toBe('Lightning');
  });

  it('23034 回到大地的飛行: Skill/Ult on an ally restores 6 Energy, grants 聖詠 (DMG +15% per stack, max 3), and every 2 casts restores 1 SP', () => {
    const b = sim([
      { characterId: '1313', technique: false, lightConeId: '23034' },
      { characterId: '1102', technique: false },
    ]);
    const e = foe(b);
    const energy0 = b.st.units[0].energy;
    const sp0 = b.st.sp;
    b.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    expect(b.st.units[0].energy - energy0).toBeCloseTo(6, 6);
    expect(b.ctx.status(1, 'lc:23034:chant')?.stats?.DMG_P).toBeCloseTo(0.15, 9);
    expect(b.st.sp).toBe(sp0);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [1] });
    expect(b.ctx.status(1, 'lc:23034:chant')?.stacks).toBe(2);
    expect(b.st.sp).toBe(sp0 + 1);
    void e;
  });

  it('23038 如果時間是一朵花: CD +36% static; battle start restores 21 Energy and grants 諭示 (all allies CD +48%); follow-ups restore 12 Energy and refresh it', () => {
    const withCone = sim([{ characterId: '1313', technique: false, lightConeId: '23038' }, { characterId: '1102', technique: false }]);
    const base = sim([{ characterId: '1313', technique: false }, { characterId: '1102', technique: false }]);
    // Static +36% plus the battle-start 諭示 buff (+48%) = +84%.
    expect((withCone.ctx.stats(0).CD ?? 0) - (base.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.36 + 0.48, 6);
    // Battle start energy: A4 (25) + cone (21).
    expect((withCone.st.units[0].energy - base.st.units[0].energy)).toBeCloseTo(21, 6);
    expect(withCone.ctx.status(1, 'lc:23038:cd')?.stats?.CD).toBeCloseTo(0.48, 9);
    const e = foe(withCone);
    const en0 = withCone.st.units[0].energy;
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [e] });
    expect(withCone.st.units[0].energy - en0).toBeCloseTo(12, 6);
    expect(withCone.ctx.status(0, 'lc:23038:oracle')).toBeDefined();
  });
});
