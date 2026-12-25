import type { Ability, Ctx, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 刻律德菈 Cerydra (1412) — Harmony / Wind.
 *
 * Core loop (official skill data + community wiki):
 *  - Skill 升變，士皆可帥 gives one designated ally 【軍功】 and Cerydra 1 Charge (cap 8). At 6
 *    Charge the holder's 軍功 upgrades to 【爵位】 and their control debuffs are cleansed.
 *  - A 爵位 holder still counts as holding 軍功. While in 爵位 they get +Skill-DMG CRIT DMG and
 *    All-Type RES PEN, and casting a Skill on enemy targets triggers 奇襲 (Coup de Main).
 *  - 奇襲: the Skill about to be cast is copied and resolved first, then the original Skill
 *    resolves (the copy costs no SP and produces no extra energy); 奇襲 does not re-trigger
 *    itself; no Charge can be gained during it. After 奇襲 ends, 6 Charge is spent and 爵位
 *    reverts to 軍功.
 *  - Talent 榮光屬於凱撒: the 軍功 holder gains flat ATK equal to 18%–27% of Cerydra's ATK,
 *    Basic/Skill casts by them give Cerydra 1 Charge (not during 奇襲), and after they attack
 *    Cerydra deals one Wind Additional DMG instance (30%–75% of her ATK, max 20 triggers,
 *    reset whenever Cerydra casts her Ultimate). 軍功 only applies to the newest target;
 *    changing target resets Charge to 0.
 *  - Ultimate 世事如棋，四步堪殺: +2 Charge, 144%–288% ATK Wind AoE, and if nobody holds 軍功 it
 *    is granted to the first ally in the current team order.
 *  - A2 來者: ATK above 2000 gives +18% CRIT DMG per 100 ATK, up to +360%.
 *  - A4 見者: CRIT Rate +100%; once per battle, a 軍功 holder's Ultimate grants 1 Charge while
 *    Cerydra is below the Charge cap.
 *  - A6 征服者: casting the Skill gives Cerydra and the 軍功 holder +20 flat SPD for 3 turns; the
 *    holder's Basic or Skill restores 5 Energy to Cerydra.
 *  - Technique 先手: at battle start Cerydra auto-casts her Skill on the designated ally
 *    (no SP cost). The target is chosen externally in game; here it defaults to the first
 *    ally other than Cerydra (or Cerydra herself in a solo team) — see note below.
 *
 * Approximations (also listed in the final report):
 *  - The Skill-only stat riders (爵位 +Skill DMG CRIT DMG and E1's extra Skill DEF ignore) are
 *    modelled by a transient status applied in `beforeHit` and removed in `afterHit` for
 *    Skill-kind hits by the holder. The engine has no per-ally `modifyHit` hook from another
 *    unit's module, so a held status is the available mechanism; it only lives for the single
 *    damage instance.
 *  - A2 counts complete 100-ATK steps above 2000 with `Math.floor` (partial hundreds ignored).
 *  - The technique's auto-Skill does not consume SP, and is treated as a Skill cast for the
 *    Skill's own effects (Charge, E1 energy, A6 SPD); no ability energy is granted for it.
 *  - The technique target defaults to the first non-Cerydra ally (in game the player transfers
 *    【軍功】 by switching the active character before battle).
 *  - The 奇襲 copy calls the holder's Skill `use` directly (no SP/energy), and triggers the
 *    talent's additional damage for both the copy and the original Skill attack.
 *  - If the 軍功 holder dies, the status is removed and Charge is kept; the next designation is
 *    treated as fresh (no reset). Only switching from a living holder to a different ally resets
 *    Charge, matching "目標改變時".
 *  - E2/E6's "while an ally holds 軍功" self-buffs require the holder to be a living ally other
 *    than Cerydra ("隊友").
 */
interface CerydraState {
  /** 充能 0–8 (Skill params[2]). */
  charge: number;
  /** Current 軍功 / 爵位 holder (ally index), -1 when none. */
  holder: number;
  /** The holder is currently in 爵位 (upgraded from 軍功). */
  isDuke: boolean;
  /** Talent additional-damage triggers since the last Ultimate (max params[3] = 20). */
  talentCount: number;
  /** A4 見者 once-per-battle Charge trigger used. */
  a4Used: boolean;
  /** Technique used: auto-cast Skill at battle start. */
  tech: boolean;
  /** 奇襲 phase: 0 idle, 1 resolving the copied Skill, 2 original Skill pending. */
  surprise: 0 | 1 | 2;
  /** turnSeq of the holder's Skill action that triggered 奇襲 (that action grants no Charge). */
  suppressTurn: number;
  /** Cerydra's ATK snapshot behind the holder's current ATK_C buff. */
  buffedAtk: number;
  /** Re-entrancy guard for refreshing the holder's statuses. */
  syncing: boolean;
}

const MERIT_ID = 'cerydra:merit';
const NOBLE_ID = 'cerydra:noble';
/** Transient 爵位 Skill-only stat rider (Skill CRIT DMG, E1 Skill DEF ignore). */
const NOBLE_SKILL_ID = 'cerydra:noble-skill';
const A6_ID = 'cerydra:a6';

export function cerydraKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Wind' = 'Wind';
  // E3 燃盡舊日律法: Skill +2, Basic +1. E5 幫助與加害，全數奉還: Ultimate +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): CerydraState => modState<CerydraState>(ctx, self, id);

  const maxCharge = (ctx: Ctx, self: number): number => sv(char, 'skill', lv(ctx, self, 'skill'), 2);
  const upgradeAt = (ctx: Ctx, self: number): number => sv(char, 'skill', lv(ctx, self, 'skill'), 3);

  /** True when `target` is alive and currently carries either 軍功 or 爵位. */
  const holdsMerit = (ctx: Ctx, target: number): boolean =>
    target >= 0 && ctx.alive(target) && (ctx.status(target, MERIT_ID) !== undefined || ctx.status(target, NOBLE_ID) !== undefined);

  /** True when a living ally *other than Cerydra* holds 軍功 / 爵位 (for E2 / E6 "隊友"). */
  const allyHoldsMerit = (ctx: Ctx, self: number, target: number): boolean =>
    target >= 0 && target !== self && holdsMerit(ctx, target);

  /**
   * Status spec for the holder. ATK_C is a flat ATK increase equal to Cerydra's ATK × talent
   * params[1] (same zone convention as Tingyun's 賜福 / Robin's 協奏), snapshotted in
   * `state.buffedAtk` and refreshed whenever Cerydra's ATK changes.
   */
  const holderSpec = (ctx: Ctx, self: number, isDuke: boolean): { id: string; name: string; kind: 'buff'; stats: Stats; durationLabel: string } => {
    const stats: Stats = { ATK_C: stateOf(ctx, self).buffedAtk };
    if (eid(ctx, self) >= 1) stats.DEF_PEN = 0.16; // E1: holder ignores 16% DEF when dealing DMG.
    if (eid(ctx, self) >= 2) stats.DMG_P = 0.4; // E2: holder deals +40% DMG.
    if (eid(ctx, self) >= 6) stats.RES_PEN = 0.2; // E6: holder gains +20% All-Type RES PEN (also while 爵位).
    if (isDuke) {
      stats.RES_PEN = (stats.RES_PEN ?? 0) + sv(char, 'skill', lv(ctx, self, 'skill'), 4); // 爵位: +8%–11% RES PEN.
      return { id: NOBLE_ID, name: '爵位', kind: 'buff', stats, durationLabel: '直至奇襲結束' };
    }
    return { id: MERIT_ID, name: '軍功', kind: 'buff', stats, durationLabel: '僅對最新目標生效' };
  };

  /**
   * Cerydra's ATK used for the talent buff. When Cerydra herself is the holder, subtract the
   * ATK_C contributed by her own 軍功 / 爵位 status so the snapshot does not feed on itself.
   */
  const cerydraBuffAtk = (ctx: Ctx, self: number): number => {
    let atk = ctx.stats(self).ATK ?? 0;
    const st = stateOf(ctx, self);
    if (st.holder === self) {
      const own = ctx.status(self, MERIT_ID) ?? ctx.status(self, NOBLE_ID);
      atk -= own?.stats?.ATK_C ?? 0;
    }
    return atk;
  };

  /** Snapshot Cerydra's current ATK into the talent ATK-buff value. */
  const captureAtk = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.buffedAtk = cerydraBuffAtk(ctx, self) * sv(char, 'talent', lv(ctx, self, 'talent'), 1);
  };

  /** Apply (or refresh) the holder's 軍功 / 爵位 status, removing the other tier first. */
  const applyHolderStatus = (ctx: Ctx, self: number, holder: number, isDuke: boolean): void => {
    if (holder < 0 || !ctx.alive(holder)) return;
    ctx.removeStatus(holder, isDuke ? MERIT_ID : NOBLE_ID);
    ctx.apply(holder, holderSpec(ctx, self, isDuke), self);
  };

  /** Upgrade 軍功 → 爵位 and cleanse control debuffs once Charge reaches the threshold. */
  const checkUpgrade = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.isDuke || st.holder < 0 || !ctx.alive(st.holder)) return;
    if (ctx.status(st.holder, MERIT_ID) === undefined) return;
    if (st.charge < upgradeAt(ctx, self)) return;
    st.isDuke = true;
    applyHolderStatus(ctx, self, st.holder, true);
    // 爵位 upgrade dispels all Crowd Control debuffs on the holder.
    for (const s of [...ctx.unit(st.holder).statuses]) {
      if (s.kind === 'control' || s.control !== undefined) ctx.removeStatus(st.holder, s.id);
    }
    ctx.note(`${ctx.def(st.holder).name} 的【軍功】升級為【爵位】，並解除控制類負面狀態`);
  };

  /** Gain `n` Charge (capped at params[2]); reaching params[3] upgrades the holder to 爵位. */
  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    st.charge = Math.min(maxCharge(ctx, self), Math.max(0, st.charge + n));
    ctx.touch(self);
    checkUpgrade(ctx, self);
  };

  /**
   * Make `target` the newest 軍功 holder (only the latest target is affected). A change from a
   * living previous holder resets Charge to 0 (talent). Re-designating the same holder keeps
   * their current tier and just refreshes the ATK snapshot.
   */
  const designate = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    if (st.holder === target && ctx.alive(target)) {
      captureAtk(ctx, self);
      applyHolderStatus(ctx, self, target, st.isDuke);
      return;
    }
    if (st.holder >= 0) {
      ctx.removeStatus(st.holder, MERIT_ID);
      ctx.removeStatus(st.holder, NOBLE_ID);
      ctx.removeStatus(st.holder, NOBLE_SKILL_ID);
      if (st.holder !== target) st.charge = 0; // Talent: changing target resets Charge to 0.
    }
    st.holder = target;
    st.isDuke = false;
    captureAtk(ctx, self);
    applyHolderStatus(ctx, self, target, false);
  };

  /** Shared effect of Cerydra casting her Skill on `target` (manual cast and technique auto-cast). */
  const skillOn = (ctx: Ctx, self: number, target: number): void => {
    if (target < 0 || !ctx.alive(target)) return;
    const l = lv(ctx, self, 'skill');
    designate(ctx, self, target);
    addCharge(ctx, self, sv(char, 'skill', l, 1)); // +1 Charge.
    if (eid(ctx, self) >= 1) ctx.restoreEnergy(target, 2, '星魂1·奪走一切王冠'); // E1: +2 Energy to the Skill target.
    // A6 征服者: Cerydra and the 軍功 holder gain +20 flat SPD for 3 turns.
    const a6 = { id: A6_ID, name: '行跡·征服者', kind: 'buff' as const, stats: { SPD_C: 20 } as Stats, turns: 3 };
    ctx.apply(self, a6, self);
    const st = stateOf(ctx, self);
    if (st.holder >= 0 && st.holder !== self && ctx.alive(st.holder) && holdsMerit(ctx, st.holder)) {
      ctx.apply(st.holder, a6, self);
    }
  };

  /** Finish 奇襲: clear the copied-attack state, spend 6 Charge and revert 爵位 → 軍功. */
  const finishSurprise = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.surprise = 0;
    st.suppressTurn = ctx.st.turnSeq; // The Skill that triggered 奇襲 grants no Charge (during 奇襲).
    if (st.isDuke && st.holder >= 0) {
      st.isDuke = false;
      st.charge = Math.max(0, st.charge - upgradeAt(ctx, self));
      captureAtk(ctx, self);
      applyHolderStatus(ctx, self, st.holder, false);
    }
    ctx.touch(self);
  };

  /** Keep the holder's ATK_C buff in sync with Cerydra's current ATK. */
  const syncHolderBuff = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.syncing || st.holder < 0 || !ctx.alive(st.holder)) return;
    if (!holdsMerit(ctx, st.holder)) return;
    const next = cerydraBuffAtk(ctx, self) * sv(char, 'talent', lv(ctx, self, 'talent'), 1);
    if (Math.abs(next - st.buffedAtk) < 1e-6) return;
    st.buffedAtk = next;
    st.syncing = true;
    try {
      applyHolderStatus(ctx, self, st.holder, st.isDuke);
    } finally {
      st.syncing = false;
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
      ctx.attack(
        self,
        t,
        { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10 },
        'basic',
        char.skills.basic?.name,
      );
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      // Skill targets an ally; the Skill itself deals no damage and has no toughness value in the data.
      const target = targets[0] ?? self;
      skillOn(ctx, self, target);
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
      // The talent's 20-trigger counter resets whenever Cerydra casts her Ultimate.
      st.talentCount = 0;
      addCharge(ctx, self, sv(char, 'ult', l, 1)); // +2 Charge.
      // E4 重塑天地人間: Ultimate DMG multiplier +240%.
      const mult = sv(char, 'ult', l, 0) + (eid(ctx, self) >= 4 ? 2.4 : 0);
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) {
        ctx.attack(
          self,
          enemies,
          { element: el, kind: 'ult', scaling: { ATK: mult }, toughness: char.skills.ult?.toughness ?? 20 },
          'ult',
          char.skills.ult?.name,
        );
      }
      // If nobody holds 軍功, the first character in the current team order receives it.
      if (!holdsMerit(ctx, st.holder)) {
        const first = ctx.alliesOf(self)[0];
        if (first !== undefined) {
          designate(ctx, self, first);
          checkUpgrade(ctx, self);
        }
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·先手：進入戰鬥後自動對我方單體施放 1 次戰技（不消耗戰技點）');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): CerydraState => ({
      charge: 0,
      holder: -1,
      isDuke: false,
      talentCount: 0,
      a4Used: false,
      tech: false,
      surprise: 0,
      suppressTurn: -1,
      buffedAtk: 0,
      syncing: false,
    }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      for (const a of ctx.alliesOf(self)) out.push({ ability: 'skill', targets: [a] });
      return out;
    },
    ultOptions: () => [{ ability: 'ult', targets: [] }],
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1) {
        const allies = ctx.alliesOf(self);
        let target = st.holder >= 0 && allies.includes(st.holder) ? st.holder : -1;
        if (target < 0) {
          let bestAtk = -1;
          for (const a of allies) {
            if (a === self) continue;
            const atk = ctx.stats(a).ATK ?? 0;
            if (atk > bestAtk) {
              bestAtk = atk;
              target = a;
            }
          }
          if (target < 0) target = self;
        }
        return { ability: 'skill', targets: [target] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    // A4 見者: CRIT Rate +100%; E2/E6 self-buffs while a living ally (other than Cerydra) holds 軍功.
    stats: (ctx, self) => {
      const out: Stats = { CR: 1 };
      const st = stateOf(ctx, self);
      if (allyHoldsMerit(ctx, self, st.holder)) {
        if (eid(ctx, self) >= 2) out.DMG_P = 1.6; // E2 凝聚萬眾宏願: Cerydra deals +160% DMG.
        if (eid(ctx, self) >= 6) out.RES_PEN = 0.2; // E6 征途只在，星辰大海: Cerydra +20% All-Type RES PEN.
      }
      return out;
    },
    // A2 來者: ATK above 2000 gives +18% CRIT DMG per 100 ATK, capped at +360% (20 steps).
    statsFrom: (ctx, self, pool) => {
      const baseAtk = ctx.def(self).base.ATK;
      const atk = baseAtk * (1 + (pool.ATK_P ?? 0)) + (pool.ATK_F ?? 0) + (pool.ATK_C ?? 0);
      if (atk <= 2000) return undefined;
      const steps = Math.min(20, Math.floor((atk - 2000 + 1e-6) / 100));
      return steps > 0 ? { CD: steps * 0.18 } : undefined;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);

      // Technique: at battle start, auto-cast Skill (no SP cost) on the designated ally.
      if (event.type === 'battleStart' && st.tech) {
        st.tech = false;
        const allies = ctx.alliesOf(self);
        // In game the player transfers 【軍功】 by switching the active character; default to the
        // first non-Cerydra ally (or Cerydra herself when solo).
        const target = allies.find((a) => a !== self) ?? allies[0] ?? -1;
        if (target >= 0) skillOn(ctx, self, target);
      }

      // 奇襲: when the 爵位 holder begins a Skill attack on enemy targets, copy the Skill and
      // resolve it *before* the original attack.
      if (event.type === 'beforeAttack' && st.isDuke && event.unit === st.holder && event.kind === 'skill') {
        if (st.surprise === 0 && ctx.st.current === st.holder && event.targets.length > 0 && holdsMerit(ctx, st.holder)) {
          const ability = ctx.def(st.holder).kit.abilities.skill;
          if (ability) {
            st.surprise = 1;
            ctx.note(`奇襲：複製 ${ctx.def(st.holder).name} 的【${ability.name ?? 'skill'}】並提前施放`);
            try {
              // Calling the holder's Skill `use` replays the Skill at full strength with no SP
              // cost and no ability energy (the copy is not a turn action).
              ability.use(ctx, st.holder, [...event.targets]);
            } finally {
              st.surprise = 2;
            }
          }
        }
      }

      // 爵位 Skill-only stat riders: +Skill DMG CRIT DMG and E1's extra 20% Skill DEF ignore.
      // Applied per Skill damage instance and removed right after so non-Skill damage is unaffected.
      if (event.type === 'beforeHit' && event.kind === 'skill' && st.isDuke && event.source === st.holder && holdsMerit(ctx, st.holder)) {
        const l = lv(ctx, self, 'skill');
        const stats: Stats = { CD: sv(char, 'skill', l, 0) };
        if (eid(ctx, self) >= 1) stats.DEF_PEN = 0.2;
        ctx.apply(event.source, { id: NOBLE_SKILL_ID, name: '爵位·戰技', kind: 'buff', stats }, self);
      }
      if (event.type === 'afterHit' && event.kind === 'skill') {
        ctx.removeStatus(event.source, NOBLE_SKILL_ID);
      }

      if (event.type === 'afterAttack' && st.holder >= 0 && event.unit === st.holder) {
        // End of the original Skill's attack after 奇襲: spend 6 Charge, revert 爵位 → 軍功.
        if (event.kind === 'skill' && st.surprise === 2) finishSurprise(ctx, self);
        // Talent: after the 軍功 holder attacks, Cerydra deals one Wind Additional DMG instance.
        if (holdsMerit(ctx, st.holder)) {
          const target = event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t));
          const maxTriggers = sv(char, 'talent', lv(ctx, self, 'talent'), 3);
          if (target !== undefined && st.talentCount < maxTriggers) {
            st.talentCount += 1;
            const l = lv(ctx, self, 'talent');
            // E6 征途只在，星辰大海: the additional DMG multiplier +300%.
            const mult = sv(char, 'talent', l, 2) + (eid(ctx, self) >= 6 ? 3 : 0);
            ctx.hit(self, target, { element: el, kind: 'additional', scaling: { ATK: mult }, name: '榮光屬於凱撒·附加傷害' });
          }
        }
      }

      // Holder's Basic / Skill: talent Charge +1 (not during 奇襲) and A6 restores 5 Energy.
      if (event.type === 'afterAction' && st.holder >= 0 && event.unit === st.holder && (event.kind === 'basic' || event.kind === 'skill')) {
        if (holdsMerit(ctx, st.holder)) {
          ctx.restoreEnergy(self, 5, '行跡·征服者');
          if (st.suppressTurn === ctx.st.turnSeq) {
            // This is the Skill cast that triggered 奇襲: no Charge during 奇襲.
            st.suppressTurn = -1;
          } else {
            addCharge(ctx, self, sv(char, 'talent', lv(ctx, self, 'talent'), 0));
          }
        }
      }

      // A4 見者: once per battle, a 軍功 holder's Ultimate grants 1 Charge while below the cap.
      if (event.type === 'ult' && st.holder >= 0 && event.unit === st.holder && holdsMerit(ctx, st.holder)) {
        if (!st.a4Used && st.charge < maxCharge(ctx, self)) {
          st.a4Used = true;
          addCharge(ctx, self, 1);
          ctx.note('行跡·見者：刻律德菈獲得 1 點充能（每場戰鬥一次）');
        }
      }

      if (event.type === 'turnStart') {
        // Clear a stale per-action suppression when the turn changes.
        if (st.suppressTurn !== -1 && st.suppressTurn !== ctx.st.turnSeq) st.suppressTurn = -1;
      }

      if (event.type === 'unitDown') {
        if (event.unit === self || event.unit === st.holder) {
          if (st.holder >= 0) {
            ctx.removeStatus(st.holder, MERIT_ID);
            ctx.removeStatus(st.holder, NOBLE_ID);
            ctx.removeStatus(st.holder, NOBLE_SKILL_ID);
          }
          st.holder = -1;
          st.isDuke = false;
          st.surprise = 0;
        }
      }

      // Keep the 軍功 ATK buff equal to Cerydra's current ATK × talent params[1].
      syncHolderBuff(ctx, self);
    },
  };
}
