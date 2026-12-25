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
const basicDriver = (): Driver => ({ ults: () => [], action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }) });
const ultDriver = (unit: number): Driver => ({ ults: (b) => { const c = b.defs[unit].kit.ultOptions?.(b.ctx, unit) ?? []; return c.map((x) => ({ ...x, unit })); }, action: () => ({ ability: 'basic', targets: [] }) });

describe('Argenti kit (90/180 Energy ultimates, per-hit energy/升格, E1–E6)', () => {
  it('normal ult: usable at 90 Energy, costs 90, hits all enemies for 160% Lv10, grants energy/升格 per enemy hit; A4 grants 2 fixed energy per entering enemy at battle start', () => {
    const b = createSimulation({ team: [{ characterId: '1302', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = enemyIndices(b);
    expect(b.st.units[0].energy).toBeCloseTo(6, 6); // A4: 3 enemies × 2
    for (const e of enemies) b.st.units[e].av = 1e9;
    park(b, 0);
    b.st.units[0].energy = 90;
    const atk = b.ctx.stats(0).ATK!;
    const r = advance(b, ultDriver(0));
    expect(r).toMatchObject({ kind: 'ult', ability: 'ult' });
    const hits = hitsNamed(b, '駐於花庭，賜與盡美');
    expect(hits.length).toBe(3);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(atk * 1.6, 2);
    // 90 − 90 + 5 (ult) + 3×3 (talent) = 14.
    expect(b.st.units[0].energy).toBeCloseTo(14, 2);
    expect(b.ctx.status(0, 'argenti:ascension')!.stacks).toBe(3);
    expect(b.ctx.stats(0).CR!).toBeCloseTo(0.05 + 3 * 0.025, 6);
  });

  it('enhanced ult at 180: 280% AoE + 6 extra 95% hits, costs 180; E2 +40% ATK with ≥3 enemies; E6 ignores 30% DEF on ult', () => {
    const b = createSimulation({ team: [{ characterId: '1302', technique: false, eidolon: 6 }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = enemyIndices(b);
    for (const e of enemies) {
      b.st.units[e].hp = 1e12;
      b.st.units[e].maxHp = 1e12;
      b.st.units[e].av = 1e9;
    }
    park(b, 0);
    b.st.units[0].energy = 180;
    // E6 includes E3/E5: ult Lv12 → main 172.8% × 1.75 = 302.4%; extra 172.8% × 0.59375 = 102.6%.
    const atkBefore = b.ctx.stats(0).ATK!;
    const r = advance(b, ultDriver(0));
    expect(r).toMatchObject({ kind: 'ult', ability: 'enhancedUlt' });
    const atkAfter = b.ctx.stats(0).ATK!;
    expect(atkAfter).toBeCloseTo(atkBefore + b.defs[0].base.ATK! * 0.4, 2); // E2 with 3 enemies (+40% base ATK)
    const main = hitsNamed(b, '駐「我」華庭，授予至勳');
    expect(main.length).toBe(3);
    for (const h of main) expect(num(h, 'base')).toBeCloseTo(atkAfter * 3.024, 2);
    const extra = hitsNamed(b, '駐「我」華庭，授予至勳·額外');
    expect(extra.length).toBe(6);
    for (const h of extra) expect(num(h, 'base')).toBeCloseTo(atkAfter * 1.026, 2);
    // E6: DEF multiplied by 0.7. Attacker level 80 scale = 1000; target DEF = 10 × (85 + 20) = 1050.
    const expectedDefMulti = 1000 / (1050 * 0.7 + 1000);
    expect(num(main[0], 'defMulti')).toBeCloseTo(expectedDefMulti, 6);
    // Talent counts each unique enemy hit once per attack (3 AoE targets; the 6 random extras are the same targets): +9 energy, +3 stacks.
    expect(b.st.units[0].energy).toBeCloseTo(5 + 9, 2);
    // E4 battle start +2, then 3 unique targets → 5 stacks.
    expect(b.ctx.status(0, 'argenti:ascension')!.stacks).toBe(5);
  });

  it('E1 gives +4% CRIT DMG per 升格 stack; A2 grants 1 stack at turn start; E4 starts with 2 stacks and raises cap to 12; A6 +15% DMG vs ≤50% HP enemies', () => {
    const e1 = createSimulation({ team: [{ characterId: '1302', technique: false, eidolon: 1 }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    e1.st.units[0].energy = 0;
    park(e1, 0);
    // Skill Lv10 hits 2 enemies → +2 升格 (A2 also +1 at turn start).
    advance(e1, basicDriver());
    expect(e1.ctx.status(0, 'argenti:ascension')!.stacks).toBe(2);
    const atk1 = e1.ctx.stats(0).ATK!;
    park(e1, 0);
    advance(e1, basicDriver());
    // Turn start +1, basic hits 1 → 4 stacks.
    expect(e1.ctx.status(0, 'argenti:ascension')!.stacks).toBe(4);
    expect(e1.ctx.stats(0).CD!).toBeCloseTo(0.5 + 0.16, 6); // 50% base + 4×4% (E1)
    expect(e1.ctx.stats(0).CR!).toBeCloseTo(0.05 + 4 * 0.025, 6);
    expect(atk1).toBeGreaterThan(0);

    const e4 = createSimulation({ team: [{ characterId: '1302', technique: false, eidolon: 4 }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: false, startEnergyRatio: 0 });
    expect(e4.ctx.status(0, 'argenti:ascension')!.stacks).toBe(2);
    expect(e4.ctx.status(0, 'argenti:ascension')!.maxStacks).toBe(12);

    const a6 = createSimulation({ team: [{ characterId: '1302', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [ae] = enemyIndices(a6);
    a6.st.units[ae].hp = 0.5 * a6.st.units[ae].maxHp;
    a6.ctx.touch(ae);
    park(a6, 0);
    advance(a6, basicDriver());
    expect(num(hitsNamed(a6, '芬芳一現')[0], 'dmgBoost')).toBeCloseTo(0.144 + 0.15, 6);
    a6.st.units[ae].hp = 0.8 * a6.st.units[ae].maxHp;
    a6.ctx.touch(ae);
    park(a6, 0);
    advance(a6, basicDriver());
    expect(num(hitsNamed(a6, '芬芳一現')[1], 'dmgBoost')).toBeCloseTo(0.144, 6);
  });

  it('technique: 80% ATK Physical AoE and restores 15 Energy; skill is 120% AoE and grants per-hit energy/stacks', () => {
    const b = createSimulation({ team: [{ characterId: '1302', technique: true }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const atk = b.ctx.stats(0).ATK!;
    const tech = hitsNamed(b, '純粹高潔宣言');
    expect(tech.length).toBe(2);
    for (const h of tech) expect(num(h, 'base')).toBeCloseTo(atk * 0.8, 2);
    // 15 from technique + A4 2 per enemy (4) = 19.
    expect(b.st.units[0].energy).toBeCloseTo(19, 2);
    const enemies = enemyIndices(b);
    for (const e of enemies) b.st.units[e].av = 1e9;
    park(b, 0);
    const eBefore = b.st.units[0].energy;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [enemies[0]] }) });
    expect(num(hitsNamed(b, '公正，此處盛放')[0], 'base')).toBeCloseTo(atk * 1.2, 2);
    expect(b.st.units[0].energy).toBeCloseTo(eBefore + 2 * 3 + 30, 2);
    expect(b.ctx.status(0, 'argenti:ascension')!.stacks).toBe(3);
  });
});

describe('Yunli kit (block/taunt counters 斬/滅, talent counter, 120/240 Energy ult)', () => {
  it('skill heals 30% ATK + 200 and deals 120% main / 60% adjacent (Toughness 20/10 each)', () => {
    const b = createSimulation({ team: [{ characterId: '1221', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const [a, m, c] = enemyIndices(b);
    for (const e of [a, m, c]) {
      b.st.units[e].av = 1e9;
      b.st.units[e].extraWeaknesses = [...b.st.units[e].extraWeaknesses, 'Physical'];
      b.ctx.touch(e);
    }
    const atk = b.ctx.stats(0).ATK!;
    const maxHp = b.ctx.stats(0).HP!;
    b.st.units[0].hp = 500;
    b.ctx.touch(0);
    park(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [m] }) });
    expect(b.st.units[0].hp).toBeCloseTo(500 + 0.3 * atk + 200, 1);
    expect(num(hitsNamed(b, '飛鋏震赫')[0], 'base')).toBeCloseTo(atk * 1.2, 2);
    const adj = hitsNamed(b, '飛鋏震赫·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) expect(num(h, 'base')).toBeCloseTo(atk * 0.6, 2);
    expect(b.st.units[m].toughness).toBeLessThan(b.defs[m].enemy!.maxToughness);
    expect(b.st.units[0].hp).toBeLessThan(maxHp);
  });

  it('talent: being attacked restores 15 fixed Energy and counters the attacker + adjacent with 120%/60% (A3 +30% ATK for 1 turn)', () => {
    const b = createSimulation({ team: [{ characterId: '1221', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const [a, m, c] = enemyIndices(b);
    for (const e of [a, m, c]) b.st.units[e].av = 1e9;
    b.st.units[0].energy = 0;
    const atk0 = b.ctx.stats(0).ATK!;
    // Enemy in the middle attacks Yunli directly.
    b.ctx.attack(m, 0, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'test');
    expect(b.ctx.status(0, 'yunli:atk')!.stats!.ATK_P).toBeCloseTo(0.3, 6);
    const atk1 = b.ctx.stats(0).ATK!;
    expect(atk1).toBeCloseTo(atk0 + b.defs[0].base.ATK! * 0.3, 2);
    expect(num(hitsNamed(b, '閃鑠·反擊')[0], 'base')).toBeCloseTo(atk1 * 1.2, 2);
    const adj = hitsNamed(b, '閃鑠·反擊·相鄰');
    expect(adj.length).toBe(2);
    for (const h of adj) expect(num(h, 'base')).toBeCloseTo(atk1 * 0.6, 2);
    // Being hit restores 10 (rules hit energy) + 15 fixed from talent.
    expect(b.st.units[0].energy).toBeCloseTo(25, 2);
  });

  it('ult at 120 Energy: Block grants taunt, 20% DMG reduction, control immunity; next enemy attack triggers 勘破•滅 (220% + 110% adj + 6×72%) with +100% CRIT DMG and removes Block', () => {
    const b = createSimulation({
      team: [{ characterId: '1221', technique: false }, { characterId: '1102', technique: false }],
      enemies: [enemyDef('501211002', { count: 2 })],
    }, { log: true, startEnergyRatio: 0 });
    const [e1, e2] = enemyIndices(b);
    for (const e of [e1, e2]) b.st.units[e].av = 1e9;
    b.st.units[0].energy = 120;
    park(b, 0);
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r).toMatchObject({ kind: 'ult', ability: 'ult' });
    expect(b.st.units[0].energy).toBeCloseTo(5, 2); // 120−120+5
    expect(b.ctx.status(0, 'yunli:block')!.stats!.DMG_REDUCTION).toBeCloseTo(0.2, 6);
    expect(b.ctx.taunt(0)).toBe(true);
    expect(b.ctx.status(e1, 'yunli:taunt')).toBeTruthy();
    expect(b.ctx.status(e2, 'yunli:taunt')).toBeTruthy();
    // Control immunity while Block is active.
    b.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, e1);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    // Enemy attacks Yunli directly: 20% reduced damage, then 勘破•滅 counter.
    const hp0 = b.st.units[0].hp;
    const atk0 = b.ctx.stats(0).ATK!;
    b.ctx.attack(e1, 0, { element: 'Physical', kind: 'basic', baseOverride: 1000 }, 'basic', 'test');
    const inc = b.st.log.filter((x) => x.kind === 'hit' && str(x, 'name') === 'test');
    expect(num(inc[0], 'dmgReduction')).toBeCloseTo(0.2, 6);
    expect(b.st.units[0].hp).toBeLessThan(hp0);
    const slay = hitsNamed(b, '勘破•滅');
    expect(slay.length).toBe(1);
    const atk1 = b.ctx.stats(0).ATK!;
    expect(atk1).toBeGreaterThan(atk0);
    expect(num(slay[0], 'base')).toBeCloseTo(atk1 * 2.2, 2);
    expect(num(slay[0], 'critDmg')).toBeCloseTo(0.5 + 1.0, 6);
    const slayAdj = hitsNamed(b, '勘破•滅·相鄰');
    expect(slayAdj.length).toBe(1);
    expect(num(slayAdj[0], 'base')).toBeCloseTo(atk1 * 1.1, 2);
    const extra = hitsNamed(b, '勘破•滅·追加');
    expect(extra.length).toBe(6);
    for (const h of extra) expect(num(h, 'base')).toBeCloseTo(atk1 * 0.72, 2);
    expect(b.ctx.status(0, 'yunli:block')).toBeUndefined();
    expect(b.ctx.status(e1, 'yunli:taunt')).toBeUndefined();
    expect(b.ctx.taunt(0)).toBe(false);
  });

  it('Block expires at the end of the next turn and auto-counters 勘破•斬; A2 makes the next 斬 become 滅', () => {
    const b = createSimulation({
      team: [{ characterId: '1221', technique: false }, { characterId: '1102', technique: false }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    b.st.units[e].av = 1e9;
    b.st.units[0].energy = 120;
    park(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    // Ally (Seele) takes a turn; Block expires at that turn's end without being attacked.
    park(b, 1);
    advance(b, basicDriver());
    const slash = hitsNamed(b, '勘破•斬');
    expect(slash.length).toBe(1);
    expect(num(slash[0], 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 2.2, 2);
    expect(b.ctx.status(0, 'yunli:block')).toBeUndefined();
    expect((b.st.units[0].mods[0] as { nextSlashSlay: boolean }).nextSlashSlay).toBe(true);

    // Second Block: since A2 flag is set, the auto counter becomes 勘破•滅 with extra hits.
    b.st.units[0].energy = 120;
    park(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    park(b, 1);
    advance(b, basicDriver());
    expect(hitsNamed(b, '勘破•斬').length).toBe(1);
    expect(hitsNamed(b, '勘破•滅').length).toBe(1);
    expect(hitsNamed(b, '勘破•滅·追加').length).toBe(6);
    expect((b.st.units[0].mods[0] as { nextSlashSlay: boolean }).nextSlashSlay).toBe(false);
  });

  it('E2 ignores 20% DEF on counters; E4 gives +50% RES for 1 turn after 斬/滅; E6 counters enemies attacking allies during Block and adds CRIT Rate +15% / Physical RES PEN +20%', () => {
    const e2 = createSimulation({ team: [{ characterId: '1221', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e2e] = enemyIndices(e2);
    highEnemies(e2, [e2e]);
    e2.ctx.attack(e2e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    const hit2 = hitsNamed(e2, '閃鑠·反擊')[0];
    expect(num(hit2, 'defMulti')).toBeCloseTo(1000 / (1050 * 0.8 + 1000), 6);

    const e4 = createSimulation({
      team: [{ characterId: '1221', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    const [e4e] = enemyIndices(e4);
    highEnemies(e4, [e4e]);
    e4.st.units[0].energy = 120;
    e4.st.units[e4e].hp = 1e9;
    e4.st.units[e4e].maxHp = 1e9;
    park(e4, 0);
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    e4.ctx.attack(e4e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    expect(e4.ctx.status(0, 'yunli:e4')!.stats!.RES).toBeCloseTo(0.5, 6);
    expect(e4.ctx.status(0, 'yunli:e4')!.remaining).toBe(1);

    const e6 = createSimulation({
      team: [{ characterId: '1221', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    const [e6e] = enemyIndices(e6);
    for (const i of enemyIndices(e6)) { e6.st.units[i].hp = 1e9; e6.st.units[i].maxHp = 1e9; }
    e6.st.units[e6e].av = 1e9;
    e6.st.units[0].energy = 120;
    park(e6, 0);
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    // Enemy attacks Seele (not Yunli): E6 still triggers 勘破•滅 and removes Block.
    const seeleHp = e6.st.units[1].hp;
    e6.ctx.attack(e6e, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 }, 'basic', 'test');
    expect(e6.st.units[1].hp).toBeLessThan(seeleHp);
    const slay = hitsNamed(e6, '勘破•滅');
    expect(slay.length).toBe(1);
    expect(e6.ctx.status(0, 'yunli:block')).toBeUndefined();
    // E6 includes E3/E5: ult Lv12 → 237.6% main, 118.8% adj, 77.76% extra; E6 adds +15% CR / +20% RES PEN; E1 adds +20% dmg & 9 extra hits.
    const atk = e6.ctx.stats(0).ATK!;
    expect(num(slay[0], 'base')).toBeCloseTo(atk * 2.376, 2);
    expect(num(slay[0], 'critRate')).toBeCloseTo(0.05 + 0.067 + 0.15, 6);
    expect(num(slay[0], 'dmgBoost')).toBeCloseTo(0.2, 6);
    expect(hitsNamed(e6, '勘破•滅·追加').length).toBe(9);
  });

  it('technique: immediately uses 勘破•滅 on a random enemy with +80% DMG; E6 Block makes enemy AI attacks hit Yunli (taunt)', () => {
    const t = createSimulation({ team: [{ characterId: '1221', technique: true }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const slay = hitsNamed(t, '勘破•滅');
    expect(slay.length).toBe(1);
    expect(num(slay[0], 'dmgBoost')).toBeCloseTo(0.8, 6);
    expect(hitsNamed(t, '勘破•滅·追加').length).toBe(6);

    const b = createSimulation({
      team: [{ characterId: '1221', technique: false }, { characterId: '1102', technique: false }],
      enemies: [enemyDef()],
    }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    b.st.units[0].energy = 120;
    b.st.units[e].av = 0;
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 1e9;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    // Enemy acts: taunt forces the AI (not our target list) onto Yunli and triggers 勘破•滅.
    b.st.units[e].av = 0;
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 1e9;
    const r = advance(b, autoDriver({ ults: 'never' }));
    expect(r.kind).toBe('action');
    expect(b.st.units[0].hp).toBeLessThan(b.st.units[0].maxHp);
    expect(b.st.units[1].hp).toBe(b.st.units[1].maxHp);
    expect(hitsNamed(b, '勘破•滅').length).toBe(1);
  });
});

function highEnemies(b: { st: { units: { av: number }[] } }, list: number[]): void {
  for (const e of list) b.st.units[e].av = 1e9;
}

describe('Jade kit (Debt Collector, 當品 stacks, charge follow-up)', () => {
  it('skill: 收債人 gains +30 SPD for 3 Jade turns (manual countdown), only one target; Jade herself gets no SPD; duration ticks at Jade turn start', () => {
    const b = createSimulation({ team: [{ characterId: '1314', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    expect(b.ctx.stats(1).SPD!).toBeCloseTo(115, 6);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const c = b.ctx.status(1, 'jade:collector')!;
    expect(c.stats!.SPD_C).toBeCloseTo(30, 6);
    expect(c.remaining).toBe(3);
    expect(c.manualTurns).toBe(true);
    expect(b.ctx.stats(1).SPD!).toBeCloseTo(145, 6);
    // Jade cannot use the skill while a Collector exists; options only have basic.
    expect(b.defs[0].kit.options!(b.ctx, 0).every((o) => o.ability === 'basic')).toBe(true);
    // Three Jade turn starts: 3 → 2 → 1 → removed.
    park(b, 0);
    advance(b, basicDriver());
    expect(b.ctx.status(1, 'jade:collector')!.remaining).toBe(2);
    park(b, 0);
    advance(b, basicDriver());
    expect(b.ctx.status(1, 'jade:collector')!.remaining).toBe(1);
    park(b, 0);
    advance(b, basicDriver());
    expect(b.ctx.status(1, 'jade:collector')).toBeUndefined();
    expect(b.ctx.stats(1).SPD!).toBeCloseTo(115, 6);

    // Self-target: no SPD_C and no HP cost on attack.
    const s = createSimulation({ team: [{ characterId: '1314', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    s.defs[0].kit.abilities.skill.use(s.ctx, 0, [0]);
    expect(s.ctx.status(0, 'jade:collector')!.stats?.SPD_C).toBeUndefined();
    expect(s.ctx.stats(0).SPD!).toBeCloseTo(103, 6);
  });

  it('Collector attack: 25% ATK additional per enemy hit, 2% max HP cost once per attack, 1 charge per hit; A2 +3 當品 at Collector turn start', () => {
    const b = createSimulation({ team: [{ characterId: '1314', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = enemyIndices(b);
    for (const e of enemies) b.st.units[e].av = 1e9;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const seeleMax = b.st.units[1].maxHp;
    park(b, 1);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [enemies[0]] }) });
    const add = hitsNamed(b, '收債人·附加');
    expect(add.length).toBe(1);
    expect(num(add[0], 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 0.25, 2);
    expect(b.st.units[1].hp).toBeCloseTo(seeleMax - 0.02 * seeleMax, 1);
    expect(b.ctx.status(0, 'jade:charge')!.stacks).toBe(1);
    expect(b.ctx.status(0, 'jade:stacks')!.stacks).toBe(5); // battle start 2 enemies + A2 Collector turn start 3

    // Multi-target attack: additional on each target, HP cost only once, one charge each.
    b.st.units[1].hp = seeleMax;
    b.ctx.touch(1);
    (b.st.units[0].mods[0] as { charge: number }).charge = 0;
    b.ctx.attack(1, enemies, { element: 'Quantum', kind: 'basic', baseOverride: 100 }, 'basic', 'test');
    expect(hitsNamed(b, '收債人·附加').length).toBe(1 + 2);
    expect(b.st.units[1].hp).toBeCloseTo(seeleMax - 0.02 * seeleMax, 1);
    expect(b.ctx.status(0, 'jade:charge')!.stacks).toBe(2);
  });

  it('8 charges launch the AoE FUA (120% Lv10, grants 5 當品, no charge from itself); ult boosts the next 2 FUA multipliers by +80%; E1 adds +32% FUA DMG and extra charge at 1/2 hit targets', () => {
    const b = createSimulation({ team: [{ characterId: '1314', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e] = enemyIndices(b);
    highEnemies(b, [e]);
    b.st.units[0].energy = 140;
    park(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(num(hitsNamed(b, '墮此欲淵，立此獄契')[0], 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 2.4, 2);
    // Ult hit 1 enemy → 1 charge. Set charge to 7, then Collector attacks to reach 8 → FUA.
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    (b.st.units[0].mods[0] as { charge: number }).charge = 7;
    b.st.units[0].energy = 0;
    park(b, 1);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    const fua = hitsNamed(b, '剔爍之牙');
    expect(fua.length).toBe(1);
    const jadeAtk = b.ctx.stats(0).ATK!;
    // 120% + 80% ult boost = 200%.
    expect(num(fua[0], 'base')).toBeCloseTo(jadeAtk * 2.0, 2);
    expect(b.ctx.status(0, 'jade:stacks')!.stacks).toBe(5 + 3 + 1); // FUA +5, Collector turn start +3, battle start +1
    expect(b.ctx.status(0, 'jade:charge')).toBeUndefined();
    expect(b.st.units[0].energy).toBeCloseTo(10, 3); // FUA energy 10

    const e1 = createSimulation({ team: [{ characterId: '1314', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e1e] = enemyIndices(e1);
    highEnemies(e1, [e1e]);
    e1.defs[0].kit.abilities.skill.use(e1.ctx, 0, [1]);
    park(e1, 1);
    advance(e1, { ults: () => [], action: () => ({ ability: 'basic', targets: [e1e] }) });
    // E1: +2 extra charge for hitting 1 enemy → 1 + 2 = 3 charges; FUA dmg +32% (plus 22.4% Quantum trace).
    expect(e1.ctx.status(0, 'jade:charge')!.stacks).toBe(3);
    e1.ctx.queueFua(0, 'fua', []);
    // Drain queued FUA by starting next turn.
    e1.st.units[0].av = 1e9;
    e1.st.units[1].av = 1e9;
    e1.st.units[e1e].av = 0;
    advance(e1, basicDriver());
    const f1 = hitsNamed(e1, '剔爍之牙')[0];
    expect(f1).toBeTruthy();
    expect(num(f1, 'dmgBoost')).toBeCloseTo(0.224 + 0.32, 6);
  });

  it('當品 stacks: each gives +2.4% CRIT DMG (Lv10) and +0.5% ATK (A6); E2 +18% CR at ≥15 stacks; ult grants E4 12% DEF ignore 3 turns; E6 QRES PEN +20% and Jade becomes a Collector', () => {
    const b = createSimulation({ team: [{ characterId: '1314', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const state = b.st.units[0].mods[0] as { stacks: number };
    state.stacks = 0;
    b.ctx.touch(0);
    const atk0 = b.ctx.stats(0).ATK!;
    const cd0 = b.ctx.stats(0).CD!;
    state.stacks = 15;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).CD!).toBeCloseTo(cd0 + 15 * 0.024, 6);
    expect(b.ctx.stats(0).ATK!).toBeCloseTo(atk0 + (atk0 / 1.18) * 0.075, 2); // +15×0.5% ATK (trace ATK% = 18%)
    expect(b.ctx.stats(0).CR!).toBeCloseTo(0.05 + 0.18, 6);

    const e4 = createSimulation({ team: [{ characterId: '1314', technique: false, eidolon: 4 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e4e] = enemyIndices(e4);
    highEnemies(e4, [e4e]);
    e4.st.units[0].energy = 140;
    park(e4, 0);
    advance(e4, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(e4.ctx.status(0, 'jade:e4')!.stats!.DEF_PEN).toBeCloseTo(0.12, 6);
    expect(e4.ctx.status(0, 'jade:e4')!.remaining).toBe(3);
    // E4 includes E3: talent Lv12 → 132% FUA, but ult remains Lv10 240%.
    expect(num(hitsNamed(e4, '墮此欲淵，立此獄契')[0], 'base')).toBeCloseTo(e4.ctx.stats(0).ATK! * 2.4, 2);

    const e6 = createSimulation({ team: [{ characterId: '1314', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const [e6e] = enemyIndices(e6);
    highEnemies(e6, [e6e]);
    e6.defs[0].kit.abilities.skill.use(e6.ctx, 0, [1]);
    expect(e6.ctx.status(0, 'jade:collector')).toBeTruthy();
    expect(e6.ctx.stats(0).Quantum_RES_PEN!).toBeCloseTo(0.2, 6);
    // E6: Jade's own attack triggers Collector additional (no HP cost for Jade).
    const jadeHp = e6.st.units[0].hp;
    park(e6, 0);
    advance(e6, { ults: () => [], action: () => ({ ability: 'basic', targets: [e6e] }) });
    expect(hitsNamed(e6, '收債人·附加').length).toBe(1);
    expect(e6.st.units[0].hp).toBeCloseTo(jadeHp, 1);
  });

  it('battle start: +1 當品 per enemy entering and 50% advance; technique: 50% AoE and +15 stacks', () => {
    const b = createSimulation({ team: [{ characterId: '1314', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: false, startEnergyRatio: 0 });
    expect(b.ctx.status(0, 'jade:stacks')!.stacks).toBe(2);
    const spd = b.ctx.stats(0).SPD!;
    expect(b.st.units[0].av).toBeCloseTo(0.5 * (10000 / spd), 2);

    const t = createSimulation({ team: [{ characterId: '1314', technique: true }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const baseAtk = t.defs[0].base.ATK!;
    const expectedAtk = baseAtk * (1 + (t.defs[0].trace.ATK_P ?? 0) + 15 * 0.005);
    const hits = hitsNamed(t, '獵手的視界');
    expect(hits.length).toBe(2);
    for (const h of hits) expect(num(h, 'base')).toBeCloseTo(expectedAtk * 0.5, 2);
    expect(t.ctx.status(0, 'jade:stacks')!.stacks).toBe(15 + 2);
    expect(t.ctx.status(0, 'jade:charge')!.stacks).toBe(2);
  });
});
