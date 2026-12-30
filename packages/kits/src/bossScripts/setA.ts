import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set A — the first six bosses, written against the framework's conventions:
 *
 *  - `key` is the skill record's trigger key; `params` is a verbatim copy of its ParamList and is
 *    checked against the crawl before the script may run.
 *  - Every parameter used by the script is accounted for in an `inferred` note when the wiki text
 *    leaves its meaning in doubt; single-parameter blast skills take half the main multiplier on the
 *    neighbours, which is what every two-parameter blast in the crawl does (6/3, 2/1, 2.5/1.5).
 *  - The rotation is `inferred` unless a verified AI skill cycle exists: the crawl's AI decisions are
 *    predicate-based and carry no order, so the order follows the decision names and the skill texts.
 *  - A mechanic the script cannot put numbers on is a `skip` skill or an `unmodelled` line — never a
 *    guessed effect.
 */

const WIND_SHEAR = (turns: number) => ({ id: 'enemy:windshear', name: '风化', turns, chance: 0.7, dot: { element: 'Wind' as const, levelDotMul: 1 } });

export const SET_A: readonly BossScript[] = [
  {
    // 摇滚狂徒 (MoC / 异相仲裁). Skill03's and Skill05's extra parameters are charge and buff numbers the
    // description does not tie to a modelled effect.
    ids: ['5013010'],
    name: '摇滚狂徒',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–05 為條件式而無順序；依左掃、右掃、蓄力、（搖滾時刻）、燥起來吧！的技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.8], shape: 'sweep', edge: 'left', main: 2.8 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.8], shape: 'sweep', edge: 'right', main: 2.8 },
      Skill03: { kind: 'charge', key: 'Skill03', params: [6, 10, 0.4, 2], next: 'Skill04' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [5], shape: 'aoe', main: 5 },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0.5, 0.5, 2, 1, 1, 0.1, 120, 10], reason: '依【狂奏】狀態對其他敵方的增益或傷害，參數含義未確認' },
    },
    unmodelled: ['燥起來吧！（對其他敵方的速度增益／傷害與【陶醉】）', '阿哈時刻發動時解除蓄力、使我方獲得笑點並使自身受到的傷害提高'],
  },
  {
    // 破晓战队•苍翼 (MoC / 异相仲裁). The 破晓力场 loop (免控、韧性锁定、受量子攻击立即行动、退散) has no model.
    ids: ['5013040'],
    name: '破晓战队•苍翼',
    rotation: { 1: ['Skill01', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料只有一個未命名決策；以兩個傷害技能輪替推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [6, 3, 0.15, 60, 1], shape: 'blast', main: 6, adjacent: 3, inferred: '前兩個參數為主目標與相鄰目標的倍率；其餘為力場相關參數' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [7, 1], reason: '破晓力场的状态机未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [8], shape: 'single', main: 8 },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0.3, 0.4, 2], reason: '破晓退散只在力场结束后施放，力场未建模' },
    },
    unmodelled: ['破晓意志（破晓力场：持续施放剑影舞、免疫控制、韧性无法被削减、受量子属性攻击立即行动）', '破晓剑影舞与破晓退散'],
  },
  {
    // 承露天人 (MoC / 异相仲裁). Action1–3 of the AI decisions pair the attacks; 噬命 has no numbers.
    ids: ['2023030'],
    name: '承露天人',
    rotation: { 1: ['Skill03', 'Skill01', 'Skill02', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策名稱 Action1（Skill03／Skill02）、Action2（Skill01／Skill03→蓄力）、Action3（Skill05／Skill03）；依此排列為單攻、彈射、擴散、蓄力。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [1, 1, 3, 0.7], shape: 'bounce', hits: 3, main: 1, debuffs: [WIND_SHEAR(3)], inferred: '第 3 個參數 3 為段數、第 1 個 1 為每段倍率、0.7 為風化機率、第 2 個參數 1 未使用' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2, 1, 3, 0.7], shape: 'blast', main: 2, adjacent: 1, debuffs: [WIND_SHEAR(3)], inferred: '前兩個參數為主目標與相鄰目標倍率；3 為風化持續回合、0.7 為機率' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 1, 3, 0.7], shape: 'single', main: 3, debuffs: [WIND_SHEAR(3)], inferred: '第 1 個參數為倍率；3 為風化持續回合、0.7 為機率、第 2 個參數 1 未使用' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill05' },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0.3, 2, 1], reason: '噬命状态的数值含义未確認' },
    },
    unmodelled: ['玄气噬身（噬命）'],
  },
  {
    // 黑日狮鹫 (MoC / 异相仲裁). 侵蚀、召唤与热寂颂歌的侵蚀加成没有可建模的数值。
    ids: ['4033030'],
    name: '黑日狮鹫',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01–04 為條件式；依群攻、召喚、蓄力（熱寂頌歌）的技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3, 0.5, 0.2, 0, 0.5], shape: 'aoe', main: 3, inferred: '第 1 個參數為全體傷害倍率；其餘為侵蚀相關參數' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.7, 0.8, 0.12], reason: '召唤黑日弓手未建模' },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [4.5, 1], shape: 'aoe', main: 4.5, inferred: '第 1 個參數為全體傷害倍率；第 2 個與侵蚀加成相關' },
    },
    unmodelled: ['侵蚀', '召唤黑日弓手', '热寂颂歌按目标侵蚀部分生命提高伤害'],
  },
  {
    // 飓风大母 (MoC / 异相仲裁). 孵化、泡影稚子与受击行动提前未建模。
    ids: ['4053020'],
    name: '飓风大母',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料只有一個未命名決策；以三個傷害技能輪替推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'blast', main: 3, adjacent: 1.5, inferred: '單參數擴散：相鄰目標取主目標的一半（推定）' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.25, 0.5, 0.1, 4, 0.05, 0.3, 0.3], reason: '孵化与孵育狂潮未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [4.2], shape: 'aoe', main: 4.2 },
      Skill05: { kind: 'skip', key: 'Skill05', params: [], reason: '召唤泡影稚子未建模' },
    },
    unmodelled: ['风雨雷的妊娠（孵化、孵育狂潮）', '洪潮浪的分娩（召唤泡影稚子）', '请泊舟暂歇（受击一定次数后行动提前）'],
  },
  {
    // 波涛夫人 (MoC / 异相仲裁；虚构叙事用变体 405301002). 召唤、共舞的渴望与黑潮热未建模。
    ids: ['4053010', '405301002'],
    name: '波涛夫人',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–04 為條件式；依擴散、群攻、召喚、強化的技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.5, 1.5], shape: 'blast', main: 2.5, adjacent: 1.5, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [2, 1, 0.15, 2, 0.15], shape: 'aoe', main: 2,
        debuffs: [{ id: 'enemy:madam:def-down', name: '防禦力降低', turns: 2, stats: { DEF_P: -0.15 } }, { id: 'enemy:madam:res-down', name: '全屬性抗性降低', turns: 2, stats: { VULN: 0.15 } }],
        inferred: '第 1 個參數為全體傷害倍率；0.15 為防禦力與全屬性抗性降低比例，2 為持續回合；「大概率」按必定命中。「全屬性抗性降低」是對我方目標的全屬性抗性 −15%（承受傷害 +15%），以 VULN 0.15 表示（引擎的 RES 是效果抵抗）',
      },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.25], reason: '召唤浪花侍女未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [1, 0.7], reason: '共舞的渴望与在毁灭中狂欢未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [2.5, 0.5], shape: 'aoe', main: 2.5, inferred: '第 1 個參數為全體傷害倍率；0.5 與黑潮熱相關' },
    },
    unmodelled: ['召唤浪花侍女', '聆听海的礼赠（共舞的渴望、在毁灭中狂欢）', '波涛与你相拥的黑潮热', '请泊舟暂歇（受击一定次数后行动提前）'],
  },
];
