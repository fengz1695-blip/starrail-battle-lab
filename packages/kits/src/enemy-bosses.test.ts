import { describe, expect, it } from 'vitest';
import { createSimulation, type SimConfig } from './index.ts';
import { atkHit } from './helpers.ts';

const configFor = (enemyId: string): SimConfig => ({
  team: [{ characterId: '1102', technique: false }],
  enemies: [{ enemyId, level: 85, growth: 1, hpMult: 100, atkMult: 0.03 }],
});

function findUnit(battle: ReturnType<typeof createSimulation>, predicate: (index: number) => boolean): number {
  return battle.defs.findIndex((_def, index) => predicate(index));
}

describe('native Cocolia P2 AI', () => {
  it('follows the raw phase-one counter and summons both Ice Spears on Skill02', () => {
    const battle = createSimulation(configFor('1005010'));
    const cocolia = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    const spears = battle.defs.map((def, i) => def.enemySummonOwnerKey === battle.defs[cocolia].key && def.enemySummonKind === 'other' ? i : -1).filter((i) => i >= 0);
    expect(cocolia).toBeGreaterThanOrEqual(0);
    expect(spears).toHaveLength(2);
    expect(spears.every((i) => !battle.st.units[i].alive)).toBe(true);

    const useSkill = () => battle.defs[cocolia].kit.abilities.skill!.use(battle.ctx, cocolia, []);
    useSkill(); // 1 -> Skill01
    expect(battle.st.log.some((entry) => entry.text.includes('碎骨寒流'))).toBe(true);
    useSkill(); // 2 -> Skill10 target lock
    expect(battle.st.log.some((entry) => entry.text.includes('灭世纪的预兆'))).toBe(true);
    useSkill(); // 3 -> Skill06
    expect(battle.st.log.some((entry) => entry.text.includes('裂魂寒流'))).toBe(true);
    useSkill(); // 4 -> Skill02 summon
    expect(spears.every((i) => battle.st.units[i].alive)).toBe(true);
    expect(battle.st.log.some((entry) => entry.text.includes('召唤 2 把'))).toBe(true);
    const ally = 0;
    const hpBefore = battle.st.units[ally].hp;
    battle.defs[spears[0]].kit.abilities.skill!.use(battle.ctx, spears[0], []);
    expect(battle.st.units[ally].hp).toBeLessThan(hpBefore);
    expect(battle.st.log.some((entry) => entry.text.includes('永冬余响'))).toBe(true);
  });

  it('switches to the phase-two charge and ultimate sequence after phase transition', () => {
    const battle = createSimulation(configFor('1005010'));
    const cocolia = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    const useSkill = () => battle.defs[cocolia].kit.abilities.skill!.use(battle.ctx, cocolia, []);
    battle.ctx.emit({ type: 'phaseChange', unit: cocolia, phase: 1 });
    useSkill(); // Skill07
    useSkill(); // Skill08
    expect(battle.st.units[cocolia].av).toBeGreaterThan(0);
    useSkill(); // Skill09
    expect(battle.st.log.some((entry) => entry.text.includes('创世和弦'))).toBe(true);
    expect(battle.st.log.some((entry) => entry.text.includes('创世纪的前奏'))).toBe(true);
    expect(battle.st.log.some((entry) => entry.text.includes('创世绝响'))).toBe(true);
  });

  it('interrupts phase-two charge on Weakness Break and re-charges on the next action', () => {
    const battle = createSimulation(configFor('1005010'));
    const cocolia = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    const useSkill = () => battle.defs[cocolia].kit.abilities.skill!.use(battle.ctx, cocolia, []);
    battle.st.units[cocolia].phase = 1;
    battle.ctx.emit({ type: 'phaseChange', unit: cocolia, phase: 1 });
    useSkill(); // Skill07
    useSkill(); // Skill08 charge
    const state = battle.st.units[cocolia].mods[0] as { aiCounter: number };
    expect(state.aiCounter).toBe(3);
    battle.ctx.emit({ type: 'break', target: cocolia, source: 0, element: 'Quantum' });
    expect(state.aiCounter).toBe(2);
    expect(battle.st.log.some((entry) => entry.text.includes('打斷'))).toBe(true);
    useSkill(); // re-charge Skill08
    expect(state.aiCounter).toBe(3);
    useSkill(); // Skill09
    expect(battle.st.log.some((entry) => entry.text.includes('创世绝响'))).toBe(true);
  });
});

describe('Aventurine native gamble AI', () => {
  it('opens a single-target bet, accumulates dice points and inserts Skill06 when the target loses', () => {
    const battle = createSimulation(configFor('8034010'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034010:'));
    const dice = findUnit(battle, (i) => battle.defs[i].enemySummonOwnerKey === battle.defs[aventurine].key && /所有或一无所有/.test(battle.defs[i].name));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    expect(dice).toBeGreaterThanOrEqual(0);
    useSkill(); // Skill01
    useSkill(); // Skill03
    useSkill(); // Skill02
    useSkill(); // Skill04: single target gamble
    expect(battle.st.units[dice].alive).toBe(true);
    expect(battle.defs[dice].kit.cannotAct?.(battle.ctx, dice)).toBe(true);

    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }>; bossPoints: number; gambleMode: string };
    expect(state.gambleMode).toBe('single');
    expect(state.gambleTargets).toHaveLength(1);
    const gambler = battle.defs.findIndex((def) => def.key === state.gambleTargets[0].key);
    battle.ctx.emit({ type: 'afterHit', source: gambler, target: dice, kind: 'basic', damage: 0, crit: false });
    expect(state.gambleTargets[0].points).toBeGreaterThanOrEqual(1);
    expect(state.gambleTargets[0].points).toBeLessThanOrEqual(6);
    state.gambleTargets[0].points = Math.max(0, state.bossPoints - 1);
    const target = battle.defs.findIndex((def) => def.key === state.gambleTargets[0].key);
    battle.ctx.emit({ type: 'turnEnd', unit: target, extra: false });
    useSkill(); // inserted Skill06
    expect(battle.st.log.some((entry) => entry.text.includes('败者退席'))).toBe(true);
    expect(battle.st.units[dice].alive).toBe(false);
  });

  it('resolves the team-wide phase-two bet and uses Skill07 only on losing participants', () => {
    const battle = createSimulation(configFor('8034011'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034011:'));
    battle.st.units[aventurine].phase = 1;
    battle.ctx.emit({ type: 'phaseChange', unit: aventurine, phase: 1 });
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); // Skill02
    useSkill(); // Skill01
    useSkill(); // Skill03
    useSkill(); // Skill05: full-team gamble
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }>; pendingTeamResolve: boolean; bossPoints: number; oddsCap: number };
    expect(state.oddsCap).toBe(8);
    expect(state.pendingTeamResolve).toBe(true);
    expect((state as unknown as { pointMultiplier: number }).pointMultiplier).toBe(1);
    state.gambleTargets.forEach((entry) => { entry.points = 0; });
    useSkill(); // resolves and uses Skill07 on losers
    expect(state.pendingTeamResolve).toBe(false);
    expect(battle.st.log.some((entry) => entry.text.includes('胜者通杀'))).toBe(true);
  });

  it('enforces the full-form die minimum HP, grants Time Come, doubles odds, and rolls fixed six thereafter', () => {
    const battle = createSimulation(configFor('8034011'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034011:'));
    const dice = findUnit(battle, (i) => battle.defs[i].enemySummonOwnerKey === battle.defs[aventurine].key && /所有或一无所有/.test(battle.defs[i].name));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); useSkill(); useSkill(); useSkill(); // Skill04 single gamble
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }>; oddsMultiplier: number; oddsCap: number };
    expect(state.oddsCap).toBe(4);
    const gambler = battle.defs.findIndex((def) => def.key === state.gambleTargets[0].key);
    battle.ctx.hit(gambler, dice, atkHit('Physical', 'skill', 100000, 0, { name: 'test hit' }));
    expect(battle.st.units[dice].hp).toBe(1);
    expect(battle.ctx.status(dice, 'enemy:aventurine:time-come')).toBeDefined();
    expect(state.oddsMultiplier).toBe(2);
    const before = state.gambleTargets[0].points;
    battle.ctx.hit(gambler, dice, atkHit('Physical', 'skill', 100000, 0, { name: 'test hit' }));
    expect(state.gambleTargets[0].points - before).toBe(12);
    expect(battle.st.units[dice].hp).toBe(1);
    expect(state.oddsMultiplier).toBe(4);
  });

  it('uses the phase-three full-team total score settlement in 狂热深渊', () => {
    const battle = createSimulation(configFor('8034011'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034011:'));
    battle.st.units[aventurine].phase = 2;
    battle.ctx.emit({ type: 'phaseChange', unit: aventurine, phase: 2 });
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); useSkill(); useSkill(); useSkill(); // Skill02, Skill01, Skill03, Skill08
    const state = battle.st.units[aventurine].mods[0] as { gambleMode: string; gambleTargets: Array<{ key: string; points: number }>; bossPoints: number; pendingTeamResolve: boolean; oddsCap: number };
    expect(state.oddsCap).toBe(16);
    expect(state.gambleMode).toBe('all-total');
    expect(state.pendingTeamResolve).toBe(true);
    state.gambleTargets.forEach((entry) => { entry.points = state.bossPoints + 10; });
    useSkill();
    expect(state.pendingTeamResolve).toBe(false);
    expect(battle.st.log.some((entry) => entry.text.includes('全队总点数结算') && entry.text.includes('全队获胜'))).toBe(true);
    expect(state.gambleTargets).toHaveLength(0);
  });

});



  it('hides Aventurine from ally targeting during a gamble while keeping his action bar active', () => {
    const battle = createSimulation(configFor('8034010'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034010:'));
    const dice = findUnit(battle, (i) => battle.defs[i].enemySummonOwnerKey === battle.defs[aventurine].key && /所有或一无所有/.test(battle.defs[i].name));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    expect(battle.ctx.enemiesOf(0)).toContain(aventurine);
    useSkill(); useSkill(); useSkill(); useSkill(); // Skill04 single gamble
    expect(battle.ctx.enemiesOf(0)).not.toContain(aventurine);
    expect(battle.ctx.enemiesOf(0)).toContain(dice);
    expect(battle.ctx.isOffField(aventurine)).toBe(false);
    battle.st.units[aventurine].phase = 1;
    battle.ctx.emit({ type: 'phaseChange', unit: aventurine, phase: 1 });
    useSkill(); useSkill(); useSkill(); useSkill(); // Skill02, Skill01, Skill03, Skill05
    expect(battle.ctx.enemiesOf(0)).not.toContain(aventurine);
    expect(battle.ctx.enemiesOf(0)).toContain(dice);
    useSkill(); // resolve the team bet on his next action
    expect(battle.ctx.enemiesOf(0)).toContain(aventurine);
  });

  it('base-form gamble die cannot be killed by true or environment damage', () => {
    const battle = createSimulation(configFor('8034010'));
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034010:'));
    const dice = findUnit(battle, (i) => battle.defs[i].enemySummonOwnerKey === battle.defs[aventurine].key && /所有或一无所有/.test(battle.defs[i].name));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); useSkill(); useSkill(); useSkill();
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string }> };
    const gambler = battle.defs.findIndex((def) => def.key === state.gambleTargets[0].key);
    expect(battle.st.units[dice].alive).toBe(true);
    battle.ctx.hit(gambler, dice, { ...atkHit('Physical', 'skill', 1, 0, { name: 'true damage test' }), baseOverride: 100000, trueDamage: true });
    expect(battle.st.units[dice].hp).toBe(1);
    expect(battle.st.units[dice].alive).toBe(true);
    battle.ctx.environmentHit(dice, 100000, { name: 'environment test' });
    expect(battle.st.units[dice].hp).toBe(1);
    expect(battle.st.units[dice].alive).toBe(true);
  });

  it('credits a participant memosprite attack to its master', () => {
    const battle = createSimulation({
      team: [{ characterId: '1402', technique: false }],
      enemies: [{ enemyId: '8034010', level: 85, growth: 1, hpMult: 100, atkMult: 0.03 }],
    });
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034010:'));
    const dice = findUnit(battle, (i) => battle.defs[i].enemySummonOwnerKey === battle.defs[aventurine].key && /所有或一无所有/.test(battle.defs[i].name));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); useSkill(); useSkill(); useSkill();
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }> };
    const memo = battle.defs.findIndex((def) => def.memosprite && def.master === 0);
    expect(memo).toBeGreaterThanOrEqual(0);
    expect(battle.ctx.summonMemosprite(memo)).toBe(true);
    battle.ctx.emit({ type: 'afterHit', source: memo, target: dice, kind: 'skill', damage: 0, crit: false });
    expect(state.gambleTargets[0].points).toBeGreaterThanOrEqual(1);
  });

  it('uses activateUltimate when a special-meter character wins a gamble', () => {
    const battle = createSimulation({
      team: [{ characterId: '1408', technique: false }],
      enemies: [{ enemyId: '8034010', level: 85, growth: 1, hpMult: 100, atkMult: 0.03 }],
    }, { seed: 1, log: true, startEnergyRatio: 0 });
    const aventurine = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:8034010:'));
    const useSkill = () => battle.defs[aventurine].kit.abilities.skill!.use(battle.ctx, aventurine, []);
    useSkill(); useSkill(); useSkill(); useSkill();
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }>; bossPoints: number };
    const gambler = battle.defs.findIndex((def) => def.key === state.gambleTargets[0].key);
    battle.st.units[gambler].energy = 0;
    state.gambleTargets[0].points = state.bossPoints + 1;
    battle.ctx.emit({ type: 'turnEnd', unit: gambler, extra: false });
    expect(battle.st.units[gambler].energy).toBeCloseTo(battle.defs[gambler].maxEnergy, 6);
  });

describe('Gepard raw AI cycle', () => {
  it('follows the first-phase lock, AoE and counter loop', () => {
    const battle = createSimulation(configFor('1004022'));
    const gepard = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1004022:'));
    const useSkill = () => battle.defs[gepard].kit.abilities.skill!.use(battle.ctx, gepard, []);
    useSkill(); // Skill05: lock target
    expect(battle.st.log.some((entry) => entry.text.includes('围攻') && entry.text.includes('锁定'))).toBe(true);
    useSkill(); // Skill04: AoE
    expect(battle.st.log.some((entry) => entry.text.includes('极寒瀑流'))).toBe(true);
    useSkill(); // Skill08: counter stance
    const before = battle.st.units[0].hp;
    battle.ctx.hit(0, gepard, atkHit('Physical', 'skill', 1, 0, { name: 'counter trigger' }));
    expect(battle.st.units[0].hp).toBeLessThan(before);
    expect(battle.st.log.some((entry) => entry.text.includes('反击'))).toBe(true);
  });

  it('does not counter DoT/break/frozen/broken attacks and cannot re-enter during its own counter', () => {
    const battle = createSimulation(configFor('1004022'));
    const gepard = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1004022:'));
    const useSkill = () => battle.defs[gepard].kit.abilities.skill!.use(battle.ctx, gepard, []);
    useSkill(); // Skill05
    useSkill(); // Skill04
    useSkill(); // Skill08
    const state = battle.st.units[gepard].mods[0] as { counterArmed: boolean };
    expect(state.counterArmed).toBe(true);
    const counters = () => battle.st.log.filter((entry) => entry.kind === 'hit' && entry.text.includes('霜之惩击')).length;
    const before = counters();
    battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'dot', damage: 0, crit: false });
    expect(counters()).toBe(before);
    battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'break', damage: 0, crit: false });
    expect(counters()).toBe(before);
    if (battle.defs[gepard].enemy) battle.defs[gepard].enemy!.controlImmune = false;
    battle.ctx.apply(gepard, { id: 'test:frozen', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, 0);
    battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'skill', damage: 0, crit: false });
    expect(counters()).toBe(before);
    battle.ctx.removeStatus(gepard, 'test:frozen');
    battle.st.units[gepard].broken = true;
    battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'skill', damage: 0, crit: false });
    expect(counters()).toBe(before);
    battle.st.units[gepard].broken = false;
    const originalAttack = battle.ctx.attack;
    let nested = false;
    let counterCalls = 0;
    battle.ctx.attack = ((...args: Parameters<typeof originalAttack>) => {
      if (args[0] === gepard) {
        counterCalls += 1;
        if (!nested) {
          nested = true;
          battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'skill', damage: 0, crit: false });
          nested = false;
        }
      }
      return originalAttack(...args);
    }) as typeof originalAttack;
    battle.ctx.emit({ type: 'afterHit', source: 0, target: gepard, kind: 'skill', damage: 0, crit: false });
    battle.ctx.attack = originalAttack;
    expect(counterCalls).toBe(1);
    expect(counters()).toBe(before + 1);
  });

  it('does not counter attacks from an off-field Demiurge', () => {
    const battle = createSimulation({
      team: [{ characterId: '1415', technique: false }],
      enemies: [{ enemyId: '1004022', level: 85, growth: 1, hpMult: 100, atkMult: 0.03 }],
    });
    const gepard = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1004022:'));
    const demiurge = findUnit(battle, (i) => battle.defs[i].kit.id === 'cyrene-demiurge');
    const useSkill = () => battle.defs[gepard].kit.abilities.skill!.use(battle.ctx, gepard, []);
    useSkill(); useSkill(); useSkill();
    expect(battle.ctx.summonMemosprite(demiurge)).toBe(true);
    expect(battle.ctx.isOffField(demiurge)).toBe(true);
    const before = battle.st.log.filter((entry) => entry.kind === 'hit' && entry.text.includes('霜之惩击')).length;
    battle.ctx.emit({ type: 'afterHit', source: demiurge, target: gepard, kind: 'skill', damage: 0, crit: false });
    expect(battle.st.log.filter((entry) => entry.kind === 'hit' && entry.text.includes('霜之惩击')).length).toBe(before);
  });
});

describe('native sequenceSkillIds enemies', () => {
  it('restarts a native sequenceSkillIds enemy at the first sequence entry after a phase change', () => {
    const battle = createSimulation(configFor('4014034'));
    const enemy = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:4014034:'));
    const useSkill = () => battle.defs[enemy].kit.abilities.skill!.use(battle.ctx, enemy, []);
    battle.st.units[enemy].turns = 4; // global turn count that used to pick a different sequence slot
    battle.st.units[enemy].phase = 1;
    battle.ctx.emit({ type: 'phaseChange', unit: enemy, phase: 1 });
    const mark = battle.st.log.length;
    useSkill();
    expect(battle.st.log.slice(mark).some((entry) => entry.text.includes('401403404'))).toBe(true);
    useSkill();
    expect(battle.st.log.some((entry) => entry.text.includes('长眠者厚土安葬'))).toBe(true);
  });
});
