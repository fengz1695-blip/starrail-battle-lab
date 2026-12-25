import type { Ability, Ctx, HitSpec, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * Enhanced Basic ATK 乾坤一擲 multiplier by Basic ATK level. The community wiki (Fanning the
 * Hammer) lists 110%—242% over the seven displayed levels (110 / 132 / 154 / 176 / 198 / 220 / 242,
 * +22% per level); levels 8–10 below are the linear continuation of that exact table
 * (approximation: the values are in neither the game data nor the wiki's truncated column display).
 */
const ENHANCED_BASIC_MULT = [1.1, 1.32, 1.54, 1.76, 1.98, 2.2, 2.42, 2.64, 2.86, 3.08];
/** Enhanced Basic ATK: Energy generation 30 and base Toughness Reduction 20 (community wiki). */
const ENHANCED_BASIC_ENERGY = 30;
const ENHANCED_BASIC_TOUGHNESS = 20;
/** 輪中五豆's Break DMG is dealt in 3 instances, split 20% + 20% + 60% (community wiki note). */
const TALENT_BREAK_SPLIT = [0.2, 0.2, 0.6];

interface BoothillState {
  /** 【優勢口袋】 stacks, capped at the Talent's max (3); overflow still triggers A6 / E2. */
  stacks: number;
  /** 【絕命對峙】 active. */
  standoff: boolean;
  /** The enemy Boothill is in a Standoff with (-1 when not in one). */
  standoffTarget: number;
  /** Remaining Standoff turns; decremented at the start of Boothill's turn (official text). */
  standoffTurns: number;
  /** Technique used: the first Skill of this battle implants the Ultimate's Physical Weakness. */
  techWeak: boolean;
  /** Holder of the implanted Physical Weakness (-1 when none). */
  weakTarget: number;
  /** Remaining turns of the implanted Weakness, counted down at the holder's own turnEnd. */
  weakTurns: number;
  /** E2: the +1 SP / +30% BE trigger already fired this turn. */
  e2UsedThisTurn: boolean;
}

export function boothillKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Physical' = 'Physical';

  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    // E3 大理石果園守衛: Ultimate +2, Basic ATK +1. E5 樹樁演說家: Skill +2, Talent +2.
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };

  const stateOf = (ctx: Ctx, self: number): BoothillState => modState<BoothillState>(ctx, self, id);
  const maxStacks = (ctx: Ctx, self: number): number => Math.max(1, Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 4)));

  /** 【優勢口袋】 +1 (capped; overflow still triggers A6 / E2). */
  const grantPocket = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.stacks = Math.min(maxStacks(ctx, self), st.stacks + 1);
    if (st.standoff) {
      // A6 抵近射擊: +10 fixed Energy when gaining a stack during the Standoff (also on overflow).
      ctx.restoreEnergy(self, 10, '行跡·抵近射擊');
      // E2 里程碑販子: +1 SP and Break Effect +30% for 2 turns, once per Boothill turn (also on overflow).
      if (eid(ctx, self) >= 2 && !st.e2UsedThisTurn) {
        st.e2UsedThisTurn = true;
        ctx.changeSp(1, self);
        ctx.apply(self, { id: 'boothill:e2', name: '里程碑販子', kind: 'buff', stats: { BE: 0.3 }, turns: 2 }, self);
      }
    }
    ctx.touch(self);
  };

  const endStandoff = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.standoff) return;
    st.standoff = false;
    const t = st.standoffTarget;
    st.standoffTarget = -1;
    ctx.removeStatus(self, 'boothill:standoff');
    if (t >= 0) ctx.removeStatus(t, 'boothill:standoff');
    ctx.touch(self);
  };

  /**
   * 塵魔舞者的日落秀 / Technique: implant the Physical Weakness for 2 turns. The engine's extra
   * weakness never expires by itself, so the duration is tracked at the holder's own `turnEnd`
   * events (the status is `manualTurns`). A natively Physical-weak enemy keeps its own weakness on
   * expiry; two different sources of an implanted Physical weakness cannot be told apart.
   */
  const implantPhysWeakness = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target)) return;
    ctx.implantWeakness(target, el, self);
    ctx.apply(target, { id: 'boothill:weak', name: '物理弱點', kind: 'debuff', manualTurns: true, durationLabel: '持續2回合' }, self);
    const st = stateOf(ctx, self);
    st.weakTarget = target;
    st.weakTurns = 2;
    ctx.touch(target);
  };

  /**
   * 輪中五豆: while using the Enhanced Basic ATK against a Weakness-Broken target, deal Break DMG
   * equal to the stack's multiplier of Boothill's own Physical Break DMG — the same formula
   * convention as Ruan Mei's 分型的螺旋 (breakBase × element scaling × toughness factor × (1+BE)),
   * with the max Toughness counted into the base capped at 16× the Basic ATK's base Toughness.
   * E6 撬棍旅館的浣熊: extra Break DMG at 40% of the original multiplier to the target and 70% to
   * adjacent targets (no Weakness-Broken requirement on the adjacent targets).
   */
  const talentBreakDamage = (ctx: Ctx, self: number, target: number, mult: number): void => {
    const enemy = ctx.def(target).enemy;
    if (!enemy || mult <= 0) return;
    const tl = lv(ctx, self, 'talent');
    const toughCap = Math.round(sv(char, 'talent', tl, 5)) * (char.skills.basic?.toughness ?? 10);
    const be = 1 + (ctx.stats(self).BE ?? 0);
    const levelBase = ctx.rules.breakBase(ctx.def(self).level);
    const elementScale = ctx.rules.breakElementScaling[el] ?? 1;
    const toughFactor = 0.5 + Math.min(enemy.maxToughness, toughCap) / 120;
    for (const part of TALENT_BREAK_SPLIT) {
      ctx.hit(self, target, { element: el, kind: 'break', baseOverride: levelBase * elementScale * toughFactor * be * mult * part, boost: 'none', name: '輪中五豆' });
    }
    if (eid(ctx, self) >= 6) {
      ctx.hit(self, target, { element: el, kind: 'break', baseOverride: levelBase * elementScale * toughFactor * be * mult * 0.4, boost: 'none', name: '撬棍旅館的浣熊' });
      for (const a of adjacentFoes(ctx, self, target)) {
        const adjEnemy = ctx.def(a).enemy;
        if (!adjEnemy) continue;
        const adjFactor = 0.5 + Math.min(adjEnemy.maxToughness, toughCap) / 120;
        ctx.hit(self, a, { element: el, kind: 'break', baseOverride: levelBase * elementScale * adjFactor * be * mult * 0.7, boost: 'none', name: '撬棍旅館的浣熊' });
      }
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    // SP / Energy are granted inside `use`: only the normal Basic restores 1 SP (+20 Energy);
    // the Enhanced Basic cannot recover Skill Points and generates 30 Energy (official text / wiki).
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const enemies = ctx.enemiesOf(self);
      let t = targets[0] ?? enemies[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      if (st.standoff && ctx.alive(st.standoffTarget)) {
        // 乾坤一擲: in the Standoff the Basic ATK is enhanced and can only hit the Standoff target.
        t = st.standoffTarget;
        const eff = Math.min(st.stacks, maxStacks(ctx, self));
        const tl = lv(ctx, self, 'talent');
        const mult = ENHANCED_BASIC_MULT[Math.min(ENHANCED_BASIC_MULT.length, Math.max(1, l)) - 1];
        // Each 【優勢口袋】 stack raises the Enhanced Basic's Toughness Reduction by 50% (Talent).
        const toughness = ENHANCED_BASIC_TOUGHNESS * (1 + sv(char, 'talent', tl, 3) * eff);
        const specs: HitSpec[] = [];
        for (let k = 0; k < 6; k++) specs.push(atkHit(el, 'basic', mult / 6, toughness / 6, { name: '乾坤一擲' }));
        ctx.attack(self, t, specs, 'basic', '乾坤一擲');
        // 輪中五豆: while the target is Weakness Broken (possibly just broken by this very attack,
        // whose granted stack counts toward the multiplier — read the stacks after the attack).
        const effNow = Math.min(st.stacks, maxStacks(ctx, self));
        if (ctx.alive(t) && ctx.unit(t).broken && effNow > 0) talentBreakDamage(ctx, self, t, sv(char, 'talent', tl, effNow - 1));
        ctx.gainEnergy(self, ENHANCED_BASIC_ENERGY, '乾坤一擲');
        return;
      }
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      ctx.changeSp(1, self);
      ctx.gainEnergy(self, char.skills.basic?.energy ?? 20, char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    // 熾礫舞者的探戈 cannot regenerate Energy, and using it does not end the turn.
    energy: 0,
    sp: char.skills.skill?.sp ?? -1,
    keepTurn: true,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      if (st.standoff) {
        // While in the Standoff the Skill cannot be used (the Basic ATK is enhanced instead).
        ctx.note('處於【絕命對峙】，無法施放戰技');
        return;
      }
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      st.standoff = true;
      st.standoffTarget = t;
      st.standoffTurns = Math.round(sv(char, 'skill', lv(ctx, self, 'skill'), 2));
      ctx.apply(self, { id: 'boothill:standoff', name: '絕命對峙', kind: 'buff', manualTurns: true, durationLabel: '絕命對峙期間' }, self);
      ctx.apply(t, { id: 'boothill:standoff', name: '絕命對峙', kind: 'debuff', manualTurns: true, durationLabel: '絕命對峙期間' }, self);
      ctx.note(`與 ${ctx.def(t).name} 進入【絕命對峙】（持續 ${st.standoffTurns} 回合，目標被嘲諷）`);
      ctx.touch(self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'ult');
      // Implant the Physical Weakness first, so the hit itself can reduce Toughness / break.
      implantPhysWeakness(ctx, self, t);
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      if (ctx.alive(t)) ctx.delay(t, sv(char, 'ult', l, 1));
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Buff-type 秘技: the first Skill of the next battle implants the Ultimate's Physical Weakness.
      stateOf(ctx, self).techWeak = true;
      ctx.note('秘技：下一場戰鬥首次發動戰技時，對該目標附加物理弱點（持續2回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): BoothillState => ({ stacks: 0, standoff: false, standoffTarget: -1, standoffTurns: 0, techWeak: false, weakTarget: -1, weakTurns: 0, e2UsedThisTurn: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const st = stateOf(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (st.standoff) {
        // In the Standoff only the Enhanced Basic ATK is offered, on the Standoff target.
        const t = enemies.includes(st.standoffTarget) ? st.standoffTarget : enemies[0];
        return t === undefined ? [] : [{ ability: 'basic', targets: [t] }];
      }
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.standoff) {
        const t = enemies.includes(st.standoffTarget) ? st.standoffTarget : enemies[0];
        return { ability: 'basic', targets: [t] };
      }
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    // A2 幽靈裝填: CRIT Rate / CRIT DMG + 10% / 50% of Break Effect (all sources), capped at +30% / +150%.
    statsFrom: (_ctx, _self, pool) => {
      const be = pool.BE ?? 0;
      return be > 0 ? { CR: Math.min(0.3, be * 0.1), CD: Math.min(1.5, be * 0.5) } : undefined;
    },
    // 絕命對峙: while it lasts, enemy single-target attacks are forced onto Boothill. (The engine's
    // taunt is per-unit: in game only the Standoff target is taunted, here every enemy is.)
    taunt: (ctx, self) => stateOf(ctx, self).standoff,
    modifyHit: (ctx, self, mods, target) => {
      // E1 揚塵孤星: Boothill ignores 16% of the enemy's DEF when dealing damage.
      if (eid(ctx, self) >= 1) mods.defIgnore += 0.16;
      // The Standoff target takes +X% DMG from Boothill (E4 冷肉名廚: additionally +12%).
      const st = stateOf(ctx, self);
      if (st.standoff && target === st.standoffTarget) {
        mods.vuln += sv(char, 'skill', lv(ctx, self, 'skill'), 0) + (eid(ctx, self) >= 4 ? 0.12 : 0);
      }
    },
    modifyIncoming: (ctx, self, mods, source) => {
      const st = stateOf(ctx, self);
      if (!st.standoff) return;
      if (source === st.standoffTarget) {
        // Boothill takes +15% DMG from the Standoff target; E4 offsets 12% of that increase.
        mods.vuln += Math.max(0, 0.15 - (eid(ctx, self) >= 4 ? 0.12 : 0));
      } else {
        // A4 蛇之上行: DMG taken from targets that are not in the Standoff is reduced by 30%.
        mods.dmgReduction = (mods.dmgReduction ?? 0) + 0.3;
      }
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        // E1 揚塵孤星: obtain 1 【優勢口袋】 at battle start (no Standoff, so A6 / E2 do not apply).
        if (eid(ctx, self) >= 1) {
          st.stacks = Math.min(maxStacks(ctx, self), st.stacks + 1);
          ctx.touch(self);
        }
        return;
      }
      if (event.type === 'turnStart' && event.unit === self) {
        st.e2UsedThisTurn = false;
        // The Standoff duration decreases by 1 at the start of Boothill's turn.
        if (st.standoff) {
          st.standoffTurns -= 1;
          if (st.standoffTurns <= 0) {
            ctx.note('【絕命對峙】持續回合數耗盡，解除');
            endStandoff(ctx, self);
          }
        }
        return;
      }
      if (event.type === 'skill' && event.unit === self && st.techWeak) {
        // Technique: the first Skill of the battle implants the Ultimate's Physical Weakness.
        st.techWeak = false;
        const t = event.targets[0];
        if (t !== undefined) {
          implantPhysWeakness(ctx, self, t);
          ctx.note('秘技效果：對目標附加物理弱點（持續2回合）');
        }
        return;
      }
      if (event.type === 'break' && st.standoff && event.target === st.standoffTarget) {
        // Weakness Break on the Standoff target: +1 stack, then the Standoff ends.
        grantPocket(ctx, self);
        endStandoff(ctx, self);
        return;
      }
      if (event.type === 'unitDown' && st.standoff && event.unit === st.standoffTarget) {
        // The Standoff target being defeated: +1 stack, then the Standoff ends.
        grantPocket(ctx, self);
        endStandoff(ctx, self);
        return;
      }
      if (event.type === 'unitDown' && event.unit === st.weakTarget) {
        st.weakTarget = -1;
        return;
      }
      if (event.type === 'turnEnd' && event.unit === st.weakTarget) {
        // The implanted Physical Weakness expires after 2 of the holder's own turns.
        st.weakTurns -= 1;
        if (st.weakTurns <= 0) {
          const t = st.weakTarget;
          const enemy = ctx.def(t).enemy;
          // A natively Physical-weak enemy keeps its own weakness (see implantPhysWeakness).
          if (!enemy || !enemy.weaknesses.includes(el)) {
            const u = ctx.unit(t);
            if (u.extraWeaknesses.includes(el)) u.extraWeaknesses = u.extraWeaknesses.filter((w) => w !== el);
          }
          ctx.removeStatus(t, 'boothill:weak');
          st.weakTarget = -1;
          ctx.touch(t);
        }
      }
    },
  };
}
