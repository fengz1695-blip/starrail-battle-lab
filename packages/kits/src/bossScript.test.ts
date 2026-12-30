import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver } from '../../engine/src/index.ts';
import { loadAllEnemyData, loadScenarioCatalog, type EnemySkillSetData } from '../../data/src/index.ts';
import { loadAllEnemySkillData } from '../../data/src/enemySkills-loader.ts';
import { loadAllCharacterKits } from './registry.ts';
import { BOSS_SCRIPT_IDS, auditBossScriptAI, bossScriptAiAudit, bossScriptFor, bossScriptReport, bossScriptStatus, buildEnemyUnit, createSimulation, verifyBossScript, type BossScript } from './index.ts';
import { getEnemySkillSet } from '../../data/src/index.ts';

/**
 * Behaviour scripts of endgame bosses: every script is checked against the crawled skill records,
 * and the kit casts what the script says — the right targets, multipliers and follow-ups.
 */

const team = ['1102', '1101', '1103', '1104'].map((characterId) => ({ characterId, technique: false }));
const IDLE = { log: true, techniques: false, battleStart: false, startEnergyRatio: 0 } as const;

beforeAll(async () => {
  await Promise.all([loadAllEnemySkillData(), loadAllEnemyData(), loadScenarioCatalog()]);
  await loadAllCharacterKits();
});

type Battle = ReturnType<typeof createSimulation>;
// maxAv bounds the battle: a boss whose script does not kill the party must still end in a 'limit' result.
const battleWith = (enemyId: string): Battle => createSimulation({ team, enemies: [{ enemyId, level: 80, atkMult: 0.02 }], scenario: { mode: 'peak' } }, { ...IDLE, seed: 1, maxAv: 400 });
/** The same battle with a smaller party, for skills that share a total among the targets. */
const battleWithTeam = (enemyId: string, members: readonly string[]): Battle => createSimulation({ team: members.map((characterId) => ({ characterId, technique: false })), enemies: [{ enemyId, level: 80, atkMult: 0.02 }], scenario: { mode: 'peak' } }, { ...IDLE, seed: 1, maxAv: 400 });
const enemyOf = (b: Battle, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));
/** The script's own state on a scripted enemy (the kit's module state). */
const scriptState = (b: Battle, enemy: number): { step: number; charged?: string; forced?: string } => b.ctx.unit(enemy).mods[0] as { step: number; charged?: string; forced?: string };
interface Recorded {
  targets: number[];
  specs: { atk?: number; toughness: number; name?: string }[];
}

/** Makes `key` the enemy's next skill and casts it, recording every attack the cast makes. */
function castRecording(b: Battle, enemy: number, key: string): Recorded[] {
  const rotation = bossScriptFor(b.defs[enemy].key.split(':')[1])!.rotation[1];
  const index = rotation.indexOf(key);
  if (index >= 0) scriptState(b, enemy).step = index;
  else scriptState(b, enemy).charged = key;
  const attacks: Recorded[] = [];
  const ctx = b.ctx as { attack: typeof b.ctx.attack };
  const original = ctx.attack;
  ctx.attack = (src, targets, specs, ...rest) => {
    const list = Array.isArray(targets) ? targets : [targets];
    attacks.push({ targets: list, specs: (Array.isArray(specs) ? specs : [specs]).map((spec) => ({ atk: spec.scaling?.ATK, toughness: spec.toughness ?? 0, name: spec.name })) });
    return original(src, targets, specs, ...rest);
  };
  try {
    b.defs[enemy].kit.abilities[`s_${key}`].use(b.ctx, enemy, []);
  } finally {
    ctx.attack = original;
  }
  return attacks;
}

describe('boss behaviour scripts', () => {
  it('every script matches the crawled skill records', () => {
    const report = bossScriptReport();
    expect(report.length).toBeGreaterThanOrEqual(BOSS_SCRIPT_IDS.length);
    expect(report.filter((row) => row.state !== 'scripted').map((row) => `${row.id}: ${row.problems.join('；')}`)).toEqual([]);
    expect(new Set(BOSS_SCRIPT_IDS).size).toBe(BOSS_SCRIPT_IDS.length);
    for (const id of BOSS_SCRIPT_IDS) expect(bossScriptStatus(id).state, id).toBe('scripted');
  });

  it('reports a script whose parameters drifted from the data', () => {
    const script = bossScriptFor('5013010')!;
    const drifted: BossScript = { ...script, skills: { ...script.skills, Skill01: { ...script.skills.Skill01, params: [2.9] } } };
    expect(verifyBossScript(drifted, getEnemySkillSet('5013010'))).toEqual(['Skill01：腳本參數 [2.9] 與資料 ParamList [2.8] 不符']);
    const broken: BossScript = { ...script, rotation: { 1: ['Skill09'] } };
    expect(verifyBossScript(broken, getEnemySkillSet('5013010'))).toEqual(['階段 1的行動序列引用了未定義的技能 Skill09']);
    const lotusScript = bossScriptFor('801502204')!;
    const lotusSummon = lotusScript.skills.Skill08;
    if (lotusSummon.kind !== 'summon') throw new Error('Skill08 should be a summon command');
    const driftedSummon: BossScript = {
      ...lotusScript,
      skills: { ...lotusScript.skills, Skill08: { ...lotusSummon, summonIds: ['8012204', '9999999'] } },
    };
    expect(verifyBossScript(driftedSummon, getEnemySkillSet('801502204'))).toContain(
      'Skill08：腳本召喚 ID [8012204, 9999999] 與原始 summonIds [8012204, 8012214] 不符',
    );
    expect(bossScriptStatus('1002011').state).toBe('none');
  });

  it('audits source AI decisions and verifies each recorded cycle against the executable rotation', () => {
    const source = {
      id: 'audit-fixture',
      skills: [
        { id: 'audit-fixture-01', name: 'Attack', triggerKey: 'Skill01' },
        { id: 'audit-fixture-02', name: 'Blast', triggerKey: 'Skill02' },
      ],
      aiProfileStatus: 'matched',
      aiSkillLinkStatus: 'complete',
      aiDecisions: [{
        decisionName: 'fixture decision',
        weight: 99,
        skillNames: ['Attack', 'Missing'],
        taskTypes: [],
        targetSelectors: [],
        axes: [],
        sequenceBased: true,
      }],
      sequenceSkillIds: ['audit-fixture-01', 'audit-fixture-02'],
      aiSkillCycles: [{ phase: 1, skills: ['Skill01', 'Skill02'], transitions: [], loop: true }],
    } as unknown as EnemySkillSetData;
    const script: BossScript = {
      ...bossScriptFor('5013010')!,
      rotationSource: 'aiCycle',
      rotation: { 1: ['Skill01', 'Skill02'] },
    };
    const audit = auditBossScriptAI(script, source);
    expect(audit.decisionCount).toBe(1);
    expect(audit.decisionSkillNames).toEqual(['Attack', 'Missing']);
    expect(audit.unmatchedDecisionSkillNames).toEqual(['Missing']);
    expect(audit.sequenceSkillIds).toEqual(['audit-fixture-01', 'audit-fixture-02']);
    expect(audit.sequenceSkills).toEqual(['Skill01', 'Skill02']);
    expect(audit.sequenceBasedDecisionCount).toBe(1);
    expect(audit.cycles).toEqual([{
      phase: 1,
      sourceSkills: ['Skill01', 'Skill02'],
      scriptedSkills: ['Skill01', 'Skill02'],
      matchesScript: true,
      missingFromScript: [],
      missingFromCycle: [],
      loop: true,
    }]);
    expect(audit.warnings).toContain('有 1 個決策技能名稱無法對應技能記錄');
    // A decision weight is reported nowhere as a probability or execution chance.
  });

  it('exposes raw decision axes and flags phase-ineligible rotation and charge follow-up skills', () => {
    const source = {
      id: 'phase-audit-fixture',
      skills: [
        { id: 'phase-skill-02', name: 'Phase Two', triggerKey: 'Skill02', phaseList: [2] },
        { id: 'phase-skill-03', name: 'Charge', triggerKey: 'Skill03', phaseList: [1] },
        { id: 'phase-skill-04', name: 'Charged Attack', triggerKey: 'Skill04', phaseList: [2] },
      ],
      sequenceSkillIds: [],
      aiProfileStatus: 'matched',
      aiSkillLinkStatus: 'complete',
      aiDecisions: [{
        decisionName: 'Conditional fixture',
        weight: 100,
        skillNames: ['Phase Two', 'Charge'],
        taskTypes: ['UseSkill'],
        targetSelectors: [],
        axes: [{ type: 'HasStatusAxis', skillName: 'Skill03', initialCd: 2, cd: 1, checkScore: 3, successScore: 7 }],
        sequenceBased: false,
      }],
      aiSkillCycles: [],
    } as unknown as EnemySkillSetData;
    const script: BossScript = {
      ...bossScriptFor('5013010')!,
      rotationSource: 'inferred',
      rotation: { 1: ['Skill02', 'Skill03'] },
    };
    const audit = auditBossScriptAI(script, source);
    expect(audit.decisionAxes).toEqual([{
      decisionName: 'Conditional fixture',
      weight: 100,
      type: 'HasStatusAxis',
      skillName: 'Skill03',
      initialCd: 2,
      cd: 1,
      checkScore: 3,
      successScore: 7,
    }]);
    expect(audit.phaseMismatches).toEqual([
      { phase: 1, skillKey: 'Skill02', role: 'rotation', rawPhases: [2] },
      { phase: 1, skillKey: 'Skill04', role: 'charge-follow-up', rawPhases: [2] },
    ]);
    expect(audit.warnings).toContain('階段 1 的rotation 技能 Skill02 不適用於原始 PhaseList [2]');
    expect(audit.warnings).toContain('階段 1 的蓄力後續技能 Skill04 不適用於原始 PhaseList [2]');
  });

  it('flags a source AI cycle that diverges from the scripted rotation', () => {
    const source = {
      id: 'audit-fixture',
      skills: [{ id: 'audit-fixture-01', name: 'Attack', triggerKey: 'Skill01' }, { id: 'audit-fixture-02', name: 'Blast', triggerKey: 'Skill02' }],
      sequenceSkillIds: [],
      aiProfileStatus: 'matched',
      aiSkillLinkStatus: 'complete',
      aiDecisions: [],
      aiSkillCycles: [{ phase: 1, skills: ['Skill02', 'Skill01'], transitions: [], loop: true }],
    } as unknown as EnemySkillSetData;
    const script: BossScript = { ...bossScriptFor('5013010')!, rotationSource: 'aiCycle', rotation: { 1: ['Skill01', 'Skill02'] } };
    const audit = auditBossScriptAI(script, source);
    expect(audit.cycles[0].matchesScript).toBe(false);
    expect(audit.warnings).toContain('階段 1 的原始 AI 循環與腳本 rotation 不一致');
  });

  it('returns an AI audit row for every scripted enemy after source data is loaded', () => {
    const audit = bossScriptAiAudit();
    expect(audit).toHaveLength(BOSS_SCRIPT_IDS.length);
    expect(audit.map((row) => row.id)).toEqual(BOSS_SCRIPT_IDS);
    expect(audit.some((row) => row.warnings.some((warning) => warning.includes('AI Profile 狀態')))).toBe(true);
  });

  it('a scripted enemy gets the script kit; any other enemy keeps the generic AI', () => {
    expect(buildEnemyUnit({ enemyId: '5013010' }, 4).kit.id).toBe('enemy-script');
    expect(buildEnemyUnit({ enemyId: '1002011' }, 4).kit.id).not.toBe('enemy-script');
  });


  it('Fengrao Lotus Skill01 drains the source-defined five ordinary Energy from its selected target', () => {
    const b = battleWithTeam('8012204', ['1102']);
    const lotus = enemyOf(b, '8012204');
    const ally = b.defs.findIndex((def) => def.side === 'ally');
    expect(ally).toBeGreaterThanOrEqual(0);
    b.st.units[ally]!.energy = 50;
    b.defs[lotus].kit.abilities['lotus-cooperate']!.use(b.ctx, lotus, []);
    expect(b.st.units[ally]!.energy).toBe(45);
  });

  it('Lotus dedicated kits expose only cooperation and wait abilities without inventing attacks', () => {
    for (const id of ['8012204', '8012214']) {
      const b = battleWith(id);
      const lotus = enemyOf(b, id);
      const attacks: { kind: string }[] = [];
      const ctx = b.ctx as { attack: typeof b.ctx.attack };
      const original = ctx.attack;
      ctx.attack = (src, targets, specs, kind, name) => {
        attacks.push({ kind });
        return original(src, targets, specs, kind, name);
      };
      try {
        expect(Object.keys(b.defs[lotus].kit.abilities).sort()).toEqual(['lotus-cooperate', 'lotus-wait']);
        b.defs[lotus].kit.abilities['lotus-wait']!.use(b.ctx, lotus, []);
      } finally {
        ctx.attack = original;
      }
      expect(attacks, `${id} wait ability`).toEqual([]);
    }
  });

  it('摇滚狂徒: sweeps three allies from each edge, charges, then lands 摇滚时刻 on everyone', () => {
    const b = battleWith('5013010');
    const enemy = enemyOf(b, '5013010');
    const left = castRecording(b, enemy, 'Skill01');
    expect(left).toHaveLength(1);
    expect([...left[0].targets].sort()).toEqual([0, 1, 2]);
    expect(left[0].specs.every((spec) => spec.atk === 2.8 && spec.toughness === 10)).toBe(true);
    const right = castRecording(b, enemy, 'Skill02');
    expect([...right[0].targets].sort()).toEqual([1, 2, 3]);
    expect(right[0].targets[0]).toBe(3);

    expect(castRecording(b, enemy, 'Skill03')).toEqual([]);
    expect(b.ctx.status(enemy, 'enemy:script:charge')?.name).toContain('演出彩排');
    expect(scriptState(b, enemy).charged).toBe('Skill04');
    expect(b.defs[enemy].kit.decide!(b.ctx, enemy).ability).toBe('s_Skill04');
    const ult = castRecording(b, enemy, 'Skill04');
    expect(ult[0].targets).toHaveLength(4);
    expect(ult[0].specs[0]).toMatchObject({ atk: 5, toughness: 20 });
    expect(b.ctx.status(enemy, 'enemy:script:charge')).toBeUndefined();
    expect(scriptState(b, enemy).charged).toBeUndefined();
  });

  it('破晓战队•苍翼: the flying wheel hits its target for 6× and the neighbours for 3×', () => {
    const b = battleWith('5013040');
    const enemy = enemyOf(b, '5013040');
    const wheel = castRecording(b, enemy, 'Skill02');
    // Two calls (main target, then neighbours); the engine coalesces them into one afterAttack frame.
    expect(wheel).toHaveLength(2);
    expect(wheel[0].targets).toHaveLength(1);
    expect(wheel[0].specs).toHaveLength(1);
    expect(wheel[0].specs[0].atk).toBe(6);
    expect(wheel[1].targets.length).toBeGreaterThanOrEqual(1);
    expect(wheel[1].targets.length).toBeLessThanOrEqual(2);
    expect(wheel[1].specs).toHaveLength(1);
    expect(wheel[1].specs[0].atk).toBe(3);
  });

  it('黑日狮鹫: 黑光透射 hits each ally exactly once at 3×', () => {
    const b = battleWith('4033030');
    const enemy = enemyOf(b, '4033030');
    const before = b.st.log.length;
    const splash = castRecording(b, enemy, 'Skill01');
    expect(splash).toHaveLength(1);
    expect(splash[0].targets).toHaveLength(4);
    expect(splash[0].specs).toHaveLength(1);
    expect(splash[0].specs[0].atk).toBe(3);
    const hits = b.st.log.slice(before).filter((entry) => entry.kind === 'hit' && (entry.data as { name?: string } | undefined)?.name === '黑光透射');
    expect(hits).toHaveLength(4);
    const atk = b.ctx.stats(enemy).ATK!;
    for (const h of hits) expect((h.data as { base: number }).base).toBeCloseTo(atk * 3, 4);
  });

  it('波涛夫人: the AoE lowers DEF and all-type RES of everyone for two turns', () => {
    const b = battleWith('4053010');
    const enemy = enemyOf(b, '4053010');
    const splash = castRecording(b, enemy, 'Skill02');
    expect(splash[0].targets).toHaveLength(4);
    expect(splash[0].specs[0].atk).toBe(2);
    // Two debuffs are rolled against every ally's Effect RES: each one that lands lasts two turns.
    const attempts = b.st.log.filter((entry) => /防禦力降低|全屬性抗性降低/.test(entry.text));
    expect(attempts.length).toBeGreaterThanOrEqual(8);
    let landed = 0;
    for (let ally = 0; ally < 4; ally++) {
      const def = b.ctx.status(ally, 'enemy:madam:def-down');
      const res = b.ctx.status(ally, 'enemy:madam:res-down');
      if (def) {
        landed++;
        expect(def.remaining).toBe(2);
        expect(def.stats?.DEF_P).toBeCloseTo(-0.15, 9);
      }
      if (res) {
        landed++;
        expect(res.remaining).toBe(2);
        expect(res.stats?.VULN).toBeCloseTo(0.15, 9);
      }
    }
    expect(landed).toBeGreaterThan(0);
    // The variant used by Pure Fiction runs the same script.
    const variant = battleWith('405301002');
    expect(variant.defs[enemyOf(variant, '405301002')].kit.id).toBe('enemy-script');
  });

  it('承露天人: three single-target hits and a charge-up whose follow-up is left unmodelled, visibly', () => {
    const b = battleWith('2023030');
    const enemy = enemyOf(b, '2023030');
    const bounce = castRecording(b, enemy, 'Skill01');
    expect(bounce).toHaveLength(3);
    expect(bounce.flatMap((hit) => hit.targets)).toHaveLength(3);
    expect(bounce.every((hit) => hit.targets.length === 1)).toBe(true);
    expect(bounce.every((hit) => hit.specs.every((spec) => spec.atk === 1 && spec.toughness === 5))).toBe(true);
    const hitsBefore = b.st.log.length;
    castRecording(b, enemy, 'Skill04');
    scriptState(b, enemy).charged = 'Skill05';
    b.defs[enemy].kit.abilities.s_Skill05.use(b.ctx, enemy, []);
    expect(b.st.log.slice(hitsBefore).some((entry) => entry.text.includes('未建模') && entry.text.includes('噬命'))).toBe(true);
  });

  it('every scripted boss plays a whole battle on its script', () => {
    for (const id of BOSS_SCRIPT_IDS) {
      const b = battleWith(id);
      const enemy = enemyOf(b, id);
      expect(b.defs[enemy].kit.id, id).toBe('enemy-script');
      const driver = autoDriver();
      for (let n = 0; n < 3000; n++) if (advance(b, driver).kind === 'done') break;
      expect(b.st.outcome, id).toBeDefined();
      expect(b.st.log.some((entry) => entry.kind === 'action' && entry.unit === enemy), id).toBe(true);
    }
  }, 120_000);

  it('runs the rotation in order through real turns', () => {
    const b = battleWith('4053020');
    const driver = autoDriver();
    for (let n = 0; n < 3000; n++) if (advance(b, driver).kind === 'done') break;
    const enemy = enemyOf(b, '4053020');
    const casts = b.st.log.filter((entry) => entry.kind === 'action' && entry.unit === enemy).map((entry) => (entry.text.match(/【([^】]+)】/) ?? ['', ''])[1]);
    expect(casts.slice(0, 4)).toEqual(['唾弃深渊的黑', '啼哭落在岸上', '雨自初生便落坠', '唾弃深渊的黑']);
    expect(b.defs[enemy].kit.id).toBe('enemy-script');
  });

  it('set B — 天谴先锋: sweeps from both edges, then charges into the split 沉溺 (12× shared by everyone)', () => {
    const b = battleWith('4013010');
    const enemy = enemyOf(b, '4013010');
    const left = castRecording(b, enemy, 'Skill01');
    expect(left).toHaveLength(1);
    expect([...left[0].targets].sort()).toEqual([0, 1, 2]);
    expect(left[0].specs.every((spec) => spec.atk === 2.8 && spec.toughness === 10)).toBe(true);
    const right = castRecording(b, enemy, 'Skill02');
    expect([...right[0].targets].sort()).toEqual([1, 2, 3]);
    expect(right[0].specs.every((spec) => spec.atk === 2.8 && spec.toughness === 10)).toBe(true);
    expect(castRecording(b, enemy, 'Skill03')).toEqual([]);
    expect(scriptState(b, enemy).charged).toBe('Skill04');
    const drown = castRecording(b, enemy, 'Skill04');
    expect(scriptState(b, enemy).charged).toBeUndefined();
    expect(drown).toHaveLength(1);
    expect(drown[0].targets).toHaveLength(4);
    expect(drown[0].specs.every((spec) => spec.atk === 3 && spec.toughness === 20)).toBe(true);
    // The same total is shared by fewer targets once allies have fallen.
    const pair = battleWithTeam('4013010', ['1102', '1101']);
    const pairDrown = castRecording(pair, enemyOf(pair, '4013010'), 'Skill04');
    expect(pairDrown[0].targets).toHaveLength(2);
    expect(pairDrown[0].specs.every((spec) => spec.atk === 6 && spec.toughness === 20)).toBe(true);
  });

  it('set B — 吞神子嗣: 暴食祭 hits for 2× and may lower DEF by 20% for 1 turn; 群兽的飨宴 is a 2.4× AoE', () => {
    const b = battleWith('5023020');
    const enemy = enemyOf(b, '5023020');
    const bite = castRecording(b, enemy, 'Skill01');
    expect(bite).toHaveLength(1);
    expect(bite[0].specs[0]).toMatchObject({ atk: 2, toughness: 10 });
    let landed = 0;
    for (let ally = 0; ally < 4; ally++) {
      const st = b.ctx.status(ally, 'enemy:glutton:def-down');
      if (!st) continue;
      landed++;
      expect(st.remaining).toBe(1);
      expect(st.stats?.DEF_P).toBeCloseTo(-0.2, 9);
    }
    expect(landed).toBeGreaterThan(0);
    const feast = castRecording(b, enemy, 'Skill04');
    expect(feast[0].targets).toHaveLength(4);
    expect(feast[0].specs.every((spec) => spec.atk === 2.4 && spec.toughness === 5)).toBe(true);
    const before = b.st.log.length;
    castRecording(b, enemy, 'Skill02');
    expect(b.st.log.slice(before).some((entry) => entry.text.includes('未建模'))).toBe(true);
  });

  it('set B — 乐变化天人: 欢乐笑语 bounces four 3× hits (Toughness 5 each), then 笑蕾 charges into 极乐螺旋 (5× AoE)', () => {
    const b = battleWith('5023010');
    const enemy = enemyOf(b, '5023010');
    const joke = castRecording(b, enemy, 'Skill02');
    expect(joke).toHaveLength(4);
    expect(joke.every((hit) => hit.targets.length === 1)).toBe(true);
    expect(joke.every((hit) => hit.specs.every((spec) => spec.atk === 3 && spec.toughness === 5))).toBe(true);
    expect(castRecording(b, enemy, 'Skill03')).toEqual([]);
    expect(scriptState(b, enemy).charged).toBe('Skill04');
    const spiral = castRecording(b, enemy, 'Skill04');
    expect(spiral[0].targets).toHaveLength(4);
    expect(spiral[0].specs.every((spec) => spec.atk === 5 && spec.toughness === 10)).toBe(true);
    // 樂變化天人•始／•終 run their own numbers through the same shape.
    const first = battleWith('5023011');
    const firstEnemy = enemyOf(first, '5023011');
    expect(castRecording(first, firstEnemy, 'Skill01')[0].specs[0].atk).toBe(3);
    expect(castRecording(first, firstEnemy, 'Skill04')[0].specs[0].atk).toBe(3.8);
    const last = battleWith('5023012');
    const lastEnemy = enemyOf(last, '5023012');
    expect(castRecording(last, lastEnemy, 'Skill01')[0].specs[0].atk).toBe(2.5);
    expect(castRecording(last, lastEnemy, 'Skill02')[0].specs[0].atk).toBe(1.3);
  });

  it('set B — 合金机铠•帕姆王: 强效肥皂泡 (1.5× AoE) and the charge into 饱和式大扫除 (5× AoE, Toughness 15)', () => {
    const b = battleWith('5014020');
    const enemy = enemyOf(b, '5014020');
    const foam = castRecording(b, enemy, 'Skill04');
    expect(foam[0].targets).toHaveLength(4);
    expect(foam[0].specs.every((spec) => spec.atk === 1.5 && spec.toughness === 10)).toBe(true);
    expect(castRecording(b, enemy, 'Skill05')).toEqual([]);
    expect(scriptState(b, enemy).charged).toBe('Skill06');
    const sweep = castRecording(b, enemy, 'Skill06');
    expect(sweep[0].specs.every((spec) => spec.atk === 5 && spec.toughness === 15)).toBe(true);
    // The Pure Fiction variant 5014023 is wired to its own script.
    expect(buildEnemyUnit({ enemyId: '5014023' }, 4).kit.id).toBe('enemy-script');
  });

  it('set B — 至黑之剑，盗火行者: 亡死的黑云 blasts 4×/2× and 将尽的命数 is a 3× AoE; phase 2 charges into 莫因舍弃而哭泣 (1× AoE)', () => {
    const b = battleWith('4034010');
    const enemy = enemyOf(b, '4034010');
    const cloud = castRecording(b, enemy, 'Skill01');
    expect(cloud).toHaveLength(2);
    expect(cloud[0].targets).toHaveLength(1);
    expect(cloud[0].specs).toHaveLength(1);
    expect(cloud[0].specs[0]).toMatchObject({ atk: 4, toughness: 10 });
    expect(cloud[1].specs).toHaveLength(1);
    expect(cloud[1].specs[0]).toMatchObject({ atk: 2, toughness: 10 });
    expect(cloud[1].targets.length).toBeGreaterThanOrEqual(1);
    const fate = castRecording(b, enemy, 'Skill02');
    expect(fate[0].targets).toHaveLength(4);
    expect(fate[0].specs.every((spec) => spec.atk === 3 && spec.toughness === 10)).toBe(true);
    expect(castRecording(b, enemy, 'Skill04')).toEqual([]);
    expect(scriptState(b, enemy).charged).toBe('Skill07');
    const grief = castRecording(b, enemy, 'Skill07');
    expect(grief[0].specs.every((spec) => spec.atk === 1 && spec.toughness === 15)).toBe(true);
    // The Pure Fiction variant runs its own lowered numbers.
    const f = battleWith('4034014');
    const fe = enemyOf(f, '4034014');
    expect(castRecording(f, fe, 'Skill05')[0].specs.every((spec) => spec.atk === 1 && spec.toughness === 15)).toBe(true);
  });

  it('set B — 丰饶灵兽•长右 / 深魇蝗灾 / 火花大会: buff, blast and skips', () => {
    const b = battleWith('2023020');
    const longyou = enemyOf(b, '2023020');
    const bite = castRecording(b, longyou, 'Skill01');
    expect(bite[0].specs[0]).toMatchObject({ atk: 4.75, toughness: 15 });
    castRecording(b, longyou, 'Skill03');
    expect(b.ctx.status(longyou, 'enemy:script:Skill03')?.stats?.DMG_P).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(longyou, 'enemy:script:Skill03')?.remaining).toBe(3);
    const before = b.st.log.length;
    castRecording(b, longyou, 'Skill04');
    expect(b.st.log.slice(before).some((entry) => entry.text.includes('未建模'))).toBe(true);
    // The Pure Fiction variant 202302008 shares the script.
    expect(buildEnemyUnit({ enemyId: '202302008' }, 4).kit.id).toBe('enemy-script');
    const c = battleWith('3024030');
    const locust = enemyOf(c, '3024030');
    const wing = castRecording(c, locust, 'Skill02');
    expect(wing).toHaveLength(2);
    expect(wing[0].specs[0]).toMatchObject({ atk: 2.4, toughness: 10 });
    expect(wing[0].targets).toHaveLength(1);
    expect(wing[1].specs[0]).toMatchObject({ atk: 1.8, toughness: 10 });
    expect(wing[1].targets.length).toBeGreaterThanOrEqual(1);
    expect(castRecording(c, locust, 'Skill05')[0].specs.every((spec) => spec.atk === 3 && spec.toughness === 10)).toBe(true);
    const d = battleWith('5014010');
    const tok = enemyOf(d, '5014010');
    expect(castRecording(d, tok, 'Skill01')[0].specs[0]).toMatchObject({ atk: 3.5, toughness: 10 });
    expect(castRecording(d, tok, 'Skill02')[0].specs.every((spec) => spec.atk === 3.5 && spec.toughness === 10)).toBe(true);
  });

  it('set E — the remaining set B variants are scripted with their own parameters (3-phase 盗火行者／蝗災／帕姆王, 火花大會 5014016, 吞神子嗣 5023021／5023022, 天谴先锋 4013011)', () => {
    for (const id of ['4034016', '4034017', '4034019', '3024032', '3024033', '3024034', '4013011', '5014016', '5014021', '5014025', '5022020', '5023021', '5023022']) {
      expect(buildEnemyUnit({ enemyId: id }, 4).kit.id, id).toBe('enemy-script');
    }
    expect(bossScriptFor('4034016')!.rotation[3]).toEqual(['Skill08', 'Skill04']);
    const c = battleWith('5014021');
    const king = enemyOf(c, '5014021');
    expect(castRecording(c, king, 'Skill02')[0].specs.every((spec) => spec.atk === 2.7 && spec.toughness === 10)).toBe(true);
    expect(castRecording(c, king, 'Skill06')[0].specs.every((spec) => spec.atk === 3.5 && spec.toughness === 15)).toBe(true);
    const d = battleWith('5014025');
    expect(castRecording(d, enemyOf(d, '5014025'), 'Skill06')[0].specs.every((spec) => spec.atk === 5 && spec.toughness === 15)).toBe(true);
    const e = battleWith('5022020');
    expect(castRecording(e, enemyOf(e, '5022020'), 'Skill01')[0].specs[0].atk).toBe(3);
    const f = battleWith('5023021');
    expect(castRecording(f, enemyOf(f, '5023021'), 'Skill01')[0].specs[0].atk).toBe(1.5);
    const g = battleWith('5023022');
    expect(castRecording(g, enemyOf(g, '5023022'), 'Skill01')[0].specs[0].atk).toBe(2);
    const h = battleWith('5014016');
    expect(castRecording(h, enemyOf(h, '5014016'), 'Skill02')[0].specs.every((spec) => spec.atk === 3.5)).toBe(true);
  });

  it('set F — 虚卒•践踏者 / 外宇宙之炎 / 兴风者 / 蚕食者之影 / 金人司阍: attack shapes and debuffs from the records', () => {
    const a = battleWith('8013010');
    const antimatter = enemyOf(a, '8013010');
    const blast = castRecording(a, antimatter, 'Skill03');
    expect(blast).toHaveLength(2);
    expect(blast[0].targets).toHaveLength(1);
    expect(blast[0].specs[0]).toMatchObject({ atk: 2.5, toughness: 10 });
    expect(blast[1].specs[0]).toMatchObject({ atk: 1.25, toughness: 10 });
    expect(blast[1].targets.length).toBeGreaterThanOrEqual(1);
    expect(castRecording(a, antimatter, 'Skill04')).toEqual([]);
    expect(scriptState(a, antimatter).charged).toBe('Skill05');
    const finisher = castRecording(a, antimatter, 'Skill05');
    expect(finisher[0].specs[0]).toMatchObject({ atk: 6, toughness: 25 });
    // 外宇宙之炎: 咆哮之火 2.5× single + 焚烧 (Fire break DoT, 2 turns); 净炎之雨 5 bounces of 1×.
    const b = battleWith('8003020');
    const starflame = enemyOf(b, '8003020');
    expect(castRecording(b, starflame, 'Skill01')[0].specs[0]).toMatchObject({ atk: 2.5, toughness: 10 });
    const burns = [0, 1, 2, 3].map((i) => b.ctx.status(i, 'enemy:starflame:burn')).filter((s) => s !== undefined);
    expect(burns.length).toBe(1); // 咆哮之火 is single-target
    expect(burns[0]?.remaining).toBe(2);
    const rain = castRecording(b, starflame, 'Skill05');
    expect(rain).toHaveLength(5);
    expect(rain.every((hit) => hit.targets.length === 1)).toBe(true);
    expect(rain.every((hit) => hit.specs.every((spec) => spec.atk === 1 && spec.toughness === 10))).toBe(true);
    // 兴风者: 风化 on Skill01, charge Skill04 → 风落暴矢 4.5× AoE (Toughness 15).
    const c = battleWith('8003050');
    const windmaker = enemyOf(c, '8003050');
    expect(castRecording(c, windmaker, 'Skill01')[0].specs[0]).toMatchObject({ atk: 3, toughness: 10 });
    const shears = [0, 1, 2, 3].map((i) => c.ctx.status(i, 'enemy:windmaker:windshear')).filter((st) => st !== undefined);
    expect(shears).toHaveLength(1);
    expect(shears[0].dot?.element).toBe('Wind');
    expect(shears[0].remaining).toBe(3);
    expect(castRecording(c, windmaker, 'Skill04')).toEqual([]);
    expect(scriptState(c, windmaker).charged).toBe('Skill05');
    expect(castRecording(c, windmaker, 'Skill05')[0].specs.every((spec) => spec.atk === 4.5 && spec.toughness === 15)).toBe(true);
    // 蚕食者之影: charge then 黄金年代的解放 bounces 9× at 2.25 (initial stacks).
    const d = battleWith('8003040');
    const echo = enemyOf(d, '8003040');
    const volley = castRecording(d, echo, 'Skill04');
    expect(volley).toHaveLength(9);
    expect(volley.every((hit) => hit.targets.length === 1)).toBe(true);
    expect(volley.every((hit) => hit.specs.every((spec) => spec.atk === 2.25 && spec.toughness === 5))).toBe(true);
    // 金人司阍: 儆惧 AoE 1.5× with 虚弱; 缚束 5× single with 禁锢.
    const e = battleWith('2013010');
    const goldman = enemyOf(e, '2013010');
    const shock = castRecording(e, goldman, 'Skill01');
    expect(shock[0].specs.every((spec) => spec.atk === 1.5 && spec.toughness === 5)).toBe(true);
    const weakened = [0, 1, 2, 3].map((i) => e.ctx.status(i, 'enemy:goldman:weaken')).filter((st) => st !== undefined);
    expect(weakened.length).toBeGreaterThanOrEqual(1);
    expect(weakened[0].stats?.WEAKEN).toBeCloseTo(0.2, 9);
    expect(weakened[0].remaining).toBe(2);
    const bind = castRecording(e, goldman, 'Skill03');
    expect(bind[0].specs[0]).toMatchObject({ atk: 5, toughness: 15 });
  });

  it('set G — 乘間抵隙的煽動者 uses phase-eligible attacks and explicit delay while keeping lotus and lock mechanics unmodelled', () => {
    const id = '801502204';
    expect(bossScriptStatus(id).state).toBe('scripted');
    expect(buildEnemyUnit({ enemyId: id }, 4).kit.id).toBe('enemy-script');

    const b = battleWith(id);
    const foe = enemyOf(b, id);
    const beforeFirst = b.st.units.map((unit) => unit.av);
    const first = castRecording(b, foe, 'Skill03');
    expect(first[0].specs[0]).toMatchObject({ atk: 3, toughness: 0 });
    const target = first[0].targets[0];
    expect(b.st.units[target].av).toBeGreaterThan(beforeFirst[target]!);

    // Phase two opens its own rotation; the first action is the blast skill, not a phase-one key.
    b.ctx.unit(foe).phase = 1;
    scriptState(b, foe).step = 0;
    expect(b.defs[foe].kit.decide!(b.ctx, foe).ability).toBe('s_Skill09');
    const beforePhaseTwo = b.st.units.map((unit) => unit.av);
    const phaseTwo = castRecording(b, foe, 'Skill12');
    expect(phaseTwo[0].targets).toHaveLength(4);
    expect(phaseTwo[0].specs.every((spec) => spec.atk === 2.5 && spec.toughness === 0)).toBe(true);

    const delayed = phaseTwo[0].targets;
    for (const unit of delayed) {
      expect(b.st.units[unit].av).toBeGreaterThan(beforePhaseTwo[unit]!);
    }

    const summonLog = b.st.log.length;
    castRecording(b, foe, 'Skill08');
    castRecording(b, foe, 'Skill11');
    expect(b.st.log.slice(summonLog).some((entry) => entry.text.includes('召喚玄蓮'))).toBe(true);
    expect(b.defs.some((def, index) => def.key.startsWith('enemy:801502204:lotus:') && b.ctx.alive(index))).toBe(true);
    const lockLog = b.st.log.length;
    castRecording(b, foe, 'Skill13');
    castRecording(b, foe, 'Skill14');
    expect(b.st.log.slice(lockLog).filter((entry) => entry.text.includes('未建模')).length).toBe(2);

    // The current source snapshot has no direct status/modifier links for either skill.
    // Keep both mechanics explicitly unmodelled until the lock lifecycle and target-count formula are sourced.
    const lockSkills = getEnemySkillSet(id)!.skills.filter((skill) => skill.triggerKey === 'Skill13' || skill.triggerKey === 'Skill14');
    expect(lockSkills).toHaveLength(2);
    expect(lockSkills.every((skill) => skill.extraEffectIds.length === 0 && skill.modifierList.length === 0)).toBe(true);
    expect(bossScriptFor(id)!.skills.Skill13).toMatchObject({ kind: 'skip' });
    expect(bossScriptFor(id)!.skills.Skill14).toMatchObject({ kind: 'skip' });
  });

  it('set G — Skill08 and Skill11 deploy the source-defined Abundance and Destruction Lotuses as owned enemy summons', () => {
    const id = '801502204';
    const b = battleWith(id);
    const foe = enemyOf(b, id);
    const ownerKey = b.defs[foe]!.key;
    const lotuses = b.defs.map((def, index) => ({ def, index }))
      .filter(({ def }) => def.enemySummonOwnerKey === ownerKey && def.key.includes(':lotus:'));
    expect(lotuses.map(({ def }) => def.key.split(':').at(-1)).sort()).toEqual(['8012204', '8012214']);
    expect(lotuses.every(({ def }) => def.enemySummon && def.initiallyDormant)).toBe(true);
    expect(lotuses.every(({ index }) => !b.ctx.alive(index))).toBe(true);

    castRecording(b, foe, 'Skill08');
    expect(lotuses.every(({ index }) => b.ctx.alive(index) && b.st.units[index]!.deployed)).toBe(true);
    const deployedCount = lotuses.filter(({ index }) => b.ctx.alive(index)).length;
    expect(deployedCount).toBe(2);

    b.ctx.unit(foe).phase = 1;
    scriptState(b, foe).step = 0;
    castRecording(b, foe, 'Skill11');
    expect(lotuses.filter(({ index }) => b.ctx.alive(index))).toHaveLength(2);
    expect(b.st.log.filter((entry) => entry.text.includes('召喚玄蓮')).length).toBe(2);

    b.ctx.emit({ type: 'unitDown', unit: foe, source: 0 });
    expect(lotuses.every(({ index }) => !b.ctx.alive(index) && !b.st.units[index]!.deployed)).toBe(true);
  });

  it('set G — Boss Skill03/04/12 queue the matching living Lotus cooperation ability', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const summons = b.defs.map((def, index) => ({ def, index }))
      .filter(({ def }) => def.enemySummonOwnerKey === b.defs[boss]!.key && def.key.includes(':lotus:'));
    const abundance = summons.find(({ def }) => def.key.endsWith(':lotus:8012204'))!.index;
    const destruction = summons.find(({ def }) => def.key.endsWith(':lotus:8012214'))!.index;
    const queued: { unit: number; ability: string }[] = [];
    const original = b.ctx.queueFua;
    b.ctx.queueFua = (unit, ability) => { queued.push({ unit, ability }); };
    try {
      castRecording(b, boss, 'Skill03');
      expect(queued).toEqual([{ unit: abundance, ability: 'lotus-cooperate' }]);
      queued.length = 0;
      castRecording(b, boss, 'Skill04');
      expect(queued).toEqual([{ unit: destruction, ability: 'lotus-cooperate' }]);
      queued.length = 0;
      castRecording(b, boss, 'Skill12');
      expect(queued).toEqual([
        { unit: abundance, ability: 'lotus-cooperate' },
        { unit: destruction, ability: 'lotus-cooperate' },
      ]);
    } finally {
      b.ctx.queueFua = original;
    }
  });

  it('set G — a real Boss turn resolves Lotus cooperation through the engine FUA queue', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const abundance = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012204'));
    expect(abundance).toBeGreaterThanOrEqual(0);

    // Make the Boss the next actor, then let advance() run the real scripted turn.
    for (let i = 0; i < b.st.units.length; i++) if (i !== boss) b.st.units[i]!.av = 1e6;
    b.st.units[boss]!.av = 0;
    scriptState(b, boss).step = bossScriptFor('801502204')!.rotation[1].indexOf('Skill03');

    const driver = autoDriver();
    let result: ReturnType<typeof advance> | undefined;
    for (let n = 0; n < 5; n++) {
      result = advance(b, driver);
      if (b.st.log.some((entry) => entry.kind === 'action' && entry.unit === abundance && (entry.data as { via?: string; ability?: string } | undefined)?.via === 'fua')) break;
    }

    const fua = b.st.log.find((entry) => entry.kind === 'action' && entry.unit === abundance
      && (entry.data as { via?: string; ability?: string } | undefined)?.via === 'fua');
    expect(result?.kind).toBe('action');
    expect(fua?.data).toMatchObject({ via: 'fua', ability: 'lotus-cooperate' });
    expect(b.st.log.some((entry) => entry.text.includes('豐饒玄蓮「不生」'))).toBe(true);
    // A FUA is an ability, not a natural turn: it must not emit turn lifecycle events.
    expect(b.st.log.some((entry) => entry.kind === 'action' && entry.unit === abundance
      && (entry.data as { via?: string } | undefined)?.via === 'turn')).toBe(false);
  });

  it('set G — a dormant Lotus cannot be queued for cooperation before it is summoned', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill03');
    expect(b.st.fuaQueue).toHaveLength(0);
    expect(b.st.log.some((entry) => entry.kind === 'action'
      && (entry.data as { via?: string } | undefined)?.via === 'fua')).toBe(false);
  });

  it('set G — a dismissed Lotus cannot receive a cooperation FUA', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const abundance = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012204'));
    expect(abundance).toBeGreaterThanOrEqual(0);
    expect(b.ctx.alive(abundance)).toBe(true);

    b.ctx.dismissEnemySummonUnit(abundance);
    expect(b.ctx.alive(abundance)).toBe(false);
    castRecording(b, boss, 'Skill03');

    expect(b.st.fuaQueue).toHaveLength(0);
    expect(b.st.log.some((entry) => entry.kind === 'action' && entry.unit === abundance
      && (entry.data as { via?: string } | undefined)?.via === 'fua')).toBe(false);
  });

  it('Destruction Lotus applies a dispellable 40% healable-HP cap through its cooperation ability', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012214'));
    expect(lotus).toBeGreaterThanOrEqual(0);
    const target = b.ctx.enemiesOf(lotus)[0]!;
    const originalRandom = b.ctx.random;
    b.ctx.random = () => 0;
    try {
      b.defs[lotus]!.kit.abilities['lotus-cooperate']!.use(b.ctx, lotus, []);
    } finally {
      b.ctx.random = originalRandom;
    }

    expect(b.ctx.status(target, 'enemy:lotus:life-curse')).toMatchObject({
      name: '噬命',
      kind: 'debuff',
      healableHpCapRatio: 0.6,
      uncleanseable: undefined,
    });
    b.ctx.unit(target).hp = 1000;
    b.ctx.heal(lotus, target, { HP: 1 });
    expect(b.ctx.unit(target).hp).toBeCloseTo(b.ctx.unit(target).maxHp * 0.6, 5);

    expect(b.ctx.cleanse(target, 1)).toBe(1);
    expect(b.ctx.status(target, 'enemy:lotus:life-curse')).toBeUndefined();
    b.ctx.heal(lotus, target, { HP: 1 });
    expect(b.ctx.unit(target).hp).toBeCloseTo(b.ctx.unit(target).maxHp, 5);
  });

  it('Abundance Lotus cooperation uses the source-defined five-point ordinary Energy drain', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012204'));
    const drained: { target: number; amount: number }[] = [];
    const original = b.ctx.drainEnergy;
    b.ctx.drainEnergy = (target, amount) => { drained.push({ target, amount }); return amount; };
    try {
      b.defs[lotus]!.kit.abilities['lotus-cooperate']!.use(b.ctx, lotus, []);
    } finally {
      b.ctx.drainEnergy = original;
    }
    expect(drained).toHaveLength(1);
    expect(drained[0]!.amount).toBe(5);
    expect(b.ctx.def(drained[0]!.target).side).toBe('ally');
  });

  it('set F — the endgame minions are scripted with their own records (王下一桶, 器元士, 银鬃炮手, 灯昼龙鱼, 魔仙棒, 永冬灾影, 气泡锂犬, 阅读物, 基层员工, 我心支离破碎)', () => {
    for (const id of ['300205006', '1002030', '2012010', '2022060', '4032050', '5012010', '4032030', '3002030', '1022010', '3012020', '8032020', '5012030', '302401204', '100402014', '100401012', '1003010']) {
      expect(buildEnemyUnit({ enemyId: id }, 4).kit.id, id).toBe('enemy-script');
    }
    const barrel = battleWith('300205006');
    const hit = castRecording(barrel, enemyOf(barrel, '300205006'), 'Skill01');
    expect(hit[0].specs[0]).toMatchObject({ atk: 4, toughness: 0 });
    const crossbow = battleWith('2022060');
    const bolts = castRecording(crossbow, enemyOf(crossbow, '2022060'), 'Skill01');
    expect(bolts).toHaveLength(6);
    expect(bolts.every((hit) => hit.targets.length === 1)).toBe(true);
    expect(bolts.every((hit) => hit.specs.every((spec) => spec.atk === 1 && spec.toughness === 15))).toBe(true);
    const gunner = battleWith('1002030');
    const shot = castRecording(gunner, enemyOf(gunner, '1002030'), 'Skill01');
    expect(shot[0].specs[0]).toMatchObject({ atk: 1.3, toughness: 10 });
    expect(shot[0].specs.slice(1).map((spec) => spec.atk)).toEqual(shot[0].targets.slice(1).map(() => 1));
    const fish = battleWith('2012010');
    expect(castRecording(fish, enemyOf(fish, '2012010'), 'Skill01')[0].specs.every((spec) => spec.atk === 1.5 && spec.toughness === 5)).toBe(true);
    expect(fish.ctx.status(0, 'enemy:lantern:def-down')?.stats?.DEF_P).toBeCloseTo(-0.3, 9);
    const wand = battleWith('5012010');
    const magic = enemyOf(wand, '5012010');
    expect(castRecording(wand, magic, 'Skill01')[0].specs[0]).toMatchObject({ atk: 2, toughness: 10 });
    const before = wand.st.log.length;
    castRecording(wand, magic, 'Skill02');
    expect(wand.st.log.slice(before).some((entry) => entry.text.includes('未建模'))).toBe(true);
    const silver = battleWith('302401204');
    expect(castRecording(silver, enemyOf(silver, '302401204'), 'Skill05')[0].specs.every((spec) => spec.atk === 3.6 && spec.toughness === 10)).toBe(true);
    const cocolia = battleWith('100401012');
    const e = enemyOf(cocolia, '100401012');
    expect(castRecording(cocolia, e, 'Skill04')[0].specs[0]).toMatchObject({ atk: 1.5, toughness: 10 });
    expect(castRecording(cocolia, e, 'Skill05')).toEqual([]);
    expect(scriptState(cocolia, e).charged).toBe('Skill03');
  });

  it('split skills share one total across the targets: 贊達爾 Skill16 (18×), 兵戈擾攘 Skill06 (22×), 身陷樊籠 Skill05 (15×), 黑潮蝕斧 Skill02 (14×)', () => {
    const zandar = battleWith('4044010');
    expect(castRecording(zandar, enemyOf(zandar, '4044010'), 'Skill16')[0].specs.every((spec) => spec.atk === 4.5 && spec.toughness === 15)).toBe(true);
    const army = battleWith('401401304');
    expect(castRecording(army, enemyOf(army, '401401304'), 'Skill06')[0].specs.every((spec) => spec.atk === 5.5 && spec.toughness === 15)).toBe(true);
    const cage = battleWith('3003030');
    const caged = enemyOf(cage, '3003030');
    expect(castRecording(cage, caged, 'Skill04')).toEqual([]);
    const gospel = castRecording(cage, caged, 'Skill05');
    expect(gospel[0].targets).toHaveLength(4);
    expect(gospel[0].specs.every((spec) => spec.atk === 3.75 && spec.toughness === 15)).toBe(true);
    const axe = battleWith('4032030');
    expect(castRecording(axe, enemyOf(axe, '4032030'), 'Skill02')[0].specs.every((spec) => spec.atk === 3.5 && spec.toughness === 10)).toBe(true);
  });

  it('delay: 永冬灾影 pushes its target back by half an action; 兵戈擾攘 phase-2 skills delay every target they hit', () => {
    const shadow = battleWith('1022010');
    const before = shadow.st.units.map((u) => u.av);
    const hit = castRecording(shadow, enemyOf(shadow, '1022010'), 'Skill01');
    const target = hit[0].targets[0];
    expect(shadow.st.units[target].av).toBeCloseTo(before[target] + (0.5 * shadow.rules.cycleAv) / shadow.st.units[target].spd, 6);
    for (let ally = 0; ally < 4; ally++) if (ally !== target) expect(shadow.st.units[ally].av).toBeCloseTo(before[ally], 6);
    const army = battleWith('401401304');
    const foe = enemyOf(army, '401401304');
    const snap = () => army.st.units.map((u) => u.av);
    for (const [key, delay] of [['Skill11', 0.1], ['Skill12', 0.15], ['Skill13', 0.1]] as const) {
      const prior = snap();
      const struck = castRecording(army, foe, key).flatMap((record) => record.targets);
      for (const unit of new Set(struck)) expect(army.st.units[unit].av).toBeCloseTo(prior[unit] + (delay * army.rules.cycleAv) / army.st.units[unit].spd, 6);
      for (let ally = 0; ally < 4; ally++) if (!struck.includes(ally)) expect(army.st.units[ally].av).toBeCloseTo(prior[ally], 6);
    }
    // A bounce delays per hit: an ally struck twice is pushed back twice.
    const prior = snap();
    const hits = castRecording(army, foe, 'Skill14').flatMap((record) => record.targets);
    const struck = new Map<number, number>();
    for (const unit of hits) struck.set(unit, (struck.get(unit) ?? 0) + 1);
    for (let ally = 0; ally < 4; ally++) expect(army.st.units[ally].av).toBeCloseTo(prior[ally] + (((struck.get(ally) ?? 0) * 0.1 * army.rules.cycleAv) / army.st.units[ally].spd), 6);
  });

  it('ally 笑點: 帕姆王 无死角洗涤 grants 3 and 饱和式大扫除 8 in every variant; 强效肥皂泡 grants none', () => {
    for (const id of ['5014020', '5014021', '5014023', '5014025']) {
      const b = battleWith(id);
      const king = enemyOf(b, id);
      const start = b.st.punchlines;
      castRecording(b, king, 'Skill02');
      expect(b.st.punchlines, id).toBe(start + 3);
      castRecording(b, king, 'Skill04');
      expect(b.st.punchlines, `${id} Skill04`).toBe(start + 3);
      castRecording(b, king, 'Skill06');
      expect(b.st.punchlines, `${id} Skill06`).toBe(start + 11);
    }
  });

  it('blast debuffs apply to the main target and every adjacent target hit', () => {
    const b = battleWith('2023030');
    const enemy = enemyOf(b, '2023030');
    // Remove the allies' Effect RES so the 70% WIND_SHEAR roll is deterministic.
    for (let ally = 0; ally < 4; ally++) b.ctx.apply(ally, { id: 'test:no-res', name: '測試', kind: 'buff', stats: { RES: -10 } }, ally);
    const wave = castRecording(b, enemy, 'Skill02');
    const main = wave[0].targets[0];
    const neighbours = wave[1].targets;
    expect(neighbours.length).toBeGreaterThanOrEqual(1);
    for (const target of [main, ...neighbours]) expect(b.ctx.status(target, 'enemy:windshear'), `target ${target}`).toBeDefined();
  });

  it('weakness break interrupts a scripted charge-up and leaves the rotation after the charge skill', () => {
    const b = battleWith('5013010');
    const enemy = enemyOf(b, '5013010');
    castRecording(b, enemy, 'Skill03');
    expect(scriptState(b, enemy).charged).toBe('Skill04');
    expect(b.ctx.status(enemy, 'enemy:script:charge')).toBeDefined();
    b.ctx.emit({ type: 'break', target: enemy, source: 0, element: 'Wind' });
    expect(scriptState(b, enemy).charged).toBeUndefined();
    expect(b.ctx.status(enemy, 'enemy:script:charge')).toBeUndefined();
    expect(b.st.log.some((entry) => entry.text.includes('打斷'))).toBe(true);
    expect(b.defs[enemy].kit.decide!(b.ctx, enemy).ability).toBe('s_Skill05');
  });

  it('onAllyDown is skipped while the reacting enemy is controlled, keeping its action bar intact', () => {
    const b = createSimulation({ team, enemies: [{ enemyId: '4032030', level: 80, atkMult: 0.02 }, { enemyId: '4032030', level: 80, atkMult: 0.02 }, { enemyId: '501211002', level: 80, atkMult: 0.02 }], scenario: { mode: 'peak' } }, { ...IDLE, seed: 1, maxAv: 400 });
    const axes = b.defs.map((def, i) => (def.key.startsWith('enemy:4032030:') ? i : -1)).filter((i) => i >= 0);
    for (const axe of axes) {
      if (b.defs[axe].enemy) b.defs[axe].enemy!.controlImmune = false;
      b.ctx.apply(axe, { id: 'test:frozen', name: '凍結', kind: 'control', control: 'frozen', turns: 2 }, 0);
    }
    const avBefore = axes.map((axe) => b.st.units[axe].av);
    b.ctx.emit({ type: 'unitDown', unit: enemyOf(b, '501211002'), source: 0 });
    for (let i = 0; i < axes.length; i++) {
      const axe = axes[i]!;
      expect(scriptState(b, axe).forced).toBeUndefined();
      expect(b.st.units[axe].extraNext).toBe(false);
      expect(b.st.units[axe].av).toBeCloseTo(avBefore[i]!, 6);
    }
    expect(b.st.log.some((entry) => entry.text.includes('自身無法行動'))).toBe(true);
  });

  it('黑潮蚀斧: another enemy falling makes it act at once with 仇心忿火; one reaction per defeat, rotation untouched', () => {
    const b = createSimulation({ team, enemies: [{ enemyId: '4032030', level: 80, atkMult: 0.02 }, { enemyId: '4032030', level: 80, atkMult: 0.02 }, { enemyId: '501211002', level: 80, atkMult: 0.02 }], scenario: { mode: 'peak' } }, { ...IDLE, seed: 1, maxAv: 400 });
    const axes = b.defs.map((def, i) => (def.key.startsWith('enemy:4032030:') ? i : -1)).filter((i) => i >= 0);
    expect(axes).toHaveLength(2);
    b.ctx.emit({ type: 'unitDown', unit: enemyOf(b, '501211002'), source: 0 });
    const reacting = axes.filter((axe) => scriptState(b, axe).forced === 'Skill02');
    expect(reacting).toHaveLength(1);
    const axe = reacting[0];
    expect(b.st.units[axe].extraNext).toBe(true);
    const step = scriptState(b, axe).step;
    const driver = autoDriver();
    let cast: string[] = [];
    for (let n = 0; n < 20 && cast.length === 0; n++) {
      advance(b, driver);
      cast = b.st.log.filter((entry) => entry.kind === 'action' && entry.unit === axe).map((entry) => (entry.text.match(/【([^】]+)】/) ?? ['', ''])[1]);
    }
    expect(cast[0]).toBe('仇心忿火');
    expect(scriptState(b, axe).forced).toBeUndefined();
    expect(scriptState(b, axe).step).toBe(step);
    expect(b.st.log.some((entry) => entry.text.includes('因敵方被消滅而立即行動'))).toBe(true);
  });

  it('Abundance Lotus death grants the exclusive 20% all-damage blessing and stacks repeated defeats', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012204'));
    const allies = b.ctx.enemiesOf(lotus);
    expect(allies.length).toBeGreaterThan(0);

    b.ctx.environmentHit(lotus, b.ctx.unit(lotus).hp + 1, { name: '測試致命傷害' });
    for (const target of allies) {
      expect(b.ctx.status(target, 'enemy:lotus:abundance-blessing')).toMatchObject({
        name: '豐饒增益',
        stacks: 1,
        remaining: 8,
        stats: { DMG_P: 0.2 },
      });
    }
    expect(b.ctx.unit(boss).mods[1]).toBe('abundance');

    // Cross a real multi-phase HP-bar transition: this clears statuses and emits phaseChange,
    // so the encounter-level path lock must survive without relying on a manually edited phase index.
    expect(b.defs[boss]!.enemy!.phases!.length).toBeGreaterThan(1);
    b.ctx.environmentHit(boss, b.ctx.unit(boss).hp + 1, { name: '測試觸發本體換階段' });
    expect(b.ctx.alive(boss)).toBe(true);
    expect(b.ctx.unit(boss).phase).toBe(1);
    expect(b.ctx.unit(boss).mods[1]).toBe('abundance');

    // The opposing Lotus may still die, but this encounter only allows one blessing path.
    const destruction = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012214'));
    b.ctx.environmentHit(destruction, b.ctx.unit(destruction).hp + 1, { name: '測試致命傷害' });
    for (const target of allies) expect(b.ctx.status(target, 'enemy:lotus:destruction-blessing')).toBeUndefined();

    // Re-summoning and defeating the same Lotus after the real phase transition raises the selected blessing.
    castRecording(b, boss, 'Skill11');
    expect(b.ctx.alive(lotus)).toBe(true);
    b.ctx.environmentHit(lotus, b.ctx.unit(lotus).hp + 1, { name: '再次測試致命傷害' });
    for (const target of allies) {
      expect(b.ctx.status(target, 'enemy:lotus:abundance-blessing')).toMatchObject({
        stacks: 2,
        remaining: 8,
        stats: { DMG_P: 0.2 },
      });
    }
  });

  it('Destruction Lotus death passive cleanses all living player-team debuffs', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012214'));
    const allies = b.defs.map((def, index) => ({ def, index }))
      .filter(({ def, index }) => def.side === 'ally' && b.ctx.unit(index).alive)
      .map(({ index }) => index);
    expect(allies.length).toBeGreaterThan(0);
    for (const target of allies) {
      b.ctx.apply(target, { id: `test:lotus-death:${target}`, name: '測試負面效果', kind: 'debuff', turns: 3 }, lotus);
    }
    b.ctx.environmentHit(lotus, b.ctx.unit(lotus).hp + 1, { name: '測試致命傷害' });
    for (const target of allies) expect(b.ctx.status(target, `test:lotus-death:${target}`)).toBeUndefined();
    expect(b.st.log.some((entry) => entry.text.includes('玄氣歸身') && entry.text.includes('驅散我方全隊'))).toBe(true);
    for (const target of allies) {
      expect(b.ctx.status(target, 'enemy:lotus:destruction-blessing')).toMatchObject({
        name: '毀滅增益',
        stacks: 1,
        remaining: 8,
        stats: { BE: 0.25 },
      });
    }
    expect(b.ctx.unit(boss).mods[1]).toBe('destruction');
  });

  it('Apocalyptic Shadow difficulty-four Lotus max HP bonus activates in phase two and applies to re-summons', () => {
    const b = createSimulation({
      team,
      enemies: [{ enemyId: '801502204', level: 80 }],
      scenario: { mode: 'doom', stageId: 30034 },
    }, { ...IDLE, seed: 1, maxAv: 400 });
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012204'));
    expect(b.ctx.alive(lotus)).toBe(true);
    const phaseOneMaxHp = b.ctx.unit(lotus).maxHp;
    expect(b.ctx.stats(lotus).HP).toBeCloseTo(phaseOneMaxHp);

    // A real HP-bar transition activates the stage-specific 20% Max HP increase.
    b.ctx.environmentHit(boss, b.ctx.unit(boss).hp + 1, { name: '測試觸發本體換階段' });
    expect(b.ctx.unit(boss).phase).toBe(1);
    expect(b.ctx.stats(lotus).HP).toBeCloseTo(phaseOneMaxHp * 1.2);
    expect(b.ctx.unit(lotus).maxHp).toBeCloseTo(phaseOneMaxHp * 1.2);

    // A Lotus summoned after the phase transition receives the same Max HP modifier.
    b.ctx.environmentHit(lotus, b.ctx.unit(lotus).hp + 1, { name: '測試移除玄蓮' });
    castRecording(b, boss, 'Skill11');
    expect(b.ctx.alive(lotus)).toBe(true);
    expect(b.ctx.stats(lotus).HP).toBeCloseTo(phaseOneMaxHp * 1.2);
  });

  it('Destruction Lotus guard reduces damage before break, delays on break, and increases damage taken after break', () => {
    const b = battleWith('801502204');
    const boss = enemyOf(b, '801502204');
    castRecording(b, boss, 'Skill08');
    const lotus = b.defs.findIndex((def) => def.key.endsWith(':lotus:8012214'));
    const attacker = b.defs.findIndex((def, index) => def.side === 'ally' && b.ctx.alive(index));
    expect(lotus).toBeGreaterThanOrEqual(0);
    expect(attacker).toBeGreaterThanOrEqual(0);
    const element = b.defs[lotus]!.enemy!.weaknesses[0]!;
    const beforeAv = b.st.units[lotus].av;
    const preBreak = b.ctx.hit(attacker, lotus, { kind: 'skill', element, flat: 1000 })[0]!.damage;
    expect(b.st.units[lotus].broken).toBe(false);
    expect(preBreak).toBeGreaterThan(0);
    const broken = b.ctx.toughness(attacker, lotus, 9999, element);
    expect(broken).toBe(true);
    expect(b.st.units[lotus].broken).toBe(true);
    expect(b.st.units[lotus].av).toBeGreaterThan(beforeAv);
    const postBreak = b.ctx.hit(attacker, lotus, { kind: 'skill', element, flat: 1000 })[0]!.damage;
    expect(postBreak).toBeGreaterThan(preBreak);
  });
});
