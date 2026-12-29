import { describe, expect, it } from 'vitest';
import { advance, type Driver } from '../../engine/src/index.ts';
import { createSimulation, type AllyBuildConfig, type EnemyConfig } from './index.ts';

const logText = (b: { st: { log: { text: string }[] } }): string => b.st.log.map((e) => e.text).join('\n');
const num = (e: { data?: unknown }, key: string): number => (e.data as Record<string, number>)[key];
const str = (e: { data?: unknown }, key: string): string => String((e.data as Record<string, unknown>)[key]);
const enemyDef = (id = '501211002', over: Partial<EnemyConfig> = {}): EnemyConfig => ({ enemyId: id, level: 85, growth: 1, hpMult: 1000, atkMult: 0.02, ...over });
const relicEhr = (value = 0.5) => ({ pieces: [{ slot: 'head' as const, setId: '104', level: 15, main: 'HP' as const, subs: [{ stat: 'EHR' as const, value }] }] });
const safeBasic = (): Driver => ({
  ults: () => [],
  action: (b, u) => ({ ability: 'basic', targets: b.ctx.isEnemy(u) ? [] : b.ctx.enemiesOf(u).slice(0, 1) }),
});
const hitsNamed = (b: { st: { log: { kind: string; text: string; data?: unknown }[] } }, name: string) =>
  b.st.log.filter((e) => e.kind === 'hit' && str(e, 'name') === name);

describe('Acheron kit (殘夢, 集真赤, 啼澤雨斬 / 黃泉返渡, 奈落, E1–E6, extra eidolon)', () => {
  it('starts with 5 殘夢 and 5 集真赤 on a random enemy (赤鬼), ignores the starting energy ratio; skill grants +1 of each and deals 160% ATK', () => {
    const b = createSimulation({ team: [{ characterId: '1308', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0.5 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { knots: Record<string, number> };
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);
    expect(state.knots[String(e)]).toBe(5);
    expect(b.ctx.stacks(e, 'ach:knot')).toBe(5);
    expect(b.ctx.status(e, 'ach:knot')!.kind).toBe('debuff');
    expect(b.ctx.status(e, 'ach:e4')!.stats!.ULT_VULN).toBeCloseTo(0.08, 9);
    const atk = b.ctx.stats(0).ATK!;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    expect(state.knots[String(e)]).toBe(6);
    const main = hitsNamed(b, '八雷飛渡')[0];
    expect(num(main, 'base')).toBeCloseTo(atk * 1.6, 4);
  });

  it('奈落 (A4): basic/skill/ultimate damage ×1.15 with 1 other Nihility ally and ×1.60 with 2; E2 lowers the requirement of the top value to 1 ally', () => {
    const run = (allies: string[], over: Partial<AllyBuildConfig> = {}) => {
      const team: AllyBuildConfig[] = [{ characterId: '1308', technique: false, ...over }, ...allies.map((id) => ({ characterId: id, technique: false }))];
      const b = createSimulation({ team, enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
      const e = b.defs.findIndex((d) => d.side === 'enemy');
      b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
      return num(hitsNamed(b, '八雷飛渡')[0], 'finalDmg');
    };
    expect(run([])).toBeCloseTo(0, 6);
    expect(run(['1106'])).toBeCloseTo(0.15, 6); // Pela (Nihility)
    expect(run(['1106', '1005'])).toBeCloseTo(0.6, 6); // + Kafka (Nihility)
    expect(run(['1106'], { eidolon: 2 })).toBeCloseTo(0.6, 6);
    expect(run(['1203'])).toBeCloseTo(0, 6); // Luocha is Abundance, not Nihility
  });

  it('talent: when an ability makes enemies suffer a debuff, gains 1 殘夢 and puts 1 集真赤 on the target with the most 集真赤 (once per ability, even for multiple targets)', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1308', technique: false }, { characterId: '1005', technique: false, eidolon: 6, relics: relicEhr(1.0) }],
        enemies: [enemyDef('501211002', { count: 2 })],
      },
      { log: true, startEnergyRatio: 0, seed: 1 },
    );
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const state = b.st.units[0].mods[0] as { knots: Record<string, number> };
    const marked = enemies.find((e) => (state.knots[String(e)] ?? 0) === 5)!;
    const other = enemies.find((e) => e !== marked)!;
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);
    b.st.units[1].energy = b.defs[1].maxEnergy;
    let fired = false;
    const drv: Driver = {
      ults: (bb) => {
        if (!fired && bb.st.phase === 'window' && bb.st.units[1].energy >= bb.defs[1].maxEnergy) {
          fired = true;
          return [{ unit: 1, ability: 'ult', targets: [] }];
        }
        return [];
      },
      action: (bb, u) => ({ ability: 'basic', targets: bb.ctx.isEnemy(u) ? [] : bb.ctx.enemiesOf(u).slice(0, 1) }),
    };
    const r = advance(b, drv);
    expect(r.kind).toBe('ult');
    // Kafka's ultimate applied Shock to both enemies, yet Acheron gained exactly 1 殘夢 and the knot went to the marked enemy.
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    expect(state.knots[String(marked)]).toBe(6);
    expect(state.knots[String(other)] ?? 0).toBe(0);
    const debuffed = enemies.filter((e) => b.ctx.unit(e).statuses.some((s) => s.kind === 'dot' || s.kind === 'debuff' || s.kind === 'control'));
    expect(debuffed.length).toBe(2);
  });

  it('ultimate: 3 × 啼澤雨斬 (24% ATK each) removing up to 3 集真赤 per hit with an all-enemy ripple (15%×(1+removed), max 60%), then 黃泉返渡 (120% AoE) + 6 × 雷心 (25%); removes all 集真赤 and the RES debuff; 四相斷我 adds 殘夢 and 集真赤 afterwards', () => {
    const b = createSimulation({ team: [{ characterId: '1308', technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { knots: Record<string, number>; fourPhase: number };
    const atk = b.ctx.stats(0).ATK!;
    for (let k = 0; k < 4; k++) b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]); // 5 + 4 = 9 knots
    expect(state.knots[String(e)]).toBe(9);
    expect(b.st.units[0].energy).toBeCloseTo(9, 6);
    state.fourPhase = 2;
    b.st.log.length = 0;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(r.kind).toBe('ult');
    expect(b.st.units[0].energy).toBeCloseTo(2, 6); // 四相斷我 2 stacks each add +1 殘夢 after the ultimate
    const rain = hitsNamed(b, '啼澤雨斬');
    const ripple = hitsNamed(b, '啼澤雨斬·餘波');
    const surge = hitsNamed(b, '黃泉返渡');
    const leixin = hitsNamed(b, '雷心');
    expect(rain.length).toBe(3);
    expect(ripple.length).toBe(3);
    expect(surge.length).toBe(1);
    expect(leixin.length).toBe(6);
    expect(num(rain[0], 'base')).toBeCloseTo(atk * 0.24, 4);
    expect(num(ripple[0], 'base')).toBeCloseTo(atk * 0.6, 4); // 0.15 × (1 + 3) = 60%
    expect(num(surge[0], 'base')).toBeCloseTo(atk * 1.2, 4);
    expect(num(leixin[0], 'base')).toBeCloseTo(atk * 0.25, 4);
    expect(num(surge[0], 'vuln')).toBeCloseTo(0.08, 6); // E4 終結技易傷 is active during the ultimate
    expect(b.ctx.status(e, 'ach:ultres')).toBeUndefined(); // removed when the ultimate ends
    expect(b.ctx.status(e, 'ach:knot')!.stacks).toBe(2); // 四相斷我 2 stacks reapplied 2 knots after the ultimate
    expect(state.fourPhase).toBe(0);
    expect(b.ctx.stacks(0, 'ach:leixin')).toBe(3); // 雷心: 3 stacks (three rainblades hit a target holding knots)
    expect(b.st.units[0].energy).toBeCloseTo(2, 6); // 2 × 四相斷我 after the ultimate
  });

  it('E1: +18% CRIT Rate against debuffed enemies; E4: enemies take +8% ultimate damage; E6: ultimate RES PEN +20% and basics/skills count as ultimate damage (and ignore Weakness for toughness)', () => {
    const hitSpec = { element: 'Lightning' as const, kind: 'basic' as const, scaling: { ATK: 1 } };
    const base = createSimulation({ team: [{ characterId: '1308', technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e0 = base.defs.findIndex((d) => d.side === 'enemy');
    const b0 = base.ctx.hit(0, e0, hitSpec)[0].breakdown;
    expect(b0.critRate).toBeCloseTo(0.05, 6);
    expect(b0.resPen).toBeCloseTo(0, 6);

    const e1b = createSimulation({ team: [{ characterId: '1308', eidolon: 1, technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e1 = e1b.defs.findIndex((d) => d.side === 'enemy');
    const b1 = e1b.ctx.hit(0, e1, hitSpec)[0].breakdown;
    expect(b1.critRate).toBeCloseTo(0.23, 6); // 5% base + 18% (target always carries 終結技易傷 from E4)

    const e4b = createSimulation({ team: [{ characterId: '1308', eidolon: 4, technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e4 = e4b.defs.findIndex((d) => d.side === 'enemy');
    expect(e4b.ctx.hit(0, e4, hitSpec)[0].breakdown.vuln).toBeCloseTo(0, 6);
    expect(e4b.ctx.hit(0, e4, { ...hitSpec, kind: 'ult' })[0].breakdown.vuln).toBeCloseTo(0.08, 6);

    const e6b = createSimulation({ team: [{ characterId: '1308', eidolon: 6, technique: false }], enemies: [enemyDef()] }, { log: false, startEnergyRatio: 0 });
    const e6 = e6b.defs.findIndex((d) => d.side === 'enemy');
    const b6ult = e6b.ctx.hit(0, e6, { ...hitSpec, kind: 'ult' })[0].breakdown;
    expect(b6ult.resPen).toBeCloseTo(0.2, 6);
    expect(b6ult.vuln).toBeCloseTo(0.08, 6);
    const b6basic = e6b.ctx.hit(0, e6, hitSpec)[0].breakdown;
    expect(b6basic.resPen).toBeCloseTo(0.2, 6);
    expect(b6basic.vuln).toBeCloseTo(0.08, 6); // basic treated as ultimate damage for 終結技易傷
    const b6skill = e6b.ctx.hit(0, e6, { ...hitSpec, kind: 'skill' })[0].breakdown;
    expect(b6skill.resPen).toBeCloseTo(0.2, 6);
  });

  it('E2: at the start of Acheron\'s turn gains 1 殘夢 and adds 1 集真赤 to the enemy with the most 集真赤', () => {
    const b = createSimulation({ team: [{ characterId: '1308', eidolon: 2, technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { knots: Record<string, number> };
    expect(b.st.units[0].energy).toBeCloseTo(5, 6);
    advance(b, safeBasic());
    expect(b.st.units[0].energy).toBeCloseTo(6, 6);
    expect(state.knots[String(e)]).toBe(6);
  });

  it('extra eidolon: after an ally attacks an enemy holding 集真赤, launches a 300% AoE + 6 × 80% follow-up treated as ultimate damage (+1 殘夢, +1 集真赤) once per own turn', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1308', extraEidolon: true, technique: false },
          { characterId: '1106', technique: false }, // Pela
        ],
        enemies: [enemyDef()],
      },
      { log: true, startEnergyRatio: 0, seed: 1 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    const state = b.st.units[0].mods[0] as { knots: Record<string, number>; extraFuaReady: boolean };
    expect(state.extraFuaReady).toBe(true);
    let steps = 0;
    while (steps < 40 && b.st.log.every((x) => !(x.kind === 'action' && str(x, 'ability') === 'extraFua'))) {
      advance(b, { ults: () => [], action: (bb, u) => (u === 1 ? { ability: 'skill', targets: bb.ctx.enemiesOf(u).slice(0, 1) } : { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) }) });
      steps++;
    }
    const acts = b.st.log.filter((x) => x.kind === 'action' && str(x, 'ability') === 'extraFua');
    expect(acts.length).toBe(1);
    expect(state.extraFuaReady).toBe(false);
    const big = hitsNamed(b, '虛隙一顧…枯骨眠霜');
    const small = hitsNamed(b, '虛隙一顧…枯骨眠霜·餘響');
    expect(big.length).toBe(1);
    expect(small.length).toBe(6);
    expect(num(big[0], 'base')).toBeCloseTo(atk * 3.0, 4);
    expect(num(small[0], 'base')).toBeCloseTo(atk * 0.8, 4);
    // The follow-up itself grants +1 殘夢 and puts +1 集真赤 on the most marked enemy (on top of the 5 initial).
    expect(b.st.units[0].energy).toBeGreaterThanOrEqual(6 - 1e-6);
    expect(state.knots[String(e)]).toBeGreaterThanOrEqual(6);
    // Ready again after Acheron's own turn starts.
    while (steps < 80 && !state.extraFuaReady) {
      advance(b, { ults: () => [], action: (bb, u) => (u === 1 ? { ability: 'skill', targets: bb.ctx.enemiesOf(u).slice(0, 1) } : { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) }) });
      steps++;
    }
    expect(state.extraFuaReady).toBe(true);
    expect(logText(b)).toContain('奇緣星魂');
  });
});

describe('Dan Heng • Imbibitor Lunae kit (龍力自在, enhanced basics, 逆鱗, 亢心 / 叱吒, E1–E6, extra eidolon)', () => {
  it('skill keeps the turn and does not spend SP; 盤拏耀躍 costs 3 SP, hits 7 times (main 500% total, blast 180% total from the 4th hit), grants 亢心/叱吒 and 40 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1213', technique: false }], enemies: [enemyDef('501211002', { count: 3 })] }, { log: true, startEnergyRatio: 0 });
    const enemies = b.defs.map((d, i) => (d.side === 'enemy' ? i : -1)).filter((i) => i >= 0);
    const target = enemies[1];
    const atk = b.ctx.stats(0).ATK!;
    b.st.sp = 5;
    let act = 0;
    const drv: Driver = {
      ults: () => [],
      action: () => {
        act++;
        return act <= 3 ? { ability: 'skill', targets: [] } : { ability: 'basic3', targets: [target] };
      },
    };
    for (let k = 0; k < 4; k++) {
      const r = advance(b, drv);
      if (r.kind !== 'action') throw new Error(`expected action, got ${r.kind}`);
      expect(r.unit).toBe(0);
      expect(r.ability).toBe(k < 3 ? 'skill' : 'basic3');
    }
    expect(b.st.sp).toBe(2);
    expect((b.st.units[0].mods[0] as { enhance: number }).enhance).toBe(0);
    expect(b.st.units[0].energy).toBeCloseTo(55, 6); // 行跡·伏辰 (+15 at battle start) + 40 from 盤拏耀躍
    const main = hitsNamed(b, '盤拏耀躍');
    const blast = hitsNamed(b, '盤拏耀躍·擴散');
    expect(main.length).toBe(7);
    expect(blast.length).toBe(8); // 4 blast hits × 2 adjacent enemies
    expect(num(main[0], 'base')).toBeCloseTo((atk * 5.0) / 7, 3);
    expect(num(blast[0], 'base')).toBeCloseTo((atk * 1.8) / 4, 3);
    // Both 亢心 and 叱吒 were applied (they expire at turn end with E0).
    const st = b.st.units[0].statuses.map((s) => s.id);
    expect(st).not.toContain('dhil:kuangxin');
    expect(st).not.toContain('dhil:chizha');
    const applied = b.st.log.filter((e) => e.kind === 'status' && str(e, 'id') === 'dhil:kuangxin').length;
    expect(applied).toBeGreaterThanOrEqual(7);
    const zha = b.st.log.filter((e) => e.kind === 'status' && str(e, 'id') === 'dhil:chizha').length;
    expect(zha).toBe(4);
  });

  it('E1 adds +4 max 亢心 stacks and 2 stacks per hit; E4 makes 叱吒 last until the end of the next turn', () => {
    const b = createSimulation({ team: [{ characterId: '1213', eidolon: 4, technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    expect(b.defs[0].eidolon).toBe(4);
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.sp = 3;
    // Direct abilities: 3 enhancements then 盤拏耀躍 (7 hits, 14 亢心 stacks capped at 10).
    const kit = b.defs[0].kit.abilities;
    for (let k = 0; k < 3; k++) kit.skill.use(b.ctx, 0, []);
    kit.basic3.use(b.ctx, 0, [e]);
    const kx = b.ctx.status(0, 'dhil:kuangxin')!;
    expect(kx.stacks).toBe(10);
    const ch = b.ctx.status(0, 'dhil:chizha')!;
    expect(ch.stacks).toBe(4);
    expect(ch.remaining).toBe(2);
    expect(ch.stats!.CD_BOOST).toBeCloseTo(0.132, 6); // E4 includes E3: skill Lv 12
  });

  it('ultimate: 3 hits (300% total main / 140% total adjacent), grants 2 逆鱗; E2 adds +1 逆鱗 and 100% action advance; 逆鱗 pays the SP of enhanced basics first', () => {
    const b = createSimulation({ team: [{ characterId: '1213', eidolon: 2, technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 140;
    b.st.sp = 0;
    const r0 = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [e] }], action: () => ({ ability: 'basic', targets: [e] }) });
    expect(r0.kind).toBe('ult');
    const state = b.st.units[0].mods[0] as { squama: number };
    expect(state.squama).toBe(3); // 2 + 1 (E2)
    expect(b.st.units[0].av).toBeCloseTo(0, 6); // E2 100% action advance
    expect(b.st.units[0].energy).toBeCloseTo(5, 6); // ultimate's own 5 energy
    const main = hitsNamed(b, '蒼龍傲睨，劫水濯世');
    expect(main.length).toBe(3);
    expect(num(main[0], 'base')).toBeCloseTo(atk * (3.0 / 3), 3);
    // With 0 SP, 3 逆鱗 pay for 龍力自在 ×3 + 盤拏耀躍 (3 SP).
    let act = 0;
    const drv: Driver = {
      ults: () => [],
      action: () => {
        act++;
        return act <= 3 ? { ability: 'skill', targets: [] } : { ability: 'basic3', targets: [e] };
      },
    };
    for (let k = 0; k < 4; k++) expect(advance(b, drv).kind).toBe('action');
    expect(b.st.sp).toBe(0);
    expect(state.squama).toBe(0);
  });

  it('extra eidolon: every 5 ally Skill Points spent triggers a follow-up (+240% DMG 3 turns, 6 hits of 500%/6 ATK to all enemies, +1 逆鱗, counts as basic damage)', () => {
    const b = createSimulation(
      {
        team: [
          { characterId: '1213', extraEidolon: true, technique: false },
          { characterId: '1106', technique: false }, // Pela
        ],
        enemies: [enemyDef()],
      },
      { log: true, startEnergyRatio: 0 },
    );
    const atk = b.ctx.stats(0).ATK!;
    b.st.sp = 5;
    // Spend 5 SP directly as allies' skills would.
    for (let k = 0; k < 5; k++) b.ctx.changeSp(-1, 1);
    // The queued follow-up resolves at the next action.
    advance(b, { ults: () => [], action: (bb, u) => ({ ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) }) });
    const acts = b.st.log.filter((x) => x.kind === 'action' && str(x, 'ability') === 'extraFua');
    expect(acts.length).toBe(1);
    const h = hitsNamed(b, '滄溟間，月落潮平');
    expect(h.length).toBe(6);
    expect(num(h[0], 'base')).toBeCloseTo((atk * 5.0) / 6, 3);
    expect(num(h[0], 'dmgBoost')).toBeGreaterThanOrEqual(2.4); // +240% DMG applied before the hits
    expect((b.st.units[0].mods[0] as { squama: number }).squama).toBe(1);
    expect(str(h[0], 'kind')).toBe('fua');
  });

  it('E6: ally ultimates stack up to 3 × +20% RES PEN for the next 盤拏耀躍 (consumed afterwards)', () => {
    const b = createSimulation(
      {
        team: [{ characterId: '1213', eidolon: 6, technique: false }, { characterId: '1106', technique: false, relics: relicEhr(1.0) }],
        enemies: [enemyDef()],
      },
      { log: true, startEnergyRatio: 0 },
    );
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const state = b.st.units[0].mods[0] as { e6Stacks: number };
    // Fire Pela's ultimate three times (topping her energy back up between windows).
    for (let k = 0; k < 3; k++) {
      b.st.units[1].energy = b.defs[1].maxEnergy;
      const r = advance(b, { ults: (bb) => (bb.st.phase === 'window' ? [{ unit: 1, ability: 'ult', targets: [] }] : []), action: () => ({ ability: 'basic', targets: [] }) });
      expect(r.kind).toBe('ult');
    }
    expect(state.e6Stacks).toBe(3);
    b.st.sp = 3;
    let act = 0;
    const drv: Driver = {
      ults: () => [],
      action: (bb, u) => {
        if (u !== 0) return { ability: 'basic', targets: bb.ctx.enemiesOf(u).slice(0, 1) };
        act++;
        return act <= 3 ? { ability: 'skill', targets: [] } : { ability: 'basic3', targets: [e] };
      },
    };
    let guard = 0;
    while (act < 4 && guard++ < 60) advance(b, drv);
    expect(act).toBe(4);
    expect(state.e6Stacks).toBe(0);
    const main = hitsNamed(b, '盤拏耀躍');
    expect(main.length).toBe(7);
    const resI = b.defs[e].enemy?.res?.Imaginary ?? 0;
    expect(num(main[0], 'resMulti')).toBeCloseTo(1 - Math.max(-1, Math.min(0.9, resI - 0.6)), 6);
  });

  it('technique is an attack-initiating technique (蟠躍): deals 120% ATK to all enemies and grants 1 逆鱗 only when DHIL is the initiator', () => {
    const team: AllyBuildConfig[] = [
      { characterId: '1213', technique: true },
      { characterId: '1106', technique: true },
    ];
    const b = createSimulation({ team, enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    expect((b.st.units[0].mods[0] as { squama: number }).squama).toBe(1);
    const techHits = hitsNamed(b, '攻擊'); // the generated data names the technique 攻擊
    expect(techHits.length).toBe(1);
    expect(num(techHits[0], 'base')).toBeCloseTo(b.ctx.stats(0).ATK! * 1.2, 3);
    expect(logText(b)).toContain('攻擊開場類秘技僅先手觸發');
    const b2 = createSimulation({ team, enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0, techniqueInitiator: 1 });
    expect((b2.st.units[0].mods[0] as { squama: number }).squama).toBe(0);
    expect(hitsNamed(b2, '掣空如虹').length).toBe(0);
  });
});

describe('Welt kit (slows, 禁錮, 失重; base and enhanced)', () => {
  it('base skill: 3 hits of 72% ATK, each rolling a 75% base-chance Slow (SPD −10%, 2 turns); talent adds 60% ATK additional damage when hitting slowed enemies; E2 restores 3 Energy per talent hit', () => {
    const b = createSimulation({ team: [{ characterId: '1004', eidolon: 2, technique: false, relics: relicEhr(1.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    const main = hitsNamed(b, '虛空斷界');
    const extra = hitsNamed(b, '虛空斷界·彈射');
    const talent = hitsNamed(b, '時空扭曲');
    expect(main.length + extra.length).toBe(3);
    expect(num(main[0], 'base')).toBeCloseTo(atk * 0.72, 4);
    expect(num(extra[0], 'base')).toBeCloseTo(atk * 0.72, 4);
    expect(talent.length).toBe(3); // slow lands on the first hit and triggers the talent on every hit
    expect(num(talent[0], 'base')).toBeCloseTo(atk * 0.6, 4);
    expect(str(talent[0], 'kind')).toBe('additional');
    const slow = b.ctx.status(e, 'welt:slow')!;
    expect(slow.stats!.SPD_P).toBeCloseTo(-0.1, 9);
    expect(b.st.units[0].energy).toBeCloseTo(9, 6); // E2: 3 talent triggers × 3 Energy
  });

  it('base ultimate: 150% ATK AoE, 100% base-chance 禁錮 (1 turn: action delayed 40%, SPD −10%), 懲戒 +12% DMG taken 2 turns, 審判 restores +10 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1004', technique: false, relics: relicEhr(1.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 120;
    const r = advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(r.kind).toBe('ult');
    expect(b.st.units[0].energy).toBeCloseTo(15, 6); // 5 from the ultimate + 10 from 審判
    const hit = hitsNamed(b, '擬似黑洞')[0];
    expect(num(hit, 'base')).toBeCloseTo(atk * 1.5, 4);
    const imp = b.ctx.status(e, 'welt:imprison')!;
    expect(imp.control).toBe('imprison');
    expect(imp.stats!.SPD_P).toBeCloseTo(-0.1, 9);
    expect(imp.remaining).toBe(1);
    const vuln = b.ctx.status(e, 'welt:vuln')!;
    expect(vuln.stats!.VULN).toBeCloseTo(0.12, 9);
    expect(vuln.remaining).toBe(2);
    // 裁決 (A6 basic): +20% DMG against weakness-broken enemies.
    b.st.units[e].broken = true;
    const boost = b.ctx.hit(0, e, { element: 'Imaginary', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    b.st.units[e].broken = false;
    const plain = b.ctx.hit(0, e, { element: 'Imaginary', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(boost - plain).toBeCloseTo(0.2, 6);
  });

  it('E1: after the ultimate the next 2 basics/skills add 50% (basic) / 80% (skill) of their multiplier as additional damage', () => {
    const b = createSimulation({ team: [{ characterId: '1004', eidolon: 1, technique: false }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const state = b.st.units[0].mods[0] as { e1Left: number };
    expect(state.e1Left).toBe(2);
    b.st.log.length = 0;
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    const e1 = hitsNamed(b, '名的傳承');
    expect(e1.length).toBe(2);
    expect(num(e1[0], 'base')).toBeCloseTo(atk * 0.5 * 1.0, 4); // 50% of the 100% basic multiplier (Lv 6)
    expect(state.e1Left).toBe(0);
  });

  it('enhanced: starts with 30 Energy; skill has 5 hits and 審判 adds 120% of the skill multiplier as additional damage; ultimate removes Weakness, applies 失重 (DEF −40%, SPD −5%, 2 turns) and restores +5 Energy', () => {
    const b = createSimulation({ team: [{ characterId: '1004', enhanced: true, technique: false, relics: relicEhr(1.0) }], enemies: [enemyDef()] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    expect(b.st.units[0].energy).toBeCloseTo(30, 6); // 懲戒: +30 Energy at battle start
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect(hitsNamed(b, '虛空斷界').length).toBe(1);
    expect(hitsNamed(b, '虛空斷界·彈射').length).toBe(4);
    // 裁決 with 100% EHR: 6 steps above 40% → capped +80% ATK (base multiplier 1 + 0.8 × baseATK / ATK).
    const baseAtk = b.defs[0].base.ATK;
    const factor = 1 + (0.8 * baseAtk) / atk;
    const judg = hitsNamed(b, '審判·附加傷害');
    expect(judg.length).toBe(1);
    expect(num(judg[0], 'base')).toBeCloseTo(atk * 1.2 * 0.72 * factor, 4);
    const talent = hitsNamed(b, '時空扭曲');
    expect(talent.length).toBe(5);
    expect(num(talent[0], 'base')).toBeCloseTo(atk * 1.0 * factor, 4); // enhanced talent Lv 10 = 100%
    // Ultimate
    b.st.units[0].energy = 120;
    b.st.log.length = 0;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.st.units[0].energy).toBeCloseTo(10, 6); // 5 from the ultimate + 5 from 裁決
    const w = b.ctx.status(e, 'welt:weightless')!;
    expect(w.stats!.DEF_P).toBeCloseTo(-0.4, 9);
    expect(w.stats!.SPD_P).toBeCloseTo(-0.05, 9);
    expect(w.remaining).toBe(2);
    expect(b.ctx.status(e, 'welt:vuln')).toBeUndefined();
    const rip = num(hitsNamed(b, '擬似黑洞')[0], 'base');
    expect(rip).toBeCloseTo(atk * 1.5 * factor, 4);
  });

  it('enhanced: attacks against 失重 targets stack 懲戒 (+10% DMG taken each, max 10, 2 turns) and delay them by 4% per hit (max 8 per target); 裁決 grants +20% ATK per 10% EHR above 40% (max +80%)', () => {
    // Not weak to Imaginary so the hits do not break the target and distort its action value.
    const b = createSimulation({ team: [{ characterId: '1004', enhanced: true, technique: false, relics: relicEhr(0.5) }], enemies: [enemyDef('1002011')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    expect(b.ctx.status(e, 'welt:weightless')).toBeTruthy();
    const av0 = b.st.units[e].av;
    b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    // One basic produces 3 hits on the 失重 target (basic + talent + 審判), each adding a stack.
    const stack1 = b.ctx.status(e, 'welt:enhA2')!;
    expect(stack1.stacks).toBe(3);
    expect(stack1.stats!.VULN).toBeCloseTo(0.1, 9);
    expect(stack1.remaining).toBe(2);
    expect(b.st.units[e].av).toBeGreaterThan(av0);
    for (let k = 0; k < 10; k++) b.defs[0].kit.abilities.basic.use(b.ctx, 0, [e]);
    const capped = b.ctx.status(e, 'welt:enhA2')!;
    expect(capped.stacks).toBe(10);
    expect((b.st.units[0].mods[0] as { wlCount: Record<string, number> }).wlCount[String(e)]).toBe(8);
    // 裁決: EHR 50% → 1 step above 40% → +20% ATK on ATK-scaled hits.
    const s = b.ctx.stats(0);
    const atk = s.ATK!;
    const baseAtk = b.defs[0].base.ATK + (s.ATK_F ?? 0);
    const hit = b.ctx.hit(0, e, { element: 'Imaginary', kind: 'basic', scaling: { ATK: 1 } })[0];
    expect(hit.breakdown.base).toBeCloseTo(atk + baseAtk * 0.2, 3);
  });

  it('enhanced eidolons: E1 detonates 失重 targets per hit, E4 gives 失重 enemies −30% all-type RES (and no base slow-chance bonus), E6 gives +30% CR / +60% CD against slowed targets', () => {
    const b = createSimulation({ team: [{ characterId: '1004', enhanced: true, eidolon: 6, technique: false }], enemies: [enemyDef('1002011')] }, { log: true, startEnergyRatio: 0 });
    const e = b.defs.findIndex((d) => d.side === 'enemy');
    const atk = b.ctx.stats(0).ATK!;
    // E4 is active (eidolon 6 includes E4), so no base E4 slow-chance bonus: with random 0.8 the
    // enhanced Skill's 75% base chance must miss (0.8 >= 0.75; the old +35% would have guaranteed it).
    const origRandom = b.ctx.random;
    b.ctx.random = () => 0.8;
    b.st.units[0].energy = 120;
    advance(b, { ults: () => [{ unit: 0, ability: 'ult', targets: [] }], action: () => ({ ability: 'basic', targets: [] }) });
    const w = b.ctx.status(e, 'welt:weightless')!;
    expect(w.stats!.RES_PEN).toBeCloseTo(0.3, 9);
    b.st.log.length = 0;
    b.defs[0].kit.abilities.skill.use(b.ctx, 0, [e]);
    expect(b.ctx.status(e, 'welt:slow')).toBeUndefined();
    // E1: one 名的傳承 additional hit per 失重 target per Skill (not per bounce): 0.4 × 162% ult
    // multiplier (ultimate Lv 12 with E5, part of E6).
    const e1 = hitsNamed(b, '名的傳承');
    expect(e1).toHaveLength(1);
    expect(num(e1[0], 'base')).toBeCloseTo(atk * 0.4 * 1.62, 4);
    // No base E6 extra bounce and no base 審判/E1 double counting beyond the enhanced kit.
    expect(hitsNamed(b, '虛空斷界·彈射').length).toBe(4);
    b.ctx.random = origRandom;
    // E6: Skill hit against a slowed target gets +30% CR and +60% CD. Remove 失重 first (it is itself a
    // 5% slow) so the plain comparison hit is not slowed.
    b.ctx.apply(e, { id: 'welt:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.1 }, turns: 2 }, 0);
    const slowed = b.ctx.hit(0, e, { element: 'Imaginary', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    b.ctx.removeStatus(e, 'welt:slow');
    b.ctx.removeStatus(e, 'welt:weightless');
    b.ctx.removeStatus(e, 'welt:imprison');
    const plain = b.ctx.hit(0, e, { element: 'Imaginary', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown;
    expect(slowed.critRate - plain.critRate).toBeCloseTo(0.3, 9);
    expect(slowed.critDmg - plain.critDmg).toBeCloseTo(0.6, 9);
  });
});
