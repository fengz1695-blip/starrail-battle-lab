import type { Ability, Ctx, Element, Kit, UnitDef } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { atkHit, cleanseOne, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

export const DH_PERM_KIT_ID = 'char:1414';
export const DH_SPIRIT_KIT_ID = 'dhp:spirit';

interface DhpState {
  /** The current 【同袍】 ally (-1 when none). */
  companion: number;
  /** Empowered 【龍靈】 actions remaining (Ultimate). */
  spiritEnh: number;
  /** Sequence for unique 丹恆•騰荒 shield status ids (stacking shields). */
  shieldSeq: number;
  /** Technique 141407 地坼 pending: auto-cast Skill for 0 SP at battle start. */
  tech?: boolean;
}

const stateOf = (ctx: Ctx, self: number): DhpState => modState<DhpState>(ctx, self, DH_PERM_KIT_ID);

function spiritOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === DH_SPIRIT_KIT_ID && d.master === master) return i;
  }
  return -1;
}

/** SKILL / TALENT / ULT level with 丹恆•騰荒's eidolon bumps (E3: ult +2, basic +1; E5: skill +2, talent +2). */
function dhpLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const e = eid(ctx, self);
  const base = skLevel(ctx, self, char, kind);
  if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
  if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
  if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
  return Math.min(15, base + (e >= 5 ? 2 : 0));
}

/** Skill shield amount for one ally (also the cap basis: 3× this). */
function skillShieldAmount(ctx: Ctx, self: number, char: CharacterData): number {
  const atk = ctx.stats(self).ATK ?? 0;
  const l = dhpLv(ctx, self, char, 'skill');
  return atk * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 1);
}

/** Sum of live 丹恆•騰荒 shields (our own statuses) on `target`. */
function dhpShieldTotal(ctx: Ctx, target: number): number {
  let total = 0;
  for (const s of ctx.unit(target).statuses) {
    if (s.id.startsWith('dhp:shield') && (s.shield ?? 0) > 0) total += s.shield ?? 0;
  }
  return total;
}

/**
 * Grant a stacking shield to every ally: the total of 丹恆•騰荒's shields on one ally never
 * exceeds 3× the current Skill shield. `factor` lets the Ultimate / Talent / E2 scale the shield.
 */
function grantTeamShield(ctx: Ctx, self: number, char: CharacterData, amount: number): void {
  const st = stateOf(ctx, self);
  const boost = 1 + (ctx.stats(self).SHIELD_BOOST ?? 0);
  // `dhpShieldTotal` sums already-boosted `s.shield`, while `ctx.addShield` multiplies its argument by `boost`.
  const effCap = 3 * skillShieldAmount(ctx, self, char) * boost;
  const effAmount = amount * boost;
  const turns = Math.round(sv(char, 'skill', dhpLv(ctx, self, char, 'skill'), 2));
  for (const a of ctx.alliesOf(self)) {
    if (!ctx.alive(a)) continue;
    const have = dhpShieldTotal(ctx, a);
    const effAdd = Math.min(effAmount, effCap - have);
    if (effAdd <= 1e-9) continue;
    st.shieldSeq += 1;
    ctx.addShield(a, { id: `dhp:shield:${st.shieldSeq}`, name: '亢龍有悔', amount: effAdd / boost, turns, source: self });
  }
}

/** Clear all companion-linked state and statuses (companion switched, down, or DH down). */
function clearCompanion(ctx: Ctx, self: number, char: CharacterData): void {
  const st = stateOf(ctx, self);
  const old = st.companion;
  st.companion = -1;
  const spirit = spiritOf(ctx, self);
  if (spirit >= 0) ctx.setMaster(spirit, -1);
  if (old >= 0) {
    for (const s of ctx.unit(old).statuses) {
      if (['dhp:companion', 'dhp:a2', 'dhp:e4', 'dhp:e6def', 'dhp:e1'].includes(s.id)) ctx.removeStatus(old, s.id);
    }
  }
  for (let i = 0; i < ctx.count(); i++) if (ctx.isEnemy(i)) ctx.removeStatus(i, 'dhp:e6');
  ctx.touch(self);
  void char;
}

/** Apply 【同袍】 to `target` with all companion-linked effects. */
function applyCompanion(ctx: Ctx, self: number, char: CharacterData, target: number): void {
  if (!ctx.alive(target)) return;
  const spirit = spiritOf(ctx, self);
  const wasInactive = spirit >= 0 && (ctx.masterOf(spirit) === undefined || ctx.masterOf(spirit)! < 0);
  clearCompanion(ctx, self, char);
  const st = stateOf(ctx, self);
  st.companion = target;
  if (spirit >= 0) {
    // 龍靈 belongs to the 【同袍】 ally (recognized by Sunday, 奇想蕉樂園, 英豪, 縱然山河萬程).
    ctx.setMaster(spirit, target);
    if (wasInactive) {
      const spd = ctx.stats(spirit).SPD ?? 165;
      ctx.unit(spirit).av = spd > 0 ? ctx.rules.cycleAv / spd : Number.POSITIVE_INFINITY;
    }
  }
  ctx.apply(target, { id: 'dhp:companion', name: '同袍', kind: 'buff', manualTurns: true, durationLabel: '僅最新目標' }, self);
  // A2 神秀: ATK + 15% of 丹恆•騰荒's ATK (applied as flat ATK from the current ATK).
  ctx.apply(target, { id: 'dhp:a2', name: '神秀', kind: 'buff', stats: { ATK_F: 0.15 * (ctx.stats(self).ATK ?? 0) }, manualTurns: true, durationLabel: '同袍期間' }, self);
  // E4 金石立誓，此身為舟: the 同袍 takes 20% less DMG.
  if (eid(ctx, self) >= 4) ctx.apply(target, { id: 'dhp:e4', name: '金石立誓，此身為舟', kind: 'buff', stats: { DMG_REDUCTION: 0.2 }, manualTurns: true, durationLabel: '同袍期間' }, self);
  // E6 草木微塵皆入夢中: 同袍 ignores 12% DEF, all enemies take +20% DMG.
  if (eid(ctx, self) >= 6) {
    ctx.apply(target, { id: 'dhp:e6def', name: '草木微塵皆入夢中', kind: 'buff', stats: { DEF_PEN: 0.12 }, manualTurns: true, durationLabel: '同袍期間' }, self);
    for (const t of ctx.enemiesOf(self)) ctx.apply(t, { id: 'dhp:e6', name: '草木微塵皆入夢中', kind: 'debuff', stats: { VULN: 0.2 }, manualTurns: true, durationLabel: '同袍在場' }, self);
  }
  // E6: the 同袍 deals 330% ATK of its element to all enemies after the Ultimate — handled in ult.
}

export function danhengPermansorKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Physical';

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 20,
    sp: char.skills.basic?.sp ?? 1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', dhpLv(ctx, self, char, 'basic'), 0), char.skills.basic?.toughness ?? 10), 'basic', char.skills.basic?.name);
    },
  };

  const skill: Ability = {
    id: 'skill',
    kind: 'skill',
    name: char.skills.skill?.name,
    energy: char.skills.skill?.energy ?? 30,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const target = targets[0] ?? self;
      if (!ctx.alive(target)) return;
      applyCompanion(ctx, self, char, target);
      grantTeamShield(ctx, self, char, skillShieldAmount(ctx, self, char));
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
      if (!enemies.length) return;
      const st = stateOf(ctx, self);
      const l = dhpLv(ctx, self, char, 'ult');
      const atk = ctx.stats(self).ATK ?? 0;
      ctx.attack(self, enemies, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 20, { name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      // Team shield: ATK × params[3] + params[4], 3 turns, stacking up to 3× the Skill shield.
      grantTeamShield(ctx, self, char, atk * sv(char, 'ult', l, 3) + sv(char, 'ult', l, 4));
      // Empower the 龍靈 for params[2] actions (E2: +2).
      st.spiritEnh += Math.round(sv(char, 'ult', l, 2)) + (eid(ctx, self) >= 2 ? 2 : 0);
      const spirit = spiritOf(ctx, self);
      if (spirit >= 0) {
        if (eid(ctx, self) >= 2) ctx.advance(spirit, 1);
        ctx.touch(spirit);
      }
      // E1 蛻卻舊鱗的荒龍: restore 1 SP and 同袍 all-type RES PEN +18% for 3 turns.
      if (eid(ctx, self) >= 1) {
        ctx.changeSp(1, self);
        const c = st.companion;
        if (c >= 0 && ctx.alive(c)) ctx.apply(c, { id: 'dhp:e1', name: '蛻卻舊鱗的荒龍', kind: 'buff', stats: { RES_PEN: 0.18 }, turns: 3 }, self);
      }
      // E6: the 同袍 deals 330% of its ATK as its element to all enemies.
      if (eid(ctx, self) >= 6 && st.companion >= 0 && ctx.alive(st.companion)) {
        const c = st.companion;
        const cel = ctx.def(c).element;
        const catk = ctx.stats(c).ATK ?? 0;
        for (const t of enemies) if (ctx.alive(t)) ctx.hit(c, t, { element: cel, kind: 'additional', baseOverride: catk * 3.3, name: '草木微塵皆入夢中' });
      }
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '地坼',
    use: (ctx, self) => {
      // 141407 地坼: entering battle automatically casts Skill once on the 【同袍】 target without spending SP.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技·地坼：進入戰鬥後自動對我方目標施放 1 次不消耗戰技點的戰技');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): DhpState => ({ companion: -1, spiritEnh: 0, shieldSeq: 0 }),
    abilities: { basic, skill, ult, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? ctx.alliesOf(self).map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: ctx.enemiesOf(self) }] : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      if (ctx.st.sp >= 1 && !(st.companion >= 0 && ctx.alive(st.companion))) {
        // Pick the ally with the highest ATK as the 同袍.
        const best = [...ctx.alliesOf(self)].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0] ?? self;
        return { ability: 'skill', targets: [best] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        const spirit = spiritOf(ctx, self);
        if (spirit >= 0 && st.companion < 0) ctx.setMaster(spirit, -1);
        // A4 葳蕤: action advances by 40% at battle start.
        ctx.advance(self, 0.4);
        if (st.tech) {
          st.tech = false;
          const others = ctx.alliesOf(self).filter((a) => a !== self);
          const pool = others.length ? others : ctx.alliesOf(self);
          const best = [...pool].sort((a, b) => (ctx.stats(b).ATK ?? 0) - (ctx.stats(a).ATK ?? 0))[0] ?? self;
          applyCompanion(ctx, self, char, best);
          grantTeamShield(ctx, self, char, skillShieldAmount(ctx, self, char));
        }
      } else if (event.type === 'afterAttack' && event.kind !== 'technique' && ctx.alive(self)) {
        // A4: when the 同袍 attacks, restore 6 Energy and advance the 龍靈 by 15%.
        if (event.unit === st.companion && event.unit !== self) {
          ctx.restoreEnergy(self, 6, '行跡·葳蕤');
          const spirit = spiritOf(ctx, self);
          if (spirit >= 0) ctx.advance(spirit, 0.15);
        }
      } else if (event.type === 'unitDown') {
        if (event.unit === self) {
          clearCompanion(ctx, self, char);
        } else if (event.unit === st.companion) {
          clearCompanion(ctx, self, char);
        }
      }
    },
  };
}

/**
 * 龍靈 (Dragon Spirit) summon unit for 丹恆•騰荒 (1414). It cannot act while no 同袍 is on the
 * field, and stops acting once 丹恆•騰荒 or the 同袍 is knocked out.
 */
export function danhengPermansorSpiritDef(masterIndex: number, level: number, char: CharacterData): UnitDef {
  const kit: Kit = {
    id: DH_SPIRIT_KIT_ID,
    name: '龍靈',
    cannotAct: (ctx, self) => {
      const master = ctx.def(self).master ?? -1;
      if (master < 0 || !ctx.alive(master)) return true;
      const c = stateOf(ctx, master).companion;
      return !(c >= 0 && ctx.alive(c));
    },
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '龍靈·擺尾',
        sp: 0,
        energy: 0,
        use: (ctx, spirit) => {
          const master = ctx.def(spirit).master ?? -1;
          if (master < 0 || !ctx.alive(master)) return;
          const st = stateOf(ctx, master);
          const c = st.companion;
          const tl = dhpLv(ctx, master, char, 'talent');
          // Talent: dispel 1 debuff from every ally.
          for (let i = 0; i < ctx.count(); i++) {
            if (ctx.def(i).side === 'ally' && !ctx.def(i).summon && ctx.alive(i)) cleanseOne(ctx, i);
          }
          // Talent shield: ATK × params[0] + params[1], 3 turns, stacking cap 3× the Skill shield.
          const atk = ctx.stats(master).ATK ?? 0;
          const enhanced = st.spiritEnh > 0;
          const ultLv = dhpLv(ctx, master, char, 'ult');
          const e2 = eid(ctx, master) >= 2;
          const shieldMul = enhanced && e2 ? 2 : 1;
          grantTeamShield(ctx, master, char, (atk * sv(char, 'talent', tl, 0) + sv(char, 'talent', tl, 1)) * shieldMul);
          if (enhanced) {
            st.spiritEnh -= 1;
            ctx.touch(master);
            const enemies = ctx.enemiesOf(master);
            if (!enemies.length) return;
            // Enhanced action: all enemies take params[1] (Ultimate) ATK Physical from Dan Heng + companion ATK × params[7] of the companion's element dealt by the companion.
            const compAlive = c >= 0 && ctx.alive(c);
            const compAtk = compAlive ? ctx.stats(c).ATK ?? 0 : 0;
            const compEl = compAlive ? ctx.def(c).element : ctx.def(master).element;
            ctx.attack(master, enemies, atkHit(ctx.def(master).element, 'fua', sv(char, 'ult', ultLv, 1), 0, { name: '龍靈·強化擺尾' }), 'fua', '龍靈·強化擺尾');
            if (compAlive && compAtk > 0) {
              const compMul = sv(char, 'ult', ultLv, 7) * (e2 ? 2 : 1);
              for (const foe of enemies) {
                if (ctx.alive(foe)) ctx.hit(c, foe, { element: compEl, kind: 'additional', scaling: { ATK: compMul }, name: '龍靈·同袍屬性附加' });
              }
            }
            // A6 崢嶸: enhanced action also hits the highest-HP enemy for 40% companion ATK of its element.
            if (compAlive && compAtk > 0) {
              const top = [...ctx.enemiesOf(master)].sort((a, b) => (ctx.stats(b).HP ?? 0) - (ctx.stats(a).HP ?? 0))[0];
              if (top !== undefined && ctx.alive(top)) ctx.hit(c, top, { element: compEl, kind: 'additional', baseOverride: compAtk * 0.4, name: '崢嶸' });
            }
          } else {
            // A6 崢嶸: the unenhanced action shields the ally with the lowest shield by 5% ATK + 100.
            let low = -1;
            let lowShield = Infinity;
            for (const a of ctx.alliesOf(master)) {
              const s = ctx.unit(a).statuses.reduce((sum, x) => sum + (x.shield ?? 0), 0);
              if (s < lowShield) {
                lowShield = s;
                low = a;
              }
            }
            if (low >= 0 && ctx.alive(low)) {
              const boost = 1 + (ctx.stats(master).SHIELD_BOOST ?? 0);
              const effCap = 3 * skillShieldAmount(ctx, master, char) * boost;
              const have = dhpShieldTotal(ctx, low);
              const effAdd = Math.min((atk * 0.05 + 100) * boost, effCap - have);
              if (effAdd > 1e-9) {
                st.shieldSeq += 1;
                ctx.addShield(low, { id: `dhp:shield:${st.shieldSeq}`, name: '崢嶸', amount: effAdd / boost, turns: Math.round(sv(char, 'talent', tl, 2)), source: master });
              }
            }
          }
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `dhp-spirit:${masterIndex}`,
    name: '龍靈',
    side: 'ally',
    order: 104 + masterIndex,
    element: 'Physical',
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: sv(char, 'talent', 15, 4) },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    master: masterIndex,
    kit,
  };
}

