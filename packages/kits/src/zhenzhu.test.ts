import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { addCertifiedBanger, certifiedBangerOf, invokeElationSkill } from './elation.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const pearl = (over: Record<string, unknown> = {}) => ({ characterId: '1503', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const yaoguang = { characterId: '1502', technique: false };
const sparxie = { characterId: '1501', technique: false };
const aha = { characterId: '1511', technique: false };
const make = (team: SimConfig['team'] = [pearl(), seele], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = {
  charges: number;
  base: number;
  a2Gained: number;
  defendUsed: number;
  a3Pending: boolean;
  ultExtra: { target: number; banger: number; punch: number; active: boolean } | null;
  nextHitRatio: number;
  e1Used: number;
  tech: boolean;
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
function castPearlUlt(b: Battle, targets: number[] = []): void {
  b.st.units[0].energy = 180;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Pearl (1503)', () => {
  it('Basic deals 90% DEF (Lv6) Ice, 20 Energy and +1 SP; trace 歡愉度 10% gives OHB +2%; A1 洞察萬物 raises 歡愉度 with DEF ≥ 2400', () => {
    const b = make();
    const f = f0(b);
    const def = b.ctx.stats(0).DEF!;
    expect(def).toBeCloseTo(727.65 * 1.225, 2);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1, 9);
    expect(b.ctx.stats(0).OHB).toBeCloseTo(0.1 * 0.2, 9);
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    const hit = hitsSince(b, mark, '行筆，臨摹斷水')[0];
    expect(hit.data.base).toBeCloseTo(def * 0.9, 3);
    expect(b.st.units[0].energy).toBe(20);
    expect(b.st.sp).toBe(4);
    // A1 洞察萬物: DEF ≥ 2400 → +32% 歡愉度, +3% per 100 DEF over (up to 3600 counted); OHB = 20% of total 歡愉度.
    const c = make();
    c.defs[0].trace = { ...c.defs[0].trace, DEF_P: (c.defs[0].trace.DEF_P ?? 0) + 2.5 };
    c.ctx.touch(0);
    const def2 = c.ctx.stats(0).DEF!;
    expect(def2).toBeGreaterThanOrEqual(2400);
    const add = 0.32 + (Math.min(3600, def2 - 2400) / 100) * 0.03;
    expect(c.ctx.stats(0).ELATION).toBeCloseTo(0.1 + add, 9);
    expect(c.ctx.stats(0).OHB).toBeCloseTo((0.1 + add) * 0.2, 9);
  });

  it('Skill: +15 好活當賞 (Lv10), heals every ally by 12% DEF + 240 (lowest-HP% ally twice), cleanses 1 debuff, 30 Energy', () => {
    const b = make();
    const f = f0(b);
    const def = b.ctx.stats(0).DEF!;
    const heal = (def * 0.12 + 240) * 1.02; // Lv10: [15, 0.12, 240]; OHB +2% from the trace
    b.st.units[0].hp = 1;
    b.st.units[1].hp = b.st.units[1].maxHp * 0.5;
    b.ctx.apply(1, { id: 'test:debuff', name: '測試減益', kind: 'debuff', turns: 3 }, f);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20); // 5 from her own turn start (A2) + 15 from the Skill
    expect(b.st.sp).toBe(2);
    expect(b.st.units[0].energy).toBe(30);
    // 真珠 (1 HP, lowest%) heals twice; 1102 heals once.
    expect(b.st.units[0].hp).toBeCloseTo(1 + 2 * heal, 1);
    expect(b.st.units[1].hp).toBeCloseTo(b.st.units[1].maxHp * 0.5 + heal, 1);
    expect(b.ctx.status(1, 'test:debuff')).toBeUndefined();
    // 好活當賞 has infinite duration for 真珠 and caps at 50 (75 when ascended).
    expect(b.ctx.status(0, 'elation:banger')?.remaining).toBeUndefined();
    addCertifiedBanger(b.ctx, 0, 100, 0);
    expect(certifiedBangerOf(b.ctx, 0)).toBe(50);
  });

  it('technique + enhanced Basic: 深度學習 the 美學底本 (2 charges), 行筆，幻造星月 heals and adds an Elation hit scaled by the 美學底本', () => {
    const b = make([pearl({ technique: true }), yaoguang], 2, { techniques: true });
    const f = f0(b);
    // Technique: +20 好活當賞, 深度學習 the other ally (爻光) with 2 charges; 爻光 is Elation → A3 pending.
    expect(st(b).base).toBe(1);
    expect(st(b).charges).toBe(2);
    expect(st(b).a3Pending).toBe(true);
    expect(b.ctx.status(1, 'pearl:base')).toBeDefined();
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20);
    const def = b.ctx.stats(0).DEF!;
    const heal = (def * 0.08 + 160) * 1.02; // Lv6: [1, 0.08, 1, 160, 0.15]
    b.st.units[0].hp = 1;
    b.st.units[1].hp = b.st.units[1].maxHp * 0.5;
    // 爻光's 歡愉度: trace 10% (E1 is not active at E0).
    const ygEl = b.ctx.stats(1).ELATION!;
    expect(ygEl).toBeCloseTo(0.1, 9);
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basicEnh', targets: [] });
    // 行筆，幻造星月: AoE 100% DEF (Lv6) Ice to both enemies + heal.
    const aoe = hitsSince(b, mark, '行筆，幻造星月');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(def * 1.0, 3);
    expect(b.st.units[0].hp).toBeCloseTo(1 + 2 * heal, 1);
    expect(b.st.units[1].hp).toBeCloseTo(b.st.units[1].maxHp * 0.5 + heal, 1);
    // 150308 行筆，幻造星月·好活當賞: 15% (Lv6) × 真珠's stats (歡愉度 10%, P = 25 = technique 20 + A2 5 at her turn start);
    // 150303 終結技: 60% (Lv10) × 爻光's stats (P = max(爻光 0, 真珠 25) = 25).
    const pSelf = certifiedBangerOf(b.ctx, 0);
    expect(pSelf).toBe(25);
    const selfHits = hitsSince(b, mark, '行筆，幻造星月·好活當賞');
    expect(selfHits).toHaveLength(2);
    expect(selfHits[0].data.base).toBeCloseTo(elation(b, 0.15, 0.1, pSelf), 3);
    const elHits = hitsSince(b, mark, '行筆，幻造星月·歡愉');
    expect(elHits).toHaveLength(2);
    expect(elHits[0].data.base).toBeCloseTo(elation(b, 0.6, ygEl, pSelf), 3);
    expect(st(b).charges).toBe(1);
    expect(b.st.units[0].energy).toBe(20);
    // Second enhanced Basic uses the last charge; 深度學習 ends (the 美學底本 status stays), the next Basic is normal.
    act(b, 0, { ability: 'basicEnh', targets: [] });
    expect(st(b).charges).toBe(0);
    expect(b.ctx.status(1, 'pearl:base')).toBeDefined();
    const mark2 = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(hitsSince(b, mark2, '行筆，臨摹斷水')).toHaveLength(1);
    expect(hitsSince(b, mark2, '行筆，幻造星月')).toHaveLength(0);
  });

  it('non-Elation 美學底本: enhanced Basic is 行筆，繪製末浪 with no Elation hit; E6 adds a 240% Elation hit using the 美學底本', () => {
    const t = make([pearl({ technique: true }), seele], 1, { techniques: true });
    expect(st(t).a3Pending).toBe(false); // 1102 is not Elation
    const mark = t.st.log.length;
    act(t, 0, { ability: 'basicEnh', targets: [] });
    expect(hitsSince(t, mark, '行筆，繪製末浪')).toHaveLength(1);
    expect(hitsSince(t, mark, '行筆，繪製末浪·歡愉')).toHaveLength(0);
    // E6: enhanced Basic extra 240% Ice Elation DMG scaled by the 美學底本; E2's MERRYMAKE +15% applies to it.
    const e = make([pearl({ technique: true, eidolon: 6 }), seele], 1, { techniques: true });
    expect(e.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.15, 9); // E2
    expect(e.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 9); // E6 during 深度學習
    const mark6 = e.st.log.length;
    act(e, 0, { ability: 'basicEnh', targets: [] });
    const hit6 = hitsSince(e, mark6, '行筆，繪製末浪·歡愉');
    expect(hit6).toHaveLength(1);
    // Source = 美學底本 (1102): 歡愉度 0, MERRYMAKE +15% (E2), E1 gives +10% 歡愉度 (2 Elation chars: 真珠 + 阿哈? no → 真珠 only).
    const srcEl = e.ctx.stats(1).ELATION ?? 0;
    expect(srcEl).toBe(0); // only one Elation character (真珠) → E1 gives nothing
    // P = max(美學底本 0, 真珠's 好活當賞 25 = technique 20 + A2 5 at her turn start).
    expect(certifiedBangerOf(e.ctx, 0)).toBe(25);
    expect(hit6[0].data.base).toBeCloseTo(elation(e, 2.4, srcEl, 25, 0.15), 3);
    expect(st(e).charges).toBe(1);
  });

  it('Ultimate: +20 好活當賞, 深度學習 the target (3 charges), advances it 15% with 2 Elation characters, A3 pending for an Elation target', () => {
    const b = make([pearl(), yaoguang, seele]);
    for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = 100;
    const av2 = b.st.units[2].av;
    castPearlUlt(b, [2]);
    expect(st(b).base).toBe(2);
    expect(st(b).charges).toBe(3);
    expect(b.ctx.status(2, 'pearl:base')).toBeDefined();
    expect(certifiedBangerOf(b.ctx, 0)).toBe(20);
    expect(st(b).ultExtra).toBeNull(); // only 2 Elation characters
    expect(st(b).a3Pending).toBe(false); // 1102 is not Elation
    const spd2 = b.ctx.stats(2).SPD!;
    expect(b.st.units[2].av).toBeCloseTo(av2 - (0.15 * b.rules.cycleAv) / spd2, 6);
    // Targeting an Elation ally (爻光): A3 pending; then 爻光's next Ultimate restores 90 Energy to 真珠.
    const c = make([pearl(), yaoguang]);
    c.st.units[0].energy = 0;
    castPearlUlt(c, [1]);
    expect(st(c).base).toBe(1);
    expect(st(c).a3Pending).toBe(true);
    expect(c.st.units[0].energy).toBe(5); // the Ultimate's own 5 Energy
    c.st.units[1].energy = 180;
    advance(c, { ults: () => [{ unit: 1, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(st(c).a3Pending).toBe(false);
    expect(c.st.units[0].energy).toBe(100); // 5 (Ult) + 5 (歡愉技 during 阿哈時刻) + 90 (A3)
  });

  it('4+ Elation characters: the 美學底本 gets an extra turn granting 30 好活當賞 and 60 笑點, removed at its end (10% kept when ascended)', () => {
    const team = () => [pearl(), yaoguang, sparxie, aha];
    const b = make(team());
    const f = f0(b);
    const pl0 = b.st.punchlines;
    const banger1 = certifiedBangerOf(b.ctx, 1);
    castPearlUlt(b, [1]);
    expect(st(b).base).toBe(1);
    expect(st(b).a3Pending).toBe(true);
    expect(st(b).ultExtra).toEqual({ target: 1, banger: 30, punch: 60, active: false });
    expect(b.st.units[1].extraNext).toBe(true);
    // 爻光's extra turn: at its start +30 好活當賞 and +60 笑點.
    let during: { pl: number; banger: number } | null = null;
    advance(b, {
      ults: () => [],
      action: () => {
        during = { pl: b.st.punchlines, banger: certifiedBangerOf(b.ctx, 1) };
        return { ability: 'basic', targets: [f] };
      },
    });
    expect(during).not.toBeNull();
    expect(during!.pl).toBe(pl0 + 60);
    expect(during!.banger).toBe(banger1 + 30);
    // Extra turn ended: the 好活當賞 and 笑點 are removed (nothing retained without ascension).
    expect(st(b).ultExtra).toBeNull();
    expect(b.st.punchlines).toBe(pl0);
    expect(certifiedBangerOf(b.ctx, 1)).toBe(banger1);
  });

  it('ascended (歡愉萬相): the extra turn keeps 10% of the 好活當賞 and 笑點; E2 doubles both and advances the other Elation allies', () => {
    const b = make([pearl({ eidolon: 2 }), yaoguang, sparxie, aha]);
    const f = f0(b);
    b.ctx.apply(3, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, 3);
    const pl0 = b.st.punchlines;
    // E1 (E2 counts): 4 Elation chars → allies +60% 歡愉度; E2 MERRYMAKE +15%.
    expect(b.ctx.stats(0).MERRYMAKE).toBeCloseTo(0.15, 9);
    // 3 Elation chars in a smaller team → E2 advance also applies to 爻光 when targeting 火花.
    const c = make([pearl({ eidolon: 2 }), yaoguang, sparxie]);
    for (let i = 0; i < c.defs.length; i++) c.st.units[i].av = 100;
    castPearlUlt(c, [2]);
    for (const i of [1, 2]) {
      const spd = c.ctx.stats(i).SPD!;
      expect(c.st.units[i].av).toBeCloseTo(100 - (0.3 * c.rules.cycleAv) / spd, 6); // 3 Elation → 30%
    }
    expect(st(c).ultExtra).toBeNull(); // 3 Elation chars < 4
    // Ascended + E2: banger 30 × 2 = 60, punch 60 × 2 = 120; at the end only 10% is kept.
    castPearlUlt(b, [1]);
    expect(st(b).ultExtra).toEqual({ target: 1, banger: 60, punch: 120, active: false });
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [f] }) });
    // Kept: ceil? — we remove ceil(x × 0.9), leaving floor(x × 0.1): 6 好活當賞 and 12 笑點.
    expect(certifiedBangerOf(b.ctx, 1)).toBe(6);
    expect(b.st.punchlines).toBe(pl0 + 12);
  });

  it('A2 感知容差: RES +50% while holding 好活當賞; each ally turn start gives 5 (max 50 per cycle, reset at her turn start); skill cleanses', () => {
    const b = make();
    const f = f0(b);
    expect(b.ctx.stats(1).RES ?? 0).toBeCloseTo(0, 9);
    act(b, 1, { ability: 'basic', targets: [f] });
    // 1102's turn start gave 真珠 5 好活當賞 → RES +50% for all allies.
    expect(certifiedBangerOf(b.ctx, 0)).toBe(5);
    expect(st(b).a2Gained).toBe(5);
    expect(b.ctx.stats(1).RES).toBeCloseTo(0.5, 9);
    expect(b.ctx.stats(0).RES).toBeCloseTo(0.6, 9); // 10% RES trace + 50%
    // Cap 50 per cycle: at 48 only 2 more are gained.
    st(b).a2Gained = 48;
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(st(b).a2Gained).toBe(50);
    // 真珠's own turn start resets the cycle and grants 5 (the ally turn start includes herself).
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(st(b).a2Gained).toBe(5);
  });

  it('E1: 2 / 3 / 4+ Elation characters → allies +10% / 20% / 60% 歡愉度; lethal damage prevented twice per battle with a 50% max-HP heal', () => {
    const one = make([pearl({ eidolon: 1 }), seele]);
    expect(one.ctx.stats(1).ELATION ?? 0).toBeCloseTo(0, 9); // only 真珠 is Elation → no E1 bonus
    const two = make([pearl({ eidolon: 1 }), yaoguang, seele]);
    expect(two.ctx.stats(2).ELATION).toBeCloseTo(0.1, 9); // 真珠 + 爻光
    const three = make([pearl({ eidolon: 1 }), yaoguang, sparxie, seele]);
    expect(three.ctx.stats(3).ELATION).toBeCloseTo(0.2, 9);
    const four = make([pearl({ eidolon: 1 }), yaoguang, sparxie, aha]);
    expect(four.ctx.stats(3).ELATION).toBeCloseTo(0.6, 9); // 阿哈 has no 歡愉度 trace: pure E1
    // Lethal prevention: 2 times per battle, healing to 50% max HP.
    const b = make([pearl({ eidolon: 1 }), seele]);
    const f = f0(b);
    const max = b.st.units[1].maxHp;
    b.ctx.hit(f, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e6, name: '測試致命傷害' });
    expect(b.ctx.alive(1)).toBe(true);
    expect(b.st.units[1].hp).toBeCloseTo(max * 0.5, 3);
    expect(st(b).e1Used).toBe(1);
    b.ctx.hit(f, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e6, name: '測試致命傷害' });
    expect(b.ctx.alive(1)).toBe(true);
    expect(st(b).e1Used).toBe(2);
    b.ctx.hit(f, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e6, name: '測試致命傷害' });
    expect(b.ctx.alive(1)).toBe(false);
  });

  it('Talent 抵禦值: 好活當賞 blocks 60% of incoming damage (200 抵禦值 per point) and is consumed; low-HP allies take 30% (Lv10) less', () => {
    const hit = (b: Battle, target: number, base: number): number => {
      const hp0 = b.st.units[target].hp;
      b.ctx.hit(f0(b), target, { element: 'Physical', kind: 'basic', baseOverride: base, name: '測試攻擊' });
      return hp0 - b.st.units[target].hp;
    };
    const a = make([pearl(), seele], 1);
    const c = make([pearl(), seele], 1);
    addCertifiedBanger(c.ctx, 0, 5, 0); // 5 × 200 = 1000 抵禦值
    const plain = hit(a, 0, 100);
    const blocked = hit(c, 0, 100);
    expect(plain).toBeGreaterThan(10);
    expect(blocked).toBeCloseTo(plain * 0.4, 5); // 60% blocked
    expect(st(c).defendUsed).toBeCloseTo(blocked * 1.5, 5);
    // Consume whole 好活當賞 points once 200 抵禦值 are used up.
    st(c).defendUsed = 199;
    const before = certifiedBangerOf(c.ctx, 0);
    hit(c, 0, 100);
    expect(st(c).defendUsed).toBeLessThan(200);
    expect(certifiedBangerOf(c.ctx, 0)).toBe(before - 1);
    // Drain the pool: once no 好活當賞 is left the hits are no longer blocked.
    c.ctx.removeStatus(0, 'elation:banger');
    c.st.units[0].hp = c.st.units[0].maxHp; // keep her above 50% HP (no low-HP DR)
    st(c).defendUsed = 0;
    const after = hit(c, 0, 100);
    expect(after).toBeCloseTo(plain, 5);
    // Low-HP damage reduction: target at ≤ 50% HP takes 30% less (Talent Lv10 #4).
    const d = make([pearl(), seele], 1);
    const e = make([pearl(), seele], 1);
    e.st.units[1].hp = e.st.units[1].maxHp * 0.4;
    const full = hit(d, 1, 100);
    const low = hit(e, 1, 100);
    expect(low).toBeCloseTo(full * 0.7, 5);
    // Low-HP DR (30%) + 抵禦值 block (60%) combine multiplicatively (0.7 × 0.4 = 0.28), not additively (0.1).
    const both = make([pearl(), seele], 1);
    addCertifiedBanger(both.ctx, 0, 5, 0);
    both.st.units[1].hp = both.st.units[1].maxHp * 0.4;
    expect(hit(both, 1, 100)).toBeCloseTo(full * 0.28, 5);
  });

  it('Elation Skill 渲染理性，解構歡愉: marks every ally; the marked next attack adds Elation DMG of its element (15% at Lv10 with 2 Elation chars, ×2 at E4)', () => {
    const b = make([pearl(), yaoguang, seele]);
    const f = f0(b);
    const e0 = b.st.units[0].energy;
    const mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 200, { inAhaInstant: true, extraAhaTurn: false });
    // 2 Elation characters (真珠 + 爻光) → 15% at Elation Skill Lv10.
    expect(st(b).nextHitRatio).toBeCloseTo(0.15, 9);
    expect(b.st.units[0].energy).toBe(e0 + 5);
    for (const i of [0, 1, 2]) expect(b.ctx.status(i, 'pearl:nextHit')).toBeDefined();
    // 1102 (Quantum) attacks: extra Quantum Elation hit on the target using 真珠's 歡愉度 (10%) as floor.
    act(b, 2, { ability: 'basic', targets: [f] });
    const extra = hitsSince(b, mark, '渲染理性，解構歡愉');
    expect(extra).toHaveLength(1);
    // P = max(attacker 1102 0, 真珠 5 from A2 at 1102's turn start) — 好活當賞, not 笑點 (b.st.punchlines is 0 here).
    expect(certifiedBangerOf(b.ctx, 0)).toBe(5);
    expect(extra[0].data.base).toBeCloseTo(elation(b, 0.15, 0.1, 5), 3);
    expect(b.ctx.status(2, 'pearl:nextHit')).toBeUndefined();
    expect(b.ctx.status(1, 'pearl:nextHit')).toBeDefined();
    // E4: ratio ×2; with 4 Elation characters the multiplier is 40% (Lv10) → 80%.
    const e4 = make([pearl({ eidolon: 4 }), yaoguang, sparxie, aha]);
    invokeElationSkill(e4.ctx, 0, 0, { inAhaInstant: true, extraAhaTurn: false });
    expect(st(e4).nextHitRatio).toBeCloseTo(0.42 * 2, 9); // Lv11 (E3) 42% × 2 (E4)
    // E3/E5 raise the Elation Skill to Lv12: 2 Elation → 16.5%, E4 → 33%.
    const e5 = make([pearl({ eidolon: 5 }), yaoguang, seele]);
    invokeElationSkill(e5.ctx, 0, 0, { inAhaInstant: true, extraAhaTurn: false });
    expect(st(e5).nextHitRatio).toBeCloseTo(0.165 * 2, 9);
  });

  it('runs a full auto battle with Aeon ★ Aha without errors', () => {
    const b = make([pearl({ technique: true }), yaoguang, aha, seele], 2, { techniques: true });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 600 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '渲染理性，解構歡愉')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 180 Energy gauge and the 抵禦值 aura', () => {
    const defs = buildTeamDefs({ team: [pearl(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(180);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1503', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
