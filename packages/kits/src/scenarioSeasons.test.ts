import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver, createBattle, getStats, ultReady, type DamageKind, type Module, type UnitDef } from '../../engine/src/index.ts';
import { loadScenarioCatalog, type ScenarioMode } from '../../data/src/index.ts';
import {
  buildPeakModule,
  buildTeamDefs,
  createSimulation,
  DESPAIR_STATUS_ID,
  fictionGauges,
  FICTION_MODULE_ID,
  getScenarioEffectSupport,
  MOC_MODULE_ID,
  mocGauges,
  PEAK_HARD_KEY,
  peakChain,
  peakPluginMechanics,
  peakSelection,
  resolveDoomRules,
  resolvePeakMechanics,
  scenarioCycleLimit,
  scenarioContextOf,
  SIM_RULES,
  SUPPORTED_CHARACTER_IDS,
  STALWART_STATUS_ID,
  turbulenceRule,
  type PeakMechanic,
  type ScenarioConfig,
  type ScenarioEffectEntry,
  type SimConfig,
} from './index.ts';

/**
 * Season-by-season coverage of the four modes: every rule of the table is checked once against
 * the crawled stage it belongs to, and every season of the catalog runs a whole battle.
 */

const NORMAL = '1002011';
const ELITE = '1003010';
const BOSS = '1004010';
const DOOM_BOSS = '401401304';
const IDLE = { log: false, techniques: false, battleStart: false, startEnergyRatio: 0 } as const;

let catalog: Record<ScenarioMode, { id: string; label: string; effects: ScenarioEffectEntry[]; stages: { key: string }[] }[]>;
beforeAll(async () => {
  catalog = (await loadScenarioCatalog()) as typeof catalog;
});
const season = (mode: ScenarioMode, id: string) => catalog[mode].find((entry) => entry.id === id)!;
/** The configuration of a crawled season with its first stage selected. */
const seasonScenario = (mode: ScenarioMode, id: string): ScenarioConfig => {
  const entry = season(mode, id);
  return { mode, seasonId: entry.id, stageId: entry.stages[0].key, effects: entry.effects };
};

const team = (ids: string[]): SimConfig['team'] => ids.map((characterId) => ({ characterId, technique: false }));
const sim = (scenario: ScenarioConfig, ids = ['1102'], enemies: SimConfig['enemies'] = [{ enemyId: NORMAL, level: 85 }]) =>
  createSimulation({ team: team(ids), enemies, scenario }, IDLE);
type Battle = ReturnType<typeof createSimulation>;
const enemyIndex = (b: Battle, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));
const moduleOf = (b: Battle, id: string): Module => b.mods[0].find((module) => module.id === id)!;
const emptyMods = () => ({ dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 });
const hit = (kind: DamageKind) => ({ kind, element: 'Quantum' as const, scaling: { ATK: 1 } });
const ctxOf = (scenario: ScenarioConfig) => scenarioContextOf(scenario);

describe('Memory of Chaos: every season of the table', () => {
  it('models 28 seasons and leaves the 8 summoning ones unmodelled', () => {
    const byStatus: Record<string, string[]> = { full: [], partial: [], none: [] };
    for (const entry of catalog.moc) {
      const scenario = seasonScenario('moc', entry.id);
      byStatus[getScenarioEffectSupport(entry.effects[0], ctxOf(scenario)).status].push(`${entry.id} ${entry.effects[0].name.replace(/<[^>]+>/g, '')}`);
    }
    expect(byStatus.none.map((name) => name.split(' ')[0])).toEqual(['1025', '1020', '1015', '1012', '1004', '1003', '1002', '1001']);
    expect(byStatus.full).toHaveLength(24);
    expect(byStatus.partial.map((name) => name.split(' ')[0])).toEqual(['1028', '1023', '1018', '1017', '1013', '1005']);
  });

  it('reads each rule from its own stage row and refuses to run without one', () => {
    const swept = season('moc', '1032');
    const withStage = seasonScenario('moc', '1032');
    expect(turbulenceRule(swept.effects[0], ctxOf(withStage))).toMatchObject({ trigger: 'ult', cap: 20, damage: { normal: 0.12, elite: 0.02, boss: 0.012 } });
    expect(turbulenceRule(swept.effects[0])).toBeUndefined();
    expect(getScenarioEffectSupport(swept.effects[0]).status).toBe('partial');
    expect(getScenarioEffectSupport(swept.effects[0]).note).toContain('需要選擇具體混沌回憶關卡');
  });

  it('值日行動 (1032): +2 per ultimate up to 20, +50% CRIT DMG on ultimates', () => {
    const scenario = seasonScenario('moc', '1032');
    const b = sim(scenario);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(mocGauges(b.ctx)).toMatchObject({ gauge: 4, cap: 20, unit: 'segments' });
    for (let k = 0; k < 20; k++) b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(mocGauges(b.ctx)!.gauge).toBe(20);
    const ult = emptyMods();
    moduleOf(b, MOC_MODULE_ID).modifyHit?.(b.ctx, 0, ult, 1, hit('ult'));
    expect(ult.critDmg).toBeCloseTo(0.5, 9);
    const skill = emptyMods();
    moduleOf(b, MOC_MODULE_ID).modifyHit?.(b.ctx, 0, skill, 1, hit('skill'));
    expect(skill.critDmg).toBe(0);
  });

  it('演劇終焉 (1031): every attack adds a Punchline and a charge point; the volley hits all enemies by the charge', () => {
    const scenario = seasonScenario('moc', '1031');
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85 }, { enemyId: NORMAL, level: 85 }], scenario }, { ...IDLE, log: true });
    const boss = enemyIndex(b, BOSS);
    const normal = enemyIndex(b, NORMAL);
    for (let k = 0; k < 3; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.st.punchlines).toBe(3);
    expect(mocGauges(b.ctx)).toMatchObject({ gauge: 3, cap: 20, unit: 'charge' });
    const hpBoss = b.st.units[boss].hp;
    const hpNormal = b.st.units[normal].hp;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    // 3 charge points × 0.72% of a boss, × 2.4% of a normal enemy: one hit each.
    expect(hpBoss - b.st.units[boss].hp).toBeCloseTo(3 * 0.0072 * b.st.units[boss].maxHp, 5);
    expect(hpNormal - b.st.units[normal].hp).toBeCloseTo(3 * 0.024 * b.st.units[normal].maxHp, 5);
    expect(mocGauges(b.ctx)).toMatchObject({ gauge: 0, volleys: 1 });
  });

  it('網路謎蹤 (1030): 5 Punchlines at a cycle start become 5 charge points and one random enemy takes the hit', () => {
    const scenario = seasonScenario('moc', '1030');
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85 }], scenario }, IDLE);
    const boss = enemyIndex(b, BOSS);
    const hp = b.st.units[boss].hp;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(b.st.punchlines).toBe(5);
    // The Punchlines are gained first, then the volley: 5 × 0.36% of the boss (the row stores the ratio as float32).
    expect(hp - b.st.units[boss].hp).toBeCloseTo(5 * 0.0036 * b.st.units[boss].maxHp, 3);
    expect(mocGauges(b.ctx)!.volleys).toBe(1);
  });

  it('堤潰蟻穴 (1029): +4 Skill Points per wave, and a Skill that is cast and spends a point counts once', () => {
    const scenario = seasonScenario('moc', '1029');
    const b = sim(scenario);
    b.st.sp = 0;
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(b.st.sp).toBe(4);
    b.ctx.emit({ type: 'sp', delta: -1, unit: 0 });
    b.ctx.emit({ type: 'afterAction', unit: 0, kind: 'skill' });
    expect(mocGauges(b.ctx)!.gauge).toBe(1);
    b.ctx.emit({ type: 'sp', delta: -1, unit: 0 });
    expect(mocGauges(b.ctx)!.gauge).toBe(2);
  });

  it('猴子把戲 (1028): +1 for hitting a weak elite, and one more when it breaks', () => {
    const scenario = seasonScenario('moc', '1028');
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: ELITE, level: 85 }, { enemyId: NORMAL, level: 85 }], scenario }, IDLE);
    const elite = enemyIndex(b, ELITE);
    const normal = enemyIndex(b, NORMAL);
    const element = b.defs[0].element;
    // Seele (Quantum) against enemies whose weaknesses the fixture decides: force the weakness for the test.
    b.defs[elite].enemy!.weaknesses.push(element);
    b.defs[normal].enemy!.weaknesses.push(element);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [elite, normal] });
    expect(mocGauges(b.ctx)!.gauge).toBe(1);
    b.ctx.emit({ type: 'break', target: normal, source: 0, element });
    expect(mocGauges(b.ctx)!.gauge).toBe(1);
    b.ctx.emit({ type: 'break', target: elite, source: 0, element });
    expect(mocGauges(b.ctx)!.gauge).toBe(2);
  });

  it('範疇錯誤 (1027): +40% DMG for summon owners and their summons; one volley hit per enemy plus one per summon (at most two)', () => {
    const scenario = seasonScenario('moc', '1027');
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85, hpMult: 1000 }], scenario }, { ...IDLE, log: true });
    const lonely = emptyMods();
    // Seele owns no summon: no bonus, and the volley is a single hit per enemy.
    moduleOf(b, MOC_MODULE_ID).modifyHit?.(b.ctx, 0, lonely, 1, hit('basic'));
    expect(lonely.dmgBoost).toBe(0);
    expect(getStats(b, 0).DMG_P ?? 0).toBeLessThan(0.4);
    const hp = b.st.units[enemyIndex(b, BOSS)].hp;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(hp - b.st.units[enemyIndex(b, BOSS)].hp).toBeCloseTo(0.025 * b.st.units[enemyIndex(b, BOSS)].maxHp, 6);
  });

  it('創世之柱 (1026): +1 per character Skill and per memosprite attack', () => {
    const scenario = seasonScenario('moc', '1026');
    const b = sim(scenario);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [enemyIndex(b, NORMAL)] });
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(b, NORMAL)] });
    expect(mocGauges(b.ctx)!.gauge).toBe(1);
    // Castorice's memosprite is a unit of its own, flagged in its definition.
    const withMemo = sim(seasonScenario('moc', '1026'), ['1407']);
    const memo = withMemo.defs.findIndex((def) => def.memosprite);
    expect(memo).toBeGreaterThan(0);
    withMemo.ctx.emit({ type: 'afterAttack', unit: memo, kind: 'basic', targets: [enemyIndex(withMemo, NORMAL)] });
    expect(mocGauges(withMemo.ctx)!.gauge).toBe(1);
    withMemo.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(withMemo, NORMAL)] });
    expect(mocGauges(withMemo.ctx)!.gauge).toBe(1);
  });

  it('赤月吞狼 (1024): the first character\'s ultimate marks it and its memosprites; a holder\'s attack adds 2', () => {
    const scenario = seasonScenario('moc', '1024');
    const b = sim(scenario, ['1102', '1101']);
    b.ctx.emit({ type: 'ult', unit: 1, targets: [] });
    expect(b.ctx.status(1, 'scenario:mocMark')).toBeUndefined();
    const dmgBefore = getStats(b, 0).DMG_P ?? 0;
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.ctx.status(0, 'scenario:mocMark')?.remaining).toBe(1);
    expect((getStats(b, 0).DMG_P ?? 0) - dmgBefore).toBeCloseTo(0.4, 9);
    b.ctx.emit({ type: 'afterAttack', unit: 1, kind: 'basic', targets: [enemyIndex(b, NORMAL)] });
    expect(mocGauges(b.ctx)!.gauge).toBe(0);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(b, NORMAL)] });
    expect(mocGauges(b.ctx)!.gauge).toBe(2);
  });

  it('彼岸之息 (1023): a Skill implants a weakness the target lacks; extra volley hits per weakness above three', () => {
    const scenario = seasonScenario('moc', '1023');
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85, hpMult: 1000 }], scenario }, IDLE);
    const boss = enemyIndex(b, BOSS);
    const before = b.defs[boss].enemy!.weaknesses.length + b.st.units[boss].extraWeaknesses.length;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [boss] });
    expect(b.defs[boss].enemy!.weaknesses.length + b.st.units[boss].extraWeaknesses.length).toBe(before + 1);
    const hp = b.st.units[boss].hp;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    // One hit of the boss ratio (1.5%), plus one per weakness beyond three.
    expect(hp - b.st.units[boss].hp).toBeCloseTo((1 + Math.max(0, before + 1 - 3)) * 0.015 * b.st.units[boss].maxHp, 5);
  });

  it('出故鄉記 (1022): +30% max HP; being attacked heals 5% and adds a segment, losing HP heals 10% and adds two', () => {
    const scenario = seasonScenario('moc', '1022');
    const b = sim(scenario);
    expect(getStats(b, 0).HP_P).toBeCloseTo(0.3, 9);
    b.st.units[0].hp = 1000;
    b.ctx.emit({ type: 'afterAttack', unit: enemyIndex(b, NORMAL), kind: 'basic', targets: [0] });
    expect(b.st.units[0].hp).toBeCloseTo(1000 + 0.05 * b.st.units[0].maxHp, 6);
    expect(mocGauges(b.ctx)!.gauge).toBe(1);
    b.ctx.emit({ type: 'hpLoss', unit: 0, amount: 300, source: 0, consumed: true });
    expect(b.st.units[0].hp).toBeCloseTo(1000 + 0.15 * b.st.units[0].maxHp, 6);
    expect(mocGauges(b.ctx)!.gauge).toBe(3);
    // "每次攻擊只可觸發 1 次": a second HP loss in the same turn does nothing.
    b.ctx.emit({ type: 'hpLoss', unit: 0, amount: 300, source: 0, consumed: true });
    expect(mocGauges(b.ctx)!.gauge).toBe(3);
  });

  it('創世紛爭 (1021): +20% Energy past the cap for every ally at each cycle start', () => {
    const b = sim(seasonScenario('moc', '1021'), ['1102', '1101']);
    b.st.units[0].energy = b.defs[0].maxEnergy;
    b.st.units[1].energy = 0;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy * 1.2, 9);
    expect(b.st.units[1].energy).toBeCloseTo(b.defs[1].maxEnergy * 0.2, 9);
  });

  it('與夢共舞 (1019) keeps its segments across the volley; 鱗淵潮動 (1018) delays on break and gives elites two', () => {
    const kept = sim(seasonScenario('moc', '1019'));
    const normal = enemyIndex(kept, NORMAL);
    kept.ctx.emit({ type: 'break', target: normal, source: 0, element: 'Quantum' });
    kept.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(mocGauges(kept.ctx)).toMatchObject({ gauge: 1, volleys: 1 });

    const tide = createSimulation({ team: team(['1102']), enemies: [{ enemyId: ELITE, level: 85 }], scenario: seasonScenario('moc', '1018') }, IDLE);
    const elite = enemyIndex(tide, ELITE);
    const distance = tide.st.units[elite].av;
    tide.ctx.emit({ type: 'break', target: elite, source: 0, element: 'Quantum' });
    expect(mocGauges(tide.ctx)!.gauge).toBe(3);
    expect(tide.st.units[elite].av - distance).toBeCloseTo(0.3 * 10000 / tide.st.units[elite].spd, 3);
    expect(turbulenceRule(season('moc', '1018').effects[0], ctxOf(seasonScenario('moc', '1018')))!.damage).toEqual({ normal: 0.3, elite: 0.05, boss: 0.03 });
  });

  it('夢中之夢 (1014) stacks +5% DMG on the party and pays 25% Energy at the sixth layer; 長眠不醒 (1017) stacks +8% and keeps them', () => {
    const dream = sim(seasonScenario('moc', '1014'), ['1102', '1101']);
    const maxEnergy = dream.defs[1].maxEnergy;
    const dmg = () => getStats(dream, 1).DMG_P ?? 0;
    const dmgBefore = dmg();
    dream.st.units[1].energy = 0;
    for (let k = 0; k < 5; k++) dream.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(dream, NORMAL)] });
    expect(dmg() - dmgBefore).toBeCloseTo(0.25, 9);
    expect(dream.st.units[1].energy).toBe(0);
    dream.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(dream, NORMAL)] });
    expect(dream.st.units[1].energy).toBeCloseTo(maxEnergy * 0.25, 9);
    expect(dmg()).toBeCloseTo(dmgBefore, 9);

    const sleep = sim(seasonScenario('moc', '1017'), ['1102', '1101']);
    const sleepDmg = () => getStats(sleep, 1).DMG_P ?? 0;
    const sleepBefore = sleepDmg();
    for (let k = 0; k < 9; k++) sleep.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(sleep, NORMAL)] });
    expect(sleepDmg() - sleepBefore).toBeCloseTo(6 * 0.08, 9);
    sleep.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(sleepDmg()).toBeCloseTo(sleepBefore, 9);
  });

  it('白夜夢國記 (1013): every enemy takes +5% per layer, a wave start clears them', () => {
    const b = sim(seasonScenario('moc', '1013'), ['1102'], [{ enemyId: NORMAL, level: 85 }, { enemyId: ELITE, level: 85 }]);
    for (let k = 0; k < 3; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(b, NORMAL)] });
    expect(getStats(b, enemyIndex(b, NORMAL)).VULN).toBeCloseTo(0.15, 9);
    expect(getStats(b, enemyIndex(b, ELITE)).VULN).toBeCloseTo(0.15, 9);
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(getStats(b, enemyIndex(b, NORMAL)).VULN ?? 0).toBe(0);
  });

  it('重燃之光 (1010): ten random debuffs among the enemies and a Hunt / Destruction ally acts at once', () => {
    // Seele (Hunt) is the only Hunt / Destruction ally of the pair, so she is the one who acts.
    const b = createSimulation({ team: team(['1102', '1101']), enemies: [{ enemyId: NORMAL, level: 85, count: 2 }], scenario: seasonScenario('moc', '1010') }, { ...IDLE, seed: 1 });
    const debuffs = () => b.st.units.flatMap((unit) => unit.statuses).filter((status) => status.id.startsWith('scenario:mocDebuff:')).reduce((sum, status) => sum + status.stacks, 0);
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(debuffs()).toBe(10);
    expect(b.st.units[0].extraNext).toBe(true);
    expect(b.st.units[1].extraNext).toBe(false);
    const spd = b.st.units.find((unit) => unit.statuses.some((status) => status.id === 'scenario:mocDebuff:spd'));
    expect(spd).toBeDefined();
  });

  it('飲月之亂 (1008): each ultimate adds a layer; a cycle start restores 10 Energy per layer past the cap', () => {
    const b = sim(seasonScenario('moc', '1008'), ['1102', '1101']);
    for (let k = 0; k < 3; k++) b.ctx.emit({ type: 'ult', unit: k % 2, targets: [] });
    b.st.units[1].energy = b.defs[1].maxEnergy;
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(b.st.units[0].energy).toBeCloseTo(30, 6);
    expect(b.st.units[1].energy).toBeCloseTo(b.defs[1].maxEnergy + 30, 6);
  });

  it('鎮伏玄根 (1006): an ultimate or follow-up attack deals four extra hits of 60% ATK to each target', () => {
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85 }], scenario: seasonScenario('moc', '1006') }, { ...IDLE, log: true });
    const boss = enemyIndex(b, BOSS);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [boss] });
    expect(b.st.log.filter((entry) => entry.text.includes('鎮伏玄根')).length).toBe(0);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [boss] });
    expect(b.st.log.filter((entry) => entry.text.includes('鎮伏玄根')).length).toBe(4);
  });

  it('建木降臨 (1005): the marked elite passes 30% of the damage it takes on to the other enemies', () => {
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: ELITE, level: 85, hpMult: 100 }, { enemyId: NORMAL, level: 85, hpMult: 100 }], scenario: seasonScenario('moc', '1005') }, IDLE);
    const elite = enemyIndex(b, ELITE);
    const normal = enemyIndex(b, NORMAL);
    b.ctx.emit({ type: 'waveStart', wave: 0 });
    expect(b.ctx.status(elite, 'scenario:mocEcho')).toBeDefined();
    const hp = b.st.units[normal].hp;
    b.ctx.emit({ type: 'damage', source: 0, target: elite, amount: 1000, kind: 'basic' });
    expect(hp - b.st.units[normal].hp).toBeCloseTo(300, 6);
  });

  it('the older segment rules (1007, 1009, 1011, 1016): triggers and the single max-HP ratio', () => {
    const attack = (b: Battle, kind: 'basic' | 'skill' | 'ult' | 'fua', target: number) => b.ctx.emit({ type: 'afterAttack', unit: 0, kind, targets: [target] });
    const vow = sim(seasonScenario('moc', '1007'));
    attack(vow, 'basic', enemyIndex(vow, NORMAL));
    attack(vow, 'skill', enemyIndex(vow, NORMAL));
    expect(mocGauges(vow.ctx)).toMatchObject({ gauge: 1, cap: 10 });
    const deep = sim(seasonScenario('moc', '1009'));
    const broken = enemyIndex(deep, NORMAL);
    deep.ctx.emit({ type: 'break', target: broken, source: 0, element: 'Quantum' });
    deep.st.units[broken].broken = true;
    attack(deep, 'basic', broken);
    expect(mocGauges(deep.ctx)!.gauge).toBe(2);
    const home = sim(seasonScenario('moc', '1011'));
    home.ctx.emit({ type: 'sp', delta: -1, unit: 0 });
    const basic = emptyMods();
    moduleOf(home, MOC_MODULE_ID).modifyHit?.(home.ctx, 0, basic, 1, hit('basic'));
    expect(basic.dmgBoost).toBeCloseTo(0.5, 9);
    expect(mocGauges(home.ctx)!.gauge).toBe(1);
    for (const id of ['1007', '1009', '1011', '1016']) {
      const rule = turbulenceRule(season('moc', id).effects[0], ctxOf(seasonScenario('moc', id)))!;
      expect(rule.damage, id).toBeUndefined();
    }
    const song = sim(seasonScenario('moc', '1016'));
    attack(song, 'fua', enemyIndex(song, NORMAL));
    attack(song, 'ult', enemyIndex(song, NORMAL));
    expect(mocGauges(song.ctx)!.gauge).toBe(1);
  });

  it('來生泅渡 (1035): the first character gains the stage Elation Skill and the team gets the 阿哈 bar', () => {
    const b = sim(seasonScenario('moc', '1035'));
    expect(b.defs[0].kit.elationSkill).toBeDefined();
    expect(b.defs.some((def) => def.kit.id === 'aha-instant')).toBe(true);
    b.ctx.emit({ type: 'cycleStart', cycle: 2 });
    expect(mocGauges(b.ctx)!.ahaTurns).toBe(1);
    expect(b.st.log.length).toBe(0);
  });
});

describe('Pure Fiction: every theme', () => {
  const themes: Record<string, string> = { '2029': 'basic+ult', '2028': 'punchline', '2027': 'debuff', '2025': 'fua', '2022': 'ult', '2020': 'skill', '2019': 'dot' };
  const rulesOf = (id: string) => {
    const b = sim(seasonScenario('fiction', id));
    expect(moduleOf(b, FICTION_MODULE_ID)).toBeDefined();
    return b;
  };

  it('matches the mechanic of each theme', () => {
    for (const [id, expected] of Object.entries(themes)) {
      const entry = season('fiction', id);
      const scenario = seasonScenario('fiction', id);
      const mechanic = entry.effects.find((effect) => effect.desc.includes('「战意值」'))!;
      expect(getScenarioEffectSupport(mechanic, ctxOf(scenario)).status, id).toBe('full');
      expect(getScenarioEffectSupport(mechanic, ctxOf(scenario)).note, id).toContain(expected === 'basic+ult' ? '普攻或終結技' : expected === 'punchline' ? '獲得笑點' : expected === 'debuff' ? '施加負面效果' : expected === 'fua' ? '追加攻擊' : expected === 'ult' ? '終結技每命中' : expected === 'skill' ? '戰技每命中' : '受到持續傷害');
    }
    for (const id of ['2026', '2024', '2023', '2021', '2018', '2017', '2016', '2015', '2014', '2013', '2012', '2011']) {
      expect(moduleOf(rulesOf(id), FICTION_MODULE_ID)).toBeDefined();
    }
  });

  it('構事生意 (2025): follow-up attacks and ultimates add damage of 80% ATK + 40% target max HP', () => {
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: BOSS, level: 85, hpMult: 1000 }], scenario: seasonScenario('fiction', '2025') }, { ...IDLE, log: true });
    const boss = enemyIndex(b, BOSS);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [boss] });
    expect(b.st.log.filter((entry) => entry.text.includes('戰熄潮平・附加傷害')).length).toBe(1);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.st.log.filter((entry) => entry.text.includes('戰熄潮平・附加傷害')).length).toBe(1);
    expect(fictionGauges(b.ctx)!.gauge).toBe(8);
  });

  it('取象為文 (2027): debuffs fill the gauge (ten times per enemy), lower Effect RES and soften the burdened', () => {
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: NORMAL, level: 85 }], scenario: seasonScenario('fiction', '2027') }, IDLE);
    const enemy = enemyIndex(b, NORMAL);
    expect(getStats(b, enemy).EFFECT_RES).toBeCloseTo(-0.3, 9);
    for (let k = 0; k < 12; k++) b.ctx.apply(enemy, { id: `test:debuff${k}`, name: `負面${k}`, kind: 'debuff' }, 0);
    expect(fictionGauges(b.ctx)!.gauge).toBe(10);
    expect(getStats(b, enemy).VULN).toBeCloseTo(0.2, 9);
    fictionGauges(b.ctx)!.gauge = 100;
    b.ctx.emit({ type: 'unitDown', unit: enemy, source: 0 });
    b.ctx.apply(enemy, { id: 'test:fever', name: '發燒', kind: 'debuff' }, 0);
    // 觸技 is selected with the theme's own rows: each debuff adds two layers of 【沮喪】.
    expect(b.ctx.status(enemy, DESPAIR_STATUS_ID)?.stacks).toBe(2);
    expect(getStats(b, enemy).RES ?? 0).toBeCloseTo(-0.02, 9);
  });

  it('虚境成章 (2022): kills stack 回音 and ultimates fill the gauge; 史詩集群 (2020) advances the party on entering the fever', () => {
    const echo = sim(seasonScenario('fiction', '2022'), ['1102'], [{ enemyId: NORMAL, level: 85, count: 2 }]);
    const e1 = enemyIndex(echo, NORMAL);
    echo.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [e1, e1 + 1] });
    expect(fictionGauges(echo.ctx)!.gauge).toBe(10);
    echo.ctx.emit({ type: 'unitDown', unit: e1, source: 0 });
    expect(fictionGauges(echo.ctx)!.echo).toBe(1);

    const epic = sim(seasonScenario('fiction', '2020'), ['1102'], [{ enemyId: NORMAL, level: 85, count: 2 }]);
    epic.st.units[0].av = 500;
    fictionGauges(epic.ctx)!.gauge = 100;
    epic.ctx.emit({ type: 'unitDown', unit: enemyIndex(epic, NORMAL), source: 0 });
    expect(epic.st.units[0].av).toBe(0);
    expect(fictionGauges(epic.ctx)!.fever).toBe(true);
  });

  it('程式句法 (2019): DoT ticks fill the gauge; enemies are weakened and sped up during the fever', () => {
    const b = sim(seasonScenario('fiction', '2019'));
    const enemy = enemyIndex(b, NORMAL);
    b.ctx.emit({ type: 'damage', source: 0, target: enemy, amount: 10, kind: 'dot' });
    expect(fictionGauges(b.ctx)!.gauge).toBe(2);
    fictionGauges(b.ctx)!.gauge = 100;
    b.ctx.emit({ type: 'unitDown', unit: enemy, source: 0 });
    expect(getStats(b, enemy).WEAKEN).toBeCloseTo(0.35, 9);
    expect(getStats(b, enemy).SPD_P).toBeCloseTo(0.5, 9);
  });

  it('虚事成理 (2028): Punchlines fill the gauge and kills grant one; the 阿哈 marker is faster during the fever', () => {
    const b = sim(seasonScenario('fiction', '2028'), ['8009']);
    const enemy = enemyIndex(b, NORMAL);
    b.ctx.emit({ type: 'punchlineGain', amount: 3, total: 3, source: 0 });
    expect(fictionGauges(b.ctx)!.gauge).toBe(2);
    b.ctx.emit({ type: 'unitDown', unit: enemy, source: 0 });
    expect(b.st.punchlines).toBe(1);
    const aha = b.defs.findIndex((def) => def.kit.id === 'aha-instant');
    expect(aha).toBeGreaterThanOrEqual(0);
    const speed = getStats(b, aha).SPD ?? 0;
    fictionGauges(b.ctx)!.gauge = 100;
    b.ctx.emit({ type: 'unitDown', unit: enemy, source: 0 });
    // The theme's +40 and 狂歡's +20 both apply while 戰意洶湧 lasts.
    expect(getStats(b, aha).SPD).toBeCloseTo(speed + 60, 6);
  });

  it('the 2.x stages: 恶语钝刀 raises DoT damage taken and drags DoT-suffering enemies forward when attacked', () => {
    const scenario = seasonScenario('fiction', '2010');
    const b = sim(scenario);
    const enemy = enemyIndex(b, NORMAL);
    expect(getStats(b, enemy).DOT_VULN).toBeCloseTo(0.35, 9);
    expect(getStats(b, enemy).WEAKEN ?? 0).toBe(0);
    b.ctx.apply(enemy, { id: 'test:dot', name: '風化', kind: 'dot', dot: { element: 'Wind', flat: 10, noAutoTick: true } }, 0);
    expect(getStats(b, enemy).WEAKEN).toBeCloseTo(0.35, 9);
    b.st.units[enemy].av = 500;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemy] });
    expect(b.st.units[enemy].av).toBeCloseTo(500 - 0.35 * 10000 / b.st.units[enemy].spd, 3);
    expect(scenarioCycleLimit(scenario)).toEqual({ maxCycles: 4, outcome: 'limit' });
    expect(moduleOf(sim(seasonScenario('fiction', '2009')), FICTION_MODULE_ID)).toBeUndefined();
  });
});

describe('Apocalyptic Shadow: the other clauses', () => {
  it('立即行動 gives every ally character an extra turn when the guard breaks (3015)', () => {
    const scenario = seasonScenario('doom', '3015');
    const effects = scenario.effects ?? [];
    const holderId = String([...resolveDoomRules(effects, ctxOf(scenario))!.bossIds][0]);
    const b = sim(scenario, ['1102', '1101'], [{ enemyId: holderId, level: 85 }]);
    const holder = enemyIndex(b, holderId);
    b.ctx.emit({ type: 'battleStart' });
    expect(b.ctx.status(holder, STALWART_STATUS_ID)).toBeDefined();
    b.ctx.emit({ type: 'break', target: holder, source: 0, element: 'Quantum' });
    expect(b.st.units[0].extraNext).toBe(true);
    expect(b.st.units[1].extraNext).toBe(true);
    // The same season's "忆灵技伤害提高15%" now goes through MEMOSPRITE_VULN: fully modelled.
    const rules = resolveDoomRules(effects, ctxOf(scenario))!;
    expect(rules.vuln.find((vuln) => vuln.stat === 'MEMOSPRITE_VULN')?.value).toBeCloseTo(0.15, 9);
    expect(rules.unmodelled).toEqual([]);
    const info = getScenarioEffectSupport(effects[0], ctxOf(scenario));
    expect(info.status).toBe('full');
    expect(info.note).toContain('我方全體角色立即行動');
  });

  it('我方受到的回復量 raises healing received (3009); 超擊破 and 擊破 vulnerabilities stack (3001)', () => {
    const heal = sim(seasonScenario('doom', '3009'));
    expect(getStats(heal, 0).HEAL_RECEIVED).toBeCloseTo(0.5, 9);
    const knight = sim(seasonScenario('doom', '3001'));
    const mods = emptyMods();
    moduleOf(knight, 'scenario:doom').modifyIncoming?.(knight.ctx, enemyIndex(knight, NORMAL), mods, 0, { kind: 'superBreak', element: 'Physical' });
    expect(mods.vuln).toBeCloseTo(0.25, 9);
    expect(getStats(knight, enemyIndex(knight, NORMAL)).BREAK_VULN).toBeCloseTo(0.15, 9);
  });
});

describe('Apocalyptic Shadow: 激活終結技 and the ultimates that do not run on Energy', () => {
  it('fills the meter of every ally: Feixiao (飛黃) and Phainon (火種) join the Energy characters', () => {
    const scenario = seasonScenario('doom', '3019');
    const effects = scenario.effects ?? [];
    const holderId = String([...resolveDoomRules(effects, ctxOf(scenario))!.bossIds][0]);
    const b = sim(scenario, ['1220', '1408'], [{ enemyId: holderId, level: 85 }]);
    const holder = enemyIndex(b, holderId);
    // Feixiao needs 6 of her 12 飛黃, Phainon all 12 火種: an empty meter is not ready for either.
    for (let i = 0; i < 2; i++) {
      b.st.units[i].energy = 0;
      expect(ultReady(b, i)).toBe(false);
    }
    b.ctx.emit({ type: 'battleStart' });
    b.ctx.emit({ type: 'break', target: holder, source: 0, element: 'Quantum' });
    for (let i = 0; i < 2; i++) {
      expect(b.st.units[i].energy).toBeCloseTo(b.defs[i].maxEnergy, 6);
      expect(ultReady(b, i)).toBe(true);
    }
  });

  it('activates every supported character after the break (none is left with an unready ultimate)', () => {
    const scenario = seasonScenario('doom', '3019');
    const effects = scenario.effects ?? [];
    const holderId = String([...resolveDoomRules(effects, ctxOf(scenario))!.bossIds][0]);
    const missing: string[] = [];
    for (const id of SUPPORTED_CHARACTER_IDS) {
      const b = sim(scenario, [id], [{ enemyId: holderId, level: 85, hpMult: 1000 }]);
      const holder = enemyIndex(b, holderId);
      b.st.units[0].energy = 0;
      b.ctx.emit({ type: 'battleStart' });
      b.ctx.emit({ type: 'break', target: holder, source: 0, element: 'Quantum' });
      if (!ultReady(b, 0)) missing.push(id);
    }
    expect(missing).toEqual([]);
  }, 60_000);
});

describe('Anomaly Arbitration: plugins and every level', () => {
  const mechanic = (id: number, kind: PeakMechanic['kind'], name: string, params: number[], extra: Partial<PeakMechanic> = {}): PeakMechanic => ({ id, kind, name, params, resetOnPhase: false, mods: [], data: {}, desc: '', ...extra });
  const PEAK_TEAM = ['1102', '1101'];
  const PEAK_ENEMIES: SimConfig['enemies'] = [{ enemyId: BOSS, level: 85, hpMult: 1000 }];
  const peakBattle = (mechanics: PeakMechanic[], enemies = PEAK_ENEMIES): Battle => {
    const defs: UnitDef[] = buildTeamDefs({ team: team(PEAK_TEAM), enemies, scenario: { mode: 'peak' } });
    const module = buildPeakModule(mechanics)!;
    for (const def of defs) def.modules = [...(def.modules ?? []), module];
    return createBattle(defs, { log: false, techniques: false, battleStart: false }, SIM_RULES);
  };
  const hooked = (b: Battle, id: string) => b.mods[0].find((module) => module.id === id)!;

  it('recognises the plugin effects of every season and reports what they model', () => {
    const kindsOf = (id: string) => peakPluginMechanics(season('peak', id).effects).map((entry) => `${entry.kind}${entry.partial ? '(部分)' : ''}`);
    expect(kindsOf('8')).toEqual(['allyStat', 'fuaVuln', 'allyStat']);
    expect(kindsOf('9')).toEqual(['allyStat(部分)', 'firstEnergy', 'memoCountDmg']);
    expect(kindsOf('3')).toEqual(['breakVuln', 'allyStat(部分)', 'implant']);
    // Season 12's three plugins also have bespoke implementations in the shared environment module.
    expect(kindsOf('12')).toEqual(['allyStat(部分)', 'elationGift', 'allyStat']);
    expect(getScenarioEffectSupport(season('peak', '4').effects[0]).status).toBe('partial');
    expect(getScenarioEffectSupport({ name: '笑中带泪', desc: '处于副战场的敌方目标受到的最终伤害提高30%，但无法被暴击。' }).status).toBe('none');
  });

  it('models every mechanic row of every level and run each level', () => {
    let rows = 0;
    for (const entry of catalog.peak) {
      const base = { mode: 'peak' as const, seasonId: entry.id, effects: entry.effects };
      for (const key of [...peakChain(peakSelection({ ...base, stageId: entry.stages[0].key })!), PEAK_HARD_KEY]) {
        const resolved = resolvePeakMechanics(peakSelection({ ...base, stageId: key })!);
        expect(resolved.unmodelled, `${entry.id}/${key}`).toEqual([]);
        rows += resolved.mechanics.length;
      }
    }
    expect(rows).toBe(103);
  });

  it('淬火: CRIT DMG falls by 3% per percent of HP the enemy is missing', () => {
    const b = peakBattle([mechanic(3033002, 'quench', '淬火', [0.03])]);
    const boss = enemyIndex(b, BOSS);
    const mods = emptyMods();
    b.st.units[boss].hp = b.st.units[boss].maxHp * 0.6;
    hooked(b, 'scenario:peak').modifyIncoming?.(b.ctx, boss, mods, 0, hit('basic'));
    expect(mods.critDmg).toBeCloseTo(-1.2, 6);
  });

  it('守護: normal enemies lose no HP or Toughness while the elite lives, and fall with it', () => {
    const b = peakBattle([mechanic(3033004, 'ward', '守護', [1])], [{ enemyId: ELITE, level: 85 }, { enemyId: NORMAL, level: 85 }]);
    const elite = enemyIndex(b, ELITE);
    const normal = enemyIndex(b, NORMAL);
    expect(getStats(b, normal).DMG_REDUCTION).toBe(1);
    expect(getStats(b, normal).EFFECT_RES).toBeCloseTo(1, 9);
    expect(hooked(b, 'scenario:peak').toughnessImmune?.(b.ctx, normal)).toBe(true);
    expect(hooked(b, 'scenario:peak').toughnessImmune?.(b.ctx, elite)).toBe(false);
    b.ctx.toughness(0, normal, 30, 'Quantum', true);
    expect(b.st.units[normal].toughness).toBe(b.defs[normal].enemy!.maxToughness);
    b.ctx.hit(0, normal, hit('basic'));
    expect(b.st.units[normal].hp).toBe(b.st.units[normal].maxHp);
    b.ctx.emit({ type: 'unitDown', unit: elite, source: 0 });
    expect(b.st.units[normal].alive).toBe(false);
  });

  it('百煉 (0035) stacks on attacks and clears at the enemy turn; 破勢 is stripped by follow-up attacks', () => {
    const b = peakBattle([mechanic(3033035, 'stackGuard', '百煉', [0.02, 10, 0.04]), mechanic(3033063, 'breakGuard', '破勢', [0.02, 0.04, 10, 5])]);
    const boss = enemyIndex(b, BOSS);
    // The enemy's own reduction is whatever it is: only the share the two statuses remove matters.
    const kept = () => 1 - (getStats(b, boss).DMG_REDUCTION ?? 0);
    const before = kept();
    for (let k = 0; k < 3; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.ctx.status(boss, 'scenario:peakGuard')?.stacks).toBe(3);
    expect(b.ctx.status(boss, 'scenario:peakBreakGuard')?.stacks).toBe(3);
    expect(kept() / before).toBeCloseTo(0.98 ** 6, 9);
    b.ctx.emit({ type: 'turnStart', unit: boss, extra: false });
    expect(b.ctx.status(boss, 'scenario:peakGuard')).toBeUndefined();
    expect(b.ctx.status(boss, 'scenario:peakBreakGuard')?.stacks).toBe(3);
    expect(kept() / before).toBeCloseTo(0.98 ** 3, 9);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [boss] });
    expect(b.ctx.status(boss, 'scenario:peakBreakGuard')).toBeUndefined();
    // …while 百煉, which counts every attack, gained a layer from that same follow-up.
    expect(b.ctx.status(boss, 'scenario:peakGuard')?.stacks).toBe(1);
    expect(kept() / before).toBeCloseTo(0.98, 9);
  });

  it('失能 (0013): the party opens with half its Energy and regains half off-turn', () => {
    const b = peakBattle([mechanic(3033038, 'openingDrain', '失能', [0.5, 0.5, 2])]);
    b.st.units[0].energy = 100;
    b.ctx.emit({ type: 'battleStart' });
    expect(b.st.units[0].energy).toBeCloseTo(100 - 0.5 * b.defs[0].maxEnergy, 6);
    expect(b.ctx.status(0, 'scenario:peakDrain')?.remaining).toBe(2);
    expect(hooked(b, 'scenario:peak').energyGain?.(b.ctx, 0, 20, '被攻擊')).toBeCloseTo(10, 9);
    b.st.current = 0;
    expect(hooked(b, 'scenario:peak').energyGain?.(b.ctx, 0, 20, '戰技')).toBe(20);
  });

  it('礪劍 (0015): ten layers of −15% CRIT DMG, one removed from everyone per Skill Point spent', () => {
    const b = peakBattle([mechanic(3033047, 'critDull', '礪劍', [10, 0.15])]);
    const cd = (unit: number) => getStats(b, unit).CD ?? 0;
    const before = [cd(0), cd(1)];
    b.ctx.emit({ type: 'battleStart' });
    expect(cd(0) - before[0]).toBeCloseTo(-1.5, 9);
    b.ctx.emit({ type: 'sp', delta: -1, unit: 0 });
    expect(b.ctx.status(0, 'scenario:peakDull')?.stacks).toBe(9);
    expect(b.ctx.status(1, 'scenario:peakDull')?.stacks).toBe(9);
    expect(cd(1) - before[1]).toBeCloseTo(-1.35, 9);
  });

  it('閉鎖 (0022): the sixth attack imprisons the ally and costs 30% Energy', () => {
    const b = peakBattle([mechanic(3033076, 'shackle', '閉鎖', [6, 0.3, 0.1, 0.2])]);
    const boss = enemyIndex(b, BOSS);
    b.st.units[0].energy = 100;
    for (let k = 0; k < 5; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.ctx.status(0, 'scenario:peakShackle')?.stacks).toBe(5);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.ctx.status(0, 'scenario:peakLock')?.control).toBe('imprison');
    expect(b.st.units[0].energy).toBeCloseTo(100 - 0.3 * b.defs[0].maxEnergy, 6);
    expect(b.ctx.status(0, 'scenario:peakShackle')).toBeUndefined();
  });

  it('洞穿 / 不屈 / 剛毅: shielded targets are hit harder, attacked enemies gain a shield, locked enemies never break', () => {
    const b = peakBattle([mechanic(3033078, 'shieldPunish', '洞穿', [2]), mechanic(3033080, 'hitShield', '不屈', [0.01]), mechanic(3033088, 'toughLock', '剛毅', [0.5])]);
    const boss = enemyIndex(b, BOSS);
    b.ctx.addShield(0, { id: 'test:shield', name: '護盾', amount: 100 });
    const mods = emptyMods();
    hooked(b, 'scenario:peak').modifyHit?.(b.ctx, boss, mods, 0, hit('basic'));
    expect(mods.dmgBoost).toBeCloseTo(2, 9);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [boss] });
    expect(b.ctx.status(boss, 'scenario:peakShell')?.shield).toBeCloseTo(0.01 * b.st.units[boss].maxHp, 6);
    b.ctx.toughness(0, boss, 99999, 'Quantum', true);
    expect(b.st.units[boss].toughness).toBe(b.defs[boss].enemy!.maxToughness);
    expect(getStats(b, boss).BREAK_VULN).toBeCloseTo(-0.5, 9);
  });

  it('落井下石 / 不破不立 / 摧枯拉朽 / 破堅摧剛: the generic plugin rows', () => {
    const rows = [
      mechanic(3033049, 'fuaVuln', '落井下石', [0.15, 2, 4]),
      mechanic(3033032, 'breakVuln', '不破不立', [0.6, 0.15, 4]),
      mechanic(3033054, 'breakAdvance', '摧枯拉朽', [0.3, 0.05]),
      mechanic(3033062, 'killStacks', '破堅摧剛', [0.3, 0.03], { mods: [{ who: 'allies', stat: 'DMG_P', value: 0.3 }], data: { perKill: 0.03 } }),
    ];
    const b = peakBattle(rows, [{ enemyId: BOSS, level: 85, hpMult: 1000 }, { enemyId: NORMAL, level: 85 }]);
    // The same line-up without the rows: what the characters bring by themselves.
    const plain = peakBattle([mechanic(3033001, 'armor', '韌甲', [0, 0])], [{ enemyId: BOSS, level: 85, hpMult: 1000 }, { enemyId: NORMAL, level: 85 }]);
    const boss = enemyIndex(b, BOSS);
    const normal = enemyIndex(b, NORMAL);
    expect((getStats(b, 0).BE ?? 0) - (getStats(plain, 0).BE ?? 0)).toBeCloseTo(0.6, 9);
    expect((getStats(b, 0).DMG_P ?? 0) - (getStats(plain, 0).DMG_P ?? 0)).toBeCloseTo(0.3, 9);
    expect((getStats(b, boss).BREAK_VULN ?? 0) - (getStats(plain, boss).BREAK_VULN ?? 0)).toBeCloseTo(0.3, 9);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [boss] });
    expect(getStats(b, boss).VULN ?? 0).toBeCloseTo(0.15, 9);
    b.st.units[0].av = 500;
    b.ctx.emit({ type: 'break', target: boss, source: 0, element: 'Quantum' });
    expect((getStats(b, boss).BREAK_VULN ?? 0) - (getStats(plain, boss).BREAK_VULN ?? 0)).toBeCloseTo(0.45, 9);
    expect(b.st.units[0].av).toBeCloseTo(500 - 0.05 * 10000 / b.st.units[0].spd, 3);
    // Seele's own kit reacts to a kill too: only the difference to the plain battle is the row's.
    const gained = (battle: Battle, target: number) => {
      const before = getStats(battle, 0).DMG_P ?? 0;
      battle.ctx.emit({ type: 'unitDown', unit: target, source: 0 });
      return (getStats(battle, 0).DMG_P ?? 0) - before;
    };
    expect(gained(b, normal) - gained(plain, enemyIndex(plain, NORMAL))).toBeCloseTo(0.03, 9);
  });

  it('乘間擊瑕 implants the attacker\'s element on a target that lacks it and removes it when the target recovers', () => {
    const b = peakBattle([mechanic(3033034, 'implant', '乘間擊瑕', [0.4], { mods: [{ who: 'allies', stat: 'DMG_P', value: 0.4 }] })], [{ enemyId: NORMAL, level: 85 }]);
    const enemy = enemyIndex(b, NORMAL);
    b.defs[enemy].enemy!.weaknesses.length = 0;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemy] });
    expect(b.st.units[enemy].extraWeaknesses).toEqual([b.defs[0].element]);
    b.ctx.emit({ type: 'break', target: enemy, source: 0, element: b.defs[0].element });
    b.ctx.emit({ type: 'turnStart', unit: enemy, extra: false });
    expect(b.st.units[enemy].extraWeaknesses).toEqual([]);
  });

  it('錘砧戰術 / 終結之吻 / 無上喜悅 and the elation gifts run through the same module', () => {
    const b = peakBattle([
      mechanic(3033008, 'allyGift', '錘砧戰術', [0.25, 0.2, 2]),
      mechanic(3033074, 'firstEnergy', '終結之吻', [0.25, 0.4]),
      mechanic(3033095, 'ultPunchline', '無上喜悅', [30, 0.02], { data: { punchlines: 30 } }),
      mechanic(3033048, 'elationGift', '喜笑顏開', [0.4, 0.1], { mods: [{ who: 'allies', stat: 'ELATION', value: 0.4 }], data: { ahaEndEnergy: 0.1 } }),
      mechanic(3033066, 'allyStat', '領航誓言', [0.5], { mods: [{ who: 'first', stat: 'RES_PEN', value: 0.5, hitKinds: ['skill', 'ult'] }] }),
    ]);
    b.ctx.emit({ type: 'heal', source: 1, target: 0, amount: 10 });
    expect(getStats(b, 0).DMG_REDUCTION).toBeCloseTo(0.25, 9);
    expect(getStats(b, 0).ELATION).toBeCloseTo(0.4, 9);
    b.st.units[1].energy = 0;
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[1].energy).toBeCloseTo(b.defs[1].maxEnergy * 0.25, 6);
    const mods = emptyMods();
    hooked(b, 'scenario:peak').modifyHit?.(b.ctx, 0, mods, 1, hit('skill'));
    expect(mods.resPen).toBeCloseTo(0.5, 9);
    expect(mods.dmgBoost).toBeCloseTo(0.4, 9);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.st.punchlines).toBe(30);
    b.st.units[0].energy = b.defs[0].maxEnergy * 0.5;
    // "固定恢復" goes through the ordinary Energy cap, unlike the overcap wording of 虛構敘事.
    b.ctx.emit({ type: 'ahaInstantEnd', punchlines: 0, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy * 0.6, 6);
  });
});

describe('every season runs a whole battle', () => {
  const enemies = (lead: string): SimConfig['enemies'] => [{ enemyId: lead, level: 80, hpMult: 40, atkMult: 0.05 }, { enemyId: NORMAL, level: 80, hpMult: 40, count: 2, atkMult: 0.05 }];
  const play = (scenario: ScenarioConfig, lead: string, party: readonly string[] = ['1101', '1102', '1103', '1104']) => {
    const b = createSimulation({ team: team([...party]), enemies: enemies(lead), scenario }, { log: false, maxSteps: 3000, maxAv: 260 });
    const driver = autoDriver();
    for (let n = 0; n < 3000; n++) if (advance(b, driver).kind === 'done') break;
    expect(b.st.outcome).toBeDefined();
    return b;
  };

  // Elation and memosprite parties reach the branches other teams never do (Punchline gains, Aha
  // Instant, elation skills, memosprite attacks and disappearances).
  const parties: readonly (readonly string[])[] = [
    ['1101', '1102', '1103', '1104'],
    ['1501', '1502', '1511', '1101'],
    ['1407', '1409', '1413', '1103'],
  ];

  it('Memory of Chaos, Pure Fiction and Apocalyptic Shadow', () => {
    for (const mode of ['moc', 'fiction', 'doom'] as const) {
      for (const party of parties) {
        for (const entry of catalog[mode]) play(seasonScenario(mode, entry.id), mode === 'doom' ? DOOM_BOSS : BOSS, party);
      }
    }
  }, 120_000);

  it('Anomaly Arbitration: each level and its 絕境 run', () => {
    for (const party of parties) {
      for (const entry of catalog.peak) {
        const base = { mode: 'peak' as const, seasonId: entry.id, effects: entry.effects };
        for (const key of [...peakChain(peakSelection({ ...base, stageId: entry.stages[0].key })!), PEAK_HARD_KEY]) play({ ...base, stageId: key }, BOSS, party);
      }
    }
  }, 120_000);
});
