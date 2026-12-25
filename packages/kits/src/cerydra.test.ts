import { beforeAll, describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { cerydraKit } from './cerydra.ts';

beforeAll(() => {
  // Register the new kit at runtime so no shared registry file has to be modified yet.
  KIT_BUILDERS['1412'] = cerydraKit;
});

interface CerydraState {
  charge: number;
  holder: number;
  isDuke: boolean;
  talentCount: number;
  a4Used: boolean;
  tech: boolean;
  surprise: 0 | 1 | 2;
  suppressTurn: number;
  buffedAtk: number;
}

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002',
  level: 85,
  growth: 1,
  hpMult: 1000,
  atkMult: 0.02,
  ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const cerydra = (over: Record<string, unknown> = {}) => ({ characterId: '1412', technique: false, ...over });
const stOf = (b: Battle, i = 0) => b.st.units[i].mods[0] as unknown as CerydraState;
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
const hitLines = (b: Battle, name: string) =>
  b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);
/** Base stats of Cerydra at Lv.80 with her ATK_P trace: 620.928 × (1 + 0.18). */
const CERYDRA_ATK = 620.928 * 1.18;

describe('Cerydra (1412)', () => {
  it('Skill grants 軍功 + 1 Charge and the talent ATK buff; A4 gives +100% CRIT Rate and A6 +20 flat SPD', () => {
    const b = make([cerydra(), { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = stOf(b);
    const holderAtkBefore = b.ctx.stats(1).ATK!;
    // A4 見者: base 5% CRIT Rate + 100%.
    expect(b.ctx.stats(0).CR).toBeCloseTo(1.05, 6);
    focus(b, 0);
    act(b, 'skill', [1]);
    expect(st.charge).toBe(1);
    expect(st.holder).toBe(1);
    expect(st.isDuke).toBe(false);
    const merit = b.ctx.status(1, 'cerydra:merit');
    expect(merit).toBeTruthy();
    const cerydraAtk = b.ctx.stats(0).ATK!;
    expect(cerydraAtk).toBeCloseTo(CERYDRA_ATK, 4);
    // Talent Lv10: ATK +24% of Cerydra's ATK, applied as a flat ATK_C buff on the holder.
    expect(merit!.stats!.ATK_C).toBeCloseTo(cerydraAtk * 0.24, 6);
    expect(b.ctx.stats(1).ATK).toBeCloseTo(holderAtkBefore + cerydraAtk * 0.24, 5);
    // A6 征服者: Skill gives Cerydra and the holder +20 flat SPD for 3 turns.
    expect(b.ctx.status(0, 'cerydra:a6')?.stats?.SPD_C).toBe(20);
    expect(b.ctx.status(1, 'cerydra:a6')?.stats?.SPD_C).toBe(20);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(99 + 20, 6);
    // Skill energy 30, SP −1.
    expect(b.st.units[0].energy).toBeCloseTo(30, 6);
    expect(b.st.sp).toBe(2);
    expect(e).toBeGreaterThan(1);
    // A4 見者 (second clause): once per battle, the 軍功 holder's Ultimate grants 1 Charge below the cap.
    b.st.units[1].energy = 130;
    advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(st.charge).toBe(2);
    b.st.units[1].energy = 130;
    advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(st.charge).toBe(2); // once per battle only
  });

  it('6 Charge upgrades 軍功 to 爵位 (cleanse + RES PEN) and changing target resets Charge and strips old buffs', () => {
    const b = make([cerydra(), { characterId: '1102', technique: false }, { characterId: '1202', technique: false }], { startSp: 5 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = stOf(b);
    // Stun the first ally (a control debuff that 爵位 must cleanse).
    b.ctx.apply(1, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 2 }, e);
    focus(b, 0);
    st.charge = 5;
    act(b, 'skill', [1]);
    expect(st.charge).toBe(6);
    expect(st.holder).toBe(1);
    expect(st.isDuke).toBe(true);
    expect(b.ctx.status(1, 'cerydra:merit')).toBeUndefined();
    const noble = b.ctx.status(1, 'cerydra:noble');
    expect(noble).toBeTruthy();
    // Skill Lv10: All-Type RES PEN +10% while in 爵位. (Skill-DMG CRIT DMG is covered in the 奇襲 test.)
    expect(noble!.stats!.RES_PEN).toBeCloseTo(0.1, 6);
    expect(b.ctx.status(1, 'test:stun')).toBeUndefined();

    // Casting the Skill on a different ally resets Charge to 0 (then +1 from this Skill) and removes old buffs.
    focus(b, 0);
    act(b, 'skill', [2]);
    expect(st.charge).toBe(1);
    expect(st.holder).toBe(2);
    expect(st.isDuke).toBe(false);
    expect(b.ctx.status(1, 'cerydra:merit')).toBeUndefined();
    expect(b.ctx.status(1, 'cerydra:noble')).toBeUndefined();
    expect(b.ctx.status(2, 'cerydra:merit')).toBeTruthy();
  });

  it('Ultimate grants 2 Charge, resets the talent trigger count, and auto-designates the first ally when nobody holds 軍功', () => {
    const b = make([{ characterId: '1102', technique: false }, cerydra()]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = stOf(b, 1);
    st.talentCount = 9;
    b.st.units[1].energy = 130;
    advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(st.charge).toBe(2);
    expect(st.holder).toBe(0); // first character in the current team order
    expect(st.isDuke).toBe(false);
    expect(st.talentCount).toBe(0); // reset on Ultimate cast
    expect(b.ctx.status(0, 'cerydra:merit')).toBeTruthy();
    // Ultimate: 240% ATK Wind AoE (Lv10) and 5 Energy regenerated after paying the 130 cost.
    const ultHits = hitLines(b, b.defs[1].kit.abilities.ult!.name!);
    expect(ultHits).toHaveLength(1);
    expect((ultHits[0].data as { base: number }).base).toBeCloseTo(CERYDRA_ATK * 2.4, 4);
    expect(b.st.units[1].energy).toBeCloseTo(5, 6);
    // With an existing holder the Ultimate must not move 軍功.
    const b2 = make([cerydra(), { characterId: '1102', technique: false }]);
    const st2 = stOf(b2);
    focus(b2, 0);
    act(b2, 'skill', [1]);
    b2.st.units[0].energy = 130;
    advance(b2, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(st2.charge).toBe(3); // 1 from Skill + 2 from Ultimate
    expect(st2.holder).toBe(1);
    expect(e).toBeGreaterThan(1);
  });

  it('爵位 holder Skill triggers 奇襲: Skill is copied first (free, no SP/energy), Skill CRIT DMG +72%, then 6 Charge is spent and 爵位 reverts', () => {
    const b = make([cerydra(), { characterId: '1102', technique: false }], { startSp: 5 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = stOf(b);
    focus(b, 0);
    st.charge = 5;
    act(b, 'skill', [1]); // reaches 6 → 爵位, Skill Lv10 CD +72%, RES PEN +10%
    expect(st.isDuke).toBe(true);
    const skillName = b.defs[1].kit.abilities.skill!.name!;
    const holderBaseCD = b.ctx.stats(1).CD!; // Seele's 50% base + 24% trace
    focus(b, 1);
    act(b, 'skill', [e]); // triggers 奇襲: copied Skill + original Skill
    const skillHits = hitLines(b, skillName);
    expect(skillHits).toHaveLength(2);
    // 爵位's +72% CRIT DMG applies to Skill DMG while the holder is in 爵位.
    for (const line of skillHits) expect((line.data as { critDmg: number }).critDmg).toBeCloseTo(holderBaseCD + 0.72, 6);
    // The copy cost no SP and no energy: only the original Skill spent 1 SP.
    expect(b.st.sp).toBe(5 - 1 - 1);
    // 奇襲 ends: 6 Charge spent, 爵位 reverts to 軍功, and that Skill grants no Charge.
    expect(st.charge).toBe(0);
    expect(st.isDuke).toBe(false);
    expect(st.surprise).toBe(0);
    expect(st.suppressTurn).toBe(-1);
    expect(b.ctx.status(1, 'cerydra:noble')).toBeUndefined();
    expect(b.ctx.status(1, 'cerydra:merit')).toBeTruthy();
    // Talent additional damage procs once per attack (copy + original).
    expect(hitLines(b, '榮光屬於凱撒·附加傷害')).toHaveLength(2);
    // A6 still restores 5 Energy to Cerydra for the holder's Skill cast.
    expect(b.st.units[0].energy).toBeCloseTo(30 + 5, 6);
  });

  it('Talent additional damage: 60% ATK Wind, capped at 20 triggers, reset by Ultimate; holder Basic gives Charge and A6 restores 5 Energy', () => {
    const b = make([cerydra(), { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = stOf(b);
    focus(b, 0);
    act(b, 'skill', [1]); // charge 1, 軍功 on 1
    expect(b.st.units[0].energy).toBeCloseTo(30, 6);
    focus(b, 1);
    act(b, 'basic', [e]);
    const extra = hitLines(b, '榮光屬於凱撒·附加傷害');
    expect(extra).toHaveLength(1);
    // Talent Lv10: 60% of Cerydra's ATK as Wind additional damage.
    expect((extra[0].data as { base: number }).base).toBeCloseTo(CERYDRA_ATK * 0.6, 4);
    expect((extra[0].data as { element: string }).element).toBe('Wind');
    expect(st.talentCount).toBe(1);
    expect(st.charge).toBe(2); // 1 from Skill + 1 from holder's Basic
    expect(b.st.units[0].energy).toBeCloseTo(30 + 5, 6); // A6 征服者

    // At the 20-trigger cap no further additional damage fires, but Charge / Energy still do.
    st.talentCount = 20;
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(hitLines(b, '榮光屬於凱撒·附加傷害')).toHaveLength(1);
    expect(st.charge).toBe(3);
    expect(b.st.units[0].energy).toBeCloseTo(35 + 5, 6);

    // Ultimate resets the counter; the next holder attack triggers additional damage again.
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(st.talentCount).toBe(0);
    expect(st.charge).toBe(5); // 3 + 2 from Ultimate
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(hitLines(b, '榮光屬於凱撒·附加傷害')).toHaveLength(2);
    expect(st.talentCount).toBe(1);
    expect(st.charge).toBe(6); // reaches 6 → upgrades to 爵位
    expect(st.isDuke).toBe(true);
  });

  it('A2 CRIT DMG from ATK and E1/E2/E4/E6 effects', () => {
    // --- A2 來者: +18% CRIT DMG per 100 ATK above 2000, max +360% ---
    const a2 = make([cerydra()]);
    expect(a2.ctx.stats(0).ATK).toBeCloseTo(CERYDRA_ATK, 4);
    expect(a2.ctx.stats(0).CD).toBeCloseTo(0.5, 9); // base 50%, no A2 bonus below 2000
    a2.ctx.apply(0, { id: 'test:atk1', name: '測試攻擊', kind: 'buff', stats: { ATK_P: 2.5 } }, 0);
    expect(a2.ctx.stats(0).ATK).toBeCloseTo(620.928 * 3.68, 4); // 2285.0 → 2 complete hundreds
    expect(a2.ctx.stats(0).CD).toBeCloseTo(0.5 + 2 * 0.18, 6);
    a2.ctx.apply(0, { id: 'test:atk2', name: '測試攻擊2', kind: 'buff', stats: { ATK_P: 5 } }, 0);
    expect(a2.ctx.stats(0).ATK!).toBeGreaterThan(4000);
    expect(a2.ctx.stats(0).CD).toBeCloseTo(0.5 + 20 * 0.18, 6); // cap +360%

    // --- E1: holder ignores 16% DEF (and an extra 20% on Skill DMG in 爵位); Skill restores 2 Energy to target ---
    const e1 = make([cerydra({ eidolon: 1 }), { characterId: '1102', technique: false }], { startSp: 5 });
    const ee1 = e1.defs.findIndex((d) => d.side === 'enemy');
    focus(e1, 0);
    act(e1, 'skill', [1]);
    expect(e1.st.units[1].energy).toBeCloseTo(2, 6);
    expect(e1.ctx.status(1, 'cerydra:merit')?.stats?.DEF_PEN).toBeCloseTo(0.16, 6);
    stOf(e1).charge = 5;
    focus(e1, 0);
    act(e1, 'skill', [1]);
    expect(stOf(e1).isDuke).toBe(true);
    expect(e1.st.units[1].energy).toBeCloseTo(4, 6); // another 2 Energy from E1
    expect(e1.ctx.status(1, 'cerydra:noble')?.stats?.DEF_PEN).toBeCloseTo(0.16, 6);
    // Holder's Skill hit in 爵位 has DEF ignore 16% + 20% = 36%: defMulti = scale / (DEF × 0.64 + scale).
    focus(e1, 1);
    act(e1, 'skill', [ee1]);
    const holderSkillName = e1.defs[1].kit.abilities.skill!.name!;
    const defenderDef = e1.ctx.stats(ee1).DEF!;
    const scale = 200 + 10 * 80;
    const expectedDefMulti = scale / (defenderDef * (1 - 0.36) + scale);
    const e1Hits = hitLines(e1, holderSkillName);
    expect(e1Hits.length).toBeGreaterThanOrEqual(2);
    for (const line of e1Hits) expect((line.data as { defMulti: number }).defMulti).toBeCloseTo(expectedDefMulti, 6);

    // --- E2: holder +40% DMG, Cerydra +160% DMG while an ally holds 軍功 ---
    const e2 = make([cerydra({ eidolon: 2 }), { characterId: '1102', technique: false }]);
    expect(e2.ctx.stats(0).DMG_P ?? 0).toBe(0);
    focus(e2, 0);
    act(e2, 'skill', [1]);
    expect(e2.ctx.status(1, 'cerydra:merit')?.stats?.DMG_P).toBeCloseTo(0.4, 6);
    expect(e2.ctx.stats(0).DMG_P).toBeCloseTo(1.6, 6);

    // --- E4: Ultimate DMG multiplier +240% (240% + 240% = 480% at Ultimate Lv10) ---
    const e4 = make([cerydra({ eidolon: 4 }), { characterId: '1102', technique: false }]);
    e4.st.units[0].energy = 130;
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    const e4Ult = hitLines(e4, e4.defs[0].kit.abilities.ult!.name!);
    expect(e4Ult).toHaveLength(1);
    expect((e4Ult[0].data as { base: number }).base).toBeCloseTo(CERYDRA_ATK * (2.4 + 2.4), 4);

    // --- E6: holder +20% RES PEN, Cerydra +20% RES PEN, additional DMG multiplier +300% ---
    const e6 = make([cerydra({ eidolon: 6 }), { characterId: '1102', technique: false }]);
    focus(e6, 0);
    act(e6, 'skill', [1]);
    // E6 includes E5: Talent Lv12 → ATK buff 25.2%.
    expect(e6.ctx.status(1, 'cerydra:merit')?.stats?.ATK_C).toBeCloseTo(CERYDRA_ATK * 0.252, 5);
    expect(e6.ctx.status(1, 'cerydra:merit')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    expect(e6.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 6);
    // E6 includes E3: Skill Lv12 → 爵位 RES PEN 10.4%, and 爵位 keeps E6's +20% → 30.4%.
    stOf(e6).charge = 5;
    focus(e6, 0);
    act(e6, 'skill', [1]);
    expect(stOf(e6).isDuke).toBe(true);
    expect(e6.ctx.status(1, 'cerydra:noble')?.stats?.RES_PEN).toBeCloseTo(0.304, 6);
    // Additional DMG: Talent Lv12 66% + E6 300% = 366% of Cerydra's ATK.
    focus(e6, 1);
    act(e6, 'basic', [e6.defs.findIndex((d) => d.side === 'enemy')]);
    const e6Extra = hitLines(e6, '榮光屬於凱撒·附加傷害');
    expect(e6Extra).toHaveLength(1);
    expect((e6Extra[0].data as { base: number }).base).toBeCloseTo(CERYDRA_ATK * 3.66, 4);
  });
});
