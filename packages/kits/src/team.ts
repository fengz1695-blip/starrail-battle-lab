import type { Battle, BattleOptions, Kit, Module, Rules, Stats, UnitDef } from '../../engine/src/index.ts';
import { addStats, createBattle } from '../../engine/src/index.ts';
import { elationLevelBaseDamage, getCharacter, getEnemy, getEnemySkillSet, getLightCone, relicPieceStats, relicSetCounts, relicSetStats, relicStats, scalingParam, skillLevel, type CharacterData, type EndgameFictionStage, type EndgameMocStage, type RelicLoadout } from '../../data/src/index.ts';
import { TEAM_FEATURE_MODULES, TEAM_SUMMON_BUILDERS } from './registry.ts';

export const JY_TALENT_LL_ID = 'jingyuan-ll';

function teamFeature<T>(characterId: string, exportName: string): T {
  const value = TEAM_FEATURE_MODULES[characterId]?.[exportName];
  if (value === undefined) throw new Error(`角色 ${characterId} 的队伍扩展 ${exportName} 尚未加载；请先调用 loadCharacterKits()`);
  return value as T;
}

const ROBIN_SUMMER_MEMO_KINDS = ['bessie', 'jumi', 'paddy'] as const;
const CASTORICE_NEWBUD_CAP = 34000;
import { hasAnyShield, modState, sv } from './helpers.ts';
import { buildEnemyUnit, type EnemyBuildOptions } from './enemies.ts';
import { lightConeModules, lightConeStaticStats, relicModules } from './equipment.ts';
import { ahaCountdownDef, ELATION_TRACE_BONUS, getAhaAscension } from './elation.ts';
import { applyScenarioEnvironment, type ScenarioEffectEntry } from './scenarioEffects.ts';
import { endgameStageOf, type DoomOptions, type FictionOptions, type PeakOptions, type ScenarioContext } from './scenarioEndgame.ts';
import { peakScenarioLimits } from './scenarioPeak.ts';
import { KIT_BUILDERS, SUPPORTED_CHARACTER_IDS } from './registry.ts';

export interface AllyBuildConfig {
  characterId: string;
  /** 0–6. */
  eidolon?: number;
  /** 奇緣星魂 (7th eidolon node); only available for characters whose data has it. */
  extraEidolon?: boolean;
  /** 角色加強 (enhanced version of the kit); only available for characters whose data has it. */
  enhanced?: boolean;
  skillLevels?: { basic?: number; skill?: number; ult?: number; talent?: number };
  lightConeId?: string | null;
  /** 1–5. */
  superimposition?: number;
  relics?: RelicLoadout;
  technique?: boolean;
  name?: string;
}

export interface EnemyConfig extends EnemyBuildOptions {
  count?: number;
  wave?: number;
}

export interface ScenarioConfig {
  name?: string;
  /** Endgame mode; Memory of Chaos resets cycles at each wave. */
  mode?: 'moc' | 'fiction' | 'doom' | 'peak';
  /**
   * Season (the hsr-trend season id, which equals the game's group id) and stage key of the loaded
   * node. They select the crawled stage row, the source of the numbers the effect texts leave out
   * (記憶紊流 damage ratios, 【堅防守備】 holders, cycle limits, 異相仲裁 stage mechanics).
   */
  seasonId?: string | number;
  stageId?: string | number;
  /**
   * Cycle limit of the timed challenge. Defaults to the stage row (MoC ChallengeCountDown, PF
   * TurnLimit) or to the mode constants of 異相仲裁; 0 or undefined leaves the battle unlimited.
   */
  cycleLimit?: number;
  /** Action-value budget of the first / of each later cycle (異相仲裁 lengthens the first one; the value is not in the crawl). */
  firstCycleAv?: number;
  laterCycleAv?: number;
  /** Flat DMG bonus / reduction / SPD for every ally (stage buffs). */
  allyDmgBoost?: number;
  allyDmgReduction?: number;
  allySpdBonus?: number;
  /** Multipliers and bonuses applied to every enemy. */
  enemyHpMult?: number;
  enemyAtkMult?: number;
  enemyDmgBoost?: number;
  enemyDmgReduction?: number;
  /** Selected endgame season effects; only explicitly scripted entries are applied. */
  effects?: ScenarioEffectEntry[];
  /** `'none'` leaves 記憶紊流 at counting segments without the inferred max-HP damage. */
  turbulenceDamage?: 'byRank' | 'none';
  fiction?: FictionOptions;
  doom?: DoomOptions;
  peak?: PeakOptions;
}

export interface SimConfig {
  team: AllyBuildConfig[];
  enemies: EnemyConfig[];
  scenario?: ScenarioConfig;
}

/**
 * Universal rules used by the simulator: the break-damage formula verified against the
 * community optimizer, and the per-element weakness-break effects (community-documented values;
 * see docs/VALIDATION.md "unverified constants").
 */
export const SIM_RULES: Partial<Rules> = {
  cycleAv: 10000,
  maxSp: 5,
  basicEnergyFew: 20,
  basicEnergyMany: 20,
  basicManyTargets: 3,
  ultEnergy: 5,
  hitEnergy: 10,
  killEnergy: 10,
  techniqueEnergy: 0,
  breakDelay: 0.25,
  nonWeaknessToughnessFactor: 0,
  breakHitUniversal: 0.9,
  elationBase: elationLevelBaseDamage,
  breakElementScaling: { Physical: 2, Fire: 2, Ice: 1, Lightning: 1, Wind: 1.5, Quantum: 0.5, Imaginary: 0.5 },
  breakEffects: {
    // Official 4.x break effects (see VALIDATION §5 item 34).
    Physical: { dotTurns: 2, bleedHpRatioNormal: 0.16, bleedHpRatioElite: 0.07, bleedToughnessCapMul: 2 },
    Fire: { dotTurns: 2, levelDotMul: 1.0 },
    Ice: { control: 'frozen', controlTurns: 1, freezeBreakMul: 1.0 },
    Lightning: { dotTurns: 2, levelDotMul: 2.0 },
    Wind: { dotTurns: 2, levelDotMul: 1.0, eliteStacks: 3, dotMaxStacks: 5 },
    Quantum: { extraDelay: 0.2, delayScaleWithBe: true, control: 'entangle', controlTurns: 1, entangleTurns: 1, entangleMul: 0.6, entangleMaxStacks: 5 },
    Imaginary: { extraDelay: 0.3, delayScaleWithBe: true, control: 'imprison', controlTurns: 1, spdDebuff: 0.1, spdTurns: 1 },
  },
};

/** Base taunt weight by Path (community-documented aggro values): Defense 150, Destruction 125, Hunt/Erudition 75. */
const TAUNT_BY_PATH: Record<string, number> = {
  Preservation: 1.5,
  Destruction: 1.25,
  Hunt: 0.75,
  Erudition: 0.75,
  Harmony: 1,
  Nihility: 1,
  Abundance: 1,
  Remembrance: 1,
  Elation: 1,
};

/** Technique categories that differ from the automatic text classification. */
export const TECHNIQUE_TYPE_OVERRIDE: Record<string, 'attack' | 'field' | 'buff'> = {
  '1102': 'attack', // 隱身攻擊進戰才生效：立即進入增幅
  '1108': 'attack', // 盲從：主動攻擊被盲從的敵人進戰才觸發全體延後 25%
  '1213': 'attack', // 掣空如虹 enters 蟠躍 and only triggers when DHIL himself initiates the battle
  '1223': 'attack', // 隱身：魅力狀態下由貊澤主動攻擊進戰才獲得增傷
  '1207': 'attack', // 雲鳶逐風：衝刺狀態下主動攻擊進戰才獲得鳴弦號令
  '1302': 'attack', // 純粹高潔宣言：攻擊被暈眩敵人進戰才觸發全體傷害與回能
  '1310': 'attack', // Δ指令-焦土隕擊：下落攻擊進戰才附加火弱點並造成全體火傷
  '1314': 'attack', // 獵手的視界：攻擊盲從敵人進戰才觸發全體傷害與當品
  '1225': 'attack', // 攻擊暈眩敵人進戰才觸發自身拉條 40% 與全體防禦降低
  '1317': 'attack', // 忍法•亂披奧義：攻擊敵人進戰才觸發削韌與擊破傷害
  '1404': 'attack', // 折戟臣服的監牢：主動攻擊被震懾敵人進戰才觸發全體傷害、嘲諷與 50 充能
  '1402': 'attack', // 披星百裂：主動攻擊進戰才召喚衣匠、回 30 能並攻擊全體
  '1407': 'attack', // 悲鳴，賜死之先聲：主動攻擊進戰才召喚死龍、展開遺世冥域並消耗全體生命
  '1405': 'buff', // 瞳扉之彩：非領域互斥秘技；我方主動攻擊被恐懼的敵人進戰後為敵方添加攻擊者屬性弱點
  '1406': 'attack', // 穿靴子的貓：主動攻擊進戰才觸發全體量子傷害與紀錄值
  '1414': 'buff', // 地坼：非領域互斥秘技，進入戰鬥時自動對【同袍】施放 1 次無消耗戰技
  '1501': 'attack', // 流量變現：主動攻擊被封鎖敵人進戰才觸發全體火傷與恢復 2 點戰技點
  '1504': 'attack', // 吃吧，可憎的手：主動攻擊被暈眩敵人進戰才觸發全體雷傷與充能
  '1507': 'attack', // 十方無赦：主動攻擊進戰才觸發全體嘲諷與減傷
  '1510': 'attack', // 拓星巡航：主動攻擊進戰才生效，每個波次開始時立即施放 1 次戰技
  '1408': 'attack', // 終結之始：主動攻擊進戰才觸發全體傷害與全隊增益
  '1505': 'attack', // 落英•散者皆憶：主動攻擊進戰才觸發全體物理傷害與 20 好活當賞
  '1513': 'attack', // 於靜水掀起風浪：主動攻擊敵人進戰才觸發全體量子傷害、2 熱意與 20 好活當賞
  '1514': 'attack', // 狩獵巡遊：主動攻擊敵人進入戰鬥才獲得咬合力、回能與全體冰傷
};


export function effectiveTechniqueType(charId: string, rawType: string | undefined): 'attack' | 'field' | 'buff' {
  return TECHNIQUE_TYPE_OVERRIDE[charId] ?? (rawType === 'attack' || rawType === 'field' || rawType === 'buff' ? rawType : 'buff');
}

export function buildAllyUnit(cfg: AllyBuildConfig, index: number): UnitDef {
  const char = getCharacter(cfg.characterId);
  if (!char) throw new Error(`未知角色 ${cfg.characterId}`);
  const builder = KIT_BUILDERS[char.id];
  if (!builder) throw new Error(`角色「${char.name}」(${char.id}) 的戰鬥行為尚未建模。已支援：${SUPPORTED_CHARACTER_IDS.join(', ')}`);
  const kit = builder(char);
  const equipment: Stats = {};
  const modules: Module[] = [];
  const lc = getLightCone(cfg.lightConeId);
  if (lc && lc.path === char.path) {
    // Off-path light cones still contribute base stats, but their passive only activates on a matching Path.
    modules.push(...lightConeModules(lc, cfg.superimposition ?? 1));
  }
  const relics = cfg.relics ?? {};
  addStats(equipment, relicStats(relics));
  modules.push(...relicModules(relics));
  return {
    key: `${char.id}:${index}`,
    name: cfg.name ?? char.name,
    side: 'ally',
    order: index,
    element: char.element,
    level: 80,
    // Base stats for percentage scaling = character base + light cone base (flat relic/trace stats are added after %).
    base: {
      HP: char.stats.HP + (lc?.stats.HP ?? 0),
      ATK: char.stats.ATK + (lc?.stats.ATK ?? 0),
      DEF: char.stats.DEF + (lc?.stats.DEF ?? 0),
      SPD: char.stats.SPD,
    },
    // Every character has base 5% CRIT Rate / 50% CRIT DMG; traces and combat buffs add on top.
    trace: {
      ...char.traces,
      ...(ELATION_TRACE_BONUS[char.id] ? { ELATION: (char.traces.ELATION ?? 0) + ELATION_TRACE_BONUS[char.id] } : {}),
      CR: (char.traces.CR ?? 0) + char.stats['CRIT Rate'],
      CD: (char.traces.CD ?? 0) + char.stats['CRIT DMG'],
      AGGRO: TAUNT_BY_PATH[char.path] ?? 1,
    },
    equipment,
    // Castorice's 新蕊 cap is not in the generated data (maxSp holds a placeholder 120).
    // Cyrene's 追憶 caps at 27 (24 for the Ultimate, 12 in 往昔的漣漪); the generated maxSp holds 24.
    // 星神★阿哈: 願力 cap 10 (Ultimate at 8); the generated maxSp holds 8.
    maxEnergy: char.id === '1407' ? CASTORICE_NEWBUD_CAP : char.id === '1415' ? 27 : char.id === '1511' ? 10 : char.id === '1506' ? 300 : char.maxSp,
    kit,
    modules,
    technique: cfg.technique ?? true,
    techniqueType: effectiveTechniqueType(char.id, char.techniqueType),
    eidolon: cfg.eidolon ?? 0,
    extraEidolon: cfg.extraEidolon === true && char.extraEidolon !== null,
    enhanced: cfg.enhanced === true && char.enhanced !== null,
    skillLevels: cfg.skillLevels,
  };
}

/** Team-wide auras granted by having a character on the team while alive (bonus abilities). */
function teamAuraModules(team: AllyBuildConfig[]): Module[] {
  const ids = new Set(team.map((a) => a.characterId));
  const enh = (id: string): boolean => team.some((a) => a.characterId === id && a.enhanced === true);
  const out: Module[] = [];
  const aura = (ownerKitId: string, id: string, name: string, stats: Stats): Module => ({
    id,
    name,
    stats: (ctx) => {
      for (let i = 0; i < ctx.count(); i++) {
        if (ctx.def(i).kit.id === ownerKitId && ctx.alive(i)) return stats;
      }
      return undefined;
    },
  });
  if (ids.has('1101')) out.push(aura('char:1101', 'aura:1101', '軍勢', { DMG_P: 0.1 }));
  if (ids.has('1009')) out.push(aura('char:1009', 'aura:1009', '點燃', { Fire_DMG: 0.18 }));
  if (ids.has('1106')) out.push(aura('char:1106', 'aura:1106', '秘策', { EHR: 0.1 }));
  if (ids.has('1005')) {
    // E2 狂想者: team DoT +25% only when a Kafka with E2 is present (加強: +33%).
    const kafkaE2 = team.some((a) => a.characterId === '1005' && (a.eidolon ?? 0) >= 2);
    if (kafkaE2) out.push(aura('char:1005', 'aura:1005', '狂想者', { DOT_BOOST: enh('1005') ? 0.33 : 0.25 }));
    if (enh('1005')) {
      // 加強 A2 折磨: a target with Effect Hit Rate ≥75% gets +100% ATK (applied as a base multiplier on ATK-scaled hits).
      out.push({
        id: 'aura:1005e',
        name: '卡芙卡·折磨（加強）',
        modifyHit: (ctx, self, mods, target, hit) => {
          if (!ctx.isEnemy(target) || hit.kind === 'break' || !hit.scaling?.ATK) return;
          let k = -1;
          for (let i = 0; i < ctx.count(); i++) {
            if (ctx.def(i).kit.id === 'char:1005' && ctx.def(i).enhanced && ctx.alive(i)) {
              k = i;
              break;
            }
          }
          if (k < 0) return;
          const s = ctx.stats(self);
          if ((s.EHR ?? 0) < 0.75 - 1e-9) return;
          const atk = s.ATK ?? 0;
          if (atk <= 0) return;
          const baseAtk = ctx.def(self).base.ATK;
          mods.baseMult = (mods.baseMult ?? 1) * ((atk + baseAtk) / atk);
        },
      });
    }
  }
  // --- Ruan Mei (1303): 物體呼吸中 (all allies BE +20%), talent SPD buff for teammates, E2 ATK +40% vs broken ---
  if (ids.has('1303')) {
    const rmChar = getCharacter('1303')!;
    const findRm = (ctx: { count(): number; def(i: number): UnitDef; alive(i: number): boolean }): number => {
      for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === 'char:1303' && ctx.alive(i)) return i;
      return -1;
    };
    out.push({
      id: 'aura:1303',
      name: '阮•梅·分型的螺旋',
      stats: (ctx, self) => {
        const rm = findRm(ctx);
        if (rm < 0) return undefined;
        const res: Stats = { BE: 0.2 };
        const selfDef = ctx.def(self);
        // Non-memosprite summons (神君, 帳帳, 浮元, 龍靈, 鯊牙布) have fixed/independent action bars.
        if (self !== rm && (!selfDef.summon || selfDef.memosprite)) {
          const def = ctx.def(rm);
          const lvl = Math.min(15, skillLevel(rmChar, 'talent', def.skillLevels?.talent) + ((def.eidolon ?? 0) >= 3 ? 2 : 0));
          res.SPD_P = sv(rmChar, 'talent', lvl, 0);
        }
        return res;
      },
      modifyHit: (ctx, self, mods, target, hit) => {
        const rm = findRm(ctx);
        if (rm < 0 || (ctx.def(rm).eidolon ?? 0) < 2) return;
        if (!ctx.isEnemy(target) || !ctx.unit(target).broken) return;
        if (hit.kind === 'dot' || hit.kind === 'break') return;
        if (hit.baseOverride !== undefined || !hit.scaling?.ATK) return;
        // +40% ATK for this hit = ATK + 0.4 × base ATK; expressed as a base multiplier.
        const s = ctx.stats(self);
        const atk = s.ATK ?? 0;
        if (atk <= 0) return;
        const baseAtk = ctx.def(self).base.ATK;
        mods.baseMult = (mods.baseMult ?? 1) * ((atk + 0.4 * baseAtk) / atk);
      },
    });
  }
  // --- Robin (1309): 調性合頌 (all allies CD), 即興裝飾 (FUA CD +25% during Concerto) ---
  if (ids.has('1309')) {
    const robinChar = getCharacter('1309')!;
    out.push({
      id: 'aura:1309',
      name: '知更鳥·調性合頌',
      stats: (ctx) => {
        let robin = -1;
        for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === 'char:1309' && ctx.alive(i)) { robin = i; break; }
        if (robin < 0) return undefined;
        const def = ctx.def(robin);
        const lvl = Math.min(15, skillLevel(robinChar, 'talent', def.skillLevels?.talent) + ((def.eidolon ?? 0) >= 5 ? 2 : 0));
        return { CD: sv(robinChar, 'talent', lvl, 0) };
      },
      modifyHit: (ctx, _self, mods, _target, hit) => {
        if (hit.kind !== 'fua') return;
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).kit.id === 'char:1309' && ctx.alive(i) && ctx.status(i, 'robin:concerto')) {
            mods.critDmg += 0.25;
            break;
          }
        }
      },
    });
  }
  // --- Sparkle (1306): 夜想曲 (base: all allies ATK +15%, Quantum allies +5/15/30% by Quantum count; enhanced: ATK +45%, allies with the skill CD buff get +10% RES PEN) ---
  if (ids.has('1306')) {
    const sparkleEnh = enh('1306');
    out.push({
      id: 'aura:1306',
      name: '花火·夜想曲',
      stats: (ctx, self) => {
        let sparkleAlive = false;
        let quantum = 0;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.side !== 'ally' || d.summon || !ctx.alive(i)) continue;
          if (d.kit.id === 'char:1306') sparkleAlive = true;
          if (d.element === 'Quantum') quantum++;
        }
        if (!sparkleAlive) return undefined;
        if (sparkleEnh) {
          const res: Stats = { ATK_P: 0.45 };
          // 加強 A6: holding the skill's CRIT DMG buff grants all-type RES PEN +10%.
          if (ctx.status(self, 'sparkle:skill') !== undefined) res.RES_PEN = 0.1;
          return res;
        }
        if (ctx.def(self).element !== 'Quantum') return { ATK_P: 0.15 };
        const extra = quantum >= 3 ? 0.3 : quantum === 2 ? 0.15 : quantum === 1 ? 0.05 : 0;
        return { ATK_P: 0.15 + extra };
      },
    });
  }
  // --- Fu Xuan (1208): 避厄 (all allies take 18% less DMG while she is alive) + 六壬兆堪 (one control resist per matrix) ---
  if (ids.has('1208')) {
    const fxChar = getCharacter('1208')!;
    const findFx = (ctx: { count(): number; def(i: number): UnitDef; alive(i: number): boolean }): number => {
      for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === 'char:1208' && ctx.alive(i)) return i;
      return -1;
    };
    out.push({
      id: 'aura:1208',
      name: '符玄·避厄與六壬兆堪',
      stats: (ctx, _self) => {
        const fx = findFx(ctx);
        if (fx < 0) return undefined;
        const def = ctx.def(fx);
        const lvl = Math.min(15, skillLevel(fxChar, 'talent', def.skillLevels?.talent) + ((def.eidolon ?? 0) >= 3 ? 2 : 0));
        return { DMG_REDUCTION: sv(fxChar, 'talent', lvl, 0) };
      },
      immune: (ctx, _self, spec) => {
        if (spec.kind !== 'control') return false;
        const fx = findFx(ctx);
        if (fx < 0 || ctx.status(fx, 'fx:matrix') === undefined) return false;
        const state = modState<{ sixrenUsed: boolean; sixrenTurn: number }>(ctx, fx, 'char:1208');
        // 行跡·六壬兆堪: the first enemy action that tries to apply control is resisted for the whole action.
        if (state.sixrenUsed && state.sixrenTurn !== ctx.st.turnSeq) return false;
        if (!state.sixrenUsed || state.sixrenTurn !== ctx.st.turnSeq) {
          state.sixrenUsed = true;
          state.sixrenTurn = ctx.st.turnSeq;
          ctx.note('行跡·六壬兆堪：我方全體抵抗本次行動的控制類負面狀態');
        }
        return true;
      },
    });
  }
  // --- The Herta (1401): A4 視界外來信 (2+ Erudition → all allies CD +80%), E4 第十六把鑰匙 (Erudition SPD +12%) ---
  if (ids.has('1401')) {
    const eruditionIds = new Set(team.map((a) => a.characterId).filter((cid) => getCharacter(cid)?.path === 'Erudition'));
    if (eruditionIds.size >= 2) {
      out.push({
        id: 'aura:1401a4',
        name: '大黑塔·視界外來信',
        stats: (ctx) => {
          for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === 'char:1401' && ctx.alive(i)) return { CD: 0.8 };
          return undefined;
        },
      });
    }
    if (team.some((a) => a.characterId === '1401' && (a.eidolon ?? 0) >= 4)) {
      out.push({
        id: 'aura:1401e4',
        name: '大黑塔·第十六把鑰匙',
        stats: (ctx, self) => {
          const selfId = ctx.def(self).key.split(':')[0];
          if (getCharacter(selfId)?.path !== 'Erudition' || ctx.def(self).summon) return undefined;
          for (let i = 0; i < ctx.count(); i++) {
            const d = ctx.def(i);
            if (d.kit.id === 'char:1401' && ctx.alive(i) && (d.eidolon ?? 0) >= 4) return { SPD_P: 0.12 };
          }
          return undefined;
        },
      });
    }
  }
  // --- Huohuo (1217) E1: while 禳命 is active, all allies gain +12% SPD ---
  if (ids.has('1217')) {
    out.push({
      id: 'aura:1217',
      name: '藿藿·禳命',
      stats: (ctx, self) => {
        const sd = ctx.def(self);
        if (sd.summon && !sd.memosprite) return undefined;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1217' && ctx.alive(i) && (d.eidolon ?? 0) >= 1 && ctx.status(i, 'huo:renling') !== undefined) return { SPD_P: 0.12 };
        }
        return undefined;
      },
    });
  }
  // --- Black Swan (1307) enhanced A6 燭影朕兆: all allies deal +60% of Black Swan's EHR as DMG (max 72%) ---
  if (ids.has('1307') && enh('1307')) {
    out.push({
      id: 'aura:1307e',
      name: '黑天鵝·燭影朕兆（加強）',
      modifyHit: (ctx, _self, mods) => {
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1307' && d.enhanced && ctx.alive(i)) {
            const boost = Math.min(0.72, 0.6 * (ctx.stats(i).EHR ?? 0));
            if (boost > 0) mods.dmgBoost += boost;
            break;
          }
        }
      },
    });
  }
  // --- Jiaoqiu (1218) E1: allies deal +40% DMG to enemies afflicted with 燼煨 ---
  if (team.some((a) => a.characterId === '1218' && (a.eidolon ?? 0) >= 1)) {
    out.push({
      id: 'aura:1218e1',
      name: '椒丘·星魂1',
      modifyHit: (ctx, _self, mods, target) => {
        if (!ctx.isEnemy(target) || ctx.status(target, 'jq:embers') === undefined) return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1218' && ctx.alive(i) && (d.eidolon ?? 0) >= 1) {
            mods.dmgBoost += 0.4;
            break;
          }
        }
      },
    });
  }
  // --- Yukong (1207): 鳴弦號令 team ATK% (while holding stacks) + A4 遲彝 all-allies Imaginary DMG +12% ---
  if (ids.has('1207')) {
    const ykChar = getCharacter('1207')!;
    out.push({
      id: 'aura:1207',
      name: '馭空·鳴弦號令與遲彝',
      stats: (ctx) => {
        let yk = -1;
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).kit.id === 'char:1207' && ctx.alive(i)) {
            yk = i;
            break;
          }
        }
        if (yk < 0) return undefined;
        const res: Stats = { Imaginary_DMG: 0.12 };
        const state = modState<{ roar: number }>(ctx, yk, 'char:1207');
        if ((state.roar ?? 0) > 0) {
          const def = ctx.def(yk);
          const lvl = Math.min(15, skillLevel(ykChar, 'skill', def.skillLevels?.skill) + ((def.eidolon ?? 0) >= 3 ? 2 : 0));
          res.ATK_P = sv(ykChar, 'skill', lvl, 1);
        }
        return res;
      },
    });
  }
  // --- Lynx (1110) E2: a target holding Survival Response resists one debuff per survival application ---
  if (team.some((a) => a.characterId === '1110' && (a.eidolon ?? 0) >= 2)) {
    out.push({
      id: 'aura:1110e2',
      name: '玲可·星魂2',
      immune: (ctx, self, spec) => {
        if (spec.kind !== 'debuff' && spec.kind !== 'dot' && spec.kind !== 'control') return false;
        let lynx = -1;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1110' && ctx.alive(i) && (d.eidolon ?? 0) >= 2) {
            lynx = i;
            break;
          }
        }
        if (lynx < 0) return false;
        const survival = ctx.status(self, 'lynx:survival');
        if (!survival || survival.source !== lynx) return false;
        const state = modState<{ e2Ready?: Record<string, boolean> }>(ctx, lynx, 'char:1110');
        const key = String(self);
        if (!state.e2Ready || !state.e2Ready[key]) return false;
        state.e2Ready[key] = false;
        ctx.note(`星魂2·便攜爐具的正午：${ctx.def(self).name} 抵抗 1 次負面效果`);
        return true;
      },
    });
  }
  // --- Gepard (1104) E4: while Gepard is on the field, all allies gain +20% Effect RES ---
  if (team.some((a) => a.characterId === '1104' && (a.eidolon ?? 0) >= 4)) {
    out.push({
      id: 'aura:1104e4',
      name: '傑帕德·星魂4',
      stats: (ctx) => {
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1104' && ctx.alive(i) && (d.eidolon ?? 0) >= 4) return { RES: 0.2 };
        }
        return undefined;
      },
    });
  }
  // --- The Dahlia (1321) E2: while she is on the field, all enemies have −20% all-type RES ---
  if (team.some((a) => a.characterId === '1321' && (a.eidolon ?? 0) >= 2)) {
    out.push({
      id: 'aura:1321e2',
      name: '大理花•星魂2',
      modifyHit: (ctx, _self, mods, target) => {
        if (!ctx.isEnemy(target)) return;
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).kit.id === 'char:1321' && ctx.alive(i) && (ctx.def(i).eidolon ?? 0) >= 2) {
            mods.resPen += 0.2;
            break;
          }
        }
      },
    });
  }
  // --- Lingsha (1222) E6: while 浮元 is active, all enemies have −20% all-type RES ---
  if (team.some((a) => a.characterId === '1222' && (a.eidolon ?? 0) >= 6)) {
    out.push({
      id: 'aura:1222e6',
      name: '靈砂·星魂6',
      modifyHit: (ctx, _self, mods, target) => {
        if (!ctx.isEnemy(target)) return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'lingsha-fuyuan' && ctx.alive(i) && modState<{ actions: number }>(ctx, i, 'lingsha-fuyuan').actions > 0) {
            mods.resPen += 0.2;
            break;
          }
        }
      },
    });
  }
  // --- Phainon (1408) 時墟鐵墓: while the domain is open, other teammates leave the field and cannot act ---
  if (ids.has('1408')) {
    const phainonDomainOpen = (ctx: { count(): number; def(i: number): UnitDef; status(i: number, id: string): unknown }, self: number): boolean => {
      const d = ctx.def(self);
      if (d.side !== 'ally' || d.countdown || d.kit.id === 'char:1408') return false;
      for (let i = 0; i < ctx.count(); i++) if (ctx.def(i).kit.id === 'char:1408' && ctx.status(i, 'phainon:domain')) return true;
      return false;
    };
    out.push({
      id: 'aura:1408domain',
      name: '白厄•時墟鐵墓',
      offField: (ctx, self) => phainonDomainOpen(ctx, self),
      cannotAct: (ctx, self) => phainonDomainOpen(ctx, self),
    });
  }
  // --- Sparxie (1501) 歡愉萬相★兔子戲法: while Aha Path Ascension is active, all allies ignore 15% (E2 Aha: 20%) DEF ---
  if (ids.has('1501')) {
    out.push({
      id: 'aura:1501asc',
      name: '歡愉萬相★兔子戲法',
      modifyHit: (ctx, _self, mods, target) => {
        if (!ctx.isEnemy(target)) return;
        let sparxieAlive = false;
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).kit.id === 'char:1501' && ctx.alive(i)) {
            sparxieAlive = true;
            break;
          }
        }
        if (!sparxieAlive) return;
        const tier = getAhaAscension(ctx);
        if (tier > 0) mods.defIgnore += tier >= 2 ? 0.2 : 0.15;
      },
    });
  }
  // --- Himeko • Nova (1510) 同行協議：殲破: while active, all allies' Skill CRIT DMG increases ---
  if (ids.has('1510')) {
    const novaChar = getCharacter('1510')!;
    out.push({
      id: 'aura:1510protocol',
      name: '姬子•啟行·同行協議：殲破',
      modifyHit: (ctx, _self, mods, target, hit) => {
        if (hit.kind !== 'skill' || !ctx.isEnemy(target)) return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1510' && ctx.alive(i)) {
            const st = modState<{ decimation?: boolean }>(ctx, i, 'char:1510');
            if (st.decimation) {
              mods.critDmg += teamFeature<(level: number) => number>('1510', 'decimationSkillCd')(skillLevel(novaChar, 'talent', d.skillLevels?.talent) + ((d.eidolon ?? 0) >= 5 ? 2 : 0));
            }
            break;
          }
        }
      },
    });
  }
  // --- Light cones with team-wide conditional effects ---
  const onPathWearer = (lcId: string) =>
    team.find((a) => a.lightConeId === lcId && getLightCone(lcId)?.path === getCharacter(a.characterId)?.path);
  const lcWearerAlive = (ctx: { count(): number; def(i: number): { side: string; modules?: { id: string }[]; summon?: boolean }; alive(i: number): boolean }, moduleId: string): boolean => {
    for (let i = 0; i < ctx.count(); i++) {
      const d = ctx.def(i);
      if (d.side === 'ally' && ctx.alive(i) && d.modules?.some((m) => m.id === moduleId)) return true;
    }
    return false;
  };
  if (onPathWearer('21036')) {
    // 21036 美夢小鎮大冒險: the wearer's latest Basic/Skill/Ultimate raises all allies' DMG of that type.
    out.push({
      id: 'aura:lc21036',
      name: '美夢小鎮大冒險',
      modifyHit: (ctx, _self, mods, _target, hit) => {
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.side !== 'ally' || !ctx.alive(i) || !d.modules?.some((m) => m.id === 'lc:21036')) continue;
          const st = modState<{ kind: string; value: number }>(ctx, i, 'lc:21036');
          if (st.kind && st.kind === hit.kind) mods.dmgBoost += st.value;
        }
      },
    });
  }
  const lc48 = onPathWearer('23048');
  if (lc48) {
    // 23048 金血銘刻的時代: a Skill on an ally marks it; the target's Skill DMG +sp(3) while the mark lasts.
    const value = scalingParam(getLightCone('23048')?.skill?.params, 3, lc48.superimposition ?? 1);
    out.push({
      id: 'aura:lc23048',
      name: '金血銘刻的時代',
      modifyHit: (ctx, self, mods, _target, hit) => {
        if (hit.kind === 'skill' && value > 0 && lcWearerAlive(ctx, 'lc:23048') && ctx.status(self, 'lc:23048:skill')) mods.dmgBoost += value;
      },
    });
  }
  const lc49 = onPathWearer('23049');
  if (lc49) {
    // 23049 致長夜的星光: while a wearer holds 【夜色】, all allied memosprites' damage ignores sp(1) DEF (no stacking).
    const value = scalingParam(getLightCone('23049')?.skill?.params, 1, lc49.superimposition ?? 1);
    out.push({
      id: 'aura:lc23049',
      name: '致長夜的星光',
      modifyMemospriteHit: (ctx, _self, _memo, mods) => {
        if (value <= 0) return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.side === 'ally' && ctx.alive(i) && d.modules?.some((m) => m.id === 'lc:23049') && ctx.status(i, 'lc:23049:night')) {
            mods.defIgnore += value;
            return;
          }
        }
      },
    });
  }
  const lc53 = onPathWearer('21053');
  if (lc53) {
    // 21053 願旅途永遠坦然: while a wearer is alive, allies holding a shield deal +sp(1) DMG.
    const value = scalingParam(getLightCone('21053')?.skill?.params, 1, lc53.superimposition ?? 1);
    out.push({
      id: 'aura:lc21053',
      name: '願旅途永遠坦然',
      modifyHit: (ctx, self, mods) => {
        if (value > 0 && lcWearerAlive(ctx, 'lc:21053') && hasAnyShield(ctx, self)) mods.dmgBoost += value;
      },
    });
  }
  const lc55 = onPathWearer('21055');
  if (lc55) {
    // 21055 直到明天的明天: while a wearer is alive, allies at ≥sp(1) HP deal +sp(2) DMG.
    const params = getLightCone('21055')?.skill?.params;
    const threshold = scalingParam(params, 1, lc55.superimposition ?? 1);
    const value = scalingParam(params, 2, lc55.superimposition ?? 1);
    out.push({
      id: 'aura:lc21055',
      name: '直到明天的明天',
      modifyHit: (ctx, self, mods) => {
        if (value <= 0 || !lcWearerAlive(ctx, 'lc:21055')) return;
        const u = ctx.unit(self);
        if (u.maxHp > 0 && u.hp / u.maxHp >= threshold - 1e-9) mods.dmgBoost += value;
      },
    });
  }
  // --- Rin Tohsaka (1508): A2 秉持優雅 shares ATK +150% / Quantum RES PEN +15% with Archer (1015); E2 位面的旅行者 makes all allies' Skill DMG 130% (final ×1.3) while Rin is on the field ---
  if (ids.has('1508') && ids.has('1015')) {
    out.push({
      id: 'aura:1508a2archer',
      name: '遠坂凜·秉持優雅',
      stats: (ctx, self) => {
        if (ctx.def(self).kit.id !== 'char:1015' || !ctx.alive(self)) return undefined;
        for (let i = 0; i < ctx.count(); i++) {
          if (ctx.def(i).kit.id === 'char:1508' && ctx.alive(i)) return { ATK_P: 1.5, Quantum_RES_PEN: 0.15 };
        }
        return undefined;
      },
    });
  }
  if (team.some((a) => a.characterId === '1508' && (a.eidolon ?? 0) >= 2)) {
    out.push({
      id: 'aura:1508e2',
      name: '遠坂凜·位面的旅行者',
      modifyHit: (ctx, _self, mods, _target, hit) => {
        if (hit.kind !== 'skill') return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1508' && ctx.alive(i) && (d.eidolon ?? 0) >= 2) {
            mods.finalDmg += 0.3;
            return;
          }
        }
      },
    });
  }
  // --- Busitu (1504) A6 頭狼: while alive, OTHER allies' CRIT DMG +40%, and their follow-up attacks' CRIT DMG +80% more ---
  if (ids.has('1504')) {
    out.push({
      id: 'aura:1504a6',
      name: '不死途·頭狼',
      stats: (ctx, self) => {
        if (ctx.def(self).kit.id === 'char:1504' || (ctx.def(self).summon && !ctx.def(self).memosprite) || !ctx.alive(self)) return undefined;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1504' && ctx.alive(i)) return { CD: 0.4 };
        }
        return undefined;
      },
      modifyHit: (ctx, self, mods, _target, hit) => {
        if (ctx.def(self).kit.id === 'char:1504') return;
        if (hit.kind !== 'fua' && !hit.tags?.includes('fua')) return;
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1504' && ctx.alive(i)) {
            mods.critDmg += 0.8;
            return;
          }
        }
      },
    });
  }
  // --- Anaxa (1405) A4 必要的留白: 2+ Erudition (or Anaxa E6) → all OTHER allies deal +50% DMG (Anaxa's own share is in his kit) ---
  if (ids.has('1405')) {
    const eruditionTeammates = new Set(team.map((a) => a.characterId).filter((cid) => getCharacter(cid)?.path === 'Erudition'));
    const anaxaE6 = team.some((a) => a.characterId === '1405' && (a.eidolon ?? 0) >= 6);
    if (eruditionTeammates.size >= 2 || anaxaE6) {
      out.push({
        id: 'aura:1405a4',
        name: '那刻夏·必要的留白',
        stats: (ctx, self) => {
          const d = ctx.def(self);
          if (d.kit.id === 'char:1405' || d.summon) return undefined;
          for (let i = 0; i < ctx.count(); i++) {
            const x = ctx.def(i);
            if (x.kit.id === 'char:1405' && ctx.alive(i)) return { DMG_P: 0.5 };
          }
          return undefined;
        },
      });
    }
  }
  // --- Trailblazer • Harmony (8005/8006) E4 袒護白鴿的冠冕: other allies gain +15% of the Trailblazer's Break Effect ---
  const hmcE4 = team.findIndex((a) => (a.characterId === '8005' || a.characterId === '8006') && (a.eidolon ?? 0) >= 4);
  if (hmcE4 >= 0) {
    out.push({
      id: 'aura:8005e4',
      name: '開拓者•同諧·袒護白鴿的冠冕',
      stats: (ctx, self) => {
        if (self === hmcE4 || !ctx.alive(self) || !ctx.alive(hmcE4)) return undefined;
        const d = ctx.def(self);
        if (d.side !== 'ally' || d.summon) return undefined;
        const be = ctx.stats(hmcE4).BE ?? 0;
        return be > 0 ? { BE: 0.15 * be } : undefined;
      },
    });
  }
  // --- 128 自匿星芒的隱士 4pc: allies holding a shield provided by a 128 wearer gain CRIT DMG +15% ---
  const set128Wearers = team
    .map((m, idx) => (m.relics && (relicSetCounts(m.relics).cavern['128'] ?? 0) >= 4 ? idx : -1))
    .filter((idx) => idx >= 0);
  if (set128Wearers.length > 0) {
    out.push({
      id: 'aura:set128',
      name: '自匿星芒的隱士 4件套',
      stats: (ctx, self) => {
        if (!ctx.alive(self)) return undefined;
        const shielded = ctx.unit(self).statuses.some(
          (s) => (s.shield ?? 0) > 1e-9 && set128Wearers.includes(s.source) && ctx.alive(s.source),
        );
        return shielded ? { CD: 0.15 } : undefined;
      },
    });
  }
  // --- Sunday (1313) E6: while holding sunday:talent, CRIT Rate above 100% converts 1% → +2% CRIT DMG ---
  if (team.some((a) => a.characterId === '1313' && (a.eidolon ?? 0) >= 6)) {
    out.push({
      id: 'aura:1313e6',
      name: '星期日·群星喧譁之始',
      statsFrom: (ctx, self, pool) => {
        if (!ctx.status(self, 'sunday:talent')) return undefined;
        const cr = pool.CR ?? 0;
        return cr > 1 ? { CD: 2 * (cr - 1) } : undefined;
      },
    });
  }
  // --- Yao Guang (1502) E1: all allies' Elation DMG ignores 20% DEF ---
  if (team.some((a) => a.characterId === '1502' && (a.eidolon ?? 0) >= 1)) out.push(teamFeature<() => Module>('1502', 'yaoguangE1Aura')());
  // --- Pearl (1503): Talent 抵禦值 / low-HP damage reduction, A2 RES, E1 歡愉度 + lethal prevention, E2 MERRYMAKE, E6 RES PEN ---
  if (ids.has('1503')) out.push(teamFeature<() => Module>('1503', 'pearlTeamAura')());
  // --- Silver Wolf LV.999 (1506) 999安全卫士: allies with 【防火牆】 are immune to control debuffs ---
  if (ids.has('1506')) out.push(teamFeature<() => Module>('1506', 'yinlangFirewallAura')());
  // --- Aventurine • Waveflair (1513): 縱享驚濤 team 歡愉度 / ascension team SPD, E4 allies' DEF ignore ---
  if (ids.has('1513')) out.push(teamFeature<() => Module>('1513', 'shajinTeamAura')());
  // --- Astra Yao (1515): 不夜巡演 DMG%, E2 切分音 CRIT DMG, E6 結界 RES PEN, talent Basic DMG per 切分音 ---
  if (ids.has('1515')) out.push(teamFeature<() => Module>('1515', 'astraTeamAura')());
  // --- Robin • Summeretto (1512): 【特邀嘉賓】 holder cannot advance other allies ---
  if (ids.has('1512')) out.push(teamFeature<() => Module>('1512', 'robinSummerettoGuestAura')());
  // --- Cyrene (1415): talent DMG% for all allies and A3 (+20% DMG while her SPD is ≥ 180) ---
  if (ids.has('1415')) out.push(teamFeature<() => Module>('1415', 'cyreneTeamDmgAura')());
  // --- Evernight (1413) E6: while she is on the field, all allies gain +20% all-type RES PEN ---
  if (team.some((a) => a.characterId === '1413' && (a.eidolon ?? 0) >= 6)) out.push(teamFeature<() => Module>('1413', 'evernightAllyAura')());
  // --- Luocha (1203) E1: while the 結界 field is active, all allies gain +20% ATK ---
  if (ids.has('1203')) {
    out.push({
      id: 'aura:1203',
      name: '羅剎·濯洗生者',
      stats: (ctx) => {
        for (let i = 0; i < ctx.count(); i++) {
          const d = ctx.def(i);
          if (d.kit.id === 'char:1203' && ctx.alive(i) && (d.eidolon ?? 0) >= 1 && ctx.status(i, 'luo:field') !== undefined) return { ATK_P: 0.2 };
        }
        return undefined;
      },
    });
  }
  // Attribute character-provided team auras to their provider so kits can count active buffs (e.g. Ellen A2).
  for (const m of out) {
    const match = /^aura:(\d{4})/.exec(m.id);
    if (!match) continue;
    let cid = match[1];
    if (cid === '8005' && !team.some((a) => a.characterId === '8005') && team.some((a) => a.characterId === '8006')) cid = '8006';
    m.providerKitId = `char:${cid}`;
  }
  return out;
}

/** Resolve a simulation configuration into engine unit definitions (allies, summons, enemies). */
function hoolayMoonRageCountdownDef(ownerKey: string, order: number): UnitDef {
  const countdownKit: Kit = {
    id: `enemy:hoolay:moon-rage-countdown:${ownerKey}`,
    name: '月狂倒计时',
    abilities: {
      countdown: {
        id: 'countdown',
        name: '月狂倒计时',
        kind: 'skill',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          ctx.note('「月狂」倒计时行动：呼雷及场上狼卒解除月狂状态。');
          ctx.dismissEnemySummonUnit(self);
        },
      },
    },
    decide: () => ({ ability: 'countdown', targets: [] }),
  };
  return {
    key: `enemy:hoolay:moon-rage-countdown:${order}`,
    name: '月狂倒计时',
    side: 'enemy',
    order,
    element: 'Physical',
    level: 80,
    base: { HP: 1, ATK: 1, DEF: 1, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    enemy: { maxToughness: 0, weaknesses: [], rank: 'normal' },
    kit: countdownKit,
    enemySummon: true,
    enemySummonKind: 'moon-rage-countdown',
    enemySummonOwnerKey: ownerKey,
    initiallyDormant: true,
    summon: true,
    countdown: true,
  };
}

function hoolayWolfQueueDef(ownerKey: string, order: number, intervalRatio: number): UnitDef {
  const queueKit: Kit = {
    id: `enemy:hoolay:wolf-queue:${ownerKey}`,
    name: '召集狼群',
    createState: () => ({ cursor: 0 }),
    abilities: {
      queue: {
        id: 'queue',
        name: '召集狼群',
        kind: 'skill',
        sp: 0,
        energy: 0,
        use: (ctx, self) => {
          const parentKey = ctx.def(self).enemySummonOwnerKey;
          const owner = Array.from({ length: ctx.count() }, (_unused, index) => index)
            .find((index) => ctx.def(index).key === parentKey);
          if (owner === undefined || !ctx.alive(owner)) {
            ctx.dismissEnemySummonUnit(self);
            return;
          }
          const wolves = Array.from({ length: ctx.count() }, (_unused, index) => index)
            .filter((index) => ctx.def(index).enemySummonKind === 'wolf' && ctx.def(index).enemySummonOwnerKey === parentKey);
          const living = wolves.filter((index) => ctx.alive(index));
          if (living.length < 2 && wolves.length > 0) {
            const state = ctx.unit(self).mods[0] as { cursor: number } | null;
            const cursor = state?.cursor ?? 0;
            let chosen = -1;
            for (let offset = 0; offset < wolves.length; offset++) {
              const candidate = wolves[(cursor + offset) % wolves.length];
              if (!ctx.alive(candidate)) { chosen = candidate; break; }
            }
            if (chosen >= 0 && ctx.summonEnemyUnit(chosen, self)) {
              if (state) state.cursor = (wolves.indexOf(chosen) + 1) % wolves.length;
              const wolfName = ctx.def(chosen).name;
              ctx.note(`「召集狼群」：呼雷召唤 ${wolfName}。狼卒已加入敌方行动轴，可被选为攻击目标。`);
            }
          } else {
            ctx.note('「召集狼群」行动：当前狼群已满员，本次不追加召唤。');
          }
          // The raw P03 parameters expose queue timing candidates. Convert the fraction against the
          // queue marker's natural 100-SPD action bar (10000 / 100 = 100 AV), not raw cycleAv (10000).
          const naturalBarAv = ctx.rules.cycleAv / Math.max(1, ctx.unit(self).spd || 100);
          ctx.scheduleExtraTurn(self, Math.max(1, naturalBarAv * intervalRatio));
        },
      },
    },
    decide: () => ({ ability: 'queue', targets: [] }),
  };
  return {
    key: `enemy:hoolay:queue:${order}`,
    name: '召集狼群（行动序列）',
    side: 'enemy',
    order,
    element: 'Physical',
    level: 80,
    base: { HP: 1, ATK: 1, DEF: 1, SPD: 100 },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    enemy: { maxToughness: 0, weaknesses: [], rank: 'normal' },
    kit: queueKit,
    enemySummon: true,
    enemySummonKind: 'queue',
    enemySummonOwnerKey: ownerKey,
    initiallyDormant: true,
    summon: true,
    countdown: true,
  };
}

export function buildTeamDefs(config: SimConfig): UnitDef[] {
  if (config.team.length === 0) throw new Error('隊伍至少需要 1 名角色');
  if (config.enemies.length === 0) throw new Error('至少需要 1 名敵人');
  const scenario = config.scenario ?? {};
  const defs: UnitDef[] = [];
  const auras = teamAuraModules(config.team);
  // Scenario buffs: shared by the characters and by every allied summon / memosprite.
  const buff = scenario.allyDmgBoost ?? 0;
  const dr = scenario.allyDmgReduction ?? 0;
  const scenarioAlly: Module | undefined = buff || dr
    ? { id: 'scenario:ally', name: '場景增益', stats: () => ({ DMG_P: buff, DMG_REDUCTION: dr }) }
    : undefined;

  for (let i = 0; i < config.team.length; i++) {
    const cfg = config.team[i];
    const def = buildAllyUnit(cfg, i);
    if (scenarioAlly) def.modules!.push(scenarioAlly);
    if (scenario.allySpdBonus) def.equipment.SPD_F = (def.equipment.SPD_F ?? 0) + scenario.allySpdBonus;
    // Team auras (character bonus abilities)
    def.modules!.push(...auras);
    // 奇緣星魂 only for characters that actually have it (景元, 黃泉, 丹恆•飲月 in the 4.8 data)
    if (cfg.extraEidolon && getCharacter(cfg.characterId)?.extraEidolon === null) def.extraEidolon = false;
    defs.push(def);
  }

  // Summons are registered by the lazy character loader. This keeps the large legacy
  // character-kits module out of the initial application graph while preserving the
  // synchronous buildTeamDefs() API after loadCharacterKits() resolves.
  for (let i = 0; i < config.team.length; i++) {
    const cfg = config.team[i];
    const summonBuilder = TEAM_SUMMON_BUILDERS[cfg.characterId];
    const char = getCharacter(cfg.characterId);
    if (summonBuilder && char) defs.push(summonBuilder(i, 80, char));
    if (cfg.characterId === '1414') {
      const char = getCharacter('1414')!;
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1414', 'danhengPermansorSpiritDef')(i, 80, char));
    }
    if (cfg.characterId === '1507') {
      const char = getCharacter('1507')!;
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1507', 'qianyeCountdownDef')(i, 80, char));
    }
    // Trailblazer • Remembrance: the memosprite 迷迷 is defined up front and summoned mid-battle.
    if (cfg.characterId === '8007' || cfg.characterId === '8008') {
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>(cfg.characterId, 'mimiMemospriteDef')(i, 80, getCharacter(cfg.characterId)!));
    }
    // Aglaea: 衣匠 is summoned mid-battle; its self-destruct countdown follows right after it.
    if (cfg.characterId === '1402') {
      const char = getCharacter('1402')!;
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1402', 'aglaeaGarmentDef')(i, 80, char));
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1402', 'aglaeaCountdownDef')(i, 80, char));
    }
    // Castorice: the memosprite 死龍 is summoned by her Ultimate / technique.
    if (cfg.characterId === '1407') {
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1407', 'castoriceNetherwingDef')(i, 80, getCharacter('1407')!));
    }
    // Hyacine: the memosprite 小伊卡 is summoned by her Skill / Ultimate / technique.
    if (cfg.characterId === '1409') {
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1409', 'hyacineIcaDef')(i, 80, getCharacter('1409')!));
    }
    // Evernight: the memosprite 「長夜」 is summoned at battle start by her talent.
    if (cfg.characterId === '1413') {
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1413', 'evernightNightDef')(i, 80, getCharacter('1413')!));
    }
    // Cyrene: the memosprite 德謬歌 is summoned by her Ultimate.
    if (cfg.characterId === '1415') {
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1415', 'cyreneDemiurgeDef')(i, 80, getCharacter('1415')!));
    }
    // Robin • Summeretto: three 晴空樂手 memosprites and the Fever countdown.
    if (cfg.characterId === '1512') {
      const char = getCharacter('1512')!;
      for (const k of ROBIN_SUMMER_MEMO_KINDS) defs.push(teamFeature<(master: number, level: number, char: CharacterData, kind: typeof ROBIN_SUMMER_MEMO_KINDS[number]) => UnitDef>('1512', 'robinSummerettoMemoDef')(i, 80, char, k));
      defs.push(teamFeature<(master: number, level: number, char: CharacterData) => UnitDef>('1512', 'robinSummerettoCountdownDef')(i, 80, char));
    }
  }
  // Team auras and scenario ally buffs also cover every allied summon / memosprite (countdown
  // markers excluded). Modules already on the unit (e.g. Sunday E6's aura, Evernight's memosprite
  // aura) are not added twice.
  for (const d of defs) {
    if (d.side !== 'ally' || d.countdown || !(d.summon || d.memosprite)) continue;
    const mods = d.modules ?? (d.modules = []);
    const have = new Set(mods.map((m) => m.id));
    for (const auraModule of auras) if (!have.has(auraModule.id)) { mods.push(auraModule); have.add(auraModule.id); }
    if (scenarioAlly && !have.has(scenarioAlly.id)) mods.push(scenarioAlly);
  }
  // Evernight's E1 / E4 apply to every allied memosprite: attach the aura to all of them.
  if (config.team.some((cfg) => cfg.characterId === '1413')) {
    for (const d of defs) {
      if (d.side === 'ally' && d.memosprite) d.modules = [...(d.modules ?? []), teamFeature<() => Module>('1413', 'evernightMemospriteAura')()];
    }
  }

  // Aha Instant action-bar marker: present whenever the team has an Elation character.
  if (config.team.some((cfg) => getCharacter(cfg.characterId)?.path === 'Elation')) {
    defs.push(ahaCountdownDef(105, config.team.some((cfg) => cfg.characterId === '1511')));
  }

  // Enemies
  for (const enemyCfg of config.enemies) {
    const count = Math.max(1, enemyCfg.count ?? 1);
    for (let c = 0; c < count; c++) {
      const order = defs.length;
      const hpMult = (enemyCfg.hpMult ?? 1) * (scenario.enemyHpMult ?? 1);
      const atkMult = (enemyCfg.atkMult ?? 1) * (scenario.enemyAtkMult ?? 1);
      const dmgBoost = (enemyCfg.dmgBoost ?? 0) + (scenario.enemyDmgBoost ?? 0);
      const dmgReduction = (enemyCfg.dmgReduction ?? 0) + (scenario.enemyDmgReduction ?? 0);
      const def = buildEnemyUnit({ ...enemyCfg, hpMult, atkMult, dmgBoost, dmgReduction }, order);
      def.wave = enemyCfg.wave ?? 0;
      defs.push(def);

      const enemySkillSet = getEnemySkillSet(enemyCfg.enemyId);
      // The Opportunistic Provocateur's MonsterConfig lists these two exact Lotus prototypes.
      // Keep them predeclared and dormant so the boss can deploy them without mutating battle defs.
      if (enemyCfg.enemyId === '801502204') {
        const lotusIds = [...new Set(enemySkillSet?.summonIds ?? [])]
          .filter((id) => /玄莲|玄蓮/.test(getEnemy(id)?.name ?? ''));
        for (const summonId of lotusIds) {
          const lotus = buildEnemyUnit({
            enemyId: summonId,
            level: enemyCfg.level ?? 85,
            growth: enemyCfg.growth ?? 1,
            atkMult: enemyCfg.atkMult ?? 1,
            dmgBoost: enemyCfg.dmgBoost ?? 0,
            dmgReduction: enemyCfg.dmgReduction ?? 0,
          }, defs.length);
          lotus.key = `${def.key}:lotus:${summonId}`;
          // Apocalyptic Shadow difficulty-4 rows use 801502204 and enable 空花陽焰:
          // Lotus Max HP +20% only after the boss enters phase 2.
          const doomStageId = Number(scenario.stageId);
          if (scenario.mode === 'doom' && [30034, 30064, 30134].includes(doomStageId)) {
            const ownerKey = def.key;
            const maxHpBlessing: Module = {
              id: `scenario:lotus-max-hp:${ownerKey}`,
              name: '空花陽焰',
              stats: (ctx, self) => {
                const owner = Array.from({ length: ctx.count() }, (_unused, index) => index)
                  .find((index) => ctx.def(index).key === ownerKey);
                return owner !== undefined && ctx.unit(owner).phase >= 1 ? { HP_P: 0.2 } : undefined;
              },
              on: (event, ctx, self) => {
                if (event.type === 'phaseChange' && ctx.def(event.unit).key === ownerKey) ctx.touch(self);
              },
            };
            lotus.modules = [...(lotus.modules ?? []), maxHpBlessing];
          }
          lotus.enemySummon = true;
          lotus.enemySummonKind = 'other';
          lotus.enemySummonOwnerKey = def.key;
          lotus.initiallyDormant = true;
          lotus.wave = -1;
          defs.push(lotus);
        }
      }
      const hoolayP01 = enemySkillSet?.skills.find((skill) => skill.triggerKey === 'SkillP01');
      const hoolayP02 = enemySkillSet?.skills.find((skill) => skill.triggerKey === 'SkillP02');
      // Distinguish the classic 月狂 / 啸月之狼 Hoolay from other 203401x Lycan King encounters.
      const isClassicHoolay = Boolean(hoolayP01 && /战首月狂|月狂/.test(hoolayP01.name) && hoolayP02 && /啸月之狼/.test(hoolayP02.name));
      if (isClassicHoolay) {
        // Resolve actual summon IDs from the crawled game table. Different Hoolay variants use
        // different wolf IDs, so never hardcode just the first pair.
        const summonIds = (enemySkillSet?.summonIds ?? ['203201003', '203202004'])
          .filter((id) => /玄爪狼卒|蚀月狼卒|狼卒/.test(getEnemy(id)?.name ?? ''));
        for (const summonId of [...new Set(summonIds.length ? summonIds : ['203201003', '203202004'])]) {
          const wolf = buildEnemyUnit({ enemyId: summonId, level: enemyCfg.level ?? 85, growth: enemyCfg.growth ?? 1, hpMult: 0.65, atkMult: enemyCfg.atkMult ?? 1, dmgBoost: enemyCfg.dmgBoost ?? 0, dmgReduction: enemyCfg.dmgReduction ?? 0 }, defs.length);
          wolf.key = `${def.key}:wolf:${summonId}`;
          wolf.enemySummon = true;
          wolf.enemySummonKind = 'wolf';
          wolf.enemySummonOwnerKey = def.key;
          wolf.initiallyDormant = true;
          wolf.wave = -1;
          defs.push(wolf);
        }
        const isFullHoolay = Boolean(enemySkillSet?.skills.some((skill) => skill.triggerKey === 'SkillP04') && (getEnemy(enemyCfg.enemyId)?.phases?.length ?? 0) >= 3);
        const p03 = enemySkillSet?.skills.find((skill) => skill.triggerKey === 'SkillP03')?.paramList ?? [];
        // Base Hoolay exposes a verified-looking 0.33 queue interval; the full variant's
        // 0.6/1.2/1.8 fields are preserved but not interpreted until their unit is confirmed.
        const queueInterval = !isFullHoolay ? (p03[2] ?? 0.33) : 0.33;
        const queue = hoolayWolfQueueDef(def.key, defs.length, queueInterval);
        defs.push(queue);
        // Moon Rage's native countdown is a real action-order marker, not a count of arbitrary
        // enemy turns. The owner schedules this marker using the raw 6/8 action-duration value.
        defs.push(hoolayMoonRageCountdownDef(def.key, defs.length));
      }

      // Aventurine's game AI summons the targetable "All or Nothing" die for a gamble.
      // Predeclare it dormant so the boss kit can deploy it at Skill04/05/08 without mutating defs.
      const isAventurine = Boolean(
        enemySkillSet?.aiPath?.includes('Monster_W3_Aventurine_00_AI')
        && enemySkillSet.skills.some((skill) => skill.triggerKey === 'Skill04')
        && enemySkillSet.skills.some((skill) => skill.triggerKey === 'Skill06'),
      );
      if (isAventurine) {
        for (const summonId of [...new Set(enemySkillSet?.summonIds ?? [])]) {
          const dice = buildEnemyUnit({ enemyId: summonId, level: enemyCfg.level ?? 85, growth: enemyCfg.growth ?? 1, hpMult: 1, atkMult: enemyCfg.atkMult ?? 1, dmgBoost: enemyCfg.dmgBoost ?? 0, dmgReduction: enemyCfg.dmgReduction ?? 0 }, defs.length);
          dice.key = `${def.key}:dice:${summonId}`;
          dice.enemySummon = true;
          dice.enemySummonKind = 'other';
          dice.enemySummonOwnerKey = def.key;
          dice.initiallyDormant = true;
          dice.wave = -1;
          defs.push(dice);
        }
      }

      // Cocolia P2's AI calls two real Ice Spear summon entities from Skill02. Keep them dormant
      // until her native phase-one counter reaches that action.
      const isCocoliaP2 = Boolean(
        enemySkillSet?.aiPath?.includes('Monster_W1_CocoliaP2_00_AI.json')
        && enemySkillSet.aiProfileStatus === 'matched'
        && enemySkillSet.skills.some((skill) => skill.triggerKey === 'Skill10')
        && enemySkillSet.skills.some((skill) => skill.triggerKey === 'Skill09'),
      );
      if (isCocoliaP2) {
        for (const summonId of [...new Set(enemySkillSet?.summonIds ?? [])]) {
          const spear = buildEnemyUnit({ enemyId: summonId, level: enemyCfg.level ?? 85, growth: enemyCfg.growth ?? 1, atkMult: enemyCfg.atkMult ?? 1, dmgBoost: enemyCfg.dmgBoost ?? 0, dmgReduction: enemyCfg.dmgReduction ?? 0 }, defs.length);
          spear.key = `${def.key}:summon:${summonId}`;
          spear.enemySummon = true;
          spear.enemySummonKind = 'other';
          spear.enemySummonOwnerKey = def.key;
          spear.initiallyDormant = true;
          spear.wave = -1;
          defs.push(spear);
        }
      }
    }
  }
  // Environment rules are attached after all summons/enemies exist so team-wide effects can
  // consistently include eligible characters and memosprites, and enemy-side modifiers.
  applyScenarioEnvironment(defs, scenario);
  return defs;
}

/** The mode modules' view of the scenario configuration. */
export function scenarioContextOf(scenario?: ScenarioConfig): ScenarioContext {
  return {
    mode: scenario?.mode ?? 'peak',
    seasonId: scenario?.seasonId,
    stageId: scenario?.stageId,
    turbulenceDamage: scenario?.turbulenceDamage,
    fiction: scenario?.fiction,
    doom: scenario?.doom,
    peak: scenario?.peak,
  };
}

/**
 * Cycle limit of the scenario: an explicit `cycleLimit`, else the stage row (MoC ChallengeCountDown,
 * PF TurnLimit) or the mode constants of 異相仲裁. 虛構敘事 only stops the clock when the limit is
 * used up (`limit`); the other modes end the challenge (`lose`).
 */
export function scenarioCycleLimit(scenario?: ScenarioConfig): { maxCycles: number; outcome: 'lose' | 'limit' } | undefined {
  const mode = scenario?.mode;
  if (!mode) return undefined;
  const ctx = scenarioContextOf(scenario);
  let fromStage = 0;
  if (mode === 'moc') fromStage = (endgameStageOf('moc', ctx) as EndgameMocStage | undefined)?.cycleLimit ?? 0;
  else if (mode === 'fiction') fromStage = (endgameStageOf('fiction', ctx) as EndgameFictionStage | undefined)?.turnLimit ?? 0;
  else if (mode === 'peak') fromStage = peakScenarioLimits(ctx)?.cycleLimit ?? 0;
  const maxCycles = scenario?.cycleLimit ?? fromStage;
  return maxCycles > 0 ? { maxCycles, outcome: mode === 'fiction' ? 'limit' : 'lose' } : undefined;
}

/** Build a ready-to-run battle from a configuration. Uses expected-value crits by default. */
export function createSimulation(config: SimConfig, options: BattleOptions = {}): Battle {
  const defs = buildTeamDefs(config);
  const scenario = config.scenario;
  const rules: Partial<Rules> = { ...SIM_RULES };
  // Memory of Chaos restarts the cycle count at each wave; 異相仲裁 / 虛構敘事 carry it over.
  if (scenario?.mode === 'moc') rules.waveResetsCycle = true;
  if (scenario?.firstCycleAv !== undefined) rules.firstCycleAv = scenario.firstCycleAv;
  if (scenario?.laterCycleAv !== undefined) rules.laterCycleAv = scenario.laterCycleAv;
  const limit = options.maxCycles !== undefined ? undefined : scenarioCycleLimit(scenario);
  const timed = limit ? { maxCycles: limit.maxCycles, cycleLimitOutcome: options.cycleLimitOutcome ?? limit.outcome } : {};
  return createBattle(defs, { critMode: 'expectation', seed: 1, log: true, maxSteps: 4000, ...options, ...timed }, rules);
}


/** Computed panel stats of an ally configuration in isolation (out of combat, no team auras). */
export function previewAllyStats(cfg: AllyBuildConfig): Stats | undefined {
  const def = buildAllyUnit(cfg, 0);
  // No enemy and no battleStart: conditional/threshold effects and enemy-count passives are not
  // part of the character-screen panel (they are reported separately by relicThresholdChecks).
  const b = createBattle([def], { log: false, techniques: false, battleStart: false }, SIM_RULES);
  return b.ctx.stats(0);
}

export interface StatSourceRow {
  label: string;
  /** Effective contribution to the final panel, in final-stat units (percent bonuses already multiplied by base). */
  stats: Stats;
  note?: string;
}

const SOURCE_CORE = ['HP', 'ATK', 'DEF', 'SPD'] as const;
const SOURCE_PCT = { HP: 'HP_P', ATK: 'ATK_P', DEF: 'DEF_P', SPD: 'SPD_P' } as const;
const SOURCE_FLAT = { HP: ['HP_F', 'HP_C'], ATK: ['ATK_F', 'ATK_C'], DEF: ['DEF_F', 'DEF_C'], SPD: ['SPD_F', 'SPD_C'] } as const;

/** Convert one source's raw stat bonuses into final-stat contributions (percent × base + flat). */
function sourceEffective(row: Stats, base: Record<(typeof SOURCE_CORE)[number], number>): Stats {
  const out: Stats = {};
  const coreKeys = new Set<string>([...SOURCE_CORE, ...Object.values(SOURCE_PCT), ...Object.values(SOURCE_FLAT).flat()]);
  for (const [key, value] of Object.entries(row)) {
    if (!coreKeys.has(key) && value) out[key as keyof Stats] = value;
  }
  for (const key of SOURCE_CORE) {
    out[key] = base[key] * (row[SOURCE_PCT[key]] ?? 0) + (row[SOURCE_FLAT[key][0]] ?? 0) + (row[SOURCE_FLAT[key][1]] ?? 0);
  }
  return out;
}

/**
 * A per-source breakdown of the panel stats shown by the configuration UI. `total` is the same
 * value as `previewAllyStats`; the rows are effective contributions in final-stat units, plus a
 * final "other" row for battle-start/threshold effects that are not static gear bonuses.
 */
export function previewStatSources(cfg: AllyBuildConfig): { rows: StatSourceRow[]; total: Stats } | undefined {
  const total = previewAllyStats(cfg);
  const char = getCharacter(cfg.characterId);
  if (!total || !char) return undefined;
  const lc = getLightCone(cfg.lightConeId ?? null);
  const base = {
    HP: char.stats.HP + (lc?.stats.HP ?? 0),
    ATK: char.stats.ATK + (lc?.stats.ATK ?? 0),
    DEF: char.stats.DEF + (lc?.stats.DEF ?? 0),
    SPD: char.stats.SPD,
  };
  const rows: StatSourceRow[] = [];
  rows.push({
    label: '基礎（角色＋光錐）',
    stats: { ...base, CR: char.stats['CRIT Rate'], CD: char.stats['CRIT DMG'] },
    note: lc
      ? `光錐基礎：生命 ${lc.stats.HP.toFixed(1)}／攻擊 ${lc.stats.ATK.toFixed(1)}／防禦 ${lc.stats.DEF.toFixed(1)}（計入百分比基礎）${lc.path !== char.path ? '；命途不符，光錐被動不生效' : ''}`
      : undefined,
  });
  const tracesWithElation: Stats = ELATION_TRACE_BONUS[char.id]
    ? { ...char.traces, ELATION: (char.traces.ELATION ?? 0) + ELATION_TRACE_BONUS[char.id] }
    : char.traces;
  rows.push({ label: '行跡', stats: sourceEffective(tracesWithElation, base) });
  if (lc && lc.path === char.path) {
    const passive = lightConeStaticStats(lc, cfg.superimposition ?? 1);
    if (Object.keys(passive).length) rows.push({ label: '光錐無條件被動', stats: sourceEffective(passive, base) });
  }
  const relics: RelicLoadout = cfg.relics ?? {};
  const piece = relicPieceStats(relics);
  if (Object.keys(piece).length) rows.push({ label: '遺器主副詞條', stats: sourceEffective(piece, base) });
  const setStats = relicSetStats(relics);
  if (Object.keys(setStats).length) rows.push({ label: '套裝靜態效果', stats: sourceEffective(setStats, base) });
  // Everything the panel counts that is not a static gear bonus (e.g. 301's SPD≥120 ATK, 23000's per-enemy ATK).
  const sum: Stats = {};
  for (const row of rows) for (const [key, value] of Object.entries(row.stats)) if (value) sum[key as keyof Stats] = (sum[key as keyof Stats] ?? 0) + value;
  const other: Stats = {};
  const INTERNAL_KEYS = new Set([
    'HP_P', 'ATK_P', 'DEF_P', 'SPD_P', 'HP_F', 'ATK_F', 'DEF_F', 'SPD_F', 'HP_C', 'ATK_C', 'DEF_C', 'SPD_C', 'AGGRO',
  ]);
  for (const key of new Set([...Object.keys(total), ...Object.keys(sum)])) {
    if (INTERNAL_KEYS.has(key)) continue;
    const delta = (total[key as keyof Stats] ?? 0) - (sum[key as keyof Stats] ?? 0);
    if (Math.abs(delta) > 1e-6) other[key as keyof Stats] = delta;
  }
  if (Object.keys(other).length) rows.push({ label: '其他（戰鬥條件／觸發效果）', stats: other });
  return { rows, total };
}
