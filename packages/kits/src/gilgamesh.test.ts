import { beforeAll, describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { gilgameshKit } from './gilgamesh.ts';
import { KIT_BUILDERS } from './registry.ts';

beforeAll(() => {
  KIT_BUILDERS['1509'] = gilgameshKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const makeEnemies = (count: number, team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy({ count })] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const foeOf = (b: ReturnType<typeof make>): number => b.defs.findIndex((d) => d.side === 'enemy');
const hitByName = (b: ReturnType<typeof make>, name: string) =>
  b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === name);
const enemyCount = (b: ReturnType<typeof make>): number => b.defs.filter((d) => d.side === 'enemy').length;

interface GilgameshMods {
  zeal: number;
  everZeal: number;
  ecstatic: boolean;
  goldenLaw: number;
  ultCritDmg: number;
  lastUltCost: number;
  tech: boolean;
}

describe('Gilgamesh (1509)', () => {
  it('turns & 興致: forced Basic before 興致來了！ (+1 SP, 20 Energy, 10 toughness, 100% ATK), ally actions grant 興致 (+10% SPD), 10 unlocks Skill-only and Skill clears 興致 (A4 stays); technique 天之鎖 adds 200% AoE + 3 興致', () => {
    // --- before 興致來了！ only the automatic Basic ATK is available ---
    const b = make([{ characterId: '1509', technique: false }]);
    const e = foeOf(b);
    const kit = b.defs[0].kit;
    const st = b.st.units[0].mods[0] as GilgameshMods;
    expect(kit.options!(b.ctx, 0).map((o) => o.ability)).toEqual(['basic']);
    expect(kit.decide!(b.ctx, 0).ability).toBe('basic');
    expect(st.zeal).toBe(0);
    const atk = b.ctx.stats(0).ATK ?? 0;
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    const basicHits = hitByName(b, '漫不經心');
    expect(basicHits).toHaveLength(1);
    expect((basicHits[0].data as { base: number }).base).toBeCloseTo(atk * 1.0, 4); // Basic base Lv6 = 100%
    expect((basicHits[0].data as { toughness: number }).toughness).toBe(10);
    expect(b.st.sp).toBe(4); // +1 from the Basic
    expect(b.st.units[0].energy).toBeCloseTo(20, 6);
    expect(st.zeal).toBe(0); // his own action does not grant 興致

    // --- another ally's action grants 興致; reaching 10 enters 興致來了！ ---
    const b2 = make([{ characterId: '1509', technique: false }, { characterId: '1102', technique: false }]);
    const e2 = foeOf(b2);
    const st2 = b2.st.units[0].mods[0] as GilgameshMods;
    st2.zeal = 9;
    st2.everZeal = 9;
    b2.ctx.touch(0);
    expect(b2.ctx.stats(0).SPD).toBeCloseTo(97 * 1.9, 6);
    b2.st.units[1].av = 0;
    for (let i = 0; i < b2.defs.length; i++) if (i !== 1) b2.st.units[i].av = 50;
    advance(b2, { ults: () => [], action: () => ({ ability: 'basic', targets: [e2] }) });
    // Seele's Basic is another ally target's action: +1 興致 → 10 → 興致來了！.
    expect(st2.zeal).toBe(10);
    expect(st2.ecstatic).toBe(true);
    expect(st2.everZeal).toBe(10);
    expect(b2.ctx.stats(0).SPD).toBeCloseTo(97 * 2, 6); // +100% SPD
    // A4: 10 points gained → 6 stacks (+150% CRIT DMG); plus base 50% and A6's +120%.
    expect(b2.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.5 + 1.2, 6);
    const kit2 = b2.defs[0].kit;
    expect(kit2.options!(b2.ctx, 0).map((o) => o.ability)).toEqual(['skill']);
    expect(kit2.decide!(b2.ctx, 0).ability).toBe('skill');
    // Cast the Skill: 興致 resets to 0, but the state and A4's stacks persist.
    b2.st.units[0].av = 0;
    for (let i = 0; i < b2.defs.length; i++) if (i !== 0) b2.st.units[i].av = 50;
    advance(b2, { ults: () => [], action: () => ({ ability: 'skill', targets: [e2] }) });
    expect(st2.zeal).toBe(0);
    expect(st2.ecstatic).toBe(true);
    expect(b2.ctx.stats(0).SPD).toBeCloseTo(97, 6);
    expect(b2.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.5 + 1.2, 6);
    expect(kit2.options!(b2.ctx, 0).map((o) => o.ability)).toEqual(['skill']);

    // --- technique 天之鎖: 200% ATK Lightning to all enemies, then 3 興致 ---
    const bt = make([{ characterId: '1509', technique: true }]);
    const stt = bt.st.units[0].mods[0] as GilgameshMods;
    expect(stt.zeal).toBe(3);
    expect(stt.everZeal).toBe(3);
    expect(bt.ctx.stats(0).SPD).toBeCloseTo(97 * 1.3, 6);
    expect(bt.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.25 * 3 + 1.2, 6);
    const techHits = hitByName(bt, '天之鎖');
    expect(techHits).toHaveLength(1);
    expect((techHits[0].data as { base: number }).base).toBeCloseTo((bt.ctx.stats(0).ATK ?? 0) * 2.0, 4);
  });

  it('王之財寶 costs no SP, hits 280% main / 140% adjacent (Lv10) with 20/10 toughness, and applies 王來承認 (30% DEF ignore, 3 turns) before its own damage', () => {
    const b = makeEnemies(3, [{ characterId: '1509', technique: false }]);
    const enemies = Array.from({ length: b.defs.length }, (_, i) => i).filter((i) => b.defs[i].side === 'enemy');
    expect(enemyCount(b)).toBe(3);
    const mid = enemies[1];
    const st = b.st.units[0].mods[0] as GilgameshMods;
    st.zeal = 10;
    st.everZeal = 10;
    st.ecstatic = true;
    b.ctx.touch(0);
    const atk = b.ctx.stats(0).ATK ?? 0;
    b.st.units[0].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 0) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [mid] }) });
    expect(b.st.sp).toBe(3); // Skill does not consume SP
    const main = hitByName(b, '王之財寶');
    expect(main).toHaveLength(1);
    expect(main[0].target).toBe(mid);
    expect((main[0].data as { base: number }).base).toBeCloseTo(atk * 2.8, 4);
    expect((main[0].data as { toughness: number }).toughness).toBe(20);
    // 30% DEF ignore already applies to the Skill's own hits: defMulti = 1000 / (DEF×0.7 + 1000).
    const md = main[0].data as { def: number; defMulti: number };
    expect(md.defMulti).toBeCloseTo(1000 / (md.def * 0.7 + 1000), 6);
    const adj = hitByName(b, '王之財寶·相鄰');
    expect(adj).toHaveLength(2);
    for (const h of adj) {
      expect((h.data as { base: number }).base).toBeCloseTo(atk * 1.4, 4);
      expect((h.data as { toughness: number }).toughness).toBe(10);
      const d = h.data as { def: number; defMulti: number };
      expect(d.defMulti).toBeCloseTo(1000 / (d.def * 0.7 + 1000), 6);
    }
    const wang = b.ctx.status(0, 'gilgamesh:wangLaiChengRen');
    expect(wang?.stats?.DEF_PEN).toBeCloseTo(0.3, 6);
    expect(wang?.remaining).toBe(2); // 3 turns including the turn it was cast on
    expect(b.ctx.stats(0).DEF_PEN).toBeCloseTo(0.3, 6);
    expect(st.zeal).toBe(0);
  });

  it('E2: +5 興致 at battle start (counting toward A4), Skill multipliers +100% / +50%; E1: 王來承認 shared with allies, +60% ATK and +40 Energy', () => {
    // --- E2 ---
    const b2 = makeEnemies(3, [{ characterId: '1509', technique: false, eidolon: 2 }]);
    const enemies = Array.from({ length: b2.defs.length }, (_, i) => i).filter((i) => b2.defs[i].side === 'enemy');
    const st2 = b2.st.units[0].mods[0] as GilgameshMods;
    expect(st2.zeal).toBe(5);
    expect(st2.everZeal).toBe(5);
    expect(b2.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.25 * 5 + 1.2, 6); // A4 5 stacks from the battle-start grant
    st2.zeal = 10;
    st2.ecstatic = true;
    b2.ctx.touch(0);
    b2.st.units[0].av = 0;
    for (let i = 0; i < b2.defs.length; i++) if (i !== 0) b2.st.units[i].av = 50;
    advance(b2, { ults: () => [], action: () => ({ ability: 'skill', targets: [enemies[1]] }) });
    // E2 also has E1: +60% ATK while holding 王來承認, so read ATK after the Skill.
    const atk2 = b2.ctx.stats(0).ATK ?? 0;
    const main2 = hitByName(b2, '王之財寶');
    expect(main2).toHaveLength(1);
    expect((main2[0].data as { base: number }).base).toBeCloseTo(atk2 * 3.8, 4); // 280% + 100%
    const adj2 = hitByName(b2, '王之財寶·相鄰');
    expect(adj2).toHaveLength(2);
    for (const h of adj2) expect((h.data as { base: number }).base).toBeCloseTo(atk2 * 1.9, 4); // 140% + 50%
    // E1 (included in E2): 30 Skill Energy + 40 fixed Energy.
    expect(b2.st.units[0].energy).toBeCloseTo(70, 6);

    // --- E1 ---
    const b1 = make([{ characterId: '1509', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }]);
    const e1 = foeOf(b1);
    const st1 = b1.st.units[0].mods[0] as GilgameshMods;
    st1.zeal = 10;
    st1.everZeal = 10;
    st1.ecstatic = true;
    b1.ctx.touch(0);
    b1.st.units[0].av = 0;
    for (let i = 0; i < b1.defs.length; i++) if (i !== 0) b1.st.units[i].av = 50;
    advance(b1, { ults: () => [], action: () => ({ ability: 'skill', targets: [e1] }) });
    const wang1 = b1.ctx.status(0, 'gilgamesh:wangLaiChengRen');
    expect(wang1?.stats?.ATK_P).toBeCloseTo(0.6, 6);
    expect(wang1?.stats?.DEF_PEN).toBeCloseTo(0.3, 6);
    const atk1 = b1.ctx.stats(0).ATK ?? 0; // includes 王來承認's +60% ATK
    const main1 = hitByName(b1, '王之財寶');
    expect((main1[0].data as { base: number }).base).toBeCloseTo(atk1 * 2.8, 4);
    // 30 Skill Energy + 40 fixed Energy from E1.
    expect(b1.st.units[0].energy).toBeCloseTo(70, 6);
    // The ally holds 王來承認's DEF ignore while Gilgamesh holds his own.
    const allyWang = b1.ctx.status(1, 'gilgamesh:wangLaiChengRenAlly');
    expect(allyWang?.stats?.DEF_PEN).toBeCloseTo(0.3, 6);
    expect(b1.ctx.stats(1).DEF_PEN).toBeCloseTo(0.3, 6);
    b1.st.units[1].av = 0;
    for (let i = 0; i < b1.defs.length; i++) if (i !== 1) b1.st.units[i].av = 50;
    advance(b1, { ults: () => [], action: () => ({ ability: 'basic', targets: [e1] }) });
    const seeleHit = b1.st.log.filter((l) => l.kind === 'hit' && l.unit === 1 && (l.data as { kind: string }).kind === 'basic').at(-1)!;
    const sd = seeleHit.data as { def: number; defMulti: number };
    expect(sd.defMulti).toBeCloseTo(1000 / (sd.def * 0.7 + 1000), 6);
    // The shared status is cleaned up when Gilgamesh leaves the field.
    b1.ctx.emit({ type: 'unitDown', unit: 0, source: 1 });
    expect(b1.ctx.status(1, 'gilgamesh:wangLaiChengRenAlly')).toBeUndefined();
  });

  it('ally Ultimate: +3 興致 (action + A2), 王來背負 (+Ultimate DMG, 3 turns), 30% Energy restore, and (E6) 黃金律 max 3', () => {
    const b = make([{ characterId: '1509', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as GilgameshMods;
    const seeleUlt = () => {
      b.st.units[1].energy = b.defs[1].maxEnergy;
      advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    };
    // E6 includes E2: 5 興致 at battle start.
    expect(st.zeal).toBe(5);
    expect(st.everZeal).toBe(5);
    // First ally Ultimate. Seele costs 120 Energy → 30% = 36 fixed Energy; +3 興致.
    seeleUlt();
    expect(st.zeal).toBe(8);
    expect(st.everZeal).toBe(8);
    expect(st.ecstatic).toBe(false);
    expect(b.st.units[0].energy).toBeCloseTo(36, 6);
    expect(st.goldenLaw).toBe(1);
    // Second ally Ultimate: 興致 reaches the cap of 10 (2 of its 3 points count) → 興致來了！.
    seeleUlt();
    expect(st.zeal).toBe(10);
    expect(st.everZeal).toBe(10);
    expect(st.ecstatic).toBe(true);
    expect(b.st.units[0].energy).toBeCloseTo(72, 6);
    expect(st.goldenLaw).toBe(2);
    // 王來背負: 3 turns; talent Lv12 (E5 +2) = +44% Ultimate DMG, not a general DMG buff.
    const burden = b.ctx.status(0, 'gilgamesh:wangLaiBeiFu');
    expect(burden?.remaining).toBe(3);
    expect(b.ctx.stats(0).DMG_P ?? 0).toBe(0);
    // Two more: 興致 stays capped (surplus points do not count), 黃金律 caps at 3.
    seeleUlt();
    seeleUlt();
    expect(st.zeal).toBe(10);
    expect(st.everZeal).toBe(10);
    expect(st.goldenLaw).toBe(3);
    expect(b.st.units[0].energy).toBeCloseTo(144, 6);
  });

  it('天地乖離•開闢之星: 440% ATK AoE + 10 bounces of 110% (toughness 40/2) at E6; E6 黃金律 CRIT DMG, 王來背負 dmgBoost, A2 +2 興致', () => {
    const b = make([{ characterId: '1509', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as GilgameshMods;
    // Three ally Ultimates: E2 battle-start 5 興致 + 3 × 3 → capped 10; 黃金律 3; 王來背負 active.
    for (let n = 0; n < 3; n++) {
      b.st.units[1].energy = b.defs[1].maxEnergy;
      advance(b, { ults: () => [{ unit: 1, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    }
    expect(st.goldenLaw).toBe(3);
    expect(st.zeal).toBe(10);
    expect(st.everZeal).toBe(10);
    const atk = b.ctx.stats(0).ATK ?? 0;
    b.st.units[0].energy = 360;
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0).map((o) => o.ability)).toEqual(['ult']);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    // E6 consumes all 3 黃金律 (then cleans up for the next Ultimate); A2 +2 興致 → capped 10.
    expect(st.goldenLaw).toBe(0);
    expect(st.ultCritDmg).toBe(0);
    expect(st.lastUltCost).toBe(0);
    expect(st.zeal).toBe(10);
    expect(st.ecstatic).toBe(true);
    expect(st.everZeal).toBe(10);
    // Ultimate refund 5 × (1 + E4 ERR 20%) = 6.
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    // AoE: 440% (Ult Lv12) to all enemies, toughness 40.
    const aoe = hitByName(b, '天地乖離•開闢之星');
    expect(aoe).toHaveLength(1);
    expect((aoe[0].data as { base: number }).base).toBeCloseTo(atk * 4.4, 4);
    expect((aoe[0].data as { toughness: number }).toughness).toBe(40);
    // 10 bounces: (110% + 80% E6) = 190% ATK each, toughness 2.
    const bounces = hitByName(b, '天地乖離•開闢之星·彈射');
    expect(bounces).toHaveLength(10);
    for (const h of bounces) {
      expect((h.data as { base: number }).base).toBeCloseTo(atk * 1.9, 4);
      expect((h.data as { toughness: number }).toughness).toBe(2);
    }
    // Every Ultimate hit: +300% CRIT DMG from 3 黃金律 (plus base 50% + A4 6 stacks 150% + A6 120%)
    // and +44% DMG boost from 王來背負 (plus Lightning DMG trace 8%).
    for (const h of [...aoe, ...bounces]) {
      const d = h.data as { critDmg: number; dmgBoost: number };
      expect(d.critDmg).toBeCloseTo(0.5 + 1.5 + 1.2 + 3.0, 6);
      expect(d.dmgBoost).toBeCloseTo(0.08 + 0.44, 6);
    }

    // Without eidolons: his own Ultimate grants A2's 2 興致 (no E2 +5, no E6 黃金律),
    // AoE 400% + 10 bounces of 100% at base Level 10.
    const b0 = make([{ characterId: '1509', technique: false }]);
    const e0 = foeOf(b0);
    const st0 = b0.st.units[0].mods[0] as GilgameshMods;
    b0.st.units[0].energy = 360;
    advance(b0, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0] }], action: () => { throw new Error('no turn expected'); } });
    expect(st0.zeal).toBe(2);
    expect(st0.everZeal).toBe(2);
    expect(st0.ecstatic).toBe(false);
    expect(b0.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.25 * 2 + 1.2, 6); // A4 2 stacks + A6
    const aoe0 = hitByName(b0, '天地乖離•開闢之星');
    expect(aoe0).toHaveLength(1);
    expect((aoe0[0].data as { base: number }).base).toBeCloseTo((b0.ctx.stats(0).ATK ?? 0) * 4.0, 4);
    expect((aoe0[0].data as { toughness: number }).toughness).toBe(40);
    const bounces0 = hitByName(b0, '天地乖離•開闢之星·彈射');
    expect(bounces0).toHaveLength(10);
    for (const h of bounces0) {
      expect((h.data as { base: number }).base).toBeCloseTo((b0.ctx.stats(0).ATK ?? 0) * 1.0, 4);
      expect((h.data as { toughness: number }).toughness).toBe(2);
    }
  });

  it('A6 buffs every ally (+20% ATK / CRIT DMG, +1% per Max Energy above 140 up to +100%); E6 +20% all-type RES PEN; E4 +20% ERR; A4 caps at 6 stacks', () => {
    const b = make([
      { characterId: '1509', technique: false, eidolon: 6 }, // 360 Max Energy → 20% + 100% = 120%
      { characterId: '1102', technique: false }, // 120 → 20%
      { characterId: '1302', technique: false }, // 180 → 20% + 40% = 60%
    ]);
    const g = b.ctx.status(0, 'gilgamesh:a6');
    expect(g?.stats?.ATK_P).toBeCloseTo(1.2, 6);
    expect(g?.stats?.CD).toBeCloseTo(1.2, 6);
    const s = b.ctx.status(1, 'gilgamesh:a6');
    expect(s?.stats?.ATK_P).toBeCloseTo(0.2, 6);
    expect(s?.stats?.CD).toBeCloseTo(0.2, 6);
    const a = b.ctx.status(2, 'gilgamesh:a6');
    expect(a?.stats?.ATK_P).toBeCloseTo(0.6, 6);
    expect(a?.stats?.CD).toBeCloseTo(0.6, 6);
    // E6: all-type RES PEN +20% for every ally while Gilgamesh is on the field.
    for (const i of [0, 1, 2]) expect(b.ctx.stats(i).RES_PEN).toBeCloseTo(0.2, 6);
    // E4: ERR +20% (E6 includes the lower eidolons).
    expect(b.ctx.stats(0).ERR).toBeCloseTo(0.2, 6);
    // Gilgamesh's own panel: ATK = 717.948 × (1 + 18% trace + 120% A6),
    // CD = 50% base + 120% A6 + 125% A4 (E2's battle-start 5 興致).
    expect(b.ctx.stats(0).ATK).toBeCloseTo(b.defs[0].base.ATK * (1 + 0.18 + 1.2), 4);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.2 + 1.25, 6);
    // A4 caps at 6 stacks (+150% CRIT DMG) no matter how many points were gained.
    const st = b.st.units[0].mods[0] as GilgameshMods;
    st.everZeal = 40;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.5 + 1.2, 6);
    // When Gilgamesh falls, his A6 / E6 statuses leave the team.
    b.ctx.emit({ type: 'unitDown', unit: 0, source: 1 });
    expect(b.ctx.status(1, 'gilgamesh:a6')).toBeUndefined();
    expect(b.ctx.status(1, 'gilgamesh:e6')).toBeUndefined();
    expect(b.ctx.stats(1).RES_PEN ?? 0).toBe(0);
  });

  it('joint talent 「本王允許你進攻」 with Saber (1014): 8 combined attacks launch AoE Lightning + Wind FUA, +3 興致, Saber +120 Energy and next Ult ×200%', () => {
    const b = make([{ characterId: '1509', technique: false }, { characterId: '1014', technique: false }]);
    const e = foeOf(b);
    b.st.units[1].energy = 100;
    for (let k = 0; k < 8; k++) {
      const actor = k % 2;
      b.st.units[actor].av = 0;
      for (let i = 0; i < b.defs.length; i++) if (i !== actor) b.st.units[i].av = 999;
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    }
    expect(hitByName(b, '「本王允許你進攻」·吉爾伽美什')).toHaveLength(1);
    expect(hitByName(b, '「本王允許你進攻」·Saber')).toHaveLength(1);
    // Saber gained 4 Basics × 20 + 120 joint FUA = 300 total energy (100 + 200).
    expect(b.st.units[1].energy).toBeCloseTo(300, 6);
    // Lv10 Talent: Saber's next Ultimate deals 200% of original damage (+1.0 FINAL_DMG).
    expect(b.ctx.status(1, 'gilgamesh:jointSaberUlt')?.stats?.FINAL_DMG).toBeCloseTo(1.0, 6);
  });
});
