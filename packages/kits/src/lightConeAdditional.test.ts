import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0, ...opts });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
/** DEF ignore implied by a hit's defMulti against an enemy with DEF (attacker at level 80 → scale 1000). */
const ignoreOf = (b: Battle, e: number, multi: number): number => {
  const def = b.ctx.stats(e).DEF ?? 0;
  if (def <= 0) return 0;
  const scale = 1000;
  const effective = scale / multi - scale;
  return 1 - effective / def;
};
/** Difference in a hit modifier between a cone build and the same character without the cone. */
const delta = (charId: string, lcId: string, spec: Parameters<Battle['ctx']['hit']>[2], field: 'dmgBoost' | 'defIgnore' | 'critDmg' | 'vuln'): number => {
  const a = sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }]);
  const b = sim([{ characterId: charId, technique: false }]);
  const ra = a.ctx.hit(0, foe(a), spec)[0].breakdown;
  const rb = b.ctx.hit(0, foe(b), spec)[0].breakdown;
  if (field === 'defIgnore') return ignoreOf(a, foe(a), ra.defMulti) - ignoreOf(b, foe(b), rb.defMulti);
  return ra[field] - rb[field];
};

describe('additional light cone passives', () => {
  it('23009 到不了的彼岸: CR/HP static; +24% DMG after being attacked or consuming HP, cleared after attacking', () => {
    const base = sim([{ characterId: '1205', technique: false }]);
    const withCone = sim([{ characterId: '1205', technique: false, lightConeId: '23009' }]);
    expect((withCone.ctx.stats(0).CR ?? 0) - (base.ctx.stats(0).CR ?? 0)).toBeCloseTo(0.18, 9);
    const e = foe(withCone);
    const before = withCone.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    withCone.ctx.consumeHp(0, 100);
    const after = withCone.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(after - before).toBeCloseTo(0.24, 9);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    const cleared = withCone.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(cleared - before).toBeCloseTo(0, 9);
  });

  it('23010 拂曉之前: CD static; Skill/Ultimate DMG +18%; after Skill the next follow-up consumes 夢身 for +48% FUA DMG', () => {
    const a = sim([{ characterId: '1013', technique: false, lightConeId: '23010' }]);
    const b = sim([{ characterId: '1013', technique: false }]);
    expect((a.ctx.stats(0).CD ?? 0) - (b.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.36, 9);
    expect(delta('1013', '23010', { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } }, 'dmgBoost')).toBeCloseTo(0.18, 9);
    const e = foe(a);
    const fuaBase = b.ctx.attack(0, foe(b), { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }, 'fua')[0].breakdown.dmgBoost;
    a.ctx.emit({ type: 'skill', unit: 0, targets: [e] });
    const boosted = a.ctx.attack(0, e, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }, 'fua')[0].breakdown.dmgBoost;
    expect(boosted - fuaBase).toBeCloseTo(0.48, 9);
    // 夢身 was consumed by that follow-up.
    const plain = a.ctx.attack(0, e, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }, 'fua')[0].breakdown.dmgBoost;
    expect(plain - fuaBase).toBeCloseTo(0, 9);
  });

  it('23015 比陽光更明亮的: Basic grants 龍吟 stacks (max 2) with ATK +18% and ERR +6% each', () => {
    const a = sim([{ characterId: '1205', technique: false, lightConeId: '23015' }]);
    const e = foe(a);
    a.ctx.attack(0, e, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    expect(a.ctx.status(0, 'lc:23015:dragon')?.stacks).toBe(1);
    expect(a.ctx.status(0, 'lc:23015:dragon')?.stats?.ATK_P).toBeCloseTo(0.18, 9);
    expect(a.ctx.status(0, 'lc:23015:dragon')?.stats?.ERR).toBeCloseTo(0.06, 9);
    a.ctx.attack(0, e, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    a.ctx.attack(0, e, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } }, 'basic');
    expect(a.ctx.status(0, 'lc:23015:dragon')?.stacks).toBe(2);
  });

  it('23016 煩惱著，幸福著: FUA DMG +30%; the wearer FUA marks 溫馴 (max 2 stacks) for +12% CRIT DMG taken per stack', () => {
    expect(delta('1220', '23016', { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'dmgBoost')).toBeCloseTo(0.3, 9);
    const a = sim([{ characterId: '1220', technique: false, lightConeId: '23016' }]);
    const b = sim([{ characterId: '1220', technique: false }]);
    const ea = foe(a);
    const eb = foe(b);
    for (let i = 0; i < 2; i++) {
      a.ctx.attack(0, ea, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
      b.ctx.attack(0, eb, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
    }
    expect(a.ctx.status(ea, 'lc:23016:tame')?.stacks).toBe(2);
    const ca = a.ctx.hit(0, ea, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    const cb = b.ctx.hit(0, eb, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    // 2 stacks × 12% CRIT DMG taken (the cone itself adds no CD for this hit).
    expect(ca - cb).toBeCloseTo(0.24, 9);
  });

  it('23018 片刻，留在眼底: CD static; Ultimate DMG +0.36% per Max Energy, capped at 180 Energy', () => {
    const a = sim([{ characterId: '1401', technique: false, lightConeId: '23018' }]);
    const b = sim([{ characterId: '1401', technique: false }]);
    expect((a.ctx.stats(0).CD ?? 0) - (b.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.36, 9);
    // The Herta has 220 Max Energy → capped at 180 × 0.36% = 64.8%.
    expect(delta('1401', '23018', { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } }, 'dmgBoost')).toBeCloseTo(0.648, 9);
    expect(delta('1401', '23018', { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } }, 'dmgBoost')).toBeCloseTo(0, 9);
  });

  it('23025 夢應歸於何處: Break DMG applies 潰敗 (SPD −20%, 2 turns) and the wearer deals +24% Break DMG to it', () => {
    const a = sim([{ characterId: '1205', technique: false, lightConeId: '23025' }]);
    const b = sim([{ characterId: '1205', technique: false }]);
    const ea = foe(a);
    const eb = foe(b);
    const spec = { element: 'Physical' as const, kind: 'break' as const, baseOverride: 1000 };
    const v0a = a.ctx.hit(0, ea, spec)[0].breakdown.vuln;
    const v0b = b.ctx.hit(0, eb, spec)[0].breakdown.vuln;
    expect(v0a - v0b).toBeCloseTo(0, 9);
    expect(a.ctx.status(ea, 'lc:23025:crush')?.stats?.SPD_P).toBeCloseTo(-0.2, 9);
    const v1a = a.ctx.hit(0, ea, spec)[0].breakdown.vuln;
    const v1b = b.ctx.hit(0, eb, spec)[0].breakdown.vuln;
    expect(v1a - v1b).toBeCloseTo(0.24, 9);
  });

  it('23027 駛向第二次生命: Break DMG ignores 20% DEF; with 150%+ Break Effect grants +12% SPD', () => {
    expect(delta('1220', '23027', { element: 'Wind', kind: 'break', baseOverride: 1000 }, 'defIgnore')).toBeCloseTo(0.2, 9);
    const a = sim([{ characterId: '1220', technique: false, lightConeId: '23027' }]);
    const b = sim([{ characterId: '1220', technique: false }]);
    expect(a.ctx.stats(0).SPD).toBeCloseTo(b.ctx.stats(0).SPD ?? 0, 6);
    // Cone BE (60%) + 100% from a buff crosses the 150% threshold.
    a.ctx.apply(0, { id: 'test:be', name: 'BE', kind: 'buff', stats: { BE: 1.0 } }, 0);
    b.ctx.apply(0, { id: 'test:be', name: 'BE', kind: 'buff', stats: { BE: 1.0 } }, 0);
    expect((a.ctx.stats(0).SPD ?? 0) / (b.ctx.stats(0).SPD ?? 1)).toBeCloseTo(1.12, 6);
  });

  it('23031 我將，巡徵追獵: FUA grants 流光 (max 2); each stack gives Ultimate 27% DEF ignore; turn end removes one', () => {
    const a = sim([{ characterId: '1220', technique: false, lightConeId: '23031' }]);
    const b = sim([{ characterId: '1220', technique: false }]);
    const ea = foe(a);
    const eb = foe(b);
    const ult = { element: 'Wind' as const, kind: 'ult' as const, scaling: { ATK: 1 } };
    const ign = (): number => ignoreOf(a, ea, a.ctx.hit(0, ea, ult)[0].breakdown.defMulti) - ignoreOf(b, eb, b.ctx.hit(0, eb, ult)[0].breakdown.defMulti);
    const baseDiff = ign();
    a.ctx.attack(0, ea, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
    expect(ign() - baseDiff).toBeCloseTo(0.27, 9);
    a.ctx.attack(0, ea, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
    a.ctx.attack(0, ea, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
    expect(ign() - baseDiff).toBeCloseTo(0.54, 9);
    a.ctx.emit({ type: 'turnEnd', unit: 0, extra: false });
    expect(ign() - baseDiff).toBeCloseTo(0.27, 9);
  });

  it('23037 向著不可追問處: CR static; after a 140+ Energy Ultimate, Skill/Ultimate DMG +60% for 3 turns and 1 SP restored', () => {
    const a = sim([{ characterId: '1401', technique: false, lightConeId: '23037' }]);
    const b = sim([{ characterId: '1401', technique: false }]);
    expect((a.ctx.stats(0).CR ?? 0) - (b.ctx.stats(0).CR ?? 0)).toBeCloseTo(0.12, 9);
    const e = foe(a);
    const spBefore = a.st.sp;
    a.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    expect(a.st.sp).toBe(spBefore + 1);
    expect(a.ctx.status(0, 'lc:23037:boon')).toBeDefined();
    const sa = a.ctx.hit(0, e, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const sb = b.ctx.hit(0, foe(b), { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(sa - sb).toBeCloseTo(0.6, 9);
  });

  it('23044 黎明恰如此燃燒: flat SPD static; ignores 18% DEF; after Ultimate DMG +60% until the next turn start', () => {
    expect(delta('1205', '23044', { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } }, 'defIgnore')).toBeCloseTo(0.18, 9);
    const a = sim([{ characterId: '1205', technique: false, lightConeId: '23044' }]);
    const b = sim([{ characterId: '1205', technique: false }]);
    const e = foe(a);
    const d0 = a.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const base0 = b.ctx.hit(0, foe(b), { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    a.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    const d1 = a.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(d1 - base0 - (d0 - base0)).toBeCloseTo(0.6, 9);
    a.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    const d2 = a.ctx.hit(0, e, { element: 'Physical', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(d2 - base0).toBeCloseTo(d0 - base0, 9);
  });
});
