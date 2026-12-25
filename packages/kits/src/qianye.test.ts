import { beforeAll, describe, expect, it } from 'vitest';
import { advance, autoDriver, createBattle, type Battle, type BattleOptions } from '../../engine/src/index.ts';
import { buildTeamDefs, SIM_RULES, type SimConfig } from './index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { qianyeBladeKit, qianyeCountdownDef, type QianyeBladeState } from './qianye.ts';

beforeAll(() => {
  // 1507 is not in registry.ts in this change; register at runtime for the tests.
  KIT_BUILDERS['1507'] = qianyeBladeKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002',
  level: 85,
  growth: 1,
  hpMult: 1000,
  atkMult: 0.02,
  ...over,
});

const make = (team: SimConfig['team'], opts: BattleOptions = {}, enemyOver: Record<string, unknown> = {}) => {
  const cfg: SimConfig = { team, enemies: [enemy(enemyOver)] };
  const defs = buildTeamDefs(cfg);
  // team.ts does not add the 千冶•刃 countdown yet; append it manually like the factory is designed to.
  for (let i = 0; i < team.length; i++) {
    if (team[i].characterId === '1507') defs.push(qianyeCountdownDef(i, 80, getCharacter('1507')!));
  }
  return createBattle(
    defs,
    { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts },
    SIM_RULES,
  );
};

const stOf = (b: Battle, i = 0): QianyeBladeState => b.st.units[i].mods[0] as unknown as QianyeBladeState;
const enemyIndices = (b: Battle): number[] =>
  b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const isCd = (b: Battle, i: number): boolean => b.defs[i].kit.id === 'qianye-countdown';
const cdIndex = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === 'qianye-countdown');
const focus = (b: Battle, i: number, keepCd = false): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.st.units.length; k++) {
    if (k !== i && !(keepCd && isCd(b, k))) b.st.units[k].av = 1e9;
  }
};
const noUlt = autoDriver({ ults: 'never' });
const hitsNamed = (b: Battle, name: string, from = 0) =>
  b.st.log.slice(from).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);
const num = (l: { data?: unknown }, key: string): number => (l.data as Record<string, number>)[key];

/** Cast the normal Ultimate at the current window. */
const castUlt = (b: Battle, ability = 'ult'): void => {
  const es = enemyIndices(b);
  b.st.units[0].energy = 160;
  advance(b, {
    ults: () => [{ unit: 0, ability, targets: es }],
    action: () => {
      throw new Error('no turn expected');
    },
  });
};

describe('千冶•刃 (1507)', () => {
  it('Basic 殘鋒，掠盡 / 淬鋒，斷魄 scale with Max HP, Taunt and give 20 Energy; Skill is only offered in 無量忿怒 above 1 HP; technique 十方無赦 taunts all enemies and grants 90% DMG reduction', () => {
    const b = make([{ characterId: '1507', technique: false }]);
    const [e] = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    // Outside 無量忿怒 only Basic is offered and decided.
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability)).toEqual(['basic']);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('basic');

    // Basic Lv6: 50% Max HP, 10 Toughness, +20 Energy, +1 SP, Taunt 1 turn.
    focus(b, 0);
    const sp0 = b.st.sp;
    const energy0 = b.st.units[0].energy;
    advance(b, noUlt);
    const hit = hitsNamed(b, '殘鋒，掠盡')[0];
    expect(num(hit, 'base')).toBeCloseTo(0.5 * H, 4);
    expect(num(hit, 'toughness')).toBe(10);
    expect(b.st.units[0].energy).toBeCloseTo(energy0 + 20, 4);
    expect(b.st.sp).toBe(sp0 + 1);
    expect(b.ctx.status(e, 'qianye:taunt')).toMatchObject({ remaining: 1, source: 0 });
    expect(b.ctx.taunt(0)).toBe(true);

    // Enter 無量忿怒: enhanced Basic 淬鋒，斷魄 = 2 × Basic (100% Max HP at Lv6), still 20 Energy and Taunt.
    castUlt(b);
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'enhBasic')).toBe(true);
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'basic')).toBe(false);
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'skill')).toBe(true);
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0).map((o) => o.ability)).toEqual(['ultVendetta']);
    b.st.units[0].hp = H;
    b.ctx.touch(0);
    focus(b, 0);
    const log0 = b.st.log.length;
    const en0 = b.st.units[0].energy;
    advance(b, { ults: () => [], action: () => ({ ability: 'enhBasic', targets: [e] }) });
    const enh = hitsNamed(b, '淬鋒，斷魄', log0)[0];
    expect(num(enh, 'base')).toBeCloseTo(1.0 * H, 4);
    expect(num(enh, 'toughness')).toBe(10);
    expect(b.st.units[0].energy).toBeCloseTo(en0 + 20, 4);
    expect(b.ctx.status(e, 'qianye:taunt')).toBeTruthy();

    // Technique 十方無赦: taunts all enemies 1 turn and self DMG taken −90% for 2 turns.
    const tb = make([{ characterId: '1507', technique: true }]);
    const [te] = enemyIndices(tb);
    expect(tb.ctx.status(te, 'qianye:taunt')).toMatchObject({ remaining: 1, source: 0 });
    const tech = tb.ctx.status(0, 'qianye:tech');
    expect(tech?.stats?.DMG_REDUCTION).toBeCloseTo(0.9, 6);
    expect(tech?.remaining).toBe(2);
    expect(tb.ctx.stats(0).DMG_REDUCTION).toBeCloseTo(0.9, 6);
  });

  it('Ultimate 骸骨當爐，血肉即薪 applies 煞火纏身, consumes 20% Max HP, opens 結界 / 無量忿怒 (CR +20%, CD +60%, A4, A6) and starts the 70-SPD countdown; countdown expiry ends the state and A2 restores Energy to 75%', () => {
    const b = make([{ characterId: '1507', technique: false }], {}, { count: 2 });
    const es = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    const cd = cdIndex(b);
    expect(cd).toBeGreaterThan(0);
    expect(b.ctx.stats(cd).SPD).toBeCloseTo(0, 6); // inactive

    b.st.units[0].energy = 160;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: es }], action: () => { throw new Error('x'); } });
    const st = stOf(b);
    expect(st.fury).toBe(true);
    expect(b.ctx.status(0, 'qianye:zone')?.name).toBe('無量忿怒');
    // 20% Max HP consumed, 160 Energy spent + 5 Ultimate Energy.
    expect(b.st.units[0].hp).toBeCloseTo(0.8 * H, 3);
    expect(b.st.units[0].energy).toBeCloseTo(5, 4);
    // 無量忿怒 (Lv10): CRIT Rate +20%, CRIT DMG +60%, A4 千鍛魂.
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.12 + 0.2, 6);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.6, 6);
    expect(b.ctx.stats(0).DMG_REDUCTION).toBeCloseTo(0.5, 6);
    expect(b.ctx.stats(0).HEAL_RECEIVED).toBeCloseTo(0.5, 6);
    expect(b.ctx.stats(0).AGGRO).toBeCloseTo(1 + 10, 6);
    // A4 healing received +50%: 100 base heal → 150.
    b.st.units[0].hp = 0.3 * H;
    b.ctx.touch(0);
    expect(b.ctx.heal(0, 0, {}, 100)).toBeCloseTo(150, 6);
    // 煞火纏身 on every enemy: DEF −30%, DMG taken +50%, 2 turns (Lv10).
    for (const e of es) {
      const bf = b.ctx.status(e, 'qianye:balefire');
      expect(bf?.stats?.DEF_P).toBeCloseTo(-0.3, 6);
      expect(bf?.stats?.VULN).toBeCloseTo(0.5, 6);
      expect(bf?.remaining).toBe(2);
    }
    // A6 萬淬心: allies (including self) deal +50% DMG (E0).
    expect(b.ctx.status(0, 'qianye:a6')?.stats?.DMG_P).toBeCloseTo(0.5, 6);
    // 70-SPD countdown on the action bar at cycleAv / 70.
    expect(b.ctx.stats(cd).SPD).toBeCloseTo(70, 6);
    expect(b.st.units[cd].av).toBeCloseTo(10000 / 70, 4);
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0).map((o) => o.ability)).toEqual(['ultVendetta']);

    // The countdown's turn closes the Zone / exits 無量忿怒.
    b.st.units[cd].av = 0;
    for (let k = 0; k < b.st.units.length; k++) if (k !== cd) b.st.units[k].av = 1e9;
    const r = advance(b, noUlt);
    expect(r).toMatchObject({ kind: 'action', unit: cd, ability: 'expire' });
    expect(st.fury).toBe(false);
    expect(b.ctx.status(0, 'qianye:zone')).toBeUndefined();
    expect(b.ctx.status(0, 'qianye:a6')).toBeUndefined();
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.12, 6);
    expect(b.ctx.stats(0).DMG_REDUCTION ?? 0).toBeCloseTo(0, 6);
    expect(b.ctx.stats(cd).SPD).toBeCloseTo(0, 6);
    expect(b.st.units[cd].av).toBe(Number.POSITIVE_INFINITY);
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0).map((o) => o.ability)).toEqual(['ult']);
    // A2 百煉骨: Zone closed with Energy 5 below 75% (120) → immediately restored to 120.
    expect(b.st.units[0].energy).toBeCloseTo(120, 4);
  });

  it('Skill 刃下，歸葬: only in 無量忿怒 and above 1 HP, consumes 10% Max HP (floors at 1), costs no SP, hits all enemies 72% + 4×24% Max HP, restores 30 Energy', () => {
    const b = make([{ characterId: '1507', technique: false }], {}, { count: 2 });
    const es = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    // Outside 無量忿怒 the Skill is not offered and a direct cast does nothing.
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'skill')).toBe(false);
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [es[0]] }) });
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name?.startsWith('刃下'))).toBe(false);
    expect(b.st.units[0].hp).toBeCloseTo(H, 3);

    castUlt(b);
    expect(b.st.units[0].hp).toBeCloseTo(0.8 * H, 3);
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'skill')).toBe(true);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('skill');

    // Cast at 50% HP: consumes 10% Max HP, SP untouched, +30 Energy, AoE + 4 bounces.
    b.st.units[0].hp = 0.5 * H;
    b.ctx.touch(0);
    b.st.sp = 3;
    const energy0 = b.st.units[0].energy;
    focus(b, 0);
    const log0 = b.st.log.length;
    const r = advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [es[0]] }) });
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'skill' });
    expect(b.st.units[0].hp).toBeCloseTo(0.4 * H, 3);
    expect(b.st.sp).toBe(3);
    expect(b.st.units[0].energy).toBeCloseTo(energy0 + 30, 4);
    const mains = hitsNamed(b, '刃下，歸葬', log0);
    expect(mains.length).toBe(2);
    for (const h of mains) {
      expect(num(h, 'base')).toBeCloseTo(0.72 * H, 3);
      expect(num(h, 'toughness')).toBe(10);
    }
    const bounces = hitsNamed(b, '刃下，歸葬·額外', log0);
    expect(bounces.length).toBe(4);
    for (const h of bounces) {
      expect(num(h, 'base')).toBeCloseTo(0.24 * H, 3);
      expect(num(h, 'toughness')).toBe(0);
    }
    // The Skill is an allied attack: the Talent grants 1 Charge.
    expect(stOf(b).charge).toBe(1);

    // Insufficient HP floors at 1; afterwards the Skill is not offered nor decided, and a direct cast is a no-op.
    b.st.units[0].hp = 0.05 * H;
    b.ctx.touch(0);
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [es[0]] }) });
    expect(b.st.units[0].hp).toBe(1);
    expect(b.defs[0].kit.options!(b.ctx, 0).some((o) => o.ability === 'skill')).toBe(false);
    expect(b.defs[0].kit.decide!(b.ctx, 0).ability).toBe('enhBasic');
    // A direct invalid cast is a no-op (the engine still grants the ability's Energy, so only the
    // missing damage/HP cost is asserted here).
    const logAt1 = b.st.log.length;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [es[0]] }) });
    expect(b.st.units[0].hp).toBe(1);
    expect(hitsNamed(b, '刃下，歸葬', logAt1).length).toBe(0);
  });

  it('Talent 因果盡償: allied attacks in the Zone apply 煞火纏身 and grant 1 Charge; at 9 Charge (HP > 1) it restores 25 Energy and casts an extra Skill as a FUA with no SP cost; E2 caps Charge at 7', () => {
    const b = make([{ characterId: '1507', technique: false }, { characterId: '1102', technique: false }]);
    const [e] = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    const st = stOf(b);
    castUlt(b);
    expect(st.fury).toBe(true);
    b.st.units[0].hp = 0.8 * H;
    b.ctx.touch(0);
    st.charge = 8;
    b.st.sp = 5;
    const energy0 = b.st.units[0].energy; // 5 after the Ultimate
    // Seele (1102) attacks: applies 煞火纏身 and pushes Charge 8 → 9 → extra Skill.
    focus(b, 1);
    const log0 = b.st.log.length;
    const r = advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(r).toMatchObject({ kind: 'action', unit: 1 });
    const bf = b.ctx.status(e, 'qianye:balefire');
    expect(bf?.stats?.DEF_P).toBeCloseTo(-0.3, 6);
    expect(bf?.stats?.VULN).toBeCloseTo(0.5, 6);
    expect(bf?.remaining).toBe(2);
    // Extra Skill resolved as a follow-up: main 72% & 4×24% Max HP, HP −10%, SP unchanged, +25 Energy (Talent Lv10).
    const main = hitsNamed(b, '刃下，歸葬', log0)[0];
    expect(main).toBeTruthy();
    expect((main.data as { kind?: string }).kind).toBe('fua');
    expect(num(main, 'base')).toBeCloseTo(0.72 * H, 3);
    const bounces = hitsNamed(b, '刃下，歸葬·額外', log0);
    expect(bounces.length).toBe(4);
    for (const h of bounces) expect((h.data as { kind?: string }).kind).toBe('fua');
    expect(b.st.units[0].hp).toBeCloseTo(0.7 * H, 3);
    expect(b.st.sp).toBe(5);
    expect(b.st.units[0].energy).toBeCloseTo(energy0 + 25, 4);
    // The extra Skill is itself an allied attack → Talent grants 1 Charge.
    expect(st.charge).toBe(1);

    // E2: Charge cap 7; FUA / Ultimate vulnerability debuff applied from battle start.
    const e2b = make([{ characterId: '1507', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }]);
    const [e2e] = enemyIndices(e2b);
    const st2 = stOf(e2b);
    expect(e2b.ctx.status(e2e, 'qianye:e2')?.stats?.FUA_VULN).toBeCloseTo(0.75, 6);
    expect(e2b.ctx.status(e2e, 'qianye:e2')?.stats?.ULT_VULN).toBeCloseTo(0.75, 6);
    castUlt(e2b);
    st2.charge = 6;
    e2b.st.sp = 5;
    focus(e2b, 1);
    const before = e2b.st.log.length;
    advance(e2b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e2e] }) });
    expect(hitsNamed(e2b, '刃下，歸葬', before).length).toBe(1);
    expect(st2.charge).toBe(1);
  });

  it('A2 百煉骨: 75% Energy floor at battle start, up to 80 overflow Energy released on Ultimate, and max-Energy debuff cleanse', () => {
    const b = make([{ characterId: '1507', technique: false }]);
    const [e] = enemyIndices(b);
    // startEnergyRatio 0 → A2 restores to 75% of 160 = 120.
    expect(b.st.units[0].energy).toBeCloseTo(120, 4);
    const high = make([{ characterId: '1507', technique: false }], { startEnergyRatio: 0.9 });
    expect(high.st.units[0].energy).toBeCloseTo(144, 4);

    // Overflow: energy gained at the cap banks up to 80.
    b.st.units[0].energy = 160;
    b.ctx.touch(0);
    b.ctx.gainEnergy(0, 50, 'test');
    expect(stOf(b).overflow).toBeCloseTo(50, 6);
    expect(b.st.units[0].energy).toBeCloseTo(160, 6);
    b.ctx.gainEnergy(0, 60, 'test');
    expect(stOf(b).overflow).toBeCloseTo(80, 6);
    // Casting the Ultimate clears overflow and restores it (+5 Ultimate Energy).
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(stOf(b).overflow).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(80 + 5, 4);

    // Restoring Energy to max cleanses debuffs / DoT / control.
    const c = make([{ characterId: '1507', technique: false }]);
    const [ce] = enemyIndices(c);
    c.ctx.apply(0, { id: 'test:atkdown', name: '攻擊降低', kind: 'debuff', stats: { ATK_P: -0.3 }, turns: 3 }, ce);
    c.ctx.apply(0, { id: 'test:burn', name: '灼燒', kind: 'dot', dot: { element: 'Fire', flat: 10 }, turns: 3 }, ce);
    c.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, ce);
    expect(c.ctx.status(0, 'test:atkdown')).toBeTruthy();
    c.st.units[0].energy = 140;
    c.ctx.restoreEnergy(0, 20, 'test');
    expect(c.st.units[0].energy).toBeCloseTo(160, 6);
    expect(c.ctx.status(0, 'test:atkdown')).toBeUndefined();
    expect(c.ctx.status(0, 'test:burn')).toBeUndefined();
    expect(c.ctx.status(0, 'test:stun')).toBeUndefined();
  });

  it('Lethal protection: in 無量忿怒 a lethal hit does not knock him out; the Zone closes, the countdown stops and he heals 50% Max HP (A2 75% floor); outside it he is defeated', () => {
    const b = make([{ characterId: '1507', technique: false }]);
    const [e] = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    const st = stOf(b);
    const cd = cdIndex(b);
    castUlt(b);
    expect(st.fury).toBe(true);
    expect(b.st.units[0].hp).toBeCloseTo(0.8 * H, 3);
    expect(b.ctx.stats(cd).SPD).toBeCloseTo(70, 6);
    const lethal = b.ctx.attack(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 }, 'basic', 'lethal')[0];
    expect(lethal.killed).toBe(false);
    expect(b.ctx.alive(0)).toBe(true);
    expect(st.fury).toBe(false);
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * H, 3);
    expect(b.ctx.status(0, 'qianye:zone')).toBeUndefined();
    expect(b.ctx.status(0, 'qianye:a6')).toBeUndefined();
    expect(b.ctx.stats(cd).SPD).toBeCloseTo(0, 6);
    expect(b.st.units[cd].av).toBe(Number.POSITIVE_INFINITY);
    // A2 75% floor on Zone close (Energy was 5 after the Ultimate).
    expect(b.st.units[0].energy).toBeCloseTo(120, 4);
    // Outside 無量忿怒 the next lethal hit defeats him normally.
    const lethal2 = b.ctx.attack(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 }, 'basic', 'lethal2')[0];
    expect(lethal2.killed).toBe(true);
    expect(b.ctx.alive(0)).toBe(false);
  });

  it('E1–E6 + A6: All-Type RES −20%, countdown delay 15% after the extra Skill, ally DMG +100% (E4), Lv12 Ultimate/Talent, E6 Charge on HP loss/damage once per turn-end and enhanced Ultimate ×1.5; A6 other-Nihility Ultimate-DMG branch', () => {
    const b = make([{ characterId: '1507', technique: false, eidolon: 6 }]);
    const [e] = enemyIndices(b);
    const H = b.ctx.stats(0).HP!;
    const st = stOf(b);
    const cd = cdIndex(b);
    // E2 debuff present from battle start; E1/E4/E6 applied with the Zone.
    expect(b.ctx.status(e, 'qianye:e2')?.stats?.FUA_VULN).toBeCloseTo(0.75, 6);
    castUlt(b);
    expect(st.fury).toBe(true);
    // E3: Ultimate/Talent Lv12 → CRIT DMG +66%, 煞火纏身 −32% DEF / +54% DMG taken.
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.12 + 0.2, 6);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.66, 6);
    const bf = b.ctx.status(e, 'qianye:balefire');
    expect(bf?.stats?.DEF_P).toBeCloseTo(-0.32, 6);
    expect(bf?.stats?.VULN).toBeCloseTo(0.54, 6);
    // E1: All-Type RES −20%.
    expect(b.ctx.status(e, 'qianye:e1')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    // E4: A6 ally DMG +50% base +50% extra = +100%.
    expect(b.ctx.status(0, 'qianye:a6')?.stats?.DMG_P).toBeCloseTo(1.0, 6);
    // A6 otherwise branch (no other Nihility): own DMG +75% more.
    // dmgBoost = Fire DMG trace 0.224 + A6 ally 1.0 + A6 own 0.75.
    const probe = b.ctx.hit(0, e, { element: 'Fire', kind: 'basic', scaling: { HP: 0.1 }, toughness: 0, name: 'probe' })[0];
    expect(probe.breakdown.dmgBoost).toBeCloseTo(0.224 + 1.0 + 0.75, 6);

    // E1 countdown delay: 6 Charge + own enhanced Basic → 7 (E2 cap) triggers the extra Skill; its
    // E1 effect delays the active countdown by 15% of its action bar.
    st.charge = 6;
    focus(b, 0, true);
    const log0 = b.st.log.length;
    advance(b, { ults: () => [], action: () => ({ ability: 'enhBasic', targets: [e] }) });
    expect(hitsNamed(b, '刃下，歸葬', log0).length).toBe(1);
    expect(st.charge).toBe(2); // E6 on the extra Skill's HP cost + Talent on its attack
    expect(b.st.units[0].hp).toBeCloseTo(0.7 * H, 3);
    expect(b.st.units[cd].av).toBeCloseTo((10000 / 70) * 1.15, 3);
    expect(b.st.log.some((l) => l.text.includes('倒數計時延後 15%'))).toBe(true);

    // E6: 千冶鑄一，萬劫燼滅 at Lv12 = 378% Max HP, ×150% (E6) = 567% Max HP; Toughness 20.
    b.st.units[0].energy = 160;
    const log1 = b.st.log.length;
    advance(b, {
      ults: () => [{ unit: 0, ability: 'ultVendetta', targets: [e] }],
      action: () => { throw new Error('x'); },
    });
    const vend = hitsNamed(b, '千冶鑄一，萬劫燼滅', log1)[0];
    expect(vend).toBeTruthy();
    expect(num(vend, 'base')).toBeCloseTo(3.78 * 1.5 * H, 2);
    expect(num(vend, 'toughness')).toBe(20);

    // E6: taking DMG or consuming HP grants +1 Charge, once per turn window; enemy attack also triggers A4 (+1).
    b.ctx.emit({ type: 'turnEnd', unit: e, extra: false });
    st.charge = 0;
    b.ctx.consumeHp(0, 10);
    expect(st.charge).toBe(1);
    b.ctx.consumeHp(0, 10);
    expect(st.charge).toBe(1); // blocked until any turn ends
    b.ctx.emit({ type: 'turnEnd', unit: e, extra: false });
    b.ctx.consumeHp(0, 10);
    expect(st.charge).toBe(2);
    b.ctx.emit({ type: 'turnEnd', unit: e, extra: false });
    const hit = b.ctx.attack(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 40 }, 'basic', 'e6hit')[0];
    expect(hit.killed).toBe(false);
    expect(hit.breakdown.dmgReduction).toBeCloseTo(0.5, 6);
    expect(st.charge).toBe(4); // E6 (damage taken) + A4 (being attacked)

    // A6 with another Nihility ally (Pela 1106): allies' Ultimate DMG +75% instead of 千冶's own +75%.
    const n = make([{ characterId: '1507', technique: false, eidolon: 6 }, { characterId: '1106', technique: false }]);
    const [ne] = enemyIndices(n);
    castUlt(n);
    expect(n.ctx.status(ne, 'qianye:a6ult')?.stats?.ULT_VULN).toBeCloseTo(0.75, 6);
    expect(n.ctx.status(1, 'qianye:a6')?.stats?.DMG_P).toBeCloseTo(1.0, 6);
    const nprobe = n.ctx.hit(0, ne, { element: 'Fire', kind: 'basic', scaling: { HP: 0.1 }, toughness: 0, name: 'probe' })[0];
    expect(nprobe.breakdown.dmgBoost).toBeCloseTo(0.224 + 1.0, 6);
  });
});
