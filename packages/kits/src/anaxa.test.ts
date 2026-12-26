import { beforeAll, describe, expect, it } from 'vitest';
import { advance, createBattle, type Battle, type BattleOptions, type Element, type UnitDef } from '../../engine/src/index.ts';
import { buildTeamDefs, SIM_RULES, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { anaxaKit } from './anaxa.ts';

beforeAll(() => {
  KIT_BUILDERS['1405'] = anaxaKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const anaxa = (over: Record<string, unknown> = {}) => ({ characterId: '1405', technique: false, ...over });
const ALL7 = ['Physical', 'Fire', 'Ice', 'Lightning', 'Wind', 'Quantum', 'Imaginary'] as const;

const make = (
  team: SimConfig['team'],
  enemies: SimConfig['enemies'],
  opts: BattleOptions = {},
  tweak?: (defs: UnitDef[]) => void,
): Battle => {
  const defs = buildTeamDefs({ team, enemies });
  tweak?.(defs);
  return createBattle(defs, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts }, SIM_RULES);
};
const setWeak = (defs: UnitDef[], elements: readonly Element[]): void => {
  for (const d of defs) if (d.side === 'enemy') d.enemy!.weaknesses = [...elements];
};
const enemyIndices = (b: Battle): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const take = (b: Battle, i: number, ability: string, targets: number[]): void => {
  focus(b, i);
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
/** Damage log lines whose hit name contains `text`. */
const hits = (b: Battle, text: string) => b.st.log.filter((l) => l.kind === 'hit' && l.text.includes(text));

describe('Anaxa (1405)', () => {
  it('Talent implants a new Weakness on every hit, enters 質性揭露 at 5 types, and implants expire after 3 enemy turns', () => {
    const b = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ['Fire', 'Ice', 'Lightning', 'Wind']));
    const e = enemyIndices(b)[0];
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeUndefined();

    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    // The Basic implants the 5th type → 質性揭露 → the revealed target takes the free extra Skill.
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeDefined();
    expect(new Set([...b.defs[e].enemy!.weaknesses, ...b.ctx.unit(e).extraWeaknesses]).size).toBe(7);
    expect([...b.ctx.unit(e).extraWeaknesses].sort()).toEqual(['Imaginary', 'Physical', 'Quantum']);
    expect(hits(b, '分形')).toHaveLength(5);

    // Implants last 3 of the holder's turns: still there after two, gone after the third.
    take(b, e, 'basic', [0]);
    take(b, e, 'basic', [0]);
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeDefined();
    take(b, e, 'basic', [0]);
    expect(b.ctx.unit(e).extraWeaknesses).toEqual([]);
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeUndefined();
  });

  it('Skill deals 10 Toughness on the first hit and 5 on each of 4 bounces, +20% DMG per enemy on field', () => {
    const b = make([anaxa()], [enemy(), enemy(), enemy()], {}, (defs) => setWeak(defs, ['Wind']));
    const enemies = enemyIndices(b);
    for (const t of enemies) b.st.units[t].toughness = 10000;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [enemies[0]] }) });

    const skillHits = hits(b, '分形');
    expect(skillHits).toHaveLength(5);
    expect(skillHits[0].target).toBe(enemies[0]);
    // Bounces prefer enemies not yet hit by this cast, so every enemy is hit at least once.
    for (const t of enemies) expect(skillHits.some((l) => l.target === t)).toBe(true);
    // 10 + 4 × 5 = 30 Toughness in total (all three are weak to Wind and stay unbroken).
    const loss = enemies.reduce((sum, t) => sum + (10000 - b.st.units[t].toughness), 0);
    expect(loss).toBeCloseTo(30, 6);
    // +20% × 3 enemies = +60% DMG boost on every hit, plus the 22.4% Wind DMG trace (no reveal here).
    for (const l of skillHits) expect((l.data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0.224 + 0.6, 6);
  });

  it('Ultimate inflicts 昇華 (all seven Weaknesses, control lock) before its AoE damage and unlocks 質性揭露', () => {
    const b = make([anaxa()], [enemy({ controlImmune: false })], {}, (defs) => setWeak(defs, ['Fire']));
    const e = enemyIndices(b)[0];
    b.st.units[0].energy = 140;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });

    expect(new Set([...b.defs[e].enemy!.weaknesses, ...b.ctx.unit(e).extraWeaknesses]).size).toBe(7);
    expect(b.ctx.unit(e).extraWeaknesses).toHaveLength(6);
    expect(b.ctx.status(e, 'anaxa:sublime')).toBeDefined();
    expect(b.ctx.status(e, 'anaxa:sublime-control')?.control).toBe('stun');
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeDefined();
    // 昇華 lands before the damage, so the Ultimate enjoys the Lv10 Talent's +30% DMG (plus Wind trace 22.4%).
    const ultHit = hits(b, '生息破土')[0];
    expect(ultHit).toBeDefined();
    expect((ultHit.data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0.224 + 0.3, 6);

    // The holder's turn is skipped; 昇華's Weaknesses and display state expire at its turn start.
    focus(b, e);
    const step = advance(b, { ults: () => [], action: () => { throw new Error('stunned enemy must not act'); } });
    expect(step.kind).toBe('skip');
    expect(b.ctx.status(e, 'anaxa:sublime')).toBeUndefined();
    expect(b.ctx.status(e, 'anaxa:sublime-control')).toBeUndefined();
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeUndefined();
    // One Talents-implanted Weakness from the Ultimate's own hit may outlive 昇華 (3 turns).
    expect(b.ctx.unit(e).extraWeaknesses.length).toBeLessThanOrEqual(1);

    // Control RES (controlImmune): no action lock, but 昇華 still implants the seven Weaknesses.
    const c = make([anaxa()], [enemy({ controlImmune: true })], {}, (defs) => setWeak(defs, ['Fire']));
    const ce = enemyIndices(c)[0];
    c.st.units[0].energy = 140;
    advance(c, { ults: () => [{ unit: 0, ability: 'ult', targets: [ce] }], action: () => { throw new Error('no turn expected'); } });
    expect(c.ctx.status(ce, 'anaxa:sublime-control')).toBeUndefined();
    expect(c.ctx.status(ce, 'anaxa:sublime')).toBeDefined();
    expect(new Set([...c.defs[ce].enemy!.weaknesses, ...c.ctx.unit(ce).extraWeaknesses]).size).toBe(7);
    const immuneStep = advance(c, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    // The control-immune enemy acts normally on its turn.
    expect(immuneStep.kind).toBe('action');
  });

  it('Basic or Skill on a 質性揭露 target casts one extra Skill at it for 0 SP; a dead target falls back to a random enemy', () => {
    // All seven native Weaknesses → 質性揭露 from battle start.
    const b = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ALL7));
    const e = enemyIndices(b)[0];
    expect(b.ctx.status(e, 'anaxa:reveal')).toBeDefined();

    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(hits(b, '楚痛')).toHaveLength(1);
    expect(hits(b, '分形')).toHaveLength(5); // one extra Skill (primary + 4 bounces), no chaining
    expect(hits(b, '分形').every((l) => l.target === e)).toBe(true);
    expect(b.st.sp).toBe(4); // 3 + 1 from the Basic; the extra Skill costs no SP

    take(b, 0, 'skill', [e]);
    expect(hits(b, '分形')).toHaveLength(15); // 5 own + 5 extra on top of the previous 5
    expect(b.st.sp).toBe(3);

    // Without 質性揭露 there is no extra cast.
    const n = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ['Fire']));
    const ne = enemyIndices(n)[0];
    take(n, 0, 'basic', [ne]);
    expect(hits(n, '分形')).toHaveLength(0);
    expect(n.st.sp).toBe(4);

    // If the revealed target dies before the extra Skill resolves, it hits a random living enemy.
    const d = make([anaxa()], [enemy(), enemy()], {}, (defs) => setWeak(defs, ALL7));
    const [d0, d1] = enemyIndices(d);
    d.st.units[d0].hp = 1;
    take(d, 0, 'basic', [d0]);
    expect(d.ctx.alive(d0)).toBe(false);
    const extra = hits(d, '分形');
    expect(extra).toHaveLength(5);
    expect(extra.every((l) => l.target === d1)).toBe(true);
  });

  it('A2 energy rules, A4 Erudition scaling and E6 final damage / dual A4 effects', () => {
    // No 質性揭露 at turn start: 30 Energy + Basic 30 (20 + A2's 10) = 60.
    const b = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ['Fire']));
    const e = enemyIndices(b)[0];
    take(b, 0, 'basic', [e]);
    expect(b.st.units[0].energy).toBeCloseTo(60, 6);

    // 質性揭露 at turn start: no 30-Energy trace, Basic 30 + Talent free extra Skill 30 = 60.
    const r = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ALL7));
    const re = enemyIndices(r)[0];
    take(r, 0, 'basic', [re]);
    expect(r.st.units[0].energy).toBeCloseTo(60, 6);

    // Normal Skill restores 30 Energy (not 6), and on a revealed target 30 + 30 = 60.
    const sk = make([anaxa()], [enemy()], {}, (defs) => setWeak(defs, ALL7));
    take(sk, 0, 'skill', [enemyIndices(sk)[0]]);
    expect(sk.st.units[0].energy).toBeCloseTo(60, 6);

    // Technique 瞳扉之彩 implants the initiator's element Weakness on all enemies for 3 turns.
    const techB = make([anaxa({ technique: true }), { characterId: '1102', technique: true }], [enemy()], { techniques: true }, (defs) => setWeak(defs, ['Fire']));
    expect(techB.ctx.unit(enemyIndices(techB)[0]).extraWeaknesses).toContain('Quantum');

    // A4: Anaxa alone → CRIT DMG +140% on himself; a second Erudition → DMG +50%.
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.4, 6);
    const duo = make([anaxa(), { characterId: '1013', technique: false }], [enemy()]);
    expect(duo.ctx.stats(0).CD).toBeCloseTo(0.5, 6);
    expect(duo.ctx.stats(0).DMG_P).toBeCloseTo(0.5, 6);

    // E6: both A4 effects regardless of team count, and all damage ×1.3 via finalDmg.
    const e6 = make([anaxa({ eidolon: 6 })], [enemy()], {}, (defs) => setWeak(defs, ['Fire']));
    const e6e = enemyIndices(e6)[0];
    expect(e6.ctx.stats(0).CD).toBeCloseTo(0.5 + 1.4, 6);
    expect(e6.ctx.stats(0).DMG_P).toBeCloseTo(0.5, 6);
    take(e6, 0, 'basic', [e6e]);
    expect((hits(e6, '楚痛')[0]!.data as { finalDmg: number }).finalDmg).toBeCloseTo(0.3, 6);
  });

  it('E1 first-Skill SP refund + DEF shred, E2 on-entry implant + RES shred, E4 ATK stacks capped at 2', () => {
    // E1: first Skill costs 1 SP and restores 1; its hits apply DEF −16% for 2 turns.
    const e1 = make([anaxa({ eidolon: 1 })], [enemy()], {}, (defs) => setWeak(defs, ['Fire']));
    const e1e = enemyIndices(e1)[0];
    take(e1, 0, 'skill', [e1e]);
    expect(e1.st.sp).toBe(3);
    const defDown = e1.ctx.status(e1e, 'anaxa:e1');
    expect(defDown?.stats?.DEF_P).toBeCloseTo(-0.16, 6);
    expect(defDown?.remaining).toBe(2);
    take(e1, 0, 'skill', [e1e]);
    expect(e1.st.sp).toBe(2); // only the first Skill refunds

    // E2: enemies on the field at battle start get one Talent implant and All-Type RES −20%.
    const e2 = make([anaxa({ eidolon: 2 })], [enemy(), enemy()], {}, (defs) => setWeak(defs, ['Fire', 'Ice']));
    for (const t of enemyIndices(e2)) {
      expect(e2.ctx.unit(t).extraWeaknesses).toHaveLength(1);
      expect(e2.ctx.status(t, 'anaxa:e2')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);
    }
    // ...and an enemy deployed in a later wave triggers E2 when it enters the field.
    const e2w = make([anaxa({ eidolon: 2 })], [enemy(), enemy({ wave: 1 })], {}, (defs) => setWeak(defs, ['Fire', 'Ice']));
    const [w0, w1] = enemyIndices(e2w);
    expect(e2w.ctx.unit(w1).extraWeaknesses).toHaveLength(0);
    expect(e2w.ctx.status(w1, 'anaxa:e2')).toBeUndefined();
    e2w.st.units[w0].hp = 1;
    take(e2w, 0, 'basic', [w0]);
    expect(e2w.ctx.alive(w1)).toBe(true);
    expect(e2w.ctx.unit(w1).extraWeaknesses).toHaveLength(1);
    expect(e2w.ctx.status(w1, 'anaxa:e2')?.stats?.RES_PEN).toBeCloseTo(0.2, 6);

    // E4: Skill + its free extra Skill on a revealed target → 2 stacks of ATK +30%.
    const e4a = make([anaxa({ eidolon: 4 })], [enemy()], { startSp: 5 }, (defs) => setWeak(defs, ALL7));
    const e4ae = enemyIndices(e4a)[0];
    take(e4a, 0, 'skill', [e4ae]);
    expect(e4a.ctx.status(0, 'anaxa:e4')?.stacks).toBe(2);
    expect(e4a.ctx.status(0, 'anaxa:e4')?.stats?.ATK_P).toBeCloseTo(0.3, 6);

    // E4 lasts 2 turns: without another Skill cast it expires after the following turn.
    const e4b = make([anaxa({ eidolon: 4 })], [enemy(), enemy(), enemy()], { startSp: 5 }, (defs) => setWeak(defs, []));
    const e4be = enemyIndices(e4b)[0];
    take(e4b, 0, 'skill', [e4be]); // three enemies spread the 5 hits → nobody reaches 5 Weaknesses
    expect(e4b.ctx.status(0, 'anaxa:e4')?.stacks).toBe(1);
    expect(hits(e4b, '分形')).toHaveLength(5);
    take(e4b, 0, 'basic', [e4be]);
    expect(e4b.ctx.status(0, 'anaxa:e4')).toBeUndefined();
  });
});
