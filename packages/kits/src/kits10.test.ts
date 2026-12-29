import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.01, ...over });
const relicEhr = (value: number) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const relicBe = (value: number) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'BE' as const, value }] }] });
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === name);
const safeBasic = (): Driver => ({
  ults: () => [],
  action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }),
});
const arcanaCount = (b: { st: { units: { mods: unknown[] }[] } }, self = 0, e = 1): number =>
  ((b.st.units[self].mods[0] as { arcana: Record<string, number> }).arcana[String(e)] ?? 0);

describe('Black Swan kit (奧跡, 揭露, DoT shred, E1–E6, enhanced)', () => {
  it('battle start: A4 65% base chance applies 1 奧跡 (guaranteed with high EHR); technique makes a halving chain of 150% base-chance attempts; 奧跡 is a DoT status with a detonation payload', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, eidolon: 0, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0, seed: 1 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(arcanaCount(b, 0, e)).toBe(1);
    const st = b.ctx.status(e, 'bs:arcana')!;
    expect(st.kind).toBe('dot');
    expect(st.dot!.element).toBe('Wind');
    expect(st.dot!.noAutoTick).toBe(true);
    expect(st.stacks).toBe(1);

    const t = createSimulation({ team: [{ characterId: '1307', technique: true, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0, seed: 1 });
    const te = t.defs.findIndex((d) => d.side === 'enemy');
    // 150% then 75% base chance both land with this EHR; the chain halves each time plus A4's extra stack.
    expect(arcanaCount(t, 0, te)).toBeGreaterThanOrEqual(3);
    expect((t.st.units[0].mods[0] as { tech: boolean }).tech).toBe(false);
    expect(logText(t)).toContain('秘技');
  });

  it('base basic/skill: basic rolls 1+per-DoT-type 奧跡; skill hits target+adjacent for 90% ATK, applies DEF −20.8% for 3 turns and extra 奧跡 per DoT type (A2) on the main target', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    const atk = b.ctx.stats(0).ATK!;
    // A4 gave each enemy 1 奧跡 at battle start.
    expect(arcanaCount(b, 0, e0)).toBe(1);
    expect(arcanaCount(b, 0, e1)).toBe(1);
    // Basic vs a target with an existing DoT type: base 65% roll + one extra roll for Lightning.
    b.ctx.apply(e0, { id: 'test:shock', name: '觸電', kind: 'dot', turns: 3, dot: { element: 'Lightning', scaling: { ATK: 1 } } }, 0);
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]);
    expect(arcanaCount(b, 0, e0)).toBe(3); // 1 + basic + extra Lightning roll
    const basicHit = hitsNamed(b, '洞見，緘默的黎明')[0];
    expect(num(basicHit, 'base')).toBeCloseTo(atk * 0.6, 3); // basic Lv 6 = 60%
    // Skill on e0 (e1 is adjacent)
    b.st.log.length = 0;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e0]);
    expect(arcanaCount(b, 0, e0)).toBe(5); // +1 skill +1 A2 Lightning (basic already gave extras)
    expect(arcanaCount(b, 0, e1)).toBe(2); // +1 skill only (A2 is main target only)
    const main = hitsNamed(b, '失墜，偽神的黃昏')[0];
    expect(num(main, 'base')).toBeCloseTo(atk * 0.9, 3);
    const adj = hitsNamed(b, '失墜，偽神的黃昏·相鄰')[0];
    expect(num(adj, 'base')).toBeCloseTo(atk * 0.9, 3);
    for (const e of enemies) expect(b.ctx.status(e, 'bs:defdown')!.stats!.DEF_P).toBeCloseTo(-0.208, 6);
    expect(b.ctx.status(e0, 'bs:defdown')!.remaining).toBe(3);
  });

  it('奧跡 ticks at the enemy turn start: ATK × (240% + 12% per stack), resets to 1 then talent may add 1; ≥3 stacks splashes 180% to adjacent targets; ≥7 stacks ignores 20% DEF', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    const atk = b.ctx.stats(0).ATK!;
    for (let k = 0; k < 5; k++) b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]);
    expect(arcanaCount(b, 0, e0)).toBe(6); // 1 (A4) + 5 basics
    expect(arcanaCount(b, 0, e1)).toBe(1);
    b.st.log.length = 0;
    b.st.units[e0].av = 0;
    advance(b, safeBasic());
    const tick = hitsNamed(b, '奧跡')[0];
    expect(num(tick, 'base')).toBeCloseTo(atk * (2.4 + 0.12 * 6), 2);
    // reset to 1, then the Arcana tick's own 65% roll adds 1
    expect(arcanaCount(b, 0, e0)).toBe(2);
    // splash (>=3): adjacent takes 180% ATK DoT and gets a 65% chance for +1 Arcana
    const splash = hitsNamed(b, '奧跡·相鄰')[0];
    expect(num(splash, 'base')).toBeCloseTo(atk * 1.8, 3);
    expect(arcanaCount(b, 0, e1)).toBe(2);
  });

  it('Epiphany: all enemies get 揭露 (TURN_VULN +25% only during their own turn); 奧跡 does not reset once per Epiphany; E1/E4/E6 and enhanced variants', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, eidolon: 6, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    // Put 6 Arcana: 1 (A4) + 5 basics (each +1, plus one extra for E1? no DoT types yet so 1 each)
    for (let k = 0; k < 5; k++) b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    const n0 = arcanaCount(b, 0, e);
    expect(n0).toBeGreaterThanOrEqual(6); // E6 may add extra layers
    // Before Epiphany: no E1 status for Wind because Arcana alone is not Wind Shear.
    expect(b.ctx.status(e, 'bs:e1:Wind')).toBeUndefined();
    // Ult in the window
    b.st.units[0].energy = 120;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    const epi = b.ctx.status(e, 'bs:epiphany')!;
    // E5: ultimate Lv 12 → 27% TURN_VULN
    expect(epi.stats!.TURN_VULN).toBeCloseTo(0.27, 6);
    expect(epi.stats!.EFFECT_RES_DOWN).toBeCloseTo(0.1, 6); // E4
    // Epiphany makes Arcana count as Wind/Physical/Fire/Lightning DoTs → E1 shreds all four (if E1 owned; here e0 only, add eidolon? eidolon 6 includes E1 yes)
    for (const el of ['Wind', 'Physical', 'Fire', 'Lightning']) {
      expect((b.ctx.status(e, `bs:e1:${el}`)!.stats as Record<string, number>)[`${el}_RES_PEN`]).toBeCloseTo(0.25, 6);
    }
    // Outside the enemy's turn the Epiphany vulnerability does not apply.
    expect(b.ctx.hit(0, e, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.vuln).toBeCloseTo(0, 6);
    // Enemy turn 1: Arcana ticks with +25% vuln; stacks do NOT reset (base: once per Epiphany).
    b.st.log.length = 0;
    b.st.units[e].av = 0;
    advance(b, safeBasic());
    const tick1 = hitsNamed(b, '奧跡')[0];
    expect(num(tick1, 'vuln')).toBeCloseTo(0.27, 6);
    // E3 (included in E6): talent Lv 12 → 264% + 13.2% per stack
    expect(num(tick1, 'base')).toBeCloseTo(atk * (2.64 + 0.132 * n0), 2);
    // kept stacks + talent roll (+ E6 extra layer possibly) → at least 7
    expect(arcanaCount(b, 0, e)).toBeGreaterThanOrEqual(7);
  });

  it('E2 spreads 6 奧跡 to adjacent enemies when an enemy with 奧跡 is defeated; enhanced basic/skill use the enhanced A2 (5 stacks after an attack) and A4 DEF shred', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, eidolon: 2, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e0]);
    const before = arcanaCount(b, 0, e1);
    b.ctx.hit(0, e0, { element: 'Wind', kind: 'basic', baseOverride: 1e9 });
    expect(b.ctx.alive(e0)).toBe(false);
    expect(arcanaCount(b, 0, e1)).toBe(before + 6);

    const enh = createSimulation({ team: [{ characterId: '1307', technique: false, enhanced: true, relics: relicEhr(2.0) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true, startEnergyRatio: 0 });
    const een = enh.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [h0, h1] = een;
    // Enhanced A4: entering battle also applies the Skill DEF down.
    expect(enh.ctx.status(h0, 'bs:defdown')).toBeTruthy();
    expect(arcanaCount(enh, 0, h0)).toBe(1);
    // Enhanced basic: no direct Arcana, but enhanced A2 adds 5 stacks after the attack (65% base chance, guaranteed here).
    enh.defs[0].kit.abilities.basic.use(enh.ctx, 0, [h0]);
    expect(arcanaCount(enh, 0, h0)).toBe(6);
    enh.defs[0].kit.abilities.skill.use(enh.ctx, 0, [h0]);
    expect(arcanaCount(enh, 0, h1)).toBe(6); // both hit by the AoE attack → A2 5 stacks each
    expect(enh.ctx.status(h1, 'bs:defdown')).toBeTruthy();
  });

  it('enhanced talent halves 奧跡 after its tick (not reset to 1) and always ignores 20% DEF; enhanced Epiphany prevents halving while active; enhanced A6 is a team-wide DMG aura based on Effect Hit Rate', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, enhanced: true, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    // 1 (A4) + 5 (enhanced basic A2) + 5 (second) = 11
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    expect(arcanaCount(b, 0, e)).toBe(11);
    b.st.log.length = 0;
    b.st.units[e].av = 0;
    advance(b, safeBasic());
    const tick = hitsNamed(b, '奧跡')[0];
    expect(num(tick, 'base')).toBeCloseTo(atk * (2.4 + 0.12 * 11), 2); // enhanced table: base 240% + 12%/stack
    // halve 11 → ceil(11/2) = 6, then the tick's own talent roll +1 (and possible extra layer)
    expect(arcanaCount(b, 0, e)).toBeGreaterThanOrEqual(7);
    expect(arcanaCount(b, 0, e)).toBeLessThanOrEqual(8);
    // Always 20% DEF ignore (compare defMulti with def * 0.8).
    const def = b.ctx.stats(e).DEF!;
    const scale = 200 + 10 * b.defs[0].level;
    expect(num(tick, 'defMulti')).toBeCloseTo(scale / (def * 0.8 + scale), 4);

    // Team aura: seele gets +60% × EHR (capped 72%) DMG.
    const mk = (enhanced: boolean) => createSimulation({
      team: [{ characterId: '1307', technique: false, enhanced, relics: relicEhr(0.5) }, { characterId: '1102', technique: false }],
      enemies: [enemyDef()],
    }, { log: false, startEnergyRatio: 0 });
    const on = mk(true);
    const off = mk(false);
    const e1 = on.defs.findIndex((d) => d.side === 'enemy');
    const e2 = off.defs.findIndex((d) => d.side === 'enemy');
    const onBoost = on.ctx.hit(1, e1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const offBoost = off.ctx.hit(1, e2, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(onBoost - offBoost).toBeCloseTo(0.36, 6); // EHR 0.1 trace + 0.5 relic = 0.6 × 60%
  });

  it('enhanced E2 enters with 30 Arcana, E1 counts Arcana as all four DoTs without Epiphany, every DoT hit procs the talent, and E6 doubles layers with an 80 cap (overcap removed after the damage tick)', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, enhanced: true, eidolon: 2, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0, seed: 1 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // A4 1 + enhanced E2 30.
    expect(arcanaCount(b, 0, e)).toBe(31);
    // Enhanced talent: Arcana counts as all four DoT types even without Epiphany.
    for (const el of ['Wind', 'Physical', 'Fire', 'Lightning']) {
      expect((b.ctx.status(e, `bs:e1:${el}`)!.stats as Record<string, number>)[`${el}_RES_PEN`]).toBeCloseTo(0.25, 6);
    }
    // Every DoT damage instance taken has a 65% base chance for +1 Arcana (guaranteed with high EHR).
    const before = arcanaCount(b, 0, e);
    b.ctx.hit(0, e, { element: 'Lightning', kind: 'dot', baseOverride: 1 });
    expect(arcanaCount(b, 0, e)).toBe(before + 1);

    // Enhanced E6: cap 80, every applied layer adds one more layer.
    const six = createSimulation({ team: [{ characterId: '1307', technique: false, enhanced: true, eidolon: 6, relics: relicEhr(2.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0, seed: 1 });
    const e6 = six.defs.findIndex((d) => d.side === 'enemy');
    expect(six.ctx.status(e6, 'bs:arcana')!.maxStacks).toBe(80);
    // A4 1 → +2; E2 30 → +60.
    expect(arcanaCount(six, 0, e6)).toBe(62);
    // Each enhanced Basic triggers A2's 5 layers → +10 each.
    six.defs[0].kit.abilities.basic.use(six.ctx, 0, [e6]);
    expect(arcanaCount(six, 0, e6)).toBe(72);
    six.defs[0].kit.abilities.basic.use(six.ctx, 0, [e6]);
    expect(arcanaCount(six, 0, e6)).toBe(82); // over the 80 cap until the Arcana damage tick
    six.st.log.length = 0;
    six.ctx.emit({ type: 'turnStart', unit: e6, extra: false });
    const atk = six.ctx.stats(0).ATK!;
    const tick = hitsNamed(six, '奧跡')[0];
    // E6 includes E3/E5: enhanced talent Lv12 → 264% + 13.2% per stack, using all 82 stacks.
    expect(num(tick, 'base')).toBeCloseTo(atk * (2.64 + 0.132 * 82), 2);
    // 82 halves to 41; the tick's own talent roll adds 1 layer (+1 extra from enhanced E6) → 43.
    expect(arcanaCount(six, 0, e6)).toBe(43);
  });

  it('enhanced Epiphany gives all-damage VULN (+20% with E4), E4 restores 8 Energy at every Epiphany target turn start and death; E2 no longer spreads on death', () => {
    const b = createSimulation({ team: [{ characterId: '1307', technique: false, enhanced: true, eidolon: 4, relics: relicEhr(2.0) }], enemies: [enemyDef(), enemyDef()] }, { log: true, startEnergyRatio: 0, seed: 1 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const epi = b.ctx.status(e0, 'bs:epiphany')!;
    expect(epi.stats!.VULN).toBeCloseTo(0.25 + 0.2, 6); // ult 25% + enhanced E4 20%
    expect(epi.stats!.TURN_VULN).toBeUndefined();
    expect(epi.stats!.EFFECT_RES_DOWN).toBeUndefined();
    // Outside the enemy's turn the vulnerability still applies.
    expect(b.ctx.hit(0, e0, { element: 'Wind', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.vuln).toBeCloseTo(0.45, 6);
    // E4 energy triggers every turn start (no once-per-Epiphany limit).
    b.st.units[0].energy = 0;
    b.ctx.emit({ type: 'turnStart', unit: e0, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(8, 6);
    b.ctx.emit({ type: 'turnStart', unit: e0, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(16, 6);
    // E2 no longer spreads 6 Arcana on death: neighbor count stays unchanged after e0 dies.
    const neighborBefore = arcanaCount(b, 0, e1);
    b.ctx.hit(0, e0, { element: 'Wind', kind: 'basic', baseOverride: 1e9 });
    expect(b.ctx.alive(e0)).toBe(false);
    expect(arcanaCount(b, 0, e1)).toBe(neighborBefore);
  });
});

describe('Firefly kit (完全燃燒, enhanced attacks, Fire weakness, Super Break, E1–E6, enhanced)', () => {
  it('technique adds Fire weakness for 2 turns to all enemies each wave and deals 200% ATK Fire damage; talent restores Energy to 50% at battle start', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: true }], enemies: [enemyDef('501211002')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    expect(b.st.units[0].energy).toBeCloseTo(120, 6); // 50% of 240
    expect(b.ctx.unit(e).extraWeaknesses).toContain('Fire');
    expect(b.ctx.status(e, 'ff:weak')!.remaining).toBe(2);
    const tech = b.st.log.find((x) => x.kind === 'hit');
    expect(num(tech!, 'base')).toBeCloseTo(atk * 2.0, 3);
    expect(logText(b)).toContain('火屬性弱點');
  });

  it('normal skill: costs 40% max HP, restores 60% max Energy (fixed), deals 200% ATK and advances the next action by 25%', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false }], enemies: [enemyDef('501211002')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const maxHp = b.st.units[0].maxHp;
    b.st.units[0].energy = 0;
    const r = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('action');
    if (r.kind === 'action') expect(r.ability).toBe('skill');
    expect(b.st.units[0].hp).toBeCloseTo(maxHp * 0.6, 4);
    expect(b.st.units[0].energy).toBeCloseTo(144, 4); // 60% of 240
    const hit = hitsNamed(b, '指令-天火轟擊')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 2.0, 3);
    // Next action value = full bar × (1 − 25% advance)
    expect(b.st.units[0].av).toBeCloseTo((10000 / b.ctx.stats(0).SPD!) * 0.75, 3);
  });

  it('ultimate enters 完全燃燒: +60 flat SPD, +30% RES, 100% action advance, 70-SPD countdown; enhanced skill heals 25%, implants Fire weakness and scales with Break Effect', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false }], enemies: [enemyDef('501211002')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 240;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    const state = b.st.units[0].mods[0] as { combust: boolean };
    expect(state.combust).toBe(true);
    expect(b.ctx.status(0, 'ff:combust')!.stats!.SPD_C).toBeCloseTo(60, 6);
    expect(b.ctx.status(0, 'ff:combust')!.stats!.RES).toBeCloseTo(0.3, 6);
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(104 + 5 + 60, 4); // base + trace + flat combustion
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    const cd = b.defs.findIndex((d) => d.summon && d.master === 0 && d.kit.id === 'ff-countdown');
    expect(cd).toBeGreaterThan(0);
    expect(b.ctx.stats(cd).SPD!).toBeCloseTo(70, 6);
    expect(b.st.units[cd].av).toBeCloseTo(10000 / 70, 4);
    // During Combustion the ultimate cannot be recast.
    expect(b.defs[0].kit.ultOptions!(b.ctx, 0)).toEqual([]);
    // Enhanced skill in the Combustion: 25% heal, Fire weakness, 200% + 20% BE×100% main damage
    b.st.sp = 3;
    const r2 = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'enhSkill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r2.kind).toBe('action');
    expect(b.ctx.unit(e).extraWeaknesses).toContain('Fire');
    const be = b.ctx.stats(0).BE!;
    const hit = hitsNamed(b, '火螢Ⅳ型-死星過載')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * (2.0 + 0.2 * Math.min(be, 3.6)), 2);
    expect(b.st.sp).toBe(2); // E0 enhanced skill costs 1 SP
  });

  it('enhanced basic: heals 20% max HP, deals 200% ATK and converts its toughness reduction into Super Break (enhanced β: 100%/150% at 150%/300% BE); E1 makes enhanced skill free and ignore 15% DEF', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false, enhanced: true, eidolon: 1, relics: relicBe(1.2) }], enemies: [enemyDef('1002011')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const be = b.ctx.stats(0).BE!;
    expect(be).toBeCloseTo(0.373 + 1.2 + 0.25, 6); // trace + relic + enhanced A2 in Combustion
    b.st.units[e].broken = true;
    b.st.units[e].toughness = 0;
    b.st.sp = 0;
    // E1: enhanced skill is free at 0 SP and ignores 15% DEF.
    const r = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'enhSkill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('action');
    const skill = hitsNamed(b, '火螢Ⅳ型-死星過載')[0];
    expect(num(skill, 'base')).toBeCloseTo(atk * (2.0 + 0.2 * Math.min(be, 3.6)), 2);
    const def = b.ctx.stats(e).DEF!;
    const scale = 200 + 10 * b.defs[0].level;
    expect(num(skill, 'defMulti')).toBeCloseTo(scale / (def * 0.85 + scale), 4);
    // Super Break (enhanced β at BE ≥ 150%: 100%): base = breakBase(80) × (toughness 30 × 1.5 / 10) × (1 + BE)
    const sb = hitsNamed(b, '超擊破')[0];
    const expected = b.ctx.rules.breakBase(80) * ((30 * 1.5) / 10) * (1 + be) * 1.0;
    expect(num(sb, 'base')).toBeCloseTo(expected, 1);
    expect(b.st.sp).toBe(0);
  });

  it('E2/A2: breaking or killing with an enhanced attack grants an extra turn (once per turn, E2) and the enhanced A2 delays the countdown 10% (max 3 per Combustion); countdown exit removes Combustion', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false, enhanced: true, eidolon: 2 }], enemies: [enemyDef('501211002')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const state = b.st.units[0].mods[0] as { combust: boolean; delayUsed: number; e2Ready: boolean };
    const cd = b.defs.findIndex((d) => d.summon && d.master === 0 && d.kit.id === 'ff-countdown');
    // Enemy has 30 toughness; enhanced skill implants Fire weakness before dealing 45 toughness → breaks.
    b.st.sp = 3;
    b.st.log.length = 0;
    const r = advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'enhSkill', targets: [e] } : { ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('action');
    expect(state.delayUsed).toBe(1);
    expect(state.e2Ready).toBe(false);
    expect(logText(b)).toContain('完全燃燒倒計時延後');
    expect(logText(b)).toContain('立即獲得額外回合');
    // Extra turn: Firefly acts again immediately.
    const r2 = advance(b, { ults: () => [], action: (_bb, u) => ({ ability: 'enhBasic', targets: b.ctx.enemiesOf(u).slice(0, 1) }) });
    expect(r2.kind).toBe('action');
    if (r2.kind === 'action') expect(r2.unit).toBe(0);
    // Advance until the countdown acts and Combustion ends.
    let guard = 0;
    while (state.combust && guard++ < 60) {
      advance(b, { ults: () => [], action: (_bb, u) => { const own = b.ctx.def(u).kit.decide?.(b.ctx, u); return own ?? { ability: 'basic', targets: b.ctx.enemiesOf(u).slice(0, 1) }; } });
    }
    expect(state.combust).toBe(false);
    expect(b.ctx.status(0, 'ff:combust')).toBeUndefined();
    expect(b.ctx.stats(0).SPD!).toBeCloseTo(104 + 5, 4);
    expect(logText(b)).toContain('完全燃燒倒計時結束');
    void cd;
  });

  it('E4/E6: in Combustion Effect RES +50% on top of the talent (+30%) and +20% Fire RES PEN; talent damage reduction scales up as HP falls and maxes below 20% HP', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // Damage reduction: 0 at full HP; at 20% HP → 40% max (talent Lv10 col0 = 40%)
    expect(b.ctx.hit(e, 0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgReduction).toBeCloseTo(0, 6);
    b.st.units[0].hp = b.st.units[0].maxHp * 0.2;
    // E6 includes E5: talent Lv 12 → max DR 44%
    expect(b.ctx.hit(e, 0, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgReduction).toBeCloseTo(0.44, 6);
    // Combustion status: E4 +50% RES + talent 30% RES = 80%; E6 RES_PEN +20%.
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const st = b.ctx.status(0, 'ff:combust')!;
    // E5: talent Lv 12 → +34% RES, plus E4 +50% = 84%
    expect(st.stats!.RES).toBeCloseTo(0.34 + 0.5, 6);
    expect(st.stats!.RES_PEN).toBeCloseTo(0.2, 6);
  });

  it('E2: killing an enemy with an enhanced attack grants an extra turn; technique and enhanced skill apply Fire weakness to adjacent enemies too when enhanced', () => {
    const b = createSimulation({ team: [{ characterId: '1310', technique: false, enhanced: true, eidolon: 2 }], enemies: [enemyDef('501211002', { count: 2, hpMult: 0.01 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const [e0, e1] = enemies;
    b.st.units[0].energy = 240;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    b.st.log.length = 0;
    advance(b, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'enhSkill', targets: [e0] } : { ability: 'basic', targets: b.ctx.enemiesOf(u).slice(0, 1) }) });
    expect(b.ctx.unit(e0).extraWeaknesses).toContain('Fire');
    expect(b.ctx.unit(e1).extraWeaknesses).toContain('Fire');
    expect(logText(b)).toContain('立即獲得額外回合');
  });
});
