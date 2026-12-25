import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver, createBattle, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, SIM_RULES, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { mydeiKit, type MydeiState } from './mydei.ts';

beforeAll(() => {
  KIT_BUILDERS['1404'] = mydeiKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const mydei = (over: Record<string, unknown> = {}) => ({ characterId: '1404', technique: false, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const make3 = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy({ count: 3 })] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const stOf = (b: Battle, i = 0): MydeiState => b.st.units[i].mods[0] as unknown as MydeiState;
const enemyIndices = (b: Battle): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.st.units.length; k++) if (k !== i) b.st.units[k].av = 1e9;
};
const noUlt = autoDriver({ ults: 'never' });
const hitsNamed = (b: Battle, name: string, from = 0) =>
  b.st.log.slice(from).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);
const num = (l: { data?: unknown }, key: string): number => (l.data as Record<string, number>)[key];

/** Mydei (E0) is put into 血仇 through the real HP-loss path: +2 Charge on top of 99.9 → consumes 100. */
const enterVendetta = (b: Battle): { H0: number; M: number } => {
  const H0 = b.ctx.stats(0).HP!;
  b.st.units[0].hp = 0.4 * H0;
  b.ctx.touch(0);
  stOf(b).charge = 99.9;
  b.ctx.consumeHp(0, 0.02 * H0);
  return { H0, M: b.ctx.stats(0).HP! };
};

describe('Mydei (1404)', () => {
  it('Basic and Skill scale with max HP; Skill consumes 50% of current HP (floored at 1 HP), is SP-neutral and builds Charge', () => {
    const b = make3([mydei()]);
    const [, e1] = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    focus(b, 0);
    // Basic Lv6: 50% max HP, +1 SP, +20 Energy, 10 Toughness.
    const sp0 = b.st.sp;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e1] }) });
    const basic = hitsNamed(b, '踏破征途的誓言');
    expect(basic.length).toBe(1);
    expect(num(basic[0], 'base')).toBeCloseTo(0.5 * H, 4);
    expect(num(basic[0], 'toughness')).toBe(10);
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(b.st.sp).toBe(sp0 + 1);
    expect(b.st.units[0].hp).toBeCloseTo(H, 4);
    expect(stOf(b).charge).toBeCloseTo(0, 6);

    // Skill Lv10: consume 50% of CURRENT HP, main 90% / adjacent 50% max HP, 20/10 Toughness, +0 SP.
    b.st.units[0].hp = 0.6 * H;
    b.ctx.touch(0);
    focus(b, 0);
    const spBefore = b.st.sp;
    const energyBefore = b.st.units[0].energy;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e1] }) });
    const main = hitsNamed(b, '萬死無悔');
    expect(main.length).toBe(1);
    expect(num(main[0], 'base')).toBeCloseTo(0.9 * H, 4);
    expect(num(main[0], 'toughness')).toBe(20);
    const adj = hitsNamed(b, '萬死無悔·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) {
      expect(num(h, 'base')).toBeCloseTo(0.5 * H, 4);
      expect(num(h, 'toughness')).toBe(10);
    }
    // Current HP 60% → consumes 30% max HP → 30% left; Charge = lost max-HP% = 30.
    expect(b.st.units[0].hp).toBeCloseTo(0.3 * H, 4);
    expect(stOf(b).charge).toBeCloseTo(30, 4);
    expect(b.st.sp).toBe(spBefore); // 萬死無悔 does not consume Skill Points
    expect(b.st.units[0].energy).toBeCloseTo(energyBefore + 30, 4);

    // Insufficient HP: current HP is reduced to 1, no further Charge, the attack still resolves.
    b.st.units[0].hp = 1;
    b.ctx.touch(0);
    focus(b, 0);
    const logBefore = b.st.log.length;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e1] }) });
    expect(b.st.units[0].hp).toBe(1);
    expect(stOf(b).charge).toBeCloseTo(30, 4);
    expect(hitsNamed(b, '萬死無悔', logBefore).length).toBe(1);
  });

  it('100 Charge consumes 100 to enter 血仇: heals 25% max HP, advances 100%, max HP ×1.5 (50% of current), DEF = 0; only the auto skill remains', () => {
    const b = make([mydei()]);
    const H = b.ctx.stats(0).HP!;
    expect(b.st.units[0].av).toBeGreaterThan(0);
    b.st.units[0].hp = 0.4 * H;
    b.ctx.touch(0);
    stOf(b).charge = 99.9;
    // Lose 2% max HP: 99.9 + 2 = 101.9 Charge → consume 100 → 1.9 left.
    b.ctx.consumeHp(0, 0.02 * H);
    const st = stOf(b);
    expect(st.vendetta).toBe(true);
    expect(b.ctx.status(0, 'mydei:vendetta')).toBeTruthy();
    expect(st.charge).toBeCloseTo(1.9, 6);
    // Max HP increases by 50% of the current max HP (exact multiplicative, not additive HP_P).
    expect(b.ctx.stats(0).HP).toBeCloseTo(1.5 * H, 4);
    expect(b.ctx.stats(0).DEF).toBeCloseTo(0, 6);
    // HP: 0.4H − 0.02H = 0.38H; max HP +0.5H (engine raises current HP with max HP) → 0.88H;
    // Talent Lv10 heal 25% of 1.5H = 0.375H → 1.255H.
    expect(b.st.units[0].hp).toBeCloseTo(1.255 * H, 4);
    // Action advanced 100% (was at ~full bar before the HP loss).
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    // In 血仇, Mydei's turn action is automatically 弒王成王 (no Basic/Skill choice).
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability)).toEqual(['kingSlayer']);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('kingSlayer');
  });

  it('Vendetta auto-casts 弒王成王 as the turn action; 150 Charge queues an extra turn that auto-casts 弒神登神', () => {
    const b = make3([mydei()]);
    const { H0, M } = enterVendetta(b);
    expect(M).toBeCloseTo(1.5 * H0, 4);
    const st = stOf(b);
    st.charge = 149.5; // 弒王成王's 35% current-HP cost will cross 150
    const hpBefore = b.st.units[0].hp;
    focus(b, 0);
    const log0 = b.st.log.length;
    const r1 = advance(b, noUlt);
    expect(r1).toMatchObject({ kind: 'action', unit: 0, ability: 'kingSlayer' });
    // Lv10 弒王成王: 110% max HP main / 66% adjacent, 35% current HP consumed.
    const kingMain = hitsNamed(b, '弒王成王', log0);
    expect(kingMain.length).toBe(1);
    expect(num(kingMain[0], 'base')).toBeCloseTo(1.1 * M, 3);
    expect(num(kingMain[0], 'toughness')).toBe(20);
    const kingAdj = hitsNamed(b, '弒王成王·相鄰', log0);
    expect(kingAdj.length).toBeGreaterThanOrEqual(1);
    for (const h of kingAdj) {
      expect(num(h, 'base')).toBeCloseTo(0.66 * M, 3);
      expect(num(h, 'toughness')).toBe(10);
    }
    expect(b.st.units[0].hp).toBeCloseTo(0.65 * hpBefore, 3);
    expect(b.st.units[0].energy).toBeCloseTo(30, 4); // wiki Energy Regen 30
    expect(b.st.sp).toBe(3); // no Skill Points
    // HP loss crossed 150 Charge → extra turn queued for 弒神登神.
    expect(st.pendingGodslayer).toBe(true);
    expect(b.st.units[0].extraNext).toBe(true);
    expect(b.st.units[0].av).toBeCloseTo(0, 6);

    const expectedCharge = 149.5 + (0.35 * hpBefore / M) * 100 - 150;
    const log1 = b.st.log.length;
    const r2 = advance(b, noUlt);
    expect(r2).toMatchObject({ kind: 'action', unit: 0, ability: 'godSlayer' });
    // Lv10 弒神登神: 280% max HP main / 168% adjacent, consumes 150 Charge.
    const godMain = hitsNamed(b, '弒神登神', log1);
    expect(godMain.length).toBe(1);
    expect(num(godMain[0], 'base')).toBeCloseTo(2.8 * M, 3);
    expect(num(godMain[0], 'toughness')).toBe(30);
    const godAdj = hitsNamed(b, '弒神登神·相鄰', log1);
    expect(godAdj.length).toBeGreaterThanOrEqual(1);
    for (const h of godAdj) {
      expect(num(h, 'base')).toBeCloseTo(1.68 * M, 3);
      expect(num(h, 'toughness')).toBe(20);
    }
    expect(st.pendingGodslayer).toBe(false);
    expect(st.vendetta).toBe(true);
    expect(st.charge).toBeCloseTo(expectedCharge, 3);
    expect(b.st.units[0].energy).toBeCloseTo(40, 4); // 30 + wiki Energy Regen 10
    expect(b.st.units[0].extraNext).toBe(false);
  });

  it('lethal damage in 血仇 clears Charge and never knocks out; A2 keeps 血仇 for 3 triggers, the 4th exits and heals 50% max HP', () => {
    const b = make([mydei()]);
    const { H0, M } = enterVendetta(b);
    const e = enemyIndices(b)[0];
    const st = stOf(b);
    const lethal = () => b.ctx.attack(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 }, 'basic', 'lethal');
    for (let n = 1; n <= 3; n++) {
      st.charge = 60 + n;
      const res = lethal();
      expect(res[0].killed).toBe(false);
      expect(b.ctx.alive(0)).toBe(true);
      expect(st.a2Uses).toBe(n);
      expect(st.vendetta).toBe(true);
      expect(b.ctx.status(0, 'mydei:vendetta')).toBeTruthy();
      expect(st.charge).toBe(0);
      expect(b.ctx.stats(0).HP).toBeCloseTo(M, 4);
      // Healed 50% of current (Vendetta) max HP from 0 HP.
      expect(b.st.units[0].hp).toBeCloseTo(0.5 * M, 3);
    }
    // 4th lethal: A2 exhausted → clear Charge, exit 血仇, then heal 50% of reverted max HP.
    st.charge = 77;
    const res4 = lethal();
    expect(res4[0].killed).toBe(false);
    expect(b.ctx.alive(0)).toBe(true);
    expect(st.a2Uses).toBe(3);
    expect(st.vendetta).toBe(false);
    expect(b.ctx.status(0, 'mydei:vendetta')).toBeUndefined();
    expect(st.charge).toBe(0);
    expect(b.ctx.stats(0).HP).toBeCloseTo(H0, 4);
    // Losing the +50% max HP drops HP to 1 (engine floor), then 50% of H0 is healed.
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * H0 + 1, 3);
    // Normal Basic/Skill options return once 血仇 ends.
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'skill')).toBe(true);
  });

  it('Ultimate heals 20% max HP, adds 20 Charge, blasts and taunts target + neighbours; the next 弒神登神 prioritises the latest Ultimate target', () => {
    const b = make3([mydei()]);
    const [e0, e1, e2] = enemyIndices(b);
    const H0 = b.ctx.stats(0).HP!;
    b.st.units[0].hp = 0.3 * H0;
    b.ctx.touch(0);
    b.st.units[0].energy = 160;
    const log0 = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e1] }], action: () => { throw new Error('no turn expected'); } });
    // Lv10 Ultimate: heal 20% max HP, +20 Charge, main 160% / adjacent 100% max HP.
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * H0, 3);
    expect(stOf(b).charge).toBeCloseTo(20, 6);
    expect(b.st.units[0].energy).toBeCloseTo(5, 4); // 160 − 160 + 5
    const main = hitsNamed(b, '誅天焚骨的王座', log0);
    expect(main.length).toBe(1);
    expect(main[0].target).toBe(e1);
    expect(num(main[0], 'base')).toBeCloseTo(1.6 * H0, 3);
    expect(num(main[0], 'toughness')).toBe(20);
    const adj = hitsNamed(b, '誅天焚骨的王座·相鄰', log0);
    expect(adj.length).toBe(2);
    expect(adj.map((h) => h.target).sort()).toEqual([e0, e2]);
    for (const h of adj) {
      expect(num(h, 'base')).toBeCloseTo(1.0 * H0, 3);
      expect(num(h, 'toughness')).toBe(20);
    }
    for (const x of [e0, e1, e2]) {
      const taunt = b.ctx.status(x, 'mydei:taunt');
      expect(taunt).toBeTruthy();
      expect(taunt!.remaining).toBe(2);
      expect(taunt!.source).toBe(0);
    }
    expect(b.ctx.taunt(0)).toBe(true);
    expect(stOf(b).godslayerTarget).toBe(e1);

    // Second Ultimate before 弒神登神: only the latest target is remembered.
    b.st.units[0].energy = 160;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e2] }], action: () => { throw new Error('no turn expected'); } });
    expect(stOf(b).godslayerTarget).toBe(e2);
    expect(stOf(b).charge).toBeCloseTo(40, 6);
    expect(b.st.units[0].hp).toBeCloseTo(0.7 * H0, 3);

    // Enter 血仇, then cross 150 Charge to queue the Godslayer extra turn.
    stOf(b).charge = 99.9;
    b.ctx.consumeHp(0, 0.02 * H0);
    const M = b.ctx.stats(0).HP!;
    expect(M).toBeCloseTo(1.5 * H0, 4);
    expect(stOf(b).vendetta).toBe(true);
    stOf(b).charge = 149.9;
    b.ctx.consumeHp(0, 0.02 * M); // +2 Charge → 151.9
    expect(stOf(b).pendingGodslayer).toBe(true);
    const log1 = b.st.log.length;
    const r = advance(b, noUlt);
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'godSlayer' });
    // Prioritises the newest Ultimate target e2; its only neighbour is e1.
    const godMain = hitsNamed(b, '弒神登神', log1);
    expect(godMain.length).toBe(1);
    expect(godMain[0].target).toBe(e2);
    expect(num(godMain[0], 'base')).toBeCloseTo(2.8 * M, 3);
    const godAdj = hitsNamed(b, '弒神登神·相鄰', log1);
    expect(godAdj.length).toBe(1);
    expect(godAdj[0].target).toBe(e1);
    expect(num(godAdj[0], 'base')).toBeCloseTo(1.68 * M, 3);
    expect(stOf(b).godslayerTarget).toBe(-1);
    expect(stOf(b).charge).toBeCloseTo(1.9, 4);
  });

  it('E1/E2/E4/E6 + A4: battle-start 血仇, 100-Charge AoE 弒神登神, DEF ignore, healing conversion, CD +30%, attack heal and control immunity; A6 CR / healing / enemy-damage Charge', () => {
    // --- E6 (includes E1–E5) ---
    const b = make3([mydei({ eidolon: 6 })]);
    const [e0, e1] = enemyIndices(b);
    const st = stOf(b);
    const H0 = 1552.32 * 1.18;
    const M = b.ctx.stats(0).HP!;
    expect(M).toBeCloseTo(1.5 * H0, 4);
    expect(st.vendetta).toBe(true);
    expect(b.ctx.status(0, 'mydei:vendetta')).toBeTruthy();
    expect(b.st.units[0].hp).toBeCloseTo(M, 4);
    expect(b.ctx.stats(0).DEF).toBeCloseTo(0, 6);
    expect(st.charge).toBe(0);
    // E4: CRIT DMG +30% in 血仇 (base 50% + 37.3% trace).
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.873 + 0.3, 6);
    // A4: immune to control in 血仇.
    b.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, e0);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    // E2: damage ignores 15% DEF → defMulti = 1000 / (1050 × 0.85 + 1000).
    const hit = b.ctx.attack(0, e1, { element: 'Imaginary', kind: 'basic', scaling: { HP: 1 }, toughness: 0, name: 'e2probe' }, 'basic', 'e2probe')[0];
    expect(hit.breakdown.base).toBeCloseTo(M, 4);
    expect(hit.breakdown.defMulti).toBeCloseTo(1000 / (1050 * 0.85 + 1000), 6);
    // E4 attack heal (10% max HP) + E2 healing→Charge conversion (40%, capped at 40).
    b.st.units[0].hp = 0.5 * M;
    b.ctx.touch(0);
    st.charge = 0;
    st.e2Converted = 0;
    const dmg = b.ctx.attack(e0, 0, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'enemyHit')[0].damage;
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * M - dmg + 0.1 * M, 3);
    expect(st.charge).toBeCloseTo((dmg / M) * 100 + 40, 3);
    expect(st.e2Converted).toBeCloseTo(40, 6);
    // Any unit acting resets the E2 conversion window.
    b.ctx.emit({ type: 'afterAction', unit: e0, kind: 'basic' });
    expect(st.e2Converted).toBe(0);
    // E6: threshold 100 (instead of 150). Cross 100 → extra turn → E1 弒神登神 hits all enemies
    // at Lv12 main (308%) × 1.3 = 400.4% max HP.
    st.charge = 99.5;
    b.ctx.consumeHp(0, 0.01 * M); // +1 Charge → 100.5
    expect(st.pendingGodslayer).toBe(true);
    expect(b.st.units[0].extraNext).toBe(true);
    const energyBefore = b.st.units[0].energy;
    const log0 = b.st.log.length;
    const r = advance(b, noUlt);
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'godSlayer' });
    const god = hitsNamed(b, '弒神登神', log0);
    expect(god.length).toBe(3); // E1 AoE: every enemy
    for (const h of god) {
      expect(num(h, 'base')).toBeCloseTo(3.08 * 1.3 * M, 2);
      expect(num(h, 'toughness')).toBe(30);
    }
    expect(st.charge).toBeCloseTo(0.5, 4);
    expect(st.pendingGodslayer).toBe(false);
    expect(b.st.units[0].energy).toBeCloseTo(energyBefore + 10, 4);

    // --- A6 血祥罩衫: battle-start max HP snapshot ---
    const buildHighHp = (hp: number): Battle => {
      const defs = buildTeamDefs({ team: [mydei()], enemies: [enemy()] });
      const baseMax = defs[0].base.HP * (1 + (defs[0].trace.HP_P ?? 0));
      defs[0].equipment.HP_F = hp - baseMax;
      return createBattle(defs, { critMode: 'expectation', seed: 1, log: true, startSp: 3, startEnergyRatio: 0, maxSteps: 4000 }, SIM_RULES);
    };
    const b6 = buildHighHp(6000);
    expect(b6.ctx.stats(0).HP).toBeCloseTo(6000, 4);
    // 2,000 above 4,000: CR +1.2%×20 = +24%, healing received +0.75%×20 = +15%,
    // enemy-damage Charge +2.5%×20 = +50%.
    expect(b6.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.24, 6);
    expect(b6.ctx.stats(0).HEAL_RECEIVED).toBeCloseTo(0.15, 6);
    const e6 = enemyIndices(b6)[0];
    stOf(b6).charge = 0;
    const d6 = b6.ctx.attack(e6, 0, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'a6hit')[0].damage;
    expect(stOf(b6).charge).toBeCloseTo((d6 / 6000) * 100 * 1.5, 4);
    // Non-enemy HP loss (self-consumption) is not boosted: 60 HP = 1% max HP → +1 Charge.
    const before = stOf(b6).charge;
    b6.ctx.consumeHp(0, 60);
    expect(stOf(b6).charge).toBeCloseTo(before + 1, 4);
    // Healing received +15%.
    b6.st.units[0].hp = 3000;
    b6.ctx.touch(0);
    b6.ctx.heal(0, 0, {}, 100);
    expect(b6.st.units[0].hp).toBeCloseTo(3000 + 115, 4);
    // Cap: at most 4,000 HP above 4,000 counted — 9,000 HP gives the same bonuses as 8,000.
    const b9 = buildHighHp(9000);
    expect(b9.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.48, 6);
    expect(b9.ctx.stats(0).HEAL_RECEIVED).toBeCloseTo(0.3, 6);
    const e9 = enemyIndices(b9)[0];
    stOf(b9).charge = 0;
    const d9 = b9.ctx.attack(e9, 0, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'a6hit')[0].damage;
    expect(stOf(b9).charge).toBeCloseTo((d9 / 9000) * 100 * 2, 4);
  });
});
