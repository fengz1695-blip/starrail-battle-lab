import {
  getEndgameBuff,
  getEndgameBuffsForSeason,
  getEndgameStages,
  type EndgameBuff,
  type EndgameDoomStage,
  type EndgameFictionStage,
  type EndgameMocStage,
  type ScenarioMode,
} from '../../data/src/index.ts';
import type { Ctx } from '../../engine/src/index.ts';

/**
 * What the endgame mechanics need to know about the selected stage beyond its effect texts. The
 * hsr-trend season id equals the game's season / group id and a stage key equals the game's stage
 * config id, so both resolve straight into the crawled game tables (`endgame.json`).
 */
export interface ScenarioContext {
  mode: ScenarioMode;
  seasonId?: string | number;
  stageId?: string | number;
  /** `'none'` switches off the inferred max-HP damage of 記憶紊流 (segments are still counted). */
  turbulenceDamage?: 'byRank' | 'none';
  /** Numbers of 虛構敘事 that no crawled table carries (duration of 戰意洶湧, kill Energy). */
  fiction?: FictionOptions;
  /** Numbers of 末日幻影 that no crawled table carries (the 【堅防守備】 trait). */
  doom?: DoomOptions;
  /** Options of 異相仲裁 (which difficulty of the king level is being run). */
  peak?: PeakOptions;
}

export interface FictionOptions {
  /**
   * Action value one 戰意洶湧 lasts. The mode's text only says "持續一定行動值後返回", so this is a
   * placeholder: one standard cycle (100 AV) unless overridden.
   */
  feverDurationAv?: number;
  /**
   * Energy from defeating an enemy relative to ordinary battles. Community references describe it
   * as 50% in this mode; no game table in the crawl carries the value.
   */
  killEnergyRatio?: number;
}

export interface DoomOptions {
  /**
   * Damage reduction of a 【堅防守備】 holder while its guard stands. Default 0.5, the boss-phantom
   * trait text ("首領幻影受到的傷害降低 50%"); no game table in the crawl carries the value.
   */
  dmgReduction?: number;
  /** Damage taken increase of a holder while it is weakness-broken (same trait text: 100%). */
  brokenVuln?: number;
}

export interface PeakOptions {
  /** The king level at its 絕境 difficulty (the row shown after the three knight levels are cleared). */
  hard?: boolean;
}

export type EndgameStage = EndgameMocStage | EndgameFictionStage | EndgameDoomStage;

/** The game stage row of a Memory of Chaos / Pure Fiction / Apocalyptic Shadow season (by stage id, else the season's first). */
export function endgameStageOf(mode: 'moc' | 'fiction' | 'doom', ctx?: ScenarioContext): EndgameStage | undefined {
  if (!ctx?.seasonId && !ctx?.stageId) return undefined;
  const stages = getEndgameStages(mode, ctx.seasonId ?? ctx.stageId);
  if (ctx.stageId !== undefined) {
    const wanted = String(ctx.stageId);
    return stages.find((stage) => String(stage.id) === wanted) ?? stages[0];
  }
  return stages[0];
}

/** A crawled MazeBuff row by id (undefined until `npm run crawl:endgame` + `npm run build:data`). */
export function endgameBuff(id: number | undefined | null): EndgameBuff | undefined {
  return id === undefined || id === null ? undefined : getEndgameBuff(id);
}

/** A ratio as a percentage with up to two decimals ("12%", "1.2%", "2.5%"). */
export function pct(value: number): string {
  const scaled = value * 100;
  return `${Number.isInteger(scaled) ? scaled : Number(scaled.toFixed(2))}%`;
}

/** `buff.params[index]` as a finite number. */
export function buffParam(buff: EndgameBuff | undefined, index: number): number | undefined {
  const value = buff?.params?.[index];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The season buff of a Memory of Chaos stage (its turbulence, 記憶紊流). */
export function mocTurbulenceBuff(ctx?: ScenarioContext): EndgameBuff | undefined {
  return endgameBuff(endgameStageOf('moc', ctx)?.mazeBuffId);
}

/** The Apocalyptic Shadow stage: which enemies carry 【堅防守備】 and the season's on-break reward. */
export function doomStage(ctx?: ScenarioContext): EndgameDoomStage | undefined {
  return endgameStageOf('doom', ctx) as EndgameDoomStage | undefined;
}

/** The Pure Fiction buff family of a season, split by the role named in each binding key. */
export interface FictionBuffs {
  /** Unnamed base row of the theme: kill score, 戰潮復歸 cap… */
  base?: EndgameBuff;
  /** `…_BaseAddOn`: the period's 戰意機制 (how the party earns 戰意值). */
  mechanic?: EndgameBuff;
  /** `…_BeforeFever`: the 戰熄潮平 effect. */
  calm?: EndgameBuff;
  /** `…_EnterFever`: the 戰意洶湧 effect. */
  fever?: EndgameBuff;
}

export function fictionBuffs(ctx?: ScenarioContext): FictionBuffs {
  const out: FictionBuffs = {};
  if (!ctx?.seasonId && !ctx?.stageId) return out;
  // The stage's own root row (`…_2100`, no parameters) only points at the theme; the parameterised
  // theme base row (`…_2110`) is the one that carries the numbers.
  const roots: EndgameBuff[] = [];
  for (const buff of getEndgameBuffsForSeason('fiction', ctx.seasonId ?? ctx.stageId)) {
    const key = buff.bindingKey ?? '';
    if (key.endsWith('_BaseAddOn')) out.mechanic ??= buff;
    else if (key.endsWith('_BeforeFever')) out.calm ??= buff;
    else if (key.endsWith('_EnterFever')) out.fever ??= buff;
    else if (/_BaseAbility_\d+$/.test(key)) roots.push(buff);
  }
  out.base = roots.find((buff) => buff.params.length > 0) ?? roots[0];
  return out;
}

/** Remove every control status (凍結 / 眩暈 / 束縛 / 禁錮…) from `target`; returns how many were removed. */
export function cleanseControl(ctx: Ctx, target: number): number {
  const removed = ctx
    .unit(target)
    .statuses.filter((status) => status.kind === 'control' && !status.uncleanseable && status.dispelable !== false)
    .map((status) => status.id);
  for (const id of removed) ctx.removeStatus(target, id, 'cleanse');
  return removed.length;
}

/** True for elite and boss enemies (精英級別及以上). */
export function isEliteOrAbove(ctx: Ctx, target: number): boolean {
  const rank = ctx.def(target).enemy?.rank;
  return rank === 'elite' || rank === 'boss';
}

/**
 * 「激活終結技」: the ultimate is ready at once because the resource it runs on is filled.
 * Community write-ups of 末日幻影 describe it as a full bar — 9 層【殘夢】 for 黃泉, 12 層【飛黃】
 * for 飛霄 — so the default fills the Energy pool to its cap (characters whose Ultimate is not
 * powered by Energy keep their meter there), and a kit whose meter lives elsewhere handles it
 * through `Module.activateUltimate`.
 */
export function activateUltimate(ctx: Ctx, unit: number): void {
  const def = ctx.def(unit);
  if (!ctx.alive(unit)) return;
  for (const module of [def.kit, ...(def.modules ?? [])]) {
    if (module.activateUltimate?.(ctx, unit)) return;
  }
  const sg = def.kit.specialGauge;
  const fill = sg?.activateFillAmount !== undefined
    ? (typeof sg.activateFillAmount === 'function' ? sg.activateFillAmount(ctx, unit) : sg.activateFillAmount)
    : sg !== undefined
      ? (typeof sg.maxCap === 'function' ? sg.maxCap(ctx, unit) : sg.maxCap)
      : def.maxEnergy;
  ctx.restoreEnergy(unit, fill, '激活終結技', true);
}

/** A uniformly random living enemy of `self`; -1 when none is on the field. */
export function randomEnemy(ctx: Ctx, self: number): number {
  const foes = ctx.enemiesOf(self);
  return foes.length ? foes[Math.min(foes.length - 1, Math.floor(ctx.random() * foes.length))] : -1;
}

/** True while the unit is an ally character (not a summon or memosprite). */
export function isAllyCharacter(ctx: Ctx, unit: number): boolean {
  const def = ctx.def(unit);
  return def.side === 'ally' && !def.summon && !def.memosprite && !def.countdown;
}

/** A game text without its colour / unbreak markup, keeping the `#N[i]` parameter citations. */
export function plainDesc(desc: string): string {
  return desc.replace(/<\/?color[^>]*>|<\/?unbreak>/g, '');
}

/**
 * A plain game text with its `#N[i]` / `#N[fK]` citations replaced by the row's parameters; a
 * citation followed by `%` is a ratio shown times 100 ("降低#2[i]%" with 0.15 → "降低15%").
 */
export function fillParams(desc: string, params: readonly number[]): string {
  return desc.replace(/#(\d+)\[(?:i|f(\d))\](%?)/g, (match, index: string, decimals: string | undefined, percent: string) => {
    const value = params[Number(index) - 1];
    if (typeof value !== 'number' || !Number.isFinite(value)) return match;
    const scaled = percent ? value * 100 : value;
    const text = Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(decimals ? Number(decimals) : 2).replace(/\.?0+$/, '');
    return text + percent;
  });
}
