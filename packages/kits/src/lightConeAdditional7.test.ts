import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemies }, () => enemy) }, { log: false, startSp: 3, startEnergyRatio: 0, ...opts });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = [], enemies = 1) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra], {}, enemies),
  base: sim([{ characterId: charId, technique: false }, ...extra], {}, enemies),
});
const dmgBoostDiff = (p: ReturnType<typeof pair>, spec: Parameters<Battle['ctx']['hit']>[2]): number => {
  const a = p.withCone.ctx.hit(0, foe(p.withCone), spec)[0].breakdown.dmgBoost;
  const b = p.base.ctx.hit(0, foe(p.base), spec)[0].breakdown.dmgBoost;
  return a - b;
};

describe('4-star conditional light cones (batch 8)', () => {
  it('21010 論劍: repeated hits on the same target ramp +8% DMG per stack; switching target resets', () => {
    const p = pair('1220', '21010', [], 2);
    const e0 = foe(p.withCone);
    p.withCone.ctx.attack(0, e0, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    expect(dmgBoostDiff(p, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.08, 9);
    p.withCone.ctx.attack(0, e0, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    expect(dmgBoostDiff(p, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.16, 9);
    p.withCone.ctx.attack(0, e0 + 1, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    expect(dmgBoostDiff(p, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
  });

  it('21011 與行星相會 / 21025 過往未來: same-element allies +12% DMG; next ally after a Skill +16%', () => {
    const b = sim([
      { characterId: '1313', technique: false, lightConeId: '21011' },
      { characterId: '1102', technique: false },
    ]);
    expect(b.ctx.status(0, 'lc:21011:match')?.stats?.DMG_P).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(1, 'lc:21011:match')).toBeUndefined();
    const c = sim([
      { characterId: '1313', technique: false, lightConeId: '21025' },
      { characterId: '1102', technique: false },
    ]);
    c.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    c.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(c.ctx.status(1, 'lc:21025:dmg')?.stats?.DMG_P).toBeCloseTo(0.16, 9);
  });

  it('21014 此時恰好: healing bonus = 33% of Effect RES, capped at 15%', () => {
    const p = pair('1203', '21014');
    const baseRes = p.base.ctx.stats(0).RES ?? 0;
    const expected = Math.min(0.15, (baseRes + 0.16) * 0.33);
    expect((p.withCone.ctx.stats(0).OHB ?? 0) - (p.base.ctx.stats(0).OHB ?? 0)).toBeCloseTo(expected, 6);
  });

  it('21026 汪！散步時間！: +16% DMG vs enemies in Burn or Bleed (DoT hits included)', () => {
    const p = pair('1205', '21026');
    const e = foe(p.withCone);
    expect(dmgBoostDiff(p, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    p.withCone.ctx.apply(e, { id: 'test:burn', name: '灼燒', kind: 'dot', dot: { element: 'Fire', scaling: { ATK: 0.1 } }, turns: 2 }, 0);
    expect(dmgBoostDiff(p, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.16, 9);
    expect(dmgBoostDiff(p, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })).toBeCloseTo(0.16, 9);
  });

  it('21027 早餐的儀式感 / 21028 暖夜不會漫長: +12% DMG, kill stacks +4% ATK (max 3); Basic/Skill heals allies 2% of their Max HP', () => {
    const a = sim([{ characterId: '1013', technique: false, lightConeId: '21027' }]);
    const e = foe(a);
    expect(a.ctx.hit(0, e, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost).toBeGreaterThanOrEqual(0.12);
    a.ctx.emit({ type: 'unitDown', unit: e, source: 0 });
    a.ctx.emit({ type: 'unitDown', unit: e, source: 0 });
    a.ctx.emit({ type: 'unitDown', unit: e, source: 0 });
    a.ctx.emit({ type: 'unitDown', unit: e, source: 0 });
    expect(a.ctx.status(0, 'lc:21027:atk')?.stacks).toBe(3);
    expect(a.ctx.status(0, 'lc:21027:atk')?.stats?.ATK_P).toBeCloseTo(0.04, 9);
    const h = sim([
      { characterId: '1203', technique: false, lightConeId: '21028' },
      { characterId: '1102', technique: false },
    ]);
    const eh = foe(h);
    h.st.units[1].hp = h.st.units[1].maxHp * 0.5;
    const before = h.st.units[1].hp;
    const heal = h.st.units[1].maxHp * 0.02 * (1 + (h.ctx.stats(0).OHB ?? 0));
    h.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [eh] });
    expect(h.st.units[1].hp - before).toBeCloseTo(heal, 2);
  });

  it('21029 後會有期: Basic/Skill adds one 48% ATK additional hit on a random attacked enemy', () => {
    const b = sim([{ characterId: '1225', technique: false, lightConeId: '21029' }]);
    const e = foe(b);
    const hp0 = b.st.units[e].hp;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[e].hp).toBeLessThan(hp0);
  });

  it('21030 這就是我啦！: Ultimate DMG gains DEF × 60% base damage per target once per cast', () => {
    const p = pair('1208', '21030');
    const e = foe(p.withCone);
    const eb = foe(p.base);
    const def = p.withCone.ctx.stats(0).DEF ?? 0;
    const atk = p.withCone.ctx.stats(0).ATK ?? 0;
    const a = p.withCone.ctx.hit(0, e, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.base;
    const b = p.base.ctx.hit(0, eb, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.base;
    void atk;
    // ATK is the same for both (no ATK modifier on the cone).
    const atkA = p.withCone.ctx.stats(0).ATK ?? 1;
    const atkB = p.base.ctx.stats(0).ATK ?? 1;
    // With cone base = ATK_A + DEF × 60%; baseline base = ATK_B (the light cone also adds base ATK/DEF).
    expect(a / b).toBeCloseTo((atkA + def * 0.6) / atkB, 5);
  });

  it('21031 重返幽冥 / 21033 無處可逃 / 21037 最後的贏家: CRIT strips a buff, kill heals, CRIT stacks 好運', () => {
    const b = sim([{ characterId: '1220', technique: false, lightConeId: '21031' }]);
    const e = foe(b);
    b.ctx.apply(e, { id: 'test:buff', name: 'buff', kind: 'buff', stats: { ATK_P: 0.1 } }, e);
    for (let i = 0; i < 100 && b.ctx.status(e, 'test:buff'); i++) {
      b.ctx.emit({ type: 'afterHit', source: 0, target: e, kind: 'basic', damage: 100, crit: true });
      b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    }
    expect(b.ctx.status(e, 'test:buff')).toBeUndefined();
    const c = sim([{ characterId: '1205', technique: false, lightConeId: '21033' }]);
    const ec = foe(c);
    c.st.units[0].hp = c.st.units[0].maxHp * 0.5;
    const hp0 = c.st.units[0].hp;
    c.ctx.emit({ type: 'unitDown', unit: ec, source: 0 });
    expect(c.st.units[0].hp).toBeGreaterThan(hp0);
    const d = sim([{ characterId: '1220', technique: false, lightConeId: '21037' }]);
    const ed = foe(d);
    d.ctx.emit({ type: 'afterHit', source: 0, target: ed, kind: 'basic', damage: 100, crit: true });
    d.ctx.emit({ type: 'afterHit', source: 0, target: ed, kind: 'basic', damage: 100, crit: true });
    expect(d.ctx.status(0, 'lc:21037:luck')?.stacks).toBe(2);
    expect(d.ctx.status(0, 'lc:21037:luck')?.stats?.CD).toBeCloseTo(0.08, 9);
  });

  it('21034 今日亦是和平的一日: +0.2% DMG per Max Energy, capped at 160 Energy', () => {
    const p = pair('1013', '21034');
    // Herta has 110? use actual max energy; expected = min(maxEnergy, 160) × 0.002.
    const expected = Math.min(p.withCone.defs[0].maxEnergy, 160) * 0.002;
    expect(dmgBoostDiff(p, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(expected, 9);
  });

  it('21039 織造命運之線 / 21043 兩個人的演唱會: DEF-scaled DMG (cap 32%) and +4% per shielded ally', () => {
    const p = pair('1208', '21039');
    const def = p.withCone.ctx.stats(0).DEF ?? 0;
    const expected = Math.min(0.32, Math.floor(def / 100) * 0.008);
    expect(dmgBoostDiff(p, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(expected, 9);
    const q = pair('1208', '21043', [{ characterId: '1102', technique: false }]);
    expect(dmgBoostDiff(q, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    for (const i of [0, 1]) q.withCone.ctx.addShield(i, { id: `test:sh${i}`, name: 'sh', amount: 500, turns: 2, source: 0 });
    expect(dmgBoostDiff(q, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.08, 9);
  });

  it('21040 銀河淪陷日 / 21042 銘記於心的約定: 2+ hit enemies weak to the wearer element grant CD; Ult grants CR', () => {
    const a = sim([{ characterId: '1013', technique: false, lightConeId: '21040' }], {}, 2);
    const e = foe(a);
    a.defs[e].enemy!.weaknesses = ['Ice'];
    a.defs[e + 1].enemy!.weaknesses = ['Ice'];
    a.ctx.emit({ type: 'afterHit', source: 0, target: e, kind: 'basic', damage: 10, crit: false });
    a.ctx.emit({ type: 'afterHit', source: 0, target: e + 1, kind: 'basic', damage: 10, crit: false });
    a.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e, e + 1] });
    expect(a.ctx.status(0, 'lc:21040:cd')?.stats?.CD).toBeCloseTo(0.2, 9);
    const c = sim([{ characterId: '1205', technique: false, lightConeId: '21042' }]);
    const ec = foe(c);
    c.ctx.emit({ type: 'ult', unit: 0, targets: [ec] });
    expect(c.ctx.status(0, 'lc:21042:cr')?.stats?.CR).toBeCloseTo(0.15, 9);
  });
});
