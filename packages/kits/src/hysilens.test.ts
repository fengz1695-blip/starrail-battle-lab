import { beforeAll, describe, expect, it } from 'vitest';
import { advance, createBattle } from '../../engine/src/index.ts';
import { buildTeamDefs, SIM_RULES, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { hysilensKit } from './hysilens.ts';

const FIELD_DOT = '結界·噬魂';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});

/**
 * Same setup as `createSimulation`, but the enemy builds are rebound with Effect RES 0 before
 * techniques / battle start resolve, so Hysilens's 100% base-chance debuffs are deterministic.
 */
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies: SimConfig['enemies'] = [enemy()]) => {
  const defs = buildTeamDefs({ team, enemies });
  for (const d of defs) if (d.enemy) d.enemy.effectRes = 0;
  return createBattle(defs, { critMode: 'expectation', log: true, startSp: 3, startEnergyRatio: 0, ...opts }, SIM_RULES);
};

const hitsNamed = (b: ReturnType<typeof make>, name: string, from = 0) =>
  b.st.log.slice(from).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);

describe('Hysilens (1410)', () => {
  beforeAll(() => {
    KIT_BUILDERS['1410'] = hysilensKit;
  });

  it('A2: battle start opens a 3-turn Zone (+1 SP), debuffs enemies, and it expires at Hysilens\'s 3rd turn start', () => {
    const b = make([{ characterId: '1410', technique: false }], { startSp: 3 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const st = b.st.units[0].mods[0] as { fieldTurns: number };
    expect(st.fieldTurns).toBe(3);
    expect(b.st.sp).toBe(4); // startSp 3 + A2's 1 SP for opening the Zone
    expect(b.ctx.status(0, 'hysilens:field')?.remaining).toBe(3);
    expect(b.ctx.status(e, 'hysilens:field:atk')?.stats?.ATK_P).toBeCloseTo(-0.15, 6);
    expect(b.ctx.status(e, 'hysilens:field:def')?.stats?.DEF_P).toBeCloseTo(-0.25, 6); // Ultimate Lv 10
    // The debuffs reach the enemy's panel stats: ATK 12 × 0.85, DEF 1050 × 0.75.
    expect(b.ctx.stats(e).ATK).toBeCloseTo(12 * 0.85, 4);
    expect(b.ctx.stats(e).DEF).toBeCloseTo(1050 * 0.75, 4);

    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 1e9;
    for (const left of [2, 1]) {
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
      expect(st.fieldTurns).toBe(left);
      expect(b.ctx.status(0, 'hysilens:field')?.remaining).toBe(left);
      expect(b.ctx.status(e, 'hysilens:field:atk')?.remaining).toBe(left);
      expect(b.ctx.status(e, 'hysilens:field:def')?.remaining).toBe(left);
    }
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(st.fieldTurns).toBe(0);
    expect(b.ctx.status(0, 'hysilens:field')).toBeUndefined();
    expect(b.ctx.status(e, 'hysilens:field:atk')).toBeUndefined();
    expect(b.ctx.status(e, 'hysilens:field:def')).toBeUndefined();
    expect(b.ctx.stats(e).DEF).toBeCloseTo(1050, 4);
  });

  it('Skill: 100% base-chance VULN on every enemy (before the damage) and AoE Physical damage', () => {
    const b = make([{ characterId: '1410', technique: false }], { startSp: 3 }, [enemy(), enemy()]);
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 1e9;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    for (const e of [1, 2]) {
      const vuln = b.ctx.status(e, 'hysilens:vuln');
      expect(vuln?.stats?.VULN).toBeCloseTo(0.2, 6); // Skill Lv 10
      expect(vuln?.remaining).toBe(3);
    }
    const hits = hitsNamed(b, '泛音，暗流後齊鳴');
    expect(hits.length).toBe(2);
    for (const h of hits) {
      expect((h.data as { kind?: string }).kind).toBe('skill');
      expect((h.data as { vuln?: number }).vuln).toBeCloseTo(0.2, 6); // the VULN above is already in this hit's formula
      expect((h.data as { damage?: number }).damage ?? 0).toBeGreaterThan(0);
    }
  });

  it('Ultimate: refreshes the Zone (+1 SP), applies DEF down before its damage, A4 detonates DoTs at 150%, and the Zone answers with one Physical DoT', () => {
    const b = make([{ characterId: '1410', technique: false }, { characterId: '1102', technique: false }], { startSp: 3 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // Seele acts first so Hysilens's Talent puts one DoT on the enemy before the Ultimate.
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    const dot = b.ctx.unit(e).statuses.find((s) => s.kind === 'dot' && s.id.startsWith('hysilens:dot:'));
    expect(dot).toBeTruthy();
    const atk = b.ctx.stats(0).ATK ?? 0;
    expect(atk).toBeGreaterThan(0);

    b.st.units[0].energy = b.defs[0].maxEnergy;
    b.st.sp = 2;
    b.st.units[0].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 0) b.st.units[i].av = 1e9;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ultimate should resolve before any turn'); } });

    expect(b.st.sp).toBe(3); // 2 + 1 from opening the Zone
    expect(b.ctx.status(e, 'hysilens:field:def')?.stats?.DEF_P).toBeCloseTo(-0.25, 6);
    const ultHits = hitsNamed(b, '絕海回濤，噬魂舞曲', mark);
    expect(ultHits.length).toBe(1);
    // The Zone's DEF down is already in the Ultimate's own damage: 1000 / (1050 × 0.75 + 1000) for a Lv 80 attacker.
    expect((ultHits[0].data as { defMulti: number }).defMulti).toBeCloseTo(1000 / (1050 * 0.75 + 1000), 6);

    // A4: the DoT currently on the enemy is detonated once at 150% (Lv 10 Talent = 25% ATK per tick; the Bleed
    // 20%-max-HP branch is capped at 25% ATK here because the test enemy has a huge HP pool).
    const dets = hitsNamed(b, `${dot!.dot?.name}·引爆`, mark);
    expect(dets.length).toBe(1);
    expect((dets[0].data as { base: number }).base).toBeCloseTo(atk * 0.25 * 1.5, 4);
    expect(b.ctx.status(e, dot!.id)).toBeTruthy(); // detonation keeps the DoT

    // The detonation is 1 DoT instance taken → the Zone triggers 1 Physical DoT hit (80% ATK at Lv 10) after the attack.
    const fieldHits = hitsNamed(b, FIELD_DOT, mark);
    expect(fieldHits.length).toBe(1);
    expect((fieldHits[0].data as { kind?: string }).kind).toBe('dot');
    expect((fieldHits[0].data as { element?: string }).element).toBe('Physical');
    expect((fieldHits[0].data as { base: number }).base).toBeCloseTo(atk * 0.8, 4);

    // Knocking Hysilens out ends the Zone and removes its debuffs.
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9, trueDamage: true });
    expect(b.st.units[0].alive).toBe(false);
    expect((b.st.units[0].mods[0] as { fieldTurns: number }).fieldTurns).toBe(0);
    expect(b.ctx.status(e, 'hysilens:field:atk')).toBeUndefined();
    expect(b.ctx.status(e, 'hysilens:field:def')).toBeUndefined();
  });

  it('Zone extra DoT: one hit per DoT instance taken, max 8 per window; E6 raises the cap to 12 and the multiplier by 20%', () => {
    const run = (eidolon: number, dotCount: number) => {
      const b = make([{ characterId: '1410', technique: false, eidolon }], { startSp: 3 });
      const e = b.defs.findIndex((d) => d.side === 'enemy');
      for (let k = 0; k < dotCount; k++) {
        b.ctx.apply(e, { id: `test:dot:${k}`, name: `測試DoT${k}`, kind: 'dot', turns: 2, dot: { element: 'Fire', name: `測試DoT${k}`, scaling: { ATK: 0.01 } } }, 0);
      }
      b.st.units[e].av = 0;
      for (let i = 0; i < b.defs.length; i++) if (i !== e) b.st.units[i].av = 1e9;
      const mark = b.st.log.length;
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
      return { b, extra: hitsNamed(b, FIELD_DOT, mark) };
    };

    const base = run(0, 10);
    expect(base.extra.length).toBe(8); // 10 DoT ticks at the enemy's turn start, capped to 8 in the window
    expect((base.extra[0].data as { kind?: string }).kind).toBe('dot');
    expect((base.extra[0].data as { base: number }).base).toBeCloseTo((base.b.ctx.stats(0).ATK ?? 0) * 0.8, 4);
    // The Zone's own DoT never retriggers the effect: with 10 ticks there are still exactly 8 extra hits (not more).

    const e6 = run(6, 14);
    expect(e6.extra.length).toBe(12); // E6: cap 12
    // E6: Ultimate Lv 12 (E3) → params[3] = 0.88, ×1.2 from E6 = 1.056 × ATK.
    expect((e6.extra[0].data as { base: number }).base).toBeCloseTo((e6.b.ctx.stats(0).ATK ?? 0) * 0.88 * 1.2, 4);
  });

  it('Talent: ally attacks inflict the four DoT types (missing types first); E1 adds a coexisting copy + 116% team DoT; technique pre-applies two types', () => {
    const b = make([{ characterId: '1410', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], { startSp: 3 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.status(0, 'hysilens:e1')?.stats?.DOT_BOOST).toBeCloseTo(0.16, 6);
    expect(b.ctx.stats(1).DOT_BOOST).toBeCloseTo(0.16, 6);
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 1e9;
    b.st.units[1].av = 0;
    const dots = () => b.ctx.unit(e).statuses.filter((s) => s.kind === 'dot' && s.id.startsWith('hysilens:'));

    for (let n = 1; n <= 4; n++) {
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
      expect(dots().length).toBe(n * 2); // one primary DoT + one E1 copy per attack, a different type each time
    }
    for (const key of ['wind', 'bleed', 'burn', 'shock']) {
      const primary = b.ctx.status(e, `hysilens:dot:${key}`);
      const copy = b.ctx.status(e, `hysilens:e1:dot:${key}`);
      expect(primary).toBeTruthy();
      expect(copy).toBeTruthy();
      expect(primary!.remaining).toBe(2);
      expect(copy!.remaining).toBe(2);
      expect(copy!.dot?.element).toBe(primary!.dot?.element);
    }
    // Lv 10 Talent: Wind/Fire/Lightning 25% ATK for 2 turns; Bleed 20% of the target's Max HP capped at 25% Hysilens ATK.
    for (const key of ['wind', 'burn', 'shock']) expect(b.ctx.status(e, `hysilens:dot:${key}`)?.dot?.scaling?.ATK).toBeCloseTo(0.25, 6);
    const bleed = b.ctx.status(e, 'hysilens:dot:bleed')!;
    expect(bleed.dot?.element).toBe('Physical');
    expect(bleed.dot?.targetMaxHpRatio).toBeCloseTo(0.2, 6);
    expect(bleed.dot?.atkCapRatio).toBeCloseTo(0.25, 6);
    expect(b.ctx.status(e, 'hysilens:e1:dot:bleed')?.dot?.targetMaxHpRatio).toBeCloseTo(0.2, 6);

    // A fifth attack can only refresh one of the existing types.
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(dots().length).toBe(8);

    // Killing Hysilens removes the E1 team DoT boost.
    b.ctx.hit(e, 0, { element: 'Physical', kind: 'basic', baseOverride: 1e9, trueDamage: true });
    expect(b.ctx.stats(1).DOT_BOOST ?? 0).toBe(0);

    // Technique (field type): entering battle applies 2 distinct Talent DoT types to the enemy (100% base chance).
    const tb = make([{ characterId: '1410', technique: true }], { startSp: 3 });
    const te = tb.defs.findIndex((d) => d.side === 'enemy');
    const techDots = tb.ctx.unit(te).statuses.filter((s) => s.kind === 'dot' && s.id.startsWith('hysilens:dot:'));
    expect(techDots.length).toBe(2);
    expect(new Set(techDots.map((s) => s.dot?.element)).size).toBe(2);
    expect(techDots.every((s) => s.remaining === 2)).toBe(true);
    expect(tb.st.sp).toBe(4); // A2 Zone opened at battle start
    expect(tb.ctx.status(0, 'hysilens:field')).toBeTruthy();
  });

  it('A6: EHR over 60% grants 15% DMG per 10% (max 90%); E2 shares it during the Zone; E4 shreds all-type RES by 20%', () => {
    const b = make([{ characterId: '1410', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], { startSp: 3 });
    const setEhr = (total: number) => {
      b.defs[0].equipment.EHR = total - (b.defs[0].trace.EHR ?? 0);
      b.ctx.touch(0);
    };
    const dmg = () => b.ctx.stats(0).DMG_P ?? 0;
    setEhr(0.6); expect(dmg()).toBeCloseTo(0, 6);
    setEhr(0.69); expect(dmg()).toBeCloseTo(0, 6);
    setEhr(0.7); expect(dmg()).toBeCloseTo(0.15, 6);
    setEhr(1.0); expect(dmg()).toBeCloseTo(0.6, 6);
    setEhr(1.2); expect(dmg()).toBeCloseTo(0.9, 6);
    setEhr(1.5); expect(dmg()).toBeCloseTo(0.9, 6);

    // E2: re-open the Zone with the Ultimate at 150% EHR → A6's +90% DMG applies to every other ally.
    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('ultimate should resolve before any turn'); } });
    expect(b.ctx.status(1, 'hysilens:e2')?.stats?.DMG_P).toBeCloseTo(0.9, 6);
    expect(b.ctx.stats(1).DMG_P ?? 0).toBeCloseTo(0.9, 6);
    expect(b.ctx.status(0, 'hysilens:e2')).toBeUndefined(); // Hysilens gets it from A6, not twice
    expect(dmg()).toBeCloseTo(0.9, 6);

    // It ends with the Zone.
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 1e9;
    for (let n = 0; n < 3; n++) advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.ctx.status(1, 'hysilens:e2')).toBeUndefined();
    expect(b.ctx.stats(1).DMG_P ?? 0).toBeCloseTo(0, 6);

    // E4: all-type RES −20% on enemies while the Zone is active (E3 also brings the Ultimate to Lv 12 → DEF −27%).
    const b4 = make([{ characterId: '1410', technique: false, eidolon: 4 }], { startSp: 3 });
    const e4 = b4.defs.findIndex((d) => d.side === 'enemy');
    expect(b4.ctx.status(e4, 'hysilens:e4')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    expect(b4.ctx.stats(e4).RES_PEN).toBeCloseTo(0.2, 6);
    expect(b4.ctx.status(e4, 'hysilens:field:def')?.stats?.DEF_P).toBeCloseTo(-0.27, 6);
  });
});
