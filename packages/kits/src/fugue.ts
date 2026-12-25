import type { Ability, Ctx, Element, HitSpec, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, skLevel, sv, tryDebuff, type SkillKind } from './helpers.ts';
import { dealSuperBreak } from './elation.ts';

const FOX = 'fugue:fox';
const SCORCH = 'fugue:scorch';

interface FugueState {
  /** Remaining turns of 熾灼 / 狐祈 (decremented at Fugue's turn start); 0 when inactive. */
  turnsLeft: number;
  /** The ally holding 狐祈 (the most recent Skill target). */
  foxTarget: number;
  /** Technique: at the next battle start, advance self by 40% and inflict the Skill's DEF reduction on every enemy. */
  tech: boolean;
  /** A4 涂山玄設: the first Skill of the battle restores 1 Skill Point. */
  firstSkillDone: boolean;
}

/**
 * 忘歸人 Fugue (1225). Nihility / Fire support for Break teams: 狐祈 lets one ally chip non-weak
 * enemies, her talent hangs an extra toughness bar (雲火昭) on every enemy and converts ally attacks
 * on broken enemies into Super Break DMG.
 */
export function fugueKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): FugueState => modState<FugueState>(ctx, self, id);
  /** Allies currently holding 狐祈: the most recent Skill target, plus everyone at E6 while 熾灼 lasts. */
  const foxHolders = (ctx: Ctx, self: number): number[] => {
    const st = stateOf(ctx, self);
    if (st.turnsLeft <= 0 || st.foxTarget < 0) return [];
    return eid(ctx, self) >= 6 ? ctx.alliesOf(self) : [st.foxTarget];
  };
  /** 熾灼 and 狐祈 stand and fall together. */
  const clearStance = (ctx: Ctx, self: number): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, FOX);
    ctx.removeStatus(self, SCORCH);
    const st = stateOf(ctx, self);
    st.turnsLeft = 0;
    st.foxTarget = -1;
  };
  const applyFox = (ctx: Ctx, self: number, target: number): void => {
    const stats: Stats = { BE: sv(char, 'skill', lv(ctx, self, 'skill'), 1) };
    // E1: +50% Weakness Break Efficiency; E4: +20% Break DMG, for the ally holding 狐祈.
    if (eid(ctx, self) >= 1) stats.BREAK_EFF = 0.5;
    if (eid(ctx, self) >= 4) stats.BREAK_DMG_BOOST = 0.2;
    ctx.apply(target, { id: FOX, name: '狐祈', kind: 'buff', stats, durationLabel: '熾灼期間' }, self);
  };
  const applyDefShred = (ctx: Ctx, self: number, target: number): void => {
    const l = lv(ctx, self, 'skill');
    tryDebuff(ctx, self, target, { id: 'fugue:def', name: '灼損', kind: 'debuff', stats: { DEF_P: -sv(char, 'skill', l, 3) }, turns: sv(char, 'skill', l, 4) }, sv(char, 'skill', l, 2));
  };
  /** Hang 雲火昭 (40% of Max Toughness) on every enemy that does not have it yet. */
  const applyCloudflame = (ctx: Ctx, self: number): void => {
    for (let i = 0; i < ctx.count(); i++) {
      const enemy = ctx.def(i).enemy;
      if (!enemy || ctx.def(i).side !== 'enemy' || (ctx.unit(i).extraToughnessMax ?? 0) > 0) continue;
      ctx.setExtraToughness(i, sv(char, 'talent', lv(ctx, self, 'talent'), 1) * enemy.maxToughness);
    }
  };
  /** The ally that benefits most from 狐祈: the highest Break Effect among living allies. */
  const bestFoxTarget = (ctx: Ctx, self: number): number => {
    let best = self;
    let bestBe = -Infinity;
    for (const a of ctx.alliesOf(self)) {
      const be = ctx.stats(a).BE ?? 0;
      if (be > bestBe + 1e-9) {
        bestBe = be;
        best = a;
      }
    }
    return best;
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
      const l = lv(ctx, self, 'basic');
      const main = sv(char, 'basic', l, 0);
      const tough = char.skills.basic?.toughness ?? 10;
      if (stateOf(ctx, self).turnsLeft <= 0) {
        ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: main }, toughness: tough, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
        return;
      }
      // Enhanced while 熾灼 lasts (Fiery Caress): the same hit on the target plus half as much on adjacent enemies.
      const name = `${char.skills.basic?.name}（強化）`;
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: main }, toughness: tough, name }, 'basic', name);
      const adjacent = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      if (adjacent.length) ctx.attack(self, adjacent, { element: el, kind: 'basic', scaling: { ATK: main * 0.5 }, toughness: tough * 0.5, name: `${name}·相鄰` }, 'basic', name);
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
      const st = stateOf(ctx, self);
      // 狐祈 only takes effect on the most recent target (E6: on all allies while 熾灼 lasts).
      for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, FOX);
      st.turnsLeft = sv(char, 'skill', lv(ctx, self, 'skill'), 0);
      st.foxTarget = target;
      ctx.removeStatus(self, SCORCH);
      ctx.apply(self, { id: SCORCH, name: '熾灼', kind: 'buff', manualTurns: true, durationLabel: `${st.turnsLeft} 回合（忘歸人回合開始遞減）` }, self);
      for (const a of eid(ctx, self) >= 6 ? ctx.alliesOf(self) : [target]) if (ctx.alive(a)) applyFox(ctx, self, a);
      if (!st.firstSkillDone) {
        st.firstSkillDone = true;
        ctx.changeSp(1, self);
      }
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
      const l = lv(ctx, self, 'ult');
      const total = sv(char, 'ult', l, 0);
      const tough = char.skills.ult?.toughness ?? 20;
      // Five hits split 60 / 10 / 10 / 10 / 10; every hit ignores Weakness to reduce Toughness.
      const shares = [0.6, 0.1, 0.1, 0.1, 0.1];
      const specs: HitSpec[] = shares.map((share, i) => ({ element: el, kind: 'ult', scaling: { ATK: total * share }, toughness: tough * share, ignoreWeakness: true, name: i === 0 ? char.skills.ult?.name : `${char.skills.ult?.name}·餘燼` }));
      ctx.attack(self, enemies, specs, 'ult', char.skills.ult?.name);
      // E2: all allies' actions advance by 24% after the Ultimate.
      if (eid(ctx, self) >= 2) for (const a of ctx.alliesOf(self)) ctx.advance(a, 0.24);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：進入戰鬥後自身行動提前 40%，並使敵方全體陷入與戰技相同的防禦力降低狀態（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): FugueState => ({ turnsLeft: 0, foxTarget: -1, tech: false, firstSkillDone: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? ctx.alliesOf(self).map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: ctx.enemiesOf(self) }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      // Keep 狐祈 up: re-apply the Skill on its last turn, otherwise enhance the Basic ATK.
      if (ctx.st.sp >= 1 && stateOf(ctx, self).turnsLeft <= 1) return { ability: 'skill', targets: [bestFoxTarget(ctx, self)] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self): Stats => {
      // A4: +30% Break Effect; E6: +50% Weakness Break Efficiency.
      const out: Stats = { BE: 0.3 };
      if (eid(ctx, self) >= 6) out.BREAK_EFF = 0.5;
      return out;
    },
    // 狐祈: the holder's attacks reduce the Toughness of non-weak enemies by 50% (does not stack with ignore-Weakness effects).
    teamNonWeakToughness: (ctx, self, ally) => (ctx.alive(self) && foxHolders(ctx, self).includes(ally) ? sv(char, 'skill', lv(ctx, self, 'skill'), 5) : undefined),
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        applyCloudflame(ctx, self);
        if (st.tech) {
          st.tech = false;
          ctx.advance(self, 0.4);
          for (const t of ctx.enemiesOf(self)) applyDefShred(ctx, self, t);
        }
      } else if (event.type === 'waveStart' || event.type === 'enemyEnter') {
        if (ctx.alive(self)) applyCloudflame(ctx, self);
      } else if (event.type === 'turnStart' && event.unit === self && st.turnsLeft > 0) {
        // 熾灼 / 狐祈 last 3 of Fugue's turns.
        st.turnsLeft -= 1;
        if (st.turnsLeft <= 0) clearStance(ctx, self);
        else {
          const inst = ctx.status(self, SCORCH);
          if (inst) inst.durationLabel = `${st.turnsLeft} 回合（忘歸人回合開始遞減）`;
        }
      } else if (event.type === 'unitDown') {
        if (event.unit === self) {
          // 雲火昭 disappears from every enemy without effect when Fugue is down.
          for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).enemy) ctx.setExtraToughness(i, 0);
        } else if (event.unit === st.foxTarget) {
          clearStance(ctx, self);
        }
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'break' && ctx.def(event.source).side === 'ally') {
        // A2: an ally's Weakness Break delays the enemy by a further 15% (the repeated break of a depleted
        // 雲火昭 carries no delay of its own, and none here either).
        if (!event.again) ctx.delay(event.target, 0.15);
        // A6: other allies gain +6% Break Effect (+12% more while Fugue has 220%+), for 2 turns, max 2 stacks.
        const be = 0.06 + ((ctx.stats(self).BE ?? 0) >= 2.2 - 1e-9 ? 0.12 : 0);
        for (const a of ctx.alliesOf(self)) if (a !== self) ctx.apply(a, { id: 'fugue:a6', name: '玑星太素', kind: 'buff', stats: { BE: be }, turns: 2, maxStacks: 2 }, self);
        if (eid(ctx, self) >= 2) ctx.restoreEnergy(self, 3, '瑞應之來，必昭有德');
      }
      if (event.type === 'afterAttack' && event.kind !== 'technique' && ctx.def(event.unit).side === 'ally') {
        // 狐祈: each attack of its holder shreds the DEF of the enemies hit.
        if (foxHolders(ctx, self).includes(event.unit)) for (const t of event.targets) if (ctx.alive(t) && ctx.isEnemy(t)) applyDefShred(ctx, self, t);
        // Talent: an attack on a Weakness-Broken enemy turns its toughness reduction into Super Break DMG.
        if (event.toughness) {
          for (const t of event.targets) {
            if (!ctx.alive(t) || !ctx.isEnemy(t) || !ctx.unit(t).broken) continue;
            dealSuperBreak(ctx, event.unit, t, event.toughness[t] ?? 0, sv(char, 'talent', lv(ctx, self, 'talent'), 0), '雲火昭·超擊破', { fixedToughness: true });
          }
        }
      }
    },
  };
}
