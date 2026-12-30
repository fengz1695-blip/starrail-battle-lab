import type { Ctx, DamageKind, Module, StatKey, Stats } from '../../engine/src/index.ts';
import { triggerAhaInstant } from './elation.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';
import { activateUltimate, cleanseControl, doomStage, isAllyCharacter, pct, type DoomOptions, type ScenarioContext } from './scenarioEndgame.ts';

/**
 * Apocalyptic Shadow (末日幻影): the 【堅防守備】 of the stage's boss phantoms and the season's
 * reward for breaking one.
 *
 * Which enemies hold 【堅防守備】 comes from the stage row (`bossIds`); what a holder gains from it
 * is the boss-phantom trait ("首領幻影受到的傷害降低 50%。弱點擊破後，行動額外延後，受到的傷害提高
 * 100%"), so both values are options with that trait as their default; the on-break clauses are
 * read off the season text by fixed wording.
 */

export const DOOM_MODULE_ID = 'scenario:doom';
export const STALWART_STATUS_ID = 'scenario:stalwart';

interface VulnTarget {
  /** Stat that carries the bonus when the engine has a dedicated key for the damage kind. */
  stat?: StatKey;
  /** The damage kind; kinds without a stat key are applied by `modifyIncoming`. */
  kind: DamageKind;
  label: string;
}

/** "受到的 X 傷害提高" → the stat or damage kind it raises on every enemy. */
const VULN_KINDS: ReadonlyMap<string, VulnTarget> = new Map([
  ['普攻', { stat: 'BASIC_VULN', kind: 'basic', label: '普攻' }],
  ['战技', { stat: 'SKILL_VULN', kind: 'skill', label: '戰技' }],
  ['终结技', { stat: 'ULT_VULN', kind: 'ult', label: '終結技' }],
  ['追加攻击', { stat: 'FUA_VULN', kind: 'fua', label: '追加攻擊' }],
  ['忆灵技', { stat: 'MEMOSPRITE_VULN', kind: 'skill', label: '憶靈技' }],
  ['忆灵', { stat: 'MEMOSPRITE_VULN', kind: 'skill', label: '憶靈' }],
  ['反击', { stat: 'COUNTER_VULN', kind: 'fua', label: '反擊' }],
  ['欢愉', { stat: 'ELATION_VULN', kind: 'elation', label: '歡愉' }],
  ['击破', { stat: 'BREAK_VULN', kind: 'break', label: '擊破' }],
  ['持续伤害', { stat: 'DOT_VULN', kind: 'dot', label: '持續傷害' }],
  ['超击破', { kind: 'superBreak', label: '超擊破' }],
]);

export interface DoomVuln {
  stat?: StatKey;
  kind: DamageKind;
  label: string;
  value: number;
}

export interface DoomRules {
  /** Game monster ids (the numeric part of `enemy:<id>:<order>`) that hold 【堅防守備】. */
  bossIds: ReadonlySet<number>;
  /** Damage reduction of a holder while its guard stands. */
  stalwartDr: number;
  /** Damage taken increase of a holder while it is weakness-broken. */
  stalwartVuln: number;
  /** On-break: "解除控制状态". */
  cleanse?: boolean;
  /** On-break: "行动提前" by this fraction of every ally's action bar. */
  advance?: number;
  /** True when the text says "行动提前" without a number and the whole bar is assumed. */
  advanceInferred?: boolean;
  /** On-break: "恢复战技点" (the text states no amount; one point is granted). */
  skillPoint?: boolean;
  /** On-break: an Aha extra turn counting a fixed number of Punchlines. */
  ahaTurn?: number;
  /** On-break: "立即行动" — every ally character acts at once (an extra turn each). */
  actNow?: boolean;
  /** On-break: "激活终结技" — every ally's ultimate is ready at once (read as Energy filled to the cap). */
  activateUlt?: boolean;
  /** "我方全體受到的回復量提高 N%": healing received by every ally. */
  healReceived?: number;
  /** "敌方…受到的 X 伤害提高 N%": raised on every enemy. */
  vuln: DoomVuln[];
  /** Clauses of the break reward that have no model yet (shown in the support report). */
  unmodelled: string[];
}

/** On-break rewards that have no model yet, as they appear in the season texts. */
const UNMODELLED_CLAUSES: readonly (readonly [string, string])[] = [
  ['回复生命值', '回復生命值'],
];

/**
 * "…受到的 X 伤害提高 N%" clauses of a season text. Only sentences that open with 敌方 count: a
 * later clause of the same sentence ("…受到的普攻伤害提高25%，欢愉伤害提高15%") keeps belonging
 * to that list, while the season's other sentence ("拥有【坚防守备】…") is left alone.
 */
function vulnOf(desc: string): DoomVuln[] {
  const out: DoomVuln[] = [];
  for (const sentence of desc.split(/[。\n]/)) {
    if (!sentence.trimStart().startsWith('敌方')) continue;
    for (const match of sentence.matchAll(/(普攻|战技|终结技|追加攻击|忆灵技|忆灵|反击|欢愉|击破|持续伤害|超击破)伤害(?:额外)?提高(\d+)%/g)) {
      const known = VULN_KINDS.get(match[1]);
      if (known) out.push({ ...known, value: Number(match[2]) / 100 });
    }
  }
  return out;
}

/** `enemy:<monsterId>:<order>` → the game monster id, or undefined for other units. */
function monsterIdOf(key: string): number | undefined {
  const match = /^enemy:(\d+)(?::|$)/.exec(key);
  return match ? Number(match[1]) : undefined;
}

/**
 * The Apocalyptic Shadow rules of the selected effects. The effect texts are the game's own
 * wording, so the clauses are recognised by fixed phrases; nothing is inferred from wording that
 * is not listed here.
 */
export function resolveDoomRules(effects: readonly ScenarioEffectEntry[], ctx?: ScenarioContext): DoomRules | undefined {
  const stage = doomStage(ctx);
  const bossIds = new Set(stage?.bossIds ?? []);
  const options: DoomOptions = ctx?.doom ?? {};
  const rules: DoomRules = {
    bossIds,
    stalwartDr: options.dmgReduction ?? 0.5,
    stalwartVuln: options.brokenVuln ?? 1,
    vuln: [],
    unmodelled: [],
  };
  let matched = false;
  for (const effect of effects) {
    const desc = effect.desc;
    if (desc.includes('坚防守备')) {
      matched = true;
      if (desc.includes('解除控制状态')) rules.cleanse = true;
      if (desc.includes('行动提前')) {
        // An unnumbered "行动提前" (the current season) is read as the whole bar, as with every
        // numbered sibling season ("行动提前100%").
        const numbered = /行动提前(\d+)%/.exec(desc);
        rules.advance = numbered ? Number(numbered[1]) / 100 : 1;
        rules.advanceInferred = !numbered;
      }
      if (desc.includes('恢复战技点')) rules.skillPoint = true;
      if (desc.includes('立即行动')) rules.actNow = true;
      if (desc.includes('激活终结技')) rules.activateUlt = true;
      const aha = /额外回合（本回合固定计入(\d+)笑点）/.exec(desc);
      if (aha) rules.ahaTurn = Number(aha[1]);
      for (const [clause, label] of UNMODELLED_CLAUSES) if (desc.includes(clause)) rules.unmodelled.push(label);
    }
    if (ctx?.mode === 'doom' || desc.includes('坚防守备')) {
      // Clauses are read sentence by sentence; what the sentence states beyond the modelled
      // vulnerabilities (超击破伤害…, 我方受到的回复量…) is listed as unmodelled, not guessed.
      for (const raw of desc.split(/[。\n]/)) {
        const sentence = raw.trim();
        if (sentence.startsWith('敌方')) {
          const vuln = vulnOf(sentence);
          if (vuln.length) matched = true;
          rules.vuln.push(...vuln);
          const stated = [...sentence.matchAll(/伤害[^，]*?提高\d+%/g)].length;
          if (vuln.length < stated) rules.unmodelled.push(`「${sentence}」中 ${stated - vuln.length} 項易傷`);
        } else if (sentence.startsWith('我方')) {
          const heal = /^我方全体受到的回复量提高(\d+)%[。]?$/.exec(sentence);
          if (heal) {
            matched = true;
            rules.healReceived = Number(heal[1]) / 100;
          } else rules.unmodelled.push(`「${sentence}」`);
        }
      }
    }
  }
  return matched ? rules : undefined;
}

/** Modelled parts of an Apocalyptic Shadow effect text (for the support report). */
export function doomRuleKinds(effect: ScenarioEffectEntry): string[] {
  const desc = effect.desc;
  const out: string[] = [];
  if (desc.includes('坚防守备')) out.push('stalwart');
  if (desc.includes('解除控制状态')) out.push('cleanse');
  if (desc.includes('行动提前')) out.push('advance');
  if (desc.includes('恢复战技点')) out.push('sp');
  if (/额外回合（本回合固定计入\d+笑点）/.test(desc)) out.push('aha');
  if (desc.includes('立即行动')) out.push('actNow');
  if (desc.includes('激活终结技')) out.push('activateUlt');
  if (desc.includes('受到的回复量提高')) out.push('heal');
  if (vulnOf(desc).length) out.push('vuln');
  return out;
}

/** How much of an Apocalyptic Shadow effect is modelled; undefined when the text is not one of the mode's rules. */
export function doomEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo | undefined {
  const kinds = doomRuleKinds(effect);
  if (kinds.length === 0) return undefined;
  const rules = resolveDoomRules([effect], ctx);
  if (!rules) return undefined;
  const done: string[] = [];
  const missing: string[] = [...rules.unmodelled];
  if (kinds.includes('stalwart')) {
    if (rules.bossIds.size > 0) done.push(`關卡指定的 ${rules.bossIds.size} 個敵方目標持有【堅防守備】：受到的傷害降低 ${pct(rules.stalwartDr)}，弱點被擊破後解除並改為受到的傷害提高 ${pct(rules.stalwartVuln)}（首領幻影特性文本，非設定表數值，可覆寫）`);
    else missing.push('需要選擇具體末日幻影關卡才會標記【堅防守備】持有者');
  }
  if (rules.cleanse) done.push('擊破【堅防守備】時我方全體解除控制狀態');
  if (rules.advance !== undefined) done.push(`擊破時我方全體行動提前 ${pct(rules.advance)}${rules.advanceInferred ? '（文本未給出數值，按全條拉條推定）' : ''}`);
  if (rules.skillPoint) done.push('擊破時恢復 1 個戰技點（文本未給出數量）');
  if (rules.ahaTurn !== undefined) done.push(`擊破時阿哈立即獲得 1 個固定計入 ${rules.ahaTurn} 笑點的額外回合`);
  if (rules.actNow) done.push('擊破時我方全體角色立即行動（各獲得 1 個額外回合）');
  if (rules.activateUlt) done.push('擊破時我方全體的終結技被激活：能量充滿；終結技不靠能量的角色改為灌滿其計量（如黃泉 9 層【殘夢】、飛霄 12 層【飛黃】），依社群攻略的描述')
  if (rules.vuln.length) done.push(`敵方全體${doomVulnSummary(rules)}`);
  if (rules.healReceived !== undefined) done.push(`我方全體受到的回復量提高 ${pct(rules.healReceived)}`);
  const full = missing.length === 0;
  return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done.join('；')}。${missing.length ? `尚未建模或待補充：${missing.join('；')}。` : ''}` };
}

function isHolder(ctx: Ctx, rules: DoomRules, unit: number): boolean {
  const id = monsterIdOf(ctx.def(unit).key);
  return id !== undefined && rules.bossIds.has(id);
}

/** Show 【堅防守備】 on every deployed holder whose guard stands. */
function syncStalwart(ctx: Ctx, rules: DoomRules): void {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side !== 'enemy' || !isHolder(ctx, rules, i) || !ctx.alive(i)) continue;
    const u = ctx.unit(i);
    if (u.broken) {
      if (ctx.status(i, STALWART_STATUS_ID)) ctx.removeStatus(i, STALWART_STATUS_ID);
    } else if (!ctx.status(i, STALWART_STATUS_ID)) {
      ctx.apply(i, { id: STALWART_STATUS_ID, name: '堅防守備', kind: 'buff', dispelable: false, durationLabel: '弱點擊破時解除' }, -1);
    }
  }
}

function eachAlly(ctx: Ctx, action: (unit: number) => void): void {
  for (let i = 0; i < ctx.count(); i++) if (ctx.alive(i) && isAllyCharacter(ctx, i)) action(i);
}

export function buildDoomModule(rules: DoomRules): Module {
  const statVuln = rules.vuln.filter((vuln) => vuln.stat !== undefined) as { stat: StatKey; kind: DamageKind; label: string; value: number }[];
  const skillVuln = rules.vuln.filter((vuln) => vuln.stat === undefined);
  return {
    id: DOOM_MODULE_ID,
    name: '末日幻影・堅防守備',
    stats: (ctx, self): Stats | undefined => {
      const side = ctx.def(self).side;
      if (side !== 'enemy' && side !== 'ally') return undefined;
      const out: Stats = {};
      if (side === 'enemy') {
        if (isHolder(ctx, rules, self)) {
          if (ctx.unit(self).broken) out.VULN = rules.stalwartVuln;
          else out.DMG_REDUCTION = rules.stalwartDr;
        }
        for (const vuln of statVuln) out[vuln.stat] = (out[vuln.stat] ?? 0) + vuln.value;
      } else if (rules.healReceived !== undefined && !ctx.def(self).summon && !ctx.def(self).countdown) {
        out.HEAL_RECEIVED = rules.healReceived;
      }
      return Object.keys(out).length ? out : undefined;
    },
    modifyIncoming: (ctx, self, mods, _source, hit) => {
      if (ctx.def(self).side !== 'enemy') return;
      for (const vuln of skillVuln) if (vuln.kind === hit.kind) mods.vuln += vuln.value;
    },
    on: (event, ctx, self) => {
      if (event.type === 'battleStart' || event.type === 'waveStart' || event.type === 'enemyEnter') {
        // Every copy of the module sees the event; syncing from each would only repeat the same check.
        if (self === 0) syncStalwart(ctx, rules);
        return;
      }
      // Attached to every unit for the stat hooks; the break reward resolves once, through unit 0.
      if (self !== 0) return;
      if (event.type === 'break' && isHolder(ctx, rules, event.target)) {
        ctx.removeStatus(event.target, STALWART_STATUS_ID);
        const name = ctx.def(event.target).name;
        ctx.note(`【堅防守備】${name} 被弱點擊破${rules.unmodelled.length ? `（未建模：${rules.unmodelled.join('、')}）` : ''}`);
        if (rules.cleanse) eachAlly(ctx, (ally) => cleanseControl(ctx, ally));
        const advance = rules.advance;
        if (advance !== undefined) eachAlly(ctx, (ally) => ctx.advance(ally, advance));
        if (rules.skillPoint) ctx.changeSp(1);
        if (rules.ahaTurn !== undefined) triggerAhaInstant(ctx, { fixedPunchlines: rules.ahaTurn, consumePunchlines: false, extraTurn: true });
        if (rules.actNow) eachAlly(ctx, (ally) => ctx.extraTurn(ally));
        if (rules.activateUlt) eachAlly(ctx, (ally) => activateUltimate(ctx, ally));
      } else if (event.type === 'turnStart' && ctx.def(event.unit).side === 'enemy') {
        // A broken enemy recovers its toughness right before its turn begins: the guard returns with it.
        syncStalwart(ctx, rules);
      }
    },
  };
}

/** Human-readable list of the season's damage-taken bonuses (for the UI). */
export function doomVulnSummary(rules: DoomRules): string {
  return rules.vuln.map((vuln) => `${vuln.label} +${pct(vuln.value)}`).join('、');
}
