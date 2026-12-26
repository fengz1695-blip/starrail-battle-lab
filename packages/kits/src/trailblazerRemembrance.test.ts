import { beforeAll, describe, expect, it } from 'vitest';
import { advance, createBattle, type ActionCommand, type Battle, type BattleOptions, type StatKey, type UnitDef } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { KIT_BUILDERS } from './registry.ts';
import { SIM_RULES, buildTeamDefs, type SimConfig } from './index.ts';
import { MIMI_KIT_ID, mimiMemospriteDef, trailblazerRemembranceKit } from './trailblazerRemembrance.ts';

const enemy = (over: Record<string, unknown> = {}) => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const isTb = (id: string): boolean => id === '8007' || id === '8008';

/**
 * `buildTeamDefs` does not append the memosprite yet (see the integration notes at the top of the kit file), so
 * the tests insert 迷迷 after the allied characters / other summons and before the enemies.
 */
function make(team: SimConfig['team'], enemies: SimConfig['enemies'] = [enemy()], opts: BattleOptions & { extra?: UnitDef[] } = {}): Battle {
  const { extra = [], ...battleOpts } = opts;
  const defs = buildTeamDefs({ team, enemies });
  const firstEnemy = defs.findIndex((d) => d.side === 'enemy');
  const memos: UnitDef[] = [];
  team.forEach((cfg, i) => {
    if (isTb(cfg.characterId)) memos.push(mimiMemospriteDef(i, 80, getCharacter(cfg.characterId)!));
  });
  defs.splice(firstEnemy, 0, ...memos, ...extra);
  return createBattle(defs, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, startSp: 3, startEnergyRatio: 0, ...battleOpts }, SIM_RULES);
}

const memo = (b: Battle): number => b.defs.findIndex((d) => d.kit.id === MIMI_KIT_ID);
const foe = (b: Battle): number => b.defs.findIndex((d) => d.side === 'enemy');
const st = (b: Battle): { energyPool: number; charge: number; epic: number; e2Ready: boolean } => b.st.units[0].mods[0] as never;
const charge = (b: Battle): number => st(b).charge;
const stat = (b: Battle, i: number, key: StatKey): number => b.ctx.stats(i)[key] ?? 0;
const CHEER = 'tb:rem:cheer';
const CHEER_LINK = 'tb:rem:cheerLink';

/** Put `unit` next on the action bar (everyone else 50 AV away) and run its turn with `cmd`. */
function act(b: Battle, unit: number, cmd: ActionCommand): void {
  onlyTurn(b, unit);
  advance(b, { ults: () => [], action: () => cmd });
}
function onlyTurn(b: Battle, unit: number): void {
  for (let i = 0; i < b.defs.length; i++) b.st.units[i].av = i === unit ? 0 : 50;
}
function ultNow(b: Battle, targets: number[]): void {
  advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets }], action: () => { throw new Error('no turn expected'); } });
}
/** Give an enemy an extra Weakness. Replaces the def instead of pushing into the cached weakness list, which every enemy built from the same id shares. */
function addWeakness(b: Battle, f: number, element: UnitDef['element']): void {
  b.defs[f].enemy = { ...b.defs[f].enemy!, weaknesses: [...b.defs[f].enemy!.weaknesses, element] };
}
/** Damage a probe hit from `src` deals to `target`, and the HP the target lost in total (procs included). */
function probe(b: Battle, src: number, target: number): { damage: number; lost: number } {
  const hp0 = b.st.units[target].hp;
  const [r] = b.ctx.hit(src, target, { element: b.defs[src].element, kind: 'skill', scaling: { ATK: 1 }, name: 'probe' });
  return { damage: r.damage, lost: hp0 - b.st.units[target].hp };
}

describe('Trailblazer • Remembrance (8007 / 8008)', () => {
  beforeAll(() => {
    KIT_BUILDERS['8007'] = trailblazerRemembranceKit;
    KIT_BUILDERS['8008'] = trailblazerRemembranceKit;
  });

  it.each(['8007', '8008'])('(%s) Talent: 迷迷 starts off the field with 130 SPD and Max HP = Trailblazer Max HP × 80% + 640, inheriting ATK / DEF; every 10 team Energy = 1% Charge', (id) => {
    const b = make([{ characterId: id, technique: false }]);
    const m = memo(b);
    expect(m).toBeGreaterThan(0);
    expect(b.st.units[m].deployed).toBe(false);
    expect(b.ctx.alive(m)).toBe(false);
    expect(stat(b, m, 'SPD')).toBe(130);
    expect(stat(b, m, 'HP')).toBeCloseTo(stat(b, 0, 'HP') * 0.8 + 640, 6);
    expect(stat(b, m, 'ATK')).toBeCloseTo(stat(b, 0, 'ATK'), 6);
    expect(stat(b, m, 'DEF')).toBeCloseTo(stat(b, 0, 'DEF'), 6);
    expect(stat(b, m, 'CD')).toBeCloseTo(stat(b, 0, 'CD'), 6);
    // Talent Lv1 row: 50% + 400.
    const low = make([{ characterId: id, technique: false, skillLevels: { talent: 1 } }]);
    expect(stat(low, memo(low), 'HP')).toBeCloseTo(stat(low, 0, 'HP') * 0.5 + 400, 6);
    // The Skill summons it: 50% (迷迷，加油！) + 40% (A2, first summon) + 3% from the Skill's own 30 Energy.
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.ctx.alive(m)).toBe(true);
    expect(b.st.units[m].hp).toBeCloseTo(stat(b, 0, 'HP') * 0.8 + 640, 6);
    expect(charge(b)).toBe(93);
    // +1% per 10 Energy restored by any ally, Trailblazer included; Energy lost at the cap does not count.
    b.ctx.restoreEnergy(0, 25, 'test');
    expect(charge(b)).toBe(95);
    b.ctx.restoreEnergy(0, 5, 'test');
    expect(charge(b)).toBe(96);
    b.st.units[0].energy = 155;
    b.ctx.restoreEnergy(0, 10, 'test');
    expect(charge(b)).toBe(96);
    b.ctx.restoreEnergy(0, 10, 'test');
    expect(charge(b)).toBe(96);
  });

  it('Skill while 迷迷 is on the field: heal 60% of its Max HP (Lv10), +10% Charge, dispel its control; a re-summoned 迷迷 starts at 50% and its disappearance advances Trailblazer 25%', () => {
    const b = make([{ characterId: '8007', technique: false }]);
    const m = memo(b);
    act(b, 0, { ability: 'skill', targets: [] });
    b.st.units[m].hp = b.st.units[m].maxHp * 0.2;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.st.units[m].hp).toBeCloseTo(b.st.units[m].maxHp * 0.8, 6);
    expect(charge(b)).toBe(100); // 93 + 10, capped
    expect(b.st.units[m].extraNext).toBe(true); // 100% Charge: 迷迷 acts immediately
    // Crowd control on 迷迷 is dispelled by the "summon" keyword.
    b.ctx.apply(m, { id: 'test:freeze', name: '測試凍結', kind: 'control', control: 'frozen', turns: 2 }, foe(b));
    b.st.sp = 3;
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.ctx.status(m, 'test:freeze')).toBeUndefined();
    // Dismissal: 25% action advance for Trailblazer (遺憾……不留); the next summon grants only 50%.
    b.st.units[0].av = 80;
    b.ctx.dismissMemosprite(m);
    expect(b.ctx.alive(m)).toBe(false);
    expect(charge(b)).toBe(0);
    expect(b.st.units[0].av).toBeCloseTo(80 - (10000 / stat(b, 0, 'SPD')) * 0.25, 6);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.ctx.alive(m)).toBe(true);
    expect(charge(b)).toBe(53);
  });

  it("Ultimate: summons 迷迷, grants 40% Charge, then 迷迷 hits every enemy for 240% of ITS ATK (Lv10; Ult DMG, 20 toughness); +1 【史詩】", () => {
    const b = make([{ characterId: '8007', technique: false }], [enemy(), enemy()]);
    const m = memo(b);
    const foes = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    for (const f of foes) addWeakness(b, f, 'Ice');
    const tough = foes.map((f) => b.st.units[f].toughness);
    b.st.units[0].energy = 160;
    ultNow(b, foes);
    expect(b.ctx.alive(m)).toBe(true);
    expect(charge(b)).toBe(100); // 50 + 40 (first summon) + 40, capped
    expect(b.st.units[m].extraNext).toBe(true);
    expect(b.st.units[m].av).toBe(0);
    expect(st(b).epic).toBe(1);
    const atk = stat(b, m, 'ATK');
    const hits = b.st.log.filter((l) => l.kind === 'hit' && l.unit === m);
    expect(hits).toHaveLength(2);
    for (const l of hits) {
      const data = l.data as { kind: string; base: number; name: string } | undefined;
      expect(data?.kind).toBe('ult');
      expect(data?.name).toBe('一起上吧，迷迷！');
      expect(data?.base).toBeCloseTo(atk * 2.4, 6);
    }
    foes.forEach((f, i) => expect(b.st.units[f].toughness).toBeCloseTo(tough[i] - 20, 6));
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);
  });

  it('A2 追念之權杖: 30% action advance at battle start; the technique delays every enemy 50% and hits 100% ATK; first summon 90% vs re-summon 50%', () => {
    const b = make([{ characterId: '8007', technique: true }]);
    const spd = stat(b, 0, 'SPD');
    expect(b.st.units[0].av).toBeCloseTo((10000 / spd) * 0.7, 6);
    const f = foe(b);
    expect(b.st.units[f].av).toBeCloseTo((10000 / stat(b, f, 'SPD')) * 1.5, 6);
    const hp0 = b.st.units[f].maxHp;
    const tech = b.st.log.find((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '記憶如往日重現');
    expect(tech).toBeDefined();
    expect((tech!.data as { base: number }).base).toBeCloseTo(stat(b, 0, 'ATK'), 6); // 100% ATK
    expect(hp0 - b.st.units[f].hp).toBeCloseTo((tech!.data as { damage: number }).damage, 6);
    const m = memo(b);
    b.ctx.summonMemosprite(m);
    expect(charge(b)).toBe(90);
    b.ctx.dismissMemosprite(m);
    b.ctx.summonMemosprite(m);
    expect(charge(b)).toBe(50);
  });

  it('【史詩】 turns the Basic ATK into 明天，一同寫下！: cleanses 迷迷, joint attack (Trailblazer 120% ATK + 迷迷 120% ATK), then +10% Charge', () => {
    const b = make([{ characterId: '8007', technique: false }]);
    const m = memo(b);
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability).sort()).toEqual(['basic', 'skill']);
    b.st.units[0].energy = 160;
    ultNow(b, [f]);
    expect(st(b).epic).toBe(1);
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability).sort()).toEqual(['basicEnh', 'skill']);
    b.ctx.apply(m, { id: 'test:stun', name: '測試暈眩', kind: 'control', control: 'stun', turns: 2 }, f);
    st(b).charge = 40;
    const logStart = b.st.log.length;
    act(b, 0, { ability: 'basicEnh', targets: [f] });
    expect(b.ctx.status(m, 'test:stun')).toBeUndefined();
    expect(st(b).epic).toBe(0);
    const part = (unit: number, name: string) => b.st.log.slice(logStart).find((l) => l.kind === 'hit' && l.unit === unit && (l.data as { name?: string } | undefined)?.name === name);
    const tbPart = part(0, '明天，一同寫下！');
    const memPart = part(m, '明天，一同寫下！·迷迷');
    expect(tbPart).toBeDefined();
    expect(memPart).toBeDefined();
    expect((tbPart!.data as { base: number }).base).toBeCloseTo(stat(b, 0, 'ATK') * 1.2, 6);
    expect((memPart!.data as { base: number }).base).toBeCloseTo(stat(b, m, 'ATK') * 1.2, 6);
    expect(charge(b)).toBe(52); // 40 + 10 + 2 (Basic ATK Energy 20)
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability).sort()).toEqual(['basic', 'skill']);
    // Without 迷迷 on the field the enhanced Basic is not available.
    st(b).epic = 2;
    b.ctx.dismissMemosprite(m);
    expect(b.defs[0].kit.options!(b.ctx, 0).map((o) => o.ability)).not.toContain('basicEnh');
  });

  it('Memosprite talent 夥伴！一起！: all allies gain CRIT DMG = 12% of 迷迷’s CRIT DMG + 24% while it is on the field; 壞人！麻煩！ bounces 4× (36% ATK, 5 toughness) + AoE (90% ATK, 10 toughness), +5% Charge and 10 Energy for Trailblazer', () => {
    const b = make([{ characterId: '8007', technique: false }, { characterId: '1002', technique: false }]);
    const m = memo(b);
    const f = foe(b);
    addWeakness(b, f, 'Ice');
    const cd0 = stat(b, 0, 'CD');
    const cd1 = stat(b, 1, 'CD');
    act(b, 0, { ability: 'skill', targets: [] });
    const aura = cd0 * 0.12 + 0.24;
    expect(stat(b, 0, 'CD')).toBeCloseTo(cd0 + aura, 9);
    expect(stat(b, 1, 'CD')).toBeCloseTo(cd1 + aura, 9);
    expect(stat(b, m, 'CD')).toBeCloseTo(cd0 + aura, 9);
    st(b).charge = 10;
    const e0 = b.st.units[0].energy;
    const logStart = b.st.log.length;
    act(b, m, { ability: 'baddies', targets: [] });
    const hits = b.st.log.slice(logStart).filter((l) => l.kind === 'hit' && l.unit === m && (l.data as { name?: string } | undefined)?.name === '壞人！麻煩！');
    expect(hits).toHaveLength(5); // 4 bounces + 1 AoE on a single enemy
    const atk = stat(b, m, 'ATK');
    const bases = hits.map((l) => (l.data as { base: number }).base / atk);
    expect(bases.slice(0, 4).every((x) => Math.abs(x - 0.36) < 1e-9)).toBe(true);
    expect(bases[4]).toBeCloseTo(0.9, 9);
    expect(charge(b)).toBe(16); // 10 + 5 (A4) + 1 (10 Energy)
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 10, 6);
    // 4 × 5 + 10 = 30 toughness on the 30-toughness Ice-weak enemy: broken by the AoE hit, break damage from 迷迷.
    expect(b.st.units[f].broken).toBe(true);
    expect(hits.slice(0, 4).every((l) => (l.data as { broke: boolean }).broke === false)).toBe(true);
    expect((hits[4].data as { broke: boolean }).broke).toBe(true);
    expect(b.st.log.slice(logStart).some((l) => l.kind === 'hit' && l.unit === m && (l.data as { kind?: string } | undefined)?.kind === 'break')).toBe(true);
    // Gone with 迷迷.
    b.ctx.dismissMemosprite(m);
    expect(stat(b, 0, 'CD')).toBeCloseTo(cd0, 9);
    expect(stat(b, 1, 'CD')).toBeCloseTo(cd1, 9);
  });

  it('我會！幫你！ at 100% Charge: advances an ally 100% and grants 【迷迷的聲援】 for 3 turns; each damage instance adds true damage (28% + A6 2% per 10 Max Energy over 100)', () => {
    const b = make([{ characterId: '8007', technique: false }, { characterId: '1102', technique: false }]);
    const m = memo(b);
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    st(b).charge = 100;
    onlyTurn(b, m);
    advance(b, { ults: () => [], action: (_b, unit) => { expect(unit).toBe(m); return { ability: 'help', targets: [1] }; } });
    expect(b.ctx.status(1, CHEER)?.remaining).toBe(3);
    expect(b.st.units[1].av).toBe(0);
    expect(charge(b)).toBe(1); // spent, then +1% from the 10 Energy the memosprite skill restored
    expect(b.st.log.some((l) => l.kind === 'energy' && l.text.includes('憶靈技·我會！幫你！'))).toBe(true);
    // 希兒 (120 Max Energy): 28% + 2 × 2% = 32% of every damage instance, dealt by her.
    const logStart = b.st.log.length;
    const p = probe(b, 1, f);
    expect(p.lost / p.damage).toBeCloseTo(1.32, 6);
    const proc = b.st.log.slice(logStart).find((l) => l.kind === 'hit' && (l.data as { name?: string } | undefined)?.name === '迷迷的聲援');
    expect(proc?.unit).toBe(1);
    expect((proc!.data as { kind: string }).kind).toBe('additional');
    // Trailblazer does not hold it: no extra on his own hits.
    const q = probe(b, 0, f);
    expect(q.lost / q.damage).toBeCloseTo(1, 6);
    // Expiry after three turns of the holder.
    for (let i = 0; i < 3; i++) act(b, 1, { ability: 'basic', targets: [f] });
    expect(b.ctx.status(1, CHEER)).toBeUndefined();
  });

  it('E1 現在的記敘者: CRIT Rate +10% for the holder and its 聲援 also covers 迷迷 (non-stacking); E6 神啟的轉呈者: the Ultimate always crits', () => {
    const b = make([{ characterId: '8008', technique: false, eidolon: 6 }], [enemy()], { critMode: 'roll' });
    const m = memo(b);
    const f = foe(b);
    act(b, 0, { ability: 'skill', targets: [] });
    const cr0 = stat(b, 0, 'CR');
    st(b).charge = 100;
    onlyTurn(b, m);
    advance(b, { ults: () => [], action: () => ({ ability: 'help', targets: [0] }) });
    expect(stat(b, 0, 'CR')).toBeCloseTo(cr0 + 0.1, 9);
    expect(stat(b, m, 'CR')).toBeCloseTo(cr0 + 0.1, 9);
    expect(b.ctx.status(m, CHEER_LINK)?.stats?.CR).toBeCloseTo(0.1, 9);
    expect(charge(b)).toBe(1);
    // 迷迷's own damage now procs 聲援 with Trailblazer's multiplier: 30% (E5 → 憶靈技 Lv7) + 6 × 2% (160 Max Energy) = 42%.
    const p = probe(b, m, f);
    expect(p.lost / p.damage).toBeCloseTo(1.42, 6);
    // The link follows the holder's status.
    b.ctx.removeStatus(0, CHEER);
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    expect(b.ctx.status(m, CHEER_LINK)).toBeUndefined();
    const q = probe(b, m, f);
    expect(q.lost / q.damage).toBeCloseTo(1, 6);
    // E6: the Ultimate's hits crit with rolled crits and 5% CRIT Rate.
    st(b).charge = 10;
    b.st.units[0].energy = 160;
    expect(stat(b, m, 'CR')).toBeLessThan(0.5);
    const logStart = b.st.log.length;
    ultNow(b, [f]);
    const ultHits = b.st.log.slice(logStart).filter((l) => l.kind === 'hit' && l.unit === m);
    expect(ultHits.length).toBeGreaterThan(0);
    expect(ultHits.every((l) => (l.data as { crit: boolean }).crit === true)).toBe(true);
  });

  it('E2 過往的拾遺者: another allied memosprite acting restores 8 Energy once per turn; E4 繆斯的新舞伴: a no-Energy ally using an ability gives 3% Charge and +6% to its 聲援', () => {
    const other: UnitDef = {
      key: 'other-memo', name: '其他憶靈', side: 'ally', order: 20, element: 'Fire', level: 80,
      base: { HP: 5000, ATK: 1000, DEF: 800, SPD: 100 }, trace: {}, equipment: {}, maxEnergy: 0,
      kit: { id: 'other-memo-kit', abilities: { basic: { id: 'basic', kind: 'basic', use: () => {} } } },
      memosprite: true, master: 1,
    };
    const b = make([{ characterId: '8007', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], [enemy()], { extra: [other] });
    const m = memo(b);
    const om = b.defs.findIndex((d) => d.key === 'other-memo');
    act(b, 0, { ability: 'skill', targets: [] });
    // E2
    b.ctx.summonMemosprite(om);
    const e0 = b.st.units[0].energy;
    b.ctx.emit({ type: 'turnStart', unit: om, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 8, 6);
    b.ctx.emit({ type: 'turnStart', unit: om, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 8, 6);
    b.ctx.emit({ type: 'turnStart', unit: m, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 8, 6); // 迷迷 itself never triggers E2
    b.ctx.emit({ type: 'turnStart', unit: 0, extra: false });
    b.ctx.emit({ type: 'turnStart', unit: om, extra: false });
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 16, 6);
    // E4: an ally whose Ultimate runs on a labelled meter instead of Energy.
    b.defs[1].maxEnergy = 0;
    st(b).charge = 100;
    onlyTurn(b, m);
    advance(b, { ults: () => [], action: () => ({ ability: 'help', targets: [1] }) });
    const c0 = charge(b);
    b.ctx.emit({ type: 'afterAction', unit: 1, kind: 'skill' });
    expect(charge(b)).toBe(c0 + 3);
    b.ctx.emit({ type: 'afterAction', unit: 1, kind: 'fua' });
    expect(charge(b)).toBe(c0 + 3); // follow-up attacks are not "actively used"
    const f = foe(b);
    const p = probe(b, 1, f);
    expect(p.lost / p.damage).toBeCloseTo(1.34, 6); // 28% + 6%, A6 gives nothing at 0 Max Energy
  });

  it('迷迷 inherits unconditional Light Cone passive stats (e.g. 22006 CRIT DMG)', () => {
    const plain = make([{ characterId: '8007', technique: false }]);
    const withLc = make([{ characterId: '8007', technique: false, lightConeId: '22006', superimposition: 5 }]);
    expect(stat(withLc, memo(withLc), 'CD') - stat(plain, memo(plain), 'CD')).toBeCloseTo(0.24, 6);
  });
});
