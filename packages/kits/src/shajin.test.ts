import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { addCertifiedBanger, certifiedBangerOf, invokeElationSkill } from './elation.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const shajin = (over: Record<string, unknown> = {}) => ({ characterId: '1513', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const yaoguang = { characterId: '1502', technique: false };
const aha = (over: Record<string, unknown> = {}) => ({ characterId: '1511', technique: false, ...over });
const make = (team: SimConfig['team'] = [shajin(), seele], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = {
  heat: number;
  triggered: number[];
  castQueue: number;
  pumping: boolean;
  inCast: number;
  allInArmed: boolean;
  elaCount: number;
  a3Count: number;
  e4Turns: number;
  started: boolean;
};
const st = (b: Battle): St => b.st.units[0].mods[0] as St;
/** Elation DMG base: 2 × breakBase(80) × scaling × (1 + ELATION) × (1 + MERRYMAKE) × (1 + 5P/(P + 240)). */
const elation = (b: Battle, scaling: number, el: number, pl = 0, merry = 0): number => (b.rules.elationBase?.(80) ?? 2 * b.rules.breakBase(80)) * scaling * (1 + el) * (1 + merry) * (1 + (5 * pl) / (pl + 240));

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Aventurine • Waveflair (1513)', () => {
  it('Basic: 100% ATK (Lv6) Quantum, 20 Energy, +1 SP; stats (A3 CRIT DMG +48%); A1 極樂派對: SPD ≥ 140 → 歡愉度 +30% + 1% per SPD over', () => {
    const b = make([shajin(), seele], 1);
    const f = f0(b);
    expect(b.defs[0].maxEnergy).toBe(130);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.187, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.48, 9);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1, 9); // trace 10%; single Elation character → no A2 team aura
    const atk = b.ctx.stats(0).ATK!;
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(hitsSince(b, mark, '激流，正中紅心')[0].data.base).toBeCloseTo(atk * 1.0, 3);
    expect(b.st.sp).toBe(4);
    expect(b.st.units[0].energy).toBe(20);
    const c = make([shajin(), seele], 1);
    c.defs[0].trace = { ...c.defs[0].trace, SPD_F: (c.defs[0].trace.SPD_F ?? 0) + 30 };
    c.ctx.touch(0);
    const spd = c.ctx.stats(0).SPD!;
    expect(spd).toBeGreaterThanOrEqual(140);
    expect(c.ctx.stats(0).ELATION).toBeCloseTo(0.1 + 0.3 + Math.min(200, spd - 140) * 0.01, 9);
  });

  it('Skill: AoE 240% ATK (Lv10) Quantum, +4 笑點, +4 熱意, 30 Energy, −1 SP; 熱意 reaching 10 immediately casts 舉杯！敬熾烈一夏 counting a fixed 20 笑點 and arms 【All in！】 for the next Aha-Instant Elation Skill', () => {
    const b = make([shajin(), seele], 2);
    const atk = b.ctx.stats(0).ATK!;
    let mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(hitsSince(b, mark, '絕殺，熱砂沸騰')).toHaveLength(2);
    expect(hitsSince(b, mark, '絕殺，熱砂沸騰')[0].data.base).toBeCloseTo(atk * 2.4, 3);
    expect(b.st.punchlines).toBe(4);
    expect(st(b).heat).toBe(4);
    expect(b.st.sp).toBe(2);
    expect(b.st.units[0].energy).toBe(30);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).heat).toBe(8);
    expect(hitsSince(b, mark, '舉杯！敬熾烈一夏')).toHaveLength(0);
    // Third Skill: 熱意 12 crosses 10 → immediate 舉杯 (fixed 20 笑點), then arms 【All in！】.
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).heat).toBe(12);
    expect(st(b).triggered).toEqual([10]);
    expect(st(b).allInArmed).toBe(true);
    expect(b.st.sp).toBe(0);
    expect(b.st.punchlines).toBe(12); // 3 × 4 (the 舉杯 cast does not change the shared 笑點)
    const aoe = hitsSince(b, mark, '舉杯！敬熾烈一夏');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 0.6, 0.1, 20), 3);
    const rand = hitsSince(b, mark, '舉杯！敬熾烈一夏·隨機');
    expect(rand).toHaveLength(10);
    expect(rand[0].data.base).toBeCloseTo(elation(b, 0.18, 0.1, 20), 3);
    expect(b.st.units[0].energy).toBe(30 * 3 + 5); // three Skills + the Elation Skill's 5 Energy
    // The next Aha-Instant Elation Skill is 【All in！敬熾烈一夏】: consumes all 熱意 for one extra hit each.
    const pl = b.st.punchlines;
    const mark2 = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 60, { inAhaInstant: true, extraAhaTurn: false });
    const allIn = hitsSince(b, mark2, 'All in！敬熾烈一夏');
    expect(allIn).toHaveLength(2);
    expect(allIn[0].data.base).toBeCloseTo(elation(b, 0.6, 0.1, 60), 3);
    expect(hitsSince(b, mark2, 'All in！敬熾烈一夏·隨機')).toHaveLength(10);
    expect(hitsSince(b, mark2, 'All in！敬熾烈一夏·隨機')[0].data.base).toBeCloseTo(elation(b, 0.18, 0.1, 60), 3);
    const extra = hitsSince(b, mark2, 'All in！敬熾烈一夏·ALL IN');
    expect(extra).toHaveLength(12);
    expect(extra[0].data.base).toBeCloseTo(elation(b, 0.21, 0.1, 60), 3);
    expect(st(b).heat).toBe(0);
    expect(st(b).triggered).toEqual([]);
    expect(st(b).allInArmed).toBe(false);
    expect(b.st.units[0].energy).toBe(95 + 5);
    expect(b.st.punchlines).toBe(pl);
  });

  it('Talent & A2: after a teammate attack +1 熱意, +2 好活當賞, +2 笑點 and 阿哈 SPD +25 (until the next Aha Instant)', () => {
    const b = make([shajin(), seele], 1);
    const f = f0(b);
    const ahaIdx = b.defs.findIndex((d) => d.kit.id === 'aha-instant');
    const mark = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [f] });
    // afterAttack: Talent +1 熱意 +1 笑點; A2 +2 好活當賞 +1 笑點 + 阿哈 SPD +25; abilityEnd A3: +2 熱意.
    expect(st(b).heat).toBe(3);
    expect(b.st.punchlines).toBe(2);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(2);
    expect((b.st.units[ahaIdx].mods[0] as { bonusSpd: number }).bonusSpd).toBe(25);
    expect(b.ctx.stats(ahaIdx).SPD).toBeCloseTo(80 + 25, 9);
    expect(b.st.log.slice(mark).some((l) => l.kind === 'hit')).toBe(true);
    // Holding 好活當賞: no extra Skill elation here (this was 1102's attack).
  });

  it('Talent while holding 好活當賞: Skill adds 40% (Lv10) and Ultimate adds 72% (Lv10) AoE Quantum Elation DMG; Ultimate: 400% ATK AoE, +6 笑點, +8 熱意, SPD +30% 4 turns', () => {
    const b = make([shajin(), seele], 2);
    const f = f0(b);
    const atk = b.ctx.stats(0).ATK!;
    addCertifiedBanger(b.ctx, 0, 10, 0);
    let mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [] });
    const skEl = hitsSince(b, mark, '拋注，聽深淵回響·戰技');
    expect(skEl).toHaveLength(2);
    // P = Certified Banger held by 砂金•戲浪 (10), independent of current 笑點.
    expect(skEl[0].data.base).toBeCloseTo(elation(b, 0.4, 0.1, 10), 3);
    mark = b.st.log.length;
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(hitsSince(b, mark, '勝局，凌越颶浪之上')).toHaveLength(2);
    expect(hitsSince(b, mark, '勝局，凌越颶浪之上')[0].data.base).toBeCloseTo(atk * 4.0, 3);
    expect(b.st.punchlines).toBe(4 + 6);
    const ultEl = hitsSince(b, mark, '拋注，聽深淵回響·終結技');
    expect(ultEl).toHaveLength(2);
    expect(ultEl[0].data.base).toBeCloseTo(elation(b, 0.72, 0.1, 10), 3);
    expect(b.ctx.status(0, 'sj:spd')?.stats?.SPD_P).toBeCloseTo(0.3, 9);
    expect(b.ctx.status(0, 'sj:spd')?.remaining).toBe(4);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(107 * 1.3 + 9, 6); // SPD_P on base SPD + flat trace
    // Skill (+4) + Ultimate (+8) = 12 熱意 crossed 10 → an immediate 舉杯！ cast (+5 Energy).
    expect(st(b).heat).toBe(12);
    expect(hitsSince(b, mark, '舉杯！敬熾烈一夏')).toHaveLength(2);
    expect(b.st.units[0].energy).toBe(10); // Ultimate 5 + Elation Skill 5
    void f;
  });

  it('E1: RES PEN +24% and 熱意 thresholds also at 20 / 30', () => {
    const b = make([shajin({ eidolon: 1 }), seele], 1);
    const f = f0(b);
    expect(b.ctx.stats(0).RES_PEN).toBeCloseTo(0.24, 9);
    st(b).heat = 19;
    st(b).triggered = [10];
    act(b, 1, { ability: 'basic', targets: [f] });
    // 1102's basic: afterAttack +1 → 20 triggers 舉杯; abilityEnd A3 +2 → 22.
    expect(st(b).triggered).toEqual([10, 20]);
    expect(st(b).heat).toBe(22);
    expect(st(b).allInArmed).toBe(true);
    st(b).heat = 29;
    st(b).triggered = [10, 20];
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(st(b).triggered).toEqual([10, 20, 30]);
    expect(st(b).heat).toBe(30); // capped at 30 (no E2)
  });

  it('E2: 熱意 cap 50, thresholds at 40 / 50, and +4 熱意 after casting an Elation Skill', () => {
    const b = make([shajin({ eidolon: 2 }), seele], 1);
    const f = f0(b);
    st(b).heat = 0;
    st(b).triggered = [10, 20, 30];
    invokeElationSkill(b.ctx, 0, 5, { inAhaInstant: true, extraAhaTurn: false });
    expect(st(b).heat).toBe(4); // +4 after the Elation Skill
    st(b).heat = 39;
    act(b, 1, { ability: 'basic', targets: [f] });
    // afterAttack +1 → 40 triggers 舉杯 → E2 +4 → 44; abilityEnd A3 +2 → 46.
    expect(st(b).triggered).toContain(40);
    expect(st(b).heat).toBe(46);
    st(b).heat = 48;
    st(b).triggered = [10, 20, 30, 40];
    act(b, 1, { ability: 'basic', targets: [f] });
    // afterAttack +1 → 49; abilityEnd +2 → capped at 50 → threshold 50 triggers 舉杯 → E2 +4 stays at 50.
    expect(st(b).triggered).toContain(50);
    expect(st(b).heat).toBe(50);
  });

  it('E4: Skill gives all allies 18% DEF ignore for 3 of his turns; A3 舊夢淘金: teammate basic / skill / ult / FUA gives all allies CRIT DMG +48% 3 turns and +2 熱意 (6 times, reset by his Skill)', () => {
    const b = make([shajin({ eidolon: 4 }), seele], 1);
    const f = f0(b);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.ctx.status(0, 'sj:e4')).toBeDefined();
    expect(b.ctx.status(1, 'sj:e4')).toBeDefined();
    expect(st(b).e4Turns).toBe(2); // 3 − 1 (this turn's end)
    const r = b.ctx.hit(1, f, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 }, name: 'probe' });
    const lvl = b.defs[0].level;
    const def = b.ctx.stats(f).DEF!;
    expect(r[0].breakdown.defMulti).toBeCloseTo((200 + 10 * lvl) / (def * (1 - 0.18) + 200 + 10 * lvl), 6);
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(0, 'sj:e4')).toBeDefined();
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(0, 'sj:e4')).toBeUndefined();
    expect(b.ctx.status(1, 'sj:e4')).toBeUndefined();
    // A3: CRIT DMG +48% all allies & +2 熱意 per teammate basic/skill/ult/FUA.
    const c = make([shajin(), seele], 1);
    const cf = f0(c);
    const seeleCd0 = c.ctx.stats(1).CD!;
    act(c, 1, { ability: 'basic', targets: [cf] });
    expect(st(c).a3Count).toBe(1);
    expect(c.ctx.status(1, 'sj:a3')?.stats?.CD).toBeCloseTo(0.48, 9);
    expect(c.ctx.status(0, 'sj:a3')?.stats?.CD).toBeCloseTo(0.48, 9);
    expect(c.ctx.stats(1).CD).toBeCloseTo(seeleCd0 + 0.48, 9);
    expect(c.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.48 + 0.48, 9);
    expect(st(c).heat).toBe(3); // +1 Talent attack, +2 A3
    for (let k = 0; k < 5; k++) act(c, 1, { ability: 'basic', targets: [cf] });
    expect(st(c).a3Count).toBe(6);
    const before = st(c).heat;
    act(c, 1, { ability: 'basic', targets: [cf] });
    expect(st(c).a3Count).toBe(6); // limit reached
    expect(st(c).heat).toBe(before + 1); // only the Talent's +1
    c.st.sp = 3;
    act(c, 0, { ability: 'skill', targets: [] });
    expect(st(c).a3Count).toBe(0); // his Skill resets the trigger count
  });

  it('E6: own Elation DMG 增笑 +25%; after 2 Elation Skills all later ones are 【All in！】, and outside Aha Instant 【All in！】 does not consume 熱意', () => {
    const b = make([shajin({ eidolon: 6 }), seele], 1);
    expect(b.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.25, 9);
    expect(b.ctx.stats(0).RES_PEN).toBeCloseTo(0.24, 9);
    st(b).triggered = [10, 20, 30, 40, 50];
    st(b).heat = 0;
    let mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 10, { inAhaInstant: true, extraAhaTurn: false }); // 1st
    invokeElationSkill(b.ctx, 0, 10, { inAhaInstant: true, extraAhaTurn: false }); // 2nd
    expect(st(b).elaCount).toBe(2);
    expect(hitsSince(b, mark, 'All in！敬熾烈一夏')).toHaveLength(0);
    // E3/E5 → Elation Skill Lv12: 舉杯 66% / 19.8%; E6 MERRYMAKE +25%.
    const cup = hitsSince(b, mark, '舉杯！敬熾烈一夏');
    expect(cup).toHaveLength(2);
    expect(cup[0].data.base).toBeCloseTo(elation(b, 0.66, 0.1, 10, 0.25), 3);
    // 3rd Elation Skill → forced 【All in！】; outside Aha Instant with E6 → 熱意 is not consumed.
    st(b).heat = 5;
    mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 10, { inAhaInstant: false, extraAhaTurn: false });
    const allIn = hitsSince(b, mark, 'All in！敬熾烈一夏');
    expect(allIn).toHaveLength(1);
    expect(allIn[0].data.base).toBeCloseTo(elation(b, 0.66, 0.1, 10, 0.25), 3);
    const extra = hitsSince(b, mark, 'All in！敬熾烈一夏·ALL IN');
    expect(extra).toHaveLength(5);
    expect(extra[0].data.base).toBeCloseTo(elation(b, 0.231, 0.1, 10, 0.25), 3); // Lv12 23.1%
    expect(st(b).heat).toBe(9); // 5 kept + 4 (E2)
    // Inside Aha Instant 【All in！】 consumes all 熱意 (then E2 grants +4).
    st(b).heat = 5;
    mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 10, { inAhaInstant: true, extraAhaTurn: false });
    expect(hitsSince(b, mark, 'All in！敬熾烈一夏·ALL IN')).toHaveLength(5);
    expect(st(b).heat).toBe(4);
    expect(st(b).triggered).toEqual([]); // consumed → thresholds re-armed
  });

  it('A2 縱享驚濤: with another Elation character all allies get 歡愉度 +20% and 砂金 +80% more; ascension 三賭牌局 with 阿哈 only: team SPD +15% / 25% and extra 熱意 / 爽點 on teammate attacks', () => {
    const b = make([shajin(), yaoguang], 1);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1 + 0.2 + 0.8, 9);
    expect(b.ctx.stats(1).ELATION).toBeCloseTo(0.1 + 0.2, 9);
    // Ascension with 阿哈 as the only other Elation-path teammate.
    const t1 = make([shajin(), aha()], 1);
    t1.ctx.apply(1, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, 1);
    t1.ctx.touch(0);
    t1.ctx.touch(1);
    expect(t1.ctx.stats(0).SPD).toBeCloseTo(107 * 1.15 + 9, 6);
    expect(t1.ctx.stats(1).SPD).toBeCloseTo(94 * 1.15 + 5, 6); // 阿哈 base 94 + 5 SPD trace
    const tf = f0(t1);
    act(t1, 1, { ability: 'basic', targets: [tf] });
    // afterAttack: Talent +1 熱意 +1 笑點; A2 +2 好活當賞 +1 笑點; ascension +1 熱意 +1 爽點; then A3 abilityEnd +2 熱意.
    expect(st(t1).heat).toBe(1 + 1 + 2);
    expect(t1.st.punchlines).toBe(1 + 1 + 1);
    expect(certifiedBangerOf(t1.ctx, 0)).toBe(2);
    const t2 = make([shajin(), aha({ eidolon: 2 })], 1);
    t2.ctx.apply(1, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, 1);
    t2.ctx.touch(0);
    t2.ctx.touch(1);
    expect(t2.ctx.stats(0).SPD).toBeCloseTo(107 * 1.25 + 9, 6);
    const tf2 = f0(t2);
    act(t2, 1, { ability: 'basic', targets: [tf2] });
    expect(st(t2).heat).toBe(1 + 2 + 2);
    expect(t2.st.punchlines).toBe(1 + 1 + 2);
  });

  it('Technique 於靜水掀起風浪: 100% ATK Quantum AoE at battle start, +2 熱意 and +20 好活當賞', () => {
    const b = make([shajin({ technique: true }), seele], 2, { techniques: true });
    const atk = b.ctx.stats(0).ATK!;
    const hits = hitsSince(b, 0, '於靜水掀起風浪');
    expect(hits).toHaveLength(2);
    expect(hits[0].data.base).toBeCloseTo(atk * 1.0, 3);
    expect(st(b).heat).toBe(2);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20);
  });

  it('runs a full auto battle with 爻光 and Aeon ★ Aha without errors', () => {
    const b = make([shajin({ technique: true }), yaoguang, aha(), seele], 2, { techniques: true });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 1200 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '絕殺，熱砂沸騰')).toBe(true);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '舉杯！敬熾烈一夏')).toBe(true);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === 'All in！敬熾烈一夏')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 130 Energy gauge and the shared 阿哈 action-bar unit', () => {
    const defs = buildTeamDefs({ team: [shajin(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(130);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1513', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
