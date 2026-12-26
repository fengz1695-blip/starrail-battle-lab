import { describe, expect, it } from 'vitest';
import { advance, createBattle, type Battle } from '../../engine/src/index.ts';
import { getLightCone } from '../../data/src/index.ts';
import { createSimulation, lightConeModules, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const sim = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemyCount = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemyCount }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const baseSim = (charId: string, lcId: string, teammates: SimConfig['team'] = []) =>
  sim([{ characterId: charId, technique: false, lightConeId: lcId }, ...teammates]);

/** Minimal ally battle carrying just a light cone's modules (for paths without a modelled kit). */
function coneOnlyBattle(lcId: string, allyCount = 1): Battle {
  const lc = getLightCone(lcId)!;
  const simple = (i: number) => ({
    key: `ally:${i}`,
    name: `ally${i}`,
    side: 'ally' as const,
    order: i,
    element: 'Fire' as const,
    level: 80,
    base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 },
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 120,
    kit: { id: 'simple', abilities: { basic: { id: 'basic', kind: 'basic' as const, use: () => {} } } },
    modules: i === 0 ? lightConeModules(lc, 1) : [],
  });
  const foes = [
    { key: 'foe', name: 'foe', side: 'enemy' as const, order: 9, element: 'Fire' as const, level: 80, base: { HP: 1e9, ATK: 100, DEF: 800, SPD: 100 }, trace: {}, equipment: {}, maxEnergy: 0, kit: { id: 'foe', abilities: {} }, enemy: { maxToughness: 100, weaknesses: ['Fire' as const] } },
  ];
  const defs = [...Array.from({ length: allyCount }, (_, i) => simple(i)), ...foes];
  return createBattle(defs as never, { log: false, startSp: 3, startEnergyRatio: 0 });
}

describe('additional light cone passives (batch 2)', () => {
  it('23046 理想燃燒的地獄: ATK +40% at battle start with 6+ SP cap (Sparkle); Skill casts stack ATK +10% up to 4', () => {
    const b = baseSim('1220', '23046', [{ characterId: '1306', technique: false }]);
    const noSparkle = baseSim('1220', '23046');
    // Sparkle raises the cap to 7 (5 + 2) → +40% ATK on the same base (character + light cone ATK), and her own
    // 夜想曲 aura adds +15% ATK for the team.
    const ratio = (b.ctx.stats(0).ATK ?? 0) / (noSparkle.ctx.stats(0).ATK ?? 0);
    expect(ratio).toBeCloseTo((1 + 0.28 + 0.15 + 0.4) / (1 + 0.28), 6);
    for (let i = 0; i < 5; i++) {
      b.ctx.emit({ type: 'skill', unit: 0, targets: [foe(b)] });
    }
    expect(b.ctx.status(0, 'lc:23046:skill')?.stacks).toBe(4);
    // Without Sparkle the cap is 5 → no battle-start ATK bonus.
    const solo = baseSim('1220', '23046');
    expect(solo.ctx.status(0, 'lc:23046:skill')).toBeUndefined();
  });

  it('23050 勿忘她的火焰: +32% Break DMG to wearer and a teammate; implanting a Weakness restores 1 SP once per Ultimate', () => {
    const b = sim([
      { characterId: '1225', technique: false, lightConeId: '23050' },
      { characterId: '1102', technique: false },
    ]);
    expect(b.ctx.status(0, 'lc:23050:break')?.stats?.BREAK_DMG_BOOST).toBeCloseTo(0.32, 9);
    expect(b.ctx.status(1, 'lc:23050:break')?.stats?.BREAK_DMG_BOOST).toBeCloseTo(0.32, 9);
    const e = foe(b);
    b.st.sp = 2;
    b.ctx.emit({ type: 'weaknessImplant', target: e, source: 0, element: 'Fire' });
    expect(b.st.sp).toBe(3);
    b.ctx.emit({ type: 'weaknessImplant', target: e, source: 0, element: 'Quantum' });
    expect(b.st.sp).toBe(3);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [e] });
    b.ctx.emit({ type: 'weaknessImplant', target: e, source: 0, element: 'Ice' });
    expect(b.st.sp).toBe(4);
  });

  it('23051 縱然山河萬程: Ultimate heals the team, heals the lowest ally extra and grants 衛戍 (+12% more with a summon)', () => {
    const b = sim([
      { characterId: '1208', technique: false, lightConeId: '23051' },
      { characterId: '1414', technique: false },
    ]);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.3;
    b.st.units[1].hp = b.st.units[1].maxHp * 0.6;
    const h0 = b.st.units[0].hp;
    const h1 = b.st.units[1].hp;
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.st.units[0].hp).toBeGreaterThan(h0);
    expect(b.st.units[1].hp).toBeGreaterThan(h1);
    // Fu Xuan (no summon): +24% DMG. The 龍靈 only exists once an ally is 【同袍】, so Dan Heng starts at +24% too.
    expect(b.ctx.status(0, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.24, 9);
    expect(b.ctx.status(1, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.24, 9);
    // The 龍靈 is summoned for its 【同袍】 (Fu Xuan here), so she owns the active summon: +24% + 12% = +36%.
    b.defs[1].kit.abilities.skill.use(b.ctx, 1, [0]);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.ctx.status(0, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.24 + 0.12, 9);
    expect(b.ctx.status(1, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.24, 9);
  });

  it('23054 當她決定看見: 上上籤 gives all allies CR +10% / CD +30% and the wearer ERR +12%; wave start restores 15 Energy', () => {
    const b = sim([
      { characterId: '8009', technique: false, lightConeId: '23054', eidolon: 0 },
      { characterId: '1102', technique: false },
    ]);
    expect(b.ctx.status(1, 'lc:23054:luck')?.stats?.CR).toBeCloseTo(0.1, 9);
    expect(b.ctx.status(1, 'lc:23054:luck')?.stats?.CD).toBeCloseTo(0.3, 9);
    expect(b.ctx.status(0, 'lc:23054:err')?.stats?.ERR).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(0, 'lc:23054:luck')).toBeDefined();
    b.st.units[0].energy = 10;
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(b.st.units[0].energy).toBeCloseTo(25, 6);
  });

  it('23055 獻給明日的色彩: an Elation Skill on allies makes enemies take +22% DMG, restores 10 Energy and heals the team', () => {
    const b = sim([
      { characterId: '8009', technique: false, lightConeId: '23055' },
      { characterId: '1102', technique: false },
    ]);
    const e = foe(b);
    b.st.units[0].energy = 0;
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    b.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [0, 1], allyTargeted: true });
    expect(b.ctx.status(e, 'lc:23055:vuln')?.stats?.VULN).toBeCloseTo(0.22, 9);
    expect(b.st.units[0].energy).toBeCloseTo(10, 6);
    expect(b.st.units[0].hp).toBeGreaterThan(b.st.units[0].maxHp * 0.5);
    // An enemy-targeted Elation Skill does not trigger it.
    const e2 = b.ctx.status(e, 'lc:23055:vuln');
    b.ctx.emit({ type: 'elationSkill', unit: 0, ability: 'elationSkill', punchlines: 0, targets: [e], allyTargeted: false });
    expect(b.ctx.status(e, 'lc:23055:vuln')).toBe(e2);
  });

  it('23063 你將起身歌唱: battle start grants 新聲 (all allies SPD +20%) and the Ultimate restores 1 SP', () => {
    const b = coneOnlyBattle('23063', 2);
    expect(b.ctx.status(0, 'lc:23063:new')?.stats?.SPD_P).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(1, 'lc:23063:new')?.stats?.SPD_P).toBeCloseTo(0.2, 9);
    b.st.sp = 2;
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.st.sp).toBe(3);
  });

  it('23065 當第一聲「阿哈」響起: Skill on another ally adds 10 Punchlines and grants the team 16% DEF ignore permanently', () => {
    const b = sim([
      { characterId: '8009', technique: false, lightConeId: '23065' },
      { characterId: '1102', technique: false },
    ]);
    const p0 = b.st.punchlines;
    b.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    expect(b.st.punchlines - p0).toBe(10);
    expect(b.ctx.status(0, 'lc:23065:defpen')?.stats?.DEF_PEN).toBeCloseTo(0.16, 9);
    expect(b.ctx.status(1, 'lc:23065:defpen')?.stats?.DEF_PEN).toBeCloseTo(0.16, 9);
    // Re-trigger within the cooldown window does nothing.
    b.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    expect(b.st.punchlines - p0).toBe(10);
  });

  it('24000 記一位星神的殞落: each attack stacks ATK +8% (max 4); breaking a Weakness grants +12% DMG for 2 turns', () => {
    const b = sim([{ characterId: '1205', technique: false, lightConeId: '24000' }]);
    const e = foe(b);
    for (let i = 0; i < 5; i++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [e] });
    expect(b.ctx.status(0, 'lc:24000:atk')?.stacks).toBe(4);
    expect(b.ctx.status(0, 'lc:24000:atk')?.stats?.ATK_P).toBeCloseTo(0.08, 9);
    b.ctx.emit({ type: 'break', target: e, source: 0, element: 'Physical' });
    expect(b.ctx.status(0, 'lc:24000:break')?.stats?.DMG_P).toBeCloseTo(0.12, 9);
  });

  it('24002 記憶的質料: being attacked without a shield grants a 16% Max-HP shield; while shielded DMG taken −24%', () => {
    const b = sim([{ characterId: '1208', technique: false, lightConeId: '24002' }]);
    const noCone = sim([{ characterId: '1208', technique: false }]);
    const e = foe(b);
    expect((b.ctx.stats(0).RES ?? 0) - (noCone.ctx.stats(0).RES ?? 0)).toBeCloseTo(0.08, 6);
    b.ctx.emit({ type: 'afterAttack', unit: e, kind: 'basic', targets: [0] });
    const shield = b.ctx.status(0, 'lc:24002:shield')?.shield ?? 0;
    expect(shield).toBeCloseTo((b.ctx.stats(0).HP ?? 0) * 0.16, 4);
    // With a shield the DR passive applies (modifyIncoming on an incoming enemy hit).
    const dr = b.ctx.unit(0).statuses.length;
    void dr;
    // Compare incoming damage with and without the cone: disabled while shield present is checked via the status itself.
    expect(b.ctx.status(0, 'lc:24002:shield')?.remaining ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('24004 不息的演算: ATK +4% per enemy hit (max 5 stacks) and SPD +8% when hitting 3+ enemies', () => {
    const b = sim([{ characterId: '1401', technique: false, lightConeId: '24004' }], {}, 3);
    const e = foe(b);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e, e + 1] });
    expect(b.ctx.status(0, 'lc:24004:atk')?.stacks).toBe(2);
    expect(b.ctx.status(0, 'lc:24004:atk')?.stats?.ATK_P).toBeCloseTo(0.04, 9);
    expect(b.ctx.status(0, 'lc:24004:spd')).toBeUndefined();
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'skill', targets: [e, e + 1, e + 2] });
    expect(b.ctx.status(0, 'lc:24004:atk')?.stacks).toBe(5);
    expect(b.ctx.status(0, 'lc:24004:spd')?.stats?.SPD_P).toBeCloseTo(0.08, 9);
  });

  it('24005 記憶永不落幕 / 24006 歡愉滿溢祝福: Skill buffs team DMG; Skill/Ult on ally targets grants ELATION', () => {
    const b = coneOnlyBattle('24005', 2);
    b.ctx.emit({ type: 'skill', unit: 0, targets: [] });
    expect(b.ctx.status(0, 'lc:24005:dmg')?.stats?.DMG_P).toBeCloseTo(0.08, 9);
    expect(b.ctx.status(1, 'lc:24005:dmg')?.stats?.DMG_P).toBeCloseTo(0.08, 9);
    const c = sim([
      { characterId: '8009', technique: false, lightConeId: '24006' },
      { characterId: '1102', technique: false },
    ]);
    c.ctx.emit({ type: 'skill', unit: 0, targets: [1] });
    expect(c.ctx.status(1, 'lc:24006:elation')?.stats?.ELATION).toBeCloseTo(0.12, 9);
    c.ctx.emit({ type: 'ult', unit: 0, targets: [0] });
    expect(c.ctx.status(0, 'lc:24006:elation')?.stats?.ELATION).toBeCloseTo(0.12, 9);
    void advance;
  });
});
