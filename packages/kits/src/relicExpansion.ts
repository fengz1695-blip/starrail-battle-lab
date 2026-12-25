import type { Ctx, Module, Stats } from '../../engine/src/index.ts';
import { relicSetCounts, type RelicLoadout } from '../../data/src/index.ts';
import { modState } from './helpers.ts';
import { certifiedBangerOf } from './elation.ts';
import { hasOwnSummon, isActiveSummon } from './relicConditions.ts';

function activeOwnSummons(ctx: Ctx, self: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.summon && d.master === self && isActiveSummon(ctx, i)) out.push(i);
  }
  return out;
}

function applyAllies(ctx: Ctx, self: number, id: string, name: string, stats: Stats | undefined, turns?: number, unique = false): void {
  for (const a of ctx.alliesOf(self)) {
    if (!ctx.alive(a)) continue;
    ctx.apply(a, { id, name, kind: 'buff', stats, turns, unique }, self);
  }
}

/** Out-of-combat panel SPD of `self` (character base + traces + relics + unconditional light cone SPD, excluding in-combat buffs/auras). */
function preCombatSpd(ctx: Ctx, self: number): number {
  const def = ctx.def(self);
  let spdP = (def.trace.SPD_P ?? 0) + (def.equipment.SPD_P ?? 0);
  let spdF = (def.trace.SPD_F ?? 0) + (def.trace.SPD_C ?? 0) + (def.equipment.SPD_F ?? 0) + (def.equipment.SPD_C ?? 0);
  for (const m of def.modules ?? []) {
    if (!m.id.startsWith('lc:')) continue;
    const st = m.stats?.(ctx, self);
    if (!st) continue;
    spdP += st.SPD_P ?? 0;
    spdF += (st.SPD_F ?? 0) + (st.SPD_C ?? 0);
  }
  return def.base.SPD * (1 + spdP) + spdF;
}

function removeFromAllies(ctx: Ctx, id: string): void {
  for (let i = 0; i < ctx.count(); i++) {
    const d = ctx.def(i);
    if (d.side === 'ally') ctx.removeStatus(i, id);
  }
}

const has4 = (loadout: RelicLoadout, id: string): boolean => (relicSetCounts(loadout).cavern[id] ?? 0) >= 4;
const has2 = (loadout: RelicLoadout, id: string): boolean => (relicSetCounts(loadout).cavern[id] ?? 0) >= 2;
const has2Planar = (loadout: RelicLoadout, id: string): boolean => (relicSetCounts(loadout).planar[id] ?? 0) >= 2;

/**
 * Extra cavern / planar set modules added in the relic-expansion pass. Sets whose mechanics rely on
 * Elation (歡愉度 / 歡愉傷害 / 笑點) or true memosprites are left documented as unmodeled unless a
 * faithful subset can be expressed with the current engine hooks (summons are used as an
 * approximation for 憶靈 where noted).
 */
export function extraRelicModules(loadout: RelicLoadout): Module[] {
  const mods: Module[] = [];

  // 101 Passerby of Wandering Cloud 4pc: at battle start recover 1 Skill Point.
  if (has4(loadout, '101')) {
    mods.push({
      id: 'set:101:4',
      name: '雲無留跡的過客 4件套',
      createState: () => ({ used: false }),
      on: (event, ctx, self) => {
        if (event.type !== 'battleStart') return;
        const st = modState<{ used: boolean }>(ctx, self, 'set:101:4');
        if (st.used) return;
        st.used = true;
        ctx.changeSp(1, self);
        ctx.note('雲無留跡的過客 4件套：戰鬥開始恢復 1 個戰技點');
      },
    });
  }

  // 103 Knight of Purity Palace 4pc: shields provided +20%.
  if (has4(loadout, '103')) {
    mods.push({
      id: 'set:103:4',
      name: '淨庭教宗的聖騎士 4件套',
      stats: () => ({ SHIELD_BOOST: 0.2 }),
    });
  }

  // 104 Hunter of Glacial Forest 4pc: after Ultimate CRIT DMG +25% for 2 turns.
  if (has4(loadout, '104')) {
    mods.push({
      id: 'set:104:4',
      name: '密林臥雪的獵人 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'ult' && event.unit === self) {
          ctx.apply(self, { id: 'set:104:cd', name: '獵人 4件套', kind: 'buff', stats: { CD: 0.25 }, turns: 2 }, self);
        }
      },
    });
  }

  // 105 Champion of Streetwise Boxing 4pc: after attacking or being attacked ATK +5% per stack (max 5).
  if (has4(loadout, '105')) {
    mods.push({
      id: 'set:105:4',
      name: '街頭出身的拳王 4件套',
      on: (event, ctx, self) => {
        if (event.type !== 'afterAttack') return;
        const wearerAttacked = event.unit === self;
        const wearerHit = ctx.def(event.unit).side !== ctx.def(self).side && event.targets.includes(self);
        if (!wearerAttacked && !wearerHit) return;
        const cur = ctx.status(self, 'set:105:atk')?.stacks ?? 0;
        if (cur >= 5) return;
        ctx.apply(self, { id: 'set:105:atk', name: '拳王', kind: 'buff', stats: { ATK_P: 0.05 }, maxStacks: 5 }, self);
      },
    });
  }

  // 107 Firesmith of Lava-Forging 4pc: Skill DMG +12%; after Ultimate the next attack's Fire DMG +12%.
  if (has4(loadout, '107')) {
    mods.push({
      id: 'set:107:4',
      name: '熔岩鍛鑄的火匠 4件套',
      createState: () => ({ nextFire: false }),
      modifyHit: (ctx, self, m, target, hit) => {
        if (!ctx.isEnemy(target) || hit.kind === 'dot' || hit.kind === 'break' || hit.kind === 'superBreak') return;
        if (hit.kind === 'skill') m.dmgBoost += 0.12;
        if (modState<{ nextFire: boolean }>(ctx, self, 'set:107:4').nextFire && hit.element === 'Fire') m.dmgBoost += 0.12;
      },
      on: (event, ctx, self) => {
        const st = modState<{ nextFire: boolean }>(ctx, self, 'set:107:4');
        if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult') st.nextFire = true;
        else if (event.type === 'afterAttack' && event.unit === self && st.nextFire) st.nextFire = false;
      },
    });
  }

  // 109 Band of Sizzling Thunder 4pc: casting Skill grants ATK +20% for 1 turn.
  if (has4(loadout, '109')) {
    mods.push({
      id: 'set:109:4',
      name: '激奏雷電的樂團 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'abilityStart' && event.unit === self && event.kind === 'skill') {
          ctx.apply(self, { id: 'set:109:atk', name: '樂團 4件套', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 2 }, self);
        }
      },
    });
  }

  // 112 Wastelander of Banditry Desert 4pc: CR +10% vs debuffed targets, CRIT DMG +20% vs imprisoned targets.
  if (has4(loadout, '112')) {
    mods.push({
      id: 'set:112:4',
      name: '盜匪荒漠的廢土客 4件套',
      modifyHit: (ctx, _self, m, target) => {
        if (!ctx.isEnemy(target)) return;
        const statuses = ctx.unit(target).statuses;
        if (statuses.some((s) => s.kind === 'debuff' || s.kind === 'dot' || s.kind === 'control')) m.critRate += 0.1;
        if (statuses.some((s) => s.control === 'imprison')) m.critDmg += 0.2;
      },
    });
  }

  // 113 Longevous Disciple 4pc: after being attacked or having HP consumed by an ally, CR +8% for 2 turns (max 2 stacks).
  if (has4(loadout, '113')) {
    interface Frame { actor: number; hp: number; hit: boolean }
    interface St { frames: Frame[] }
    const applyCr = (ctx: Ctx, self: number): void => {
      ctx.apply(self, { id: 'set:113:cr', name: '蒔者', kind: 'buff', stats: { CR: 0.08 }, maxStacks: 2, turns: 2 }, self);
    };
    mods.push({
      id: 'set:113:4',
      name: '寶命長存的蒔者 4件套',
      createState: (): St => ({ frames: [] }),
      on: (event, ctx, self) => {
        const st = modState<St>(ctx, self, 'set:113:4');
        if (event.type === 'abilityStart') {
          st.frames.push({ actor: event.unit, hp: ctx.unit(self).hp, hit: false });
          return;
        }
        if (event.type === 'afterAttack' && ctx.def(event.unit).side === 'enemy' && event.targets.includes(self)) {
          const top = st.frames[st.frames.length - 1];
          if (top && !top.hit) {
            top.hit = true;
            applyCr(ctx, self);
          }
          return;
        }
        if (event.type === 'damage' && event.target === self && event.amount > 0 && event.source >= 0 && ctx.def(event.source).side === 'enemy') {
          const top = st.frames[st.frames.length - 1];
          if (top && top.hit) return;
          if (top) top.hit = true;
          applyCr(ctx, self);
          return;
        }
        if (event.type === 'abilityEnd') {
          const frame = st.frames.pop();
          if (!frame || frame.hit || !ctx.alive(self)) return;
          if (ctx.unit(self).hp < frame.hp - 1e-6) applyCr(ctx, self);
        }
      },
    });
  }

  // 118 Watchmaker, Master of Dream Machinations 4pc: after an Ultimate on an ally, all allies BE +30% for 2 turns.
  if (has4(loadout, '118')) {
    mods.push({
      id: 'set:118:4',
      name: '機心戲夢的鐘錶匠 4件套',
      createState: () => ({ enemyHit: false }),
      on: (event, ctx, self) => {
        const st = modState<{ enemyHit: boolean }>(ctx, self, 'set:118:4');
        if (event.type === 'abilityStart' && event.unit === self) st.enemyHit = false;
        else if (event.type === 'afterHit' && event.source === self && ctx.isEnemy(event.target)) st.enemyHit = true;
        else if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult' && !st.enemyHit) {
          applyAllies(ctx, self, 'set:118:be', '鐘錶匠 4件套', { BE: 0.3 }, 2, true);
        }
      },
    });
  }

  // 120 Wind-Soaring Valorous 4pc: FUA grants Ultimate DMG +36% for 1 turn.
  if (has4(loadout, '120')) {
    mods.push({
      id: 'set:120:4',
      name: '風舉雲飛的勇烈 4件套',
      modifyHit: (ctx, self, m, target, hit) => {
        if (!ctx.isEnemy(target) || hit.kind !== 'ult') return;
        if (ctx.status(self, 'set:120:ult') !== undefined) m.dmgBoost += 0.36;
      },
      on: (event, ctx, self) => {
        if (event.type === 'afterAttack' && event.unit === self && event.kind === 'fua') {
          ctx.apply(self, { id: 'set:120:ult', name: '勇烈', kind: 'buff', turns: ctx.st.current === self ? 2 : 1 }, self);
        }
      },
    });
  }

  // 121 Sacerdos' Relived Ordeal 4pc: ally-targeted Skill/Ultimate grants target CD +18% for 2 turns (max 2 stacks).
  if (has4(loadout, '121')) {
    const grant = (ctx: Ctx, self: number, targets: number[]): void => {
      if (targets.length !== 1) return;
      const t = targets[0];
      if (!ctx.alive(t) || ctx.def(t).side !== 'ally' || ctx.def(t).summon) return;
      ctx.apply(t, { id: 'set:121:cd', name: '司鐸 4件套', kind: 'buff', stats: { CD: 0.18 }, maxStacks: 2, turns: 2 }, self);
    };
    mods.push({
      id: 'set:121:4',
      name: '重循苦旅的司鐸 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'skill' && event.unit === self) grant(ctx, self, event.targets);
        else if (event.type === 'ult' && event.unit === self) grant(ctx, self, event.targets);
      },
    });
  }

  // 122 Scholar Lost in Erudition 4pc: Skill/Ultimate DMG +20%; next Skill after Ultimate +25% more.
  if (has4(loadout, '122')) {
    mods.push({
      id: 'set:122:4',
      name: '識海迷墜的學者 4件套',
      createState: () => ({ nextSkill: false }),
      modifyHit: (ctx, self, m, target, hit) => {
        if (!ctx.isEnemy(target) || (hit.kind !== 'skill' && hit.kind !== 'ult')) return;
        m.dmgBoost += 0.2;
        if (hit.kind === 'skill' && modState<{ nextSkill: boolean }>(ctx, self, 'set:122:4').nextSkill) m.dmgBoost += 0.25;
      },
      on: (event, ctx, self) => {
        if (event.type !== 'abilityEnd' || event.unit !== self) return;
        const st = modState<{ nextSkill: boolean }>(ctx, self, 'set:122:4');
        if (event.kind === 'ult') st.nextSkill = true;
        else if (event.kind === 'skill') st.nextSkill = false;
      },
    });
  }

  // 123 Hero of Triumphant Song 4pc: while own summon/memosprite is active SPD +6%; when it attacks, wearer+summon CD +30% for 2 turns.
  if (has4(loadout, '123')) {
    mods.push({
      id: 'set:123:4',
      name: '凱歌祝捷的英豪 4件套',
      stats: (ctx, self) => (hasOwnSummon(ctx, self) ? { SPD_P: 0.06 } : undefined),
      on: (event, ctx, self) => {
        if (event.type !== 'afterAttack') return;
        if (!hasOwnSummon(ctx, self)) return;
        const unitDef = ctx.def(event.unit);
        const isSummonAttack = (unitDef.summon && unitDef.master === self) || (event.unit === self && event.kind === 'fua');
        if (!isSummonAttack) return;
        ctx.apply(self, { id: 'set:123:cd', name: '英豪 4件套', kind: 'buff', stats: { CD: 0.3 }, turns: 2 }, self);
        for (const s of activeOwnSummons(ctx, self)) {
          ctx.apply(s, { id: 'set:123:cd', name: '英豪 4件套', kind: 'buff', stats: { CD: 0.3 }, turns: 2 }, self);
        }
      },
    });
  }

  // 124 Poet of Mourning Collapse 4pc: pre-combat SPD < 110 / < 95 grants CR +20% / +32% to wearer and own memosprite.
  if (has4(loadout, '124')) {
    mods.push({
      id: 'set:124:4',
      name: '哀歌覆國的詩人 4件套',
      createState: () => ({ cr: 0 }),
      on: (event, ctx, self) => {
        if (event.type === 'battleStart') {
          const spd = preCombatSpd(ctx, self);
          const cr = spd < 95 ? 0.32 : spd < 110 ? 0.2 : 0;
          modState<{ cr: number }>(ctx, self, 'set:124:4').cr = cr;
          if (cr <= 0) return;
          ctx.apply(self, { id: 'set:124:cr', name: '詩人 4件套', kind: 'buff', stats: { CR: cr } }, self);
          for (const s of activeOwnSummons(ctx, self)) {
            ctx.apply(s, { id: 'set:124:cr', name: '詩人 4件套', kind: 'buff', stats: { CR: cr } }, self);
          }
        } else if (event.type === 'memospriteSummon' && event.master === self) {
          const cr = modState<{ cr: number }>(ctx, self, 'set:124:4').cr;
          if (cr > 0) ctx.apply(event.unit, { id: 'set:124:cr', name: '詩人 4件套', kind: 'buff', stats: { CR: cr } }, self);
        }
      },
    });
  }

  // 125 Venerable Valkyrie of the Sun 4pc: healing another ally grants 甘霖 (once per turn): SPD +6%, team CD +15% for 2 turns.
  if (has4(loadout, '125')) {
    mods.push({
      id: 'set:125:4',
      name: '烈陽驚雷的女武神 4件套',
      createState: () => ({ lastTurn: -1 }),
      on: (event, ctx, self) => {
        if (event.type !== 'heal' || event.amount <= 0) return;
        const st = modState<{ lastTurn: number }>(ctx, self, 'set:125:4');
        if (st.lastTurn === ctx.st.turnSeq) return;
        const targetDef = ctx.def(event.target);
        if (targetDef.side !== 'ally') return;
        if (event.target === self || targetDef.master === self) return;
        const srcDef = event.source >= 0 ? ctx.def(event.source) : undefined;
        if (!(event.source === self || srcDef?.master === self)) return;
        st.lastTurn = ctx.st.turnSeq;
        ctx.apply(self, { id: 'set:125:dew', name: '甘霖', kind: 'buff', stats: { SPD_P: 0.06 }, turns: 2 }, self);
        applyAllies(ctx, self, 'set:125:cd', '女武神 4件套', { CD: 0.15 }, 2, true);
      },
    });
  }

  // 126 Captain in the Storm 4pc: targeted by another ally's Skill/Ult stacks 助力 (max 2); wearer Ult spends 2 for ATK +48% 1 turn.
  if (has4(loadout, '126')) {
    interface CapFrame { actor: number; kind: string; explicitSelf: boolean; hitEnemy: boolean; touchedSelf: boolean }
    mods.push({
      id: 'set:126:4',
      name: '惡海逐波的船長 4件套',
      createState: () => ({ frames: [] as CapFrame[] }),
      on: (event, ctx, self) => {
        const st = modState<{ frames: CapFrame[] }>(ctx, self, 'set:126:4');
        if (event.type === 'abilityStart') {
          st.frames.push({ actor: event.unit, kind: event.kind, explicitSelf: false, hitEnemy: false, touchedSelf: false });
          return;
        }
        if ((event.type === 'skill' || event.type === 'ult') && event.unit !== self && ctx.def(event.unit).side === 'ally' && event.targets.includes(self)) {
          const top = st.frames[st.frames.length - 1];
          if (top) top.explicitSelf = true;
          return;
        }
        if (event.type === 'afterHit' && ctx.isEnemy(event.target)) {
          const top = st.frames[st.frames.length - 1];
          if (top && event.source === top.actor) top.hitEnemy = true;
          return;
        }
        if (
          (event.type === 'statusApplied' && event.target === self && event.source !== self) ||
          (event.type === 'heal' && event.target === self && event.source !== self) ||
          (event.type === 'shieldApplied' && event.target === self && event.source !== self)
        ) {
          const top = st.frames[st.frames.length - 1];
          if (top && event.source === top.actor) top.touchedSelf = true;
          return;
        }
        if (event.type === 'abilityEnd') {
          const frame = st.frames.pop();
          if (
            frame &&
            frame.actor !== self &&
            ctx.def(frame.actor).side === 'ally' &&
            !ctx.def(frame.actor).summon &&
            (frame.kind === 'skill' || frame.kind === 'ult') &&
            (frame.explicitSelf || (!frame.hitEnemy && frame.touchedSelf))
          ) {
            if ((ctx.status(self, 'set:126:assist')?.stacks ?? 0) < 2) {
              ctx.apply(self, { id: 'set:126:assist', name: '助力', kind: 'buff', maxStacks: 2 }, self);
            }
          }
          return;
        }
        if (event.type === 'ult' && event.unit === self) {
          const stacks = ctx.status(self, 'set:126:assist')?.stacks ?? 0;
          if (stacks >= 2) {
            ctx.removeStatus(self, 'set:126:assist');
            ctx.apply(self, { id: 'set:126:atk', name: '船長', kind: 'buff', stats: { ATK_P: 0.48 }, turns: ctx.st.current === self ? 2 : 1 }, self);
          }
        }
      },
    });
  }

  // 127 The Wondrous BananAmusement Park 4pc (cavern): after basic/skill with summon active, wearer+summon Max HP +24% and team DMG +15%, until after next basic/skill.
  if (has4(loadout, '127')) {
    mods.push({
      id: 'set:127:4',
      name: '再創天地的救世主 4件套',
      on: (event, ctx, self) => {
        if (event.type !== 'abilityEnd' || event.unit !== self || (event.kind !== 'basic' && event.kind !== 'skill')) return;
        removeFromAllies(ctx, 'set:127:dmg');
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).side === 'ally') ctx.removeStatus(i, 'set:127:hp');
        }
        if (!hasOwnSummon(ctx, self)) return;
        ctx.apply(self, { id: 'set:127:hp', name: '救世主', kind: 'buff', stats: { HP_P: 0.24 }, durationLabel: '至下次普攻或戰技後' }, self);
        for (const s of activeOwnSummons(ctx, self)) {
          ctx.apply(s, { id: 'set:127:hp', name: '救世主', kind: 'buff', stats: { HP_P: 0.24 }, durationLabel: '至下次普攻或戰技後' }, self);
        }
        applyAllies(ctx, self, 'set:127:dmg', '救世主 4件套', { DMG_P: 0.15 });
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).side === 'ally' && ctx.status(i, 'set:127:dmg')) {
            const inst = ctx.status(i, 'set:127:dmg')!;
            inst.durationLabel = '至下次普攻或戰技後';
          }
        }
      },
    });
  }

  // 128 自匿星芒的隱士: shield boost 2pc +10%, 4pc +12% (total 22%).
  if (has2(loadout, '128')) {
    const four = has4(loadout, '128');
    mods.push({
      id: 'set:128:shield',
      name: '自匿星芒的隱士',
      stats: () => ({ SHIELD_BOOST: four ? 0.22 : 0.1 }),
    });
  }

  // 129 功勳閃耀的魔法少女 4pc: wearer & memosprite Elation DMG ignores 10% DEF + 1% per 5 cumulative Punchlines gained (max 10 stacks = 20%).
  if (has4(loadout, '129')) {
    const elationDefPen = (ctx: Ctx): number => 0.1 + 0.01 * Math.min(10, Math.floor((ctx.st.totalPunchlines ?? 0) / 5));
    mods.push({
      id: 'set:129:4',
      name: '功勳閃耀的魔法少女 4件套',
      modifyHit: (ctx, _self, m, target, hit) => {
        if (ctx.isEnemy(target) && hit.kind === 'elation') m.defIgnore += elationDefPen(ctx);
      },
      modifyMemospriteHit: (ctx, _self, _memo, m, target, hit) => {
        if (ctx.isEnemy(target) && hit.kind === 'elation') m.defIgnore += elationDefPen(ctx);
      },
    });
  }

  // 130 應天涉遠的卜者 4pc: pre-combat SPD ≥ 120 / 160 grants CR +10% / +18%; first Elation Skill cast grants all allies ELATION +10% (non-stackable).
  if (has4(loadout, '130')) {
    mods.push({
      id: 'set:130:4',
      name: '應天涉遠的卜者 4件套',
      createState: () => ({ castOnce: false }),
      on: (event, ctx, self) => {
        if (event.type === 'battleStart') {
          const spd = preCombatSpd(ctx, self);
          const cr = spd >= 160 ? 0.18 : spd >= 120 ? 0.1 : 0;
          if (cr > 0) ctx.apply(self, { id: 'set:130:cr', name: '卜者 4件套', kind: 'buff', stats: { CR: cr } }, self);
        } else if (event.type === 'elationSkill' && event.unit === self) {
          const st = modState<{ castOnce: boolean }>(ctx, self, 'set:130:4');
          if (!st.castOnce) {
            st.castOnce = true;
            applyAllies(ctx, self, 'set:130:elation', '卜者·全隊', { ELATION: 0.1 }, undefined, true);
          }
        }
      },
    });
  }

  // 131 The Wondrous BananAmusement Park? 131 星如我見的領航員 4pc: stacks of Skill/Ultimate DMG +18% (max 3).
  if (has4(loadout, '131')) {
    mods.push({
      id: 'set:131:4',
      name: '星如我見的領航員 4件套',
      createState: () => ({ stacks: 0 }),
      modifyHit: (ctx, self, m, target, hit) => {
        if (!ctx.isEnemy(target) || (hit.kind !== 'skill' && hit.kind !== 'ult')) return;
        const n = modState<{ stacks: number }>(ctx, self, 'set:131:4').stacks;
        if (n > 0) m.dmgBoost += 0.18 * n;
      },
      on: (event, ctx, self) => {
        const st = modState<{ stacks: number }>(ctx, self, 'set:131:4');
        const add = (n: number) => { st.stacks = Math.max(0, Math.min(3, st.stacks + n)); };
        if (event.type === 'battleStart') add(1);
        else if (event.type === 'abilityStart' && event.unit === self && event.kind === 'skill') add(1);
        else if (event.type === 'turnStart' && event.unit === self) add(-1);
        else if (event.type === 'abilityEnd' && event.unit === self && event.kind === 'ult') add(-1);
      },
    });
  }

  // 132 叩問天工的名冶 4pc: CD +28% vs DEF-reduced enemies; applying a DEF-reduction debuff grants team 助燃 +15% DMG 2 turns.
  if (has4(loadout, '132')) {
    mods.push({
      id: 'set:132:4',
      name: '叩問天工的名冶 4件套',
      modifyHit: (ctx, _self, m, target) => {
        if (!ctx.isEnemy(target)) return;
        if (ctx.unit(target).statuses.some((s) => (s.stats?.DEF_P ?? 0) < 0)) m.critDmg += 0.28;
      },
      on: (event, ctx, self) => {
        if (event.type !== 'statusApplied' || event.source !== self || !ctx.isEnemy(event.target)) return;
        const st = ctx.status(event.target, event.id);
        if (!st || (st.kind !== 'debuff' && st.kind !== 'dot' && st.kind !== 'control')) return;
        if (!((st.stats?.DEF_P ?? 0) < 0)) return;
        applyAllies(ctx, self, 'set:132:burn', '助燃', { DMG_P: 0.15 }, 2, true);
      },
    });
  }

  // 133 戲夢點星的伶人 4pc: Skill/Ult targeting one other ally grants target ELATION +16% for 3 turns; if wearer holds ≥10 Certified Banger, also grants all allies CD +12% for 3 turns.
  if (has4(loadout, '133')) {
    const grant = (ctx: Ctx, self: number, targets: number[]): void => {
      if (targets.length !== 1) return;
      const t = targets[0];
      if (t === self || !ctx.alive(t) || ctx.def(t).side !== 'ally' || ctx.def(t).summon) return;
      ctx.apply(t, { id: 'set:133:elation', name: '伶人·歡愉', kind: 'buff', stats: { ELATION: 0.16 }, turns: 3 }, self);
      if (certifiedBangerOf(ctx, self) >= 10) {
        applyAllies(ctx, self, 'set:133:cd', '伶人·全隊', { CD: 0.12 }, 3);
      }
    };
    mods.push({
      id: 'set:133:4',
      name: '戲夢點星的伶人 4件套',
      on: (event, ctx, self) => {
        if (event.type === 'skill' && event.unit === self) grant(ctx, self, event.targets);
        else if (event.type === 'ult' && event.unit === self) grant(ctx, self, event.targets);
      },
    });
  }

  // 134 貪噬禁果的異端 4pc: Basic ATK DMG +36%; using Basic ATK grants ATK +20% for 2 turns.
  if (has4(loadout, '134')) {
    mods.push({
      id: 'set:134:4',
      name: '貪噬禁果的異端 4件套',
      modifyHit: (_ctx, _self, m, _target, hit) => {
        if (hit.kind === 'basic') m.dmgBoost += 0.36;
      },
      on: (event, ctx, self) => {
        if (event.type === 'abilityStart' && event.unit === self && event.kind === 'basic') {
          ctx.apply(self, { id: 'set:134:atk', name: '異端 4件套', kind: 'buff', stats: { ATK_P: 0.2 }, turns: 2 }, self);
        }
      },
    });
  }

  // 324 天國@直播頻道 2pc: spending ≥3 Skill Points in the same turn grants CRIT DMG +32% for 3 turns.
  if (has2Planar(loadout, '324')) {
    mods.push({
      id: 'set:324:2',
      name: '天國@直播頻道 2件套',
      createState: () => ({ turn: -1, spent: 0, triggered: false }),
      on: (event, ctx, self) => {
        if (event.type !== 'sp' || event.delta >= 0 || event.unit !== self) return;
        const st = modState<{ turn: number; spent: number; triggered: boolean }>(ctx, self, 'set:324:2');
        if (st.turn !== ctx.st.turnSeq) {
          st.turn = ctx.st.turnSeq;
          st.spent = 0;
          st.triggered = false;
        }
        st.spent += -event.delta;
        if (!st.triggered && st.spent >= 3) {
          st.triggered = true;
          ctx.apply(self, { id: 'set:324:cd', name: '天國@直播頻道', kind: 'buff', stats: { CD: 0.32 }, turns: 3 }, self);
        }
      },
    });
  }

  return mods;
}
