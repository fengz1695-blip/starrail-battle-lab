import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team']) => createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const ignoreOf = (b: Battle, e: number, multi: number): number => {
  const def = b.ctx.stats(e).DEF ?? 0;
  if (def <= 0) return 0;
  return 1 - (1000 / multi - 1000) / def;
};
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = []) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra]),
  base: sim([{ characterId: charId, technique: false }, ...extra]),
});

describe('additional light cone passives (batch 4)', () => {
  it('23022 重塑時光之憶: each DoT type seen grants 先知 (ATK +5%, DoT ignores 7.2% DEF per stack, max 4)', () => {
    const { withCone, base } = pair('1225', '23022');
    const e = foe(withCone);
    const eb = foe(base);
    for (const b of [withCone, base]) {
      const t = b === withCone ? e : eb;
      b.ctx.apply(t, { id: 'test:burn', name: '灼燒', kind: 'dot', dot: { element: 'Fire', scaling: { ATK: 0.1 } }, turns: 2 }, 0);
      b.ctx.apply(t, { id: 'test:wind', name: '風化', kind: 'dot', dot: { element: 'Wind', scaling: { ATK: 0.1 } }, turns: 2 }, 0);
    }
    withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } });
    withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } });
    expect(withCone.ctx.status(0, 'lc:23022:seer')?.stacks).toBe(2);
    expect(withCone.ctx.status(0, 'lc:23022:seer')?.stats?.ATK_P).toBeCloseTo(0.05, 9);
    const dotA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown;
    const dotB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown;
    expect(ignoreOf(withCone, e, dotA.defMulti) - ignoreOf(base, eb, dotB.defMulti)).toBeCloseTo(0.072 * 2, 6);
  });

  it('23029 那無數個春天: attacks apply 卸甲 (+10% VULN); against targets with the wearer DoT it upgrades to 窮寇 (+24% VULN)', () => {
    const { withCone } = pair('1225', '23029');
    const e = foe(withCone);
    // Make the 60% base chance deterministic.
    withCone.ctx.apply(0, { id: 'test:ehr', name: 'EHR', kind: 'buff', stats: { EHR: 5 } }, 0);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(withCone.ctx.status(e, 'lc:23029:armor')?.stats?.VULN).toBeCloseTo(0.1, 9);
    // A wearer-applied DoT lets the next attack upgrade it.
    withCone.ctx.apply(e, { id: 'test:dot', name: 'dot', kind: 'dot', dot: { element: 'Wind', scaling: { ATK: 0.1 } }, turns: 2 }, 0);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e] });
    expect(withCone.ctx.status(e, 'lc:23029:armor')).toBeUndefined();
    expect(withCone.ctx.status(e, 'lc:23029:outlaw')?.stats?.VULN).toBeCloseTo(0.24, 9);
  });

  it('23047 海洋為何而歌: wearer debuffs roll 魂迷 (DoT VULN +5% per wearer debuff, max 6); allies hitting it gain +10% SPD', () => {
    const b = sim([
      { characterId: '1225', technique: false, lightConeId: '23047' },
      { characterId: '1102', technique: false },
    ]);
    const e = foe(b);
    b.ctx.apply(0, { id: 'test:ehr', name: 'EHR', kind: 'buff', stats: { EHR: 5 } }, 0);
    b.ctx.apply(e, { id: 'test:d1', name: 'd1', kind: 'debuff', stats: { VULN: 0.01 }, turns: 2 }, 0);
    expect(b.ctx.status(e, 'lc:23047:soul')?.stats?.DOT_VULN).toBeCloseTo(0.05, 9);
    b.ctx.apply(e, { id: 'test:d2', name: 'd2', kind: 'debuff', stats: { VULN: 0.01 }, turns: 2 }, 0);
    expect(b.ctx.status(e, 'lc:23047:soul')?.stacks).toBe(2);
    b.ctx.emit({ type: 'afterAttack', unit: 1, kind: 'basic', targets: [e] });
    expect(b.ctx.status(1, 'lc:23047:spd')?.stats?.SPD_P).toBeCloseTo(0.1, 9);
    b.ctx.emit({ type: 'unitDown', unit: 0, source: e });
    expect(b.ctx.status(e, 'lc:23047:soul')).toBeUndefined();
  });

  it('23053 花花世界迷人眼: +1 SP cap per Elation character (max 3); 4 SP spent gives 5% Elation DEF ignore per SP and team ELATION +20%', () => {
    const { withCone, base } = pair('8009', '23053', [{ characterId: '8010', technique: false }]);
    const e = foe(withCone);
    const eb = foe(base);
    const modA = withCone.defs[0].modules?.find((m) => m.id === 'lc:23053');
    expect(modA?.maxSp?.(withCone.ctx, 0)).toBe(2);
    for (let i = 0; i < 4; i++) withCone.ctx.emit({ type: 'sp', delta: -1, unit: 0 });
    expect(withCone.ctx.status(0, 'lc:23053:ad')?.stats?.ELATION).toBeCloseTo(0.2, 9);
    expect(withCone.ctx.status(1, 'lc:23053:ad')?.stats?.ELATION).toBeCloseTo(0.2, 9);
    const mA = withCone.ctx.hit(0, e, { element: 'Lightning', kind: 'elation', elationScaling: 1, punchlines: 0 })[0].breakdown;
    const mB = base.ctx.hit(0, eb, { element: 'Lightning', kind: 'elation', elationScaling: 1, punchlines: 0 })[0].breakdown;
    expect(ignoreOf(withCone, e, mA.defMulti) - ignoreOf(base, eb, mB.defMulti)).toBeCloseTo(0.2, 6);
  });

  it('23056 一場謊言的終幕: battle start grants 影噬 (ATK +40%, all enemies +20% VULN) and every 4 follow-ups refresh it', () => {
    const b = sim([{ characterId: '1220', technique: false, lightConeId: '23056' }]);
    const e = foe(b);
    expect(b.ctx.status(0, 'lc:23056:shadow')?.stats?.ATK_P).toBeCloseTo(0.4, 9);
    expect(b.ctx.status(e, 'lc:23056:vuln')?.stats?.VULN).toBeCloseTo(0.2, 9);
    for (let i = 0; i < 4; i++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [e] });
    // Refresh resets remaining to 3 turns.
    expect(b.ctx.status(0, 'lc:23056:shadow')?.remaining).toBe(3);
  });

  it('23059 灼盡煉獄的新骸: +20 Energy once per wave at turn start; Skill attacks apply 煉獄 (+30% CRIT DMG taken, +30% more from the wearer)', () => {
    const { withCone, base } = pair('1225', '23059');
    const e = foe(withCone);
    const eb = foe(base);
    withCone.st.units[0].energy = 0;
    withCone.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(withCone.st.units[0].energy).toBeCloseTo(20, 6);
    withCone.st.units[0].energy = 0;
    withCone.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(withCone.st.units[0].energy).toBe(0);
    withCone.ctx.emit({ type: 'waveStart', wave: 1 });
    withCone.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(withCone.st.units[0].energy).toBeCloseTo(20, 6);
    withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e] });
    expect(withCone.ctx.status(e, 'lc:23059:hell')?.stats?.CD_TAKEN).toBeCloseTo(0.3, 9);
    const hA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    const hB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(hA - hB).toBeCloseTo(0.6, 9);
  });

  it('23061 星火悄然閃耀: spending 4+ SP in one turn grants 閃耀王冠 (+20% team DEF ignore, wearer Skill DMG +72%, 3 turns)', () => {
    const { withCone, base } = pair('1013', '23061');
    const e = foe(withCone);
    const eb = foe(base);
    withCone.ctx.emit({ type: 'sp', delta: -2, unit: 1 });
    expect(withCone.ctx.status(0, 'lc:23061:crown')).toBeUndefined();
    withCone.ctx.emit({ type: 'sp', delta: -2, unit: 1 });
    expect(withCone.ctx.status(0, 'lc:23061:crown')?.stats?.DEF_PEN).toBeCloseTo(0.2, 9);
    const sA = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    const sB = base.ctx.hit(0, eb, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(sA.dmgBoost - sB.dmgBoost).toBeCloseTo(0.72, 9);
    const bA = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    const bB = base.ctx.hit(0, eb, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(bA.dmgBoost - bB.dmgBoost).toBeCloseTo(0, 9);
  });
});
