import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver } from '../../engine/src/index.ts';
import { loadAllEnemyData, loadScenarioCatalog } from '../../data/src/index.ts';
import { loadAllEnemySkillData } from '../../data/src/enemySkills-loader.ts';
import { loadAllCharacterKits } from './registry.ts';
import { BOSS_SCRIPT_IDS, bossScriptFor, bossScriptReport, bossScriptStatus, buildEnemyUnit, createSimulation, verifyBossScript, type BossScript } from './index.ts';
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
const enemyOf = (b: Battle, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));
/** The script's own state on a scripted enemy (the kit's module state). */
const scriptState = (b: Battle, enemy: number): { step: number; charged?: string } => b.ctx.unit(enemy).mods[0] as { step: number; charged?: string };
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
    expect(bossScriptStatus('1002011').state).toBe('none');
  });

  it('a scripted enemy gets the script kit; any other enemy keeps the generic AI', () => {
    expect(buildEnemyUnit({ enemyId: '5013010' }, 4).kit.id).toBe('enemy-script');
    expect(buildEnemyUnit({ enemyId: '1002011' }, 4).kit.id).not.toBe('enemy-script');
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
    expect(wheel).toHaveLength(1);
    // The target and its neighbours: one neighbour fewer when the target stands at an edge.
    expect(wheel[0].targets.length).toBeGreaterThanOrEqual(2);
    expect(wheel[0].targets.length).toBeLessThanOrEqual(3);
    expect(wheel[0].specs[0].atk).toBe(6);
    expect(wheel[0].specs.slice(1).map((spec) => spec.atk)).toEqual(wheel[0].targets.slice(1).map(() => 3));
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
        expect(res.stats?.RES).toBeCloseTo(-0.15, 9);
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
    expect(bounce[0].targets).toHaveLength(3);
    expect(bounce[0].specs.every((spec) => spec.atk === 1 && spec.toughness === 5)).toBe(true);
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
});
