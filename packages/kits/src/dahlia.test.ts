import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy()] }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const dahlia = (over: Record<string, unknown> = {}) => ({ characterId: '1321', technique: false, ...over });
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
/** Hit log lines whose damage instance is named exactly `name`. */
const hits = (b: Battle, name: string) => b.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name);

describe('The Dahlia (1321)', () => {
  it('enters battle with 35 Energy, the highest-Break-Effect ally as 共舞者, and the A2 Break Effect buff', () => {
    const b = make([dahlia(), { characterId: '1102', technique: false }, { characterId: '1225', technique: false }]);
    expect(b.st.units[0].energy).toBeCloseTo(35, 9);
    expect((b.st.units[0].mods[0] as { partner: number }).partner).toBe(2);
    expect(b.ctx.status(2, 'dahlia:partner')).toBeDefined();
    expect(b.ctx.status(1, 'dahlia:partner')).toBeUndefined();
    expect(b.ctx.status(1, 'dahlia:a2')?.stats?.BE).toBeCloseTo(0.24 * 0.373 + 0.5, 9);
    // A6: an ally implanting a Weakness raises her SPD by 30% for 2 turns.
    b.ctx.emit({ type: 'weaknessImplant', target: 3, source: 1, element: 'Physical' });
    expect(b.ctx.status(0, 'dahlia:a6')?.stats?.SPD_P).toBeCloseTo(0.3, 9);
  });

  it("Skill barrier turns ally attacks on unbroken enemies into Super Break; the partner's attack draws the talent follow-up once per turn", () => {
    const b = make([dahlia(), { characterId: '1102', technique: false }]);
    const e = 2;
    const tough = getCharacter('1102')!.skills.basic!.toughness!;
    b.st.units[e].toughness = 1e6;
    focus(b, 0);
    act(b, 'skill', [e]);
    expect(b.ctx.status(1, 'dahlia:barrier')?.stats?.BREAK_EFF).toBeCloseTo(0.5, 9);
    expect(hits(b, '共舞者•超擊破')).toHaveLength(0);
    b.ctx.removeStatus(1, 'dahlia:a2');
    focus(b, 1);
    act(b, 'basic', [e]);
    // Raw toughness × (1 + 50% barrier efficiency) converted at the talent multiplier (Lv10 = 60%).
    const sb = hits(b, '共舞者•超擊破');
    expect(sb).toHaveLength(1);
    expect((sb[0].data as { base: number }).base).toBeCloseTo((b.rules.breakBase(80) / 10) * tough * 1.5 * (1 + (b.ctx.stats(1).BE ?? 0)) * 0.6, 6);
    expect(hits(b, '誰在害怕康士坦絲？')).toHaveLength(5);
    // Once per turn: another attack by the partner draws no second follow-up...
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(hits(b, '誰在害怕康士坦絲？')).toHaveLength(5);
    // ...until Dahlia's next turn has started.
    focus(b, 0);
    act(b, 'basic', [e]);
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(hits(b, '誰在害怕康士坦絲？')).toHaveLength(10);
  });

  it("Ultimate inflicts 敗謝 (DEF down and both 共舞者's Weakness types) for four enemy turns", () => {
    const b = make([dahlia(), { characterId: '1102', technique: false }]);
    const e = 2;
    b.defs[e].enemy!.weaknesses = b.defs[e].enemy!.weaknesses.filter((w) => w !== 'Quantum');
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    expect(b.ctx.status(e, 'dahlia:wilt')?.stats?.DEF_P).toBeCloseTo(-0.18, 9);
    expect(b.ctx.unit(e).extraWeaknesses).toEqual(expect.arrayContaining(['Fire', 'Quantum']));
    for (let i = 0; i < 4; i++) {
      focus(b, e);
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    }
    // The implanted Weakness types go away with the status (settled on the next event after it expired).
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.ctx.status(e, 'dahlia:wilt')).toBeUndefined();
    expect(b.ctx.unit(e).extraWeaknesses).not.toContain('Fire');
  });

  it('Ultimate re-cast refreshes an active 敗謝 to 4 turns; E2 entry-triggered 敗謝 does not shorten it', () => {
    const b = make([dahlia({ eidolon: 2 }), { characterId: '1102', technique: false }]);
    const e = 2;
    const enemyTurn = () => {
      focus(b, e);
      advance(b, { ults: () => [], action: () => ({ ability: 'basic', targets: [0] }) });
    };
    const ult = () => {
      b.st.units[0].energy = 130;
      advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('no turn expected'); } });
    };
    ult();
    expect(b.ctx.status(e, 'dahlia:wilt')?.remaining).toBe(4);
    enemyTurn();
    enemyTurn();
    expect(b.ctx.status(e, 'dahlia:wilt')?.remaining).toBe(2);
    // An enemy entering the field (E2) must not shorten the active debuff to its 3-turn version.
    b.ctx.emit({ type: 'enemyEnter', unit: e });
    expect(b.ctx.status(e, 'dahlia:wilt')?.remaining).toBe(2);
    ult();
    expect(b.ctx.status(e, 'dahlia:wilt')?.remaining).toBe(4);
    // The implanted Weakness types are still tied to the refreshed status: they go away when it does.
    for (let i = 0; i < 4; i++) enemyTurn();
    focus(b, 0);
    act(b, 'basic', [e]);
    expect(b.ctx.status(e, 'dahlia:wilt')).toBeUndefined();
    expect(b.ctx.unit(e).extraWeaknesses).not.toContain('Fire');
  });

  it('E4 vulnerability lands on the hit target after each hit: the first hit is not boosted, later hits are', () => {
    const b = make([dahlia({ eidolon: 4 }), { characterId: '1102', technique: false }], { critMode: 'expectation' });
    const e = 2;
    b.st.units[e].toughness = 1e6;
    expect(b.ctx.status(e, 'dahlia:e4')).toBeUndefined(); // nothing is applied before the follow-up
    focus(b, 1);
    act(b, 'basic', [e]);
    const dmg = hits(b, '誰在害怕康士坦絲？').map((h) => (h.data as { damage: number }).damage);
    expect(dmg).toHaveLength(10);
    expect(dmg[1]! / dmg[0]!).toBeCloseTo(1.12, 5);
    expect(dmg[9]! / dmg[0]!).toBeCloseTo(1.12, 5);
    expect(b.ctx.status(e, 'dahlia:e4')?.remaining).toBe(2);
  });

  it('every second talent follow-up restores 1 Skill Point; E4 adds five hits and a vulnerability', () => {
    const b = make([dahlia({ eidolon: 4 }), { characterId: '1102', technique: false }], { startSp: 0 });
    const e = 2;
    // Plenty of toughness: the follow-up's per-hit Super Break against broken enemies is covered above.
    b.st.units[e].toughness = 1e6;
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(hits(b, '誰在害怕康士坦絲？')).toHaveLength(10);
    expect(b.ctx.status(e, 'dahlia:e4')?.stats?.VULN).toBeCloseTo(0.12, 9);
    expect(b.st.sp).toBe(1);
    (b.st.units[0].mods[0] as { fuaUsed: boolean }).fuaUsed = false;
    focus(b, 1);
    act(b, 'basic', [e]);
    expect(b.st.sp).toBe(3);
    // Battle-start 35 + 1st E4 FUA 20 = 55 → A6 restores +10 up to 50% cap (65) + 2nd E4 FUA 20 = 85 Energy.
    expect(b.st.units[0].energy).toBeCloseTo(85, 6);

    // Technique 心……是最好的墳塋 opens the Skill's barrier immediately at battle start.
    // (冰鋒 1002012 is Fire-weak: the opening 30 Toughness reduction only applies to Weakness types.)
    const tb = createSimulation(
      { team: [dahlia({ technique: true }), { characterId: '1102', technique: false }], enemies: [{ enemyId: '1002012', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 }] },
      { log: true, startSp: 3, startEnergyRatio: 0, techniques: true },
    );
    expect(tb.ctx.status(1, 'dahlia:barrier')?.stats?.BREAK_EFF).toBeCloseTo(0.5, 9);
    const te = tb.defs.findIndex((x) => x.side === 'enemy');
    expect(tb.st.units[te].toughness).toBeCloseTo(Math.max(0, (tb.defs[te].enemy?.maxToughness ?? 0) - 30), 6);
  });
});
