import type { Ability, Ctx, Element, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { atkHit, eid, modState, skLevel, sv, type SkillKind } from './helpers.ts';

const BAIT = 'busitu:bait';
const DEF_DOWN = 'busitu:defdown';
const E1 = 'busitu:e1';
const E6_RES = 'busitu:e6';
const E4 = 'busitu:e4';

const E1_NAME = '小心，滿月不可外出';
const E4_NAME = '切記，不必咀嚼真相';
const E6_NAME = '結局，或許無人生還';
/** 秘技 吃吧，可憎的手 (wiki; the data row only carries the generic 攻擊 placeholder). */
const TECH_NAME = '吃吧，可憎的手';

interface BusituState {
  /** The 【飼餌】 enemy (-1 when none). */
  patron: number;
  /** 充能: starts at params[0] (2), max params[1] (3). Gained by the Ultimate (+3) and the technique (+1). */
  charge: number;
  /** 【婪酣】 stacks: max params[5] (12); E2 raises the cap to 18. */
  gluttony: number;
  /** E6: total 婪酣 stacks ever gained, for the +4% DMG per stack (max 30 stacks). */
  gluttonyEver: number;
  /** battleStart has run (E1's damage-taken tier is not refreshed during pre-battle technique hits). */
  started: boolean;
}

/**
 * 不死途 / Ashveil (1504) — Hunt / Lightning. A follow-up sub-DPS built around the 【飼餌】 mark:
 * while a 飼餌 exists all enemies' DEF is reduced (Skill params[3]) and attacks by other allies on
 * the 飼餌 restore a fixed 8 Energy and consume 1 充能 to launch the Talent follow-up. Follow-ups
 * build 【婪酣】 (max 12, E2 18), which the Ultimate's enhanced follow-up converts into extra hits
 * (4 stacks per extra hit) and chains onto a newly marked 飼餌 after each kill.
 */
export function busituKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Lightning';

  // E3: Ultimate +2, Basic +1; E5: Skill +2, Talent +2.
  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0));
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0));
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0));
    return Math.min(15, base + (e >= 5 ? 2 : 0));
  };
  const stateOf = (ctx: Ctx, self: number): BusituState => modState<BusituState>(ctx, self, id);

  /** 婪酣 cap: params[5] = 12; E2 raises it to 18. */
  const gluttonyCap = (ctx: Ctx, self: number): number => (eid(ctx, self) >= 2 ? 18 : Math.round(sv(char, 'talent', 1, 5)));
  /** 充能 cap: params[1] = 3. */
  const chargeCap = (): number => Math.round(sv(char, 'talent', 1, 1));

  const addCharge = (ctx: Ctx, self: number, n: number): void => {
    const st = stateOf(ctx, self);
    const before = st.charge;
    st.charge = Math.min(chargeCap(), st.charge + n);
    if (st.charge !== before) ctx.touch(self);
  };

  /**
   * Gain 婪酣 (capped at 12 / 18 with E2). The E6 counter records stacks actually gained
   * (approximation: overflow past the cap and hypothetical gains do not advance it).
   */
  const gainGluttony = (ctx: Ctx, self: number, n: number): void => {
    if (n <= 0) return;
    const st = stateOf(ctx, self);
    const before = st.gluttony;
    st.gluttony = Math.min(gluttonyCap(ctx, self), st.gluttony + n);
    const gained = st.gluttony - before;
    if (gained > 0) {
      st.gluttonyEver = Math.min(30, st.gluttonyEver + gained);
      ctx.touch(self);
    }
  };

  /** Living enemy with the lowest current HP (the passive auto-mark rule). */
  const lowestHpEnemy = (ctx: Ctx, self: number): number => {
    let best = -1;
    let bestHp = Number.POSITIVE_INFINITY;
    for (const t of ctx.enemiesOf(self)) {
      const hp = ctx.unit(t).hp;
      if (hp < bestHp) {
        bestHp = hp;
        best = t;
      }
    }
    return best;
  };

  /** E1: 24% DMG taken, raised to 36% at ≤50% current HP. */
  const e1Vuln = (ctx: Ctx, target: number): number => {
    const u = ctx.unit(target);
    return u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9 ? 0.36 : 0.24;
  };
  const updateE1 = (ctx: Ctx, self: number, target: number): void => {
    if (eid(ctx, self) < 1 || !ctx.alive(self) || !ctx.alive(target) || !ctx.isEnemy(target)) return;
    const vuln = e1Vuln(ctx, target);
    const cur = ctx.status(target, E1);
    if (cur && Math.abs((cur.stats?.VULN ?? 0) - vuln) < 1e-9) return;
    ctx.apply(target, { id: E1, name: E1_NAME, kind: 'debuff', stats: { VULN: vuln }, manualTurns: true, durationLabel: '不死途在場' }, self);
  };

  /**
   * Enemy-side auras owned by this kit, evaluated whenever the 飼餌 / enemy set changes:
   *  - Skill: while a 飼餌 exists, all enemies' DEF −params[3] (20%–50% by Skill level).
   *  - E1: while Busitu is on the field, all enemies take +24% DMG (+36% at ≤50% HP).
   *  - E6: while a 飼餌 exists, all enemies' All-Type RES −20%.
   * They are kept as statuses on every enemy so they also apply to the other allies' hits.
   */
  const refreshAuras = (ctx: Ctx, self: number): void => {
    if (!ctx.alive(self)) return;
    const st = stateOf(ctx, self);
    const e = eid(ctx, self);
    const baitAlive = st.patron >= 0 && ctx.alive(st.patron) && ctx.isEnemy(st.patron);
    const shred = sv(char, 'skill', lv(ctx, self, 'skill'), 3);
    for (const t of ctx.enemiesOf(self)) {
      if (baitAlive && shred > 0) {
        const cur = ctx.status(t, DEF_DOWN);
        if (!cur || Math.abs((cur.stats?.DEF_P ?? 0) + shred) > 1e-9) {
          ctx.apply(t, { id: DEF_DOWN, name: char.skills.skill?.name ?? '飼餌', kind: 'debuff', stats: { DEF_P: -shred }, manualTurns: true, durationLabel: '飼餌存在期間' }, self);
        }
      } else {
        ctx.removeStatus(t, DEF_DOWN);
      }
      if (e >= 1) updateE1(ctx, self, t);
      if (e >= 6) {
        if (baitAlive) {
          if (!ctx.status(t, E6_RES)) {
            ctx.apply(t, { id: E6_RES, name: E6_NAME, kind: 'debuff', stats: { RES_PEN: 0.2 }, manualTurns: true, durationLabel: '飼餌存在期間' }, self);
          }
        } else {
          ctx.removeStatus(t, E6_RES);
        }
      }
    }
  };

  /** Make `target` the only 【飼餌】 (the mark only applies to the newest target). */
  const setPatron = (ctx: Ctx, self: number, target: number): void => {
    const st = stateOf(ctx, self);
    const next = target >= 0 && ctx.alive(target) && ctx.isEnemy(target) ? target : -1;
    if (next === st.patron) {
      if (next < 0) return;
      if (ctx.status(next, BAIT) !== undefined) return;
    }
    for (let i = 0; i < ctx.count(); i++) {
      if (i !== next && ctx.status(i, BAIT) !== undefined) ctx.removeStatus(i, BAIT);
    }
    st.patron = next;
    if (next >= 0) {
      ctx.apply(next, { id: BAIT, name: '飼餌', kind: 'debuff', manualTurns: true, durationLabel: '僅最新目標' }, self);
    }
    ctx.touch(self);
    refreshAuras(ctx, self);
  };

  /** If no 飼餌 exists on the field, immediately mark the lowest-HP living enemy. Returns the mark. */
  const ensurePatron = (ctx: Ctx, self: number): number => {
    const st = stateOf(ctx, self);
    const ok = st.patron >= 0 && ctx.alive(st.patron) && ctx.isEnemy(st.patron) && ctx.status(st.patron, BAIT) !== undefined;
    if (!ok) setPatron(ctx, self, lowestHpEnemy(ctx, self));
    return stateOf(ctx, self).patron;
  };

  /** Remove the mark and every kit-owned enemy status (Busitu left the field). */
  const cleanupAuras = (ctx: Ctx, self: number): void => {
    for (let i = 0; i < ctx.count(); i++) {
      ctx.removeStatus(i, BAIT);
      ctx.removeStatus(i, DEF_DOWN);
      ctx.removeStatus(i, E1);
      ctx.removeStatus(i, E6_RES);
    }
    stateOf(ctx, self).patron = -1;
    ctx.touch(self);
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
      ctx.attack(self, t, atkHit(el, 'basic', sv(char, 'basic', lv(ctx, self, 'basic'), 0), char.skills.basic?.toughness ?? 10, { name: char.skills.basic?.name }), 'basic', char.skills.basic?.name);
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
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'skill');
      const name = char.skills.skill?.name ?? 'skill';
      ensurePatron(ctx, self);
      // "若該目標為【飼餌】" is checked before this cast re-applies the mark.
      const wasBait = st.patron === t && ctx.status(t, BAIT) !== undefined;
      // A2 罪途: casting the Skill grants 1 stack of 婪酣.
      gainGluttony(ctx, self, 1);
      // The chosen target becomes the 飼餌 before the damage is dealt (so the hit benefits from the
      // all-enemy DEF reduction and a kill re-marks the next target through the unitDown handler).
      setPatron(ctx, self, t);
      const specs = [atkHit(el, 'skill', sv(char, 'skill', l, 0), char.skills.skill?.toughness ?? 20, { name })];
      if (wasBait) {
        // Extra params[2] (50%–125%) hit; toughness is part of the Skill's single 20 reduction.
        specs.push(atkHit(el, 'skill', sv(char, 'skill', l, 2), 0, { name: `${name}·額外` }));
      }
      ctx.attack(self, t, specs, 'skill', name);
      // Restore params[4] (1) Skill Point when the target already was the 飼餌.
      if (wasBait) ctx.changeSp(Math.round(sv(char, 'skill', l, 4)), self);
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
      const l = lv(ctx, self, 'ult');
      const name = char.skills.ult?.name ?? 'ult';
      // E4: casting the Ultimate raises ATK by 40% for 3 turns (applied before the hit so this
      // Ultimate and the enhanced follow-up benefit from it).
      if (eid(ctx, self) >= 4) ctx.apply(self, { id: E4, name: E4_NAME, kind: 'buff', stats: { ATK_P: 0.4 }, turns: 3 }, self);
      // A2 罪途: casting the Ultimate grants 2 stacks of 婪酣.
      gainGluttony(ctx, self, 2);
      // The target becomes the 飼餌 before the hit.
      if (ctx.alive(t) && ctx.isEnemy(t)) setPatron(ctx, self, t);
      else ensurePatron(ctx, self);
      // Gain params[1] (3) 充能 (capped at 3).
      addCharge(ctx, self, Math.round(sv(char, 'ult', l, 1)));
      // params[0] (200%–500%) ATK Lightning, toughness 30.
      ctx.attack(self, t, atkHit(el, 'ult', sv(char, 'ult', l, 0), char.skills.ult?.toughness ?? 30, { name }), 'ult', name);
      // Then immediately launch one enhanced Talent follow-up on the 飼餌 (does not consume 充能).
      ctx.queueFua(self, 'enhFua');
    },
  };

  /** Talent follow-up (宿怨，切齒奉還): triggered by an ally attack on the 飼餌, costs 1 充能. */
  const fua: Ability = {
    id: 'fua',
    kind: 'fua',
    name: char.skills.talent?.name,
    energy: char.skills.talent?.energy ?? 5,
    sp: 0,
    use: (ctx, self, targets) => {
      const l = lv(ctx, self, 'talent');
      const name = char.skills.talent?.name ?? 'fua';
      let t = targets[0];
      if (t === undefined || !ctx.alive(t) || !ctx.isEnemy(t)) t = ensurePatron(ctx, self);
      if (t < 0 || !ctx.alive(t)) return;
      // params[3] (100%–250%) ATK Lightning, toughness 5.
      ctx.attack(self, t, atkHit(el, 'fua', sv(char, 'talent', l, 3), char.skills.talent?.toughness ?? 5, { name }), 'fua', name);
      // Then gain params[4] (2) stacks of 婪酣 (max params[5] = 12; E2 18).
      gainGluttony(ctx, self, Math.round(sv(char, 'talent', l, 4)));
    },
  };

  /**
   * Enhanced Talent follow-up launched by the Ultimate.
   * Official text: does not consume 充能; while 婪酣 exists, each params[2] (4) stacks consumed deal
   * one extra hit of params[3] (100%–250%) ATK Lightning; kills continue onto the new 飼餌 until
   * 婪酣 < 4; ends immediately once every enemy on the field has been killed.
   *
   * Reading / approximations (not spelled out in the data):
   *  - The first instance is one base Talent follow-up hit (talent params[3], toughness 5). Each
   *    extra hit is bought with 4 stacks and uses the Ultimate's params[3]; extra hits carry no
   *    toughness (the multi-trigger follow-up counts as a single attack).
   *  - It inherits the Talent follow-up's energy regen (data Talent energy = 5).
   *  - It does not itself grant the Talent's "gain 2 婪酣" (guides list the 2-stack source as the
   *    charge-consuming Talent follow-up only).
   *  - The 4 stacks are consumed before each extra hit, so A4 reads the remaining 婪酣 (dynamic).
   *  - Kill gains from A2 (+1 per kill) arrive through the afterHit handler before the next loop
   *    check, so a kill can push 婪酣 back to ≥4 and extend the chain, as the text implies.
   */
  const enhFua: Ability = {
    id: 'enhFua',
    kind: 'fua',
    name: `${char.skills.talent?.name ?? 'fua'}·強化`,
    // Inherits the Talent follow-up's energy regen (data Talent energy = 5) — approximation: no
    // separate data row exists for the enhanced version. If every enemy is already down and the
    // enhanced follow-up ends immediately without attacking, it regenerates nothing.
    energy: (enemiesHit: number) => (enemiesHit > 0 ? char.skills.talent?.energy ?? 5 : 0),
    sp: 0,
    use: (ctx, self) => {
      const st = stateOf(ctx, self);
      const tl = lv(ctx, self, 'talent');
      const ul = lv(ctx, self, 'ult');
      const name = char.skills.talent?.name ?? 'fua';
      let removed = 0;
      const first = ensurePatron(ctx, self);
      if (first < 0) return;
      ctx.attack(self, first, atkHit(el, 'fua', sv(char, 'talent', tl, 3), char.skills.talent?.toughness ?? 5, { name: `${name}·強化` }), 'fua', `${name}·強化`);
      const cost = Math.round(sv(char, 'ult', ul, 2));
      while (st.gluttony >= cost) {
        const next = ensurePatron(ctx, self);
        if (next < 0) break; // every enemy on the field is down: the enhanced follow-up ends immediately.
        st.gluttony -= cost;
        removed += cost;
        ctx.touch(self);
        ctx.attack(self, next, atkHit(el, 'fua', sv(char, 'ult', ul, 3), 0, { name: `${name}·強化·額外` }), 'fua', `${name}·強化·額外`);
      }
      // E2: after the enhanced Talent follow-up, refund 35% of the 婪酣 stacks removed.
      // Approximation: stacks are integers, so the refund is rounded down; the refunded stacks go
      // through gainGluttony and therefore also count toward E6's "ever gained" counter.
      if (eid(ctx, self) >= 2 && removed > 0) {
        const refund = Math.floor(removed * 0.35);
        if (refund > 0) gainGluttony(ctx, self, refund);
      }
    },
  };

  /**
   * Technique 吃吧，可憎的手 (wiki; the data row only has the generic 攻擊 placeholder): field-type
   * impair that Dazes enemies for 10 s; entering battle by attacking a Dazed enemy deals 100% ATK
   * Lightning DMG to all enemies and grants 1 充能. Daze itself and the technique's toughness
   * reduction are not specified by the wiki/sim data and are not modelled (toughness 0).
   */
  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: TECH_NAME,
    use: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', 1.0, 0, { name: TECH_NAME }), 'technique', TECH_NAME);
      addCharge(ctx, self, 1);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): BusituState => ({
      patron: -1,
      charge: Math.round(sv(char, 'talent', 1, 0)),
      gluttony: 0,
      gluttonyEver: 0,
      started: false,
    }),
    abilities: { basic, skill, ult, technique, fua, enhFua },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      const out = enemies.map((t) => ({ ability: 'basic', targets: [t] }));
      if (ctx.st.sp >= 1) out.push(...enemies.map((t) => ({ ability: 'skill', targets: [t] })));
      return out;
    },
    ultOptions: (ctx, self) => ctx.enemiesOf(self).map((t) => ({ ability: 'ult', targets: [t] })),
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (!enemies.length) return { ability: 'basic', targets: [] };
      const st = stateOf(ctx, self);
      const target = st.patron >= 0 && enemies.includes(st.patron) ? st.patron : enemies[0];
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [target] } : { ability: 'basic', targets: [enemies[0]] };
    },
    stats: (ctx, self) => {
      // A6 頭狼 — self share only: while Busitu is on the field, allied targets' CRIT DMG +40%.
      // TODO(team.ts): the team-wide part of A6 (all OTHER allies' CRIT DMG +40%, and allies'
      // follow-up attacks' CRIT DMG +80% more) needs a teamAuraModules entry; it cannot be expressed
      // from this kit because modifyHit only runs for Busitu's own hits.
      if (!ctx.alive(self)) return undefined;
      return { CD: 0.4 };
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      const st = stateOf(ctx, self);
      if (hit.kind === 'fua' || hit.tags?.includes('fua')) {
        // A4 影肢: follow-up attack DMG +80%, and +10% for every current stack of 婪酣.
        mods.dmgBoost += 0.8 + 0.1 * (st.gluttony ?? 0);
        // A6 頭狼 — self share: Busitu's own follow-up attacks' CRIT DMG +80% more.
        mods.critDmg += 0.8;
      }
      // E6 結局，或許無人生還: +4% DMG per 婪酣 stack ever gained, up to 30 stacks.
      if (eid(ctx, self) >= 6) mods.dmgBoost += 0.04 * Math.min(30, st.gluttonyEver ?? 0);
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          st.started = true;
          // No 飼餌 exists yet: the passive marks the lowest-HP enemy immediately.
          ensurePatron(ctx, self);
          refreshAuras(ctx, self);
          return;
        }
        case 'waveStart':
        case 'enemyEnter': {
          if (!ctx.alive(self)) return;
          ensurePatron(ctx, self);
          refreshAuras(ctx, self);
          return;
        }
        case 'phaseChange': {
          if (!ctx.alive(self)) return;
          // A phase transition clears the enemy's statuses: re-mark the 飼餌 and re-apply auras.
          ensurePatron(ctx, self);
          refreshAuras(ctx, self);
          return;
        }
        case 'turnStart': {
          if (!ctx.alive(self)) return;
          if (event.unit === self) {
            ensurePatron(ctx, self);
            refreshAuras(ctx, self);
          } else if (st.started && eid(ctx, self) >= 1 && ctx.isEnemy(event.unit)) {
            updateE1(ctx, self, event.unit);
          }
          return;
        }
        case 'afterHit': {
          if (!ctx.alive(self)) return;
          // A2 罪途: every enemy killed during a follow-up attack grants 1 stack of 婪酣.
          // Approximation: counts kills from hits of kind 'fua' (a kill by break damage generated
          // during the follow-up has kind 'break' and is not counted).
          if (event.source === self && event.kind === 'fua' && ctx.isEnemy(event.target) && !ctx.alive(event.target)) {
            gainGluttony(ctx, self, 1);
          }
          // E1: refresh the 24% / 36% tier of the enemy that just lost HP. The hit that crosses 50%
          // is resolved with the pre-hit tier; the new tier applies from the following hit.
          if (st.started && eid(ctx, self) >= 1 && ctx.isEnemy(event.target)) updateE1(ctx, self, event.target);
          return;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || event.unit === self || event.kind === 'technique') return;
          if (ctx.def(event.unit).side !== 'ally') return;
          // Reading: the trigger is evaluated against the 飼餌 that exists after the attack resolves.
          // An attack that kills the 飼餌 (and whose targets do not include the newly marked enemy)
          // therefore does not restore Energy or launch the follow-up (same precedent as Moze).
          const p = ensurePatron(ctx, self);
          if (p < 0 || !ctx.alive(p) || !event.targets.includes(p)) return;
          // Fixed 8 Energy (talent params[6]) — `restoreEnergy` bypasses Energy Regen Rate. It is
          // restored whenever another ally attacks the 飼餌, even with 0 充能 (the fixed Energy and
          // the charge-consuming follow-up are separate clauses of the Talent).
          ctx.restoreEnergy(self, Math.round(sv(char, 'talent', lv(ctx, self, 'talent'), 6)), '飼餌受到攻擊');
          // Consume 1 充能 for the Talent follow-up; with less than 1 there is no follow-up.
          if (st.charge > 0) {
            st.charge -= 1;
            ctx.touch(self);
            ctx.queueFua(self, 'fua', [p]);
          }
          return;
        }
        case 'unitDown': {
          if (event.unit === self) {
            // The mark and the kit-owned auras disappear with Busitu.
            cleanupAuras(ctx, self);
            return;
          }
          if (ctx.isEnemy(event.unit) && event.unit === st.patron && ctx.alive(self)) {
            // The 飼餌 died: immediately mark the lowest-HP living enemy (or none).
            ensurePatron(ctx, self);
            refreshAuras(ctx, self);
          }
          return;
        }
        default:
          return;
      }
    },
  };
}
