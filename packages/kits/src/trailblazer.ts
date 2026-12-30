import type { Ability, Ctx, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { dealSuperBreak } from './elation.ts';

interface TrailblazerDestructionState {
  /** 牽制盜壘: ATK% + A4 DEF% stacks gained by breaking a Weakness (max 2), or by defeating an enemy at E6. */
  stacks: number;
  /** E1: the ultimate already restored 10 Energy from defeating an enemy this attack. */
  e1Used: boolean;
  /** True while an Ultimate is resolving (E1 / E6 checks). */
  inUlt: boolean;
  /** True while the Blast Ultimate 全勝•安息全壘打 hits its designated target (A6 +25% DMG). */
  inUltBlast?: boolean;
  /** Designated target of the current Skill (A6 +25% DMG applies to it only, not adjacent hits). */
  skillTarget?: number;
}

/** A6 鬥志 (8001103): Skill / Blast Ultimate deal +25% DMG to the designated target only. */
const DESTRUCTION_A6_DMG = 0.25;

/** Raw 800308 穿徹堅冰的烈芒 (Preservation Enhanced Basic, Lv 1–10): [main % ATK, adjacent % ATK]. */
const PRES_ENHANCED_BASIC_800308: number[][] = [
  [0.9, 0.36], [0.99, 0.396], [1.08, 0.432], [1.17, 0.468], [1.26, 0.504],
  [1.35, 0.54], [1.4625, 0.585], [1.575, 0.63], [1.6875, 0.675], [1.8, 0.72],
];

/**
 * Trailblazer • Destruction (8001/8002), Physical. The data lists no Energy / SP / Toughness
 * columns for these skills (the shared Trailblazer records omit them), so the standard values
 * are supplied here: Basic 20 Energy / +1 SP / 10 toughness, Skill 30 Energy / -1 SP / 20 main +
 * 10 adjacent toughness, Ultimate 5 Energy / 20 toughness (marked as approximations).
 */
export function trailblazerDestructionKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Physical' = 'Physical';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TrailblazerDestructionState => modState<TrailblazerDestructionState>(ctx, self, id);
  const addTalentStack = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const l = lv(ctx, self, 'talent');
    const max = Math.round(sv(char, 'talent', l, 1));
    if (st.stacks >= max) return;
    st.stacks += 1;
    // A4 堅韌: each Talent stack also increases DEF by 10%.
    ctx.apply(self, { id: 'tb:destruction:talent', name: '牽制盜壘', kind: 'buff', stats: { ATK_P: sv(char, 'talent', l, 0), DEF_P: 0.1 }, maxStacks: max, manualTurns: true, durationLabel: '擊破疊層' }, self);
    const inst = ctx.status(self, 'tb:destruction:talent');
    if (inst) inst.stacks = st.stacks;
    ctx.touch(self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 30,
    sp: -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const mult = sv(char, 'skill', l, 0);
      const st = stateOf(ctx, self);
      st.skillTarget = t;
      ctx.attack(self, t, atkHit(el, 'skill', mult, 20), 'skill', char.skills.skill?.name);
      st.skillTarget = -1;
      const adjacent = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      if (adjacent.length) {
        for (const a of adjacent) {
          if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', mult, 10), 'skill', `${char.skills.skill?.name}·相鄰`);
        }
      }
    },
  };

  /** 全勝•再見安打: the single-target Ultimate mode. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      st.e1Used = false;
      st.inUlt = true;
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', lv(ctx, self, 'ult'), 0), 20), 'ult', char.skills.ult?.name);
      st.inUlt = false;
    },
  };

  /** 全勝•安息全壘打: the blast Ultimate mode (main target + neighbours). */
  const ultBlast: Ability = {
    id: 'ultBlast',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'ult');
      const st = stateOf(ctx, self);
      st.e1Used = false;
      st.inUlt = true;
      st.inUltBlast = true;
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', l, 1), 20), 'ult', `${char.skills.ult?.name}·全勝`);
      // A6 only covers the designated target, not the adjacent ones.
      st.inUltBlast = false;
      const adjacent = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      if (adjacent.length) {
        for (const a of adjacent) {
          if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'ult', sv(char, 'ult', l, 2), 10), 'ult', `${char.skills.ult?.name}·相鄰`);
        }
      }
      st.inUlt = false;
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '不死三振',
    use: (ctx, self) => {
      // 800107 不死三振: out-of-combat heal 15% Max HP to all allies (no in-battle attack).
      for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.heal(self, a, { HP: 0.15 });
      ctx.note('秘技·不死三振：為我方全體回復 15% 生命上限');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TrailblazerDestructionState => ({ stacks: 0, e1Used: false, inUlt: false, skillTarget: -1 }),
    abilities: { basic, skill, ult, ultBlast, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'ult', targets: [t] }));
      if (enemies.length >= 2) out.push(...enemies.map((t) => ({ ability: 'ultBlast', targets: [t] })));
      return out;
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        // Aim the blast at the enemy with living neighbours.
        const best = [...enemies].sort((a, b) => adjacentFoes(ctx, self, b).length - adjacentFoes(ctx, self, a).length)[0];
        return { ability: 'skill', targets: [best] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // A6 鬥志: Skill and the Blast Ultimate's designated-target hit deal +25% DMG (never splash hits).
      const st = stateOf(ctx, self);
      if (ctx.isEnemy(target) && ((hit.kind === 'skill' && st.skillTarget === target) || st.inUltBlast)) mods.dmgBoost += DESTRUCTION_A6_DMG;
      // E4 凝眸毀滅的瞬間: CRIT Rate +25% against Weakness-Broken enemies.
      if (eid(ctx, self) >= 4 && ctx.isEnemy(target) && ctx.unit(target).broken) mods.critRate += 0.25;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        ctx.removeStatus(self, 'tb:destruction:talent');
        st.stacks = 0;
        // A2 蓄勢: restore 15 Energy at battle start.
        ctx.restoreEnergy(self, 15, '行跡·蓄勢');
      } else if (event.type === 'break' && event.source === self) {
        // Talent 牽制盜壘: breaking an enemy's Weakness grants +1 stack (max 2).
        addTalentStack(ctx, self);
      } else if (event.type === 'unitDown') {
        if (event.unit === self) return;
        if (ctx.isEnemy(event.unit)) {
          // E6 拓宇行天的意志: defeating an enemy also triggers the talent (only when Trailblazer lands the kill).
          if (eid(ctx, self) >= 6 && event.source === self) addTalentStack(ctx, self);
          // E1 墜臨萬界的星芒: defeating an enemy with the Ultimate restores 10 Energy (once per attack).
          if (eid(ctx, self) >= 1 && st.inUlt && event.source === self && !st.e1Used) {
            st.e1Used = true;
            ctx.restoreEnergy(self, 10, '星魂1：墜臨萬界的星芒');
          }
        }
      } else if (event.type === 'afterAttack' && event.unit === self && eid(ctx, self) >= 2) {
        // E2 因緣假合的人身: after attacking, if any hit target was weak to Physical, heal 5% ATK.
        if (event.targets.some((t) => ctx.isEnemy(t) && (ctx.def(t).enemy?.weaknesses.includes(el) || ctx.unit(t).extraWeaknesses.includes(el)))) {
          ctx.heal(self, self, { ATK: 0.05 });
        }
      }
    },
  };
}

interface TrailblazerPreservationState {
  /** 灼熱意志 stacks (max 8). */
  stacks: number;
  /** Ultimate used: the next Basic is enhanced without consuming 灼熱意志. */
  ultEnhanced: boolean;
  /** Technique 守護者召令 pending: battle-start 30% DEF + 384 self shield for 1 turn. */
  tech?: boolean;
}

/**
 * Trailblazer • Preservation (8003/8004), Fire. 灼熱意志 stacks build when attacked or using the
 * Skill; at 4+ (or after the Ultimate) the Basic ATK becomes a Blast. Every Basic / Skill /
 * Ultimate grants the team a DEF-scaled shield. Approximation: the data has no separate
 * multipliers for the enhanced Basic ATK, so it uses the Basic ATK multiplier on the main target
 * and its neighbours (and consumes 4 stacks, unless enhanced by the Ultimate).
 */
export function trailblazerPreservationKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Fire' = 'Fire';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TrailblazerPreservationState => modState<TrailblazerPreservationState>(ctx, self, id);
  const maxStacks = (ctx: Ctx, self: number): number => Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 2));
  const addStack = (ctx: Ctx, self: number, n = 1): void => {
    const st = stateOf(ctx, self);
    st.stacks = Math.min(maxStacks(ctx, self), st.stacks + n);
    ctx.apply(self, { id: 'tb:pres:stacks', name: '灼熱意志', kind: 'buff', manualTurns: true, durationLabel: '層數' }, self);
    const inst = ctx.status(self, 'tb:pres:stacks');
    if (inst) {
      inst.stacks = st.stacks;
      inst.maxStacks = maxStacks(ctx, self);
    }
    ctx.touch(self);
  };
  /** Team shield after Basic / Skill / Ultimate: DEF × params[0] + params[3] (E2: + DEF × 2% + 27). */
  const grantShield = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'talent');
    const def = ctx.stats(self).DEF ?? 0;
    const amount = def * sv(char, 'talent', l, 0) + sv(char, 'talent', l, 3) + (eid(ctx, self) >= 2 ? def * 0.02 + 27 : 0);
    const turns = Math.round(sv(char, 'talent', l, 1));
    for (const a of ctx.alliesOf(self)) {
      if (ctx.alive(a)) ctx.addShield(a, { id: 'tb:pres:shield', name: '築城者遺寶', amount, turns, source: self });
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'basic');
      const mult = sv(char, 'basic', l, 0);
      const free = st.ultEnhanced;
      st.ultEnhanced = false;
      if (st.stacks >= 4 || free) {
        // 800308 Enhanced Basic ATK: Blast (main 90%–180% ATK, adjacent 36%–72% ATK); consumes 4 stacks unless granted by Ultimate.
        if (!free) addStack(ctx, self, -4);
        const row = PRES_ENHANCED_BASIC_800308[Math.max(0, Math.min(PRES_ENHANCED_BASIC_800308.length - 1, l - 1))];
        ctx.attack(self, t, atkHit(el, 'basic', row[0], 10, { name: '強化普攻' }), 'basic', '強化普攻');
        for (const a of adjacentFoes(ctx, self, t)) {
          if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'basic', row[1], 5, { name: '強化普攻·相鄰' }), 'basic', '強化普攻·相鄰');
        }
        // E1: enhanced Basic deals extra Fire DMG equal to 50% of DEF.
        if (eid(ctx, self) >= 1) ctx.hit(self, t, { element: el, kind: 'additional', scaling: { DEF: 0.5 }, name: '大地芯髓的鳴動·強化' });
        // E6 永屹城垣的壁壘: Enhanced Basic or Ultimate grants +10% DEF (max 3 stacks).
        if (eid(ctx, self) >= 6) ctx.apply(self, { id: 'tb:pres:e6', name: '永屹城垣的壁壘', kind: 'buff', stats: { DEF_P: 0.1 }, maxStacks: 3 }, self);
        // A4 生先死: restores 5% of max HP after the enhanced Basic.
        ctx.heal(self, self, { HP: 0.05 });
      } else {
        ctx.attack(self, t, atkHit(el, 'basic', mult, 10), 'basic', char.skills.basic?.name);
        // E1: Basic deals extra Fire DMG equal to 25% of DEF.
        if (eid(ctx, self) >= 1) ctx.hit(self, t, { element: el, kind: 'additional', scaling: { DEF: 0.25 }, name: '大地芯髓的鳴動' });
        addStack(ctx, self, 1);
      }
      grantShield(ctx, self);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 30,
    sp: -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      // DMG taken reduced (params[0]) for 1 turn; taunt all enemies for params[2] turns; +1 灼熱意志.
      // Statuses on self tick at the end of the owner's turn, so a 1-turn buff cast on her own turn needs
      // two ticks to cover the coming enemy actions.
      ctx.apply(self, { id: 'tb:pres:dr', name: '熾燃不滅的琥珀', kind: 'buff', stats: { DMG_REDUCTION: sv(char, 'skill', l, 0) }, turns: 2 }, self);
      const turns = Math.round(sv(char, 'skill', l, 2));
      for (const t of ctx.enemiesOf(self)) {
        const chance = sv(char, 'skill', l, 1);
        if (chance >= 1 || ctx.random() < chance) ctx.apply(t, { id: 'tb:pres:taunt', name: '嘲諷', kind: 'debuff', turns }, self);
      }
      addStack(ctx, self, 1);
      // A2 強援弱: after the Skill, all allies take 15% less DMG for 1 turn.
      for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.apply(a, { id: 'tb:pres:a2', name: '強援弱', kind: 'buff', stats: { DMG_REDUCTION: 0.15 }, turns: 2 }, self);
      grantShield(ctx, self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 5,
    sp: 0,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const l = lv(ctx, self, 'ult');
      for (const t of enemies) {
        if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0), DEF: sv(char, 'ult', l, 1) }, toughness: 20, name: char.skills.ult?.name });
      }
      stateOf(ctx, self).ultEnhanced = true;
      // E6 永屹城垣的壁壘: DEF +10% for 3 stacks (3 turns).
      if (eid(ctx, self) >= 6) ctx.apply(self, { id: 'tb:pres:e6', name: '永屹城垣的壁壘', kind: 'buff', stats: { DEF_P: 0.1 }, maxStacks: 3 }, self);
      grantShield(ctx, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '守護者召令',
    use: (ctx, self) => {
      // 800307 守護者召令: battle-start self shield equal to 30% DEF + 384 for 1 turn.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·守護者召令：進入戰鬥時獲得 30% 防禦力 + 384 護盾（1 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TrailblazerPreservationState => ({ stacks: 0, ultEnhanced: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1 && (st.stacks < 4 || stateOf(ctx, self).ultEnhanced)) {
        // Rebuild stacks up to 4 (or use the Skill before spending the Ultimate's enhanced Basic on a lone target).
        return { ability: 'skill', targets: [enemies[0]] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    taunt: (ctx) => {
      for (let i = 0; i < ctx.count(); i++) if (ctx.isEnemy(i) && ctx.status(i, 'tb:pres:taunt')) return true;
      return false;
    },
    on: (event, ctx, self) => {
      if (event.type === 'battleStart') {
        const st = stateOf(ctx, self);
        if (st.tech) {
          st.tech = false;
          const def = ctx.stats(self).DEF ?? 0;
          ctx.addShield(self, { id: 'tb:pres:tech', name: '守護者召令', amount: def * 0.3 + 384, turns: 1, source: self });
        }
        // E4 駐留文明的誓言: start with 4 stacks of 灼熱意志.
        if (eid(ctx, self) >= 4) addStack(ctx, self, 4);
      } else if (event.type === 'turnStart' && event.unit === self) {
        // A6 行勝思: at turn start, if shielded, ATK +15% and restore 5 Energy until the action ends.
        if (bShielded(ctx, self)) {
          ctx.apply(self, { id: 'tb:pres:a6', name: '行勝思', kind: 'buff', stats: { ATK_P: 0.15 }, turns: 'turnEnd'
 }, self);
          ctx.restoreEnergy(self, 5, '行勝思');
        }
      } else if (event.type === 'afterAttack' && ctx.isEnemy(event.unit) && event.targets.includes(self)) {
        // Talent: every time an enemy attacks him, +1 灼熱意志.
        addStack(ctx, self, 1);
      }
    },
  };
}

/** True when the unit has any shield left. */
function bShielded(ctx: Ctx, i: number): boolean {
  return ctx.unit(i).statuses.some((s) => (s.shield ?? 0) > 1e-9);
}

interface TrailblazerHarmonyState {
  /** Remaining turns of 伴舞 (decremented at the Trailblazer's own turn start). */
  danceTurns: number;
  /** The first Skill of the battle already refunded its Skill Point (E1). */
  firstSkillDone: boolean;
  /** Technique 即刻！獨奏團 pending: battle-start team Break Effect +30% for 2 turns. */
  tech?: boolean;
}

/**
 * Trailblazer • Harmony (8005/8006), Imaginary Break support. The Ultimate gives every ally
 * 【伴舞】 (Break Effect + a share of the Ultimate's multiplier), after which their attacks on
 * Weakness-Broken enemies turn the attack's toughness reduction into Super Break DMG. The Skill
 * bounces 4 extra hits (E6: 6). Approximation: the Skill's toughness is 10 per hit, doubled on
 * the first hit by A4.
 */
export function trailblazerHarmonyKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Imaginary' = 'Imaginary';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TrailblazerHarmonyState => modState<TrailblazerHarmonyState>(ctx, self, id);
  const removeDance = (ctx: Ctx): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'tb:harmony:dance');
  };
  /** A2 衛我起舞: Super Break DMG bonus by the number of enemies on the field (5/4/3/2/1 → 20–60%). */
  const danceBonus = (ctx: Ctx, self: number): number => {
    const n = ctx.enemiesOf(self).length;
    if (n >= 5) return 0.2;
    if (n === 4) return 0.3;
    if (n === 3) return 0.4;
    if (n === 2) return 0.5;
    return 0.6;
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 30,
    sp: -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const mult = sv(char, 'skill', l, 0);
      // The skill text fixes 4 extra hits (E6: 6); params[1] (=2) is not that count.
      const extra = 4 + (eid(ctx, self) >= 6 ? 2 : 0);
      // A4 隨波逐流: the first toughness reduction dealt by the Skill is doubled.
      ctx.attack(self, t, atkHit(el, 'skill', mult, 20), 'skill', char.skills.skill?.name);
      for (let i = 0; i < extra; i++) {
        const target = randomFoe(ctx, self);
        if (target < 0) break;
        ctx.attack(self, target, atkHit(el, 'skill', mult, 10), 'skill', `${char.skills.skill?.name}·${i + 2}`);
      }
      const st = stateOf(ctx, self);
      // E6 adds 2 extra bounce hits, each generating 6 base Energy (42 total vs 30 at E0–E5).
      if (eid(ctx, self) >= 6) ctx.gainEnergy(self, 12, '星魂6·額外彈射');
      if (!st.firstSkillDone) {
        st.firstSkillDone = true;
        if (eid(ctx, self) >= 1) ctx.changeSp(1, self);
      }
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 5,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const st = stateOf(ctx, self);
      st.danceTurns = Math.round(sv(char, 'ult', l, 0));
      const be = sv(char, 'ult', l, 2);
      for (const a of ctx.teamTargetsOf(self)) {
        if (ctx.alive(a)) ctx.apply(a, { id: 'tb:harmony:dance', name: '伴舞', kind: 'buff', stats: { BE: be }, manualTurns: true, durationLabel: `${st.danceTurns} 回合（開拓者回合開始遞減）` }, self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '即刻！獨奏團',
    use: (ctx, self) => {
      // 800507 即刻！獨奏團: battle-start all allies' Break Effect +30% for 2 turns.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·即刻！獨奏團：進入戰鬥時我方全體擊破特攻 +30%（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TrailblazerHarmonyState => ({ danceTurns: 0, firstSkillDone: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        if (st.tech) {
          st.tech = false;
          for (const a of ctx.teamTargetsOf(self)) {
            if (ctx.alive(a)) ctx.apply(a, { id: 'tb:harmony:tech', name: '即刻！獨奏團', kind: 'buff', stats: { BE: 0.3 }, turns: 2 }, self);
          }
        }
        // E2 越獄的跨洋彩虹: ERR +25% for 3 turns.
        if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'tb:harmony:e2', name: '越獄的跨洋彩虹', kind: 'buff', stats: { ERR: 0.25 }, turns: 3 }, self);
      } else if (event.type === 'turnStart' && event.unit === self && st.danceTurns > 0) {
        st.danceTurns -= 1;
        if (st.danceTurns <= 0) removeDance(ctx);
        else {
          for (let i = 0; i < ctx.count(); i++) {
            const inst = ctx.status(i, 'tb:harmony:dance');
            if (inst) inst.durationLabel = `${st.danceTurns} 回合（開拓者回合開始遞減）`;
          }
        }
      } else if (event.type === 'break' && ctx.isEnemy(event.target)) {
        // Talent 全屏段的高空踏歌: whenever an enemy's Weakness is broken (by anyone), restore 5–10 Energy.
        if (!event.again) ctx.restoreEnergy(self, sv(char, 'talent', lv(ctx, self, 'talent'), 0), '全屏段的高空踏歌');
        // A6 劇院之帽: after an ally breaks a Weakness, delay the enemy by 30%.
        if (ctx.def(event.source).side === 'ally' && !event.again) ctx.delay(event.target, 0.3);
      } else if (event.type === 'afterAttack' && event.kind !== 'technique' && ctx.def(event.unit).side === 'ally' && event.toughness && st.danceTurns > 0) {
        // 伴舞: an ally holding 伴舞 attacks a Weakness-Broken enemy → its toughness reduction becomes Super Break DMG.
        for (const t of event.targets) {
          if (!ctx.alive(t) || !ctx.isEnemy(t) || !ctx.unit(t).broken) continue;
          if (!ctx.status(event.unit, 'tb:harmony:dance')) continue;
          dealSuperBreak(ctx, event.unit, t, event.toughness[t] ?? 0, 1 + danceBonus(ctx, self), '伴舞·超擊破', { fixedToughness: true });
        }
      }
    },
  };
}
