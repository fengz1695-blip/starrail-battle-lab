import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, effectiveTechniqueType, type SimConfig } from './index.ts';
import { NETHERWING_KIT_ID } from './castorice.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const castorice = (over: Record<string, unknown> = {}) => ({ characterId: '1407', technique: false, ...over });
const ally = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [castorice(), ally], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0.5, ...opts });

/** Unit order from `buildTeamDefs`: 遐蝶, the other characters, 死龍, then the enemies. */
const dragon = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === NETHERWING_KIT_ID);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type CastoriceState = { zeal: number; breathTier: number; wingDone: boolean };
const st = (b: Battle): CastoriceState => b.st.units[0].mods[0] as CastoriceState;
const maxHp = (b: Battle): number => b.st.units[0].maxHp;

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function ultNow(b: Battle): void {
  b.st.units[0].energy = b.defs[0].maxEnergy;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; data: { name?: string; base?: number; dmgBoost?: number; finalDmg?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Castorice (1407) and the memosprite 死龍', () => {
  it('新蕊 replaces Energy (cap 34000, no starting ratio): the Skill spends 30% of every ally\'s HP and grants 1 新蕊 per HP lost', () => {
    const b = make();
    expect(b.defs[0].maxEnergy).toBe(34000);
    expect(b.st.units[0].energy).toBe(0);
    const hp0 = b.st.units.map((u) => u.hp);
    act(b, 0, { ability: 'skill', targets: [foe(b)] });
    const lost = hp0[0] - b.st.units[0].hp + (hp0[1] - b.st.units[1].hp);
    expect(b.st.units[0].hp).toBeCloseTo(hp0[0] * 0.7, 3);
    expect(b.st.units[1].hp).toBeCloseTo(hp0[1] * 0.7, 3);
    expect(b.st.units[0].energy).toBeCloseTo(lost, 3);
    // 天賦: each ally losing HP adds a stack (max 3).
    expect(b.ctx.status(0, 'castorice:talent')?.stacks).toBe(2);
    const hit = hitsSince(b, 0, '緘默，幽蝶之輕撫')[0];
    expect(hit.data.base).toBeCloseTo(maxHp(b) * 0.5, 3); // Skill Lv10: 50% Max HP
    expect(b.st.sp).toBe(2);
    // Nobody drops below 1 HP.
    b.st.units[1].hp = 1.4;
    act(b, 0, { ability: 'skill', targets: [foe(b)] });
    expect(b.st.units[1].hp).toBe(1);
  });

  it('Ultimate summons 死龍 (165 SPD, Max HP = the 新蕊 cap), advances it, opens 遺世冥域 and grants 怒嘯', () => {
    const b = make();
    ultNow(b);
    const d = dragon(b);
    expect(b.st.units[d].deployed).toBe(true);
    expect(b.ctx.stats(d).SPD).toBe(165);
    expect(b.st.units[d].maxHp).toBe(34000);
    expect(b.st.units[d].hp).toBe(34000);
    expect(b.st.units[d].av).toBeCloseTo(0, 6);
    expect(b.ctx.status(foe(b), 'castorice:domain')?.stats?.RES_PEN).toBeCloseTo(0.2, 9); // Ult Lv10
    expect(b.ctx.status(1, 'castorice:roar')?.stats?.DMG_P).toBeCloseTo(0.1, 9);
    // 震徹寂壤的怒嘯 covers 死龍 itself as an ally target.
    expect(b.ctx.status(d, 'castorice:roar')?.stats?.DMG_P).toBeCloseTo(0.1, 9);
    const abilities = (b.defs[0].kit.options?.(b.ctx, 0) ?? []).map((o) => o.ability);
    expect(abilities).toContain('skillEnh');
    expect(abilities).not.toContain('skill');
    expect(b.st.units[0].energy).toBe(0);
  });

  it('死龍\'s turn: 爪痕, four breaths with rising multipliers, then 晦翼 and a team heal; the domain closes', () => {
    const b = make();
    ultNow(b);
    const d = dragon(b);
    b.st.units[0].hp = 500;
    const mark = b.st.log.length;
    act(b, d, { ability: 'onslaught', targets: [] });
    const mult = (h: HitLog) => (h.data.base ?? 0) / maxHp(b);
    const claw = hitsSince(b, mark, '擘裂冥茫的爪痕');
    const breaths = hitsSince(b, mark, '燎盡黯澤的焰息');
    const wing = hitsSince(b, mark, '灼掠幽墟的晦翼');
    expect(claw).toHaveLength(1);
    expect(mult(claw[0])).toBeCloseTo(0.4, 6); // 憶靈技 Lv6
    // 25% Max HP per breath: 100 → 75 → 50 → 25, then the final breath from ≤25%.
    expect(breaths.map(mult)).toEqual([0.24, 0.28, 0.34, 0.34].map((v) => expect.closeTo(v, 6)));
    // A6 西風的駐足: +30% DMG per earlier breath in the same turn.
    expect(breaths[2].data.dmgBoost! - breaths[0].data.dmgBoost!).toBeCloseTo(0.6, 9);
    expect(breaths[3].data.dmgBoost! - breaths[0].data.dmgBoost!).toBeCloseTo(0.9, 9);
    // 灼掠幽墟的晦翼 (憶靈天賦 Lv6): 6 hits of 40% Max HP and a heal of 6% Max HP + 800 for everyone.
    expect(wing).toHaveLength(6);
    expect(mult(wing[0])).toBeCloseTo(0.4, 6);
    // She started at 500 HP: the heal is 6% Max HP + 800 (憶靈天賦 Lv6), not capped by her Max HP here.
    expect(b.st.units[0].hp).toBeCloseTo(500 + 0.06 * maxHp(b) + 800, 3);
    expect(b.st.units[d].alive).toBe(false);
    expect(b.ctx.status(foe(b), 'castorice:domain')).toBeUndefined();
    expect(st(b).wingDone).toBe(true);
  });

  it('E2 熾意 pays for two breaths (six in total) and the next enhanced Skill grants 30% of the cap; E6 adds 3 晦翼 hits', () => {
    const b = make([castorice({ eidolon: 2 }), ally]);
    ultNow(b);
    const d = dragon(b);
    expect(st(b).zeal).toBe(2);
    expect(b.st.units[0].av).toBeCloseTo(0, 6); // 遐蝶 advances 100%
    const mark = b.st.log.length;
    act(b, d, { ability: 'onslaught', targets: [] });
    expect(hitsSince(b, mark, '燎盡黯澤的焰息')).toHaveLength(6);
    expect(st(b).zeal).toBe(0);

    const e6 = make([castorice({ eidolon: 6 }), ally]);
    expect(e6.ctx.status(0, 'castorice:e6')?.stats?.Quantum_RES_PEN).toBeCloseTo(0.2, 9);
    ultNow(e6);
    const d6 = dragon(e6);
    expect(e6.ctx.status(d6, 'castorice:e6dragon')?.stats?.Quantum_RES_PEN).toBeCloseTo(0.2, 9);
    const mark6 = e6.st.log.length;
    act(e6, d6, { ability: 'onslaught', targets: [] });
    expect(hitsSince(e6, mark6, '灼掠幽墟的晦翼')).toHaveLength(9);

    const bud = make([castorice({ eidolon: 2 }), ally]);
    ultNow(bud);
    const before = bud.st.units[0].energy;
    act(bud, 0, { ability: 'skillEnh', targets: [] });
    expect(bud.st.units[0].energy - before).toBeCloseTo(0.3 * 34000, 3);
  });

  it('while 死龍 is on the field the enhanced Skill spends 40% HP for a joint attack, and 死龍 backs the allies up', () => {
    const b = make([castorice(), ally], 2);
    ultNow(b);
    const d = dragon(b);
    const hp0 = b.st.units.map((u) => u.hp);
    const mark = b.st.log.length;
    act(b, 0, { ability: 'skillEnh', targets: [] });
    expect(b.st.units[0].hp).toBeCloseTo(hp0[0] * 0.6, 3);
    expect(b.st.units[1].hp).toBeCloseTo(hp0[1] * 0.6, 3);
    // Lost HP heals 死龍 (already full) instead of granting 新蕊.
    expect(b.st.units[0].energy).toBe(0);
    const mine = hitsSince(b, mark, '骸爪，冥龍之環擁·遐蝶');
    const theirs = hitsSince(b, mark, '骸爪，冥龍之環擁·死龍');
    expect(mine).toHaveLength(2);
    expect(theirs).toHaveLength(2);
    expect((mine[0].data.base ?? 0) / maxHp(b)).toBeCloseTo(0.3, 6); // enhanced Skill Lv10
    expect((theirs[0].data.base ?? 0) / maxHp(b)).toBeCloseTo(0.5, 6);
    // 月繭廕庇的身軀: lethal damage leaves the ally at 1 HP and drains 死龍 for 5× the excess.
    const hpD = b.st.units[d].hp;
    b.st.units[1].hp = 10;
    b.ctx.hit(foe(b), 1, { element: 'Wind', kind: 'basic', baseOverride: 5000, trueDamage: true, name: 'probe' });
    expect(b.st.units[1].alive).toBe(true);
    expect(b.st.units[1].hp).toBe(1);
    // 5 × the excess (5000 − 9 HP the ally could still lose), minus the 9 HP the ally actually lost (heals 死龍).
    expect(hpD - b.st.units[d].hp).toBeCloseTo(5 * 4991 - 9, 3);
  });

  it('the technique summons 死龍 at half HP, opens the domain and spends 40% of the allies\' HP', () => {
    const b = make([castorice({ technique: true }), ally], 1, { techniques: true });
    const d = dragon(b);
    expect(b.st.units[d].deployed).toBe(true);
    expect(b.ctx.status(foe(b), 'castorice:domain')).toBeDefined();
    // 50% of the cap, then the 40% drain of two full-HP allies heals 死龍.
    const lost = 0.4 * (b.st.units[0].maxHp + b.st.units[1].maxHp);
    expect(b.st.units[d].hp).toBeCloseTo(17000 + lost, 0);
  });

  it('A2 converts healing into 新蕊 (12% of the cap per ally), E4 raises healing received, E1 and E6 shape 死龍\'s hits', () => {
    // A2 is a major trace: healing received by an ally becomes 新蕊.
    const b = make();
    b.st.units[0].hp = 500;
    const before = b.st.units[0].energy;
    b.ctx.heal(1, 0, {}, 300);
    expect(b.st.units[0].energy - before).toBeCloseTo(300, 3);
    // Only the healing actually received counts (a heal cannot exceed the missing HP).
    b.st.units[0].hp = 100;
    b.ctx.heal(1, 0, {}, 1e6);
    expect(b.st.units[0].energy).toBeCloseTo(before + 300 + (maxHp(b) - 100), 3);
    const e4 = make([castorice({ eidolon: 4 }), ally]);
    expect(e4.ctx.status(1, 'castorice:e4')?.stats?.HEAL_RECEIVED).toBeCloseTo(0.2, 9);
    // E6: 死龍 ignores Weakness types when reducing Toughness (冰鋒 1002011 has no Quantum Weakness).
    const e6 = make([castorice({ eidolon: 6 }), ally], 1, { techniques: false });
    e6.defs[foe(e6)].enemy = { ...e6.defs[foe(e6)].enemy!, weaknesses: ['Fire', 'Lightning'] };
    ultNow(e6);
    const d6 = dragon(e6);
    const tough0 = e6.st.units[foe(e6)].toughness;
    act(e6, d6, { ability: 'onslaught', targets: [] });
    // claw 10 + 4 breaths × 10, capped by the enemy's remaining Toughness.
    expect(tough0 - e6.st.units[foe(e6)].toughness).toBeCloseTo(Math.min(tough0, 10 + 10 * 4), 3);
    // Without E6 the same enemy (no Quantum Weakness) loses no Toughness to 死龍.
    const plain = make();
    plain.defs[foe(plain)].enemy = { ...plain.defs[foe(plain)].enemy!, weaknesses: ['Fire', 'Lightning'] };
    ultNow(plain);
    const t0 = plain.st.units[foe(plain)].toughness;
    act(plain, dragon(plain), { ability: 'onslaught', targets: [] });
    expect(t0 - plain.st.units[foe(plain)].toughness).toBeCloseTo(0, 6);
    // Skill toughness: main target loses the full 20 (data skill.toughness), adjacent targets lose 10.
    const s = make([castorice(), ally], 2, { techniques: false });
    const mainE = foe(s);
    const adjE = mainE + 1;
    for (const idx of [mainE, adjE]) {
      s.defs[idx].enemy!.weaknesses = ['Quantum'];
      s.defs[idx].enemy!.maxToughness = 100;
      s.st.units[idx].toughness = 100;
    }
    s.defs[0].kit.abilities.skill.use(s.ctx, 0, [mainE]);
    expect(s.st.units[mainE].toughness).toBeCloseTo(80, 6);
    expect(s.st.units[adjE].toughness).toBeCloseTo(90, 6);

    // E1: enemies at ≤50% HP take 40% more from 死龍's skills.
    const e1 = make([castorice({ eidolon: 1 }), ally]);
    ultNow(e1);
    const d1 = dragon(e1);
    e1.st.units[foe(e1)].hp = e1.st.units[foe(e1)].maxHp * 0.4;
    act(e1, d1, { ability: 'onslaught', targets: [] });
    const breath = e1.st.log.filter((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '燎盡黯澤的焰息');
    expect(breath.every((l) => (l.data as { finalDmg?: number }).finalDmg === 0.4)).toBe(true);
  });

  it('月繭之庇: an ally about to fall keeps acting; it survives its next turn start only if healed or shielded', () => {
    const doomed = make();
    b_hit(doomed);
    expect(doomed.st.units[1].alive).toBe(true);
    expect(doomed.st.units[1].hp).toBe(1);
    expect(doomed.ctx.status(1, 'castorice:moon')).toBeDefined();
    onlyTurn(doomed, 1);
    advance(doomed, autoDriver());
    expect(doomed.st.units[1].alive).toBe(false);
    // A second lethal hit the same battle is not stopped.
    const saved = make();
    b_hit(saved);
    saved.ctx.heal(0, 1, {}, 200);
    expect(saved.st.units[1].hp).toBeGreaterThan(1);
    onlyTurn(saved, 1);
    advance(saved, autoDriver());
    expect(saved.st.units[1].alive).toBe(true);
    expect(saved.ctx.status(1, 'castorice:moon')).toBeUndefined();
    function b_hit(b: Battle): void {
      const f = foe(b);
      b.ctx.hit(f, 1, { element: 'Wind', kind: 'basic', baseOverride: 1e9, name: 'probe' });
    }
  });

  it('other deployed memosprites pay the Skill HP cost, their HP loss feeds 新蕊, and E4 reaches them', () => {
    const b = make([castorice(), { characterId: '1402', technique: false }]);
    const garment = b.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    expect(garment).toBeGreaterThanOrEqual(0);
    act(b, 1, { ability: 'skill', targets: [] }); // Aglaea summons 衣匠
    expect(b.st.units[garment].deployed).toBe(true);
    const hp0 = [b.st.units[0].hp, b.st.units[1].hp, b.st.units[garment].hp];
    const e0 = b.st.units[0].energy;
    act(b, 0, { ability: 'skill', targets: [foe(b)] });
    expect(b.st.units[garment].hp).toBeCloseTo(hp0[2] * 0.7, 3);
    const lost = hp0[0] - b.st.units[0].hp + (hp0[1] - b.st.units[1].hp) + (hp0[2] - b.st.units[garment].hp);
    expect(b.st.units[0].energy - e0).toBeCloseTo(lost, 3);

    const e4 = make([castorice({ eidolon: 4 }), { characterId: '1402', technique: false }]);
    const g4 = e4.defs.findIndex((d) => d.kit.id === 'aglaea-garmentmaker');
    act(e4, 1, { ability: 'skill', targets: [] });
    expect(e4.ctx.status(g4, 'castorice:e4')?.stats?.HEAL_RECEIVED).toBeCloseTo(0.2, 9);
    ultNow(e4);
    expect(e4.ctx.status(dragon(e4), 'castorice:e4')?.stats?.HEAL_RECEIVED).toBeCloseTo(0.2, 9);
  });

  it('runs a full auto battle without errors (Skill → Ultimate → 死龍 → 晦翼 loop)', () => {
    const b = make([castorice(), ally], 1, { startEnergyRatio: 0 });
    // 新蕊 fills slowly without a healer: start the loop from a full meter.
    b.st.units[0].energy = b.defs[0].maxEnergy;
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 200 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult') ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
    expect(b.st.log.some((l) => l.kind === 'hit' && (l.data as { name?: string }).name === '灼掠幽墟的晦翼')).toBe(true);
  });

  it('is wired into buildTeamDefs: 死龍 follows the characters, before the enemies', () => {
    const defs = buildTeamDefs({ team: [castorice(), ally], enemies: [enemy()] });
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1407', 'char:1102', 'castorice-netherwing', 'enemykit:501211002']);
    expect(defs[0].maxEnergy).toBe(34000);
    expect(effectiveTechniqueType('1407', 'buff')).toBe('attack');
  });
});
