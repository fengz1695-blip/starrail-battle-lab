import type { Ability, Ctx, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

interface SaberState {
  /** Current 炉心共鸣 stacks. */
  stacks: number;
  /** Cumulative 炉心共鸣 gained this battle (E2/A6 scaling). */
  totalGained: number;
  /** Ultimate has been used: the next Basic is 解放的金色王權. */
  enhanced: boolean;
  /** Technique: next battle start ATK +35% and +2 炉心共鸣. */
  tech: boolean;
  /** E6 ultimate count for the 300-Energy refund cadence. */
  ults: number;
  /** E4 stacks of post-Ultimate Wind RES PEN (max 3). */
  e4Stacks: number;
}

export function saberKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Wind' = 'Wind';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): SaberState => modState<SaberState>(ctx, self, id);
  const gain = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    st.stacks += n;
    st.totalGained += n;
    ctx.touch(self);
  };
  const syncA6 = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const stacks = Math.min(8, st.totalGained);
    const existing = ctx.status(self, 'saber:a6');
    if (stacks <= 0) {
      if (existing) ctx.removeStatus(self, 'saber:a6');
      return;
    }
    if (existing) {
      if ((existing.stats?.CD ?? 0) === 0.04 * stacks) return;
      existing.stats = { CD: 0.04 * stacks };
      ctx.touch(self);
    } else {
      ctx.apply(self, { id: 'saber:a6', name: '星之冠冕', kind: 'buff', stats: { CD: 0.04 * stacks } }, self);
    }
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
      if (eid(ctx, self) >= 1) {
        gain(ctx, self, 1);
        syncA6(ctx, self);
      }
    },
  };

  const enhanced: Ability = {
    id: 'enhanced',
    kind: 'basic',
    name: '解放的金色王權',
    energy: 30,
    sp: 1,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      // Max-level values from the Wiki (75–150% AoE; +150% with 2 enemies / +220% with 1).
      ctx.attack(self, enemies, { element: el, kind: 'basic', scaling: { ATK: 1.5 }, toughness: 20 }, 'basic', '解放的金色王權');
      const extra = enemies.length === 1 ? 2.2 : 1.5;
      ctx.attack(self, enemies, { element: el, kind: 'basic', scaling: { ATK: extra }, toughness: 0 }, 'basic', '解放的金色王權·額外');
      gain(ctx, self, 2);
      if (eid(ctx, self) >= 1) gain(ctx, self, 1);
      stateOf(ctx, self).enhanced = false;
      syncA6(ctx, self);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'skill');
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const maxEnergy = ctx.def(self).maxEnergy;
      const skillEnergy = char.skills.skill?.energy ?? 30;
      const canRestore = st.stacks > 0 && ctx.unit(self).energy + skillEnergy + 8 * st.stacks >= maxEnergy - 1e-9;
      let mult = sv(char, 'skill', l, 0);
      if (canRestore) {
        const bonus = sv(char, 'skill', l, 3) + (eid(ctx, self) >= 2 ? 0.07 * st.stacks : 0);
        mult += bonus * st.stacks;
        ctx.restoreEnergy(self, 8 * st.stacks, '龍之爐心');
        st.stacks = 0;
        ctx.touch(self);
      } else {
        gain(ctx, self, 3);
      }
      ctx.attack(self, t, { element: el, kind: 'skill', scaling: { ATK: mult }, toughness: char.skills.skill?.toughness ?? 20 }, 'skill', char.skills.skill?.name);
      for (const a of adjacentFoes(ctx, self, t)) {
        if (ctx.alive(a)) ctx.attack(self, a, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 1) }, toughness: 0 }, 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      // A6 星之冠冕: Skill grants CD +50% for 2 turns and +4% CD per 炉心共鳴 gained (max 8).
      ctx.apply(self, { id: 'saber:skill', name: '星之冠冕', kind: 'buff', stats: { CD: 0.5 }, turns: 2 }, self);
      syncA6(ctx, self);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const st = stateOf(ctx, self);
      st.enhanced = true;
      st.ults += 1;
      if (eid(ctx, self) >= 4) {
        st.e4Stacks = Math.min(3, st.e4Stacks + 1);
        ctx.apply(self, { id: 'saber:e4', name: '十六個冬日的奇遇', kind: 'buff', stats: { Wind_RES_PEN: 0.04 * st.e4Stacks }, maxStacks: 3 }, self);
      }
      if (eid(ctx, self) >= 6 && (st.ults === 1 || (st.ults - 1) % 3 === 0)) {
        ctx.restoreEnergy(self, 300, '守護命運長夜');
      }
      ctx.attack(self, ctx.enemiesOf(self), { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 40 }, 'ult', char.skills.ult?.name);
      for (let i = 0; i < sv(char, 'ult', l, 2); i++) {
        const t = ctx.enemiesOf(self)[Math.floor(ctx.random() * Math.max(1, ctx.enemiesOf(self).length))];
        if (t !== undefined) ctx.attack(self, t, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 1) }, toughness: 0 }, 'ult', `${char.skills.ult?.name}·額外`);
      }
      syncA6(ctx, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：下一場戰鬥開始時攻擊 +35%（2 回合）並獲得 2 點【爐心共鳴】');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): SaberState => ({ stacks: 0, totalGained: 0, enhanced: false, tech: false, ults: 0, e4Stacks: 0 }),
    abilities: { basic, enhanced, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const st = stateOf(ctx, self);
      if (st.enhanced) return enemies.map((t) => ({ ability: 'enhanced', targets: [t] }));
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.enhanced) return { ability: 'enhanced', targets: [enemies[0]] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const e = eid(ctx, self);
      const out: Stats = {};
      // A2 龍之騎士: CRIT Rate +20%.
      out.CR = 0.2;
      // E4: Wind RES PEN +8%; E6 adds 20% on Ultimate damage (handled in modifyHit).
      if (e >= 4) out.Wind_RES_PEN = (out.Wind_RES_PEN ?? 0) + 0.08;
      return out;
    },
    modifyHit: (ctx, self, m, _target, hit) => {
      const e = eid(ctx, self);
      if (e >= 1 && hit.kind === 'ult') m.dmgBoost += 0.6;
      if (e >= 2) {
        const total = stateOf(ctx, self).totalGained;
        m.defIgnore += 0.01 * Math.min(15, total);
      }
      if (e >= 6 && hit.kind === 'ult') m.resPen += 0.2;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        gain(ctx, self, 1);
        const maxEnergy = ctx.def(self).maxEnergy;
        if (ctx.unit(self).energy < maxEnergy * 0.6 - 1e-9) ctx.restoreEnergy(self, maxEnergy * 0.6 - ctx.unit(self).energy, '湖之祝福');
        if (st.tech) {
          st.tech = false;
          ctx.apply(self, { id: 'saber:tech', name: '騎士王的登場', kind: 'buff', stats: { ATK_P: 0.35 }, turns: 2 }, self);
          gain(ctx, self, 2);
        }
        syncA6(ctx, self);
      } else if (event.type === 'ult' && ctx.def(event.unit).side === 'ally') {
        // Talent: any ally Ultimate grants +30–60% DMG for 2 turns and +3 炉心共鳴.
        ctx.apply(self, { id: 'saber:talent', name: '龍之爐心', kind: 'buff', stats: { DMG_P: sv(char, 'talent', lv(ctx, self, 'talent'), 2) }, turns: sv(char, 'talent', lv(ctx, self, 'talent'), 3) }, self);
        gain(ctx, self, 3);
        syncA6(ctx, self);
      }
    },
  };
}
