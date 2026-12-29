import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { addCertifiedBanger, certifiedBangerOf, getAhaAscension, triggerAhaInstant } from './elation.ts';

/**
 * 爻光 Yao Guang (1502, Elation, Physical) — support whose Skill, Ultimate and Talent feed the Elation
 * framework (笑點 / 好活當賞 / Aha Instant).
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and, for the rows the generated data lacks, from the raw community tables in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`: the Elation Skill 贈君一卦，火樹銀花 (150220), the
 * minor trace 歡愉萬相★心靈感應 (150229) and the technique 浮光過隙，百無禁忌 (150207); the bonus-ability
 * parameters come from the skill tree (1502101–1502103) and the wiki text from Bilibili
 * (`.cache/out/yaoguang-bili.txt`).
 *
 * How it plays out:
 *   - The Skill opens a 3-turn field: allies' 歡愉度 rises by a share (10–20% at Lv1–15) of 爻光's own 歡愉度
 *     (re-synced as values move), and while it lasts 爻光 gains 3 笑點 after each of her Basics / Skills.
 *   - The Ultimate grants 5 笑點, immediately gives 阿哈 an extra turn that counts a fixed 20 笑點 (E1: 40)
 *     without consuming 笑點 (E4: during that Aha Instant all allies' Elation DMG ×150%), and raises all
 *     allies' RES PEN 10–20% for 3 turns. When the Elation path is ascended (歡愉萬相★心靈感應) it then
 *     restores 12 / 30 Energy and grants 10 爽點.
 *   - The Talent 【大吉大利】: while 爻光 holds 好活當賞, every ally attack deals one extra Elation hit
 *     (10–20% at Lv1–15, ×1.2 / ×1.4 when ascended) to a random hit enemy; an attack that spent Skill Points
 *     triggers it once more. If the attacker's 歡愉度 is below 爻光's, hers is used.
 *   - 歡愉技 贈君一卦，火樹銀花: 【凶星低語】 on every enemy (takes +16% DMG, 3 turns), 50–125% Elation AoE
 *     and 5 random hits of 10–25% (E6: ×2), then restores 1 Skill Point (A2).
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1502'] = yaoguangKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1502'] = { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } }`.
 *   2. `team.ts` `teamAuraModules`: E1's aura (`yaoguangE1Aura()`): all allies' Elation DMG ignores 20% DEF.
 *
 * Approximations / known gaps:
 *   - The field's 歡愉度 share is written as a manual status on the other allies and re-synced on battle start,
 *     status changes, attacks, turn ends and her own turn start; 爻光's own share is computed in `statsFrom`.
 *   - E4 is modelled as MERRYMAKE +50% on all allies during the Ultimate's Aha Instant (×1.5 on their
 *     Elation DMG, slightly broader than "歡愉技 damage" only).
 *   - 大吉大利's "attack consumed Skill Points" is detected from `sp` events (delta < 0) emitted by the attacker
 *     during its current ability; "random 1 hit target" picks among the enemy targets still alive.
 *   - E1's DEF ignore applies to characters through the team aura (memosprite Elation DMG excluded).
 *   - 凶星低語 is a 3-turn VULN +16% debuff per enemy; its refresh extends all enemies at once.
 */

const YAO_GUANG_KIT_ID = 'char:1502';
const FIELD = 'yg:field';
const FIELD_ELATION = 'yg:fieldEl';
const OMEN = 'yg:omen';
const ULTRES = 'yg:ultres';
const E4_STATUS = 'yg:e4';
const E6_STATUS = 'yg:e6';

// ---------------------------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------------------------

/** 150220 贈君一卦，火樹銀花 (Elation Skill), levels 1–15 (wiki table): [AoE elationScaling, bounce elationScaling]. */
const ELATION_SKILL: number[][] = [
  [0.5, 0.1], [0.55, 0.11], [0.6, 0.12], [0.65, 0.13], [0.7, 0.14], [0.75, 0.15],
  [0.81125, 0.1625], [0.875, 0.175], [0.9375, 0.1875], [1, 0.2], [1.05, 0.21], [1.1, 0.22],
  [1.15, 0.23], [1.2, 0.24], [1.25, 0.25],
];
/** 凶星低語: VULN share, turns, bounce count, AoE toughness, bounce toughness. */
const OMEN_VULN = 0.16;
const OMEN_TURNS = 3;
const OMEN_BOUNCES = 5;
const ELATION_TOUGHNESS_AOE = 20;
const ELATION_TOUGHNESS_BOUNCE = 5;
const ELATION_ENERGY = 5;
/** 150229 歡愉萬相★心靈感應 (ascension tier 1 / 2): [大吉大利 bonus share, Energy restored after Ult, 0, 爽點 granted]. */
const ASCEND: number[][] = [[0.2, 12, 0, 10], [0.4, 30, 0, 10]];
/** 1502101 開屏有禮 (A1): [SPD threshold, 歡愉度 share, 1, per-SPD share, max SPD counted]. */
const A1_PARAMS: number[] = [120, 0.3, 1, 0.01, 200];
/** 1502102 神閒意滿 (A2): [SP restored after Elation Skill, ..., ...]. */
const A2_PARAMS: number[] = [1, 0.25, 0.4, 0.6];
/** Technique 浮光過隙，百無禁忌: battle start auto-casts the Skill for free. */
const TECHNIQUE_NAME = '浮光過隙，百無禁忌';
/** E1: fixed 笑點 counted by her Ultimate's Aha Instant; allies' Elation DMG ignores 20% DEF. */
const E1_FIXED_PUNCHLINES = 40;
const E1_DEF_IGNORE = 0.2;
/** E2: during the field, allies' SPD +12% and 歡愉度 +16%. */
const E2_SPD = 0.12;
const E2_ELATION = 0.16;
/** E4: during her Ultimate's Aha Instant, allies' Elation DMG ×1.5 (MERRYMAKE +50%). */
const E4_MERRYMAKE = 0.5;
/** E6: allies' Elation DMG 增笑 +25%; her Elation Skill multipliers ×2. */
const E6_MERRYMAKE = 0.25;
const E6_SKILL_FACTOR = 2;
const ELATION_BASE_LEVEL = 10;

// ---------------------------------------------------------------------------------------------
// State and helpers
// ---------------------------------------------------------------------------------------------

interface YaoGuangState {
  /** Field turns left (0 = none). */
  fieldTurns: number;
  /** Technique pending at battle start. */
  tech: boolean;
  /** Battle start handled once. */
  started: boolean;
  /** Skill Points spent by the attacker during its current ability (大吉大利 extra trigger). */
  spSpent: Record<string, boolean>;
  /** Re-sync the other allies' field 歡愉度 (guards recursion). */
  syncing: boolean;
}

function stateOf(ctx: Ctx, self: number): YaoGuangState {
  return modState<YaoGuangState>(ctx, self, YAO_GUANG_KIT_ID);
}

/** SKILL / TALENT / ULTIMATE / BASIC level with the eidolon bumps (E3: skill +2, basic +1; E5: ult +2, talent +2). */
function ygLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
function elationLv(ctx: Ctx, self: number): number {
  const e = eid(ctx, self);
  return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
}

/** Field 歡愉度 share of 爻光's own 歡愉度 (Skill Lv). */
function fieldShare(ctx: Ctx, self: number, char: CharacterData): number {
  return sv(char, 'skill', ygLv(ctx, self, char, 'skill'), 1);
}

/** 爻光's own 歡愉度 *before* her field's share (traces, statuses, A1, E2 ... as seen by `ctx.stats`). */
function ownBaseElation(ctx: Ctx, self: number, char: CharacterData): number {
  const total = ctx.stats(self).ELATION ?? 0;
  const st = stateOf(ctx, self);
  if (st.fieldTurns <= 0) return total;
  const share = fieldShare(ctx, self, char);
  const extra = eid(ctx, self) >= 2 ? E2_ELATION : 0;
  // total = base × (1 + share) + extra  →  base = (total − extra) / (1 + share)
  return Math.max(0, (total - extra) / (1 + share));
}

/** Sync the field's 歡愉度 status on the other allies (E2 also raises their SPD). */
function syncFieldStatus(ctx: Ctx, self: number, char: CharacterData): void {
  const st = stateOf(ctx, self);
  if (st.syncing) return;
  st.syncing = true;
  try {
    const active = st.fieldTurns > 0 && ctx.alive(self);
    const share = fieldShare(ctx, self, char);
    const value = active ? ownBaseElation(ctx, self, char) * share + (eid(ctx, self) >= 2 ? E2_ELATION : 0) : 0;
    const targets = new Set(ctx.teamTargetsOf(self));
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side !== 'ally') continue;
      if (i === self) continue;
      const want = active && targets.has(i) && ctx.alive(i);
      const inst = ctx.status(i, FIELD_ELATION);
      if (want && value > 0) {
        const stats: Stats = { ELATION: value, ...(eid(ctx, self) >= 2 ? { SPD_P: E2_SPD } : {}) };
        if (inst) {
          let diff = false;
          for (const k of Object.keys(stats) as Array<keyof Stats>) if (Math.abs((inst.stats?.[k] ?? 0) - (stats[k] ?? 0)) > 1e-12) diff = true;
          if (diff) {
            inst.stats = stats;
            ctx.touch(i);
          }
        } else {
          ctx.apply(i, { id: FIELD_ELATION, name: '十方光映，萬法皆明', kind: 'buff', stats, manualTurns: true, durationLabel: '結界期間' }, self);
        }
      } else if (inst) {
        ctx.removeStatus(i, FIELD_ELATION);
      }
    }
  } finally {
    st.syncing = false;
  }
}

/** Open (or refresh) the field for 3 turns. */
function openField(ctx: Ctx, self: number, char: CharacterData): void {
  const st = stateOf(ctx, self);
  st.fieldTurns = Math.round(sv(char, 'skill', ygLv(ctx, self, char, 'skill'), 0));
  ctx.apply(self, { id: FIELD, name: '十方光映，萬法皆明', kind: 'buff', manualTurns: true, durationLabel: `${st.fieldTurns} 回合（爻光回合開始遞減）` }, self);
  syncFieldStatus(ctx, self, char);
}

/** Close the field. */
/** 大吉大利: one extra Elation hit on a random attacked enemy (uses 爻光's 歡愉度 when the attacker's is lower). */
function happyTrigger(ctx: Ctx, self: number, char: CharacterData, attacker: number, targets: number[]): void {
  if (!ctx.alive(self) || certifiedBangerOf(ctx, self) <= 0) return;
  const foes = targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t));
  if (!foes.length) return;
  const target = foes[Math.floor(ctx.random() * foes.length)];
  const tier = getAhaAscension(ctx);
  const mult = sv(char, 'talent', ygLv(ctx, self, char, 'talent'), 0) * (tier > 0 ? 1 + ASCEND[tier - 1][0] : 1);
  const element = (ctx.def(attacker).element ?? 'Physical') as Element;
  ctx.hit(attacker, target, {
    element,
    kind: 'elation',
    elationScaling: mult,
    punchlines: Math.max(certifiedBangerOf(ctx, attacker), certifiedBangerOf(ctx, self)),
    minElation: ctx.stats(self).ELATION ?? 0,
    name: '大吉大利',
  });
}

/** E6 aura & E1-free helpers: apply the E6 MERRYMAKE status to one ally. */
function applyE6Aura(ctx: Ctx, self: number, target: number): void {
  if (eid(ctx, self) < 6 || !ctx.alive(target)) return;
  ctx.apply(target, { id: E6_STATUS, name: '牽絲渡引，天星垂虹', kind: 'buff', stats: { MERRYMAKE: E6_MERRYMAKE }, manualTurns: true, durationLabel: '爻光在場' }, self);
}

// ---------------------------------------------------------------------------------------------
// Team aura (E1)
// ---------------------------------------------------------------------------------------------

/** E1 何處落玉，盈盈笑語: all allies' Elation DMG ignores 20% DEF (attached to allied characters in team.ts). */
export function yaoguangE1Aura(): Module {
  return {
    id: 'aura:1502e1',
    name: '爻光·何處落玉，盈盈笑語',
    modifyHit: (ctx, _self, mods, target, hit) => {
      if (hit.kind === 'elation' && ctx.isEnemy(target)) mods.defIgnore += E1_DEF_IGNORE;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// 爻光
// ---------------------------------------------------------------------------------------------

export function yaoguangKit(char: CharacterData): Kit {
  const id = YAO_GUANG_KIT_ID;
  const el: Element = 'Physical';

  /** 雀翎鳴鏑，過招有喜: 45–90% main + 15–30% adjacent Physical DMG; 30 Energy, +1 SP. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 30,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = ygLv(ctx, self, char, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', l, 0) }, toughness: 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
      for (const a of adjacentFoes(ctx, self, t)) {
        if (ctx.alive(a)) ctx.attack(self, a, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', l, 1) }, toughness: 5, name: `${char.skills.basic?.name}·相鄰` }, 'basic', `${char.skills.basic?.name}·相鄰`);
      }
    },
  };

  /** 十方光映，萬法皆明: opens the field for 3 turns (allies' 歡愉度 rises by a share of hers). */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: -1,
    use: (ctx, self) => {
      openField(ctx, self, char);
      ctx.note('戰技·十方光映，萬法皆明：展開結界（我方全體歡愉度提高）');
    },
  };

  /** 霓裳鐵羽，六爻皆吉: +5 笑點, Aha extra turn counting 20 笑點 without consuming, allies RES PEN 10–20% 3 turns. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const l = ygLv(ctx, self, char, 'ult');
      const punchGain = Math.round(sv(char, 'ult', l, 0));
      ctx.addPunchlines(punchGain, self);
      const res = sv(char, 'ult', l, 1);
      const turns = Math.round(sv(char, 'ult', l, 2));
      for (const a of ctx.teamTargetsOf(self)) {
        if (ctx.alive(a)) ctx.apply(a, { id: ULTRES, name: '霓裳鐵羽，六爻皆吉', kind: 'buff', stats: { RES_PEN: res }, turns }, self);
      }
      // 阿哈立即獲得 1 個固定計入 20（E1：40）笑點的額外回合，該回合不消耗笑點.
      const fixed = eid(ctx, self) >= 1 ? E1_FIXED_PUNCHLINES : Math.round(sv(char, 'ult', l, 3));
      // E4: during this Aha Instant all allies' Elation DMG ×1.5 (MERRYMAKE +50%).
      if (eid(ctx, self) >= 4) {
        for (const a of ctx.teamTargetsOf(self)) {
          if (ctx.alive(a)) ctx.apply(a, { id: E4_STATUS, name: '命若素絹，拈羽點彩', kind: 'buff', stats: { MERRYMAKE: E4_MERRYMAKE }, manualTurns: true, durationLabel: '本次阿哈時刻' }, self);
        }
      }
      try {
        triggerAhaInstant(ctx, { fixedPunchlines: fixed, consumePunchlines: false, extraTurn: true });
      } finally {
        for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E4_STATUS);
      }
      // 歡愉萬相★心靈感應 (150229): ascended after the Ultimate → fixed Energy restore and 10 爽點.
      const tier = getAhaAscension(ctx);
      if (tier > 0) {
        const row = ASCEND[tier - 1];
        ctx.restoreEnergy(self, row[1], '歡愉萬相★心靈感應');
        addCertifiedBanger(ctx, self, row[3], self);
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·浮光過隙，百無禁忌：進入戰鬥時自動施放 1 次不消耗戰技點的戰技');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): YaoGuangState => ({ fieldTurns: 0, tech: false, started: false, spSpent: {}, syncing: false }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const out: ActionCommand[] = ctx.enemiesOf(self).map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      // Auto policy: keep the field up with the Skill whenever SP allows.
      if (ctx.st.sp >= 1 && stateOf(ctx, self).fieldTurns <= 0) return { ability: 'skill', targets: [] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    // A2 神閒意滿 (trace): CRIT DMG +60%.
    stats: (): Stats => ({ CD: A2_PARAMS[3] }),
    statsFrom: (ctx, self, pool) => {
      const st = stateOf(ctx, self);
      const out: Stats = {};
      let add = 0;
      // A1 開屏有禮: SPD ≥ 120 → 歡愉度 +30%, +1% per SPD over 120 (up to 200 counted).
      const base = ctx.def(self).base.SPD ?? 0;
      const spd = base * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      if (spd >= A1_PARAMS[0] - 1e-9) add += A1_PARAMS[1] + Math.min(A1_PARAMS[4], spd - A1_PARAMS[0]) * A1_PARAMS[3];
      // Field: own 歡愉度 rises by the same share applied to allies; E2 adds a flat +16% and
      // raises her own SPD by 12% as well (syncFieldStatus applies it to the other allies).
      if (st.fieldTurns > 0) {
        add += (pool.ELATION ?? 0) * fieldShare(ctx, self, char) + (eid(ctx, self) >= 2 ? E2_ELATION : 0);
        if (eid(ctx, self) >= 2) out.SPD_P = E2_SPD;
      }
      if (add > 0) out.ELATION = add;
      return Object.keys(out).length ? out : undefined;
    },
    elationSkill: (ctx, self, punchlines) => {
      const l = elationLv(ctx, self);
      const row = ELATION_SKILL[Math.max(1, Math.min(ELATION_SKILL.length, l)) - 1];
      const mult = eid(ctx, self) >= 6 ? E6_SKILL_FACTOR : 1;
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return;
      // 【凶星低語】: enemies take +16% DMG for 3 turns.
      for (const t of foes) {
        if (ctx.alive(t)) ctx.apply(t, { id: OMEN, name: '凶星低語', kind: 'debuff', stats: { VULN: OMEN_VULN }, turns: OMEN_TURNS }, self);
      }
      const name = '贈君一卦，火樹銀花';
      ctx.attack(self, foes, { element: el, kind: 'elation', elationScaling: row[0] * mult, punchlines, toughness: ELATION_TOUGHNESS_AOE, name }, 'elation', name);
      for (let n = 0; n < OMEN_BOUNCES; n++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[1] * mult, punchlines, toughness: ELATION_TOUGHNESS_BOUNCE, name: `${name}·彈射` });
      }
      // A2 神閒意滿: after the Elation Skill, restore 1 Skill Point.
      ctx.changeSp(Math.round(A2_PARAMS[0]), self);
      if (ELATION_ENERGY > 0) ctx.gainEnergy(self, ELATION_ENERGY, `歡愉技·${name}`);
      return { name, targets: foes };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            if (eid(ctx, self) >= 6) for (const a of ctx.teamTargetsOf(self)) applyE6Aura(ctx, self, a);
            // 固有行跡: the first 好活當賞 / 絕活共賞 duration extension (A3) is handled in elation.ts.
          }
          if (st.tech) {
            st.tech = false;
            openField(ctx, self, char);
          }
          syncFieldStatus(ctx, self, char);
          break;
        }
        case 'memospriteSummon':
          if (eid(ctx, self) >= 6) applyE6Aura(ctx, self, event.unit);
          syncFieldStatus(ctx, self, char);
          break;
        case 'turnStart':
          if (event.unit === self) {
            if (st.fieldTurns > 0) {
              st.fieldTurns -= 1;
              const inst = ctx.status(self, FIELD);
              if (st.fieldTurns <= 0) {
                ctx.removeStatus(self, FIELD);
                ctx.touch(self);
              } else if (inst) {
                inst.durationLabel = `${st.fieldTurns} 回合（爻光回合開始遞減）`;
              }
            }
          }
          syncFieldStatus(ctx, self, char);
          break;
        case 'turnEnd':
          syncFieldStatus(ctx, self, char);
          break;
        case 'statusApplied':
          syncFieldStatus(ctx, self, char);
          break;
        case 'abilityStart': {
          // An attack that spends Skill Points triggers 【大吉大利】 once more: read the ability's SP cost (deducted
          // after the ability resolves) and any `sp` spend during it.
          const ab = ctx.def(event.unit).kit.abilities[event.ability];
          st.spSpent[String(event.unit)] = (ab?.sp ?? 0) < 0;
          break;
        }
        case 'sp':
          if (event.delta < 0 && event.unit !== undefined) st.spSpent[String(event.unit)] = true;
          break;
        case 'afterAction':
          // 結界期間，爻光釋放普攻、戰技後獲得 3 個笑點.
          if (event.unit === self && st.fieldTurns > 0 && (event.kind === 'basic' || event.kind === 'skill')) {
            ctx.addPunchlines(Math.round(sv(char, 'skill', ygLv(ctx, self, char, 'skill'), 2)), self);
          }
          break;
        case 'afterAttack': {
          // 【大吉大利】: an ally attack while 爻光 holds 好活當賞 deals an extra Elation hit; an attack that
          // spent Skill Points triggers it once more.
          const u = event.unit;
          if (ctx.def(u).side !== 'ally') break;
          const spent = st.spSpent[String(u)] === true;
          st.spSpent[String(u)] = false;
          happyTrigger(ctx, self, char, u, event.targets);
          if (spent) happyTrigger(ctx, self, char, u, event.targets);
          break;
        }
        case 'unitDown':
          if (event.unit === self) {
            st.fieldTurns = 0;
            for (let i = 0; i < ctx.count(); i++) {
              ctx.removeStatus(i, FIELD_ELATION);
              ctx.removeStatus(i, E6_STATUS);
            }
            ctx.removeStatus(self, FIELD);
          }
          break;
        default:
          break;
      }
    },
  };
}
