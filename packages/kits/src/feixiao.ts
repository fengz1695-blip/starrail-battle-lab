import type { Ability, Ctx, Element, Kit } from '../../engine/src/index.ts';
import type { CharacterData } from '../../data/src/index.ts';
import { atkHit, eid, modState, randomFoe, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * 飛霄 Feixiao (1220) — Hunt / Wind. Her ultimate is not powered by ordinary Energy: the energy
 * pool holds 【飛黃】 (Flying Aureus), which unlocks the Ultimate at 6 points and caps at 12
 * (char.maxSp = 12). Nothing regenerates through the normal Energy system (`energyGain: () => 0`);
 * points only come from ally attacks (2 attacks → 1 point), A2's battle-start grant and
 * turn-start compensation, the technique, and E2 (ally follow-up attacks).
 */
interface FeixiaoState {
  /** Attacks by ally targets counted toward the next 飛黃 point (params[1] = 2 attacks per point). */
  attackCount: number;
  /** Turn (`turnSeq`) of the last talent follow-up trigger; at most one trigger per turn. */
  fuaTurn: number;
  /** Turn (`turnSeq`) in which a talent follow-up was last launched (automatic or Skill-forced) — 天通 (A2). */
  launchedTurn: number;
  /** The turn (`turnSeq`) the E2 follow-up count belongs to (resets each turn). */
  e2Turn: number;
  /** E2: 飛黃 points gained from ally follow-up attacks this turn (max 6). */
  e2Count: number;
  /** True while the ultimate is resolving (Weakness Break Efficiency boost is active). */
  inUlt: boolean;
  /** Whether the ultimate's current primary target is Weakness Broken (re-checked each strike). */
  ultTargetBroken: boolean;
  /** E1: strikes already made during the current ultimate (+10% Ultimate DMG each, max 5). */
  e1Stacks: number;
  /** The generic starting-energy ratio has been cleared (the meter only holds 飛黃, see Acheron). */
  started: boolean;
  /** The technique was used: entering battle grants 1 飛黃 and each wave start deals Wind DMG. */
  tech: boolean;
  /** Technique multiplier: 200% + 100% per enemy pulled in beyond the first (capped at 1000%). */
  techMult: number;
}

export function feixiaoKit(char: CharacterData): Kit {
  const id = `char:${char.id}`;
  const el: Element = 'Wind';
  /** Attack kinds that count toward 飛黃 and the talent trigger (techniques are pre-battle actions). */
  const ATTACK_KINDS = new Set<string>(['basic', 'skill', 'ult', 'fua']);

  const lv = (ctx: Ctx, self: number, kind: SkillKind): number => {
    const e = eid(ctx, self);
    const base = skLevel(ctx, self, char, kind);
    if (kind === 'basic') return Math.min(10, base + (e >= 3 ? 1 : 0)); // E3 景星出宿: basic +1.
    if (kind === 'skill') return Math.min(15, base + (e >= 5 ? 2 : 0)); // E5 擢登霄漢: skill +2.
    if (kind === 'ult') return Math.min(15, base + (e >= 3 ? 2 : 0)); // E3 景星出宿: ultimate +2.
    return Math.min(15, base + (e >= 5 ? 2 : 0)); // E5 擢登霄漢: talent +2.
  };
  const stateOf = (ctx: Ctx, self: number): FeixiaoState => modState<FeixiaoState>(ctx, self, id);

  /** Gain `n` points of 飛黃 (stored in the energy pool, capped at maxEnergy = 12). */
  const gainAureus = (ctx: Ctx, self: number, n: number): void => {
    if (n > 0) ctx.restoreEnergy(self, n, '飛黃', true);
  };

  /** Count one attack by an ally target: every params[1] (=2) attacks grant 1 飛黃 (talent 雷狩). */
  const countAttack = (ctx: Ctx, self: number): void => {
    const st = stateOf(ctx, self);
    st.attackCount += 1;
    const needed = sv(char, 'talent', lv(ctx, self, 'talent'), 1);
    if (st.attackCount >= needed) {
      st.attackCount -= needed;
      gainAureus(ctx, self, 1);
    }
  };

  /** Launch one instance of the talent's follow-up attack at `preferred` (or a random foe). */
  const launchTalentFua = (ctx: Ctx, self: number, preferred: number | undefined): void => {
    const target = preferred !== undefined && preferred >= 0 && ctx.alive(preferred) && ctx.isEnemy(preferred) ? preferred : randomFoe(ctx, self);
    if (target < 0) return;
    // 天通 (A2) counts a turn as "launched a talent follow-up" whichever way it was launched
    // (the once-per-turn trigger or the Skill's forced instance); the per-turn gate is `fuaTurn`.
    stateOf(ctx, self).launchedTurn = ctx.st.turnSeq;
    ctx.queueFua(self, 'talentFua', [target]);
  };

  const basic: Ability = {
    id: 'basic',
    kind: 'basic',
    name: char.skills.basic?.name,
    energy: char.skills.basic?.energy ?? 0,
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
    energy: char.skills.skill?.energy ?? 0,
    sp: char.skills.skill?.sp ?? -1,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? ctx.enemiesOf(self)[0];
      if (t === undefined) return;
      // 電舉 (A6): using the Skill raises ATK by 48% for 3 turns (applied first, so the Skill itself
      // and the follow-up it triggers benefit from it).
      ctx.apply(self, { id: 'feixiao:a6', name: '電舉', kind: 'buff', stats: { ATK_P: 0.48 }, turns: 3 }, self);
      ctx.attack(self, t, atkHit(el, 'skill', sv(char, 'skill', lv(ctx, self, 'skill'), 0), char.skills.skill?.toughness ?? 20), 'skill', char.skills.skill?.name);
      // Then immediately trigger 1 instance of the Talent's follow-up against the same target. This
      // forced trigger is separate from the once-per-turn automatic trigger.
      launchTalentFua(ctx, self, t);
    },
  };

  const ult: Ability = {
    id: 'ult',
    kind: 'ult',
    name: char.skills.ult?.name,
    energy: char.skills.ult?.energy ?? 0, // Data: 0 — no Energy regenerates after her Ultimate.
    energyCost: 6, // The Ultimate consumes 6 飛黃; points beyond 6 are kept (cap 12).
    sp: 0,
    use: (ctx, self, targets) => {
      const st = stateOf(ctx, self);
      const l = lv(ctx, self, 'ult');
      let primary = targets[0] ?? ctx.enemiesOf(self)[0];
      if (primary === undefined) return;
      const finalMult = sv(char, 'ult', l, 0); // 96% → 192% finishing hit.
      // params[1] (+100% Weakness Break Efficiency while the target is unbroken) is consumed by the
      // `stats` hook below; params[2]/params[3] are the strike count and the "up to" total.
      const strikes = sv(char, 'ult', l, 2); // 6 × 【閃裂刃舞】/【鉞貫天衝】.
      const total = sv(char, 'ult', l, 3); // "up to" 402% → 849%.
      // Per-strike multiplier: (max total − final hit) / strikes. This is exact — the wiki's
      // per-strike tables (閃裂刃舞/鉞貫天衝: 36%→64.8% base + 15%→33% additive) satisfy
      // (base + bonus) × 6 + final = params[3] at every level.
      const strikeMult = (total - finalMult) / strikes;
      st.inUlt = true;
      st.e1Stacks = 0;
      for (let k = 0; k < strikes; k++) {
        if (!ctx.alive(primary)) {
          primary = ctx.enemiesOf(self)[0] ?? -1;
          if (primary < 0) break;
        }
        // The Weakness Break Efficiency bonus (params[1]) only applies while the target is not
        // Weakness Broken; the `stats` hook reads these flags, so refresh them before each strike.
        st.ultTargetBroken = ctx.unit(primary).broken;
        ctx.touch(self);
        const e1 = eid(ctx, self) >= 1 ? st.e1Stacks : 0;
        // Broken targets get 閃裂刃舞 (Boltsunder Blitz), unbroken ones 鉞貫天衝 (Waraxe Skyward);
        // both use the same (base + additive bonus) numbers.
        const name = st.ultTargetBroken ? '閃裂刃舞' : '鉞貫天衝';
        // Toughness 5 per strike ignoring Weakness (data params; wiki: 30 total / 0 on the final hit).
        ctx.attack(self, primary, atkHit(el, 'ult', strikeMult, char.skills.ult?.toughness ?? 5, {
          ignoreWeakness: true,
          tags: ['fua'], // A4 解形: the Ultimate's damage is treated as a follow-up attack.
          ...(e1 > 0 ? { dmgBoost: 0.1 * e1 } : {}), // E1 鎮綏天鈞: +10% per strike already made.
          name,
        }), 'ult', name);
        if (eid(ctx, self) >= 1) st.e1Stacks = Math.min(5, st.e1Stacks + 1);
      }
      // Finishing hit: no toughness reduction. E1's stacks last until the ultimate action ends
      // ("is used at the end of this Ultimate"), so they boost this hit as well.
      if (ctx.alive(primary)) {
        const e1 = eid(ctx, self) >= 1 ? st.e1Stacks : 0;
        ctx.attack(self, primary, atkHit(el, 'ult', finalMult, 0, { tags: ['fua'], ...(e1 > 0 ? { dmgBoost: 0.1 * e1 } : {}), name: char.skills.ult?.name }), 'ult', char.skills.ult?.name);
      }
      st.inUlt = false;
      st.e1Stacks = 0;
      ctx.touch(self);
    },
  };

  const technique: Ability = {
    id: 'technique',
    kind: 'technique',
    name: char.skills.technique?.name,
    use: (ctx, self) => {
      // 陷鋒 (Onrush): entering battle grants 1 飛黃, and at the start of every wave she deals
      // 200% ATK Wind DMG to all enemies, guaranteed CRIT. For each enemy pulled in beyond the first
      // the multiplier rises by 100% (up to 1000%); the pull-in itself is out-of-combat, so the number
      // of enemies on the field when the battle starts stands in for it.
      stateOf(ctx, self).tech = true;
      ctx.note('秘技：進入戰鬥時獲得1點【飛黃】，且每個波次開始對敵方全體造成200%攻擊力的風屬性傷害（必定暴擊；入場敵人每多1名倍率+100%，上限1000%）');
    },
  };
  /** The technique's wave-start damage (first wave at battleStart, later waves at waveStart). */
  const techniqueWave = (ctx: Ctx, self: number): void => {
    const enemies = ctx.enemiesOf(self);
    if (enemies.length) ctx.attack(self, enemies, atkHit(el, 'technique', stateOf(ctx, self).techMult, 0, { forcedCrit: true, name: char.skills.technique?.name }), 'technique', char.skills.technique?.name);
  };

  /** The Talent's follow-up attack (雷狩): used by the once-per-turn trigger and by the Skill. */
  const talentFua: Ability = {
    id: 'talentFua',
    kind: 'fua',
    name: char.skills.talent?.name,
    energy: 0,
    sp: 0,
    use: (ctx, self, targets) => {
      const t = targets[0] ?? randomFoe(ctx, self);
      if (t < 0 || !ctx.alive(t)) return;
      const l = lv(ctx, self, 'talent');
      const e = eid(ctx, self);
      // Launching it raises her DMG dealt (params[4]) for 2 turns — applied before the hit.
      ctx.apply(self, { id: 'feixiao:fuaDmg', name: char.skills.talent?.name, kind: 'buff', stats: { DMG_P: sv(char, 'talent', l, 4) }, turns: sv(char, 'talent', l, 5) }, self);
      if (e >= 4) ctx.apply(self, { id: 'feixiao:e4', name: '驅颶聽冰', kind: 'buff', stats: { SPD_P: 0.08 }, turns: 2 }, self);
      ctx.attack(self, t, atkHit(el, 'fua', sv(char, 'talent', l, 0) + (e >= 6 ? 1.4 : 0), (char.skills.talent?.toughness ?? 5) * (e >= 4 ? 2 : 1), {
        // E6 惟首正丘: the follow-up's multiplier +140% (above), toughness reduction +100% is E4 (above),
        // and its damage also counts as Ultimate DMG.
        ...(e >= 6 ? { tags: ['ult'] } : {}),
        name: char.skills.talent?.name,
      }), 'fua', char.skills.talent?.name);
    },
  };

  return {
    id,
    name: char.name,
    createState: (): FeixiaoState => ({ attackCount: 0, fuaTurn: -1, launchedTurn: -1, e2Turn: 0, e2Count: 0, inUlt: false, ultTargetBroken: false, e1Stacks: 0, started: false, tech: false, techMult: 2 }),
    meterLabel: '飛黃',
    specialGauge: { label: '飛黃', ultThreshold: 6, maxCap: 12, acceptsExternalEnergy: false, activateFillAmount: 12 },
    // 飛黃 is not ordinary Energy: nothing regenerates through abilities, being hit or kills.
    energyGain: () => 0,
    // The Ultimate unlocks at 6 飛黃 (of 12).
    ultThreshold: () => 6,
    stats: (ctx, self) => {
      const st = stateOf(ctx, self);
      // Ultimate text: while the target is not Weakness Broken, Weakness Break Efficiency +params[1] (100%).
      if (st.inUlt && !st.ultTargetBroken) return { BREAK_EFF: sv(char, 'ult', lv(ctx, self, 'ult'), 1) };
      return undefined;
    },
    modifyHit: (ctx, self, mods, _target, hit) => {
      // A4 解形: follow-up attack CRIT DMG +36% (her Ultimate counts as one via its 'fua' tag).
      if (hit.kind === 'fua' || hit.tags?.includes('fua')) mods.critDmg += 0.36;
      // E6 惟首正丘: Ultimate DMG gets +20% all-type RES PEN; the Talent's follow-up counts as
      // Ultimate DMG (tagged 'ult'), so it benefits too.
      if (eid(ctx, self) >= 6 && (hit.kind === 'ult' || hit.tags?.includes('ult'))) mods.resPen += 0.2;
    },
    abilities: { basic, skill, ult, technique, talentFua },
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
      return ctx.st.sp >= 1 ? { ability: 'skill', targets: [enemies[0]] } : { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = stateOf(ctx, self);
      switch (event.type) {
        case 'abilityStart': {
          // Fallback for battles without the battleStart event: clear the generic starting-energy
          // ratio (the meter only holds 飛黃). Same handling as Acheron's `started` flag.
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          return;
        }
        case 'battleStart': {
          if (!st.started) {
            st.started = true;
            ctx.unit(self).energy = 0;
            ctx.touch(self);
          }
          // 天通 (A2): 3 飛黃 at battle start; the technique grants 1 more on entering battle and
          // fires its wave-start damage for the first wave.
          gainAureus(ctx, self, 3);
          if (st.tech) {
            gainAureus(ctx, self, 1);
            st.techMult = Math.min(10, 1 + ctx.enemiesOf(self).length);
            techniqueWave(ctx, self);
          }
          return;
        }
        case 'waveStart': {
          if (st.tech && ctx.alive(self)) techniqueWave(ctx, self);
          return;
        }
        case 'turnStart': {
          if (event.unit !== self) return;
          // 天通 (A2): at her turn start, if no talent follow-up was launched during the previous
          // turn (automatic or Skill-forced), count 1 attack toward the 飛黃 requirement.
          if (st.launchedTurn !== ctx.st.turnSeq - 1) countAttack(ctx, self);
          return;
        }
        case 'afterAttack': {
          if (!ctx.alive(self) || ctx.def(event.unit).side !== 'ally' || !ATTACK_KINDS.has(event.kind)) return;
          // The meter counts every attack by ally targets EXCEPT Feixiao's own ultimate attacks.
          if (!(event.unit === self && event.kind === 'ult')) countAttack(ctx, self);
          // E2 禮辰禱月: every ally follow-up attack grants 1 飛黃, up to 6 triggers per turn.
          if (eid(ctx, self) >= 2 && event.kind === 'fua') {
            if (st.e2Turn !== ctx.st.turnSeq) {
              st.e2Turn = ctx.st.turnSeq;
              st.e2Count = 0;
            }
            if (st.e2Count < 6) {
              st.e2Count += 1;
              gainAureus(ctx, self, 1);
            }
          }
          // Talent: after a TEAMMATE attacks, follow up on the attack's primary target once per turn
          // (reset at her own turn start, which begins a new turn sequence number anyway).
          if (event.unit !== self && ctx.st.turnSeq !== st.fuaTurn) {
            st.fuaTurn = ctx.st.turnSeq;
            launchTalentFua(ctx, self, event.targets.find((t) => ctx.alive(t) && ctx.isEnemy(t)));
          }
          return;
        }
        default:
          return;
      }
    },
  };
}
