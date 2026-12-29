import { describe, expect, it } from 'vitest';
import { getStats, type HitMods } from '../../engine/src/index.ts';
import { createSimulation, getScenarioEffectSupport, type ScenarioEffectEntry, type SimConfig } from './index.ts';

const ENEMY_ID = '1005010';
const peak = (effects: ScenarioEffectEntry[], team = ['1102']): SimConfig => ({
  team: team.map((characterId) => ({ characterId, technique: false })),
  enemies: [{ enemyId: ENEMY_ID, level: 85 }],
  scenario: { mode: 'peak', effects },
});

function findEnvironmentModule(b: ReturnType<typeof createSimulation>, index = 0) {
  return b.mods[index].find((module) => module.id === 'scenario:environment');
}

function emptyHitMods(): HitMods {
  return { dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 };
}

describe('endgame environment effects', () => {
  it('applies the Peak #12 Elation bonus and grants 10 Punchlines at Aha Instant start', () => {
    const b = createSimulation(peak([
      { name: '捧腹大笑', desc: '我方全体目标欢愉度提高50%，阿哈时刻开始时，我方额外获得10个笑点。' },
    ]), { log: false, techniques: false, battleStart: false });

    expect(getStats(b, 0).ELATION).toBeCloseTo(0.5, 9);
    b.ctx.emit({ type: 'ahaInstantStart', punchlines: 0, extra: false });
    expect(b.st.punchlines).toBe(10);
  });

  it('applies Peak #12 basic RES PEN and first-character skill/ultimate RES PEN', () => {
    const b = createSimulation(peak([
      { name: '清扫时间', desc: '普攻全属性抗性穿透提高60%。' },
      { name: '领航誓言', desc: '编队第一位角色造成的战技和终结技伤害全属性抗性穿透提高50%。' },
    ]), { log: false, techniques: false, battleStart: false });
    const module = findEnvironmentModule(b)!;

    const basic = emptyHitMods();
    module.modifyHit?.(b.ctx, 0, basic, 1, { kind: 'basic', element: 'Quantum', scaling: { ATK: 1 } });
    expect(basic.resPen).toBeCloseTo(0.6, 9);

    const skill = emptyHitMods();
    module.modifyHit?.(b.ctx, 0, skill, 1, { kind: 'skill', element: 'Quantum', scaling: { ATK: 1 } });
    expect(skill.resPen).toBeCloseTo(0.5, 9);
  });

  it('limits Night of Ecstasy Merrymake to the first party character', () => {
    const b = createSimulation(peak([
      { name: '狂喜之夜', desc: '我方编队中第一位角色造成的欢愉伤害增笑50%。' },
    ], ['1102', '1101']), { log: false, techniques: false, battleStart: false });

    expect(getStats(b, 0).MERRYMAKE).toBeCloseTo(0.5, 9);
    expect(getStats(b, 1).MERRYMAKE ?? 0).toBe(0);
  });

  it('applies Doom #3024 damage-taken bonuses to enemy targets', () => {
    const b = createSimulation({
      team: [{ characterId: '1102', technique: false }],
      enemies: [{ enemyId: ENEMY_ID, level: 85 }],
      scenario: { mode: 'doom', effects: [{ name: '末法余烬', desc: '敌方全体目标受到的普攻伤害提高25%，欢愉伤害提高15%。' }] },
    }, { log: false, techniques: false, battleStart: false });
    const enemyIndex = b.defs.findIndex((def) => def.side === 'enemy');

    expect(getStats(b, enemyIndex).BASIC_VULN).toBeCloseTo(0.25, 9);
    expect(getStats(b, enemyIndex).ELATION_VULN).toBeCloseTo(0.15, 9);
  });

  it('restores energy once and boosts skill/ultimate damage for Peak #11 Final Kiss', () => {
    const b = createSimulation(peak([
      { name: '终结之吻', desc: '我方任意目标回合开始时，我方全体目标固定恢复25%能量，全场仅触发1次。我方全体目标造成的战技和终结技伤害提高40%。' },
    ], ['1102', '1101']), { log: false, techniques: false, battleStart: false, startEnergyRatio: 0 });
    const module = findEnvironmentModule(b)!;
    const maxEnergy = b.defs[0].maxEnergy;
    const enemy = b.defs.findIndex((def) => def.side === 'enemy');

    // A faster enemy must not consume the one-time trigger.
    b.ctx.emit({ type: 'turnStart', unit: enemy, extra: false });
    expect(b.st.units[0].energy).toBe(0);
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(maxEnergy * 0.25, 9);
    b.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(maxEnergy * 0.25, 9);

    const hit = emptyHitMods();
    module.modifyHit?.(b.ctx, 0, hit, 2, { kind: 'ult', element: 'Wind', scaling: { ATK: 1 } });
    expect(hit.dmgBoost).toBeCloseTo(0.4, 9);
  });

  it('grants Supreme Joy Punchlines once per character ultimate and applies Anvil Tactics', () => {
    const b = createSimulation(peak([
      { name: '无上喜悦', desc: '我方角色施放终结技时获得30个笑点，该效果每位角色只触发1次。' },
      { name: '锤砧战术', desc: '获得除自身外友方目标施加的护盾或治疗后，自身受到的伤害降低25%，同时全属性抗性穿透提高20%，持续2回合。' },
    ], ['1102', '1101']), { log: false, techniques: false, battleStart: false });

    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.st.punchlines).toBe(30);

    b.ctx.emit({ type: 'heal', source: 1, target: 0, amount: 100 });
    expect(b.ctx.status(0, 'scenario:anvilTactics')?.remaining).toBe(2);
    expect(getStats(b, 0).DMG_REDUCTION).toBeCloseTo(0.25, 9);
    expect(getStats(b, 0).RES_PEN).toBeCloseTo(0.2, 9);
  });

  it('moves MoC #1037 Dark Echo into the Memory of Chaos module and needs the stage row for the volley damage', () => {
    const effect = {
      name: '漆黑残响',
      desc: '我方全体目标造成的普攻伤害提高50%，我方角色施放普攻后为【记忆紊流】增加1段攻击段数，最多增加15段。每个轮开始时，【记忆紊流】的每段攻击对随机敌方目标造成1次真实伤害。',
    };
    const b = createSimulation({
      team: [{ characterId: '1102', technique: false }],
      enemies: [{ enemyId: ENEMY_ID, level: 85 }],
      scenario: { mode: 'moc', effects: [effect] },
    }, { log: false, techniques: false, battleStart: false });

    expect(findEnvironmentModule(b)).toBeUndefined();
    const module = b.mods[0].find((candidate) => candidate.id === 'scenario:moc')!;
    const basic = emptyHitMods();
    module.modifyHit?.(b.ctx, 0, basic, 1, { kind: 'basic', element: 'Quantum', scaling: { ATK: 1 } });
    expect(basic.dmgBoost).toBeCloseTo(0.5, 9);
    const skill = emptyHitMods();
    module.modifyHit?.(b.ctx, 0, skill, 1, { kind: 'skill', element: 'Quantum', scaling: { ATK: 1 } });
    expect(skill.dmgBoost).toBe(0);
    // Without a stage selection the per-segment ratios are not available: partial, and never guessed.
    expect(getScenarioEffectSupport(effect).status).toBe('partial');
    expect(getScenarioEffectSupport(effect, { mode: 'moc', seasonId: 1037, stageId: 5612 }).status).toBe('full');
  });

  it('grants 5 Punchlines for each ally ultimate under MoC #1036 Natural Selection', () => {
    const effect = {
      name: '物竞天择',
      desc: '我方目标施放终结技时获得5个笑点。每个轮开始时，使阿哈立即获得1个固定计入20笑点的额外回合，该回合不消耗笑点。',
    };
    const b = createSimulation({
      team: [{ characterId: '1102', technique: false }, { characterId: '1101', technique: false }],
      enemies: [{ enemyId: ENEMY_ID, level: 85 }],
      scenario: { mode: 'moc', effects: [effect] },
    }, { log: false, techniques: false, battleStart: false });

    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'ult', unit: 1, targets: [] });
    expect(b.st.punchlines).toBe(15);
    expect(getScenarioEffectSupport(effect).status).toBe('full');
  });

  it('grants 捧腹大笑 10 Punchlines at every Aha Instant start (no per-battle limit)', () => {
    const b = createSimulation(peak([
      { name: '捧腹大笑', desc: '我方全体目标欢愉度提高50%，阿哈时刻开始时，我方额外获得10个笑点。' },
    ]), { log: false, techniques: false, battleStart: false });
    b.ctx.emit({ type: 'ahaInstantStart', punchlines: 0, extra: false });
    expect(b.st.punchlines).toBe(10);
    b.st.punchlines = 0;
    b.ctx.emit({ type: 'ahaInstantStart', punchlines: 0, extra: false });
    expect(b.st.punchlines).toBe(10);
  });

  it('percentage Energy effects skip non-Energy meters: Final Kiss leaves 銀狼LV.999 隱藏分 untouched', () => {
    const b = createSimulation(peak([
      { name: '终结之吻', desc: '我方任意目标回合开始时，我方全体目标固定恢复25%能量，全场仅触发1次。我方全体目标造成的战技和终结技伤害提高40%。' },
    ], ['1102', '1506']), { log: false, techniques: false, battleStart: false, startEnergyRatio: 0 });
    expect(b.defs[1].kit.meterLabel).toBe('隱藏分');
    const before = b.st.units[1].energy;
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy * 0.25, 9);
    expect(b.st.units[1].energy).toBe(before);
  });

  it('reports unknown effects as unmodeled rather than guessing from their descriptions', () => {
    expect(getScenarioEffectSupport({ name: '完全未知', desc: '造成伤害提高999%。' }).status).toBe('none');
    expect(getScenarioEffectSupport({ name: '清扫时间', desc: '普攻提高。' }).status).toBe('none');
  });

  it('出奇制胜 counts characters and active memosprites, excluding non-memosprite summons and off-field units', () => {
    const effect = { name: '出奇制胜', desc: '当前在场的我方目标数量不等于4时，我方全体造成的伤害提高60%。' };
    // A four-character team with Jing Yuan's Lightning-Lord still has four targets on the field.
    const withSummon = createSimulation(peak([effect], ['1102', '1101', '1103', '1204']), { log: false, techniques: false, battleStart: false });
    const lord = withSummon.defs.findIndex((def) => def.side === 'ally' && def.summon && !def.memosprite);
    expect(lord).toBeGreaterThanOrEqual(0);
    expect(withSummon.ctx.alive(lord)).toBe(true);
    const plainFour = createSimulation(peak([effect], ['1102', '1101', '1103', '1104']), { log: false, techniques: false, battleStart: false });
    expect(getStats(withSummon, 0).DMG_P ?? 0).toBeCloseTo(getStats(plainFour, 0).DMG_P ?? 0, 9);
    // A three-character team with Cyrene's off-field Demiurge still counts as three and keeps +60%.
    const plainThree = createSimulation(peak([effect], ['1415', '1102', '1101']), { log: false, techniques: false, battleStart: false });
    const withDemiurge = createSimulation(peak([effect], ['1415', '1102', '1101']), { log: false, techniques: false, battleStart: false });
    const demiurge = withDemiurge.defs.findIndex((def) => def.kit.id === 'cyrene-demiurge');
    expect(demiurge).toBeGreaterThanOrEqual(0);
    expect(withDemiurge.ctx.summonMemosprite(demiurge)).toBe(true);
    expect(withDemiurge.ctx.isOffField(demiurge)).toBe(true);
    expect(getStats(withDemiurge, 1).DMG_P ?? 0).toBeCloseTo(getStats(plainThree, 1).DMG_P ?? 0, 9);
    expect(getStats(withDemiurge, 1).DMG_P ?? 0).toBeGreaterThanOrEqual(0.6 - 1e-9);
  });
});
