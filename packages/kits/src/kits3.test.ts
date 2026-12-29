import { describe, expect, it } from 'vitest';
import { advance, autoDriver, legalUlts, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
/** An enemy attack on `target`: a generic 普通攻擊, or a native skill line once enemySkills.json carries the enemy. */
const enemyHit = (b: { st: { log: { text: string }[] } }, target: string): boolean =>
  new RegExp(`^[^\\n]+ → ${target}：`, 'm').test(logText(b));
const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.1, ...over });
const cfg = (team: SimConfig['team'], enemies: EnemyConfig[] = [enemyDef()]): SimConfig => ({ team, enemies });
const basicDriver = (): Driver => ({ ults: () => [], action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }) });

describe('Sparkle kit (SP cap, skill CD buff + advance, talent stacks, 謎詭)', () => {
  it('raises the SP cap by 2 (+1 with E4); technique starts the battle with 6 SP', () => {
    const b = createSimulation(cfg([{ characterId: '1306', technique: true }]), { log: true });
    expect(b.st.sp).toBe(6); // 3 start + 3 from 迷誤
    b.ctx.changeSp(10);
    expect(b.st.sp).toBe(7); // 5 base + 2 talent
    const e4 = createSimulation(cfg([{ characterId: '1306', technique: true, eidolon: 4 }]), { log: false });
    e4.ctx.changeSp(10);
    expect(e4.st.sp).toBe(8); // 5 + 3
  });

  it('skill: CD buff = 24% of Sparkle CD + 45% and 50% action advance (no advance on self)', () => {
    const b = createSimulation(cfg([{ characterId: '1306', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const cd = b.ctx.stats(0).CD!;
    expect(cd).toBeCloseTo(0.5 + 0.24, 6); // base CD + trace CD
    // Seele (SPD 115) acts first, then Sparkle (SPD 101) casts the skill on Seele.
    const d: Driver = { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [2] }) };
    const r1 = advance(b, d);
    expect(r1).toMatchObject({ kind: 'action', unit: 1 });
    const avAfterSeele = b.st.units[1].av;
    const sparkleWait = b.st.units[0].av;
    const r2 = advance(b, d);
    expect(r2).toMatchObject({ kind: 'action', unit: 0 });
    const buff = b.ctx.status(1, 'sparkle:skill')!;
    expect(buff.stats!.CD!).toBeCloseTo(0.24 * cd + 0.45, 9);
    // A 50% advance removes half of a full action bar (10000/SPD) from Seele's remaining AV; then Sparkle's elapsed wait is subtracted.
    const natural = 10000 / b.ctx.stats(1).SPD!;
    const expected = avAfterSeele - 0.5 * natural - sparkleWait;
    expect(b.st.units[1].av).toBeCloseTo(expected, 5);
    // Self-target: no advance.
    const self = createSimulation(cfg([{ characterId: '1306', technique: false }]), { log: false });
    const before = self.st.units[0].av;
    const d2: Driver = { ults: () => [], action: () => ({ ability: 'skill', targets: [0] }) };
    advance(self, d2);
    expect(self.st.units[0].av).toBeCloseTo(10000 / 101, 6);
    expect(before).toBeGreaterThan(0);
  });

  it('talent: each SP spent gives +6% DMG per stack (max 3, 2 turns); 謎詭 adds +10% per stack; E2 adds 8% DEF ignore', () => {
    const b = createSimulation(cfg([{ characterId: '1306', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }]), { log: true });
    // Ult first: restores 4 SP (3 → 7 at cap) and applies 謎詭 to everyone.
    b.st.units[0].energy = 110;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('no turn'); } });
    expect(b.st.sp).toBe(7);
    expect(b.ctx.status(0, 'sparkle:cipher')!.remaining).toBe(3); // 2 turns + 1 from E1 (eidolon 2 includes E1)
    // Seele acts first (SPD 115) with a skill: spends 1 SP → one team stack.
    const r = advance(b, autoDriver({ ults: 'never' }));
    expect(r).toMatchObject({ kind: 'action', unit: 1 });
    expect(b.st.sp).toBe(6);
    for (const i of [0, 1]) {
      const inst = b.ctx.status(i, 'sparkle:talent')!;
      expect(inst.stacks).toBe(1);
      expect(inst.stats!.DMG_P!).toBeCloseTo(0.06 + 0.1, 9); // talent + 謎詭 bonus
      expect(inst.stats!.DEF_PEN!).toBeCloseTo(0.08, 9); // E2
    }
    // Two more SP spends stack up to 3 (and refresh).
    for (let k = 0; k < 3; k++) {
      advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'skill', targets: [2] }) });
    }
    const inst = b.ctx.status(0, 'sparkle:talent')!;
    expect(inst.stacks).toBe(3);
    expect(inst.stats!.DMG_P!).toBeCloseTo(0.06 + 0.1, 9); // per-stack value; total = stacks × per-stack
    expect(b.ctx.stats(0).DMG_P!).toBeCloseTo(3 * 0.16, 9);
  });

  it('E1: 謎詭 lasts 3 turns and grants +40% ATK; E6: skill CD buff = CD + 30% of Sparkle CD and spreads to 謎詭 holders', () => {
    const e1 = createSimulation(cfg([{ characterId: '1306', technique: false, eidolon: 1 }]), { log: true });
    e1.st.units[0].energy = 110;
    advance(e1, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(e1.ctx.status(0, 'sparkle:cipher')!.remaining).toBe(3);
    expect(e1.ctx.status(0, 'sparkle:cipher')!.stats!.ATK_P!).toBeCloseTo(0.4, 9);

    const e6 = createSimulation(cfg([{ characterId: '1306', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]), { log: true });
    const cd = e6.ctx.stats(0).CD!;
    e6.st.units[0].energy = 110;
    advance(e6, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    // Sparkle casts the skill on herself: the CD buff spreads to every 謎詭 holder (Seele).
    const d: Driver = { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [0] } : { ability: 'basic', targets: [2] }) };
    advance(e6, d); // Seele basic
    advance(e6, d); // Sparkle skill on self → spreads to cipher holders
    // E6 includes E3 (skill Lv +2 → 12) and E5 (talent/ult Lv +2): 26.4% of CD + 48.6% + 30% of CD.
    expect(e6.ctx.status(1, 'sparkle:skill')!.stats!.CD!).toBeCloseTo(0.264 * cd + 0.486 + 0.3 * cd, 9);
  });

  it('行跡·夜想曲: all allies +15% ATK; Quantum allies get +5%/+15%/+30% with 1/2/3 Quantum characters', () => {
    const one = createSimulation(cfg([{ characterId: '1306', technique: false }, { characterId: '1002', technique: false }], [enemyDef()]), { log: false });
    expect(one.ctx.stats(0).ATK_P!).toBeCloseTo(0.15 + 0.05, 6);
    const two = createSimulation(cfg([{ characterId: '1306', technique: false }, { characterId: '1102', technique: false }, { characterId: '1002', technique: false }], [enemyDef()]), { log: false });
    expect(two.ctx.stats(0).ATK_P!).toBeCloseTo(0.15 + 0.15, 6);
    // Non-Quantum ally only gets the flat 15%.
    const dhBase = createSimulation(cfg([{ characterId: '1002', technique: false }], [enemyDef()]), { log: false }).ctx.stats(0).ATK_P ?? 0;
    expect(two.ctx.stats(2).ATK_P!).toBeCloseTo(dhBase + 0.15, 6);
    const three = createSimulation(cfg([{ characterId: '1306', technique: false }, { characterId: '1102', technique: false }, { characterId: '1102', technique: false }], [enemyDef()]), { log: false });
    expect(three.ctx.stats(0).ATK_P!).toBeCloseTo(0.15 + 0.3, 6);
  });

  it('A4 人造花 (base): the Skill CD buff persists through the target turn end until the target next turn start; refreshing resets it', () => {
    const b = createSimulation(cfg([{ characterId: '1306', technique: false }, { characterId: '1102', technique: false }], [enemyDef()]), { log: true });
    const seele = 1;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [seele]);
    expect(b.ctx.status(seele, 'sparkle:skill')).toBeDefined();
    // The target's upcoming turn start does not remove the buff; its turn end marks it done.
    b.ctx.emit({ type: 'turnStart', unit: seele, extra: false });
    expect(b.ctx.status(seele, 'sparkle:skill')).toBeDefined();
    b.ctx.emit({ type: 'turnEnd', unit: seele, extra: false });
    expect(b.ctx.status(seele, 'sparkle:skill')).toBeDefined(); // covers follow-up attacks between turns
    // Re-applying the Skill before the next turn start resets the countdown.
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [seele]);
    b.ctx.emit({ type: 'turnStart', unit: seele, extra: false });
    expect(b.ctx.status(seele, 'sparkle:skill')).toBeDefined();
    b.ctx.emit({ type: 'turnEnd', unit: seele, extra: false });
    // Without a refresh it expires at the start of the target's next turn.
    b.ctx.emit({ type: 'turnStart', unit: seele, extra: false });
    expect(b.ctx.status(seele, 'sparkle:skill')).toBeUndefined();
  });
});

describe('Ruan Mei kit (break efficiency aura, break damage, field + 殘梅綻)', () => {
  it('technique casts her skill for free: 弦外音 gives all allies +32% DMG and +50% break efficiency; team BE +20%; teammate SPD +10%', () => {
    const b = createSimulation(cfg([{ characterId: '1303', technique: true }, { characterId: '1102', technique: false }]), { log: true });
    expect(b.st.sp).toBe(3); // auto skill spends no SP
    expect(b.ctx.status(0, 'rm:aura')!.stats).toMatchObject({ DMG_P: 0.32, BREAK_EFF: 0.5 });
    expect(b.ctx.status(1, 'rm:aura')!.stats!.DMG_P!).toBeCloseTo(0.32, 9);
    // 行跡·物體呼吸中: all allies +20% Break Effect (Ruan Mei trace BE 0.373).
    expect(b.ctx.stats(0).BE!).toBeCloseTo(0.373 + 0.2, 6);
    expect(b.ctx.stats(1).BE!).toBeCloseTo(0.2, 6);
    // Talent: teammates +10% SPD (Ruan Mei 109, Seele 115 → 126.5).
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(109, 6);
    expect(b.ctx.stats(1).SPD!).toBeCloseTo(115 * 1.1, 6);
  });

  it('弦外音 lasts 3 Ruan Mei turns and then removes the aura', () => {
    const b = createSimulation(cfg([{ characterId: '1303', technique: true }, { characterId: '1102', technique: false }]), { log: true });
    // Skip Seele / enemy turns until Ruan Mei has taken 3 natural turns.
    let rmTurns = 0;
    for (let n = 0; n < 30 && rmTurns < 3; n++) {
      const r = advance(b, basicDriver());
      if (r.kind !== 'done' && r.unit === 0) rmTurns += 1;
    }
    expect(rmTurns).toBe(3);
    expect(b.ctx.status(0, 'rm:aura')).toBeUndefined();
    expect(b.ctx.status(1, 'rm:aura')).toBeUndefined();
  });

  it('行跡·落燭照水燃: Break Effect above 120% adds +6% skill DMG boost per extra 10%', () => {
    const b = createSimulation(
      cfg([
        {
          characterId: '1303',
          technique: true,
          relics: { pieces: [{ slot: 'head', setId: '102', level: 15, main: 'HP', subs: [{ stat: 'BE', value: 0.75 }] }] },
        },
        { characterId: '1102', technique: false },
      ]),
      { log: false },
    );
    // BE = 0.373 trace + 0.2 aura + 0.75 sub = 1.323 → one full 10% above 120% → +6%.
    expect(b.ctx.stats(0).BE!).toBeCloseTo(1.323, 6);
    expect(b.ctx.status(0, 'rm:aura')!.stats!.DMG_P!).toBeCloseTo(0.32 + 0.06, 9);
  });

  it('talent deals Ice break damage when an ally breaks an enemy; E4 grants +100% Break Effect', () => {
    const b = createSimulation(cfg([{ characterId: '1303', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const enemy = b.defs[enemyIdx].enemy!;
    const mt = enemy.maxToughness;
    const rmBe = b.ctx.stats(0).BE!;
    const seeleBe = b.ctx.stats(1).BE!;
    const def = b.ctx.stats(enemyIdx).DEF!;
    const res = enemy.res ?? {};
    const breakHit = (el: 'Ice' | 'Quantum', mult: number, be: number): number => {
      const base = b.rules.breakBase(80) * (b.rules.breakElementScaling[el] ?? 1) * (0.5 + mt / 120) * (1 + be) * mult;
      const resMulti = 1 - Math.min(0.9, Math.max(-1, res[el] ?? 0));
      return base * (1000 / (def + 1000)) * resMulti * 0.9;
    };
    const hpBefore = b.st.units[enemyIdx].hp;
    expect(b.ctx.toughness(1, enemyIdx, 100, 'Quantum', true)).toBe(true);
    expect(logText(b)).toContain('分型的螺旋');
    // Total damage = Ruan Mei's talent (120% Ice break dmg) + Seele's Quantum break damage.
    // E4 includes E3: talent Lv 12 → 132% of Ruan Mei's Ice break damage.
    expect(hpBefore - b.st.units[enemyIdx].hp).toBeCloseTo(breakHit('Ice', 1.32, rmBe) + breakHit('Quantum', 1, seeleBe), 4);
    // E4: +100% Break Effect for 3 turns after a weakness break.
    expect(b.ctx.status(0, 'rm:e4')!.stats!.BE!).toBeCloseTo(1, 9);
  });

  it('ultimate: 25% RES PEN to all allies for 2 Ruan Mei turns (+20% DEF ignore with E1)', () => {
    const b = createSimulation(cfg([{ characterId: '1303', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }]), { log: true });
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(1, 'rm:field')!.stats).toMatchObject({ RES_PEN: 0.25, DEF_PEN: 0.2 });
    let rmTurns = 0;
    for (let n = 0; n < 30 && rmTurns < 2; n++) {
      const r = advance(b, basicDriver());
      if (r.kind !== 'done' && r.unit === 0) rmTurns += 1;
    }
    expect(rmTurns).toBe(2);
    expect(b.ctx.status(1, 'rm:field')).toBeUndefined();
  });

  it('殘梅綻: extends weakness break, delays recovery and deals break damage when the enemy tries to recover', () => {
    const b = createSimulation(cfg([{ characterId: '1303', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.ctx.toughness(1, enemyIdx, 100, 'Quantum', true)).toBe(true);
    expect(b.st.units[enemyIdx].broken).toBe(true);
    // Any ally attack while the field is up marks the broken enemy with 殘梅綻.
    b.ctx.attack(1, enemyIdx, { element: 'Quantum', kind: 'basic', scaling: { ATK: 0.5 } }, 'basic', 'test');
    expect(b.ctx.status(enemyIdx, 'rm:bloom')).toBeTruthy();
    let triggered = false;
    for (let n = 0; n < 12 && !triggered; n++) {
      advance(b, autoDriver({ ults: 'never' }));
      triggered = logText(b).includes('殘梅綻觸發');
    }
    expect(triggered).toBe(true);
    expect(b.ctx.status(enemyIdx, 'rm:bloom')).toBeUndefined();
    // The break state was extended: the enemy stays broken through the turn it tried to recover.
    expect(b.st.units[enemyIdx].broken).toBe(true);
  });
});

describe('Robin kit (Concerto, countdown, additional damage, team CD)', () => {
  const robinTeam = (): ReturnType<typeof createSimulation> =>
    createSimulation({ team: [{ characterId: '1309', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
  const enemyIdxOf = (b: { defs: { side: string }[] }): number => b.defs.findIndex((d) => d.side === 'enemy');

  it('battle start: 25% advance; all allies +20% CRIT DMG; ally attacks restore 2 Energy', () => {
    const b = robinTeam();
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(107, 6); // 102 + 5 trace
    expect(b.st.units[0].av).toBeCloseTo((10000 / 107) * 0.75, 6);
    expect(b.ctx.stats(0).CD!).toBeCloseTo(0.7, 9); // 0.5 + 0.2 talent
    expect(b.ctx.stats(1).CD!).toBeCloseTo(0.5 + 0.24 + 0.2, 9); // Seele base + trace + talent
    // With the 25% advance Robin acts first (skill); then Seele (SPD 115) attacks → Robin +2 Energy.
    const r1 = advance(b, autoDriver({ ults: 'never' }));
    expect(r1).toMatchObject({ kind: 'action', unit: 0 });
    expect(b.ctx.status(0, 'robin:skill')).toBeTruthy();
    expect(b.ctx.status(1, 'robin:skill')!.stats!.DMG_P!).toBeCloseTo(0.5, 9);
    const e0 = b.st.units[0].energy;
    const r2 = advance(b, autoDriver({ ults: 'never' }));
    expect(r2).toMatchObject({ kind: 'action', unit: 1 });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 2, 6);
    // Technique and countdown haven't fired.
    expect(logText(b)).not.toContain('協奏結束');
  });

  it('technique (field): restores 5 Energy at battle start', () => {
    const b = createSimulation({ team: [{ characterId: '1309', technique: true }], enemies: [enemyDef()] }, { log: true });
    expect(b.st.units[0].energy).toBeCloseTo(160 * 0.5 + 5, 6);
  });

  it('ultimate: Concerto advances allies, buffs ATK, adds damage per ally attack, blocks control, and ends via the 90-SPD countdown', () => {
    const b = robinTeam();
    const enemyIdx = enemyIdxOf(b);
    const cdIdx = b.defs.findIndex((d) => d.summon && d.master === 0);
    expect(cdIdx).toBeGreaterThan(0);
    const robinAtk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 160;
    const first = advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(first.kind).toBe('ult');
    expect(b.ctx.status(0, 'robin:concerto')).toBeTruthy();
    expect(b.ctx.status(1, 'robin:concertoAtk')!.stats!.ATK_C!).toBeCloseTo(robinAtk * 0.228 + 200, 6);
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);
    expect(b.st.units[1].av).toBe(0); // allies act immediately
    expect(b.st.units[cdIdx].av).toBeCloseTo(10000 / 90, 6);
    // Control immunity while in Concerto.
    b.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 1);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    expect(logText(b)).toContain('免疫');
    // Seele's attack triggers Robin's additional Physical damage (120% ATK, fixed 100% CR / 150% CD).
    const hpBefore = b.st.units[enemyIdx].hp;
    advance(b, autoDriver({ ults: 'never' }));
    expect(logText(b)).toContain('協奏·附加傷害');
    expect(b.st.units[enemyIdx].hp).toBeLessThan(hpBefore);
    // Run until the countdown ends Concerto; Robin acts immediately afterwards.
    let exited = false;
    let robinActed = false;
    for (let n = 0; n < 30; n++) {
      const r = advance(b, autoDriver({ ults: 'never' }));
      if (logText(b).includes('知更鳥退出【協奏】')) exited = true;
      if (exited && r.kind === 'action' && r.unit === 0) {
        robinActed = true;
        break;
      }
    }
    expect(exited).toBe(true);
    expect(robinActed).toBe(true);
    expect(b.ctx.status(0, 'robin:concerto')).toBeUndefined();
    expect(b.ctx.status(1, 'robin:concertoAtk')).toBeUndefined();
    expect(b.st.units[cdIdx].av).toBe(Number.POSITIVE_INFINITY);
    expect(b.ctx.stats(cdIdx).SPD!).toBe(0);
  });

  it('cannot take turns, be advanced, receive extra turns, or re-enter Ultimate during Concerto; acts immediately after countdown exit', () => {
    const b = robinTeam();
    b.st.units[0].energy = 160;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(0, 'robin:concerto')).toBeTruthy();
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);
    expect(b.st.units[0].extraNext).toBe(false);
    // While in Concerto, Robin cannot cast her Ultimate again.
    b.st.units[0].energy = 160;
    expect(legalUlts(b).some((u) => u.unit === 0)).toBe(false);
    const cd = b.defs.findIndex((d) => d.summon && d.master === 0);
    const cdAv = b.st.units[cd].av;
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, []);
    expect(b.st.units[cd].av).toBeCloseTo(cdAv, 9);
    // Action advances and extra turns from other sources do nothing while in Concerto.
    b.ctx.advance(0, 1);
    b.ctx.extraTurn(0);
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);
    expect(b.st.units[0].extraNext).toBe(false);
    // Countdown ends Concerto, then Robin acts immediately.
    let acted = false;
    for (let n = 0; n < 20 && !acted; n++) {
      const r = advance(b, autoDriver({ ults: 'never' }));
      if (r.kind === 'action' && r.unit === 0) {
        acted = true;
        expect(b.ctx.status(0, 'robin:concerto')).toBeUndefined();
      }
    }
    expect(acted).toBe(true);
  });

  it('skill lasts 3 Robin turns; E1/E2 add RES PEN 24% and SPD 16% while in Concerto', () => {
    const b = createSimulation({ team: [{ characterId: '1309', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    b.st.units[0].energy = 160;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const buff = b.ctx.status(1, 'robin:concertoAtk')!;
    expect(buff.stats!.SPD_P!).toBeCloseTo(0.16, 9);
    expect(buff.stats!.RES_PEN!).toBeCloseTo(0.24, 9); // E1 (eidolon 2 includes E1)
    // E4: cleanses control and grants +50% Effect RES
    const e4 = createSimulation({ team: [{ characterId: '1309', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    e4.ctx.apply(1, { id: 'test:frozen', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, 2);
    e4.st.units[0].energy = 160;
    advance(e4, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(e4.ctx.status(1, 'test:frozen')).toBeUndefined();
    expect(e4.ctx.status(1, 'robin:concertoRes')!.stats!.RES!).toBeCloseTo(0.5, 9);
  });
});

describe('Clara kit (counter, counter marks, enhanced counters, aggro)', () => {
  it('counters enemy attacks, marks the attacker, and takes 10% less damage from attacks', () => {
    const b = createSimulation({ team: [{ characterId: '1107', technique: false }], enemies: [enemyDef({ atkMult: 0.5 })] }, { log: true });
    const hit = b.ctx.hit(1, 0, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.dmgReduction).toBeCloseTo(0.1, 9);
    const r = advance(b, autoDriver({ ults: 'never' }));
    expect(r).toMatchObject({ kind: 'action', unit: 1 }); // enemy (SPD 100) acts before Clara (SPD 90)
    expect(enemyHit(b, '克拉拉')).toBe(true);
    expect(logText(b)).toContain('史瓦羅的反擊');
    expect(b.ctx.status(1, 'clara:mark')).toBeTruthy();
    // Skill consumes the mark for an extra instance of 120% ATK (E1 keeps marks).
    for (const eidolon of [0, 1]) {
      const s = createSimulation({ team: [{ characterId: '1107', technique: false, eidolon }], enemies: [enemyDef({ atkMult: 0.1 })] }, { log: true });
      const d: Driver = { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [0] }) };
      for (let n = 0; n < 4; n++) {
        const rr = advance(s, d);
        if (rr.kind === 'action' && rr.unit === 0) break;
      }
      expect(logText(s)).toContain('史瓦羅在看著你·反擊標記');
      expect(Boolean(s.ctx.status(1, 'clara:mark'))).toBe(eidolon >= 1);
    }
  });

  it('ultimate: +500% aggro, -25% DMG taken, and 2 enhanced counters (splash to adjacent)', () => {
    const b2 = createSimulation({ team: [{ characterId: '1107', technique: false }], enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.05, count: 2 }] }, { log: true });
    b2.st.units[0].energy = 110;
    advance(b2, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const ult = b2.ctx.status(0, 'clara:ult')!;
    expect(ult.stats!.AGGRO!).toBeCloseTo(5, 9);
    expect(ult.stats!.DMG_REDUCTION!).toBeCloseTo(0.25, 9);
    expect((b2.st.units[0].mods[0] as { enhanced: number }).enhanced).toBe(2);
    for (let n = 0; n < 8; n++) advance(b2, autoDriver({ ults: 'never' }));
    const casts = (logText(b2).match(/施放【強化反擊】/g) ?? []).length;
    expect(casts).toBe(2);
    expect(logText(b2)).toContain('強化反擊·相鄰');
    expect((b2.st.units[0].mods[0] as { enhanced: number }).enhanced).toBe(0);
  });

  it('enemy target choice is weighted by aggro: Clara (125) is hit more often, and much more with ultimate (+500%)', () => {
    let normal = 0;
    let ult = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const two = () =>
        createSimulation(
          {
            team: [
              { characterId: '1102', technique: false, name: 'S' },
              { characterId: '1107', technique: false, name: 'C' },
            ],
            enemies: [enemyDef({ hpMult: 1e6, atkMult: 0.01 })],
          },
          { log: true, seed },
        );
      const a = two();
      for (let k = 0; k < 2; k++) advance(a, autoDriver({ ults: 'never' }));
      if (enemyHit(a, 'C')) normal += 1;
      const u = two();
      u.ctx.apply(1, { id: 'clara:ult', name: '是約定不是命令', kind: 'buff', stats: { AGGRO: 5 }, turns: 2 }, 1);
      for (let k = 0; k < 2; k++) advance(u, autoDriver({ ults: 'never' }));
      if (enemyHit(u, 'C')) ult += 1;
    }
    expect(normal).toBeGreaterThan(20);
    expect(normal).toBeLessThan(50);
    expect(ult).toBeGreaterThan(42);
  });

  it('technique: taunt for 2 turns and 20 Toughness damage', () => {
    const b = createSimulation({ team: [{ characterId: '1107', technique: true }], enemies: [{ enemyId: '1002050', level: 85, growth: 1, hpMult: 1000, atkMult: 0.01 }] }, { log: true });
    expect(b.ctx.status(0, 'clara:tech')!.stats!.AGGRO!).toBeGreaterThan(0);
    expect(b.st.units[1].toughness).toBeLessThan(b.defs[1].enemy!.maxToughness);
  });
});
