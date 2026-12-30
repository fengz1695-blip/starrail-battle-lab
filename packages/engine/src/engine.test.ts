import { describe, expect, it } from 'vitest';
import {
  advance,
  autoDriver,
  cloneBattle,
  createBattle,
  cycleOf,
  DEFAULT_RULES,
  getStats,
  legalActions,
  run,
  type AbilityKind,
  type Battle,
  type Ctx,
  type Driver,
  type GameEvent,
  type Kit,
  type Module,
  type Rules,
  type UnitDef,
} from '../src/index.ts';

const near = (actual: number, expected: number): void => expect(actual).toBeCloseTo(expected, 9);

/** A no-frills kit: one single-target Fire attack per ability kind, scaling on ATK. */
function plainKit(multiplier = 1): Kit {
  const make = (id: AbilityKind, energy: number, sp: number, toughness: number): Kit['abilities'][string] => ({
    id,
    kind: id,
    name: id,
    energy,
    sp,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      ctx.attack(self, targets, { element: 'Fire', kind: id, scaling: { ATK: multiplier }, toughness }, id);
    },
  });
  return {
    id: 'plain',
    abilities: {
      basic: make('basic', 20, 1, 30),
      skill: make('skill', 30, -1, 30),
      ult: make('ult', 5, 0, 60),
    },
  };
}

interface UnitSpec {
  key: string;
  side: 'ally' | 'enemy';
  spd?: number;
  atk?: number;
  def?: number;
  hp?: number;
  energy?: number;
  equipment?: UnitDef['equipment'];
  kit?: Kit;
  modules?: Module[];
  enemy?: Partial<NonNullable<UnitDef['enemy']>>;
  wave?: number;
  order?: number;
}

function unit(spec: UnitSpec, index: number): UnitDef {
  const side = spec.side;
  const base = { HP: spec.hp ?? 8000, ATK: spec.atk ?? 1000, DEF: spec.def ?? 800, SPD: spec.spd ?? 100 };
  return {
    key: spec.key,
    name: spec.key,
    side,
    order: spec.order ?? index,
    element: 'Fire',
    level: 80,
    base,
    trace: { CR: 0.05, CD: 0.5 }, // every character's intrinsic crit stats
    equipment: spec.equipment ?? {},
    maxEnergy: side === 'ally' ? (spec.energy ?? 120) : 0,
    kit: spec.kit ?? plainKit(),
    modules: spec.modules,
    enemy: side === 'enemy' ? { maxToughness: 60, weaknesses: ['Fire'], ...spec.enemy } : undefined,
    wave: spec.wave ?? 0,
  };
}

type Options = Parameters<typeof createBattle>[1];

/** One ally against one enemy. The battle is already underway when returned. */
function duel(ally: Partial<UnitSpec> = {}, enemy: Partial<UnitSpec> = {}, rules: Partial<Rules> = {}, options: Options = {}): Battle {
  return createBattle(
    [unit({ key: 'ally', side: 'ally', ...ally }, 0), unit({ key: 'enemy', side: 'enemy', ...enemy }, 1)],
    { log: false, techniques: false, ...options },
    rules,
  );
}

/** A driver that never ultimates and always uses the basic attack on the first living foe. */
const basics: Driver = { action: (b, i) => legalActions(b, i)[0] };
const holdUlt = autoDriver({ ults: 'never' });

/** Records every event the engine emits to one unit's modules. */
function recorder(): { module: Module; events: GameEvent[] } {
  const events: GameEvent[] = [];
  return { module: { id: 'recorder', on: (event) => void events.push(event) }, events };
}

describe('stats stacking', () => {
  it('applies base × (1 + percent) + flat stats', () => {
    const b = duel({ atk: 500, equipment: { ATK_F: 100, ATK_P: 0.25 } });
    b.defs[0].trace = { ATK_P: 0.18 };
    b.ctx.apply(0, { id: 'buff', name: 'buff', kind: 'buff', stats: { ATK_P: 0.4, ATK_C: 50 } });
    near(getStats(b, 0).ATK!, 500 * 1.83 + 100 + 50);
  });

  it('scales speed by base × (1 + percent) + flat speed (boots and other flat SPD are not multiplied)', () => {
    const b = duel({ spd: 101, equipment: { SPD_F: 25 } });
    b.ctx.apply(0, { id: 'haste', name: 'haste', kind: 'buff', stats: { SPD_P: 0.25 } });
    near(getStats(b, 0).SPD!, 101 * 1.25 + 25);
  });

  it('moves current HP with max HP and never below 1 while alive', () => {
    const b = duel({ hp: 8000 });
    b.st.units[0].hp = 100;
    b.ctx.apply(0, { id: 'hp', name: 'hp', kind: 'buff', stats: { HP_P: 0.2 } });
    near(b.st.units[0].maxHp, 9600);
    near(b.st.units[0].hp, 1700);
    b.ctx.removeStatus(0, 'hp');
    b.st.units[0].hp = 100;
    b.ctx.apply(0, { id: 'hp', name: 'hp', kind: 'buff', stats: { HP_P: -0.5 } });
    expect(b.st.units[0].hp).toBe(1);
  });
});

describe('healable HP cap statuses', () => {
  it('limits healing to a fraction of max HP without reducing current HP', () => {
    const b = duel();
    b.st.units[0].hp = 1000;
    b.ctx.apply(0, { id: 'life-drain', name: '噬命', kind: 'debuff', healableHpCapRatio: 0.6 }, 1);
    near(b.ctx.heal(1, 0, { HP: 1 }), 3800);
    near(b.st.units[0].hp, 4800);

    b.ctx.removeStatus(0, 'life-drain');
    near(b.ctx.heal(1, 0, { HP: 1 }), 3200);
    near(b.st.units[0].hp, 8000);
  });

  it('uses the strictest active cap and restores the looser cap when the strict status is removed', () => {
    const b = duel();
    b.st.units[0].hp = 1000;
    b.ctx.apply(0, { id: 'cap-a', kind: 'debuff', healableHpCapRatio: 0.8 }, 1);
    b.ctx.apply(0, { id: 'cap-b', kind: 'debuff', healableHpCapRatio: 0.5 }, 1);
    near(b.ctx.heal(1, 0, { HP: 1 }), 3000);
    near(b.st.units[0].hp, 4000);

    b.ctx.removeStatus(0, 'cap-b');
    near(b.ctx.heal(1, 0, { HP: 1 }), 2400);
    near(b.st.units[0].hp, 6400);
  });

  it('does not lower HP already above the active healing cap', () => {
    const b = duel();
    b.st.units[0].hp = 6000;
    b.ctx.apply(0, { id: 'life-drain', kind: 'debuff', healableHpCapRatio: 0.4 }, 1);
    expect(b.st.units[0].hp).toBe(6000);
    expect(b.ctx.heal(1, 0, { HP: 1 })).toBe(0);
    expect(b.st.units[0].hp).toBe(6000);
  });
});

describe('damage formula', () => {
  it('multiplies every zone in order', () => {
    const b = duel({ atk: 1000 }, { def: 1150, enemy: { maxToughness: 1e6 } }, {}, { critMode: 'expectation' });
    const bd = b.ctx.hit(0, 1, { element: 'Fire', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    near(bd.base, 1000);
    near(bd.critMulti, 1 + 0.05 * 0.5); // 5% crit rate, 50% crit damage, averaged
    near(bd.defMulti, 100 / (115 + 100)); // enemy level 85 → DEF 1050; 1050 / 10 = 115
    near(bd.resMulti, 1);
    near(bd.universal, 0.9);
    near(bd.damage, 1000 * 1.025 * (100 / 215) * 0.9);
  });

  it('caps crit rate at 100% when rolling and replays the same rolls for the same seed', () => {
    const always = duel({ atk: 1000, equipment: { CR: 2 } }, { hp: 1e9, enemy: { maxToughness: 1e6 } }, {}, { critMode: 'roll' });
    near(getStats(always, 0).CR!, 2.05);
    expect(always.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].crit).toBe(true);

    const roll = (seed: number): boolean[] => {
      const b = duel({ atk: 1000 }, { hp: 1e12, enemy: { maxToughness: 1e6 } }, {}, { critMode: 'roll', seed });
      return Array.from({ length: 200 }, () => b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 } })[0].crit);
    };
    const rolls = roll(7);
    expect(rolls).toEqual(roll(7));
    const crits = rolls.filter(Boolean).length;
    expect(crits).toBeGreaterThan(0);
    expect(crits).toBeLessThan(200);
  });

  it('allows additional damage to crit and benefit from elemental DMG%, while break damage skips crit and DMG boost', () => {
    const b = duel({ atk: 1000, equipment: { CR: 1, CD: 1, DMG_P: 0.5, Fire_DMG: 0.224 } });
    const add = b.ctx.hit(0, 1, { element: 'Fire', kind: 'additional', baseOverride: 100 })[0];
    expect(add.crit).toBe(true);
    near(add.breakdown.dmgBoost, 0.724);
    const nonCritAdd = b.ctx.hit(0, 1, { element: 'Fire', kind: 'additional', baseOverride: 100, canCrit: false, boost: 'dmgOnly' })[0];
    expect(nonCritAdd.crit).toBe(false);
    near(nonCritAdd.breakdown.dmgBoost, 0.5);
    const brk = b.ctx.hit(0, 1, { element: 'Fire', kind: 'break', baseOverride: 100, boost: 'none' })[0];
    expect(brk.crit).toBe(false);
    near(brk.breakdown.dmgBoost, 0);
  });

  it('does not hard-cap vulnerability at +250%', () => {
    const b = duel({ atk: 1000 }, { hp: 1e9, enemy: { maxToughness: 1e6 } });
    b.ctx.apply(1, { id: 'high-vulnerability', name: 'high vulnerability', kind: 'debuff', stats: { VULN: 3 } }, 0);
    const hit = b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', baseOverride: 100, canCrit: false })[0];
    near(hit.breakdown.vuln, 3);
  });

  it('lets RES PEN push resistance below zero', () => {
    const b = duel({ atk: 1000, equipment: { RES_PEN: 0.3, Fire_RES_PEN: 0.2 } }, { enemy: { res: { Fire: 0.2 }, maxToughness: 1e6 } });
    const bd = b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    near(bd.resPen, 0.5);
    near(bd.resMulti, 1.3);
  });
});

describe('action value', () => {
  /** An enemy that neither dies nor gets broken, so only speed decides the turn order. */
  const tough: Partial<UnitSpec> = { hp: 1e9, atk: 1, enemy: { maxToughness: 1e6 } };

  it('orders turns by action value and carries the remainder', () => {
    const b = duel({ spd: 125, hp: 1e9 }, tough);
    const seen: string[] = [];
    for (let n = 0; n < 4; n++) {
      advance(b, holdUlt);
      seen.push(`${b.defs[b.st.next].key}@${b.st.units[b.st.next].av}`);
    }
    // bars: ally 80, enemy 100 → after ally: enemy 20 · after enemy: ally 60 · after ally: enemy 40 · after enemy: ally 40
    expect(seen).toEqual(['enemy@20', 'ally@60', 'enemy@40', 'ally@40']);
    near(b.st.totalAv, 80 + 20 + 60 + 40);
    // 200 AV: 0T covers 0..150 AV (cycle 1), 150..250 AV is cycle 2 (1T).
    expect(cycleOf(b)).toBe(2);
  });

  it('breaks ties by lineup position', () => {
    const b = duel({ spd: 100, hp: 1e9 }, { ...tough, spd: 100 });
    advance(b, holdUlt);
    expect(b.st.next).toBe(1);
  });

  it('keeps a waiting unit\u0027s distance to act when its speed changes', () => {
    const b = duel({ spd: 100, hp: 1e9 }, { ...tough, spd: 50 });
    advance(b, basics); // ally: 100 AV elapsed, enemy had 100 AV left at speed 50
    near(b.st.units[1].av, 100);
    b.ctx.apply(1, { id: 'slow', name: 'slow', kind: 'debuff', stats: { SPD_P: -0.5 } });
    advance(b, basics); // rescaled to 200 AV, so the ally (100) acts again: enemy left with 100
    near(b.st.units[1].av, 100);
    near(b.st.units[1].spd, 25);
    advance(b, basics); // the tie goes to the ally again: the enemy is due
    near(b.st.units[1].av, 0);
    advance(b, basics); // the enemy's turn: 200 AV after the slow, as its slower bar required
    near(b.st.totalAv, 100 + 200);
    near(b.st.units[1].av, 10000 / 25); // and it starts a fresh, slower action bar
  });

  it('keeps delays applied to a scheduled extra turn when its AV marker is restored', () => {
    const b = duel({ modules: [recorder().module] }, { spd: 50, enemy: { maxToughness: 1e6 } });
    b.ctx.scheduleExtraTurn(1, 40);
    near(b.st.units[1].av, 40);
    b.ctx.delay(1, 0.25); // 25% of this unit's 200 AV natural bar (10000 / 50) = 50 AV
    near(b.st.units[1].av, 90);
    near(b.st.units[1].scheduledExtraAv ?? -1, 90);
    b.ctx.advance(1, 0.2); // 20% of 200 AV = 40 AV
    near(b.st.units[1].av, 50);
    near(b.st.units[1].scheduledExtraAv ?? -1, 50);
  });

  it('advances, delays and grants extra turns', () => {
    const rec = recorder();
    const b = duel({ modules: [rec.module] }, { spd: 50, enemy: { maxToughness: 1e6 } }); // unbreakable: a break would delay it
    advance(b, basics); // ally turn: enemy now 100 AV away
    b.ctx.delay(1, 0.25);
    near(b.st.units[1].av, 150);
    b.ctx.advance(1, 0.5);
    near(b.st.units[1].av, 50);
    b.ctx.extraTurn(0);
    near(b.st.units[0].av, 0);
    expect(advance(b, basics)).toMatchObject({ kind: 'action', unit: 0 });
    expect(rec.events.filter((e) => e.type === 'turnStart').map((e) => (e as { extra: boolean }).extra)).toEqual([false, true]);
    near(b.st.units[1].av, 50); // an extra turn moves nobody else
  });

  it('preserves the natural action bar when an out-of-turn extra turn ends', () => {
    const rec = recorder();
    const b = duel({ spd: 100, modules: [rec.module] }, { spd: 50, enemy: { maxToughness: 1e6 } });
    advance(b, basics); // ally acts at 100 AV; its next natural bar is 100 AV away
    b.ctx.advance(0, 0.6); // natural bar 100 -> 40
    near(b.st.units[0].av, 40);
    b.ctx.extraTurn(0);
    near(b.st.units[0].av, 0);
    expect(advance(b, basics)).toMatchObject({ kind: 'action', unit: 0 });
    expect(rec.events.filter((e) => e.type === 'turnStart').map((e) => (e as { extra: boolean }).extra)).toEqual([false, true]);
    near(b.st.units[0].av, 40); // extra turn did not wipe the accumulated bar or reset it to 100
    near(b.st.units[1].av, 100); // an immediate extra turn moves nobody else
  });

  it('attributes an action advance to the module owner, not an unrelated current actor', () => {
    const guest: Module = {
      id: 'guest-block',
      preventActionAdvance: (ctx, self, target) => ctx.status(self, 'guest') !== undefined && target !== self,
    };
    const selfAdvance: Module = {
      id: 'self-advance',
      on: (event, ctx, self) => {
        if (event.type === 'afterAttack' && event.unit === 0) ctx.advance(self, 0.5);
      },
    };
    const b = createBattle(
      [
        unit({ key: 'holder', side: 'ally', spd: 100, modules: [guest] }, 0),
        unit({ key: 'ally', side: 'ally', spd: 50, modules: [selfAdvance] }, 1),
        unit({ key: 'enemy', side: 'enemy', spd: 10, hp: 1e9 }, 2),
      ],
      { log: false, techniques: false },
    );
    b.ctx.apply(0, { id: 'guest', name: 'guest', kind: 'buff' }, 0);
    advance(b, basics); // holder (unit 0) attacks; ally 1's own passive advances itself during that attack
    // ally 1's 50% advance = 0.5 × 10000 / 50 = 100 AV
    // holder's 100 AV turn elapsed → ally 1 had 100 left, and its 100 AV advance brings it to 0.
    near(b.st.units[1].av, 0);
  });

  it('leaves off-field units untouched by advance, delay and extra turns', () => {
    let off = false;
    const offField: Module = { id: 'off', offField: () => off };
    const b = duel({ spd: 100, modules: [offField] }, { spd: 50, enemy: { maxToughness: 1e6 } });
    advance(b, basics); // the ally's own turn, still on the field
    off = true; // now off the field
    const av = b.st.units[0].av;
    b.ctx.advance(0, 0.5);
    near(b.st.units[0].av, av);
    b.ctx.delay(0, 0.25);
    near(b.st.units[0].av, av);
    b.ctx.extraTurn(0);
    expect(b.st.units[0].extraNext).toBe(false);
    near(b.st.units[0].av, av);
    b.ctx.scheduleExtraTurn(0, 10);
    expect(b.st.units[0].extraNext).toBe(false);
    near(b.st.units[0].av, av);
  });
});

describe('resources', () => {
  it('regenerates energy by ability, multiplied by the regen rate', () => {
    const b = duel({ energy: 120, equipment: { ERR: 0.25 } });
    advance(b, basics);
    near(b.st.units[0].energy, 120 * 0.5 + 20 * 1.25);
  });

  it('spends and gains skill points within the cap', () => {
    const b = duel();
    expect(b.st.sp).toBe(3);
    advance(b, holdUlt); // ally picks the skill
    expect(b.st.sp).toBe(2);
    advance(b, basics); // enemy basic
    advance(b, basics); // ally basic
    expect(b.st.sp).toBe(4);
    b.st.sp = 5;
    advance(b, basics);
    expect(b.st.sp).toBe(5);
  });

  it('empties energy on ultimate, then grants the ultimate\u0027s own regeneration', () => {
    const b = duel({ energy: 120 });
    b.st.units[0].energy = 120;
    expect(advance(b, autoDriver())).toMatchObject({ kind: 'ult', unit: 0 });
    near(b.st.units[0].energy, DEFAULT_RULES.ultEnergy);
  });

  it('restores energy to a character hit by an enemy attack', () => {
    const b = duel({ energy: 120 }, { spd: 200 }, {}, { startEnergyRatio: 0 });
    advance(b, basics); // the faster enemy acts first
    near(b.st.units[0].energy, DEFAULT_RULES.hitEnergy);
  });

  it('emits energyRestore for every positive restore attempt, and energy only when something was gained', () => {
    const rec = recorder();
    const b = duel({ energy: 120, modules: [rec.module] }, { spd: 0 });
    const energyEvents = () => rec.events.filter((e) => e.type === 'energy' || e.type === 'energyRestore');
    b.st.units[0].energy = 120;
    b.ctx.restoreEnergy(0, 30, 'at max');
    expect(energyEvents()).toEqual([{ type: 'energyRestore', unit: 0, attempted: 30, gained: 0, reason: 'at max' }]);
    b.st.units[0].energy = 100;
    b.ctx.restoreEnergy(0, 30, 'partial');
    near(b.st.units[0].energy, 120);
    expect(energyEvents().slice(1)).toEqual([
      { type: 'energyRestore', unit: 0, attempted: 30, gained: 20, reason: 'partial' },
      { type: 'energy', unit: 0, amount: 20, attempted: 30, reason: 'partial' },
    ]);
    b.ctx.restoreEnergy(0, 0, 'nothing');
    expect(energyEvents()).toHaveLength(3);
  });
});

describe('statuses', () => {
  it('counts a self-buff\u0027s turns from the turn it was cast in', () => {
    const atkWhenAttacking: number[] = [];
    const kit: Kit = {
      id: 't',
      createState: () => null,
      abilities: {
        ...plainKit().abilities,
        basic: {
          id: 'basic',
          kind: 'basic',
          energy: 20,
          sp: 1,
          use: (ctx, self, targets) => {
            // Cast the 2-turn buff once, then only attack on later turns.
            if (ctx.unit(self).mods[0] === null) {
              ctx.unit(self).mods[0] = 1;
              ctx.apply(self, { id: 'up', name: 'up', kind: 'buff', stats: { ATK_P: 0.5 }, turns: 2 });
            }
            atkWhenAttacking.push(ctx.stats(self).ATK!);
            ctx.attack(self, targets, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 } }, 'basic');
          },
        },
      },
    };
    const b = duel({ kit });
    advance(b, basics); // cast turn: 2 → 1 at turn end
    expect(b.ctx.status(0, 'up')?.remaining).toBe(1);
    advance(b, basics); // enemy
    advance(b, basics); // second ally turn: still up, then 1 → 0 and gone
    expect(b.ctx.status(0, 'up')).toBeUndefined();
    expect(atkWhenAttacking).toHaveLength(2);
    near(atkWhenAttacking[1], 1500);
  });

  it('expires "until end of turn" when the turn ends', () => {
    const kit: Kit = {
      id: 't',
      abilities: {
        ...plainKit().abilities,
        basic: {
          id: 'basic',
          kind: 'basic',
          energy: 20,
          sp: 1,
          use: (ctx, self, targets) => {
            ctx.apply(self, { id: 'now', name: 'now', kind: 'buff', stats: { CR_BOOST: 1 }, turns: 'turnEnd' });
            ctx.attack(self, targets, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 } }, 'basic');
          },
        },
      },
    };
    const b = duel({ kit });
    advance(b, basics);
    expect(b.ctx.status(0, 'now')).toBeUndefined();
  });

  it('stacks up to the cap and refreshes', () => {
    const b = duel();
    const spec = { id: 's', name: 's', kind: 'buff' as const, stats: { ATK_P: 0.1 }, turns: 2, maxStacks: 3 };
    for (let n = 0; n < 4; n++) b.ctx.apply(0, spec);
    expect(b.ctx.stacks(0, 's')).toBe(3);
    expect(b.ctx.status(0, 's')?.remaining).toBe(2);
    near(getStats(b, 0).ATK!, 1300);
  });

  it('advances the action-value wheel when a turn-start DoT defeats the acting unit', () => {
    const b = createBattle(
      [
        unit({ key: 'doomed', side: 'ally', spd: 250, hp: 8000 }, 0),
        unit({ key: 'next', side: 'ally', spd: 200, hp: 8000 }, 1),
        unit({ key: 'enemy', side: 'enemy', spd: 150, hp: 1e9, atk: 1, enemy: { maxToughness: 1e6 } }, 2),
      ],
      { log: false, techniques: false },
    );
    expect(b.st.next).toBe(0);
    near(b.st.units[0].av, 40);
    near(b.st.units[1].av, 50);
    near(b.st.units[2].av, 10000 / 150);

    b.st.units[0].hp = 1;
    b.ctx.apply(0, {
      id: 'lethal-dot',
      name: '致命持续伤害',
      kind: 'dot',
      dot: { element: 'Fire', flat: 10 },
    }, 1);

    expect(advance(b, holdUlt)).toMatchObject({ kind: 'skip', unit: 0 });
    expect(b.st.units[0].alive).toBe(false);
    expect(b.st.units[0].av).toBe(Number.POSITIVE_INFINITY);
    near(b.st.units[1].av, 10);
    near(b.st.units[2].av, 10000 / 150 - 40);
    near(b.st.totalAv, 40);
  });

  it('skips the turn of a frozen unit while its DoT still ticks', () => {
    const b = duel({ spd: 200, hp: 1e9 }, { spd: 150, hp: 1e9 });
    b.ctx.apply(1, { id: 'dot', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', scaling: { ATK: 0.5 } } }, 0);
    b.ctx.apply(1, { id: 'ice', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, 0);
    advance(b, basics); // ally
    const before = b.st.units[1].hp;
    expect(advance(b, basics)).toMatchObject({ kind: 'skip', unit: 1 });
    expect(b.st.units[1].hp).toBeLessThan(before);
    expect(b.ctx.status(1, 'ice')).toBeUndefined();
    expect(b.ctx.status(1, 'dot')?.remaining).toBe(1);
  });
});

describe('toughness and weakness break', () => {
  it('breaks on enough weakness toughness damage, delays the enemy and deals break damage', () => {
    const b = duel({ atk: 600 }, { hp: 1e9, enemy: { maxToughness: 60 } }, {}, { log: true });
    const first = b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 }, toughness: 30 })[0];
    expect(first.broke).toBe(false);
    near(b.st.units[1].toughness, 30);
    const second = b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 }, toughness: 30 })[0];
    expect(second.broke).toBe(true);
    expect(b.st.units[1].broken).toBe(true);
    near(b.st.units[1].toughness, 0);
    near(b.st.units[1].av, 100 * 1.25);
    const breakHits = b.st.log.filter((entry) => (entry.data as { name?: string } | undefined)?.name === '擊破傷害');
    expect(breakHits).toHaveLength(1);
    const bd = breakHits[0].data as { damage: number; universal: number; dmgBoost: number; crit: boolean };
    expect(bd.crit).toBe(false);
    near(bd.dmgBoost, 0);
    near(bd.universal, DEFAULT_RULES.breakHitUniversal);
    near(bd.damage, DEFAULT_RULES.breakBase(80) * DEFAULT_RULES.breakElementScaling.Fire * (0.5 + 60 / 120) * (1000 / (800 + 1000)) * 0.9);
  });

  it('recovers at the start of the broken enemy\u0027s turn', () => {
    const b = duel({ atk: 600 }, { hp: 1e9, enemy: { maxToughness: 30 } });
    b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 }, toughness: 30 });
    expect(b.st.units[1].broken).toBe(true);
    advance(b, basics); // ally
    advance(b, basics); // enemy: the break ends
    expect(b.st.units[1].broken).toBe(false);
    near(b.st.units[1].toughness, 30);
  });

  it('does NOT refill toughness at the start of an unbroken enemy\u0027s turn', () => {
    const b = duel({ atk: 600 }, { hp: 1e9, enemy: { maxToughness: 30 } });
    b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 }, toughness: 12 });
    expect(b.st.units[1].broken).toBe(false);
    near(b.st.units[1].toughness, 18);
    // Skip the ally's turn so nothing else hits the enemy before its own turn starts.
    b.st.units[0].av = 1e9;
    b.st.units[1].av = 0;
    advance(b, basics); // enemy takes its turn without being broken
    expect(b.st.units[1].broken).toBe(false);
    near(b.st.units[1].toughness, 18);
  });

  it('does not reduce toughness of an enemy that is not weak (non-weakness factor 0)', () => {
    const b = duel({ atk: 600 }, { hp: 1e9, enemy: { weaknesses: ['Ice'], maxToughness: 60 } });
    b.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 }, toughness: 30 });
    near(b.st.units[1].toughness, 60 - 30 * DEFAULT_RULES.nonWeaknessToughnessFactor);
  });
});

describe('cloning, determinism, search hooks', () => {
  it('produces independent clones that share definitions', () => {
    const b = duel();
    const c = cloneBattle(b);
    expect(c.defs).toBe(b.defs);
    expect(c.st).not.toBe(b.st);
    advance(b, basics);
    expect(c.st.steps).toBe(0);
    expect(b.st.steps).toBe(1);
  });

  it('is bit-identical for the same seed and decisions', () => {
    const play = (): string[] => {
      const b = duel({ hp: 1e9 }, { hp: 1e9 }, {}, { critMode: 'roll', seed: 42 });
      const out: string[] = [];
      for (let n = 0; n < 60; n++) {
        const r = advance(b, autoDriver());
        out.push(`${r.kind}:${r.kind === 'done' ? r.outcome : r.unit}`);
      }
      return out;
    };
    expect(play()).toEqual(play());
  });

  it('lists legal actions', () => {
    const b = duel();
    advance(b, holdUlt);
    expect(legalActions(b, 1).map((a) => a.ability)).toEqual(['basic', 'skill']);
    b.st.sp = 0;
    expect(legalActions(b, 1).map((a) => a.ability)).toEqual(['basic']);
  });

  it('deploys the next wave only once the field is cleared', () => {
    const waves = createBattle(
      [unit({ key: 'ally', side: 'ally', hp: 1e9 }, 0), unit({ key: 'e1', side: 'enemy', hp: 1, wave: 0 }, 1), unit({ key: 'e2', side: 'enemy', hp: 5, wave: 1 }, 2)],
      { log: false, techniques: false },
    );
    expect(waves.st.units[2].deployed).toBe(false);
    run(waves, basics);
    expect(waves.st.outcome).toBe('win');
    expect(waves.st.wave).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// cycle boundaries and stage (environment) damage
// ---------------------------------------------------------------------------------------------
describe('cycle start', () => {
  /** 100 SPD on both sides: the ally's turn pays 100 AV, so the first cycle (150 AV) ends during its second turn. */
  function race(modules: Module[], rules: Partial<Rules> = {}): Battle {
    return createBattle(
      [unit({ key: 'ally', side: 'ally', spd: 100, hp: 1e9, modules }, 0), unit({ key: 'enemy', side: 'enemy', spd: 100, hp: 1e9 }, 1)],
      { log: false, techniques: false },
      { firstCycleAv: 150, laterCycleAv: 100, ...rules },
    );
  }

  it('fires once per boundary, after the paying turn has ended and before the next actor is chosen', () => {
    const cycles: number[] = [];
    const currentAtEmit: number[] = [];
    const b = race([{ id: 'watcher', on: (e, ctx) => { if (e.type === 'cycleStart') { cycles.push(e.cycle); currentAtEmit.push(ctx.st.current); } } }]);
    expect(cycleOf(b)).toBe(1);
    advance(b, holdUlt);
    advance(b, holdUlt);
    expect(cycles).toEqual([]);
    advance(b, holdUlt);
    expect(cycles).toEqual([2]);
    expect(currentAtEmit).toEqual([-1]);
    expect(cycleOf(b)).toBe(2);
    near(b.st.cycleAvLeft, 50);
  });

  it('emits one event for each boundary a single long turn crosses, oldest cycle first', () => {
    const cycles: number[] = [];
    const b = createBattle(
      [unit({ key: 'slow', side: 'ally', spd: 50, hp: 1e9, modules: [{ id: 'watcher', on: (e) => { if (e.type === 'cycleStart') cycles.push(e.cycle); } }] }, 0), unit({ key: 'enemy', side: 'enemy', spd: 50, hp: 1e9 }, 1)],
      { log: false, techniques: false },
      { firstCycleAv: 150, laterCycleAv: 40 },
    );
    advance(b, holdUlt); // a 200 AV turn crosses 150 (cycle 2) and then another 40 (cycle 3)
    expect(cycles).toEqual([2, 3]);
    expect(cycleOf(b)).toBe(3);
    near(b.st.cycleAvLeft, 30);
  });

  it('lets a cycle-start effect grant an extra turn that resolves before the queued actor', () => {
    const extraTurns: boolean[] = [];
    const b = race([{
      id: 'grantor',
      on: (e, ctx) => {
        if (e.type === 'cycleStart') ctx.extraTurn(0);
        if (e.type === 'turnStart' && e.unit === 0) extraTurns.push(e.extra);
      },
    }]);
    advance(b, holdUlt);
    advance(b, holdUlt);
    advance(b, holdUlt); // pays the last 50 AV of cycle 1 → cycle 2 → the ally is granted an extra turn
    expect(advance(b, holdUlt)).toMatchObject({ kind: 'action', unit: 0 });
    expect(extraTurns).toEqual([false, false, true]);
  });

  it('ends a cycle-limited battle as a loss once the limit is used up, unless the field is already clear', () => {
    const cycles: number[] = [];
    const fixed: Kit = {
      id: 'fixed',
      abilities: { basic: { id: 'basic', kind: 'basic', energy: 0, use: (ctx, self, targets) => { for (const t of targets) ctx.hit(self, t, { element: 'Fire', kind: 'basic', flat: 40, trueDamage: true }); } } },
    };
    const limited = (enemyHp: number): Battle => createBattle(
      [unit({ key: 'ally', side: 'ally', spd: 100, hp: 1e9, kit: fixed, modules: [{ id: 'watcher', on: (e) => { if (e.type === 'cycleStart') cycles.push(e.cycle); } }] }, 0), unit({ key: 'enemy', side: 'enemy', spd: 100, hp: enemyHp }, 1)],
      { log: false, techniques: false, maxCycles: 1 },
      { firstCycleAv: 150, laterCycleAv: 100 },
    );
    // The ally's second turn pays the last 50 AV of cycle 1 and opens cycle 2: a 80 HP enemy dies to its
    // second 40-damage basic on that very turn (a win); anything sturdier outlives the limit (a loss).
    const won = limited(80);
    for (let n = 0; n < 3; n++) advance(won, basics);
    expect(won.st.outcome).toBe('win');
    expect(cycleOf(won)).toBe(2);

    const lost = limited(1e9);
    for (let n = 0; n < 3; n++) advance(lost, basics);
    expect(lost.st.outcome).toBe('lose');
    expect(lost.st.outcomeReason).toContain('輪數上限 1');
    expect(cycles).toEqual([]); // neither battle reaches the cycle-start effects of cycle 2
  });

  it('records the same battle as `limit` instead of a loss when the mode only stops the clock (Pure Fiction)', () => {
    const fixed: Kit = {
      id: 'fixed',
      abilities: { basic: { id: 'basic', kind: 'basic', energy: 0, use: () => {} } },
    };
    const b = createBattle(
      [unit({ key: 'ally', side: 'ally', spd: 100, hp: 1e9, kit: fixed }, 0), unit({ key: 'enemy', side: 'enemy', spd: 100, hp: 1e9 }, 1)],
      { log: false, techniques: false, maxCycles: 1, cycleLimitOutcome: 'limit' },
      { firstCycleAv: 150, laterCycleAv: 100 },
    );
    for (let n = 0; n < 3; n++) advance(b, basics);
    expect(b.st.outcome).toBe('limit');
    expect(b.st.outcomeReason).toContain('輪數上限 1');
  });
});

describe('environment damage', () => {
  it('removes HP exactly, past shields, DEF and RES, without crediting any unit', () => {
    const { module, events } = recorder();
    const b = duel({ hp: 1e9, modules: [module] }, { hp: 1e9, def: 9999, enemy: { maxToughness: 1e6, res: { Fire: 0.9 } } });
    b.ctx.addShield(1, { id: 's', name: 's', amount: 5000 });
    events.length = 0;
    const hpBefore = b.st.units[1].hp;
    const dealtBefore = b.st.units[0].damageDealt;
    expect(b.ctx.environmentHit(1, 1234.5, { name: '記憶紊流' })).toBeCloseTo(1234.5, 9);
    expect(b.st.units[1].hp).toBeCloseTo(hpBefore - 1234.5, 9);
    expect(b.ctx.status(1, 's')?.shield).toBe(5000);
    expect(b.st.units[0].damageDealt).toBe(dealtBefore);
    expect(events.map((e) => e.type)).toEqual(['hpLoss', 'environmentDamage']);
    expect(b.ctx.environmentHit(1, 0)).toBe(0);
  });

  it('defeats the target with source −1 and grants nobody kill Energy', () => {
    const events: GameEvent[] = [];
    const b = duel({ hp: 1e9, modules: [{ id: 'rec', on: (e) => void events.push(e) }] }, { hp: 1000 });
    b.st.units[0].energy = 50;
    expect(b.ctx.environmentHit(1, 9999, { name: '爆裂' })).toBe(1000);
    expect(b.st.units[1].alive).toBe(false);
    expect(b.st.units[0].energy).toBe(50);
    expect(events.find((e) => e.type === 'unitDown')).toMatchObject({ unit: 1, source: -1 });
    expect(b.ctx.environmentHit(1, 100)).toBe(0);
  });

  it('moves a multi-phase boss to its next bar instead of defeating it', () => {
    const b = duel({ hp: 1e9 }, { hp: 8000, enemy: { phases: [8000, 3000] } });
    expect(b.ctx.environmentHit(1, 8000)).toBe(8000);
    expect(b.st.units[1].phase).toBe(1);
    expect(b.st.units[1].hp).toBe(3000);
    expect(b.st.units[1].alive).toBe(true);
  });

  it('still gives an ally death-prevention hook its chance', () => {
    let prevented = 0;
    const b = duel({ hp: 8000, modules: [{ id: 'guard', preventDeath: (ctx, self) => { prevented++; ctx.unit(self).hp = 4000; return true; } }] }, { hp: 1e9 });
    b.ctx.environmentHit(0, 99999);
    expect(prevented).toBe(1);
    expect(b.st.units[0].alive).toBe(true);
    expect(b.st.units[0].hp).toBe(4000);
  });
});
