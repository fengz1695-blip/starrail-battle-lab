import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set D — the fourth batch (13 bosses). Conventions: README.md in this directory.
 * Every `params` is a verbatim copy of the record's ParamList; mechanics without modelable numbers
 * (marks, stacks, summons, HP-percentage damage, the co-stream PK stage…) are `skip` skills or
 * `unmodelled` lines, never guessed values.
 */

/** 风化 of 虫群•真蛰虫: the canonical wind break DoT. Stack counts of the crawl cannot be modelled (one application only). */
const WIND_SHEAR = (turns: number) => ({ id: 'enemy:zhenchong:windshear', name: '风化', turns, chance: 1, dot: { element: 'Wind' as const, levelDotMul: 1 } });
/** 灼烧 of 「星核猎手」萨姆: the canonical fire break DoT of this repo (team.ts / enemies.ts); the skill's own params cannot be tied to it. */
const BURN = { id: 'enemy:sam:burn', name: '灼烧', turns: 2, chance: 1, dot: { element: 'Fire' as const, levelDotMul: 1 } };

export const SET_D: readonly BossScript[] = [
  {
    // 画板孔雀 (MoC / 异相仲裁). The whole 颜料 / 色彩 economy and its extra damage are unmodelled.
    ids: ['5013030'],
    name: '画板孔雀',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01／03／04／05 為條件式而無順序；依單攻、消耗顏料的單攻、消耗顏料的群攻、清空剩餘顏料的群攻之技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2], shape: 'single', main: 2, inferred: '第 1 個參數 2 為單體倍率' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [2], shape: 'single', main: 2, inferred: '第 1 個參數 2 為單體倍率；消耗 1 點【颜料】的對應屬性附加傷害未建模，其數值不在本技能參數內' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [2.5], shape: 'aoe', main: 2.5, inferred: '第 1 個參數 2.5 為全體倍率；消耗 1 點【颜料】的附加傷害未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [2], shape: 'aoe', main: 2, inferred: '第 1 個參數 2 為全體倍率；消耗剩餘所有【颜料】的附加傷害未建模' },
    },
    unmodelled: ['【颜料】的获得与消耗（附加伤害）与【色彩】／【无色】状态（色相溢出：全属性抗性提高、韧性不低于 1）', '色差临界（属性不同的附加伤害提高）', '调色艺术（获得对应属性弱点、降低对应抗性、笑点）'],
  },
  {
    // 兵戈扰攘的常胜军 (doom mode). Phase 2 upgrades every attack and adds 行动延后.
    ids: ['401401304'],
    name: '兵戈扰攘的常胜军',
    rotation: {
      1: ['Skill01', 'Skill04', 'Skill02', 'Skill03', 'Skill05', 'Skill06'],
      2: ['Skill11', 'Skill14', 'Skill12', 'Skill13', 'Skill05'],
    },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策為兩個未命名條件式而無順序；依技能語意推定：二階段改用強化版技能（Skill11–14）；Skill05 造成全體小傷害並排定下次行動的後續——一階段為【千邦荡平，万军成灰】，故在 rotation 緊接 Skill06，二階段為與颁赐者，千军首，天谴之矛共同施放的【天谴降，皆奠纷争昂藏】，未建模。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.4], shape: 'single', main: 2.4, inferred: '第 1 個參數 2.4 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.6], shape: 'single', main: 3.6, inferred: '第 1 個參數 3.6 為單體倍率' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [2.8], shape: 'aoe', main: 2.8, inferred: '第 1 個參數 2.8 為全體倍率' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [1.2, 5], shape: 'bounce', hits: 5, main: 1.2, inferred: '第 1 個參數 1.2 為每段倍率、第 2 個參數 5 為段數' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [0.8, 25, 0.5, 0.5], shape: 'aoe', main: 0.8, inferred: '第 1 個參數 0.8 為全體倍率；第 2 個參數 25 疑為【战甲】上限提高量，其餘與戰甲相關未確認，未使用' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [22], shape: 'split', main: 22, inferred: '第 1 個參數 22 為全體平均分攤的總倍率（每個目標 22／目標數）；【荣耀】降為 1 層未建模' },
      Skill11: {
        kind: 'attack', key: 'Skill11', params: [2.2, 1.8, 0.1], shape: 'blast', main: 2.2, adjacent: 1.8, delay: 0.1,
        inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個參數 0.1 為受擊目標的行動延後幅度（10%）',
      },
      Skill12: {
        kind: 'attack', key: 'Skill12', params: [4, 0.15], shape: 'single', main: 4, delay: 0.15,
        inferred: '第 1 個參數 4 為單體倍率；第 2 個參數 0.15 為受擊目標的行動延後幅度（15%）',
      },
      Skill13: {
        kind: 'attack', key: 'Skill13', params: [3.2, 0.1], shape: 'aoe', main: 3.2, delay: 0.1,
        inferred: '第 1 個參數 3.2 為全體倍率；第 2 個參數 0.1 為受擊目標的行動延後幅度（10%）',
      },
      Skill14: {
        kind: 'attack', key: 'Skill14', params: [1.2, 10, 0.1], shape: 'bounce', hits: 10, main: 1.2, delay: 0.1,
        inferred: '第 1 個參數 1.2 為每段倍率、第 2 個參數 10 為段數；第 3 個參數 0.1 為每段受擊目標的行動延後幅度（10%）',
      },
    },
    unmodelled: ['【战甲】／【百炼战甲】（孤高王座、最后的君主：受击减层、破坏时自伤削韧并恢复战技点、韧性保护）', '【荣耀】（斩断归乡之路、死亡赐予光荣；千邦荡平时降层）与纷争意志（每回合行動 4 次）', '二階段 Skill05 與颁赐者，千军首，天谴之矛共同施放的【天谴降，皆奠纷争昂藏】', '召唤物 被征服者（401402104）', '資料中無名稱無描述的 SkillEX01–05'],
  },
  {
    // 万众瞩目的超偶像 (doom mode). The 连麦PK sub-stage is the whole fight and has no model.
    ids: ['501401404'],
    name: '万众瞩目的超偶像',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill02', 'Skill04'], 2: ['Skill01', 'Skill03', 'Skill02', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策為兩個未命名條件式而無順序；依技能語意推定：攻擊之間穿插開啟連麥PK（Skill03）與推流（Skill04），兩者未建模、僅佔回合可見；連麥PK解除分支的 Skill06／Skill062／Skill07 不會在循環中出現。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5, inferred: '第 1 個參數 3.5 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.5], shape: 'aoe', main: 3.5, inferred: '第 1 個參數 3.5 為全體倍率' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.6, 0, 3, 0.3, 0.6, 0.3], reason: '开启连麦PK（副战场、倒计时）的舞台机制未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.25, 0.25, 1], reason: '推流（副战场敌方目标获得【观众涌入】）未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [1, 2, 6, 1, 20, 6, 0.5, 0.5, 0.5], reason: '连麦PK解除时副战场敌方全灭分支的效果未建模' },
      Skill062: { kind: 'skip', key: 'Skill062', params: [], reason: '连麦PK解除时副战场敌方全灭分支的效果未建模（二階段版本，無參數）' },
      Skill07: { kind: 'skip', key: 'Skill07', params: [12, 2, 0.1, 2, 1.2, 1, 0.5, 0.5], reason: '连麦PK解除时副战场敌方未全灭分支的惩罚伤害（隨副戰場剩餘生命值比例變動）未建模' },
    },
    unmodelled: ['连麦PK（主／副战场、倒计时、我方／对方人气值与好感度调整）', '【观众涌入】与粉丝的狂欢（主战场减伤与免控）', '超人气偶像与敬业主播（韧性锁止、削减副战场生命）', '输出端召唤物（1号／2号输出端等）'],
  },
  {
    // 颁赐者，千军首，天谴之矛 (MoC). A marker boss: every skill is a stage mechanic; only the joint
    // 禁锢 of Skill03 carries a modelable control — its HP-percentage damage cannot be modelled.
    ids: ['4014020'],
    name: '颁赐者，千军首，天谴之矛',
    rotation: { 1: ['Skill01'], 2: ['Skill01', 'Skill02', 'Skill03', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01（Skill01–04 各 0.5 權重）為條件式而無順序；一階段的技能記錄只有 Skill01，二階段依標記、禁錮、吸收強化的技能語意推定。',
    skills: {
      Skill01: { kind: 'skip', key: 'Skill01', params: [0.5], reason: '生成【征服或被征服】并施加【受征服】（降低可回复生命上限）的标记机制无可建模数值' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.1], reason: '【纷争赐的畏怖】的效果与数值未在文本说明' },
      Skill03: {
        kind: 'debuff', key: 'Skill03', params: [0.9, 1.5, 0.3, 0.15, 0.3], shape: 'aoe',
        effects: [{ id: 'enemy:spear:imprison', name: '禁锢', turns: 1, control: 'imprison' }],
      },
      Skill04: { kind: 'skip', key: 'Skill04', params: [], reason: '吸收剩余【征服或被征服】强化蛮神并添加韧性保护未建模' },
    },
    unmodelled: ['【天谴降，皆奠纷争昂藏】基于生命上限百分比、无视防御力的伤害（Skill03 的傷害面，參數 0.9／1.5／0.3／0.15／0.3 均未使用）；禁锢的「大概率」无数值按必定命中、回合数按 1 回合推定', '【征服或被征服】召唤物与【受征服】／【纷争赐的畏怖】标记', '召唤并强化的 蛮神，疯王，纷争的化身（4014012）'],
  },
  {
    // 「醉于盛会的此刻」(MoC / 虚构叙事). 荒宴醉 / 欢宴罪 and the DoT detonation have no numbers in the crawl.
    ids: ['3003050', '300305001', '300305006'],
    name: '「醉于盛会的此刻」',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策只有 UseSkill01（多個條件式）；依單體標記、全體標記、蓄力（使你福杯满溢）銜接引爆的技能語意推定，蓄力後由蓄力機制自動施放为你洗去一切罪。',
    skills: {
      Skill01: { kind: 'skip', key: 'Skill01', params: [1, 2, 1.2, 3, 3], reason: '【荒宴醉】／【欢宴罪】的状态效果与数值未在文本说明' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [1, 2, 1.2], reason: '【荒宴醉】／【欢宴罪】的状态效果与数值未在文本说明' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [1, 2, 1.2], reason: '技能無名稱與描述，無法確認效果' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [1, 2, 1.2], next: 'Skill05' },
      Skill05: { kind: 'skip', key: 'Skill05', params: [1.25], reason: '使我方全体当前承受的所有持续伤害立即产生一次伤害的引爆机制未建模' },
    },
    unmodelled: ['【荒宴醉】／【欢宴罪】', '为你洗去一切罪的持续伤害引爆', '無名稱無描述的 Skill03／Skill07 与 PassiveSkillInitiate'],
  },
  {
    // 金血忆灵•裁定忘却之形 (MoC / 虚构叙事). Lock, 侵蚀 conversion and the nominated-target hit are unmodelled.
    ids: ['4064010'],
    name: '金血忆灵•裁定忘却之形',
    rotation: { 1: ['Skill01', 'Skill05', 'Skill02', 'Skill04'], 2: ['Skill01', 'Skill04', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策全部是 UseSkill01 的條件式，無順序可循；依技能語意推定：單攻與群攻輪替並穿插召喚，二階段以蓄力（指名祸首）銜接罪血枭首，蓄力後由蓄力機制自動施放。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4.5, 180, 0], shape: 'single', main: 4.5, inferred: '第 1 個參數 4.5 為單體倍率；第 2 個參數 180 與第 3 個參數 0 疑與「目標持有护盾時削減自身韌性」相關，未確認，未使用' },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.1, 2, 180, 0.5], reason: '召唤金血忆灵•雉形未建模' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.5, 0, 3], reason: '锁定指定我方角色、数回合內对其施放罪血嚼齿／罪血锯刑、速度提高与再行动1次的锁定机制未建模（第 1 個參數 0.5 疑為速度提高、第 3 個參數 3 疑為回合數，未確認）' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [6, 180], shape: 'single', main: 6, inferred: '第 1 個參數 6 為單體倍率；第 2 個參數 180 未確認，未使用；「使目標降低生命值的一部分轉化為【侵蚀】」未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [4, 0.5, 0.2, 0.5], shape: 'aoe', main: 4, inferred: '第 1 個參數 4 為全體倍率；其餘參數與【侵蚀】轉化相關，未確認，未使用' },
      Skill06: { kind: 'charge', key: 'Skill06', params: [1], next: 'Skill07' },
      Skill07: { kind: 'attack', key: 'Skill07', params: [14, 4.5, 0.5], shape: 'aoe', main: 4.5, inferred: '第 2 個參數 4.5 為未被指名的我方全體倍率；第 1 個參數 14 為被【指名祸首】選中角色的倍率，框架無法指定該角色，未建模；第 3 個參數 0.5 與【罪血腐蚀】相關，未確認，未使用' },
    },
    unmodelled: ['指名祸首选中的角色承受 14 倍率的最高伤害与按未抵消伤害叠加的【罪血腐蚀】', '【侵蚀】（降低生命值转化）', '召唤金血忆灵•雉形（每个被消灭时削减自身韧性）', '决狱从速（韧性保护、被击破时自伤与易伤）'],
  },
  {
    // 破晓战队•曙光 (MoC). The 破晓力场 loop (免控、韧性锁定、受虚数攻击立即行动、退散) has no model.
    ids: ['5013060'],
    name: '破晓战队•曙光',
    rotation: { 1: ['Skill01', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 資料只有一個未命名決策；以兩個傷害技能輪替推定（同 setA 的破晓战队•苍翼，力場期間的破晓剑影舞／破晓退散不進入循環）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [4], shape: 'single', main: 4, inferred: '第 1 個參數 4 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [6, 3, 0.15, 60, 1], shape: 'blast', main: 6, adjacent: 3, inferred: '前兩個參數為主目標與相鄰目標的倍率；其餘為力場相關參數，未使用' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [7, 1], reason: '破晓力场的状态机未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [8], shape: 'single', main: 8, inferred: '第 1 個參數 8 為單體倍率；僅在力場期間施放，不進入循環' },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0.3, 0.4, 2], reason: '破晓退散只在力场结束后施放，力场未建模（【失意】為自身易伤，框架無法對自身施加）' },
    },
    unmodelled: ['破晓意志（破晓力场：持续施放破晓剑影舞、免疫控制、韧性无法被削减、受虚数属性攻击立即行动）', '破晓剑影舞与破晓退散（【失意】）'],
  },
  {
    // 始作画者，无量塔绘世 (虚构叙事用变体 501403002). 怨火灼身 and the summons are unmodelled.
    ids: ['5014030', '501403002'],
    name: '始作画者，无量塔绘世',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill05'], 2: ['Skill01', 'Skill03', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策為兩個未命名條件式而無順序；依技能語意推定：一階段單攻與施加【怨火灼身】的單攻輪替並穿插召喚，二階段以雙目標彈射與群攻絕景•吞天无量塔輪替並保留召喚。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [4, 2, 1], shape: 'single', main: 4, inferred: '第 1 個參數 4 為單體倍率；第 2、3 個參數疑與【怨火灼身】相關，未確認，未使用；「大概率」施加的狀態無數值未建模' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [4, 2, 1], shape: 'bounce', hits: 2, main: 4, inferred: '「对我方2个角色」以彈射 2 段建模，第 1 個參數 4 為每段倍率；第 2、3 個參數疑與【怨火灼身】相關，未確認，未使用' },
      Skill05: { kind: 'skip', key: 'Skill05', params: [0, 0.5, 0.01, 0.05, 1, 0.1], reason: '召唤吞神子嗣并施加【人外魔境】、令層數達標的召喚物立即行動未建模' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [4, 2, 1, 2, 0], shape: 'aoe', main: 4, inferred: '第 1 個參數 4 為全體倍率；其餘參數疑與【怨火灼身】相關，未確認，未使用' },
    },
    unmodelled: ['【怨火灼身】（怨火无消）', '召唤吞神子嗣与【人外魔境】'],
  },
  {
    // 忆域迷因「狂怒褪去之壳」(MoC / 虚构叙事). The 无明火 stack economy is unmodelled.
    ids: ['3013010', '301301001'],
    name: '忆域迷因「狂怒褪去之壳」',
    rotation: { 1: ['Skill01', 'Skill06', 'Skill04', 'Skill07'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01／06／04／07 為條件式而無順序；依決策列出順序與「堆【无明火】後以痛恶如刺剔骨消費」的技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；獲得 1 層【无明火】未建模' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [1.8], shape: 'aoe', main: 1.8, inferred: '第 1 個參數 1.8 為全體倍率；獲得 1 層【无明火】未建模' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [], reason: '获得 3 層【无明火】的層數機制未建模' },
      Skill07: { kind: 'attack', key: 'Skill07', params: [2, 3], shape: 'bounce', hits: 3, main: 2, inferred: '第 1 個參數 2 為每段倍率、第 2 個參數 3 為基礎段數；「每層【无明火】額外造成 1 段」因層數機制未建模而未計入' },
    },
    unmodelled: ['【无明火】（怀恨礼／宿怨如浪翻涌叠层、痛恶如刺剔骨按層追加段數）', '癔症身壳（守备：韧性保护与被击破自伤易伤）'],
  },
  {
    // 「星核猎手」萨姆 (MoC / 虚构叙事). The 次级燃烧 transformation and its engine are unmodelled.
    ids: ['3024020', '302402001', '302402006', '302402009'],
    name: '「星核猎手」萨姆',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01 為無名稱的條件式；依單攻、擴散、群攻、進入【次级燃烧】強化後施放超新星过载的技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2], shape: 'single', main: 2, inferred: '第 1 個參數 2 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.2, 1.6, 2.4, 1.6], shape: 'blast', main: 2.2, adjacent: 1.6, inferred: '前兩個參數為主目標與相鄰目標倍率；第 3、4 個參數 2.4／1.6 推定為【次级燃烧】下的對應倍率，未使用' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [1.8], shape: 'aoe', main: 1.8, inferred: '第 1 個參數 1.8 為全體倍率' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.5, 0.03, 180, 0.28, 0.5, 5], reason: '进入【次级燃烧】（消耗生命值、解除【弱点无效】、大幅增强但攻擊耗血）未建模' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [2.7, 1.2, 3, 0.8], shape: 'aoe', main: 2.7, debuffs: [BURN],
        inferred: '第 1 個參數 2.7 為全體倍率；灼燒按倉內火屬性擊破型持續傷害通式建模（回合 2、levelDotMul 1，見 team.ts／enemies.ts），第 2–4 個參數 1.2／3／0.8 疑與灼燒倍率／回合／機率相關但文本未確認，未使用；「大概率」无数值按必定命中',
      },
    },
    unmodelled: ['【次级燃烧】与【弱点无效】、熔火能量（SGE-熔火引擎：解除时易伤并恢复我方战技点）', 'SGE-熔火垓心（场地燃烧战技点、消耗生命与回复量降低）'],
  },
  {
    // 咆哮灵柩 (MoC / 虚构叙事). 嗜血 / 月狂 and 恐惧萦绕 have no modelable numbers.
    ids: ['2033010', '203301007'],
    name: '咆哮灵柩',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01／02／04／05 為條件式而無順序；依單攻、擴散、群攻（施加恐懼）、對恐懼目標加傷的擴散之技能語意推定。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.2], shape: 'single', main: 3.2, inferred: '第 1 個參數 3.2 為單體倍率' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.6, 1.8], shape: 'blast', main: 2.6, adjacent: 1.8, inferred: '前兩個參數為主目標與相鄰目標倍率' },
      SkillRage: { kind: 'skip', key: 'SkillRage', params: [0.3, 4], reason: '【月狂】状态（由【嗜血】層數觸發、有倒計時）未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [1, 0, 0, 1.2], shape: 'aoe', main: 1, inferred: '第 1 個參數 1 為全體倍率；第 2、3 個參數 0 未使用，第 4 個參數 1.2 疑與【恐惧萦绕】相關，未確認，未使用；「大概率」施加的狀態無數值未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3.2, 1.8, 1.8], shape: 'blast', main: 3.2, adjacent: 1.8, inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個參數 1.8 疑為目標陷入【恐惧萦绕】／【恐惧】時的額外倍率，條件觸發未建模' },
    },
    unmodelled: ['【嗜血】与【月狂】（步离本能、拟态月狂）', '【恐惧萦绕】／【恐惧】'],
  },
  {
    // 惊梦剧团的甜猿泰山 (MoC / 虚构叙事). The shield-conditional backlash on itself and the summons are unmodelled.
    ids: ['3003020', '300302007'],
    name: '惊梦剧团的甜猿泰山',
    rotation: { 1: ['Skill01', 'Skill03', 'Skill02', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 UseSkill01／02／03／04（另有指向不存在技能的 UseSkill05）為條件式；依召喚後蓄力、蓄力後緊接無限畅饮的技能語意推定，酬宾喷泉之後由蓄力機制自動施放無限畅饮。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.8, 0.08, 1.5, 0.2, 2], shape: 'single', main: 3.8, inferred: '第 1 個參數 3.8 為單體倍率；第 2–5 個參數（0.08／1.5／0.2／2）為目標持有护盾時對自身的反噬傷害與自身防禦力降低，框架無法對自身施加，未使用' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.6, 0.08, 1.5, 0.2, 2], shape: 'bounce', hits: 4, main: 3.6, inferred: '「造成4次」以彈射 4 段建模，第 1 個參數 3.6 推定為每段倍率（描述未明示單段或總倍率）；第 2–5 個參數為對自身的反噬，未使用' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.25, 0.75], reason: '召唤 2 只惊梦剧团的气泡锂犬未建模' },
      Skill04: { kind: 'charge', key: 'Skill04', params: [], next: 'Skill02' },
    },
    unmodelled: ['對持有护盾目標的反噬（對自身造成冰屬性傷害與自身防禦力降低）', '召唤惊梦剧团的气泡锂犬', '酬宾喷泉的韧性保护'],
  },
  {
    // 虫群•真蛰虫 (MoC / 虚构叙事). Wind-shear stacks, the summons and the on-hit hex are unmodelled.
    ids: ['8024011', '8024013', '802401106', '802401107'],
    name: '虫群•真蛰虫',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill04', 'Skill03', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: 'AI 決策 Decision01 為無名稱的條件式；依單攻、單攻（風化追擊）、繁殖、群攻、蓄力銜接虫群突袭的技能語意推定，指挥准备之後由蓄力機制自動施放虫群突袭。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2.5, 2, 0.5, 3, 5], shape: 'single', main: 2.5, debuffs: [WIND_SHEAR(3)],
        inferred: '第 1 個參數 2.5 為單體倍率；第 2 個參數 2 為風化層數（文本「2层」，框架無法疊層，僅施加 1 層並列入未建模）；第 4 個參數 3 推定為風化回合、第 5 個參數 5 推定為風化上限層數；第 3 個參數 0.5 未確認；「大概率」无数值按必定命中',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；「對風化狀態目標直接造成 1 次風化傷害」為條件觸發，未建模' },
      Skill03: {
        kind: 'attack', key: 'Skill03', params: [2, 1], shape: 'aoe', main: 2, debuffs: [WIND_SHEAR(3)],
        inferred: '第 1 個參數 2 為全體倍率；第 2 個參數 1 疑為風化層數，未確認，未使用；風化回合數未記載，按同體 Skill01 的 3 回合推定；「大概率」按必定命中',
      },
      Skill04: { kind: 'skip', key: 'Skill04', params: [], reason: '繁殖真蛰虫群未建模' },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [1.8, 1, 2, 1, 5], shape: 'aoe', main: 1.8, inferred: '第 1 個參數 1.8 為全體倍率；其餘參數與「每次受到攻击时大概率陷入 1 层风化」的持續機制相關，未確認，未使用' },
      Skill07: { kind: 'skip', key: 'Skill07', params: [], reason: '同名技能的召喚物版本（空參數）不會由本體施放' },
    },
    unmodelled: ['风化的層數（作战时刻施加 2 層、蟲群突襲後每次受擊疊層）', '繁殖真蛰虫群与传衍信息素、蛰亡语', '資料中的未命名技能 Skill08 與召喚物版本 Skill07／Skill10'],
  },
];
