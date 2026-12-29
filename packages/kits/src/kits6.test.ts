import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const cfg = (team: SimConfig['team'], enemies: EnemyConfig[] = [enemyDef()]): SimConfig => ({ team, enemies });
const safeBasic = (): Driver => ({ ults: () => [], action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }) });
interface FxState { matrixLeft: number; charges: number; e2Used: boolean; accumLost: number; sixrenUsed: boolean }

describe('Fu Xuan kit (窮觀陣 damage sharing, 鑒知, 避厄, heal, E2/E4/E6)', () => {
  it('避厄: all allies take 18% less damage while Fu Xuan is alive; 鑒知 raises max HP by 6% of Fu Xuan max HP and CRIT Rate by 12%', () => {
    const b = createSimulation(cfg([{ characterId: '1208', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    expect(b.ctx.stats(0).DMG_REDUCTION!).toBeCloseTo(0.18, 9);
    expect(b.ctx.stats(1).DMG_REDUCTION!).toBeCloseTo(0.18, 9);
    const fxMax = b.st.units[0].maxHp;
    const seeleMaxBefore = b.st.units[1].maxHp;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.ctx.status(0, 'fx:matrix')).toBeTruthy();
    expect(b.ctx.status(0, 'fx:jianzhi')!.stats!.HP_C!).toBeCloseTo(0.06 * fxMax, 6);
    expect(b.ctx.status(0, 'fx:jianzhi')!.stats!.CR!).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(1, 'fx:jianzhi')!.stats!.CR!).toBeCloseTo(0.12, 9);
    expect(b.ctx.stats(1).CR!).toBeCloseTo(0.05 + 0.12, 9);
    expect(b.st.units[1].maxHp).toBeCloseTo(seeleMaxBefore + 0.06 * fxMax, 4);
    // Recasting while the matrix is open restores 20 extra Energy (行跡·太乙式盤).
    b.st.units[0].energy = 0;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(logText(b)).toContain('太乙式盤');
  });

  it('窮觀陣: 65% of damage aimed at another ally is shared with Fu Xuan (her own 避厄 applies to her share); without the matrix nothing is shared', () => {
    const run = (open: boolean) => {
      const b = createSimulation(cfg([{ characterId: '1208', technique: false }, { characterId: '1102', technique: false }]), { log: true });
      if (open) b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
      const enemyIdx = 2;
      const scale = 200 + 10 * b.defs[enemyIdx].level; // attacker scale for a Lv85 enemy
      const seeleDef = b.ctx.stats(1).DEF!;
      const drSeele = b.ctx.stats(1).DMG_REDUCTION!;
      const drFu = b.ctx.stats(0).DMG_REDUCTION!;
      const pre = 500 * (scale / (seeleDef + scale)) * (1 - drSeele);
      const beforeSeele = b.st.units[1].hp;
      const beforeFu = b.st.units[0].hp;
      b.ctx.attack(enemyIdx, 1, { element: 'Physical', kind: 'basic', baseOverride: 500 }, 'basic', 'test');
      return { seeleLoss: beforeSeele - b.st.units[1].hp, fuLoss: beforeFu - b.st.units[0].hp, pre, drFu, log: logText(b) };
    };
    const withM = run(true);
    expect(withM.log).toContain('分攤傷害');
    expect(withM.seeleLoss).toBeCloseTo(0.35 * withM.pre, 5);
    expect(withM.fuLoss).toBeCloseTo(0.65 * withM.pre * (1 - withM.drFu), 5);
    const without = run(false);
    expect(without.log).not.toContain('分攤傷害');
    expect(without.seeleLoss).toBeCloseTo(without.pre, 5);
    expect(without.fuLoss).toBeCloseTo(0, 9);
  });

  it('Talent heal: at ≤50% HP after taking damage, consumes one charge (initial 1) to heal 90% of lost HP; lethal hits do not trigger it; the ult grants +1 charge (max 2)', () => {
    const b = createSimulation(cfg([{ characterId: '1208', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as unknown as FxState;
    const maxHp = b.st.units[0].maxHp;
    expect(state.charges).toBe(1);
    b.st.units[0].hp = 0.52 * maxHp;
    b.ctx.touch(0);
    b.ctx.hit(1, 0, { element: 'Physical', kind: 'basic', baseOverride: 0.25 * maxHp });
    expect(state.charges).toBe(0);
    expect(logText(b)).toContain('符玄天賦回血');
    expect(b.st.units[0].hp).toBeGreaterThan(0.85 * maxHp);
    // No charge left → a second drop below 50% does not heal.
    const hpNow = b.st.units[0].hp;
    b.ctx.hit(1, 0, { element: 'Physical', kind: 'basic', baseOverride: 0.2 * maxHp });
    expect(b.st.units[0].hp).toBeLessThan(hpNow);

    // Lethal hit: no talent heal, Fu Xuan dies with her charge intact.
    const dead = createSimulation(cfg([{ characterId: '1208', technique: false }]), { log: true });
    const deadState = dead.st.units[0].mods[0] as unknown as FxState;
    dead.st.units[0].hp = 0.2 * dead.st.units[0].maxHp;
    dead.ctx.touch(0);
    dead.ctx.hit(1, 0, { element: 'Physical', kind: 'basic', baseOverride: 5 * dead.st.units[0].maxHp });
    expect(dead.st.units[0].alive).toBe(false);
    expect(deadState.charges).toBe(1);
    expect(logText(dead)).not.toContain('符玄天賦回血');

    // Ult: grants +1 charge (1 → 2), damages all enemies with 100% max HP, heals other allies for 5% max HP + 133.
    const u = createSimulation(cfg([{ characterId: '1208', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const uState = u.st.units[0].mods[0] as unknown as FxState;
    const fxMax = u.st.units[0].maxHp;
    u.st.units[1].hp = 0.5 * u.st.units[1].maxHp;
    u.ctx.touch(1);
    const seeleBefore = u.st.units[1].hp;
    u.st.units[0].energy = 135;
    advance(u, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(uState.charges).toBe(2);
    const hit = u.st.log.find((e) => e.kind === 'hit' && str(e, 'name').startsWith('天律大衍'))!;
    expect(num(hit, 'base')).toBeCloseTo(fxMax * 1.0, 4);
    expect(u.st.units[1].hp - seeleBefore).toBeCloseTo(0.05 * fxMax + 133, 4);
  });

  it('窮觀陣 lasts 3 Fu Xuan turns; E1 adds +30% CRIT DMG to 鑒知; technique opens the matrix for 2 turns', () => {
    const b = createSimulation(cfg([{ characterId: '1208', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }]), { log: true });
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.ctx.status(1, 'fx:jianzhi')!.stats!.CD!).toBeCloseTo(0.3, 9);
    let fxTurns = 0;
    for (let n = 0; n < 30 && fxTurns < 3; n++) {
      const r = advance(b, safeBasic());
      if (r.kind !== 'done' && r.unit === 0) fxTurns += 1;
    }
    expect(fxTurns).toBe(3);
    expect(b.ctx.status(0, 'fx:matrix')).toBeUndefined();
    expect(b.ctx.status(1, 'fx:jianzhi')).toBeUndefined();

    const tech = createSimulation(cfg([{ characterId: '1208', technique: true }, { characterId: '1102', technique: false }]), { log: true });
    expect(tech.ctx.status(0, 'fx:matrix')).toBeTruthy();
    expect(tech.ctx.status(1, 'fx:jianzhi')).toBeTruthy();
    expect((tech.st.units[0].mods[0] as unknown as FxState).matrixLeft).toBe(2);
  });

  it('E2: while the matrix is open, lethal damage to allies is prevented once per battle (all lethal hits in that action) and heals 70% max HP', () => {
    const b = createSimulation(cfg([{ characterId: '1208', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as unknown as FxState;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    const seeleMax = b.st.units[1].maxHp;
    b.st.units[1].hp = 0.1 * seeleMax;
    b.ctx.touch(1);
    b.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 5 * seeleMax });
    expect(b.st.units[1].alive).toBe(true);
    expect(b.st.units[1].hp).toBeCloseTo(0.7 * seeleMax, 3);
    expect(state.e2Used).toBe(true);
    expect(logText(b)).toContain('柔兆');
    // A second lethal hit in the same action is also prevented.
    b.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 5 * seeleMax });
    expect(b.st.units[1].alive).toBe(true);
    expect(b.st.units[1].hp).toBeCloseTo(0.7 * seeleMax, 3);
    // A later action (next turn) is no longer protected.
    advance(b, autoDriver({ ults: 'never' }));
    b.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 5 * seeleMax });
    expect(b.st.units[1].alive).toBe(false);
  });

  it('E4: when another ally is attacked under the matrix, Fu Xuan gains 5 Energy; E6: accumulates lost HP and adds 200% of it to the ultimate (then resets)', () => {
    const e4 = createSimulation(cfg([{ characterId: '1208', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }]), { log: true });
    e4.defs[0].kit.abilities.skill.use(e4.ctx, 0, []);
    e4.st.units[0].energy = 0;
    e4.ctx.attack(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'test');
    expect(e4.st.units[0].energy).toBeCloseTo(5, 6);
    const noM = createSimulation(cfg([{ characterId: '1208', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }]), { log: false });
    noM.st.units[0].energy = 0;
    noM.ctx.attack(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'test');
    expect(noM.st.units[0].energy).toBeCloseTo(0, 6);

    const e6 = createSimulation(cfg([{ characterId: '1208', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]), { log: true });
    const state = e6.st.units[0].mods[0] as unknown as FxState;
    e6.defs[0].kit.abilities.skill.use(e6.ctx, 0, []);
    const hpSeele0 = e6.st.units[1].hp;
    const hpFu0 = e6.st.units[0].hp;
    e6.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 500 });
    const totalLost = hpSeele0 - e6.st.units[1].hp + (hpFu0 - e6.st.units[0].hp);
    expect(totalLost).toBeGreaterThan(0);
    expect(state.accumLost).toBeCloseTo(totalLost, 4);
    const accum = state.accumLost;
    e6.st.units[0].energy = 135;
    advance(e6, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const hit = e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name').startsWith('天律大衍'))!;
    // E6 is a flat base-damage addition (200% of accumulated lost HP), not a DMG% multiplier.
    expect(num(hit, 'dmgBoost')).toBeCloseTo(0, 9);
    expect(state.accumLost).toBe(0);
    const firstBase = num(hit, 'base');
    e6.st.log.length = 0;
    e6.st.units[0].energy = 135;
    advance(e6, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const second = e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name').startsWith('天律大衍'))!;
    expect(firstBase - num(second, 'base')).toBeCloseTo(2 * accum, 4);
  });

  it('行跡·六壬兆堪: the first enemy action applying control under the matrix is resisted for all allies; it reloads when the matrix reopens', () => {
    const b = createSimulation(cfg([{ characterId: '1208', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    const ctrl = { id: 'test:frozen', name: '凍結', kind: 'control' as const, control: 'frozen' as const, turns: 1 };
    b.ctx.apply(1, ctrl, 2);
    expect(b.ctx.status(1, 'test:frozen')).toBeUndefined(); // first control of the action resisted
    expect(logText(b)).toContain('六壬兆堪');
    // A second control in the same action is also resisted (state.sixrenTurn === turnSeq).
    b.ctx.apply(1, { ...ctrl, id: 'test:frozen2' }, 2);
    expect(b.ctx.status(1, 'test:frozen2')).toBeUndefined();
    // A later action is not protected until the matrix reopens.
    advance(b, safeBasic());
    b.ctx.apply(1, { ...ctrl, id: 'test:frozen3' }, 2);
    expect(b.ctx.status(1, 'test:frozen3')).toBeTruthy();
    b.ctx.removeStatus(1, 'test:frozen3');
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []); // reopen → reload
    b.ctx.apply(1, { ...ctrl, id: 'test:frozen4' }, 2);
    expect(b.ctx.status(1, 'test:frozen4')).toBeUndefined();
  });
});
