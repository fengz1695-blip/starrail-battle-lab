import { describe, expect, it } from 'vitest';
import { advance, createBattle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, SIM_RULES, type SimConfig } from './index.ts';

interface RappaState {
  seal: boolean;
  ink: number;
  charges: number;
}

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies: SimConfig['enemies'] = [enemy()]) =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

/** Build defs, tweak them, then create the battle (techniques fire inside createBattle). */
const makeWithDefs = (team: SimConfig['team'], tweak: (defs: ReturnType<typeof buildTeamDefs>, e: number) => void, enemies: SimConfig['enemies'] = [enemy()]) => {
  const defs = buildTeamDefs({ team, enemies });
  const e = defs.findIndex((d) => d.side === 'enemy');
  tweak(defs, e);
  return { b: createBattle(defs, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0 }, SIM_RULES), e };
};

describe('Rappa (1317)', () => {
  it('Ultimate enters 結印 with 3 彩墨, grants an extra turn and the BE / WB-efficiency buff', () => {
    const b = make([{ characterId: '1317', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 140;
    const st = b.st.units[0].mods[0] as RappaState;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn should start'); } });
    expect(st.seal).toBe(true);
    expect(st.ink).toBe(3);
    const seal = b.ctx.status(0, 'rappa:seal');
    expect(seal?.stats?.BE).toBeCloseTo(0.3, 6); // ultimate level 10 → Break Effect +30%
    expect(seal?.stats?.BREAK_EFF).toBeCloseTo(0.5, 6); // Weakness Break Efficiency +50%
    // In 結印 the Ultimate is locked and only the Enhanced Basic is offered.
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0)).toEqual([]);
    expect(b.defs[0].kit.options!(b.ctx, 0).every((x) => x.ability === 'enhBasic')).toBe(true);
    // The extra turn follows the ultimate immediately, and the Enhanced Basic consumes 1 彩墨.
    const r = advance(b, { ults: () => [], action: () => ({ ability: 'enhBasic', targets: [e] }) });
    expect(r.kind === 'action' && r.unit === 0).toBe(true);
    expect(st.ink).toBe(2);
    expect(b.st.log.some((l) => l.kind === 'turn' && l.text.includes('額外回合'))).toBe(true);
  });

  it('Enhanced Basic consumes 彩墨 and exits 結印 after 3 uses; E1 adds DEF ignore and 20 energy on exit', () => {
    const { b, e } = makeWithDefs([{ characterId: '1317', technique: false, eidolon: 1 }], (defs, ei) => {
      defs[ei].enemy!.weaknesses = ['Imaginary'];
      defs[ei].enemy!.maxToughness = 120;
    });
    b.st.units[0].energy = 140;
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 10000;
    const st = b.st.units[0].mods[0] as RappaState;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(0, 'rappa:seal')?.stats?.DEF_PEN).toBeCloseTo(0.15, 6); // E1
    for (let n = 0; n < 3; n++) {
      const r = advance(b, { ults: () => [], action: () => ({ ability: 'enhBasic', targets: [e] }) });
      expect(r.kind === 'action' && r.unit === 0).toBe(true);
    }
    expect(st.ink).toBe(0);
    expect(st.seal).toBe(false);
    expect(b.ctx.status(0, 'rappa:seal')).toBeUndefined();
    // Toughness: 3 uses × 25 nominal × 1.5 (Weakness Break Efficiency) = 112.5 of 120.
    expect(b.st.units[e].toughness).toBeCloseTo(7.5, 6);
    expect(b.st.units[e].broken).toBe(false);
    // Energy: 5 after the ultimate + 20 per Enhanced Basic ×3 + 20 from E1 on exit.
    expect(b.st.units[0].energy).toBeCloseTo(85, 6);
  });

  it('Talent gains a charge on enemy break; the 3rd segment consumes it for extra Break DMG to all enemies', () => {
    const { b, e } = makeWithDefs([{ characterId: '1317', technique: false }], (defs, ei) => {
      defs[ei].enemy!.rank = 'normal';
      defs[ei].enemy!.weaknesses = [];
      defs[ei].enemy!.maxToughness = 10;
    }, [enemy(), enemy(), enemy()]);
    const es = [0, 1, 2].map((k) => e + k);
    for (const [k, i] of es.entries()) {
      if (k > 0) {
        b.defs[i].enemy!.rank = 'normal';
        b.defs[i].enemy!.weaknesses = [];
        b.defs[i].enemy!.maxToughness = 30;
      }
      b.st.units[i].toughness = b.defs[i].enemy!.maxToughness;
      b.st.units[i].av = 10000;
    }
    b.st.units[0].av = 10000;
    b.st.units[0].energy = 140;
    const st = b.st.units[0].mods[0] as RappaState;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [es[0]] }], action: () => { throw new Error('x'); } });
    advance(b, { ults: () => [], action: () => ({ ability: 'enhBasic', targets: [es[0]] }) });
    // A (10 toughness) broke on the 2nd segment off-weakness; that charge was consumed by the 3rd segment.
    expect(st.charges).toBe(0);
    expect(b.st.units[es[0]].broken).toBe(true);
    // Off-weakness hits at 50% × 1.5 (WB efficiency) = 0.75: B takes 3.75 ×3 segments + proc
    // toughness 3 × 1.5 (WB efficiency also scales the proc's toughness reduction) = 4.5.
    expect(b.st.units[es[1]].toughness).toBeCloseTo(14.25, 6);
    // C only takes segment 3 (3.75) + the proc's 4.5 toughness (ignores Weakness Type).
    expect(b.st.units[es[2]].toughness).toBeCloseTo(21.75, 6);
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('忍•科學•堪忍袋'))).toBe(true);
  });

  it('Technique breaks off-weakness; A2 grants an extra charge and 10 energy on an elite break', () => {
    const { b, e } = makeWithDefs([{ characterId: '1317' }], (defs, ei) => {
      defs[ei].enemy!.rank = 'elite';
      defs[ei].enemy!.weaknesses = [];
      defs[ei].enemy!.maxToughness = 10;
    });
    const st = b.st.units[0].mods[0] as RappaState;
    // The technique resolves inside createBattle: +1 charge (Talent) +1 (A2 elite),
    // 10 (technique) + 10 (A2) energy, and the enemy is broken by the 30 Toughness Reduction.
    expect(st.charges).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(b.st.units[e].broken).toBe(true);
    // A6: the broken enemy takes +2% Break DMG (Rappa's ATK is below 2400).
    expect(b.ctx.status(e, 'rappa:a6')?.stats?.BREAK_VULN).toBeCloseTo(0.02, 6);
  });

  it('E4: all allies gain +12% SPD during 結印, and Rappa being defeated ends the buff with it', () => {
    const b = make([{ characterId: '1317', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 140;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(1, 'rappa:e4')?.stats?.SPD_P).toBeCloseTo(0.12, 6);
    expect(b.ctx.status(0, 'rappa:e4')).toBeDefined();
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    expect(b.st.units[0].alive).toBe(false);
    expect(b.ctx.status(1, 'rappa:e4')).toBeUndefined();
    expect(b.ctx.status(0, 'rappa:seal')).toBeUndefined();
  });

  it('E6 starts the battle with 5 charges and the charge gain respects the raised cap of 15', () => {
    const { b, e } = makeWithDefs([{ characterId: '1317', technique: false, eidolon: 6 }], (defs, ei) => {
      defs[ei].enemy!.rank = 'normal';
      defs[ei].enemy!.weaknesses = ['Imaginary'];
      defs[ei].enemy!.maxToughness = 10;
    });
    const st = b.st.units[0].mods[0] as RappaState;
    expect(st.charges).toBe(5); // E6 battle start
    st.charges = 14; // one below the E6 cap of 15
    for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === 0 ? 0 : 10000;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    // The Skill (toughness 10) breaks the Imaginary-weak enemy; +1 charge stops at the cap.
    expect(st.charges).toBe(15);
    expect(b.st.units[e].broken).toBe(true);
  });
});
