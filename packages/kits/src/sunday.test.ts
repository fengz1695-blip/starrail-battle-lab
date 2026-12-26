import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

describe('Sunday (1313)', () => {
  it('Skill advances a non-Harmony ally, grants DMG and CR buffs, and E1 DEF PEN', () => {
    const b = make([{ characterId: '1313', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }]);
    b.st.units[0].av = 0;
    b.st.units[1].av = 50;
    b.st.units[2].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(b.st.units[1].av).toBeCloseTo(0, 6);
    expect(b.ctx.status(1, 'sunday:skill')?.stats?.DMG_P).toBeCloseTo(0.3, 6);
    expect(b.ctx.status(1, 'sunday:talent')?.stats?.CR).toBeCloseTo(0.2, 6);
    expect(b.ctx.status(1, 'sunday:e1')?.stats?.DEF_PEN).toBeCloseTo(0.16, 6);
  });

  it('does not advance a Harmony target', () => {
    const b = make([{ characterId: '1313', technique: false }, { characterId: '1202', technique: false }]);
    b.st.units[0].av = 0;
    b.st.units[1].av = 50;
    b.st.units[2].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(b.st.units[1].av).toBeGreaterThan(0);
    expect(b.ctx.status(1, 'sunday:skill')).toBeTruthy();
  });

  it('Ultimate restores at least 40 Energy (A2), applies 蒙福者, and E2 first Ult restores 2 SP', () => {
    const b = make([{ characterId: '1313', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], { startSp: 3 });
    b.st.units[0].energy = 130;
    b.st.units[1].energy = 0;
    const spBefore = b.st.sp;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => { throw new Error('x'); } });
    expect(b.st.units[1].energy).toBeCloseTo(40, 6);
    expect(b.ctx.status(1, 'sunday:blessed')?.stats?.CD).toBeGreaterThan(0.3);
    expect(b.st.sp).toBe(spBefore + 2);
  });

  it('A4 restores 25 Energy at battle start and A6 cleanses the Skill target', () => {
    const a4 = make([{ characterId: '1313', technique: false, eidolon: 4 }]);
    expect(a4.st.units[0].energy).toBeCloseTo(25, 6);
    const a6 = make([{ characterId: '1313', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]);
    a6.ctx.apply(1, { id: 'test:debuff', name: '測試減益', kind: 'debuff' }, 2);
    a6.st.units[0].av = 0;
    a6.st.units[1].av = 999;
    a6.st.units[2].av = 999;
    advance(a6, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(a6.ctx.status(1, 'test:debuff')).toBeUndefined();
  });

  it('advances the target summon as well', () => {
    const b = make([{ characterId: '1313', technique: false }, { characterId: '1204', technique: false }]);
    const ll = b.defs.findIndex((d) => d.summon && d.master === 1);
    expect(ll).toBeGreaterThan(0);
    b.st.units[0].av = 0;
    b.st.units[1].av = 50;
    b.st.units[ll].av = 50;
    b.st.units[b.defs.findIndex((d) => d.side === 'enemy')].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(b.st.units[1].av).toBeCloseTo(0, 6);
    expect(b.st.units[ll].av).toBeCloseTo(0, 6);
  });

  it('auto decide targets the main carry instead of self, E6 converts CR above 100% into 2x CD, and late memosprite receives 蒙福者', () => {
    const b = make([{ characterId: '1313', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]);
    expect(b.defs[0].kit.decide!(b.ctx, 0)).toEqual({ ability: 'skill', targets: [1] });
    // Give Seele 90% extra CR so base 5% + Sunday E6 Lv12 Talent (+22% per stack) exceeds 100%.
    b.ctx.apply(1, { id: 'test:cr', name: 'CR', kind: 'buff', stats: { CR: 0.9 } }, 1);
    const cdBefore = b.ctx.stats(1).CD!;
    b.st.units[0].av = 0;
    b.st.units[1].av = 999;
    b.st.units[2].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    const crAfter = b.ctx.stats(1).CR!;
    expect(crAfter).toBeGreaterThan(1);
    expect(b.ctx.stats(1).CD! - cdBefore).toBeCloseTo(2 * (crAfter - 1), 6);

    // Sunday Ult on Remembrance TB before 迷迷 is summoned: when 迷迷 is summoned later, it gets 蒙福者.
    const m = make([{ characterId: '1313', technique: false }, { characterId: '8007', technique: false }]);
    const mimi = m.defs.findIndex((d) => d.memosprite);
    m.st.units[0].energy = 130;
    advance(m, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => { throw new Error('x'); } });
    expect(m.ctx.alive(mimi)).toBe(false);
    m.st.units[1].av = 0;
    for (let i = 0; i < m.defs.length; i++) if (i !== 1) m.st.units[i].av = 999;
    advance(m, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    expect(m.ctx.alive(mimi)).toBe(true);
    expect(m.ctx.status(mimi, 'sunday:blessed')?.stats?.CD).toBeGreaterThan(0.3);
  });
});
