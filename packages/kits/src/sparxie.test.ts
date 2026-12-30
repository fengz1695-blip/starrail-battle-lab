import { beforeAll, describe, expect, it } from 'vitest';
import type { CharacterData } from '../../data/src/index.ts';
import { advance, type Battle, type Kit, type LogEntry } from '../../engine/src/index.ts';
import { addCertifiedBanger, certifiedBangerOf, createSimulation, KIT_BUILDERS, triggerAhaInstant, type SimConfig } from './index.ts';
import { sparxieKit } from './sparxie.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies: SimConfig['enemies'] = [enemy()]) =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const sparrow = (over: Record<string, unknown> = {}) => ({ characterId: '1501', technique: false, ...over });
const threeEnemies: SimConfig['enemies'] = [{ ...enemy(), count: 3 }];
const ENCORE = '訊號溢出：好戲復刻！';
/** Trace CRIT DMG 5.3% + 8.0% plus the 50% every character has (see `buildAllyUnit`). */
const BASE_CD = 0.633;
/** Minor traces 歡愉度強化 4% + 4% + 6% + 6% + 8%. */
const TRACE_ELATION = 0.28;

interface HitData {
  kind?: string;
  name?: string | null;
  base?: number;
  toughness?: number;
}
const hitData = (l: LogEntry): HitData | undefined => l.data as HitData | undefined;
const hits = (b: Battle, kind: string): LogEntry[] => b.st.log.filter((l) => l.kind === 'hit' && hitData(l)?.kind === kind);
const bounces = (b: Battle): LogEntry[] => hits(b, 'elation').filter((l) => String(hitData(l)?.name).endsWith('·彈射'));
const enemyIdx = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const thrillOf = (b: Battle): number => (b.st.units[0].mods[0] as { thrill: number }).thrill;
/** Make Sparxie (unit 0) the next actor. */
const focus = (b: Battle): void => {
  b.st.units[0].av = 0;
  for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 999;
};
const act = (b: Battle, ability: string, targets: number[]) => advance(b, { ults: () => [], action: () => ({ ability, targets }) });
const ultNow = (b: Battle, targets: number[]) =>
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets }], action: () => { throw new Error('no turn expected'); } });
/** Elation DMG before the ability multiplier: 2 × breakBase(80) × (1 + Elation) × (1 + 5P / (P + 240)). */
const elationUnit = (b: Battle, punchlines: number, elation = TRACE_ELATION): number =>
  (b.rules.elationBase?.(80) ?? 2 * b.rules.breakBase(80)) * (1 + elation) * (1 + (5 * punchlines) / (punchlines + 240));

/** Skill Point events seen by the stand-in allies (proves what the team is told about Skill Point consumption). */
const spEvents: number[] = [];
/** A stand-in for unmodelled characters; `faces` makes it an Aeon ★ Aha holding 【歡愉萬相】 (Path Ascension). */
const standIn = (c: CharacterData, faces = false): Kit => ({
  id: `char:${c.id}`,
  name: c.name,
  abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } },
  on: (event, ctx, self) => {
    if (event.type === 'sp') spEvents.push(event.delta);
    if (faces && event.type === 'battleStart') ctx.apply(self, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff' }, self);
  },
});

beforeAll(() => {
  KIT_BUILDERS['1501'] = sparxieKit;
  // Unmodelled Elation characters (爻光, 真珠, 星神★阿哈) stand in for A4 / E1 / Path Ascension checks only.
  KIT_BUILDERS['1502'] = standIn;
  KIT_BUILDERS['1503'] = standIn;
  KIT_BUILDERS['1511'] = (c) => standIn(c, true);
});

describe('火花 Sparxie (1501)', () => {
  it('adds the Aha Instant countdown; 秘技 流量變現 deals 50% ATK to all enemies and restores 2 Skill Points', () => {
    const plain = make([sparrow()], {}, [{ ...enemy(), count: 2 }]);
    const aha = plain.defs.findIndex((d) => d.kit.id === 'aha-instant');
    expect(aha).toBeGreaterThan(0);
    expect(plain.defs[aha].summon).toBe(true);
    expect(plain.defs[aha].countdown).toBe(true);
    expect(plain.ctx.stats(aha).SPD).toBeCloseTo(80, 6);
    expect(plain.st.units[aha].av).toBeCloseTo(10000 / 80, 6);
    expect(hits(plain, 'technique').length).toBe(0);
    expect(plain.ctx.stats(0).ELATION).toBeCloseTo(TRACE_ELATION, 9);

    const b = make([sparrow({ technique: true })], { startSp: 1 }, [{ ...enemy(), count: 2 }]);
    const tech = hits(b, 'technique');
    expect(tech.length).toBe(2);
    const atk = b.ctx.stats(0).ATK ?? 0;
    for (const h of tech) expect(hitData(h)?.base).toBeCloseTo(0.5 * atk, 6);
    expect(b.st.sp).toBe(3);
  });

  it('Skill opens the livestream: each 互動陷阱 costs 1 SP and empowers the enhanced Basic, which regenerates 40 Energy but no SP', () => {
    const b = make([sparrow()], {}, threeEnemies);
    const e = enemyIdx(b);
    focus(b);
    b.ctx.random = () => 0.99; // always the 【轟轟轟轟】 gift (1 Punchline)
    const atk = b.ctx.stats(0).ATK ?? 0;

    act(b, 'skill', [e + 1]);
    // The Skill costs 1 SP (Bilibili 戰技點 −1) and its own 互動陷阱 grants the gift.
    expect(b.st.sp).toBe(2);
    expect(b.st.punchlines).toBe(1);
    expect(b.ctx.status(0, 'sparxie:a6')?.stats?.CD).toBeCloseTo(0.08, 9);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('trap');

    act(b, 'trap', []);
    expect(b.st.sp).toBe(1);
    expect(b.st.punchlines).toBe(2);
    act(b, 'trap', []);
    expect(b.st.sp).toBe(0);
    expect(b.st.punchlines).toBe(3);
    // A6 沸騰！真偽調色盤: 8% CRIT DMG per Punchline owned.
    expect(b.ctx.stats(0).CD).toBeCloseTo(BASE_CD + 0.24, 9);
    // Nothing left to pay with: only 百花齊放，勝者獨享！ remains.
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability)).toEqual(['basicEnh', 'basicEnh', 'basicEnh']);

    b.st.log.length = 0;
    act(b, 'basicEnh', [e + 1]);
    const basic = hits(b, 'basic');
    // Designated enemy: 100% + 3 × 20%; adjacent targets: 50% + 3 × 10% (Lv. 6 Basic / Lv. 10 互動陷阱).
    expect(basic.filter((h) => h.target === e + 1).map((h) => hitData(h)?.base)).toEqual([expect.closeTo(1.6 * atk, 6)]);
    for (const h of basic.filter((x) => x.target !== e + 1)) expect(hitData(h)?.base).toBeCloseTo(0.8 * atk, 6);
    expect(basic.length).toBe(3);
    // Talent needs 【好活當賞】: no Elation DMG yet.
    expect(hits(b, 'elation').length).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(40, 6);
    expect(b.st.sp).toBe(0);
    // The livestream is closed by the enhanced Basic.
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability)).toEqual(['basic', 'basic', 'basic']);
  });

  it('【紅紅火火】 gives 2 Punchlines and 2 SP; 【爆點】 offsets SP consumption (counted as SP spent) and E2 stacks per Thrill consumed', () => {
    spEvents.length = 0;
    const b = make([sparrow({ eidolon: 2 }), { characterId: '1502', technique: false }], { startSp: 0 });
    const e = enemyIdx(b);
    focus(b);
    b.ctx.addPunchlines(10, 0);
    triggerAhaInstant(b.ctx);
    // The Aha Instant counts and consumes the 10 Punchlines (E1 then grants 5); 歡愉技 grants 2 Thrill, E2 adds 2 and an extra turn.
    expect(b.st.punchlines).toBe(5);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(10);
    expect(thrillOf(b)).toBe(4);
    expect(b.st.units[0].extraNext).toBe(true);
    expect(b.ctx.status(0, 'sparxie:e2')).toBeUndefined();
    expect(spEvents).toEqual([]);

    b.ctx.random = () => 0.01; // always the 【紅紅火火】 gift (2 Punchlines, 2 SP)
    act(b, 'skill', [e]);
    // Paid with a Thrill point: the team has 0 SP before and after the cost; the gift then refunds 2 SP.
    expect(b.st.sp).toBe(2);
    expect(thrillOf(b)).toBe(3);
    expect(b.st.punchlines).toBe(7);
    expect(b.st.currentIsExtra).toBe(true);
    // E2: +10% CRIT DMG per Thrill consumed (2 turns, max 4 stacks), on top of A6's 7 × 8%.
    expect(b.ctx.status(0, 'sparxie:e2')?.stacks).toBe(1);
    expect(b.ctx.status(0, 'sparxie:e2')?.remaining).toBe(2);
    expect(b.ctx.stats(0).CD).toBeCloseTo(BASE_CD + 0.56 + 0.1, 9);
    expect(b.st.log.some((l) => l.kind === 'info' && l.text.includes('消耗【爆點】抵扣戰技點'))).toBe(true);
    // "消耗【爆點】視為消耗戰技點": the team is told a Skill Point was consumed, then hears about the +2.
    expect(spEvents).toEqual([-1, 2]);

    act(b, 'trap', []);
    expect(thrillOf(b)).toBe(2);
    expect(b.st.sp).toBe(4);
    expect(b.st.punchlines).toBe(9);
    expect(b.ctx.status(0, 'sparxie:e2')?.stacks).toBe(2);
    expect(b.ctx.stats(0).CD).toBeCloseTo(BASE_CD + 0.72 + 0.2, 9);
    expect(spEvents).toEqual([-1, 2, -1, 2]);
  });

  it('Ultimate gains Punchlines (A4 by Elation count) and Thrill, scales with Elation, and adds Talent Elation DMG while holding 【好活當賞】', () => {
    const b = make([sparrow()], {}, [{ ...enemy(), count: 2 }]);
    const e = enemyIdx(b);
    const atk = b.ctx.stats(0).ATK ?? 0;
    b.st.units[0].energy = 160;
    ultNow(b, [e, e + 1]);
    // "Gains 2 Punchline" + A4 (1 Elation character: +2 Punchline, +1 Thrill).
    expect(b.st.punchlines).toBe(4);
    expect(thrillOf(b)).toBe(1);
    expect(b.ctx.status(0, 'sparxie:a6')?.stats?.CD).toBeCloseTo(0.32, 9);
    // (0.6 × Elation + 50%) ATK at Ultimate Lv. 10, to every enemy.
    expect(hits(b, 'ult').length).toBe(2);
    for (const h of hits(b, 'ult')) expect(hitData(h)?.base).toBeCloseTo((0.5 + 0.6 * TRACE_ELATION) * atk, 6);
    expect(hits(b, 'elation').length).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);

    // A4 炫目！人設萬花筒 tiers: 2 Elation characters → +4 / +1; 3 or more → +8 / +4.
    for (const [allies, punchlines, thrill] of [
      [[{ characterId: '1502', technique: false }], 6, 1],
      [[{ characterId: '1502', technique: false }, { characterId: '1503', technique: false }], 10, 4],
    ] as const) {
      const t = make([sparrow(), ...allies]);
      const te = enemyIdx(t);
      t.st.units[0].energy = 160;
      ultNow(t, [te]);
      expect(t.st.punchlines).toBe(punchlines);
      expect(thrillOf(t)).toBe(thrill);
    }

    // E4 #硬控！頂級表情管理: +5 Punchline and Elation +36% for 3 turns, benefiting this Ultimate itself.
    const s4 = make([sparrow({ eidolon: 4 })]);
    const e4 = enemyIdx(s4);
    const atk4 = s4.ctx.stats(0).ATK ?? 0;
    s4.st.units[0].energy = 160;
    ultNow(s4, [e4]);
    expect(s4.st.punchlines).toBe(9);
    expect(s4.ctx.status(0, 'sparxie:e4')?.stats?.ELATION).toBeCloseTo(0.36, 9);
    expect(s4.ctx.status(0, 'sparxie:e4')?.remaining).toBe(3);
    expect(s4.ctx.stats(0).ELATION).toBeCloseTo(0.64, 9);
    expect(s4.ctx.status(0, 'sparxie:a6')?.stats?.CD).toBeCloseTo(0.72, 9);
    expect(hitData(hits(s4, 'ult')[0])?.base).toBeCloseTo((0.5 + 0.6 * 0.64) * atk4, 6);

    // Talent 幕後花手: while holding 【好活當賞】, the Ultimate also deals 48% Elation DMG (Talent Lv. 10) to all enemies,
    // counted with the Punchlines recorded by that Certified Banger.
    addCertifiedBanger(b.ctx, 0, 10, 0);
    b.st.units[0].energy = 160;
    b.st.log.length = 0;
    ultNow(b, [e, e + 1]);
    const elation = hits(b, 'elation');
    expect(elation.length).toBe(2);
    expect(new Set(elation.map((l) => l.target))).toEqual(new Set([e, e + 1]));
    for (const h of elation) expect(hitData(h)?.base).toBeCloseTo(elationUnit(b, 10) * 0.48, 5);
  });

  it('Aha Instant: 歡愉技 deals AoE + 20 bouncing Elation DMG, grants Thrill and Certified Banger, and consumes the Punchlines', () => {
    const b = make([sparrow()], {}, [{ ...enemy(), count: 2 }]);
    const e = enemyIdx(b);
    b.ctx.addPunchlines(10, 0);
    b.st.log.length = 0;
    triggerAhaInstant(b.ctx);
    const aoe = hits(b, 'elation').filter((l) => hitData(l)?.name === ENCORE);
    // 歡愉技 Lv. 10: 50% to all enemies, then 20 instances of 25% to a random enemy, all counted with the 10 Punchlines.
    expect(aoe.map((l) => l.target ?? -1).sort((x, y) => x - y)).toEqual([e, e + 1]);
    for (const h of aoe) expect(hitData(h)?.base).toBeCloseTo(elationUnit(b, 10) * 0.5, 5);
    expect(bounces(b).length).toBe(20);
    expect(bounces(b).every((l) => l.target === e || l.target === e + 1)).toBe(true);
    for (const h of bounces(b)) expect(hitData(h)?.base).toBeCloseTo(elationUnit(b, 10) * 0.25, 5);
    // Participants gain Certified Banger equal to the counted Punchlines; 歡愉技 grants 2 【爆點】.
    expect(certifiedBangerOf(b.ctx, 0)).toBe(10);
    expect(thrillOf(b)).toBe(2);
    expect(b.st.punchlines).toBe(0);
    expect(b.st.totalPunchlines).toBe(10);

    // E6 #鏘鏘，即將絕版的我: +1 extra instance per counted Punchline (max 40) and All-Type RES PEN +20%.
    const s6 = make([sparrow({ eidolon: 6 })]);
    expect(s6.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 9);
    s6.ctx.addPunchlines(30, 0);
    s6.st.log.length = 0;
    triggerAhaInstant(s6.ctx);
    expect(bounces(s6).length).toBe(40);
    expect(s6.st.punchlines).toBe(5); // consumed, then E1's 5
    s6.ctx.addPunchlines(2, 0); // 7 owned → 20 + 7 instances
    s6.st.log.length = 0;
    triggerAhaInstant(s6.ctx);
    expect(bounces(s6).length).toBe(27);

    // E1 #全網熱搜：她是誰？: +5 Punchlines when the Aha Instant ends, and RES PEN for all allies per Punchline owned.
    const s1 = make([sparrow({ eidolon: 1 }), { characterId: '1502', technique: false }]);
    s1.ctx.addPunchlines(30, 0);
    triggerAhaInstant(s1.ctx);
    expect(s1.st.punchlines).toBe(5);
    expect(s1.ctx.stats(0).RES_PEN).toBeCloseTo(0.075, 9);
    expect(s1.ctx.stats(1).RES_PEN).toBeCloseTo(0.075, 9);
    expect(s1.ctx.status(1, 'sparxie:e1')?.name).toBe('#全網熱搜：她是誰？');
    expect(s1.ctx.status(1, 'sparxie:a6')?.stats?.CD).toBeCloseTo(0.4, 9);
    // Capped at 15% (10 Punchlines).
    s1.ctx.addPunchlines(5, 0);
    expect(s1.ctx.stats(1).RES_PEN).toBeCloseTo(0.15, 9);
  });

  it('Talent: with 【好活當賞】 the enhanced Basic adds Elation DMG to the target, its neighbours, and once per 互動陷阱', () => {
    const b = make([sparrow()], {}, threeEnemies);
    const e = enemyIdx(b);
    focus(b);
    b.ctx.random = () => 0.99;
    act(b, 'skill', [e]);
    act(b, 'trap', []);
    addCertifiedBanger(b.ctx, 0, 10, 0);
    b.st.log.length = 0;
    act(b, 'basicEnh', [e + 1]);
    const elation = hits(b, 'elation');
    // Talent Lv. 10: 40% to the designated enemy, 20% to both neighbours, and 2 × 20% extra (one per 互動陷阱).
    expect(elation.length).toBe(5);
    const scalings = elation.map((h) => (hitData(h)?.base ?? 0) / elationUnit(b, 10)).sort((x, y) => x - y);
    for (const s of scalings.slice(0, 4)) expect(s).toBeCloseTo(0.2, 5);
    expect(scalings[4]).toBeCloseTo(0.4, 5);
    expect(elation.every((h) => hitData(h)?.toughness === 5)).toBe(true);
    // The neighbours of the designated enemy e+1 are e and e+2.
    expect(new Set(elation.map((l) => l.target))).toEqual(new Set([e, e + 1, e + 2]));
  });

  it('A2 turns ATK above 2000 into Elation (cap +80%); E3 / E5 raise the paired skill levels', () => {
    const b = make([sparrow()]);
    const atkBuff = (flat: number) => b.ctx.apply(0, { id: 'test:atk', name: '測試攻擊力', kind: 'buff', stats: { ATK_C: flat } }, 0);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.28, 9);
    atkBuff(1400); // 640 + 1400 = 2040 → no full 100 over 2000
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.28, 9);
    atkBuff(1500); // 2140 → 1 step
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.33, 9);
    atkBuff(4000); // 4640 → 26 steps, capped at 16 (+80%)
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(1.08, 9);

    // E3: Basic +1 (Lv. 7 → 110% / 55%), Skill +2 (互動陷阱 Lv. 12 → +22% / +11%), 歡愉技 +1 (Lv. 11 → 52.5% / 26.25%).
    const s3 = make([sparrow({ eidolon: 3 })], {}, threeEnemies);
    const e3 = enemyIdx(s3);
    focus(s3);
    s3.ctx.random = () => 0.99;
    act(s3, 'skill', [e3 + 1]);
    act(s3, 'basicEnh', [e3 + 1]);
    const atk3 = s3.ctx.stats(0).ATK ?? 0;
    const basic3 = hits(s3, 'basic');
    expect(hitData(basic3.find((h) => h.target === e3 + 1)!)?.base).toBeCloseTo((1.1 + 0.22) * atk3, 6);
    for (const h of basic3.filter((x) => x.target !== e3 + 1)) expect(hitData(h)?.base).toBeCloseTo((0.55 + 0.11) * atk3, 6);
    s3.st.log.length = 0;
    triggerAhaInstant(s3.ctx, { fixedPunchlines: 0, consumePunchlines: false });
    expect(hitData(hits(s3, 'elation').find((l) => hitData(l)?.name === ENCORE)!)?.base).toBeCloseTo(elationUnit(s3, 0) * 0.525, 5);
    expect(hitData(bounces(s3)[0])?.base).toBeCloseTo(elationUnit(s3, 0) * 0.2625, 5);

    // E5: Ultimate +2 (Lv. 12 → 54%), Talent +2 (Lv. 12 → 52.8%). E5 includes E3 (歡愉技 +2 → Lv. 12 → 55%)
    // and E4, whose +36% Elation is active during this Ultimate (trace 28% + 36% = 64%).
    const s5 = make([sparrow({ eidolon: 5 })]);
    const e5 = enemyIdx(s5);
    s5.st.units[0].energy = 160;
    addCertifiedBanger(s5.ctx, 0, 10, 0);
    ultNow(s5, [e5]);
    const atk5 = s5.ctx.stats(0).ATK ?? 0;
    expect(s5.ctx.stats(0).ELATION).toBeCloseTo(0.64, 9);
    expect(hitData(hits(s5, 'ult')[0])?.base).toBeCloseTo((0.54 + 0.6 * 0.64) * atk5, 6);
    expect(hitData(hits(s5, 'elation')[0])?.base).toBeCloseTo(elationUnit(s5, 10, 0.64) * 0.528, 5);
    s5.st.log.length = 0;
    triggerAhaInstant(s5.ctx, { fixedPunchlines: 0, consumePunchlines: false });
    expect(hitData(hits(s5, 'elation').find((l) => hitData(l)?.name === ENCORE)!)?.base).toBeCloseTo(elationUnit(s5, 0, 0.64) * 0.55, 5);

    // 歡愉萬相★兔子戲法 (Elation Path Ascension: Aeon ★ Aha holding 【歡愉萬相】): the 歡愉技 multiplier rises by
    // 50% / 120% of the original at tier 1 / 2 (Aeon ★ Aha E0 / E2). The stand-in applies 【歡愉萬相】 at battle start.
    for (const [ahaEidolon, mult] of [[0, 1.5], [2, 2.2]] as const) {
      const a = make([sparrow(), { characterId: '1511', technique: false, eidolon: ahaEidolon }], {}, threeEnemies);
      const ea = enemyIdx(a);
      focus(a);
      a.ctx.random = () => 0.01; // 【紅紅火火】
      act(a, 'skill', [ea]);
      // No 【絕活共賞】 held yet: the gift stays at 2 Punchlines.
      expect(a.st.punchlines).toBe(2);
      triggerAhaInstant(a.ctx, { fixedPunchlines: 20, consumePunchlines: false });
      // 20 【絕活共賞】 → +2 extra Punchlines (1 per 10 held) on the next 【紅紅火火】.
      expect(certifiedBangerOf(a.ctx, 0)).toBe(20);
      act(a, 'trap', []);
      expect(a.st.punchlines).toBe(6);
      a.st.log.length = 0;
      triggerAhaInstant(a.ctx, { fixedPunchlines: 0, consumePunchlines: false });
      expect(hitData(hits(a, 'elation').find((l) => hitData(l)?.name === ENCORE)!)?.base).toBeCloseTo(elationUnit(a, 0) * 0.5 * mult, 5);
      expect(hitData(bounces(a)[0])?.base).toBeCloseTo(elationUnit(a, 0) * 0.25 * mult, 5);
    }
  });
});
