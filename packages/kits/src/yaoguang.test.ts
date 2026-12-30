import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { addCertifiedBanger, invokeElationSkill } from './elation.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const yg = (over: Record<string, unknown> = {}) => ({ characterId: '1502', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [yg(), seele], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = { fieldTurns: number; spSpent: Record<string, boolean> };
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

describe('Yao Guang (1502)', () => {
  it('Basic: 90% main + 30% adjacent (Lv6) Physical, 30 Energy and +1 SP; traces set 歡愉度 10%; A1 raises it by SPD ≥ 120', () => {
    const b = make();
    const f = f0(b);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1, 9); // ELATION trace bonus
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    const main = hitsSince(b, mark, '雀翎鳴鏑，過招有喜')[0];
    const adj = hitsSince(b, mark, '雀翎鳴鏑，過招有喜·相鄰')[0];
    expect(main.data.base).toBeCloseTo(b.ctx.stats(0).ATK! * 0.9, 3);
    expect(adj.data.base).toBeCloseTo(b.ctx.stats(0).ATK! * 0.3, 3);
    expect(b.st.units[0].energy).toBe(30);
    expect(b.st.sp).toBe(4);
    // A1 開屏有禮: at SPD 120 + 14 → 歡愉度 +30% + 14% = +44%.
    const c = make();
    c.defs[0].trace = { ...c.defs[0].trace, SPD_F: (c.defs[0].trace.SPD_F ?? 0) + 24 };
    c.ctx.touch(0);
    expect(c.ctx.stats(0).SPD).toBeCloseTo(134, 6);
    expect(c.ctx.stats(0).ELATION).toBeCloseTo(0.1 + 0.3 + 0.14, 9);
  });

  it('Skill: field 3 turns, allies gain 20% (Lv10) of her 歡愉度 and she gains 3 笑點 after Basic / Skill while it lasts', () => {
    const b = make();
    const f = f0(b);
    // Skill cast inside the opener: 30 Energy, −1 SP, then the Skill itself grants +3 笑點 (field is up).
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).fieldTurns).toBe(3);
    expect(b.st.units[0].energy).toBe(30);
    expect(b.st.punchlines).toBe(3);
    // Ally: 0.1 × 20% = 0.02; 爻光 herself: 0.1 × 1.2 = 0.12.
    expect(b.ctx.stats(1).ELATION).toBeCloseTo(0.1 * 0.2, 9);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.12, 9);
    // Basic in the field: its turn start ticks the field to 2, and the Basic adds +3 more 笑點.
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(st(b).fieldTurns).toBe(2);
    expect(b.st.punchlines).toBe(6);
    expect(b.ctx.status(1, 'yg:fieldEl')?.stats?.ELATION).toBeCloseTo(0.02, 9);
    // Next turn starts: 2 → 1 → 0 closes the field and the ally status.
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(st(b).fieldTurns).toBe(1);
    expect(b.ctx.status(1, 'yg:fieldEl')).toBeDefined();
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(st(b).fieldTurns).toBe(0);
    expect(b.ctx.status(1, 'yg:fieldEl')).toBeUndefined();
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1, 9);
    expect(b.ctx.status(0, 'yg:field')).toBeUndefined();
  });

  it('Talent 【大吉大利】: while she holds 好活當賞 an ally attack adds one Elation hit, a Skill-Point-spending attack adds a second; her higher 歡愉度 is used', () => {
    const b = make();
    const f = f0(b);
    // Without 好活當賞: no hit.
    let mark = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(hitsSince(b, mark, '大吉大利')).toHaveLength(0);
    addCertifiedBanger(b.ctx, 0, 5, 0);
    mark = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [f] });
    const one = hitsSince(b, mark, '大吉大利');
    expect(one).toHaveLength(1);
    // Talent Lv10: 20% Elation DMG; attacker 1102's 歡愉度 0 < 爻光's 10% → hers is used; P = Certified Banger (5).
    expect(one[0].data.base).toBeCloseTo(elation(b, 0.2, 0.1, 5), 3);
    // A Skill spends a Skill Point (and the Basic before it gained one): two triggers.
    mark = b.st.log.length;
    act(b, 1, { ability: 'skill', targets: [f] });
    expect(hitsSince(b, mark, '大吉大利')).toHaveLength(2);
    // E3 keeps Talent at Lv10 (20%); E5 raises Talent to Lv12 (22%).
    const e3 = make([yg({ eidolon: 3 }), seele]);
    addCertifiedBanger(e3.ctx, 0, 5, 0);
    const m3 = e3.st.log.length;
    act(e3, 1, { ability: 'basic', targets: [f0(e3)] });
    expect(hitsSince(e3, m3, '大吉大利')[0].data.base).toBeCloseTo(elation(e3, 0.2, 0.1, 5), 3);
    const e5 = make([yg({ eidolon: 5 }), seele]);
    addCertifiedBanger(e5.ctx, 0, 5, 0);
    const m5 = e5.st.log.length;
    act(e5, 1, { ability: 'basic', targets: [f0(e5)] });
    expect(hitsSince(e5, m5, '大吉大利')[0].data.base).toBeCloseTo(elation(e5, 0.22, 0.1, 5), 3);
  });

  it('Ultimate: +5 笑點, an Aha Instant counting a fixed 20 笑點 without consuming, allies RES PEN +20% (Lv10) for 3 turns', () => {
    const b = make();
    const pl0 = b.st.punchlines;
    b.st.units[0].energy = 180;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    // +5 from the Ultimate; the Aha Instant used fixed 20 and consumed nothing: her own Elation Skill (and the
    // 大吉大利 trigger after it, since 爻光 was not holding 好活當賞 → none) ran, leaving 笑點 at pl0 + 5.
    expect(b.st.punchlines).toBe(pl0 + 5);
    expect(b.ctx.status(1, 'yg:ultres')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(1, 'yg:ultres')?.remaining).toBe(3);
    expect(b.ctx.status(0, 'yg:ultres')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
    // The Aha Instant dealt her Elation Skill with the fixed 20 笑點 counted (P = 20).
    const es = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '贈君一卦，火樹銀花');
    expect(es.length).toBeGreaterThanOrEqual(2);
    expect((es[0].data as { base?: number }).base).toBeCloseTo(elation(b, 1.0, 0.1, 20), 3);
  });

  it('Elation Skill 贈君一卦，火樹銀花: 凶星低語 on every enemy (VULN +16%, 3 turns), 100% (Lv10) AoE + 5 × 20% bounces, A2 restores 1 SP and adds +60% CRIT DMG', () => {
    const b = make();
    const f = f0(b);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.6, 9); // A2
    const sp0 = b.st.sp;
    const mark = b.st.log.length;
    invokeElationSkill(b.ctx, 0, 30, { inAhaInstant: true, extraAhaTurn: false, ahaDamageTally: 0 });
    for (const t of [f, f + 1]) {
      expect(b.ctx.status(t, 'yg:omen')?.stats?.VULN).toBeCloseTo(0.16, 9);
      expect(b.ctx.status(t, 'yg:omen')?.remaining).toBe(3);
    }
    const aoe = hitsSince(b, mark, '贈君一卦，火樹銀花');
    expect(aoe).toHaveLength(2);
    expect(aoe[0].data.base).toBeCloseTo(elation(b, 1.0, 0.1, 30), 3);
    const bounces = hitsSince(b, mark, '贈君一卦，火樹銀花·彈射');
    expect(bounces).toHaveLength(5);
    expect(bounces[0].data.base).toBeCloseTo(elation(b, 0.2, 0.1, 30), 3);
    expect(b.st.sp).toBe(sp0 + 1); // A2
    // E6: her Elation Skill multipliers ×2.
    const e6 = make([yg({ eidolon: 6 }), seele]);
    const mark6 = e6.st.log.length;
    invokeElationSkill(e6.ctx, 0, 0, { inAhaInstant: true, extraAhaTurn: false, ahaDamageTally: 0 });
    // Elation Skill Lv12 at E6 (E3 +1, E5 +1 → 110% AoE), E6 doubles it and adds MERRYMAKE +25%.
    expect(hitsSince(e6, mark6, '贈君一卦，火樹銀花')[0].data.base).toBeCloseTo(elation(e6, 1.1 * 2, 0.1, 0, 0.25), 3);
  });

  it('technique auto-casts the Skill at battle start; E1 / E2 / E6 and the ascension aftershock (150229)', () => {
    const t = make([yg({ technique: true }), seele], 2, { techniques: true });
    expect(st(t).fieldTurns).toBe(3);
    expect(t.st.sp).toBe(3); // no Skill Point spent
    // E1: the team aura makes Elation DMG ignore 20% DEF; E2: field gives allies SPD +12% and another +16% 歡愉度.
    const e2 = make([yg({ eidolon: 2 }), seele]);
    const spdBefore = e2.ctx.stats(0).SPD!;
    act(e2, 0, { ability: 'skill', targets: [] });
    expect(e2.ctx.stats(1).ELATION).toBeCloseTo(0.1 * 0.2 + 0.16, 9);
    // E2 「我方全体目标速度提高12%」 includes Yaoguang herself (12% of base SPD).
    expect(e2.ctx.stats(0).SPD!).toBeGreaterThan(spdBefore);
    expect(e2.ctx.stats(0).SPD!).toBeCloseTo(spdBefore + 0.12 * 101, 4);
    const spdBuff = e2.ctx.status(1, 'yg:fieldEl')?.stats?.SPD_P ?? 0;
    expect(spdBuff).toBeCloseTo(0.12, 9);
    expect(e2.ctx.stats(0).ELATION).toBeCloseTo(0.1 * 1.2 + 0.16, 9);
    // E6: allies' Elation DMG 增笑 +25% while she is on the field; her Elation Skill ×2 tested above.
    const e6 = make([yg({ eidolon: 6 }), seele]);
    expect(e6.ctx.status(1, 'yg:e6')?.stats?.MERRYMAKE).toBeCloseTo(0.25, 9);
    // E1 aura: in a battle with an E1 爻光, 阿哈's Elation hit ignores 20% DEF (compare breakdown.defMulti).
    const e1 = make([yg({ eidolon: 1 }), { characterId: '1511', technique: false }]);
    const plain = make([yg(), { characterId: '1511', technique: false }]);
    const defMulti = (x: Battle): number => x.ctx.hit(1, f0(x), { element: 'Quantum', kind: 'elation', elationScaling: 1, punchlines: 0, name: 'probe' })[0].breakdown.defMulti;
    expect(defMulti(e1)).toBeGreaterThan(defMulti(plain));
    // 歡愉萬相★心靈感應: when the Elation path is ascended, the Ultimate restores 12 Energy (tier 1) and grants 10 爽點.
    const asc = make([yg(), { characterId: '1511', technique: false }]);
    asc.ctx.apply(1, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, 1);
    asc.st.units[0].energy = 180;
    advance(asc, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    expect(asc.st.units[0].energy).toBeCloseTo(5 + 12 + 5, 6); // ult's own 5 + ascension 12 + her Elation Skill's 5
    expect((asc.st.units[0].statuses.find((s) => s.id === 'elation:banger')?.stacks ?? 0)).toBeGreaterThanOrEqual(10);
  });

  it('runs a full auto battle with Aeon ★ Aha without errors', () => {
    const b = make([yg(), { characterId: '1511', technique: false }], 1, { startEnergyRatio: 0 });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 500 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '贈君一卦，火樹銀花')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 180 Energy gauge and the shared 阿哈 action-bar unit', () => {
    const defs = buildTeamDefs({ team: [yg(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(180);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1502', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
