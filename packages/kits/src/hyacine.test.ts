import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { ICA_KIT_ID } from './hyacine.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const hyacine = (over: Record<string, unknown> = {}) => ({ characterId: '1409', technique: false, ...over });
const ally = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [hyacine(), ally], n = 1, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });

/** Unit order from `buildTeamDefs`: 風堇, the other characters, 小伊卡, then the enemies. */
const ica = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === ICA_KIT_ID);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type HyacineState = { pool: number; skyTurns: number };
const st = (b: Battle): HyacineState => b.st.units[0].mods[0] as HyacineState;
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
type HitLog = { kind: string; data: { name?: string; base?: number } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Hyacine (1409) and the memosprite 小伊卡', () => {
  it('A2 / A4 panel; the Skill summons 小伊卡 (50% of her Max HP, 0 SPD), heals with the 25% low-HP bonus and cleanses', () => {
    const b = make();
    const i = ica(b);
    expect(b.ctx.stats(0).CR).toBeCloseTo(1.05, 9); // base 5% + A2 100%
    expect(b.ctx.stats(0).RES).toBeCloseTo(0.68, 9); // traces 18% + A4 50%
    // An ally at 40% HP with a debuff.
    b.st.units[1].hp = b.st.units[1].maxHp * 0.4;
    b.ctx.apply(1, { id: 'test:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.1 }, turns: 2 }, ica(b));
    const hp0 = b.st.units[1].hp;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[i].deployed).toBe(true);
    expect(b.st.units[i].maxHp).toBeCloseTo(maxHp(b) * 0.5, 3);
    expect(b.ctx.stats(i).SPD).toBe(0);
    expect(b.st.units[i].av).toBe(Number.POSITIVE_INFINITY); // never on the action bar
    expect(b.ctx.stats(i).CR).toBeCloseTo(1.05, 9);
    // Skill Lv10: 8% Max HP + 160, ×1.25 because the target is at ≤50% HP.
    expect(b.st.units[1].hp - hp0).toBeCloseTo((maxHp(b) * 0.08 + 160) * 1.25, 3);
    expect(b.ctx.status(1, 'test:slow')).toBeUndefined(); // A4 雷雨輕柔
    // 30 Energy from the Skill + 15 from the summon + 30 the first time.
    expect(b.st.units[0].energy).toBeCloseTo(75, 6);
    expect(b.st.sp).toBe(2);
    expect(st(b).pool).toBeCloseTo((maxHp(b) * 0.08 + 160) * 1.25, 3);
    // A second Skill while 小伊卡 is out heals it (10% Max HP + 200) and only restores the Skill's Energy.
    b.st.units[i].hp = b.st.units[i].maxHp * 0.5;
    const e0 = b.st.units[0].energy;
    b.st.sp = 3;
    act(b, 0, { ability: 'skill', targets: [] });
    // (10% Max HP + 200) × 1.25 exceeds the missing half: it is capped at Max HP.
    expect(b.st.units[i].hp).toBeCloseTo(b.st.units[i].maxHp, 3);
    expect(b.st.units[0].energy - e0).toBeCloseTo(30, 6);
  });

  it('牽起晴空的手: after an ally loses HP, 小伊卡 pays 4% of its Max HP to heal it at the next turn start; E2 raises SPD', () => {
    const b = make([hyacine({ eidolon: 2 }), ally]);
    const i = ica(b);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.ctx.status(0, 'hyacine:e2')).toBeUndefined();
    b.ctx.hit(foe(b), 1, { element: 'Wind', kind: 'basic', baseOverride: 500, trueDamage: true, name: 'probe' });
    expect(b.ctx.status(0, 'hyacine:e2')?.stats?.SPD_P).toBeCloseTo(0.3, 9);
    const hpA = b.st.units[1].hp;
    const hpI = b.st.units[i].hp;
    const pool0 = st(b).pool;
    act(b, 0, { ability: 'basic', targets: [foe(b)] });
    const expected = (maxHp(b) * 0.02 + 20) * 1.25; // 憶靈天賦 Lv6, ally below half HP
    expect(b.st.units[1].hp - hpA).toBeCloseTo(expected, 3);
    expect(hpI - b.st.units[i].hp).toBeCloseTo(b.st.units[i].maxHp * 0.04, 3);
    expect(st(b).pool - pool0).toBeCloseTo(expected, 3);
    // 療癧世間的晨曦: the one heal so far added one DMG stack on 小伊卡 (80% at Talent Lv10).
    expect(b.ctx.status(i, 'hyacine:talent')?.stacks).toBe(1);
    expect(b.ctx.stats(i).DMG_P).toBeCloseTo(0.8, 9);
  });

  it('Ultimate enters 【雨過天晴】 (allies +30% / +600 Max HP), 小伊卡 gets an extra turn and its skill spends the healing pool', () => {
    const b = make();
    const i = ica(b);
    act(b, 0, { ability: 'skill', targets: [] });
    const hpMax0 = b.st.units[1].maxHp;
    b.st.units[1].hp = b.st.units[1].maxHp * 0.4; // wounded, so the Ultimate's heals feed the pool
    ultNow(b);
    expect(b.ctx.status(0, 'hyacine:sky')).toBeDefined();
    expect(st(b).skyTurns).toBe(3);
    expect(b.st.units[1].maxHp - hpMax0).toBeCloseTo(b.defs[1].base.HP * 0.3 + 600, 3);
    expect(b.st.units[i].av).toBeCloseTo(0, 6);
    expect(b.st.units[i].extraNext).toBe(true);
    const pool = st(b).pool;
    expect(pool).toBeGreaterThan(0);
    const e0 = b.st.units[0].energy;
    const mark = b.st.log.length;
    autoTurn(b, i);
    const cloud = hitsSince(b, mark, '烏雲烏雲快走開！');
    expect(cloud).toHaveLength(1);
    expect(cloud[0].data.base).toBeCloseTo(pool * 0.2, 3); // 憶靈技 Lv6
    expect(st(b).pool).toBeCloseTo(pool * 0.5, 3);
    expect(b.st.units[0].energy - e0).toBeCloseTo(5, 6);
    expect(b.st.units[i].av).toBe(Number.POSITIVE_INFINITY); // back off the action bar
    // While 【雨過天晴】 lasts every ability of 風堇 hands 小伊卡 another extra turn.
    act(b, 0, { ability: 'basic', targets: [foe(b)] });
    expect(b.st.units[i].extraNext).toBe(true);
    autoTurn(b, i);
    expect(hitsSince(b, mark, '烏雲烏雲快走開！')).toHaveLength(2);
    // 【雨過天晴】 is decremented at 風堇's turn start: gone after three of them.
    for (let n = 0; n < 4 && b.ctx.status(0, 'hyacine:sky'); n++) autoTurn(b, 0);
    expect(b.ctx.status(0, 'hyacine:sky')).toBeUndefined();
    expect(b.ctx.status(1, 'hyacine:skyAlly')).toBeUndefined();
  });

  it('the technique heals the team and raises Max HP by 20% for 2 turns; E1 / E4 / E6', () => {
    const t = make([hyacine({ technique: true }), ally], 1, { techniques: true });
    const plain = make();
    expect(t.st.units[1].hp).toBe(t.st.units[1].maxHp); // healed to full
    expect(t.st.units[1].maxHp - plain.st.units[1].maxHp).toBeCloseTo(plain.defs[1].base.HP * 0.2, 3);
    expect(t.ctx.status(1, 'hyacine:tech')?.stats?.HP_P).toBeCloseTo(0.2, 9);
    expect(t.ctx.status(1, 'hyacine:tech')?.remaining).toBe(2);
    // E1: the allies gain another 50% Max HP during 【雨過天晴】, and her attacks heal her for 8% Max HP.
    const e1 = make([hyacine({ eidolon: 1 }), ally]);
    ultNow(e1);
    expect(e1.ctx.status(1, 'hyacine:skyAlly')?.stats?.HP_P).toBeCloseTo(0.8, 9);
    e1.st.units[0].hp = e1.st.units[0].maxHp * 0.5;
    const hp0 = e1.st.units[0].hp;
    act(e1, 0, { ability: 'basic', targets: [foe(e1)] });
    expect(e1.st.units[0].hp - hp0).toBeCloseTo(e1.st.units[0].maxHp * 0.08 * 1.25, 3);
    // E6: 20% RES PEN for the allies while 小伊卡 is out, cleared on its exit (which advances 風堇 30%).
    const e6 = make([hyacine({ eidolon: 6 }), ally]);
    const i6 = ica(e6);
    expect(e6.ctx.status(1, 'hyacine:e6')).toBeUndefined();
    e6.st.units[1].hp = e6.st.units[1].maxHp * 0.4;
    ultNow(e6);
    expect(e6.ctx.status(1, 'hyacine:e6')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
    const pool6 = st(e6).pool;
    expect(pool6).toBeGreaterThan(0);
    autoTurn(e6, i6);
    expect(st(e6).pool).toBeCloseTo(pool6 * (1 - 0.12), 3); // E6 clears 12% instead of 50%
    e6.st.units[0].av = 100;
    e6.ctx.dismissMemosprite(i6);
    expect(e6.ctx.status(1, 'hyacine:e6')).toBeUndefined();
    expect(e6.st.units[0].av).toBeCloseTo(100 - 0.3 * (e6.rules.cycleAv / (e6.ctx.stats(0).SPD ?? 1)), 6);
    // A6 暴風停歇 + E4: 224 SPD → +20% Max HP, +24% healing, +48% CRIT DMG for both.
    const fast = make();
    const baseline = make();
    fast.defs[0].trace = { ...fast.defs[0].trace, SPD_F: (fast.defs[0].trace.SPD_F ?? 0) + 100 };
    fast.ctx.touch(0);
    expect(fast.ctx.stats(0).SPD).toBeCloseTo(224, 6);
    expect(fast.st.units[0].maxHp - baseline.st.units[0].maxHp).toBeCloseTo(fast.defs[0].base.HP * 0.2, 3);
    expect(fast.ctx.stats(0).CD).toBeCloseTo(0.5, 9); // E4 needs the eidolon
    const e4 = make([hyacine({ eidolon: 4 }), ally]);
    e4.defs[0].trace = { ...e4.defs[0].trace, SPD_F: (e4.defs[0].trace.SPD_F ?? 0) + 100 };
    e4.ctx.touch(0);
    const i4 = ica(e4);
    expect(e4.ctx.stats(0).CD).toBeCloseTo(0.5 + 0.02 * 24, 9);
    act(e4, 0, { ability: 'skill', targets: [] });
    expect(e4.ctx.stats(i4).CD).toBeCloseTo(0.5 + 0.02 * 24, 9);
    e4.st.units[1].hp = e4.st.units[1].maxHp * 0.4;
    const hp4 = e4.st.units[1].hp;
    e4.st.sp = 3;
    act(e4, 0, { ability: 'skill', targets: [] });
    // Skill heal (8% Max HP + 160) × (1 + A2 25% + A6 24% for the 24 SPD above 200).
    expect(e4.st.units[1].hp - hp4).toBeCloseTo((e4.st.units[0].maxHp * 0.08 + 160) * (1 + 0.25 + 0.24), 3);
  });

  it('小伊卡 inherits percent zones without E4; 獻予「天空」之詩 reads 德謬歌 Lv6; E6 RES PEN reaches memosprites', () => {
    // (a) 小伊卡: ATK_P / HP_P zones scale 風堇's base ATK and the derived Max HP for every eidolon level.
    const c = make();
    const i = ica(c);
    act(c, 0, { ability: 'skill', targets: [] });
    const atk0 = c.ctx.stats(i).ATK!;
    const def0 = c.ctx.stats(i).DEF!;
    const hp0 = c.st.units[i].maxHp;
    c.ctx.apply(i, { id: 'test:zones', name: '測試', kind: 'buff', stats: { ATK_P: 0.5, DEF_P: 0.5, HP_P: 0.5 }, manualTurns: true }, i);
    expect(c.ctx.stats(i).ATK).toBeCloseTo(atk0 * 1.5, 3);
    expect(c.ctx.stats(i).DEF).toBeCloseTo(def0 * 1.5, 3);
    expect(c.st.units[i].maxHp).toBeCloseTo(hp0 * 1.5, 3);

    // (b) 獻予「天空」之詩: 德謬歌's memosprite skill Lv6 = +72% (not 昔漣's own Skill level → +100.8%).
    const b = make([hyacine(), { characterId: '1415', technique: false }, ally]);
    b.st.units[2].hp = b.st.units[2].maxHp * 0.4;
    b.ctx.apply(0, { id: 'cyrene:skyPoem', name: '獻予「天空」之詩', kind: 'buff', maxStacks: 99, manualTurns: true }, 0);
    const sky = b.ctx.status(0, 'cyrene:skyPoem');
    if (sky) sky.stacks = 2; // one stack is spent when the Skill starts; the status stays for the heal
    act(b, 0, { ability: 'skill', targets: [] });
    const heal = (maxHp(b) * 0.08 + 160) * 1.25;
    expect(st(b).pool).toBeCloseTo(heal * 1.72, 3);

    // (c) E6: 我方全體目標 includes deployed memosprites (衣匠) as well as characters.
    const e6 = make([hyacine({ eidolon: 6 }), { characterId: '1402', technique: false }]);
    const memo = e6.defs.findIndex((d) => d.memosprite && d.master === 1);
    expect(memo).toBeGreaterThanOrEqual(0);
    act(e6, 1, { ability: 'skill', targets: [] }); // Aglaea summons 衣匠
    expect(e6.st.units[memo].deployed).toBe(true);
    ultNow(e6);
    expect(e6.ctx.status(1, 'hyacine:e6')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
    expect(e6.ctx.status(memo, 'hyacine:e6')?.stats?.RES_PEN).toBeCloseTo(0.2, 9);
  });

  it('runs a full auto battle without errors (summon, ultimate, extra turns, 小伊卡 skill)', () => {
    const b = make([hyacine(), ally]);
    const driver = autoDriver();
    let ults = 0;
    for (let n = 0; n < 200 && !b.st.outcome; n++) {
      const r = advance(b, driver);
      if (r.kind === 'ult' && r.unit === 0) ults += 1;
    }
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(ults).toBeGreaterThan(0);
    expect(hitsSince(b, 0, '烏雲烏雲快走開！').length).toBeGreaterThan(0);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
  });

  it('is wired into buildTeamDefs: 小伊卡 follows the characters, before the enemies', () => {
    const defs = buildTeamDefs({ team: [hyacine(), ally], enemies: [enemy()] });
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1409', 'char:1102', 'hyacine-ica', 'enemykit:501211002']);
    expect(defs[0].maxEnergy).toBe(140);
  });
});
