import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { ROBIN_SUMMER_COUNTDOWN_ID, ROBIN_SUMMER_MEMO_IDS as R } from './robinSummeretto.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const robin = (over: Record<string, unknown> = {}) => ({ characterId: '1512', technique: false, ...over });
const xueyi = { characterId: '1102', technique: false };
const make = (team: SimConfig['team'] = [robin(), xueyi], n = 2, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: Array.from({ length: n }, () => enemy()) }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });

/** Unit order from `buildTeamDefs`: 知更鳥•晴歌, the other characters, 貝茜, 啾米, 派丁, the countdown, then the enemies. */
const ix = (b: Battle, id: string): number => b.defs.findIndex((d) => d.kit.id === id);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type St = { atmo: number; fever: boolean; rhythm: number; record: number; atmoTurn: number; supportTurn: number; e6FeverDone: boolean; e6Store: boolean };
const st = (b: Battle): St => b.st.units[0].mods[0] as St;
const maxHp = (b: Battle): number => b.st.units[0].maxHp;

function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
type HitLog = { kind: string; text: string; data: { name?: string; base?: number; dmgBoost?: number; trueDamage?: boolean } };
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

/** Reach a Fever state quickly: summon 貝茜, then put 氣氛 at 11 and let the ally attack once (→ 12, 派丁, Fever). */
function enterFeverNow(b: Battle): void {
  act(b, 0, { ability: 'skill', targets: [] });
  st(b).atmo = 11;
  act(b, 1, { ability: 'basic', targets: [foe(b)] });
  if (!st(b).fever) throw new Error('Fever did not start');
}

describe('Robin • Summeretto (1512) and the 晴空樂手 memosprites', () => {
  it('Basic deals 50% Max HP (Lv6) Wind; the Skill summons 貝茜 (70% Max HP, 0 SPD off Fever), restores 20 Energy on summon and heals + gains 6 氣氛 on re-cast', () => {
    const b = make();
    const [bessie, jumi, cd] = [R.bessie, R.jumi, ROBIN_SUMMER_COUNTDOWN_ID].map((k) => ix(b, k));
    const f = foe(b);
    expect(b.defs.map((d) => d.kit.id)).toEqual(['char:1512', 'char:1102', R.bessie, R.jumi, R.paddy, ROBIN_SUMMER_COUNTDOWN_ID, 'enemykit:501211002', 'enemykit:501211002']);
    // Basic: 50% of Max HP at Basic Lv6.
    let mark = b.st.log.length;
    act(b, 0, { ability: 'basic', targets: [f] });
    const basic = hitsSince(b, mark, '音浪，為海風定調')[0];
    expect(basic.data.base).toBeCloseTo(maxHp(b) * 0.5, 3);
    // Skill: 30 Energy + 20 Energy (貼近海的心跳) and 貝茜.
    b.st.units[0].energy = 0;
    mark = b.st.log.length;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[bessie].deployed).toBe(true);
    expect(b.st.units[bessie].maxHp).toBeCloseTo(maxHp(b) * 0.7, 3);
    expect(b.ctx.stats(bessie).SPD).toBe(0); // off the action bar outside Fever
    expect(b.st.units[0].energy).toBeCloseTo(30 + 20, 6);
    expect(st(b).atmo).toBe(1); // the Basic attack above gave 1 氣氛
    expect(b.st.units[jumi].deployed).toBe(false);
    expect(b.ctx.stats(0).CR).toBeCloseTo(0.05 + 0.067 + 0.5, 9); // A3
    expect(b.ctx.stats(bessie).CR).toBeCloseTo(0.617, 9);
    // Re-cast: heals 貝茜 for 100% of its Max HP (Skill Lv10) and adds 6 氣氛 (no new 貝茜). The Skill's 30 Energy
    // plus 3 Energy from 【律動】 (first heal of the turn fills it), and reaching 6 氣氛 summons 啾米 (+20 Energy).
    b.st.units[bessie].hp = b.st.units[bessie].maxHp * 0.3;
    const e0 = b.st.units[0].energy;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[bessie].hp).toBeCloseTo(b.st.units[bessie].maxHp, 3);
    expect(b.st.units[0].energy - e0).toBeCloseTo(30 + 3 + 20, 6);
    expect(b.st.units[jumi].deployed).toBe(true);
    expect(st(b).atmo).toBe(1 + 1 + 6); // +1 from the heal support, +6 from the Skill
    expect(cd).toBeGreaterThan(0);
    expect(b.defs[cd].kit.cannotAct?.(b.ctx, cd)).toBe(true);
  });

  it('氣氛 rises on ally attacks (+1) and the first ally heal/shield of a turn (+1); 6 / 12 氣氛 summon 啾米 and 派丁 at once and start Fever', () => {
    const b = make();
    const [bessie, jumi, paddy, cd] = [R.bessie, R.jumi, R.paddy, ROBIN_SUMMER_COUNTDOWN_ID].map((k) => ix(b, k));
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(st(b).atmo).toBe(0);
    st(b).atmo = 5;
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(st(b).atmo).toBe(6);
    expect(b.st.units[jumi].deployed).toBe(true); // 氣氛 ≥ 6 → 啾米 at once
    expect(b.st.units[paddy].deployed).toBe(false);
    // First ally heal in a turn: +1 氣氛 (Robin, damaged first, healed by the ally).
    b.st.units[0].hp = maxHp(b) * 0.5;
    b.ctx.heal(1, 0, {}, 100);
    expect(st(b).atmo).toBe(7);
    b.ctx.heal(1, 0, {}, 100);
    expect(st(b).atmo).toBe(7); // once per turn
    expect(b.ctx.status(0, 'robinSummer:field')).toBeUndefined();
    // 11 + attack → 12 → 派丁 → Fever.
    st(b).atmo = 11;
    act(b, 1, { ability: 'basic', targets: [f] });
    expect(st(b).atmo).toBe(12);
    expect(b.st.units[paddy].deployed).toBe(true);
    expect(st(b).fever).toBe(true);
    // Fever statuses: ally DEF ignore 15% + 12 × 0.5% = 21%, enemy vulnerability for 3 晴空樂手 = 16% (Lv6 params[4], not 8% × 3), Fever DMG 60% + 12×2% = 84%.
    expect(b.ctx.status(1, 'robinSummer:field')?.stats?.DEF_PEN).toBeCloseTo(0.21, 9);
    expect(b.ctx.status(f, 'robinSummer:feverVuln')?.stats?.VULN).toBeCloseTo(0.16, 9);
    expect(b.ctx.status(0, 'robinSummer:feverDmg')?.stats?.DMG_P).toBeCloseTo(0.84, 9);
    expect(b.ctx.status(bessie, 'robinSummer:feverDmg')?.stats?.DMG_P).toBeCloseTo(0.84, 9);
    // 晴空樂手 and the 140-SPD countdown are on the action bar: SPD = 180% of Robin's SPD.
    const spdR = b.ctx.stats(0).SPD!;
    expect(b.ctx.stats(bessie).SPD).toBeCloseTo(spdR * 1.8, 6);
    expect(b.ctx.stats(cd).SPD).toBe(140);
    expect(b.st.units[bessie].av).toBeCloseTo(b.rules.cycleAv / (spdR * 1.8), 6);
    expect(b.st.units[cd].av).toBeCloseTo(b.rules.cycleAv / 140, 6);
    // Robin does not enter her own turns during Fever.
    expect(b.defs[0].kit.cannotAct?.(b.ctx, 0)).toBe(true);
  });

  it('晴空樂手 casts 嘰嘰啾啾四重奏 on its turn (150% of its Max HP at Lv6, 20 Energy); the countdown deducts 50% / min 12 氣氛 and ends Fever at 0', () => {
    const b = make();
    const [bessie, jumi, paddy, cd] = [R.bessie, R.jumi, R.paddy, ROBIN_SUMMER_COUNTDOWN_ID].map((k) => ix(b, k));
    enterFeverNow(b);
    expect(st(b).atmo).toBe(12);
    // 貝茜's turn: recital (one attack vs every enemy) and 20 Energy to Robin.
    const mark = b.st.log.length;
    const e0 = b.st.units[0].energy;
    act(b, bessie, { ability: 'recital', targets: [] });
    const hits = hitsSince(b, mark, '嘰嘰啾啾四重奏');
    expect(hits).toHaveLength(2); // one per enemy
    expect(hits[0].data.base).toBeCloseTo(b.st.units[bessie].maxHp * 1.5, 3);
    expect(b.st.units[0].energy - e0).toBeCloseTo(20, 6);
    expect(st(b).atmo).toBe(13); // its attack also gave 1 氣氛
    // The countdown deducts max(12, 50%) = 12 → 1 氣氛 left; Fever continues.
    act(b, cd, { ability: 'tick', targets: [] });
    expect(st(b).atmo).toBe(1);
    expect(st(b).fever).toBe(true);
    expect(b.ctx.status(bessie, 'robinSummer:feverDmg')?.stats?.DMG_P).toBeCloseTo(0.6 + 1 * 0.02, 9);
    // Next tick takes the remaining 1 → Fever ends: every 晴空樂手 disappears, statuses clear, countdown stops.
    b.st.units[0].av = 200;
    act(b, cd, { ability: 'tick', targets: [] });
    expect(st(b).atmo).toBe(0);
    expect(st(b).fever).toBe(false);
    for (const m of [bessie, jumi, paddy]) expect(b.st.units[m].alive).toBe(false);
    expect(b.ctx.status(1, 'robinSummer:field')).toBeUndefined();
    expect(b.ctx.status(0, 'robinSummer:feverDmg')).toBeUndefined();
    expect(b.ctx.status(foe(b), 'robinSummer:feverVuln')).toBeUndefined();
    expect(b.defs[cd].kit.cannotAct?.(b.ctx, cd)).toBe(true);
    expect(b.defs[0].kit.cannotAct?.(b.ctx, 0)).toBe(false);
    // 乘上夏夜晚風: each disappearing 晴空樂手 advanced Robin 50%; the three advances (≈ 137 AV) take her
    // remaining 50 AV (set by the helper) down to 0.
    expect(b.st.units[0].av).toBeCloseTo(0, 3);
  });

  it('Ultimate advances another ally 100%, restores 20% of their max Energy and marks them 特邀嘉賓 (their attacks give 2 more 氣氛)', () => {
    const b = make();
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    const h = 1;
    b.st.units[h].av = 300;
    b.st.units[h].energy = 10;
    const maxE = b.defs[h].maxEnergy;
    b.st.units[0].energy = b.defs[0].maxEnergy;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [h] }], action: () => { throw new Error('x'); } });
    // 100% action advance subtracts one full action bar from the remaining AV.
    expect(b.st.units[h].av).toBeCloseTo(300 - b.rules.cycleAv / (b.ctx.stats(h).SPD ?? 1), 6);
    expect(b.st.units[h].energy).toBeCloseTo(10 + maxE * 0.2, 6); // Ult Lv10: 20%
    expect(b.ctx.status(h, 'robinSummer:guest')?.remaining).toBe(2);
    const atmo0 = st(b).atmo;
    act(b, h, { ability: 'basic', targets: [f] });
    expect(st(b).atmo - atmo0).toBe(3); // 1 + 2 extra from 特邀嘉賓
    expect(b.ctx.status(h, 'robinSummer:guest')?.remaining).toBe(1); // decremented at the holder's turn start, not turn end
    const atmo1 = st(b).atmo;
    act(b, h, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(h, 'robinSummer:guest')).toBeUndefined(); // second turn start: 1 → 0, removed
    expect(st(b).atmo - atmo1).toBe(1); // no more 特邀嘉賓 bonus
    // Only other allies can be chosen.
    const opts = b.defs[0].kit.ultOptions?.(b.ctx, 0) ?? [];
    expect(opts.every((o) => o.targets[0] !== 0)).toBe(true);
  });

  it('【特邀嘉賓】 restriction: the holder cannot advance other allies while the status is held', () => {
    const b = make([robin(), { characterId: '1101', technique: false }, xueyi]);
    const bronya = 1;
    const seele = 2;
    b.ctx.apply(bronya, { id: 'robinSummer:guest', name: '特邀嘉賓', kind: 'buff', turns: 2 }, 0);
    b.st.sp = 3;
    const spd = b.ctx.stats(seele).SPD ?? 1;
    onlyTurn(b, bronya);
    b.st.units[seele].av = 300;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [seele] }) });
    expect(b.st.units[seele].av).toBeCloseTo(300, 6); // Bronya's 100% advance is blocked
    // Once the status is gone, the same Skill advances Seele normally.
    b.ctx.removeStatus(bronya, 'robinSummer:guest');
    b.ctx.touch(bronya);
    onlyTurn(b, bronya);
    b.st.units[seele].av = 300;
    advance(b, { ults: () => [], action: () => ({ ability: 'skill', targets: [seele] }) });
    expect(b.st.units[seele].av).toBeCloseTo(300 - b.rules.cycleAv / spd, 5);
  });

  it('A1 gives the ally that grants 氣氛 an ATK (Max HP share) or CRIT DMG buff; A2 【律動】 restores 3 Energy on the first 氣氛 gain of a turn', () => {
    // 1102 has more ATK than Robin → ATK_C = Robin Max HP × (16% + 氣氛 × 0.4%).
    const b = make();
    act(b, 0, { ability: 'skill', targets: [] });
    act(b, 1, { ability: 'basic', targets: [foe(b)] });
    expect(b.ctx.status(1, 'robinSummer:a1atk')?.stats?.ATK_C).toBeCloseTo(maxHp(b) * (0.16 + 1 * 0.004), 3);
    // Make Robin's ATK higher than the ally's → CRIT DMG branch.
    const c = make();
    c.defs[0].trace = { ...c.defs[0].trace, ATK_P: 5 };
    c.ctx.touch(0);
    act(c, 0, { ability: 'skill', targets: [] });
    act(c, 1, { ability: 'basic', targets: [foe(c)] });
    expect(c.ctx.status(1, 'robinSummer:a1cd')?.stats?.CD).toBeCloseTo(0.4 + 1 * 0.015, 9);
    // A2: an ally heal fills 律動 to 12; the first 氣氛 gain of the next turn consumes 1 for +3 Energy.
    const d = make();
    act(d, 0, { ability: 'skill', targets: [] });
    d.st.units[0].energy = 0;
    d.st.units[0].hp = maxHp(d) * 0.5;
    // The heal refills 律動 to 12; its own support 氣氛 gain is the first of that turn, which immediately
    // consumes one stack for +3 Energy (12 − 1 = 11 left).
    b_heal(d);
    expect(st(d).rhythm).toBe(11);
    expect(d.st.units[0].energy).toBeCloseTo(3, 6);
    // Next turn: the first 氣氛 gain consumes another stack (10 left) and gives another +3 Energy.
    d.st.units[0].energy = 0;
    d.st.turnSeq += 1;
    act(d, 1, { ability: 'basic', targets: [foe(d)] });
    expect(st(d).rhythm).toBe(10);
    expect(d.st.units[0].energy).toBeCloseTo(3, 6);
    function b_heal(x: Battle): void {
      x.ctx.heal(1, 0, {}, 50);
    }
  });

  it('E1 records ally damage for a true-damage bonus on recital; E2 adds RES PEN +18%, 氣氛 cap 70 and +2 on a Skill-first 氣氛 gain; E4 / E6 modify Fever', () => {
    // E1: record = the ally's Basic damage; recital deals record × (11% + 氣氛 × 0.1%) true damage and halves it.
    const e1 = make([robin({ eidolon: 1 }), xueyi]);
    act(e1, 0, { ability: 'skill', targets: [] });
    st(e1).atmo = 11;
    act(e1, 1, { ability: 'basic', targets: [foe(e1)] });
    const recorded = st(e1).record;
    expect(recorded).toBeGreaterThan(0);
    const mark = e1.st.log.length;
    act(e1, ix(e1, R.bessie), { ability: 'recital', targets: [] });
    const tr = hitsSince(e1, mark, '夏日離群飛鳥·真實傷害')[0];
    expect(tr).toBeDefined();
    // The extra hit uses the record as it stood when the cast started (氣氛 12 at that moment).
    expect(tr.data.base).toBeCloseTo(recorded * (0.11 + 12 * 0.001), 3);
    // Afterwards the record (its own recital damage included) is halved: 50% of the old record is still there
    // plus 50% of this recital's own damage.
    expect(st(e1).record).toBeGreaterThan(recorded * 0.5);
    // E2: allies RES PEN +18%, cap 70, and the Skill's first 氣氛 gain of the turn gets +2.
    const e2 = make([robin({ eidolon: 2 }), xueyi]);
    expect(e2.ctx.status(1, 'robinSummer:e2res')?.stats?.RES_PEN).toBeCloseTo(0.18, 9);
    expect(e2.ctx.status(0, 'robinSummer:e2res')?.stats?.RES_PEN).toBeCloseTo(0.18, 9);
    act(e2, 0, { ability: 'skill', targets: [] });
    act(e2, 0, { ability: 'skill', targets: [] });
    expect(st(e2).atmo).toBe(6 + 2); // first gain in that turn was the Skill → +2 extra
    st(e2).atmo = 69;
    act(e2, 1, { ability: 'basic', targets: [foe(e2)] });
    expect(st(e2).atmo).toBe(70); // 69 + 1 capped at 50 + 20
    // E2 also applies when an ally's ability cast is the first 氣氛 gain of the turn: Basic 1 + 2 = 3.
    st(e2).atmo = 0;
    st(e2).atmoTurn = -1;
    act(e2, 1, { ability: 'basic', targets: [foe(e2)] });
    expect(st(e2).atmo).toBe(3);
    // E4: entering Fever adds 12 氣氛 and raises 晴空樂手 SPD by 20% + 氣氛 × 0.5%.
    const e4 = make([robin({ eidolon: 4 }), xueyi]);
    enterFeverNow(e4);
    // 11 + (1 + 2 from E2: the ally's Basic is the first ability of the turn) = 14; E4 then adds 12 → 26.
    expect(st(e4).atmo).toBe(26);
    const bessie = ix(e4, R.bessie);
    const baseSpd = e4.ctx.stats(0).SPD! * 1.8;
    expect(e4.ctx.stats(bessie).SPD).toBeCloseTo(baseSpd * (1 + 0.2 + 26 * 0.005), 6);
    // E6: the first Fever entry restores 140 Energy, the recital deals double damage and the Ultimate stores one cast.
    const e6 = make([robin({ eidolon: 6 }), xueyi]);
    e6.st.units[0].energy = 20;
    enterFeverNow(e6);
    expect(st(e6).e6FeverDone).toBe(true);
    expect(e6.st.units[0].energy).toBeCloseTo(140, 6); // 20 + 140 capped at the 140 max Energy
    const b6 = ix(e6, R.bessie);
    const mark6 = e6.st.log.length;
    act(e6, b6, { ability: 'recital', targets: [] });
    // 憶靈技 Lv7 with E5 (1.65×) and E6 doubles it.
    expect(hitsSince(e6, mark6, '嘰嘰啾啾四重奏')[0].data.base).toBeCloseTo(e6.st.units[b6].maxHp * 1.65 * 2, 3);
    // Stored Ultimate cast during Fever: after spending the full 140 Energy the meter refills once.
    e6.st.units[0].energy = e6.defs[0].maxEnergy;
    advance(e6, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => { throw new Error('x'); } });
    expect(e6.st.units[0].energy).toBeCloseTo(140, 6);
    expect(st(e6).e6Store).toBe(true);
  });

  it('runs a full auto battle without errors', () => {
    const b = make([robin(), xueyi], 1, { startEnergyRatio: 0 });
    const driver = autoDriver();
    for (let n = 0; n < 300 && !b.st.outcome; n++) advance(b, driver);
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
    expect(st(b).fever || st(b).atmo >= 0).toBe(true);
  });

  it('is wired into buildTeamDefs: the three 晴空樂手 and the countdown follow the characters, before the enemies', () => {
    const defs = buildTeamDefs({ team: [robin(), xueyi], enemies: [enemy()] });
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1512', 'char:1102', R.bessie, R.jumi, R.paddy, ROBIN_SUMMER_COUNTDOWN_ID, 'enemykit:501211002']);
    expect(defs[0].maxEnergy).toBe(140);
  });
});
