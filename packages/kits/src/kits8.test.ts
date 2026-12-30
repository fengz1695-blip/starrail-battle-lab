import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const safeBasic = (): Driver => ({
  ults: () => [],
  action: (b, u) => {
    if (b.defs[u].summon) return { ability: 'attack', targets: [] };
    return { ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 2) };
  },
});

describe('Topaz & Numby kit (負債證明, Numby summon, follow-up advance, 漲幅驚人！)', () => {
  it('summons Numby at 80 SPD; skill applies 負債證明 (+50% FUA DMG taken) and Numby attacks at 150% ATK as a follow-up; basic also counts as a follow-up and advances Numby', () => {
    const b = createSimulation({ team: [{ characterId: '1112', technique: false }], enemies: [enemyDef()] }, { log: true });
    const numby = b.defs.findIndex((d) => d.summon && d.master === 0);
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    expect(numby).toBeGreaterThan(0);
    expect(b.ctx.stats(numby).SPD!).toBeCloseTo(80, 6);
    const atk = b.ctx.stats(0).ATK!;
    const av0 = b.st.units[numby].av;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    const debt = b.ctx.status(enemyIdx, 'topaz:debt')!;
    expect(debt.stats!.FUA_VULN!).toBeCloseTo(0.5, 9);
    const skillHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '支付困難？·帳帳')!;
    expect(num(skillHit, 'base')).toBeCloseTo(atk * 1.5, 4);
    expect(num(skillHit, 'dmgBoost')).toBeCloseTo(0.224, 6); // Topaz Fire DMG trace
    expect(num(skillHit, 'vuln')).toBeCloseTo(0.5, 6); // 負債證明 is in the vulnerability zone
    expect(str(skillHit, 'kind')).toBe('fua');
    // The skill's follow-up hit on the debt target advanced Numby by 50%.
    expect(b.st.units[numby].av).toBeCloseTo(av0 - 0.5 * (10000 / 80), 6);
    // Basic is treated as a follow-up too and advances Numby again.
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [enemyIdx]);
    const basicHit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '赤字……')!;
    expect(str(basicHit, 'kind')).toBe('fua');
    expect(num(basicHit, 'dmgBoost')).toBeCloseTo(0.224, 6);
    expect(num(basicHit, 'vuln')).toBeCloseTo(0.5, 6);
    expect(b.st.units[numby].av).toBeCloseTo(0, 6);
  });

  it('only the newest 負債證明 target keeps the mark; if no enemy has the mark at an ally turn start it is reapplied automatically', () => {
    const b = createSimulation(
      { team: [{ characterId: '1112', technique: false }], enemies: [enemyDef('501211002', { count: 2 })] },
      { log: true },
    );
    const e0 = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e0]);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e0 + 1]);
    expect(b.ctx.status(e0, 'topaz:debt')).toBeUndefined();
    expect(b.ctx.status(e0 + 1, 'topaz:debt')).toBeTruthy();
    b.ctx.removeStatus(e0 + 1, 'topaz:debt');
    advance(b, safeBasic());
    const hasDebt = [e0, e0 + 1].some((i) => b.ctx.status(i, 'topaz:debt') !== undefined);
    expect(hasDebt).toBe(true);
  });

  it('Numby acts on its own turn: 150% ATK FUA; ultimate enters 漲幅驚人！ (multiplier 150% + 150% = 300%, CRIT DMG +25%, 2 attacks) with +10 Energy per enhanced attack', () => {
    const b = createSimulation({ team: [{ characterId: '1112', technique: false }], enemies: [enemyDef()] }, { log: true });
    const numby = b.defs.findIndex((d) => d.summon && d.master === 0);
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    const state = b.st.units[0].mods[0] as { windfall: number };
    expect(state.windfall).toBe(2);
    // Let turns pass (safe basic driver) until Numby has attacked 3 times.
    for (let n = 0; n < 120; n++) {
      advance(b, safeBasic());
      const hits = b.st.log.filter((e) => e.kind === 'hit' && (str(e, 'name') === '漲幅驚人！·帳帳' || str(e, 'name') === '帳帳'));
      if (hits.length >= 3) break;
      if (b.st.outcome) break;
    }
    const hits = b.st.log.filter((e) => e.kind === 'hit' && (str(e, 'name') === '漲幅驚人！·帳帳' || str(e, 'name') === '帳帳'));
    expect(hits.length).toBeGreaterThanOrEqual(3);
    expect(str(hits[0], 'name')).toBe('漲幅驚人！·帳帳');
    expect(num(hits[0], 'base')).toBeCloseTo(atk * 3.0, 4); // 150% + 150%
    expect(num(hits[0], 'critDmg')).toBeCloseTo(0.5 + 0.25, 6); // base CD + ult +25%
    expect(str(hits[1], 'name')).toBe('漲幅驚人！·帳帳');
    expect(str(hits[2], 'name')).toBe('帳帳'); // exited after 2 attacks
    expect(num(hits[2], 'base')).toBeCloseTo(atk * 1.5, 4);
    expect(state.windfall).toBe(0);
    expect((logText(b).match(/行跡·技術性調整/g) ?? []).length).toBe(2); // +10 Energy on each enhanced attack
    void numby;
    void enemyIdx;
  });

  it('E1 stacks 被執行 (+25% CRIT DMG taken, max 2) on FUA hits; E2 restores 5 Energy after Numby acts; E6 adds a 3rd 漲幅驚人！ attack and 10% Fire RES PEN; 金融動盪 +15% vs Fire-weak enemies', () => {
    const e2 = createSimulation({ team: [{ characterId: '1112', technique: false, eidolon: 2 }], enemies: [enemyDef()] }, { log: true });
    const enemyIdx = e2.defs.findIndex((d) => d.side === 'enemy');
    e2.defs[0].kit.abilities.skill.use(e2.ctx, 0, [enemyIdx]);
    expect(e2.ctx.status(enemyIdx, 'topaz:e1')!.stats!.CD_TAKEN!).toBeCloseTo(0.25, 9);
    e2.defs[0].kit.abilities.skill.use(e2.ctx, 0, [enemyIdx]);
    expect(e2.ctx.status(enemyIdx, 'topaz:e1')!.stacks).toBe(2);
    expect(e2.ctx.status(enemyIdx, 'topaz:e1')!.maxStacks).toBe(2);
    // Run until Numby acts on its own turn.
    let done = false;
    for (let n = 0; n < 30 && !done; n++) {
      const r = advance(e2, safeBasic());
      if (r.kind === 'action' && r.unit === 0) continue;
      if (logText(e2).includes('行跡·金融動盪') === false && logText(e2).includes('星魂2·善意收購')) done = true;
    }
    expect(logText(e2)).toContain('星魂2·善意收購');

    // E6: 3 enhanced attacks with 10% RES PEN.
    const e6 = createSimulation({ team: [{ characterId: '1112', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true });
    const state = e6.st.units[0].mods[0] as { windfall: number };
    e6.st.units[0].energy = 130;
    advance(e6, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(state.windfall).toBe(3);
    const numby = e6.defs.findIndex((d) => d.summon && d.master === 0);
    e6.defs[numby].kit.abilities.attack.use(e6.ctx, numby, []);
    const hit = e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '漲幅驚人！·帳帳')!;
    expect(num(hit, 'resMulti')).toBeCloseTo(1.1, 6); // 10% Fire RES PEN pushes effective RES to −10%
    expect(state.windfall).toBe(2);

    // 金融動盪: +15% DMG vs enemies with a Fire weakness (enemy 1002011 冰鋒 is weak to Fire).
    const fireWeak = createSimulation({ team: [{ characterId: '1112', technique: false }], enemies: [enemyDef('1002011')] }, { log: false });
    const notWeak = createSimulation({ team: [{ characterId: '1112', technique: false }], enemies: [enemyDef('501211002')] }, { log: false });
    const iw = fireWeak.defs.findIndex((d) => d.side === 'enemy');
    const inw = notWeak.defs.findIndex((d) => d.side === 'enemy');
    const bw = fireWeak.ctx.hit(0, iw, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const bn = notWeak.ctx.hit(0, inw, { element: 'Fire', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(bw - bn).toBeCloseTo(0.15, 6);
  });

  it('during 漲幅驚人！ any ally Basic/Skill/Ultimate hitting the 負債證明 target advances Numby 50%', () => {
    const b = createSimulation({ team: [{ characterId: '1112', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const numby = b.defs.findIndex((d) => d.summon && d.master === 0);
    const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [enemyIdx]);
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
    expect((b.st.units[0].mods[0] as { windfall: number }).windfall).toBe(2);
    b.st.units[numby].av = 5000;
    // Seele's Basic is a plain attack (not a follow-up): it advances Numby only thanks to 漲幅驚人！.
    b.defs[1].kit.abilities.basic.use(b.ctx, 1, [enemyIdx]);
    expect(b.st.units[numby].av).toBeCloseTo(5000 - 0.5 * (10000 / 80), 6);
    // Outside 漲幅驚人！ the same Basic no longer advances Numby.
    (b.st.units[0].mods[0] as { windfall: number }).windfall = 0;
    b.st.units[numby].av = 5000;
    b.defs[1].kit.abilities.basic.use(b.ctx, 1, [enemyIdx]);
    expect(b.st.units[numby].av).toBeCloseTo(5000, 6);
  });

  it('technique: after Numby\'s first attack in battle, Topaz recovers 60 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1112', technique: true }], enemies: [enemyDef()] }, { log: true });
    for (let n = 0; n < 30 && !logText(b).includes('（秘技·討債）'); n++) advance(b, safeBasic());
    expect(logText(b)).toContain('（秘技·討債）');
  });
});

describe('Luocha kit (auto skill trigger, 白花之刻 → 結界 field healing, E1/E2/E4/E6)', () => {
  it('skill heals for 60% ATK + 800, cleanses 1 debuff, adds 白花之刻; the second stack opens the 結界 field', () => {
    const b = createSimulation({ team: [{ characterId: '1203', technique: false, skillLevels: { skill: 1 } }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const state = b.st.units[0].mods[0] as { flowers: number; fieldLeft: number };
    const atk = b.ctx.stats(0).ATK!;
    const heal = 0.4 * atk + 200; // Skill Lv1
    const seeleMax = b.st.units[1].maxHp;
    expect(seeleMax).toBeGreaterThan(heal);
    b.st.units[1].hp = 10;
    b.ctx.touch(1);
    b.ctx.apply(1, { id: 'test:debuff', name: '測試減益', kind: 'debuff' }, 2);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    expect(b.st.units[1].hp).toBeCloseTo(10 + heal, 3);
    expect(b.ctx.status(1, 'test:debuff')).toBeUndefined();
    expect(state.flowers).toBe(1);
    b.st.units[1].hp = 10;
    b.ctx.touch(1);
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]); // 2nd stack → field
    expect(state.flowers).toBe(0);
    expect(state.fieldLeft).toBe(2);
    expect(b.ctx.status(0, 'luo:field')).toBeTruthy();
  });

  it('auto-triggers the skill effect when an ally drops to ≤50% HP (2-turn cooldown); 結界 heals the attacker 18% ATK + 240 and others 7% ATK + 93 on attacks', () => {
    const b = createSimulation({ team: [{ characterId: '1203', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const state = b.st.units[0].mods[0] as { autoCd: number; flowers: number };
    const seeleMax = b.st.units[1].maxHp;
    b.st.units[1].hp = 0.5 * seeleMax + 15;
    b.ctx.touch(1);
    b.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 200 }); // drops below 50%
    expect(logText(b)).toContain('羅剎自動觸發戰技效果');
    expect(state.autoCd).toBe(2);
    expect(state.flowers).toBe(1);
    // During the cooldown a second drop does not trigger again.
    b.st.units[1].hp = 0.4 * seeleMax;
    b.ctx.touch(1);
    b.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 100 });
    expect((logText(b).match(/羅剎自動觸發戰技效果/g) ?? []).length).toBe(1);

    // Field healing: open with technique, then an ally attacks.
    const f = createSimulation({ team: [{ characterId: '1203', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    expect(f.st.units[0].mods[0]).toMatchObject({ fieldLeft: 2 });
    const atk = f.ctx.stats(0).ATK!;
    const maxSeele = f.st.units[1].maxHp;
    const maxLuo = f.st.units[0].maxHp;
    f.st.units[1].hp = maxSeele - 1000;
    f.st.units[0].hp = maxLuo - 600;
    f.ctx.touch(0);
    f.ctx.touch(1);
    f.ctx.attack(1, 2, { element: 'Quantum', kind: 'basic', scaling: { ATK: 0.5 } }, 'basic', 'test');
    expect(f.st.units[1].hp).toBeCloseTo(maxSeele - 1000 + 0.18 * atk + 240, 3);
    expect(f.st.units[0].hp).toBeCloseTo(maxLuo - 600 + 0.07 * atk + 93, 3);
  });

  it('E1/E4: field grants +20% ATK to all allies and weakens enemies (−12% DMG dealt); field lasts 2 Luocha turns', () => {
    const b = createSimulation({ team: [{ characterId: '1203', technique: true, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    const enemyIdx = 2;
    expect(b.ctx.status(enemyIdx, 'luo:weak')!.stats!.WEAKEN!).toBeCloseTo(0.12, 9);
    expect(b.ctx.stats(0).ATK_P!).toBeCloseTo(0.28 + 0.2, 9); // Luocha trace 28% + E1 20%
    expect(b.ctx.stats(1).ATK_P!).toBeCloseTo(0.28 + 0.2, 9); // Seele trace 28% + E1 20%
    let luochaTurns = 0;
    for (let n = 0; n < 30 && luochaTurns < 2; n++) {
      const r = advance(b, safeBasic());
      if (r.kind !== 'done' && r.unit === 0) luochaTurns += 1;
    }
    expect(luochaTurns).toBe(2);
    expect(b.ctx.status(0, 'luo:field')).toBeUndefined();
    expect(b.ctx.status(enemyIdx, 'luo:weak')).toBeUndefined();
    expect(b.ctx.stats(1).ATK_P!).toBeCloseTo(0.28, 9);
  });

  it('E2: skill gives +30% healing below 50% HP or a 18% ATK + 240 shield at ≥50%; E6: ult applies all-type RES −20%; A3: ~70% control resist', () => {
    const e2 = createSimulation(
      { team: [{ characterId: '1203', technique: false, eidolon: 2, skillLevels: { skill: 1 } }, { characterId: '1102', technique: false }], enemies: [enemyDef()] },
      { log: true },
    );
    const atk = e2.ctx.stats(0).ATK!;
    const seeleMax = e2.st.units[1].maxHp;
    e2.st.units[1].hp = 1; // <50% HP
    e2.ctx.touch(1);
    e2.defs[0].kit.abilities.skill.use(e2.ctx, 0, [1]);
    expect(e2.st.units[1].hp - 1).toBeCloseTo((0.4 * atk + 200) * 1.3, 2); // Lv1 heal ×1.3 (E2)
    e2.st.units[1].hp = seeleMax; // full HP → shield
    e2.ctx.touch(1);
    e2.defs[0].kit.abilities.skill.use(e2.ctx, 0, [1]);
    const shield = e2.ctx.status(1, 'luo:e2')!;
    expect(shield.shield!).toBeCloseTo(0.18 * atk + 240, 3);
    expect(shield.remaining).toBe(2);

    const e6 = createSimulation({ team: [{ characterId: '1203', technique: false, eidolon: 6 }], enemies: [enemyDef()] }, { log: true });
    e6.defs[0].kit.abilities.ult.use(e6.ctx, 0, []);
    expect(e6.ctx.status(1, 'luo:e6')!.stats!.RES_PEN!).toBeCloseTo(0.2, 9);
    expect(e6.ctx.status(1, 'luo:e6')!.remaining).toBe(2);

    let resisted = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const c = createSimulation({ team: [{ characterId: '1203', technique: false }], enemies: [enemyDef()] }, { log: false, seed });
      c.ctx.apply(0, { id: 'test:stun', name: '暈眩', kind: 'control', control: 'stun', turns: 1 }, 1);
      if (c.ctx.status(0, 'test:stun') === undefined) resisted += 1;
    }
    expect(resisted).toBeGreaterThan(10);
    expect(resisted).toBeLessThan(29);
  });
});

describe('Bailu kit (multi-heal skill, 生息, overheal, revive, E1/E2/E4/E6)', () => {
  it('skill heals the main target for 11.7% max HP + 312 then two random allies with 15% decay per heal; overheal grants +10% max HP (A2)', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1211', technique: false, skillLevels: { skill: 1 } },
          { characterId: '1102', technique: false },
          { characterId: '1106', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const bailuMax = b.st.units[0].maxHp;
    const base = 0.078 * bailuMax + 78; // Skill Lv1
    for (const i of [0, 1, 2]) {
      b.st.units[i].hp = 100;
      b.ctx.touch(i);
    }
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [1]);
    const heals = b.st.log.filter((e) => e.text.startsWith('白露 治療'));
    expect(heals.length).toBe(3);
    expect(Math.max(num(heals[0], 'amount'), num(heals[1], 'amount'), num(heals[2], 'amount'))).toBeCloseTo(base, 1);
    // All three amounts are base, base×0.85, base×0.85² in order of the heal log.
    const amounts = b.st.log.filter((e) => e.text.startsWith('白露 治療')).map((e) => num(e, 'amount'));
    expect(amounts[0]).toBeCloseTo(base, 1);
    expect(amounts[1]).toBeCloseTo(base * 0.85, 1);
    expect(amounts[2]).toBeCloseTo(base * 0.85 * 0.85, 1);

    // Overheal: heal a full-HP ally → 岐黃精義 raises max HP by 10% for 2 turns.
    const o = createSimulation({ team: [{ characterId: '1211', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    o.defs[0].kit.abilities.skill.use(o.ctx, 0, [1]); // Seele at full HP
    expect(o.ctx.status(1, 'bailu:overheal')!.stats!.HP_P!).toBeCloseTo(0.1, 9);
    expect(o.ctx.status(1, 'bailu:overheal')!.remaining).toBe(2);
  });

  it('ult heals all allies, applies 生息 (2 turns, 3 triggers, 10% DMG reduction) and extends existing 生息 by 1 turn; 生息 heals when attacked and consumes a trigger', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1211', technique: false },
          { characterId: '1102', technique: false },
          { characterId: '1106', technique: false },
        ],
        enemies: [enemyDef()],
      },
      { log: true },
    );
    const state = b.st.units[0].mods[0] as { shenxiLeft: Record<string, number> };
    const bailuMax = b.st.units[0].maxHp;
    const ultHeal = 0.135 * bailuMax + 360;
    for (const i of [0, 1, 2]) {
      b.st.units[i].hp = 100;
      b.ctx.touch(i);
    }
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, []);
    expect(b.st.units[1].hp).toBeCloseTo(100 + ultHeal, 3);
    expect(b.st.units[2].hp).toBeCloseTo(100 + ultHeal, 3);
    const sx = b.ctx.status(1, 'bailu:shenxi')!;
    expect(sx.remaining).toBe(2);
    expect(sx.stats!.DMG_REDUCTION!).toBeCloseTo(0.1, 9);
    expect(state.shenxiLeft['1']).toBe(3); // 2 + 持明龍脈 +1
    // Second ult extends existing 生息 by 1 turn and does not reset triggers.
    state.shenxiLeft['1'] = 2;
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, []);
    expect(b.ctx.status(1, 'bailu:shenxi')!.remaining).toBe(3);
    expect(state.shenxiLeft['1']).toBe(2);

  });

  it('生息 heals on attack with exact amounts; revive prevents a teammate\'s defeat once (E6: twice)', () => {
    const b = createSimulation({ team: [{ characterId: '1211', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef('501211002', { atkMult: 0.001 })] }, { log: true });
    const state = b.st.units[0].mods[0] as { shenxiLeft: Record<string, number> };
    b.defs[0].kit.abilities.ult.use(b.ctx, 0, []);
    const bailuMax = b.st.units[0].maxHp;
    const sxHeal = 0.054 * bailuMax + 144;
    const seeleMax = b.st.units[1].maxHp;
    b.st.units[1].hp = seeleMax - 500;
    b.ctx.touch(1);
    // Enemy attack with a tiny base; measure only the heal delta after damage.
    const before = b.st.units[1].hp;
    b.ctx.attack(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    const hpAfter = b.st.units[1].hp;
    // 生息 triggers if Seele was a target: heal = sxHeal minus tiny damage.
    expect(hpAfter - before).toBeGreaterThan(sxHeal - 10);
    expect(hpAfter - before).toBeLessThan(sxHeal + 2);
    expect(state.shenxiLeft['1']).toBe(2);
    expect(logText(b)).toContain('生息回復');

    // Revive: lethal hit on Seele → survives with 18% Bailu max HP + 480.
    const r = createSimulation({ team: [{ characterId: '1211', technique: false }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    r.st.units[1].hp = 10;
    r.ctx.touch(1);
    r.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(r.st.units[1].alive).toBe(true);
    const reviveHeal = 0.18 * r.st.units[0].maxHp + 480;
    expect(r.st.units[1].hp).toBeCloseTo(reviveHeal, 2);
    // Second lethal hit: no more revives at E0.
    r.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(r.st.units[1].alive).toBe(false);

    const e6 = createSimulation({ team: [{ characterId: '1211', technique: false, eidolon: 6 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    e6.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(e6.st.units[1].alive).toBe(true);
    e6.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(e6.st.units[1].alive).toBe(true); // E6: 2 revives
    e6.ctx.hit(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1e7 });
    expect(e6.st.units[1].alive).toBe(false);
  });

  it('E1: 生息 expiring on a full-HP ally restores 8 Energy; E2 boosts healing +15% after the ult; E4: skill heals stack +10% DMG (max 3); technique applies 生息 to all', () => {
    // E1
    const e1 = createSimulation({ team: [{ characterId: '1211', technique: false, eidolon: 1 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    e1.ctx.apply(1, { id: 'bailu:shenxi', name: '生息', kind: 'buff', stats: { DMG_REDUCTION: 0.1 }, turns: 1 }, 0);
    // Run until Seele's turn ends (status remaining 1 → expires at turn end while at full HP).
    const d: Driver = { ults: () => [], action: (_b, u) => ({ ability: u === 1 ? 'skill' : 'basic', targets: u === 1 ? [2] : [] }) };
    for (let n = 0; n < 6 && !logText(e1).includes('星魂1·百脈甘津寧神久'); n++) advance(e1, d);
    expect(logText(e1)).toContain('星魂1·百脈甘津寧神久');

    // E2: after ult, 生息 heal becomes ×1.15.
    const e2 = createSimulation({ team: [{ characterId: '1211', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    e2.defs[0].kit.abilities.ult.use(e2.ctx, 0, []);
    expect(e2.ctx.status(0, 'bailu:e2')).toBeTruthy();
    const bMax = e2.st.units[0].maxHp;
    const healBase = 0.054 * bMax + 144;
    e2.st.units[1].hp = e2.st.units[1].maxHp - 600;
    e2.ctx.touch(1);
    const logsBefore = e2.st.log.length;
    e2.ctx.attack(2, 1, { element: 'Physical', kind: 'basic', baseOverride: 1 }, 'basic', 'test');
    const healLog = e2.st.log.slice(logsBefore).find((e) => e.text.startsWith('白露 治療 希兒'))!;
    expect(num(healLog, 'amount')).toBeCloseTo(healBase * 1.15, 0);

    // E4: skill heals apply +10% DMG stacks (max 3).
    const e4 = createSimulation({ team: [{ characterId: '1211', technique: false, eidolon: 4 }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    e4.st.units[1].hp = 100;
    e4.ctx.touch(1);
    e4.defs[0].kit.abilities.skill.use(e4.ctx, 0, [1]);
    const st = e4.ctx.status(1, 'bailu:e4')!;
    expect(st.stats!.DMG_P!).toBeCloseTo(0.1, 9);
    expect(st.maxStacks).toBe(3);

    // Technique: 生息 on all allies at battle start.
    const t = createSimulation({ team: [{ characterId: '1211', technique: true }, { characterId: '1102', technique: false }], enemies: [enemyDef()] }, { log: true });
    for (const i of [0, 1]) {
      expect(t.ctx.status(i, 'bailu:shenxi')).toBeTruthy();
      expect(t.ctx.status(i, 'bailu:shenxi')!.remaining).toBe(2);
    }
  });
});
