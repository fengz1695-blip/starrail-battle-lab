import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set C — 破晓 the third batch of endgame bosses (griffon/pegasus pair, the
 * golden-blood memoria snakes, Zandar, the black tide pair, the dawn squad fire member, the lotus
 * sovereign and the golden undertaker). Same conventions as set A:
 *
 *  - `params` is a verbatim copy of the record's ParamList and is checked against the crawl.
 *  - Variants are merged into one `ids` list only when their ParamLists are identical (checked via
 *    the crawled skill sets); ids actually referenced by the scenario modes are preferred.
 *  - The rotation is `inferred` everywhere (no verified AI cycles in this batch): conditional
 *    AI decisions and the skill texts are the only evidence for the order.
 *  - Mark-type debuffs with no stat/control numbers (震荡) are recorded with their crawled chance
 *    and duration but no stats — the engine treats a stats-less status as inert.
 */

/** 震荡: a marker status (chance/duration from the records) that would convert into the strong version when the holder is attacked — conversion not modelled. */
const SHAKEN = (chance: number) => ({ id: 'enemy:goldman:shaken', name: '震荡', turns: 2, chance });

export const SET_C: readonly BossScript[] = [
  {
    // 月夜天马 (Ocnus pair, quantum variant). The 欧洛尼斯印记 mark has no numbers in the crawl.
    // 4023020 and 402302002 are the same boss with identical ParamLists (both appear in scenarios).
    ids: ['4023020', '402302001', '402302002'],
    name: '月夜天马',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01–05 為條件式而無順序；依單攻、右掃、蓄力（六倍滿月）的技能語意推定，蓄力後的 Skill04 不佔序列位。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.6], shape: 'sweep', edge: 'right', main: 2.6 },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [4.5], shape: 'aoe', main: 4.5, inferred: '標籤為群攻，按全體建模；文本的「對鎖定目標」指蓄力鎖定的對象，框架無鎖定模型（推定）' },
    },
    unmodelled: ['欧洛尼斯印记（天赋参数无描述对应，无独立数值）'],
  },
  {
    // 正阳狮鹫 (Ocnus pair, fire variant). Skill02's tail parameters belong to the mark and the
    // summoned 流星铁鹰. 4023010 / 402301001 / 402301002 share identical ParamLists.
    ids: ['4023010', '402301001', '402301002'],
    name: '正阳狮鹫',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01–05 為條件式而無順序；依單攻、左掃、蓄力（讚美艾格勒）的技能語意推定，蓄力後的 Skill04 不佔序列位。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [2.6, 0.5, 0.8, 1.1, 1.5], shape: 'sweep', edge: 'left', main: 2.6,
        inferred: '第 1 個參數 2.6 為橫掃每個目標的倍率（左起 3 個連續目標）；第 2–5 個參數與【艾格勒印記】及「流星铁鹰」召喚相關，機制未建模（未使用）',
      },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [4, 3], shape: 'blast', main: 4, adjacent: 3, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
    },
    unmodelled: ['艾格勒印记（天赋参数无描述对应，无独立数值）', '召唤流星铁鹰'],
  },
  {
    // 金血忆灵•翼蛇形 (Imaginary). 侵蚀 (lost-HP conversion) and the 旋绕 stack mechanic have no
    // model; 扭矩反打 is a reactive counter (蜷曲蓄力) scheduled once per loop as an approximation.
    // 406301001 is the scenario-used variant with identical ParamLists.
    ids: ['4063010', '406301001'],
    name: '金血忆灵•翼蛇形',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料為 generic、無可用決策；依單攻、擴散、蓄力（罪血涡旋）、扭矩反打的技能語意推定。扭矩反打原為受擊時的反擊（蜷曲蓄力天賦），框架無受擊觸發模型，按週期排入一次以近似其觸發。',
    skills: {
      // Skill03's single parameter is read as the 【旋绕】 stacks gained on charging (the text gives no number).
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3, 2.5], shape: 'blast', main: 3, adjacent: 2.5, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
      Skill03: { kind: 'charge', key: 'Skill03', params: [5], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [3.5, 0.5, 0.2, 0.5, 2], shape: 'aoe', main: 3.5,
        inferred: '第 1 個參數為全體傷害倍率；第 2–5 個參數與【侵蝕】轉化及【旋繞】層數增傷相關，機制未建模（未使用）',
      },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [1.5, 0.5, 0.2, 0.5], shape: 'aoe', main: 1.5,
        inferred: '第 1 個參數為全體傷害倍率；第 2–4 個參數與【侵蝕】轉化相關，機制未建模（未使用）',
      },
    },
    unmodelled: ['侵蚀（受击生命转化为持续侵蚀）', '旋绕層數與蜷曲蓄力（受擊反擊、每我方回合限一次、層數歸零解除蓄力）', '威慑警戒第 1 個參數 5 推定為獲得的【旋繞】層數（文本未寫明數字）'],
  },
  {
    // 第一位天才，隐德来希，赞达尔 (Quantum, two forms). The form switch is driven by summon /
    // death counters the framework cannot track, so the two forms are laid out in one looping
    // sequence with the switch turns and the summon-empowerment turns as skips. Skill16 is the
    // split-among-targets ultimate (total 18); its 纠缠 and the enhancement-count bonus are left out.
    // Scenario variant 4044012 uses different Skill16/PassiveSkill01 parameters and is NOT merged.
    ids: ['4044010'],
    name: '第一位天才，隐德来希，赞达尔',
    rotation: { 1: ['Skill01', 'Skill04', 'Skill02', 'Skill03', 'Skill05', 'Skill12', 'Skill11', 'Skill14', 'Skill13', 'Skill16'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01 為條件式分支——演化形態含 Skill01／Skill04>Skill02／Skill01>Skill03，論證形態含 Skill12／Skill14>Skill13／Skill11／Skill13；依此排列兩形態，Skill05 與 Skill16（形態切換）及召喚物強化（Skill02、Skill12）為跳過回合；Skill16 的分攤傷害有建模，其糾纏與形態切換未建模。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2, 2], shape: 'blast', main: 2, adjacent: 2, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.3, 0.5], reason: '使我方（敵方視角）單位獲得【潛能實現】並立即行動，召喚物與該效果未建模' },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [2, 1, 0.5], shape: 'single', main: 2,
        inferred: '第 1 個參數為倍率；第 2、3 個參數與行動提前、解除控制及【二律背反】相關，機制未建模（未使用）',
      },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [0.48], shape: 'single', main: 0.48,
        inferred: '第 1 個參數為每段倍率（單參數傷害候選值）；「連續隨機單體」的段數資料未提供，僅以單段建模（低推）',
      },
      Skill05: { kind: 'skip', key: 'Skill05', params: [], reason: '切換為【論證形態】，形態切換未建模' },
      Skill11: { kind: 'attack', key: 'Skill11', params: [2.5, 2], shape: 'blast', main: 2.5, adjacent: 2, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
      Skill12: { kind: 'skip', key: 'Skill12', params: [0.2], reason: '使其他敵方獲得【風行】與【「律法」的懲戒】，兩個效果的數值無描述（未建模）' },
      Skill13: { kind: 'attack', key: 'Skill13', params: [3], shape: 'bounce', hits: 2, main: 3, inferred: '第 1 個參數為每個目標的倍率；文本指明「對我方2個目標」，故段數取 2' },
      Skill14: {
        kind: 'attack', key: 'Skill14', params: [0.6], shape: 'single', main: 0.6,
        inferred: '第 1 個參數為每段倍率（單參數傷害候選值）；「連續隨機單體」的段數資料未提供，僅以單段建模（低推）',
      },
      Skill16: {
        kind: 'attack', key: 'Skill16', params: [18, 0.5, 1, 0.5, 0.6, 1], shape: 'split', main: 18,
        inferred: '第 1 個參數 18 為全體平均分攤的總倍率（每個目標 18／目標數，削韌取記錄值 15）；依強化次數的增傷、糾纏（大概率）與切換形態未建模，其餘參數未使用',
      },
    },
    unmodelled: [
      '形态切换（演化形态↔论证形态）与化形公式（切换时受伤提高）',
      '召唤泰坦眷属／黑潮造物／神话生命演化系统／CALL _毁灭论证法及其行动',
      '潜能实现、风行、「律法」的惩戒、二律背反等效果',
      '求解：第一因之果的强化次数计数增伤与纠缠状态',
      '虚数几何演绎法／FORMAT 故障空间的连续段数（资料未提供）',
    ],
  },
  {
    // 黑潮蚀魔 (Physical). 侵蚀 conversion, 污垢 stacks and the failed-absorb self DEF drop are all
    // tied to the unmodelled erosion mechanic. 403301002 is the scenario-used variant, identical.
    ids: ['4033010', '403301002'],
    name: '黑潮蚀魔',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–05 為條件式（UseSkill03 為 Skill03>Skill06、UseSkill04 為 Skill01>Skill04>Skill02）；依單攻、彈射、吸收（跳過）、蓄力的語意推定，蓄力後的浑流奔涌由 charge 接續。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.4, 4], shape: 'bounce', hits: 4, main: 2.4, inferred: '第 1 個參數為每段倍率；第 2 個參數 4 推定為連續段數（比照同型彈射技能的參數讀法）' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [], reason: '吸收【侵蝕】換取【污垢】層數，侵蝕機制未建模' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill05' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [4.5, 0.2], shape: 'aoe', main: 4.5,
        inferred: '第 1 個參數為全體傷害倍率；第 2 個參數 0.2 為轉化為【侵蝕】的最大生命值比例，機制未建模（未使用）',
      },
      Skill06: { kind: 'skip', key: 'Skill06', params: [0.3, 1], reason: '吸收失敗時降低自身防禦力，依附未建模的侵蝕機制；不列入行動序列' },
    },
    unmodelled: ['侵蚀（被击生命转化）', '污垢層數與浊染（吸收计数触发堕化）', '吞浊纳污失敗時的自身防禦力降低'],
  },
  {
    // 破晓战队•赤焰 (Fire). Same structure as 苍翼 in set A: the 破晓力场 state machine (Skill03),
    // the field-only 剑影舞 (Skill04) and the field-ending 破晓退散 (Skill05) are not modelled.
    ids: ['5013050'],
    name: '破晓战队•赤焰',
    rotation: { 1: ['Skill01', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料只有一個未命名決策；以兩個傷害技能輪替推定（力場期間的破晓剑影舞未建模）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [6, 3, 0.15, 60, 1], shape: 'blast', main: 6, adjacent: 3, inferred: '前兩個參數為主目標與相鄰目標的倍率；其餘為力場相關參數（未使用）' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [7, 1], reason: '破晓力场的状态机未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [8], shape: 'single', main: 8 },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0.3, 0.4, 2], reason: '破晓退散只在力场结束后施放，力场未建模' },
    },
    unmodelled: ['破晓意志（破晓力场：持续施放破晓剑影舞、免疫控制、韧性无法被削减、受火属性攻击立即行动）', '破晓剑影舞与破晓退散（失意：受伤提高、火抗降低）'],
  },
  {
    // 极乐颠倒•邪愿莲华主 (Thunder, two HP phases). 凶梦汲取 and 邪愿散华 hang on the unmodelled
    // 幸福 stack / puppet-conversion mechanic; only the plain single and the phase-2 ultimate deal
    // modelled damage. Its 幸福傀儡 / 邪笑 chains have no numbers in the crawl.
    ids: ['5024010'],
    name: '极乐颠倒•邪愿莲华主',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04'], 2: ['Skill01', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'Decision01 為條件式分支（Skill03>Skill01、Skill04、Skill01、Skill01>Skill05、Skill06）；待放與極樂之擁的 phaseList 僅含階段 2，故階段 2 於散華後蓄力，蓄力後的 Skill06 由 charge 接續。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.2, 0.005], reason: '吸取帶有【幸福】或【幸福傀儡】目標的生命值，幸福機制未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [2, 6, 3, 2, 2, 0.25, 0.75, 0.8, 2, 2], reason: '隨機多目標傷害與【幸福】疊層轉化【幸福傀儡】的參數對應無法確認（文本的 #2[i] 層數與目標數皆無法可靠對應到參數），不編造倍率' },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: {
        kind: 'attack', key: 'Skill06', params: [6, 1, 2, 2, 0.1, 10], shape: 'aoe', main: 6,
        inferred: '第 1 個參數為全體傷害倍率；第 2–6 個參數與【邪笑】及【幸福傀儡】的施加相關，機制未建模（未使用）',
      },
    },
    unmodelled: ['幸福／幸福傀儡／颠倒离断（邪愿散华的叠层与转化）', '邪笑状态与极乐之拥的全体幸福傀儡', '笑止（敌方被消灭后的全体增伤与邪笑清除）', '召唤物 5022010', '凶梦汲取的生命吸取'],
  },
  {
    // 极乐颠倒•邪愿莲华主, single-phase variant: identical ParamLists but maxPhase = 1 and
    // 待放／极乐之拥 belong to phase 1, so the whole kit runs in one looping sequence.
    ids: ['5024014'],
    name: '极乐颠倒•邪愿莲华主',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同一 Boss 的變體（paramList 相同）但無階段切換（maxPhase=1、待放／極樂之擁的 phaseList 為階段 1），故以單一序列循環，蓄力後的 Skill06 由 charge 接續。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.2, 0.005], reason: '吸取帶有【幸福】或【幸福傀儡】目標的生命值，幸福機制未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [2, 6, 3, 2, 2, 0.25, 0.75, 0.8, 2, 2], reason: '隨機多目標傷害與【幸福】疊層轉化【幸福傀儡】的參數對應無法確認（文本的 #2[i] 層數與目標數皆無法可靠對應到參數），不編造倍率' },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: {
        kind: 'attack', key: 'Skill06', params: [6, 1, 2, 2, 0.1, 10], shape: 'aoe', main: 6,
        inferred: '第 1 個參數為全體傷害倍率；第 2–6 個參數與【邪笑】及【幸福傀儡】的施加相關，機制未建模（未使用）',
      },
    },
    unmodelled: ['幸福／幸福傀儡／颠倒离断（邪愿散华的叠层与转化）', '邪笑状态与极乐之拥的全体幸福傀儡', '笑止（敌方被消灭后的全体增伤与邪笑清除）', '凶梦汲取的生命吸取'],
  },
  {
    // 金人勾魂使 (Physical). 震荡 is a marker: the crawled chance/duration are kept but the
    // conversion into 强烈震荡 (can not act), the 拘魂令 lock and the conditional extra hit of
    // 天坠 are not modelled. Skill06 is the plain 天坠 record the AI uses on non-marked targets.
    // 201302012 is the scenario-used variant, identical.
    ids: ['2013020', '201302012'],
    name: '金人勾魂使',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–04 為條件式（UseSkill02 為 Skill04>Skill02、UseSkill03 為 Skill03）；依此把天墜排在鎮魂之前，其餘按單攻、群攻的語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3.6, 0.7, 2], shape: 'single', main: 3.6,
        debuffs: [SHAKEN(0.7)],
        inferred: '第 1 個參數為倍率；0.7 為【震盪】的基礎機率（文本「大概率」對應參數）、2 為持續回合；【震盪】本身無數值效果，僅作標記',
      },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [3, 0.35, 2], shape: 'aoe', main: 3,
        debuffs: [SHAKEN(0.35)],
        inferred: '第 1 個參數為全體傷害倍率；0.35 為【震盪】的基礎機率（文本「有概率」對應參數）、2 為持續回合',
      },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [4, 2], shape: 'single', main: 4,
        inferred: '第 1 個參數為倍率；第 2 個參數 2 為對處於【強烈震盪】目標的額外傷害倍率，條件連鎖未建模（未使用）',
      },
      Skill06: { kind: 'skip', key: 'Skill06', params: [4], reason: '天墜的另一記錄（無額外傷害參數，AI 於目標非強烈震盪時使用）；腳本統一以 Skill04 施放天墜，不列入行動序列' },
    },
    unmodelled: ['震荡→强烈震荡（受击后转化、无法行动）', '拘魂令（锁定强烈震荡目标施放天坠）', '天坠对强烈震荡目标的额外伤害'],
  },
  {
    // 黑潮斗将 (Physical). The duel (决斗) of Skill02 has no model; its text fixes the follow-up:
    // 破心灭道 lands on the third turn after 死斗绝命, which the rotation reproduces exactly.
    ids: ['4033020'],
    name: '黑潮斗将',
    rotation: { 1: ['Skill02', 'Skill01', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–04 為條件式（UseSkill02 為 Skill02>Skill01）；文本指明死斗绝命後 3 回合施放破心灭道，故序列為 Skill02 →（Skill01、Skill03）→ Skill04，AI 的 Skill02>Skill01 相鄰亦成立。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5, 3], shape: 'blast', main: 3.5, adjacent: 3, inferred: '前兩個參數為主目標與相鄰目標的倍率' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.3, 0.5, 0.5, 0.5, 0.2, 0.2], reason: '決鬥狀態（指定我方角色及其召喚物）的機制與參數對應未確認；本回合跳過，破心灭道依文本間隔排在序列中' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [4], shape: 'single', main: 4 },
      Skill04: { kind: 'attack', key: 'Skill04', params: [5], shape: 'aoe', main: 5 },
    },
    unmodelled: ['决斗状态（死斗绝命的指向机制与其后的破心灭道强化）', '侵蚀（末路既定天赋的被击生命转化）'],
  },
];
