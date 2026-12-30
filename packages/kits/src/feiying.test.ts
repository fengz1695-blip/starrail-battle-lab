import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { addCertifiedBanger, certifiedBangerOf, invokeElationSkill } from './elation.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const feiying = (over: Record<string, unknown> = {}) => ({ characterId: '1505', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const yaoguang = { characterId: '1502', technique: false };
const aha = (over: Record<string, unknown> = {}) => ({ characterId: '1511', technique: false, ...over });
const make = (team: SimConfig['team'] = [feiying(), seele], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = {
  energyAcc: number;
  foxyBusy: boolean;
  ultCount: number;
  overflowEnergy: number;
  refunding: boolean;
  ascendBoost: boolean;
  bangerAcc: number;
  teamBanger: Record<string, number>;
  syncing: boolean;
  started: boolean;
};
const st = (b: Battle, i = 0): St => b.st.units[i].mods[0] as St;
/** Elation DMG base: 2 × breakBase(80) × scaling × (1 + ELATION) × (1 + MERRYMAKE) × (1 + 5P/(P + 240)). */
const elation = (b: Battle, scaling: number, el: number, pl = 0, merry = 0): number => (b.rules.elationBase?.(80) ?? 2 * b.rules.breakBase(80)) * scaling * (1 + el) * (1 + merry) * (1 + (5 * pl) / (pl + 240));

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function castUlt(b: Battle, unit = 0): void {
  b.st.units[unit].energy = 480;
  advance(b, { ults: () => [{ unit, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Evanescia (1505)', () => {
  it('Basic: 100% ATK (Lv6) Physical, 20 Energy, +1 SP; Talent sets 歡愉度 = 20% CRIT DMG and syncs Energy ↔ 好活當賞 (100 cap per gain); A1 CR +30%', () => {
    const b = make([feiying(), seele], 1);
    const f = f0(b);
    expect(b.defs[0].maxEnergy).toBe(480);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.187 + 0.3, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5, 9);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.18 + 0.5 * 0.2, 9); // trace 18% + 20% of CRIT DMG
    const atk = b.ctx.stats(0).ATK!;
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(hitsSince(b, mark, '課業•突擊檢查')[0].data.base).toBeCloseTo(atk * 1.0, 3);
    expect(b.st.sp).toBe(4);
    // 20 Energy → +20 好活當賞 (no bounce back).
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20);
    expect(st(b).energyAcc).toBeCloseTo(20, 6);
    // Energy → 好活當賞: one gain converts at most 100.
    const c = make([feiying(), seele], 1);
    c.ctx.restoreEnergy(0, 100, 'test');
    expect(certifiedBangerOf(c.ctx, 0)).toBe(100);
    expect(c.st.units[0].energy).toBeCloseTo(100, 6);
    expect(st(c).energyAcc).toBeCloseTo(100, 6);
    // 好活當賞 → Energy: one gain converts at most 100.
    const d = make([feiying(), seele], 1);
    addCertifiedBanger(d.ctx, 0, 150, 0);
    expect(certifiedBangerOf(d.ctx, 0)).toBe(150);
    expect(d.st.units[0].energy).toBeCloseTo(100, 6);
    expect(st(d).energyAcc).toBeCloseTo(100, 6);
  });

  it('Talent 240-accumulation: 狐狸老師 follow-up (100% ATK Lv10 AoE, VULN +12% 3 turns, 25% Elation while holding 好活當賞, 10 Energy back)', () => {
    const b = make([feiying(), seele], 2);
    const atk = b.ctx.stats(0).ATK!;
    st(b).energyAcc = 239;
    const mark = b.st.log.length;
    b.ctx.restoreEnergy(0, 1, 'test'); // 240th Energy → follow-up
    const fua = hitsSince(b, mark, '狐狸老師');
    expect(fua).toHaveLength(2);
    expect(fua[0].data.base).toBeCloseTo(atk * 1.0, 3);
    const elHits = hitsSince(b, mark, '狐狸老師·歡愉');
    expect(elHits).toHaveLength(2);
    expect(elHits[0].data.base).toBeCloseTo(elation(b, 0.25, 0.28, 1), 3);
    for (const f of b.ctx.enemiesOf(0)) {
      expect(b.ctx.status(f, 'fy:foxyVuln')?.stats?.VULN).toBeCloseTo(0.12, 9);
      expect(b.ctx.status(f, 'fy:foxyVuln')?.remaining).toBe(3);
    }
    // 10 Energy back → +10 好活當賞; the accumulator restarts: 240 − 240 + 10 + 10 (the 1 Energy gain's own 好活當賞 is not re-converted to Energy).
    expect(b.st.units[0].energy).toBeCloseTo(11, 6);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(11);
    expect(st(b).energyAcc).toBeCloseTo(10, 6);
  });

  it('Skill: main 300% + adjacent 150% ATK (Lv10), +10 笑點, 30 Energy, −1 SP; holding 好活當賞 adds 16% Elation to the attacked targets', () => {
    const b = make([feiying(), seele], 3);
    const enemies = b.ctx.enemiesOf(0);
    const mid = enemies[1];
    const atk = b.ctx.stats(0).ATK!;
    addCertifiedBanger(b.ctx, 0, 10, 0); // 好活當賞 10 (+10 Energy)
    const mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [mid] });
    const main = hitsSince(b, mark, '風紀•尺出繚判');
    expect(main).toHaveLength(1);
    expect(main[0].data.base).toBeCloseTo(atk * 3.0, 3);
    const adj = hitsSince(b, mark, '風紀•尺出繚判·相鄰');
    expect(adj).toHaveLength(2);
    expect(adj[0].data.base).toBeCloseTo(atk * 1.5, 3);
    expect(b.st.punchlines).toBe(10);
    expect(b.st.sp).toBe(2);
    // 16% (Lv10 #7) Elation to the 3 attacked targets, counting 10 笑點.
    const el = hitsSince(b, mark, '青春•韶華無限·戰技');
    expect(el).toHaveLength(3);
    expect(el[0].data.base).toBeCloseTo(elation(b, 0.16, 0.28, 10), 3);
    // 30 Energy → +30 好活當賞 (no bounce).
    expect(b.st.units[0].energy).toBeCloseTo(40, 6);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(40);
    expect(st(b).energyAcc).toBeCloseTo(40, 6);
  });

  it('Ultimate (no 好活當賞): AoE 160% ATK + 5 random hits 120% ATK; A1 瞰眾樂 adds +4 (1 enemy) / +2 (2) / +1 (3+) hits', () => {
    const one = make([feiying(), seele], 1);
    const atk1 = one.ctx.stats(0).ATK!;
    one.st.units[0].energy = 480;
    const m1 = one.st.log.length;
    advance(one, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(hitsSince(one, m1, '劍歌•神鬼無赦')).toHaveLength(1);
    expect(hitsSince(one, m1, '劍歌•神鬼無赦')[0].data.base).toBeCloseTo(atk1 * 1.6, 3);
    expect(hitsSince(one, m1, '劍歌•神鬼無赦·彈射')).toHaveLength(9); // 5 + 4
    expect(hitsSince(one, m1, '劍歌•神鬼無赦·彈射')[0].data.base).toBeCloseTo(atk1 * 1.2, 3);
    expect(hitsSince(one, m1, '青春•韶華無限·終結技')).toHaveLength(0);
    // The Ultimate's own 5 Energy becomes 5 好活當賞.
    expect(one.st.units[0].energy).toBeCloseTo(5, 6);
    expect(certifiedBangerOf(one.ctx, 0)).toBe(5);
    const two = make([feiying(), seele], 2);
    castUlt(two);
    expect(hitsSince(two, 0, '劍歌•神鬼無赦·彈射')).toHaveLength(7); // 5 + 2
    const three = make([feiying(), seele], 3);
    castUlt(three);
    expect(hitsSince(three, 0, '劍歌•神鬼無赦·彈射')).toHaveLength(6); // 5 + 1
  });

  it('Ultimate holding 好活當賞: AoE 24% + per random hit 28% (Lv10) Elation, counting at least the 480 max Energy as 笑點', () => {
    const b = make([feiying(), seele], 2);
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 480;
    addCertifiedBanger(b.ctx, 0, 10, 0);
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(hitsSince(b, mark, '劍歌•神鬼無赦')).toHaveLength(2);
    expect(hitsSince(b, mark, '劍歌•神鬼無赦')[0].data.base).toBeCloseTo(atk * 1.6, 3);
    expect(hitsSince(b, mark, '劍歌•神鬼無赦·彈射')).toHaveLength(7);
    const aoe = hitsSince(b, mark, '青春•韶華無限·終結技');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 0.24, 0.28, 480), 3);
    const rand = hitsSince(b, mark, '青春•韶華無限·彈射');
    expect(rand).toHaveLength(7);
    expect(rand[0].data.base).toBeCloseTo(elation(b, 0.28, 0.28, 480), 3);
    // 10 (held) + 5 (the Ultimate's own Energy → 好活當賞).
    expect(certifiedBangerOf(b.ctx, 0)).toBe(15);
  });

  it('Elation Skill 緋色•不樂即斬: 110% (Lv10) Physical Elation AoE, +5 好活當賞 and 5 Energy (both sync into each other once)', () => {
    const b = make([feiying(), seele], 2);
    const mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 300, { inAhaInstant: true, extraAhaTurn: false });
    const hits = hitsSince(b, mark, '緋色•不樂即斬');
    expect(hits).toHaveLength(2);
    expect(hits[0].data.base).toBeCloseTo(elation(b, 1.1, 0.28, 300), 3);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(10); // 5 + 5 (the 5 Energy's conversion)
    expect(b.st.units[0].energy).toBeCloseTo(10, 6);
    expect(st(b).energyAcc).toBeCloseTo(10, 6);
  });

  it('E1: RES PEN +20%, FUA triggers an extra Elation Skill, Elation Skill grants +10 extra 好活當賞', () => {
    const b = make([feiying({ eidolon: 1 }), seele], 1);
    expect(b.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 9);
    st(b).energyAcc = 239;
    const mark = b.st.log.length;
    b.ctx.restoreEnergy(0, 1, 'test');
    expect(hitsSince(b, mark, '狐狸老師')).toHaveLength(1);
    expect(hitsSince(b, mark, '狐狸老師·歡愉')).toHaveLength(1);
    const es = hitsSince(b, mark, '緋色•不樂即斬');
    expect(es).toHaveLength(1);
    expect(es[0].data.base).toBeCloseTo(elation(b, 1.1, 0.28, 11), 3);
    // The Elation Skill's +15 好活當賞 (5 + 10 E1) and 5 Energy, with only the Energy→好活當賞 conversion.
    // Sequence: 1 Energy (→1 好活當賞) → FUA 10 Energy (→+10) → Elation Skill 15 好活當賞 (+15) and 5 Energy (→+5).
    expect(certifiedBangerOf(b.ctx, 0)).toBe(1 + 10 + 15 + 5);
  });

  it('E6: CRIT DMG +36% feeds 歡愉度; Elation DMG 增笑 +15% and +2% per 100 好活當賞 (max 1000); 120 Energy after the 1st and every 4 further Ultimates', () => {
    const b = make([feiying({ eidolon: 6 }), seele], 1);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.36, 9);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.18 + (0.5 + 0.36) * 0.2, 9);
    expect(b.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.15, 9);
    const inst = b.ctx.apply(0, { id: 'elation:banger', name: '絕活共賞', kind: 'buff', maxStacks: 9999 }, 0);
    inst.stacks = 250;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.15 + 0.04, 9);
    inst.stacks = 1500;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.15 + 0.2, 9); // max 1000 counted
    // Energy restore: 1st Ultimate → +120; Ultimates 2–4 → nothing; the 5th → +120.
    const e = make([feiying({ eidolon: 6 }), seele], 1);
    castUlt(e);
    expect(e.st.units[0].energy).toBeCloseTo(125, 6); // 120 + the Ultimate's 5 Energy
    for (let k = 0; k < 3; k++) {
      castUlt(e);
      expect(e.st.units[0].energy).toBeCloseTo(5, 6); // only the Ultimate's own 5 Energy
    }
    expect(st(e).ultCount).toBe(4);
    castUlt(e);
    expect(st(e).ultCount).toBe(5);
    expect(e.st.units[0].energy).toBeGreaterThan(100);
  });

  it('Ascension 歡愉萬相★書中折花: banks overflow Energy (60 / 240), refunds it after the Ultimate without the 好活當賞 conversion; DEF ignore 10% / 24%; 480 絕活共賞 boosts the next Ultimate ×1.75 / ×2.5', () => {
    const faces = (b: Battle, unit: number, eidolon = 0): void => {
      b.ctx.apply(unit, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, unit);
      void eidolon;
    };
    const b = make([feiying(), aha()], 1);
    faces(b, 1);
    b.st.units[0].energy = 480;
    b.ctx.restoreEnergy(0, 100, 'test'); // at full Energy → banked
    expect(st(b).overflowEnergy).toBe(60);
    const mark = b.st.log.length;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(r.kind).toBe('ult');
    expect(st(b).overflowEnergy).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(65, 6); // 60 refunded (no 好活當賞) + the Ultimate's 5
    expect(certifiedBangerOf(b.ctx, 0)).toBe(5);
    expect(hitsSince(b, mark, '青春•韶華無限·終結技')).toHaveLength(0); // no 好活當賞 at cast
    // Tier 2 (Aeon ★ Aha E2): cap 240.
    const b2 = make([feiying(), aha({ eidolon: 2 })], 1);
    faces(b2, 1);
    b2.st.units[0].energy = 480;
    b2.ctx.restoreEnergy(0, 500, 'test');
    expect(st(b2).overflowEnergy).toBe(240);
    // DEF ignore: 10% (tier 1) / 15% (E4) / 24% (tier 2).
    const defMulti = (x: Battle, ignore: number): number => {
      const f = f0(x);
      const lvl = x.defs[0].level; // attacker level
      const def = x.ctx.stats(f).DEF!;
      return (200 + 10 * lvl) / (def * (1 - ignore) + 200 + 10 * lvl);
    };
    const plain = make([feiying(), seele], 1);
    const e4 = make([feiying({ eidolon: 4 }), seele], 1);
    const asc1 = make([feiying(), aha()], 1);
    faces(asc1, 1);
    const asc2 = make([feiying(), aha({ eidolon: 2 })], 1);
    faces(asc2, 1);
    const probe = (x: Battle): number => x.ctx.hit(0, f0(x), { element: 'Physical', kind: 'basic', scaling: { ATK: 1 }, name: 'probe' })[0].breakdown.defMulti;
    expect(probe(plain)).toBeCloseTo(defMulti(plain, 0), 6);
    expect(probe(e4)).toBeCloseTo(defMulti(e4, 0.15), 6); // E4 ignores 15% DEF
    expect(probe(asc1)).toBeCloseTo(defMulti(asc1, 0.1), 6); // tier 1 ignores 10%
    expect(probe(asc2)).toBeCloseTo(defMulti(asc2, 0.24), 6); // tier 2 ignores 24%
    // 480 絕活共賞 → next Ultimate ×1.75 (tier 1).
    const g = make([feiying(), aha()], 1);
    faces(g, 1);
    addCertifiedBanger(g.ctx, 0, 480, 0);
    expect(st(g).ascendBoost).toBe(true);
    g.st.units[0].energy = 480;
    const atk = g.ctx.stats(0).ATK!;
    const markG = g.st.log.length;
    advance(g, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(st(g).ascendBoost).toBe(false);
    expect(hitsSince(g, markG, '劍歌•神鬼無赦')[0].data.base).toBeCloseTo(atk * 1.6 * 1.75, 3);
    const pl = Math.max(0, g.st.punchlines, 480);
    expect(hitsSince(g, markG, '青春•韶華無限·終結技')[0].data.base).toBeCloseTo(elation(g, 0.24 * 1.75, 0.28, pl), 3);
    // Next Ultimate is not boosted: cast again after setting Energy.
    g.st.units[0].energy = 480;
    const markG2 = g.st.log.length;
    advance(g, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(hitsSince(g, markG2, '劍歌•神鬼無赦')[0].data.base).toBeCloseTo(atk * 1.6, 3);
  });

  it('A3 開不敗: when a teammate\'s 好活當賞 ends, 緋英 converts 50% (E2: +100% more); A1 瞰眾樂: earlier-numbered teammates\' gains convert 50% (E2: 75%)', () => {
    const b = make([feiying(), yaoguang], 1);
    addCertifiedBanger(b.ctx, 1, 30, 1);
    expect(st(b).teamBanger['1']).toBe(30);
    b.ctx.removeStatus(1, 'elation:banger');
    b.ctx.gainEnergy(1, 10, 'test'); // any event picks up the snapshot
    expect(certifiedBangerOf(b.ctx, 0)).toBe(15);
    const e2 = make([feiying({ eidolon: 2 }), yaoguang], 1);
    addCertifiedBanger(e2.ctx, 1, 30, 1);
    e2.ctx.removeStatus(1, 'elation:banger');
    e2.ctx.gainEnergy(1, 10, 'test');
    expect(certifiedBangerOf(e2.ctx, 0)).toBe(30);
    // A1: teammate with a smaller Elation Skill actor number (earlier lineup order).
    const c = make([yaoguang, feiying()], 1);
    addCertifiedBanger(c.ctx, 0, 40, 0);
    expect(certifiedBangerOf(c.ctx, 1)).toBe(20);
    const c2 = make([yaoguang, feiying({ eidolon: 2 })], 1);
    addCertifiedBanger(c2.ctx, 0, 40, 0);
    expect(certifiedBangerOf(c2.ctx, 1)).toBe(30);
  });

  it('Technique 落英•散者皆憶: 100% ATK Physical AoE (Toughness 20) and +20 好活當賞 at battle start', () => {
    const b = make([feiying({ technique: true }), seele], 2, { techniques: true });
    const atk = b.ctx.stats(0).ATK!;
    const tech = hitsSince(b, 0, '落英•散者皆憶');
    expect(tech).toHaveLength(2);
    expect(tech[0].data.base).toBeCloseTo(atk * 1.0, 3);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20);
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(st(b).energyAcc).toBeCloseTo(20, 6);
  });

  it('runs a full auto battle with 爻光 and Aeon ★ Aha without errors', () => {
    const b = make([feiying({ technique: true, eidolon: 1 }), yaoguang, aha(), seele], 2, { techniques: true });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 900 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '狐狸老師')).toBe(true);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '緋色•不樂即斬')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 480 Energy gauge and the shared 阿哈 action-bar unit', () => {
    const defs = buildTeamDefs({ team: [feiying(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(480);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1505', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
