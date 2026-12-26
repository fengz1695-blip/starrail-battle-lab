import { describe, expect, it } from 'vitest';
import type { Battle } from '../../engine/src/index.ts';
import { createSimulation, invokeElationSkill, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], enemies = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemies }, () => enemy) }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = []) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra]),
  base: sim([{ characterId: charId, technique: false }, ...extra]),
});
const dmgBoostDiff = (p: ReturnType<typeof pair>, spec: Parameters<Battle['ctx']['hit']>[2]): number => {
  const a = p.withCone.ctx.hit(0, foe(p.withCone), spec)[0].breakdown.dmgBoost;
  const b = p.base.ctx.hit(0, foe(p.base), spec)[0].breakdown.dmgBoost;
  return a - b;
};
const ignoreOf = (b: Battle, e: number, multi: number): number => {
  const def = b.ctx.stats(e).DEF ?? 0;
  if (def <= 0) return 0;
  return 1 - (1000 / multi - 1000) / def;
};

describe('4-star conditional light cones (batch 9)', () => {
  it('21024 春水初生 / 21032 鏤月裁雲之意: SPD+DMG buff disabled by damage and restored later; random team buff replaced each turn without repeating', () => {
    const a = sim([{ characterId: '1220', technique: false, lightConeId: '21024' }]);
    const e = foe(a);
    expect(a.ctx.status(0, 'lc:21024:awake')?.stats?.SPD_P).toBeCloseTo(0.08, 9);
    expect(a.ctx.status(0, 'lc:21024:awake')?.stats?.DMG_P).toBeCloseTo(0.12, 9);
    a.ctx.emit({ type: 'damage', source: e, target: 0, amount: 10, kind: 'basic', element: 'Fire' });
    expect(a.ctx.status(0, 'lc:21024:awake')).toBeUndefined();
    a.st.turnSeq += 1;
    a.ctx.emit({ type: 'turnEnd', unit: 0, extra: false });
    expect(a.ctx.status(0, 'lc:21024:awake')?.stats?.DMG_P).toBeCloseTo(0.12, 9);

    const b = sim([
      { characterId: '1313', technique: false, lightConeId: '21032' },
      { characterId: '1102', technique: false },
    ]);
    const keyOf = () => Object.keys(b.ctx.status(1, 'lc:21032:buff')?.stats ?? {})[0];
    const k0 = keyOf();
    expect(['ATK_P', 'CD', 'ERR']).toContain(k0);
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    const k1 = keyOf();
    expect(['ATK_P', 'CD', 'ERR']).toContain(k1);
    expect(k1).not.toBe(k0);
  });

  it('21035 何物為真: Basic ATK heals the wearer for 2% Max HP + 800', () => {
    const b = sim([{ characterId: '1203', technique: false, lightConeId: '21035' }]);
    const e = foe(b);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    const before = b.st.units[0].hp;
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.st.units[0].hp - before).toBeGreaterThan(800);
  });

  it('21038 在火的遠處: losing 25%+ Max HP at once heals 15% Max HP and grants +25% DMG for 2 turns', () => {
    const b = sim([{ characterId: '1205', technique: false, lightConeId: '21038' }]);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    const before = b.st.units[0].hp;
    b.ctx.emit({ type: 'hpLoss', unit: 0, amount: b.st.units[0].maxHp * 0.3, source: 0, consumed: true });
    expect(b.ctx.status(0, 'lc:21038:dmg')?.stats?.DMG_P).toBeCloseTo(0.25, 9);
    expect(b.st.units[0].hp - before).toBeGreaterThan(b.st.units[0].maxHp * 0.1);
  });

  it('21041 好戲開演 / 21044 無邊曼舞: debuffs stack 戲法 (+6% DMG, max 3); CRIT DMG +24% vs DEF/SPD-reduced enemies', () => {
    const b = sim([{ characterId: '1225', technique: false, lightConeId: '21041' }]);
    const e = foe(b);
    b.ctx.apply(e, { id: 'test:d1', name: 'd1', kind: 'debuff', stats: { VULN: 0.01 }, turns: 2 }, 0);
    b.ctx.apply(e, { id: 'test:d2', name: 'd2', kind: 'debuff', stats: { VULN: 0.01 }, turns: 2 }, 0);
    expect(b.ctx.status(0, 'lc:21041:trick')?.stacks).toBe(2);
    expect(b.ctx.status(0, 'lc:21041:trick')?.stats?.DMG_P).toBeCloseTo(0.06, 9);
    const p = pair('1225', '21044');
    const en = foe(p.withCone);
    const enb = foe(p.base);
    const cdDiff = () => p.withCone.ctx.hit(0, en, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg - p.base.ctx.hit(0, enb, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(cdDiff()).toBeCloseTo(0, 9);
    p.withCone.ctx.apply(en, { id: 'test:defdown', name: '降防', kind: 'debuff', stats: { DEF_P: -0.1 }, turns: 2 }, 0);
    p.base.ctx.apply(enb, { id: 'test:defdown', name: '降防', kind: 'debuff', stats: { DEF_P: -0.1 }, turns: 2 }, 0);
    expect(cdDiff()).toBeCloseTo(0.24, 9);
  });

  it('21045 諧樂靜默之後 / 21046 芳華待灼 / 21047 黑夜如影隨行 / 21048 夢的蒙太奇: Ult SPD, shared-Path CD, Break SPD, broken-target Energy', () => {
    const u = sim([{ characterId: '1013', technique: false, lightConeId: '21045' }]);
    const eu = foe(u);
    u.ctx.emit({ type: 'ult', unit: 0, targets: [eu] });
    expect(u.ctx.status(0, 'lc:21045:spd')?.stats?.SPD_P).toBeCloseTo(0.08, 9);
    const h = sim([
      { characterId: '1313', technique: false, lightConeId: '21046' },
      { characterId: '1306', technique: false },
      { characterId: '1220', technique: false },
    ]);
    // Sunday and Sparkle share the Harmony Path; Feixiao does not.
    expect(h.ctx.status(0, 'lc:21046:cd')?.stats?.CD).toBeCloseTo(0.16, 9);
    expect(h.ctx.status(1, 'lc:21046:cd')?.stats?.CD).toBeCloseTo(0.16, 9);
    expect(h.ctx.status(2, 'lc:21046:cd')).toBeUndefined();
    const d = sim([{ characterId: '1203', technique: false, lightConeId: '21048' }]);
    const ed = foe(d);
    d.st.units[ed].broken = true;
    d.st.units[0].energy = 0;
    for (let i = 0; i < 4; i++) d.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [ed] });
    // Max 2 triggers per turn × 3 Energy.
    expect(d.st.units[0].energy).toBeCloseTo(6, 6);
  });

  it('21056 追逐風的時候 / 21058 一行往日的血 / 21060 氤氳麥香的夢 / 21062 於那終點再見: Break DMG team buff, Skill/Ult vs Skill/FUA DMG boosts', () => {
    const t = sim([
      { characterId: '1313', technique: false, lightConeId: '21056' },
      { characterId: '1102', technique: false },
    ]);
    expect(t.ctx.status(1, 'lc:21056:break')?.stats?.BREAK_DMG_BOOST).toBeCloseTo(0.16, 9);
    const p1 = pair('1205', '21058');
    expect(dmgBoostDiff(p1, { element: 'Wind', kind: 'skill', scaling: { ATK: 1 } })).toBeCloseTo(0.24, 9);
    expect(dmgBoostDiff(p1, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    const p2 = pair('1013', '21060');
    expect(dmgBoostDiff(p2, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })).toBeCloseTo(0.24, 9);
    expect(dmgBoostDiff(p2, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })).toBeCloseTo(0.24, 9);
    const p3 = pair('1220', '21062');
    expect(dmgBoostDiff(p3, { element: 'Wind', kind: 'skill', scaling: { ATK: 1 } })).toBeCloseTo(0.24, 9);
    expect(dmgBoostDiff(p3, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } })).toBeCloseTo(0.24, 9);
  });

  it('21061 假日浴場大冒險: attacks apply 10% VULN for 2 turns; 21064/21065/21066 Elation Skill triggers', () => {
    const b = sim([{ characterId: '1225', technique: false, lightConeId: '21061' }]);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.ctx.status(e, 'lc:21061:vuln')?.stats?.VULN).toBeCloseTo(0.1, 9);
    const t = sim([{ characterId: '8009', technique: false, lightConeId: '21064' }]);
    const et = foe(t);
    t.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [et], allyTargeted: false });
    expect(t.ctx.status(et, 'lc:21064:vuln')?.stats?.ELATION_VULN).toBeCloseTo(0.06, 9);
    const g = sim([{ characterId: '8009', technique: false, lightConeId: '21065' }]);
    g.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [], allyTargeted: false });
    g.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [], allyTargeted: false });
    expect(g.ctx.status(0, 'lc:21065:el')?.stacks).toBe(2);
    const p = pair('8009', '21066');
    // Outside an Elation Skill cast, Elation DMG does NOT get the DEF ignore.
    const outWith = p.withCone.ctx.hit(0, foe(p.withCone), { element: 'Lightning', kind: 'elation', elationScaling: 1, punchlines: 0 })[0].breakdown;
    const outBase = p.base.ctx.hit(0, foe(p.base), { element: 'Lightning', kind: 'elation', elationScaling: 1, punchlines: 0 })[0].breakdown;
    expect(ignoreOf(p.withCone, foe(p.withCone), outWith.defMulti) - ignoreOf(p.base, foe(p.base), outBase.defMulti)).toBeCloseTo(0, 6);
    // During `invokeElationSkill`, hits ignore 8% DEF at S1.
    p.withCone.options.log = true;
    p.base.options.log = true;
    invokeElationSkill(p.withCone.ctx, 0, 5, { inAhaInstant: false, extraAhaTurn: false });
    invokeElationSkill(p.base.ctx, 0, 5, { inAhaInstant: false, extraAhaTurn: false });
    const hitWith = p.withCone.st.log.find((l) => l.kind === 'hit')!.data as { defMulti: number };
    const hitBase = p.base.st.log.find((l) => l.kind === 'hit')!.data as { defMulti: number };
    expect(ignoreOf(p.withCone, foe(p.withCone), hitWith.defMulti) - ignoreOf(p.base, foe(p.base), hitBase.defMulti)).toBeCloseTo(0.08, 6);
  });

  it('22001/22002/22003/22004: Skill OHB, Ult DMG, HP-change CD, weakness-count DMG', () => {
    const a = sim([{ characterId: '1203', technique: false, lightConeId: '22001' }]);
    a.ctx.emit({ type: 'skill', unit: 0, targets: [0] });
    expect(a.ctx.status(0, 'lc:22001:ohb')?.stats?.OHB).toBeCloseTo(0.16, 9);
    const b = sim([{ characterId: '1313', technique: false, lightConeId: '22002' }]);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.ctx.status(0, 'lc:22002:dmg')?.stats?.DMG_P).toBeCloseTo(0.18, 9);
    const c = sim([{ characterId: '1205', technique: false, lightConeId: '22003' }]);
    c.ctx.emit({ type: 'hpLoss', unit: 0, amount: 10, source: 0, consumed: true });
    expect(c.ctx.status(0, 'lc:22003:cd')?.stats?.CD).toBeCloseTo(0.18, 9);
    const p = pair('1013', '22004');
    // The test enemy has 3 native Weaknesses → 3 × 4% = 12%.
    expect(dmgBoostDiff(p, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.12, 9);
  });
});
