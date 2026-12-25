import { beforeAll, describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { tribbieKit } from './tribbie.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies: SimConfig['enemies'] = [enemy()]) =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

type Sim = ReturnType<typeof make>;
interface HitData {
  name?: string;
  kind?: string;
  element?: string;
  base?: number;
  damage?: number;
  dmgBoost?: number;
  toughness?: number;
  vuln?: number;
  crit?: boolean;
}
interface TribbieState {
  oracleTurns: number;
  zoneTurns: number;
  a4Flat: number;
  triggered: Record<string, boolean>;
  attackDmg: Record<string, number>;
}
const state = (b: Sim): TribbieState => b.st.units[0].mods[0] as TribbieState;
const hits = (b: Sim, name?: string, from = 0) =>
  b.st.log.slice(from).filter((l) => l.kind === 'hit' && (name === undefined || (l.data as HitData | undefined)?.name === name));
const dataOf = (l: { data?: unknown }): HitData => l.data as HitData;

/** Park every unit except `actor` far in the future so `actor` takes the next turn. */
const focus = (b: Sim, actor: number): void => {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === actor ? 0 : 1e9;
};

/** Use an ultimate in the ultimate window (before any turn begins). */
const castUlt = (b: Sim, unit: number, targets: number[] = []): void => {
  b.st.units[unit].energy = b.defs[unit].maxEnergy;
  advance(b, {
    ults: () => [{ unit, ability: 'ult', targets }],
    action: () => {
      throw new Error('the ultimate should have resolved in the window');
    },
  });
};

describe('Tribbie (1403)', () => {
  beforeAll(() => {
    KIT_BUILDERS['1403'] = tribbieKit;
  });

  it('Skill / Technique 神啟: all allies gain 24% RES PEN for 3 Tribbie turns; E4 adds 18% DEF ignore', () => {
    const b = make([{ characterId: '1403', technique: false }, { characterId: '1102', technique: false }]);
    const st = state(b);
    const e = 2;
    expect(st.oracleTurns).toBe(0);
    focus(b, 0);
    const spBefore = b.st.sp;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    expect(b.st.sp).toBe(spBefore - 1);
    expect(st.oracleTurns).toBe(3);
    for (const a of [0, 1]) {
      expect(b.ctx.status(a, 'tribbie:oracle')?.stats?.RES_PEN).toBeCloseTo(0.24, 6); // Skill Lv 10
      expect(b.ctx.status(a, 'tribbie:oracle')?.remaining).toBe(3);
      expect(b.ctx.stats(a).RES_PEN ?? 0).toBeCloseTo(0.24, 6);
    }
    // Remaining turns 3 → 2 → 1 → expired at the start of her 3rd turn after the cast.
    for (const left of [2, 1, 0]) {
      focus(b, 0);
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
      expect(st.oracleTurns).toBe(left);
      if (left > 0) {
        for (const a of [0, 1]) expect(b.ctx.status(a, 'tribbie:oracle')?.remaining).toBe(left);
        expect(b.ctx.stats(1).RES_PEN ?? 0).toBeCloseTo(0.24, 6);
      } else {
        expect(b.ctx.status(0, 'tribbie:oracle')).toBeUndefined();
        expect(b.ctx.status(1, 'tribbie:oracle')).toBeUndefined();
        expect(b.ctx.stats(0).RES_PEN ?? 0).toBe(0);
        expect(b.ctx.stats(1).RES_PEN ?? 0).toBe(0);
      }
    }

    // E4 心意相契的安寧: during 【神啟】 all allies ignore 18% DEF.
    const b4 = make([{ characterId: '1403', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }]);
    focus(b4, 0);
    advance(b4, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    expect(b4.ctx.status(1, 'tribbie:oracle')?.stats?.DEF_PEN).toBeCloseTo(0.18, 6);
    expect(b4.ctx.stats(1).DEF_PEN ?? 0).toBeCloseTo(0.18, 6);

    // Technique 開心你就拍拍手: entering battle grants 【神啟】 for 3 turns (the data entry is the generic placeholder).
    const t = make([{ characterId: '1403', technique: true }, { characterId: '1102', technique: false }]);
    expect((t.st.units[0].mods[0] as TribbieState).oracleTurns).toBe(3);
    expect(t.ctx.status(0, 'tribbie:oracle')?.stats?.RES_PEN).toBeCloseTo(0.24, 6);
    expect(t.ctx.status(1, 'tribbie:oracle')?.stats?.RES_PEN).toBeCloseTo(0.24, 6);
    expect(t.st.units[0].energy).toBeCloseTo(30, 6); // A6 at battle start
  });

  it('Basic (blast, Max HP scaling) and A6 Energy: +30 at battle start, +1.5 per enemy target hit by other allies', () => {
    const b = make([{ characterId: '1403', technique: false }, { characterId: '1103', technique: false }], {}, [enemy(), enemy(), enemy()]);
    const e2 = 2;
    const e3 = 3;
    const e4 = 4;
    expect(b.st.units[0].energy).toBeCloseTo(30, 6); // A6 at battle start
    const hp = b.ctx.stats(0).HP ?? 0;
    expect(hp).toBeGreaterThan(0);

    // Serval's Skill hits 3 enemies (main + adjacent) → +4.5 Energy; her Basic hits 1 target → +1.5.
    focus(b, 1);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e3] }) });
    expect(b.st.units[0].energy).toBeCloseTo(34.5, 6);
    focus(b, 1);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e2] }) });
    expect(b.st.units[0].energy).toBeCloseTo(36, 6);
    expect(b.st.sp).toBe(3); // 3 − 1 (Serval Skill) + 1 (Serval Basic)

    // Tribbie's own Basic: 30% Max HP to the main target and 15% to each adjacent target, toughness 10 / 5.
    focus(b, 0);
    const mark = b.st.log.length;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e3] }) });
    const basicHits = hits(b, '一百層的小火箭', mark);
    expect(basicHits.length).toBe(3);
    const byTarget = new Map(basicHits.map((l) => [l.target, dataOf(l)]));
    expect(byTarget.get(e3)?.base).toBeCloseTo(hp * 0.3, 4); // Basic Lv 6: 30%
    expect(byTarget.get(e2)?.base).toBeCloseTo(hp * 0.15, 4); // 15% adjacent
    expect(byTarget.get(e4)?.base).toBeCloseTo(hp * 0.15, 4);
    expect(byTarget.get(e3)?.toughness).toBe(10);
    expect(byTarget.get(e2)?.toughness).toBe(5);
    expect(byTarget.get(e4)?.toughness).toBe(5);
    for (const h of basicHits) {
      expect(dataOf(h).kind).toBe('basic');
      expect(dataOf(h).element).toBe('Quantum');
    }
    // +20 Energy from her own Basic; A6 does not count Tribbie's own attack.
    expect(b.st.units[0].energy).toBeCloseTo(56, 6);
    expect(b.st.sp).toBe(4);
  });

  it('Ultimate 猜猜這裡住了誰: Zone damage taken +30% and A4 Max HP apply before the hit; own attack triggers 3 Zone hits; 2-turn expiry; E2 at 120% ×2', () => {
    const b = make([{ characterId: '1403', technique: false }, { characterId: '1102', technique: false }], {}, [enemy(), enemy(), enemy()]);
    const e2 = 2;
    const e3 = 3;
    const e4 = 4;
    const baseHp = b.ctx.stats(0).HP ?? 0;
    const seeleHp = b.ctx.stats(1).HP ?? 0;
    const a4 = 0.09 * (baseHp + seeleHp);
    // Give e3 a clear current-HP lead so every Zone instance focuses it.
    b.st.units[e2].hp = 90_000_000;
    b.st.units[e3].hp = 100_000_000;
    b.st.units[e4].hp = 80_000_000;
    const mark = b.st.log.length;
    castUlt(b, 0);
    expect(state(b).zoneTurns).toBe(2);
    expect(b.ctx.status(0, 'tribbie:zone')?.remaining).toBe(2);
    for (const e of [e2, e3, e4]) {
      expect(b.ctx.status(e, 'tribbie:vuln')?.stats?.VULN).toBeCloseTo(0.3, 6); // Ult Lv 10: params[1] = 30%
      expect(b.ctx.status(e, 'tribbie:vuln')?.remaining).toBe(2);
      expect(b.ctx.stats(e).VULN ?? 0).toBeCloseTo(0.3, 6);
    }
    // A4 長翅膀的玻璃球！: Max HP +9% of the sum of all allies' Max HP.
    expect(state(b).a4Flat).toBeCloseTo(a4, 4);
    expect(b.ctx.stats(0).HP).toBeCloseTo(baseHp + a4, 4);
    const zoneHp = b.ctx.stats(0).HP ?? 0;
    // Ultimate: 30% Max HP Quantum to all enemies (toughness 20), already benefiting from the Zone's VULN.
    const ultHits = hits(b, '猜猜這裡住了誰', mark);
    expect(ultHits.length).toBe(3);
    for (const h of ultHits) {
      expect(dataOf(h).base).toBeCloseTo(zoneHp * 0.3, 4);
      expect(dataOf(h).vuln).toBeCloseTo(0.3, 6);
      expect(dataOf(h).toughness).toBe(20);
      expect(dataOf(h).kind).toBe('ult');
    }
    // The Ultimate's own attack (3 targets hit) triggers 3 instances of 12% Max HP Additional DMG,
    // all aimed at e3 (highest current HP among the hit targets).
    const extra = hits(b, '結界·附加傷害', mark);
    expect(extra.length).toBe(3);
    for (const h of extra) {
      expect(h.target).toBe(e3);
      expect(dataOf(h).base).toBeCloseTo(zoneHp * 0.12, 4); // Ult Lv 10: params[2] = 12%
      expect(dataOf(h).kind).toBe('additional');
      expect(dataOf(h).element).toBe('Quantum');
      expect(dataOf(h).crit).toBe(false); // engine convention for Additional DMG
    }

    // The Zone lasts 2 Tribbie turns: 2 → 1 on her next turn start, then closes (and A4 ends).
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e3] }) });
    expect(state(b).zoneTurns).toBe(1);
    expect(b.ctx.status(0, 'tribbie:zone')?.remaining).toBe(1);
    expect(b.ctx.status(e2, 'tribbie:vuln')?.remaining).toBe(1);
    expect(b.ctx.stats(0).HP).toBeCloseTo(zoneHp, 4);
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e3] }) });
    expect(state(b).zoneTurns).toBe(0);
    expect(b.ctx.status(0, 'tribbie:zone')).toBeUndefined();
    expect(b.ctx.status(e2, 'tribbie:vuln')).toBeUndefined();
    expect(b.ctx.stats(e2).VULN ?? 0).toBe(0);
    expect(state(b).a4Flat).toBe(0);
    expect(b.ctx.stats(0).HP).toBeCloseTo(baseHp, 4);
    // A4's flat HP is read through the stats hook: HP_F.
    expect(b.ctx.stats(0).HP_F ?? 0).toBe(0);

    // E2 探訪佳夢的嚮導: Additional DMG becomes 120% of the original and triggers one extra time
    // (3 targets hit × 2 = 6 instances).
    const b2 = make([{ characterId: '1403', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], {}, [enemy(), enemy(), enemy()]);
    b2.st.units[e2].hp = 90_000_000;
    b2.st.units[e3].hp = 100_000_000;
    b2.st.units[e4].hp = 80_000_000;
    const mark2 = b2.st.log.length;
    castUlt(b2, 0);
    const hp2 = b2.ctx.stats(0).HP ?? 0;
    const extra2 = hits(b2, '結界·附加傷害', mark2);
    expect(extra2.length).toBe(6);
    for (const h of extra2) {
      expect(h.target).toBe(e3);
      expect(dataOf(h).base).toBeCloseTo(hp2 * 0.12 * 1.2, 4);
    }
  });

  it('Zone additional on ally attacks targets the highest-HP attacked enemy; E1 adds True DMG equal to 24% of the attack total', () => {
    const b = make([{ characterId: '1403', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], {}, [enemy(), enemy(), enemy()]);
    const e2 = 2;
    const e3 = 3;
    const e4 = 4;
    b.st.units[e2].hp = 90_000_000;
    b.st.units[e3].hp = 100_000_000;
    b.st.units[e4].hp = 80_000_000;
    const mark = b.st.log.length;
    castUlt(b, 0);
    // Tribbie's own Ultimate attack (E1): 3 hit targets → 3 Zone hits on e3 + one True DMG hit
    // equal to 24% of the Ultimate's total damage (the Damage of all three enemies).
    const ultTotal = hits(b, '猜猜這裡住了誰', mark).reduce((sum, l) => sum + (dataOf(l).damage ?? 0), 0);
    expect(ultTotal).toBeGreaterThan(0);
    const ultExtra = hits(b, '結界·附加傷害', mark);
    expect(ultExtra.length).toBe(3);
    for (const h of ultExtra) expect(h.target).toBe(e3);
    const ultTrue = hits(b, '結界·真實傷害', mark);
    expect(ultTrue.length).toBe(1);
    expect(ultTrue[0].target).toBe(e3);
    expect(dataOf(ultTrue[0]).kind).toBe('additional');
    expect(dataOf(ultTrue[0]).damage).toBeCloseTo(ultTotal * 0.24, 3);

    // Seele attacks e2 only. e3 still has more HP on the field, but the Zone chooses among the
    // attacked targets → e2 receives the hit, and E1 turns 24% of Seele's attack into True DMG on e2.
    focus(b, 1);
    const mark2 = b.st.log.length;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e2] }) });
    const seeleHits = hits(b, '強襲', mark2);
    expect(seeleHits.length).toBe(1);
    expect(seeleHits[0].target).toBe(e2);
    const seeleTotal = dataOf(seeleHits[0]).damage ?? 0;
    expect(seeleTotal).toBeGreaterThan(0);
    const extra = hits(b, '結界·附加傷害', mark2);
    expect(extra.length).toBe(1);
    expect(extra[0].target).toBe(e2);
    const hp = b.ctx.stats(0).HP ?? 0;
    expect(dataOf(extra[0]).base).toBeCloseTo(hp * 0.12, 4);
    const trueHits = hits(b, '結界·真實傷害', mark2);
    expect(trueHits.length).toBe(1);
    expect(trueHits[0].target).toBe(e2);
    expect(dataOf(trueHits[0]).damage).toBeCloseTo(seeleTotal * 0.24, 3);
    // The Additional / True DMG instances are not counted in the attack total for later hits.
    expect(state(b).attackDmg).toEqual({});
  });

  it('Talent: other allies\' Ultimates launch one follow-up per ally (reset by Tribbie\'s Ult); A2 stacks +72% DMG ×3 for 3 turns', () => {
    const b = make([{ characterId: '1403', technique: false }, { characterId: '1102', technique: false }, { characterId: '1103', technique: false }]);
    const e = 3;
    const hp = b.ctx.stats(0).HP ?? 0;
    const st = state(b);
    expect(st.triggered).toEqual({});

    // Seele's Ultimate → Talent follow-up on all enemies, then A2 stack 1.
    castUlt(b, 1, [e]);
    let fuaHits = hits(b, '好忙好忙的緹寶');
    expect(fuaHits.length).toBe(1);
    expect(dataOf(fuaHits[0]).kind).toBe('fua');
    expect(dataOf(fuaHits[0]).base).toBeCloseTo(hp * 0.18, 4); // Talent Lv 10: 18%
    expect(dataOf(fuaHits[0]).toughness).toBe(5);
    expect(dataOf(fuaHits[0]).dmgBoost).toBeCloseTo(0, 6); // A2 is applied after the hit
    expect(b.ctx.status(0, 'tribbie:a2')?.stacks).toBe(1);
    expect(b.ctx.stats(0).DMG_P ?? 0).toBeCloseTo(0.72, 6);
    expect(st.triggered['1']).toBe(true);
    expect(b.st.units[0].energy).toBeCloseTo(36.5, 6); // 30 + 1.5 (Seele's hit) + 5 (Talent energy)

    // Same ally again: no follow-up (once per ally until Tribbie's Ultimate).
    castUlt(b, 1, [e]);
    expect(hits(b, '好忙好忙的緹寶').length).toBe(1);
    expect(b.ctx.status(0, 'tribbie:a2')?.stacks).toBe(1);

    // A second ally has their own trigger; its follow-up benefits from the first A2 stack.
    castUlt(b, 2);
    fuaHits = hits(b, '好忙好忙的緹寶');
    expect(fuaHits.length).toBe(2);
    expect(dataOf(fuaHits[1]).dmgBoost).toBeCloseTo(0.72, 6);
    expect(b.ctx.status(0, 'tribbie:a2')?.stacks).toBe(2);
    expect(b.ctx.stats(0).DMG_P ?? 0).toBeCloseTo(1.44, 6);
    castUlt(b, 2);
    expect(hits(b, '好忙好忙的緹寶').length).toBe(2);

    // Tribbie's own Ultimate resets the ally trigger counts and opens the Zone; at E0 it does not
    // launch the Talent follow-up, but its attack does trigger the Zone's Additional DMG.
    const mark = b.st.log.length;
    castUlt(b, 0);
    expect(st.triggered).toEqual({});
    expect(hits(b, '好忙好忙的緹寶', mark).length).toBe(0);
    expect(hits(b, '結界·附加傷害', mark).length).toBe(1);

    // Seele can trigger again → A2 stack 3; a 4th follow-up stays at the 3-stack cap.
    castUlt(b, 1, [e]);
    expect(hits(b, '好忙好忙的緹寶', mark).length).toBe(1);
    expect(b.ctx.status(0, 'tribbie:a2')?.stacks).toBe(3);
    expect(b.ctx.stats(0).DMG_P ?? 0).toBeCloseTo(2.16, 6);
    castUlt(b, 2);
    expect(hits(b, '好忙好忙的緹寶', mark).length).toBe(2);
    expect(b.ctx.status(0, 'tribbie:a2')?.stacks).toBe(3);

    // A2 lasts 3 of Tribbie's turns.
    for (let n = 0; n < 3; n++) {
      focus(b, 0);
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    }
    expect(b.ctx.status(0, 'tribbie:a2')).toBeUndefined();
    expect(b.ctx.stats(0).DMG_P ?? 0).toBe(0);
  });

  it('E6: her Ultimate also launches the Talent follow-up with +729% DMG; E3/E5 raise Ult/Talent to Lv 12', () => {
    const b6 = make([{ characterId: '1403', technique: false, eidolon: 6 }]);
    const e = 1; // single ally → enemy index 1
    const mark = b6.st.log.length;
    castUlt(b6, 0);
    const hp = b6.ctx.stats(0).HP ?? 0;
    // E3: Ultimate Lv 12 → 33% Max HP, VULN 33%, Zone Additional DMG 13.2% (E2: ×1.2, two instances).
    expect(b6.ctx.status(e, 'tribbie:vuln')?.stats?.VULN).toBeCloseTo(0.33, 6);
    const ult = hits(b6, '猜猜這裡住了誰', mark);
    expect(ult.length).toBe(1);
    expect(dataOf(ult[0]).base).toBeCloseTo(hp * 0.33, 4);
    // E5: Talent Lv 12 → 19.8% Max HP; E6: dmgBoost +729%.
    const fua = hits(b6, '好忙好忙的緹寶', mark);
    expect(fua.length).toBe(1);
    expect(dataOf(fua[0]).base).toBeCloseTo(hp * 0.198, 4);
    expect(dataOf(fua[0]).dmgBoost).toBeCloseTo(7.29, 6);
    expect(dataOf(fua[0]).toughness).toBe(5);
    expect(b6.ctx.status(0, 'tribbie:a2')?.stacks).toBe(1); // the E6 follow-up also triggers A2
    // Zone Additional DMG: the Ultimate's attack and the follow-up each hit the single enemy
    // (E1 gives it +24% True DMG too; E2 doubles the instances and uses 120%).
    const extra = hits(b6, '結界·附加傷害', mark);
    expect(extra.length).toBe(4); // 2 attacks × 2 (E2)
    for (const h of extra) expect(dataOf(h).base).toBeCloseTo(hp * 0.132 * 1.2, 4);
    const trueHits = hits(b6, '結界·真實傷害', mark);
    expect(trueHits.length).toBe(2);
    expect(dataOf(trueHits[0]).damage).toBeCloseTo((dataOf(ult[0]).damage ?? 0) * 0.24, 3);
    expect(dataOf(trueHits[1]).damage).toBeCloseTo((dataOf(fua[0]).damage ?? 0) * 0.24, 3);
  });
});
