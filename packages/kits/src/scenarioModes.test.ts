import { beforeAll, describe, expect, it } from 'vitest';
import { createBattle, getStats, type Module, type UnitDef } from '../../engine/src/index.ts';
import { loadScenarioCatalog, type ScenarioMode } from '../../data/src/index.ts';
import {
  BURST_STATUS_ID,
  buildPeakModule,
  buildTeamDefs,
  createSimulation,
  DOOM_MODULE_ID,
  fictionGauges,
  fillParams,
  fictionRuleOf,
  FICTION_MODULE_ID,
  getScenarioEffectSupport,
  MOC_MODULE_ID,
  peakChain,
  peakCycleLimit,
  peakSelection,
  peakStars,
  PEAK_HARD_KEY,
  resolvePeakMechanics,
  resolveDoomRules,
  scenarioContextOf,
  scenarioCycleLimit,
  scenarioGauges,
  SIM_RULES,
  STALWART_STATUS_ID,
  turbulenceRule,
  type PeakMechanic,
  type ScenarioConfig,
  type ScenarioEffectEntry,
  type SimConfig,
} from './index.ts';

const NORMAL = '1002011';
const ELITE = '1003010';
const BOSS = '1004010';
/** Apocalyptic Shadow #3024 boss phantom (one of the stage's bossIds). */
const DOOM_BOSS = '401401304';
const IDLE = { log: false, techniques: false, battleStart: false, startEnergyRatio: 0 } as const;

let catalog: Record<ScenarioMode, { id: string; effects: ScenarioEffectEntry[] }[]>;
beforeAll(async () => {
  catalog = await loadScenarioCatalog();
});
const season = (mode: ScenarioMode, id: string) => catalog[mode].find((entry) => entry.id === id)!;

const team = (ids: string[]): SimConfig['team'] => ids.map((characterId) => ({ characterId, technique: false }));
const sim = (scenario: ScenarioConfig, ids = ['1102'], enemies: SimConfig['enemies'] = [{ enemyId: NORMAL, level: 85 }]) =>
  createSimulation({ team: team(ids), enemies, scenario }, IDLE);

type Battle = ReturnType<typeof createSimulation>;
const enemyIndex = (b: Battle, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));
const moduleOf = (b: Battle, id: string): Module => b.mods[0].find((module) => module.id === id)!;

const mechanic = (id: number, kind: PeakMechanic['kind'], name: string, params: number[], resetOnPhase = false): PeakMechanic => ({ id, kind, name, params, resetOnPhase, mods: [], data: {}, desc: '' });
const PEAK_TEAM = ['1102', '1101'];
const PEAK_ENEMIES: SimConfig['enemies'] = [{ enemyId: BOSS, level: 85, hpMult: 1000 }];

/** A battle with an arbitrary list of Peak mechanics attached, independent of any season mapping. */
function peakBattle(mechanics: PeakMechanic[]): Battle {
  const defs: UnitDef[] = buildTeamDefs({ team: team(PEAK_TEAM), enemies: PEAK_ENEMIES, scenario: { mode: 'peak' } });
  const module = buildPeakModule(mechanics)!;
  for (const def of defs) def.modules = [...(def.modules ?? []), module];
  return createBattle(defs, { log: false, techniques: false, battleStart: false }, SIM_RULES);
}

describe('Memory of Chaos: 記憶紊流', () => {
  const lotus = () => season('moc', '1038').effects[0];
  const ctx = { mode: 'moc' as const, seasonId: 1038, stageId: 5712 };

  it('reads the per-segment ratios of the stage row: one per danger class', () => {
    const rule = turbulenceRule(lotus(), ctx)!;
    expect(rule.trigger).toBe('break');
    expect(rule.cap).toBe(15);
    expect(rule.damage).toEqual({ normal: 0.15, elite: 0.025, boss: 0.015 });
    expect(turbulenceRule(lotus())!.damage).toBeUndefined();
    expect(turbulenceRule(lotus(), { ...ctx, turbulenceDamage: 'none' })!.damage).toBeUndefined();
  });

  it('adds a segment per break, two for elite and above, and never beyond the cap', () => {
    const b = sim({ mode: 'moc', seasonId: 1038, stageId: 5712, effects: [lotus()] }, ['1102'], [{ enemyId: NORMAL, level: 85 }, { enemyId: ELITE, level: 85 }]);
    const normal = enemyIndex(b, NORMAL);
    const elite = enemyIndex(b, ELITE);
    b.ctx.emit({ type: 'break', target: elite, source: 0, element: 'Quantum' });
    b.ctx.emit({ type: 'break', target: normal, source: 0, element: 'Quantum' });
    expect(scenarioGauges(b.ctx)[0]).toMatchObject({ id: 'mocTurbulence', value: 3, max: 15 });
    for (let k = 0; k < 20; k++) b.ctx.emit({ type: 'break', target: elite, source: 0, element: 'Quantum' });
    expect(scenarioGauges(b.ctx)[0].value).toBe(15);
  });

  it('fires the volley at the start of a cycle as environment true damage and clears the segments', () => {
    const b = createSimulation(
      { team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85 }], scenario: { mode: 'moc', seasonId: 1038, stageId: 5712, effects: [lotus()] } },
      { ...IDLE, log: true },
    );
    const boss = enemyIndex(b, BOSS);
    b.ctx.emit({ type: 'break', target: boss, source: 0, element: 'Quantum' });
    b.ctx.emit({ type: 'break', target: boss, source: 0, element: 'Quantum' });
    const hpBefore = b.st.units[boss].hp;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    // 4 segments × 1.5% of a boss's max HP, logged as environment hits credited to no unit.
    expect(hpBefore - b.st.units[boss].hp).toBeCloseTo(0.06 * b.st.units[boss].maxHp, 6);
    const volleys = b.st.log.filter((entry) => entry.kind === 'hit' && entry.text.includes('記憶紊流'));
    expect(volleys).toHaveLength(4);
    expect(volleys.every((entry) => entry.unit === undefined && entry.text.includes('環境真實傷害'))).toBe(true);
    expect(scenarioGauges(b.ctx)[0]).toMatchObject({ value: 0, text: '0/15 段・已觸發 1 次' });
  });

  it('counts basics (1037) and ultimates / follow-ups (1033) and grants their damage bonus', () => {
    const dark = season('moc', '1037').effects[0];
    const darkCtx = { mode: 'moc' as const, seasonId: 1037, stageId: 5612 };
    expect(turbulenceRule(dark, darkCtx)!.damage).toEqual({ normal: 0.12, elite: 0.02, boss: 0.012 });
    const b = sim({ mode: 'moc', seasonId: 1037, stageId: 5612, effects: [dark] });
    b.ctx.emit({ type: 'afterAction', unit: 0, kind: 'basic' });
    expect(scenarioGauges(b.ctx)[0].value).toBe(1);
    expect(getScenarioEffectSupport(dark, darkCtx).status).toBe('full');

    const tales = season('moc', '1033').effects[0];
    const c = sim({ mode: 'moc', seasonId: 1033, stageId: 5212, effects: [tales] });
    c.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    c.ctx.emit({ type: 'abilityEnd', unit: 0, ability: 'fua', kind: 'fua', via: 'fua' });
    c.ctx.emit({ type: 'afterAction', unit: 0, kind: 'basic' });
    expect(scenarioGauges(c.ctx)[0].value).toBe(2);
    const mods = { dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 };
    moduleOf(c, MOC_MODULE_ID).modifyHit?.(c.ctx, 0, mods, 1, { kind: 'fua', element: 'Quantum', scaling: { ATK: 1 } });
    expect(mods.dmgBoost).toBeCloseTo(0.5, 9);
  });

  it('gives Aha a fixed-20 extra turn at each cycle start only with an Elation character (1036)', () => {
    const effects = season('moc', '1036').effects;
    const scenario = { mode: 'moc' as const, seasonId: 1036, stageId: 5512, effects };
    sim(scenario).ctx.emit({ type: 'cycleStart', cycle: 2 });
    const alone = sim(scenario);
    alone.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(scenarioGauges(alone.ctx).some((row) => row.id === 'mocCycle')).toBe(false);

    const b = sim(scenario, ['8009']);
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(scenarioGauges(b.ctx).find((row) => row.id === 'mocCycle')?.text).toBe('阿哈額外回合 1・掃除風暴 0');
    expect(getScenarioEffectSupport(effects[0], scenario).status).toBe('full');
  });

  it('lets a random Hunt / Erudition character act at once with +80% DMG for the turn (1034)', () => {
    const effects = season('moc', '1034').effects;
    const b = sim({ mode: 'moc', seasonId: 1034, stageId: 5312, effects }, ['1102']);
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(b.st.units[0].extraNext).toBe(true);
    expect(getStats(b, 0).DMG_P ?? 0).toBeGreaterThanOrEqual(0.8);
    expect(getScenarioEffectSupport(effects[0]).status).toBe('full');
  });

  it('reads the cycle limit of the stage row and keeps the challenge a loss when it runs out', () => {
    expect(scenarioCycleLimit({ mode: 'moc', seasonId: 1038, stageId: 5712 })).toEqual({ maxCycles: 30, outcome: 'lose' });
    expect(scenarioCycleLimit({ mode: 'moc', seasonId: 1038, stageId: 5712, cycleLimit: 12 })?.maxCycles).toBe(12);
    expect(scenarioCycleLimit({ mode: 'moc' })).toBeUndefined();
  });
});

describe('Pure Fiction: 戰意值 / 爆裂 / 戰意洶湧', () => {
  const effects = () => season('fiction', '2029').effects;
  const scenario = (over: Partial<ScenarioConfig> = {}): ScenarioConfig => ({ mode: 'fiction', seasonId: 2029, stageId: '20294', effects: effects(), ...over });
  const twoEnemies: SimConfig['enemies'] = [{ enemyId: NORMAL, level: 85, count: 2, hpMult: 100 }];

  it('matches every rule of the season and takes the numbers from the theme rows', () => {
    const byName = Object.fromEntries(effects().map((effect) => [effect.name, fictionRuleOf(effect, scenarioContextOf(scenario()))]));
    expect(byName).toEqual({ '终结技/普攻攻击': 'mechanic', 战熄潮平: 'burst', 战意汹涌: 'fever', 显化: 'manifestation', 灵知: 'lore', 神智: 'unsupported' });
    expect(getScenarioEffectSupport(effects().find((effect) => effect.name === '神智')!, scenarioContextOf(scenario())).status).toBe('full');
    expect(getScenarioEffectSupport(effects().find((effect) => effect.name === '灵知')!, scenarioContextOf(scenario())).status).toBe('partial');
    for (const name of ['终结技/普攻攻击', '战熄潮平', '战意汹涌', '显化']) {
      expect(getScenarioEffectSupport(effects().find((effect) => effect.name === name)!, scenarioContextOf(scenario())).status).toBe('full');
    }
  });

  it('fills the gauge per enemy hit by a basic / ultimate and per kill', () => {
    const b = sim(scenario(), ['1102'], twoEnemies);
    const e1 = enemyIndex(b, NORMAL);
    const e2 = e1 + 1;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e1, e2] });
    expect(fictionGauges(b.ctx)!.gauge).toBe(6);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e1] });
    expect(fictionGauges(b.ctx)!.gauge).toBe(6);
    b.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    expect(fictionGauges(b.ctx)!.gauge).toBe(9);
    expect(scenarioGauges(b.ctx)[0]).toMatchObject({ id: 'fictionGauge', label: '戰意值', value: 9, max: 100 });
  });

  it('enters 戰意洶湧 at a full gauge: 30% Energy past the cap, +50% and +30% Break damage taken', () => {
    const b = sim(scenario(), ['1102'], twoEnemies);
    const e1 = enemyIndex(b, NORMAL);
    const maxEnergy = b.defs[0].maxEnergy;
    b.st.units[0].energy = maxEnergy;
    fictionGauges(b.ctx)!.gauge = 99;
    b.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    const state = fictionGauges(b.ctx)!;
    expect(state.fever).toBe(true);
    expect(state.fevers).toBe(1);
    expect(b.st.units[0].energy).toBeCloseTo(maxEnergy * 1.3, 9);
    expect(getStats(b, e1).VULN).toBeCloseTo(0.5, 9);
    expect(getStats(b, e1).BREAK_VULN).toBeCloseTo(0.3, 9);
    expect(scenarioGauges(b.ctx)[0].label).toBe('戰意洶湧');
  });

  it('banks 戰潮復歸 during 戰意洶湧 and returns it when the phase ends', () => {
    const b = sim(scenario(), ['1102'], twoEnemies);
    const state = fictionGauges(b.ctx)!;
    const e1 = enemyIndex(b, NORMAL);
    state.gauge = 100;
    b.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    expect(state.fever).toBe(true);
    for (let k = 0; k < 20; k++) b.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    expect(state.reflow).toBe(30);
    expect(state.gauge).toBe(100);
    b.st.totalAv = state.feverEndAv;
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(state.fever).toBe(false);
    expect(state.gauge).toBe(30);
    expect(state.reflow).toBe(0);
    expect(getStats(b, e1).VULN ?? 0).toBe(0);
  });

  it('stacks 爆裂 on basic / ultimate targets and detonates it at the target turn start or on defeat', () => {
    const b = sim(scenario(), ['1102'], [{ enemyId: BOSS, level: 85, hpMult: 1000 }]);
    const boss = enemyIndex(b, BOSS);
    b.ctx.emit({ type: 'beforeAttack', unit: 0, targets: [boss], kind: 'skill' });
    expect(b.ctx.status(boss, BURST_STATUS_ID)).toBeUndefined();
    for (let k = 0; k < 4; k++) b.ctx.emit({ type: 'beforeAttack', unit: 0, targets: [boss], kind: 'basic' });
    expect(b.ctx.status(boss, BURST_STATUS_ID)?.stacks).toBe(3);
    // Three layers are 105% of the holder's max HP: the detonation alone defeats it.
    const hpBefore = b.st.units[boss].hp;
    b.ctx.emit({ type: 'turnStart', unit: boss, extra: false });
    expect(hpBefore - b.st.units[boss].hp).toBeCloseTo(hpBefore, 6);
    expect(b.st.units[boss].alive).toBe(false);
    expect(b.ctx.status(boss, BURST_STATUS_ID)).toBeUndefined();
    expect(fictionGauges(b.ctx)!.bursts).toBe(1);
    expect(fictionGauges(b.ctx)!.gauge).toBe(3);

    // A defeated holder detonates too: the stacks are read from the module's own record,
    // because the engine clears a unit's statuses before `unitDown` is emitted.
    const dying = sim(scenario(), ['1102'], [{ enemyId: BOSS, level: 85 }]);
    const weak = enemyIndex(dying, BOSS);
    dying.ctx.emit({ type: 'beforeAttack', unit: 0, targets: [weak], kind: 'ult' });
    dying.ctx.emit({ type: 'unitDown', unit: weak, source: 0 });
    expect(fictionGauges(dying.ctx)!.bursts).toBe(1);
    expect(fictionGauges(dying.ctx)!.gauge).toBe(3);
  });

  it('spreads a detonation to adjacent enemies and lets Skills trigger it during 戰意洶湧 (显化)', () => {
    const b = sim(scenario(), ['1102'], twoEnemies);
    const e1 = enemyIndex(b, NORMAL);
    const e2 = e1 + 1;
    const state = fictionGauges(b.ctx)!;
    state.gauge = 100;
    b.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    expect(state.fever).toBe(true);
    b.ctx.emit({ type: 'beforeAttack', unit: 0, targets: [e1], kind: 'basic' });
    const hp1 = b.st.units[e1].hp;
    const hp2 = b.st.units[e2].hp;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e1] });
    expect(hp1 - b.st.units[e1].hp).toBeCloseTo(0.35 * b.st.units[e1].maxHp, 6);
    expect(hp2 - b.st.units[e2].hp).toBeCloseTo(0.25 * 0.35 * b.st.units[e1].maxHp, 6);
    expect(state.bursts).toBe(1);
  });

  it('halves kill Energy (overridable) and stops the clock at the turn limit of the stage', () => {
    expect(moduleOf(sim(scenario()), FICTION_MODULE_ID).energyGain?.(sim(scenario()).ctx, 0, 10, '擊敗敵人')).toBe(5);
    const custom = sim(scenario({ fiction: { killEnergyRatio: 1, feverDurationAv: 50 } }));
    expect(moduleOf(custom, FICTION_MODULE_ID).energyGain?.(custom.ctx, 0, 10, '擊敗敵人')).toBe(10);
    fictionGauges(custom.ctx)!.gauge = 100;
    custom.ctx.emit({ type: 'unitDown', unit: enemyIndex(custom, NORMAL), source: 0 });
    expect(fictionGauges(custom.ctx)!.feverEndAv).toBe(50);
    expect(scenarioCycleLimit(scenario())).toEqual({ maxCycles: 4, outcome: 'limit' });
  });
});

describe('Apocalyptic Shadow: 堅防守備', () => {
  const effects = () => season('doom', '3024').effects;
  const scenario = (over: Partial<ScenarioConfig> = {}): ScenarioConfig => ({ mode: 'doom', seasonId: 3024, stageId: 30244, effects: effects(), ...over });

  it('marks the stage bosses as holders: −50% damage taken until broken, +100% while broken', () => {
    const b = sim(scenario(), ['1102'], [{ enemyId: DOOM_BOSS, level: 85 }]);
    const boss = enemyIndex(b, DOOM_BOSS);
    expect(moduleOf(b, DOOM_MODULE_ID).name).toBe('末日幻影・堅防守備');
    expect(getStats(b, boss).DMG_REDUCTION).toBeCloseTo(0.5, 9);
    b.ctx.emit({ type: 'battleStart' });
    expect(b.ctx.status(boss, STALWART_STATUS_ID)?.name).toBe('堅防守備');
    b.st.units[boss].broken = true;
    b.ctx.touch(boss);
    expect(getStats(b, boss).VULN).toBeCloseTo(1, 9);
    const custom = sim(scenario({ doom: { dmgReduction: 0.3, brokenVuln: 0.4 } }), ['1102'], [{ enemyId: DOOM_BOSS, level: 85 }]);
    expect(getStats(custom, enemyIndex(custom, DOOM_BOSS)).DMG_REDUCTION).toBeCloseTo(0.3, 9);
  });

  it('breaks the guard on weakness break: all allies are cleansed and advanced, the season vuln stays', () => {
    const b = sim(scenario(), ['1102', '1101'], [{ enemyId: DOOM_BOSS, level: 85 }]);
    const boss = enemyIndex(b, DOOM_BOSS);
    b.ctx.emit({ type: 'battleStart' });
    b.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun' }, 0);
    b.st.units[0].av = 500;
    b.st.units[1].av = 500;
    b.ctx.emit({ type: 'break', target: boss, source: 0, element: 'Quantum' });
    expect(b.ctx.status(boss, STALWART_STATUS_ID)).toBeUndefined();
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    expect(b.st.units[0].av).toBeCloseTo(500 - 10000 / b.st.units[0].spd, 6);
    expect(b.st.units[1].av).toBeLessThan(500);
    expect(getStats(b, boss).BASIC_VULN).toBeCloseTo(0.25, 9);
    expect(getStats(b, boss).ELATION_VULN).toBeCloseTo(0.15, 9);
    // The enemy recovers from break right before its turn: the guard returns with it.
    b.ctx.emit({ type: 'turnStart', unit: boss, extra: false });
    expect(b.ctx.status(boss, STALWART_STATUS_ID)).toBeDefined();
  });

  it('reports the inferred advance and needs the stage row to mark holders', () => {
    const info = getScenarioEffectSupport(effects()[0], scenarioContextOf(scenario()));
    expect(info.status).toBe('full');
    expect(info.note).toContain('行動提前 100%（文本未給出數值，按全條拉條推定）');
    const noStage = resolveDoomRules(effects(), { mode: 'doom' })!;
    expect(noStage.bossIds.size).toBe(0);
    expect(noStage.vuln.map((vuln) => vuln.label)).toEqual(['普攻', '歡愉']);
    expect(getScenarioEffectSupport(effects()[0], { mode: 'doom' }).status).toBe('partial');
  });

  it('parses other seasons by fixed clauses and lists what it does not model', () => {
    const older = '拥有【坚防守备】的敌方单位被弱点击破时，使我方全体行动提前100%并激活终结技。\n敌方全体受到的追加攻击伤害提高15%，反击伤害额外提高25%。';
    const rules = resolveDoomRules([{ name: '兵锋仙客', desc: older }], { mode: 'doom' })!;
    expect(rules.advance).toBe(1);
    expect(rules.advanceInferred).toBe(false);
    expect(rules.cleanse).toBeUndefined();
    expect(rules.vuln.map((vuln) => vuln.label)).toEqual(['追加攻擊', '反擊']);
    expect(rules.vuln.map((vuln) => vuln.stat)).toEqual(['FUA_VULN', 'COUNTER_VULN']);
    expect(rules.vuln.map((vuln) => vuln.value)).toEqual([0.15, 0.25]);
    expect(rules.activateUlt).toBe(true);
    expect(rules.unmodelled).toEqual([]);
    // A vulnerability clause with no damage zone in the engine is still listed as unmodelled.
    const unknown = resolveDoomRules([{ name: '測試', desc: '敌方全体受到的追加攻击伤害提高15%，附加伤害提高25%。' }], { mode: 'doom' })!;
    expect(unknown.vuln.map((vuln) => vuln.label)).toEqual(['追加攻擊']);
    expect(unknown.unmodelled.length).toBe(1);
    const heal = resolveDoomRules([{ name: '支配指挥', desc: '拥有【坚防守备】的敌方单位被弱点击破时，使我方全体解除控制状态、恢复战技点并激活终结技。\n我方全体受到的回复量提高50%。' }], { mode: 'doom' })!;
    expect(heal.skillPoint).toBe(true);
    expect(heal.healReceived).toBe(0.5);
    expect(heal.unmodelled).toEqual([]);
  });
});

describe('Anomaly Arbitration: stage mechanics and level structure', () => {
  it('maps a level to its mechanics and reports the rows it cannot model', () => {
    const selection = peakSelection({ mode: 'peak', seasonId: 1, stageId: '104' })!;
    const resolved = resolvePeakMechanics(selection);
    expect(resolved.mechanics.map((entry) => [entry.id, entry.kind, entry.name])).toEqual([[3033003, 'backlash', '反相'], [3033005, 'drain', '吸能'], [3033017, 'crack', '龟裂']]);
    expect(resolved.mechanics.map((entry) => entry.params)).toEqual([[0.02], [2, 10], [expect.closeTo(0.008, 6)]]);
    expect(resolved.unmodelled).toEqual([]);
    expect(resolved.mechanics[2].desc).toContain('每层使持有者在受到攻击后额外损失最大生命值0.8%的生命值');
    const mixed = resolvePeakMechanics(peakSelection({ mode: 'peak', seasonId: 1, stageId: '103' })!);
    expect(mixed.mechanics.map((entry) => entry.kind)).toEqual(['backlash', 'ward']);
    expect(mixed.unmodelled).toEqual([]);
  });

  it('applies 韌甲: 2 layers of −15%, one per break, reset per phase only for the + variants', () => {
    const b = peakBattle([mechanic(3033001, 'armor', '韧甲', [2, 0.15])]);
    const boss = enemyIndex(b, BOSS);
    b.ctx.emit({ type: 'battleStart' });
    expect(getStats(b, boss).DMG_REDUCTION).toBeCloseTo(0.3, 9);
    expect(b.ctx.status(boss, 'scenario:peakArmor')?.stacks).toBe(2);
    b.ctx.emit({ type: 'break', target: boss, source: 0, element: 'Fire' });
    expect(getStats(b, boss).DMG_REDUCTION).toBeCloseTo(0.15, 9);
    expect(b.ctx.status(boss, 'scenario:peakArmor')?.stacks).toBe(1);
    b.ctx.emit({ type: 'phaseChange', unit: boss, phase: 1 });
    expect(getStats(b, boss).DMG_REDUCTION).toBeCloseTo(0.15, 9);
    const plus = peakBattle([mechanic(3033028, 'armor', '韧甲+', [3, 0.15], true)]);
    const other = enemyIndex(plus, BOSS);
    plus.ctx.emit({ type: 'break', target: other, source: 0, element: 'Fire' });
    plus.ctx.emit({ type: 'phaseChange', unit: other, phase: 1 });
    expect(getStats(plus, other).DMG_REDUCTION).toBeCloseTo(0.45, 9);
  });

  it('applies 吸能, 反相 and 挑衅 on every enemy hit by an ally attack', () => {
    const b = peakBattle([mechanic(3033005, 'drain', '吸能', [2, 10]), mechanic(3033003, 'backlash', '反相', [0.02]), mechanic(3033023, 'provoke', '挑衅', [2])]);
    const boss = enemyIndex(b, BOSS);
    b.st.units[0].energy = 50;
    const hp = b.st.units[0].hp;
    for (let k = 0; k < 2; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.st.units[0].energy).toBe(46);
    expect(hp - b.st.units[0].hp).toBeCloseTo(0.04 * b.st.units[0].maxHp, 6);
    expect(b.st.units[boss].extraNext).toBe(true);
    b.ctx.emit({ type: 'turnStart', unit: boss, extra: true });
    b.ctx.emit({ type: 'unitDown', unit: boss, source: 0 });
    expect(b.st.units[0].energy).toBe(56);
    b.st.units[0].energy = b.defs[0].maxEnergy;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.st.units[0].energy).toBe(b.defs[0].maxEnergy);
  });

  it('applies 滋扰 and 龟裂 on allies hit by an enemy attack, and clears 龟裂 through another ally heal', () => {
    const b = peakBattle([mechanic(3033025, 'harass', '滋扰', [0.5, 0.5]), mechanic(3033017, 'crack', '龟裂', [0.008])]);
    const hp0 = b.st.units[0].hp;
    const av0 = b.st.units[0].av;
    b.ctx.emit({ type: 'afterAttack', unit: enemyIndex(b, BOSS), kind: 'basic', targets: [0, 1] });
    expect(b.st.units[0].av - av0).toBeCloseTo((0.5 * b.rules.cycleAv) / b.st.units[0].spd, 6);
    expect(b.ctx.status(0, 'scenario:peakCrack')?.stacks).toBe(1);
    expect(hp0 - b.st.units[0].hp).toBeCloseTo(0.008 * b.st.units[0].maxHp, 6);
    b.ctx.emit({ type: 'afterAttack', unit: enemyIndex(b, BOSS), kind: 'basic', targets: [0] });
    expect(b.ctx.status(0, 'scenario:peakCrack')?.stacks).toBe(2);
    b.ctx.emit({ type: 'heal', source: 1, target: 0, amount: 10 });
    expect(b.ctx.status(0, 'scenario:peakCrack')).toBeUndefined();
    expect(b.ctx.status(1, 'scenario:peakCrack')).toBeUndefined();
  });

  it('applies the static mechanics relative to the same battle without them', () => {
    const baseline = createSimulation({ team: team(PEAK_TEAM), enemies: PEAK_ENEMIES, scenario: { mode: 'peak' } }, { ...IDLE, startEnergyRatio: 0.5 });
    const b = peakBattle([
      mechanic(3033056, 'allySteady', '沉毅', [0.1, 0.1]),
      mechanic(3033092, 'healDown', '破军', [0.7]),
      mechanic(3033071, 'guardLayers', '鳞甲', [20, 0.03], true),
      mechanic(3033093, 'startHpLoss', '残秽', [0.5]),
      mechanic(3033058, 'allyTurnHpLoss', '血嗜', [500]),
      mechanic(3033051, 'speedShift', '均衡', [1, 0.2, 1, 0.15]),
      mechanic(3033041, 'ultStacks', '桎梏', [2, 0.1]),
      mechanic(3033069, 'speedStacks', '激怒', [0.3, 4]),
    ]);
    const boss = enemyIndex(b, BOSS);
    const stat = (battle: Battle, unit: number, key: 'DMG_P' | 'DMG_REDUCTION' | 'OHB' | 'SPD') => getStats(battle, unit)[key] ?? 0;
    b.ctx.emit({ type: 'battleStart' });
    const maxHp = b.st.units[0].maxHp;
    expect(b.st.units[0].hp).toBeCloseTo(maxHp * 0.5, 6);
    expect(stat(b, 0, 'DMG_P') - stat(baseline, 0, 'DMG_P')).toBeCloseTo(-0.3, 9);
    expect(stat(b, 0, 'DMG_REDUCTION') - stat(baseline, 0, 'DMG_REDUCTION')).toBeCloseTo(0.1, 9);
    expect(stat(b, 0, 'OHB') - stat(baseline, 0, 'OHB')).toBeCloseTo(-0.7, 9);
    expect(stat(b, boss, 'DMG_REDUCTION') - stat(baseline, boss, 'DMG_REDUCTION')).toBeCloseTo(0.6, 9);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(stat(b, boss, 'DMG_REDUCTION') - stat(baseline, boss, 'DMG_REDUCTION')).toBeCloseTo(0.57, 9);

    const fastest = stat(baseline, 0, 'SPD') >= stat(baseline, 1, 'SPD') ? 0 : 1;
    const slowest = 1 - fastest;
    expect(b.ctx.status(fastest, 'scenario:peakShift')?.stats?.SPD_P).toBe(-0.2);
    expect(b.ctx.status(slowest, 'scenario:peakShift')?.stats?.SPD_P).toBe(0.15);

    const enemySpeed = stat(b, boss, 'SPD');
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(stat(b, boss, 'SPD')).toBeCloseTo(enemySpeed * 1.3, 6);
    expect(b.ctx.status(0, 'scenario:peakDamp')?.stacks).toBe(1);
    b.ctx.emit({ type: 'turnStart', unit: boss, extra: false });
    expect(stat(b, boss, 'SPD')).toBeCloseTo(enemySpeed, 6);

    // 血嗜 is a flat loss that can be lethal: at the half HP that 残秽 left, 500 defeats the character
    // (the engine settles the outcome after the turn-start event, as for a lethal DoT).
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[0].alive).toBe(false);
    const fresh = peakBattle([mechanic(3033058, 'allyTurnHpLoss', '血嗜', [500])]);
    fresh.ctx.emit({ type: 'battleStart' });
    const full = fresh.st.units[0].hp;
    fresh.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(full - fresh.st.units[0].hp).toBe(500);
    expect(fresh.st.units[0].alive).toBe(true);
  });

  it('fills parameter citations of a game text with the row values', () => {
    expect(fillParams('敌方目标初始拥有#1[i]层【韧甲】，每层使敌方目标受到的伤害降低#2[i]%', [2, 0.15])).toBe('敌方目标初始拥有2层【韧甲】，每层使敌方目标受到的伤害降低15%');
    expect(fillParams('随机造成#1[i]%或者#2[i]%的行动延后', [0.05, 0.1])).toBe('随机造成5%或者10%的行动延后');
    expect(fillParams('额外损失最大生命值#1[f1]%的生命值', [0.007999999])).toBe('额外损失最大生命值0.8%的生命值');
    expect(fillParams('受到#9[i]点伤害', [1])).toBe('受到#9[i]点伤害');
  });

  it('runs the season structure: knight levels, king level, 絕境 difficulty, cycle limits and stars', () => {
    const seasonCtx = { mode: 'peak' as const, seasonId: 12 };
    const knight = peakSelection({ ...seasonCtx, stageId: '1203' })!;
    expect(resolvePeakMechanics(knight).mechanics.map((entry) => entry.kind)).toEqual(['startHpLoss', 'allySteady']);
    expect(peakCycleLimit(knight)).toBe(6);
    expect(peakChain(knight)).toEqual([1201, 1202, 1203, 1204]);
    expect(peakCycleLimit(peakSelection({ ...seasonCtx, stageId: '1204' })!)).toBe(6);
    const hard = peakSelection({ ...seasonCtx, stageId: PEAK_HARD_KEY })!;
    expect(hard.hard).toBe(true);
    expect(peakCycleLimit(hard)).toBe(2);
    expect(resolvePeakMechanics(hard).mechanics.map((entry) => entry.kind)).toEqual(['startHpLoss', 'speedShift', 'guardLayers']);
    expect(scenarioCycleLimit({ ...seasonCtx, stageId: PEAK_HARD_KEY })).toEqual({ maxCycles: 2, outcome: 'lose' });
    expect(peakStars([3, 5, 0, 0, 0], true, 2)).toBe(3);
    expect(peakStars([3, 5, 0, 0, 0], true, 4)).toBe(2);
    expect(peakStars([3, 5, 0, 0, 0], true, 6)).toBe(1);
    expect(peakStars([3, 5, 0, 0, 0], false, 6)).toBe(0);
    expect(peakSelection({ mode: 'peak' })).toBeUndefined();
  });
});
