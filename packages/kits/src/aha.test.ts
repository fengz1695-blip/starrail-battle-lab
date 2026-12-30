import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { getAhaAscension, invokeElationSkill, triggerAhaInstant } from './elation.ts';
import { ahaDebtOf } from './aha.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const aha = (over: Record<string, unknown> = {}) => ({ characterId: '1511', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [aha(), seele], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = { envoy: number; cdReady: boolean; a2Used: boolean; facesTurns: number };
const st = (b: Battle): St => b.st.units[0].mods[0] as St;
/** Expected Elation DMG base: 2 × breakBase(80) × scaling × (1 + ELATION) × (1 + MERRYMAKE) × (1 + 5P/(P + 240)). */
const elation = (b: Battle, scaling: number, el: number, merry = 0, p = 0): number => (b.rules.elationBase?.(80) ?? 2 * b.rules.breakBase(80)) * scaling * (1 + el) * (1 + merry) * (1 + (5 * p) / (p + 240));

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function ultNow(b: Battle, energy = 8): void {
  b.st.units[0].energy = energy;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Aeon ★ Aha (1511)', () => {
  it('願力 (Energy cap 10, Ultimate at 8); Basic deals 50% (Lv6) Elation DMG and grants +1 願力; A3 sets 歡愉度 by SPD and advances 30%', () => {
    const b = make();
    expect(b.defs[0].maxEnergy).toBe(10);
    expect(b.defs[0].kit.ultThreshold?.(b.ctx, 0)).toBe(8);
    // A3: SPD 99 < 125 → no 歡愉度; battle start advance 30% of the bar.
    const spd = b.ctx.stats(0).SPD!;
    expect(b.ctx.stats(0).ELATION).toBeUndefined();
    expect(b.st.units[0].av).toBeCloseTo((b.rules.cycleAv / spd) * (1 - 0.3), 6);
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f0(b)] });
    const hit = hitsSince(b, mark, '點星，開幕！')[0];
    expect(hit.data.base).toBeCloseTo(elation(b, 0.5, 0, 0, 0), 3); // Basic Lv6 = 50%; traces ELATION 12%
    expect(b.st.units[0].energy).toBe(1);
    // A3 thresholds 125 / 150 → 歡愉度 +120% / +150%.
    const mid = make();
    mid.defs[0].trace = { ...mid.defs[0].trace, SPD_F: (mid.defs[0].trace.SPD_F ?? 0) + 26 };
    mid.ctx.touch(0);
    expect(mid.ctx.stats(0).SPD).toBeCloseTo(125, 6);
    expect(mid.ctx.stats(0).ELATION).toBeCloseTo(1.2, 9);
    const fast = make();
    fast.defs[0].trace = { ...fast.defs[0].trace, SPD_F: (fast.defs[0].trace.SPD_F ?? 0) + 51 };
    fast.ctx.touch(0);
    expect(fast.ctx.stats(0).ELATION).toBeCloseTo(1.5, 9);
  });

  it('Skill marks the ally as 「歡愉」令使 (歡愉度 +20% at Lv10), deals 50% Elation DMG to all enemies, A1 adds the holder\'s 20% Elation hit and +1 SP', () => {
    const b = make();
    const f = f0(b);
    act(b, 0, { ability: 'basic', targets: [f] });
    const mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [1] });
    expect(st(b).envoy).toBe(1);
    expect(b.ctx.status(1, 'aha:envoy')?.stats?.ELATION).toBeCloseTo(0.2, 9); // Skill Lv10
    const aoe = hitsSince(b, mark, '此乃令使，阿哈認證™');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 0.5, 0, 0, 0), 3); // Skill Lv10 = 50%
    // A1 — the holder's 20% Elation DMG in its element with its own 歡愉度 (20% from 【「歡愉」令使】).
    const extra = hitsSince(b, mark, '愚弄眾神的玩笑·額外歡愉');
    expect(extra).toHaveLength(2);
    expect(extra[0].data.base).toBeCloseTo(elation(b, 0.2, 0.2, 0, 0), 3);
    expect(b.st.sp).toBe(4); // start 3, Basic +1, Skill −1, A1 +1
    expect(b.st.units[0].energy).toBe(2); // Basic +1, Skill +1
    // The holder's turn start grants 1 願力.
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(b.st.units[0].energy).toBe(3);
  });

  it('Ultimate (8 願力): advances 阿哈 (aha-instant) 20%, 【歡愉萬相】 3 turns (CR +12%, DEF ignore 30% for him, Elation path elevated), 200% AoE + 5 × 60% hits', () => {
    const b = make();
    const ahaIdx = b.defs.findIndex((d) => d.kit.id === 'aha-instant');
    const ahaSpd = b.ctx.stats(ahaIdx).SPD!;
    expect(ahaSpd).toBeCloseTo(94, 9);
    b.st.units[0].av = 100;
    b.st.units[ahaIdx].av = 100;
    const mark = b.st.log.length;
    ultNow(b);
    expect(b.ctx.status(0, 'aha:faces')?.durationLabel).toContain('3');
    expect(getAhaAscension(b.ctx)).toBe(1);
    expect(b.st.units[0].energy).toBe(0); // 8 − 8
    expect(b.st.units[0].av).toBeCloseTo(100, 6);
    expect(b.st.units[ahaIdx].av).toBeCloseTo(100 - 0.2 * (b.rules.cycleAv / ahaSpd), 6);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.12 + 0.12, 9); // base + trace + 歡愉萬相 12%
    const aoe = hitsSince(b, mark, '啊哈！宇宙笑點大爆炸');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 2.0, 0, 0, 0), 3); // Ult Lv10 = 200%
    expect(hitsSince(b, mark, '啊哈！宇宙笑點大爆炸·彈射')).toHaveLength(5);
    // 30% DEF ignore while 【歡愉萬相】 lasts: compare a probe hit against a no-buff battle.
    const probe = (x: Battle): number => x.ctx.hit(0, f0(x), { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 }, name: 'probe' })[0].breakdown.defMulti;
    const plain = make();
    expect(probe(b)).toBeGreaterThan(probe(plain));
    // E2: the ascension is strengthened (60% DEF ignore, 20% CRIT Rate).
    const e2 = make([aha({ eidolon: 2 }), seele]);
    ultNow(e2);
    expect(getAhaAscension(e2.ctx)).toBe(2);
    expect(e2.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.12 + 0.2, 9);
    // 【歡愉萬相】 ticks down at his turn starts: gone after three.
    for (let n = 0; n < 3 && e2.ctx.status(0, 'aha:faces'); n++) act(e2, 0, { ability: 'basic', targets: [f0(e2)] });
    expect(e2.ctx.status(0, 'aha:faces')).toBeUndefined();
    expect(getAhaAscension(e2.ctx)).toBe(0);
  });

  it('Talent: the first time 笑點 reaches 40 → +1 願力 and +40% CRIT DMG (3 turns) for all allies; re-armable after 阿哈 turn ends', () => {
    const b = make();
    b.ctx.addPunchlines(20, 1);
    expect(b.st.units[0].energy).toBe(0);
    b.ctx.addPunchlines(20, 1);
    expect(b.st.punchlines).toBe(40);
    expect(b.st.units[0].energy).toBe(1);
    expect(b.ctx.status(1, 'aha:talentCd')?.stats?.CD).toBeCloseTo(0.4, 9); // Talent Lv10 = 40%
    expect(b.ctx.status(1, 'aha:talentCd')?.remaining).toBe(3);
    expect(st(b).cdReady).toBe(false);
    b.ctx.addPunchlines(10, 1);
    expect(b.st.units[0].energy).toBe(1); // not again before 阿哈's turn ends
    act(b, 0, { ability: 'basic', targets: [f0(b)] });
    expect(st(b).cdReady).toBe(false); // own turn end does NOT re-arm before Aha Instant
    triggerAhaInstant(b.ctx, { consumePunchlines: true });
    expect(st(b).cdReady).toBe(true);
    b.ctx.addPunchlines(40, 1); // 40 ≥ 40 → triggers again
    expect(b.st.units[0].energy).toBe(1 + 1 + 1 + 1); // +1 first trigger, +1 Basic, +1 Elation Skill in Aha Instant, +1 re-armed trigger
  });

  it('A2: the first ally heal / shield after an Ultimate grants 1 願力; E1 / E4 / E6', () => {
    const b = make();
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    b.ctx.heal(1, 0, {}, 100);
    expect(b.st.units[0].energy).toBe(1);
    b.ctx.heal(1, 0, {}, 100);
    expect(b.st.units[0].energy).toBe(1); // max 1 per Ultimate
    ultNow(b);
    expect(st(b).a2Used).toBe(false);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    b.ctx.heal(1, 0, {}, 100);
    expect(b.st.units[0].energy).toBe(1);
    // E1: +5 願力 at battle start and MERRYMAKE +15% on all allies while he lives.
    const e1 = make([aha({ eidolon: 1 }), seele]);
    expect(e1.st.units[0].energy).toBe(5);
    expect(e1.ctx.status(1, 'aha:e1')?.stats?.MERRYMAKE).toBeCloseTo(0.15, 9);
    // E4: 滿月's true-DMG ratio ×1.25; E6: enemies keep at least 20% Max HP of 歡愉負債 (suppressing starting HP to 80%), first Ultimate +100 笑點 and 100% advance on 阿哈.
    const e6 = make([aha({ eidolon: 6 }), seele]);
    const ahaIdx6 = e6.defs.findIndex((d) => d.kit.id === 'aha-instant');
    expect(ahaDebtOf(e6.ctx, 0, f0(e6))).toBeCloseTo(e6.st.units[f0(e6)].maxHp * 0.2, 3);
    expect(e6.st.units[f0(e6)].hp).toBeCloseTo(e6.st.units[f0(e6)].maxHp * 0.8, 3);
    e6.st.units[ahaIdx6].av = 100;
    const mark = e6.st.log.length;
    ultNow(e6);
    expect(e6.st.punchlines).toBe(100);
    expect(e6.st.units[ahaIdx6].av).toBeCloseTo(0, 6); // 100% advance on 阿哈
    expect(hitsSince(e6, mark, '啊哈！宇宙笑點大爆炸').length).toBeGreaterThan(0);
  });

  it('Elation Skill 滿月，是神在的時間: 60% AoE (Lv10) and 20% of the Aha Instant non-true-DMG tally as true DMG split among enemies (+1 願力)', () => {
    const b = make();
    const mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 40, { inAhaInstant: true, extraAhaTurn: false, ahaDamageTally: 10000 });
    const aoe = hitsSince(b, mark, '滿月，是神在的時間');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 0.6, 0, 0, 40), 3);
    const tr = hitsSince(b, mark, '滿月，是神在的時間·真實傷害');
    expect(tr).toHaveLength(2);
    expect(tr[0].data.base).toBeCloseTo((10000 * 0.2) / 2, 3);
    expect(b.st.units[0].energy).toBe(1);
    // True DMG dealt during Aha Instant is excluded from ahaDamageTally.
    const nt = make([{ characterId: '1502', technique: false }, aha()]);
    const origElation = nt.defs[0].kit.elationSkill!;
    nt.defs[0].kit = {
      ...nt.defs[0].kit,
      elationSkill: (ctx, self, p, info) => {
        const res = origElation(ctx, self, p, info);
        ctx.hit(self, f0(nt), { element: 'Physical', kind: 'additional', trueDamage: true, baseOverride: 50000, name: '測試真傷' });
        return res;
      },
    };
    const mNt = nt.st.log.length;
    triggerAhaInstant(nt.ctx, { fixedPunchlines: 20, consumePunchlines: false });
    const nonTrueSum = nt.st.units[0].nonTrueDamageDealt;
    expect(nt.st.units[0].damageDealt).toBeCloseTo(nonTrueSum + 50000, 3);
    const ahaTrue = hitsSince(nt, mNt, '滿月，是神在的時間·真實傷害');
    expect(ahaTrue[0].data.base).toBeCloseTo((nonTrueSum * 0.2) / 2, 3);
    // E4: ×1.25 true-DMG ratio → 1250 each.
    const e4 = make([aha({ eidolon: 4 }), seele]);
    const mark4 = e4.st.log.length;
    invokeElationSkill(e4.ctx, 0, 0, { inAhaInstant: true, extraAhaTurn: false, ahaDamageTally: 10000 });
    expect(hitsSince(e4, mark4, '滿月，是神在的時間·真實傷害')[0].data.base).toBeCloseTo((10000 * 0.25) / 2, 3);
  });

  it('阿哈正傳: 【歡愉負債】 accumulates 25% of the HP lost (max 10% of the enemy\'s Max HP); the technique opens an Aha Instant at battle start', () => {
    const b = make();
    const f = f0(b);
    const hp0 = b.st.units[f].hp;
    act(b, 0, { ability: 'basic', targets: [f] });
    const lost = hp0 - b.st.units[f].hp;
    expect(ahaDebtOf(b.ctx, 0, f)).toBeGreaterThan(0);
    expect(ahaDebtOf(b.ctx, 0, f)).toBeCloseTo(Math.min(lost * 0.25, b.st.units[f].maxHp * 0.1), 0);
    // Technique: Aha Instant with a fixed 20 笑點 and no 笑點 consumption.
    const t = make([aha({ technique: true }), seele], 2, { techniques: true });
    expect(t.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '滿月，是神在的時間')).toBe(true);
    expect(t.st.punchlines).toBe(0); // nothing consumed (and nothing was gained)
  });

  it('runs a full auto battle with another Elation character without errors', () => {
    const b = make([aha(), { characterId: '1501', technique: false }], 1, { startEnergyRatio: 0 });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 400 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '滿月，是神在的時間')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 願力 cap 10 and the shared 阿哈 action-bar unit', () => {
    const defs = buildTeamDefs({ team: [aha(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(10);
    expect(defs.some((d) => d.kit.id === 'aha-instant')).toBe(true);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1511', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
