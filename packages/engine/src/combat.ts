import { computeDamage, NOT_BROKEN_MULTIPLIER } from './damage.ts';
import { alive, cannotAct, core, emit, foes, friends, isOffField, minimumHpOf, push, stats, syncAll, syncSpeed, teamTargets, touch, type Battle } from './internal.ts';
import type { Ctx, UnitDef } from './kit.ts';
import { nextRandom } from './rng.ts';
import { combineReduction, scaleStats } from './stats.ts';
import { isStatusDispelable, toInstance, type StatusInstance, type StatusSpec } from './status.ts';
import { ELEMENTAL_DMG, ELEMENTAL_RES_PEN, ELEMENTAL_VULN, isAttack, type Breakdown, type DamageKind, type Element, type HitMods, type HitResult, type HitSpec, type Scaling } from './types.ts';

/** The zones of one damage instance as plain numbers, for the log and the UI. */
export type BreakdownLog = Record<string, number>;

function breakdownLog(bd: Breakdown): BreakdownLog {
  return {
    base: bd.base,
    critRate: bd.critRate,
    critDmg: bd.critDmg,
    critMulti: bd.critMulti,
    dmgBoost: bd.dmgBoost,
    def: bd.def,
    defMulti: bd.defMulti,
    res: bd.res,
    resMulti: bd.resMulti,
    vuln: bd.vuln,
    dmgReduction: bd.dmgReduction,
    weaken: bd.weaken,
    universal: bd.universal,
    finalDmg: bd.finalDmg,
    damage: bd.damage,
  };
}

export function hasSpecialMeter(def: UnitDef): boolean {
  return def.kit.specialGauge !== undefined || def.kit.meterLabel !== undefined;
}

/** The unit's current Max Energy: `specialGauge.maxCap ?? def.maxEnergy`, overridable by a module's `maxEnergy` hook. */
export function maxEnergyOf(b: Battle, i: number): number {
  const sg = b.defs[i].kit.specialGauge;
  let max = sg !== undefined ? (typeof sg.maxCap === 'function' ? sg.maxCap(b.ctx, i) : sg.maxCap) : b.defs[i].maxEnergy;
  const mods = b.mods[i];
  for (let k = 0; k < mods.length; k++) {
    const v = mods[k].maxEnergy?.(b.ctx, i);
    if (v !== undefined) max = v;
  }
  return max;
}

/** Base energy regenerated, scaled by Energy Regen Rate and capped at max energy. Returns what was gained. */
export function gainEnergy(b: Battle, i: number, base: number, reason = ''): number {
  const u = b.st.units[i];
  const max = maxEnergyOf(b, i);
  if (base <= 0 || max <= 0 || !u.alive || hasSpecialMeter(b.defs[i])) return 0;
  let amount = base;
  const modules = b.mods[i];
  for (let k = 0; k < modules.length; k++) {
    const hook = modules[k].energyGain;
    if (hook) amount = hook(b.ctx, i, amount, reason);
  }
  if (amount <= 0) return 0;
  const scaled = amount * (1 + (stats(b, i).ERR ?? 0));
  const before = u.energy;
  u.energy = Math.min(max, u.energy + scaled);
  touch(b, i);
  const gained = u.energy - before;
  emit(b, { type: 'energyRestore', unit: i, attempted: scaled, gained, reason });
  if (gained <= 0) return 0;
  emit(b, { type: 'energy', unit: i, amount: gained, attempted: scaled, reason });
  push(b, 'energy', `${b.defs[i].name} 回能 +${gained.toFixed(2)}（${reason}）→ ${u.energy.toFixed(1)}/${max}`, {
    unit: i,
    data: { gained, reason, energy: u.energy, max },
  });
  return gained;
}

/** Drain up to `amount` ordinary Energy from unit `i` (special-meter units are unaffected). Returns amount drained. */
export function drainEnergy(b: Battle, i: number, amount: number, reason = ''): number {
  const u = b.st.units[i];
  const max = maxEnergyOf(b, i);
  if (!u || !u.alive || amount <= 0 || max <= 0 || hasSpecialMeter(b.defs[i])) return 0;
  const before = u.energy;
  u.energy = Math.max(0, u.energy - amount);
  const drained = before - u.energy;
  if (drained <= 0) return 0;
  touch(b, i);
  push(b, 'energy', `${b.defs[i].name} 能量 −${drained.toFixed(1)}${reason ? `（${reason}）` : ''}→ ${u.energy.toFixed(1)}/${max}`, {
    unit: i,
    data: { drained, reason, energy: u.energy, max },
  });
  return drained;
}

/**
 * Derive `UnitState.extraWeaknesses` as the union of manual claims and all active status-bound
 * `implantedElements`. Keeping both sources separate lets overlapping implants expire in any
 * order without dropping a weakness another source still maintains.
 */
export function syncImplantedWeaknesses(b: Battle, target: number): void {
  const enemy = b.defs[target]?.enemy;
  const u = b.st.units[target];
  if (!enemy || !u) return;
  const nextStatus: Element[] = [];
  for (const s of u.statuses) {
    if (!s.implantedElements?.length) continue;
    for (const el of s.implantedElements) {
      if (!enemy.weaknesses.includes(el) && !nextStatus.includes(el)) nextStatus.push(el);
    }
  }
  const combined: Element[] = [];
  for (const el of u.manualWeaknesses ?? []) {
    if (!enemy.weaknesses.includes(el) && !combined.includes(el)) combined.push(el);
  }
  for (const el of nextStatus) {
    if (!combined.includes(el)) combined.push(el);
  }
  u.statusImplantedWeaknesses = nextStatus;
  if (combined.length !== u.extraWeaknesses.length || combined.some((e, idx) => e !== u.extraWeaknesses[idx])) {
    u.extraWeaknesses = combined;
    touch(b, target);
  }
}

/** Remove a manual weakness; the weakness stays if an active status-bound implant still holds it. */
export function removeWeaknessImplant(b: Battle, target: number, element: Element): boolean {
  const u = b.st.units[target];
  if (!u?.manualWeaknesses?.includes(element)) return false;
  u.manualWeaknesses = u.manualWeaknesses.filter((el) => el !== element);
  syncImplantedWeaknesses(b, target);
  return true;
}

/** Current skill-point cap: the rule's base plus every live module's contribution (e.g. Sparkle's talent). */
export function spCap(b: Battle): number {
  let cap = b.rules.maxSp;
  for (let i = 0; i < b.defs.length; i++) {
    const mods = b.mods[i];
    for (let k = 0; k < mods.length; k++) {
      const extra = mods[k].maxSp?.(b.ctx, i);
      if (extra) cap += extra;
    }
  }
  return cap;
}

export function changeSp(b: Battle, delta: number, unit = -1): void {
  const before = b.st.sp;
  b.st.sp = Math.min(spCap(b), Math.max(0, b.st.sp + delta));
  if (b.st.sp === before) return;
  emit(b, { type: 'sp', delta: b.st.sp - before, unit: unit >= 0 ? unit : undefined });
  push(b, 'sp', `戰技點 ${delta > 0 ? '+' : ''}${b.st.sp - before} → ${b.st.sp}`, { data: { sp: b.st.sp } });
}

function remainingOf(spec: StatusSpec): number | undefined {
  return spec.turns === undefined ? undefined : spec.turns === 'turnEnd' ? 0 : spec.turns;
}

/** Attach a status. Re-applying the same id from the same source adds a stack (if stackable) and refreshes its duration. */
export function applyStatus(b: Battle, target: number, spec: StatusSpec, source = -1): StatusInstance {
  const u = b.st.units[target];
  // A module may declare immunity to a status category (e.g. control immunity during Concerto).
  const targetMods = b.mods[target];
  for (let k = 0; k < targetMods.length; k++) {
    if (targetMods[k].immune?.(b.ctx, target, spec)) {
      push(b, 'info', `${b.defs[target].name} 免疫「${spec.name ?? spec.id}」`, { target, data: { id: spec.id } });
      return toInstance({ ...spec, maxStacks: spec.maxStacks ?? 1 }, source, -1);
    }
  }
  // Bosses and other control-immune enemies cannot receive control statuses.
  if (spec.kind === 'control' && b.defs[target].enemy?.controlImmune) {
    push(b, 'info', `${b.defs[target].name} 免疫控制「${spec.name ?? spec.id}」`, { target, data: { id: spec.id } });
    return toInstance({ ...spec, maxStacks: spec.maxStacks ?? 1 }, source, -1);
  }
  let inst = u.statuses.find((s) => s.id === spec.id && (spec.unique ? true : s.source === source));
  if (inst) {
    const maxStacks = spec.maxStacks ?? 1;
    if (maxStacks > 1) inst.stacks = Math.min(maxStacks, inst.stacks + 1);
    if (spec.refresh !== false) inst.remaining = remainingOf(spec);
    inst.source = source;
    inst.manualTurns = spec.manualTurns === true ? true : undefined;
    inst.durationLabel = spec.durationLabel;
    inst.skipTick = spec.skipTick === true ? true : undefined;
    const locked = spec.uncleanseable === true || spec.dispelable === false;
    inst.uncleanseable = locked ? true : undefined;
    inst.dispelable = locked ? false : undefined;
    if (spec.implantedElements !== undefined) inst.implantedElements = spec.implantedElements.length ? [...spec.implantedElements] : undefined;
    if (spec.stats) inst.stats = { ...spec.stats };
    if (spec.dot) inst.dot = { ...spec.dot };
    if (spec.breakDamage !== undefined) inst.breakDamage = spec.breakDamage;
  } else {
    inst = toInstance({ ...spec, maxStacks: spec.maxStacks ?? 1 }, source, b.st.statusSeq++);
    u.statuses.push(inst);
  }
  // Applied while turn-end ticking runs: it must not expire on the very tick it was created for.
  if (b.st.ticking && inst.remaining !== undefined && inst.remaining > 0) inst.skipTick = true;
  if (spec.implantedElements?.length && b.defs[target]?.enemy) {
    const beforeSet = new Set<Element>([...b.defs[target].enemy!.weaknesses, ...u.extraWeaknesses]);
    syncImplantedWeaknesses(b, target);
    for (const el of spec.implantedElements) {
      if (!beforeSet.has(el)) emit(b, { type: 'weaknessImplant', target, source, element: el });
    }
  }
  touch(b, target);
  stats(b, target); // reconcile max HP now, so kits that read it right after see the new value
  emit(b, { type: 'statusApplied', target, source, id: spec.id, stacks: inst.stacks });
  const from = source >= 0 ? b.defs[source].name : '環境';
  push(b, 'status', `${from} → ${b.defs[target].name}：${inst.name}${inst.stacks > 1 ? ` ×${inst.stacks}` : ''}${inst.remaining !== undefined ? `（${inst.remaining === 0 ? '到回合結束' : `${inst.remaining} 回合`}）` : ''}`, {
    unit: source >= 0 ? source : undefined,
    target,
    data: { id: spec.id, kind: spec.kind, stacks: inst.stacks, remaining: inst.remaining ?? null },
  });
  return inst;
}

export function removeStatus(
  b: Battle,
  target: number,
  id: string,
  reason: 'expire' | 'cleanse' | 'dispel' | 'clear' | 'replace' = 'clear',
): boolean {
  const u = b.st.units[target];
  const removed: StatusInstance[] = [];
  const kept: StatusInstance[] = [];
  for (const s of u.statuses) {
    if (s.id === id) removed.push(s);
    else kept.push(s);
  }
  if (removed.length === 0) return false;
  u.statuses = kept;
  syncImplantedWeaknesses(b, target);
  touch(b, target);
  stats(b, target);
  for (const s of removed) {
    emit(b, { type: 'statusRemoved', target, source: s.source, id: s.id, kind: s.kind, reason, prevStacks: s.stacks });
  }
  return true;
}

/** Remove up to `count` cleanseable debuff/DoT/control statuses from `target` in LIFO order. */
export function cleanseStatuses(b: Battle, target: number, count = 1): number {
  const u = b.st.units[target];
  if (!u || !u.alive || count <= 0) return 0;
  const removed: StatusInstance[] = [];
  for (let k = u.statuses.length - 1; k >= 0 && removed.length < count; k--) {
    const s = u.statuses[k];
    if ((s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control') && isStatusDispelable(s)) {
      removed.push(s);
      u.statuses.splice(k, 1);
    }
  }
  if (removed.length === 0) return 0;
  syncImplantedWeaknesses(b, target);
  touch(b, target);
  stats(b, target);
  for (const s of removed) {
    push(b, 'info', `驅散 ${b.defs[target].name} 的「${s.name}」`, { target, data: { id: s.id, reason: 'cleanse' } });
    emit(b, { type: 'statusRemoved', target, source: s.source, id: s.id, kind: s.kind, reason: 'cleanse', prevStacks: s.stacks });
  }
  return removed.length;
}

/** Remove up to `count` dispelable buff statuses from `target` in LIFO order (e.g. Pela, Luocha, Luka, LC 21031). */
export function dispelBuffStatuses(b: Battle, target: number, count = 1): number {
  const u = b.st.units[target];
  if (!u || !u.alive || count <= 0) return 0;
  const removed: StatusInstance[] = [];
  for (let k = u.statuses.length - 1; k >= 0 && removed.length < count; k--) {
    const s = u.statuses[k];
    if (s.kind === 'buff' && isStatusDispelable(s)) {
      removed.push(s);
      u.statuses.splice(k, 1);
    }
  }
  if (removed.length === 0) return 0;
  syncImplantedWeaknesses(b, target);
  touch(b, target);
  stats(b, target);
  for (const s of removed) {
    push(b, 'info', `解除 ${b.defs[target].name} 的增益「${s.name}」`, { target, data: { id: s.id, reason: 'dispel' } });
    emit(b, { type: 'statusRemoved', target, source: s.source, id: s.id, kind: s.kind, reason: 'dispel', prevStacks: s.stacks });
  }
  return removed.length;
}

/** Healing = (Σ scaling × source stats + flat) × (1 + Outgoing Healing Boost + bonus + target's HEAL_RECEIVED), capped at max HP. */
export function heal(b: Battle, src: number, target: number, scaling: Scaling, flat = 0, bonus = 0): number {
  const u = b.st.units[target];
  if (!u.alive) return 0;
  const source = stats(b, src);
  const targetStats = stats(b, target);
  const before = u.hp;
  const healableHpCapRatio = u.statuses.reduce((cap, status) =>
    status.healableHpCapRatio === undefined || !Number.isFinite(status.healableHpCapRatio)
      ? cap
      : Math.min(cap, Math.max(0, Math.min(1, status.healableHpCapRatio))),
    1,
  );
  // Applying a cap never removes HP already above it; it only limits subsequent healing.
  const healableHpCap = Math.max(before, u.maxHp * healableHpCapRatio);
  u.hp = Math.min(u.maxHp, healableHpCap, u.hp + Math.max(0, (scaleStats(scaling, core(source)) + flat) * (1 + (source.OHB ?? 0) + bonus + (targetStats.HEAL_RECEIVED ?? 0))));
  touch(b, target);
  const healed = u.hp - before;
  if (healed <= 0) return 0;
  emit(b, { type: 'heal', source: src, target, amount: healed });
  push(b, 'heal', `${b.defs[src].name} 治療 ${b.defs[target].name} ${healed.toFixed(0)} HP`, { unit: src, target, data: { amount: healed } });
  return healed;
}

/**
 * Move the unit's next turn closer by `fraction` of its own action bar. Called on the unit
 * that is currently taking its turn, the advance applies to its next natural turn.
 */
export function advanceUnit(b: Battle, i: number, fraction: number): void {
  const u = b.st.units[i];
  if (!u.deployed || !u.alive || fraction <= 0 || cannotAct(b, i) || isOffField(b, i)) return;
  // The effect owner is the module or actor granting the advance (an ally's own passive may
  // trigger while somebody else is taking a turn); fall back to the acting unit.
  const source = b.trace.effectOwner >= 0 ? b.trace.effectOwner : b.trace.actor;
  if (source >= 0 && source < b.defs.length && source !== i) {
    const sourceMods = b.mods[source] ?? [];
    for (let k = 0; k < sourceMods.length; k++) {
      if (sourceMods[k].preventActionAdvance?.(b.ctx, source, i)) {
        push(b, 'info', `${b.defs[source].name} 無法使 ${b.defs[i].name} 獲得行動提前`, { unit: source, target: i, data: { blockedAdvance: true } });
        return;
      }
    }
  }
  if (i === b.st.current) {
    u.nextAdvance = Math.min(1, u.nextAdvance + fraction);
    return;
  }
  syncSpeed(b, i);
  if (u.spd <= 0) return;
  const deltaAv = (fraction * b.rules.cycleAv) / u.spd;
  if (u.resumeAv !== undefined) {
    // The unit is waiting for a pending immediate extra turn; advance its natural bar underneath it.
    u.resumeAv = Math.max(0, u.resumeAv - deltaAv);
    return;
  }
  const nextAv = Math.max(0, u.av - deltaAv);
  u.av = nextAv;
  if (u.extraNext && u.scheduledExtraAv !== undefined) u.scheduledExtraAv = nextAv;
}

/** Push the unit's next turn away by `fraction` of its own action bar. */
export function delayUnit(b: Battle, i: number, fraction: number): void {
  const u = b.st.units[i];
  if (!u.deployed || !u.alive || fraction <= 0 || isOffField(b, i)) return;
  // Delaying the unit whose turn is already starting pushes back its *next* action instead
  // (negative accumulated advance, applied when its action value resets at the end of the turn).
  if (i === b.st.current) {
    u.nextAdvance = Math.max(-1, u.nextAdvance - fraction);
    return;
  }
  syncSpeed(b, i);
  if (u.spd <= 0) return;
  const delayAv = (fraction * b.rules.cycleAv) / u.spd;
  if (u.resumeAv !== undefined) {
    // Delay the natural bar while an immediate extra turn is pending.
    u.resumeAv += delayAv;
    return;
  }
  u.av += delayAv;
  // Scheduled extra turns keep their own absolute AV marker; update it alongside the
  // visible action bar or endTurn() would restore the old scheduled value and erase this delay.
  if (u.extraNext && u.scheduledExtraAv !== undefined) u.scheduledExtraAv += delayAv;
}

/** Grant an extra turn: the unit acts right after the turn in progress, without moving anyone else. */
export function grantExtraTurn(b: Battle, i: number): void {
  const u = b.st.units[i];
  if (!u.alive || cannotAct(b, i) || isOffField(b, i)) return;
  if (i !== b.st.current) {
    // Preserve the natural action bar; the immediate extra turn must not erase accumulated progress.
    if (!u.extraNext && u.resumeAv === undefined && Number.isFinite(u.av)) u.resumeAv = u.av;
    u.av = 0;
  }
  u.extraNext = true;
  u.scheduledExtraAv = 0;
}

/** Schedule an extra turn at `av` action value (e.g. Khaslana's speed-spaced extra turns). */
export function scheduleExtraTurn(b: Battle, i: number, av: number): void {
  const u = b.st.units[i];
  if (!u.alive || cannotAct(b, i) || isOffField(b, i)) return;
  const clamped = Math.max(0, av);
  u.extraNext = true;
  u.scheduledExtraAv = clamped;
  u.resumeAv = undefined;
  if (i !== b.st.current) u.av = clamped;
}

function consumeShields(b: Battle, target: number, amount: number, logAbsorb: boolean): { incoming: number; absorbed: number } {
  const u = b.st.units[target];
  let incoming = amount;
  let absorbed = 0;
  let brokeAny = false;
  for (const st of u.statuses) {
    if (st.shield === undefined || st.shield <= 0) continue;
    const part = Math.min(st.shield, incoming);
    st.shield -= part;
    incoming -= part;
    absorbed += part;
    if (st.shield <= 1e-9) {
      st.shield = 0;
      brokeAny = true;
    }
    if (incoming <= 0) break;
  }
  if (brokeAny) {
    u.statuses = u.statuses.filter((s) => s.shield === undefined || s.shield > 1e-9);
    touch(b, target);
    stats(b, target);
  } else if (absorbed > 0) {
    touch(b, target);
  }
  if (absorbed > 0 && logAbsorb) {
    push(b, 'info', `護盾吸收 ${absorbed.toFixed(0)} 傷害（${b.defs[target].name}）`, { target, data: { absorbed } });
  }
  return { incoming, absorbed };
}

function tryPreventAllyDeath(b: Battle, target: number): boolean {
  if (b.defs[target].side !== 'ally') return false;
  const u = b.st.units[target];
  let prevented = false;
  for (let k = 0; k < b.mods.length && !prevented; k++) {
    if (b.defs[k].side !== 'ally' || !alive(b, k)) continue;
    const list = b.mods[k];
    for (let m = 0; m < list.length; m++) {
      if (list[m].preventDeath?.(b.ctx, k, target)) {
        prevented = true;
        break;
      }
    }
  }
  if (prevented) {
    if (u.hp < 1) u.hp = 1;
    touch(b, target);
  }
  return prevented;
}

function absorbLethalLoss(b: Battle, target: number, excess: number): number {
  if (excess <= 0 || b.defs[target].side !== 'ally') return excess;
  let rem = excess;
  for (let k = 0; k < b.mods.length && rem > 1e-9; k++) {
    if (k === target || b.defs[k].side !== 'ally' || !alive(b, k)) continue;
    const list = b.mods[k];
    for (let m = 0; m < list.length && rem > 1e-9; m++) {
      const hook = list[m].absorbExcessHpLoss;
      if (hook) rem = hook(b.ctx, k, target, rem);
    }
  }
  return rem;
}

export function dismissMemosprite(b: Battle, unitIdx: number): boolean {
  const def = b.defs[unitIdx];
  const u = b.st.units[unitIdx];
  if (!def?.memosprite || !u || (!u.alive && !u.deployed)) return false;
  u.hp = 0;
  u.alive = false;
  u.deployed = false;
  u.statuses = [];
  u.extraNext = false;
  u.resumeAv = undefined;
  u.nextAdvance = 0;
  u.thawing = false;
  u.av = Number.POSITIVE_INFINITY;
  touch(b, unitIdx);
  for (let k = 0; k < b.defs.length; k++) if (b.defs[k].side === 'ally') touch(b, k);
  push(b, 'info', `憶靈「${def.name}」消失`, { unit: unitIdx });
  emit(b, { type: 'memospriteDisappear', unit: unitIdx, master: def.master ?? -1 });
  return true;
}

export function summonMemosprite(b: Battle, unitIdx: number, opts?: { hpRatio?: number; noResetAv?: boolean }): boolean {
  const def = b.defs[unitIdx];
  const u = b.st.units[unitIdx];
  if (!def?.memosprite || !u) return false;
  if (def.master !== undefined && !alive(b, def.master)) return false;
  const wasAlive = u.deployed && u.alive;
  if (wasAlive) return false;
  const first = !u.summonedOnce;
  u.summonedOnce = true;
  u.deployed = true;
  u.spawned = true;
  u.alive = true;
  u.statuses = [];
  // Module state is left alone: memosprite kits prime the sprite's modules before calling this
  // (衣匠's base SPD is written into its module state just before the summon).
  u.extraNext = false;
  u.resumeAv = undefined;
  u.nextAdvance = 0;
  u.thawing = false;
  touch(b, unitIdx);
  const s = stats(b, unitIdx);
  u.maxHp = Math.max(1, s.HP ?? 1);
  const ratio = Math.min(1, Math.max(0.01, opts?.hpRatio ?? 1));
  u.hp = Math.max(1, u.maxHp * ratio);
  u.spd = s.SPD ?? 0;
  if (!opts?.noResetAv) {
    u.av = u.spd > 0 && !cannotAct(b, unitIdx) ? b.rules.cycleAv / u.spd : Number.POSITIVE_INFINITY;
  }
  for (let k = 0; k < b.defs.length; k++) if (b.defs[k].side === 'ally') touch(b, k);
  push(b, 'info', `召喚憶靈「${def.name}」（HP ${Math.round(u.hp)}/${Math.round(u.maxHp)}，SPD ${u.spd.toFixed(1)}）`, { unit: def.master, target: unitIdx });
  emit(b, { type: 'memospriteSummon', unit: unitIdx, master: def.master ?? -1, first });
  syncAll(b);
  return true;
}

export function summonEnemyUnit(
  b: Battle,
  unitIdx: number,
  source: number,
  opts?: { actionDelayAv?: number },
): boolean {
  const def = b.defs[unitIdx];
  const u = b.st.units[unitIdx];
  if (!def?.enemySummon || def.side !== 'enemy' || !u) return false;
  if (u.deployed && u.alive) return false;
  u.deployed = true;
  u.spawned = true;
  u.alive = true;
  u.statuses = [];
  u.mods = b.mods[unitIdx].map((m) => (m.createState ? m.createState() : null));
  u.extraNext = false;
  u.resumeAv = undefined;
  u.scheduledExtraAv = undefined;
  u.nextAdvance = 0;
  u.thawing = false;
  u.phase = 0;
  u.broken = false;
  u.toughness = def.enemy?.maxToughness ?? 0;
  touch(b, unitIdx);
  const panel = stats(b, unitIdx);
  u.maxHp = Math.max(1, panel.HP ?? 1);
  u.hp = u.maxHp;
  u.spd = Math.max(0, panel.SPD ?? 0);
  const naturalAv = u.spd > 0 ? b.rules.cycleAv / u.spd : Number.POSITIVE_INFINITY;
  u.av = Math.max(0, opts?.actionDelayAv ?? naturalAv);
  push(b, 'info', `${def.name} 受到召喚，進入戰場（HP ${Math.round(u.hp)}，SPD ${u.spd.toFixed(1)}）`, { unit: source, target: unitIdx });
  emit(b, { type: 'enemySummon', unit: unitIdx, source });
  syncAll(b);
  return true;
}

export function dismissEnemySummonUnit(b: Battle, unitIdx: number): boolean {
  const def = b.defs[unitIdx];
  const u = b.st.units[unitIdx];
  if (!def?.enemySummon || !u || !u.deployed) return false;
  u.alive = false;
  u.deployed = false;
  u.av = Number.POSITIVE_INFINITY;
  u.extraNext = false;
  u.resumeAv = undefined;
  u.scheduledExtraAv = undefined;
  touch(b, unitIdx);
  push(b, 'info', `${def.name} 行動序列已移除`, { unit: unitIdx });
  syncAll(b);
  return true;
}

/**
 * Dynamically spawn a new enemy unit mid-battle without requiring predeclared slot allocation.
 * Clone-safe: `cloneBattle` shares `b.defs` / `b.mods`, so they are replaced copy-on-write here.
 */
export function spawnDynamicEnemy(
  b: Battle,
  rawDef: UnitDef,
  opts?: { source?: number; actionDelayAv?: number; ignoreFieldCap?: boolean },
): number {
  if (rawDef.side !== 'enemy') return -1;
  const cap = b.rules.maxEnemiesOnField ?? 5;
  let onField = 0;
  let maxOrder = 0;
  for (let i = 0; i < b.defs.length; i++) {
    if (b.defs[i].order > maxOrder) maxOrder = b.defs[i].order;
    if (b.defs[i].side === 'enemy' && !b.defs[i].countdown && alive(b, i)) onField++;
  }
  if (!opts?.ignoreFieldCap && onField >= cap) return -1;

  for (let i = 0; i < b.defs.length; i++) {
    if (b.defs[i].side === 'enemy' && b.st.units[i].spawned && !b.st.units[i].alive) {
      b.st.units[i].deployed = false;
    }
  }

  const idx = b.defs.length;
  const def: UnitDef = {
    ...rawDef,
    order: rawDef.order > 0 ? rawDef.order : maxOrder + 1,
    wave: b.st.wave,
  };
  const mods = def.modules ? [def.kit, ...def.modules] : [def.kit];
  b.defs = [...b.defs, def];
  b.mods = [...b.mods, mods];
  b.st.units.push({
    hp: def.base.HP,
    maxHp: def.base.HP,
    energy: 0,
    av: 0,
    spd: 0,
    toughness: def.enemy?.maxToughness ?? 0,
    broken: false,
    extraWeaknesses: [],
    phase: 0,
    alive: true,
    deployed: true,
    spawned: true,
    summonedOnce: false,
    thawing: false,
    statuses: [],
    mods: mods.map((m) => (m.createState ? m.createState() : null)),
    version: 0,
    cache: undefined,
    extraNext: false,
    master: def.master,
    nextAdvance: 0,
    turns: 0,
    damageDealt: 0,
    nonTrueDamageDealt: 0,
  });
  touch(b, idx);
  const panel = stats(b, idx);
  const u = b.st.units[idx];
  u.maxHp = Math.max(1, panel.HP ?? 1);
  u.hp = u.maxHp;
  u.spd = Math.max(0, panel.SPD ?? 0);
  u.toughness = def.enemy?.maxToughness ?? 0;
  const naturalAv = u.spd > 0 ? b.rules.cycleAv / u.spd : Number.POSITIVE_INFINITY;
  u.av = Math.max(0, opts?.actionDelayAv ?? naturalAv);
  const source = opts?.source;
  push(b, 'info', `${def.name} 動態登場（HP ${Math.round(u.hp)}，SPD ${u.spd.toFixed(1)}）`, {
    unit: source !== undefined && source >= 0 ? source : undefined,
    target: idx,
  });
  if (source !== undefined && source >= 0) emit(b, { type: 'enemySummon', unit: idx, source });
  emit(b, { type: 'enemyEnter', unit: idx });
  syncAll(b);
  return idx;
}

export function consumeHp(b: Battle, target: number, amount: number, source = -1): number {
  const u = b.st.units[target];
  if (!u || !u.alive || amount <= 0) return 0;
  const maxDirect = Math.max(0, u.hp - 1);
  const direct = Math.min(maxDirect, amount);
  const excess = amount - direct;
  u.hp -= direct;
  if (excess > 1e-9) absorbLethalLoss(b, target, excess);
  if (direct > 0) {
    touch(b, target);
    emit(b, { type: 'hpLoss', unit: target, amount: direct, source, consumed: true });
  }
  return direct;
}

function damageUnit(b: Battle, target: number, amount: number, source: number, kind: DamageKind, element: Element, minimumHp = 0, trueDamage = false): boolean {
  const u = b.st.units[target];
  // Shields absorb damage before HP, consumed in status order; depleted shields expire immediately.
  let { incoming } = consumeShields(b, target, amount, true);
  if (incoming > u.hp - 1 && u.hp >= 1 && b.defs[target].side === 'ally') {
    const safePart = Math.max(0, u.hp - 1);
    const excess = incoming - safePart;
    const remExcess = absorbLethalLoss(b, target, excess);
    incoming = safePart + remExcess;
  }
  const hpAvailable = Math.max(0, u.hp - Math.max(0, minimumHp, minimumHpOf(b, target)));
  const dealt = Math.min(hpAvailable, incoming);
  u.hp -= dealt;
  touch(b, target);
  b.st.units[source].damageDealt += dealt;
  if (!trueDamage) b.st.units[source].nonTrueDamageDealt += dealt;
  emit(b, { type: 'damage', source, target, amount: dealt, kind, element });
  if (dealt > 0) emit(b, { type: 'hpLoss', unit: target, amount: dealt, source, consumed: false });
  // Being hit by an attack restores energy.
  if (b.defs[target].side === 'ally' && b.defs[source].side === 'enemy' && isAttack(kind)) gainEnergy(b, target, b.rules.hitEnergy, '受到攻擊');
  return resolveZeroHp(b, target, source);
}

/**
 * A unit's HP has reached zero: a multi-phase boss moves to its next bar, a memosprite is dismissed,
 * death-prevention hooks fire, and otherwise the unit is defeated. Returns true once it is out.
 * `source` is the unit that dealt the finishing blow, or -1 for the stage itself (no kill Energy).
 */
function resolveZeroHp(b: Battle, target: number, source: number): boolean {
  const u = b.st.units[target];
  if (u.hp > 1e-9) return false;
  const enemy = b.defs[target].enemy;
  const phases = enemy?.phases;
  if (phases && phases.length > 1 && u.phase < phases.length - 1) {
    // Phase transition: new HP bar, debuffs cleared, toughness refilled, and the boss acts immediately.
    const cleared = u.statuses;
    u.phase += 1;
    u.hp = phases[u.phase];
    u.maxHp = phases[u.phase];
    u.statuses = [];
    syncImplantedWeaknesses(b, target);
    u.broken = false;
    u.toughness = enemy!.maxToughness;
    u.extraToughness = u.extraToughnessMax ?? 0;
    touch(b, target);
    for (const s of cleared) {
      emit(b, { type: 'statusRemoved', target, source: s.source, id: s.id, kind: s.kind, reason: 'clear', prevStacks: s.stacks });
    }
    emit(b, { type: 'phaseChange', unit: target, phase: u.phase });
    push(b, 'info', `${b.defs[target].name} 進入第 ${u.phase + 1} 階段（共 ${phases.length} 階段）：清除狀態、重置韌性、立即行動`, {
      unit: source >= 0 ? source : undefined,
      target,
      data: { phase: u.phase + 1, phases: phases.length, hp: phases[u.phase] },
    });
    // Phase transition grants an immediate normal turn (100% action advance), not an extra turn
    // that would preserve pre-transition `resumeAv` and cause a back-to-back double action.
    u.thawing = false;
    u.extraNext = false;
    u.resumeAv = undefined;
    u.scheduledExtraAv = undefined;
    u.nextAdvance = 0;
    if (target !== b.st.current && !cannotAct(b, target) && !isOffField(b, target)) {
      u.av = 0;
    } else if (target === b.st.current && b.trace.inTurnAction) {
      u.nextAdvance = 1;
    }
    return false;
  }
  if (b.defs[target].memosprite) {
    dismissMemosprite(b, target);
    return true;
  }
  if (tryPreventAllyDeath(b, target)) return false;
  if (u.hp > 1e-9) return false;
  u.hp = 0;
  u.alive = false;
  u.statuses = [];
  u.extraNext = false;
  u.resumeAv = undefined;
  u.thawing = false;
  push(b, 'death', `${b.defs[target].name} 倒下`, { unit: source >= 0 ? source : undefined, target });
  emit(b, { type: 'unitDown', unit: target, source });
  // Dismiss any active memosprites owned by a fallen master.
  if (b.defs[target].side === 'ally' && !b.defs[target].summon) {
    for (let k = 0; k < b.defs.length; k++) {
      const m = b.st.units[k].master !== undefined ? b.st.units[k].master : b.defs[k].master;
      if (b.defs[k].memosprite && m === target && b.st.units[k].alive) {
        dismissMemosprite(b, k);
      }
    }
  }
  if (source >= 0 && b.defs[source].side !== b.defs[target].side) gainEnergy(b, source, b.rules.killEnergy, '擊敗敵人');
  if (b.defs[target].side === 'enemy') b.refillWave?.();
  return true;
}

/** Options of `environmentDamage`. */
export interface EnvironmentDamageOptions {
  /** Damage category for listeners (default `additional`). */
  kind?: DamageKind;
  /** Log name of the effect (default 環境傷害). */
  name?: string;
}

/**
 * True damage dealt by the stage itself (記憶紊流, 爆裂, …): the amount goes straight to HP, bypassing
 * shields and every damage zone, and no unit is credited with it. A defeat it causes resolves like
 * any other (`unitDown` carries `source: -1`, so nobody gains kill Energy). Returns the HP removed.
 */
export function environmentDamage(b: Battle, target: number, amount: number, opts: EnvironmentDamageOptions = {}): number {
  const floor = alive(b, target) ? Math.max(0, minimumHpOf(b, target)) : 0;
  const hpAvailable = alive(b, target) ? Math.max(0, b.st.units[target].hp - floor) : 0;
  const dealt = alive(b, target) ? Math.max(0, Math.min(hpAvailable, amount)) : 0;
  const kind = opts.kind ?? 'additional';
  const name = opts.name ?? '環境傷害';
  if (dealt > 0) {
    const u = b.st.units[target];
    u.hp -= dealt;
    touch(b, target);
    push(b, 'hit', `${name} → ${b.defs[target].name}：${dealt.toFixed(0)}（環境真實傷害）`, {
      target,
      data: { kind, environment: true, damage: dealt, hp: u.hp },
    });
    emit(b, { type: 'hpLoss', unit: target, amount: dealt, source: -1, consumed: false });
  }
  emit(b, { type: 'environmentDamage', target, amount: dealt, kind, name });
  if (dealt > 0) resolveZeroHp(b, target, -1);
  return dealt;
}

/**
 * Apply damage redirected from another ally (e.g. Fu Xuan's 窮觀陣) to `owner`: the owner's own
 * damage reduction and shields apply, then HP. Honors death-prevention hooks before defeating `owner`.
 */
function redirectedDamage(b: Battle, owner: number, amount: number, source: number, kind: DamageKind, element: Element): void {
  const u = b.st.units[owner];
  if (!u.alive || amount <= 0) return;
  const reduction = Math.min(1, Math.max(0, stats(b, owner).DMG_REDUCTION ?? 0));
  const { incoming, absorbed } = consumeShields(b, owner, amount * (1 - reduction), false);
  const dealt = Math.min(u.hp, incoming);
  u.hp -= dealt;
  touch(b, owner);
  b.st.units[source].damageDealt += dealt;
  b.st.units[source].nonTrueDamageDealt += dealt;
  emit(b, { type: 'damage', source, target: owner, amount: dealt, kind, element });
  push(b, 'info', `${b.defs[owner].name} 分攤傷害 ${dealt.toFixed(0)}${absorbed > 0 ? `（護盾吸收 ${absorbed.toFixed(0)}）` : ''}`, {
    unit: source,
    target: owner,
    data: { shared: dealt, absorbed },
  });
  if (u.hp <= 1e-9 && tryPreventAllyDeath(b, owner)) return;
  if (u.hp <= 1e-9) {
    u.hp = 0;
    u.alive = false;
    u.statuses = [];
    u.extraNext = false;
    u.thawing = false;
    push(b, 'death', `${b.defs[owner].name} 倒下`, { unit: source, target: owner });
    emit(b, { type: 'unitDown', unit: owner, source });
    if (b.defs[source].side !== b.defs[owner].side) gainEnergy(b, source, b.rules.killEnergy, '擊敗敵人');
  }
}

/** The break damage of a hit by `source` on an enemy with `maxToughness`, before Break Effect. */
function breakDamageBase(b: Battle, source: number, element: Element, maxToughness: number): number {
  return b.rules.breakBase(b.defs[source].level) * (b.rules.breakElementScaling[element] ?? 1) * (0.5 + maxToughness / 120);
}

function applyBreakEffect(b: Battle, target: number, source: number, element: Element): void {
  const effect = b.rules.breakEffects[element];
  const enemy = b.defs[target].enemy;
  if (!effect || !enemy) return;
  const levelBase = b.rules.breakBase(b.defs[source].level);
  const toughFactor = 0.5 + enemy.maxToughness / 120;
  const be = stats(b, source).BE ?? 0;
  const isEliteOrBoss = enemy.rank === 'elite' || enemy.rank === 'boss';

  if (effect.extraDelay) {
    const delay = effect.delayScaleWithBe ? effect.extraDelay * (1 + be) : effect.extraDelay;
    delayUnit(b, target, delay);
  }
  if (effect.spdDebuff && effect.control !== 'imprison') {
    applyStatus(b, target, { id: `break:${element}:slow`, name: `${b.defs[source].name}的${element}擊破`, kind: 'debuff', stats: { SPD_P: -effect.spdDebuff }, turns: effect.spdTurns ?? 2 }, source);
  }
  if (effect.control && !(effect.control === 'entangle' && effect.entangleMul) && !enemy.controlImmune) {
    const breakDamage = effect.freezeBreakMul !== undefined ? levelBase * effect.freezeBreakMul : undefined;
    const statsMod = effect.control === 'imprison' && effect.spdDebuff ? { SPD_P: -effect.spdDebuff } : undefined;
    applyStatus(
      b,
      target,
      {
        id: `break:${element}:control`,
        name: `${element}擊破`,
        kind: 'control',
        control: effect.control,
        turns: effect.controlTurns ?? 1,
        stats: statsMod,
        breakDamage,
      },
      source,
    );
  }
  if (effect.entangleMul && !enemy.controlImmune) {
    applyStatus(
      b,
      target,
      {
        id: 'break:Quantum:entangle',
        name: '糾纏',
        kind: 'control',
        control: 'entangle',
        turns: effect.entangleTurns ?? 1,
        maxStacks: effect.entangleMaxStacks ?? 5,
        breakDamage: levelBase * effect.entangleMul * toughFactor,
      },
      source,
    );
  }
  if (effect.bleedHpRatioNormal !== undefined && effect.bleedHpRatioElite !== undefined) {
    const hpRatio = isEliteOrBoss ? effect.bleedHpRatioElite : effect.bleedHpRatioNormal;
    const cap = (effect.bleedToughnessCapMul ?? 2) * levelBase * toughFactor;
    applyStatus(
      b,
      target,
      {
        id: `break:${element}:dot`,
        name: '裂傷（擊破）',
        kind: 'dot',
        turns: effect.dotTurns ?? 2,
        dot: { element, name: '裂傷（擊破）', isBreakDot: true, targetMaxHpRatio: hpRatio, breakCap: cap },
      },
      source,
    );
  } else if (effect.dotTurns && effect.levelDotMul) {
    const addStacks = effect.eliteStacks && isEliteOrBoss ? effect.eliteStacks : 1;
    for (let s = 0; s < addStacks; s++) {
      applyStatus(
        b,
        target,
        {
          id: `break:${element}:dot`,
          name: `${element}擊破持續傷害`,
          kind: 'dot',
          turns: effect.dotTurns,
          maxStacks: effect.dotMaxStacks ?? 1,
          dot: { element, name: `${element}擊破持續傷害`, isBreakDot: true, breakAmount: levelBase * effect.levelDotMul },
        },
        source,
      );
    }
  } else if (effect.dotTurns && effect.dotMul) {
    applyStatus(
      b,
      target,
      {
        id: `break:${element}:dot`,
        name: `${element}擊破持續傷害`,
        kind: 'dot',
        turns: effect.dotTurns,
        maxStacks: effect.dotMaxStacks ?? 1,
        dot: { element, name: `${element}擊破持續傷害`, isBreakDot: true, breakAmount: breakDamageBase(b, source, element, enemy.maxToughness) * effect.dotMul },
      },
      source,
    );
  }
}

function breakTarget(b: Battle, target: number, source: number, element: Element): boolean {
  const u = b.st.units[target];
  const enemy = b.defs[target].enemy!;
  u.broken = true;
  u.toughness = 0;
  // Breaking delays the enemy by a quarter of its action bar.
  delayUnit(b, target, b.rules.breakDelay);
  emit(b, { type: 'break', target, source, element });
  push(b, 'break', `${b.defs[source].name} 以${element}擊破 ${b.defs[target].name}，行動延後`, { unit: source, target });
  applyBreakEffect(b, target, source, element);
  // Break damage: level base × element × toughness factor × (1 + Break Effect). No crit, no DMG boost zones.
  const base = breakDamageBase(b, source, element, enemy.maxToughness) * (1 + (stats(b, source).BE ?? 0));
  hit(b, source, target, { kind: 'break', element, baseOverride: base, boost: 'none', name: '擊破傷害' });
  return true;
}

/** The extra toughness pool ran out: the enemy takes Break DMG again and "on break" effects trigger once more (no extra delay, no repeated break effect). */
function repeatBreak(b: Battle, target: number, source: number, element: Element): void {
  const enemy = b.defs[target].enemy!;
  emit(b, { type: 'break', target, source, element, again: true });
  push(b, 'break', `${b.defs[source].name} 削空 ${b.defs[target].name} 的額外韌性，再次造成擊破傷害`, { unit: source, target });
  const base = breakDamageBase(b, source, element, enemy.maxToughness) * (1 + (stats(b, source).BE ?? 0));
  hit(b, source, target, { kind: 'break', element, baseOverride: base, boost: 'none', name: '額外韌性擊破傷害' });
}

/**
 * Fraction of raw toughness damage that reaches the (not weak) enemy `target`: 1 when the target is
 * weak to `element` or the attack ignores Weakness; otherwise the largest of the hit's own factor,
 * the best team-wide offer (`Module.teamNonWeakToughness`) and the rule default.
 */
function weaknessFactor(b: Battle, src: number, target: number, element: Element, ignoreWeakness: boolean, factorOverride?: number): number {
  const u = b.st.units[target];
  const enemy = b.defs[target].enemy;
  if (!enemy) return 0;
  let weak = enemy.weaknesses.includes(element) || u.extraWeaknesses.includes(element);
  if (!weak) {
    const mods = b.mods[src];
    for (let k = 0; k < mods.length && !weak; k++) {
      if (mods[k].toughnessWeakness?.(b.ctx, src, target, element)) weak = true;
    }
  }
  if (weak || ignoreWeakness) return 1;
  let factor = factorOverride ?? b.rules.nonWeaknessToughnessFactor;
  for (let a = 0; a < b.defs.length; a++) {
    if (b.defs[a].side !== b.defs[src].side || !alive(b, a)) continue;
    const mods = b.mods[a];
    for (let k = 0; k < mods.length; k++) {
      const f = mods[k].teamNonWeakToughness?.(b.ctx, a, src, target, element);
      if (f !== undefined && f > factor) factor = f;
    }
  }
  return factor;
}

/** Toughness removed (or, against a broken enemy, notionally dealt) by `amount` of raw toughness damage at weakness `factor`. */
function effectiveToughness(b: Battle, src: number, amount: number, factor: number): number {
  return amount * (1 + (stats(b, src).BREAK_EFF ?? 0)) * factor;
}

/** Subtract already-effective toughness `eff` from the enemy; handles the extra pool while broken. Returns true if it broke the target. */
function applyToughness(b: Battle, src: number, target: number, element: Element, eff: number): boolean {
  const u = b.st.units[target];
  if (eff <= 0) return false;
  // A locked enemy (stage mechanic) ignores every point of Toughness damage.
  const targetMods = b.mods[target];
  for (let k = 0; k < targetMods.length; k++) {
    if (targetMods[k].toughnessImmune?.(b.ctx, target)) return false;
  }
  if (u.broken) {
    // Extra toughness (e.g. Fugue's 雲火昭) is chipped while broken; depleting it deals Break DMG again.
    if ((u.extraToughness ?? 0) > 0) {
      u.extraToughness = Math.max(0, u.extraToughness! - eff);
      if (u.extraToughness <= 1e-9) {
        u.extraToughness = 0;
        repeatBreak(b, target, src, element);
      }
    }
    return false;
  }
  u.toughness -= eff;
  if (u.toughness > 1e-9) return false;
  return breakTarget(b, target, src, element);
}

/** Toughness damage without a damage instance. Returns true if it broke the target. */
export function toughnessDamage(b: Battle, src: number, target: number, amount: number, element: Element, ignoreWeakness = false, factorOverride?: number): boolean {
  const u = b.st.units[target];
  if (!b.defs[target].enemy || !u.alive || amount <= 0) return false;
  return applyToughness(b, src, target, element, effectiveToughness(b, src, amount, weaknessFactor(b, src, target, element, ignoreWeakness, factorOverride)));
}

/** `toughnessDamage`, also recording the effective toughness on the current attack's log (super-break conversion reads it). */
function toughnessAndRecord(b: Battle, src: number, target: number, amount: number, element: Element, ignoreWeakness: boolean, factorOverride?: number): { broke: boolean; eff: number } {
  const u = b.st.units[target];
  if (!b.defs[target].enemy || !u.alive || amount <= 0) return { broke: false, eff: 0 };
  const eff = effectiveToughness(b, src, amount, weaknessFactor(b, src, target, element, ignoreWeakness, factorOverride));
  if (eff <= 0) return { broke: false, eff: 0 };
  b.trace.toughLog.push({ src, target, amount: eff });
  return { broke: applyToughness(b, src, target, element, eff), eff };
}

/**
 * Summarize (and remove from the log) the effective toughness recorded since index `mark`, keyed by
 * target: entries dealt by `src` or its summons, or every remaining entry when `all` is set (ability frames).
 */
export function takeToughness(b: Battle, mark: number, src: number, all = false): Record<string, number> | undefined {
  const log = b.trace.toughLog;
  if (log.length <= mark) return undefined;
  const out: Record<string, number> = {};
  for (let k = log.length - 1; k >= mark; k--) {
    const entry = log[k];
    const entryMaster = b.st.units[entry.src]?.master !== undefined ? b.st.units[entry.src].master : b.defs[entry.src]?.master;
    if (!all && entry.src !== src && entryMaster !== src) continue;
    out[entry.target] = (out[entry.target] ?? 0) + entry.amount;
    log.splice(k, 1);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Damage instances from `src` to `target`. No attack events: use `attack` for abilities. */
export function hit(b: Battle, src: number, target: number, spec: HitSpec): HitResult[] {
  const results: HitResult[] = [];
  const count = spec.hits ?? 1;
  const roll = b.options.critMode === 'roll' ? () => nextRandom(b.st.rng) : undefined;
  const isBreakLike = spec.kind === 'break' || spec.kind === 'superBreak';
  const isElation = spec.kind === 'elation';
  const canCrit = spec.canCrit ?? (spec.kind !== 'dot' && !isBreakLike);
  for (let n = 0; n < count; n++) {
    if (!alive(b, src) || !alive(b, target)) break;
    emit(b, { type: 'beforeHit', source: src, target, kind: spec.kind });

    const sourceStats = stats(b, src);
    const targetStats = stats(b, target);
    const mods: HitMods = { dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 };
    // Standard attacks and additional damage use all-type + elemental DMG boost; break, super-break, and elation damage use neither.
    const boost = spec.boost ?? (isBreakLike || isElation ? 'none' : 'all');
    if (boost !== 'none') {
      mods.dmgBoost += sourceStats.DMG_P ?? 0;
      if (boost === 'all') mods.dmgBoost += sourceStats[ELEMENTAL_DMG[spec.element]] ?? 0;
    }
    // DoT modifiers: applier's DoT boost is in DMG Boost (non-break DoTs only); target's DoT vulnerability is in Vulnerability.
    if (spec.kind === 'dot') {
      if (boost !== 'none') mods.dmgBoost += sourceStats.DOT_BOOST ?? 0;
      mods.vuln += targetStats.DOT_VULN ?? 0;
    }
    if (spec.kind === 'basic') mods.vuln += targetStats.BASIC_VULN ?? 0;
    if (spec.kind === 'skill' || spec.tags?.includes('skill')) mods.vuln += targetStats.SKILL_VULN ?? 0;
    if (isElation) mods.vuln += targetStats.ELATION_VULN ?? 0;
    // Follow-up attack vulnerability (e.g. Topaz's 負債證明, Moze's 獵物) belongs to the Vulnerability zone.
    if (spec.kind === 'fua' || spec.tags?.includes('fua')) mods.vuln += targetStats.FUA_VULN ?? 0;
    // Memosprite Skill DMG boost & target Memosprite vulnerability.
    if (spec.tags?.includes('memosprite') || (b.defs[src].memosprite && isAttack(spec.kind))) {
      if (boost !== 'none') mods.dmgBoost += sourceStats.MEMOSPRITE_DMG_P ?? 0;
      mods.vuln += targetStats.MEMOSPRITE_VULN ?? 0;
    }
    // Counterattack DMG boost & target Counter vulnerability.
    if (spec.tags?.includes('counter')) {
      if (boost !== 'none') mods.dmgBoost += sourceStats.COUNTER_DMG_P ?? 0;
      mods.vuln += targetStats.COUNTER_VULN ?? 0;
    }
    if (canCrit) {
      if (spec.critOverride) {
        mods.critRate = spec.critRate ?? 0;
        mods.critDmg = spec.critDmg ?? 0;
      } else {
        mods.critRate = (sourceStats.CR ?? 0) + (sourceStats.CR_BOOST ?? 0) + (spec.critRate ?? 0);
        mods.critDmg = (sourceStats.CD ?? 0) + (sourceStats.CD_BOOST ?? 0) + (targetStats.CD_TAKEN ?? 0) + (spec.critDmg ?? 0);
      }
      if (spec.forcedCrit !== undefined) mods.forcedCrit = spec.forcedCrit;
    }
    mods.defIgnore = (sourceStats.DEF_PEN ?? 0) + (spec.defIgnore ?? 0);
    // Resistance shred carried by the target (a debuff such as "Ice RES −12%") stacks with the attacker's RES PEN.
    mods.resPen = (sourceStats.RES_PEN ?? 0) + (sourceStats[ELEMENTAL_RES_PEN[spec.element]] ?? 0) + (spec.resPen ?? 0) + (targetStats.RES_PEN ?? 0) + (targetStats[ELEMENTAL_RES_PEN[spec.element]] ?? 0);
    mods.finalDmg = (sourceStats.FINAL_DMG ?? 0) + (spec.finalDmg ?? 0);
    mods.vuln += spec.vuln ?? 0;
    if (spec.kind === 'ult' || spec.tags?.includes('ult')) mods.vuln += targetStats.ULT_VULN ?? 0;
    if (isBreakLike) mods.vuln += targetStats.BREAK_VULN ?? 0;
    mods.dmgBoost += spec.dmgBoost ?? 0;

    const sourceModules = b.mods[src];
    for (let k = 0; k < sourceModules.length; k++) sourceModules[k].modifyHit?.(b.ctx, src, mods, target, spec);
    const masterIdx = b.defs[src].master;
    if (b.defs[src].memosprite && masterIdx !== undefined && alive(b, masterIdx)) {
      const masterModules = b.mods[masterIdx];
      for (let k = 0; k < masterModules.length; k++) masterModules[k].modifyMemospriteHit?.(b.ctx, masterIdx, src, mods, target, spec);
    }
    if (boost === 'none') mods.dmgBoost = 0;
    if (!canCrit) {
      mods.critRate = 0;
      mods.critDmg = 0;
      mods.forcedCrit = undefined;
    }
    const enemy = b.defs[target].enemy;
    let totalDmgReduction = combineReduction(targetStats.DMG_REDUCTION ?? 0, enemy?.dmgReduction ?? 0);
    const targetModules = b.mods[target];
    for (let k = 0; k < targetModules.length; k++) {
      const beforeDr = mods.dmgReduction ?? 0;
      targetModules[k].modifyIncoming?.(b.ctx, target, mods, src, spec);
      const deltaDr = (mods.dmgReduction ?? 0) - beforeDr;
      if (deltaDr > 0) totalDmgReduction = combineReduction(totalDmgReduction, deltaDr);
    }

    const scalingStats = spec.scalingUnit !== undefined ? stats(b, spec.scalingUnit) : sourceStats;
    let base: number;
    if (spec.baseOverride !== undefined) {
      base = spec.baseOverride;
    } else if (isElation && spec.elationScaling !== undefined) {
      // Official 4.x Elation DMG: elationBase(level) × elationScaling × (1 + Elation) × (1 + Merrymake) × (1 + 5P / (P + 240)).
      const elationBase = b.rules.elationBase ? b.rules.elationBase(b.defs[src].level) : 2 * b.rules.breakBase(b.defs[src].level);
      const elationVal = Math.max(sourceStats.ELATION ?? 0, spec.minElation ?? 0);
      const merrymakeVal = sourceStats.MERRYMAKE ?? 0;
      const pl = Math.max(0, spec.punchlines ?? 0);
      const plMulti = 1 + (5 * pl) / (pl + 240);
      base = elationBase * spec.elationScaling * (1 + elationVal) * (1 + merrymakeVal) * plMulti + (spec.flat ?? 0);
    } else {
      base = scaleStats(spec.scaling, core(scalingStats)) + (spec.flat ?? 0);
    }
    if (isBreakLike && (sourceStats.BREAK_DMG_BOOST ?? 0) !== 0) {
      base *= 1 + (sourceStats.BREAK_DMG_BOOST ?? 0);
    }
    if (mods.baseMult !== undefined) base *= mods.baseMult;
    // True damage deals the base value directly, bypassing every damage zone.
    const bd: Breakdown = spec.trueDamage
      ? { base, critRate: 0, critDmg: 0, crit: false, critMulti: 1, dmgBoost: 0, def: 0, defMulti: 1, res: 0, resPen: 0, resMulti: 1, vuln: 0, dmgReduction: 0, weaken: 0, universal: 1, finalDmg: 0, damage: Math.max(0, base) }
      : computeDamage({
          base,
          critRate: mods.critRate,
          critDmg: mods.critDmg,
          forcedCrit: mods.forcedCrit,
          dmgBoost: mods.dmgBoost,
          def: targetStats.DEF ?? 0,
          defIgnore: mods.defIgnore,
          attackerLevel: b.defs[src].level,
          res: enemy?.res?.[spec.element] ?? 0,
          resPen: mods.resPen,
          vuln: (targetStats.VULN ?? 0) + (targetStats[ELEMENTAL_VULN[spec.element]] ?? 0) + mods.vuln + (b.st.current === target ? (targetStats.TURN_VULN ?? 0) : 0),
          dmgReduction: totalDmgReduction,
          weaken: sourceStats.WEAKEN ?? 0,
          universal: spec.kind === 'break' ? b.rules.breakHitUniversal : enemy && !b.st.units[target].broken ? NOT_BROKEN_MULTIPLIER : 1,
          finalDmg: mods.finalDmg,
          roll,
        });

    if (b.trace.actor >= 0 && enemy && !b.trace.enemiesHit.includes(target)) b.trace.enemiesHit.push(target);
    // Damage sharing (e.g. Fu Xuan's 窮觀陣): part of the damage aimed at an ally is redirected to another ally.
    if (bd.damage > 0 && b.defs[target].side === 'ally') {
      const shares: { owner: number; amount: number }[] = [];
      let totalShare = 0;
      for (let k = 0; k < b.mods.length && totalShare < 1; k++) {
        if (k === target || b.defs[k].side !== 'ally' || !alive(b, k)) continue;
        const list = b.mods[k];
        for (let m = 0; m < list.length; m++) {
          const hook = list[m].sharedDamage;
          if (!hook) continue;
          const f = hook(b.ctx, k, target, bd.damage, spec);
          if (f > 0) {
            const take = Math.min(1 - totalShare, f);
            totalShare += take;
            shares.push({ owner: k, amount: bd.damage * take });
          }
        }
      }
      if (totalShare > 0) {
        bd.damage *= 1 - totalShare;
        for (const sh of shares) redirectedDamage(b, sh.owner, sh.amount, src, spec.kind, spec.element);
      }
    }
    const phaseBefore = b.st.units[target].phase;
    const killed = damageUnit(b, target, bd.damage, src, spec.kind, spec.element, mods.minHp ?? 0, Boolean(spec.trueDamage));
    const toughness = spec.toughness && b.st.units[target].phase === phaseBefore ? toughnessAndRecord(b, src, target, spec.toughness, spec.element, !!spec.ignoreWeakness, spec.toughnessFactor) : { broke: false, eff: 0 };
    const { broke } = toughness;
    const result: HitResult = { source: src, target, kind: spec.kind, element: spec.element, damage: bd.damage, crit: bd.crit, killed, broke, breakdown: bd, ...(toughness.eff > 0 ? { toughness: toughness.eff } : {}) };
    results.push(result);
    push(b, 'hit', `${spec.name ?? spec.kind} → ${b.defs[target].name}：${bd.damage.toFixed(0)}${bd.crit ? '（暴擊）' : ''}`, {
      unit: src,
      target,
      data: { kind: spec.kind, element: spec.element, name: spec.name ?? null, crit: bd.crit, killed, broke, toughness: spec.toughness ?? 0, ...breakdownLog(bd) },
    });
    emit(b, { type: 'afterHit', source: src, target, kind: spec.kind, damage: bd.damage, crit: bd.crit });
  }
  return results;
}

/** Stack Quantum Entanglement by +1 (up to cap) on any hit target after an attack action finishes. */
export function onAttackCompleted(b: Battle, src: number, targets: number[]): void {
  for (const t of targets) {
    if (!alive(b, t) || b.defs[t].side === b.defs[src].side) continue;
    const ent = b.st.units[t].statuses.find((s) => s.control === 'entangle');
    if (ent && ent.stacks < ent.maxStacks) {
      ent.stacks += 1;
      touch(b, t);
    }
  }
}

/** An attack on one or more targets: emits before/after-attack events around its damage instances. */
export function attack(b: Battle, src: number, targets: number | number[], specs: HitSpec | HitSpec[], kind: DamageKind, name?: string): HitResult[] {
  const list = (Array.isArray(targets) ? targets : [targets]).filter((t) => alive(b, t));
  if (!list.length) return [];
  const attackKind = kind as 'basic' | 'skill' | 'ult' | 'fua' | 'technique' | 'elation';
  const mark = b.trace.toughLog.length;
  const frame = b.trace.coalesce;
  const coalesced = frame !== null && !b.trace.inEmit && (src === frame.actor || b.defs[frame.actor]?.master === src);
  if (coalesced) {
    frame.attacker = src;
    if (!frame.kind) frame.kind = attackKind;
    const fresh = list.filter((t) => !frame.beforeTargets.includes(t));
    if (fresh.length) {
      frame.beforeTargets.push(...fresh);
      emit(b, { type: 'beforeAttack', unit: src, targets: fresh, kind });
    }
  } else {
    emit(b, { type: 'beforeAttack', unit: src, targets: list, kind });
  }
  const results: HitResult[] = [];
  for (const raw of Array.isArray(specs) ? specs : [specs]) {
    const spec: HitSpec = { ...raw, name: raw.name ?? name };
    for (const t of list) results.push(...hit(b, src, t, spec));
  }
  if (coalesced) {
    for (const t of list) if (!frame.afterTargets.includes(t)) frame.afterTargets.push(t);
  } else {
    onAttackCompleted(b, src, list);
    const toughness = takeToughness(b, mark, src);
    emit(b, toughness ? { type: 'afterAttack', unit: src, kind: attackKind, targets: list, toughness } : { type: 'afterAttack', unit: src, kind: attackKind, targets: list });
  }
  return results;
}

/** One break-control damage tick on `owner` at the start of its turn (Ice Freeze, Quantum Entanglement). */
export function tickBreakControl(b: Battle, owner: number, status: StatusInstance): HitResult[] {
  if (!status.breakDamage || status.source < 0 || !alive(b, owner)) return [];
  const sourceStats = stats(b, status.source);
  const element: Element = status.control === 'entangle' ? 'Quantum' : 'Ice';
  const base = status.breakDamage * status.stacks * (1 + (sourceStats.BE ?? 0));
  return hit(b, status.source, owner, { kind: 'break', element, baseOverride: base, boost: 'none', name: `${status.name}·附加傷害` });
}

/** One damage-over-time tick on `owner` at the start of its turn. */
export function tickDot(b: Battle, owner: number, status: StatusInstance): HitResult[] {
  const dot = status.dot;
  const source = status.source;
  if (!dot || source < 0 || !alive(b, owner)) return [];
  const sourceStats = stats(b, source);
  if (dot.isBreakDot) {
    let base = dot.targetMaxHpRatio !== undefined ? b.st.units[owner].maxHp * dot.targetMaxHpRatio : (dot.breakAmount ?? 0);
    if (dot.breakCap !== undefined) base = Math.min(base, dot.breakCap);
    base *= 1 + (sourceStats.BE ?? 0);
    return hit(b, source, owner, { kind: 'dot', element: dot.element, baseOverride: base * status.stacks, boost: 'none', name: dot.name ?? status.name });
  }
  let base = dot.targetMaxHpRatio !== undefined
    ? b.st.units[owner].maxHp * dot.targetMaxHpRatio
    : scaleStats(dot.scaling, core(sourceStats)) + (dot.flat ?? 0);
  if (dot.atkCapRatio !== undefined) base = Math.min(base, (sourceStats.ATK ?? 0) * dot.atkCapRatio);
  if (dot.breakAmount) base += dot.breakAmount * (1 + (sourceStats.BE ?? 0));
  return hit(b, source, owner, { kind: 'dot', element: dot.element, baseOverride: base * status.stacks, name: dot.name ?? status.name });
}

/** One heal-over-time tick on `owner` at the start of its turn. */
export function tickHot(b: Battle, owner: number, status: StatusInstance): void {
  const hot = status.hot;
  if (!hot || status.source < 0 || !alive(b, owner)) return;
  heal(b, status.source, owner, hot.scaling ?? {}, hot.flat ?? 0);
}

export function createContext(b: Battle): Ctx {
  return {
    st: b.st,
    rules: b.rules,
    critMode: b.options.critMode,
    assistMode: b.options.assistMode,
    get sp(): number {
      return b.st.sp;
    },
    unit: (i) => b.st.units[i],
    count: () => b.defs.length,
    restoreEnergy: (i, amount, reason = '', customMeter = false) => {
      const u = b.st.units[i];
      const max = maxEnergyOf(b, i);
      if (amount <= 0 || max <= 0 || !u.alive) return;
      const inCombatEffect = b.trace.actor >= 0 || b.trace.effectOwner >= 0 || b.trace.inEmit;
      if (hasSpecialMeter(b.defs[i]) && !customMeter && inCombatEffect) {
        // Non-Energy meters ignore ordinary in-battle Energy restoration, while still emitting
        // `energyRestore` (`gained: 0`) so listeners like Phainon's A4 (+1 火種) can react.
        emit(b, { type: 'energyRestore', unit: i, attempted: amount, gained: 0, reason });
        return;
      }
      const before = u.energy;
      u.energy = Math.min(max, u.energy + amount);
      touch(b, i);
      const gained = u.energy - before;
      emit(b, { type: 'energyRestore', unit: i, attempted: amount, gained, reason });
      if (gained > 0) {
        emit(b, { type: 'energy', unit: i, amount: gained, attempted: amount, reason });
        push(b, 'energy', `${b.defs[i].name} 回能 +${gained.toFixed(1)}（${reason}）→ ${u.energy.toFixed(1)}/${max}`, { unit: i, data: { gained, reason, energy: u.energy, max } });
      }
    },
    def: (i) => b.defs[i],
    masterOf: (i) => (b.st.units[i]?.master !== undefined ? b.st.units[i].master : b.defs[i]?.master),
    setMaster: (i, master) => {
      const prev = b.st.units[i]?.master !== undefined ? b.st.units[i].master : b.defs[i]?.master;
      if (prev === master) return;
      b.st.units[i].master = master ?? -1;
      touch(b, i);
      if (prev !== undefined && prev >= 0 && prev < b.defs.length) touch(b, prev);
      if (master !== undefined && master >= 0 && master < b.defs.length) touch(b, master);
    },
    touch: (i) => touch(b, i),
    signal: (target, tag, source = -1) => emit(b, { type: 'targeted', target, source, tag }),
    stats: (i) => stats(b, i),
    alive: (i) => alive(b, i),
    isOffField: (i) => isOffField(b, i),
    isEnemy: (i) => b.defs[i].side === 'enemy',
    isBoss: (i) => b.defs[i].enemy?.rank === 'boss',
    enemiesOf: (i) => foes(b, i),
    alliesOf: (i) => friends(b, i),
    teamTargetsOf: (i) => teamTargets(b, i),
    memospritesOf: (master) => {
      const out: number[] = [];
      for (let k = 0; k < b.defs.length; k++) {
        const kd = b.defs[k];
        // Ownership follows the dynamic `UnitState.master` (e.g. 龍靈 belongs to the current 【同袍】).
        const owner = b.st.units[k]?.master !== undefined ? b.st.units[k].master : kd.master;
        if (kd.memosprite && alive(b, k) && (master === undefined ? kd.side === 'ally' : owner === master)) out.push(k);
      }
      return out;
    },
    summonMemosprite: (unitIdx, opts) => summonMemosprite(b, unitIdx, opts),
    dismissMemosprite: (unitIdx) => dismissMemosprite(b, unitIdx),
    summonEnemyUnit: (unitIdx, source, opts) => summonEnemyUnit(b, unitIdx, source, opts),
    dismissEnemySummonUnit: (unitIdx) => dismissEnemySummonUnit(b, unitIdx),
    spawnDynamicEnemy: (def, opts) => spawnDynamicEnemy(b, def, opts),
    consumeHp: (target, amount, source = -1) => consumeHp(b, target, amount, source),
    implantWeakness: (target, element, source = -1) => {
      const u = b.st.units[target];
      const enemy = b.defs[target]?.enemy;
      if (!u || !enemy || !u.alive) return false;
      const alreadyNative = enemy.weaknesses.includes(element);
      const alreadyExtra = u.extraWeaknesses.includes(element);
      if (!alreadyNative) {
        u.manualWeaknesses ??= [];
        if (!u.manualWeaknesses.includes(element)) u.manualWeaknesses.push(element);
        if (!alreadyExtra) {
          u.extraWeaknesses.push(element);
          touch(b, target);
        }
      }
      emit(b, { type: 'weaknessImplant', target, source, element });
      return !alreadyNative && !alreadyExtra;
    },
    removeWeaknessImplant: (target, element) => removeWeaknessImplant(b, target, element),
    addPunchlines: (amount, source = -1) => {
      const added = Math.max(0, Math.floor(amount));
      if (added <= 0) return 0;
      b.st.punchlines += added;
      b.st.totalPunchlines += added;
      for (let k = 0; k < b.defs.length; k++) if (b.defs[k].side === 'ally') touch(b, k);
      push(b, 'info', `獲得笑點 +${added} → ${b.st.punchlines}`, { unit: source >= 0 ? source : undefined, data: { added, punchlines: b.st.punchlines, totalPunchlines: b.st.totalPunchlines } });
      emit(b, { type: 'punchlineGain', amount: added, total: b.st.punchlines, source });
      return added;
    },
    emit: (event) => emit(b, event),
    taunt: (i) => {
      const mods = b.mods[i];
      for (let k = 0; k < mods.length; k++) if (mods[k].taunt?.(b.ctx, i)) return true;
      return false;
    },
    hit: (src, target, spec) => hit(b, src, target, spec),
    attack: (src, targets, specs, kind, name) => attack(b, src, targets, specs, kind, name),
    apply: (target, spec, source = -1) => applyStatus(b, target, spec, source),
    removeStatus: (target, id, reason) => removeStatus(b, target, id, reason),
    cleanse: (target, count) => cleanseStatuses(b, target, count),
    dispelBuff: (target, count) => dispelBuffStatuses(b, target, count),
    drainEnergy: (i, amount, reason) => drainEnergy(b, i, amount, reason),
    status: (target, id) => b.st.units[target].statuses.find((s) => s.id === id),
    stacks: (target, id) => b.st.units[target].statuses.filter((s) => s.id === id).reduce((sum, s) => sum + s.stacks, 0),
    advance: (i, fraction) => advanceUnit(b, i, fraction),
    delay: (i, fraction) => delayUnit(b, i, fraction),
    extraTurn: (i) => grantExtraTurn(b, i),
    scheduleExtraTurn: (i, av) => scheduleExtraTurn(b, i, av),
    gainEnergy: (i, base, reason) => gainEnergy(b, i, base, reason),
    changeSp: (delta, unit) => changeSp(b, delta, unit ?? -1),
    heal: (src, target, scaling, flat, bonus) => heal(b, src, target, scaling, flat, bonus),
    addShield: (target, spec) => {
      const source = spec.source ?? -1;
      const boost = source >= 0 && source < b.defs.length ? (stats(b, source).SHIELD_BOOST ?? 0) : 0;
      const amount = spec.amount * (1 + boost);
      const inst = applyStatus(b, target, { id: spec.id, name: spec.name, kind: 'buff', turns: spec.turns, stats: spec.stats }, source);
      inst.shield = Math.max(inst.shield ?? 0, amount);
      touch(b, target);
      push(b, 'status', `${b.defs[target].name} 獲得護盾 ${Math.round(amount)}（${spec.name}）`, { target, data: { shield: amount, baseShield: spec.amount, shieldBoost: boost } });
      emit(b, { type: 'shieldApplied', target, source, amount });
      return inst;
    },
    toughness: (src, target, amount, element, ignoreWeakness, factorOverride) => toughnessAndRecord(b, src, target, amount, element, !!ignoreWeakness, factorOverride).broke,
    environmentHit: (target, amount, opts) => environmentDamage(b, target, amount, opts),
    setExtraToughness: (target, amount) => {
      const u = b.st.units[target];
      if (!u || !b.defs[target]?.enemy) return;
      u.extraToughnessMax = Math.max(0, amount);
      u.extraToughness = u.extraToughnessMax;
    },
    queueFua: (unit, ability, targets) => void b.st.fuaQueue.push({ unit, ability, targets }),
    note: (text, data) => push(b, 'info', text, { data }),
    random: () => nextRandom(b.st.rng),
    lowestHpEnemy: () => {
      let best = -1;
      for (const k of foes(b, b.trace.actor >= 0 ? b.trace.actor : 0)) if (best < 0 || b.st.units[k].hp < b.st.units[best].hp) best = k;
      return best;
    },
  };
}

/** Re-read every unit's speed after a batch of changes, rescaling waiting units' action values. */
export function resync(b: Battle): void {
  syncAll(b);
}
