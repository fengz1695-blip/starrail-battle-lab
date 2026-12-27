import type { Ability, ActionCommand, Control, Ctx, Element, Kit, Stats, StatusSpec } from '../../engine/src/index.ts';
import { getEnemySkillSet, type EnemyData, type EnemySkillRecordData } from '../../data/src/index.ts';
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

export type ScriptSkill =
  /** A damaging skill. `main` / `adjacent` are multiples of the caster's ATK. */
  | {
      kind: 'attack';
      key: string;
      params: readonly number[];
      /** `single`: one target. `blast`: target and its neighbours. `aoe`: every ally. `bounce`: `hits` random single targets. `sweep`: the three allies nearest one edge of the lineup. */
      shape: 'single' | 'blast' | 'aoe' | 'bounce' | 'sweep';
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
      /** Why a number was read the way it was, when the description leaves room for doubt. */
      inferred?: string;
    }
  /** A charge-up: the unit takes no action now and casts `next` on its following turn. */
  | { kind: 'charge'; key: string; params: readonly number[]; next: string }
  /** A self-buff with the stats the description states. */
  | { kind: 'buff'; key: string; params: readonly number[]; name: string; stats: Stats; turns?: number; maxStacks?: number }
  /** A skill that only puts negative statuses on the allies. */
  | { kind: 'debuff'; key: string; params: readonly number[]; shape: 'single' | 'aoe'; effects: ScriptDebuff[] }
  /** A skill the script does not model: the turn is spent with a visible note. */
  | { kind: 'skip'; key: string; params: readonly number[]; reason: string };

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
  /** Mechanics of the boss the script leaves out. */
  unmodelled: readonly string[];
}

interface ScriptState {
  /** Index into the phase's rotation. */
  step: number;
  /** The skill a charge-up has queued. */
  charged: string | undefined;
}

const CHARGE_STATUS = 'enemy:script:charge';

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
  }
  for (const [phase, keys] of Object.entries(script.rotation)) {
    if (keys.length === 0) problems.push(`階段 ${phase}的行動序列是空的`);
    for (const key of keys) if (!(key in script.skills)) problems.push(`階段 ${phase}的行動序列引用了未定義的技能 ${key}`);
  }
  for (const skill of Object.values(script.skills)) if (skill.kind === 'charge' && !(skill.next in script.skills)) problems.push(`${skill.key}：蓄力後的技能 ${skill.next} 未定義`);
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
  const nextCommand = (ctx: Ctx, self: number): ActionCommand => {
    const state = stateOf(ctx, self);
    const rotation = rotationOf(ctx, self);
    return { ability: `s_${state.charged ?? rotation[state.step % rotation.length]}`, targets: [] };
  };

  /** Living allies in lineup order, the three nearest one edge for a sweep. */
  const targetsOf = (ctx: Ctx, self: number, skill: Extract<ScriptSkill, { kind: 'attack' }>): number[] => {
    const allies = ctx.enemiesOf(self);
    if (allies.length === 0) return [];
    if (skill.shape === 'aoe') return allies;
    if (skill.shape === 'sweep') return (skill.edge === 'right' ? [...allies].reverse() : allies).slice(0, 3);
    if (skill.shape === 'bounce') return Array.from({ length: skill.hits ?? 1 }, () => pickAlly(ctx, self)).filter((unit) => unit >= 0);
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

  const cast = (ctx: Ctx, self: number, key: string): void => {
    const skill = script.skills[key];
    const raw = rawOf(key);
    if (!skill || !raw) return;
    const name = raw.name || key;
    if (skill.kind === 'attack') {
      const damage = enemyDamageElement(raw.damageType, element);
      const toughness = skill.toughness ?? raw.spHitBase ?? 0;
      const primary = targetsOf(ctx, self, skill);
      if (primary.length === 0) return;
      if (skill.shape === 'blast') {
        const target = primary[0];
        const neighbours = adjacentFoes(ctx, self, target);
        ctx.attack(self, [target, ...neighbours], [{ ...atkHit(damage, 'skill', skill.main, toughness, { name }) }, ...neighbours.map(() => atkHit(damage, 'skill', skill.adjacent ?? 0, toughness, { name }))], 'skill', name);
      } else {
        const specs = primary.map(() => atkHit(damage, 'skill', skill.main, toughness, { name }));
        ctx.attack(self, primary, specs, 'skill', name);
      }
      putDebuffs(ctx, self, primary, skill.debuffs);
    } else if (skill.kind === 'charge') {
      ctx.apply(self, { id: CHARGE_STATUS, name: `${name}（蓄力）`, kind: 'buff', durationLabel: '下次行動' }, self);
      ctx.note(`【${name}】進入蓄力，下次行動施放「${nameOf(skill.next)}」`);
      stateOf(ctx, self).charged = skill.next;
    } else if (skill.kind === 'buff') {
      ctx.apply(self, { id: `enemy:script:${skill.key}`, name: skill.name, kind: 'buff', stats: skill.stats, turns: skill.turns, maxStacks: skill.maxStacks }, self);
      ctx.note(`【${name}】獲得「${skill.name}」`);
    } else if (skill.kind === 'debuff') {
      const targets = skill.shape === 'aoe' ? ctx.enemiesOf(self) : [pickAlly(ctx, self)].filter((unit) => unit >= 0);
      ctx.note(`【${name}】施放負面效果`);
      putDebuffs(ctx, self, targets, skill.effects);
    } else {
      ctx.note(`【${name}】未建模（${skill.reason}），本回合不行動`);
    }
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
        const key = state.charged ?? rotation[state.step % rotation.length];
        if (state.charged) {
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
    createState: (): ScriptState => ({ step: 0, charged: undefined }),
    abilities,
    options: (ctx, self) => [nextCommand(ctx, self)],
    decide: nextCommand,
    // A new phase opens a new rotation.
    on: (event, ctx, self) => {
      if (event.type === 'phaseChange' && event.unit === self) {
        const state = stateOf(ctx, self);
        state.step = 0;
        state.charged = undefined;
        ctx.removeStatus(self, CHARGE_STATUS);
      }
    },
    modifyHit: (_ctx, _self, mods) => {
      if (cfg.dmgBoost) mods.dmgBoost += cfg.dmgBoost;
    },
  };
}

/** The ids of every scripted boss. */
export const BOSS_SCRIPT_IDS: readonly string[] = BOSS_SCRIPTS.flatMap((script) => script.ids);
