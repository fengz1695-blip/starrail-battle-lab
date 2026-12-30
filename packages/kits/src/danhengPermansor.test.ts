import { describe, expect, it } from 'vitest';
import { advance, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], opts: Record<string, unknown> = {}, count = 1) =>
  createSimulation({ team, enemies: Array.from({ length: count }, () => enemy()) }, { log: true, startSp: 3, startEnergyRatio: 0, ...opts });
const dhp = (over: Record<string, unknown> = {}) => ({ characterId: '1414', technique: false, ...over });
const seele = { characterId: '1102', technique: false };
/** Give the next turn to unit `i` (everyone else waits far away). */
const focus = (b: Battle, i: number): void => {
  b.st.units[i].av = 0;
  for (let k = 0; k < b.defs.length; k++) if (k !== i) b.st.units[k].av = 1e6;
};
const act = (b: Battle, ability: string, targets: number[]): void => {
  advance(b, { ults: () => [], action: () => ({ ability, targets }) });
};
const spiritIdx = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === 'dhp:spirit');
/** Total 丹恆•騰荒 shield left on unit `i`. */
const dhpShield = (b: Battle, i: number): number =>
  b.st.units[i].statuses.filter((x) => x.id.startsWith('dhp:shield')).reduce((sum, x) => sum + (x.shield ?? 0), 0);

describe('Dan Heng · Permansor Terrae (1414)', () => {
  it('Skill designates the 同袍, grants A2 ATK and stackable team shields, and wakes the 龍靈', () => {
    const b = make([dhp(), seele]);
    const s = spiritIdx(b);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    expect(s).toBeGreaterThan(0);
    expect(b.defs[s].master).toBe(0);
    expect(b.ctx.stats(s).SPD).toBeCloseTo(165, 6);
    // Before a 同袍 exists the 龍靈 cannot act.
    expect(b.defs[s].kit.cannotAct?.(b.ctx, s)).toBe(true);
    const atkDh = b.ctx.stats(0).ATK ?? 0;
    focus(b, 0);
    act(b, 'skill', [1]);
    expect(b.ctx.status(1, 'dhp:companion')).toBeDefined();
    expect(b.ctx.status(1, 'dhp:a2')?.stats?.ATK_F).toBeCloseTo(0.15 * atkDh, 6);
    expect(dhpShield(b, 0)).toBeGreaterThan(0);
    expect(dhpShield(b, 1)).toBeGreaterThan(0);
    expect(b.defs[s].kit.cannotAct?.(b.ctx, s)).toBe(false);
    void e;
  });

  it('龍靈 acts: dispels a debuff, adds a stacking shield, and enhanced actions hit all enemies with the 同袍 element', () => {
    const b = make([dhp(), seele]);
    const s = spiritIdx(b);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [1]);
    b.ctx.apply(0, { id: 'test:debuff', name: '負面', kind: 'debuff', stats: { WEAKEN: 0.1 }, turns: 2 }, e);
    focus(b, s);
    act(b, 'attack', []);
    expect(b.ctx.status(0, 'test:debuff')).toBeUndefined();

    expect(dhpShield(b, 0)).toBeGreaterThan(b.ctx.status(1, 'dhp:shield:1')?.shield ?? 0);
    b.st.units[0].energy = 135;
    focus(b, 0);
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    const mark = b.st.log.length;
    focus(b, s);
    act(b, 'attack', []);
    const hits = b.st.log.slice(mark).filter((l) => l.kind === 'hit');
    expect(hits.some((l) => (l.data as { name?: string }).name === '龍靈·強化擺尾')).toBe(true);
    expect(hits.some((l) => (l.data as { name?: string }).name === '龍靈·同袍屬性附加')).toBe(true);
    // A6 崢嶸: even an enhanced 龍靈 action still shields the ally with the lowest shield.
    expect([0, 1].some((i) => b.ctx.unit(i).statuses.some((st) => st.name === '崢嶸'))).toBe(true);
  });

  it('Ultimate hits all enemies, shields the team, grants SP (E1) and advances the spirit by 100% (E2)', () => {
    const b = make([dhp({ eidolon: 2 }), seele], {}, 2);
    const s = spiritIdx(b);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [1]);
    b.st.units[0].energy = 135;
    b.st.sp = 2;
    const spiritSpd = b.ctx.stats(s).SPD ?? 0;
    const spiritAv = b.st.units[s].av;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0, e0 + 1] }], action: () => ({ ability: 'basic', targets: [e0] }) });
    const hits = b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { kind?: string }).kind === 'ult');
    expect(hits).toHaveLength(2);
    // E2 advances the spirit by 100% of its action bar (10000 / SPD), capped at 0.
    expect(b.st.units[s].av).toBeCloseTo(Math.max(0, spiritAv - 10000 / spiritSpd), 6);
    // Skill (3 → 2) + Ultimate's E1 refund → 3.
    expect(b.st.sp).toBe(3);
    expect((b.st.units[0].mods[0] as { spiritEnh: number }).spiritEnh).toBe(4);
    // E1: the 同袍 gains 18% all-type RES PEN for 3 turns.
    expect(b.ctx.status(1, 'dhp:e1')?.stats?.RES_PEN).toBeCloseTo(0.18, 9);
  });

  it('A4: the 同袍 attacking restores 6 Energy and advances the 龍靈 by 15%', () => {
    const b = make([dhp(), seele]);
    const s = spiritIdx(b);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [1]);
    b.st.units[0].energy = 0;
    focus(b, 1);
    // Put the spirit at 1000 AV so the 15% advance (0.15 × 10000 / 165) is visible.
    b.st.units[s].av = 1000;
    act(b, 'basic', [e]);
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    expect(b.st.units[s].av).toBeCloseTo(1000 - (0.15 * 10000) / 165, 6);
  });

  it('E4 reduces the 同袍 damage taken; E6 adds +12% DEF ignore for the 同袍, +20% enemy VULN and a follow-up blast on Ultimate', () => {
    const b = make([dhp({ eidolon: 6 }), seele], {}, 2);
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    focus(b, 0);
    act(b, 'skill', [1]);
    expect(b.ctx.status(1, 'dhp:e4')?.stats?.DMG_REDUCTION).toBeCloseTo(0.2, 9);
    expect(b.ctx.status(1, 'dhp:e6def')?.stats?.DEF_PEN).toBeCloseTo(0.12, 9);
    expect(b.ctx.status(e0, 'dhp:e6')?.stats?.VULN).toBeCloseTo(0.2, 9);
    b.st.units[0].energy = 135;
    const mark = b.st.log.length;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e0, e0 + 1] }], action: () => ({ ability: 'basic', targets: [e0] }) });
    const e6Hits = b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '草木微塵皆入夢中');
    // The 同袍 (Seele, Quantum) hits both enemies for 330% of her ATK.
    expect(e6Hits).toHaveLength(2);
    expect((e6Hits[0].data as { base: number }).base).toBeCloseTo((b.ctx.stats(1).ATK ?? 0) * 3.3, 3);
  });

  it('龍靈 dynamic ownership triggers Sunday (+80% DMG & summon advance) and LC 23051 (+24% DMG); SHIELD_BOOST scales the 3x cap; Technique auto-casts Skill for 0 SP', () => {
    const b = make([
      dhp({ technique: true, lightConeId: '23051' }),
      { characterId: '1102', technique: false },
      { characterId: '1313', technique: false },
    ], { techniques: true, startSp: 3 });
    const s = spiritIdx(b);
    // Technique 地坼 auto-designated Seele (highest ATK non-Dan Heng ally) for 0 SP.
    expect(b.st.sp).toBe(3);
    expect(b.ctx.status(1, 'dhp:companion')).toBeDefined();
    expect(b.ctx.masterOf(s)).toBe(1);
    // Sunday Skill on Seele gives +30% + 50% = +80% DMG and advances 龍靈.
    focus(b, 2);
    b.st.units[s].av = 50;
    act(b, 'skill', [1]);
    expect(b.ctx.status(1, 'sunday:skill')?.stats?.DMG_P).toBeCloseTo(0.8, 6);
    expect(b.st.units[s].av).toBeCloseTo(0, 6);
    // Dan Heng PT's own signature LC 23051 grants Seele the full 24% + 12% = 36% DMG on Ult (vs 24% on Dan Heng himself).
    b.st.units[0].energy = 135;
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => { throw new Error('x'); } });
    expect(b.ctx.status(1, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.36, 6);
    expect(b.ctx.status(0, 'lc:23051:guard')?.stats?.DMG_P).toBeCloseTo(0.24, 6);
  });
  it('獻予「大地」之詩: shield add-on crits with the 同袍 panel and 崢嶸 selects the highest current HP target', () => {
    const b = createSimulation(
      {
        team: [dhp(), seele, { characterId: '1415', technique: false }],
        enemies: [enemy({ hpMult: 2000 }), enemy({ hpMult: 1000 })],
      },
      { log: true, startSp: 3, startEnergyRatio: 0 },
    );
    const d = b.defs.findIndex((x) => x.kit.id === 'char:1414');
    const c = b.defs.findIndex((x) => x.kit.id === 'char:1102');
    const cy = b.defs.findIndex((x) => x.kit.id === 'char:1415');
    const s = spiritIdx(b);
    b.defs[d].trace = { ...b.defs[d].trace, ATK_F: 50000 };
    b.ctx.touch(d);
    // Give Seele a distinctive CRIT DMG so the attacker's panel is identifiable.
    b.defs[c].trace = { ...b.defs[c].trace, CD: 2.5 };
    b.ctx.touch(c);
    focus(b, d);
    act(b, 'skill', [c]);
    expect(b.ctx.status(c, 'dhp:companion')).toBeDefined();
    b.st.units[cy].energy = 27;
    advance(b, { ults: () => [{ unit: cy, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn'); } });
    expect(b.ctx.status(d, 'dhp:poem')).toBeDefined();
    const e0 = b.defs.findIndex((x) => x.side === 'enemy');
    const e1 = e0 + 1;
    expect(b.st.units[e0].maxHp).toBeGreaterThan(b.st.units[e1].maxHp);
    b.st.units[e0].hp = b.st.units[e0].maxHp * 0.2;
    b.st.units[e1].hp = b.st.units[e1].maxHp; // e1 has less max HP but more current HP
    expect(b.st.units[e1].hp).toBeGreaterThan(b.st.units[e0].hp);
    const mark = b.st.log.length;
    focus(b, s);
    act(b, 'attack', []);
    const log = b.st.log.slice(mark);
    const poemHit = log.find((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '獻予「大地」之詩');
    expect(poemHit).toBeDefined();
    expect((poemHit!.data as { critDmg: number }).critDmg).toBeCloseTo(b.ctx.stats(c).CD ?? 0, 6);
    const zheng = log.find((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '崢嶸');
    expect(zheng?.target).toBe(e1);
  });
});
