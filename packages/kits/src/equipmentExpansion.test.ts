import { describe, expect, it } from 'vitest';
import { advance } from '../../engine/src/index.ts';
import type { RelicLoadout, RelicSlot } from '../../data/src/index.ts';
import { createSimulation, type SimConfig } from './index.ts';

const enemy = (over: Record<string, unknown> = {}) => ({
  enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over,
});

const SLOTS: RelicSlot[] = ['head', 'hands', 'body', 'feet', 'sphere', 'rope'];
const set4 = (setId: string): RelicLoadout => ({
  pieces: SLOTS.map((slot, i) => ({
    slot, setId: i < 4 ? setId : '', level: 15,
    ...(slot === 'body' ? { main: 'ATK_P' } : slot === 'feet' ? { main: 'SPD' } : {}),
  })) as RelicLoadout['pieces'],
});
const planar2 = (setId: string): RelicLoadout => ({
  pieces: SLOTS.map((slot, i) => ({
    slot, setId: i >= 4 ? setId : '', level: 15,
    ...(slot === 'sphere' ? { main: 'ATK_P' } : slot === 'rope' ? { main: 'ATK_P' } : {}),
  })) as RelicLoadout['pieces'],
});
const relics4 = (setId: string, planar?: string): RelicLoadout => {
  const base = set4(setId);
  if (!planar) return base;
  const second = planar2(planar);
  return { pieces: base.pieces!.map((p, i) => (i >= 4 ? second.pieces![i] : p)) };
};

const simulate = (team: SimConfig['team'], enemyOver: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) =>
  createSimulation({ team, enemies: [enemy(enemyOver)] }, { log: true, startSp: 3, startEnergyRatio: 1, ...opts });

const dataOf = (entry: unknown): Record<string, unknown> => ((entry as { data?: Record<string, unknown> | null } | undefined)?.data ?? {});
const num = (entry: unknown, key: string): number => Number(dataOf(entry)[key] ?? NaN);
const kindOf = (entry: unknown): string => String(dataOf(entry).kind ?? '');

describe('relic expansion: cavern sets', () => {
  it('101 recovers 1 Skill Point at battle start', () => {
    const b = simulate([{ characterId: '1102', technique: false, relics: set4('101') }], {}, { startSp: 1 });
    expect(b.st.sp).toBe(2);
  });

  it('103 and 128 increase shield amount, and 128 4pc grants shielded allies +15% CRIT DMG', () => {
    const with103 = simulate([{ characterId: '1001', technique: false, relics: set4('103') }]);
    with103.ctx.addShield(0, { id: 't:shield', name: 'shield', amount: 100, source: 0 });
    expect(with103.ctx.status(0, 't:shield')?.shield).toBeCloseTo(120, 6);
    const with128 = simulate([{ characterId: '1001', technique: false, relics: set4('128') }]);
    with128.ctx.addShield(1, { id: 't:shield', name: 'shield', amount: 100, source: 0 });
    expect(with128.ctx.status(1, 't:shield')?.shield).toBeCloseTo(122, 6);
    // Ally holding a shield from the 128 wearer gets +15% CRIT DMG on hits.
    const team = simulate([
      { characterId: '1001', technique: false, relics: set4('128') },
      { characterId: '1102', technique: false },
    ]);
    const e = team.defs.findIndex((d) => d.side === 'enemy');
    const base = team.ctx.hit(1, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    team.ctx.addShield(1, { id: 'set128:shield', name: 'shield', amount: 100, source: 0 });
    const boosted = team.ctx.hit(1, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(boosted - base).toBeCloseTo(0.15, 6);
  });

  it('104 Ultimate grants CRIT DMG +25%, 109 Skill grants ATK +20%, 134 Basic grants ATK +20% and +36% Basic DMG', () => {
    const b104 = simulate([{ characterId: '1102', technique: false, relics: set4('104') }]);
    b104.st.units[0].energy = 120;
    advance(b104, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [1] }) });
    expect(b104.ctx.status(0, 'set:104:cd')?.stats?.CD).toBeCloseTo(0.25, 6);

    const b109 = simulate([{ characterId: '1109', technique: false, relics: set4('109') }]);
    b109.st.units[0].energy = 0;
    advance(b109, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(b109.ctx.status(0, 'set:109:atk')?.stats?.ATK_P).toBeCloseTo(0.2, 6);

    const b134 = simulate([{ characterId: '1102', technique: false, relics: set4('134') }]);
    b134.st.units[0].energy = 0;
    advance(b134, { ults: () => [], action: () => ({ ability: 'basic', targets: [1] }) });
    expect(b134.ctx.status(0, 'set:134:atk')?.stats?.ATK_P).toBeCloseTo(0.2, 6);
    const hit = b134.st.log.find((l) => l.kind === 'hit' && kindOf(l) === 'basic');
    expect(num(hit, 'dmgBoost')).toBeGreaterThanOrEqual(0.36);
  });

  it('105 gains ATK stacks from attacking; 112 applies conditional CR/CD; 107 buffs Skill and post-Ult Fire hit', () => {
    const b105 = simulate([{ characterId: '1102', technique: false, relics: set4('105') }]);
    b105.defs[0].kit.abilities.basic.use(b105.ctx, 0, [1]);
    expect(b105.ctx.status(0, 'set:105:atk')?.stacks).toBe(1);
    b105.defs[0].kit.abilities.basic.use(b105.ctx, 0, [1]);
    expect(b105.ctx.status(0, 'set:105:atk')?.stacks).toBe(2);

    const b112 = simulate([{ characterId: '1102', technique: false, relics: set4('112') }]);
    const e = b112.defs.findIndex((d) => d.side === 'enemy');
    const base = b112.ctx.hit(0, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    b112.ctx.apply(e, { id: 't:debuff', name: 'd', kind: 'debuff' }, 0);
    const debuffed = b112.ctx.hit(0, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(debuffed.critRate - base.critRate).toBeCloseTo(0.1, 6);
    b112.ctx.apply(e, { id: 't:imprison', name: 'i', kind: 'control', control: 'imprison' }, 0);
    const imprisoned = b112.ctx.hit(0, e, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(imprisoned.critDmg - base.critDmg).toBeCloseTo(0.2, 6);

    const b107 = simulate([{ characterId: '1102', technique: false, relics: set4('107') }]);
    b107.st.units[0].energy = 120;
    advance(b107, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [1] }) });
    // Next attack after Ultimate gains the Fire damage bonus (test with a synthetic Fire hit).
    const nextHit = b107.ctx.hit(0, 1, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown;
    expect(nextHit.dmgBoost).toBeGreaterThanOrEqual(0.12);
  });

  it('113 gains CR when HP is consumed; 118 gives team BE after an ally-target Ultimate; 120 marks FUA for Ult DMG', () => {
    const b113 = simulate([{ characterId: '1310', technique: false, relics: set4('113') }]);
    b113.st.units[0].energy = 0;
    advance(b113, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    expect(b113.ctx.status(0, 'set:113:cr')?.stats?.CR).toBeCloseTo(0.08, 6);

    const b118 = simulate([
      { characterId: '1202', technique: false, relics: set4('118') },
      { characterId: '1102', technique: false },
    ]);
    b118.st.units[0].energy = 130;
    advance(b118, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [2] }) });
    expect(b118.ctx.status(1, 'set:118:be')?.stats?.BE).toBeCloseTo(0.3, 6);

    const b120 = simulate([{ characterId: '1112', technique: false, relics: set4('120') }]);
    b120.st.units[0].energy = 0;
    advance(b120, { ults: () => [], action: () => ({ ability: 'basic', targets: [1] }) });
    expect(b120.ctx.status(0, 'set:120:ult')).toBeTruthy();
  });

  it('121 ally Skill grants CD stacks; 122 Ult then Skill gets extra DMG; 131 accumulates Skill/Ult DMG stacks', () => {
    const b121 = simulate([
      { characterId: '1101', technique: false, relics: set4('121') },
      { characterId: '1102', technique: false },
    ]);
    b121.st.units[0].energy = 0;
    b121.st.units[1].av = 999;
    advance(b121, { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'skill', targets: [1] } : { ability: 'basic', targets: [2] }) });
    expect(b121.ctx.status(1, 'set:121:cd')?.stats?.CD).toBeCloseTo(0.18, 6);

    const b122 = simulate([{ characterId: '1106', technique: false, relics: set4('122') }]);
    b122.st.units[0].energy = 120;
    advance(b122, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'skill', targets: [1] }) });
    // Advance to the next Skill turn.
    advance(b122, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    const skillHit = [...b122.st.log].reverse().find((l) => l.kind === 'hit' && kindOf(l) === 'skill');
    expect(num(skillHit, 'dmgBoost')).toBeGreaterThanOrEqual(0.45 - 1e-6);

    const b131 = simulate([{ characterId: '1106', technique: false, relics: set4('131') }]);
    b131.st.units[0].energy = 0;
    advance(b131, { ults: () => [], action: () => ({ ability: 'skill', targets: [1] }) });
    const skill131 = b131.st.log.find((l) => l.kind === 'hit' && kindOf(l) === 'skill');
    // At least the Skill stack (+18%) applies.
    expect(num(skill131, 'dmgBoost')).toBeGreaterThanOrEqual(0.18 - 1e-6);
  });

  it('123/124/127 interact with active summons; 125 heals trigger Ganyu; 126 ally targeting builds stacks', () => {
    const with123 = simulate([{ characterId: '1413', technique: false, relics: set4('123') }]);
    const without123 = simulate([{ characterId: '1413', technique: false }]);
    expect(with123.ctx.stats(0).SPD! - without123.ctx.stats(0).SPD!).toBeGreaterThan(5);

    const relic124 = set4('124');
    relic124.pieces![3] = { ...relic124.pieces![3], main: 'ATK_P' };
    const with124 = simulate([{ characterId: '1102', technique: false, relics: relic124 }]);
    const without124 = simulate([{ characterId: '1102', technique: false }]);
    expect(with124.ctx.stats(0).CR! - without124.ctx.stats(0).CR!).toBeCloseTo(0.2, 6);

    const b127 = simulate([{ characterId: '1413', technique: false, relics: set4('127') }]);
    const e127 = b127.defs.findIndex((d) => d.side === 'enemy');
    b127.st.units[0].energy = 0;
    b127.st.units[0].av = 0;
    for (let i = 1; i < b127.defs.length; i++) b127.st.units[i].av = 10000;
    advance(b127, { ults: () => [], action: (_b, u) => (u === 0 ? { ability: 'basic', targets: [e127] } : { ability: 'basic', targets: [] }) });
    expect(b127.ctx.status(0, 'set:127:hp')?.stats?.HP_P).toBeCloseTo(0.24, 6);
    expect(b127.ctx.status(0, 'set:127:dmg')?.stats?.DMG_P).toBeCloseTo(0.15, 6);

    const b125 = simulate([
      { characterId: '1110', technique: false, relics: set4('125') },
      { characterId: '1102', technique: false },
    ]);
    b125.ctx.hit(2, 1, { element: 'Physical', kind: 'skill', baseOverride: 500 });
    b125.st.units[0].energy = 0;
    b125.defs[0].kit.abilities.skill.use(b125.ctx, 0, [1]);
    expect(b125.ctx.status(0, 'set:125:dew')?.stats?.SPD_P).toBeCloseTo(0.06, 6);
    expect(b125.ctx.status(0, 'set:125:cd')?.stats?.CD).toBeCloseTo(0.15, 6);
    expect(b125.ctx.status(1, 'set:125:cd')?.stats?.CD).toBeCloseTo(0.15, 6);

    const b126 = simulate([
      { characterId: '1102', technique: false, relics: set4('126') },
      { characterId: '1101', technique: false },
    ]);
    b126.st.units[0].energy = 120;
    b126.st.units[1].av = 1;
    b126.st.units[0].av = 999;
    advance(b126, { ults: () => [], action: () => ({ ability: 'skill', targets: [0] }) });
    // Blocked by AV? ensure Bronya acts first regardless: direct action fallback not needed.
    // Re-run with forced turn using a fresh battle and direct event-driven skill via advance.
    const b126b = simulate([
      { characterId: '1102', technique: false, relics: set4('126') },
      { characterId: '1101', technique: false },
    ], {}, { startEnergyRatio: 0 });
    b126b.st.units[1].energy = 0;
    b126b.st.units[0].av = 999;
    b126b.st.units[1].av = 1;
    advance(b126b, { ults: () => [], action: () => ({ ability: 'skill', targets: [0] }) });
    expect(b126b.ctx.status(0, 'set:126:assist')?.stacks).toBe(1);
  });

  it('132 applies team 助燃 after DEF-down and boosts CRIT DMG vs DEF-reduced enemies; 324 triggers after 3 SP spent in one turn', () => {
    const b132 = simulate([
      { characterId: '1106', technique: false, relics: set4('132') },
      { characterId: '1102', technique: false },
    ]);
    b132.st.units[0].energy = 120;
    advance(b132, { ults: () => [{ unit: 0, ability: 'ult', targets: [2] }], action: () => ({ ability: 'basic', targets: [2] }) });
    const e = b132.defs.findIndex((d) => d.side === 'enemy');
    expect(b132.ctx.status(0, 'set:132:burn')?.stats?.DMG_P).toBeCloseTo(0.15, 6);
    expect(b132.ctx.status(1, 'set:132:burn')?.stats?.DMG_P).toBeCloseTo(0.15, 6);
    const hit = b132.ctx.hit(0, e, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(hit.critDmg).toBeGreaterThanOrEqual(0.28);

    const b324 = simulate([{ characterId: '1213', technique: false, relics: relics4('102', '324') }]);
    b324.ctx.changeSp(-1, 0);
    b324.ctx.changeSp(-1, 0);
    b324.ctx.changeSp(-1, 0);
    expect(b324.ctx.status(0, 'set:324:cd')?.stats?.CD).toBeCloseTo(0.32, 6);
  });
});

describe('light cone expansion: recommended conditional passives', () => {
  it('21000 boosts Ultimate healing; 23008 restores energy per target and team SPD after Ult; 23017/23013 trigger from heals/ults', () => {
    // 21000: compare Bailu Ultimate healing with/without the cone.
    const runBailu = (lc?: string) => {
      const b = createSimulation({
        team: [
          { characterId: '1211', technique: false, ...(lc ? { lightConeId: lc } : {}) },
          { characterId: '1102', technique: false },
        ],
        enemies: [enemy()],
      }, { log: false, startEnergyRatio: 1, startSp: 3 });
      b.ctx.hit(2, 0, { element: 'Physical', kind: 'skill', baseOverride: 2000 });
      b.ctx.hit(2, 1, { element: 'Physical', kind: 'skill', baseOverride: 2000 });
      const before = b.st.units[0].hp + b.st.units[1].hp;
      b.st.units[0].energy = 140;
      advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [2] }) });
      return b.st.units[0].hp + b.st.units[1].hp - before;
    };
    expect(runBailu('21000')).toBeGreaterThan(runBailu());

    // 23008 on Lingsha (Abundance): Ult hits 2 enemies → energy gained 3 per distinct target (S1).
    const b23008 = simulate([
      { characterId: '1222', technique: false, lightConeId: '23008' },
    ], { count: 2 }, { startEnergyRatio: 0 });
    b23008.st.units[0].energy = b23008.defs[0].maxEnergy;
    advance(b23008, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [1] }) });
    expect(b23008.st.units[0].energy).toBeGreaterThanOrEqual(6 - 1e-6);
    expect(b23008.ctx.status(0, 'lc:23008:spd')?.stats?.SPD_C).toBeCloseTo(12, 6);

    // 23017 on Huohuo: an ally Ultimate heals the lowest-HP ally.
    const b23017 = simulate([
      { characterId: '1217', technique: false, lightConeId: '23017' },
      { characterId: '1102', technique: false },
    ], {}, { startEnergyRatio: 0 });
    const e17 = b23017.defs.findIndex((d) => d.side === 'enemy');
    b23017.st.units[1].hp = b23017.st.units[1].maxHp * 0.3;
    b23017.ctx.touch(1);
    const hpBefore = b23017.st.units[1].hp;
    b23017.st.units[1].energy = 120;
    advance(b23017, { ults: () => [{ unit: 1, ability: 'ult', targets: [e17] }], action: () => ({ ability: 'basic', targets: [e17] }) });
    expect(b23017.st.units[1].hp).toBeGreaterThan(hpBefore);

    // 23013 on Lingsha: healing is recorded, then an ally attack deals additional damage.
    const b23013 = simulate([
      { characterId: '1222', technique: false, lightConeId: '23013' },
      { characterId: '1102', technique: false },
    ], {}, { startEnergyRatio: 0 });
    const e13 = b23013.defs.findIndex((d) => d.side === 'enemy');
    b23013.st.units[1].hp = b23013.st.units[1].maxHp * 0.4;
    b23013.ctx.touch(1);
    // 100% CRIT Rate on the wearer: the cone's damage must still not crit (「該傷害不受加成影響」).
    b23013.defs[0].trace = { ...b23013.defs[0].trace, CR: 1, CD: 5 };
    b23013.ctx.touch(0);
    b23013.defs[0].kit.abilities.skill.use(b23013.ctx, 0, []);
    b23013.defs[1].kit.abilities.basic.use(b23013.ctx, 1, [e13]);
    const cone13Hit = b23013.st.log.find((l) => l.kind === 'hit' && l.text.includes('時節不居'));
    expect(cone13Hit).toBeDefined();
    expect(cone13Hit!.text.includes('（暴擊）')).toBe(false);
  });

  it('23002 heals/buffs on being attacked; 23014 stacks from ally damage; 23004/23020/23024/24003 modify damage and states', () => {
    const b02 = simulate([{ characterId: '1205', technique: false, lightConeId: '23002' }], {}, { startEnergyRatio: 0 });
    const e = b02.defs.findIndex((d) => d.side === 'enemy');
    b02.ctx.hit(e, 0, { element: 'Physical', kind: 'skill', baseOverride: 400 });
    expect(b02.ctx.status(0, 'lc:23002:dmg')?.stats?.DMG_P).toBeCloseTo(0.24, 6);

    const b14 = simulate([
      { characterId: '1205', technique: false, lightConeId: '23014' },
      { characterId: '1102', technique: false },
    ], {}, { startEnergyRatio: 0 });
    b14.ctx.hit(2, 1, { element: 'Physical', kind: 'skill', baseOverride: 400 });
    expect(b14.ctx.status(0, 'lc:23014:stack')?.stacks).toBe(1);
    b14.defs[0].kit.abilities.basic.use(b14.ctx, 0, [2]);
    expect(b14.ctx.status(0, 'lc:23014:stack')).toBeUndefined();

    const b04 = simulate([{ characterId: '1106', technique: false, lightConeId: '23004' }], {}, { startEnergyRatio: 0 });
    const b04No = simulate([{ characterId: '1106', technique: false }], {}, { startEnergyRatio: 0 });
    const e4 = b04.defs.findIndex((d) => d.side === 'enemy');
    const e4No = b04No.defs.findIndex((d) => d.side === 'enemy');
    b04.ctx.apply(e4, { id: 't:debuff', name: 'd', kind: 'debuff' }, 0);
    b04No.ctx.apply(e4No, { id: 't:debuff', name: 'd', kind: 'debuff' }, 0);
    const debuffed4 = b04.ctx.hit(0, e4, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const base4 = b04No.ctx.hit(0, e4No, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(debuffed4 - base4).toBeCloseTo(0.24, 6);

    const b20 = simulate([{ characterId: '1102', technique: false, lightConeId: '23020' }], {}, { startEnergyRatio: 0 });
    const e20 = b20.defs.findIndex((d) => d.side === 'enemy');
    b20.ctx.apply(e20, { id: 't:debuff', name: 'd', kind: 'debuff' }, 0);
    const cd20 = b20.ctx.hit(0, e20, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.critDmg;
    expect(cd20).toBeGreaterThanOrEqual(0.2 + 0.08);
    b20.st.units[0].energy = 120;
    advance(b20, { ults: () => [{ unit: 0, ability: 'ult', targets: [e20] }], action: () => ({ ability: 'basic', targets: [e20] }) });
    expect(b20.ctx.status(0, 'lc:23020:debate')?.stats?.DMG_P).toBeCloseTo(0.36, 6);

    const b24 = simulate([{ characterId: '1106', technique: false, lightConeId: '23024' }], {}, { startEnergyRatio: 0 });
    const e24 = b24.defs.findIndex((d) => d.side === 'enemy');
    b24.ctx.attack(0, e24, { element: 'Ice', kind: 'ult', scaling: { ATK: 1 } }, 'ult', 'test');
    expect(b24.ctx.status(e24, 'lc:23024:mist')).toBeTruthy();
    const lastHit = b24.st.log.find((l) => l.kind === 'hit' && kindOf(l) === 'ult');
    expect(num(lastHit, 'dmgBoost')).toBeGreaterThanOrEqual(0.48);

    const b40 = simulate([{ characterId: '1106', technique: false, lightConeId: '24003' }], {}, { startEnergyRatio: 0 });
    b40.st.units[0].energy = 120;
    advance(b40, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [1] }) });
    expect(b40.ctx.status(0, 'lc:24003:dot')?.stats?.DOT_BOOST).toBeCloseTo(0.24, 6);
  });

  it('23005/23023 shield/attack triggers; 23012 non-crit CR; 23019/23026/23011/23017 work', () => {
    const b05 = simulate([{ characterId: '1001', technique: false, lightConeId: '23005' }], {}, { startEnergyRatio: 0 });
    const e05 = b05.defs.findIndex((d) => d.side === 'enemy');
    b05.ctx.hit(e05, 0, { element: 'Physical', kind: 'skill', baseOverride: 100 });
    expect(b05.ctx.status(0, 'lc:23005:def')?.stats?.DEF_P).toBeCloseTo(0.24, 6);

    const b23 = simulate([{ characterId: '1001', technique: false, lightConeId: '23023' }], {}, { startEnergyRatio: 0 });
    b23.ctx.addShield(1, { id: 'shield', name: 'shield', amount: 100, source: 0 });
    expect(b23.ctx.status(0, 'lc:23023:cd')?.stats?.CD).toBeCloseTo(0.4, 6);

    const b12 = simulate([{ characterId: '1102', technique: false, lightConeId: '23012' }], {}, { startEnergyRatio: 0, critMode: 'expectation', seed: 1 });
    const e12 = b12.defs.findIndex((d) => d.side === 'enemy');
    b12.ctx.attack(0, e12, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } }, 'basic', 'test');
    expect(b12.ctx.status(0, 'lc:23012:cr')?.stats?.CR).toBeCloseTo(0.36, 6);

    const b19 = simulate([
      { characterId: '1202', technique: false, lightConeId: '23019', relics: set4('102') },
      { characterId: '1102', technique: false },
    ], {}, { startEnergyRatio: 0 });
    b19.st.units[0].energy = 130;
    advance(b19, { ults: () => [{ unit: 0, ability: 'ult', targets: [1] }], action: () => ({ ability: 'basic', targets: [2] }) });
    expect(b19.ctx.status(1, 'lc:23019:dmg')?.stats?.DMG_P).toBeCloseTo(0.24, 6);

    const b26 = simulate([
      { characterId: '1101', technique: false, lightConeId: '23026' },
      { characterId: '1102', technique: false },
    ], {}, { startEnergyRatio: 0 });
    const err0 = b26.ctx.stats(0).ERR ?? 0;
    b26.defs[1].kit.abilities.basic.use(b26.ctx, 1, [2]);
    expect((b26.ctx.stats(0).ERR ?? 0) - err0).toBeCloseTo(0.03, 6);
    b26.st.units[0].energy = 120;
    advance(b26, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [2] }) });
    expect(b26.ctx.status(0, 'lc:23026:atk')?.stats?.ATK_P).toBeCloseTo(0.48, 6);
    expect(b26.ctx.status(1, 'lc:23026:dmg')?.stats?.DMG_P).toBeCloseTo(0.24, 6);

    const b11 = simulate([{ characterId: '1001', technique: false, lightConeId: '23011' }], {}, { startEnergyRatio: 0 });
    const e11 = b11.defs.findIndex((d) => d.side === 'enemy');
    b11.ctx.hit(e11, 0, { element: 'Physical', kind: 'skill', baseOverride: 500 });
    expect(b11.ctx.status(0, 'lc:23011:dmg')?.stats?.DMG_P).toBeCloseTo(0.09, 6);
  });
});
