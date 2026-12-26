import { describe, expect, it } from 'vitest';
import { createBattle, advance, autoDriver, type Kit, type UnitDef } from '../../engine/src/index.ts';
import { ENEMIES } from '../../data/src/index.ts';
import { SCENARIOS } from '../../data/src/scenarios-static.ts';
import { buildEnemyUnit, createSimulation, type AllyBuildConfig, type SimConfig } from './index.ts';

// ---------------------------------------------------------------------------------------------
// technique rules: field techniques cannot coexist; only one attack-type initiator triggers
// ---------------------------------------------------------------------------------------------
function techUnit(key: string, order: number, type: 'attack' | 'field' | 'buff', mark: string, side: 'ally' | 'enemy' = 'ally'): UnitDef {
  const kit: Kit = {
    id: `k:${key}`,
    abilities: {
      basic: { id: 'basic', kind: 'basic', use: () => {} },
      ...(side === 'ally'
        ? { technique: { id: 'technique', kind: 'technique', use: (ctx, self) => void ctx.apply(self, { id: mark, name: mark, kind: 'buff' }, self) } }
        : {}),
    },
  };
  return {
    key,
    name: key,
    side,
    order,
    element: 'Physical',
    level: 80,
    base: { HP: 10000, ATK: 100, DEF: 100, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit,
    technique: side === 'ally',
    techniqueType: type,
  };
}

function marks(b: ReturnType<typeof createBattle>): string[] {
  return b.st.units.flatMap((u) => u.statuses.map((s) => s.id)).sort();
}

describe('technique system rules', () => {
  const defs = () => [
    techUnit('fieldA', 0, 'field', 'm:fieldA'),
    techUnit('buffB', 1, 'buff', 'm:buffB'),
    techUnit('fieldC', 2, 'field', 'm:fieldC'),
    techUnit('attackD', 3, 'attack', 'm:attackD'),
    techUnit('attackE', 4, 'attack', 'm:attackE'),
    techUnit('foe', 5, 'buff', 'm:foe', 'enemy'),
  ];
  const run = (initiator?: number) => createBattle(defs(), { log: true, techniques: true, techniquePoints: 5, techniqueInitiator: initiator });

  it('keeps only the last field technique, one attack initiator, and all buff techniques', () => {
    const b = run();
    // fieldC overwrote fieldA; attackD is the default initiator so attackE is skipped; buffB applies
    expect(marks(b)).toEqual(['m:attackD', 'm:buffB', 'm:fieldC']);
    // 3 techniques used → 2 points left
    expect(b.st.techniquePoints).toBe(2);
    const log = b.st.log.map((e) => e.text).join('\n');
    expect(log).toContain('場地類秘技最多存在 1 個');
    expect(log).toContain('攻擊開場類秘技僅先手觸發');
    expect(log).toContain('fieldA');
    expect(log).toContain('attackE');
  });

  it('lets the configured initiator be the one whose attack technique fires', () => {
    const b = run(4);
    expect(marks(b)).toEqual(['m:attackE', 'm:buffB', 'm:fieldC']);
    const log = b.st.log.map((e) => e.text).join('\n');
    expect(log).toContain('先手：attackE');
  });

  it('does not charge points for techniques that were overwritten or not initiated', () => {
    const b = run(4);
    // fired: buffB, fieldC, attackE = 3 → left 2
    expect(b.st.techniquePoints).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
// scenario presets (crawled endgame rosters)
// ---------------------------------------------------------------------------------------------
describe('endgame scenario presets', () => {
  it('contains all four modes with every crawled period', () => {
    expect(SCENARIOS.moc.length).toBe(38);
    expect(SCENARIOS.fiction.length).toBe(29);
    expect(SCENARIOS.doom.length).toBe(24);
    expect(SCENARIOS.peak.length).toBe(12);
    expect(SCENARIOS.moc[0].id).toBe('1038');
    expect(SCENARIOS.fiction[0].id).toBe('2029');
    expect(SCENARIOS.doom[0].id).toBe('3024');
    expect(SCENARIOS.peak[0].id).toBe('12');
  });

  it('Pure Fiction #2029 node 1 wave 1 matches the source totals (狸猫记者 525,255 HP each)', () => {
    const season = SCENARIOS.fiction.find((s) => s.id === '2029')!;
    const group = season.stages[0].groups[0];
    expect(group.sideHp).toBe(141337474);
    expect(group.waves.length).toBe(3);
    const wave1 = group.waves[0];
    expect(wave1.waveMultiplier).toBe(5);
    const total = wave1.monsters.reduce((sum, m) => sum + m.unitHp * m.count, 0);
    expect(total).toBe(wave1.waveHp);
    expect(total).toBe(7966371);
    const furbo = wave1.monsters.find((m) => m.id === '501211002')!;
    expect(furbo.count).toBe(2);
    expect(furbo.unitHp).toBe(525255);
  });

  it('all scenario monster ids exist in the 4.8 enemy table', () => {
    const missing: string[] = [];
    for (const list of Object.values(SCENARIOS)) {
      for (const season of list) {
        for (const stage of season.stages) {
          for (const group of stage.groups) {
            for (const wave of group.waves) {
              for (const m of wave.monsters) if (!ENEMIES[m.id]) missing.push(`${season.id}:${m.id}(${m.name})`);
            }
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('builds enemies from a scenario wave with exact unit HP', () => {
    const season = SCENARIOS.fiction.find((s) => s.id === '2029')!;
    const wave1 = season.stages[0].groups[0].waves[0];
    const cfg: SimConfig = {
      team: [{ characterId: '1102', technique: false }],
      enemies: wave1.monsters.map((m) => ({ enemyId: m.id, name: m.name, level: m.level, growth: wave1.waveMultiplier, count: m.count, wave: wave1.waveIndex - 1, unitHp: m.unitHp })),
    };
    const b = createSimulation(cfg, { log: false });
    // 2 + 1 + 13 + 14 = 30 enemies in wave 1
    const foes = b.defs.filter((d) => d.side === 'enemy');
    expect(foes.length).toBe(30);
    const totalHp = foes.reduce((sum, d) => sum + (d.base.HP ?? 0), 0);
    expect(totalHp).toBe(wave1.waveHp);
    // the first two are 狸猫记者 at 525,255 HP
    expect(foes[0].name).toBe('狸猫记者');
    expect(foes[0].base.HP).toBe(525255);
    expect(foes[1].base.HP).toBe(525255);
  });

  it('splits an explicit unitHp across phase bars by PhaseList ratios', () => {
    const enemy = ENEMIES['1005010']; // 可可利亚，虚妄之母: phases 1 + 0.6
    expect(enemy.phases?.length).toBe(2);
    const def = buildEnemyUnit({ enemyId: '1005010', level: 85, unitHp: 160000 }, 0);
    expect(def.enemy?.phases?.reduce((a, b) => a + b, 0)).toBe(160000);
    expect(def.base.HP).toBe(100000); // 1 / 1.6 of the total
    expect(def.enemy?.phases?.[1]).toBe(60000);
  });

  it('runs a full fight on a scenario node (Pure Fiction #2029 node 1, first wave only)', () => {
    const season = SCENARIOS.fiction.find((s) => s.id === '2029')!;
    const group = season.stages[0].groups[0];
    const team: AllyBuildConfig[] = ['1102', '1101', '1202', '1106'].map((id) => ({ characterId: id, technique: id === '1106' }));
    const cfg: SimConfig = {
      team,
      enemies: group.waves[0].monsters.map((m) => ({ enemyId: m.id, name: m.name, level: m.level, growth: group.waves[0].waveMultiplier, count: m.count, wave: 0, unitHp: m.unitHp })),
    };
    const b = createSimulation(cfg, { log: true, maxSteps: 400 });
    for (let n = 0; n < 200; n++) if (advance(b, autoDriver()).kind === 'done') break;
    expect(b.defs.flatMap((d) => d.modules ?? []).length).toBeGreaterThan(0);
    expect(['win', 'lose', 'limit']).toContain(b.st.outcome);
    // The attack-type technique of Pela is the only card that fires; buffs of Seele/Bronya/Tingyun still apply.
    expect(b.st.log.some((e) => e.text.includes('秘技·溫差'))).toBe(true);
  });
});
