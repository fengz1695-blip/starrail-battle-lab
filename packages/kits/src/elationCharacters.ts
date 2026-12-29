import type { Ability, Ctx, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';
import { addCertifiedBanger, certifiedBangerOf, getAhaAscension, invokeElationSkill, maxTeamCertifiedBanger } from './elation.ts';

/** Raw Bilibili Wiki Elation Skill tables for Trailblazer (8009/8010), levels 1–15. */
const TB_ELATION_RANDOM = [0.1, 0.11, 0.12, 0.13, 0.14, 0.15, 0.1625, 0.175, 0.1875, 0.2, 0.21, 0.22, 0.23, 0.24, 0.25];
const TB_ELATION_FINAL = [0.3, 0.33, 0.36, 0.39, 0.42, 0.45, 0.4875, 0.525, 0.5625, 0.6, 0.63, 0.66, 0.69, 0.72, 0.75];
/** Raw 800929 歡愉萬相★主角光環 (tier 1 / tier 2): [extra Ult CD, extra TB Elation Skill mult increase, Aha True DMG ratio]. */
const TB_ASCENSION_800929: number[][] = [
  [0.2, 2, 0.2],
  [0.3, 3, 0.2],
];

interface TrailblazerElationState {
  /** E1: stacks of the next-Ultimate Certified Banger bonus (max 3). */
  e1Stacks: number;
  /** A6: the next Skill gains +2 Certified Banger after an ally cast an Elation Skill. */
  pendingBanger: number;
  /** Technique: team ELATION buff to apply at the next battle start. */
  techEl: number;
  /** 800929: multiplier factor (>1) for the extra Trailblazer Elation Skill before Aeon ★ Aha, and damage tally. */
  ascExtraMult?: number;
  ascDamageTally?: number;
}

/**
 * Trailblazer • Elation (8009/8010). This is the first Elation-path kit wired to the engine's
 * Elation framework (Punchline / Aha Instant / Certified Banger / Elation DMG).
 */
export function trailblazerElationKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: 'Lightning' = 'Lightning';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 5 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 3 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 5 ? 2 : 0));
    return Math.min(15, base + (e >= 3 ? 2 : 0));
  };
  const elationLv = (ctx: Ctx, self: number): number => {
    const e = eid(ctx, self);
    return Math.min(15, skLevel(ctx, self, char, 'skill') + (e >= 3 ? 1 : 0) + (e >= 5 ? 1 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): TrailblazerElationState => modState<TrailblazerElationState>(ctx, self, id);
  const hasBanger = (ctx: Ctx, self: number): boolean => certifiedBangerOf(ctx, self) > 0;
  /** Ultimate: dispels every control debuff on the target (not one arbitrary debuff). */
  const cleanseControls = (ctx: Ctx, target: number): void => {
    const control = ctx.unit(target).statuses.filter((s) => s.kind === 'control' || s.control !== undefined);
    for (const s of control) ctx.removeStatus(target, s.id);
    if (control.length) ctx.note(`解除 ${ctx.def(target).name} 的控制類負面效果 ×${control.length}`);
  };

  const syncA2 = (ctx: Ctx, self: number): void => {
    const atk = ctx.stats(self).ATK ?? 0;
    const bonus = Math.min(0.6, Math.max(0, Math.floor((atk - 1000) / 200)) * 0.1);
    const existing = ctx.status(self, 'tb:elationA2');
    if (bonus <= 0) {
      if (existing) ctx.removeStatus(self, 'tb:elationA2');
      return;
    }
    if (existing) {
      if ((existing.stats?.ELATION ?? 0) === bonus) return;
      existing.stats = { ELATION: bonus };
      ctx.touch(self);
    } else {
      ctx.apply(self, { id: 'tb:elationA2', name: '快哉快哉', kind: 'buff', stats: { ELATION: bonus } }, self);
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
      ctx.attack(self, t, { element: el, kind: 'basic', scaling: { ATK: sv(char, 'basic', lv(ctx, self, 'basic'), 0) }, toughness: char.skills.basic?.toughness ?? 10 }, 'basic', char.skills.basic?.name);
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
      if (enemies.length) ctx.attack(self, enemies, { element: el, kind: 'skill', scaling: { ATK: sv(char, 'skill', l, 0) }, toughness: char.skills.skill?.toughness ?? 20 }, 'skill', char.skills.skill?.name);
      const st = stateOf(ctx, self);
      let banger = sv(char, 'skill', l, 1);
      if (st.pendingBanger > 0) {
        banger += st.pendingBanger;
        st.pendingBanger = 0;
      }
      // Talent checks whether the wearer already held Certified Banger before this Skill.
      const hadBanger = hasBanger(ctx, self);
      addCertifiedBanger(ctx, self, banger, self);
      if (hadBanger) {
        const extra = sv(char, 'talent', lv(ctx, self, 'talent'), 2);
        const p = maxTeamCertifiedBanger(ctx);
        for (const t of enemies) {
          if (!ctx.alive(t)) continue;
          ctx.hit(self, t, { element: el, kind: 'elation', elationScaling: extra, punchlines: p, name: '風暴甚是喧囂·歡愉' });
        }
      }
      if (eid(ctx, self) >= 1) st.e1Stacks = Math.min(3, st.e1Stacks + 1);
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
      const st = stateOf(ctx, self);
      ctx.addPunchlines(sv(char, 'ult', l, 5), self);
      const target = targets[0] ?? self;
      if (!ctx.alive(target)) return;
      cleanseControls(ctx, target);
      const ascTier = getAhaAscension(ctx);
      const ascRow = ascTier > 0 ? TB_ASCENSION_800929[ascTier - 1] : undefined;
      const cdVal = sv(char, 'ult', l, 0) + (ascRow ? ascRow[0] : 0);
      const cdTurns = sv(char, 'ult', l, 1);
      if (ascRow) {
        // 800929 歡愉萬相★主角光環: CRIT DMG buff increases and applies to all allies.
        for (const a of ctx.alliesOf(self)) {
          if (ctx.alive(a)) ctx.apply(a, { id: 'tb:ult', name: '放心飛，開拓永相隨！', kind: 'buff', stats: { CD: cdVal }, turns: cdTurns }, self);
        }
      } else {
        ctx.apply(target, { id: 'tb:ult', name: '放心飛，開拓永相隨！', kind: 'buff', stats: { CD: cdVal }, turns: cdTurns }, self);
      }
      if (eid(ctx, self) >= 2) ctx.apply(target, { id: 'tb:ultE2', name: '名場面醞釀中……', kind: 'buff', stats: { ELATION: 0.12 }, turns: 2 }, self);
      const targetDef = ctx.def(target);
      if (targetDef.kit.elationSkill) {
        let banger = sv(char, 'ult', l, 3);
        if (st.e1Stacks > 0) {
          banger += 2 * st.e1Stacks;
          st.e1Stacks = 0;
        }
        addCertifiedBanger(ctx, target, banger, self);
        let ahaTally: number | undefined;
        // 800929: before triggering Aeon ★ Aha's Elation Skill, cast an extra boosted TB Elation Skill using max team Certified Banger.
        if (ascRow && targetDef.kit.id === 'char:1511' && ctx.alive(self)) {
          st.ascExtraMult = 1 + ascRow[1];
          st.ascDamageTally = 0;
          try {
            invokeElationSkill(ctx, self, maxTeamCertifiedBanger(ctx), { inAhaInstant: false, extraAhaTurn: false });
            ahaTally = st.ascDamageTally;
          } finally {
            st.ascExtraMult = undefined;
            st.ascDamageTally = undefined;
          }
        }
        invokeElationSkill(ctx, target, sv(char, 'ult', l, 4), {
          inAhaInstant: false,
          extraAhaTurn: false,
          ...(ahaTally !== undefined ? { ahaDamageTally: ahaTally } : {}),
        });
      } else {
        ctx.advance(target, sv(char, 'ult', l, 2));
      }
      // A4 跟你爆了: after Ultimate, recover 1 Skill Point.
      ctx.changeSp(1, self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      st.techEl = ctx.random() < 0.3 ? 0.3 : 0.2;
      ctx.note(`秘技：下一次戰鬥開始時我方全體歡愉度 +${(st.techEl * 100).toFixed(0)}%（3 回合）`);
    },
  };

  const kit: Kit = {
    id,
    name: char.name,
    createState: (): TrailblazerElationState => ({ e1Stacks: 0, pendingBanger: 0, techEl: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...enemies.map((t) => ({ ability: 'skill', targets: [t] }))];
    },
    ultOptions: (ctx, self) => ctx.alliesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    // A4 跟你爆了: CRIT Rate +15%.
    stats: () => ({ CR: 0.15 }),
    elationSkill: (ctx, self, punchlines) => {
      const l = elationLv(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      const st = stateOf(ctx, self);
      const mult = st.ascExtraMult ?? 1;
      for (let i = 0; i < 8; i++) {
        const t = randomFoe(ctx, self);
        if (t < 0) break;
        const res = ctx.attack(self, t, { element: el, kind: 'elation', elationScaling: TB_ELATION_RANDOM[l - 1] * mult, punchlines, name: '我說歡愉，你耳朵聾嗎？' }, 'elation', '我說歡愉，你耳朵聾嗎？');
        if (st.ascDamageTally !== undefined) for (const r of res) st.ascDamageTally += r.damage;
      }
      const finalTargets = ctx.enemiesOf(self);
      if (finalTargets.length) {
        const each = (TB_ELATION_FINAL[l - 1] * mult) / finalTargets.length;
        for (const t of finalTargets) {
          if (ctx.alive(t)) {
            const res = ctx.attack(self, t, { element: el, kind: 'elation', elationScaling: each, punchlines, name: '我說歡愉，你耳朵聾嗎？·終章' }, 'elation', '我說歡愉，你耳朵聾嗎？·終章');
            if (st.ascDamageTally !== undefined) for (const r of res) st.ascDamageTally += r.damage;
          }
        }
      }
      if (eid(ctx, self) >= 4) {
        for (const t of finalTargets) if (ctx.alive(t)) ctx.apply(t, { id: 'tb:elationE4', name: '拯救世界，無需理由', kind: 'debuff', stats: { VULN: 0.1 }, turns: 2 }, self);
      }
      if (eid(ctx, self) >= 6) ctx.apply(self, { id: 'tb:elationE6', name: '銀河傳奇，登場！', kind: 'buff', stats: { CD: 1.0 }, turns: 3 }, self);
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        syncA2(ctx, self);
        if (st.techEl > 0) {
          for (const a of ctx.alliesOf(self)) if (ctx.alive(a)) ctx.apply(a, { id: 'tb:techEl', name: '燃起來了！', kind: 'buff', stats: { ELATION: st.techEl }, turns: 3 }, self);
          st.techEl = 0;
        }
      } else if (event.type === 'turnStart' && event.unit === self) {
        syncA2(ctx, self);
      } else if (event.type === 'abilityEnd') {
        syncA2(ctx, self);
      }
      if (event.type === 'afterAttack' && event.unit === self && event.kind !== 'technique') {
        ctx.restoreEnergy(self, 10, '天賦·英雄一笑，生死難料');
        ctx.addPunchlines(3, self);
      }
      if (event.type === 'elationSkill' && ctx.def(event.unit).side === 'ally') {
        st.pendingBanger = 2;
      }
    },
  };
  return kit;
}
