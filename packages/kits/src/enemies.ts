import type { Ability, Ctx, Element, Kit, UnitDef, HitMods } from '../../engine/src/index.ts';
import { computeEnemyStats, getEnemy, getEnemyWiki, getEnemySkillSet, type EnemyData, type EnemyWikiData, type EnemySkillRecordData } from '../../data/src/index.ts';
import { atkHit, enemyDamageElement, hasEnergyGauge, pickAlly, tryDebuff } from './helpers.ts';
import { scriptedEnemyKit } from './bossScript.ts';
import { activateUltimate } from './scenarioEndgame.ts';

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

function isCombatSkill(skill: SkillLite): boolean {
  if (/天赋|强化|被动|其他/.test(skill.tag)) return false;
  return /单攻|扩散|群攻|妨害|攻击/.test(skill.tag) || /造成.{0,12}(伤害|属性伤害)/.test(skill.desc);
}

function skillsForPhase(enemy: EnemyData, wiki: EnemyWikiData | undefined, phaseIndex: number): RuntimeEnemySkill[] {
  // Lotus are encounter objects with utility / conditional skills. Their dedicated kits handle
  // the currently mapped cooperation abilities; never feed their incomplete Wiki skill tags into
  // the generic damage fallback.
  if (enemy.id === '8012204' || enemy.id === '8012214') return [];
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



interface HoolayRuntimeState {
  phaseTurns: number;
  forceFinisher: boolean;
  skipNextIrateEvent: boolean;
}

function hoolayRuntimeState(ctx: Ctx, self: number): HoolayRuntimeState {
  const current = ctx.unit(self).mods[0] as Partial<HoolayRuntimeState> | null | undefined;
  if (current && typeof current === 'object') {
    current.phaseTurns ??= 0;
    current.forceFinisher ??= false;
    current.skipNextIrateEvent ??= false;
    return current as HoolayRuntimeState;
  }
  const created: HoolayRuntimeState = { phaseTurns: 0, forceFinisher: false, skipNextIrateEvent: false };
  ctx.unit(self).mods[0] = created;
  return created;
}

const HOOLAY_BLOODLUST = 'enemy:hoolay:bloodlust';
const HOOLAY_MOON_RAGE = 'enemy:hoolay:moon-rage';
const HOOLAY_IRATE = 'enemy:hoolay:irate';
const HOOLAY_FEAR_LINGERING = 'enemy:hoolay:fear-lingering';
const HOOLAY_FEAR = 'enemy:hoolay:fear';

function hoolayOwnedUnits(ctx: Ctx, self: number, kind?: 'wolf' | 'queue' | 'moon-rage-countdown'): number[] {
  const ownerKey = ctx.def(self).key;
  const units: number[] = kind === undefined ? [self] : [];
  for (let index = 0; index < ctx.count(); index++) {
    const def = ctx.def(index);
    if (def.enemySummonOwnerKey !== ownerKey) continue;
    if (kind && def.enemySummonKind !== kind) continue;
    if (!kind && (def.enemySummonKind === 'queue' || def.enemySummonKind === 'moon-rage-countdown')) continue;
    units.push(index);
  }
  return units;
}

/** Resolve each wolf's own Moon Rage speed from its passive record instead of copying Hoolay's value. */
function hoolayMoonRageSpeed(ctx: Ctx, unit: number, fallback: number): number {
  const key = ctx.def(unit).key;
  const match = /:wolf:(\d+)$/.exec(key) ?? /^enemy:(\d+):/.exec(key);
  if (!match) return fallback;
  const enemy = getEnemy(match[1]);
  if (!isHoolayWolfEnemy(enemy)) return fallback;
  const passive = getEnemySkillSet(match[1])?.skills.find((skill) => skill.triggerKey === 'Skill02');
  const speed = passive?.paramList[0];
  return typeof speed === 'number' && Number.isFinite(speed) && speed >= 0 && speed <= 2 ? speed : fallback;
}

function setHoolayStacks(ctx: Ctx, target: number, id: string, name: string, stacks: number, source: number, maxStacks: number): void {
  ctx.removeStatus(target, id);
  const count = Math.max(0, Math.min(maxStacks, Math.floor(stacks)));
  for (let index = 0; index < count; index++) {
    ctx.apply(target, { id, name, kind: 'buff', maxStacks }, source);
  }
}

function hoolayRawSkill(skillSet: ReturnType<typeof getEnemySkillSet>, triggerKey: string): EnemySkillRecordData | undefined {
  return skillSet?.skills.find((skill) => skill.triggerKey === triggerKey);
}

function isHoolayFamily(enemy: EnemyData): boolean {
  // The 2034014-series encounter is a different Lycan King variant (血鸣狂噬 / 噬月),
  // not the classic Moon Rage / 啸月之狼 Hoolay model. Identify by mechanics, not ID prefix.
  const skillSet = getEnemySkillSet(enemy.id);
  const p01 = skillSet?.skills.find((skill) => skill.triggerKey === 'SkillP01');
  const p02 = skillSet?.skills.find((skill) => skill.triggerKey === 'SkillP02');
  return Boolean(p01 && /战首月狂|月狂/.test(p01.name) && p02 && /啸月之狼/.test(p02.name));
}

function isHoolayWolfEnemy(enemy: EnemyData | undefined): boolean {
  return Boolean(enemy && /^20320/.test(enemy.id) && /玄爪狼卒|蚀月狼卒|狼卒/.test(enemy.name));
}

function isCocoliaP2Enemy(enemy: EnemyData, skillSet: ReturnType<typeof getEnemySkillSet>): boolean {
  return Boolean(
    skillSet?.aiPath?.includes('Monster_W1_CocoliaP2_00_AI.json')
    && skillSet.aiProfileStatus === 'matched'
    && skillSet.skills.some((skill) => skill.triggerKey === 'Skill10')
    && skillSet.skills.some((skill) => skill.triggerKey === 'Skill09')
    && (enemy.phases?.length ?? enemy.maxPhase) >= 2,
  );
}

interface AventurineGambleState {
  aiCounter: number;
  gambleMode: 'single' | 'all' | 'all-total' | null;
  gambleTargets: Array<{ key: string; points: number }>;
  bossPoints: number;
  pointMultiplier: number;
  oddsMultiplier: number;
  oddsCap: number;
  gamblesOpened: number;
  pendingSingleLoss: string | null;
  pendingTeamResolve: boolean;
  pendingTeamLosses: string[];
}

function aventurineRuntimeState(ctx: Ctx, self: number): AventurineGambleState {
  const current = ctx.unit(self).mods[0] as Partial<AventurineGambleState> | null | undefined;
  if (current && typeof current === 'object') {
    current.aiCounter ??= 1;
    current.gambleMode ??= null;
    current.gambleTargets ??= [];
    current.bossPoints ??= 0;
    current.pointMultiplier ??= 1;
    current.oddsMultiplier ??= 1;
    current.oddsCap ??= 4;
    current.gamblesOpened ??= 0;
    current.pendingSingleLoss ??= null;
    current.pendingTeamResolve ??= false;
    current.pendingTeamLosses ??= [];
    return current as AventurineGambleState;
  }
  const created: AventurineGambleState = {
    aiCounter: 1, gambleMode: null, gambleTargets: [], bossPoints: 0, pointMultiplier: 1,
    oddsMultiplier: 1, oddsCap: 4, gamblesOpened: 0,
    pendingSingleLoss: null, pendingTeamResolve: false, pendingTeamLosses: [],
  };
  ctx.unit(self).mods[0] = created;
  return created;
}

const AVENTURINE_GAMBLE = 'enemy:aventurine:gamble';
const AVENTURINE_OBSERVER = 'enemy:aventurine:observer';
const AVENTURINE_TIME_COME = 'enemy:aventurine:time-come';
const AVENTURINE_GIFT = 'enemy:aventurine:fingo-gift';
const AVENTURINE_CURSE = 'enemy:aventurine:fingo-curse';

function setAventurineStacks(
  ctx: Ctx,
  target: number,
  id: string,
  name: string,
  kind: 'buff' | 'debuff',
  stacks: number,
  source: number,
  maxStacks: number,
  stats?: import('../../engine/src/index.ts').Stats,
  turns = 2,
): void {
  ctx.removeStatus(target, id);
  const count = Math.max(0, Math.min(maxStacks, Math.floor(stacks)));
  for (let index = 0; index < count; index++) ctx.apply(target, { id, name, kind, maxStacks, stats, turns }, source);
}

interface CocoliaRuntimeState {
  aiCounter: number;
  lockedTargetKey: string | null;
}

function cocoliaRuntimeState(ctx: Ctx, self: number): CocoliaRuntimeState {
  const current = ctx.unit(self).mods[0] as Partial<CocoliaRuntimeState> | null | undefined;
  if (current && typeof current === 'object') {
    current.aiCounter ??= 1;
    current.lockedTargetKey ??= null;
    return current as CocoliaRuntimeState;
  }
  const created: CocoliaRuntimeState = { aiCounter: 1, lockedTargetKey: null };
  ctx.unit(self).mods[0] = created;
  return created;
}

interface GepardRuntimeState {
  phaseTurns: number;
  counterArmed: boolean;
  counterUses: number;
}

function gepardRuntimeState(ctx: Ctx, self: number): GepardRuntimeState {
  const current = ctx.unit(self).mods[0] as Partial<GepardRuntimeState> | null | undefined;
  if (current && typeof current === 'object') {
    current.phaseTurns ??= 0;
    current.counterArmed ??= false;
    current.counterUses ??= 0;
    return current as GepardRuntimeState;
  }
  const created: GepardRuntimeState = { phaseTurns: 0, counterArmed: false, counterUses: 0 };
  ctx.unit(self).mods[0] = created;
  return created;
}

interface SequenceRuntimeState {
  /** Turns taken since entering the current phase (native sequenceSkillIds cursor). */
  turns: number;
}

function sequenceRuntimeState(ctx: Ctx, self: number): SequenceRuntimeState {
  const current = ctx.unit(self).mods[0] as Partial<SequenceRuntimeState> | null | undefined;
  if (current && typeof current === 'object') {
    current.turns ??= 0;
    return current as SequenceRuntimeState;
  }
  const created: SequenceRuntimeState = { turns: 0 };
  ctx.unit(self).mods[0] = created;
  return created;
}

/**
 * Hybrid enemy model. When imported game tables exist, skill IDs and PhaseList control phase
 * eligibility, ConfigAI SkillName values are linked to SkillTriggerKey, and the simple native
 * UseSequencedSkill policy and validated simple AIFlag loops are replayed. Conditional/weighted
 * ConfigAI graphs remain metadata and use the documented generic cadence fallback; unverified
 * multi-parameter formulas are not guessed.
 */
function enemyKit(enemy: EnemyData, type: 'normal' | 'elite' | 'boss', element: Element, cfg: EnemyBuildOptions): Kit {
  const wiki = getEnemyWiki(enemy.name);
  const skillSet = getEnemySkillSet(enemy.id);
  const sequenceSkillIds = skillSet?.sequenceSkillIds ?? [];
  const usesNativeSkillSequence = Boolean(skillSet?.aiDecisions?.length === 1 && skillSet.aiDecisions[0].sequenceBased && sequenceSkillIds.length > 0);
  const isHoolay = isHoolayFamily(enemy);
  const isHoolayWolf = isHoolayWolfEnemy(enemy);
  const isFullHoolay = isHoolay && (skillSet?.skills ?? []).some((skill) => skill.triggerKey === 'SkillP04') && (enemy.phases?.length ?? enemy.maxPhase) >= 3;
  const isCocolia = isCocoliaP2Enemy(enemy, skillSet);
  const isGepard = Boolean(
    skillSet?.aiProfileStatus === 'matched'
    && (skillSet.aiPath ?? '').includes('Gepard')
    && (skillSet.aiSkillCycles ?? []).some((cycle) => cycle.loop),
  );
  const isAventurineDice = /所有或一无所有/.test(enemy.name);
  if (enemy.id === '8012204' || enemy.id === '8012214') {
    const abundance = enemy.id === '8012204';
    const skill = skillSet?.skills.find((entry) => entry.triggerKey === (abundance ? 'Skill01' : 'Skill03'));
    const guardParams = skillSet?.skills.find((entry) => entry.triggerKey === 'PassiveSkill03')?.paramList ?? [];
    const blessingSkill = getEnemySkillSet('801502204')?.skills.find((entry) => entry.triggerKey === (abundance ? 'PassiveSkill03' : 'PassiveSkill02'));
    const blessingParams = blessingSkill?.paramList ?? [];
    const blessingAmount = blessingParams[0];
    const blessingTurns = blessingParams[1];
    const blessingId = abundance ? 'enemy:lotus:abundance-blessing' : 'enemy:lotus:destruction-blessing';
    const blessingName = abundance ? '豐饒增益' : '毀滅增益';
    const chosenPath = abundance ? 'abundance' : 'destruction';
    const blessingStat = abundance ? 'DMG_P' as const : 'BE' as const;
    const cooperate: Ability = {
      id: 'lotus-cooperate',
      name: abundance ? '不生' : '玄氣噬身',
      kind: 'skill',
      energy: 0,
      sp: 0,
      use: (ctx, self) => {
        const target = pickAlly(ctx, self);
        if (target < 0) return;
        if (!abundance) {
          // The linked Huanlong status is a dispellable debuff that lowers healable max HP by 40%.
          // The first raw parameter is used as the base-chance candidate; its exact field mapping
          // and the status duration are not exposed by the current generated skill record.
          const baseChance = skill?.paramList[0];
          if (typeof baseChance !== 'number' || !Number.isFinite(baseChance) || baseChance < 0 || baseChance > 1) {
            ctx.note('破滅玄蓮「玄氣噬身」缺少可用的基礎命中參數；未施加噬命。');
            return;
          }
          const landed = tryDebuff(ctx, self, target, {
            id: 'enemy:lotus:life-curse',
            name: '噬命',
            kind: 'debuff',
            dispelable: true,
            healableHpCapRatio: 0.6,
          }, baseChance);
          if (landed) ctx.note(`破滅玄蓮「玄氣噬身」使${ctx.def(target).name}陷入噬命：可回復生命上限降低 40%。`);
          return;
        }
        const amount = skill?.paramList[0];
        if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
          ctx.note('豐饒玄蓮「不生」缺少可用的能量扣除參數。');
          return;
        }
        if (!hasEnergyGauge(ctx.def(target))) {
          ctx.note(`豐饒玄蓮「不生」選中的${ctx.def(target).name}沒有普通能量計量，未扣除能量。`);
          return;
        }
        const drained = ctx.drainEnergy(target, amount, '豐饒玄蓮「不生」');
        ctx.note(`豐饒玄蓮「不生」使${ctx.def(target).name}能量減少 ${drained}。`);
      },
    };
    const wait: Ability = { id: 'lotus-wait', name: '等待本體命令', kind: 'skill', energy: 0, sp: 0, use: (ctx) => ctx.note(`${enemy.name}等待本體協同命令；獨立行動 AI 尚未建模。`) };
    return {
      id: `enemy-lotus-${enemy.id}`,
      name: enemy.name,
      abilities: { 'lotus-cooperate': cooperate, 'lotus-wait': wait },
      decide: () => ({ ability: 'lotus-wait', targets: [] }),
      options: () => [{ ability: 'lotus-wait', targets: [] }],
      modifyIncoming: (_ctx, _self, mods) => {
        if (enemy.id !== '8012214' || _ctx.unit(_self).broken) {
          if (enemy.id === '8012214') {
            const vulnerability = guardParams[2];
            if (typeof vulnerability === 'number' && Number.isFinite(vulnerability) && vulnerability >= 0 && vulnerability <= 1) mods.vuln += vulnerability;
          }
          return;
        }
        const reduction = guardParams[0];
        if (typeof reduction === 'number' && Number.isFinite(reduction) && reduction >= 0 && reduction <= 1) {
          mods.dmgReduction = Math.max(mods.dmgReduction ?? 0, reduction);
        }
      },
      on: (event, ctx, self) => {
        if (enemy.id === '8012214' && event.type === 'break' && event.target === self && !event.again) {
          const delay = guardParams[1];
          if (typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 && delay <= 2) {
            ctx.delay(self, delay);
            ctx.note(`破滅玄蓮「守備」被擊破：額外行動延後 ${Math.round(delay * 100)}%，並進入易傷狀態。`);
          }
        }
        if (event.type !== 'unitDown' || event.unit !== self) return;

        if (!abundance) {
          let cleansed = 0;
          for (const target of ctx.enemiesOf(self)) {
            for (let n = 0; n < 32; n++) {
              if (ctx.cleanse(target, 1) <= 0) break;
              cleansed++;
            }
          }
          ctx.note(`破滅玄蓮「玄氣歸身」觸發：驅散我方全隊可解除的負面效果（${cleansed} 個）。全隊治療與對本體固定傷害的參數映射仍未確認。`);
        }

        const ownerKey = ctx.def(self).enemySummonOwnerKey;
        const owner = ownerKey
          ? Array.from({ length: ctx.count() }, (_unused, index) => index).find((index) => ctx.def(index).key === ownerKey) ?? -1
          : -1;
        if (owner < 0) return;
        // The scripted Boss stores its rotation cursor in mods[0]; mods[1] is reserved
        // for the encounter-wide Lotus blessing choice and survives phase/status resets.
        const selectedPath = ctx.unit(owner).mods[1] as string | undefined;
        if (selectedPath && selectedPath !== chosenPath) {
          ctx.note(`${enemy.name}倒下，但本場已選擇另一種玄蓮增益；兩類增益不能並存。`);
          return;
        }
        if (!selectedPath) ctx.unit(owner).mods[1] = chosenPath;
        if (typeof blessingAmount !== 'number' || !Number.isFinite(blessingAmount) || blessingAmount < 0
          || typeof blessingTurns !== 'number' || !Number.isFinite(blessingTurns) || blessingTurns <= 0) {
          ctx.note(`${enemy.name}死亡：${blessingName}參數缺失，未套用增益。`);
          return;
        }
        const statValue = abundance ? { DMG_P: blessingAmount } : { BE: blessingAmount };
        let affected = 0;
        for (const target of ctx.enemiesOf(self)) {
          ctx.apply(target, {
            id: blessingId,
            name: blessingName,
            kind: 'buff',
            stats: statValue,
            turns: blessingTurns,
            maxStacks: 99,
          }, self);
          affected++;
        }
        ctx.note(`${enemy.name}死亡：我方獲得一層${blessingName}（${blessingStat} +${Math.round(blessingAmount * 100)}%，持續 ${blessingTurns} 回合；影響 ${affected} 名角色）。全隊能量／生命恢復量及對本體固定傷害仍未按未證實參數接入。`);
      },
    };
  }
  const isFullAventurineDice = isAventurineDice && (skillSet?.skills ?? []).some((skill) => /生命值最低为1/.test(skill.desc));
  const isCocoliaSpear = /无尽寒冬之槊|无尽寒冬之矛/.test(enemy.name);
  const isAventurine = Boolean(
    skillSet?.aiPath?.includes('Monster_W3_Aventurine_00_AI')
    && skillSet.skills.some((skill) => skill.triggerKey === 'Skill04')
    && skillSet.skills.some((skill) => skill.triggerKey === 'Skill06'),
  );
  const isFullAventurine = isAventurine && ((skillSet?.aiPath ?? '').includes('Aventurine_00_AI_RL') || (skillSet?.skills ?? []).some((skill) => skill.triggerKey === 'Skill08' && /狂热深渊/.test(skill.name)));
  
  const hoolayCycles = isHoolay && skillSet?.aiSkillLinkStatus === 'complete'
    && (skillSet.aiPath ?? '').includes('LycanKing')
    ? skillSet.aiSkillCycles ?? []
    : [];
  const hasHoolayCycle = hoolayCycles.length > 0;
  const hoolayCycleForPhase = (phaseIndex: number) => hoolayCycles.find((cycle) => cycle.phase === phaseIndex + 1);
  // A boss with a behaviour script (bossScripts/) runs it instead of the generic AI below.
  const scripted = scriptedEnemyKit(enemy, type, element, cfg);
  if (scripted) return scripted;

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

      // Dice are targetable but passive encounter objects; they do not spend action value.
      if (isAventurineDice) {
        ctx.note('「所有或一无所有」等待赌局参与者攻击；骰子本身不执行普通攻击。');
        return;
      }

      // Aventurine's ConfigAI is conditional and weighted. Reproduce the confirmed phase
      // sequence and the explicitly described gamble resolution, while keeping unknown AI
      // predicate weights out of the simulation rather than inventing hidden conditions.
      if (isAventurine) {
        const state = aventurineRuntimeState(ctx, self);
        const phase = ctx.unit(self).phase;
        const rawSkill = (key: string) => hoolayRawSkill(skillSet, key);
        const diceUnits = () => Array.from({ length: ctx.count() }, (_unused, index) => index)
          .filter((index) => ctx.def(index).enemySummonOwnerKey === ctx.def(self).key && /所有或一无所有/.test(ctx.def(index).name));
        const findTargetByKey = (key: string) => allies.find((index) => ctx.alive(index) && ctx.def(index).key === key) ?? -1;
        const applyGamble = (targets: number[], mode: 'single' | 'all' | 'all-total', multiplier = 1) => {
          state.gambleMode = mode;
          state.gambleTargets = targets.filter((index) => ctx.alive(index)).map((index) => ({ key: ctx.def(index).key, points: 0 }));
          state.bossPoints = 1 + Math.floor(ctx.random() * 6);
          state.pointMultiplier = multiplier;
          state.oddsMultiplier = 1;
          state.oddsCap = !isFullAventurine ? 1 : phase >= 2 ? 16 : phase >= 1 ? 8 : 4;
          state.gamblesOpened += 1;
          state.pendingTeamResolve = mode !== 'single';
          state.pendingTeamLosses = [];
          state.pendingSingleLoss = null;
          const participants = new Set(state.gambleTargets.map((item) => item.key));
          for (const target of allies) {
            if (!ctx.alive(target)) continue;
            ctx.removeStatus(target, AVENTURINE_OBSERVER);
            if (participants.has(ctx.def(target).key)) {
              ctx.apply(target, { id: AVENTURINE_GAMBLE, name: '赌局', kind: 'debuff', turns: 2, uncleanseable: true }, self);
            } else if (mode === 'single') {
              ctx.apply(target, { id: AVENTURINE_OBSERVER, name: '观局勿语', kind: 'debuff', turns: 2, uncleanseable: true }, self);
            }
          }
          const dice = summonDice();
          ctx.note(`诡弈砂金开启${mode === 'single' ? '单人' : mode === 'all-total' ? '全队总点数' : '全队'}赌局：砂金点数 ${state.bossPoints}，赔率起始 ×1${state.oddsCap > 1 ? `（上限 ×${state.oddsCap}）` : ''}，骰子${dice === undefined ? '已在场' : '加入战场'}；参与者攻击骰子时获得随机 1–6 点。`);
        };
        const clearObservers = () => {
          for (const target of allies) ctx.removeStatus(target, AVENTURINE_OBSERVER);
        };
        const applyOutcome = (entry: { key: string; points: number }, target: number, outcome: 'win' | 'lose' | 'draw') => {
          ctx.removeStatus(target, AVENTURINE_GAMBLE);
          if (outcome === 'lose') {
            ctx.apply(target, { id: 'enemy:aventurine:bad-luck', name: '时运不济', kind: 'debuff', stats: { VULN: 0.2 }, turns: 2 }, self);
            setAventurineStacks(ctx, target, AVENTURINE_CURSE, '芬戈的诅咒', 'debuff', state.oddsMultiplier, self, state.oddsCap, { VULN: 0.1 }, 2);
            ctx.note(`${ctx.def(target).name} 点数 ${entry.points} 低于砂金 ${state.bossPoints}：赌局失败，获得 ${state.oddsMultiplier} 层「芬戈的诅咒」。`);
            return true;
          }
          if (outcome === 'win') {
            activateUltimate(ctx, target);
            ctx.apply(target, { id: 'enemy:aventurine:good-luck', name: '鸿运当头', kind: 'buff', stats: { DMG_P: 0.5 }, turns: 2 }, self);
            setAventurineStacks(ctx, target, AVENTURINE_GIFT, '芬戈的礼物', 'buff', state.oddsMultiplier, self, state.oddsCap, { DMG_P: 0.1 }, 2);
            ctx.note(`${ctx.def(target).name} 点数 ${entry.points} 高于砂金 ${state.bossPoints}：赌局获胜，终结技激活，获得 ${state.oddsMultiplier} 层「芬戈的礼物」。`);
            return false;
          }
          ctx.note(`${ctx.def(target).name} 与砂金点数相同（${entry.points}）：平局，不按胜负效果处理。`);
          return false;
        };
        const resolveTargets = (targets: string[], totalMode = false) => {
          const losers: string[] = [];
          if (totalMode) {
            const entries = state.gambleTargets.filter((entry) => targets.includes(entry.key));
            const total = entries.reduce((sum, entry) => sum + entry.points, 0);
            const outcome: 'win' | 'lose' | 'draw' = total > state.bossPoints ? 'win' : total < state.bossPoints ? 'lose' : 'draw';
            ctx.note(`全队总点数结算：我方合计 ${total} 点，砂金 ${state.bossPoints} 点，结果：${outcome === 'win' ? '全队获胜' : outcome === 'lose' ? '全队失败' : '平局'}。`);
            for (const entry of entries) {
              const target = findTargetByKey(entry.key);
              if (target < 0) continue;
              if (applyOutcome(entry, target, outcome)) losers.push(entry.key);
            }
          } else {
            for (const key of targets) {
              const entry = state.gambleTargets.find((item) => item.key === key);
              const target = findTargetByKey(key);
              if (!entry || target < 0) continue;
              const outcome: 'win' | 'lose' | 'draw' = entry.points > state.bossPoints ? 'win' : entry.points < state.bossPoints ? 'lose' : 'draw';
              if (applyOutcome(entry, target, outcome)) losers.push(key);
            }
          }
          clearObservers();
          return losers;
        };
        const summonDice = () => {
          const diceList = diceUnits();
          const active = diceList.find((index) => ctx.alive(index));
          if (active !== undefined) return active;
          const dice = diceList[0];
          if (dice !== undefined) ctx.summonEnemyUnit(dice, self);
          return dice;
        };
        const dismissDice = () => {
          for (const dice of diceUnits()) {
            if (!ctx.alive(dice)) continue;
            if (ctx.status(dice, AVENTURINE_TIME_COME)) {
              ctx.note('完整赌局骰子触发「败罚」：按原始被动描述应引爆并对诡弈砂金造成虚数伤害；原始被动未提供伤害倍率，本次记录触发并移除骰子，不虚构伤害数值。');
            }
            ctx.dismissEnemySummonUnit(dice);
          }
        };
        const useDamageSkill = (triggerKey: string, targets: number[]) => {
          const raw = rawSkill(triggerKey);
          if (!raw || targets.length === 0) return;
          const name = raw.name || triggerKey;
          const element = enemyDamageElement(raw.damageType, 'Imaginary');
          const multiplier = raw.directMultiplierCandidate ?? raw.paramList[0] ?? fallbackHeavyMult;
          for (const target of targets) {
            if (!ctx.alive(target)) continue;
            ctx.attack(self, target, atkHit(element, 'skill', multiplier, raw.spHitBase ?? 0, { name }), 'skill', name);
            if ((triggerKey === 'Skill06' || triggerKey === 'Skill07') && /禁锢/.test(raw.desc)) {
              const chance = raw.paramList[2] ?? 0.3;
              tryDebuff(ctx, self, target, { id: 'enemy:aventurine:imprison', name: '禁锢', kind: 'control', control: 'imprison', turns: 1 }, chance);
            }
          }
        };

        // A single-target bet resolves at that character's turn end; loss schedules Skill06.
        if (state.pendingSingleLoss) {
          const target = findTargetByKey(state.pendingSingleLoss);
          state.pendingSingleLoss = null;
          state.gambleMode = null;
          state.gambleTargets = [];
          if (target >= 0) useDamageSkill('Skill06', [target]);
          return;
        }
        // A whole-team bet resolves on Aventurine's next action and uses Skill07 only on losers.
        if (state.pendingTeamResolve) {
          const targetKeys = state.gambleTargets.map((item) => item.key);
          const losers = resolveTargets(targetKeys, state.gambleMode === 'all-total');
          state.pendingTeamLosses = [];
          state.pendingTeamResolve = false;
          state.gambleMode = null;
          state.gambleTargets = [];
          state.pointMultiplier = 1;
          state.oddsMultiplier = 1;
          dismissDice();
          if (losers.length > 0) useDamageSkill('Skill07', losers.map(findTargetByKey).filter((index) => index >= 0));
          else useDamageSkill('Skill01', [pickAlly(ctx, self)].filter((index) => index >= 0));
          state.aiCounter = 6;
          return;
        }

        // This follows the AIFlag transitions in the base and full ConfigAI files.
        // The source has a conditional OneMore modifier at flag 4; the engine does not yet
        // reproduce the upstream source of that modifier, so we take the non-OneMore branch.
        let triggerKey: string;
        if (phase === 0) {
          if (state.aiCounter === 1) { triggerKey = 'Skill01'; state.aiCounter = 2; }
          else if (state.aiCounter === 2) { triggerKey = 'Skill03'; state.aiCounter = 3; }
          else if (state.aiCounter === 3) { triggerKey = 'Skill02'; state.aiCounter = 4; }
          else { triggerKey = 'Skill04'; state.aiCounter = 1; }
        } else {
          if (state.aiCounter === 1) { triggerKey = 'Skill02'; state.aiCounter = 2; }
          else if (state.aiCounter === 2) { triggerKey = 'Skill01'; state.aiCounter = 3; }
          else if (state.aiCounter === 3) { triggerKey = 'Skill03'; state.aiCounter = 4; }
          else if (state.aiCounter === 4) {
            triggerKey = phase >= 2 ? 'Skill08' : 'Skill05';
            state.aiCounter = 5;
          } else if (state.aiCounter === 6) {
            triggerKey = 'Skill02'; state.aiCounter = 3;
          } else if (state.aiCounter === 7) {
            triggerKey = 'Skill02'; state.aiCounter = 2;
          } else {
            // Flag 5 is normally consumed by pendingTeamResolve above. If a snapshot is
            // resumed between the AI decision and the gamble settlement, resolve safely here.
            triggerKey = 'Skill01'; state.aiCounter = 6;
          }
        }
        const raw = rawSkill(triggerKey);
        if (!raw) {
          ctx.note(`诡弈砂金 AI 选择 ${triggerKey}，但当前敌人变体没有该技能，跳过未知动作。`);
          return;
        }
        const name = raw.name || triggerKey;
        if (triggerKey === 'Skill04') {
          const target = pickAlly(ctx, self);
          if (target >= 0) applyGamble([target], 'single');
          return;
        }
        if (triggerKey === 'Skill05' || triggerKey === 'Skill08') {
          applyGamble(allies, triggerKey === 'Skill08' ? 'all-total' : 'all', triggerKey === 'Skill08' ? 2 : 1);
          if (triggerKey === 'Skill08') ctx.note('「狂热深渊」：参与者按双倍倍率累计点数，赌局结束时比较全队总点数。');
          return;
        }
        if (triggerKey === 'Skill02') {
          const count = Math.max(1, Math.min(8, Math.round(raw.paramList[1] ?? 5)));
          const perHit = raw.paramList[0] ?? 1.1;
          for (let hit = 0; hit < count; hit++) {
            const target = pickAlly(ctx, self);
            if (target >= 0) ctx.attack(self, target, atkHit('Imaginary', 'skill', perHit, raw.spHitBase ?? 0, { name }), 'skill', `${name} ${hit + 1}/${count}`);
          }
          return;
        }
        if (triggerKey === 'Skill03') {
          useDamageSkill(triggerKey, allies);
          const rawLoss = Math.abs(raw.paramList[1] ?? 10);
          for (const target of allies) {
            if (!hasEnergyGauge(ctx.def(target))) continue;
            const unit = ctx.unit(target);
            const energyLoss = rawLoss > 0 && rawLoss < 1 ? rawLoss * ctx.def(target).maxEnergy : (rawLoss || 10);
            const lost = Math.min(unit.energy, energyLoss);
            if (lost > 0) {
              unit.energy = Math.max(0, unit.energy - lost);
              ctx.touch(target);
              ctx.note(`${ctx.def(target).name} 能量 -${lost}（${name}）。`);
            }
          }
          return;
        }
        useDamageSkill(triggerKey, [pickAlly(ctx, self)].filter((index) => index >= 0));
        return;
      }

      // Cocolia P2 uses the original AI counter rather than the generic every-N-turn cadence.
      if (isCocolia) {
        const state = cocoliaRuntimeState(ctx, self);
        const phase = ctx.unit(self).phase;
        const counter = state.aiCounter;
        let triggerKey: string;
        if (phase === 0) {
          if ([1, 5, 6, 7].includes(counter)) triggerKey = 'Skill01';
          else if ([2, 8].includes(counter)) triggerKey = 'Skill10';
          else if ([3, 9].includes(counter)) triggerKey = 'Skill06';
          else triggerKey = 'Skill02';
        } else {
          triggerKey = counter === 1 ? 'Skill07' : counter === 2 ? 'Skill08' : 'Skill09';
        }
        const rawCocolia = hoolayRawSkill(skillSet, triggerKey);
        if (!rawCocolia) {
          ctx.note(`可可利亚原始 AI 计数器 ${counter} 选择 ${triggerKey}，但该技能未在当前数据集中找到；本回合不猜测替代技能。`);
          return;
        }
        const name = rawCocolia.name || triggerKey;
        const skillElement = enemyDamageElement(rawCocolia.damageType, element);
        const findOwnedSpears = () => Array.from({ length: ctx.count() }, (_unused, index) => index)
          .filter((index) => ctx.def(index).enemySummonOwnerKey === ctx.def(self).key && ctx.def(index).enemySummonKind === 'other');
        if (triggerKey === 'Skill10') {
          const target = pickAlly(ctx, self);
          state.lockedTargetKey = target >= 0 ? ctx.def(target).key : null;
          if (target >= 0) ctx.note(`可可利亚施放「${name}」：锁定 ${ctx.def(target).name}，下一次「裂魂寒流」优先攻击该目标。`);
          state.aiCounter += 1;
          return;
        }
        if (triggerKey === 'Skill02') {
          const spears = findOwnedSpears();
          let summoned = 0;
          for (const spear of spears) if (!ctx.alive(spear) && ctx.summonEnemyUnit(spear, self)) summoned += 1;
          ctx.note(`可可利亚施放「${name}」：召唤 ${summoned} 把「无尽寒冬之槊」。`);
          state.aiCounter = 5;
          return;
        }
        if (triggerKey === 'Skill08') {
          state.aiCounter = 3;
          const chargeDelay = Math.max(0, (rawCocolia.delayRatio ?? 1) - 1);
          if (chargeDelay > 0) ctx.delay(self, chargeDelay);
          ctx.note(`可可利亚施放「${name}」进入蓄力；DelayRatio=${rawCocolia.delayRatio ?? 'unknown'} 按超过 1 的部分折算为 ${chargeDelay} 倍行动延后；下一次行动将释放「${hoolayRawSkill(skillSet, 'Skill09')?.name ?? '创世绝响'}」。`);
          return;
        }
        const isAoe = triggerKey === 'Skill09';
        let targets: number[];
        if (isAoe) {
          targets = allies;
        } else {
          let target = -1;
          if (triggerKey === 'Skill06' && state.lockedTargetKey) {
            target = allies.find((unit) => ctx.def(unit).key === state.lockedTargetKey && ctx.alive(unit)) ?? -1;
          }
          if (target < 0) target = pickAlly(ctx, self);
          targets = target >= 0 ? [target] : [];
          if (triggerKey === 'Skill06') state.lockedTargetKey = null;
        }
        if (targets.length > 0) {
          const multiplier = rawCocolia.directMultiplierCandidate ?? (rawCocolia.paramList.length === 1 ? rawCocolia.paramList[0] : fallbackHeavyMult);
          for (const target of targets) {
            if (!ctx.alive(target)) continue;
            ctx.attack(self, target, atkHit(skillElement, 'skill', multiplier, rawCocolia.spHitBase ?? 0, { name }), 'skill', name);
            if (triggerKey === 'Skill07' && /禁锢/.test(rawCocolia.desc)) {
              const chance = rawCocolia.paramList.length >= 3 ? Math.max(0, Math.min(1, rawCocolia.paramList[2])) : 0.5;
              tryDebuff(ctx, self, target, { id: 'enemy:cocolia:imprison', name: '禁锢', kind: 'control', control: 'imprison', turns: 1 }, chance);
            }
            if (triggerKey === 'Skill06' && /冻结/.test(rawCocolia.desc)) {
              ctx.note('该可可利亚变体的「裂魂寒流」带冻结描述，但原始技能记录没有明确独立概率参数；当前只记录机制，不虚构命中率。');
            }
          }
        }
        if (phase === 0) state.aiCounter += 1;
        else state.aiCounter = counter >= 3 ? 1 : counter + 1;
        return;
      }
      // Gepard's raw ConfigAI SkillName cycles are direct phase loops. Skill05 locks a
      // target for his allies, Skill08 arms a one-use counter, and the combat skills use
      // the corresponding raw SkillTriggerKey/ParamList.
      if (isGepard) {
        const state = gepardRuntimeState(ctx, self);
        const phaseNumber = ctx.unit(self).phase + 1;
        const cycle = skillSet?.aiSkillCycles?.find((entry) => entry.phase === phaseNumber && entry.loop);
        if (!cycle?.skills.length) {
          ctx.note(`杰帕德第 ${phaseNumber} 阶段没有可验证的 AIFlag 循环，保留通用技能行为。`);
          return;
        }
        const triggerKey = cycle.skills[state.phaseTurns % cycle.skills.length];
        const raw = skillSet?.skills.find((skill) => skill.triggerKey === triggerKey && (skill.phaseList.length === 0 || skill.phaseList.includes(phaseNumber)));
        if (!raw) {
          ctx.note(`杰帕德原始 AI 循环选择 ${triggerKey}，但该技能未关联到当前阶段，跳过而不猜测替代动作。`);
          state.phaseTurns += 1;
          return;
        }
        const name = raw.name || triggerKey;
        if (triggerKey === 'Skill05') {
          const target = pickAlly(ctx, self);
          if (target >= 0) {
            ctx.apply(target, { id: 'enemy:gepard:locked-target', name: '围攻锁定', kind: 'debuff', turns: 2, uncleanseable: true }, self);
            ctx.note(`杰帕德施放「${name}」：锁定 ${ctx.def(target).name}；杰帕德及其他敌方单体攻击优先选择该目标。`);
          }
        } else if (triggerKey === 'Skill08') {
          state.counterArmed = true;
          state.counterUses = 0;
          ctx.note(`杰帕德施放「${name}」：进入持续至下次自身行动的反击姿态，下一次受到我方攻击时以「霜之惩击」反击一次。`);
        } else if (triggerKey === 'Skill04') {
          const multiplier = raw.paramList[0] ?? fallbackAoeMult;
          ctx.attack(self, allies, atkHit(enemyDamageElement(raw.damageType, 'Ice'), 'skill', multiplier, raw.spHitBase ?? 0, { name }), 'skill', name);
          const damageBoost = raw.paramList[1] ?? 0;
          if (damageBoost > 0) {
            ctx.apply(self, { id: 'enemy:gepard:damage-boost', name: '极寒增幅', kind: 'buff', stats: { DMG_P: damageBoost }, maxStacks: 99 }, self);
            ctx.note(`杰帕德的「${name}」按原始 ParamList[1] 增加 ${Math.round(damageBoost * 100)}% 伤害，可叠加。`);
          }
        } else {
          const target = pickAlly(ctx, self);
          if (target >= 0) {
            const multiplier = raw.directMultiplierCandidate ?? raw.paramList[0] ?? fallbackHeavyMult;
            ctx.attack(self, target, atkHit(enemyDamageElement(raw.damageType, 'Ice'), 'skill', multiplier, raw.spHitBase ?? 0, { name }), 'skill', name);
          }
        }
        state.phaseTurns += 1;
        return;
      }

      const phaseSkills = skillsForPhase(enemy, wiki, ctx.unit(self).phase);
      const turns = Math.max(1, ctx.unit(self).turns);
      if (enemy.id === '8012204') {
        const rawSkill = skillSet?.skills.find((skill) => skill.triggerKey === 'Skill01');
        const target = pickAlly(ctx, self);
        const amount = rawSkill?.paramList[0];
        if (target < 0 || !Number.isFinite(amount) || (amount ?? 0) <= 0) {
          ctx.note(`${ctx.def(self).name} 的「不生」缺少有效目標或能量參數；本次不猜測效果。`);
          return;
        }
        if (!hasEnergyGauge(ctx.def(target))) {
          ctx.note(`${ctx.def(self).name} 對 ${ctx.def(target).name} 施放「${rawSkill?.name ?? "不生"}」，但目標沒有普通能量計量。`);
          return;
        }
        const drained = ctx.drainEnergy(target, amount!, rawSkill?.name ?? '不生');
        ctx.note(`${ctx.def(self).name} 施放「${rawSkill?.name ?? "不生"}」：${ctx.def(target).name} 能量降低 ${drained} 點（原始參數 ${amount}）。`);
        return;
      }
      if (enemy.id === '8012214') {
        ctx.note(`${ctx.def(self).name} 的「玄氣噬身」尚未建模；不以通用強力攻擊代替破滅玄蓮技能。`);
        return;
      }
      if ((skillSet?.aiProfileStatus === 'mismatch' || skillSet?.aiSkillLinkStatus === 'partial') && turns === 1) {
        ctx.note(`AI 配置存在待核对项：${skillSet.aiProfileWarnings?.join('；') || `技能触发键关联状态为 ${skillSet.aiSkillLinkStatus}`}；技能过滤仅采用已验证的 SkillName/SkillTriggerKey 关联。`);
      }
      const sequenceState = usesNativeSkillSequence ? sequenceRuntimeState(ctx, self) : undefined;
      const sequenceTurn = sequenceState ? sequenceState.turns : Math.max(0, turns - 1);
      const sequenceId = usesNativeSkillSequence ? sequenceSkillIds[sequenceTurn % sequenceSkillIds.length] : undefined;
      if (sequenceState) sequenceState.turns = sequenceTurn + 1;
      const runtime: HoolayRuntimeState = isHoolay ? hoolayRuntimeState(ctx, self) : { phaseTurns: 0, forceFinisher: false, skipNextIrateEvent: false };
      const hoolayCycle = hasHoolayCycle ? hoolayCycleForPhase(ctx.unit(self).phase) : undefined;
      const cycleSkillName = hoolayCycle?.skills?.length
        ? hoolayCycle.skills[runtime.phaseTurns % hoolayCycle.skills.length]
        : undefined;
      const forcedFinisher = isHoolay && runtime.forceFinisher;
      let selected: RuntimeEnemySkill | undefined;

      if (forcedFinisher) {
        const finisher = hoolayRawSkill(skillSet, 'Skill05');
        if (finisher) selected = { name: finisher.name || '贪狼逐驰，血色临照', tag: finisher.tag || '单攻', desc: finisher.desc, raw: finisher };
        runtime.forceFinisher = false;
        runtime.skipNextIrateEvent = true;
        const p02 = hoolayRawSkill(skillSet, 'SkillP02')?.paramList ?? [];
        const irateThreshold = Math.max(1, Math.round(p02[0] ?? (isFullHoolay ? 10 : 8)));
        const irateReset = Math.max(1, Math.round(p02[3] ?? 4));
        setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', irateReset, self, Math.max(irateThreshold, irateReset));
        ctx.note(`「怒意」达到阈值：呼雷插入特殊行动「贪狼逐驰，血色临照」，并重置为 ${irateReset} 层怒意。`);
      }

      // Hoolay's ConfigAI uses an AIFlag state machine. For linked LycanKing
      // profiles, replay the extracted phase-specific SkillName transitions.
      if (selected) {
        // The Irate passive can insert Skill05 outside the normal ConfigAI rotation.
      } else if (cycleSkillName) {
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
      const skillElement = isHoolay && raw?.triggerKey === 'Skill04' ? 'Lightning' : enemyDamageElement(raw?.damageType, element);
      const targetKind = /群攻/.test(selected.tag) || /除自身外的所有目标|对我方全体|对我方所有目标/.test(selected.desc)
        ? 'aoe' : /擴散|扩散/.test(selected.tag) ? 'blast' : 'single';
      const fallbackMultiplier = targetKind === 'aoe' ? fallbackAoeMult : targetKind === 'blast' ? fallbackHeavyMult * 0.65 : fallbackHeavyMult;
      // Hoolay's Skill02 has explicit main/adjacent parameters. For multi-parameter
      // Skill03/04, the first entry is retained as a candidate, not a fully verified formula.
      // Hoolay Skill04 (裂地三舍) contains mixed utility/animation parameters; none has
      // a verified direct-damage mapping. Do not mistake ParamList[0] for its damage multiplier.
      const hoolayDamageCandidate = isHoolay && raw && (raw.triggerKey === 'Skill03' || raw.triggerKey === 'Skill04')
        && raw.paramList.length >= 1 && /造成.{0,16}(伤害|属性伤害)/.test(selected.desc)
        ? raw.paramList[0]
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
        if (isHoolay && /恐惧萦绕|恐懼縈繞/.test(selected.desc)) {
          const chanceValue = raw?.triggerKey === 'Skill03' ? (raw.paramList[1] ?? 1) : (raw?.paramList[2] ?? 0.6);
          const chance = Math.max(0, Math.min(1, chanceValue > 1 ? chanceValue / 100 : chanceValue));
          tryDebuff(ctx, self, target, { id: HOOLAY_FEAR_LINGERING, name: '恐惧萦绕', kind: 'debuff', turns: 2, uncleanseable: true }, chance);
        }
      }
      if (isHoolay && raw?.triggerKey === 'Skill04') {
        // ParamList[1] is the action-delay fraction candidate (0.3 in the standard form);
        // ParamList[0] is the small damage candidate. DelayRatio is the animation/action ratio, not the pull amount.
        const delayFraction = Math.max(0, Math.min(1, raw.paramList[1] ?? 0));
        if (delayFraction > 0) {
          let delayed = 0;
          for (let index = 0; index < ctx.count(); index++) {
            if (index === self || !ctx.alive(index)) continue;
            ctx.delay(index, delayFraction);
            delayed += 1;
          }
          ctx.note(`「裂地三舍，寸草不留」：按原始 ParamList[1]=${delayFraction} 将场上其余 ${delayed} 个存活单位行动延后（参数映射仍属候选，待实战对照）。`);
        }
      }
      if (isHoolay && raw?.triggerKey === 'Skill03' && /恐惧萦绕|恐懼縈繞/.test(selected.desc)) {
        ctx.note('「雷动风咆，摧枯灭朽」包含群体恐惧萦绕效果；本次按技能参数候选值应用恐惧标记。');
      }
      if (isHoolayWolf && ctx.status(self, HOOLAY_MOON_RAGE)) {
        if (/玄爪狼卒/.test(enemy.name) && /裂伤/.test(selected.desc)) {
          for (const target of targets) if (ctx.alive(target)) {
            tryDebuff(ctx, self, target, { id: 'enemy:hoolay:wolf-bleed', name: '裂伤', kind: 'dot', turns: 2, dot: { element: 'Physical', scaling: { ATK: 0.3 } } }, 1.0);
          }
        } else if (/蚀月狼卒/.test(enemy.name) && raw?.triggerKey === 'Skill01') {
          // The wolf's passive data carries a 0.3 self-heal candidate while attacking in Moon Rage.
          ctx.heal(self, self, { HP: 0.3 });
          ctx.note('「蚀月狼卒」处于月狂时，攻击后按被动参数候选恢复自身 30% 最大生命。');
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
      if (/召唤|召喚/.test(selected.desc)) {
        ctx.note(`「${skillName}」涉及召唤效果；由呼雷独立的狼群行动序列负责处理召唤，其他未识别召唤仍不自动推断。`);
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
    ...(usesNativeSkillSequence && !isHoolay && !isAventurine && !isCocolia && !isGepard ? {
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        // A new phase restarts its native SkillSequence from the first entry.
        if (event.type === 'phaseChange' && event.unit === self) sequenceRuntimeState(ctx, self).turns = 0;
      },
    } : {}),
    ...(isAventurine ? {
      // During an open gamble the die is the targetable encounter object; Aventurine's body stays
      // on the action bar (so it can resolve a team bet on its next action) but cannot be targeted.
      untargetable: (ctx: Ctx, self: number) => aventurineRuntimeState(ctx, self).gambleMode !== null,
      createState: (): AventurineGambleState => ({
        aiCounter: 1, gambleMode: null, gambleTargets: [], bossPoints: 0, pointMultiplier: 1,
        oddsMultiplier: 1, oddsCap: 4, gamblesOpened: 0,
        pendingSingleLoss: null, pendingTeamResolve: false, pendingTeamLosses: [],
      }),
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        const state = aventurineRuntimeState(ctx, self);
        const ownerKey = ctx.def(self).key;
        const dice = Array.from({ length: ctx.count() }, (_unused, index) => index)
          .filter((index) => ctx.def(index).enemySummonOwnerKey === ownerKey && /所有或一无所有/.test(ctx.def(index).name));
        const clearObservers = () => {
          for (let index = 0; index < ctx.count(); index++) if (ctx.def(index).side === 'ally') ctx.removeStatus(index, AVENTURINE_OBSERVER);
        };
        const dismissDice = () => {
          for (const index of dice) {
            if (!ctx.alive(index)) continue;
            if (ctx.status(index, AVENTURINE_TIME_COME)) {
              ctx.note('「败罚」触发：完整赌局骰子爆炸；因原始被动未提供伤害倍率，本次不臆造对砂金的虚数伤害。');
            }
            ctx.dismissEnemySummonUnit(index);
          }
        };
        if (event.type === 'battleStart') {
          for (const index of dice) ctx.dismissEnemySummonUnit(index);
        }
        if (event.type === 'afterHit' && ctx.def(event.source).side === 'ally') {
          const directKey = ctx.def(event.source).key;
          const ownerIndex = ctx.masterOf(event.source);
          const ownerKey = ownerIndex !== undefined && ownerIndex >= 0 ? ctx.def(ownerIndex).key : undefined;
          // Credit the attacker's own gamble entry first (so memosprites in a whole-team gamble earn
          // their own points), falling back to their master for non-participant summons (神君, 帳帳…)
          // or single-target gambles on the master.
          const entry = dice.includes(event.target)
            ? (state.gambleTargets.find((item) => item.key === directKey)
              ?? (ownerKey !== undefined ? state.gambleTargets.find((item) => item.key === ownerKey) : undefined))
            : undefined;
          if (entry) {
            const guaranteedSix = Boolean(ctx.status(event.target, AVENTURINE_TIME_COME));
            const rolled = guaranteedSix ? 6 : 1 + Math.floor(ctx.random() * 6);
            const gained = rolled * state.pointMultiplier * state.oddsMultiplier;
            entry.points += gained;
            ctx.note(`${ctx.def(event.source).name} 命中「所有或一无所有」：${guaranteedSix ? '时来固定 6 点' : `掷出 ${rolled} 点`} × 点数倍率 ${state.pointMultiplier} × 赔率 ${state.oddsMultiplier}，累计 ${entry.points}。`);
            if (isFullAventurine && event.target === dice[0]) {
              const nextOdds = Math.min(state.oddsCap, state.oddsMultiplier * 2);
              if (nextOdds !== state.oddsMultiplier) {
                state.oddsMultiplier = nextOdds;
                ctx.note(`首个骰子被命中，赔率翻倍至 ×${state.oddsMultiplier}（上限 ×${state.oddsCap}）。`);
              }
            }
          }
        }
        if (event.type === 'afterHit' && isFullAventurine && dice.includes(event.target)
          && ctx.unit(event.target).hp <= 1 + 1e-9 && !ctx.status(event.target, AVENTURINE_TIME_COME)) {
          ctx.apply(event.target, { id: AVENTURINE_TIME_COME, name: '时来', kind: 'buff' }, self);
          ctx.note('「所有或一无所有」生命值降至 1：获得「时来」，此后被赌局参与者命中时固定产生 6 点，并在赌局结束时触发「败罚」。');
        }
        if (event.type === 'turnEnd' && !event.extra && state.gambleMode === 'single') {
          const entry = state.gambleTargets.find((item) => item.key === ctx.def(event.unit).key);
          if (entry) {
            ctx.removeStatus(event.unit, AVENTURINE_GAMBLE);
            clearObservers();
            const lost = entry.points < state.bossPoints;
            if (lost) {
              ctx.apply(event.unit, { id: 'enemy:aventurine:bad-luck', name: '时运不济', kind: 'debuff', stats: { VULN: 0.2 }, turns: 2 }, self);
              setAventurineStacks(ctx, event.unit, AVENTURINE_CURSE, '芬戈的诅咒', 'debuff', state.oddsMultiplier, self, state.oddsCap, { VULN: 0.1 }, 2);
              state.pendingSingleLoss = entry.key;
              ctx.scheduleExtraTurn(self, 0);
              ctx.note(`单人赌局结算：${ctx.def(event.unit).name} ${entry.points} 点低于砂金 ${state.bossPoints} 点，获得 ${state.oddsMultiplier} 层「芬戈的诅咒」，砂金插入「败者退席」。`);
            } else if (entry.points > state.bossPoints) {
              activateUltimate(ctx, event.unit);
              ctx.apply(event.unit, { id: 'enemy:aventurine:good-luck', name: '鸿运当头', kind: 'buff', stats: { DMG_P: 0.5 }, turns: 2 }, self);
              setAventurineStacks(ctx, event.unit, AVENTURINE_GIFT, '芬戈的礼物', 'buff', state.oddsMultiplier, self, state.oddsCap, { DMG_P: 0.1 }, 2);
              ctx.note(`单人赌局结算：${ctx.def(event.unit).name} ${entry.points} 点高于砂金 ${state.bossPoints} 点，获得 ${state.oddsMultiplier} 层「芬戈的礼物」，赌局获胜。`);
            } else ctx.note(`单人赌局结算：双方均为 ${entry.points} 点，按平局处理。`);
            state.gambleMode = null;
            state.gambleTargets = [];
            state.pointMultiplier = 1;
            state.oddsMultiplier = 1;
            dismissDice();
          }
        }
        if (event.type === 'phaseChange' && event.unit === self) {
          state.aiCounter = 1;
          state.gambleMode = null;
          state.gambleTargets = [];
          state.pendingSingleLoss = null;
          state.pendingTeamResolve = false;
          state.pendingTeamLosses = [];
          state.pointMultiplier = 1;
          state.oddsMultiplier = 1;
          state.oddsCap = event.phase >= 2 ? 16 : event.phase >= 1 ? 8 : 4;
          clearObservers();
          for (let index = 0; index < ctx.count(); index++) ctx.removeStatus(index, AVENTURINE_GAMBLE);
          dismissDice();
          ctx.note(`诡弈砂金进入第 ${event.phase + 1} 阶段：AI 赌局计数器重置，赔率上限 ×${state.oddsCap}。`);
        }
        if (event.type === 'unitDown' && event.unit === self) {
          for (const index of dice) ctx.dismissEnemySummonUnit(index);
        }
      },
    } : {}),
    ...(isAventurineDice ? {
      cannotAct: () => true,
      minimumHp: () => 1,
      modifyIncoming: (_ctx: Ctx, _self: number, mods: HitMods) => {
        mods.minHp = Math.max(mods.minHp ?? 0, 1);
        if (!isFullAventurineDice) mods.dmgReduction = 1;
      },
    } : {}),
    ...(isGepard ? {
      createState: (): GepardRuntimeState => ({ phaseTurns: 0, counterArmed: false, counterUses: 0 }),
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        const state = gepardRuntimeState(ctx, self);
        if (event.type === 'phaseChange' && event.unit === self) {
          state.phaseTurns = 0;
          state.counterArmed = false;
          state.counterUses = 0;
          ctx.note(`杰帕德进入第 ${event.phase + 1} 阶段：重置 AIFlag 循环，按原始序列切换行动。`);
        }
        if (event.type === 'afterHit' && event.target === self && ctx.def(event.source).side === 'ally' && state.counterArmed && state.counterUses === 0
          && event.kind !== 'dot' && event.kind !== 'break' && event.kind !== 'superBreak'
          && ctx.alive(self) && !ctx.unit(self).broken
          && !ctx.unit(self).statuses.some((status) => status.control === 'frozen' || status.control === 'stun')
          && !ctx.isOffField(event.source)) {
          const counter = skillSet?.skills.find((skill) => skill.triggerKey === 'Skill02');
          if (counter) {
            // Disarm before the counter resolves so a reactive ally attack cannot re-enter the hook.
            state.counterArmed = false;
            state.counterUses = 1;
            const multiplier = counter.directMultiplierCandidate ?? counter.paramList[0] ?? fallbackHeavyMult;
            ctx.attack(self, event.source, atkHit(enemyDamageElement(counter.damageType, 'Ice'), 'skill', multiplier, counter.spHitBase ?? 0, { name: counter.name || '霜之惩击' }), 'skill', `${counter.name || '霜之惩击'}（反击）`);
            ctx.note(`杰帕德受到攻击后立即反击 ${ctx.def(event.source).name}；本次反击姿态已消耗。`);
          }
        }
        if (event.type === 'turnStart' && event.unit === self && state.counterArmed) {
          state.counterArmed = false;
          ctx.note('杰帕德的反击姿态持续至其再次行动，期间未触发则自然结束。');
        }
      },
    } : {}),
    ...(isCocolia ? {
      createState: (): CocoliaRuntimeState => ({ aiCounter: 1, lockedTargetKey: null }),
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        const state = cocoliaRuntimeState(ctx, self);
        if (event.type === 'phaseChange' && event.unit === self) {
          state.aiCounter = 1;
          state.lockedTargetKey = null;
          ctx.note('可可利亚进入第二阶段：AI 计数器重置，切换至「创世和弦 → 创世纪的前奏 → 创世绝响」循环；攻击属性按原始 SkillList 转为虚数。');
        }
        if (event.type === 'break' && event.target === self && !event.again && ctx.unit(self).phase > 0 && state.aiCounter === 3) {
          // Skill08 queues the charged Skill09; a Weakness Break cancels the queued finisher and
          // leaves her recharging on the next action.
          state.aiCounter = 2;
          ctx.note('可可利亚的蓄力被弱點擊破打斷：下次行動重新施放「创世纪的前奏」。');
        }
        if (event.type === 'unitDown' && event.unit === self) {
          for (let index = 0; index < ctx.count(); index++) {
            const def = ctx.def(index);
            if (def.enemySummonOwnerKey === ctx.def(self).key && def.enemySummonKind === 'other') ctx.dismissEnemySummonUnit(index);
          }
        }
      },
    } : {}),
    ...(isHoolay ? {
      createState: (): HoolayRuntimeState => ({ phaseTurns: 0, forceFinisher: false, skipNextIrateEvent: false }),
      on: (event: import('../../engine/src/events.ts').GameEvent, ctx: Ctx, self: number) => {
        const runtime = hoolayRuntimeState(ctx, self);
        const ownerKey = ctx.def(self).key;
        const p01 = hoolayRawSkill(skillSet, 'SkillP01')?.paramList ?? [];
        const p02 = hoolayRawSkill(skillSet, 'SkillP02')?.paramList ?? [];
        const p03Skill = hoolayRawSkill(skillSet, 'SkillP03');
        const p03 = p03Skill?.paramList ?? [];
        const bloodlustThreshold = Math.max(1, Math.round(p01[1] ?? 4));
        const irateThreshold = Math.max(1, Math.round(p02[0] ?? (isFullHoolay ? 10 : 8)));
        const irateInitial = Math.max(0, Math.round(p02[1] ?? 3));
        const irateReset = Math.max(1, Math.round(p02[3] ?? 4));
        const rageSpeed = p01[0] ?? (isFullHoolay ? 0.3 : 0.4);
        const rageDurationActions = Math.max(1, Math.round(p01[2] ?? (isFullHoolay ? 8 : 6)));

        const eligibleUnits = () => hoolayOwnedUnits(ctx, self).filter((unit) => ctx.def(unit).side === 'enemy');
        const setSharedBloodlust = (stacks: number) => {
          const count = Math.max(0, Math.min(bloodlustThreshold, Math.floor(stacks)));
          for (const unit of eligibleUnits()) {
            if (!ctx.alive(unit) || ctx.status(unit, HOOLAY_MOON_RAGE)) continue;
            setHoolayStacks(ctx, unit, HOOLAY_BLOODLUST, '嗜血', count, self, bloodlustThreshold);
          }
        };
        const clearMoonRage = (reason: string, keepCountdown = false) => {
          for (const unit of eligibleUnits()) {
            ctx.removeStatus(unit, HOOLAY_MOON_RAGE);
            ctx.removeStatus(unit, HOOLAY_BLOODLUST);
          }
          ctx.removeStatus(self, HOOLAY_IRATE);
          runtime.forceFinisher = false;
          const countdown = hoolayOwnedUnits(ctx, self, 'moon-rage-countdown')[0];
          if (!keepCountdown && countdown !== undefined && ctx.alive(countdown)) ctx.dismissEnemySummonUnit(countdown);
          ctx.note(reason);
        };
        const enterMoonRage = () => {
          const active = eligibleUnits().filter((unit) => ctx.alive(unit));
          const ownerWasActive = Boolean(ctx.status(self, HOOLAY_MOON_RAGE));
          for (const target of active) {
            if (ctx.status(target, HOOLAY_MOON_RAGE)) continue;
            ctx.removeStatus(target, HOOLAY_BLOODLUST);
            const targetRageSpeed = hoolayMoonRageSpeed(ctx, target, rageSpeed);
            ctx.apply(target, {
              id: HOOLAY_MOON_RAGE,
              name: '月狂',
              kind: 'buff',
              stats: { SPD_P: targetRageSpeed },
            }, self);
            ctx.note(`${ctx.def(target).name} 进入「月狂」：速度提高 ${(targetRageSpeed * 100).toFixed(0)}%。`);
          }
          if (!ctx.status(self, HOOLAY_MOON_RAGE)) return;
          if (!ownerWasActive) {
            setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', irateInitial, self, Math.max(irateThreshold, irateReset));
            const countdown = hoolayOwnedUnits(ctx, self, 'moon-rage-countdown')[0];
            if (countdown !== undefined && !ctx.alive(countdown)) {
              // The raw P01 third parameter is the countdown duration (6/8 Hoolay actions).
              // Convert those owner turns to AV using the current, post-Moon-Rage SPD so the timer
              // appears as its own action-bar marker rather than clearing after unrelated enemies act.
              const currentSpeed = Math.max(1, ctx.stats(self).SPD ?? ctx.unit(self).spd ?? 200);
              const countdownAv = (ctx.rules.cycleAv * rageDurationActions) / currentSpeed;
              ctx.summonEnemyUnit(countdown, self, { actionDelayAv: countdownAv });
              ctx.note(`「月狂」倒计时加入行动序列：按 ${rageDurationActions} 次呼雷自然行动換算為 ${countdownAv.toFixed(1)} AV（行动轴近似）。`);
            }
            const queue = hoolayOwnedUnits(ctx, self, 'queue').find((index) => ctx.alive(index));
            // P03's queue delay field is data-backed; the full variant's 0.6 value is an AV-ratio candidate.
            const queueDelayCandidate = !isFullHoolay && /行动延后/.test(p03Skill?.desc ?? '') ? (p03[1] ?? 0.15) : null;
            if (queue !== undefined && queueDelayCandidate !== null) ctx.delay(queue, Math.max(0, Math.min(1, queueDelayCandidate)));
            ctx.note(`呼雷进入月狂：怒意初始 ${irateInitial} 层、阈值 ${irateThreshold}${queueDelayCandidate !== null ? `；召集狼群按 ${queueDelayCandidate} 延后` : ''}。`);
            if (isFullHoolay) ctx.note('完整呼雷的 P03 在第三阶段声明召集狼群提速；原始 0.6/1.2/1.8 多参数尚未确认是速度倍率还是行动间隔，本次不将其误用为延后比例。');
          }
        };


        if (event.type === 'battleStart') {
          const queue = hoolayOwnedUnits(ctx, self, 'queue')[0];
          if (queue !== undefined && !ctx.alive(queue)) {
            ctx.summonEnemyUnit(queue, self);
            ctx.note('「听我孤嚎，群狼追从」：呼雷的召集狼群行动序列加入行动轴。');
          }
        }
        if (event.type === 'turnEnd' && event.unit === self) runtime.phaseTurns += 1;
        if (event.type === 'phaseChange' && event.unit === self) {
          runtime.phaseTurns = 0;
          if (isFullHoolay && event.phase >= 2) {
            enterMoonRage();
            ctx.note('呼雷进入第三阶段，触发「呼召」：立即进入月狂；召集狼群提速效果已见于原始描述，但其阶段参数映射尚未确认，暂不改变 queue 间隔。');
          }
        }
        if (event.type === 'enemySummon') {
          const summoned = event.unit;
          if (ctx.def(summoned).enemySummonOwnerKey === ownerKey && ctx.def(summoned).enemySummonKind === 'wolf') {
            const existingBloodlust = Math.max(ctx.stacks(self, HOOLAY_BLOODLUST), ...eligibleUnits().map((unit) => ctx.stacks(unit, HOOLAY_BLOODLUST)));
            if (ctx.status(self, HOOLAY_MOON_RAGE)) {
              const summonedRageSpeed = hoolayMoonRageSpeed(ctx, summoned, rageSpeed);
              ctx.apply(summoned, { id: HOOLAY_MOON_RAGE, name: '月狂', kind: 'buff', stats: { SPD_P: summonedRageSpeed } }, self);
              ctx.note(`${ctx.def(summoned).name} 登场时继承「月狂」：速度提高 ${(summonedRageSpeed * 100).toFixed(0)}%。`);
            } else if (existingBloodlust > 0) {
              setHoolayStacks(ctx, summoned, HOOLAY_BLOODLUST, '嗜血', existingBloodlust, self, bloodlustThreshold);
            }
          }
        }
        if (event.type === 'afterAttack') {
          const attacker = event.unit;
          const side = ctx.def(attacker).side;
          const activeEligible = eligibleUnits().filter((unit) => ctx.alive(unit));
          const isHoolayFamilyAttacker = activeEligible.includes(attacker);
          const wasMoonRage = Boolean(ctx.status(self, HOOLAY_MOON_RAGE));
          if (side === 'enemy' && isHoolayFamilyAttacker) {
            const currentShared = Math.max(0, ...activeEligible.map((unit) => ctx.stacks(unit, HOOLAY_BLOODLUST)));
            const nextShared = Math.min(bloodlustThreshold, currentShared + 1);
            setSharedBloodlust(nextShared);
            if (nextShared >= bloodlustThreshold && !ctx.status(self, HOOLAY_MOON_RAGE)) enterMoonRage();
          }
          const justEnteredMoonRage = !wasMoonRage && Boolean(ctx.status(self, HOOLAY_MOON_RAGE));
          if (ctx.status(self, HOOLAY_MOON_RAGE)) {
            if (side === 'enemy' && isHoolayFamilyAttacker) {
              if (justEnteredMoonRage) {
                // The attack that triggers Moon Rage leaves the initial Irate stacks untouched.
              } else if (runtime.skipNextIrateEvent && attacker === self) runtime.skipNextIrateEvent = false;
              else {
                const amount = attacker === self ? 2 : 1;
                const current = ctx.stacks(self, HOOLAY_IRATE);
                setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', current + amount, self, Math.max(irateThreshold, irateReset));
                if (current + amount >= irateThreshold && !runtime.forceFinisher) {
                  runtime.forceFinisher = true;
                  ctx.removeStatus(self, HOOLAY_IRATE);
                  ctx.scheduleExtraTurn(self, 0);
                  ctx.note(`「怒意」达到 ${irateThreshold} 层，呼雷将插入特殊行动「贪狼逐驰，血色临照」。`);
                }
              }
            } else if (side === 'ally') {
              const current = ctx.stacks(self, HOOLAY_IRATE);
              if (current > 0) {
                const next = current - 1;
                if (next <= 0) {
                  const maxToughness = ctx.def(self).enemy?.maxToughness ?? 0;
                  const fraction = p02[4] ?? 0.25;
                  if (maxToughness > 0) ctx.toughness(attacker, self, maxToughness * fraction, 'Physical', true);
                  setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', irateReset, self, Math.max(irateThreshold, irateReset));
                  ctx.note(`我方攻击将「怒意」降至 0：削减呼雷 ${Math.round(fraction * 100)}% 最大韧性，并将怒意重置为 ${irateReset} 层。`);
                } else setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', next, self, Math.max(irateThreshold, irateReset));
              }
            }
          }
          // Official description: attacking the source during Fear Lingering removes it; Moon Rage is not a prerequisite.
          if (side === 'ally' && event.targets.includes(self)) ctx.removeStatus(attacker, HOOLAY_FEAR_LINGERING);
        }
        if (event.type === 'turnStart') {
          const countdown = hoolayOwnedUnits(ctx, self, 'moon-rage-countdown')[0];
          const moonRageSharedActive = Boolean(ctx.status(self, HOOLAY_MOON_RAGE))
            || (countdown !== undefined && ctx.alive(countdown))
            || eligibleUnits().some((unit) => ctx.alive(unit) && Boolean(ctx.status(unit, HOOLAY_MOON_RAGE)));
          if (event.unit === self && moonRageSharedActive && !ctx.status(self, HOOLAY_MOON_RAGE) && !ctx.unit(self).broken) {
            const recoveredRageSpeed = hoolayMoonRageSpeed(ctx, self, rageSpeed);
            ctx.apply(self, { id: HOOLAY_MOON_RAGE, name: '月狂', kind: 'buff', stats: { SPD_P: recoveredRageSpeed } }, self);
            setHoolayStacks(ctx, self, HOOLAY_IRATE, '怒意', irateInitial, self, Math.max(irateThreshold, irateReset));
            ctx.note(`呼雷从击破恢复行动：场上月狂未结束，重新获得「月狂」（速度提高 ${(recoveredRageSpeed * 100).toFixed(0)}%）与初始 ${irateInitial} 层「怒意」。`);
          }
          if (ctx.def(event.unit).enemySummonOwnerKey === ownerKey && ctx.def(event.unit).enemySummonKind === 'wolf'
            && moonRageSharedActive && !ctx.status(event.unit, HOOLAY_MOON_RAGE) && !ctx.unit(event.unit).broken) {
            const recoveredRageSpeed = hoolayMoonRageSpeed(ctx, event.unit, rageSpeed);
            ctx.apply(event.unit, { id: HOOLAY_MOON_RAGE, name: '月狂', kind: 'buff', stats: { SPD_P: recoveredRageSpeed } }, self);
            ctx.note(`${ctx.def(event.unit).name} 恢复行动后重新获得「月狂」：速度提高 ${(recoveredRageSpeed * 100).toFixed(0)}%。`);
          }
          const lingering = ctx.status(event.unit, HOOLAY_FEAR_LINGERING);
          if (ctx.def(event.unit).side === 'ally' && lingering && (lingering.remaining ?? 0) <= 1) {
            ctx.removeStatus(event.unit, HOOLAY_FEAR_LINGERING);
            const landed = tryDebuff(ctx, self, event.unit, { id: HOOLAY_FEAR, name: '恐惧', kind: 'control', control: 'stun', turns: 'turnEnd' }, 1.0);
            ctx.note(landed
              ? `${ctx.def(event.unit).name} 在「恐惧萦绕」生效后的第二个回合开始时未解除标记，陷入「恐惧」并跳过本回合。`
              : `${ctx.def(event.unit).name} 的「恐惧萦绕」结束，但「恐惧」控制被效果抵抗。`);
          }
          if (countdown !== undefined && event.unit === countdown && (moonRageSharedActive || eligibleUnits().some((unit) => ctx.status(unit, HOOLAY_MOON_RAGE)))) {
            clearMoonRage('「月狂」倒计时回合开始：呼雷及场上狼卒解除月狂。', true);
          }
        }
        if (event.type === 'break') {
          // Moon Rage is disabled on a broken unit; Hoolay's own break also interrupts Irate.
          if (ctx.def(event.target).enemySummonOwnerKey === ownerKey && ctx.def(event.target).enemySummonKind === 'wolf') {
            // Keep the shared state while another eligible enemy remains active; this wolf is
            // prevented from acting until its own break recovery, then resumes its Moon Rage buff.
          } else if (event.target === self && ctx.status(self, HOOLAY_MOON_RAGE)) {
            ctx.removeStatus(self, HOOLAY_MOON_RAGE);
            ctx.removeStatus(self, HOOLAY_IRATE);
            runtime.forceFinisher = false;
            ctx.note('呼雷被击破：自身月狂与怒意中断；仍未被击破的狼卒保留月狂状态。');
          }
          const remaining = eligibleUnits().filter((unit) => ctx.alive(unit));
          if (remaining.length > 0 && remaining.every((unit) => ctx.unit(unit).broken)) {
            clearMoonRage('所有可进入月狂状态的敌方单位均被击破，嗜血层数清空。');
          }
        }
        if (event.type === 'turnEnd') {
          const remaining = eligibleUnits().filter((unit) => ctx.alive(unit));
          if (remaining.length === 0 || remaining.every((unit) => ctx.unit(unit).broken)) {
            for (const unit of eligibleUnits()) ctx.removeStatus(unit, HOOLAY_BLOODLUST);
            if (remaining.length === 0 || remaining.every((unit) => ctx.unit(unit).broken)) {
              clearMoonRage('回合结束时所有可进入月狂状态的敌方单位均已被击败或击破，嗜血层数清空。');
            }
          }
        }
        if (event.type === 'unitDown' && event.unit === self) {
          for (const unit of hoolayOwnedUnits(ctx, self, 'queue')) ctx.dismissEnemySummonUnit(unit);
          for (const unit of hoolayOwnedUnits(ctx, self, 'wolf')) ctx.dismissEnemySummonUnit(unit);
          for (const unit of hoolayOwnedUnits(ctx, self, 'moon-rage-countdown')) ctx.dismissEnemySummonUnit(unit);
          runtime.forceFinisher = false;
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
      const forceHoolayFinisher = isHoolay && hoolayRuntimeState(ctx, self).forceFinisher;
      const useSpecial = isGepard || isCocoliaSpear || isCocolia || isAventurineDice
        ? true
        : isAventurine
        ? true
        : isHoolayWolf
        ? hasScriptedPool
        : forceHoolayFinisher || ((hasHoolayCycle && Boolean(hoolayCycleForPhase(phaseIndex))) || usesNativeSkillSequence)
          ? true
          : turns > 0 && turns % cadence === 0 && (hasScriptedPool || (flagsOf(skillsAtPhase(wiki, phaseIndex)).count > 1));
      return { ability: useSpecial ? 'skill' : 'basic', targets: [] };
    },
    modifyHit: (ctx, _self, mods) => {
      // Scenario-level enemy damage bonus (e.g. a stage buff).
      if (cfg.dmgBoost) mods.dmgBoost += cfg.dmgBoost;
      // Full Aventurine's PassiveSkill01: each opened gamble adds 20% damage, capped at 150%.
      if (isFullAventurine) {
        const state = aventurineRuntimeState(ctx, _self);
        mods.dmgBoost += Math.min(1.5, state.gamblesOpened * 0.2);
      }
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
