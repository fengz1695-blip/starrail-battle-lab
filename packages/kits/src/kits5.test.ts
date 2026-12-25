import { describe, expect, it } from 'vitest';
import { advance, autoDriver, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type EnemyConfig, type SimConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const cfg = (team: SimConfig['team'], enemies: EnemyConfig[] = [enemyDef()]): SimConfig => ({ team, enemies });

describe('Blade kit (地獄變 keepTurn, HP consumption, charge follow-up, ult)', () => {
  it('skill consumes 30% max HP, enters 地獄變, keeps the turn, and lets the enhanced basic follow in the same turn', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as { charges: number; lost: number };
    const maxHp = b.st.units[0].maxHp;
    const atk = b.ctx.stats(0).ATK!;
    // Enemy (SPD 100) acts before Blade (SPD 97) and grants 1 charge.
    const r0 = advance(b, autoDriver({ ults: 'never' }));
    expect(r0).toMatchObject({ kind: 'action', unit: 1 });
    expect(state.charges).toBe(1);
    const hpBefore = b.st.units[0].hp;
    const energyBefore = b.st.units[0].energy;
    const r1 = advance(b, autoDriver({ ults: 'never' }));
    expect(r1).toMatchObject({ kind: 'action', unit: 0, ability: 'skill' });
    expect(b.st.units[0].hp).toBeCloseTo(hpBefore - 0.3 * maxHp, 3);
    expect(b.st.units[0].energy).toBeCloseTo(energyBefore, 6); // skill restores no energy
    expect(state.charges).toBe(2);
    expect(b.ctx.status(0, 'blade:state')!.stats!.DMG_P!).toBeCloseTo(0.4, 9);
    expect(b.st.next).toBe(0); // the turn is not over
    expect(b.st.current).toBe(0);
    // Same turn: the forced enhanced basic replaces normal options.
    expect(b.defs[0].kit.options!(b.ctx, 0).every((o) => o.ability === 'enhancedBasic')).toBe(true);
    const hpBeforeBasic = b.st.units[0].hp;
    const r2 = advance(b, autoDriver({ ults: 'never' }));
    expect(r2).toMatchObject({ kind: 'action', unit: 0, ability: 'enhancedBasic' });
    // Enhanced basic (Basic Lv 6): 40% ATK + 100% max HP, costs 10% max HP, no Skill Point.
    expect(b.st.units[0].hp).toBeCloseTo(hpBeforeBasic - 0.1 * maxHp, 3);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '無間劍樹')!;
    expect(num(hit, 'base')).toBeCloseTo(atk * 0.4 + maxHp * 1.0, 4);
    expect(state.charges).toBe(3);
    expect(b.st.next).not.toBe(0); // the turn has ended
  });

  it('talent: reaching 5 charges fires a 7-target all-enemy follow-up (44% ATK + 110% max HP) and heals 25% max HP', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as { charges: number; lost: number };
    const maxHp = b.st.units[0].maxHp;
    const atk = b.ctx.stats(0).ATK!;
    state.charges = 4;
    advance(b, autoDriver({ ults: 'never' })); // enemy attacks → +1 charge → 5 → follow-up
    expect(logText(b)).toContain('倏忽恩賜');
    expect(state.charges).toBe(0);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '倏忽恩賜')!;
    expect(num(hit, 'base')).toBeCloseTo(atk * 0.44 + maxHp * 1.1, 4);
    expect(num(hit, 'dmgBoost')).toBeCloseTo(0.2, 6); // 行跡·壞劫隳亡
    expect(b.st.units[0].hp).toBeCloseTo(maxHp, 3); // 25% heal tops the small hit back up
  });

  it('ult: sets HP to 50% max, uses accumulated lost HP (100% main / 40% adjacent), and resets the accumulator', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: false }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]), { log: true });
    const state = b.st.units[0].mods[0] as { charges: number; lost: number };
    const maxHp = b.st.units[0].maxHp;
    const atk = b.ctx.stats(0).ATK!;
    state.lost = 0.5 * maxHp;
    b.st.units[0].hp = 0.8 * maxHp;
    b.ctx.touch(0);
    b.st.units[0].energy = 130;
    advance(b, { ults: () => [{ ability: 'ult', targets: [1], unit: 0 }], action: () => { throw new Error('x'); } });
    expect(b.st.units[0].hp).toBeCloseTo(0.5 * maxHp, 4);
    expect(state.lost).toBe(0);
    expect(state.charges).toBe(1); // converting HP above 50% counts as HP loss
    const main = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '大辟萬死')!;
    expect(num(main, 'base')).toBeCloseTo(atk * 0.4 + maxHp * 1.0 + 0.5 * maxHp * 1.0, 4);
    const adj = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('大辟萬死·相鄰'))!;
    expect(num(adj, 'base')).toBeCloseTo(atk * 0.16 + maxHp * 0.4 + 0.5 * maxHp * 0.4, 4);
  });

  it('E1 adds 150% of accumulated lost HP to the ultimate main target; E2 gives +15% CR in 地獄變; E6 caps charges at 4 and adds 50% max HP to the follow-up', () => {
    const e1 = createSimulation(cfg([{ characterId: '1205', technique: false, eidolon: 1 }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02 }]), { log: true });
    const s1 = e1.st.units[0].mods[0] as { lost: number };
    const maxHp1 = e1.st.units[0].maxHp;
    const atk1 = e1.ctx.stats(0).ATK!;
    s1.lost = 0.5 * maxHp1;
    e1.st.units[0].hp = 0.5 * maxHp1;
    e1.st.units[0].energy = 130;
    advance(e1, { ults: () => [{ ability: 'ult', targets: [1], unit: 0 }], action: () => { throw new Error('x'); } });
    const main = e1.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '大辟萬死')!;
    // E1 also includes E3? No: E1 only; ult Lv10 → 40% ATK + 100% HP + 100% lost + 150% lost.
    expect(num(main, 'base')).toBeCloseTo(atk1 * 0.4 + maxHp1 * 1.0 + 0.5 * maxHp1 * (1.0 + 1.5), 4);

    const e2 = createSimulation(cfg([{ characterId: '1205', technique: false, eidolon: 2 }]), { log: true });
    e2.defs[0].kit.abilities.skill.use(e2.ctx, 0, []);
    expect(e2.ctx.status(0, 'blade:state')!.stats).toMatchObject({ DMG_P: 0.4, CR: 0.15 });

    const e6 = createSimulation(cfg([{ characterId: '1205', technique: false, eidolon: 6 }]), { log: true });
    const st6 = e6.st.units[0].mods[0] as { charges: number };
    const maxHp6 = e6.st.units[0].maxHp;
    const atk6 = e6.ctx.stats(0).ATK!;
    // E6 includes E3/E5: talent Lv 12 → 48.4% ATK + 121% max HP, plus 50% max HP.
    st6.charges = 3;
    advance(e6, autoDriver({ ults: 'never' }));
    const hit = e6.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '倏忽恩賜')!;
    expect(num(hit, 'base')).toBeCloseTo(atk6 * 0.484 + maxHp6 * 1.21 + 0.5 * maxHp6, 4);
    expect(st6.charges).toBe(0);
  });

  it('E4: crossing from above 50% to at or below 50% HP grants +20% max HP (max 2 stacks)', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: false, eidolon: 4 }], [enemyDef({ atkMult: 0.3 })]), { log: true });
    const maxHp = b.st.units[0].maxHp;
    b.st.units[0].hp = 0.501 * maxHp;
    b.ctx.touch(0);
    advance(b, autoDriver({ ults: 'never' })); // enemy hits → HP drops to ≤50%
    expect(b.st.units[0].hp).toBeGreaterThan(0);
    const buff = b.ctx.status(0, 'blade:e4')!;
    expect(buff.stats!.HP_P!).toBeCloseTo(0.2, 9);
    expect(buff.maxStacks).toBe(2);
    // +20% HP is additive with the 28% HP trace: max HP × (1 + 0.28 + 0.2) / (1 + 0.28) ≈ 1.156.
    expect(b.st.units[0].maxHp).toBeCloseTo((maxHp / 1.28) * 1.48, 3);
  });

  it('行跡: 吞忍百死 heals on the enhanced basic against a broken target; 無盡形壽 grants +20% healing received at ≤50% HP', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: false }]), { log: true });
    const maxHp = b.st.units[0].maxHp;
    b.ctx.toughness(0, 1, 100, 'Wind', true);
    expect(b.st.units[1].broken).toBe(true);
    b.st.units[0].hp = 0.8 * maxHp;
    b.ctx.touch(0);
    b.defs[0].kit.abilities.enhancedBasic.use(b.ctx, 0, [1]);
    // 0.8 - 0.1 (cost) + 0.05 + 100/maxHp
    expect(b.st.units[0].hp).toBeCloseTo(0.75 * maxHp + 100, 3);
    // 無盡形壽
    b.st.units[0].hp = 0.25 * maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).HEAL_RECEIVED!).toBeCloseTo(0.2, 9);
    const before = b.st.units[0].hp;
    b.ctx.heal(0, 0, {}, 100);
    expect(b.st.units[0].hp - before).toBeCloseTo(120, 6);
    b.st.units[0].hp = 0.6 * maxHp;
    b.ctx.touch(0);
    expect(b.ctx.stats(0).HEAL_RECEIVED ?? 0).toBeCloseTo(0, 9);
  });

  it('technique: consumes 20% max HP, deals 40% max HP Wind damage to all enemies, and grants 1 charge', () => {
    const b = createSimulation(cfg([{ characterId: '1205', technique: true }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]), { log: true });
    const maxHp = b.st.units[0].maxHp;
    expect(b.st.units[0].hp).toBeCloseTo(0.8 * maxHp, 3);
    expect((b.st.units[0].mods[0] as { charges: number }).charges).toBe(1);
    const e1 = b.defs.findIndex((d) => d.side === 'enemy');
    expect(b.st.units[e1].hp).toBeLessThan(b.st.units[e1].maxHp);
    expect(b.st.units[e1 + 1].hp).toBeLessThan(b.st.units[e1 + 1].maxHp);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'kind') === 'technique')!;
    expect(num(hit, 'base')).toBeCloseTo(0.4 * maxHp, 4);
  });
});

describe('Qingque kit (tiles, 暗槓 enhanced basic, keepTurn skill, ult)', () => {
  it('draws a tile at every ally turn start; skill draws 2, keeps the turn, stacks +38% DMG, and the first skill refunds 1 SP', () => {
    const b = createSimulation(cfg([{ characterId: '1201', technique: false }, { characterId: '1102', technique: false }]), { log: true });
    const state = b.st.units[0].mods[0] as { tiles: [number, number, number]; skillUsedThisTurn: boolean; firstSkillUsed: boolean };
    const total = (): number => state.tiles[0] + state.tiles[1] + state.tiles[2];
    const r1 = advance(b, autoDriver({ ults: 'never' })); // Seele's turn start → Qingque draws 1
    expect(r1).toMatchObject({ kind: 'action', unit: 1 });
    expect(total()).toBe(1);
    expect(b.st.sp).toBe(2); // Seele used a skill
    const r2 = advance(b, autoDriver({ ults: 'never' })); // enemy (SPD 100) acts before Qingque (SPD 98); no draw on enemy turns
    expect(r2).toMatchObject({ kind: 'action', unit: 2 });
    expect(total()).toBe(1);
    const r3 = advance(b, autoDriver({ ults: 'never' })); // Qingque turn start → draw 1, then skill
    expect(r3).toMatchObject({ kind: 'action', unit: 0, ability: 'skill' });
    expect(total()).toBe(4); // 1 + 1 at turn start + 2 from the skill
    expect(b.st.sp).toBe(2); // -1 (skill) +1 (first skill 爭番) on top of Seele's spend
    const buff = b.ctx.status(0, 'qq:skill')!;
    expect(buff.stacks).toBe(1);
    expect(buff.stats!.DMG_P!).toBeCloseTo(0.28 + 0.1, 9); // skill Lv10 + 聽牌
    expect(b.st.next).toBe(0); // keepTurn
    expect(b.st.current).toBe(0);
    const r4 = advance(b, autoDriver({ ults: 'never' }));
    expect(r4).toMatchObject({ kind: 'action', unit: 0, ability: 'basic' });
    expect(total()).toBe(3); // basic discards 1 tile
    expect(b.ctx.status(0, 'qq:skill')).toBeUndefined(); // lasts until the end of the turn
    expect(b.st.sp).toBe(3); // Basic +1 SP
    expect(b.st.next).not.toBe(0);
  });

  it('four identical tiles at turn start enter 暗槓: +72% ATK, enhanced basic 240%/100%, ends 暗槓, 搶槓 +10% SPD, no SP gain', () => {
    const b = createSimulation(cfg([{ characterId: '1201', technique: false }, { characterId: '1102', technique: false }], [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, count: 2 }]), { log: true });
    const state = b.st.units[0].mods[0] as { tiles: [number, number, number]; dark: boolean };
    const atk = b.ctx.stats(0).ATK!;
    state.tiles = [4, 0, 0];
    advance(b, autoDriver({ ults: 'never' })); // Seele acts; tile draw is skipped at 4 tiles
    expect(state.tiles).toEqual([4, 0, 0]);
    const spBefore = b.st.sp; // 2 after Seele's skill
    // Both enemies (SPD 100) act before Qingque (SPD 98); then 暗槓 triggers and the enhanced basic is consumed in the same turn.
    let r = { kind: '', unit: -1, ability: '' } as { kind: string; unit: number; ability?: string };
    for (let k = 0; k < 4; k++) {
      r = advance(b, autoDriver({ ults: 'never' })) as typeof r;
      if (r.kind === 'action' && r.unit === 0) break;
    }
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'enhancedBasic' });
    expect(logText(b)).toContain('槓上開花！');
    expect(state.dark).toBe(false);
    expect(b.ctx.status(0, 'qq:dark')).toBeUndefined();
    expect(state.tiles).toEqual([0, 0, 0]);
    const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '槓上開花！')!;
    // 暗槓 (+72% ATK, additive with the 28% ATK trace) applies to this hit: ATK = base × 2.0; Basic Lv 6 → 240%/100%.
    const darkAtk = atk + 0.72 * b.defs[0].base.ATK;
    expect(num(hit, 'base')).toBeCloseTo(darkAtk * 2.4, 4);
    const adj = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name').includes('槓上開花！·相鄰'))!;
    expect(num(adj, 'base')).toBeCloseTo(darkAtk * 1.0, 4);
    expect(b.ctx.status(0, 'qq:qianggang')!.stats!.SPD_P!).toBeCloseTo(0.1, 9);
    expect(b.st.sp).toBe(spBefore); // enhanced basic does not restore a Skill Point
  });

  it('ultimate: 200% ATK to all enemies and 4 identical tiles; E1 adds +10% DMG; E2 grants 1 Energy per tile draw', () => {
    for (const eidolon of [0, 1]) {
      const b = createSimulation(cfg([{ characterId: '1201', technique: false, eidolon }]), { log: true });
      const atk = b.ctx.stats(0).ATK!;
      b.st.units[0].energy = 140;
      advance(b, { ults: () => [{ ability: 'ult', targets: [], unit: 0 }], action: () => { throw new Error('x'); } });
      const hit = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '四么暗刻？胡！')!;
      expect(num(hit, 'base')).toBeCloseTo(atk * 2.0, 4);
      const state = b.st.units[0].mods[0] as { tiles: [number, number, number] };
      expect(Math.max(...state.tiles)).toBe(4);
      expect(state.tiles[0] + state.tiles[1] + state.tiles[2]).toBe(4);
      expect(num(hit, 'dmgBoost')).toBeCloseTo(0.144 + (eidolon >= 1 ? 0.1 : 0), 6); // Quantum DMG trace (+ E1)
    }
    const e2 = createSimulation(cfg([{ characterId: '1201', technique: false, eidolon: 2 }, { characterId: '1102', technique: false }]), { log: true });
    const e0 = e2.st.units[0].energy;
    advance(e2, autoDriver({ ults: 'never' })); // Seele turn start → 1 draw → +1 Energy
    expect(e2.st.units[0].energy).toBeCloseTo(e0 + 1, 6);
  });

  it('E4 不求人: Basic triggers an immediate 100%-damage follow-up; E6 restores 1 SP after the enhanced basic', () => {
    for (const withStatus of [false, true]) {
      const b = createSimulation(cfg([{ characterId: '1201', technique: false, eidolon: 4 }]), { log: true });
      const enemyIdx = b.defs.findIndex((d) => d.side === 'enemy');
      const atk = b.ctx.stats(0).ATK!;
      if (withStatus) b.ctx.apply(0, { id: 'qq:e4', name: '不求人', kind: 'buff', turns: 'turnEnd' }, 0);
      const d: Driver = { ults: () => [], action: (_bb, u) => (u === 0 ? { ability: 'basic', targets: [enemyIdx] } : { ability: 'basic', targets: [] }) };
      advance(b, d); // enemy acts first
      advance(b, d); // Qingque basic
      if (withStatus) {
        expect(logText(b)).toContain('施放【不求人】');
        const fua = b.st.log.find((e) => e.kind === 'hit' && str(e, 'name') === '不求人')!;
        expect(num(fua, 'base')).toBeCloseTo(atk * 1.0, 4); // Basic Lv6 100%
      } else {
        expect(logText(b)).not.toContain('施放【不求人】');
      }
    }
    const e6 = createSimulation(cfg([{ characterId: '1201', technique: false, eidolon: 6 }], [enemyDef({ atkMult: 0.02 })]), { log: true });
    const state = e6.st.units[0].mods[0] as { tiles: [number, number, number] };
    state.tiles = [4, 0, 0];
    advance(e6, autoDriver({ ults: 'never' })); // enemy acts first
    const spBefore = e6.st.sp;
    const r = advance(e6, autoDriver({ ults: 'never' }));
    expect(r).toMatchObject({ kind: 'action', unit: 0, ability: 'enhancedBasic' });
    expect(e6.st.sp).toBe(spBefore + 1); // E6
  });

  it('technique draws 2 tiles at battle start', () => {
    const b = createSimulation(cfg([{ characterId: '1201', technique: true }]), { log: true });
    const state = b.st.units[0].mods[0] as { tiles: [number, number, number] };
    expect(state.tiles[0] + state.tiles[1] + state.tiles[2]).toBe(2);
  });
});
