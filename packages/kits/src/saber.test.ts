import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

describe('Saber (1014)', () => {
  it('starts with 1 炉心共鳴 and at least 60% Energy; Skill gains 3 stacks when it cannot refill Energy', () => {
    const b = make([{ characterId: '1014', technique: false }]);
    expect(b.ctx.status(0, 'saber:a6')?.stats?.CD).toBeCloseTo(0.04, 6);
    expect(b.st.units[0].energy).toBeCloseTo(216, 6);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(b.ctx.status(0, 'saber:a6')?.stats?.CD).toBeCloseTo(0.16, 6);
    expect(b.ctx.status(0, 'saber:skill')?.stats?.CD).toBeCloseTo(0.5, 6);
  });

  it('Skill consumes 炉心共鳴 to refill Energy when possible', () => {
    const b = make([{ characterId: '1014', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = b.st.units[0].mods[0] as { stacks: number; totalGained: number };
    st.stacks = 5;
    st.totalGained = 5;
    b.st.units[0].energy = 330;
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(st.stacks).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(360, 6);
  });

  it('Ultimate replaces the next Basic with 解放的金色王權; E1 boosts Ultimate DMG', () => {
    const b = make([{ characterId: '1014', technique: false, eidolon: 1 }]);
    b.st.units[0].energy = 360;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    const kit = b.defs[0].kit;
    expect(kit.options!(b.ctx, 0).some((x) => x.ability === 'enhanced')).toBe(true);
    expect(kit.options!(b.ctx, 0).some((x) => x.ability === 'basic')).toBe(false);
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'enhanced', targets: [1] }) });
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('解放的金色王權'))).toBe(true);
    expect((b.st.units[0].mods[0] as { enhanced: boolean }).enhanced).toBe(false);
  });

  it('Talent triggers on any ally Ultimate and grants stacks', () => {
    const b = make([{ characterId: '1014', technique: false }, { characterId: '1102', technique: false }]);
    b.st.units[1].energy = 120;
    advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [2] }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(0, 'saber:talent')?.stats?.DMG_P).toBeCloseTo(0.6, 6);
    expect((b.st.units[0].mods[0] as { stacks: number }).stacks).toBeGreaterThanOrEqual(4);
  });

  it('A2 魔力放出 advances 100% + 1 SP when Skill can fill Energy; A4 banks overflow Energy; E4 stacks +12% Wind RES PEN (not 36%); Enhanced Basic skips extra AoE vs 3+ enemies', () => {
    // A2 + A4: start at 216 energy, give 15 stacks (15×8 + 30 = 150 → 216 + 150 = 366 ≥ 360) via energy trigger.
    const b = make([{ characterId: '1014', technique: false, eidolon: 4 }], { startSp: 2 });
    const st = b.st.units[0].mods[0] as { stacks: number; overflowEnergy: number };
    st.stacks = 14;
    b.st.units[0].av = 80;
    // Restore 40 energy → 256; 256 + 30 + 14×8 = 398 ≥ 360 → consumes 魔力放出 (+1 SP, AV → 0).
    b.ctx.restoreEnergy(0, 40, 'test');
    expect(b.st.sp).toBe(3);
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    // Cast Skill → 38 excess energy banked into A4 overflowEnergy; then Ult refunds it + stacks E4.
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(st.overflowEnergy).toBeCloseTo(38, 6);
    for (let k = 0; k < 3; k++) {
      b.st.units[0].energy = 360;
      advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    }
    // E4 passive +8% + 3 stacks × 4% = +20% total Wind RES PEN (not 8% + 36% = 44%).
    expect(b.ctx.stats(0).Wind_RES_PEN).toBeCloseTo(0.2, 6);

    // Against 3 enemies, Enhanced Basic deals 1 AoE wave (3 hits), NOT the 1/2-target extra AoE wave.
    const b3 = createSimulation(
      { team: [{ characterId: '1014', technique: false }], enemies: [enemy({ count: 3 })] },
      { log: true, startSp: 3, startEnergyRatio: 1 },
    );
    advance(b3, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    const mark = b3.st.log.length;
    b3.st.units[0].av = 0;
    for (let i = 1; i < b3.defs.length; i++) b3.st.units[i].av = 999;
    advance(b3, { ults: () => [], action: () => ({ ability: 'enhanced', targets: [1] }) });
    const extraHits = b3.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '解放的金色王權·額外');
    expect(extraHits).toHaveLength(0);
  });
});
