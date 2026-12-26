import type { Ability, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 吉爾伽美什 Gilgamesh (1509) — Destruction / Lightning.
 *
 * Kit sources: the generated character data (`desc`, `params`) and the community wiki
 * (biligame wiki + Fandom) for values the data omits (toughness, Skill Point cost of the Skill,
 * the 興致 cap, and how his turns behave).
 *
 * - Turns: "初始自身回合開始時自動發動普通攻擊" — initially (before 興致來了！) his turns are not
 *   controllable and automatically use the Basic ATK; this is modelled as Basic being the only
 *   offered turn action (and Skill being locked). Once 興致來了！ is entered, "該狀態下僅能施放
 *   戰技" — Skill is the only offered turn action for the rest of the battle. Ultimates stay
 *   available through `ultOptions` as usual.
 * - 興致 (Interest): max 10 (community wiki: the state triggers at 10 and the SPD bonus caps at
 *   +100%). Each point gives +params[3] (10%) SPD. Other allied targets' turn actions grant +1
 *   (`afterAction`); an ally's Ultimate additionally grants the A2 +2 (the engine performs ultimates
 *   outside `afterAction`, so the +1 action point is added in the `ult` handler: +3 total).
 *   Follow-up attacks that are not turn actions do not grant 興致. Points gained beyond 10 are
 *   discarded and do not count toward A4.
 * - A4: permanent battle-long self CRIT DMG buff; every point of 興致 actually gained counts
 *   (including E2's battle-start 5 and the technique's 3), capped at 6 stacks.
 * - 王來承認: applied on the Skill *before* its damage so the cast itself benefits from the DEF
 *   ignore (and E1's +60% ATK). E1's share for the other allies is a kit-managed status
 *   (`manualTurns`) kept in sync with Gilgamesh's own 王來承認.
 * - A6 and E6's team-wide parts are applied in-kit as statuses on the allied team at battle start /
 *   wave start / memosprite summon and removed when Gilgamesh falls; a proper team-wide aura
 *   belongs in `team.ts`'s `teamAuraModules` (see the kit report).
 * - The technique 天之鎖 (name not in the data; the data's name is the generic 攻擊): its in-battle
 *   portion from the data's `desc` is modelled — 200% ATK Lightning to all enemies and +3 興致 on
 *   entering battle. The overworld domain / 王來允許 stop-actions are not modelled.
 * - Not modelled: the joint follow-up talent shared with Saber (「本王允許你進攻」 — a second
 *   talent on the wiki, absent from this character's data; it needs Saber's kit as well).
 */
interface GilgameshState {
  /** 興致 stacks currently held (0–10). */
  zeal: number;
  /** Total 興致 actually gained this battle (A4: +25% CRIT DMG per point, max 6 stacks). */
  everZeal: number;
  /** 興致來了！ (entered once when 興致 first reaches 10; lasts the rest of the battle). */
  ecstatic: boolean;
  /** E6 黃金律 stacks (max 3). */
  goldenLaw: number;
  /** E6 CRIT DMG bonus (fraction) granted to the Ultimate currently resolving. */
  ultCritDmg: number;
  /** Energy cost of the most recent ultimate that started (captured from `abilityStart`). */
  lastUltCost: number;
  /** The technique was used: battle start deals its damage and grants 3 興致. */
  tech: boolean;
  /** 150905 「本王允許你進攻」: combined Gilgamesh + Saber attack count (triggers joint FUA at 8). */
  jointCount?: number;
  /** Re-entrancy guard while resolving the joint follow-up attack. */
  inJointFua?: boolean;
}

/** Raw 150905 「本王允許你進攻」 (Lv 1–15): [Gilgamesh AoE, Saber AoE, +3 興致, Saber +120 Energy, 8 attacks, Saber next Ult ×mult]. */
const JOINT_150905: number[][] = [
  [2, 3, 3, 120, 8, 1.2], [2.2, 3.3, 3, 120, 8, 1.28], [2.4, 3.6, 3, 120, 8, 1.36],
  [2.6, 3.9, 3, 120, 8, 1.44], [2.8, 4.2, 3, 120, 8, 1.52], [3, 4.5, 3, 120, 8, 1.6],
  [3.25, 4.875, 3, 120, 8, 1.7], [3.5, 5.25, 3, 120, 8, 1.8], [3.75, 5.625, 3, 120, 8, 1.9],
  [4, 6, 3, 120, 8, 2], [4.2, 6.3, 3, 120, 8, 2.08], [4.4, 6.6, 3, 120, 8, 2.16],
  [4.6, 6.9, 3, 120, 8, 2.24], [4.8, 7.2, 3, 120, 8, 2.32], [5, 7.5, 3, 120, 8, 2.4],
];

/** 王來承認 on Gilgamesh (self). */
const WANG_ACK = 'gilgamesh:wangLaiChengRen';
/** E1: 王來承認's DEF ignore shared with the other allies while Gilgamesh holds it. */
const WANG_ACK_ALLY = 'gilgamesh:wangLaiChengRenAlly';
/** 王來背負: ally Ultimate → Gilgamesh's Ultimate DMG +params[2]% for 3 turns. */
const WANG_BURDEN = 'gilgamesh:wangLaiBeiFu';
/** A6 王霸的競逐: all ally targets ATK / CRIT DMG +20% (+1% per Max Energy above 140, max +100%). */
const A6_BUFF = 'gilgamesh:a6';
/** E6: all allied characters' all-type RES PEN +20% while Gilgamesh is on the field. */
const E6_PEN = 'gilgamesh:e6';

/**
 * Toughness reductions. The character data has no toughness values, so these come from the
 * community wiki (biligame 削韧值 / Fandom): Basic 10; Skill 20 main + 10 per adjacent target;
 * Ultimate 40 to all enemies + 2 per bounce.
 */
const TOUGH = { basic: 10, skillMain: 20, skillAdj: 10, ultAll: 40, ultBounce: 2 } as const;

export function gilgameshKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';

  // E3 跋涉千里之旅: Skill +2, Basic +1. E5 人神訣別之劍: Ultimate +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): GilgameshState => modState<GilgameshState>(ctx, self, id);

  /** Gain `n` points of 興致, capped at params[1] (=10). Triggers 興致來了！ the first time 10 is reached. */
  const gainZeal = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0 || !ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    const cap = sv(char, 'talent', lv(ctx, self, 'talent'), 1); // 10
    const before = st.zeal;
    st.zeal = Math.min(cap, st.zeal + n);
    const gained = st.zeal - before;
    if (gained <= 0) return;
    st.everZeal += gained;
    if (!st.ecstatic && st.zeal >= cap - 1e-9) {
      st.ecstatic = true;
      ctx.note('進入【興致來了！】：本場戰鬥僅能施放戰技');
    }
    ctx.touch(self);
  };

  /** A6 / E6 team-wide buffs (applied as statuses; see the file comment). */
  const syncTeamAuras = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const e6 = eid(ctx, self) >= 6;
    for (const a of ctx.teamTargetsOf(self)) {
      if (!ctx.alive(a)) continue;
      const extra = Math.min(1, Math.max(0, (ctx.def(a).maxEnergy ?? 0) - 140) * 0.01);
      ctx.apply(a, { id: A6_BUFF, name: '王霸的競逐', kind: 'buff', stats: { ATK_P: 0.2 + extra, CD: 0.2 + extra } }, self);
      if (e6) ctx.apply(a, { id: E6_PEN, name: '摯友淬鍛之魂', kind: 'buff', stats: { RES_PEN: 0.2 } }, self);
    }
  };

  /** Remove every status this kit put on the team (Gilgamesh fell). */
  const clearTeamAuras = (ctx: Ctx, self: number): void => {
    for (const a of ctx.teamTargetsOf(self)) {
      ctx.removeStatus(a, A6_BUFF);
      ctx.removeStatus(a, E6_PEN);
    }
    for (const a of ctx.alliesOf(self)) if (a !== self) ctx.removeStatus(a, WANG_ACK_ALLY);
  };

  const clearAllyWang = (ctx: Ctx, self: number): void => {
    for (const a of ctx.alliesOf(self)) if (a !== self) ctx.removeStatus(a, WANG_ACK_ALLY);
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
      const name = char.skills.basic?.name;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), TOUGH.basic, { name }), 'basic', name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    // The data omits the cost; the wiki / gachabase list Skill Points +0 (does not consume SP).
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'skill');
      const e = eid(ctx, self);
      const name = char.skills.skill?.name ?? '王之財寶';
      const defPen = sv(char, 'skill', l, 4);
      // 王來承認: ignore params[4] of the target's DEF for 3 turns. Applied before the attack so
      // this cast itself benefits (and E1's +60% ATK applies to it as well).
      ctx.apply(self, {
        id: WANG_ACK,
        name: '王來承認',
        kind: 'buff',
        stats: { DEF_PEN: defPen, ...(e >= 1 ? { ATK_P: 0.6 } : {}) },
        turns: sv(char, 'skill', l, 5), // 3
      }, self);
      if (e >= 1) {
        // E1: the DEF ignore also applies to the other teammates while he holds 王來承認.
        // `manualTurns`: removed together with Gilgamesh's own status (see turnEnd/unitDown).
        for (const a of ctx.alliesOf(self)) {
          if (a === self || !ctx.alive(a)) continue;
          ctx.apply(a, { id: WANG_ACK_ALLY, name: '王來承認', kind: 'buff', stats: { DEF_PEN: defPen }, manualTurns: true }, self);
        }
        // E1: casting the Skill restores 40 fixed Energy (not affected by ERR).
        ctx.restoreEnergy(self, 40, '王之財寶');
      }
      // E2: the Skill's main-target multiplier +100% and adjacent-target multiplier +50%
      // (additive percentage points, like other 倍率提高 effects).
      const mainMult = sv(char, 'skill', l, 0) + (e >= 2 ? 1.0 : 0);
      const adjMult = sv(char, 'skill', l, 1) + (e >= 2 ? 0.5 : 0);
      const adj = adjacentFoes(ctx, self, t);
      ctx.attack(self, t, atkHit(el, 'skill', mainMult, TOUGH.skillMain, { name }), 'skill', name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', adjMult, TOUGH.skillAdj, { name: `${name}·相鄰` }), 'skill', `${name}·相鄰`);
      }
      // 施放戰技後，歸零自身【興致】.
      if (st.zeal !== 0) {
        st.zeal = 0;
        ctx.touch(self);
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
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      const e = eid(ctx, self);
      const name = char.skills.ult?.name ?? '天地乖離•開闢之星';
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) {
        st.ultCritDmg = 0;
        return;
      }
      // All enemies: params[0] (200%–500%) ATK Lightning, toughness 40 (wiki).
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), TOUGH.ultAll, { name }), 'ult', name);
      // params[2] (=10) extra hits: each on a random enemy for params[1] (50%–125%) ATK,
      // toughness 2 each (wiki). E6: bounce multiplier +80%.
      const bounces = Math.max(0, Math.round(sv(char, 'ult', l, 2)));
      const bounceMult = sv(char, 'ult', l, 1) + (e >= 6 ? 0.8 : 0);
      for (let i = 0; i < bounces; i++) {
        const target = randomFoe(ctx, self);
        if (target < 0) break;
        ctx.attack(self, target, atkHit(el, 'ult', bounceMult, TOUGH.ultBounce, { name: `${name}·彈射` }), 'ult', `${name}·彈射`);
      }
      // The E6 CRIT DMG bonus belongs to this Ultimate only.
      st.ultCritDmg = 0;
      ctx.touch(self);
    },
  };

  /** 150905 「本王允許你進攻」: joint follow-up attack when Gilgamesh and Saber are both alive and reach 8 combined attacks. */
  const jointFua: Ability = {
    id: 'jointFua',
    kind: 'fua',
    name: '「本王允許你進攻」',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const saber = ctx.alliesOf(self).find((a) => ctx.def(a).kit.id === 'char:1014' && ctx.alive(a));
      if (saber === undefined || !ctx.alive(self)) return;
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const st = stateOf(ctx, self);
      const tl = lv(ctx, self, 'talent');
      const row = JOINT_150905[Math.max(0, Math.min(JOINT_150905.length - 1, tl - 1))];
      st.inJointFua = true;
      try {
        ctx.attack(self, enemies, atkHit(el, 'fua', row[0], 20, { name: '「本王允許你進攻」·吉爾伽美什' }), 'fua', '「本王允許你進攻」');
        const aliveEnemies = ctx.enemiesOf(saber);
        if (aliveEnemies.length) {
          ctx.attack(saber, aliveEnemies, atkHit('Wind', 'fua', row[1], 20, { name: '「本王允許你進攻」·Saber' }), 'fua', '「本王允許你進攻」');
        }
      } finally {
        st.inJointFua = false;
      }
      gainZeal(ctx, self, row[2]);
      ctx.restoreEnergy(saber, row[3], '「本王允許你進攻」');
      // Saber's next Ultimate deals row[5]× (120%–240%) of original damage (`finalDmg = row[5] - 1`).
      ctx.apply(
        saber,
        {
          id: 'gilgamesh:jointSaberUlt',
          name: '「本王允許你進攻」',
          kind: 'buff',
          stats: { FINAL_DMG: row[5] - 1 },
          durationLabel: '下次終結技生效',
        },
        self,
      );
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '天之鎖',
    use: (ctx, self) => {
      // In-battle portion from the data's desc: entering battle deals 200% ATK Lightning to all
      // enemies and immediately grants 3 興致. The domain / 王來允許 stop-actions are out-of-combat.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·天之鎖：進入戰鬥後對敵方全體造成200%攻擊力的雷屬性傷害，並立即獲得3點【興致】');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): GilgameshState => ({
      zeal: 0,
      everZeal: 0,
      ecstatic: false,
      goldenLaw: 0,
      ultCritDmg: 0,
      lastUltCost: 0,
      tech: false,
      jointCount: 0,
      inJointFua: false,
    }),
    abilities: { basic, skill, ult, jointFua, technique },
    stats: (ctx, self) => {
      const st = stateOf(ctx, self);
      const out: Stats = {};
      // 每擁有1點【興致】使自身速度提高 params[3]% (10% per point, max 10 points).
      const spd = sv(char, 'talent', lv(ctx, self, 'talent'), 3) * st.zeal;
      if (spd !== 0) out.SPD_P = spd;
      // A4 英雄的孤傲: +25% CRIT DMG per 興致 point gained this battle, max 6 stacks (+150%).
      const cd = 0.25 * Math.min(6, st.everZeal);
      if (cd !== 0) out.CD = cd;
      // E4 唯我獨尊之王: Energy Regeneration Rate +20%.
      if (eid(ctx, self) >= 4) out.ERR = 0.2;
      return out;
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      if (hit.kind !== 'ult' && !hit.tags?.includes('ult')) return;
      // Talent 王來背負: Ultimate DMG +params[2]% while the status is held.
      if (ctx.status(self, WANG_BURDEN)) {
        mods.dmgBoost += sv(char, 'talent', lv(ctx, self, 'talent'), 2);
      }
      // E6 摯友淬鍛之魂: each 黃金律 consumed by this Ultimate grants +100% CRIT DMG.
      const st = stateOf(ctx, self);
      if (st.ultCritDmg !== 0) mods.critDmg += st.ultCritDmg;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return [];
      // Before 興致來了！ only the automatic Basic ATK is available; inside the state only Skill.
      const ability = stateOf(ctx, self).ecstatic ? 'skill' : 'basic';
      return enemies.map((t) => ({ ability, targets: [t] }));
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      return { ability: stateOf(ctx, self).ecstatic ? 'skill' : 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          syncTeamAuras(ctx, self);
          // E2 通曉萬物之智: 5 興致 when entering battle.
          if (eid(ctx, self) >= 2) gainZeal(ctx, self, 5);
          // Technique 天之鎖: damage first, then 3 興致 ("且...立即獲得3點").
          if (st.tech) {
            const enemies = ctx.enemiesOf(self);
            if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 2.0, 0, { name: '天之鎖' }), 'technique', '天之鎖');
            gainZeal(ctx, self, 3);
          }
          return;
        }
        case 'waveStart': {
          syncTeamAuras(ctx, self);
          if (!ctx.status(self, WANG_ACK)) clearAllyWang(ctx, self);
          return;
        }
        case 'memospriteSummon': {
          syncTeamAuras(ctx, self);
          return;
        }
        case 'abilityStart': {
          // Remember the Energy cost of the ultimate being cast (for A2's 30% restore), including
          // kits with a partial-cost ultimate (`energyCost`).
          if (event.kind === 'ult') {
            const ability = ctx.def(event.unit).kit.abilities[event.ability];
            st.lastUltCost = ability?.energyCost ?? ctx.def(event.unit).maxEnergy ?? 0;
          }
          return;
        }
        case 'turnStart': {
          if (!ctx.alive(self)) return;
          // Keep E1's shared 王來承認 in sync if Gilgamesh no longer holds his own.
          if (!ctx.status(self, WANG_ACK)) clearAllyWang(ctx, self);
          return;
        }
        case 'turnEnd': {
          if (event.unit !== self) return;
          // Statuses tick after this event: remaining <= 1 means 王來承認 expires at this turn end.
          const wang = ctx.status(self, WANG_ACK);
          if (!wang || wang.remaining === undefined || wang.remaining <= 1) clearAllyWang(ctx, self);
          return;
        }
        case 'ult': {
          if (!ctx.alive(self)) return;
          if (event.unit === self) {
            // A2 史詩的源頭: own Ultimate grants 2 興致 (E2: 5 more).
            gainZeal(ctx, self, 2 + (eid(ctx, self) >= 2 ? 5 : 0));
            // E6: consume all 黃金律; each grants +100% CRIT DMG to this Ultimate's damage.
            if (eid(ctx, self) >= 6) {
              st.ultCritDmg = st.goldenLaw * 1.0;
              if (st.goldenLaw > 0) ctx.note(`消耗 ${st.goldenLaw} 點【黃金律】：本次終結技暴擊傷害 +${st.goldenLaw * 100}%`);
              st.goldenLaw = 0;
              ctx.touch(self);
            }
            st.lastUltCost = 0;
            return;
          }
          if (ctx.def(event.unit).side !== 'ally') return;
          // An ally's Ultimate is an action of another ally target: +1 興致, plus A2's +2 = +3.
          gainZeal(ctx, self, 3);
          // Talent: 王來背負 — Ultimate DMG +params[2]% for 3 turns.
          ctx.apply(self, { id: WANG_BURDEN, name: '王來背負', kind: 'buff', turns: sv(char, 'talent', lv(ctx, self, 'talent'), 0) }, self);
          // A2: fixed Energy equal to 30% of the Ultimate's Energy cost.
          const cost = st.lastUltCost > 0 ? st.lastUltCost : (ctx.def(event.unit).maxEnergy ?? 0);
          st.lastUltCost = 0;
          if (cost > 0) ctx.restoreEnergy(self, cost * 0.3, '史詩的源頭');
          // E6: 黃金律 +1, max 3.
          if (eid(ctx, self) >= 6) {
            st.goldenLaw = Math.min(3, st.goldenLaw + 1);
            ctx.touch(self);
          }
          return;
        }
        case 'afterAction': {
          if (!ctx.alive(self) || event.unit === self) return;
          const d = ctx.def(event.unit);
          // Other ally targets taking a turn action (Basic / Skill / summon action). Countdown
          // markers are not targets; Ultimates never reach `afterAction` (handled in `ult`).
          if (d.side !== 'ally' || d.countdown) return;
          gainZeal(ctx, self, 1);
          return;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || st.inJointFua || event.kind === 'technique') return;
          const saber = ctx.alliesOf(self).find((a) => ctx.def(a).kit.id === 'char:1014' && ctx.alive(a));
          if (saber === undefined) return;
          if (event.unit === self || event.unit === saber) {
            st.jointCount = (st.jointCount ?? 0) + 1;
            ctx.touch(self);
          }
          const tl = lv(ctx, self, 'talent');
          const need = JOINT_150905[Math.max(0, Math.min(JOINT_150905.length - 1, tl - 1))][4];
          if ((st.jointCount ?? 0) >= need) {
            st.jointCount = 0;
            ctx.touch(self);
            ctx.queueFua(self, 'jointFua');
          }
          return;
        }
        case 'unitDown': {
          if (event.unit !== self) return;
          clearTeamAuras(ctx, self);
          return;
        }
        default:
          return;
      }
    },
  };
}
