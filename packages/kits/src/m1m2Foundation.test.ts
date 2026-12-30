import { beforeAll, describe, expect, it } from 'vitest';
import {
  advance,
  autoDriver,
  cloneBattle,
  createBattle,
  legalAssists,
  runMonteCarlo,
  type GameEvent,
  type Kit,
  type UnitDef,
} from '../../engine/src/index.ts';
import {
  CHARACTERS,
  PROVENANCE,
  computeCharacterBaseStats,
  computeCharacterStats,
  computeLightConeBaseStats,
  elationLevelBaseDamage,
  getElationSkillPriority,
  getLoadedMonsterExtraPhases,
  getLoadedStatusMeta,
  getServantData,
  loadCharacterDataForIds,
  loadEnemyDataForIds,
  loadMonsterExtra,
  loadServantCatalog,
  loadStatusMeta,
} from '../../data/src/index.ts';
import { CERTIFIED_BANGER_ID, addCertifiedBanger } from './elation.ts';
import { buildEnemyUnit } from './enemies.ts';
import { loadCharacterKits } from './registry.ts';
import { resolveDoomRules } from './scenarioDoom.ts';
import { buildTeamDefs, SIM_RULES } from './team.ts';

function dummyEnemy(id: string, name: string, hp = 50000, spd = 100): UnitDef {
  const kit: Kit = {
    id: `enemy:${id}`,
    name,
    abilities: {
      basic: {
        id: 'basic',
        kind: 'basic',
        use: (ctx, self, targets) => {
          const t = targets[0] ?? ctx.enemiesOf(self)[0];
          if (t !== undefined) ctx.attack(self, t, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
        },
      },
    },
    decide: (ctx, self) => ({ ability: 'basic', targets: ctx.enemiesOf(self).slice(0, 1) }),
  };
  return {
    key: `enemy:${id}`,
    name,
    side: 'enemy',
    order: 10,
    element: 'Physical',
    level: 80,
    base: { HP: hp, ATK: 400, DEF: 1000, SPD: spd },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    enemy: { maxToughness: 100, weaknesses: ['Ice'], effectRes: 0, rank: 'elite' },
    kit,
  };
}

describe('M1: Official Dimbreath ExcelOutput runtime tables & APIs', () => {
  beforeAll(async () => {
    await Promise.all([
      loadCharacterDataForIds(['1402', '8008']),
      loadServantCatalog(),
      loadStatusMeta(),
      loadMonsterExtra(),
    ]);
  });

  it('exposes official Elation level base damage curve and skill priorities', () => {
    expect(elationLevelBaseDamage(1)).toBeCloseTo(108, 3);
    expect(elationLevelBaseDamage(80)).toBeCloseTo(7535.107, 3);
    expect(getElationSkillPriority('150620')).toBe(999);
    expect(getElationSkillPriority('150120')).toBe(144);
    expect(getElationSkillPriority('151120')).toBe(0);
  });

  it('computes 1–80 character and light cone base stats from official promotion curves', () => {
    const seele80 = computeCharacterBaseStats('1102', 80, 6)!;
    expect(seele80.ATK).toBeCloseTo(CHARACTERS['1102'].stats.ATK, 2);
    expect(seele80.HP).toBeCloseTo(CHARACTERS['1102'].stats.HP, 2);

    const march1 = computeCharacterBaseStats('1001', 1, 0)!;
    expect(march1.HP).toBeCloseTo(144, 3);
    expect(march1.ATK).toBeCloseTo(69.6, 3);
    expect(march1.DEF).toBeCloseTo(78, 3);

    const march20Unascended = computeCharacterBaseStats('1001', 20, 0)!;
    const march20Ascended = computeCharacterBaseStats('1001', 20, 1)!;
    expect(march20Unascended.HP).toBeCloseTo(144 + 7.2 * 19, 3);
    expect(march20Ascended.HP).toBeCloseTo(201.6 + 7.2 * 19, 3);
    const march60 = computeCharacterStats('1001', { level: 60, ascension: 4 })!;
    expect(march60.HP).toBeCloseTo(374.4 + 7.2 * 59, 3);
    expect(march60.ATK).toBeCloseTo(180.96 + 3.48 * 59, 3);
    expect(march60.DEF).toBeCloseTo(202.8 + 3.9 * 59, 3);

    // Collab fallback (1514 Ellen) preserves exact Lv80 and monotonic progression
    const ellen80 = computeCharacterBaseStats('1514', 80, 6)!;
    const ellen1 = computeCharacterBaseStats('1514', 1, 0)!;
    expect(ellen80.ATK).toBeCloseTo(CHARACTERS['1514'].stats.ATK, 3);
    expect(ellen1.ATK).toBeCloseTo(CHARACTERS['1514'].stats.ATK / 7.35, 3);

    const arrows1 = computeLightConeBaseStats('20000', 1, 0)!;
    expect(arrows1.HP).toBeCloseTo(38.4, 3);
    expect(arrows1.ATK).toBeCloseTo(14.4, 3);
  });

  it('loads official AvatarServantConfig + AvatarServantSkillConfig, StatusMeta, MonsterExtra and field provenance', () => {
    const garment = getServantData('1402')!;
    expect(garment.servantId).toBe('11402');
    expect(garment.aggro).toBe(125);
    expect(garment.skills['1140201']?.showStanceList).toEqual([10, 0, 5]);
    expect(garment.skills['1140201']?.energyGain).toBe(10);

    // Both Trailblazer genders resolve to Mem (18007)
    expect(getServantData('8008')?.servantId).toBe('18007');
    expect(getServantData('8007')?.servantId).toBe('18007');

    // MonsterStatusConfig CanDispel
    expect(getLoadedStatusMeta('210020201')?.canDispel).toBe(true);
    expect(getLoadedStatusMeta('210020301')?.canDispel).toBe(false);

    // MonsterAtlasExtraPhase
    const nikadorPhases = getLoadedMonsterExtraPhases('4014010');
    expect(nikadorPhases?.length).toBeGreaterThan(0);
    expect(nikadorPhases?.[0].weaknesses).toContain('Lightning');

    // Energy gauge metadata & field provenance
    expect(CHARACTERS['1407'].energyGauge).toEqual({ kind: 'special', label: '新蕊', threshold: 34000, maxCap: 34000 });
    expect(CHARACTERS['1102'].energyGauge?.kind).toBe('standard');
    expect((PROVENANCE as unknown as { fieldSources?: { characters?: Record<string, string> } }).fieldSources?.characters?.['1102']).toBe('dimbreath_excel');
  });
});

describe('M2: Engine v1.0 primitives & kit integrations', () => {
  beforeAll(async () => {
    await Promise.all([
      loadCharacterKits(['1106', '1203', '1111', '1102', '1006', '1310', '1405', '1107', '8008', '1505', '1510', '1308', '1407']),
      loadEnemyDataForIds(['501211002']),
    ]);
  });

  it('dispels enemy buffs in LIFO order while protecting non-dispelable buffs, wiring Pela E2, Luocha, Luka & LC 21031', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '1106', eidolon: 2, technique: false }, // Pela E2
        { characterId: '1203', eidolon: 0, technique: false }, // Luocha
        { characterId: '1111', eidolon: 0, technique: false }, // Luka
        { characterId: '1102', eidolon: 0, lightConeId: '21031', superimposition: 5, technique: false }, // Seele + LC 21031
      ],
      enemies: [{ enemyId: '501211002', level: 80 }],
    });
    const b = createBattle(defs, { seed: 7, techniques: false, startSp: 5 }, SIM_RULES);
    const enemy = defs.findIndex((d) => d.side === 'enemy');
    const pela = 0;
    const luocha = 1;
    const luka = 2;
    const seele = 3;

    // Attach 1 locked buff + 3 dispelable buffs on enemy
    b.ctx.apply(enemy, { id: 'boss:locked', name: '不可解除狂暴', kind: 'buff', stats: { ATK_P: 0.5 }, dispelable: false }, enemy);
    b.ctx.apply(enemy, { id: 'enemy:buff1', name: '增攻一', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 3 }, enemy);
    b.ctx.apply(enemy, { id: 'enemy:buff2', name: '增攻二', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 3 }, enemy);
    b.ctx.apply(enemy, { id: 'enemy:buff3', name: '增攻三', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 3 }, enemy);

    const removedEvents: GameEvent[] = [];
    b.mods[enemy].push({
      id: 'test:listener',
      on: (ev) => {
        if (ev.type === 'statusRemoved') removedEvents.push(ev);
      },
    });

    // 1. Pela Skill removes newest buff (buff3) and triggers Pela E2 (+10% SPD)
    defs[pela].kit.abilities.skill.use(b.ctx, pela, [enemy]);
    expect(b.ctx.status(enemy, 'enemy:buff3')).toBeUndefined();
    expect(b.ctx.status(enemy, 'enemy:buff2')).toBeDefined();
    expect(b.ctx.status(pela, 'pela:e2')).toBeDefined();

    // 2. Luocha Ultimate removes buff2
    defs[luocha].kit.abilities.ult.use(b.ctx, luocha, []);
    expect(b.ctx.status(enemy, 'enemy:buff2')).toBeUndefined();
    expect(b.ctx.status(enemy, 'enemy:buff1')).toBeDefined();

    // 3. Luka Skill removes buff1
    defs[luka].kit.abilities.skill.use(b.ctx, luka, [enemy]);
    expect(b.ctx.status(enemy, 'enemy:buff1')).toBeUndefined();
    // Locked buff remains untouched even if Pela casts Skill again!
    b.ctx.removeStatus(pela, 'pela:e2');
    defs[pela].kit.abilities.skill.use(b.ctx, pela, [enemy]);
    expect(b.ctx.status(enemy, 'boss:locked')).toBeDefined();
    expect(b.ctx.status(pela, 'pela:e2')).toBeUndefined();

    // 4. LC 21031 重返幽冥 dispels a fresh buff on CRIT hit (not touching boss:locked)
    b.ctx.apply(enemy, { id: 'enemy:buff4', name: '增攻四', kind: 'buff', turns: 2 }, enemy);
    b.ctx.apply(seele, { id: 'test:forceCrit', name: '必暴', kind: 'buff', stats: { CR: 1 } }, seele);
    // S5 has 32% chance; try a few attacks until proc
    for (let attempt = 0; attempt < 15 && b.ctx.status(enemy, 'enemy:buff4'); attempt++) {
      defs[seele].kit.abilities.basic.use(b.ctx, seele, [enemy]);
    }
    expect(b.ctx.status(enemy, 'enemy:buff4')).toBeUndefined();
    expect(b.ctx.status(enemy, 'boss:locked')).toBeDefined();
    expect(removedEvents.some((e) => e.type === 'statusRemoved' && e.reason === 'dispel')).toBe(true);
  });

  it('triggers statusRemoved immediately so Evanescia/Feiying (1505) A3 converts removed Certified Banger deterministically', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '1102', technique: false },
        { characterId: '1505', eidolon: 0, technique: false },
      ],
      enemies: [{ enemyId: '501211002', level: 80 }],
    });
    const b = createBattle(defs, { techniques: false }, SIM_RULES);
    addCertifiedBanger(b.ctx, 0, 40, 0);
    expect(b.ctx.stacks(0, CERTIFIED_BANGER_ID)).toBe(40);
    const before = b.ctx.stacks(1, CERTIFIED_BANGER_ID);
    b.ctx.removeStatus(0, CERTIFIED_BANGER_ID, 'expire');
    expect(b.ctx.stacks(1, CERTIFIED_BANGER_ID)).toBe(before + 20);
  });

  it('reference-counts overlapping weakness implants from Firefly and Silver Wolf without premature deletion', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '1310', eidolon: 1, enhanced: true, technique: false }, // Firefly
        { characterId: '1006', eidolon: 0, enhanced: true, technique: false }, // Silver Wolf (enhanced implants slot 1 = Fire!)
      ],
      enemies: [{ enemyId: '501211002', level: 80, hpMult: 1000 }], // weak to Lightning/Quantum/Imaginary, NOT Fire
    });
    const b = createBattle(defs, { seed: 1, techniques: false, startSp: 5 }, SIM_RULES);
    const ff = 0;
    const sw = 1;
    const enemy = defs.findIndex((d) => d.side === 'enemy');
    b.ctx.apply(sw, { id: 'test:ehr', name: '必中', kind: 'buff', stats: { EHR: 2 } }, sw);

    // Firefly implants Fire (2 turns), Silver Wolf also implants Fire (3 turns)
    defs[ff].kit.abilities.ult.use(b.ctx, ff, []);
    defs[ff].kit.abilities.enhSkill.use(b.ctx, ff, [enemy]);
    defs[sw].kit.abilities.skill.use(b.ctx, sw, [enemy]);
    expect(b.st.units[enemy].extraWeaknesses).toContain('Fire');

    // Run 2 enemy turns so Firefly's 2-turn ff:weak expires while Silver Wolf's 3-turn sw:weak has 1 turn left.
    // Allies only Basic Attack, so neither implant is refreshed meanwhile.
    const driver = {
      ults: () => [],
      action: (battle: typeof b, u: number) =>
        battle.defs[u].side === 'ally' && !battle.defs[u].summon ? { ability: 'basic', targets: [enemy] } : battle.defs[u].kit.decide!(battle.ctx, u),
    };
    const startTurns = b.st.units[enemy].turns;
    for (let guard = 0; guard < 60 && b.st.units[enemy].turns < startTurns + 2 && !b.st.outcome; guard++) advance(b, driver);
    expect(b.st.units[enemy].turns).toBe(startTurns + 2);
    expect(b.ctx.status(enemy, 'ff:weak')).toBeUndefined();
    expect(b.ctx.status(enemy, 'sw:weak')).toBeDefined();
    // Fire weakness MUST still be active because Silver Wolf's sw:weak is still alive!
    expect(b.st.units[enemy].extraWeaknesses).toContain('Fire');
  });

  it('reference-counts manual (Anaxa / Dahlia / Phainon / Peak) and status-bound weakness implants in either removal order', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '1102', technique: false },
        { characterId: '1405', technique: false }, // Anaxa (manual implants)
      ],
      enemies: [{ enemyId: '501211002', level: 80 }],
    });
    const b = createBattle(defs, { seed: 1, techniques: false, startSp: 5 }, SIM_RULES);
    const enemy = defs.findIndex((d) => d.side === 'enemy');

    // Manual first, status second: expiring the status keeps Anaxa's implant alive.
    expect(b.ctx.implantWeakness(enemy, 'Fire', 1)).toBe(true);
    b.ctx.apply(enemy, { id: 'test:fire-status-a', name: '火弱', kind: 'debuff', turns: 1, implantedElements: ['Fire'] }, 1);
    expect(b.st.units[enemy].extraWeaknesses.filter((e) => e === 'Fire')).toHaveLength(1);
    b.ctx.removeStatus(enemy, 'test:fire-status-a', 'expire');
    expect(b.ctx.unit(enemy).extraWeaknesses).toContain('Fire');
    expect(b.ctx.removeWeaknessImplant(enemy, 'Fire')).toBe(true);
    expect(b.ctx.unit(enemy).extraWeaknesses).not.toContain('Fire');

    // Status first, manual second: withdrawing the manual implant keeps the status-bound weakness;
    // only removing the last status clears it.
    b.ctx.apply(enemy, { id: 'test:fire-status-b', name: '火弱', kind: 'debuff', turns: 1, implantedElements: ['Fire'] }, 1);
    expect(b.ctx.implantWeakness(enemy, 'Fire', 1)).toBe(false);
    expect(b.ctx.unit(enemy).extraWeaknesses).toContain('Fire');
    expect(b.ctx.removeWeaknessImplant(enemy, 'Fire')).toBe(true);
    expect(b.ctx.unit(enemy).extraWeaknesses).toContain('Fire');
    b.ctx.removeStatus(enemy, 'test:fire-status-b', 'expire');
    expect(b.ctx.unit(enemy).extraWeaknesses).not.toContain('Fire');
  });

  it('applies MEMOSPRITE_DMG_P / MEMOSPRITE_VULN and COUNTER_DMG_P / COUNTER_VULN zones and parses Doom clauses', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '8008', eidolon: 0, technique: false }, // Remembrance TB + Mem
        { characterId: '1107', eidolon: 0, technique: false }, // Clara
      ],
      enemies: [{ enemyId: '501211002', level: 80 }],
    });
    const b = createBattle(defs, { critMode: 'expectation', techniques: false }, SIM_RULES);
    const tb = 0;
    const clara = 1;
    const mem = defs.findIndex((d) => d.memosprite);
    const enemy = defs.findIndex((d) => d.side === 'enemy');

    defs[tb].kit.abilities.skill.use(b.ctx, tb, []);
    expect(b.ctx.alive(mem)).toBe(true);

    const baseMemoDmg = b.ctx.hit(mem, enemy, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 }, forcedCrit: false })[0].damage;
    b.ctx.apply(enemy, { id: 'test:memoVuln', name: '憶靈易傷', kind: 'debuff', stats: { MEMOSPRITE_VULN: 0.5 } }, tb);
    const boostedMemoDmg = b.ctx.hit(mem, enemy, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 }, forcedCrit: false })[0].damage;
    expect(boostedMemoDmg / baseMemoDmg).toBeCloseTo(1.5, 3);

    const hp2 = b.st.units[enemy].hp;
    defs[clara].kit.abilities.counter.use(b.ctx, clara, [enemy]);
    const baseCounterDmg = hp2 - b.st.units[enemy].hp;

    b.ctx.apply(enemy, { id: 'test:counterVuln', name: '反擊易傷', kind: 'debuff', stats: { COUNTER_VULN: 0.4 } }, clara);
    const hp3 = b.st.units[enemy].hp;
    defs[clara].kit.abilities.counter.use(b.ctx, clara, [enemy]);
    const boostedCounterDmg = hp3 - b.st.units[enemy].hp;
    expect(boostedCounterDmg / baseCounterDmg).toBeCloseTo(1.4, 2);

    const rules = resolveDoomRules(
      [{ name: '末日規則', desc: '敌方全体受到的忆灵技伤害提高25%，反击伤害提高30%，战技伤害提高15%。' }],
      { mode: 'doom' },
    )!;
    expect(rules.vuln.map((v) => v.stat)).toEqual(['MEMOSPRITE_VULN', 'COUNTER_VULN', 'SKILL_VULN']);
  });

  it('spawns dynamic mid-battle enemies with full clone isolation and enemyEnter aura triggers', () => {
    const defs = buildTeamDefs({
      team: [{ characterId: '1006', eidolon: 2, technique: false }], // Silver Wolf E2 applies -20% Effect RES on enemyEnter
      enemies: [{ enemyId: '501211002', level: 80 }],
    });
    const b1 = createBattle(defs, { techniques: false }, SIM_RULES);
    const b2 = cloneBattle(b1);

    const trotter = buildEnemyUnit({ enemyId: '501211002', level: 80, name: '次元撲滿' }, 99);
    const spawnedIdx = b1.ctx.spawnDynamicEnemy(trotter);
    expect(spawnedIdx).toBeGreaterThan(0);
    expect(b1.defs.length).toBe(b2.defs.length + 1);
    expect(b1.st.units.length).toBe(b2.st.units.length + 1);
    // Silver Wolf E2 aura triggered automatically on the dynamically spawned enemy!
    expect(b1.ctx.status(spawnedIdx, 'sw:e2')).toBeDefined();

    // The sibling clone keeps its own defs/units; spawning a different count in each branch never leaks.
    const b2Spawn = b2.ctx.spawnDynamicEnemy(trotter);
    expect(b2Spawn).toBeGreaterThan(0);
    expect(b2.st.units.length).toBe(b2.defs.length);
    const b1Length = b1.defs.length;
    const b2Length = b2.defs.length;
    b1.ctx.spawnDynamicEnemy(trotter);
    expect(b1.defs.length).toBe(b1Length + 1);
    expect(b2.defs.length).toBe(b2Length);
    expect(b2.st.units.length).toBe(b2Length);
  });

  it('supports manual Assist Skill decision windows (Himeko • Nova) and protects SpecialGauge units from drainEnergy', () => {
    const defs = buildTeamDefs({
      team: [
        { characterId: '1510', eidolon: 0, technique: false }, // Himeko • Nova
        { characterId: '1102', eidolon: 0, technique: false }, // Seele (standard Energy)
        { characterId: '1308', eidolon: 0, technique: false }, // Acheron (SpecialGauge 殘夢)
      ],
      enemies: [{ enemyId: '501211002', level: 80, hpMult: 20 }],
    });
    const b = createBattle(defs, { assistMode: 'manual', techniques: false }, SIM_RULES);

    // drainEnergy affects Seele (unit 1) but NOT Acheron (unit 2, SpecialGauge)
    const seeleBefore = b.st.units[1].energy;
    const achBefore = b.st.units[2].energy;
    expect(b.ctx.drainEnergy(1, 20, '吸能測試')).toBeCloseTo(20, 3);
    expect(b.st.units[1].energy).toBeCloseTo(seeleBefore - 20, 3);
    expect(b.ctx.drainEnergy(2, 5, '吸能測試')).toBe(0);
    expect(b.st.units[2].energy).toBe(achBefore);

    // In manual assistMode, legalAssists offers ready Assist commands and Driver.assists fires one on demand
    const ready = legalAssists(b);
    expect(ready.length).toBeGreaterThan(0);
    const step = advance(b, {
      assists: () => [ready[0]],
      action: (battle, u) => battle.defs[u].kit.decide!(battle.ctx, u),
    });
    expect(step.kind).toBe('assist');
  });

  it('runs deterministic multi-seed Monte Carlo evaluation', () => {
    const enemy = dummyEnemy('mc', '測試木樁', 8000, 90);
    const team = buildTeamDefs({
      team: [{ characterId: '1102', eidolon: 0, technique: false }],
      enemies: [{ enemyId: '501211002', level: 80 }],
    }).filter((d) => d.side === 'ally');
    const mc = runMonteCarlo({
      seeds: 8,
      create: (seed) => createBattle([...team, enemy], { seed, log: false, techniques: false }, SIM_RULES),
      driver: autoDriver(),
    });
    const mcRepeat = runMonteCarlo({
      seeds: 8,
      create: (seed) => createBattle([...team, enemy], { seed, log: false, techniques: false }, SIM_RULES),
      driver: autoDriver(),
    });
    expect(mc.runs).toBe(8);
    expect(mc.winRate).toBe(1);
    expect(mc.avP10).toBeLessThanOrEqual(mc.avP50);
    expect(mc.avP50).toBeLessThanOrEqual(mc.avP90);
    expect(mc.avMean).toBe(mcRepeat.avMean);
    expect(mc.damageMean).toBe(mcRepeat.damageMean);
  });
});
