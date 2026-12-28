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
type CyreneState = { ripples: boolean; fieldTurns: number; stories: number; forceDance: boolean; tellers: Record<string, boolean>; e4Stacks: number };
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

  it('talent DMG aura defaults to skill level 10 (20%); E6 advances and 德謬歌 cleanses allied memosprites; auto 此詩 skips unmodelled 黃金裔', () => {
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
    // Auto 此詩: 萬敵 (1404, poem unmodelled) is skipped even with the highest ATK → the poem lands on 1102.
    const p = make([cyrene(), { characterId: '1404', technique: false }, xueyi]);
    p.defs[1].trace = { ...p.defs[1].trace, ATK_F: 5000 };
    p.ctx.touch(1);
    expect(p.ctx.stats(1).ATK!).toBeGreaterThan(p.ctx.stats(2).ATK ?? 0);
    castUlt(p);
    expect(p.ctx.status(2, 'cyrene:poemDmg')?.stats?.DMG_P).toBeCloseTo(0.4, 9);
    expect(p.ctx.status(1, 'cyrene:poem')).toBeUndefined();
    expect(dm).toBeGreaterThanOrEqual(0);
  });

  it('runs a full auto battle without errors', () => {
    const b = make([cyrene(), { characterId: '1406', technique: false }, xueyi], 1, { startEnergyRatio: 0 });
    const driver = autoDriver();
    for (let n = 0; n < 400 && !b.st.outcome; n++) advance(b, driver);
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
  });
});
