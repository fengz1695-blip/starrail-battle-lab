import type { HitMods, HitSpec } from '../../engine/src/index.ts';
import type { Ctx, GameEvent, Module, Stats, UnitDef } from '../../engine/src/index.ts';
import { hasEnergyGauge, modState } from './helpers.ts';
import { buildDoomModule, doomEffectSupport, resolveDoomRules } from './scenarioDoom.ts';
import type { ScenarioContext } from './scenarioEndgame.ts';
import { buildFictionExtrasModule, fictionExtraSupport } from './scenarioFictionExtras.ts';
import { buildFictionModule, fictionEffectSupport, fictionGauges, resolveFictionRules } from './scenarioFiction.ts';
import { buildMocModule, mocEffectSupport, mocGauges, mocStageSetup, resolveMocSpec } from './scenarioMoc.ts';
import { buildPeakModule, PEAK_PLUGIN_MODULE_ID, peakPluginMechanics, peakPluginSupport, peakSelection, resolvePeakMechanics } from './scenarioPeak.ts';

/** Environment entries copied from the selected endgame season's source data. */
export interface ScenarioEffectEntry {
  name: string;
  desc: string;
}

export type ScenarioEffectSupport = 'full' | 'partial' | 'none';

export interface ScenarioEffectSupportInfo {
  status: ScenarioEffectSupport;
  label: string;
  note: string;
}

/** What the mode modules need from the scenario configuration (see `ScenarioConfig` in team.ts). */
export interface ScenarioEnvironmentConfig extends Partial<Omit<ScenarioContext, 'mode'>> {
  mode?: ScenarioContext['mode'];
  effects?: ScenarioEffectEntry[];
}

interface EnvironmentState {
  energyRestored?: boolean;
  usedUltimateUnits?: number[];
  /** 步骑协同: an ultimate has landed, so the next Skill ignores DEF. */
  skillPierceArmed?: boolean;
}

const has = (effects: readonly ScenarioEffectEntry[], name: string): boolean =>
  effects.some((effect) => effect.name.trim() === name);

/** Season effects that stay in this module: rule descriptions shared by several modes. */
const OWN_NAMES = ['清扫时间', '捧腹大笑', '领航誓言', '终结之吻', '无上喜悦', '锤砧战术', '狂喜之夜', '出奇制胜', '步骑协同'];

/**
 * Reports the fidelity of the explicitly scripted subset. A text is matched by its name plus the
 * wording each rule was written against; anything else stays unmodeled and visible in the UI.
 */
export function getScenarioEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo {
  const byMode = mocEffectSupport(effect, ctx) ?? fictionExtraSupport(effect) ?? fictionEffectSupport(effect, ctx) ?? doomEffectSupport(effect, ctx);
  if (byMode) return byMode;
  // Season plugins (異相仲裁) that run on the generic stage-mechanic module; the ones with a
  // bespoke implementation below keep their own report.
  if (!OWN_NAMES.includes(effect.name.trim())) {
    const plugin = peakPluginSupport(effect);
    if (plugin) return plugin;
  }
  switch (effect.name.trim()) {
    case '清扫时间':
      return effect.desc.includes('全属性抗性穿透提高60%')
        ? { status: 'partial', label: '部分建模', note: '已建模普攻全属性抗性穿透 +60%；【饕噬】转化效率尚未建模。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的普攻抗性穿透 +60% 规则。' };
    case '捧腹大笑':
      return effect.desc.includes('欢愉度提高50%') && effect.desc.includes('额外获得10个笑点')
        ? { status: 'full', label: '已建模', note: '已建模全队欢愉度 +50%，阿哈时刻开始时额外获得 10 个笑点。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的欢愉度与笑点规则。' };
    case '领航誓言':
      return effect.desc.includes('第一位角色') && effect.desc.includes('全属性抗性穿透提高50%')
        ? { status: 'full', label: '已建模', note: '已建模编队第一位角色的战技、终结技全属性抗性穿透 +50%。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的首位角色抗性穿透规则。' };
    case '终结之吻':
      return effect.desc.includes('固定恢复25%能量') && effect.desc.includes('战技和终结技伤害提高40%')
        ? { status: 'full', label: '已建模', note: '已建模首次我方回合开始时全队恢复 25% 能量，以及战技、终结技伤害 +40%。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的能量恢复与伤害提升规则。' };
    case '无上喜悦':
      return effect.desc.includes('获得30个笑点') && effect.desc.includes('每位角色只触发1次')
        ? { status: 'partial', label: '部分建模', note: '已建模每位角色首次施放终结技获得 30 个笑点；机铠剑界能量恢复尚未建模。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的终结技笑点规则。' };
    case '锤砧战术':
      return effect.desc.includes('受到的伤害降低25%') && effect.desc.includes('全属性抗性穿透提高20%') && effect.desc.includes('持续2回合')
        ? { status: 'full', label: '已建模', note: '已建模受到其他友方治疗或护盾后，获得 2 回合 25% 减伤与 20% 抗性穿透。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的治疗／护盾增益规则。' };
    case '狂喜之夜':
      return effect.desc.includes('第一位角色') && effect.desc.includes('欢愉伤害增笑50%')
        ? { status: 'full', label: '已建模', note: '已建模编队第一位角色的欢愉伤害增笑 +50%。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的首位角色欢愉增笑规则。' };
    case '出奇制胜':
      return effect.desc.includes('当前在场的我方目标数量不等于4') && effect.desc.includes('造成的伤害提高60%')
        ? { status: 'full', label: '已建模', note: '已建模在场我方目标数量不等于 4 时，我方全体造成的伤害 +60%。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的在场人数增伤规则。' };
    case '步骑协同':
      return effect.desc.includes('施放终结技时无视目标40%防御') && effect.desc.includes('下一次战技无视目标40%防御')
        ? { status: 'full', label: '已建模', note: '已建模终结技无视目标 40% 防御，其后第一次战技无视目标 40% 防御。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已验证的无视防御规则。' };
    default:
      return { status: 'none', label: '未建模', note: '当前没有匹配到经过验证的规则实现。' };
  }
}

function isCharacter(ctx: Ctx, index: number): boolean {
  const def = ctx.def(index);
  return def.side === 'ally' && !def.summon && !def.countdown;
}

/**
 * Allies currently on the field ("当前在场的我方目标"): living characters plus active deployed
 * memosprites. Non-memosprite summons (神君, 帳帳, 浮元, 龍靈, 鯊牙布 …) and off-field units
 * (e.g. 德謬歌) are not counted.
 */
function onFieldAllies(ctx: Ctx): number {
  let count = 0;
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side !== 'ally' || def.countdown || !ctx.alive(i)) continue;
    if (def.summon && !def.memosprite) continue;
    if (ctx.isOffField(i)) continue;
    count += 1;
  }
  return count;
}

function buildScenarioEnvironmentModule(effects: readonly ScenarioEffectEntry[]): Module | undefined {
  const own = effects.filter((effect) => OWN_NAMES.includes(effect.name.trim()));
  const supported = own.filter((effect) => getScenarioEffectSupport(effect).status !== 'none');
  if (supported.length === 0) return undefined;

  const sweepingTime = has(supported, '清扫时间');
  const laughingOutLoud = has(supported, '捧腹大笑');
  const navigatorVow = has(supported, '领航誓言');
  const finalKiss = has(supported, '终结之吻');
  const supremeJoy = has(supported, '无上喜悦');
  const anvilTactics = has(supported, '锤砧战术');
  const nightOfEcstasy = has(supported, '狂喜之夜');
  const surpriseWin = has(supported, '出奇制胜');
  const cavalry = has(supported, '步骑协同');

  return {
    id: 'scenario:environment',
    name: '终局环境效果',
    createState: (): EnvironmentState => ({ energyRestored: false, usedUltimateUnits: [] }),
    stats: (ctx, self): Stats | undefined => {
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return undefined;
      const result: Stats = {};
      if (laughingOutLoud) result.ELATION = (result.ELATION ?? 0) + 0.5;
      if (nightOfEcstasy && self === 0 && !def.summon) result.MERRYMAKE = (result.MERRYMAKE ?? 0) + 0.5;
      if (surpriseWin && onFieldAllies(ctx) !== 4) result.DMG_P = (result.DMG_P ?? 0) + 0.6;
      return Object.keys(result).length ? result : undefined;
    },
    modifyHit: (ctx, self, mods: HitMods, _target: number, hit: HitSpec) => {
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return;
      if (sweepingTime && isCharacter(ctx, self) && hit.kind === 'basic') mods.resPen += 0.6;
      if (navigatorVow && self === 0 && isCharacter(ctx, self) && (hit.kind === 'skill' || hit.kind === 'ult')) mods.resPen += 0.5;
      if (finalKiss && (hit.kind === 'skill' || hit.kind === 'ult')) mods.dmgBoost += 0.4;
      if (cavalry && isCharacter(ctx, self)) {
        // A multi-hit ability calls this per instance; arming on the ultimate is idempotent, and the
        // armed Skill keeps its ignore for every instance until the action ends.
        if (hit.kind === 'ult') mods.defIgnore += 0.4;
        if (hit.kind === 'skill' && modState<EnvironmentState>(ctx, self, 'scenario:environment').skillPierceArmed) mods.defIgnore += 0.4;
      }
    },
    on: (event: GameEvent, ctx: Ctx, self: number) => {
      // The same stat/hit module is attached to every unit; central event effects must resolve once.
      if (self !== 0) return;
      const state = modState<EnvironmentState>(ctx, self, 'scenario:environment');

      if (event.type === 'ahaInstantStart' && laughingOutLoud) {
        // 「阿哈時刻開始時，我方額外獲得 10 個笑點」— every Aha Instant, no per-battle limit.
        ctx.addPunchlines(10, self);
      }

      if (event.type === 'ult' && supremeJoy && isCharacter(ctx, event.unit)) {
        const used = state.usedUltimateUnits ?? (state.usedUltimateUnits = []);
        if (!used.includes(event.unit)) {
          used.push(event.unit);
          ctx.addPunchlines(30, event.unit);
        }
      }

      if (cavalry && event.type === 'ult' && isCharacter(ctx, event.unit)) modState<EnvironmentState>(ctx, event.unit, 'scenario:environment').skillPierceArmed = true;
      if (cavalry && event.type === 'afterAction' && event.kind === 'skill') modState<EnvironmentState>(ctx, event.unit, 'scenario:environment').skillPierceArmed = false;

      if (
        event.type === 'turnStart' && finalKiss && !state.energyRestored &&
        ctx.def(event.unit).side === 'ally'
      ) {
        state.energyRestored = true;
        for (const ally of ctx.teamTargetsOf(self)) {
          const def = ctx.def(ally);
          if (hasEnergyGauge(def)) ctx.restoreEnergy(ally, def.maxEnergy * 0.25, '終結之吻：首次回合開始');
        }
      }

      if (anvilTactics && (event.type === 'heal' || event.type === 'shieldApplied')) {
        const source = event.source;
        const target = event.target;
        if (source < 0 || source === target || !ctx.alive(target)) return;
        if (ctx.def(source).side !== 'ally' || ctx.def(target).side !== 'ally') return;
        ctx.apply(target, {
          id: 'scenario:anvilTactics',
          name: '錘砧戰術',
          kind: 'buff',
          turns: 2,
          stats: { DMG_REDUCTION: 0.25, RES_PEN: 0.2 },
        }, self);
      }
    },
  };
}

/** One live readout of a mode mechanic for the UI (記憶紊流 segments, 戰意值…). */
export interface ScenarioGaugeRow {
  id: string;
  label: string;
  value: number;
  max: number;
  /** Free text shown beside the bar (phase, banked 戰潮復歸…). */
  text?: string;
}

/** Current values of the mode modules attached to the battle (read through unit 0), in mode order. */
export function scenarioGauges(ctx: Ctx): ScenarioGaugeRow[] {
  const rows: ScenarioGaugeRow[] = [];
  const moc = mocGauges(ctx);
  if (moc) {
    if (moc.volley !== 'none') {
      rows.push({ id: 'mocTurbulence', label: '記憶紊流', value: moc.gauge, max: moc.cap || 1, text: moc.cap > 0 ? `${moc.gauge}/${moc.cap} ${moc.unit === 'charge' ? '點' : '段'}・已觸發 ${moc.volleys} 次` : `固定齊射・已觸發 ${moc.volleys} 次` });
    }
    if (moc.ahaTurns || moc.sweeps) rows.push({ id: 'mocCycle', label: '輪開始效果', value: moc.ahaTurns + moc.sweeps, max: 1, text: `阿哈額外回合 ${moc.ahaTurns}・掃除風暴 ${moc.sweeps}` });
    if (moc.sealMax > 0) rows.push({ id: 'mocSeal', label: '記憶印記', value: moc.seals, max: moc.sealMax, text: `終結技疊層 ${moc.seals}/${moc.sealMax}` });
    if (moc.markMax > 0) rows.push({ id: 'mocMark', label: '記憶印記', value: moc.marks, max: moc.markMax, text: `我方全體 ${moc.marks}/${moc.markMax} 層` });
    if (moc.enemyMarkMax > 0) rows.push({ id: 'mocEnemyMark', label: '記憶印記', value: moc.enemyMarks, max: moc.enemyMarkMax, text: `敵方最高 ${moc.enemyMarks}/${moc.enemyMarkMax} 層` });
  }
  const fiction = fictionGauges(ctx);
  if (fiction && fiction.gaugeMax > 0) {
    const row: ScenarioGaugeRow = { id: 'fictionGauge', label: fiction.fever ? '戰意洶湧' : '戰意值', value: fiction.fever ? fiction.gaugeMax : fiction.gauge, max: fiction.gaugeMax || 1 };
    row.text = fiction.fever
      ? `戰潮復歸 ${Math.round(fiction.reflow)}/${Math.round(fiction.reflowCap)}・至 AV ${fiction.feverEndAv.toFixed(0)}`
      : `${fiction.gauge.toFixed(0)}/${fiction.gaugeMax.toFixed(0)}・已進入 ${fiction.fevers} 次`;
    rows.push(row);
    if (fiction.bursts) rows.push({ id: 'fictionBurst', label: '爆裂', value: fiction.bursts, max: 1, text: `已觸發 ${fiction.bursts} 次` });
    if (fiction.echo) rows.push({ id: 'fictionEcho', label: '回音', value: fiction.echo, max: 10, text: `${fiction.echo} 層（傷害數值未建模）` });
  }
  return rows;
}

/** Attach the selected season's modelled rules (shared environment + the mode's own mechanics) to every battle unit. */
export function applyScenarioEnvironment(defs: UnitDef[], scenario?: ScenarioEnvironmentConfig): void {
  if (!scenario) return;
  const effects = scenario.effects ?? [];
  const ctx: ScenarioContext = { mode: scenario.mode ?? 'peak', seasonId: scenario.seasonId, stageId: scenario.stageId, turbulenceDamage: scenario.turbulenceDamage, fiction: scenario.fiction, doom: scenario.doom, peak: scenario.peak };
  const modules: Module[] = [];
  const environment = buildScenarioEnvironmentModule(effects);
  if (environment) modules.push(environment);
  if (ctx.mode === 'moc') {
    const moc = buildMocModule(effects, ctx);
    if (moc) modules.push(moc);
    const mocSpec = resolveMocSpec(effects, ctx);
    if (mocSpec) mocStageSetup(defs, mocSpec);
  } else if (ctx.mode === 'fiction') {
    const rules = resolveFictionRules(effects, ctx);
    if (rules) modules.push(buildFictionModule(rules));
    // The season's named extra effects ride on the theme module (戰意洶湧 signals, 回音) when there is one.
    const extras = buildFictionExtrasModule(effects);
    if (extras) modules.push(extras);
  } else if (ctx.mode === 'doom') {
    const rules = resolveDoomRules(effects, ctx);
    if (rules) modules.push(buildDoomModule(rules));
  } else if (ctx.mode === 'peak') {
    const selection = peakSelection(ctx);
    const peak = selection ? buildPeakModule(resolvePeakMechanics(selection).mechanics) : undefined;
    if (peak) modules.push(peak);
  }
  const plugins = peakPluginMechanics(effects.filter((effect) => !OWN_NAMES.includes(effect.name.trim())));
  if (plugins.length > 0) modules.push(buildPeakModule(plugins, PEAK_PLUGIN_MODULE_ID)!);
  for (const def of defs) def.modules = [...(def.modules ?? []), ...modules];
}
