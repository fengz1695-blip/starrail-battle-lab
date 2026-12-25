import { describe, expect, it } from 'vitest';
import { createBattle, type Battle, type UnitDef } from '../../engine/src/index.ts';
import { getLightCone } from '../../data/src/index.ts';
import { createSimulation, lightConeModules, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team'], enemies = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemies }, () => enemy) }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const pair = (charId: string, lcId: string, extra: SimConfig['team'] = []) => ({
  withCone: sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra]),
  base: sim([{ characterId: charId, technique: false }, ...extra]),
});
const hitDiff = (a: Battle, b: Battle, sourceA: number, sourceB: number, spec: Parameters<Battle['ctx']['hit']>[2]): number => {
  const ra = a.ctx.hit(sourceA, foe(a), spec)[0].breakdown;
  const rb = b.ctx.hit(sourceB, foe(b), spec)[0].breakdown;
  return ra.dmgBoost - rb.dmgBoost;
};

/** Minimal battle for Remembrance/memosprite cones: wearer + ally + optional memosprite + enemy. */
function memBattle(lcId: string | null, wearerKey = '8007:0', withMemo = false): { b: Battle; memo: number } {
  const lc = lcId ? getLightCone(lcId) : undefined;
  const wearer: UnitDef = {
    key: wearerKey,
    name: 'wearer',
    side: 'ally',
    order: 0,
    element: 'Ice',
    level: 80,
    base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 },
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 120,
    kit: { id: 'simple', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
    ...(lc ? { modules: lightConeModules(lc, 1) } : {}),
  };
  const ally: UnitDef = {
    key: 'ally:1',
    name: 'ally',
    side: 'ally',
    order: 1,
    element: 'Fire',
    level: 80,
    base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 },
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 120,
    kit: { id: 'simple2', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
  };
  const defs: UnitDef[] = [wearer, ally];
  if (withMemo) {
    defs.push({
      key: 'memo:2',
      name: 'memo',
      side: 'ally',
      order: 2,
      element: 'Ice',
      level: 80,
      base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 },
      trace: { CR: 0.05, CD: 0.5 },
      equipment: {},
      maxEnergy: 0,
      kit: { id: 'memo-kit', abilities: { basic: { id: 'basic', kind: 'fua', use: () => {} } } },
      memosprite: true,
      master: 0,
    });
  }
  defs.push({
    key: 'foe',
    name: 'foe',
    side: 'enemy',
    order: 9,
    element: 'Fire',
    level: 80,
    base: { HP: 1e9, ATK: 100, DEF: 800, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: { id: 'foe', abilities: {} },
    enemy: { maxToughness: 100, weaknesses: ['Fire'] },
  });
  const b = createBattle(defs, { log: false, startSp: 3, startEnergyRatio: 0 });
  if (withMemo) b.ctx.summonMemosprite(2);
  return { b, memo: withMemo ? 2 : -1 };
}

describe('4-star conditional light cones (batch 10)', () => {
  it('21036 美夢小鎮大冒險: latest Basic/Skill/Ultimate boosts allies\' matching-type DMG', () => {
    const p = pair('1313', '21036', [{ characterId: '1102', technique: false }]);
    const ea = foe(p.withCone);
    p.withCone.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [ea] });
    // Seele (index 1) deals +12% on Skill, not on Basic.
    expect(hitDiff(p.withCone, p.base, 1, 1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })).toBeCloseTo(0.12, 9);
    expect(hitDiff(p.withCone, p.base, 1, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
  });

  it('21050 勝利只在朝夕間 / 21054 故事的下一頁 / 21051 天才們的問候 / 21057 花兒不會忘記: memosprite-driven buffs', () => {
    const { b, memo } = memBattle('21050', '8007:0', true);
    b.ctx.emit({ type: 'memospriteSkill', unit: memo, master: 0, targets: [0], allyTargeted: true });
    expect(b.ctx.status(1, 'lc:21050:dmg')?.stats?.DMG_P).toBeCloseTo(0.08, 9);
    const c = memBattle('21054', '8007:0', true);
    c.b.ctx.attack(c.memo, foe(c.b), { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }, 'fua');
    expect(c.b.ctx.status(0, 'lc:21054:ohb')?.stats?.OHB).toBeCloseTo(0.12, 9);
    expect(c.b.ctx.status(c.memo, 'lc:21054:ohb')?.stats?.OHB).toBeCloseTo(0.12, 9);
    const d = memBattle('21051', '8007:0', true);
    const ed = foe(d.b);
    d.b.ctx.emit({ type: 'ult', unit: 0, targets: [ed] });
    expect(d.b.ctx.status(0, 'lc:21051:buff')).toBeDefined();
    const base = memBattle(null, '8007:0', true);
    const hitA = d.b.ctx.hit(0, ed, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const hitB = base.b.ctx.hit(0, foe(base.b), { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(hitA - hitB).toBeCloseTo(0.2, 9);
    const e = memBattle('21057', '8007:0', true);
    const eb = memBattle(null, '8007:0', true);
    const memA = e.b.ctx.hit(e.memo, foe(e.b), { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    const memB = eb.b.ctx.hit(eb.memo, foe(eb.b), { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(memA - memB).toBeCloseTo(0.24, 9);
  });

  it('21052 多流汗，少流淚: +24% DMG for wearer and memosprite while a memosprite is on the field', () => {
    const withMemo = memBattle('21052', '8007:0', true);
    const noMemo = memBattle('21052', '8007:0', false);
    const base = memBattle(null, '8007:0', true);
    const a = withMemo.b.ctx.hit(0, foe(withMemo.b), { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const b0 = base.b.ctx.hit(0, foe(base.b), { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(a - b0).toBeCloseTo(0.24, 9);
    const n = noMemo.b.ctx.hit(0, foe(noMemo.b), { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(n - b0).toBeCloseTo(0, 9);
  });

  it('21053 願旅途永遠坦然 / 21055 直到明天的明天: shielded allies +12% DMG; allies at ≥50% HP +12% DMG', () => {
    const p = pair('1208', '21053', [{ characterId: '1102', technique: false }]);
    expect(hitDiff(p.withCone, p.base, 1, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    p.withCone.ctx.addShield(1, { id: 'test:shield', name: 'sh', amount: 1000, turns: 2, source: 0 });
    p.base.ctx.addShield(1, { id: 'test:shield', name: 'sh', amount: 1000, turns: 2, source: 0 });
    expect(hitDiff(p.withCone, p.base, 1, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.12, 9);
    const q = pair('1203', '21055', [{ characterId: '1102', technique: false }]);
    expect(hitDiff(q.withCone, q.base, 1, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.12, 9);
    q.withCone.st.units[1].hp = q.withCone.st.units[1].maxHp * 0.4;
    q.base.st.units[1].hp = q.base.st.units[1].maxHp * 0.4;
    expect(hitDiff(q.withCone, q.base, 1, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
  });

  it('22005 永遠的迷境飯 / 22007 未來有我們一起 / 22008 向著地平線的終點: Skill ATK stacks, Ult ELATION, FUA CD stacks', () => {
    const a = sim([{ characterId: '1313', technique: false, lightConeId: '22005' }]);
    const ea = foe(a);
    a.ctx.emit({ type: 'skill', unit: 0, targets: [] });
    a.ctx.emit({ type: 'skill', unit: 0, targets: [] });
    expect(a.ctx.status(0, 'lc:22005:atk')?.stacks).toBe(2);
    expect(a.ctx.status(0, 'lc:22005:atk')?.stats?.ATK_P).toBeCloseTo(0.08, 9);
    const g = sim([{ characterId: '8009', technique: false, lightConeId: '22007' }, { characterId: '1102', technique: false }]);
    g.ctx.emit({ type: 'ult', unit: 0, targets: [foe(g)] });
    expect(g.ctx.status(1, 'lc:22007:el')?.stats?.ELATION).toBeCloseTo(0.08, 9);
    const h = sim([{ characterId: '1220', technique: false, lightConeId: '22008' }]);
    const eh = foe(h);
    for (let i = 0; i < 3; i++) h.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'fua', targets: [eh] });
    expect(h.ctx.status(0, 'lc:22008:cd')?.stacks).toBe(3);
    expect(h.ctx.status(0, 'lc:22008:cd')?.stats?.CD).toBeCloseTo(0.03, 9);
    void ea;
  });

  it('22006 飛向粉紅色的明天: Trailblazer Remembrance wearer grants the team +8% DMG; other wearers do not', () => {
    const tb = memBattle('22006', '8007:0');
    expect(tb.b.ctx.status(1, 'lc:22006:dmg')?.stats?.DMG_P).toBeCloseTo(0.08, 9);
    const other = memBattle('22006', '9999:0');
    expect(other.b.ctx.status(1, 'lc:22006:dmg')).toBeUndefined();
  });

  it('22009 在世界盡頭相會吧！: CRIT DMG +6% per Elation character in the team', () => {
    const p = pair('8009', '22009', [{ characterId: '8010', technique: false }]);
    // Two Elation characters (8009 + 8010) → +12% CRIT DMG.
    const a = p.withCone.ctx.stats(0).CD ?? 0;
    const b = p.base.ctx.stats(0).CD ?? 0;
    expect(a - b).toBeCloseTo(0.12, 9);
  });
});
