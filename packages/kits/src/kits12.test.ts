import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const relicEhr = (value: number) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && (e.data as Record<string, unknown> | undefined)?.name === name);
const basicDriver = (action: (b: Parameters<Driver['action']>[0], u: number) => { ability: string; targets: number[] }): Driver => ({
  ults: () => [],
  action,
});
const ultDriver = (unit: number, target = 0): Driver => ({
  ults: () => [{ unit, ability: 'ult', targets: [target] }],
  action: (b, u) => ({ ability: 'basic', targets: b.ctx.enemiesOf(u).slice(0, 1) }),
});
const forceRandom = (b: { ctx: { random: () => number } }, value: number): void => {
  (b.ctx as { random: () => number }).random = () => value;
};
const enemyIndices = (b: { defs: { side: string }[] }): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
const highEnemies = (b: { st: { units: { av: number }[] } }, list: number[]): void => {
  for (const e of list) b.st.units[e].av = 1e9;
};

describe('Yanqing kit (智劍連心, freeze follow-up, CRIT speed, E1–E6)', () => {
  it('skill: 220% ATK Ice and 智劍連心 (+20% CR, +30% CD, +20% RES, E2 +10% ERR); taking damage removes it; E4 gives +12% Ice RES PEN at ≥80% HP', () => {
    const b = createSimulation({ team: [{ characterId: '1209', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    const r = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('action');
    expect(num(hitsNamed(b, '遙擊三尺水')[0], 'base')).toBeCloseTo(atk * 2.2, 2);
    const buff = b.ctx.status(0, 'yq:soulsteel')!;
    expect(buff.stats!.CR).toBeCloseTo(0.2, 6);
    expect(buff.stats!.CD).toBeCloseTo(0.3, 6);
    expect(buff.stats!.RES).toBeCloseTo(0.2, 6);
    expect(buff.stats!.ERR).toBeCloseTo(0.1, 6);
    expect(buff.remaining).toBe(1);
    // Taking damage removes 智劍連心.
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 100 });
    expect(b.ctx.status(0, 'yq:soulsteel')).toBeUndefined();

    const e4 = createSimulation({ team: [{ characterId: '1209', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    expect(e4.ctx.stats(0).Ice_RES_PEN).toBeCloseTo(0.12, 6);
    e4.st.units[0].hp = 0.5 * e4.st.units[0].maxHp;
    e4.ctx.touch(0);
    expect(e4.ctx.stats(0).Ice_RES_PEN ?? 0).toBe(0);
  });

  it('ultimate: applies +60% CR and, while 智劍連心 is active, +50% CD before dealing 350% ATK Ice (Lv10)', () => {
    const b = createSimulation({ team: [{ characterId: '1209', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    const r = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('action');
    b.st.units[0].energy = 140;
    const r2 = advance(b, ultDriver(0, e));
    expect(r2.kind).toBe('ult');
    const buff = b.ctx.status(0, 'yq:ult')!;
    expect(buff.stats!.CR).toBeCloseTo(0.6, 6);
    expect(buff.stats!.CD).toBeCloseTo(0.5, 6);
    const hit = hitsNamed(b, '快雨燕相逐')[0];
    expect(hit).toBeTruthy();
    expect(num(hit, 'base')).toBeCloseTo(atk * 3.5, 2);
    expect(num(hit, 'critRate')).toBeCloseTo(0.05 + 0.2 + 0.6, 6);
    expect(num(hit, 'critDmg')).toBeCloseTo(0.5 + 0.3 + 0.5, 6);

    // Without 智劍連心 the ultimate's buff is only +60% CR (no extra CD).
    const b2 = createSimulation({ team: [{ characterId: '1209', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e2 = enemyIndices(b2)[0];
    b2.st.units[0].energy = 140;
    advance(b2, ultDriver(0, e2));
    expect(b2.ctx.status(0, 'yq:ult')!.stats!.CD ?? 0).toBe(0);
    const hit2 = hitsNamed(b2, '快雨燕相逐')[0];
    expect(num(hit2, 'critRate')).toBeCloseTo(0.65, 6);
    expect(num(hit2, 'critDmg')).toBeCloseTo(0.5, 6);
  });

  it('talent: 60% fixed chance follow-up (50% ATK, toughness 10) and 65% base chance Freeze (1 turn, 50% ATK Ice DoT); A2 頒冰 30% vs Ice-Weak; E1 素刃 60% vs Frozen', () => {
    const b = createSimulation({ team: [{ characterId: '1209', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] }) });
    const fua = hitsNamed(b, '呼劍如影')[0];
    expect(fua).toBeTruthy();
    expect(num(fua, 'base')).toBeCloseTo(atk * 0.5, 2);
    const freeze = b.ctx.status(e, 'yq:freeze')!;
    expect(freeze).toBeTruthy();
    expect(freeze.control).toBe('frozen');
    expect(freeze.remaining).toBe(1);
    expect(freeze.dot!.element).toBe('Ice');
    expect(freeze.dot!.scaling!.ATK).toBeCloseTo(0.5, 6);
    // Basic 20 + follow-up 10 Energy.
    expect(b.st.units[0].energy).toBeCloseTo(30, 3);

    // E1: attacking the Frozen target adds 60% ATK Ice.
    forceRandom(b, 1);
    b.st.units[0].av = 0;
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] }) });
    const e1 = hitsNamed(b, '素刃');
    expect(e1.length).toBe(1);
    expect(num(e1[0], 'base')).toBeCloseTo(atk * 0.6, 2);

    // A2 頒冰 against an Ice-Weak enemy.
    const iceWeak = createSimulation({ team: [{ characterId: '1209', technique: false }], enemies: [enemyDef('1002020')] }, { log: true, startEnergyRatio: 0 });
    const ew = enemyIndices(iceWeak)[0];
    forceRandom(iceWeak, 1);
    highEnemies(iceWeak, [ew]);
    iceWeak.st.units[0].av = 0;
    advance(iceWeak, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [ew] } : { ability: 'basic', targets: [] }) });
    const a2 = hitsNamed(iceWeak, '頒冰');
    expect(a2.length).toBe(1);
    expect(num(a2[0], 'base')).toBeCloseTo(iceWeak.ctx.stats(0).ATK! * 0.3, 2);
  });

  it('A6 輕呂: CRIT triggers +10% SPD for 2 turns (expectation mode rolls at CRIT Rate); E6 extends 智劍連心 / ult buff on kill; technique +30% DMG vs ≥50% HP enemies', () => {
    const b = createSimulation({ team: [{ characterId: '1209', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    expect(b.ctx.critMode).toBe('expectation');
    highEnemies(b, [e]);
    b.ctx.apply(0, { id: 'test:cr', name: '測試暴擊', kind: 'buff', stats: { CR: 1 } }, 0);
    forceRandom(b, 0);
    b.st.units[0].av = 0;
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] }) });
    const fast = b.ctx.status(0, 'yq:fast')!;
    expect(fast).toBeTruthy();
    expect(fast.stats!.SPD_P).toBeCloseTo(0.1, 6);
    expect(fast.remaining).toBe(1);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(109 * 1.1, 3);

    // E6: killing an enemy while holding 智劍連心 or the ultimate buff extends both by 1 turn.
    const e6 = createSimulation({ team: [{ characterId: '1209', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    e6.ctx.apply(0, { id: 'yq:soulsteel', name: '智劍連心', kind: 'buff', turns: 1 }, 0);
    e6.ctx.apply(0, { id: 'yq:ult', name: '快雨燕相逐', kind: 'buff', turns: 1 }, 0);
    e6.st.units[e6e].hp = 1;
    e6.ctx.hit(0, e6e, { element: 'Ice', kind: 'skill', baseOverride: 1e9 });
    expect(e6.st.units[e6e].alive).toBe(false);
    expect(e6.ctx.status(0, 'yq:soulsteel')!.remaining).toBe(2);
    expect(e6.ctx.status(0, 'yq:ult')!.remaining).toBe(2);

    // Technique: +30% DMG against enemies at ≥50% HP.
    const withTech = createSimulation({ team: [{ characterId: '1209', technique: true }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const withoutTech = createSimulation({ team: [{ characterId: '1209', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    for (const bb of [withTech, withoutTech]) {
      const ee = enemyIndices(bb)[0];
      highEnemies(bb, [ee]);
      forceRandom(bb, 1);
      bb.st.units[0].av = 0;
      advance(bb, { ults: () => [], action: (_b, u) => (u === 0 ? { ability: 'basic', targets: [ee] } : { ability: 'basic', targets: [] }) });
    }
    const dTech = num(hitsNamed(withTech, '霜鋒點寒芒')[0], 'dmgBoost');
    const dNo = num(hitsNamed(withoutTech, '霜鋒點寒芒')[0], 'dmgBoost');
    expect(dTech - dNo).toBeCloseTo(0.3, 6);
    const ew = enemyIndices(withTech)[0];
    withTech.st.units[ew].hp = 0.4 * withTech.st.units[ew].maxHp;
    withTech.st.units[0].av = 0;
    advance(withTech, { ults: () => [], action: (_b, u) => (u === 0 ? { ability: 'basic', targets: [ew] } : { ability: 'basic', targets: [] }) });
    const low = hitsNamed(withTech, '霜鋒點寒芒')[1];
    expect(num(low, 'dmgBoost')).toBeCloseTo(dNo, 6);
  });
});

describe('Gepard kit (shields, freeze/E2, self-revival, DEF→ATK, E1–E6)', () => {
  it('skill: 200% ATK Ice, 65% base Freeze chance (E1 +35%) with 60% ATK Ice DoT; E2 slows the target by 20% for 1 turn when it expires', () => {
    const b = createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: 0 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(num(hitsNamed(b, '震懾之擊')[0], 'base')).toBeCloseTo(atk * 2.0, 2);
    const frozen = b.ctx.status(e, 'gepard:freeze')!;
    expect(frozen).toBeTruthy();
    expect(frozen.control).toBe('frozen');
    expect(frozen.remaining).toBe(1);
    expect(frozen.dot!.scaling!.ATK).toBeCloseTo(0.6, 6);

    // E1 raises the Freeze base chance: at enemy RES 20%, E0 has 52% and E1 has 80%.
    for (const [g, expectFreeze] of [[0, false], [1, true]] as const) {
      const b2 = createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: g }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
      const e2 = enemyIndices(b2)[0];
      b2.defs[e2].enemy!.effectRes = 0.2;
      highEnemies(b2, [e2]);
      forceRandom(b2, 0.7);
      advance(b2, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e2] } : { ability: 'basic', targets: [] }) });
      expect(b2.ctx.status(e2, 'gepard:freeze') !== undefined).toBe(expectFreeze);
    }

    // E2: on the frozen target's turn, Freeze ticks its DoT, the turn is skipped, and then 餘寒 slows it.
    const b3 = createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e3 = enemyIndices(b3)[0];
    highEnemies(b3, [e3]);
    forceRandom(b3, 0);
    advance(b3, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e3] } : { ability: 'basic', targets: [] }) });
    expect(b3.ctx.status(e3, 'gepard:freeze')).toBeTruthy();
    b3.st.units[0].av = 1e9;
    b3.st.units[e3].av = 0;
    const skipped = advance(b3, basicDriver(() => ({ ability: 'basic', targets: [] })));
    expect(skipped.kind).toBe('skip');
    expect(b3.ctx.status(e3, 'gepard:freeze')).toBeUndefined();
    const slow = b3.ctx.status(e3, 'gepard:e2')!;
    expect(slow).toBeTruthy();
    expect(slow.stats!.SPD_P).toBeCloseTo(-0.2, 6);
    expect(slow.remaining).toBe(1);
  });

  it('ultimate grants all allies a shield of 45% DEF + 600 for 3 turns (Lv10; E3 Lv12 48% + 667.5), replacing rather than stacking; technique shield 24% DEF + 150 for 2 turns', () => {
    const b = createSimulation(
      { team: [{ characterId: '1104', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true, startEnergyRatio: 0 },
    );
    const def = b.ctx.stats(0).DEF!;
    b.st.units[0].energy = 100;
    const r = advance(b, ultDriver(0));
    expect(r.kind).toBe('ult');
    for (const i of [0, 1]) {
      const sh = b.ctx.status(i, 'gepard:shield')!;
      expect(sh).toBeTruthy();
      expect(sh.shield).toBeCloseTo(def * 0.45 + 600, 2);
      expect(sh.remaining).toBe(3);
    }
    b.st.units[0].energy = 100;
    advance(b, ultDriver(0));
    expect(b.st.units[0].statuses.filter((s) => s.id === 'gepard:shield').length).toBe(1);
    expect(b.st.units[0].statuses.find((s) => s.id === 'gepard:shield')!.shield).toBeCloseTo(def * 0.45 + 600, 2);

    const e3 = createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: 3 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const def3 = e3.ctx.stats(0).DEF!;
    e3.st.units[0].energy = 100;
    advance(e3, ultDriver(0));
    expect(e3.ctx.status(0, 'gepard:shield')!.shield).toBeCloseTo(def3 * 0.48 + 667.5, 2);

    const tech = createSimulation({ team: [{ characterId: '1104', technique: true }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const defT = tech.ctx.stats(0).DEF!;
    const shT = tech.ctx.status(0, 'gepard:shield')!;
    expect(shT).toBeTruthy();
    expect(shT.shield).toBeCloseTo(defT * 0.24 + 150, 2);
    expect(shT.remaining).toBe(2);
  });

  it('talent 不屈之身: prevents defeat once, heals 50% max HP (Lv10) and A4 restores Energy to 100%; E6 heals an extra 50% and grants immediate action; a second lethal hit defeats him', () => {
    const b = createSimulation({ team: [{ characterId: '1104', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const maxHp = b.st.units[0].maxHp;
    b.st.units[0].energy = 0;
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 10 * maxHp });
    expect(b.st.units[0].alive).toBe(true);
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * maxHp, 2);
    expect(b.st.units[0].energy).toBeCloseTo(100, 3);
    expect((b.st.units[0].mods[0] as { survived: boolean }).survived).toBe(true);
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 10 * maxHp });
    expect(b.st.units[0].alive).toBe(false);

    // E6 (includes E3: Lv12 talent heals 55% + E6 extra 50% → capped at max HP) and immediately acts.
    const e6 = createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ee = enemyIndices(e6)[0];
    const maxHp6 = e6.st.units[0].maxHp;
    e6.st.units[0].energy = 0;
    e6.ctx.hit(ee, 0, { element: 'Physical', kind: 'basic', baseOverride: 10 * maxHp6 });
    expect(e6.st.units[0].alive).toBe(true);
    expect(e6.st.units[0].hp).toBeCloseTo(maxHp6, 2);
    expect(e6.st.units[0].extraNext).toBe(true);
    expect(e6.st.units[0].av).toBe(0);
    expect(e6.st.units[0].energy).toBeCloseTo(100, 3);
  });

  it('A6 戰意: ATK +35% of current DEF at battle start and refreshed each own turn; E4 team aura grants all allies +20% Effect RES while Gepard is alive', () => {
    const b = createSimulation({ team: [{ characterId: '1104', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const first = b.ctx.status(0, 'gepard:war')!;
    expect(first).toBeTruthy();
    const def0 = b.ctx.stats(0).DEF!;
    expect(first.stats!.ATK_C).toBeCloseTo(def0 * 0.35, 4);
    expect(b.ctx.stats(0).ATK).toBeCloseTo(b.defs[0].base.ATK + def0 * 0.35, 3);

    b.ctx.apply(0, { id: 'test:def', name: '測試防禦', kind: 'buff', stats: { DEF_P: 0.5 }, turns: 3 }, 0);
    const def1 = b.ctx.stats(0).DEF!;
    expect(def1).toBeGreaterThan(def0);
    const e = enemyIndices(b)[0];
    highEnemies(b, [e]);
    b.st.units[0].av = 0;
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(b.ctx.status(0, 'gepard:war')!.stats!.ATK_C).toBeCloseTo(def1 * 0.35, 4);

    const sim = (g: number) => createSimulation({ team: [{ characterId: '1104', technique: false, eidolon: g }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const s3 = sim(3);
    const s4 = sim(4);
    expect((s4.ctx.stats(0).RES ?? 0) - (s3.ctx.stats(0).RES ?? 0)).toBeCloseTo(0.2, 6);
    expect((s4.ctx.stats(1).RES ?? 0) - (s3.ctx.stats(1).RES ?? 0)).toBeCloseTo(0.2, 6);
  });
});

describe('Guinaifen kit (Burn, 吞火, detonation, E1–E6)', () => {
  it('skill: 120% ATK main + 40% adjacent and 100% base chance Burn (218.21% ATK, 2 turns) on all targets; E1 Effect RES −10% (2 turns); A2 basic 80% base chance Burn; E2 +40% Burn multiplier when the target was already Burning', () => {
    const b = createSimulation({ team: [{ characterId: '1210', technique: false, eidolon: 1 }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const [e0, e1] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e0, e1]);
    forceRandom(b, 0);
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e0] } : { ability: 'basic', targets: [] }) });
    expect(num(hitsNamed(b, '迎面開門紅')[0], 'base')).toBeCloseTo(atk * 1.2, 2);
    expect(num(hitsNamed(b, '迎面開門紅·相鄰')[0], 'base')).toBeCloseTo(atk * 0.4, 2);
    for (const e of [e0, e1]) {
      const burn = b.ctx.status(e, 'gnf:burn')!;
      expect(burn).toBeTruthy();
      expect(burn.kind).toBe('dot');
      expect(burn.dot!.element).toBe('Fire');
      expect(burn.dot!.scaling!.ATK).toBeCloseTo(2.1821, 4);
      expect(burn.remaining).toBe(2);
      const e1s = b.ctx.status(e, 'gnf:e1')!;
      expect(e1s).toBeTruthy();
      expect(e1s.stats!.EFFECT_RES_DOWN).toBeCloseTo(0.1, 6);
      expect(e1s.remaining).toBe(2);
    }

    // A2 / E2 on a single target.
    const b2 = createSimulation({ team: [{ characterId: '1210', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b2)[0];
    highEnemies(b2, [e]);
    forceRandom(b2, 0);
    for (let turn = 0; turn < 3; turn++) {
      if (turn === 1) forceRandom(b2, 0.9); // 80% × (1 − 20% RES) = 64% → fails
      if (turn === 2) forceRandom(b2, 0);
      b2.st.units[0].av = 0;
      advance(b2, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] }) });
      if (turn === 0) expect(b2.ctx.status(e, 'gnf:burn')!.dot!.scaling!.ATK).toBeCloseTo(2.1821, 4);
      if (turn === 1) expect(b2.ctx.status(e, 'gnf:burn')!.dot!.scaling!.ATK).toBeCloseTo(2.1821, 4);
      if (turn === 2) expect(b2.ctx.status(e, 'gnf:burn')!.dot!.scaling!.ATK).toBeCloseTo(2.1821 * 1.4, 4);
    }
  });

  it('ultimate: 120% ATK AoE and detonates each target\'s Fire DoT for 92% of its damage (Lv10); detonation applies 吞火; A6 +20% DMG vs Burning', () => {
    const b = createSimulation({ team: [{ characterId: '1210', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].av = 0;
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] }) });
    // The Skill's own hit happened before Burn was applied: only Fire_DMG trace (+22.4%), no A6.
    expect(num(hitsNamed(b, '迎面開門紅')[0], 'dmgBoost')).toBeCloseTo(0.224, 6);
    // Restore SP/Energy state for the ultimate in the next window.
    b.st.units[0].energy = 120;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [enemyIndices(b)[0]] }) });
    expect(r.kind).toBe('ult');
    const ultHit = hitsNamed(b, '給您來段看家戲')[0];
    expect(num(ultHit, 'base')).toBeCloseTo(atk * 1.2, 2);
    expect(num(ultHit, 'dmgBoost')).toBeCloseTo(0.224 + 0.2, 6);
    const det = hitsNamed(b, '灼燒·引爆')[0];
    expect(det).toBeTruthy();
    expect(num(det, 'base')).toBeCloseTo(atk * 2.1821 * 0.92, 1);
    const swallow = b.ctx.status(e, 'gnf:swallow')!;
    expect(swallow).toBeTruthy();
    expect(swallow.stacks).toBe(1);
    expect(swallow.stats!.VULN).toBeCloseTo(0.07, 6);
  });

  it('talent/E4/A4: Burn damage gives 吞火 (7% VULN per stack, 3 turns, max 3; E6 max 4) and restores 2 Energy to Guinaifen; A4 advances 25% at battle start', () => {
    const fresh = createSimulation({ team: [{ characterId: '1210', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    expect(fresh.st.units[0].av).toBeCloseTo((10000 / 106) * 0.75, 3);

    const b = createSimulation({ team: [{ characterId: '1210', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    b.ctx.apply(e, { id: 'gnf:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 2.1821 } } }, 0);
    b.ctx.apply(e, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, 0);
    b.st.units[0].energy = 0;
    b.st.units[0].av = 1e9;
    b.st.units[e].av = 0;
    forceRandom(b, 0);
    const r = advance(b, basicDriver(() => ({ ability: 'basic', targets: [] })));
    expect(r.kind).toBe('skip');
    expect(b.st.units[0].energy).toBeCloseTo(2, 3);
    const sw = b.ctx.status(e, 'gnf:swallow')!;
    expect(sw).toBeTruthy();
    expect(sw.stacks).toBe(1);
    expect(sw.stats!.VULN).toBeCloseTo(0.07, 6);
    const tick = hitsNamed(b, '灼燒')[0];
    expect(num(tick, 'dmgBoost')).toBeCloseTo(0.224 + 0.2, 6);

    // Stacking and caps (E0 max 3, E6 max 4; E6's E5 raises talent VULN to 8.5%).
    const cap = createSimulation({ team: [{ characterId: '1210', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const ce = enemyIndices(cap)[0];
    forceRandom(cap, 0);
    for (let k = 0; k < 5; k++) cap.ctx.hit(0, ce, { element: 'Fire', kind: 'dot', baseOverride: 1 });
    expect(cap.ctx.status(ce, 'gnf:swallow')!.stacks).toBe(3);
    expect(cap.ctx.hit(0, ce, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.vuln).toBeCloseTo(0.21, 6);

    const cap6 = createSimulation({ team: [{ characterId: '1210', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const ce6 = enemyIndices(cap6)[0];
    forceRandom(cap6, 0);
    for (let k = 0; k < 6; k++) cap6.ctx.hit(0, ce6, { element: 'Fire', kind: 'dot', baseOverride: 1 });
    expect(cap6.ctx.status(ce6, 'gnf:swallow')!.stacks).toBe(4);
    expect(cap6.ctx.status(ce6, 'gnf:swallow')!.stats!.VULN).toBeCloseTo(0.076, 6);
  });

  it('technique: four 50% ATK Fire hits on random enemies, each with 100% base chance 吞火; first hit carries 20 Toughness', () => {
    const b = createSimulation({ team: [{ characterId: '1210', technique: true, relics: relicEhr(1.0) }], enemies: [enemyDef('1002020')] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    const hits = hitsNamed(b, '攻擊');
    expect(hits.length).toBe(4);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.5, 2);
    expect(b.ctx.unit(e).toughness).toBeLessThan(b.defs[e].enemy!.maxToughness);
    const sw = b.ctx.status(e, 'gnf:swallow')!;
    expect(sw).toBeTruthy();
    expect(sw.stacks).toBe(3); // 4 applications capped at 3 without E6
    expect(sw.remaining).toBe(3);
  });
});
