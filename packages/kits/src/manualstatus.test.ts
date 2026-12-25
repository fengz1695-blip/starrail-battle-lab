import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const park = (b: { st: { units: { av: number }[] } }, active: number): void => {
  for (let i = 0; i < b.st.units.length; i++) b.st.units[i].av = i === active ? 0 : 1e9;
};
const basicOnly = (): Driver => ({ ults: () => [], action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }) });
const act = (ability: string, targets: number[] = []): Driver => ({ ults: () => [], action: (b, u) => ({ ability, targets: u === 0 ? (targets.length ? targets : b.ctx.enemiesOf(u).slice(0, 1)) : [] }) });

describe('status duration display / ticking for kit-managed timers', () => {
  it('Robin 翎之詠嘆調: starts at 3 turns, shows remaining turns, only ticks at Robin turn starts (not ally turn ends), and expires after 3 Robin turns', () => {
    const b = createSimulation({ team: [{ characterId: '1309', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    park(b, 0);
    advance(b, act('skill', [2]));
    for (const i of [0, 1]) {
      const s = b.ctx.status(i, 'robin:skill')!;
      expect(s.remaining).toBe(3);
      expect(s.manualTurns).toBe(true);
      expect(s.stats!.DMG_P).toBeCloseTo(0.5, 9);
    }
    // Ally's turn ends: the buff duration must stay at 3 (it is counted in Robin turns, not holder turns).
    park(b, 1);
    advance(b, basicOnly());
    expect(b.ctx.status(1, 'robin:skill')!.remaining).toBe(3);
    // Robin's own turn starts: 3 → 2 → 1 → removed at 0.
    for (const expected of [2, 1]) {
      park(b, 0);
      advance(b, basicOnly());
      expect(b.ctx.status(0, 'robin:skill')!.remaining).toBe(expected);
      expect(b.ctx.status(1, 'robin:skill')!.remaining).toBe(expected);
      expect(b.ctx.status(0, 'robin:skill')!.stats!.DMG_P).toBeCloseTo(0.5, 9);
    }
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'robin:skill')).toBeUndefined();
    expect(b.ctx.status(1, 'robin:skill')).toBeUndefined();
  });

  it('Robin Concerto status uses a duration label instead of claiming permanent', () => {
    const b = createSimulation({ team: [{ characterId: '1309', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    park(b, 0);
    b.st.units[0].energy = 999;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.ctx.status(0, 'robin:concerto')!.durationLabel).toBe('協奏期間');
    expect(b.ctx.status(0, 'robin:concertoAtk')!.durationLabel).toBe('協奏期間');
    expect(b.ctx.status(0, 'robin:concertoAtk')!.remaining).toBeUndefined();
  });

  it('Ruan Mei 弦外音 (3 turns) and 結界 (2 turns, +1 with E6) display remaining turns and tick only on Ruan Mei turns', () => {
    const b = createSimulation({ team: [{ characterId: '1303', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    expect(b.ctx.status(0, 'rm:aura')!.remaining).toBe(3);
    expect(b.ctx.status(1, 'rm:aura')!.remaining).toBe(3);
    park(b, 1);
    advance(b, basicOnly());
    expect(b.ctx.status(1, 'rm:aura')!.remaining).toBe(3);
    for (const expected of [2, 1]) {
      park(b, 0);
      advance(b, basicOnly());
      expect(b.ctx.status(0, 'rm:aura')!.remaining).toBe(expected);
      expect(b.ctx.status(1, 'rm:aura')!.remaining).toBe(expected);
    }
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'rm:aura')).toBeUndefined();
    expect(b.ctx.status(1, 'rm:aura')).toBeUndefined();

    const f = createSimulation({ team: [{ characterId: '1303', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    park(f, 0);
    f.st.units[0].energy = 999;
    advance(f, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    // E6 extends the field to 3 turns; statuses start at the full duration.
    expect(f.ctx.status(0, 'rm:field')!.remaining).toBe(3);
    expect(f.ctx.status(1, 'rm:field')!.remaining).toBe(3);
    park(f, 0);
    advance(f, basicOnly()); // enters Ruan Mei's turn: 3 → 2
    expect(f.ctx.status(1, 'rm:field')!.remaining).toBe(2);
    park(f, 0);
    advance(f, basicOnly()); // 2 → 1
    expect(f.ctx.status(1, 'rm:field')!.remaining).toBe(1);
    park(f, 0);
    advance(f, basicOnly()); // 1 → 0 → removed
    expect(f.ctx.status(1, 'rm:field')).toBeUndefined();
  });

  it('Fu Xuan 窮觀陣 / 鑒知: 3 turns counted on Fu Xuan turns, mirrored on every ally', () => {
    const b = createSimulation({ team: [{ characterId: '1208', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    park(b, 0);
    advance(b, act('skill'));
    expect(b.ctx.status(0, 'fx:matrix')!.remaining).toBe(3);
    for (const i of [0, 1]) expect(b.ctx.status(i, 'fx:jianzhi')!.remaining).toBe(3);
    park(b, 1);
    advance(b, basicOnly());
    expect(b.ctx.status(1, 'fx:jianzhi')!.remaining).toBe(3);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'fx:matrix')!.remaining).toBe(2);
    expect(b.ctx.status(1, 'fx:jianzhi')!.remaining).toBe(2);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(1, 'fx:jianzhi')!.remaining).toBe(1);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'fx:matrix')).toBeUndefined();
    expect(b.ctx.status(1, 'fx:jianzhi')).toBeUndefined();
  });

  it('Huohuo 禳命 displays remaining turns and decrements at Huohuo turn starts', () => {
    const b = createSimulation({ team: [{ characterId: '1217', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const initial = b.ctx.status(0, 'huo:renling')!.remaining!;
    expect(initial).toBeGreaterThanOrEqual(2);
    expect(b.ctx.status(0, 'huo:renling')!.manualTurns).toBe(true);
    park(b, 1);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'huo:renling')!.remaining).toBe(initial);
    for (let left = initial - 1; left >= 1; left--) {
      park(b, 0);
      advance(b, basicOnly());
      expect(b.ctx.status(0, 'huo:renling')!.remaining).toBe(left);
    }
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'huo:renling')).toBeUndefined();
  });

  it('Luocha 結界 / 虛弱 (E4) show remaining turns and expire after 2 Luocha turns', () => {
    const b = createSimulation({ team: [{ characterId: '1203', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    b.st.units[1].hp = 10;
    b.ctx.touch(1);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    b.st.units[1].hp = 10;
    b.ctx.touch(1);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(b.ctx.status(0, 'luo:field')!.remaining).toBe(2);
    expect(b.ctx.status(2, 'luo:weak')!.remaining).toBe(2);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'luo:field')!.remaining).toBe(1);
    expect(b.ctx.status(2, 'luo:weak')!.remaining).toBe(1);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'luo:field')).toBeUndefined();
    expect(b.ctx.status(2, 'luo:weak')).toBeUndefined();
  });

  it('Jiaoqiu 鼎陣妙法 zone debuff displays remaining turns and expires after 3 Jiaoqiu turns', () => {
    const b = createSimulation({ team: [{ characterId: '1218', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    park(b, 0);
    b.st.units[0].energy = 999;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.ctx.status(2, 'jq:zone')!.remaining).toBe(3);
    expect(b.ctx.status(2, 'jq:zone')!.manualTurns).toBe(true);
    for (const expected of [2, 1]) {
      park(b, 0);
      advance(b, basicOnly());
      expect(b.ctx.status(2, 'jq:zone')!.remaining).toBe(expected);
    }
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(2, 'jq:zone')).toBeUndefined();
  });

  it('Bailu E2 healing buff now lasts 2 turns and expires (previously permanent)', () => {
    const b = createSimulation({ team: [{ characterId: '1211', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, []);
    expect(b.ctx.status(0, 'bailu:e2')!.remaining).toBe(2);
    park(b, 1);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'bailu:e2')!.remaining).toBe(2);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'bailu:e2')!.remaining).toBe(1);
    park(b, 0);
    advance(b, basicOnly());
    expect(b.ctx.status(0, 'bailu:e2')).toBeUndefined();
  });

  it('condition-based statuses carry explicit duration labels instead of 永久', () => {
    const b = createSimulation({ team: [{ characterId: '1107', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    b.ctx.attack(2, 0, { element: 'Physical', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    expect(b.ctx.status(0, 'clara:e4')!.durationLabel).toBe('至下回合開始');
    expect(b.ctx.status(0, 'clara:e4')!.remaining).toBeUndefined();
  });
});
