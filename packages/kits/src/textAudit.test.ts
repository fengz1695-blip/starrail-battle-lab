import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

/**
 * Regression tests from the 2026-12-29 official-text audit (docs/TEXT_AUDIT_2026-12-29.md):
 * every case here is a clause whose implementation contradicted the official skill text.
 */
const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy] }, { log: true, ...opts });

describe('4★ text audit', () => {
  it('希兒 行跡•夜行 (base): at ≤50% HP the chance of being targeted by enemies is lowered', () => {
    const b = sim([{ characterId: '1102', technique: false }]);
    const base = b.ctx.stats(0).AGGRO!;
    b.st.units[0].hp = 0.5 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).AGGRO!).toBeCloseTo(base - 0.375, 6);
  });

  it('丹恆 行跡•潛龍: at ≤50% HP the chance of being targeted by enemies is lowered (targeting weight halved)', () => {
    const b = sim([{ characterId: '1002', technique: false }]);
    const base = b.ctx.stats(0).AGGRO!;
    b.st.units[0].hp = 0.5 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).AGGRO!).toBeCloseTo(base - 0.375, 6);
    b.st.units[0].hp = 0.51 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).AGGRO!).toBeCloseTo(base, 6);
  });

  it('黑塔 行跡•人偶: 35% chance to resist control debuffs', () => {
    const b = sim([{ characterId: '1013', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const freeze = { id: 'test:freeze', name: '測試凍結', kind: 'control' as const, control: 'frozen' as const, turns: 1 };
    const random = b.ctx.random;
    b.ctx.random = () => 0.1; // under the 35% threshold → resisted
    b.ctx.apply(0, freeze, e);
    expect(b.ctx.status(0, 'test:freeze')).toBeUndefined();
    b.ctx.random = () => 0.9; // over the threshold → applied
    b.ctx.apply(0, freeze, e);
    expect(b.ctx.status(0, 'test:freeze')).toBeDefined();
    b.ctx.removeStatus(0, 'test:freeze');
    b.ctx.random = () => 0.1;
    b.ctx.apply(0, { id: 'test:def', name: '測試減益', kind: 'debuff', stats: { DEF_P: -0.1 } }, e); // only controls are resisted
    expect(b.ctx.status(0, 'test:def')).toBeDefined();
    b.ctx.random = random;
  });

  it('三月七 E6 heals only holders of the Skill shield at turn start, not the E2 battle-start shield', () => {
    const b = sim([{ characterId: '1001', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]);
    // E2: the lowest-HP% ally at battle start (everyone is full → March herself) gets the E2 shield.
    expect(b.ctx.status(0, 'm7:shield:e2')).toBeDefined();
    expect(b.ctx.status(0, 'm7:shield')).toBeUndefined();
    b.st.units[0].hp = 0.5 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    const hp = b.st.units[0].hp;
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[0].hp).toBeCloseTo(hp, 6); // the E2 shield alone triggers no E6 heal
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [0]); // the Skill's shield (bonus ability adds a turn)
    expect(b.ctx.status(0, 'm7:shield')).toBeDefined();
    b.st.units[0].hp = hp;
    b.ctx.touch(0);
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[0].hp).toBeCloseTo(hp + 0.04 * b.st.units[0].maxHp + 106, 3);
  });

  it('玲可 秘技 + 行跡•極境求生: the technique\'s talent HoT lasts 2 turns, 3 with the trace', () => {
    const base = sim([{ characterId: '1110', technique: true }, { characterId: '1102', technique: false }], { techniques: true, startEnergyRatio: 0 });
    expect(base.ctx.status(1, 'lynx:hot')?.remaining).toBe(2);
    const e6 = sim([{ characterId: '1110', technique: true, eidolon: 6 }, { characterId: '1102', technique: false }], { techniques: true, startEnergyRatio: 0 });
    expect(e6.ctx.status(1, 'lynx:hot')?.remaining).toBe(3);
  });

  it('丹恆•飲月 戰技 龍力自在: does not count as using a Skill (notSkill) and spends no Skill Point', () => {
    const b = sim([{ characterId: '1213', technique: false }], { startSp: 3 });
    const kit = b.defs[0].kit;
    expect(kit.abilities.skill.notSkill).toBe(true);
    expect(kit.abilities.cancel?.notSkill).toBe(true);
    const sp0 = b.st.sp;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.st.sp).toBe(sp0);
  });

  it('姬子 行跡•道標: +15% CRIT Rate at ≥80% HP', () => {
    const b = sim([{ characterId: '1003', technique: false }]);
    b.st.units[0].hp = 0.79 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    const below = b.ctx.stats(0).CR!;
    b.st.units[0].hp = 0.8 * b.st.units[0].maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).CR!).toBeCloseTo(below + 0.15, 9);
  });

  it('姬子 行跡•星火: any attack (Skill, Ultimate, follow-up) can inflict Burn, not only the basic attack', () => {
    const b = sim([{ characterId: '1003', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const origRandom = b.ctx.random;
    b.ctx.random = () => 0.1; // burn roll succeeds
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect(b.ctx.status(e, 'himeko:burn')).toBeDefined();
    b.ctx.removeStatus(e, 'himeko:burn');
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.ctx.status(e, 'himeko:burn')).toBeDefined();
    b.ctx.random = origRandom;
  });
});
