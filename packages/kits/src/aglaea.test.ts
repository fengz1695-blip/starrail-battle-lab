import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type ActionCommand, type Battle } from '../../engine/src/index.ts';
import { buildTeamDefs, createSimulation, type SimConfig } from './index.ts';
import { AGLAEA_COUNTDOWN_ID, AGLAEA_MEMO_KIT_ID } from './aglaea.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (team: SimConfig['team'], enemies: SimConfig['enemies'] = [enemy()], opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies }, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...opts });
const aglaea = (over: Record<string, unknown> = {}) => ({ characterId: '1402', technique: false, ...over });

/** Unit order from `buildTeamDefs`: Aglaea, 衣匠, her countdown, then the enemies. */
const memo = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === AGLAEA_MEMO_KIT_ID);
const countdown = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === AGLAEA_COUNTDOWN_ID);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
type AglaeaState = { supreme: boolean; mark: number; stacks: number; e2: number };
const st = (b: Battle): AglaeaState => b.st.units[0].mods[0] as AglaeaState;
const MARK = 'aglaea:mark';

/** Put `unit` next on the action bar (everyone else 50 AV away) and run its turn with `cmd`. */
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function ultNow(b: Battle): void {
  b.st.units[0].energy = b.defs[0].maxEnergy;
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => { throw new Error('no turn expected'); } });
}
type HitLog = { kind: string; text: string; data: { name?: string; base?: number; dmgBoost?: number } };
/** Hit log lines since `mark` whose damage instance is named exactly `name`. */
const hitsSince = (b: Battle, mark: number, name: string): HitLog[] => b.st.log.slice(mark).filter((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === name) as HitLog[];

describe('Aglaea (1402) and the memosprite 衣匠', () => {
  it('Skill summons 衣匠 (35% of Aglaea SPD, Talent HP), advances both 100%, and 衣匠 casts 刺紋之陷 for 10 Energy', () => {
    const b = make([aglaea()]);
    const m = memo(b);
    expect(b.st.units[m].deployed).toBe(false);
    const spdA = b.ctx.stats(0).SPD!;
    const maxHpA = b.st.units[0].maxHp;
    const e0 = b.st.units[0].energy;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[m].deployed).toBe(true);
    // Talent Lv10: initial SPD = 35% of Aglaea's SPD; Max HP = 66% of her Max HP + 720.
    expect(b.ctx.stats(m).SPD).toBeCloseTo(spdA * 0.35, 6);
    expect(b.st.units[m].maxHp).toBeCloseTo(maxHpA * 0.66 + 720, 3);
    // Skill: 20 Energy, −1 SP, and Aglaea acts immediately; 飛馳之夏 advances 衣匠 100%.
    expect(b.st.units[0].energy - e0).toBeCloseTo(20, 6);
    expect(b.st.sp).toBe(2);
    expect(b.st.units[0].av).toBeCloseTo(0, 6);
    expect(b.st.units[m].av).toBeCloseTo(0, 6);
    // 衣匠's turn: 刺紋之陷 (110% of its own ATK at 憶靈技 Lv6) and 10 Energy to its memomaster.
    const atkM = b.ctx.stats(m).ATK!;
    const e1 = b.st.units[0].energy;
    const mark = b.st.log.length;
    act(b, m, { ability: 'snare', targets: [] });
    const snare = hitsSince(b, mark, '刺紋之陷');
    expect(snare).toHaveLength(1);
    expect(snare[0].data.base).toBeCloseTo(atkM * 1.1, 3);
    expect(b.st.units[0].energy - e1).toBeCloseTo(10, 6);
  });

  it('attacks mark the latest target with 【間隙織線】 while 衣匠 is on the field and deal the Talent Additional DMG once per attack (+10 Energy)', () => {
    const b = make([aglaea()], [enemy(), enemy()]);
    const f0 = foe(b);
    const f1 = f0 + 1;
    const atkA = b.ctx.stats(0).ATK!;
    // Without 衣匠 on the field, the Basic neither marks the target nor procs the Talent Additional DMG.
    act(b, 0, { ability: 'basic', targets: [f0] });
    expect(b.ctx.status(f0, MARK)).toBeUndefined();
    expect(hitsSince(b, 0, '金玫之指·附加')).toHaveLength(0);
    // Summon 衣匠; the next Basic marks the target.
    act(b, 0, { ability: 'skill', targets: [] });
    const e0 = b.st.units[0].energy;
    act(b, 0, { ability: 'basic', targets: [f0] });
    expect(b.ctx.status(f0, MARK)).toBeDefined();
    expect(b.ctx.status(f0, MARK)?.stats).toBeUndefined();
    const procs = hitsSince(b, 0, '金玫之指·附加');
    expect(procs).toHaveLength(1);
    expect(procs[0].data.base).toBeCloseTo(atkA * 0.3, 3); // Talent Lv10: 30% ATK
    // Basic 20 + the Talent proc 10.
    expect(b.st.units[0].energy - e0).toBeCloseTo(30, 6);
    // A different target takes over the mark.
    act(b, 0, { ability: 'basic', targets: [f1] });
    expect(b.ctx.status(f0, MARK)).toBeUndefined();
    expect(b.ctx.status(f1, MARK)).toBeDefined();
    expect(st(b).mark).toBe(f1);
    expect(hitsSince(b, 0, '金玫之指·附加')).toHaveLength(2);
    // An attack on another enemy moves the mark to that enemy first, so it procs as well.
    act(b, 0, { ability: 'basic', targets: [f0] });
    expect(st(b).mark).toBe(f0);
    expect(hitsSince(b, 0, '金玫之指·附加')).toHaveLength(3);
  });

  it('E3 raises Basic (not the Talent); E5 raises the Talent and Ultimate (Basic stays at its E3 level)', () => {
    const e3 = make([aglaea({ eidolon: 3 })]);
    const f3 = foe(e3);
    act(e3, 0, { ability: 'skill', targets: [] });
    const atk3 = e3.ctx.stats(0).ATK!;
    const mark3 = e3.st.log.length;
    act(e3, 0, { ability: 'basic', targets: [f3] });
    expect(hitsSince(e3, mark3, '刺紋之蜜')[0].data.base).toBeCloseTo(atk3 * 1.1, 3); // Basic Lv7 (E3 +1)
    expect(hitsSince(e3, mark3, '金玫之指·附加')[0].data.base).toBeCloseTo(atk3 * 0.3, 3); // Talent still Lv10

    const e5 = make([aglaea({ eidolon: 5 })]);
    const f5 = foe(e5);
    act(e5, 0, { ability: 'skill', targets: [] });
    const atk5 = e5.ctx.stats(0).ATK!;
    const mark5 = e5.st.log.length;
    act(e5, 0, { ability: 'basic', targets: [f5] });
    expect(hitsSince(e5, mark5, '刺紋之蜜')[0].data.base).toBeCloseTo(atk5 * 1.1, 3); // Basic Lv7 (E3, not E5 +1)
    expect(hitsSince(e5, mark5, '金玫之指·附加')[0].data.base).toBeCloseTo(atk5 * 0.336, 3); // Talent Lv12 (E5 +2)
  });

  it('衣匠 hits the marked enemy first and gains a flat-SPD stack (E4: Aglaea attacks also stack, cap 7)', () => {
    const b = make([aglaea()]);
    const m = memo(b);
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    const spd0 = b.ctx.stats(m).SPD!;
    act(b, 0, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(f, MARK)).toBeDefined();
    expect(st(b).stacks).toBe(0);
    act(b, m, { ability: 'snare', targets: [] });
    expect(st(b).stacks).toBe(1);
    expect(b.ctx.stats(m).SPD).toBeCloseTo(spd0 + 55, 6); // 憶靈天賦 Lv6
    act(b, m, { ability: 'snare', targets: [] });
    expect(b.ctx.stats(m).SPD).toBeCloseTo(spd0 + 110, 6);

    const e4 = make([aglaea({ eidolon: 4 })]);
    const m4 = memo(e4);
    const f4 = foe(e4);
    act(e4, 0, { ability: 'skill', targets: [] });
    const s4 = e4.ctx.stats(m4).SPD!;
    act(e4, 0, { ability: 'basic', targets: [f4] });
    expect(st(e4).stacks).toBe(1);
    st(e4).stacks = 6;
    e4.ctx.touch(m4);
    act(e4, 0, { ability: 'basic', targets: [f4] });
    expect(st(e4).stacks).toBe(7);
    expect(e4.ctx.stats(m4).SPD).toBeCloseTo(s4 + 7 * 57.2, 6); // 憶靈天賦 Lv7 with E3
    act(e4, m4, { ability: 'snare', targets: [] });
    expect(st(e4).stacks).toBe(7); // capped
  });

  it('Ultimate enters 【至高之姿】: stacks as SPD%, joint attack 孤鋒千吻, Skill locked, 100-SPD countdown, A2 flat ATK', () => {
    const b = make([aglaea()], [enemy(), enemy()]);
    const m = memo(b);
    const c = countdown(b);
    const f0 = foe(b);
    ultNow(b);
    expect(b.st.units[m].deployed).toBe(true);
    expect(st(b).supreme).toBe(true);
    expect(b.ctx.status(0, 'aglaea:supreme')?.stats?.SPD_P).toBeCloseTo(0, 9); // no stacks yet
    expect(b.st.units[c].av).toBeCloseTo(b.rules.cycleAv / 100, 6);
    expect(b.st.units[0].av).toBeCloseTo(0, 6); // 阿格萊雅使自身立即行動
    const abilities = (b.defs[0].kit.options?.(b.ctx, 0) ?? []).map((o) => o.ability);
    expect(abilities).toContain('basicEnh');
    expect(abilities).not.toContain('skill');
    // The first joint attack marks the target and 衣匠's share of it hits the marked enemy → its first SPD stack.
    act(b, 0, { ability: 'basicEnh', targets: [f0] });
    expect(st(b).stacks).toBe(1);
    expect(b.ctx.status(0, 'aglaea:supreme')?.stats?.SPD_P).toBeCloseTo(0.15, 9);
    // 衣匠's own turn adds a second stack → 30% SPD at Ultimate Lv10, and A2: flat ATK = Aglaea SPD × 720% + 衣匠 SPD × 360%.
    act(b, m, { ability: 'snare', targets: [] });
    expect(st(b).stacks).toBe(2);
    expect(b.ctx.status(0, 'aglaea:supreme')?.stats?.SPD_P).toBeCloseTo(0.3, 9);
    const a2 = b.ctx.status(0, 'aglaea:a2')?.stats?.ATK_C ?? 0;
    expect(a2).toBeCloseTo(b.ctx.stats(0).SPD! * 7.2 + b.ctx.stats(m).SPD! * 3.6, 0);
    expect(b.ctx.status(m, 'aglaea:a2')?.stats?.ATK_C).toBeCloseTo(a2, 6);
    // Joint attack: four hits (200% / 90% at Lv6 for each attacker) plus one Talent proc.
    const atkA = b.ctx.stats(0).ATK!;
    const atkM = b.ctx.stats(m).ATK!;
    const mark = b.st.log.length;
    act(b, 0, { ability: 'basicEnh', targets: [f0] });
    const main = hitsSince(b, mark, '孤鋒千吻·阿格萊雅');
    const mainM = hitsSince(b, mark, '孤鋒千吻·衣匠');
    const adj = hitsSince(b, mark, '孤鋒千吻·相鄰·阿格萊雅');
    const adjM = hitsSince(b, mark, '孤鋒千吻·相鄰·衣匠');
    expect([main, mainM, adj, adjM].map((h) => h.length)).toEqual([1, 1, 1, 1]);
    expect(main[0].data.base).toBeCloseTo(atkA * 2, 3);
    expect(mainM[0].data.base).toBeCloseTo(atkM * 2, 3);
    // 衣匠's share of the main hit landed on the marked enemy: the SPD stack it gained raises A2's flat ATK,
    // so the adjacent parts (which come after) scale from the updated ATK.
    expect(st(b).stacks).toBe(3);
    expect(adj[0].data.base).toBeCloseTo(b.ctx.stats(0).ATK! * 0.9, 3);
    expect(adjM[0].data.base).toBeCloseTo(b.ctx.stats(m).ATK! * 0.9, 3);
    expect(hitsSince(b, mark, '金玫之指·附加')).toHaveLength(1);
    expect(b.ctx.status(f0, MARK)).toBeDefined();
    // The joint attack restores no Skill Point.
    expect(b.st.sp).toBe(3);
  });

  it('the countdown makes 衣匠 self-destruct (至高之姿 ends, +20 Energy, A4 keeps 1 stack) and a new Ultimate resets it', () => {
    const b = make([aglaea()]);
    const m = memo(b);
    const c = countdown(b);
    ultNow(b);
    st(b).stacks = 3;
    b.ctx.touch(m);
    expect(b.ctx.status(0, 'aglaea:supreme')).toBeDefined();
    const e0 = b.st.units[0].energy;
    act(b, c, { ability: 'expire', targets: [] });
    expect(b.st.units[m].alive).toBe(false);
    expect(st(b).supreme).toBe(false);
    expect(b.ctx.status(0, 'aglaea:supreme')).toBeUndefined();
    expect(b.ctx.status(0, 'aglaea:a2')).toBeUndefined();
    expect(b.st.units[0].energy - e0).toBeCloseTo(20, 6); // 枯草之盈
    expect(st(b).stacks).toBe(1); // A4 織運之竭 (bonus ability, independent of eidolons)
    expect(b.st.units[c].av).toBe(Number.POSITIVE_INFINITY);
    // The Skill brings 衣匠 back with the kept stack.
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[m].alive).toBe(true);
    expect(b.ctx.stats(m).SPD).toBeCloseTo(b.ctx.stats(0).SPD! * 0.35 + 55, 6); // 憶靈天賦 Lv6
    // Casting the Ultimate again while the countdown is running resets it.
    ultNow(b);
    b.st.units[c].av = 37;
    ultNow(b);
    expect(b.st.units[c].av).toBeCloseTo(b.rules.cycleAv / 100, 6);
  });

  it('A6 starts at 50% Energy; the technique summons 衣匠, restores 30 Energy, attacks all enemies and marks one', () => {
    const plain = make([aglaea()]);
    expect(plain.st.units[0].energy).toBeCloseTo(plain.defs[0].maxEnergy * 0.5, 6);
    const b = make([aglaea({ technique: true })], [enemy(), enemy()], { techniques: true });
    const m = memo(b);
    expect(b.st.units[m].deployed).toBe(true);
    expect(b.st.units[0].energy).toBeCloseTo(b.defs[0].maxEnergy * 0.5 + 30, 6);
    const tech = hitsSince(b, 0, '披星百裂');
    expect(tech).toHaveLength(2);
    expect(tech[0].data.base).toBeCloseTo(b.ctx.stats(0).ATK! * 1, 3);
    const marked = [foe(b), foe(b) + 1].filter((t) => b.ctx.status(t, MARK) !== undefined);
    expect(marked).toHaveLength(1);
    expect(st(b).mark).toBe(marked[0]);
  });

  it('E1 vulnerability / Energy, E2 DEF-ignore stacks that other units reset, E6 RES PEN and joint-attack DMG tiers', () => {
    // E1: the marked enemy takes 15% more DMG and attacks on it restore 20 Energy.
    const e1 = make([aglaea({ eidolon: 1 })]);
    const f1 = foe(e1);
    act(e1, 0, { ability: 'skill', targets: [] }); // 衣匠 on the field so the Basic applies the mark
    const before = e1.st.units[0].energy;
    act(e1, 0, { ability: 'basic', targets: [f1] });
    expect(e1.ctx.status(f1, MARK)?.stats?.VULN).toBeCloseTo(0.15, 9);
    expect(e1.st.units[0].energy - before).toBeCloseTo(50, 6); // Basic 20 + Talent 10 + E1 20
    // E2: +1 stack at Aglaea's turn start, lost when another unit acts on its own turn.
    expect(st(e1).e2).toBe(0);
    const e2 = make([aglaea({ eidolon: 2 })]);
    const f2 = foe(e2);
    act(e2, 0, { ability: 'basic', targets: [f2] });
    expect(st(e2).e2).toBe(1);
    onlyTurn(e2, f2);
    advance(e2, autoDriver());
    expect(st(e2).e2).toBe(0);
    // E6: 20% Lightning RES PEN on both during 至高之姿; joint hits gain DMG from the attacker's own SPD tier.
    const e6 = make([aglaea({ eidolon: 6 })]);
    // 250 flat SPD: Aglaea lands above the 320 tier, 衣匠 (35% of her SPD) stays below 160.
    e6.defs[0].trace = { ...e6.defs[0].trace, SPD_F: 250 };
    e6.ctx.touch(0);
    const m6 = memo(e6);
    const f6 = foe(e6);
    ultNow(e6);
    expect(e6.ctx.status(0, 'aglaea:supreme')?.stats?.Lightning_RES_PEN).toBeCloseTo(0.2, 9);
    expect(e6.ctx.status(m6, 'aglaea:memoE6')?.stats?.Lightning_RES_PEN).toBeCloseTo(0.2, 9);
    expect(e6.ctx.stats(0).SPD!).toBeGreaterThan(320);
    const mark = e6.st.log.length;
    act(e6, 0, { ability: 'basicEnh', targets: [f6] });
    const mine = hitsSince(e6, mark, '孤鋒千吻·阿格萊雅')[0].data.dmgBoost ?? 0;
    const theirs = hitsSince(e6, mark, '孤鋒千吻·衣匠')[0].data.dmgBoost ?? 0;
    // Both carry the 22.4% Lightning DMG trace; the E6 tier adds 60% for Aglaea and nothing for 衣匠.
    expect(mine - theirs).toBeCloseTo(0.6, 9);
  });

  it('runs a full auto battle without errors and deals damage through both Aglaea and 衣匠', () => {
    const b = make([aglaea()], [enemy()]);
    const f = foe(b);
    const m = memo(b);
    const driver = autoDriver();
    for (let n = 0; n < 120 && !b.st.outcome; n++) advance(b, driver);
    expect(b.st.units[f].hp).toBeLessThan(b.st.units[f].maxHp);
    expect(b.st.units[m].damageDealt).toBeGreaterThan(0);
    expect(b.st.units[0].damageDealt).toBeGreaterThan(0);
    expect(Number.isFinite(b.st.totalAv)).toBe(true);
  });

  it('is wired into buildTeamDefs: 衣匠 and the countdown are appended after the characters, before the enemies', () => {
    const defs = buildTeamDefs({ team: [aglaea(), { characterId: '1208', technique: false }], enemies: [enemy()] });
    // Characters come first, then the summons, then the enemies.
    expect(defs.map((d) => d.kit.id)).toEqual(['char:1402', 'char:1208', 'aglaea-garmentmaker', 'aglaea-countdown', 'enemykit:501211002']);
  });
});
