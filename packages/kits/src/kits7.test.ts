import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type Driver } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const relicEhr = (value = 0.5) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const safeBasic = (): Driver => ({ ults: () => [], action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }) });

describe('Huohuo kit (禳命 healing aura, energy restore ult, E1/E2/E4/E6, enhanced)', () => {
  it('skill heals the target and its neighbours, cleanses 1 debuff from the main target, and grants 禳命 (2 turns, cleanse counter 6)', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false, skillLevels: { skill: 1 } },
          { characterId: '1102', technique: false },
          { characterId: '1106', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { renlingLeft: number; cleanseLeft: number };
    const fxMax = b.st.units[0].maxHp;
    // Skill Lv 1: main 14% max HP + 140; adjacent 11.2% max HP + 112.
    const mainHeal = 0.14 * fxMax + 140;
    const adjHeal = 0.112 * fxMax + 112;
    const maxSeele = b.st.units[1].maxHp;
    const maxPela = b.st.units[2].maxHp;
    b.st.units[0].hp = 50;
    b.st.units[1].hp = 20;
    b.st.units[2].hp = 50;
    for (const i of [0, 1, 2]) b.ctx.touch(i);
    b.ctx.apply(1, { id: 'test:burn', name: '灼燒', kind: 'debuff' }, 2);
    expect(maxSeele).toBeGreaterThan(mainHeal);
    expect(maxPela).toBeGreaterThan(adjHeal);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(b.st.units[1].hp).toBeCloseTo(20 + mainHeal, 3);
    expect(b.st.units[0].hp).toBeCloseTo(50 + adjHeal, 3);
    expect(b.st.units[2].hp).toBeCloseTo(50 + adjHeal, 3);
    expect(b.ctx.status(1, 'test:burn')).toBeUndefined(); // cleansed
    expect(state.renlingLeft).toBe(2);
    expect(state.cleanseLeft).toBe(6);
    expect(b.ctx.status(0, 'huo:renling')).toBeTruthy();
  });

  it('禳命: heals on ally turn start / ally ultimate, also heals every ally at ≤50% HP, cleanses 1 debuff per talent heal (6 charges, spent only when a debuff is removed) and restores 1 Energy per heal (A3)', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false },
          { characterId: '1102', technique: false },
          { characterId: '1106', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { renlingLeft: number; cleanseLeft: number };
    const fxMax = b.st.units[0].maxHp;
    const heal = 0.045 * fxMax + 120; // talent Lv10: 4.5% max HP + 120
    const seeleMax = b.st.units[1].maxHp;
    const pelaMax = b.st.units[2].maxHp;
    b.st.units[1].hp = seeleMax - 260;
    b.st.units[2].hp = pelaMax * 0.3; // ≤50% → extra heal
    b.ctx.touch(1);
    b.ctx.touch(2);
    b.ctx.apply(1, { id: 'test:debuff', name: '測試減益', kind: 'debuff' }, 2);
    const e0 = b.st.units[0].energy; // 70
    expect(state.cleanseLeft).toBe(6);
    advance(b, autoDriver({ ults: 'never' })); // Seele's turn starts (SPD 115) → 禳命 triggers for Seele + Pela (≤50%)
    expect(b.st.units[1].hp).toBeCloseTo(seeleMax - 260 + heal, 3);
    expect(b.st.units[2].hp).toBeCloseTo(pelaMax * 0.3 + heal, 3);
    expect(b.ctx.status(1, 'test:debuff')).toBeUndefined(); // cleansed by the first heal
    expect(state.cleanseLeft).toBe(5); // Pela's debuff-free heal did not spend a cleanse charge
    expect(b.st.units[0].energy).toBeCloseTo(e0 + 2, 6); // A3: +1 Energy per talent heal

    // Ally ultimate triggers 禳命 too.
    const u = createSimulation(
      { team: [{ characterId: '1217', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true },
    );
    const uMax = u.st.units[1].maxHp;
    u.st.units[1].hp = 0.6 * uMax; // above 50%: only the trigger heal, no ≤50% heal
    u.ctx.touch(1);
    u.st.units[1].energy = 120;
    advance(u, { ults: () => [{ ability: 'ult', targets: [2], unit: 1 }], action: () => { throw new Error('x'); } });
    expect(u.st.units[1].hp).toBeCloseTo(0.6 * uMax + 0.045 * u.st.units[0].maxHp + 120, 3);
  });

  it('禳命 cleanse: six dispels per 禳命, later talent heals still heal without dispelling, and re-gaining 禳命 refreshes the count', () => {
    const b = createSimulation(
      { team: [{ characterId: '1217', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { renlingLeft: number; cleanseLeft: number };
    expect(state.cleanseLeft).toBe(6);
    // Huohuo is an ally target too: her own ultimate event triggers 禳命 on herself.
    const trigger = (): void => {
      b.ctx.apply(0, { id: 'test:debuff', name: '測試減益', kind: 'debuff' }, 2);
      b.ctx.emit({ type: 'ult', unit: 0, targets: [] });
    };
    for (let n = 0; n < 6; n++) {
      trigger();
      expect(b.ctx.status(0, 'test:debuff')).toBeUndefined();
    }
    expect(state.cleanseLeft).toBe(0);
    b.st.units[0].hp = 100;
    trigger();
    expect(b.ctx.status(0, 'test:debuff')).toBeDefined(); // charges exhausted: no dispel…
    expect(b.st.units[0].hp).toBeGreaterThan(100); // …but the talent still heals
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(state.cleanseLeft).toBe(6); // re-gaining 禳命 refreshes the count
    trigger();
    expect(b.ctx.status(0, 'test:debuff')).toBeUndefined();
    expect(state.cleanseLeft).toBe(5);
  });

  it('unenhanced 禳命 judges the ≤50% targets when it triggers (a low-HP triggering ally is healed twice); the enhanced talent judges afterwards (随后)', () => {
    const setup = (enhanced?: boolean) => {
      const b = createSimulation(
        { team: [{ characterId: '1217', technique: false, enhanced }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
        { log: true },
      );
      const heal = 0.045 * b.st.units[0].maxHp + 120; // talent Lv10
      // Seele just below 50%: one heal lifts her above it.
      b.st.units[1].hp = 0.5 * b.st.units[1].maxHp - 0.6 * heal;
      b.ctx.touch(1);
      return { b, heal };
    };
    const base = setup();
    base.b.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(base.b.st.units[1].hp).toBeCloseTo(0.5 * base.b.st.units[1].maxHp + 1.4 * base.heal, 3); // two heals (同时)
    const enh = setup(true);
    enh.b.ctx.emit({ type: 'turnStart', unit: 1, extra: false });
    expect(enh.b.st.units[1].hp).toBeCloseTo(0.5 * enh.b.st.units[1].maxHp + 0.4 * enh.heal, 3); // one heal: above 50% afterwards
  });

  it('ultimate restores 20% of each ally\'s max Energy (except Huohuo) and grants +40% ATK for 2 turns', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', technique: false },
          { characterId: '1102', technique: false },
          { characterId: '1106', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    b.st.units[0].energy = 140;
    b.st.units[1].energy = 10;
    b.st.units[2].energy = 10;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.st.units[1].energy).toBeCloseTo(10 + 0.2 * 120, 5);
    expect(b.st.units[2].energy).toBeCloseTo(10 + 0.2 * 110, 5);
    expect(b.ctx.status(1, 'huo:ult')!.stats!.ATK_P!).toBeCloseTo(0.4, 9);
    expect(b.ctx.status(1, 'huo:ult')!.remaining).toBe(2);
    expect(b.ctx.status(2, 'huo:ult')!.stats!.ATK_P!).toBeCloseTo(0.4, 9);
    expect(b.ctx.status(0, 'huo:ult')).toBeUndefined();
  });

  it('禳命 lasts until its counter runs out at Huohuo\'s own turn start; E1 extends it and gives +12% SPD; E2 prevents lethal damage once (50% heal); E4/E6 boost healing and grant +50% DMG', () => {
    // Base duration: battleStart 1 turn → gone at her first turn start.
    const base = createSimulation({ team: [{ characterId: '1217', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    expect((base.st.units[0].mods[0] as { renlingLeft: number }).renlingLeft).toBe(1);
    let gone = false;
    for (let n = 0; n < 10 && !gone; n++) {
      const r = advance(base, safeBasic());
      if (r.kind !== 'done' && r.unit === 0) gone = true;
    }
    expect(base.ctx.status(0, 'huo:renling')).toBeUndefined();

    // E1: duration +1 and +12% SPD for all allies while 禳命 is up.
    const e1 = createSimulation({ team: [{ characterId: '1217', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    expect((e1.st.units[0].mods[0] as { renlingLeft: number }).renlingLeft).toBe(2);
    const huohuoBase = getCharacter('1217')!.stats.SPD;
    const huohuoFlat = getCharacter('1217')!.traces.SPD_F ?? 0;
    // % SPD scales base SPD only; flat SPD from traces is added afterwards.
    expect(e1.ctx.stats(0).SPD!).toBeCloseTo(huohuoBase * 1.12 + huohuoFlat, 4);
    expect(e1.ctx.stats(1).SPD!).toBeCloseTo(115 * 1.12, 4);
    e1.defs[0].kit.abilities.skill.use(e1.ctx, 0, [1]);
    expect((e1.st.units[0].mods[0] as { renlingLeft: number }).renlingLeft).toBe(3);

    // E2: lethal hit on an ally is prevented once (heals 50% max HP, shortens 禳命).
    const e2 = createSimulation({ team: [{ characterId: '1217', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const s2 = e2.st.units[0].mods[0] as { e2Uses: number; renlingLeft: number };
    e2.st.units[1].hp = 0.1 * e2.st.units[1].maxHp;
    e2.ctx.touch(1);
    e2.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(e2.st.units[1].alive).toBe(true);
    expect(e2.st.units[1].hp).toBeCloseTo(0.5 * e2.st.units[1].maxHp, 3);
    expect(s2.e2Uses).toBe(1);
    // E2 includes E1, so 禳命 started at 2 turns and is shortened to 1 (still active).
    expect(s2.renlingLeft).toBe(1);
    expect(e2.ctx.status(0, 'huo:renling')).toBeTruthy();

    // E4: healing scales up with missing HP (up to +80%); E6: healed allies gain +50% DMG 2 turns.
    const e6 = createSimulation({ team: [{ characterId: '1217', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const e6Max = e6.st.units[0].maxHp;
    // E6 includes E3: talent Lv 12 → 4.8% max HP + 133.5.
    const baseHeal = 0.048 * e6Max + 133.5;
    e6.st.units[1].hp = 0.6 * e6.st.units[1].maxHp;
    e6.ctx.touch(1);
    const hp0 = e6.st.units[1].hp;
    advance(e6, safeBasic()); // Seele turn start: one trigger heal with E4 bonus (0.4 missing HP → +32%); above 50%, so no second heal
    const healed = e6.st.units[1].hp - hp0;
    expect(healed).toBeCloseTo(baseHeal * (1 + 0.8 * 0.4), 2);
    expect(e6.ctx.status(1, 'huo:e6')!.stats!.DMG_P!).toBeCloseTo(0.5, 9);
  });

  it('enhanced: battle start grants 30 Energy and 2-turn 禳命; talent also heals the lowest-HP ally; ult refreshes 禳命 and gives +24% more ATK to allies with ≥160 max Energy', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1217', enhanced: true, technique: false },
          { characterId: '1309', technique: false }, // Robin: max Energy 160
          { characterId: '1102', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { renlingLeft: number };
    expect(b.st.units[0].energy).toBeCloseTo(140 * 0.5 + 30, 5);
    expect(state.renlingLeft).toBe(2);
    const fxMax = b.st.units[0].maxHp;
    const heal = 0.045 * fxMax + 120;
    // Robin at 90% HP, Seele at 70% (lowest % but above 50%): the enhanced talent also heals the lowest-HP ally.
    b.st.units[1].hp = b.st.units[1].maxHp - 300;
    b.st.units[2].hp = b.st.units[2].maxHp * 0.7;
    b.ctx.touch(1);
    b.ctx.touch(2);
    const seeleMax = b.st.units[2].maxHp;
    advance(b, safeBasic()); // Robin's turn starts first (SPD 107 > 100): heals Robin and lowest-HP Seele
    expect(b.st.units[1].hp).toBeCloseTo(b.st.units[1].maxHp - 300 + heal, 3);
    expect(b.st.units[2].hp).toBeCloseTo(seeleMax * 0.7 + heal, 3);

    // Ult: refreshes 禳命 to 3 turns; ATK +40% (+24% for Robin's 160 max Energy) and 20% Energy restore.
    b.st.units[0].energy = 140;
    b.st.units[1].energy = 10;
    b.st.units[2].energy = 10;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(state.renlingLeft).toBe(3);
    expect(b.ctx.status(1, 'huo:ult')!.stats!.ATK_P!).toBeCloseTo(0.4 + 0.24, 9);
    expect(b.ctx.status(2, 'huo:ult')!.stats!.ATK_P!).toBeCloseTo(0.4, 9);
    expect(b.st.units[1].energy).toBeCloseTo(10 + 0.2 * 160, 5);
    expect(b.st.units[2].energy).toBeCloseTo(10 + 0.2 * 120, 5);
  });

  it('technique lowers all enemies\' ATK by 25% for 2 turns', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1217', technique: true, relics: relicEhr(0.5) }],
        enemies: [enemyDef('501211002', { count: 2 })],
      },
      { log: true },
    );
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    for (const t of [e0, e0 + 1]) {
      expect(b.ctx.status(t, 'huo:tech')!.stats!.ATK_P!).toBeCloseTo(-0.25, 9);
      expect(b.ctx.status(t, 'huo:tech')!.remaining).toBe(2);
    }
  });
});

describe('Silver Wolf kit (weakness implant, bugs, ult, E1/E2/E4/E6, enhanced)', () => {
  it('skill implants a team-element weakness (one per enemy), lowers that element\'s RES by 20%, applies all-type RES −10% and deals 196% ATK', () => {
    const b = createSimulation(
      { team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }, { characterId: '1003', technique: false }], enemies: [enemyDef()] }, // Himeko = Fire, enemy weak to Lightning/Quantum/Imaginary
      { log: true },
    );
    const enemyIdx = 2;
    const atk = b.ctx.stats(0).ATK!;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    expect(b.st.units[enemyIdx].extraWeaknesses).toEqual(['Fire']);
    const weak = b.ctx.status(enemyIdx, 'sw:weak')!;
    expect(weak.stats!.Fire_RES_PEN!).toBeCloseTo(0.2, 9);
    expect(weak.remaining).toBe(3); // 2 + 1 (行跡·注入)
    const allres = b.ctx.status(enemyIdx, 'sw:allres')!;
    expect(allres.stats!.RES_PEN!).toBeCloseTo(0.1, 9);
    expect(allres.remaining).toBe(2);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '是否允許更改？')!;
    expect(num(hit, 'base')).toBeCloseTo(atk * 1.96, 4);
    // The implanted Fire weakness now lets Fire toughness damage apply at full rate.
    const before = b.st.units[enemyIdx].toughness;
    b.ctx.toughness(1, enemyIdx, 10, 'Fire');
    expect(b.st.units[enemyIdx].toughness).toBeCloseTo(before - 10, 6);

    // 行跡·旁注: ≥3 debuffs on the target → all-type RES shred 13% instead of 10%.
    const c = createSimulation({ team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }, { characterId: '1003', technique: false }], enemies: [enemyDef()] }, { log: true });
    for (let k = 0; k < 3; k++) c.ctx.apply(2, { id: `test:d${k}`, name: '減益', kind: 'debuff' }, 2);
    c.defs[0].kit.abilities.skill.use(c.ctx, 0, [2]);
    expect(c.ctx.status(2, 'sw:allres')!.stats!.RES_PEN!).toBeCloseTo(0.13, 9);

    // Implanting an original weakness (Quantum via a Quantum ally, enemy already weak to Quantum): no RES shred.
    const q = createSimulation({ team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    q.defs[0].kit.abilities.skill.use(q.ctx, 0, [2]);
    // Native Quantum is already listed on the enemy, so no redundant extraWeakness is stored by Silver Wolf.
    expect(q.defs[2].enemy!.weaknesses).toContain('Quantum');
    expect(q.st.units[2].extraWeaknesses).toEqual([]);
    expect(q.ctx.status(2, 'sw:weak')).toBeUndefined();
  });

  it('ult: DEF −45% for 3 turns and 380% ATK Quantum damage; E1/E4 count debuffs on ult targets (max 5), E2 lowers enemy Effect RES by 20%, E6 adds +20% DMG per debuff', () => {
    const b = createSimulation({ team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true });
    const atk = b.ctx.stats(0).ATK!;
    const def0 = b.ctx.stats(1).DEF!;
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, [1]);
    const dd = b.ctx.status(1, 'sw:defdown')!;
    expect(dd.stats!.DEF_P!).toBeCloseTo(-0.45, 9);
    expect(dd.remaining).toBe(3);
    expect(b.ctx.stats(1).DEF!).toBeCloseTo(def0 * 0.55, 4);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('帳號封鎖'))!;
    expect(num(hit, 'base')).toBeCloseTo(atk * 3.8, 4);

    // E2: enemies enter with −20% Effect RES.
    const e2 = createSimulation({ team: [{ characterId: '1006', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true });
    expect(e2.ctx.status(1, 'sw:e2')!.stats!.EFFECT_RES_DOWN!).toBeCloseTo(0.2, 9);

    // E6: +20% DMG per debuff on the target (max +100%).
    const e6 = createSimulation({ team: [{ characterId: '1006', technique: false, eidolon: 6, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true });
    for (let k = 0; k < 6; k++) e6.ctx.apply(1, { id: `test:d${k}`, name: '減益', kind: 'debuff' }, 1);
    const h = e6.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(h.breakdown.dmgBoost).toBeCloseTo(0.08 + 1.0, 6); // Quantum DMG trace 8% + capped E6 100%

    // E1/E4: ult with 4 pre-existing debuffs → E1 restores 7 Energy per debuff and E4 fires extra hits.
    const b4 = createSimulation({ team: [{ characterId: '1006', technique: false, eidolon: 4, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true, seed: 1 });
    for (let k = 0; k < 3; k++) b4.ctx.apply(1, { id: `test:d${k}`, name: '減益', kind: 'debuff' }, 1);
    b4.st.units[0].energy = 110;
    advance(b4, { ults: () => [{ ability: 'ult', targets: [1], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b4.st.units[0].energy).toBeGreaterThan(0); // E1 restored energy after the ult spent the bar
    expect(logText(b4)).toContain('星魂1·社會工程');
    const extra = b4.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === '反彈端口');
    expect(extra.length).toBeGreaterThanOrEqual(3);
    expect(extra.length).toBeLessThanOrEqual(5);
    expect(num(extra[0], 'base')).toBeCloseTo(b4.ctx.stats(0).ATK! * 0.2, 3);
  });

  it('talent implants random 缺陷 (ATK −10% / DEF −8% / SPD −6%, 4 turns) after attacks; breaking a weakness has a 65% base chance to implant one too', () => {
    const b = createSimulation({ team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true, seed: 1 });
    for (let n = 0; n < 10; n++) {
      b.defs[0].kit.abilities.basic.use(b.ctx, 0, [1]);
      if (b.st.units[1].statuses.some((s) => s.id.startsWith('sw:bug'))) break;
    }
    const bug = b.st.units[1].statuses.find((s) => s.id.startsWith('sw:bug'))!;
    expect(bug).toBeTruthy();
    expect(bug.remaining).toBe(4); // 3 + 1 (行跡·生成)
    if (bug.id === 'sw:bugAtk') expect(bug.stats!.ATK_P!).toBeCloseTo(-0.1, 9);
    if (bug.id === 'sw:bugDef') expect(bug.stats!.DEF_P!).toBeCloseTo(-0.08, 9);
    if (bug.id === 'sw:bugSpd') expect(bug.stats!.SPD_P!).toBeCloseTo(-0.06, 9);

    // Break trigger: over several seeds, at least one implants a defect.
    let hits = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const c = createSimulation({ team: [{ characterId: '1006', technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: false, seed });
      c.ctx.toughness(0, 1, 100, 'Quantum', true);
      if (c.st.units[1].statuses.some((s) => s.id.startsWith('sw:bug'))) hits++;
    }
    expect(hits).toBeGreaterThan(0);
    expect(hits).toBeLessThan(12);
  });

  it('technique: 80% ATK Quantum to all enemies, reduces toughness ignoring weakness, and breaks with Quantum break effects', () => {
    // Enemy 1002011 (冰锋) is weak to Fire/Lightning, not Quantum; tactic must still cut toughness by 20.
    const b = createSimulation({ team: [{ characterId: '1006', technique: true }], enemies: [enemyDef('1002011', { count: 2 })] }, { log: true });
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'kind') === 'technique')!;
    expect(num(hit, 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 0.8, 4);
    for (const t of [e0, e0 + 1]) {
      expect(b.st.units[t].hp).toBeLessThan(b.st.units[t].maxHp);
      expect(b.st.units[t].toughness).toBeLessThan(30); // 20 toughness cut despite not being Quantum-weak
    }
  });

  it('enhanced: skill favours the 1st slot ally\'s element (120% base chance, 13% all-RES shred, 3 turns); ult hits all enemies; 注入 gives start/turn Energy; 旁注 converts EHR into ATK; death transfers the weakness', () => {
    // Priority: first ally Pela (Ice) → enemy 1002011 weak to Fire/Lightning only → Ice implanted.
    const b = createSimulation(
      {
        team: [
          { characterId: '1106', technique: false },
          { characterId: '1006', enhanced: true, technique: false, relics: relicEhr(0.5) },
        ],
        enemies: [enemyDef('1002011')],
      },
      { log: true },
    );
    const enemyIdx = 2;
    expect(b.st.units[1].energy).toBeCloseTo(110 * 0.5 + 20, 5); // 行跡·注入: +20 Energy at battle start
    b.defs[1].kit.abilities.skill.use(b.ctx, 1, [enemyIdx]);
    expect(b.st.units[enemyIdx].extraWeaknesses).toEqual(['Ice']);
    const weak = b.ctx.status(enemyIdx, 'sw:weak')!;
    expect(weak.stats!.Ice_RES_PEN!).toBeCloseTo(0.2, 9);
    expect(weak.remaining).toBe(3);
    expect(b.ctx.status(enemyIdx, 'sw:allres')!.stats!.RES_PEN!).toBeCloseTo(0.13, 9);
    expect(b.ctx.status(enemyIdx, 'sw:allres')!.remaining).toBe(2);

    // Enhanced ult: AoE DEF −45% (120% base chance) + 380% ATK to all enemies.
    const u = createSimulation({ team: [{ characterId: '1006', enhanced: true, technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef('501211002', { count: 2 })] }, { log: true });
    const atk = u.ctx.stats(0).ATK!;
    const ei = u.defs.findIndex((d) => d.side === 'enemy');
    u.defs[0].kit.abilities.ult.use(u.ctx, 0, []);
    for (const t of [ei, ei + 1]) {
      expect(u.ctx.status(t, 'sw:defdown')!.stats!.DEF_P!).toBeCloseTo(-0.45, 9);
      expect(u.st.units[t].hp).toBeLessThan(u.st.units[t].maxHp);
    }
    const ultHits = u.st.log.filter((e) => e.kind === 'hit' && str(e, 'name').includes('帳號封鎖'));
    expect(ultHits.length).toBe(2);
    // 旁注 also boosts the enhanced ultimate: EHR 68% → +50% ATK (base multiplier).
    const uBoost = Math.min(0.5, Math.floor(((u.ctx.stats(0).EHR ?? 0) + 1e-9) / 0.1) * 0.1);
    expect(uBoost).toBeCloseTo(0.5, 9);
    expect(num(ultHits[0], 'base')).toBeCloseTo((atk + uBoost * u.defs[0].base.ATK) * 3.8, 3);

    // 旁注: EHR 0.18 trace + 0.5 relic = 0.68 → +50% (cap) ATK on ATK-scaled hits.
    const p = createSimulation({ team: [{ characterId: '1006', enhanced: true, technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true });
    const atkP = p.ctx.stats(0).ATK!;
    const baseAtk = p.defs[0].base.ATK;
    p.defs[0].kit.abilities.basic.use(p.ctx, 0, [1]);
    const bh = p.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '|系統警告|')!;
    expect(num(bh, 'base')).toBeCloseTo(atkP + 0.5 * baseAtk, 3);

    // 注入: +5 Energy at Silver Wolf's own turn start.
    const t5 = createSimulation({ team: [{ characterId: '1006', enhanced: true, technique: false }], enemies: [enemyDef()] }, { log: true });
    advance(t5, safeBasic());
    expect(logText(t5)).toContain('行跡·注入');

    // Enhanced talent: 100% base chance to implant a bug on attack; DEF bug is 12%.
    const t = createSimulation({ team: [{ characterId: '1006', enhanced: true, technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef()] }, { log: true, seed: 1 });
    t.defs[0].kit.abilities.basic.use(t.ctx, 0, [1]);
    const bugs = t.st.units[1].statuses.filter((s) => s.id.startsWith('sw:bug'));
    expect(bugs.length).toBe(1);
    if (bugs[0].id === 'sw:bugDef') expect(bugs[0].stats!.DEF_P!).toBeCloseTo(-0.12, 9);

    // Weakness transfer on death: Fire implanted on enemy 1 transfers to enemy 2 (priority target).
    const tr = createSimulation(
      {
        team: [
          { characterId: '1006', enhanced: true, technique: false, relics: relicEhr(0.5) },
          { characterId: '1003', technique: false },
        ],
        enemies: [enemyDef('501211002', { count: 2 })],
      },
      { log: true },
    );
    const eA = 2;
    const eB = 3;
    tr.defs[0].kit.abilities.skill.use(tr.ctx, 0, [eA]);
    expect(tr.st.units[eA].extraWeaknesses).toEqual(['Fire']);
    tr.ctx.attack(1, eA, { element: 'Fire', kind: 'basic', baseOverride: 1e12 }, 'basic', 'kill');
    expect(tr.st.units[eA].alive).toBe(false);
    expect(tr.st.units[eB].extraWeaknesses).toEqual(['Fire']);
    expect(tr.ctx.status(eB, 'sw:weak')!.stats!.Fire_RES_PEN!).toBeCloseTo(0.2, 9);
  });
});
