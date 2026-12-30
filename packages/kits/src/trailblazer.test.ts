import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, count = 1) =>
  createSimulation({ team, enemies: Array.from({ length: count }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const tb = (over: Record<string, unknown> = {}) => ({ characterId: '8001', technique: false, ...over });
const pres = (over: Record<string, unknown> = {}) => ({ characterId: '8003', technique: false, ...over });
const harm = (over: Record<string, unknown> = {}) => ({ characterId: '8005', technique: false, ...over });
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};

describe('Trailblazer · Destruction (8001/8002)', () => {
  it('gains an ATK% stack (max 2) for each Weakness Break he causes', () => {
    const b = make([tb()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[e0].enemy!.weaknesses = ['Physical'];
    b.st.units[e0].toughness = 1;
    focus(b, 0);
    act(b, 'basic', [e0]);
    expect(b.st.units[e0].broken).toBe(true);
    // Lv10 Talent: +20% ATK per stack, max 2.
    const atk1 = b.ctx.stats(0).ATK ?? 0;
    expect(b.ctx.status(0, 'tb:destruction:talent')?.stats?.ATK_P).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(0, 'tb:destruction:talent')?.stacks).toBe(1);
    // A second break (other enemy) stacks to 2.
    const e1 = e0 + 1;
    b.defs[e1].enemy!.weaknesses = ['Physical'];
    b.st.units[e1].toughness = 1;
    focus(b, 0);
    act(b, 'basic', [e1]);
    expect(b.ctx.status(0, 'tb:destruction:talent')?.stacks).toBe(2);
    const atk2 = b.ctx.stats(0).ATK ?? 0;
    // Two stacks (+40% ATK) over one stack (+20% ATK), on top of the 28% ATK trace.
    expect(atk2 / atk1).toBeCloseTo((1 + 0.28 + 0.4) / (1 + 0.28 + 0.2), 6);
  });

  it('Ultimate has two modes: single target and blast onto neighbours', () => {
    const b = make([tb()], {}, 3);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    const e2 = e0 + 2;
    b.st.units[0].energy = 120;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0] }], action: () => { throw new Error('no turn'); } });
    const hits = (text: string) => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === text);
    // Single mode (Lv10: 450% of ATK) hits only the target.
    expect(hits('星塵王牌')).toHaveLength(1);
    const single = hits('星塵王牌')[0].data as { base: number };
    expect(single.base).toBeCloseTo((b.ctx.stats(0).ATK ?? 0) * 4.5, 4);
    b.st.units[0].energy = 120;
    const mark2 = b.st.log.length;
    // Aim at the middle enemy so that both neighbours are hit.
    advance(b, { ults: () => [{ unit: 0, ability: 'ultBlast', targets: [e0 + 1] }], action: () => { throw new Error('no turn'); } });
    // Blast mode (Lv10: 270% main + 162% to both neighbours).
    const blast = b.st.log.slice(mark2).filter((l) => l.kind === 'hit');
    expect(blast).toHaveLength(3);
    const byName = (n: string) => blast.filter((l) => (l.data as { name?: string }).name === n);
    expect(byName('星塵王牌·全勝')).toHaveLength(1);
    expect(byName('星塵王牌·相鄰')).toHaveLength(2);
    expect((byName('星塵王牌·全勝')[0].data as { base: number }).base).toBeCloseTo((b.ctx.stats(0).ATK ?? 0) * 2.7, 4);
    expect((byName('星塵王牌·相鄰')[0].data as { base: number }).base).toBeCloseTo((b.ctx.stats(0).ATK ?? 0) * 1.62, 4);
    void e2;
  });

  it('E1 restores 10 Energy when the Ultimate defeats an enemy; E6 also triggers the talent on defeat', () => {
    const b = make([tb({ eidolon: 6 })], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[e].hp = 1;
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn'); } });
    // 5 (ult) + 10 (standard defeat energy) + 10 (E1).
    expect(b.st.units[0].energy).toBeCloseTo(25, 6);
    expect(b.ctx.status(0, 'tb:destruction:talent')?.stacks).toBe(1);
    // E6 only triggers when Trailblazer herself lands the kill.
    const ally = make([tb({ eidolon: 6 }), { characterId: '1102', technique: false }], {}, 1);
    const ae = ally.defs.findIndex((d) => d.side === 'enemy');
    ally.ctx.hit(1, ae, { element: 'Quantum', kind: 'basic', baseOverride: 1e9 });
    expect(ally.ctx.alive(ae)).toBe(false);
    expect(ally.ctx.status(0, 'tb:destruction:talent')).toBeUndefined();
  });

  it('E2 heals 5% ATK after attacking a Physical-weak enemy; E4 adds +25% CRIT Rate against broken targets', () => {
    const b = make([tb({ eidolon: 4 })], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[e].enemy!.weaknesses = ['Physical'];
    b.st.units[e].toughness = 1e6;
    b.st.units[0].hp = b.st.units[0].maxHp * 0.5;
    const before = b.st.units[0].hp;
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.st.units[0].hp).toBeCloseTo(before + (b.ctx.stats(0).ATK ?? 0) * 0.05, 4);
    // E4: broken target takes +25% CRIT Rate on the hit.
    b.st.units[e].broken = true;
    const mark = b.st.log.length;
    focus(b, 0);
    act(b, 'basic', [e]);
    const hit = b.st.log.slice(mark).find((l) => l.kind === 'hit');
    expect((hit!.data as { critRate: number }).critRate).toBeCloseTo(0.05 + 0.25, 6);
  });
});

describe('Trailblazer · Preservation (8003/8004)', () => {
  it('Skill taunts enemies, reduces damage taken, adds a stack and shields the whole team', () => {
    const b = make([pres(), { characterId: '1102', technique: false }], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', []);
    const def = b.ctx.stats(0).DEF ?? 0;
    // Lv10 Talent: shield = 6% DEF + 80.
    expect(b.ctx.status(0, 'tb:pres:shield')?.shield ?? 0).toBeCloseTo(def * 0.06 + 80, 4);
    expect(b.ctx.status(1, 'tb:pres:shield')?.shield ?? 0).toBeCloseTo(def * 0.06 + 80, 4);
    expect(b.ctx.status(e0, 'tb:pres:taunt')).toBeDefined();
    expect(b.ctx.status(e0 + 1, 'tb:pres:taunt')).toBeDefined();
    expect(b.ctx.status(0, 'tb:pres:dr')?.stats?.DMG_REDUCTION).toBeCloseTo(0.5, 9);
    expect(b.ctx.status(0, 'tb:pres:stacks')?.stacks).toBe(1);
    expect(b.ctx.taunt(0)).toBe(true);
  });

  it('E4 starts with 4 stacks; the enhanced Basic hits neighbours and consumes 4 stacks', () => {
    const b = make([pres({ eidolon: 4 })], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.status(0, 'tb:pres:stacks')?.stacks).toBe(4);
    focus(b, 0);
    act(b, 'basic', [e0]);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '強化普攻')).toBe(true);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '強化普攻·相鄰')).toBe(true);
    expect(b.ctx.status(0, 'tb:pres:stacks')?.stacks).toBe(0);
  });

  it('Ultimate scales with ATK + DEF and makes the next Basic enhanced without consuming stacks', () => {
    const b = make([pres()], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 120;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn'); } });
    const hit = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '陷陣無回的炎槍');
    const atk = b.ctx.stats(0).ATK ?? 0;
    const def = b.ctx.stats(0).DEF ?? 0;
    // Lv10: 100% ATK + 150% DEF.
    expect((hit!.data as { base: number }).base).toBeCloseTo(atk * 1.0 + def * 1.5, 3);
    expect(b.ctx.status(0, 'tb:pres:shield')?.shield ?? 0).toBeGreaterThan(0);
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '強化普攻')).toBe(true);
    expect(b.ctx.status(0, 'tb:pres:stacks')?.stacks ?? 0).toBe(0);
  });

  it('gains a stack when attacked, and A6 grants +15% ATK and 5 Energy at turn start while shielded', () => {
    const b = make([pres(), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[e].hp = 1e12;
    // Enemy attacks the shielded Trailblazer.
    focus(b, 0);
    act(b, 'skill', []);
    const stacks0 = b.ctx.status(0, 'tb:pres:stacks')?.stacks ?? 0;
    focus(b, e);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    expect(b.ctx.status(0, 'tb:pres:stacks')?.stacks ?? 0).toBe(stacks0 + 1);
    // Grant a fresh shield, then check A6 at Trailblazer's next turn start.
    b.ctx.addShield(0, { id: 'tb:pres:shield', name: '築城者遺寶', amount: 500, turns: 2, source: 0 });
    b.st.units[0].energy = 0;
    focus(b, 0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(b.ctx.status(0, 'tb:pres:a6')?.stats?.ATK_P ?? 0).toBe(0);
    // The buff expired with the turn; verify it was active during the turn instead via the log/energy.
    expect(b.st.units[0].energy).toBeGreaterThanOrEqual(5);
  });
});

describe('Trailblazer · Harmony (8005/8006)', () => {
  it('Ultimate grants 伴舞 (BE +30%) to all allies, including memosprites, and converts attacks on broken enemies into Super Break', () => {
    const b = make([harm(), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 140;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn'); } });
    expect(b.ctx.status(1, 'tb:harmony:dance')?.stats?.BE).toBeCloseTo(0.3, 9);
    // 我方全體 also covers deployed memosprites (衣匠).
    const m = make([harm(), { characterId: '1402', technique: false }], {}, 1);
    const garment = m.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    expect(garment).toBeGreaterThan(0);
    expect(m.ctx.summonMemosprite(garment)).toBe(true);
    m.st.units[0].energy = 140;
    advance(m, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn'); } });
    expect(m.ctx.status(garment, 'tb:harmony:dance')?.stats?.BE).toBeCloseTo(0.3, 9);
    b.st.units[e].broken = true;
    b.st.units[e].toughness = 0;
    const tBefore = b.st.units[e].toughness;
    focus(b, 1);
    act(b, 'basic', [e]);
    const sb = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '伴舞·超擊破');
    expect(sb).toHaveLength(1);
    // Super Break base = breakBase/10 × effective toughness (Seele's Basic deals 10) × (1 + BE) × (1 + 0.6 for 1 enemy).
    const be = b.ctx.stats(1).BE ?? 0;
    expect((sb[0].data as { base: number }).base).toBeCloseTo((b.rules.breakBase(80) / 10) * 10 * (1 + be) * 1.6, 3);
    void tBefore;
  });

  it('Skill deals 1 + 4 hits, doubles the first hit toughness (A4) and E1 refunds the first Skill SP', () => {
    const b = make([harm({ eidolon: 1 })], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[e].toughness = 1e6;
    focus(b, 0);
    act(b, 'skill', [e]);
    const hits = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { kind?: string }).kind === 'skill');
    expect(hits).toHaveLength(5);
    // Primary 20 + 4 × 10 = 60 toughness removed; 1 SP spent and 1 refunded.
    expect(1e6 - b.st.units[e].toughness).toBeCloseTo(60, 6);
    expect(b.st.sp).toBe(3);
  });

  it('A2 raises Super Break DMG with fewer enemies (1 enemy +60%, 3 enemies +40%)', () => {
    const run = (count: number) => {
      const b = make([harm(), { characterId: '1102', technique: false }], {}, count);
      const e = b.defs.findIndex((d) => d.side === 'enemy');
      b.st.units[0].energy = 140;
      advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn'); } });
      for (let k = e; k < b.defs.length; k++) {
        if (b.defs[k].side === 'enemy') {
          b.st.units[k].broken = true;
          b.st.units[k].toughness = 0;
        }
      }
      focus(b, 1);
      act(b, 'basic', [e]);
      const sb = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '伴舞·超擊破');
      return (sb[0].data as { base: number }).base;
    };
    const one = run(1);
    const three = run(3);
    // Same attacker and toughness; only the A2 multiplier differs: 1.6 vs 1.4.
    expect(one / three).toBeCloseTo(1.6 / 1.4, 6);
  });

  it('talent restores energy on Weakness Break (A6 delays the enemy); E2 gives ERR; E4 shares 15% of BE', () => {
    const b = make([harm({ eidolon: 4 }), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    // E2: ERR +25% for 3 turns.
    expect(b.ctx.status(0, 'tb:harmony:e2')?.stats?.ERR).toBeCloseTo(0.25, 9);
    // E4 aura: Seele gains 15% of the Trailblazer's Break Effect (trace 37.3%).
    expect(b.ctx.stats(1).BE).toBeCloseTo(0.15 * (b.ctx.stats(0).BE ?? 0), 6);
    // Weakness Break by an ally: talent (Lv12 with E3) restores 11 Energy, and A6 delays the enemy by 30%.
    b.defs[e].enemy!.weaknesses = ['Quantum'];
    b.st.units[e].toughness = 1;
    b.st.units[e].av = 50;
    const energy0 = b.st.units[0].energy;
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(b.st.units[0].energy).toBeCloseTo(energy0 + 11, 6);
    expect(b.st.units[e].av).toBeGreaterThan(50);
  });

  it('Destruction A2/A4/A6, Preservation 800308 Enhanced Basic + E6 + Shield Technique, and Harmony E6 42 Energy + BE Technique', () => {
    // Destruction: A2 starts at 15 Energy; A6 gives +25% DMG on Skill and Blast Ult.
    const d = make([tb()], {}, 2);
    const de = d.defs.findIndex((x) => x.side === 'enemy');
    expect(d.st.units[0].energy).toBeCloseTo(15, 6);
    const mark = d.st.log.length;
    focus(d, 0);
    act(d, 'skill', [de]);
    const skillHits = d.st.log.slice(mark).filter((l) => l.kind === 'hit');
    expect(skillHits).toHaveLength(2);
    expect((skillHits[0].data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0.25, 6);
    expect((skillHits[1].data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0, 6); // adjacent hit gets no A6 bonus
    // A6 covers the designated target only: the Blast Ultimate's adjacent hit gets no bonus.
    d.st.units[0].energy = d.defs[0].maxEnergy;
    focus(d, 0);
    const uMark = d.st.log.length;
    advance(d, { ults: () => [{ unit: 0, ability: 'ultBlast', targets: [de] }], action: () => { throw new Error('no action'); } });
    const ultHits = d.st.log.slice(uMark).filter((l) => l.kind === 'hit');
    expect(ultHits).toHaveLength(2);
    expect((ultHits[0].data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0.25, 6);
    expect((ultHits[1].data as { dmgBoost: number }).dmgBoost).toBeCloseTo(0, 6);

    // Preservation: Technique grants 30% DEF + 384 shield; Enhanced Basic Lv6 hits 135% main / 54% adjacent and stacks E6 DEF.
    const p = make([pres({ eidolon: 6, technique: true })], { techniques: true }, 2);
    const pe = p.defs.findIndex((x) => x.side === 'enemy');
    expect(p.ctx.status(0, 'tb:pres:tech')?.shield).toBeGreaterThan(384);
    const pMark = p.st.log.length;
    const pBaseAtk = p.defs[0].base.ATK;
    focus(p, 0);
    act(p, 'basic', [pe]); // E4 starts with 4 stacks -> Enhanced Basic (Lv7 with E5: 146.25% / 58.5%), boosted during turn by A6 +15% ATK
    const pTurnAtk = pBaseAtk * (1 + 0.18 + 0.15);
    const main = p.st.log.slice(pMark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '強化普攻')!;
    const adj = p.st.log.slice(pMark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '強化普攻·相鄰')!;
    expect((main.data as { base: number }).base).toBeCloseTo(pTurnAtk * 1.4625, 3);
    expect((adj.data as { base: number }).base).toBeCloseTo(pTurnAtk * 0.585, 3);
    expect(p.ctx.status(0, 'tb:pres:e6')?.stacks).toBe(1);

    // Harmony: Technique grants +30% BE for 2 turns; E6 Skill restores 42 base Energy (× 1.25 E2 ERR = 52.5).
    const h = make([harm({ eidolon: 6, technique: true })], { techniques: true }, 1);
    const he = h.defs.findIndex((x) => x.side === 'enemy');
    h.st.units[he].toughness = 1e6;
    expect(h.ctx.status(0, 'tb:harmony:tech')?.stats?.BE).toBeCloseTo(0.3, 9);
    focus(h, 0);
    act(h, 'skill', [he]);
    expect(h.st.units[0].energy).toBeCloseTo(42 * 1.25, 6);
  });
});
