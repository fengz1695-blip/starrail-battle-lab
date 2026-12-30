import type { Ability, Ctx, Element, HitSpec, Kit, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';

const INSIGHT = 'therta:insight';
/** Raw 140109 我有一個大膽的想法 (Lv 1–15): [wave ATK mult, +1 解讀, final AoE ATK mult]. */
const ENHANCED_SKILL_140109: number[][] = [
  [0.4, 1, 0.2], [0.44, 1, 0.22], [0.48, 1, 0.24], [0.52, 1, 0.26], [0.56, 1, 0.28],
  [0.6, 1, 0.3], [0.65, 1, 0.325], [0.7, 1, 0.35], [0.75, 1, 0.375], [0.8, 1, 0.4],
  [0.84, 1, 0.42], [0.88, 1, 0.44], [0.92, 1, 0.46], [0.96, 1, 0.48], [1, 1, 0.5],
];

interface TheHertaState {
  /** 靈感 stacks (max 4); while held, the Skill is enhanced. */
  inspiration: number;
  /** 謎底 stacks (max 99), +1 whenever an enemy receives 解讀; each adds +1% to the next Ultimate. */
  riddles: number;
  /** 解讀 stacks per enemy index (mirrored onto the `therta:insight` debuff). */
  insight: Record<string, number>;
  /** Technique 看看好看的 pending: ATK +60% for 2 turns at battle start. */
  tech?: boolean;
}

/**
 * 大黑塔 The Herta (1401) — Erudition / Ice. 解讀 stacks mark enemies (max 42); the enhanced
 * Skill 我有一個大膽的想法 scales with the primary target's 解讀, the Ultimate reorders 解讀
 * toward elites and grants 靈感 + an extra turn, and every 解讀 applied builds 謎底 for the
 * next Ultimate.
 */
export function theHertaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TheHertaState => modState<TheHertaState>(ctx, self, id);
  const maxInsight = (ctx: Ctx, self: number): number => Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 2));
  const maxInspiration = (ctx: Ctx, self: number): number => Math.round(sv(char, 'ult', lv(ctx, self, 'ult'), 5));
  const insightOf = (ctx: Ctx, self: number, t: number): number => stateOf(ctx, self).insight[String(t)] ?? 0;
  /** Number of other Erudition characters in the team (alive, excluding summons). */
  const eruditionCount = (ctx: Ctx): number => {
    let n = 0;
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
      if (getCharacter(d.key.split(':')[0])?.path === 'Erudition') n++;
    }
    return n;
  };
  const setInsight = (ctx: Ctx, self: number, t: number, n: number): void => {
    if (!ctx.isEnemy(t) || !ctx.alive(t)) return;
    const st = stateOf(ctx, self);
    const next = Math.max(0, Math.min(maxInsight(ctx, self), Math.floor(n)));
    if (next <= 0) {
      delete st.insight[String(t)];
      ctx.removeStatus(t, INSIGHT);
      return;
    }
    st.insight[String(t)] = next;
    const inst = ctx.status(t, INSIGHT);
    if (!inst) {
      ctx.apply(t, { id: INSIGHT, name: '解讀', kind: 'debuff', maxStacks: maxInsight(ctx, self), manualTurns: true, durationLabel: '層數' }, self);
      const created = ctx.status(t, INSIGHT);
      if (created) created.stacks = next;
    } else {
      inst.stacks = next;
    }
    ctx.touch(t);
  };
  /** Apply 解讀 stacks; every stack applied grants 謎底 (A6). */
  const addInsight = (ctx: Ctx, self: number, t: number, n = 1): void => {
    if (n <= 0 || !ctx.alive(t) || !ctx.isEnemy(t)) return;
    const before = insightOf(ctx, self, t);
    const next = Math.min(maxInsight(ctx, self), before + n);
    setInsight(ctx, self, t, next);
    const gained = next - before;
    if (gained > 0) {
      const st = stateOf(ctx, self);
      st.riddles = Math.min(99, st.riddles + gained);
      ctx.touch(self);
    }
  };
  const gainInspiration = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    st.inspiration = Math.min(maxInspiration(ctx, self), st.inspiration + n);
    ctx.touch(self);
  };
  const prioritised = (ctx: Ctx, list: number[]): number[] => {
    // Elite-or-boss enemies first, preserving order otherwise.
    const rank = (t: number): number => {
      const r = ctx.def(t).enemy?.rank;
      return r === 'elite' || r === 'boss' ? 0 : 1;
    };
    return [...list].sort((a, b) => rank(a) - rank(b));
  };
  /** Transfer 解讀 of a leaving/defeated enemy to another target (elites first). */
  const transferInsight = (ctx: Ctx, self: number, from: number, amount: number): void => {
    if (amount <= 0) return;
    const targets = prioritised(ctx, ctx.enemiesOf(self).filter((t) => t !== from && insightOf(ctx, self, t) < maxInsight(ctx, self)));
    if (targets.length) addInsight(ctx, self, targets[0], amount);
  };
  const skillMultCell = (ctx: Ctx, self: number, variant: 0 | 1): number => sv(char, 'talent', lv(ctx, self, 'talent'), variant);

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

  /**
   * The Skill and the enhanced Skill share the 3-wave pattern: primary hit (toughness 10), then
   * twice on the target (5) and its neighbours (5). The data has no toughness value for this
   * skill; the split is an approximation (total 20 on the primary target).
   */
  const hitThreeWaves = (ctx: Ctx, self: number, t: number, specFor: (primary: boolean) => Partial<HitSpec>, name: string): void => {
    ctx.attack(self, t, atkHit(el, 'skill', 1, 10, { ...specFor(true), name }), 'skill', name);
    for (let i = 0; i < 2; i++) {
      if (!ctx.alive(t)) break;
      const group = [t, ...adjacentFoes(ctx, self, t)].filter((x) => ctx.alive(x));
      for (const x of group) {
        if (!ctx.alive(x)) continue;
        ctx.attack(self, x, atkHit(el, 'skill', 1, 5, { ...specFor(x === t), name: `${name}·${i + 2}` }), 'skill', `${name}·${i + 2}`);
      }
    }
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const mult = sv(char, 'skill', lv(ctx, self, 'skill'), 0);
      hitThreeWaves(ctx, self, t, () => ({ scaling: { ATK: mult } }), char.skills.skill?.name ?? 'skill');
      addInsight(ctx, self, t, Math.round(sv(char, 'skill', lv(ctx, self, 'skill'), 1)));
    },
  };

  const enhancedSkill: Ability = {
    id: 'enhancedSkill',
    kind: 'skill',
    name: '我有一個大膽的想法',
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'skill');
      const row = ENHANCED_SKILL_140109[Math.max(0, Math.min(ENHANCED_SKILL_140109.length - 1, l - 1))];
      const waveMult = row[0];
      const finalMult = row[2];
      // 140109: first hit also applies +1 解讀 to the primary target (building 謎底), while Talent's
      // multiplier bonus reads the primary target's 解讀 stacks held on cast.
      let stacks = insightOf(ctx, self, t);
      // E1: also count 50% of the highest 解讀 among the primary target and its adjacent enemies.
      if (eid(ctx, self) >= 1) {
        let best = insightOf(ctx, self, t);
        for (const a of adjacentFoes(ctx, self, t)) best = Math.max(best, insightOf(ctx, self, a));
        stacks += 0.5 * best;
      }
      const erudition2 = eruditionCount(ctx) >= 2;
      const factor = erudition2 ? 2 : 1;
      // Talent 140104: increases the enhanced Skill's ATK DMG multiplier (傷害倍率提高).
      const mainMultBonus = stacks > 0 ? skillMultCell(ctx, self, 0) * stacks * factor : 0;
      const otherMultBonus = stacks > 0 ? skillMultCell(ctx, self, 1) * stacks * factor : 0;
      // A2 冷漠的誠實: at 42 解讀 on the primary target, DMG dealt +50%.
      const capBoost = insightOf(ctx, self, t) >= maxInsight(ctx, self) - 1e-9 ? 0.5 : 0;
      addInsight(ctx, self, t, Math.round(row[1]));
      hitThreeWaves(
        ctx,
        self,
        t,
        (primary) => ({ scaling: { ATK: waveMult + (primary ? mainMultBonus : otherMultBonus) }, ...(capBoost > 0 ? { dmgBoost: capBoost } : {}) }),
        '我有一個大膽的想法',
      );
      // Final 4th hit on all enemies (#3: 20%→40% ATK + Talent multiplier bonus).
      for (const foe of ctx.enemiesOf(self)) {
        if (!ctx.alive(foe)) continue;
        const mult = finalMult + (foe === t ? mainMultBonus : otherMultBonus);
        ctx.attack(self, foe, atkHit(el, 'skill', mult, 5, { ...(capBoost > 0 ? { dmgBoost: capBoost } : {}), name: '我有一個大膽的想法·終擊' }), 'skill', '我有一個大膽的想法·終擊');
      }
      // Reset the primary target's 解讀 (E1: to 15 stacks instead of 1).
      if (ctx.alive(t)) setInsight(ctx, self, t, eid(ctx, self) >= 1 ? 15 : 1);
      st.inspiration = Math.max(0, st.inspiration - 1);
      ctx.touch(self);
      // E2: after the enhanced Skill, the next action advances by 35%.
      if (eid(ctx, self) >= 2) ctx.advance(self, 0.35);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      // Reorder 解讀 stacks: highest stacks go to elite-or-boss enemies first.
      const order = prioritised(ctx, enemies);
      const stacksList = order.map((t) => insightOf(ctx, self, t)).sort((a, b) => b - a);
      order.forEach((t, i) => setInsight(ctx, self, t, stacksList[i]));
      const base = sv(char, 'ult', l, 0);
      // A6 飢餓的地景 (+1% per 謎底) and E6 (+140% / +250% / +400%) are additive to Ultimate ATK multiplier.
      const bonus = 0.01 * st.riddles + (eid(ctx, self) >= 6 ? (enemies.length >= 3 ? 1.4 : enemies.length === 2 ? 2.5 : 4) : 0);
      const atkBuff = sv(char, 'ult', l, 3);
      const buffTurns = Math.round(sv(char, 'ult', l, 4));
      ctx.apply(self, { id: 'therta:ult', name: '早就說了是魔法吧', kind: 'buff', stats: { ATK_P: atkBuff }, turns: buffTurns }, self);
      ctx.attack(self, enemies, atkHit(el, 'ult', base + bonus, char.skills.ult?.toughness ?? 20, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      // A6 謎底 is not consumed by the Ultimate: the stacks persist (max 99) and boost every Ultimate.
      gainInspiration(ctx, self, 1 + (eid(ctx, self) >= 2 ? 1 : 0));
      // 終結技發動後立即行動 (100% action advance, not an extra turn).
      ctx.advance(self, 1);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '看看好看的',
    use: (ctx, self) => {
      // 140107 看看好看的: next battle start The Herta's ATK +60% for 2 turns.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·看看好看的：進入戰鬥時大黑塔攻擊力 +60%（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TheHertaState => ({ inspiration: 0, riddles: 0, insight: {} }),
    abilities: { basic, skill, enhancedSkill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const st = stateOf(ctx, self);
      const out = [...enemies.map((t) => ({ ability: 'basic', targets: [t] }))];
      if (ctx.st.sp >= 1) {
        const ability = st.inspiration > 0 ? 'enhancedSkill' : 'skill';
        out.push(...enemies.map((t) => ({ ability, targets: [t] })));
      }
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: ctx.enemiesOf(self) }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1) {
        // Aim the Skill at the enemy holding the most 解讀 (elites first on ties).
        const best = [...enemies].sort((a, b) => insightOf(ctx, self, b) - insightOf(ctx, self, a))[0];
        return { ability: st.inspiration > 0 ? 'enhancedSkill' : 'skill', targets: [best] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self): Stats | undefined => {
      // E6: Ice RES PEN +20%.
      return eid(ctx, self) >= 6 ? { Ice_RES_PEN: 0.2 } : undefined;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        if (st.tech) {
          st.tech = false;
          ctx.apply(self, { id: 'therta:tech', name: '看看好看的', kind: 'buff', stats: { ATK_P: 0.6 }, turns: 2 }, self);
        }
        // Talent: every enemy enters battle with 1 解讀; E2 grants 1 extra 靈感 at battle start.
        for (const t of ctx.enemiesOf(self)) addInsight(ctx, self, t, 1);
        if (eid(ctx, self) >= 2) gainInspiration(ctx, self, 1);
      } else if (event.type === 'waveStart' || event.type === 'enemyEnter') {
        if (!ctx.alive(self)) return;
        const enemies = ctx.enemiesOf(self);
        if (event.type === 'enemyEnter' && ctx.isEnemy(event.unit)) addInsight(ctx, self, event.unit, 1);
        if (event.type === 'waveStart') {
          // Talent: at each wave start, 25 解讀 on one random enemy, elites first.
          const pool = prioritised(ctx, enemies.filter((t) => (ctx.def(t).enemy?.rank === 'elite' || ctx.def(t).enemy?.rank === 'boss') && insightOf(ctx, self, t) < maxInsight(ctx, self)));
          const pickList = pool.length ? pool : enemies;
          const pick = pickList[Math.floor(ctx.random() * pickList.length)] ?? randomFoe(ctx, self);
          if (pick >= 0) addInsight(ctx, self, pick, Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 5)));
        }
      } else if (event.type === 'unitDown' && ctx.isEnemy(event.unit)) {
        // A defeated enemy's 解讀 transfers to a surviving enemy (elites first).
        const amount = insightOf(ctx, self, event.unit);
        delete st.insight[String(event.unit)];
        ctx.removeStatus(event.unit, INSIGHT);
        if (amount > 0 && ctx.alive(self)) transferInsight(ctx, self, event.unit, amount);
      } else if (event.type === 'afterAttack' && event.kind !== 'technique' && ctx.def(event.unit).side === 'ally' && ctx.alive(self)) {
        // A2 冷漠的誠實: attacks by any ally apply 1 解讀 to every enemy hit and restore 3 Energy per
        // target hit (max 5 counted; the A4 trace counts at least 3).
        const hits = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t));
        for (const t of hits) addInsight(ctx, self, t, 1);
        const counted = Math.min(5, Math.max(hits.length, 3));
        if (counted > 0) ctx.restoreEnergy(self, 3 * counted, '行跡·冷漠的誠實');
        // A4 視界外來信: 1 more 解讀 on the hit enemy holding the most stacks; an Erudition attacker adds 2 more.
        if (hits.length) {
          const top = [...hits].sort((a, b) => insightOf(ctx, self, b) - insightOf(ctx, self, a))[0];
          const attackerErudition = getCharacter(ctx.def(event.unit).key.split(':')[0])?.path === 'Erudition';
          addInsight(ctx, self, top, 1 + (attackerErudition ? 2 : 0));
        }
      }
    },
  };
}
