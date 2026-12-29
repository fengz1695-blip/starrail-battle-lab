import { beforeAll, describe, expect, it } from 'vitest';
import { advance, type Battle, type BattleOptions } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { rinKit } from './rin.ts';

beforeAll(() => {
  KIT_BUILDERS['1508'] = rinKit;
});

type Ally = SimConfig['team'][number];

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const rin = (over: Partial<Ally> = {}): Ally => ({ characterId: '1508', technique: false, ...over });
const archer = (over: Partial<Ally> = {}): Ally => ({ characterId: '1015', technique: false, ...over });
const make = (team: SimConfig['team'], enemies: SimConfig['enemies'] = [enemy()], opts: BattleOptions = {}): Battle =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const enemyIdx = (b: Battle, n = 0): number => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0)[n];
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  for (let k = 0; k < b.defs.length; k++) b.st.units[k].av = k === i ? 0 : 1e6;
};
const hits = (b: Battle, text: string) => b.st.log.filter((l) => l.kind === 'hit' && l.text.includes(text));
const num = (l: { data?: unknown }, key: string): number => (l.data as Record<string, number>)[key];
const rinState = (b: Battle, i = 0) => b.st.units[i].mods[0] as { gemEnergy: number; shadowGem: number; jointUsed: boolean; archerCastNo: number };

describe('Rin Tohsaka (1508)', () => {
  it('battle start: 20 Gem Energy (30 with technique), A2 ATK/RES PEN, SP cap +2, A4 SPD +20%', () => {
    const b = make([rin()]);
    // A2 秉持優雅: SP cap +2 while Rin is on the field.
    expect(b.defs[0].kit.maxSp!(b.ctx, 0)).toBe(2);
    // Talent 寶石魔術: enter battle with 20 Gem Energy.
    expect(rinState(b).gemEnergy).toBe(20);
    // A2: entering battle, ATK +150% and Quantum RES PEN +15%.
    expect(b.ctx.status(0, 'rin:a2')?.stats).toMatchObject({ ATK_P: 1.5, Quantum_RES_PEN: 0.15 });
    expect(b.ctx.stats(0).ATK).toBeCloseTo(698.544 * (1 + 0.18 + 1.5), 4);
    expect(b.ctx.stats(0).Quantum_RES_PEN).toBeCloseTo(0.15, 6);
    // A4 淑女風範: entering battle, SPD +20% for 3 turns.
    const a4 = b.ctx.status(0, 'rin:a4');
    expect(a4?.stats?.SPD_P).toBe(0.2);
    expect(a4?.remaining).toBe(3);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(102 * 1.2, 4);

    // Technique 轉換充能 (raw skill 150807): +10 Gem Energy at the start of the next battle, no attack.
    const t = make([rin({ technique: true })]);
    expect(rinState(t).gemEnergy).toBe(30);
    expect(t.st.log.filter((l) => l.kind === 'hit')).toHaveLength(0);
  });

  it('Talent: SP consumed/restored gives Gem Energy and a CRIT DMG buff to that ally; E4 stacks it twice on Rin', () => {
    const b = make([rin(), { characterId: '1102', technique: false }], [enemy()], { startSp: 3 });
    const e = enemyIdx(b);
    const cdBefore = b.ctx.stats(1).CD ?? 0;
    focus(b, 1);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.st.sp).toBe(4);
    expect(rinState(b).gemEnergy).toBe(21);
    const buff = b.ctx.status(1, 'rin:talent');
    expect(buff?.stats?.CD).toBeCloseTo(0.7, 6); // Talent Lv10: 70%
    expect(buff?.stacks).toBe(1);
    expect((b.ctx.stats(1).CD ?? 0) - cdBefore).toBeCloseTo(0.7, 6);

    // Force the normal Skill (Gem Energy < 15, SP < 7): its -1 SP triggers the Talent on Rin herself.
    rinState(b).gemEnergy = 0;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(b.st.sp).toBe(3);
    expect(rinState(b).gemEnergy).toBe(1);
    expect(b.ctx.status(0, 'rin:talent')?.stacks).toBe(1);

    // E4: the Talent's CRIT DMG buff stacks up to 2 times when it applies to Rin.
    const e4 = make([rin({ eidolon: 4 })], [enemy()], { startSp: 4 });
    const ee = enemyIdx(e4);
    for (let k = 0; k < 2; k++) {
      rinState(e4).gemEnergy = 0; // stay below the enhanced threshold (SP 4 → 3 → 2)
      focus(e4, 0);
      advance(e4, { ults: () => [], action: () => ({ ability: 'skill', targets: [ee] }) });
    }
    const stacked = e4.ctx.status(0, 'rin:talent');
    expect(stacked?.stacks).toBe(2);
    // 2 stacks × 70% on top of base 50% CRIT DMG + 37.3% trace.
    expect((e4.ctx.stats(0).CD ?? 0) - (0.5 + 0.373)).toBeCloseTo(1.4, 6);
    // Without E4 the same two Skill casts keep a single stack.
    const e0 = make([rin()], [enemy()], { startSp: 4 });
    const e0e = enemyIdx(e0);
    for (let k = 0; k < 2; k++) {
      rinState(e0).gemEnergy = 0;
      focus(e0, 0);
      advance(e0, { ults: () => [], action: () => ({ ability: 'skill', targets: [e0e] }) });
    }
    expect(e0.ctx.status(0, 'rin:talent')?.stacks).toBe(1);
  });

  it('Skill enhances at 15+ Gem Energy or 7+ SP into 第二魔法實驗: SP drain, 2 Gem/SP, 3 Gem per bounce, 20/2 Toughness', () => {
    const b = make([rin()], [enemy()], { startSp: 5 });
    const e = enemyIdx(b);
    b.defs[e].enemy!.weaknesses = ['Quantum'];
    b.st.units[e].toughness = 10000;
    const opts = b.defs[0].kit.options!(b.ctx, 0);
    expect(opts.some((o) => o.ability === 'enhancedSkill')).toBe(true);
    expect(opts.some((o) => o.ability === 'skill')).toBe(false);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('enhancedSkill');

    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'enhancedSkill', targets: [e] }) });

    // SP 5 → 2 (3 SP spent): +3 Talent (1 per SP) + 6 enhanced Skill (2 per SP) → 20 + 9 = 29.
    // 29 → 9 bounces (27 Gem Energy spent), 2 left.
    expect(b.st.sp).toBe(2);
    expect(rinState(b).gemEnergy).toBe(2);
    expect(rinState(b).shadowGem).toBe(0);
    const all = hits(b, '第二魔法實驗');
    const bounces = hits(b, '第二魔法實驗·彈射');
    expect(all).toHaveLength(10);
    expect(bounces).toHaveLength(9);
    const atk = b.ctx.stats(0).ATK!;
    expect(num(all[0], 'base')).toBeCloseTo(0.9 * atk, 4);
    for (const l of bounces) expect(num(l, 'base')).toBeCloseTo(0.9 * atk, 4);
    // Toughness: 20 on the opening AoE hit + 2 per bounce = 38 (wiki 群攻20/单攻2).
    expect(10000 - b.st.units[e].toughness).toBeCloseTo(20 + 2 * 9, 6);
    // A4 is refreshed after casting the enhanced Skill.
    expect(b.ctx.status(0, 'rin:a4')?.stats?.SPD_P).toBe(0.2);

    // SP threshold: 7 SP (with Gem Energy 0) enhances; 6 SP does not.
    const c = make([rin()], [enemy()], { startSp: 7 });
    rinState(c).gemEnergy = 0;
    expect(c.defs[0].kit.options!(c.ctx, 0).some((o) => o.ability === 'enhancedSkill')).toBe(true);
    c.st.sp = 6;
    expect(c.defs[0].kit.options!(c.ctx, 0).some((o) => o.ability === 'enhancedSkill')).toBe(false);
    expect(c.defs[0].kit.options!(c.ctx, 0).some((o) => o.ability === 'skill')).toBe(true);

    // E2: Rin's Skill DMG +30% (DMG boost zone) on top of the 8% Quantum DMG trace.
    const e2 = make([rin({ eidolon: 2 })], [enemy()], { startSp: 5 });
    const e2e = enemyIdx(e2);
    focus(e2, 0);
    advance(e2, { ults: () => [], action: () => ({ ability: 'enhancedSkill', targets: [e2e] }) });
    expect(num(hits(e2, '第二魔法實驗')[0], 'dmgBoost')).toBeCloseTo(0.08 + 0.3, 6);
  });

  it('Ultimate: 600%/200% AoE, +1 SP, +20% DMG taken (3 turns), A6 +12 Gem Energy; E6 +24, extra turn, RES PEN', () => {
    const b = make([rin()], [enemy(), enemy()], { startSp: 3 });
    const [e1, e2] = [enemyIdx(b, 0), enemyIdx(b, 1)];
    b.st.units[0].energy = 160;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e1] }], action: () => { throw new Error('no turn expected'); } });
    const atk = b.ctx.stats(0).ATK!;
    const ultHits = hits(b, '山脈震撼');
    expect(ultHits).toHaveLength(2);
    const primary = ultHits.find((l) => l.target === e1)!;
    const other = ultHits.find((l) => l.target === e2)!;
    expect(num(primary, 'base')).toBeCloseTo(6 * atk, 4);
    expect(num(other, 'base')).toBeCloseTo(2 * atk, 4);
    // The DMG-taken debuff is applied after the Ultimate's damage (its own hit sees no VULN).
    expect(num(primary, 'vuln')).toBe(0);
    // Ult restores 1 SP → Talent +1 Gem Energy; A6 +12 → 20 + 1 + 12 = 33.
    expect(b.st.sp).toBe(4);
    expect(rinState(b).gemEnergy).toBe(33);
    for (const e of [e1, e2]) {
      const debuff = b.ctx.status(e, 'rin:ult');
      expect(debuff?.stats?.VULN).toBeCloseTo(0.2, 6);
      expect(debuff?.remaining).toBe(3);
    }
    expect(b.ctx.stats(0).RES_PEN ?? 0).toBe(0);

    // E6: +24 more Gem Energy (total 57), All-Type RES PEN +20%, and 1 extra turn.
    const e6 = make([rin({ eidolon: 6 })], [enemy()], { startSp: 3 });
    const ee = enemyIdx(e6);
    e6.st.units[0].energy = 160;
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [ee] }], action: () => { throw new Error('no turn expected'); } });
    expect(rinState(e6).gemEnergy).toBe(20 + 1 + 12 + 24);
    expect(e6.st.units[0].extraNext).toBe(true);
    expect(e6.ctx.stats(0).RES_PEN).toBeCloseTo(0.2, 6);
    const step = advance(e6, { ults: () => [], action: () => ({ ability: 'basic', targets: [ee] }) });
    expect(step).toMatchObject({ kind: 'action', unit: 0 });
  });

  it('E1: an enhanced Skill consuming 30+ Gem Energy grants equal Shadow Gem; the next cast spends Shadow Gem only', () => {
    const b = make([rin({ eidolon: 1 })], [enemy()], { startSp: 7 });
    const e = enemyIdx(b);
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'enhancedSkill', targets: [e] }) });
    // SP 7 → 2 (5 SP): 20 + 5 (Talent) + 10 (enhanced Skill) = 35 → 11 bounces = 33 spent, 2 left.
    expect(b.st.sp).toBe(2);
    expect(rinState(b).gemEnergy).toBe(2);
    expect(rinState(b).shadowGem).toBe(33);
    expect(hits(b, '第二魔法實驗·彈射')).toHaveLength(11);

    // Holding Shadow Gem keeps the Skill enhanced (2 Gem Energy, 2 SP); raise SP to 5 to verify the
    // Shadow-Gem cast neither drains SP nor consumes Gem Energy.
    b.st.sp = 5;
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'enhancedSkill')).toBe(true);
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'enhancedSkill', targets: [e] }) });
    expect(rinState(b).shadowGem).toBe(0);
    expect(b.st.sp).toBe(5);
    expect(rinState(b).gemEnergy).toBe(2);
    // 33 Shadow Gem → 11 bounces; the Shadow-Gem cast does not grant new Shadow Gem.
    expect(hits(b, '第二魔法實驗·彈射')).toHaveLength(22);
    // With no Shadow Gem, 2 Gem Energy and 5 SP the Skill is no longer enhanced.
    const opts = b.defs[0].kit.options!(b.ctx, 0);
    expect(opts.some((o) => o.ability === 'enhancedSkill')).toBe(false);
    expect(opts.some((o) => o.ability === 'skill')).toBe(true);

    // A cast under 30 Gem Energy consumed grants no Shadow Gem (SP 5 → 2: 20 + 9 = 29 → 9 bounces = 27).
    const c = make([rin({ eidolon: 1 })], [enemy()], { startSp: 5 });
    focus(c, 0);
    advance(c, { ults: () => [], action: () => ({ ability: 'enhancedSkill', targets: [enemyIdx(c)] }) });
    expect(rinState(c).gemEnergy).toBe(2);
    expect(rinState(c).shadowGem).toBe(0);
  });

  it('自在遠坂流: after Archer\'s Skill with SP ≤ 3 (or the 5th cast in 迴路連接) the joint follow-up restores 4 SP once per Rin turn', () => {
    const b = make([rin(), archer()], [enemy()], { startSp: 4 });
    const e = enemyIdx(b);
    const archerIdx = 1;
    // Archer's Skill costs 2 SP: 4 → 2 (≤ 3) → the joint follow-up triggers.
    focus(b, archerIdx);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(rinState(b).jointUsed).toBe(true);
    const jointHits = hits(b, '自在遠坂流');
    expect(jointHits).toHaveLength(2);
    const archerHit = jointHits.find((l) => l.text.includes('·Archer'))!;
    const rinHit = jointHits.find((l) => !l.text.includes('·Archer'))!;
    expect(num(archerHit, 'base')).toBeCloseTo(3 * b.ctx.stats(archerIdx).ATK!, 4); // 300% at Talent Lv10
    expect(num(rinHit, 'base')).toBeCloseTo(3 * b.ctx.stats(0).ATK!, 4);
    // 2 + 4 = 6 SP; Talent: Archer's Skill spend +2 Gem Energy, the restore +4 → 20 + 6 = 26.
    expect(b.st.sp).toBe(6);
    expect(rinState(b).gemEnergy).toBe(26);
    // Sourced from Archer, so Archer's 心眼（真） does not chain off the joint attack.
    expect(hits(b, '心眼（真）')).toHaveLength(0);

    // Archer's Skill keeps his turn open; a Basic ends it. Rin's turn end resets the trigger.
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    // Archer's battle-start charge would trigger 心眼（真） when Rin attacks; clear it for a clean Basic.
    (b.st.units[archerIdx].mods[0] as { charge: number }).charge = 0;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(rinState(b).jointUsed).toBe(false);

    // After the reset a second trigger is possible.
    b.st.sp = 2;
    focus(b, archerIdx);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(rinState(b).jointUsed).toBe(true);
    expect(hits(b, '自在遠坂流')).toHaveLength(4);
    expect(b.st.sp).toBe(4); // 2 − 2 + 4

    // The other trigger: the 5th Skill cast in the current 迴路連接, even with SP > 3.
    const c = make([rin(), archer()], [enemy()], { startSp: 9 });
    const ce = enemyIdx(c);
    focus(c, 1);
    for (let k = 0; k < 5; k++) {
      // Keep SP above 3 after the 2-SP cost so only the 5th-cast clause triggers 自在遠坂流.
      c.st.sp = 6;
      advance(c, { ults: () => [], action: () => ({ ability: 'skill', targets: [ce] }) });
    }
    expect(rinState(c).jointUsed).toBe(true);
    expect(hits(c, '自在遠坂流')).toHaveLength(2);
    expect(c.st.sp).toBe(8); // 6 − 2 + 4
    expect(rinState(c).gemEnergy).toBe(20 + 5 * 2 + 4);
  });
});
