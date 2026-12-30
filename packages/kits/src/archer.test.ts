import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

describe('Archer (1015)', () => {
  it('has +2 SP cap (A2) and starts with 1 charge (A4)', () => {
    const b = make([{ characterId: '1015', technique: false }]);
    expect(b.defs[0].kit.maxSp!(b.ctx, 0)).toBe(2);
    expect((b.st.units[0].mods[0] as { charge: number }).charge).toBe(1);
  });

  it('Skill enters 回路连接, keeps the turn open, stacks damage, and exits after 5 casts', () => {
    const b = make([{ characterId: '1015', technique: false }], { startSp: 5 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    const st = b.st.units[0].mods[0] as { active: boolean; stacks: number; count: number; justExited: boolean };
    for (let n = 0; n < 5; n++) {
      // 偽•螺旋劍 costs 2 SP per cast; keep enough SP available for the 5-cast cap check.
      b.st.sp = 6;
      advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    }
    expect(st.count).toBe(0);
    expect(st.justExited).toBe(true);
    expect(b.defs[0].kit.options!(b.ctx, 0).every((x) => x.ability === 'basic')).toBe(true);
  });

  it('Ultimate gains 2 charge and E2 implants Quantum weakness / RES PEN', () => {
    const b = make([{ characterId: '1015', technique: false, eidolon: 2 }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[e].enemy!.weaknesses = b.defs[e].enemy!.weaknesses.filter((w) => w !== 'Quantum');
    b.st.units[0].energy = 220;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect((b.st.units[0].mods[0] as { charge: number }).charge).toBe(3); // A4 start 1 + ult 2
    expect(b.ctx.status(e, 'archer:e2')?.stats?.Quantum_RES_PEN).toBeCloseTo(0.2, 6);
    expect(b.ctx.unit(e).extraWeaknesses).toContain('Quantum');
  });

  it('Talent consumes charge for a follow-up attack and restores 1 SP when an ally attacks', () => {
    const b = make([{ characterId: '1015', technique: false }, { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = b.st.units[0].mods[0] as { charge: number };
    st.charge = 1;
    b.st.sp = 0;
    b.st.units[1].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(st.charge).toBe(0);
    expect(b.st.sp).toBe(2);
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('心眼（真）'))).toBe(true);
    // FUA 心眼（真） deals 10 toughness and restores 5 Energy.
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);
  });

  it('A6 守護者 granted on Archer’s own turn survives turn end and covers the next turn', () => {
    const b = make([{ characterId: '1015', technique: false }], { startSp: 3 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.st.sp).toBe(4);
    expect(b.ctx.status(0, 'archer:a6')?.remaining).toBe(1);
    expect(b.ctx.stats(0).CD).toBeGreaterThanOrEqual(0.5 + 1.2 - 1e-9);
    // Next turn with SP < 4: Basic does not refresh A6, so it expires at the end of that turn.
    b.st.sp = 2;
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.ctx.status(0, 'archer:a6')).toBeUndefined();
  });

  it('technique 千里眼: 200% ATK Quantum to all enemies and +1 charge (A4 adds the second)', () => {
    const b = make([{ characterId: '1015', technique: true }], { techniques: true });
    expect((b.st.units[0].mods[0] as { charge: number }).charge).toBe(2);
    const hit = b.st.log.find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '千里眼');
    expect(hit).toBeDefined();
    expect((hit!.data as { base: number }).base).toBeCloseTo((b.ctx.stats(0).ATK ?? 0) * 2, 6);
  });
});
