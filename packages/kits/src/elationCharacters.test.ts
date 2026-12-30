import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, SUPPORTED_CHARACTER_IDS, triggerAhaInstant, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

describe('Trailblazer • Elation (8009/8010)', () => {
  it('is registered and adds the Aha Instant countdown to the action order', () => {
    expect(SUPPORTED_CHARACTER_IDS).toContain('8009');
    expect(SUPPORTED_CHARACTER_IDS).toContain('8010');
    const b = make([{ characterId: '8009', technique: false }]);
    const aha = b.defs.findIndex((d) => d.kit.id === 'aha-instant');
    expect(aha).toBeGreaterThan(0);
    expect(b.defs[aha].summon).toBe(true);
    expect(b.defs[aha].countdown).toBe(true);
    expect(b.ctx.stats(aha).SPD).toBeCloseTo(80, 6);
    expect(b.st.units[aha].av).toBeCloseTo(10000 / 80, 6);
  });

  it('Skill grants Certified Banger and deals extra Elation damage only when Banger was already held', () => {
    const b = make([{ characterId: '8009', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(b.ctx.status(0, 'elation:banger')?.stacks).toBe(20);
    const firstSkillHits = b.st.log.filter((l) => l.kind === 'hit' && l.text.includes('風暴甚是喧囂'));
    expect(firstSkillHits.length).toBe(1); // no talent extra on the Skill that first grants Banger
    // Second Skill: Banger is already held, so the talent's Elation proc is added.
    b.st.log.length = 0;
    b.st.units[0].energy = 0;
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 999;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('風暴甚是喧囂·歡愉'))).toBe(true);
  });

  it('Ultimate grants Punchlines, cleanses, buffs the target, restores 1 SP, and can trigger its own Elation Skill', () => {
    const b = make([{ characterId: '8009', technique: false }], { startSp: 3 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 160;
    b.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, e);
    b.ctx.apply(0, { id: 'test:frozen', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, e);
    b.ctx.apply(0, { id: 'test:def', name: '防禦降低', kind: 'debuff', stats: { DEF_P: -0.1 }, turns: 1 }, e);
    const spBefore = b.st.sp;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [0] }], action: () => { throw new Error('x'); } });
    // All control debuffs are cleansed; a non-control debuff is left untouched.
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    expect(b.ctx.status(0, 'test:frozen')).toBeUndefined();
    expect(b.ctx.status(0, 'test:def')).toBeDefined();
    expect(b.ctx.status(0, 'tb:ult')?.stats?.CD).toBeGreaterThan(0.29);
    expect(b.st.sp).toBe(spBefore + 1);
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('我說歡愉，你耳朵聾嗎？'))).toBe(true);
  });

  it('Aha Instant invokes the Elation Skill and grants Certified Banger', () => {
    const b = make([{ characterId: '8009', technique: false }]);
    b.st.log.length = 0;
    triggerAhaInstant(b.ctx, { fixedPunchlines: 10, consumePunchlines: false });
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('我說歡愉，你耳朵聾嗎？'))).toBe(true);
    expect(b.ctx.status(0, 'elation:banger')?.stacks).toBeGreaterThanOrEqual(10);
  });
});
