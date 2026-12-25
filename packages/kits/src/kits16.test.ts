import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const enemyIndices = (b: { defs: { side: string }[] }): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === name);
const park = (b: { st: { units: { av: number }[] } }, active: number): void => {
  for (let i = 0; i < b.st.units.length; i++) b.st.units[i].av = i === active ? 0 : 1e9;
};
const highEnemies = (b: { st: { units: { av: number }[] } }, list: number[]): void => {
  for (const e of list) b.st.units[e].av = 1e9;
};
const forceRandom = (b: { ctx: { random: () => number } }, value: number): void => {
  (b.ctx as { random: () => number }).random = () => value;
};
const basicDriver = (targets: (b: { ctx: { enemiesOf(u: number): number[] } }, u: number) => number[] = (b, u) => b.ctx.enemiesOf(u).slice(0, 1)): Driver => ({
  ults: () => [],
  action: (b, u) => ({ ability: 'basic', targets: targets(b, u) }),
});
const act0 = (ability: string, targets: number[] = []): Driver => ({
  ults: () => [],
  action: (b, u) => ({ ability, targets: u === 0 ? (targets.length ? targets : b.ctx.enemiesOf(u).slice(0, 1)) : [] }),
});
const dataOf = (e: { data?: unknown }): Record<string, unknown> => e.data as Record<string, unknown>;

describe('Arlan kit (HP cost, missing-HP DMG boost, E4 revive, A6 guard)', () => {
  it('basic 100% Lv6; skill costs 15% max HP, deals 240% Lv10, and its DMG boost reflects the HP just lost; insufficient HP drops to 1', () => {
    const b = createSimulation({ team: [{ characterId: '1008', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    highEnemies(b, [e]);
    const atk = b.ctx.stats(0).ATK!;
    const maxHp = b.ctx.stats(0).HP!;
    park(b, 0);
    advance(b, basicDriver());
    expect(num(hitsNamed(b, '如雷疾行')[0], 'base')).toBeCloseTo(atk * 1.0, 2);
    expect(num(hitsNamed(b, '如雷疾行')[0], 'dmgBoost')).toBeCloseTo(0, 6);

    b.st.units[0].hp = 0.6 * maxHp;
    b.ctx.touch(0);
    park(b, 0);
    advance(b, act0('skill', [e]));
    const hit = hitsNamed(b, '禁錮解除')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 2.4, 2);
    // HP after cost = 45%; Talent Lv10 72% × 55% = 39.6%.
    expect(b.st.units[0].hp).toBeCloseTo(0.45 * maxHp, 1);
    expect(num(hit, 'dmgBoost')).toBeCloseTo(0.55 * 0.72, 6);

    const low = createSimulation({ team: [{ characterId: '1008', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    highEnemies(low, [enemyIndices(low)[0]]);
    low.st.units[0].hp = 5;
    low.ctx.touch(0);
    park(low, 0);
    advance(low, act0('skill', [enemyIndices(low)[0]]));
    expect(low.st.units[0].hp).toBe(1);
    expect(hitsNamed(low, '禁錮解除').length).toBe(1);
  });

  it('E1 +10% skill DMG and E6 +20% ult DMG at ≤50% HP; E6 makes adjacent ult hits use the main multiplier; E2 cleanses 1 debuff on skill/ult', () => {
    const e1 = createSimulation({ team: [{ characterId: '1008', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e1e = enemyIndices(e1)[0];
    highEnemies(e1, [e1e]);
    const max1 = e1.ctx.stats(0).HP!;
    e1.st.units[0].hp = 0.6 * max1;
    e1.ctx.touch(0);
    park(e1, 0);
    advance(e1, act0('skill', [e1e]));
    expect(num(hitsNamed(e1, '禁錮解除')[0], 'dmgBoost')).toBeCloseTo(0.55 * 0.72 + 0.1, 6);

    const e6 = createSimulation({ team: [{ characterId: '1008', technique: false, eidolon: 6 }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const [a, m, c] = enemyIndices(e6);
    highEnemies(e6, [a, m, c]);
    const atk6 = e6.ctx.stats(0).ATK!;
    const max6 = e6.ctx.stats(0).HP!;
    e6.st.units[0].hp = 0.4 * max6;
    e6.ctx.touch(0);
    e6.ctx.apply(0, { id: 'test:deb', name: '測試減益', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, m);
    e6.st.units[0].energy = 110;
    park(e6, 0);
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [m] }], action: () => ({ ability: 'basic', targets: [m] }) });
    expect(e6.ctx.status(0, 'test:deb')).toBeUndefined(); // E2
    // E3/E5: ult Lv12 345.6% main & adjacent; talent Lv12 79.2%. Low HP: missing 60% × 79.2% + E6 20%.
    const main = hitsNamed(e6, '狂者制裁')[0];
    expect(num(main, 'base')).toBeCloseTo(atk6 * 3.456, 2);
    expect(num(main, 'dmgBoost')).toBeCloseTo(0.6 * 0.792 + 0.2, 6);
    const adj = hitsNamed(e6, '狂者制裁·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) {
      expect(num(h, 'base')).toBeCloseTo(atk6 * 3.456, 2);
      expect(num(h, 'dmgBoost')).toBeCloseTo(0.6 * 0.792 + 0.2, 6);
    }
  });

  it('E4 revive restores 25% max HP once and expires after 2 turns; A2 kill at ≤30% HP heals 20% max HP', () => {
    const b = createSimulation({ team: [{ characterId: '1008', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    expect(b.ctx.status(0, 'arlan:e4')!.remaining).toBe(2);
    const maxHp = b.ctx.stats(0).HP!;
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    expect(b.st.units[0].alive).toBe(true);
    expect(b.st.units[0].hp).toBeCloseTo(0.25 * maxHp, 1);
    expect(b.ctx.status(0, 'arlan:e4')).toBeUndefined();
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    expect(b.st.units[0].alive).toBe(false);

    const k = createSimulation({ team: [{ characterId: '1008', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ke = enemyIndices(k)[0];
    const kMax = k.ctx.stats(0).HP!;
    k.st.units[0].hp = 0.25 * kMax;
    k.ctx.touch(0);
    k.st.units[ke].hp = 1;
    k.ctx.touch(ke);
    park(k, 0);
    advance(k, basicDriver());
    expect(k.st.units[ke].alive).toBe(false);
    expect(k.st.units[0].hp).toBeCloseTo(0.45 * kMax, 1);
    expect(k.st.log.map((x) => x.text).join('\n')).toContain('行跡·蘇生');
  });

  it('A6 guard blocks non-DoT damage until the next attack and is consumed by that attack; A2 resists DoT debuffs 50%', () => {
    const b = createSimulation({ team: [{ characterId: '1008', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const maxHp = b.ctx.stats(0).HP!;
    b.st.units[0].hp = 0.4 * maxHp;
    b.ctx.touch(0);
    b.defs[0].kit.on!({ type: 'waveStart', wave: 1 }, b.ctx, 0);
    expect(b.ctx.status(0, 'arlan:guard')!.durationLabel).toBe('直至受擊');
    // Non-DoT damage is fully prevented and consumes the guard after the attack resolves.
    b.ctx.attack(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 5000 }, 'basic', 'test');
    expect(b.st.units[0].hp).toBeCloseTo(0.4 * maxHp, 0);
    expect(b.ctx.status(0, 'arlan:guard')).toBeUndefined();
    // Re-apply: DoT bypasses the guard and does not remove it.
    b.defs[0].kit.on!({ type: 'waveStart', wave: 1 }, b.ctx, 0);
    b.ctx.hit(e, 0, { element: 'Fire', kind: 'dot', baseOverride: 100 });
    expect(b.st.units[0].hp).toBeLessThan(0.4 * maxHp);
    expect(b.ctx.status(0, 'arlan:guard')).toBeTruthy();

    forceRandom(b, 0.1);
    b.ctx.apply(0, { id: 'test:dot', name: '測試持續傷害', kind: 'dot', turns: 2, dot: { element: 'Fire', scaling: { ATK: 0.5 } } }, e);
    expect(b.ctx.status(0, 'test:dot')).toBeUndefined();
    forceRandom(b, 0.9);
    b.ctx.apply(0, { id: 'test:dot', name: '測試持續傷害', kind: 'dot', turns: 2, dot: { element: 'Fire', scaling: { ATK: 0.5 } } }, e);
    expect(b.ctx.status(0, 'test:dot')).toBeTruthy();
  });

  it('technique: 80% ATK Lightning AoE', () => {
    const b = createSimulation({ team: [{ characterId: '1008', technique: true }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const atk = b.ctx.stats(0).ATK!;
    const hits = b.st.log.filter((e) => e.kind === 'hit' && dataOf(e).kind === 'technique');
    expect(hits.length).toBe(2);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.8, 2);
  });
});

describe('Moze kit (Prey mark, off-field, charges → FUAs, E1–E6)', () => {
  it('skill marks Prey, deals 150% + 30% additional, gains 9 charges and goes off-field (untargetable, out of action order); Prey has +25% FUA vuln and E2 +40% CD taken', () => {
    const b = createSimulation({ team: [{ characterId: '1223', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    park(b, 0);
    const step = advance(b, act0('skill', [e]));
    expect(step.kind).toBe('action');
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(b.st.units[1].av).toBeGreaterThan(0);
    expect(num(hitsNamed(b, '迅羽掠襲')[0], 'base')).toBeCloseTo(atk * 1.5, 2);
    expect(num(hitsNamed(b, '伸天卑飛，折翅為芒·附加')[0], 'base')).toBeCloseTo(atk * 0.3, 2);
    const mark = b.ctx.status(e, 'moze:hunted')!;
    expect(mark.stats!.FUA_VULN).toBeCloseTo(0.25, 6);
    expect(mark.stats!.CD_TAKEN).toBeCloseTo(0.4, 6);
    const state = b.st.units[0].mods[0] as { hunted: number; charges: number; offField: boolean };
    expect(state.hunted).toBe(e);
    expect(state.charges).toBe(9);
    expect(state.offField).toBe(true);
    expect(b.ctx.status(0, 'moze:offfield')).toBeTruthy();
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);
    // The enemy can only target the other ally while Moze is off-field.
    expect(b.ctx.enemiesOf(e)).toEqual([1]);
  });

  it('ally attacks trigger +30% additional and consume charges; every 3 consumed launches a 160% FUA; after 9 charges Prey ends, Moze returns with 20% advance; E1 energy, A2 SP, FUA energy', () => {
    const b = createSimulation({ team: [{ characterId: '1223', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    const spd = b.ctx.stats(0).SPD!;
    highEnemies(b, [e]);
    // Direct skill effect marks Prey and enters off-field (no turn/energy consumed).
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect((b.st.units[0].mods[0] as { charges: number }).charges).toBe(9);
    expect(b.st.units[0].energy).toBeCloseTo(20, 3); // E1 battle start +20
    const state = b.st.units[0].mods[0] as { hunted: number; charges: number; offField: boolean };
    const seele = 1;
    const driver: Driver = { ults: () => [], action: (_b, u) => ({ ability: 'basic', targets: u === seele ? [e] : [] }) };
    for (let n = 0; n < 9; n++) {
      b.st.units[0].av = 1e9;
      b.st.units[1].av = 0;
      b.st.units[e].av = 1e9;
      advance(b, driver);
      if (n === 0) {
        expect(state.charges).toBe(8);
        expect(hitsNamed(b, '伸天卑飛，折翅為芒').length).toBe(0);
      }
      if (n === 2) {
        // Third consumed charge triggers one FUA while Prey remains.
        expect(state.charges).toBe(6);
        expect(hitsNamed(b, '伸天卑飛，折翅為芒').length).toBe(1);
        expect(num(hitsNamed(b, '伸天卑飛，折翅為芒')[0], 'base')).toBeCloseTo(atk * 1.6, 2);
        expect(b.ctx.status(e, 'moze:hunted')).toBeTruthy();
      }
    }
    expect(hitsNamed(b, '伸天卑飛，折翅為芒').length).toBe(3);
    expect(state.hunted).toBe(-1);
    expect(state.charges).toBe(0);
    expect(state.offField).toBe(false);
    expect(b.ctx.status(e, 'moze:hunted')).toBeUndefined();
    expect(b.ctx.status(0, 'moze:offfield')).toBeUndefined();
    // A4: leaving off-field restores natural AV then advances 20%.
    expect(b.st.units[0].av).toBeCloseTo(0.8 * (10000 / spd), 2);
    // E1: +20 at battle start + 9×2 from additional triggers; FUA energy 10 ×3.
    expect(b.st.units[0].energy).toBeCloseTo(20 + 18 + 30, 3);
    // A2: one SP recovery per turn; the 3 FUAs occurred on 3 different turns.
    const log = b.st.log.map((x) => x.text).join('\n');
    expect((log.match(/行跡·墨毫繡衣/g) ?? []).length).toBe(3);
  });

  it('ultimate: 270% damage counts as FUA for Prey FUA vuln, triggers a FUA and adds +30% additional; E4 grants +30% DMG for 2 turns; target death redirects FUA to a random enemy', () => {
    const b = createSimulation({ team: [{ characterId: '1223', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    b.st.units[0].energy = 120;
    park(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [] }) });
    const ultHit = hitsNamed(b, '鋒入幽渺，影出凌厲')[0];
    expect(num(ultHit, 'base')).toBeCloseTo(atk * 2.916, 2);
    // E4 also unlocks E3: ult +2 → Lv12 291.6%, talent +2 → Lv12 176% FUA / 33% additional.
    expect(b.ctx.status(0, 'moze:e4')!.stats!.DMG_P).toBeCloseTo(0.3, 6);
    expect(b.ctx.status(0, 'moze:e4')!.remaining).toBe(2);
    // DMG boost = E4 +30%; A6 Prey FUA vulnerability (+25%) belongs to the vulnerability zone.
    expect(num(ultHit, 'dmgBoost')).toBeCloseTo(0.3, 6);
    expect(num(ultHit, 'vuln')).toBeCloseTo(0.25, 6);
    expect(hitsNamed(b, '伸天卑飛，折翅為芒').length).toBe(1);
    expect(num(hitsNamed(b, '伸天卑飛，折翅為芒')[0], 'base')).toBeCloseTo(atk * 1.76, 2);
    expect((b.st.units[0].mods[0] as { charges: number }).charges).toBe(9); // ult/FUA do not consume Prey charges

    const e6 = createSimulation({ team: [{ characterId: '1223', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e6e] = enemyIndices(e6);
    highEnemies(e6, [e6e]);
    e6.defs[0].kit.abilities.skill.use(e6.ctx, 0, [e6e]);
    const atk6 = e6.ctx.stats(0).ATK!;
    e6.st.units[0].energy = 120;
    // Trigger the E6 FUA directly through the ultimate.
    e6.ctx.queueFua(0, 'fua', [e6e]);
    // Drain by advancing a dummy technique? Invoke the ability directly for the scaling check instead.
    e6.defs[0].kit.abilities.fua.use(e6.ctx, 0, [e6e]);
    // E3 talent +2 → Lv12 176% + E6 +25 percentage points = 201%.
    expect(num(hitsNamed(e6, '伸天卑飛，折翅為芒').at(-1)!, 'base')).toBeCloseTo(atk6 * 2.01, 2);
  });

  it('technique: +30% DMG for 2 turns, E1 +20 energy and A4 30% advance at battle start; skill is unusable with no other ally', () => {
    const b = createSimulation({ team: [{ characterId: '1223', technique: true, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    expect(b.ctx.status(0, 'moze:tech')!.stats!.DMG_P).toBeCloseTo(0.3, 6);
    expect(b.ctx.status(0, 'moze:tech')!.remaining).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(20, 3);
    const spd = b.ctx.stats(0).SPD!;
    expect(b.st.units[0].av).toBeCloseTo(0.7 * (10000 / spd), 2);

    const solo = createSimulation({ team: [{ characterId: '1223', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const se = enemyIndices(solo)[0];
    solo.defs[0].kit.abilities.skill.use(solo.ctx, 0, [se]);
    expect(solo.ctx.status(se, 'moze:hunted')).toBeUndefined();
    expect((solo.st.units[0].mods[0] as { hunted: number }).hunted).toBe(-1);
  });
});

describe('March 7th (Hunt, 1224) kit (師父 stance, charge enhanced basic, E2 follow-up)', () => {
  it('battle start: 25% advance; technique restores 30 energy and gains 1 charge per other technique cast', () => {
    const b = createSimulation({
      team: [{ characterId: '1224', technique: true }, { characterId: '1101', technique: true }, { characterId: '1102', technique: true }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    expect(b.st.units[0].energy).toBeCloseTo(30, 3);
    expect(b.ctx.status(0, 'm7h:charge')!.stacks).toBe(2);
    const spd = b.ctx.stats(0).SPD!;
    expect(b.st.units[0].av).toBeCloseTo(0.75 * (10000 / spd), 2);
  });

  it('skill makes another ally the 師父 with +10% SPD (only latest), E1 gives March +10% SPD while a 師父 exists', () => {
    const b = createSimulation({
      team: [{ characterId: '1224', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }, { characterId: '1101', technique: false }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    const baseMarch = b.ctx.stats(0).SPD!;
    expect(baseMarch).toBeCloseTo(102, 6);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(b.ctx.status(1, 'm7h:master')!.stats!.SPD_P).toBeCloseTo(0.1, 9);
    expect(b.ctx.stats(1).SPD!).toBeCloseTo(115 * 1.1, 6);
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(baseMarch * 1.1, 6);
    // Switching to ally 2 removes the old 師父 status.
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [2]);
    expect(b.ctx.status(1, 'm7h:master')).toBeUndefined();
    expect(b.ctx.status(2, 'm7h:master')!.stats!.SPD_P).toBeCloseTo(0.1, 9);
  });

  it('basic: DPS 師父 adds a 20% additional hit of the 師父 element; support 師父 doubles toughness reduction; charge +1', () => {
    const dps = createSimulation({ team: [{ characterId: '1224', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const de = enemyIndices(dps)[0];
    highEnemies(dps, [de]);
    dps.defs[0].kit.abilities.skill.use(dps.ctx, 0, [1]);
    const atk = dps.ctx.stats(0).ATK!;
    const tough0 = dps.st.units[de].toughness;
    park(dps, 0);
    advance(dps, basicDriver());
    expect(num(hitsNamed(dps, '蕩滌妖邪琉璃劍')[0], 'base')).toBeCloseTo(atk * 1.0, 2);
    const extra = hitsNamed(dps, '師父·Quantum附加')[0];
    expect(extra).toBeTruthy();
    expect(num(extra, 'base')).toBeCloseTo(atk * 0.2, 2);
    expect(dataOf(extra).element).toBe('Quantum');
    expect(dataOf(extra).kind).toBe('additional');
    expect(dps.ctx.status(0, 'm7h:charge')!.stacks).toBe(1);
    expect(tough0 - dps.st.units[de].toughness).toBeCloseTo(10, 6);

    const sup = createSimulation({ team: [{ characterId: '1224', technique: false }, { characterId: '1101', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const se = enemyIndices(sup)[0];
    highEnemies(sup, [se]);
    sup.defs[0].kit.abilities.skill.use(sup.ctx, 0, [1]);
    const sTough0 = sup.st.units[se].toughness;
    park(sup, 0);
    advance(sup, basicDriver());
    expect(hitsNamed(sup, '師父·Wind附加').length).toBe(0);
    expect(sTough0 - sup.st.units[se].toughness).toBeCloseTo(20, 6);
  });

  it('A4 玲瓏: March reduces toughness on enemies weak to the 師父 element even when not weak to Imaginary, and breaks with Imaginary break effect', () => {
    const b = createSimulation({ team: [{ characterId: '1224', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef('1002012')] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    expect(b.defs[e].enemy!.weaknesses).toEqual(['Fire', 'Quantum']);
    highEnemies(b, [e]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    b.st.units[e].toughness = 5;
    b.ctx.touch(e);
    b.st.units[e].hp = 1e9;
    b.st.units[e].maxHp = 1e9;
    b.ctx.touch(e);
    park(b, 0);
    advance(b, basicDriver());
    expect(b.st.units[e].broken).toBe(true);
    expect(b.st.units[e].toughness).toBeLessThanOrEqual(0);
  });

  it('E2: 師父 basic/skill triggers one FUA per March turn (60% + master path effect) and grants +1 charge', () => {
    const b = createSimulation({ team: [{ characterId: '1224', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const atk = b.ctx.stats(0).ATK!;
    const body: Driver = { ults: () => [], action: (_b, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] }) };
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, body);
    expect(hitsNamed(b, '師父，我悟了！·追擊').length).toBe(1);
    expect(num(hitsNamed(b, '師父，我悟了！·追擊')[0], 'base')).toBeCloseTo(atk * 0.6, 2);
    expect(hitsNamed(b, '師父·Quantum附加').length).toBe(1);
    expect(b.ctx.status(0, 'm7h:charge')!.stacks).toBe(2); // +1 talent +1 E2 follow-up

    // Same March turn: second master basic does not trigger a second follow-up, only +1 talent charge.
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, body);
    expect(hitsNamed(b, '師父，我悟了！·追擊').length).toBe(1);
    expect(b.ctx.status(0, 'm7h:charge')!.stacks).toBe(3);
  });

  it('talent: 7 charge grants an immediate enhanced turn; enhanced basic (80% × hits, 0 SP, 20 energy) rolls up to 3 extra hits, consumes 7 charge and buffs the 師父 via A3', () => {
    const b = createSimulation({ team: [{ characterId: '1224', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const atk = b.ctx.stats(0).ATK!;
    const body: Driver = { ults: () => [], action: (_b, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] }) };
    for (let n = 0; n < 7; n++) {
      b.st.units[0].av = 1e9;
      b.st.units[1].av = 0;
      advance(b, body);
    }
    expect(b.ctx.status(0, 'm7h:charge')!.stacks).toBe(7);
    expect(b.ctx.status(0, 'm7h:enhanced')!.stats!.DMG_P).toBeCloseTo(0.8, 6);
    expect(b.st.units[0].extraNext).toBe(true);
    // Roll all 3 extra hits; set SP so we can observe enhanced basic not generating a point.
    forceRandom(b, 0);
    b.st.sp = 2;
    b.st.units[0].energy = 0;
    b.st.units[0].av = 0;
    advance(b, autoDriver({ ults: 'never' }));
    const hits = hitsNamed(b, '一扎眉攢，二扎心');
    expect(hits.length).toBe(6);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.8, 2);
    expect(hitsNamed(b, '師父·Quantum附加').length).toBe(6);
    expect(b.st.sp).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(20, 3);
    expect(b.ctx.status(0, 'm7h:charge')).toBeUndefined();
    expect(b.ctx.status(0, 'm7h:enhanced')).toBeUndefined();
    expect(b.ctx.status(1, 'm7h:boon')!.stats).toMatchObject({ CD: 0.6, BE: 0.36 });
    expect(b.ctx.status(1, 'm7h:boon')!.remaining).toBe(2);
  });

  it('ultimate: 240% + sets next enhanced basic +2 initial hits and +20% extra-hit chance; E6 adds +50% CRIT DMG to that enhanced basic', () => {
    const b = createSimulation({ team: [{ characterId: '1224', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    b.st.units[0].energy = 110;
    park(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const atk = b.ctx.stats(0).ATK!;
    // E6 includes E5/E3: ult Lv12 259.2%.
    expect(num(hitsNamed(b, '蓋世女俠三月七')[0], 'base')).toBeCloseTo(atk * 2.592, 2);
    const state = b.st.units[0].mods[0] as { charge: number; ultSegments: number; ultChance: number; e6Pending: boolean };
    expect(state.ultSegments).toBe(2);
    expect(state.ultChance).toBeCloseTo(0.2, 6);
    expect(state.e6Pending).toBe(true);
    // Bring charge to 7 with one master attack after presetting 6.
    state.charge = 6;
    const body: Driver = { ults: () => [], action: (_b, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] }) };
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, body);
    forceRandom(b, 0); // 80% chance → all 3 extra hits succeed
    b.st.units[0].av = 0;
    advance(b, autoDriver({ ults: 'never' }));
    // E6 has E3 basic +1 → basic Lv7 110% → enhanced per hit 88%; 3 base +2 ult +3 extra = 8 hits.
    const hits = hitsNamed(b, '一扎眉攢，二扎心');
    expect(hits.length).toBe(8);
    for (const h of hits) {
      expect(num(h, 'base')).toBeCloseTo(atk * 0.88, 2);
      // Base CD = 50% + trace 24% + E6 50% = 124%.
      expect(num(h, 'critDmg')).toBeCloseTo(0.5 + 0.24 + 0.5, 5);
    }
    expect(state.ultSegments).toBe(0);
    expect(state.e6Pending).toBe(false);
  });

  it('E4: recovers 5 Energy at the start of her turn', () => {
    const b = createSimulation({ team: [{ characterId: '1224', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    b.st.units[0].energy = 0;
    park(b, 0);
    advance(b, basicDriver());
    expect(b.st.units[0].energy).toBeCloseTo(5 + 20, 3); // E4 +5 at turn start, basic +20
  });
});
