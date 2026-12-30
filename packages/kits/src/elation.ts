import type { Ctx, Element, HitResult, Kit, UnitDef } from '../../engine/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { modState } from './helpers.ts';

/** Extract base character ID from `UnitDef.key` (`"1502:0"` → `"1502"`). */
export function charIdOf(ctx: Ctx, unit: number): string {
  return ctx.def(unit).key.split(':')[0];
}

/** 開拓同行 (Trailblaze Fellowship / Astral Express passengers). */
export const TRAILBLAZE_FELLOWSHIP_IDS = new Set<string>([
  '1001', '1002', '1003', '1004', '1213', '1224', '1307', '1313', '1413', '1414', '1510',
  '8001', '8002', '8003', '8004', '8005', '8006', '8007', '8008', '8009', '8010',
]);

export function isTrailblazeFellowship(characterId: string): boolean {
  return TRAILBLAZE_FELLOWSHIP_IDS.has(characterId);
}

/** 黃金裔 (Chrysos Heirs of Amphoreus, including Remembrance Trailblazer). */
export const CHRYSOS_HEIR_IDS = new Set<string>([
  '1402', '1403', '1404', '1405', '1406', '1407', '1408', '1409', '1410', '1412', '1413', '1414', '1415',
  '8007', '8008',
]);

export function isChrysosHeir(characterId: string): boolean {
  return CHRYSOS_HEIR_IDS.has(characterId);
}

/** Minor skill-tree Elation (歡愉度) trace totals from StarRailRes (`ElationDamageAddedRatioBase`). */
export const ELATION_TRACE_BONUS: Record<string, number> = {
  '1501': 0.28, // 火花
  '1502': 0.10, // 爻光
  '1503': 0.10, // 真珠
  '1505': 0.18, // 緋英
  '1506': 0.10, // 銀狼LV.999
  '1513': 0.10, // 砂金•戲浪
};

export const CERTIFIED_BANGER_ID = 'elation:banger';

/**
 * Returns the active Aha Path Ascension tier (`「歡愉」命途升格`):
 *  - `0`: Aeon ★ Aha (`1511`) is not holding `【歡愉萬相】`
 *  - `1`: Aeon ★ Aha E0–E1 holds `【歡愉萬相】`
 *  - `2`: Aeon ★ Aha E2+ holds `【歡愉萬相】`
 */
export function getAhaAscension(ctx: Ctx): 0 | 1 | 2 {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === 'char:1511' && ctx.alive(i) && ctx.status(i, 'aha:faces')) {
      return (d.eidolon ?? 0) >= 2 ? 2 : 1;
    }
  }
  return 0;
}

export function isAhaAscended(ctx: Ctx): boolean {
  return getAhaAscension(ctx) > 0;
}

/** Current Certified Banger (好活當賞 / 絕活共賞) point count held by `unit`. */
export function certifiedBangerOf(ctx: Ctx, unit: number): number {
  return ctx.status(unit, CERTIFIED_BANGER_ID)?.stacks ?? 0;
}

/** Highest Certified Banger point count across all living allies. */
export function maxTeamCertifiedBanger(ctx: Ctx): number {
  let best = 0;
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally' && !ctx.def(i).summon && ctx.alive(i)) {
      best = Math.max(best, certifiedBangerOf(ctx, i));
    }
  }
  return best;
}

/** Sum of Certified Banger stacks across all living allies other than `excludeUnit`. */
export function sumTeammateCertifiedBanger(ctx: Ctx, excludeUnit: number): number {
  let sum = 0;
  for (let i = 0; i < ctx.count(); i++) {
    if (i !== excludeUnit && ctx.def(i).side === 'ally' && !ctx.def(i).summon && ctx.alive(i)) {
      sum += certifiedBangerOf(ctx, i);
    }
  }
  return sum;
}

/** Default Certified Banger duration for `target` (base 2 turns, extended by character traces/talents/eidolons). */
function bangerDurationFor(ctx: Ctx, target: number): number | undefined {
  const cid = charIdOf(ctx, target);
  // Pearl (1503): Certified Banger has infinite duration.
  if (cid === '1503') return undefined;
  let turns = 2;
  // Yao Guang (1502) A6: +1 turn; Aventurine • Waveflair (1513) Talent: +1 turn; Evanescia (1505) E6: +1 turn.
  if (cid === '1502' || cid === '1513') turns += 1;
  if (cid === '1505' && (ctx.def(target).eidolon ?? 0) >= 6) turns += 1;
  return turns;
}

/**
 * Grant `points` of Certified Banger (`【好活當賞】` / `【絕活共賞】`) to `target`.
 * Handles Pearl's 50/75 cap & infinite duration, duration extensions, and emits `statusApplied`.
 */
export function addCertifiedBanger(
  ctx: Ctx,
  target: number,
  points: number,
  source = target,
  opts?: { refreshTurns?: boolean; fromEnergySync?: boolean; fromShare?: boolean },
): number {
  const add = Math.floor(points);
  if (add <= 0 || !ctx.alive(target)) return 0;
  const cid = charIdOf(ctx, target);
  const cap = cid === '1503' ? (isAhaAscended(ctx) ? 75 : 50) : 9999;
  const existing = ctx.status(target, CERTIFIED_BANGER_ID);
  const prev = existing?.stacks ?? 0;
  const next = Math.min(cap, prev + add);
  const gained = Math.max(0, next - prev);
  const turns = bangerDurationFor(ctx, target);
  const name = isAhaAscended(ctx) ? '絕活共賞' : '好活當賞';
  const inst = ctx.apply(
    target,
    {
      id: CERTIFIED_BANGER_ID,
      name,
      kind: 'buff',
      turns,
      maxStacks: cap,
      refresh: opts?.refreshTurns !== false,
    },
    source,
  );
  inst.name = name;
  inst.maxStacks = cap;
  inst.stacks = next;
  if (turns === undefined) inst.remaining = undefined;
  else if (opts?.refreshTurns !== false) inst.remaining = turns + (ctx.st.current === target ? 1 : 0);
  ctx.touch(target);
  if (gained > 0) ctx.emit({ type: 'bangerGain', unit: target, amount: gained, source });

  // Evanescia (1505) Talent & A2 hooks when Certified Banger is gained:
  if (gained > 0) {
    // Self energy sync: gaining Certified Banger restores equal Energy (max 100 per gain), unless this came from Energy→Banger sync.
    if (cid === '1505' && !opts?.fromEnergySync) {
      ctx.restoreEnergy(target, Math.min(100, gained), '青春•韶華無限');
    }
    // Evanescia A2: when a teammate with an earlier lineup order (smaller order) gains Certified Banger, Evanescia copies 50% (E2: +50% more = 75%).
    if (!opts?.fromShare) {
      for (let i = 0; i < ctx.count(); i++) {
        const d = ctx.def(i);
        if (i !== target && d.kit.id === 'char:1505' && ctx.alive(i) && ctx.def(target).order < d.order) {
          const ratio = (d.eidolon ?? 0) >= 2 ? 0.75 : 0.5;
          const share = Math.floor(gained * ratio);
          if (share > 0) addCertifiedBanger(ctx, i, share, i, { fromShare: true });
        }
      }
    }
  }
  return gained;
}

/** Consume up to `points` of Certified Banger from `target`; removes status if depleted. */
export function consumeCertifiedBanger(ctx: Ctx, target: number, points: number): number {
  const inst = ctx.status(target, CERTIFIED_BANGER_ID);
  if (!inst || points <= 0) return 0;
  const used = Math.min(inst.stacks, Math.ceil(points));
  inst.stacks -= used;
  if (inst.stacks <= 0) ctx.removeStatus(target, CERTIFIED_BANGER_ID);
  else ctx.touch(target);
  return used;
}

/** Execute a single Elation character's Elation Skill (歡愉技) and emit `elationSkill`. */
export function invokeElationSkill(
  ctx: Ctx,
  unit: number,
  punchlines: number,
  info: { inAhaInstant: boolean; extraAhaTurn: boolean; ahaDamageTally?: number },
): void {
  if (!ctx.alive(unit)) return;
  const fn = ctx.def(unit).kit.elationSkill;
  if (!fn) return;
  const prevActor = ctx.st.elationSkillActor ?? -1;
  ctx.st.elationSkillActor = unit;
  let res: ReturnType<typeof fn>;
  try {
    res = fn(ctx, unit, punchlines, info);
  } finally {
    ctx.st.elationSkillActor = prevActor;
  }
  const ability = res?.id ?? 'elationSkill';
  const targets = res?.targets ?? [];
  const allyTargeted = res?.allyTargeted ?? false;
  ctx.emit({ type: 'elationSkill', unit, ability, punchlines, targets, allyTargeted });
}

/**
 * Trigger 【阿哈時刻】 (Aha Instant):
 *  - Counts `fixedPunchlines` (if given, e.g. Yao Guang Ult 20/40) or current `ctx.st.punchlines`.
 *  - All alive Elation characters with an `elationSkill` act in lineup order, with Aeon ★ Aha (`1511`) always acting last.
 *  - Grants each participating character Certified Banger equal to counted punchlines.
 *  - Consumes `ctx.st.punchlines` (unless `consumePunchlines === false`), refunding 10% when Aha Ascension is active.
 */
export function triggerAhaInstant(
  ctx: Ctx,
  opts?: { fixedPunchlines?: number; consumePunchlines?: boolean; extraTurn?: boolean },
): void {
  const extra = Boolean(opts?.extraTurn);
  const consume = opts?.consumePunchlines !== false;
  const hasFixed = opts?.fixedPunchlines !== undefined;
  const initialCounted = Math.max(0, Math.floor(opts?.fixedPunchlines ?? ctx.st.punchlines));

  const participants: number[] = [];
  let ahaUnit = -1;
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side !== 'ally' || d.summon || !ctx.alive(i) || !d.kit.elationSkill) continue;
    if (d.kit.id === 'char:1511') ahaUnit = i;
    else participants.push(i);
  }
  participants.sort((a, b) => ctx.def(a).order - ctx.def(b).order);
  if (ahaUnit >= 0) participants.push(ahaUnit);

  const prevActive = ctx.st.ahaInstantActive;
  ctx.st.ahaInstantActive = true;
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'ally') ctx.touch(i);

  ctx.emit({ type: 'ahaInstantStart', punchlines: initialCounted, extra });
  // Stage buffs listening to `ahaInstantStart` (e.g. 捧腹大笑 / 奇思狂想 +10 笑點) add Punchlines for this Aha Instant
  // unless the caller locked a fixed Punchline count (e.g. Yao Guang Ultimate / Aha Technique).
  const counted = hasFixed ? initialCounted : Math.max(0, Math.floor(ctx.st.punchlines));
  ctx.note(`【阿哈時刻】開始（計入笑點 ${counted}${extra ? '，額外回合' : ''}）`);

  // Track non-true damage dealt by allies during this Aha Instant for Aeon ★ Aha's True DMG finisher.
  const dmgBefore = new Map<number, number>();
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally') dmgBefore.set(i, ctx.unit(i).nonTrueDamageDealt ?? 0);
  }

  for (const u of participants) {
    if (!ctx.alive(u)) continue;
    let tally = 0;
    for (const [idx, before] of dmgBefore.entries()) tally += Math.max(0, (ctx.unit(idx).nonTrueDamageDealt ?? 0) - before);
    invokeElationSkill(ctx, u, counted, { inAhaInstant: true, extraAhaTurn: extra, ahaDamageTally: tally });
  }

  if (counted > 0) {
    for (const u of participants) {
      if (ctx.alive(u)) addCertifiedBanger(ctx, u, counted, u, { refreshTurns: true });
    }
  }

  if (consume) {
    const spent = ctx.st.punchlines;
    const refund = isAhaAscended(ctx) ? Math.floor(spent * 0.1) : 0;
    ctx.st.punchlines = refund;
  }

  ctx.st.ahaInstantActive = prevActive;
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).side === 'ally') ctx.touch(i);
  ctx.emit({ type: 'ahaInstantEnd', punchlines: counted, extra });
}

/**
 * Shared `阿哈` action-bar unit spawned when at least one Elation character is in the party.
 * Base SPD is 80, raised to Aeon ★ Aha's base SPD (94, his level-80 stat without traces) when
 * Aeon ★ Aha (`1511`) is on the team.
 */
export function ahaCountdownDef(order: number, hasAeonAha: boolean): UnitDef {
  const baseSpd = hasAeonAha ? (getCharacter('1511')?.stats.SPD ?? 94) : 80;
  const kit: Kit = {
    id: 'aha-instant',
    name: '阿哈',
    createState: () => ({ bonusSpd: 0 }),
    stats: (ctx, self) => {
      const bonus = modState<{ bonusSpd: number }>(ctx, self, 'aha-instant').bonusSpd ?? 0;
      return bonus > 0 ? { SPD_C: bonus } : undefined;
    },
    abilities: {
      ahaTurn: {
        id: 'ahaTurn',
        name: '阿哈時刻',
        kind: 'fua',
        use: (ctx, self) => {
          modState<{ bonusSpd: number }>(ctx, self, 'aha-instant').bonusSpd = 0;
          ctx.touch(self);
          triggerAhaInstant(ctx, { consumePunchlines: true, extraTurn: false });
        },
      },
    },
    decide: () => ({ ability: 'ahaTurn', targets: [] }),
    options: () => [{ ability: 'ahaTurn', targets: [] }],
  };
  return {
    key: 'aha:instant',
    name: '阿哈',
    side: 'ally',
    order,
    element: 'Quantum',
    level: 80,
    base: { HP: 1e12, ATK: 0, DEF: 0, SPD: baseSpd },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    countdown: true,
    kit,
  };
}

/** Find the `阿哈` action-bar unit index, or -1 if none. */
export function findAhaUnit(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).kit.id === 'aha-instant') return i;
  }
  return -1;
}

/**
 * Deal one instance of Super Break DMG from `attacker` to `target`:
 *   base = (breakBase(level) / 10) × effectiveToughness × (1 + BE) × ratio
 */
export function dealSuperBreak(
  ctx: Ctx,
  attacker: number,
  target: number,
  rawToughness: number,
  ratio: number,
  name = '超擊破傷害',
  opts?: { element?: Element; fixedToughness?: boolean },
): HitResult[] {
  if (!ctx.alive(attacker) || !ctx.alive(target) || rawToughness <= 0 || ratio <= 0) return [];
  const s = ctx.stats(attacker);
  const effTough = opts?.fixedToughness ? rawToughness : rawToughness * (1 + (s.BREAK_EFF ?? 0));
  const levelBase = ctx.rules.breakBase(ctx.def(attacker).level);
  const base = (levelBase / 10) * effTough * (1 + (s.BE ?? 0)) * ratio;
  const element = opts?.element ?? ctx.def(attacker).element;
  return ctx.hit(attacker, target, {
    name,
    element,
    kind: 'superBreak',
    baseOverride: base,
    boost: 'none',
  });
}
