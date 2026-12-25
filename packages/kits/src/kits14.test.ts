import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const relicEhr = (value: number) => ({ pieces: [{ slot: 'head' as const, level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === name);
const basicDriver = (action: (b: Parameters<Driver['action']>[0], u: number) => { ability: string; targets: number[] }): Driver => ({
  ults: () => [],
  action,
});
const forceRandom = (b: { ctx: { random: () => number } }, value: number): void => {
  (b.ctx as { random: () => number }).random = () => value;
};
const enemyIndices = (b: { defs: { side: string }[] }): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const highEnemies = (b: { st: { units: { av: number }[] } }, list: number[]): void => {
  for (const e of list) b.st.units[e].av = 1e9;
};

describe('Lynx kit (Survival Response, HoT, team cleanse, E1–E6)', () => {
  it('basic scales with max HP; skill applies Survival Response (+7.5% Lynx max HP +200, 2 turns; +6% and +30% RES with E6; +5 AGGRO to Destruction/Preservation) and E4 grants +3% max HP as ATK for 1 turn', () => {
    const b = createSimulation({ team: [{ characterId: '1110', technique: false }, { characterId: '1102', technique: false }, { characterId: '1107', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const lmax = b.ctx.stats(0).HP!;
    highEnemies(b, [e]);
    b.st.units[1].av = 1e9;
    b.st.units[2].av = 1e9;
    b.st.units[0].av = 0;
    const claraMax0 = b.ctx.stats(2).HP!;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [2] } : { ability: 'basic', targets: [] })));
    const sv = b.ctx.status(2, 'lynx:survival')!;
    expect(sv).toBeTruthy();
    expect(sv.stats!.HP_C).toBeCloseTo(lmax * 0.075 + 200, 2);
    expect(sv.stats!.AGGRO).toBeCloseTo(5, 6);
    expect(sv.stats!.RES ?? 0).toBe(0);
    expect(sv.remaining).toBe(2);
    expect(b.ctx.stats(2).HP! - claraMax0).toBeCloseTo(lmax * 0.075 + 200, 2);

    // Seele (Hunt) does not get the AGGRO component.
    const hunt = createSimulation({ team: [{ characterId: '1110', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const he = enemyIndices(hunt)[0];
    highEnemies(hunt, [he]);
    hunt.st.units[1].av = 1e9;
    hunt.st.units[0].av = 0;
    advance(hunt, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    expect(hunt.ctx.status(1, 'lynx:survival')!.stats!.AGGRO ?? 0).toBe(0);

    // E4 + E6.
    const e6 = createSimulation({ team: [{ characterId: '1110', technique: false, eidolon: 6 }, { characterId: '1107', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    const lmax6 = e6.ctx.stats(0).HP!;
    highEnemies(e6, [e6e]);
    e6.st.units[1].av = 1e9;
    e6.st.units[0].av = 0;
    advance(e6, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    const sv6 = e6.ctx.status(1, 'lynx:survival')!;
    // E6 includes E3 (Skill +2 → Lv12): base 8% + 222.5, plus E6 +6%.
    expect(sv6.stats!.HP_C).toBeCloseTo(lmax6 * 0.08 + 222.5 + lmax6 * 0.06, 2);
    expect(sv6.stats!.RES).toBeCloseTo(0.3, 6);
    const e4 = e6.ctx.status(1, 'lynx:e4')!;
    expect(e4).toBeTruthy();
    expect(e4.stats!.ATK_C).toBeCloseTo(lmax6 * 0.03, 2);
    expect(e4.remaining).toBe(1);

    const basic = createSimulation({ team: [{ characterId: '1110', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const be = enemyIndices(basic)[0];
    const lmaxB = basic.ctx.stats(0).HP!;
    highEnemies(basic, [be]);
    basic.st.units[0].av = 0;
    advance(basic, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [be] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(basic, '冰攀前齒技術')[0], 'base')).toBeCloseTo(lmaxB * 0.5, 2);
  });

  it('skill heals and applies HoT (2+1 turns; extra when holding Survival Response); HoT ticks at turn start; ultimate cleanses 1 debuff and heals all allies; technique grants 2-turn HoT at battle start', () => {
    const b = createSimulation({ team: [{ characterId: '1110', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const lmax = b.ctx.stats(0).HP!;
    const seelMax0 = b.ctx.stats(1).HP!;
    b.st.units[1].hp = 10;
    b.ctx.touch(1);
    highEnemies(b, [e]);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    const sv = b.ctx.status(1, 'lynx:survival')!;
    const hpC = sv.stats!.HP_C!;
    const heal = lmax * 0.12 + 320;
    expect(b.ctx.stats(1).HP! - seelMax0).toBeCloseTo(hpC, 2);
    expect(b.st.units[1].hp).toBeCloseTo(Math.min(seelMax0 + hpC, 10 + hpC + heal), 1);
    const hot = b.ctx.status(1, 'lynx:hot')!;
    expect(hot).toBeTruthy();
    expect(hot.remaining).toBe(3);
    // Force a low HP so the next turn-start HoT is observable.
    b.st.units[1].hp = 100;
    b.ctx.touch(1);
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    const hotAmount = lmax * 0.036 + 96 + lmax * 0.045 + 120;
    expect(b.st.units[1].hp).toBeCloseTo(100 + hotAmount, 1);

    const u = createSimulation({ team: [{ characterId: '1110', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ue = enemyIndices(u)[0];
    const lmaxU = u.ctx.stats(0).HP!;
    highEnemies(u, [ue]);
    for (const i of [0, 1]) {
      u.ctx.apply(i, { id: 'test:deb', name: '測試負面', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, ue);
      u.st.units[i].hp = 1;
      u.ctx.touch(i);
    }
    u.st.units[0].energy = 100;
    advance(u, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [ue] }) });
    const ultHeal = lmaxU * 0.135 + 360;
    for (const i of [0, 1]) {
      expect(u.ctx.status(i, 'test:deb')).toBeUndefined();
      const max = u.ctx.stats(i).HP!;
      expect(u.st.units[i].hp).toBeCloseTo(Math.min(max, 1 + ultHeal), 1);
      expect(u.ctx.status(i, 'lynx:hot')!.remaining).toBe(3);
    }

    const tech = createSimulation({ team: [{ characterId: '1110', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    for (const i of [0, 1]) {
      const th = tech.ctx.status(i, 'lynx:hot')!;
      expect(th).toBeTruthy();
      expect(th.remaining).toBe(2);
    }
  });

  it('A2 restores 2 Energy when a Survival Response holder is attacked; A4 gives 35% control resistance; E1 adds +20% healing on targets ≤50% HP; E2 grants the Survival Response target one debuff resist', () => {
    const b = createSimulation({ team: [{ characterId: '1110', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    highEnemies(b, [e]);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    b.st.units[0].energy = 0;
    b.ctx.hit(e, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 });
    expect(b.st.units[0].energy).toBeCloseTo(2, 3);

    forceRandom(b, 0.1);
    b.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, e);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    forceRandom(b, 0.8);
    b.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, e);
    expect(b.ctx.status(0, 'test:stun')).toBeTruthy();

    // E1: heal at ≤50% HP gets +20%.
    const e1 = createSimulation({ team: [{ characterId: '1110', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e1e = enemyIndices(e1)[0];
    const lmax = e1.ctx.stats(0).HP!;
    e1.st.units[1].hp = 1;
    e1.ctx.touch(1);
    highEnemies(e1, [e1e]);
    e1.st.units[1].av = 1e9;
    e1.st.units[0].av = 0;
    advance(e1, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    const hpC = e1.ctx.status(1, 'lynx:survival')!.stats!.HP_C!;
    const heal = (lmax * 0.12 + 320) * 1.2;
    const max1 = e1.ctx.stats(1).HP!;
    expect(e1.st.units[1].hp).toBeCloseTo(Math.min(max1, 1 + hpC + heal), 1);

    // E2: one debuff resist per Survival Response application.
    const e2 = createSimulation({ team: [{ characterId: '1110', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e2e = enemyIndices(e2)[0];
    highEnemies(e2, [e2e]);
    e2.st.units[1].av = 1e9;
    e2.st.units[0].av = 0;
    advance(e2, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    forceRandom(e2, 0.1);
    e2.ctx.apply(1, { id: 'test:deb', name: '測試負面', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, e2e);
    expect(e2.ctx.status(1, 'test:deb')).toBeUndefined();
    e2.ctx.apply(1, { id: 'test:deb', name: '測試負面', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, e2e);
    expect(e2.ctx.status(1, 'test:deb')).toBeTruthy();
  });
});

describe('Luka kit (Bleed, 鬥志, enhanced basic, E1–E6)', () => {
  it('basic 100% ATK; skill 120% ATK and 100% base chance Bleed (3 turns, 24% target max HP capped at 338% ATK); talent starts at 1 鬥志 and grants +1 after basic/skill with A4 +3 Energy per stack; Bleed ticks for 24% target max HP or the ATK cap', () => {
    const lowHp = enemyDef('501211002', { hpMult: 1, unitHp: 5000 });
    const b = createSimulation({ team: [{ characterId: '1111', technique: false }], enemies: [lowHp] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(1);
    highEnemies(b, [e]);
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '直衝拳')[0], 'base')).toBeCloseTo(atk * 1.0, 2);
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(2);
    // Basic 20 + A4 3 = 23.
    expect(b.st.units[0].energy).toBeCloseTo(23, 3);

    const s = createSimulation({ team: [{ characterId: '1111', technique: false }], enemies: [lowHp] }, { log: true, startEnergyRatio: 0 });
    const se = enemyIndices(s)[0];
    const satk = s.ctx.stats(0).ATK!;
    highEnemies(s, [se]);
    forceRandom(s, 0);
    s.st.units[0].av = 0;
    advance(s, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [se] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(s, '裂傷拳')[0], 'base')).toBeCloseTo(satk * 1.2, 2);
    const bleed = s.ctx.status(se, 'luka:bleed')!;
    expect(bleed).toBeTruthy();
    expect(bleed.remaining).toBe(3);
    expect(bleed.dot!.targetMaxHpRatio).toBeCloseTo(0.24, 6);
    expect(bleed.dot!.atkCapRatio).toBeCloseTo(3.38, 6);
    expect(s.ctx.status(0, 'luka:spirit')!.stacks).toBe(2);
    expect(s.st.units[0].energy).toBeCloseTo(33, 3);
    // Enemy turn start: Bleed ticks for min(5000×24% = 1200, ATK×338%).
    s.st.units[0].av = 1e9;
    s.st.units[se].av = 0;
    advance(s, basicDriver(() => ({ ability: 'basic', targets: [] })));
    const tick = hitsNamed(s, '裂傷')[0];
    expect(tick).toBeTruthy();
    expect(num(tick, 'base')).toBeCloseTo(Math.min(5000 * 0.24, satk * 3.38), 2);

    // High-HP enemy: ATK cap applies.
    const high = createSimulation({ team: [{ characterId: '1111', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const he = enemyIndices(high)[0];
    const hatk = high.ctx.stats(0).ATK!;
    highEnemies(high, [he]);
    forceRandom(high, 0);
    high.st.units[0].av = 0;
    advance(high, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [he] } : { ability: 'basic', targets: [] })));
    high.st.units[0].av = 1e9;
    high.st.units[he].av = 0;
    advance(high, basicDriver(() => ({ ability: 'basic', targets: [] })));
    expect(num(hitsNamed(high, '裂傷')[0], 'base')).toBeCloseTo(hatk * 3.38, 2);
  });

  it('enhanced basic 直衝碎天拳: at ≥2 鬥志 consumes 2, deals 3×20% + 1×80% (Lv6) with 20 Toughness, A6 gives each 直衝拳 segment a 50% fixed chance for an extra segment, and it detonates Bleed for 85% (Lv10); E6 adds 8% per 直衝拳 segment', () => {
    const lowHp = enemyDef('501211002', { hpMult: 1, unitHp: 5000 });
    const b = createSimulation({ team: [{ characterId: '1111', technique: false }], enemies: [lowHp] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(2);
    b.st.units[0].energy = 0;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    // A6 at forced random 0: all three 直衝拳 segments spawn an extra hit.
    const smalls = hitsNamed(b, '直衝碎天拳·直衝拳');
    const extras = hitsNamed(b, '直衝碎天拳·追加直衝拳');
    const large = hitsNamed(b, '直衝碎天拳·碎天拳')[0];
    expect(smalls.length).toBe(3);
    expect(extras.length).toBe(3);
    expect(num(large, 'base')).toBeCloseTo(atk * 0.8, 2);
    for (const h of [...smalls, ...extras]) expect(num(h, 'base')).toBeCloseTo(atk * 0.2, 2);
    // Main Bleed detonation 85% of Bleed damage (E0 has no E6 extras).
    const det = hitsNamed(b, '裂傷·引爆');
    expect(det.length).toBe(1);
    expect(num(det[0], 'base')).toBeCloseTo(Math.min(5000 * 0.24, atk * 3.38) * 0.85, 2);
    // 2 consumed, 1 regained after basic.
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(1);
    expect(b.st.units[0].energy).toBeCloseTo(23, 3);

    // E6: talent Lv12 (88.4%) main detonation + 8% per 直衝拳 segment (6 segments at forced 0).
    const e6 = createSimulation({ team: [{ characterId: '1111', technique: false, eidolon: 6 }], enemies: [lowHp] }, { log: true, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    const e6atk = e6.ctx.stats(0).ATK!;
    highEnemies(e6, [e6e]);
    forceRandom(e6, 0);
    e6.st.units[0].av = 0;
    advance(e6, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e6e] } : { ability: 'basic', targets: [] })));
    e6.st.units[0].av = 0;
    e6.st.log.length = 0;
    advance(e6, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e6e] } : { ability: 'basic', targets: [] })));
    const small6 = hitsNamed(e6, '直衝碎天拳·直衝拳');
    const extra6 = hitsNamed(e6, '直衝碎天拳·追加直衝拳');
    const large6 = hitsNamed(e6, '直衝碎天拳·碎天拳')[0];
    // E5 gives +1 Basic level: Lv7 basic = 110% -> small 22%, large 88%.
    // Enhanced basic consumed both 鬥志 before hitting, so E4's +5% ATK per stack is 0 at hit time.
    const hitAtk = e6.defs[0].base.ATK * 1.28;
    expect(num(large6, 'base')).toBeCloseTo(hitAtk * 1.1 * 0.8, 2);
    for (const h of [...small6, ...extra6]) expect(num(h, 'base')).toBeCloseTo(hitAtk * 1.1 * 0.2, 2);
    const det6 = hitsNamed(e6, '裂傷·引爆');
    expect(det6.length).toBe(7); // 1 main + 6 extra 8%
    const bbase = Math.min(5000 * 0.24, e6atk * 3.887);
    expect(num(det6[0], 'base')).toBeCloseTo(bbase * 0.884, 1);
    for (const d of det6.slice(1)) expect(num(d, 'base')).toBeCloseTo(bbase * 0.08, 1);
  });

  it('ultimate: gains 2 鬥志 (+3 Energy each via A4), applies 100% base chance VULN +20% 3 turns before 330% ATK damage; E1 gives +15% DMG for 2 turns when Luka acts on a Bleeding target; E2 grants +1 鬥志 when skill hits a Physical-Weak target; E4 gives +5% ATK per stack', () => {
    const b = createSimulation({ team: [{ characterId: '1111', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(3);
    const vuln = b.ctx.status(e, 'luka:vuln')!;
    expect(vuln).toBeTruthy();
    expect(vuln.stats!.VULN).toBeCloseTo(0.2, 6);
    expect(vuln.remaining).toBe(3);
    const hit = hitsNamed(b, '制勝一擊')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 3.3, 2);
    expect(num(hit, 'vuln')).toBeCloseTo(0.2, 6);
    // Ultimate 5 + A4 6 = 11.
    expect(b.st.units[0].energy).toBeCloseTo(11, 3);

    // E1: +15% DMG vs Bleeding target.
    const e1 = createSimulation({ team: [{ characterId: '1111', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e1e = enemyIndices(e1)[0];
    highEnemies(e1, [e1e]);
    e1.ctx.apply(e1e, { id: 'luka:bleed', name: '裂傷', kind: 'dot', turns: 3, dot: { element: 'Physical', name: '裂傷', targetMaxHpRatio: 0.24, atkCapRatio: 3.38 } }, 0);
    e1.st.units[0].av = 0;
    advance(e1, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e1e] } : { ability: 'basic', targets: [] })));
    const e1Status = e1.ctx.status(0, 'luka:e1')!;
    expect(e1Status).toBeTruthy();
    expect(e1Status.stats!.DMG_P).toBeCloseTo(0.15, 6);
    expect(num(hitsNamed(e1, '直衝拳')[0], 'dmgBoost')).toBeCloseTo(0.15, 6);

    // E2: Physical-Weak skill target gives an extra stack.
    const e2 = createSimulation({ team: [{ characterId: '1111', technique: false, eidolon: 2 }], enemies: [enemyDef('100202002')] }, { log: false, startEnergyRatio: 0 });
    const e2e = enemyIndices(e2)[0];
    highEnemies(e2, [e2e]);
    forceRandom(e2, 0);
    e2.st.units[0].av = 0;
    advance(e2, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e2e] } : { ability: 'basic', targets: [] })));
    expect(e2.ctx.status(0, 'luka:spirit')!.stacks).toBe(3);

    // E4: +5% ATK per stack.
    const e4 = createSimulation({ team: [{ characterId: '1111', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e4e = enemyIndices(e4)[0];
    const baseAtk = e4.defs[0].base.ATK;
    const a0 = e4.ctx.stats(0).ATK!;
    highEnemies(e4, [e4e]);
    e4.st.units[0].av = 0;
    advance(e4, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e4e] } : { ability: 'basic', targets: [] })));
    expect(e4.ctx.status(0, 'luka:spirit')!.stacks).toBe(2);
    expect(e4.ctx.stats(0).ATK! - a0).toBeCloseTo(0.05 * baseAtk, 2);
  });

  it('technique: hits a random enemy for 50% ATK, 100% base chance applies the Skill Bleed, and grants 1 extra 鬥志', () => {
    const b = createSimulation({ team: [{ characterId: '1111', technique: true, relics: relicEhr(1.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    const techHits = hitsNamed(b, '攻擊');
    expect(techHits.length).toBe(1);
    expect(num(techHits[0], 'base')).toBeCloseTo(atk * 0.5, 2);
    expect(b.ctx.status(e, 'luka:bleed')).toBeTruthy();
    expect(b.ctx.status(0, 'luka:spirit')!.stacks).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(3, 3);
  });
});

describe('Hanya kit (承負 Burden, talent 罰惡, SP recovery, ult, E1–E6)', () => {
  it('skill: 240% Physical + Burden on the newest target; ally Basic/Skill/Ult on Burden target grants +30% DMG talent for 2 turns and counts; every 2 counts restores 1 SP, restores 2 Energy to Hanya (A6) and +10% ATK to the trigger ally (A2); after 2 SP recoveries Burden is removed', () => {
    const b = createSimulation({ team: [{ characterId: '1215', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '生滅繫縛')[0], 'base')).toBeCloseTo(atk * 2.4, 2);
    expect(b.ctx.status(e, 'hanya:burden')).toBeTruthy();
    const state = b.st.units[0].mods[0] as { burdenTarget: number; burdenHits: number; burdenTriggers: number };
    expect(state.burdenTarget).toBe(e);
    expect(b.st.sp).toBe(2);

    // Seele attack #1: talent applies before damage, hits count 1; no SP yet.
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(state.burdenHits).toBe(1);
    const talent = b.ctx.status(1, 'hanya:talent')!;
    expect(talent).toBeTruthy();
    expect(talent.stats!.DMG_P).toBeCloseTo(0.3, 6);
    expect(b.ctx.status(1, 'hanya:a2')).toBeUndefined();

    // Attack #2: triggers first SP recovery (+1 SP), Hanya +2 Energy, Seele +10% ATK.
    b.st.sp = 0;
    b.st.units[0].energy = 0;
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(state.burdenHits).toBe(0);
    expect(state.burdenTriggers).toBe(1);
    // Burden +1 SP then Seele basic +1 SP = 2.
    expect(b.st.sp).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(2, 3);
    const a2 = b.ctx.status(1, 'hanya:a2')!;
    expect(a2).toBeTruthy();
    expect(a2.stats!.ATK_P).toBeCloseTo(0.1, 6);
    expect(b.ctx.status(e, 'hanya:burden')).toBeTruthy();

    // Attack #3 then #4: second SP recovery removes Burden.
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(state.burdenHits).toBe(1);
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(b.ctx.status(e, 'hanya:burden')).toBeUndefined();
    expect(state.burdenTarget).toBe(-1);
    expect(state.burdenTriggers).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(4, 3);

    // E2: Skill gives Hanya +20% SPD for 1 turn.
    const e2 = createSimulation({ team: [{ characterId: '1215', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e2e = enemyIndices(e2)[0];
    highEnemies(e2, [e2e]);
    e2.st.units[0].av = 0;
    advance(e2, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e2e] } : { ability: 'basic', targets: [] })));
    const spd = e2.ctx.status(0, 'hanya:e2')!;
    expect(spd).toBeTruthy();
    expect(spd.stats!.SPD_P).toBeCloseTo(0.2, 6);
    expect(spd.remaining).toBe(1);
  });

  it('ultimate: target ally ATK +60% and SPD equal to 20% of Hanya SPD for 2 turns (E4: 3 turns); E1 advances Hanya 15% when an ally carrying the ult buff defeats an enemy (once per turn)', () => {
    const b = createSimulation({ team: [{ characterId: '1215', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const hanyaSpd = b.ctx.stats(0).SPD!;
    highEnemies(b, [e]);
    b.st.units[0].energy = 140;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const buff = b.ctx.status(1, 'hanya:ult')!;
    expect(buff).toBeTruthy();
    expect(buff.stats!.ATK_P).toBeCloseTo(0.6, 6);
    expect(buff.stats!.SPD_C).toBeCloseTo(hanyaSpd * 0.2, 2);
    expect(buff.remaining).toBe(2);

    const e4 = createSimulation({ team: [{ characterId: '1215', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e4e = enemyIndices(e4)[0];
    highEnemies(e4, [e4e]);
    e4.st.units[0].energy = 140;
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [e4e] }) });
    expect(e4.ctx.status(1, 'hanya:ult')!.remaining).toBe(3);

    const e1 = createSimulation({ team: [{ characterId: '1215', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const [x0, x1] = enemyIndices(e1);
    highEnemies(e1, [x0, x1]);
    e1.ctx.apply(1, { id: 'hanya:ult', name: '十王敕令，遍土遵行', kind: 'buff', stats: { ATK_P: 0.6, SPD_C: 20 }, turns: 2 }, 0);
    e1.st.units[0].av = 100;
    const spd = e1.ctx.stats(0).SPD!;
    e1.st.units[x0].hp = 1;
    e1.st.units[x1].hp = 1;
    e1.ctx.hit(1, x0, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    const expected = 100 - 0.15 * (10000 / spd);
    expect(e1.st.units[0].av).toBeCloseTo(expected, 2);
    // Second kill in the same Hanya turn does not advance again.
    e1.ctx.hit(1, x1, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    expect(e1.st.units[0].av).toBeCloseTo(expected, 2);
  });

  it('A4 幽府: defeating a Burden holder when it has triggered ≤1 SP recovery restores 1 extra SP; E6 raises the talent DMG bonus by +10%; technique applies Burden to a random enemy', () => {
    const b = createSimulation({ team: [{ characterId: '1215', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    highEnemies(b, [e]);
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(b.ctx.status(e, 'hanya:burden')).toBeTruthy();
    b.st.units[e].hp = 1;
    b.st.sp = 0;
    b.ctx.hit(0, e, { element: 'Physical', kind: 'basic', baseOverride: 1e9 });
    expect(b.st.units[e].alive).toBe(false);
    expect(b.st.sp).toBe(1);

    const e6 = createSimulation({ team: [{ characterId: '1215', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    highEnemies(e6, [e6e]);
    e6.st.units[1].av = 1e9;
    e6.st.units[0].av = 0;
    advance(e6, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e6e] } : { ability: 'basic', targets: [] })));
    e6.st.units[0].av = 1e9;
    e6.st.units[1].av = 0;
    advance(e6, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e6e] : [] })));
    // Talent Lv12 (E5 +2) = 33%, E6 +10% = 43%.
    expect(e6.ctx.status(1, 'hanya:talent')!.stats!.DMG_P).toBeCloseTo(0.43, 6);

    const tech = createSimulation({ team: [{ characterId: '1215', technique: true }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const te = enemyIndices(tech)[0];
    expect(tech.ctx.status(te, 'hanya:burden')).toBeTruthy();
    expect((tech.st.units[0].mods[0] as { burdenTarget: number }).burdenTarget).toBe(te);
  });
});
