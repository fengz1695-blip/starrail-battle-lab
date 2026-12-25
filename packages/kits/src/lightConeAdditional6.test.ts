import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], enemies = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemies }, () => enemy) }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = [], enemies = 1) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra], enemies),
  base: sim([{ characterId: charId, technique: false }, ...extra], enemies),
});

describe('4-star conditional light cones (batch 7)', () => {
  it('21002 餘生的第一天 / 21007 同一種心情 / 21008 獵物的視線: team RES, team Energy on Skill, DoT boost', () => {
    const p = pair('1208', '21002', [{ characterId: '1102', technique: false }]);
    expect(p.withCone.ctx.status(1, 'lc:21002:res')?.stats?.RES).toBeCloseTo(0.08, 9);
    const m = pair('1203', '21007', [{ characterId: '1102', technique: false }]);
    expect((m.withCone.ctx.stats(0).OHB ?? 0) - (m.base.ctx.stats(0).OHB ?? 0)).toBeCloseTo(0.1, 6);
    m.withCone.st.units[1].energy = 0;
    m.withCone.ctx.emit({ type: 'skill', unit: 0, targets: [] });
    expect(m.withCone.st.units[1].energy).toBeCloseTo(2, 6);
    const n = pair('1225', '21008');
    const e = foe(n.withCone);
    const eb = foe(n.base);
    const dA = n.withCone.ctx.hit(0, e, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dB = n.base.ctx.hit(0, eb, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dA - dB).toBeCloseTo(0.24, 9);
  });

  it('21003 唯有沉默: +12% CRIT Rate while 2 or fewer enemies are on the field', () => {
    const two = pair('1220', '21003', [], 2);
    const three = pair('1220', '21003', [], 3);
    expect((two.withCone.ctx.stats(0).CR ?? 0) - (two.base.ctx.stats(0).CR ?? 0)).toBeCloseTo(0.12, 9);
    expect((three.withCone.ctx.stats(0).CR ?? 0) - (three.base.ctx.stats(0).CR ?? 0)).toBeCloseTo(0, 9);
  });

  it('21004 記憶中的模樣: an attack restores 4 Energy once per turn', () => {
    const b = sim([{ characterId: '1313', technique: false, lightConeId: '21004' }]);
    const e = foe(b);
    b.st.units[0].energy = 0;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[0].energy).toBeCloseTo(4, 6);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[0].energy).toBeCloseTo(4, 6);
  });

  it('21005 鼴鼠黨歡迎你: each Basic/Skill/Ultimate attack adds an ATK +12% stack', () => {
    const b = sim([{ characterId: '1205', technique: false, lightConeId: '21005' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e] });
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'ult', targets: [e] });
    expect(b.ctx.status(0, 'lc:21005:naughty')?.stacks).toBe(3);
    expect(b.ctx.status(0, 'lc:21005:naughty')?.stats?.ATK_P).toBeCloseTo(0.12, 9);
  });

  it('21006 「我」的誕生: follow-up DMG +24%, +24% more against enemies at 50% HP or below', () => {
    const { withCone, base } = pair('1013', '21006');
    const e = foe(withCone);
    const eb = foe(base);
    const fA = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const fB = base.ctx.hit(0, eb, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(fA - fB).toBeCloseTo(0.24, 9);
    base.st.units[eb].hp = base.st.units[eb].maxHp * 0.4;
    withCone.st.units[e].hp = withCone.st.units[e].maxHp * 0.4;
    const f2A = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const f2B = base.ctx.hit(0, eb, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(f2A - f2B).toBeCloseTo(0.48, 9);
  });

  it('21012 秘密誓心: +20% DMG, +20% more vs enemies whose HP% is at least the wearer\'s', () => {
    const { withCone, base } = pair('1205', '21012');
    const e = foe(withCone);
    const eb = foe(base);
    const hA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const hB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    // Both at 100%? Blade starts at full HP, enemy at full HP → condition holds.
    expect(hA - hB).toBeCloseTo(0.4, 9);
    // Wearer at full HP and enemy at 10% → only the base +20%.
    base.st.units[eb].hp = base.st.units[eb].maxHp * 0.1;
    withCone.st.units[e].hp = withCone.st.units[e].maxHp * 0.1;
    const lA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const lB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(lA - lB).toBeCloseTo(0.2, 9);
  });

  it('21013 別讓世界靜下來: battle start +20 Energy and Ultimate DMG +32%', () => {
    const { withCone, base } = pair('1013', '21013');
    expect(withCone.st.units[0].energy - base.st.units[0].energy).toBeCloseTo(20, 6);
    const e = foe(withCone);
    const eb = foe(base);
    const uA = withCone.ctx.hit(0, e, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const uB = base.ctx.hit(0, eb, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(uA - uB).toBeCloseTo(0.32, 9);
  });

  it('21016 宇宙市場趨勢: being attacked burns the attacker for 2 turns (DoT = 40% of DEF)', () => {
    const b = sim([{ characterId: '1208', technique: false, lightConeId: '21016' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: e, kind: 'basic', targets: [0] });
    const burn = b.ctx.status(e, 'lc:21016:burn');
    expect(burn?.kind).toBe('dot');
    expect(burn?.dot?.element).toBe('Fire');
    expect(burn?.dot?.scaling?.DEF).toBeCloseTo(0.4, 9);
  });

  it('21017 按個追蹤吧！: Basic/Skill +24% DMG, +24% more with full Energy', () => {
    const { withCone, base } = pair('1220', '21017');
    const e = foe(withCone);
    const eb = foe(base);
    expect((withCone.ctx.stats(0).ATK ?? 0) - (base.ctx.stats(0).ATK ?? 0)).toBeGreaterThan(0);
    const dA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dB = base.ctx.hit(0, eb, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dA - dB).toBeCloseTo(0.24, 9);
    withCone.st.units[0].energy = withCone.defs[0].maxEnergy;
    const fA = withCone.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(fA - dB).toBeCloseTo(0.48, 9);
  });

  it('21019 在藍天下 / 21020 天才們的休憩: defeating an enemy grants CR / CD for 3 turns', () => {
    const a = sim([{ characterId: '1205', technique: false, lightConeId: '21019' }]);
    const ea = foe(a);
    a.ctx.emit({ type: 'unitDown', unit: ea, source: 0 });
    expect(a.ctx.status(0, 'lc:21019:cr')?.stats?.CR).toBeCloseTo(0.12, 9);
    expect(a.ctx.status(0, 'lc:21019:cr')?.remaining).toBe(3);
    const c = sim([{ characterId: '1013', technique: false, lightConeId: '21020' }]);
    const ec = foe(c);
    c.ctx.emit({ type: 'unitDown', unit: ec, source: 0 });
    expect(c.ctx.status(0, 'lc:21020:cd')?.stats?.CD).toBeCloseTo(0.24, 9);
  });

  it('21021 等價交換: at turn start one random ally below 50% Energy restores 8 Energy', () => {
    const b = sim([
      { characterId: '1203', technique: false, lightConeId: '21021' },
      { characterId: '1102', technique: false },
    ]);
    b.st.units[1].energy = 10; // 10/120 < 50%
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.st.units[1].energy).toBeCloseTo(18, 6);
  });

  it('21022 延長記號: +16% DMG against enemies in Shock or Wind Shear (DoT hits too)', () => {
    const { withCone, base } = pair('1225', '21022');
    const e = foe(withCone);
    const eb = foe(base);
    const noDotA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const noDotB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(noDotA - noDotB).toBeCloseTo(0, 9);
    withCone.ctx.apply(e, { id: 'test:wind', name: '風化', kind: 'dot', dot: { element: 'Wind', scaling: { ATK: 0.1 } }, turns: 2 }, 0);
    const dotA = withCone.ctx.hit(0, e, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dotB = base.ctx.hit(0, eb, { element: 'Fire', kind: 'dot', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dotA - dotB).toBeCloseTo(0.16, 9);
  });

  it('21023 我們是地火: battle start reduces team DMG taken by 8% for 5 turns and heals 30% of lost HP', () => {
    const b = sim([
      { characterId: '1208', technique: false, lightConeId: '21023' },
      { characterId: '1102', technique: false },
    ]);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    b.st.units[1].hp = b.st.units[1].maxHp * 0.5;
    const miss0 = b.st.units[0].maxHp - b.st.units[0].hp;
    const miss1 = b.st.units[1].maxHp - b.st.units[1].hp;
    b.ctx.emit({ type: 'battleStart' });
    expect(b.ctx.status(0, 'lc:21023:guard')?.stats?.DMG_REDUCTION).toBeCloseTo(0.08, 9);
    expect(b.ctx.status(1, 'lc:21023:guard')?.remaining).toBe(5);
    expect(b.st.units[0].hp - (b.st.units[0].maxHp - miss0)).toBeGreaterThan(miss0 * 0.2);
    expect(b.st.units[1].hp - (b.st.units[1].maxHp - miss1)).toBeGreaterThan(miss1 * 0.2);
  });
});
