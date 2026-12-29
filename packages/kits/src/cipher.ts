import type { Ability, Ctx, Element, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, skLevel, sv, tryDebuff, type SkillKind } from './helpers.ts';

const PATRON = 'cipher:patron';

interface CipherState {
  /** The 【老主顧】 enemy (-1 when none). */
  patron: number;
  /** Recorded damage value (accumulated from allies' non-true damage; cleared by the Ultimate). */
  record: number;
  /** Talent follow-ups already launched this turn (reset at Cipher's turn start). */
  fuaUsed: number;
  /** Set while the talent follow-up's hits are resolving (E6 bonus recording). */
  fuaActive: boolean;
  /** Set while the Ultimate's true-damage hits resolve (not recorded). */
  trueHit: boolean;
  /** Set while the technique's opening attack resolves: its damage is recorded at 3× (穿靴子的貓 +200%). */
  techHit?: boolean;
}

/** Technique 140607 穿靴子的貓: opening attack 100% ATK Quantum to all enemies; the record gained from it +200%. */
const TECH_ATK = 1;
const TECH_RECORD_MULT = 3;

/**
 * 賽飛兒 Cipher (1406) — Nihility / Quantum. She marks one enemy as 【老主顧】 (the strongest
 * current target), launches a follow-up attack when allies hit it (once per turn), records a
 * share of non-true damage dealt to enemies, and converts the record into true damage with her
 * Ultimate.
 */
export function cipherKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Quantum';
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): CipherState => modState<CipherState>(ctx, self, id);
  const recordBase = (ctx: Ctx, self: number): number => sv(char, 'talent', lv(ctx, self, 'talent'), 1);
  /** A2 神行寶鞋: SPD ≥ 140 / 170 → CR +25% / +50% and recorded value +50% / +100%. */
  const speedTier = (ctx: Ctx, self: number): number => {
    const spd = ctx.stats(self).SPD ?? 0;
    return spd >= 170 - 1e-9 ? 2 : spd >= 140 - 1e-9 ? 1 : 0;
  };
  /** Multiplier on the recorded value: E1 ×1.5, A2 SPD tiers ×1.5 / ×2. */
  const recordMult = (ctx: Ctx, self: number): number => {
    const tier = speedTier(ctx, self);
    const speedMult = tier === 2 ? 2 : tier === 1 ? 1.5 : 1;
    const e1 = eid(ctx, self) >= 1 ? 1.5 : 1;
    return speedMult * e1;
  };
  /** Record a share of non-true damage dealt by allies (`amount` is the actual damage dealt). */
  const recordDamage = (ctx: Ctx, self: number, amount: number, rate: number): void => {
    if (amount <= 0 || rate <= 0) return;
    const st = stateOf(ctx, self);
    st.record += amount * rate;
    ctx.touch(self);
  };
  /** Mark `target` as the only 【老主顧】. */
  const setPatron = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    if (st.patron === target && ctx.status(target, PATRON)) return;
    if (st.patron >= 0) ctx.removeStatus(st.patron, PATRON);
    for (let i = 0; i < ctx.count(); i++) if (ctx.status(i, PATRON) && i !== target) ctx.removeStatus(i, PATRON);
    st.patron = target;
    if (target >= 0 && ctx.alive(target)) ctx.apply(target, { id: PATRON, name: '老主顧', kind: 'debuff', manualTurns: true, durationLabel: '最新目標' }, self);
    ctx.touch(self);
  };
  /** Pick the living enemy with the highest Max HP. */
  const highestHpEnemy = (ctx: Ctx, self: number): number => {
    let best = -1;
    let bestHp = -1;
    for (const t of ctx.enemiesOf(self)) {
      const hp = ctx.stats(t).HP ?? 0;
      if (hp > bestHp) {
        bestHp = hp;
        best = t;
      }
    }
    return best;
  };
  const ensurePatron = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    const alive =
      st.patron >= 0 &&
      ctx.alive(st.patron) &&
      ctx.isEnemy(st.patron) &&
      ctx.status(st.patron, PATRON) !== undefined;
    if (!alive) setPatron(ctx, self, highestHpEnemy(ctx, self));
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
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const l = lv(ctx, self, 'skill');
      const adj = adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a));
      // Weaken (DMG dealt −params[2]) on the target and neighbours with params[5] base chance, 2 turns.
      const weakSpec = { id: 'cipher:weaken', name: '虛弱', kind: 'debuff' as const, stats: { WEAKEN: sv(char, 'skill', l, 2) }, turns: Math.round(sv(char, 'skill', l, 3)) };
      for (const x of [t, ...adj]) tryDebuff(ctx, self, x, weakSpec, sv(char, 'skill', l, 5));
      // Cipher's ATK +params[4] for 2 turns (params[3]).
      ctx.apply(self, { id: 'cipher:skill', name: char.skills.skill?.name ?? 'skill', kind: 'buff', stats: { ATK_P: sv(char, 'skill', l, 4) }, turns: Math.round(sv(char, 'skill', l, 3)) }, self);
      ctx.attack(self, t, atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      for (const a of adj) {
        if (ctx.alive(a)) ctx.attack(self, a, atkHit(el, 'skill', sv(char, 'skill', l, 1), 10), 'skill', `${char.skills.skill?.name}·相鄰`);
      }
      // The Skill makes the primary target the 【老主顧】.
      if (ctx.alive(t)) setPatron(ctx, self, t);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      const record = st.record;
      const name = char.skills.ult?.name ?? 'ult';
      if (ctx.alive(t)) setPatron(ctx, self, t);
      // 1) params[0]% ATK Quantum to the target.
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30), 'ult', name);
      // 2) True damage equal to params[1]% (25%) of the record to the target.
      st.trueHit = true;
      if (ctx.alive(t) && record > 0) ctx.hit(self, t, { element: el, kind: 'ult', baseOverride: record * sv(char, 'ult', l, 1), trueDamage: true, name: `${name}·真實傷害` });
      // 3) params[3]% ATK Quantum to the target and neighbours, plus params[2]% (75%) of the record as
      //    true damage split evenly among all skill targets (target + living neighbours).
      const group = [t, ...adjacentFoes(ctx, self, t).filter((a) => ctx.alive(a))].filter((x) => ctx.alive(x));
      for (const x of group) ctx.attack(self, x, atkHit(el, 'ult', sv(char, 'ult', l, 3), 0, { name: `${name}·擴散` }), 'ult', `${name}·擴散`);
      if (record > 0 && group.length > 0) {
        const each = (record * sv(char, 'ult', l, 2)) / group.length;
        for (const x of group) if (ctx.alive(x)) ctx.hit(self, x, { element: el, kind: 'ult', baseOverride: each, trueDamage: true, name: `${name}·均分真實傷害` });
      }
      st.trueHit = false;
      // Clear the record; E6 大盜無名天地間 returns 20% of the cleared value.
      st.record = eid(ctx, self) >= 6 ? record * 0.2 : 0;
      ctx.touch(self);
    },
  };

  /** Talent follow-up attack on the 【老主顧】. */
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: char.skills.talent?.name,
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const tl = lv(ctx, self, 'talent');
      let t = targets[0] ?? st.patron;
      if (t === undefined || t < 0 || !ctx.alive(t) || !ctx.isEnemy(t)) t = ctx.enemiesOf(self)[0] ?? -1;
      if (t < 0) return;
      st.fuaActive = true;
      ctx.attack(self, t, atkHit(el, 'fua', sv(char, 'talent', tl, 0), char.skills.talent?.toughness ?? 20, {
        // E6: the talent follow-up's DMG +350%.
        ...(eid(ctx, self) >= 6 ? { dmgBoost: 3.5 } : {}),
        name: '熱情好客的多洛斯人',
      }), 'fua', '熱情好客的多洛斯人');
      // A6 偷天換日: the talent follow-up's CRIT DMG +100%.
      st.fuaActive = false;
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: '穿靴子的貓',
    use: (ctx, self) => {
      // 140607 穿靴子的貓 (params [15, 2, 1, 50]): entering battle while the blessing lasts deals 100% ATK
      // Quantum to all enemies; the record she gains from that damage is increased by 200%.
      const st = stateOf(ctx, self);
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return;
      st.techHit = true;
      try {
        ctx.attack(self, enemies, atkHit(el, 'technique', TECH_ATK, 20, { name: '穿靴子的貓' }), 'technique', '穿靴子的貓');
      } finally {
        st.techHit = false;
      }
    },
  };

  const markOnHit = (ctx: Ctx, self: number, targets: number[]): void => {
    // E2 焦頭爛額順手牽: Cipher hitting an enemy has a 120% base chance to apply +30% DMG taken for 2 turns.
    if (eid(ctx, self) < 2) return;
    for (const x of targets) {
      if (ctx.alive(x) && ctx.isEnemy(x)) tryDebuff(ctx, self, x, { id: 'cipher:e2', name: '焦頭爛額順手牽', kind: 'debuff', stats: { VULN: 0.3 }, turns: 2 }, 1.2);
    }
  };
  const FUA_CD = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 6 ? 1 : 1);

  return {
    id,
    name: char.name,
    createState: (): CipherState => ({ patron: -1, record: 0, fuaUsed: 0, fuaActive: false, trueHit: false }),
    abilities: { basic, skill, ult, technique, fua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      return [...enemies.map((t) => ({ ability: 'basic', targets: [t] })), ...(ctx.st.sp >= 1 ? enemies.map((t) => ({ ability: 'skill', targets: [t] })) : [])];
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })) : []),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      const target = st.patron >= 0 && enemies.includes(st.patron) ? st.patron : enemies[0];
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [target] } : { ability: 'basic', targets: [target] };
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      // A2 神行寶鞋: CRIT Rate +25% / +50% at SPD ≥ 140 / 170 (read outside the stats hook).
      const tier = speedTier(ctx, self);
      if (tier > 0) mods.critRate += tier === 2 ? 0.5 : 0.25;
      // A6 偷天換日: the talent follow-up's CRIT DMG +100%.
      if (hit.kind === 'fua' && hit.name === '熱情好客的多洛斯人') mods.critDmg += 1;
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      if (event.type === 'battleStart') {
        for (const t of ctx.enemiesOf(self)) {
          // A6 偷天換日: while Cipher is on the field all enemies take +40% DMG.
          ctx.apply(t, { id: 'cipher:a6', name: '偷天換日', kind: 'debuff', stats: { VULN: 0.4 }, manualTurns: true, durationLabel: '賽飛兒在場' }, self);
        }
        ensurePatron(ctx, self);
      } else if (event.type === 'waveStart' || event.type === 'enemyEnter') {
        if (!ctx.alive(self)) return;
        if (event.type === 'enemyEnter' && ctx.isEnemy(event.unit)) ctx.apply(event.unit, { id: 'cipher:a6', name: '偷天換日', kind: 'debuff', stats: { VULN: 0.4 }, manualTurns: true, durationLabel: '賽飛兒在場' }, self);
        ensurePatron(ctx, self);
      } else if (event.type === 'phaseChange') {
        // A Boss phase change clears its statuses: if 【老主顧】 was lost, immediately re-mark the target.
        if (ctx.alive(self)) ensurePatron(ctx, self);
      } else if (event.type === 'turnStart' && event.unit === self) {
        st.fuaUsed = 0;
        ensurePatron(ctx, self);
      } else if (event.type === 'afterHit') {
        // Record non-true damage dealt by allies (Cipher included): talent rate against the 【老主顧】,
        // A4 8% against other enemies; E6 adds an extra 16% for the talent follow-up's damage.
        if (!ctx.alive(self) || ctx.def(event.source).side !== 'ally' || !ctx.isEnemy(event.target) || st.trueHit) return;
        const mult = recordMult(ctx, self) * (st.techHit ? TECH_RECORD_MULT : 1);
        const base = recordBase(ctx, self);
        if (event.target === st.patron) {
          recordDamage(ctx, self, event.damage, base * mult);
          if (st.fuaActive && eid(ctx, self) >= 6) recordDamage(ctx, self, event.damage, 0.16 * mult);
        } else {
          // A4 三百俠盜: 8% of non-true damage dealt to enemies other than the 【老主顧】.
          recordDamage(ctx, self, event.damage, 0.08 * mult);
        }
      } else if (event.type === 'afterAttack' && ctx.alive(self) && ctx.def(event.unit).side === 'ally') {
        // E4 東窗事發一溜煙: after an ally attack hits the 【老主顧】, an additional 50% ATK hit.
        const p = st.patron;
        if (eid(ctx, self) >= 4 && p >= 0 && ctx.alive(p) && event.targets.includes(p)) {
          ctx.hit(self, p, atkHit(el, 'additional', 0.5, 0, { name: '東窗事發一溜煙' }));
        }
        // Talent: another ally's attack on the 【老主顧】 → follow-up (once per turn).
        if (event.unit !== self && p >= 0 && ctx.alive(p) && event.targets.includes(p) && st.fuaUsed < FUA_CD(ctx, self)) {
          st.fuaUsed += 1;
          if (eid(ctx, self) >= 1) ctx.apply(self, { id: 'cipher:e1', name: '察言觀色看笑臉', kind: 'buff', stats: { ATK_P: 0.8 }, turns: 2 }, self);
          ctx.queueFua(self, 'fua', [p]);
        }
        // E2: hits by Cipher's own attacks mark enemies.
        if (event.unit === self) markOnHit(ctx, self, event.targets);
      } else if (event.type === 'unitDown') {
        if (event.unit === self) {
          // A6 debuff disappears with Cipher (the engine clears her own statuses only, not enemy ones).
          for (let i = 0; i < ctx.count(); i++) {
            if (ctx.isEnemy(i)) ctx.removeStatus(i, 'cipher:a6');
          }
        } else if (event.unit === st.patron) {
          st.patron = -1;
          if (ctx.alive(self)) ensurePatron(ctx, self);
        }
      }
    },
  };
}
