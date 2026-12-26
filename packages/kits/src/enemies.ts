import type { Ability, Ctx, Element, Kit, UnitDef } from '../../engine/src/index.ts';
import { computeEnemyStats, getEnemy, getEnemyWiki, getEnemySkillSet, type EnemyData, type EnemyWikiData, type EnemySkillRecordData } from '../../data/src/index.ts';
import { atkHit, tryDebuff } from './helpers.ts';

export interface EnemyBuildOptions {
  enemyId: string;
  level?: number;
  /** Wave growth multiplier (scenario "成長加成"). */
  growth?: number;
  hardGroup?: number;
  eliteGroup?: number;
  name?: string;
  /** Exact HP of one unit (total across phases for a multi-phase boss), overriding the computed value. */
  unitHp?: number;
  hpMult?: number;
  atkMult?: number;
  dmgBoost?: number;
  dmgReduction?: number;
  controlImmune?: boolean;
}

const RANK_TYPE: Record<string, 'normal' | 'elite' | 'boss'> = {
  Minion: 'normal',
  MinionLv2: 'normal',
  Elite: 'elite',
  LittleBoss: 'boss',
  BigBoss: 'boss',
};

type SkillLite = { name: string; tag: string; desc: string };
type RuntimeEnemySkill = SkillLite & { raw?: EnemySkillRecordData };

/**
 * Skill list in effect for the phase `phaseIndex` (0-based). Raw game SkillList + PhaseList
 * are authoritative when present; localized wiki descriptions are used only as enrichment or fallback.
 */
function skillsAtPhase(wiki: EnemyWikiData | undefined, phaseIndex: number): SkillLite[] {
  if (!wiki) return [];
  const phaseNumber = phaseIndex + 1;
  let chosen: { phase: number; skills: SkillLite[] } | null = null;
  for (const entry of wiki.skillPhases ?? []) {
    if (entry.phase <= phaseNumber && (!chosen || entry.phase > chosen.phase)) chosen = entry;
  }
  return chosen ? chosen.skills : wiki.skills;
}

function normalizeSkillName(value: string): string {
  return value.replace(/[\s·•・，,。！？!?：:「」【】]/g, '').toLowerCase();
}

function damageElement(value: string | undefined, fallback: Element): Element {
  const key = value === 'Thunder' ? 'Lightning' : value;
  return key === 'Physical' || key === 'Fire' || key === 'Ice' || key === 'Lightning' || key === 'Wind' || key === 'Quantum' || key === 'Imaginary'
    ? key : fallback;
}

function isCombatSkill(skill: SkillLite): boolean {
  if (/天赋|强化|被动|其他/.test(skill.tag)) return false;
  return /单攻|扩散|群攻|妨害|攻击/.test(skill.tag) || /造成.{0,12}(伤害|属性伤害)/.test(skill.desc);
}

function skillsForPhase(enemy: EnemyData, wiki: EnemyWikiData | undefined, phaseIndex: number): RuntimeEnemySkill[] {
  const wikiSkills = skillsAtPhase(wiki, phaseIndex).filter(isCombatSkill);
  const skillSet = getEnemySkillSet(enemy.id);
  const rawSkills = skillSet?.skills ?? [];
  const phaseNumber = phaseIndex + 1;
  // ConfigAI task nodes refer to skill trigger keys (e.g. Skill01/Skill02).
  // Use those links to avoid treating passive/threat-only entries as normal AI actions.
  // Only use AI SkillName -> SkillTriggerKey filtering when the profile identity matches
  // the referenced template. Generic or mismatched upstream profiles remain visible metadata,
  // but must not silently hide real skills from the enemy's native SkillList.
  const aiSkillNames = new Set(
    skillSet?.aiSkillLinkStatus === 'complete'
      ? (skillSet.aiDecisions ?? []).flatMap((decision) => decision.skillNames)
      : [],
  );

  // MonsterConfig.SkillList + MonsterSkillConfig.PhaseList are the game's own link and
  // phase applicability data. Prefer this list over community-wiki skill sections whenever
  // the raw table is available; the wiki is used to fill missing localized descriptions/tags.
  const rawPhaseSkills = rawSkills.filter((raw) => {
    if (raw.phaseList.length && !raw.phaseList.includes(phaseNumber)) return false;
    if (aiSkillNames.size > 0 && raw.triggerKey && !aiSkillNames.has(raw.triggerKey)) return false;
    const hasDamageSemantics = Boolean(raw.damageType) || /造成.{0,16}(伤害|属性伤害)/.test(raw.desc);
    if (!hasDamageSemantics || /Passive|Talent/i.test(raw.attackType) || /天赋|被动|强化|其他/.test(raw.tag)) return false;
    // On an upstream identity mismatch, threat-flagged actions are often reactive/passive
    // (e.g. Hoolay's Irate-triggered finisher); keep them in the inspector but don't inject
    // them into the generic turn-by-turn rotation.
    if (skillSet?.aiSkillLinkStatus === 'partial' && raw.isThreat) return false;
    return true;
  });
  if (rawPhaseSkills.length > 0) {
    return rawPhaseSkills.map((raw) => {
      const normalized = normalizeSkillName(raw.name);
      const wikiMatch = wikiSkills.find((candidate) => normalizeSkillName(candidate.name) === normalized);
      return {
        name: wikiMatch?.name || raw.name || `技能 ${raw.id}`,
        tag: wikiMatch?.tag || raw.tag || '单攻',
        desc: wikiMatch?.desc || raw.desc,
        raw,
      };
    });
  }

  // Fallback for enemies not yet present in the current raw-game-data snapshot.
  return wikiSkills;
}

interface PhaseFlags {
  count: number;
  hasAoe: boolean;
  hasBlast: boolean;
  slows: boolean;
  burns: boolean;
}

function flagsOf(skills: SkillLite[]): PhaseFlags {
  const tags = skills.map((s) => s.tag).join(' ');
  const desc = skills.map((s) => s.desc).join(' ');
  return {
    count: skills.length,
    hasAoe: /群攻/.test(tags),
    hasBlast: /扩散/.test(tags),
    slows: /速度降低|减速|降低速度/.test(desc),
    burns: /灼烧/.test(desc),
  };
}

/** Weighted random living ally target: a taunt overrides everything, then AGGRO weights (path base + buffs). */
function pickAlly(ctx: Ctx, self: number): number {
  const list = ctx.enemiesOf(self);
  if (list.length === 0) return -1;
  const taunted = list.filter((t) => ctx.taunt(t));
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


interface HoolayRuntimeState { phaseTurns: number }

function hoolayRuntimeState(ctx: Ctx, self: number): HoolayRuntimeState {
  const current = ctx.unit(self).mods[0] as HoolayRuntimeState | null | undefined;
  if (current && typeof current === 'object') return current;
  const created = { phaseTurns: 0 };
  ctx.unit(self).mods[0] = created;
  return created;
}

function isHoolayFamily(enemy: EnemyData): boolean {
  return enemy.id.startsWith('203401');
}

/**
 * Hybrid enemy model. When imported game tables exist, skill IDs and PhaseList control phase
 * eligibility, ConfigAI SkillName values are linked to SkillTriggerKey, and the simple native
 * UseSequencedSkill policy is replayed. Other ConfigAI decision graphs remain metadata and use
 * the documented generic cadence fallback; unverified/multi-parameter formulas are not guessed.
 */
function enemyKit(enemy: EnemyData, type: 'normal' | 'elite' | 'boss', element: Element, cfg: EnemyBuildOptions): Kit {
  const wiki = getEnemyWiki(enemy.name);
  const skillSet = getEnemySkillSet(enemy.id);
  const sequenceSkillIds = skillSet?.sequenceSkillIds ?? [];
  const usesNativeSkillSequence = Boolean(skillSet?.aiDecisions?.length === 1 && skillSet.aiDecisions[0].sequenceBased && sequenceSkillIds.length > 0);
  const isHoolay = isHoolayFamily(enemy);
  const isFullHoolay = isHoolay && (skillSet?.skills ?? []).some((skill) => skill.triggerKey === 'SkillP04' && /三阶段.*月狂|进入三阶段.*月狂/.test(skill.desc));
  const hoolayCycles = isHoolay && skillSet?.aiSkillLinkStatus === 'complete'
    && (skillSet.aiPath ?? '').includes('LycanKing')
    ? skillSet.aiSkillCycles ?? []
    : [];
  const hasHoolayCycle = hoolayCycles.length > 0;
  const hoolayCycleForPhase = (phaseIndex: number) => hoolayCycles.find((cycle) => cycle.phase === phaseIndex + 1);
  const cadence = type === 'boss' ? 2 : type === 'elite' ? 3 : 4;
  const fallbackAoeMult = type === 'boss' ? 0.9 : 0.75;
  const fallbackHeavyMult = type === 'boss' ? 1.8 : 1.5;

  const single: Ability = {
    id: 'basic',
    kind: 'basic',
    name: '普通攻擊',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const target = pickAlly(ctx, self);
      if (target < 0) return;
      ctx.attack(self, target, atkHit(element, 'basic', 1.0, 0, { name: '普通攻擊' }), 'basic', '普通攻擊');
    },
  };
  const special: Ability = {
    id: 'skill',
    kind: 'skill',
    name: '特殊攻擊',
    energy: 0,
    sp: 0,
    use: (ctx, self) => {
      const allies = ctx.enemiesOf(self);
      if (allies.length === 0) return;
      const phaseSkills = skillsForPhase(enemy, wiki, ctx.unit(self).phase);
      const turns = Math.max(1, ctx.unit(self).turns);
      if ((skillSet?.aiProfileStatus === 'mismatch' || skillSet?.aiSkillLinkStatus === 'partial') && turns === 1) {
        ctx.note(`AI 配置存在待核对项：${skillSet.aiProfileWarnings?.join('；') || `技能触发键关联状态为 ${skillSet.aiSkillLinkStatus}`}；技能过滤仅采用已验证的 SkillName/SkillTriggerKey 关联。`);
      }
      const sequenceId = usesNativeSkillSequence ? sequenceSkillIds[(turns - 1) % sequenceSkillIds.length] : undefined;
      const runtime = isHoolay ? hoolayRuntimeState(ctx, self) : { phaseTurns: 0 };
      const hoolayCycle = hasHoolayCycle ? hoolayCycleForPhase(ctx.unit(self).phase) : undefined;
      const cycleSkillName = hoolayCycle?.skills?.length
        ? hoolayCycle.skills[runtime.phaseTurns % hoolayCycle.skills.length]
        : undefined;
      let selected: RuntimeEnemySkill | undefined;

      // Hoolay's ConfigAI uses an AIFlag state machine. For linked LycanKing
      // profiles, replay the extracted phase-specific SkillName transitions.
      if (cycleSkillName) {
        selected = phaseSkills.find((skill) => skill.raw?.triggerKey === cycleSkillName);
        if (!selected) {
          ctx.note(`呼雷 AI 当前阶段要求 ${cycleSkillName}，但该技能未通过本阶段 SkillList/PhaseList 校验；本回合不以其他技能代替。`);
          return;
        }
      // If ConfigAI selects UseSequencedSkill and the sequence IDs are linked to this
      // MonsterConfig row, follow that game's static sequence. Never replace a sequence
      // utility/unknown move with a fabricated heavy hit: emit a visible note instead.
      } else if (usesNativeSkillSequence && sequenceId) {
        selected = phaseSkills.find((skill) => skill.raw?.id === sequenceId);
        if (!selected) {
          ctx.note(`遊戲 AI 序列要求技能 ${sequenceId}，但它在目前階段不是已建模的傷害技能；本回合保留未建模，不以猜測傷害代替。`);
          return;
        }
      } else {
        if (phaseSkills.length === 0) {
          const target = pickAlly(ctx, self);
          if (target >= 0) ctx.attack(self, target, atkHit(element, 'skill', fallbackHeavyMult, 0, { name: '強力攻擊' }), 'skill', '強力攻擊');
          return;
        }
        selected = phaseSkills[(Math.floor(turns / cadence) - 1 + phaseSkills.length) % phaseSkills.length];
      }
      if (!selected) {
        ctx.note('目前階段沒有可執行的敵方傷害技能資料；本回合不以猜測倍率代替。');
        return;
      }
      const raw = selected.raw;
      const skillName = selected.name || '敵方特殊攻擊';
      const skillElement = damageElement(raw?.damageType, element);
      const targetKind = /群攻/.test(selected.tag) || /除自身外的所有目标|对我方全体|对我方所有目标/.test(selected.desc)
        ? 'aoe' : /擴散|扩散/.test(selected.tag) ? 'blast' : 'single';
      const fallbackMultiplier = targetKind === 'aoe' ? fallbackAoeMult : targetKind === 'blast' ? fallbackHeavyMult * 0.65 : fallbackHeavyMult;
      // Hoolay's Skill02 has explicit main/adjacent parameters. For multi-parameter
      // Skill03/04, the first entry is retained as a candidate, not a fully verified formula.
      const hoolayDamageCandidate = isHoolay && raw?.triggerKey !== 'Skill02'
        && Boolean(raw?.paramList.length) && /造成.{0,16}(伤害|属性伤害)/.test(selected.desc)
        ? raw!.paramList[0]
        : null;
      const multiplier = raw?.directMultiplierCandidate ?? hoolayDamageCandidate ?? fallbackMultiplier;
      const toughness = raw?.spHitBase ?? 0;
      const hoolayBlastRatios = isHoolay && raw?.triggerKey === 'Skill02'
        && /指定我方单体及相邻目标/.test(selected.desc) && raw.paramList.length === 2
        ? raw.paramList
        : null;
      let targets: number[] = [];

      if (targetKind === 'aoe') {
        targets = allies;
        ctx.attack(self, targets, atkHit(skillElement, 'skill', multiplier, toughness, { name: skillName }), 'skill', skillName);
      } else if (targetKind === 'blast') {
        const main = pickAlly(ctx, self);
        if (main < 0) return;
        const at = allies.indexOf(main);
        const sides = [allies[at - 1], allies[at + 1]].filter((target): target is number => target !== undefined && target !== main);
        targets = [main, ...sides];
        const mainMultiplier = hoolayBlastRatios?.[0] ?? multiplier;
        const sideMultiplier = hoolayBlastRatios?.[1] ?? multiplier * 0.5;
        ctx.attack(self, main, atkHit(skillElement, 'skill', mainMultiplier, toughness, { name: skillName }), 'skill', skillName);
        for (const side of sides) if (ctx.alive(side)) {
          ctx.attack(self, side, atkHit(skillElement, 'skill', sideMultiplier, toughness, { name: skillName }), 'skill', skillName);
        }
        if (hoolayBlastRatios) {
          ctx.note(`已按呼雷原始技能参数分别计算主目标 ${mainMultiplier} 倍、相邻目标 ${sideMultiplier} 倍；参数语义由技能“指定单体及相邻目标”校验。`);
        }
      } else {
        const target = pickAlly(ctx, self);
        if (target < 0) return;
        targets = [target];
        ctx.attack(self, target, atkHit(skillElement, 'skill', multiplier, toughness, { name: skillName }), 'skill', skillName);
      }

      for (const target of targets) {
        if (!ctx.alive(target)) continue;
        if (/速度降低|减速|降低速度/.test(selected.desc)) {
          tryDebuff(ctx, self, target, { id: 'enemy:slow', name: '減速', kind: 'debuff', stats: { SPD_P: -0.15 }, turns: 2 }, 1.0);
        }
        if (/灼烧/.test(selected.desc)) {
          tryDebuff(ctx, self, target, { id: 'enemy:burn', name: '灼燒', kind: 'dot', turns: 2, dot: { element: 'Fire', name: '灼燒', scaling: { ATK: 0.5 } } }, 1.0);
        }
      }
      if (isFullHoolay && raw?.triggerKey === 'Skill03') {
        // SkillP05 / 赤月之力: each Skill03 use increases Hoolay's outgoing damage by 5%.
        ctx.apply(self, {
          id: 'enemy:hoolay:red-moon-power',
          name: '赤月之力',
          kind: 'buff',
          stats: { DMG_P: 0.05 },
          maxStacks: 99,
        }, self);
        ctx.note('触发「赤月之力」：呼雷每次施放「雷动风咆，摧枯灭朽」后，造成的伤害提高 5%。');
      }
      if (/行动延后|行動延後|恐惧萦绕|恐懼縈繞|召唤|召喚/.test(selected.desc)) {
        ctx.note(`「${skillName}」包含特殊效果；当前版本只模拟伤害/已识别的减速或灼烧，延后、恐惧控制或召唤行动部分尚未完整建模。`);
      }
      if (hoolayDamageCandidate !== null) {
        ctx.note(`呼雷技能参数拟合：使用 ParamList 首项 ${hoolayDamageCandidate} 作为伤害倍率候选；该多参数映射仍需逐技能实战校准。`);
      }
      if (raw && raw.directMultiplierCandidate !== null) {
        ctx.note(`倍率数据：${multiplier}（原始单参数候选值，尚未逐技能实战校准）`);
      } else if (raw && hoolayDamageCandidate === null && !hoolayBlastRatios) {
        ctx.note(`技能参数：ParamList [${raw.paramList.join(', ')}]；由于无法安全判定各参数的伤害语义，本次伤害使用通用估算倍率 ${fallbackMultiplier}。`);
      }
    },
  };

  return {
    id: `enemykit:${enemy.id}`,
    name: enemy.name,
    ...(isHoolay ? {
      createState: () => ({ phaseTurns: 0 }),
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        const runtime = hoolayRuntimeState(ctx, self);
        if (event.type === 'turnEnd' && event.unit === self) runtime.phaseTurns += 1;
        if (event.type === 'phaseChange' && event.unit === self) {
          runtime.phaseTurns = 0;
          if (isFullHoolay && event.phase >= 2) {
            ctx.apply(self, {
              id: 'enemy:hoolay:moon-rage',
              name: '月狂',
              kind: 'buff',
              stats: { SPD_P: 0.3 },
            }, self);
            ctx.note('呼雷进入第三阶段，触发「呼召」：立即进入月狂状态（速度提高 30%）；狼群行动加速尚未建模。');
          }
        }
        if (event.type === 'break' && event.target === self && isFullHoolay) {
          if (ctx.removeStatus(self, 'enemy:hoolay:moon-rage')) {
            ctx.note('呼雷被击破，「月狂」状态结束。');
          }
        }
      },
    } : {}),
    abilities: { basic: single, skill: special },
    options: () => [{ ability: 'basic', targets: [] }, { ability: 'skill', targets: [] }],
    decide: (ctx: Ctx, self: number) => {
      const turns = ctx.unit(self).turns;
      const phaseIndex = ctx.unit(self).phase;
      const phaseSkills = skillsForPhase(enemy, wiki, phaseIndex);
      const hasScriptedPool = phaseSkills.length > 0;
      const useSpecial = ((hasHoolayCycle && Boolean(hoolayCycleForPhase(phaseIndex))) || usesNativeSkillSequence)
        ? true
        : turns > 0 && turns % cadence === 0 && (hasScriptedPool || (flagsOf(skillsAtPhase(wiki, phaseIndex)).count > 1));
      return { ability: useSpecial ? 'skill' : 'basic', targets: [] };
    },
    modifyHit: (_ctx, _self, mods) => {
      // Scenario-level enemy damage bonus (e.g. a stage buff).
      if (cfg.dmgBoost) mods.dmgBoost += cfg.dmgBoost;
    },
  };
}

export function buildEnemyUnit(cfg: EnemyBuildOptions, order: number): UnitDef {
  const enemy = getEnemy(cfg.enemyId);
  if (!enemy) throw new Error(`未找到敵人 ${cfg.enemyId}`);
  const level = cfg.level ?? 85;
  const stats = computeEnemyStats(enemy.id, { level, growth: cfg.growth ?? 1, hardGroup: cfg.hardGroup, eliteGroup: cfg.eliteGroup });
  if (!stats) throw new Error(`無法計算敵人數值 ${cfg.enemyId}`);
  const wiki = getEnemyWiki(enemy.name);
  const type = RANK_TYPE[enemy.rank] ?? 'normal';
  const element: Element = wiki?.attackElement ?? 'Physical';
  // HP: an explicit `unitHp` (scenario rosters) wins; a multi-phase boss splits it across its
  // phase bars by the PhaseList ratios. Multi-phase bosses: every phase is its own HP bar; the
  // unit's base HP is the first phase.
  let phaseHps: number[];
  if (cfg.unitHp !== undefined) {
    const total = Math.max(1, Math.round(cfg.unitHp * (cfg.hpMult ?? 1)));
    if (stats.phaseHps.length > 1) {
      const sum = stats.phaseHps.reduce((a, b2) => a + b2, 0);
      phaseHps = stats.phaseHps.map((r) => Math.max(1, Math.round((total * r) / sum)));
      phaseHps[phaseHps.length - 1] += total - phaseHps.reduce((a, b2) => a + b2, 0);
    } else {
      phaseHps = [total];
    }
  } else {
    const hpMult = cfg.hpMult ?? 1;
    phaseHps = stats.phaseHps.map((value) => Math.max(1, Math.round(value * hpMult)));
  }
  const phases = phaseHps.length > 1 ? phaseHps : undefined;
  const atk = Math.max(1, Math.round(stats.atk * (cfg.atkMult ?? 1)));
  return {
    key: `enemy:${enemy.id}:${order}`,
    name: cfg.name ?? enemy.name,
    side: 'enemy',
    order,
    element,
    level,
    base: { HP: phaseHps[0], ATK: atk, DEF: stats.def, SPD: stats.spd },
    trace: {},
    equipment: {},
    maxEnergy: 0,
    kit: enemyKit(enemy, type, element, cfg),
    enemy: {
      maxToughness: stats.maxToughness,
      weaknesses: stats.weaknesses,
      res: stats.resistances,
      effectRes: stats.effectRes,
      dmgReduction: cfg.dmgReduction ?? 0,
      controlImmune: cfg.controlImmune ?? type === 'boss',
      rank: type,
      phases,
    },
  };
}

/** Default enemy of the demo scenario. */
export const DEMO_ENEMY_ID = '501211002';
