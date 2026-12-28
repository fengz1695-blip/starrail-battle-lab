import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set B — the second batch of endgame bosses (the ones V11 left out):
 * 丰饶灵兽•长右、示死祸源：深魇蝗灾、天谴先锋、至黑之剑，盗火行者、火花大会@Official、合金机铠•帕姆王、
 * 乐变化天人（始／终）、吞神子嗣.
 *
 * Same conventions as set A:
 *  - `key` is the skill record's triggerKey; `params` is a verbatim copy of its ParamList and is
 *    checked against the crawl before the script may run.
 *  - Every parameter used is accounted for in `inferred`; parameters whose meaning cannot be
 *    established stay unused and are listed there.
 *  - A mechanic that cannot be put into numbers (summons, forms, special stacks, split damage,
 *    arena-wide states) is a `skip` skill or an `unmodelled` line — never a guessed effect.
 *  - The rotation is `inferred` everywhere: the crawl has no verified AI cycles for these bosses
 *    (the AI profiles are generic), so the order follows the skill texts and decision names.
 *  - Variants are merged into one `ids` list only when every ParamList the script uses is identical
 *    (checked by the script verification); ids referenced by the scenario modes are preferred.
 */

const DEF_DOWN = (chance: number, amount: number, turns: number) => ({
  id: 'enemy:glutton:def-down',
  name: '防御力降低',
  turns,
  chance,
  stats: { DEF_P: -amount },
});

export const SET_B: readonly BossScript[] = [
  {
    // 丰饶灵兽•长右 (elite; MoC / Peak / Pure Fiction). 2023020 / 202302001–009 / 011–018 share the
    // same ParamLists. 怒气: 猱击 consumes a 【元气】 stack and strikes the marked ally; 怒啸 gains
    // 3 【元气】 and marks a random ally (re-marked by the latest Skill cast); 奋威 stacks a DMG buff.
    ids: [
      '2023020', '202302001', '202302002', '202302003', '202302004', '202302005', '202302006',
      '202302007', '202302008', '202302009', '202302011', '202302012', '202302013', '202302014',
      '202302015', '202302016', '202302017', '202302018',
    ],
    name: '丰饶灵兽•长右',
    rotation: { 1: ['Skill04', 'Skill03', 'Skill01', 'Skill03', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料為 generic（無可用決策順序）；依技能語意推定：怒啸（元氣與監視目標）→ 奋威（增傷）→ 猱击（消耗元氣）循環，Skill01／Skill02 同為猱击、輪替施放。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4.75], shape: 'single', main: 4.75 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [4.75], shape: 'single', main: 4.75 },
      // 奋威: "使自身造成的伤害提高，伤害提高效果可叠加。" Params [0.2, 2, 3] are read as
      // dmg +20%, 2 stacks, 3 turns (推定 — the text gives no numbers).
      Skill03: {
        kind: 'buff', key: 'Skill03', params: [0.2, 2, 3], name: '奋威',
        stats: { DMG_P: 0.2 }, maxStacks: 2, turns: 3,
      },
      Skill04: {
        kind: 'skip', key: 'Skill04', params: [],
        reason: '獲得 3 層【元氣】並標記【監視目標】（我方施放戰技時轉移標記，猱击消耗元氣），機制未建模',
      },
    },
    unmodelled: [
      '【元气】層數與【监视目标】的標記／轉移（怒啸與猱击的聯動）',
      '奮威的數值讀法（傷害提高 0.2、2 層、3 回合）為推定',
      'Skill05（無名稱、無描述）與 PassiveSkill01（天賦無描述）',
    ],
  },
  {
    // 示死祸源：深魇蝗灾 (LittleBoss; MoC / Peak). 3024030 / 3024031 / 302403001 share every
    // ParamList this script uses; 3024032/3024033/3024034 differ in Skill04/Skill06 (variants).
    ids: ['3024030', '3024031', '302403001'],
    name: '示死祸源：深魇蝗灾',
    rotation: { 1: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有決策名 Decision01 的條件式分支（Skill01Pre／Skill04、Skill03、Skill06、Skill01、Skill02、Skill05）；依「开局基因复制（Skill04）→ 单攻／扩散／单攻 → 原始饥饿（Skill06）→ 全体荒潮到临」的語意推定，Skill04／Skill06 為不建模的跳過回合。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2.4, 0.3], shape: 'single', main: 2.4,
        inferred: '第 1 個參數 2.4 為單體倍率；第 2 個 0.3 的描述對應未確認（未使用）',
      },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [2.4, 1.8, 0.3], shape: 'blast', main: 2.4, adjacent: 1.8,
        inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個 0.3 未確認（未使用）',
      },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [3, 0.4], shape: 'single', main: 3,
        inferred: '第 1 個參數 3 為單體倍率；第 2 個 0.4 未確認（未使用）',
      },
      Skill04: {
        kind: 'skip', key: 'Skill04', params: [0.5, 0.5, 2, 2],
        reason: '進入【基因复制】、召喚【幼蛰虫】、賦予【速效进化】與我方【天敌】（速度提高／免暴擊）未建模',
      },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [3, 0.5], shape: 'aoe', main: 3,
        inferred: '第 1 個參數 3 為全體倍率；第 2 個 0.5 與【侵蚀】回復相關（未建模，未使用）',
      },
      Skill06: {
        kind: 'skip', key: 'Skill06', params: [20, 2],
        reason: '使召喚的【幼蛰虫】速度提高（參數 20／2 未使用），召喚物未建模',
      },
    },
    unmodelled: [
      '【基因复制】與召喚【幼蛰虫】、【速效进化】／【天敌】',
      '【侵蚀】（受击降低生命转化为侵蚀，荒潮到临回复）',
      '【死灭本能】（幼蛰虫攻击叠层触发立即行动并施放荒潮到临）',
      'Skill01Pre（資料無名稱無描述）與 3024032／3024033／3024034 變體（Skill04／Skill06 參數不同）',
    ],
  },
  {
    // 天谴先锋 (elite; MoC / Peak / Pure Fiction). All ids below share Skill01–04's ParamLists
    // (4013011／401301101 differ in Skill03 and 4013018 in Skill01/02/04, so they are left out).
    ids: [
      '4013010', '4013012', '4013013', '401301001', '401301002', '401301003', '401301004',
      '401301005', '401301006', '401301007', '401301008', '401301009', '401301201', '401301301',
    ],
    name: '天谴先锋',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01／Skill02）、UseSkill05（召唤）、UseSkill03（蓄力）、UseSkill04（分摊）；依左右橫掃後蓄力、下回合沉溺的語意推定，召喚與吸收天谴斗士未建模。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.8], shape: 'sweep', edge: 'left', main: 2.8 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.8], shape: 'sweep', edge: 'right', main: 2.8 },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [12, 1.2, 4, 2], shape: 'split', main: 12,
        inferred: '第 1 個參數 12 為全體平均分攤的總倍率（每個目標 12／目標數，削韌取記錄值 20）；【易伤】與參數 1.2／4／2 的對應未確認，未施加',
      },
    },
    unmodelled: [
      '【战甲】（受击减层、破坏时自伤／行動延後／恢復能量／易伤、回合结束回满）',
      '召唤【天谴斗士】（Skill05）与吸收（含 Skill04 依吸收數量的增傷）',
      'Skill04 的【易伤】效果',
    ],
  },
  {
    // 至黑之剑，盗火行者 (LittleBoss; MoC / Peak). 4034010 and 403401001–003 share every ParamList.
    // 残破容器 summons, 侵蚀/苦痛缠绕/灾难之力 stacks and 减伤 stacks are unmodelled; Skill05 and
    // Skill07 model only their base AoE hit (no 灾难之力 stacks → no extra hits).
    ids: ['4034010', '403401001', '403401002', '403401003'],
    name: '至黑之剑，盗火行者',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'], 2: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01／Skill02）、UseSkill03（相混的道途）、UseSkill06（幽冥的悼念）、UseSkill05（却是必要的苦难）、UseSkill04→UseSkill07（沉默的悲叹→莫因舍弃而哭泣）為條件式而無順序；依文字先後推定：一階段以黑云／命数→共祭→苦难，二階段改為沉默的悲叹蓄力後接莫因舍弃而哭泣。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [4, 2, 0.05, 8, 0.05], shape: 'blast', main: 4, adjacent: 2,
        inferred: '前兩個參數為主目標與相鄰目標倍率；0.05／8／0.05 與【苦痛缠绕】及殘破容器相關（未建模，未使用）',
      },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3], shape: 'aoe', main: 3,
        inferred: '第 1 個參數 3 為全體倍率；【侵蚀】轉化未建模',
      },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.5], reason: '使【残破容器】進入【共祭】並在數次行動內施放【幽冥的悼念】，召喚物未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [], reason: '與【残破容器】一同攻擊、吸收並回復生命／獲得【灾难之力】，召喚物未建模' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [8, 0.05, 2.5], next: 'Skill07' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [2, 1, 2], shape: 'aoe', main: 2,
        inferred: '第 1 個參數 2 為主傷害倍率（推定）；第 2 個 1 為每層【灾难之力】追加傷害、第 3 個 2 未使用——【灾难之力】層數未建模，不追加段數',
      },
      Skill07: {
        kind: 'attack', key: 'Skill07', params: [1, 1.6, 3], shape: 'aoe', main: 1,
        inferred: '第 1 個參數 1 為主傷害倍率（推定）；第 2 個 1.6 為每層【灾难之力】追加傷害、第 3 個 3 未使用——【灾难之力】層數未建模，不追加段數',
      },
    },
    unmodelled: [
      '【残破容器】的召喚、共祭、吸收與一同攻擊（Skill03、Skill06 為跳過回合）',
      '【苦痛缠绕】／【侵蚀】／【灾难之力】層數（Skill05／Skill07 僅計入基礎全體傷害）',
      '【永别的决绝】減傷層數',
      '4034016（三階段）／4034017／4034019（污染）等變體的 ParamLists 不同，未納入本腳本',
    ],
  },
  {
    // 至黑之剑，盗火行者（Pure Fiction variant 4034014）: single phase, Skill04 charges into
    // Skill07. Same unmodelled mechanics as the MoC／Peak variant.
    ids: ['4034014'],
    name: '至黑之剑，盗火行者（虛構變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill05', 'Skill03', 'Skill06', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01／Skill02）、UseSkill04（Skill01／Skill02／Skill04）、UseSkill07（Skill07）；單階段、依黑云／命数→苦难→共祭→沉默的悲叹（蓄力）→莫因舍弃而哭泣的語意推定。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [4, 2, 0, 8, 0.05], shape: 'blast', main: 4, adjacent: 2,
        inferred: '前兩個參數為主目標與相鄰目標倍率；其餘與【苦痛缠绕】及殘破容器相關（未建模，未使用）',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'aoe', main: 3 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0], reason: '使【残破容器】進入【共祭】，召喚物未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [], reason: '與【残破容器】一同攻擊並吸收，召喚物未建模' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [8, 0, 1.5], next: 'Skill07' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [1, 1, 3], shape: 'aoe', main: 1,
        inferred: '第 1 個參數 1 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
      Skill07: {
        kind: 'attack', key: 'Skill07', params: [1, 0.4, 3], shape: 'aoe', main: 1,
        inferred: '第 1 個參數 1 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
    },
    unmodelled: [
      '【残破容器】的召喚、共祭、吸收與一同攻擊（Skill03、Skill06 為跳過回合）',
      '【苦痛缠绕】／【侵蚀】／【灾难之力】層數（Skill05／Skill07 僅計入基礎全體傷害）',
      '【永别的决绝】減傷層數',
    ],
  },
  {
    // 火花大会@Official (LittleBoss; MoC / Peak / 異相仲裁). 5014010 / 5014012 / 5014015 /
    // 501401001 / 501401003 share Skill01–03's ParamLists (5014016's Skill03 has a 7th parameter).
    // 连麦PK (the side arena), 粉丝的狂欢, 观众涌入 and the 开始控评／弹幕满载 consequences are all
    // tied to the unmodelled side arena.
    ids: ['5014010', '5014012', '5014015', '501401001', '501401003'],
    name: '火花大会@Official',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有「未命名决策」（generic，無決策名可用）；依技能語意推定：單體网络对线、全體节奏带起来、抬你上麦（開啟连麦PK，跳過回合）循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.5], shape: 'aoe', main: 3.5 },
      Skill03: {
        kind: 'skip', key: 'Skill03', params: [0.6, 0, 4, 0.3, 0.6, 0.3],
        reason: '開啟【连麦PK】（副戰場、倒计时、1號／2號输出端、我方／对方人气值），副戰場機制未建模',
      },
    },
    unmodelled: [
      '【连麦PK】（主／副戰場切換、倒计时、输出端、我方／对方人气值與好感度调整）',
      '【粉丝的狂欢】（主戰場減傷與免控、依副战场剩余生命保留减伤）',
      '推流（Skill04、【观众涌入】）、弹幕满载（Skill07）與随机弹幕惩罚',
      '开始控评！（Skill06／Skill062）：连麦PK解除时的全体易伤、拉条、恢复战技点與阿哈额外回合',
      '召唤物（输出端等）與 5014016 變體（Skill03 多第 7 個參數）',
    ],
  },
  {
    // 合金机铠•帕姆王 (LittleBoss; MoC / Peak). 5014020 / 501402001 / 501402003 share every
    // ParamList used here. Skill03 蒸汽洗涤/长效抗菌 and 合金保姆/会场秩序维持 are unmodelled;
    // Skill02／Skill06 hand the allies the 笑點 named by their second parameter; Skill04's 笑點 count
    // has no identifiable parameter.
    ids: ['5014020', '501402001', '501402003'],
    name: '合金机铠•帕姆王',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'], 2: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 為 generic（未命名決策）；依技能語意推定：一階段單體／全體／高溫消毒模式；二階段加入强效肥皂泡與蓄力（值日准备中…→饱和式大扫除！）。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [3, 0], shape: 'single', main: 3,
        inferred: '第 1 個參數 3 為單體倍率；第 2 個 0 未使用',
      },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3, 3], shape: 'aoe', main: 3, grant: { punchlines: 3 },
        inferred: '第 1 個參數 3 為全體倍率；第 2 個 3 為使我方獲得的笑點（文本未寫數量；各變體倍率不同而此值皆為 3，推定）',
      },
      Skill03: {
        kind: 'skip', key: 'Skill03', params: [0.3, 2, 0.3, 0.1, 2, 0.45],
        reason: '【蒸汽洗涤】／【长效抗菌】的狀態與層數（增傷、減傷、層數被清除時受傷）未建模',
      },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [1.5, 1, 0.02, 5, 2, 1], shape: 'aoe', main: 1.5,
        inferred: '第 1 個參數 1.5 為全體倍率；其餘參數與【劳动最快乐！】及笑點相關（無法辨識笑點數量，未建模，未使用）',
      },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: {
        kind: 'attack', key: 'Skill06', params: [5, 8], shape: 'aoe', main: 5, grant: { punchlines: 8 },
        inferred: '第 1 個參數 5 為全體倍率；第 2 個 8 為笑點（文本未寫數量；各變體倍率不同而此值皆為 8，推定）',
      },
    },
    unmodelled: [
      '【蒸汽洗涤】與【长效抗菌】層數（高溫消毒模式、合金保姆充能移除層數、解除時易傷與自傷）',
      '【摩拳擦掌】的【弱点无效】與韌性保護',
      '【劳动最快乐！】與笑點（Skill04）',
      '會場秩序維持與合金保姆（PassiveSkill01）',
    ],
  },
  {
    // 合金机铠•帕姆王（Pure Fiction variant 5014023）: single phase; Skill03／Skill04 differ from
    // the MoC／Peak variant.
    ids: ['5014023'],
    name: '合金机铠•帕姆王（虛構變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 為 generic（未命名決策）；單階段，依技能語意推定單體→全體→高溫消毒→肥皂泡→蓄力（饱和式大扫除！）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3, 0], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0 未使用' },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3, 3], shape: 'aoe', main: 3, grant: { punchlines: 3 },
        inferred: '第 1 個參數 3 為全體倍率；第 2 個 3 為笑點（文本未寫數量，推定）',
      },
      Skill03: {
        kind: 'skip', key: 'Skill03', params: [0.3, 2, 0.3, 0.1, 2, 0.3],
        reason: '【蒸汽洗涤】／【长效抗菌】的狀態與層數未建模',
      },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [1.5, 1, 0.01, 5, 2, 1], shape: 'aoe', main: 1.5,
        inferred: '第 1 個參數 1.5 為全體倍率；其餘與【劳动最快乐！】及笑點相關（無法辨識笑點數量，未使用）',
      },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [5, 8], shape: 'aoe', main: 5, grant: { punchlines: 8 }, inferred: '第 1 個參數 5 為全體倍率；第 2 個 8 為笑點（文本未寫數量，推定）' },
    },
    unmodelled: [
      '【蒸汽洗涤】與【长效抗菌】層數',
      '【劳动最快乐！】與笑點（Skill04）',
      '合金保姆（PassiveSkill01）',
    ],
  },
  {
    // 乐变化天人 (elite; MoC / Peak). Skill02 欢乐笑语 is a random bounce whose hit count is not in
    // the record; 4 hits is taken as an inference (same as other bounce skills in the crawl). The
    // 【极乐】 stack mechanic (removed by the ally's Basic; consumed by 极乐螺旋 for delay + SP loss)
    // and the simultaneous cast by other 乐变化天人 are unmodelled.
    ids: ['5023010', '502301001'],
    name: '乐变化天人',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 為 generic（未命名決策）；依技能語意推定：單體狂喜吐息、弹射欢乐笑语、笑蕾（蓄力）→下回合极乐螺旋。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3, 0.5, 0.35, 0.7], shape: 'bounce', hits: 4, main: 3,
        inferred: '第 1 個參數 3 為每段倍率；資料未提供段數，取 4 段（推定）；第 2–4 個參數 0.5／0.35／0.7 含【极乐】機率等未確認（未使用）',
      },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [5, 0.3, 1], shape: 'aoe', main: 5,
        inferred: '第 1 個參數 5 為全體倍率；第 2 個 0.3 推定為行動延後、第 3 個 1 推定為減少战技点（框架無對應效果，未建模）',
      },
    },
    unmodelled: [
      '【极乐】（可叠加负面状态；每次普攻后移除 1 层并可能获得战技点）',
      '欢乐笑语：每段施加【极乐】的概率与弹射段数（段数取 4 为推定）',
      '极乐螺旋：移除【极乐】、行动延后（參數 0.3）与减少战技点（參數 1）',
      '邪愿裂变（致命伤害时分裂为乐变化天人•始／•终，并给予我方笑点）',
      '其他【乐变化天人】一同施放欢乐笑语',
    ],
  },
  {
    // 乐变化天人•始 (elite, first split form): same shape as the base form with its own numbers.
    ids: ['5023011', '502301101'],
    name: '乐变化天人•始',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: '同乐变化天人：單體、弹射、蓄力（笑蕾→极乐螺旋）循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [2, 0.5, 0.35, 0.7], shape: 'bounce', hits: 4, main: 2,
        inferred: '第 1 個參數 2 為每段倍率；段數取 4（推定）；第 2–4 個參數未確認（未使用）',
      },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [3.8, 0.25, 1], shape: 'aoe', main: 3.8,
        inferred: '第 1 個參數 3.8 為全體倍率；其餘為【极乐】相關（行動延後／扣戰技點，未建模）',
      },
    },
    unmodelled: ['【极乐】與极乐螺旋的移除／延後／扣戰技點', '欢乐笑语每段施加【极乐】的概率与段數（4 段為推定）', '邪愿裂变（再分裂为乐变化天人•终）', '其他【乐变化天人】一同施放欢乐笑语'],
  },
  {
    // 乐变化天人•终 (elite, final split form).
    ids: ['5023012', '502301201'],
    name: '乐变化天人•终',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: '同乐变化天人：單體、弹射、蓄力（笑蕾→极乐螺旋）循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.5], shape: 'single', main: 2.5 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [1.3, 0.5, 0.35, 0.7], shape: 'bounce', hits: 4, main: 1.3,
        inferred: '第 1 個參數 1.3 為每段倍率；段數取 4（推定）；第 2–4 個參數未確認（未使用）',
      },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [2.5, 0.2, 1], shape: 'aoe', main: 2.5,
        inferred: '第 1 個參數 2.5 為全體倍率；其餘為【极乐】相關（行動延後／扣戰技點，未建模）',
      },
    },
    unmodelled: ['【极乐】與极乐螺旋的移除／延後／扣戰技點', '欢乐笑语每段施加【极乐】的概率与段數（4 段為推定）', '其他【乐变化天人】一同施放欢乐笑语'],
  },
  {
    // 吞神子嗣 (elite; MoC / Peak). 5023020 / 502302001–008 share all ParamLists used here.
    // 暴食祭's DEF down is read from [2, 0.8, 0.2, 1] as main 2, chance 0.8, DEF −20%, 1 turn (推定);
    // 【吞噬】 and 神圣反刍／赎愆祭 (the ATK steal and the heal-cap reduction) are unmodelled.
    ids: ['5023020', '502302001', '502302002', '502302003', '502302004', '502302005', '502302006', '502302007', '502302008'],
    name: '吞神子嗣',
    rotation: { 1: ['Skill01', 'Skill04', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 為 generic（未命名決策）；依技能語意推定：單體暴食祭（降防）、全體群兽的飨宴、生贽的饱食（【吞噬】，跳過回合）循環。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2, 0.8, 0.2, 1], shape: 'single', main: 2,
        debuffs: [DEF_DOWN(0.8, 0.2, 1)],
        inferred: '第 1 個參數 2 為倍率；第 2 個 0.8 推定為基礎機率、第 3 個 0.2 為防禦力降低 20%、第 4 個 1 為 1 回合（皆為推定）',
      },
      Skill02: {
        kind: 'skip', key: 'Skill02', params: [0.5, 1, 1000, 6, 0.5],
        reason: '施加【吞噬】（可回复生命上限降低、奪取攻擊力）與其解除／神聖反芻機制未建模',
      },
      Skill04: { kind: 'attack', key: 'Skill04', params: [2.4], shape: 'aoe', main: 2.4 },
    },
    unmodelled: [
      '【吞噬】（可回复生命上限降低、奪取攻擊力；生贽的饱食）',
      '【神圣反刍】（每次受击回复可回复生命上限与部分攻击力；受击一定次数或弱点击破时解除吞噬）',
      '赎愆祭（吞噬被解除时使解除者攻击力提高）',
      '5023021／5023022 變體（Skill01／Skill02 參數不同）',
    ],
  },
];
