import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import {
  ASTRA_FIELD,
  ASTRA_FIELD_VULN,
  ASTRA_SKILL,
  ASTRA_SLICE,
  BANGBOO_KIT_ID,
  ELLEN_BITE,
  ELLEN_BITTEN,
  ELLEN_FEAST,
  ELLEN_KIT_ID,
  addSlice,
  astraState,
  ellenState,
  findAstra,
  findEllen,
} from './zzz.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const ellen = (over: Record<string, unknown> = {}) => ({ characterId: '1514', technique: false, ...over });
const astra = (over: Record<string, unknown> = {}) => ({ characterId: '1515', technique: false, ...over });
const ally = (over: Record<string, unknown> = {}) => ({ characterId: '1102', technique: false, ...over });
const make = (team: SimConfig['team'] = [ellen(), ally()], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });

const unit = (b: Battle, id: string): number => b.defs.findIndex((d) => d.kit.id === id);
const bangboo = (b: Battle): number => unit(b, BANGBOO_KIT_ID);
const enemies = (b: Battle): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const foe = (b: Battle, n = 0): number => enemies(b)[n];
const est = (b: Battle) => ellenState(b.ctx, findEllen(b.ctx));
const ast = (b: Battle) => astraState(b.ctx, findAstra(b.ctx));

function onlyTurn(b: Battle, u: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === u ? 0 : 50;
}
function act(b: Battle, u: number, cmd: ActionCommand): void {
  onlyTurn(b, u);
  advance(b, { ults: () => [], action: () => cmd });
}
function ult(b: Battle, u: number): void {
  b.st.units[u].energy = b.defs[u].maxEnergy;
  advance(b, { ults: () => [{ unit: u, ability: 'ult', targets: [] }], action: () => { throw new Error('unexpected turn'); } });
}

type HitLog = { kind: string; data: { name?: string; base?: number; damage?: number; critDmg?: number; dmgBoost?: number; defMulti?: number; res?: number; resMulti?: number; vuln?: number; trueDamage?: boolean } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];
const allHitsSince = (b: Battle, mark: number): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit') as HitLog[];
const penOf = (h: HitLog): number => (h.data.res ?? 0) - (1 - (h.data.resMulti ?? 1));

describe('艾蓮 (1514) and 鯊牙布', () => {
  it('battle start: A4 gives 3 咬合力; 鯊牙布 is deployed at 200 SPD; A2 漫遊模式 counts distinct allied buff providers (max 2)', () => {
    const b = make([ellen(), astra(), ally()]);
    const e = 0;
    expect(b.ctx.def(e).kit.id).toBe(ELLEN_KIT_ID);
    expect(est(b).bite).toBe(3);
    expect(b.ctx.status(e, ELLEN_BITE)?.stacks).toBe(3);
    const bang = bangboo(b);
    expect(bang).toBeGreaterThan(0);
    expect(b.st.units[bang].deployed).toBe(true);
    expect(b.ctx.stats(bang).SPD).toBeCloseTo(200, 9);

    // A2: self-sourced buffs do not count.
    b.ctx.apply(e, { id: 'test:self', name: '自身', kind: 'buff', stats: { ATK_P: 0.1 }, turns: 2 }, e);
    expect(b.ctx.stats(e).CD).toBeCloseTo(0.5, 9);
    expect(b.ctx.stats(e).DMG_P ?? 0).toBeCloseTo(0, 9);
    // One other allied target providing a buff: CRIT DMG +64%.
    b.ctx.apply(e, { id: 'test:b1', name: '增益一', kind: 'buff', stats: { ATK_P: 0.1 }, turns: 2 }, 1);
    expect(b.ctx.stats(e).CD).toBeCloseTo(0.5 + 0.64, 9);
    expect(b.ctx.stats(e).DMG_P ?? 0).toBeCloseTo(0, 9);
    // A debuff from an ally does not count.
    b.ctx.apply(e, { id: 'test:d1', name: '負面', kind: 'debuff', turns: 2 }, 2);
    expect(b.ctx.stats(e).CD).toBeCloseTo(0.5 + 0.64, 9);
    // Second allied target: +128% CRIT DMG and +48% DMG.
    b.ctx.apply(e, { id: 'test:b2', name: '增益二', kind: 'buff', stats: { ATK_P: 0.1 }, turns: 2 }, 2);
    expect(b.ctx.stats(e).CD).toBeCloseTo(0.5 + 1.28, 9);
    expect(b.ctx.stats(e).DMG_P).toBeCloseTo(0.48, 9);
  });

  it('A2 counts active teammate aura modules (阮•梅天賦, 昔漣天賦, 耀嘉音 切分音) as buff providers', () => {
    const rm = make([ellen(), { characterId: '1303', technique: false }, ally()]);
    expect(rm.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.64, 9);
    expect(rm.ctx.stats(0).DMG_P ?? 0).toBeCloseTo(0, 9);
    rm.ctx.apply(0, { id: 'test:aura-b2', name: '增益二', kind: 'buff', stats: { ATK_P: 0.1 }, turns: 2 }, 2);
    expect(rm.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.28, 9);
    expect(rm.ctx.stats(0).DMG_P).toBeCloseTo(0.48, 9);
    // 昔漣's team DMG aura is a modifyHit-only module; it still counts while she is alive.
    const cy = make([ellen(), { characterId: '1415', technique: false }, ally()]);
    expect(cy.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.64, 9);
    // 耀嘉音's aura is inactive before she has any 切分音; once she gains one, it counts.
    const ay = make([ellen(), astra(), ally()]);
    expect(ay.ctx.stats(0).CD).toBeCloseTo(0.5, 9);
    addSlice(ay.ctx, findAstra(ay.ctx), 1, '測試');
    expect(ay.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.64, 9);
  });

  it('Basic / talent / 咬痕: first allied turn start marks the highest-HP enemy (+20% Basic DMG at Skill Lv10); Basic grants 1 咬合力 and 20 Energy', () => {
    const b = make([ellen(), ally()], 2);
    const e = 0;
    const [f0, f1] = enemies(b);
    // Make the second enemy the highest-HP one so the auto-mark picks it.
    b.st.units[f1].hp = b.st.units[f0].hp * 1.5;
    const mark = b.st.log.length;
    const atk = b.ctx.stats(e).ATK!;
    act(b, e, { ability: 'basic', targets: [f0] });
    expect(b.ctx.status(f1, ELLEN_BITTEN)?.stats?.BASIC_VULN).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(f0, ELLEN_BITTEN)).toBeUndefined();
    const hits = hitsSince(b, mark, '利齒修剪法');
    expect(hits).toHaveLength(1);
    expect(hits[0].data.base).toBeCloseTo(atk * 1, 4); // Basic Lv6 = 100% ATK
    // f0 is not bitten: no Basic vuln.
    expect(hits[0].data.vuln ?? 0).toBeCloseTo(0, 9);
    expect(est(b).bite).toBe(4); // 3 start + 1 talent
    expect(b.st.units[e].energy).toBeCloseTo(20, 6);
    expect(b.st.sp).toBe(4);
    // Attacking the bitten enemy shows its +20% Basic DMG taken.
    const probe = b.ctx.hit(e, f1, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(probe.breakdown.vuln).toBeCloseTo(0.2, 9);
  });

  it('Skill 暴風雪特調: main 400% / adjacent 240%, applies 咬痕 before damage, grants 咬合力; enhanced Basic 冰海潛游式 consumes all 咬合力 and bounces once per point above 3', () => {
    const b = make([ellen(), ally()], 2);
    const e = 0;
    const f0 = enemies(b)[0];
    const atk = b.ctx.stats(e).ATK!;
    b.st.sp = 3;
    act(b, e, { ability: 'skill', targets: [f0] });
    expect(b.ctx.status(f0, ELLEN_BITTEN)?.stats?.BASIC_VULN).toBeCloseTo(0.2, 9);
    const main = hitsSince(b, 0, '暴風雪特調').filter((h) => h.data.base !== undefined);
    expect(main).toHaveLength(2); // main f0 + adjacent f1
    expect(main[0].data.base).toBeCloseTo(atk * 4, 4);
    expect(main[1].data.base).toBeCloseTo(atk * 2.4, 4);
    // 咬痕 only amplifies Basic damage (not the Skill's own hit).
    expect(main[0].data.vuln ?? 0).toBeCloseTo(0, 9);
    expect(main[1].data.vuln ?? 0).toBeCloseTo(0, 9);
    // Skill adds 1 itself, and its attack triggers the talent's 1 → 3 + 2 = 5.
    expect(est(b).bite).toBe(5);
    expect(b.st.units[e].energy).toBeCloseTo(30, 6);
    expect(b.st.sp).toBe(2);

    b.st.sp = 3;
    const mark = b.st.log.length;
    const atk2 = b.ctx.stats(e).ATK!;
    act(b, e, { ability: 'enhBasic', targets: [f0] });
    expect(est(b).bite).toBe(0); // consumed all 5
    expect(b.ctx.status(e, ELLEN_BITE)).toBeUndefined();
    expect(b.st.units[e].energy).toBeCloseTo(30 + 20, 6);
    expect(b.st.sp).toBe(3); // no SP from 冰海潛游式
    const sea = hitsSince(b, mark, '冰海潛游式');
    expect(sea).toHaveLength(2);
    expect(sea[0].data.base).toBeCloseTo(atk2 * 4, 4); // main Lv6 400%
    expect(sea[1].data.base).toBeCloseTo(atk2 * 2.4, 4); // adjacent 240%
    const bounces = hitsSince(b, mark, '冰海潛游式·彈射');
    expect(bounces).toHaveLength(2); // 5 - 3 = 2
    for (const h of bounces) expect(h.data.base).toBeCloseTo(atk2 * 2, 4);
    // Casting 冰海潛游式 does not grant 咬合力 from the talent.
    expect(est(b).bite).toBe(0);
    // And the main target is marked by the enhanced Basic.
    expect(b.ctx.status(f0, ELLEN_BITTEN)).toBeDefined();
  });

  it('鯊牙布 acts on its own turn with 600% ATK, prefers 咬痕, and A6 用餐禮儀 grants 1 咬合力 once per its action', () => {
    const b = make([ellen(), ally()], 2);
    const e = 0;
    const f1 = enemies(b)[1];
    b.ctx.apply(f1, { id: ELLEN_BITTEN, name: '咬痕', kind: 'debuff', stats: { BASIC_VULN: 0.2 }, unique: true }, e);
    const bang = bangboo(b);
    const atk = b.ctx.stats(e).ATK!;
    const mark = b.st.log.length;
    const bite0 = est(b).bite;
    onlyTurn(b, bang);
    advance(b, autoDriver());
    const hits = hitsSince(b, mark, '邦布幫幫·鯊牙布');
    expect(hits).toHaveLength(1);
    expect(hits[0].data.base).toBeCloseTo(atk * 6, 4); // Talent Lv10 = 600%
    // It attacked the bitten target f1.
    const hitLog = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '邦布幫幫·鯊牙布') as { target?: number } | undefined;
    expect(hitLog?.target).toBe(f1);
    expect(est(b).bite).toBe(bite0 + 1); // A6 only (E0)
  });

  it('E2: 冰海潛游式 queues a 鯊牙布 follow-up; every 鯊牙布 attack grants +1 咬合力 and +40% CRIT DMG to the next 冰海潛游式 (non-stackable)', () => {
    const b = make([ellen({ eidolon: 2 }), ally()], 1);
    const e = 0;
    const f = foe(b);
    est(b).bite = 3;
    const mark = b.st.log.length;
    act(b, e, { ability: 'enhBasic', targets: [f] });
    // E2 follow-up happened after the enhanced Basic.
    expect(hitsSince(b, mark, '邦布幫幫·鯊牙布')).toHaveLength(1);
    expect(est(b).bite).toBe(1); // exactly +1 from E2 (A6 is only on its own action)
    expect(est(b).nextBiteCrit).toBeCloseTo(0.4, 9);
    // Next 冰海潛游式 consumes the +40% CRIT DMG flag on main, adjacent and bounces.
    est(b).bite = 3;
    const mark2 = b.st.log.length;
    act(b, e, { ability: 'enhBasic', targets: [f] });
    const sea = hitsSince(b, mark2, '冰海潛游式');
    expect(sea).toHaveLength(1);
    expect(sea[0].data.critDmg).toBeCloseTo(0.5 + 0.4, 6);
    expect(est(b).nextBiteCrit).toBeCloseTo(0.4, 9); // refreshed by the E2 follow-up after this cast
    // Own-turn 鯊牙布 attack with E2 gives A6 +1 and E2 extra +1 (2 total).
    est(b).bite = 0;
    const bang = bangboo(b);
    onlyTurn(b, bang);
    advance(b, autoDriver());
    expect(est(b).bite).toBe(2);
  });

  it('E1/E4/E6: 冰海潛游式 gets 20% / 40% Ice RES PEN, 24% DEF ignore and 6-bite advance; E6 ultimate grants 狂宴時刻 and turn end consumes it for an extra turn +6 咬合力', () => {
    // E1: RES PEN 20% on all 冰海潛游式 damage.
    const e1 = make([ellen({ eidolon: 1 }), ally()], 1);
    const f1 = foe(e1);
    est(e1).bite = 3;
    const m1 = e1.st.log.length;
    act(e1, 0, { ability: 'enhBasic', targets: [f1] });
    const h1 = hitsSince(e1, m1, '冰海潛游式')[0];
    expect(penOf(h1)).toBeCloseTo(0.2, 6);
    // E1 also gives +4 咬合力 at her turn start: start 3 + 4 = 7 → cap 6 with 1 overflow.
    expect(est(e1).bite).toBe(0); // consumed all; no need to inspect overflow state after turn end
    // E4: 24% DEF ignore on 冰海潛游式 only.
    const e4 = make([ellen({ eidolon: 4 }), ally()], 1);
    const f4 = foe(e4);
    const def = e4.ctx.stats(f4).DEF!;
    const lvl = e4.defs[0].level;
    const scale = 200 + 10 * lvl;
    est(e4).bite = 3;
    const m4 = e4.st.log.length;
    act(e4, 0, { ability: 'enhBasic', targets: [f4] });
    const h4 = hitsSince(e4, m4, '冰海潛游式')[0];
    expect(h4.data.defMulti).toBeCloseTo(scale / (def * 0.76 + scale), 6);
    // E6: RES PEN 20% (total 40% with E1); ultimate grants 1 狂宴時刻 and an extra hit on a bitten enemy.
    const e6 = make([ellen({ eidolon: 6 }), ally()], 1);
    const f6 = foe(e6);
    e6.ctx.apply(f6, { id: ELLEN_BITTEN, name: '咬痕', kind: 'debuff', stats: { BASIC_VULN: 0.2 }, unique: true }, 0);
    est(e6).bite = 3;
    const atk6 = e6.ctx.stats(0).ATK!;
    const m6 = e6.st.log.length;
    ult(e6, 0);
    const ultHits = allHitsSince(e6, m6).filter((h) => (h.data.name === '歡迎來到冰河紀' || h.data.name === '歡迎來到冰河紀·咬痕'));
    expect(ultHits).toHaveLength(2); // main 400% + bitten extra 240%
    const ultBases = ultHits.map((h) => h.data.base ?? 0).sort((a, b) => a - b);
    // E6 includes E3/E5: Ultimate Lv12 = 440% / 264%.
    expect(ultBases[0]).toBeCloseTo(atk6 * 2.64, 3);
    expect(ultBases[1]).toBeCloseTo(atk6 * 4.4, 3);
    expect(est(e6).feast).toBe(1);
    expect(e6.ctx.status(0, ELLEN_FEAST)?.stacks).toBe(1);
    // Turn end: consumes 狂宴時刻 → extra turn + 6 咬合力 (capped at 6).
    est(e6).bite = 0;
    act(e6, 0, { ability: 'basic', targets: [f6] });
    expect(est(e6).feast).toBe(0);
    expect(e6.ctx.status(0, ELLEN_FEAST)).toBeUndefined();
    expect(e6.st.units[0].extraNext).toBe(true);
    expect(est(e6).bite).toBe(6);
    // 6-bite 冰海潛游式 at E1 advances 25% after the attack. Isolate with E1 only: set 6 before the turn,
    // bypass the turn-start overflow by clearing advUsed is impossible, so inspect the 25% portion via a
    // fresh battle where E1's turn-start +4 overflows at most twice (20%): total advance = 45%.
    const adv = make([ellen({ eidolon: 1 }), ally()], 1);
    const fa = foe(adv);
    est(adv).bite = 6;
    act(adv, 0, { ability: 'enhBasic', targets: [fa] });
    const spd = adv.ctx.stats(0).SPD!;
    const full = adv.rules.cycleAv / spd;
    // turn-start overflow 2 × 10% + 6-bite bonus 25% = 45% advance.
    expect(adv.st.units[0].av).toBeCloseTo(full * (1 - 0.45), 5);
  });

  it('technique 狩獵巡遊: starts with 6 咬合力 (3 A4 + 3 technique), 10 Energy and a 50% ATK AoE attack', () => {
    const b = make([ellen({ technique: true }), ally()], 2);
    const e = 0;
    const atk = b.ctx.stats(e).ATK!;
    expect(est(b).bite).toBe(6);
    expect(b.st.units[e].energy).toBeCloseTo(10, 6);
    const hits = hitsSince(b, 0, '狩獵巡遊');
    expect(hits).toHaveLength(2);
    for (const h of hits) expect(h.data.base).toBeCloseTo(atk * 0.5, 4);
  });

  it('零號連線 (Ellen ultimate): cleanses Astra control, auto-casts 冰海潛游式 (3 bounces, no 咬合力 cost) → 共舞 → Astra extra turn', () => {
    const b = make([ellen(), astra()], 1);
    const [e, a] = [0, 1];
    b.ctx.apply(a, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun' }, -1);
    const atkE = b.ctx.stats(e).ATK!;
    const atkA = b.ctx.stats(a).ATK!;
    const mark = b.st.log.length;
    ult(b, e);
    expect(b.ctx.status(a, 'test:stun')).toBeUndefined();
    const sea = hitsSince(b, mark, '冰海潛游式');
    expect(sea).toHaveLength(1); // main only (single enemy)
    expect(sea[0].data.base).toBeCloseTo(atkE * 4, 4);
    expect(hitsSince(b, mark, '冰海潛游式·彈射')).toHaveLength(3);
    const duet = hitsSince(b, mark, '共舞，躍動輕音');
    expect(duet).toHaveLength(1);
    expect(duet[0].data.base).toBeCloseTo(atkA * 1.8, 4);
    // Zero-link 冰海潛游式 did not consume Ellen's 咬合力 (start 3 + talent from ult/共舞 = 5).
    expect(est(b).bite).toBe(5);
    expect(b.st.units[a].extraNext).toBe(true);
    expect(b.st.units[a].av).toBeCloseTo(0, 9);
    // 共舞 grants its own 10 Energy; the extra turn is insertable.
    expect(ast(b).slices).toBe(5);
  });

  it('零號連線 (Astra ultimate): cleanses Ellen control, auto-casts 高歌 → 利齒修剪法 (+1 extra 咬合力) → 冰海潛游式 (3 bounces); opens the field first', () => {
    const b = make([ellen(), astra()], 1);
    const [e, a] = [0, 1];
    const f = foe(b);
    b.ctx.apply(e, { id: 'test:freeze', name: '凍結', kind: 'control', control: 'frozen' }, -1);
    const atkA = b.ctx.stats(a).ATK!;
    const atkE = b.ctx.stats(e).ATK!;
    const mark = b.st.log.length;
    ult(b, a);
    expect(b.ctx.status(e, 'test:freeze')).toBeUndefined();
    const ultHit = hitsSince(b, mark, '星夜的安可曲')[0];
    expect(ultHit.data.base).toBeCloseTo(atkA * 3.2, 4);
    expect(ultHit.data.vuln ?? 0).toBeCloseTo(0, 9); // field VULN opens after the Ultimate's damage
    const gaoge = hitsSince(b, mark, '高歌，傾落華彩');
    expect(gaoge).toHaveLength(1);
    expect(gaoge[0].data.base).toBeCloseTo(atkA * 1.6, 4);
    expect(gaoge[0].data.vuln).toBeCloseTo(0.32 + 0.2, 6); // field VULN + 咬痕 BASIC_VULN on the auto-marked enemy
    const basic = hitsSince(b, mark, '利齒修剪法');
    expect(basic).toHaveLength(1);
    expect(basic[0].data.base).toBeCloseTo(atkE * 1, 4);
    expect(hitsSince(b, mark, '冰海潛游式')).toHaveLength(1);
    expect(hitsSince(b, mark, '冰海潛游式·彈射')).toHaveLength(3);
    // Zero-link 利齒修剪法 gives +1 extra 咬合力 on top of the talent's +1; start 3 → 6.
    expect(est(b).bite).toBe(6);
    expect(ast(b).fieldTurns).toBe(4);
    expect(b.ctx.status(f, ASTRA_FIELD_VULN)?.stats?.VULN).toBeCloseTo(0.32, 9);
    expect(b.ctx.status(a, ASTRA_FIELD)?.remaining).toBe(4);
    // Energy: Astra 240 − 240 + 30 (高歌) + 10 (A4) + 5 (Ultimate) = 45; SP: 3 + 高歌 + 利齒 = 5.
    expect(b.st.units[a].energy).toBeCloseTo(45, 5);
    expect(b.st.sp).toBe(5);
  });

  it('零號連線 without Ellen: Astra ultimate restores 40 Energy; with Ellen+E6, Ellen feast is consumed when the zero-link chain ends', () => {
    const solo = make([astra(), ally()], 1);
    ult(solo, 0);
    expect(solo.st.units[0].energy).toBeCloseTo(45, 5); // 40 (零號連線) + 5 (Ultimate)
    // Ellen E6 ult → chain ends after 共舞 → consumes 狂宴時刻 → extra turn + 6 咬合力.
    const b = make([ellen({ eidolon: 6 }), astra()], 1);
    const e = 0;
    const f = foe(b);
    est(b).bite = 0;
    ult(b, e);
    expect(est(b).feast).toBe(0);
    expect(b.ctx.status(e, ELLEN_FEAST)).toBeUndefined();
    expect(b.st.units[e].extraNext).toBe(true);
    expect(est(b).bite).toBe(6);
    expect(b.st.units[1].extraNext).toBe(true); // Astra also got her zero-link extra turn
    expect(f).toBeGreaterThan(0);
  });
});

describe('耀嘉音 (1515)', () => {
  it('A2 幻想音階: CRIT Rate +50% and CRIT DMG +20% per 200 ATK above 2,000 (max +200%)', () => {
    const b = make([astra(), ally()], 1);
    const a = 0;
    expect(b.ctx.stats(a).CR).toBeCloseTo(0.55, 9);
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5, 9);
    const atk0 = b.ctx.stats(a).ATK!;
    expect(atk0).toBeCloseTo(659.736 * 1.18, 6);
    b.ctx.apply(a, { id: 'test:atk', name: '攻擊', kind: 'buff', stats: { ATK_C: 2000 - atk0 + 199 }, turns: 2 }, a); // 2199
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5, 9);
    b.ctx.apply(a, { id: 'test:atk', name: '攻擊', kind: 'buff', stats: { ATK_C: 2000 - atk0 + 200 }, turns: 2 }, a); // 2200
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5 + 0.2, 9);
    b.ctx.apply(a, { id: 'test:atk', name: '攻擊', kind: 'buff', stats: { ATK_C: 3000 }, turns: 2 }, a); // 3778.49
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5 + 1.6, 9);
    b.ctx.apply(a, { id: 'test:atk', name: '攻擊', kind: 'buff', stats: { ATK_C: 5000 }, turns: 2 }, a);
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5 + 2, 9);
    b.ctx.removeStatus(a, 'test:atk');
    expect(b.ctx.stats(a).CD).toBeCloseTo(0.5, 9);
  });

  it('Skill 虹光為你閃耀: all ally targets gain ATK +24% of Astra\'s ATK +300 (3 turns); Basic upgrades to 高歌 (AoE 160%, 30 Energy +10 A4); slices give A3 +40% DMG and talent +5% Basic per stack', () => {
    const b = make([astra(), ally()], 2);
    const a = 0;
    const [f0, f1] = enemies(b);
    const astraAtk = b.ctx.stats(a).ATK!;
    const allyAtk0 = b.ctx.stats(1).ATK!;
    const atkBuff = astraAtk * 0.24 + 300;
    act(b, a, { ability: 'skill', targets: [] });
    expect(ast(b).skillLeft).toBe(3);
    expect(b.ctx.status(a, ASTRA_SKILL)?.stats?.ATK_C).toBeCloseTo(atkBuff, 6);
    expect(b.ctx.status(1, ASTRA_SKILL)?.stats?.ATK_C!).toBeCloseTo(atkBuff, 6);
    expect(b.ctx.stats(1).ATK! - allyAtk0).toBeCloseTo(atkBuff, 5);
    expect(b.ctx.stats(a).ATK!).toBeCloseTo(astraAtk + atkBuff, 5);
    expect(b.st.units[a].energy).toBeCloseTo(30, 6);
    expect(b.st.sp).toBe(2);
    // Enhanced Basic 高歌，傾落華彩 hits every enemy for 160% ATK at Lv6, restores 30 + 10 Energy, +1 SP.
    const mark = b.st.log.length;
    const atkNow = b.ctx.stats(a).ATK!;
    const e0 = b.st.units[a].energy;
    act(b, a, { ability: 'enhBasic', targets: [] });
    const gaoge = hitsSince(b, mark, '高歌，傾落華彩');
    expect(gaoge).toHaveLength(2);
    for (const h of gaoge) expect(h.data.base).toBeCloseTo(atkNow * 1.6, 3);
    expect(b.st.units[a].energy - e0).toBeCloseTo(30 + 10, 5);
    expect(b.st.sp).toBe(3);
    // 2 切分音 from the Basic (talent +1, A3 +1); A3 DMG +40%, talent Basic +10% for all ally targets.
    expect(ast(b).slices).toBe(2);
    expect(b.ctx.status(a, ASTRA_SLICE)?.stacks).toBe(2);
    expect(b.ctx.stats(a).DMG_P).toBeCloseTo(0.4, 9);
    expect(b.ctx.stats(1).DMG_P).toBeCloseTo(0.4, 9);
    const probe = b.ctx.hit(1, f0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(probe.breakdown.dmgBoost).toBeCloseTo(0.4 + 2 * 0.05, 9);
    const probeSkill = b.ctx.hit(1, f0, { element: 'Fire', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(probeSkill.breakdown.dmgBoost).toBeCloseTo(0.4, 9);
    // f1 untouched existence check
    expect(f1).toBeGreaterThan(0);
  });

  it('Skill duration and 切分音 expiry tick at Astra\'s own turn start; E2 adds 12% ATK to the Skill and +4% CRIT DMG per 切分音', () => {
    const b = make([astra({ eidolon: 2 }), ally()], 1);
    const a = 0;
    const astraAtk = b.ctx.stats(a).ATK!;
    const allyBaseCd = b.ctx.stats(1).CD!;
    act(b, a, { ability: 'skill', targets: [] });
    expect(b.ctx.status(1, ASTRA_SKILL)?.stats?.ATK_C).toBeCloseTo(astraAtk * (0.24 + 0.12) + 300, 6);
    // 1st turn start after the Skill: 2 turns left; Skill still active.
    act(b, a, { ability: 'basic', targets: [foe(b)] });
    expect(ast(b).skillLeft).toBe(2);
    expect(b.ctx.status(1, ASTRA_SKILL)?.remaining).toBe(2);
    // Slices: basic (1 talent +1 A3 = 2), freshly refreshed for 3 turns.
    expect(ast(b).slices).toBe(2);
    expect(ast(b).sliceLeft).toBe(3);
    expect(b.ctx.stats(1).CD).toBeCloseTo(allyBaseCd + 2 * 0.04, 9);
    // Let all turns expire: skill lasts 3 own turn starts; slices expire 3 own turns after the last gain.
    act(b, a, { ability: 'basic', targets: [foe(b)] }); // basic adds 2 more slices, refresh 3; skill 1
    expect(ast(b).skillLeft).toBe(1);
    expect(ast(b).slices).toBe(4);
    // Advance three Astra turns without adding slices (use a skill? can't, would refresh sliceLeft only on new slices;
    // use basic would add slices! Use custom emit of turnStart to tick only the durations).
    b.ctx.emit({ type: 'turnStart', unit: a, extra: false });
    expect(ast(b).skillLeft).toBe(0);
    expect(b.ctx.status(1, ASTRA_SKILL)).toBeUndefined();
    expect(ast(b).sliceLeft).toBe(2);
    b.ctx.emit({ type: 'turnStart', unit: a, extra: false });
    b.ctx.emit({ type: 'turnStart', unit: a, extra: false });
    expect(ast(b).slices).toBe(0);
    expect(b.ctx.status(a, ASTRA_SLICE)).toBeUndefined();
    expect(b.ctx.stats(1).CD).toBeCloseTo(allyBaseCd, 9);
    expect(b.ctx.stats(1).DMG_P ?? 0).toBeCloseTo(0, 9);
  });

  it('Ultimate 星夜的安可曲: 320% ATK AoE, 4-turn field (+32% VULN), 40% ATK additional damage on allied Basic hits, E4 doubles Ultimate and ×1.6 高歌', () => {
    const b = make([astra(), ally()], 2);
    const a = 0;
    const f0 = enemies(b)[0];
    const atkA = b.ctx.stats(a).ATK!;
    const mark = b.st.log.length;
    ult(b, a);
    const ultHits = hitsSince(b, mark, '星夜的安可曲');
    expect(ultHits).toHaveLength(2);
    for (const h of ultHits) expect(h.data.base).toBeCloseTo(atkA * 3.2, 4);
    // Field opened after damage.
    expect(ast(b).fieldTurns).toBe(4);
    expect(b.ctx.status(f0, ASTRA_FIELD_VULN)?.stats?.VULN).toBeCloseTo(0.32, 9);
    expect(b.ctx.status(f0, ASTRA_FIELD_VULN)?.remaining).toBe(4);
    expect(b.ctx.status(a, ASTRA_FIELD)?.remaining).toBe(4);
    expect(b.ctx.status(a, ASTRA_SLICE)?.stacks).toBe(1); // Ultimate itself gives 1 切分音
    // No Ellen → 40 Energy from zero-link + 5 from the Ultimate.
    expect(b.st.units[a].energy).toBeCloseTo(45, 5);
    // Ally Basic triggers the field's additional damage (40% of Astra's ATK at Ultimate Lv10).
    const mark2 = b.st.log.length;
    const allyBasic = b.ctx.hit(1, f0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(allyBasic.breakdown.vuln).toBeCloseTo(0.32, 9);
    // Use a real ally Basic action so the afterAttack hook runs.
    const mark3 = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [f0] });
    const add = hitsSince(b, mark3, '星夜的安可曲·附加傷害');
    expect(add).toHaveLength(1);
    expect(add[0].data.base).toBeCloseTo(atkA * 0.4, 4);
    expect(mark2).toBeGreaterThan(mark);
    // Field ticks at Astra's own turn starts and closes after 4 turns.
    for (let k = 0; k < 3; k++) act(b, a, { ability: 'basic', targets: [f0] });
    expect(ast(b).fieldTurns).toBe(1);
    expect(b.ctx.status(f0, ASTRA_FIELD_VULN)?.remaining).toBe(1);
    act(b, a, { ability: 'basic', targets: [f0] });
    expect(ast(b).fieldTurns).toBe(0);
    expect(b.ctx.status(f0, ASTRA_FIELD_VULN)).toBeUndefined();
    expect(b.ctx.status(a, ASTRA_FIELD)).toBeUndefined();
    // E4: 高歌 ×1.6 and Ultimate ×2.
    const e4 = make([astra({ eidolon: 4 }), ally()], 1);
    const fa = foe(e4);
    act(e4, 0, { ability: 'skill', targets: [] });
    const atk4 = e4.ctx.stats(0).ATK!;
    const m4 = e4.st.log.length;
    act(e4, 0, { ability: 'enhBasic', targets: [] });
    const g4 = hitsSince(e4, m4, '高歌，傾落華彩')[0];
    expect(g4.data.base).toBeCloseTo(atk4 * 1.6 * 1.6, 3);
    const e4b = make([astra({ eidolon: 4 }), ally()], 1);
    const m4b = e4b.st.log.length;
    const atk4b = e4b.ctx.stats(0).ATK!;
    ult(e4b, 0);
    const u4 = hitsSince(e4b, m4b, '星夜的安可曲')[0];
    expect(u4.data.base).toBeCloseTo(atk4b * 3.2 * 2, 3);
    expect(fa).toBeGreaterThan(0);
  });

  it('E1: field Basic hits add true damage equal to 24% of the attack total; 高歌 restores 20 Energy (A4 raised); E6: start with 10 切分音, field gives +20% RES PEN, and Ultimate restores 240 Energy every 4 casts', () => {
    const b = make([astra({ eidolon: 1 }), ally()], 1);
    const a = 0;
    const f = foe(b);
    // E1 A4: 高歌 restores 20 extra → 30 + 20 = 50 Energy.
    act(b, a, { ability: 'skill', targets: [] });
    const e0 = b.st.units[a].energy;
    const m0 = b.st.log.length;
    act(b, a, { ability: 'enhBasic', targets: [] });
    expect(b.st.units[a].energy - e0).toBeCloseTo(30 + 20, 5);
    const g = hitsSince(b, m0, '高歌，傾落華彩')[0];
    // Open the field with an Ultimate, then Basic with the ally.
    ult(b, a);
    const mark = b.st.log.length;
    act(b, 1, { ability: 'basic', targets: [f] });
    const markHits = allHitsSince(b, mark);
    const trueIdx = markHits.findIndex((h) => h.data.name === '用鼓點，讓群星律動·真實傷害');
    expect(trueIdx).toBeGreaterThan(0);
    const trueHit = markHits[trueIdx];
    // Total damage of the ally Basic is the hit immediately before the true-damage hit.
    const total = markHits.slice(0, trueIdx).reduce((s, h) => s + (h.data.damage ?? 0), 0);
    expect(trueHit.data.damage).toBeCloseTo(total * 0.24, 3);
    expect(g.data.base).toBeGreaterThan(0);

    // E6: 10 slices at battle start; 240 Energy restore triggers on casts 1 and 5; field RES PEN +20%.
    const e6 = make([astra({ eidolon: 6 }), ally()], 1);
    const f6 = foe(e6);
    expect(ast(e6).slices).toBe(10);
    expect(e6.ctx.status(0, ASTRA_SLICE)?.stacks).toBe(10);
    expect(e6.ctx.stats(0).RES_PEN ?? 0).toBeCloseTo(0, 9);
    const expectedEnergy = [240, 45, 45, 45, 240];
    for (let k = 0; k < 5; k++) {
      ult(e6, 0);
      expect(e6.st.units[0].energy).toBeCloseTo(expectedEnergy[k], 4);
      const probe = e6.ctx.hit(1, f6, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0];
      // While the field is active, all ally targets have +20% RES PEN.
      expect(e6.ctx.stats(1).RES_PEN ?? 0).toBeCloseTo(0.2, 9);
      expect(probe.breakdown.res! - (1 - probe.breakdown.resMulti!)).toBeCloseTo(0.2, 6);
    }
  });

  it('technique 游夢序曲: battle start auto-casts Skill without spending SP or Energy; 切分音 talent/A3 stacks cap at 10', () => {
    const b = make([astra({ technique: true }), ally()], 1);
    const a = 0;
    const baseAtk = 659.736 * 1.18;
    expect(b.ctx.status(1, ASTRA_SKILL)?.stats?.ATK_C).toBeCloseTo(baseAtk * 0.24 + 300, 6);
    expect(ast(b).skillLeft).toBe(3);
    expect(b.st.sp).toBe(3);
    expect(b.st.units[a].energy).toBeCloseTo(0, 6);
    // Add slices beyond the cap.
    for (let k = 0; k < 12; k++) b.ctx.emit({ type: 'afterAttack', unit: 1, kind: 'basic', targets: [foe(b)] });
    expect(ast(b).slices).toBe(10);
    const probe = b.ctx.hit(1, foe(b), { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(probe.breakdown.dmgBoost).toBeCloseTo(0.4 + 10 * 0.05, 9);
  });

  it('memosprites inherit Astra\'s Skill ATK buff and are eligible for her team aura (A3/E2/talent)', () => {
    // Robin Summeretto's memosprites (1512) are summoned mid-battle by her Skill; use Hyacine (1409) for 小伊卡.
    const b = make([astra(), { characterId: '1409', technique: false }, ally()], 2);
    const a = 0;
    const hy = 1;
    act(b, hy, { ability: 'skill', targets: [] }); // summons 小伊卡
    const memo = b.defs.findIndex((d) => d.memosprite === true);
    expect(memo).toBeGreaterThan(0);
    b.st.sp = 3;
    act(b, a, { ability: 'skill', targets: [] });
    expect(b.ctx.status(memo, ASTRA_SKILL)?.stats?.ATK_C).toBeGreaterThan(0);
    // Give slices via an ally attack and verify the memosprite gets A3 DMG + talent Basic boost.
    addSlice(b.ctx, a, 2, 'test');
    expect(b.ctx.stats(memo).DMG_P).toBeCloseTo(0.4, 9);
  });
});
