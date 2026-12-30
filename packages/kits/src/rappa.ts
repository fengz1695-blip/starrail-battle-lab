import type { Ability, Ctx, Element, Kit, StatusSpec } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, hasWeakness, modState, skLevel, sv, type SkillKind } from './helpers.ts';

interface RappaState {
  /** 【結印】 (Sealform) entered by the Ultimate. */
  seal: boolean;
  /** 【彩墨】 (Chroma Ink) points; one is consumed per Enhanced Basic ATK. */
  ink: number;
  /** 天賦充能 (Talent Charge) stacks. */
  charges: number;
}

/**
 * Enhanced Basic ATK 【忍具•降魔花弁】 multipliers per Basic ATK level (index = level - 1),
 * from the community wiki (levels 1–7: main / third hit 60%→108%, adjacent 30%→54%). The wiki
 * truncates Basic tables at 7 columns; levels 8–10 extrapolate the same growth (+8% main,
 * +4% adjacent per level), which matches the data table of her regular Basic ATK (10 levels,
 * constant +10% growth).
 */
const ENH_MAIN = [0.6, 0.68, 0.76, 0.84, 0.92, 1.0, 1.08, 1.16, 1.24, 1.32];
const ENH_ADJ = [0.3, 0.34, 0.38, 0.42, 0.46, 0.5, 0.54, 0.58, 0.62, 0.66];

export function rappaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  const ENH_NAME = '忍具•降魔花弁';
  // Eidolon level-ups: E3 → Skill +2 / Talent +2; E5 → Ultimate +2 / Basic +1.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const g = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'skill' || kind === 'talent') return Math.min(15, base + (g >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (g >= 5 ? 2 : 0));
    return Math.min(10, base + (g >= 5 ? 1 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): RappaState => modState<RappaState>(ctx, self, id);
  const maxCharges = (ctx: Ctx, self: number): number => 10 + (eid(ctx, self) >= 6 ? 5 : 0);
  const addCharges = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    st.charges = Math.min(maxCharges(ctx, self), st.charges + n);
    ctx.touch(self);
  };
  const sealSpec = (ctx: Ctx, self: number): StatusSpec => {
    const l = lv(ctx, self, 'ult');
    const e = eid(ctx, self);
    return {
      id: 'rappa:seal',
      name: '結印',
      kind: 'buff',
      // Kit-managed: lasts while 【彩墨】 remain, removed on exit.
      manualTurns: true,
      durationLabel: '結印期間',
      stats: {
        // 弱點擊破效率 +50% (ult params[0]) and 擊破特攻 +10%→40% (ult params[1]).
        BREAK_EFF: sv(char, 'ult', l, 0),
        BE: sv(char, 'ult', l, 1),
        // E1: damage ignores 15% of the target's DEF while in 【結印】 (DEF_PEN feeds defIgnore).
        ...(e >= 1 ? { DEF_PEN: 0.15 } : {}),
      },
    };
  };
  const exitSeal = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.seal = false;
    st.ink = 0;
    ctx.removeStatus(self, 'rappa:seal');
    for (const a of ctx.alliesOf(self)) ctx.removeStatus(a, 'rappa:e4');
    // E1: regenerate 20 Energy after exiting 【結印】.
    if (eid(ctx, self) >= 1) ctx.restoreEnergy(self, 20, '星魂1：退出【結印】');
    ctx.note(`${ctx.def(self).name} 退出【結印】`);
    ctx.touch(self);
  };

  /**
   * One instance of Imaginary Break DMG base (before ability multipliers): mirrors the engine's
   * `breakDamageBase` (breakBase(level) × element scaling × (0.5 + maxToughness/120)) plus the
   * `× (1 + Break Effect)` of `breakTarget`. Imaginary element scaling is 0.5 in SIM_RULES.
   */
  const imagBreakBase = (ctx: Ctx, self: number, t: number): number => {
    const enemy = ctx.def(t).enemy;
    const be = ctx.stats(self).BE ?? 0;
    return ctx.rules.breakBase(ctx.def(self).level) * (ctx.rules.breakElementScaling[el] ?? 1) * (0.5 + (enemy?.maxToughness ?? 60) / 120) * (1 + be);
  };

  /** One 60% Super Break instance from an effective toughness reduction (A4; fireflyKit superBreakEff convention). */
  const superBreak = (ctx: Ctx, self: number, t: number, toughEff: number): void => {
    if (toughEff <= 0) return;
    const be = ctx.stats(self).BE ?? 0;
    const base = ctx.rules.breakBase(ctx.def(self).level) * (toughEff / 10) * (1 + be) * 0.6;
    ctx.hit(self, t, { element: el, kind: 'superBreak', baseOverride: base, name: '超擊破' });
  };

  /**
   * One Enhanced Basic ATK hit: off-weakness toughness reduction at 50% effectiveness (official
   * text; `toughnessFactor`), and while in 【結印】 a hit on an already Weakness-Broken enemy
   * converts this damage's toughness reduction into one 60% Super Break instance (A4).
   */
  const enhHit = (ctx: Ctx, self: number, t: number, mult: number, tough: number, name: string): void => {
    if (!ctx.alive(t)) return;
    const wasBroken = ctx.unit(t).broken;
    const factor = hasWeakness(ctx, t, el) ? 1 : 0.5;
    const effTough = tough * (1 + (ctx.stats(self).BREAK_EFF ?? 0)) * factor;
    ctx.attack(self, t, atkHit(el, 'basic', mult, tough, { toughnessFactor: factor, name }), 'basic', name);
    if (stateOf(ctx, self).seal && wasBroken && ctx.alive(t)) superBreak(ctx, self, t, effTough);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, _targets) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', lv(ctx, self, 'skill'), 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    // Regenerates 5 Energy after use; costs the full 140 bar (default).
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, _targets) => {
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      st.seal = true;
      // Gain 3 points of 【彩墨】 (ult params[2]).
      st.ink = Math.round(sv(char, 'ult', l, 2));
      ctx.apply(self, sealSpec(ctx, self), self);
      // E4: while in 【結印】, all allies' SPD +12% (kit-managed, removed on exit).
      if (eid(ctx, self) >= 4) {
        for (const a of ctx.alliesOf(self)) {
          ctx.apply(a, { id: 'rappa:e4', name: '結印·疾風', kind: 'buff', stats: { SPD_P: 0.12 }, manualTurns: true, durationLabel: '結印期間' }, self);
        }
      }
      ctx.note(`${ctx.def(self).name} 進入【結印】（彩墨 ${st.ink}）`);
      // Immediately gain 1 extra turn.
      ctx.extraTurn(self);
    },
  };

  const enhBasic: Ability = {
    id: 'enhBasic',
    kind: 'basic',
    name: ENH_NAME,
    // Regenerates 20 Energy per use: 5 + 5 for the first two hits and 10 for the third (wiki note).
    energy: 20,
    // Enhanced Basic ATK does not recover Skill Points.
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      const main = ENH_MAIN[Math.min(9, Math.max(0, l - 1))];
      const adj = ENH_ADJ[Math.min(9, Math.max(0, l - 1))];
      const e = eid(ctx, self);
      const e2 = e >= 2;
      const adjacent = adjacentFoes(ctx, self, t);
      // Segments 1–2: blast onto the designated enemy (toughness 10; E2 +50% on the main target)
      // and adjacent enemies (toughness 5).
      for (let seg = 0; seg < 2; seg++) {
        enhHit(ctx, self, t, main, e2 ? 15 : 10, `${ENH_NAME}·${seg === 0 ? '一' : '二'}段`);
        for (const a of adjacent) if (ctx.alive(a)) enhHit(ctx, self, a, adj, 5, `${ENH_NAME}·${seg === 0 ? '一' : '二'}段·擴散`);
      }
      // Talent: launching the 3rd segment consumes all charges for extra Break DMG on all enemies.
      const tl = lv(ctx, self, 'talent');
      const ratio = sv(char, 'talent', tl, 2);
      const perCharge = sv(char, 'talent', tl, 4);
      const toughBase = sv(char, 'talent', tl, 3);
      const toughPer = sv(char, 'talent', tl, 5);
      const consumed = st.charges;
      if (consumed > 0) {
        st.charges = 0;
        ctx.touch(self);
      }
      // Segment 3: all enemies (multiplier of the main hit, toughness 5).
      for (const f of ctx.enemiesOf(self)) enhHit(ctx, self, f, main, 5, `${ENH_NAME}·三段`);
      if (consumed > 0) {
        const mult = ratio * (1 + consumed * perCharge);
        const toughAmt = toughBase + consumed * toughPer;
        ctx.note(`忍•科學•堪忍袋：消耗 ${consumed} 點充能（倍率 ×${(mult * 100).toFixed(1)}%，削韌 ${toughAmt}）`);
        for (const f of ctx.enemiesOf(self)) {
          if (!ctx.alive(f)) continue;
          ctx.hit(self, f, { element: el, kind: 'break', baseOverride: imagBreakBase(ctx, self, f) * mult, boost: 'none', name: char.skills.talent?.name });
          // Ignore-Weakness toughness reduction; breaking triggers the Imaginary Weakness Break effect.
          ctx.toughness(self, f, toughAmt, el, true);
        }
      }
      // E6: gain 5 charges after launching the 3rd segment.
      if (e >= 6) addCharges(ctx, self, 5);
      // After the Enhanced Basic, consume 1 【彩墨】; exit 【結印】 when they run out.
      if (st.seal) {
        st.ink -= 1;
        if (st.ink <= 0) exitSeal(ctx, self);
        else ctx.touch(self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      // 忍法•亂披奧義 (Graffiti sweep): after entering battle, 30 Toughness Reduction regardless
      // of Weakness Type to every enemy attacked by the technique.
      ctx.attack(self, enemies, { element: el, kind: 'technique', toughness: char.skills.technique?.toughness ?? 30, ignoreWeakness: true, name: char.skills.technique?.name }, 'technique', char.skills.technique?.name);
      // Dazzling Ninja Talisman: Break DMG equal to 200% of her Imaginary Break DMG to each
      // attacked enemy, 180% to adjacent targets (none remain: the sweep hits the whole field).
      const attacked = new Set(enemies);
      const adjacentTargets = new Set<number>();
      for (const t of enemies) {
        for (const a of adjacentFoes(ctx, self, t)) {
          if (!attacked.has(a) && ctx.alive(a)) adjacentTargets.add(a);
        }
      }
      for (const t of enemies) {
        if (!ctx.alive(t)) continue;
        ctx.hit(self, t, { element: el, kind: 'break', baseOverride: imagBreakBase(ctx, self, t) * 2.0, boost: 'none', name: '秘技擊破傷害' });
      }
      for (const t of adjacentTargets) {
        if (!ctx.alive(t)) continue;
        ctx.hit(self, t, { element: el, kind: 'break', baseOverride: imagBreakBase(ctx, self, t) * 1.8, boost: 'none', name: '秘技擊破傷害·擴散' });
      }
      // The technique regenerates 10 Energy.
      ctx.restoreEnergy(self, 10, '秘技：回復能量');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): RappaState => ({ seal: false, ink: 0, charges: 0 }),
    abilities: { basic, skill, ult, enhBasic, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      // While in 【結印】 only the Enhanced Basic ATK is available (Skill and Ultimate locked).
      if (stateOf(ctx, self).seal) return enemies.map((t) => ({ ability: 'enhBasic', targets: [t] }));
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    // The Ultimate cannot be used while in 【結印】 (readiness is energy-gated by the engine).
    ultOptions: (ctx, self) => (stateOf(ctx, self).seal ? [] : ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] }))),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      if (stateOf(ctx, self).seal) return { ability: 'enhBasic', targets: [enemies[0]] };
      if (ctx.st.sp >= 1) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      if (event.type === 'battleStart') {
        // E6: start the battle with 5 charges (cap already includes E6's +5).
        if (eid(ctx, self) >= 6) addCharges(ctx, self, 5);
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        // Being defeated ends 【結印】: the E4 team SPD buff ends with it (no E1 Energy refund).
        const st = stateOf(ctx, self);
        if (st.seal) {
          st.seal = false;
          st.ink = 0;
          ctx.removeStatus(self, 'rappa:seal');
          for (const a of ctx.alliesOf(self)) ctx.removeStatus(a, 'rappa:e4');
        }
        return;
      }
      if (event.type !== 'break' || !ctx.alive(self) || !ctx.isEnemy(event.target)) return;
      // Talent: every Weakness Break (by anyone) grants 1 charge (cap 10, E6 15).
      addCharges(ctx, self, 1);
      const enemy = ctx.def(event.target).enemy;
      // A2 忍法帖•魔天: an Elite-or-higher enemy's break grants 1 extra charge and 10 fixed Energy.
      if (enemy && (enemy.rank === 'elite' || enemy.rank === 'boss')) {
        addCharges(ctx, self, 1);
        ctx.restoreEnergy(self, 10, '行跡•忍法帖•魔天');
      }
      // A6 忍法帖•枯葉: the broken enemy takes +2% Break DMG for 2 turns, +1% per 100 current ATK
      // above 2400 (max additional +8%).
      const atk = ctx.stats(self).ATK ?? 0;
      const bonus = Math.min(8, Math.floor(Math.max(0, atk - 2400) / 100)) * 0.01;
      ctx.apply(event.target, { id: 'rappa:a6', name: '忍法帖•枯葉', kind: 'debuff', stats: { BREAK_VULN: 0.02 + bonus }, turns: 2 }, self);
    },
  };
}
