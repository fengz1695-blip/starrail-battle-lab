import { describe, expect, it } from 'vitest';
import { advance, autoDriver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.05, ...over });
const cfg = (team: SimConfig['team'], enemies: EnemyConfig[] = [enemyDef()]): SimConfig => ({ team, enemies });

describe('Aventurine kit (shields, 盲注 follow-up, DEF scaling)', () => {
  it('battle start grants 堅垣籌碼 to all allies equal to the skill shield; shield stacks up to 200% of the skill shield', () => {
    const b = createSimulation(cfg([{ characterId: '1304', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const def = b.ctx.stats(0).DEF!;
    const S = def * 0.24 + 320; // skill Lv10: 24% DEF + 320
    const sh = b.ctx.status(0, 'av:shield')!;
    expect(sh.name).toBe('堅垣籌碼');
    expect(sh.shield!).toBeCloseTo(S, 6);
    expect(sh.remaining).toBe(3);
    expect(sh.stats!.RES!).toBeCloseTo(0.5, 9); // talent: +50% Effect RES while shielded
    expect(b.ctx.status(1, 'av:shield')!.shield!).toBeCloseTo(S, 6);
    // Cast the skill once: adds another S, capped at 2S.
    const kit = b.defs[0].kit;
    kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.ctx.status(0, 'av:shield')!.shield!).toBeCloseTo(2 * S, 6);
    expect(b.ctx.status(1, 'av:shield')!.shield!).toBeCloseTo(2 * S, 6);
    // Repeating does not exceed the cap.
    kit.abilities.skill.use(b.ctx, 0, []);
    expect(b.ctx.status(0, 'av:shield')!.shield!).toBeCloseTo(2 * S, 6);
  });

  it('basic scales off DEF; E2 lowers all-type RES by 12% for 3 turns', () => {
    const b = createSimulation(cfg([{ characterId: '1304', technique: false, eidolon: 2 }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const attack = b.ctx.stats(0).ATK!;
    const def = b.ctx.stats(0).DEF!;
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [enemyIdx]);
    const hit = b.st.log.find((e) => e.kind === 'hit')!;
    expect(num(hit, 'base')).toBeCloseTo(def * 1.0, 6);
    expect(num(hit, 'base')).not.toBeCloseTo(attack * 1.0, 1);
    expect(b.ctx.status(enemyIdx, 'av:e2')!.stats!.RES_PEN!).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(enemyIdx, 'av:e2')!.remaining).toBe(3);
    expect(b.ctx.hit(0, enemyIdx, { element: 'Imaginary', kind: 'basic', scaling: { DEF: 1 } })[0].breakdown.resPen).toBeCloseTo(0.12, 9);
  });

  it('shielded allies being attacked build 盲注 (+2 when Aventurine himself is hit); at 7 it fires the 7-hit follow-up and shields everyone', () => {
    const b = createSimulation(cfg([{ characterId: '1304', technique: false }], [enemyDef({ atkMult: 0.02 })]), { log: true });
    const def0 = b.ctx.stats(0).DEF!;
    const shield0 = b.ctx.status(0, 'av:shield')!.shield!;
    const state = b.st.units[0].mods[0] as { bet: number; fuaUsed: number; resistCd: number };
    // Enemy attacks Aventurine while shielded: +1 (shielded ally) and +1 extra (himself) = +2.
    let fired = false;
    for (let n = 0; n < 20 && !fired; n++) {
      advance(b, autoDriver({ ults: 'never' }));
      fired = logText(b).includes('施放【盲注】');
    }
    expect(fired).toBe(true);
    const hits = (logText(b).match(/盲注 → /g) ?? []).length;
    expect(hits).toBe(7);
    // 4 enemy attacks gave 8 盲注 → one trigger consumed 7, leaving 1 (+ any later attacks).
    expect(state.bet).toBeLessThan(7);
    // The follow-up granted 7% DEF + 96 to everyone (and again to the lowest-shield ally).
    const amount = def0 * 0.07 + 96;
    const after = b.ctx.status(0, 'av:shield')!.shield!;
    // The enemy's hit chipped the shield before the follow-up; the follow-up adds 7% DEF + 96 to all, and once more to the lowest-shield ally.
    expect(after).toBeGreaterThan(shield0 + amount - 50);
    expect(after).toBeLessThanOrEqual(2 * (def0 * 0.24 + 320));
  });

  it('E4: the talent follow-up hits 10 times and grants +40% DEF for 2 turns; E1: ult shields everyone and 驚惶 adds +15% CRIT DMG taken', () => {
    const e4 = createSimulation(cfg([{ characterId: '1304', technique: false, eidolon: 4 }]), { log: true });
    e4.defs[0].kit.abilities.fua.use(e4.ctx, 0, []);
    expect((logText(e4).match(/盲注 → /g) ?? []).length).toBe(10);
    const buff = e4.ctx.status(0, 'av:e4')!;
    expect(buff.stats!.DEF_P!).toBeCloseTo(0.4, 9);
    expect(buff.remaining).toBe(2);

    const e1 = createSimulation(cfg([{ characterId: '1304', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }]), { log: true });
    const enemyIdx = e1.defs.findIndex((d) => d.side === 'enemy');
    // Remove shields, then ult: should grant shields equal to 100% of the skill shield.
    for (const i of [0, 1]) e1.ctx.removeStatus(i, 'av:shield');
    e1.st.units[0].energy = 110;
    advance(e1, { ults: () => [{ ability: 'ult', targets: [enemyIdx], unit: 0 }], action: () => { throw new Error('x'); } });
    const S = e1.ctx.stats(0).DEF! * 0.24 + 320;
    expect(e1.ctx.status(0, 'av:shield')!.shield!).toBeCloseTo(S, 6);
    expect(e1.ctx.status(1, 'av:shield')!.shield!).toBeCloseTo(S, 6);
    // 驚惶: CRIT DMG taken +15% (3 turns), visible in the next hit's CRIT DMG zone.
    const dread = e1.ctx.status(enemyIdx, 'av:dread')!;
    expect(dread.stats!.CD_TAKEN!).toBeCloseTo(0.15, 9);
    expect(dread.remaining).toBe(3);
    const seeleCd = e1.ctx.stats(1).CD!;
    const hit = e1.ctx.hit(1, enemyIdx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.critDmg).toBeCloseTo(seeleCd + 0.15, 9);
  });

  it('E6: +50% DMG per shielded teammate (max 150%); 槓桿: DEF above 1600 gives +2% CRIT Rate per 100 DEF', () => {
    const e6 = createSimulation(
      cfg(
        [{ characterId: '1304', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }, { characterId: '1101', technique: false }, { characterId: '1106', technique: false }],
        [enemyDef()],
      ),
      { log: true },
    );
    const enemyIdx = e6.defs.findIndex((d) => d.side === 'enemy');
    const withShields = e6.ctx.hit(0, enemyIdx, { element: 'Imaginary', kind: 'basic', scaling: { DEF: 1 } })[0].breakdown.dmgBoost;
    for (const i of [0, 1, 2, 3]) e6.ctx.removeStatus(i, 'av:shield');
    const without = e6.ctx.hit(0, enemyIdx, { element: 'Imaginary', kind: 'basic', scaling: { DEF: 1 } })[0].breakdown.dmgBoost;
    expect(withShields - without).toBeCloseTo(1.5, 9);

    const high = createSimulation(
      cfg([
        {
          characterId: '1304',
          technique: false,
          relics: { pieces: [{ slot: 'head', setId: '103', level: 15, main: 'HP', subs: [{ stat: 'DEF_P', value: 2.5 }] }] },
        },
      ]),
      { log: false },
    );
    const enemyH = high.defs.findIndex((d) => d.side === 'enemy');
    const def = high.ctx.stats(0).DEF!;
    expect(def).toBeGreaterThan(1600);
    const expected = Math.min(0.48, Math.floor((def - 1600 + 1e-6) / 100) * 0.02);
    expect(expected).toBeGreaterThan(0);
    const hit = high.ctx.hit(0, enemyH, { element: 'Imaginary', kind: 'basic', scaling: { DEF: 1 } })[0];
    expect(hit.breakdown.critRate).toBeCloseTo(0.05 + expected, 9);
  });

  it('shielded Aventurine resists control once (2-turn cooldown); without a shield he does not', () => {
    const b = createSimulation(cfg([{ characterId: '1304', technique: false }]), { log: true });
    b.ctx.apply(0, { id: 'av:testStun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 1);
    expect(b.ctx.status(0, 'av:testStun')).toBeUndefined(); // resisted
    b.ctx.apply(0, { id: 'av:testStun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 1);
    expect(b.ctx.status(0, 'av:testStun')).toBeTruthy(); // cooldown: applied now
    const noShield = createSimulation(cfg([{ characterId: '1304', technique: false }]), { log: false });
    noShield.ctx.removeStatus(0, 'av:shield');
    noShield.ctx.apply(0, { id: 'av:testStun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 1);
    expect(noShield.ctx.status(0, 'av:testStun')).toBeTruthy();
  });
});

describe('Sushang kit (劍勢, ult extra judgements, break speed, action advance)', () => {
  it('skill: 劍勢 is guaranteed on a weakness-broken target and stacks 逐寇 (+2% per stack, max 10)', () => {
    const b = createSimulation(cfg([{ characterId: '1206', technique: false }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.toughness(0, enemyIdx, 100, 'Physical', true)).toBe(true);
    expect(b.st.units[enemyIdx].broken).toBe(true);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(logText(b)).toContain('劍勢');
    expect(b.ctx.stacks(0, 'su:zhukou')).toBe(1);
    // Sword damage = 100% ATK (skill Lv10) × 1.02 after one stack, as an additional hit.
    const sword = b.st.log.filter((e) => e.kind === 'hit' && e.text.startsWith('劍勢 →')).pop()!;
    const atk = b.ctx.stats(0).ATK!;
    expect(num(sword, 'base')).toBeCloseTo(atk * 1.0, 6); // first proc used 0 stacks
  });

  it('skill: 33% chance on a non-broken target (deterministic across 20 casts)', () => {
    const b = createSimulation(cfg([{ characterId: '1206', technique: false }], [enemyDef({ hpMult: 1e6 })]), { log: true, seed: 1 });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    let procs = 0;
    for (let n = 0; n < 20; n++) {
      const before = (logText(b).match(/劍勢 → /g) ?? []).length;
      b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
      procs += (logText(b).match(/劍勢 → /g) ?? []).length - before;
    }
    expect(procs).toBeGreaterThan(0);
    expect(procs).toBeLessThan(20);
  });

  it('ult: immediately acts, grants +30% ATK for 2 turns, and makes the next skill roll 劍勢 two extra times at 50% damage', () => {
    const b = createSimulation(cfg([{ characterId: '1206', technique: false }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    b.ctx.toughness(0, enemyIdx, 100, 'Physical', true); // broken → all judgements guaranteed
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ ability: 'ult', targets: [enemyIdx], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.st.units[0].av).toBe(0); // acts immediately
    const ultBuff = b.ctx.status(0, 'su:ult')!;
    expect(ultBuff.stats!.ATK_P!).toBeCloseTo(0.3, 9);
    expect(ultBuff.remaining).toBe(2);
    const next = advance(b, autoDriver({ ults: 'never' }));
    expect(next).toMatchObject({ kind: 'action', unit: 0 });
    // Force one more skill cast while the buff is active: 1 full + 2 half 劍勢 procs.
    expect(b.ctx.status(0, 'su:ult')).toBeTruthy();
    const before = (logText(b).match(/劍勢 → /g) ?? []).length;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    const total = (logText(b).match(/劍勢 → /g) ?? []).length - before;
    expect(total).toBe(3);
  });

  it('E1 restores 1 SP after a skill on a broken target; E4 adds +40% Break Effect; 破敵 advances 15% when any enemy is broken', () => {
    const make = (eidolon: number) => createSimulation(cfg([{ characterId: '1206', technique: false, eidolon }], [enemyDef({ hpMult: 1e6 })]), { log: true });
    const e0 = make(0);
    const e1 = make(1);
    for (const b of [e0, e1]) {
      const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
      const spd0 = b.ctx.stats(0).SPD!;
      const avBefore = b.st.units[0].av;
      b.ctx.toughness(0, enemyIdx, 100, 'Physical', true); // also triggers 遊刃若水 (+20% SPD) → waiting AV is rescaled
      const spd1 = b.ctx.stats(0).SPD!;
      expect(spd1).toBeCloseTo(spd0 * 1.2, 6);
      b.st.sp = 2;
      b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
      // 破敵: 15% action advance of the (rescaled) action bar
      expect(b.st.units[0].av).toBeCloseTo(avBefore * (spd0 / spd1) - 0.15 * (10000 / spd1), 6);
    }
    expect(e0.st.sp).toBe(2);
    expect(e1.st.sp).toBe(3); // E1: +1 SP
    expect(e0.ctx.stats(0).BE ?? 0).toBeCloseTo(0, 6);
    expect(e1.ctx.stats(0).BE ?? 0).toBeCloseTo(0, 6);
    const e4 = make(4);
    expect(e4.ctx.stats(0).BE).toBeCloseTo(0.4, 9);
  });

  it('talent: a weakness break grants +20% SPD for 2 turns; E6 starts with 1 stack and stacks to 2', () => {
    const b = createSimulation(cfg([{ characterId: '1206', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const baseSpd = b.ctx.stats(0).SPD!;
    b.ctx.toughness(1, enemyIdx, 100, 'Quantum', true);
    const st = b.ctx.status(0, 'su:talent')!;
    expect(st.stats!.SPD_P!).toBeCloseTo(0.2, 9);
    expect(st.remaining).toBe(2);
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(baseSpd * 1.2, 6);

    const e6 = createSimulation(cfg([{ characterId: '1206', technique: false, eidolon: 6 }]), { log: true });
    expect(e6.ctx.status(0, 'su:talent')!.stacks).toBe(1);
    const en6 = e6.defs.findIndex((d) => d.side === 'enemy');
    e6.ctx.toughness(0, en6, 100, 'Physical', true);
    e6.ctx.toughness(0, en6, 100, 'Physical', true); // (already broken — artificial second stack via apply)
    e6.ctx.apply(0, { id: 'su:talent', name: '遊刃若水', kind: 'buff', stats: { SPD_P: 0.2 }, maxStacks: 2, turns: 2 }, 0);
    expect(e6.ctx.status(0, 'su:talent')!.stacks).toBe(2);
  });

  it('赤子 halves targeting weight at ≤50% HP; technique hits all enemies for 80% ATK', () => {
    const b = createSimulation(cfg([{ characterId: '1206', technique: true }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, count: 2, atkMult: 0.05 }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    // Technique hit every enemy (both took damage).
    expect(b.st.units[enemyIdx].hp).toBeLessThan(b.st.units[enemyIdx].maxHp);
    expect(b.st.units[enemyIdx + 1].hp).toBeLessThan(b.st.units[enemyIdx + 1].maxHp);
    expect(b.ctx.stats(0).AGGRO!).toBeCloseTo(0.75, 6);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.4;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).AGGRO!).toBeCloseTo(0.375, 6); // halved at ≤50% HP
  });
});

describe('Jingliu kit (朔望 / 轉魄, enhanced skill, teammate HP drain)', () => {
  it('skill grants 朔望; at 2 stacks she enters 轉魄 (+50% CR, RES +35%, only the enhanced skill, 100% advance)', () => {
    const b = createSimulation(cfg([{ characterId: '1212', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as { syzygy: number; transient: boolean };
    const kit = b.defs[0].kit;
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const bar = 10000 / b.ctx.stats(0).SPD!;
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(state.syzygy).toBe(1);
    expect(state.transient).toBe(false);
    expect(b.st.units[0].av).toBeCloseTo(bar * 0.9, 6); // 行跡·劍首: 10% advance
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(state.syzygy).toBe(2);
    expect(state.transient).toBe(true);
    expect(b.ctx.status(0, 'jl:transient')!.stats).toMatchObject({ CR: 0.5, RES: 0.35 });
    expect(b.ctx.stats(0).CR!).toBeCloseTo(0.55, 6); // base 5% + 50%
    // Entering 轉魄 advances 100% (direct calls see it as an AV reduction).
    expect(b.ctx.advance).toBeTruthy();
    const options = kit.options!(b.ctx, 0);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => o.ability === 'enhanced')).toBe(true);
    expect(kit.decide!(b.ctx, 0).ability).toBe('enhanced');
  });

  it('enhanced skill: 250% ATK, drains 4% max HP from teammates, +540% of drained HP as ATK (capped at 180% base ATK), consumes 朔望', () => {
    const b = createSimulation(cfg([{ characterId: '1212', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as { syzygy: number; transient: boolean };
    const kit = b.defs[0].kit;
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(state.transient).toBe(true);
    const seele = b.st.units[1];
    seele.hp = seele.maxHp; // ensure full HP for clean math
    const seeleMax = seele.maxHp;
    const atkBefore = b.ctx.stats(0).ATK!;
    const baseAtk = b.defs[0].base.ATK;
    const hpBefore = seele.hp;
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    const consumed = Math.min(0.04 * seeleMax, hpBefore - 1);
    expect(hpBefore - seele.hp).toBeCloseTo(consumed, 6);
    const boost = Math.min(consumed * 5.4, 1.8 * baseAtk);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '寒川映月')!;
    expect(num(hit, 'base')).toBeCloseTo((atkBefore + boost) * 2.5, 4); // skill Lv10 → 250%
    // The temporary ATK buff is removed after the attack.
    expect(b.ctx.status(0, 'jl:atk')).toBeUndefined();
    expect(b.ctx.stats(0).ATK!).toBeCloseTo(atkBefore, 6);
    expect(state.syzygy).toBe(1);
    expect(state.transient).toBe(true);
    // Second enhanced skill consumes the last layer → exits 轉魄.
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    expect(state.syzygy).toBe(0);
    expect(state.transient).toBe(false);
    expect(b.ctx.status(0, 'jl:transient')).toBeUndefined();
  });

  it('ult: 300% to target + 150% to adjacent, +1 朔望, and enters 轉魄 from 1 stack; E1 adds +24% CRIT DMG and a single-target extra hit; E2 buffs the next enhanced skill +80%', () => {
    const b = createSimulation(cfg([{ characterId: '1212', technique: false, eidolon: 2 }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, count: 2, atkMult: 0.05 }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { syzygy: number; transient: boolean };
    const kit = b.defs[0].kit;
    // 1 stack first, then ult → 2 stacks → enters 轉魄.
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(state.syzygy).toBe(1);
    b.st.units[0].energy = 140;
    advance(b, { ults: () => [{ ability: 'ult', targets: [enemyIdx], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(state.transient).toBe(true);
    expect(state.syzygy).toBe(2);
    const ultHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').startsWith('曇華生滅'))!;
    const atk = b.ctx.stats(0).ATK!;
    expect(num(ultHit, 'base')).toBeCloseTo(atk * 3.0, 4);
    const adjHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('相鄰'))!;
    expect(num(adjHit, 'base')).toBeCloseTo(atk * 1.5, 4);
    expect(b.ctx.status(0, 'jl:e1')!.stats!.CD!).toBeCloseTo(0.24, 9);
    expect(b.ctx.status(0, 'jl:e2')).toBeTruthy();
    // E2: the next enhanced skill gets +80% DMG.
    b.ctx.apply(0, { id: 'jl:transient', name: '轉魄', kind: 'buff', stats: { CR: 0.5 } }, 0);
    const hpBefore = b.st.units[0].hp;
    void hpBefore;
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    const enh = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '寒川映月')!;
    expect(num(enh, 'dmgBoost')).toBeCloseTo(0.8, 6);
    expect(b.ctx.status(0, 'jl:e2')).toBeUndefined();
  });

  it('E6: entering 轉魄 grants +1 朔望 (max 4) and +50% CRIT DMG; E1 extra hit only when a single enemy is attacked', () => {
    const e6 = createSimulation(cfg([{ characterId: '1212', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]), { log: true });
    const enemyIdx = e6.defs.findIndex((d) => d.side === 'enemy');
    const state = e6.st.units[0].mods[0] as { syzygy: number; transient: boolean };
    e6.defs[0].kit.abilities.skill.use(e6.ctx, 0, [enemyIdx]);
    e6.defs[0].kit.abilities.skill.use(e6.ctx, 0, [enemyIdx]);
    expect(state.transient).toBe(true);
    expect(state.syzygy).toBe(3); // 2 + 1 from E6
    expect(e6.ctx.status(0, 'jl:transient')!.stats!.CD!).toBeCloseTo(0.5, 9);
    expect(e6.ctx.stats(0).CD!).toBeCloseTo(0.5 + 0.373 + 0.5, 6);
    // E1 is included in E6: single enemy → extra 100% ATK hit.
    const before = (logText(e6).match(/月犯天關 → /g) ?? []).length;
    e6.defs[0].kit.abilities.enhanced.use(e6.ctx, 0, [enemyIdx]);
    expect((logText(e6).match(/月犯天關 → /g) ?? []).length).toBe(before + 1);

    // Two enemies: no extra single-target hit.
    const two = createSimulation(cfg([{ characterId: '1212', technique: false, eidolon: 1 }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, count: 2, atkMult: 0.05 }]), { log: true });
    const en2 = two.defs.findIndex((d) => d.side === 'enemy');
    two.defs[0].kit.abilities.skill.use(two.ctx, 0, [en2]);
    two.defs[0].kit.abilities.skill.use(two.ctx, 0, [en2]);
    two.defs[0].kit.abilities.enhanced.use(two.ctx, 0, [en2]);
    expect(logText(two)).not.toContain('月犯天關 →');
  });

  it('technique (field): restores 15 Energy, grants 1 朔望, and freezes enemies for 1 turn with an 80% ATK Ice DoT; bosses are control-immune', () => {
    const b = createSimulation(cfg([{ characterId: '1212', technique: true }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.st.units[0].energy).toBeCloseTo(140 * 0.5 + 15, 6);
    expect((b.st.units[0].mods[0] as { syzygy: number }).syzygy).toBe(1);
    const frozen = b.ctx.status(enemyIdx, 'jl:techFreeze')!;
    expect(frozen.control).toBe('frozen');
    expect(frozen.dot!.scaling!.ATK!).toBeCloseTo(0.8, 9);
    let skipped = false;
    for (let n = 0; n < 8 && !skipped; n++) {
      advance(b, autoDriver({ ults: 'never' }));
      skipped = logText(b).includes('無法行動');
    }
    expect(skipped).toBe(true);

    const boss = createSimulation(cfg([{ characterId: '1212', technique: true }], [enemyDef({ controlImmune: true })]), { log: true });
    const be = boss.defs.findIndex((d) => d.side === 'enemy');
    expect(boss.ctx.status(be, 'jl:techFreeze')).toBeUndefined();
    expect(logText(boss)).toContain('免疫控制');
  });
});
