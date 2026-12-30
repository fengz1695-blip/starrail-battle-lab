import type { Ability, Ctx, Element, Kit, Stats } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { charIdOf, isTrailblazeFellowship } from './elation.ts';
import { atkHit, eid, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';

// -------------------------------------------------------------------------------------------------
// 姬子•啟行 Himeko • Nova (1510) — Erudition / Fire.
//
// Numbers that the generated character data does not carry (the Assist Skill and the two
// 同行協議 sub-skills, toughness splits) are copied below from the raw tables:
//   - Mar-7th StarRailRes `index_min/cht/character_skills.json`, revision 03907e798b…, skill ids
//     151008 (超頻粒子光束), 151009 (軌道殲滅脈衝), 151014 (最後一擊), 151022 (開拓，與你同行),
//     151025 (同行協議：裁決), 151026 (同行協議：殲破) and skill-tree nodes 1510101–1510103.
//   - HoYoLAB / biligame wiki page 「姬子•启行」 for the toughness values of the sub-skills.
//
// MODELLED APPROXIMATIONS (each is also marked "APPROXIMATION" where it is used):
//   1. Assist-skill auto rule. The engine has no "press the assist button" input, so this kit
//      fires 開拓，與你同行 automatically: an ally uses it right after its own turn action, Nova
//      uses it (free, A2) after each of her own turn actions and after her Ultimate.
//   2. The Ultimate's beam / pulse order is a fixed policy (dump 源能 first, pulse at the cap)
//      that reproduces the "最多" totals of the skill text; the designated enemy has no effect
//      (every instance is AoE or random), and the "enemies cannot lose more HP → strike at once"
//      clause of multi-phase bosses is not modelled.
//   3. The 同行協議 states are permanent once entered and may coexist, and are entered by the
//      assist that grants them (that cast's own attack precedes them); 殲破's Skill CRIT DMG part
//      cannot be given to teammates from inside a kit (it would need an aura in team.ts).
//   4. 領航旗語's "每個回合開始時" is read as the start of any unit's turn (both sides); the
//      Talent buff does not stack (it is refreshed by every Assist Skill cast).
//   5. The wiki's 能量=18 of the Assist Skill is modelled as Energy for Nova on every cast.
//   6. The technique's granted Skill cast spends no Skill Point and regenerates no Energy.
//   7. Toughness of the Pulse's random hits and of the final strike (not published).
// -------------------------------------------------------------------------------------------------

const FLAG = 'hnova:flag';
const TALENT = 'hnova:talent';
const TALENT_TEAM = 'hnova:talentTeam';
const VERDICT = 'hnova:verdict';
const DECIMATION = 'hnova:decimation';
/** Hit tag of every Assist Skill damage instance (E2 / E6 / 殲破 key off it). */
const ASSIST = 'assist';

/** 開拓，與你同行 (151022), level-major, level = Talent level (E5 +2): [AoE ally, hits ally, per hit ally, AoE Nova, hits Nova, per hit Nova]. */
const ASSIST_PARAMS: number[][] = [
  [0.8, 3, 0.12, 1, 4, 0.18],
  [0.88, 3, 0.132, 1.1, 4, 0.194],
  [0.96, 3, 0.144, 1.2, 4, 0.208],
  [1.04, 3, 0.156, 1.3, 4, 0.222],
  [1.12, 3, 0.168, 1.4, 4, 0.236],
  [1.2, 3, 0.18, 1.5, 4, 0.25],
  [1.3, 3, 0.195, 1.625, 4, 0.2675],
  [1.4, 3, 0.21, 1.75, 4, 0.285],
  [1.5, 3, 0.225, 1.875, 4, 0.3025],
  [1.6, 3, 0.24, 2, 4, 0.32],
  [1.68, 3, 0.252, 2.1, 4, 0.334],
  [1.76, 3, 0.264, 2.2, 4, 0.348],
  [1.84, 3, 0.276, 2.3, 4, 0.362],
  [1.92, 3, 0.288, 2.4, 4, 0.376],
  [2, 3, 0.3, 2.5, 4, 0.39],
];
/** 同行協議：裁決 (151025) params 8–10: [Nova DMG +, teammate Ultimates needed, Nova Ultimate DMG +]. */
const VERDICT_PARAMS: number[][] = [
  [0.5, 2, 0.5], [0.55, 2, 0.55], [0.6, 2, 0.6], [0.65, 2, 0.65], [0.7, 2, 0.7],
  [0.75, 2, 0.75], [0.8125, 2, 0.8125], [0.875, 2, 0.875], [0.9375, 2, 0.9375], [1, 2, 1],
  [1.05, 2, 1.05], [1.1, 2, 1.1], [1.15, 2, 1.15], [1.2, 2, 1.2], [1.25, 2, 1.25],
];
/** 同行協議：殲破 (151026) params 8–10: [all allies CRIT DMG +, charge needed, Skill CRIT DMG +]. */
const DECIMATION_PARAMS: number[][] = [
  [0.5, 9, 0.5], [0.55, 9, 0.55], [0.6, 9, 0.6], [0.65, 9, 0.65], [0.7, 9, 0.7],
  [0.75, 9, 0.75], [0.8125, 9, 0.8125], [0.875, 9, 0.875], [0.9375, 9, 0.9375], [1, 9, 1],
  [1.05, 9, 1.05], [1.1, 9, 1.1], [1.15, 9, 1.15], [1.2, 9, 1.2], [1.25, 9, 1.25],
];
/** 同行協議：殲破: Skill CRIT DMG bonus at Talent level `l` (also read by the team aura in `team.ts`). */
export function decimationSkillCd(l: number): number {
  return DECIMATION_PARAMS[Math.min(DECIMATION_PARAMS.length, Math.max(1, l)) - 1][2];
}
/**
 * Which 開拓同行 character grants which protocol (wiki table 「开拓，与你同行」 / miyoushe 適用角色):
 * 裁決 — 開拓者•記憶, 丹恆, 丹恆•飲月, 丹恆•騰荒, 星期日; 殲破 — 三月七•存護, 三月七•巡獵, 長夜月, 瓦爾特, 姬子.
 */
const VERDICT_USERS = new Set(['8007', '8008', '1002', '1213', '1414', '1313']);
const DECIMATION_USERS = new Set(['1001', '1224', '1413', '1004', '1003']);

/** 151022 params 8: extra Assist Skills cast by the special effects, per battle (E1: +1). */
const EXTRA_CASTS_BASE = 2;
/** Skill-tree node 1510101 (A2 人類該向何處去): Energy restored at turn start when uses are at the cap. */
const A2_ENERGY = 5;
/** Skill-tree node 1510103 (A6 銀軌在曠古中靜默) params [3, 3, 0.3]. */
const A6_SOURCE_ON_ULT = 3;
const A6_PULSE_THRESHOLD = 3;
const A6_PULSE_RANDOM_BONUS = 0.3;
/** E6: extra all-enemy hit of a Pulse launched at 6 源能 (160% ATK). */
const E6_PULSE_BONUS_MULT = 1.6;
/** Number of 超頻粒子光束 uses of one Ultimate. */
const BEAMS = 6;

// Toughness. Beam and Pulse AoE: 2 each (wiki 削韌值). The wiki gives no split for the Pulse's
// random hits nor the final strike; APPROXIMATION: 2 per random hit (the Pulse's own value) and 4
// per final-strike hit, which makes the maximum sequence sum to the listed Ultimate total (48).
const TOUGH_BEAM = 2;
const TOUGH_PULSE = 2;
const TOUGH_FINAL = 4;
// Assist Skill 削韌值 群攻10/单攻5 (wiki).
const TOUGH_ASSIST_AOE = 10;
const TOUGH_ASSIST_HIT = 5;
/**
 * Energy of the Assist Skill. The wiki lists 能量=18 for 開拓，與你同行; APPROXIMATION (reading):
 * "使用助戰技視為姬子•啟行施放了戰技", so Nova regenerates it on every Assist Skill cast, whoever
 * used it. The ally user separately restores the Talent's 4 Energy.
 */
const ASSIST_ENERGY = 18;

interface HimekoNovaState {
  /** 境界【拓星視界】 open (closes when Nova is down). */
  open: boolean;
  /** Assist-skill uses per ally unit index (cap 1, E2: 2). */
  uses: Record<string, number>;
  /** 源能 (cap 3, E6: 6); persists between Ultimates. */
  source: number;
  /** Remaining turns of 領航旗語 (−1 at Nova's own turn start). */
  flagTurns: number;
  /** Technique 拓星巡航 was cast: 1 Skill at the start of every wave. */
  tech: boolean;
  /** The Talent buff (RES PEN / CRIT DMG / ignore Weakness) has been gained. */
  talent: boolean;
  /** 同行協議：裁決 active. */
  verdict: boolean;
  /** Teammate Ultimates cast since the last 裁決 trigger. */
  ultsSeen: number;
  /** 同行協議：殲破 active. */
  decimation: boolean;
  /** 殲破 charge (triggers at 9, E1: 6). */
  charge: number;
  /** Extra Assist Skills cast by the protocols since the last Ultimate (cap 2, E1: 3). */
  extraCasts: number;
  /** Re-entrancy guard while an Assist Skill is resolving. */
  busy: number;
  /** The Assist Skill being resolved gains no 殲破 charge (protocol-triggered cast). */
  noCharge: boolean;
  /** Allies whose next turn is the extra turn granted by A4 (keyed by unit index). */
  extraPending: Record<string, boolean>;
  /** Allies currently taking an extra turn that was granted by an Assist Skill. */
  extraActive: Record<string, boolean>;
  /** Last turnSeq in which Nova activated her own free A2 Assist Skill via manual window. */
  manualNovaTurnSeq?: number;
}

/**
 * 姬子•啟行 Himeko • Nova (1510) — Erudition / Fire. While she is on the field the domain 拓星視界
 * lets every ally call 「拓星者」 with the Assist Skill 開拓，與你同行; every use counts as Nova
 * casting a Skill (RES PEN / CRIT DMG, ignore Weakness). The Skill restores all uses and raises
 * 領航旗語; the Ultimate fires 6 超頻粒子光束 and 源能-powered 軌道殲滅脈衝, then the final strike.
 */
export function himekoNovaKit(char: CharacterData): Kit {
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
  const stateOf = (ctx: Ctx, self: number): HimekoNovaState => modState<HimekoNovaState>(ctx, self, id);
  const isAllyCharacter = (ctx: Ctx, u: number): boolean => ctx.def(u).side === 'ally' && !ctx.def(u).summon;
  const useCap = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 2 ? 2 : 1);
  const sourceCap = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 6 ? 6 : Math.round(sv(char, 'ult', lv(ctx, self, 'ult'), 7)));
  const extraCastCap = (e: number): number => EXTRA_CASTS_BASE + (e >= 1 ? 1 : 0);
  const usesOf = (st: HimekoNovaState, u: number): number => st.uses[String(u)] ?? 0;
  const setUses = (st: HimekoNovaState, cap: number, u: number, n: number): void => {
    st.uses[String(u)] = Math.max(0, Math.min(cap, n));
  };
  const param = (params: number[][], l: number, v: number): number => svp(params, Math.min(15, Math.max(1, l)), v);

  /** Talent: open 拓星視界 and give every ally the full assist-use count. */
  const openDomain = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.open = true;
    const cap = useCap(ctx, self);
    for (const a of ctx.alliesOf(self)) setUses(st, cap, a, cap);
  };

  /** Take 領航旗語 off every unit (expired, or Nova is down). */
  const removeFlag = (ctx: Ctx): void => {
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, FLAG);
  };
  const syncFlag = (ctx: Ctx, remaining: number): void => {
    for (let i = 0; i < ctx.count(); i++) {
      const s = ctx.status(i, FLAG);
      if (s && s.remaining !== remaining) {
        s.remaining = remaining;
        ctx.touch(i);
      }
    }
  };

  /** 升起領航的烽火: restore all assist uses and gain 領航旗語 for 3 of Nova's turns. */
  const castSignal = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    openDomain(ctx, self);
    const l = lv(ctx, self, 'skill');
    st.flagTurns = Math.round(sv(char, 'skill', l, 1));
    const dmg = sv(char, 'skill', l, 0);
    for (const ally of ctx.alliesOf(self)) {
      ctx.apply(ally, { id: FLAG, name: '領航旗語', kind: 'buff', stats: { DMG_P: dmg }, turns: st.flagTurns, manualTurns: true }, self);
    }
    ctx.note(`領航旗語 ${st.flagTurns} 回合：我方全體傷害提高 ${(dmg * 100).toFixed(1)}%，助戰技使用次數已恢復`);
  };

  /** Talent reward of an Assist Skill cast: counts as Nova casting a Skill (E4: RES PEN for all allies). */
  const grantTalent = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const l = lv(ctx, self, 'talent');
    const resPen = sv(char, 'talent', l, 1);
    const e = eid(ctx, self);
    st.talent = true;
    ctx.apply(self, { id: TALENT, name: '共赴灼熱的遠征', kind: 'buff', stats: { RES_PEN: resPen + (e >= 4 ? 0.1 : 0), CD: sv(char, 'talent', l, 0) }, durationLabel: '拓星視界期間' }, self);
    if (e >= 4) {
      for (const ally of ctx.alliesOf(self)) {
        if (ally !== self) ctx.apply(ally, { id: TALENT_TEAM, name: '共赴灼熱的遠征（同行）', kind: 'buff', stats: { RES_PEN: resPen }, durationLabel: '拓星視界期間' }, self);
      }
    }
  };

  /**
   * Cast 開拓，與你同行 through 「拓星者」. `user` is the ally spending a use, or Nova herself
   * (A2: her use is free). `free` marks the 無消耗 casts forced by the 同行協議 states.
   */
  const castAssist = (ctx: Ctx, self: number, user: number, free: boolean): void => {
    const st = stateOf(ctx, self);
    if (st.busy > 0 || !st.open || !ctx.alive(self) || !ctx.alive(user)) return;
    const own = user === self;
    const left = usesOf(st, user);
    if (!own && !free && left <= 0) return;
    const e = eid(ctx, self);
    st.busy += 1;
    const outerNoCharge = st.noCharge;
    if (free) st.noCharge = true;
    try {
      if (!own && !free) setUses(st, useCap(ctx, self), user, left - 1);
      const enemies = ctx.enemiesOf(self);
      ctx.emit({ type: 'assistSkill', unit: user, owner: self, targets: enemies });
      const l = lv(ctx, self, 'talent');
      // E1: Nova's own cast has one more extra damage instance (4 → 5).
      const aoe = param(ASSIST_PARAMS, l, own ? 3 : 0);
      const hits = Math.round(param(ASSIST_PARAMS, l, own ? 4 : 1)) + (own && e >= 1 ? 1 : 0);
      const each = param(ASSIST_PARAMS, l, own ? 5 : 2);
      const name = own ? '開拓，與你同行（姬子•啟行）' : '開拓，與你同行';
      // 使用助戰技視為姬子•啟行施放了戰技: she gains the Talent buff first, so this cast's own
      // attack already benefits (RES PEN / CRIT DMG / ignore Weakness). APPROXIMATION: the buff
      // does not stack; every cast refreshes it.
      grantTalent(ctx, self);
      if (enemies.length) {
        ctx.attack(self, enemies, atkHit(el, 'skill', aoe, TOUGH_ASSIST_AOE, { tags: [ASSIST], name }), 'skill', name);
        for (let k = 0; k < hits; k++) {
          const t = randomFoe(ctx, self);
          if (t < 0) break;
          ctx.attack(self, t, atkHit(el, 'skill', each, TOUGH_ASSIST_HIT, { tags: [ASSIST], name: `${name}·隨機` }), 'skill', `${name}·隨機`);
        }
      }
      ctx.gainEnergy(self, ASSIST_ENERGY, '助戰技');
      // E6: 1 源能 whenever an ally uses or triggers the Assist Skill.
      if (e >= 6) st.source = Math.min(sourceCap(ctx, self), st.source + 1);
    // APPROXIMATION: entered by the assist that grants them (after its own attack); both states
    // are permanent and may coexist.
    if (!own) {
      // Talent: the ally restores 4 Energy.
        ctx.restoreEnergy(user, Math.round(sv(char, 'talent', l, 2)), '天賦·共赴灼熱的遠征');
        const uid = charIdOf(ctx, user);
        // 特殊效果: a 開拓同行 user enters one of the protocols, depending on who it is.
        if (VERDICT_USERS.has(uid)) {
          if (!st.verdict) ctx.note('進入【同行協議：裁決】');
          st.verdict = true;
          ctx.apply(self, { id: VERDICT, name: '同行協議：裁決', kind: 'buff', stats: { DMG_P: param(VERDICT_PARAMS, l, 0) }, durationLabel: '持續至戰鬥結束' }, self);
        }
        if (DECIMATION_USERS.has(uid)) {
          if (!st.decimation) ctx.note('進入【同行協議：殲破】');
          st.decimation = true;
          for (const ally of ctx.alliesOf(self)) ctx.apply(ally, { id: DECIMATION, name: '同行協議：殲破', kind: 'buff', stats: { CD: param(DECIMATION_PARAMS, l, 0) }, durationLabel: '持續至戰鬥結束' }, self);
        }
        // A4 列車的脈搏在轟鳴 (E2: every ally): the user immediately gains an extra turn; an extra
        // turn that was itself granted by an Assist Skill does not trigger this again.
        const key = String(user);
        if (!st.extraActive[key] && (e >= 2 || isTrailblazeFellowship(uid))) {
          ctx.extraTurn(user);
          st.extraPending[key] = true;
          ctx.note(`${ctx.def(user).name} 獲得助戰技額外回合`);
        }
      }
    } finally {
      st.noCharge = outerNoCharge;
      st.busy -= 1;
    }
    settleCharge(ctx, self);
  };

  /** One protocol-forced, 無消耗 Assist Skill cast by Nova (limited per battle, refreshed by her Ultimate). */
  const tryExtraCast = (ctx: Ctx, self: number): boolean => {
    const st = stateOf(ctx, self);
    if (st.busy > 0 || !st.open || !ctx.alive(self) || st.extraCasts >= extraCastCap(eid(ctx, self))) return false;
    st.extraCasts += 1;
    castAssist(ctx, self, self, true);
    return true;
  };

  /** 殲破: a full charge is consumed for a free Assist Skill cast. */
  const settleCharge = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.decimation || st.busy > 0 || !ctx.alive(self)) return;
    const need = Math.round(param(DECIMATION_PARAMS, lv(ctx, self, 'talent'), 1)) - (eid(ctx, self) >= 1 ? 3 : 0);
    if (st.charge < need) return;
    st.charge = 0;
    ctx.note('殲破充能已滿，姬子•啟行發動 1 次無消耗助戰技');
    tryExtraCast(ctx, self);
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

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self) => castSignal(ctx, self),
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const e = eid(ctx, self);
      const l = lv(ctx, self, 'ult');
      const cap = sourceCap(ctx, self);
      const beamMult = sv(char, 'ult', l, 0);
      const beamGain = Math.round(sv(char, 'ult', l, 1)) + (e >= 6 ? 1 : 0);
      const pulseAoe = sv(char, 'ult', l, 2);
      const pulseEach = sv(char, 'ult', l, 4);
      const finalHits = Math.round(sv(char, 'ult', l, 5));
      const finalEach = sv(char, 'ult', l, 6);
      // The designated target only names the Ultimate in the log: every instance is AoE or random.
      const mark = targets[0] ?? ctx.enemiesOf(self)[0];
      ctx.note(`操控「拓星者」${mark !== undefined ? `，指定目標 ${ctx.def(mark).name}` : ''}：6 次【超頻粒子光束】`, { source: st.source });
      // A6: casting the Ultimate grants 3 源能; the protocols' extra-cast count refreshes.
      st.source = Math.min(cap, st.source + A6_SOURCE_ON_ULT);
      st.extraCasts = 0;

      const beam = (): void => {
        const enemies = ctx.enemiesOf(self);
        if (!enemies.length) return;
        ctx.attack(self, enemies, atkHit(el, 'ult', beamMult, TOUGH_BEAM, { tags: ['ult', 'beam'] }), 'ult', '超頻粒子光束');
        st.source = Math.min(cap, st.source + beamGain);
      };
      // The Pulse consumes ALL 源能: one AoE hit; with more than 1 point, 1 random-enemy hit per
      // point consumed (the "最多" totals 381%/126% = 6 beams + 3 pulses of 3 + final strike).
      const pulse = (): void => {
        const n = st.source;
        if (n < 1) return;
        st.source = 0;
        const enemies = ctx.enemiesOf(self);
        if (!enemies.length) return;
        ctx.attack(self, enemies, atkHit(el, 'ult', pulseAoe, TOUGH_PULSE, { tags: ['ult', 'pulse'] }), 'ult', '軌道殲滅脈衝');
        if (n >= 2) {
          // A6: launched at 3+ 源能, the random-enemy multiplier rises by 30%.
          const each = pulseEach * (n >= A6_PULSE_THRESHOLD ? 1 + A6_PULSE_RANDOM_BONUS : 1);
          for (let k = 0; k < n; k++) {
            const t = randomFoe(ctx, self);
            if (t < 0) break;
            ctx.attack(self, t, atkHit(el, 'ult', each, TOUGH_PULSE, { tags: ['ult', 'pulse'] }), 'ult', '軌道殲滅脈衝·隨機');
          }
        }
        // E6: launched at 6 源能, one extra 160% ATK Fire hit on all enemies.
        if (e >= 6 && n >= 6) ctx.attack(self, enemies, atkHit(el, 'ult', E6_PULSE_BONUS_MULT, TOUGH_PULSE, { tags: ['ult', 'pulse'] }), 'ult', '軌道殲滅脈衝·殲星');
      };
      // APPROXIMATION (player choice): spend the opening 源能 first, then Pulse whenever the cap
      // would waste a beam's gain; the remaining 源能 is fired when the beams run out.
      if (st.source >= 2) pulse();
      for (let k = 0; k < BEAMS; k++) {
        if (!ctx.enemiesOf(self).length) break;
        beam();
        if (st.source >= cap && k < BEAMS - 1) pulse();
      }
      if (ctx.enemiesOf(self).length) pulse();
      // 最後一擊: 3 hits on random enemies.
      for (let k = 0; k < finalHits; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.attack(self, t, atkHit(el, 'ult', finalEach, TOUGH_FINAL, { tags: ['ult', 'final'] }), 'ult', '最後一擊');
      }
      ctx.note(`終結技結束，剩餘【源能】${st.source}`);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    // The generated data carries the maze-attack placeholder (151006 攻擊) here; the real technique is 151007.
    name: '拓星巡航',
    use: (ctx, self) => {
      // 進入戰鬥後，每個波次開始時立即施放1次戰技 (later waves: `waveStart` below).
      // APPROXIMATION: the granted Skill cast neither spends a Skill Point nor regenerates Energy.
      stateOf(ctx, self).tech = true;
      castSignal(ctx, self);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): HimekoNovaState => ({
      open: false, uses: {}, source: 0, flagTurns: 0, tech: false, talent: false,
      verdict: false, ultsSeen: 0, decimation: false, charge: 0, extraCasts: 0, busy: 0, noCharge: false,
      extraPending: {}, extraActive: {},
    }),
    abilities: { basic, skill, ult, technique },
    assistOptions: (ctx, self) => {
      const st = stateOf(ctx, self);
      if (!st.open || st.busy > 0 || !ctx.alive(self) || !ctx.enemiesOf(self).length) return [];
      const out: { unit: number; owner: number; ability: string; targets: number[] }[] = [];
      for (const a of ctx.alliesOf(self)) {
        if (!ctx.alive(a) || usesOf(st, a) <= 0) continue;
        if (a === self && st.manualNovaTurnSeq === ctx.st.turnSeq) continue;
        out.push({ unit: a, owner: self, ability: '開拓，與你同行', targets: [] });
      }
      return out;
    },
    executeAssist: (ctx, self, cmd) => {
      const st = stateOf(ctx, self);
      if (cmd.unit === self) st.manualNovaTurnSeq = ctx.st.turnSeq;
      castAssist(ctx, self, cmd.unit, false);
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [ctx.enemiesOf(self)[0]] }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      // Re-raise 領航旗語 once it has lapsed.
      if (ctx.st.sp >= 1 && stateOf(ctx, self).flagTurns <= 0) return { ability: 'skill', targets: [enemies[0]] };
      return { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self): Stats | undefined => (eid(ctx, self) >= 6 ? { Fire_RES_PEN: 0.2 } : undefined),
    // Talent: her attacks ignore Weakness when reducing Toughness (every hit is Fire, so a break
    // she causes always triggers the Fire Weakness Break effect).
    toughnessWeakness: (ctx, self) => {
      const st = stateOf(ctx, self);
      return st.open && st.talent;
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (!ctx.isEnemy(target) || hit.kind === 'break' || hit.kind === 'dot') return;
      const st = stateOf(ctx, self);
      const e = eid(ctx, self);
      const assist = hit.tags?.includes(ASSIST) === true;
      // E2: Ultimate and Assist Skill DMG ×130%.
      if (e >= 2 && (hit.kind === 'ult' || assist)) mods.finalDmg += 0.3;
      // E6: Assist Skill DMG +75%.
      if (e >= 6 && assist) mods.dmgBoost += 0.75;
      // 同行協議：裁決: her Ultimate DMG additionally up (the all-type part is the status).
      if (st.verdict && hit.kind === 'ult') mods.dmgBoost += param(VERDICT_PARAMS, lv(ctx, self, 'talent'), 2);
      // 同行協議：殲破: all allies' Skill CRIT DMG additionally up via `aura:1510protocol` in `team.ts`
      // (keep fallback when running outside `buildTeamDefs`).
      if (st.decimation && hit.kind === 'skill' && !ctx.def(self).modules?.some((m) => m.id === 'aura:1510protocol')) {
        mods.critDmg += param(DECIMATION_PARAMS, lv(ctx, self, 'talent'), 2);
      }
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        // Talent: 拓星視界 opens and every ally gains the assist-use count.
        if (ctx.alive(self)) openDomain(ctx, self);
        return;
      }
      if (event.type === 'waveStart') {
        if (st.tech && ctx.alive(self)) castSignal(ctx, self);
        return;
      }
      if (event.type === 'unitDown' && event.unit === self) {
        // Off the field: the domain (and 領航旗語) ends.
        st.open = false;
        st.flagTurns = 0;
        removeFlag(ctx);
        return;
      }
      if (event.type === 'turnStart') {
        const key = String(event.unit);
        if (event.extra && st.extraPending[key]) {
          delete st.extraPending[key];
          st.extraActive[key] = true;
        }
        if (ctx.alive(self) && st.open) {
          if (event.unit === self) {
            // 領航旗語 lasts 3 turns, −1 at Nova's own turn start.
            if (st.flagTurns > 0) {
              st.flagTurns -= 1;
              if (st.flagTurns <= 0) removeFlag(ctx);
              else syncFlag(ctx, st.flagTurns);
            }
            // A2: at turn start, uses at the cap restore 5 Energy.
            if (usesOf(st, self) >= useCap(ctx, self)) ctx.restoreEnergy(self, A2_ENERGY, '行跡·人類該向何處去');
          }
          // 領航旗語: at the start of every turn, each ally regains 1 use (E2: 2).
          // APPROXIMATION: "每個回合開始時" is read as the start of any unit's turn, both sides.
          if (st.flagTurns > 0) {
            const cap = useCap(ctx, self);
            const gain = 1 + (eid(ctx, self) >= 2 ? 1 : 0);
            for (const a of ctx.alliesOf(self)) setUses(st, cap, a, usesOf(st, a) + gain);
          }
        }
        return;
      }
      if (event.type === 'turnEnd') {
        delete st.extraActive[String(event.unit)];
        return;
      }
      if (!ctx.alive(self) || !st.open) return;
      if (ctx.assistMode !== 'manual' && event.type === 'afterAction' && st.busy === 0 && isAllyCharacter(ctx, event.unit) && ctx.alive(event.unit)) {
        // Auto rule (when `assistMode === 'auto'`): the unit uses 開拓，與你同行 right after its turn
        // action — allies spend a use; Nova's own cast is free (A2).
        if (usesOf(st, event.unit) > 0) castAssist(ctx, self, event.unit, false);
        return;
      }
      if (event.type === 'abilityEnd' && event.kind === 'ult' && st.busy === 0) {
        if (event.unit === self) {
          if (ctx.assistMode !== 'manual') {
            if (usesOf(st, self) > 0) castAssist(ctx, self, self, false);
            return;
          }
          return;
        }
        // 同行協議：裁決: after N teammate Ultimates, one free Assist Skill (E1: N 2 → 1).
        if (st.verdict && isAllyCharacter(ctx, event.unit)) {
          st.ultsSeen += 1;
          const need = Math.round(param(VERDICT_PARAMS, lv(ctx, self, 'talent'), 1)) - (eid(ctx, self) >= 1 ? 1 : 0);
          if (st.ultsSeen >= need) {
            st.ultsSeen = 0;
            ctx.note('裁決：隊友終結技已滿，姬子•啟行發動 1 次無消耗助戰技');
            tryExtraCast(ctx, self);
          }
        }
        return;
      }
      // 同行協議：殲破: 1 charge per enemy target hit by the ally side (the forced cast itself
      // charges nothing). A charge filled during an Assist Skill resolves once that cast ends.
      if (event.type === 'afterAttack' && st.decimation && !st.noCharge && isAllyCharacter(ctx, event.unit)) {
        const hitTargets = event.targets.filter((t) => ctx.isEnemy(t)).length;
        if (hitTargets <= 0) return;
        const need = Math.round(param(DECIMATION_PARAMS, lv(ctx, self, 'talent'), 1)) - (eid(ctx, self) >= 1 ? 3 : 0);
        st.charge = Math.min(need, st.charge + hitTargets);
        if (st.busy === 0) settleCharge(ctx, self);
      }
    },
  };
}
