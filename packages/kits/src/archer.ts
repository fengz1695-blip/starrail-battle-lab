import type { Ability, Ctx, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';

interface ArcherState {
  /** 充能 (max 4). */
  charge: number;
  /** 回路连接 active. */
  active: boolean;
  /** Stacks of the Skill DMG bonus (max 2, E6: 3). */
  stacks: number;
  /** Skills cast in the current 回路连接 state (max 5). */
  count: number;
  /** The state was just exited; only Basic is offered until the turn ends. */
  justExited: boolean;
  /** E2 implanted Quantum weakness target, for expiry cleanup. */
  e2Target: number;
}

export function archerKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Quantum' = 'Quantum';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): ArcherState => modState<ArcherState>(ctx, self, id);
  // The game data lists 技能點 -2 for 偽•螺旋劍/結束 (2 SP per cast).
  const skillCost = Math.max(1, -(char.skills.skill?.sp ?? -1));
  const maxStacks = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 6 ? 3 : 2);
  const exitState = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.active = false;
    st.stacks = 0;
    st.count = 0;
    st.justExited = true;
    ctx.touch(self);
  };
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    st.charge = Math.min(4, st.charge + n);
    ctx.touch(self);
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
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    keepTurn: true,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const st = stateOf(ctx, self);
      const mult = sv(char, 'skill', l, 0);
      const dmgBoost = st.active ? sv(char, 'skill', l, 1) * st.stacks : 0;
      ctx.attack(self, t, { element: el, kind: 'skill', scaling: { ATK: mult }, toughness: char.skills.skill?.toughness ?? 20, dmgBoost, ...(eid(ctx, self) >= 6 ? { defIgnore: 0.2 } : {}) }, 'skill', char.skills.skill?.name);
      if (!st.active) {
        st.active = true;
        st.stacks = 1;
        st.count = 1;
      } else {
        st.stacks = Math.min(maxStacks(ctx, self), st.stacks + 1);
        st.count += 1;
      }
      if (eid(ctx, self) >= 1 && st.count === 3) ctx.changeSp(2, self);
      // Exit after 5 Skills, or when there are not enough Skill Points for another one.
      const spAfter = ctx.st.sp + (char.skills.skill?.sp ?? -1);
      if (st.count >= 5 || spAfter < skillCost) exitState(ctx, self);
      else ctx.touch(self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'ult');
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      addCharge(ctx, self, sv(char, 'ult', l, 1));
      if (eid(ctx, self) >= 2) {
        ctx.apply(t, { id: 'archer:e2', name: '未能實現的幸福', kind: 'debuff', stats: { Quantum_RES_PEN: 0.2 }, turns: 2 }, self);
        ctx.implantWeakness(t, 'Quantum', self);
        stateOf(ctx, self).e2Target = t;
      }
      ctx.attack(self, t, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 30, ...(eid(ctx, self) >= 4 ? { dmgBoost: 1.5 } : {}) }, 'ult', char.skills.ult?.name);
    },
  };

  /** 101509 結束: exit 迴路連接 manually and end the turn. */
  const endCircuit: Ability = {
    id: 'endCircuit',
    kind: 'skill',
    name: '結束',
    energy: 0,
    sp: 0,
    notSkill: true,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      st.active = false;
      st.stacks = 0;
      st.count = 0;
      ctx.touch(self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '千里眼',
    use: (ctx, self) => {
      // 101507 千里眼 (params [2, 1]): 200% ATK Quantum to all enemies on entering battle, and gain 1 charge.
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, { element: el, kind: 'technique', scaling: { ATK: 2 }, name: '千里眼' }, 'technique', '千里眼');
      addCharge(ctx, self, 1);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): ArcherState => ({ charge: 0, active: false, stacks: 0, count: 0, justExited: false, e2Target: -1 }),
    abilities: { basic, skill, endCircuit, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const st = stateOf(ctx, self);
      if (st.justExited) return enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (st.active) {
        const out = ctx.st.sp >= skillCost && st.count < 5 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [];
        out.push({ ability: 'endCircuit', targets: [] });
        return out;
      }
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= skillCost) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.active) {
        if (ctx.st.sp >= skillCost && st.count < 5) return { ability: 'skill', targets: [enemies[0]] };
        return { ability: 'endCircuit', targets: [] };
      }
      if (!st.justExited && ctx.st.sp >= skillCost) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    maxSp: () => 2,
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') addCharge(ctx, self, 1);
      if (event.type === 'turnStart' && event.unit === self) {
        st.justExited = false;
        if (eid(ctx, self) >= 6) ctx.changeSp(1, self);
        if (st.active && ctx.st.sp < skillCost) exitState(ctx, self);
        if (st.e2Target >= 0) {
          const t = st.e2Target;
          if (!ctx.alive(t) || !ctx.status(t, 'archer:e2')) {
            const enemy = ctx.def(t).enemy;
            const u = ctx.unit(t);
            if (enemy && !enemy.weaknesses.includes('Quantum')) u.extraWeaknesses = u.extraWeaknesses.filter((e) => e !== 'Quantum');
            st.e2Target = -1;
          }
        }
      }
      if (event.type === 'sp' && event.delta > 0 && ctx.st.sp >= 4) {
        ctx.apply(self, { id: 'archer:a6', name: '守護者', kind: 'buff', stats: { CD: 1.2 }, turns: 1, skipTick: ctx.st.current === self }, self);
      }
      if (event.type === 'afterAttack' && event.unit !== self && ctx.def(event.unit).side === 'ally' && st.charge > 0) {
        const target = event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t)) ?? randomFoe(ctx, self);
        if (target < 0) return;
        st.charge -= 1;
        ctx.touch(self);
        ctx.attack(self, target, { element: el, kind: 'fua', scaling: { ATK: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, toughness: char.skills.talent?.toughness ?? 10 }, 'fua', '心眼（真）');
        ctx.gainEnergy(self, char.skills.talent?.energy ?? 5, '心眼（真）');
        ctx.changeSp(1, self);
      }
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && ctx.enemiesOf(self).length === 0) exitState(ctx, self);
    },
  };
}
