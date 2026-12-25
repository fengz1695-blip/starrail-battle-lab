import type { Ability, Ctx, DotSpec, Element, Kit, StatusSpec } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { atkHit, chance, debuffChance, detonateDots, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

interface HysilensState {
  /** Remaining turns of the Zone (結界); counts down at the start of Hysilens's own turns. 0 = inactive. */
  fieldTurns: number;
  /**
   * Enemies that took a DoT damage instance since the last trigger window. The Zone's extra Physical
   * DoT is resolved at the end of each window ("at the start of each turn or after an ally's single
   * attack"), one hit per DoT instance taken, up to the per-window cap (8; E6: 12).
   */
  pending: number[];
  /** Guard so the Zone's own Physical DoT does not count as a DoT instance taken (no self-retrigger). */
  resolving: boolean;
}

const FIELD = 'hysilens:field';
const FIELD_ATK = 'hysilens:field:atk';
const FIELD_DEF = 'hysilens:field:def';
const VULN = 'hysilens:vuln';
const E1_BUFF = 'hysilens:e1';
const E2_BUFF = 'hysilens:e2';
const E4_DEBUFF = 'hysilens:e4';
/** Log/display name of the Zone's triggered Physical DoT (the exact log label is kit-defined). */
const FIELD_DOT_NAME = '結界·噬魂';
/** Statuses whose displayed remaining turns mirror the Zone duration. */
const FIELD_STATUS_IDS = [FIELD, FIELD_ATK, FIELD_DEF, E4_DEBUFF, E2_BUFF];

interface TalentDotType {
  key: 'wind' | 'bleed' | 'burn' | 'shock';
  element: Element;
  name: string;
}

/** The four DoTs the Talent can inflict, in the data's listed order: 風化 / 裂傷 / 灼燒 / 觸電. */
const TALENT_DOTS: readonly TalentDotType[] = [
  { key: 'wind', element: 'Wind', name: '風化' },
  { key: 'bleed', element: 'Physical', name: '裂傷' },
  { key: 'burn', element: 'Fire', name: '灼燒' },
  { key: 'shock', element: 'Lightning', name: '觸電' },
];

/**
 * 海瑟音 Hysilens (1410). Nihility / Physical DoT enabler and Zone-based bonus DoT dealer.
 * Numbers come from the character data (`skills.*.params`, bonus abilities A2/A4/A6, eidolons E1–E6).
 */
export function hysilensKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';

  // Eidolon level-ups (E3 可知燈火為何遺忘: Ultimate +2, Basic +1; E5 於梳洗中，我輕吟淺唱: Skill +2, Talent +2).
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): HysilensState => modState<HysilensState>(ctx, self, id);

  /**
   * A6 珍珠的琴弦: with Effect Hit Rate above 60%, every 10% above raises DMG dealt by 15%, up to 90%.
   * The "every 10%" is read as complete 10% steps (70% → +15%, 120% → +90%); the exact rounding rule
   * is not stated in the data, so step-quantization is an approximation.
   */
  const a6Bonus = (ehr: number): number => {
    if (ehr <= 0.6 + 1e-9) return 0;
    const steps = Math.floor((ehr - 0.6) / 0.1 + 1e-9);
    return Math.min(0.9, Math.max(0, steps) * 0.15);
  };

  /** Sync `remaining` on kit-managed (`manualTurns`) statuses without letting the engine tick them. */
  const setManualRemaining = (ctx: Ctx, target: number, statusId: string, remaining: number): void => {
    const s = ctx.status(target, statusId);
    if (s && s.remaining !== remaining) {
      s.remaining = remaining;
      ctx.touch(target);
    }
  };

  /** Apply the Zone's enemy debuffs (ATK −15%, DEF −params[2], E4 all-type RES −20%) for the current duration. */
  const applyFieldDebuffs = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    if (st.fieldTurns <= 0 || !ctx.alive(target) || !ctx.isEnemy(target)) return;
    const l = lv(ctx, self, 'ult');
    ctx.apply(target, { id: FIELD_ATK, name: '結界·攻擊力降低', kind: 'debuff', stats: { ATK_P: -sv(char, 'ult', l, 5) }, turns: st.fieldTurns, manualTurns: true, unique: true }, self);
    ctx.apply(target, { id: FIELD_DEF, name: '結界·防禦力降低', kind: 'debuff', stats: { DEF_P: -sv(char, 'ult', l, 2) }, turns: st.fieldTurns, manualTurns: true, unique: true }, self);
    if (eid(ctx, self) >= 4) {
      // E4 看呀，時間為何流淌: enemies in the Zone have all-type RES −20% (carried as RES_PEN on the target).
      ctx.apply(target, { id: E4_DEBUFF, name: '看呀，時間為何流淌', kind: 'debuff', stats: { RES_PEN: 0.2 }, turns: st.fieldTurns, manualTurns: true, unique: true }, self);
    }
  };

  /** Refresh an ally's copy of the E2 buff with the current A6 bonus (0 removes it). */
  const applyE2 = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (eid(ctx, self) < 2) return;
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E2_BUFF);
    const bonus = a6Bonus(ctx.stats(self).EHR ?? 0);
    if (bonus <= 0) return;
    for (const a of ctx.alliesOf(self)) {
      if (a === self) continue; // Hysilens already gets the A6 bonus from `statsFrom`
      ctx.apply(a, { id: E2_BUFF, name: '你說浪花為何喧響', kind: 'buff', stats: { DMG_P: bonus }, turns: st.fieldTurns, manualTurns: true, unique: true }, self);
    }
  };

  /**
   * Open (or refresh) the Ultimate's Zone (結界): 3 turns, enemy ATK/DEF down, E2 ally DMG buff, and
   * A2 restores 1 Skill Point every time Hysilens opens the Zone. (The Zone's E4 shred is in `applyFieldDebuffs`.)
   */
  const openField = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const l = lv(ctx, self, 'ult');
    st.fieldTurns = Math.max(1, Math.round(sv(char, 'ult', l, 1)));
    st.pending = [];
    ctx.apply(self, { id: FIELD, name: '結界', kind: 'buff', turns: st.fieldTurns, manualTurns: true, durationLabel: '結界期間' }, self);
    for (const e of ctx.enemiesOf(self)) applyFieldDebuffs(ctx, self, e);
    applyE2(ctx, self);
    // A2 征服的劍旗: each time Hysilens opens the Zone, regenerate 1 Skill Point.
    ctx.changeSp(1, self);
    // E2 statuses need the freshly opened duration.
    for (let i = 0; i < ctx.count(); i++) setManualRemaining(ctx, i, E2_BUFF, st.fieldTurns);
    ctx.note(`海瑟音的結界展開（${st.fieldTurns} 回合）`);
    ctx.touch(self);
  };

  /** Remove every Zone status (enemy debuffs, E2 ally buff, display status) and clear pending instances. */
  const closeField = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const wasOpen = st.fieldTurns > 0;
    st.fieldTurns = 0;
    st.pending = [];
    for (let i = 0; i < ctx.count(); i++) {
      for (const statusId of FIELD_STATUS_IDS) ctx.removeStatus(i, statusId);
    }
    if (wasOpen) ctx.note('海瑟音的結界解除');
    ctx.touch(self);
  };

  const syncFieldRemaining = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    for (let i = 0; i < ctx.count(); i++) {
      for (const statusId of FIELD_STATUS_IDS) setManualRemaining(ctx, i, statusId, st.fieldTurns);
    }
  };

  /**
   * Zone DoT trigger: "處於結界中的敵方目標每受到 1 次持續傷害，海瑟音對其造成等同於自身
   * params[3]% 攻擊力的物理屬性持續傷害，該傷害在每回合開始時或我方目標單次攻擊後觸發，
   * 且最多觸發 params[4] 次。該傷害不會重複觸發此效果。"
   *
   * A window is one turn start or one ally single attack: every DoT instance actually taken during
   * the window (DoT ticks at enemy turn starts, detonations during an attack) queues one Physical
   * DoT hit on that enemy, resolved at the end of the window up to the cap (8; E6: 12, ×1.2).
   * Approximation: the official text does not spell out whether the cap is shared across enemies or
   * per enemy; this kit applies one shared per-window cap, matching "at most 8 times per turn/attack".
   */
  const resolvePending = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.resolving) return;
    const pending = st.pending;
    st.pending = [];
    if (pending.length === 0 || st.fieldTurns <= 0) return;
    const e = eid(ctx, self);
    const l = lv(ctx, self, 'ult');
    const cap = e >= 6 ? 12 : Math.max(1, Math.round(sv(char, 'ult', l, 4)));
    // E6 沉沒的你，何日返鄉: while the Zone is up, the trigger cap becomes 12 and the DMG multiplier +20%.
    const mult = sv(char, 'ult', l, 3) * (e >= 6 ? 1.2 : 1);
    const targets = pending.filter((t) => ctx.alive(t) && ctx.isEnemy(t) && ctx.alive(self)).slice(0, cap);
    if (targets.length === 0) return;
    st.resolving = true;
    try {
      for (const t of targets) {
        if (!ctx.alive(t) || st.fieldTurns <= 0) continue;
        ctx.hit(self, t, { element: el, kind: 'dot', scaling: { ATK: mult }, name: FIELD_DOT_NAME });
      }
    } finally {
      st.resolving = false;
    }
  };

  /** Build a Talent DoT spec; `dup` selects the E1 copy's id so both can coexist on the target. */
  const dotSpecFor = (ctx: Ctx, self: number, type: TalentDotType, dup: boolean): StatusSpec => {
    const l = lv(ctx, self, 'talent');
    const turns = Math.round(sv(char, 'talent', l, 4));
    const statusId = `${dup ? 'hysilens:e1' : 'hysilens'}:dot:${type.key}`;
    const dot: DotSpec =
      type.key === 'bleed'
        ? {
            // Bleed: 20% of the target's Max HP (params[2]) per tick, capped at params[3]% of Hysilens's ATK.
            element: 'Physical',
            name: type.name,
            targetMaxHpRatio: sv(char, 'talent', l, 2),
            atkCapRatio: sv(char, 'talent', l, 3),
          }
        : { element: type.element, name: type.name, scaling: { ATK: sv(char, 'talent', l, 1) } };
    return { id: statusId, name: type.name, kind: 'dot', turns, dot };
  };

  /** Pick one of the four DoT types, preferring types the target does not currently suffer from. */
  const chooseTalentDot = (ctx: Ctx, target: number): TalentDotType => {
    const statuses = ctx.unit(target).statuses;
    const missing = TALENT_DOTS.filter((d) => !statuses.some((s) => s.dot?.element === d.element));
    const pool = missing.length > 0 ? missing : TALENT_DOTS;
    // Approximation: the data says only "prefers a state the target does not have"; the pick among
    // the eligible types is taken as uniform random.
    return pool[Math.min(pool.length - 1, Math.floor(ctx.random() * pool.length))];
  };

  /** Roll the Talent's base chance and apply one DoT (plus the E1 duplicate roll when E1 is owned). */
  const applyTalentDotType = (ctx: Ctx, self: number, target: number, type: TalentDotType, baseChance: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    const p = debuffChance(ctx, self, target, baseChance);
    if (!chance(ctx, p)) {
      ctx.note(`${type.name} 未命中（機率 ${(p * 100).toFixed(0)}%）`);
      return;
    }
    ctx.apply(target, dotSpecFor(ctx, self, type, false), self);
    // E1 你問我心為何悲傷: 100% base chance to also inflict an identical, coexisting DoT.
    if (eid(ctx, self) >= 1 && chance(ctx, debuffChance(ctx, self, target, 1))) {
      ctx.apply(target, dotSpecFor(ctx, self, type, true), self);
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
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };

  /** Skill debuff: 100% base chance (params[1]) to make the target take +params[2]% DMG for params[3] turns. */
  const applyVuln = (ctx: Ctx, self: number, target: number, vuln: number, turns: number, baseChance: number): void => {
    if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
    const p = debuffChance(ctx, self, target, baseChance);
    if (!chance(ctx, p)) {
      ctx.note(`暗流·易傷 未命中（機率 ${(p * 100).toFixed(0)}%）`);
      return;
    }
    ctx.apply(target, { id: VULN, name: '暗流·易傷', kind: 'debuff', stats: { VULN: vuln }, turns, unique: true }, self);
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'skill');
      const baseChance = sv(char, 'skill', l, 1);
      const vuln = sv(char, 'skill', l, 2);
      const turns = Math.round(sv(char, 'skill', l, 3));
      // The vulnerability is rolled first (per the ability text) so this attack already benefits from it.
      for (const t of enemies) applyVuln(ctx, self, t, vuln, turns, baseChance);
      ctx.attack(self, enemies, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 10), 'skill', char.skills.skill?.name);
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
      // The Zone opens before the hit (enemy DEF down applies to the Ultimate's own damage).
      openField(ctx, self);
      if (enemies.length === 0) return;
      const l = lv(ctx, self, 'ult');
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20), 'ult', char.skills.ult?.name);
      // A4 盛會的泡沫: when Hysilens uses her Ultimate, every DoT currently on an enemy immediately deals 150% DMG.
      for (const t of enemies) {
        if (ctx.alive(t) && ctx.isEnemy(t)) detonateDots(ctx, t, 1.5);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // Official technique (領域 type: the data's techniqueType is 'field'; the zh-TW description is the
      // generic placeholder, the zh-CN description is the real one): enemies caught in the Special
      // Dimension enter 醉心; on entering battle each enemy has a 100% base chance to receive 2 of the
      // four Talent DoT states.
      const l = lv(ctx, self, 'talent');
      const baseChance = sv(char, 'talent', l, 0);
      for (const t of ctx.enemiesOf(self)) {
        if (!ctx.alive(t)) continue;
        const pool = [...TALENT_DOTS];
        for (let k = 0; k < 2 && pool.length > 0; k++) {
          const idx = Math.min(pool.length - 1, Math.floor(ctx.random() * pool.length));
          const [type] = pool.splice(idx, 1);
          if (ctx.alive(t)) applyTalentDotType(ctx, self, t, type, baseChance);
        }
      }
    },
  };

  return {
    id,
    name: char.name,
    createState: (): HysilensState => ({ fieldTurns: 0, pending: [], resolving: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: ctx.enemiesOf(self) }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    statsFrom: (_ctx, _self, pool) => {
      // A6 珍珠的琴弦: EHR over 60% converts to DMG dealt (15% per 10%, max 90%) in the all-type DMG zone.
      const bonus = a6Bonus(pool.EHR ?? 0);
      return bonus > 0 ? { DMG_P: bonus } : undefined;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (eid(ctx, self) >= 1) {
            // E1 你問我心為何悲傷: while Hysilens is on the field, allies' DoT DMG is 116% of normal.
            for (const a of ctx.alliesOf(self)) {
              ctx.apply(a, { id: E1_BUFF, name: '你問我心為何悲傷', kind: 'buff', stats: { DOT_BOOST: 0.16 }, unique: true, durationLabel: '海瑟音在場時' }, self);
            }
          }
          // A2 征服的劍旗: at battle start Hysilens opens a Zone (same as the Ultimate's) for 3 turns (+1 SP).
          openField(ctx, self);
          return;
        }
        case 'turnStart': {
          if (event.unit === self && st.fieldTurns > 0) {
            // "自身每回合開始時結界持續回合數減 1"
            st.fieldTurns -= 1;
            if (st.fieldTurns <= 0) closeField(ctx, self);
            else syncFieldRemaining(ctx, self);
          }
          // Resolve the DoT instances taken during a turn-start tick window (the ticks happen before this event).
          if (st.fieldTurns > 0) resolvePending(ctx, self);
          return;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || ctx.def(event.unit).side !== 'ally' || event.kind === 'technique') return;
          // Talent 海妖在歡唱: when an ally attacks, 100% base chance (params[0]) to inflict one of four DoTs on each hit enemy.
          const l = lv(ctx, self, 'talent');
          const baseChance = sv(char, 'talent', l, 0);
          for (const t of event.targets) {
            if (!ctx.alive(t) || !ctx.isEnemy(t)) continue;
            applyTalentDotType(ctx, self, t, chooseTalentDot(ctx, t), baseChance);
          }
          // Zone trigger window "after an ally target's single attack": resolve DoT instances taken during the attack.
          resolvePending(ctx, self);
          return;
        }
        case 'afterHit': {
          // Count every DoT instance an enemy takes while the Zone is active (except the Zone's own DoT).
          if (event.kind !== 'dot' || st.resolving || st.fieldTurns <= 0) return;
          if (!ctx.isEnemy(event.target) || !ctx.alive(event.target)) return;
          if (st.pending.length < 64) st.pending.push(event.target);
          return;
        }
        case 'unitDown': {
          if (event.unit === self) {
            // The Zone ends when Hysilens is knocked out; the E1 team DoT boost also ends with her.
            closeField(ctx, self);
            for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E1_BUFF);
          } else if (st.pending.length > 0) {
            st.pending = st.pending.filter((t) => t !== event.unit);
          }
          return;
        }
        case 'waveStart':
        case 'enemyEnter': {
          if (st.fieldTurns > 0) for (const e of ctx.enemiesOf(self)) applyFieldDebuffs(ctx, self, e);
          return;
        }
        case 'phaseChange': {
          // Multi-phase bosses clear their statuses on phase change: re-apply the Zone debuffs to the new phase.
          if (st.fieldTurns > 0 && ctx.alive(event.unit)) applyFieldDebuffs(ctx, self, event.unit);
          return;
        }
        default:
          return;
      }
    },
  };
}
