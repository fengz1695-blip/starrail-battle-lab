import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

interface FeixiaoMods {
  attackCount: number;
  fuaTurn: number;
}

/** Index of the (single) enemy in the lineup. */
const foeOf = (b: ReturnType<typeof make>): number => b.defs.findIndex((d) => d.side === 'enemy');
const hits = (b: ReturnType<typeof make>, name: string) => b.st.log.filter((l) => l.kind === 'hit' && l.text.includes(name));

describe('Feixiao (1220)', () => {
  it('starts with 3 飛黃 (A2) regardless of the generic starting energy; the ultimate unlocks at 6 and spends exactly 6', () => {
    const b = make([{ characterId: '1220', technique: false }]);
    expect(b.st.units[0].energy).toBe(3);
    // The default starting-energy ratio (50% → 6) must not leak into the 飛黃 meter.
    const b2 = createSimulation({ team: [{ characterId: '1220', technique: false }], enemies: [enemy()] }, { log: true, startSp: 3 });
    expect(b2.st.units[0].energy).toBe(3);
    expect(b.defs[0].kit.ultThreshold!(b.ctx, 0)).toBe(6);
    expect(b.defs[0].kit.abilities.ult.energyCost).toBe(6);
    const e = foeOf(b);
    b.st.units[0].energy = 12;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    expect(b.st.units[0].energy).toBe(6);
    // 6 strikes ( toughness 5 each, ignoring Weakness) plus the finishing hit (no toughness).
    const strikes = b.st.log.filter((l) => l.kind === 'hit' && (l.text.includes('鉞貫天衝') || l.text.includes('閃裂刃舞')));
    expect(strikes).toHaveLength(6);
    expect(strikes.every((l) => (l.data as { toughness: number }).toughness === 5)).toBe(true);
    expect(hits(b, '鑿破大荒')).toHaveLength(1);
  });

  it('gains 1 飛黃 per 2 ally attacks, and her own ultimate attacks do not count', () => {
    const b = make([{ characterId: '1220', technique: false }, { characterId: '1102', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as FeixiaoMods;
    b.st.units[0].energy = 0;
    st.attackCount = 1; // one ally attack already counted
    b.st.units[1].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    // Seele's basic is attack #2 → +1 飛黃; the talent follow-up it triggers counts as attack #3.
    expect(b.st.units[0].energy).toBe(1);
    expect(st.attackCount).toBe(1);
    // Her own ultimate (6 strikes + finishing hit) never counts toward the meter.
    b.st.units[0].energy = 6;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    expect(b.st.units[0].energy).toBe(0);
    expect(st.attackCount).toBe(1);
  });

  it('A2: a turn without a talent follow-up counts as 1 attack toward the meter at her turn start', () => {
    const b = make([{ characterId: '1220', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as FeixiaoMods;
    b.st.units[0].energy = 0;
    st.attackCount = 1;
    st.fuaTurn = -1; // solo team: no follow-up could have fired
    b.st.units[0].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 0) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    // Turn start: A2 counts 1 attack (→ 2) → +1 飛黃; her own basic then becomes the next counted attack.
    expect(b.st.units[0].energy).toBe(1);
    expect(st.attackCount).toBe(1);
  });

  it('A2 also counts the Skill-forced talent follow-up as "launched a follow-up" for the previous turn', () => {
    const b = make([{ characterId: '1220', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as FeixiaoMods & { launchedTurn: number };
    b.st.units[0].energy = 0;
    st.attackCount = 0;
    b.st.units[0].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 0) b.st.units[i].av = 1e6;
    // Her turn: A2 counts 1 at turn start, then the Skill (attack #2) and its forced talent follow-up
    // (attack #3 → +1 飛黃) leave one attack counted.
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [e] }) });
    expect(st.attackCount).toBe(1);
    expect(st.launchedTurn).toBeGreaterThan(0);
    // An immediate extra turn: the previous turn did launch a talent follow-up, so A2 adds nothing
    // and her basic completes the pair (→ +1 飛黃). A buggy A2 count would have reset the pair instead.
    const energyBefore = b.st.units[0].energy;
    b.ctx.extraTurn(0);
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(st.attackCount).toBe(0);
    expect(b.st.units[0].energy).toBe(energyBefore + 1);
  });

  it('technique: the wave-start hit scales with the enemies pulled in (200% +100% each, capped at 1000%)', () => {
    const b = createSimulation({ team: [{ characterId: '1220', technique: true }], enemies: [enemy(), enemy(), enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0 });
    const atk = b.ctx.stats(0).ATK!;
    const techHits = b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '攻擊');
    expect(techHits).toHaveLength(3);
    for (const h of techHits) expect((h.data as { base: number }).base).toBeCloseTo(atk * 4, 2);
    const five = createSimulation({ team: [{ characterId: '1220', technique: true }], enemies: Array.from({ length: 5 }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0 });
    const atk5 = five.ctx.stats(0).ATK!;
    const onField = five.ctx.enemiesOf(0).length;
    const hits5 = five.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '攻擊');
    expect(hits5).toHaveLength(onField);
    for (const h of hits5) expect((h.data as { base: number }).base).toBeCloseTo(atk5 * (1 + onField), 2); // 200% + (n−1) × 100%
  });

  it('the talent follow-up triggers once per turn on a teammate attack and buffs her DMG for 2 turns', () => {
    const b = make([{ characterId: '1220', technique: false }, { characterId: '1102', technique: false }]);
    const e = foeOf(b);
    b.st.units[1].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    // Exactly one follow-up for the turn's single teammate attack.
    expect(hits(b, '雷狩')).toHaveLength(1);
    const buff = b.ctx.status(0, 'feixiao:fuaDmg');
    expect(buff?.stats?.DMG_P).toBeCloseTo(0.6, 6); // talent level 10: 60%
    expect(buff?.remaining).toBe(2);
  });

  it('the Skill raises ATK by 48% (A6) and immediately launches the talent follow-up on the target', () => {
    const b = make([{ characterId: '1220', technique: false }]);
    const e = foeOf(b);
    const st = b.st.units[0].mods[0] as FeixiaoMods;
    b.st.units[0].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 0) b.st.units[i].av = 50;
    advance(b, {
      ults: () => [],
      action: (bb) => {
        st.fuaTurn = bb.st.turnSeq; // the automatic trigger already fired this turn
        return { ability: 'skill', targets: [e] };
      },
    });
    expect(hits(b, '鉞貫')).toHaveLength(1); // the Skill itself
    // The Skill's forced follow-up fires even though the once-per-turn trigger was used up.
    expect(hits(b, '雷狩')).toHaveLength(1);
    expect(b.ctx.status(0, 'feixiao:a6')?.stats?.ATK_P).toBeCloseTo(0.48, 6);
    expect(b.ctx.status(0, 'feixiao:fuaDmg')).toBeDefined();
  });

  it('A4 treats the ultimate as a follow-up (+36% crit DMG); E4 doubles the talent follow-up toughness and grants +8% SPD', () => {
    const b = make([{ characterId: '1220', eidolon: 4, technique: false }, { characterId: '1102', technique: false }]);
    const e = foeOf(b);
    b.st.units[0].energy = 6;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    // The ultimate's strikes are tagged as follow-ups: base CD 0.5 + A4's 0.36 → critDmg 0.86.
    const strikes = b.st.log.filter((l) => l.kind === 'hit' && (l.text.includes('鉞貫天衝') || l.text.includes('閃裂刃舞')));
    expect(strikes).toHaveLength(6);
    for (const s of strikes) {
      expect((s.data as { critDmg: number }).critDmg).toBeCloseTo(0.86, 6);
      expect((s.data as { toughness: number }).toughness).toBe(5);
    }
    // Then the teammate attacks: the talent follow-up deals doubled toughness (E4: 5 → 10) and grants SPD.
    b.st.units[1].av = 0;
    for (let i = 0; i < b.defs.length; i++) if (i !== 1) b.st.units[i].av = 50;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [e] }) });
    const fua = hits(b, '雷狩');
    expect(fua).toHaveLength(1);
    expect((fua[0].data as { toughness: number }).toughness).toBe(10);
    expect((fua[0].data as { critDmg: number }).critDmg).toBeCloseTo(0.86, 6);
    const spd = b.ctx.status(0, 'feixiao:e4');
    expect(spd?.stats?.SPD_P).toBeCloseTo(0.08, 6);
    expect(spd?.remaining).toBe(2);
  });
});
