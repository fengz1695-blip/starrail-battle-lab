import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver, getStats, type Module } from '../../engine/src/index.ts';
import { loadScenarioCatalog, type ScenarioMode } from '../../data/src/index.ts';
import {
  createSimulation,
  fictionGauges,
  getScenarioEffectSupport,
  resolveDoomRules,
  scenarioContextOf,
  STALWART_STATUS_ID,
  type ScenarioConfig,
  type ScenarioEffectEntry,
  type SimConfig,
} from './index.ts';
import { FICTION_EXTRAS, FICTION_EXTRAS_MODULE_ID, fictionExtraOf } from './scenarioFictionExtras.ts';

/**
 * The named extra effects of 虛構敘事 (狂想, 觸技, 賦格…): every table entry is checked against the
 * crawled text, and each kind of piece against the season that carries it.
 */

const NORMAL = '1002011';
const IDLE = { log: false, techniques: false, battleStart: false, startEnergyRatio: 0 } as const;
const hit = (kind: 'basic' | 'skill' | 'ult' | 'fua', element: 'Quantum' | 'Wind' | 'Ice' = 'Quantum') => ({ kind, element, scaling: { ATK: 1 } });
const team = (ids: string[]): SimConfig['team'] => ids.map((characterId) => ({ characterId, technique: false }));
const emptyMods = () => ({ dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 });

let catalog: Record<ScenarioMode, { id: string; effects: ScenarioEffectEntry[]; stages: { key: string }[] }[]>;
beforeAll(async () => {
  catalog = (await loadScenarioCatalog()) as typeof catalog;
});
const seasonScenario = (id: string): ScenarioConfig => {
  const entry = catalog.fiction.find((candidate) => candidate.id === id)!;
  return { mode: 'fiction', seasonId: entry.id, stageId: entry.stages[0].key, effects: entry.effects };
};
type Battle = ReturnType<typeof createSimulation>;
const sim = (id: string, ids = ['1102'], enemies: SimConfig['enemies'] = [{ enemyId: NORMAL, level: 85, count: 2 }], log = false): Battle =>
  createSimulation({ team: team(ids), enemies, scenario: seasonScenario(id) }, { ...IDLE, log });
const enemyIndex = (b: Battle, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));
const extrasOf = (b: Battle): Module => b.mods[0].find((module) => module.id === FICTION_EXTRAS_MODULE_ID)!;
/** Fill the gauge and defeat an enemy: the theme module enters 戰意洶湧 and signals the extras. */
const enterFever = (b: Battle, target?: number): void => {
  fictionGauges(b.ctx)!.gauge = 100;
  b.ctx.emit({ type: 'unitDown', unit: target ?? enemyIndex(b, NORMAL), source: 0 });
};
const leaveFever = (b: Battle): void => {
  b.st.totalAv = fictionGauges(b.ctx)!.feverEndAv;
  b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
};
const infoOf = (id: string, name: string) => {
  const scenario = seasonScenario(id);
  const effect = scenario.effects!.find((entry) => entry.name.replace(/<[^>]+>/g, '') === name)!;
  return getScenarioEffectSupport(effect, scenarioContextOf(scenario));
};

describe('Pure Fiction extras: the table', () => {
  it('matches every table entry with its crawled text and reports what each one models', () => {
    const named: ScenarioEffectEntry[] = [];
    for (const entry of catalog.fiction) {
      for (const effect of entry.effects) {
        if (effect.name.replace(/<[^>]+>/g, '') === '战意汹涌' || effect.name === '战熄潮平' || effect.desc.includes('「战意值」')) continue;
        named.push(effect);
        if (FICTION_EXTRAS[effect.name.replace(/<[^>]+>/g, '')]) expect(fictionExtraOf(effect), effect.name).toBeDefined();
      }
    }
    // An effect shared by several seasons counts once.
    const distinct = (effects: ScenarioEffectEntry[]): ScenarioEffectEntry[] => [...new Map(effects.map((effect) => [effect.name, effect])).values()];
    expect(distinct(named.filter((effect) => fictionExtraOf(effect) !== undefined))).toHaveLength(Object.keys(FICTION_EXTRAS).length);
    const statusOf = new Map<string, string>();
    for (const effect of distinct(named)) {
      const entry = catalog.fiction.find((candidate) => candidate.effects.includes(effect))!;
      statusOf.set(effect.name, getScenarioEffectSupport(effect, scenarioContextOf(seasonScenario(entry.id))).status);
    }
    expect([...statusOf.values()].filter((status) => status === 'full')).toHaveLength(36);
    expect([...statusOf.values()].filter((status) => status === 'partial')).toHaveLength(6);
    expect(infoOf('2028', '狂想').status).toBe('full');
    expect(infoOf('2014', '肤廓').note).toContain('戰技不消耗戰技點');
    expect(infoOf('2012', '潜在').note).toContain('推定');
  });

  it('runs every season of the catalog with its extras attached', () => {
    const teamOf = ['1101', '1102', '1103', '1104'].map((characterId) => ({ characterId, technique: false }));
    for (const entry of catalog.fiction) {
      const scenario = seasonScenario(entry.id);
      const b = createSimulation({ team: teamOf, enemies: [{ enemyId: NORMAL, level: 80, hpMult: 6, count: 5 }, { enemyId: NORMAL, level: 80, hpMult: 6, count: 5, wave: 1 }], scenario }, { log: false, maxSteps: 3000, maxAv: 260 });
      const driver = autoDriver();
      for (let n = 0; n < 3000; n++) if (advance(b, driver).kind === 'done') break;
      expect(b.st.outcome, entry.id).toBeDefined();
      if (entry.effects.some((effect) => fictionExtraOf(effect))) expect(b.defs[0].modules?.some((module) => module.id === FICTION_EXTRAS_MODULE_ID), entry.id).toBe(true);
    }
  }, 60_000);
});

describe('Pure Fiction extras: the pieces', () => {
  it('狂想 / 狂欢 (2028): Punchlines per basic or Skill, and the bonuses that only last while 戰意洶湧 does', () => {
    // A character without an Elation kit, so the only Punchlines are the effect's.
    const plain = sim('2028');
    plain.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemyIndex(plain, NORMAL)] });
    expect(plain.st.punchlines).toBe(1);
    // The 阿哈 marker only exists with an Elation character in the party.
    const b = sim('2028', ['8009']);
    const enemy = enemyIndex(b, NORMAL);
    const dmg = getStats(b, 0).DMG_P ?? 0;
    const aha = b.defs.findIndex((def) => def.kit.id === 'aha-instant');
    const speed = getStats(b, aha).SPD ?? 0;
    enterFever(b);
    expect((getStats(b, 0).DMG_P ?? 0) - dmg).toBeCloseTo(0.5, 9);
    expect(getStats(b, enemy).ELATION_VULN ?? 0).toBeCloseTo(0.3, 9);
    expect((getStats(b, aha).SPD ?? 0) - speed).toBeCloseTo(20 + 40, 6);
  });

  it('暴言 / 高论 / 快嘴 (2025): follow-up RES PEN, ultimate CRIT DMG in the fever only, +20% SPD, and Energy when the fever ends', () => {
    // Sturdy enemies: the targets survive the attacks whose side effects are measured.
    const b = createSimulation({ team: team(['1102']), enemies: [{ enemyId: NORMAL, level: 85, count: 2, hpMult: 100 }], scenario: seasonScenario('2025') }, { ...IDLE, log: true });
    const e1 = enemyIndex(b, NORMAL);
    const e2 = e1 + 1;
    const fua = emptyMods();
    extrasOf(b).modifyHit?.(b.ctx, 0, fua, e1, hit('fua'));
    expect(fua.resPen).toBeCloseTo(0.3, 9);
    const ult = emptyMods();
    extrasOf(b).modifyHit?.(b.ctx, 0, ult, e1, hit('ult'));
    expect(ult.critDmg).toBe(0);
    expect(getStats(b, 0).SPD_P ?? 0).toBeCloseTo(0.2, 9);

    // Outside the fever a follow-up attack only touches its own targets.
    const hp2 = b.st.units[e2].hp;
    b.ctx.attack(0, e1, hit('fua'), 'fua');
    expect(b.st.units[e2].hp).toBe(hp2);
    enterFever(b);
    const feverUlt = emptyMods();
    extrasOf(b).modifyHit?.(b.ctx, 0, feverUlt, e1, hit('ult'));
    expect(feverUlt.critDmg).toBeCloseTo(0.6, 9);
    expect(getStats(b, e1).VULN ?? 0).toBeCloseTo(0.8, 9);
    const hp2Fever = b.st.units[e2].hp;
    b.ctx.attack(0, e1, hit('fua'), 'fua');
    expect(b.st.units[e2].hp).toBeLessThan(hp2Fever);
    expect(b.st.log.filter((entry) => entry.text.includes('暴言・附加傷害')).length).toBeGreaterThan(0);

    b.st.units[0].energy = 0;
    leaveFever(b);
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy * 0.2, 6);
  });

  it('变奏 / 触技 (2024): a stacking DEF debuff on every hit enemy, +40% Skill-less damage zones on ultimates and follow-ups', () => {
    const b = sim('2024');
    const enemy = enemyIndex(b, NORMAL);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [enemy] });
    expect(b.ctx.status(enemy, 'scenario:fictionExposed')?.stacks).toBe(1);
    expect(b.ctx.status(enemy, 'scenario:fictionExposed')?.remaining).toBe(2);
    const def = getStats(b, enemy).DEF_P ?? 0;
    for (let k = 0; k < 12; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [enemy] });
    expect(b.ctx.status(enemy, 'scenario:fictionExposed')?.stacks).toBe(10);
    expect((getStats(b, enemy).DEF_P ?? 0) - def).toBeCloseTo(-0.27, 9);
    const mods = emptyMods();
    extrasOf(b).modifyHit?.(b.ctx, 0, mods, enemy, hit('ult'));
    expect(mods.dmgBoost).toBeCloseTo(0.4, 9);
  });

  it('狂言 / 孤韵 (2020): the fever opens with every enemy broken and 4 Skill Points; Skills repeat 30% of their damage as true damage', () => {
    const b = sim('2020', ['1102'], [{ enemyId: NORMAL, level: 85, count: 2 }], true);
    const e1 = enemyIndex(b, NORMAL);
    const e2 = e1 + 1;
    b.st.sp = 0;
    enterFever(b, e2);
    expect(b.st.sp).toBe(4);
    expect(b.st.units[e1].broken).toBe(true);
    expect(b.st.units[e2].broken).toBe(true);
    const echoes = () => b.st.log.filter((entry) => entry.text.includes('孤韻・真實傷害')).length;
    b.ctx.attack(0, e1, hit('skill'), 'skill');
    expect(echoes()).toBe(1);
  });

  it('直叙 / 追想 / 颖悟 (2019 family): DoT ticks and ultimates stack bonuses that the fever takes away', () => {
    const dot = sim('2019');
    const enemy = enemyIndex(dot, NORMAL);
    const mods = emptyMods();
    extrasOf(dot).modifyHit?.(dot.ctx, 0, mods, enemy, hit('skill'));
    enterFever(dot);
    const before = getStats(dot, 0).DOT_BOOST ?? 0;
    for (let k = 0; k < 3; k++) dot.ctx.emit({ type: 'damage', source: 0, target: enemy, amount: 10, kind: 'dot' });
    expect((getStats(dot, 0).DOT_BOOST ?? 0) - before).toBeCloseTo(0.03, 9);

    const dream = sim('2018');
    enterFever(dream);
    const dmg = getStats(dream, 0).DMG_P ?? 0;
    for (let k = 0; k < 7; k++) dream.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect((getStats(dream, 0).DMG_P ?? 0) - dmg).toBeCloseTo(0.75, 9);
    leaveFever(dream);
    expect(getStats(dream, 0).DMG_P ?? 0).toBeCloseTo(dmg, 9);
  });

  it('神智 / 圣显: Skills cost HP during the fever and heal max HP afterwards', () => {
    const current = sim('2029');
    enterFever(current);
    const max = current.st.units[0].maxHp;
    current.st.units[0].hp = max * 0.5;
    current.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    expect(current.st.units[0].hp).toBeCloseTo(max * 0.4, 6);
    current.ctx.emit({ type: 'abilityEnd', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    expect(current.st.units[0].hp).toBeCloseTo(max * 0.6, 6);

    const byMax = sim('2014');
    enterFever(byMax);
    byMax.st.units[0].hp = max * 0.5;
    byMax.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    expect(byMax.st.units[0].hp).toBeCloseTo(max * 0.3, 6);
  });

  it('空头 / 肤廓 (2014): breaking an enemy advances its breaker; each enemy hit by a Skill or Ultimate adds a 熱潮 layer', () => {
    const b = sim('2014');
    const e1 = enemyIndex(b, NORMAL);
    const e2 = e1 + 1;
    enterFever(b);
    // The synthetic kill in enterFever also triggers Seele's Resurgence extra turn; this assertion tests only break advance.
    b.st.units[0].extraNext = false;
    b.st.units[0].scheduledExtraAv = undefined;
    b.st.units[0].resumeAv = undefined;
    b.st.units[0].av = 500;
    b.ctx.emit({ type: 'break', target: e1, source: 0, element: 'Quantum' });
    expect(b.st.units[0].av).toBeCloseTo(500 - 0.12 * 10000 / b.st.units[0].spd, 3);
    const spd = getStats(b, 0).SPD_P ?? 0;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e1, e2] });
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e1, e2] });
    expect(b.ctx.status(0, 'scenario:fictionHeat')?.stacks).toBe(2);
    expect((getStats(b, 0).SPD_P ?? 0) - spd).toBeCloseTo(0.08, 9);
    const mods = emptyMods();
    extrasOf(b).modifyHit?.(b.ctx, 0, mods, e1, hit('ult'));
    expect(mods.dmgBoost).toBeCloseTo(0.08, 9);
  });

  it('悖论 / 神谱 (2015): Toughness falls on enemies without the Weakness; a consumed 回音 becomes a one-turn DMG bonus', () => {
    // 布洛妮婭 has no kill-triggered bonus of her own to confuse the reading.
    const b = sim('2015', ['1101']);
    expect(extrasOf(b).teamNonWeakToughness?.(b.ctx, 0, 0, enemyIndex(b, NORMAL), 'Quantum')).toBe(0.5);
    const dmg = getStats(b, 0).DMG_P ?? 0;
    fictionGauges(b.ctx)!.echo = 2;
    enterFever(b);
    expect((getStats(b, 0).DMG_P ?? 0) - dmg).toBeCloseTo(0.6, 9);
    expect(b.ctx.status(0, 'scenario:fictionBonus')?.remaining).toBe(1);
  });

  it('潜在 / 共相 (2012): the fever fills the Energy of the first character; a consumed 回音 restores a Skill Point', () => {
    const b = sim('2012', ['1102', '1101']);
    b.st.units[0].energy = 0;
    b.st.sp = 2;
    fictionGauges(b.ctx)!.echo = 2;
    enterFever(b);
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy, 6);
    expect(b.st.units[1].energy).toBe(0);
    expect(b.st.sp).toBe(3);
  });

  it('the 2.x stages: 醉话 detonates, 噱头 protects the enemies, 便侫 advances, 辨伪 counts Paths, 诋訾 heals, 喷溅 rewards ultimates', () => {
    const drunk = sim('2010', ['1102'], [{ enemyId: NORMAL, level: 85, hpMult: 1000 }], true);
    const enemy = enemyIndex(drunk, NORMAL);
    drunk.ctx.apply(enemy, { id: 'test:dot', name: '風化', kind: 'dot', dot: { element: 'Wind', flat: 10, noAutoTick: true } }, 0);
    drunk.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [enemy] });
    expect(drunk.st.log.filter((entry) => entry.text.includes('引爆')).length).toBe(1);
    const control = { id: 'test:freeze', name: '凍結', kind: 'control' as const, control: 'frozen' as const };
    expect(drunk.mods[enemy].some((module) => module.immune?.(drunk.ctx, enemy, control) === true)).toBe(true);
    expect(getStats(drunk, 0).BE ?? 0).toBeCloseTo(0.3, 9);

    const quick = sim('2003');
    quick.st.units[0].av = 500;
    quick.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [enemyIndex(quick, NORMAL)] });
    expect(quick.st.units[0].av).toBeCloseTo(500 - 0.14 * 10000 / quick.st.units[0].spd, 3);

    const nihility = sim('2006', ['1106', '1108', '1004', '1102']);
    expect(getStats(nihility, 0).DMG_P ?? 0).toBeCloseTo(0.6, 9);
    expect(getStats(nihility, 0).SPD_P ?? 0).toBeCloseTo(0.3, 9);
    expect(getStats(sim('2006'), 0).SPD_P ?? 0).toBe(0);

    const kind = sim('2002');
    const low = enemyIndex(kind, NORMAL);
    kind.st.units[0].hp = 100;
    kind.st.units[0].av = 500;
    kind.ctx.emit({ type: 'damage', source: 0, target: low, amount: 10, kind: 'dot' });
    expect(kind.st.units[0].hp).toBeCloseTo(100 + 0.1 * kind.st.units[0].maxHp, 6);
    expect(kind.st.units[0].av).toBeCloseTo(500 - 0.08 * 10000 / kind.st.units[0].spd, 3);

    const splash = sim('2004');
    splash.st.units[0].av = 500;
    splash.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [enemyIndex(splash, NORMAL)] });
    expect(splash.st.units[0].av).toBeCloseTo(500 - 0.25 * 10000 / splash.st.units[0].spd, 3);
    expect(getStats(splash, 0).DMG_P ?? 0).toBeCloseTo(1, 9);
  });
});

describe('Apocalyptic Shadow: 激活终结技', () => {
  it("fills every ally's Energy when the guard breaks (3019)", () => {
    const entry = catalog.doom.find((candidate) => candidate.id === '3019')!;
    const scenario: ScenarioConfig = { mode: 'doom', seasonId: entry.id, stageId: entry.stages[0].key, effects: entry.effects };
    const holderId = String([...resolveDoomRules(entry.effects, scenarioContextOf(scenario))!.bossIds][0]);
    const b = createSimulation({ team: team(['1102', '1101']), enemies: [{ enemyId: holderId, level: 85 }], scenario }, IDLE);
    const holder = enemyIndex(b, holderId);
    b.ctx.emit({ type: 'battleStart' });
    expect(b.ctx.status(holder, STALWART_STATUS_ID)).toBeDefined();
    b.st.units[0].energy = 0;
    b.st.units[1].energy = 0;
    b.ctx.emit({ type: 'break', target: holder, source: 0, element: 'Quantum' });
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy, 6);
    expect(b.st.units[1].energy).toBeCloseTo(b.defs[1].maxEnergy, 6);
    const info = getScenarioEffectSupport(entry.effects[0], scenarioContextOf(scenario));
    expect(info.status).toBe('full');
    expect(info.note).toContain('終結技被激活');
  });
});
