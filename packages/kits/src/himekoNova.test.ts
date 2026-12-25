import { beforeAll, describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { CHARACTERS } from '../../data/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { himekoNovaKit } from './himekoNova.ts';

beforeAll(() => {
  KIT_BUILDERS['1510'] = himekoNovaKit;
});

type Ally = SimConfig['team'][number];
interface NovaState {
  open: boolean;
  uses: Record<string, number>;
  source: number;
  flagTurns: number;
  tech: boolean;
  talent: boolean;
  verdict: boolean;
  ultsSeen: number;
  decimation: boolean;
  charge: number;
  extraCasts: number;
  extraPending: Record<string, boolean>;
  extraActive: Record<string, boolean>;
}

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const nova = (over: Partial<Ally> = {}): Ally => ({ characterId: '1510', technique: false, ...over });
const danheng = (): Ally => ({ characterId: '1002', technique: false }); // 開拓同行 → 同行協議：裁決
const march = (): Ally => ({ characterId: '1001', technique: false }); // 開拓同行 → 同行協議：殲破
const seele = (): Ally => ({ characterId: '1102', technique: false }); // not 開拓同行
const make = (team: SimConfig['team'], enemies: SimConfig['enemies'] = [enemy()]): Battle =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0 });
const enemyIdx = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  for (let k = 0; k < b.defs.length; k++) b.st.units[k].av = k === i ? 0 : 1e6;
};
const data = (l: { data?: unknown }): Record<string, number> => l.data as Record<string, number>;
const field = (l: { data?: unknown }, key: string): unknown => (l.data as Record<string, unknown> | undefined)?.[key];
/** Hit log lines whose instance name is exactly `name`. */
const named = (b: Battle, name: string) => b.st.log.filter((l) => l.kind === 'hit' && field(l, 'name') === name);
const sumBase = (b: Battle, name: string): number => named(b, name).reduce((s, l) => s + data(l).base, 0);
const state = (b: Battle, i = 0): NovaState => b.st.units[i].mods[0] as NovaState;
const basic = (b: Battle, _unit: number): { ability: 'basic'; targets: number[] } => ({ ability: 'basic', targets: [enemyIdx(b)] });
const basicEnergy = (id: string): number => CHARACTERS[id].skills.basic?.energy ?? 20;
/** Ultimate parameters of Nova at level 10 (default skill level). */
const U = CHARACTERS['1510'].skills.ult!.params![9];

describe('Himeko • Nova (1510)', () => {
  it('Talent domain, Skill (領航旗語 + restore all uses), per-turn restore, A2 Energy, technique', () => {
    const b = make([nova(), seele()]);
    // Talent: 拓星視界 opens at battle start; every ally holds 1 assist use.
    expect(state(b).open).toBe(true);
    expect(state(b).uses).toEqual({ '0': 1, '1': 1 });
    expect(b.ctx.status(0, 'hnova:flag')).toBeUndefined();
    // Skill: restores all uses, raises 領航旗語 (+20% DMG, 3 turns), costs 1 SP.
    state(b).uses['1'] = 0;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    expect(b.st.sp).toBe(2);
    expect(state(b).uses['1']).toBe(1);
    expect(state(b).flagTurns).toBe(3);
    for (const a of [0, 1]) expect(b.ctx.status(a, 'hnova:flag')?.stats?.DMG_P).toBeCloseTo(0.2, 6);
    expect(b.ctx.status(0, 'hnova:flag')?.remaining).toBe(3);
    // A2: uses at the cap at turn start → +5 Energy; Skill 30; her own (free) Assist Skill 18.
    expect(b.st.units[0].energy).toBeCloseTo(5 + 30 + 18, 6);
    // A2: Nova's own Assist Skill does not consume uses: 1 AoE + 4 random hits on the single enemy.
    expect(named(b, '開拓，與你同行（姬子•啟行）')).toHaveLength(1);
    expect(named(b, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(4);
    expect(state(b).uses['0']).toBe(1);
    // 領航旗語: at the start of every turn each ally regains 1 use, so Seele can assist again.
    state(b).uses['1'] = 0;
    focus(b, 1);
    advance(b, { ults: () => [], action: () => basic(b, 1) });
    expect(named(b, '開拓，與你同行')).toHaveLength(1);
    expect(named(b, '開拓，與你同行·隨機')).toHaveLength(3);
    expect(state(b).uses['1']).toBe(0); // restored, then spent
    expect(b.st.units[1].energy).toBeCloseTo(basicEnergy('1102') + 4, 6);
    // Duration: −1 at each of Nova's own turn starts, gone after the third.
    for (let n = 0; n < 3; n++) {
      focus(b, 0);
      advance(b, { ults: () => [], action: () => basic(b, 0) });
    }
    expect(state(b).flagTurns).toBe(0);
    expect(b.ctx.status(0, 'hnova:flag')).toBeUndefined();
    expect(b.ctx.status(1, 'hnova:flag')).toBeUndefined();
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('skill'); // re-raise once lapsed

    // E2: cap 2, and 領航旗語 restores 2 uses per turn start.
    const e2 = make([nova({ eidolon: 2 }), seele()]);
    expect(state(e2).uses).toEqual({ '0': 2, '1': 2 });
    focus(e2, 0);
    advance(e2, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    state(e2).uses['1'] = 0;
    e2.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(state(e2).uses['1']).toBe(2);

    // Technique 拓星巡航: casts 1 Skill when entering battle and at each wave start.
    const t = make([nova({ technique: true })]);
    expect(state(t).tech).toBe(true);
    expect(state(t).flagTurns).toBe(3);
    expect(t.ctx.status(0, 'hnova:flag')?.stats?.DMG_P).toBeCloseTo(0.2, 6);
    expect(t.st.sp).toBe(3); // the granted cast spends no Skill Point
    expect(t.st.log.filter((l) => l.kind === 'hit')).toHaveLength(0);
    state(t).flagTurns = 1;
    t.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(state(t).flagTurns).toBe(3);
  });

  it('Talent: an Assist Skill counts as her Skill — RES PEN / CRIT DMG and ignore Weakness on her attacks', () => {
    const b = make([nova()]);
    const e = enemyIdx(b);
    b.defs[e].enemy!.weaknesses = ['Ice']; // not weak to Fire
    b.st.units[e].toughness = 10000;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => basic(b, 0) });
    // The Basic ATK (before any assist) could not reduce Toughness: 10 (assist AoE) + 4 × 5 = 30 in total.
    expect(10000 - b.st.units[e].toughness).toBe(30);
    expect(data(named(b, '點燃第一里航標')[0]).toughness).toBe(10);
    const talent = b.ctx.status(0, 'hnova:talent');
    expect(talent?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    expect(talent?.stats?.CD).toBeCloseTo(0.8, 6);
    expect(b.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 6);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.8, 6);
    // The assist's own damage already uses the buff.
    const first = data(named(b, '開拓，與你同行（姬子•啟行）')[0]);
    expect(first.critDmg).toBeCloseTo(1.3, 6);
    expect(first.dmgBoost).toBeCloseTo(0.08, 6);
    // From now on her Basic ATK ignores Weakness: +10, and the assist another +30.
    focus(b, 0);
    advance(b, { ults: () => [], action: () => basic(b, 0) });
    expect(10000 - b.st.units[e].toughness).toBe(30 + 10 + 30);

    // E4: the RES PEN part also applies to every ally (+10% more for Nova).
    const e4 = make([nova({ eidolon: 4 }), seele()]);
    focus(e4, 1);
    advance(e4, { ults: () => [], action: () => basic(e4, 1) });
    expect(e4.ctx.status(1, 'hnova:talentTeam')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    expect(e4.ctx.status(0, 'hnova:talent')?.stats?.RES_PEN).toBeCloseTo(0.3, 6);
    expect(e4.ctx.status(1, 'hnova:talent')).toBeUndefined(); // CRIT DMG stays Nova's own
  });

  it('Assist auto rule on an ally action: use consumed, 4 Energy, A4 extra turn (Fellowship; E2: everyone), no re-trigger', () => {
    const b = make([nova(), danheng(), seele()]);
    const logs = b.st.log.length;
    // 丹恆 is 開拓同行: after his Basic ATK he calls 「拓星者」 (ally version 160% + 3 × 24%).
    focus(b, 1);
    advance(b, { ults: () => [], action: () => basic(b, 1) });
    expect(state(b).uses['1']).toBe(0);
    const aoe = named(b, '開拓，與你同行');
    const rnd = named(b, '開拓，與你同行·隨機');
    expect(aoe).toHaveLength(1);
    expect(rnd).toHaveLength(3);
    const atk = b.ctx.stats(0).ATK!;
    expect(data(aoe[0]).base).toBeCloseTo(1.6 * atk, 4);
    expect(data(rnd[0]).base).toBeCloseTo(0.24 * atk, 4);
    expect(aoe[0].unit).toBe(0); // the Star-Seeder hits with Nova's stats
    expect(b.st.units[1].energy).toBeCloseTo(basicEnergy('1002') + 4, 6);
    expect(b.st.units[0].energy).toBeCloseTo(18, 6);
    expect(b.st.log.slice(logs).some((l) => l.kind === 'energy' && l.unit === 1 && l.text.includes('共赴灼熱的遠征'))).toBe(true);
    // A4: the Fellowship user immediately gets an extra turn …
    expect(b.st.units[1].extraNext).toBe(true);
    const step = advance(b, { ults: () => [], action: () => basic(b, 1) });
    expect(step).toMatchObject({ kind: 'action', unit: 1 });
    expect(b.st.log.slice(logs).some((l) => l.kind === 'turn' && l.unit === 1 && (l.data as Record<string, unknown> | undefined)?.extra === true)).toBe(true);
    // … without a use (none restored) there is no second assist, and the extra turn is not repeated.
    expect(named(b, '開拓，與你同行')).toHaveLength(1);
    expect(b.st.units[1].extraNext).toBe(false);
    // A non-Fellowship ally assists too, but gets no extra turn at E0.
    focus(b, 2);
    advance(b, { ults: () => [], action: () => basic(b, 2) });
    expect(state(b).uses['2']).toBe(0);
    expect(named(b, '開拓，與你同行')).toHaveLength(2);
    expect(b.st.units[2].energy).toBeCloseTo(basicEnergy('1102') + 4, 6);
    expect(b.st.units[2].extraNext).toBe(false);

    // An extra turn granted by the assist does not trigger A4 again, even if 領航旗語 restores a use.
    const c = make([nova(), danheng()]);
    focus(c, 0);
    advance(c, { ults: () => [], action: () => ({ ability: 'skill', targets: [] }) });
    focus(c, 1);
    advance(c, { ults: () => [], action: () => basic(c, 1) });
    expect(c.st.units[1].extraNext).toBe(true);
    expect(state(c).uses['1']).toBe(0);
    advance(c, { ults: () => [], action: () => basic(c, 1) }); // extra turn: +1 use at turn start → assists
    expect(state(c).uses['1']).toBe(0);
    expect(named(c, '開拓，與你同行')).toHaveLength(2);
    expect(c.st.units[1].extraNext).toBe(false);

    // E2: non-Fellowship allies get the extra turn as well (and the cap is 2).
    const e2 = make([nova({ eidolon: 2 }), seele()]);
    focus(e2, 1);
    advance(e2, { ults: () => [], action: () => basic(e2, 1) });
    expect(state(e2).uses['1']).toBe(1);
    expect(e2.st.units[1].extraNext).toBe(true);
  });

  it('Ultimate: 6 beams, 3 源能-consuming pulses, 9 random hits (A6 +30%), final strike; totals match the skill text', () => {
    const b = make([nova()]);
    const e = enemyIdx(b);
    b.defs[e].enemy!.weaknesses = ['Fire'];
    b.st.units[e].toughness = 10000;
    b.st.units[0].energy = 150;
    const step = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    expect(step).toMatchObject({ kind: 'ult', unit: 0 });
    const atk = b.ctx.stats(0).ATK!;
    const beams = named(b, '超頻粒子光束');
    const aoe = named(b, '軌道殲滅脈衝');
    const rnd = named(b, '軌道殲滅脈衝·隨機');
    const fin = named(b, '最後一擊');
    expect(beams).toHaveLength(6);
    expect(aoe).toHaveLength(3);
    expect(rnd).toHaveLength(9);
    expect(fin).toHaveLength(3);
    for (const l of beams) expect(data(l).base).toBeCloseTo(0.32 * atk, 4);
    for (const l of aoe) expect(data(l).base).toBeCloseTo(0.2 * atk, 4);
    for (const l of rnd) expect(data(l).base).toBeCloseTo(0.3 * 1.3 * atk, 4); // A6: 3 源能 → random multiplier +30%
    for (const l of fin) expect(data(l).base).toBeCloseTo(0.8 * atk, 4);
    for (const l of [...beams, ...aoe, ...rnd, ...fin]) expect(l.unit).toBe(0);
    // The "最多" totals of the skill text (params 9 / 10 at level 10: 762% / 252%).
    const total = (mult: number[]) => mult.reduce((s, m) => s + m, 0);
    expect(total([6 * U[0], 3 * U[2], 9 * U[4], 3 * U[6]])).toBeCloseTo(U[8], 6);
    expect(total([6 * U[0], 3 * U[2]])).toBeCloseTo(U[9], 6);
    expect(sumBase(b, '超頻粒子光束') / atk).toBeCloseTo(6 * U[0], 6);
    expect((sumBase(b, '軌道殲滅脈衝') + sumBase(b, '最後一擊')) / atk).toBeCloseTo(3 * U[2] + 3 * U[6], 6);
    // Toughness of the whole Ultimate on the single target: the listed 48.
    const ultHits = b.st.log.filter((l) => l.kind === 'hit' && field(l, 'kind') === 'ult');
    expect(ultHits.reduce((s, l) => s + data(l).toughness, 0)).toBe(48);
    expect(CHARACTERS['1510'].skills.ult?.toughness).toBe(48);
    // 源能: 3 (A6) + 6 (beams) = 9 spent; none left.
    expect(state(b).source).toBe(0);
    // After the Ultimate: 5 Energy, then her own free Assist Skill (18 Energy, 30 Toughness).
    expect(named(b, '開拓，與你同行（姬子•啟行）')).toHaveLength(1);
    expect(named(b, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(4);
    expect(10000 - b.st.units[e].toughness).toBe(48 + 30);
    expect(b.st.units[0].energy).toBeCloseTo(5 + 18, 6);
    expect(b.st.sp).toBe(3);
  });

  it('E6 Ultimate: cap 6, +2 源能 per beam, 160% bonus hit at 6; E6 / E2 damage bonuses, E1 extra instance', () => {
    const b = make([nova({ eidolon: 6 })]);
    const e = enemyIdx(b);
    b.defs[e].enemy!.weaknesses = ['Fire'];
    b.st.units[e].toughness = 10000;
    b.st.units[0].energy = 150;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    const atk = b.ctx.stats(0).ATK!;
    // pulse(3) → 3 beams → pulse(6) → 3 beams → pulse(6)
    expect(named(b, '超頻粒子光束')).toHaveLength(6);
    expect(named(b, '軌道殲滅脈衝')).toHaveLength(3);
    expect(named(b, '軌道殲滅脈衝·隨機')).toHaveLength(3 + 6 + 6);
    const bonus = named(b, '軌道殲滅脈衝·殲星');
    expect(bonus).toHaveLength(2);
    for (const l of bonus) expect(data(l).base).toBeCloseTo(1.6 * atk, 4);
    expect(named(b, '最後一擊')).toHaveLength(3);
    // E6: Fire RES PEN +20%; Assist Skill DMG +75%; +1 源能 per assist (the one after the Ultimate).
    expect(b.ctx.stats(0).Fire_RES_PEN).toBeCloseTo(0.2, 6);
    const assist = [...named(b, '開拓，與你同行（姬子•啟行）'), ...named(b, '開拓，與你同行（姬子•啟行）·隨機')];
    expect(assist).toHaveLength(1 + 5); // E6 includes E1's extra instance
    for (const l of assist) expect(data(l).dmgBoost).toBeCloseTo(0.08 + 0.75, 6);
    expect(state(b).source).toBe(1);

    // E2: Ultimate and Assist Skill DMG ×130% (final multiplier); her Basic ATK is not affected.
    const e2 = make([nova({ eidolon: 2 })]);
    const e2e = enemyIdx(e2);
    focus(e2, 0);
    advance(e2, { ults: () => [], action: () => basic(e2, 0) });
    expect(data(named(e2, '點燃第一里航標')[0]).finalDmg).toBe(0);
    expect(data(named(e2, '開拓，與你同行（姬子•啟行）')[0]).finalDmg).toBeCloseTo(0.3, 6);
    e2.st.units[0].energy = 150;
    advance(e2, { ults: () => [{ unit: 0, ability: 'ult', targets: [e2e] }], action: () => { throw new Error('no turn expected'); } });
    expect(data(named(e2, '超頻粒子光束')[0]).finalDmg).toBeCloseTo(0.3, 6);
    expect(data(named(e2, '最後一擊')[0]).finalDmg).toBeCloseTo(0.3, 6);

    // E1: her own Assist Skill has one more extra damage instance (4 → 5).
    const e1 = make([nova({ eidolon: 1 })]);
    focus(e1, 0);
    advance(e1, { ults: () => [], action: () => basic(e1, 0) });
    expect(named(e1, '開拓，與你同行（姬子•啟行）')).toHaveLength(1);
    expect(named(e1, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(5);
  });

  it('同行協議：裁決 (丹恆): Nova DMG / Ultimate DMG up, free Assist Skill after 2 teammate Ultimates (E1: 1)', () => {
    const b = make([nova(), danheng()]);
    focus(b, 1);
    advance(b, { ults: () => [], action: () => basic(b, 1) });
    expect(state(b).verdict).toBe(true);
    expect(b.ctx.status(0, 'hnova:verdict')?.stats?.DMG_P).toBeCloseTo(1.0, 6);
    expect(state(b).extraCasts).toBe(0);
    const ult = (bb: Battle, unit: number) => {
      bb.st.units[unit].energy = 999;
      return advance(bb, { ults: () => [{ unit, ability: 'ult', targets: [enemyIdx(bb)] }], action: () => { throw new Error('no turn expected'); } });
    };
    ult(b, 1);
    expect(state(b).ultsSeen).toBe(1);
    expect(named(b, '開拓，與你同行（姬子•啟行）')).toHaveLength(0);
    ult(b, 1);
    expect(state(b).ultsSeen).toBe(0);
    expect(state(b).extraCasts).toBe(1);
    // The forced cast is Nova's own version (200% + 4 × 32%) and costs no use.
    const atk = b.ctx.stats(0).ATK!;
    const aoe = named(b, '開拓，與你同行（姬子•啟行）');
    expect(aoe).toHaveLength(1);
    expect(data(aoe[0]).base).toBeCloseTo(2.0 * atk, 4);
    expect(named(b, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(4);
    // Her Ultimate now gets +100% (all-type) and another +100% (Ultimate) DMG.
    ult(b, 0);
    const beam = data(named(b, '超頻粒子光束')[0]);
    expect(beam.dmgBoost).toBeCloseTo(1.0 + 0.08 + 1.0, 6);
    expect(state(b).extraCasts).toBe(0); // refreshed by her Ultimate
    expect(b.ctx.status(1, 'hnova:verdict')).toBeUndefined();

    // E1: a single teammate Ultimate is enough.
    const e1 = make([nova({ eidolon: 1 }), danheng()]);
    focus(e1, 1);
    advance(e1, { ults: () => [], action: () => basic(e1, 1) });
    ult(e1, 1);
    expect(state(e1).extraCasts).toBe(1);
    expect(named(e1, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(5);
  });

  it('同行協議：殲破 (三月七): ally CRIT DMG up, charge per enemy hit, free Assist Skill at 9 (E1: 6)', () => {
    const b = make([nova(), march()]);
    const cdBefore = [0, 1].map((a) => b.ctx.stats(a).CD ?? 0);
    focus(b, 1);
    advance(b, { ults: () => [], action: () => basic(b, 1) });
    expect(state(b).decimation).toBe(true);
    for (const a of [0, 1]) expect(b.ctx.status(a, 'hnova:decimation')?.stats?.CD).toBeCloseTo(1.0, 6);
    // The protocol is entered by this very assist: nothing charged yet.
    expect(state(b).charge).toBe(0);
    // Nova turn 1: Basic 1 → assist AoE 2 → 4 random hits → 6 charge.
    focus(b, 0);
    advance(b, { ults: () => [], action: () => basic(b, 0) });
    expect(state(b).charge).toBe(6);
    expect(state(b).extraCasts).toBe(0);
    // Nova turn 2: Basic 7 → AoE 8 → random 9: the charge is consumed for a free Assist Skill.
    focus(b, 0);
    advance(b, { ults: () => [], action: () => basic(b, 0) });
    expect(state(b).charge).toBe(0);
    expect(state(b).extraCasts).toBe(1);
    expect(named(b, '開拓，與你同行（姬子•啟行）')).toHaveLength(3); // 2 regular + 1 forced
    expect(named(b, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(12);
    // 殲破: all allies +100% CRIT DMG (status) and another +100% for her Skill-kind (assist)
    // damage only; her Basic ATK gets just the all-ally part (0.5 base + 0.8 Talent + 1.0).
    expect(data(named(b, '開拓，與你同行（姬子•啟行）')[0]).critDmg).toBeCloseTo(0.5 + 0.8 + 1.0 + 1.0, 6);
    expect(data(named(b, '點燃第一里航標')[0]).critDmg).toBeCloseTo(0.5 + 0.8 + 1.0, 6);
    expect((b.ctx.stats(1).CD ?? 0) - cdBefore[1]).toBeCloseTo(1.0, 6); // 三月七 gets the all-ally part
    expect((b.ctx.stats(0).CD ?? 0) - cdBefore[0]).toBeCloseTo(0.8 + 1.0, 6);

    // E1: 6 charge suffice — her first turn after the protocol (Basic 1 + AoE 1 + 5 random) fills it.
    const e1 = make([nova({ eidolon: 1 }), march()]);
    focus(e1, 1);
    advance(e1, { ults: () => [], action: () => basic(e1, 1) });
    expect(state(e1).charge).toBe(0);
    focus(e1, 0);
    advance(e1, { ults: () => [], action: () => basic(e1, 0) });
    expect(state(e1).extraCasts).toBe(1);
    expect(state(e1).charge).toBe(0);
    expect(named(e1, '開拓，與你同行（姬子•啟行）·隨機')).toHaveLength(5 + 5); // regular (E1: 5) + forced
  });
});
