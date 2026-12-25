import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0, ...opts });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = []) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra]),
  base: sim([{ characterId: charId, technique: false }, ...extra]),
});

describe('additional light cone passives (batch 3)', () => {
  it('23007 雨一直下: +12% CRIT Rate vs targets with 3+ debuffs; attacks mark 乙太編碼 (+12% VULN, 1 turn)', () => {
    const { withCone, base } = pair('1225', '23007');
    const e = foe(withCone);
    const eb = foe(base);
    for (const b of [withCone, base]) {
      const t = b === withCone ? e : eb;
      for (let i = 0; i < 3; i++) b.ctx.apply(t, { id: `test:deb${i}`, name: 'deb', kind: 'debuff', turns: 2 }, 0);
    }
    const crA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critRate;
    const crB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critRate;
    expect(crA - crB).toBeCloseTo(0.12, 9);
    // Attacks apply 乙太編碼 to one hit target (100% base chance).
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(withCone.ctx.status(e, 'lc:23007:code')?.stats?.VULN).toBeCloseTo(0.12, 9);
  });

  it('23032 唯有香如故: Ultimate marks enemies with 忘憂 (+10% VULN, +8% more at 150%+ Break Effect)', () => {
    const b = sim([{ characterId: '1203', technique: false, lightConeId: '23032' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [e] });
    expect(b.ctx.status(e, 'lc:23032:worry')?.stats?.VULN).toBeCloseTo(0.1, 9);
    b.ctx.apply(0, { id: 'test:be', name: 'BE', kind: 'buff', stats: { BE: 1.6 } }, 0);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [e] });
    expect(b.ctx.status(e, 'lc:23032:worry')?.stats?.VULN).toBeCloseTo(0.18, 9);
  });

  it('23033 忍法帖•繚亂破魔: +30 Energy at battle start; after the Ultimate, 2 Basics advance the wearer by 50%', () => {
    const b = sim([{ characterId: '1013', technique: false, lightConeId: '23033' }]);
    const e = foe(b);
    expect(b.st.units[0].energy).toBeCloseTo(30, 6);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    const spd = b.ctx.stats(0).SPD ?? 0;
    const av0 = b.st.units[0].av;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[0].av).toBeCloseTo(av0, 6);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[0].av).toBeCloseTo(av0 - (0.5 * 10000) / spd, 6);
  });

  it('23035 長路終有歸途: breaking an enemy Weakness applies 焚灼 (+18% Break DMG taken, 2 turns, max 2 stacks)', () => {
    const b = sim([{ characterId: '1225', technique: false, lightConeId: '23035' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'break', target: e, source: 0, element: 'Quantum' });
    expect(b.ctx.status(e, 'lc:23035:burn')?.stats?.BREAK_VULN).toBeCloseTo(0.18, 9);
    expect(b.ctx.status(e, 'lc:23035:burn')?.stacks).toBe(1);
    b.ctx.emit({ type: 'break', target: e, source: 0, element: 'Quantum' });
    b.ctx.emit({ type: 'break', target: e, source: 0, element: 'Quantum' });
    expect(b.ctx.status(e, 'lc:23035:burn')?.stacks).toBe(2);
  });

  it('23039 血火啊，燃燒前路: Skill/Ultimate consumes 6% Max HP for +30% DMG (+30% more if over 500 HP was consumed)', () => {
    const { withCone, base } = pair('1205', '23039');
    const e = foe(withCone);
    const eb = foe(base);
    withCone.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    const bdA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    const bdB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    const bonus = bdA.dmgBoost - bdB.dmgBoost;
    // Blade's Max HP × 6% exceeds 500 → +30% + 30% (unless a tiny HP pool; assert the conditional form).
    const expected = (withCone.st.units[0].maxHp * 0.06 - 0) > 500 ? 0.6 : 0.3;
    expect(bonus).toBeCloseTo(expected, 9);
    expect(withCone.st.units[0].hp).toBeLessThan(withCone.st.units[0].maxHp);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e] });
    const bd2 = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(bd2.dmgBoost - bdB.dmgBoost).toBeCloseTo(0, 9);
  });

  it('23041 生命當付之一炬: +10 Energy at turn start; +60% DMG to enemies with the wearer Weakness and −12% DEF for 2 turns on hit', () => {
    const { withCone, base } = pair('1013', '23041');
    const e = foe(withCone);
    const eb = foe(base);
    withCone.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(withCone.st.units[0].energy).toBeGreaterThanOrEqual(10);
    withCone.ctx.emit({ type: 'weaknessImplant', target: e, source: 0, element: 'Ice' });
    const dA = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dB = base.ctx.hit(0, eb, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dA - dB).toBeCloseTo(0.6, 9);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(withCone.ctx.status(e, 'lc:23041:def')?.stats?.DEF_P).toBeCloseTo(-0.12, 9);
  });

  it('23043 謊言在風中飄揚: attacks apply 茫然 (DEF −16%); at 170+ SPD also 失竊 (additional DEF −8%)', () => {
    const b = sim([{ characterId: '1225', technique: false, lightConeId: '23043' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.ctx.status(e, 'lc:23043:daze')?.stats?.DEF_P).toBeCloseTo(-0.16, 9);
    expect(b.ctx.status(e, 'lc:23043:steal')).toBeUndefined();
    b.ctx.apply(0, { id: 'test:spd', name: 'SPD', kind: 'buff', stats: { SPD_P: 1.0 } }, 0);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.ctx.status(e, 'lc:23043:steal')?.stats?.DEF_P).toBeCloseTo(-0.08, 9);
  });

  it('23045 沒有回報的加冕: after the Ultimate ATK +40% for 2 turns; below 300 Max Energy no Energy refund', () => {
    const b = sim([{ characterId: '1205', technique: false, lightConeId: '23045' }]);
    const e = foe(b);
    const energy0 = b.st.units[0].energy;
    b.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    expect(b.ctx.status(0, 'lc:23045:atk1')?.stats?.ATK_P).toBeCloseTo(0.4, 9);
    expect(b.ctx.status(0, 'lc:23045:atk2')).toBeUndefined();
    expect(b.st.units[0].energy).toBe(energy0);
  });

  it('23057 歡迎來到銀河城: Elation DMG ignores 20% DEF; a self-target Ultimate adds 20 Punchlines once per 3 Basics', () => {
    const { withCone, base } = pair('8009', '23057');
    const e = foe(withCone);
    const eb = foe(base);
    const multi = (b: Battle, t: number) => {
      const A = 1000;
      const def = b.ctx.stats(t).DEF ?? 0;
      const m = b.ctx.hit(0, t, { element: 'Lightning', kind: 'elation', elationScaling: 1, punchlines: 0 })[0].breakdown.defMulti;
      return 1 - (A / m - A) / def;
    };
    // Compare elation DEF ignore delta against the baseline (other elation stats identical).
    expect(multi(withCone, e) - multi(base, eb)).toBeCloseTo(0.2, 6);
    const p0 = withCone.st.punchlines;
    withCone.ctx.emit({ type: 'ult', unit: 0, targets: [0] });
    expect(withCone.st.punchlines - p0).toBe(20);
    withCone.ctx.emit({ type: 'ult', unit: 0, targets: [0] });
    expect(withCone.st.punchlines - p0).toBe(20);
    for (let i = 0; i < 3; i++) withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    const p1 = withCone.st.punchlines;
    withCone.ctx.emit({ type: 'ult', unit: 0, targets: [0] });
    expect(withCone.st.punchlines - p1).toBe(20);
  });

  it('23058 邂逅於下一個花季: CD/ERR static, extra ERR per 10 Max Energy over 120; Elation Skills apply +15% VULN for 2 turns', () => {
    const { withCone, base } = pair('8009', '23058');
    const e = foe(withCone);
    // For every 10 Max Energy above 120, +0.3% ERR on top of the static 10%.
    const maxEnergy = withCone.defs[0].maxEnergy;
    const extraErr = (Math.min(Math.max(0, maxEnergy - 120), 360) / 10) * 0.003;
    expect((withCone.ctx.stats(0).ERR ?? 0) - (base.ctx.stats(0).ERR ?? 0)).toBeCloseTo(0.1 + extraErr, 6);
    expect((withCone.ctx.stats(0).CD ?? 0) - (base.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.6, 9);
    withCone.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [e], allyTargeted: false });
    expect(withCone.ctx.status(e, 'lc:23058:vuln')?.stats?.VULN).toBeCloseTo(0.15, 9);
  });

  it('23062 所見即我: Ultimate DMG +0.2% per Energy spent (cap 72%); Ultimate grants all allies +24% CRIT DMG for 3 turns', () => {
    const { withCone, base } = pair('1205', '23062');
    const e = foe(withCone);
    const eb = foe(base);
    expect((withCone.ctx.stats(0).CD ?? 0) - (base.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.24, 9);
    withCone.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'ult', kind: 'ult', via: 'ult' });
    withCone.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    const max = withCone.defs[0].maxEnergy;
    const uA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown;
    const uB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown;
    // Static ATK/ERR of the cone changes base; compare dmgBoost only.
    expect(uA.dmgBoost - uB.dmgBoost).toBeCloseTo(Math.min(max * 0.002, 0.72), 9);
    // Basic hits do not get the Ultimate bonus.
    const bA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    const bB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(bA.dmgBoost - bB.dmgBoost).toBeCloseTo(0, 9);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [e] });
    const uA2 = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown;
    expect(uA2.dmgBoost - uB.dmgBoost).toBeCloseTo(0, 9);
  });

  it('23064 向浪花擲下盛夏: wave start restores 1 SP; Elation Skills grant 風口 (+24% SPD), a different Skill adds 潮流 (+40% ELATION), and every 3 Skills restores 1 SP', () => {
    const b = sim([{ characterId: '8009', technique: false, lightConeId: '23064' }]);
    const e = foe(b);
    b.st.sp = 2;
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(b.st.sp).toBe(3);
    b.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'a', punchlines: 0, targets: [e], allyTargeted: false });
    expect(b.ctx.status(0, 'lc:23064:wind')?.stats?.SPD_P).toBeCloseTo(0.24, 9);
    expect(b.ctx.status(0, 'lc:23064:tide')).toBeUndefined();
    b.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'b', punchlines: 0, targets: [e], allyTargeted: false });
    expect(b.ctx.status(0, 'lc:23064:tide')?.stats?.ELATION).toBeCloseTo(0.4, 9);
    const sp0 = b.st.sp;
    b.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'b', punchlines: 0, targets: [e], allyTargeted: false });
    expect(b.st.sp).toBe(sp0 + 1);
  });
});
