import { describe, expect, it } from 'vitest';
import { createSimulation, type SimConfig } from './index.ts';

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
  });

  it('switches to the phase-two charge and ultimate sequence after phase transition', () => {
    const battle = createSimulation(configFor('1005010'));
    const cocolia = findUnit(battle, (i) => battle.defs[i].key.startsWith('enemy:1005010:'));
    const useSkill = () => battle.defs[cocolia].kit.abilities.skill!.use(battle.ctx, cocolia, []);
    battle.ctx.emit({ type: 'phaseChange', unit: cocolia, phase: 1 });
    useSkill(); // Skill07
    useSkill(); // Skill08
    useSkill(); // Skill09
    expect(battle.st.log.some((entry) => entry.text.includes('创世和弦'))).toBe(true);
    expect(battle.st.log.some((entry) => entry.text.includes('创世纪的前奏'))).toBe(true);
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
    battle.ctx.emit({ type: 'afterAttack', unit: gambler, kind: 'basic', targets: [dice] });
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
    const state = battle.st.units[aventurine].mods[0] as { gambleTargets: Array<{ key: string; points: number }>; pendingTeamResolve: boolean; bossPoints: number };
    expect(state.pendingTeamResolve).toBe(true);
    expect((state as unknown as { pointMultiplier: number }).pointMultiplier).toBe(1);
    state.gambleTargets.forEach((entry) => { entry.points = 0; });
    useSkill(); // resolves and uses Skill07 on losers
    expect(state.pendingTeamResolve).toBe(false);
    expect(battle.st.log.some((entry) => entry.text.includes('胜者通杀'))).toBe(true);
  });
});
