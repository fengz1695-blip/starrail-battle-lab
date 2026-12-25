import { describe, expect, it } from 'vitest';
import { createBattle, type Battle, type UnitDef } from '../../engine/src/index.ts';
import { getLightCone } from '../../data/src/index.ts';
import { createSimulation, lightConeModules, type SimConfig } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };
const sim = (team: SimConfig['team']) => createSimulation({ team, enemies: [enemy] }, { log: false, startSp: 3, startEnergyRatio: 0 });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const cone = (charId: string, lcId: string, extra: SimConfig['team'] = []) => sim([{ characterId: charId, technique: false, lightConeId: lcId, superimposition: 1 }, ...extra]);
const base = (charId: string, extra: SimConfig['team'] = []) => sim([{ characterId: charId, technique: false }, ...extra]);
const hit = (b: Battle, src: number, spec: Parameters<Battle['ctx']['hit']>[2]) => b.ctx.hit(src, foe(b), spec)[0].breakdown;
const dmgDiff = (charId: string, lcId: string, spec: Parameters<Battle['ctx']['hit']>[2], extra: SimConfig['team'] = []): number => hit(cone(charId, lcId, extra), 0, spec).dmgBoost - hit(base(charId, extra), 0, spec).dmgBoost;

/** Minimal battle for Remembrance cones (wearer + ally + memosprite + enemy). */
function memBattle(lcId: string): { b: Battle; memo: number } {
  const simple = (key: string, order: number, over: Partial<UnitDef> = {}): UnitDef => ({
    key, name: key, side: 'ally', order, element: 'Ice', level: 80,
    base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 }, trace: { CR: 0.05, CD: 0.5 }, equipment: {}, maxEnergy: 120,
    kit: { id: `k-${key}`, abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
    ...over,
  });
  const defs: UnitDef[] = [
    simple('8007:0', 0, { modules: lightConeModules(getLightCone(lcId)!, 1) }),
    simple('ally:1', 1),
    simple('memo:2', 2, { memosprite: true, master: 0, maxEnergy: 0 }),
    { key: 'foe', name: 'foe', side: 'enemy', order: 9, element: 'Fire', level: 80, base: { HP: 1e9, ATK: 100, DEF: 800, SPD: 100 }, trace: {}, equipment: {}, maxEnergy: 0, kit: { id: 'foe', abilities: {} }, enemy: { maxToughness: 100, weaknesses: ['Fire'] } },
  ];
  const b = createBattle(defs, { log: false, startSp: 3, startEnergyRatio: 0 });
  return { b, memo: 2 };
}

describe('light cones (batch 11: 3-star + 5-star)', () => {
  it('20000/20004/20005/20008/20019: battle-start buffs (CR, EHR, team ATK, team Energy, team SPD)', () => {
    const a = cone('1220', '20000');
    expect(a.ctx.status(0, 'lc:20000:cr')?.stats?.CR).toBeCloseTo(0.12, 9);
    expect(a.ctx.status(0, 'lc:20000:cr')?.remaining).toBe(3);
    const d = cone('1225', '20004');
    expect(d.ctx.status(0, 'lc:20004:ehr')?.stats?.EHR).toBeCloseTo(0.2, 9);
    const e = cone('1313', '20005', [{ characterId: '1102', technique: false }]);
    expect(e.ctx.status(1, 'lc:20005:atk')?.stats?.ATK_P).toBeCloseTo(0.08, 9);
    const h = cone('1203', '20008', [{ characterId: '1102', technique: false }]);
    const hb = base('1203', [{ characterId: '1102', technique: false }]);
    expect(h.st.units[1].energy - hb.st.units[1].energy).toBeCloseTo(6, 6);
    const s = cone('1313', '20019', [{ characterId: '1102', technique: false }]);
    expect(s.ctx.status(1, 'lc:20019:spd')?.stats?.SPD_C).toBeCloseTo(12, 9);
  });

  it('20001/20002/20006/20010/20017: Skill/Ult OHB, Basic/Skill DMG, Ult DMG, Ult heal, break heal', () => {
    const a = cone('1203', '20001');
    a.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    expect(a.ctx.status(0, 'lc:20001:ohb')?.stats?.OHB).toBeCloseTo(0.12, 9);
    a.ctx.emit({ type: 'abilityEnd', unit: 0, ability: 'skill', kind: 'skill', via: 'turn' });
    expect(a.ctx.status(0, 'lc:20001:ohb')).toBeUndefined();
    expect(dmgDiff('1205', '20002', { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0.2, 9);
    expect(dmgDiff('1205', '20002', { element: 'Wind', kind: 'ult', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    expect(dmgDiff('1013', '20006', { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })).toBeCloseTo(0.28, 9);
    const f = cone('1208', '20010');
    f.st.units[0].hp = f.st.units[0].maxHp * 0.5;
    const hp0 = f.st.units[0].hp;
    f.ctx.emit({ type: 'ult', unit: 0, targets: [foe(f)] });
    expect(f.st.units[0].hp).toBeGreaterThan(hp0);
    const g = cone('1208', '20017');
    g.st.units[0].hp = g.st.units[0].maxHp * 0.5;
    const hp1 = g.st.units[0].hp;
    g.ctx.emit({ type: 'break', target: foe(g), source: 0, element: 'Quantum' });
    expect(g.st.units[0].hp).toBeGreaterThan(hp1);
  });

  it('20003/20016: conditional DEF / CRIT Rate below the HP threshold', () => {
    const f = cone('1208', '20003');
    const fb = base('1208');
    // The light cone also adds base DEF, so compare the wearer's own DEF at high vs low HP.
    const traceP = (fb.ctx.stats(0).DEF ?? 0) / (fb.defs[0].base.DEF ?? 1) - 1;
    const defHigh = f.ctx.stats(0).DEF ?? 0;
    f.st.units[0].hp = f.st.units[0].maxHp * 0.4;
    f.ctx.touch(0);
    const defLow = f.ctx.stats(0).DEF ?? 0;
    expect(defLow / defHigh).toBeCloseTo((1 + traceP + 0.32) / (1 + traceP + 0.16), 6);
    const b = cone('1205', '20016');
    const crHigh = b.ctx.stats(0).CR ?? 0;
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    b.ctx.touch(0);
    expect((b.ctx.stats(0).CR ?? 0) - crHigh).toBeCloseTo(0.12, 9);
  });

  it('20007/20014/20020: kill and Ultimate buffs (ATK, SPD)', () => {
    const a = cone('1220', '20007');
    a.ctx.emit({ type: 'unitDown', unit: foe(a), source: 0 });
    expect(a.ctx.status(0, 'lc:20007:atk')?.stats?.ATK_P).toBeCloseTo(0.24, 9);
    const c = cone('1220', '20014');
    c.ctx.emit({ type: 'unitDown', unit: foe(c), source: 0 });
    expect(c.ctx.status(0, 'lc:20014:spd')?.stats?.SPD_P).toBeCloseTo(0.1, 9);
    const h = cone('1013', '20020');
    h.ctx.emit({ type: 'ult', unit: 0, targets: [foe(h)] });
    expect(h.ctx.status(0, 'lc:20020:atk')?.stats?.ATK_P).toBeCloseTo(0.24, 9);
  });

  it('20009/20011: DMG vs high-HP enemies and vs slowed enemies', () => {
    const p = { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } } as const;
    expect(dmgDiff('1205', '20009', p)).toBeCloseTo(0.2, 9);
    const b = cone('1205', '20009');
    const e = foe(b);
    b.st.units[e].hp = b.st.units[e].maxHp * 0.3;
    expect(hit(b, 0, p).dmgBoost - hit(base('1205'), 0, p).dmgBoost).toBeCloseTo(0, 9);
    expect(dmgDiff('1225', '20011', { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })).toBeCloseTo(0, 9);
    const n = cone('1225', '20011');
    n.ctx.apply(foe(n), { id: 'test:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.1 }, turns: 2 }, 0);
    expect(hit(n, 0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } }).dmgBoost - hit(base('1225'), 0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } }).dmgBoost).toBeCloseTo(0.24, 9);
  });

  it('20012/20013/20015: Energy after attacking/being attacked (once per turn), after Skill (once per turn), advance after Basic', () => {
    const h = cone('1313', '20012');
    const eh = foe(h);
    h.st.units[0].energy = 0;
    h.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [eh] });
    expect(h.st.units[0].energy).toBeCloseTo(4, 6);
    h.ctx.emit({ type: 'afterAttack', unit: eh, kind: 'basic', targets: [0] });
    expect(h.st.units[0].energy).toBeCloseTo(4, 6);
    h.st.turnSeq += 1;
    h.ctx.emit({ type: 'afterAttack', unit: eh, kind: 'basic', targets: [0] });
    expect(h.st.units[0].energy).toBeCloseTo(8, 6);
    const e = cone('1013', '20013');
    e.st.units[0].energy = 0;
    e.ctx.emit({ type: 'skill', unit: 0, targets: [foe(e)] });
    e.ctx.emit({ type: 'skill', unit: 0, targets: [foe(e)] });
    expect(e.st.units[0].energy).toBeCloseTo(8, 6);
    const l = cone('1203', '20015');
    const av0 = l.st.units[0].av;
    const spd = l.ctx.stats(0).SPD ?? 0;
    l.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [foe(l)] });
    expect(av0 - l.st.units[0].av).toBeCloseTo((0.12 * 10000) / spd, 6);
  });

  it('20018: after the Skill the next Basic deals extra damage; 20021/20022: memosprite summon and turn-start buffs', () => {
    const n = cone('1225', '20018');
    const en = foe(n);
    const nb = base('1225');
    n.ctx.emit({ type: 'skill', unit: 0, targets: [en] });
    const hpA = n.st.units[en].hp;
    const hpB = nb.st.units[foe(nb)].hp;
    n.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [en] });
    nb.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [foe(nb)] });
    void hpB;
    expect(hpA - n.st.units[en].hp).toBeGreaterThan(0);
    expect(n.st.units[en].hp).toBeLessThan(nb.st.units[foe(nb)].hp);
    const { b, memo } = memBattle('20021');
    const sp0 = b.st.sp;
    const en0 = b.st.units[0].energy;
    b.ctx.summonMemosprite(memo);
    expect(b.st.sp).toBe(sp0 + 1);
    expect(b.st.units[0].energy - en0).toBeCloseTo(12, 6);
    const c = memBattle('20022');
    c.b.ctx.summonMemosprite(c.memo);
    c.b.ctx.emit({ type: 'turnStart', unit: c.memo, extra: false });
    expect(c.b.ctx.status(0, 'lc:20022:nostalgia')?.stacks).toBe(1);
    expect(c.b.ctx.status(c.memo, 'lc:20022:nostalgia')?.stacks).toBe(1);
    c.b.ctx.emit({ type: 'memospriteDisappear', unit: c.memo, master: 0 });
    expect(c.b.ctx.status(0, 'lc:20022:nostalgia')).toBeUndefined();
  });

  it('20023/20024: ELATION during Aha Instant; CD with 10+ Punchlines', () => {
    const a = cone('8009', '20023');
    a.ctx.emit({ type: 'ahaInstantStart', punchlines: 10, extra: false });
    expect(a.ctx.status(0, 'lc:20023:el')?.stats?.ELATION).toBeCloseTo(0.16, 9);
    a.ctx.emit({ type: 'ahaInstantEnd', punchlines: 10, extra: false });
    expect(a.ctx.status(0, 'lc:20023:el')).toBeUndefined();
    const p = cone('8009', '20024');
    const pb = base('8009');
    expect((p.ctx.stats(0).CD ?? 0) - (pb.ctx.stats(0).CD ?? 0)).toBeCloseTo(0, 9);
    p.st.punchlines = 10;
    p.ctx.touch(0);
    expect((p.ctx.stats(0).CD ?? 0) - (pb.ctx.stats(0).CD ?? 0)).toBeCloseTo(0.2, 9);
  });

  it('23021 遊戲塵寰: 假面 buffs teammates; 4 SP restored re-grants 假面 for 4 turns', () => {
    const b = cone('1313', '23021', [{ characterId: '1102', technique: false }]);
    expect(b.ctx.status(0, 'lc:23021:mask')?.remaining).toBe(3);
    expect(b.ctx.status(1, 'lc:23021:ally')?.stats?.CR).toBeCloseTo(0.1, 9);
    for (let i = 0; i < 4; i++) b.ctx.emit({ type: 'sp', delta: 1, unit: 0 });
    expect(b.ctx.status(0, 'lc:23021:mask')?.remaining).toBe(4);
  });

  it('23028 偏偏希望無價 / 23030 落日時起舞 / 23048 金血銘刻的時代: DEF ignore window, 火舞 FUA DMG, Ult SP + ally Skill DMG', () => {
    const h = cone('1013', '23028');
    const hb = base('1013');
    const igA = 1 - (1000 / hit(h, 0, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }).defMulti - 1000) / (h.ctx.stats(foe(h)).DEF ?? 1);
    const igB = 1 - (1000 / hit(hb, 0, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } }).defMulti - 1000) / (hb.ctx.stats(foe(hb)).DEF ?? 1);
    expect(igA - igB).toBeCloseTo(0.2, 6);
    const d = cone('1205', '23030');
    d.ctx.emit({ type: 'ult', unit: 0, targets: [foe(d)] });
    expect(d.ctx.status(0, 'lc:23030:fire')?.stacks).toBe(1);
    expect(hit(d, 0, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }).dmgBoost - hit(base('1205'), 0, { element: 'Wind', kind: 'fua', scaling: { ATK: 1 } }).dmgBoost).toBeCloseTo(0.36, 9);
    const s = cone('1313', '23048', [{ characterId: '1102', technique: false }]);
    const sb = base('1313', [{ characterId: '1102', technique: false }]);
    const sp0 = s.st.sp;
    s.ctx.emit({ type: 'ult', unit: 0, targets: [foe(s)] });
    expect(s.st.sp).toBe(sp0 + 1);
    s.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    expect(s.ctx.status(1, 'lc:23048:skill')).toBeDefined();
    const spec = { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } } as const;
    expect(hit(s, 1, spec).dmgBoost - hit(sb, 1, spec).dmgBoost).toBeCloseTo(0.54, 9);
  });
});
