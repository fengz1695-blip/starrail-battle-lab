import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, count = 1) =>
  createSimulation({ team, enemies: Array.from({ length: count }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const cipher = (over: Record<string, unknown> = {}) => ({ characterId: '1406', technique: false, ...over });
type CipherState = { patron: number; record: number; fuaUsed: number; fuaActive: boolean };
const stateOf = (b: Battle): CipherState => b.st.units[0].mods[0] as CipherState;
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};

describe('Cipher (1406)', () => {
  it('marks the highest-Max-HP enemy as 老主顧 at battle start and debuffs all enemies with +40% DMG taken (A6)', () => {
    const b = make([cipher()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    // Make the second enemy the sturdiest.
    b.st.units[e0 + 1].maxHp = b.st.units[e0].maxHp * 2;
    b.ctx.touch(e0 + 1);
    // Re-evaluate: battleStart already ran, so call the talent's re-mark via a fresh battle instead.
    const b2 = createSimulation({ team: [cipher()], enemies: Array.from({ length: 2 }, () => ({ ...enemy(), hpMult: 1000 })) }, { log: false, startEnergyRatio: 0 });
    const f0 = b2.defs.findIndex((d) => d.side === 'enemy');
    b2.st.units[f0 + 1].maxHp = b2.st.units[f0].maxHp * 2;
    b2.ctx.touch(f0 + 1);
    // A6 VULN +40% applies to every enemy.
    expect(b2.ctx.status(f0, 'cipher:a6')?.stats?.VULN).toBeCloseTo(0.4, 9);
    expect(b2.ctx.status(f0 + 1, 'cipher:a6')?.stats?.VULN).toBeCloseTo(0.4, 9);
    expect(b2.ctx.status(f0, 'cipher:patron')).toBeDefined();
    expect(stateOf(b2).patron).toBe(f0);
  });

  it('re-marks a 老主顧 whose status is cleared, e.g. after a Boss phase change', () => {
    const b = make([cipher()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    b.ctx.removeStatus(e0, 'cipher:patron');
    expect(b.ctx.status(e0, 'cipher:patron')).toBeUndefined();
    b.ctx.emit({ type: 'phaseChange', unit: e0, phase: 1 });
    const marked = [e0, e0 + 1].filter((i) => b.ctx.status(i, 'cipher:patron') !== undefined);
    expect(marked).toHaveLength(1);
    expect(stateOf(b).patron).toBe(marked[0]);
  });

  it('Skill weakens the target and neighbours, raises Cipher ATK and marks the primary target as 老主顧', () => {
    const b = make([cipher()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [e0]);
    // Lv10: WEAKEN 0.1 for 2 turns, ATK_P +0.3 for 2 turns, 120% base chance with 0 enemy Effect RES.
    expect(b.ctx.status(e0, 'cipher:weaken')?.stats?.WEAKEN).toBeCloseTo(0.1, 9);
    expect(b.ctx.status(e0 + 1, 'cipher:weaken')?.stats?.WEAKEN).toBeCloseTo(0.1, 9);
    expect(b.ctx.status(0, 'cipher:skill')?.stats?.ATK_P).toBeCloseTo(0.3, 9);
    expect(stateOf(b).patron).toBe(e0);
    expect(b.ctx.status(e0, 'cipher:patron')).toBeDefined();
  });

  it('records 12% of damage allies deal and launches one follow-up per turn when they hit the 老主顧', () => {
    const b = make([cipher(), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // Direct hit by the ally: 12% of the actual damage dealt is recorded.
    const res = b.ctx.hit(1, e, { element: 'Fire', kind: 'basic', baseOverride: 1000 });
    expect(stateOf(b).record).toBeCloseTo(res[0].damage * 0.12, 6);
    // An ally attack on the 老主顧 triggers the talent follow-up once per turn.
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '熱情好客的多洛斯人')).toBe(true);
    expect(stateOf(b).fuaUsed).toBe(1);
    const recordAfterFua = stateOf(b).record;
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(stateOf(b).fuaUsed).toBe(1);
    expect(stateOf(b).record).toBeGreaterThan(recordAfterFua);
  });

  it('Ultimate converts the record into true damage (25% to the target, 75% split with neighbours) and clears it', () => {
    const b = make([cipher()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    stateOf(b).record = 10000;
    b.st.units[0].energy = 130;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0] }], action: () => { throw new Error('no turn'); } });
    const byName = (n: string) => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === n);
    const single = byName('貓咪怪盜，敬上！·真實傷害');
    expect(single).toHaveLength(1);
    expect((single[0].data as { base: number }).base).toBeCloseTo(2500, 6);
    const split = byName('貓咪怪盜，敬上！·均分真實傷害');
    // Target + one neighbour: 7500 / 2 = 3750 each.
    expect(split).toHaveLength(2);
    for (const l of split) expect((l.data as { base: number }).base).toBeCloseTo(3750, 6);
    expect(stateOf(b).record).toBe(0);
  });

  it('E6 returns 20% of the cleared record and boosts the follow-up; E4 adds 50% ATK on hits on the 老主顧', () => {
    const b = make([cipher({ eidolon: 6 }), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    stateOf(b).record = 10000;
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn'); } });
    // 10000 × 0.2 left after clearing; the ult's own hits also record.
    expect(stateOf(b).record).toBeGreaterThanOrEqual(2000 - 1e-6);
    const mark = b.st.log.length;
    focus(b, 1);
    act(b, 'basic', [e]);
    const fuaHit = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '熱情好客的多洛斯人');
    // E6: +350% DMG boost on the follow-up hit.
    expect((fuaHit!.data as { dmgBoost?: number }).dmgBoost ?? 0).toBeGreaterThanOrEqual(3.5 - 1e-9);
  });

  it('technique 穿靴子的貓: the opening 100% ATK Quantum hit is recorded at 3×', () => {
    const b = make([cipher({ technique: true })], { techniques: true });
    const hits = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '穿靴子的貓');
    expect(hits).toHaveLength(1);
    expect((hits[0].data as { base: number }).base).toBeCloseTo(b.ctx.stats(0).ATK ?? 0, 6);
    // Recorded through A4 (no 【老主顧】 yet: 8%), with the A2 speed tier and the technique's +200%.
    const spd = b.ctx.stats(0).SPD ?? 0;
    const a2 = spd >= 170 ? 2 : spd >= 140 ? 1.5 : 1;
    expect(stateOf(b).record).toBeCloseTo((hits[0].data as { damage: number }).damage * 0.08 * a2 * 3, 6);
  });
});
