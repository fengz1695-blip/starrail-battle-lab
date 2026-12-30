import type { Ability, ActionCommand, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { CERTIFIED_BANGER_ID, addCertifiedBanger, certifiedBangerOf, getAhaAscension, invokeElationSkill } from './elation.ts';

/**
 * 緋英 Evanescia (1505, Elation, Physical) — an Elation DPS whose Energy and 【好活當賞】 feed each other
 * and whose Talent calls 【狐狸老師】 follow-up attacks.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and, for the rows the generated data lacks, from the raw community tables in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`: the Elation Skill 緋色•不樂即斬 (150520), the
 * ascension trace 歡愉萬相★書中折花 (150529) and the technique 落英•散者皆憶 (150507); the bonus-ability
 * parameters come from the skill tree (1505101–1505103) and the wiki text from Bilibili
 * (`.cache/out/feiying-bili.txt`).
 *
 * How it plays out:
 *   - Talent 青春•韶華無限: 歡愉度 = 20% of her CRIT DMG. Gaining Energy also grants equal 好活當賞 and
 *     gaining 好活當賞 grants equal Energy (each conversion capped at 100 per gain). Every 240 Energy
 *     gained (single gains count at most 240) triggers 【狐狸老師】: a follow-up attack to all enemies
 *     (50–125% ATK Physical, 10 Energy back), which applies 易傷 +12% for 3 turns (A2 行裁斷) and — while
 *     she holds 好活當賞 — deals 12.5–31.25% Physical Elation DMG (at 絕活共賞) to all enemies.
 *   - Skill 風紀•尺出繚判: main target 150–375% ATK, adjacent 75–187.5% ATK, +10 笑點, 30 Energy, −1 SP;
 *     while holding 好活當賞 the attacked targets additionally take 8–20% Physical Elation DMG (#7).
 *   - Ultimate 劍歌•神鬼無赦 (480 Energy): AoE 80–200% ATK + 5 random hits of 72–144% ATK (A1 瞰眾樂:
 *     3+/2/1 enemies → +1/+2/+4 hits). While holding 好活當賞: AoE Elation 12–30% (#6) and each
 *     random-hit target takes Elation 14–35% (#8), counting at least her max Energy (480) 好活當賞 as 笑點.
 *   - Elation Skill 緋色•不樂即斬: AoE 55–137.5% Physical Elation DMG (#2), +5 好活當賞 (#1) and 5 Energy.
 *   - A1 瞰眾樂: CRIT Rate +30%; when a teammate with a smaller Elation Skill actor number gains 好活當賞,
 *     緋英 converts 50% of it (E2: +50% more) into her own (`elation.ts`). A2 行裁斷: 狐狸老師's attack
 *     applies 易傷 +12% for 3 turns. A3 開不敗: when a teammate's 好活當賞 ends, 緋英 converts 50% of it
 *     (E2: +100% more) into her own.
 *   - 歡愉萬相★書中折花 (ascended): bank up to 60 / 240 overflow Energy (refunded after the Ultimate,
 *     without triggering the Talent's 好活當賞 gain); all her damage ignores 10% / 24% DEF; every 480
 *     【絕活共賞】 gained boosts the next Ultimate's multipliers and its Talent Elation multipliers by
 *     +75% / +150% (non-stacking).
 *   - E1: RES PEN +20%; 狐狸老師's attack triggers an extra Elation Skill; Elation Skill grants +10 好活當賞.
 *     E2: CRIT DMG +36% and the A1/A3 conversions are increased (+50% / +100%). E4: her damage ignores 15%
 *     DEF. E6: 好活當賞 lasts +1 turn (`elation.ts`); her Elation DMG 增笑 +15% and +2% per 100 好活當賞
 *     (max 1000 counted); after the first Ultimate — and every 4 further Ultimates — restores 120 Energy.
 *   - Technique 落英•散者皆憶: AoE 100% ATK Physical (Toughness 20) and +20 好活當賞.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1505'] = feiyingKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1505'] = { e3: { ult: 2, basic: 1 }, e5: { skill: 2, talent: 2 } }`
 *      (the Elation Skill +1 at E3/E5 is handled here: `elationLv`).
 *   2. `team.ts` `TECHNIQUE_TYPE_OVERRIDE['1505'] = 'attack'` (the generated data misclassifies the
 *      technique as `buff`).
 *   3. `events.ts`: the `bangerGain` event emitted by `elation.ts` `addCertifiedBanger` (used for the
 *      ascension 絕活共賞 accumulation).
 *
 * Approximations / known gaps:
 *   - The Energy ↔ 好活當賞 sync is one-way per gain (the reverse conversion does not bounce back), matching
 *     "單次依此法計算的...不超過 100 點"; the Talent's Energy accumulator counts every Energy gain,
 *     including the Energy restored by 好活當賞 (and E6's restore).
 *   - A3 開不敗 detects a teammate's 好活當賞 ending by snapshotting teammates' stacks on events; since
 *     status expiry itself emits no event, the conversion lands on the next event and uses the last
 *     observed stack count (transient values right after a gain may be off by the application order).
 *   - 狐狸老師 is modelled as 緋英's own follow-up attack (`ctx.attack(..., 'fua')`) rather than a separate
 *     unit; E1's extra Elation Skill is invoked with the current 笑點.
 *   - The Supreme Ascension's "+75% / +150% Ultimate multipliers" multiply both normal and Elation scaling
 *     of the Ultimate and its Talent Elation part; 絕活共賞 accumulation counts every `bangerGain` of 緋英.
 *   - Skill/Ultimate/FUA random hits pick targets with `randomFoe`; the '#4 = 88' Ultimate parameter is unused.
 */

export const FEIYING_KIT_ID = 'char:1505';

const FOXY_VULN = 'fy:foxyVuln';
const TALENT_REASON = '青春•韶華無限';
const FOXY_REASON = '狐狸老師';
const OVERFLOW_REASON = '書中折花·溢出能量';
const E6_REASON = '少女，見浮生入夢';

/** 150520 緋色•不樂即斬 (Elation Skill), levels 1–15: [好活當賞 gained, Elation scaling]. */
const ELATION_SKILL: number[][] = [
  [5, 0.55], [5, 0.605], [5, 0.66], [5, 0.715], [5, 0.77], [5, 0.825], [5, 0.8938], [5, 0.9625],
  [5, 1.0312], [5, 1.1], [5, 1.155], [5, 1.21], [5, 1.265], [5, 1.32], [5, 1.375],
];
/** 150529 歡愉萬相★書中折花 (ascension tier 1 / 2): [next-Ultimate multiplier bonus, DEF ignore, overflow Energy cap, 絕活共賞 threshold]. */
const ASCEND: number[][] = [[0.75, 0.1, 60, 480], [1.5, 0.24, 240, 480]];
/** 1505101 瞰眾樂 (A1): [CRIT Rate, +hits at 3+ enemies, at 2, at 1, share converted from earlier teammates]. */
const A1_PARAMS: number[] = [0.3, 1, 2, 4, 0.5];
/** 1505102 行裁斷 (A2): [VULN, turns]. */
const A2_PARAMS: number[] = [0.12, 3];
/** 1505103 開不敗 (A3): share of a teammate's ending 好活當賞 converted to 緋英. */
const A3_RATIO = 0.5;
/** 150507 落英•散者皆憶 (technique): [ATK scaling, 好活當賞 gained]. */
const TECH_PARAMS: number[] = [1, 20];
const ELATION_ENERGY = 5;
const ELATION_BASE_LEVEL = 10;
const SYNC_CAP = 100;
const E1_BANGER = 10;
const E1_RES_PEN = 0.2;
const E2_CD = 0.36;
const E4_DEF_IGNORE = 0.15;
const E6_MERRYMAKE = 0.15;
const E6_MERRY_PER_100 = 0.02;
const E6_MERRY_MAX_STEPS = 10;
const E6_ENERGY = 120;
const E6_ULT_PERIOD = 4;
const FU_TOUGHNESS = 10;
const ELATION_SKILL_TOUGHNESS = 20;

interface FeiyingState {
  /** Energy accumulated toward the 240-cost 狐狸老師 follow-up. */
  energyAcc: number;
  /** Guard against re-entering the follow-up pump. */
  foxyBusy: boolean;
  /** Ultimates cast this battle (E6: first and every 4 further ones restore 120 Energy). */
  ultCount: number;
  /** Overflow Energy banked by 歡愉萬相★書中折花 (cap 60 / 240). */
  overflowEnergy: number;
  /** Guard skipping the overflow bank while the refund is applied. */
  refunding: boolean;
  /** Ascension: the next Ultimate is boosted (480 絕活共賞 accumulated). */
  ascendBoost: boolean;
  /** Ascension: 絕活共賞 accumulated toward the next boost. */
  bangerAcc: number;
  /** A3 開不敗: last seen 好活當賞 stacks of each teammate. */
  teamBanger: Record<string, number>;
  /** Guard against re-entering the team snapshot. */
  syncing: boolean;
  started: boolean;
}

export function feiyingKit(char: CharacterData): Kit {
  const id = FEIYING_KIT_ID;
  const el: Element = 'Physical';

  const stateOf = (ctx: Ctx, self: number): FeiyingState => modState<FeiyingState>(ctx, self, id);

  /** Skill level with the eidolon bumps (E3: ult +2, basic +1; E5: skill +2, talent +2). */
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };

  /** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
  const elationLv = (ctx: Ctx, self: number): number => {
    const e = eid(ctx, self);
    return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
  };

  /** 【狐狸老師】 follow-up attack: all enemies, VULN (A2), Elation while holding 好活當賞 (at 絕活共賞). */
  const doFoxy = (ctx: Ctx, self: number): void => {
    const l = lv(ctx, self, 'talent');
    const name = '狐狸老師';
    const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
    ctx.note(`青春•韶華無限：累積 240 能量，${name} 發動追加攻擊`);
    if (foes.length) {
      ctx.attack(self, foes, { element: el, kind: 'fua', scaling: { ATK: sv(char, 'talent', l, 0) }, toughness: FU_TOUGHNESS, name }, 'fua', name);
      // A2 行裁斷: the follow-up applies 易傷 +12% for 3 turns.
      for (const t of foes) {
        if (ctx.alive(t)) ctx.apply(t, { id: FOXY_VULN, name: '行裁斷', kind: 'debuff', stats: { VULN: A2_PARAMS[0] }, turns: A2_PARAMS[1] }, self);
      }
      // 持有好活當賞時：追加攻擊對敵方全體造成 #2 物理歡愉傷害.
      if (certifiedBangerOf(ctx, self) > 0) {
        const p = certifiedBangerOf(ctx, self);
        for (const t of ctx.enemiesOf(self)) {
          if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', l, 1), punchlines: p, name: `${name}·歡愉` });
        }
      }
    }
    ctx.restoreEnergy(self, Math.round(sv(char, 'talent', l, 3)), FOXY_REASON);
    // E1: 狐狸老師攻擊後額外觸發一次歡愉技.
    if (eid(ctx, self) >= 1 && ctx.alive(self)) {
      invokeElationSkill(ctx, self, certifiedBangerOf(ctx, self), { inAhaInstant: false, extraAhaTurn: false });
    }
  };

  /** Drain the 240-energy accumulator into 狐狸老師 follow-ups (re-entrancy safe). */
  const pumpFoxy = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.foxyBusy || !ctx.alive(self)) return;
    const need = Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 2));
    if (need <= 0) return;
    st.foxyBusy = true;
    try {
      let guard = 0;
      while (st.energyAcc >= need - 1e-9 && guard++ < 30 && ctx.alive(self)) {
        st.energyAcc -= need;
        doFoxy(ctx, self);
      }
      if (st.energyAcc < 0) st.energyAcc = 0;
    } finally {
      st.foxyBusy = false;
    }
  };

  /** A3 開不敗: when a teammate's 好活當賞 ends, convert 50% (E2: +100% of that) into 緋英's own. */
  const syncTeamBanger = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (st.syncing) return;
    st.syncing = true;
    try {
      const e2 = eid(ctx, self) >= 2;
      for (let i = 0; i < ctx.count(); i++) {
        const d = ctx.def(i);
        if (i === self || d.side !== 'ally' || d.summon || d.memosprite) continue;
        const key = String(i);
        const cur = certifiedBangerOf(ctx, i);
        const prev = st.teamBanger[key] ?? 0;
        st.teamBanger[key] = cur;
        if (prev > 0 && cur <= 0 && ctx.alive(self)) {
          const base = Math.floor(prev * A3_RATIO);
          const gain = base + (e2 ? base : 0);
          if (gain > 0) {
            ctx.note(`開不敗：隊友的好活當賞結束，${ctx.def(self).name} 轉化 ${gain} 點`);
            addCertifiedBanger(ctx, self, gain, self, { fromShare: true });
          }
        }
      }
    } finally {
      st.syncing = false;
    }
  };

  /** 課業•突擊檢查: 50–140% ATK Physical, 20 Energy, +1 SP. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', l, 0) }, toughness: 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
    },
  };

  /** 風紀•尺出繚判: main 150–375% + adjacent 75–187.5% ATK, +10 笑點; holding 好活當賞 → +Elation (#7). */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = lv(ctx, self, 'skill');
      const name = '風紀•尺出繚判';
      ctx.attack(self, t, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 1) }, toughness: 20, name }, 'skill', name);
      const adj = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      for (const a of adj) {
        ctx.attack(self, a, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 2) }, toughness: 10, name: `${name}·相鄰` }, 'skill', `${name}·相鄰`);
      }
      ctx.addPunchlines(Math.round(sv(char, 'skill', l, 3)), self);
      // 持有好活當賞時：對受到攻擊的敵方目標（主目標與相鄰）造成 #7 物理歡愉傷害.
      if (certifiedBangerOf(ctx, self) > 0) {
        const tl = lv(ctx, self, 'talent');
        const p = certifiedBangerOf(ctx, self);
        for (const x of [t, ...adj]) {
          if (ctx.alive(x)) ctx.hit(self, x, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', tl, 6), punchlines: p, name: '青春•韶華無限·戰技' });
        }
      }
    },
  };

  /** 劍歌•神鬼無赦: AoE 80–200% + 5 random hits 72–144% ATK; holding 好活當賞 → AoE / random Elation (P ≥ max Energy). */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      const tl = lv(ctx, self, 'talent');
      const tier = getAhaAscension(ctx);
      // 歡愉萬相★書中折花: the next Ultimate after 480 絕活共賞 is ×(1 + 75% / 150%).
      const boost = tier > 0 && st.ascendBoost ? 1 + ASCEND[tier - 1][0] : 1;
      st.ascendBoost = false;
      const held = certifiedBangerOf(ctx, self) > 0;
      const name = '劍歌•神鬼無赦';
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      const randomTargets: number[] = [];
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 0) * boost }, toughness: 20, name }, 'ult', name);
        // A1 瞰眾樂: 3+/2/1 enemies → +1/+2/+4 random hits.
        const n = foes.length;
        const bonus = n >= 3 ? A1_PARAMS[1] : n === 2 ? A1_PARAMS[2] : n === 1 ? A1_PARAMS[3] : 0;
        const hits = Math.round(sv(char, 'ult', l, 1)) + bonus;
        for (let k = 0; k < hits; k++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          randomTargets.push(t);
          ctx.hit(self, t, { element: el, kind: 'ult', scaling: { ATK: sv(char, 'ult', l, 2) * boost }, toughness: 5, name: `${name}·彈射` });
        }
      }
      // 持有好活當賞時的天賦歡愉傷害：至少計入等同於能量上限的好活當賞.
      if (held && foes.length) {
        const p = Math.max(certifiedBangerOf(ctx, self), ctx.def(self).maxEnergy);
        const ae = sv(char, 'talent', tl, 5) * boost;
        for (const t of ctx.enemiesOf(self)) {
          if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: ae, punchlines: p, name: '青春•韶華無限·終結技' });
        }
        const re = sv(char, 'talent', tl, 7) * boost;
        for (const t of randomTargets) {
          if (ctx.alive(t)) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: re, punchlines: p, name: '青春•韶華無限·彈射' });
        }
      }
      // 歡愉萬相★書中折花: refund banked overflow Energy; the refund does not trigger the Talent's 好活當賞 gain.
      if (st.overflowEnergy > 0) {
        const refund = st.overflowEnergy;
        st.overflowEnergy = 0;
        st.refunding = true;
        try {
          ctx.restoreEnergy(self, refund, OVERFLOW_REASON);
        } finally {
          st.refunding = false;
        }
      }
      // E6: after the first Ultimate — and every 4 further Ultimates — restore a fixed 120 Energy.
      st.ultCount += 1;
      if (eid(ctx, self) >= 6 && (st.ultCount === 1 || (st.ultCount - 1) % E6_ULT_PERIOD === 0)) {
        ctx.restoreEnergy(self, E6_ENERGY, E6_REASON);
      }
    },
  };

  /** 落英•散者皆憶: AoE 100% ATK Physical (Toughness 20) + 20 好活當賞. */
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '落英•散者皆憶',
    use: (ctx, self) => {
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'technique', scaling: { ATK: TECH_PARAMS[0] }, toughness: 20, name: '落英•散者皆憶' }, 'technique', '落英•散者皆憶');
      }
      addCertifiedBanger(ctx, self, TECH_PARAMS[1], self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): FeiyingState => ({
      energyAcc: 0,
      foxyBusy: false,
      ultCount: 0,
      overflowEnergy: 0,
      refunding: false,
      ascendBoost: false,
      bangerAcc: 0,
      teamBanger: {},
      syncing: false,
      started: false,
    }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const foes = ctx.enemiesOf(self);
      const out: ActionCommand[] = foes.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) for (const t of foes) out.push({ ability: 'skill', targets: [t] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (!foes.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) return { ability: 'skill', targets: [foes[0]] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    stats: (ctx, self): Stats => {
      const e = eid(ctx, self);
      const out: Stats = { CR: A1_PARAMS[0] };
      if (e >= 1) out.RES_PEN = E1_RES_PEN;
      if (e >= 2) out.CD = E2_CD;
      return out;
    },
    statsFrom: (ctx, self, pool): Stats | undefined => {
      const out: Stats = {};
      // 天賦: 歡愉度 += 暴擊傷害 × 20% (#5).
      const cd = pool.CD ?? 0;
      const elAdd = cd * sv(char, 'talent', lv(ctx, self, 'talent'), 4);
      if (elAdd > 0) out.ELATION = elAdd;
      // E6: 歡愉傷害增笑 +15%, +2% per 100 好活當賞 held (max 1000 counted).
      if (eid(ctx, self) >= 6) {
        const banger = certifiedBangerOf(ctx, self);
        out.MERRYMAKE = E6_MERRYMAKE + E6_MERRY_PER_100 * Math.min(E6_MERRY_MAX_STEPS, Math.floor(banger / 100 + 1e-9));
      }
      return Object.keys(out).length ? out : undefined;
    },
    modifyHit: (ctx, self, mods) => {
      let ignore = 0;
      if (eid(ctx, self) >= 4) ignore += E4_DEF_IGNORE; // E4 花田，遭惡徒摘落
      const tier = getAhaAscension(ctx);
      if (tier > 0) ignore += ASCEND[tier - 1][1]; // 歡愉萬相★書中折花
      if (ignore > 0) mods.defIgnore += ignore;
    },
    elationSkill: (ctx, self, punchlines) => {
      const l = elationLv(ctx, self);
      const row = ELATION_SKILL[Math.max(1, Math.min(ELATION_SKILL.length, l)) - 1];
      const name = '緋色•不樂即斬';
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        ctx.attack(self, foes, { element: el, kind: 'elation', elationScaling: row[1], punchlines, toughness: ELATION_SKILL_TOUGHNESS, name }, 'elation', name);
      }
      addCertifiedBanger(ctx, self, Math.round(row[0]) + (eid(ctx, self) >= 1 ? E1_BANGER : 0), self);
      ctx.gainEnergy(self, ELATION_ENERGY, `歡愉技·${name}`);
      return { name, targets: foes };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            for (let i = 0; i < ctx.count(); i++) {
              const d = ctx.def(i);
              if (i !== self && d.side === 'ally' && !d.summon && !d.memosprite) st.teamBanger[String(i)] = certifiedBangerOf(ctx, i);
            }
          }
          break;
        }
        case 'energy': {
          if (event.unit !== self) {
            syncTeamBanger(ctx, self);
            break;
          }
          const reason = event.reason ?? '';
          // 能量 → 好活當賞 (single conversion ≤ 100); the reverse sync and the ascension refund are skipped.
          if (event.amount > 0 && reason !== TALENT_REASON && reason !== OVERFLOW_REASON) {
            addCertifiedBanger(ctx, self, Math.min(SYNC_CAP, event.amount), self, { fromEnergySync: true });
          }
          // 累積能量 → 狐狸老師追加攻擊 (each gain counts at most 240).
          const need = Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 2));
          if (need > 0 && event.amount > 0) {
            st.energyAcc += Math.min(need, event.amount);
            pumpFoxy(ctx, self);
          }
          break;
        }
        case 'energyRestore': {
          if (event.unit !== self) break;
          // 歡愉萬相★書中折花: bank Energy overflow while the Elation path is ascended.
          const tier = getAhaAscension(ctx);
          if (tier > 0 && !st.refunding) {
            const excess = Math.max(0, event.attempted - event.gained);
            if (excess > 1e-9) {
              const cap = ASCEND[tier - 1][2];
              st.overflowEnergy = Math.min(cap, st.overflowEnergy + excess);
              ctx.touch(self);
            }
          }
          break;
        }
        case 'bangerGain': {
          const tier = event.unit === self ? getAhaAscension(ctx) : 0;
          if (tier > 0) {
            const need = Math.round(ASCEND[tier - 1][3]);
            st.bangerAcc += event.amount;
            while (st.bangerAcc >= need) {
              st.bangerAcc -= need;
              if (!st.ascendBoost) {
                st.ascendBoost = true;
                ctx.touch(self);
                ctx.note('歡愉萬相★書中折花：累積 480 點絕活共賞，下一次終結技傷害倍率提高');
              }
            }
          }
          syncTeamBanger(ctx, self);
          break;
        }
        case 'statusRemoved': {
          if (event.id === CERTIFIED_BANGER_ID && event.target !== self && ctx.alive(self)) {
            const d = ctx.def(event.target);
            if (d.side === 'ally' && !d.summon && !d.memosprite && event.prevStacks > 0) {
              st.teamBanger[String(event.target)] = 0;
              const base = Math.floor(event.prevStacks * A3_RATIO);
              const gain = base + (eid(ctx, self) >= 2 ? base : 0);
              if (gain > 0) {
                ctx.note(`開不敗：隊友的好活當賞結束，${ctx.def(self).name} 轉化 ${gain} 點`);
                addCertifiedBanger(ctx, self, gain, self, { fromShare: true });
              }
            }
          }
          syncTeamBanger(ctx, self);
          break;
        }
        case 'turnStart':
        case 'turnEnd':
        case 'beforeAttack':
        case 'afterAttack':
        case 'damage':
        case 'statusApplied':
        case 'ult':
        case 'elationSkill':
        case 'ahaInstantEnd':
        case 'abilityEnd':
          syncTeamBanger(ctx, self);
          break;
        default:
          break;
      }
    },
  };
}
