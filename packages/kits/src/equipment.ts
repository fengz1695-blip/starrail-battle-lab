import type { Ctx, Module, Stats, StatusSpec } from '../../engine/src/index.ts';
import { relicSetCounts, scalingParam, type LightConeData, type RelicLoadout } from '../../data/src/index.ts';
import { definesStatus } from './equipHelpers.ts';
import { modState, tryDebuff } from './helpers.ts';
import { planarConditionalModules } from './relicConditions.ts';
import { extraRelicModules } from './relicExpansion.ts';
import { extraLightConeModules } from './lightConeExpansion.ts';
import { additionalLightConeModules } from './lightConeAdditional.ts';
import { additionalLightConeModules2 } from './lightConeAdditional2.ts';
import { additionalLightConeModules3 } from './lightConeAdditional3.ts';
import { additionalLightConeModules4 } from './lightConeAdditional4.ts';
import { additionalLightConeModules5 } from './lightConeAdditional5.ts';
import { additionalLightConeModules6 } from './lightConeAdditional6.ts';
import { additionalLightConeModules7 } from './lightConeAdditional7.ts';
import { additionalLightConeModules8 } from './lightConeAdditional8.ts';
import { additionalLightConeModules9 } from './lightConeAdditional9.ts';
import { additionalLightConeModules10 } from './lightConeAdditional10.ts';
import { additionalLightConeModules11 } from './lightConeAdditional11.ts';
import { additionalLightConeModules12 } from './lightConeAdditional12.ts';

/**
 * Unconditional stat bonuses stated in a light cone's passive text (e.g. "使裝備者的暴擊率提高#1[i]%").
 * Many cones begin with one or more unconditional clauses; this scans only those leading clauses so
 * conditional / trigger-based effects are left to dedicated modules. Returns fractions/points in
 * the engine's stat keys (flat "基礎速度" becomes SPD_F, percent speed becomes SPD_P).
 */
export function lightConeStaticStats(lc: LightConeData, superimposition = 1): Stats {
  if (!lc.skill?.desc || !lc.skill.params) return {};
  const STAT_WORDS: [string, string][] = [
    ['受到的治療量', 'HEAL_RECEIVED'],
    ['受到的傷害降低', 'DMG_REDUCTION'],
    ['提供的護盾量', 'SHIELD_BOOST'],
    ['能量恢復效率', 'ERR'],
    ['擊破特攻', 'BE'],
    ['效果命中', 'EHR'],
    ['效果抵抗', 'RES'],
    ['效果抗性', 'RES'],
    ['暴擊傷害', 'CD'],
    ['暴擊率', 'CR'],
    ['生命上限', 'HP_P'],
    ['防禦力', 'DEF_P'],
    ['攻擊力', 'ATK_P'],
    ['治療量', 'OHB'],
    ['歡愉度', 'ELATION'],
    ['造成的傷害', 'DMG_P'],
    ['速度', 'SPD'],
  ];
  const out: Stats = {};
  const clauses = lc.skill.desc.replace(/\n/g, '').split(/[，。、]/).map((x) => x.trim()).filter(Boolean);
  for (const raw of clauses) {
    // Taunt-raising clauses carry no stat number in our model; skip them without ending the leading section.
    if (/^(同時)?(使)?(裝備者|自身)?受到攻擊的機率(大幅)?提高$/.test(raw)) continue;
    let clause = raw.replace(/^(並在|並使|並且|並|且|同時使|同時|而|以及)/, '');
    let flatSpeed = false;
    if (clause.startsWith('基礎速度')) {
      flatSpeed = true;
      clause = clause.slice(2);
    }
    clause = clause.replace(/^(使)?裝備者(的)?/, '');
    if (clause.startsWith('基礎速度')) {
      flatSpeed = true;
      clause = clause.slice(2);
    }
    let matched = false;
    for (const [word, key] of STAT_WORDS) {
      if (!clause.startsWith(word)) continue;
      const rest = clause.slice(word.length);
      const verb = rest.startsWith('提高#') ? '提高' : rest.startsWith('降低#') ? '降低' : null;
      if (!verb) break;
      const m = rest.slice(verb.length + 1).match(/^(\d+)\[[if]\d?\]/);
      if (!m) break;
      const after = rest.slice(verb.length + 1 + m[0].length);
      if (!/^(%|點|%)?$/.test(after)) break;
      const statKey = key === 'SPD' ? (flatSpeed ? 'SPD_F' : 'SPD_P') : key;
      const value = scalingParam(lc.skill.params, +m[1] - 1, superimposition);
      if (value) out[statKey as keyof Stats] = (out[statKey as keyof Stats] ?? 0) + value;
      matched = true;
      break;
    }
    if (!matched) break; // the leading unconditional section ended
  }
  return out;
}

/** Light cone passive modules, modelled from each cone's official passive text. */
export function lightConeModules(lc: LightConeData, superimposition: number): Module[] {
  const s = superimposition;
  const sp = (variant: number): number => scalingParam(lc.skill?.params, variant, s);
  const extra = extraLightConeModules(lc, s) ?? additionalLightConeModules(lc, s) ?? additionalLightConeModules2(lc, s) ?? additionalLightConeModules3(lc, s) ?? additionalLightConeModules4(lc, s) ?? additionalLightConeModules5(lc, s) ?? additionalLightConeModules6(lc, s) ?? additionalLightConeModules7(lc, s) ?? additionalLightConeModules8(lc, s) ?? additionalLightConeModules9(lc, s) ?? additionalLightConeModules10(lc, s) ?? additionalLightConeModules11(lc, s) ?? additionalLightConeModules12(lc, s);
  if (extra) {
    const base = lightConeStaticStats(lc, s);
    return Object.keys(base).length > 0 ? [{ id: `lc:${lc.id}:stats`, name: lc.name, stats: () => base }, ...extra] : extra;
  }
  switch (lc.id) {
    case '23001': {
      // In the Night: CR +18–30%. For every 10 SPD above 100: Basic/Skill DMG +6–10%, Ultimate CRIT DMG +12–20%, max 6 stacks.
      const cr = sp(0);
      const step = sp(1);
      const dmgPer = sp(2);
      const cdPer = sp(3);
      const maxStacks = sp(4);
      return [
        {
          id: 'lc:23001',
          name: lc.name,
          stats: () => ({ CR: cr }),
          modifyHit: (ctx, self, mods, _target, hit) => {
            const spd = ctx.stats(self).SPD ?? 0;
            const stacks = Math.min(maxStacks, Math.max(0, Math.floor((spd - 100) / step + 1e-9)));
            if (stacks <= 0) return;
            if (hit.kind === 'basic' || hit.kind === 'skill') mods.dmgBoost += dmgPer * stacks;
            if (hit.kind === 'ult') mods.critDmg += cdPer * stacks;
          },
        },
      ];
    }
    case '23000': {
      // Night on the Milky Way: ATK +9–15% per enemy on the field (max 5); +30–50% DMG for 1 turn after any weakness break.
      const dmgOnBreak = sp(0);
      const atkPer = sp(1);
      return [
        {
          id: 'lc:23000',
          name: lc.name,
          stats: (ctx, self) => ({ ATK_P: atkPer * Math.min(5, ctx.enemiesOf(self).length) }),
          on: (event, ctx, self) => {
            if (event.type === 'break') {
              ctx.apply(self, { id: 'lc:milkyway', name: '銀河鐵道之夜', kind: 'buff', stats: { DMG_P: dmgOnBreak }, turns: ctx.st.current === self ? 2 : 1 }, self);
            }
          },
        },
      ];
    }
    case '24001': {
      // Cruising in the Stellar Sea: CR +8–16%; +8–16% more CR against enemies at or below 50% HP; on kill ATK +20–40% for 2 turns.
      const cr = sp(0);
      const hpLine = sp(1);
      const crLow = sp(2);
      const atkKill = sp(3);
      const killTurns = sp(4);
      return [
        {
          id: 'lc:24001',
          name: lc.name,
          stats: () => ({ CR: cr }),
          modifyHit: (ctx, _self, mods, target, hit) => {
            if (hit.kind === 'dot' || hit.kind === 'break' || !ctx.isEnemy(target)) return;
            const u = ctx.unit(target);
            if (u.hp / u.maxHp <= hpLine) mods.critRate += crLow;
          },
          on: (event, ctx, self) => {
            if (event.type === 'unitDown' && event.source === self && ctx.isEnemy(event.unit)) {
              ctx.apply(self, { id: 'lc:cruising', name: '獵逐', kind: 'buff', stats: { ATK_P: atkKill }, turns: killTurns }, self);
            }
          },
        },
      ];
    }
    case '23003': {
      // But the Battle Isn't Over: ERR +10–18%. Every 2nd ultimate used on an ally recovers 1 SP.
      // After the wearer uses Skill, the next ally to act deals +30–50% DMG for 1 turn.
      const err = sp(0);
      const dmg = sp(1);
      const turns = sp(2);
      interface State { ults: number; pendingNext: boolean; enemyHit: boolean }
      return [
        {
          id: 'lc:23003',
          name: lc.name,
          createState: (): State => ({ ults: 0, pendingNext: false, enemyHit: false }),
          stats: () => ({ ERR: err }),
          on: (event, ctx, self) => {
            const state = modState<State>(ctx, self, 'lc:23003');
            if (event.type === 'abilityStart' && event.unit === self) state.enemyHit = false;
            if (event.type === 'afterHit' && event.source === self && ctx.isEnemy(event.target)) state.enemyHit = true;
            if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult' && !state.enemyHit) {
              state.ults += 1;
              if (state.ults % 2 === 0) ctx.changeSp(1);
            }
            if (event.type === 'afterAction' && event.unit === self && event.kind === 'skill') state.pendingNext = true;
            if (event.type === 'turnStart' && state.pendingNext && event.unit !== self && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).summon) {
              state.pendingNext = false;
              ctx.apply(event.unit, { id: 'lc:battle', name: '繼承人', kind: 'buff', stats: { DMG_P: dmg }, turns }, self);
            }
          },
        },
      ];
    }
    case '21018': {
      // Dance! Dance! Dance!: after the wearer uses their Ultimate, all allies' actions advance by 16–24%.
      const advance = sp(0);
      return [
        {
          id: 'lc:21018',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type === 'ult' && event.unit === self) {
              for (const ally of ctx.alliesOf(self)) ctx.advance(ally, advance);
            }
          },
        },
      ];
    }
    case '21001': {
      // Good Night and Sleep Well: +12–24% DMG per debuff on the target (max 3 stacks); also applies to DoT.
      const per = sp(0);
      const maxStacks = sp(1);
      return [
        {
          id: 'lc:21001',
          name: lc.name,
          modifyHit: (ctx, _self, mods, target, hit) => {
            if (hit.kind === 'break' || !ctx.isEnemy(target)) return;
            const debuffs = ctx.unit(target).statuses.filter((st) => st.kind === 'debuff' || st.kind === 'dot' || st.kind === 'control').length;
            mods.dmgBoost += per * Math.min(maxStacks, debuffs);
          },
        },
      ];
    }
    case '22000': {
      // Before the Tutorial Mission Starts: EHR +20–40%; after attacking an enemy with reduced DEF, regenerate 4–8 Energy.
      const ehr = sp(0);
      const energy = sp(1);
      return [
        {
          id: 'lc:22000',
          name: lc.name,
          stats: () => ({ EHR: ehr }),
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            const reduced = event.targets.some((t) => ctx.isEnemy(t) && definesStatus(ctx.unit(t).statuses, (st) => (st.stats?.DEF_P ?? 0) < 0));
            if (reduced) ctx.gainEnergy(self, energy, '新手任務開始前');
          },
        },
      ];
    }
    case '21015': {
      // Resolution Shines As Pearls of Sweat: hits have a 60–100% base chance to inflict 攻陷 (DEF −12–16%) for 1 turn on targets that do not have it.
      const base = sp(0);
      const defDown = sp(1);
      const turns = sp(2);
      return [
        {
          id: 'lc:21015',
          name: lc.name,
          on: (event, ctx, self) => {
            if (event.type !== 'afterAttack' || event.unit !== self) return;
            for (const t of event.targets) {
              if (!ctx.alive(t) || !ctx.isEnemy(t) || ctx.status(t, 'lc:resolution')) continue;
              tryDebuff(ctx, self, t, { id: 'lc:resolution', name: '攻陷', kind: 'debuff', stats: { DEF_P: -defDown }, turns }, base);
            }
          },
        },
      ];
    }
    case '21009': {
      // Landau's Choice: increases the wearer's chance to be attacked (+200% aggro); DMG taken −16–24%.
      const aggro = sp(0);
      const reduction = sp(1);
      return [{ id: 'lc:21009', name: lc.name, stats: () => ({ AGGRO: aggro, DMG_REDUCTION: reduction }) }];
    }
    default: {
      // Most cones start with one or more unconditional stat clauses; apply them so panel stats
      // match the game even when the cone's conditional/triggered passive is not modelled yet.
      const stats = lightConeStaticStats(lc, s);
      return Object.keys(stats).length > 0 ? [{ id: `lc:${lc.id}:stats`, name: lc.name, stats: () => stats }] : [];
    }
  }
}

/** Special relic set behaviours. Stat-only parts of every set are applied by `relicStats`. */
export function relicModules(loadout: RelicLoadout): Module[] {
  const mods: Module[] = [];
  // Per-piece loadout: 4-piece effects need four cavern pieces of the same set; planar effects need the two planar slots.
  const counts = relicSetCounts(loadout);
  const has4 = (setId: string): boolean => (counts.cavern[setId] ?? 0) >= 4;
  const has2Planar = (setId: string): boolean => (counts.planar[setId] ?? 0) >= 2;

  if (has4('102')) {
    // Musketeer of Wild Wheat 4pc: the SPD +6% stat comes from the data; Basic ATK DMG +10% is a hit modifier.
    mods.push({
      id: 'set:102:4',
      name: '野穗伴行的快槍手 4件套',
      modifyHit: (_ctx, _self, mods2, _target, hit) => {
        if (hit.kind === 'basic') mods2.dmgBoost += 0.1;
      },
    });
  }
  if ((counts.cavern['106'] ?? 0) >= 2) {
    // 106 Guard of Wuthering Snow 2pc: DMG taken −8%; 4pc: at turn start while HP ≤ 50%, heal 8% max HP and recover 5 Energy.
    const four = has4('106');
    mods.push({
      id: 'set:106',
      name: '戍衛風雪的鐵衛',
      stats: () => ({ DMG_REDUCTION: 0.08 }),
      on: four
        ? (event, ctx, self) => {
            if (event.type !== 'turnStart' || event.unit !== self) return;
            const u = ctx.unit(self);
            if (u.maxHp > 0 && u.hp / u.maxHp <= 0.5 + 1e-9) {
              ctx.heal(self, self, { HP: 0.08 }, 0);
              ctx.restoreEnergy(self, 5, '鐵衛4件套');
            }
          }
        : undefined,
    });
  }
  if ((counts.cavern['115'] ?? 0) >= 2) {
    // 115 The Ashblazing Grand Duke: 2pc FUA DMG +20%; 4pc each FUA damage instance grants +6% ATK (max 8, 3 turns), reset on next FUA.
    const four = has4('115');
    mods.push({
      id: 'set:115',
      name: '毀燼焚骨的大公',
      createState: () => ({ fuaActive: false }),
      modifyHit: (_ctx, _self, m, _target, hit) => {
        if (hit.kind === 'fua') m.dmgBoost += 0.2;
      },
      on: four
        ? (event, ctx, self) => {
            if (event.type === 'abilityStart' && event.unit === self && event.kind === 'fua') {
              ctx.removeStatus(self, 'set:115:atk');
            }
            if (event.type === 'afterHit' && event.source === self && event.kind === 'fua' && ctx.isEnemy(event.target)) {
              ctx.apply(self, { id: 'set:115:atk', name: '大公', kind: 'buff', stats: { ATK_P: 0.06 }, maxStacks: 8, turns: 3 }, self);
            }
          }
        : undefined,
    });
  }
  if ((counts.cavern['117'] ?? 0) >= 2) {
    // 117 Pioneer Diver of Dead Waters: 2pc +12% DMG vs debuffed enemies; 4pc CR +4% (from data), +8%/12% CD vs 2/3+ debuffs, doubled after wearer applies a debuff for 1 turn.
    const four = has4('117');
    mods.push({
      id: 'set:117',
      name: '死水深潛的先驅',
      modifyHit: (ctx, _self, m, target, hit) => {
        if (hit.kind === 'break' || hit.kind === 'superBreak' || !ctx.isEnemy(target)) return;
        const n = ctx.unit(target).statuses.filter((st) => st.kind === 'debuff' || st.kind === 'dot' || st.kind === 'control').length;
        if (n >= 1) m.dmgBoost += 0.12;
        if (four && n >= 2) {
          const boost = n >= 3 ? 0.12 : 0.08;
          m.critDmg += ctx.status(_self, 'set:117:boost') ? boost * 2 : boost;
        }
      },
      on: four
        ? (event, ctx, self) => {
            if (event.type !== 'statusApplied' || event.source !== self || !ctx.isEnemy(event.target)) return;
            const inst = ctx.status(event.target, event.id);
            if (!inst || (inst.kind !== 'debuff' && inst.kind !== 'dot' && inst.kind !== 'control')) return;
            ctx.apply(self, { id: 'set:117:boost', name: '先驅4件套', kind: 'buff', turns: ctx.st.current === self ? 2 : 1 }, self);
          }
        : undefined,
    });
  }
  if ((counts.cavern['116'] ?? 0) >= 4) {
    // 116 Prisoner in Deep Confinement 4pc: ignore 6% DEF per DoT on target, max 3 DoTs.
    mods.push({
      id: 'set:116:4',
      name: '幽鎖深牢的繫囚 4件套',
      modifyHit: (ctx, _self, m, target) => {
        if (!ctx.isEnemy(target)) return;
        const dots = ctx.unit(target).statuses.filter((st) => st.kind === 'dot').length;
        if (dots > 0) m.defIgnore += 0.06 * Math.min(3, dots);
      },
    });
  }
  if ((counts.cavern['119'] ?? 0) >= 4) {
    // 119 Iron Cavalry 4pc: BE ≥ 150% Break/Super Break DMG ignores 10% DEF; BE ≥ 250% Super Break additionally ignores 15% DEF (25% total).
    mods.push({
      id: 'set:119:4',
      name: '蕩除蠹災的鐵騎 4件套',
      modifyHit: (ctx, self, m, _target, hit) => {
        const be = ctx.stats(self).BE ?? 0;
        if ((hit.kind === 'break' || hit.kind === 'superBreak') && be >= 1.5) m.defIgnore += 0.1;
        if (hit.kind === 'superBreak' && be >= 2.5) m.defIgnore += 0.15;
      },
    });
  }
  if (has4('108')) {
    // Genius of Brilliant Stars 4pc: ignore 10% DEF; ignores a further 10% against Quantum-weak enemies.
    mods.push({
      id: 'set:108:4',
      name: '繁星璀璨的天才 4件套',
      modifyHit: (ctx, _self, mods2, target) => {
        if (!ctx.isEnemy(target)) return;
        mods2.defIgnore += 0.1;
        const weak = (ctx.def(target).enemy?.weaknesses.includes('Quantum') ?? false) || ctx.unit(target).extraWeaknesses.includes('Quantum');
        if (weak) mods2.defIgnore += 0.1;
      },
    });
  }
  if (has4('110')) {
    // Eagle of Twilight Line 4pc: after the wearer uses their Ultimate, their action advances by 25%.
    mods.push({
      id: 'set:110:4',
      name: '晨昏交界的翔鷹 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'ult' && event.unit === self) ctx.advance(self, 0.25);
      },
    });
  }
  if (has4('111')) {
    // Thief of Shooting Meteor 4pc (extra): after weakness break, recover 3 Energy.
    mods.push({
      id: 'set:111:4',
      name: '流星追跡的怪盜 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'break' && event.source === self) ctx.restoreEnergy(self, 3, '怪盜4件套');
      },
    });
  }
  if (has4('114')) {
    // Messenger Traversing Hackerspace 4pc: after using the Ultimate on an ally, all allies' SPD +12% for 1 turn.
    interface MsgrState { enemyHit: boolean }
    mods.push({
      id: 'set:114:4',
      name: '駭域漫遊的信使 4件套',
      createState: (): MsgrState => ({ enemyHit: false }),
      on: (event, ctx, self) => {
        const state = modState<MsgrState>(ctx, self, 'set:114:4');
        if (event.type === 'abilityStart' && event.unit === self) state.enemyHit = false;
        if (event.type === 'afterHit' && event.source === self && ctx.isEnemy(event.target)) state.enemyHit = true;
        if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult' && !state.enemyHit) {
          for (const ally of ctx.alliesOf(self)) {
            ctx.apply(ally, { id: 'set:messenger', name: '信使4件套', kind: 'buff', stats: { SPD_P: 0.12 }, turns: ally === ctx.st.current ? 2 : 1, unique: true }, self);
          }
        }
      },
    });
  }
  if (has2Planar('306')) {
    // Inert Salsotto: the data grants CR +8%; when CR ≥ 50%, Ultimate and follow-up DMG +15%.
    mods.push({
      id: 'set:306:2',
      name: '停轉的薩爾索圖 2件套',
      modifyHit: (ctx, self, mods2, _target, hit) => {
        if ((hit.kind === 'ult' || hit.kind === 'fua') && (ctx.stats(self).CR ?? 0) >= 0.5) mods2.dmgBoost += 0.15;
      },
    });
  }
  if (has2Planar('308')) {
    // Sprungle Vonwacq: the data grants ERR +5%; when SPD ≥ 120, action advances 40% at battle start.
    mods.push({
      id: 'set:308:2',
      name: '生命的翁瓦克 2件套',
      on: (event, ctx, self) => {
        if (event.type === 'battleStart' && (ctx.stats(self).SPD ?? 0) >= 120) ctx.advance(self, 0.4);
      },
    });
  }
  if (has2Planar('312')) {
    // Penacony: ERR +5% comes from the data (SPRatioBase); this module adds +10% DMG to same-element allies.
    mods.push({
      id: 'set:312:2',
      name: '夢想之地匹諾康尼 2件套',
      on: (event, ctx, self) => {
        if (event.type === 'battleStart') {
          for (const ally of ctx.alliesOf(self)) {
            if (ally !== self && ctx.def(ally).element === ctx.def(self).element) {
              ctx.apply(ally, { id: 'set:penacony', name: '匹諾康尼', kind: 'buff', stats: { DMG_P: 0.1 } }, self);
            }
          }
        }
      },
    });
  }
  mods.push(...planarConditionalModules(loadout));
  mods.push(...extraRelicModules(loadout));
  return mods;
}

export type { Ctx, StatusSpec };
