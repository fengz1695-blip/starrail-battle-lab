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

describe('Sampo kit (Wind Shear, DOT_VULN ult, E1–E6)', () => {
  it('skill: 56% ATK main + 4 extra 56% hits (E1: 5 extra), each hit rolls 65% base chance Wind Shear (max 5 stacks, 4 turns with A2; 52% ATK at Lv10)', () => {
    const b = createSimulation({ team: [{ characterId: '1108', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '反覆橫跳的愛')[0], 'base')).toBeCloseTo(atk * 0.56, 2);
    const bounces = hitsNamed(b, '反覆橫跳的愛·彈射');
    expect(bounces.length).toBe(4);
    for (const h of bounces) expect(num(h, 'base')).toBeCloseTo(atk * 0.56, 2);
    const ws = b.ctx.status(e, 'sampo:windshear')!;
    expect(ws).toBeTruthy();
    expect(ws.stacks).toBe(5);
    expect(ws.maxStacks).toBe(5);
    expect(ws.remaining).toBe(4);
    expect(ws.dot!.element).toBe('Wind');
    expect(ws.dot!.scaling!.ATK).toBeCloseTo(0.52, 6);

    const e1 = createSimulation({ team: [{ characterId: '1108', technique: false, eidolon: 1 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e1e = enemyIndices(e1)[0];
    highEnemies(e1, [e1e]);
    forceRandom(e1, 0);
    advance(e1, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e1e] } : { ability: 'basic', targets: [] })));
    expect(hitsNamed(e1, '反覆橫跳的愛·彈射').length).toBe(5);
  });

  it('ultimate: 160% ATK AoE, 100% base chance DOT_VULN +30% for 2 turns, talent Wind Shear on each enemy, A4 restores 10 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1108', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const [e0, e1] = enemyIndices(b);
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e0, e1]);
    forceRandom(b, 0);
    b.st.units[0].energy = 120;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [e0] }) });
    expect(r.kind).toBe('ult');
    const hits = hitsNamed(b, '驚喜禮盒');
    expect(hits.length).toBe(2);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 1.6, 2);
    for (const e of [e0, e1]) {
      const dv = b.ctx.status(e, 'sampo:dotvuln')!;
      expect(dv).toBeTruthy();
      expect(dv.stats!.DOT_VULN).toBeCloseTo(0.3, 6);
      expect(dv.remaining).toBe(2);
      expect(b.ctx.status(e, 'sampo:windshear')!.stacks).toBe(1);
    }
    // Ultimate's own 5 Energy + A4 10 fixed = 15.
    expect(b.st.units[0].energy).toBeCloseTo(15, 3);
  });

  it('E4/E6: at 5 Wind Shear stacks each Skill hit detonates 8% of current Wind Shear damage; E6 raises the Wind Shear multiplier by 15%', () => {
    const b = createSimulation({ team: [{ characterId: '1108', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    const ws = b.ctx.status(e, 'sampo:windshear')!;
    // E6 includes E5 (+2 Talent): Lv12 scaling 57.2% × 1.15 = 65.78%.
    expect(ws.stacks).toBe(5);
    expect(ws.dot!.scaling!.ATK).toBeCloseTo(0.572 * 1.15, 6);
    // E6 also unlocks E1 (6 skill hits); hit 5 reaches 5 stacks and hit 6 detonates again.
    const det = hitsNamed(b, '風化·引爆');
    expect(det.length).toBe(2);
    for (const d of det) expect(num(d, 'base')).toBeCloseTo(atk * 0.572 * 1.15 * 5 * 0.08, 2);
  });

  it('E2 spreads 1 Wind Shear to all living enemies when a Wind-Sheared enemy dies; A6 reduces damage taken from Wind-Sheared enemies by 15%; technique delays all enemies 25%', () => {
    const b = createSimulation({ team: [{ characterId: '1108', technique: false, eidolon: 2 }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const [e0, e1] = enemyIndices(b);
    forceRandom(b, 0);
    b.ctx.apply(e0, { id: 'sampo:windshear', name: '風化', kind: 'dot', turns: 4, dot: { element: 'Wind', name: '風化', scaling: { ATK: 0.52 } } }, 0);
    b.st.units[e0].hp = 1;
    b.ctx.hit(0, e0, { element: 'Wind', kind: 'skill', baseOverride: 1e9 });
    expect(b.st.units[e0].alive).toBe(false);
    expect(b.ctx.status(e1, 'sampo:windshear')!.stacks).toBe(1);

    // A6: incoming damage from a Wind-Sheared enemy is reduced 15%.
    const a6 = createSimulation({ team: [{ characterId: '1108', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ae = enemyIndices(a6)[0];
    const noWs = a6.ctx.hit(ae, 0, { element: 'Physical', kind: 'basic', baseOverride: 1000 })[0];
    expect(noWs.breakdown.dmgReduction).toBeCloseTo(0, 6);
    a6.ctx.apply(ae, { id: 'sampo:windshear', name: '風化', kind: 'dot', turns: 4, dot: { element: 'Wind', name: '風化', scaling: { ATK: 0.52 } } }, 0);
    const withWs = a6.ctx.hit(ae, 0, { element: 'Physical', kind: 'basic', baseOverride: 1000 })[0];
    expect(withWs.breakdown.dmgReduction).toBeCloseTo(0.15, 6);

    // Technique (field): all enemies delayed 25%.
    const t = createSimulation({ team: [{ characterId: '1108', technique: true }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const te = enemyIndices(t)[0];
    const spd = t.ctx.stats(te).SPD!;
    expect(t.st.units[te].av).toBeCloseTo((10000 / spd) * 1.25, 3);
  });
});

describe('Yukong kit (鳴弦號令, ult CRIT buff, basic arrows, A2/E1/E2/E4/E6)', () => {
  it('skill: gains 2 鳴弦號令; while held all allies gain +80% ATK and +12% Imaginary DMG (A4); each ally turn end removes 1 stack except the turn Yukong used Skill', () => {
    const b = createSimulation(
      { team: [{ characterId: '1207', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true, startEnergyRatio: 0 },
    );
    const e = enemyIndices(b)[0];
    const atk0 = b.ctx.stats(0).ATK!;
    const allyAtk0 = b.ctx.stats(1).ATK!;
    const base0 = b.defs[0].base.ATK;
    const base1 = b.defs[1].base.ATK;
    expect(b.ctx.stats(0).Imaginary_DMG).toBeCloseTo(0.224 + 0.12, 6);
    expect(b.ctx.stats(1).Imaginary_DMG).toBeCloseTo(0.12, 6);
    highEnemies(b, [e]);
    b.st.units[1].av = 1e9;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [0] } : { ability: 'basic', targets: [] })));
    expect(b.ctx.status(0, 'yk:roar')!.stacks).toBe(2);
    expect((b.st.units[0].mods[0] as { roar: number }).roar).toBe(2);
    expect(b.ctx.stats(0).ATK! - atk0).toBeCloseTo(0.8 * base0, 3);
    expect(b.ctx.stats(1).ATK! - allyAtk0).toBeCloseTo(0.8 * base1, 3);

    // First ally turn end removes one stack (2 → 1).
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(b.ctx.status(0, 'yk:roar')!.stacks).toBe(1);
    // Second ally turn end removes the last stack and the ATK buff ends.
    b.st.units[1].av = 0;
    b.st.units[0].av = 1e9;
    advance(b, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [e] : [] })));
    expect(b.ctx.status(0, 'yk:roar')).toBeUndefined();
    expect(b.ctx.stats(1).ATK).toBeCloseTo(allyAtk0, 3);
  });

  it('ultimate: 380% ATK Imaginary; if holding 鳴弦號令 all allies gain CR +28% and CD +65% for 2 turns; no stacks = no CRIT buff; E6 grants 1 stack first so it always activates', () => {
    const b = createSimulation(
      { team: [{ characterId: '1207', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true, startEnergyRatio: 0 },
    );
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    expect(b.ctx.status(0, 'yk:roar')!.stacks).toBe(2);
    highEnemies(b, [e]);
    b.st.units[0].energy = 130;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    expect(num(hitsNamed(b, '貫雲飲羽')[0], 'base')).toBeCloseTo(atk * 3.8, 2);
    for (const i of [0, 1]) {
      const u = b.ctx.status(i, 'yk:ult')!;
      expect(u).toBeTruthy();
      expect(u.stats!.CR).toBeCloseTo(0.28, 6);
      expect(u.stats!.CD).toBeCloseTo(0.65, 6);
      expect(u.remaining).toBe(2);
    }

    const noStack = createSimulation({ team: [{ characterId: '1207', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ne = enemyIndices(noStack)[0];
    highEnemies(noStack, [ne]);
    noStack.st.units[0].energy = 130;
    advance(noStack, { ults: () => [{ unit: 0, ability: 'ult', targets: [ne] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(noStack.ctx.status(0, 'yk:ult')).toBeUndefined();
    expect(noStack.ctx.status(1, 'yk:ult')).toBeUndefined();
    expect(num(hitsNamed(noStack, '貫雲飲羽')[0], 'base')).toBeCloseTo(noStack.ctx.stats(0).ATK! * 3.8, 2);

    const e6 = createSimulation({ team: [{ characterId: '1207', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ee = enemyIndices(e6)[0];
    highEnemies(e6, [ee]);
    e6.st.units[0].energy = 130;
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [ee] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(e6.ctx.status(0, 'yk:roar')!.stacks).toBe(1);
    expect(e6.ctx.status(0, 'yk:ult')).toBeTruthy();
  });

  it('talent: basic extra 80% ATK and +100% Toughness, retriggering after 1 turn; A6 restores 2 Energy after allies act while holding stacks', () => {
    const b = createSimulation({ team: [{ characterId: '1207', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    const maxTough = b.defs[e].enemy!.maxToughness;
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '箭徹七札')[0], 'base')).toBeCloseTo(atk * 0.8, 2);
    expect(maxTough - b.ctx.unit(e).toughness).toBeCloseTo(20, 4);
    // Turn 2: on cooldown (no extra hit).
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(hitsNamed(b, '箭徹七札').length).toBe(1);
    // Turn 3: ready again.
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(hitsNamed(b, '箭徹七札').length).toBe(2);

    const a6 = createSimulation(
      { team: [{ characterId: '1207', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true, startEnergyRatio: 0 },
    );
    const ae = enemyIndices(a6)[0];
    highEnemies(a6, [ae]);
    a6.st.units[0].energy = 0;
    a6.st.units[0].av = 1e9;
    a6.st.units[1].av = 0;
    advance(a6, basicDriver((_bb, u) => ({ ability: 'basic', targets: u === 1 ? [ae] : [] })));
    expect(a6.st.units[0].energy).toBeCloseTo(2, 3);
    expect(a6.ctx.status(0, 'yk:roar')!.stacks).toBe(1);
  });

  it('A2 resists one debuff on a 2-turn cooldown; E1 gives all allies SPD +10% for 2 turns; E2 restores 5 Energy when an ally reaches max Energy (once per ally per ultimate)', () => {
    const b = createSimulation({ team: [{ characterId: '1207', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    forceRandom(b, 0.1);
    b.ctx.apply(0, { id: 'test:debuff', name: '測試減益', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, e);
    expect(b.ctx.status(0, 'test:debuff')).toBeUndefined();
    expect((b.st.units[0].mods[0] as { a2Cd: number }).a2Cd).toBe(2);
    forceRandom(b, 0.1);
    b.ctx.apply(0, { id: 'test:debuff', name: '測試減益', kind: 'debuff', stats: { ATK_P: -0.1 }, turns: 2 }, e);
    expect(b.ctx.status(0, 'test:debuff')).toBeTruthy();

    const e1 = createSimulation({ team: [{ characterId: '1207', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    for (const i of [0, 1]) {
      const buff = e1.ctx.status(i, 'yk:e1')!;
      expect(buff).toBeTruthy();
      expect(buff.stats!.SPD_P).toBeCloseTo(0.1, 6);
      expect(buff.remaining).toBe(2);
    }

    const e2 = createSimulation({ team: [{ characterId: '1207', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const ee = enemyIndices(e2)[0];
    highEnemies(e2, [ee]);
    e2.st.units[0].energy = 0;
    e2.st.units[1].energy = e2.defs[1].maxEnergy - 10;
    e2.ctx.gainEnergy(1, 10, '測試回能');
    expect(e2.st.units[1].energy).toBeCloseTo(e2.defs[1].maxEnergy, 4);
    expect(e2.st.units[0].energy).toBeCloseTo(5, 4);
    // Same ally cannot trigger again until Yukong uses her ultimate.
    e2.st.units[1].energy = e2.defs[1].maxEnergy - 5;
    e2.ctx.gainEnergy(1, 5, '測試回能2');
    expect(e2.st.units[0].energy).toBeCloseTo(5, 4);
    e2.st.units[0].energy = e2.defs[0].maxEnergy;
    advance(e2, { ults: () => [{ unit: 0, ability: 'ult', targets: [ee] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(Object.keys((e2.st.units[0].mods[0] as { e2Used: Record<string, boolean> }).e2Used).length).toBe(0);
    e2.st.units[1].energy = e2.defs[1].maxEnergy - 5;
    const before = e2.st.units[0].energy;
    e2.ctx.gainEnergy(1, 5, '測試回能3');
    expect(e2.st.units[0].energy - before).toBeCloseTo(5, 4);
  });

  it('E4: while holding 鳴弦號令 Yukong deals +30% DMG; technique grants 2 stacks at battle start', () => {
    const e0 = createSimulation({ team: [{ characterId: '1207', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e4 = createSimulation({ team: [{ characterId: '1207', technique: true, eidolon: 4 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const target0 = enemyIndices(e0)[0];
    const target4 = enemyIndices(e4)[0];
    const h0 = e0.ctx.hit(0, target0, { element: 'Imaginary', kind: 'skill', scaling: { ATK: 1 } })[0];
    const h4 = e4.ctx.hit(0, target4, { element: 'Imaginary', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(e4.ctx.status(0, 'yk:roar')!.stacks).toBe(2);
    expect(h4.breakdown.dmgBoost - h0.breakdown.dmgBoost).toBeCloseTo(0.3, 6);
  });
});

describe('Hook kit (Burn, enhanced skill, burning-target talent, E1–E6)', () => {
  it('skill: 240% ATK Fire and 100% base chance Burn (65% ATK, 2 turns); E2 extends Skill Burn to 3 turns', () => {
    const b = createSimulation({ team: [{ characterId: '1109', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, [e]);
    forceRandom(b, 0);
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] })));
    expect(num(hitsNamed(b, '嘿！記得虎克嗎')[0], 'base')).toBeCloseTo(atk * 2.4, 2);
    const burn = b.ctx.status(e, 'hook:burn')!;
    expect(burn).toBeTruthy();
    expect(burn.dot!.element).toBe('Fire');
    expect(burn.dot!.scaling!.ATK).toBeCloseTo(0.65, 6);
    expect(burn.remaining).toBe(2);

    const e2 = createSimulation({ team: [{ characterId: '1109', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e2e = enemyIndices(e2)[0];
    highEnemies(e2, [e2e]);
    forceRandom(e2, 0);
    advance(e2, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e2e] } : { ability: 'basic', targets: [] })));
    expect(e2.ctx.status(e2e, 'hook:burn')!.remaining).toBe(3);
  });

  it('ultimate: 400% ATK Fire, empowers the next Skill to 280% main + 80% adjacent (Toughness 20/10; E1 +20% DMG), A6 advances 20% and restores 5 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1109', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const es = enemyIndices(b);
    const [e0, e1, e2] = es;
    const atk = b.ctx.stats(0).ATK!;
    highEnemies(b, es);
    b.st.units[0].energy = 120;
    b.st.units[0].av = 100;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e1] }], action: () => ({ ability: 'basic', targets: [e1] }) });
    expect(r.kind).toBe('ult');
    expect(num(hitsNamed(b, '轟！飛來焰火')[0], 'base')).toBeCloseTo(atk * 4.0, 2);
    expect((b.st.units[0].mods[0] as { empowered: boolean }).empowered).toBe(true);
    expect(b.st.units[0].av).toBeCloseTo(100 - 0.2 * (10000 / b.ctx.stats(0).SPD!), 3);
    // Ult 5 + A6 5 = 10 (no burning talent trigger on an unburned target).
    expect(b.st.units[0].energy).toBeCloseTo(10, 3);

    forceRandom(b, 0);
    b.st.units[0].av = 0;
    advance(b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [e1] } : { ability: 'basic', targets: [] })));
    const main = hitsNamed(b, '嘿！記得虎克嗎·強化')[0];
    expect(num(main, 'base')).toBeCloseTo(atk * 2.8, 2);
    const adj = hitsNamed(b, '嘿！記得虎克嗎·強化·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) expect(num(h, 'base')).toBeCloseTo(atk * 0.8, 2);
    expect(b.ctx.status(e1, 'hook:burn')).toBeTruthy();
    expect(b.ctx.status(e0, 'hook:burn')).toBeUndefined();
    expect(b.ctx.status(e2, 'hook:burn')).toBeUndefined();
    expect((b.st.units[0].mods[0] as { empowered: boolean }).empowered).toBe(false);

    // E1: enhanced skill deals +20% DMG.
    const e1b = createSimulation({ team: [{ characterId: '1109', technique: false, eidolon: 1 }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const be = enemyIndices(e1b);
    highEnemies(e1b, be);
    e1b.st.units[0].energy = 120;
    advance(e1b, { ults: () => [{ unit: 0, ability: 'ult', targets: [be[1]] }], action: () => ({ ability: 'basic', targets: [be[1]] }) });
    forceRandom(e1b, 0);
    e1b.st.units[0].av = 0;
    advance(e1b, basicDriver((_bb, u) => (u === 0 ? { ability: 'skill', targets: [be[1]] } : { ability: 'basic', targets: [] })));
    const e1hit = hitsNamed(e1b, '嘿！記得虎克嗎·強化')[0];
    expect(num(e1hit, 'dmgBoost')).toBeCloseTo(0.2, 6);
  });

  it('talent/A2: attacking a Burning target adds 100% ATK Fire, restores 5 fixed Energy and heals 5% max HP; E6 adds +20% DMG vs Burning; E4 spreads Skill Burn to adjacent targets', () => {
    const b = createSimulation({ team: [{ characterId: '1109', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    const atk = b.ctx.stats(0).ATK!;
    const maxHp = b.st.units[0].maxHp;
    highEnemies(b, [e]);
    b.ctx.apply(e, { id: 'hook:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.65 } } }, 0);
    b.st.units[0].hp = 0.5 * maxHp;
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(num(hitsNamed(b, '火上加油')[0], 'base')).toBeCloseTo(atk * 1.0, 2);
    expect(b.st.units[0].hp).toBeCloseTo(0.55 * maxHp, 1);
    // Ult 5 + talent 5 + A6 5 = 15.
    expect(b.st.units[0].energy).toBeCloseTo(15, 3);

    const e6 = createSimulation({ team: [{ characterId: '1109', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e6e = enemyIndices(e6)[0];
    e6.ctx.apply(e6e, { id: 'hook:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.65 } } }, 0);
    const hit = e6.ctx.hit(0, e6e, { element: 'Fire', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.dmgBoost).toBeCloseTo(0.2, 6);

    const e4 = createSimulation({ team: [{ characterId: '1109', technique: false, eidolon: 4 }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const [x0, x1, x2] = enemyIndices(e4);
    highEnemies(e4, [x0, x1, x2]);
    forceRandom(e4, 0);
    e4.ctx.apply(x1, { id: 'hook:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.65 } } }, 0);
    e4.st.units[0].av = 0;
    advance(e4, basicDriver((_bb, u) => (u === 0 ? { ability: 'basic', targets: [x1] } : { ability: 'basic', targets: [] })));
    for (const a of [x0, x2]) {
      const burn = e4.ctx.status(a, 'hook:burn')!;
      expect(burn).toBeTruthy();
      // E4 includes E3 (Skill +2 → Lv12): Burn multiplier 71.5%.
      expect(burn.dot!.scaling!.ATK).toBeCloseTo(0.715, 6);
      expect(burn.remaining).toBe(3);
    }
  });

  it('A4: 35% chance to resist control effects; technique: one 50% Fire hit and 100% base chance 3-turn 50% Burn on all enemies', () => {
    const b = createSimulation({ team: [{ characterId: '1109', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = enemyIndices(b)[0];
    forceRandom(b, 0.1);
    b.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, e);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    forceRandom(b, 0.9);
    b.ctx.apply(0, { id: 'test:stun', name: '眩暈', kind: 'control', control: 'stun', turns: 1 }, e);
    expect(b.ctx.status(0, 'test:stun')).toBeTruthy();

    const t = createSimulation({ team: [{ characterId: '1109', technique: true, relics: relicEhr(1.0) }], enemies: [enemyDef('1002020', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const atk = t.ctx.stats(0).ATK!;
    const techHits = hitsNamed(t, '攻擊');
    expect(techHits.length).toBe(1);
    expect(num(techHits[0], 'base')).toBeCloseTo(atk * 0.5, 2);
    for (const te of enemyIndices(t)) {
      const burn = t.ctx.status(te, 'hook:burn')!;
      expect(burn).toBeTruthy();
      expect(burn.dot!.scaling!.ATK).toBeCloseTo(0.5, 6);
      expect(burn.remaining).toBe(3);
    }
  });
});
