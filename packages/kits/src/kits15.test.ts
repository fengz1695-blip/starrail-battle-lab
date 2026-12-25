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

describe('Xueyi kit (惡報, 3-hit FUA, ult break damage, E1–E6)', () => {
  it('basic 100% ATK; skill 140% main + 70% adjacent (Toughness 20/10); Xueyi gains 1 惡報 per 10 Toughness reduced by her attacks; ally attack reducing Toughness grants 1 stack', () => {
    const b = createSimulation({ team: [{ characterId: '1214', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const [e0, e1, e2] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e0, e1, e2]);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e1] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '攝伏諸惡')[0], 'base')).toBeCloseTo(atk * 1.4, 2);
    const adj = hitsNamed(b, '攝伏諸惡·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) expect(num(h, 'base')).toBeCloseTo(atk * 0.7, 2);
    // 20 Toughness on main (2 stacks) + 10 on each adjacent (1 + 1) = 4 惡報.
    // A2 預兆機杼 adds +BE (37.3%) to all non-break damage; Quantum DMG trace adds 8%.
    expect(b.ctx.status(0, 'xueyi:karma')!.stacks).toBe(4);
    expect(num(hitsNamed(b, '攝伏諸惡')[0], 'dmgBoost')).toBeCloseTo(0.373 + 0.08, 6);
    const state = b.st.units[0].mods[0] as { karma: number };
    expect(state.karma).toBe(4);
    // Ally Seele hits the main target (10 remaining Toughness): +1 stack per ally attack.
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e1] : [] })));
    expect(state.karma).toBe(5);
    expect(b.ctx.status(0, 'xueyi:karma')!.stacks).toBe(5);

    const basic = createSimulation({ team: [{ characterId: '1214', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const be = enemyIndices(basic)[0];
    highEnemies(basic, [be]);
    basic.st.units[0].av = 0;
    advance(basic, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [be] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(basic, '破魔錐')[0], 'base')).toBeCloseTo(basic.ctx.stats(0).ATK! * 1.0, 2);
  });

  it('talent FUA: at 8 惡報 (6 with E6) consumes all and launches a 3-hit follow-up (90% ATK Lv10, first 10 + 5 + 5 Toughness), which cannot gain 惡報; A6 stores up to 6 overflow and restores it after the follow-up; E1 +40% FUA DMG; E2 ignores Weakness, heals 5% max HP and can trigger Quantum break', () => {
    const b = createSimulation({ team: [{ characterId: '1214', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    const state = b.st.units[0].mods[0] as { karma: number };
    state.karma = 7;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    const fua = hitsNamed(b, '十王聖斷·業報恆常');
    expect(fua.length).toBe(3);
    for (const h of fua) expect(num(h, 'base')).toBeCloseTo(atk * 0.9, 2);
    // Basic 20 + FUA 2 Energy (talent energy field).
    expect(b.st.units[0].energy).toBeCloseTo(22, 2);
    expect(b.ctx.status(0, 'xueyi:karma')).toBeUndefined();

    // A6 overflow: at 7 stacks, skill reducing 20 Toughness adds 2 → total 9, overflow 1 is regained after FUA.
    const ov = createSimulation({ team: [{ characterId: '1214', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const oe = enemyIndices(ov)[0];
    highEnemies(ov, [oe]);
    const ovState = ov.st.units[0].mods[0] as { karma: number; overflow: number };
    ovState.karma = 7;
    ov.st.units[0].av = 0;
    advance(ov, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [oe] } : { ability: 'basic', targets: [] })));
    expect(hitsNamed(ov, '十王聖斷·業報恆常').length).toBe(3);
    expect(ovState.karma).toBe(1);
    expect(ovState.overflow).toBe(0);
    expect(ov.ctx.status(0, 'xueyi:karma')!.stacks).toBe(1);

    // E1: FUA +40% DMG (dmgBoost includes A2 +37.3% BE).
    const e1 = createSimulation({ team: [{ characterId: '1214', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e1e = enemyIndices(e1)[0];
    highEnemies(e1, [e1e]);
    (e1.st.units[0].mods[0] as { karma: number }).karma = 7;
    e1.st.units[0].av = 0;
    advance(e1, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e1e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(e1, '十王聖斷·業報恆常')[0], 'dmgBoost')).toBeCloseTo(0.4 + 0.373 + 0.08, 6);

    // E2/E6: on a non-Quantum-Weak enemy, FUA still reduces Toughness (ignores Weakness), heals 5% max HP,
    // and triggers Quantum break when Toughness hits 0; with E6 the cap is 6.
    const e6 = createSimulation({ team: [{ characterId: '1214', technique: false, eidolon: 6 }], enemies: [enemyDef('1002020')] }, { log: true, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    highEnemies(e6, [e6e]);
    const e6State = e6.st.units[0].mods[0] as { karma: number };
    e6State.karma = 5;
    e6.st.units[e6e].toughness = 15;
    e6.st.units[0].hp = 0.5 * e6.st.units[0].maxHp;
    e6.ctx.touch(0);
    const hpBefore = e6.st.units[0].hp;
    e6.defs[0].kit.abilities.fua.use(e6.ctx, 0, []);
    expect(e6.st.units[0].hp).toBeCloseTo(Math.min(e6.st.units[0].maxHp, hpBefore + 0.05 * e6.st.units[0].maxHp), 1);
    expect(e6.st.units[e6e].broken).toBe(true);
    expect(hitsNamed(e6, '十王聖斷·業報恆常').length).toBe(3);
    // E6 reduces cap to 6: at 5 stacks a single 10-Toughness basic (Quantum-weak) fills the cap and triggers FUA.
    const cap6 = createSimulation({ team: [{ characterId: '1214', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const c6e = enemyIndices(cap6)[0];
    highEnemies(cap6, [c6e]);
    (cap6.st.units[0].mods[0] as { karma: number }).karma = 5;
    cap6.st.units[0].av = 0;
    advance(cap6, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [c6e] } : { ability: 'basic', targets: [] })));
    expect(hitsNamed(cap6, '十王聖斷·業報恆常').length).toBe(3);
  });

  it('ultimate: 250% ATK (Lv10), ignores Weakness to reduce 40 Toughness, damage +15% per 10 Toughness reduced (max +60%) and A4 +10% when target Toughness ≥50%; E4 gives +40% BE for 2 turns; technique hits all enemies for 80% and grants 惡報', () => {
    const b = createSimulation({ team: [{ characterId: '1214', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const hit = hitsNamed(b, '天罰貫身')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 2.5, 2);
    // Target had 30/30 Toughness: 30 reduced → 3×15% = +45%; A4 (+10%) = +55%; A2 (+BE 37.3%) + Quantum DMG 8% → 1.003.
    expect(num(hit, 'dmgBoost')).toBeCloseTo(0.55 + 0.373 + 0.08, 6);
    expect(b.st.units[e].broken).toBe(true);
    // Ult reduced 30 Toughness → 3 惡報.
    expect((b.st.units[0].mods[0] as { karma: number }).karma).toBe(3);

    const e4 = createSimulation({ team: [{ characterId: '1214', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e4e = enemyIndices(e4)[0];
    highEnemies(e4, [e4e]);
    e4.st.units[0].energy = 120;
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [e4e] }], action: () => ({ ability: 'basic', targets: [e4e] }) });
    const buff = e4.ctx.status(0, 'xueyi:e4')!;
    expect(buff).toBeTruthy();
    expect(buff.stats!.BE).toBeCloseTo(0.4, 6);
    expect(buff.remaining).toBe(2);

    const tech = createSimulation({ team: [{ characterId: '1214', technique: true }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const techHits = hitsNamed(tech, '攻擊');
    expect(techHits.length).toBe(2);
    for (const h of techHits) expect(num(h, 'base')).toBeCloseTo(tech.ctx.stats(0).ATK! * 0.8, 2);
    expect((tech.st.units[0].mods[0] as { karma: number }).karma).toBe(4);
  });
});

describe('Gallagher kit (酩酊, enhanced basic, talent heal, E1–E6)', () => {
  it('skill heals 200 at Lv1 with A2 +BE×50% (cap +75%); E2 cleanses 1 debuff and grants +30% RES for 2 turns; E1 starts with +20 Energy and +50% RES; E6 gives +20% BE and +20% Break Efficiency', () => {
    const b = createSimulation({ team: [{ characterId: '1301', technique: false, skillLevels: { basic: 6, skill: 1, ult: 10, talent: 10 } }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    highEnemies(b, [e]);
    b.st.units[1].hp = 10;
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    const bonus = Math.min(0.75, (b.ctx.stats(0).BE ?? 0) * 0.5);
    expect(b.st.units[1].hp).toBeCloseTo(10 + 200 * (1 + bonus), 1);

    const e2 = createSimulation({ team: [{ characterId: '1301', technique: false, eidolon: 2, skillLevels: { basic: 6, skill: 1, ult: 10, talent: 10 } }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e2e = enemyIndices(e2)[0];
    highEnemies(e2, [e2e]);
    e2.st.units[1].hp = 10;
    e2.ctx.apply(1, { id: 'test:deb', name: '測試負面', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, e2e);
    e2.st.units[1].av = 1e9;
    e2.st.units[0].av = 0;
    advance(e2, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [] })));
    expect(e2.ctx.status(1, 'test:deb')).toBeUndefined();
    const res = e2.ctx.status(1, 'gall:e2')!;
    expect(res).toBeTruthy();
    expect(res.stats!.RES).toBeCloseTo(0.3, 6);
    expect(res.remaining).toBe(2);
    expect(e2.st.units[1].hp).toBeCloseTo(10 + 200 * (1 + Math.min(0.75, (e2.ctx.stats(0).BE ?? 0) * 0.5)), 1);

    const e1 = createSimulation({ team: [{ characterId: '1301', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    expect(e1.st.units[0].energy).toBeCloseTo(20, 3);
    expect(e1.ctx.stats(0).RES).toBeCloseTo(0.28 + 0.5, 6);

    const e6 = createSimulation({ team: [{ characterId: '1301', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    // E6 + E1.
    expect(e6.ctx.stats(0).BE).toBeCloseTo(0.133 + 0.2, 6);
    expect(e6.ctx.stats(0).BREAK_EFF).toBeCloseTo(0.2, 6);
    expect(e6.ctx.stats(0).RES).toBeCloseTo(0.28 + 0.5, 6);
  });

  it('ultimate: 150% ATK Fire AoE, 100% base chance 酩酊 2 turns (+12% Break DMG taken; E4 +1 turn), advances 100% (A4) and empowers the next basic; 酒花奔涌 250% ATK, 30 Toughness, ATK −15% 2 turns; talent heals attacker 640 when attacking a 酩酊 enemy; A6 heals all allies when 酒花奔涌 hits a 酩酊 target', () => {
    const b = createSimulation({ team: [{ characterId: '1301', technique: false }, { characterId: '1107', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].av = 100;
    b.st.units[0].energy = 110;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(num(hitsNamed(b, '香檳儀禮')[0], 'base')).toBeCloseTo(atk * 1.5, 2);
    const drunk = b.ctx.status(e, 'gall:drunk')!;
    expect(drunk).toBeTruthy();
    expect(drunk.stats!.BREAK_VULN).toBeCloseTo(0.12, 6);
    expect(drunk.remaining).toBe(2);
    expect((b.st.units[0].mods[0] as { empowered: boolean }).empowered).toBe(true);
    expect(b.st.units[0].av).toBe(0); // A4 advance 100%

    // Enhanced basic on the 酩酊 target; both Gallagher and Clara are damaged for A6 group heal.
    b.st.units[0].hp = 0.5 * b.st.units[0].maxHp;
    b.st.units[1].hp = 0.5 * b.st.units[1].maxHp;
    b.ctx.touch(0);
    b.ctx.touch(1);
    const hp0 = b.st.units[0].hp;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    const enh = hitsNamed(b, '酒花奔涌');
    expect(enh.length).toBe(1);
    expect(num(enh[0], 'base')).toBeCloseTo(atk * 2.5, 2);
    expect((b.st.units[0].mods[0] as { empowered: boolean }).empowered).toBe(false);
    const down = b.ctx.status(e, 'gall:atkdown')!;
    expect(down).toBeTruthy();
    expect(down.stats!.ATK_P).toBeCloseTo(-0.15, 6);
    expect(down.remaining).toBe(2);
    const flat = 640;
    const bonus = Math.min(0.75, (b.ctx.stats(0).BE ?? 0) * 0.5);
    expect(b.st.units[0].hp - hp0).toBeCloseTo(flat * (1 + bonus), 1);
    expect(b.st.units[1].hp).toBeGreaterThan(0.5 * b.st.units[1].maxHp);

    // Normal ally attack on a 酩酊 target heals the attacker once (640 × A2 bonus).
    const h = createSimulation({ team: [{ characterId: '1301', technique: false }, { characterId: '1107', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const he = enemyIndices(h)[0];
    highEnemies(h, [he]);
    h.ctx.apply(he, { id: 'gall:drunk', name: '酩酊', kind: 'debuff', stats: { BREAK_VULN: 0.12 }, turns: 2 }, 0);
    h.st.units[1].hp = 100;
    h.ctx.touch(1);
    h.st.units[1].av = 0;
    h.st.units[0].av = 1e9;
    advance(h, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [he] : [] })));
    const hBonus = Math.min(0.75, (h.ctx.stats(0).BE ?? 0) * 0.5);
    expect(h.st.units[1].hp).toBeCloseTo(100 + flat * (1 + hBonus), 1);

    const e4 = createSimulation({ team: [{ characterId: '1301', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e4e = enemyIndices(e4)[0];
    highEnemies(e4, [e4e]);
    forceRandom(e4, 0);
    e4.st.units[0].energy = 110;
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [e4e] }) });
    expect(e4.ctx.status(e4e, 'gall:drunk')!.remaining).toBe(3);
  });

  it('technique: 100% base chance 酩酊 (2 turns) on all enemies + 50% ATK Fire AoE', () => {
    const b = createSimulation({ team: [{ characterId: '1301', technique: true, relics: relicEhr(1.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const atk = b.ctx.stats(0).ATK!;
    const hits = hitsNamed(b, '攻擊');
    expect(hits.length).toBe(2);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.5, 2);
    for (const e of enemyIndices(b)) {
      const drunk = b.ctx.status(e, 'gall:drunk')!;
      expect(drunk).toBeTruthy();
      expect(drunk.remaining).toBe(2);
    }
  });
});

describe('Misha kit (ultimate segments, freeze, SP-consumption talent, E1–E6)', () => {
  it('skill: 200% main + 80% adjacent Ice, adds 1 ultimate segment; talent adds 1 segment and restores 2 Energy per Skill Point consumed by any ally; segments cap at 10 and reset to 3 after ultimate', () => {
    const b = createSimulation({ team: [{ characterId: '1312', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const [e0, e1] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    expect(b.ctx.status(0, 'misha:segments')!.stacks).toBe(3);
    highEnemies(b, [e0, e1]);
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e0] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '客……客房服務！')[0], 'base')).toBeCloseTo(atk * 2.0, 2);
    expect(num(hitsNamed(b, '客……客房服務！·相鄰')[0], 'base')).toBeCloseTo(atk * 0.8, 2);
    // 3 initial + 1 from skill + 1 from consuming 1 SP (talent) = 5.
    expect((b.st.units[0].mods[0] as { segments: number }).segments).toBe(5);
    expect(b.ctx.status(0, 'misha:segments')!.stacks).toBe(5);
    // Skill 30 + talent 2 = 32 Energy.
    expect(b.st.units[0].energy).toBeCloseTo(32, 3);

    // Ally consuming SP also adds 1 segment and restores 2 Energy to Misha.
    const a = createSimulation({ team: [{ characterId: '1312', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ae = enemyIndices(a)[0];
    highEnemies(a, [ae]);
    a.st.units[0].energy = 0;
    a.st.units[0].av = 1e9;
    a.st.units[1].av = 0;
    advance(a, basicDriver((_bb, u) => ({ ability: 'skill', targets: u === 1 ? [ae] : [] })));
    expect((a.st.units[0].mods[0] as { segments: number }).segments).toBe(4);
    expect(a.st.units[0].energy).toBeCloseTo(2, 3);

    const cap = createSimulation({ team: [{ characterId: '1312', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    (cap.st.units[0].mods[0] as { segments: number }).segments = 9;
    cap.st.units[0].energy = 0;
    cap.ctx.changeSp(-2, 0);
    expect((cap.st.units[0].mods[0] as { segments: number }).segments).toBe(10);
    expect(cap.st.units[0].energy).toBeCloseTo(4, 3);
  });

  it('ultimate (A2: first-hit Freeze base chance +80%; A4: EHR +60% during ult): 3 base hits of 60% ATK Ice, first hit targets the selected enemy then random enemies, each hit Freezes (20% base; 100% first hit) for 1 turn with 30% ATK DoT; A6 +30% CRIT DMG vs Frozen; segments reset to 3', () => {
    const b = createSimulation({ team: [{ characterId: '1312', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].energy = 100;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const hits = hitsNamed(b, '要……要遲到了！');
    expect(hits.length).toBe(3);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.6, 2);
    // A6: frozen target → CRIT DMG +30% (base 50% + 30% = 80%).
    expect(num(hits[0], 'critDmg')).toBeCloseTo(0.8, 6);
    const freeze = b.ctx.status(e, 'misha:freeze')!;
    expect(freeze).toBeTruthy();
    expect(freeze.control).toBe('frozen');
    expect(freeze.remaining).toBe(1);
    expect(freeze.dot!.scaling!.ATK).toBeCloseTo(0.3, 6);
    expect(b.ctx.status(0, 'misha:a4')).toBeUndefined();
    expect((b.st.units[0].mods[0] as { segments: number }).segments).toBe(3);
    expect(b.ctx.status(0, 'misha:segments')!.stacks).toBe(3);
  });

  it('E1/E2/E4: +1 hit per enemy on field at cast (max +5), each hit 24% base chance DEF −16% 3 turns, each hit multiplier +6% (Lv12 64.8% + 6% = 70.8%); E6 grants +30% DMG until own turn end and recovers 1 SP after the next Skill', () => {
    const b = createSimulation({ team: [{ characterId: '1312', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    b.st.units[0].energy = 100;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const hits = hitsNamed(b, '要……要遲到了！');
    // 3 base + E1 (1 enemy) = 4 hits; Lv12 mult 64.8% + E4 6% = 70.8%.
    expect(hits.length).toBe(4);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 0.708, 2);
    const def = b.ctx.status(e, 'misha:e2def')!;
    expect(def).toBeTruthy();
    expect(def.stats!.DEF_P).toBeCloseTo(-0.16, 6);
    expect(def.remaining).toBe(3);

    const e6 = createSimulation({ team: [{ characterId: '1312', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    highEnemies(e6, [e6e]);
    forceRandom(e6, 0);
    e6.st.units[0].energy = 100;
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [e6e] }], action: () => ({ ability: 'basic', targets: [e6e] }) });
    expect(e6.ctx.status(0, 'misha:e6')!.stats!.DMG_P).toBeCloseTo(0.3, 6);
    e6.st.units[0].av = 0;
    e6.st.units[1].av = 1e9;
    e6.st.sp = 2;
    advance(e6, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e6e] } : { ability: 'basic', targets: [] })));
    // Skill costs 1 SP, E6 restores 1 SP after the Skill → 2 again.
    expect(e6.st.sp).toBe(2);
    expect(e6.ctx.status(0, 'misha:e6')).toBeUndefined();
    const skillHit = hitsNamed(e6, '客……客房服務！')[0];
    // +30% DMG (E6) + Ice DMG trace 22.4% = 52.4%.
    expect(num(skillHit, 'dmgBoost')).toBeCloseTo(0.524, 6);
  });

  it('technique (field): entering battle adds +2 attack segments to the next ultimate', () => {
    const b = createSimulation({ team: [{ characterId: '1312', technique: true }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    expect((b.st.units[0].mods[0] as { segments: number }).segments).toBe(5);
    expect(b.ctx.status(0, 'misha:segments')!.stacks).toBe(5);
  });
});
