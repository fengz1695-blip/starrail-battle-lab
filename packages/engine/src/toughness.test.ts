import { describe, expect, it } from 'vitest';
import { advance, createBattle, type AbilityKind, type Battle, type Ctx, type GameEvent, type Kit, type Module, type UnitDef } from '../src/index.ts';

/** One single-target Fire attack per ability kind, with a configurable toughness reduction. */
function striker(toughness: number, ignoreWeakness = false): Kit {
  const make = (id: AbilityKind, sp: number): Kit['abilities'][string] => ({
    id,
    kind: id,
    name: id,
    energy: 0,
    sp,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      ctx.attack(self, targets, { element: 'Fire', kind: id, scaling: { ATK: 0.01 }, toughness, ignoreWeakness }, id);
    },
  });
  return { id: 'striker', abilities: { basic: make('basic', 1), skill: make('skill', -1), ult: make('ult', 0) } };
}

function enemyKit(): Kit {
  return {
    id: 'foe',
    abilities: {
      basic: {
        id: 'basic',
        kind: 'basic',
        energy: 0,
        sp: 1,
        use: (ctx, self, targets) => ctx.attack(self, targets, { element: 'Fire', kind: 'basic', scaling: { ATK: 0.001 } }, 'basic'),
      },
    },
  };
}

function ally(index: number, kit: Kit, modules: Module[] = []): UnitDef {
  return {
    key: `a${index}`,
    name: `a${index}`,
    side: 'ally',
    order: index,
    element: 'Fire',
    level: 80,
    base: { HP: 8000, ATK: 1000, DEF: 800, SPD: 200 },
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 0,
    kit,
    modules,
  };
}

function foe(index: number, over: Partial<NonNullable<UnitDef['enemy']>> = {}): UnitDef {
  return {
    key: 'foe',
    name: 'foe',
    side: 'enemy',
    order: index,
    element: 'Fire',
    level: 80,
    base: { HP: 1e9, ATK: 100, DEF: 800, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: enemyKit(),
    enemy: { maxToughness: 100, weaknesses: ['Fire'], ...over },
  };
}

/** Run `count` basic attacks from ally 0 against the enemy, returning the captured events. */
function basics(b: Battle, enemy: number, count: number): GameEvent[] {
  const events: GameEvent[] = [];
  const spy: Module = { id: 'spy', on: (event) => void events.push(event) };
  b.mods[0].push(spy);
  for (let n = 0; n < count; n++) {
    b.st.units[0].av = 0;
    for (let i = 1; i < b.defs.length; i++) b.st.units[i].av = 1e6;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [enemy] }) });
  }
  return events;
}

describe('toughness accounting', () => {
  it('reports the effective toughness of each attack on afterAttack', () => {
    const b = createBattle([ally(0, striker(30), [{ id: 'eff', stats: () => ({ BREAK_EFF: 0.5 }) }]), foe(1)], { log: false, battleStart: false });
    const events = basics(b, 1, 1);
    const after = events.find((e) => e.type === 'afterAttack');
    expect(after?.type === 'afterAttack' && after.toughness?.['1']).toBeCloseTo(45, 9);
    expect(b.st.units[1].toughness).toBeCloseTo(55, 9);
  });

  it("lets a teammate grant 50% toughness reduction against non-weak enemies, unless the attack ignores Weakness", () => {
    const b = createBattle([ally(0, striker(30), [{ id: 'eff', stats: () => ({ BREAK_EFF: 0.5 }) }]), foe(1, { weaknesses: ['Ice'] })], { log: false, battleStart: false });
    basics(b, 1, 1);
    expect(b.st.units[1].toughness).toBe(100);
    const fox: Module = { id: 'fox', teamNonWeakToughness: (_ctx, _self, allyIdx) => (allyIdx === 0 ? 0.5 : undefined) };
    const c = createBattle([ally(0, striker(30), [{ id: 'eff', stats: () => ({ BREAK_EFF: 0.5 }) }]), ally(1, striker(30), [fox]), foe(2, { weaknesses: ['Ice'] })], { log: false, battleStart: false });
    basics(c, 2, 1);
    // Raw 30 × (1 + 50% Break Efficiency) × 50% non-weakness factor.
    expect(c.st.units[2].toughness).toBeCloseTo(100 - 22.5, 9);
    // An attack that already ignores Weakness keeps its full value (the effects do not stack).
    const d = createBattle([ally(0, striker(30, true), [{ id: 'eff', stats: () => ({ BREAK_EFF: 0.5 }) }]), ally(1, striker(30), [fox]), foe(2, { weaknesses: ['Ice'] })], { log: false, battleStart: false });
    basics(d, 2, 1);
    expect(d.st.units[2].toughness).toBeCloseTo(55, 9);
  });

  it('keeps counting toughness against an already-broken enemy', () => {
    const b = createBattle([ally(0, striker(30)), foe(1)], { log: false, battleStart: false });
    b.st.units[1].toughness = 10;
    const events = basics(b, 1, 2);
    const afters = events.filter((e) => e.type === 'afterAttack');
    expect(afters).toHaveLength(2);
    for (const a of afters) expect(a.type === 'afterAttack' && a.toughness?.['1']).toBeCloseTo(30, 9);
    expect(b.st.units[1].broken).toBe(true);
  });
});

describe('extra toughness (雲火昭)', () => {
  it('is chipped only while broken, repeats the Break DMG when depleted, and refills on recovery', () => {
    const b = createBattle([ally(0, striker(50)), foe(1)], { log: true, battleStart: false });
    b.ctx.setExtraToughness(1, 40);
    const breaks: GameEvent[] = [];
    b.mods[0].push({ id: 'spy', on: (event) => void (event.type === 'break' ? breaks.push(event) : undefined) });
    basics(b, 1, 2);
    // Breaking hit: the toughness bar is gone, the extra pool is untouched.
    expect(b.st.units[1].broken).toBe(true);
    expect(b.st.units[1].extraToughness).toBe(40);
    basics(b, 1, 1);
    expect(b.st.units[1].extraToughness).toBe(0);
    expect(breaks).toHaveLength(2);
    expect(b.st.log.filter((l) => l.kind === 'hit' && l.text.includes('額外韌性擊破傷害'))).toHaveLength(1);
    // The enemy's turn: it recovers with both bars restored.
    b.st.units[1].av = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    expect(b.st.units[1].broken).toBe(false);
    expect(b.st.units[1].toughness).toBe(100);
    expect(b.st.units[1].extraToughness).toBe(40);
  });

  it('disappears without effect when cleared', () => {
    const b = createBattle([ally(0, striker(50)), foe(1)], { log: true, battleStart: false });
    b.ctx.setExtraToughness(1, 40);
    b.ctx.setExtraToughness(1, 0);
    basics(b, 1, 2);
    expect(b.st.log.filter((l) => l.kind === 'hit' && l.text.includes('額外韌性擊破傷害'))).toHaveLength(0);
    b.st.units[1].av = 0;
    advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    expect(b.st.units[1].extraToughness ?? 0).toBe(0);
  });
});
