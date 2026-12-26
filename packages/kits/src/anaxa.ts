import type { Ability, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import { ELEMENTS } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { atkHit, eid, modState, pick, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';

const REVEAL = 'anaxa:reveal';
const SUBLIME = 'anaxa:sublime';
const SUBLIME_CONTROL = 'anaxa:sublime-control';
const E2_RES = 'anaxa:e2';
const E1_DEF = 'anaxa:e1';
const E4_ATK = 'anaxa:e4';

/** Wiki (Fractal, Exiles Fallacy): 10 Toughness on the first hit, 5 on each of the 4 bounce hits. */
const SKILL_FIRST_TOUGHNESS = 10;
const SKILL_BOUNCE_TOUGHNESS = 5;

/** One weakness our kit implanted, per source. `talent` is remaining holder turns (0 = none). */
interface WeaknessRecord {
  talent: number;
  sublime: boolean;
}

interface AnaxaState {
  /** 那刻夏-implanted Weaknesses per enemy: enemy index → element → source timers. */
  weak: Record<string, Partial<Record<Element, WeaknessRecord>>>;
  /** Primary target of the Basic / Skill currently resolving (-1 when none). */
  castTarget: number;
  /** That primary target was in 質性揭露 at some point during the current cast. */
  castRevealed: boolean;
  /** Nesting depth of the extra Skill (guards re-triggering and marks its afterAttack). */
  extraDepth: number;
  /** Nesting depth of Skill / extraSkill casts (defers E1's SP refund to the outer ability end). */
  skillDepth: number;
  /** E1: the first Skill's +1 SP refund was already claimed. */
  e1Done: boolean;
  /** E1: the refund is waiting for the outer Skill abilityEnd (after its SP cost is paid). */
  e1PendingSp: boolean;
  /** E2: enemies that already triggered their on-entry implant / RES shred. */
  e2Seen: Record<string, boolean>;
  /** Technique 瞳扉之彩 pending: implant the initiator's element Weakness at battle start. */
  tech?: boolean;
}

/**
 * 那刻夏 Anaxa (1405) — Erudition / Wind.
 *
 * Every hit implants one random Weakness (preferring missing types) for 3 holder turns; enemies
 * with at least 5 distinct Weakness types enter 質性揭露, taking +18–36% DMG from Anaxa and
 * granting him a free extra Skill after a Basic ATK or Skill on them. His Ultimate inflicts
 * 昇華 (all seven Weaknesses until the target's turn starts, plus a control lock when the target
 * has no Control RES). A2 fuels Energy on Basic / turns without 質性揭露, A4 converts the team's
 * Erudition count into CRIT DMG or team damage, and A6 ignores 4% DEF per Weakness type (max 7).
 *
 * Weakness bookkeeping: native Weaknesses are never touched. Implants are removed from
 * `unit.extraWeaknesses` only when the kit's own timers run out; two different sources of the
 * same elemental Weakness (e.g. this kit and Silver Wolf / Firefly) cannot be distinguished in
 * `extraWeaknesses`, so removing ours may also drop an element another source still maintains.
 */
export function anaxaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Wind' = 'Wind';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0)); // E3: Basic +1.
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0)); // E5: Skill +2.
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0)); // E3: Ultimate +2.
    return Math.min(15, base + (e >= 5 ? 2 : 0)); // E5: Talent +2.
  };
  const stateOf = (ctx: Ctx, self: number): AnaxaState => modState<AnaxaState>(ctx, self, id);
  const talentBonus = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 0);
  const talentDuration = (ctx: Ctx, self: number): number => Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 1));
  const revealThreshold = (ctx: Ctx, self: number): number => Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 2));

  /** Number of distinct Weakness types (native + implanted) on an enemy target. */
  const weaknessCount = (ctx: Ctx, target: number): number => {
    const enemy = ctx.def(target).enemy;
    if (!enemy) return 0;
    return new Set<Element>([...enemy.weaknesses, ...ctx.unit(target).extraWeaknesses]).size;
  };
  const isRevealed = (ctx: Ctx, self: number, target: number): boolean =>
    ctx.alive(self) && ctx.isEnemy(target) && ctx.alive(target) && weaknessCount(ctx, target) >= revealThreshold(ctx, self);

  /** Living, non-summon Erudition characters on the ally side (Anaxa himself included). */
  const eruditionCount = (ctx: Ctx): number => {
    let n = 0;
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
      if (getCharacter(d.key.split(':')[0])?.path === 'Erudition') n++;
    }
    return n;
  };

  /** Sync the display status 【質性揭露】 with the target's current Weakness count. */
  const recomputeReveal = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.isEnemy(target)) return;
    const st = stateOf(ctx, self);
    const should = isRevealed(ctx, self, target);
    const has = ctx.status(target, REVEAL) !== undefined;
    if (should && !has) {
      ctx.apply(target, { id: REVEAL, name: '質性揭露', kind: 'debuff', manualTurns: true, durationLabel: '弱點類型≥5' }, self);
      ctx.touch(target);
    } else if (!should && has) {
      ctx.removeStatus(target, REVEAL);
      ctx.touch(target);
    }
    if (should && st.castTarget === target) st.castRevealed = true;
  };
  const recomputeAll = (ctx: Ctx, self: number): void => {
    for (const t of ctx.enemiesOf(self)) recomputeReveal(ctx, self, t);
  };

  /**
   * Talent: implant one random Weakness on `target` for 3 of its turns, preferring types it does
   * not have yet. If it already has all seven, a random type is refreshed instead (this can
   * outlive 昇華 for its own 3-turn duration, as the two sources are tracked separately here).
   */
  const implantTalent = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    const enemy = ctx.def(target).enemy;
    if (!enemy) return;
    const present = new Set<Element>([...enemy.weaknesses, ...ctx.unit(target).extraWeaknesses]);
    const missing = ELEMENTS.filter((e) => !present.has(e));
    const picked = pick(ctx, missing.length ? missing : ELEMENTS);
    if (picked === undefined) return;
    if (!enemy.weaknesses.includes(picked)) {
      ctx.implantWeakness(target, picked, self);
      const st = stateOf(ctx, self);
      const map = (st.weak[String(target)] ??= {});
      const rec = (map[picked] ??= { talent: 0, sublime: false });
      rec.talent = Math.max(rec.talent, talentDuration(ctx, self));
      ctx.touch(target);
    }
    recomputeReveal(ctx, self, target);
  };

  /** Ultimate's 【昇華】: all seven Weaknesses until the target's turn starts + a control lock. */
  const applySublime = (ctx: Ctx, self: number, target: number): void => {
    const enemy = ctx.def(target).enemy;
    if (!enemy || !ctx.alive(target)) return;
    const st = stateOf(ctx, self);
    const map = (st.weak[String(target)] ??= {});
    for (const element of ELEMENTS) {
      if (enemy.weaknesses.includes(element)) continue; // Native Weaknesses are never tracked or removed.
      ctx.implantWeakness(target, element, self);
      const rec = (map[element] ??= { talent: 0, sublime: false });
      rec.sublime = true;
    }
    ctx.apply(target, { id: SUBLIME, name: '昇華', kind: 'debuff', manualTurns: true, durationLabel: '持續至目標回合開始' }, self);
    // The engine refuses control statuses on enemies with controlImmune ("控制抵抗"), so the
    // action lock only lands on targets without Control RES.
    ctx.apply(target, { id: SUBLIME_CONTROL, name: '昇華·無法行動', kind: 'control', control: 'stun', turns: 1 }, self);
    ctx.touch(target);
    recomputeReveal(ctx, self, target);
  };

  /** Drop 昇華's Weaknesses and display status at the start of the holder's turn. */
  const expireSublime = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    const key = String(target);
    const map = st.weak[key];
    const enemy = ctx.def(target).enemy;
    const u = ctx.unit(target);
    let changed = false;
    if (map) {
      for (const element of Object.keys(map) as Element[]) {
        const rec = map[element]!;
        if (!rec.sublime) continue;
        rec.sublime = false;
        changed = true;
        if (rec.talent <= 0) {
          if (!enemy?.weaknesses.includes(element)) u.extraWeaknesses = u.extraWeaknesses.filter((e) => e !== element);
          delete map[element];
        }
      }
      if (Object.keys(map).length === 0) delete st.weak[key];
    }
    if (ctx.status(target, SUBLIME) !== undefined) {
      ctx.removeStatus(target, SUBLIME);
      changed = true;
    }
    if (changed) ctx.touch(target);
  };

  /** Decrement Talent Weakness timers at the end of the holder's turn; remove expired extras. */
  const tickTalentWeaknesses = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    const key = String(target);
    const map = st.weak[key];
    if (!map) return;
    const enemy = ctx.def(target).enemy;
    const u = ctx.unit(target);
    let changed = false;
    for (const element of Object.keys(map) as Element[]) {
      const rec = map[element]!;
      if (rec.talent > 0) {
        rec.talent -= 1;
        changed = true;
      }
      if (rec.talent <= 0 && !rec.sublime) {
        if (!enemy?.weaknesses.includes(element)) u.extraWeaknesses = u.extraWeaknesses.filter((e) => e !== element);
        delete map[element];
        changed = true;
      }
    }
    if (Object.keys(map).length === 0) delete st.weak[key];
    if (changed) ctx.touch(target);
  };

  /** E2: an enemy entering the field triggers one Talent implant and gets All-Type RES −20%. */
  const applyE2 = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    const key = String(target);
    if (!ctx.alive(target) || !ctx.isEnemy(target) || st.e2Seen[key]) return;
    st.e2Seen[key] = true;
    // No duration is stated for the RES reduction in the data, so it is permanent while on field.
    ctx.apply(target, { id: E2_RES, name: '真實歷史的自然人', kind: 'debuff', stats: { RES_PEN: 0.2 } }, self);
    implantTalent(ctx, self, target);
    recomputeReveal(ctx, self, target);
  };

  /**
   * Cast the Skill: one designated hit (10 Toughness) and `params[1]` (4) bounces at random
   * enemies (5 Toughness each) preferring targets not yet hit by this cast. Every hit deals
   * `params[0]` ATK Wind DMG, boosted by `params[2]` (20%) per attackable enemy on the field at
   * cast time. `extra` marks the free Talent cast (still a Skill, but its SP cost is 0).
   */
  const castSkill = (ctx: Ctx, self: number, targets: number[], extra: boolean): void => {
    let t = targets[0];
    if (t === undefined || !ctx.alive(t) || !ctx.isEnemy(t)) t = randomFoe(ctx, self);
    if (t < 0) return;
    const st = stateOf(ctx, self);
    const e = eid(ctx, self);
    const l = lv(ctx, self, 'skill');
    const name = char.skills.skill?.name ?? 'skill';
    // E1: first Skill restores 1 SP; refunded at the outer abilityEnd after the SP cost is paid.
    if (e >= 1 && !st.e1Done) {
      st.e1Done = true;
      st.e1PendingSp = true;
    }
    // E4: casting the Skill raises ATK +30% for 2 turns, max 2 stacks (applied before its hits).
    if (e >= 4) {
      ctx.apply(self, { id: E4_ATK, name: '墜落在山谷的熾熱', kind: 'buff', stats: { ATK_P: 0.3 }, turns: 2, maxStacks: 2 }, self);
    }
    if (!extra) {
      st.castTarget = t;
      st.castRevealed = isRevealed(ctx, self, t);
    }
    const mult = sv(char, 'skill', l, 0);
    const bounces = Math.max(0, Math.round(sv(char, 'skill', l, 1)));
    const dmgBoost = sv(char, 'skill', l, 2) * ctx.enemiesOf(self).length;
    const hit = new Set<number>();
    ctx.attack(self, t, atkHit(el, 'skill', mult, SKILL_FIRST_TOUGHNESS, { dmgBoost }), 'skill', name);
    hit.add(t);
    for (let i = 0; i < bounces; i++) {
      const enemies = ctx.enemiesOf(self);
      const fresh = enemies.filter((x) => !hit.has(x));
      const bt = pick(ctx, fresh.length ? fresh : enemies);
      if (bt === undefined) break;
      hit.add(bt);
      ctx.attack(self, bt, atkHit(el, 'skill', mult, SKILL_BOUNCE_TOUGHNESS, { dmgBoost }), 'skill', name);
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    // A2 流浪的能指: Basic additionally restores 10 Energy.
    energy: (char.skills.basic?.energy ?? 20) + 10,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t) || !ctx.isEnemy(t)) return;
      const st = stateOf(ctx, self);
      st.castTarget = t;
      st.castRevealed = isRevealed(ctx, self, t);
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    // Raw skill table stores per-bounce energy (6 × 5 = 30).
    energy: 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => castSkill(ctx, self, targets, false),
  };

  /**
   * Talent's free extra Skill: a full Skill cast (designated hit + 4 bounces) with 0 SP cost and
   * full 30 Energy regeneration (6 per hit × 5 hits).
   */
  const extraSkill: Ability = {
    id: 'extraSkill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 30,
    sp: 0,
    use: (ctx, self, targets) => castSkill(ctx, self, targets, true),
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
      // 【昇華】 first so the Ultimate's own damage benefits from the resulting 質性揭露.
      for (const t of enemies) applySublime(ctx, self, t);
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', lv(ctx, self, 'ult'), 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '瞳扉之彩',
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·瞳扉之彩：進入戰鬥時為敵方全體添加進戰攻擊者屬性的弱點（3 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): AnaxaState => ({
      weak: {},
      castTarget: -1,
      castRevealed: false,
      extraDepth: 0,
      skillDepth: 0,
      e1Done: false,
      e1PendingSp: false,
      e2Seen: {},
    }),
    abilities: { basic, skill, extraSkill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return enemies.length ? [{ ability: 'ult', targets: enemies }] : [];
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        // Aim the Skill at the enemy with the most Weakness types (most likely to be revealed).
        const best = [...enemies].sort((a, b) => weaknessCount(ctx, b) - weaknessCount(ctx, a))[0];
        return { ability: 'skill', targets: [best] };
      }
      const revealed = enemies.find((t) => ctx.status(t, REVEAL) !== undefined);
      return { ability: 'basic', targets: [revealed ?? enemies[0]] };
    },
    stats: (ctx, self): Stats | undefined => {
      // A4 必要的留白: 1 Erudition (Anaxa alone) → Anaxa CRIT DMG +140%; 2+ → all allies DMG +50%
      // (only Anaxa's own share is applied here — the team-wide aura belongs in team.ts).
      // E6: both effects trigger regardless of the team's Erudition count.
      const e = eid(ctx, self);
      const n = eruditionCount(ctx);
      const out: Stats = {};
      if (e >= 6 || n <= 1) out.CD = 1.4;
      if (e >= 6 || n >= 2) out.DMG_P = 0.5;
      return out;
    },
    modifyHit: (ctx, self, mods, target) => {
      if (!ctx.isEnemy(target)) return;
      // E6: damage dealt is 130% of normal (final multiplier ×1.3).
      if (eid(ctx, self) >= 6) mods.finalDmg += 0.3;
      // Talent: +18–36% DMG (DMG boost zone) against enemies in 質性揭露.
      if (ctx.status(target, REVEAL) !== undefined) mods.dmgBoost += talentBonus(ctx, self);
      // A6 質性的嬗變: ignore 4% DEF for each distinct Weakness type the target has (max 7 = 28%).
      mods.defIgnore += 0.04 * Math.min(7, weaknessCount(ctx, target));
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'abilityStart':
          if (event.unit === self && (event.ability === 'skill' || event.ability === 'extraSkill')) {
            st.skillDepth += 1;
            if (event.ability === 'extraSkill') st.extraDepth += 1;
          }
          break;
        case 'abilityEnd':
          if (event.unit === self && (event.ability === 'skill' || event.ability === 'extraSkill')) {
            st.skillDepth = Math.max(0, st.skillDepth - 1);
            if (event.ability === 'extraSkill') st.extraDepth = Math.max(0, st.extraDepth - 1);
            // E1's +1 SP is restored once the outermost Skill ability has paid its SP cost.
            if (st.skillDepth === 0 && st.e1PendingSp) {
              st.e1PendingSp = false;
              if (eid(ctx, self) >= 1) ctx.changeSp(1, self);
            }
          }
          break;
        case 'battleStart': {
          if (st.tech) {
            st.tech = false;
            const attackerIdx = ctx.st.techniquesCast.find((i) => ctx.def(i).techniqueType === 'attack') ?? self;
            const implantEl = ctx.def(attackerIdx)?.element ?? el;
            for (const t of ctx.enemiesOf(self)) {
              const enemy = ctx.def(t).enemy;
              if (enemy && !enemy.weaknesses.includes(implantEl)) {
                ctx.implantWeakness(t, implantEl, self);
                const map = (st.weak[String(t)] ??= {});
                const rec = (map[implantEl] ??= { talent: 0, sublime: false });
                rec.talent = Math.max(rec.talent, 3);
                ctx.touch(t);
              }
            }
          }
          if (eid(ctx, self) >= 2) for (const t of ctx.enemiesOf(self)) applyE2(ctx, self, t);
          recomputeAll(ctx, self);
          break;
        }
        case 'waveStart':
        case 'enemyEnter': {
          if (ctx.alive(self) && eid(ctx, self) >= 2) {
            if (event.type === 'enemyEnter') applyE2(ctx, self, event.unit);
            else for (const t of ctx.enemiesOf(self)) applyE2(ctx, self, t);
          }
          recomputeAll(ctx, self);
          break;
        }
        case 'afterHit': {
          if (event.source !== self) break;
          if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult' && event.kind !== 'fua' && event.kind !== 'technique') break;
          // Talent: every hit implants one random Weakness on the target (if it survived the hit).
          if (ctx.alive(event.target) && ctx.isEnemy(event.target)) implantTalent(ctx, self, event.target);
          // E1: Skill hits decrease the target's DEF by 16% for 2 turns.
          if (event.kind === 'skill' && eid(ctx, self) >= 1 && ctx.alive(event.target) && ctx.isEnemy(event.target)) {
            ctx.apply(event.target, { id: E1_DEF, name: '月掩星夜的魔術師', kind: 'debuff', stats: { DEF_P: -0.16 }, turns: 2 }, self);
          }
          break;
        }
        case 'afterAttack': {
          if (event.unit !== self || !ctx.alive(self)) break;
          if (event.kind !== 'basic' && event.kind !== 'skill') break;
          // The extra Skill's own afterAttack must not chain another extra Skill.
          if (st.extraDepth > 0) break;
          const t = st.castTarget;
          const wasRevealed = st.castRevealed;
          st.castTarget = -1;
          st.castRevealed = false;
          if (t < 0) break;
          const alive = ctx.alive(t) && ctx.isEnemy(t);
          if (!wasRevealed && !(alive && isRevealed(ctx, self, t))) break;
          // Talent: cast one extra Skill on the target of the Basic/Skill; if it died before the
          // extra cast resolves, hit a random living enemy instead.
          const dest = alive ? t : randomFoe(ctx, self);
          if (dest >= 0) ctx.queueFua(self, 'extraSkill', [dest]);
          break;
        }
        case 'weaknessImplant':
          // Any Weakness added by any source can push an enemy into 質性揭露.
          if (ctx.isEnemy(event.target)) recomputeReveal(ctx, self, event.target);
          break;
        case 'turnStart': {
          if (event.unit === self) {
            if (!ctx.alive(self)) break;
            recomputeAll(ctx, self);
            // A2 流浪的能指: at turn start, if no enemy is in 質性揭露, restore 30 Energy.
            const anyRevealed = ctx.enemiesOf(self).some((t) => ctx.status(t, REVEAL) !== undefined);
            if (!anyRevealed) ctx.restoreEnergy(self, 30, '流浪的能指');
          } else if (ctx.isEnemy(event.unit)) {
            // 昇華's Weaknesses last until the start of the holder's turn; the control status stays
            // for that turn and expires at its end (the engine's turns: 1 tick).
            expireSublime(ctx, self, event.unit);
            recomputeReveal(ctx, self, event.unit);
          }
          break;
        }
        case 'turnEnd': {
          if (ctx.isEnemy(event.unit)) {
            tickTalentWeaknesses(ctx, self, event.unit);
            recomputeReveal(ctx, self, event.unit);
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            // "While Anaxa is on the field": losing him drops 質性揭露 from every enemy.
            for (const t of ctx.enemiesOf(self)) ctx.removeStatus(t, REVEAL);
            st.skillDepth = 0;
            st.extraDepth = 0;
            st.e1PendingSp = false;
            st.castTarget = -1;
          } else if (ctx.isEnemy(event.unit)) {
            delete st.weak[String(event.unit)];
            delete st.e2Seen[String(event.unit)];
          }
          break;
        }
        case 'phaseChange': {
          // The engine clears statuses on a new boss phase; re-sync 質性揭露 (Weaknesses persist).
          if (ctx.isEnemy(event.unit)) recomputeReveal(ctx, self, event.unit);
          break;
        }
        default:
          break;
      }
    },
  };
}
