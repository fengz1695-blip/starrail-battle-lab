import type { Ability, Ctx, Kit, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { cleanseOne, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';
import { isActiveSummon } from './relicConditions.ts';

interface SundayState {
  /** Technique pending: first Skill on an ally next battle grants +50% DMG for 2 turns. */
  tech: boolean;
  /** Current 蒙福者 target and its active summon (if any). */
  blessedTarget: number;
  blessedSummon: number;
  blessedLeft: number;
  /** E2: first Ultimate restores 2 Skill Points. */
  e2UltUsed: boolean;
}

/** Active real summon owned by `master` (countdowns such as Robin's Concerto are excluded). */
function activeSummonOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.summon && ctx.masterOf(i) === master && isActiveSummon(ctx, i)) return i;
  }
  return -1;
}

/** Pick Sunday's preferred carry target: active blessed ally, else highest-ATK non-Harmony ally, else highest-ATK teammate, else self. */
function pickSundayCarry(ctx: Ctx, self: number, blessedTarget: number): number {
  const allies = ctx.alliesOf(self);
  if (blessedTarget >= 0 && blessedTarget !== self && allies.includes(blessedTarget)) return blessedTarget;
  const others = allies.filter((a) => a !== self);
  const nonHarmony = others.filter((a) => getCharacter(ctx.def(a).key.split(':')[0])?.path !== 'Harmony');
  const pool = nonHarmony.length ? nonHarmony : others;
  if (!pool.length) return self;
  return [...pool].sort((a, b) => {
    const sumDiff = Number(activeSummonOf(ctx, b) >= 0) - Number(activeSummonOf(ctx, a) >= 0);
    if (sumDiff !== 0) return sumDiff;
    return (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0);
  })[0];
}

export function sundayKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Imaginary' = 'Imaginary';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): SundayState => modState<SundayState>(ctx, self, id);

  const removeBlessed = (ctx: Ctx, self: number): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'sunday:blessed');
    const st = stateOf(ctx, self);
    st.blessedTarget = -1;
    st.blessedSummon = -1;
    st.blessedLeft = 0;
  };

  const applyBlessed = (ctx: Ctx, self: number, target: number, summon: number): void => {
    const l = lv(ctx, self, 'ult');
    const cd = (ctx.stats(self).CD ?? 0) * sv(char, 'ult', l, 1) + sv(char, 'ult', l, 3);
    const stats: Stats = { CD: cd };
    if (eid(ctx, self) >= 2) stats.DMG_P = 0.3;
    const spec = { id: 'sunday:blessed', name: '蒙福者', kind: 'buff' as const, stats, durationLabel: '3 回合（星期日回合開始遞減）' };
    ctx.apply(target, spec, self);
    if (summon >= 0) ctx.apply(summon, spec, self);
    const st = stateOf(ctx, self);
    st.blessedTarget = target;
    st.blessedSummon = summon;
    st.blessedLeft = sv(char, 'ult', l, 2);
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
    use: (ctx, self, targets) => {
      const target = targets[0] ?? self;
      if (!ctx.alive(target)) return;
      const l = lv(ctx, self, 'skill');
      const st = stateOf(ctx, self);
      const summon = activeSummonOf(ctx, target);
      const targetPath = getCharacter(ctx.def(target).key.split(':')[0])?.path;
      // Advancing the target and its summon does not work on Harmony targets.
      if (targetPath !== 'Harmony') {
        ctx.advance(target, 1);
        if (summon >= 0) ctx.advance(summon, 1);
      }
      const dmg = sv(char, 'skill', l, 1) + (summon >= 0 ? sv(char, 'skill', l, 3) : 0);
      const skillBuff = { id: 'sunday:skill', name: '紙與儀典的恩賜', kind: 'buff' as const, stats: { DMG_P: dmg } as Stats, turns: sv(char, 'skill', l, 2) };
      ctx.apply(target, skillBuff, self);
      if (summon >= 0) ctx.apply(summon, skillBuff, self);
      // Talent: CR +10–20% for 3 turns (E6: stacks up to 3, +1 turn).
      const talentTurns = sv(char, 'talent', lv(ctx, self, 'talent'), 1) + (eid(ctx, self) >= 6 ? 1 : 0);
      const talentBuff = { id: 'sunday:talent', name: '天賦·傾訴之肉身', kind: 'buff' as const, stats: { CR: sv(char, 'talent', lv(ctx, self, 'talent'), 0) } as Stats, maxStacks: eid(ctx, self) >= 6 ? 3 : 1, turns: talentTurns };
      ctx.apply(target, talentBuff, self);
      if (summon >= 0) ctx.apply(summon, talentBuff, self);
      if (eid(ctx, self) >= 1) {
        ctx.apply(target, { id: 'sunday:e1', name: '千紀沉寂之末', kind: 'buff', stats: { DEF_PEN: 0.16 }, turns: 2 }, self);
        if (summon >= 0) ctx.apply(summon, { id: 'sunday:e1', name: '千紀沉寂之末', kind: 'buff', stats: { DEF_PEN: 0.4 }, turns: 2 }, self);
      }
      cleanseOne(ctx, target);
      if (ctx.status(target, 'sunday:blessed')) ctx.changeSp(1, self);
      if (st.tech) {
        st.tech = false;
        ctx.apply(target, { id: 'sunday:tech', name: '秘技·主日', kind: 'buff', stats: { DMG_P: 0.5 }, turns: 2 }, self);
      }
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const target = targets[0];
      if (target === undefined || !ctx.alive(target)) return;
      const l = lv(ctx, self, 'ult');
      const st = stateOf(ctx, self);
      // A2 主日渴慕: restore at least 40 Energy.
      const amount = Math.max(40, ctx.def(target).maxEnergy * sv(char, 'ult', l, 0));
      ctx.restoreEnergy(target, amount, '終結技·輕與傷痕的讚頌');
      removeBlessed(ctx, self);
      if (target !== self) {
        const summon = activeSummonOf(ctx, target);
        applyBlessed(ctx, self, target, summon);
        if (eid(ctx, self) >= 6) {
          const talentBuff = { id: 'sunday:talent', name: '天賦·傾訴之肉身', kind: 'buff' as const, stats: { CR: sv(char, 'talent', lv(ctx, self, 'talent'), 0) } as Stats, maxStacks: 3, turns: sv(char, 'talent', lv(ctx, self, 'talent'), 1) + 1 };
          ctx.apply(target, talentBuff, self);
          if (summon >= 0) ctx.apply(summon, talentBuff, self);
        }
      }
      if (eid(ctx, self) >= 2 && !st.e2UltUsed) {
        st.e2UltUsed = true;
        ctx.changeSp(2, self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：下一場戰鬥首次對我方目標施放戰技時，目標傷害 +50%（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): SundayState => ({ tech: false, blessedTarget: -1, blessedSummon: -1, blessedLeft: 0, e2UltUsed: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...ctx.alliesOf(self).map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => {
      const st = stateOf(ctx, self);
      const preferred = pickSundayCarry(ctx, self, st.blessedTarget);
      const allies = ctx.alliesOf(self);
      const ordered = [preferred, ...allies.filter((t) => t !== preferred)];
      return ordered.map((t) => ({ ability: 'ult', targets: [t] }));
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1) return { ability: 'skill', targets: [pickSundayCarry(ctx, self, st.blessedTarget)] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    statsFrom: (ctx, self, pool) => {
      // Fallback for standalone battles without `aura:1313e6` when Sunday buffs himself at E6.
      if (eid(ctx, self) < 6 || ctx.def(self).modules?.some((m) => m.id === 'aura:1313e6')) return undefined;
      if (!ctx.status(self, 'sunday:talent')) return undefined;
      const cr = pool.CR ?? 0;
      return cr > 1 ? { CD: 2 * (cr - 1) } : undefined;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') ctx.restoreEnergy(self, 25, '崇高拂塵');
      if (event.type === 'memospriteSummon' && st.blessedLeft > 0 && event.master === st.blessedTarget && ctx.alive(self)) {
        const l = lv(ctx, self, 'ult');
        const cd = (ctx.stats(self).CD ?? 0) * sv(char, 'ult', l, 1) + sv(char, 'ult', l, 3);
        const stats: Stats = { CD: cd };
        if (eid(ctx, self) >= 2) stats.DMG_P = 0.3;
        ctx.apply(event.unit, { id: 'sunday:blessed', name: '蒙福者', kind: 'buff', stats, durationLabel: `${st.blessedLeft} 回合（星期日回合開始遞減）` }, self);
        st.blessedSummon = event.unit;
      }
      if (event.type === 'turnStart' && event.unit === self) {
        if (eid(ctx, self) >= 4) ctx.restoreEnergy(self, 8, '雕塑的卷首語');
        if (st.blessedLeft > 0) {
          st.blessedLeft -= 1;
          if (st.blessedLeft <= 0) removeBlessed(ctx, self);
          else {
            for (const idx of [st.blessedTarget, st.blessedSummon]) {
              if (idx >= 0) {
                const inst = ctx.status(idx, 'sunday:blessed');
                if (inst) inst.durationLabel = `${st.blessedLeft} 回合（星期日回合開始遞減）`;
              }
            }
          }
        }
      }
      if (event.type === 'unitDown' && event.unit === self) removeBlessed(ctx, self);
    },
  };
}
