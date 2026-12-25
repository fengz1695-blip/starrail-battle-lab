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
});
