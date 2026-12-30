import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';
import { ICA_KIT_ID } from './hyacine.ts';
import { NIGHT_KIT_ID } from './evernight.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const evernight = (over: Record<string, unknown> = {}) => ({ characterId: '1413', technique: false, ...over });
const ally = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [evernight(), ally], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });

/** Unit order from `buildTeamDefs`: 長夜月, the other characters, the memosprites, then the enemies. */
const night = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === NIGHT_KIT_ID);
const foes = (b: Battle): number[] => b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
type EvernightState = { motes: number; charges: number; triggered: boolean; lastTarget: number };
const st = (b: Battle): EvernightState => b.st.units[0].mods[0] as EvernightState;
const maxHp = (b: Battle): number => b.st.units[0].maxHp;

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function autoTurn(b: Battle, unit: number): void {
  onlyTurn(b, unit);
  advance(b, autoDriver());
}
function ultNow(b: Battle): void {
  b.st.units[0].energy = b.defs[0].maxEnergy;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number; finalDmg?: number; dmgBoost?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Evernight (1413) and the memosprite 「長夜」', () => {
  it('enters battle with 「長夜」 summoned (50% of her Max HP, 160 SPD, acting at once), 70 Energy and 1 mote (A4 / talent / A2)', () => {
    const b = make();
    const n = night(b);
    expect(b.defs.map((d) => d.kit.id)).toEqual(['char:1413', 'char:1102', NIGHT_KIT_ID, 'enemykit:501211002', 'enemykit:501211002']);
    expect(b.st.units[n].deployed).toBe(true);
    expect(b.st.units[n].maxHp).toBeCloseTo(maxHp(b) * 0.5, 3);
    expect(b.ctx.stats(n).SPD).toBe(160);
    expect(b.st.units[n].av).toBeCloseTo(0, 6);
    expect(b.st.units[0].energy).toBeCloseTo(70, 6);
    expect(st(b).motes).toBe(1);
    // A2: +35% CRIT Rate for both (base 5% + traces 18.7%).
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.187 + 0.35, 9);
    expect(b.ctx.stats(n).CR).toBeCloseTo(0.587, 9);
    // The Skill: 10% + 5% of her current HP, one talent trigger (+2 motes, a CRIT DMG stack on both), the Skill's
    // own 2 motes and A4's 1, the memosprite buff, and the A2 CRIT DMG.
    const cdBefore = b.ctx.stats(0).CD ?? 0;
    const hp0 = b.st.units[0].hp;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(hp0 - b.st.units[0].hp).toBeCloseTo(hp0 * 0.1 + hp0 * 0.9 * 0.05, 3);
    expect(st(b).motes).toBe(6); // 1 + A4 1 + talent 2 + Skill 2
    expect(b.st.units[0].energy).toBeCloseTo(105, 6); // 70 + 30 + A4 5
    expect(b.st.sp).toBe(2);
    expect(b.ctx.status(0, 'evernight:talentCd')?.stacks).toBe(1);
    expect(b.ctx.status(n, 'evernight:talentCd')?.stacks).toBe(1);
    expect(b.ctx.status(n, 'evernight:a2Cd')?.stats?.CD).toBeCloseTo(0.15, 9);
    // Skill Lv10: 24% of her CRIT DMG (with the talent stack) + A6 5% for one Remembrance character.
    expect(b.ctx.status(n, 'evernight:skillCd')?.stats?.CD).toBeCloseTo((cdBefore + 0.6) * 0.24 + 0.05, 6);
    // With another Remembrance character the A6 share is 15%.
    const two = make([evernight(), { characterId: '1409', technique: false }]);
    const n2 = night(two);
    const cd2 = two.ctx.stats(0).CD ?? 0;
    act(two, 0, { ability: 'skill', targets: [] });
    expect(two.ctx.status(n2, 'evernight:skillCd')?.stats?.CD).toBeCloseTo((cd2 + 0.6) * 0.24 + 0.15, 6);
  });

  it('「長夜」\'s turn: 追憶，蹁躚，如雨 hits her last target (+10% Max HP per 4 motes), restores Energy and motes', () => {
    const b = make();
    const n = night(b);
    const [fa, fb] = foes(b);
    act(b, 0, { ability: 'basic', targets: [fb] });
    expect(st(b).lastTarget).toBe(fb);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).motes).toBe(9); // basic: A4 1 + talent 2 (A2 cost); Skill: A4 1 + talent 2 + 2
    const e0 = b.st.units[0].energy;
    const hpB = b.st.units[fb].hp;
    const mark = b.st.log.length;
    autoTurn(b, n);
    const hit = hitsSince(b, mark, '追憶，蹁躚，如雨');
    expect(hit).toHaveLength(1);
    // 憖靈技 Lv6: 50% + floor(9 / 4) × 10% of 「長夜」's Max HP.
    expect(hit[0].data.base).toBeCloseTo(b.st.units[n].maxHp * 0.7, 3);
    expect(b.st.units[fb].hp).toBeLessThan(hpB);
    expect(st(b).motes).toBe(11); // +1 from the skill, +1 from A4
    expect(b.st.units[0].energy - e0).toBeCloseTo(20 + 5, 6);
    expect(fa).toBeGreaterThanOrEqual(0);
  });

  it('Ultimate: 「長夜」 strikes every enemy for 200% of its Max HP and 【至暗之謎】 opens (vulnerability, DMG, 2 charges)', () => {
    const b = make();
    const n = night(b);
    ultNow(b);
    const hit = hitsSince(b, 0, '晚安——全世界無眠');
    expect(hit).toHaveLength(2);
    expect(hit[0].data.base).toBeCloseTo(b.st.units[n].maxHp * 2, 3);
    expect(hit[0].data.dmgBoost).toBeCloseTo(0.5, 9); // 孤獨，浮游，漆黑 Lv6
    expect(st(b).charges).toBe(2);
    for (const f of foes(b)) expect(b.ctx.status(f, 'evernight:mysteryVuln')?.stats?.VULN).toBeCloseTo(0.3, 9);
    expect(b.ctx.status(0, 'evernight:mysteryDmg')?.stats?.DMG_P).toBeCloseTo(0.6, 9);
    expect(b.ctx.status(n, 'evernight:mysteryDmg')?.stats?.DMG_P).toBeCloseTo(0.6, 9);
    // Control immunity while it lasts.
    b.ctx.apply(0, { id: 'test:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1 }, 0);
    expect(b.ctx.status(0, 'test:freeze')).toBeUndefined();
    // The Skill during 【至暗之謎】 grants the extra 12 motes.
    const m0 = st(b).motes;
    b.st.sp = 3;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).motes).toBe(m0 + 1 + 2 + 2 + 12);
    // New waves / enemies entering during 【至暗之謎】 also get the vulnerability.
    const f = foes(b)[0];
    b.ctx.removeStatus(f, 'evernight:mysteryVuln');
    b.ctx.emit({ type: 'waveStart', wave: 1 });
    expect(b.ctx.status(f, 'evernight:mysteryVuln')?.stats?.VULN).toBeCloseTo(0.3, 9);
    b.ctx.removeStatus(f, 'evernight:mysteryVuln');
    b.ctx.emit({ type: 'enemyEnter', unit: f });
    expect(b.ctx.status(f, 'evernight:mysteryVuln')?.stats?.VULN).toBeCloseTo(0.3, 9);
    // With no charges left the state ends at her next turn start.
    st(b).charges = 0;
    autoTurn(b, 0);
    expect(b.ctx.status(0, 'evernight:mystery')).toBeUndefined();
    expect(b.ctx.status(foes(b)[0], 'evernight:mysteryVuln')).toBeUndefined();
    expect(b.ctx.status(n, 'evernight:mysteryDmg')).toBeUndefined();
  });

  it('at 16 motes 「長夜」 acts at once and casts 迷夢，流失，如露: it spends every mote and its HP, then disappears', () => {
    const b = make();
    const n = night(b);
    const [fa, fb] = foes(b);
    act(b, 0, { ability: 'basic', targets: [fb] });
    st(b).motes = 15;
    b.st.sp = 3;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).motes).toBe(15 + 1 + 2 + 2);
    expect(st(b).triggered).toBe(true);
    expect(b.st.units[n].av).toBeCloseTo(0, 6);
    expect(b.st.units[n].extraNext).toBe(false);
    // 16+ motes: she cannot be controlled.
    b.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 0);
    expect(b.ctx.status(0, 'test:stun')).toBeUndefined();
    const spd0 = b.ctx.stats(0).SPD ?? 0;
    const mark = b.st.log.length;
    autoTurn(b, n);
    const dream = hitsSince(b, mark, '迷夢，流失，如露·主目標');
    const other = hitsSince(b, mark, '迷夢，流失，如露·其他');
    expect(dream).toHaveLength(1);
    expect(other).toHaveLength(1);
    const motes = 15 + 1 + 2 + 2;
    expect(dream[0].data.base).toBeCloseTo(b.st.units[n].maxHp * 0.12 * motes, 2); // 憖靈技 Lv6, fb is the main target
    expect(other[0].data.base).toBeCloseTo(b.st.units[n].maxHp * 0.06 * motes, 2);
    expect(b.st.units[n].alive).toBe(false);
    expect(st(b).motes).toBe(1); // only A4's mote for the cast remains
    expect(st(b).triggered).toBe(false);
    expect(b.st.sp).toBe(3); // reset to 3 above, Skill −1, A2 restores 1
    // 與你，再見，無期: +10% SPD and +1% per mote spent (here 20), removed at her next turn start.
    expect(b.ctx.status(0, 'evernight:exitSpd')?.stats?.SPD_P).toBeCloseTo(0.1 + motes * 0.01, 9);
    expect((b.ctx.stats(0).SPD ?? 0) / spd0).toBeCloseTo(1.1 + motes * 0.01, 6);
    autoTurn(b, 0);
    expect(b.ctx.status(0, 'evernight:exitSpd')).toBeUndefined();
    expect(fa).toBeGreaterThanOrEqual(0);
    // E6 brings 30% of the spent motes back.
    const e6 = make([evernight({ eidolon: 6 }), ally]);
    const n6 = night(e6);
    st(e6).motes = 16;
    e6.ctx.touch(0);
    autoTurn(e6, n6);
    expect(st(e6).motes).toBe(Math.round(16 * 0.3) + 1 + 2); // 30% back (E6) + A4 mote, +2 more from E2 (included in E6)
  });

  it('the technique grants the Skill\'s memosprite buff and 1 mote at battle start; E1 / E4 / E6 reach every allied memosprite', () => {
    const t = make([evernight({ technique: true }), ally], 1, { techniques: true });
    expect(st(t).motes).toBe(2);
    expect(t.ctx.status(night(t), 'evernight:skillCd')).toBeDefined();
    const b = make([evernight({ eidolon: 6 }), { characterId: '1409', technique: false }]);
    const n = night(b);
    const ica = b.defs.findIndex((d) => d.kit.id === ICA_KIT_ID);
    expect(b.defs[n].modules?.some((m) => m.id === 'aura:1413memo')).toBe(true);
    expect(b.defs[ica].modules?.some((m) => m.id === 'aura:1413memo')).toBe(true);
    // E4: Weakness Break Efficiency for every memosprite (+25% more for 「長夜」).
    expect(b.ctx.stats(ica).BREAK_EFF ?? 0).toBeCloseTo(0.25, 9);
    expect(b.ctx.stats(n).BREAK_EFF ?? 0).toBeCloseTo(0.5, 9);
    // E6: 20% RES PEN for every ally.
    for (const i of [0, 1]) expect(b.ctx.stats(i).RES_PEN ?? 0).toBeCloseTo(0.2, 9);
    // E1: with 2 enemies left, memosprite damage is ×130%.
    act(b, 0, { ability: 'skill', targets: [] });
    b.ctx.summonMemosprite(ica);
    const f = foes(b)[0];
    const [r] = b.ctx.hit(ica, f, { element: 'Wind', kind: 'fua', baseOverride: 100, name: 'probe' });
    expect(r.breakdown.finalDmg).toBeCloseTo(0.3, 9);
    const [r2] = b.ctx.hit(n, f, { element: 'Ice', kind: 'fua', baseOverride: 100, name: 'probe' });
    expect(r2.breakdown.finalDmg).toBeCloseTo(0.3, 9);
  });

  it('「長夜」 reads its own memosprite skill levels; 長夜月 herself gains 孤獨，浮游，漆黑 while it is on the field', () => {
    const b = make();
    const n = night(b);
    const f = foes(b)[0];
    // 「長夜」 on the field: both 長夜月 and 「長夜」 deal +50% DMG (憶靈天賦 Lv6).
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', baseOverride: 100, name: 'probe' })[0].breakdown.dmgBoost).toBeCloseTo(0.5, 9);
    expect(b.ctx.hit(n, f, { element: 'Ice', kind: 'fua', baseOverride: 100, name: 'probe' })[0].breakdown.dmgBoost).toBeCloseTo(0.5, 9);
    // With 「長夜」 gone, 長夜月 loses the +DMG.
    b.ctx.dismissMemosprite(n);
    expect(b.ctx.hit(0, f, { element: 'Ice', kind: 'basic', baseOverride: 100, name: 'probe' })[0].breakdown.dmgBoost).toBeCloseTo(0, 9);
    // skillLevels on the memosprite override its 憶靈技 / 憶靈天賦 levels: Lv10 → 追憶 70% + 14% per 4 motes, talent 70%.
    const c = make();
    const cn = night(c);
    c.defs[cn].skillLevels = { skill: 10, talent: 10 };
    const cf = foes(c)[0];
    expect(c.ctx.hit(0, cf, { element: 'Ice', kind: 'basic', baseOverride: 100, name: 'probe' })[0].breakdown.dmgBoost).toBeCloseTo(0.7, 9);
    for (let i = 0; i < c.defs.length; i++) c.st.units[i].av = i === cn ? 0 : 50;
    const mark = c.st.log.length;
    advance(c, { ults: () => [], action: () => ({ ability: 'recall', targets: [] }) });
    const hit = hitsSince(c, mark, '追憶，蹁躚，如雨');
    expect(hit).toHaveLength(1);
    expect(hit[0].data.base).toBeCloseTo(c.st.units[cn].maxHp * 0.7, 3); // 1 mote: floor(1/4) = 0
  });

  it('runs a full auto battle without errors (Skill → Ultimate → 迷夢 loop)', () => {
    const b = make([evernight(), ally]);
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 240 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult' && r.unit === 0) ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(hitsSince(b, 0, '迷夢，流失，如露·主目標').length + hitsSince(b, 0, '迷夢，流失，如露·其他').length).toBeGreaterThan(0);
  });
});
