import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, count = 1) =>
  createSimulation({ team, enemies: Array.from({ length: count }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const fugue = (over: Record<string, unknown> = {}) => ({ characterId: '1225', technique: false, ...over });
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
const seeleBasicToughness = (): number => getCharacter('1102')!.skills.basic!.toughness!;

describe('Fugue (1225)', () => {
  it('hangs 雲火昭 (40% Max Toughness) on enemies and turns ally attacks on broken enemies into Super Break', () => {
    const b = make([fugue(), { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.st.units[e].extraToughness ?? 0).toBeCloseTo(0.4 * b.defs[e].enemy!.maxToughness, 9);
    b.st.units[e].toughness = 1e6;
    // Not broken: a plain attack converts nothing.
    focus(b, 1);
    act(b, 'basic', [e]);
    const superBreaks = (): (typeof b.st.log)[number][] => b.st.log.filter((l) => l.kind === 'hit' && l.text.includes('雲火昭·超擊破'));
    expect(superBreaks()).toHaveLength(0);
    // Broken: the same attack deals Super Break DMG worth its toughness reduction (talent Lv10 = 100%).
    b.st.units[e].broken = true;
    focus(b, 1);
    act(b, 'basic', [e]);
    const hits = superBreaks();
    expect(hits).toHaveLength(1);
    expect((hits[0].data as { base: number }).base).toBeCloseTo((b.rules.breakBase(80) / 10) * seeleBasicToughness(), 6);
  });

  it('Skill grants 狐祈 and 熾灼: enhanced Basic, first-Skill SP refund, three turns', () => {
    const b = make([fugue(), { characterId: '1102', technique: false }], {}, 2);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [1]);
    expect(b.ctx.status(1, 'fugue:fox')?.stats?.BE).toBeCloseTo(0.3, 9);
    expect(b.ctx.status(0, 'fugue:scorch')).toBeDefined();
    // A4: the first Skill gives its Skill Point back.
    expect(b.st.sp).toBe(3);
    // While 熾灼 lasts the Basic ATK also hits adjacent enemies.
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.st.log.some((l) => l.kind === 'hit' && l.text.includes('相鄰'))).toBe(true);
    // Two more of Fugue's turn starts, then the stance is gone (3 turns in total).
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.ctx.status(1, 'fugue:fox')).toBeDefined();
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.ctx.status(1, 'fugue:fox')).toBeUndefined();
    expect(b.ctx.status(0, 'fugue:scorch')).toBeUndefined();
  });

  it('狐祈 lets its holder chip non-weak enemies for 50% and shreds their DEF', () => {
    const b = make([fugue({ eidolon: 1 }), { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[e].enemy!.weaknesses = b.defs[e].enemy!.weaknesses.filter((w) => w !== 'Quantum');
    b.st.units[e].toughness = 1e6;
    focus(b, 0);
    act(b, 'skill', [1]);
    focus(b, 1);
    act(b, 'basic', [e]);
    // Raw toughness × (1 + 50% Weakness Break Efficiency from E1) × 50% non-weakness factor.
    expect(1e6 - b.st.units[e].toughness).toBeCloseTo(seeleBasicToughness() * 1.5 * 0.5, 6);
    expect(b.ctx.status(e, 'fugue:def')?.stats?.DEF_P).toBeCloseTo(-0.18, 9);
  });

  it('Ultimate ignores Weakness to reduce Toughness; E2 advances every ally by 24%', () => {
    const b = make([fugue({ eidolon: 2 }), { characterId: '1102', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[e].enemy!.weaknesses = b.defs[e].enemy!.weaknesses.filter((w) => w !== 'Fire');
    b.st.units[e].toughness = 1e6;
    b.st.units[0].energy = 130;
    const before = [b.st.units[0].av, b.st.units[1].av];
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    expect(1e6 - b.st.units[e].toughness).toBeCloseTo(20, 6);
    for (const i of [0, 1]) expect(b.st.units[i].av).toBeCloseTo(before[i] * (1 - 0.24), 6);
  });
});
