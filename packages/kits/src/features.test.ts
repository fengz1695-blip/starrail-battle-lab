import { describe, expect, it } from 'vitest';
import { advance, autoDriver, createBattle, DEFAULT_RULES, type Driver, type UnitDef, type Kit } from '../../engine/src/index.ts';
import { relicMainValue, relicSetCounts, relicStats, type RelicPiece } from '../../data/src/index.ts';
import { createSimulation, effectiveSkillLevel, type SimConfig } from './index.ts';

const text = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');

// ---------------------------------------------------------------------------------------------
// multi-phase boss
// ---------------------------------------------------------------------------------------------
describe('multi-phase boss', () => {
  function bossBattle(phases: number[]) {
    const target: Kit = { id: 'boss', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } };
    const dummy: Kit = { id: 'dummy', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } };
    const defs: UnitDef[] = [
      { key: 'boss', name: 'Boss', side: 'enemy', order: 0, element: 'Fire', level: 85, base: { HP: phases[0], ATK: 1, DEF: 1000, SPD: 100 }, trace: {}, equipment: {}, maxEnergy: 0, kit: target, enemy: { maxToughness: 60, weaknesses: ['Fire'], phases } },
      { key: 'ally', name: 'Ally', side: 'ally', order: 1, element: 'Fire', level: 80, base: { HP: 100000, ATK: 1000, DEF: 1000, SPD: 100 }, trace: {}, equipment: {}, maxEnergy: 0, kit: dummy },
    ];
    return createBattle(defs, { log: true, techniques: false });
  }

  it('turns a depleted phase bar into the next phase, clears debuffs, refills toughness and acts immediately', () => {
    const b = bossBattle([1000, 2000, 3000]);
    b.st.units[0].statuses.push({ id: 'test:dot', name: 'dot', kind: 'debuff', stacks: 1, maxStacks: 1, refresh: true, tags: [], source: 1, seq: 0 });
    b.st.units[0].toughness = 10;
    b.st.units[0].broken = true;
    b.st.units[0].av = 5000; // far away; the phase change must pull it to the front
    // Effective damage ≈ base × 0.5 (DEF) × 0.9 (not broken) × 1.025 (crit) ≈ 0.46 × base.
    const r = b.ctx.hit(1, 0, { element: 'Fire', kind: 'basic', baseOverride: 5000 })[0];
    expect(r.killed).toBe(false);
    const boss = b.st.units[0];
    expect(boss.phase).toBe(1);
    expect(boss.alive).toBe(true);
    expect(boss.hp).toBe(2000);
    expect(boss.maxHp).toBe(2000);
    expect(boss.statuses).toEqual([]);
    expect(boss.broken).toBe(false);
    expect(boss.toughness).toBe(60);
    expect(boss.av).toBe(0);
    expect(boss.extraNext).toBe(false);
    expect(boss.resumeAv).toBeUndefined();
    expect(text(b)).toContain('進入第 2 階段');
    const next = advance(b, autoDriver({ ults: 'never' }));
    expect(next).toMatchObject({ kind: 'action', unit: 0 }); // acted immediately
  });

  it('survives earlier phases and dies only when the final phase is depleted', () => {
    const b = bossBattle([1000, 2000]);
    b.ctx.hit(1, 0, { element: 'Fire', kind: 'basic', baseOverride: 5000 }); // phase 2
    const second = b.ctx.hit(1, 0, { element: 'Fire', kind: 'basic', baseOverride: 9000 })[0];
    expect(second.killed).toBe(true);
    expect(b.st.units[0].alive).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// technique points
// ---------------------------------------------------------------------------------------------
describe('technique points', () => {
  const withTech = (points: number) => createSimulation({
    team: [{ characterId: '1102', technique: true }, { characterId: '1101', technique: true }],
    enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 100 }],
  }, { techniquePoints: points, log: true });

  it('uses one technique per point and stops when the points run out', () => {
    const one = withTech(1);
    expect(one.st.techniquePoints).toBe(0);
    expect(one.st.log.some((e) => e.text.includes('秘技點不足'))).toBe(true);
    // Seele's technique fired (Amplified on herself); Bronya's did not (no 士氣 on anyone)
    expect(one.st.units[0].statuses.some((s) => s.id === 'seele:amp')).toBe(true);
    expect(one.st.units.flatMap((u) => u.statuses).some((s) => s.id === 'bronya:tech')).toBe(false);

    const two = withTech(2);
    expect(two.st.techniquePoints).toBe(0);
    expect(two.st.units.flatMap((u) => u.statuses).some((s) => s.id === 'bronya:tech')).toBe(true);
  });

  it('records the remaining technique points', () => {
    const b = withTech(5);
    expect(b.st.techniquePoints).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------
// relic loadout (per-piece)
// ---------------------------------------------------------------------------------------------
describe('per-piece relics', () => {
  const piece = (slot: RelicPiece['slot'], setId: string, main: RelicPiece['main'], level = 15): RelicPiece => ({ slot, setId, level, main });
  const build = (pieces: RelicPiece[]) => ({ pieces });

  it('computes main stats per slot and level, and counts only matching slots towards sets', () => {
    const loadout = build([
      piece('head', '108', 'HP'), piece('hands', '108', 'ATK'), piece('body', '108', 'CR'), piece('feet', '108', 'SPD'),
      piece('sphere', '301', 'Quantum_DMG'), piece('rope', '301', 'ATK_P'),
    ]);
    const counts = relicSetCounts(loadout);
    expect(counts.cavern['108']).toBe(4);
    expect(counts.planar['301']).toBe(2);
    const stats = relicStats(loadout);
    expect(stats.HP_F).toBeCloseTo(705.6, 6);
    expect(stats.ATK_F).toBeCloseTo(352.8, 6);
    expect(stats.CR).toBeCloseTo(0.324, 6);
    expect(stats.SPD_F).toBeCloseTo(25.032, 6);
    expect(stats.Quantum_DMG).toBeCloseTo(relicMainValue('Quantum_DMG', 15) + 0.1, 6); // sphere main + Genius 2pc
    // 4pc Genius: ignore DEF is a behaviour (kit module), the 2pc quantum DMG +10% is in data stats
    expect(stats.ATK_P).toBeCloseTo(0.432 + 0.12 /* 301 2pc */, 6);
  });

  it('supports 2+2 cavern splits and ignores wrong-slot sets', () => {
    const split = build([
      piece('head', '102', 'HP'), piece('hands', '102', 'ATK'), piece('body', '114', 'CR'), piece('feet', '114', 'SPD'),
      piece('sphere', '302', 'HP_P'), piece('rope', '302', 'ERR'),
    ]);
    const counts = relicSetCounts(split);
    expect(counts.cavern['102']).toBe(2);
    expect(counts.cavern['114']).toBe(2);
    const stats = relicStats(split);
    expect(stats.ATK_P).toBeCloseTo(0.12, 6); // Musketeer 2pc
    expect(stats.SPD_P).toBeCloseTo(0.06, 6); // Messenger 2pc
    expect(stats.HP_P).toBeCloseTo(0.432 + 0.12, 6); // sphere main + Fleet 2pc
    // a planar set placed on a cavern slot is not counted
    const wrong = build([piece('head', '301', 'HP'), piece('sphere', '102', 'ATK_P')]);
    expect(relicSetCounts(wrong)).toEqual({ cavern: {}, planar: {} });
  });

  it('scales main stats with enhancement level', () => {
    expect(relicMainValue('CR', 15)).toBeCloseTo(0.324, 6);
    expect(relicMainValue('CR', 0)).toBeCloseTo(0.05184, 6);
    expect(relicMainValue('SPD', 0)).toBeCloseTo(4.032, 6);
  });
});

// ---------------------------------------------------------------------------------------------
// eidolon skill level bonuses
// ---------------------------------------------------------------------------------------------
describe('eidolon skill-level bonuses', () => {
  it('auto-adds E3/E5 levels with caps', () => {
    expect(effectiveSkillLevel('1102', 'skill', 10, 0)).toBe(10);
    expect(effectiveSkillLevel('1102', 'skill', 10, 3)).toBe(12);
    expect(effectiveSkillLevel('1102', 'ult', 10, 3)).toBe(10);
    expect(effectiveSkillLevel('1102', 'ult', 10, 5)).toBe(12);
    expect(effectiveSkillLevel('1102', 'basic', 9, 5)).toBe(10); // capped at 10
    expect(effectiveSkillLevel('1102', 'skill', 14, 3)).toBe(15); // capped at 15
  });

  it('is what the kit actually reads: E3 raises Seele skill multiplier from 220% to 253%', () => {
    const run = (eidolon: number, log: boolean) => createSimulation({
      team: [{ characterId: '1102', technique: false, eidolon }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 10000 }],
    }, { log });
    const e0 = run(0, true);
    advance(e0, autoDriver({ ults: 'never' }));
    const e3 = run(3, true);
    advance(e3, autoDriver({ ults: 'never' }));
    const base0 = (e0.st.log.find((e) => e.kind === 'hit' && (e.data as { name?: string })?.name === '歸刃')?.data as { base: number }).base;
    const base3 = (e3.st.log.find((e) => e.kind === 'hit' && (e.data as { name?: string })?.name === '歸刃')?.data as { base: number }).base;
    expect(base3 / base0).toBeCloseTo(2.42 / 2.2, 4); // L12 242% / L10 220%
  });
});

// ---------------------------------------------------------------------------------------------
// boss preset scenario runs end to end
// ---------------------------------------------------------------------------------------------
describe('boss preset (3-phase Kafka)', () => {
  it('transitions through all phases and finishes with a win', () => {
    const config: SimConfig = {
      team: [
        { characterId: '1102', lightConeId: '23001', technique: true, relics: { pieces: [ { slot: 'head', setId: '108' }, { slot: 'hands', setId: '108' }, { slot: 'body', setId: '108', main: 'CR' }, { slot: 'feet', setId: '108', main: 'SPD' }, { slot: 'sphere', setId: '301', main: 'Quantum_DMG' }, { slot: 'rope', setId: '301', main: 'ATK_P' } ] } },
        { characterId: '1101', lightConeId: '23003', technique: true },
        { characterId: '1202', lightConeId: '21018', technique: true },
        { characterId: '1106', lightConeId: '21001', technique: true },
      ],
      enemies: [{ enemyId: '2004011', level: 85, growth: 1, hpMult: 0.3 }],
    };
    const b = createSimulation(config, { log: true });
    const driver: Driver = autoDriver();
    for (let n = 0; n < 300; n++) {
      const r = advance(b, driver);
      if (r.kind === 'done') break;
    }
    const log = b.st.log.map((e) => e.text).join('\n');
    expect(b.st.outcome).toBe('win');
    expect(log).toContain('進入第 2 階段');
    expect(log).toContain('進入第 3 階段');
    expect(b.st.units[4].phase).toBe(2);
  });
});

void DEFAULT_RULES;
