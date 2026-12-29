import type { Ability, Ctx, Kit, StatKey, Stats } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, eid, modState, randomFoe, skLevel, sv, svp, type SkillKind } from './helpers.ts';
import { certifiedBangerOf, charIdOf, getAhaAscension } from './elation.ts';

/**
 * 火花 Sparxie (1501, Elation, Fire) — version 4.0.
 *
 * Sources:
 *  - `char.skills` (generated data): Basic 啞火了嗎 150101, Skill 尖叫！火花花連線中 150102,
 *    Ultimate 萬我狂歡，鏡頭不要停 150103, Talent 幕後花手 150104.
 *  - Raw mar7th tables (`.cache/raw/mar7th/index_min/cht/character_skills.json`), copied below because the
 *    generated data does not carry them: enhanced Basic 百花齊放，勝者獨享！ 150108, 互動陷阱 150109,
 *    歡愉技 訊號溢出：好戲復刻！ 150120, 歡愉萬相★兔子戲法 150129, 秘技 流量變現 150107.
 *  - Skill Point costs / energies: Bilibili Wiki 火花 (Skill −1 SP, 互動陷阱 −1 SP, enhanced Basic
 *    Generation 40 and no Skill Point), cross-checked with the fandom wiki ("Sparxie").
 *
 * Resource glossary: 笑點 = Punchline (team pool, `ctx.st.punchlines`); 【好活當賞】 = Certified Banger
 * (`elation:banger`, granted to Aha Instant participants); 【爆點】 = Thrill (Sparxie's own Skill Point
 * substitute, kept in this kit's state).
 */

/** Raw mar7th table 150108 百花齊放，勝者獨享！ (enhanced Basic), levels 1–10: [designated enemy, adjacent targets] ATK multipliers. */
const BLOOM_TABLE: number[][] = [
  [0.5, 0.25], [0.6, 0.3], [0.7, 0.35], [0.8, 0.4], [0.9, 0.45], [1, 0.5], [1.1, 0.55], [1.2, 0.6], [1.3, 0.65], [1.4, 0.7],
];
/**
 * Raw mar7th table 150109 互動陷阱, levels 1–15:
 * [Skill Points from 紅紅火火, Punchlines from 轟轟轟轟, Punchlines from 紅紅火火, designated-enemy multiplier increase, adjacent multiplier increase].
 * Levels 7–9 adjacent are 0.0813 / 0.0875 / 0.0938 in the raw table (4-decimal rounding); the exact values
 * 8.125% / 8.75% / 9.375% from the fandom wiki are used.
 */
const TRAP_TABLE: number[][] = [
  [2, 1, 2, 0.1, 0.05], [2, 1, 2, 0.11, 0.055], [2, 1, 2, 0.12, 0.06], [2, 1, 2, 0.13, 0.065], [2, 1, 2, 0.14, 0.07],
  [2, 1, 2, 0.15, 0.075], [2, 1, 2, 0.1625, 0.08125], [2, 1, 2, 0.175, 0.0875], [2, 1, 2, 0.1875, 0.09375],
  [2, 1, 2, 0.2, 0.1], [2, 1, 2, 0.21, 0.105], [2, 1, 2, 0.22, 0.11], [2, 1, 2, 0.23, 0.115], [2, 1, 2, 0.24, 0.12],
  [2, 1, 2, 0.25, 0.125],
];
/**
 * Raw mar7th table 150120 訊號溢出：好戲復刻！ (歡愉技), levels 1–15: [per-bounce Elation multiplier, AoE Elation multiplier, extra instances, Thrill granted].
 * Levels 7–9 are rounded to 4 decimals in the raw table (0.2031/0.4062 …); the exact values
 * 20.3125% / 40.625%, 21.875% / 43.75%, 23.4375% / 46.875% from the fandom wiki are used.
 */
const ENCORE_TABLE: number[][] = [
  [0.125, 0.25, 20, 2], [0.1375, 0.275, 20, 2], [0.15, 0.3, 20, 2], [0.1625, 0.325, 20, 2], [0.175, 0.35, 20, 2],
  [0.1875, 0.375, 20, 2], [0.203125, 0.40625, 20, 2], [0.21875, 0.4375, 20, 2], [0.234375, 0.46875, 20, 2],
  [0.25, 0.5, 20, 2], [0.2625, 0.525, 20, 2], [0.275, 0.55, 20, 2], [0.2875, 0.575, 20, 2], [0.3, 0.6, 20, 2],
  [0.3125, 0.625, 20, 2],
];
/**
 * Raw mar7th table 150129 歡愉萬相★兔子戲法 (Elation Path Ascension talent, active while Aeon ★ Aha holds
 * 【歡愉萬相】), by ascension tier 1 / 2: [DEF ignored by ally targets, per-N 【絕活共賞】, extra Punchlines when
 * 紅紅火火 triggers, max extra Punchlines, 歡愉技 multiplier increase of the original multiplier].
 * APPROXIMATION: the row is indexed by `getAhaAscension()` tier (Aeon ★ Aha E0–E1 → 1, E2+ → 2), assuming the
 * talent's two levels follow that tier; the data does not state the mapping.
 */
const ASCENSION_TABLE: number[][] = [
  [0.15, 10, 1, 8, 0.5],
  [0.2, 10, 1, 12, 1.2],
];

/** 歡愉技 trace line (1501420) caps the skill at Lv. 10 before eidolons. */
const ELATION_BASE_LEVEL = 10;
/** fandom wiki 歡愉技 header: Generation 5 (the Bilibili page leaves the energy field empty). */
const ENCORE_ENERGY = 5;
/** fandom wiki Toughness Reduction: 6.666… (AoE) / 1.666… (Per Bounce); Bilibili lists 6.66 + 20 × 1.66. */
const ENCORE_TOUGHNESS_AOE = 20 / 3;
const ENCORE_TOUGHNESS_BOUNCE = 5 / 3;
/** Talent 幕後花手 Toughness Reduction 5 per Elation DMG instance (fandom "5 (Per Bounce)", Bilibili 削韧值=5). */
const TALENT_TOUGHNESS = 5;
/** Ultimate Toughness Reduction 20 and Basic ATK Toughness Reduction 10 (both wikis). */
const ULT_TOUGHNESS = 20;
const BASIC_TOUGHNESS = 10;
/** Enhanced Basic Toughness Reduction: fandom "10 (Main) 5 (Adjacent)". The Bilibili page lists 30+15×2; fandom's per-target values are used. */
const BLOOM_TOUGHNESS_MAIN = 10;
const BLOOM_TOUGHNESS_ADJACENT = 5;
/** Enhanced Basic energy (fandom "Generation: 40", Bilibili 能量=40). It regenerates no Skill Point (Bilibili leaves 战技点 empty, as for other enhanced Basics that do not). */
const BLOOM_ENERGY = 40;

/** 秘技 流量變現 (150107, params [2, 0.5, 10]): 50% ATK Fire DMG to all enemies and 2 Skill Points for allies. */
const TECHNIQUE_NAME = '流量變現';
const TECHNIQUE_ATK = 0.5;
const TECHNIQUE_SP = 2;

/**
 * 互動陷阱 "Randomly gains one of the following gifts" — no probability is published in the data or on either wiki.
 * APPROXIMATION: 50% 【紅紅火火】 (params[2] Punchlines + params[0] Skill Points) / 50% 【轟轟轟轟】 (params[1] Punchline).
 */
const STRAIGHT_FIRE_CHANCE = 0.5;

/** A2 甜蜜！笑點簽售會 (1501101, params [2000, 100, 0.05, 0.8]). */
const A2 = { threshold: 2000, step: 100, perStep: 0.05, cap: 0.8 };
/** A4 炫目！人設萬花筒 (1501102, params [2, 4, 8, 1, 1, 4]): by number of Elation characters in the team (1 / 2 / 3+). */
const A4_PUNCHLINES = [2, 4, 8];
const A4_THRILL = [1, 1, 4];
/** A6 沸騰！真偽調色盤 (1501103, params [0.08, 0.8]). */
const A6_PER_PUNCHLINE = 0.08;
const A6_CAP = 0.8;
/** E1 #全網熱搜：她是誰？ */
const E1_PUNCHLINES = 5;
const E1_RES_PEN_PER_PUNCHLINE = 0.015;
const E1_RES_PEN_CAP = 0.15;
/** E2 #觀眾的眼睛是雪亮的 */
const E2_THRILL = 2;
const E2_CD_PER_THRILL = 0.1;
const E2_TURNS = 2;
const E2_MAX_STACKS = 4;
/** E4 #硬控！頂級表情管理 */
const E4_PUNCHLINES = 5;
const E4_ELATION = 0.36;
const E4_TURNS = 3;
/** E6 #鏘鏘，即將絕版的我 */
const E6_RES_PEN = 0.2;
const E6_MAX_INSTANCES = 40;

const BLOOM_NAME = '百花齊放，勝者獨享！';
const TRAP_NAME = '互動陷阱';
const ENCORE_NAME = '訊號溢出：好戲復刻！';
const BOUNCE_SUFFIX = '·彈射';
const TALENT_ELATION_NAME = '幕後花手·歡愉';

const A6_STATUS = 'sparxie:a6';
const E1_STATUS = 'sparxie:e1';
const E2_STATUS = 'sparxie:e2';
const E4_STATUS = 'sparxie:e4';

interface SparxieState {
  /** 直播連線 is open: Basic ATK becomes 百花齊放，勝者獨享！ and 互動陷阱 can be repeated. */
  streaming: boolean;
  /** 互動陷阱 instances triggered in the current livestream (the Skill's own instance included). */
  traps: number;
  /** 【爆點】 held. */
  thrill: number;
}

export function sparxieKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Fire' = 'Fire';
  const stateOf = (ctx: Ctx, self: number): SparxieState => modState<SparxieState>(ctx, self, id);

  /** Skill level including the eidolon level-ups (E3 請點選：心跳超連結 / E5 世界破爛，小花縫補), clamped to the data caps. */
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    switch (kind) {
      case 'basic':
        // E3: Basic ATK Lv. +1, max 10 (also levels the enhanced Basic 150108).
        return Math.min(10, base + (e >= 3 ? 1 : 0));
      case 'skill':
        // E3: Skill Lv. +2, max 15 (also levels 互動陷阱 150109).
        return Math.min(15, base + (e >= 3 ? 2 : 0));
      case 'ult':
      case 'talent':
        // E5: Ultimate / Talent Lv. +2, max 15.
        return Math.min(15, base + (e >= 5 ? 2 : 0));
    }
  };
  /** 互動陷阱 shares the Skill trace node (1501002): same level as the Skill. */
  const trapLv = (ctx: Ctx, self: number): number => lv(ctx, self, 'skill') - 1;
  /**
   * 歡愉技 level: trace line 1501420 caps it at Lv. 10; E3 / E5 add +1 each (max 15). The team config has no
   * Elation skill level yet (`skillLevels` only knows basic/skill/ult/talent); `skillLevels.elation` is honoured if present.
   */
  const elationLv = (ctx: Ctx, self: number): number => {
    const e = eid(ctx, self);
    const configured = (ctx.def(self).skillLevels as Record<string, number | undefined> | undefined)?.['elation'];
    return Math.min(15, (configured ?? ELATION_BASE_LEVEL) + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
  };
  /** Highest count of 互動陷阱 in one livestream: Skill param #1 (20). The Skill's other params (28 / 3 / 7 / 4) are not referenced by its text. */
  const maxTraps = (ctx: Ctx, self: number): number => sv(char, 'skill', lv(ctx, self, 'skill'), 0);

  /** Elation-path characters in the team, Sparxie included (alive or not). Summons and countdown markers are not characters. */
  const elationCount = (ctx: Ctx): number => {
    let n = 0;
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side !== 'ally' || d.summon || d.memosprite) continue;
      if (getCharacter(charIdOf(ctx, i))?.path === 'Elation' || d.kit.elationSkill !== undefined) n += 1;
    }
    return n;
  };

  const canPay = (ctx: Ctx, self: number): boolean => stateOf(ctx, self).thrill > 0 || ctx.st.sp >= 1;
  /**
   * Pay one Skill Point for Sparxie's own consumption. 【爆點】 can be used to offset it and "consuming 【爆點】 is
   * considered as consuming Skill Points", so a Thrill point is spent first and announced to the team as a Skill Point
   * spent (E2: each Thrill consumed → CRIT DMG +10% for 2 turns, max 4 stacks).
   * APPROXIMATION: the order (Thrill before real Skill Points) is an interpretation of "可用來抵扣火花的戰技點消耗".
   * Returns false when there is nothing to pay with.
   */
  const pay = (ctx: Ctx, self: number): boolean => {
    const st = stateOf(ctx, self);
    if (st.thrill > 0) {
      st.thrill -= 1;
      ctx.touch(self);
      ctx.note(`消耗【爆點】抵扣戰技點（剩餘 ${st.thrill}）`);
      ctx.emit({ type: 'sp', delta: -1, unit: self });
      if (eid(ctx, self) >= 2) {
        ctx.apply(self, { id: E2_STATUS, name: '#觀眾的眼睛是雪亮的', kind: 'buff', stats: { CD: E2_CD_PER_THRILL }, turns: E2_TURNS, maxStacks: E2_MAX_STACKS }, self);
      }
      return true;
    }
    if (ctx.st.sp >= 1) {
      ctx.changeSp(-1, self);
      return true;
    }
    return false;
  };

  /**
   * 互動陷阱: raises the next 百花齊放，勝者獨享！ multipliers and grants a random gift. Costs one Skill Point
   * (Bilibili 戰技點 −1); "Using this ability is not considered as using a Skill".
   */
  const farm = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.streaming || st.traps >= maxTraps(ctx, self)) return;
    if (!pay(ctx, self)) {
      ctx.note('戰技點不足，無法發動【互動陷阱】');
      return;
    }
    st.traps += 1;
    ctx.touch(self);
    const l = trapLv(ctx, self);
    if (ctx.random() < STRAIGHT_FIRE_CHANCE) {
      // 【紅紅火火】: params[2] Punchlines and params[0] Skill Points.
      let punchlines = svp(TRAP_TABLE, l + 1, 2);
      const tier = getAhaAscension(ctx);
      if (tier > 0) {
        // 歡愉萬相★兔子戲法: for every params[1] points of 【絕活共賞】 held, +params[2] Punchlines (max params[3]).
        const row = ASCENSION_TABLE[tier - 1];
        punchlines += Math.min(row[3], Math.floor(certifiedBangerOf(ctx, self) / row[1]) * row[2]);
      }
      ctx.addPunchlines(punchlines, self);
      ctx.changeSp(svp(TRAP_TABLE, l + 1, 0), self);
      ctx.note(`【互動陷阱】第 ${st.traps} 次：獲得禮物【紅紅火火】`);
    } else {
      // 【轟轟轟轟】: params[1] Punchline.
      ctx.addPunchlines(svp(TRAP_TABLE, l + 1, 1), self);
      ctx.note(`【互動陷阱】第 ${st.traps} 次：獲得禮物【轟轟轟轟】`);
    }
  };

  /** Elation DMG of Talent 幕後花手: counted Punchlines are those recorded by Sparxie's own 【好活當賞】. */
  const talentElation = (ctx: Ctx, self: number, target: number, scaling: number, name: string, attackKind: 'basic' | 'ult'): void => {
    if (!ctx.alive(target)) return;
    ctx.attack(self, target, { element: el, kind: 'elation', elationScaling: scaling, punchlines: certifiedBangerOf(ctx, self), toughness: TALENT_TOUGHNESS, name }, attackKind, name);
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
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? BASIC_TOUGHNESS }, 'basic', char.skills.basic?.name);
    },
  };

  /** Enhanced Basic 百花齊放，勝者獨享！: settles the livestream and closes it. */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: BLOOM_NAME,
    energy: BLOOM_ENERGY,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'basic');
      const traps = st.streaming ? st.traps : 0;
      const adj = adjacentFoes(ctx, self, t);
      // 互動陷阱 raises the designated-enemy / adjacent-target multipliers per instance (150109 params[3] / params[4]).
      const main = svp(BLOOM_TABLE, l, 0) + traps * svp(TRAP_TABLE, trapLv(ctx, self) + 1, 3);
      const adjMult = svp(BLOOM_TABLE, l, 1) + traps * svp(TRAP_TABLE, trapLv(ctx, self) + 1, 4);
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: main }, toughness: BLOOM_TOUGHNESS_MAIN }, 'basic', BLOOM_NAME);
      if (adj.length) ctx.attack(self, adj, { element: el, kind: 'basic', scaling: { ATK: adjMult }, toughness: BLOOM_TOUGHNESS_ADJACENT }, 'basic', BLOOM_NAME);
      if (certifiedBangerOf(ctx, self) > 0) {
        // Talent: params[2] to the designated enemy, params[3] to adjacent targets …
        const tl = lv(ctx, self, 'talent');
        talentElation(ctx, self, t, sv(char, 'talent', tl, 2), TALENT_ELATION_NAME, 'basic');
        for (const a of adj) talentElation(ctx, self, a, sv(char, 'talent', tl, 3), TALENT_ELATION_NAME, 'basic');
        // … and, per 互動陷阱 instance, 1 extra instance of params[0] to 1 random attacked enemy target.
        const attacked = [t, ...adj].filter((x) => ctx.alive(x));
        for (let i = 0; i < traps && attacked.length > 0; i++) {
          const r = attacked[Math.min(attacked.length - 1, Math.floor(ctx.random() * attacked.length))];
          talentElation(ctx, self, r, sv(char, 'talent', tl, 0), TALENT_ELATION_NAME + BOUNCE_SUFFIX, 'basic');
        }
      }
      st.streaming = false;
      st.traps = 0;
      ctx.touch(self);
    },
  };

  /**
   * Skill 尖叫！火花花連線中: costs 1 Skill Point (Bilibili 戰技點 −1), opens the livestream and triggers
   * 互動陷阱 once — the Skill's own cast is that first instance and carries its cost. The turn continues
   * (`keepTurn`) so 互動陷阱 can be repeated (max param #1 times) before 百花齊放，勝者獨享！ closes it.
   * "Using this ability is not considered as using a Skill." — the engine has no flag for that, so the engine
   * still reports it (and 互動陷阱) as a Skill (`skill` / `afterAction` events).
   */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: 0,
    sp: 0,
    keepTurn: true,
    notSkill: true,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      st.streaming = true;
      st.traps = 0;
      farm(ctx, self);
    },
  };

  const trap: Ability = {
    id: 'trap',
    kind: 'skill',
    name: TRAP_NAME,
    energy: 0,
    sp: 0,
    keepTurn: true,
    notSkill: true,
    use: (ctx, self) => farm(ctx, self),
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self) => {
      const l = lv(ctx, self, 'ult');
      const e = eid(ctx, self);
      const st = stateOf(ctx, self);
      // "Gains params[0] Punchline" — A4 adds 2/4/8 by Elation character count, E4 adds 5.
      let punchlines = sv(char, 'ult', l, 0);
      const elation = elationCount(ctx);
      if (elation > 0) {
        const tier = Math.min(A4_PUNCHLINES.length, elation) - 1;
        punchlines += A4_PUNCHLINES[tier];
        st.thrill += A4_THRILL[tier];
        ctx.touch(self);
        ctx.note(`【爆點】+${A4_THRILL[tier]}（剩餘 ${st.thrill}）`);
      }
      if (e >= 4) punchlines += E4_PUNCHLINES;
      ctx.addPunchlines(punchlines, self);
      // E4: Elation +36% for 3 turns, applied before the hit so the Ultimate's own (0.6 × Elation + params[1]) scales with it.
      if (e >= 4) ctx.apply(self, { id: E4_STATUS, name: '#硬控！頂級表情管理', kind: 'buff', stats: { ELATION: E4_ELATION }, turns: E4_TURNS }, self);
      const enemies = ctx.enemiesOf(self);
      const atk = sv(char, 'ult', l, 1) + sv(char, 'ult', l, 2) * (ctx.stats(self).ELATION ?? 0);
      if (enemies.length) ctx.attack(self, enemies, { element: el, kind: 'ult', scaling: { ATK: atk }, toughness: char.skills.ult?.toughness ?? ULT_TOUGHNESS }, 'ult', char.skills.ult?.name);
      // Talent: while holding 【好活當賞】, using Ultimate deals params[1] Fire Elation DMG to all enemies.
      if (certifiedBangerOf(ctx, self) > 0) {
        for (const t of ctx.enemiesOf(self)) talentElation(ctx, self, t, sv(char, 'talent', lv(ctx, self, 'talent'), 1), TALENT_ELATION_NAME, 'ult');
      }
    },
  };

  /** 秘技 流量變現: entering combat by attacking a 【封鎖】 enemy deals 50% ATK Fire DMG to all enemies and recovers 2 Skill Points. */
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECHNIQUE_NAME,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, { element: el, kind: 'technique', scaling: { ATK: TECHNIQUE_ATK } }, 'technique', TECHNIQUE_NAME);
      ctx.changeSp(TECHNIQUE_SP, self);
    },
  };

  /** Create, update or remove one team-wide bonus-ability / eidolon buff keyed on the current Punchline count. */
  const setTeamBuff = (ctx: Ctx, self: number, target: number, statusId: string, name: string, key: StatKey, value: number): void => {
    const inst = ctx.status(target, statusId);
    if (value <= 0) {
      if (inst) ctx.removeStatus(target, statusId);
      return;
    }
    if (inst) {
      if ((inst.stats?.[key] ?? 0) === value) return;
      const stats: Stats = {};
      stats[key] = value;
      inst.stats = stats;
      ctx.touch(target);
      return;
    }
    ctx.apply(target, { id: statusId, name, kind: 'buff', stats: { [key]: value }, unique: true, durationLabel: '火花在場時' }, self);
  };
  /** A6 (all allies' CRIT DMG per current Punchline) and E1 (all allies' RES PEN per current Punchline). */
  const syncTeam = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const punchlines = Math.max(0, Math.floor(ctx.st.punchlines));
    const resPen = eid(ctx, self) >= 1 ? Math.min(E1_RES_PEN_CAP, E1_RES_PEN_PER_PUNCHLINE * punchlines) : 0;
    for (const a of ctx.teamTargetsOf(self)) {
      setTeamBuff(ctx, self, a, A6_STATUS, '沸騰！真偽調色盤', 'CD', Math.min(A6_CAP, A6_PER_PUNCHLINE * punchlines));
      setTeamBuff(ctx, self, a, E1_STATUS, '#全網熱搜：她是誰？', 'RES_PEN', resPen);
    }
  };
  const clearTeam = (ctx: Ctx): void => {
    for (let i = 0; i < ctx.count(); i++) {
      if (ctx.def(i).side !== 'ally') continue;
      ctx.removeStatus(i, A6_STATUS);
      ctx.removeStatus(i, E1_STATUS);
    }
  };

  const kit: Kit = {
    id,
    name: char.name,
    createState: (): SparxieState => ({ streaming: false, traps: 0, thrill: 0 }),
    abilities: { basic, basicEnh, skill, trap, ult, technique },
    // E6: All-Type RES PEN +20% (minor Elation traces are in UnitDef.trace via ELATION_TRACE_BONUS).
    stats: (ctx, self): Stats | undefined => (eid(ctx, self) >= 6 ? { RES_PEN: E6_RES_PEN } : undefined),
    // A2 甜蜜！笑點簽售會: for every 100 ATK above 2000, this unit's Elation +5%, up to +80%.
    statsFrom: (ctx, self, pool) => {
      const base = ctx.def(self).base.ATK;
      const atk = base * (1 + (pool.ATK_P ?? 0)) + (pool.ATK_F ?? 0) + (pool.ATK_C ?? 0);
      if (atk <= A2.threshold) return undefined;
      const steps = Math.min(A2.cap / A2.perStep, Math.floor((atk - A2.threshold + 1e-6) / A2.step));
      return steps > 0 ? { ELATION: steps * A2.perStep } : undefined;
    },
    // 歡愉萬相★兔子戲法 (Path Ascension): team-wide DEF ignore is applied via `aura:1501asc` in `team.ts`;
    // keep a fallback for standalone `createBattle` tests that bypass `buildTeamDefs`.
    modifyHit: (ctx, self, mods, target) => {
      if (ctx.def(self).modules?.some((m) => m.id === 'aura:1501asc')) return;
      const tier = getAhaAscension(ctx);
      if (tier > 0 && ctx.isEnemy(target)) mods.defIgnore += ASCENSION_TABLE[tier - 1][0];
    },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const st = stateOf(ctx, self);
      if (st.streaming) {
        const out = enemies.map((t) => ({ ability: 'basicEnh', targets: [t] }));
        if (st.traps < maxTraps(ctx, self) && canPay(ctx, self)) out.unshift({ ability: 'trap', targets: [] });
        return out;
      }
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (canPay(ctx, self)) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return enemies.length ? [{ ability: 'ult', targets: enemies }] : [];
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const first = enemies[0];
      if (first === undefined) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (st.streaming) {
        // Keep farming while 【爆點】 last or while more than one Skill Point is left (one is kept for teammates).
        if (st.traps < maxTraps(ctx, self) && (st.thrill > 0 || ctx.st.sp >= 2)) return { ability: 'trap', targets: [] };
        return { ability: 'basicEnh', targets: [first] };
      }
      return canPay(ctx, self) ? { ability: 'skill', targets: [first] } : { ability: 'basic', targets: [first] };
    },
    /**
     * 歡愉技 訊號溢出：好戲復刻！: params[1] Elation DMG to all enemies, params[2] extra instances of params[0] to a
     * random enemy each (E6: +1 per counted Punchline, max 40), then params[3] 【爆點】.
     */
    elationSkill: (ctx, self, punchlines) => {
      const row = ENCORE_TABLE[elationLv(ctx, self) - 1];
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const tier = getAhaAscension(ctx);
      const mult = tier > 0 ? 1 + ASCENSION_TABLE[tier - 1][4] : 1;
      // One attack action for the whole skill: the AoE goes through `attack` (one before/after-attack pair), the
      // extra instances are plain hits.
      ctx.attack(self, enemies, { element: el, kind: 'elation', elationScaling: row[1] * mult, punchlines, toughness: ENCORE_TOUGHNESS_AOE, name: ENCORE_NAME }, 'elation', ENCORE_NAME);
      const instances = eid(ctx, self) >= 6 ? Math.min(E6_MAX_INSTANCES, row[2] + Math.floor(Math.max(0, punchlines))) : row[2];
      for (let i = 0; i < instances; i++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[0] * mult, punchlines, toughness: ENCORE_TOUGHNESS_BOUNCE, name: ENCORE_NAME + BOUNCE_SUFFIX });
      }
      const st = stateOf(ctx, self);
      st.thrill += row[3];
      ctx.touch(self);
      ctx.note(`獲得【爆點】+${row[3]}（剩餘 ${st.thrill}）`);
      ctx.gainEnergy(self, ENCORE_ENERGY, `歡愉技·${ENCORE_NAME}`);
      return { name: ENCORE_NAME, targets: enemies };
    },
    on: (event, ctx, self) => {
      switch (event.type) {
        case 'battleStart':
        case 'punchlineGain':
          syncTeam(ctx, self);
          break;
        case 'ahaInstantEnd': {
          if (!ctx.alive(self)) break;
          const e = eid(ctx, self);
          if (e >= 1) ctx.addPunchlines(E1_PUNCHLINES, self);
          if (e >= 2) {
            const st = stateOf(ctx, self);
            st.thrill += E2_THRILL;
            ctx.touch(self);
            ctx.note(`【爆點】+${E2_THRILL}（剩餘 ${st.thrill}）`);
            ctx.extraTurn(self);
          }
          // Punchlines were consumed by the Aha Instant (no event for that).
          syncTeam(ctx, self);
          break;
        }
        case 'unitDown':
          if (event.unit === self) clearTeam(ctx);
          break;
        default:
          break;
      }
    },
  };
  return kit;
}
