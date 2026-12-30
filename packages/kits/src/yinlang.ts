import type { Ability, ActionCommand, Ctx, Element, Kit, Module, Stats } from '../../engine/src/index.ts';
import { ELEMENTAL_RES_PEN } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { certifiedBangerOf, getAhaAscension } from './elation.ts';

/**
 * 銀狼LV.999 Silver Wolf LV.999 (1506, Elation, Imaginary) — a hidden-score meter DPS who enters
 * 【無敵玩家】 with her Ultimate and triggers 【頭號補給盲盒】 boxes from Skill Point consumption.
 *
 * Numbers come from the official character data (Basic / Skill / Ultimate / Talent: the generated
 * `CharacterData`) and, for the rows the generated data lacks, from the raw community tables in
 * `.cache/raw/mar7th/index_min/cht/character_skills.json`: the enhanced Basic 獎勵關：「狼尊時刻」
 * (150608), the normal / enhanced Elation Skills 殿堂級操作回放 (150620) and 崩壞級傷害演示 (150621), the
 * ascension trace 歡愉萬相★全像幻象 (150629) and the technique 朋友，這才是T0級秘技 (150607); the bonus
 * parameters come from the skill tree (1506101–1506103) and the wiki text from Bilibili
 * (`.cache/out/yinlang-bili.txt`).
 *
 * How it plays out:
 *   - 【隱藏分】 is the Ultimate meter (`maxEnergy` 300 = 60 to cast + 240 overflow; 360 / 999 when the
 *     Elation path is ascended, via the engine `maxEnergy` module hook): gaining 笑點 grants equal
 *     【隱藏分】, and each point gives CRIT Rate +0.2–0.5% (Talent #4) until CRIT Rate reaches 100%, the
 *     rest giving CRIT DMG +0.4–1.0% (Talent #6).
 *   - Ultimate 無敵玩家，啟動！ (60 隱藏分): enters 【無敵玩家】, advances 100%, gains +20 隱藏分 (A3); the
 *     field lasts 3 enhanced Basics and exits (clearing 隱藏分; E1 keeps 20% and adds enemy VULN +20%).
 *     While it lasts she is immune to control, cannot cast the Ultimate, and has the enhanced Basic and
 *     enhanced Elation Skill. While she holds 好活當賞, every Skill Point any ally spends rolls the
 *     current fixed probability to trigger 【頭號補給盲盒】: Imaginary Elation DMG (45–112.5%) split among
 *     all enemies plus one random effect — 超超超大劍 (20% of that damage as true damage to the
 *     highest-HP enemy), 爆爆爆炸炸蛋 (+2 SP) or 怪怪怪味豆 (+3 笑點). The probability starts at 100% and
 *     each trigger multiplies it by 0.2; the enhanced Elation Skill resets it.
 *   - Enhanced Basic 獎勵關：「狼尊時刻」: 120–336% ATK split into 100 random bounces (0.2 Toughness each)
 *     with a 【頭號補給盲盒】 after every third of the bounces (3 total), then a final hit of 50–140% ATK
 *     split equally among all enemies; damage +15% per 60 隱藏分 (max 2 stacks); no Skill Point gain.
 *   - Talent 有我在，把把都是順風局: while holding 好活當賞, Basic / Skill deal 20–50% Imaginary Elation DMG
 *     to the attacked targets, and the enhanced Basic's damage becomes Elation DMG of the same scaling.
 *   - Normal Elation Skill 殿堂級操作回放: +15 隱藏分 (A2 真結局解鎖條件: counted 笑點 ≥20 / ≥40 → +20 / +20 more).
 *     Enhanced 崩壞級傷害演示: 6 random hits of 45–112.5% Imaginary Elation DMG (Toughness 10), resets the
 *     box probability to 100% (E4: counts 5× more 笑點).
 *   - Skill Shoot屬性大爆發: +5 笑點, AoE 80–160% ATK (Toughness 10); Basic 拳頭硬了！: 50–140% ATK.
 *   - A1 假結局速通攻略: SPD ≥ 160 → 歡愉度 +50%, +2% per SPD over (max 100 counted). E1: enemy VULN +20%
 *     inside the field; on exit keeps 20% 隱藏分. E2: entering extends all own buffs by 1 turn; every 120
 *     隱藏分 gained during the state (initial 隱藏分 included) → an extra turn and +1 enhanced Basic use.
 *     E4: 崩壞級傷害演示 counts 5× more 笑點. E6: 歡愉 DMG 增笑 +50% during the enhanced Basic; enemies
 *     get 【禁限弱點】 (all-element Weakness; all-element base RES to 0, or −20% when already 0).
 *   - 歡愉萬相★全像幻象 (ascended): 隱藏分 overflow cap 360 / 999, CRIT DMG +40%, and every 絕活共賞 gained
 *     grants 20% / 40% of that amount as 隱藏分.
 *   - Technique 朋友，這才是T0級秘技 (costs no Technique Point): at wave start 【怪怪怪味豆】 triggers one
 *     【頭號補給盲盒】 counting a fixed 99 好活當賞.
 *   - 999安全卫士 (exclusive): when an enemy applies a control debuff to an ally, all allies gain 【防火牆】
 *     (1 turn, immune to control) once per wave.
 *
 * Engine integration this kit needs:
 *   1. `registry.ts`: `KIT_BUILDERS['1506'] = yinlangKit` and
 *      `EIDOLON_SKILL_LEVEL_BONUS['1506'] = { e3: { skill: 2, basic: 1 }, e5: { ult: 2, talent: 2 } }`.
 *   2. `team.ts`: `maxEnergy: 300` override in `buildAllyUnit` (the generated maxSp 60 is the Ultimate
 *      threshold) and `teamAuraModules`: `yinlangFirewallAura()` (team-wide 防火牆 control immunity).
 *   3. Engine: the `Module.maxEnergy` hook (`maxEnergyOf` in combat.ts) for the ascended 360 / 999 cap and
 *      `Ability.noTechniquePoint` for the free technique.
 *
 * Approximations / known gaps:
 *   - 隱藏分 is stored in the Energy bar; ordinary Energy gains (being hit, ERR) are suppressed by
 *     `energyGain: () => 0`, while external `restoreEnergy` effects would still add to it.
 *   - 【頭號補給盲盒】's three outcomes are equally likely (`ctx.random()` picks 1/3); the SP-spend roll is
 *     also a `ctx.random() < boxProb` check per Skill Point spent (expected-value deterministic under
 *     `critMode: 'expectation'` only in the sense that the seeded RNG is used).
 *   - The enhanced Basic's 100 bounces are emitted as one `ctx.attack` (first bounce, for after-attack
 *     events) followed by `ctx.hit` calls; if every enemy dies mid-skill the remaining bounces are dropped
 *     (the game's "end this skill, gain an extra turn when new enemies appear and continue" is not
 *     modelled), and the final hit's 30 Toughness is applied to each enemy.
 *   - The enhanced Basic's +15% / +30% damage stacks use the 隱藏分 at cast start; E6's 增笑 +50% is a
 *     temporary MERRYMAKE +50% status during the cast (applies to its Elation hits).
 *   - E4 counts `笑點 × 5` extra → the Elation hit uses `punchlines × 6` (base + 5× extra).
 *   - 【禁限弱點】 is modelled as all-element Weakness implants plus a permanent per-element `*_RES_PEN`
 *     status equal to the enemy's base RES for that element (or 0.2 when the base RES is 0).
 *   - 999安全卫士 detects enemy-applied control on the `statusApplied` event (the victim keeps the
 *     control; allies gain 【防火牆】 for 1 holder turn, once per wave).
 *   - The technique's overworld enemy elimination and the 【怪怪怪味豆】 summon object are not modelled;
 *     the bean simply triggers its box at each wave start.
 */

export const YINLANG_KIT_ID = 'char:1506';

const INVINCIBLE = 'yl:invincible';
const E1_VULN = 'yl:e1vuln';
const E6_STATUS = 'yl:e6';
const FIREWALL = 'yl:firewall';
const LOCK_WEAK = 'yl:lockWeak';

const BASE_MAX = 300;
const ULT_COST = 60;
const BOX_DECAY = 0.2;
const BOX_FIXED_PUNCHLINES = 99;
const FIREWALL_TURNS = 1;
const E2_STEP = 120;

/** 150608 獎勵關：「狼尊時刻」 (enhanced Basic), levels 1–10: [total ATK% of bounces, 0, segments, final ATK%, boxes, 隱藏分 per stack, max stacks, bonus per stack]. */
const ENHANCED_BASIC: number[][] = [
  [1.2, 0, 100, 0.5, 3, 60, 2, 0.15], [1.44, 0, 100, 0.6, 3, 60, 2, 0.15], [1.68, 0, 100, 0.7, 3, 60, 2, 0.15],
  [1.92, 0, 100, 0.8, 3, 60, 2, 0.15], [2.16, 0, 100, 0.9, 3, 60, 2, 0.15], [2.4, 0, 100, 1, 3, 60, 2, 0.15],
  [2.64, 0, 100, 1.1, 3, 60, 2, 0.15], [2.88, 0, 100, 1.2, 3, 60, 2, 0.15], [3.12, 0, 100, 1.3, 3, 60, 2, 0.15],
  [3.36, 0, 100, 1.4, 3, 60, 2, 0.15],
];
/** 150620 殿堂級操作回放 (normal Elation Skill), levels 1–15: [隱藏分 gained]. */
const ELATION_NORMAL: number[] = [15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15, 15];
/** 150621 崩壞級傷害演示 (enhanced Elation Skill), levels 1–15: [Elation scaling, hits]. */
const ELATION_ENHANCED: number[][] = [
  [0.45, 6], [0.495, 6], [0.54, 6], [0.585, 6], [0.63, 6], [0.675, 6], [0.7312, 6], [0.7875, 6],
  [0.8438, 6], [0.9, 6], [0.945, 6], [0.99, 6], [1.035, 6], [1.08, 6], [1.125, 6],
];
/** 150629 歡愉萬相★全像幻象 (ascension tier 1 / 2): [隱藏分 max, 絕活共賞 → 隱藏分 ratio, CRIT DMG]. */
const ASCEND: number[][] = [[360, 0.2, 0.4], [999, 0.4, 0.4]];
/** 1506101 假結局速通攻略 (A1): [SPD threshold, 歡愉度 share, per SPD step, per-step share, max extra SPD counted]. */
const A1_PARAMS: number[] = [160, 0.5, 1, 0.02, 100];
/** 1506102 真結局解鎖條件 (A2): [punchlines for +20, punchlines for another +20, +20, +20]. */
const A2_PARAMS: number[] = [20, 40, 20, 20];
/** 1506103 隱藏關卡全成就 (A3): 隱藏分 gained on entering 無敵玩家. */
const A3_HIDDEN = 20;
const ELATION_BASE_LEVEL = 10;
const ELEMENTS: Element[] = ['Physical', 'Fire', 'Ice', 'Lightning', 'Wind', 'Quantum', 'Imaginary'];
const ELATION_SKILL_TOUGHNESS = 10;

interface YinlangState {
  /** In 【無敵玩家】. */
  inState: boolean;
  /** Remaining enhanced Basics before leaving 【無敵玩家】. */
  enhLeft: number;
  /** Current fixed probability of 【頭號補給盲盒】 (starts at 1, ×0.2 on each trigger). */
  boxProb: number;
  /** Technique 【怪怪怪味豆】 summoned. */
  techBean: boolean;
  /** 999安全卫士 triggered this wave. */
  firewallUsed: boolean;
  /** E2: 隱藏分 progress toward the next 120-point extra turn. */
  e2Progress: number;
  started: boolean;
}

export function yinlangKit(char: CharacterData): Kit {
  const id = YINLANG_KIT_ID;
  const el: Element = 'Imaginary';

  const stateOf = (ctx: Ctx, self: number): YinlangState => modState<YinlangState>(ctx, self, id);

  /** Skill level with the eidolon bumps (E3: skill +2, basic +1; E5: ult +2, talent +2). */
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };

  /** Elation Skill level: base 10, +1 at E3, +1 at E5 (capped at 15). */
  const elationLv = (ctx: Ctx, self: number): number => {
    const e = eid(ctx, self);
    return Math.min(15, ELATION_BASE_LEVEL + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
  };

  /** E2: every 120 隱藏分 gained in 【無敵玩家】 (initial included) → extra turn + one more enhanced Basic. */
  const checkE2 = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.inState || eid(ctx, self) < 2) return;
    let guard = 0;
    while (st.e2Progress >= E2_STEP - 1e-9 && guard++ < 20) {
      st.e2Progress -= E2_STEP;
      st.enhLeft += 1;
      ctx.extraTurn(self);
      ctx.note('E2「是機制，不是BUG」：隱藏分提高 120 點，獲得 1 個額外回合並恢復 1 次強化普攻');
    }
  };

  /** Gain 隱藏分 (no ERR). */
  const gainHidden = (ctx: Ctx, self: number, amount: number, reason: string): void => {
    if (amount <= 0 || !ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    const before = ctx.unit(self).energy;
    ctx.restoreEnergy(self, amount, reason, true);
    const gained = ctx.unit(self).energy - before;
    if (gained > 0) {
      st.e2Progress += gained;
      checkE2(ctx, self);
    }
  };

  const highestHpFoe = (ctx: Ctx, self: number): number => {
    let best = -1;
    let bestHp = -1;
    for (const t of ctx.enemiesOf(self)) {
      if (!ctx.alive(t)) continue;
      const hp = ctx.unit(t).hp;
      if (hp > bestHp) {
        bestHp = hp;
        best = t;
      }
    }
    return best;
  };

  /** 【頭號補給盲盒】: Imaginary Elation DMG split among all enemies + one random effect. */
  const triggerBox = (ctx: Ctx, self: number, opts?: { punchlines?: number; label?: string }): void => {
    const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
    if (!foes.length) return;
    const l = lv(ctx, self, 'ult');
    const label = opts?.label ?? '頭號補給盲盒';
    const p = Math.max(0, opts?.punchlines ?? certifiedBangerOf(ctx, self));
    const scaling = sv(char, 'ult', l, 2); // #3: 45–112.5% (Lv10 90%), split equally
    let total = 0;
    for (const t of foes) {
      const res = ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: scaling / foes.length, punchlines: p, name: label });
      for (const r of res) total += r.damage;
    }
    const roll = Math.floor(ctx.random() * 3);
    if (roll === 0) {
      // 超超超大劍: 20% (#5) of this total as true damage to the highest-HP enemy.
      const t = highestHpFoe(ctx, self);
      if (t >= 0) {
        ctx.hit(self, t, { element: el, kind: 'elation', trueDamage: true, baseOverride: total * sv(char, 'ult', l, 4), name: '超超超大劍' });
      }
    } else if (roll === 1) {
      // 爆爆爆炸蛋: restore 2 (#7) Skill Points.
      ctx.changeSp(Math.round(sv(char, 'ult', l, 6)), self);
    } else {
      // 怪怪怪味豆: gain 3 (#6) 笑點.
      ctx.addPunchlines(Math.round(sv(char, 'ult', l, 5)), self);
    }
  };

  /** Enter 【無敵玩家】: field, A3 +20 隱藏分, E1 enemy VULN, E2 buff extension + 120-step tracker. */
  const enterInvincible = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const tl = lv(ctx, self, 'talent');
    st.inState = true;
    st.enhLeft = Math.round(sv(char, 'talent', tl, 4)); // 3 enhanced Basics
    st.e2Progress = 0;
    ctx.apply(self, { id: INVINCIBLE, name: '無敵玩家', kind: 'buff', manualTurns: true, durationLabel: `${st.enhLeft} 次強化普通攻擊` }, self);
    // E1: enemies inside the field take +20% DMG.
    if (eid(ctx, self) >= 1) {
      for (const t of ctx.enemiesOf(self)) {
        if (ctx.alive(t)) ctx.apply(t, { id: E1_VULN, name: '乙太編輯：星魂+1', kind: 'debuff', stats: { VULN: 0.2 }, manualTurns: true, unique: true, durationLabel: '無敵玩家結界' }, self);
      }
    }
    // E2: extend all own buffs by 1 turn; the initial 隱藏分 counts toward the 120-point steps.
    if (eid(ctx, self) >= 2) {
      for (const s of [...ctx.unit(self).statuses]) {
        if (s.kind === 'buff' && s.remaining !== undefined) s.remaining += 1;
      }
      ctx.touch(self);
    }
    st.e2Progress = ctx.unit(self).energy;
    // A3 隱藏關卡全成就: +20 隱藏分 on entering 無敵玩家.
    gainHidden(ctx, self, A3_HIDDEN, '隱藏關卡全成就');
    checkE2(ctx, self);
  };

  /** Leave 【無敵玩家】: clear 隱藏分 (E1 keeps 20%), remove the barrier. */
  const exitInvincible = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.inState = false;
    st.enhLeft = 0;
    st.e2Progress = 0;
    ctx.removeStatus(self, INVINCIBLE);
    for (let i = 0; i < ctx.count(); i++) ctx.removeStatus(i, E1_VULN);
    const u = ctx.unit(self);
    const keep = eid(ctx, self) >= 1 ? 0.2 : 0;
    u.energy = Math.max(0, Math.floor(u.energy * keep + 1e-9));
    ctx.touch(self);
    ctx.note(`退出【無敵玩家】：隱藏分${keep > 0 ? `保留 20%（${u.energy}）` : '清零'}`);
  };

  /** E6 【禁限弱點】: all-element Weakness + per-element RES to 0 (or −20% when base RES is 0). */
  const lockWeakness = (ctx: Ctx, self: number, target: number): void => {
    if (eid(ctx, self) < 6 || !ctx.alive(target) || !ctx.isEnemy(target)) return;
    for (const e of ELEMENTS) ctx.implantWeakness(target, e, self);
    const res = ctx.def(target).enemy?.res;
    const stats: Stats = {};
    for (const e of ELEMENTS) {
      const r = res?.[e] ?? 0;
      stats[ELEMENTAL_RES_PEN[e]] = r > 0 ? r : 0.2;
    }
    ctx.apply(target, { id: LOCK_WEAK, name: '禁限弱點', kind: 'debuff', stats, unique: true }, self);
  };

  const lockWeaknessAll = (ctx: Ctx, self: number): void => {
    if (eid(ctx, self) < 6) return;
    for (const t of ctx.enemiesOf(self)) lockWeakness(ctx, self, t);
  };

  /** Technique 【怪怪怪味豆】: one box per wave with a fixed 99 好活當賞. */
  const beanBox = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.techBean || !ctx.alive(self)) return;
    triggerBox(ctx, self, { punchlines: BOX_FIXED_PUNCHLINES, label: '怪怪怪味豆' });
  };

  /** Enhanced Basic 獎勵關：「狼尊時刻」. */
  const castEnhancedBasic = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    if (!st.inState) return;
    const l = lv(ctx, self, 'basic');
    const row = ENHANCED_BASIC[Math.max(1, Math.min(ENHANCED_BASIC.length, l)) - 1];
    const total = row[0];
    const segments = Math.round(row[2]);
    const finalMult = row[3];
    const boxes = Math.round(row[4]);
    const perHidden = row[5];
    const maxStacks = Math.round(row[6]);
    const perStack = row[7];
    const hidden = ctx.unit(self).energy;
    const dmgMult = 1 + perStack * Math.min(maxStacks, Math.floor(hidden / perHidden + 1e-9));
    const held = certifiedBangerOf(ctx, self) > 0;
    const e6 = eid(ctx, self) >= 6;
    if (e6) ctx.apply(self, { id: E6_STATUS, name: '我獨自滿級！', kind: 'buff', stats: { MERRYMAKE: 0.5 }, manualTurns: true, durationLabel: '強化普通攻擊期間' }, self);
    try {
      const boxAt = new Set<number>();
      for (let k = 1; k <= boxes; k++) boxAt.add(Math.ceil((segments * k) / boxes));
      let madeAttack = false;
      const name = '獎勵關：「狼尊時刻」';
      for (let i = 1; i <= segments; i++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        if (held) {
          const spec = { element: el, kind: 'elation' as const, elationScaling: (total / segments) * dmgMult, punchlines: certifiedBangerOf(ctx, self), toughness: 0.2, name };
          if (!madeAttack) { madeAttack = true; ctx.attack(self, t, spec, 'basic', name); } else ctx.hit(self, t, spec);
        } else {
          const spec = { element: el, kind: 'basic' as const, scaling: { ATK: (total / segments) * dmgMult }, toughness: 0.2, name };
          if (!madeAttack) { madeAttack = true; ctx.attack(self, t, spec, 'basic', name); } else ctx.hit(self, t, spec);
        }
        if (boxAt.has(i)) triggerBox(ctx, self, { label: '頭號補給盲盒' });
      }
      // Final hit: 50–140% ATK (#4) split equally among all enemies.
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (foes.length) {
        const per = (finalMult * dmgMult) / foes.length;
        const finalName = '獎勵關：「狼尊時刻」·最後一擊';
        for (const t of foes) {
          if (held) ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: per, punchlines: certifiedBangerOf(ctx, self), toughness: 30, name: finalName });
          else ctx.hit(self, t, { element: el, kind: 'basic', scaling: { ATK: per }, toughness: 30, name: finalName });
        }
      }
    } finally {
      if (e6) ctx.removeStatus(self, E6_STATUS);
    }
    // A complete enhanced Basic counts toward the 3 that end 【無敵玩家】.
    st.enhLeft -= 1;
    if (st.enhLeft <= 0) exitInvincible(ctx, self);
  };

  /** 拳頭硬了！: 50–140% ATK Imaginary, +1 SP, Toughness 10; holding 好活當賞 → +Talent #3 Elation DMG. */
  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    sp: 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined || !ctx.alive(t)) return;
      const l = lv(ctx, self, 'basic');
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', l, 0) }, toughness: 10, name: char.skills.basic?.name }, 'basic', char.skills.basic?.name);
      if (certifiedBangerOf(ctx, self) > 0) {
        const tl = lv(ctx, self, 'talent');
        ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', tl, 2), punchlines: certifiedBangerOf(ctx, self), name: '有我在，把把都是順風局' });
      }
    },
  };

  /** 獎勵關：「狼尊時刻」: enhanced Basic during 【無敵玩家】. */
  const basicEnh: Ability = {
    id: 'basicEnh',
    kind: 'basic',
    name: '獎勵關：「狼尊時刻」',
    sp: 0,
    use: (ctx, self) => castEnhancedBasic(ctx, self),
  };

  /** Shoot屬性大爆發: +5 笑點, AoE 80–160% ATK Imaginary, −1 SP; holding 好活當賞 → +Talent #3 Elation DMG. */
  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    sp: -1,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'skill');
      ctx.addPunchlines(Math.round(sv(char, 'skill', l, 1)), self);
      void targets;
      const foes = ctx.enemiesOf(self).filter((t) => ctx.alive(t));
      if (!foes.length) return;
      ctx.attack(self, foes, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 0) }, toughness: 10, name: char.skills.skill?.name }, 'skill', char.skills.skill?.name);
      if (certifiedBangerOf(ctx, self) > 0) {
        const tl = lv(ctx, self, 'talent');
        const p = certifiedBangerOf(ctx, self);
        for (const x of foes) {
          if (ctx.alive(x)) ctx.hit(self, x, { element: el, kind: 'elation', elationScaling: sv(char, 'talent', tl, 2), punchlines: p, name: '有我在，把把都是順風局' });
        }
      }
    },
  };

  /** 無敵玩家，啟動！: enter 【無敵玩家】 and advance 100%. */
  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energyCost: ULT_COST,
    sp: 0,
    use: (ctx, self) => {
      ctx.advance(self, 1);
      enterInvincible(ctx, self);
    },
  };

  /** 朋友，這才是T0級秘技: 【怪怪怪味豆】 (free; triggers a fixed-99 box at each wave start). */
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '朋友，這才是T0級秘技',
    noTechniquePoint: true,
    use: (ctx, self) => {
      stateOf(ctx, self).techBean = true;
      ctx.note('秘技·朋友，這才是T0級秘技：召喚【怪怪怪味豆】，每個波次開始時觸發 1 次頭號補給盲盒');
    },
  };

  const inState = (ctx: Ctx, self: number): boolean => stateOf(ctx, self).inState;

  return {
    id,
    name: char.name,
    meterLabel: '隱藏分',
    specialGauge: {
      label: '隱藏分',
      ultThreshold: ULT_COST,
      maxCap: 300,
      acceptsExternalEnergy: false,
    },
    createState: (): YinlangState => ({
      inState: false,
      enhLeft: 0,
      boxProb: 1,
      techBean: false,
      firewallUsed: false,
      e2Progress: 0,
      started: false,
    }),
    abilities: { basic, basicEnh, skill, ult, technique },
    options: (ctx, self): ActionCommand[] => {
      const foes = ctx.enemiesOf(self);
      const out: ActionCommand[] = [];
      if (inState(ctx, self)) {
        out.push({ ability: 'basicEnh', targets: [] });
        if (ctx.st.sp >= 1 && foes.length) out.push({ ability: 'skill', targets: [foes[0]] });
        return out;
      }
      for (const t of foes) out.push({ ability: 'basic', targets: [t] });
      if (ctx.st.sp >= 1) for (const t of foes) out.push({ ability: 'skill', targets: [t] });
      return out;
    },
    ultOptions: (ctx, self) => (stateOf(ctx, self).inState || !ctx.enemiesOf(self).length ? [] : [{ ability: 'ult', targets: [] }]),
    decide: (ctx, self): ActionCommand => {
      const foes = ctx.enemiesOf(self);
      if (inState(ctx, self)) return { ability: 'basicEnh', targets: [] };
      if (!foes.length) return { ability: 'basic', targets: [] };
      if (ctx.st.sp >= 1) return { ability: 'skill', targets: [foes[0]] };
      return { ability: 'basic', targets: [foes[0]] };
    },
    /** 【隱藏分】 is the Energy bar: 300 base (60 to cast + 240 overflow); ascended 360 / 999. */
    maxEnergy: (ctx) => {
      const tier = getAhaAscension(ctx);
      return tier > 0 ? Math.round(ASCEND[tier - 1][0]) : BASE_MAX;
    },
    ultThreshold: () => ULT_COST,
    energyGain: () => 0,
    immune: (ctx, self, spec) => (spec.kind === 'control' ? inState(ctx, self) : false),
    statsFrom: (ctx, self, pool): Stats | undefined => {
      const out: Stats = {};
      const hidden = Math.max(0, ctx.unit(self).energy);
      const tl = lv(ctx, self, 'talent');
      // 每點隱藏分 → 暴擊率 +0.2–0.5% (#4); 暴擊率達 100% 後其餘每點 → 暴擊傷害 +0.4–1.0% (#6).
      const crPer = sv(char, 'talent', tl, 3);
      const cdPer = sv(char, 'talent', tl, 5);
      if (hidden > 0 && crPer > 0) {
        const poolCr = pool.CR ?? 0;
        const need = poolCr >= 1 ? 0 : (1 - poolCr) / crPer;
        const crPoints = Math.min(hidden, need);
        const crAdd = crPoints * crPer;
        const beyond = hidden - crPoints;
        if (crAdd > 0) out.CR = crAdd;
        if (beyond > 0) out.CD = beyond * cdPer;
      }
      // A1 假結局速通攻略: SPD ≥ 160 → 歡愉度 +50%, +2% per SPD over (max 100 counted).
      const baseSpd = ctx.def(self).base.SPD ?? 0;
      const spd = baseSpd * (1 + (pool.SPD_P ?? 0)) + (pool.SPD_F ?? 0) + (pool.SPD_C ?? 0);
      if (spd >= A1_PARAMS[0] - 1e-9) {
        out.ELATION = A1_PARAMS[1] + Math.min(A1_PARAMS[4], spd - A1_PARAMS[0]) * A1_PARAMS[3];
      }
      // 歡愉萬相★全像幻象: CRIT DMG +40% while ascended.
      const tier = getAhaAscension(ctx);
      if (tier > 0) out.CD = (out.CD ?? 0) + ASCEND[tier - 1][2];
      return Object.keys(out).length ? out : undefined;
    },
    elationSkill: (ctx, self, punchlines) => {
      const st = stateOf(ctx, self);
      // A2 真結局解鎖條件: counted 笑點 ≥20 → +20 隱藏分; ≥40 → +20 more.
      if (punchlines >= A2_PARAMS[0] - 1e-9) gainHidden(ctx, self, A2_PARAMS[2], '真結局解鎖條件');
      if (punchlines >= A2_PARAMS[1] - 1e-9) gainHidden(ctx, self, A2_PARAMS[3], '真結局解鎖條件');
      const l = elationLv(ctx, self);
      if (!st.inState) {
        // 殿堂級操作回放: gain 15 隱藏分.
        gainHidden(ctx, self, Math.round(ELATION_NORMAL[l - 1]), '殿堂級操作回放');
        return { name: '殿堂級操作回放', targets: [], allyTargeted: true };
      }
      // 崩壞級傷害演示: 6 random hits of 45–112.5% Elation DMG; resets the box probability.
      const row = ELATION_ENHANCED[Math.max(1, Math.min(ELATION_ENHANCED.length, l)) - 1];
      const hits = Math.round(row[1]);
      const p = Math.max(0, punchlines) * (eid(ctx, self) >= 4 ? 6 : 1); // E4: counts 5× more 笑點
      const targets: number[] = [];
      const name = '崩壞級傷害演示';
      for (let k = 0; k < hits; k++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        targets.push(t);
        ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: row[0], punchlines: p, toughness: ELATION_SKILL_TOUGHNESS, name });
      }
      st.boxProb = 1;
      return { name, targets };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
          }
          st.firewallUsed = false;
          lockWeaknessAll(ctx, self);
          beanBox(ctx, self);
          break;
        }
        case 'waveStart': {
          st.firewallUsed = false;
          lockWeaknessAll(ctx, self);
          if (st.inState && eid(ctx, self) >= 1) {
            for (const t of ctx.enemiesOf(self)) {
              if (ctx.alive(t)) ctx.apply(t, { id: E1_VULN, name: '乙太編輯：星魂+1', kind: 'debuff', stats: { VULN: 0.2 }, manualTurns: true, unique: true, durationLabel: '無敵玩家結界' }, self);
            }
          }
          beanBox(ctx, self);
          break;
        }
        case 'enemyEnter': {
          lockWeakness(ctx, self, event.unit);
          if (st.inState && eid(ctx, self) >= 1 && ctx.isEnemy(event.unit) && ctx.alive(event.unit)) {
            // E1: enemies inside the 【無敵玩家】 field take +20% DMG — including later arrivals.
            ctx.apply(event.unit, { id: E1_VULN, name: '乙太編輯：星魂+1', kind: 'debuff', stats: { VULN: 0.2 }, manualTurns: true, unique: true, durationLabel: '無敵玩家結界' }, self);
          }
          break;
        }
        case 'phaseChange': {
          if (st.inState && eid(ctx, self) >= 1 && ctx.isEnemy(event.unit) && ctx.alive(event.unit)) {
            ctx.apply(event.unit, { id: E1_VULN, name: '乙太編輯：星魂+1', kind: 'debuff', stats: { VULN: 0.2 }, manualTurns: true, unique: true, durationLabel: '無敵玩家結界' }, self);
          }
          break;
        }
        case 'punchlineGain': {
          // 獲得笑點時，銀狼LV.999 獲得等量隱藏分.
          if (event.amount > 0) gainHidden(ctx, self, event.amount, '笑點→隱藏分');
          break;
        }
        case 'bangerGain': {
          // 歡愉萬相★全像幻象: every 絕活共賞 gained → 20% / 40% of it as 隱藏分.
          const tier = event.unit === self ? getAhaAscension(ctx) : 0;
          if (tier > 0 && event.amount > 0) {
            const gain = Math.floor(event.amount * ASCEND[tier - 1][1]);
            if (gain > 0) gainHidden(ctx, self, gain, '歡愉萬相★全像幻象');
          }
          break;
        }
        case 'sp': {
          // 結界內我方目標每消耗 1 個戰技點 → 機率觸發 1 次頭號補給盲盒 (while holding 好活當賞).
          if (event.delta >= 0 || !st.inState || !ctx.alive(self)) break;
          if (event.unit !== undefined && ctx.def(event.unit).side !== 'ally') break;
          for (let k = 0; k < -event.delta; k++) {
            if (certifiedBangerOf(ctx, self) <= 0) break;
            if (ctx.random() < st.boxProb) {
              st.boxProb *= BOX_DECAY;
              triggerBox(ctx, self);
            }
          }
          break;
        }
        case 'statusApplied': {
          // 999安全卫士: an enemy applies a control debuff to an ally → all allies gain 【防火牆】 (once per wave).
          if (st.firewallUsed || !ctx.alive(self)) break;
          if (ctx.def(event.target).side !== 'ally') break;
          if (event.source < 0 || ctx.def(event.source).side !== 'enemy') break;
          const inst = ctx.status(event.target, event.id);
          if (!inst || inst.kind !== 'control') break;
          st.firewallUsed = true;
          for (const a of ctx.teamTargetsOf(self)) {
            if (ctx.alive(a)) ctx.apply(a, { id: FIREWALL, name: '防火牆', kind: 'buff', turns: FIREWALL_TURNS }, self);
          }
          ctx.note('999安全卫士：我方全體獲得【防火牆】（1 回合）');
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            st.inState = false;
            st.enhLeft = 0;
            st.e2Progress = 0;
            for (let i = 0; i < ctx.count(); i++) {
              ctx.removeStatus(i, E1_VULN);
              ctx.removeStatus(i, FIREWALL);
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

/**
 * 999安全卫士 (exclusive effect): while 【防火牆】 is on an ally, control debuffs from enemies are negated.
 * Attached to all allied characters by `team.ts` when 銀狼LV.999 is in the party.
 */
export function yinlangFirewallAura(): Module {
  return {
    id: 'aura:1506',
    name: '銀狼LV.999·999安全卫士',
    immune: (ctx, self, spec) => spec.kind === 'control' && ctx.status(self, FIREWALL) !== undefined,
  };
}
