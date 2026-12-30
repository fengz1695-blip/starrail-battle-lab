import { isAttack, type Ability, type Ctx, type Kit, type Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

/** Status ids owned by this kit. */
const ORACLE = 'tribbie:oracle';
const ZONE = 'tribbie:zone';
const VULN = 'tribbie:vuln';
const A2_BUFF = 'tribbie:a2';
/** Log names of the Zone's hit and E1's true-damage follow-up. */
const ZONE_ADD_NAME = '結界·附加傷害';
const E1_TRUE_NAME = '結界·真實傷害';
/** The Skill's 【神啟】 lasts 3 turns; both 【神啟】 and 結界 tick down at Tribbie's turn starts. */
const ORACLE_TURNS = 3;

interface TribbieState {
  /** Remaining Tribbie turns of 【神啟】 (ticks down at the start of her turns; 0 = inactive). */
  oracleTurns: number;
  /** Remaining Tribbie turns of 結界 (ticks down at the start of her turns; 0 = inactive). */
  zoneTurns: number;
  /** A4: flat Max HP granted by the Zone's 9%-of-team-Max-HP bonus (returned as HP_F). */
  a4Flat: number;
  /** Talent: ally indices that already triggered the follow-up since Tribbie's last Ultimate. */
  triggered: Record<string, boolean>;
  /** E1: damage accumulated per attacker during the attack currently resolving. */
  attackDmg: Record<string, number>;
}

/**
 * 緹寶 Tribbie (1403) — Harmony / Quantum.
 *
 * Max-HP-scaling support: the Skill grants 【神啟】 (all allies' All-Type RES PEN +12–30%, E4 adds
 * 18% DEF ignore); the Ultimate opens a 2-turn Zone (enemies take +15–37.5% DMG, and after every
 * ally attack each enemy target hit produces one instance of Quantum Additional DMG equal to
 * 6–15% of Tribbie's Max HP, focused on the attacked enemy with the highest current HP);
 * other allies' Ultimates trigger Tribbie's all-enemy follow-up attack (once per ally, reset by
 * her own Ultimate), which stacks A2's +72% DMG per stack up to 3; A4 raises her Max HP by 9% of
 * the team's Max HP total; A6 restores Energy at battle start and per enemy hit by other allies.
 *
 * Documented approximations / engine conventions:
 *  - The Zone's Additional DMG uses `kind: 'additional'`: like any attack it can CRIT and benefits
 *    from both DMG zones. E1's True DMG additionally sets `trueDamage`, which bypasses every damage
 *    zone (see engine `hit()`).
 *  - The Zone's target selection is re-evaluated for every instance using the current HP of the
 *    attacked targets; ties pick the first target in the attack's target order, and instances
 *    whose attack killed every hit target are skipped. Whether the game snapshots the target once
 *    per attack is not documented.
 *  - E1's "本次攻擊總傷害值" is the sum of the attacker's `afterHit` damage events of attack kinds
 *    during the attack (uncapped by remaining HP); Additional DMG instances are not counted.
 *  - A4's flat Max HP is recomputed on Zone open, Tribbie's turn start, ally `beforeAttack`,
 *    `statusApplied` on an ally, `waveStart` and ally `unitDown`; it can stay stale until the next
 *    such event if an ally's Max HP changes otherwise (e.g. a buff expires at an ally's turn end).
 *  - A2 is applied after the follow-up's own damage (so the follow-up that grants it does not
 *    benefit), before the Zone's Additional DMG triggered by that follow-up.
 *  - A6's 30 battle-start Energy uses `restoreEnergy` (fixed, like Sunday's A4) while the 1.5
 *    Energy per target hit uses `gainEnergy` (ERR-scaled, like Robin's talent); the data does not
 *    state the ERR interaction.
 *  - The follow-up hits whatever enemies are on the field when it resolves (including reserves
 *    that entered mid-wave via `enemyEnter`); the engine deploys the next wave only after the
 *    current action completes, so a follow-up queued by an attack that wipes the last enemy of a
 *    wave cannot hit the next wave.
 *  - Technique: the data entry is the generic 攻擊 placeholder; the wiki's 開心你就拍拍手 grants
 *    【神啟】 for 3 turns on entering battle (implemented with the same ally status as the Skill).
 */
export function tribbieKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Quantum' = 'Quantum';

  // E3 盛滿晨曦的寶藏: Ultimate +2, Basic +1. E5 開啟奇跡的時鐘: Skill +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TribbieState => modState<TribbieState>(ctx, self, id);

  /** Sync `remaining` on kit-managed (`manualTurns`) statuses without letting the engine tick them. */
  const setManualRemaining = (ctx: Ctx, target: number, statusId: string, remaining: number): void => {
    const s = ctx.status(target, statusId);
    if (s && s.remaining !== remaining) {
      s.remaining = remaining;
      ctx.touch(target);
    }
  };

  /** Remove 【神啟】 from every unit (expiry or Tribbie down). */
  const removeOracle = (ctx: Ctx, self: number): void => {
    stateOf(ctx, self).oracleTurns = 0;
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, ORACLE);
  };

  /**
   * 神啟 (Numinosity): while Tribbie holds it, all allies' All-Type RES PEN +params[0]%
   * (Lv 10: 24%; E4 adds DEF ignore 18%). Duration is counted in Tribbie's turns, so the status
   * on each ally is `manualTurns` and its `remaining` mirrors `oracleTurns`.
   */
  const setOracle = (ctx: Ctx, self: number, turns: number): void => {
    const st = stateOf(ctx, self);
    const l = lv(ctx, self, 'skill');
    const stats: Stats = { RES_PEN: sv(char, 'skill', l, 0) };
    // E4 心意相契的安寧: during 【神啟】, all allies ignore 18% of the target's DEF.
    if (eid(ctx, self) >= 4) stats.DEF_PEN = 0.18;
    st.oracleTurns = turns;
    for (const ally of ctx.teamTargetsOf(self)) {
      ctx.apply(ally, { id: ORACLE, name: '神啟', kind: 'buff', stats: { ...stats }, turns, manualTurns: true }, self);
    }
    ctx.note(`緹寶獲得【神啟】（${turns} 回合）：我方全體全屬性抗性穿透 +${((stats.RES_PEN ?? 0) * 100).toFixed(0)}%`);
  };

  /** Apply the Zone's vulnerability debuff to `target` for the Zone's remaining duration. */
  const applyVuln = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    if (st.zoneTurns <= 0 || !ctx.alive(target) || !ctx.isEnemy(target)) return;
    const l = lv(ctx, self, 'ult');
    ctx.apply(
      target,
      { id: VULN, name: '結界·易傷', kind: 'debuff', stats: { VULN: sv(char, 'ult', l, 1) }, turns: st.zoneTurns, manualTurns: true, unique: true },
      self,
    );
  };

  /**
   * A4 長翅膀的玻璃球！: while the Zone lasts, Tribbie's Max HP increases by 9% of the sum of all
   * ally characters' Max HP. The bonus is an absolute amount, applied as HP_F; the team sum uses
   * the allies' current Max HP and Tribbie's Max HP without this bonus (stats minus `a4Flat`).
   */
  const refreshA4 = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.zoneTurns <= 0 || !ctx.alive(self)) {
      if (st.a4Flat !== 0) {
        st.a4Flat = 0;
        ctx.touch(self);
      }
      return;
    }
    let sum = Math.max(0, (ctx.stats(self).HP ?? 0) - st.a4Flat);
    for (const a of ctx.teamTargetsOf(self)) if (a !== self) sum += ctx.stats(a).HP ?? 0;
    const next = 0.09 * sum;
    if (Math.abs(next - st.a4Flat) > 1e-6) {
      st.a4Flat = next;
      ctx.touch(self);
    }
  };

  const syncZoneRemaining = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    for (let i = 0; i < ctx.count(); i++) {
      setManualRemaining(ctx, i, ZONE, st.zoneTurns);
      setManualRemaining(ctx, i, VULN, st.zoneTurns);
    }
  };

  /** Close the Zone: remove every Zone status and drop A4's Max HP bonus. */
  const closeZone = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const wasOpen = st.zoneTurns > 0;
    st.zoneTurns = 0;
    st.a4Flat = 0;
    for (let i = 0; i < ctx.count(); i++) {
      ctx.removeStatus(i, ZONE);
      ctx.removeStatus(i, VULN);
    }
    ctx.touch(self);
    if (wasOpen) ctx.note('緹寶的結界解除');
  };

  /** Open / refresh the Ultimate's Zone for `turns` of Tribbie's turns. */
  const openZone = (ctx: Ctx, self: number, turns: number): void => {
    const st = stateOf(ctx, self);
    st.zoneTurns = turns;
    ctx.apply(self, { id: ZONE, name: '結界', kind: 'buff', turns, manualTurns: true, durationLabel: '結界期間' }, self);
    for (const e of ctx.enemiesOf(self)) applyVuln(ctx, self, e);
    refreshA4(ctx, self);
    syncZoneRemaining(ctx, self);
    ctx.note(`緹寶開啟結界（${turns} 回合）`);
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
      const l = lv(ctx, self, 'basic');
      const toughness = char.skills.basic?.toughness ?? 10;
      // 對相鄰目標的削韌為主要目標的一半（Wiki：主目標 10、相鄰 5）。
      const adjToughness = toughness / 2;
      const adj = adjacentFoes(ctx, self, t);
      ctx.attack(
        self,
        t,
        { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', l, 0) }, toughness, name: char.skills.basic?.name },
        'basic',
        char.skills.basic?.name,
      );
      for (const a of adj) {
        if (!ctx.alive(a)) continue;
        ctx.attack(
          self,
          a,
          { element: el, kind: 'basic', scaling: { HP: sv(char, 'basic', l, 1) }, toughness: adjToughness, name: char.skills.basic?.name },
          'basic',
          char.skills.basic?.name,
        );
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
      // 禮物都去哪裡了: gain 【神啟】 for params[1] (3) turns; duration ticks down at her turn starts.
      const l = lv(ctx, self, 'skill');
      const turns = Math.max(1, Math.round(sv(char, 'skill', l, 1)));
      setOracle(ctx, self, turns);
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
      // 猜猜這裡住了誰: the Zone opens before the hit (its VULN applies to this Ultimate's own
      // damage, and its own attack triggers the Zone's Additional DMG).
      openZone(ctx, self, Math.max(1, Math.round(sv(char, 'ult', l, 3))));
      if (enemies.length === 0) return;
      ctx.attack(
        self,
        enemies,
        { element: el, kind: 'ult', scaling: { HP: sv(char, 'ult', l, 0) }, toughness: char.skills.ult?.toughness ?? 20, name: char.skills.ult?.name },
        'ult',
        char.skills.ult?.name,
      );
    },
  };

  /** 天賦 好忙好忙的緹寶: follow-up attack on all enemies (params[0]% Max HP, toughness 5). */
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: char.skills.talent?.name,
    energy: char.skills.talent?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      // Retarget at resolution: if the original targets were defeated, hit whatever enemies are
      // on the field now (including reserves that entered after the trigger).
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'talent');
      ctx.attack(
        self,
        enemies,
        {
          element: el,
          kind: 'fua',
          scaling: { HP: sv(char, 'talent', l, 0) },
          toughness: char.skills.talent?.toughness ?? 5,
          // E6 星月滿天的明日: the Talent follow-up's DMG +729%.
          ...(eid(ctx, self) >= 6 ? { dmgBoost: 7.29 } : {}),
          name: char.skills.talent?.name,
        },
        'fua',
        char.skills.talent?.name,
      );
      // A2 城牆外的羊羔兒…: after launching the Talent follow-up, Tribbie's DMG dealt +72% per
      // stack (max 3 stacks, 3 turns).
      ctx.apply(self, { id: A2_BUFF, name: '城牆外的羊羔兒…', kind: 'buff', stats: { DMG_P: 0.72 }, maxStacks: 3, turns: 3 }, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    // Wiki zh-TW name; the data's technique entry is the generic zh-CN 「攻击」 placeholder.
    name: '開心你就拍拍手',
    use: (ctx, self) => {
      // Wiki: after using the Technique, entering battle grants 【神啟】 for 3 turns.
      setOracle(ctx, self, ORACLE_TURNS);
      ctx.note('秘技：進入戰鬥時獲得【神啟】（3 回合）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): TribbieState => ({ oracleTurns: 0, zoneTurns: 0, a4Flat: 0, triggered: {}, attackDmg: {} }),
    abilities: { basic, skill, ult, fua, technique },
    stats: (ctx, self) => {
      const st = stateOf(ctx, self);
      // A4's flat Max HP bonus (see `refreshA4`); HP_F is additive Max HP, not scaled by HP_P.
      return st.zoneTurns > 0 && st.a4Flat > 0 ? { HP_F: st.a4Flat } : undefined;
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (enemies.length > 0 && ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return enemies.length ? [{ ability: 'ult', targets: enemies }] : [];
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      if (stateOf(ctx, self).oracleTurns <= 0 && ctx.st.sp >= 1) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // A6 岔路旁的小石子？: at battle start Tribbie restores 30 Energy.
          if (ctx.alive(self)) ctx.restoreEnergy(self, 30, '岔路旁的小石子？');
          break;
        }
        case 'memospriteSummon': {
          if (!ctx.alive(self)) break;
          // Memosprites summoned while 【神啟】 is up also receive it (and count toward A4's HP sum).
          if (st.oracleTurns > 0) {
            const l = lv(ctx, self, 'skill');
            const stats: Stats = { RES_PEN: sv(char, 'skill', l, 0) };
            if (eid(ctx, self) >= 4) stats.DEF_PEN = 0.18;
            ctx.apply(event.unit, { id: ORACLE, name: '神啟', kind: 'buff', stats, turns: st.oracleTurns, manualTurns: true }, self);
          }
          if (st.zoneTurns > 0) refreshA4(ctx, self);
          break;
        }
        case 'turnStart': {
          if (event.extra || event.unit !== self || !ctx.alive(self)) break;
          // 【神啟】: "自身每回合開始時持續回合數減 1".
          if (st.oracleTurns > 0) {
            st.oracleTurns -= 1;
            if (st.oracleTurns <= 0) removeOracle(ctx, self);
            else for (let i = 0; i < ctx.count(); i++) setManualRemaining(ctx, i, ORACLE, st.oracleTurns);
          }
          // 結界: "自身每回合開始時結界持續回合數減 1".
          if (st.zoneTurns > 0) {
            st.zoneTurns -= 1;
            if (st.zoneTurns <= 0) closeZone(ctx, self);
            else {
              syncZoneRemaining(ctx, self);
              refreshA4(ctx, self);
            }
          }
          break;
        }
        case 'ult': {
          if (!ctx.alive(self)) break;
          if (event.unit === self) {
            // 天賦: "緹寶施放終結技時重置我方其他角色可觸發次數".
            st.triggered = {};
            ctx.touch(self);
            // E6 星月滿天的明日: after her Ultimate, launch the Talent follow-up on all enemies.
            if (eid(ctx, self) >= 6) ctx.queueFua(self, 'fua');
          } else if (ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).summon) {
            // 天賦: another ally character cast their Ultimate → one follow-up per ally until
            // Tribbie's next Ultimate.
            const key = String(event.unit);
            if (!st.triggered[key]) {
              st.triggered[key] = true;
              ctx.touch(self);
              ctx.queueFua(self, 'fua');
            }
          }
          break;
        }
        case 'beforeAttack': {
          // Keep A4 fresh before ally attacks (it feeds the Zone's Max-HP-scaling damage).
          if (st.zoneTurns > 0 && ctx.alive(self) && ctx.def(event.unit).side === 'ally') refreshA4(ctx, self);
          break;
        }
        case 'afterHit': {
          // E1: accumulate the attack's total damage per attacker. Only attack kinds count:
          // Additional DMG (the Zone's hit, E1's True DMG), DoT and Break DMG are excluded.
          if (ctx.def(event.source).side === 'ally' && isAttack(event.kind)) {
            const key = String(event.source);
            st.attackDmg[key] = (st.attackDmg[key] ?? 0) + event.damage;
          }
          break;
        }
        case 'afterAttack': {
          const key = String(event.unit);
          const total = st.attackDmg[key] ?? 0;
          delete st.attackDmg[key];
          if (!ctx.alive(self) || ctx.def(event.unit).side !== 'ally' || event.kind === 'technique') break;
          // Every enemy target of the attack counts as attacked, even if the attack killed it.
          const hitTargets = event.targets.filter((t) => ctx.isEnemy(t));
          if (hitTargets.length === 0) break;
          // A6: after another ally target attacks, Tribbie restores 1.5 Energy per target hit.
          if (event.unit !== self) ctx.gainEnergy(self, 1.5 * hitTargets.length, '岔路旁的小石子？');
          if (st.zoneTurns <= 0) break;
          // 結界: "每有1名目標受到攻擊，會對被攻擊目標中現有生命值最高的目標造成1次等同於緹寶
          // params[2]%生命上限的量子屬性附加傷害". Each enemy target hit queues one instance (E2:
          // 120% DMG and one extra instance) aimed at the hit target with the highest current HP.
          const l = lv(ctx, self, 'ult');
          const e2 = eid(ctx, self) >= 2;
          const mult = sv(char, 'ult', l, 2) * (e2 ? 1.2 : 1);
          const instances = hitTargets.length * (e2 ? 2 : 1);
          const receivers: number[] = [];
          for (let n = 0; n < instances; n++) {
            let best = -1;
            for (const t of hitTargets) {
              if (!ctx.alive(t)) continue;
              if (best < 0 || ctx.unit(t).hp > ctx.unit(best).hp) best = t;
            }
            if (best < 0) break;
            ctx.hit(self, best, { element: el, kind: 'additional', scaling: { HP: mult }, name: ZONE_ADD_NAME });
            if (!receivers.includes(best)) receivers.push(best);
          }
          // E1 拾起砂糖的祭典: the target(s) that received the Zone's Additional DMG take True DMG
          // equal to 24% of this attack's total DMG.
          if (eid(ctx, self) >= 1 && total > 0) {
            for (const r of receivers) {
              if (!ctx.alive(r)) continue;
              ctx.hit(self, r, { element: el, kind: 'additional', baseOverride: total * 0.24, trueDamage: true, name: E1_TRUE_NAME });
            }
          }
          break;
        }
        case 'waveStart': {
          if (st.zoneTurns > 0 && ctx.alive(self)) {
            for (const e of ctx.enemiesOf(self)) applyVuln(ctx, self, e);
            refreshA4(ctx, self);
          }
          break;
        }
        case 'enemyEnter': {
          // Reserves entering an active Zone receive its vulnerability debuff too.
          if (st.zoneTurns > 0 && ctx.alive(self)) applyVuln(ctx, self, event.unit);
          break;
        }
        case 'phaseChange': {
          // Multi-phase bosses clear their statuses on phase change: re-apply the Zone debuff.
          if (st.zoneTurns > 0 && ctx.alive(self)) applyVuln(ctx, self, event.unit);
          break;
        }
        case 'statusApplied': {
          if (st.zoneTurns > 0 && ctx.alive(self) && ctx.def(event.target).side === 'ally' && !ctx.def(event.target).summon) {
            refreshA4(ctx, self);
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            removeOracle(ctx, self);
            closeZone(ctx, self);
            st.triggered = {};
            st.attackDmg = {};
          } else if (st.zoneTurns > 0 && ctx.alive(self) && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).summon) {
            // A fallen ally leaves the team Max HP total.
            refreshA4(ctx, self);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}
