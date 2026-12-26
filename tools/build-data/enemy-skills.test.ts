import { describe, expect, it } from 'vitest';
import { buildEnemySkillsDatabase } from './enemy-skills.ts';

describe('buildEnemySkillsDatabase', () => {
  it('respects an explicitly empty selected enemy subset', () => {
    const result = buildEnemySkillsDatabase({
      revision: 'test',
      monsterConfig: [{ MonsterID: 1, SkillList: [10] }],
      monsterSkillConfig: [{ SkillID: 10, DamageType: 'Ice', AttackType: 'Normal' }],
      selectedEnemyIds: [],
    });
    expect(result.enemies).toEqual({});
  });

  it('normalizes real array-root ExcelOutput tables and links skill sequence hash values', () => {
    const result = buildEnemySkillsDatabase({
      revision: '0123456789abcdef0123456789abcdef01234567',
      monsterConfig: [
        {
          MonsterID: 9001,
          MonsterName: { Hash: 1 },
          MonsterTemplateID: 990,
          SkillList: [9101, 9102],
          SummonIDList: [9002],
        },
      ],
      monsterTemplateConfig: [
        {
          MonsterTemplateID: 990,
          AIPath: 'Config/ConfigAI/Boss_AI.json',
          AISkillSequence: [{ OPAQUE_HASH_A: 9101 }, { OPAQUE_HASH_B: 9102 }],
          MonsterStrategy: [3],
        },
      ],
      monsterSkillConfig: [
        {
          SkillID: 9101,
          SkillName: { Hash: 2 },
          SkillTag: { Hash: 3 },
          SkillDesc: { Hash: 4 },
          AttackType: 'Normal',
          DamageType: 'Ice',
          ParamList: [{ Value: 2.25 }],
          PhaseList: [1, 2],
          SPHitBase: { Value: 10 },
          ModifierList: [{ ModifierName: 'TestModifier', Duration: 2 }],
          AI_CD: 1,
          AI_ICD: 2,
          SkillTriggerKey: 'Skill01',
        },
        {
          SkillID: 9102,
          SkillName: { Hash: 5 },
          SkillTag: { Hash: 3 },
          SkillDesc: { Hash: 4 },
          AttackType: 'Normal',
          DamageType: 'Ice',
          ParamList: [{ Value: 1.75 }],
          PhaseList: [1],
          SkillTriggerKey: 'Skill02',
        },
      ],
      textMapCHS: {
        '1': '测试首领',
        '2': '冰霜斩击',
        '3': '单攻',
        '4': '对指定目标造成冰属性伤害。',
        '5': '冰霜重击',
      },
      aiConfigs: { 'Config/ConfigAI/Boss_AI.json': { Sequence: ['Skill01', 'Skill02'] } },
    });

    expect(result.enemies['9001'].name).toBe('测试首领');
    expect(result.enemies['9001'].summonIds).toEqual(['9002']);
    expect(result.enemies['9001'].aiPath).toBe('Config/ConfigAI/Boss_AI.json');
    expect(result.enemies['9001'].aiSkillSequence).toEqual([{ OPAQUE_HASH_A: 9101 }, { OPAQUE_HASH_B: 9102 }]);
    expect(result.enemies['9001'].sequenceSkillIds).toEqual(['9101', '9102']);
    expect(result.enemies['9001'].skills[0].directMultiplierCandidate).toBe(2.25);
    expect(result.enemies['9001'].skills[0].phaseList).toEqual([1, 2]);
    expect(result.enemies['9001'].skills[0].spHitBase).toBe(10);
    expect(result.enemies['9001'].skills[0].modifierList).toEqual([{ ModifierName: 'TestModifier', Duration: 2 }]);
    expect(result.aiProfiles['Config/ConfigAI/Boss_AI.json']).toEqual({ Sequence: ['Skill01', 'Skill02'] });
  });

  it('does not guess damage multipliers from multi-parameter or passive rows', () => {
    const result = buildEnemySkillsDatabase({
      revision: 'test',
      monsterConfig: { '1': { MonsterID: 1, SkillList: [10, 11] } },
      monsterSkillConfig: {
        '10': { SkillID: 10, SkillName: { Hash: 1 }, SkillTag: { Hash: 2 }, SkillDesc: { Hash: 3 }, AttackType: 'Normal', DamageType: 'Wind', ParamList: [{ Value: 3 }, { Value: 0.5 }] },
        '11': { SkillID: 11, SkillName: { Hash: 4 }, SkillTag: { Hash: 5 }, SkillDesc: { Hash: 6 }, AttackType: 'Passive', DamageType: 'Wind', ParamList: [{ Value: 1 }] },
      },
      textMapCHS: {
        '1': '多段技能', '2': '扩散', '3': '造成风属性伤害',
        '4': '天赋', '5': '天赋', '6': '被动效果',
      },
    });
    expect(result.enemies['1'].skills[0].directMultiplierCandidate).toBeNull();
    expect(result.enemies['1'].skills[1].directMultiplierCandidate).toBeNull();
  });

  it('summarizes ConfigAI decisions and identifies native sequenced-skill execution', () => {
    const result = buildEnemySkillsDatabase({
      revision: 'test',
      monsterConfig: [{ MonsterID: 1, MonsterTemplateID: 2, SkillList: [10] }],
      monsterTemplateConfig: [{ MonsterTemplateID: 2, AIPath: 'Config/ConfigAI/Test.json', AISkillSequence: [{ OPAQUE_HASH: 10 }] }],
      monsterSkillConfig: [{ SkillID: 10, SkillName: { Hash: 1 }, SkillTag: { Hash: 2 }, SkillDesc: { Hash: 3 }, AttackType: 'Normal', DamageType: 'Ice' }],
      textMapCHS: { '1': '测试技能', '2': '单攻', '3': '造成冰属性伤害' },
      aiConfigs: {
        'Config/ConfigAI/Test.json': {
          DecisionList: [{
            DecisionName: 'UseSequenceSkill',
            Weight: { Value: 1 },
            RootTask: { '$type': 'RPG.GameCore.SequenceConfig', TaskList: [{ '$type': 'RPG.GameCore.UseSequencedSkill' }] },
            ConsiderAxisList: [{ '$type': 'RPG.GameCore.ChoseSequencedSkillAxis', CheckScore: { Value: 1 } }],
          }],
        },
      },
    });
    const enemy = result.enemies['1'];
    expect(enemy.sequenceSkillIds).toEqual(['10']);
    expect(enemy.aiDecisions[0].sequenceBased).toBe(true);
    expect(enemy.aiDecisions[0].taskTypes).toContain('UseSequencedSkill');
    expect(enemy.aiDecisions[0].axes[0].type).toBe('ChoseSequencedSkillAxis');
  });

  it('extracts skill tasks, selectors, weights and cooldown axes', () => {
    const result = buildEnemySkillsDatabase({
      revision: 'test',
      monsterConfig: { '1': { MonsterID: 1, MonsterTemplateID: 2, SkillList: [10] } },
      monsterTemplateConfig: { '2': { AIPath: 'Config/ConfigAI/Test.json' } },
      monsterSkillConfig: { '10': { SkillID: 10, SkillName: { Hash: 1 }, SkillTag: { Hash: 2 }, SkillDesc: { Hash: 3 }, AttackType: 'Normal', DamageType: 'Ice' } },
      textMapCHS: { '1': '测试技能', '2': '单攻', '3': '造成冰属性伤害' },
      aiConfigs: {
        'Config/ConfigAI/Test.json': {
          DecisionList: [{
            DecisionName: 'UseSkill01',
            Weight: { Value: 0.8 },
            RootTask: { '$type': 'RPG.GameCore.SequenceConfig', TaskList: [
              { '$type': 'RPG.GameCore.SelectAISkillTarget', SkillName: 'Skill01', Selector: { '$type': 'RPG.GameCore.AIModifierNameSelector' } },
              { '$type': 'RPG.GameCore.UseSkill', SkillName: 'Skill01' },
            ] },
            ConsiderAxisList: [{ '$type': 'RPG.GameCore.CheckSkillUsabilityAxis', SkillName: 'Skill01', InitialCD: 1, CD: 2, CheckScore: { Value: 0.1 } }],
          }],
        },
      },
    });
    const decision = result.enemies['1'].aiDecisions[0];
    expect(decision.decisionName).toBe('UseSkill01');
    expect(decision.weight).toBe(0.8);
    expect(decision.skillNames).toEqual(['Skill01']);
    expect(decision.taskTypes).toContain('UseSkill');
    expect(decision.targetSelectors).toContain('AIModifierNameSelector');
    expect(decision.axes[0]).toMatchObject({ type: 'CheckSkillUsabilityAxis', initialCd: 1, cd: 2, checkScore: 0.1 });
  });
});
