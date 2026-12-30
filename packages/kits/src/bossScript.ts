import type { Ability, ActionCommand, Control, Ctx, Element, Kit, Stats, StatusSpec } from '../../engine/src/index.ts';
import { getEnemySkillSet, type EnemyData, type EnemySkillRecordData, type EnemySkillSetData } from '../../data/src/index.ts';
import { adjacentFoes, atkHit, enemyDamageElement, pickAlly, tryDebuff } from './helpers.ts';
import type { EnemyBuildOptions } from './enemies.ts';
import { BOSS_SCRIPTS } from './bossScripts/index.ts';

/**
 * Behaviour scripts of endgame bosses (敵人技能腳本).
 *
 * The generic enemy AI (enemies.ts) gives every enemy a basic attack and a "special" every few turns
 * whose multiplier is a budget guess. A scripted boss instead casts its own skills in a fixed order,
 * each with the multiplier, shape, damage type and Toughness damage of its crawled skill record.
 *
 * Nothing here is parsed from prose. A script names the skills by their `triggerKey` and copies the
 * record's `ParamList` verbatim into `params`; the meaning of each parameter (which one is the main
 * hit, which the adjacent, which a chance…) is the author's reading of the wiki description and is
 * spelled out in the entry. `verifyBossScript` refuses a script whose copied parameters no longer
 * equal the crawled ones, and the boss then falls back to the generic AI.
 */

/** A negative status a scripted skill puts on the allies it hits. */
export interface ScriptDebuff {
  id: string;
  name: string;
  turns: number;
  /** Stat debuff, e.g. `{ DEF_P: -0.2 }`. */
  stats?: Stats;
  /** Base chance of landing; 1 when omitted. Effect Hit and RES apply on top. */
  chance?: number;
  control?: Control;
  /** A break-style DoT: each turn deals `levelDotMul` × the universal break base of the caster's level. */
  dot?: { element: Element; levelDotMul: number };
}

/** Resources a skill hands to the allies after it resolves (敵方「使我方獲得笑點」). */
export interface ScriptGrant {
  /** 笑點 for the allies. */
  punchlines?: number;
  /** Skill points for the allies; negative takes them away. */
  sp?: number;
}

export type ScriptSkill =
  /** A damaging skill. `main` / `adjacent` are multiples of the caster's ATK. */
  | {
      kind: 'attack';
      key: string;
      params: readonly number[];
      /**
       * `single`: one target. `blast`: target and its neighbours. `aoe`: every ally. `bounce`: `hits` random
       * single targets. `sweep`: the three allies nearest one edge of the lineup. `split`: every ally,
       * `main` being the total multiplier the targets share equally (分攤).
       */
      shape: 'single' | 'blast' | 'aoe' | 'bounce' | 'sweep' | 'split';
      main: number;
      /** Multiple for the neighbours of a blast target. */
      adjacent?: number;
      /** Hits of a bounce. */
      hits?: number;
      /** Edge the sweep starts from. */
      edge?: 'left' | 'right';
      /** Toughness damage per target; the record's `spHitBase` when omitted. */
      toughness?: number;
      debuffs?: ScriptDebuff[];
      /** Delays every target hit by this fraction of an action (行動延後). */
      delay?: number;
      grant?: ScriptGrant;
      /** Why a number was read the way it was, when the description leaves room for doubt. */
      inferred?: string;
      /** Enemy summons commanded to perform their dedicated follow-up after this attack. */
      cooperate?: readonly { summonId: string; ability: string }[];
    }
  /** A charge-up: the unit takes no action now and casts `next` on its following turn. */
  | { kind: 'charge'; key: string; params: readonly number[]; next: string; grant?: ScriptGrant }
  /** A self-buff with the stats the description states. */
  | { kind: 'buff'; key: string; params: readonly number[]; name: string; stats: Stats; turns?: number; maxStacks?: number; grant?: ScriptGrant }
  /** Deploys predeclared enemy summons by their source-game IDs. */
  | { kind: 'summon'; key: string; params: readonly number[]; summonIds: readonly string[] }
  /** A skill that only puts negative statuses on the allies. */
  | { kind: 'debuff'; key: string; params: readonly number[]; shape: 'single' | 'aoe'; effects: ScriptDebuff[]; grant?: ScriptGrant }
  /** A skill the script does not model: the turn is spent with a visible note. */
  | { kind: 'skip'; key: string; params: readonly number[]; reason: string; grant?: ScriptGrant };

export interface BossScript {
  /** Monster ids that run this script (variants of the same boss included). */
  ids: readonly string[];
  name: string;
  /** Game phase (1-based) → the keys of the skills cast in that phase, in order; the list loops. */
  rotation: Readonly<Record<number, readonly string[]>>;
  /** `aiCycle`: the order comes from a verified AI skill cycle in the crawl. `inferred`: it was reconstructed from the AI decisions and the skill texts. */
  rotationSource: 'aiCycle' | 'inferred';
  rotationNote: string;
  skills: Readonly<Record<string, ScriptSkill>>;
  /**
   * A talent of the form 「其他敵方被消滅時，自身立即行動」: the key of the skill cast out of turn when
   * another enemy falls. One scripted unit reacts per defeat; the reaction leaves the rotation untouched.
   */
  onAllyDown?: string;
  /** Mechanics of the boss the script leaves out. */
  unmodelled: readonly string[];
}

interface ScriptState {
  /** Index into the phase's rotation. */
  step: number;
  /** The skill a charge-up has queued. */
  charged: string | undefined;
  /** The skill an out-of-turn reaction has queued. */
  forced: string | undefined;
}

const CHARGE_STATUS = 'enemy:script:charge';

/** Defeat events a scripted unit has already reacted to (one reaction per defeat). */
const reactedDefeats = new WeakSet<object>();

/** The script that runs `enemyId`, if any. */
export function bossScriptFor(enemyId: string): BossScript | undefined {
  return BOSS_SCRIPTS.find((script) => script.ids.includes(enemyId));
}

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((value, index) => Math.abs(value - Number(b[index])) < 1e-9);

/**
 * Checks a script against the crawled skill records: every skill must exist under its trigger key,
 * its copied parameters must equal the record's ParamList, and the rotation may only name skills the
 * script defines. Returns the problems found; empty when the script can run.
 */
export function verifyBossScript(script: BossScript, skillSet: ReturnType<typeof getEnemySkillSet>): string[] {
  const problems: string[] = [];
  const rawOf = (key: string): EnemySkillRecordData | undefined => skillSet?.skills.find((skill) => skill.triggerKey === key);
  for (const [key, skill] of Object.entries(script.skills)) {
    if (key !== skill.key) problems.push(`${key}：鍵名與技能的 triggerKey「${skill.key}」不一致`);
    const raw = rawOf(skill.key);
    if (!raw) {
      problems.push(`${skill.key}：技能資料裡沒有這個觸發鍵`);
      continue;
    }
    if (!sameNumbers(skill.params, raw.paramList ?? [])) problems.push(`${skill.key}：腳本參數 [${skill.params.join(', ')}] 與資料 ParamList [${(raw.paramList ?? []).join(', ')}] 不符`);
    if (skill.kind === 'summon') {
      const sourceIds = [...(skillSet?.summonIds ?? [])].sort();
      const scriptIds = [...skill.summonIds].sort();
      if (sourceIds.length !== scriptIds.length || sourceIds.some((id, index) => id !== scriptIds[index])) {
        problems.push(`${skill.key}：腳本召喚 ID [${scriptIds.join(', ')}] 與原始 summonIds [${sourceIds.join(', ')}] 不符`);
      }
    }
  }
  for (const [phase, keys] of Object.entries(script.rotation)) {
    if (keys.length === 0) problems.push(`階段 ${phase}的行動序列是空的`);
    for (const key of keys) if (!(key in script.skills)) problems.push(`階段 ${phase}的行動序列引用了未定義的技能 ${key}`);
  }
  for (const skill of Object.values(script.skills)) if (skill.kind === 'charge' && !(skill.next in script.skills)) problems.push(`${skill.key}：蓄力後的技能 ${skill.next} 未定義`);
  if (script.onAllyDown && !(script.onAllyDown in script.skills)) problems.push(`敵方被消滅時的反應技能 ${script.onAllyDown} 未定義`);
  return problems;
}

export type BossScriptStatus = { state: 'none' } | { state: 'scripted'; script: BossScript } | { state: 'mismatch'; script: BossScript; problems: string[] };

/** Whether `enemyId` runs a script, and whether that script still matches the crawled data. */
export function bossScriptStatus(enemyId: string): BossScriptStatus {
  const script = bossScriptFor(enemyId);
  if (!script) return { state: 'none' };
  const problems = verifyBossScript(script, getEnemySkillSet(enemyId));
  return problems.length === 0 ? { state: 'scripted', script } : { state: 'mismatch', script, problems };
}

/** Every scripted boss with its state, for reports and tests. */
export function bossScriptReport(): { id: string; name: string; state: BossScriptStatus['state']; skills: number; problems: string[] }[] {
  return BOSS_SCRIPTS.flatMap((script) => script.ids.map((id) => {
    const status = bossScriptStatus(id);
    return { id, name: script.name, state: status.state, skills: Object.keys(script.skills).length, problems: status.state === 'mismatch' ? status.problems : [] };
  }));
}

function statusSpec(debuff: ScriptDebuff): StatusSpec {
  const spec: StatusSpec = { id: debuff.id, name: debuff.name, kind: debuff.stats ? 'debuff' : debuff.control ? 'control' : 'dot', turns: debuff.turns };
  if (debuff.stats) spec.stats = debuff.stats;
  if (debuff.control) spec.control = debuff.control;
  if (debuff.dot) {
    spec.kind = 'dot';
    spec.dot = { element: debuff.dot.element, name: debuff.name, isBreakDot: true, breakAmount: 0 };
  }
  return spec;
}

/**
 * The kit of a scripted boss, or undefined when the enemy has no script or the script no longer
 * matches the crawled skill records (the generic AI takes over).
 */
export function scriptedEnemyKit(enemy: EnemyData, _type: 'normal' | 'elite' | 'boss', element: Element, cfg: EnemyBuildOptions): Kit | undefined {
  const script = bossScriptFor(enemy.id);
  const skillSet = getEnemySkillSet(enemy.id);
  if (!script || !skillSet || verifyBossScript(script, skillSet).length > 0) return undefined;
  const rawOf = (key: string): EnemySkillRecordData | undefined => skillSet.skills.find((skill) => skill.triggerKey === key);
  const nameOf = (key: string): string => rawOf(key)?.name || key;
  const stateOf = (ctx: Ctx, self: number): ScriptState => ctx.unit(self).mods[0] as ScriptState;

  const rotationOf = (ctx: Ctx, self: number): readonly string[] => script.rotation[ctx.unit(self).phase + 1] ?? script.rotation[1];
  /** The skill the unit casts on its next action: a queued reaction, then a charge-up, then the rotation. */
  const nextCommand = (ctx: Ctx, self: number): ActionCommand => {
    const state = stateOf(ctx, self);
    const rotation = rotationOf(ctx, self);
    return { ability: `s_${state.forced ?? state.charged ?? rotation[state.step % rotation.length]}`, targets: [] };
  };

  /** Living allies in lineup order, the three nearest one edge for a sweep. */
  const targetsOf = (ctx: Ctx, self: number, skill: Extract<ScriptSkill, { kind: 'attack' }>): number[] => {
    const allies = ctx.enemiesOf(self);
    if (allies.length === 0) return [];
    if (skill.shape === 'aoe' || skill.shape === 'split') return allies;
    if (skill.shape === 'sweep') return (skill.edge === 'right' ? [...allies].reverse() : allies).slice(0, 3);
    return [pickAlly(ctx, self)].filter((unit) => unit >= 0);
  };

  const putDebuffs = (ctx: Ctx, self: number, targets: readonly number[], debuffs: readonly ScriptDebuff[] | undefined): void => {
    for (const target of targets) {
      for (const debuff of debuffs ?? []) {
        const spec = statusSpec(debuff);
        if (spec.dot) spec.dot = { ...spec.dot, breakAmount: ctx.rules.breakBase(ctx.def(self).level) * (debuff.dot?.levelDotMul ?? 0) };
        tryDebuff(ctx, self, target, spec, debuff.chance ?? 1);
      }
    }
  };

  /** Hands the allies the resources the skill grants. */
  const putGrant = (ctx: Ctx, self: number, name: string, grant: ScriptGrant | undefined): void => {
    if (!grant) return;
    if (grant.punchlines) ctx.note(`【${name}】我方獲得笑點 +${ctx.addPunchlines(grant.punchlines, self)}`);
    if (grant.sp) ctx.changeSp(grant.sp, self);
  };

  const cast = (ctx: Ctx, self: number, key: string): void => {
    const skill = script.skills[key];
    const raw = rawOf(key);
    if (!skill || !raw) return;
    const name = raw.name || key;
    if (skill.kind === 'attack') {
      const damage = enemyDamageElement(raw.damageType, element);
      const toughness = skill.toughness ?? raw.spHitBase ?? 0;
      if (skill.shape === 'bounce') {
        // Roll each bounce after the previous hit resolves: a target killed mid-bounce is replaced by
        // a fresh living ally, and repeated hits on one ally are separate single-target attacks so
        // afterAttack frames never contain duplicate target indices.
        const hits = skill.hits ?? 1;
        const hitTargets: number[] = [];
        for (let n = 0; n < hits; n++) {
          const target = pickAlly(ctx, self);
          if (target < 0) break;
          hitTargets.push(target);
          ctx.attack(self, [target], atkHit(damage, 'skill', skill.main, toughness, { name }), 'skill', name);
          putDebuffs(ctx, self, [target], skill.debuffs);
        }
        if (hitTargets.length === 0) return;
        if (skill.delay) for (const target of hitTargets) ctx.delay(target, skill.delay);
      } else {
        const primary = targetsOf(ctx, self, skill);
        if (primary.length === 0) return;
        // A split skill's multiplier is the total over the targets that share it.
        const main = skill.shape === 'split' ? skill.main / primary.length : skill.main;
        let hitTargets: number[];
        if (skill.shape === 'blast') {
          const target = primary[0];
          const neighbours = adjacentFoes(ctx, self, target);
          hitTargets = [target, ...neighbours];
          // Ctx.attack applies every HitSpec to every target, so mixed main/adjacent multipliers need separate
          // calls; the engine coalesces them into one afterAttack for the ability frame.
          ctx.attack(self, [target], atkHit(damage, 'skill', main, toughness, { name }), 'skill', name);
          if (neighbours.length > 0) {
            ctx.attack(self, neighbours, atkHit(damage, 'skill', skill.adjacent ?? 0, toughness, { name }), 'skill', name);
          }
        } else {
          hitTargets = primary;
          // A single spec hits each target once (AOE/split/sweep). Passing one spec per target would
          // multiply the hit count by the number of targets.
          ctx.attack(self, primary, atkHit(damage, 'skill', main, toughness, { name }), 'skill', name);
        }
        // A blast's debuffs apply to both the main target and its neighbours that were hit.
        putDebuffs(ctx, self, hitTargets, skill.debuffs);
        if (skill.delay) for (const target of hitTargets) ctx.delay(target, skill.delay);
      }
      for (const command of skill.cooperate ?? []) {
        const ownerKey = ctx.def(self).key;
        const summon = Array.from({ length: ctx.count() }, (_unused, index) => index).find((index) =>
          ctx.alive(index) && ctx.def(index).enemySummonOwnerKey === ownerKey && ctx.def(index).key.endsWith(`:lotus:${command.summonId}`),
        );
        if (summon !== undefined) {
          ctx.queueFua(summon, command.ability, []);
          ctx.note(`【${name}】命令${ctx.def(summon).name}協同攻擊`);
        }
      }
    } else if (skill.kind === 'charge') {
      ctx.apply(self, { id: CHARGE_STATUS, name: `${name}（蓄力）`, kind: 'buff', durationLabel: '下次行動' }, self);
      ctx.note(`【${name}】進入蓄力，下次行動施放「${nameOf(skill.next)}」`);
      stateOf(ctx, self).charged = skill.next;
    } else if (skill.kind === 'buff') {
      ctx.apply(self, { id: `enemy:script:${skill.key}`, name: skill.name, kind: 'buff', stats: skill.stats, turns: skill.turns, maxStacks: skill.maxStacks }, self);
      ctx.note(`【${name}】獲得「${skill.name}」`);
    } else if (skill.kind === 'summon') {
      const ownerKey = ctx.def(self).key;
      const summonIds = new Set(skill.summonIds);
      const summons = Array.from({ length: ctx.count() }, (_unused, index) => index).filter((index) => {
        const def = ctx.def(index);
        return def.enemySummonOwnerKey === ownerKey
          && def.enemySummonKind === 'other'
          && [...summonIds].some((id) => def.key.endsWith(`:lotus:${id}`));
      });
      let deployed = 0;
      for (const unit of summons) {
        if (!ctx.alive(unit) && ctx.summonEnemyUnit(unit, self)) deployed += 1;
      }
      ctx.note(`【${name}】召喚玄蓮：本次登場 ${deployed} 個，場上存活 ${summons.filter((unit) => ctx.alive(unit)).length} 個。`);
    } else if (skill.kind === 'debuff') {
      const targets = skill.shape === 'aoe' ? ctx.enemiesOf(self) : [pickAlly(ctx, self)].filter((unit) => unit >= 0);
      ctx.note(`【${name}】施放負面效果`);
      putDebuffs(ctx, self, targets, skill.effects);
    } else {
      ctx.note(`【${name}】未建模（${skill.reason}），本回合不行動`);
    }
    if ('grant' in skill) putGrant(ctx, self, name, skill.grant);
  };

  const abilities: Record<string, Ability> = {};
  for (const key of Object.keys(script.skills)) {
    abilities[`s_${key}`] = {
      id: `s_${key}`,
      name: nameOf(key),
      kind: 'skill',
      energy: 0,
      sp: 0,
      use: (ctx, self) => {
        const state = stateOf(ctx, self);
        const rotation = rotationOf(ctx, self);
        const key = state.forced ?? state.charged ?? rotation[state.step % rotation.length];
        if (state.forced) {
          // A reaction neither consumes a charge-up nor moves the rotation.
          state.forced = undefined;
        } else if (state.charged) {
          ctx.removeStatus(self, CHARGE_STATUS);
          state.charged = undefined;
        } else {
          state.step += 1;
        }
        cast(ctx, self, key);
      },
    };
  }

  return {
    id: 'enemy-script',
    name: `${script.name}・行為腳本`,
    createState: (): ScriptState => ({ step: 0, charged: undefined, forced: undefined }),
    abilities,
    options: (ctx, self) => [nextCommand(ctx, self)],
    decide: nextCommand,
    // A new phase opens a new rotation; a fallen enemy may trigger an immediate reaction.
    on: (event, ctx, self) => {
      if (event.type === 'phaseChange' && event.unit === self) {
        const state = stateOf(ctx, self);
        state.step = 0;
        state.charged = undefined;
        state.forced = undefined;
        ctx.removeStatus(self, CHARGE_STATUS);
      } else if (event.type === 'break' && event.target === self && !event.again) {
        // Weakness Break interrupts a charge-up: the queued skill is cancelled and the rotation
        // continues after the charge skill once the unit recovers.
        const state = stateOf(ctx, self);
        if (state.charged) {
          const interrupted = state.charged;
          state.charged = undefined;
          ctx.removeStatus(self, CHARGE_STATUS);
          ctx.note(`【${nameOf(interrupted)}】的蓄力被弱點擊破打斷`);
        }
      } else if (event.type === 'unitDown' && event.unit === self) {
        // Enemy summons owned by this boss leave the field when their summoner is defeated.
        const ownerKey = ctx.def(self).key;
        for (let index = 0; index < ctx.count(); index++) {
          const def = ctx.def(index);
          if (def.enemySummonOwnerKey === ownerKey && def.key.includes(':lotus:')) ctx.dismissEnemySummonUnit(index);
        }
      } else if (event.type === 'turnEnd' && event.unit === self) {
        // Clear any unconsumed forced reaction if the extra turn was skipped while controlled.
        const state = stateOf(ctx, self);
        if (state.forced) state.forced = undefined;
      } else if (event.type === 'unitDown' && script.onAllyDown && event.unit !== self && ctx.alive(self) && ctx.def(event.unit).side === ctx.def(self).side && !reactedDefeats.has(event)) {
        // A controlled unit cannot take the reaction: skip it without marking `reactedDefeats`
        // so another uncontrolled copy on the field can still react.
        const control = ctx.unit(self).statuses.some((status) => status.control === 'frozen' || status.control === 'stun');
        const cannotAct = ctx.isOffField(self)
          || control
          || Boolean(ctx.def(self).kit.cannotAct?.(ctx, self))
          || (ctx.def(self).modules ?? []).some((module) => module.cannotAct?.(ctx, self));
        if (cannotAct) {
          ctx.note(`【${nameOf(script.onAllyDown)}】因自身無法行動，未觸發立即行動`);
        } else {
          reactedDefeats.add(event);
          stateOf(ctx, self).forced = script.onAllyDown;
          ctx.note(`【${nameOf(script.onAllyDown)}】因敵方被消滅而立即行動`);
          ctx.extraTurn(self);
        }
      }
    },
    modifyHit: (_ctx, _self, mods) => {
      if (cfg.dmgBoost) mods.dmgBoost += cfg.dmgBoost;
    },
  };
}


/** A read-only comparison between crawled AI metadata and the hand-authored executable script. */
export interface BossAiCycleAudit {
  phase: number;
  sourceSkills: string[];
  scriptedSkills: string[];
  matchesScript: boolean;
  missingFromScript: string[];
  missingFromCycle: string[];
  loop: boolean;
}

export interface BossAiDecisionAxisAudit {
  decisionName: string;
  weight: number | null;
  type: string;
  skillName: string;
  initialCd: number | null;
  cd: number | null;
  checkScore: number | null;
  successScore: number | null;
}

export interface BossAiPhaseMismatch {
  phase: number;
  skillKey: string;
  role: 'rotation' | 'charge-follow-up';
  rawPhases: number[];
}

export interface BossAiAudit {
  id: string;
  name: string;
  rotationSource: BossScript['rotationSource'];
  aiProfileStatus: EnemySkillSetData['aiProfileStatus'] | 'unavailable';
  aiSkillLinkStatus: EnemySkillSetData['aiSkillLinkStatus'] | 'unavailable';
  decisionCount: number;
  decisionSkillNames: string[];
  unmatchedDecisionSkillNames: string[];
  decisionAxes: BossAiDecisionAxisAudit[];
  sequenceSkillIds: string[];
  sequenceSkills: string[];
  sequenceBasedDecisionCount: number;
  cycles: BossAiCycleAudit[];
  phaseMismatches: BossAiPhaseMismatch[];
  warnings: string[];
}

/**
 * Audits AI metadata without changing battle decisions.
 *
 * Decision weights are intentionally not interpreted as probabilities, and decision axes are not
 * executed here: the crawl preserves their source semantics but does not yet provide a verified
 * mapping from every axis to an engine predicate.
 */
export function auditBossScriptAI(script: BossScript, skillSet: EnemySkillSetData | undefined): BossAiAudit {
  const warnings: string[] = [];
  if (!skillSet) {
    warnings.push('敵人 AI 技能資料尚未載入');
    return {
      id: script.ids[0] ?? '',
      name: script.name,
      rotationSource: script.rotationSource,
      aiProfileStatus: 'unavailable',
      aiSkillLinkStatus: 'unavailable',
      decisionCount: 0,
      decisionSkillNames: [],
      unmatchedDecisionSkillNames: [],
      decisionAxes: [],
      sequenceSkillIds: [],
      sequenceSkills: [],
      sequenceBasedDecisionCount: 0,
      cycles: [],
      phaseMismatches: [],
      warnings,
    };
  }

  const rawOf = (key: string): EnemySkillRecordData | undefined => skillSet.skills.find((skill) => skill.triggerKey === key);
  const rawSkillNames = new Set(skillSet.skills.flatMap((skill) => [skill.name, skill.triggerKey]).filter(Boolean));
  const decisionSkillNames = [...new Set(skillSet.aiDecisions.flatMap((decision) => decision.skillNames).filter(Boolean))];
  const unmatchedDecisionSkillNames = decisionSkillNames.filter((name) => !rawSkillNames.has(name));
  const decisionAxes: BossAiDecisionAxisAudit[] = skillSet.aiDecisions.flatMap((decision) =>
    decision.axes.map((axis) => ({
      decisionName: decision.decisionName,
      weight: decision.weight,
      type: axis.type,
      skillName: axis.skillName,
      initialCd: axis.initialCd,
      cd: axis.cd,
      checkScore: axis.checkScore,
      successScore: axis.successScore,
    })),
  );
  const phaseMismatches: BossAiPhaseMismatch[] = Object.entries(script.rotation).flatMap(([phaseText, keys]) => {
    const phase = Number(phaseText);
    return keys.flatMap((key) => {
      const scriptedSkill = script.skills[key];
      const raw = rawOf(key);
      const mismatches: BossAiPhaseMismatch[] = [];
      if (raw?.phaseList?.length && !raw.phaseList.includes(phase)) {
        mismatches.push({ phase, skillKey: key, role: 'rotation', rawPhases: [...raw.phaseList] });
      }
      if (scriptedSkill?.kind === 'charge') {
        const followUp = rawOf(scriptedSkill.next);
        if (followUp?.phaseList?.length && !followUp.phaseList.includes(phase)) {
          mismatches.push({ phase, skillKey: scriptedSkill.next, role: 'charge-follow-up', rawPhases: [...followUp.phaseList] });
        }
      }
      return mismatches;
    });
  });
  const sequenceSkillIds = [...skillSet.sequenceSkillIds];
  const sequenceSkills = sequenceSkillIds.map((id) => skillSet.skills.find((skill) => skill.id === id)?.triggerKey ?? id);
  const sequenceBasedDecisionCount = skillSet.aiDecisions.filter((decision) => decision.sequenceBased).length;
  const cycles: BossAiCycleAudit[] = (skillSet.aiSkillCycles ?? []).map((cycle) => {
    const scriptedSkills = [...(script.rotation[cycle.phase] ?? [])];
    const sourceSkills = [...cycle.skills];
    return {
      phase: cycle.phase,
      sourceSkills,
      scriptedSkills,
      matchesScript: sourceSkills.length === scriptedSkills.length && sourceSkills.every((skill, index) => skill === scriptedSkills[index]),
      missingFromScript: sourceSkills.filter((skill) => !scriptedSkills.includes(skill)),
      missingFromCycle: scriptedSkills.filter((skill) => !sourceSkills.includes(skill)),
      loop: cycle.loop,
    };
  });

  if (skillSet.aiProfileStatus !== 'matched') warnings.push(`AI Profile 狀態為 ${skillSet.aiProfileStatus ?? 'missing'}；不應直接將其決策摘要當成已驗證的實體 AI 條件`);
  warnings.push(...(skillSet.aiProfileWarnings ?? []));
  if (skillSet.aiSkillLinkStatus !== 'complete') warnings.push(`AI 技能連結狀態為 ${skillSet.aiSkillLinkStatus ?? '未標記'}`);
  if (decisionSkillNames.length === 0) warnings.push('沒有可稽核的 AI 決策技能名稱');
  if (unmatchedDecisionSkillNames.length > 0) warnings.push(`有 ${unmatchedDecisionSkillNames.length} 個決策技能名稱無法對應技能記錄`);
  if (phaseMismatches.length > 0) {
    warnings.push(...phaseMismatches.map((item) =>
      `階段 ${item.phase} 的${item.role === 'rotation' ? 'rotation 技能' : '蓄力後續技能'} ${item.skillKey} 不適用於原始 PhaseList [${item.rawPhases.join(', ')}]`,
    ));
  }
  if (script.rotationSource === 'aiCycle' && cycles.length === 0) warnings.push('腳本標記為 aiCycle，但原始資料沒有可用循環');
  for (const cycle of cycles) {
    if (!cycle.matchesScript) warnings.push(`階段 ${cycle.phase} 的原始 AI 循環與腳本 rotation 不一致`);
  }

  return {
    id: script.ids[0] ?? skillSet.id,
    name: script.name,
    rotationSource: script.rotationSource,
    aiProfileStatus: skillSet.aiProfileStatus ?? 'missing',
    aiSkillLinkStatus: skillSet.aiSkillLinkStatus ?? 'none',
    decisionCount: skillSet.aiDecisions.length,
    decisionSkillNames,
    unmatchedDecisionSkillNames,
    decisionAxes,
    sequenceSkillIds,
    sequenceSkills,
    sequenceBasedDecisionCount,
    cycles,
    phaseMismatches,
    warnings,
  };
}

/** Read-only AI audit for every scripted enemy; load enemy skill data before calling for full results. */
export function bossScriptAiAudit(): BossAiAudit[] {
  return BOSS_SCRIPTS.flatMap((script) => script.ids.map((id) => ({
    ...auditBossScriptAI(script, getEnemySkillSet(id)),
    id,
  })));
}

/** The ids of every scripted boss. */
export const BOSS_SCRIPT_IDS: readonly string[] = BOSS_SCRIPTS.flatMap((script) => script.ids);
