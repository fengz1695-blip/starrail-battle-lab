import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type AllyBuildConfig, type EnemyConfig } from './index.ts';

const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const relicEhr = (value: number) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === name);
const basicDriver = (action: (b: Parameters<Driver['action']>[0], u: number) => { ability: string; targets: number[] }): Driver => ({
  ults: () => [],
  action,
});
const enemyAvHigh = (b: { st: { units: { av: number }[] } }, e: number): void => {
  b.st.units[e].av = 1e9;
};

describe('Dr. Ratio kit (debuff-count talent, 歸納/演繹/推理, ultimate mark, E1–E6)', () => {
  it('skill: 150% ATK, A4 applies Effect RES −10% (2 turns); A2 歸納 gains stacks equal to debuffs on the target (max 6 / 10 with E1); talent launches a fixed-chance follow-up (270% ATK, toughness 10)', () => {
    const b = createSimulation({ team: [{ characterId: '1305', technique: false, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    enemyAvHigh(b, e);
    // Three dummy debuffs on the target → after the skill's A4 debuff there are 4 → talent chance is 100%.
    for (let k = 0; k < 3; k++) b.ctx.apply(e, { id: `test:d${k}`, name: '測試負面', kind: 'debuff' }, 0);
    const r = advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(r.kind).toBe('action');
    if (r.kind === 'action') expect(r.ability).toBe('skill');
    const skillHit = hitsNamed(b, '精神催生法')[0];
    expect(num(skillHit, 'base')).toBeCloseTo(atk * 1.5, 3);
    expect(b.ctx.status(e, 'ratio:eres')!.stats!.EFFECT_RES_DOWN).toBeCloseTo(0.1, 6);
    expect(b.ctx.status(e, 'ratio:eres')!.remaining).toBe(2);
    // After A4: 4 debuffs → 歸納 ×4.
    expect(b.ctx.status(0, 'ratio:induct')!.stacks).toBe(4);
    expect(b.ctx.status(0, 'ratio:induct')!.stats!.CR).toBeCloseTo(0.025, 6);
    expect(b.ctx.status(0, 'ratio:induct')!.stats!.CD).toBeCloseTo(0.05, 6);
    // Talent follow-up fired automatically (100% fixed chance) for 270% ATK.
    const fua = hitsNamed(b, '我思故我在')[0];
    expect(fua).toBeTruthy();
    expect(num(fua, 'base')).toBeCloseTo(atk * 2.7, 2);
  });

  it('E1: starts with 4 歸納 stacks and raises its cap to 10; E2 adds up to 4 additional hits (20% ATK per debuff) on the follow-up; E4 restores 15 Energy when the talent triggers; E6 boosts the follow-up ×1.5', () => {
    const b = createSimulation({ team: [{ characterId: '1305', technique: false, eidolon: 6, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const ind = b.ctx.status(0, 'ratio:induct')!;
    expect(ind.stacks).toBe(4);
    expect(ind.maxStacks).toBe(10);
    enemyAvHigh(b, e);
    for (let k = 0; k < 5; k++) b.ctx.apply(e, { id: `test:d${k}`, name: '測試負面', kind: 'debuff' }, 0);
    b.st.units[0].energy = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    // 6 debuffs after A4 (5 dummy + effect RES down) → 6 stacks added (4→10 cap).
    expect(b.ctx.status(0, 'ratio:induct')!.stacks).toBe(10);
    const fua = hitsNamed(b, '我思故我在')[0];
    // E5 raises talent to Lv 12 (297%); E6 ×1.5
    expect(num(fua, 'base')).toBeCloseTo(atk * 2.97 * 1.5, 2);
    expect(hitsNamed(b, '顯微而闡幽').length).toBe(4); // E2 max 4 additional hits
    // Skill 30 + FUA 5 + E4 15 = 50 Energy.
    expect(b.st.units[0].energy).toBeCloseTo(50, 1);
  });

  it('A6 推理: with ≥3 debuffs on the target, +10% DMG per debuff (max +50%)', () => {
    const b = createSimulation({ team: [{ characterId: '1305', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const spec = { element: 'Imaginary' as const, kind: 'basic' as const, scaling: { ATK: 1 } };
    const base = b.ctx.hit(0, e, spec)[0].breakdown.dmgBoost;
    b.ctx.apply(e, { id: 't1', name: 'd1', kind: 'debuff' }, 0);
    b.ctx.apply(e, { id: 't2', name: 'd2', kind: 'debuff' }, 0);
    expect(b.ctx.hit(0, e, spec)[0].breakdown.dmgBoost - base).toBeCloseTo(0, 6);
    b.ctx.apply(e, { id: 't3', name: 'd3', kind: 'debuff' }, 0);
    expect(b.ctx.hit(0, e, spec)[0].breakdown.dmgBoost - base).toBeCloseTo(0.3, 6);
    for (let k = 4; k <= 7; k++) b.ctx.apply(e, { id: `t${k}`, name: `d${k}`, kind: 'debuff' }, 0);
    expect(b.ctx.hit(0, e, spec)[0].breakdown.dmgBoost - base).toBeCloseTo(0.5, 6);
  });

  it('ultimate applies 智者的短見 to the target (240% ATK); ally attacks trigger up to 2 follow-ups (3 with E6); ult resets the mark', () => {
    const team: AllyBuildConfig[] = [
      { characterId: '1305', technique: false, eidolon: 0, relics: relicEhr(2.0) },
      { characterId: '1102', technique: false }, // Seele
    ];
    const b = createSimulation({ team, enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 140;
    enemyAvHigh(b, e);
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(r.kind).toBe('ult');
    expect(num(hitsNamed(b, '三段悖論')[0], 'base')).toBeCloseTo(atk * 2.4, 2);
    expect(b.ctx.status(e, 'ratio:mark')).toBeTruthy();
    // Force Seele to attack the marked enemy twice; each triggers one follow-up.
    for (let k = 0; k < 2; k++) {
      b.st.units[1].av = 0;
      b.st.units[0].av = 1e6;
      advance(b, basicDriver((bb, u) => ({ ability: 'basic', targets: bb.ctx.isEnemy(u) ? [] : [e] })));
    }
    expect(hitsNamed(b, '我思故我在').length).toBe(2);
    expect(b.ctx.status(e, 'ratio:mark')).toBeUndefined();
    // Third attack does not trigger another follow-up.
    b.st.units[1].av = 0;
    advance(b, basicDriver((bb, u) => ({ ability: 'basic', targets: bb.ctx.isEnemy(u) ? [] : [e] })));
    expect(hitsNamed(b, '我思故我在').length).toBe(2);
  });

  it('technique (field): 100% base chance to Slow all enemies by 15% for 2 turns', () => {
    const b = createSimulation({ team: [{ characterId: '1305', technique: true, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.status(e, 'ratio:slow')!.stats!.SPD_P).toBeCloseTo(-0.15, 6);
    expect(b.ctx.status(e, 'ratio:slow')!.remaining).toBe(2);
  });
});

describe('Jiaoqiu kit (燼煨 stacks + Burn, 結界, equalize, E1–E6)', () => {
  it('basic hits 100% ATK and applies 1 燼煨 (vulnerability 15% at 1 stack, +5% per stack, Burn DoT 180% ATK); skill applies 2 stacks to the main target (skill + talent) and 1 to adjacent targets; A2 restores 15 Energy at battle start', () => {
    const b = createSimulation({ team: [{ characterId: '1218', technique: false, relics: relicEhr(0.2) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    const atk = b.ctx.stats(0).ATK!;
    expect(b.st.units[0].energy).toBeCloseTo(15, 6); // A2 battle start
    enemyAvHigh(b, e0);
    enemyAvHigh(b, e1);
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]);
    const st1 = b.ctx.status(e0, 'jq:embers')!;
    expect(st1.kind).toBe('dot');
    expect(st1.dot!.element).toBe('Fire');
    expect(st1.stacks).toBe(1);
    expect((st1.stats!.VULN ?? 0) * st1.stacks).toBeCloseTo(0.15, 6);
    expect(st1.dot!.scaling!.ATK! * st1.stacks).toBeCloseTo(1.8, 6); // Lv10 Burn 180% ATK
    b.st.log.length = 0;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e0]);
    const mainStack = b.ctx.status(e0, 'jq:embers')!;
    expect(mainStack.stacks).toBe(3); // 1 existing + 1 skill + 1 talent
    expect((mainStack.stats!.VULN ?? 0) * mainStack.stacks).toBeCloseTo(0.15 + 0.05 * 2, 6);
    expect(b.ctx.status(e1, 'jq:embers')!.stacks).toBe(1); // adjacent: talent only
    const mainHit = hitsNamed(b, '燔燎急襲')[0];
    const adjHit = hitsNamed(b, '燔燎急襲·相鄰')[0];
    expect(num(mainHit, 'base')).toBeCloseTo(atk * 1.5, 2);
    expect(num(adjHit, 'base')).toBeCloseTo(atk * 0.9, 2);
  });

  it('ultimate equalizes all enemies to the highest 燼煨 count, opens the Zone (3 turns; enemies take +15% Ultimate DMG), deals 100% ATK, and the talent hit adds 1 stack; Zone enemies taking action have a 60% base chance for +1 stack (max 6 triggers)', () => {
    const b = createSimulation({ team: [{ characterId: '1218', technique: false, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    const atk = b.ctx.stats(0).ATK!;
    for (let k = 0; k < 3; k++) b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]); // e0: 3 stacks
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e1]); // e1: 1 stack
    expect(b.ctx.status(e0, 'jq:embers')!.stacks).toBe(3);
    expect(b.ctx.status(e1, 'jq:embers')!.stacks).toBe(1);
    b.st.units[0].energy = 100;
    enemyAvHigh(b, e0);
    enemyAvHigh(b, e1);
    b.st.log.length = 0;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    // Equalized to 3 then the ultimate's talent hit adds 1 → 4 on both enemies.
    expect(b.ctx.status(e0, 'jq:embers')!.stacks).toBe(4);
    expect(b.ctx.status(e1, 'jq:embers')!.stacks).toBe(4);
    const state = b.st.units[0].mods[0] as { zoneLeft: number; zoneTriggers: number };
    expect(state.zoneLeft).toBe(3);
    for (const e of enemies) {
      const zone = b.ctx.status(e, 'jq:zone')!;
      expect(zone.stats!.ULT_VULN).toBeCloseTo(0.15, 6);
    }
    const s0 = b.ctx.stats(0);
    const boost = Math.min(2.4, 0.6 * Math.floor((s0.EHR! - 0.8) / 0.15 + 1e-9));
    const ultHit = hitsNamed(b, '鼎陣妙法，奇正相生')[0];
    expect(num(ultHit, 'base')).toBeCloseTo(atk + b.defs[0].base.ATK * boost, 2);
    expect(num(ultHit, 'vuln')).toBeGreaterThanOrEqual(0.15); // Zone opens before the damage
    // Zone proc on enemy turn start (60% base chance, guaranteed with high EHR), max 6 triggers.
    b.st.log.length = 0;
    for (let k = 0; k < 7; k++) {
      b.st.units[e0].av = 0;
      b.st.units[0].av = 1e9;
      b.st.units[e1].av = 1e9;
      advance(b, basicDriver((bb, u) => ({ ability: 'basic', targets: bb.ctx.isEnemy(u) ? [] : bb.ctx.enemiesOf(u).slice(0, 1) })));
      if (k === 0) expect(state.zoneTriggers).toBe(1);
    }
    expect(state.zoneTriggers).toBe(6);
  });

  it('Zone lasts 3 turns (ticks at Jiaoqiu turn start) and closes when exhausted; E1 gives allies +40% DMG vs 燼煨 enemies and talent-triggered applications add +1 stack; E2 multiplies 燼煨 Burn by 4; E4 reduces enemy ATK 15% in the Zone', () => {
    const b = createSimulation({ team: [{ characterId: '1218', technique: false, eidolon: 4, relics: relicEhr(2.0) }, { characterId: '1102', technique: false }], enemies: [enemyDef('501211002', { count: 1 })] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { zoneLeft: number };
    // E1: skill main gets skill 1 + talent (1+1 E1 extra) = 3; basic gets 1+1 = 2.
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    expect(b.ctx.status(e, 'jq:embers')!.stacks).toBe(2);
    // E1 team aura: Seele deals +40% DMG to a 燼煨 enemy.
    const seeleHit = b.ctx.hit(1, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(seeleHit.breakdown.dmgBoost).toBeGreaterThanOrEqual(0.4);
    b.st.units[0].energy = 100;
    enemyAvHigh(b, e);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const zone = b.ctx.status(e, 'jq:zone')!;
    expect(zone.stats!.ATK_P).toBeCloseTo(-0.15, 6);
    expect(state.zoneLeft).toBe(3);
    // Countdown at Jiaoqiu's own turn starts.
    for (let k = 0; k < 3; k++) {
      b.st.units[0].av = 0;
      b.st.units[1].av = 1e9;
      advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    }
    expect(state.zoneLeft).toBe(0);
    expect(b.ctx.status(e, 'jq:zone')).toBeUndefined();
  });

  it('Burn ticks at enemy turn start for 180% ATK; E2 raises the 燼煨 DoT multiplier by 300% (×4); E6 raises the cap to 9, adds 3% all-RES down per stack, and transfers stacks to the lowest-stack enemy on death', () => {
    const tick = (eidolon: number) => {
      const b = createSimulation({ team: [{ characterId: '1218', technique: false, eidolon, relics: relicEhr(0.2) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
      const e = b.defs.findIndex((d) => d.side === 'enemy');
      b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
      b.st.log.length = 0;
      b.st.units[e].av = 0;
      b.st.units[0].av = 1e9;
      advance(b, basicDriver((bb, u) => ({ ability: 'basic', targets: bb.ctx.isEnemy(u) ? [] : bb.ctx.enemiesOf(u).slice(0, 1) })));
      return { b, e, atk: b.ctx.stats(0).ATK! };
    };
    const t0 = tick(0);
    const burn0 = hitsNamed(t0.b, '燼煨')[0];
    expect(num(burn0, 'base')).toBeCloseTo(t0.atk * 1.8, 2);
    const t2 = tick(2);
    const burn2 = hitsNamed(t2.b, '燼煨')[0];
    expect(num(burn2, 'base')).toBeCloseTo(t2.atk * 1.8 * 4, 2);

    const b = createSimulation({ team: [{ characterId: '1218', technique: false, eidolon: 6, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    for (let k = 0; k < 6; k++) b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]); // 2 per basic (E1+extra) → cap 9
    expect(b.ctx.status(e0, 'jq:embers')!.stacks).toBe(9);
    expect((b.ctx.status(e0, 'jq:embers')!.stats!.RES_PEN ?? 0) * 9).toBeCloseTo(0.27, 6);
    const beforeE1 = b.ctx.status(e1, 'jq:embers')?.stacks ?? 0;
    expect(beforeE1).toBe(0);
    b.ctx.hit(0, e0, { element: 'Fire', kind: 'basic', baseOverride: 1e9 });
    expect(b.ctx.alive(e0)).toBe(false);
    expect(b.ctx.status(e1, 'jq:embers')!.stacks).toBe(9); // transferred and capped
  });

  it('technique (field): 100% ATK Fire to all enemies and 1 燼煨 (100% base chance); A4 舉炊: EHR above 80% grants +60% ATK per 15% over (max +240%) as a base multiplier', () => {
    const b = createSimulation({ team: [{ characterId: '1218', technique: true, relics: relicEhr(0.2) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const techHit = b.st.log.find((x) => x.kind === 'hit')!;
    expect(num(techHit, 'base')).toBeCloseTo(atk * 1.0, 2);
    expect(b.ctx.status(e, 'jq:embers')!.stacks).toBe(1);

    // EHR: trace 28% + relic 70% = 98% → 1 step above 80% → +60% ATK.
    const b2 = createSimulation({ team: [{ characterId: '1218', technique: false, relics: relicEhr(0.7) }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e2 = b2.defs.findIndex((d) => d.side === 'enemy');
    const s = b2.ctx.stats(0);
    const hit = b2.ctx.hit(0, e2, { element: 'Fire', kind: 'basic', scaling: { ATK: 1.5 } })[0];
    expect(hit.breakdown.base).toBeCloseTo(1.5 * (s.ATK! + b2.defs[0].base.ATK * 0.6), 2);
  });
});

describe('Lingsha kit (浮元 summon, AoE heal, 醇醉, E1–E6)', () => {
  const fuyuanIdx = (b: { defs: { summon?: boolean; master?: number; kit: { id: string } }[] }, master = 0): number =>
    b.defs.findIndex((d) => d.summon && d.master === master && d.kit.id === 'lingsha-fuyuan');

  it('skill: 80% ATK AoE Fire, heals all allies 14% ATK+420, summons 浮元 (3 actions, 90 SPD) and advances it 20%; further skills add 3 actions up to 5', () => {
    const b = createSimulation({ team: [{ characterId: '1222', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    enemyAvHigh(b, e);
    const maxHp = b.st.units[0].maxHp;
    b.st.units[0].hp = maxHp * 0.3;
    b.st.units[0].energy = 0;
    const r = advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(r.kind).toBe('action');
    const hit = hitsNamed(b, '識煙飛彩')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 0.8, 2);
    expect(b.st.units[0].energy).toBeCloseTo(30, 4);
    expect(b.st.units[0].hp).toBeGreaterThan(maxHp * 0.3);
    const fy = fuyuanIdx(b);
    expect(fy).toBeGreaterThan(0);
    expect(b.ctx.stats(fy).SPD!).toBeCloseTo(90, 6);
    expect((b.st.units[fy].mods[0] as { actions: number }).actions).toBe(3);
    expect(b.st.units[fy].av).toBeCloseTo((10000 / 90) * 0.8, 2);
    // Another skill extends 浮元's action count to 5 (max).
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    expect((b.st.units[fy].mods[0] as { actions: number }).actions).toBe(5);
  });

  it('浮元 action: AoE 75% ATK Fire FUA + extra 75% hit on a Fire-weak/tough target, cleanses 1 debuff from every ally, heals all allies 12% ATK+360, and consumes one action count; it disappears at 0', () => {
    const b = createSimulation({ team: [{ characterId: '1222', technique: true }], enemies: [enemyDef('1002011')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const fy = fuyuanIdx(b);
    expect(fy).toBeGreaterThan(0);
    expect((b.st.units[fy].mods[0] as { actions: number }).actions).toBe(3);
    // Dummy debuff on Lingsha to verify the cleanse.
    b.ctx.apply(0, { id: 'test:debuff', name: '測試負面', kind: 'debuff', turns: 2 }, e);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.4;
    b.st.log.length = 0;
    b.st.units[fy].av = 0;
    b.st.units[0].av = 1e9;
    b.st.units[e].av = 1e9;
    advance(b, basicDriver((bb, u) => {
      const own = bb.ctx.def(u).kit.decide?.(bb.ctx, u);
      return own ?? { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
    }));
    const aoe = hitsNamed(b, '浮元·煙斜霧橫')[0];
    const extra = hitsNamed(b, '浮元·追加攻擊')[0];
    expect(num(aoe, 'base')).toBeCloseTo(atk * 0.75, 2);
    expect(extra).toBeTruthy();
    expect(num(extra, 'base')).toBeCloseTo(atk * 0.75, 2);
    expect(b.ctx.status(0, 'test:debuff')).toBeUndefined();
    expect(b.st.units[0].hp).toBeGreaterThan(b.st.units[0].maxHp * 0.4);
    expect((b.st.units[fy].mods[0] as { actions: number }).actions).toBe(2);
    // Consume remaining actions: after the last one 浮元 is inactive.
    const st = b.st.units[fy].mods[0] as { actions: number };
    st.actions = 1;
    b.ctx.touch(fy);
    b.st.units[fy].av = 0;
    b.st.units[0].av = 1e9;
    advance(b, basicDriver((bb, u) => {
      const own = bb.ctx.def(u).kit.decide?.(bb.ctx, u);
      return own ?? { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
    }));
    expect(st.actions).toBe(0);
    expect(b.ctx.stats(fy).SPD!).toBeCloseTo(0, 6);
  });

  it('ultimate: applies 醇醉 (+25% Break DMG taken, 2 turns) to all enemies, deals 150% ATK AoE Fire, heals all allies 12% ATK+360 and advances 浮元 100%; E2 gives all allies +40% Break Effect for 3 turns; E4 heals the lowest-HP ally 40% ATK on 浮元 action', () => {
    const b = createSimulation({ team: [{ characterId: '1222', technique: true, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const fy = fuyuanIdx(b);
    b.st.units[fy].av = 100;
    b.st.units[0].energy = 110;
    enemyAvHigh(b, e);
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    const off = b.ctx.status(e, 'ling:intox')!;
    // E3 raises ultimate to Lv 12 → 27% Break DMG taken
    expect(off.stats!.BREAK_VULN).toBeCloseTo(0.27, 6);
    expect(off.remaining).toBe(2);
    expect(num(hitsNamed(b, '幔亭繚霞')[0], 'base')).toBeCloseTo(atk * 1.62, 2);
    expect(b.st.units[fy].av).toBeCloseTo(0, 3); // advanced 100%
    // E2 (eidolon 4 includes E2): all allies +40% BE for 3 turns.
    expect(b.ctx.status(0, 'ling:e2')!.stats!.BE).toBeCloseTo(0.4, 6);
    expect(b.ctx.status(0, 'ling:e2')!.remaining).toBe(3);
    // E4 is eidolon 4: 浮元 action heals the lowest-HP ally an extra 40% ATK.
    b.st.units[0].hp = b.st.units[0].maxHp * 0.2;
    b.st.log.length = 0;
    b.st.units[fy].av = 0;
    b.st.units[0].av = 1e9;
    advance(b, basicDriver((bb, u) => {
      const own = bb.ctx.def(u).kit.decide?.(bb.ctx, u);
      return own ?? { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
    }));
    expect(hitsNamed(b, '浮元·煙斜霧橫').length).toBe(1);
    expect(b.st.units[0].hp).toBeGreaterThan(b.st.units[0].maxHp * 0.2);
  });

  it('E4 heals the ally with the lowest current HP (not the lowest HP percentage)', () => {
    // Both wear a +15 HP head piece so the pools are large enough for the heals to land uncapped.
    const head = { pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const }] };
    const b = createSimulation({ team: [{ characterId: '1222', technique: true, eidolon: 4, relics: head }, { characterId: '1102', technique: false, relics: head }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const fy = fuyuanIdx(b);
    const atk = b.ctx.stats(0).ATK!;
    const ohb = b.ctx.stats(0).OHB ?? 0; // A4 朱燎 scales Outgoing Healing Boost with Break Effect
    // Lingsha has the lower HP percentage; Seele has slightly fewer current HP, a higher percentage
    // and enough headroom below her max HP for both heals to land uncapped.
    b.st.units[0].hp = b.st.units[0].maxHp * 0.3;
    b.st.units[1].hp = b.st.units[0].hp - 40;
    expect(b.st.units[1].hp / b.st.units[1].maxHp).toBeGreaterThan(b.st.units[0].hp / b.st.units[0].maxHp);
    expect(b.st.units[1].maxHp - b.st.units[1].hp).toBeGreaterThan(900);
    const hp0 = [b.st.units[0].hp, b.st.units[1].hp];
    b.ctx.touch(0);
    b.ctx.touch(1);
    b.st.log.length = 0;
    b.st.units[fy].av = 0;
    enemyAvHigh(b, e);
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 1e9;
    advance(b, basicDriver((bb, u) => {
      const own = bb.ctx.def(u).kit.decide?.(bb.ctx, u);
      return own ?? { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
    }));
    expect(hitsNamed(b, '浮元·煙斜霧橫').length).toBe(1);
    const talentHeal = b.st.units[0].hp - hp0[0];
    expect(talentHeal).toBeGreaterThan(0);
    expect(b.st.units[1].hp - hp0[1]).toBeCloseTo(talentHeal + 0.4 * atk * (1 + ohb), 2);
  });

  it('E1: +50% Break Efficiency and breaking an enemy reduces its DEF by 20% for 2 turns; E6: 4 extra 50% ATK/5-toughness hits on 浮元 actions and enemies have −20% all-RES while 浮元 is active', () => {
    const b = createSimulation({ team: [{ characterId: '1222', technique: true, eidolon: 6 }], enemies: [enemyDef('1002011')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.stats(0).BREAK_EFF).toBeCloseTo(0.5, 6);
    // Break the enemy with direct toughness damage from Lingsha.
    b.ctx.toughness(0, e, 200, 'Fire');
    expect(b.ctx.unit(e).broken).toBe(true);
    expect(b.ctx.status(e, 'ling:e1')!.stats!.DEF_P).toBeCloseTo(-0.2, 6);
    const fy = fuyuanIdx(b);
    // E6 extra hits when 浮元 acts.
    b.st.log.length = 0;
    b.st.units[fy].av = 0;
    b.st.units[0].av = 1e9;
    b.st.units[e].av = 1e9;
    advance(b, basicDriver((bb, u) => {
      const own = bb.ctx.def(u).kit.decide?.(bb.ctx, u);
      return own ?? { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
    }));
    const extra = hitsNamed(b, '浮元·餘香');
    expect(extra.length).toBe(4);
    expect(num(extra[0], 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 0.5, 2);
    // E6 aura: Seele-like other ally hits get +20% RES PEN while 浮元 active (check Lingsha's own hit).
    const hit = b.ctx.hit(0, e, { element: 'Fire', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.resPen).toBeGreaterThanOrEqual(0.2);
  });

  it('talent A6 遺爇: when an ally takes damage while someone is ≤60% HP, 浮元 attacks immediately without consuming an action count (2-turn cooldown); A2: basic additionally restores 10 Energy; A4 朱燎: ATK/OHB scale with Break Effect', () => {
    const b = createSimulation({ team: [{ characterId: '1222', technique: true, eidolon: 0 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const fy = fuyuanIdx(b);
    const state = b.st.units[0].mods[0] as { a6Cd: number };
    expect(b.ctx.status(0, 'ling:zhu')!.stats!.ATK_P).toBeCloseTo(0.373 * 0.25, 4);
    expect(b.ctx.status(0, 'ling:zhu')!.stats!.OHB).toBeCloseTo(0.373 * 0.1, 4);
    b.st.units[1].hp = b.st.units[1].maxHp * 0.5; // Seele ≤60%
    b.st.log.length = 0;
    // Enemy hits Seele → A6 triggers immediately.
    b.ctx.hit(e, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 });
    expect(hitsNamed(b, '浮元·煙斜霧橫').length).toBe(1);
    expect((b.st.units[fy].mods[0] as { actions: number }).actions).toBe(3); // no action consumed
    expect(state.a6Cd).toBe(2);
    // Cooldown prevents another immediate trigger.
    b.ctx.hit(e, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 });
    expect(hitsNamed(b, '浮元·煙斜霧橫').length).toBe(1);
    // A2: basic restores 20 + extra 10 Energy.
    b.st.units[0].energy = 0;
    enemyAvHigh(b, e);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(b.st.units[0].energy).toBeCloseTo(30, 4);
  });
});
