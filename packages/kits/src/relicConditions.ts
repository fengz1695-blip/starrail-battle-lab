/**
 * Conditional / threshold planar relic set effects (the bits that only switch on when a stat
 * reaches a threshold, or when a battle condition holds). Stat-only parts of every set are
 * applied by `relicStats`; unconditional behaviour modules live in `equipment.ts`.
 *
 * All values are taken from the official descriptions (StarRailRes `relic_sets.json`).
 */
import type { Ctx, Module, Stats } from '../../engine/src/index.ts';
import { getCharacter, relicSetCounts, type RelicLoadout } from '../../data/src/index.ts';
import { hasEnergyGauge, hasWeakness, modState } from './helpers.ts';
import { isTrailblazeFellowship } from './elation.ts';

function has2Planar(loadout: RelicLoadout, setId: string): boolean {
  return (relicSetCounts(loadout).planar[setId] ?? 0) >= 2;
}

function isOffField(ctx: Ctx, i: number): boolean {
  const def = ctx.def(i);
  if (def.kit.offField?.(ctx, i)) return true;
  for (const m of def.modules ?? []) if (m.offField?.(ctx, i)) return true;
  const master = ctx.masterOf(i);
  if (def.summon && !def.countdown && master !== undefined && master >= 0 && isOffField(ctx, master)) return true;
  return false;
}

/** Countdown timers are not real summons/memosprites; Lingsha's 浮元 only counts while it has actions left; 龍靈 only counts while assigned to a living 【同袍】. */
export function isActiveSummon(ctx: Ctx, i: number): boolean {
  const def = ctx.def(i);
  if (!def.summon || def.countdown || !ctx.alive(i) || isOffField(ctx, i)) return false;
  const kitId = def.kit.id;
  if (kitId === 'robin-countdown' || kitId === 'ff-countdown') return false;
  if (kitId === 'lingsha-fuyuan') return (modState<{ actions?: number }>(ctx, i, kitId).actions ?? 0) > 0;
  if (kitId === 'dhp-spirit') {
    const owner = ctx.masterOf(i);
    if (owner === undefined || owner < 0 || !ctx.alive(owner)) return false;
    if (def.kit.cannotAct?.(ctx, i)) return false;
  }
  const owner = ctx.masterOf(i);
  if (owner !== undefined && owner >= 0 && isOffField(ctx, owner)) return false;
  return true;
}

export function hasOwnSummon(ctx: Ctx, self: number): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.summon && ctx.masterOf(i) === self && isActiveSummon(ctx, i)) return true;
  }
  return false;
}

/** True when the unit has an active memosprite (憶靈) on the field — excludes ordinary summons such as 神君/帳帳. */
export function hasOwnMemosprite(ctx: Ctx, self: number): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.memosprite && ctx.masterOf(i) === self && isActiveSummon(ctx, i)) return true;
  }
  return false;
}

/** Number of active allied targets on the field (characters + active real summons/memosprites). */
function fieldAllyTargets(ctx: Ctx): number {
  let n = 0;
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side !== 'ally' || !ctx.alive(i)) continue;
    if (def.summon) {
      if (isActiveSummon(ctx, i)) n++;
      continue;
    }
    if (!isOffField(ctx, i)) n++;
  }
  return n;
}

function samePathTeammates(ctx: Ctx, self: number): number {
  const mine = getCharacter(ctx.def(self).key.split(':')[0])?.path;
  if (!mine) return 0;
  let n = 0;
  for (const a of ctx.alliesOf(self)) {
    if (a === self) continue;
    if (getCharacter(ctx.def(a).key.split(':')[0])?.path === mine) n++;
  }
  return n;
}

/** Set or refresh a self-buff status whose stats are recomputed from current thresholds. */
function sameStats(a: Stats | undefined, b: Stats): boolean {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b)]);
  for (const k of keys) {
    const x = (a as Record<string, number | undefined> | undefined)?.[k] ?? 0;
    const y = (b as Record<string, number | undefined>)[k] ?? 0;
    if (Math.abs(x - y) > 1e-12) return false;
  }
  return true;
}

function syncSelfStatus(ctx: Ctx, self: number, id: string, name: string, stats: Stats): void {
  const existing = ctx.status(self, id);
  const any = Object.values(stats).some((v) => (v ?? 0) !== 0);
  if (!any) {
    if (existing) ctx.removeStatus(self, id);
    return;
  }
  if (existing) {
    if (sameStats(existing.stats, stats)) return;
    existing.stats = stats;
    ctx.touch(self);
  } else {
    ctx.apply(self, { id, name, kind: 'buff', stats }, self);
  }
}

/** Sync a status on every ally of `self` (used by party-wide threshold buffs). */
function syncPartyStatus(ctx: Ctx, self: number, id: string, name: string, stats: Stats, active: boolean, unique = false): void {
  for (const a of ctx.teamTargetsOf(self)) {
    if (!ctx.alive(a)) continue;
    const existing = unique ? ctx.status(a, id) : ctx.unit(a).statuses.find((s) => s.id === id && s.source === self);
    if (!active) {
      if (existing && existing.source === self) {
        ctx.unit(a).statuses = ctx.unit(a).statuses.filter((s) => s !== existing);
        ctx.touch(a);
        ctx.stats(a);
      }
      continue;
    }
    if (existing) {
      if (sameStats(existing.stats, stats)) continue;
      existing.stats = { ...stats };
      ctx.touch(a);
    } else {
      ctx.apply(a, { id, name, kind: 'buff', stats: { ...stats }, unique }, self);
    }
  }
}

function applyToAlliesOnce(ctx: Ctx, source: number, id: string, name: string, stats: Stats, onlyIfAbsent = true): void {
  for (const a of ctx.teamTargetsOf(source)) {
    if (onlyIfAbsent && ctx.status(a, id)) continue;
    ctx.apply(a, { id, name, kind: 'buff', stats, unique: true }, source);
  }
}

/** Behaviour modules for the conditional planar sets (303–330). */
export function planarConditionalModules(loadout: RelicLoadout): Module[] {
  const mods: Module[] = [];
  const add = (setId: string, module: Module) => {
    if (has2Planar(loadout, setId)) mods.push(module);
  };

  // 301 Space Sealing Station: data gives ATK +12%; SPD ≥ 120 → ATK +12% more.
  add('301', {
    id: 'set:301:2',
    name: '太空封印站 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd') return;
      syncSelfStatus(ctx, self, 'set:301:atk', '太空封印站', { ATK_P: (ctx.stats(self).SPD ?? 0) >= 120 ? 0.12 : 0 });
    },
  });

  // 302 Fleet of the Ageless: data gives HP +12%; SPD ≥ 120 → all allies ATK +8%.
  add('302', {
    id: 'set:302:2',
    name: '不老者的仙舟 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd' && event.type !== 'memospriteSummon') return;
      const active = (ctx.stats(self).SPD ?? 0) >= 120;
      syncPartyStatus(ctx, self, 'set:302:atk', '仙舟', { ATK_P: 0.08 }, active);
    },
  });

  // 310 Broken Keel: data gives RES +10%; RES ≥ 30% → all allies CRIT DMG +10%.
  add('310', {
    id: 'set:310:2',
    name: '折斷的龍骨 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd' && event.type !== 'memospriteSummon') return;
      const active = (ctx.stats(self).RES ?? 0) >= 0.3 - 1e-9;
      syncPartyStatus(ctx, self, 'set:310:cd', '龍骨', { CD: 0.1 }, active);
    },
  });

  // 303 Pan-Galactic Commercial Enterprise: the data gives EHR +10%; ATK +25% of current EHR, capped at +25%.
  add('303', {
    id: 'set:303:2',
    name: '泛銀河商業公司 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd') return;
      const ehr = ctx.stats(self).EHR ?? 0;
      syncSelfStatus(ctx, self, 'set:303:atk', '泛銀河商業公司', { ATK_P: Math.min(0.25, ehr * 0.25) });
    },
  });

  // 304 Belobog of the Architects: EHR ≥ 50% → DEF +15%.
  add('304', {
    id: 'set:304:2',
    name: '築城者的貝洛伯格 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd') return;
      syncSelfStatus(ctx, self, 'set:304:def', '築城者的貝洛伯格', { DEF_P: (ctx.stats(self).EHR ?? 0) >= 0.5 ? 0.15 : 0 });
    },
  });

  // 305 Firmament Frontline: CRIT DMG ≥ 120% → CR +60% from battle start until after the first attack.
  add('305', {
    id: 'set:305:2',
    name: '星體差分機 2件套',
    on: (event, ctx, self) => {
      if (event.type === 'battleStart') {
        if ((ctx.stats(self).CD ?? 0) >= 1.2) ctx.apply(self, { id: 'set:305:cr', name: '星體差分機', kind: 'buff', stats: { CR: 0.6 } }, self);
      }
      if (event.type === 'afterAttack' && event.unit === self) ctx.removeStatus(self, 'set:305:cr');
    },
  });

  // 307 Talia: Kingdom of Banditry: SPD ≥ 145 → Break Effect +20%.
  add('307', {
    id: 'set:307:2',
    name: '盜賊公國塔利亞 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd') return;
      syncSelfStatus(ctx, self, 'set:307:be', '盜賊公國塔利亞', { BE: (ctx.stats(self).SPD ?? 0) >= 145 ? 0.2 : 0 });
    },
  });

  // 309 Rutilant Arena: CR ≥ 70% → Basic ATK and Skill DMG +20%.
  add('309', {
    id: 'set:309:2',
    name: '繁星競技場 2件套',
    modifyHit: (ctx, self, m, _target, hit) => {
      if ((hit.kind === 'basic' || hit.kind === 'skill') && (ctx.stats(self).CR ?? 0) >= 0.7) m.dmgBoost += 0.2;
    },
  });

  // 311 Glamoth: SPD ≥ 135 / 160 → DMG +12% / +18%.
  add('311', {
    id: 'set:311:2',
    name: '蒼穹戰線格拉默 2件套',
    modifyHit: (ctx, self, m) => {
      const spd = ctx.stats(self).SPD ?? 0;
      if (spd >= 160) m.dmgBoost += 0.18;
      else if (spd >= 135) m.dmgBoost += 0.12;
    },
  });

  // 313 Izumo: CR +4% comes from data; when an enemy is defeated, CRIT DMG +4% per stack (max 10).
  add('313', {
    id: 'set:313:2',
    name: '無主荒星茨岡尼亞 2件套',
    on: (event, ctx, self) => {
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit)) {
        ctx.apply(self, { id: 'set:313:cd', name: '茨岡尼亞', kind: 'buff', stats: { CD: 0.04 }, maxStacks: 10 }, self);
      }
    },
  });

  // 314 Izumo & High Elder: at battle start, if a same-path teammate exists → CR +12%.
  add('314', {
    id: 'set:314:2',
    name: '出雲顯世與高天神國 2件套',
    on: (event, ctx, self) => {
      if (event.type === 'battleStart' && samePathTeammates(ctx, self) >= 1) {
        ctx.apply(self, { id: 'set:314:cr', name: '出雲顯世', kind: 'buff', stats: { CR: 0.12 } }, self);
      }
    },
  });

  // 315 Duran: FUA stacks 功勳 (max 5): +5% FUA DMG per stack; at 5 stacks also CRIT DMG +25%.
  add('315', {
    id: 'set:315:2',
    name: '奔狼的都藍王朝 2件套',
    modifyHit: (ctx, self, m, _target, hit) => {
      if (hit.kind !== 'fua') return;
      m.dmgBoost += 0.05 * (ctx.status(self, 'set:315:stack')?.stacks ?? 0);
    },
    on: (event, ctx, self) => {
      if (event.type === 'afterAttack' && event.kind === 'fua' && ctx.def(event.unit).side === 'ally') {
        const inst = ctx.apply(self, { id: 'set:315:stack', name: '功勳', kind: 'buff', maxStacks: 5 }, self);
        if (inst.stacks >= 5 && !ctx.status(self, 'set:315:cd')) ctx.apply(self, { id: 'set:315:cd', name: '都藍王朝', kind: 'buff', stats: { CD: 0.25 } }, self);
      }
    },
  });

  // 316 Arclight: hitting a Fire-weak enemy → Break Effect +40% for 1 turn.
  // Applied in beforeAttack so the triggering hit's break / Super Break also benefits.
  add('316', {
    id: 'set:316:2',
    name: '劫火蓮燈鑄煉宮 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'beforeAttack' || event.unit !== self) return;
      const fireWeak = event.targets.some((t) => ctx.alive(t) && ctx.isEnemy(t) && hasWeakness(ctx, t, 'Fire'));
      if (fireWeak) {
        ctx.apply(self, { id: 'set:316:be', name: '劫火蓮燈', kind: 'buff', stats: { BE: 0.4 }, turns: ctx.st.current === self ? 2 : 1 }, self);
      }
    },
  });

  // 317 Lushaka: if the wearer is not in position 1, position 1 ally ATK +12%.
  add('317', {
    id: 'set:317:2',
    name: '沉陸海域露莎卡 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart') return;
      const allies = ctx.alliesOf(self);
      const first = allies[0];
      if (first !== undefined && first !== self && !ctx.status(first, 'set:317:atk')) {
        ctx.apply(first, { id: 'set:317:atk', name: '露莎卡', kind: 'buff', stats: { ATK_P: 0.12 } }, self);
      }
    },
  });

  // 318 BananAmusement Park: CRIT DMG +16% from data; while the wearer has an active summon on the field → CRIT DMG +32%.
  add('318', {
    id: 'set:318:2',
    name: '奇想蕉樂園 2件套',
    stats: (ctx, self) => ({ CD: hasOwnSummon(ctx, self) ? 0.32 : 0 }),
  });

  // 319 Bone Collection: HP (Max HP in battle) ≥ 5000 → wearer & memosprite CRIT DMG +28%.
  add('319', {
    id: 'set:319:2',
    name: '謐寧拾骨地 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd' && event.type !== 'memospriteSummon') return;
      const cd = (ctx.stats(self).HP ?? 0) >= 5000 ? 0.28 : 0;
      syncSelfStatus(ctx, self, 'set:319:cd', '謐寧拾骨地', { CD: cd });
      for (const m of ctx.memospritesOf(self)) syncSelfStatus(ctx, m, 'set:319:cd', '謐寧拾骨地', { CD: cd });
    },
  });

  // 320 Giant Tree of Rapt Brooding: SPD ≥ 135 / 180 → wearer & memosprite Outgoing Healing +12% / +20%.
  add('320', {
    id: 'set:320:2',
    name: '淵思寂慮的巨樹 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd' && event.type !== 'memospriteSummon') return;
      const spd = ctx.stats(self).SPD ?? 0;
      const ohb = spd >= 180 ? 0.2 : spd >= 135 ? 0.12 : 0;
      syncSelfStatus(ctx, self, 'set:320:ohb', '巨樹', { OHB: ohb });
      for (const m of ctx.memospritesOf(self)) syncSelfStatus(ctx, m, 'set:320:ohb', '巨樹', { OHB: ohb });
    },
  });

  // 321 Lush Dreamland: on-field ally target count ≠ 4 → +12% per missing (max 3) / +9% per extra (max 4) for wearer & memosprite.
  add('321', {
    id: 'set:321:2',
    name: '妖精織夢的樂園 2件套',
    modifyHit: (ctx, _self, m) => {
      const n = fieldAllyTargets(ctx);
      if (n < 4) m.dmgBoost += 0.12 * Math.min(3, 4 - n);
      else if (n > 4) m.dmgBoost += 0.09 * Math.min(4, n - 4);
    },
    modifyMemospriteHit: (ctx, _self, _memo, m) => {
      const n = fieldAllyTargets(ctx);
      if (n < 4) m.dmgBoost += 0.12 * Math.min(3, 4 - n);
      else if (n > 4) m.dmgBoost += 0.09 * Math.min(4, n - 4);
    },
  });

  // 322 Sacredos: ATK ≥ 2400 / 3600 → DoT DMG +12% / +24%.
  add('322', {
    id: 'set:322:2',
    name: '沉歡醉飲的海隅 2件套',
    modifyHit: (ctx, self, m, _target, hit) => {
      if (hit.kind !== 'dot') return;
      const atk = ctx.stats(self).ATK ?? 0;
      if (atk >= 3600) m.dmgBoost += 0.24;
      else if (atk >= 2400) m.dmgBoost += 0.12;
    },
  });

  // 323 Amphoreus: while the wearer's memosprite is on the field, all allies' SPD +8% (non-stackable).
  add('323', {
    id: 'set:323:2',
    name: '永恆之地翁法羅斯 2件套',
    on: (event, ctx, self) => {
      if (
        event.type !== 'battleStart' &&
        event.type !== 'turnStart' &&
        event.type !== 'statusApplied' &&
        event.type !== 'abilityEnd' &&
        event.type !== 'memospriteSummon' &&
        event.type !== 'memospriteDisappear'
      ) return;
      syncPartyStatus(ctx, self, 'set:323:spd', '翁法羅斯', { SPD_P: 0.08 }, hasOwnMemosprite(ctx, self), true);
    },
  });

  // 325 Punklorde Stage Zero: ELATION +8% from data; first time reaching ELATION ≥ 40% / 80% in battle grants permanent CD +20% / +32%.
  add('325', {
    id: 'set:325:2',
    name: '零號關卡龐克洛德 2件套',
    createState: () => ({ tier: 0 }),
    on: (event, ctx, self) => {
      if (
        event.type !== 'battleStart' &&
        event.type !== 'turnStart' &&
        event.type !== 'statusApplied' &&
        event.type !== 'abilityEnd' &&
        event.type !== 'ahaInstantStart'
      ) return;
      const st = modState<{ tier: number }>(ctx, self, 'set:325:2');
      if (st.tier >= 2) return;
      const el = ctx.stats(self).ELATION ?? 0;
      const nextTier = el >= 0.8 - 1e-9 ? 2 : el >= 0.4 - 1e-9 ? 1 : 0;
      if (nextTier > st.tier) {
        st.tier = nextTier;
        syncSelfStatus(ctx, self, 'set:325:cd', '龐克洛德', { CD: nextTier === 2 ? 0.32 : 0.2 });
      }
    },
  });

  // 326 Sigonia: after FUA → ATK +24% for 2 turns; when an enemy is defeated → all allies CRIT DMG +12% for the battle (non-stackable).
  add('326', {
    id: 'set:326:2',
    name: '千星薈萃之城 2件套',
    on: (event, ctx, self) => {
      if (event.type === 'afterAttack' && event.kind === 'fua' && event.unit === self) {
        ctx.apply(self, { id: 'set:326:atk', name: '千星之城', kind: 'buff', stats: { ATK_P: 0.24 }, turns: 2 }, self);
      }
      if (event.type === 'unitDown' && ctx.isEnemy(event.unit)) applyToAlliesOnce(ctx, self, 'set:326:cd', '千星之城·全隊', { CD: 0.12 });
    },
  });

  // 327 Fallen Star Anchorage: CR +8% from data; at battle start if wearer and another teammate are both 開拓同行, wearer CD +32%.
  add('327', {
    id: 'set:327:2',
    name: '墜星啟航地 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart') return;
      const selfId = ctx.def(self).key.split(':')[0];
      if (!isTrailblazeFellowship(selfId)) return;
      const otherFellow = ctx.alliesOf(self).some((a) => a !== self && isTrailblazeFellowship(ctx.def(a).key.split(':')[0]));
      if (otherFellow) {
        ctx.apply(self, { id: 'set:327:cd', name: '墜星啟航地', kind: 'buff', stats: { CD: 0.32 } }, self);
      }
    },
  });

  // 328 World-Cleansing: at battle start, if Max Energy ≥ 200 → DMG +0.2% per point above 200, max +32%.
  add('328', {
    id: 'set:328:2',
    name: '寰宇生研院 2件套',
    modifyHit: (ctx, self, m) => {
      if (!hasEnergyGauge(ctx.def(self))) return;
      const extra = (ctx.def(self).maxEnergy ?? 0) - 200;
      if (extra > 0) m.dmgBoost += Math.min(0.32, extra * 0.002);
    },
  });

  // 329 God's Moment of Joy: SPD +6% from data; at battle start if ELATION > 40%, action advance 40%.
  add('329', {
    id: 'set:329:2',
    name: '神的瞬息歡愉 2件套',
    on: (event, ctx, self) => {
      if (event.type === 'battleStart' && (ctx.stats(self).ELATION ?? 0) > 0.4 + 1e-9) {
        ctx.advance(self, 0.4);
      }
    },
  });

  // 330 Arcadia: SPD > 145 → all allies' Break Effect +18% (non-stackable).
  add('330', {
    id: 'set:330:2',
    name: '亞空異容所 2件套',
    on: (event, ctx, self) => {
      if (event.type !== 'battleStart' && event.type !== 'turnStart' && event.type !== 'statusApplied' && event.type !== 'abilityEnd' && event.type !== 'memospriteSummon') return;
      syncPartyStatus(ctx, self, 'set:330:be', '亞空異容所', { BE: 0.18 }, (ctx.stats(self).SPD ?? 0) > 145, true);
    },
  });

  return mods;
}

// ---------------------------------------------------------------------------------------------
// threshold report for the configuration UI
// ---------------------------------------------------------------------------------------------
export interface ThresholdCheck {
  setId: string;
  setName: string;
  /** Short description of the condition and its effect. */
  label: string;
  /** null = event-driven trigger (cannot be decided from the panel). */
  met: boolean | null;
  detail: string;
}

export interface ThresholdInfo {
  allyCount: number;
  samePathAllies: number;
  hasSummon: boolean;
  hasMemosprite?: boolean;
  position: number;
  maxEnergy: number;
  isFellowship?: boolean;
  otherFellowshipAllies?: number;
}

const pct = (v: number): string => `${(v * 100).toFixed(1)}%`;

/** Evaluate the implemented threshold sets for one character's planar slots against its panel stats. */
export function relicThresholdChecks(loadout: RelicLoadout, stats: Stats, info: ThresholdInfo): ThresholdCheck[] {
  const out: ThresholdCheck[] = [];
  const check = (setId: string, label: string, met: boolean, detail: string) => {
    out.push({ setId, setName: SET_NAME[setId] ?? setId, label, met, detail });
  };
  const trigger = (setId: string, label: string, detail: string) => out.push({ setId, setName: SET_NAME[setId] ?? setId, label, met: null, detail });
  const spd = stats.SPD ?? 0;
  const cr = stats.CR ?? 0;
  const cd = stats.CD ?? 0;
  const ehr = stats.EHR ?? 0;
  const res = stats.RES ?? 0;
  const hp = stats.HP ?? 0;
  const atk = stats.ATK ?? 0;
  if (has2Planar(loadout, '301')) check('301', '速度 ≥ 120 → 攻擊 +12%', spd >= 120, `速度 ${spd.toFixed(1)}`);
  if (has2Planar(loadout, '302')) check('302', '速度 ≥ 120 → 全隊攻擊 +8%', spd >= 120, `速度 ${spd.toFixed(1)}`);
  if (has2Planar(loadout, '303')) check('303', '攻擊 +(效果命中 × 25%)，上限 25%', true, `效果命中 ${pct(ehr)} → 攻擊 +${pct(Math.min(0.25, ehr * 0.25))}`);
  if (has2Planar(loadout, '304')) check('304', '效果命中 ≥ 50% → 防禦 +15%', ehr >= 0.5, `效果命中 ${pct(ehr)}`);
  if (has2Planar(loadout, '305')) check('305', '暴傷 ≥ 120% → 開場暴擊 +60%（首次攻擊後結束）', cd >= 1.2, `暴傷 ${pct(cd)}`);
  if (has2Planar(loadout, '306')) check('306', '暴擊率 ≥ 50% → 終結技／追加 +15%', cr >= 0.5, `暴擊率 ${pct(cr)}`);
  if (has2Planar(loadout, '307')) check('307', '速度 ≥ 145 → 擊破特攻 +20%', spd >= 145, `速度 ${spd.toFixed(1)}`);
  if (has2Planar(loadout, '308')) check('308', '速度 ≥ 120 → 開場行動提前 40%', spd >= 120, `速度 ${spd.toFixed(1)}`);
  if (has2Planar(loadout, '309')) check('309', '暴擊率 ≥ 70% → 普攻／戰技 +20%', cr >= 0.7, `暴擊率 ${pct(cr)}`);
  if (has2Planar(loadout, '310')) check('310', '效果抵抗 ≥ 30% → 全隊暴傷 +10%', res >= 0.3, `效果抵抗 ${pct(res)}`);
  if (has2Planar(loadout, '311')) check('311', '速度 ≥ 135／160 → 增傷 +12%／+18%', spd >= 135, `速度 ${spd.toFixed(1)}（${spd >= 160 ? '+18%' : spd >= 135 ? '+12%' : '未達標'}）`);
  if (has2Planar(loadout, '313')) trigger('313', '敵人被消滅 → 暴傷 +4%（最多 10 層）', '戰鬥中觸發');
  if (has2Planar(loadout, '314')) check('314', '存在同命途隊友 → 開場暴擊 +12%', info.samePathAllies >= 1, `同命途隊友 ${info.samePathAllies} 位`);
  if (has2Planar(loadout, '315')) trigger('315', '追加攻擊疊【功勳】（最多 5 層）→ 追加 +5%／層，疊滿暴傷 +25%', '戰鬥中觸發');
  if (has2Planar(loadout, '316')) trigger('316', '命中火弱點敵人 → 擊破特攻 +40% 1 回合', '戰鬥中觸發');
  if (has2Planar(loadout, '317')) check('317', '非編隊第 1 位 → 第 1 位隊友攻擊 +12%', info.position > 0, info.position > 0 ? '站位符合' : '目前是第 1 位，不生效');
  if (has2Planar(loadout, '318')) check('318', '場上有自己的召喚物 → 暴傷 +32%', info.hasSummon, info.hasSummon ? '有召喚物' : '無召喚物');
  if (has2Planar(loadout, '319')) check('319', '生命上限 ≥ 5000 → 暴傷 +28%', hp >= 5000, `生命 ${hp.toFixed(0)}`);
  if (has2Planar(loadout, '320')) check('320', '速度 ≥ 135／180 → 治療量 +12%／+20%', spd >= 135, `速度 ${spd.toFixed(1)}（${spd >= 180 ? '+20%' : spd >= 135 ? '+12%' : '未達標'}）`);
  if (has2Planar(loadout, '321')) {
    const n = info.allyCount;
    const diff = n !== 4;
    check('321', '在場我方目標 ≠ 4 → 每少 1 位增傷 +12%（上限 3 層）／每多 1 位 +9%（上限 4 層）', diff, `我方 ${n} 人 → ${diff ? `增傷 +${pct(n < 4 ? 0.12 * Math.min(3, 4 - n) : 0.09 * Math.min(4, n - 4))}` : '無加成'}`);
  }
  if (has2Planar(loadout, '322')) check('322', '攻擊 ≥ 2400／3600 → 持續傷害 +12%／+24%', atk >= 2400, `攻擊 ${atk.toFixed(0)}（${atk >= 3600 ? '+24%' : atk >= 2400 ? '+12%' : '未達標'}）`);
  if (has2Planar(loadout, '323')) {
    const hasMemo = info.hasMemosprite ?? false;
    check('323', '自身憶靈在場 → 全隊速度 +8%', hasMemo, hasMemo ? '有憶靈' : '無憶靈');
  }
  if (has2Planar(loadout, '325')) {
    const el = stats.ELATION ?? 0;
    check('325', '戰鬥中歡愉度首次 ≥ 40%／80% → 暴傷 +20%／+32%', el >= 0.4, `面板歡愉度 ${pct(el)}（戰鬥增益亦可觸發）`);
  }
  if (has2Planar(loadout, '326')) trigger('326', '追加攻擊 → 攻擊 +24% 2 回合；敵人倒下 → 全隊暴傷 +12%', '戰鬥中觸發');
  if (has2Planar(loadout, '327')) {
    const met = Boolean(info.isFellowship && (info.otherFellowshipAllies ?? 0) >= 1);
    check('327', '自身與另一名隊友均為開拓同行角色 → 開場暴傷 +32%', met, info.isFellowship ? `開拓同行隊友 ${info.otherFellowshipAllies ?? 0} 位` : '自身非開拓同行角色');
  }
  if (has2Planar(loadout, '328')) check('328', '能量上限 ≥ 200 → 每超 1 點增傷 +0.2%（上限 +32%）', info.maxEnergy >= 200, `能量上限 ${info.maxEnergy} → 增傷 +${pct(info.maxEnergy > 200 ? Math.min(0.32, (info.maxEnergy - 200) * 0.002) : 0)}`);
  if (has2Planar(loadout, '329')) {
    const el = stats.ELATION ?? 0;
    check('329', '歡愉度 > 40% → 開場行動提前 40%', el > 0.4, `歡愉度 ${pct(el)}`);
  }
  if (has2Planar(loadout, '330')) check('330', '速度 > 145 → 開場全隊擊破特攻 +18%', spd > 145, `速度 ${spd.toFixed(1)}`);
  if (has2Planar(loadout, '324')) trigger('324', '同一回合消耗 ≥3 戰技點 → 暴擊傷害 +32% 3 回合', '戰鬥中觸發');
  return out;
}

const SET_NAME: Record<string, string> = {
  '301': '太空封印站', '302': '不老者的仙舟', '303': '泛銀河商業公司', '304': '築城者的貝洛伯格', '305': '星體差分機', '306': '停轉的薩爾索圖', '307': '盜賊公國塔利亞',
  '308': '生命的翁瓦克', '309': '繁星競技場', '310': '折斷的龍骨', '311': '蒼穹戰線格拉默', '313': '無主荒星茨岡尼亞', '314': '出雲顯世與高天神國', '315': '奔狼的都藍王朝',
  '316': '劫火蓮燈鑄煉宮', '317': '沉陸海域露莎卡', '318': '奇想蕉樂園', '319': '謐寧拾骨地', '320': '淵思寂慮的巨樹', '321': '妖精織夢的樂園', '322': '沉歡醉飲的海隅',
  '323': '永恆之地翁法羅斯', '324': '天國@直播頻道', '325': '零號關卡龐克洛德', '326': '千星薈萃之城', '327': '墜星啟航地', '328': '寰宇生研院', '329': '神的瞬息歡愉', '330': '亞空異容所',
};
