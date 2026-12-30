import { ELEMENTS, isAttack, type Ctx, type DamageKind, type HitMods, type HitSpec, type Module, type Stats, type StatusSpec, type UnitDef } from '../../engine/src/index.ts';
import type { EndgameBuff } from '../../data/src/index.ts';
import { getCharacter } from '../../data/src/index.ts';
import { ahaCountdownDef, triggerAhaInstant } from './elation.ts';
import { hasEnergyGauge, hasWeakness, modState } from './helpers.ts';
import { isAllyCharacter, isEliteOrAbove, mocTurbulenceBuff, pct, plainDesc, randomEnemy, type ScenarioContext } from './scenarioEndgame.ts';
import type { ScenarioEffectEntry, ScenarioEffectSupportInfo } from './scenarioEffects.ts';

/**
 * Memory of Chaos (混沌回憶): the 記憶紊流 of a season and its "每個輪開始時" effects.
 *
 * Every season is one MazeBuff row. `SPECS` maps a row id to its rule: the wording the rule was
 * written against, and which parameters of the row feed which part of it. A row is only read when
 * its crawled text still contains the verified phrases and the selected effect text does too;
 * numbers are never taken from free text. The module executes one rule, whatever its season.
 */

/** Damage of one volley hit, as a share of the target's max HP. */
export type VolleyDamage =
  /** One ratio per danger class: the three descending tail values every turbulence row carries. */
  | { kind: 'rank'; normal: number; elite: number; boss: number }
  /** A single ratio for every target (the older rows whose text says "基於目標生命上限"). */
  | { kind: 'flat'; ratio: number };

export interface VolleySpec {
  /** `random`: one random living enemy per hit. `all`: every living enemy, the same count each. `one`: a single random living enemy. */
  target: 'random' | 'all' | 'one';
  /** Hits: `base` + `perGauge` × gauge, then the extras below. */
  base: number;
  perGauge: number;
  /** Extra hits per allied summon on the field, counting at most `max` summons. */
  perSummon?: { each: number; max: number };
  /** An extra hit per weakness an enemy holds beyond this count. */
  weakAbove?: number;
  /** Undefined when no usable ratio is known (or `turbulenceDamage: 'none'`): segments are counted, nothing is dealt. */
  damage?: VolleyDamage;
  /** Each hit is multiplied by the gauge ("根據充能點數"). */
  byGauge?: boolean;
}

export interface GaugeSpec {
  /** 攻擊段數 (segments) or 充能點數 (charge points). */
  unit: 'segments' | 'charge';
  cap: number;
  /** "且不清除攻擊段數": the volley leaves the gauge in place. */
  keep?: boolean;
}

/** What adds to the gauge. Each `on` is one verified clause. */
export type TriggerSpec =
  /** 我方角色施放普攻後 */
  | { on: 'basic'; add: number }
  /** 我方角色施放終結技或追加攻擊後 */
  | { on: 'ultFua'; add: number }
  /** 我方目標施放終結技後 */
  | { on: 'ult'; add: number }
  /** 敵方目標的弱點被擊破時 (+ `eliteBonus` for 精英級別及以上) */
  | { on: 'break'; add: number; eliteBonus: number }
  /** 我方目標施放攻擊後獲得 N 個笑點，並為【記憶紊流】增加對應點數的充能 */
  | { on: 'attack'; add: number; punchlines: number }
  /** 每次獲得笑點時，為【記憶紊流】增加對應點數的充能 */
  | { on: 'punchline' }
  /** 我方目標施放戰技或消耗戰技點時 */
  | { on: 'skillOrSp'; add: number }
  /** 我方目標攻擊持有對應屬性弱點的精英或首領敵人後 */
  | { on: 'eliteWeakHit'; add: number }
  /** 我方角色施放戰技進行攻擊或憶靈進行攻擊後 */
  | { on: 'skillOrMemo'; add: number }
  /** 持有【記憶印記】的目標攻擊後 */
  | { on: 'markedAttack'; add: number }
  /** 我方目標施放追加攻擊或戰技進行攻擊後 */
  | { on: 'fuaOrSkill'; add: number }
  /** 每消耗 1 點戰技點 */
  | { on: 'spendSp'; add: number }
  /** 擊破敵方目標弱點，或攻擊處於弱點擊破狀態的敵方目標後 */
  | { on: 'breakOrBrokenHit'; add: number }
  /** 我方目標施放戰技或終結技進行攻擊後 */
  | { on: 'skillUlt'; add: number };

/** Every other clause of a season's text. */
export type ExtraSpec =
  /** "造成的 X 傷害提高" for every ally (`summonOwners`: characters that own a summon, and their summons). */
  | { kind: 'dmgBoost'; kinds: readonly DamageKind[] | 'attacks'; value: number; summonOwners?: boolean }
  /** 我方目標施放終結技時造成的暴擊傷害提高 */
  | { kind: 'ultCrit'; value: number }
  | { kind: 'ultPunchlines'; value: number }
  /** 每個輪開始時，使阿哈立即獲得 1 個固定計入 N 笑點的額外回合 */
  | { kind: 'ahaCycleTurn'; value: number }
  /** 每個輪開始時，隨機 1 名巡獵／智識命途我方目標立即行動 */
  | { kind: 'sweep'; value: number; turns: number }
  /** 關卡歡愉技 given to the first character (see `mocStageSetup`). */
  | { kind: 'stageElation'; scaling: number }
  /** 每個波次開始時，為我方恢復 N 個戰技點 */
  | { kind: 'waveSp'; value: number }
  /** 每個波次或輪開始時，獲得 N 個笑點 */
  | { kind: 'cyclePunchlines'; value: number }
  /** 第一位角色施放終結技後，自身與憶靈獲得【記憶印記】 */
  | { kind: 'firstUltMark'; turns: number; dmg: number }
  /** 施放戰技或憶靈技後，為隨機 1 名攻擊目標添加 1 個未擁有的隨機屬性弱點 */
  | { kind: 'implantWeakness' }
  /** 我方全體生命上限提高；受到攻擊／消耗生命值時回復並為【記憶紊流】加段 */
  | { kind: 'allyHp'; hp: number; attackedHeal: number; attackedAdd: number; consumeHeal: number; consumeAdd: number }
  /** 每個輪開始時，為我方全體角色恢復 N% 能量（可超出上限） */
  | { kind: 'cycleEnergy'; ratio: number; memoRerun?: boolean }
  /** 弱點被擊破時使其行動延後 */
  | { kind: 'breakDelay'; value: number }
  /** 我方每次攻擊後為我方全體附上 1 層【記憶印記】 */
  | { kind: 'allyMark'; max: number; dmg: number; energy?: number; damageUnmodelled?: boolean }
  /** 我方每次攻擊後使敵方全體陷入 1 層【記憶印記】 */
  | { kind: 'enemyMark'; max: number; vuln: number }
  /** 每個波次或輪開始時，對敵方全體隨機施加 N 次負面效果 */
  | { kind: 'cycleDebuffs'; count: number; value: number; maxStacks: number; turns: number; fuaVuln: number }
  /** 並使 1 名我方指定命途目標立即行動 */
  | { kind: 'pathTurn'; paths: readonly string[] }
  /** 我方目標施放終結技時獲得【記憶印記】；每個輪開始時按層數恢復能量 */
  | { kind: 'ultMarkEnergy'; perUlt: number; max: number; perStack: number }
  /** 施放終結技或追加攻擊後，對受到攻擊的敵方目標造成 N 次附加傷害 */
  | { kind: 'ultFuaBonus'; hits: number; atk: number }
  /** 每個波次或輪開始時，一個精英級別及以上的敵方目標獲得【記憶印記】 */
  | { kind: 'eliteMarkEcho'; ratio: number };

export interface MocSpec {
  /** Clauses of the text that have no model or rest on an inferred reading (support note). */
  unmodelled: string[];
  gauge?: GaugeSpec;
  volley?: VolleySpec;
  triggers: TriggerSpec[];
  extras: ExtraSpec[];
}

interface MocEntry {
  /** Verified phrases: each must appear in the crawled row and in the effect text. */
  phrases: string[];
  /** How many leading parameters of the row the rule reads. */
  params: number;
  build: (p: number[]) => MocSpec;
  /** Parameters as printed by the season's own text, used when no stage row is selected. */
  textDefaults?: number[];
}

const isRatio = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1;

/** The damage tail of a row at `at`: normal / elite / boss ratios, when the three values are usable. */
function rank(normal: number | undefined, elite: number | undefined, boss: number | undefined): VolleyDamage | undefined {
  return isRatio(normal) && isRatio(elite) && isRatio(boss) ? { kind: 'rank', normal, elite, boss } : undefined;
}

/** A row's damage tail at `at`. */
const tail = (p: number[], at: number): VolleyDamage | undefined => rank(p[at], p[at + 1], p[at + 2]);

function flat(value: number | undefined): VolleyDamage | undefined {
  return isRatio(value) ? { kind: 'flat', ratio: value } : undefined;
}

const CYCLE_PUNCHLINES = '每个波次或轮开始时';
const ALL_ENEMIES = '每个轮开始时，【记忆紊流】对敌方全体目标造成';
const RANDOM_SEGMENTS = { target: 'random', base: 0, perGauge: 1 } as const;

const SPECS: Record<number, MocEntry> = {
  // 1038 往生蓮華
  3030151: { phrases: ['弱点被击破时，为【记忆紊流】增加'], params: 6, textDefaults: [1, 1, 15],
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2] }, triggers: [{ on: 'break', add: p[0], eliteBonus: p[1] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1037 漆黑殘響
  3030150: { phrases: ['造成的普攻伤害提高', '普攻后为【记忆紊流】增加'], params: 6, textDefaults: [0.5, 1, 15],
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2] }, triggers: [{ on: 'basic', add: p[1] }], extras: [{ kind: 'dmgBoost', kinds: ['basic'], value: p[0] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1036 物競天擇
  3030149: { phrases: ['施放终结技时获得', '使阿哈立即获得1个固定计入'], params: 2, textDefaults: [5, 20],
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'ultPunchlines', value: p[0] }, { kind: 'ahaCycleTurn', value: p[1] }] }) },
  // 1035 來生泅渡
  3030148: { phrases: ['第一位角色获得欢愉技【极乐漩涡】', '使阿哈立即获得1个固定计入'], params: 2, textDefaults: [1, 20],
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'stageElation', scaling: p[0] }, { kind: 'ahaCycleTurn', value: p[1] }] }) },
  // 1034 掃除風暴
  3030147: { phrases: ['随机使1名我方「巡猎」或「智识」命途目标立即行动'], params: 2, textDefaults: [0.8, 1],
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'sweep', value: p[0], turns: p[1] }] }) },
  // 1033 學院怪談
  3030146: { phrases: ['终结技或追加攻击后为【记忆紊流】增加'], params: 6, textDefaults: [0.5, 1, 15],
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2] }, triggers: [{ on: 'ultFua', add: p[1] }], extras: [{ kind: 'dmgBoost', kinds: ['ult', 'fua'], value: p[0] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1032 值日行動
  3030145: { phrases: ['施放终结技时造成的暴击伤害提高', '施放终结技后为【记忆紊流】增加'], params: 6,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[5] }, triggers: [{ on: 'ult', add: p[1] }], extras: [{ kind: 'ultCrit', value: p[0] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 2) } }) },
  // 1031 演劇終焉
  3030144: { phrases: ['施放攻击后获得', '笑点，并为【记忆紊流】增加对应点数的充能'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'charge', cap: p[1] }, triggers: [{ on: 'attack', add: p[0], punchlines: p[0] }], extras: [], volley: { target: 'all', base: 1, perGauge: 0, damage: tail(p, 2), byGauge: true } }) },
  // 1030 網路謎蹤
  3030143: { phrases: [CYCLE_PUNCHLINES, '每次获得笑点时，为【记忆紊流】增加对应点数的充能'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'charge', cap: p[1] }, triggers: [{ on: 'punchline' }], extras: [{ kind: 'cyclePunchlines', value: p[0] }], volley: { target: 'one', base: 1, perGauge: 0, damage: tail(p, 2), byGauge: true } }) },
  // 1029 堤潰蟻穴
  3030142: { phrases: ['施放战技或消耗战技点时，为【记忆紊流】增加', '为我方恢复'], params: 6,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2] }, triggers: [{ on: 'skillOrSp', add: p[1] }], extras: [{ kind: 'waveSp', value: p[0] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1028 猴子把戲
  3030141: { phrases: ['攻击持有对应属性弱点的精英或首领敌人后，为【记忆紊流】增加', '击破精英或首领敌人弱点时额外增加'], params: 6,
    build: (p) => ({ unmodelled: ['「對應屬性弱點」以攻擊者自身的屬性判定（未取每次傷害的屬性）'], gauge: { unit: 'segments', cap: p[2] }, triggers: [{ on: 'eliteWeakHit', add: p[0] }, { on: 'break', add: 0, eliteBonus: p[1] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1027 範疇錯誤
  3030140: { phrases: ['自身与召唤物造成的伤害提高', '我方每拥有1个召唤物则额外造成1次伤害', ALL_ENEMIES], params: 5,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'dmgBoost', kinds: 'attacks', value: p[0], summonOwners: true }], volley: { target: 'all', base: 1, perGauge: 0, perSummon: { each: 1, max: p[4] }, damage: tail(p, 1) } }) },
  // 1026 創世之柱
  3030139: { phrases: ['施放战技进行攻击或忆灵进行攻击后，为【记忆紊流】增加'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[1] }, triggers: [{ on: 'skillOrMemo', add: p[0] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 2) } }) },
  // 1024 赤月吞狼
  3030137: { phrases: ['施放终结技后，自身与忆灵会获得【记忆印记】', '并在攻击后为【记忆紊流】增加'], params: 7,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[3] }, triggers: [{ on: 'markedAttack', add: p[2] }], extras: [{ kind: 'firstUltMark', turns: p[0], dmg: p[1] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 4) } }) },
  // 1023 彼岸之息
  3030136: { phrases: ['添加1个未拥有的随机属性弱点', '若目标持有3个以上的弱点', ALL_ENEMIES], params: 5,
    build: (p) => ({ unmodelled: ['我方全體戰技等級 +3、憶靈技等級 +2'], triggers: [], extras: [{ kind: 'implantWeakness' }], volley: { target: 'all', base: 1, perGauge: 0, weakAbove: 3, damage: tail(p, 2) } }) },
  // 1022 出故鄉記
  3030135: { phrases: ['生命上限提高', '每次消耗生命值时恢复等同于生命上限'], params: 9,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2] }, triggers: [], extras: [{ kind: 'allyHp', hp: p[6], attackedHeal: p[0], attackedAdd: p[1], consumeHeal: p[7], consumeAdd: p[8] }], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1021 創世紛爭
  3030134: { phrases: ['为我方全体角色恢复', '并使场上所有忆灵下一次行动后可立即再次行动'], params: 1,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'cycleEnergy', ratio: p[0], memoRerun: true }] }) },
  // 1019 與夢共舞
  3030132: { phrases: ['弱点被击破时，为【记忆紊流】增加', '且不清除攻击段数'], params: 6,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[2], keep: true }, triggers: [{ on: 'break', add: p[0], eliteBonus: p[1] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: tail(p, 3) } }) },
  // 1018 鱗淵潮動 (the damage tail is not the row's last three values: 0.3 / 0.05 / 0.03 sit at 5, 6 and 8)
  3030131: { phrases: ['弱点被击破时使其行动延后', '敌人拥有虚韧性'], params: 9,
    build: (p) => ({ unmodelled: ['敵人的虛韌性', '每段傷害比例取參數第 6／7／9 個值（位置為推定）'], gauge: { unit: 'segments', cap: p[4] }, triggers: [{ on: 'break', add: p[0], eliteBonus: p[7] }], extras: [{ kind: 'breakDelay', value: p[1] }], volley: { ...RANDOM_SEGMENTS, damage: rank(p[5], p[6], p[8]) } }) },
  // 1017 長眠不醒
  3030130: { phrases: ['为我方全体附上1层【记忆印记】', '对敌方全体造成1次基于各自生命上限'], params: 4,
    build: (p) => ({ unmodelled: ['疊滿時對敵方全體造成的傷害（文本未給出比例）'], triggers: [], extras: [{ kind: 'allyMark', max: p[0], dmg: p[1], damageUnmodelled: true }] }) },
  // 1016 曲盡夢散
  3030129: { phrases: ['施放追加攻击或战技进行攻击后，为【记忆紊流】增加'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[0] }, triggers: [{ on: 'fuaOrSkill', add: p[2] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: flat(p[1]) } }) },
  // 1014 夢中之夢
  3030127: { phrases: ['为我方全体附上1层【记忆印记】', '立即为我方全体恢复'], params: 3,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'allyMark', max: p[0], dmg: p[1], energy: p[2] }] }) },
  // 1013 白夜夢國記
  3030126: { phrases: ['使敌方全体陷入1层【记忆印记】'], params: 4,
    build: (p) => ({ unmodelled: ['疊滿時對敵方全體造成的傷害（文本未給出比例）'], triggers: [], extras: [{ kind: 'enemyMark', max: p[0], vuln: p[1] }] }) },
  // 1011 難捨夢鄉
  3030124: { phrases: ['每消耗1点战技点，为【记忆紊流】增加'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[3] }, triggers: [{ on: 'spendSp', add: p[2] }], extras: [{ kind: 'dmgBoost', kinds: ['basic', 'skill'], value: p[0] }], volley: { ...RANDOM_SEGMENTS, damage: flat(p[1]) } }) },
  // 1010 重燃之光
  3030123: { phrases: ['对敌方全体随机施加', '并使1名我方「巡猎」或「毁灭」命途目标立即行动'], params: 5,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'cycleDebuffs', count: p[0], value: p[1], maxStacks: p[2], turns: p[3], fuaVuln: p[4] }, { kind: 'pathTurn', paths: ['Hunt', 'Destruction'] }] }) },
  // 1009 藏於深空之秘
  3030121: { phrases: ['击破敌方目标弱点或攻击处于弱点击破状态的敌方目标后，为【记忆紊流】增加'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[0] }, triggers: [{ on: 'breakOrBrokenHit', add: p[2] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: flat(p[1]) } }) },
  // 1008 飲月之亂
  3030118: { phrases: ['施放终结技时，获得【记忆印记】'], params: 3,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'ultMarkEnergy', perUlt: p[0], max: p[1], perStack: p[2] }] }) },
  // 1007 萬載盟誓
  3030119: { phrases: ['施放战技或终结技进行攻击后，为【记忆紊流】增加'], params: 5,
    build: (p) => ({ unmodelled: [], gauge: { unit: 'segments', cap: p[0] }, triggers: [{ on: 'skillUlt', add: p[2] }], extras: [], volley: { ...RANDOM_SEGMENTS, damage: flat(p[1]) } }) },
  // 1006 鎮伏玄根
  3030120: { phrases: ['对受到攻击的敌方目标造成', '次等同于角色攻击力'], params: 2,
    build: (p) => ({ unmodelled: [], triggers: [], extras: [{ kind: 'ultFuaBonus', hits: p[0], atk: p[1] }] }) },
  // 1005 建木降臨
  3030117: { phrases: ['持有【记忆印记】的目标受到伤害时，其他敌方目标受到等同于原伤害'], params: 1,
    build: (p) => ({ unmodelled: ['波及傷害以環境真實傷害結算（文本未說明傷害類型）'], triggers: [], extras: [{ kind: 'eliteMarkEcho', ratio: p[0] }] }) },
};

interface ResolvedMoc {
  spec: MocSpec;
  /** False when the parameters came from the season's text because no stage row is selected. */
  fromRow: boolean;
}

/**
 * The Memory of Chaos rule an effect describes, with its parameters. With a stage selected, only
 * that stage's row is consulted; without one, a rule whose numbers are all printed by its own
 * text still runs off those. Anything else returns undefined.
 */
export function resolveMoc(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ResolvedMoc | undefined {
  const text = plainDesc(effect.desc);
  const buff: EndgameBuff | undefined = mocTurbulenceBuff(ctx);
  const candidates: [MocEntry, boolean][] = [];
  if (buff && SPECS[buff.id]) candidates.push([SPECS[buff.id], true]);
  if (!buff) for (const entry of Object.values(SPECS)) if (entry.textDefaults) candidates.push([entry, false]);
  for (const [entry, fromRow] of candidates) {
    // The row must still say what the rule was written against; the effect text must say it too.
    if (fromRow && !entry.phrases.every((phrase) => plainDesc(buff?.desc ?? '').includes(phrase))) continue;
    if (!entry.phrases.every((phrase) => text.includes(phrase))) continue;
    const params = fromRow ? buff?.params : entry.textDefaults;
    if (!params || (fromRow && (params.length < entry.params || !params.every((value) => typeof value === 'number' && Number.isFinite(value))))) return undefined;
    const spec = entry.build(params);
    if (ctx?.turbulenceDamage === 'none' && spec.volley) spec.volley = { ...spec.volley, damage: undefined };
    return { spec, fromRow };
  }
  return undefined;
}

/** The first Memory of Chaos rule the effects describe (what `buildMocModule` would run). */
export function resolveMocSpec(effects: readonly ScenarioEffectEntry[], ctx?: ScenarioContext): MocSpec | undefined {
  return effects.map((effect) => resolveMoc(effect, ctx)).find((resolved) => resolved !== undefined)?.spec;
}

/** True when the effect text is one of the table's Memory of Chaos rules. */
export function isMocEffect(effect: ScenarioEffectEntry): boolean {
  const text = plainDesc(effect.desc);
  return Object.values(SPECS).some((entry) => entry.phrases.every((phrase) => text.includes(phrase)));
}

/** The turbulence of the season in a shape tests and the UI read: what feeds it, its cap and its per-hit damage. */
export interface TurbulenceRule {
  trigger: string;
  cap: number;
  keep: boolean;
  damage?: { normal: number; elite: number; boss: number };
}

export function turbulenceRule(effect: ScenarioEffectEntry, ctx?: ScenarioContext): TurbulenceRule | undefined {
  const spec = resolveMoc(effect, ctx)?.spec;
  if (!spec?.gauge) return undefined;
  const damage = spec.volley?.damage;
  return {
    trigger: spec.triggers.map((trigger) => trigger.on).join('+'),
    cap: spec.gauge.cap,
    keep: spec.gauge.keep === true,
    damage: damage?.kind === 'rank' ? { normal: damage.normal, elite: damage.elite, boss: damage.boss } : undefined,
  };
}

/** Segments a trigger adds; the elite bonus of a `break` trigger. */
const addOf = (trigger: TriggerSpec): number => ('add' in trigger ? trigger.add : 0);
const bonusOf = (trigger: TriggerSpec): number => ('eliteBonus' in trigger ? trigger.eliteBonus : 0);

const TRIGGER_TEXT: Record<TriggerSpec['on'], string> = {
  basic: '我方角色施放普攻後 +{n} 段',
  ultFua: '我方角色施放終結技或追加攻擊後 +{n} 段',
  ult: '我方目標施放終結技後【記憶紊流】+{n} 段',
  break: '敵方弱點被擊破時【記憶紊流】+{n} 段，精英及以上額外 +{m} 段',
  attack: '我方目標施放攻擊後獲得 {n} 個笑點，並為【記憶紊流】+{n} 點充能',
  punchline: '每次獲得笑點時，為【記憶紊流】增加對應點數的充能',
  skillOrSp: '我方目標施放戰技或消耗戰技點時【記憶紊流】+{n} 段（同一個戰技的施放與消耗只計 1 次）',
  eliteWeakHit: '我方攻擊持有對應屬性弱點的精英或首領敵人後【記憶紊流】+{n} 段',
  skillOrMemo: '我方角色施放戰技或憶靈攻擊後【記憶紊流】+{n} 段',
  markedAttack: '持有【記憶印記】的目標攻擊後【記憶紊流】+{n} 段',
  fuaOrSkill: '我方目標施放追加攻擊或戰技攻擊後【記憶紊流】+{n} 段',
  spendSp: '每消耗 1 點戰技點【記憶紊流】+{n} 段',
  breakOrBrokenHit: '擊破敵方弱點、或攻擊已擊破的敵人後【記憶紊流】+{n} 段',
  skillUlt: '我方目標施放戰技或終結技攻擊後【記憶紊流】+{n} 段',
};

/** The verified clause of a trigger with its numbers filled in. */
function triggerText(trigger: TriggerSpec): string {
  return TRIGGER_TEXT[trigger.on].replace('{n}', String(addOf(trigger))).replace('{m}', String(bonusOf(trigger)));
}

const KIND_LABEL: Record<string, string> = { basic: '普攻', skill: '戰技', ult: '終結技', fua: '追加攻擊' };

const PATH_LABEL: Record<string, string> = { Hunt: '巡獵', Erudition: '智識', Destruction: '毀滅' };

function extraText(extra: ExtraSpec): string {
  switch (extra.kind) {
    case 'dmgBoost': {
      const who = extra.summonOwners ? '擁有召喚物的角色與其召喚物' : '全體';
      const what = extra.kinds === 'attacks' ? '造成的傷害' : `${extra.kinds.map((kind) => KIND_LABEL[kind] ?? kind).join('與')}傷害`;
      return `我方${who}${what} +${pct(extra.value)}`;
    }
    case 'ultCrit': return `我方終結技的暴擊傷害 +${pct(extra.value)}`;
    case 'ultPunchlines': return `我方目標施放終結技時獲得 ${extra.value} 個笑點`;
    case 'ahaCycleTurn': return `每輪開始使阿哈立即獲得 1 個固定計入 ${extra.value} 笑點的額外回合（不消耗笑點）`;
    case 'sweep': return `每輪開始隨機 1 名巡獵／智識命途我方目標立即行動，該回合傷害 +${pct(extra.value)}`;
    case 'stageElation': return `編隊第一位角色獲得歡愉技【極樂漩渦】，對敵方全體造成 ${pct(extra.scaling)} 的歡愉傷害，並為隊伍加上阿哈行動條`;
    case 'waveSp': return `每個波次開始時恢復 ${extra.value} 個戰技點`;
    case 'cyclePunchlines': return `每個波次或輪開始時獲得 ${extra.value} 個笑點`;
    case 'firstUltMark': return `編隊第一位角色施放終結技後，自身與憶靈獲得【記憶印記】（${extra.turns} 回合，造成的傷害 +${pct(extra.dmg)}）`;
    case 'implantWeakness': return '我方施放戰技或憶靈技後，為隨機 1 名受擊目標添加 1 個未擁有的隨機屬性弱點';
    case 'allyHp': return `我方全體生命上限 +${pct(extra.hp)}；受到攻擊時回復生命上限的 ${pct(extra.attackedHeal)} 並 +${extra.attackedAdd} 段，消耗生命值時回復 ${pct(extra.consumeHeal)} 並 +${extra.consumeAdd} 段（每次攻擊各只觸發 1 次）`;
    case 'cycleEnergy': return `每輪開始為我方全體角色恢復 ${pct(extra.ratio)} 能量（可超出上限）${extra.memoRerun ? '，場上憶靈下一次行動後可立即再次行動' : ''}`;
    case 'breakDelay': return `弱點被擊破的敵人額外行動延後 ${pct(extra.value)}`;
    case 'allyMark': return `我方每次攻擊後為我方全體附上 1 層【記憶印記】（最多 ${extra.max} 層，每層造成的傷害 +${pct(extra.dmg)}），波次或輪開始時清除${extra.energy !== undefined ? `；疊滿時為我方全體恢復 ${pct(extra.energy)} 能量（可超出上限）並清空層數` : ''}`;
    case 'enemyMark': return `我方每次攻擊後使敵方全體陷入 1 層【記憶印記】（最多 ${extra.max} 層，每層受到的傷害 +${pct(extra.vuln)}），進場時複製場上的層數，波次或輪開始時清除`;
    case 'cycleDebuffs': return `每個波次或輪開始時對敵方隨機施加 ${extra.count} 次負面效果（攻擊力／防禦力／速度／效果抵抗 −${pct(extra.value)}、受到追加攻擊傷害 +${pct(extra.fuaVuln)}，各最多 ${extra.maxStacks} 層、持續 ${extra.turns} 回合）`;
    case 'pathTurn': return `並使 1 名${extra.paths.map((path) => PATH_LABEL[path] ?? path).join('／')}命途我方目標立即行動`;
    case 'ultMarkEnergy': return `我方目標施放終結技時獲得 ${extra.perUlt} 層【記憶印記】（最多 ${extra.max} 層）；每輪開始為我方全體恢復每層 ${extra.perStack} 點能量（可超出上限）`;
    case 'ultFuaBonus': return `我方施放終結技或追加攻擊後，對受到攻擊的敵方目標造成 ${extra.hits} 次等同於角色攻擊力 ${pct(extra.atk)} 的附加傷害`;
    case 'eliteMarkEcho': return `每個波次或輪開始時隨機 1 名精英及以上敵人獲得【記憶印記】；其受到傷害時，其他敵人受到原傷害 ${pct(extra.ratio)} 的傷害`;
  }
}

function volleyText(volley: VolleySpec, gauge?: GaugeSpec): string[] {
  const target = volley.target === 'random' ? '隨機敵方目標' : volley.target === 'all' ? '敵方全體目標' : '隨機 1 名敵方目標';
  let hits: string;
  if (volley.perGauge > 0) hits = `每${gauge?.unit === 'charge' ? '點充能' : '段'}攻擊對${target}造成 1 次真實傷害`;
  else if (volley.target === 'all' && volley.perSummon) hits = `對${target}造成 1 次真實傷害，我方每擁有 1 個召喚物額外 +1 次（最多計入 ${volley.perSummon.max} 個）`;
  else hits = `對${target}造成 ${volley.base} 次真實傷害`;
  if (volley.weakAbove !== undefined) hits += `，目標持有 ${volley.weakAbove} 個以上弱點時每多 1 個弱點額外 +1 次`;
  const out = [`每輪開始${hits}`];
  const damage = volley.damage;
  if (damage) {
    const per = damage.kind === 'rank' ? `目標生命上限的 ${pct(damage.normal)}（普通）／${pct(damage.elite)}（精英）／${pct(damage.boss)}（首領）` : `目標生命上限的 ${pct(damage.ratio)}`;
    out.push(`每次傷害 = ${per}${volley.byGauge ? ' × 充能點數' : ''}（比例映射${volley.byGauge ? '與「根據充能點數」的讀法' : ''}為推定）`);
  }
  return out;
}

/** How much of a Memory of Chaos effect is modelled; undefined when the text is not one of its rules. */
export function mocEffectSupport(effect: ScenarioEffectEntry, ctx?: ScenarioContext): ScenarioEffectSupportInfo | undefined {
  const spec = resolveMoc(effect, ctx)?.spec;
  if (!spec) {
    if (!isMocEffect(effect)) return undefined;
    return { status: 'partial', label: '部分建模', note: '需要選擇具體混沌回憶關卡：此規則的參數來自關卡設定列，未選關卡時不會執行。' };
  }
  const done: string[] = [];
  const missing: string[] = [...spec.unmodelled];
  if (spec.volley) done.push(...volleyText(spec.volley, spec.gauge));
  done.push(...spec.triggers.map(triggerText));
  done.push(...spec.extras.map(extraText));
  if (spec.volley && !spec.volley.damage) missing.push('每段傷害比例未啟用（需要選擇具體混沌回憶關卡，或已以 turbulenceDamage: none 關閉）');
  const full = missing.length === 0;
  return { status: full ? 'full' : 'partial', label: full ? '已建模' : '部分建模', note: `已建模：${done.join('；')}。${missing.length ? `尚未建模或推定：${missing.join('；')}。` : ''}` };
}

/** Modelled rule kinds of an effect (for the support report). */
export function mocRuleKinds(effect: ScenarioEffectEntry, ctx?: ScenarioContext): string[] {
  const spec = resolveMoc(effect, ctx)?.spec;
  if (!spec) return [];
  const kinds = new Set<string>();
  if (spec.gauge) kinds.add('turbulence');
  for (const extra of spec.extras) kinds.add(extra.kind);
  return [...kinds];
}

const MARK_STATUS = 'scenario:mocMark';
const SEAL_STATUS = 'scenario:mocSeal';
const ENEMY_SEAL_STATUS = 'scenario:mocEnemySeal';
const ECHO_STATUS = 'scenario:mocEcho';
const AHA_KIT_ID = 'aha-instant';

const SEAL_NAME = '記憶印記';

/** 重燃之光: the five debuffs, each its own stackable status. */
function cycleDebuffs(extra: Extract<ExtraSpec, { kind: 'cycleDebuffs' }>): StatusSpec[] {
  const base = { kind: 'debuff' as const, maxStacks: extra.maxStacks, turns: extra.turns };
  return [
    { ...base, id: 'scenario:mocDebuff:atk', name: '攻擊力降低', stats: { ATK_P: -extra.value } },
    { ...base, id: 'scenario:mocDebuff:def', name: '防禦力降低', stats: { DEF_P: -extra.value } },
    { ...base, id: 'scenario:mocDebuff:spd', name: '速度降低', stats: { SPD_P: -extra.value } },
    { ...base, id: 'scenario:mocDebuff:res', name: '效果抵抗降低', stats: { EFFECT_RES: -extra.value } },
    { ...base, id: 'scenario:mocDebuff:fua', name: '受到追加攻擊傷害提高', stats: { FUA_VULN: extra.fuaVuln } },
  ];
}

export interface MocState {
  /** Segments or charge points the gauge currently holds, and its cap (0 when the season has none). */
  gauge: number;
  cap: number;
  unit: 'segments' | 'charge';
  /** Shape of the cycle volley; `none` when the season has no 記憶紊流 volley. */
  volley: 'none' | 'random' | 'all' | 'one';
  volleys: number;
  ahaTurns: number;
  sweeps: number;
  /** 飲月之亂 (1008): team-wide 【記憶印記】 stacks and their cap. */
  seals: number;
  sealMax: number;
  /** 長眠不醒 / 夢中之夢 (1017 / 1014): 【記憶印記】 stacks on every ally, and their cap. */
  marks: number;
  markMax: number;
  /** 白夜夢國記 (1013): highest 【記憶印記】 count among the enemies, and its cap. */
  enemyMarks: number;
  enemyMarkMax: number;
  /** 建木降臨 (1005): the marked enemy, or -1. */
  echo: number;
  /** 創世紛爭 (1021): memosprites that act again after their next action. */
  rerun: number[];
  /** 堤潰蟻穴 (1029): turn in which each unit last cast a Skill / spent a Skill Point. */
  skillTurn: Record<number, number>;
  spTurn: Record<number, number>;
  /** 出故鄉記 (1022): turn in which HP consumption last fired. */
  consumeTurn: number;
}

export const MOC_MODULE_ID = 'scenario:moc';

function addGauge(ctx: Ctx, state: MocState, gauge: GaugeSpec, amount: number, why: string): void {
  if (amount <= 0) return;
  const before = state.gauge;
  state.gauge = Math.min(gauge.cap, state.gauge + amount);
  if (state.gauge !== before) ctx.note(`【記憶紊流】+${state.gauge - before} ${gauge.unit === 'segments' ? '段' : '點'}（${why}）→ ${state.gauge}/${gauge.cap}`);
}

/** True while a living ally can cast an Elation Skill (the Aha extra turn has an actor). */
function teamHasElation(ctx: Ctx): boolean {
  for (let i = 0; i < ctx.count(); i++) {
    if (ctx.def(i).side === 'ally' && ctx.alive(i) && ctx.def(i).kit.elationSkill) return true;
  }
  return false;
}

/** Allied summons on the field (not action-bar markers, not memosprites). */
function allySummons(ctx: Ctx): number[] {
  const out: number[] = [];
  for (let i = 0; i < ctx.count(); i++) {
    const def = ctx.def(i);
    if (def.side === 'ally' && def.summon && !def.countdown && ctx.alive(i)) out.push(i);
  }
  return out;
}

function weaknessesOf(ctx: Ctx, target: number): number {
  return (ctx.def(target).enemy?.weaknesses.length ?? 0) + ctx.unit(target).extraWeaknesses.length;
}

function pick<T>(ctx: Ctx, list: readonly T[]): T | undefined {
  return list.length ? list[Math.min(list.length - 1, Math.floor(ctx.random() * list.length))] : undefined;
}

function randomAllyOfPath(ctx: Ctx, paths: readonly string[]): number | undefined {
  const pool: number[] = [];
  for (let i = 0; i < ctx.count(); i++) {
    if (!isAllyCharacter(ctx, i) || !ctx.alive(i)) continue;
    const path = getCharacter(ctx.def(i).key.split(':')[0])?.path;
    if (path && paths.includes(path)) pool.push(i);
  }
  return pick(ctx, pool);
}

/** Energy restored past the cap ("該效果恢復的能量可以超出目標的能量上限"). */
function restoreOvercap(ctx: Ctx, unit: number, amount: number, reason: string): void {
  if (!hasEnergyGauge(ctx.def(unit)) || !ctx.alive(unit)) return;
  ctx.unit(unit).energy += amount;
  ctx.touch(unit);
  ctx.emit({ type: 'energy', unit, amount, attempted: amount, reason });
}

/** HP restored by the stage itself: a fixed amount, not a heal (no Outgoing Healing Boost). */
function restoreHp(ctx: Ctx, unit: number, amount: number): number {
  const unitState = ctx.unit(unit);
  const before = unitState.hp;
  unitState.hp = Math.min(unitState.maxHp, unitState.hp + amount);
  const gained = unitState.hp - before;
  if (gained > 0) ctx.emit({ type: 'heal', source: unit, target: unit, amount: gained });
  return gained;
}

/** Re-stack a display status to exactly `stacks`. */
function setStacks(ctx: Ctx, unit: number, spec: StatusSpec, stacks: number): void {
  ctx.removeStatus(unit, spec.id);
  for (let k = 0; k < stacks; k++) ctx.apply(unit, spec, -1);
}

function livingAllies(ctx: Ctx): number[] {
  const out: number[] = [];
  for (let i = 0; i < ctx.count(); i++) if (isAllyCharacter(ctx, i) && ctx.alive(i)) out.push(i);
  return out;
}

function livingEnemies(ctx: Ctx): number[] {
  return ctx.enemiesOf(0);
}

/** One hit of the volley on `target`; returns the HP removed. */
function volleyHit(ctx: Ctx, target: number, damage: VolleyDamage | undefined, mult: number): number {
  if (!damage) return 0;
  const danger = ctx.def(target).enemy?.rank;
  const share = damage.kind === 'rank' ? (danger === 'boss' ? damage.boss : danger === 'elite' ? damage.elite : damage.normal) : damage.ratio;
  return ctx.environmentHit(target, share * ctx.unit(target).maxHp * mult, { name: '記憶紊流' });
}

/** The 記憶紊流 volley of one cycle. A gauge that is not kept is spent. */
function fireVolley(ctx: Ctx, state: MocState, spec: MocSpec, cycle: number): void {
  const volley = spec.volley;
  if (!volley) return;
  const enemies = livingEnemies(ctx);
  if (enemies.length === 0) return;
  const mult = volley.byGauge ? state.gauge : 1;
  const summons = volley.perSummon ? Math.min(volley.perSummon.max, allySummons(ctx).length) * volley.perSummon.each : 0;
  let total = 0;
  let hits = 0;
  const strike = (target: number): void => {
    total += volleyHit(ctx, target, volley.damage, mult);
    hits += 1;
  };
  if (volley.target === 'random') {
    for (let k = 0; k < state.gauge; k++) {
      const target = randomEnemy(ctx, 0);
      if (target < 0) break;
      strike(target);
    }
  } else if (volley.target === 'one') {
    const target = randomEnemy(ctx, 0);
    if (target >= 0) strike(target);
  } else {
    for (const target of enemies) {
      const extra = summons + (volley.weakAbove !== undefined ? Math.max(0, weaknessesOf(ctx, target) - volley.weakAbove) : 0);
      for (let k = 0; k < volley.base + volley.perGauge * state.gauge + extra; k++) {
        if (!ctx.alive(target)) break;
        strike(target);
      }
    }
  }
  ctx.note(`【記憶紊流】第 ${cycle} 輪：${hits} 次攻擊${volley.damage ? `，真實傷害合計 ${Math.round(total)}` : '（傷害比例未啟用，未計入）'}`);
  state.volleys += 1;
  if (spec.gauge && !spec.gauge.keep) state.gauge = 0;
}

/**
 * 來生泅渡: the stage's Elation Skill goes to the first character, and with an Elation Skill in the
 * party the team gets the 阿哈 action bar it otherwise only has with an Elation character.
 */
export function mocStageSetup(defs: UnitDef[], spec: MocSpec): void {
  const stage = spec.extras.find((extra) => extra.kind === 'stageElation');
  if (!stage || stage.kind !== 'stageElation') return;
  const first = defs.find((def) => def.side === 'ally' && !def.summon && !def.memosprite && !def.countdown);
  if (!first) return;
  if (!first.kit.elationSkill) {
    first.kit = {
      ...first.kit,
      elationSkill: (ctx, self, punchlines) => {
        const targets = ctx.enemiesOf(self);
        if (targets.length) ctx.attack(self, targets, { element: ctx.def(self).element, kind: 'elation', elationScaling: stage.scaling, punchlines, name: '極樂漩渦' }, 'elation', '極樂漩渦');
        return { id: 'blissVortex', name: '極樂漩渦', targets };
      },
    };
  }
  if (!defs.some((def) => def.kit.id === AHA_KIT_ID)) defs.push(ahaCountdownDef(105, defs.some((def) => def.kit.id === 'char:1511')));
}

export function buildMocModule(effects: readonly ScenarioEffectEntry[], ctx?: ScenarioContext): Module | undefined {
  const spec = resolveMocSpec(effects, ctx);
  if (!spec) return undefined;
  const { gauge, volley } = spec;
  const one = <K extends ExtraSpec['kind']>(kind: K): Extract<ExtraSpec, { kind: K }> | undefined => spec.extras.find((extra): extra is Extract<ExtraSpec, { kind: K }> => extra.kind === kind);
  const dmgBoosts = spec.extras.filter((extra): extra is Extract<ExtraSpec, { kind: 'dmgBoost' }> => extra.kind === 'dmgBoost');
  const sweep = one('sweep');
  const ahaCycleTurn = one('ahaCycleTurn');
  const firstUltMark = one('firstUltMark');
  const allyHp = one('allyHp');
  const allyMark = one('allyMark');
  const enemyMark = one('enemyMark');
  const ultMarkEnergy = one('ultMarkEnergy');
  const eliteMarkEcho = one('eliteMarkEcho');
  const cycleDebuff = one('cycleDebuffs');
  const debuffs = cycleDebuff ? cycleDebuffs(cycleDebuff) : [];
  const allySealSpec = allyMark ? { id: SEAL_STATUS, name: SEAL_NAME, kind: 'buff' as const, maxStacks: allyMark.max, stats: { DMG_P: allyMark.dmg } } : undefined;
  const enemySealSpec = enemyMark ? { id: ENEMY_SEAL_STATUS, name: SEAL_NAME, kind: 'debuff' as const, maxStacks: enemyMark.max, stats: { VULN: enemyMark.vuln } } : undefined;

  const add = (ctx: Ctx, state: MocState, trigger: TriggerSpec, bonus = 0): void => {
    if (gauge) addGauge(ctx, state, gauge, addOf(trigger) + bonus, triggerText(trigger).replace('【記憶紊流】', ''));
  };

  /** 施放戰技 or 消耗戰技點 (1029): a Skill that is cast and spends a point in the same turn counts once. */
  const skillOrSp = (ctx: Ctx, state: MocState, amount: number, unit: number, spent: boolean): void => {
    if (!gauge || unit < 0) return;
    const turn = ctx.st.turnSeq;
    const own = spent ? state.spTurn : state.skillTurn;
    const other = spent ? state.skillTurn : state.spTurn;
    if (other[unit] === turn) return;
    own[unit] = turn;
    addGauge(ctx, state, gauge, amount, spent ? '消耗戰技點' : '施放戰技');
  };

  /** The clause of an ally attack: segment triggers and the attack-keyed extras. */
  const allyAttack = (ctx: Ctx, state: MocState, event: { unit: number; kind: DamageKind; targets: number[] }): void => {
    const attacker = ctx.def(event.unit);
    const character = isAllyCharacter(ctx, event.unit);
    const memo = attacker.memosprite === true;
    const targets = event.targets.filter((target) => ctx.alive(target) && ctx.def(target).side === 'enemy');
    for (const trigger of spec.triggers) {
      switch (trigger.on) {
        case 'attack':
          add(ctx, state, trigger);
          ctx.addPunchlines(trigger.punchlines, event.unit);
          break;
        case 'skillOrMemo': if ((character && event.kind === 'skill') || memo) add(ctx, state, trigger); break;
        case 'markedAttack': if (ctx.status(event.unit, MARK_STATUS)) add(ctx, state, trigger); break;
        case 'fuaOrSkill': if (event.kind === 'fua' || event.kind === 'skill') add(ctx, state, trigger); break;
        case 'breakOrBrokenHit': if (targets.some((target) => ctx.unit(target).broken)) add(ctx, state, trigger); break;
        case 'eliteWeakHit': if (targets.some((target) => isEliteOrAbove(ctx, target) && hasWeakness(ctx, target, attacker.element))) add(ctx, state, trigger); break;
        case 'skillUlt': if (event.kind === 'skill' || event.kind === 'ult') add(ctx, state, trigger); break;
        default:
      }
    }
    for (const extra of spec.extras) {
      if (extra.kind === 'implantWeakness' && ((character && event.kind === 'skill') || memo)) {
        const target = pick(ctx, targets);
        // "隨機" only among the elements the target does not already have a Weakness to.
        const element = target === undefined ? undefined : pick(ctx, ELEMENTS.filter((candidate) => !hasWeakness(ctx, target, candidate)));
        if (target !== undefined && element) {
          ctx.implantWeakness(target, element);
          ctx.note(`【彼岸之息】${ctx.def(target).name} 被添加 ${element} 弱點`);
        }
      }
      if (extra.kind === 'ultFuaBonus' && character && (event.kind === 'ult' || event.kind === 'fua')) {
        for (const target of targets) ctx.hit(event.unit, target, { element: attacker.element, kind: 'additional', scaling: { ATK: extra.atk }, hits: extra.hits, name: '鎮伏玄根' });
      }
      if (extra.kind === 'allyMark' && allySealSpec) {
        state.marks = Math.min(extra.max, state.marks + 1);
        for (const ally of livingAllies(ctx)) setStacks(ctx, ally, allySealSpec, state.marks);
        if (extra.energy !== undefined && state.marks >= extra.max) {
          for (const ally of livingAllies(ctx)) restoreOvercap(ctx, ally, extra.energy * ctx.def(ally).maxEnergy, '夢中之夢');
          // The text does not say the marks are consumed; without it every further attack would fire again.
          state.marks = 0;
          for (const ally of livingAllies(ctx)) ctx.removeStatus(ally, SEAL_STATUS);
        }
      }
      if (extra.kind === 'enemyMark' && enemySealSpec) {
        state.enemyMarks = 0;
        for (const enemy of livingEnemies(ctx)) {
          const stacks = Math.min(extra.max, (ctx.status(enemy, ENEMY_SEAL_STATUS)?.stacks ?? 0) + 1);
          setStacks(ctx, enemy, enemySealSpec, stacks);
          state.enemyMarks = Math.max(state.enemyMarks, stacks);
        }
      }
    }
  };

  return {
    id: MOC_MODULE_ID,
    name: '混沌回憶・記憶紊流',
    createState: (): MocState => ({
      gauge: 0, cap: gauge?.cap ?? 0, unit: gauge?.unit ?? 'segments', volley: volley?.target ?? 'none', volleys: 0, ahaTurns: 0, sweeps: 0,
      seals: 0, sealMax: ultMarkEnergy?.max ?? 0, marks: 0, markMax: allyMark?.max ?? 0, enemyMarks: 0, enemyMarkMax: enemyMark?.max ?? 0,
      echo: -1, rerun: [], skillTurn: {}, spTurn: {}, consumeTurn: -1,
    }),
    stats: (ctx, self): Stats | undefined => {
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return undefined;
      const out: Stats = {};
      for (const extra of dmgBoosts) {
        if (extra.summonOwners && (def.summon || (!def.memosprite && allySummons(ctx).some((unit) => ctx.masterOf(unit) === self)))) out.DMG_P = (out.DMG_P ?? 0) + extra.value;
      }
      if (allyHp) out.HP_P = (out.HP_P ?? 0) + allyHp.hp;
      return Object.keys(out).length ? out : undefined;
    },
    modifyHit: (ctx, self, mods: HitMods, _target: number, hit: HitSpec) => {
      const def = ctx.def(self);
      if (def.side !== 'ally' || def.countdown) return;
      // A summon-owner bonus rides on the stat hook (it depends on who owns a summon), not on the hit.
      for (const extra of dmgBoosts) if (!extra.summonOwners && (extra.kinds === 'attacks' ? isAttack(hit.kind) : extra.kinds.includes(hit.kind))) mods.dmgBoost += extra.value;
      for (const extra of spec.extras) if (extra.kind === 'ultCrit' && hit.kind === 'ult') mods.critDmg += extra.value;
    },
    on: (event, ctx, self) => {
      // Attached to every unit for the hit / stat hooks; the shared effects resolve once, through unit 0.
      if (self !== 0) return;
      const state = modState<MocState>(ctx, self, MOC_MODULE_ID);
      const allies = (): number[] => livingAllies(ctx);
      switch (event.type) {
        case 'afterAttack':
          if (ctx.def(event.unit).side === 'ally' && !ctx.def(event.unit).countdown) allyAttack(ctx, state, event);
          else if (ctx.def(event.unit).side === 'enemy' && allyHp) {
            // "該效果每次攻擊只可觸發1次": one ally per enemy attack.
            const target = event.targets.find((unit) => ctx.alive(unit) && ctx.def(unit).side === 'ally');
            if (target !== undefined) {
              restoreHp(ctx, target, allyHp.attackedHeal * ctx.unit(target).maxHp);
              if (gauge) addGauge(ctx, state, gauge, allyHp.attackedAdd, '受到攻擊');
            }
          }
          break;
        case 'ult': {
          const caster = ctx.def(event.unit);
          if (caster.side !== 'ally' || caster.countdown) break;
          const character = isAllyCharacter(ctx, event.unit);
          for (const trigger of spec.triggers) if ((trigger.on === 'ult' || trigger.on === 'ultFua') && character) add(ctx, state, trigger);
          for (const extra of spec.extras) {
            if (extra.kind === 'ultPunchlines') ctx.addPunchlines(extra.value, event.unit);
            if (extra.kind === 'ultMarkEnergy' && character) {
              state.seals = Math.min(extra.max, state.seals + extra.perUlt);
              for (const ally of allies()) setStacks(ctx, ally, { id: SEAL_STATUS, name: SEAL_NAME, kind: 'buff', maxStacks: extra.max, durationLabel: '持續至戰鬥結束' }, state.seals);
            }
          }
          if (firstUltMark && event.unit === 0) {
            const mark: StatusSpec = { id: MARK_STATUS, name: SEAL_NAME, kind: 'buff', turns: firstUltMark.turns, stats: { DMG_P: firstUltMark.dmg } };
            ctx.apply(0, mark, -1);
            for (const memo of ctx.memospritesOf(0)) ctx.apply(memo, mark, -1);
            ctx.note(`【記憶印記】${ctx.def(0).name} 與其憶靈獲得 ${firstUltMark.turns} 回合，造成的傷害提高 ${pct(firstUltMark.dmg)}`);
          }
          break;
        }
        case 'abilityEnd':
          if (event.kind === 'fua' && isAllyCharacter(ctx, event.unit)) for (const trigger of spec.triggers) if (trigger.on === 'ultFua') add(ctx, state, trigger);
          break;
        case 'afterAction':
          if (!isAllyCharacter(ctx, event.unit)) break;
          for (const trigger of spec.triggers) {
            if (trigger.on === 'basic' && event.kind === 'basic') add(ctx, state, trigger);
            if (trigger.on === 'skillOrSp' && event.kind === 'skill') skillOrSp(ctx, state, addOf(trigger), event.unit, false);
          }
          break;
        case 'sp':
          if (event.delta >= 0 || !gauge) break;
          for (const trigger of spec.triggers) {
            if (trigger.on === 'spendSp') addGauge(ctx, state, gauge, addOf(trigger) * -event.delta, '消耗戰技點');
            if (trigger.on === 'skillOrSp') skillOrSp(ctx, state, addOf(trigger), event.unit ?? -1, true);
          }
          break;
        case 'hpLoss':
          if (!allyHp || !event.consumed || !isAllyCharacter(ctx, event.unit) || state.consumeTurn === ctx.st.turnSeq) break;
          state.consumeTurn = ctx.st.turnSeq;
          restoreHp(ctx, event.unit, allyHp.consumeHeal * ctx.unit(event.unit).maxHp);
          if (gauge) addGauge(ctx, state, gauge, allyHp.consumeAdd, '消耗生命值');
          break;
        case 'punchlineGain':
          for (const trigger of spec.triggers) if (trigger.on === 'punchline' && gauge) addGauge(ctx, state, gauge, event.amount, '獲得笑點');
          break;
        case 'break':
          for (const trigger of spec.triggers) {
            if (trigger.on === 'break' && !event.again) add(ctx, state, trigger, isEliteOrAbove(ctx, event.target) ? bonusOf(trigger) : 0);
            if (trigger.on === 'breakOrBrokenHit') add(ctx, state, trigger);
          }
          for (const extra of spec.extras) if (extra.kind === 'breakDelay') ctx.delay(event.target, extra.value);
          break;
        case 'waveStart':
        case 'cycleStart': {
          const cycle = event.type === 'cycleStart';
          for (const extra of spec.extras) {
            if (extra.kind === 'waveSp' && !cycle) ctx.changeSp(extra.value);
            if (extra.kind === 'cyclePunchlines') ctx.addPunchlines(extra.value, 0);
            if (extra.kind === 'eliteMarkEcho') {
              if (state.echo >= 0) ctx.removeStatus(state.echo, ECHO_STATUS);
              const target = pick(ctx, livingEnemies(ctx).filter((unit) => isEliteOrAbove(ctx, unit)));
              state.echo = target ?? -1;
              if (target !== undefined) {
                ctx.apply(target, { id: ECHO_STATUS, name: SEAL_NAME, kind: 'debuff', durationLabel: '至下個輪開始' }, -1);
                ctx.note(`【建木降臨】${ctx.def(target).name} 獲得【記憶印記】`);
              }
            }
            if (extra.kind === 'cycleDebuffs') {
              const enemies = livingEnemies(ctx);
              for (let k = 0; k < extra.count; k++) {
                const target = pick(ctx, enemies);
                const debuff = pick(ctx, debuffs);
                if (target !== undefined && ctx.alive(target) && debuff) ctx.apply(target, debuff, -1);
              }
              ctx.note(`【重燃之光】對敵方隨機施加 ${extra.count} 次負面效果`);
            }
            if (extra.kind === 'pathTurn') {
              const unit = randomAllyOfPath(ctx, extra.paths);
              if (unit !== undefined) {
                ctx.extraTurn(unit);
                ctx.note(`【重燃之光】${ctx.def(unit).name} 立即行動`);
              }
            }
            if (cycle && extra.kind === 'cycleEnergy') {
              for (const ally of allies()) restoreOvercap(ctx, ally, extra.ratio * ctx.def(ally).maxEnergy, '創世紛爭');
              if (extra.memoRerun) state.rerun = ctx.memospritesOf().filter((unit) => ctx.alive(unit));
              ctx.note(`【創世紛爭】我方全體恢復 ${pct(extra.ratio)} 能量`);
            }
            if (cycle && extra.kind === 'ultMarkEnergy' && state.seals > 0) {
              for (const ally of allies()) restoreOvercap(ctx, ally, state.seals * extra.perStack, '飲月之亂');
              ctx.note(`【飲月之亂】每層【記憶印記】恢復 ${extra.perStack} 能量 × ${state.seals} 層`);
            }
          }
          // "每個波次或輪開始時，清除【記憶印記】"
          if (allyMark || enemyMark) {
            state.marks = 0;
            state.enemyMarks = 0;
            for (let i = 0; i < ctx.count(); i++) if (ctx.alive(i)) {
              ctx.removeStatus(i, SEAL_STATUS);
              ctx.removeStatus(i, ENEMY_SEAL_STATUS);
            }
          }
          if (cycle) {
            fireVolley(ctx, state, spec, event.cycle);
            if (ahaCycleTurn && teamHasElation(ctx)) {
              state.ahaTurns += 1;
              triggerAhaInstant(ctx, { fixedPunchlines: ahaCycleTurn.value, consumePunchlines: false, extraTurn: true });
            }
            if (sweep) {
              const unit = randomAllyOfPath(ctx, ['Hunt', 'Erudition']);
              if (unit !== undefined) {
                state.sweeps += 1;
                ctx.extraTurn(unit);
                ctx.apply(unit, { id: 'scenario:sweep', name: '掃除風暴', kind: 'buff', turns: sweep.turns, stats: { DMG_P: sweep.value } }, self);
                ctx.note(`【掃除風暴】${ctx.def(unit).name} 立即行動，該回合造成的傷害提高 ${pct(sweep.value)}`);
              }
            }
          }
          break;
        }
        case 'enemyEnter':
          // 白夜夢國記: a new enemy enters with as many layers as the ones already on the field.
          if (enemySealSpec && state.enemyMarks > 0) setStacks(ctx, event.unit, enemySealSpec, state.enemyMarks);
          break;
        case 'turnEnd':
          // 創世紛爭: a memosprite marked at the cycle start acts again right after its next action.
          if (state.rerun.includes(event.unit)) {
            state.rerun = state.rerun.filter((unit) => unit !== event.unit);
            ctx.extraTurn(event.unit);
          }
          break;
        case 'damage':
          if (eliteMarkEcho && event.target === state.echo && event.amount > 0) {
            for (const other of livingEnemies(ctx)) {
              if (other !== event.target) ctx.environmentHit(other, event.amount * eliteMarkEcho.ratio, { name: '建木降臨' });
            }
          }
          break;
        default:
      }
    },
  };
}

/** Runtime counters of the module for the UI (unit 0's state); undefined when the battle has none. */
export function mocGauges(ctx: Ctx): MocState | undefined {
  const index = ctx.def(0).modules?.findIndex((module) => module.id === MOC_MODULE_ID) ?? -1;
  if (index < 0) return undefined;
  return ctx.unit(0).mods[index + 1] as MocState | undefined;
}
