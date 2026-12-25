import { describe, expect, it } from 'vitest';
import { advance, type Battle, type UltCommand } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

interface BhState {
  stacks: number;
  standoff: boolean;
  standoffTarget: number;
  standoffTurns: number;
  techWeak: boolean;
  weakTarget: number;
  weakTurns: number;
  e2UsedThisTurn: boolean;
}

interface HitLog {
  name?: string;
  damage: number;
  vuln: number;
  def: number;
  defMulti: number;
}

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

const st = (b: Battle): BhState => b.st.units[0].mods[0] as BhState;
const hitData = (b: Battle, name: string): HitLog[] =>
  b.st.log
    .filter((l) => l.kind === 'hit' && (l.data as unknown as HitLog | undefined)?.name === name)
    .map((l) => l.data as unknown as HitLog);
/** Force the enemy Physical-weak with a known toughness; returns the enemy unit index. */
const makePhysicalWeak = (b: Battle, maxToughness: number): number => {
  const e = b.defs.findIndex((d) => d.side === 'enemy');
  b.defs[e].enemy!.weaknesses = ['Physical'];
  b.defs[e].enemy!.maxToughness = maxToughness;
  b.st.units[e].toughness = maxToughness;
  return e;
};
/** One Boothill turn: Skill (keeps the turn open) followed by the (enhanced) Basic. */
const drive = (b: Battle, e: number): void => {
  advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
  advance(b, { ults: () => [], action: () => (st(b).standoff ? { ability: 'basic', targets: [e] } : { ability: 'skill', targets: [e] }) });
};

describe('Boothill (1315)', () => {
  it('Skill enters 絕命對峙, keeps the turn open and taunts; breaking the target grants a stack and ends it', () => {
    const b = make([{ characterId: '1315', technique: false }]);
    const e = makePhysicalWeak(b, 10);
    b.st.units[0].av = 0;
    b.st.units[e].av = 50;
    const s = st(b);

    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(s.standoff).toBe(true);
    expect(s.standoffTarget).toBe(e);
    expect(s.standoffTurns).toBe(2);
    expect(b.st.current).toBe(0); // the turn is still open (keepTurn)
    expect(b.ctx.taunt(0)).toBe(true);
    expect(b.ctx.status(e, 'boothill:standoff')).toBeDefined();
    expect(b.st.sp).toBe(2); // the Skill consumes 1 SP
    expect(b.st.units[0].energy).toBe(0); // the Skill cannot regenerate Energy
    expect(b.defs[0].kit.options!(b.ctx, 0)).toEqual([{ ability: 'basic', targets: [e] }]);

    // Boothill's only follow-up is the Enhanced Basic, which breaks the target.
    advance(b, { ults: () => [], action: () => (st(b).standoff ? { ability: 'basic', targets: [e] } : { ability: 'skill', targets: [e] }) });
    expect(b.st.units[e].broken).toBe(true);
    expect(b.st.units[e].toughness).toBe(0);
    expect(s.stacks).toBe(1);
    expect(s.standoff).toBe(false);
    expect(b.ctx.taunt(0)).toBe(false);
    expect(b.ctx.status(e, 'boothill:standoff')).toBeUndefined();
    expect(b.st.current).toBe(-1); // the Enhanced Basic ends the turn
    expect(b.st.sp).toBe(2); // the Enhanced Basic cannot recover Skill Points
    expect(b.st.units[0].energy).toBe(40); // 30 (Enhanced Basic) + 10 (A6 抵近射擊, gained in Standoff)
    expect(hitData(b, '乾坤一擲')[0].vuln).toBeCloseTo(0.3, 6); // Standoff vulnerability (Skill Lv10)
    expect(hitData(b, '輪中五豆').length).toBeGreaterThan(0); // the Talent's Break DMG followed the break
  });

  it('Talent Break DMG only fires against a Weakness-Broken target and scales with stacks', () => {
    // Not broken (huge toughness): no Break DMG at all.
    const noBreak = make([{ characterId: '1315', technique: false }]);
    const e0 = makePhysicalWeak(noBreak, 100000);
    noBreak.st.units[0].av = 0;
    noBreak.st.units[e0].av = 50;
    st(noBreak).stacks = 1;
    drive(noBreak, e0);
    expect(noBreak.st.units[e0].broken).toBe(false);
    expect(hitData(noBreak, '輪中五豆')).toHaveLength(0);

    // One stack before the break (granted stack makes 2 → 120% of Physical Break DMG at Lv10).
    const two = make([{ characterId: '1315', technique: false }]);
    const e2 = makePhysicalWeak(two, 10);
    two.st.units[0].av = 0;
    two.st.units[e2].av = 50;
    st(two).stacks = 1;
    drive(two, e2);
    expect(two.st.units[e2].broken).toBe(true);
    expect(st(two).stacks).toBe(2);
    const d2 = hitData(two, '輪中五豆').reduce((sum, h) => sum + h.damage, 0);
    expect(d2).toBeGreaterThan(0);

    // No stacks before the break (granted stack makes 1 → 70% of Physical Break DMG).
    const one = make([{ characterId: '1315', technique: false }]);
    const e1 = makePhysicalWeak(one, 10);
    one.st.units[0].av = 0;
    one.st.units[e1].av = 50;
    drive(one, e1);
    expect(st(one).stacks).toBe(1);
    const d1 = hitData(one, '輪中五豆').reduce((sum, h) => sum + h.damage, 0);
    expect(d1).toBeGreaterThan(0);
    expect(d2 / d1).toBeCloseTo(1.2 / 0.7, 6);
  });

  it('A2 幽靈裝填 converts Break Effect into CRIT Rate/DMG capped at +30%/+150%', () => {
    const b = make([{ characterId: '1315', technique: false }]);
    // Trace Break Effect 0.373 → panel CRIT Rate 5% + 3.73%, CRIT DMG 50% + 18.65%.
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.0373, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.1865, 9);
    // A large Break Effect buff is clipped at the +30% / +150% limits.
    b.ctx.apply(0, { id: 'test:be', name: 'BE', kind: 'buff', stats: { BE: 5 }, turns: 3 }, 0);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.3, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.5, 9);
  });

  it('Ultimate implants Physical Weakness, delays the target, and the weakness expires after 2 of its turns', () => {
    const b = make([{ characterId: '1315', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // The enemy is not natively Physical-weak, so the implanted weakness is fully removable;
    // high toughness keeps the ult itself from breaking it (the break delay would skew the check).
    b.defs[e].enemy!.weaknesses = b.defs[e].enemy!.weaknesses.filter((w) => w !== 'Physical');
    b.defs[e].enemy!.maxToughness = 60;
    b.st.units[e].toughness = 60;
    b.st.units[0].energy = 115;
    b.st.units[0].av = 0;
    b.st.units[e].av = 9999;
    let ultsLeft = 1;
    const ults = (): UltCommand[] => (ultsLeft-- > 0 ? [{ unit: 0, ability: 'ult', targets: [e] }] : []);

    advance(b, { ults, action: () => { throw new Error('no turn action expected'); } });
    expect(b.ctx.unit(e).extraWeaknesses).toContain('Physical');
    expect(b.ctx.status(e, 'boothill:weak')).toBeDefined();
    expect(b.st.units[e].av - 9999).toBeCloseTo((0.4 * 10000) / b.st.units[e].spd, 6); // delayed 40% (Lv10)
    expect(b.st.units[0].energy).toBe(5); // cost 115, regenerates 5

    // Boothill stops acting; the enemy takes its two turns and the weakness then expires.
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    const enemyAct = (unit: number) => {
      if (unit === 0) throw new Error('Boothill should not act');
      return { ability: 'basic', targets: [0] };
    };
    b.st.units[0].av = 99999;
    b.st.units[e].av = 1;
    advance(b, { ults: () => [], action: (_bb, unit) => enemyAct(unit) });
    expect(b.ctx.unit(e).extraWeaknesses).toContain('Physical'); // still up after the holder's 1st turn
    b.st.units[e].av = 1;
    advance(b, { ults: () => [], action: (_bb, unit) => enemyAct(unit) });
    expect(b.ctx.unit(e).extraWeaknesses).not.toContain('Physical');
    expect(b.ctx.status(e, 'boothill:weak')).toBeUndefined();
  });

  it('E1 揚塵孤星: starts with 1 stack of 優勢口袋 and ignores 16% of enemy DEF', () => {
    const noE1 = make([{ characterId: '1315', technique: false }]);
    const withE1 = make([{ characterId: '1315', technique: false, eidolon: 1 }]);
    expect(st(withE1).stacks).toBe(1);
    expect(st(noE1).stacks).toBe(0);
    for (const b of [noE1, withE1]) {
      const e = b.defs.findIndex((d) => d.side === 'enemy');
      b.st.units[0].av = 0;
      b.st.units[e].av = 50;
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    }
    const hit0 = hitData(noE1, '蹄鐵裂顱')[0];
    const hit1 = hitData(withE1, '蹄鐵裂顱')[0];
    const attackerScale = 200 + 10 * 80;
    expect(hit1.defMulti).toBeCloseTo(attackerScale / (hit0.def * (1 - 0.16) + attackerScale), 6);
    expect(hit1.defMulti).toBeGreaterThan(hit0.defMulti);
  });
});
