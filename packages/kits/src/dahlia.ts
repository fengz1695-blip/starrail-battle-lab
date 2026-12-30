import type { Ability, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { dealSuperBreak } from './elation.ts';

const PARTNER = 'dahlia:partner';
const BARRIER = 'dahlia:barrier';
const WILT = 'dahlia:wilt';
/** Technique 132107: opening Toughness reduction on every enemy, converted into one 60% Super Break hit when already broken. */
const TECH_TOUGHNESS = 30;
const TECH_SUPER_BREAK_RATIO = 0.6;

interface DahliaState {
  /** Remaining turns of the Skill's barrier (decremented at Dahlia's turn start). */
  barrier: number;
  /** The other 共舞者 (Dahlia herself is always one); -1 when no ally is left. */
  partner: number;
  /** The talent follow-up was already launched this turn (reset at Dahlia's turn start). */
  fuaUsed: boolean;
  /** A4: talent follow-ups launched so far (every second one restores 1 Skill Point). */
  fuas: number;
  /** A2: the re-trigger on being healed / shielded by a teammate was already used this turn. */
  a2Used: boolean;
  /** 敗謝 weaknesses this kit implanted, per enemy; they go away with the 敗謝 status. */
  wilt: Record<string, Element[]>;
  /** A6: enemies that gained a Weakness during the current attack of a Fire ally, per attacker. */
  pending: Record<string, number[]>;
  /** E1: enemies whose once-per-target fixed-toughness proc has been spent. */
  e1Used: Record<string, boolean>;
  /** Technique 心……是最好的墳塋 pending: immediately open the Skill's 3-turn barrier at battle start. */
  tech?: boolean;
}

/**
 * 大理花 The Dahlia (1321). Nihility / Fire Break support: 共舞者 (she and one ally) convert their
 * toughness reduction into Super Break DMG, her barrier extends that to everyone against unbroken
 * enemies, and the partner's attacks draw a multi-hit follow-up from her.
 */
export function dahliaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): DahliaState => modState<DahliaState>(ctx, self, id);
  const isDancer = (ctx: Ctx, self: number, unit: number): boolean => unit === self || unit === stateOf(ctx, self).partner;

  /** Make the living ally with the highest Break Effect the other 共舞者. */
  const assignPartner = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, PARTNER);
    let best = -1;
    let bestBe = -Infinity;
    for (const a of ctx.alliesOf(self)) {
      if (a === self) continue;
      const be = ctx.stats(a).BE ?? 0;
      if (be > bestBe + 1e-9) {
        bestBe = be;
        best = a;
      }
    }
    st.partner = best;
    // E6: 共舞者 gain +150% Break Effect (Dahlia's own share is in `stats`).
    if (best >= 0) ctx.apply(best, { id: PARTNER, name: '共舞者', kind: 'buff', ...(eid(ctx, self) >= 6 ? { stats: { BE: 1.5 } as Stats } : {}), durationLabel: '持續於場上' }, self);
  };
  /** A2: other allies gain 24% of Dahlia's Break Effect + 50% Break Effect. */
  const applyFuneral = (ctx: Ctx, self: number, turns: number): void => {
    const bonus = 0.24 * (ctx.stats(self).BE ?? 0) + 0.5;
    for (const a of ctx.alliesOf(self)) if (a !== self) ctx.apply(a, { id: 'dahlia:a2', name: '又一場葬禮', kind: 'buff', stats: { BE: bonus }, turns }, self);
  };
  /**
   * 敗謝: DEF down plus the Weakness types of both 共舞者, for `turns` of the enemy's turns.
   * The Ultimate refreshes an active 敗謝 to its full duration; E2's entry-triggered 敗謝 never
   * shortens one that is already on the target.
   */
  const applyWilt = (ctx: Ctx, self: number, target: number, turns: number, refresh = false): void => {
    if (!ctx.alive(target)) return;
    const st = stateOf(ctx, self);
    const existing = ctx.status(target, WILT);
    if (existing && !refresh) return;
    if (!existing) {
      const elements: Element[] = [el];
      const partnerEl = ctx.def(st.partner)?.element;
      if (partnerEl !== undefined && partnerEl !== el) elements.push(partnerEl);
      const added: Element[] = [];
      const enemy = ctx.def(target).enemy;
      for (const element of elements) {
        if (enemy?.weaknesses.includes(element)) continue;
        ctx.implantWeakness(target, element, self);
        added.push(element);
      }
      st.wilt[target] = added;
    }
    const defDown = sv(char, 'ult', lv(ctx, self, 'ult'), 2);
    // 敗謝 is not subject to a hit check.
    ctx.apply(target, { id: WILT, name: '敗謝', kind: 'debuff', stats: { DEF_P: -defDown }, turns }, self);
  };
  /** Drop the Weakness types 敗謝 implanted once the status itself is gone. */
  const expireWilts = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    for (const key of Object.keys(st.wilt)) {
      const t = Number(key);
      if (ctx.alive(t) && ctx.status(t, WILT)) continue;
      if (t >= 0 && t < ctx.count()) {
        for (const element of st.wilt[key]!) ctx.removeWeaknessImplant(t, element);
      }
      delete st.wilt[key];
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
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  const openBarrier = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const l = lv(ctx, self, 'skill');
    st.barrier = sv(char, 'skill', l, 1);
    for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.apply(a, { id: BARRIER, name: '結界', kind: 'buff', stats: { BREAK_EFF: sv(char, 'skill', l, 2) }, durationLabel: '結界期間' }, self);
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
      const l = lv(ctx, self, 'skill');
      // Barrier: +50% Weakness Break Efficiency for the team, and Super Break against unbroken enemies.
      openBarrier(ctx, self);
      const mult = sv(char, 'skill', l, 0);
      ctx.attack(self, t, { element: el, kind: 'skill', scaling: { ATK: mult }, toughness: char.skills.skill?.toughness ?? 10, name: char.skills.skill?.name }, 'skill', char.skills.skill?.name);
      const adjacent = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      if (adjacent.length) ctx.attack(self, adjacent, { element: el, kind: 'skill', scaling: { ATK: mult }, toughness: 0, name: `${char.skills.skill?.name}·相鄰` }, 'skill', char.skills.skill?.name);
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
      for (const t of enemies) applyWilt(ctx, self, t, sv(char, 'ult', l, 1), true);
      // One multiplier split evenly between all enemies.
      ctx.attack(self, enemies, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) / enemies.length }, toughness: char.skills.ult?.toughness ?? 20, name: char.skills.ult?.name }, 'ult', char.skills.ult?.name);
    },
  };

  /** Talent follow-up: a few Fire hits on random enemies, each converting into Super Break against broken targets. */
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '誰在害怕康士坦絲？',
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const e = eid(ctx, self);
      const l = lv(ctx, self, 'talent');
      const hits = sv(char, 'talent', l, 1) + (e >= 4 ? 5 : 0);
      const tough = char.skills.talent?.toughness ?? 3;
      let hitCount = 0;
      for (let i = 0; i < hits; i++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        hitCount += 1;
        const brokenBefore = ctx.unit(t).broken;
        const dealt = ctx.attack(self, t, { element: el, kind: 'fua', scaling: { ATK: sv(char, 'talent', l, 0) }, toughness: tough, name: '誰在害怕康士坦絲？' }, 'fua', '誰在害怕康士坦絲？');
        // Each hit on an already-broken enemy converts its own toughness reduction into Super Break DMG.
        const effTough = dealt.reduce((sum, r) => sum + (r.toughness ?? 0), 0);
        if (brokenBefore && effTough > 0 && ctx.alive(t)) dealSuperBreak(ctx, self, t, effTough, sv(char, 'talent', l, 2), '誰在害怕康士坦絲？•超擊破', { fixedToughness: true });
        // E4 「每次擊中時使目標受到的傷害提高12%」: the debuff lands on the target that was hit, after the hit.
        if (e >= 4 && ctx.alive(t)) ctx.apply(t, { id: 'dahlia:e4', name: '燼土葬禮', kind: 'debuff', stats: { VULN: 0.12 }, turns: 2 }, self);
      }
      if (hitCount > 0) ctx.gainEnergy(self, (char.skills.talent?.energy ?? 2) * hitCount, '誰在害怕康士坦絲？');
      // A4: every second talent follow-up restores 1 Skill Point.
      st.fuas += 1;
      if (st.fuas % 2 === 0) ctx.changeSp(1, self);
      // E6: both 共舞者 have their next actions advanced by 20%.
      if (e >= 6) {
        ctx.advance(self, 0.2);
        if (st.partner >= 0 && ctx.alive(st.partner)) ctx.advance(st.partner, 0.2);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '心……是最好的墳塋',
    use: (ctx, self) => {
      // 132107 心……是最好的墳塋 (field): entering battle immediately opens the Skill's barrier, and the opening
      // Toughness reduction hits every enemy — enemies already Weakness-Broken take it as one 60% Super Break hit.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·心……是最好的墳塋：進入戰鬥後立即開啟戰技結界，並對全體敵人削韌');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): DahliaState => ({ barrier: 0, partner: -1, fuaUsed: false, fuas: 0, a2Used: false, wilt: {}, pending: {}, e1Used: {} }),
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: ctx.enemiesOf(self) }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        // Aim the Blast at the enemy with the most living neighbours.
        const best = [...enemies].sort((a, b) => adjacentFoes(ctx, self, b).length - adjacentFoes(ctx, self, a).length)[0];
        return { ability: 'skill', targets: [best] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self): Stats => (eid(ctx, self) >= 6 ? { BE: 1.5 } : {}),
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'turnStart' || event.type === 'turnEnd') expireWilts(ctx, self);
      if (event.type === 'battleStart') {
        // Talent: 35 Energy on entering battle, the highest-Break-Effect ally becomes the other 共舞者, A2 buff.
        ctx.restoreEnergy(self, sv(char, 'talent', lv(ctx, self, 'talent'), 3), '誰在害怕康士坦絲？');
        assignPartner(ctx, self);
        applyFuneral(ctx, self, 1);
        if (st.tech) {
          st.tech = false;
          openBarrier(ctx, self);
          for (const t of ctx.enemiesOf(self)) {
            if (!ctx.alive(t)) continue;
            if (ctx.unit(t).broken) {
              dealSuperBreak(ctx, self, t, TECH_TOUGHNESS, TECH_SUPER_BREAK_RATIO, '心……是最好的墳塋•超擊破', { fixedToughness: true });
            } else {
              ctx.toughness(self, t, TECH_TOUGHNESS, el);
            }
          }
        }
        // E2: enemies entering the field are immediately inflicted with 敗謝 for 3 turns.
        if (eid(ctx, self) >= 2) for (const t of ctx.enemiesOf(self)) applyWilt(ctx, self, t, 3);
      } else if (event.type === 'waveStart' || event.type === 'enemyEnter') {
        if (ctx.alive(self) && eid(ctx, self) >= 2) for (const t of ctx.enemiesOf(self)) applyWilt(ctx, self, t, 3);
      } else if (event.type === 'turnStart' && event.unit === self) {
        st.fuaUsed = false;
        st.a2Used = false;
        if (st.barrier > 0) {
          st.barrier -= 1;
          if (st.barrier <= 0) for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, BARRIER);
        }
      } else if (event.type === 'unitDown') {
        if (event.unit === st.partner && ctx.alive(self)) assignPartner(ctx, self);
        delete st.wilt[event.unit];
        delete st.e1Used[event.unit];
      } else if (event.type === 'phaseChange') {
        // E1: a target that took a lethal hit (new phase) can proc again.
        delete st.e1Used[event.unit];
      } else if ((event.type === 'heal' || event.type === 'shieldApplied') && event.target === self && event.source !== self && ctx.alive(self) && ctx.def(event.source).side === 'ally') {
        // A2: being healed or shielded by a teammate re-triggers the Break Effect buff (3 turns), once per turn.
        if (!st.a2Used) {
          st.a2Used = true;
          applyFuneral(ctx, self, 3);
        }
      } else if (event.type === 'weaknessImplant' && event.source >= 0 && ctx.def(event.source).side === 'ally') {
        // A6: +30% SPD for 2 turns; a Fire ally's attack that added a Weakness is settled after the attack.
        ctx.apply(self, { id: 'dahlia:a6', name: '棄舊，戀新', kind: 'buff', stats: { SPD_P: 0.3 }, turns: 2 }, self);
        if (ctx.def(event.source).element === 'Fire') (st.pending[event.source] ??= []).push(event.target);
      }
      if (event.type !== 'afterAttack' || event.kind === 'technique' || !ctx.alive(self) || ctx.def(event.unit).side !== 'ally') return;
      const attacker = event.unit;
      const e = eid(ctx, self);
      const dancer = isDancer(ctx, self, attacker);
      const toughMap = event.toughness ?? {};
      const tl = lv(ctx, self, 'talent');
      for (const t of event.targets) {
        if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
        const tough = toughMap[t] ?? 0;
        const broken = ctx.unit(t).broken;
        if (tough > 0) {
          // Talent: a 共舞者 (E1: any ally) attacking a broken enemy converts its toughness reduction into
          // Super Break DMG; the barrier does the same for everyone against enemies that are not broken.
          if (broken ? dancer || e >= 1 : st.barrier > 0) dealSuperBreak(ctx, attacker, t, tough, sv(char, 'talent', tl, 4) + (e >= 1 && dancer ? 0.4 : 0), '共舞者•超擊破', { fixedToughness: true });
        }
        if (!ctx.alive(t) || !dancer) continue;
        // E1: 25% of the target's Max Toughness as fixed toughness damage (10–300), once per target.
        if (e >= 1 && !st.e1Used[t] && !ctx.unit(t).broken) {
          st.e1Used[t] = true;
          const amount = Math.min(300, Math.max(10, 0.25 * (ctx.def(t).enemy?.maxToughness ?? 0)));
          ctx.toughness(attacker, t, amount / (1 + (ctx.stats(attacker).BREAK_EFF ?? 0)), ctx.def(attacker).element, true);
        }
      }
      // A6: Fire allies that added a Weakness during their attack deal 20 fixed Fire toughness to those targets,
      // and Dahlia recovers 10% of her max Energy (this effect never takes her past 50%).
      const pending = st.pending[attacker];
      if (pending) {
        delete st.pending[attacker];
        for (const t of pending) if (ctx.alive(t) && ctx.isEnemy(t)) ctx.toughness(self, t, 20 / (1 + (ctx.stats(self).BREAK_EFF ?? 0)), el, true);
        const max = ctx.def(self).maxEnergy;
        ctx.restoreEnergy(self, Math.min(max * 0.1, Math.max(0, max * 0.5 - ctx.unit(self).energy)), '棄舊，戀新');
      }
      // Talent follow-up: the other 共舞者 attacked an enemy (once per turn).
      if (attacker === st.partner && !st.fuaUsed && ctx.enemiesOf(self).length > 0) {
        st.fuaUsed = true;
        ctx.queueFua(self, 'fua');
      }
    },
  };
}
