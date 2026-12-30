import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, enemies = 1) =>
  createSimulation({ team, enemies: Array.from({ length: enemies }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const herta = (over: Record<string, unknown> = {}) => ({ characterId: '1401', technique: false, ...over });
type HertaState = { inspiration: number; riddles: number; insight: Record<string, number> };
const stateOf = (b: Battle): HertaState => b.st.units[0].mods[0] as HertaState;
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};

describe('The Herta (1401)', () => {
  it('applies 解讀 on battle start and builds 謎底; 2+ Erudition grants all allies CD +80% (A4)', () => {
    const b = make([herta(), { characterId: '1003', technique: false }]);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.ctx.status(e, 'therta:insight')?.stacks).toBe(1);
    expect(stateOf(b).riddles).toBe(1);
    // Himeko (1003) is a second Erudition character.
    expect(b.ctx.stats(1).CD).toBeCloseTo(0.5 + 0.8, 9);
    expect(b.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.8, 9);
    // Alone she is the only Erudition: no CD aura.
    const solo = make([herta()]);
    expect(solo.ctx.stats(0).CD).toBeCloseTo(0.5, 9);
  });

  it('E4 raises Erudition allies SPD by 12%; E6 gives Ice RES PEN 20%', () => {
    const b = make([herta({ eidolon: 6 }), { characterId: '1102', technique: false }]);
    // 99 base SPD × 1.12 + her 5 flat SPD trace.
    expect(b.ctx.stats(0).SPD).toBeCloseTo(99 * 1.12 + 5, 6);
    // Seele is Hunt: unaffected (her own SPD trace aside, no SPD% buff).
    expect(b.ctx.stats(1).SPD).toBeLessThan(120);
    expect(b.ctx.stats(0).Ice_RES_PEN).toBeCloseTo(0.2, 9);
  });

  it('Skill hits the target 3 times (with neighbours) and adds 解讀; A2 restores 3 Energy per target hit (min 3 counts)', () => {
    const b = make([herta(), { characterId: '1102', technique: false }], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    const e1 = e0 + 1;
    focus(b, 0);
    act(b, 'skill', [e0]);
    // Battle start 1 + Skill 1 + A2 1 + A4 3 (Erudition attacker) = 6 stacks on the primary target.
    expect(b.ctx.status(e0, 'therta:insight')?.stacks).toBe(6);
    expect(b.ctx.status(e1, 'therta:insight')?.stacks).toBeGreaterThanOrEqual(1);
    // Skill energy 30 + A2 9 (3 target hits × 3).
    expect(b.st.units[0].energy).toBeGreaterThanOrEqual(39);
  });

  it('Ultimate reorders 解讀 toward elites, gains 靈感, advances action 100% and keeps 謎底 (not consumed)', () => {
    const b = make([herta()], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    const e1 = e0 + 1;
    b.defs[e1].enemy!.rank = 'elite';
    stateOf(b).insight[String(e0)] = 5;
    stateOf(b).insight[String(e1)] = 1;
    stateOf(b).riddles = 10;
    b.st.units[0].energy = 220;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0, e1] }], action: () => { throw new Error('no turn expected'); } });
    // After the reorder the elite holds 5 and the other 1; the Ultimate's own attack then adds A2 (+1 each) and A4 (+1 +2 Erudition) to the top target.
    expect(stateOf(b).insight[String(e1)]).toBe(9);
    expect(stateOf(b).insight[String(e0)]).toBe(2);
    expect(stateOf(b).inspiration).toBe(1);
    // 謎底 is not reset by the Ultimate: 10 before + 5 from this Ultimate's 解讀 applications.
    expect(stateOf(b).riddles).toBe(15);
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    expect(b.st.units[0].extraNext).toBe(false);
    const hit = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { kind?: string }).kind === 'ult');
    expect(hit).toBeDefined();
    // 謎底 10 stacks raises this Ultimate's damage multiplier by +10 percentage points (Lv10 base 200% + 10% = 210% of ATK).
    expect((hit!.data as { base: number }).base).toBeCloseTo((b.ctx.stats(0).ATK ?? 0) * 2.1, 4);
    // Lv10 Ultimate: ATK +80% for 3 turns.
    expect(b.ctx.status(0, 'therta:ult')?.stats?.ATK_P).toBeCloseTo(0.8, 9);
  });

  it('Enhanced Skill scales ATK multiplier with 解讀, lands the 4th final AoE hit, consumes 靈感 and resets the primary target to 1 stack', () => {
    const b = make([herta(), { characterId: '1102', technique: false }], {}, 1);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    stateOf(b).inspiration = 2;
    stateOf(b).insight[String(e)] = 10;
    const mark = b.st.log.length;
    focus(b, 0);
    act(b, 'enhancedSkill', [e]);
    const atk = b.ctx.stats(0).ATK ?? 0;
    const waveHit = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '我有一個大膽的想法');
    const finalHit = b.st.log.slice(mark).find((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '我有一個大膽的想法·終擊');
    // 10 stacks × 8% (talent Lv10 main) = +80% ATK multiplier on top of 140109's 80% wave / 40% final AoE; dmgBoost stays her 22.4% Ice DMG trace.
    expect((waveHit!.data as { base?: number }).base ?? 0).toBeCloseTo(atk * (0.8 + 0.8), 4);
    expect((finalHit!.data as { base?: number }).base ?? 0).toBeCloseTo(atk * (0.4 + 0.8), 4);
    expect((waveHit!.data as { dmgBoost?: number }).dmgBoost ?? 0).toBeCloseTo(0.224, 6);
    expect(stateOf(b).inspiration).toBe(1);
    // Reset to 1, then the attack's own A2 (+1) and A4 (+1 +2) apply.
    expect(stateOf(b).insight[String(e)]).toBe(5);

    // Technique 看看好看的 grants +60% ATK for 2 turns at battle start.
    const tb = make([herta({ technique: true })], { techniques: true }, 1);
    expect(tb.ctx.status(0, 'therta:tech')?.stats?.ATK_P).toBeCloseTo(0.6, 9);
  });
});
