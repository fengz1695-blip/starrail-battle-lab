import { describe, expect, it } from 'vitest';
import { optimizeActions, planDriver, simulatePlan, stateFingerprint } from './index.ts';
import { advance, autoDriver } from '../../engine/src/index.ts';
import { createSimulation } from '../../kits/src/index.ts';
import type { SimConfig } from '../../kits/src/index.ts';
import type { RelicPiece } from '../../data/src/index.ts';
import type { StatKey } from '../../engine/src/index.ts';

const relics = (set4: string, set2: string, sphere: StatKey, rope: StatKey, feet: StatKey = 'SPD'): { pieces: RelicPiece[] } => ({
  pieces: [
    { slot: 'head', setId: set4, level: 15 },
    { slot: 'hands', setId: set4, level: 15 },
    { slot: 'body', setId: set4, level: 15, main: 'CR' },
    { slot: 'feet', setId: set4, level: 15, main: feet },
    { slot: 'sphere', setId: set2, level: 15, main: sphere },
    { slot: 'rope', setId: set2, level: 15, main: rope },
  ],
});

describe('optimizer', () => {
  it('keeps search states distinct when module runtime state, statuses, or RNG differs', () => {
    const config: SimConfig = {
      team: [{ characterId: '1102', technique: false, relics: relics('108', '301', 'Quantum_DMG', 'ATK_P') }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 20, count: 1 }],
    };
    const a = createSimulation(config, { log: false });
    const b = createSimulation(config, { log: false });
    expect(stateFingerprint(a)).toBe(stateFingerprint(b));

    // Module state is part of UnitState.mods and can distinguish otherwise identical battle bars.
    b.st.units[0].mods[0] = { mechanicCounter: 1 };
    expect(stateFingerprint(b)).not.toBe(stateFingerprint(a));

    b.st.units[0].mods[0] = a.st.units[0].mods[0];
    b.st.rng.s += 1;
    expect(stateFingerprint(b)).not.toBe(stateFingerprint(a));

    // Cache generation / query history is not a combat mechanic and must not block equivalent states merging.
    b.st.rng.s = a.st.rng.s;
    b.st.statsEpoch += 10;
    b.st.units[0].version += 4;
    b.st.units[0].cache = undefined;
    expect(stateFingerprint(b)).toBe(stateFingerprint(a));

    const withStatus = createSimulation(config, { log: false });
    const statusChanged = createSimulation(config, { log: false });
    const dot = { id: 'fingerprint-dot', kind: 'dot' as const, turns: 2, dot: { element: 'Fire' as const, flat: 100 } };
    withStatus.ctx.apply(0, dot, 1);
    statusChanged.ctx.apply(0, dot, 1);
    expect(stateFingerprint(withStatus)).toBe(stateFingerprint(statusChanged));
    statusChanged.ctx.status(0, 'fingerprint-dot')!.dot!.flat = 101;
    expect(stateFingerprint(withStatus)).not.toBe(stateFingerprint(statusChanged));

    // Battle logs are observational history and should not prevent otherwise identical states merging.
    statusChanged.ctx.status(0, 'fingerprint-dot')!.dot!.flat = 100;
    statusChanged.st.log.push({ i: 1, av: 0, cycle: 1, kind: 'info', text: 'log-only difference' });
    expect(stateFingerprint(withStatus)).toBe(stateFingerprint(statusChanged));
  });
  it('finds a winning plan that replays to the same result', () => {
    const config: SimConfig = {
      team: [
        { characterId: '1102', technique: false, relics: relics('108', '301', 'Quantum_DMG', 'ATK_P') },
        { characterId: '1101', technique: false, relics: relics('114', '308', 'Wind_DMG', 'ERR') },
      ],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.3, count: 1 }],
    };
    const result = optimizeActions(config, { beamWidth: 8, maxDepth: 14 });
    expect(result.expanded).toBeGreaterThan(0);
    expect(result.outcome).toBe('win');
    expect(result.plan.length).toBeGreaterThan(0);
    expect(result.readable.length).toBe(result.plan.length);
    const replay = simulatePlan(config, result.plan);
    expect(replay.battle.st.outcome).toBe('win');
    expect(result.enemyRemainingHp).toBe(0);
  });

  it('uses ultimate windows when they improve the outcome', () => {
    const config: SimConfig = {
      team: [{ characterId: '1202', technique: false, relics: relics('102', '302', 'Lightning_DMG', 'ERR') }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 2, count: 1 }],
    };
    const withUlt = optimizeActions(config, { beamWidth: 8, maxDepth: 16, options: { startEnergyRatio: 1 } });
    const withoutUlt = optimizeActions(config, { beamWidth: 8, maxDepth: 16, options: { startEnergyRatio: 0 } });
    expect(withUlt.enemyRemainingHp).toBeLessThanOrEqual(withoutUlt.enemyRemainingHp);
    expect(withUlt.plan.some((step) => step.kind === 'ult')).toBe(true);
  });

  it('evaluates keep-turn chains (龍力自在 → enhanced basic) as one turn instead of pruning the setup actions', () => {
    const config: SimConfig = {
      team: [{ characterId: '1213', technique: false, relics: relics('102', '301', 'Imaginary_DMG', 'ATK_P') }],
      // Keep the imported real 2.8× enemy Skill01 from dominating this optimizer
      // regression: this test exercises the Imbibitor Lunae keep-turn chain, not enemy lethality.
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 0.5, atkMult: 0.05, count: 1 }],
    };
    const result = optimizeActions(config, { beamWidth: 8, maxDepth: 16 });
    expect(result.outcome).toBe('win');
    const abilities = result.plan.filter((s) => s.kind === 'turn').map((s) => s.ability);
    expect(abilities.some((a) => ['basic1', 'basic2', 'basic3'].includes(a))).toBe(true);
    expect(abilities.filter((a) => a === 'skill').length).toBeGreaterThan(0);
    const replay = simulatePlan(config, result.plan);
    expect(replay.battle.st.outcome).toBe('win');
  });

  it('replays ultimates at their planned decision point even when an unrecorded enemy/summon turn granted the energy', () => {
    const config: SimConfig = {
      team: [
        { characterId: '1224', technique: false, eidolon: 6 },
        { characterId: '1102', technique: false },
        { characterId: '1101', technique: false },
        { characterId: '1217', technique: false },
      ],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1, atkMult: 0.1, count: 1 }],
    };
    const result = optimizeActions(config, { beamWidth: 16, maxDepth: 30 });
    expect(result.outcome).toBe('win');
    expect(result.plan.every((s) => typeof s.atStep === 'number')).toBe(true);
    // Replaying must not throw "used an ultimate without enough energy" and must reach the same win.
    expect(() => simulatePlan(config, result.plan)).not.toThrow();
    const replay = simulatePlan(config, result.plan);
    expect(replay.battle.st.outcome).toBe('win');
  });

  it('planDriver follows the auto policy (including ultimates) after an unfinished plan and matches simulatePlan', () => {
    const config: SimConfig = {
      team: [
        { characterId: '1102', technique: false, relics: relics('108', '301', 'Quantum_DMG', 'ATK_P') },
        { characterId: '1101', technique: false, relics: relics('114', '308', 'Wind_DMG', 'ERR') },
      ],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 20, atkMult: 0.05, count: 1 }],
    };
    const options = { startEnergyRatio: 1 };
    const optimized = optimizeActions(config, { beamWidth: 4, maxDepth: 4, options });
    expect(optimized.plan.length).toBeGreaterThan(0);
    const replay = simulatePlan(config, optimized.plan, options);
    const direct = createSimulation(config, { ...options, log: false });
    const driver = planDriver(optimized.plan);
    let guard = 0;
    while (!direct.st.outcome && guard++ < 4000) advance(direct, driver);
    expect(direct.st.outcome).toBe(replay.battle.st.outcome);
    expect(direct.st.cyclesUsed).toBe(replay.battle.st.cyclesUsed);
    expect(direct.st.totalAv).toBeCloseTo(replay.battle.st.totalAv, 6);

    // Empty plan: planDriver must not silently disable auto ultimates.
    const solo: SimConfig = {
      team: [{ characterId: '1202', technique: false }],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 2, atkMult: 0.05, count: 1 }],
    };
    const auto = simulatePlan(solo, [], { startEnergyRatio: 1 });
    const viaDriver = createSimulation(solo, { startEnergyRatio: 1, log: true });
    const emptyDriver = planDriver([]);
    let g2 = 0;
    while (!viaDriver.st.outcome && g2++ < 4000) advance(viaDriver, emptyDriver);
    expect(viaDriver.st.outcome).toBe(auto.battle.st.outcome);
    expect(viaDriver.st.totalAv).toBeCloseTo(auto.battle.st.totalAv, 6);
    expect(viaDriver.st.log.some((l) => l.text.includes('慶雲光覆儀禱'))).toBe(true);
    // Keep autoDriver import used for parity sanity.
    const autoB = createSimulation(solo, { startEnergyRatio: 1, log: false });
    let g3 = 0;
    while (!autoB.st.outcome && g3++ < 4000) advance(autoB, autoDriver());
    expect(autoB.st.cyclesUsed).toBe(viaDriver.st.cyclesUsed);
  });

  it('never returns a depth-limited plan slower than plain auto-play', () => {
    const config: SimConfig = {
      team: [
        { characterId: '1102', technique: false, relics: relics('108', '301', 'Quantum_DMG', 'ATK_P') },
        { characterId: '1101', technique: false, relics: relics('114', '308', 'Wind_DMG', 'ERR') },
      ],
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 10, atkMult: 0.05, count: 1 }],
    };
    const options = { startEnergyRatio: 1 };
    const autoBattle = createSimulation(config, { ...options, log: false });
    let g = 0;
    while (!autoBattle.st.outcome && g++ < 4000) advance(autoBattle, autoDriver());
    for (const maxDepth of [1, 4]) {
      const result = optimizeActions(config, { beamWidth: 4, maxDepth, options });
      expect(result.outcome).toBe(autoBattle.st.outcome);
      expect(result.outcome).toBe('win');
      expect(result.totalAv).toBeLessThanOrEqual(autoBattle.st.totalAv + 1e-6);
      // The returned plan also replays to the same reported duration.
      const replay = simulatePlan(config, result.plan, options);
      expect(replay.battle.st.outcome).toBe('win');
      expect(replay.battle.st.totalAv).toBeCloseTo(result.totalAv, 6);
    }
  });
});
