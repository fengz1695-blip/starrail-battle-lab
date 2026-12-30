import { describe, expect, it } from 'vitest';
import { advance, createBattle, type UnitDef } from '../../engine/src/index.ts';
import type { RelicLoadout } from '../../data/src/index.ts';
import {
  SIM_RULES,
  buildAllyUnit,
  buildEnemyUnit,
  createSimulation,
  effectiveTechniqueType,
  previewAllyStats,
  previewStatSources,
} from './index.ts';

const enemyDef = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002',
  level: 85,
  growth: 1,
  hpMult: 1000,
  atkMult: 0.05,
  ...over,
});

const planar = (setId: string): RelicLoadout => ({
  pieces: [
    { slot: 'sphere', setId, level: 15, main: 'ATK_P' },
    { slot: 'rope', setId, level: 15, main: 'ATK_P' },
  ],
});

const logData = (entry: unknown): Record<string, unknown> => ((entry as { data?: Record<string, unknown> | null } | undefined)?.data ?? {});
const num = (entry: unknown, key: string): number => Number(logData(entry)[key] ?? NaN);

describe('engine formula and event regressions', () => {
  it('combines DMG_REDUCTION multiplicatively, applies WEAKEN as its own zone, and removes depleted shields', () => {
    const b = createSimulation(
      { team: [{ characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: false, startEnergyRatio: 0 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const before = b.ctx.stats(0).DMG_REDUCTION ?? 0;
    b.ctx.apply(0, { id: 't:dr1', name: 'dr1', kind: 'buff', stats: { DMG_REDUCTION: 0.5 } }, 0);
    b.ctx.apply(0, { id: 't:dr2', name: 'dr2', kind: 'buff', stats: { DMG_REDUCTION: 0.5 } }, 0);
    expect(b.ctx.stats(0).DMG_REDUCTION).toBeCloseTo(1 - (1 - before) * 0.5 * 0.5, 9);

    // WEAKEN sits on the attacker and reduces outgoing damage by its own multiplicative factor.
    const hit0 = b.ctx.hit(0, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    b.ctx.apply(0, { id: 't:weaken', name: 'weaken', kind: 'debuff', stats: { WEAKEN: 0.2 } }, 0);
    const hitW = b.ctx.hit(0, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(hitW.breakdown.weaken).toBeCloseTo(0.2, 9);
    expect(hitW.damage / hit0.damage).toBeCloseTo(0.8, 6);

    b.ctx.addShield(0, { id: 't:shield', name: '盾', amount: 10, source: 0 });
    expect(b.ctx.status(0, 't:shield')).toBeTruthy();
    const hp0 = b.st.units[0].hp;
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'skill', baseOverride: 500 });
    expect(b.ctx.status(0, 't:shield')).toBeUndefined();
    expect(hp0 - b.st.units[0].hp).toBeGreaterThan(0);
  });

  it('applies the 4.x elemental break effects and break damage scaling', () => {
    const fire = createSimulation({ team: [{ characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const fe = fire.defs.findIndex((d) => d.side === 'enemy');
    expect(fire.ctx.toughness(0, fe, 1000, 'Fire', true)).toBe(true);
    expect(fire.st.units[fe].broken).toBe(true);
    const fireDot = fire.ctx.status(fe, 'break:Fire:dot');
    expect(fireDot?.dot?.isBreakDot).toBe(true);
    expect(fireDot?.dot?.breakAmount).toBeCloseTo(fire.rules.breakBase(80) * 1.0, 6);
    const breakHit = fire.st.log.find((l) => l.kind === 'hit' && logData(l).kind === 'break');
    expect(breakHit).toBeTruthy();
    // Fire has ×2 break scaling in 4.x: breakBase × element scaling × toughness factor × (1 + BE).
    const edef = fire.defs[fe].enemy!;
    const expectedBreak = fire.rules.breakBase(80) * 2 * (0.5 + edef.maxToughness / 120) * (1 + (fire.ctx.stats(0).BE ?? 0));
    expect(num(breakHit, 'base')).toBeCloseTo(expectedBreak, 2);

    const quantum = createSimulation({ team: [{ characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false });
    const qe = quantum.defs.findIndex((d) => d.side === 'enemy');
    expect(quantum.ctx.toughness(0, qe, 1000, 'Quantum', true)).toBe(true);
    expect(quantum.ctx.status(qe, 'break:Quantum:control')).toBeUndefined();
    expect(quantum.ctx.status(qe, 'break:Quantum:entangle')?.control).toBe('entangle');
  });

  it('coalesces multi-target attacks into one afterAttack and caps the field at 5 enemies with refill', () => {
    // Herta skill loops over all enemies; coalescing should emit a single afterAttack for the ability.
    const herta = buildAllyUnit({ characterId: '1009', technique: false }, 0);
    const stats: { after: number; beforeTargets: number[] } = { after: 0, beforeTargets: [] };
    herta.modules!.push({
      id: 'test:coalesce',
      on: (event) => {
        if (event.type === 'afterAttack' && event.unit === 0) stats.after += 1;
        if (event.type === 'beforeAttack' && event.unit === 0) stats.beforeTargets.push(...event.targets);
      },
    });
    const enemies = [1, 2, 3].map((i) => buildEnemyUnit({ enemyId: '501211002', level: 85, hpMult: 1000, atkMult: 0.05 }, i));
    const b = createBattle([herta, ...enemies], { critMode: 'expectation', seed: 1, log: false, startSp: 3, techniques: false }, SIM_RULES);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(stats.after).toBe(1);
    expect(new Set(stats.beforeTargets).size).toBe(3);

    // 7 enemies in one wave: only 5 are on the field; killing one refills from the reserve.
    const many = createSimulation(
      { team: [{ characterId: '1102', technique: false }], enemies: [enemyDef({ count: 7, hpMult: 1 })] },
      { log: false },
    );
    const aliveEnemies = () => many.defs.map((d, i) => ({ d, i })).filter(({ d, i }) => d.side === 'enemy' && many.st.units[i].spawned && many.st.units[i].alive);
    expect(aliveEnemies().length).toBe(5);
    const first = aliveEnemies()[0].i;
    many.ctx.hit(0, first, { element: 'Quantum', kind: 'skill', baseOverride: 1e12 });
    expect(aliveEnemies().length).toBe(5);
    const spawned = many.st.units.filter((u, i) => many.defs[i].side === 'enemy' && u.spawned).length;
    expect(spawned).toBe(6);
  });

  it('resets action values/cycles on wave transitions only when the MoC rule is enabled', () => {
    const mk = (mode?: 'moc') => createSimulation(
      {
        team: [{ characterId: '1102', technique: false }],
        enemies: [
          { enemyId: '501211002', level: 85, growth: 1, hpMult: 0.00001, wave: 0, count: 1 },
          { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, wave: 1, count: 1 },
        ],
        ...(mode ? { scenario: { mode } } : {}),
      },
      { log: false },
    );
    const run = (mode?: 'moc') => {
      const b = mk(mode);
      const e0 = b.defs.findIndex((d) => d.side === 'enemy' && (d.wave ?? 0) === 0);
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e0] }) });
      return b;
    };
    const standard = run();
    const moc = run('moc');
    expect(standard.st.wave).toBe(1);
    expect(moc.st.wave).toBe(1);
    expect(moc.rules.waveResetsCycle).toBe(true);
    expect(standard.rules.waveResetsCycle).toBe(false);
    expect(moc.st.cycleAvLeft).toBeGreaterThan(standard.st.cycleAvLeft);
    expect(moc.st.cycleAvLeft).toBeCloseTo(150, 6);
  });
});

describe('character and equipment regressions', () => {
  it('effectiveTechniqueType overrides raw data classifications for attack-entry techniques', () => {
    for (const id of ['1102', '1108', '1213', '1223', '1302', '1314']) {
      expect(effectiveTechniqueType(id, 'buff')).toBe('attack');
    }
    expect(effectiveTechniqueType('1001', 'field')).toBe('field');
  });

  it('Kafka E2 aura requires E2 (already covered in kits2) and Bronya/E2 lasts through the immediate action', () => {
    const b = createSimulation(
      { team: [{ characterId: '1101', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: false, startSp: 3 },
    );
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(b.ctx.status(1, 'bronya:e2')?.remaining).toBe(2);
    expect(b.defs[0].kit.decide?.(b.ctx, 0)).toMatchObject({ ability: 'skill', targets: [1] });
  });

  it('healers do not spend Skill Points at full HP (Huohuo uses Basic)', () => {
    const b = createSimulation(
      { team: [{ characterId: '1217', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: false, startSp: 3 },
    );
    const cmd = b.defs[0].kit.decide?.(b.ctx, 0);
    expect(cmd?.ability).toBe('basic');
  });

  it('Silver Wolf keeps Firefly’s Fire weakness when replacing her own previous implant', () => {
    const b = createSimulation(
      { team: [{ characterId: '1006', technique: false }, { characterId: '1101', technique: false }], enemies: [enemyDef()] },
      { log: false, startSp: 3 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const edef = b.defs[e].enemy!;
    edef.weaknesses.length = 0;
    const u = b.st.units[e];
    b.ctx.implantWeakness(e, 'Fire', 1);
    u.extraWeaknesses.push('Ice');
    b.ctx.apply(e, { id: 'ff:weak', name: '火屬性弱點', kind: 'debuff', turns: 2 }, 1);
    b.st.units[0].mods[0] = { implanted: { [String(e)]: 'Ice' } };
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect(u.extraWeaknesses).toContain('Fire');
    expect(u.extraWeaknesses).not.toContain('Ice');
    expect(b.ctx.status(e, 'ff:weak')).toBeTruthy();
  });

  it('Jingliu enhanced E1 grants +36% CRIT DMG before damage and an always-on 80% max-HP crit-able extra hit', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1212', technique: false, enhanced: true, eidolon: 1 }],
        enemies: [enemyDef({ count: 2, atkMult: 0.01 })],
      },
      { log: true, startEnergyRatio: 0 },
    );
    const enemies = b.defs.map((d, i) => ({ d, i })).filter(({ d }) => d.side === 'enemy').map(({ i }) => i);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemies[0]]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemies[0]]);
    b.st.log.length = 0;
    b.defs[0].kit.abilities.enhanced.use(b.ctx, 0, [enemies[0]]);
    expect(b.ctx.status(0, 'jl:e1')?.stats?.CD).toBeCloseTo(0.36, 9);
    const extra = b.st.log.find((l) => l.kind === 'hit' && l.text.includes('月犯天關'));
    expect(extra).toBeTruthy();
    expect(num(extra, 'base')).toBeCloseTo(b.st.units[0].maxHp * 0.8, 1);
    expect(logData(extra).kind).toBe('skill');
  });

  it('Firefly converts overflow toughness on a breaking enhanced attack into Super Break damage', () => {
    const relics: RelicLoadout = { pieces: [{ slot: 'head', setId: '102', level: 15, subs: [{ stat: 'BE', value: 1.2 }] }] };
    const b = createSimulation(
      {
        team: [{ characterId: '1310', technique: false, enhanced: true, eidolon: 1, relics }],
        enemies: [enemyDef()],
      },
      { log: true, startEnergyRatio: 0 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const u = b.st.units[e];
    u.toughness = 30;
    u.broken = false;
    b.st.sp = 3;
    b.st.log.length = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'enhSkill', targets: [e] }) });
    expect(u.broken).toBe(true);
    const sb = b.st.log.find((l) => l.kind === 'hit' && l.text.includes('超擊破'));
    expect(sb).toBeTruthy();
    const be = b.ctx.stats(0).BE!;
    const expected = b.rules.breakBase(80) * (15 / 10) * (1 + be) * 1.0;
    expect(num(sb, 'base')).toBeCloseTo(expected, 1);
  });

  it('Duran triggers from any ally FUA; Arclight applies BE before the hit and sees implanted Fire weakness', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1102', technique: false, relics: planar('315') },
          { characterId: '1112', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: false, startSp: 3 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[1].kit.abilities.basic.use(b.ctx, 1, [e]);
    expect(b.ctx.status(0, 'set:315:stack')?.stacks).toBe(1);

    const a = createSimulation(
      { team: [{ characterId: '1102', technique: false, relics: planar('316') }], enemies: [enemyDef()] },
      { log: false, startSp: 3 },
    );
    const ae = a.defs.findIndex((d) => d.side === 'enemy');
    a.defs[ae].enemy!.weaknesses.length = 0;
    a.ctx.implantWeakness(ae, 'Fire', 0);
    a.ctx.attack(0, ae, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } }, 'basic', 'test');
    expect(a.ctx.status(0, 'set:316:be')?.stats?.BE).toBeCloseTo(0.4, 9);
  });

  it('318/323 ignore inactive countdowns and track active summons; 321 counts active on-field targets', () => {
    const statsWith = (charId: string, setId: string, technique = false) =>
      createSimulation(
        { team: [{ characterId: charId, technique, relics: planar(setId) }], enemies: [enemyDef()] },
        { log: false, startEnergyRatio: 0 },
      ).ctx.stats(0);
    const statsWithout = (charId: string) =>
      createSimulation({ team: [{ characterId: charId, technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 }).ctx.stats(0);
    // 318: Jing Yuan has Lightning-Lord active → +32%; Robin's inactive countdown must not count.
    expect(statsWith('1204', '318').CD! - statsWithout('1204').CD!).toBeCloseTo(0.16 + 0.32, 6);
    expect(statsWith('1309', '318').CD! - statsWithout('1309').CD!).toBeCloseTo(0.16, 6);
    // Lingsha's technique summons an active Fuyuan at battle start.
    expect(statsWith('1222', '318', true).CD! - statsWithout('1222').CD!).toBeCloseTo(0.16 + 0.32, 6);

    const mkTeam = (with321: boolean) => createSimulation(
      {
        team: [
          { characterId: '1204', technique: false, relics: with321 ? planar('321') : undefined },
          { characterId: '1102', technique: false },
          { characterId: '1101', technique: false },
          { characterId: '1217', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: false, startEnergyRatio: 0 },
    );
    const w = mkTeam(true);
    const wo = mkTeam(false);
    const we = w.defs.findIndex((d) => d.side === 'enemy');
    const woe = wo.defs.findIndex((d) => d.side === 'enemy');
    // 4 allies + active Lightning-Lord = 5 on-field targets → +9% DMG.
    const dBonus = w.ctx.hit(0, we, { element: 'Lightning', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dBase = wo.ctx.hit(0, woe, { element: 'Lightning', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dBonus - dBase).toBeCloseTo(0.09, 6);
  });

  it('memosprite HP_P/SPD_P scale derived panels and team buffs include memosprites but not non-memosprite summons', () => {
    // Tribbie's 神啟 and 知更鳥's skill buff cover a summoned memosprite (Ruan Mei skill with 衣匠).
    const b = createSimulation(
      {
        team: [
          { characterId: '1303', technique: false },
          { characterId: '1402', technique: false },
          { characterId: '1102', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: false, startEnergyRatio: 0 },
    );
    // Ruan Mei's skill applies 弦外音 to allies including any active memosprite; manually summon Aglaea's 衣匠.
    const rm = b.defs.findIndex((d) => d.kit.id === 'char:1303');
    const garment = b.defs.findIndex((d) => d.memosprite && d.kit.id.includes('garment'));
    const seele = b.defs.findIndex((d) => d.kit.id === 'char:1102');
    b.defs[rm].kit.abilities.skill!.use(b.ctx, rm, []);
    expect(b.ctx.status(seele, 'rm:aura')).toBeTruthy();
    // 衣匠 is not yet on field at battle start: the mask/skill is applied after summon through memospriteSummon.
    b.ctx.summonMemosprite(garment);
    expect(b.ctx.status(garment, 'rm:aura')).toBeTruthy();
    // 衣匠's SPD_P buffs must scale its derived SPD (base.SPD = 0).
    const memoState = b.st.units[garment].mods[0] as { baseSpd: number };
    memoState.baseSpd = 100;
    b.ctx.touch(garment);
    const baseSpd = b.ctx.stats(garment).SPD ?? 0;
    expect(baseSpd).toBeGreaterThan(0);
    b.ctx.apply(garment, { id: 'test:spd', name: '測試速度', kind: 'buff', stats: { SPD_P: 0.5 } }, garment);
    expect((b.ctx.stats(garment).SPD ?? 0) - baseSpd).toBeCloseTo(memoState.baseSpd * 0.5, 3);
    // Non-memosprite summon (Jing Yuan's Lightning-Lord) must not receive Huohuo E1's team SPD aura.
    const jy = createSimulation(
      { team: [{ characterId: '1217', technique: false, eidolon: 1 }, { characterId: '1204', technique: false }], enemies: [enemyDef()] },
      { log: false, startEnergyRatio: 0 },
    );
    const lord = jy.defs.findIndex((d) => d.summon && !d.memosprite && d.side === 'ally');
    const huo = jy.defs.findIndex((d) => d.kit.id === 'char:1217');
    expect(jy.ctx.status(huo, 'huo:renling')).toBeTruthy();
    const jyNoE1 = createSimulation(
      { team: [{ characterId: '1217', technique: false }, { characterId: '1204', technique: false }], enemies: [enemyDef()] },
      { log: false, startEnergyRatio: 0 },
    );
    const lordNoE1 = jyNoE1.defs.findIndex((d) => d.summon && !d.memosprite && d.side === 'ally');
    expect(jy.ctx.stats(lord).SPD).toBeCloseTo(jyNoE1.ctx.stats(lordNoE1).SPD ?? 0, 6);
  });

  it('301 threshold applies dynamically when SPD crosses 120 during battle', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1102', technique: false, relics: planar('301') }, { characterId: '1101', technique: false }],
        enemies: [enemyDef()],
      },
      { log: false, startEnergyRatio: 0 },
    );
    expect(b.ctx.stats(0).SPD!).toBeLessThan(120);
    b.ctx.apply(0, { id: 't:spd', name: '速度', kind: 'buff', stats: { SPD_C: 20 } }, 0);
    expect(b.ctx.status(0, 'set:301:atk')?.stats?.ATK_P).toBeCloseTo(0.12, 9);
  });

  it('previewStatSources emits no blank residual row', () => {
    const out = previewStatSources({ characterId: '1102', technique: false })!;
    for (const row of out.rows) {
      expect(Object.values(row.stats).some((v) => Math.abs(v ?? 0) > 1e-6)).toBe(true);
    }
  });

  it('light cone path mismatch keeps base stats only', () => {
    const on = previewAllyStats({ characterId: '1101', lightConeId: '23003', superimposition: 5 })!;
    const off = previewAllyStats({ characterId: '1102', lightConeId: '23003', superimposition: 5 })!;
    expect(on.ERR!).toBeCloseTo(0.18, 6);
    expect(off.ERR ?? 0).toBeCloseTo(0, 6);
  });

  it('310 Broken Keel grants +10% CD per wearer (stacks across wearers), while unique party sets (114/330) do not stack', () => {
    const keelWearer = (characterId: string) => ({
      characterId,
      technique: false,
      relics: {
        pieces: [
          { slot: 'sphere' as const, setId: '310', level: 15, main: 'HP_P' as const, subs: [{ stat: 'RES' as const, value: 0.25 }] },
          { slot: 'rope' as const, setId: '310', level: 15, main: 'HP_P' as const },
        ],
      },
    });
    const zero = createSimulation({ team: [{ characterId: '1102', technique: false }, { characterId: '1101', technique: false }, { characterId: '1106', technique: false }], enemies: [enemyDef()] }, { log: false });
    const one = createSimulation({ team: [{ characterId: '1102', technique: false }, keelWearer('1101'), { characterId: '1106', technique: false }], enemies: [enemyDef()] }, { log: false });
    const two = createSimulation({ team: [{ characterId: '1102', technique: false }, keelWearer('1101'), keelWearer('1106')], enemies: [enemyDef()] }, { log: false });
    expect(one.ctx.stats(0).CD! - zero.ctx.stats(0).CD!).toBeCloseTo(0.1, 6);
    expect(two.ctx.stats(0).CD! - zero.ctx.stats(0).CD!).toBeCloseTo(0.2, 6);

    const arcadiaWearer = (characterId: string) => ({
      characterId,
      technique: false,
      relics: {
        pieces: [
          { slot: 'feet' as const, setId: '102', level: 15, main: 'SPD' as const, subs: [{ stat: 'SPD' as const, value: 30 }] },
          { slot: 'sphere' as const, setId: '330', level: 15, main: 'HP_P' as const },
          { slot: 'rope' as const, setId: '330', level: 15, main: 'HP_P' as const },
        ],
      },
    });
    const arcOne = createSimulation({ team: [{ characterId: '1102', technique: false }, arcadiaWearer('1101'), { characterId: '1106', technique: false }], enemies: [enemyDef()] }, { log: false });
    const arcTwo = createSimulation({ team: [{ characterId: '1102', technique: false }, arcadiaWearer('1101'), arcadiaWearer('1106')], enemies: [enemyDef()] }, { log: false });
    expect(arcOne.ctx.stats(0).BE! - (zero.ctx.stats(0).BE ?? 0)).toBeCloseTo(0.18, 6);
    expect(arcTwo.ctx.stats(0).BE! - (zero.ctx.stats(0).BE ?? 0)).toBeCloseTo(0.18, 6);
  });

  it('Firefly Super Break receives Ultimate Break Vulnerability, 25% DEF ignore from 119 4pc at ≥250% BE, and zero dmgBoost leakage', () => {
    const cavalryHighBe: RelicLoadout = {
      pieces: [
        { slot: 'head', setId: '119', level: 15, subs: [{ stat: 'BE', value: 2.2 }] },
        { slot: 'hands', setId: '119', level: 15 },
        { slot: 'body', setId: '119', level: 15, main: 'ATK_P' },
        { slot: 'feet', setId: '119', level: 15, main: 'SPD' },
        { slot: 'sphere', setId: '328', level: 15, main: 'ATK_P' },
        { slot: 'rope', setId: '328', level: 15, main: 'BE' },
      ],
    };
    const b = createSimulation(
      { team: [{ characterId: '1310', technique: false, eidolon: 1, relics: cavalryHighBe }], enemies: [enemyDef()] },
      { log: true, startEnergyRatio: 0 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.ctx.stats(0).BE!).toBeGreaterThanOrEqual(2.5);
    b.st.units[e].broken = true;
    b.st.units[e].toughness = 0;
    b.st.log.length = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'enhSkill', targets: [e] }) });
    const sb = b.st.log.find((l) => l.kind === 'hit' && l.text.includes('超擊破'));
    expect(sb).toBeTruthy();
    // 328 planar (+8% dmgBoost at 240 maxEnergy) must NOT leak into Super Break.
    expect(num(sb, 'dmgBoost')).toBeCloseTo(0, 9);
    // Firefly Ult Lv10 grants +20% Break DMG Taken on Super Break.
    expect(num(sb, 'vuln')).toBeCloseTo(0.2, 6);
    // E1 (15% DEF ignore) + Iron Cavalry 4pc at ≥250% BE (10% + 15% = 25% DEF ignore) = 40% total DEF ignore.
    const def = b.ctx.stats(e).DEF!;
    const scale = 200 + 10 * b.defs[0].level;
    expect(num(sb, 'defMulti')).toBeCloseTo(scale / (def * 0.6 + scale), 4);
  });

  it('Silver Wolf enhanced weakness transfer works even when surviving enemies already hold Firefly Fire weakness', () => {
    const b = createSimulation(
      { team: [{ characterId: '1006', technique: false, enhanced: true }], enemies: [enemyDef({ count: 2 })] },
      { log: false, startSp: 3 },
    );
    const [e0, e1] = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    b.defs[e0].enemy!.weaknesses.length = 0;
    b.defs[e1].enemy!.weaknesses.length = 0;
    b.ctx.implantWeakness(e0, 'Fire', 1);
    b.ctx.implantWeakness(e1, 'Fire', 1);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e0]);
    expect(b.st.units[e0].extraWeaknesses).toContain('Quantum');
    b.ctx.hit(0, e0, { element: 'Quantum', kind: 'skill', baseOverride: 1e12 });
    expect(b.st.units[e1].extraWeaknesses).toContain('Fire');
    expect(b.st.units[e1].extraWeaknesses).toContain('Quantum');
  });

  it('124 Poet checks pre-combat SPD, 126 stacks on team-wide ally Ultimates, 23005 triggers through shields, 23026 persists through Concerto, and 24003 triggers on ally kills', () => {
    const poet4: RelicLoadout = {
      pieces: [
        { slot: 'head', setId: '124', level: 15 },
        { slot: 'hands', setId: '124', level: 15 },
        { slot: 'body', setId: '124', level: 15, main: 'ATK_P' },
        { slot: 'feet', setId: '124', level: 15, main: 'ATK_P' },
      ],
    };
    // Clara base SPD 90 × (1 − 0.08) = 82.8 (<95 → +32% CR), even if Ruan Mei's aura pushes in-combat SPD ≥95.
    const poet = createSimulation(
      { team: [{ characterId: '1107', technique: false, relics: poet4 }, { characterId: '1303', technique: false }], enemies: [enemyDef()] },
      { log: false },
    );
    expect(poet.ctx.status(0, 'set:124:cr')?.stats?.CR).toBeCloseTo(0.32, 6);

    // 126 Captain: Bronya's team-wide Ultimate grants 1 stack of 助力 to the wearer.
    const cap4: RelicLoadout = {
      pieces: [
        { slot: 'head', setId: '126', level: 15 },
        { slot: 'hands', setId: '126', level: 15 },
        { slot: 'body', setId: '126', level: 15, main: 'ATK_P' },
        { slot: 'feet', setId: '126', level: 15, main: 'SPD' },
      ],
    };
    const cap = createSimulation(
      { team: [{ characterId: '1102', technique: false, relics: cap4 }, { characterId: '1101', technique: false }], enemies: [enemyDef()] },
      { log: false, startEnergyRatio: 1 },
    );
    advance(cap, { ults: () => [{ unit: 1, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [2] }) });
    expect(cap.ctx.status(0, 'set:126:assist')?.stacks).toBe(1);

    // 23005 Moment of Victory triggers even when Gepard's shield absorbs 100% of the enemy attack.
    const gep = createSimulation(
      { team: [{ characterId: '1104', technique: true, lightConeId: '23005' }], enemies: [enemyDef()] },
      { log: false },
    );
    const ge = gep.defs.findIndex((d) => d.side === 'enemy');
    gep.ctx.attack(ge, 0, { element: 'Physical', kind: 'basic', baseOverride: 10 }, 'basic', 'poke');
    expect(gep.ctx.status(0, 'lc:23005:def')?.stats?.DEF_P).toBeCloseTo(0.24, 6);

    // 23026 Flowing Nightglow on Robin: teammate keeps +24% DMG across multiple turns during Concerto.
    const rob = createSimulation(
      { team: [{ characterId: '1309', technique: false, lightConeId: '23026' }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: false, startEnergyRatio: 1 },
    );
    const re = rob.defs.findIndex((d) => d.side === 'enemy');
    // Robin enters Concerto, advancing Seele to 0 AV; Seele takes her turn and must still keep lc:23026:dmg afterwards.
    advance(rob, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [re] }) });
    advance(rob, { ults: () => [], action: () => ({ ability: 'basic', targets: [re] }) });
    expect(rob.ctx.status(1, 'lc:23026:dmg')?.stats?.DMG_P).toBeCloseTo(0.24, 6);

    // 24003 Solitary Healing restores energy when a teammate kills an enemy carrying the wearer's DoT.
    const sol = createSimulation(
      { team: [{ characterId: '1005', technique: false, lightConeId: '24003' }, { characterId: '1102', technique: false }], enemies: [enemyDef({ hpMult: 0.01 })] },
      { log: false, startEnergyRatio: 0 },
    );
    const se = sol.defs.findIndex((d) => d.side === 'enemy');
    sol.ctx.apply(se, { id: 'kafka:shock', name: '觸電', kind: 'dot', turns: 2, dot: { element: 'Lightning', scaling: { ATK: 1 } } }, 0);
    sol.ctx.hit(1, se, { element: 'Quantum', kind: 'skill', baseOverride: 1e9 });
    // Kafka A4 掠奪 (+5 Energy on Shocked enemy death) + 24003 Solitary Healing S1 (+4 Energy) = 9.
    expect(sol.st.units[0].energy).toBeCloseTo(9, 6);
  });
});


describe('Hoolay raw ConfigAI replay', () => {
  const trainingAlly = (): UnitDef => ({
    key: 'test:training-dummy',
    name: '训练靶',
    side: 'ally',
    order: 0,
    element: 'Physical',
    level: 80,
    base: { HP: 100000, ATK: 100, DEF: 100, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: {
      id: 'test:training-dummy',
      abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } },
    },
  });

  it('replays Hoolay phase-one AIFlag rotation and maps Skill02 main/adjacent parameters', () => {
    const foe = buildEnemyUnit({ enemyId: '203401003', level: 85, unitHp: 100000 }, 1);
    const b = createBattle([trainingAlly(), foe], { log: true });
    const enemy = 1;
    b.ctx.addShield(0, { id: 'test:shield', name: '测试护盾', amount: 1000000, source: 0 });
    const skill = b.defs[enemy].kit.abilities.skill;
    for (let i = 0; i < 4; i++) {
      skill.use(b.ctx, enemy, []);
      b.ctx.emit({ type: 'turnEnd', unit: enemy, extra: false });
    }
    const names = b.st.log
      .filter((entry) => entry.kind === 'hit')
      .map((entry) => String((entry.data as { name?: string } | undefined)?.name ?? ''));
    expect(names).toEqual(['碎剑为牙', '斩铁成爪', '碎剑为牙', '雷动风咆，摧枯灭朽']);
    expect(b.st.log.some((entry) => entry.text.includes('主目标 1.8 倍、相邻目标 1.5 倍'))).toBe(true);
  });

  it('models full Hoolay third-phase Moon Rage, Skill03 power stacks, and break removal', () => {
    const foe = buildEnemyUnit({ enemyId: '2034012', level: 85, unitHp: 100000 }, 1);
    const b = createBattle([trainingAlly(), foe], { log: true });
    const enemy = 1;
    const before = b.ctx.stats(enemy).SPD ?? 0;
    b.st.units[enemy].phase = 2;
    b.ctx.emit({ type: 'phaseChange', unit: enemy, phase: 2 });
    expect(b.ctx.status(enemy, 'enemy:hoolay:moon-rage')).toBeTruthy();
    expect(b.ctx.stats(enemy).SPD).toBeCloseTo(before * 1.3, 6);

    b.ctx.addShield(0, { id: 'test:shield', name: '测试护盾', amount: 1000000, source: 0 });
    const skill = b.defs[enemy].kit.abilities.skill;
    skill.use(b.ctx, enemy, []); // phase 3: Skill04
    b.ctx.emit({ type: 'turnEnd', unit: enemy, extra: false });
    skill.use(b.ctx, enemy, []); // phase 3: Skill03
    expect(b.ctx.stacks(enemy, 'enemy:hoolay:red-moon-power')).toBe(1);

    b.ctx.emit({ type: 'break', target: enemy, source: 0, element: 'Physical' });
    expect(b.ctx.status(enemy, 'enemy:hoolay:moon-rage')).toBeUndefined();
  });
});
