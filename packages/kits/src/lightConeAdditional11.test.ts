import { describe, expect, it } from 'vitest';
import { advance, createBattle, type Battle, type UnitDef } from '../../engine/src/index.ts';
import { getLightCone } from '../../data/src/index.ts';
import { createSimulation, lightConeModules } from './index.ts';

const enemy = { enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 };

/** Minimal battle for Remembrance / assist-skill cones: wearer + ally + optional memosprite + enemy. */
function memBattle(lcId: string | null, opts: { withMemo?: boolean; log?: boolean; sup?: number } = {}): { b: Battle; memo: number } {
  const { withMemo = true, log = true, sup = 1 } = opts;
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
  const b = createBattle(defs, { log, startSp: 3, startEnergyRatio: 0 });
  if (withMemo) b.ctx.summonMemosprite(2);
  return { b, memo: withMemo ? 2 : -1 };
}
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('5-star Remembrance & assist-skill light cones (batch 12)', () => {
  it('23036 將光陰織成黃金: base SPD +12 (S1); wearer / memosprite attacks stack 織錦 (max 6): CRIT DMG +9% per stack for both; at 6 stacks Basic DMG +9% per stack', () => {
    const { b, memo } = memBattle('23036');
    const f = foe(b);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(112, 6);
    b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [f] });
    expect(b.ctx.status(0, 'lc:23036:weave')?.stacks).toBe(1);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.09, 9);
    b.ctx.emit({ type: 'afterAttack', unit: memo, kind: 'fua', targets: [f] });
    expect(b.ctx.status(0, 'lc:23036:weave')?.stacks).toBe(2);
    const m1 = b.ctx.hit(memo, f, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown;
    expect(m1.critDmg).toBeCloseTo(0.5 + 0.18, 9);
    const w1 = b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(w1.dmgBoost).toBeCloseTo(0, 9); // no Basic bonus before max stacks
    for (let k = 0; k < 4; k++) b.ctx.emit({ type: 'afterAttack', unit: 0, kind: 'basic', targets: [f] });
    expect(b.ctx.status(0, 'lc:23036:weave')?.stacks).toBe(6); // capped
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 6 * 0.09, 9);
    const w2 = b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(w2.dmgBoost).toBeCloseTo(6 * 0.09, 9);
    const ws = b.ctx.hit(0, f, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(ws.dmgBoost).toBeCloseTo(0, 9);
    const m2 = b.ctx.hit(memo, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(m2.dmgBoost).toBeCloseTo(6 * 0.09, 9);
    expect(m2.critDmg).toBeCloseTo(0.5 + 6 * 0.09, 9);
  });

  it('23040 讓告別，更美一點: HP +30% (S1); HP lost in the wearer / memosprite own turn grants 冥花 (2 turns, 30% DEF ignore for both); memosprite disappearance advances the wearer 12%, once per Ultimate', () => {
    const { b, memo } = memBattle('23040');
    const f = foe(b);
    expect(b.ctx.stats(0).HP).toBeCloseTo(5000 * 1.3, 3);
    for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === 0 ? 0 : 50;
    advance(b, {
      ults: () => [],
      action: () => {
        b.ctx.consumeHp(0, 100, 0); // HP loss during the wearer's own turn
        return { ability: 'basic', targets: [f] };
      },
    });
    expect(b.ctx.status(0, 'lc:23040:flower')).toBeDefined();
    const lvl = b.defs[0].level;
    const def = b.ctx.stats(f).DEF!;
    const expectDm = (200 + 10 * lvl) / (def * 0.7 + 200 + 10 * lvl);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(expectDm, 6);
    expect(b.ctx.hit(memo, f, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.defMulti).toBeCloseTo(expectDm, 6);
    // HP loss outside the unit's own turn (another unit's turn) does not trigger.
    const c = memBattle('23040');
    c.b.ctx.apply(0, { id: 'lc:23040:flower', name: '冥花', kind: 'buff', turns: 2 }, 0);
    c.b.ctx.removeStatus(0, 'lc:23040:flower');
    c.b.ctx.consumeHp(0, 100, 0); // no turn in progress (current === -1)
    expect(c.b.ctx.status(0, 'lc:23040:flower')).toBeUndefined();
    // Memosprite disappearance → action advance 12%, once, reset by the Ultimate.
    const spd = b.ctx.stats(0).SPD!;
    const cycleAv = b.rules.cycleAv;
    b.st.units[0].av = 100;
    b.ctx.emit({ type: 'memospriteDisappear', unit: memo, master: 0 });
    expect(b.st.units[0].av).toBeCloseTo(100 - (0.12 * cycleAv) / spd, 6);
    b.st.units[0].av = 100;
    b.ctx.emit({ type: 'memospriteDisappear', unit: memo, master: 0 });
    expect(b.st.units[0].av).toBeCloseTo(100, 9);
    b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    b.ctx.emit({ type: 'memospriteDisappear', unit: memo, master: 0 });
    expect(b.st.units[0].av).toBeCloseTo(100 - (0.12 * cycleAv) / spd, 6);
  });

  it('23042 願虹光永駐天空: SPD +18% (S1); wearer Basic / Skill / Ultimate consumes 1% of every ally target\'s current HP (memosprite included, no floor); the memosprite\'s next attack adds 250% of that total (memo stats) to each target; memosprite skill → enemies +18% DMG taken 2 turns', () => {
    const { b, memo } = memBattle('23042');
    const f = foe(b);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(100 * 1.18, 6);
    const hp0 = b.st.units[0].hp;
    const hp1 = b.st.units[1].hp;
    const hpM = b.st.units[memo].hp;
    const mark = b.st.log.length;
    b.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'basic', kind: 'basic', via: 'turn' });
    expect(hp0 - b.st.units[0].hp).toBeCloseTo(50, 6); // 1% of 5000
    expect(hp1 - b.st.units[1].hp).toBeCloseTo(50, 6);
    expect(hpM - b.st.units[memo].hp).toBeCloseTo(50, 6); // the deployed memosprite is an ally target too
    // A second Basic consumes another 1% (of the reduced HP) and adds to the pool.
    b.ctx.emit({ type: 'abilityStart', unit: 0, ability: 'basic', kind: 'basic', via: 'turn' });
    b.ctx.emit({ type: 'afterAttack', unit: memo, kind: 'fua', targets: [f] });
    const extra = hitsSince(b, mark, '願虹光永駐天空·附加傷害');
    expect(extra).toHaveLength(1);
    // Pool: 50 × 3 + 49.5 × 3 = 298.5 (exact fractions, not floored) → × 2.5 = 746.25.
    expect(extra[0].data.base).toBeCloseTo(298.5 * 2.5, 5);
    // Pool is cleared after the memosprite's attack.
    b.ctx.emit({ type: 'afterAttack', unit: memo, kind: 'fua', targets: [f] });
    expect(hitsSince(b, mark, '願虹光永駐天空·附加傷害')).toHaveLength(1);
    b.ctx.emit({ type: 'memospriteSkill', unit: memo, master: 0, targets: [f], allyTargeted: false });
    expect(b.ctx.status(f, 'lc:23042:vuln')?.stats?.VULN).toBeCloseTo(0.18, 9);
    expect(b.ctx.status(f, 'lc:23042:vuln')?.remaining).toBe(2);
  });

  it('23049 致長夜的星光: HP +30%; memosprite skill grants the wearer 夜色 → wearer & memosprite +30% DMG; memosprite disappearance restores 8 Energy; team aura lets ALL allied memosprites ignore 20% DEF while a wearer holds 夜色', () => {
    const { b, memo } = memBattle('23049');
    const f = foe(b);
    expect(b.ctx.stats(0).HP).toBeCloseTo(5000 * 1.3, 3);
    expect(b.ctx.stats(0).DMG_P ?? 0).toBeCloseTo(0, 9);
    b.ctx.emit({ type: 'memospriteSkill', unit: memo, master: 0, targets: [f], allyTargeted: false });
    expect(b.ctx.status(0, 'lc:23049:night')).toBeDefined();
    expect(b.ctx.stats(0).DMG_P).toBeCloseTo(0.3, 9);
    expect(b.ctx.hit(memo, f, { element: 'Ice', kind: 'fua', scaling: { ATK: 1 } })[0].breakdown.dmgBoost).toBeCloseTo(0.3, 9);
    const e0 = b.st.units[0].energy;
    b.ctx.emit({ type: 'memospriteDisappear', unit: memo, master: 0 });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 8, 6);
    // Team aura: a Castorice (Remembrance, on-path) wearing 23049.
    const makeTeam = (night: boolean) => {
      const t = createSimulation({ team: [{ characterId: '1407', technique: false, lightConeId: '23049', superimposition: 1 }, { characterId: '1102', technique: false }], enemies: [{ ...enemy }] }, { critMode: 'expectation', seed: 1, log: false, maxSteps: 4000, startSp: 3, startEnergyRatio: 0 });
      const ft = t.defs.findIndex((d) => d.side === 'enemy');
      const m = t.defs.findIndex((d) => d.memosprite === true && d.master === 0);
      t.ctx.summonMemosprite(m);
      if (night) t.ctx.apply(0, { id: 'lc:23049:night', name: '夜色', kind: 'buff', manualTurns: true }, 0);
      const r = t.ctx.hit(m, ft, { element: 'Ice', kind: 'basic', scaling: { ATK: 1 } });
      const lvl = t.defs[m].level;
      const def = t.ctx.stats(ft).DEF!;
      return { dm: r[0].breakdown.defMulti, expectIgnore: (200 + 10 * lvl) / (def * 0.8 + 200 + 10 * lvl), expectPlain: (200 + 10 * lvl) / (def + 200 + 10 * lvl), m };
    };
    const plain = makeTeam(false);
    const night = makeTeam(true);
    expect(plain.dm).toBeCloseTo(plain.expectPlain, 6);
    expect(night.dm).toBeCloseTo(night.expectIgnore, 6);
  });

  it('23052 愛如此刻永恆: SPD +18%; memosprite skill on an ally grants 空白 (enemies +10% DMG taken), on an enemy grants 詩行 (all allies CRIT DMG +16%); holding both enhances both by +60%; disappearance removes them', () => {
    const { b, memo } = memBattle('23052');
    const f = foe(b);
    expect(b.ctx.stats(0).SPD).toBeCloseTo(100 * 1.18, 6);
    b.ctx.emit({ type: 'memospriteSkill', unit: memo, master: 0, targets: [0], allyTargeted: true });
    expect(b.ctx.status(memo, 'lc:23052:blank')).toBeDefined();
    expect(b.ctx.status(f, 'lc:23052:blankEff')?.stats?.VULN).toBeCloseTo(0.1, 9);
    expect(b.ctx.status(1, 'lc:23052:lineEff')).toBeUndefined();
    b.ctx.emit({ type: 'memospriteSkill', unit: memo, master: 0, targets: [f], allyTargeted: false });
    expect(b.ctx.status(memo, 'lc:23052:line')).toBeDefined();
    // Both held → effects ×1.6.
    expect(b.ctx.status(f, 'lc:23052:blankEff')?.stats?.VULN).toBeCloseTo(0.16, 9);
    expect(b.ctx.status(0, 'lc:23052:lineEff')?.stats?.CD).toBeCloseTo(0.256, 9);
    expect(b.ctx.status(1, 'lc:23052:lineEff')?.stats?.CD).toBeCloseTo(0.256, 9);
    expect(b.ctx.status(memo, 'lc:23052:lineEff')?.stats?.CD).toBeCloseTo(0.256, 9); // 我方全體 includes the memosprite
    expect(b.ctx.stats(1).CD).toBeCloseTo(0.5 + 0.256, 9);
    expect(b.ctx.stats(memo).CD).toBeCloseTo(0.5 + 0.256, 9);
    // Disappearance ends the effects.
    b.ctx.emit({ type: 'memospriteDisappear', unit: memo, master: 0 });
    expect(b.ctx.status(f, 'lc:23052:blankEff')).toBeUndefined();
    expect(b.ctx.status(0, 'lc:23052:lineEff')).toBeUndefined();
    expect(b.ctx.status(1, 'lc:23052:lineEff')).toBeUndefined();
    expect(b.ctx.status(memo, 'lc:23052:lineEff')).toBeUndefined();
    expect(b.ctx.stats(1).CD).toBeCloseTo(0.5, 9);
  });

  it('23060 當一顆星照亮夜空: ignores 32% DEF (S1); assist skill restores 6 Energy and grants 啟航 2 turns (max 3 stacks: assist DMG +20% per stack; at 3 stacks Ultimate DMG +20% per stack)', () => {
    const { b } = memBattle('23060', { withMemo: false });
    const f = foe(b);
    expect(b.ctx.stats(0).DEF_PEN).toBeCloseTo(0.32, 9);
    expect(b.st.units[0].energy).toBe(0);
    b.ctx.emit({ type: 'assistSkill', unit: 0, owner: 0, targets: [f] });
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    expect(b.ctx.status(0, 'lc:23060:sail')?.stacks).toBe(1);
    expect(b.ctx.status(0, 'lc:23060:sail')?.remaining).toBe(2);
    b.ctx.emit({ type: 'assistSkill', unit: 0, owner: 0, targets: [f] });
    expect(b.ctx.status(0, 'lc:23060:sail')?.stacks).toBe(2);
    expect(b.st.units[0].energy).toBeCloseTo(12, 6);
    const a2 = b.ctx.hit(0, f, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 }, tags: ['assist'] })[0].breakdown.dmgBoost;
    expect(a2).toBeCloseTo(0.4, 9);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost).toBeCloseTo(0, 9);
    b.ctx.emit({ type: 'assistSkill', unit: 0, owner: 0, targets: [f] });
    expect(b.ctx.status(0, 'lc:23060:sail')?.stacks).toBe(3);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 }, tags: ['assist'] })[0].breakdown.dmgBoost).toBeCloseTo(0.6, 9);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost).toBeCloseTo(0.6, 9);
    b.ctx.emit({ type: 'assistSkill', unit: 0, owner: 0, targets: [f] });
    expect(b.ctx.status(0, 'lc:23060:sail')?.stacks).toBe(3); // capped
  });
});
