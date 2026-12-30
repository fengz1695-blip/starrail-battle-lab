import type { Ctx, DamageKind, Element, HitSpec, StatusInstance, StatusSpec, UnitDef } from '../../engine/src/index.ts';
import { skillParam, skillLevel, type CharacterData } from '../../data/src/index.ts';
import { scaleStats } from '../../engine/src/stats.ts';

export type SkillKind = 'basic' | 'skill' | 'ult' | 'talent';

/**
 * True when the unit's Ultimate is powered by Energy: it has an Energy cap and the kit does not
 * declare a non-Energy meter (`meterLabel`: 新蕊, 隱藏分, 追憶, 願力, 火種, 飛黃, 殘夢 …). Percentage
 * Energy effects ("恢復 X% 能量", "能量降低 X%") apply only to these units.
 */
export function hasEnergyGauge(def: UnitDef): boolean {
  return def.maxEnergy > 0 && def.kit.specialGauge === undefined && def.kit.meterLabel === undefined;
}

/** Configured level of one of a character's skills (clamped to 1..15 / 1..10). */
export function skLevel(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  return skillLevel(char, kind, ctx.def(self).skillLevels?.[kind]);
}

/** Parameter `variant` of a skill at `level` (1-based). */
export function sv(char: CharacterData, kind: SkillKind, level: number, variant = 0): number {
  return skillParam(char.skills[kind]?.params, level, variant);
}

/** Parameter `variant` from an explicit level-major table (e.g. enhanced params). */
export function svp(params: number[][] | undefined, level: number, variant = 0): number {
  return skillParam(params, level, variant);
}

export function eid(ctx: Ctx, self: number): number {
  return ctx.def(self).eidolon ?? 0;
}

export function hasExtraEidolon(ctx: Ctx, self: number): boolean {
  return ctx.def(self).extraEidolon === true;
}

/**
 * Per-unit runtime state of the module with id `id` (the kit itself or one of the unit's
 * modules). State lives in `UnitState.mods`, so it is cloned together with the battle.
 */
export function modState<T extends object>(ctx: Ctx, self: number, id: string): T {
  const def = ctx.def(self);
  let index = def.kit.id === id ? 0 : -1;
  if (index < 0) {
    const mods = def.modules ?? [];
    for (let k = 0; k < mods.length; k++) if (mods[k].id === id) index = k + 1;
  }
  const u = ctx.unit(self);
  if (index < 0) index = 0;
  if (u.mods[index] === null || u.mods[index] === undefined) u.mods[index] = {};
  if (typeof u.mods[index] !== 'object' || Array.isArray(u.mods[index])) u.mods[index] = {};
  return u.mods[index] as T;
}

/** Pick a uniformly random element; returns undefined for an empty list. */
export function pick<T>(ctx: Ctx, list: readonly T[]): T | undefined {
  if (list.length === 0) return undefined;
  return list[Math.min(list.length - 1, Math.floor(ctx.random() * list.length))];
}

export function randomFoe(ctx: Ctx, self: number): number {
  return pick(ctx, ctx.enemiesOf(self)) ?? -1;
}

/** Living enemies adjacent to `target` in the enemy lineup (neighbours by order). */
export function adjacentFoes(ctx: Ctx, self: number, target: number): number[] {
  const list = ctx.enemiesOf(self);
  const at = list.indexOf(target);
  if (at < 0) return [];
  const out: number[] = [];
  if (at > 0) out.push(list[at - 1]);
  if (at < list.length - 1) out.push(list[at + 1]);
  return out;
}

/** Base-chance roll: `p` is already the final probability. */
export function chance(ctx: Ctx, p: number): boolean {
  if (p >= 1) return true;
  if (p <= 0) return false;
  return ctx.random() < p;
}

/** Hit chance of a debuff: base × (1 + Effect Hit Rate) × (1 − target Effect RES + Effect RES PEN). */
export function debuffChance(ctx: Ctx, source: number, target: number, base: number, effectResPen = 0): number {
  const ehr = ctx.stats(source).EHR ?? 0;
  const def = ctx.def(target);
  // Enemies use their table Effect RES; allies (e.g. enemy debuffs on allies) use their panel Effect RES stat.
  const baseRes = def.enemy ? def.enemy.effectRes ?? 0 : ctx.stats(target).RES ?? 0;
  const res = baseRes - (ctx.stats(target).EFFECT_RES_DOWN ?? 0) - effectResPen;
  return Math.min(1, Math.max(0, base * (1 + ehr) * (1 - res)));
}

/** Applies a status if the debuff roll succeeds. Returns whether it landed. */
export function tryDebuff(ctx: Ctx, source: number, target: number, spec: StatusSpec, baseChance = 1, effectResPen = 0): boolean {
  if (!ctx.alive(target)) return false;
  const p = debuffChance(ctx, source, target, baseChance, effectResPen);
  if (!chance(ctx, p)) {
    ctx.note(`${spec.name ?? spec.id} 未命中（機率 ${(p * 100).toFixed(0)}%）`);
    return false;
  }
  ctx.apply(target, spec, source);
  return true;
}

/** Remove one cleanseable debuff-like status (debuff, DOT or control) from `target`; most recently applied (LIFO) first. */
export function cleanseOne(ctx: Ctx, target: number): boolean {
  return ctx.cleanse(target, 1) > 0;
}

/** Remove one dispelable buff status from `target`; most recently applied (LIFO) first. */
export function dispelOne(ctx: Ctx, target: number): boolean {
  return ctx.dispelBuff(target, 1) > 0;
}

/** True when the enemy `target` is weak to `element` (native or implanted weakness). */
export function hasWeakness(ctx: Ctx, target: number, element: Element): boolean {
  const enemy = ctx.def(target).enemy;
  if (!enemy) return false;
  return enemy.weaknesses.includes(element) || ctx.unit(target).extraWeaknesses.includes(element);
}

/** True when `target` currently holds any shield with value left. */
export function hasAnyShield(ctx: Ctx, target: number): boolean {
  return ctx.unit(target).statuses.some((s) => (s.shield ?? 0) > 1e-9);
}

/** Damage element named by an enemy skill record (`Thunder` is the wiki's spelling of Lightning). */
export function enemyDamageElement(value: string | undefined, fallback: Element): Element {
  const key = value === 'Thunder' ? 'Lightning' : value;
  return key === 'Physical' || key === 'Fire' || key === 'Ice' || key === 'Lightning' || key === 'Wind' || key === 'Quantum' || key === 'Imaginary'
    ? key
    : fallback;
}

/** Weighted random living ally target of an enemy: a taunt overrides everything, then AGGRO weights (path base + buffs). */
export function pickAlly(ctx: Ctx, self: number): number {
  const list = ctx.enemiesOf(self);
  if (list.length === 0) return -1;
  const taunted = list.filter((t) => ctx.taunt(t) || ctx.status(t, 'enemy:gepard:locked-target') !== undefined);
  const pool = taunted.length ? taunted : list;
  let total = 0;
  const weights = pool.map((t) => {
    const w = Math.max(0.01, ctx.stats(t).AGGRO ?? 1);
    total += w;
    return w;
  });
  let r = ctx.random() * total;
  for (let k = 0; k < pool.length; k++) {
    r -= weights[k];
    if (r <= 0) return pool[k];
  }
  return pool[pool.length - 1];
}

/** Build one attack hit on ATK scaling. */
export function atkHit(element: Element, kind: DamageKind, mult: number, toughness = 0, extra: Partial<HitSpec> = {}): HitSpec {
  return { element, kind, scaling: { ATK: mult }, toughness, ...extra };
}

/** Index of the summon owned by `master` (first one), or -1. */
export function summonOf(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.summon && def.master === master) return i;
  }
  return -1;
}

/** True when `target` currently carries at least one of the status kinds given. */
export function hasAnyStatus(ctx: Ctx, target: number, kinds: StatusSpec['kind'][], excludeSource = -2): boolean {
  return ctx.unit(target).statuses.some((s) => kinds.includes(s.kind) && s.source !== excludeSource);
}

/** True when the target carries any Lightning DoT (Shock: wiki-style name 觸電). */
export function isShocked(ctx: Ctx, target: number): boolean {
  return ctx.unit(target).statuses.some((s) => s.dot?.element === 'Lightning');
}

/** True when the target carries a Fire burn DoT (灼燒 / 灼烧 / burn). */
export function isBurning(ctx: Ctx, target: number): boolean {
  return ctx.unit(target).statuses.some((s) => s.dot?.element === 'Fire');
}

/**
 * Immediately realize one DoT status on `target` at `fraction` of a normal tick (detonation; the
 * status stays). Dealt through the normal DoT pipeline using its original applier, so DoT boosts /
 * vulnerabilities / DEF / RES apply. Returns the damage dealt; 0 when the status is no DoT.
 */
export function detonateDotStatus(ctx: Ctx, target: number, status: StatusInstance, fraction = 1): number {
  const dot = status.dot;
  if (!dot || status.source < 0 || !ctx.alive(target)) return 0;
  const src = ctx.stats(status.source);
  const targetUnit = ctx.unit(target);
  const name = (dot.name ?? status.name) + '·引爆';
  if (dot.isBreakDot) {
    // Break DoTs (weakness-break Bleed/Burn/Shock/Wind Shear): level-based, capped, scaled by BE, no DMG boost.
    let bb = dot.targetMaxHpRatio !== undefined ? targetUnit.maxHp * dot.targetMaxHpRatio : dot.breakAmount ?? 0;
    if (dot.breakCap !== undefined) bb = Math.min(bb, dot.breakCap);
    bb *= 1 + (src.BE ?? 0);
    return ctx.hit(status.source, target, { kind: 'dot', element: dot.element, baseOverride: bb * status.stacks * fraction, boost: 'none', name }).reduce((sum, r) => sum + r.damage, 0);
  }
  let base = dot.targetMaxHpRatio !== undefined
    ? targetUnit.maxHp * dot.targetMaxHpRatio
    : scaleStats(dot.scaling, { HP: src.HP ?? 0, ATK: src.ATK ?? 0, DEF: src.DEF ?? 0, SPD: src.SPD ?? 0 }) + (dot.flat ?? 0);
  if (dot.atkCapRatio !== undefined) base = Math.min(base, (src.ATK ?? 0) * dot.atkCapRatio);
  if (dot.breakAmount) base += dot.breakAmount * (1 + (src.BE ?? 0));
  return ctx.hit(status.source, target, { kind: 'dot', element: dot.element, baseOverride: base * status.stacks * fraction, name }).reduce((sum, r) => sum + r.damage, 0);
}

/**
 * Immediately realize every DoT on `target` at `fraction` of a normal tick (detonation; the DoT
 * statuses stay). Returns total damage dealt.
 */
export function detonateDots(ctx: Ctx, target: number, fraction = 1): number {
  let total = 0;
  for (const status of [...ctx.unit(target).statuses]) {
    if (!ctx.alive(target)) break;
    total += detonateDotStatus(ctx, target, status, fraction);
  }
  return total;
}
