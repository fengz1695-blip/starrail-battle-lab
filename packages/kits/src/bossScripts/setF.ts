import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set F — the most frequently used endgame enemies that still ran on the generic
 * AI: Pure Fiction / Memory of Chaos / Peak minions and elites (plus a few fiction bosses).
 *
 * Conventions are the same as the other sets. These records are short (1–3 attack skills each), so
 * most scripts are a single attack in rotation; the unmodellable passives (death explosions,
 * on-break effects, supports, summons, stacks) are listed in `unmodelled`. Where a record gives no
 * hit count / adjacent multiplier / chance the script states the 推定 (half of main for a
 * single-parameter blast, same as every two-parameter blast in the crawl; 「大概率」 → chance 1).
 */

/** A break-style DoT (burn/Wind Shear) dealt by an enemy skill: `levelDotMul` × the level break base each turn. */
const breakDot = (id: string, name: string, element: 'Fire' | 'Wind', turns: number, chance = 1) => ({
  id, name, turns, chance, dot: { element, levelDotMul: 1 },
});

export const SET_F: readonly BossScript[] = [
  // ---------------------------------------------------------------------------------------------
  // Minions (1–3 skills; frequent in Pure Fiction / MoC waves)
  // ---------------------------------------------------------------------------------------------
  {
    ids: ['300205006'],
    name: '王下一桶',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill（generic）；以唯一攻擊技能桶的锤炼為循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
    },
    unmodelled: ['桶的磨砺（Skill02：提高自身攻擊力、可疊加且不可解除；參數 1 的數值含義未確認）', '桶的信条（SkillP01：弱點擊破離場、受擊添加弱點至多 2 個）'],
  },
  {
    ids: ['1002030'],
    name: '银鬃炮手',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01）、UseSkill02（掩護支援）；主要輸出為炮击，掩護支援為未建模的支援效果。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [1.3, 1], shape: 'blast', main: 1.3, adjacent: 1, inferred: '前兩個參數為主目標與相鄰目標倍率' },
    },
    unmodelled: ['掩护支援（Skill02 與 SkillP01：為另一敵方提供支援，其攻擊後發動追加攻擊）'],
  },
  {
    ids: ['2012010'],
    name: '入魔机巧•灯昼龙鱼',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能宵明為循環。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [1.5, 0.8, 0.3, 2], shape: 'aoe', main: 1.5,
        debuffs: [{ id: 'enemy:lantern:def-down', name: '防御力降低', turns: 2, chance: 0.8, stats: { DEF_P: -0.3 } }],
        inferred: '第 1 個參數 1.5 為全體倍率；第 2–4 個參數讀為基礎機率 0.8、防禦力降低 30%、2 回合（與吞神子嗣暴食祭同型參數順序，推定）',
      },
    },
    unmodelled: ['烛花（SkillP01：受到致命攻擊時對我方全體造成火屬性傷害並降防）'],
  },
  {
    ids: ['2022060'],
    name: '「药王秘传」器元士',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能犀弩為循環。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [1, 6], shape: 'bounce', hits: 6, main: 1,
        inferred: '第 1 個參數 1 為每段倍率、第 2 個 6 為隨機單體段數',
      },
    },
    unmodelled: [],
  },
  {
    ids: ['4032050'],
    name: '黑潮朽弓',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能恶潮飞矢為循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.5], shape: 'aoe', main: 2.5 },
    },
    unmodelled: ['末路既定（SkillP01：被擊中目標生命值部分轉化為【侵蚀】）'],
  },
  {
    ids: ['5012010'],
    name: '全自动魔仙棒',
    rotation: { 1: ['Skill01', 'Skill01', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 為 generic（未命名決策）；以噼啪魔弹為主、每隔數回合施放幸福魔咒（未建模跳過）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2], shape: 'single', main: 2 },
      Skill02: {
        kind: 'skip', key: 'Skill02', params: [0.5, 0.5, 0.25, 0.33, 0.33, 0.34],
        reason: '幸福魔咒：隨機觸發攻擊力提高／我方全體行動提前／為其他敵方附加【强烈震荡】，機制未建模',
      },
    },
    unmodelled: ['微笑魔法（SkillP01：首次受擊使我方獲得笑點並施放幸福魔咒）', '幸福魔咒的隨機效果與強烈震盪'],
  },
  {
    ids: ['4032030'],
    name: '黑潮蚀斧',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01）、UseSkill02（仇心忿火）；仇心忿火為分攤技能，只由天賦【仇隙】在其他敵方被消滅時立即行動施放，不列入循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [14], shape: 'split', main: 14,
        inferred: '第 1 個參數 14 為全體平均分攤的總倍率（每個目標 14／目標數）；由【仇隙】在我方（敵方視角）單位被消滅時立即行動施放',
      },
    },
    onAllyDown: 'Skill02',
    unmodelled: ['【仇隙】「場上同時最多只能觸發 1 個」僅對走腳本的單位生效；被控制時的立即行動改為下次常規回合施放'],
  },
  {
    ids: ['3002030'],
    name: '惊梦剧团的气泡锂犬',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能邀饮為循環。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2.5, 0.3], shape: 'single', main: 2.5,
        inferred: '第 1 個參數 2.5 為單體倍率；第 2 個 0.3 未確認（未使用）',
      },
    },
    unmodelled: ['泼洒甜蜜（Skill02：致命攻擊時對相鄰敵方造成物理傷害、提速並裂傷）', '酣畅（SkillP01：受擊／DoT 疊【苏乐达陶醉】增傷）'],
  },
  {
    ids: ['1022010'],
    name: '永冬灾影',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能霜冻重击為循環。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [3, 0.5], shape: 'single', main: 3, delay: 0.5,
        inferred: '第 1 個參數 3 為倍率；第 2 個 0.5 為受擊目標的行動延後幅度（50%）',
      },
    },
    unmodelled: [],
  },
  {
    ids: ['3012020'],
    name: '忆域迷因「我心支离破碎」',
    rotation: { 1: ['Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一攻擊技能排异為循環。',
    skills: {
      Skill03: { kind: 'attack', key: 'Skill03', params: [3], shape: 'single', main: 3 },
    },
    unmodelled: ['刚愎盾甲（SkillP01：守备状态减伤、被击破时行动延后与易伤）'],
  },
  {
    ids: ['8032020'],
    name: '基层员工•安保',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能申诉為循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2, 1.6], shape: 'blast', main: 2, adjacent: 1.6, inferred: '前兩個參數為主目標與相鄰目標倍率' },
    },
    unmodelled: ['提升业绩／绩效点（SkillP01：每次攻擊獲得绩效点，被擊破或致命時被奪取）'],
  },
  {
    ids: ['5012030'],
    name: '攻击性阅读物',
    rotation: { 1: ['Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill；以唯一技能读或死！為循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.5], shape: 'single', main: 2.5 },
    },
    unmodelled: ['知识的诅咒（SkillP01：【饱读感】增傷減傷，受歡愉傷害或笑點達門檻解除）'],
  },

  // ---------------------------------------------------------------------------------------------
  // Elites and bosses (MoC / Pure Fiction)
  // ---------------------------------------------------------------------------------------------
  {
    ids: ['8013010'],
    name: '虚卒•践踏者',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–05 為條件式（UseSkill04 為 Skill02／Skill04 鎖定→Skill05）；依單攻、強力單攻、擴散、鎖定蓄力（强弩的终结）的語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [4], shape: 'single', main: 4 },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [2.5], shape: 'blast', main: 2.5, adjacent: 1.25,
        inferred: '單參數擴散：相鄰取主目標的一半（推定，同其他擴散技能的比例）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill05' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [6, 0.5, 0.8], shape: 'single', main: 6,
        debuffs: [{ id: 'enemy:antimatter:entangle', name: '纠缠', turns: 1, control: 'entangle' }],
        inferred: '第 1 個參數 6 為倍率；後兩個參數 0.5／0.8 未對應，【纠缠】以必定命中 1 回合建模（推定）',
      },
    },
    unmodelled: ['强弩的终结的纠缠（參數 0.5／0.8 的對應與實際回合數未確認）'],
  },
  {
    ids: ['3003030'],
    name: '「身陷樊笼的往昔」',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01／Skill03）、UseSkill01（Skill03／Skill04）、UseSkill01（Skill05）、UseSkill01（Skill07）；依單攻、擴散、蓄力（笼中传福音）的語意推定。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [3.6, 0], shape: 'single', main: 3.6,
        inferred: '第 1 個參數 3.6 為倍率；第 2 個 0 未使用',
      },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [3, 0], shape: 'blast', main: 3, adjacent: 1.5,
        inferred: '第 1 個參數 3 為主目標倍率；相鄰取一半（單參數擴散，推定）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill05' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [15], shape: 'split', main: 15,
        inferred: '第 1 個參數 15 為平均分攤的總倍率（每個目標 15／目標數，削韌取記錄值 15）；「被鎖定的目標」以全體存活目標計，蓄力期間受擊追加鎖定未建模',
      },
    },
    unmodelled: ['笼中传福音（Skill05）的鎖定目標與蓄力期間受擊追加鎖定', 'Skill06 召喚（無名稱）、Skill07（無名稱的 3 倍全體群攻）與 PassiveSkillInitiate'],
  },
  {
    ids: ['8003020'],
    name: '外宇宙之炎',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill05', 'Skill05', 'Skill07'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（咆哮之火）、UseSkill03（汲取炎华→自燃）、UseSkill01_2／UseSkill05_2（净炎之雨）、UseSkill02_2（熔聚）；依咆哮、自燃、淨炎之雨、熔聚的語意推定。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2.5, 1, 2, 0.5], shape: 'single', main: 2.5,
        debuffs: [breakDot('enemy:starflame:burn', '焚烧', 'Fire', 2, 1)],
        inferred: '第 1 個參數 2.5 為倍率；【焚烧】以 2 回合、1 層擊破型火 DoT、必定命中建模（參數 1／2／0.5 的對應未確認，推定）',
      },
      Skill03: {
        kind: 'skip', key: 'Skill03', params: [0, 0, 60, 0],
        reason: '汲取炎华：進入【自燃】狀態並解鎖净炎之雨，狀態機制未建模',
      },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [1, 1, 2, 0.5, 5, 60], shape: 'bounce', hits: 5, main: 1,
        debuffs: [breakDot('enemy:starflame:burn', '焚烧', 'Fire', 2, 1)],
        inferred: '第 1 個參數 1 為每段倍率；第 5 個參數 5 推定為段數；【焚烧】同 Skill01（推定）',
      },
      Skill07: {
        kind: 'buff', key: 'Skill07', params: [0.3], name: '熔聚', stats: { ATK_P: 0.3 },
      },
    },
    unmodelled: ['【自燃】狀態（Skill03：解鎖净炎之雨）', '熔聚被弱点击破时解除', 'Skill05 其餘參數 1／2／0.5／60 未使用'],
  },
  {
    ids: ['2023010'],
    name: '「药王秘传」炼形者',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–04 各對應一個技能（震击、霆罚、劫雷、召遣）；依單攻→擴散→強力單攻→召喚的語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3], shape: 'blast', main: 3, adjacent: 1.5,
        inferred: '單參數擴散：相鄰取主目標的一半（推定）',
      },
      Skill03: { kind: 'attack', key: 'Skill03', params: [5], shape: 'single', main: 5 },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.1], reason: '消耗自身生命值召喚【魔阴身士卒】，召喚物未建模（參數 0.1 未使用）' },
    },
    unmodelled: ['召遣（Skill04）：消耗生命值召喚魔阴身士卒', '采气（SkillP01：其他敵方帶【重生】時自身具【击中回复】）'],
  },
  {
    ids: ['2013010'],
    name: '金人司阍',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–03 各對應一个技能；依儆惧（全體＋虛弱）→戒退（單體）→缚束（強力單體＋禁錮）的語意推定。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [1.5, 0.6, 0.2, 2], shape: 'aoe', main: 1.5,
        debuffs: [{ id: 'enemy:goldman:weaken', name: '虚弱', turns: 2, chance: 0.6, stats: { WEAKEN: 0.2 } }],
        inferred: '第 1 個參數 1.5 為全體倍率；第 2–4 個參數讀為基礎機率 0.6、虛弱 0.2、2 回合（與吞神子嗣暴食祭同型參數順序，推定）',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'single', main: 3 },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [5, 1, 1, 0.5], shape: 'single', main: 5,
        debuffs: [{ id: 'enemy:goldman:imprison', name: '禁锢', turns: 1, control: 'imprison' }],
        inferred: '第 1 個參數 5 為倍率；【禁锢】以必定命中 1 回合建模（其餘參數 1／1／0.5 未對應，推定）',
      },
    },
    unmodelled: ['奉辞罚罪（SkillP01：惩戒度累滿進入罚恶模式並召喚入魔机巧•灯昼龙鱼）', ' Skill03 的禁锢參數 1／1／0.5 未對應'],
  },
  {
    ids: ['1023010'],
    name: '炽燃徘徊者',
    rotation: { 1: ['Skill06', 'Skill07', 'Skill02', 'Skill01'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill06（赤红刀锋）、UseSkill07（燃焰斩击）、UseSkill01（高温运转）、UseSkill02（飞舞烬火）；依灼燒單攻→擴散→全體→強化的語意推定。',
    skills: {
      Skill06: {
        kind: 'attack', key: 'Skill06', params: [3, 0.5, 3], shape: 'single', main: 3,
        debuffs: [breakDot('enemy:blaze:burn', '灼烧', 'Fire', 3, 1)],
        inferred: '第 1 個參數 3 為倍率；【灼烧】以 3 回合、1 層擊破型火 DoT、必定命中建模（參數 0.5／3 的對應未確認，推定）',
      },
      Skill07: { kind: 'attack', key: 'Skill07', params: [4, 2.5], shape: 'blast', main: 4, adjacent: 2.5, inferred: '前兩個參數為主目標與相鄰目標倍率' },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [3, 2], shape: 'aoe', main: 3,
        inferred: '第 1 個參數 3 為全體倍率；第 2 個 2 為對灼燒目標的額外火傷／解除灼燒（未建模，未使用）',
      },
      Skill01: {
        kind: 'skip', key: 'Skill01', params: [0.2, 100],
        reason: '高温运转：攻擊力小幅提高、速度大幅提高，被弱点击破後解除（參數 0.2／100 的對應未確認）',
      },
    },
    unmodelled: ['熔解（PassiveSkillInitiate：攻擊灼燒目標後增傷）', '飞舞烬火對灼燒目標的額外傷害與解除灼燒', '高温运转的增益'],
  },
  {
    ids: ['8003040'],
    name: '蚕食者之影',
    rotation: { 1: ['Skill02', 'Skill03', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01–07 為條件式（Skill02／Skill03 單攻、Skill05 蓄力→Skill04）；依單攻→強力單攻→蓄力（黄金年代的解放）的語意推定。',
    skills: {
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'single', main: 3 },
      Skill03: { kind: 'attack', key: 'Skill03', params: [5], shape: 'single', main: 5 },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [2.25], shape: 'bounce', hits: 9, main: 2.25,
        inferred: '第 1 個參數 2.25 為每段倍率；段數取初始【追忆刻度】9 層（每受擊減 1 層未建模，推定）',
      },
    },
    unmodelled: ['【追忆刻度】層數（蓄力獲得 9 層、每次受擊減 1 層、無層數時 Skill04 施放失敗）', '流年盾纱（SkillP01：受擊減傷與小概率禁锢）', 'Skill01／Skill06（無名稱無描述）'],
  },
  {
    ids: ['8003050'],
    name: '兴风者',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill03、UseSkill04（蓄力）、UseSkill05（风落暴矢）、UseSkill01；依單體→擴散→蓄力→全體的語意推定。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3,
        debuffs: [breakDot('enemy:windmaker:windshear', '风化', 'Wind', 3, 1)],
        inferred: '第 1 個參數 3 為倍率；【风化】以 3 回合、1 層擊破型風 DoT、必定命中建模（「大概率」且無機率參數，推定）',
      },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [2.2], shape: 'blast', main: 2.2, adjacent: 1.1,
        debuffs: [breakDot('enemy:windmaker:windshear', '风化', 'Wind', 3, 0.7)],
        inferred: '單參數擴散：相鄰取主目標的一半（推定）；【风化】機率 0.7 推定（「有概率」且無機率參數）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill05' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [4.5], shape: 'aoe', main: 4.5 },
    },
    unmodelled: ['风落暴矢只對風化目標生效（無風化目標時施放失敗）', '风浪急旋（PassiveSkillInitiate：攻擊風化目標後增傷、擊破解除）', 'Skill06（無參數的重複键）'],
  },
  {
    ids: ['302401204'],
    name: '银枝',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill05', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策多為 Charge（條件式）；依虔诚（單體）→渐臻虔诚（擴散）→纯美的勇气赞歌（全體）→枪与盾（召喚）→坚韧灵魂（強化雕塑）的語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.6, 1.8], shape: 'blast', main: 3.6, adjacent: 1.8, inferred: '前兩個參數為主目標與相鄰目標倍率' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3.6], shape: 'aoe', main: 3.6 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [1, 0.5, 0.5], reason: '枪与盾：隨機召喚【枪尖】、【盾】、【授勋】雕塑，召喚物未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [3], reason: '坚韧灵魂：釋放雕塑中純美的靈魂並強化雕塑技能，雕塑系統未建模' },
    },
    unmodelled: ['枪与盾（Skill03／Skill07）：召喚枪尖、盾、授勋雕塑與其技能', '坚韧灵魂（Skill04）：強化雕塑'],
  },
  {
    ids: ['100402014'],
    name: '杰帕德',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill04', 'Skill03', 'Skill12'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 只有 UseSequenceSkill（generic）；依一意之拳→霜之惩击→极寒瀑流（全體）→戍卫气场（屏障）→围攻打援（召喚）的語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [4.5], shape: 'single', main: 4.5 },
      Skill04: { kind: 'attack', key: 'Skill04', params: [3.5], shape: 'aoe', main: 3.5 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [], reason: '戍卫气场：為其他敵方提供屏障（可抵抗除 DoT 外所有傷害，受擊後解除），屏障未建模' },
      Skill12: { kind: 'skip', key: 'Skill12', params: [2], reason: '围攻打援：召喚银鬃射手／炮手並鎖定我方單體，召喚物與嘲諷鎖定未建模' },
    },
    unmodelled: ['戍卫气场（Skill03）的屏障', '围攻打援（Skill12）的召喚與集中攻擊鎖定'],
  },
  {
    ids: ['100401012'],
    name: '可可利亚',
    rotation: { 1: ['Skill06', 'Skill04', 'Skill05', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01–06（Skill06 單攻、Skill02 召喚、Skill03 全體、Skill04 單攻＋凍結、Skill05 蓄力→Skill03）；依單攻→凍結→蓄力（无尽长冬的绝罚）→召喚的語意推定。',
    skills: {
      Skill06: { kind: 'attack', key: 'Skill06', params: [3], shape: 'single', main: 3 },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [1.5, 2, 1.5], shape: 'single', main: 1.5,
        debuffs: [{ id: 'enemy:cocolia:freeze', name: '冻结', turns: 1, control: 'frozen' }],
        inferred: '第 1 個參數 1.5 為倍率；【冻结】以必定命中 1 回合建模（參數 2／1.5 未對應，推定）',
      },
      Skill05: { kind: 'charge', key: 'Skill05', params: [0.25], next: 'Skill03' },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [5, 0], shape: 'aoe', main: 5,
        inferred: '第 1 個參數 5 為全體倍率；第 2 個 0 未使用',
      },
      Skill02: { kind: 'skip', key: 'Skill02', params: [], reason: '漫长冰期的预兆：召喚【冰锋】，召喚物未建模' },
    },
    unmodelled: ['漫长冰期的预兆（Skill02）的召喚', '永囚于此的白霜（Skill04）的冻结參數 2／1.5', 'Skill07（無名稱無描述）'],
  },
  {
    ids: ['1003010'],
    name: '银鬃尉官',
    rotation: { 1: ['Skill01', 'Skill01', 'Skill06', 'Skill08'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01（Skill01）、UseSkill08（Skill08）、UseSkill07（盾反）、UseSkill06（Skill06）；依一般單攻→強力單攻→增援的語意推定，盾反為受擊反擊未列入循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill06: { kind: 'attack', key: 'Skill06', params: [6.5], shape: 'single', main: 6.5 },
      Skill08: { kind: 'skip', key: 'Skill08', params: [], reason: '增援：召喚银鬃近衛或银鬃射手，召喚物未建模' },
    },
    unmodelled: ['盾反（Skill07：進入反擊狀態，受我方單體攻擊後行動提前並反擊【穿刺】）', '增援（Skill08）的召喚'],
  },
];
