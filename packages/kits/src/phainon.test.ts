import { beforeAll, describe, expect, it } from 'vitest';
import { advance, type Battle, type BattleOptions, type LogEntry } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { phainonKit, type PhainonState } from './phainon.ts';
import { hasWeakness } from './helpers.ts';

beforeAll(() => {
  // 1408 is not in registry.ts in this change; register at runtime for the tests.
  KIT_BUILDERS['1408'] = phainonKit;
});

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002',
  level: 85,
  growth: 1,
  hpMult: 1000,
  atkMult: 0.02,
  ...over,
});
const make = (team: SimConfig['team'], opts: Partial<BattleOptions> = {}, enemies: SimConfig['enemies'] = [enemy()]) =>
  createSimulation({ team, enemies }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });

const stateOf = (b: Battle, i = 0): PhainonState => b.st.units[i].mods[0] as unknown as PhainonState;
const enemyIndices = (b: Battle): number[] =>
  b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
/** Give `unit` the next turn: its AV is 0 and everyone else's is far away. */
const focus = (b: Battle, unit = 0): void => {
  for (let k = 0; k < b.st.units.length; k++) b.st.units[k].av = k === unit ? 0 : 1e9;
};
const hitName = (l: LogEntry): string | undefined => (l.data as { name?: string } | undefined)?.name;
const hitBase = (l: LogEntry): number => (l.data as { base: number }).base;
const hitDamage = (l: LogEntry): number => (l.data as { damage: number }).damage;
const hitToughness = (l: LogEntry): number => (l.data as { toughness: number }).toughness;
const hitsFrom = (b: Battle, mark: number, name?: string): LogEntry[] =>
  b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (name === undefined || hitName(l) === name));
const noUlt = (): never[] => [];

describe('白厄 Phainon (1408)', () => {
  it('火種 meter: max 12, no ordinary Energy, A2 +1 at battle start, A6 ATK +50%, E6 +6 at battle start', () => {
    const b = make([{ characterId: '1408', technique: false }]);
    expect(b.defs[0].maxEnergy).toBe(12);
    expect(b.defs[0].kit.meterLabel).toBe('火種');
    expect(b.defs[0].kit.ultThreshold!(b.ctx, 0)).toBe(12);
    expect(b.defs[0].kit.abilities.ult.energyCost).toBe(12);
    expect(b.st.units[0].energy).toBe(1); // A2 行向世界終點
    expect(b.defs[0].kit.energyGain!(b.ctx, 0, 20, 'test')).toBe(0);
    expect(b.defs[0].kit.abilities.skill.energy).toBe(0);
    const a6 = b.ctx.status(0, 'phainon:a6');
    expect(a6?.stats?.ATK_P).toBeCloseTo(0.5, 6);
    expect(a6?.stacks).toBe(1);
    // The default starting-energy ratio must not leak into the 火種 meter.
    const b2 = createSimulation({ team: [{ characterId: '1408', technique: false }], enemies: [enemy()] }, { log: true, startSp: 3 });
    expect(b2.st.units[0].energy).toBe(1);
    // E6: battle start +6 火種 (with A2: 7).
    const b6 = make([{ characterId: '1408', technique: false, eidolon: 6 }]);
    expect(b6.st.units[0].energy).toBe(7);

    // Technique 終結之始: teammates +25 Energy, +2 毀傷, +1 SP, and a 200% wave-start AoE.
    const bt = make([{ characterId: '1408' }, { characterId: '1105', technique: false }], { startSp: 3 }, [{ ...enemy(), count: 1 }]);
    const et = enemyIndices(bt)[0];
    expect(bt.st.sp).toBe(4);
    expect(bt.st.units[1].energy).toBe(25);
    expect(stateOf(bt).ruin).toBe(2);
    expect(bt.st.units[0].energy).toBe(1); // A2 only; the technique gives no 火種
    const wave = hitsFrom(bt, 0, '終結之始');
    expect(wave).toHaveLength(1);
    expect(hitBase(wave[0])).toBeCloseTo(2.0 * bt.ctx.stats(0).ATK!, 4);
    expect(hitToughness(wave[0])).toBe(20);
    expect(wave[0].target).toBe(et);
  });

  it('Skill 黎明創世，地闢天開 gains 2 火種 and blasts 300%/120% at Lv10; 火種 overflow is capped at 3', () => {
    const b = make([{ characterId: '1408', technique: false }], { startSp: 5 }, [{ ...enemy(), count: 2 }]);
    const es = enemyIndices(b);
    const st = stateOf(b);
    b.st.units[0].energy = 0;
    focus(b, 0);
    const mark = b.st.log.length;
    advance(b, { ults: noUlt, action: () => ({ ability: 'skill', targets: [es[0]] }) });
    expect(b.st.units[0].energy).toBe(2);
    const atk = b.ctx.stats(0).ATK!;
    const main = hitsFrom(b, mark, '黎明創世，地闢天開');
    const adj = hitsFrom(b, mark, '黎明創世，地闢天開·相鄰');
    expect(main).toHaveLength(1);
    expect(adj).toHaveLength(1);
    expect(hitBase(main[0])).toBeCloseTo(3.0 * atk, 4);
    expect(hitBase(adj[0])).toBeCloseTo(1.2 * atk, 4);

    // Overflow: at the 12-point cap, further gains are kept up to 3.
    b.st.units[0].energy = 12;
    for (let n = 0; n < 3; n++) {
      focus(b, 0);
      advance(b, { ults: noUlt, action: () => ({ ability: 'skill', targets: [es[0]] }) });
    }
    expect(b.st.units[0].energy).toBe(12);
    expect(st.overflow).toBe(3);
  });

  it('Talent & A4: enemy/ally targeting grants 火種 (ally also CD +30%/3 turns); teammate heal/shield grants DMG +45%/4 turns; teammate Energy restore grants +1 火種', () => {
    // An enemy Basic ATK targeting Phainon (solo team → the only target).
    const b = make([{ characterId: '1408', technique: false }]);
    const e = enemyIndices(b)[0];
    b.st.units[0].energy = 0;
    focus(b, e);
    advance(b, { ults: noUlt, action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.st.units[0].energy).toBe(1);
    expect(b.ctx.status(0, 'phainon:talentCd')).toBeUndefined();

    // A teammate's Skill targeting Phainon: +1 火種 and CRIT DMG +30% for 3 turns.
    const c = make([{ characterId: '1408', technique: false }, { characterId: '1202', technique: false }]);
    c.st.units[0].energy = 0;
    focus(c, 1);
    advance(c, {
      ults: noUlt,
      action: (_bb, i) => (i === 1 ? { ability: 'skill', targets: [0] } : { ability: 'basic', targets: [] }),
    });
    expect(c.st.units[0].energy).toBe(1);
    const cd = c.ctx.status(0, 'phainon:talentCd');
    expect(cd?.stats?.CD).toBeCloseTo(0.3, 6);
    expect(cd?.remaining).toBe(3);

    // A4: teammate heal and shield → DMG +45% for 4 turns (once per turn).
    const h = make([{ characterId: '1408', technique: false }, { characterId: '1105', technique: false }]);
    h.st.units[0].hp -= 500;
    const heal = h.ctx.heal(1, 0, {}, 200);
    expect(heal).toBeGreaterThan(0);
    const a4 = h.ctx.status(0, 'phainon:a4');
    expect(a4?.stats?.DMG_P).toBeCloseTo(0.45, 6);
    expect(a4?.remaining).toBe(4);
    expect(stateOf(h).a4Turn).toBe(h.st.turnSeq);
    const sh = make([{ characterId: '1408', technique: false }, { characterId: '1001', technique: false }]);
    sh.ctx.addShield(0, { id: 'test:shield', name: '測試護盾', amount: 100, source: 1 });
    expect(sh.ctx.status(0, 'phainon:a4')?.stats?.DMG_P).toBeCloseTo(0.45, 6);

    // A teammate's Energy-restoring Ultimate: Talent +1 and A4 +1 火種 (even when already at 12/12 火種 -> overflow).
    const t = make([{ characterId: '1408', technique: false }, { characterId: '1202', technique: false }]);
    t.st.units[0].energy = 0;
    t.st.units[1].energy = t.defs[1].maxEnergy;
    advance(t, {
      ults: () => [{ unit: 1, ability: 'ult', targets: [0] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    expect(t.st.units[0].energy).toBe(2);
    expect(t.ctx.status(0, 'phainon:talentCd')?.stats?.CD).toBeCloseTo(0.3, 6);
    t.st.units[0].energy = 12;
    t.st.units[1].energy = t.defs[1].maxEnergy;
    advance(t, {
      ults: () => [{ unit: 1, ability: 'ult', targets: [0] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    expect(stateOf(t).overflow).toBe(2); // Talent +1 and A4 +1 both go into overflow at 12/12
  });

  it('Ultimate 永劫燔世，其將背負: transforms at 12 火種, opens the domain, implants Physical weakness, fixes SPD to 60% base, grants 8 extra turns and the final strike, then returns overflow + A2 火種, A6 stack and ally SPD', () => {
    const b = make([{ characterId: '1408', technique: false }]);
    const e = enemyIndices(b)[0];
    const st = stateOf(b);
    // The Ultimate cannot be cast below 12 火種.
    b.st.units[0].energy = 11;
    expect(() =>
      advance(b, {
        ults: () => [{ unit: 0, ability: 'ult', targets: [e] }],
        action: () => ({ ability: 'basic', targets: [e] }),
      }),
    ).toThrow(/enough energy/);
    b.st.units[0].energy = 12;
    st.overflow = 2;
    const baseAtk = b.defs[0].base.ATK;
    const baseHp = b.defs[0].base.HP;
    const baseSpd = b.defs[0].base.SPD;
    advance(b, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [e] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    expect(st.transformed).toBe(true);
    expect(st.extraTurnsLeft).toBe(8);
    expect(st.ruin).toBe(4);
    expect(b.st.units[0].energy).toBe(0);
    expect(st.overflow).toBe(2);
    expect(b.ctx.status(0, 'phainon:domain')).toBeDefined();
    expect(hasWeakness(b.ctx, e, 'Physical')).toBe(true);
    expect(b.defs[e].enemy!.weaknesses).not.toContain('Physical');
    expect(b.ctx.stats(0).SPD).toBeCloseTo(baseSpd * 0.6, 6);
    // Khaslana talent Lv10: ATK +80%, Max HP +270%; A6 +50% ATK.
    expect(b.ctx.stats(0).ATK).toBeCloseTo(baseAtk * (1 + 0.8 + 0.5), 6);
    expect(b.ctx.stats(0).HP).toBeCloseTo(baseHp * (1 + 2.7), 6);
    // Khaslana is immune to control debuffs.
    b.ctx.apply(0, { id: 'test:stun', name: '測試眩暈', kind: 'control', control: 'stun', turns: 1 }, e);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();

    // 7 actionable extra turns (the 8th is the final strike); enemies may take natural turns as AV advances at 60% base SPD.
    let khaslanaActions = 0;
    while (khaslanaActions < 7) {
      const before = st.extraTurnsLeft;
      const r = advance(b, {
        ults: noUlt,
        action: (_bb, i) => (i === 0 ? { ability: 'khaslanaBasic', targets: [e] } : { ability: 'basic', targets: [] }),
      });
      if (r.kind === 'action' && r.unit === 0) {
        expect(r.ability).toBe('khaslanaBasic');
        expect(st.extraTurnsLeft).toBe(before - 1);
        khaslanaActions++;
      }
    }
    expect(st.ruin).toBe(7); // 4 + 7×2, capped at 7

    // Advance through any due enemy turns until Khaslana's 8th extra turn (final strike -> skip).
    let mark = b.st.log.length;
    let r8 = advance(b, {
      ults: noUlt,
      action: (_bb, i) => {
        if (i === 0) throw new Error('the final-strike turn must not offer an action');
        return { ability: 'basic', targets: [] };
      },
    });
    while (r8.kind === 'action' && r8.unit !== 0) {
      mark = b.st.log.length;
      r8 = advance(b, {
        ults: noUlt,
        action: (_bb, i) => {
          if (i === 0) throw new Error('the final-strike turn must not offer an action');
          return { ability: 'basic', targets: [] };
        },
      });
    }
    expect(r8.kind).toBe('skip');
    // 7 intervals at 60% of 94 base SPD elapsed on the timeline.
    expect(b.st.totalAv).toBeCloseTo(7 * (10000 / (baseSpd * 0.6)), 3);
    const finalHit = hitsFrom(b, mark, '最後一擊');
    expect(finalHit).toHaveLength(1);
    // 960% at Ult Lv10 × ATK (Khaslana +80%, A6 stack 1 +50%) split over 1 enemy.
    expect(hitBase(finalHit[0])).toBeCloseTo(9.6 * baseAtk * (1 + 0.8 + 0.5), 4);
    expect(hitToughness(finalHit[0])).toBe(20);

    expect(st.transformed).toBe(false);
    expect(b.ctx.status(0, 'phainon:domain')).toBeUndefined();
    expect(hasWeakness(b.ctx, e, 'Physical')).toBe(false);
    expect(b.st.units[0].energy).toBe(5); // overflow 2 returned + A2 3
    expect(st.overflow).toBe(0);
    expect(b.ctx.status(0, 'phainon:a6')?.stacks).toBe(2);
    expect(b.ctx.status(0, 'phainon:endSpd')?.stats?.SPD_P).toBeCloseTo(0.15, 6);
  });

  it('Khaslana abilities: 創生•血棘渡亡 gains 2 毀傷, blasts 250%/75% and heals 20% Max HP; 支柱•死星天裁 cleanses debuffs and consumes 4 毀傷 for 16 hits + 450% split', () => {
    const b = make([{ characterId: '1408', technique: false }], {}, [{ ...enemy(), count: 2 }]);
    const es = enemyIndices(b);
    const st = stateOf(b);
    b.st.units[0].energy = 12;
    advance(b, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es[0]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    const maxHp = b.st.units[0].maxHp;

    // Extra turn 1: enhanced Basic on es[0].
    b.ctx.apply(0, { id: 'test:debuff', name: '測試減速', kind: 'debuff', stats: { SPD_P: -0.1 }, turns: 2 }, es[0]);
    b.st.units[0].hp = 1000;
    let mark = b.st.log.length;
    const r1 = advance(b, { ults: noUlt, action: () => ({ ability: 'khaslanaBasic', targets: [es[0]] }) });
    expect(r1.kind).toBe('action');
    const atk = b.ctx.stats(0).ATK!;
    const mainHit = hitsFrom(b, mark, '創生•血棘渡亡');
    const adjHit = hitsFrom(b, mark, '創生•血棘渡亡·相鄰');
    expect(mainHit).toHaveLength(1);
    expect(adjHit).toHaveLength(1);
    expect(hitBase(mainHit[0])).toBeCloseTo(2.5 * atk, 4); // Basic Lv6: 250%
    expect(hitBase(adjHit[0])).toBeCloseTo(0.75 * atk, 4); // 75%
    expect(hitToughness(mainHit[0])).toBe(30);
    expect(st.ruin).toBe(6);
    expect(b.st.units[0].hp).toBeCloseTo(1000 + 0.2 * maxHp, 2); // heal after attacking

    // Extra turn 2: 支柱•死星天裁 consumes the 4 remaining 毀傷 (6 → 2).
    let r2 = advance(b, {
      ults: noUlt,
      action: (_bb, i) => (i === 0 ? { ability: 'pillar', targets: [es[0]] } : { ability: 'basic', targets: [] }),
    });
    while (r2.kind === 'action' && r2.unit !== 0) {
      r2 = advance(b, {
        ults: noUlt,
        action: (_bb, i) => (i === 0 ? { ability: 'pillar', targets: [es[0]] } : { ability: 'basic', targets: [] }),
      });
    }
    expect(r2.kind).toBe('action');
    expect(b.ctx.status(0, 'test:debuff')).toBeUndefined(); // debuffs cleansed
    expect(st.ruin).toBe(2);
    const atk2 = b.ctx.stats(0).ATK!;
    const bounce = hitsFrom(b, 0, '支柱•死星天裁');
    const split = hitsFrom(b, 0, '支柱•死星天裁·均分');
    expect(bounce).toHaveLength(16); // 4 hits per 毀傷 × 4 毀傷
    expect(split).toHaveLength(2); // 450% split evenly over 2 enemies
    for (const h of bounce) expect(hitBase(h)).toBeCloseTo(0.45 * atk2, 4);
    for (const h of split) expect(hitBase(h)).toBeCloseTo(2.25 * atk2, 4);
    const totalBase = [...bounce, ...split].reduce((s, l) => s + hitBase(l), 0);
    expect(totalBase).toBeCloseTo(11.7 * atk2, 3); // params[4]: 1170% at Lv10
  });

  it('災厄•弒魂焚詔: gains 毀傷 equal to the enemy count + 弒魂之熾, forces enemies to act, then counters at +20% per stack', () => {
    const b = make([{ characterId: '1408', technique: false }], {}, [{ ...enemy(), count: 2 }]);
    const es = enemyIndices(b);
    const st = stateOf(b);
    b.st.units[0].energy = 12;
    advance(b, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es[0]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    const enemyAction = (_bb: Battle, i: number) =>
      i === 0 ? { ability: 'khaslanaBasic', targets: [es[0]] } : { ability: 'basic', targets: [] };

    // Extra turn 1: 災厄•弒魂焚詔.
    const cast = advance(b, {
      ults: noUlt,
      action: (bb, i) => (i === 0 ? { ability: 'calamity', targets: [...es] } : enemyAction(bb, i)),
    });
    expect(cast).toMatchObject({ kind: 'action', unit: 0, ability: 'calamity' });
    expect(st.ruin).toBe(6); // 4 + 2 enemies
    expect(st.soulscorch).toBe(1);
    expect(st.awaitingCounter).toBe(true);
    expect(b.ctx.status(0, 'phainon:soulscorch')?.stats?.DMG_REDUCTION).toBeCloseTo(0.75, 6);

    // The two enemies act immediately (extra turns), each adding a 弒魂之熾 stack.
    const r1 = advance(b, { ults: noUlt, action: enemyAction });
    expect(r1).toMatchObject({ kind: 'action', unit: es[0] });
    expect(st.soulscorch).toBe(2);
    expect(st.awaitingCounter).toBe(true);

    const r2 = advance(b, { ults: noUlt, action: enemyAction });
    expect(r2).toMatchObject({ kind: 'action', unit: es[1] });
    // Both acted → counter fires and 弒魂之熾 is removed.
    expect(st.soulscorch).toBe(0);
    expect(st.awaitingCounter).toBe(false);
    expect(b.ctx.status(0, 'phainon:soulscorch')).toBeUndefined();
    const atk = b.ctx.stats(0).ATK!;
    const factor = 1 + 0.2 * 3; // 3 stacks: 1 from the cast + 2 enemy actions
    const aoe = hitsFrom(b, 0, '災厄•弒魂焚詔');
    expect(aoe).toHaveLength(2);
    for (const h of aoe) expect(hitBase(h)).toBeCloseTo(0.4 * factor * atk, 3);
    const bounces = hitsFrom(b, 0, '災厄•弒魂焚詔·彈射');
    expect(bounces).toHaveLength(4);
    for (const h of bounces) expect(hitBase(h)).toBeCloseTo(0.3 * factor * atk, 3);

    // After the counter, Khaslana's extra-turn sequence resumes (after any faster natural enemy turns).
    let r3 = advance(b, { ults: noUlt, action: enemyAction });
    while (r3.kind === 'action' && r3.unit !== 0) {
      r3 = advance(b, { ults: noUlt, action: enemyAction });
    }
    expect(r3).toMatchObject({ kind: 'action', unit: 0, ability: 'khaslanaBasic' });
  });

  it('eidolons: E1 speed/CD, E2 RES PEN + extra turn, E4 extra 弒魂之熾 stacks, E6 uncapped overflow + true damage', () => {
    // E1: speed ratio 66% + 1.5% per enemy defeated this battle (cap 84%); Ult grants CD +50% / 3 turns.
    const b1 = make([{ characterId: '1408', technique: false, eidolon: 1 }], {}, [{ ...enemy(), count: 3 }]);
    const es1 = enemyIndices(b1);
    const st1 = stateOf(b1);
    b1.st.units[es1[0]].hp = 1;
    b1.ctx.hit(0, es1[0], { element: 'Physical', kind: 'ult', baseOverride: 1e6, trueDamage: true, name: 'test' });
    expect(st1.defeated).toBe(1);
    b1.st.units[0].energy = 12;
    advance(b1, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es1[1]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    expect(b1.ctx.stats(0).SPD).toBeCloseTo(94 * (0.66 + 0.015), 6);
    expect(b1.ctx.status(0, 'phainon:e1')?.stats?.CD).toBeCloseTo(0.5, 6);
    expect(b1.ctx.status(0, 'phainon:e1')?.remaining).toBe(3);
    st1.defeated = 20;
    b1.ctx.touch(0);
    expect(b1.ctx.stats(0).SPD).toBeCloseTo(94 * 0.84, 6);

    // E2: Physical RES PEN +20% while transformed; consuming 4 毀傷 grants an extra turn.
    const b2 = make([{ characterId: '1408', technique: false, eidolon: 2 }], {}, [{ ...enemy(), count: 2 }]);
    const es2 = enemyIndices(b2);
    const st2 = stateOf(b2);
    b2.st.units[0].energy = 12;
    advance(b2, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es2[0]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    expect(b2.ctx.stats(0).Physical_RES_PEN).toBeCloseTo(0.2, 6);
    expect(st2.extraTurnsLeft).toBe(8);
    advance(b2, { ults: noUlt, action: () => ({ ability: 'pillar', targets: [es2[0]] }) });
    expect(st2.ruin).toBe(0);
    expect(st2.extraTurnsLeft).toBe(8); // 8 − 1 (turn start) + 1 (E2)

    // E4: 災厄•弒魂焚詔 starts with 1 + 4 = 5 弒魂之熾 stacks.
    const b4 = make([{ characterId: '1408', technique: false, eidolon: 4 }], {}, [{ ...enemy(), count: 2 }]);
    const es4 = enemyIndices(b4);
    const st4 = stateOf(b4);
    b4.st.units[0].energy = 12;
    advance(b4, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es4[0]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    advance(b4, {
      ults: noUlt,
      action: (_bb, i) => (i === 0 ? { ability: 'calamity', targets: [...es4] } : { ability: 'basic', targets: [] }),
    });
    expect(st4.soulscorch).toBe(5);

    // E6: battle start +6 火種, uncapped overflow, 36% true damage after 支柱•死星天裁.
    const b6 = make([{ characterId: '1408', technique: false, eidolon: 6 }], { startSp: 5 }, [{ ...enemy(), count: 2 }]);
    const es6 = enemyIndices(b6);
    const st6 = stateOf(b6);
    expect(b6.st.units[0].energy).toBe(7);
    b6.st.units[0].energy = 12;
    for (let n = 0; n < 3; n++) {
      focus(b6, 0);
      advance(b6, { ults: noUlt, action: () => ({ ability: 'skill', targets: [es6[0]] }) });
    }
    expect(st6.overflow).toBe(6); // 2 + 2 + 2, past the normal 3-point cap
    b6.st.units[0].energy = 12;
    b6.st.units[es6[0]].hp = b6.st.units[es6[0]].maxHp * 0.5;
    advance(b6, {
      ults: () => [{ unit: 0, ability: 'ult', targets: [es6[1]] }],
      action: () => {
        throw new Error('no turn expected');
      },
    });
    const mark = b6.st.log.length;
    advance(b6, { ults: noUlt, action: () => ({ ability: 'pillar', targets: [es6[1]] }) });
    const pillarHits = b6.st.log
      .slice(mark)
      .filter((l) => l.kind === 'hit' && ((hitName(l) ?? '').startsWith('支柱•死星天裁')));
    const totalDamage = pillarHits.reduce((s, l) => s + hitDamage(l), 0);
    expect(totalDamage).toBeGreaterThan(0);
    const trueHit = hitsFrom(b6, mark, '星魂6·蝕火殘陽');
    expect(trueHit).toHaveLength(1);
    expect(trueHit[0].target).toBe(es6[1]); // the highest-HP enemy
    expect(hitBase(trueHit[0])).toBeCloseTo(0.36 * totalDamage, 2);
    expect(hitDamage(trueHit[0])).toBeCloseTo(hitBase(trueHit[0]), 2); // true damage bypasses all zones
  });

  it('domain 時墟鐵墓 sends teammates off-field (untargetable, activating Planar 321 妖精織夢的樂園 +36% DMG)', () => {
    const b = make([
      {
        characterId: '1408',
        technique: false,
        relics: {
          pieces: [
            { slot: 'sphere', setId: '321', main: 'Physical_DMG' },
            { slot: 'rope', setId: '321', main: 'ATK_P' },
          ],
        },
      },
      { characterId: '1202', technique: false },
      { characterId: '1313', technique: false },
      { characterId: '1105', technique: false },
    ]);
    const e = enemyIndices(b)[0];
    b.st.units[0].energy = 12;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    // Only Phainon remains targetable on the ally side; Planar 321 sees 1 ally (< 4 → 3 stacks × 12% = 36% DMG).
    expect(b.ctx.enemiesOf(e)).toEqual([0]);
    const hit = b.ctx.hit(0, e, { element: 'Physical', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.dmgBoost).toBeGreaterThanOrEqual(0.36 + 0.388 - 1e-6);
  });
});
