import type { Ctx, Element, HitMods, HitSpec, Kit, Module, Stats, UnitDef } from '../../engine/src/index.ts';
import { getCharacter, type CharacterData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, eid, modState, pick, skLevel, sv, type SkillKind } from './helpers.ts';

/**
 * Honkai: Star Rail × Zenless Zone Zero collab (version 4.8):
 *  - 艾蓮・喬 (Ellen, 1514): Destruction / Ice, 240 Energy. Summons 鯊牙布 (200 SPD follow-up attacker),
 *    builds 【咬合力】 (max 6) and spends it on the enhanced Basic 冰海潛游式.
 *  - 耀嘉音 (Astra Yao, 1515): Harmony / Quantum, 240 Energy. Skill buffs all ally targets' ATK and
 *    enhances her Basic; the Ultimate opens a 4-turn field and stacks 【切分音】 from allied attacks.
 *  - 【零號連線】 (Zero Link): when both are on the team, either Ultimate cleanses the partner's
 *    control debuffs and chains auto-casts (detailed below).
 *
 * Data note: mar7th's index_min has no 4.8 collab entries yet; params come from the official
 * miyoushe trace tables (1514/1515) and the Bilibili wiki (23066/23067) through tools/build-data.
 * Text conventions: 我方全體目標 = teamTargetsOf (characters + deployed memosprites); 我方角色 =
 * characters only; 我方目標 attacks include every allied unit on the field.
 */

export const ELLEN_KIT_ID = 'char:1514';
export const ASTRA_KIT_ID = 'char:1515';
export const BANGBOO_KIT_ID = 'ellen:bangboo';

export const ELLEN_BITE = 'ellen:bite';
export const ELLEN_BITTEN = 'ellen:bitten';
export const ELLEN_FEAST = 'ellen:feast';

export const ASTRA_SKILL = 'astra:skill';
export const ASTRA_SLICE = 'astra:slice';
export const ASTRA_FIELD = 'astra:field';
export const ASTRA_FIELD_VULN = 'astra:fieldVuln';

const ELLEN_BITE_CAP = 6;
// 冰海潛游式 削韌值 20 (miyoushe 行跡標籤; the normal Basic 利齒修剪法 uses 10 from the data table).
const ENH_BASIC_TOUGHNESS = 20;
const ELLEN_FEAST_CAP = 2;
const ASTRA_SLICE_CAP = 10;

export interface EllenState {
  bite: number;
  /** A2 overflow advances used this turn (max 2, reset at her turn end). */
  advUsed: number;
  tech: boolean;
  /** True while a 冰海潛游式 ability frame is resolving (its attacks never grant 咬合力). */
  iceSeaCasting: boolean;
  /** E2: CRIT DMG bonus for the next 冰海潛游式 (0 or 0.4, non-stackable). */
  nextBiteCrit: number;
  /** E6 狂宴時刻 stacks (max 2). */
  feast: number;
}

export interface AstraState {
  /** Remaining turns of the Skill's enhanced Basic / ATK buff (ticks at her turn start). */
  skillLeft: number;
  /** ATK snapshot applied by the last Skill (for memosprites summoned while it lasts). */
  skillAtkBuff: number;
  /** 【切分音】 stacks (max 10) and remaining turns. */
  slices: number;
  sliceLeft: number;
  /** 結界 remaining turns. */
  fieldTurns: number;
  ultCount: number;
  tech: boolean;
  /** E1 bookkeeping: total basic damage dealt by the current attack. */
  accSource: number;
  accTotal: number;
}

export function ellenState(ctx: Ctx, self: number): EllenState {
  return modState<EllenState>(ctx, self, ELLEN_KIT_ID);
}

export function astraState(ctx: Ctx, self: number): AstraState {
  return modState<AstraState>(ctx, self, ASTRA_KIT_ID);
}

export function findEllen(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === ELLEN_KIT_ID) return i;
  return -1;
}

export function findAstra(ctx: Ctx): number {
  for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === ASTRA_KIT_ID) return i;
  return -1;
}

function findBangboo(ctx: Ctx, master: number): number {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.kit.id === BANGBOO_KIT_ID && d.master === master) return i;
  }
  return -1;
}

function ellenLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const base = skLevel(ctx, self, char, kind);
  const e = eid(ctx, self);
  const add = kind === 'basic' ? (e >= 5 ? 1 : 0) : kind === 'skill' ? (e >= 3 ? 2 : 0) : kind === 'ult' ? (e >= 5 ? 2 : 0) : (e >= 3 ? 2 : 0);
  return Math.min(kind === 'basic' ? 10 : 15, base + add);
}

function astrLv(ctx: Ctx, self: number, char: CharacterData, kind: SkillKind): number {
  const base = skLevel(ctx, self, char, kind);
  const e = eid(ctx, self);
  const add = kind === 'basic' ? (e >= 5 ? 1 : 0) : kind === 'skill' ? (e >= 3 ? 2 : 0) : kind === 'ult' ? (e >= 5 ? 2 : 0) : (e >= 3 ? 2 : 0);
  return Math.min(kind === 'basic' ? 10 : 15, base + add);
}

/** Remove every control-class debuff from `target`. */
export function cleanseControl(ctx: Ctx, target: number, who: string): void {
  let n = 0;
  for (const s of [...ctx.unit(target).statuses]) {
    if (s.kind === 'control' || s.control !== undefined) {
      ctx.removeStatus(target, s.id);
      n += 1;
    }
  }
  if (n > 0) ctx.note(`${who} 解除 ${ctx.def(target).name} 的 ${n} 個控制類負面狀態`);
}

function setManualRemaining(ctx: Ctx, target: number, id: string, remaining: number): void {
  const inst = ctx.status(target, id);
  if (inst) {
    inst.remaining = remaining;
    ctx.touch(target);
  }
}

// =================================================================================================
// 艾蓮・喬 (Ellen, 1514)
// =================================================================================================

/** E6 狂宴時刻 status marker synced with EllenState.feast. */
function syncFeast(ctx: Ctx, self: number): void {
  const st = ellenState(ctx, self);
  const inst = ctx.status(self, ELLEN_FEAST);
  if (st.feast > 0) {
    if (inst) {
      inst.stacks = st.feast;
      ctx.touch(self);
    } else {
      const ni = ctx.apply(self, { id: ELLEN_FEAST, name: '狂宴時刻', kind: 'buff', manualTurns: true, durationLabel: `上限 ${ELLEN_FEAST_CAP} 層` }, self);
      ni.stacks = st.feast;
      ctx.touch(self);
    }
  } else if (inst) ctx.removeStatus(self, ELLEN_FEAST);
}

/** Add 咬合力 with the A4 潛水狀態 overflow rule: each point gained at/above the cap advances Ellen 10% (2/turn max). */
export function addBite(ctx: Ctx, self: number, amount: number, reason: string): void {
  if (amount <= 0) return;
  const st = ellenState(ctx, self);
  const before = st.bite;
  const total = before + amount;
  const after = Math.min(ELLEN_BITE_CAP, total);
  const overflow = Math.max(0, total - ELLEN_BITE_CAP);
  st.bite = after;
  const inst = ctx.status(self, ELLEN_BITE);
  if (after > 0) {
    if (inst) {
      inst.stacks = after;
      ctx.touch(self);
    } else {
      const ni = ctx.apply(self, { id: ELLEN_BITE, name: '咬合力', kind: 'buff', manualTurns: true, durationLabel: `上限 ${ELLEN_BITE_CAP} 點` }, self);
      ni.stacks = after;
      ctx.touch(self);
    }
  } else if (inst) ctx.removeStatus(self, ELLEN_BITE);
  if (overflow > 0) {
    let used = 0;
    for (let k = 0; k < overflow; k++) {
      if (st.advUsed >= 2) break;
      st.advUsed += 1;
      used += 1;
      ctx.advance(self, 0.1);
    }
    if (used > 0) ctx.note(`咬合力溢出 ${used} 點（${reason}）→ 行動提前 ${used * 10}%（本回合 ${st.advUsed}/2）`);
  }
  if (after !== before || overflow > 0) ctx.touch(self);
}

function bittenVuln(ctx: Ctx, self: number, char: CharacterData): number {
  return sv(char, 'skill', ellenLv(ctx, self, char, 'skill'), 0);
}

/** Apply 咬痕 (target takes +10%/+20% Basic DMG; no duration — lingers until overwritten or battle end). */
function applyBitten(ctx: Ctx, self: number, target: number, char: CharacterData): void {
  if (!ctx.alive(target) || !ctx.isEnemy(target)) return;
  const vuln = bittenVuln(ctx, self, char);
  const inst = ctx.apply(target, { id: ELLEN_BITTEN, name: '咬痕', kind: 'debuff', stats: { BASIC_VULN: vuln }, unique: true, durationLabel: '艾蓮施加' }, self);
  inst.stats = { BASIC_VULN: vuln };
  ctx.touch(target);
}

/** "我方目標回合開始或行動時，若場上不存在陷入咬痕的敵方目標，艾蓮使當前生命值最高的敵方目標陷入咬痕." */
function ensureBitten(ctx: Ctx, self: number, char: CharacterData): void {
  if (!ctx.alive(self)) return;
  const enemies = ctx.enemiesOf(self);
  if (enemies.length === 0) return;
  if (enemies.some((t) => ctx.status(t, ELLEN_BITTEN) !== undefined)) return;
  let best = enemies[0];
  for (const t of enemies) if (ctx.unit(t).hp > ctx.unit(best).hp) best = t;
  applyBitten(ctx, self, best, char);
  ctx.note(`我方目標行動：場上無【咬痕】 → 當前生命值最高的 ${ctx.def(best).name} 陷入【咬痕】`);
}

function selectEnemy(ctx: Ctx, self: number, targets: number[], preferBitten = true): number {
  const enemies = ctx.enemiesOf(self);
  if (enemies.length === 0) return -1;
  for (const t of targets) if (ctx.alive(t) && ctx.isEnemy(t)) return t;
  if (preferBitten) {
    const bitten = enemies.find((t) => ctx.status(t, ELLEN_BITTEN) !== undefined);
    if (bitten !== undefined) return bitten;
  }
  return enemies[0];
}

function performBasic(ctx: Ctx, self: number, char: CharacterData, target: number): void {
  if (target < 0 || !ctx.alive(target)) return;
  const l = ellenLv(ctx, self, char, 'basic');
  ctx.attack(self, target, atkHit('Ice', 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { name: '利齒修剪法' }), 'basic', '利齒修剪法');
}

interface IceSeaOpts {
  /** Bite consumed (normal cast); zero-link casts consume 0. */
  consumed: number;
  zero: boolean;
  /** Zero-link continuation after this cast: Astra's 共舞 (Ellen's Ultimate) or finish the chain (Astra's Ultimate). */
  zeroNext: 'astra' | 'finish' | null;
  target: number;
}

/**
 * 冰海潛游式: consume all 咬合力 (min 3 to activate), mark + hit the main target (200%/400% at Lv6),
 * adjacent targets (120%/240%), then one random bounce (100%/200%) per bite above 3 — zero-link
 * casts instead fire 3 bounces and consume nothing. All damage of this cast shares the E1/E4/E6
 * and E2 bonuses; 咬痕 is applied before the hits.
 */
function performIceSea(ctx: Ctx, self: number, char: CharacterData, opts: IceSeaOpts): void {
  const st = ellenState(ctx, self);
  const e = eid(ctx, self);
  const main = opts.target >= 0 && ctx.alive(opts.target) ? opts.target : selectEnemy(ctx, self, []);
  if (main < 0) return;
  const l = ellenLv(ctx, self, char, 'basic');
  const mainMult = sv(char, 'basic', l, 1);
  const adjMult = sv(char, 'basic', l, 2);
  const shardMult = sv(char, 'basic', l, 3);
  applyBitten(ctx, self, main, char);
  const critDmg = st.nextBiteCrit;
  st.nextBiteCrit = 0;
  const resPen = (e >= 1 ? 0.2 : 0) + (e >= 6 ? 0.2 : 0);
  const defIgnore = e >= 4 ? 0.24 : 0;
  const extra: Partial<HitSpec> = {
    ...(resPen > 0 ? { resPen } : {}),
    ...(defIgnore > 0 ? { defIgnore } : {}),
    ...(critDmg > 0 ? { critDmg } : {}),
  };
  ctx.attack(self, main, atkHit('Ice', 'basic', mainMult, ENH_BASIC_TOUGHNESS, { ...extra, name: '冰海潛游式' }), 'basic', '冰海潛游式');
  const adj = adjacentFoes(ctx, self, main).filter((t) => ctx.alive(t));
  if (adj.length > 0) ctx.attack(self, adj, atkHit('Ice', 'basic', adjMult, ENH_BASIC_TOUGHNESS, { ...extra, name: '冰海潛游式' }), 'basic', '冰海潛游式');
  const bounces = opts.zero ? 3 : Math.max(0, opts.consumed - 3);
  const pool = [...adj, main].filter((t) => ctx.alive(t));
  const fallback = ctx.enemiesOf(self);
  for (let k = 0; k < bounces; k++) {
    const candidates = pool.length > 0 ? pool.filter((t) => ctx.alive(t)) : fallback;
    const t = pick(ctx, candidates);
    if (t === undefined) break;
    ctx.hit(self, t, { element: 'Ice', kind: 'basic', scaling: { ATK: shardMult }, ...extra, name: '冰海潛游式·彈射' });
  }
  if (opts.zero) ctx.note('零號連線·冰海潛游式：不消耗咬合力，彈射 3 次');
  if (e >= 1 && !opts.zero && opts.consumed === 6) {
    ctx.advance(self, 0.25);
    ctx.note('星魂1·情緒整裝待發：本次消耗 6 點咬合力 → 攻擊後行動提前 25%');
  }
  // E2 對鏡子捏出笑臉: after 冰海潛游式, 鯊牙布 immediately uses one follow-up attack.
  if (e >= 2) {
    const bang = findBangboo(ctx, self);
    if (bang >= 0) ctx.queueFua(bang, 'attack');
  }
  if (opts.zeroNext === 'astra') {
    const astra = findAstra(ctx);
    if (astra >= 0 && ctx.alive(astra)) ctx.queueFua(astra, 'zeroDuet');
    else finishZeroLink(ctx);
  } else if (opts.zeroNext === 'finish') {
    finishZeroLink(ctx);
  }
}

/** 鯊牙布 attacks (its own turn or Ellen's E2 trigger): talent multiplier, prefers 咬痕 targets. */
function shayabuStrike(ctx: Ctx, master: number, char: CharacterData, ownTurn: boolean): void {
  if (!ctx.alive(master)) return;
  const enemies = ctx.enemiesOf(master);
  if (enemies.length === 0) return;
  const target = enemies.find((t) => ctx.status(t, ELLEN_BITTEN) !== undefined) ?? pick(ctx, enemies);
  if (target === undefined) return;
  const l = ellenLv(ctx, master, char, 'talent');
  ctx.attack(master, target, atkHit('Ice', 'fua', sv(char, 'talent', l, 0), char.skills.talent?.toughness ?? 10, { name: '邦布幫幫·鯊牙布' }), 'fua', '鯊牙布');
  // A6 用餐禮儀: at most once per 鯊牙布 action (its own turn attack).
  if (ownTurn) addBite(ctx, master, 1, '行跡·用餐禮儀');
  // E2: every 鯊牙布 attack gives +1 additional 咬合力 and +40% CRIT DMG to the next 冰海潛游式.
  if (eid(ctx, master) >= 2) {
    addBite(ctx, master, 1, '星魂2·對鏡子捏出笑臉');
    const st = ellenState(ctx, master);
    st.nextBiteCrit = 0.4;
    ctx.touch(master);
  }
}

/** E6: at Ellen's turn end or after 零號連線 ends, consume 1 狂宴時刻 → extra turn + 6 咬合力. */
function triggerFeast(ctx: Ctx, ellen: number, why: string): void {
  if (!ctx.alive(ellen)) return;
  if ((ctx.def(ellen).eidolon ?? 0) < 6) return;
  const st = ellenState(ctx, ellen);
  if (st.feast <= 0) return;
  st.feast -= 1;
  syncFeast(ctx, ellen);
  ctx.extraTurn(ellen);
  addBite(ctx, ellen, 6, '星魂6·吃飽睡飽免打擾');
  ctx.note(`星魂6·狂宴時刻（${why}）：消耗 1 層 → 額外回合、咬合力 +6`);
}

/** E6: called at the end of every 零號連線 chain. */
export function finishZeroLink(ctx: Ctx): void {
  const ellen = findEllen(ctx);
  if (ellen >= 0) triggerFeast(ctx, ellen, '零號連線結束');
}

export function ellenKit(raw: CharacterData): Kit {
  const char = raw;
  const id = ELLEN_KIT_ID;
  const el: Element = 'Ice';

  const basic = {
    id: 'basic',
    kind: 'basic' as const,
    name: '利齒修剪法',
    energy: 20,
    sp: 1,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      performBasic(ctx, self, char, selectEnemy(ctx, self, targets));
    },
  };
  const enhBasic = {
    id: 'enhBasic',
    kind: 'basic' as const,
    name: '冰海潛游式',
    energy: 20,
    sp: 0,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      const st = ellenState(ctx, self);
      const consumed = st.bite;
      if (consumed < 3) {
        performBasic(ctx, self, char, selectEnemy(ctx, self, targets));
        return;
      }
      st.bite = 0;
      const inst = ctx.status(self, ELLEN_BITE);
      if (inst) ctx.removeStatus(self, ELLEN_BITE);
      ctx.touch(self);
      performIceSea(ctx, self, char, { consumed, zero: false, zeroNext: null, target: selectEnemy(ctx, self, targets) });
    },
  };
  const skill = {
    id: 'skill',
    kind: 'skill' as const,
    name: '暴風雪特調',
    energy: 30,
    sp: -1,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      const t = selectEnemy(ctx, self, targets);
      if (t < 0) return;
      addBite(ctx, self, 1, '戰技·暴風雪特調');
      applyBitten(ctx, self, t, char);
      const l = ellenLv(ctx, self, char, 'skill');
      const tough = char.skills.skill?.toughness ?? 20;
      ctx.attack(self, t, atkHit(el, 'skill', sv(char, 'skill', l, 1), tough, { name: '暴風雪特調' }), 'skill', '暴風雪特調');
      const adj = adjacentFoes(ctx, self, t).filter((x) => ctx.alive(x));
      if (adj.length > 0) ctx.attack(self, adj, atkHit(el, 'skill', sv(char, 'skill', l, 2), tough, { name: '暴風雪特調' }), 'skill', '暴風雪特調');
    },
  };
  const ult = {
    id: 'ult',
    kind: 'ult' as const,
    name: '歡迎來到冰河紀',
    energy: 5,
    sp: 0,
    use: (ctx: Ctx, self: number) => {
      const l = ellenLv(ctx, self, char, 'ult');
      const mainMult = sv(char, 'ult', l, 0);
      const bittenMult = sv(char, 'ult', l, 1);
      const tough = char.skills.ult?.toughness ?? 20;
      for (const t of ctx.enemiesOf(self)) {
        ctx.attack(self, t, atkHit(el, 'ult', mainMult, tough, { name: '歡迎來到冰河紀' }), 'ult', '歡迎來到冰河紀');
        if (ctx.status(t, ELLEN_BITTEN)) {
          ctx.attack(self, t, atkHit(el, 'ult', bittenMult, 0, { name: '歡迎來到冰河紀·咬痕' }), 'ult', '歡迎來到冰河紀');
        }
      }
      if (eid(ctx, self) >= 6) {
        const st = ellenState(ctx, self);
        st.feast = Math.min(ELLEN_FEAST_CAP, st.feast + 1);
        syncFeast(ctx, self);
        ctx.note(`星魂6·狂宴時刻 ${st.feast}/${ELLEN_FEAST_CAP}`);
      }
      // 零號連線: with 耀嘉音 on the team, cleanse her control debuffs and auto-cast 冰海潛游式.
      const astra = findAstra(ctx);
      if (astra >= 0 && ctx.alive(astra)) {
        cleanseControl(ctx, astra, '艾蓮終結技·零號連線');
        ctx.queueFua(self, 'zeroIceSea');
      }
    },
  };
  // Zero-link auto-casts: 冰海潛游式 then (if Ellen's Ultimate started the chain) 耀嘉音's 共舞.
  const zeroIceSea = {
    id: 'zeroIceSea',
    kind: 'basic' as const,
    name: '冰海潛游式',
    energy: 20,
    sp: 0,
    use: (ctx: Ctx, self: number) => {
      performIceSea(ctx, self, char, { consumed: 0, zero: true, zeroNext: 'astra', target: selectEnemy(ctx, self, []) });
    },
  };
  // Zero-link auto-casts started by 耀嘉音's Ultimate: 利齒修剪法 → 冰海潛游式 → finish.
  const zeroBasic = {
    id: 'zeroBasic',
    kind: 'basic' as const,
    name: '利齒修剪法',
    energy: 20,
    sp: 1,
    use: (ctx: Ctx, self: number) => {
      performBasic(ctx, self, char, selectEnemy(ctx, self, []));
      addBite(ctx, self, 1, '零號連線·利齒修剪法');
      ctx.queueFua(self, 'zeroIceSeaEnd');
    },
  };
  const zeroIceSeaEnd = {
    id: 'zeroIceSeaEnd',
    kind: 'basic' as const,
    name: '冰海潛游式',
    energy: 20,
    sp: 0,
    use: (ctx: Ctx, self: number) => {
      performIceSea(ctx, self, char, { consumed: 0, zero: true, zeroNext: 'finish', target: selectEnemy(ctx, self, []) });
    },
  };
  const technique = {
    id: 'technique',
    kind: 'technique' as const,
    name: '狩獵巡遊',
    use: (ctx: Ctx, self: number) => {
      ellenState(ctx, self).tech = true;
      ctx.note('秘技·狩獵巡遊：戰鬥開始時獲得 3 點咬合力、恢復 10 點能量並造成全體冰屬性傷害');
    },
  };

  let probingAura = false;

  return {
    id,
    name: char.name,
    createState: (): EllenState => ({ bite: 0, advUsed: 0, tech: false, iceSeaCasting: false, nextBiteCrit: 0, feast: 0 }),
    abilities: { basic, enhBasic, skill, ult, zeroIceSea, zeroBasic, zeroIceSeaEnd, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return [];
      const st = ellenState(ctx, self);
      const out: { ability: string; targets: number[] }[] = [];
      const basicId = st.bite >= 3 ? 'enhBasic' : 'basic';
      for (const t of enemies) out.push({ ability: basicId, targets: [t] });
      if (ctx.st.sp >= 1) for (const t of enemies) out.push({ ability: 'skill', targets: [t] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    stats: (ctx, self): Stats | undefined => {
      if (!ctx.alive(self)) return undefined;
      // A2 漫遊模式: each other allied target currently supplying Ellen at least one active buff
      // counts once (max 2): +64% CRIT DMG each, and +48% DMG when two are counted.
      const providers = new Set<number>();
      for (const s of ctx.unit(self).statuses) {
        if (s.kind !== 'buff' || s.source < 0 || s.source === self) continue;
        if (!ctx.alive(s.source)) continue;
        const d = ctx.def(s.source);
        if (d.side !== 'ally' || (d.summon && !d.memosprite)) continue;
        providers.add(s.source);
        if (providers.size >= 2) break;
      }
      // Aura-type teammate buffs are implemented as team modules on the receiver rather than statuses.
      // Attribute each active team aura to the allied character that provides it (providerKitId).
      // Guard re-entrancy because some aura `modifyHit`/`stats` hooks read `ctx.stats(self)`.
      if (!probingAura && providers.size < 2) {
        probingAura = true;
        try {
          const probeTarget = ctx.enemiesOf(self).find((e) => ctx.alive(e)) ?? -1;
          const selfDef = ctx.def(self);
          for (const m of selfDef.modules ?? []) {
            if (providers.size >= 2) break;
            const kitId = m.providerKitId;
            if (!kitId || kitId === selfDef.kit.id) continue;
            let src = -1;
            for (let i = 0; i < ctx.count(); i++) {
              const d = ctx.def(i);
              if (d.side === 'ally' && !d.summon && ctx.alive(i) && d.kit.id === kitId) { src = i; break; }
            }
            if (src < 0 || providers.has(src)) continue;
            let active = false;
            if (m.stats) {
              const st = m.stats(ctx, self);
              if (st && Object.values(st).some((v) => Math.abs(v ?? 0) > 1e-9)) active = true;
            }
            if (!active && m.modifyHit && probeTarget >= 0) {
              for (const kind of ['basic', 'skill', 'ult', 'fua', 'elation'] as const) {
                const mods: HitMods = { dmgBoost: 0, critRate: 0, critDmg: 0, defIgnore: 0, resPen: 0, vuln: 0, finalDmg: 0 };
                m.modifyHit(ctx, self, mods, probeTarget, { element: selfDef.element, kind, scaling: { ATK: 1 } });
                if (Object.values(mods).some((v) => Math.abs(v ?? 0) > 1e-9)) { active = true; break; }
              }
            }
            if (active) providers.add(src);
          }
        } finally {
          probingAura = false;
        }
      }
      const n = Math.min(2, providers.size);
      if (n === 0) return undefined;
      const res: Stats = { CD: n * 0.64 };
      if (n >= 2) res.DMG_P = 0.48;
      return res;
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const st = ellenState(ctx, self);
      if (st.bite >= 3) {
        const target = enemies.find((t) => ctx.status(t, ELLEN_BITTEN) !== undefined) ?? enemies[0];
        return { ability: 'enhBasic', targets: [target] };
      }
      if (ctx.st.sp >= 1) {
        const target = enemies.find((t) => ctx.status(t, ELLEN_BITTEN) === undefined) ?? enemies[0];
        return { ability: 'skill', targets: [target] };
      }
      return { ability: 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = ellenState(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          // A2 潛水狀態: start with 3 咬合力; technique adds 3 more, 10 Energy and an AoE attack.
          addBite(ctx, self, 3, '行跡·潛水狀態');
          if (st.tech) {
            st.tech = false;
            addBite(ctx, self, 3, '秘技·狩獵巡遊');
            ctx.restoreEnergy(self, 10, '秘技·狩獵巡遊');
            const foes = ctx.enemiesOf(self);
            if (foes.length > 0) {
              ctx.attack(self, foes, atkHit(el, 'technique', 0.5, char.skills.technique?.toughness ?? 20, { name: '狩獵巡遊' }), 'technique', '狩獵巡遊');
            }
          }
          break;
        }
        case 'abilityStart': {
          if (event.unit === self && (event.ability === 'enhBasic' || event.ability === 'zeroIceSea' || event.ability === 'zeroIceSeaEnd')) {
            st.iceSeaCasting = true;
          }
          break;
        }
        case 'abilityEnd': {
          if (event.unit === self && (event.ability === 'enhBasic' || event.ability === 'zeroIceSea' || event.ability === 'zeroIceSeaEnd')) {
            st.iceSeaCasting = false;
          }
          break;
        }
        case 'turnStart': {
          if (event.unit === self) {
            if (eid(ctx, self) >= 1) addBite(ctx, self, 4, '星魂1·情緒整裝待發');
          }
          // 我方目標回合開始時：場上沒有咬痕 → 標記當前生命值最高的敵人.
          if (ctx.def(event.unit).side === 'ally' && ctx.alive(self)) ensureBitten(ctx, self, char);
          break;
        }
        case 'turnEnd': {
          if (event.unit === self) {
            st.advUsed = 0;
            triggerFeast(ctx, self, '回合結束');
          }
          break;
        }
        case 'afterAttack': {
          const d = ctx.def(event.unit);
          if (d.side === 'ally' && ctx.alive(self)) {
            // 天賦: allied characters' Basic / Skill / Ultimate attacks grant 1 咬合力 (冰海潛游式 excluded).
            if ((event.kind === 'basic' || event.kind === 'skill' || event.kind === 'ult') && !d.summon) {
              const iceSea = event.unit === self && st.iceSeaCasting;
              if (!iceSea) addBite(ctx, self, 1, '天賦·邦布幫幫');
            }
            ensureBitten(ctx, self, char);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/** 鯊牙布: 200 SPD summon that acts on its own action bar with a follow-up attack (talent multiplier). */
export function shayabuDef(masterIndex: number, level: number, raw: CharacterData): UnitDef {
  const char = raw;
  const kit: Kit = {
    id: BANGBOO_KIT_ID,
    name: '鯊牙布',
    abilities: {
      attack: {
        id: 'attack',
        kind: 'fua',
        name: '邦布幫幫',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const master = ctx.def(self).master ?? -1;
          if (master < 0 || !ctx.alive(master)) return;
          shayabuStrike(ctx, master, char, ctx.st.current === self);
        },
      },
    },
    options: () => [{ ability: 'attack', targets: [] }],
    decide: () => ({ ability: 'attack', targets: [] }),
  };
  return {
    key: `ellen-bangboo:${masterIndex}`,
    name: '鯊牙布',
    side: 'ally',
    order: 108 + masterIndex,
    element: 'Ice',
    level,
    base: { HP: 1e12, ATK: 0, DEF: 1000, SPD: 200 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    summon: true,
    master: masterIndex,
    kit,
  };
}

// =================================================================================================
// 耀嘉音 (Astra Yao, 1515)
// =================================================================================================

/** Add 切分音 stacks (max 10, 3-turn duration refreshed on gain). */
export function addSlice(ctx: Ctx, self: number, amount: number, reason: string): void {
  if (amount <= 0) return;
  const st = astraState(ctx, self);
  const before = st.slices;
  st.slices = Math.min(ASTRA_SLICE_CAP, st.slices + amount);
  if (st.slices <= 0) return;
  st.sliceLeft = 3;
  const inst = ctx.status(self, ASTRA_SLICE);
  if (inst) {
    inst.stacks = st.slices;
    inst.remaining = st.sliceLeft;
    ctx.touch(self);
  } else {
    const ni = ctx.apply(self, { id: ASTRA_SLICE, name: '切分音', kind: 'buff', manualTurns: true, durationLabel: '3回合，上限 10 層' }, self);
    ni.stacks = st.slices;
    ni.remaining = st.sliceLeft;
    ctx.touch(self);
  }
  if (st.slices !== before) ctx.note(`獲得【切分音】（${reason}）→ ${st.slices}/${ASTRA_SLICE_CAP}`);
}

function applySkillBuff(ctx: Ctx, self: number, target: number, atkBuff: number, remaining: number): void {
  const inst = ctx.apply(target, { id: ASTRA_SKILL, name: '虹光為你閃耀', kind: 'buff', stats: { ATK_C: atkBuff }, manualTurns: true, durationLabel: '3回合' }, self);
  inst.stats = { ATK_C: atkBuff };
  inst.remaining = remaining;
  ctx.touch(target);
}

/** Skill / technique auto-cast: ATK buff to all ally targets (snapshot) + enhanced Basic for 3 turns. */
function castSkill(ctx: Ctx, self: number, char: CharacterData): void {
  const st = astraState(ctx, self);
  const l = astrLv(ctx, self, char, 'skill');
  const astraAtk = ctx.stats(self).ATK ?? 0;
  let atkBuff = astraAtk * sv(char, 'skill', l, 0) + sv(char, 'skill', l, 1);
  if (eid(ctx, self) >= 2) atkBuff += astraAtk * 0.12;
  st.skillLeft = 3;
  st.skillAtkBuff = atkBuff;
  for (const a of ctx.teamTargetsOf(self)) {
    if (ctx.alive(a)) applySkillBuff(ctx, self, a, atkBuff, st.skillLeft);
  }
  ctx.note(`虹光為你閃耀：我方全體目標攻擊力 +${Math.round(atkBuff)}（持續 ${st.skillLeft} 回合），普攻強化為【高歌，傾落華彩】`);
}

/** Enhanced Basic 高歌，傾落華彩 (AoE 80%/160% at Lv6; E4 ×1.6) + A4 energy restore (20 with E1). */
function castGaoge(ctx: Ctx, self: number, char: CharacterData): void {
  const l = astrLv(ctx, self, char, 'basic');
  let mult = sv(char, 'basic', l, 1);
  if (eid(ctx, self) >= 4) mult *= 1.6;
  const tough = 20;
  for (const t of ctx.enemiesOf(self)) {
    ctx.attack(self, t, atkHit('Quantum', 'basic', mult, tough, { name: '高歌，傾落華彩' }), 'basic', '高歌，傾落華彩');
  }
  // A4 鎏金樂章: +10 Energy (E1 raises it to 20), fixed restore.
  ctx.restoreEnergy(self, eid(ctx, self) >= 1 ? 20 : 10, '行跡·鎏金樂章');
}

/** 共舞，躍動輕音 (90%/180% main + 45%/90% adjacent at Lv6): only cast by 零號連線. */
function castDuet(ctx: Ctx, self: number, char: CharacterData): void {
  const enemies = ctx.enemiesOf(self);
  if (enemies.length === 0) return;
  const l = astrLv(ctx, self, char, 'basic');
  const main = enemies.find((t) => ctx.status(t, ELLEN_BITTEN) !== undefined) ?? enemies[0];
  const tough = 20;
  ctx.attack(self, main, atkHit('Quantum', 'basic', sv(char, 'basic', l, 2), tough, { name: '共舞，躍動輕音' }), 'basic', '共舞，躍動輕音');
  const adj = adjacentFoes(ctx, self, main).filter((t) => ctx.alive(t));
  if (adj.length > 0) ctx.attack(self, adj, atkHit('Quantum', 'basic', sv(char, 'basic', l, 3), tough, { name: '共舞，躍動輕音' }), 'basic', '共舞，躍動輕音');
}

function fieldVulnValue(ctx: Ctx, self: number, char: CharacterData): number {
  return sv(char, 'ult', astrLv(ctx, self, char, 'ult'), 1);
}

function applyFieldVuln(ctx: Ctx, self: number, target: number, vuln: number, remaining: number): void {
  const inst = ctx.apply(target, { id: ASTRA_FIELD_VULN, name: '星夜的安可曲·易傷', kind: 'debuff', stats: { VULN: vuln }, manualTurns: true, durationLabel: '結界期間' }, self);
  inst.stats = { VULN: vuln };
  inst.remaining = remaining;
  ctx.touch(target);
}

function openField(ctx: Ctx, self: number, char: CharacterData): void {
  const st = astraState(ctx, self);
  st.fieldTurns = 4;
  const selfInst = ctx.apply(self, { id: ASTRA_FIELD, name: '星夜的安可曲·結界', kind: 'buff', manualTurns: true, durationLabel: '4回合' }, self);
  selfInst.remaining = st.fieldTurns;
  const vuln = fieldVulnValue(ctx, self, char);
  for (const t of ctx.enemiesOf(self)) applyFieldVuln(ctx, self, t, vuln, st.fieldTurns);
  ctx.touch(self);
  ctx.note(`展開結界【星夜的安可曲】（${st.fieldTurns} 回合）：敵方全體受到的傷害 +${(vuln * 100).toFixed(0)}%`);
}

function closeField(ctx: Ctx, self: number): void {
  const st = astraState(ctx, self);
  st.fieldTurns = 0;
  ctx.removeStatus(self, ASTRA_FIELD);
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.status(i, ASTRA_FIELD_VULN)) ctx.removeStatus(i, ASTRA_FIELD_VULN);
  }
  ctx.touch(self);
  ctx.note('結界【星夜的安可曲】結束');
}

export function astraYaoKit(raw: CharacterData): Kit {
  const char = raw;
  const id = ASTRA_KIT_ID;

  const basic = {
    id: 'basic',
    kind: 'basic' as const,
    name: '旋足，躍動輕音',
    energy: 20,
    sp: 1,
    use: (ctx: Ctx, self: number, targets: number[]) => {
      const t = selectEnemy(ctx, self, targets, false);
      if (t < 0) return;
      const l = astrLv(ctx, self, char, 'basic');
      ctx.attack(self, t, atkHit('Quantum', 'basic', sv(char, 'basic', l, 0), char.skills.basic?.toughness ?? 10, { name: '旋足，躍動輕音' }), 'basic', '旋足，躍動輕音');
    },
  };
  const enhBasic = {
    id: 'enhBasic',
    kind: 'basic' as const,
    name: '高歌，傾落華彩',
    energy: 30,
    sp: 1,
    use: (ctx: Ctx, self: number) => {
      castGaoge(ctx, self, char);
    },
  };
  const skill = {
    id: 'skill',
    kind: 'skill' as const,
    name: '虹光為你閃耀',
    energy: 30,
    sp: -1,
    use: (ctx: Ctx, self: number) => {
      castSkill(ctx, self, char);
    },
  };
  const ult = {
    id: 'ult',
    kind: 'ult' as const,
    name: '星夜的安可曲',
    energy: 5,
    sp: 0,
    use: (ctx: Ctx, self: number) => {
      const e = eid(ctx, self);
      const st = astraState(ctx, self);
      const l = astrLv(ctx, self, char, 'ult');
      let mult = sv(char, 'ult', l, 0);
      if (e >= 4) mult *= 2;
      const tough = char.skills.ult?.toughness ?? 20;
      // Deal the Ultimate's damage first; the field's VULN is opened afterwards (does not boost this hit).
      for (const t of ctx.enemiesOf(self)) {
        ctx.attack(self, t, atkHit('Quantum', 'ult', mult, tough, { name: '星夜的安可曲' }), 'ult', '星夜的安可曲');
      }
      st.ultCount += 1;
      if (e >= 6 && (st.ultCount - 1) % 4 === 0) {
        ctx.restoreEnergy(self, 240, '星魂6·直到舞台亮燈');
        ctx.note(`星魂6·直到舞台亮燈：第 ${st.ultCount} 次終結技 → 固定恢復 240 點能量`);
      }
      openField(ctx, self, char);
      // 零號連線: Ellen on the team → cleanse her control debuffs and chain auto-casts;
      // otherwise the Ultimate restores 40 Energy.
      const ellen = findEllen(ctx);
      if (ellen >= 0) {
        if (ctx.alive(ellen)) {
          cleanseControl(ctx, ellen, '耀嘉音終結技·零號連線');
          ctx.queueFua(self, 'zeroGaoge');
        }
      } else {
        ctx.restoreEnergy(self, 40, '天賦·零號連線');
      }
    },
  };
  const zeroGaoge = {
    id: 'zeroGaoge',
    kind: 'basic' as const,
    name: '高歌，傾落華彩',
    energy: 30,
    sp: 1,
    use: (ctx: Ctx, self: number) => {
      castGaoge(ctx, self, char);
      const ellen = findEllen(ctx);
      if (ellen >= 0 && ctx.alive(ellen)) ctx.queueFua(ellen, 'zeroBasic');
      else finishZeroLink(ctx);
    },
  };
  const zeroDuet = {
    id: 'zeroDuet',
    kind: 'basic' as const,
    name: '共舞，躍動輕音',
    energy: 10,
    sp: 1,
    use: (ctx: Ctx, self: number) => {
      castDuet(ctx, self, char);
      // 零號連線 (Ellen's Ultimate): 耀嘉音 gains an insert-ultra extra turn.
      ctx.extraTurn(self);
      ctx.note('零號連線：共舞，躍動輕音 → 耀嘉音獲得額外回合');
      finishZeroLink(ctx);
    },
  };
  const technique = {
    id: 'technique',
    kind: 'technique' as const,
    name: '游夢序曲',
    use: (ctx: Ctx, self: number) => {
      astraState(ctx, self).tech = true;
      ctx.note('秘技·游夢序曲：戰鬥開始時自動施放 1 次不消耗戰技點的戰技');
    },
  };

  return {
    id,
    name: char.name,
    createState: (): AstraState => ({
      skillLeft: 0,
      skillAtkBuff: 0,
      slices: 0,
      sliceLeft: 0,
      fieldTurns: 0,
      ultCount: 0,
      tech: false,
      accSource: -1,
      accTotal: 0,
    }),
    abilities: { basic, enhBasic, skill, ult, zeroGaoge, zeroDuet, technique },
    options: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return [];
      const st = astraState(ctx, self);
      const basicId = st.skillLeft > 0 ? 'enhBasic' : 'basic';
      const out: { ability: string; targets: number[] }[] = enemies.map((t) => ({ ability: basicId, targets: [t] }));
      if (ctx.st.sp >= 1) out.push({ ability: 'skill', targets: [] });
      return out;
    },
    ultOptions: (ctx, self) => (ctx.enemiesOf(self).length ? [{ ability: 'ult', targets: [] }] : []),
    stats: (): Stats => ({ CR: 0.5 }), // A2 幻想音階: CRIT Rate +50%.
    statsFrom: (ctx, self, pool): Stats | undefined => {
      // A2 幻想音階: while ATK > 2,000, each 200 ATK above 2,000 gives +20% CRIT DMG (max +200%).
      const base = ctx.def(self).base.ATK ?? 0;
      const atk = base * (1 + (pool.ATK_P ?? 0)) + (pool.ATK_F ?? 0) + (pool.ATK_C ?? 0);
      if (atk <= 2000) return undefined;
      const steps = Math.min(10, Math.floor((atk - 2000) / 200 + 1e-9));
      return steps > 0 ? { CD: steps * 0.2 } : undefined;
    },
    decide: (ctx, self) => {
      const enemies = ctx.enemiesOf(self);
      if (enemies.length === 0) return { ability: 'basic', targets: [] };
      const st = astraState(ctx, self);
      if (st.skillLeft <= 0 && ctx.st.sp >= 1) return { ability: 'skill', targets: [] };
      return { ability: st.skillLeft > 0 ? 'enhBasic' : 'basic', targets: [enemies[0]] };
    },
    on: (event, ctx, self) => {
      const st = astraState(ctx, self);
      switch (event.type) {
        case 'battleStart': {
          if (st.tech) {
            st.tech = false;
            castSkill(ctx, self, char);
          }
          if (eid(ctx, self) >= 6) {
            addSlice(ctx, self, 10, '星魂6·直到舞台亮燈');
          }
          break;
        }
        case 'beforeAttack': {
          // Coalesced multi-target attacks emit beforeAttack once per fresh target inside the same
          // frame: keep accumulating until the frame's single afterAttack resets the source.
          if (st.accSource !== event.unit) {
            st.accSource = event.unit;
            st.accTotal = 0;
          }
          break;
        }
        case 'afterHit': {
          if (st.accSource === event.source && event.kind === 'basic') st.accTotal += event.damage;
          break;
        }
        case 'afterAttack': {
          const total = st.accSource === event.unit ? st.accTotal : 0;
          st.accSource = -1;
          st.accTotal = 0;
          const d = ctx.def(event.unit);
          const isAlly = d.side === 'ally';
          if (!isAlly) break;
          const isTeamTarget = !d.summon || d.memosprite === true;
          const hitsEnemy = event.targets.some((t) => ctx.isEnemy(t));
          // 天賦: any allied target attacking enemies gives 1 切分音; A3: Basic attacks give 1 extra.
          if (ctx.alive(self) && hitsEnemy && event.kind !== 'technique') {
            addSlice(ctx, self, 1, '天賦·彈奏銀河的訊息');
            if (event.kind === 'basic') addSlice(ctx, self, 1, '行跡·不夜巡演');
          }
          // Field follow-ups only for allied characters' Basic attacks that hit enemies.
          if (st.fieldTurns > 0 && event.kind === 'basic' && !d.summon && isTeamTarget && hitsEnemy) {
            const l = astrLv(ctx, self, char, 'ult');
            // E1 用鼓點，讓群星律動: true damage = 24% of this attack's total damage to the highest-HP hit target.
            if (eid(ctx, self) >= 1 && total > 0) {
              const hitEnemies = event.targets.filter((t) => ctx.alive(t) && ctx.isEnemy(t));
              if (hitEnemies.length > 0) {
                let top = hitEnemies[0];
                for (const t of hitEnemies) if (ctx.unit(t).hp > ctx.unit(top).hp) top = t;
                ctx.hit(self, top, { element: 'Quantum', kind: 'additional', trueDamage: true, baseOverride: total * 0.24, name: '用鼓點，讓群星律動·真實傷害' });
              }
            }
            // Ultimate field: 20%/40% ATK additional Quantum damage to each target hit by the Basic.
            const addMult = sv(char, 'ult', l, 2);
            for (const t of event.targets) {
              if (ctx.alive(t) && ctx.isEnemy(t)) {
                ctx.hit(self, t, { element: 'Quantum', kind: 'additional', scaling: { ATK: addMult }, name: '星夜的安可曲·附加傷害' });
              }
            }
          }
          break;
        }
        case 'ult': {
          // Light cone / relic listeners react to the `ult` event; the field and zero-link are opened in `ult.use`.
          break;
        }
        case 'turnStart': {
          if (event.extra || event.unit !== self) break;
          // 自身每回合開始時持續回合數減 1: Skill, 切分音 and 結界 all tick here.
          if (st.skillLeft > 0) {
            st.skillLeft -= 1;
            for (let i = 0; i < ctx.count(); i++) {
              if (!ctx.status(i, ASTRA_SKILL)) continue;
              if (st.skillLeft <= 0) ctx.removeStatus(i, ASTRA_SKILL);
              else setManualRemaining(ctx, i, ASTRA_SKILL, st.skillLeft);
            }
            ctx.touch(self);
          }
          if (st.sliceLeft > 0) {
            st.sliceLeft -= 1;
            if (st.sliceLeft <= 0) {
              st.slices = 0;
              ctx.removeStatus(self, ASTRA_SLICE);
            } else {
              const inst = ctx.status(self, ASTRA_SLICE);
              if (inst) {
                inst.remaining = st.sliceLeft;
                inst.stacks = st.slices;
              }
            }
            ctx.touch(self);
          }
          if (st.fieldTurns > 0) {
            st.fieldTurns -= 1;
            if (st.fieldTurns <= 0) closeField(ctx, self);
            else {
              setManualRemaining(ctx, self, ASTRA_FIELD, st.fieldTurns);
              for (let i = 0; i < ctx.count(); i++) {
                if (ctx.status(i, ASTRA_FIELD_VULN)) setManualRemaining(ctx, i, ASTRA_FIELD_VULN, st.fieldTurns);
              }
            }
          }
          break;
        }
        case 'waveStart': {
          if (st.fieldTurns > 0 && ctx.alive(self)) {
            const vuln = fieldVulnValue(ctx, self, char);
            for (const t of ctx.enemiesOf(self)) applyFieldVuln(ctx, self, t, vuln, st.fieldTurns);
          }
          break;
        }
        case 'memospriteSummon': {
          // Newly deployed allied memosprites inherit an active Skill buff (我方全體目標).
          if (st.skillLeft > 0 && ctx.def(event.master).side === 'ally') {
            applySkillBuff(ctx, self, event.unit, st.skillAtkBuff, st.skillLeft);
          }
          break;
        }
        case 'unitDown': {
          if (event.unit === self) {
            st.skillLeft = 0;
            st.slices = 0;
            st.sliceLeft = 0;
            st.fieldTurns = 0;
            for (let i = 0; i < ctx.count(); i++) {
              ctx.removeStatus(i, ASTRA_SKILL);
              ctx.removeStatus(i, ASTRA_FIELD_VULN);
              ctx.removeStatus(i, ASTRA_FIELD);
            }
            ctx.removeStatus(self, ASTRA_SLICE);
            ctx.touch(self);
          }
          break;
        }
        default:
          break;
      }
    },
  };
}

/**
 * Team aura for 耀嘉音 (attached to every allied character / summon by team.ts):
 *  - A3 不夜巡演: while holding 切分音, all ally targets deal +40% DMG.
 *  - E2: each 切分音 gives all ally targets +4% CRIT DMG (max 10 stacks / 40%).
 *  - E6: while the 結界 is active, all ally targets gain +20% all-type RES PEN.
 *  - Talent: each 切分音 makes Basic attacks deal +2.5%/+5.0% (talent level) more damage.
 * Only characters and deployed memosprites are valid "我方全體目標" recipients (non-memo summons excluded).
 */
export function astraTeamAura(): Module {
  const astraChar = getCharacter('1515');
  const eligible = (ctx: Ctx, self: number): boolean => {
    const d = ctx.def(self);
    return d.side === 'ally' && ctx.alive(self) && (!d.summon || d.memosprite === true);
  };
  return {
    id: 'aura:1515',
    name: '耀嘉音·不夜巡演',
    stats: (ctx, self) => {
      if (!eligible(ctx, self)) return undefined;
      const astra = findAstra(ctx);
      if (astra < 0 || !ctx.alive(astra)) return undefined;
      const st = astraState(ctx, astra);
      const res: Stats = {};
      if (st.slices > 0) {
        res.DMG_P = (res.DMG_P ?? 0) + 0.4;
        if ((ctx.def(astra).eidolon ?? 0) >= 2) res.CD = (res.CD ?? 0) + Math.min(ASTRA_SLICE_CAP, st.slices) * 0.04;
      }
      if ((ctx.def(astra).eidolon ?? 0) >= 6 && st.fieldTurns > 0) res.RES_PEN = (res.RES_PEN ?? 0) + 0.2;
      return Object.keys(res).length > 0 ? res : undefined;
    },
    modifyHit: (ctx, self, mods, target, hit) => {
      if (hit.kind !== 'basic' || !ctx.isEnemy(target) || !eligible(ctx, self) || !astraChar) return;
      const astra = findAstra(ctx);
      if (astra < 0 || !ctx.alive(astra)) return;
      const st = astraState(ctx, astra);
      if (st.slices <= 0) return;
      const tl = astrLv(ctx, astra, astraChar, 'talent');
      mods.dmgBoost += st.slices * sv(astraChar, 'talent', tl, 0);
    },
  };
}
