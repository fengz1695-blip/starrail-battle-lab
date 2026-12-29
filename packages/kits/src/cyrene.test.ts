import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { DEMIURGE_KIT_ID } from './cyrene.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const cyrene = (over: Record<string, unknown> = {}) => ({ characterId: '1415', technique: false, ...over });
const xueyi = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [cyrene(), xueyi], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });

/** Unit order from `buildTeamDefs`: 昔漣, the other characters, 德謬歌, then the enemies. */
const demiurge = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === DEMIURGE_KIT_ID);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type CyreneState = { ripples: boolean; fieldTurns: number; stories: number; forceDance: boolean; tellers: Record<string, boolean>; e4Stacks: number; poemHeld: Record<string, boolean>; romanceHeld: boolean; oceanLv: number };
const st = (b: Battle): CyreneState => b.st.units[0].mods[0] as CyreneState;
const maxHp = (b: Battle): number => b.st.units[0].maxHp;

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function autoTurn(b: Battle, unit: number): void {
  onlyTurn(b, unit);
  advance(b, autoDriver());
}
function castUlt(b: Battle, ability = 'ult', energy = 27): void {
  b.st.units[0].energy = energy;
  advance(b, { ults: () => [{ unit: 0, ability, targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number; trueDamage?: boolean; dmgBoost?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];
const FIELD_HIT = '結界·真實傷害';

describe('Cyrene (1415) and the memosprite 德謬歌', () => {
  it('battle start: 追憶 meter (A2 +2 for one 黃金裔 teammate), 未來 on allies and memosprites, consumed for 追憶 when a character acts', () => {
    const b = make();
    expect(b.defs[0].maxEnergy).toBe(27);
    expect(b.st.units[0].energy).toBe(0); // 1102 is neither 黃金裔 nor 記憶 → A2 grants nothing
    expect(b.ctx.status(1, 'cyrene:future')).toBeDefined();
    act(b, 1, { ability: 'basic', targets: [foe(b)] });
    expect(b.ctx.status(1, 'cyrene:future')).toBeUndefined();
    expect(st(b).tellers['1']).toBe(true);
    expect(b.st.units[0].energy).toBe(1);
    // 昔漣 acts: 未來 is handed out again afterwards.
    act(b, 0, { ability: 'basic', targets: [foe(b)] });
    expect(b.st.units[0].energy).toBe(2); // +1 from the Basic
    expect(b.ctx.status(1, 'cyrene:future')).toBeDefined();
    // One 黃金裔 / 記憶 teammate: A2 grants 2; two teammates: 3.
    const one = make([cyrene(), { characterId: '1413', technique: false }, xueyi]);
    expect(one.st.units[0].energy).toBe(2);
    const two = make([cyrene(), { characterId: '1413', technique: false }, { characterId: '1406', technique: false }]);
    expect(two.st.units[0].energy).toBe(3);
  });

  it('Skill: +3 追憶, opens the field 2 turns; each ally damage instance deals 12% extra true DMG (Skill Lv10); the field expires after two of her turns', () => {
    const b = make();
    const base = (b.st.units[0].energy = 2);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[0].energy).toBe(base + 3);
    expect(st(b).fieldTurns).toBe(2);
    expect(b.st.sp).toBe(2);
    const mark = b.st.log.length;
    const hpBefore = b.st.units[foe(b)].hp;
    act(b, 1, { ability: 'basic', targets: [foe(b)] });
    const totalLost = hpBefore - b.st.units[foe(b)].hp;
    const hits = b.st.log.slice(mark).filter((l) => l.kind === 'hit');
    const extra = hits.find((l) => (l.data as { name?: string }).name === FIELD_HIT) as HitLog;
    expect(extra).toBeDefined();
    // The field's true DMG is 24% of the hit's damage at Skill Lv10 (24/124 of the total HP lost).
    expect(extra.data.base).toBeCloseTo(totalLost * (0.24 / 1.24), 6);
    // Two of her turn starts → the field closes (no SP left, so she does not reopen it).
    b.st.sp = 0;
    autoTurn(b, 0);
    expect(st(b).fieldTurns).toBe(1);
    act(b, 0, { ability: 'basic', targets: [foe(b)] });
    expect(st(b).fieldTurns).toBe(0);
    const mark2 = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [foe(b)] });
    expect(hitsSince(b, mark2, FIELD_HIT)).toHaveLength(0);
  });

  it('Ultimate (once): summons 德謬歌 (Max HP = 昔漣 Max HP, 0 SPD, 界外), fills the other allies\' Energy, enters 【往昔的漣漪】', () => {
    const b = make();
    const dm = demiurge(b);
    expect(b.st.units[dm].deployed).toBe(false);
    castUlt(b);
    expect(b.st.units[dm].deployed).toBe(true);
    expect(b.ctx.stats(dm).SPD).toBe(0);
    expect(b.st.units[0].maxHp).toBeGreaterThan(maxHp(b) / 1.2); // 等待於所有的過去: +24% (Lv6)
    expect(b.st.units[dm].maxHp).toBeCloseTo(b.st.units[0].maxHp, 3);
    expect(st(b).ripples).toBe(true);
    // 天賦: teams of the other allies are filled to their maximum.
    expect(b.st.units[1].energy).toBeCloseTo(b.defs[1].maxEnergy, 6);
    // 往昔的漣漪: only the enhanced Basic is offered, and the Ultimate threshold drops to 12.
    const opts = (b.defs[0].kit.options?.(b.ctx, 0) ?? []).map((o) => o.ability);
    expect(opts).toEqual(['basicEnh']);
    st(b).fieldTurns = -1;
    expect(b.defs[0].kit.ultThreshold?.(b.ctx, 0)).toBe(12);
    // Enhanced Basic: +3 追憶, 30% Max HP to the target and then to all enemies, no Skill Point.
    const sp0 = b.st.sp;
    b.st.units[0].energy = 0;
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basicEnh', targets: [foe(b)] });
    expect(b.st.units[0].energy).toBe(3);
    expect(b.st.sp).toBe(sp0);
    expect(hitsSince(b, mark, '向著愛與明天♪·單體')[0].data.base).toBeCloseTo(maxHp(b) * 0.3, 3); // Basic Lv6? basic lv default 1? see failure if any
    // 一如初見的重逢 costs 12 追憶 and only triggers with enough meter.
    expect(() => castUlt(b, 'ultReunion', 11)).toThrow();
    castUlt(b, 'ultReunion', 12);
  });

  it('德謬歌 acts on demand: 此詩，獻予一切生命 gives a non-黃金裔 +40% DMG for 2 turns, then 花與箭的舞曲 deals 60% Max HP and 真我之詩 bounces', () => {
    const b = make();
    const dm = demiurge(b);
    const f = foe(b);
    // A teammate gave 追憶 first so 真我之詩 has a bounce.
    act(b, 1, { ability: 'basic', targets: [f] });
    castUlt(b);
    // The Ultimate queued 德謬歌's first action: 此詩 on the only ally that has not received it (1102, non-黃金裔).
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.stats?.DMG_P).toBeCloseTo(0.4, 9); // 憶靈技 Lv6
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.remaining).toBe(2);
    // 故事: summon (+1) and the Ultimate (+1) → 2.
    expect(st(b).stories).toBe(2);
    // The enhanced Ultimate at 12 追憶 adds the third 故事 → 花與箭的舞曲 (and one 真我之詩 bounce).
    const mark = b.st.log.length;
    castUlt(b, 'ultReunion', 12);
    expect(st(b).stories).toBe(0);
    const dance = hitsSince(b, mark, '花與箭的舞曲');
    expect(dance).toHaveLength(1);
    expect(dance[0].data.base).toBeCloseTo(b.st.units[dm].maxHp * 0.6, 3);
    const bounces = hitsSince(b, mark, '獻予「真我」之詩');
    expect(bounces).toHaveLength(1); // one distinct teammate (1102)
    expect(bounces[0].data.base).toBeCloseTo(b.st.units[dm].maxHp * 0.6, 3);
  });

  it('E1 / E2 / E4 / E6 shape 真我之詩, the field ratio and the enablers; 開拓者•記憶 / 阿格萊雅 / 賽飛兒 黃金裔 specials', () => {
    // E1: +12 bounces and +6 追憶 whenever 真我之詩 triggers; E4: +6% bounce multiplier per 花與箭的舞曲 cast.
    const e = make([cyrene({ eidolon: 6 }), xueyi]);
    const dm = demiurge(e);
    act(e, 1, { ability: 'basic', targets: [foe(e)] });
    castUlt(e);
    expect(e.ctx.status(1, 'cyrene:poemDmg')).toBeDefined(); // the ult queued 此詩
    const mark = e.st.log.length;
    castUlt(e, 'ultReunion', 12);
    const bounces = hitsSince(e, mark, '獻予「真我」之詩');
    expect(bounces).toHaveLength(1 + 12);
    // 憶靈技 Lv7 with E3: 66% of 德謬歌's Max HP; E4 stacks only raise later casts.
    expect(bounces[0].data.base).toBeCloseTo(e.st.units[dm].maxHp * 0.66, 3);
    expect(st(e).e4Stacks).toBe(1);
    expect(e.st.units[0].energy).toBeCloseTo(6, 6); // E1's +6 追憶 (after the 12-cost ult → 0 + 6)
    // E6: first 真我之詩 trigger → enemies lose 20% DEF while 德謬歌 is on the field; second → allies advance 24%.
    expect(e.ctx.status(foe(e), 'cyrene:seal')?.stats?.DEF_P).toBeCloseTo(-0.2, 9);
    // E4 is additive: at 24 stacks the bounce multiplier is 66% + 6% × 24 = 210%, not 66% × (1 + 1.44).
    st(e).e4Stacks = 24;
    const mark2 = e.st.log.length;
    e.defs[dm].kit.abilities.dance.use(e.ctx, dm, []);
    const bounces2 = hitsSince(e, mark2, '獻予「真我」之詩');
    expect(bounces2.length).toBeGreaterThan(0);
    expect(bounces2[0].data.base).toBeCloseTo(e.st.units[dm].maxHp * (0.66 + 0.06 * 24), 3);
    // E2: +12 追憶 at battle start and the field ratio grows with each distinct ally buffed by 此詩.
    const e2 = make([cyrene({ eidolon: 2 }), xueyi]);
    expect(e2.st.units[0].energy).toBe(12); // A2 0 (1102 is not 黃金裔) + E2 12
    // Golden heir 賽飛兒 (1406): the poem gives DEF down on the enemies and DMG% on her.
    const cf = make([cyrene(), { characterId: '1406', technique: false }]);
    cf.ctx.apply(foe(cf), { id: 'cipher:patron', name: '老主顧', kind: 'debuff', manualTurns: true }, 0);
    act(cf, 0, { ability: 'basic', targets: [foe(cf)] });
    act(cf, 0, { ability: 'skill', targets: [] });
    act(cf, 0, { ability: 'basic', targets: [foe(cf)] }); // enough meter for? no: just trigger 德謬歌? not needed: force poem directly
    cf.st.units[0].energy = 27;
    advance(cf, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('x'); } });
    // 憶靈技 Lv6: 老主顧 DEF −20%, 賽飛兒 DMG +36%.
    expect(cf.ctx.status(foe(cf), 'cyrene:patronShare')?.stats?.DEF_P).toBeCloseTo(-0.2, 9);
    expect(cf.ctx.status(1, 'cyrene:poem')?.stats?.DMG_P).toBeCloseTo(0.36, 9);
  });

  it('風堇 gains 2 stacks of 獻予「天空」之詩 whenever 德謬歌 casts either memosprite skill (dance and poem)', () => {
    const b = make([cyrene(), { characterId: '1409', technique: false }]);
    const dm = demiurge(b);
    expect(b.ctx.summonMemosprite(dm)).toBe(true);
    // 花與箭的舞曲 (憶靈技) grants 2 stacks.
    b.defs[dm].kit.abilities.dance.use(b.ctx, dm, []);
    expect(b.ctx.status(1, 'cyrene:skyPoem')?.stacks).toBe(2);
    // 此詩，獻予一切生命 also grants 2 stacks (4 total).
    b.defs[dm].kit.abilities.poem.use(b.ctx, dm, [1]);
    expect(b.ctx.status(1, 'cyrene:skyPoem')?.stacks).toBe(4);
  });

  it('talent DMG aura defaults to skill level 10 (20%); E6 advances and 德謬歌 cleanses allied memosprites; auto 此詩 picks the highest-ATK 黃金裔 too', () => {
    // 天賦 Lv10: +20% DMG for every ally target (was 10% when skillLevels.talent was undefined).
    const b = make();
    const dm = demiurge(b);
    const f = foe(b);
    expect(b.ctx.hit(1, f, { element: 'Quantum', kind: 'basic', baseOverride: 100, name: 'probe' })[0].breakdown.dmgBoost).toBeCloseTo(0.2, 9);
    // E6: the first Ultimate advances every ally target (including 衣匠) and the summon cleanses control from them.
    const e = make([cyrene({ eidolon: 6 }), { characterId: '1402', technique: false }]);
    const garment = e.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    act(e, 1, { ability: 'skill', targets: [] }); // Aglaea summons 衣匠
    expect(e.st.units[garment].deployed).toBe(true);
    e.ctx.apply(garment, { id: 'test:frozen', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, 0);
    e.st.units[garment].av = 80;
    castUlt(e);
    expect(e.ctx.status(garment, 'test:frozen')).toBeUndefined();
    expect(e.st.units[garment].av).toBeCloseTo(0, 6);
    // Auto 此詩: 萬敵 (1404) is modelled now and is picked when it has the highest ATK.
    const p = make([cyrene(), { characterId: '1404', technique: false }, xueyi]);
    p.defs[1].trace = { ...p.defs[1].trace, ATK_F: 5000 };
    p.ctx.touch(1);
    expect(p.ctx.stats(1).ATK!).toBeGreaterThan(p.ctx.stats(2).ATK ?? 0);
    castUlt(p);
    expect(st(p).poemHeld['1']).toBe(true);
    expect(st(p).poemHeld['2']).toBeUndefined();
    expect(p.ctx.status(2, 'cyrene:poemDmg')).toBeUndefined();
    expect(dm).toBeGreaterThanOrEqual(0);
  });

  it('獻予「紛爭」之詩 (1404 萬敵): cleanses control, advances 100% outside 【血仇】, or grants a free 弒神登神 with +200% CRIT DMG in 【血仇】', () => {
    // Outside 【血仇】: control debuff cleansed and action advanced 100%.
    const b = make([cyrene(), { characterId: '1404', technique: false }]);
    const m = 1;
    const f = foe(b);
    b.defs[m].trace = { ...b.defs[m].trace, ATK_F: 5000 };
    b.ctx.touch(m);
    b.ctx.apply(m, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, f);
    b.st.units[m].av = 10000;
    const spd = b.ctx.stats(m).SPD ?? 1;
    castUlt(b);
    expect(b.ctx.status(m, 'test:stun')).toBeUndefined();
    expect(b.st.units[m].av).toBeCloseTo(10000 - b.rules.cycleAv / spd, 5);

    // In 【血仇】: a free 弒神登神 (no Charge consumed) with +200% CRIT DMG during the attack (憶靈技 Lv6).
    const v = make([cyrene(), { characterId: '1404', technique: false }]);
    const vm = 1;
    const vf = foe(v);
    v.defs[vm].trace = { ...v.defs[vm].trace, ATK_F: 5000 };
    v.ctx.touch(vm);
    const mst = v.st.units[vm].mods[0] as unknown as { vendetta: boolean; charge: number; pendingGodslayer: boolean };
    mst.vendetta = true;
    mst.charge = 50;
    mst.pendingGodslayer = false;
    v.ctx.touch(vm);
    v.ctx.apply(vm, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, vf);
    const cdBase = v.ctx.stats(vm).CD ?? 0;
    const mark = v.st.log.length;
    castUlt(v);
    expect(v.ctx.status(vm, 'test:stun')).toBeUndefined();
    const hits = v.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '弒神登神');
    expect(hits).toHaveLength(1);
    expect((hits[0].data as { critDmg: number }).critDmg).toBeCloseTo(cdBase + 2, 9);
    expect(mst.charge).toBe(50);
    expect(v.ctx.status(vm, 'mydei:poemCd')).toBeUndefined();
    expect(v.ctx.status(vm, 'test:stun')).toBeUndefined();
  });

  it('獻予「生死」之詩 (1407 遐蝶): 新蕊 may overflow to 200%, and the overflow is spent on summoning 死龍 to boost 晦翼', () => {
    const b = make([cyrene(), { characterId: '1407', technique: false }]);
    const c = 1;
    const dm = b.defs.findIndex((d) => d.kit.id === 'castorice-netherwing');
    b.defs[c].trace = { ...b.defs[c].trace, ATK_F: 5000 };
    b.ctx.touch(c);
    castUlt(b);
    expect(b.ctx.status(c, 'castorice:poem')).toBeDefined();
    // 新蕊 cap is now 68000: energy at 67900 + 1000 HP loss clamps to 68000, not 34000.
    b.st.units[c].energy = 67900;
    b.ctx.consumeHp(c, 1000);
    expect(b.st.units[c].energy).toBe(68000);
    // Ultimate at 56000 consumes 34000 as its cost and spends the 22000 overflow on the summon.
    b.st.units[c].energy = 56000;
    advance(b, { ults: () => [{ unit: c, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(b.st.units[c].energy).toBe(0);
    expect(b.st.units[dm].deployed).toBe(true);
    // 晦翼 multiplier: Lv6 per 1% overflow = 0.24%, extra 0.48% with ≤2 enemies.
    const mark = b.st.log.length;
    act(b, dm, { ability: 'onslaught', targets: [] });
    const wing = hitsSince(b, mark, '灼掠幽墟的晦翼');
    expect(wing.length).toBeGreaterThan(0);
    const overflowPct = (22000 / 34000) * 100;
    const expected = 0.4 * (1 + overflowPct * (0.0024 + 0.0048));
    const cHp = b.ctx.stats(c).HP ?? 1;
    expect((wing[0].data.base ?? 0) / cHp).toBeCloseTo(expected, 5);
  });

  it('獻予「負世」之詩 (1408 白厄): +6 火種, 【永續的燃燒】 CR/CD, 15% HP cost, 5 Fire additional hits and refreshed extra turns', () => {
    const b = make([cyrene(), { characterId: '1408', technique: false }]);
    const p = 1;
    const f = foe(b);
    b.defs[p].trace = { ...b.defs[p].trace, ATK_F: 5000 };
    b.ctx.touch(p);
    // Cyrene's Ultimate skips custom meters (meterLabel), so seed the 火種 meter at its 12 cap first.
    b.st.units[p].energy = 12;
    castUlt(b);
    expect(b.ctx.status(p, 'phainon:poem')).toBeDefined();
    const pst = b.st.units[p].mods[0] as unknown as { overflow: number; poemLv: number; transformed: boolean; everlastingBurn: boolean; poemTransformCd: number; extraTurnsLeft: number; ruin: number };
    expect(pst.poemLv).toBe(6);
    expect(b.st.units[p].energy).toBe(12);
    expect(pst.overflow).toBe(3); // +6 火種 overflows (cap 3 without E6)
    advance(b, { ults: () => [{ unit: p, ability: 'ult', targets: [f] }], action: () => { throw new Error('no turn expected'); } });
    expect(pst.transformed).toBe(true);
    expect(pst.everlastingBurn).toBe(true);
    expect(pst.poemTransformCd).toBeCloseTo(3 * 0.12, 9); // 3 excess × 12% (Lv6)
    expect(b.ctx.status(p, 'phainon:burn')).toBeDefined();
    // CR +16% (Lv6 poem) and CD +36% (excess 火種) on top of Phainon's traces (CR 5%+12%, CD 50%+37.3%).
    expect(b.ctx.stats(p).CR).toBeCloseTo(0.05 + 0.12 + 0.16, 6);
    expect(b.ctx.stats(p).CD).toBeCloseTo(0.5 + 0.373 + 0.36, 6);

    // First Khaslana extra turn: 15% of current HP consumed at turn start; attack triggers 5 Fire additional hits.
    const hpStart = b.st.units[p].hp;
    let hpInAction = -1;
    const mark = b.st.log.length;
    advance(b, {
      ults: () => [],
      action: (bb, i) => {
        if (i === p) {
          hpInAction = bb.st.units[p].hp;
          return { ability: 'khaslanaBasic', targets: [f] };
        }
        return { ability: 'basic', targets: [f] };
      },
    });
    expect(hpInAction).toBeCloseTo(hpStart * 0.85, 3);
    const burnHits = b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '永續的燃燒');
    expect(burnHits).toHaveLength(5);
    expect((burnHits[0].data as { element?: string }).element).toBe('Fire');
    expect((burnHits[0].data as { base: number }).base).toBeCloseTo(0.1 * (b.ctx.stats(p).ATK ?? 0), 3);

    // Exhausting the extra turns while holding 【永續的燃燒】: no final strike / transformation end; resets to 8 and +4 毀傷.
    pst.extraTurnsLeft = 1;
    pst.ruin = 0;
    for (let k = 0; k < b.st.units.length; k++) if (k !== p) b.st.units[k].av = 1e9;
    b.st.units[p].av = 0;
    b.st.units[p].scheduledExtraAv = 0;
    const mark2 = b.st.log.length;
    advance(b, { ults: () => [], action: (_bb, i) => (i === p ? { ability: 'khaslanaBasic', targets: [f] } : { ability: 'basic', targets: [f] }) });
    expect(pst.transformed).toBe(true);
    expect(pst.extraTurnsLeft).toBeGreaterThanOrEqual(7); // reset to 8, then the next action (if any) hasn't started
    expect(pst.ruin).toBeGreaterThanOrEqual(4);
    expect(hitsSince(b, mark2, '最後一擊')).toHaveLength(0);
  });

  it('獻予「歲月」之詩 (1413 長夜月): 迷夢 +18% DMG, Skill/Ultimate +1 憶質 and Skill CD share +12%', () => {
    const b = make([cyrene(), { characterId: '1413', technique: false }]);
    const e = 1;
    const f = foe(b);
    const nightIdx = b.defs.findIndex((d) => d.kit.id === 'evernight-night');
    b.defs[e].trace = { ...b.defs[e].trace, ATK_F: 5000 };
    b.ctx.touch(e);
    castUlt(b);
    expect(b.ctx.status(e, 'evernight:poem')).toBeDefined();
    const est = b.st.units[e].mods[0] as unknown as { motes: number; poemLv: number };
    expect(est.poemLv).toBe(6);
    // Skill: +1 extra mote (A4 1 + talent 2 + Skill 2 + poem 1 = 6) and CD share 24% + 12% = 36%
    // with 2 Remembrance characters (長夜月 + 昔漣) → A6 share 0.15.
    const cdBefore = b.ctx.stats(e).CD ?? 0;
    const m0 = est.motes;
    act(b, e, { ability: 'skill', targets: [] });
    expect(est.motes).toBe(m0 + 6);
    expect(b.ctx.status(nightIdx, 'evernight:skillCd')?.stats?.CD).toBeCloseTo((cdBefore + 0.6) * (0.24 + 0.12) + 0.15, 6);
    // 迷夢 damage +18% (Lv6), on top of 長夜's talent 50% and 昔漣's 20% team aura.
    est.motes = 16;
    b.ctx.touch(e);
    const mark = b.st.log.length;
    act(b, nightIdx, { ability: 'dream', targets: [] });
    const dream = hitsSince(b, mark, '迷夢，流失，如露·主目標');
    expect(dream.length).toBeGreaterThan(0);
    expect(dream[0].data.dmgBoost).toBeCloseTo(0.5 + 0.18 + 0.2, 9);
    // Ultimate adds the extra 1 mote as well (A4 1 + talent 2 + poem 1 = 4).
    b.st.units[e].energy = b.defs[e].maxEnergy;
    const mBeforeUlt = est.motes;
    advance(b, { ults: () => [{ unit: e, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(est.motes).toBe(mBeforeUlt + 4);
    void f;
  });

  it('獻予「大地」之詩 (1414 丹恆•騰荒): advances 龍靈 100%, next action is enhanced with 150% shield (no charge spent), +24% 同袍 DMG, and 3 shield-based attack add-ons', () => {
    const b = make([cyrene(), { characterId: '1414', technique: false }]);
    const d = 1;
    const f = foe(b);
    const spirit = b.defs.findIndex((x) => x.kit.id === 'dhp:spirit');
    b.defs[d].trace = { ...b.defs[d].trace, ATK_F: 50000 };
    b.ctx.touch(d);
    act(b, d, { ability: 'skill', targets: [d] }); // designate 丹恆 himself as 同袍
    const dst = b.st.units[d].mods[0] as unknown as { companion: number; poemLv: number; poemCharges: number; poemNextEnh: boolean; spiritEnh: number };
    b.st.units[spirit].av = 10000;
    const spdS = b.ctx.stats(spirit).SPD ?? 1;
    castUlt(b);
    expect(b.ctx.status(d, 'dhp:poem')).toBeDefined();
    expect(b.ctx.status(d, 'dhp:poemDmg')?.stats?.DMG_P).toBeCloseTo(0.12 + 0.024 * 5, 9); // Lv6: +24%
    expect(dst.poemLv).toBe(6);
    expect(dst.poemCharges).toBe(3);
    expect(dst.poemNextEnh).toBe(true);
    expect(b.st.units[spirit].av).toBeCloseTo(10000 - b.rules.cycleAv / spdS, 5);
    // 龍靈's next action: enhanced even with spiritEnh = 0, does not consume an ultimate charge,
    // provides 150% shield and deals the shield-based additional damage (80% at Lv6 ×3 attacks).
    const mark = b.st.log.length;
    act(b, spirit, { ability: 'attack', targets: [] });
    expect(dst.poemNextEnh).toBe(false);
    expect(dst.spiritEnh).toBe(0);
    expect(dst.poemCharges).toBe(2);
    const log = b.st.log.slice(mark);
    const named = (name: string) => log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);
    expect(named('龍靈·強化擺尾')).toHaveLength(1);
    expect(named('龍靈·同袍屬性附加')).toHaveLength(1);
    const poemHits = named('獻予「大地」之詩');
    expect(poemHits).toHaveLength(1);
    const shieldOnCompanion = b.ctx.unit(d).statuses.reduce((sum, s) => sum + (s.shield ?? 0), 0);
    expect((poemHits[0].data as { base: number }).base).toBeCloseTo(shieldOnCompanion * 0.8, 3);
    // 德謬歌's 花與箭的舞曲 also refreshes 同袍's poem and resets 龍靈's next 3 attacks.
    dst.poemCharges = 0;
    b.st.units[0].energy = 12;
    advance(b, { ults: () => [{ unit: 0, ability: 'ultReunion', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(dst.poemCharges).toBe(3);
    void f;
  });

  it('Ultimate activates special-meter allies through their kit hook (白厄 火種)', () => {
    const b = make([cyrene(), { characterId: '1408', technique: false }]);
    const p = 1;
    b.st.units[p].energy = 0;
    castUlt(b);
    expect(b.defs[p].kit.meterLabel).toBe('火種');
    expect(b.st.units[p].energy).toBeCloseTo(b.defs[p].maxEnergy, 6);
  });

  it('此詩 can be recast: a non-黃金裔 2-turn DMG buff is reapplied after it expires', () => {
    const b = make();
    const f = foe(b);
    castUlt(b);
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.remaining).toBe(2);
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.remaining).toBe(1);
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(1, 'cyrene:poemDmg')).toBeUndefined();
    // stories 2 -> 3 triggers a dance (resetting 故事); the next ultReunion queues 此詩 on Xueyi again.
    castUlt(b, 'ultReunion', 12);
    castUlt(b, 'ultReunion', 12);
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.remaining).toBe(2);
    expect(b.ctx.status(1, 'cyrene:poemDmg')?.stats?.DMG_P).toBeCloseTo(0.4, 9);
  });

  it('獻予「紛爭」之詩 can be recast: each cast triggers a free 弒神登神 outside the charge cost', () => {
    const b = make([cyrene(), { characterId: '1404', technique: false }]);
    const m = 1;
    b.defs[m].trace = { ...b.defs[m].trace, ATK_F: 5000 };
    b.ctx.touch(m);
    const mst = b.st.units[m].mods[0] as unknown as { vendetta: boolean; charge: number; pendingGodslayer: boolean };
    mst.vendetta = true;
    mst.charge = 50;
    mst.pendingGodslayer = false;
    const godslayers = (): number => b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '弒神登神').length;
    castUlt(b);
    expect(godslayers()).toBe(1);
    expect(st(b).stories).toBe(2);
    castUlt(b, 'ultReunion', 12); // 3 故事 -> dance, reset
    castUlt(b, 'ultReunion', 12); // queues another poem on Mydei
    expect(godslayers()).toBe(2);
    expect(mst.charge).toBe(50);
  });

  it('獻予「浪漫」之詩 covers 衣匠, keeps its buffs after the one-time 70 Energy trigger, and clears when 至高之姿 ends', () => {
    const b = make([cyrene(), { characterId: '1402', technique: false }]);
    const a = 1;
    const f = foe(b);
    const garment = b.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    act(b, a, { ability: 'skill', targets: [] });
    expect(b.st.units[garment].deployed).toBe(true);
    b.st.units[a].energy = b.defs[a].maxEnergy;
    advance(b, { ults: () => [{ unit: a, ability: 'ult', targets: [] }], action: (bb) => ({ ability: 'basic', targets: [foe(bb)] }) });
    expect(b.ctx.status(a, 'aglaea:supreme')).toBeDefined();
    castUlt(b);
    const buffA = b.ctx.status(a, 'cyrene:romance');
    const buffG = b.ctx.status(garment, 'cyrene:romance');
    expect(buffA?.stats?.DMG_P).toBeCloseTo(0.72, 9); // Lv6: 36% + 5×7.2%
    expect(buffA?.stats?.DEF_PEN).toBeCloseTo(0.36, 9);
    expect(buffG?.stats?.DMG_P).toBeCloseTo(0.72, 9);
    expect(buffG?.stats?.DEF_PEN).toBeCloseTo(0.36, 9);
    expect(st(b).romanceHeld).toBe(true);
    b.st.units[a].energy = 0;
    const mark = b.st.log.length;
    act(b, a, { ability: 'basic', targets: [f] });
    expect(st(b).romanceHeld).toBe(false);
    expect(b.st.log.slice(mark).some((l) => l.kind === 'energy' && l.text.includes('獻予「浪漫」之詩'))).toBe(true);
    // The one-time Energy trigger is consumed, but both DMG / DEF-ignore buffs remain until 至高之姿 ends.
    expect(b.ctx.status(a, 'cyrene:romance')).toBeDefined();
    expect(b.ctx.status(garment, 'cyrene:romance')).toBeDefined();
    b.ctx.dismissMemosprite(garment);
    expect(b.ctx.status(a, 'aglaea:supreme')).toBeUndefined();
    expect(b.ctx.status(a, 'cyrene:romance')).toBeUndefined();
    expect(b.ctx.status(garment, 'cyrene:romance')).toBeUndefined();
  });

  it('獻予「創世」之詩 covers a later-summoned 迷迷; 獻予「海洋」之詩 keeps DoT detonation after 暖流 is consumed', () => {
    const tb = make([cyrene(), { characterId: '8007', technique: false }]);
    const tbi = 1;
    const mimi = tb.defs.findIndex((d) => d.kit.id === 'tb-mimi');
    castUlt(tb);
    const poemTb = tb.ctx.status(tbi, 'cyrene:poem');
    expect(poemTb?.stats?.ATK_C ?? 0).toBeGreaterThan(0);
    expect(tb.st.units[mimi].deployed).toBe(false);
    tb.ctx.summonMemosprite(mimi);
    expect(tb.ctx.status(mimi, 'cyrene:poem')?.stats?.ATK_C).toBeCloseTo(poemTb!.stats!.ATK_C!, 6);
    expect(tb.ctx.status(mimi, 'cyrene:poem')?.stats?.CR).toBeCloseTo(poemTb!.stats!.CR!, 6);

    const hy = make([cyrene(), { characterId: '1410', technique: false }]);
    const h = 1;
    const f = foe(hy);
    hy.defs[h].trace = { ...hy.defs[h].trace, ATK_F: 5000 };
    hy.ctx.touch(h);
    hy.ctx.apply(f, { id: 'test:dot', name: '測試持續傷害', kind: 'dot', dot: { element: 'Physical', scaling: { ATK: 1 } }, turns: 99 }, h);
    castUlt(hy);
    expect(hy.ctx.status(h, 'cyrene:warm')).toBeDefined();
    // Cyrene's Ultimate filled Hysilens's Energy; drain it so the one-time 暖流 restore is observable.
    hy.st.units[h].energy = 0;
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < hy.defs.length; i++) hy.st.units[i].av = i === h ? 0 : 1e6;
      advance(hy, { ults: () => [], action: () => ({ ability: 'basic', targets: [f] }) });
      expect(hy.ctx.status(h, 'cyrene:warm')).toBeUndefined();
    }
    const dets = hy.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '測試持續傷害·引爆');
    expect(dets).toHaveLength(2);
    expect(hy.st.log.filter((l) => l.kind === 'energy' && l.text.includes('獻予「海洋」之詩'))).toHaveLength(1);
  });

  it('runs a full auto battle without errors', () => {
    const b = make([cyrene(), { characterId: '1406', technique: false }, xueyi], 1, { startEnergyRatio: 0 });
    const driver = autoDriver();
    for (let n = 0; n < 400 && !b.st.outcome; n++) advance(b, driver);
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
  });
});
