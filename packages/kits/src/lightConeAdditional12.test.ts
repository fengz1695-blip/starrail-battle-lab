import { describe, expect, it } from 'vitest';
import { createBattle, type Battle, type UnitDef } from '../../engine/src/index.ts';
import { getLightCone } from '../../data/src/index.ts';
import { lightConeModules } from './index.ts';

/** Minimal battle for light-cone tests: wearer + ally + optional memosprite + enemy. */
function memBattle(lcId: string | null, opts: { withMemo?: boolean; sup?: number } = {}): { b: Battle; memo: number } {
  const { withMemo = true, sup = 1 } = opts;
  const lc = lcId ? getLightCone(lcId) : undefined;
  const base = { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 };
  const wearer: UnitDef = {
    key: '8007:0',
    name: 'wearer',
    side: 'ally',
    order: 0,
    element: 'Ice',
    level: 80,
    base,
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 120,
    kit: { id: 'simple', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
    ...(lc ? { modules: lightConeModules(lc, sup) } : {}),
  };
  const ally: UnitDef = {
    key: 'ally:1',
    name: 'ally',
    side: 'ally',
    order: 1,
    element: 'Fire',
    level: 80,
    base,
    trace: { CR: 0.05, CD: 0.5 },
    equipment: {},
    maxEnergy: 120,
    kit: { id: 'simple2', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
  };
  const defs: UnitDef[] = [wearer, ally];
  if (withMemo) {
    defs.push({
      key: 'memo:2',
      name: 'memo',
      side: 'ally',
      order: 2,
      element: 'Ice',
      level: 80,
      base,
      trace: { CR: 0.05, CD: 0.5 },
      equipment: {},
      maxEnergy: 0,
      kit: { id: 'memo-kit', abilities: { basic: { id: 'basic', kind: 'fua', use: () => {} } } },
      summon: true,
      memosprite: true,
      master: 0,
    });
  }
  defs.push({
    key: 'foe',
    name: 'foe',
    side: 'enemy',
    order: 9,
    element: 'Fire',
    level: 80,
    base: { HP: 1e9, ATK: 100, DEF: 800, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: { id: 'foe', abilities: {} },
    enemy: { maxToughness: 100, weaknesses: ['Fire'] },
  });
  const b = createBattle(defs, { log: true, startSp: 3, startEnergyRatio: 0 });
  if (withMemo) b.ctx.summonMemosprite(2);
  return { b, memo: withMemo ? 2 : -1 };
}
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');

describe('5-star ZZZ-collab light cones (batch 13)', () => {
  it('23066 雨天請勿排班: static CRIT DMG +24% / ERR +12%; 零食 from Basic (+20% ATK, 2 turns); 冰飲 at battle start / Ultimate (3 turns); Basic/Ultimate ignore 12% DEF while 冰飲, +12% more with both (好心情)', () => {
    const { b } = memBattle('23066');
    const f = foe(b);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.24, 9);
    expect(b.ctx.stats(0).ERR).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(0, 'lc:23066:drink')?.remaining).toBe(3); // battle start 冰飲
    expect(b.ctx.status(0, 'lc:23066:snack')).toBeUndefined();
    const lvl = b.defs[0].level;
    const scale = 200 + 10 * lvl;
    const def = b.ctx.stats(f).DEF!;
    const dm = (ignore: number): number => scale / (def * (1 - ignore) + scale);
    // 冰飲 alone: Basic and Ultimate ignore 12% DEF; Skill does not.
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0.12), 6);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0.12), 6);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0), 6);
    // Basic starts 零食: ATK +20% (S1) and 2 turns.
    b.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'basic', kind: 'basic', via: 'turn' });
    expect(b.ctx.status(0, 'lc:23066:snack')?.remaining).toBe(2);
    expect(b.ctx.stats(0).ATK).toBeCloseTo(1200, 3);
    // Holding both 冰飲 and 零食: Basic/Ultimate ignore 24% DEF.
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0.24), 6);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0.24), 6);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(dm(0), 6);
    // Ultimate refreshes 冰飲 to 3 turns (after it may have ticked).
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    b.ctx.emit({ type: 'turnEnd', unit: 0, extra: false });
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.ctx.status(0, 'lc:23066:drink')?.remaining).toBe(3);
  });

  it('23067 閃亮如她: static ATK +36% (S1); after the wearer\'s Ultimate all ally targets advance 24% and gain 你我的旋律 (CRIT DMG +40%, 4 turns); ticks only on the wearer\'s turn start and applies to later memosprites', () => {
    const { b, memo } = memBattle('23067');
    expect(b.ctx.stats(0).ATK).toBeCloseTo(1360, 3);
    expect(b.ctx.stats(1).ATK).toBeCloseTo(1000, 3);
    for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = 100;
    const spd0 = b.ctx.stats(0).SPD!;
    const spd1 = b.ctx.stats(1).SPD!;
    const spdM = b.ctx.stats(memo).SPD!;
    const cyc = b.rules.cycleAv;
    // The Ultimate event fires before its damage/energy resolves: the cone must not trigger yet.
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    expect(b.st.units[0].av).toBe(100);
    expect(b.ctx.status(1, 'lc:23067:melody')).toBeUndefined();
    b.ctx.emit({ type: 'abilityEnd', unit: 0, ability: 'ult', kind: 'ult', via: 'ult' });
    // All ally targets advanced by 24%.
    expect(b.st.units[0].av).toBeCloseTo(100 - (0.24 * cyc) / spd0, 6);
    expect(b.st.units[1].av).toBeCloseTo(100 - (0.24 * cyc) / spd1, 6);
    expect(b.st.units[memo].av).toBeCloseTo(100 - (0.24 * cyc) / spdM, 6);
    for (const t of [0, 1, memo]) {
      const s = b.ctx.status(t, 'lc:23067:melody');
      expect(s?.stats?.CD).toBeCloseTo(0.4, 9);
      expect(s?.remaining).toBe(4);
      expect(b.ctx.stats(t).CD).toBeCloseTo(0.5 + 0.4, 9);
    }
    // Other units' turn starts do not tick the melody.
    b.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(b.ctx.status(0, 'lc:23067:melody')?.remaining).toBe(4);
    // A newly summoned memosprite while the melody lasts inherits it with the remaining turns.
    b.ctx.removeStatus(memo, 'lc:23067:melody');
    b.ctx.emit({ type: 'memospriteSummon', unit: memo, master: 0, first: false });
    expect(b.ctx.status(memo, 'lc:23067:melody')?.remaining).toBe(4);
    // Wearer's turn starts: 3 → 2 → 1 → 0 removed on all targets.
    for (let k = 0; k < 4; k++) {
      b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
      if (k < 3) expect(b.ctx.status(0, 'lc:23067:melody')?.remaining).toBe(3 - k);
    }
    for (const t of [0, 1, memo]) {
      expect(b.ctx.status(t, 'lc:23067:melody')).toBeUndefined();
      expect(b.ctx.stats(t).CD).toBeCloseTo(0.5, 9);
    }
    // A later Ultimate re-applies it cleanly (after it resolves).
    b.ctx.emit({ type: 'abilityEnd', unit: 0, ability: 'ult', kind: 'ult', via: 'ult' });
    expect(b.ctx.status(1, 'lc:23067:melody')?.remaining).toBe(4);
    // Wearer death clears the status from every target.
    b.ctx.emit({ type: 'unitDown', unit: 0, source: 0 });
    expect(b.ctx.status(1, 'lc:23067:melody')).toBeUndefined();
  });
});
