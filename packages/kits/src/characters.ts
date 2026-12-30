import type { Ability, Ctx, Element, HitSpec, Kit, Stats, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { scaleStats } from '../../engine/src/stats.ts';
import { adjacentFoes, atkHit, chance, cleanseOne, debuffChance, detonateDots, eid, hasAnyShield, hasAnyStatus, hasEnergyGauge, hasExtraEidolon, hasWeakness, isBurning, isShocked, modState, randomFoe, skLevel, summonOf, sv, svp, tryDebuff, type SkillKind } from './helpers.ts';

/** Lowest HP ratio among the living allies of `self` and the unit holding it. */
function lowestAlly(ctx: Ctx, self: number): { unit: number; ratio: number } {
  let unit = self;
  let ratio = Number.POSITIVE_INFINITY;
  for (const a of ctx.alliesOf(self)) {
    const u = ctx.unit(a);
    const r = u.hp / Math.max(1, u.maxHp);
    if (r < ratio) {
      ratio = r;
      unit = a;
    }
  }
  return { unit, ratio };
}

/** Healers only spend a Skill Point when someone is actually hurt (below this HP ratio). */
const HEAL_SKILL_THRESHOLD = 0.8;

/** Skill level including eidolon level-ups (E3 / E5), capped at the game's caps. */
function levelOf(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind, e3: Partial<Record<SkillKind, number>>, e5: Partial<Record<SkillKind, number>>): number {
  const g = eid(ctx, self);
  let bonus = 0;
  if (g >= 3) bonus += e3[kind] ?? 0;
  if (g >= 5) bonus += e5[kind] ?? 0;
  return Math.min(kind === 'basic' ? 10 : 15, skLevel(ctx, self, char, kind) + bonus);
}

function isSlowed(ctx: Ctx, target: number): boolean {
  return ctx.unit(target).statuses.some((s) => (s.stats?.SPD_P ?? 0) < 0);
}

/** Sync `remaining` on a kit-managed (`manualTurns`) status without letting the engine tick it. */
function setManualRemaining(ctx: Ctx, target: number, id: string, remaining: number): void {
  const s = ctx.status(target, id);
  if (s && s.remaining !== remaining) {
    s.remaining = remaining;
    ctx.touch(target);
  }
}

function livingFoesOf(ctx: Ctx, self: number): number[] {
  return ctx.enemiesOf(self);
}

// =================================================================================================
// Seele (1102)
// =================================================================================================
export function seeleKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    inResurgeTurn: boolean;
    ultDamage: Record<string, number>;
    /** 加強：每回合 1 次的自動戰技是否已觸發（希兒回合開始重置）。 */
    autoUsed: boolean;
    /** 瀕死前帶有亂蝶的敵人（用來在任意單位擊殺時觸發再現）。 */
    pendingButterfly: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  /** Skill parameter, reading the 加強 table when the character is in enhanced mode. */
  const svK = (ctx: Ctx, self: number, kind: SkillKind, l: number, v: number): number =>
    svp(isEnh(ctx, self) ? char.enhanced?.skills[kind]?.params : char.skills[kind]?.params, l, v);
  const ampSpec = (ctx: Ctx, self: number): StatusSpec => ({
    id: 'seele:amp',
    name: '增幅',
    kind: 'buff',
    stats: { DMG_P: svK(ctx, self, 'talent', lv(ctx, self, 'talent'), 0), Quantum_RES_PEN: isEnh(ctx, self) ? 0.25 : 0.2 },
    turns: isEnh(ctx, self) ? 3 : 1,
  });
  const enterAmp = (ctx: Ctx, self: number): void => void ctx.apply(self, ampSpec(ctx, self), self);
  const skillAttack = (ctx: Ctx, self: number, target: number, l: number): void => {
    ctx.apply(
      self,
      { id: 'seele:haste', name: '歸刃加速', kind: 'buff', stats: { SPD_P: 0.25 }, turns: isEnh(ctx, self) ? 3 : sv(char, 'skill', l, 2), maxStacks: eid(ctx, self) >= 2 ? 2 : 1 },
      self,
    );
    ctx.attack(self, target, atkHit(el, 'skill', svK(ctx, self, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', svK(ctx, self, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // Bonus ability 漣漪: after a basic attack, Seele's next action is advanced by 20%.
      ctx.advance(self, 0.2);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      skillAttack(ctx, self, target, l);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      enterAmp(ctx, self);
      const l = lv(ctx, self, 'ult');
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const results = ctx.attack(self, target, atkHit(el, 'ult', svK(ctx, self, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      if (eid(ctx, self) >= 6) {
        const state = modState<State>(ctx, self, id);
        let dealt = 0;
        for (const r of results) if (r.target === target) dealt += r.damage;
        state.ultDamage[`t${target}`] = dealt;
        if (ctx.alive(target)) {
          ctx.apply(target, { id: 'seele:butterfly', name: '亂蝶', kind: 'debuff', turns: isEnh(ctx, self) ? 3 : 1 }, self);
        }
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      enterAmp(ctx, self);
      if (!isEnh(ctx, self)) return;
      // 加強：立即對隨機敵人造成等同戰技倍率的量子傷害，必定暴擊。
      const target = randomFoe(ctx, self);
      if (target < 0) return;
      const l = lv(ctx, self, 'skill');
      ctx.hit(self, target, { element: el, kind: 'skill', scaling: { ATK: svK(ctx, self, 'skill', l, 0) }, forcedCrit: true, name: '幻身' });
    },
  };

  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua']);
  return {
    id,
    name: char.name,
    createState: (): State => ({ inResurgeTurn: false, ultDamage: {}, autoUsed: false, pendingButterfly: -1 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => livingFoesOf(ctx, self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, _self) => {
      const enemy = ctx.lowestHpEnemy();
      if (enemy < 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemy] } : { ability: 'basic', targets: [enemy] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // E1 斬盡: +15% CRIT Rate against enemies at or below 80% HP (加強: also ignores 20% DEF).
      if (eid(ctx, self) >= 1 && ctx.isEnemy(target) && hit.kind !== 'dot' && hit.kind !== 'break') {
        const u = ctx.unit(target);
        if (u.hp / u.maxHp <= 0.8) {
          mods.critRate += 0.15;
          if (isEnh(ctx, self)) mods.defIgnore += 0.2;
        }
      }
    },
    stats: (ctx, self) => {
      // 行跡·夜行 (base): at ≤50% HP, the chance of being targeted by enemies is lowered.
      if (isEnh(ctx, self)) return {};
      const u = ctx.unit(self);
      return u.maxHp > 0 && u.hp / u.maxHp <= 0.5 ? { AGGRO: -(ctx.def(self).trace?.AGGRO ?? 0.75) * 0.5 } : {};
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const enh = isEnh(ctx, self);
      if (event.type === 'turnStart' && event.unit === self) {
        state.inResurgeTurn = event.extra;
        state.autoUsed = false;
      }
      // 加強：我方目標攻擊後，被攻擊目標當前生命值 ≤50% 時自動對其施放 1 次戰技
      // （不消耗戰技點、不回復能量；每回合最多 1 次）。若目標已不存在，改打生命值最低的敵人。
      if (enh && event.type === 'afterAttack' && ctx.alive(self) && ctx.def(event.unit).side === 'ally' && ATTACK_KINDS.has(event.kind) && !state.autoUsed) {
        let target = -1;
        for (const t of event.targets) {
          if (!ctx.isEnemy(t)) continue;
          const u = ctx.unit(t);
          if (u.alive && u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9) {
            target = t;
            break;
          }
        }
        if (target < 0 && event.targets.some((t) => ctx.isEnemy(t) && !ctx.unit(t).alive)) target = ctx.lowestHpEnemy();
        if (target >= 0) {
          state.autoUsed = true;
          ctx.note('加強·歸刃：自動施放戰技（不消耗戰技點、不回復能量）');
          skillAttack(ctx, self, target, lv(ctx, self, 'skill'));
        }
      }
      if (event.type === 'beforeHit' && ctx.isEnemy(event.target) && ctx.alive(event.target) && ctx.status(event.target, 'seele:butterfly')) {
        state.pendingButterfly = event.target;
      }
      if (event.type === 'afterHit') state.pendingButterfly = -1;
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit)) {
        const killedBySelf = event.source === self;
        // 加強 E6：處於亂蝶狀態的敵人被任意單位消滅時，也會觸發希兒的天賦。
        const byButterfly = enh && eid(ctx, self) >= 6 && event.source !== self && state.pendingButterfly === event.unit;
        if (killedBySelf) {
          if (eid(ctx, self) >= 4) ctx.restoreEnergy(self, 15, '星魂4·掠影');
          // 加強 A2 夜行：消滅敵人時增傷 +50%，最多 3 層，持續 3 回合。
          if (enh) ctx.apply(self, { id: 'seele:night', name: '夜行', kind: 'buff', stats: { DMG_P: 0.5 }, maxStacks: 3, turns: 3 }, self);
        }
        // Talent 再現: a kill with basic / skill / ultimate grants an extra turn and 增幅. It does
        // not trigger during the extra turn it granted.
        if ((killedBySelf || byButterfly) && !state.inResurgeTurn) {
          enterAmp(ctx, self);
          ctx.extraTurn(self);
          ctx.note('天賦【再現】觸發：獲得額外回合並進入增幅狀態');
        }
      }
      // E6 離析: enemies marked with 亂蝶 take extra damage after being attacked.
      // (加強：30% of the ultimate damage as true damage.)
      if (event.type === 'afterHit' && ATTACK_KINDS.has(event.kind) && ctx.alive(event.target)) {
        if (ctx.status(event.target, 'seele:butterfly')) {
          const dealt = state.ultDamage[`t${event.target}`] ?? 0;
          if (dealt > 0) {
            ctx.hit(
              self,
              event.target,
              enh
                ? { element: el, kind: 'additional', baseOverride: dealt * 0.3, trueDamage: true, name: '亂蝶·附加傷害' }
                : { element: el, kind: 'additional', baseOverride: dealt * 0.15, name: '亂蝶·附加傷害' },
            );
          }
        }
      }
    },
  };
}

// =================================================================================================
// Bronya (1101)
// =================================================================================================
export function bronyaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  interface State {
    e1Turn: number | null;
    fuaTurn: number | null;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      // Bonus ability 號令: Bronya's basic attack always crits.
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { forcedCrit: true }), 'basic', char.skills.basic?.name);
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
      const target = targets[0] ?? self;
      cleanseOne(ctx, target);
      // 100% action advance: the target acts immediately (no advance when Bronya targets herself).
      if (target !== self) ctx.advance(target, 1);
      ctx.apply(target, { id: 'bronya:command', name: '作戰再部署', kind: 'buff', stats: { DMG_P: sv(char, 'skill', l, 0) }, turns: eid(ctx, self) >= 6 ? 2 : 1 }, self);
      ctx.signal(target, 'allySkill', self);
      if (eid(ctx, self) >= 2) {
        ctx.apply(target, { id: 'bronya:e2', name: '快速行軍', kind: 'buff', stats: { SPD_P: 0.3 }, turns: 2 }, self);
      }
      // E1 養精蓄銳: 50% fixed chance to recover 1 skill point, 1-turn cooldown.
      if (eid(ctx, self) >= 1) {
        const state = modState<State>(ctx, self, id);
        const turns = ctx.unit(self).turns;
        if (state.e1Turn === null || turns > state.e1Turn) {
          state.e1Turn = turns;
          if (ctx.random() < 0.5) {
            ctx.changeSp(1);
            ctx.note('星魂1【養精蓄銳】觸發：恢復 1 個戰技點');
          }
        }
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
      const l = lv(ctx, self, 'ult');
      // CRIT DMG bonus = 12%–16% of Bronya's own CRIT DMG + 12%–20% flat, snapshotted on cast.
      const critDmg = (ctx.stats(self).CD ?? 0) * sv(char, 'ult', l, 1) + sv(char, 'ult', l, 2);
      for (const ally of ctx.alliesOf(self)) {
        ctx.apply(ally, { id: 'bronya:anthem', name: '貝洛伯格進行曲', kind: 'buff', stats: { ATK_P: sv(char, 'ult', l, 0), CD: critDmg }, turns: sv(char, 'ult', l, 3) }, self);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      for (const ally of ctx.alliesOf(self)) ctx.apply(ally, { id: 'bronya:tech', name: '秘技·士氣', kind: 'buff', stats: { ATK_P: 0.15 }, turns: 2 }, self);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '先人一步·反擊',
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      // E4 攻其不備: a follow-up dealing 80% of a basic attack's Wind DMG.
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'fua', sv(char, 'basic', l, 0) * 0.8, 0), 'fua', '先人一步·反擊');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ e1Turn: null, fuaTurn: null }),
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: (_ctx, _self) => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies =ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp < 1) return { ability: 'basic', targets: [enemies[0]] };
      // Buff the teammate with the highest ATK (Bronya herself only when solo).
      let best = self;
      let bestAtk = -1;
      for (const a of ctx.alliesOf(self)) {
        if (a === self || ctx.def(a).summon) continue;
        const atk = ctx.stats(a).ATK ?? 0;
        if (atk > bestAtk) {
          bestAtk = atk;
          best = a;
        }
      }
      return { ability: 'skill', targets: [best] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // Talent 先人一步: after a basic attack, advance Bronya's next action by 15%–30%.
      if (event.type === 'afterAttack' && event.unit === self && event.kind === 'basic') {
        ctx.advance(self, sv(char, 'talent', lv(ctx, self, 'talent'), 0));
      }
      // Bonus ability 陣地: at battle start, all allies gain +20% DEF for 2 turns.
      if (event.type === 'battleStart') {
        for (const ally of ctx.alliesOf(self)) ctx.apply(ally, { id: 'bronya:field', name: '陣地', kind: 'buff', stats: { DEF_P: 0.2 }, turns: 2 }, self);
      }
      // E4: when another ally uses a basic attack on a Wind-weak enemy, follow up once per turn.
      if (event.type === 'afterAttack' && event.kind === 'basic' && event.unit !== self && eid(ctx, self) >= 4) {
        const attacker = ctx.def(event.unit);
        if (attacker.side === 'ally') {
          const target = event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t) && hasWeakness(ctx, t, 'Wind'));
          if (target !== undefined) {
            const key = ctx.unit(self).turns;
            if (state.fuaTurn !== key) {
              state.fuaTurn = key;
              ctx.queueFua(self, 'fua', [target]);
            }
          }
        }
      }
    },
  };
}

// =================================================================================================
// Tingyun (1202)
// =================================================================================================
export function tingyunKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  interface State {
    e2TurnSeq: number | null;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const beneDmgMult = (ctx: Ctx, self: number): number => {
    const l = lv(ctx, self, 'skill');
    return sv(char, 'skill', l, 0) * (eid(ctx, self) >= 4 ? 1.2 : 1);
  };
  const findBlessed = (ctx: Ctx, self: number): number => ctx.alliesOf(self).find((a) => ctx.status(a, 'ty:bene')?.source === self) ?? -1;

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      // Bonus ability 止厄: basic attack DMG +40%.
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { dmgBoost: 0.4 }), 'basic', char.skills.basic?.name);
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
      const target = targets[0] ?? self;
      // Benediction only stays on the latest target.
      for (const ally of ctx.alliesOf(self)) ctx.removeStatus(ally, 'ty:bene');
      const tingyunAtk = ctx.stats(self).ATK ?? 0;
      const targetAtk = ctx.stats(target).ATK ?? 0;
      // ATK boost: min(target ATK × pct, Tingyun ATK × cap), snapshotted on cast.
      const boost = Math.min(targetAtk * sv(char, 'skill', l, 1), tingyunAtk * sv(char, 'skill', l, 3));
      ctx.apply(target, { id: 'ty:bene', name: '賜福', kind: 'buff', stats: { ATK_C: boost }, turns: sv(char, 'skill', l, 2) }, self);
      ctx.signal(target, 'alliedBuff', self);
      // Bonus ability 駐晴: using the skill raises Tingyun's SPD by 20% for 1 turn (cast on her own turn → 2 so it outlives this turn's tick).
      ctx.apply(self, { id: 'ty:haste', name: '駐晴', kind: 'buff', stats: { SPD_P: 0.2 }, turns: ctx.st.current === self ? 2 : 1 }, self);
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
      const target = targets[0] ?? ctx.alliesOf(self)[0];
      if (target === undefined) return;
      // Fixed energy restore: not multiplied by the target's Energy Regeneration Rate.
      ctx.restoreEnergy(target, sv(char, 'ult', l, 0) + (eid(ctx, self) >= 6 ? 10 : 0), '停雲終結技');
      ctx.apply(target, { id: 'ty:ultdmg', name: '慶雲光覆儀禱', kind: 'buff', stats: { DMG_P: sv(char, 'ult', l, 2) }, turns: sv(char, 'ult', l, 1) }, self);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      ctx.restoreEnergy(self, 50, '秘技·祥音');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ e2TurnSeq: null }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: (ctx, self) => ctx.alliesOf(self).map((a) => ({ ability: 'ult', targets: [a] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const ally = ctx.alliesOf(self).find((a) => a !== self && !ctx.status(a, 'ty:bene')) ?? ctx.alliesOf(self)[0] ?? self;
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [ally] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // Bonus ability 亨通: at the start of Tingyun's turn, she regenerates 5 Energy.
      if (event.type === 'turnStart' && event.unit === self) {
        ctx.gainEnergy(self, 5, '行跡·亨通');
      }
      // Benediction's additional Lightning DMG: when the blessed ally attacks.
      if (event.type === 'afterAttack' && event.unit !== self) {
        const status = ctx.status(event.unit, 'ty:bene');
        if (status && status.source === self) {
          for (const t of event.targets) {
            if (ctx.alive(t) && ctx.isEnemy(t)) {
              ctx.hit(event.unit, t, { element: el, kind: 'additional', scaling: { ATK: beneDmgMult(ctx, self) }, name: '賜福·附加傷害' });
            }
          }
        }
      }
      // Talent 紫電扶搖: after Tingyun attacks an enemy, the blessed ally follows up with
      // additional Lightning DMG equal to 30%–60% of the ally's ATK.
      if (event.type === 'afterAttack' && event.unit === self) {
        const blessed = findBlessed(ctx, self);
        if (blessed >= 0) {
          const l = lv(ctx, self, 'talent');
          for (const t of event.targets) {
            if (ctx.alive(t) && ctx.isEnemy(t)) {
              ctx.hit(blessed, t, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', l, 0) }, name: '紫電扶搖' });
            }
          }
        }
      }
      // E1: a blessed ally gains +20% SPD for 1 turn after using their ultimate.
      if (event.type === 'ult' && eid(ctx, self) >= 1 && event.unit !== self && ctx.status(event.unit, 'ty:bene')?.source === self) {
        ctx.apply(event.unit, { id: 'ty:e1', name: '春風得意', kind: 'buff', stats: { SPD_P: 0.2 }, turns: event.unit === ctx.st.current ? 2 : 1 }, self);
      }
      // E2: when a blessed ally defeats an enemy, they recover 5 Energy (once per turn). Stage damage (source −1) has no killer.
      if (event.type === 'unitDown' && eid(ctx, self) >= 2 && event.source >= 0 && event.source !== self && ctx.isEnemy(event.unit) && ctx.status(event.source, 'ty:bene')?.source === self) {
        if (state.e2TurnSeq !== ctx.st.turnSeq) {
          state.e2TurnSeq = ctx.st.turnSeq;
          ctx.restoreEnergy(event.source, 5, '停雲星魂2');
        }
      }
    },
  };
}

// =================================================================================================
// Pela (1106)
// =================================================================================================
export function pelaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isDebuffed = (ctx: Ctx, target: number): boolean => hasAnyStatus(ctx, target, ['debuff', 'dot', 'control']);

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'skill');
      // 戰技·低溫妨害: dispel 1 buff from the target; E2 疾進不止 grants +10% SPD for 2 turns on a successful dispel.
      const dispelled = ctx.dispelBuff(target, 1);
      if (dispelled > 0 && eid(ctx, self) >= 2) {
        ctx.apply(self, { id: 'pela:e2', name: '疾進不止', kind: 'buff', stats: { SPD_P: 0.1 }, turns: 2, skipTick: ctx.st.current === self }, self);
      }
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      // E4 完全剖析: 100% base chance to reduce the target's Ice RES by 12% for 2 turns.
      if (eid(ctx, self) >= 4 && ctx.alive(target)) {
        tryDebuff(ctx, self, target, { id: 'pela:iceresis', name: '完全剖析', kind: 'debuff', stats: { Ice_RES_PEN: 0.12 }, turns: 2 }, 1.0);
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
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      // 通解 (Ensnared): 100% base chance to reduce DEF; applied before the damage rolls so the ultimate benefits.
      for (const t of enemies) {
        tryDebuff(ctx, self, t, { id: 'pela:ensnared', name: '通解', kind: 'debuff', stats: { DEF_P: -sv(char, 'ult', l, 1) }, turns: sv(char, 'ult', l, 2) }, 1.0);
      }
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 3), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      for (const t of enemies) tryDebuff(ctx, self, t, { id: 'pela:technique', name: '秘技·溫差', kind: 'debuff', stats: { DEF_P: -0.2 }, turns: 2 }, 1.0);
      const target = randomFoe(ctx, self);
      if (target >= 0) ctx.attack(self, target, atkHit(el, 'technique', 0.8, 0), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, hit) => {
      // Bonus ability 痛擊: +20% DMG against debuffed enemies.
      if (hit.kind !== 'dot' && hit.kind !== 'break' && ctx.isEnemy(target) && isDebuffed(ctx, target)) mods.dmgBoost += 0.2;
    },
    on: (event, ctx, self) => {
      if (event.type === 'afterAttack' && event.unit === self) {
        const debuffed = event.targets.filter((t) => ctx.isEnemy(t) && isDebuffed(ctx, t));
        // Talent 資料收集: regenerate energy once per attack if any target is debuffed.
        if (debuffed.length) ctx.gainEnergy(self, sv(char, 'talent', lv(ctx, self, 'talent'), 0), '天賦·資料收集');
        // E6 疲弱追擊: additional Ice DMG equal to 40% ATK against each debuffed target.
        if (eid(ctx, self) >= 6) {
          for (const t of debuffed) {
            if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.4 }, name: '疲弱追擊' });
          }
        }
      }
      // E1 勝利反饋: when an enemy is defeated, Pela recovers 5 Energy.
      if (event.type === 'unitDown' && eid(ctx, self) >= 1 && ctx.isEnemy(event.unit)) ctx.restoreEnergy(self, 5, '星魂1·勝利反饋');
    },
  };
}

// =================================================================================================
// Asta (1009)
// =================================================================================================
export function astaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    charges: number;
    skipDecay: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const setCharges = (ctx: Ctx, self: number, next: number): void => {
    const state = modState<State>(ctx, self, id);
    state.charges = Math.min(5, Math.max(0, next));
    const l = lv(ctx, self, 'talent');
    for (const ally of ctx.alliesOf(self)) {
      if (state.charges <= 0) {
        ctx.removeStatus(ally, 'asta:charge');
        continue;
      }
      const stats = ally === self ? { ATK_P: sv(char, 'talent', l, 0), DEF_P: 0.06 } : { ATK_P: sv(char, 'talent', l, 0) };
      const existing = ctx.status(ally, 'asta:charge');
      if (existing) {
        existing.stacks = state.charges;
        existing.stats = stats;
        ctx.touch(ally);
      } else {
        ctx.apply(ally, { id: 'asta:charge', name: '蓄能', kind: 'buff', stats, maxStacks: 5, durationLabel: '每回合衰減' }, self);
        ctx.unit(ally).statuses.find((s) => s.id === 'asta:charge')!.stacks = state.charges;
        ctx.touch(ally);
      }
    }
    ctx.note(`蓄能層數 → ${state.charges}`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // Bonus ability 火花: 80% base chance to Burn (50% ATK Fire DoT for 3 turns).
      if (ctx.alive(target)) {
        tryDebuff(ctx, self, target, { id: 'asta:burn', name: '灼燒', kind: 'dot', turns: 3, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.5 } } }, 0.8);
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: (char.skills.skill?.energy ?? 6) * (5 + (0)),
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'skill');
      const mult = sv(char, 'skill', l, 0);
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const hits = 5 + (eid(ctx, self) >= 1 ? 1 : 0);
      ctx.attack(self, first, atkHit(el, 'skill', mult, 2), 'skill', char.skills.skill?.name);
      for (let h = 1; h < hits; h++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.attack(self, t, atkHit(el, 'skill', mult, 2), 'skill', `${char.skills.skill?.name}·砲擊`);
      }
      if (eid(ctx, self) >= 1) ctx.gainEnergy(self, char.skills.skill?.energy ?? 6, '星魂1·額外砲擊');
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
      for (const ally of ctx.alliesOf(self)) {
        ctx.apply(ally, { id: 'asta:ult', name: '星空祝言', kind: 'buff', stats: { SPD_C: sv(char, 'ult', l, 0) }, turns: sv(char, 'ult', l, 1) }, self);
      }
      // E2: after using the ultimate, Asta does not lose charges on her next turn.
      if (eid(ctx, self) >= 2) modState<State>(ctx, self, id).skipDecay = true;
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.5, 20), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ charges: 0, skipDecay: false }),
    stats: (ctx, self) => {
      // E4 極光顯現: with 2+ charges, Asta's Energy Regeneration Rate +15%.
      if (eid(ctx, self) >= 4 && modState<State>(ctx, self, id).charges >= 2) return { ERR: 0.15 };
      return undefined;
    },
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // Talent 天象學: each different enemy hit grants 1 charge (+1 if Fire-weak).
      if (event.type === 'afterAttack' && event.unit === self) {
        let gain = 0;
        for (const t of new Set(event.targets)) {
          if (!ctx.isEnemy(t)) continue;
          gain += 1;
          if (hasWeakness(ctx, t, 'Fire')) gain += 1;
        }
        if (gain > 0) setCharges(ctx, self, state.charges + gain);
      }
      // From her 2nd turn onward, lose 3 charges at the start of her turn (2 with E6).
      if (event.type === 'turnStart' && event.unit === self && ctx.unit(self).turns >= 2) {
        if (state.skipDecay) state.skipDecay = false;
        else setCharges(ctx, self, state.charges - (eid(ctx, self) >= 6 ? 2 : 3));
      }
    },
  };
}

// =================================================================================================
// Dan Heng (1002)
// =================================================================================================
export function danhengKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  interface State {
    talentTurn: number | null;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      // Bonus ability 罡風: basic attacks deal +40% DMG to slowed enemies.
      const bonus = isSlowed(ctx, target) ? { dmgBoost: 0.4 } : {};
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, bonus), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'skill');
      const results = ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      // If the skill crits, 100% base chance to slow the target by 12% (20% with E6) for 2 turns.
      if (results.some((r) => r.crit) && ctx.alive(target)) {
        const slow = sv(char, 'skill', l, 1) + (eid(ctx, self) >= 6 ? 0.08 : 0);
        tryDebuff(ctx, self, target, { id: 'dh:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -slow }, turns: sv(char, 'skill', l, 2) }, 1.0);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'ult');
      const mult = sv(char, 'ult', l, 0) + (isSlowed(ctx, target) ? sv(char, 'ult', l, 1) : 0);
      const results = ctx.attack(self, target, atkHit(el, 'ult', mult, char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      // E4 奮迅三昧: defeating an enemy with the ultimate grants an extra turn.
      if (eid(ctx, self) >= 4 && results.some((r) => r.killed)) ctx.extraTurn(self);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      ctx.apply(self, { id: 'dh:tech', name: '秘技·破風', kind: 'buff', stats: { ATK_P: 0.4 }, turns: 3 }, self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ talentTurn: null }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => livingFoesOf(ctx, self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      // 行跡·潛龍: at or below 50% HP, the chance of being targeted by enemies is lowered
      // (enemy targeting weight halved, same rule as Sushang's 赤子).
      const u = ctx.unit(self);
      return u.maxHp > 0 && u.hp / u.maxHp <= 0.5 ? { AGGRO: -(ctx.def(self).trace?.AGGRO ?? 0.75) * 0.5 } : {};
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // E1 窮高極天: +12% CRIT Rate against enemies at or above 50% HP.
      if (eid(ctx, self) >= 1 && ctx.isEnemy(target) && hit.kind !== 'dot' && hit.kind !== 'break') {
        const u = ctx.unit(target);
        if (u.hp / u.maxHp >= 0.5) mods.critRate += 0.12;
      }
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // Talent 寸長寸強: when Dan Heng becomes the target of an ally's skill, his next attack
      // gains +18%–36% Wind RES PEN; cooldown 2 turns (1 turn with E2).
      if (event.type === 'targeted' && event.target === self && event.tag === 'allySkill' && event.source !== self) {
        const cooldown = eid(ctx, self) >= 2 ? 1 : 2;
        const turns = ctx.unit(self).turns;
        if (state.talentTurn === null || turns - state.talentTurn >= cooldown) {
          state.talentTurn = turns;
          ctx.apply(self, { id: 'dh:respen', name: '寸長寸強', kind: 'buff', stats: { Wind_RES_PEN: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, turns: 2 }, self);
        }
      }
      if (event.type === 'afterAttack' && event.unit === self) {
        // The RES PEN applies to the next attack only.
        ctx.removeStatus(self, 'dh:respen');
        // Bonus ability 絕影: 50% fixed chance to gain +20% SPD for 2 turns after attacking.
        if (ctx.random() < 0.5) ctx.apply(self, { id: 'dh:fast', name: '絕影', kind: 'buff', stats: { SPD_P: 0.2 }, turns: 2 }, self);
      }
    },
  };
}

// =================================================================================================
// Jing Yuan (1204) + Lightning-Lord (神君)
// =================================================================================================
export const JY_TALENT_LL_ID = 'jingyuan-ll';
interface LLState {
  hits: number;
}
export function jingyuanKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  interface State {
    technique: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const llIndexOf = (ctx: Ctx, self: number): number => summonOf(ctx, self);

  const addHits = (ctx: Ctx, self: number, count: number): void => {
    const ll = llIndexOf(ctx, self);
    if (ll < 0) return;
    const llState = modState<LLState>(ctx, ll, JY_TALENT_LL_ID);
    const cap = hasExtraEidolon(ctx, self) ? 30 : 10;
    llState.hits = Math.min(cap, llState.hits + count);
    ctx.touch(ll);
    ctx.note(`神君攻擊段數 → ${llState.hits}（上限 ${cap}）`);
    // 奇緣星魂: reaching the hit cap makes the Lightning-Lord act immediately.
    if (hasExtraEidolon(ctx, self) && llState.hits >= cap && ctx.alive(ll)) ctx.extraTurn(ll);
  };
  const empowered = (ctx: Ctx, self: number): boolean => hasExtraEidolon(ctx, self) && ctx.status(self, 'jy:empowered') !== undefined;

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
      addHits(ctx, self, sv(char, 'skill', l, 1) + (empowered(ctx, self) ? 6 : 0));
      // Bonus ability 遣將: after using the skill, Jing Yuan's CRIT Rate +10% for 2 turns.
      ctx.apply(self, { id: 'jy:cr', name: '遣將', kind: 'buff', stats: { CR: 0.1 }, turns: 2 }, self);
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
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      addHits(ctx, self, sv(char, 'ult', l, 1) + (empowered(ctx, self) ? 12 : 0));
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      modState<State>(ctx, self, id).technique = true;
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ technique: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = livingFoesOf(ctx, self);
      if (enemies.length === 0) return [];
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), { ability: 'skill', targets: [enemies[0]] }];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (_ctx, self, mods, _target, hit) => {
      // E2 戎戈動地開天陣: after the Lightning-Lord acts, Jing Yuan's basic / skill / ultimate
      // deal +20% DMG for 2 turns (follow-up damage from the Lightning-Lord is not affected).
      if (eid(_ctx, self) >= 2 && (hit.kind === 'basic' || hit.kind === 'skill' || hit.kind === 'ult') && _ctx.status(self, 'jy:e2')) {
        mods.dmgBoost += 0.2;
      }
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        // Bonus ability 綢繆: at battle start, immediately regenerate 15 Energy.
        ctx.gainEnergy(self, 15, '行跡·綢繆');
        const ll = llIndexOf(ctx, self);
        if (ll >= 0) {
          const llState = modState<LLState>(ctx, ll, JY_TALENT_LL_ID);
          // Technique: the Lightning-Lord's first turn has 3 extra hits.
          if (state.technique) llState.hits += 3;
          ctx.touch(ll);
        }
        // 奇緣星魂: at battle start and after each Lightning-Lord action, it is empowered.
        if (hasExtraEidolon(ctx, self)) ctx.apply(self, { id: 'jy:empowered', name: '奇緣·萬鈞入盞', kind: 'buff', stats: { DMG_P: 2.4 }, turns: 4 }, self);
      }
      // E6 威靈有應破敵讎: after the Lightning-Lord's action, each hit target gets 易傷 (+12% DMG
      // taken, up to 3 stacks) until the end of that attack; handled in the Lightning-Lord kit.
      // E2: apply the buff once the Lightning-Lord finishes acting.
      if (event.type === 'turnEnd' && event.unit !== self && eid(ctx, self) >= 2 && ctx.def(event.unit).kit.id === JY_TALENT_LL_ID) {
        ctx.apply(self, { id: 'jy:e2', name: '戎戈動地開天陣', kind: 'buff', turns: 2 }, self);
      }
    },
  };
}

// =================================================================================================
// March 7th (1001) — Preservation: shield, counter follow-up, freeze
// =================================================================================================
export function march7thKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    counterKey: number;
    counterCount: number;
    /** Allies holding any shield when the current enemy attack began. */
    shieldedAtAttack?: number[];
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  /** Shield value = DEF × pct + flat (snapshot at cast time). Bonus ability 加護 extends duration by 1 turn. */
  const grantShield = (ctx: Ctx, self: number, target: number, amount: number, turns: number, taunt = false, shieldId = 'm7:shield'): void => {
    // Skill: if the target is at ≥30% HP, enemies are much more likely to attack it.
    ctx.addShield(target, { id: shieldId, name: '可愛即是正義', amount, turns, source: self, ...(taunt ? { stats: { AGGRO: 5 } } : {}) });
  };
  const holdsShield = (ctx: Ctx, target: number): boolean =>
    (ctx.status(target, 'm7:shield')?.shield ?? 0) > 1e-9 || (ctx.status(target, 'm7:shield:e2')?.shield ?? 0) > 1e-9;
  const skillShield = (ctx: Ctx, self: number): { amount: number; turns: number } => {
    const l = lv(ctx, self, 'skill');
    const def = ctx.stats(self).DEF ?? 0;
    return { amount: def * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 3), turns: sv(char, 'skill', l, 1) + 1 };
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const { amount, turns } = skillShield(ctx, self);
      // Bonus ability 純潔: dispel 1 debuff from the target.
      cleanseOne(ctx, target);
      const tu = ctx.unit(target);
      grantShield(ctx, self, target, amount, turns, tu.maxHp > 0 && tu.hp / tu.maxHp >= 0.3 - 1e-9);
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
      const enemies = ctx.enemiesOf(self);
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      // 50% base chance (+15% from bonus ability 冰咒) to Freeze for 1 turn; frozen targets take an Ice DoT.
      const freezeChance = sv(char, 'ult', l, 1) + 0.15;
      let frozen = 0;
      for (const t of enemies) {
        if (!ctx.alive(t)) continue;
        const ok = tryDebuff(ctx, self, t, { id: 'm7:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: sv(char, 'ult', l, 2), dot: { element: el, name: '凍結', scaling: { ATK: sv(char, 'ult', l, 3) } } }, freezeChance);
        if (ok) frozen++;
      }
      // E1 記憶中的你: 6 Energy per target Frozen by the ultimate.
      if (eid(ctx, self) >= 1 && frozen > 0) ctx.restoreEnergy(self, 6 * frozen, '星魂1·記憶中的你');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const target = randomFoe(ctx, self);
      if (target < 0) return;
      tryDebuff(ctx, self, target, { id: 'm7:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1, dot: { element: el, name: '凍結', scaling: { ATK: 0.5 } } }, 1.0);
    },
  };
  const counter: Ability = {
    id: 'counter',
    kind: 'fua',
    name: '少女的特權·反擊',
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'talent');
      const stats = ctx.stats(self);
      // E4 不願再失去: +30% of March's DEF as extra damage.
      const base = (stats.ATK ?? 0) * sv(char, 'talent', l, 0) + (eid(ctx, self) >= 4 ? (stats.DEF ?? 0) * 0.3 : 0);
      ctx.attack(self, target, { element: el, kind: 'fua', baseOverride: base, tags: ['counter'], name: '少女的特權·反擊' }, 'fua', '少女的特權·反擊');
    },
  };

  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua', 'technique']);
  return {
    id,
    name: char.name,
    createState: (): State => ({ counterKey: -1, counterCount: 0 }),
    abilities: { basic, skill, ult, technique, counter },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const unshielded = ctx.alliesOf(self).find((a) => !holdsShield(ctx, a));
        if (unshielded !== undefined) return { ability: 'skill', targets: [unshielded] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // E2 記憶中的它: at battle start, shield the ally with the lowest HP% (24% DEF + 320, 3 turns).
      if (event.type === 'battleStart' && eid(ctx, self) >= 2) {
        let lowest = -1;
        let lowestRatio = Infinity;
        for (const a of ctx.alliesOf(self)) {
          const u = ctx.unit(a);
          const ratio = u.maxHp > 0 ? u.hp / u.maxHp : 1;
          if (ratio < lowestRatio) {
            lowestRatio = ratio;
            lowest = a;
          }
        }
        // The E2 shield has its own status id: E6's turn-start heal is tied to the Skill's shield only.
        if (lowest >= 0) grantShield(ctx, self, lowest, (ctx.stats(self).DEF ?? 0) * 0.24 + 320, 3, false, 'm7:shield:e2');
      }
      // Record which allies were shielded when an enemy attack starts: a hit that breaks the shield still counts.
      if (event.type === 'beforeAttack' && ctx.isEnemy(event.unit)) {
        const list = state.shieldedAtAttack ?? [];
        for (const t of event.targets) if (ctx.def(t).side === 'ally' && hasAnyShield(ctx, t) && !list.includes(t)) list.push(t);
        state.shieldedAtAttack = list;
      }
      if (event.type === 'afterAttack' && ctx.isEnemy(event.unit)) state.shieldedAtAttack = [];
      // Talent 少女的特權: after a shielded ally is attacked by an enemy, counter the attacker (2 per turn, E4: 3).
      if (event.type === 'afterHit' && ATTACK_KINDS.has(event.kind) && ctx.isEnemy(event.source)) {
        const target = event.target;
        const shielded = (state.shieldedAtAttack ?? []).includes(target) || hasAnyShield(ctx, target);
        if (ctx.def(target).side === 'ally' && ctx.alive(event.source) && ctx.alive(self) && shielded) {
          const key = ctx.unit(self).turns;
          if (state.counterKey !== key) {
            state.counterKey = key;
            state.counterCount = 0;
          }
          const limit = eid(ctx, self) >= 4 ? 3 : 2;
          if (state.counterCount < limit) {
            state.counterCount += 1;
            ctx.queueFua(self, 'counter', [event.source]);
          }
        }
      }
      // E6 就這樣，一直…: allies holding March's shield (March included) heal 4% max HP + 106 at turn start (March is the healer).
      if (event.type === 'turnStart' && eid(ctx, self) >= 6 && ctx.alive(self) && ctx.def(event.unit).side === 'ally' && (ctx.status(event.unit, 'm7:shield')?.shield ?? 0) > 1e-9) {
        ctx.heal(self, event.unit, {}, 0.04 * ctx.unit(event.unit).maxHp + 106);
      }
    },
  };
}

// =================================================================================================
// Natasha (1105) — Abundance: healing, HoT, weaken debuff
// =================================================================================================
export function natashaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    e1Used: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  /** Talent 生機煥發: +25%–50% healing when the target is at or below 30% HP (also applies to HoT). */
  const healAlly = (ctx: Ctx, self: number, target: number, scaling: { HP?: number }, flat: number): number => {
    const u = ctx.unit(target);
    const ratio = u.maxHp > 0 ? u.hp / u.maxHp : 1;
    const bonus = ratio <= 0.3 ? sv(char, 'talent', lv(ctx, self, 'talent'), 1) : 0;
    return ctx.heal(self, target, scaling, flat, bonus);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // E6 醫者仁心: extra Physical DMG equal to 40% of Natasha's Max HP.
      if (eid(ctx, self) >= 6 && ctx.alive(target)) {
        ctx.hit(self, target, { element: el, kind: 'additional', baseOverride: 0.4 * ctx.unit(self).maxHp, name: '醫者仁心' });
      }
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
      const l = lv(ctx, self, 'skill');
      // Bonus ability 舒緩: dispel 1 debuff from the target.
      cleanseOne(ctx, target);
      healAlly(ctx, self, target, { HP: sv(char, 'skill', l, 0) }, sv(char, 'skill', l, 3));
      // HoT: 2 turns + 1 from bonus ability 調理. Ticked in this kit at the start of the target's turn (so the low-HP bonus applies).
      ctx.apply(target, { id: 'nat:hot', name: '愛，救護與抉擇', kind: 'buff', turns: sv(char, 'skill', l, 2) + 1 }, self);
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
      for (const ally of ctx.alliesOf(self)) {
        healAlly(ctx, self, ally, { HP: sv(char, 'ult', l, 0) }, sv(char, 'ult', l, 1));
        // E2 臨床研學: allies at or below 30% HP also get a 1-turn HoT (6% Max HP + 160).
        if (eid(ctx, self) >= 2) {
          const u = ctx.unit(ally);
          if (u.alive && u.maxHp > 0 && u.hp / u.maxHp <= 0.3) ctx.apply(ally, { id: 'nat:e2hot', name: '臨床研學', kind: 'buff', turns: 1 }, self);
        }
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Weaken: enemies deal 30% less damage for 1 turn (虛弱 zone).
      for (const t of ctx.enemiesOf(self)) {
        tryDebuff(ctx, self, t, { id: 'nat:weak', name: '虛弱', kind: 'debuff', stats: { WEAKEN: 0.3 }, turns: 1 }, 1.0);
      }
      const target = randomFoe(ctx, self);
      if (target >= 0) ctx.attack(self, target, atkHit(el, 'technique', 0.8, 0), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ e1Used: false }),
    // Bonus ability 醫者: Outgoing Healing +10%.
    stats: () => ({ OHB: 0.1 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const hurt = ctx.alliesOf(self).filter((a) => {
          const u = ctx.unit(a);
          return u.maxHp > 0 && u.hp / u.maxHp < 0.75;
        });
        if (hurt.length) {
          hurt.sort((a, b2) => ctx.unit(a).hp / ctx.unit(a).maxHp - ctx.unit(b2).hp / ctx.unit(b2).maxHp);
          return { ability: 'skill', targets: [hurt[0]] };
        }
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      // HoT ticks at the start of the owner's turn (heal uses current skill level & the low-HP talent bonus).
      if (event.type === 'turnStart' && ctx.def(event.unit).side === 'ally') {
        const l = lv(ctx, self, 'skill');
        if (ctx.status(event.unit, 'nat:hot')?.source === self) healAlly(ctx, self, event.unit, { HP: sv(char, 'skill', l, 1) }, sv(char, 'skill', l, 4));
        if (ctx.status(event.unit, 'nat:e2hot')?.source === self) healAlly(ctx, self, event.unit, { HP: 0.06 }, 160);
      }
      if (event.type === 'afterHit' && event.target === self && ctx.isEnemy(event.source) && ctx.alive(self)) {
        const ratio = ctx.unit(self).maxHp > 0 ? ctx.unit(self).hp / ctx.unit(self).maxHp : 1;
        // E1 遍識藥理: once per battle, when hit at or below 30% HP, heal self (15% Max HP + 400).
        if (eid(ctx, self) >= 1 && !state.e1Used && ratio <= 0.3) {
          state.e1Used = true;
          ctx.heal(self, self, { HP: 0.15 }, 400);
        }
        // E4 妙手回春: after being attacked, restore 5 Energy.
        if (eid(ctx, self) >= 4) ctx.gainEnergy(self, 5, '星魂4·妙手回春');
      }
    },
  };
}

// =================================================================================================
// Himeko (1003) — Erudition: weakness-break charge → follow-up attack, burn, field technique
// =================================================================================================
export function himekoKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    charges: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const maxCharges = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 1);
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    const max = maxCharges(ctx, self);
    const before = state.charges;
    state.charges = Math.min(max, state.charges + n);
    if (state.charges !== before) ctx.note(`姬子充能 ${before} → ${state.charges}/${max}`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const results = ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) results.push(...ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 0), 'skill', `${char.skills.skill?.name}·相鄰`));
      }
      // E4 投入: when the skill breaks a weakness, gain 1 extra charge (on top of the general break charge).
      if (eid(ctx, self) >= 4) {
        const broke = results.filter((r) => r.broke).length;
        if (broke > 0) addCharge(ctx, self, broke);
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
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      const results = ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      const kills = results.filter((r) => r.killed).length;
      if (kills > 0) ctx.gainEnergy(self, sv(char, 'ult', l, 1) * kills, '天墜之火·消滅回能');
      // E6 開拓！: two extra hits on random enemies, each 40% of the ultimate's damage.
      if (eid(ctx, self) >= 6) {
        const atk = ctx.stats(self).ATK ?? 0;
        const extra = 0.4 * atk * sv(char, 'ult', l, 0);
        for (let k = 0; k < 2; k++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          ctx.hit(self, t, { element: el, kind: 'additional', baseOverride: extra, name: '開拓！' });
        }
      }
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '乘勝追擊',
    use: (ctx, self) => {
      const l = lv(ctx, self, 'talent');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'fua', sv(char, 'talent', l, 0), 10), 'fua', '乘勝追擊');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Field technique: enemies take +10% Fire DMG for 2 turns.
      for (const t of ctx.enemiesOf(self)) {
        tryDebuff(ctx, self, t, { id: 'himeko:tech', name: '灼熱領域', kind: 'debuff', stats: { Fire_VULN: 0.1 }, turns: 2 }, 1.0);
      }
    },
  };

  const ALLY_ATTACKS = new Set(['basic', 'skill', 'ult', 'fua']);
  return {
    id,
    name: char.name,
    createState: (): State => ({ charges: 1 }), // 1 charge at battle start
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      // 行跡•道標: at or above 80% HP, CRIT Rate +15%.
      const u = ctx.unit(self);
      return u.maxHp > 0 && u.hp / u.maxHp >= 0.8 - 1e-9 ? { CR: 0.15 } : {};
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break' || hit.kind === 'dot') return;
      // Bonus ability 灼熱: skill deals +20% DMG to burning enemies.
      if (hit.kind === 'skill' && isBurning(ctx, target)) mods.dmgBoost += 0.2;
      // E2 邂逅: +15% DMG against enemies at or below 50% HP.
      if (eid(ctx, self) >= 2 && ctx.unit(target).hp / Math.max(1, ctx.unit(target).maxHp) <= 0.5) mods.dmgBoost += 0.15;
    },
    on: (event, ctx, self) => {
      if (event.type === 'break' && ctx.isEnemy(event.target)) addCharge(ctx, self, 1);
      if (event.type === 'afterAttack' && ALLY_ATTACKS.has(event.kind) && ctx.def(event.unit).side === 'ally' && ctx.alive(self)) {
        // Bonus ability 星火: after Himeko's own attack (any kind), 50% base chance to Burn one of the
        // enemies hit (30% ATK Fire DoT for 2 turns).
        if (event.unit === self) {
          const hit = event.targets.filter((t) => ctx.isEnemy(t) && ctx.alive(t));
          if (hit.length) {
            const t = hit[Math.min(hit.length - 1, Math.floor(ctx.random() * hit.length))];
            tryDebuff(ctx, self, t, { id: 'himeko:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.3 } } }, 0.5);
          }
        }
        const state = modState<State>(ctx, self, id);
        if (state.charges >= maxCharges(ctx, self)) {
          state.charges = 0;
          ctx.queueFua(self, 'fua');
          // E1 童年: +20% SPD for 2 turns after the follow-up is triggered.
          if (eid(ctx, self) >= 1) ctx.apply(self, { id: 'himeko:e1', name: '童年', kind: 'buff', stats: { SPD_P: 0.2 }, turns: 2 }, self);
        }
      }
    },
  };
}

// =================================================================================================
// Herta (1013) — Erudition: follow-up when any ally's attack drops an enemy to ≤50% HP
// =================================================================================================
export function hertaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    /** 1 = enemy was above 50% HP the last time we saw it (armed to trigger), 0 = already triggered. */
    armed: Record<string, number>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // E1 落井當下石: extra 40% ATK Ice DMG if the target is at or below 50% HP.
      if (eid(ctx, self) >= 1 && ctx.alive(target)) {
        const u = ctx.unit(target);
        if (u.hp / Math.max(1, u.maxHp) <= 0.5) ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: 0.4 }, name: '落井當下石' });
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const mult = sv(char, 'skill', l, 0);
      const hpLine = sv(char, 'skill', l, 1);
      const bonus = sv(char, 'skill', l, 2) + 0.25; // +25% more from bonus ability 效率
      for (const t of ctx.enemiesOf(self)) {
        const u = ctx.unit(t);
        const boost = u.hp / Math.max(1, u.maxHp) > hpLine ? bonus : 0;
        ctx.attack(self, t, atkHit(el, 'skill', mult, char.skills.skill?.toughness ?? 10, { dmgBoost: boost }), 'skill', char.skills.skill?.name);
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
      const l = lv(ctx, self, 'ult');
      const mult = sv(char, 'ult', l, 0);
      for (const t of ctx.enemiesOf(self)) {
        // Bonus ability 冰結: +20% DMG against Frozen enemies.
        const frozen = ctx.unit(t).statuses.some((s) => s.control === 'frozen');
        ctx.attack(self, t, atkHit(el, 'ult', mult, char.skills.ult?.toughness ?? 20, frozen ? { dmgBoost: 0.2 } : {}), 'ult', char.skills.ult?.name);
      }
      // E6 世上沒人能負我: ATK +25% for 1 turn after the ultimate.
      if (eid(ctx, self) >= 6) ctx.apply(self, { id: 'herta:e6', name: '世上沒人能負我', kind: 'buff', stats: { ATK_P: 0.25 }, turns: ctx.st.current === self ? 2 : 1 }, self);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '還是我來吧',
    use: (ctx, self) => {
      const l = lv(ctx, self, 'talent');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'fua', sv(char, 'talent', l, 1), 5, eid(ctx, self) >= 4 ? { dmgBoost: 0.1 } : {}), 'fua', '還是我來吧');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      ctx.apply(self, { id: 'herta:tech', name: '秘技·看什麼看', kind: 'buff', stats: { ATK_P: 0.4 }, turns: 3 }, self);
    },
  };

  const ALLY_ATTACKS = new Set(['basic', 'skill', 'ult', 'fua']);
  return {
    id,
    name: char.name,
    createState: (): State => ({ armed: {} }),
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    /** 行跡•人偶: 35% chance to resist control debuffs. */
    immune: (ctx, _self, spec) => spec.kind === 'control' && ctx.random() < 0.35,
    on: (event, ctx, self) => {
      if (event.type !== 'afterHit' || !ALLY_ATTACKS.has(event.kind)) return;
      if (!ctx.isEnemy(event.target) || ctx.def(event.source).side !== 'ally') return;
      const state = modState<State>(ctx, self, id);
      const key = String(event.target);
      const u = ctx.unit(event.target);
      if (!u.alive || u.maxHp <= 0) return;
      const ratio = u.hp / u.maxHp;
      if (ratio > 0.5) {
        state.armed[key] = 1;
        return;
      }
      // Crossed from above 50% to ≤50%: trigger one follow-up (each enemy triggers once until healed above 50%).
      if (state.armed[key] !== 0) {
        state.armed[key] = 0;
        ctx.queueFua(self, 'fua');
        // E2 得勝必追擊: +3% CR per talent trigger, up to 5 stacks.
        if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'herta:e2', name: '得勝必追擊', kind: 'buff', stats: { CR: 0.03 }, maxStacks: 5 }, self);
      }
    },
  };
}

// =================================================================================================
// Serval (1103) — Erudition: Shock DoT, duration extension, extra damage against shocked enemies
// =================================================================================================
export function servalKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const shockSpec = (l: number): StatusSpec => ({
    id: 'serval:shock',
    name: '觸電',
    kind: 'dot',
    turns: sv(char, 'skill', l, 3),
    dot: { element: el, name: '觸電', scaling: { ATK: sv(char, 'skill', l, 4) } },
  });
  const shockChance = 0.8 + 0.2; // 80% + 20% from bonus ability 搖滾

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const mult = sv(char, 'basic', l, 0);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // E1 餘音繞樑: a random adjacent enemy of the target takes 60% of the basic attack's damage.
      if (eid(ctx, self) >= 1) {
        const adj = adjacentFoes(ctx, self, target).filter((a) => ctx.alive(a));
        if (adj.length) {
          const t2 = adj[Math.floor(ctx.random() * adj.length) % adj.length];
          ctx.hit(self, t2, { element: el, kind: 'additional', scaling: { ATK: 0.6 * mult }, name: '餘音繞樑' });
        }
      }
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const hitTargets = [main, ...adj];
      // Shock first so the talent (which fires after the attack) sees the newly shocked targets.
      for (const t of hitTargets) {
        if (ctx.alive(t)) tryDebuff(ctx, self, t, shockSpec(l), shockChance);
      }
      ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 0), 'skill', `${char.skills.skill?.name}·相鄰`);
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
      const l = lv(ctx, self, 'ult');
      const extend = sv(char, 'ult', l, 1);
      const enemies = ctx.enemiesOf(self);
      // Extend / apply Shock before the hit so the post-attack talent includes every shocked target.
      for (const t of enemies) {
        if (!ctx.alive(t)) continue;
        const shocked = ctx.unit(t).statuses.filter((s) => s.dot?.element === el && s.remaining !== undefined);
        if (shocked.length) {
          for (const s of shocked) s.remaining = (s.remaining ?? 0) + extend;
          ctx.touch(t);
        } else if (eid(ctx, self) >= 4) {
          // E4 製造噪音吧！: 100% base chance to Shock enemies that were not shocked.
          tryDebuff(ctx, self, t, shockSpec(lv(ctx, self, 'skill')), 1.0);
        }
      }
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      for (const t of ctx.enemiesOf(self)) {
        tryDebuff(ctx, self, t, { id: 'serval:shock', name: '觸電', kind: 'dot', turns: 3, dot: { element: el, name: '觸電', scaling: { ATK: 0.5 } } }, 1.0);
      }
      const target = randomFoe(ctx, self);
      if (target >= 0) ctx.attack(self, target, atkHit(el, 'technique', 0.5, 20), 'technique', char.skills.technique?.name);
    },
  };

  const ALLY_ATTACKS = new Set(['basic', 'skill', 'ult', 'fua']);
  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // E6 這一曲，貫穿天穹！: +30% DMG against shocked enemies.
      if (eid(ctx, self) >= 6 && ctx.isEnemy(target) && hit.kind !== 'break' && isShocked(ctx, target)) mods.dmgBoost += 0.3;
    },
    on: (event, ctx, self) => {
      // Bonus ability 電音: 15 Energy at battle start.
      if (event.type === 'battleStart') ctx.gainEnergy(self, 15, '行跡·電音');
      // Talent 燃情和弦: after Serval attacks, all shocked enemies take extra Lightning DMG (36%–72% ATK).
      if (event.type === 'afterAttack' && event.unit === self && ALLY_ATTACKS.has(event.kind)) {
        const l = lv(ctx, self, 'talent');
        for (const t of ctx.enemiesOf(self)) {
          if (!ctx.alive(t) || !isShocked(ctx, t)) continue;
          ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', l, 0) }, name: '燃情和弦' });
          // E2 安可！: +4 Energy per talent extra-damage trigger.
          if (eid(ctx, self) >= 2) ctx.gainEnergy(self, 4, '星魂2·安可！');
        }
      }
      // Bonus ability 狂熱: defeating an enemy grants +20% ATK for 2 turns.
      if (event.type === 'unitDown' && event.source === self && ctx.isEnemy(event.unit)) {
        ctx.apply(self, { id: 'serval:fever', name: '狂熱', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 2 }, self);
      }
    },
  };
}

// =================================================================================================
// Kafka (1005) — Nihility: DoT detonation, Shock, follow-up on ally basic attacks
// =================================================================================================
export function kafkaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  interface State {
    fuaKey: number;
    pendingShock: number;
    /** 加強：天賦追加攻擊可觸發次數（上限 2，卡芙卡回合結束／終結技後各恢復 1 次）。 */
    fuaCharges: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  /** Shock applied by Kafka's ultimate / talent / technique. */
  const shockSpec = (ctx: Ctx, self: number): StatusSpec => {
    const l = lv(ctx, self, 'ult');
    const enh = isEnh(ctx, self);
    // 加強：終結技表為 [傷害, 引爆倍率, 觸電倍率]；原版為 [傷害, 引爆倍率, 持續回合, 觸電倍率, 原引爆倍率]。
    const baseMult = enh ? svp(char.enhanced?.skills.ult?.params, l, 2) : sv(char, 'ult', l, 3);
    const mult = baseMult * (eid(ctx, self) >= 6 ? 2.56 : 1);
    const turns = (enh ? 2 : sv(char, 'ult', l, 2)) + (eid(ctx, self) >= 6 ? 1 : 0);
    return { id: 'kafka:shock', name: '觸電', kind: 'dot', turns, dot: { element: el, name: '觸電', scaling: { ATK: mult } } };
  };
  // Base: 100% base chance + 30% from bonus ability 荊棘. Enhanced: 荊棘 is replaced, so just 100%.
  const applyShock = (ctx: Ctx, self: number, target: number): boolean => tryDebuff(ctx, self, target, shockSpec(ctx, self), isEnh(ctx, self) ? 1.0 : 1.3);

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const mult = svp(isEnh(ctx, self) ? char.enhanced?.skills.basic?.params : char.skills.basic?.params, l, 0);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const enh = isEnh(ctx, self);
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const enhP = char.enhanced?.skills.skill?.params;
      const mainMult = svp(enh ? enhP : char.skills.skill?.params, l, 0);
      const adjMult = enh ? svp(enhP, l, 1) : sv(char, 'skill', l, 2);
      ctx.attack(self, main, atkHit(el, 'skill', mainMult, char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', adjMult, 0), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      // Detonate DoTs. Base: main at 60%–75%. Enhanced: main at 75%, and every adjacent target at 50%.
      if (ctx.alive(main)) detonateDots(ctx, main, enh ? svp(enhP, l, 2) : sv(char, 'skill', l, 1));
      if (enh) {
        for (const a of adj) {
          if (ctx.alive(a)) detonateDots(ctx, a, svp(enhP, l, 3));
        }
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
      const l = lv(ctx, self, 'ult');
      const enh = isEnh(ctx, self);
      const enemies = ctx.enemiesOf(self);
      const dmg = svp(enh ? char.enhanced?.skills.ult?.params : char.skills.ult?.params, l, 0);
      ctx.attack(self, enemies, atkHit(el, 'ult', dmg, char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      for (const t of enemies) if (ctx.alive(t)) applyShock(ctx, self, t);
      // Base 折磨 (A2): detonate all DoTs at 80%–100%. Enhanced: all DoT types explode at 120%.
      const ratio = enh ? svp(char.enhanced?.skills.ult?.params, l, 1) : sv(char, 'ult', l, 4);
      for (const t of enemies) if (ctx.alive(t)) detonateDots(ctx, t, ratio);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '溫柔亦同殘酷',
    energy: 10,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'talent');
      const enh = isEnh(ctx, self);
      const mult = svp(enh ? char.enhanced?.skills.talent?.params : char.skills.talent?.params, l, 0);
      ctx.attack(self, target, atkHit(el, 'fua', mult, 10), 'fua', '溫柔亦同殘酷');
      if (ctx.alive(target)) {
        applyShock(ctx, self, target);
        if (enh) {
          // 加強 A6 荊棘：the follow-up detonates all DoTs on the target at 80%.
          if (ctx.alive(target)) detonateDots(ctx, target, 0.8);
        } else if (eid(ctx, self) >= 1) {
          // Base E1 無窮動！無窮: the follow-up's target takes +30% DoT for 2 turns.
          tryDebuff(ctx, self, target, { id: 'kafka:e1', name: '無窮動', kind: 'debuff', stats: { DOT_VULN: 0.3 }, turns: 2 }, 1.0);
        }
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.5, 20), 'technique', char.skills.technique?.name);
      for (const t of enemies) if (ctx.alive(t)) applyShock(ctx, self, t);
    },
  };

  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua']);
  return {
    id,
    name: char.name,
    createState: (): State => ({ fuaKey: -1, pendingShock: -1, fuaCharges: 2 }),
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const enh = isEnh(ctx, self);
      // Talent 溫柔亦同殘酷.
      if (event.type === 'afterAttack' && event.unit !== self && ctx.def(event.unit).side === 'ally' && ctx.alive(self)) {
        if (enh) {
          // 加強：any ally attack triggers the follow-up on the main target, up to 2 charges.
          if (ATTACK_KINDS.has(event.kind) && state.fuaCharges > 0) {
            const target = event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t));
            if (target !== undefined) {
              state.fuaCharges -= 1;
              ctx.queueFua(self, 'fua', [target]);
            }
          }
        } else if (event.kind === 'basic') {
          // Base: after another ally's Basic ATK, follow up once per turn (same Shock as the ultimate).
          const target = event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t));
          if (target !== undefined) {
            const key = ctx.unit(self).turns;
            if (state.fuaKey !== key) {
              state.fuaKey = key;
              ctx.queueFua(self, 'fua', [target]);
            }
          }
        }
      }
      if (enh) {
        // 加強 E1: any Kafka attack has a 100% base chance to apply +30% DoT taken for 2 turns.
        if (event.type === 'afterAttack' && event.unit === self && ATTACK_KINDS.has(event.kind) && eid(ctx, self) >= 1 && ctx.alive(self)) {
          for (const t of event.targets) {
            if (ctx.alive(t) && ctx.isEnemy(t)) tryDebuff(ctx, self, t, { id: 'kafka:e1', name: '無窮動', kind: 'debuff', stats: { DOT_VULN: 0.3 }, turns: 2 }, 1.0);
          }
        }
        // 加強 A6: the ultimate restores 1 follow-up charge; the turn end restores 1 (max 2).
        if (event.type === 'ult' && event.unit === self) state.fuaCharges = Math.min(2, state.fuaCharges + 1);
        if (event.type === 'turnEnd' && event.unit === self) state.fuaCharges = Math.min(2, state.fuaCharges + 1);
        // 加強 E2: the team DoT aura is handled in teamAuraModules (33%).
      }
      // Bonus ability 掠奪: when a shocked enemy is defeated, Kafka regenerates 5 Energy.
      // The shield/statuses are cleared on death before unitDown fires, so remember the shocked target at beforeHit.
      if (event.type === 'beforeHit' && ctx.isEnemy(event.target) && ctx.alive(event.target) && isShocked(ctx, event.target)) {
        state.pendingShock = event.target;
      }
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && state.pendingShock === event.unit) {
        ctx.restoreEnergy(self, 5, '行跡·掠奪');
      }
      if (event.type === 'afterHit') {
        state.pendingShock = -1;
        // E4 把宣敘呈獻給: when Kafka's Shock deals damage, regain 2 Energy.
        if (eid(ctx, self) >= 4 && event.kind === 'dot' && event.source === self && ctx.status(event.target, 'kafka:shock')) {
          ctx.gainEnergy(self, 2, '星魂4·把宣敘呈獻給');
        }
      }
    },
  };
}

/** The Lightning-Lord (神君) summon. Not targetable, never takes damage; acts on its own turn. */
export function lightningLordDef(masterIndex: number, level: number, jyChar: CharacterData): UnitDef {
  const llKit: Kit = {
    id: JY_TALENT_LL_ID,
    name: '神君',
    createState: (): LLState => ({ hits: 3 }),
    stats: (ctx, self) => {
      const llState = modState<LLState>(ctx, self, JY_TALENT_LL_ID);
      // 60 base SPD, +10 SPD for every hit above the initial 3 (after acting it resets to 60).
      return { SPD_C: 60 + 10 * Math.max(0, llState.hits - 3) };
    },
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '斬勘神形·神君',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const master = ctx.def(self).master!;
          const llState = modState<LLState>(ctx, self, JY_TALENT_LL_ID);
          const g = eid(ctx, master);
          const lvl = Math.min(15, skLevel(ctx, master, jyChar, 'talent') + (g >= 5 ? 2 : 0));
          const perHit = sv(jyChar, 'talent', lvl, 1);
          const e1Extra = g >= 1 ? sv(jyChar, 'talent', lvl, 4) : 0;
          const splash = 0.25 + e1Extra;
          const hits = llState.hits;
          const critBonus = hits >= 6 ? 0.25 : 0; // bonus ability 破陣
          const vulnTargets = new Set<number>();
          for (let h = 0; h < hits; h++) {
            const main = randomFoe(ctx, master);
            if (main < 0) break;
            const adj = adjacentFoes(ctx, master, main);
            ctx.attack(master, main, atkHit('Lightning', 'fua', perHit, 5, { critDmg: critBonus }), 'fua', '神君');
            for (const a of adj) {
              if (ctx.alive(a)) ctx.attack(master, a, atkHit('Lightning', 'fua', perHit * splash, 0, { critDmg: critBonus }), 'fua', '神君·相鄰');
            }
            if (g >= 4) ctx.gainEnergy(master, 2, '景元星魂4·刃卷橫雲');
            if (g >= 6) {
              for (const t of [main, ...adj]) {
                if (ctx.alive(t)) {
                  ctx.apply(t, { id: 'jy:vuln', name: '易傷', kind: 'debuff', stats: { VULN: 0.12 }, turns: 'turnEnd', maxStacks: 3, refresh: false }, master);
                  vulnTargets.add(t);
                }
              }
            }
          }
          if (g >= 6) {
            for (const t of ctx.enemiesOf(master)) ctx.removeStatus(t, 'jy:vuln');
            if (vulnTargets.size) ctx.note('易傷效果於神君本次攻擊結束後移除');
          }
          // After acting: hits and SPD return to their initial values.
          llState.hits = 3;
          ctx.touch(self);
          // 奇緣星魂: after acting, the Lightning-Lord is empowered again.
          if (hasExtraEidolon(ctx, master)) ctx.apply(master, { id: 'jy:empowered', name: '奇緣·萬鈞入盞', kind: 'buff', stats: { DMG_P: 2.4 }, turns: 4 }, master);
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `jingyuan-ll:${masterIndex}`,
    name: '神君',
    side: 'ally',
    order: 100 + masterIndex,
    element: 'Lightning',
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 0 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    master: masterIndex,
    kit: llKit,
  };
}

// =================================================================================================
// Sparkle (1306) — Harmony: SP cap +2, skill CD buff + 50% advance, SP-spend team DMG stacks, 謎詭
// =================================================================================================
export function sparkleKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    /** 加強：溢出的戰技點記錄（上限 10，回合結束補回）。 */
    overflow: number;
    /** 加強 A4：下一次施放戰技不消耗戰技點。 */
    freeSkill: boolean;
    /** 加強 A4：當前回合我方累計消耗的戰技點。 */
    turnSpent: number;
    /** 未加強 A4 人造花：已度過目標的一個回合，將在下一次 turnStart 移除戰技暴傷 buff。 */
    skillDone: Record<string, boolean>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  // Base talent params: #2 (variant 1) = DMG boost per stack. Enhanced talent table: column 0 = enemy VULN per stack.
  const talentPer = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 1);
  const enhTalentPer = (ctx: Ctx, self: number): number => svp(char.enhanced?.skills.talent?.params, lv(ctx, self, 'talent'), 0);
  // Base ult param #3 (variant 2) = extra per cipher stack. Enhanced ult table: column 0 = extra per cipher stack.
  const cipherExtra = (ctx: Ctx, self: number): number => (isEnh(ctx, self) ? svp(char.enhanced?.skills.ult?.params, lv(ctx, self, 'ult'), 0) : sv(char, 'ult', lv(ctx, self, 'ult'), 2));
  const talentStats = (ctx: Ctx, self: number, hasCipher: boolean): Stats => ({
    DMG_P: talentPer(ctx, self) + (hasCipher ? cipherExtra(ctx, self) : 0),
    ...(eid(ctx, self) >= 2 ? { DEF_PEN: 0.08 } : {}),
  });
  /** One talent stack per skill point spent (max 3, 2 turns); cipher holders get extra DMG per stack. */
  const addTalentStack = (ctx: Ctx, self: number): void => {
    for (const ally of ctx.alliesOf(self)) {
      const hasCipher = ctx.status(ally, 'sparkle:cipher') !== undefined;
      ctx.apply(ally, { id: 'sparkle:talent', name: '敘述性詭計', kind: 'buff', stats: talentStats(ctx, self, hasCipher), maxStacks: 3, turns: 2 }, self);
    }
  };
  /** Keep each ally's talent stack stats in step with whether they currently hold 謎詭. */
  const syncTalentStats = (ctx: Ctx, self: number): void => {
    for (const ally of ctx.alliesOf(self)) {
      const inst = ctx.status(ally, 'sparkle:talent');
      if (!inst) continue;
      inst.stats = talentStats(ctx, self, ctx.status(ally, 'sparkle:cipher') !== undefined);
      ctx.touch(ally);
    }
  };
  const skillBuffValue = (ctx: Ctx, self: number): number => {
    const l = lv(ctx, self, 'skill');
    const cd = ctx.stats(self).CD ?? 0;
    const p = isEnh(ctx, self) ? char.enhanced?.skills.skill?.params : char.skills.skill?.params;
    return svp(p, l, 0) * cd + svp(p, l, 1) + (eid(ctx, self) >= 6 ? 0.3 * cd : 0);
  };
  const skillBuffSpec = (ctx: Ctx, self: number): StatusSpec => {
    const enh = isEnh(ctx, self);
    return {
      id: 'sparkle:skill',
      name: '夢遊魚',
      kind: 'buff',
      stats: { CD: skillBuffValue(ctx, self) },
      turns: enh ? 2 : 1,
      // Base A4 人造花: the CD buff lasts until the start of the target's next turn (after it
      // has taken one turn); kit-managed so it survives the target's turn-end tick.
      ...(enh ? {} : { manualTurns: true, durationLabel: '至下回合開始' }),
    };
  };
  const applySkillBuff = (ctx: Ctx, self: number, target: number): void => {
    const enh = isEnh(ctx, self);
    const state = modState<State>(ctx, self, id);
    const spec = skillBuffSpec(ctx, self);
    ctx.apply(target, spec, self);
    if (!enh) state.skillDone[String(target)] = false;
    // 50% action advance; not when Sparkle targets herself.
    if (target !== self) ctx.advance(target, 0.5);
    // E6: the skill's CD buff also applies to every ally holding 謎詭.
    if (eid(ctx, self) >= 6) {
      for (const ally of ctx.alliesOf(self)) {
        if (ally !== target && ctx.status(ally, 'sparkle:cipher')) {
          ctx.apply(ally, spec, self);
          if (!enh) state.skillDone[String(ally)] = false;
        }
      }
    }
  };
  /** 加強 E1: at battle start or when casting the skill, Sparkle gains +15% SPD for 2 turns. */
  const applyE1Speed = (ctx: Ctx, self: number): void => {
    if (eid(ctx, self) >= 1) ctx.apply(self, { id: 'sparkle:e1', name: '懸置懷疑', kind: 'buff', stats: { SPD_P: 0.15 }, turns: 2 }, self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    // 行跡·歲時記: Basic ATK regenerates 10 extra Energy.
    energy: (char.skills.basic?.energy ?? 20) + 10,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const mult = svp(isEnh(ctx, self) ? char.enhanced?.skills.basic?.params : char.skills.basic?.params, lv(ctx, self, 'basic'), 0);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      applySkillBuff(ctx, self, targets[0] ?? self);
    },
  };
  /** Enhanced-mode skill: the Skill Point is paid inside `use` so 加強 A4 can waive it. */
  const skillEnh: Ability = {
    id: 'skillEnh',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      if (state.freeSkill) {
        state.freeSkill = false;
        ctx.note('行跡·人造花（加強）：本次戰技不消耗戰技點');
      } else {
        ctx.changeSp(-1, self);
      }
      applySkillBuff(ctx, self, targets[0] ?? self);
      applyE1Speed(ctx, self);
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
      const enh = isEnh(ctx, self);
      const state = modState<State>(ctx, self, id);
      const e4 = eid(ctx, self) >= 4;
      if (enh) {
        // 加強：restore 6 (+1 E4) SP; overflow above the cap is recorded (max 10) and refilled at turn ends.
        const restore = 6 + (e4 ? 1 : 0);
        const cap = ctx.rules.maxSp + 2 + (e4 ? 1 : 0);
        const room = Math.max(0, cap - ctx.st.sp);
        const overflow = Math.max(0, restore - room);
        state.overflow = Math.min(10, state.overflow + overflow);
        ctx.changeSp(restore, self);
        if (overflow > 0) ctx.note(`戰技點溢出記錄：${state.overflow}/10`);
      } else {
        // 4 Skill Points (+1 with E4), capped by the raised SP cap.
        ctx.changeSp(sv(char, 'ult', l, 1) + (e4 ? 1 : 0), self);
      }
      const turns = enh ? 3 : sv(char, 'ult', l, 3) + (eid(ctx, self) >= 1 ? 1 : 0);
      const cipherStats: Stats | undefined = eid(ctx, self) >= 1 ? { ATK_P: 0.4 } : undefined;
      for (const ally of ctx.teamTargetsOf(self)) {
        ctx.apply(ally, { id: 'sparkle:cipher', name: '謎詭', kind: 'buff', stats: cipherStats, turns }, self);
      }
      if (!enh) syncTalentStats(ctx, self);
      // E6: if any ally carries the skill's CD buff, spread it to all cipher holders.
      if (eid(ctx, self) >= 6) {
        const holder = ctx.teamTargetsOf(self).find((a) => ctx.status(a, 'sparkle:skill') !== undefined);
        if (holder !== undefined) {
          const spec = skillBuffSpec(ctx, self);
          for (const ally of ctx.teamTargetsOf(self)) {
            if (ally !== holder && ctx.status(ally, 'sparkle:cipher')) {
              ctx.apply(ally, spec, self);
              if (!enh) state.skillDone[String(ally)] = false;
            }
          }
        }
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 迷誤: entering battle restores 3 Skill Points (+20 Energy in enhanced mode).
      ctx.changeSp(3);
      if (isEnh(ctx, self)) ctx.restoreEnergy(self, 20, '秘技·迷誤（加強）');
      ctx.note('迷誤：進入戰鬥時恢復 3 個戰技點');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ overflow: 0, freeSkill: false, turnSpent: 0, skillDone: {} }),
    abilities: { basic, skill, skillEnh, ult, technique },
    // 天賦: while Sparkle is on the field, SP cap +2 (+1 with E4).
    maxSp: (ctx, self) => (ctx.alive(self) ? 2 + (eid(ctx, self) >= 4 ? 1 : 0) : 0),
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.alliesOf(self);
      const enh = isEnh(ctx, self);
      const state = modState<State>(ctx, self, id);
      const canSkill = ctx.st.sp >= 1 || (enh && state.freeSkill);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (canSkill) out.push(...allies.map((t) => ({ ability: enh ? 'skillEnh' : 'skill', targets: [t] })));
      return out;
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const enh = isEnh(ctx, self);
      const state = modState<State>(ctx, self, id);
      const canSkill = ctx.st.sp >= 1 || (enh && state.freeSkill);
      if (canSkill) {
        const allies = ctx.alliesOf(self).filter((a) => a !== self);
        let best = allies[0];
        if (allies.length > 0) {
          for (const a of allies) if ((ctx.stats(a).ATK ?? 0) > (ctx.stats(best).ATK ?? 0)) best = a;
        } else {
          best = self;
        }
        return { ability: enh ? 'skillEnh' : 'skill', targets: [best] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const enh = isEnh(ctx, self);
      if (enh && event.type === 'battleStart') {
        // 加強 E1: at battle start Sparkle gains +15% SPD for 2 turns.
        applyE1Speed(ctx, self);
        return;
      }
      if (enh && event.type === 'turnStart') {
        // A4: SP spent is counted per character turn.
        state.turnSpent = 0;
      }
      if (enh && event.type === 'turnEnd') {
        // Overflow Skill Points are refilled at the end of each ally's turn, up to the cap.
        if (ctx.def(event.unit).side === 'ally' && state.overflow > 0 && ctx.alive(self)) {
          const cap = ctx.rules.maxSp + 2 + (eid(ctx, self) >= 4 ? 1 : 0);
          const need = Math.max(0, cap - ctx.st.sp);
          const use = Math.min(state.overflow, need);
          if (use > 0) {
            state.overflow -= use;
            ctx.changeSp(use, self);
            ctx.note(`記錄的戰技點補回 +${use}（剩 ${state.overflow}/10）`);
          }
        }
      }
      if (!enh) {
        // A4 人造花 (base): the Skill's CD buff survives the target's first turn end and is
        // removed at the start of the target's next turn (extra turns do not consume it).
        if (event.type === 'turnEnd' && !event.extra) {
          const key = String(event.unit);
          if (state.skillDone[key] !== true && ctx.status(event.unit, 'sparkle:skill') !== undefined) state.skillDone[key] = true;
        }
        if (event.type === 'turnStart' && !event.extra) {
          const key = String(event.unit);
          if (state.skillDone[key] === true && ctx.status(event.unit, 'sparkle:skill') !== undefined) {
            ctx.removeStatus(event.unit, 'sparkle:skill');
            delete state.skillDone[key];
          }
        }
      }
      if (!ctx.alive(self)) return;
      // Every skill point spent by the team triggers Sparkle's talent.
      if (event.type === 'sp' && event.delta < 0) {
        if (enh) {
          const per = enhTalentPer(ctx, self);
          const extra = cipherExtra(ctx, self);
          const e2 = eid(ctx, self) >= 2 ? { DEF_P: -0.1 } : {};
          const spender = event.unit !== undefined ? event.unit : -1;
          const spenderHasCipher = spender >= 0 && ctx.status(spender, 'sparkle:cipher') !== undefined;
          for (let k = 0; k < -event.delta; k++) {
            for (const enemy of ctx.enemiesOf(self)) {
              // 加強天賦：每層【幻相】使敵方全體受到的傷害提高 4%（E2：每層再降 10% 防禦）。
              ctx.apply(enemy, { id: 'sparkle:phantom', name: '幻相', kind: 'debuff', stats: { VULN: per, ...e2 }, maxStacks: 3, turns: 2 }, self);
              // 謎詭：持有者消耗戰技點觸發時，每層再額外提高 6%。
              if (spenderHasCipher) {
                ctx.apply(enemy, { id: 'sparkle:phantomPlus', name: '幻相·謎詭', kind: 'debuff', stats: { VULN: extra }, maxStacks: 3, turns: 2 }, self);
              }
            }
          }
          // A2 歲時記（加強）：持有戰技暴傷加成的角色消耗戰技點時，每點使花火恢復 1 點能量。
          if (spender >= 0 && ctx.status(spender, 'sparkle:skill') !== undefined) ctx.gainEnergy(self, -event.delta, '行跡·歲時記（加強）');
          // A4 人造花（加強）：同一回合我方累計消耗 ≥3 戰技點 → 下次戰技免費。
          state.turnSpent += -event.delta;
          if (state.turnSpent >= 3) state.freeSkill = true;
          return;
        }
        for (let k = 0; k < -event.delta; k++) addTalentStack(ctx, self);
      }
      if (!enh && (event.type === 'beforeAttack' || event.type === 'turnStart' || event.type === 'ult')) syncTalentStats(ctx, self);
    },
  };
}

// =================================================================================================
// Ruan Mei (1303) — Harmony: break efficiency, team auras, break damage, 殘梅綻 break extension
// =================================================================================================
export function ruanmeiKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    /** Remaining Ruan Mei turns of 弦外音 (skill buff). */
    strings: number;
    /** Remaining Ruan Mei turns of the ultimate's field. */
    field: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  /** Break damage equal to `ratio` × Ruan Mei's own (element) break damage, including her Break Effect. */
  const breakDamage = (ctx: Ctx, self: number, target: number, element: Element, ratio: number): void => {
    const enemy = ctx.def(target).enemy;
    if (!enemy) return;
    const base =
      ctx.rules.breakBase(ctx.def(self).level) *
      (ctx.rules.breakElementScaling[element] ?? 1) *
      (0.5 + enemy.maxToughness / 120) *
      (1 + (ctx.stats(self).BE ?? 0)) *
      ratio;
    ctx.hit(self, target, { kind: 'break', element, baseOverride: base, boost: 'none', name: '分型的螺旋' });
  };
  /** Push 弦外音 (skill aura) and 結界 (ult aura) onto every ally, or take them away. */
  const refresh = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const sl = lv(ctx, self, 'skill');
    const ul = lv(ctx, self, 'ult');
    const be = ctx.stats(self).BE ?? 0;
    let boost = sv(char, 'skill', sl, 0);
    // 行跡·落燭照水燃: BE above 120% adds 6% per extra 10%, up to 36%.
    if (be > 1.2 + 1e-9) boost += Math.min(0.36, Math.floor((be - 1.2 + 1e-9) / 0.1 + 1e-9) * 0.06);
    const e1 = eid(ctx, self) >= 1;
    for (const ally of ctx.teamTargetsOf(self)) {
      const aura = ctx.status(ally, 'rm:aura');
      if (state.strings > 0) {
        const stats: Stats = { DMG_P: boost, BREAK_EFF: sv(char, 'skill', sl, 1) };
        if (aura) {
          aura.stats = stats;
          aura.remaining = state.strings;
          aura.manualTurns = true;
          ctx.touch(ally);
        } else ctx.apply(ally, { id: 'rm:aura', name: '弦外音', kind: 'buff', stats, turns: state.strings, manualTurns: true }, self);
      } else if (aura) ctx.removeStatus(ally, 'rm:aura');
      const field = ctx.status(ally, 'rm:field');
      if (state.field > 0) {
        const stats: Stats = { RES_PEN: sv(char, 'ult', ul, 0), ...(e1 ? { DEF_PEN: 0.2 } : {}) };
        if (field) {
          field.stats = stats;
          field.remaining = state.field;
          field.manualTurns = true;
          ctx.touch(ally);
        } else ctx.apply(ally, { id: 'rm:field', name: '結界', kind: 'buff', stats, turns: state.field, manualTurns: true }, self);
      } else if (field) ctx.removeStatus(ally, 'rm:field');
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      state.strings = sv(char, 'skill', lv(ctx, self, 'skill'), 2);
      refresh(ctx, self);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      state.field = sv(char, 'ult', lv(ctx, self, 'ult'), 1) + (eid(ctx, self) >= 6 ? 1 : 0);
      refresh(ctx, self);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 拭琴撫羅袂: battle starts with one free skill cast (no Skill Point spent).
      const state = modState<State>(ctx, self, id);
      state.strings = sv(char, 'skill', lv(ctx, self, 'skill'), 2);
      refresh(ctx, self);
      ctx.note('拭琴撫羅袂：戰鬥開始時自動施放 1 次戰技（不消耗戰技點）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ strings: 0, field: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const state = modState<State>(ctx, self, id);
      if (state.strings <= 1 && ctx.st.sp >= 1) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      if (!ctx.alive(self)) return;
      const state = modState<State>(ctx, self, id);
      if (event.type === 'turnStart' && !event.extra && event.unit === self) {
        // Both effects tick down at the start of Ruan Mei's own natural turns.
        if (state.strings > 0) state.strings -= 1;
        if (state.field > 0) state.field -= 1;
        refresh(ctx, self);
        // 行跡·日消遐思長: 5 Energy at the start of her turn.
        ctx.restoreEnergy(self, 5, '行跡·日消遐思長');
      }
      if (event.type === 'unitDown' && event.unit === self) {
        for (let i = 0; i < ctx.count(); i++) {
          ctx.removeStatus(i, 'rm:aura');
          ctx.removeStatus(i, 'rm:field');
        }
      }
      if (event.type === 'memospriteSummon' && (state.strings > 0 || state.field > 0)) refresh(ctx, self);
      // Talent: whenever any ally breaks an enemy's weakness, Ruan Mei deals Ice break damage.
      if (event.type === 'break' && ctx.isEnemy(event.target) && ctx.def(event.source).side === 'ally') {
        const l = lv(ctx, self, 'talent');
        const ratio = sv(char, 'talent', l, 1) + (eid(ctx, self) >= 6 ? 2 : 0);
        breakDamage(ctx, self, event.target, el, ratio);
        // E4: +100% Break Effect for 3 turns after a weakness break.
        if (eid(ctx, self) >= 4 && ctx.alive(self)) {
          ctx.apply(self, { id: 'rm:e4', name: '尋神銅鏡前', kind: 'buff', stats: { BE: 1 }, turns: 3 }, self);
          refresh(ctx, self);
        }
      }
      // While the field is active, allies' attacks mark hit enemies with 殘梅綻.
      if (event.type === 'afterAttack' && state.field > 0 && ctx.def(event.unit).side === 'ally' && (event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult' || event.kind === 'fua')) {
        for (const t of event.targets) {
          if (ctx.alive(t) && ctx.isEnemy(t) && ctx.unit(t).broken && !ctx.status(t, 'rm:bloom')) {
            ctx.apply(t, { id: 'rm:bloom', name: '殘梅綻', kind: 'debuff', durationLabel: '直至擊破恢復' }, self);
          }
        }
      }
    },
    onBreakRecover: (ctx, self, target) => {
      if (!ctx.alive(self)) return false;
      const state = modState<State>(ctx, self, id);
      if (state.field <= 0 || !ctx.status(target, 'rm:bloom')) return false;
      ctx.removeStatus(target, 'rm:bloom');
      const l = lv(ctx, self, 'ult');
      const be = ctx.stats(self).BE ?? 0;
      // Delay = 20% of Ruan Mei's Break Effect + 10% of the target's action bar.
      const delay = sv(char, 'ult', l, 2) * be + sv(char, 'ult', l, 3);
      ctx.delay(target, delay);
      breakDamage(ctx, self, target, el, sv(char, 'ult', l, 4));
      ctx.note(`殘梅綻觸發：${ctx.def(target).name} 的弱點擊破狀態延長，行動延後 ${(delay * 100).toFixed(1)}%`, { data: { delay } });
      return true;
    },
  };
}

// =================================================================================================
// Robin (1309) — Harmony: Concerto (team ATK, extra damage per ally attack, ally advance, countdown)
// =================================================================================================
export const ROBIN_COUNTDOWN_ID = 'robin-countdown';

export interface RobinState {
  concerto: boolean;
  /** Remaining Robin turns of 翎之詠嘆調 (skill buff). */
  skillLeft: number;
  /** E6: bonus trigger uses spent in the current Concerto. */
  e6Used: number;
  /** 秘技 field was used (each wave start restores 5 Energy). */
  tech: boolean;
}

/** Exit Concerto: strip Concerto statuses and let Robin return to the action order. */
export function robinExitConcerto(ctx: Ctx, robin: number): void {
  const state = modState<RobinState>(ctx, robin, 'char:1309');
  state.concerto = false;
  ctx.removeStatus(robin, 'robin:concerto');
  for (let i = 0; i < ctx.count(); i++) {
    ctx.removeStatus(i, 'robin:concertoAtk');
    ctx.removeStatus(i, 'robin:concertoRes');
  }
  if (ctx.alive(robin)) {
    const u = ctx.unit(robin);
    const spd = ctx.stats(robin).SPD ?? 0;
    u.spd = spd;
    u.av = spd > 0 ? ctx.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
    u.resumeAv = undefined;
    u.scheduledExtraAv = undefined;
  }
  ctx.note('知更鳥退出【協奏】狀態');
}

export function robinKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, ult: 2 }, { basic: 1, talent: 2 });

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit('Physical', 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const state = modState<RobinState>(ctx, self, id);
      const l = lv(ctx, self, 'skill');
      state.skillLeft = sv(char, 'skill', l, 1);
      const stats: Stats = { DMG_P: sv(char, 'skill', l, 0) };
      // 持續 3 回合，知更鳥每回合開始時持續回合數減1：由知更鳥自己的回合管理，UI 顯示剩餘回合。
      for (const ally of ctx.teamTargetsOf(self)) {
        ctx.apply(ally, { id: 'robin:skill', name: '翎之詠嘆調', kind: 'buff', stats, turns: state.skillLeft, manualTurns: true }, self);
      }
      // 行跡·模進樂段: 5 extra Energy when the skill is used.
      ctx.gainEnergy(self, 5, '行跡·模進樂段');
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const state = modState<RobinState>(ctx, self, id);
      if (state.concerto) return; // already in Concerto: cannot act or re-enter until the countdown ends
      const l = lv(ctx, self, 'ult');
      state.concerto = true;
      state.e6Used = 0;
      ctx.apply(self, { id: 'robin:concerto', name: '協奏', kind: 'buff', durationLabel: '協奏期間' }, self);
      const robinAtk = ctx.stats(self).ATK ?? 0;
      const atkBuff = robinAtk * sv(char, 'ult', l, 0) + sv(char, 'ult', l, 2);
      const e1 = eid(ctx, self) >= 1;
      const e2 = eid(ctx, self) >= 2;
      const e4 = eid(ctx, self) >= 4;
      for (const ally of ctx.teamTargetsOf(self)) {
        const stats: Stats = { ATK_C: atkBuff, ...(e1 ? { RES_PEN: 0.24 } : {}), ...(e2 ? { SPD_P: 0.16 } : {}) };
        ctx.apply(ally, { id: 'robin:concertoAtk', name: '協奏·激昂', kind: 'buff', stats, durationLabel: '協奏期間' }, self);
        if (e4) {
          // E4: cleanse control effects and +50% Effect RES while in Concerto.
          for (const s of [...ctx.unit(ally).statuses]) if (s.control !== undefined) ctx.removeStatus(ally, s.id);
          ctx.apply(ally, { id: 'robin:concertoRes', name: '協奏·效果抵抗', kind: 'buff', stats: { RES: 0.5 }, durationLabel: '協奏期間' }, self);
        }
      }
      // Every ally except Robin takes their turn immediately.
      for (const ally of ctx.teamTargetsOf(self)) if (ally !== self) ctx.advance(ally, 1);
      // Robin leaves the action order and cannot take turns / extra turns until the countdown ends.
      const ru = ctx.unit(self);
      ru.av = Number.POSITIVE_INFINITY;
      ru.extraNext = false;
      ru.resumeAv = undefined;
      ru.scheduledExtraAv = undefined;
      ru.nextAdvance = 0;
      const cd = summonOf(ctx, self);
      if (cd >= 0) {
        const cdState = modState<{ active: boolean }>(ctx, cd, ROBIN_COUNTDOWN_ID);
        cdState.active = true;
        ctx.touch(cd);
        ctx.unit(cd).av = ctx.rules.cycleAv / sv(char, 'ult', l, 1);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Field: each wave start (including this battle) restores 5 Energy.
      const state = modState<RobinState>(ctx, self, id);
      state.tech = true;
      ctx.gainEnergy(self, 5, '秘技·領域');
      ctx.note('領域：每個波次開始時知更鳥恢復 5 點能量');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): RobinState => ({ concerto: false, skillLeft: 0, e6Used: 0, tech: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => (modState<RobinState>(ctx, self, id).concerto ? [] : [{ ability: 'ult', targets: [] }]),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const state = modState<RobinState>(ctx, self, id);
      if (state.skillLeft <= 0 && ctx.st.sp >= 1) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    cannotAct: (ctx, self) => modState<RobinState>(ctx, self, id).concerto,
    immune: (ctx, self, spec) => spec.kind === 'control' && ctx.status(self, 'robin:concerto') !== undefined,
    on: (event, ctx, self) => {
      const state = modState<RobinState>(ctx, self, id);
      if (event.type === 'battleStart') {
        // 行跡·華彩花腔: 25% action advance at battle start.
        ctx.advance(self, 0.25);
      }
      if (event.type === 'waveStart' && state.tech && ctx.alive(self)) {
        ctx.gainEnergy(self, 5, '秘技·領域');
      }
      if (event.type === 'turnStart' && !event.extra && event.unit === self && ctx.alive(self)) {
        // 翎之詠嘆調 duration ticks at the start of Robin's natural turns.
        if (state.skillLeft > 0) {
          state.skillLeft -= 1;
          for (let i = 0; i < ctx.count(); i++) {
            if (state.skillLeft <= 0) ctx.removeStatus(i, 'robin:skill');
            else setManualRemaining(ctx, i, 'robin:skill', state.skillLeft);
          }
        }
      }
      if (event.type === 'memospriteSummon' && ctx.alive(self)) {
        // Memosprites summoned after the buff was applied inherit active team-wide effects.
        if (state.skillLeft > 0) {
          const l = lv(ctx, self, 'skill');
          ctx.apply(event.unit, { id: 'robin:skill', name: '翎之詠嘆調', kind: 'buff', stats: { DMG_P: sv(char, 'skill', l, 0) }, turns: state.skillLeft, manualTurns: true }, self);
        }
        if (state.concerto) {
          const l = lv(ctx, self, 'ult');
          const robinAtk = ctx.stats(self).ATK ?? 0;
          const atkBuff = robinAtk * sv(char, 'ult', l, 0) + sv(char, 'ult', l, 2);
          const e1 = eid(ctx, self) >= 1;
          const e2 = eid(ctx, self) >= 2;
          const e4 = eid(ctx, self) >= 4;
          const stats: Stats = { ATK_C: atkBuff, ...(e1 ? { RES_PEN: 0.24 } : {}), ...(e2 ? { SPD_P: 0.16 } : {}) };
          ctx.apply(event.unit, { id: 'robin:concertoAtk', name: '協奏·激昂', kind: 'buff', stats, durationLabel: '協奏期間' }, self);
          if (e4) ctx.apply(event.unit, { id: 'robin:concertoRes', name: '協奏·效果抵抗', kind: 'buff', stats: { RES: 0.5 }, durationLabel: '協奏期間' }, self);
        }
      }
      if (event.type === 'unitDown' && event.unit === self) {
        const cd = summonOf(ctx, self);
        if (cd >= 0) {
          const cdState = modState<{ active: boolean }>(ctx, cd, ROBIN_COUNTDOWN_ID);
          cdState.active = false;
          ctx.touch(cd);
          ctx.unit(cd).av = Number.POSITIVE_INFINITY;
        }
        robinExitConcerto(ctx, self);
      }
      if (event.type === 'afterAttack' && ctx.alive(self) && ctx.def(event.unit).side === 'ally' && event.kind !== 'technique') {
        const hasEnemy = event.targets.some((t) => ctx.isEnemy(t));
        if (hasEnemy) {
          // Talent: 2 Energy whenever an ally attacks an enemy (+1 with E2).
          ctx.gainEnergy(self, 2 + (eid(ctx, self) >= 2 ? 1 : 0), '天賦·調性合頌');
        }
        // Concerto: Robin deals one instance of Physical additional damage to every enemy attacked.
        if (state.concerto && event.unit !== self) {
          const l = lv(ctx, self, 'ult');
          const e6 = eid(ctx, self) >= 6;
          for (const t of event.targets) {
            if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
            let bonus = 0;
            if (e6 && state.e6Used < 8) {
              bonus = 4.5;
              state.e6Used += 1;
            }
            ctx.hit(self, t, {
              element: 'Physical',
              kind: 'additional',
              scaling: { ATK: sv(char, 'ult', l, 3) },
              forcedCrit: true,
              critOverride: true,
              critRate: sv(char, 'ult', l, 4),
              critDmg: sv(char, 'ult', l, 5) + bonus,
              name: '協奏·附加傷害',
            });
          }
        }
      }
    },
  };
}

/** The Concerto countdown: fixed 90 SPD while active, 0 SPD otherwise so it never gets a natural turn. */
export function robinCountdownDef(masterIndex: number, level: number, robinChar: CharacterData): UnitDef {
  interface CountdownState {
    active: boolean;
  }
  const kit: Kit = {
    id: ROBIN_COUNTDOWN_ID,
    name: '協奏倒數',
    createState: (): CountdownState => ({ active: false }),
    stats: (ctx, self) => {
      const st = modState<CountdownState>(ctx, self, ROBIN_COUNTDOWN_ID);
      // Base SPD is 90: active → 90; inactive → 0 (action value ∞).
      return { SPD_C: st.active ? 0 : -90 };
    },
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '協奏結束',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const master = ctx.def(self).master!;
          const st = modState<CountdownState>(ctx, self, ROBIN_COUNTDOWN_ID);
          st.active = false;
          ctx.touch(self);
          robinExitConcerto(ctx, master);
          // Robin acts immediately after the countdown (100% advance on her restored natural action bar).
          ctx.advance(master, 1);
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `robin-countdown:${masterIndex}`,
    name: '協奏倒數',
    side: 'ally',
    order: 101 + masterIndex,
    element: robinChar.element,
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 90 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    countdown: true,
    master: masterIndex,
    kit,
  };
}

// =================================================================================================
// Clara (1107) — Destruction: counterattacks, counter marks, enhanced counters during ultimate
// =================================================================================================
export function claraKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    /** Remaining enhanced counters in the current ultimate. */
    enhanced: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  /** Talent counter multiplier × 1.3 from 行跡·復仇 (counter damage +30%). */
  const counterMult = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 1) * 1.3;
  const tough = (): number => char.skills.talent?.toughness ?? 10;
  const mark = (ctx: Ctx, self: number, target: number): void => {
    if (ctx.alive(target) && ctx.isEnemy(target)) ctx.apply(target, { id: 'clara:mark', name: '反擊標記', kind: 'debuff', durationLabel: '直到戰技施放' }, self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const enemies = ctx.enemiesOf(self);
      const marked = enemies.filter((t) => ctx.status(t, 'clara:mark') !== undefined);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
      // Marked enemies take an extra instance equal to the skill's multiplier.
      for (const t of marked) {
        if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 1) }, name: '史瓦羅在看著你·反擊標記' });
      }
      // Marks are cleared after the skill (E1 keeps them).
      if (eid(ctx, self) < 1) for (const t of enemies) ctx.removeStatus(t, 'clara:mark');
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
      const state = modState<State>(ctx, self, id);
      // 2 turns: +500% aggro and extra damage reduction (+25% at Lv10).
      ctx.apply(self, { id: 'clara:ult', name: '是約定不是命令', kind: 'buff', stats: { AGGRO: 5, DMG_REDUCTION: sv(char, 'ult', l, 3) }, turns: sv(char, 'ult', l, 2) }, self);
      state.enhanced = sv(char, 'ult', l, 4) + (eid(ctx, self) >= 6 ? 1 : 0);
      if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'clara:e2', name: '緊緊的擁抱', kind: 'buff', stats: { ATK_P: 0.3 }, turns: 2 }, self);
    },
  };
  const counter: Ability = {
    id: 'counter',
    kind: 'fua',
    name: '史瓦羅的反擊',
    sp: 0,
    energy: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined || !ctx.alive(target)) return;
      ctx.attack(self, target, atkHit(el, 'fua', counterMult(ctx, self), tough(), { tags: ['counter'], name: '史瓦羅的反擊' }), 'fua', '史瓦羅的反擊');
    },
  };
  const enhanced: Ability = {
    id: 'enhanced',
    kind: 'fua',
    name: '強化反擊',
    sp: 0,
    energy: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined || !ctx.alive(target)) return;
      const l = lv(ctx, self, 'ult');
      // Enhanced counter multiplier = talent counter + ultimate's increase (320% ATK at Lv10), ×1.3 復仇.
      const mult = (sv(char, 'talent', lv(ctx, self, 'talent'), 1) + sv(char, 'ult', l, 1)) * 1.3;
      const adj = adjacentFoes(ctx, self, target);
      ctx.attack(self, target, atkHit(el, 'fua', mult, tough(), { tags: ['counter'], name: '強化反擊' }), 'fua', '強化反擊');
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'fua', mult * 0.5, 0, { tags: ['counter'], name: '強化反擊·相鄰' }), 'fua', '強化反擊·相鄰');
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Attacks to start the battle; taunt up for 2 turns; 20 Toughness damage to the first enemy.
      ctx.apply(self, { id: 'clara:tech', name: '秘技·最後的擁抱', kind: 'buff', stats: { AGGRO: 3 }, turns: 2 }, self);
      const t = ctx.enemiesOf(self)[0];
      if (t !== undefined) ctx.toughness(self, t, char.skills.technique?.toughness ?? 20, el);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ enhanced: 0 }),
    abilities: { basic, skill, ult, counter, enhanced, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyIncoming: (ctx, _self, mods, source, hit) => {
      // Talent: damage taken from enemy attacks is reduced by 10%.
      if (ctx.isEnemy(source) && (hit.kind === 'basic' || hit.kind === 'skill' || hit.kind === 'ult' || hit.kind === 'fua')) {
        mods.dmgReduction = (mods.dmgReduction ?? 0) + 0.1;
      }
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'turnStart' && event.unit === self) {
        // E4's damage reduction lasts until the start of Clara's next turn.
        ctx.removeStatus(self, 'clara:e4');
      }
      if (event.type !== 'afterAttack' || ctx.def(event.unit).side !== 'enemy' || event.kind === 'technique' || !ctx.alive(self)) return;
      const enemy = event.unit;
      if (!ctx.alive(enemy)) return;
      const hitMe = event.targets.includes(self);
      const hitOther = event.targets.some((t) => t !== self && ctx.def(t).side === 'ally');
      // Enhanced counters only exist while the ultimate is active; unused ones are lost with it.
      const ultOn = ctx.status(self, 'clara:ult') !== undefined;
      if (!ultOn) state.enhanced = 0;
      if (hitMe) {
        // Talent: mark the attacker and counter it.
        mark(ctx, self, enemy);
        ctx.queueFua(self, 'counter', [enemy]);
        // 行跡·家人: 35% fixed chance to cleanse one debuff when attacked.
        if (ctx.random() < 0.35) cleanseOne(ctx, self);
        // E4 家人的溫暖: -30% damage taken until Clara's next turn.
        if (eid(ctx, self) >= 4) ctx.apply(self, { id: 'clara:e4', name: '家人的溫暖', kind: 'buff', stats: { DMG_REDUCTION: 0.3 }, durationLabel: '至下回合開始' }, self);
      } else if (hitOther && eid(ctx, self) >= 6 && ctx.random() < 0.5) {
        // E6: 50% fixed chance to counter an enemy that attacked another ally, and mark it.
        mark(ctx, self, enemy);
        ctx.queueFua(self, 'counter', [enemy]);
      }
      // Ultimate: the next enhanced counter fires when any ally is attacked (limited uses).
      if (ultOn && state.enhanced > 0 && (hitMe || hitOther)) {
        state.enhanced -= 1;
        ctx.queueFua(self, 'enhanced', [enemy]);
      }
    },
  };
}

// =================================================================================================
// Aventurine (1304) — Preservation: DEF-scaled damage & shields, 盲注 stacks → follow-up attack
// =================================================================================================
export function aventurineKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    /** 盲注 stacks (0–10). */
    bet: number;
    /** 行跡·賓果： follow-up triggers counted this turn (max 3). */
    fuaUsed: number;
    /** Remaining cooldown turns of the shield control-resist. */
    resistCd: number;
    /** Allies holding 堅垣籌碼 when the current enemy attack began. */
    shieldedAtAttack?: number[];
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  /** 堅垣籌碼 shield from the current skill: DEF × ratio + flat. */
  const shieldAmount = (ctx: Ctx, self: number): number => {
    const def = ctx.stats(self).DEF ?? 0;
    const l = lv(ctx, self, 'skill');
    return def * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 1);
  };
  /** Shield status stats: Effect RES +50% (talent) and +20% CRIT DMG with E1. */
  const shieldStats = (ctx: Ctx, self: number): Stats => ({
    RES: sv(char, 'talent', lv(ctx, self, 'talent'), 3),
    ...(eid(ctx, self) >= 1 ? { CD: 0.2 } : {}),
  });
  /** Stacking shield: adds `amount`, capped at 200% of the current skill shield. */
  const grantShield = (ctx: Ctx, self: number, target: number, amount: number, turns = 3): void => {
    const cap = 2 * shieldAmount(ctx, self);
    const prev = ctx.status(target, 'av:shield')?.shield ?? 0;
    const total = Math.min(cap, prev + amount);
    ctx.addShield(target, { id: 'av:shield', name: '堅垣籌碼', amount: total, turns, source: self, stats: shieldStats(ctx, self) });
  };
  const grantAll = (ctx: Ctx, self: number, amount: number, extraLowest = false): void => {
    for (const ally of ctx.alliesOf(self)) grantShield(ctx, self, ally, amount);
    if (extraLowest) {
      let low = -1;
      let lowVal = Number.POSITIVE_INFINITY;
      for (const ally of ctx.alliesOf(self)) {
        const sh = ctx.status(ally, 'av:shield')?.shield ?? 0;
        if (sh < lowVal) {
          lowVal = sh;
          low = ally;
        }
      }
      if (low >= 0) grantShield(ctx, self, low, amount);
    }
  };
  /** Adds 盲注; every time 7 are reached they are consumed to queue the talent follow-up attack. */
  const addBet = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    if (n <= 0 || !ctx.alive(self)) return;
    state.bet = Math.min(10, state.bet + n);
    ctx.note(`盲注 ${state.bet}/10`);
    while (state.bet >= 7) {
      state.bet -= 7;
      ctx.queueFua(self, 'fua');
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, { element: el, kind: 'basic', scaling: { DEF: sv(char, 'basic', l, 0) }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
      // E2 有限理性: all-type RES −12% for 3 turns.
      if (eid(ctx, self) >= 2 && ctx.alive(target)) tryDebuff(ctx, self, target, { id: 'av:e2', name: '有限理性', kind: 'debuff', stats: { RES_PEN: 0.12 }, turns: 3 }, 1.0);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      grantAll(ctx, self, shieldAmount(ctx, self));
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      addBet(ctx, self, 1 + Math.floor(ctx.random() * 7));
      if (target !== undefined && ctx.alive(target)) {
        // 驚惶: allies hitting the target deal +15% CRIT DMG for 3 turns.
        tryDebuff(ctx, self, target, { id: 'av:dread', name: '驚惶', kind: 'debuff', stats: { CD_TAKEN: sv(char, 'ult', l, 2) }, turns: sv(char, 'ult', l, 3) }, 1.0);
        if (ctx.alive(target)) {
          ctx.attack(self, target, { element: el, kind: 'ult', scaling: { DEF: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 30 }, 'ult', char.skills.ult?.name);
        }
      }
      // E1 囚徒博弈: after the ultimate, grant all allies a shield equal to 100% of the skill shield.
      if (eid(ctx, self) >= 1) grantAll(ctx, self, shieldAmount(ctx, self));
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '盲注',
    sp: 0,
    energy: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'talent');
      // E4 意外絞刑: +40% DEF for 2 turns before the hits, +3 hits.
      if (eid(ctx, self) >= 4) ctx.apply(self, { id: 'av:e4', name: '意外絞刑', kind: 'buff', stats: { DEF_P: 0.4 }, turns: 2 }, self);
      const hits = sv(char, 'talent', l, 1) + (eid(ctx, self) >= 4 ? 3 : 0);
      for (let k = 0; k < hits; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.attack(self, t, { element: el, kind: 'fua', scaling: { DEF: sv(char, 'talent', l, 2) }, toughness: char.skills.talent?.toughness ?? 3, name: '盲注' }, 'fua', '盲注');
      }
      // 行跡·賓果！: after the talent follow-up, shield everyone (7% DEF + 96) and the lowest-shield ally once more.
      if (ctx.alive(self)) {
        const def = ctx.stats(self).DEF ?? 0;
        grantAll(ctx, self, def * 0.07 + 96, true);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Random tier (24 / 36 / 60% DEF for all allies, 3 turns): modeled weights 60% / 30% / 10%.
      const r = ctx.random();
      const bonus = r < 0.6 ? 0.24 : r < 0.9 ? 0.36 : 0.6;
      for (const ally of ctx.alliesOf(self)) ctx.apply(ally, { id: 'av:tech', name: '秘技·防禦提升', kind: 'buff', stats: { DEF_P: bonus }, turns: 3 }, self);
      ctx.note(`秘技：全隊防禦 +${(bonus * 100).toFixed(0)}%（3 回合）`);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ bet: 0, fuaUsed: 0, resistCd: 0 }),
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const missingShield = ctx.alliesOf(self).some((a) => ctx.status(a, 'av:shield') === undefined);
      if (missingShield && ctx.st.sp >= 1) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, _hit) => {
      if (!ctx.isEnemy(target)) return;
      // 行跡·槓桿: DEF above 1600 gives +2% CRIT Rate per 100 DEF, up to 48%.
      const def = ctx.stats(self).DEF ?? 0;
      if (def > 1600) mods.critRate += Math.min(0.48, Math.floor((def - 1600 + 1e-6) / 100) * 0.02);
      // E6 獵鹿遊戲: +50% DMG per shielded teammate, up to 3 (150%).
      if (eid(ctx, self) >= 6) {
        let count = 0;
        for (const ally of ctx.alliesOf(self)) if (ally !== self && ctx.status(ally, 'av:shield') !== undefined) count += 1;
        mods.dmgBoost += 0.5 * Math.min(3, count);
      }
    },
    immune: (ctx, self, spec) => {
      // Talent: while shielded, Aventurine resists control; the effect re-arms after 2 turns.
      if (spec.kind !== 'control') return false;
      const state = modState<State>(ctx, self, id);
      if (ctx.status(self, 'av:shield') === undefined || state.resistCd > 0) return false;
      state.resistCd = sv(char, 'talent', lv(ctx, self, 'talent'), 4);
      ctx.note('砂金持有【堅垣籌碼】：抵抗控制類負面狀態');
      return true;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        // 行跡·熱手: battle start grants a shield equal to 100% of the skill shield for 3 turns.
        grantAll(ctx, self, shieldAmount(ctx, self));
        return;
      }
      if (event.type === 'turnStart' && event.unit === self) {
        state.fuaUsed = 0;
        if (state.resistCd > 0) state.resistCd -= 1;
        return;
      }
      if (event.type === 'beforeAttack' && ctx.def(event.unit).side === 'enemy') {
        const list = state.shieldedAtAttack ?? [];
        for (const t of event.targets) if ((ctx.status(t, 'av:shield')?.shield ?? 0) > 1e-9 && !list.includes(t)) list.push(t);
        state.shieldedAtAttack = list;
        return;
      }
      if (event.type !== 'afterAttack' || !ctx.alive(self)) return;
      if (ctx.def(event.unit).side === 'enemy') {
        // Talent: whenever a shielded ally is attacked, gain 1 盲注; +1 extra when Aventurine himself is attacked while shielded.
        // (Shields broken by this attack still count: shield ownership is checked when the attack began.)
        const shielded = state.shieldedAtAttack ?? [];
        state.shieldedAtAttack = [];
        let gain = 0;
        for (const t of event.targets) {
          if (ctx.def(t).side !== 'ally' || ctx.def(t).summon) continue;
          if (shielded.includes(t) || ctx.status(t, 'av:shield') !== undefined) {
            gain += 1;
            if (t === self) gain += 1;
          }
        }
        addBet(ctx, self, gain);
      } else if (event.kind === 'fua' && event.unit !== self) {
        // 行跡·賓果！: a shielded teammate's follow-up attack grants 1 盲注, up to 3 times per own turn.
        if (state.fuaUsed < 3 && ctx.status(event.unit, 'av:shield') !== undefined) {
          state.fuaUsed += 1;
          addBet(ctx, self, 1);
        }
      }
    },
  };
}

// =================================================================================================
// Sushang (1206) — Hunt: Sword Stance procs (guaranteed on broken targets), break speed, action advance
// =================================================================================================
export function sushangKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const procChance = (ctx: Ctx, self: number): number => sv(char, 'skill', lv(ctx, self, 'skill'), 2);
  const ultExtraRatio = (ctx: Ctx, self: number): number => sv(char, 'ult', lv(ctx, self, 'ult'), 2);
  /** One 劍勢 additional hit: 100% ATK physical (+2% per 逐寇 stack, max 10), scaled by `ratio`. */
  const triggerSword = (ctx: Ctx, self: number, target: number, ratio: number): void => {
    if (!ctx.alive(target)) return;
    const l = lv(ctx, self, 'skill');
    const stacks = Math.min(10, ctx.stacks(self, 'su:zhukou'));
    const mult = sv(char, 'skill', l, 1) * (1 + stacks * 0.02) * ratio;
    ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: mult }, name: '劍勢' });
    ctx.note(`劍勢（${(ratio * 100).toFixed(0)}% 傷害，逐寇 ${stacks} 層）`);
    ctx.apply(self, { id: 'su:zhukou', name: '逐寇', kind: 'buff', maxStacks: 10 }, self);
    // E2 其身百煉: −20% damage taken for 1 turn after 劍勢 triggers.
    // 1-turn self-buff cast on her own turn → 2 so it covers this turn's tick and the next turn.
    if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'su:e2', name: '其身百煉', kind: 'buff', stats: { DMG_REDUCTION: 0.2 }, turns: 2 }, self);
  };
  /** One 劍勢 judgement: 33% chance, guaranteed against a weakness-broken target. */
  const judge = (ctx: Ctx, self: number, target: number, ratio: number): void => {
    if (!ctx.alive(target)) return;
    const broken = ctx.isEnemy(target) && ctx.unit(target).broken;
    if (broken || ctx.random() < procChance(ctx, self)) triggerSword(ctx, self, target, ratio);
  };
  const advanceOnBroken = (ctx: Ctx, self: number): void => {
    // 行跡·破敵: after Basic or Skill, 15% action advance if any enemy is weakness-broken.
    if (ctx.enemiesOf(self).some((t) => ctx.unit(t).broken)) ctx.advance(self, 0.15);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      advanceOnBroken(ctx, self);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      judge(ctx, self, target, 1);
      // During 太虛形蘊: two extra judgements at reduced damage.
      if (ctx.status(self, 'su:ult') !== undefined) {
        const ratio = ultExtraRatio(ctx, self);
        judge(ctx, self, target, ratio);
        judge(ctx, self, target, ratio);
      }
      // E1 游刃有餘: Skill on a weakness-broken target restores 1 Skill Point.
      if (eid(ctx, self) >= 1 && ctx.alive(target) && ctx.unit(target).broken) ctx.changeSp(1);
      advanceOnBroken(ctx, self);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      ctx.apply(self, { id: 'su:ult', name: '太虛形蘊·燭夜', kind: 'buff', stats: { ATK_P: sv(char, 'ult', l, 3) }, turns: sv(char, 'ult', l, 1) }, self);
      // Sushang acts immediately.
      ctx.advance(self, 1);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.8, char.skills.technique?.toughness ?? 20), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const out: Stats = {};
      // E4 其心百辟: +40% Break Effect.
      if (eid(ctx, self) >= 4) out.BE = 0.4;
      // 行跡·赤子: at or below 50% HP, enemy targeting weight is halved.
      const u = ctx.unit(self);
      if (u.maxHp > 0 && u.hp / u.maxHp <= 0.5) out.AGGRO = -(ctx.def(self).trace?.AGGRO ?? 0.75) * 0.5;
      return out;
    },
    on: (event, ctx, self) => {
      // Talent 遊刃若水: any enemy weakness break grants +20% SPD for 2 turns (E6: 2 stacks, 1 stack at battle start).
      const talent = (): void => {
        const l = lv(ctx, self, 'talent');
        ctx.apply(self, { id: 'su:talent', name: '遊刃若水', kind: 'buff', stats: { SPD_P: sv(char, 'talent', l, 0) }, turns: sv(char, 'talent', l, 1), maxStacks: eid(ctx, self) >= 6 ? 2 : 1 }, self);
      };
      if (event.type === 'battleStart' && eid(ctx, self) >= 6 && ctx.alive(self)) talent();
      if (event.type === 'break' && ctx.isEnemy(event.target) && ctx.alive(self)) talent();
    },
  };
}

// =================================================================================================
// Jingliu (1212) — Destruction: 朔望 / 轉魄 state, enhanced skill, teammate HP drain → ATK
// =================================================================================================
/** 寒川映月 multiplier per skill level (1–15), from StarRailRes skill 121209. */
const JL_ENHANCED: readonly number[] = [1.25, 1.375, 1.5, 1.625, 1.75, 1.875, 2.0312, 2.1875, 2.3438, 2.5, 2.625, 2.75, 2.875, 3, 3.125];

export function jingliuKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    /** 朔望 stacks (base 0–3 / 4 with E6; enhanced 0–4 / 5 with E6). */
    syzygy: number;
    /** 轉魄 state: only the enhanced skill can be used; ends when 朔望 reaches 0. */
    transient: boolean;
    /** 加強：我方累計受到傷害或消耗生命值的次數（每 20 次獲得 1 層朔望）。 */
    hitCount: number;
    /** 加強 A6 霜魄：下一次攻擊無視 25% 防禦。 */
    penReady: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const maxSyzygy = (ctx: Ctx, self: number): number => (isEnh(ctx, self) ? (eid(ctx, self) >= 6 ? 5 : 4) : eid(ctx, self) >= 6 ? 4 : 3);
  const enhancedMult = (lvl: number): number => JL_ENHANCED[Math.min(JL_ENHANCED.length - 1, Math.max(0, lvl - 1))];
  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua']);

  const addMoon = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'talent');
    const cdPer = svp(char.enhanced?.skills.talent?.params, l, 1);
    ctx.apply(self, { id: 'jl:moon', name: '月色', kind: 'buff', stats: { CD: cdPer }, maxStacks: 5 }, self);
  };
  /** 加強：我方累計受到傷害／消耗生命 20 次 → +1 朔望（每次攻擊每目標最多計 1 次由呼叫端控制）。 */
  const countHit = (ctx: Ctx, self: number, state: State, n: number): void => {
    state.hitCount += n;
    let gained = false;
    while (state.hitCount >= 20) {
      state.hitCount -= 20;
      gained = true;
    }
    if (gained) {
      ctx.note('加強天賦：我方累計受擊／消耗生命 20 次，獲得 1 層朔望');
      addSyzygy(ctx, self, state, 1);
    }
  };

  const enterTransient = (ctx: Ctx, self: number, state: State): void => {
    const l = lv(ctx, self, 'talent');
    const enh = isEnh(ctx, self);
    state.transient = true;
    const cr = enh ? svp(char.enhanced?.skills.talent?.params, l, 0) : sv(char, 'talent', l, 6);
    ctx.apply(
      self,
      {
        id: 'jl:transient',
        name: '轉魄',
        kind: 'buff',
        durationLabel: '轉魄期間',
        stats: {
          CR: cr,
          RES: 0.35, // 行跡·死境
          ...(eid(ctx, self) >= 6 ? { CD: 0.5 } : {}),
        },
      },
      self,
    );
    // 100% action advance (applies to her next action when triggered from her own turn).
    ctx.advance(self, 1);
    // 加強：entering 轉魄 grants 1 extra 朔望; E6 grants another 1.
    if (enh) state.syzygy = Math.min(maxSyzygy(ctx, self), state.syzygy + 1);
    if (eid(ctx, self) >= 6) state.syzygy = Math.min(maxSyzygy(ctx, self), state.syzygy + 1);
    ctx.note(`鏡流進入【轉魄】狀態（朔望 ${state.syzygy}/${maxSyzygy(ctx, self)}）`);
  };
  const addSyzygy = (ctx: Ctx, self: number, state: State, n: number): void => {
    if (isEnh(ctx, self) && n > 0 && state.syzygy >= maxSyzygy(ctx, self)) {
      // 加強 A6 霜魄：獲得朔望時若已達上限 → 下一次攻擊無視 25% 防禦。
      state.penReady = true;
      ctx.note('行跡·霜魄（加強）：下一次攻擊無視 25% 防禦');
    }
    state.syzygy = Math.min(maxSyzygy(ctx, self), state.syzygy + n);
    ctx.note(`朔望 ${state.syzygy}/${maxSyzygy(ctx, self)}`);
    if (!state.transient && state.syzygy >= 2) enterTransient(ctx, self, state);
  };
  const exitIfEmpty = (ctx: Ctx, self: number, state: State): void => {
    if (state.syzygy > 0) return;
    if (state.transient) {
      state.transient = false;
      ctx.removeStatus(self, 'jl:transient');
      ctx.removeStatus(self, 'jl:moon'); // 加強：退出轉魄時移除所有月色
      ctx.note('鏡流退出【轉魄】狀態');
    }
  };
  /**
   * 轉魄 attack HP drain. Base: consume 4% max HP from every other ally (down to 1 HP), then grant
   * Jingliu ATK += 540% of the total consumed (capped at 180% of her base ATK; E4: 630%/210%) until
   * the end of this attack. Enhanced: consume 5% instead, no ATK conversion — instead gain 1 月色
   * stack per ally drained and count towards the 20-hit 朔望.
   */
  const drainForAttack = (ctx: Ctx, self: number, state: State): void => {
    const l = lv(ctx, self, 'talent');
    const enh = isEnh(ctx, self);
    const frac = enh ? 0.05 : sv(char, 'talent', l, 1);
    let total = 0;
    let drained = 0;
    for (const ally of ctx.alliesOf(self)) {
      if (ally === self) continue;
      const u = ctx.unit(ally);
      const take = Math.min(u.maxHp * frac, Math.max(0, u.hp - 1));
      if (take > 0) {
        u.hp -= take;
        total += take;
        drained += 1;
        ctx.touch(ally);
      }
    }
    if (enh) {
      if (state.transient) for (let k = 0; k < drained; k++) addMoon(ctx, self);
      if (drained > 0) {
        countHit(ctx, self, state, drained);
        ctx.note(`轉魄消耗隊友生命 ${Math.round(total)}（月色 ${ctx.stacks(self, 'jl:moon')}/5）`);
      }
      return;
    }
    ctx.removeStatus(self, 'jl:atk');
    if (total <= 0) return;
    const coef = sv(char, 'talent', l, 2) + (eid(ctx, self) >= 4 ? 0.9 : 0);
    const cap = (sv(char, 'talent', l, 3) + (eid(ctx, self) >= 4 ? 0.3 : 0)) * ctx.def(self).base.ATK;
    const boost = Math.min(total * coef, cap);
    ctx.apply(self, { id: 'jl:atk', name: '轉魄·生命轉化', kind: 'buff', stats: { ATK_C: boost } }, self);
    ctx.note(`轉魄消耗隊友生命 ${Math.round(total)} → 攻擊 +${Math.round(boost)}（至本次攻擊結束）`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const enh = isEnh(ctx, self);
      const spec = enh
        ? { element: el, kind: 'basic' as const, scaling: { HP: svp(char.enhanced?.skills.basic?.params, l, 0) }, toughness: char.skills.basic?.toughness ?? 10 }
        : atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10);
      ctx.attack(self, target, spec, 'basic', char.skills.basic?.name);
      if (state.penReady) state.penReady = false;
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 20,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'skill');
      const enh = isEnh(ctx, self);
      const spec = enh
        ? { element: el, kind: 'skill' as const, scaling: { HP: svp(char.enhanced?.skills.skill?.params, l, 0) }, toughness: 20 }
        : atkHit(el, 'skill', sv(char, 'skill', l, 0), 20);
      ctx.attack(self, target, spec, 'skill', char.skills.skill?.name);
      if (state.penReady) state.penReady = false;
      if (enh) {
        // 加強 A4 劍首：施放無罅飛光後額外恢復 15 點能量。
        ctx.restoreEnergy(self, 15, '行跡·劍首（加強）');
      } else {
        // Base 行跡·劍首: next action advanced 10% after 無罅飛光.
        ctx.advance(self, 0.1);
      }
      addSyzygy(ctx, self, state, 1);
    },
  };
  const enhanced: Ability = {
    id: 'enhanced',
    kind: 'skill',
    name: '寒川映月',
    energy: 30,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const enh = isEnh(ctx, self);
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const l = lv(ctx, self, 'skill');
      const hasE2 = ctx.status(self, 'jl:e2') !== undefined;
      const boost = hasE2 ? { dmgBoost: 0.8 } : {};
      const enemyCount = ctx.enemiesOf(self).length;
      // 加強：HP-scaling 150% main / 75% adjacent (StarRailRes enhanced table col 1 = main; adjacent = half).
      const enhMain = svp(char.enhanced?.skills.skill?.params, l, 1);
      const mainMult = enhancedMult(l);
      // E1 月犯天關: CRIT DMG buff is applied before the ability deals damage so it affects this attack.
      if (eid(ctx, self) >= 1) {
        ctx.apply(self, { id: 'jl:e1', name: '月犯天關', kind: 'buff', stats: { CD: enh ? 0.36 : 0.24 }, turns: ctx.st.current === self ? 2 : 1 }, self);
      }
      drainForAttack(ctx, self, state);
      const mainSpec = enh
        ? { element: el, kind: 'skill' as const, scaling: { HP: enhMain }, toughness: 20, ...boost, name: '寒川映月' }
        : atkHit(el, 'skill', mainMult, 20, { ...boost, name: '寒川映月' });
      ctx.attack(self, main, mainSpec, 'skill', '寒川映月');
      for (const a of adj) {
        if (!ctx.alive(a)) continue;
        const adjSpec = enh
          ? { element: el, kind: 'skill' as const, scaling: { HP: enhMain * 0.5 }, toughness: 0, ...boost, name: '寒川映月·相鄰' }
          : atkHit(el, 'skill', mainMult * 0.5, 0, { ...boost, name: '寒川映月·相鄰' });
        ctx.attack(self, a, adjSpec, 'skill', '寒川映月·相鄰');
      }
      if (state.penReady) state.penReady = false;
      // E1 月犯天關 extra hit: base only against a single enemy (100% ATK);
      // enhanced always hits the main target for 80% max HP (crit-able ability damage).
      if (eid(ctx, self) >= 1 && ctx.alive(main)) {
        if (enh) ctx.hit(self, main, { element: el, kind: 'skill', scaling: { HP: 0.8 }, name: '月犯天關' });
        else if (enemyCount === 1) ctx.hit(self, main, { element: el, kind: 'additional', scaling: { ATK: 1 }, name: '月犯天關' });
      }
      if (enh) {
        // 加強 A4 劍首：施放寒川映月後額外恢復 8 點能量。
        ctx.restoreEnergy(self, 8, '行跡·劍首（加強）');
      } else {
        ctx.removeStatus(self, 'jl:atk');
        if (hasE2) ctx.removeStatus(self, 'jl:e2');
      }
      if (hasE2 && enh) ctx.removeStatus(self, 'jl:e2');
      // Consumes 1 layer of 朔望; leaving the last layer ends 轉魄.
      state.syzygy -= 1;
      exitIfEmpty(ctx, self, state);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const enh = isEnh(ctx, self);
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const enemyCount = ctx.enemiesOf(self).length;
      if (eid(ctx, self) >= 1) {
        ctx.apply(self, { id: 'jl:e1', name: '月犯天關', kind: 'buff', stats: { CD: enh ? 0.36 : 0.24 }, turns: ctx.st.current === self ? 2 : 1 }, self);
      }
      if (state.transient) drainForAttack(ctx, self, state);
      if (enh) {
        // 加強：180% max HP main / 90% max HP adjacent at Lv10 (HP-scaling only).
        const p = char.enhanced?.skills.ult?.params;
        ctx.attack(self, main, { element: el, kind: 'ult', scaling: { HP: svp(p, l, 0) }, toughness: char.skills.ult?.toughness ?? 20, name: char.skills.ult?.name }, 'ult', char.skills.ult?.name);
        for (const a of adj) {
          if (ctx.alive(a)) ctx.attack(self, a, { element: el, kind: 'ult', scaling: { HP: svp(p, l, 1) }, toughness: 0, name: `${char.skills.ult?.name}·相鄰` }, 'ult', `${char.skills.ult?.name}·相鄰`);
        }
      } else {
        ctx.attack(self, main, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
        for (const a of adj) {
          if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'ult', sv(char, 'ult', l, 2), 0, { name: `${char.skills.ult?.name}·相鄰` }), 'ult', `${char.skills.ult?.name}·相鄰`);
        }
      }
      if (state.penReady) state.penReady = false;
      if (eid(ctx, self) >= 1 && ctx.alive(main)) {
        if (enh) ctx.hit(self, main, { element: el, kind: 'ult', scaling: { HP: 0.8 }, name: '月犯天關' });
        else if (enemyCount === 1) ctx.hit(self, main, { element: el, kind: 'additional', scaling: { ATK: 1 }, name: '月犯天關' });
      }
      if (state.transient && !enh) ctx.removeStatus(self, 'jl:atk');
      // E2 朔暈七星: the next enhanced skill deals +80% DMG.
      if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'jl:e2', name: '朔暈七星', kind: 'buff' }, self);
      addSyzygy(ctx, self, state, 1);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Field: 15 Energy, 1 layer of 朔望, and a 1-turn Freeze (80% ATK / 加強 80% max HP Ice DoT) on all enemies.
      const state = modState<State>(ctx, self, id);
      const enh = isEnh(ctx, self);
      ctx.restoreEnergy(self, 15, '秘技·特殊領域');
      addSyzygy(ctx, self, state, 1);
      for (const t of ctx.enemiesOf(self)) {
        const dot = enh ? { element: el, name: '凍結', scaling: { HP: 0.8 } } : { element: el, name: '凍結', scaling: { ATK: 0.8 } };
        tryDebuff(ctx, self, t, { id: 'jl:techFreeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1, dot }, 1.0);
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ syzygy: 0, transient: false, hitCount: 0, penReady: false }),
    abilities: { basic, skill, enhanced, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const state = modState<State>(ctx, self, id);
      if (state.transient) return enemies.map((t) => ({ ability: 'enhanced', targets: [t] }));
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const state = modState<State>(ctx, self, id);
      if (state.transient) return { ability: 'enhanced', targets: [enemies[0]] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target)) return;
      const state = modState<State>(ctx, self, id);
      // 行跡·霜魄（base）/ 死境（加強）：Ultimate damage +20% while in 轉魄.
      if (hit.kind === 'ult' && state.transient) mods.dmgBoost += 0.2;
      // 加強 A6 霜魄：下一次攻擊無視 25% 防禦。
      if (isEnh(ctx, self) && state.penReady && ATTACK_KINDS.has(hit.kind)) mods.defIgnore += 0.25;
    },
    on: (event, ctx, self) => {
      if (!isEnh(ctx, self) || !ctx.alive(self)) return;
      const state = modState<State>(ctx, self, id);
      // 加強天賦：我方目標受到傷害或消耗生命值 → 月色 +1（僅轉魄中）且累計次數 +1（每目標每次攻擊最多 1 次）。
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy') {
        const targets = event.targets.filter((t) => ctx.def(t).side === 'ally' && !ctx.def(t).summon);
        if (targets.length === 0) return;
        if (state.transient) for (let k = 0; k < targets.length; k++) addMoon(ctx, self);
        countHit(ctx, self, state, targets.length);
        return;
      }
      if (event.type === 'damage' && event.amount > 0 && ctx.def(event.target).side === 'ally' && !ctx.def(event.target).summon && !ATTACK_KINDS.has(event.kind)) {
        // DoT / break / additional damage on allies counts once per event (attack damage was counted via afterAttack).
        if (state.transient) addMoon(ctx, self);
        countHit(ctx, self, state, 1);
      }
    },
  };
}

// =================================================================================================
// Blade (1205) — Destruction: HP consumption, charge stacks → follow-up, 地獄變 enhanced basic
// =================================================================================================
/** 無間劍樹 per basic-skill level (1–10): [ATK main, ATK adjacent, HP main, HP adjacent] × ATK / max HP. */
const BLADE_ENHANCED: readonly (readonly [number, number, number, number])[] = [
  [0.2, 0.08, 0.5, 0.2],
  [0.24, 0.096, 0.6, 0.24],
  [0.28, 0.112, 0.7, 0.28],
  [0.32, 0.128, 0.8, 0.32],
  [0.36, 0.144, 0.9, 0.36],
  [0.4, 0.16, 1, 0.4],
  [0.44, 0.176, 1.1, 0.44],
  [0.48, 0.192, 1.2, 0.48],
  [0.52, 0.208, 1.3, 0.52],
  [0.56, 0.224, 1.4, 0.56],
];

export function bladeKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  interface State {
    /** 充能 stacks: 0–5 (4 with E6). */
    charges: number;
    /** Accumulated HP lost this battle (capped at 90% max HP; reset by the ultimate). */
    lost: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const pTable = (ctx: Ctx, self: number, kind: SkillKind): number[][] =>
    (isEnh(ctx, self) ? char.enhanced?.skills[kind]?.params : char.skills[kind]?.params) ?? [];
  const maxCharge = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 6 ? 4 : 5);
  const maxHpOf = (ctx: Ctx, self: number): number => ctx.unit(self).maxHp;
  const addLost = (ctx: Ctx, self: number, amount: number): void => {
    const state = modState<State>(ctx, self, id);
    state.lost = Math.min(0.9 * maxHpOf(ctx, self), state.lost + amount);
  };
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    if (!ctx.alive(self) || n <= 0) return;
    const state = modState<State>(ctx, self, id);
    state.charges = Math.min(maxCharge(ctx, self), state.charges + n);
    ctx.note(`刃充能 ${state.charges}/${maxCharge(ctx, self)}`);
    if (state.charges >= maxCharge(ctx, self)) {
      state.charges = 0;
      ctx.queueFua(self, 'fua');
    }
  };
  const checkE4 = (ctx: Ctx, self: number, ratioBefore: number): void => {
    if (eid(ctx, self) < 4) return;
    const u = ctx.unit(self);
    const ratioAfter = u.hp / Math.max(1, u.maxHp);
    if (u.hp > 0 && ratioBefore > 0.5 && ratioAfter <= 0.5) {
      ctx.apply(self, { id: 'blade:e4', name: '泉台歧路', kind: 'buff', stats: { HP_P: 0.2 }, maxStacks: 2 }, self);
    }
  };
  /** Consume HP (never below 1): counts as lost HP, grants 1 charge and can cross 50% for E4. */
  const loseHp = (ctx: Ctx, self: number, amount: number): number => {
    const u = ctx.unit(self);
    const before = u.hp;
    const after = Math.max(1, before - amount);
    const lost = before - after;
    if (lost <= 0) return 0;
    u.hp = after;
    ctx.touch(self);
    addLost(ctx, self, lost);
    addCharge(ctx, self, 1);
    checkE4(ctx, self, before / Math.max(1, u.maxHp));
    ctx.note(`刃消耗生命 ${Math.round(lost)}（HP ${Math.round(after)}/${Math.round(u.maxHp)}）`);
    return lost;
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      // 加強：25%–55% max HP scaling (column 0); base: 50%–140% ATK scaling.
      const spec = isEnh(ctx, self)
        ? { element: el, kind: 'basic' as const, scaling: { HP: svp(pTable(ctx, self, 'basic'), l, 0) }, toughness: char.skills.basic?.toughness ?? 10 }
        : atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10);
      ctx.attack(self, target, spec, 'basic', char.skills.basic?.name);
    },
  };
  const enhancedBasic: Ability = {
    id: 'enhancedBasic',
    kind: 'basic',
    name: '無間劍樹',
    energy: 20,
    sp: 0,
    use: (ctx, self, targets) => {
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const l = Math.min(10, Math.max(1, lv(ctx, self, 'basic')));
      const enh = isEnh(ctx, self);
      const mults = enh ? pTable(ctx, self, 'basic') : null;
      const baseRow = BLADE_ENHANCED[l - 1];
      // 10% max HP is consumed before the hit (never below 1 HP).
      loseHp(ctx, self, 0.1 * maxHpOf(ctx, self));
      if (enh) {
        // 加強：130% max HP main / 52% max HP adjacent (columns 1 & 2 of the enhanced basic table).
        const mainRow = mults?.[Math.min(l, 7) - 1] ?? [0.5, 1.3, 0.52];
        ctx.attack(self, main, { element: el, kind: 'basic', scaling: { HP: mainRow[1] }, toughness: 10, name: '無間劍樹' }, 'basic', '無間劍樹');
        for (const a of adj) {
          if (ctx.alive(a)) ctx.attack(self, a, { element: el, kind: 'basic', scaling: { HP: mainRow[2] }, toughness: 0, name: '無間劍樹·相鄰' }, 'basic', '無間劍樹·相鄰');
        }
      } else {
        const [atkM, atkA, hpM, hpA] = baseRow;
        ctx.attack(self, main, { element: el, kind: 'basic', scaling: { ATK: atkM, HP: hpM }, toughness: 10, name: '無間劍樹' }, 'basic', '無間劍樹');
        for (const a of adj) {
          if (ctx.alive(a)) ctx.attack(self, a, { element: el, kind: 'basic', scaling: { ATK: atkA, HP: hpA }, toughness: 0, name: '無間劍樹·相鄰' }, 'basic', '無間劍樹·相鄰');
        }
        // Base 行跡·吞忍百死: if a hit target is weakness-broken, heal 5% max HP + 100.
        const broken = [main, ...adj].some((t) => ctx.alive(t) && ctx.unit(t).broken);
        if (broken && ctx.alive(self)) ctx.heal(self, self, {}, 0.05 * maxHpOf(ctx, self) + 100);
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0, // 該戰技無法恢復能量
    sp: char.skills.skill?.sp ?? -1,
    keepTurn: true,
    use: (ctx, self) => {
      if (ctx.status(self, 'blade:state') !== undefined) return;
      const l = lv(ctx, self, 'skill');
      const enh = isEnh(ctx, self);
      loseHp(ctx, self, 0.3 * maxHpOf(ctx, self));
      // 加強：被敵方目標攻擊的概率大幅提高 (+500% aggro, modeled as AGGRO +5).
      const stats: Stats = {
        DMG_P: isEnh(ctx, self) ? svp(pTable(ctx, self, 'skill'), l, 0) : sv(char, 'skill', l, 3),
        ...(eid(ctx, self) >= 2 ? { CR: 0.15 } : {}),
        ...(enh ? { AGGRO: 5 } : {}),
      };
      ctx.apply(self, { id: 'blade:state', name: '地獄變', kind: 'buff', stats, turns: enh ? 3 : sv(char, 'skill', l, 1) }, self);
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
      const enh = isEnh(ctx, self);
      const state = modState<State>(ctx, self, id);
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const accum = state.lost;
      // Set current HP to 50% of max HP (losing HP above 50% counts as lost HP / charge).
      const u = ctx.unit(self);
      const half = 0.5 * u.maxHp;
      if (u.hp > half) {
        const before = u.hp / Math.max(1, u.maxHp);
        const lost = u.hp - half;
        u.hp = half;
        ctx.touch(self);
        addLost(ctx, self, lost);
        addCharge(ctx, self, 1);
        checkE4(ctx, self, before);
        ctx.note(`大辟萬死：消耗生命 ${Math.round(lost)} → HP ${Math.round(half)}`);
      } else if (u.hp < half) {
        u.hp = half;
        ctx.touch(self);
        ctx.note(`大辟萬死：生命調整至 ${Math.round(half)}`);
      }
      const adj = adjacentFoes(ctx, self, main);
      const e1 = eid(ctx, self) >= 1 ? 1.5 * accum : 0;
      if (enh) {
        // 加強：HP-scaling only. Main: 150% max HP + 120% accumulated lost HP (+E1 150%).
        // Adjacent: 60% max HP + 60% accumulated lost HP. (Rows 10/12 via table clamp.)
        const row = pTable(ctx, self, 'ult')[Math.min(l, 12) - 1] ?? [1.5, 1.2, 0.6, 0.6];
        ctx.attack(
          self,
          main,
          { element: el, kind: 'ult', scaling: { HP: row[0] }, flat: accum * row[1] + e1, toughness: char.skills.ult?.toughness ?? 20, name: char.skills.ult?.name },
          'ult',
          char.skills.ult?.name,
        );
        for (const a of adj) {
          if (ctx.alive(a)) {
            ctx.attack(
              self,
              a,
              { element: el, kind: 'ult', scaling: { HP: row[2] }, flat: accum * row[3], toughness: 0, name: `${char.skills.ult?.name}·相鄰` },
              'ult',
              `${char.skills.ult?.name}·相鄰`,
            );
          }
        }
      } else {
        ctx.attack(
          self,
          main,
          { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0), HP: sv(char, 'ult', l, 1) }, flat: accum * sv(char, 'ult', l, 4) + e1, toughness: char.skills.ult?.toughness ?? 20, name: char.skills.ult?.name },
          'ult',
          char.skills.ult?.name,
        );
        for (const a of adj) {
          if (ctx.alive(a)) {
            ctx.attack(
              self,
              a,
              { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 2), HP: sv(char, 'ult', l, 3) }, flat: accum * sv(char, 'ult', l, 5), toughness: 0, name: `${char.skills.ult?.name}·相鄰` },
              'ult',
              `${char.skills.ult?.name}·相鄰`,
            );
          }
        }
      }
      // Accumulated lost HP is reset after the ultimate (加強 A2 無盡形壽: only half is cleared).
      state.lost = enh ? state.lost * 0.5 : 0;
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '倏忽恩賜',
    sp: 0,
    energy: 10,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'talent');
      const enh = isEnh(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const hp = maxHpOf(ctx, self);
      const flat = eid(ctx, self) >= 6 ? 0.5 * hp : 0; // E6: +50% max HP damage
      const scaling = enh
        ? { HP: svp(pTable(ctx, self, 'talent'), l, 0) } // 加強：65%–130% max HP only
        : { ATK: sv(char, 'talent', l, 1), HP: sv(char, 'talent', l, 3) };
      ctx.attack(self, enemies, { element: el, kind: 'fua', scaling, flat, dmgBoost: 0.2, toughness: char.skills.talent?.toughness ?? 10, name: '倏忽恩賜' }, 'fua', '倏忽恩賜');
      // 加強 A4 壞劫隳亡: the follow-up additionally restores 15 Energy.
      if (enh && ctx.alive(self)) ctx.restoreEnergy(self, 15, '行跡·壞劫隳亡（加強）');
      // Heal 25% max HP (base A2 無盡形壽 raises healing received to 130% at ≤50% HP; enhanced is always +20%).
      if (ctx.alive(self)) ctx.heal(self, self, {}, 0.25 * hp);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 業途風: consume 20% max HP, deal 40% max HP Wind damage to all enemies.
      loseHp(ctx, self, 0.2 * maxHpOf(ctx, self));
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(self, enemies, { element: el, kind: 'technique', scaling: { HP: 0.4 }, toughness: char.skills.technique?.toughness ?? 20, name: char.skills.technique?.name }, 'technique', char.skills.technique?.name);
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ charges: 0, lost: 0 }),
    abilities: { basic, enhancedBasic, skill, ult, fua, technique },
    stats: (ctx, self) => {
      if (isEnh(ctx, self)) {
        // 加強 A4 吞忍百死: healing received +20% unconditionally.
        return { HEAL_RECEIVED: 0.2 };
      }
      // 行跡·無盡形壽: at or below 50% HP, healing received +20%.
      const u = ctx.unit(self);
      if (u.maxHp > 0 && u.hp / u.maxHp <= 0.5) return { HEAL_RECEIVED: 0.2 };
      return undefined;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (ctx.status(self, 'blade:state') !== undefined) return enemies.map((t) => ({ ability: 'enhancedBasic', targets: [t] }));
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.status(self, 'blade:state') !== undefined) return { ability: 'enhancedBasic', targets: [enemies[0]] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const enh = isEnh(ctx, self);
      if (enh && event.type === 'heal' && event.target === self && event.amount > 0) {
        // 加強 A4 吞忍百死: 25% of healing received is converted into accumulated lost HP.
        addLost(ctx, self, 0.25 * event.amount);
      }
      if (event.type === 'damage' && event.target === self && ctx.alive(self) && event.amount > 0) {
        addLost(ctx, self, event.amount);
        const u = ctx.unit(self);
        const ratioAfter = u.hp / Math.max(1, u.maxHp);
        const ratioBefore = (u.hp + event.amount) / Math.max(1, u.maxHp);
        if (eid(ctx, self) >= 4 && u.hp > 0 && ratioBefore > 0.5 && ratioAfter <= 0.5) {
          ctx.apply(self, { id: 'blade:e4', name: '泉台歧路', kind: 'buff', stats: { HP_P: 0.2 }, maxStacks: 2 }, self);
        }
        // Damage not belonging to an attack (DoT, break, additional) grants a charge directly;
        // attack damage is counted once per attack action in `afterAttack` below.
        const k = event.kind;
        if (!(k === 'basic' || k === 'skill' || k === 'ult' || k === 'fua')) addCharge(ctx, self, 1);
      }
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self) && ctx.alive(self)) {
        addCharge(ctx, self, 1);
      }
    },
  };
}

// =================================================================================================
// Qingque (1201) — Erudition: 瓊玉牌 mahjong tiles, 暗槓 enhanced basic, skill keeps the turn
// =================================================================================================
/** 槓上開花！ per basic-skill level (1–10): [ATK main, ATK adjacent] (StarRailRes skill 120108). */
const QQ_ENHANCED: readonly (readonly [number, number])[] = [
  [1.2, 0.5],
  [1.44, 0.6],
  [1.68, 0.7],
  [1.92, 0.8],
  [2.16, 0.9],
  [2.4, 1],
  [2.64, 1.1],
  [2.88, 1.2],
  [3.12, 1.3],
  [3.36, 1.4],
];

export function qingqueKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    /** Counts of the three tile suits (total ≤ 4). */
    tiles: [number, number, number];
    /** 暗槓 state flag (mirrors the `qq:dark` status). */
    dark: boolean;
    skillUsedThisTurn: boolean;
    firstSkillUsed: boolean;
    /** Damage multiplier the E4 follow-up should copy from the last Basic / enhanced Basic. */
    pendingFua: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const total = (s: State): number => s.tiles[0] + s.tiles[1] + s.tiles[2];
  const draw = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    let drawn = 0;
    for (let k = 0; k < n; k++) {
      if (total(state) >= 4) break;
      const suit = Math.min(2, Math.floor(ctx.random() * 3));
      state.tiles[suit] += 1;
      drawn += 1;
      // E2 棋枰作枕好入眠: 1 Energy per draw.
      if (eid(ctx, self) >= 2) ctx.gainEnergy(self, 1, '星魂2·棋枰作枕好入眠');
    }
    if (drawn > 0) ctx.note(`瓊玉牌 [${state.tiles.join(', ')}]`);
  };
  const discardTile = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const t = state.tiles;
    if (total(state) <= 0) return;
    const min = Math.min(t[0], t[1], t[2]);
    const picks: number[] = [];
    for (let k = 0; k < 3; k++) if (t[k] === min) picks.push(k);
    const suit = picks[Math.min(picks.length - 1, Math.floor(ctx.random() * picks.length))];
    t[suit] -= 1;
    ctx.note(`打出瓊玉牌 [${t.join(', ')}]`);
  };
  const enterDarkIfReady = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const t = state.tiles;
    if (total(state) === 4 && (t[0] === 4 || t[1] === 4 || t[2] === 4)) {
      state.tiles = [0, 0, 0];
      state.dark = true;
      ctx.apply(self, { id: 'qq:dark', name: '暗槓', kind: 'buff', stats: { ATK_P: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, durationLabel: '暗槓期間' }, self);
      ctx.note('青雀進入【暗槓】狀態');
    }
  };
  const queueUnrelenting = (ctx: Ctx, self: number, target: number, mult: number): void => {
    // E4 帝垣翔鳞和绝张: while 不求人 is active, Basic / enhanced Basic triggers a 100% follow-up.
    if (ctx.status(self, 'qq:e4') === undefined || !ctx.alive(target)) return;
    const state = modState<State>(ctx, self, id);
    state.pendingFua = mult;
    ctx.queueFua(self, 'fua', [target]);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const mult = sv(char, 'basic', lv(ctx, self, 'basic'), 0);
      discardTile(ctx, self);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      queueUnrelenting(ctx, self, target, mult);
    },
  };
  const enhancedBasic: Ability = {
    id: 'enhancedBasic',
    kind: 'basic',
    name: '槓上開花！',
    energy: 20,
    sp: 0, // 無法恢復戰技點
    use: (ctx, self, targets) => {
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const l = Math.min(10, Math.max(1, lv(ctx, self, 'basic')));
      const [mainMult, adjMult] = QQ_ENHANCED[l - 1];
      ctx.attack(self, main, atkHit(el, 'basic', mainMult, 10, { name: '槓上開花！' }), 'basic', '槓上開花！');
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'basic', adjMult, 0, { name: '槓上開花！·相鄰' }), 'basic', '槓上開花！·相鄰');
      }
      // 暗槓 ends after 槓上開花！ (the ATK buff applied to this attack itself).
      const state = modState<State>(ctx, self, id);
      state.dark = false;
      ctx.removeStatus(self, 'qq:dark');
      // 行跡·搶槓: +10% SPD for 1 turn (a self-buff cast on her own turn uses 2 so it survives this turn's tick and covers the next turn).
      ctx.apply(self, { id: 'qq:qianggang', name: '搶槓', kind: 'buff', stats: { SPD_P: 0.1 }, turns: 2 }, self);
      // E6 虛心平意候梟盧: restore 1 Skill Point.
      if (eid(ctx, self) >= 6) ctx.changeSp(1);
      queueUnrelenting(ctx, self, main, mainMult);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: char.skills.skill?.sp ?? -1,
    keepTurn: true,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'skill');
      state.skillUsedThisTurn = true;
      // 行跡·爭番: the first skill cast restores 1 Skill Point.
      if (!state.firstSkillUsed) {
        state.firstSkillUsed = true;
        ctx.changeSp(1);
      }
      draw(ctx, self, sv(char, 'skill', l, 0));
      // 行跡·聽牌: +10% extra DMG per stack.
      ctx.apply(self, { id: 'qq:skill', name: '海底撈月', kind: 'buff', stats: { DMG_P: sv(char, 'skill', l, 1) + 0.1 }, maxStacks: sv(char, 'skill', l, 2), turns: 'turnEnd' }, self);
      // E4 帝垣翔鳞和绝张: 24% fixed chance to gain 不求人 until the end of the turn.
      if (eid(ctx, self) >= 4 && ctx.random() < 0.24) ctx.apply(self, { id: 'qq:e4', name: '不求人', kind: 'buff', turns: 'turnEnd' }, self);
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
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), 20, { dmgBoost: eid(ctx, self) >= 1 ? 0.1 : 0, name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      }
      // Gain 4 tiles of one random suit.
      const state = modState<State>(ctx, self, id);
      const suit = Math.min(2, Math.floor(ctx.random() * 3));
      state.tiles = [0, 0, 0];
      state.tiles[suit] = 4;
      ctx.note(`四么暗刻：獲得 4 張同花色瓊玉牌 [${state.tiles.join(', ')}]`);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '不求人',
    sp: 0,
    energy: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      const mult = state.pendingFua;
      state.pendingFua = 0;
      if (target === undefined || mult <= 0 || !ctx.alive(target)) return;
      ctx.attack(self, target, atkHit(el, 'fua', mult, 0, { name: '不求人' }), 'fua', '不求人');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 獨弈之樂: entering battle draws 2 tiles.
      draw(ctx, self, 2);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ tiles: [0, 0, 0], dark: false, skillUsedThisTurn: false, firstSkillUsed: false, pendingFua: 0 }),
    abilities: { basic, enhancedBasic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (ctx.status(self, 'qq:dark') !== undefined) return enemies.map((t) => ({ ability: 'enhancedBasic', targets: [t] }));
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.status(self, 'qq:dark') !== undefined) return { ability: 'enhancedBasic', targets: [enemies[0]] };
      const state = modState<State>(ctx, self, id);
      if (!state.skillUsedThisTurn && ctx.st.sp >= 1 && total(state) < 4) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      // Talent 帝垣瓊玉: at the start of every ally's turn draw 1 tile; at Qingque's own turn start, check 暗槓.
      if (event.type !== 'turnStart' || !ctx.alive(self)) return;
      const unitDef = ctx.def(event.unit);
      if (unitDef.side !== 'ally' || unitDef.summon) return;
      draw(ctx, self, 1);
      if (event.unit === self) {
        const state = modState<State>(ctx, self, id);
        state.skillUsedThisTurn = false;
        enterDarkIfReady(ctx, self);
      }
    },
  };
}

// =================================================================================================
// Fu Xuan (1208) — Preservation: 窮觀陣 damage sharing, 鑒知 buffs, 避厄 (team aura), self-heal
// =================================================================================================
export function fuxuanKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    matrixLeft: number;
    /** Remaining talent heal triggers (initial 1, max 2). */
    charges: number;
    /** E2: single-use lethal-damage prevention (also covers all lethal hits in the same action). */
    e2Used: boolean;
    e2Turn: number;
    /** 行跡·六壬兆堪: one control-resist charge per matrix (reset when a matrix opens). */
    sixrenUsed: boolean;
    sixrenTurn: number;
    /** E6: accumulated HP lost by allies this battle (capped at 120% of Fu Xuan's max HP). */
    accumLost: number;
  }
  // E3: Skill +2, Talent +2; E5: Ultimate +2, Basic +1.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const maxHpOf = (ctx: Ctx, self: number): number => ctx.unit(self).maxHp;

  const removeJianzhi = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    state.matrixLeft = 0;
    ctx.removeStatus(self, 'fx:matrix');
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'fx:jianzhi');
  };

  /** Open / refresh 【窮觀陣】 for `turns` of Fu Xuan's turns: 鑒知 on every ally. */
  const openMatrix = (ctx: Ctx, self: number, turns: number): void => {
    const state = modState<State>(ctx, self, id);
    const l = lv(ctx, self, 'skill');
    const fxMax = maxHpOf(ctx, self);
    state.matrixLeft = turns;
    state.sixrenUsed = false; // 六壬兆堪 reloads each time the matrix opens
    const stats: Stats = {
      HP_C: sv(char, 'skill', l, 3) * fxMax,
      CR: sv(char, 'skill', l, 4),
      ...(eid(ctx, self) >= 1 ? { CD: 0.3 } : {}),
    };
    if (ctx.status(self, 'fx:matrix') === undefined) {
      ctx.apply(self, { id: 'fx:matrix', name: '窮觀陣', kind: 'buff', turns, manualTurns: true }, self);
    } else {
      const m = ctx.status(self, 'fx:matrix')!;
      m.remaining = turns;
      m.manualTurns = true;
      ctx.touch(self);
    }
    for (const ally of ctx.alliesOf(self)) {
      const inst = ctx.status(ally, 'fx:jianzhi');
      if (inst) {
        inst.stats = { ...stats };
        inst.remaining = turns;
        inst.manualTurns = true;
        ctx.touch(ally);
      } else {
        ctx.apply(ally, { id: 'fx:jianzhi', name: '鑒知', kind: 'buff', stats: { ...stats }, turns, manualTurns: true }, self);
      }
    }
    ctx.note(`窮觀陣展開（剩餘 ${turns} 回合）：我方全體獲得鑒知`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const mult = sv(char, 'basic', lv(ctx, self, 'basic'), 0);
      ctx.attack(self, target, { element: el, kind: 'basic', scaling: { HP: mult }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const had = ctx.status(self, 'fx:matrix') !== undefined;
      openMatrix(ctx, self, sv(char, 'skill', l, 2));
      // 行跡·太乙式盤: recasting the Skill while 窮觀陣 is already open restores 20 Energy.
      if (had) ctx.gainEnergy(self, 20, '行跡·太乙式盤');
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
      const state = modState<State>(ctx, self, id);
      const fxMax = maxHpOf(ctx, self);
      const ultMult = sv(char, 'ult', l, 0);
      // E6: the ultimate's damage increases by a flat amount equal to 200% of the accumulated HP
      // lost this battle (not a DMG% multiplier), added to the HP-scaled base damage.
      const e6Base = eid(ctx, self) >= 6 ? 2 * state.accumLost : 0;
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(
          self,
          enemies,
          {
            element: el,
            kind: 'ult',
            ...(e6Base > 0 ? { baseOverride: fxMax * ultMult + e6Base } : { scaling: { HP: ultMult } }),
            toughness: char.skills.ult?.toughness ?? 20,
            name: char.skills.ult?.name,
          },
          'ult',
          char.skills.ult?.name,
        );
      }
      // 行跡·遁甲星輿: heal other allies for 5% of Fu Xuan's max HP + 133.
      for (const ally of ctx.alliesOf(self)) {
        if (ally !== self && ctx.alive(ally)) ctx.heal(self, ally, {}, 0.05 * fxMax + 133);
      }
      // Talent: +1 heal trigger (max 2).
      state.charges = Math.min(2, state.charges + 1);
      if (eid(ctx, self) >= 6) state.accumLost = 0;
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Entering battle with the technique opens 窮觀陣 for 2 turns.
      openMatrix(ctx, self, 2);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ matrixLeft: 0, charges: 1, e2Used: false, e2Turn: -1, sixrenUsed: false, sixrenTurn: -1, accumLost: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const state = modState<State>(ctx, self, id);
      if (ctx.st.sp >= 1 && state.matrixLeft <= 1) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    /** 窮觀陣: 65% of damage aimed at another ally (before its shield) is shared with Fu Xuan. */
    sharedDamage: (ctx, self, target, _amount, _hit) => {
      const state = modState<State>(ctx, self, id);
      if (state.matrixLeft <= 0 || !ctx.alive(self)) return 0;
      if (ctx.def(target).side !== 'ally' || ctx.def(target).summon) return 0;
      return sv(char, 'skill', lv(ctx, self, 'skill'), 0);
    },
    /** E2 柔兆: while the matrix is open, lethal damage to allies in one action is prevented once per battle. */
    preventDeath: (ctx, self, target) => {
      if (eid(ctx, self) < 2 || ctx.status(self, 'fx:matrix') === undefined || !ctx.alive(self)) return false;
      const state = modState<State>(ctx, self, id);
      if (state.e2Used && state.e2Turn !== ctx.st.turnSeq) return false;
      if (!state.e2Used || state.e2Turn !== ctx.st.turnSeq) {
        state.e2Used = true;
        state.e2Turn = ctx.st.turnSeq;
        ctx.note('星魂2·柔兆：本次行動中我方受到致命傷害的目標不會倒下');
      }
      const t = ctx.unit(target);
      ctx.heal(self, target, {}, 0.7 * t.maxHp);
      return true;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'turnStart' && !event.extra && event.unit === self && ctx.alive(self)) {
        // 窮觀陣 ticks down at the start of Fu Xuan's own natural turns.
        if (state.matrixLeft > 0) {
          state.matrixLeft -= 1;
          if (state.matrixLeft <= 0) {
            removeJianzhi(ctx, self);
            ctx.note('符玄的【窮觀陣】結束');
          } else {
            setManualRemaining(ctx, self, 'fx:matrix', state.matrixLeft);
            for (let i = 0; i < ctx.count(); i++) setManualRemaining(ctx, i, 'fx:jianzhi', state.matrixLeft);
          }
        }
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        removeJianzhi(ctx, self);
        return;
      }
      if (event.type === 'damage' && event.amount > 0) {
        // E6: accumulate HP lost by all allies this battle (cap 120% of Fu Xuan's max HP).
        if (eid(ctx, self) >= 6 && ctx.def(event.target).side === 'ally' && !ctx.def(event.target).summon) {
          state.accumLost = Math.min(1.2 * maxHpOf(ctx, self), state.accumLost + event.amount);
        }
        // Talent 乾清坤夷，否極泰來: at or below 50% HP, consume a charge to heal 90% of lost HP (never on a lethal hit).
        if (event.target === self && ctx.alive(self) && state.charges > 0) {
          const u = ctx.unit(self);
          if (u.hp > 0 && u.hp / Math.max(1, u.maxHp) <= sv(char, 'talent', lv(ctx, self, 'talent'), 1)) {
            state.charges -= 1;
            const l = lv(ctx, self, 'talent');
            const lost = u.maxHp - u.hp;
            ctx.heal(self, self, {}, lost * sv(char, 'talent', l, 2));
            ctx.note(`符玄天賦回血：消耗 1 次觸發（剩餘 ${state.charges}/2）`);
          }
        }
        return;
      }
      // E4 格澤: while the matrix is open, when another ally is attacked, Fu Xuan gains 5 Energy.
      if (event.type === 'afterAttack' && eid(ctx, self) >= 4 && ctx.alive(self) && state.matrixLeft > 0 && ctx.def(event.unit).side === 'enemy') {
        if (event.targets.some((t) => t !== self && ctx.def(t).side === 'ally' && !ctx.def(t).summon)) {
          ctx.gainEnergy(self, 5, '星魂4·格澤');
        }
      }
    },
  };
}
// =================================================================================================
// Huohuo (1217) — Abundance: 禳命 healing aura on ally turn starts / ultimates, energy restore ult
// =================================================================================================
/** Neighbouring allied targets of `target` in lineup order (living characters + active memosprites). */
function adjacentAllies(ctx: Ctx, self: number, target: number): number[] {
  const list = ctx.teamTargetsOf(self);
  const at = list.indexOf(target);
  if (at < 0) return [];
  const out: number[] = [];
  if (at > 0) out.push(list[at - 1]);
  if (at < list.length - 1) out.push(list[at + 1]);
  return out;
}

export function huohuoKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  interface State {
    renlingLeft: number;
    cleanseLeft: number;
    e2Uses: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const pTable = (ctx: Ctx, self: number, kind: SkillKind): number[][] =>
    (isEnh(ctx, self) ? char.enhanced?.skills[kind]?.params : char.skills[kind]?.params) ?? [];

  const refreshAllies = (ctx: Ctx): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.touch(i);
  };
  const gainRenling = (ctx: Ctx, self: number, turns: number): void => {
    const state = modState<State>(ctx, self, id);
    state.renlingLeft = turns + (eid(ctx, self) >= 1 ? 1 : 0); // E1 extends 禳命 by 1 turn
    state.cleanseLeft = 6;
    // 持續回合由藿藿自己的回合開始管理（見 turnStart）；UI 顯示剩餘回合。
    ctx.apply(self, { id: 'huo:renling', name: '禳命', kind: 'buff', turns: state.renlingLeft, manualTurns: true }, self);
    refreshAllies(ctx); // the E1 team SPD aura depends on 禳命
    ctx.note(`藿藿獲得【禳命】（剩餘 ${state.renlingLeft} 回合，淨化次數 ${state.cleanseLeft}）`);
  };
  /** Healing bonus: E4 (+up to 80% at low HP) and enhanced E1 (+20% while 禳命 is active). */
  const healBonus = (ctx: Ctx, self: number, target: number): number => {
    let bonus = 0;
    if (eid(ctx, self) >= 4) {
      const u = ctx.unit(target);
      if (u.maxHp > 0) bonus += 0.8 * Math.max(0, Math.min(1, 1 - u.hp / u.maxHp));
    }
    if (isEnh(ctx, self) && eid(ctx, self) >= 1 && ctx.status(self, 'huo:renling') !== undefined) bonus += 0.2;
    return bonus;
  };
  /** One heal from Huohuo's skill / talent. `talent` heals also consume a cleanse charge and trigger A3. */
  const healAlly = (ctx: Ctx, self: number, target: number, ratio: number, flat: number, talent: boolean): number => {
    if (!ctx.alive(target)) return 0;
    const maxHp = ctx.unit(self).maxHp;
    const healed = ctx.heal(self, target, {}, ratio * maxHp + flat, healBonus(ctx, self, target));
    if (eid(ctx, self) >= 6) ctx.apply(target, { id: 'huo:e6', name: '同休共戚', kind: 'buff', stats: { DMG_P: 0.5 }, turns: 2 }, self);
    if (talent) {
      const state = modState<State>(ctx, self, id);
      // 「解除該目標1個負面效果，該效果可以觸發6次」：次數只在實際解除負面效果時消耗，
      // 目標沒有負面效果時治療照常但不浪費次數。
      if (state.cleanseLeft > 0 && cleanseOne(ctx, target)) state.cleanseLeft -= 1;
      // 行跡·怯懼應激: +1 Energy each time the talent heals an ally.
      if (ctx.alive(self)) ctx.gainEnergy(self, 1, '行跡·怯懼應激');
    }
    return healed;
  };
  /** 禳命 trigger: an ally starts a turn or uses an ultimate. */
  const talentHeal = (ctx: Ctx, self: number, unit: number): void => {
    if (!ctx.alive(self) || ctx.status(self, 'huo:renling') === undefined) return;
    const state = modState<State>(ctx, self, id);
    if (state.renlingLeft <= 0) return;
    const enh = isEnh(ctx, self);
    const l = lv(ctx, self, 'talent');
    const p = pTable(ctx, self, 'talent');
    const ratio = enh ? svp(p, l, 0) : sv(char, 'talent', l, 2);
    const flat = enh ? svp(p, l, 1) : sv(char, 'talent', l, 4);
    const allies = ctx.teamTargetsOf(self);
    const lowAllies = (): number[] =>
      allies.filter((a) => {
        const u = ctx.unit(a);
        return u.hp > 0 && u.hp / Math.max(1, u.maxHp) <= 0.5 + 1e-9;
      });
    // 未加強「同時」：≤50% 的目標在觸發當下判定，低血量的觸發者會同時吃到兩次治療。
    const simultaneous = enh ? [] : lowAllies();
    healAlly(ctx, self, unit, ratio, flat, true);
    if (enh) {
      // 加強：also heal the ally with the lowest HP percentage (if different from the triggering ally).
      let low = -1;
      let lowRatio = Number.POSITIVE_INFINITY;
      for (const a of allies) {
        const u = ctx.unit(a);
        const rr = u.hp / Math.max(1, u.maxHp);
        if (rr < lowRatio - 1e-12) {
          lowRatio = rr;
          low = a;
        }
      }
      if (low >= 0 && low !== unit) healAlly(ctx, self, low, ratio, flat, true);
    }
    // 未加強：治療觸發者「同時」對 ≤50% 的目標各回復一次；加強「隨後」：先結算上述治療再判定 ≤50%。
    for (const a of enh ? lowAllies() : simultaneous) healAlly(ctx, self, a, ratio, flat, true);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, { element: 'Wind', kind: 'basic', scaling: { HP: svp(pTable(ctx, self, 'basic'), lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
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
      const p = pTable(ctx, self, 'skill');
      const main = targets[0] ?? self;
      if (ctx.alive(main)) {
        cleanseOne(ctx, main);
        healAlly(ctx, self, main, svp(p, l, 0), svp(p, l, 1), false);
      }
      for (const a of adjacentAllies(ctx, self, main)) {
        if (ctx.alive(a)) healAlly(ctx, self, a, svp(p, l, 2), svp(p, l, 3), false);
      }
      gainRenling(ctx, self, isEnh(ctx, self) ? 3 : 2);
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
      const p = pTable(ctx, self, 'ult');
      const energyRatio = svp(p, l, 0);
      const atkBoost = svp(p, l, 1);
      const turns = isEnh(ctx, self) ? 2 : sv(char, 'ult', l, 2);
      const enh = isEnh(ctx, self);
      for (const ally of ctx.teamTargetsOf(self)) {
        if (ally === self) continue;
        if (ctx.def(ally).maxEnergy > 0) {
          ctx.restoreEnergy(ally, energyRatio * ctx.def(ally).maxEnergy, '藿藿終結技');
        }
        // 加強 貞凶之命: allies with max Energy ≥160 (real Energy gauge only) gain an extra +24% ATK.
        const extra = enh && hasEnergyGauge(ctx.def(ally)) && ctx.def(ally).maxEnergy >= 160 ? 0.24 : 0;
        ctx.apply(ally, { id: 'huo:ult', name: '尾巴•遣神役鬼', kind: 'buff', stats: { ATK_P: atkBoost + extra }, turns }, self);
      }
      if (enh) gainRenling(ctx, self, 3); // 加強：終結技後也獲得/刷新禳命
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      for (const t of ctx.enemiesOf(self)) {
        tryDebuff(ctx, self, t, { id: 'huo:tech', name: '魄散', kind: 'debuff', stats: { ATK_P: -0.25 }, turns: 2 }, 1.0);
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ renlingLeft: 0, cleanseLeft: 0, e2Uses: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.teamTargetsOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const state = modState<State>(ctx, self, id);
        const team = ctx.teamTargetsOf(self);
        // 1. Emergency cleanse: immediately dispel control debuffs on allied targets (highest ATK first).
        const controlled = team.filter((a) => ctx.unit(a).statuses.some((s) => s.kind === 'control' && !s.uncleanseable));
        if (controlled.length > 0) {
          controlled.sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0));
          return { ability: 'skill', targets: [controlled[0]] };
        }
        // 2. Low-HP healing (including active memosprites).
        let low = self;
        let lowRatio = Number.POSITIVE_INFINITY;
        for (const a of team) {
          const u = ctx.unit(a);
          const r = u.hp / Math.max(1, u.maxHp);
          if (r < lowRatio) {
            lowRatio = r;
            low = a;
          }
        }
        if (lowRatio < HEAL_SKILL_THRESHOLD) return { ability: 'skill', targets: [low] };
        // 3. Refresh 【禳命】 when expired so passive healing/cleansing and E1/E2/E6 buffs stay up.
        if (state.renlingLeft <= 0 || ctx.status(self, 'huo:renling') === undefined) {
          const target = lowRatio < 1 - 1e-6 ? low : (team[Math.min(1, team.length - 1)] ?? self);
          return { ability: 'skill', targets: [target] };
        }
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    /** 行跡·貞凶之命: 35% chance to resist control effects. */
    immune: (ctx, _self, spec) => spec.kind === 'control' && ctx.random() < 0.35,
    /** E2 判官書符: while 禳命 is active, lethal damage heals 50% max HP and shortens 禳命 by 1 (2 uses per battle). */
    preventDeath: (ctx, self, target) => {
      if (eid(ctx, self) < 2 || ctx.status(self, 'huo:renling') === undefined) return false;
      const state = modState<State>(ctx, self, id);
      if (state.e2Uses >= 2 || state.renlingLeft <= 0) return false;
      state.e2Uses += 1;
      state.renlingLeft -= 1;
      if (state.renlingLeft <= 0) ctx.removeStatus(self, 'huo:renling');
      else setManualRemaining(ctx, self, 'huo:renling', state.renlingLeft);
      refreshAllies(ctx);
      const t = ctx.unit(target);
      ctx.heal(self, target, {}, 0.5 * t.maxHp);
      ctx.note(`星魂2·判官書符：${ctx.def(target).name} 免於倒下並回復 50% 生命（禳命 −1，已觸發 ${state.e2Uses}/2）`);
      return true;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        // 行跡·不敢自專: base 禳命 1 turn; enhanced restores 30 Energy and 禳命 2 turns.
        if (isEnh(ctx, self)) {
          ctx.restoreEnergy(self, 30, '行跡·不敢自專（加強）');
          gainRenling(ctx, self, 2);
        } else {
          gainRenling(ctx, self, 1);
        }
        return;
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'turnStart' && !event.extra && event.unit === self && state.renlingLeft > 0) {
        // 禳命 ticks down at the start of Huohuo's own natural turns (not extra turns).
        state.renlingLeft -= 1;
        if (state.renlingLeft <= 0) {
          ctx.removeStatus(self, 'huo:renling');
          refreshAllies(ctx);
          ctx.note('藿藿的【禳命】結束');
        } else setManualRemaining(ctx, self, 'huo:renling', state.renlingLeft);
      }
      if (event.type === 'unitDown' && event.unit === self) {
        refreshAllies(ctx);
        return;
      }
      if (event.type === 'turnStart' || event.type === 'ult') {
        const def = ctx.def(event.unit);
        if (def.side === 'ally' && (!def.summon || def.memosprite)) talentHeal(ctx, self, event.unit);
      }
    },
  };
}

// =================================================================================================
// Silver Wolf (1006) — Nihility: weakness implant, DEF/res shred, random 缺陷 debuffs, AoE ult
// =================================================================================================
const ELEMENT_RES_PEN_KEY: Record<Element, string> = {
  Physical: 'Physical_RES_PEN',
  Fire: 'Fire_RES_PEN',
  Ice: 'Ice_RES_PEN',
  Lightning: 'Lightning_RES_PEN',
  Wind: 'Wind_RES_PEN',
  Quantum: 'Quantum_RES_PEN',
  Imaginary: 'Imaginary_RES_PEN',
};

/** Number of debuff-type statuses on `target` (each status instance counts once). */
function debuffCount(ctx: Ctx, target: number): number {
  return ctx.unit(target).statuses.filter((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control').length;
}

export function silverwolfKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const pTable = (ctx: Ctx, self: number, kind: SkillKind): number[][] =>
    (isEnh(ctx, self) ? char.enhanced?.skills[kind]?.params : char.skills[kind]?.params) ?? [];
  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua', 'technique']);

  /** 缺陷 types from the talent table (base: [ATK, DEF, SPD, chance, turns]; enhanced: [ATK, DEF, SPD, chance]). */
  const bugSpecs = (ctx: Ctx, self: number): StatusSpec[] => {
    const l = lv(ctx, self, 'talent');
    const p = pTable(ctx, self, 'talent');
    const enh = isEnh(ctx, self);
    const atkDown = enh ? svp(p, l, 0) : sv(char, 'talent', l, 0);
    const defDown = enh ? svp(p, l, 1) : sv(char, 'talent', l, 1);
    const spdDown = enh ? svp(p, l, 2) : sv(char, 'talent', l, 2);
    // 行跡·生成: defects last 1 extra turn (3 + 1 = 4 at talent Lv10).
    const turns = (enh ? 3 : sv(char, 'talent', l, 4)) + 1;
    return [
      { id: 'sw:bugAtk', name: '缺陷·攻擊降低', kind: 'debuff', stats: { ATK_P: -atkDown }, turns },
      { id: 'sw:bugDef', name: '缺陷·防禦降低', kind: 'debuff', stats: { DEF_P: -defDown }, turns },
      { id: 'sw:bugSpd', name: '缺陷·速度降低', kind: 'debuff', stats: { SPD_P: -spdDown }, turns },
    ];
  };
  const defectBaseChance = (ctx: Ctx, self: number): number => {
    const l = lv(ctx, self, 'talent');
    return isEnh(ctx, self) ? svp(pTable(ctx, self, 'talent'), l, 3) : sv(char, 'talent', l, 3);
  };
  /** Implant one random 缺陷 on `target` if the base-chance roll (× EHR × (1 − Effect RES)) succeeds. */
  const implantDefect = (ctx: Ctx, self: number, target: number, baseChance: number): boolean => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return false;
    if (!chance(ctx, debuffChance(ctx, self, target, baseChance))) return false;
    const specs = bugSpecs(ctx, self);
    const spec = specs[Math.min(specs.length - 1, Math.floor(ctx.random() * specs.length))];
    ctx.apply(target, spec, self);
    ctx.note(`植入缺陷：${spec.name}`);
    return true;
  };
  /** Skill weakness implant: replaces any Silver Wolf weakness already on the target (one per enemy). */
  const implantWeakness = (ctx: Ctx, self: number, target: number): Element | undefined => {
    const enemy = ctx.def(target).enemy;
    if (!enemy) return undefined;
    const l = lv(ctx, self, 'skill');
    const p = pTable(ctx, self, 'skill');
    const enh = isEnh(ctx, self);
    const baseChance = enh ? svp(p, l, 0) : sv(char, 'skill', l, 1);
    if (!chance(ctx, debuffChance(ctx, self, target, baseChance))) {
      ctx.note(`弱點植入未命中（機率 ${(debuffChance(ctx, self, target, baseChance) * 100).toFixed(0)}%）`);
      return undefined;
    }
    // Allied elements in lineup order (non-summon allies).
    const allyIdx: number[] = [];
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side === 'ally' && !d.summon) allyIdx.push(i);
    }
    const teamElements = Array.from(new Set(allyIdx.map((a) => ctx.def(a).element)));
    const u = ctx.unit(target);
    const existing = new Set<Element>([...enemy.weaknesses, ...u.extraWeaknesses]);
    const missing = teamElements.filter((e) => !existing.has(e));
    let pickEl: Element | undefined;
    if (enh) {
      // 加強：優先添加我方編隊 1 號位角色的屬性弱點。
      const preferred = allyIdx.length ? ctx.def(allyIdx[0]).element : teamElements[0];
      if (preferred && !existing.has(preferred)) pickEl = preferred;
      else if (missing.length) pickEl = missing[Math.min(missing.length - 1, Math.floor(ctx.random() * missing.length))];
      else pickEl = preferred;
    } else {
      const pool = missing.length ? missing : teamElements;
      pickEl = pool.length ? pool[Math.min(pool.length - 1, Math.floor(ctx.random() * pool.length))] : undefined;
    }
    if (!pickEl) return undefined;
    // Only Silver Wolf's own previous implant is replaced; weaknesses added by others (Firefly, Anaxa, Boothill...) stay via status reference-counting.
    const own = modState<{ implanted?: Record<string, string> }>(ctx, self, id);
    own.implanted ??= {};
    const prev = own.implanted[String(target)] as Element | undefined;
    own.implanted[String(target)] = pickEl;
    ctx.removeStatus(target, 'sw:weak', 'replace');
    // Drop Silver Wolf's previous implant unless another source (a status or a manual implant) still holds it.
    if (prev !== undefined && prev !== pickEl) {
      const otherHolds =
        (u.manualWeaknesses?.includes(prev) ?? false) ||
        u.statuses.some((s) => s.id !== 'sw:weak' && (s.implantedElements?.includes(prev) || (prev === 'Fire' && s.id === 'ff:weak')));
      if (!otherHolds) u.extraWeaknesses = u.extraWeaknesses.filter((e) => e !== prev);
    }
    const wasOriginal = enemy.weaknesses.includes(pickEl);
    if (!wasOriginal) {
      // The implanted weakness lowers that element's RES by 20% (not applied if it was an original weakness).
      ctx.apply(
        target,
        {
          id: 'sw:weak',
          name: '銀狼弱點·抗性降低',
          kind: 'debuff',
          stats: { [ELEMENT_RES_PEN_KEY[pickEl]]: 0.2 },
          turns: enh ? 3 : sv(char, 'skill', l, 2) + 1,
          implantedElements: [pickEl],
        },
        self,
      );
    }
    ctx.touch(target);
    ctx.note(`銀狼植入弱點：${pickEl}${wasOriginal ? '（原有弱點，不降抗）' : '（該屬性抗性降低 20%）'}`);
    return pickEl;
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const mult = svp(pTable(ctx, self, 'basic'), l, 0);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const enh = isEnh(ctx, self);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      implantWeakness(ctx, self, target);
      // All-type RES down (100% base chance). Base 旁注: +3% more when the target has ≥3 debuffs. Enhanced table has 13% at Lv10.
      let allRes = enh ? svp(pTable(ctx, self, 'skill'), l, 1) : sv(char, 'skill', l, 5);
      if (!enh && debuffCount(ctx, target) >= 3) allRes += 0.03;
      const allResTurns = enh ? 2 : sv(char, 'skill', l, 6);
      tryDebuff(ctx, self, target, { id: 'sw:allres', name: '全屬性抗性降低', kind: 'debuff', stats: { RES_PEN: allRes }, turns: allResTurns }, 1.0);
      const dmg = enh ? svp(pTable(ctx, self, 'skill'), l, 2) : sv(char, 'skill', l, 0);
      ctx.attack(self, target, atkHit(el, 'skill', dmg, char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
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
      const enh = isEnh(ctx, self);
      if (enh) {
        // 加強：敵方全體 120% 基礎機率防禦 −45% 3 回合，並對全體造成 380% 攻擊力量子傷害。
        const p = pTable(ctx, self, 'ult');
        const chanceBase = svp(p, l, 0);
        const defDown = svp(p, l, 1);
        const dmg = svp(p, l, 2);
        const enemies = ctx.enemiesOf(self);
        for (const t of enemies) {
          if (ctx.alive(t)) tryDebuff(ctx, self, t, { id: 'sw:defdown', name: '帳號封鎖', kind: 'debuff', stats: { DEF_P: -defDown }, turns: 3 }, chanceBase);
        }
        if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', dmg, char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      } else {
        const target = targets[0] ?? ctx.enemiesOf(self)[0];
        if (target === undefined) return;
        const dmg = sv(char, 'ult', l, 0);
        const chanceBase = sv(char, 'ult', l, 1);
        const defDown = sv(char, 'ult', l, 2);
        const turns = sv(char, 'ult', l, 3);
        if (ctx.alive(target)) {
          tryDebuff(ctx, self, target, { id: 'sw:defdown', name: '帳號封鎖', kind: 'debuff', stats: { DEF_P: -defDown }, turns }, chanceBase);
          if (ctx.alive(target)) ctx.attack(self, target, atkHit(el, 'ult', dmg, char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
        }
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // All enemies 80% ATK Quantum; toughness is reduced ignoring weakness, and a break triggers Quantum break effects.
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(self, enemies, { element: el, kind: 'technique', scaling: { ATK: 0.8 }, toughness: char.skills.technique?.toughness ?? 20, ignoreWeakness: true, name: char.skills.technique?.name }, 'technique', char.skills.technique?.name);
      }
    },
  };

  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break') return;
      // E6 重疊網絡: +20% DMG per debuff on the target, up to +100%.
      if (eid(ctx, self) >= 6) mods.dmgBoost += Math.min(1.0, 0.2 * debuffCount(ctx, target));
      // 加強 旁注: each 10% Effect Hit Rate gives +10% ATK (max +50%), applied as a base multiplier on ATK-scaled hits.
      if (isEnh(ctx, self) && hit.scaling?.ATK) {
        const s = ctx.stats(self);
        const ehr = s.EHR ?? 0;
        const boost = Math.min(0.5, Math.floor(ehr / 0.1 + 1e-9) * 0.1);
        const atk = s.ATK ?? 0;
        if (boost > 0 && atk > 0) {
          const baseAtk = ctx.def(self).base.ATK;
          mods.baseMult = (mods.baseMult ?? 1) * ((atk + boost * baseAtk) / atk);
        }
      }
    },
    on: (event, ctx, self) => {
      if (event.type === 'battleStart') {
        // 加強 行跡·注入: immediately restore 20 Energy at battle start.
        if (isEnh(ctx, self)) ctx.restoreEnergy(self, 20, '行跡·注入（加強）');
        // E2 僵尸网络: enemies enter battle with −20% Effect RES.
        if (eid(ctx, self) >= 2) {
          for (const t of ctx.enemiesOf(self)) ctx.apply(t, { id: 'sw:e2', name: '殭屍網絡', kind: 'debuff', stats: { EFFECT_RES_DOWN: 0.2 } }, self);
        }
        return;
      }
      if (event.type === 'turnStart' && event.unit === self && ctx.alive(self) && isEnh(ctx, self)) {
        // 加強 行跡·注入: restore 5 Energy at the start of Silver Wolf's own turns.
        ctx.restoreEnergy(self, 5, '行跡·注入（加強）');
      }
      if (event.type === 'waveStart' || event.type === 'enemyEnter') {
        if (eid(ctx, self) >= 2) {
          for (const t of ctx.enemiesOf(self)) {
            if (ctx.status(t, 'sw:e2') === undefined) ctx.apply(t, { id: 'sw:e2', name: '殭屍網絡', kind: 'debuff', stats: { EFFECT_RES_DOWN: 0.2 } }, self);
          }
        }
        return;
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'afterAttack' && event.unit === self && ATTACK_KINDS.has(event.kind)) {
        // Talent: each attack has a base chance to implant a random 缺陷 on every enemy hit.
        const baseChance = defectBaseChance(ctx, self);
        for (const t of event.targets) {
          if (ctx.alive(t) && ctx.isEnemy(t)) implantDefect(ctx, self, t, baseChance);
        }
        if (event.kind === 'ult') {
          // E1 社會工程 / E4 反彈端口: count debuffs on the targets hit (max 5 triggers per ultimate).
          let count = 0;
          for (const t of event.targets) if (ctx.alive(t) && ctx.isEnemy(t)) count += debuffCount(ctx, t);
          count = Math.min(5, count);
          if (eid(ctx, self) >= 1 && count > 0) ctx.restoreEnergy(self, 7 * count, '星魂1·社會工程');
          if (eid(ctx, self) >= 4 && count > 0) {
            let left = count;
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
              const n = Math.min(left, debuffCount(ctx, t));
              for (let k = 0; k < n; k++) ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.2 }, name: '反彈端口' });
              left -= n;
              if (left <= 0) break;
            }
          }
        }
        return;
      }
      if (event.type === 'break' && ctx.isEnemy(event.target)) {
        // 行跡·生成: breaking a weakness has a base chance to implant a random 缺陷 (65% base, 100% enhanced).
        if (ctx.alive(event.target)) implantDefect(ctx, self, event.target, isEnh(ctx, self) ? 1.0 : 0.65);
        return;
      }
      if (event.type === 'statusRemoved' && event.id === 'sw:weak' && event.reason === 'expire') {
        const own = modState<{ implanted?: Record<string, string> }>(ctx, self, id);
        if (own.implanted) delete own.implanted[String(event.target)];
        return;
      }
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && isEnh(ctx, self)) {
        // 加強天賦：被消滅時，銀狼添加的弱點轉移給存活且未被銀狼添加弱點的敵人（優先精英及以上）。
        const dead = ctx.unit(event.unit);
        const own = modState<{ implanted?: Record<string, string> }>(ctx, self, id);
        const tracked = own.implanted?.[String(event.unit)] as Element | undefined;
        const chosen = tracked ?? dead.extraWeaknesses[0];
        if (!chosen) return;
        const hasImplantMap = own.implanted !== undefined && Object.keys(own.implanted).length > 0;
        if (own.implanted) delete own.implanted[String(event.unit)];
        dead.extraWeaknesses = dead.extraWeaknesses.filter((e) => e !== chosen);
        let best = -1;
        let bestScore = -1;
        for (let i = 0; i < ctx.count(); i++) {
          if (i === event.unit || !ctx.alive(i) || !ctx.isEnemy(i)) continue;
          const u = ctx.unit(i);
          const alreadyHasSw = hasImplantMap ? own.implanted?.[String(i)] !== undefined : u.extraWeaknesses.length > 0;
          if (alreadyHasSw) continue;
          const rank = ctx.def(i).enemy?.rank;
          const score = rank === 'boss' ? 2 : rank === 'elite' ? 1 : 0;
          if (score > bestScore) {
            bestScore = score;
            best = i;
          }
        }
        if (best < 0) return;
        own.implanted ??= {};
        own.implanted[String(best)] = chosen;
        ctx.removeStatus(best, 'sw:weak', 'replace');
        const enemy = ctx.def(best).enemy;
        if (enemy && !enemy.weaknesses.includes(chosen)) {
          ctx.apply(
            best,
            {
              id: 'sw:weak',
              name: '銀狼弱點·抗性降低',
              kind: 'debuff',
              stats: { [ELEMENT_RES_PEN_KEY[chosen]]: 0.2 },
              turns: 3,
              implantedElements: [chosen],
            },
            self,
          );
        }
        ctx.touch(best);
        ctx.note(`弱點轉移：${chosen} → ${ctx.def(best).name}`);
      }
    },
  };
}

// =================================================================================================
// Topaz & Numby (1112) — Hunt: 負債證明 (follow-up vulnerability), Numby summon advanced by FUAs
// =================================================================================================
const TOPAZ_NUMBY_ID = 'topaz-numby';
interface TopazState {
  /** Remaining enhanced Numby attacks of 漲幅驚人！. */
  windfall: number;
  /** 秘技: first Numby attack restores 60 Energy to Topaz. */
  tech: boolean;
}

export function topazKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const numbyOf = (ctx: Ctx, self: number): number => {
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.summon && d.master === self && d.kit.id === TOPAZ_NUMBY_ID) return i;
    }
    return -1;
  };
  /** Apply 負債證明 to `target` (only the newest target keeps it; older marks and E1 stacks are removed). */
  const applyDebt = (ctx: Ctx, self: number, target: number): void => {
    for (const e of ctx.enemiesOf(self)) {
      if (e === target) continue;
      ctx.removeStatus(e, 'topaz:debt');
      ctx.removeStatus(e, 'topaz:e1');
    }
    ctx.apply(target, { id: 'topaz:debt', name: '負債證明', kind: 'debuff', stats: { FUA_VULN: sv(char, 'skill', lv(ctx, self, 'skill'), 1) }, durationLabel: '僅最新目標' }, self);
  };
  const ensureDebt = (ctx: Ctx, self: number): void => {
    const enemies = ctx.enemiesOf(self);
    if (enemies.length === 0) return;
    if (enemies.some((t) => ctx.status(t, 'topaz:debt') !== undefined)) return;
    const t = randomFoe(ctx, self);
    if (t >= 0) applyDebt(ctx, self, t);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      // 行跡·透支: Basic ATK damage counts as a follow-up attack.
      ctx.attack(self, target, atkHit(el, 'fua', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10, { name: char.skills.basic?.name }), 'fua', char.skills.basic?.name);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      applyDebt(ctx, self, target);
      // Numby attacks the marked target; this damage is a follow-up attack.
      ctx.attack(self, target, atkHit(el, 'fua', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20, { name: '支付困難？·帳帳' }), 'fua', '支付困難？·帳帳');
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const state = modState<TopazState>(ctx, self, id);
      state.windfall = 2 + (eid(ctx, self) >= 6 ? 1 : 0);
      ctx.note(`帳帳進入【漲幅驚人！】（${state.windfall} 次攻擊，傷害倍率提高 ${(sv(char, 'ult', lv(ctx, self, 'ult'), 0) * 100).toFixed(0)}%、暴擊傷害 +${(sv(char, 'ult', lv(ctx, self, 'ult'), 1) * 100).toFixed(0)}%）`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const state = modState<TopazState>(ctx, self, id);
      state.tech = true;
      ctx.note('秘技：下一次戰鬥中帳帳首次攻擊後，托帕恢復 60 點能量');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TopazState => ({ windfall: 0, tech: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break') return;
      // 行跡·金融動盪: Topaz and Numby deal +15% DMG to enemies with a Fire weakness (including implanted ones).
      const enemy = ctx.def(target).enemy;
      const fireWeak = (enemy?.weaknesses.includes('Fire') ?? false) || ctx.unit(target).extraWeaknesses.includes('Fire');
      if (fireWeak) mods.dmgBoost += 0.15;
    },
    on: (event, ctx, self) => {
      const state = modState<TopazState>(ctx, self, id);
      const numby = numbyOf(ctx, self);
      if (event.type === 'turnStart') {
        const def = ctx.def(event.unit);
        if (def.side === 'ally' && !def.summon) ensureDebt(ctx, self);
        // E4 敏捷處理: at the start of Numby's own turn, Topaz's action advances by 20%.
        if (numby >= 0 && event.unit === numby && eid(ctx, self) >= 4) ctx.advance(self, 0.2);
        return;
      }
      if (event.type === 'beforeAttack' && ctx.def(event.unit).side === 'ally') {
        ensureDebt(ctx, self);
        return;
      }
      if (event.type !== 'afterAttack' || ctx.def(event.unit).side !== 'ally') return;
      // 負債證明: follow-up attacks on the marked enemy advance Numby 50% (never during Numby's own
      // turn); while 【漲幅驚人！】 is active, Basic/Skill/Ultimate attacks on it do so as well.
      const debtHit = event.targets.filter((t) => ctx.isEnemy(t) && ctx.alive(t) && ctx.status(t, 'topaz:debt') !== undefined);
      const isFua = event.kind === 'fua';
      const windfallAdvance = state.windfall > 0 && (event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult');
      if (debtHit.length) {
        if ((isFua || windfallAdvance) && numby >= 0 && ctx.st.current !== numby) ctx.advance(numby, 0.5);
        // E1 未來市場: applies on follow-up attacks only.
        if (isFua && eid(ctx, self) >= 1) {
          for (const t of debtHit) ctx.apply(t, { id: 'topaz:e1', name: '被執行', kind: 'debuff', stats: { CD_TAKEN: 0.25 }, maxStacks: 2 }, self);
        }
      }
      // Aftermath of Numby's own turn attack: 秘技 energy, E2 Energy.
      if (numby >= 0 && ctx.st.current === numby && event.unit === self) {
        if (state.tech) {
          state.tech = false;
          ctx.restoreEnergy(self, 60, '秘技·討債');
        }
        if (eid(ctx, self) >= 2) ctx.gainEnergy(self, 5, '星魂2·善意收購');
      }
    },
  };
}

/** Numby (帳帳): a summon with 80 SPD that attacks on its own turns. */
export function topazNumbyDef(masterIndex: number, level: number, topazChar: CharacterData): UnitDef {
  const kit: Kit = {
    id: TOPAZ_NUMBY_ID,
    name: '帳帳',
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '帳帳·撲擊',
        sp: 0,
        energy: 0,
        use: (ctx, numby) => {
          const master = ctx.def(numby).master!;
          const state = modState<TopazState>(ctx, master, 'char:1112');
          const e = eid(ctx, master);
          const enemies = ctx.enemiesOf(master);
          if (enemies.length === 0) return;
          // Target the 負債證明 holder; if none, mark a random enemy first.
          let target = enemies.find((t) => ctx.status(t, 'topaz:debt') !== undefined) ?? -1;
          if (target < 0) {
            target = enemies[Math.min(enemies.length - 1, Math.floor(ctx.random() * enemies.length))];
            const skillLv = Math.min(15, skLevel(ctx, master, topazChar, 'skill') + (e >= 3 ? 2 : 0));
            ctx.apply(target, { id: 'topaz:debt', name: '負債證明', kind: 'debuff', stats: { FUA_VULN: svp(topazChar.skills.skill?.params, skillLv, 1) }, durationLabel: '僅最新目標' }, master);
          }
          const talentLv = Math.min(15, skLevel(ctx, master, topazChar, 'talent') + (e >= 5 ? 2 : 0));
          let mult = svp(topazChar.skills.talent?.params, talentLv, 1);
          let critDmg = 0;
          let resPen = 0;
          let windfall = false;
          if (state.windfall > 0) {
            // 漲幅驚人！: damage multiplier increases additively (150% + 150% = 300% at Lv10), +25% CRIT DMG.
            const ultLv = Math.min(15, skLevel(ctx, master, topazChar, 'ult') + (e >= 5 ? 2 : 0));
            mult += svp(topazChar.skills.ult?.params, ultLv, 0);
            critDmg += svp(topazChar.skills.ult?.params, ultLv, 1);
            if (e >= 6) resPen += 0.1; // E6: 10% Fire RES PEN during 漲幅驚人！
            state.windfall -= 1;
            windfall = true;
          }
          ctx.attack(
            master,
            target,
            atkHit('Fire', 'fua', mult, topazChar.skills.talent?.toughness ?? 10, {
              ...(critDmg ? { critDmg } : {}),
              ...(resPen ? { resPen } : {}),
              name: windfall ? '漲幅驚人！·帳帳' : '帳帳',
            }),
            'fua',
            windfall ? '漲幅驚人！' : '帳帳',
          );
          if (windfall) {
            // 行跡·技術性調整: while in 漲幅驚人！, each Numby attack restores 10 Energy to Topaz.
            ctx.gainEnergy(master, 10, '行跡·技術性調整');
            if (state.windfall <= 0) ctx.note('帳帳退出【漲幅驚人！】');
          }
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `topaz-numby:${masterIndex}`,
    name: '帳帳',
    side: 'ally',
    order: 102 + masterIndex,
    element: 'Fire',
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 80 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    master: masterIndex,
    kit,
  };
}

// =================================================================================================
// Luocha (1203) — Abundance: auto-triggered skill heals, 白花之刻 stacks → 結界 field healing aura
// =================================================================================================
export function luochaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    /** 白花之刻 stacks (0–2). */
    flowers: number;
    /** Remaining turns of the 結界 field. */
    fieldLeft: number;
    /** Turns until the automatic skill trigger is ready again. */
    autoCd: number;
    tech: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const ATTACK_KINDS = new Set(['basic', 'skill', 'ult', 'fua', 'technique']);
  const refreshAllies = (ctx: Ctx): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.touch(i);
  };
  const closeField = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    state.fieldLeft = 0;
    ctx.removeStatus(self, 'luo:field');
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'luo:weak');
    refreshAllies(ctx); // E1 team ATK aura depends on the field
    ctx.note('羅剎的結界結束');
  };
  const openField = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const l = lv(ctx, self, 'talent');
    state.fieldLeft = sv(char, 'talent', l, 2);
    ctx.apply(self, { id: 'luo:field', name: '生息的輪轉·結界', kind: 'buff', turns: state.fieldLeft, manualTurns: true }, self);
    for (const e of ctx.enemiesOf(self)) {
      // E4 荊冠審判: enemies inside the field are weakened (their damage dealt −12%).
      if (eid(ctx, self) >= 4) ctx.apply(e, { id: 'luo:weak', name: '虛弱', kind: 'debuff', stats: { WEAKEN: 0.12 }, turns: state.fieldLeft, manualTurns: true }, self);
    }
    refreshAllies(ctx);
    ctx.note(`羅剎展開結界（${state.fieldLeft} 回合）`);
  };
  const addFlower = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    state.flowers += n;
    if (state.flowers >= 2) {
      state.flowers -= 2;
      openField(ctx, self);
    } else {
      ctx.note(`白花之刻 ${state.flowers}/2`);
    }
  };
  /** The effect of the Skill: cleanse 1 debuff, heal (E2: +30% below 50% or a shield at ≥50%), +1 白花之刻. */
  const skillEffect = (ctx: Ctx, self: number, target: number): void => {
    if (ctx.alive(target)) {
      const l = lv(ctx, self, 'skill');
      const atk = ctx.stats(self).ATK ?? 0;
      cleanseOne(ctx, target);
      let bonus = 0;
      if (eid(ctx, self) >= 2) {
        const u = ctx.unit(target);
        if (u.maxHp > 0 && u.hp / u.maxHp < 0.5) bonus += 0.3; // E2: +30% healing below 50% HP
        else ctx.addShield(target, { id: 'luo:e2', name: '淨庭賜禮', amount: 0.18 * atk + 240, turns: 2, source: self });
      }
      ctx.heal(self, target, { ATK: sv(char, 'skill', l, 0) }, sv(char, 'skill', l, 1), bonus);
    }
    addFlower(ctx, self, 1);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      skillEffect(ctx, self, target);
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
      const enemies = ctx.enemiesOf(self);
      // 歸葬的遂願: remove 1 buff from all enemies before dealing Imaginary DMG.
      for (const t of enemies) {
        if (ctx.alive(t)) ctx.dispelBuff(t, 1);
      }
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      // E6 皆歸塵土: all-type RES −20% for 2 turns (100% fixed chance).
      if (eid(ctx, self) >= 6) {
        for (const t of enemies) if (ctx.alive(t)) ctx.apply(t, { id: 'luo:e6', name: '皆歸塵土', kind: 'debuff', stats: { RES_PEN: 0.2 }, turns: 2 }, self);
      }
      addFlower(ctx, self, 1);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 秘技: immediately triggers the talent at the start of the next battle.
      const state = modState<State>(ctx, self, id);
      state.tech = true;
      ctx.note('秘技：下一次戰鬥開始時立即展開結界');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ flowers: 0, fieldLeft: 0, autoCd: 0, tech: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.teamTargetsOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const team = ctx.teamTargetsOf(self);
        const controlled = team.filter((a) => ctx.unit(a).statuses.some((s) => s.kind === 'control' && !s.uncleanseable));
        if (controlled.length > 0) {
          controlled.sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0));
          return { ability: 'skill', targets: [controlled[0]] };
        }
        let low = self;
        let lowRatio = Number.POSITIVE_INFINITY;
        for (const a of team) {
          const u = ctx.unit(a);
          const r = u.hp / Math.max(1, u.maxHp);
          if (r < lowRatio) {
            lowRatio = r;
            low = a;
          }
        }
        if (lowRatio < HEAL_SKILL_THRESHOLD) return { ability: 'skill', targets: [low] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    /** 行跡·行過幽谷: 70% chance to resist control effects. */
    immune: (ctx, _self, spec) => spec.kind === 'control' && ctx.random() < 0.7,
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        if (state.tech) {
          state.tech = false;
          openField(ctx, self);
        }
        return;
      }
      if ((event.type === 'waveStart' || event.type === 'enemyEnter') && state.fieldLeft > 0 && eid(ctx, self) >= 4) {
        for (const e of ctx.enemiesOf(self)) {
          if (ctx.status(e, 'luo:weak') === undefined) {
            ctx.apply(e, { id: 'luo:weak', name: '虛弱', kind: 'debuff', stats: { WEAKEN: 0.12 }, turns: state.fieldLeft, manualTurns: true }, self);
          }
        }
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        closeField(ctx, self);
        return;
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'turnStart' && !event.extra && event.unit === self) {
        if (state.autoCd > 0) state.autoCd -= 1;
        if (state.fieldLeft > 0) {
          state.fieldLeft -= 1;
          if (state.fieldLeft <= 0) closeField(ctx, self);
          else {
            setManualRemaining(ctx, self, 'luo:field', state.fieldLeft);
            for (const e of ctx.enemiesOf(self)) {
              if (ctx.status(e, 'luo:weak')) setManualRemaining(ctx, e, 'luo:weak', state.fieldLeft);
            }
          }
        }
        return;
      }
      if (event.type === 'damage' && event.amount > 0) {
        const target = event.target;
        if (ctx.def(target).side === 'ally' && !ctx.def(target).summon && ctx.alive(target)) {
          const u = ctx.unit(target);
          // 當我方任意單體當前生命值 ≤50% → immediate free skill effect (2-turn cooldown).
          if (state.autoCd <= 0 && u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9) {
            const l = lv(ctx, self, 'skill');
            state.autoCd = sv(char, 'skill', l, 3);
            ctx.note(`羅剎自動觸發戰技效果：${ctx.def(target).name}（冷卻 ${state.autoCd} 回合）`);
            skillEffect(ctx, self, target);
          }
        }
        return;
      }
      if (event.type === 'afterAttack' && state.fieldLeft > 0 && ctx.def(event.unit).side === 'ally' && ATTACK_KINDS.has(event.kind)) {
        if (!event.targets.some((t) => ctx.isEnemy(t))) return;
        // 處於結界中的敵方目標受到我方攻擊後：攻擊者回復 18% 攻擊+240（每 Lv10），
        // 其餘我方回復 7% 攻擊+93（行跡·澆灌塵身）。
        const atk = ctx.stats(self).ATK ?? 0;
        const l = lv(ctx, self, 'talent');
        if (ctx.alive(event.unit)) ctx.heal(self, event.unit, {}, sv(char, 'talent', l, 1) * atk + sv(char, 'talent', l, 3));
        for (const ally of ctx.alliesOf(self)) {
          if (ally !== event.unit && ctx.alive(ally)) ctx.heal(self, ally, {}, 0.07 * atk + 93);
        }
      }
    },
  };
}

// =================================================================================================
// Bailu (1211) — Abundance: multi-heal skill, 生息 (heal on being attacked + damage reduction), revive
// =================================================================================================
export function bailuKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  interface State {
    /** Remaining 生息 heal triggers per ally (keyed by unit index string). */
    shenxiLeft: Record<string, number>;
    /** Number of lethal-hit revives used this battle (limit 1, +1 with E6). */
    reviveUsed: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const dmgReductionOf = (_ctx: Ctx): number => 0.1; // 行跡·鱗淵福澤: 生息 holders take 10% less DMG

  /** Heal one ally from Bailu's max HP; handles E2 bonus, A2 overheal max-HP buff and E4 skill stacks. */
  const healAlly = (ctx: Ctx, self: number, target: number, ratio: number, flat: number, fromSkill: boolean): number => {
    if (!ctx.alive(target)) return 0;
    const u = ctx.unit(target);
    const maxHp = ctx.unit(self).maxHp;
    const src = ctx.stats(self);
    const dst = ctx.stats(target);
    const bonus = eid(ctx, self) >= 2 && ctx.status(self, 'bailu:e2') !== undefined ? 0.15 : 0;
    const raw = (ratio * maxHp + flat) * (1 + (src.OHB ?? 0) + (dst.HEAL_RECEIVED ?? 0) + bonus);
    const missing = u.maxHp - u.hp;
    const healed = ctx.heal(self, target, {}, ratio * maxHp + flat, bonus);
    // 行跡·岐黃精義: overheal raises the target's max HP by 10% for 2 turns.
    if (ctx.alive(target) && raw > missing + 1e-9) {
      ctx.apply(target, { id: 'bailu:overheal', name: '岐黃精義', kind: 'buff', stats: { HP_P: 0.1 }, turns: 2 }, self);
    }
    // E4 肘後備急: each Skill heal gives the target +10% DMG (max 3 stacks, 2 turns).
    if (fromSkill && ctx.alive(target)) {
      ctx.apply(target, { id: 'bailu:e4', name: '肘後備急', kind: 'buff', stats: { DMG_P: 0.1 }, maxStacks: 3, turns: 2 }, self);
    }
    return healed;
  };
  /** Apply fresh 生息: 2 turns, 2 (+1 持明龍脈) heal triggers, 10% DMG reduction. */
  const applyShenxi = (ctx: Ctx, self: number, ally: number, turns: number): void => {
    const state = modState<State>(ctx, self, id);
    ctx.apply(ally, { id: 'bailu:shenxi', name: '生息', kind: 'buff', stats: { DMG_REDUCTION: dmgReductionOf(ctx) }, turns }, self);
    state.shenxiLeft[String(ally)] = 2 + 1; // 2 triggers + 行跡·持明龍脈 +1
  };
  const extendShenxi = (ctx: Ctx, ally: number): void => {
    const inst = ctx.status(ally, 'bailu:shenxi');
    if (!inst) return;
    inst.remaining = (inst.remaining ?? 0) + 1;
    ctx.touch(ally);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const main = targets[0] ?? self;
      const ratio = sv(char, 'skill', l, 0);
      const flat = sv(char, 'skill', l, 1);
      const decay = sv(char, 'skill', l, 2); // 15% lower per subsequent heal
      const count = sv(char, 'skill', l, 3); // 2 extra random heals
      healAlly(ctx, self, main, ratio, flat, true);
      const allies = ctx.alliesOf(self);
      for (let k = 1; k <= count; k++) {
        if (allies.length === 0) break;
        const t = allies[Math.min(allies.length - 1, Math.floor(ctx.random() * allies.length))];
        const mult = Math.pow(1 - decay, k);
        healAlly(ctx, self, t, ratio * mult, flat * mult, true);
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
      const l = lv(ctx, self, 'ult');
      const ratio = sv(char, 'ult', l, 0);
      const flat = sv(char, 'ult', l, 1);
      const duration = sv(char, 'ult', l, 2);
      const allies = ctx.alliesOf(self);
      for (const a of allies) healAlly(ctx, self, a, ratio, flat, false);
      // 生息: apply to allies without it; extend the duration of existing ones by 1 turn.
      for (const a of allies) {
        if (!ctx.alive(a)) continue;
        if (ctx.status(a, 'bailu:shenxi')) extendShenxi(ctx, a);
        else applyShenxi(ctx, self, a, duration);
      }
      // E2 壺中洞天雲螭眠: healing done +15% for 2 turns after the ultimate.
      if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'bailu:e2', name: '壺中洞天雲螭眠', kind: 'buff', turns: 2 }, self);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 秘技: all allies gain 生息 for 2 turns at battle start.
      for (const a of ctx.alliesOf(self)) applyShenxi(ctx, self, a, 2);
      ctx.note('秘技：戰鬥開始時我方全體獲得【生息】（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ shenxiLeft: {}, reviveUsed: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const { unit: low, ratio: lowRatio } = lowestAlly(ctx, self);
        if (lowRatio < HEAL_SKILL_THRESHOLD) return { ability: 'skill', targets: [low] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    /** Talent: when a teammate would be defeated, they survive and Bailu heals 18% max HP + 480 (1 per battle, +1 with E6). */
    preventDeath: (ctx, self, target) => {
      if (target === self) return false;
      const state = modState<State>(ctx, self, id);
      const limit = 1 + (eid(ctx, self) >= 6 ? 1 : 0);
      if (state.reviveUsed >= limit) return false;
      state.reviveUsed += 1;
      const l = lv(ctx, self, 'talent');
      const maxHp = ctx.unit(self).maxHp;
      ctx.heal(self, target, {}, sv(char, 'talent', l, 2) * maxHp + sv(char, 'talent', l, 3));
      ctx.note(`天賦·奔走懸壺濟世長：${ctx.def(target).name} 免於倒下並回復生命（已觸發 ${state.reviveUsed}/${limit}）`);
      return true;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (!ctx.alive(self)) return;
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy') {
        // 生息: allies holding it are healed when attacked (up to their trigger count).
        for (const t of event.targets) {
          if (ctx.def(t).side !== 'ally' || ctx.def(t).summon || !ctx.alive(t)) continue;
          if (ctx.status(t, 'bailu:shenxi') === undefined) continue;
          const key = String(t);
          const left = state.shenxiLeft[key] ?? 0;
          if (left <= 0) continue;
          state.shenxiLeft[key] = left - 1;
          const l = lv(ctx, self, 'talent');
          healAlly(ctx, self, t, sv(char, 'talent', l, 0), sv(char, 'talent', l, 1), false);
          ctx.note(`生息回復：${ctx.def(t).name}（剩餘觸發 ${left - 1} 次）`);
        }
        return;
      }
      if (event.type === 'turnEnd' && eid(ctx, self) >= 1) {
        // E1 百脈甘津寧神久: when 生息 expires on a target at full HP, they recover 8 Energy.
        const u = event.unit;
        const inst = ctx.status(u, 'bailu:shenxi');
        if (inst && inst.remaining === 1 && ctx.alive(u)) {
          const unit = ctx.unit(u);
          if (unit.hp >= unit.maxHp - 1e-6) ctx.restoreEnergy(u, 8, '星魂1·百脈甘津寧神久');
        }
      }
    },
  };
}


// =================================================================================================
// Welt (1004) — Nihility: slows / imprisonment / 失重 (enhanced), extra damage against slowed foes
// =================================================================================================
export function weltKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    /** E1 名的傳承: remaining basic/skill uses that deal the extra additional hit. */
    e1Left: number;
    /** 加強: per-target count of 失重 action delays in the current cycle (max 8 per target). */
    wlCount: Record<string, number>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  /** Skill parameter, reading the enhanced table when enhanced mode is on. */
  const svK = (ctx: Ctx, self: number, kind: SkillKind, l: number, v: number): number => {
    if (!isEnh(ctx, self)) return sv(char, kind, l, v);
    const table = char.enhanced?.skills[kind]?.params;
    const base = char.skills[kind]?.params;
    // The enhanced tables for the basic attack stop at level 7; fall back to the base table if absent.
    if (table && table.length > 0) return svp(table, l, v);
    return base ? sv(char, kind, l, v) : 0;
  };
  const talentMult = (ctx: Ctx, self: number): number => svK(ctx, self, 'talent', lv(ctx, self, 'talent'), 0);
  const weightlessOf = (ctx: Ctx, target: number): boolean => ctx.status(target, 'welt:weightless') !== undefined;

  /** 天賦·時空扭曲: extra additional Imaginary damage after hitting a slowed enemy; E2 restores 3 Energy. */
  const talentHit = (ctx: Ctx, self: number, target: number): void => {
    if (!ctx.alive(target) || !isSlowed(ctx, target)) return;
    ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: talentMult(ctx, self) }, name: '時空扭曲' });
    if (eid(ctx, self) >= 2) ctx.restoreEnergy(self, 3, '星魂2·星的凝聚');
  };
  /** Skill hit: damage, then base-chance Slow (10% SPD −, 2 turns), then the talent check. */
  const skillHit = (ctx: Ctx, self: number, target: number, mult: number, slowChance: number, name: string): void => {
    ctx.attack(self, target, atkHit(el, 'skill', mult, 10, { name }), 'skill', name);
    if (!ctx.alive(target)) return;
    tryDebuff(ctx, self, target, { id: 'welt:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.1 }, turns: 2 }, slowChance);
    talentHit(ctx, self, target);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const mult = svK(ctx, self, 'basic', l, 0);
      ctx.attack(self, target, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      talentHit(ctx, self, target);
      if (!ctx.alive(target)) return;
      // 加強 審判: basic attacks always add one additional hit (80% of the basic multiplier).
      if (isEnh(ctx, self)) {
        ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: 0.8 * mult }, name: '審判·附加傷害' });
      }
      // E1 名的傳承: next 2 basics/skills add one additional hit (50% of the basic multiplier).
      if (state.e1Left > 0) {
        state.e1Left -= 1;
        ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: 0.5 * mult }, name: '名的傳承' });
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'skill');
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const enh = isEnh(ctx, self);
      const main = svK(ctx, self, 'skill', l, 0);
      const extraMult = enh ? svp(char.enhanced?.skills.skill?.params, l, 1) : main;
      const slowBase = enh ? svp(char.enhanced?.skills.skill?.params, l, 2) : sv(char, 'skill', l, 1);
      const slowChance = slowBase + (!enh && eid(ctx, self) >= 4 ? 0.35 : 0);
      const extraHits = (enh ? 4 : 2) + (!enh && eid(ctx, self) >= 6 ? 1 : 0);
      const e1Hit = new Set<number>();
      const maybeEnhE1 = (target: number): void => {
        if (!enh || eid(ctx, self) < 1 || !ctx.alive(target) || !weightlessOf(ctx, target) || e1Hit.has(target)) return;
        e1Hit.add(target);
        ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: 0.4 * svK(ctx, self, 'ult', lv(ctx, self, 'ult'), 0) }, name: '名的傳承' });
      };
      skillHit(ctx, self, first, main, slowChance, char.skills.skill?.name ?? 'skill');
      maybeEnhE1(first);
      for (let h = 0; h < extraHits; h++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        skillHit(ctx, self, t, extraMult, slowChance, `${char.skills.skill?.name ?? 'skill'}·彈射`);
        maybeEnhE1(t);
      }
      const mainTarget = ctx.alive(first) ? first : -1;
      if (mainTarget < 0) return;
      // 加強 審判: skill adds one additional hit (120% of the skill multiplier) on the main target.
      if (enh) ctx.hit(self, mainTarget, { element: el, kind: 'additional', scaling: { ATK: 1.2 * main }, name: '審判·附加傷害' });
      // E1 名的傳承: next 2 basics/skills add one additional hit (80% of the skill multiplier).
      if (state.e1Left > 0) {
        state.e1Left -= 1;
        ctx.hit(self, mainTarget, { element: el, kind: 'additional', scaling: { ATK: 0.8 * main }, name: '名的傳承' });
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
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const enh = isEnh(ctx, self);
      const enemies = ctx.enemiesOf(self);
      // 加強 E1: track 失重 targets already present before this ultimate (the ultimate applies 失重 afterwards).
      const weightlessBefore = enh && eid(ctx, self) >= 1 ? new Set(enemies.filter((t) => weightlessOf(ctx, t))) : new Set<number>();
      const ultMult = svK(ctx, self, 'ult', l, 0);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', ultMult, char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      // 加強 E1 名的傳承: Skill/Ultimate hits on 失重 targets deal an extra 40% of the ultimate multiplier.
      for (const t of weightlessBefore) {
        if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.4 * ultMult }, name: '名的傳承' });
      }
      // 禁錮: 100% base chance, 1 turn; the target is delayed and slowed by 10% while imprisoned.
      const baseDelay = sv(char, 'ult', l, 1);
      const enhDelay = svp(char.enhanced?.skills.ult?.params, l, 1);
      for (const t of ctx.enemiesOf(self)) {
        if (!ctx.alive(t)) continue;
        const landed = tryDebuff(
          ctx,
          self,
          t,
          { id: 'welt:imprison', name: '禁錮', kind: 'control', control: 'imprison', stats: { SPD_P: -0.1 }, turns: 1 },
          1.0,
        );
        if (landed) ctx.delay(t, enh ? enhDelay : baseDelay);
      }
      if (enh) {
        // 失重: all enemies take −40% DEF and −5% SPD for 2 turns (enhanced talent); E4 adds −30% all-type RES.
        for (const t of ctx.enemiesOf(self)) {
          if (ctx.alive(t)) {
            ctx.apply(t, {
              id: 'welt:weightless',
              name: '失重',
              kind: 'debuff',
              stats: { DEF_P: -0.4, SPD_P: -0.05, ...(eid(ctx, self) >= 4 ? { RES_PEN: 0.3 } : {}) },
              turns: 2,
            }, self);
          }
        }
        ctx.restoreEnergy(self, 5, '行跡·裁決');
      } else {
        // 懲戒 (basic): 100% base chance to make targets take +12% DMG for 2 turns.
        for (const t of ctx.enemiesOf(self)) {
          if (ctx.alive(t)) tryDebuff(ctx, self, t, { id: 'welt:vuln', name: '懲戒', kind: 'debuff', stats: { VULN: 0.12 }, turns: 2 }, 1.0);
        }
        // 審判 (basic): the ultimate restores 10 Energy.
        ctx.restoreEnergy(self, 10, '行跡·審判');
      }
      // E1 名的傳承: the next 2 basic attacks or skills gain an extra additional hit (base kit only).
      if (!enh && eid(ctx, self) >= 1) state.e1Left = 2;
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      for (const t of ctx.enemiesOf(self)) {
        if (!ctx.alive(t)) continue;
        const landed = tryDebuff(ctx, self, t, { id: 'welt:imprison', name: '禁錮', kind: 'control', control: 'imprison', stats: { SPD_P: -0.1 }, turns: 1 }, 1.0);
        if (landed) ctx.delay(t, 0.2);
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ e1Left: 0, wlCount: {} }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!isEnh(ctx, self)) {
        // 裁決 (basic): +20% DMG against weakness-broken enemies.
        if (ctx.isEnemy(target) && ctx.unit(target).broken) mods.dmgBoost += 0.2;
        return;
      }
      // 加強 E6: Skill/Ultimate hits on slowed enemies get +30% CRIT Rate and +60% CRIT DMG.
      if (eid(ctx, self) >= 6 && ctx.isEnemy(target) && (hit.kind === 'skill' || hit.kind === 'ult') && isSlowed(ctx, target)) {
        mods.critRate += 0.3;
        mods.critDmg += 0.6;
      }
      if (hit.kind === 'break' || !hit.scaling?.ATK) return;
      // 加強 裁決: Effect Hit Rate above 40% grants +20% ATK per 10% over, up to +80%.
      // Applied as a base multiplier on ATK-scaled hits (adding ATK% to the existing ATK total).
      const s = ctx.stats(self);
      const ehr = s.EHR ?? 0;
      if (ehr <= 0.4 + 1e-9) return;
      const steps = Math.floor((ehr - 0.4) / 0.1 + 1e-9);
      const atkP = Math.min(0.8, 0.2 * steps);
      const atk = s.ATK ?? 0;
      const baseAtk = ctx.def(self).base.ATK;
      if (atkP > 0 && atk > 0 && baseAtk > 0) mods.baseMult = (mods.baseMult ?? 1) * ((atk + baseAtk * atkP) / atk);
    },
    on: (event, ctx, self) => {
      if (!isEnh(ctx, self) || !ctx.alive(self)) return;
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        // 加強 懲戒: battle start restores 30 Energy.
        ctx.restoreEnergy(self, 30, '行跡·懲戒');
        return;
      }
      if (event.type === 'turnStart' && ctx.isEnemy(event.unit)) {
        state.wlCount[String(event.unit)] = 0;
        return;
      }
      if (event.type === 'afterHit' && ctx.isEnemy(event.target) && ctx.alive(event.target)) {
        if (event.kind === 'dot' || event.kind === 'break') return;
        if (ctx.def(event.source).side !== 'ally') return;
        // 加強 懲戒: attacking a 失重 target grants a stacking +10% DMG taken debuff (max 10, 2 turns).
        if (weightlessOf(ctx, event.target)) {
          ctx.apply(event.target, { id: 'welt:enhA2', name: '懲戒', kind: 'debuff', stats: { VULN: 0.1 }, maxStacks: 10, turns: 2 }, self);
        }
        // 加強 失重: each hit on a 失重 target delays it by 4% (max 8 times per target per cycle).
        const key = String(event.target);
        const n = state.wlCount[key] ?? 0;
        if (n < 8) {
          state.wlCount[key] = n + 1;
          ctx.delay(event.target, 0.04);
        }
      }
    },
  };
}


// =================================================================================================
// Acheron (1308) — Nihility: no Energy; 殘夢 (Slashed Dream) 9 unlocks the ultimate, 集真赤 (Crimson Knot)
// =================================================================================================
export function acheronKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  const KNOT = 'ach:knot';
  interface CastFrame {
    pending: number[];
  }
  interface State {
    /** 集真赤 stacks per enemy index (mirrored onto the `ach:knot` debuff). */
    knots: Record<string, number>;
    /** 四相斷我: up to 3 (overflow 殘夢 and the technique's wave-start grant); each adds +1 殘夢 and +1 集真赤 after the ultimate. */
    fourPhase: number;
    /** The technique was used, so every wave start grants a stack of 四相斷我. */
    tech: boolean;
    /** True while the ultimate is resolving: 集真赤 cannot be applied and the all-RES debuff is active. */
    inUlt: boolean;
    /** Open ability casts, innermost last (the talent triggers at most once per ability). */
    frames: CastFrame[];
    /** 奇緣星魂: the once-per-own-turn follow-up is available again. */
    extraFuaReady: boolean;
    /** The generic starting-energy ratio has been cleared (Acheron has no ordinary Energy). */
    started: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const knotOf = (ctx: Ctx, self: number, t: number): number => modState<State>(ctx, self, id).knots[String(t)] ?? 0;
  /** Write 集真赤 count on `t`, keeping the debuff status in sync. */
  const setKnot = (ctx: Ctx, self: number, t: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    const next = Math.max(0, Math.min(99, Math.floor(n)));
    const key = String(t);
    if (next <= 0) {
      delete state.knots[key];
      ctx.removeStatus(t, KNOT);
      return;
    }
    state.knots[key] = next;
    const inst = ctx.status(t, KNOT);
    if (!inst) {
      ctx.apply(t, { id: KNOT, name: '集真赤', kind: 'debuff' }, self);
      const created = ctx.status(t, KNOT);
      if (created) created.stacks = next;
    } else {
      inst.stacks = next;
    }
    ctx.touch(t);
  };
  const applyKnot = (ctx: Ctx, self: number, t: number, n: number): void => {
    if (n <= 0 || !ctx.alive(t) || !ctx.isEnemy(t)) return;
    const next = knotOf(ctx, self, t) + n;
    setKnot(ctx, self, t, next);
    ctx.note(`集真赤 → ${ctx.def(t).name}（${next} 層）`);
  };
  /** Gain 殘夢 (fixed, not affected by ERR); overflow past 9 becomes 四相斷我 (max 3, trace 赤鬼). */
  const gainDream = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0) return;
    const state = modState<State>(ctx, self, id);
    const before = ctx.unit(self).energy;
    ctx.restoreEnergy(self, n, '殘夢', true);
    const gained = ctx.unit(self).energy - before;
    const overflow = n - gained;
    if (overflow > 1e-6) {
      const add = Math.floor(overflow + 1e-6);
      if (add > 0) {
        const beforeFp = state.fourPhase;
        state.fourPhase = Math.min(3, state.fourPhase + add);
        if (state.fourPhase !== beforeFp) ctx.note(`殘夢溢出 → 四相斷我 ${state.fourPhase}/3`);
      }
    }
  };
  const maxKnotEnemy = (ctx: Ctx, self: number): number => {
    let best = -1;
    let bestN = -1;
    for (const e of ctx.enemiesOf(self)) {
      const n = knotOf(ctx, self, e);
      if (n > bestN) {
        bestN = n;
        best = e;
      }
    }
    return best;
  };
  /** Number of other living Nihility allies (trace 奈落, E2 lowers the 2-ally threshold to 1). */
  const nihilityAllies = (ctx: Ctx, self: number): number => {
    let n = 0;
    for (let i = 0; i < ctx.count(); i++) {
      if (i === self || !ctx.alive(i) || ctx.def(i).side !== 'ally' || ctx.def(i).summon) continue;
      const cid = ctx.def(i).key.split(':')[0];
      if (getCharacter(cid)?.path === 'Nihility') n++;
    }
    return n;
  };
  /** 奈落 damage multiplier: 115% with 1 Nihility ally, 160% with 2 (E2: 160% already with 1). */
  const narakaMult = (ctx: Ctx, self: number): number => {
    const n = nihilityAllies(ctx, self);
    if (n >= 2) return 1.6;
    if (n === 1) return eid(ctx, self) >= 2 ? 1.6 : 1.15;
    return 1;
  };
  const triggerLeixin = (ctx: Ctx, self: number): void => {
    // 雷心 (A6): 啼澤雨斬 hitting a target holding 集真赤 grants +30% DMG (max 3 stacks, 3 turns).
    ctx.apply(self, { id: 'ach:leixin', name: '雷心', kind: 'buff', stats: { DMG_P: 0.3 }, maxStacks: 3, turns: 3 }, self);
  };
  const flushCast = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const frame = state.frames.pop();
    if (!frame || frame.pending.length === 0) return;
    const unique: number[] = [];
    for (const t of frame.pending) {
      if (ctx.alive(t) && ctx.isEnemy(t) && !unique.includes(t)) unique.push(t);
    }
    if (unique.length === 0) return;
    // Multiple debuffed targets: the one holding the most 集真赤 gets the knot (ties: first hit).
    let best = unique[0];
    let bestN = knotOf(ctx, self, best);
    for (const t of unique.slice(1)) {
      const n = knotOf(ctx, self, t);
      if (n > bestN) {
        bestN = n;
        best = t;
      }
    }
    gainDream(ctx, self, 1);
    if (!state.inUlt) applyKnot(ctx, self, best, 1);
  };

  const OPTIONAL_KINDS = ['basic', 'skill', 'ult', 'fua', 'technique'];

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: 0,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'basic');
      const e6 = eid(ctx, self) >= 6;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { ...(e6 ? { ignoreWeakness: true } : {}), name: char.skills.basic?.name }), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: -1,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'skill');
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const e6 = eid(ctx, self) >= 6;
      const main = sv(char, 'skill', l, 0);
      const adj = sv(char, 'skill', l, 1);
      // First gain 1 殘夢 and place 1 stack of 集真赤 on the target (so debuff-based bonuses apply to this hit).
      gainDream(ctx, self, 1);
      applyKnot(ctx, self, first, 1);
      const neighbors = adjacentFoes(ctx, self, first);
      ctx.attack(self, first, atkHit(el, 'skill', main, 20, { ...(e6 ? { ignoreWeakness: true } : {}), name: char.skills.skill?.name }), 'skill', char.skills.skill?.name);
      for (const a of neighbors) {
        if (!ctx.alive(a)) continue;
        ctx.attack(self, a, atkHit(el, 'skill', adj, 10, { ...(e6 ? { ignoreWeakness: true } : {}), name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const tl = lv(ctx, self, 'talent');
      const rain = sv(char, 'ult', l, 0);
      const rippleBase = sv(char, 'ult', l, 1);
      const rippleMax = sv(char, 'ult', l, 4);
      const surge = sv(char, 'ult', l, 2);
      const resDown = sv(char, 'talent', tl, 1);
      let primary = targets[0] ?? maxKnotEnemy(ctx, self) ?? ctx.enemiesOf(self)[0];
      if (primary === undefined) return;
      state.inUlt = true;
      // During the ultimate all enemies lose all-type RES and its hits ignore Weakness for toughness.
      for (const e of ctx.enemiesOf(self)) ctx.apply(e, { id: 'ach:ultres', name: '殘夢盡染', kind: 'debuff', stats: { RES_PEN: resDown }, durationLabel: '本次終結技期間' }, self);
      for (let r = 0; r < 3; r++) {
        if (!ctx.alive(primary)) {
          primary = maxKnotEnemy(ctx, self);
          if (primary < 0) break;
        }
        const hadKnot = knotOf(ctx, self, primary) > 0;
        ctx.attack(self, primary, atkHit(el, 'ult', rain, 10, { ignoreWeakness: true, name: '啼澤雨斬' }), 'ult', '啼澤雨斬');
        if (hadKnot) triggerLeixin(ctx, self);
        if (ctx.alive(primary)) {
          const removed = Math.min(3, knotOf(ctx, self, primary));
          if (removed > 0) {
            setKnot(ctx, self, primary, knotOf(ctx, self, primary) - removed);
            ctx.note(`啼澤雨斬消除 ${removed} 層集真赤`);
            const mult = Math.min(rippleMax, rippleBase * (1 + removed));
            const all = ctx.enemiesOf(self);
            if (all.length) ctx.attack(self, all, atkHit(el, 'ult', mult, 0, { ignoreWeakness: true, name: '啼澤雨斬·餘波' }), 'ult', '啼澤雨斬·餘波');
          }
        }
      }
      // 黃泉返渡: AoE damage, then all remaining 集真赤 are removed; 雷心 adds 6 hits of 25% to random enemies.
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(self, enemies, atkHit(el, 'ult', surge, 20, { ignoreWeakness: true, name: '黃泉返渡' }), 'ult', '黃泉返渡');
        for (let k = 0; k < 6; k++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          ctx.hit(self, t, atkHit(el, 'ult', 0.25, 0, { name: '雷心' }));
        }
        for (const e of ctx.enemiesOf(self)) setKnot(ctx, self, e, 0);
      }
      // Clean up remaining knots on defeated/off-field units and the ultimate's RES debuff.
      for (const key of Object.keys(state.knots)) {
        const t = Number(key);
        if (!ctx.alive(t)) delete state.knots[key];
      }
      for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'ach:ultres');
      state.inUlt = false;
      // 四相斷我: each stack grants +1 殘夢 and +1 集真赤 on a random enemy after the ultimate.
      const fp = state.fourPhase;
      state.fourPhase = 0;
      for (let k = 0; k < fp; k++) {
        gainDream(ctx, self, 1);
        const t = randomFoe(ctx, self);
        if (t >= 0) applyKnot(ctx, self, t, 1);
      }
      if (fp > 0) ctx.note(`四相斷我 ${fp} 層：終結技後 +${fp} 殘夢並分別附加 1 層集真赤`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      state.tech = true;
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(self, enemies, atkHit(el, 'technique', 2.0, 20, { ignoreWeakness: true, name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
      }
      ctx.note('秘技：每個波次開始獲得 1 層四相斷我');
    },
  };
  const extraFua: Ability = {
    id: 'extraFua',
    kind: 'fua',
    name: '虛隙一顧…枯骨眠霜',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      // 300% ATK to all enemies, then 6 hits of 80% to random enemies (all treated as ultimate damage).
      ctx.attack(self, enemies, atkHit(el, 'fua', 3.0, 20, { tags: ['asUlt'], name: '虛隙一顧…枯骨眠霜' }), 'fua', '虛隙一顧…枯骨眠霜');
      for (let k = 0; k < 6; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.attack(self, t, atkHit(el, 'fua', 0.8, 0, { tags: ['asUlt'], name: '虛隙一顧…枯骨眠霜·餘響' }), 'fua', '虛隙一顧…枯骨眠霜·餘響');
      }
      gainDream(ctx, self, 1);
      const target = maxKnotEnemy(ctx, self);
      if (target >= 0) applyKnot(ctx, self, target, 1);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ knots: {}, fourPhase: 0, tech: false, inUlt: false, frames: [], extraFuaReady: true, started: false }),
    meterLabel: '殘夢',
    specialGauge: { label: '殘夢', ultThreshold: 9, maxCap: 9, acceptsExternalEnergy: false },
    energyGain: () => 0,
    abilities: { basic, skill, ult, technique, extraFua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return [{ ability: 'ult', targets: [] }];
      // Prefer the enemy holding the most 集真赤 first so the auto driver aims the bladedance well.
      const sorted = [...enemies].sort((a, b) => knotOf(ctx, self, b) - knotOf(ctx, self, a));
      return sorted.map((t) => ({ ability: 'ult', targets: [t] }));
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || !OPTIONAL_KINDS.includes(hit.kind)) return;
      const e6 = eid(ctx, self) >= 6;
      const asUlt = hit.kind === 'ult' || hit.tags?.includes('asUlt') || (e6 && (hit.kind === 'basic' || hit.kind === 'skill'));
      // 奈落 (A4): basic / skill / ultimate damage ×1.15 or ×1.60; the extra-eidolon follow-up also benefits.
      if (hit.kind === 'basic' || hit.kind === 'skill' || hit.kind === 'ult' || (hit.kind === 'fua' && hit.tags?.includes('asUlt'))) {
        const m = narakaMult(ctx, self);
        if (m > 1) mods.finalDmg += m - 1;
      }
      // E1 高天寥落真言始: +18% CRIT Rate against enemies suffering from a debuff.
      if (eid(ctx, self) >= 1 && hasAnyStatus(ctx, target, ['debuff', 'dot', 'control'])) mods.critRate += 0.18;
      if (e6) {
        // E6 災咎解桎梏: ultimate damage ignores 20% RES; basics and skills count as ultimate damage.
        if (asUlt) mods.resPen += 0.2;
        if (hit.kind !== 'ult') mods.vuln += ctx.stats(target).ULT_VULN ?? 0;
      }
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'abilityStart':
          if (!state.started) {
            // Ignore the generic starting-energy ratio: Acheron's meter starts at 0 (techniques/赤鬼 add to it).
            state.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          state.frames.push({ pending: [] });
          return;
        case 'abilityEnd':
          flushCast(ctx, self);
          return;
        case 'statusApplied': {
          if (state.frames.length === 0) return;
          if (event.source < 0) return;
          if (!ctx.isEnemy(event.target)) return;
          if (event.id.startsWith('ach:')) return;
          const inst = ctx.status(event.target, event.id);
          if (!inst || inst.kind === 'buff') return;
          state.frames[state.frames.length - 1].pending.push(event.target);
          return;
        }
        case 'battleStart': {
          for (const e of ctx.enemiesOf(self)) ctx.apply(e, { id: 'ach:e4', name: '終結技易傷', kind: 'debuff', stats: { ULT_VULN: 0.08 } }, self);
          // Acheron has no ordinary Energy: ignore the generic starting-energy ratio; 赤鬼 (A2) grants +5 殘夢.
          if (!state.started) {
            state.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          gainDream(ctx, self, 5);
          const t = randomFoe(ctx, self);
          if (t >= 0) applyKnot(ctx, self, t, 5);
          if (state.tech) {
            state.fourPhase = Math.min(3, state.fourPhase + 1);
            ctx.note(`秘技·四相斷我：波次開始 → ${state.fourPhase}/3`);
          }
          return;
        }
        case 'waveStart': {
          for (const e of ctx.enemiesOf(self)) ctx.apply(e, { id: 'ach:e4', name: '終結技易傷', kind: 'debuff', stats: { ULT_VULN: 0.08 } }, self);
          if (state.tech) {
            state.fourPhase = Math.min(3, state.fourPhase + 1);
            ctx.note(`秘技·四相斷我：波次開始 → ${state.fourPhase}/3`);
          }
          return;
        }
        case 'turnStart': {
          if (event.unit === self) {
            state.extraFuaReady = true;
            // E2 霆鼓俱寂: +1 殘夢 and +1 集真赤 on the enemy holding the most at the start of Acheron's turn.
            if (eid(ctx, self) >= 2) {
              gainDream(ctx, self, 1);
              const t = maxKnotEnemy(ctx, self);
              if (t >= 0) applyKnot(ctx, self, t, 1);
            }
          }
          return;
        }
        case 'phaseChange': {
          // Boss phase transitions clear statuses; 集真赤 on that enemy is cleared with them.
          delete state.knots[String(event.unit)];
          return;
        }
        case 'unitDown': {
          if (!ctx.isEnemy(event.unit)) return;
          const key = String(event.unit);
          const k = state.knots[key] ?? 0;
          delete state.knots[key];
          if (k > 0 && ctx.alive(self)) {
            // Transfer the fallen enemy's 集真赤 to the living enemy holding the most.
            const t = maxKnotEnemy(ctx, self);
            if (t >= 0) {
              setKnot(ctx, self, t, knotOf(ctx, self, t) + k);
              ctx.note(`集真赤轉移：${ctx.def(event.unit).name} 的 ${k} 層 → ${ctx.def(t).name}`);
            }
          }
          return;
        }
        case 'afterAttack': {
          // 奇緣星魂: after an ally attacks an enemy holding 集真赤, Acheron launches a follow-up (once per own turn).
          if (!hasExtraEidolon(ctx, self) || !state.extraFuaReady || !ctx.alive(self)) return;
          if (event.unit === self || ctx.def(event.unit).side !== 'ally') return;
          if (!event.targets.some((t) => ctx.isEnemy(t) && knotOf(ctx, self, t) > 0)) return;
          state.extraFuaReady = false;
          ctx.note('奇緣星魂：隊友攻擊持有集真赤的敵人 → 黃泉發動追加攻擊');
          ctx.queueFua(self, 'extraFua', []);
          return;
        }
        default:
          return;
      }
    },
  };
}


// =================================================================================================
// Dan Heng • Imbibitor Lunae (1213) — Destruction: 龍力自在 strengthens the basic attack; 逆鱗 pays SP
// =================================================================================================
/** 瞬華 (3 hits): total ATK% per basic level (1–10). */
const DHIL_BASIC1 = [1.3, 1.56, 1.82, 2.08, 2.34, 2.6, 2.86, 3.12, 3.38, 3.64];
/** 天矢陰 (5 hits; 4th–5th hit also hit adjacent enemies): [total main ATK%, total adjacent ATK%] per level. */
const DHIL_BASIC2 = [1.9, 2.28, 2.66, 3.04, 3.42, 3.8, 4.18, 4.56, 4.94, 5.32].map((m, i) => [m, [0.3, 0.36, 0.42, 0.48, 0.54, 0.6, 0.66, 0.72, 0.78, 0.84][i]]);
/** 盤拏耀躍 (7 hits; 4th–7th hit also hit adjacent enemies): [total main ATK%, total adjacent ATK%] per level. */
const DHIL_BASIC3 = [2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7].map((m, i) => [m, [0.9, 1.08, 1.26, 1.44, 1.62, 1.8, 1.98, 2.16, 2.34, 2.52][i]]);

export function danhengILKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    /** Current enhancement level (0–3) of the basic attack this turn. */
    enhance: number;
    /** 逆鱗: up to 3 (4 with the extra eidolon); each one pays 1 Skill Point of an enhanced basic. */
    squama: number;
    /** Ally Skill Points spent toward the extra eidolon's 5-SP follow-up. */
    spSpent: number;
    /** E6: stacks gathered from allies' ultimates for the next 盤拏耀躍. */
    e6Stacks: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const squamaCap = (ctx: Ctx, self: number): number => 3 + (hasExtraEidolon(ctx, self) ? 1 : 0);
  const gainSquama = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    const before = state.squama;
    state.squama = Math.min(squamaCap(ctx, self), state.squama + n);
    if (state.squama !== before) ctx.note(`逆鱗 ${before} → ${state.squama}/${squamaCap(ctx, self)}`);
  };
  /** 亢心 (talent): +10% DMG per hit, max 6 stacks (10 with E1, which also grants 1 extra stack per hit), until turn end. */
  const addKuangxin = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'talent');
    const spec = { id: 'dhil:kuangxin', name: '亢心', kind: 'buff' as const, stats: { DMG_P: sv(char, 'talent', l, 0) }, maxStacks: 6 + (eid(ctx, self) >= 1 ? 4 : 0), turns: 'turnEnd' as const };
    ctx.apply(self, spec, self);
    if (eid(ctx, self) >= 1) ctx.apply(self, spec, self);
  };
  /** 叱吒: before each hit from the 4th onward of 天矢陰 / 盤拏耀躍, +CRIT DMG (max 4 stacks). */
  const addChizha = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'skill');
    const spec = { id: 'dhil:chizha', name: '叱吒', kind: 'buff' as const, stats: { CD_BOOST: sv(char, 'skill', l, 0) }, maxStacks: 4, turns: eid(ctx, self) >= 4 ? 2 : ('turnEnd' as const) };
    ctx.apply(self, spec, self);
  };
  /** Extra eidolon: every 5 ally Skill Points spent triggers the follow-up attack. */
  const addSpSpent = (ctx: Ctx, self: number, n: number): void => {
    if (!hasExtraEidolon(ctx, self) || n <= 0) return;
    const state = modState<State>(ctx, self, id);
    state.spSpent += n;
    if (!ctx.alive(self)) return;
    while (state.spSpent >= 5) {
      state.spSpent -= 5;
      ctx.note('奇緣星魂：我方累計消耗 5 個戰技點 → 丹恆•飲月發動追加攻擊');
      ctx.queueFua(self, 'extraFua', []);
    }
  };

  /** Spend `cost` Skill Points: 逆鱗 first, then real Skill Points (both count as consumed). */
  const payCost = (ctx: Ctx, self: number, cost: number): void => {
    const state = modState<State>(ctx, self, id);
    const k = Math.min(state.squama, cost);
    state.squama -= k;
    if (k > 0) addSpSpent(ctx, self, k);
    const remain = cost - k;
    if (remain > 0) ctx.changeSp(-remain, self);
    if (state.squama !== 0 || k > 0) ctx.note(`支付 ${cost} 戰技點（逆鱗 ${k}＋戰技點 ${remain}）→ 逆鱗 ${state.squama}/${squamaCap(ctx, self)}`);
  };

  /**
   * Resolve one of the four basic-attack forms:
   * 0 = 澤芝 (2 hits), 1 = 瞬華 (3 hits), 2 = 天矢陰 (5 hits, hits 4–5 blast), 3 = 盤拏耀躍 (7 hits, hits 4–7 blast).
   */
  const attackForm = (ctx: Ctx, self: number, preferred: number, form: number): void => {
    const state = modState<State>(ctx, self, id);
    const lb = lv(ctx, self, 'basic');
    const level = Math.max(0, Math.min(9, lb - 1));
    const names = ['澤芝', '瞬華', '天矢陰', '盤拏耀躍'];
    const name = names[form] ?? names[0];
    let hits: number;
    let mainTotal: number;
    let adjTotal = 0;
    let blastFrom = 99;
    let toughnessTotal: number;
    if (form === 0) {
      hits = 2;
      mainTotal = sv(char, 'basic', lb, 0);
      toughnessTotal = char.skills.basic?.toughness ?? 10;
    } else if (form === 1) {
      hits = 3;
      mainTotal = DHIL_BASIC1[level];
      toughnessTotal = 20;
    } else if (form === 2) {
      hits = 5;
      mainTotal = DHIL_BASIC2[level][0];
      adjTotal = DHIL_BASIC2[level][1];
      blastFrom = 3;
      toughnessTotal = 30;
    } else {
      hits = 7;
      mainTotal = DHIL_BASIC3[level][0];
      adjTotal = DHIL_BASIC3[level][1];
      blastFrom = 3;
      toughnessTotal = 40;
    }
    const perHit = mainTotal / hits;
    const blastHits = Math.max(1, hits - blastFrom);
    const adjPerHit = adjTotal / blastHits;
    const toughPerHit = toughnessTotal / hits;
    const adjToughPerHit = (toughnessTotal * 0.5) / blastHits;
    // E6: the next 盤拏耀躍 ignores 20% RES per stack (max 3 stacks).
    let resPen = 0;
    if (form === 3 && state.e6Stacks > 0) {
      resPen = 0.2 * state.e6Stacks;
      ctx.note(`星魂6·見譙：盤拏耀躍 抗性穿透 +${(resPen * 100).toFixed(0)}%（${state.e6Stacks} 層）`);
      state.e6Stacks = 0;
    }
    for (let h = 0; h < hits; h++) {
      let center = preferred;
      if (center < 0 || !ctx.alive(center) || !ctx.isEnemy(center)) {
        const alive = ctx.enemiesOf(self);
        if (alive.length === 0) break;
        center = alive[0];
      }
      const adj = h >= blastFrom ? adjacentFoes(ctx, self, center) : [];
      if (h >= blastFrom) addChizha(ctx, self);
      ctx.attack(self, center, atkHit(el, 'basic', perHit, toughPerHit, { ...(resPen ? { resPen } : {}), name }), 'basic', form === 0 ? char.skills.basic?.name : name);
      addKuangxin(ctx, self);
      for (const a of adj) {
        if (!ctx.alive(a)) continue;
        ctx.attack(self, a, atkHit(el, 'basic', adjPerHit, adjToughPerHit, { ...(resPen ? { resPen } : {}), name: `${name}·擴散` }), 'basic', `${name}·擴散`);
      }
    }
    state.enhance = 0;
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
      attackForm(ctx, self, t, 0);
    },
  };
  const makeEnhancedBasic = (form: 1 | 2 | 3): Ability => ({
    id: `basic${form}`,
    kind: 'basic',
    name: ['', '瞬華', '天矢陰', '盤拏耀躍'][form],
    energy: [0, 30, 35, 40][form],
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      payCost(ctx, self, form);
      attackForm(ctx, self, t, form);
    },
  });
  const basic1 = makeEnhancedBasic(1);
  const basic2 = makeEnhancedBasic(2);
  const basic3 = makeEnhancedBasic(3);
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: 0,
    keepTurn: true,
    notSkill: true,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      state.enhance = Math.min(3, state.enhance + 1);
      ctx.note(`龍力自在：強化 ${state.enhance}/3 次（不消耗戰技點，本回合不結束）`);
    },
  };
  const cancel: Ability = {
    id: 'cancel',
    kind: 'skill',
    name: '取消強化',
    energy: 0,
    sp: 0,
    keepTurn: true,
    notSkill: true,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      state.enhance = 0;
      ctx.note('取消強化 → 澤芝');
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const mainTotal = sv(char, 'ult', l, 0);
      const adjTotal = sv(char, 'ult', l, 1);
      const gain = sv(char, 'ult', l, 2);
      const hits = 3;
      const tough = char.skills.ult?.toughness ?? 20;
      for (let h = 0; h < hits; h++) {
        const center = ctx.alive(first) ? first : ctx.enemiesOf(self)[0];
        if (center === undefined) break;
        const adj = adjacentFoes(ctx, self, center);
        ctx.attack(self, center, atkHit(el, 'ult', mainTotal / hits, tough / hits, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
        addKuangxin(ctx, self);
        for (const a of adj) {
          if (!ctx.alive(a)) continue;
          ctx.attack(self, a, atkHit(el, 'ult', adjTotal / hits, (tough * 0.5) / hits, { name: `${char.skills.ult?.name}·擴散` }), 'ult', `${char.skills.ult?.name}·擴散`);
        }
      }
      gainSquama(ctx, self, gain + (eid(ctx, self) >= 2 ? 1 : 0));
      // E2 九斿: 100% action advance after the ultimate.
      if (eid(ctx, self) >= 2) ctx.advance(self, 1);
      state.enhance = 0;
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 1.2, 20, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
      gainSquama(ctx, self, 1);
    },
  };
  const extraFua: Ability = {
    id: 'extraFua',
    kind: 'fua',
    name: '滄溟間，月落潮平',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      // +240% DMG for 3 turns, then 6 hits of 500%/6 ATK to all enemies (treated as basic attack damage).
      ctx.apply(self, { id: 'dhil:extra', name: '滄溟間，月落潮平', kind: 'buff', stats: { DMG_P: 2.4 }, turns: 3 }, self);
      const hits = 6;
      const perHit = 5.0 / hits;
      const toughPerHit = (char.skills.basic?.toughness ?? 10) / hits;
      for (let h = 0; h < hits; h++) {
        const enemies = ctx.enemiesOf(self);
        if (enemies.length === 0) break;
        for (const t of enemies) {
          if (!ctx.alive(t)) continue;
          ctx.attack(self, t, atkHit(el, 'fua', perHit, toughPerHit, { tags: ['asBasic'], name: '滄溟間，月落潮平' }), 'fua', '滄溟間，月落潮平');
        }
        addKuangxin(ctx, self);
      }
      gainSquama(ctx, self, 1);
    },
  };

  const currentFormAbility = (state: State): Ability => (state.enhance === 1 ? basic1 : state.enhance === 2 ? basic2 : state.enhance === 3 ? basic3 : basic);

  return {
    id,
    name: char.name,
    createState: (): State => ({ enhance: 0, squama: 0, spSpent: 0, e6Stacks: 0 }),
    abilities: { basic, skill, basic1, basic2, basic3, cancel, ult, technique, extraFua },
    options: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return [];
      const out: { ability: string; targets: number[] }[] = [];
      // Enhancing further is only useful when the pool can also pay for the next level.
      if (state.enhance < 3 && ctx.st.sp + state.squama > state.enhance) out.push({ ability: 'skill', targets: [] });
      if (state.enhance === 0) {
        for (const t of enemies) out.push({ ability: 'basic', targets: [t] });
      } else {
        if (ctx.st.sp + state.squama >= state.enhance) {
          const ab = state.enhance === 1 ? 'basic1' : state.enhance === 2 ? 'basic2' : 'basic3';
          for (const t of enemies) out.push({ ability: ab, targets: [t] });
        } else {
          out.push({ ability: 'cancel', targets: [] });
        }
      }
      if (state.enhance > 0 && state.enhance < 3) out.push({ ability: 'cancel', targets: [] });
      return out;
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const pool = ctx.st.sp + state.squama;
      // Spend as many Skill Points as the pool allows, up to 3 enhancements.
      const targetEnh = Math.min(3, pool);
      if (state.enhance < targetEnh) return { ability: 'skill', targets: [] };
      if (state.enhance > targetEnh) return { ability: 'cancel', targets: [] };
      const ab = currentFormAbility(state);
      return { ability: ab.id, targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target) => {
      // 起蟄: +24% CRIT DMG against enemies with an Imaginary weakness (including implanted ones).
      const enemy = ctx.def(target).enemy;
      const weak = enemy?.weaknesses.includes('Imaginary') || ctx.unit(target).extraWeaknesses.includes('Imaginary');
      if (weak) mods.critDmg += 0.24;
    },
    immune: (ctx, _self, spec) => spec.kind === 'control' && ctx.random() < 0.35,
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      if (event.type === 'battleStart') {
        ctx.restoreEnergy(self, 15, '行跡·伏辰');
        return;
      }
      if (event.type === 'turnStart' && event.unit === self) {
        state.enhance = 0;
        return;
      }
      if (event.type === 'sp') {
        if (event.delta < 0 && event.unit !== undefined && ctx.def(event.unit).side === 'ally') addSpSpent(ctx, self, -event.delta);
        return;
      }
      if (event.type === 'ult') {
        if (event.unit !== self && ctx.def(event.unit).side === 'ally' && eid(ctx, self) >= 6 && ctx.alive(self)) {
          if (state.e6Stacks < 3) {
            state.e6Stacks += 1;
            ctx.note(`星魂6·見譙：下一次盤拏耀躍抗性穿透 +${20 * state.e6Stacks}%（${state.e6Stacks}/3）`);
          }
        }
        return;
      }
    },
  };
}


// =================================================================================================
// Black Swan (1307) — Nihility: 奧跡 (Arcana) stacking DoT, 揭露 (Epiphany), DoT-resistance shred
// =================================================================================================
const BS_ARCANA = 'bs:arcana';
const BS_EPIPHANY = 'bs:epiphany';
const BS_DEFDOWN = 'bs:defdown';
const BS_E1: [Element, string][] = [
  ['Wind', 'Wind_RES_PEN'],
  ['Physical', 'Physical_RES_PEN'],
  ['Fire', 'Fire_RES_PEN'],
  ['Lightning', 'Lightning_RES_PEN'],
];

export function blackswanKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  interface Frame { dots: Record<string, number>; }
  interface State {
    /** 奧跡 stacks per enemy index (mirrors the `bs:arcana` status). */
    arcana: Record<string, number>;
    /** Base kit: the once-per-Epiphany "do not reset" effect is still available. */
    epiphanyNoReset: Record<string, boolean>;
    /** E4: energy trigger already used for the current Epiphany on this enemy. */
    e4Used: Record<string, boolean>;
    /** E4: enemy with Epiphany died (captured before statuses clear). */
    e4Death: Record<string, boolean>;
    /** Open ability casts (base A4 counts DoT damage instances inside one ally attack). */
    frames: Frame[];
    /** Enhanced: true while the main Arcana tick's own hit is resolving (avoid double talent procs). */
    inArcanaTick: boolean;
    tech: boolean;
    syncing: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);

  /** Talent numbers for both the base (8 columns) and enhanced (4 columns) tables. */
  const talentVals = (ctx: Ctx, self: number) => {
    const l = lv(ctx, self, 'talent');
    if (isEnh(ctx, self)) {
      const p = char.enhanced?.skills.talent?.params;
      return {
        chance: svp(p, l, 0), base: svp(p, l, 1), per: svp(p, l, 2), adj: svp(p, l, 3),
        th3: 0, th7: 0, defIgnore: 0.2, cap: 50,
      };
    }
    return {
      base: sv(char, 'talent', l, 0), chance: sv(char, 'talent', l, 1), per: sv(char, 'talent', l, 2),
      th3: sv(char, 'talent', l, 3), adj: sv(char, 'talent', l, 4), th7: sv(char, 'talent', l, 5),
      defIgnore: sv(char, 'talent', l, 6), cap: sv(char, 'talent', l, 7),
    };
  };
  const skillDefDown = (ctx: Ctx, self: number): number => {
    const l = lv(ctx, self, 'skill');
    return isEnh(ctx, self) ? svp(char.enhanced?.skills.skill?.params, l, 1) : sv(char, 'skill', l, 3);
  };
  const ultVuln = (ctx: Ctx, self: number): number => {
    const l = lv(ctx, self, 'ult');
    return isEnh(ctx, self) ? svp(char.enhanced?.skills.ult?.params, l, 1) : sv(char, 'ult', l, 2);
  };

  const arcanaCap = (ctx: Ctx, self: number): number => 50 + (isEnh(ctx, self) && eid(ctx, self) >= 6 ? 30 : 0);
  const arcanaCount = (ctx: Ctx, self: number, t: number): number => stateOf(ctx, self).arcana[String(t)] ?? 0;
  const setArcana = (ctx: Ctx, self: number, t: number, n: number): void => {
    const state = stateOf(ctx, self);
    // Enhanced Arcana may exceed its cap until its next damage tick removes the excess.
    const next = Math.max(0, Math.min(isEnh(ctx, self) ? 999 : 50, Math.round(n)));
    const key = String(t);
    if (next <= 0) {
      delete state.arcana[key];
      ctx.removeStatus(t, BS_ARCANA);
      return;
    }
    state.arcana[key] = next;
    const tv = talentVals(ctx, self);
    // detonateDots multiplies dot.scaling by status.stacks → keep the per-stack share so the
    // detonated base equals ATK × (base + perStack × stacks).
    const perStack = (tv.base + tv.per * next) / next;
    const dot = { element: el, name: '奧跡', scaling: { ATK: perStack }, noAutoTick: true };
    const inst = ctx.status(t, BS_ARCANA);
    if (!inst) {
      ctx.apply(t, { id: BS_ARCANA, name: '奧跡', kind: 'dot', maxStacks: arcanaCap(ctx, self), dot }, self);
      const created = ctx.status(t, BS_ARCANA);
      if (created) {
        created.stacks = next;
        created.dot = dot;
      }
    } else {
      inst.stacks = next;
      inst.dot = dot;
    }
    ctx.touch(t);
  };
  /** Inflict Arcana stacks on an enemy (applies E6 / enhanced-Epiphany extra-stack rolls). */
  const applyArcana = (ctx: Ctx, self: number, t: number, n: number): number => {
    if (n <= 0 || !ctx.alive(t) || !ctx.isEnemy(t)) return 0;
    let total = n;
    if (isEnh(ctx, self)) {
      if (ctx.status(t, BS_EPIPHANY) !== undefined) {
        // Enhanced ult: during Epiphany each Arcana layer has a 50% fixed chance to add one extra layer.
        for (let k = 0; k < n; k++) if (ctx.random() < 0.5) total += 1;
      }
      // Enhanced E6: every Arcana layer applied adds one extra layer.
      if (eid(ctx, self) >= 6) total += n;
    } else if (eid(ctx, self) >= 6 && ctx.random() < 0.5) {
      total += 1; // base E6: 50% fixed chance for one extra layer
    }
    const before = arcanaCount(ctx, self, t);
    const cap = arcanaCap(ctx, self);
    const next = isEnh(ctx, self) ? before + total : Math.min(cap, before + total);
    setArcana(ctx, self, t, next);
    ctx.note(`奧跡 → ${ctx.def(t).name}（+${next - before} 層，共 ${next} 層）`);
    return next - before;
  };
  const rollArcana = (ctx: Ctx, self: number, t: number, n: number, baseChance: number): boolean => {
    if (!ctx.alive(t) || !ctx.isEnemy(t)) return false;
    const p = debuffChance(ctx, self, t, baseChance);
    if (!chance(ctx, p)) return false;
    applyArcana(ctx, self, t, n);
    return true;
  };
  const rollDefDown = (ctx: Ctx, self: number, t: number, baseChance = 1): boolean => {
    if (!ctx.alive(t) || !ctx.isEnemy(t)) return false;
    const p = debuffChance(ctx, self, t, baseChance);
    if (!chance(ctx, p)) return false;
    ctx.apply(t, { id: BS_DEFDOWN, name: '失墜·降防', kind: 'debuff', stats: { DEF_P: -skillDefDown(ctx, self) }, turns: 3 }, self);
    return true;
  };
  /** Elements among Wind/Physical/Fire/Lightning currently represented by DoTs (Epiphany or enhanced Arcana makes Arcana count as all four). */
  const dotTypes = (ctx: Ctx, self: number, t: number): Set<Element> => {
    const out = new Set<Element>();
    const u = ctx.unit(t);
    for (const s of u.statuses) {
      if (!s.dot || s.id === BS_ARCANA) continue;
      const e = s.dot.element;
      if (BS_E1.some(([el2]) => el2 === e)) out.add(e);
    }
    const hasArcana = ctx.unit(t).statuses.some((s) => s.id === BS_ARCANA && s.stacks > 0);
    if (hasArcana && (isEnh(ctx, self) || ctx.status(t, BS_EPIPHANY) !== undefined)) {
      for (const [el2] of BS_E1) out.add(el2);
    }
    return out;
  };
  const syncE1 = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    if (state.syncing) return;
    state.syncing = true;
    try {
      const active = ctx.alive(self) && eid(ctx, self) >= 1;
      for (const t of ctx.enemiesOf(self)) {
        const types = active ? dotTypes(ctx, self, t) : new Set<Element>();
        for (const [element, statKey] of BS_E1) {
          const sid = `bs:e1:${element}`;
          const has = types.has(element);
          const exists = ctx.status(t, sid) !== undefined;
          if (has && !exists) ctx.apply(t, { id: sid, name: '奧跡·抗性降低', kind: 'debuff', stats: { [statKey]: 0.25 } }, self);
          else if (!has && exists) ctx.removeStatus(t, sid);
        }
      }
    } finally {
      state.syncing = false;
    }
  };
  const applyEpiphany = (ctx: Ctx, self: number, t: number): void => {
    const state = stateOf(ctx, self);
    const enh = isEnh(ctx, self);
    // Enhanced Epiphany raises all damage taken (+25% VULN, +20% with E4); base only during
    // the enemy's own turn and E4 is Effect RES −10%.
    const stats: Stats = enh
      ? { VULN: ultVuln(ctx, self) + (eid(ctx, self) >= 4 ? 0.2 : 0) }
      : { TURN_VULN: ultVuln(ctx, self), ...(eid(ctx, self) >= 4 ? { EFFECT_RES_DOWN: 0.1 } : {}) };
    ctx.apply(t, { id: BS_EPIPHANY, name: '揭露', kind: 'debuff', stats, turns: 2 }, self);
    state.epiphanyNoReset[String(t)] = true;
    state.e4Used[String(t)] = false;
    state.e4Death[String(t)] = false;
  };
  const enemyNeighbors = (ctx: Ctx, dead: number): number[] => {
    const all: number[] = [];
    for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'enemy') all.push(i);
    all.sort((a, b) => ctx.def(a).order - ctx.def(b).order);
    const pos = all.indexOf(dead);
    const out: number[] = [];
    for (const k of [pos - 1, pos + 1]) {
      const j = all[k];
      if (j !== undefined && j !== dead && ctx.alive(j) && ctx.isEnemy(j)) out.push(j);
    }
    return out;
  };
  /** 奧跡 turn-start resolution: other DoTs may feed stacks, then Arcana deals damage (+ splash), then resets. */
  const tickArcana = (ctx: Ctx, self: number, t: number): void => {
    const state = stateOf(ctx, self);
    if (!ctx.alive(t) || !ctx.isEnemy(t)) return;
    const key = String(t);
    const n0 = arcanaCount(ctx, self, t);
    if (n0 <= 0) return;
    const tv = talentVals(ctx, self);
    // Base talent: each DoT instance taken at the start of the enemy's turn has a base chance to
    // add 1 Arcana. Enhanced talent triggers on every DoT damage instance instead (see afterHit).
    if (!isEnh(ctx, self)) {
      const otherDots = ctx.unit(t).statuses.filter((s) => s.dot && s.id !== BS_ARCANA).length;
      for (let k = 0; k < otherDots; k++) {
        if (!ctx.alive(t)) return;
        rollArcana(ctx, self, t, 1, tv.chance);
      }
    }
    const stacks = arcanaCount(ctx, self, t);
    if (stacks <= 0) return;
    const mult = tv.base + tv.per * stacks;
    const defIgnore = isEnh(ctx, self) ? 0.2 : (stacks >= tv.th7 ? tv.defIgnore : 0);
    state.inArcanaTick = isEnh(ctx, self);
    ctx.hit(self, t, { element: el, kind: 'dot', scaling: { ATK: mult }, ...(defIgnore ? { defIgnore } : {}), name: '奧跡' });
    state.inArcanaTick = false;
    if (!ctx.alive(t)) return;
    const epi = ctx.status(t, BS_EPIPHANY) !== undefined;
    const splash = isEnh(ctx, self) || stacks >= tv.th3;
    if (splash) {
      const adjMult = tv.adj;
      for (const a of adjacentFoes(ctx, self, t)) {
        if (!ctx.alive(a)) continue;
        ctx.hit(self, a, { element: el, kind: 'dot', scaling: { ATK: adjMult }, ...(defIgnore ? { defIgnore } : {}), name: '奧跡·相鄰' });
        if (!isEnh(ctx, self) && ctx.alive(a)) rollArcana(ctx, self, a, 1, tv.chance);
      }
    }
    // Reset: base once-per-Epiphany skips the reset; enhanced halves every tick unless Epiphany is up,
    // and removes stacks above the cap after the damage tick.
    if (isEnh(ctx, self)) {
      if (!epi) setArcana(ctx, self, t, Math.max(1, Math.ceil(arcanaCount(ctx, self, t) / 2)));
      const cap = arcanaCap(ctx, self);
      if (arcanaCount(ctx, self, t) > cap) setArcana(ctx, self, t, cap);
    } else if (epi && state.epiphanyNoReset[key]) {
      state.epiphanyNoReset[key] = false;
    } else {
      setArcana(ctx, self, t, 1);
    }
    // Arcana's own damage instance can also grant a stack (after the reset).
    if (ctx.alive(t)) rollArcana(ctx, self, t, 1, tv.chance);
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
      const enh = isEnh(ctx, self);
      const mult = enh ? svp(char.enhanced?.skills.basic?.params, l, 0) : sv(char, 'basic', l, 0);
      ctx.attack(self, t, atkHit(el, 'basic', mult, char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      if (!ctx.alive(t) || enh) return;
      // Base: 65% base chance to inflict 1 Arcana, plus one roll per existing DoT type on the target.
      rollArcana(ctx, self, t, 1, sv(char, 'basic', l, 1));
      const types = dotTypes(ctx, self, t);
      for (let k = 0; k < types.size; k++) rollArcana(ctx, self, t, 1, sv(char, 'basic', l, 2));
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
      const enh = isEnh(ctx, self);
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const mult = enh ? svp(char.enhanced?.skills.skill?.params, l, 0) : sv(char, 'skill', l, 0);
      const neighbors = adjacentFoes(ctx, self, first);
      ctx.attack(self, first, atkHit(el, 'skill', mult, 20, { name: char.skills.skill?.name }), 'skill', char.skills.skill?.name);
      for (const a of neighbors) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', mult, 10, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      const aliveTargets = [first, ...neighbors].filter((t) => ctx.alive(t));
      for (const t of aliveTargets) rollDefDown(ctx, self, t, 1.0);
      if (enh) return;
      for (const t of aliveTargets) rollArcana(ctx, self, t, 1, 1.0);
      if (ctx.alive(first)) {
        // 行跡·臟中躁動 (base): one 65% roll per DoT type present on the main target.
        const types = dotTypes(ctx, self, first);
        for (let k = 0; k < types.size; k++) rollArcana(ctx, self, first, 1, 0.65);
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
      const l = lv(ctx, self, 'ult');
      const enh = isEnh(ctx, self);
      const dmg = enh ? svp(char.enhanced?.skills.ult?.params, l, 0) : sv(char, 'ult', l, 0);
      const enemies = ctx.enemiesOf(self);
      for (const t of enemies) {
        applyEpiphany(ctx, self, t);
        ctx.note(`揭露 → ${ctx.def(t).name}（${enh ? '受到傷害提高' : '敵方回合內受傷提高'} ${(ultVuln(ctx, self) * 100).toFixed(1)}%，2 回合）`);
      }
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', dmg, 20), 'ult', char.skills.ult?.name);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：下一次戰鬥開始時，敵方每個單體有 150% 基礎機率陷入奧跡，成功者重複擲骰（每次機率減半）');
    },
  };

  const enterBattleEffects = (ctx: Ctx, self: number, targets: number[] = ctx.enemiesOf(self)): void => {
    for (const t of targets) {
      if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
      rollArcana(ctx, self, t, 1, 0.65); // 行跡·杯底端倪: 65% base chance
      if (isEnh(ctx, self) && eid(ctx, self) >= 2) rollArcana(ctx, self, t, 30, 1.0); // 加強 E2: 進場 30 層
      if (isEnh(ctx, self)) rollDefDown(ctx, self, t, 1.0); // enhanced: also 100% base chance skill DEF down
    }
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ arcana: {}, epiphanyNoReset: {}, e4Used: {}, e4Death: {}, frames: [], inArcanaTick: false, tech: false, syncing: false }),
    abilities: { basic, skill, ult, technique },
    modifyHit: (ctx, self, mods) => {
      if (isEnh(ctx, self)) return; // enhanced A6 is a team-wide aura in team.ts
      const boost = Math.min(0.72, 0.6 * (ctx.stats(self).EHR ?? 0));
      if (boost > 0) mods.dmgBoost += boost;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      switch (event.type) {
        case 'abilityStart':
          state.frames.push({ dots: {} });
          break;
        case 'abilityEnd':
          state.frames.pop();
          break;
        case 'battleStart': {
          if (state.tech) {
            for (const t of ctx.enemiesOf(self)) {
              let p = 1.5;
              for (let k = 0; k < 24; k++) {
                const ok = debuffChance(ctx, self, t, p) > 0 && chance(ctx, debuffChance(ctx, self, t, p));
                if (!ok) break;
                applyArcana(ctx, self, t, 1);
                p *= 0.5;
              }
            }
            state.tech = false;
          }
          enterBattleEffects(ctx, self);
          break;
        }
        case 'waveStart':
          enterBattleEffects(ctx, self);
          break;
        case 'turnStart': {
          if (!ctx.isEnemy(event.unit)) break;
          const t = event.unit;
          if (eid(ctx, self) >= 4 && ctx.status(t, BS_EPIPHANY) !== undefined) {
            if (isEnh(ctx, self)) {
              // Enhanced E4: restores 8 Energy at every turn start of an Epiphany target (no once-per-Epiphany limit).
              ctx.restoreEnergy(self, 8, '星魂4·淚水，亦是禮物');
            } else if (!state.e4Used[String(t)]) {
              state.e4Used[String(t)] = true;
              ctx.restoreEnergy(self, 8, '星魂4·淚水，亦是禮物');
            }
          }
          tickArcana(ctx, self, t);
          break;
        }
        case 'damage': {
          if (ctx.isEnemy(event.target) && eid(ctx, self) >= 4) {
            const u = ctx.unit(event.target);
            if (u.hp <= 1e-9 && ctx.status(event.target, BS_EPIPHANY) !== undefined) state.e4Death[String(event.target)] = true;
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) break;
          const t = event.unit;
          if (!ctx.isEnemy(t)) break;
          const key = String(t);
          if (eid(ctx, self) >= 4 && state.e4Death[key] && ctx.status(t, BS_EPIPHANY) !== undefined && (isEnh(ctx, self) || !state.e4Used[key])) {
            if (!isEnh(ctx, self)) state.e4Used[key] = true;
            ctx.restoreEnergy(self, 8, '星魂4·淚水，亦是禮物');
          }
          const deadArcana = state.arcana[key] ?? 0;
          if (!isEnh(ctx, self) && eid(ctx, self) >= 2 && deadArcana > 0) {
            for (const a of enemyNeighbors(ctx, t)) rollArcana(ctx, self, a, 6, 1.0);
          }
          delete state.arcana[key];
          delete state.epiphanyNoReset[key];
          delete state.e4Used[key];
          delete state.e4Death[key];
          break;
        }
        case 'phaseChange': {
          const key = String(event.unit);
          delete state.arcana[key];
          delete state.epiphanyNoReset[key];
          delete state.e4Used[key];
          delete state.e4Death[key];
          break;
        }
        case 'enemyEnter': {
          if (ctx.alive(self) && ctx.isEnemy(event.unit)) enterBattleEffects(ctx, self, [event.unit]);
          break;
        }
        case 'afterHit': {
          // Base A4: each DoT damage instance inside a single ally attack (e.g. Kafka detonation) can add 1 Arcana (max 3).
          if (!isEnh(ctx, self) && event.kind === 'dot' && state.frames.length > 0 && ctx.isEnemy(event.target) && event.source >= 0 && ctx.def(event.source).side === 'ally') {
            const frame = state.frames[state.frames.length - 1];
            const key = String(event.target);
            const n = frame.dots[key] ?? 0;
            if (n < 3) {
              frame.dots[key] = n + 1;
              rollArcana(ctx, self, event.target, 1, 0.65);
            }
          }
          // Enhanced talent: every DoT damage instance taken has a 65% base chance to add 1 Arcana
          // (the main Arcana tick handles its own roll after resetting, so skip that one hit).
          if (isEnh(ctx, self) && event.kind === 'dot' && ctx.isEnemy(event.target) && ctx.alive(event.target) && !state.inArcanaTick) {
            rollArcana(ctx, self, event.target, 1, 0.65);
          }
          break;
        }
        case 'afterAttack': {
          const targets = event.targets.filter((t) => ctx.isEnemy(t));
          if (event.unit === self) {
            if (isEnh(ctx, self) && (event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult')) {
              // Enhanced A2: targets hit by Black Swan's attack have 65% base chance to gain 5 Arcana.
              for (const t of targets) rollArcana(ctx, self, t, 5, 0.65);
            }
            if (isEnh(ctx, self) && (event.kind === 'basic' || event.kind === 'ult')) {
              // Enhanced A4: apply the Skill's DEF reduction after Basic/Ultimate attacks (100% base chance).
              for (const t of targets) rollDefDown(ctx, self, t, 1.0);
            }
          } else if (eid(ctx, self) >= 6 && ctx.def(event.unit).side === 'ally') {
            // E6: when an ally attacks an enemy, 65% base chance to inflict 1 Arcana.
            for (const t of targets) rollArcana(ctx, self, t, 1, 0.65);
          }
          break;
        }
        default:
          break;
      }
      if (eid(ctx, self) >= 1 || state.syncing) syncE1(ctx, self);
    },
  };
}


// =================================================================================================
// Firefly (1310) — Destruction: 完全燃燒 enhanced attacks, Fire weakness implant, Super Break, 超擊破
// =================================================================================================
export const FF_COUNTDOWN_ID = 'ff-countdown';
const FF_COMBUST = 'ff:combust';
const FF_WEAK = 'ff:weak';
const FF_GAMMA = 'ff:gamma';
/** Enhanced basic attack multiplier per basic level (1–10): 100%–280% ATK. */
const FF_ENH_BASIC = [1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.4, 2.6, 2.8];

interface FFCountdownState { active: boolean }

export function fireflyKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    /** 完全燃燒 (Combustion) state. */
    combust: boolean;
    /** Technique used: every wave start adds Fire weakness and attacks. */
    tech: boolean;
    /** Enhanced A2: countdown delays used in this Combustion (max 3). */
    delayUsed: number;
    /** E2: extra turn is available again (reset at own turn start). */
    e2Ready: boolean;
    /** Current action is an enhanced basic/skill (for E2 / A2 break-and-kill checks). */
    enhAttack: boolean;
    /** Current enhanced attack (for the ultimate's +Break DMG taken). */
    ultAttack: boolean;
    /** Fire weaknesses added by Firefly (for expiry cleanup). */
    fireWeak: Record<string, boolean>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isEnh = (ctx: Ctx, self: number): boolean => ctx.def(self).enhanced === true;
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const countdownOf = (ctx: Ctx, self: number): number => {
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.summon && d.master === self && d.kit.id === FF_COUNTDOWN_ID) return i;
    }
    return -1;
  };
  const isFireWeak = (ctx: Ctx, t: number): boolean =>
    (ctx.def(t).enemy?.weaknesses.includes('Fire') ?? false) || ctx.unit(t).extraWeaknesses.includes('Fire');
  /** Add a Fire weakness for 2 turns (no effect if the enemy already has Fire weakness natively). */
  const addFireWeak = (ctx: Ctx, self: number, t: number, turns = 2): void => {
    if (!ctx.alive(t) || !ctx.isEnemy(t)) return;
    const enemy = ctx.def(t).enemy;
    if (!enemy || enemy.weaknesses.includes('Fire')) return;
    const state = stateOf(ctx, self);
    state.fireWeak[String(t)] = true;
    ctx.apply(t, { id: FF_WEAK, name: '火屬性弱點', kind: 'debuff', turns, implantedElements: ['Fire'] }, self);
    ctx.touch(t);
  };
  /** Clean up tracking markers whose status expired or whose enemy left (`extraWeaknesses` is reference-counted by the engine). */
  const cleanupWeak = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    for (const key of Object.keys(state.fireWeak)) {
      const t = Number(key);
      if (ctx.alive(t) && ctx.isEnemy(t) && ctx.status(t, FF_WEAK) !== undefined) continue;
      delete state.fireWeak[key];
    }
  };
  /** A6 γ模組-過載核心: ATK above 1800 gives +0.8% Break Effect per 10 ATK over (kept as a synced buff). */
  const syncGamma = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const atk = ctx.stats(self).ATK ?? 0;
    const bonus = Math.max(0, Math.floor((atk - 1800) / 10 + 1e-9)) * 0.008;
    const inst = ctx.status(self, FF_GAMMA);
    if (bonus <= 0) {
      if (inst) ctx.removeStatus(self, FF_GAMMA);
      return;
    }
    if (inst) {
      if ((inst.stats?.BE ?? 0) !== bonus) {
        inst.stats = { BE: bonus };
        ctx.touch(self);
      }
    } else {
      ctx.apply(self, { id: FF_GAMMA, name: 'γ模組-過載核心', kind: 'buff', stats: { BE: bonus } }, self);
    }
  };
  const exitCombust = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    if (!state.combust) return;
    state.combust = false;
    state.ultAttack = false;
    ctx.removeStatus(self, FF_COMBUST);
    const cd = countdownOf(ctx, self);
    if (cd >= 0) {
      const cst = modState<FFCountdownState>(ctx, cd, FF_COUNTDOWN_ID);
      cst.active = false;
      ctx.touch(cd);
      ctx.unit(cd).av = Number.POSITIVE_INFINITY;
    }
    ctx.note('解除【完全燃燒】');
  };
  const enterCombust = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    const l = lv(ctx, self, 'ult');
    const tl = lv(ctx, self, 'talent');
    const enh = isEnh(ctx, self);
    const speed = enh ? svp(char.enhanced?.skills.ult?.params, l, 0) : sv(char, 'ult', l, 2);
    const stats: Stats = {
      SPD_C: speed,
      RES: sv(char, 'talent', tl, 3) + (eid(ctx, self) >= 4 ? 0.5 : 0),
    };
    if (enh) stats.BE = 0.25; // enhanced A2
    if (eid(ctx, self) >= 6) stats.RES_PEN = 0.2; // E6: +20% Fire RES PEN
    ctx.apply(self, { id: FF_COMBUST, name: '完全燃燒', kind: 'buff', stats, durationLabel: '完全燃燒期間' }, self);
    state.combust = true;
    state.delayUsed = 0;
    const cd = countdownOf(ctx, self);
    if (cd >= 0) {
      const cst = modState<FFCountdownState>(ctx, cd, FF_COUNTDOWN_ID);
      cst.active = true;
      ctx.touch(cd);
      ctx.unit(cd).av = ctx.rules.cycleAv / 70;
    }
    ctx.advance(self, 1);
    ctx.note(`進入【完全燃燒】（速度 +${speed}、倒計時 70 速；強化普攻／強化戰技）`);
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
      const l = lv(ctx, self, 'basic');
      const mult = isEnh(ctx, self) ? svp(char.enhanced?.skills.basic?.params, l, 0) : sv(char, 'basic', l, 0);
      ctx.attack(self, t, atkHit(el, 'basic', mult, 10, { name: char.skills.basic?.name }), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const enh = isEnh(ctx, self);
      const mult = enh ? svp(char.enhanced?.skills.skill?.params, l, 1) : sv(char, 'skill', l, 0);
      const restoreRatio = enh ? svp(char.enhanced?.skills.skill?.params, l, 0) : sv(char, 'skill', l, 2);
      // Consume 40% max HP (to at least 1 HP), then fixed Energy restore (not ERR-scaled).
      const u = ctx.unit(self);
      const cost = u.maxHp * 0.4;
      u.hp = Math.max(1, u.hp - cost);
      ctx.touch(self);
      ctx.note(`指令·天火轟擊：消耗生命 ${Math.round(cost)} → HP ${Math.round(u.hp)}/${Math.round(u.maxHp)}`);
      ctx.restoreEnergy(self, ctx.def(self).maxEnergy * restoreRatio, '指令·天火轟擊');
      ctx.attack(self, t, atkHit(el, 'skill', mult, 20, { name: char.skills.skill?.name }), 'skill', char.skills.skill?.name);
      ctx.advance(self, 0.25);
    },
  };
  /** Convert an already-computed effective toughness reduction into Super Break damage. */
  const superBreakEff = (ctx: Ctx, self: number, t: number, toughEff: number, defIgnore?: number): void => {
    const enh = isEnh(ctx, self);
    const be = ctx.stats(self).BE ?? 0;
    const ratio = enh ? (be >= 3 ? 1.5 : be >= 1.5 ? 1.0 : 0) : (be >= 3.6 ? 0.5 : be >= 2.0 ? 0.35 : 0);
    if (ratio <= 0 || toughEff <= 0) return;
    const base = ctx.rules.breakBase(ctx.def(self).level) * (toughEff / 10) * (1 + be) * ratio;
    ctx.hit(self, t, { element: el, kind: 'superBreak', baseOverride: base, ...(defIgnore ? { defIgnore } : {}), name: '超擊破' });
  };
  /** One enhanced basic/skill hit: +50% Break Efficiency (+50% E6), A2 55% off-weakness, ult break-vulnerability, super break. */
  const enhHit = (ctx: Ctx, self: number, t: number, mult: number, tough: number, kind: 'basic' | 'skill', name: string, defIgnore?: number): void => {
    const e = eid(ctx, self);
    const effBonus = 0.5 + (e >= 6 ? 0.5 : 0);
    // The engine multiplies toughness by (1 + BREAK_EFF); express the kit bonus additively with it.
    const breakEffStat = ctx.stats(self).BREAK_EFF ?? 0;
    const toughAdj = (tough * (1 + effBonus + breakEffStat)) / (1 + breakEffStat);
    const wasBroken = ctx.unit(t).broken;
    const beforeTough = wasBroken ? 0 : ctx.unit(t).toughness;
    const fireWeak = isFireWeak(ctx, t);
    const factor = fireWeak ? 1 : (isEnh(ctx, self) ? 0 : 0.55);
    const effTough = tough * (1 + effBonus + breakEffStat) * factor;
    ctx.attack(
      self,
      t,
      atkHit(el, kind, mult, toughAdj, {
        ...(factor !== 1 ? { toughnessFactor: factor } : {}),
        ...(defIgnore ? { defIgnore } : {}),
        name,
      }),
      kind,
      name,
    );
    if (!ctx.alive(t)) return;
    if (wasBroken) {
      // Already broken: the full toughness reduction converts to Super Break.
      superBreakEff(ctx, self, t, effTough, defIgnore);
    } else if (ctx.unit(t).broken) {
      // Breaking hit: only the toughness reduction beyond what was left before the hit is overflow.
      const overflow = effTough - beforeTough;
      superBreakEff(ctx, self, t, overflow, defIgnore);
    }
  };
  const enhBasic: Ability = {
    id: 'enhBasic',
    kind: 'basic',
    name: '火螢Ⅳ型-底火斬擊',
    energy: 0,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'basic');
      const enh = isEnh(ctx, self);
      const mult = enh ? svp(char.enhanced?.skills.basic?.params, l, 1) : FF_ENH_BASIC[Math.min(9, Math.max(0, l - 1))];
      // Heal 20% Max HP.
      ctx.heal(self, self, { HP: 0.2 }, 0);
      state.enhAttack = true;
      state.ultAttack = true;
      try {
        enhHit(ctx, self, t, mult, 15, 'basic', '火螢Ⅳ型-底火斬擊');
      } finally {
        state.enhAttack = false;
        state.ultAttack = false;
      }
    },
  };
  const enhSkill: Ability = {
    id: 'enhSkill',
    kind: 'skill',
    name: '火螢Ⅳ型-死星過載',
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'skill');
      const enh = isEnh(ctx, self);
      const e = eid(ctx, self);
      const be = Math.min(ctx.stats(self).BE ?? 0, 3.6);
      // Enhanced skill: base centre 100–200% (same growth as the skill's col0), +20% BE; adjacent half (+10% BE).
      const centreBase = sv(char, 'skill', l, 0);
      const mainMult = centreBase + 0.2 * be;
      const adjMult = centreBase / 2 + 0.1 * be;
      const defIgnore = e >= 1 ? 0.15 : undefined;
      // E1: enhanced skill consumes no Skill Point; otherwise it costs 1.
      if (e < 1) ctx.changeSp(-1, self);
      // 1) Heal 25% Max HP.
      ctx.heal(self, self, { HP: 0.25 }, 0);
      // 2) Implant Fire weakness: target always; adjacent targets too when enhanced.
      const adj = adjacentFoes(ctx, self, first);
      addFireWeak(ctx, self, first, 2);
      if (enh) for (const a of adj) addFireWeak(ctx, self, a, 2);
      // 3) Damage main and adjacent (does not consume Skill Points with E1, otherwise costs 1).
      state.enhAttack = true;
      state.ultAttack = true;
      try {
        enhHit(ctx, self, first, mainMult, 30, 'skill', '火螢Ⅳ型-死星過載', defIgnore);
        for (const a of adj) if (ctx.alive(a)) enhHit(ctx, self, a, adjMult, 15, 'skill', '火螢Ⅳ型-死星過載·擴散', defIgnore);
      } finally {
        state.enhAttack = false;
        state.ultAttack = false;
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
      const state = stateOf(ctx, self);
      if (state.combust) return;
      enterCombust(ctx, self);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：每個波次開始時為敵方全體添加火屬性弱點（2 回合），並造成 200% 攻擊力火屬性傷害');
    },
  };
  const techniqueWave = (ctx: Ctx, self: number): void => {
    const enemies = ctx.enemiesOf(self);
    for (const t of enemies) addFireWeak(ctx, self, t, 2);
    if (enemies.length) {
      ctx.attack(self, enemies, atkHit(el, 'technique', 2.0, 20, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
    }
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ combust: false, tech: false, delayUsed: 0, e2Ready: true, enhAttack: false, ultAttack: false, fireWeak: {} }),
    abilities: { basic, skill, enhBasic, enhSkill, ult, technique },
    options: (ctx, self) => {
      const state = stateOf(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (state.combust) {
        const canSkill = eid(ctx, self) >= 1 || ctx.st.sp >= 1;
        const out: { ability: string; targets: number[] }[] = enemies.map((t) => ({ ability: 'enhBasic', targets: [t] }));
        if (canSkill) out.push(...enemies.map((t) => ({ ability: 'enhSkill', targets: [t] })));
        return out;
      }
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => (stateOf(ctx, self).combust ? [] : [{ ability: 'ult', targets: [] }]),
    decide: (ctx, self) => {
      const state = stateOf(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (state.combust) {
        const canSkill = eid(ctx, self) >= 1 || ctx.st.sp >= 1;
        return canSkill ? { ability: 'enhSkill', targets: [enemies[0]] } : { ability: 'enhBasic', targets: [enemies[0]] };
      }
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      const state = stateOf(ctx, self);
      if (state.ultAttack && state.combust && (hit.kind === 'break' || hit.kind === 'superBreak')) {
        const l = lv(ctx, self, 'ult');
        const vuln = isEnh(ctx, self) ? svp(char.enhanced?.skills.ult?.params, l, 1) : sv(char, 'ult', l, 0);
        mods.vuln += vuln;
      }
    },
    modifyIncoming: (ctx, self, mods) => {
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'talent');
      const maxDR = sv(char, 'talent', l, 0);
      const u = ctx.unit(self);
      const ratio = u.maxHp > 0 ? u.hp / u.maxHp : 1;
      const dr = state.combust ? maxDR : maxDR * Math.min(1, Math.max(0, (1 - ratio) / 0.8));
      if (dr > 0) mods.dmgReduction = (mods.dmgReduction ?? 0) + dr;
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          syncGamma(ctx, self);
          cleanupWeak(ctx, self);
          // 天賦: at battle start, restore Energy to 50% if below.
          const maxE = ctx.def(self).maxEnergy;
          const cur = ctx.unit(self).energy;
          if (cur < maxE * 0.5 - 1e-9) ctx.restoreEnergy(self, maxE * 0.5 - cur, '天賦·繭式源火中樞');
          if (state.tech) techniqueWave(ctx, self);
          break;
        }
        case 'waveStart': {
          cleanupWeak(ctx, self);
          if (state.tech) techniqueWave(ctx, self);
          break;
        }
        case 'turnStart': {
          if (event.unit === self) state.e2Ready = true;
          cleanupWeak(ctx, self);
          break;
        }
        case 'turnEnd':
          cleanupWeak(ctx, self);
          break;
        case 'beforeAttack': {
          if (event.unit === self) syncGamma(ctx, self);
          break;
        }
        case 'break': {
          if (event.source === self && state.combust && state.enhAttack) {
            if (isEnh(ctx, self) && state.delayUsed < 3) {
              const cd = countdownOf(ctx, self);
              if (cd >= 0) {
                state.delayUsed += 1;
                ctx.delay(cd, 0.1);
                ctx.note(`加強·α模組：完全燃燒倒計時延後 10%（${state.delayUsed}/3）`);
              }
            }
            if (eid(ctx, self) >= 2 && state.e2Ready) {
              state.e2Ready = false;
              ctx.extraTurn(self);
              ctx.note('星魂2·自破碎的天空墜落：擊破目標 → 立即獲得額外回合');
            }
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            exitCombust(ctx, self);
            delete state.fireWeak[String(self)];
            break;
          }
          if (event.source === self && state.combust && state.enhAttack && eid(ctx, self) >= 2 && state.e2Ready) {
            state.e2Ready = false;
            ctx.extraTurn(self);
            ctx.note('星魂2·自破碎的天空墜落：消滅目標 → 立即獲得額外回合');
          }
          delete state.fireWeak[String(event.unit)];
          break;
        }
        case 'phaseChange': {
          delete state.fireWeak[String(event.unit)];
          break;
        }
        case 'energy': {
          if (event.unit === self && ctx.alive(self)) {
            const maxE = ctx.def(self).maxEnergy;
            if (ctx.unit(self).energy >= maxE - 1e-9) {
              // 天賦: reaching full Energy cleanses all debuffs.
              let cleansed = 0;
              for (const s of [...ctx.unit(self).statuses]) {
                if (s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control') {
                  ctx.removeStatus(self, s.id);
                  cleansed += 1;
                }
              }
              if (cleansed > 0) ctx.note(`天賦·能量達上限：解除 ${cleansed} 個負面效果`);
            }
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/** Firefly's 完全燃燒 countdown: fixed 70 SPD while active, 0 otherwise; exits Combustion on its turn. */
export function fireflyCountdownDef(masterIndex: number, level: number, ffChar: CharacterData): UnitDef {
  const kit: Kit = {
    id: FF_COUNTDOWN_ID,
    name: '完全燃燒倒數',
    createState: (): FFCountdownState => ({ active: false }),
    stats: (ctx, self) => {
      const st = modState<FFCountdownState>(ctx, self, FF_COUNTDOWN_ID);
      return { SPD_C: st.active ? 0 : -70 };
    },
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '完全燃燒結束',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const master = ctx.def(self).master!;
          const st = modState<FFCountdownState>(ctx, self, FF_COUNTDOWN_ID);
          st.active = false;
          ctx.touch(self);
          // Firefly leaves Combustion; remove her combustion status via her kit event helper.
          ctx.note('完全燃燒倒計時結束 → 裝甲「薩姆」解除完全燃燒');
          const def = ctx.def(master);
          if (def.kit.id === 'char:1310') {
            const m = modState<{ combust: boolean; ultAttack: boolean }>(ctx, master, 'char:1310');
            m.combust = false;
            m.ultAttack = false;
            ctx.removeStatus(master, FF_COMBUST);
            ctx.touch(master);
          }
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `ff-countdown:${masterIndex}`,
    name: '完全燃燒倒數',
    side: 'ally',
    order: 103 + masterIndex,
    element: ffChar.element,
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 70 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    countdown: true,
    master: masterIndex,
    kit,
  };
}


// =================================================================================================
// Dr. Ratio (1305) — Hunt: debuff-count synergy, fixed-chance follow-up, ultimate mark triggers
// =================================================================================================
const RATIO_MARK = 'ratio:mark';

export function ratioKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    /** 智者的短見: latest ultimate target and remaining ally-attack triggers. */
    markTarget: number;
    markLeft: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const debuffCount = (ctx: Ctx, t: number): number =>
    ctx.isEnemy(t) ? ctx.unit(t).statuses.filter((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control').length : 0;
  const sortedEnemies = (ctx: Ctx, self: number): number[] =>
    [...ctx.enemiesOf(self)].sort((a, b) => debuffCount(ctx, b) - debuffCount(ctx, a));
  const clearMark = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    if (state.markTarget >= 0) ctx.removeStatus(state.markTarget, RATIO_MARK);
    state.markTarget = -1;
    state.markLeft = 0;
  };
  /** A2 歸納: gain one stack per debuff on the skill target (max 6, or 10 with E1). */
  const addInduct = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0) return;
    const cap = 6 + (eid(ctx, self) >= 1 ? 4 : 0);
    const spec = { id: 'ratio:induct', name: '歸納', kind: 'buff' as const, stats: { CR: 0.025, CD: 0.05 }, maxStacks: cap };
    const cur = ctx.status(self, 'ratio:induct')?.stacks ?? 0;
    const add = Math.min(cap - cur, n);
    for (let k = 0; k < add; k++) ctx.apply(self, spec, self);
    if (add > 0) ctx.note(`歸納 +${add} 層 → ${Math.min(cap, cur + add)}/${cap}`);
  };
  /** Talent fixed chance: 40% + 20% per debuff on the target (ignores EHR / Effect RES). */
  const talentRoll = (ctx: Ctx, self: number, debuffs: number): boolean => {
    const l = lv(ctx, self, 'talent');
    const p = Math.min(1, sv(char, 'talent', l, 1) + sv(char, 'talent', l, 2) * debuffs);
    return ctx.random() < p;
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
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? sortedEnemies(ctx, self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const before = debuffCount(ctx, t);
      ctx.attack(self, t, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      // A4 演繹: 100% base chance to reduce the target's Effect RES by 10% for 2 turns.
      if (ctx.alive(t)) tryDebuff(ctx, self, t, { id: 'ratio:eres', name: '演繹', kind: 'debuff', stats: { EFFECT_RES_DOWN: 0.1 }, turns: 2 }, 1.0);
      const after = ctx.alive(t) ? debuffCount(ctx, t) : before;
      // A2 歸納 stacks from debuffs on the skill target.
      addInduct(ctx, self, after);
      // Talent: fixed chance to launch the follow-up.
      if (ctx.enemiesOf(self).length && talentRoll(ctx, self, after)) {
        ctx.note(`天賦·我思故我在：固定機率觸發（目標負面 ${after} 個 → ${Math.round(Math.min(1, 0.4 + 0.2 * after) * 100)}%）`);
        ctx.queueFua(self, 'fua', [t]);
      } else {
        ctx.note(`天賦·我思故我在：未觸發（目標負面 ${after} 個）`);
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
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const t = targets[0] ?? sortedEnemies(ctx, self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      clearMark(ctx, self);
      if (ctx.alive(t)) {
        state.markTarget = t;
        state.markLeft = 2 + (eid(ctx, self) >= 6 ? 1 : 0);
        ctx.apply(t, { id: RATIO_MARK, name: '智者的短見', kind: 'debuff', durationLabel: '直至追擊觸發完畢' }, self);
        ctx.note(`智者的短見 → ${ctx.def(t).name}（可觸發 ${state.markLeft} 次）`);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      for (const t of ctx.enemiesOf(self)) {
        tryDebuff(ctx, self, t, { id: 'ratio:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.15 }, turns: 2 }, 1.0);
      }
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '我思故我在',
    energy: char.skills.talent?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      let t = targets[0] ?? -1;
      if (t < 0 || !ctx.alive(t) || !ctx.isEnemy(t)) t = randomFoe(ctx, self);
      if (t < 0) return;
      const l = lv(ctx, self, 'talent');
      if (eid(ctx, self) >= 4) ctx.restoreEnergy(self, 15, '星魂4·盲目造痴愚');
      const mult = sv(char, 'talent', l, 0) * (eid(ctx, self) >= 6 ? 1.5 : 1);
      ctx.attack(self, t, atkHit(el, 'fua', mult, char.skills.talent?.toughness ?? 10, { name: '我思故我在' }), 'fua', '我思故我在');
      // E2 顯微而闡幽: extra 20% ATK additional damage per debuff on the target, max 4 per follow-up.
      if (eid(ctx, self) >= 2 && ctx.alive(t)) {
        const n = Math.min(4, debuffCount(ctx, t));
        for (let k = 0; k < n; k++) {
          if (!ctx.alive(t)) break;
          ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.2 }, name: '顯微而闡幽' });
        }
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ markTarget: -1, markLeft: 0 }),
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = sortedEnemies(ctx, self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => {
      const enemies = sortedEnemies(ctx, self);
      return enemies.length ? enemies.map((t) => ({ ability: 'ult', targets: [t] })) : [{ ability: 'ult', targets: [] }];
    },
    decide: (ctx, self) => {
      const enemies = sortedEnemies(ctx, self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break') return;
      // A6 推理: with ≥3 debuffs on the target, +10% DMG per debuff (max +50%).
      const n = debuffCount(ctx, target);
      if (n >= 3) mods.dmgBoost += Math.min(0.5, 0.1 * n);
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'battleStart': {
          // E1: immediately gain 4 stacks of 歸納 at battle start.
          if (eid(ctx, self) >= 1) addInduct(ctx, self, 4);
          break;
        }
        case 'afterAttack': {
          // 智者的短見: when an ally attacks the marked target, launch the talent follow-up (limited triggers).
          if (event.unit === self || state.markTarget < 0 || state.markLeft <= 0) break;
          if (ctx.def(event.unit).side !== 'ally') break;
          if (!event.targets.includes(state.markTarget) || !ctx.alive(state.markTarget)) break;
          state.markLeft -= 1;
          const t = state.markTarget;
          ctx.note(`智者的短見觸發（剩餘 ${state.markLeft} 次）`);
          ctx.queueFua(self, 'fua', [t]);
          if (state.markLeft <= 0) clearMark(ctx, self);
          break;
        }
        case 'unitDown': {
          if (event.unit === state.markTarget) {
            clearMark(ctx, self);
          }
          break;
        }
        case 'phaseChange': {
          if (event.unit === state.markTarget) clearMark(ctx, self);
          break;
        }
        default:
          break;
      }
    },
  };
}


// =================================================================================================
// Jiaoqiu (1218) — Nihility: 燼煨 (Embers: vulnerability + Burn DoT), ultimate Zone, EHR→ATK
// =================================================================================================
const JQ_EMBERS = 'jq:embers';
const JQ_ZONE = 'jq:zone';

export function jiaoqiuKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    /** 燼煨 stacks per enemy (mirrors the `jq:embers` status). */
    embers: Record<string, number>;
    /** 結界 remaining turns (ticks at Jiaoqiu's turn start). */
    zoneLeft: number;
    /** Zone ember-proc counter (max 6 per Zone; reset on each ultimate). */
    zoneTriggers: number;
    /** Highest 燼煨 stack count seen while the current Zone has been open (for A6). */
    zoneMax: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const emberCap = (ctx: Ctx, self: number): number => 5 + (eid(ctx, self) >= 6 ? 4 : 0);
  const emberCount = (ctx: Ctx, self: number, t: number): number => stateOf(ctx, self).embers[String(t)] ?? 0;
  const cleanupEmbers = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    for (const key of Object.keys(state.embers)) {
      const t = Number(key);
      if (!ctx.alive(t) || !ctx.isEnemy(t) || ctx.status(t, JQ_EMBERS) === undefined) delete state.embers[key];
    }
  };
  /** Write an absolute 燼煨 stack count, keeping status stacks, dynamic VULN/RES stats and Burn payload in sync. */
  const setEmbers = (ctx: Ctx, self: number, t: number, n: number): void => {
    const state = stateOf(ctx, self);
    const key = String(t);
    const next = Math.max(0, Math.min(emberCap(ctx, self), Math.round(n)));
    if (next <= 0) {
      delete state.embers[key];
      ctx.removeStatus(t, JQ_EMBERS);
      return;
    }
    state.embers[key] = next;
    if (state.zoneLeft > 0) state.zoneMax = Math.max(state.zoneMax, next);
    const l = lv(ctx, self, 'talent');
    const totalVuln = sv(char, 'talent', l, 1) + sv(char, 'talent', l, 2) * (next - 1);
    // Engine multiplies per-stack stats by `stacks`, so divide VULN by the stack count.
    const stats: Stats = { VULN: totalVuln / next };
    if (eid(ctx, self) >= 6) stats.RES_PEN = 0.03; // E6: each stack lowers all-type RES by 3%
    // E2: 燼煨's Fire DoT multiplier +300% (×4). Divide by stacks for the engine's tick multiplication.
    const dotMult = (sv(char, 'talent', l, 5) * (eid(ctx, self) >= 2 ? 4 : 1)) / next;
    const dot = { element: el, name: '燼煨', scaling: { ATK: dotMult } };
    const inst = ctx.status(t, JQ_EMBERS);
    if (!inst) {
      ctx.apply(t, { id: JQ_EMBERS, name: '燼煨', kind: 'dot', maxStacks: emberCap(ctx, self), turns: 2, dot, stats }, self);
      const created = ctx.status(t, JQ_EMBERS);
      if (created) {
        created.stacks = next;
        created.dot = dot;
        created.stats = stats;
      }
    } else {
      inst.stacks = next;
      inst.dot = dot;
      inst.stats = stats;
      inst.remaining = 2;
    }
    ctx.touch(t);
  };
  /** Roll a debuff to add `n` 燼煨 stacks (E1: talent-triggered applications get +1 extra stack). */
  const applyEmbers = (ctx: Ctx, self: number, t: number, n: number, baseChance: number, fromTalent: boolean): boolean => {
    if (!ctx.alive(t) || !ctx.isEnemy(t) || n <= 0) return false;
    const p = debuffChance(ctx, self, t, baseChance);
    if (!chance(ctx, p)) {
      ctx.note(`燼煨未命中 ${ctx.def(t).name}（${(p * 100).toFixed(0)}%）`);
      return false;
    }
    const add = n + (eid(ctx, self) >= 1 && fromTalent ? 1 : 0);
    const before = emberCount(ctx, self, t);
    setEmbers(ctx, self, t, before + add);
    ctx.note(`燼煨 → ${ctx.def(t).name}（+${Math.max(0, emberCount(ctx, self, t) - before)}，共 ${emberCount(ctx, self, t)} 層）`);
    return true;
  };
  const zoneStats = (ctx: Ctx, self: number): Stats => {
    const l = lv(ctx, self, 'ult');
    const stats: Stats = { ULT_VULN: sv(char, 'ult', l, 2) };
    if (eid(ctx, self) >= 4) stats.ATK_P = -0.15; // E4: enemies in the Zone have −15% ATK
    return stats;
  };
  const closeZone = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    state.zoneLeft = 0;
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, JQ_ZONE);
    ctx.note('椒丘的結界結束');
  };
  const openZone = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    state.zoneLeft = sv(char, 'ult', lv(ctx, self, 'ult'), 3);
    state.zoneTriggers = 0;
    let max = 0;
    for (const e of ctx.enemiesOf(self)) max = Math.max(max, emberCount(ctx, self, e));
    state.zoneMax = max;
    const stats = zoneStats(ctx, self);
    for (const e of ctx.enemiesOf(self)) {
      ctx.apply(e, { id: JQ_ZONE, name: '鼎陣妙法', kind: 'debuff', stats, turns: state.zoneLeft, manualTurns: true }, self);
    }
    ctx.note(`椒丘開啟結界（${state.zoneLeft} 回合；結界中敵方受到終結技傷害 +${(sv(char, 'ult', lv(ctx, self, 'ult'), 2) * 100).toFixed(1)}%${eid(ctx, self) >= 4 ? '、攻擊 −15%' : ''}）`);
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
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      if (ctx.alive(t)) applyEmbers(ctx, self, t, 1, 1.0, true);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const first = targets[0] ?? ctx.enemiesOf(self)[0];
      if (first === undefined) return;
      const l = lv(ctx, self, 'skill');
      const main = sv(char, 'skill', l, 0);
      const adj = sv(char, 'skill', l, 1);
      const neighbors = adjacentFoes(ctx, self, first);
      ctx.attack(self, first, atkHit(el, 'skill', main, 20, { name: char.skills.skill?.name }), 'skill', char.skills.skill?.name);
      for (const a of neighbors) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', adj, 10, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      if (ctx.alive(first)) {
        // Skill effect: 1 stack on the primary target, then the talent hit application (+1, +1 more with E1).
        applyEmbers(ctx, self, first, 1, 1.0, false);
        applyEmbers(ctx, self, first, 1, 1.0, true);
      }
      for (const a of neighbors) if (ctx.alive(a)) applyEmbers(ctx, self, a, 1, 1.0, true);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      // Equalize every enemy's 燼煨 to the highest stack count currently on the field.
      let max = 0;
      for (const e of enemies) max = Math.max(max, emberCount(ctx, self, e));
      if (max > 0) for (const e of enemies) setEmbers(ctx, self, e, max);
      openZone(ctx, self);
      state.zoneMax = Math.max(state.zoneMax, max);
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      for (const e of enemies) if (ctx.alive(e)) applyEmbers(ctx, self, e, 1, 1.0, true);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      ctx.attack(self, enemies, atkHit(el, 'technique', 1.0, 0, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
      for (const e of enemies) if (ctx.alive(e)) applyEmbers(ctx, self, e, 1, 1.0, false);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ embers: {}, zoneLeft: 0, zoneTriggers: 0, zoneMax: 0 }),
    abilities: { basic, skill, ult, technique },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break') return;
      // A4 舉炊: EHR above 80% grants +60% ATK per 15% over (max +240%), applied as a base multiplier.
      const ehr = ctx.stats(self).EHR ?? 0;
      if (ehr <= 0.8 + 1e-9) return;
      const steps = Math.floor((ehr - 0.8) / 0.15 + 1e-9);
      const boost = Math.min(2.4, 0.6 * steps);
      if (boost <= 0) return;
      const atk = ctx.stats(self).ATK ?? 0;
      const baseAtk = ctx.def(self).base.ATK;
      if (atk > 0 && baseAtk > 0) mods.baseMult = (mods.baseMult ?? 1) * ((atk + baseAtk * boost) / atk);
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // A2: restore 15 Energy at battle start.
          ctx.restoreEnergy(self, 15, '行跡·戰鬥開始回能');
          break;
        }
        case 'turnStart': {
          if (!event.extra && event.unit === self) {
            if (state.zoneLeft > 0) {
              state.zoneLeft -= 1;
              if (state.zoneLeft <= 0) closeZone(ctx, self);
              else {
                ctx.note(`椒丘結界剩餘 ${state.zoneLeft} 回合`);
                for (const e of ctx.enemiesOf(self)) setManualRemaining(ctx, e, JQ_ZONE, state.zoneLeft);
              }
            }
          } else if (ctx.isEnemy(event.unit) && state.zoneLeft > 0) {
            // Zone: enemies taking action have a base chance to gain 1 燼煨 (max 6 triggers per Zone).
            const t = event.unit;
            if (state.zoneTriggers < 6) {
              state.zoneTriggers += 1;
              const l = lv(ctx, self, 'ult');
              applyEmbers(ctx, self, t, 1, sv(char, 'ult', l, 1), false);
            }
          }
          break;
        }
        case 'waveStart': {
          if (state.zoneLeft > 0) {
            const stats = zoneStats(ctx, self);
            const stacks = Math.max(1, state.zoneMax);
            for (const e of ctx.enemiesOf(self)) {
              ctx.apply(e, { id: JQ_ZONE, name: '鼎陣妙法', kind: 'debuff', stats, turns: state.zoneLeft, manualTurns: true }, self);
              // A6 炙香: enemies entering during the Zone gain 燼煨 equal to the highest stack count seen (min 1).
              if (chance(ctx, debuffChance(ctx, self, e, 1.0))) setEmbers(ctx, self, e, stacks);
            }
          }
          break;
        }
        case 'enemyEnter': {
          if (state.zoneLeft > 0 && ctx.alive(event.unit)) {
            const e = event.unit;
            ctx.apply(e, { id: JQ_ZONE, name: '鼎陣妙法', kind: 'debuff', stats: zoneStats(ctx, self), turns: state.zoneLeft, manualTurns: true }, self);
            // A6 炙香: enemies entering during the Zone gain 燼煨 equal to the highest stack count seen (min 1).
            if (chance(ctx, debuffChance(ctx, self, e, 1.0))) setEmbers(ctx, self, e, Math.max(1, state.zoneMax));
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            closeZone(ctx, self);
            break;
          }
          if (ctx.isEnemy(event.unit)) {
            const key = String(event.unit);
            const stacks = state.embers[key] ?? 0;
            if (eid(ctx, self) >= 6 && stacks > 0) {
              // E6: transfer the defeated enemy's 燼煨 to the living enemy with the lowest stacks.
              let target = -1;
              let lowest = Infinity;
              for (const e of ctx.enemiesOf(self)) {
                if (e === event.unit) continue;
                const n = emberCount(ctx, self, e);
                if (n < lowest) {
                  lowest = n;
                  target = e;
                }
              }
              if (target >= 0) {
                setEmbers(ctx, self, target, emberCount(ctx, self, target) + stacks);
                ctx.note(`燼煨轉移：${ctx.def(event.unit).name} 的 ${stacks} 層 → ${ctx.def(target).name}`);
              }
            }
            delete state.embers[key];
          }
          break;
        }
        case 'phaseChange': {
          delete state.embers[String(event.unit)];
          break;
        }
        default:
          break;
      }
      cleanupEmbers(ctx, self);
    },
  };
}


// =================================================================================================
// Lingsha (1222) — Abundance: 浮元 summon (FUA attacks/heal/cleanse), break support, 醇醉
// =================================================================================================
export const LINGSHA_FUYUAN_ID = 'lingsha-fuyuan';
const FUYUAN_SPEED = 90;

interface FuyuanState { actions: number }

export function lingshaSyncZhu(ctx: Ctx, master: number, _char: CharacterData): void {
  if (!ctx.alive(master)) return;
  const be = ctx.stats(master).BE ?? 0;
  const atkP = Math.min(0.5, 0.25 * be);
  const ohb = Math.min(0.2, 0.1 * be);
  const inst = ctx.status(master, 'ling:zhu');
  if (atkP <= 0 && ohb <= 0) {
    if (inst) ctx.removeStatus(master, 'ling:zhu');
    return;
  }
  if (inst) {
    inst.stats = { ATK_P: atkP, OHB: ohb };
    ctx.touch(master);
  } else {
    ctx.apply(master, { id: 'ling:zhu', name: '行跡·朱燎', kind: 'buff', stats: { ATK_P: atkP, OHB: ohb } }, master);
  }
}

/** 浮元's action (also triggered by A6 遺爇 without consuming an action count). */
export function lingshaFuyuanStrike(ctx: Ctx, master: number, char: CharacterData, _fuyuanIdx: number): void {
  const el: Element = 'Fire';
  const enemies = ctx.enemiesOf(master);
  if (enemies.length === 0 || !ctx.alive(master)) return;
  const l = levelOf(ctx, master, char, 'talent', { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  lingshaSyncZhu(ctx, master, char);
  const mult = sv(char, 'talent', l, 1);
  const tough = char.skills.talent?.toughness ?? 10;
  const fireWeak = (t: number): boolean =>
    (ctx.def(t).enemy?.weaknesses.includes('Fire') ?? false) || ctx.unit(t).extraWeaknesses.includes('Fire');
  const pick = (): number => {
    const pool = ctx.enemiesOf(master);
    if (pool.length === 0) return -1;
    const pref = pool.filter((t) => ctx.unit(t).toughness > 0 && fireWeak(t));
    const use = pref.length ? pref : pool;
    return use[Math.min(use.length - 1, Math.floor(ctx.random() * use.length))];
  };
  ctx.attack(master, enemies, atkHit(el, 'fua', mult, tough, { name: '浮元·煙斜霧橫' }), 'fua', '浮元·煙斜霧橫');
  const extra = pick();
  if (extra >= 0 && ctx.alive(extra)) ctx.attack(master, extra, atkHit(el, 'fua', mult, tough, { name: '浮元·追加攻擊' }), 'fua', '浮元·追加攻擊');
  // E6: four extra hits of 50% ATK Fire and 5 Toughness on random priority targets.
  if (eid(ctx, master) >= 6) {
    for (let k = 0; k < 4; k++) {
      const t = pick();
      if (t < 0) break;
      ctx.attack(master, t, atkHit(el, 'fua', 0.5, 5, { name: '浮元·餘香' }), 'fua', '浮元·餘香');
    }
  }
  const allies = ctx.alliesOf(master);
  for (const a of allies) {
    if (!ctx.alive(a)) continue;
    cleanseOne(ctx, a);
    ctx.heal(master, a, { ATK: sv(char, 'talent', l, 2) }, sv(char, 'talent', l, 3));
  }
  // E4: additionally heal the ally with the lowest *current* HP (當前生命值最低, not the lowest percentage) for 40% of Lingsha's ATK.
  if (eid(ctx, master) >= 4) {
    let low = -1;
    let lowHp = Infinity;
    for (const a of allies) {
      if (!ctx.alive(a)) continue;
      const hp = ctx.unit(a).hp;
      if (hp < lowHp) {
        lowHp = hp;
        low = a;
      }
    }
    if (low >= 0) ctx.heal(master, low, { ATK: 0.4 }, 0);
  }
}

export function lingshaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    tech: boolean;
    /** A6 遺爇 cooldown (turns until it can trigger again). */
    a6Cd: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const findFuyuan = (ctx: Ctx, self: number): number => {
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.summon && d.master === self && d.kit.id === LINGSHA_FUYUAN_ID) return i;
    }
    return -1;
  };
  const fuyuanActive = (ctx: Ctx, idx: number): boolean => idx >= 0 && modState<FuyuanState>(ctx, idx, LINGSHA_FUYUAN_ID).actions > 0;
  /** Summon or refresh 浮元: first summon starts with `n` actions at 90 SPD; while present, adds actions up to 5. */
  const addFuyuanActions = (ctx: Ctx, self: number, n: number): void => {
    const idx = findFuyuan(ctx, self);
    if (idx < 0) return;
    const st = modState<FuyuanState>(ctx, idx, LINGSHA_FUYUAN_ID);
    if (st.actions <= 0) {
      st.actions = Math.min(5, n);
      ctx.touch(idx);
      // If summoned during Lingsha's own action, keep the elapsed part of the current step
      // (the engine subtracts the acting unit's AV from everyone at endTurn).
      const elapsed = ctx.st.current === self ? ctx.unit(self).av : 0;
      ctx.unit(idx).av = elapsed + ctx.rules.cycleAv / FUYUAN_SPEED;
      ctx.touch(self);
      ctx.note(`召喚【浮元】（${st.actions} 次行動，${FUYUAN_SPEED} 速）`);
    } else {
      const before = st.actions;
      st.actions = Math.min(5, st.actions + n);
      ctx.touch(idx);
      ctx.touch(self);
      ctx.note(`【浮元】行動次數 ${before} → ${st.actions}`);
    }
  };
  const advanceFuyuan = (ctx: Ctx, self: number, fraction: number): void => {
    const idx = findFuyuan(ctx, self);
    if (idx >= 0 && fuyuanActive(ctx, idx)) ctx.advance(idx, fraction);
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
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // A2 蘭煙: Basic ATK additionally restores 10 Energy.
      ctx.restoreEnergy(self, 10, '行跡·蘭煙');
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
      for (const a of ctx.alliesOf(self)) {
        if (ctx.alive(a)) ctx.heal(self, a, { ATK: sv(char, 'skill', l, 1) }, sv(char, 'skill', l, 2));
      }
      // Summon or extend 浮元 (3 actions; cap 5), then advance it by 20%.
      const tl = lv(ctx, self, 'talent');
      addFuyuanActions(ctx, self, sv(char, 'talent', tl, 6));
      advanceFuyuan(ctx, self, sv(char, 'skill', l, 3));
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
      const enemies = ctx.enemiesOf(self);
      // 醇醉: +Break DMG taken for 2 turns.
      for (const e of enemies) {
        ctx.apply(e, { id: 'ling:intox', name: '醇醉', kind: 'debuff', stats: { BREAK_VULN: sv(char, 'ult', l, 3) }, turns: sv(char, 'ult', l, 4) }, self);
      }
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      // E2: all allies +40% Break Effect for 3 turns.
      if (eid(ctx, self) >= 2) {
        for (const a of ctx.alliesOf(self)) {
          if (ctx.alive(a)) ctx.apply(a, { id: 'ling:e2', name: '星魂2·欹枕垂雲', kind: 'buff', stats: { BE: 0.4 }, turns: 3 }, self);
        }
        lingshaSyncZhu(ctx, self, char);
      }
      for (const a of ctx.alliesOf(self)) {
        if (ctx.alive(a)) ctx.heal(self, a, { ATK: sv(char, 'ult', l, 1) }, sv(char, 'ult', l, 2));
      }
      advanceFuyuan(ctx, self, sv(char, 'ult', l, 5));
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：下一次戰鬥開始時立即召喚【浮元】，並使敵方全體陷入【醇醉】（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ tech: false, a6Cd: 0 }),
    abilities: { basic, skill, ult, technique },
    stats: (ctx, self) => (eid(ctx, self) >= 1 ? { BREAK_EFF: 0.5 } : undefined),
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          state.a6Cd = 0;
          lingshaSyncZhu(ctx, self, char);
          if (state.tech) {
            state.tech = false;
            addFuyuanActions(ctx, self, 3);
            const l = lv(ctx, self, 'ult');
            for (const e of ctx.enemiesOf(self)) {
              ctx.apply(e, { id: 'ling:intox', name: '醇醉', kind: 'debuff', stats: { BREAK_VULN: sv(char, 'ult', l, 3) }, turns: 2 }, self);
            }
            ctx.note('秘技：召喚【浮元】並使敵方全體陷入【醇醉】');
          }
          break;
        }
        case 'turnStart': {
          if (event.unit === self) {
            if (state.a6Cd > 0) state.a6Cd -= 1;
            lingshaSyncZhu(ctx, self, char);
          }
          break;
        }
        case 'beforeAttack': {
          if (event.unit === self) lingshaSyncZhu(ctx, self, char);
          break;
        }
        case 'break': {
          // E1: when any enemy's weakness is broken, reduce its DEF by 20% for 2 turns.
          if (eid(ctx, self) >= 1 && ctx.alive(self) && ctx.isEnemy(event.target) && event.source >= 0 && ctx.def(event.source).side === 'ally') {
            ctx.apply(event.target, { id: 'ling:e1', name: '星魂1·馨氣當盛', kind: 'debuff', stats: { DEF_P: -0.2 }, turns: 2 }, self);
            ctx.note(`星魂1：${ctx.def(event.target).name} 防禦力 −20%（2 回合）`);
          }
          break;
        }
        case 'damage': {
          // A6 遺爇: when an ally takes damage or consumes HP while someone is ≤60% HP, 浮元 attacks immediately (2-turn cooldown, no action count).
          if (state.a6Cd <= 0 && ctx.alive(self) && event.amount > 0 && event.target >= 0 && ctx.def(event.target).side === 'ally') {
            const idx = findFuyuan(ctx, self);
            if (idx >= 0 && fuyuanActive(ctx, idx)) {
              let low = false;
              for (const a of ctx.alliesOf(self)) {
                if (!ctx.alive(a)) continue;
                const u = ctx.unit(a);
                if (u.maxHp > 0 && u.hp / u.maxHp <= 0.6) {
                  low = true;
                  break;
                }
              }
              if (low) {
                state.a6Cd = 2;
                ctx.note('行跡·遺爇：【浮元】立即發動天賦追加攻擊（不消耗行動次數）');
                lingshaFuyuanStrike(ctx, self, char, idx);
              }
            }
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            const idx = findFuyuan(ctx, self);
            if (idx >= 0) {
              const st = modState<FuyuanState>(ctx, idx, LINGSHA_FUYUAN_ID);
              st.actions = 0;
              ctx.touch(idx);
              ctx.unit(idx).av = Number.POSITIVE_INFINITY;
            }
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/** 浮元 (Fuyuan): 90 SPD summon, up to 5 actions; acts to attack, cleanse and heal. */
export function lingshaFuyuanDef(masterIndex: number, level: number, lingshaChar: CharacterData): UnitDef {
  const kit: Kit = {
    id: LINGSHA_FUYUAN_ID,
    name: '浮元',
    createState: (): FuyuanState => ({ actions: 0 }),
    stats: (ctx, self) => {
      const st = modState<FuyuanState>(ctx, self, LINGSHA_FUYUAN_ID);
      return { SPD_C: st.actions > 0 ? 0 : -FUYUAN_SPEED };
    },
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '浮元·煙斜霧橫',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const master = ctx.def(self).master!;
          const st = modState<FuyuanState>(ctx, self, LINGSHA_FUYUAN_ID);
          if (st.actions <= 0) return;
          lingshaFuyuanStrike(ctx, master, lingshaChar, self);
          st.actions -= 1;
          ctx.touch(self);
          ctx.touch(master);
          ctx.note(st.actions > 0 ? `【浮元】剩餘行動次數 ${st.actions}` : '【浮元】行動次數耗盡，消散');
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `lingsha-fuyuan:${masterIndex}`,
    name: '浮元',
    side: 'ally',
    order: 104 + masterIndex,
    element: lingshaChar.element,
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: FUYUAN_SPEED },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    independentControl: true,
    master: masterIndex,
    kit,
  };
}


// =================================================================================================
// Yanqing (1209) — Hunt: 智劍連心 (CRIT/CD/RES), freeze follow-up, CRIT-triggered SPD
// =================================================================================================
export function yanqingKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const isFrozen = (ctx: Ctx, target: number): boolean => ctx.unit(target).statuses.some((s) => s.control === 'frozen');
  const isIceWeak = (ctx: Ctx, target: number): boolean => {
    const enemy = ctx.def(target).enemy;
    return (enemy?.weaknesses.includes('Ice') ?? false) || ctx.unit(target).extraWeaknesses.includes('Ice');
  };
  /** 智劍連心: CRIT Rate/DMG from the talent, A4 Effect RES, E2 ERR; one-turn buff applied on Yanqing's own turn. */
  const soulsteelSpec = (ctx: Ctx, self: number): StatusSpec => {
    const tl = lv(ctx, self, 'talent');
    // 智劍連心 lowers the chance of being attacked (community aggro rule: Hunt 0.75 → half while active).
    const stats: Stats = { CR: sv(char, 'talent', tl, 0), CD: sv(char, 'talent', tl, 1), RES: 0.2, AGGRO: -0.375 };
    if (eid(ctx, self) >= 2) stats.ERR = 0.1;
    return { id: 'yq:soulsteel', name: '智劍連心', kind: 'buff', stats, turns: 2 };
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      const l = lv(ctx, self, 'skill');
      if (target !== undefined) {
        ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      }
      if (ctx.alive(self)) ctx.apply(self, soulsteelSpec(ctx, self), self);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      const l = lv(ctx, self, 'ult');
      const hasSoulsteel = ctx.status(self, 'yq:soulsteel') !== undefined;
      const stats: Stats = { CR: sv(char, 'ult', l, 0) };
      if (hasSoulsteel) stats.CD = sv(char, 'ult', l, 1);
      // The one-turn CRIT buff is applied before the hit; it is not 智劍連心, so E6 tracks it separately.
      ctx.apply(self, { id: 'yq:ult', name: char.skills.ult?.name ?? '快雨燕相逐', kind: 'buff', stats, turns: 1 }, self);
      if (target !== undefined) {
        ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 2), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      }
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: char.skills.talent?.name ?? '呼劍如影',
    energy: char.skills.talent?.energy ?? 10,
    sp: 0,
    use: (ctx, self, targets) => {
      let target = targets[0] ?? -1;
      if (target < 0 || !ctx.alive(target) || !ctx.isEnemy(target)) target = randomFoe(ctx, self);
      if (target < 0) return;
      const tl = lv(ctx, self, 'talent');
      ctx.attack(self, target, atkHit(el, 'fua', sv(char, 'talent', tl, 3), char.skills.talent?.toughness ?? 10, { name: '呼劍如影' }), 'fua', '呼劍如影');
      if (ctx.alive(target)) {
        tryDebuff(
          ctx,
          self,
          target,
          { id: 'yq:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1, dot: { element: el, name: '凍結', scaling: { ATK: sv(char, 'talent', tl, 4) } } },
          sv(char, 'talent', tl, 5),
        );
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      ctx.apply(self, { id: 'yq:tech', name: '秘技·寒霜', kind: 'buff', turns: 2 }, self);
      ctx.note('秘技：對生命值百分比 ≥50% 的敵方目標造成的傷害 +30%（2 回合）');
    },
  };

  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      // E4 霜厲: at or above 80% HP, +12% Ice RES PEN.
      if (eid(ctx, self) < 4) return undefined;
      const u = ctx.unit(self);
      // Before startBattle initializes max HP (maxHp === 0) the unit is at full health.
      if (u.maxHp <= 0 || u.hp / u.maxHp >= 0.8 - 1e-9) return { Ice_RES_PEN: 0.12 };
      return undefined;
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // 秘技: +30% DMG against enemies at or above 50% HP.
      if (hit.kind === 'break' || !ctx.isEnemy(target)) return;
      if (ctx.status(self, 'yq:tech') === undefined) return;
      const u = ctx.unit(target);
      if (u.maxHp > 0 && u.hp / u.maxHp >= 0.5 - 1e-9) mods.dmgBoost += 0.3;
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'damage': {
          // 智劍連心 disappears after Yanqing takes damage. (Fully shield-absorbed hits do not emit
          // a positive amount and therefore do not remove it; documented approximation.)
          if (event.target === self && event.amount > 0 && ctx.status(self, 'yq:soulsteel') !== undefined) {
            ctx.removeStatus(self, 'yq:soulsteel');
            ctx.note('智劍連心：彥卿受到傷害，效果解除');
          }
          break;
        }
        case 'beforeAttack': {
          // Remember which targets were already Frozen when the attack began (a Freeze landed by this
          // same attack must not trigger E1).
          if (event.unit !== self) break;
          const st = modState<{ frozenAtStart?: number[] }>(ctx, self, id);
          const list = st.frozenAtStart ?? [];
          for (const t of event.targets) if (isFrozen(ctx, t) && !list.includes(t)) list.push(t);
          st.frozenAtStart = list;
          break;
        }
        case 'afterAttack': {
          if (event.unit !== self || !ctx.alive(self)) break;
          const startFrozen = modState<{ frozenAtStart?: number[] }>(ctx, self, id).frozenAtStart ?? [];
          modState<{ frozenAtStart?: number[] }>(ctx, self, id).frozenAtStart = [];
          // E1 素刃: attacking a Frozen enemy deals an immediate 60% ATK Ice additional hit.
          if (eid(ctx, self) >= 1) {
            for (const t of event.targets) {
              if (ctx.alive(t) && ctx.isEnemy(t) && isFrozen(ctx, t) && startFrozen.includes(t)) {
                ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.6 }, name: '素刃' });
              }
            }
          }
          // A2 頒冰: after an attack, Ice-Weak targets take 30% ATK Ice additional damage.
          for (const t of event.targets) {
            if (ctx.alive(t) && ctx.isEnemy(t) && isIceWeak(ctx, t)) {
              ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: 0.3 }, name: '頒冰' });
            }
          }
          // Talent: after Basic / Skill / Ultimate attacks, 50%→60% fixed chance to launch a follow-up.
          if (event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult') {
            const tl = lv(ctx, self, 'talent');
            if (ctx.random() < sv(char, 'talent', tl, 2)) {
              const t = event.targets.find((x) => ctx.alive(x) && ctx.isEnemy(x)) ?? randomFoe(ctx, self);
              if (t >= 0) {
                ctx.note(`天賦·呼劍如影：固定機率 ${(sv(char, 'talent', tl, 2) * 100).toFixed(0)}% 觸發追加攻擊`);
                ctx.queueFua(self, 'fua', [t]);
              }
            }
          }
          break;
        }
        case 'afterHit': {
          // A6 輕呂: critical hits grant SPD +10% for 2 turns. Expectation mode rolls the crit chance.
          if (event.source !== self || !ctx.alive(self)) break;
          if (event.kind === 'dot' || event.kind === 'break' || event.kind === 'additional') break;
          let critted = event.crit;
          if (!critted && ctx.critMode === 'expectation') {
            const cr = Math.min(1, (ctx.stats(self).CR ?? 0) + (ctx.stats(self).CR_BOOST ?? 0));
            if (cr > 0 && ctx.random() < cr) critted = true;
          }
          if (critted) ctx.apply(self, { id: 'yq:fast', name: '輕呂', kind: 'buff', stats: { SPD_P: 0.1 }, turns: 2 }, self);
          break;
        }
        case 'unitDown': {
          // E6 自在: defeating an enemy extends 智劍連心 / the ultimate's buff by 1 turn.
          if (event.source === self && event.unit !== self && ctx.alive(self) && ctx.isEnemy(event.unit)) {
            let extended = false;
            for (const sid of ['yq:soulsteel', 'yq:ult']) {
              const st = ctx.status(self, sid);
              if (st && st.remaining !== undefined && st.remaining > 0) {
                st.remaining += 1;
                extended = true;
              }
            }
            if (extended) {
              ctx.touch(self);
              ctx.note('星魂6·自在：消滅敵人，智劍連心／終結技增益延長 1 回合');
            }
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Gepard (1104) — Preservation: shields, freeze, self-revival, DEF→ATK
// =================================================================================================
export function gepardKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    survived: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const grantShield = (ctx: Ctx, self: number, target: number, amount: number, turns: number, name: string): void => {
    // Re-casting replaces the previous Gepard shield instead of stacking it.
    if (ctx.status(target, 'gepard:shield') !== undefined) ctx.removeStatus(target, 'gepard:shield');
    ctx.addShield(target, { id: 'gepard:shield', name, amount, turns, source: self });
  };
  /** 戰意: snapshot 35% of current DEF as flat ATK, refreshed at battle start and each of his turns. */
  const syncWar = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const def = ctx.stats(self).DEF ?? 0;
    ctx.apply(self, { id: 'gepard:war', name: '行跡·戰意', kind: 'buff', stats: { ATK_C: def * 0.35 } }, self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'skill');
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      if (ctx.alive(target)) {
        // E1 恪盡職守: +35% base chance to Freeze.
        const baseChance = sv(char, 'skill', l, 1) + (eid(ctx, self) >= 1 ? 0.35 : 0);
        tryDebuff(
          ctx,
          self,
          target,
          { id: 'gepard:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: sv(char, 'skill', l, 2), dot: { element: el, name: '凍結', scaling: { ATK: sv(char, 'skill', l, 3) } } },
          baseChance,
        );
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
      const l = lv(ctx, self, 'ult');
      const amount = (ctx.stats(self).DEF ?? 0) * sv(char, 'ult', l, 0) + sv(char, 'ult', l, 2);
      const turns = sv(char, 'ult', l, 1);
      for (const ally of ctx.alliesOf(self)) grantShield(ctx, self, ally, amount, turns, '永屹之壁');
      ctx.note(`永屹之壁：全隊護盾 ${Math.round(amount)}（${turns} 回合）`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Technique shield: 24% DEF + 150 for 2 turns.
      const amount = (ctx.stats(self).DEF ?? 0) * 0.24 + 150;
      for (const ally of ctx.alliesOf(self)) grantShield(ctx, self, ally, amount, 2, '秘技·守護');
      ctx.note(`秘技：全隊護盾 ${Math.round(amount)}（2 回合）`);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ survived: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    preventDeath: (ctx, self, target) => {
      if (target !== self) return false;
      const state = modState<State>(ctx, self, id);
      if (state.survived) return false;
      state.survived = true;
      const l = lv(ctx, self, 'talent');
      const u = ctx.unit(self);
      const ratio = sv(char, 'talent', l, 0) + (eid(ctx, self) >= 6 ? 0.5 : 0);
      ctx.heal(self, self, {}, ratio * u.maxHp);
      ctx.note(`天賦·不屈之身：免於倒下並回復 ${Math.round(ratio * 100)}% 生命`);
      // A4 統領: Energy is restored to 100%.
      ctx.restoreEnergy(self, ctx.def(self).maxEnergy, '行跡·統領');
      // E6 不屈的決意: immediately take action.
      if (eid(ctx, self) >= 6) {
        ctx.extraTurn(self);
        ctx.note('星魂6·不屈的決意：傑帕德立即行動');
      }
      return true;
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'battleStart': {
          syncWar(ctx, self);
          break;
        }
        case 'turnStart': {
          if (event.unit === self) syncWar(ctx, self);
          break;
        }
        case 'turnEnd': {
          // E2 餘寒: when a Freeze applied by the Skill expires, Slow the enemy by 20% for 1 turn.
          if (eid(ctx, self) >= 2 && event.unit !== self && ctx.alive(self) && ctx.isEnemy(event.unit)) {
            const freeze = ctx.status(event.unit, 'gepard:freeze');
            if (freeze && freeze.source === self && freeze.remaining === 1) {
              ctx.apply(event.unit, { id: 'gepard:e2', name: '餘寒', kind: 'debuff', stats: { SPD_P: -0.2 }, turns: 1 }, self);
              ctx.note(`星魂2·餘寒：${ctx.def(event.unit).name} 凍結解除，速度 −20%（1 回合）`);
            }
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Guinaifen (1210) — Nihility: Burn, 吞火 vulnerability stacks, Burn detonation, DoT energy
// =================================================================================================
export function guinaifenKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const swallowSpec = (ctx: Ctx, self: number): StatusSpec => {
    const tl = lv(ctx, self, 'talent');
    return {
      id: 'gnf:swallow',
      name: '吞火',
      kind: 'debuff',
      stats: { VULN: sv(char, 'talent', tl, 3) },
      maxStacks: 3 + (eid(ctx, self) >= 6 ? 1 : 0),
      turns: sv(char, 'talent', tl, 4),
    };
  };
  const burnSpec = (ctx: Ctx, self: number, target: number): StatusSpec => {
    const l = lv(ctx, self, 'skill');
    // E2 刷牙吹口哨: if the target is already Burning when the Burn is applied, its DoT multiplier +40%.
    const e2 = eid(ctx, self) >= 2 && isBurning(ctx, target);
    const mult = sv(char, 'skill', l, 3) * (e2 ? 1.4 : 1);
    return {
      id: 'gnf:burn',
      name: '灼燒',
      kind: 'dot',
      turns: sv(char, 'skill', l, 4),
      dot: { element: el, name: '灼燒', scaling: { ATK: mult } },
    };
  };
  const applyBurn = (ctx: Ctx, self: number, target: number, baseChance: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    tryDebuff(ctx, self, target, burnSpec(ctx, self, target), baseChance);
  };
  /** Ult detonation: every Fire DoT on the target immediately deals `fraction` of its normal tick damage. */
  const detonateBurns = (ctx: Ctx, self: number, target: number, fraction: number): void => {
    for (const s of [...ctx.unit(target).statuses]) {
      if (!ctx.alive(target)) break;
      const dot = s.dot;
      if (!dot || dot.element !== 'Fire' || s.source < 0 || !ctx.alive(s.source)) continue;
      const src = ctx.stats(s.source);
      let base = scaleStats(dot.scaling ?? {}, { HP: src.HP ?? 0, ATK: src.ATK ?? 0, DEF: src.DEF ?? 0, SPD: src.SPD ?? 0 }) + (dot.flat ?? 0);
      if (dot.breakAmount) base += dot.breakAmount * (1 + (src.BE ?? 0));
      ctx.hit(s.source, target, { element: el, kind: 'dot', baseOverride: base * s.stacks * fraction, name: '灼燒·引爆' });
      if (s.source === self) ctx.note(`星魂/終結技：${ctx.def(target).name} 的灼燒立即迸發 ${Math.round(fraction * 100)}% 傷害`);
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      // A2 緣竿: 80% base chance to apply the Skill's Burn.
      if (ctx.alive(target)) applyBurn(ctx, self, target, 0.8);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const l = lv(ctx, self, 'skill');
      const adj = adjacentFoes(ctx, self, main);
      const victims = [main, ...adj].filter((t) => ctx.alive(t));
      ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 0, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      // E1 倒立吃麵條: attacked targets get Effect RES −10% for 2 turns (before Burn rolls so it can help them).
      if (eid(ctx, self) >= 1) {
        for (const t of victims) {
          if (ctx.alive(t)) tryDebuff(ctx, self, t, { id: 'gnf:e1', name: '倒立吃麵條', kind: 'debuff', stats: { EFFECT_RES_DOWN: 0.1 }, turns: 2 }, 1.0);
        }
      }
      // 100% base chance Burn on the main target and its neighbours.
      for (const t of victims) {
        if (ctx.alive(t)) applyBurn(ctx, self, t, 1.0);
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
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'ult');
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      const fraction = sv(char, 'ult', l, 1);
      for (const e of enemies) {
        if (ctx.alive(e)) detonateBurns(ctx, self, e, fraction);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Attack technique: 4 hits of 50% ATK Fire on random enemies, each with 100% base chance 吞火.
      for (let k = 0; k < 4; k++) {
        const target = randomFoe(ctx, self);
        if (target < 0) break;
        ctx.attack(
          self,
          target,
          atkHit(el, 'technique', 0.5, k === 0 ? (char.skills.technique?.toughness ?? 20) : 0, { name: char.skills.technique?.name ?? '秘技' }),
          'technique',
          char.skills.technique?.name,
        );
        if (ctx.alive(target)) tryDebuff(ctx, self, target, swallowSpec(ctx, self), 1.0);
      }
    },
  };

  return {
    id,
    name: char.name,
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, hit) => {
      // A6 逾鋒: +20% DMG against Burning enemies.
      if (hit.kind === 'break' || !ctx.isEnemy(target)) return;
      if (isBurning(ctx, target)) mods.dmgBoost += 0.2;
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'battleStart': {
          // A4 投狹: action advances 25% at battle start.
          if (ctx.alive(self)) ctx.advance(self, 0.25);
          break;
        }
        case 'damage': {
          if (!ctx.alive(self)) break;
          if (event.kind !== 'dot' || event.element !== 'Fire') break;
          // E4 金槍鎖咽喉: each time Guinaifen's Burn deals damage, restore 2 Energy.
          if (event.source === self) ctx.restoreEnergy(self, 2, '星魂4·金槍鎖咽喉');
          // Talent 古來君子養藝人: after an enemy's Burn deals damage, 100% base chance to apply 吞火.
          const target = event.target;
          if (ctx.isEnemy(target) && ctx.unit(target).hp > 0) {
            tryDebuff(ctx, self, target, swallowSpec(ctx, self), sv(char, 'talent', lv(ctx, self, 'talent'), 0));
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Sampo (1108) — Nihility: 風化 (Wind Shear) stacks, DoT vulnerability ult, detonation E4
// =================================================================================================
export function sampoKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  interface State {
    /** Enemy index about to die while carrying Sampo's Wind Shear (for E2 spread). */
    pendingSpread: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const windshearSpec = (ctx: Ctx, self: number): StatusSpec => {
    const tl = lv(ctx, self, 'talent');
    // A2 圈套 extends duration by 1; E6 raises the DoT multiplier by 15%.
    const mult = sv(char, 'talent', tl, 1) * (eid(ctx, self) >= 6 ? 1.15 : 1);
    return {
      id: 'sampo:windshear',
      name: '風化',
      kind: 'dot',
      maxStacks: Math.round(sv(char, 'talent', tl, 3)) || 5,
      turns: Math.round(sv(char, 'talent', tl, 2)) + 1,
      dot: { element: el, name: '風化', scaling: { ATK: mult } },
    };
  };
  const rollWindshear = (ctx: Ctx, self: number, target: number, baseChance: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    tryDebuff(ctx, self, target, windshearSpec(ctx, self), baseChance);
  };
  /** E4 愛之深，恨之切: when a hit lands on a target with 5 Wind Shear stacks, detonate 8% of its current damage. */
  const e4Detonate = (ctx: Ctx, self: number, target: number): void => {
    if (eid(ctx, self) < 4 || !ctx.alive(target)) return;
    const ws = ctx.status(target, 'sampo:windshear');
    if (!ws || ws.stacks < 5) return;
    const tl = lv(ctx, self, 'talent');
    const mult = sv(char, 'talent', tl, 1) * (eid(ctx, self) >= 6 ? 1.15 : 1);
    const base = (ctx.stats(self).ATK ?? 0) * mult * ws.stacks * 0.08;
    ctx.hit(self, target, { element: el, kind: 'dot', baseOverride: base, name: '風化·引爆' });
    ctx.note(`星魂4·愛之深，恨之切：引爆 ${ctx.def(target).name} 的風化（${ws.stacks} 層・8%）`);
  };
  /** One skill hit: damage, talent Wind Shear roll, then E4 detonation check. */
  const skillHit = (ctx: Ctx, self: number, target: number, mult: number, toughPerHit: number, name: string): void => {
    if (!ctx.alive(target)) return;
    ctx.attack(self, target, atkHit(el, 'skill', mult, toughPerHit, { name }), 'skill', name);
    if (!ctx.alive(target)) return;
    const tl = lv(ctx, self, 'talent');
    rollWindshear(ctx, self, target, sv(char, 'talent', tl, 0));
    e4Detonate(ctx, self, target);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      if (ctx.alive(target)) {
        const tl = lv(ctx, self, 'talent');
        rollWindshear(ctx, self, target, sv(char, 'talent', tl, 0));
      }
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const mult = sv(char, 'skill', l, 1);
      const count = Math.max(0, Math.round(sv(char, 'skill', l, 0)));
      // Official total Toughness 10 across the five base hits: 2 per hit; E1 adds one extra hit.
      const perTough = Math.max(0, (char.skills.skill?.toughness ?? 10) / (1 + count));
      const extraHits = count + (eid(ctx, self) >= 1 ? 1 : 0);
      skillHit(ctx, self, main, mult, perTough, char.skills.skill?.name ?? 'skill');
      for (let k = 0; k < extraHits; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        skillHit(ctx, self, t, mult, perTough, `${char.skills.skill?.name ?? 'skill'}·彈射`);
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
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'ult');
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      for (const t of enemies) {
        if (!ctx.alive(t)) continue;
        // 100% base chance DoT vulnerability: +30% DoT DMG taken for 2 turns (Lv10; 100% base chance).
        tryDebuff(ctx, self, t, { id: 'sampo:dotvuln', name: '驚喜禮盒', kind: 'debuff', stats: { DOT_VULN: sv(char, 'ult', l, 1) }, turns: Math.round(sv(char, 'ult', l, 2)) }, sv(char, 'ult', l, 3));
        // Talent can also apply Wind Shear to enemies hit by the ultimate.
        if (ctx.alive(t)) {
          const tl = lv(ctx, self, 'talent');
          rollWindshear(ctx, self, t, sv(char, 'talent', tl, 0));
        }
      }
      // A4 後手: using the ultimate restores 10 additional fixed Energy.
      ctx.restoreEnergy(self, 10, '行跡·後手');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Field technique: blinded enemies are delayed by 25% at battle start (100% fixed chance).
      for (const t of ctx.enemiesOf(self)) ctx.delay(t, 0.25);
      ctx.note('秘技·目盲：全體敵人行動延後 25%');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ pendingSpread: -1 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyIncoming: (ctx, _self, mods, source) => {
      // A6 加料: Wind-Sheared enemies deal 15% less damage to Sampo.
      if (ctx.isEnemy(source) && ctx.status(source, 'sampo:windshear') !== undefined) {
        mods.dmgReduction = (mods.dmgReduction ?? 0) + 0.15;
      }
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'damage': {
          // E2 熱情會傳染: remember a Wind-Sheared enemy just before it is defeated.
          if (eid(ctx, self) >= 2 && ctx.alive(self) && event.target >= 0 && ctx.isEnemy(event.target)) {
            const u = ctx.unit(event.target);
            if (u.hp <= 1e-9 && ctx.status(event.target, 'sampo:windshear') !== undefined) state.pendingSpread = event.target;
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === state.pendingSpread) {
            state.pendingSpread = -1;
            if (eid(ctx, self) >= 2 && ctx.alive(self)) {
              for (const t of ctx.enemiesOf(self)) rollWindshear(ctx, self, t, 1.0);
              ctx.note('星魂2·熱情會傳染：全體存活敵人 100% 基礎機率 +1 層風化');
            }
          }
          break;
        }
        case 'phaseChange': {
          if (event.unit === state.pendingSpread) state.pendingSpread = -1;
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Yukong (1207) — Harmony: 鳴弦號令 team ATK, team CRIT buff ult, basic arrow, control resist
// =================================================================================================
export function yukongKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  interface State {
    roar: number;
    skillTurnSeq: number;
    lastTalentTurn: number;
    a2Cd: number;
    e2Used: Record<string, boolean>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  /** Set 鳴弦號令 stacks (0–2), mirror them to a display status, and invalidate every ally's stat cache. */
  const setRoar = (ctx: Ctx, self: number, value: number): void => {
    const state = modState<State>(ctx, self, id);
    const next = Math.max(0, Math.min(2, Math.round(value)));
    state.roar = next;
    if (next <= 0) {
      ctx.removeStatus(self, 'yk:roar');
    } else {
      const inst = ctx.status(self, 'yk:roar') ?? ctx.apply(self, { id: 'yk:roar', name: '鳴弦號令', kind: 'buff', maxStacks: 2, durationLabel: '層數／每回合消耗' }, self);
      inst.stacks = next;
      inst.maxStacks = 2;
      inst.durationLabel = '層數／每回合消耗';
      ctx.touch(self);
    }
    for (const a of ctx.alliesOf(self)) ctx.touch(a);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'basic');
      const tl = lv(ctx, self, 'talent');
      // Talent 箭徹七札: extra 80% ATK + 100% extra Toughness; can trigger again after 1 turn.
      const currentTurn = ctx.unit(self).turns;
      const trigger = currentTurn - state.lastTalentTurn >= 2;
      if (trigger) state.lastTalentTurn = currentTurn;
      const tough = (char.skills.basic?.toughness ?? 10) * (trigger ? 1 + sv(char, 'talent', tl, 1) : 1);
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), tough), 'basic', char.skills.basic?.name);
      if (trigger && ctx.alive(target)) {
        ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', tl, 0) }, name: '箭徹七札' });
        ctx.note('天賦·箭徹七札：額外傷害並使本次削韌 +100%');
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'skill');
      const gain = Math.max(1, Math.round(sv(char, 'skill', l, 0)));
      setRoar(ctx, self, state.roar + gain);
      state.skillTurnSeq = ctx.st.turnSeq;
      ctx.note(`鳴弦號令 ${state.roar}/2：全隊攻擊力提高（此回合結束不移除）`);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      // E6: immediately gain 1 鳴弦號令 before checking whether the ult grants its team buff.
      if (eid(ctx, self) >= 6) setRoar(ctx, self, state.roar + 1);
      if (state.roar > 0) {
        for (const ally of ctx.alliesOf(self)) {
          ctx.apply(ally, { id: 'yk:ult', name: '貫雲飲羽', kind: 'buff', stats: { CR: sv(char, 'ult', l, 1), CD: sv(char, 'ult', l, 2) }, turns: 2 }, self);
        }
        ctx.note(`終結技：持有鳴弦號令 → 我方全體暴擊率 +${(sv(char, 'ult', l, 1) * 100).toFixed(0)}%、暴擊傷害 +${(sv(char, 'ult', l, 2) * 100).toFixed(0)}%（2 回合）`);
      }
      if (target !== undefined) {
        ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), 30, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Official technique: entering battle with the sprint technique grants 2 鳴弦號令.
      setRoar(ctx, self, 2);
      ctx.note('秘技：進入戰鬥時獲得 2 層【鳴弦號令】');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ roar: 0, skillTurnSeq: -999, lastTalentTurn: -99, a2Cd: 0, e2Used: {} }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), { ability: 'skill', targets: [self] }];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [self] } : { ability: 'basic', targets: [enemies[0]] };
    },
    immune: (ctx, _self, spec) => {
      // A2 襄尺: resist one debuff-like effect; 2-turn cooldown.
      if (spec.kind !== 'debuff' && spec.kind !== 'dot' && spec.kind !== 'control') return false;
      const state = modState<State>(ctx, _self, id);
      if (state.a2Cd > 0) return false;
      state.a2Cd = 2;
      ctx.note('行跡·襄尺：抵抗 1 次負面效果（2 回合冷卻）');
      return true;
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      // E4 百里聞風，九曲響鏑: +30% DMG while holding 鳴弦號令.
      if (eid(ctx, self) < 4 || hit.kind === 'break') return;
      if (modState<State>(ctx, self, id).roar > 0) mods.dmgBoost += 0.3;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'battleStart': {
          // E1 天舶飛將，枕弧待戰: all allies SPD +10% for 2 turns.
          if (eid(ctx, self) >= 1) {
            for (const ally of ctx.alliesOf(self)) {
              ctx.apply(ally, { id: 'yk:e1', name: '天舶飛將，枕弧待戰', kind: 'buff', stats: { SPD_P: 0.1 }, turns: 2 }, self);
            }
          }
          break;
        }
        case 'turnStart': {
          if (event.unit === self && state.a2Cd > 0) state.a2Cd -= 1;
          break;
        }
        case 'turnEnd': {
          // Every ally turn end removes 1 stack, except the turn Yukong used her Skill.
          if (ctx.alive(self) && state.roar > 0 && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).summon) {
            const skip = event.unit === self && ctx.st.turnSeq === state.skillTurnSeq;
            if (!skip) setRoar(ctx, self, state.roar - 1);
          }
          break;
        }
        case 'afterAction': {
          // A6 氣壯: while holding 鳴弦號令, after an ally action restore 2 fixed Energy.
          if (ctx.alive(self) && state.roar > 0 && ctx.def(event.unit).side === 'ally') {
            ctx.restoreEnergy(self, 2, '行跡·氣壯');
          }
          break;
        }
        case 'energy': {
          // E2 青霄馳騁，驅馭蒼穹: each ally once per ult, when their Energy reaches max, Yukong restores 5 Energy.
          if (eid(ctx, self) < 2 || !ctx.alive(self)) break;
          const u = event.unit;
          if (ctx.def(u).side !== 'ally') break;
          const max = ctx.def(u).maxEnergy;
          if (max <= 0) break;
          if (ctx.alive(u) && ctx.unit(u).energy >= max - 1e-9) {
            const key = String(u);
            if (!state.e2Used[key]) {
              state.e2Used[key] = true;
              ctx.restoreEnergy(self, 5, '星魂2·青霄馳騁，驅馭蒼穹');
            }
          }
          break;
        }
        case 'ult': {
          if (event.unit === self) state.e2Used = {};
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Hook (1109) — Destruction: Burn, ultimate-enhanced Skill, burning-target talent
// =================================================================================================
export function hookKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    empowered: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const burnSpec = (ctx: Ctx, self: number, fromSkill: boolean): StatusSpec => {
    const l = lv(ctx, self, 'skill');
    const turns = fromSkill ? Math.round(sv(char, 'skill', l, 2)) + (eid(ctx, self) >= 2 ? 1 : 0) : 3;
    const mult = fromSkill ? sv(char, 'skill', l, 3) : 0.5;
    return { id: 'hook:burn', name: '灼燒', kind: 'dot', turns, dot: { element: el, name: '灼燒', scaling: { ATK: mult } } };
  };
  const applyBurn = (ctx: Ctx, self: number, target: number, fromSkill: boolean, baseChance: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    tryDebuff(ctx, self, target, burnSpec(ctx, self, fromSkill), baseChance);
  };
  /** Talent 火上加油 + A2 童真: extra 100% ATK Fire DMG, +5 fixed Energy, heal 5% max HP. */
  const talentProc = (ctx: Ctx, self: number, target: number): boolean => {
    if (!ctx.alive(target) || !ctx.isEnemy(target) || !isBurning(ctx, target)) return false;
    const tl = lv(ctx, self, 'talent');
    ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', tl, 0) }, name: '火上加油' });
    ctx.restoreEnergy(self, sv(char, 'talent', tl, 1), '天賦·火上加油');
    ctx.heal(self, self, {}, 0.05 * ctx.unit(self).maxHp);
    return true;
  };
  /** E4 稀里糊塗沒關係: on talent trigger, adjacent enemies get the Skill's Burn at 100% base chance. */
  const spreadBurn = (ctx: Ctx, self: number, main: number): void => {
    if (eid(ctx, self) < 4) return;
    for (const a of adjacentFoes(ctx, self, main)) {
      if (ctx.alive(a)) applyBurn(ctx, self, a, true, 1.0);
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const wasBurning = isBurning(ctx, target);
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      if (ctx.alive(target) && wasBurning && talentProc(ctx, self, target)) spreadBurn(ctx, self, target);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'skill');
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const base = sv(char, 'skill', l, 0);
      const burnChance = sv(char, 'skill', l, 1);
      const enhanced = state.empowered;
      state.empowered = false;
      if (!enhanced) {
        const wasBurning = isBurning(ctx, main);
        ctx.attack(self, main, atkHit(el, 'skill', base, char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
        if (ctx.alive(main)) applyBurn(ctx, self, main, true, burnChance);
        if (ctx.alive(main) && wasBurning && talentProc(ctx, self, main)) spreadBurn(ctx, self, main);
      } else {
        const adj = adjacentFoes(ctx, self, main).filter((a) => ctx.alive(a));
        const all = [main, ...adj];
        const wasBurning = all.map((t) => isBurning(ctx, t));
        // Enhanced Skill (after ult): 280% main / 80% adjacent at Lv10 (7/6 and 1/3 of the base 240%),
        // Toughness 20 main + 10 adjacent; E1 adds +20% DMG to the enhanced skill.
        const mainMult = base * (7 / 6);
        const adjMult = base / 3;
        const boost = eid(ctx, self) >= 1 ? { dmgBoost: 0.2 } : {};
        ctx.attack(self, main, atkHit(el, 'skill', mainMult, 20, { ...boost, name: `${char.skills.skill?.name}·強化` }), 'skill', `${char.skills.skill?.name}·強化`);
        for (const a of adj) {
          if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', adjMult, 10, { ...boost, name: `${char.skills.skill?.name}·強化·相鄰` }), 'skill', `${char.skills.skill?.name}·強化·相鄰`);
        }
        if (ctx.alive(main)) applyBurn(ctx, self, main, true, burnChance);
        let triggered = false;
        for (let k = 0; k < all.length; k++) {
          const t = all[k];
          if (ctx.alive(t) && wasBurning[k] && talentProc(ctx, self, t)) triggered = true;
        }
        if (triggered) spreadBurn(ctx, self, main);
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
      const state = modState<State>(ctx, self, id);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'ult');
      const wasBurning = isBurning(ctx, target);
      ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      if (ctx.alive(target) && wasBurning && talentProc(ctx, self, target)) spreadBurn(ctx, self, target);
      // The next Skill is enhanced to hit adjacent targets as well.
      state.empowered = true;
      // A6 玩火: action advances 20% and restores 5 fixed Energy.
      ctx.advance(self, 0.2);
      ctx.restoreEnergy(self, 5, '行跡·玩火');
      ctx.note('終結技：下一次戰技強化為擴散攻擊');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const target = randomFoe(ctx, self);
      const wasBurning = target >= 0 ? isBurning(ctx, target) : false;
      if (target >= 0) {
        ctx.attack(self, target, atkHit(el, 'technique', 0.5, char.skills.technique?.toughness ?? 20, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
        if (ctx.alive(target) && wasBurning && talentProc(ctx, self, target)) spreadBurn(ctx, self, target);
      }
      // 100% base chance: every enemy gets the 3-turn 50% ATK Burn.
      for (const t of ctx.enemiesOf(self)) applyBurn(ctx, self, t, false, 1.0);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ empowered: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, hit) => {
      // E6 隨時準備打壞人: +20% DMG against Burning enemies.
      if (eid(ctx, _self) < 6 || hit.kind === 'break' || !ctx.isEnemy(target)) return;
      if (isBurning(ctx, target)) mods.dmgBoost += 0.2;
    },
    immune: (ctx, _self, spec) => {
      // A4 無邪: 35% chance to resist control debuffs.
      return spec.kind === 'control' && ctx.random() < 0.35;
    },
  };
}

// =================================================================================================
// Lynx (1110) — Abundance: Survival Response max-HP buff, HoT, team cleanse/heal, E1–E6
// =================================================================================================
export function lynxKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    /** E2: each Survival Response application grants one debuff resist to that target. */
    e2Ready: Record<string, boolean>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const lynxMaxHp = (ctx: Ctx, self: number): number => ctx.stats(self).HP ?? 0;
  const isProtectPath = (ctx: Ctx, target: number): boolean => {
    const cid = ctx.def(target).key.split(':')[0];
    const path = getCharacter(cid)?.path;
    return path === 'Destruction' || path === 'Preservation';
  };
  /** E1: Lynx's healing (including HoT) is +20% when the target is at ≤50% HP. */
  const healBonus = (ctx: Ctx, self: number, target: number): number => {
    if (eid(ctx, self) < 1) return 0;
    const u = ctx.unit(target);
    return u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9 ? 0.2 : 0;
  };
  const survivalSpec = (ctx: Ctx, self: number, target: number): StatusSpec => {
    const l = lv(ctx, self, 'skill');
    const lmax = lynxMaxHp(ctx, self);
    let hpC = lmax * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 1);
    const stats: Stats = {};
    if (eid(ctx, self) >= 6) {
      // E6 測繪圖紙的黎明: extra +6% Lynx max HP and +30% Effect RES.
      hpC += lmax * 0.06;
      stats.RES = 0.3;
    }
    stats.HP_C = hpC;
    if (isProtectPath(ctx, target)) stats.AGGRO = 5; // "大幅提高": +5 aggro (community taunt approximation).
    return { id: 'lynx:survival', name: '求生反應', kind: 'buff', stats, turns: Math.round(sv(char, 'skill', l, 2)) };
  };
  const hotAmount = (ctx: Ctx, self: number, target: number): number => {
    const tl = lv(ctx, self, 'talent');
    const lmax = lynxMaxHp(ctx, self);
    let amount = lmax * sv(char, 'talent', tl, 1) + sv(char, 'talent', tl, 2);
    // Bonus ability 極境求生 extends HoT by 1 turn; extra healing while holding Survival Response.
    if (ctx.status(target, 'lynx:survival')?.source === self) {
      amount += lmax * sv(char, 'talent', tl, 3) + sv(char, 'talent', tl, 4);
    }
    return amount;
  };
  const applyHot = (ctx: Ctx, self: number, target: number, turns?: number): void => {
    const tl = lv(ctx, self, 'talent');
    // Talent HoT lasts 2 turns; bonus ability 極境求生 adds 1. If cast on the currently acting
    // unit (Lynx herself during her own turn), +1 so it survives the end-of-turn tick for full ticks.
    const duration = (turns ?? Math.round(sv(char, 'talent', tl, 0)) + 1) + (ctx.st.current === target ? 1 : 0);
    ctx.apply(target, { id: 'lynx:hot', name: '求生反應·持續治療', kind: 'buff', turns: duration }, self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', l, 0) }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] !== undefined ? targets[0] : self;
      if (!ctx.alive(target)) return;
      const l = lv(ctx, self, 'skill');
      const lmax = lynxMaxHp(ctx, self);
      const state = modState<State>(ctx, self, id);
      ctx.apply(target, survivalSpec(ctx, self, target), self);
      state.e2Ready[String(target)] = true;
      if (eid(ctx, self) >= 4) {
        ctx.apply(target, { id: 'lynx:e4', name: '露營篝火的薄暮', kind: 'buff', stats: { ATK_C: lmax * 0.03 }, turns: target === self ? 2 : 1 }, self);
      }
      const healAmount = lmax * sv(char, 'skill', l, 3) + sv(char, 'skill', l, 4);
      ctx.heal(self, target, {}, healAmount, healBonus(ctx, self, target));
      applyHot(ctx, self, target);
      ctx.note(`求生反應 → ${ctx.def(target).name}：生命上限 +${Math.round(lmax * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 1) + (eid(ctx, self) >= 6 ? lmax * 0.06 : 0))}`);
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
      const lmax = lynxMaxHp(ctx, self);
      const count = Math.max(1, Math.round(sv(char, 'ult', l, 0)));
      const healAmount = lmax * sv(char, 'ult', l, 1) + sv(char, 'ult', l, 2);
      for (const ally of ctx.alliesOf(self)) {
        for (let k = 0; k < count; k++) cleanseOne(ctx, ally);
        ctx.heal(self, ally, {}, healAmount, healBonus(ctx, self, ally));
        applyHot(ctx, self, ally);
      }
      ctx.note(`雪原急救方案：全隊淨化 ${count} 個負面、治療 ${Math.round(healAmount)} 並獲得持續治療`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Technique: at battle start all allies get the talent HoT for 2 turns (3 with 極境求生, which
      // extends the talent's continuous healing by 1 turn).
      for (const ally of ctx.alliesOf(self)) applyHot(ctx, self, ally, 2 + (eid(ctx, self) >= 6 ? 1 : 0));
      ctx.note('秘技：進入戰鬥時全隊獲得 2 回合持續治療');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ e2Ready: {} }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...ctx.alliesOf(self).map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const { unit: low, ratio } = lowestAlly(ctx, self);
        if (ratio < HEAL_SKILL_THRESHOLD) return { ability: 'skill', targets: [low] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    immune: (ctx, _self, spec) => {
      // Bonus ability 探險技術: 35% chance to resist control debuffs.
      return spec.kind === 'control' && ctx.random() < 0.35;
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'turnStart': {
          // Manual HoT tick so E1's +20% low-HP healing applies to each tick as well.
          const target = event.unit;
          if (ctx.def(target).side === 'ally' && ctx.alive(target)) {
            const hot = ctx.status(target, 'lynx:hot');
            if (hot && hot.source === self) {
              ctx.heal(self, target, {}, hotAmount(ctx, self, target), healBonus(ctx, self, target));
            }
          }
          break;
        }
        case 'afterHit': {
          // Bonus ability 提前勘測: when a Survival Response holder is attacked, Lynx restores 2 fixed Energy.
          if (!ctx.alive(self) || event.source < 0 || !ctx.isEnemy(event.source)) break;
          if (!['basic', 'skill', 'ult', 'fua', 'technique'].includes(event.kind)) break;
          const target = event.target;
          if (ctx.def(target).side !== 'ally') break;
          const survival = ctx.status(target, 'lynx:survival');
          if (survival && survival.source === self) ctx.restoreEnergy(self, 2, '行跡·提前勘測');
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Luka (1111) — Nihility: Bleed (target max HP, ATK cap), 鬥志 stacks, enhanced basic detonation
// =================================================================================================
export function lukaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    stacks: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const syncSpirit = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    if (state.stacks <= 0) {
      ctx.removeStatus(self, 'luka:spirit');
    } else {
      let inst = ctx.status(self, 'luka:spirit');
      if (!inst) inst = ctx.apply(self, { id: 'luka:spirit', name: '鬥志', kind: 'buff', maxStacks: 4 }, self);
      inst.stacks = state.stacks;
      inst.maxStacks = 4;
      ctx.touch(self);
    }
  };
  /** Gain 鬥志 (cap 4); each actually gained stack restores 3 fixed Energy (bonus ability 循環制動). */
  const addSpirit = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    const before = state.stacks;
    const next = Math.min(4, before + Math.max(0, Math.round(n)));
    const added = next - before;
    if (added <= 0) return;
    state.stacks = next;
    syncSpirit(ctx, self);
    ctx.restoreEnergy(self, 3 * added, '行跡·循環制動');
  };
  const bleedSpec = (ctx: Ctx, self: number): StatusSpec => {
    const l = lv(ctx, self, 'skill');
    return {
      id: 'luka:bleed',
      name: '裂傷',
      kind: 'dot',
      turns: Math.round(sv(char, 'skill', l, 4)),
      dot: {
        element: el,
        name: '裂傷',
        targetMaxHpRatio: sv(char, 'skill', l, 2),
        atkCapRatio: sv(char, 'skill', l, 3),
      },
    };
  };
  const bleedBase = (ctx: Ctx, self: number, target: number): number => {
    const l = lv(ctx, self, 'skill');
    const maxHp = ctx.unit(target).maxHp;
    return Math.min(maxHp * sv(char, 'skill', l, 2), (ctx.stats(self).ATK ?? 0) * sv(char, 'skill', l, 3));
  };
  const detonateBleed = (ctx: Ctx, self: number, target: number, fraction: number, tag = '裂傷·引爆'): void => {
    const bleed = ctx.status(target, 'luka:bleed');
    if (!bleed || bleed.source !== self || !ctx.alive(target)) return;
    const base = bleedBase(ctx, self, target) * bleed.stacks * fraction;
    ctx.hit(self, target, { element: el, kind: 'dot', baseOverride: base, name: tag });
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const state = modState<State>(ctx, self, id);
      if (state.stacks >= 2) {
        // Enhanced basic 直衝碎天拳: consumes 2 鬥志; 3 hits of 20% (Lv6) + 1 hit of 80% (Lv6) = 140% ATK.
        state.stacks = Math.max(0, state.stacks - 2);
        syncSpirit(ctx, self);
        const baseMult = sv(char, 'basic', l, 0);
        const small = baseMult * 0.2;
        const large = baseMult * 0.8;
        const specs: HitSpec[] = [];
        let smallHits = 0;
        for (let k = 0; k < 3; k++) {
          specs.push(atkHit(el, 'basic', small, 5, { name: '直衝碎天拳·直衝拳' }));
          smallHits += 1;
          // Bonus ability 粉碎鬥志: 50% fixed chance for an extra 直衝拳 segment (does not chain).
          if (ctx.random() < 0.5) {
            specs.push(atkHit(el, 'basic', small, 0, { name: '直衝碎天拳·追加直衝拳' }));
            smallHits += 1;
          }
        }
        specs.push(atkHit(el, 'basic', large, 5, { name: '直衝碎天拳·碎天拳' }));
        ctx.attack(self, target, specs, 'basic', '直衝碎天拳');
        if (ctx.alive(target)) {
          const bleed = ctx.status(target, 'luka:bleed');
          if (bleed && bleed.source === self) {
            const tl = lv(ctx, self, 'talent');
            detonateBleed(ctx, self, target, sv(char, 'talent', tl, 1));
            if (eid(ctx, self) >= 6) {
              // E6 冠軍應得的喝彩: one additional 8% detonation per 直衝拳 segment performed.
              for (let k = 0; k < smallHits && ctx.alive(target); k++) detonateBleed(ctx, self, target, 0.08);
            }
          }
        }
        addSpirit(ctx, self, 1);
      } else {
        ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
        addSpirit(ctx, self, 1);
      }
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const enemy = ctx.def(target).enemy;
      const physWeak = (enemy?.weaknesses.includes('Physical') ?? false) || ctx.unit(target).extraWeaknesses.includes('Physical');
      // Bonus ability 動能過載: immediately dispel 1 buff from the enemy target.
      if (ctx.alive(target)) ctx.dispelBuff(target, 1);
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      if (ctx.alive(target)) tryDebuff(ctx, self, target, bleedSpec(ctx, self), sv(char, 'skill', l, 1));
      // E2 敵弱，我強: +1 鬥志 if the skill target is Physical-Weak.
      if (eid(ctx, self) >= 2 && physWeak) addSpirit(ctx, self, 1);
      addSpirit(ctx, self, 1);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      // Gain 2 鬥志 (bonus ability 循環制動 restores 3 Energy per stack actually gained).
      addSpirit(ctx, self, Math.max(1, Math.round(sv(char, 'ult', l, 4))));
      // 100% base chance: target takes +20% DMG for 3 turns, applied before the hit.
      tryDebuff(
        ctx,
        self,
        target,
        { id: 'luka:vuln', name: '制勝一擊', kind: 'debuff', stats: { VULN: sv(char, 'ult', l, 2) }, turns: Math.round(sv(char, 'ult', l, 3)) },
        sv(char, 'ult', l, 1),
      );
      ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const target = randomFoe(ctx, self);
      if (target < 0) return;
      ctx.attack(self, target, atkHit(el, 'technique', 0.5, char.skills.technique?.toughness ?? 20, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
      if (ctx.alive(target)) tryDebuff(ctx, self, target, bleedSpec(ctx, self), sv(char, 'skill', lv(ctx, self, 'skill'), 1));
      addSpirit(ctx, self, 1);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ stacks: 1 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      // E4 百折不回: +5% ATK per 鬥志 stack (max 4).
      if (eid(ctx, self) < 4) return undefined;
      const state = modState<State>(ctx, self, id);
      const n = Math.min(4, state.stacks ?? 0);
      return n > 0 ? { ATK_P: 0.05 * n } : undefined;
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'battleStart': {
          syncSpirit(ctx, self);
          break;
        }
        case 'beforeAttack': {
          // E1 爭鬥不休: when Luka acts against a Bleeding enemy, Luka deals +15% DMG for 2 turns.
          if (eid(ctx, self) < 1 || event.unit !== self) break;
          if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') break;
          for (const t of event.targets) {
            const bleed = ctx.status(t, 'luka:bleed');
            if (bleed && bleed.source === self) {
              ctx.apply(self, { id: 'luka:e1', name: '爭鬥不休', kind: 'buff', stats: { DMG_P: 0.15 }, turns: 2 }, self);
              break;
            }
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Hanya (1215) — Harmony: 承負 Burden (SP recovery, DMG taken buff), ult SPD/ATK, E1–E6
// =================================================================================================
export function hanyaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    burdenTarget: number;
    burdenHits: number;
    burdenTriggers: number;
    e1UsedTurn: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  /** Apply Burden to the newest target, replacing any previous one and resetting its counters. */
  const applyBurden = (ctx: Ctx, self: number, target: number): void => {
    const state = modState<State>(ctx, self, id);
    if (state.burdenTarget >= 0 && state.burdenTarget !== target) ctx.removeStatus(state.burdenTarget, 'hanya:burden');
    if (state.burdenTarget === target) ctx.removeStatus(target, 'hanya:burden');
    state.burdenTarget = target;
    state.burdenHits = 0;
    state.burdenTriggers = 0;
    ctx.apply(target, { id: 'hanya:burden', name: '承負', kind: 'debuff', durationLabel: '直至觸發 2 次' }, self);
    ctx.note(`【承負】→ ${ctx.def(target).name}（僅最新目標生效；每 2 次我方普攻／戰技／終結技恢復 1 戰技點，觸發 2 次後解除）`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      if (ctx.alive(target)) applyBurden(ctx, self, target);
      // E2 二觀: after using Skill, SPD +20% for 1 turn (2-turn convention for self-buff during own turn).
      if (eid(ctx, self) >= 2) ctx.apply(self, { id: 'hanya:e2', name: '二觀', kind: 'buff', stats: { SPD_P: 0.2 }, turns: 2 }, self);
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
      const target = targets[0] !== undefined && ctx.alive(targets[0]) ? targets[0] : self;
      const spd = ctx.stats(self).SPD ?? 0;
      // E4 四諦: duration +1 turn.
      const turns = Math.round(sv(char, 'ult', l, 1)) + (eid(ctx, self) >= 4 ? 1 : 0);
      ctx.apply(target, {
        id: 'hanya:ult',
        name: '十王敕令，遍土遵行',
        kind: 'buff',
        stats: { ATK_P: sv(char, 'ult', l, 0), SPD_C: spd * sv(char, 'ult', l, 2) },
        turns,
      }, self);
      ctx.note(`十王敕令 → ${ctx.def(target).name}：攻擊 +${(sv(char, 'ult', l, 0) * 100).toFixed(0)}%、速度 +${(spd * sv(char, 'ult', l, 2)).toFixed(1)}（${turns} 回合）`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const target = randomFoe(ctx, self);
      if (target < 0) return;
      const tough = char.skills.technique?.toughness ?? 2;
      if (tough > 0) ctx.toughness(self, target, tough, el);
      if (ctx.alive(target)) applyBurden(ctx, self, target);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ burdenTarget: -1, burdenHits: 0, burdenTriggers: 0, e1UsedTurn: -1 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.alliesOf(self).map((a) => ({ ability: 'ult', targets: [a] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'beforeAttack': {
          // Talent 罰惡 + Burden SP accounting: ally Basic/Skill/Ultimate on the Burden target.
          if (state.burdenTarget < 0 || event.unit < 0 || ctx.def(event.unit).side !== 'ally') break;
          if (event.kind !== 'basic' && event.kind !== 'skill' && event.kind !== 'ult') break;
          if (!event.targets.includes(state.burdenTarget) || !ctx.alive(state.burdenTarget)) break;
          const tl = lv(ctx, self, 'talent');
          const bonus = sv(char, 'talent', tl, 0) + (eid(ctx, self) >= 6 ? 0.1 : 0);
          // 罰惡: +30% DMG (Lv10; E6 +10%) for 2 turns on the ally attacking the Burden target. Applied before the hit.
          ctx.apply(event.unit, { id: 'hanya:talent', name: '罰惡', kind: 'buff', stats: { DMG_P: bonus }, turns: 2 }, self);
          state.burdenHits += 1;
          if (state.burdenHits >= 2) {
            state.burdenHits = 0;
            ctx.changeSp(1, self);
            state.burdenTriggers += 1;
            // Bonus ability 還陽: when Burden SP recovery triggers, Hanya restores 2 fixed Energy.
            if (ctx.alive(self)) ctx.restoreEnergy(self, 2, '行跡·還陽');
            // Bonus ability 錄事: the ally whose action triggered recovery gains +10% ATK for 1 turn.
            ctx.apply(event.unit, { id: 'hanya:a2', name: '錄事', kind: 'buff', stats: { ATK_P: 0.1 }, turns: event.unit === ctx.st.current ? 2 : 1 }, self);
            ctx.note(`承負觸發戰技點 +1（第 ${state.burdenTriggers}/2 次）`);
            if (state.burdenTriggers >= 2) {
              const bt = state.burdenTarget;
              if (bt >= 0) ctx.removeStatus(bt, 'hanya:burden');
              state.burdenTarget = -1;
              state.burdenHits = 0;
              state.burdenTriggers = 0;
              ctx.note('【承負】已觸發 2 次戰技點恢復，自動解除');
            }
          }
          break;
        }
        case 'unitDown': {
          const dead = event.unit;
          if (dead === state.burdenTarget) {
            // Bonus ability 幽府: if Burden has triggered <=1 SP recovery, defeating the holder gives 1 extra SP.
            if (ctx.alive(self) && state.burdenTriggers <= 1) {
              ctx.changeSp(1, self);
              ctx.note('行跡·幽府：承負目標倒下，額外恢復 1 個戰技點');
            }
            state.burdenTarget = -1;
            state.burdenHits = 0;
            state.burdenTriggers = 0;
          }
          // E1 一心: an ally holding Hanya's ult buff defeats an enemy → Hanya advances 15% (once per Hanya turn).
          if (ctx.alive(self) && ctx.isEnemy(dead) && event.source >= 0 && ctx.def(event.source).side === 'ally') {
            const buff = ctx.status(event.source, 'hanya:ult');
            if (buff && buff.source === self) {
              const turn = ctx.unit(self).turns;
              if (state.e1UsedTurn !== turn) {
                state.e1UsedTurn = turn;
                ctx.advance(self, 0.15);
                ctx.note('星魂1·一心：持有終結技增益的我方擊殺敵人，寒鴉行動提前 15%');
              }
            }
          }
          break;
        }
        case 'phaseChange': {
          if (event.unit === state.burdenTarget) {
            state.burdenTarget = -1;
            state.burdenHits = 0;
            state.burdenTriggers = 0;
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Xueyi (1214) — Destruction: 惡報 stacks from Toughness reduction, 3-hit FUA, ult break damage
// =================================================================================================
export function xueyiKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface State {
    karma: number;
    overflow: number;
    inFua: boolean;
    pendingTough: Record<string, number>;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const karmaCap = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 6 ? 6 : 8);
  const syncKarma = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const cap = karmaCap(ctx, self);
    if (state.karma <= 0) {
      ctx.removeStatus(self, 'xueyi:karma');
    } else {
      let inst = ctx.status(self, 'xueyi:karma');
      if (!inst) inst = ctx.apply(self, { id: 'xueyi:karma', name: '惡報', kind: 'buff', maxStacks: cap }, self);
      inst.stacks = state.karma;
      inst.maxStacks = cap;
      ctx.touch(self);
    }
  };
  /** Gain 惡報 stacks; reaching the cap consumes them and queues the 3-hit follow-up. */
  const gainKarma = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    if (n <= 0 || state.inFua || !ctx.alive(self)) return;
    const cap = karmaCap(ctx, self);
    const total = state.karma + n;
    if (total >= cap) {
      // A6 伺觀中樞: store overflow (up to 6) to regain after the talent follow-up triggers.
      state.overflow = Math.min(6, state.overflow + (total - cap));
      state.karma = 0;
      syncKarma(ctx, self);
      ctx.queueFua(self, 'fua');
      ctx.note(`惡報達 ${cap} 層：消耗全部並發動天賦追加攻擊${state.overflow > 0 ? `（溢出 ${state.overflow} 層）` : ''}`);
    } else {
      state.karma = total;
      syncKarma(ctx, self);
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 10, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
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
      const l = lv(ctx, self, 'ult');
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const per = sv(char, 'ult', l, 1);
      const maxBoost = sv(char, 'ult', l, 2);
      const u = ctx.unit(target);
      const toughBefore = u.broken ? 0 : u.toughness;
      // Ult ignores Weakness and reduces up to 40 Toughness: bonus = min(max, (reduced/10) × per).
      const reduced = Math.min(toughBefore, char.skills.ult?.toughness ?? 40);
      const boost = Math.min(maxBoost, (reduced / 10) * per);
      // A4 摧鋒軸承: +10% ult DMG if the target's current Toughness is at least 50% of max.
      const a4 = u.broken ? 0 : (u.toughness >= 0.5 * (ctx.def(target).enemy?.maxToughness ?? 0) ? 0.1 : 0);
      // E4 斷業根: after casting ult, Break Effect +40% for 2 turns (applied before the hit so it can boost the break if the ult breaks).
      if (eid(ctx, self) >= 4) ctx.apply(self, { id: 'xueyi:e4', name: '斷業根', kind: 'buff', stats: { BE: 0.4 }, turns: 2 }, self);
      if (boost > 0 || a4 > 0) ctx.note(`天罰貫身：削韌 ${reduced} → 增傷 +${((boost + a4) * 100).toFixed(1)}%`);
      ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 40, { ignoreWeakness: true, dmgBoost: boost + a4 }), 'ult', char.skills.ult?.name);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '十王聖斷·業報恆常',
    energy: char.skills.talent?.energy ?? 2,
    sp: 0,
    use: (ctx, self) => {
      const state = modState<State>(ctx, self, id);
      const tl = lv(ctx, self, 'talent');
      // E2 破五塵: the talent follow-up ignores Weakness and heals Xueyi for 5% max HP.
      if (eid(ctx, self) >= 2) ctx.heal(self, self, {}, 0.05 * ctx.unit(self).maxHp);
      state.inFua = true;
      const turns = 3;
      for (let k = 0; k < turns; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        const tough = k === 0 ? 10 : 5;
        const spec = atkHit(el, 'fua', sv(char, 'talent', tl, 1), tough, {
          name: '十王聖斷·業報恆常',
          ...(eid(ctx, self) >= 2 ? { ignoreWeakness: true } : {}),
          ...(eid(ctx, self) >= 1 ? { dmgBoost: 0.4 } : {}),
        });
        ctx.attack(self, t, spec, 'fua', '十王聖斷·業報恆常');
      }
      state.inFua = false;
      // A6 伺觀中樞: regain the stored overflow 惡報 after the follow-up.
      const ov = state.overflow;
      state.overflow = 0;
      if (ov > 0) gainKarma(ctx, self, ov);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      ctx.attack(self, enemies, atkHit(el, 'technique', 0.8, char.skills.technique?.toughness ?? 20), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ karma: 0, overflow: 0, inFua: false, pendingTough: {} }),
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 2 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      // A2 預兆機杼: DMG +Break Effect (100%), capped at +240% (all damage except Break damage).
      if (!ctx.isEnemy(target) || hit.kind === 'break') return;
      mods.dmgBoost += Math.min(2.4, ctx.stats(self).BE ?? 0);
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'battleStart': {
          syncKarma(ctx, self);
          break;
        }
        case 'beforeAttack': {
          if (state.inFua) break;
          // Merge: a multi-target action may announce its targets in several beforeAttack events.
          const map: Record<string, number> = state.pendingTough ?? {};
          for (const t of event.targets) {
            if (ctx.isEnemy(t) && ctx.alive(t) && map[String(t)] === undefined) map[String(t)] = ctx.unit(t).broken ? 0 : ctx.unit(t).toughness;
          }
          state.pendingTough = map;
          break;
        }
        case 'afterAttack': {
          const map = state.pendingTough;
          state.pendingTough = {};
          if (state.inFua || event.unit < 0 || ctx.def(event.unit).side !== 'ally') break;
          let total = 0;
          for (const key of Object.keys(map)) {
            const t = Number(key);
            const before = map[key];
            const after = ctx.alive(t) ? (ctx.unit(t).broken ? 0 : ctx.unit(t).toughness) : 0;
            if (before > after) total += before - after;
          }
          if (total <= 0) break;
          if (event.unit === self) {
            // Xueyi's own attack: gain 1 惡報 per 10 Toughness reduced.
            gainKarma(ctx, self, Math.floor(total / 10));
          } else {
            // Teammate's attack reduced Toughness: +1 惡報 per attack action.
            gainKarma(ctx, self, 1);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Gallagher (1301) — Abundance: 酩酊 Break vulnerability / attacker heal, enhanced basic, Heal bonus from BE
// =================================================================================================
export function gallagherKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Fire';
  interface State {
    empowered: boolean;
    a6Pending: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  /** A2 嶄新配方: outgoing healing +50% of Break Effect, capped at +75%. */
  const healBonus = (ctx: Ctx, self: number): number => Math.min(0.75, (ctx.stats(self).BE ?? 0) * 0.5);
  const talentFlat = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 1);
  const drunkSpec = (ctx: Ctx, self: number, turns: number): StatusSpec => ({
    id: 'gall:drunk',
    name: '酩酊',
    kind: 'debuff',
    stats: { BREAK_VULN: sv(char, 'talent', lv(ctx, self, 'talent'), 0) },
    turns,
  });

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'basic');
      if (state.empowered) {
        // 酒花奔涌: 250% ATK at Lv6 (2.5× basic), Toughness 30, ATK −15% for 2 turns.
        state.empowered = false;
        if (ctx.status(target, 'gall:drunk')?.source === self) state.a6Pending = true;
        ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0) * 2.5, 30, { name: '酒花奔涌' }), 'basic', '酒花奔涌');
        if (ctx.alive(target)) {
          const down = 0.09 + 0.01 * l;
          tryDebuff(ctx, self, target, { id: 'gall:atkdown', name: '酒花奔涌', kind: 'debuff', stats: { ATK_P: -down }, turns: 2 }, 1.0);
        }
        // a6Pending is consumed by the (possibly deferred) afterAttack and cleared at abilityEnd.
      } else {
        ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] !== undefined && ctx.alive(targets[0]) ? targets[0] : self;
      const l = lv(ctx, self, 'skill');
      if (eid(ctx, self) >= 2) {
        cleanseOne(ctx, target);
        ctx.apply(target, { id: 'gall:e2', name: '獅子之尾', kind: 'buff', stats: { RES: 0.3 }, turns: 2 }, self);
      }
      ctx.heal(self, target, {}, sv(char, 'skill', l, 0), healBonus(ctx, self));
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, _targets) => {
      const state = modState<State>(ctx, self, id);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'ult');
      const turns = Math.round(sv(char, 'ult', l, 1)) + (eid(ctx, self) >= 4 ? 1 : 0);
      for (const t of enemies) tryDebuff(ctx, self, t, drunkSpec(ctx, self, turns), 1.0);
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      state.empowered = true;
      // A4 天然酵母: after the ultimate, immediately advance 100%.
      ctx.advance(self, 1);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      for (const t of enemies) tryDebuff(ctx, self, t, drunkSpec(ctx, self, 2), 1.0);
      ctx.attack(self, enemies, atkHit(el, 'technique', 0.5, char.skills.technique?.toughness ?? 20, { name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ empowered: false, a6Pending: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...ctx.alliesOf(self).map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) {
        const { unit: low, ratio } = lowestAlly(ctx, self);
        if (ratio < HEAL_SKILL_THRESHOLD) return { ability: 'skill', targets: [low] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const res: Stats = {};
      // E1 鹽與犬: Effect RES +50% (and +20 Energy at battle start in on()).
      if (eid(ctx, self) >= 1) res.RES = 0.5;
      // E6 血與沙: Break Effect +20% and Break Efficiency +20%.
      if (eid(ctx, self) >= 6) {
        res.BE = 0.2;
        res.BREAK_EFF = 0.2;
      }
      return Object.keys(res).length > 0 ? res : undefined;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'battleStart': {
          if (eid(ctx, self) >= 1) ctx.restoreEnergy(self, 20, '星魂1·鹽與犬');
          break;
        }
        case 'abilityEnd': {
          if (event.unit === self) state.a6Pending = false;
          break;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || event.unit < 0 || ctx.def(event.unit).side !== 'ally') break;
          const flat = talentFlat(ctx, self);
          const bonus = healBonus(ctx, self);
          if (state.a6Pending) {
            // A6 敬請乾杯: 酒花奔涌 attacking a 酩酊 target makes the talent heal apply to every ally.
            state.a6Pending = false;
            for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.heal(self, a, {}, flat, bonus);
            break;
          }
          if (event.targets.some((t) => ctx.isEnemy(t) && ctx.status(t, 'gall:drunk')?.source === self)) {
            if (ctx.alive(event.unit)) ctx.heal(self, event.unit, {}, flat, bonus);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

// =================================================================================================
// Misha (1312) — Destruction: ultimate hit-count charges, multi-hit freeze ult, SP-consumption talent
// =================================================================================================
export function mishaKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Ice';
  interface State {
    segments: number;
    e6Sp: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const syncSegments = (ctx: Ctx, self: number): void => {
    const state = modState<State>(ctx, self, id);
    const n = Math.max(0, Math.min(10, Math.round(state.segments)));
    if (n <= 0) {
      ctx.removeStatus(self, 'misha:segments');
    } else {
      let inst = ctx.status(self, 'misha:segments');
      if (!inst) inst = ctx.apply(self, { id: 'misha:segments', name: '攻擊段數', kind: 'buff', maxStacks: 10 }, self);
      inst.stacks = n;
      inst.maxStacks = 10;
      ctx.touch(self);
    }
  };
  const addSegments = (ctx: Ctx, self: number, n: number): void => {
    const state = modState<State>(ctx, self, id);
    state.segments = Math.min(10, Math.max(0, state.segments + n));
    syncSegments(ctx, self);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 10, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      // Skill itself adds 1 hit segment (the SP consumed afterwards also triggers the talent for +1 more).
      addSegments(ctx, self, Math.max(1, Math.round(sv(char, 'skill', l, 2))));
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = modState<State>(ctx, self, id);
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      const primary = targets[0] !== undefined && ctx.alive(targets[0]) ? targets[0] : enemies[0];
      if (primary === undefined) return;
      // E1 飄忽的幻影: +1 hit per enemy on field at cast, up to +5; total capped at 10.
      const bonusHits = eid(ctx, self) >= 1 ? Math.min(5, enemies.length) : 0;
      const totalHits = Math.min(10, state.segments + bonusHits);
      const baseFreeze = sv(char, 'ult', l, 2);
      const dotMult = sv(char, 'ult', l, 3);
      // E4 親摯的音容: each hit multiplier +6 percentage points.
      const mult = sv(char, 'ult', l, 1) + (eid(ctx, self) >= 4 ? 0.06 : 0);
      // A4 鎖接: Effect Hit Rate +60% until the end of this ultimate.
      ctx.apply(self, { id: 'misha:a4', name: '鎖接', kind: 'buff', stats: { EHR: 0.6 }, durationLabel: '終結技期間' }, self);
      if (eid(ctx, self) >= 6) {
        // E6 久已生疏的憧憬: +30% DMG until end of own turn + recover 1 SP after the next Skill.
        ctx.apply(self, { id: 'misha:e6', name: '久已生疏的憧憬', kind: 'buff', stats: { DMG_P: 0.3 }, turns: 1 }, self);
        state.e6Sp = true;
      }
      let target = primary;
      for (let h = 0; h < totalHits; h++) {
        if (h > 0) target = randomFoe(ctx, self);
        if (target < 0 || !ctx.alive(target)) {
          target = randomFoe(ctx, self);
          if (target < 0) break;
        }
        // Every hit rolls Freeze before damage; A2 釋放 adds +80% base chance to the first hit only.
        const freezeChance = baseFreeze + (h === 0 ? 0.8 : 0);
        tryDebuff(
          ctx,
          self,
          target,
          { id: 'misha:freeze', name: '凍結', kind: 'control', control: 'frozen', turns: 1, dot: { element: el, name: '凍結', scaling: { ATK: dotMult } } },
          freezeChance,
        );
        // E2 青春的悵望: each hit has 24% base chance to reduce DEF by 16% for 3 turns.
        if (eid(ctx, self) >= 2 && ctx.alive(target)) {
          tryDebuff(ctx, self, target, { id: 'misha:e2def', name: '青春的悵望', kind: 'debuff', stats: { DEF_P: -0.16 }, turns: 3 }, 0.24);
        }
        if (!ctx.alive(target)) continue;
        ctx.attack(self, target, atkHit(el, 'ult', mult, h === 0 ? 10 : 5, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      }
      ctx.removeStatus(self, 'misha:a4');
      state.segments = 3;
      syncSegments(ctx, self);
      ctx.note(`終結技 ${totalHits} 段攻擊；施放後攻擊段數重置為 3`);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Field technique: entering battle against 夢境監牢 enemies adds 2 segments to the next ultimate.
      addSegments(ctx, self, 2);
      ctx.note('秘技·夢境監牢：下一次終結技攻擊段數 +2');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ segments: 3, e6Sp: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, _self, mods, target, _hit) => {
      // A6 傳沖: +30% CRIT DMG against Frozen enemies.
      if (!ctx.isEnemy(target)) return;
      if (ctx.unit(target).statuses.some((s) => s.control === 'frozen')) mods.critDmg += 0.3;
    },
    on: (event, ctx, self) => {
      const state = modState<State>(ctx, self, id);
      switch (event.type) {
        case 'battleStart': {
          syncSegments(ctx, self);
          break;
        }
        case 'sp': {
          // Talent 擒縱機構: every Skill Point consumed by an ally adds 1 segment and restores fixed Energy.
          if (ctx.alive(self) && event.delta < 0 && event.unit !== undefined && ctx.def(event.unit).side === 'ally') {
            const spent = Math.min(10, -event.delta);
            const before = state.segments;
            const next = Math.min(10, before + spent);
            state.segments = next;
            syncSegments(ctx, self);
            const tl = lv(ctx, self, 'talent');
            ctx.restoreEnergy(self, sv(char, 'talent', tl, 0) * spent, '天賦·擒縱機構');
            ctx.note(`擒縱機構：我方消耗 ${spent} 戰技點 → 下次終結技 +${next - before} 段、回能 +${sv(char, 'talent', tl, 0) * spent}`);
          }
          break;
        }
        case 'afterAction': {
          // E6: the next Skill after the ultimate restores 1 SP for the team.
          if (eid(ctx, self) >= 6 && event.unit === self && event.kind === 'skill' && state.e6Sp) {
            state.e6Sp = false;
            ctx.changeSp(1, self);
            ctx.note('星魂6·久已生疏的憧憬：下一次戰技後回復 1 戰技點');
          }
          break;
        }
        default:
          break;
      }
    },
  };
}


// =================================================================================================
// Arlan (1008) — Destruction: HP-consuming skill, missing-HP damage bonus, E4 revive, A6 guard
// =================================================================================================
export function arlanKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const hpRatio = (ctx: Ctx, self: number): number => {
    const u = ctx.unit(self);
    return u.maxHp > 0 ? u.hp / u.maxHp : 0;
  };
  const isLow = (ctx: Ctx, self: number): boolean => hpRatio(ctx, self) <= 0.5 + 1e-9;

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      // E2 除制去縛: using the Skill or Ultimate cleanses 1 debuff from Arlan.
      if (eid(ctx, self) >= 2) cleanseOne(ctx, self);
      const u = ctx.unit(self);
      const cost = sv(char, 'skill', l, 0) * u.maxHp;
      // HP cost first, so the Skill's own hit sees the lower HP for the Talent / E1 checks.
      u.hp = u.hp > cost ? u.hp - cost : 1;
      ctx.touch(self);
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined || !ctx.alive(target)) return;
      ctx.attack(self, target, atkHit(el, 'skill', sv(char, 'skill', l, 1), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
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
      if (eid(ctx, self) >= 2) cleanseOne(ctx, self);
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      const mainMult = sv(char, 'ult', l, 0);
      // E6 以身作引: at ≤50% HP adjacent targets take the main target's multiplier.
      const adjMult = eid(ctx, self) >= 6 && isLow(ctx, self) ? mainMult : sv(char, 'ult', l, 1);
      ctx.attack(self, main, atkHit(el, 'ult', mainMult, char.skills.ult?.toughness ?? 20, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'ult', adjMult, 0, { name: `${char.skills.ult?.name}·相鄰` }), 'ult', `${char.skills.ult?.name}·相鄰`);
      }
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.8, char.skills.technique?.toughness ?? 20), 'technique', char.skills.technique?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: () => ({}),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      if (hit.kind === 'break') return;
      // Talent 至痛至怒: DMG Bonus = missing HP% × 72% (Lv10).
      const l = lv(ctx, self, 'talent');
      mods.dmgBoost += (1 - hpRatio(ctx, self)) * sv(char, 'talent', l, 0);
      if (hit.kind === 'skill' && eid(ctx, self) >= 1 && isLow(ctx, self)) mods.dmgBoost += 0.1;
      if (hit.kind === 'ult' && eid(ctx, self) >= 6 && isLow(ctx, self)) mods.dmgBoost += 0.2;
    },
    modifyIncoming: (ctx, self, mods, _source, hit) => {
      // A6 抗禦: while guarding, all damage except DoT is reduced to 0; removed after the attack.
      if (hit.kind !== 'dot' && ctx.status(self, 'arlan:guard')) mods.dmgReduction = (mods.dmgReduction ?? 0) + 1;
    },
    immune: (ctx, _self, spec) => spec.kind === 'dot' && ctx.random() < 0.5,
    preventDeath: (ctx, self, target) => {
      if (target !== self || eid(ctx, self) < 4 || !ctx.status(self, 'arlan:e4')) return false;
      ctx.removeStatus(self, 'arlan:e4');
      const u = ctx.unit(self);
      u.hp = 0.25 * u.maxHp;
      ctx.touch(self);
      ctx.note('星魂4·絕處反擊：免於倒下並回復至生命上限 25%');
      return true;
    },
    on: (event, ctx, self) => {
      if (!ctx.alive(self)) return;
      if (event.type === 'battleStart' || event.type === 'waveStart') {
        if (event.type === 'battleStart' && eid(ctx, self) >= 4) {
          ctx.apply(self, { id: 'arlan:e4', name: '絕處反擊', kind: 'buff', turns: 2 }, self);
        }
        if (isLow(ctx, self) && !ctx.status(self, 'arlan:guard')) {
          ctx.apply(self, { id: 'arlan:guard', name: '抗禦', kind: 'buff', durationLabel: '直至受擊' }, self);
          ctx.note('行跡·抗禦：生命 ≤50%，除持續傷害外可抵抗全部傷害（受擊後解除）');
        }
        return;
      }
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self)) {
        if (ctx.status(self, 'arlan:guard')) {
          ctx.removeStatus(self, 'arlan:guard');
          ctx.note('行跡·抗禦：受到攻擊後解除');
        }
        return;
      }
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit) && event.source === self && hpRatio(ctx, self) <= 0.3 + 1e-9) {
        // A2 蘇生: killing an enemy at ≤30% HP heals 20% max HP.
        ctx.heal(self, self, {}, 0.2 * ctx.unit(self).maxHp);
        ctx.note('行跡·蘇生：消滅敵人並回復 20% 生命上限');
      }
    },
  };
}

// =================================================================================================
// Moze (1223) — Hunt: Prey mark, off-field follow-up triggers, charge-based FUAs, E1–E6
// =================================================================================================
export function mozeKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';
  interface State {
    hunted: number;
    charges: number;
    offField: boolean;
    /** Turn sequence in which A2 last restored 1 SP (once per turn). */
    spTurn: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, talent: 2 }, { skill: 2, basic: 1 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const markStats = (ctx: Ctx, self: number): Stats => ({
    ...(eid(ctx, self) >= 2 ? { CD_TAKEN: 0.4 } : {}),
    FUA_VULN: 0.25, // A6 不折鏌干: Prey takes +25% follow-up damage
  });

  const enterOffField = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    if (state.offField) return;
    state.offField = true;
    ctx.apply(self, { id: 'moze:offfield', name: '離場', kind: 'buff', durationLabel: '獵物存在期間' }, self);
    // During Moze's own turn, endTurn still needs the original AV to advance the action bar; it
    // applies Infinity itself after seeing the off-field hook.
    if (ctx.st.current !== self) ctx.unit(self).av = Number.POSITIVE_INFINITY;
    ctx.touch(self);
    ctx.note('貊澤進入離場狀態（不在行動軸上、無法被敵方選中）');
  };
  const releaseMark = (ctx: Ctx, self: number, advance: boolean): void => {
    const state = stateOf(ctx, self);
    if (state.hunted >= 0) {
      ctx.removeStatus(state.hunted, 'moze:hunted');
      ctx.note(`獵物標記解除（${ctx.def(state.hunted).name}）`);
    }
    state.hunted = -1;
    state.charges = 0;
    if (state.offField) {
      state.offField = false;
      ctx.removeStatus(self, 'moze:offfield');
      if (ctx.alive(self)) {
        if (advance) {
          const u = ctx.unit(self);
          const spd = ctx.stats(self).SPD ?? 0;
          u.av = spd > 0 ? ctx.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
          ctx.advance(self, 0.2); // A4 手奮匕尺: +20% advance when leaving off-field
        }
        ctx.touch(self);
        ctx.note('貊澤解除離場狀態，行動提前 20%');
      }
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const state = stateOf(ctx, self);
      const specs: HitSpec[] = [atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { name: char.skills.basic?.name })];
      if (state.hunted === target && ctx.status(target, 'moze:hunted')) {
        specs.push({ element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, name: '伸天卑飛，折翅為芒·附加' });
      }
      ctx.attack(self, target, specs, 'basic', char.skills.basic?.name);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = stateOf(ctx, self);
      const others = ctx.alliesOf(self).filter((a) => a !== self);
      if (others.length === 0) {
        // Official: with no other ally able to fight, Moze cannot use the Skill and removes Prey.
        if (state.hunted >= 0) releaseMark(ctx, self, true);
        ctx.note('場上沒有其他可戰鬥角色：貊澤無法施放戰技並解除獵物');
        return;
      }
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'skill');
      if (state.hunted >= 0 && state.hunted !== target) ctx.removeStatus(state.hunted, 'moze:hunted');
      state.hunted = target;
      state.charges = Math.round(sv(char, 'skill', l, 1));
      ctx.apply(target, { id: 'moze:hunted', name: '獵物', kind: 'debuff', stats: markStats(ctx, self), durationLabel: '直至充能歸零' }, self);
      ctx.touch(self);
      ctx.note(`獵物 → ${ctx.def(target).name}（充能 ${state.charges}）`);
      const specs: HitSpec[] = [atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20, { name: char.skills.skill?.name })];
      specs.push({ element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, name: '伸天卑飛，折翅為芒·附加' });
      ctx.attack(self, target, specs, 'skill', char.skills.skill?.name);
      if (ctx.alive(self) && ctx.alive(target) && state.hunted === target && state.charges > 0) enterOffField(ctx, self);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '伸天卑飛，折翅為芒',
    energy: char.skills.talent?.energy ?? 10,
    sp: 0,
    use: (ctx, self, targets) => {
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'talent');
      let target = targets[0];
      if (target === undefined || !ctx.alive(target) || !ctx.isEnemy(target)) target = ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const hasMark = state.hunted === target && ctx.status(target, 'moze:hunted') !== undefined;
      const mult = sv(char, 'talent', l, 2) + (eid(ctx, self) >= 6 ? 0.25 : 0);
      const specs: HitSpec[] = [{ element: el, kind: 'fua', scaling: { ATK: mult }, toughness: char.skills.talent?.toughness ?? 10, name: '伸天卑飛，折翅為芒' }];
      if (hasMark) specs.push({ element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', l, 0) }, name: '伸天卑飛，折翅為芒·附加' });
      ctx.attack(self, target, specs, 'fua', '伸天卑飛，折翅為芒');
      // A2 墨毫繡衣: restore 1 SP after the Talent follow-up, once per turn.
      if (ctx.alive(self) && state.spTurn !== ctx.st.turnSeq) {
        state.spTurn = ctx.st.turnSeq;
        ctx.changeSp(1, self);
        ctx.note('行跡·墨毫繡衣：天賦追擊後恢復 1 戰技點');
      }
      if (ctx.alive(self) && state.hunted >= 0 && state.charges <= 0) releaseMark(ctx, self, true);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      if (eid(ctx, self) >= 4) {
        ctx.apply(self, { id: 'moze:e4', name: '逐藪', kind: 'buff', stats: { DMG_P: 0.3 }, turns: 2 }, self);
      }
      const hasMark = state.hunted === target && ctx.status(target, 'moze:hunted') !== undefined;
      // A6 不折鏌干: the Ultimate's damage counts as a follow-up attack (tags fua for FUA vulnerability).
      const specs: HitSpec[] = [{ element: el, kind: 'ult', tags: ['fua'], scaling: { ATK: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 30, name: char.skills.ult?.name }];
      if (hasMark) specs.push({ element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, name: '伸天卑飛，折翅為芒·附加' });
      ctx.attack(self, target, specs, 'ult', char.skills.ult?.name);
      // Ultimate triggers one Talent follow-up; if the target is gone, hit a random enemy instead.
      const next = ctx.alive(target) ? target : ctx.enemiesOf(self)[0];
      if (next !== undefined) ctx.queueFua(self, 'fua', [next]);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Buff technique: entering battle from stealth deals +30% damage for 2 turns.
      ctx.apply(self, { id: 'moze:tech', name: '脅翼匿跡', kind: 'buff', stats: { DMG_P: 0.3 }, turns: 2 }, self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ hunted: -1, charges: 0, offField: false, spTurn: -1 }),
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const canSkill = ctx.alliesOf(self).some((a) => a !== self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(canSkill ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const canSkill = ctx.alliesOf(self).some((a) => a !== self);
      return canSkill && ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    offField: (ctx, self) => stateOf(ctx, self).offField,
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        if (eid(ctx, self) >= 1) ctx.restoreEnergy(self, 20, '星魂1·矢志');
        // A4 手奮匕尺: action advance 30% at the start of each wave (first wave included).
        ctx.advance(self, 0.3);
        return;
      }
      if (event.type === 'waveStart') {
        if (ctx.alive(self)) ctx.advance(self, 0.3);
        return;
      }
      if (event.type === 'unitDown') {
        if (event.unit === self) {
          if (state.hunted >= 0) ctx.removeStatus(state.hunted, 'moze:hunted');
          state.hunted = -1;
          state.charges = 0;
          state.offField = false;
          return;
        }
        if (event.unit === state.hunted) {
          releaseMark(ctx, self, true);
          return;
        }
        if (ctx.def(event.unit).side === 'ally' && state.hunted >= 0 && ctx.alliesOf(self).filter((a) => a !== self).length === 0) {
          releaseMark(ctx, self, true);
        }
        return;
      }
      if (event.type === 'phaseChange') {
        if (event.unit === state.hunted) releaseMark(ctx, self, true);
        return;
      }
      if (event.type === 'afterAttack') {
        // Talent triggers on other allies' attacks against Prey (Moze's own attacks are handled in their abilities).
        if (event.unit === self || !ctx.alive(self) || !ctx.alive(event.unit)) return;
        if (ctx.def(event.unit).side !== 'ally' || event.kind === 'technique') return;
        const h = state.hunted;
        if (h < 0 || state.charges <= 0 || !ctx.alive(h) || !event.targets.includes(h)) return;
        const l = lv(ctx, self, 'talent');
        ctx.hit(self, h, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'talent', l, 0) }, name: '伸天卑飛，折翅為芒·附加' });
        if (eid(ctx, self) >= 1) ctx.restoreEnergy(self, 2, '星魂1·矢志');
        if (!ctx.alive(h)) return;
        state.charges -= 1;
        ctx.touch(self);
        ctx.note(`獵物充能 −1 → ${state.charges}`);
        if (state.charges % 3 === 0) ctx.queueFua(self, 'fua', [h]);
      }
    },
  };
}

// =================================================================================================
// March 7th (Hunt, 1224) — 師父 stance, charge-enhanced basic, follow-up, path-dependent effects
// =================================================================================================
export function march7thHuntKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Imaginary';
  const DPS_PATHS = new Set(['Erudition', 'Destruction', 'Hunt', 'Remembrance', 'Elation']);
  const SUPPORT_PATHS = new Set(['Harmony', 'Nihility', 'Preservation', 'Abundance']);
  interface State {
    master: number;
    charge: number;
    enhanced: boolean;
    /** Next enhanced basic: extra initial segments from Ultimate (2). */
    ultSegments: number;
    /** Next enhanced basic: extra fixed chance for additional hits from Ultimate (0.2). */
    ultChance: number;
    /** E6: next enhanced basic CRIT DMG +50%. */
    e6Pending: boolean;
    techUsed: boolean;
    /** E2 follow-up: March's turn count when it last triggered. */
    e2Turn: number;
  }
  interface MasterInfo {
    m: number;
    path: string;
    element: Element;
    dps: boolean;
    support: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, basic: 1 }, { ult: 2, talent: 2 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const masterInfo = (ctx: Ctx, self: number): MasterInfo | null => {
    const state = stateOf(ctx, self);
    const m = state.master;
    if (m < 0 || !ctx.alive(m) || ctx.def(m).side !== 'ally' || ctx.def(m).summon) return null;
    const cid = ctx.def(m).key.split(':')[0];
    const path = getCharacter(cid)?.path ?? '';
    return { m, path, element: ctx.def(m).element, dps: DPS_PATHS.has(path), support: SUPPORT_PATHS.has(path) };
  };
  const syncCharge = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    const l = lv(ctx, self, 'talent');
    const cap = Math.max(1, Math.round(sv(char, 'talent', l, 2)));
    if (state.charge <= 0) {
      ctx.removeStatus(self, 'm7h:charge');
      return;
    }
    let inst = ctx.status(self, 'm7h:charge');
    if (!inst) inst = ctx.apply(self, { id: 'm7h:charge', name: '充能', kind: 'buff', maxStacks: cap, durationLabel: '天賦充能' }, self);
    inst.stacks = state.charge;
    inst.maxStacks = cap;
    ctx.touch(self);
  };
  const grantCharge = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const state = stateOf(ctx, self);
    const l = lv(ctx, self, 'talent');
    const threshold = Math.max(1, Math.round(sv(char, 'talent', l, 0)));
    const cap = Math.max(threshold, Math.round(sv(char, 'talent', l, 2)));
    const before = state.charge;
    state.charge = Math.min(cap, state.charge + n);
    syncCharge(ctx, self);
    ctx.note(`三月七充能 +${state.charge - before} → ${state.charge}/${cap}`);
    if (!state.enhanced && state.charge >= threshold) {
      state.enhanced = true;
      ctx.apply(self, { id: 'm7h:enhanced', name: '師父，我悟了！', kind: 'buff', stats: { DMG_P: sv(char, 'talent', l, 1) }, durationLabel: '強化普攻期間' }, self);
      ctx.touch(self);
      ctx.extraTurn(self);
      ctx.note(`充能達 ${threshold}：三月七立即行動，普攻強化為【一扎眉攢，二扎心】`);
    }
  };
  const setMaster = (ctx: Ctx, self: number, target: number): void => {
    const state = stateOf(ctx, self);
    const l = lv(ctx, self, 'skill');
    if (state.master >= 0 && state.master !== target) ctx.removeStatus(state.master, 'm7h:master');
    state.master = target;
    ctx.apply(target, { id: 'm7h:master', name: '師父', kind: 'buff', stats: { SPD_P: sv(char, 'skill', l, 0) }, durationLabel: '師父' }, self);
    ctx.touch(self);
    ctx.note(`${ctx.def(target).name} 成為三月七的【師父】（速度 +${(sv(char, 'skill', l, 0) * 100).toFixed(1)}%）`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const ls = lv(ctx, self, 'skill');
      const mi = masterInfo(ctx, self);
      const tough = (char.skills.basic?.toughness ?? 10) * (mi?.support ? 1 + sv(char, 'skill', ls, 2) : 1);
      const specs: HitSpec[] = [atkHit(el, 'basic', sv(char, 'basic', l, 0), tough, { name: char.skills.basic?.name })];
      if (mi?.dps) specs.push({ element: mi.element, kind: 'additional', scaling: { ATK: sv(char, 'skill', ls, 1) }, name: `師父·${mi.element}附加` });
      ctx.attack(self, target, specs, 'basic', char.skills.basic?.name);
      if (ctx.alive(self)) grantCharge(ctx, self, Math.max(1, Math.round(sv(char, 'basic', l, 1))));
    },
  };
  const enhanced: Ability = {
    id: 'enhanced',
    kind: 'basic',
    name: '一扎眉攢，二扎心',
    energy: char.skills.basic?.energy ?? 20,
    sp: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'basic');
      const ls = lv(ctx, self, 'skill');
      const mi = masterInfo(ctx, self);
      // Enhanced basic per-hit multiplier = 0.8 × Basic multiplier (Lv6 80%, Lv7 88%, Lv10 112%).
      const perHit = sv(char, 'basic', l, 0) * 0.8;
      const tough = 5 * (mi?.support ? 1 + sv(char, 'skill', ls, 2) : 1);
      const p = 0.6 + state.ultChance;
      let hits = 3 + state.ultSegments;
      for (let k = 0; k < 3; k++) {
        if (ctx.random() < p) hits += 1;
        else break;
      }
      const specs: HitSpec[] = [];
      for (let h = 0; h < hits; h++) {
        const main: HitSpec = { element: el, kind: 'basic', scaling: { ATK: perHit }, toughness: tough, name: '一扎眉攢，二扎心' };
        if (state.e6Pending) main.critDmg = 0.5;
        specs.push(main);
        if (mi?.dps) specs.push({ element: mi.element, kind: 'additional', scaling: { ATK: sv(char, 'skill', ls, 1) }, name: `師父·${mi.element}附加` });
      }
      ctx.attack(self, target, specs, 'basic', '一扎眉攢，二扎心');
      ctx.note(`強化普攻：${hits} 段（額外段機率 ${(p * 100).toFixed(0)}%，暴傷 +50%：${state.e6Pending ? '是' : '否'}）`);
      // Consume 7 charge and leave the enhanced state.
      const lt = lv(ctx, self, 'talent');
      const consume = Math.max(1, Math.round(sv(char, 'talent', lt, 0)));
      const before = state.charge;
      state.charge = Math.max(0, state.charge - consume);
      state.enhanced = false;
      state.ultSegments = 0;
      state.ultChance = 0;
      state.e6Pending = false;
      ctx.removeStatus(self, 'm7h:enhanced');
      syncCharge(ctx, self);
      ctx.note(`消耗 ${Math.min(consume, before)} 充能 → ${state.charge}`);
      // A3 斡波: after the enhanced basic, the 師父 gains +60% CRIT DMG and +36% Break Effect for 2 turns.
      const after = masterInfo(ctx, self);
      if (after && ctx.alive(self)) {
        ctx.apply(after.m, { id: 'm7h:boon', name: '斡波', kind: 'buff', stats: { CD: 0.6, BE: 0.36 }, turns: 2 }, self);
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = stateOf(ctx, self);
      if (state.enhanced) return;
      const others = ctx.alliesOf(self).filter((a) => a !== self);
      if (others.length === 0) return;
      let target = targets[0];
      if (target === undefined || target === self || ctx.def(target).side !== 'ally' || ctx.def(target).summon) target = others[0];
      setMaster(ctx, self, target);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'ult');
      const state = stateOf(ctx, self);
      ctx.attack(self, target, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', char.skills.ult?.name);
      state.ultSegments = Math.round(sv(char, 'ult', l, 1));
      state.ultChance = sv(char, 'ult', l, 2);
      if (eid(ctx, self) >= 6) state.e6Pending = true;
      ctx.note(`下一次強化普攻：初始 +${state.ultSegments} 段，額外段機率 +${(state.ultChance * 100).toFixed(0)}%${eid(ctx, self) >= 6 ? '，暴傷 +50%' : ''}`);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '師父，我悟了！·追擊',
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      let target = targets[0];
      if (target === undefined || !ctx.alive(target) || !ctx.isEnemy(target)) {
        const r = randomFoe(ctx, self);
        if (r < 0) return;
        target = r;
      }
      const ls = lv(ctx, self, 'skill');
      const mi = masterInfo(ctx, self);
      const tough = 10 * (mi?.support ? 1 + sv(char, 'skill', ls, 2) : 1);
      const specs: HitSpec[] = [{ element: el, kind: 'fua', scaling: { ATK: 0.6 }, toughness: tough, name: '師父，我悟了！·追擊' }];
      if (mi?.dps) specs.push({ element: mi.element, kind: 'additional', scaling: { ATK: sv(char, 'skill', ls, 1) }, name: `師父·${mi.element}附加` });
      ctx.attack(self, target, specs, 'fua', '師父，我悟了！·追擊');
      if (ctx.alive(self)) grantCharge(ctx, self, 1);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).techUsed = true;
      ctx.note('秘技·一氣化三餐：戰鬥開始時恢復 30 能量；每位隊友施放的秘技使三月七 +1 充能（最多 3）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ master: -1, charge: 0, enhanced: false, ultSegments: 0, ultChance: 0, e6Pending: false, techUsed: false, e2Turn: -2 }),
    abilities: { basic, enhanced, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (stateOf(ctx, self).enhanced) return enemies.map((t) => ({ ability: 'enhanced', targets: [t] }));
      const others = ctx.alliesOf(self).filter((a) => a !== self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...others.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: stateOf(ctx, self).enhanced ? 'enhanced' : 'basic', targets: [] };
      if (stateOf(ctx, self).enhanced) return { ability: 'enhanced', targets: [enemies[0]] };
      const others = ctx.alliesOf(self).filter((a) => a !== self);
      if (others.length > 0 && ctx.st.sp >= 1) return { ability: 'skill', targets: [others[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const state = stateOf(ctx, self);
      if (eid(ctx, self) >= 1 && state.master >= 0 && ctx.alive(state.master)) return { SPD_P: 0.1 };
      return undefined;
    },
    toughnessWeakness: (ctx, self, target, element) => {
      if (element !== el) return false;
      const mi = masterInfo(ctx, self);
      if (!mi) return false;
      const enemy = ctx.def(target).enemy;
      if (!enemy) return false;
      return enemy.weaknesses.includes(mi.element) || ctx.unit(target).extraWeaknesses.includes(mi.element);
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        // Her own technique plus each other technique that actually resolved at battle start.
        if (state.techUsed) ctx.restoreEnergy(self, 30, '秘技·一氣化三餐');
        const others = ctx.st.techniquesCast.filter((i) => i !== self && ctx.def(i).side === 'ally').length;
        if (others > 0) {
          ctx.note(`隊友施放 ${others} 次秘技 → 三月七充能 +${Math.min(3, others)}`);
          grantCharge(ctx, self, Math.min(3, others));
        }
        // A2 驚鴻: 25% action advance at battle start.
        ctx.advance(self, 0.25);
        return;
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'turnStart' && event.unit === self) {
        // E4 龍飛鳳舞不窩囊: recover 5 Energy at the start of her turn.
        if (eid(ctx, self) >= 4) ctx.restoreEnergy(self, 5, '星魂4·龍飛鳳舞不窩囊');
        return;
      }
      if (event.type === 'ult' && state.master >= 0 && event.unit === state.master) {
        grantCharge(ctx, self, 1);
        return;
      }
      if (event.type === 'afterAttack' && state.master >= 0 && event.unit === state.master) {
        if (event.kind !== 'technique' && event.kind !== 'ult') grantCharge(ctx, self, 1);
        // E2 白刃耀雪舞駭浪: after the 師父's Basic or Skill, follow up once per March turn.
        if (eid(ctx, self) >= 2 && (event.kind === 'basic' || event.kind === 'skill')) {
          const key = ctx.unit(self).turns;
          if (state.e2Turn !== key) {
            let t = event.targets.find((x) => ctx.alive(x) && ctx.isEnemy(x));
            if (t === undefined) {
              const r = randomFoe(ctx, self);
              if (r >= 0) t = r;
            }
            if (t !== undefined) {
              state.e2Turn = key;
              ctx.queueFua(self, 'fua', [t]);
            }
          }
        }
        return;
      }
      if (event.type === 'unitDown') {
        if (event.unit === self) {
          if (state.master >= 0) ctx.removeStatus(state.master, 'm7h:master');
          state.master = -1;
          return;
        }
        if (event.unit === state.master) {
          state.master = -1;
          ctx.touch(self);
          ctx.note('師父倒下，三月七失去師父');
        }
      }
    },
  };
}

// =================================================================================================
// Argenti (1302) — Erudition: 90/180 Energy ultimates, per-hit energy/stacks, AoE crit scaling
// =================================================================================================
export function argentiKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    ascension: number;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const cap = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 4 ? 12 : 10);
  const syncAscension = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    const max = cap(ctx, self);
    state.ascension = Math.max(0, Math.min(max, Math.round(state.ascension)));
    if (state.ascension <= 0) {
      ctx.removeStatus(self, 'argenti:ascension');
      return;
    }
    let inst = ctx.status(self, 'argenti:ascension');
    if (!inst) inst = ctx.apply(self, { id: 'argenti:ascension', name: '升格', kind: 'buff', maxStacks: max, durationLabel: '層數' }, self);
    inst.stacks = state.ascension;
    inst.maxStacks = max;
    ctx.touch(self);
  };
  const addAscension = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const state = stateOf(ctx, self);
    const before = state.ascension;
    state.ascension = Math.min(cap(ctx, self), state.ascension + n);
    syncAscension(ctx, self);
    if (state.ascension !== before) ctx.note(`升格 ${before} → ${state.ascension}/${cap(ctx, self)}`);
  };
  /** Talent 崇高的客體: every enemy hit restores 3 fixed Energy and grants 1 升格 stack (each enemy counts once per attack). */
  const talentOnHits = (ctx: Ctx, self: number, results: { target: number }[]): void => {
    const n = new Set(results.filter((r) => ctx.isEnemy(r.target)).map((r) => r.target)).size;
    if (n <= 0 || !ctx.alive(self)) return;
    addAscension(ctx, self, n);
    ctx.restoreEnergy(self, 3 * n, '天賦·崇高的客體');
    ctx.note(`崇高的客體：命中 ${n} 名敵人 → 升格 +${n}、能量 +${3 * n}`);
  };
  const applyE2 = (ctx: Ctx, self: number, enemies: number): void => {
    if (eid(ctx, self) >= 2 && enemies >= 3) {
      ctx.apply(self, { id: 'argenti:e2', name: '瑪瑙石的謙卑', kind: 'buff', stats: { ATK_P: 0.4 }, turns: ctx.st.current === self ? 2 : 1 }, self);
      ctx.note('星魂2·瑪瑙石的謙卑：敵方 ≥3 → 攻擊力 +40% 1 回合');
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      const res = ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
      talentOnHits(ctx, self, res);
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'skill');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      const res = ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
      talentOnHits(ctx, self, res);
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    energyCost: 90,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      applyE2(ctx, self, enemies.length);
      const res = ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      talentOnHits(ctx, self, res);
    },
  };
  const enhancedUlt: Ability = {
    id: 'enhancedUlt',
    kind: 'ult',
    name: '駐「我」華庭，授予至勳',
    energy: char.skills.ult?.energy ?? 5,
    energyCost: 180,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      applyE2(ctx, self, enemies.length);
      const baseMult = sv(char, 'ult', l, 0);
      // Wiki: enhanced ult AoE 280% and 6 × 95% extras at Lv10 (normal 160%); scales with the same table.
      const mainMult = baseMult * 1.75;
      const extraMult = baseMult * 0.59375;
      const results = ctx.attack(self, enemies, atkHit(el, 'ult', mainMult, 25, { name: '駐「我」華庭，授予至勳' }), 'ult', '駐「我」華庭，授予至勳');
      for (let k = 0; k < 6; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        results.push(...ctx.hit(self, t, { element: el, kind: 'ult', scaling: { ATK: extraMult }, name: '駐「我」華庭，授予至勳·額外' }));
      }
      talentOnHits(ctx, self, results);
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.8, 20, { name: '純粹高潔宣言' }), 'technique', '純粹高潔宣言');
      ctx.restoreEnergy(self, 15, '秘技·純粹高潔宣言');
      ctx.note('秘技·純粹高潔宣言：全體 80% 物理傷害並恢復 15 能量');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ ascension: 0 }),
    abilities: { basic, skill, ult, enhancedUlt, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => {
      const energy = ctx.unit(self).energy;
      const max = ctx.def(self).maxEnergy;
      if (energy >= max - 1e-9) return [{ ability: 'enhancedUlt', targets: [] }];
      return energy >= 90 - 1e-9 ? [{ ability: 'ult', targets: [] }] : [];
    },
    ultThreshold: () => 90,
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const state = stateOf(ctx, self);
      if (state.ascension <= 0) return undefined;
      const l = lv(ctx, self, 'talent');
      const out: Stats = { CR: state.ascension * sv(char, 'talent', l, 1) };
      if (eid(ctx, self) >= 1) out.CD = state.ascension * 0.04;
      return out;
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (hit.kind === 'break') return;
      // E6 「你」的光芒: ultimate damage ignores 30% DEF.
      if (eid(ctx, self) >= 6 && hit.kind === 'ult') mods.defIgnore += 0.3;
      // A6 勇氣: +15% DMG against enemies at ≤50% HP.
      if (ctx.isEnemy(target)) {
        const u = ctx.unit(target);
        if (u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9) mods.dmgBoost += 0.15;
      }
    },
    on: (event, ctx, self) => {
      if (!ctx.alive(self)) return;
      if (event.type === 'battleStart') {
        if (eid(ctx, self) >= 4) addAscension(ctx, self, 2);
        // A4 慷慨: each enemy entering battle restores 2 fixed Energy.
        const enemies = ctx.enemiesOf(self).length;
        if (enemies > 0) ctx.restoreEnergy(self, 2 * enemies, '行跡·慷慨');
        return;
      }
      if (event.type === 'waveStart') {
        const enemies = ctx.enemiesOf(self).length;
        if (enemies > 0) ctx.restoreEnergy(self, 2 * enemies, '行跡·慷慨');
        return;
      }
      if (event.type === 'enemyEnter') {
        // A reserve enemy entering mid-wave also triggers 慷慨.
        ctx.restoreEnergy(self, 2, '行跡·慷慨');
        return;
      }
      if (event.type === 'turnStart' && event.unit === self) {
        // A2 虔誠: gain 1 升格 at the start of Argenti's turn.
        addAscension(ctx, self, 1);
      }
    },
  };
}

// =================================================================================================
// Yunli (1221) — Destruction: Block/taunt counters (斬/滅), talent counters, 120/240 Energy ult
// =================================================================================================
export function yunliKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';
  interface State {
    block: boolean;
    /** Next counter CRIT DMG bonus granted by the ultimate (fraction). */
    cdBoost: number;
    /** A2 灼轂: the next 勘破•斬 is replaced by 勘破•滅. */
    nextSlashSlay: boolean;
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { ult: 2, basic: 1 }, { skill: 2, talent: 2 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);

  const removeBlock = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    if (!state.block && !ctx.status(self, 'yunli:block')) return;
    state.block = false;
    ctx.removeStatus(self, 'yunli:block');
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, 'yunli:taunt');
    ctx.touch(self);
  };
  const applyBlock = (ctx: Ctx, self: number, cdBoost: number): void => {
    const state = stateOf(ctx, self);
    state.block = true;
    state.cdBoost = cdBoost;
    ctx.apply(self, { id: 'yunli:block', name: '格擋', kind: 'buff', stats: { DMG_REDUCTION: 0.2 }, durationLabel: '格擋・至下次回合結束' }, self);
    for (const e of ctx.enemiesOf(self)) {
      ctx.apply(e, { id: 'yunli:taunt', name: '嘲諷', kind: 'debuff', durationLabel: '格擋期間' }, self);
    }
    ctx.touch(self);
    ctx.note(`雲璃進入【格擋】（本次反擊暴傷 +${(cdBoost * 100).toFixed(0)}%，嘲諷敵方全體）`);
  };

  /** Execute a counter: talent (normal), 勘破•斬 (slash) or 勘破•滅 (slay). */
  const counterAttack = (ctx: Ctx, self: number, kind: 'talent' | 'slash' | 'slay', targetHint: number, extraDmgBoost = 0): void => {
    const state = stateOf(ctx, self);
    if (!ctx.alive(self)) return;
    let main = targetHint;
    if (main < 0 || !ctx.alive(main) || !ctx.isEnemy(main)) {
      const r = randomFoe(ctx, self);
      if (r < 0) return;
      main = r;
    }
    const adj = adjacentFoes(ctx, self, main);
    const ultKind = kind === 'talent' ? 'fua' : 'ult';
    const name = kind === 'talent' ? '閃鑠·反擊' : kind === 'slash' ? '勘破•斬' : '勘破•滅';
    const l = kind === 'talent' ? lv(ctx, self, 'talent') : lv(ctx, self, 'ult');
    const mainMult = kind === 'talent' ? sv(char, 'talent', l, 0) : sv(char, 'ult', l, 0);
    const adjMult = kind === 'talent' ? sv(char, 'talent', l, 1) : sv(char, 'ult', l, 5);
    const extraMult = sv(char, 'ult', l, 6);
    const extraCount = Math.round(sv(char, 'ult', l, 3)) + (eid(ctx, self) >= 1 ? 3 : 0);
    const mainTough = kind === 'talent' ? (char.skills.talent?.toughness ?? 10) : 10;
    const adjTough = kind === 'talent' ? 0 : 10;
    // A3 真剛: counters raise Yunli's ATK by 30% for 1 turn (applied before the counter damage).
    ctx.apply(self, { id: 'yunli:atk', name: '行跡·真剛', kind: 'buff', stats: { ATK_P: 0.3 }, turns: 1 }, self);
    const cdCrit = kind === 'talent' ? 0 : state.cdBoost;
    const baseBoost = extraDmgBoost + (kind === 'talent' ? 0 : eid(ctx, self) >= 1 ? 0.2 : 0);
    const mkSpec = (mult: number, toughness: number, specName: string, extra = false): HitSpec => {
      const spec: HitSpec = { element: el, kind: ultKind, scaling: { ATK: mult }, toughness, tags: ['counter'], name: specName };
      if (baseBoost) spec.dmgBoost = baseBoost;
      if (cdCrit) spec.critDmg = cdCrit;
      if (eid(ctx, self) >= 2) spec.defIgnore = 0.2;
      if (kind !== 'talent' && eid(ctx, self) >= 6) {
        spec.critRate = 0.15;
        spec.resPen = 0.2;
      }
      if (extra) spec.toughness = 2.5;
      return spec;
    };
    ctx.attack(self, main, mkSpec(mainMult, mainTough, name), ultKind, name);
    for (const a of adj) {
      if (ctx.alive(a)) ctx.attack(self, a, mkSpec(adjMult, adjTough, `${name}·相鄰`), ultKind, `${name}·相鄰`);
    }
    if (kind === 'slay') {
      for (let k = 0; k < extraCount; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.hit(self, t, mkSpec(extraMult, 2.5, `${name}·追加`, true));
      }
    }
    if (kind !== 'talent') {
      state.cdBoost = 0;
      if (eid(ctx, self) >= 4 && ctx.alive(self)) {
        ctx.apply(self, { id: 'yunli:e4', name: '大匠擊橐', kind: 'buff', stats: { RES: 0.5 }, turns: 1 }, self);
      }
    }
    ctx.note(`${name}：主目標 ${ctx.def(main).name}${kind === 'slay' ? ` ＋${extraCount} 次額外傷害` : ''}`);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? ctx.enemiesOf(self)[0];
      if (target === undefined) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, target, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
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
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const adj = adjacentFoes(ctx, self, main);
      ctx.heal(self, self, { ATK: sv(char, 'skill', l, 2) }, sv(char, 'skill', l, 3));
      ctx.attack(self, main, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20, { name: char.skills.skill?.name }), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 10, { name: `${char.skills.skill?.name}·相鄰` }), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
    },
  };
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    energyCost: 120,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      applyBlock(ctx, self, sv(char, 'ult', l, 1));
      if (eid(ctx, self) >= 6) ctx.note('星魂6·劍膽琴心：格擋期間敵方主動施放技能也會觸發勘破•滅');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const t = randomFoe(ctx, self);
      if (t < 0) return;
      ctx.note('秘技·後發先至：進入戰鬥立即施放勘破•滅（本次傷害 +80%）');
      counterAttack(ctx, self, 'slay', t, 0.8);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ block: false, cdBoost: 0, nextSlashSlay: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => (ctx.unit(self).energy >= 120 - 1e-9 ? [{ ability: 'ult', targets: [] }] : []),
    ultThreshold: () => 120,
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    taunt: (ctx, self) => stateOf(ctx, self).block,
    immune: (ctx, self, spec) => stateOf(ctx, self).block && spec.kind === 'control',
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      if (event.type === 'unitDown' && event.unit === self) {
        removeBlock(ctx, self);
        return;
      }
      if (!ctx.alive(self)) return;
      if (event.type === 'beforeAttack' && eid(ctx, self) >= 6 && state.block && ctx.def(event.unit).side === 'enemy' && !event.targets.includes(self)) {
        // E6: an enemy actively attacking someone else still triggers 勘破•滅 and removes Block.
        const attacker = event.unit;
        removeBlock(ctx, self);
        counterAttack(ctx, self, 'slay', attacker);
        return;
      }
      if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self)) {
        // Talent 閃鑠: being attacked restores 15 fixed Energy and counters immediately.
        ctx.restoreEnergy(self, 15, '天賦·閃鑠');
        if (state.block) {
          removeBlock(ctx, self);
          counterAttack(ctx, self, 'slay', event.unit);
        } else {
          counterAttack(ctx, self, 'talent', event.unit);
        }
        return;
      }
      if (event.type === 'turnEnd' && state.block) {
        // Block lasts until the end of the next turn (ally or enemy): auto counter if unused.
        const useSlay = state.nextSlashSlay;
        if (useSlay) state.nextSlashSlay = false;
        else state.nextSlashSlay = true; // A2 灼轂: after a Slash, the next Slash becomes a Slay
        removeBlock(ctx, self);
        counterAttack(ctx, self, useSlay ? 'slay' : 'slash', -1);
      }
    },
  };
}

// =================================================================================================
// Jade (1314) — Erudition: Debt Collector buff/HP-drain, AoE follow-up from charges, 當品 stacks
// =================================================================================================
export function jadeKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  interface AttackCtx {
    unit: number;
    kind: string;
    collector: boolean;
    targets: number[];
    drained: boolean;
  }
  interface State {
    collector: number;
    collectorLeft: number;
    charge: number;
    stacks: number;
    fuaBoost: number;
    fuaLeft: number;
    attacks: AttackCtx[];
  }
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => levelOf(ctx, self, char, kind, { skill: 2, talent: 2 }, { ult: 2, basic: 1 });
  const stateOf = (ctx: Ctx, self: number): State => modState<State>(ctx, self, id);
  const syncStacks = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    const n = Math.max(0, Math.min(50, Math.round(state.stacks)));
    state.stacks = n;
    if (n <= 0) {
      ctx.removeStatus(self, 'jade:stacks');
      return;
    }
    let inst = ctx.status(self, 'jade:stacks');
    if (!inst) inst = ctx.apply(self, { id: 'jade:stacks', name: '當品', kind: 'buff', maxStacks: 50, durationLabel: '層數' }, self);
    inst.stacks = n;
    inst.maxStacks = 50;
    ctx.touch(self);
  };
  const addStacks = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const state = stateOf(ctx, self);
    const before = state.stacks;
    state.stacks = Math.min(50, state.stacks + n);
    syncStacks(ctx, self);
    if (state.stacks !== before) ctx.note(`當品 +${state.stacks - before} → ${state.stacks}/50`);
  };
  const syncCharge = (ctx: Ctx, self: number): void => {
    const state = stateOf(ctx, self);
    const n = Math.max(0, Math.min(8, Math.round(state.charge)));
    state.charge = n;
    if (n <= 0) {
      ctx.removeStatus(self, 'jade:charge');
      return;
    }
    let inst = ctx.status(self, 'jade:charge');
    if (!inst) inst = ctx.apply(self, { id: 'jade:charge', name: '充能', kind: 'buff', maxStacks: 8, durationLabel: '充能層數' }, self);
    inst.stacks = n;
    inst.maxStacks = 8;
    ctx.touch(self);
  };
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const state = stateOf(ctx, self);
    for (let k = 0; k < n; k++) {
      state.charge += 1;
      if (state.charge >= 8) {
        state.charge -= 8;
        syncCharge(ctx, self);
        ctx.note('剔爍之牙：充能達 8 → 發動全體追加攻擊');
        ctx.queueFua(self, 'fua', []);
      }
    }
    syncCharge(ctx, self);
  };
  const clearCollector = (ctx: Ctx, self: number, note = true): void => {
    const state = stateOf(ctx, self);
    if (state.collector >= 0) ctx.removeStatus(state.collector, 'jade:collector');
    ctx.removeStatus(self, 'jade:collector');
    state.collector = -1;
    state.collectorLeft = 0;
    ctx.touch(self);
    if (note) ctx.note('收債人狀態結束');
  };
  const setCollector = (ctx: Ctx, self: number, target: number): void => {
    const state = stateOf(ctx, self);
    const l = lv(ctx, self, 'skill');
    const duration = Math.max(1, Math.round(sv(char, 'skill', l, 3)));
    const speed = sv(char, 'skill', l, 0);
    if (state.collector >= 0) clearCollector(ctx, self, false);
    state.collector = target;
    state.collectorLeft = duration;
    const stats: Stats = target !== self ? { SPD_C: speed } : {};
    ctx.apply(target, { id: 'jade:collector', name: '收債人', kind: 'buff', stats, turns: duration, manualTurns: true }, self);
    // E6: while a Debt Collector exists, Jade also becomes a Debt Collector (no SPD/HP cost for Jade).
    if (eid(ctx, self) >= 6 && target !== self) {
      ctx.apply(self, { id: 'jade:collector', name: '收債人（星魂6）', kind: 'buff', turns: duration, manualTurns: true }, self);
    }
    ctx.touch(self);
    ctx.note(`${ctx.def(target).name} 成為【收債人】（${duration} 回合${target !== self ? `，速度 +${speed}` : '，翡翠自身不獲得速度且不耗血'}）`);
  };

  /** Talent attack processing: charge gain, Collector additional damage and HP drain, per unique enemy hit. */
  const processAttackTargets = (ctx: Ctx, self: number, actx: AttackCtx, kind: string, targets: number[]): void => {
    const fresh: number[] = [];
    for (const t of targets) {
      if (!ctx.isEnemy(t) || actx.targets.includes(t)) continue;
      actx.targets.push(t);
      fresh.push(t);
    }
    if (fresh.length === 0) return;
    const ls = lv(ctx, self, 'skill');
    for (const t of fresh) {
      // Talent charge: Jade or the Debt Collector landing an attack gains 1 charge per enemy hit.
      // The Talent's own follow-up cannot generate charges.
      if (!(actx.unit === self && kind === 'fua')) addCharge(ctx, self, 1);
      // Collector's additional damage per enemy hit.
      if (actx.collector && ctx.alive(t)) {
        ctx.hit(self, t, { element: el, kind: 'additional', scaling: { ATK: sv(char, 'skill', ls, 2) }, name: '收債人·附加' });
      }
    }
    // Collector loses 2% max HP once per attack action (Jade herself is exempt).
    if (actx.collector && actx.unit !== self && !actx.drained && ctx.alive(actx.unit)) {
      actx.drained = true;
      const u = ctx.unit(actx.unit);
      const cost = sv(char, 'skill', ls, 1) * u.maxHp;
      u.hp = u.hp > cost ? u.hp - cost : 1;
      ctx.touch(actx.unit);
      ctx.note(`收債人 ${ctx.def(actx.unit).name} 消耗 ${(sv(char, 'skill', ls, 1) * 100).toFixed(1)}% 生命上限`);
    }
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const main = targets[0] ?? ctx.enemiesOf(self)[0];
      if (main === undefined) return;
      const l = lv(ctx, self, 'basic');
      const adj = adjacentFoes(ctx, self, main);
      ctx.attack(self, main, atkHit(el, 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { name: char.skills.basic?.name }), 'basic', char.skills.basic?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'basic', sv(char, 'basic', l, 1), 0, { name: `${char.skills.basic?.name}·相鄰` }), 'basic', `${char.skills.basic?.name}·相鄰`);
      }
    },
  };
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const state = stateOf(ctx, self);
      if (state.collector >= 0) return;
      const allies = ctx.alliesOf(self);
      if (allies.length === 0) return;
      let target = targets[0];
      if (target === undefined || target === undefined || !ctx.alive(target) || ctx.def(target).side !== 'ally' || ctx.def(target).summon) target = allies.find((a) => a !== self) ?? self;
      setCollector(ctx, self, target);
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
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      if (eid(ctx, self) >= 4) {
        ctx.apply(self, { id: 'jade:e4', name: '真誠？唯憑認沽', kind: 'buff', stats: { DEF_PEN: 0.12 }, turns: 3 }, self);
      }
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 2), char.skills.ult?.toughness ?? 20, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      const state = stateOf(ctx, self);
      state.fuaBoost = sv(char, 'ult', l, 0);
      state.fuaLeft = Math.max(1, Math.round(sv(char, 'ult', l, 1)));
      ctx.note(`終結技：接下來 ${state.fuaLeft} 次天賦追擊倍率 +${(state.fuaBoost * 100).toFixed(0)}%`);
    },
  };
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: '剔爍之牙',
    energy: char.skills.talent?.energy ?? 10,
    sp: 0,
    use: (ctx, self) => {
      const state = stateOf(ctx, self);
      const l = lv(ctx, self, 'talent');
      addStacks(ctx, self, Math.max(1, Math.round(sv(char, 'talent', l, 3))));
      let mult = sv(char, 'talent', l, 4);
      if (state.fuaLeft > 0) {
        mult += state.fuaBoost;
        state.fuaLeft -= 1;
      }
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      const boost = eid(ctx, self) >= 1 ? { dmgBoost: 0.32 } : {};
      ctx.attack(self, enemies, atkHit(el, 'fua', mult, char.skills.talent?.toughness ?? 10, { ...boost, name: '剔爍之牙' }), 'fua', '剔爍之牙');
    },
  };
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      addStacks(ctx, self, 15);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 0.5, 20, { name: '獵手的視界' }), 'technique', '獵手的視界');
      ctx.note('秘技·獵手的視界：全體 50% 量子傷害並立即獲得 15 層當品');
    },
  };

  const isCollectorUnit = (ctx: Ctx, self: number, u: number): boolean => {
    if (ctx.status(u, 'jade:collector') !== undefined) return true;
    const state = stateOf(ctx, self);
    return eid(ctx, self) >= 6 && u === self && state.collector >= 0;
  };

  return {
    id,
    name: char.name,
    createState: (): State => ({ collector: -1, collectorLeft: 0, charge: 0, stacks: 0, fuaBoost: 0, fuaLeft: 0, attacks: [] }),
    abilities: { basic, skill, ult, fua, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const state = stateOf(ctx, self);
      if (state.collector >= 0) return enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      const allies = ctx.alliesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...allies.map((a) => ({ ability: 'skill', targets: [a] }))];
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const state = stateOf(ctx, self);
      if (state.collector < 0 && ctx.st.sp >= 1) {
        const allies = ctx.alliesOf(self);
        const target = allies.find((a) => a !== self) ?? self;
        return { ability: 'skill', targets: [target] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      const state = stateOf(ctx, self);
      const out: Stats = {};
      const l = lv(ctx, self, 'talent');
      if (state.stacks > 0) {
        out.CD = state.stacks * sv(char, 'talent', l, 0);
        // A6 絕當品: every 當品 stack also gives +0.5% ATK.
        out.ATK_P = (out.ATK_P ?? 0) + state.stacks * 0.005;
        if (eid(ctx, self) >= 2 && state.stacks >= 15) out.CR = 0.18;
      }
      if (eid(ctx, self) >= 6 && state.collector >= 0) out.Quantum_RES_PEN = 0.2;
      return Object.keys(out).length ? out : undefined;
    },
    on: (event, ctx, self) => {
      const state = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        // A2 逆購回: +1 當品 per enemy entering battle; A4 折牙票: 50% action advance.
        const enemies = ctx.enemiesOf(self).length;
        if (enemies > 0) addStacks(ctx, self, enemies);
        ctx.advance(self, 0.5);
        return;
      }
      if (event.type === 'waveStart') {
        const enemies = ctx.enemiesOf(self).length;
        if (enemies > 0) addStacks(ctx, self, enemies);
        return;
      }
      if (event.type === 'enemyEnter') {
        // A2 逆購回: each enemy entering battle grants 1 當品.
        addStacks(ctx, self, 1);
        return;
      }
      if (event.type === 'abilityStart') {
        const collector = isCollectorUnit(ctx, self, event.unit);
        if (event.unit === self || collector) {
          state.attacks.push({ unit: event.unit, kind: event.kind, collector, targets: [], drained: false });
          // A nested follow-up must not swallow the parent context.
        }
        return;
      }
      if (event.type === 'afterAttack') {
        const u = event.unit;
        const collector = isCollectorUnit(ctx, self, u);
        if (u !== self && !collector) return;
        let at = -1;
        for (let k = state.attacks.length - 1; k >= 0; k--) {
          if (state.attacks[k].unit === u) {
            at = k;
            break;
          }
        }
        let actx: AttackCtx;
        if (at >= 0) {
          actx = state.attacks[at];
        } else {
          actx = { unit: u, kind: event.kind, collector, targets: [], drained: false };
        }
        processAttackTargets(ctx, self, actx, event.kind, event.targets);
        return;
      }
      if (event.type === 'abilityEnd') {
        for (let k = state.attacks.length - 1; k >= 0; k--) {
          if (state.attacks[k].unit === event.unit) {
            const actx = state.attacks[k];
            state.attacks.splice(k, 1);
            // E1: Collector's attack hitting 1 / 2 enemies grants 2 / 1 extra charge.
            // Jade's own talent follow-up cannot generate charge.
            if (eid(ctx, self) >= 1 && actx.collector && !(actx.unit === self && actx.kind === 'fua')) {
              const n = actx.targets.length;
              if (n === 1 || n === 2) addCharge(ctx, self, n === 1 ? 2 : 1);
            }
            break;
          }
        }
        return;
      }
      if (event.type === 'turnStart') {
        if (state.collector >= 0 && event.unit === state.collector) {
          // A2 逆購回: +3 當品 at the Collector's turn start.
          addStacks(ctx, self, 3);
        }
        if (event.unit === self && state.collector >= 0) {
          // Collector duration ticks at the start of Jade's own turns.
          state.collectorLeft -= 1;
          if (state.collectorLeft <= 0) {
            clearCollector(ctx, self);
          } else {
            const inst = ctx.status(state.collector, 'jade:collector');
            if (inst) inst.remaining = state.collectorLeft;
            if (state.collector !== self) {
              const selfInst = ctx.status(self, 'jade:collector');
              if (selfInst) selfInst.remaining = state.collectorLeft;
            }
            ctx.touch(state.collector);
            ctx.touch(self);
          }
        }
        return;
      }
      if (event.type === 'unitDown') {
        if (event.unit === self || event.unit === state.collector) {
          clearCollector(ctx, self, false);
          state.attacks = [];
        }
      }
    },
  };
}
