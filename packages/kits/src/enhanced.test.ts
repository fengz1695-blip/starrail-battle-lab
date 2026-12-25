import { describe, expect, it } from 'vitest';
import { advance, autoDriver } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { createSimulation, previewAllyStats, type AllyBuildConfig, type EnemyConfig, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const make = (ally: AllyBuildConfig, enemies: EnemyConfig[] = [enemyDef()]): ReturnType<typeof createSimulation> =>
  createSimulation({ team: [{ technique: false, enhanced: true, ...ally }], enemies } as SimConfig, { log: true });

describe('角色加強 data & toggle', () => {
  it('extracts enhanced tables for the 10 enhanced characters (only those can be toggled)', () => {
    const ids = ['1004', '1005', '1006', '1102', '1205', '1212', '1217', '1306', '1307', '1310'];
    for (const id of ids) expect(getCharacter(id)!.enhanced).toBeTruthy();
    expect(getCharacter('1101')!.enhanced).toBeNull();
    const seele = getCharacter('1102')!.enhanced!;
    expect(seele.skills.skill!.params[9][0]).toBeCloseTo(3.6, 9); // 360% at Lv10
    expect(seele.skills.ult!.params[9][0]).toBeCloseTo(7.2, 9); // 720%
    expect(seele.bonusAbilities.length).toBe(3);
    expect(seele.changes.length).toBeGreaterThan(3);
    const b = make({ characterId: '1102' });
    expect(b.ctx.def(0).enhanced).toBe(true);
    // Toggling on a character without enhanced data is ignored.
    const noEnh = createSimulation({ team: [{ characterId: '1101', enhanced: true, technique: false }], enemies: [enemyDef()] }, { log: false });
    expect(noEnh.ctx.def(0).enhanced).toBe(false);
    // Panel stats change with enhanced selections (same base stats for now — enhanced only changes kits).
    expect(previewAllyStats({ characterId: '1102', enhanced: true })!.ATK).toBeCloseTo(previewAllyStats({ characterId: '1102' })!.ATK!, 9);
  });
});

describe('Seele 加強', () => {
  it('skill/ult use enhanced multipliers (360% / 720%), haste lasts 3 turns, amp lasts 3 turns with 25% Quantum RES PEN', () => {
    const b = make({ characterId: '1102' });
    const atk = b.ctx.stats(0).ATK!;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const skillHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '歸刃')!;
    expect(num(skillHit, 'base')).toBeCloseTo(atk * 3.6, 4);
    expect(b.ctx.status(0, 'seele:haste')!.remaining).toBe(3);
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, [1]);
    const ultHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '亂蝶')!;
    expect(num(ultHit, 'base')).toBeCloseTo(atk * 7.2, 4);
    const amp = b.ctx.status(0, 'seele:amp')!;
    expect(amp.remaining).toBe(3);
    expect(amp.stats!.Quantum_RES_PEN!).toBeCloseTo(0.25, 9);
  });

  it('auto-casts Skill once per round when an ally attack leaves a target at ≤50% HP (no SP, no Energy, no second proc)', () => {
    const b = make({ characterId: '1102' });
    const state = b.st.units[0].mods[0] as { autoUsed: boolean };
    const enemy = b.st.units[1];
    const maxHp = enemy.maxHp;
    enemy.hp = 0.52 * maxHp;
    b.ctx.touch(1);
    const sp0 = b.st.sp;
    const en0 = b.st.units[0].energy;
    // An ally attack drops the enemy under 50%.
    b.ctx.attack(0, 1, { element: 'Quantum', kind: 'basic', baseOverride: 0.05 * maxHp }, 'basic', 'test');
    expect(logText(b).match(/加強·歸刃/g)?.length).toBe(1);
    expect(state.autoUsed).toBe(true);
    expect(b.st.sp).toBe(sp0);
    expect(b.st.units[0].energy).toBeCloseTo(en0, 6);
    // Second qualifying attack in the same round does not trigger again.
    b.ctx.attack(0, 1, { element: 'Quantum', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    expect(logText(b).match(/加強·歸刃/g)?.length).toBe(1);
    // The next Seele turn resets the trigger (enemy healed above 50% so her own attack doesn't re-proc it).
    enemy.hp = 0.9 * maxHp;
    b.ctx.touch(1);
    advance(b, autoDriver({ ults: 'never' }));
    expect(state.autoUsed).toBe(false);
  });

  it('technique hits a random enemy for the skill multiplier with a guaranteed crit; E1 also ignores 20% DEF; E6 亂蝶 = 30% true damage and triggers 再現 on any kill', () => {
    const tech = make({ characterId: '1102', technique: true });
    const hit = tech.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '幻身')!;
    const atk = tech.ctx.stats(0).ATK!;
    expect(num(hit, 'base')).toBeCloseTo(atk * 3.6, 4);
    expect((hit.data as Record<string, unknown>).crit).toBe(true); // guaranteed crit
    expect(str(hit, 'name')).toBe('幻身');

    // E1: ≤80% HP → CR +15% and (enhanced) 20% DEF ignore.
    const e0 = make({ characterId: '1102' });
    const e1 = make({ characterId: '1102', eidolon: 1 });
    for (const b of [e0, e1]) {
      b.st.units[1].hp = 0.7 * b.st.units[1].maxHp;
      b.ctx.touch(1);
    }
    const h0 = e0.ctx.hit(0, 1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    const h1 = e1.ctx.hit(0, 1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(h1.breakdown.critRate - h0.breakdown.critRate).toBeCloseTo(0.15, 9);
    const def = e0.ctx.stats(1).DEF!;
    const ratio = (def + 1000) / (def * 0.8 + 1000);
    // Compare the DEF zone (the E1 CRIT Rate bonus also affects raw damage).
    expect(h1.breakdown.defMulti / h0.breakdown.defMulti).toBeCloseTo(ratio, 4);

    // E6: 亂蝶 lasts 3 turns; follow-up deals 30% of the ult damage as true damage.
    const e6 = make({ characterId: '1102', eidolon: 6 });
    e6.defs[0].kit.abilities.ult.use(e6.ctx, 0, [1]);
    expect(e6.ctx.status(1, 'seele:butterfly')!.remaining).toBe(3);
    const ultDealt = num(e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '亂蝶')!, 'damage');
    const enemyHpBefore = e6.st.units[1].hp;
    e6.ctx.attack(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 0.01 } }, 'basic', 'poke');
    const bf = e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '亂蝶·附加傷害')!;
    expect(num(bf, 'base')).toBeCloseTo(ultDealt * 0.3, 3);
    expect(num(bf, 'damage')).toBeCloseTo(num(bf, 'base'), 3); // true damage ignores every zone
    expect(e6.st.units[1].hp).toBeLessThan(enemyHpBefore);

    // Marked enemy killed by another ally also triggers 再現.
    const duo = createSimulation(
      { team: [{ characterId: '1102', enhanced: true, eidolon: 6, technique: false }, { characterId: '1106', technique: false }], enemies: [enemyDef({ hpMult: 1 })] },
      { log: true },
    );
    const enemyIdx = 2;
    const enemyMax = duo.st.units[enemyIdx].maxHp;
    duo.defs[0].kit.abilities.ult.use(duo.ctx, 0, [enemyIdx]);
    // Keep the mark but set ult damage record and make the enemy nearly dead.
    (duo.st.units[0].mods[0] as { ultDamage: Record<string, number> }).ultDamage[`t${enemyIdx}`] = 1000;
    duo.st.units[enemyIdx].hp = Math.min(duo.st.units[enemyIdx].hp, 10);
    duo.ctx.touch(enemyIdx);
    duo.ctx.attack(1, enemyIdx, { element: 'Ice', kind: 'basic', baseOverride: enemyMax * 2 }, 'basic', 'test');
    expect(duo.ctx.status(0, 'seele:amp')).toBeTruthy();
    expect(duo.st.units[0].extraNext).toBe(true);
  });
});

describe('Kafka 加強', () => {
  it('skill detonates main DoTs at 75% and adjacent DoTs at 50%; ult detonates all DoT types at 120%; E2 aura is 33%', () => {
    const b = make({ characterId: '1005', eidolon: 2 }, [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]);
    const atk = b.ctx.stats(0).ATK!;
    expect(b.ctx.stats(0).DOT_BOOST!).toBeCloseTo(0.33, 9);
    for (const idx of [1, 2]) {
      b.ctx.apply(idx, { id: 'kafka:shock', name: '觸電', kind: 'dot', turns: 2, dot: { element: 'Lightning', name: '觸電', scaling: { ATK: 1 } } }, 0);
    }
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const dets = b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === '觸電·引爆');
    expect(dets.length).toBe(2);
    expect(dets.map((e) => num(e, 'base'))).toEqual(expect.arrayContaining([expect.closeTo(atk * 0.75, 3), expect.closeTo(atk * 0.5, 3)]));
    const mainHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '月光摩挲連綿')!;
    expect(num(mainHit, 'base')).toBeCloseTo(atk * 1.6, 4);
    const adjHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('月光摩挲連綿·相鄰'))!;
    expect(num(adjHit, 'base')).toBeCloseTo(atk * 0.6, 4);

    // Ult: applies Shock then detonates all DoTs (including the new Shock) at 120%.
    const u = make({ characterId: '1005' });
    const atkU = u.ctx.stats(0).ATK!;
    u.ctx.apply(1, { id: 'kafka:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 1 } } }, 0);
    u.defs[0].kit.abilities.ult.use(u.ctx, 0, []);
    const burn = u.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '灼燒·引爆')!;
    const shock = u.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '觸電·引爆')!;
    expect(num(burn, 'base')).toBeCloseTo(atkU * 1.2, 3);
    expect(num(shock, 'base')).toBeCloseTo(atkU * 2.9 * 1.2, 2); // shock DoT 290% ATK × 120%
  });

  it('talent triggers on any ally attack (2 charges, +1 per turn end); FUA detonates all DoTs at 80%; ult restores 1 charge; E1 applies on every attack', () => {
    const b = make(
      { characterId: '1005' },
      [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }],
    );
    void b;
    const duo = createSimulation(
      {
        team: [
          { characterId: '1102', technique: false },
          { characterId: '1005', enhanced: true, technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const kState = duo.st.units[1].mods[0] as { fuaCharges: number };
    expect(kState.fuaCharges).toBe(2);
    advance(duo, autoDriver({ ults: 'never' })); // Seele skill → triggers Kafka FUA
    expect(logText(duo)).toContain('施放【溫柔亦同殘酷】');
    expect(logText(duo)).toContain('觸電·引爆'); // A6: FUA detonates the Shock it just applied at 80%
    expect(kState.fuaCharges).toBe(1);
    // After Kafka's own turn ends, one charge is restored.
    let restored = false;
    for (let n = 0; n < 12 && !restored; n++) {
      advance(duo, autoDriver({ ults: 'never' }));
      restored = kState.fuaCharges === 2;
    }
    expect(restored).toBe(true);
    // Ult restores 1 charge (0 → 1) and applies the enhanced E1 debuff.
    const e1 = make({ characterId: '1005', eidolon: 1 });
    (e1.st.units[0].mods[0] as { fuaCharges: number }).fuaCharges = 0;
    e1.st.units[0].energy = 120;
    advance(e1, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect((e1.st.units[0].mods[0] as { fuaCharges: number }).fuaCharges).toBe(1);
    expect(e1.ctx.status(1, 'kafka:e1')!.stats!.DOT_VULN!).toBeCloseTo(0.3, 9);
  });

  it('A2 折磨: allies with Effect Hit Rate ≥75% deal +100% ATK (as a base multiplier on ATK-scaled hits)', () => {
    const team: AllyBuildConfig[] = [
      { characterId: '1005', enhanced: true, technique: false },
      { characterId: '1106', technique: false, relics: { pieces: [{ slot: 'head', setId: '104', level: 15, main: 'HP', subs: [{ stat: 'EHR', value: 0.7 }] }] } },
      { characterId: '1102', technique: false }, // Seele: EHR 0
    ];
    const b = createSimulation({ team, enemies: [enemyDef()] }, { log: true });
    const enemyIdx = 3;
    const pela = b.ctx.stats(1);
    expect(pela.EHR!).toBeGreaterThan(0.75);
    const pelaHit = b.ctx.hit(1, enemyIdx, { element: 'Ice', kind: 'skill', scaling: { ATK: 1 } })[0];
    const pelaBaseAtk = b.defs[1].base.ATK;
    expect(pelaHit.breakdown.base).toBeCloseTo(pela.ATK! + pelaBaseAtk + (pela.ATK_F ?? 0), 3);
    const seele = b.ctx.stats(2);
    const seeleHit = b.ctx.hit(2, enemyIdx, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0];
    expect(seeleHit.breakdown.base).toBeCloseTo(seele.ATK!, 4);
  });
});

describe('Blade 加強', () => {
  it('basic and enhanced basic scale off max HP; enhanced basic is 130%/52% max HP; skill adds taunt; HEAL_RECEIVED is always +20%', () => {
    const b = make({ characterId: '1205' }, [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]);
    const maxHp = b.st.units[0].maxHp;
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [1]);
    const basicHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '支離劍')!;
    expect(num(basicHit, 'base')).toBeCloseTo(maxHp * 0.5, 4); // Basic Lv 6 → 50% max HP

    const hpBefore = b.st.units[0].hp;
    b.st.units[0].hp = maxHp;
    b.ctx.touch(0);
    b.defs[0].kit.abilities.enhancedBasic.use(b.ctx, 0, [1]);
    expect(b.st.units[0].hp).toBeCloseTo(maxHp * 0.9, 4); // 10% max HP cost
    const main = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '無間劍樹')!;
    expect(num(main, 'base')).toBeCloseTo(maxHp * 1.3, 4);
    const adj = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('無間劍樹·相鄰'))!;
    expect(num(adj, 'base')).toBeCloseTo(maxHp * 0.52, 4);
    void hpBefore;

    b.defs[0].kit.abilities.skill.use(b.ctx, 0, []);
    const st = b.ctx.status(0, 'blade:state')!;
    expect(st.stats).toMatchObject({ DMG_P: 0.4, AGGRO: 5 });
    expect(b.ctx.stats(0).HEAL_RECEIVED!).toBeCloseTo(0.2, 9);
  });

  it('ult scales on max HP (150%/60% + 120%/60% accumulated lost HP); A2 keeps half the accumulator; A4 restores 15 energy on the follow-up and converts 25% of healing into lost HP', () => {
    const b = make({ characterId: '1205' }, [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]);
    const state = b.st.units[0].mods[0] as { lost: number; charges: number };
    const maxHp = b.st.units[0].maxHp;
    state.lost = 0.5 * maxHp;
    b.st.units[0].hp = 0.5 * maxHp;
    b.ctx.touch(0);
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, [1]);
    const main = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '大辟萬死')!;
    expect(num(main, 'base')).toBeCloseTo(maxHp * (1.5 + 0.5 * 1.2), 4);
    const adj = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('大辟萬死·相鄰'))!;
    expect(num(adj, 'base')).toBeCloseTo(maxHp * (0.6 + 0.5 * 0.6), 4);
    expect(state.lost).toBeCloseTo(0.25 * maxHp, 3); // A2: only half of the accumulator is cleared

    // A4: heal conversion (25% of healed amount → lost) and unconditional +20% HEAL_RECEIVED.
    state.lost = 0;
    b.st.units[0].hp = 0.2 * maxHp;
    b.ctx.touch(0);
    b.ctx.heal(0, 0, {}, 100);
    expect(state.lost).toBeCloseTo(30, 6); // 100 × 1.2 (HEAL_RECEIVED) × 25%

    // Follow-up: 130% max HP, +15 fixed energy, heals 25%.
    const f = make({ characterId: '1205' });
    const fState = f.st.units[0].mods[0] as { charges: number; lost: number };
    const fMax = f.st.units[0].maxHp;
    fState.charges = 4;
    f.st.units[0].energy = 0;
    advance(f, autoDriver({ ults: 'never' })); // enemy attacks → 5 charges → FUA
    const fua = f.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '倏忽恩賜')!;
    expect(num(fua, 'base')).toBeCloseTo(fMax * 1.3, 4);
    expect(logText(f)).toContain('行跡·壞劫隳亡（加強）');
    expect(f.st.units[0].energy).toBeGreaterThanOrEqual(15); // +15 fixed energy from A4 (plus hit/FUA energy)
  });
});

describe('Jingliu 加強', () => {
  it('skills scale on max HP (150%), grant 朔望, and entering 轉魄 grants an extra 朔望 (3 total); enhanced skill drains 5% and grants 月色 (+44% CRIT DMG per stack, max 5)', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1212', enhanced: true, technique: false },
          { characterId: '1102', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { syzygy: number; transient: boolean };
    const maxHp = b.st.units[0].maxHp;
    const kit = b.defs[0].kit;
    const enemyIdx = 2;
    const en0 = b.st.units[0].energy;
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    const skillHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '無罅飛光')!;
    expect(num(skillHit, 'base')).toBeCloseTo(maxHp * 1.5, 4);
    expect(b.st.units[0].energy).toBeCloseTo(en0 + 15, 5); // A4: +15 Energy after 無罅飛光
    expect(state.syzygy).toBe(1);
    kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(state.transient).toBe(true);
    expect(state.syzygy).toBe(3); // 2 + 1 (enhanced talent)
    const trans = b.ctx.status(0, 'jl:transient')!;
    expect(trans.stats!.CR!).toBeCloseTo(0.5, 6);
    expect(trans.stats!.RES!).toBeCloseTo(0.35, 9);

    const seele = b.st.units[1];
    seele.hp = seele.maxHp;
    b.ctx.touch(1);
    const seeleMax = seele.maxHp;
    const enBefore = b.st.units[0].energy;
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    expect(seele.maxHp - seele.hp).toBeCloseTo(0.05 * seeleMax, 3); // 5% drain (not 4%)
    const main = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '寒川映月')!;
    expect(num(main, 'base')).toBeCloseTo(maxHp * 1.5, 4);
    expect(b.st.units[0].energy).toBeCloseTo(enBefore + 8, 5); // A4: +8 Energy after 寒川映月
    const moon = b.ctx.status(0, 'jl:moon')!;
    expect(moon.stacks).toBe(1);
    expect(moon.stats!.CD!).toBeCloseTo(0.44, 6);
    expect(b.ctx.status(0, 'jl:atk')).toBeUndefined(); // enhanced drain gives 月色 instead of ATK
    expect(state.syzygy).toBe(2);

    // Two more enhanced skills: month stacks to 3, then 朔望 hits 0 and exits 轉魄 (月色 removed).
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    expect(b.ctx.status(0, 'jl:moon')!.stacks).toBe(2);
    expect(state.syzygy).toBe(1);
    kit.abilities.enhanced.use(b.ctx, 0, [enemyIdx]);
    expect(state.transient).toBe(false);
    expect(b.ctx.status(0, 'jl:moon')).toBeUndefined();
    expect(b.ctx.status(0, 'jl:transient')).toBeUndefined();
  });

  it('ult is HP-scaling (180%/90%), technique Freeze DoT is 80% max HP, and 20 ally hits/life-loss stacks grant +1 朔望; A6 overflow grants 25% DEF ignore on the next attack', () => {
    const b = make({ characterId: '1212' }, [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]);
    const maxHp = b.st.units[0].maxHp;
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, [1]);
    const main = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '曇華生滅，天河瀉夢')!;
    expect(num(main, 'base')).toBeCloseTo(maxHp * 1.8, 4);
    const adj = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('曇華生滅，天河瀉夢·相鄰'))!;
    expect(num(adj, 'base')).toBeCloseTo(maxHp * 0.9, 4);

    const tech = make({ characterId: '1212', technique: true });
    const frozen = tech.ctx.status(1, 'jl:techFreeze')!;
    expect(frozen.dot!.scaling!.HP!).toBeCloseTo(0.8, 9);
    expect(frozen.dot!.scaling!.ATK).toBeUndefined();

    // 20 accumulated hits → +1 朔望.
    const c = make({ characterId: '1212' });
    const cs = c.st.units[0].mods[0] as { syzygy: number; hitCount: number };
    cs.hitCount = 19;
    c.ctx.hit(1, 0, { element: 'Fire', kind: 'dot', scaling: { ATK: 0.1 } }); // DoT damage on Jingliu counts 1
    expect(cs.syzygy).toBe(1);
    expect(cs.hitCount).toBe(0);

    // A6: gaining 朔望 while at max (4) prepares a 25% DEF-ignore next attack.
    const p = make({ characterId: '1212' });
    const ps = p.st.units[0].mods[0] as { syzygy: number; penReady: boolean };
    ps.syzygy = 4;
    p.defs[0].kit.abilities.ult.use(p.ctx, 0, [1]); // gains 1 at cap → penReady
    expect(ps.penReady).toBe(true);
    const def = p.ctx.stats(1).DEF!;
    p.defs[0].kit.abilities.basic.use(p.ctx, 0, [1]);
    expect(ps.penReady).toBe(false);
    const penHit = p.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '流影方暉')!;
    const ctrl = make({ characterId: '1212' });
    ctrl.defs[0].kit.abilities.basic.use(ctrl.ctx, 0, [1]);
    const noPenHit = ctrl.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '流影方暉')!;
    // Compare the DEF zone (entering 轉魄 from the overflow also changes CRIT Rate, so raw damage is not comparable).
    expect(num(penHit, 'defMulti') / num(noPenHit, 'defMulti')).toBeCloseTo((def + 1000) / (def * 0.75 + 1000), 4);
  });
});

describe('Sparkle 加強', () => {
  it('skill grants a 2-turn CD buff and costs SP manually; battle start & skill grant +15% SPD (E1); E1 keeps 謎詭 at 3 turns with +40% ATK', () => {
    const b = make({ characterId: '1306', eidolon: 1 });
    expect(b.ctx.status(0, 'sparkle:e1')!.stats!.SPD_P!).toBeCloseTo(0.15, 9);
    const opts = b.defs[0].kit.options!(b.ctx, 0);
    expect(opts.some((o) => o.ability === 'skillEnh')).toBe(true);
    expect(opts.some((o) => o.ability === 'skill')).toBe(false);
    const cd = b.ctx.stats(0).CD!;
    b.st.sp = 3;
    b.defs[0].kit.abilities.skillEnh.use(b.ctx, 0, [0]);
    expect(b.st.sp).toBe(2);
    const buff = b.ctx.status(0, 'sparkle:skill')!;
    expect(buff.remaining).toBe(2);
    expect(buff.stats!.CD!).toBeCloseTo(0.24 * cd + 0.45, 9);

    b.st.units[0].energy = 110;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const cipher = b.ctx.status(0, 'sparkle:cipher')!;
    expect(cipher.remaining).toBe(3);
    expect(cipher.stats!.ATK_P!).toBeCloseTo(0.4, 9);
  });

  it('ult restores 6 SP and stores overflow up to 10, refilling at turn ends; talent applies 幻相 (4% VULN per stack, E2 also -10% DEF) to all enemies; cipher spenders add +6% more per stack', () => {
    const b = make({ characterId: '1306', eidolon: 2 });
    b.st.sp = 6; // cap is 7 (5 + 2)
    b.st.units[0].energy = 110;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.st.sp).toBe(7);
    const state = b.st.units[0].mods[0] as { overflow: number };
    expect(state.overflow).toBe(5); // restored 6, only 1 fit
    // Sparkle acts (skillEnh spends 1 SP); at her turn end the stored point refills to the cap.
    const r = advance(b, autoDriver({ ults: 'never' }));
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'skillEnh' });
    expect(b.st.sp).toBe(7); // 7 - 1 (skill) + 1 (overflow refill at turn end)
    expect(state.overflow).toBe(4);
    const phantom = b.ctx.status(1, 'sparkle:phantom')!;
    expect(phantom.stats!.VULN!).toBeCloseTo(0.04, 9);
    expect(phantom.stats!.DEF_P!).toBeCloseTo(-0.1, 9);
    expect(phantom.stacks).toBe(1);
    // Sparkle held 謎詭 when she spent → the cipher bonus stack is applied too.
    const plus = b.ctx.status(1, 'sparkle:phantomPlus')!;
    expect(plus.stats!.VULN!).toBeCloseTo(0.06, 9);
    expect(plus.stacks).toBe(1);
  });

  it('A6: all allies +45% ATK and holders of the skill CD buff get +10% RES PEN; A2: holders spending SP restore Energy; A4: 3 SP in one turn makes the next skill free; technique adds +20 Energy', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1306', enhanced: true, eidolon: 2, technique: false },
          { characterId: '1102', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    expect(b.ctx.stats(0).ATK_P!).toBeCloseTo(0.45, 9); // enhanced 夜想曲 replaces the 15%/Quantum tiers
    expect(b.ctx.stats(1).ATK_P!).toBeCloseTo(0.28 + 0.45, 9); // Seele trace 28% + 45%
    expect(b.ctx.stats(1).RES_PEN ?? 0).toBeCloseTo(0, 9);
    // Give Seele the skill CD buff → RES PEN +10%.
    b.defs[0].kit.abilities.skillEnh.use(b.ctx, 0, [1]);
    expect(b.ctx.stats(1).RES_PEN!).toBeCloseTo(0.1, 9);
    const eBefore = b.st.units[0].energy;
    advance(b, autoDriver({ ults: 'never' })); // Seele's turn: she uses a skill (holds the buff & spends 1 SP)
    expect(b.st.units[0].energy).toBeCloseTo(eBefore + 1, 6); // A2: +1 Energy per SP spent by a buffed ally

    // A4: 3 SP spent within one turn → next skill costs 0 SP.
    const a4 = make({ characterId: '1306' });
    const s4 = a4.st.units[0].mods[0] as { freeSkill: boolean; turnSpent: number };
    a4.st.sp = 5;
    a4.ctx.changeSp(-1, 0);
    a4.ctx.changeSp(-1, 0);
    a4.ctx.changeSp(-1, 0);
    expect(s4.freeSkill).toBe(true);
    const spBefore = a4.st.sp;
    a4.defs[0].kit.abilities.skillEnh.use(a4.ctx, 0, [0]);
    expect(a4.st.sp).toBe(spBefore);
    expect(s4.freeSkill).toBe(false);

    // Technique: 3 SP + 20 Energy.
    const t = createSimulation({ team: [{ characterId: '1306', enhanced: true, technique: true }], enemies: [enemyDef()] }, { log: true });
    expect(t.st.sp).toBe(6);
    expect(t.st.units[0].energy).toBeCloseTo(110 * 0.5 + 20, 6);
  });
});
