import type { HitMods, HitSpec } from '../../engine/src/index.ts';
import type { Ctx, GameEvent, Module, Stats } from '../../engine/src/index.ts';
import { modState } from './helpers.ts';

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

interface EnvironmentState {
  energyRestored?: boolean;
  ahaPunchlinesGranted?: boolean;
  usedUltimateUnits?: number[];
}

const has = (effects: readonly ScenarioEffectEntry[], name: string): boolean =>
  effects.some((effect) => effect.name.trim() === name);

/**
 * Reports the fidelity of the explicitly scripted subset. Unknown environment text is never
 * guessed or parsed into live rules; it remains visible as unmodeled in the UI.
 */
export function getScenarioEffectSupport(effect: ScenarioEffectEntry): ScenarioEffectSupportInfo {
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
    case '漆黑残响':
      return effect.desc.includes('普攻伤害提高50%') && effect.desc.includes('每个轮开始时')
        ? { status: 'partial', label: '部分建模', note: '已建模我方全体普攻傷害 +50%；記憶紊流疊段與每輪真實傷害尚未建模。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已驗證的普攻增傷規則。' };
    case '物竞天择':
      return effect.desc.includes('施放终结技时获得5个笑点') && effect.desc.includes('每个轮开始时')
        ? { status: 'partial', label: '部分建模', note: '已建模我方目標施放終結技時獲得 5 個笑點；每輪阿哈額外回合尚未建模。' }
        : { status: 'none', label: '未建模', note: '描述未匹配已驗證的終結技笑點規則。' };
    case '末法余烬':
      if (effect.desc.includes('普攻伤害提高25%') && effect.desc.includes('欢愉伤害提高15%')) {
        return {
          status: 'partial',
          label: '部分建模',
          note: '已建模敌方受到的普攻伤害 +25%、欢愉伤害 +15%；坚防守备击破触发的解控与拉条尚未建模。',
        };
      }
      return { status: 'none', label: '未建模', note: '当前没有匹配到经过验证的规则实现。' };
    default:
      return { status: 'none', label: '未建模', note: '当前没有匹配到经过验证的规则实现。' };
  }
}

function isCharacter(ctx: Ctx, index: number): boolean {
  const def = ctx.def(index);
  return def.side === 'ally' && !def.summon && !def.countdown;
}

function buildScenarioEnvironmentModule(effects: readonly ScenarioEffectEntry[]): Module | undefined {
  const supported = effects.filter((effect) => getScenarioEffectSupport(effect).status !== 'none');
  if (supported.length === 0) return undefined;

  const sweepingTime = has(supported, '清扫时间');
  const laughingOutLoud = has(supported, '捧腹大笑');
  const navigatorVow = has(supported, '领航誓言');
  const finalKiss = has(supported, '终结之吻');
  const supremeJoy = has(supported, '无上喜悦');
  const anvilTactics = has(supported, '锤砧战术');
  const nightOfEcstasy = has(supported, '狂喜之夜');
  const doomAshes = supported.some((effect) =>
    effect.name.trim() === '末法余烬' && effect.desc.includes('普攻伤害提高25%') && effect.desc.includes('欢愉伤害提高15%'),
  );
  const darkEcho = has(supported, '漆黑残响');
  const naturalSelection = has(supported, '物竞天择');

  return {
    id: 'scenario:environment',
    name: '终局环境效果',
    createState: (): EnvironmentState => ({ energyRestored: false, ahaPunchlinesGranted: false, usedUltimateUnits: [] }),
    stats: (ctx, self): Stats | undefined => {
      const def = ctx.def(self);
      if (def.side === 'enemy' && doomAshes) return { BASIC_VULN: 0.25, ELATION_VULN: 0.15 };
      if (def.side !== 'ally' || def.countdown) return undefined;
      const result: Stats = {};
      if (laughingOutLoud) result.ELATION = (result.ELATION ?? 0) + 0.5;
      if (nightOfEcstasy && self === 0 && !def.summon) result.MERRYMAKE = (result.MERRYMAKE ?? 0) + 0.5;
      return Object.keys(result).length ? result : undefined;
    },
    modifyHit: (_ctx, self, mods: HitMods, _target: number, hit: HitSpec) => {
      const def = _ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return;
      if (darkEcho && hit.kind === 'basic') mods.dmgBoost += 0.5;
      if (sweepingTime && isCharacter(_ctx, self) && hit.kind === 'basic') mods.resPen += 0.6;
      if (navigatorVow && self === 0 && isCharacter(_ctx, self) && (hit.kind === 'skill' || hit.kind === 'ult')) mods.resPen += 0.5;
      if (finalKiss && (hit.kind === 'skill' || hit.kind === 'ult')) mods.dmgBoost += 0.4;
    },
    on: (event: GameEvent, ctx: Ctx, self: number) => {
      // The same stat/hit module is attached to every unit; central event effects must resolve once.
      if (self !== 0) return;
      const state = modState<EnvironmentState>(ctx, self, 'scenario:environment');

      if (event.type === 'ahaInstantStart' && laughingOutLoud && !state.ahaPunchlinesGranted) {
        state.ahaPunchlinesGranted = true;
        ctx.addPunchlines(10, self);
      }

      if (event.type === 'ult' && naturalSelection && ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).countdown) {
        ctx.addPunchlines(5, event.unit);
      }

      if (event.type === 'ult' && supremeJoy && isCharacter(ctx, event.unit)) {
        const used = state.usedUltimateUnits ?? (state.usedUltimateUnits = []);
        if (!used.includes(event.unit)) {
          used.push(event.unit);
          ctx.addPunchlines(30, event.unit);
        }
      }

      if (
        event.type === 'turnStart' && finalKiss && !state.energyRestored &&
        ctx.def(event.unit).side === 'ally'
      ) {
        state.energyRestored = true;
        for (const ally of ctx.teamTargetsOf(self)) {
          const maxEnergy = ctx.def(ally).maxEnergy;
          if (maxEnergy > 0) ctx.restoreEnergy(ally, maxEnergy * 0.25, '終結之吻：首次回合開始');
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

/** Attach the selected season's known environment rules to every battle unit. */
export function applyScenarioEnvironment(defs: { side: 'ally' | 'enemy'; modules?: Module[] }[], effects: readonly ScenarioEffectEntry[] | undefined): void {
  if (!effects?.length) return;
  const module = buildScenarioEnvironmentModule(effects);
  if (!module) return;
  for (const def of defs) def.modules = [...(def.modules ?? []), module];
}
