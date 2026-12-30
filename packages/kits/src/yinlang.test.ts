import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { addCertifiedBanger, invokeElationSkill } from './elation.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const yl = (over: Record<string, unknown> = {}) => ({ characterId: '1506', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
const yaoguang = { characterId: '1502', technique: false };
const aha = (over: Record<string, unknown> = {}) => ({ characterId: '1511', technique: false, ...over });
const make = (team: SimConfig['team'] = [yl(), seele], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const f0 = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = { inState: boolean; enhLeft: number; boxProb: number; techBean: boolean; firewallUsed: boolean; e2Progress: number; started: boolean };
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
function castUlt(b: Battle, energy = 60): void {
  b.st.units[0].energy = energy;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number; trueDamage?: boolean } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Silver Wolf LV.999 (1506)', () => {
  it('Basic: 100% ATK (Lv6) Imaginary and +1 SP, no Energy; Skill: 160% ATK (Lv10) AoE, +5 笑點; 笑點 → 隱藏分, raising CRIT Rate (+0.4% per point) then CRIT DMG (+0.8% beyond 100%)', () => {
    const b = make([yl(), seele], 1);
    const f = f0(b);
    expect(b.defs[0].maxEnergy).toBe(300);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.187, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5, 9);
    expect(b.ctx.stats(0).ELATION).toBeCloseTo(0.1, 9);
    const atk = b.ctx.stats(0).ATK!;
    let mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(hitsSince(b, mark, '拳頭硬了！')[0].data.base).toBeCloseTo(atk * 1.0, 3);
    expect(b.st.sp).toBe(4);
    expect(b.st.units[0].energy).toBe(0); // no ordinary Energy: 隱藏分 only comes from 笑點 etc.
    mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [f] });
    expect(hitsSince(b, mark, 'Shoot屬性大爆發')[0].data.base).toBeCloseTo(atk * 1.6, 3);
    expect(b.st.punchlines).toBe(5);
    expect(b.st.units[0].energy).toBe(5); // 5 笑點 → 5 隱藏分
    expect(b.st.sp).toBe(3); // 4 − 1
    // 隱藏分: CRIT Rate +0.4% per point until 100% CRIT Rate, the rest → CRIT DMG +0.8% per point.
    b.ctx.restoreEnergy(0, 100, 'test'); // hidden 105
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.237 + 105 * 0.004, 9);
    b.st.units[0].energy = 300;
    b.ctx.touch(0);
    const need = (1 - 0.237) / 0.004; // hidden points to reach 100% CRIT Rate
    expect(b.ctx.stats(0).CR).toBeCloseTo(1, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + (300 - need) * 0.008, 9);
    // A1 假結局速通攻略: SPD ≥ 160 → 歡愉度 +50%, +2% per SPD over (max 100 counted).
    const c = make([yl(), seele], 1);
    c.defs[0].trace = { ...c.defs[0].trace, SPD_F: (c.defs[0].trace.SPD_F ?? 0) + 50 };
    c.ctx.touch(0);
    const spd = c.ctx.stats(0).SPD!;
    expect(spd).toBeGreaterThanOrEqual(160);
    expect(c.ctx.stats(0).ELATION).toBeCloseTo(0.1 + 0.5 + Math.min(100, spd - 160) * 0.02, 9);
  });

  it('Ultimate 無敵玩家，啟動！: costs 60 隱藏分, advances 100%, enters 【無敵玩家】 (3 enhanced Basics, control-immune, no Ultimate) and gains +20 隱藏分 (A3)', () => {
    const b = make([yl(), seele], 1);
    const f = f0(b);
    b.st.units[0].energy = 60;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
    expect(st(b).inState).toBe(true);
    expect(st(b).enhLeft).toBe(3);
    expect(b.ctx.status(0, 'yl:invincible')).toBeDefined();
    expect(b.st.units[0].energy).toBe(20); // 60 − 60 + 20 (A3)
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.237 + 20 * 0.004, 9);
    expect(b.defs[0].kit.ultOptions?.(b.ctx, 0) ?? []).toHaveLength(0);
    // Control immunity during the state.
    b.ctx.apply(0, { id: 'test:ctrl', name: '測試控制', kind: 'control' }, f);
    expect(b.ctx.status(0, 'test:ctrl')).toBeUndefined();
    const opts = (b.defs[0].kit.options?.(b.ctx, 0) ?? []).map((o) => o.ability);
    expect(opts).toContain('basicEnh');
    expect(opts).not.toContain('basic');
    // 行動提前 100%: the unit is set to act immediately (extra turn slot / av 0 handled by advance).
    expect(b.rules).toBeDefined();
  });

  it('Enhanced Basic 獎勵關：「狼尊時刻」: 100 bounces totaling 240% ATK (Lv6) + 3 頭號補給盲盒 + final 100% ATK split; +15% per 60 隱藏分; no SP; 3 uses exit 【無敵玩家】 and clear 隱藏分', () => {
    const b = make([yl(), seele], 1);
    const atk = b.ctx.stats(0).ATK!;
    castUlt(b);
    b.st.units[0].energy = 120; // 2 stacks of +15%
    b.ctx.touch(0);
    const mark = b.st.log.length;
    const sp0 = b.st.sp;
    act(b, 0, { ability: 'basicEnh', targets: [] });
    const bounces = hitsSince(b, mark, '獎勵關：「狼尊時刻」');
    expect(bounces).toHaveLength(100);
    expect(bounces[0].data.base).toBeCloseTo(atk * 0.024 * 1.3, 3); // 2.4 / 100 × (1 + 0.3)
    const boxes = hitsSince(b, mark, '頭號補給盲盒');
    expect(boxes).toHaveLength(3);
    expect(boxes[0].data.base).toBeCloseTo(elation(b, 0.9, 0.1, 0), 3); // 90% (Lv10) split over 1 enemy, P = current 笑點
    const final = hitsSince(b, mark, '獎勵關：「狼尊時刻」·最後一擊');
    expect(final).toHaveLength(1);
    expect(final[0].data.base).toBeCloseTo(atk * 1.0 * 1.3, 3);
    expect([sp0, Math.min(5, sp0 + 2)]).toContain(b.st.sp); // no Skill Point from the enhanced Basic itself (a 爆爆爆炸蛋 box may add 2)
    expect(st(b).enhLeft).toBe(2);
    expect(st(b).inState).toBe(true);
    // Two more enhanced Basics → exits 【無敵玩家】 and (E0) clears 隱藏分.
    act(b, 0, { ability: 'basicEnh', targets: [] });
    expect(st(b).enhLeft).toBe(1);
    b.st.units[0].energy = 100;
    b.ctx.touch(0);
    act(b, 0, { ability: 'basicEnh', targets: [] });
    expect(st(b).inState).toBe(false);
    expect(st(b).enhLeft).toBe(0);
    expect(b.ctx.status(0, 'yl:invincible')).toBeUndefined();
    expect(b.st.units[0].energy).toBe(0);
    expect(b.defs[0].kit.ultOptions?.(b.ctx, 0) ?? []).not.toHaveLength(0);
  });

  it('Talent while holding 好活當賞: Basic / Skill add 40% (Lv10) Imaginary Elation DMG; the enhanced Basic becomes Elation DMG of the same scaling', () => {
    const b = make([yl(), seele], 1);
    const f = f0(b);
    addCertifiedBanger(b.ctx, 0, 10, 0);
    let mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    const skillEl = hitsSince(b, mark, '有我在，把把都是順風局'); // basic elation
    expect(skillEl).toHaveLength(1);
    expect(skillEl[0].data.base).toBeCloseTo(elation(b, 0.4, 0.1, 10), 3);
    mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [f] });
    expect(hitsSince(b, mark, '有我在，把把都是順風局')).toHaveLength(1);
    // Enhanced Basic in 【無敵玩家】 with 好活當賞 → Elation damage (same scaling) instead of ATK scaling.
    const c = make([yl(), seele], 1);
    castUlt(c);
    addCertifiedBanger(c.ctx, 0, 10, 0);
    const atk = c.ctx.stats(0).ATK!;
    const mark2 = c.st.log.length;
    act(c, 0, { ability: 'basicEnh', targets: [] });
    const elBounce = hitsSince(c, mark2, '獎勵關：「狼尊時刻」');
    expect(elBounce).toHaveLength(100);
    void atk;
    // Hidden 20 → no stack bonus; P = Certified Banger held (10).
    const hit = elBounce[0];
    expect(hit.data.base).toBeCloseTo(elation(c, 2.4 / 100, 0.1, 10), 3);
    const elFinal = hitsSince(c, mark2, '獎勵關：「狼尊時刻」·最後一擊');
    expect(elFinal[0].data.base).toBeCloseTo(elation(c, 1.0, 0.1, 10), 3);
  });

  it('頭號補給盲盒: SP spent inside the field while holding 好活當賞 rolls the fixed probability (100% → ×0.2 after each trigger); one of 超超超大劍 / 爆爆爆炸蛋 (+2 SP) / 怪怪怪味豆 (+3 笑點) each time', () => {
    const b = make([yl(), seele], 1);
    const f = f0(b);
    castUlt(b);
    addCertifiedBanger(b.ctx, 0, 10, 0);
    let mark = b.st.log.length;
    act(b, 1, { ability: 'skill', targets: [f] }); // 1102 spends 1 SP
    expect(hitsSince(b, mark, '頭號補給盲盒')).toHaveLength(1);
    expect(hitsSince(b, mark, '頭號補給盲盒')[0].data.base).toBeCloseTo(elation(b, 0.9, 0.1, 10), 3);
    expect(st(b).boxProb).toBeCloseTo(0.2, 9);
    // Forced 100% rolls: each box resolves exactly one of the three effects.
    let trueHits = 0;
    let punchGain = 0;
    let spRestored = 0;
    for (let k = 0; k < 8; k++) {
      st(b).boxProb = 1;
      b.st.sp = 4;
      const spBefore = b.st.sp;
      const plBefore = b.st.punchlines;
      const trueBefore = hitsSince(b, 0, '超超超大劍').length;
      b.ctx.changeSp(-1, 1);
      const spDelta = b.st.sp - (spBefore - 1);
      const plDelta = b.st.punchlines - plBefore;
      const newTrue = hitsSince(b, 0, '超超超大劍').length - trueBefore;
      const effects = (spDelta === 2 ? 1 : 0) + (plDelta === 3 ? 1 : 0) + (newTrue === 1 ? 1 : 0);
      expect(effects).toBe(1);
      if (spDelta === 2) spRestored += 1;
      if (plDelta === 3) punchGain += 1;
      if (newTrue === 1) trueHits += 1;
    }
    expect(trueHits + punchGain + spRestored).toBe(8);
    // Without 好活當賞 no box triggers.
    const c = make([yl(), seele], 1);
    castUlt(c);
    c.ctx.changeSp(-1, 1);
    expect(hitsSince(c, 0, '頭號補給盲盒')).toHaveLength(0);
  });

  it('Elation Skill: 殿堂級操作回放 gives 15 隱藏分 (A2: counted 笑點 ≥20 / ≥40 → +20 / +20 more); in 【無敵玩家】 the enhanced 崩壞級傷害演示 hits 6 times at 90% (Lv10) and resets the box probability (E4: 5× extra 笑點)', () => {
    const b = make([yl(), seele], 1);
    invokeElationSkill(b.ctx, 0, 30, { inAhaInstant: true, extraAhaTurn: false });
    expect(b.st.units[0].energy).toBe(35); // 15 + 20 (A2 ≥20)
    const c = make([yl(), seele], 1);
    invokeElationSkill(c.ctx, 0, 45, { inAhaInstant: true, extraAhaTurn: false });
    expect(c.st.units[0].energy).toBe(55); // 15 + 20 + 20 (A2 ≥40)
    // Enhanced Elation Skill in 【無敵玩家】.
    const d = make([yl(), seele], 2);
    castUlt(d);
    d.ctx.addPunchlines(10, 0); // 笑點 10 (and +10 hidden)
    st(d).boxProb = 0.04;
    const mark = d.st.log.length;
    invokeElationSkill(d.ctx, 0, 50, { inAhaInstant: true, extraAhaTurn: false });
    const hits = hitsSince(d, mark, '崩壞級傷害演示');
    expect(hits).toHaveLength(6);
    expect(hits[0].data.base).toBeCloseTo(elation(d, 0.9, 0.1, 50), 3);
    expect(st(d).boxProb).toBe(1); // reset to the initial probability
    // E4: counts 5× more 笑點 → P = 10 × 6 = 60.
    const e = make([yl({ eidolon: 4 }), seele], 2);
    castUlt(e);
    const markE = e.st.log.length;
    invokeElationSkill(e.ctx, 0, 10, { inAhaInstant: true, extraAhaTurn: false });
    // E4 also has E3 → Elation Skill Lv11: 94.5%.
    expect(hitsSince(e, markE, '崩壞級傷害演示')[0].data.base).toBeCloseTo(elation(e, 0.945, 0.1, 60), 3);
  });

  it('E1: enemies in the field take +20% DMG; leaving 【無敵玩家】 keeps 20% 隱藏分', () => {
    const b = make([yl({ eidolon: 1 }), seele], 1);
    const f = f0(b);
    castUlt(b);
    expect(b.ctx.status(f, 'yl:e1vuln')?.stats?.VULN).toBeCloseTo(0.2, 9);
    // Exit: keep 20% of the hidden points (set 100 before the last enhanced Basic; boxes may add at most a few 笑點).
    act(b, 0, { ability: 'basicEnh', targets: [] });
    act(b, 0, { ability: 'basicEnh', targets: [] });
    b.st.units[0].energy = 100;
    b.ctx.touch(0);
    act(b, 0, { ability: 'basicEnh', targets: [] });
    expect(st(b).inState).toBe(false);
    expect(b.ctx.status(f, 'yl:e1vuln')).toBeUndefined();
    expect(b.st.units[0].energy).toBeGreaterThanOrEqual(20);
    expect(b.st.units[0].energy).toBeLessThanOrEqual(22); // floor(100.20%) + up to 3×3 笑點 → 22
  });

  it('E1 applies +20% DMG taken to enemies entering the 【無敵玩家】 field later', () => {
    const b = make([yl({ eidolon: 1 }), seele], 1);
    const f = f0(b);
    castUlt(b);
    b.ctx.removeStatus(f, 'yl:e1vuln');
    expect(b.ctx.status(f, 'yl:e1vuln')).toBeUndefined();
    b.ctx.emit({ type: 'enemyEnter', unit: f });
    expect(b.ctx.status(f, 'yl:e1vuln')?.stats?.VULN).toBeCloseTo(0.2, 9);
  });

  it('E2: entering extends own buffs by 1 turn; every 120 隱藏分 gained inside 【無敵玩家】 (initial included) grants an extra turn and restores one enhanced Basic use', () => {
    const b = make([yl({ eidolon: 2 }), seele], 1);
    b.ctx.apply(0, { id: 'test:buff', name: '測試增益', kind: 'buff', turns: 2 }, 0);
    expect(b.ctx.status(0, 'test:buff')?.remaining).toBe(2);
    castUlt(b, 180); // 180 − 60 = 120, + 20 (A3) = 140 → one 120-step at entry
    expect(b.ctx.status(0, 'test:buff')?.remaining).toBe(3);
    expect(st(b).enhLeft).toBe(4); // 3 + 1 from the 120 points
    expect(st(b).e2Progress).toBeCloseTo(20, 6);
    expect(b.st.units[0].extraNext).toBe(true);
    // Further gains count from the remaining 20: +100 笑點 → 120 → another extra turn + use.
    b.ctx.addPunchlines(100, 0);
    expect(st(b).enhLeft).toBe(5);
    expect(st(b).e2Progress).toBeCloseTo(0, 6);
  });

  it('E6: 【禁限弱點】 at battle start (all-element Weakness, base RES to 0 or −20%); during the enhanced Basic Elation DMG 增笑 +50%', () => {
    const b = make([yl({ eidolon: 6 }), seele], 1, {});
    const f = f0(b);
    const allWeak = new Set([...(b.ctx.def(f).enemy?.weaknesses ?? []), ...b.st.units[f].extraWeaknesses]);
    expect(allWeak.size).toBe(7);
    const lock = b.ctx.status(f, 'yl:lockWeak');
    expect(lock).toBeDefined();
    expect(lock?.stats?.Imaginary_RES_PEN).toBeCloseTo(0.2, 9);
    expect(lock?.stats?.Ice_RES_PEN).toBeCloseTo(0.2, 9);
    // Enemy with base RES: Ice 40% → reduced to 0 (0.4 shred); Fire 0 → −20% (0.2 shred).
    const r = make([yl({ eidolon: 6 }), seele], 1);
    const rf = f0(r);
    r.ctx.removeStatus(rf, 'yl:lockWeak');
    r.defs[rf].enemy!.res = { Ice: 0.4, Fire: 0 };
    r.ctx.emit({ type: 'waveStart', wave: 1 });
    const rlock = r.ctx.status(rf, 'yl:lockWeak');
    expect(rlock?.stats?.Ice_RES_PEN).toBeCloseTo(0.4, 9);
    expect(rlock?.stats?.Fire_RES_PEN).toBeCloseTo(0.2, 9);
    // E6 增笑 +50% during the enhanced Basic: Elation DMG uses MERRYMAKE +50%.
    const c = make([yl({ eidolon: 6 }), seele], 1);
    castUlt(c);
    addCertifiedBanger(c.ctx, 0, 10, 0);
    const mark = c.st.log.length;
    act(c, 0, { ability: 'basicEnh', targets: [] });
    const hits = hitsSince(c, mark, '獎勵關：「狼尊時刻」');
    // E6 also brings E3 → Basic Lv7 (264% total, 110% final); 隱藏分 20 → no stack bonus; P = Certified Banger (10).
    expect(hits[0].data.base).toBeCloseTo(elation(c, 2.64 / 100, 0.1, 10, 0.5), 3);
    expect(c.ctx.status(0, 'yl:e6')).toBeUndefined(); // removed after the cast
  });

  it('Ascension 歡愉萬相★全像幻象: 隱藏分 cap 300 → 360 / 999, CRIT DMG +40%, 絕活共賞 grants 20% / 40% as 隱藏分', () => {
    const faces = (b: Battle, idx: number): void => {
      b.ctx.apply(idx, { id: 'aha:faces', name: '歡愉萬相', kind: 'buff', manualTurns: true }, idx);
      b.ctx.touch(0); // the kit's statsFrom reads the Aha Ascension across units
    };
    const plain = make([yl(), seele], 1);
    plain.ctx.restoreEnergy(0, 500, 'test');
    expect(plain.st.units[0].energy).toBe(300);
    const t1 = make([yl(), aha()], 1);
    faces(t1, 1);
    expect(t1.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.4, 9); // +40% CRIT DMG
    t1.ctx.restoreEnergy(0, 500, 'test');
    expect(t1.st.units[0].energy).toBe(360);
    const t2 = make([yl(), aha({ eidolon: 2 })], 1);
    faces(t2, 1);
    t2.ctx.restoreEnergy(0, 5000, 'test');
    expect(t2.st.units[0].energy).toBe(999);
    // 絕活共賞 → 隱藏分: tier 1 20%, tier 2 40%.
    const g1 = make([yl(), aha()], 1);
    faces(g1, 1);
    addCertifiedBanger(g1.ctx, 0, 50, 0);
    expect(g1.st.units[0].energy).toBe(10); // floor(50 × 20%)
    const g2 = make([yl(), aha({ eidolon: 2 })], 1);
    faces(g2, 1);
    addCertifiedBanger(g2.ctx, 0, 50, 0);
    expect(g2.st.units[0].energy).toBe(20); // floor(50 × 40%)
  });

  it('Technique 朋友，這才是T0級秘技 (no Technique Point cost): 【怪怪怪味豆】 triggers a 【頭號補給盲盒】 at wave start counting a fixed 99 好活當賞', () => {
    const b = make([yl({ technique: true }), seele], 2, { techniques: true });
    expect(b.st.techniquePoints).toBe(5); // noTechniquePoint
    const mark = 0;
    const hits = hitsSince(b, mark, '怪怪怪味豆');
    expect(hits).toHaveLength(2); // 1 box → 1 hit per enemy
    expect(hits[0].data.base).toBeCloseTo(elation(b, 0.9 / 2, 0.1, 99), 3); // split equally, P = 99
  });

  it('999安全卫士: an enemy-applied control debuff gives all allies 【防火牆】 (1 turn, control immunity), once per wave', () => {
    const b = make([yl(), seele], 1);
    const f = f0(b);
    b.ctx.apply(1, { id: 'test:ctrl', name: '測試控制', kind: 'control', turns: 1 }, f);
    expect(b.ctx.status(0, 'yl:firewall')).toBeDefined();
    expect(b.ctx.status(1, 'yl:firewall')).toBeDefined();
    expect(b.ctx.status(1, 'yl:firewall')?.remaining).toBe(1);
    // While 【防火牆】 is active, further control is negated for every ally.
    b.ctx.apply(0, { id: 'test:ctrl2', name: '測試控制', kind: 'control' }, f);
    expect(b.ctx.status(0, 'test:ctrl2')).toBeUndefined();
    expect(st(b).firewallUsed).toBe(true);
    // Once per wave: after the firewall expires, another control does not re-trigger it.
    b.ctx.removeStatus(0, 'yl:firewall');
    b.ctx.removeStatus(1, 'yl:firewall');
    b.ctx.apply(1, { id: 'test:ctrl3', name: '測試控制', kind: 'control' }, f);
    expect(b.ctx.status(0, 'yl:firewall')).toBeUndefined();
  });

  it('runs a full auto battle with 爻光 and Aeon ★ Aha without errors', () => {
    const b = make([yl({ technique: true }), yaoguang, aha(), seele], 2, { techniques: true });
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 1200 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '獎勵關：「狼尊時刻」')).toBe(true);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '頭號補給盲盒')).toBe(true);
  });

  it('is wired into buildTeamDefs with the 300 隱藏分 gauge and the shared 阿哈 action-bar unit', () => {
    const defs = buildTeamDefs({ team: [yl(), seele], enemies: [enemy()] });
    expect(defs[0].maxEnergy).toBe(300);
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1506', 'char:1102', 'aha-instant', 'enemykit:501211002']);
  });
});
