import { beforeAll, describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { busituKit } from './busitu.ts';

beforeAll(() => {
  KIT_BUILDERS['1504'] = busituKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies = [enemy()]) =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

const busitu = (over: Record<string, unknown> = {}) => ({ characterId: '1504', technique: false, ...over });
const seele = () => ({ characterId: '1102', technique: false });

interface BusituState {
  patron: number;
  charge: number;
  gluttony: number;
  gluttonyEver: number;
}
const stateOf = (b: Battle): BusituState => b.st.units[0].mods[0] as BusituState;
const enemyIdx = (b: Battle): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);

/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
const castUlt = (b: Battle, unit: number, targets: number[]): void => {
  advance(b, { ults: () => [{ unit, ability: 'ult', targets }], action: () => { throw new Error('no turn expected'); } });
};
const hitLogs = (b: Battle, name: string) => b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);

describe('不死途 / Ashveil (1504)', () => {
  it('battle start marks the lowest-HP enemy as 飼餌 and shreds all enemies\' DEF (Skill) while it exists; the Skill re-marks, adds the extra hit and refunds 1 SP only on an existing 飼餌', () => {
    const b = make([busitu()], { startSp: 3 }, [enemy({ hpMult: 1, unitHp: 1_000_000 }), enemy({ hpMult: 1, unitHp: 500_000 })]);
    const [e0, e1] = enemyIdx(b);
    // Talent: starts with 2 充能 (params[0]); no 婪酣 yet.
    expect(stateOf(b).charge).toBe(2);
    expect(stateOf(b).gluttony).toBe(0);
    // e1 has the lowest current HP -> it becomes the 飼餌; only the latest target holds the mark.
    expect(stateOf(b).patron).toBe(e1);
    expect(b.ctx.status(e1, 'busitu:bait')).toBeDefined();
    expect(b.ctx.status(e0, 'busitu:bait')).toBeUndefined();
    // 飼餌 exists -> every enemy's DEF −40% at Skill Lv.10 (params[3] = 0.4): 1050 → 630.
    expect(b.ctx.status(e0, 'busitu:defdown')?.stats?.DEF_P).toBeCloseTo(-0.4, 9);
    expect(b.ctx.status(e1, 'busitu:defdown')?.stats?.DEF_P).toBeCloseTo(-0.4, 9);
    expect(b.ctx.stats(e0).DEF).toBeCloseTo(630, 6);

    // Skill on the current 飼餌: 200% base + 100% extra (params[2]) and +1 SP refund → net 0 SP.
    focus(b, 0);
    act(b, 'skill', [e1]);
    expect(b.st.sp).toBe(3);
    expect(hitLogs(b, '鞭哨，逐盡惡獸')).toHaveLength(1);
    expect(hitLogs(b, '鞭哨，逐盡惡獸·額外')).toHaveLength(1);
    expect((hitLogs(b, '鞭哨，逐盡惡獸')[0].data as { toughness: number }).toughness).toBe(20);
    expect((hitLogs(b, '鞭哨，逐盡惡獸·額外')[0].data as { toughness: number }).toughness).toBe(0);
    // A2 罪途: casting the Skill grants 1 stack of 婪酣.
    expect(stateOf(b).gluttony).toBe(1);

    // Skill on the other enemy: it becomes the only 飼餌, with no extra hit and no refund.
    focus(b, 0);
    act(b, 'skill', [e0]);
    expect(b.st.sp).toBe(2);
    expect(stateOf(b).patron).toBe(e0);
    expect(b.ctx.status(e0, 'busitu:bait')).toBeDefined();
    expect(b.ctx.status(e1, 'busitu:bait')).toBeUndefined();
    expect(stateOf(b).gluttony).toBe(2);
    expect(hitLogs(b, '鞭哨，逐盡惡獸')).toHaveLength(2);
    expect(hitLogs(b, '鞭哨，逐盡惡獸·額外')).toHaveLength(1);
    // The DEF shred stays on every enemy while the new 飼餌 exists.
    expect(b.ctx.status(e1, 'busitu:defdown')?.stats?.DEF_P).toBeCloseTo(-0.4, 9);
    expect(b.ctx.status(e0, 'busitu:defdown')?.stats?.DEF_P).toBeCloseTo(-0.4, 9);

    // Technique 吃吧，可憎的手 (wiki): 100% ATK Lightning to all enemies and +1 充能 (2 → 3).
    const t = make([busitu({ technique: true })], { startSp: 3 }, [enemy(), enemy()]);
    expect(stateOf(t).charge).toBe(3);
    const techHits = hitLogs(t, '吃吧，可憎的手');
    expect(techHits).toHaveLength(2);
    expect(techHits.every((l) => (l.data as { kind: string }).kind === 'technique')).toBe(true);
    expect(t.st.units[0].energy).toBe(0); // Technique energy is 0.
    expect(t.ctx.status(enemyIdx(t)[0], 'busitu:bait')).toBeDefined(); // battle-start mark still happens.
  });

  it('another ally attacking the 飼餌 restores 8 fixed Energy, spends 1 充能 for the Talent follow-up and grants 2 婪酣; with 0 充能 only the Energy is restored', () => {
    const b = make([busitu(), seele()], {}, [enemy(), enemy()]);
    const [e0, e1] = enemyIdx(b); // equal HP -> e0 is the initial 飼餌.
    expect(stateOf(b).patron).toBe(e0);

    // Attack on an enemy that is not the 飼餌: nothing triggers.
    focus(b, 1);
    act(b, 'basic', [e1]);
    expect(stateOf(b).charge).toBe(2);
    expect(stateOf(b).gluttony).toBe(0);
    expect(b.st.units[0].energy).toBe(0);
    expect(hitLogs(b, '宿怨，切齒奉還')).toHaveLength(0);

    // 1st attack on the 飼餌: +8 fixed Energy (no ERR), 充能 2 → 1, FUA (+5 Energy), +2 婪酣.
    focus(b, 1);
    act(b, 'basic', [e0]);
    expect(stateOf(b).charge).toBe(1);
    expect(stateOf(b).gluttony).toBe(2);
    expect(b.st.units[0].energy).toBe(13);
    const fuas = hitLogs(b, '宿怨，切齒奉還');
    expect(fuas).toHaveLength(1);
    expect((fuas[0].data as { toughness: number }).toughness).toBe(5);
    expect((fuas[0].data as { base: number }).base).toBeCloseTo(2 * 853.776, 6);

    // 2nd attack: 充能 1 → 0.
    focus(b, 1);
    act(b, 'basic', [e0]);
    expect(stateOf(b).charge).toBe(0);
    expect(stateOf(b).gluttony).toBe(4);
    expect(b.st.units[0].energy).toBe(26);
    expect(hitLogs(b, '宿怨，切齒奉還')).toHaveLength(2);

    // 3rd attack with 0 充能: still +8 Energy, no follow-up, no 婪酣.
    focus(b, 1);
    act(b, 'basic', [e0]);
    expect(stateOf(b).charge).toBe(0);
    expect(stateOf(b).gluttony).toBe(4);
    expect(b.st.units[0].energy).toBe(34);
    expect(hitLogs(b, '宿怨，切齒奉還')).toHaveLength(2);
  });

  it('Ultimate marks the target, grants 3 充能 and 2 婪酣 (A2), and launches the enhanced follow-up: 1 base hit plus one extra hit per 4 婪酣 consumed', () => {
    const b = make([busitu()], {}, [enemy()]);
    const [e] = enemyIdx(b);
    b.st.units[0].energy = 150;
    stateOf(b).gluttony = 8;
    castUlt(b, 0, [e]);

    // 8 + 2 (A2 on Ultimate) = 10 → base hit + 2 extra hits (4 + 4 consumed), 2 left.
    expect(stateOf(b).charge).toBe(3);
    expect(stateOf(b).gluttony).toBe(2);
    expect(b.st.units[0].energy).toBe(10); // Ultimate 5 + enhanced follow-up 5
    const ultHit = hitLogs(b, '饗宴，自始無終');
    expect(ultHit).toHaveLength(1);
    expect((ultHit[0].data as { base: number }).base).toBeCloseTo(4 * 853.776, 6);
    expect((ultHit[0].data as { toughness: number }).toughness).toBe(30);

    const base = hitLogs(b, '宿怨，切齒奉還·強化');
    const extra = hitLogs(b, '宿怨，切齒奉還·強化·額外');
    expect(base).toHaveLength(1);
    expect(extra).toHaveLength(2);
    expect((base[0].data as { base: number }).base).toBeCloseTo(2 * 853.776, 6);
    expect((base[0].data as { toughness: number }).toughness).toBe(5);
    expect((extra[0].data as { toughness: number }).toughness).toBe(0);
    // A4 影肢 reads the current 婪酣 at each hit: 10, 6, 2 stacks → +80% + 10%/stack, plus 14.4% Lightning DMG trace.
    const boosts = [base[0], ...extra].map((l) => (l.data as { dmgBoost: number }).dmgBoost);
    expect(boosts[0]).toBeCloseTo(0.144 + 0.8 + 0.1 * 10, 6);
    expect(boosts[1]).toBeCloseTo(0.144 + 0.8 + 0.1 * 6, 6);
    expect(boosts[2]).toBeCloseTo(0.144 + 0.8 + 0.1 * 2, 6);
  });

  it('the enhanced follow-up chains onto a newly marked 飼餌 after each kill, gains 1 婪酣 per kill (A2), and ends once all enemies are down', () => {
    const b = make([busitu()], {}, [
      enemy({ hpMult: 1, unitHp: 1 }),
      enemy({ hpMult: 1, unitHp: 1 }),
      enemy({ hpMult: 1, unitHp: 1 }),
    ]);
    const [a, c, d] = enemyIdx(b);
    expect(stateOf(b).patron).toBe(a); // HP tie -> lineup order.
    b.st.units[0].energy = 150;
    stateOf(b).gluttony = 6;
    castUlt(b, 0, [a]);
    // Ultimate kills a (no A2 gain: not a follow-up) → c is marked.
    // Enhanced base hit kills c (+1 → 6+2+1 = 9) → d is marked.
    // One extra hit (4 consumed → 5) kills d (+1 → 6); no enemies left, so the follow-up ends with 6.
    expect(stateOf(b).gluttony).toBe(6);
    expect(b.ctx.alive(a) || b.ctx.alive(c) || b.ctx.alive(d)).toBe(false);
    expect(stateOf(b).patron).toBe(-1);
    expect(hitLogs(b, '饗宴，自始無終')).toHaveLength(1);
    expect(hitLogs(b, '宿怨，切齒奉還·強化')).toHaveLength(1);
    expect(hitLogs(b, '宿怨，切齒奉還·強化·額外')).toHaveLength(1);
    expect(b.st.outcome).toBe('win');
  });

  it('A2 skill/ult 婪酣 gain, A4 follow-up DMG (dynamic per 婪酣 stack) and A6 self CRIT DMG +40% / follow-up CRIT DMG +80%', () => {
    const b = make([busitu(), seele()], {}, [enemy()]);
    const [e] = enemyIdx(b);

    // Basic: A6 self CRIT DMG +40% (trace CD 0.373 + base 0.5); no A4.
    focus(b, 0);
    act(b, 'basic', [e]);
    const basic = hitLogs(b, '利爪，授以禮儀')[0].data as { critDmg: number; dmgBoost: number };
    expect(basic.critDmg).toBeCloseTo(0.5 + 0.373 + 0.4, 6);
    expect(basic.dmgBoost).toBeCloseTo(0.144, 6);

    // Skill: A2 +1 婪酣; the target is already the 飼餌, so the Skill is SP-neutral.
    focus(b, 0);
    act(b, 'skill', [e]);
    expect(stateOf(b).gluttony).toBe(1);
    expect(b.st.sp).toBe(4); // 3 + 1 (basic) − 1 (skill) + 1 (refund)

    // Ally attacks the 飼餌: follow-up at 1 婪酣 → A4 +80% + 10%, A6 FUA CRIT DMG +80% more.
    focus(b, 1);
    act(b, 'basic', [e]);
    const f1 = hitLogs(b, '宿怨，切齒奉還')[0].data as { critDmg: number; dmgBoost: number };
    expect(f1.dmgBoost).toBeCloseTo(0.144 + 0.8 + 0.1 * 1, 6);
    expect(f1.critDmg).toBeCloseTo(0.5 + 0.373 + 0.4 + 0.8, 6);
    expect(stateOf(b).gluttony).toBe(3); // +2 from the follow-up.

    // Next follow-up reads the updated 3 stacks.
    focus(b, 1);
    act(b, 'basic', [e]);
    const f2 = hitLogs(b, '宿怨，切齒奉還')[1].data as { dmgBoost: number };
    expect(f2.dmgBoost).toBeCloseTo(0.144 + 0.8 + 0.1 * 3, 6);
    expect(stateOf(b).gluttony).toBe(5);
  });

  it('Eidolons: E1 VULN 24%/36%, E2 婪酣 cap 18 + 35% refund, E3/E5 skill levels, E4 ATK +40% for 3 turns, E6 RES −20% and +4% DMG per ever-gained 婪酣 (max 30)', () => {
    // E1: all enemies take +24% DMG; becomes +36% at ≤50% current HP after an HP change is observed.
    const e1b = make([busitu({ eidolon: 1 })], {}, [enemy(), enemy()]);
    const [x, y] = enemyIdx(e1b);
    expect(e1b.ctx.status(x, 'busitu:e1')?.stats?.VULN).toBeCloseTo(0.24, 9);
    expect(e1b.ctx.status(y, 'busitu:e1')?.stats?.VULN).toBeCloseTo(0.24, 9);
    e1b.st.units[x].hp = 0.4 * e1b.st.units[x].maxHp;
    e1b.ctx.hit(0, x, { element: 'Lightning', kind: 'basic', baseOverride: 1 });
    expect(e1b.ctx.status(x, 'busitu:e1')?.stats?.VULN).toBeCloseTo(0.36, 9);
    expect(e1b.ctx.status(y, 'busitu:e1')?.stats?.VULN).toBeCloseTo(0.24, 9);

    // E2: 婪酣 cap 18; enhanced follow-up refunds floor(35% of removed stacks) = floor(16 × 0.35) = 5.
    const e2b = make([busitu({ eidolon: 2 })], {}, [enemy()]);
    const [e2e] = enemyIdx(e2b);
    e2b.st.units[0].energy = 150;
    stateOf(e2b).gluttony = 17;
    castUlt(e2b, 0, [e2e]);
    // 17 + 2 (A2) = 19, capped at 18 → base hit + 4 extra hits (16 consumed) → 2 + 5 refund = 7.
    expect(stateOf(e2b).gluttony).toBe(7);
    expect(hitLogs(e2b, '宿怨，切齒奉還·強化')).toHaveLength(1);
    expect(hitLogs(e2b, '宿怨，切齒奉還·強化·額外')).toHaveLength(4);

    // E4: Ultimate raises ATK by 40% for 3 turns; E3 raises the Ultimate to Lv.12 (440%).
    const e4b = make([busitu({ eidolon: 4 })], {}, [enemy()]);
    const [e4e] = enemyIdx(e4b);
    e4b.st.units[0].energy = 150;
    castUlt(e4b, 0, [e4e]);
    const e4 = e4b.ctx.status(0, 'busitu:e4');
    expect(e4?.stats?.ATK_P).toBeCloseTo(0.4, 9);
    expect(e4?.remaining).toBe(3);
    // ATK = 776.16 × (1 + 0.1 trace + 0.4 E4) = 1164.24; 440% of that.
    expect((hitLogs(e4b, '饗宴，自始無終')[0].data as { base: number }).base).toBeCloseTo(4.4 * 776.16 * 1.5, 5);

    // E3: Basic Lv.6 + 1 = 7 (110%).
    const e3b = make([busitu({ eidolon: 3 })], {}, [enemy()]);
    const [e3e] = enemyIdx(e3b);
    focus(e3b, 0);
    act(e3b, 'basic', [e3e]);
    expect((hitLogs(e3b, '利爪，授以禮儀')[0].data as { base: number }).base).toBeCloseTo(1.1 * 776.16 * 1.1, 5);

    // E5: Skill Lv.10 + 2 = 12 → DEF shred 44%; Talent Lv.12 → follow-up 220%.
    const e5b = make([busitu({ eidolon: 5 }), seele()], {}, [enemy()]);
    const [e5e] = enemyIdx(e5b);
    expect(e5b.ctx.status(e5e, 'busitu:defdown')?.stats?.DEF_P).toBeCloseTo(-0.44, 9);
    focus(e5b, 1);
    act(e5b, 'basic', [e5e]);
    expect((hitLogs(e5b, '宿怨，切齒奉還')[0].data as { base: number }).base).toBeCloseTo(2.2 * 776.16 * 1.1, 5);

    // E6: all enemies' All-Type RES −20% while a 飼餌 exists; +4% DMG per 婪酣 ever gained, max 30 stacks.
    const e6b = make([busitu({ eidolon: 6 })], {}, [enemy()]);
    const [e6e] = enemyIdx(e6b);
    expect(e6b.ctx.status(e6e, 'busitu:e6')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
    stateOf(e6b).gluttonyEver = 10;
    focus(e6b, 0);
    act(e6b, 'basic', [e6e]);
    const h1 = hitLogs(e6b, '利爪，授以禮儀')[0].data as { dmgBoost: number; resMulti: number };
    expect(h1.dmgBoost).toBeCloseTo(0.144 + 0.04 * 10, 6);
    expect(h1.resMulti).toBeCloseTo(1.2, 9); // 0% Lightning RES − 20% RES PEN.
    stateOf(e6b).gluttonyEver = 40;
    focus(e6b, 0);
    act(e6b, 'basic', [e6e]);
    const h2 = hitLogs(e6b, '利爪，授以禮儀')[1].data as { dmgBoost: number };
    expect(h2.dmgBoost).toBeCloseTo(0.144 + 0.04 * 30, 6);
  });
});
