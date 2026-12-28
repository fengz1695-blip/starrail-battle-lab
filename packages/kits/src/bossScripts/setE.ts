import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set E — the variants left out of set B (including the 3-phase / corrupted / single-phase
 * 至黑之剑，盗火行者, 深魇蝗灾, 天谴先锋, 火花大会, 帕姆王, 乐变化天人 and 吞神子嗣 variants).
 * 步离战首•呼雷 is NOT here: its family is already modelled natively in enemies.ts (wolves, Moon Rage, AI cycles).
 *
 * Same conventions as the other sets:
 *  - `key` is the skill record's triggerKey; `params` is a verbatim copy of its ParamList and is
 *    checked against the crawl before the script may run.
 *  - Variants of the same family are split into separate scripts whenever the ParamLists differ;
 *    ids that share every used ParamList are merged.
 *  - Mechanics without modellable numbers (summons, forms, special stacks, split damage, arena-wide
 *    states, action delay) stay `skip` or `unmodelled` — never a guessed effect.
 *  - Every rotation below is `inferred` (the crawl has no verified AI cycles for these variants).
 */

export const SET_E: readonly BossScript[] = [
  // -------------------------------------------------------------------------------------------
  // 至黑之剑，盗火行者 — the 3-phase / 1-phase variants with their own ParamLists
  // -------------------------------------------------------------------------------------------
  {
    // 至黑之剑，盗火行者（3 階段變體 4034016）. Phase 3 adds 镣铐崩解 (Skill08) and the repeated
    // charge/attack keys Skill042 / Skill072 (empty ParamLists); those extra keys are not used.
    ids: ['4034016'],
    name: '至黑之剑，盗火行者（三階段）',
    rotation: {
      1: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'],
      2: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill04'],
      3: ['Skill08', 'Skill04'],
    },
    rotationSource: 'inferred',
    rotationNote: '同 4034010：依 AI 決策 UseSkill01（Skill01／Skill02）、UseSkill03（共祭）、UseSkill06、UseSkill05（一階段）、UseSkill04→UseSkill07（二／三階段蓄力）；三階段開場加入镣铐崩解（未建模）。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [4, 2, 0.05, 8, 0.05], shape: 'blast', main: 4, adjacent: 2,
        inferred: '前兩個參數為主目標與相鄰目標倍率；0.05／8／0.05 與【苦痛缠绕】及殘破容器相關（未建模，未使用）',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'aoe', main: 3 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.5], reason: '使【残破容器】進入【共祭】，召喚物未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [], reason: '與【残破容器】一同攻擊並吸收，召喚物未建模' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [2, 0.5, 2], shape: 'aoe', main: 2,
        inferred: '第 1 個參數 2 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [8, 0.05, 1.25], next: 'Skill07' },
      Skill07: {
        kind: 'attack', key: 'Skill07', params: [1, 0.6, 3], shape: 'aoe', main: 1,
        inferred: '第 1 個參數 1 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
      Skill08: { kind: 'skip', key: 'Skill08', params: [], reason: '進入【镣铐崩解】、召喚 4 個【残破容器】並施加【枷锁】，召喚物未建模' },
    },
    unmodelled: [
      '【残破容器】的召喚、共祭、吸收與一同攻擊（Skill03、Skill06、Skill08 為跳過回合）',
      '【苦痛缠绕】／【侵蚀】／【灾难之力】層數（Skill05／Skill07 僅計入基礎全體傷害）',
      '【永别的决绝】減傷層數、Skill042／Skill072（無參數的階段 3 重複鍵）與 SkillP01–03 天賦數值',
    ],
  },
  {
    // 至黑之剑，盗火行者（單階段變體 4034017）.
    ids: ['4034017'],
    name: '至黑之剑，盗火行者（單階段變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: '同 4034010，但全技能皆在階段 1；加入一階段的苦难與沉默的悲叹（蓄力後 Skill07）。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [4, 2, 0.05, 8, 0.04], shape: 'blast', main: 4, adjacent: 2,
        inferred: '前兩個參數為主目標與相鄰目標倍率；其餘與【苦痛缠绕】及殘破容器相關（未建模，未使用）',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'aoe', main: 3 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0], reason: '使【残破容器】進入【共祭】，召喚物未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [], reason: '與【残破容器】一同攻擊並吸收，召喚物未建模' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [2, 0.3, 2], shape: 'aoe', main: 2,
        inferred: '第 1 個參數 2 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [8, 0.05, 1.5], next: 'Skill07' },
      Skill07: {
        kind: 'attack', key: 'Skill07', params: [1, 0.5, 2], shape: 'aoe', main: 1,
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
    // 至黑之剑，盗火行者（污染 2 階段變體 4034019）. Skill04's third parameter is 2 instead of 2.5.
    ids: ['4034019'],
    name: '至黑之剑，盗火行者（污染）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'], 2: ['Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill04'] },
    rotationSource: 'inferred',
    rotationNote: '同 4034010；AI 決策多一個 UseSkill05 開場分支（黑泥強化後立刻施放苦难或沉默的悲叹），以一般二階段循環近似。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [4, 2, 0.05, 8, 0.05], shape: 'blast', main: 4, adjacent: 2,
        inferred: '前兩個參數為主目標與相鄰目標倍率；其餘與【苦痛缠绕】及殘破容器相關（未建模，未使用）',
      },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3], shape: 'aoe', main: 3 },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.5], reason: '使【残破容器】進入【共祭】，召喚物未建模' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [], reason: '與【残破容器】一同攻擊並吸收，召喚物未建模' },
      Skill05: {
        kind: 'attack', key: 'Skill05', params: [2, 1, 2], shape: 'aoe', main: 2,
        inferred: '第 1 個參數 2 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
      Skill04: { kind: 'charge', key: 'Skill04', params: [8, 0.05, 2], next: 'Skill07' },
      Skill07: {
        kind: 'attack', key: 'Skill07', params: [1, 1.6, 3], shape: 'aoe', main: 1,
        inferred: '第 1 個參數 1 為主傷害倍率（推定）；其餘為【灾难之力】相關追加段數（未建模，未使用）',
      },
    },
    unmodelled: [
      '【残破容器】的召喚、共祭、吸收與一同攻擊（Skill03、Skill06 為跳過回合）',
      '【苦痛缠绕】／【侵蚀】／【灾难之力】層數（Skill05／Skill07 僅計入基礎全體傷害）',
      'SkillP99 残火将熄（黑泥強化後立即施放苦难或沉默的悲叹）與【永别的决绝】減傷層數',
    ],
  },

  // -------------------------------------------------------------------------------------------
  // 示死祸源：深魇蝗灾 — the 3024032 / 3024033 / 3024034 variants
  // -------------------------------------------------------------------------------------------
  {
    // 3024032（三階段）: Skill06 [20, 2, 50].
    ids: ['3024032'],
    name: '示死祸源：深魇蝗灾（三階段變體）',
    rotation: { 1: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill05'], 2: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'], 3: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同 3024030：基因复制（跳過）→ 单攻／扩散／单攻 → 原始饥饿（跳過）→ 荒潮到临。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.4, 0.3], shape: 'single', main: 2.4, inferred: '第 1 個參數 2.4 為單體倍率；第 2 個 0.3 未確認（未使用）' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.4, 1.8, 0.3], shape: 'blast', main: 2.4, adjacent: 1.8, inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個 0.3 未確認（未使用）' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 0.4], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0.4 未確認（未使用）' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.5, 0.5, 2, 2], reason: '進入【基因复制】、召喚【幼蛰虫】與【速效进化】／【天敌】未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3, 0.5], shape: 'aoe', main: 3, inferred: '第 1 個參數 3 為全體倍率；第 2 個 0.5 與【侵蚀】回復相關（未建模，未使用）' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [20, 2, 50], reason: '使召喚的【幼蛰虫】速度提高（參數 20／2／50 未使用），召喚物未建模' },
    },
    unmodelled: ['【基因复制】與召喚【幼蛰虫】、【速效进化】／【天敌】', '【侵蚀】', '【死灭本能】與 3024032 的第三個 Skill06 參數', 'Skill01Pre'],
  },
  {
    // 3024033（完整三階段）: Skill01 [2, 0.3], Skill02 [2.4, 1.5, 0.3], Skill06 [30, 2, 60].
    ids: ['3024033'],
    name: '示死祸源：深魇蝗灾（完整）',
    rotation: { 1: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill05'], 2: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'], 3: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同 3024030：基因复制（跳過）→ 单攻／扩散／单攻 → 原始饥饿（跳過）→ 荒潮到临。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2, 0.3], shape: 'single', main: 2, inferred: '第 1 個參數 2 為單體倍率；第 2 個 0.3 未確認（未使用）' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.4, 1.5, 0.3], shape: 'blast', main: 2.4, adjacent: 1.5, inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個 0.3 未確認（未使用）' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 0.4], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0.4 未確認（未使用）' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.5, 0.5, 2, 2], reason: '進入【基因复制】、召喚【幼蛰虫】與【速效进化】／【天敌】未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3, 0.5], shape: 'aoe', main: 3, inferred: '第 1 個參數 3 為全體倍率；第 2 個 0.5 與【侵蚀】回復相關（未建模，未使用）' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [30, 2, 60], reason: '使召喚的【幼蛰虫】速度提高（參數 30／2／60 未使用），召喚物未建模' },
    },
    unmodelled: ['【基因复制】與召喚【幼蛰虫】、【速效进化】／【天敌】', '【侵蚀】', '【死灭本能】與 3024033 的第三個 Skill06 參數', 'Skill01Pre'],
  },
  {
    // 3024034（單階段）：Skill04 [0.5, 4, 2, 2], Skill06 [20, 2]；另有 PassiveSkill04 暗噬。
    ids: ['3024034'],
    name: '示死祸源：深魇蝗灾（單階段變體）',
    rotation: { 1: ['Skill04', 'Skill01', 'Skill02', 'Skill03', 'Skill06', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同 3024030；單階段，Skill04 的第二參數（4）與其他變體不同。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.4, 0.3], shape: 'single', main: 2.4, inferred: '第 1 個參數 2.4 為單體倍率；第 2 個 0.3 未確認（未使用）' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.4, 1.8, 0.3], shape: 'blast', main: 2.4, adjacent: 1.8, inferred: '前兩個參數為主目標與相鄰目標倍率；第 3 個 0.3 未確認（未使用）' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 0.4], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0.4 未確認（未使用）' },
      Skill04: { kind: 'skip', key: 'Skill04', params: [0.5, 4, 2, 2], reason: '進入【基因复制】並召喚【幼蛰虫】（含【暗噬】／【梦魇庇护】），召喚物未建模' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3, 0.5], shape: 'aoe', main: 3, inferred: '第 1 個參數 3 為全體倍率；第 2 個 0.5 與【侵蚀】回復相關（未建模，未使用）' },
      Skill06: { kind: 'skip', key: 'Skill06', params: [20, 2], reason: '使召喚的【幼蛰虫】速度提高（參數 20／2 未使用），召喚物未建模' },
    },
    unmodelled: ['【基因复制】與召喚【幼蛰虫】', '【暗噬】／【梦魇庇护】與韧性無法被削減', '【死灭本能】與 Skill01Pre'],
  },

  // -------------------------------------------------------------------------------------------
  // 天谴先锋（吸收相鄰目標的變體 4013011／401301101）
  // -------------------------------------------------------------------------------------------
  {
    // 4013011 / 401301101: Skill03 carries [66000, 1100, 800]; the rest matches 4013010.
    ids: ['4013011', '401301101'],
    name: '天谴先锋（吸收變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: '同 4013010：左右橫掃後蓄力、下回合施放被全體平均分攤的沉溺。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [2.8], shape: 'sweep', edge: 'left', main: 2.8 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.8], shape: 'sweep', edge: 'right', main: 2.8 },
      Skill03: { kind: 'charge', key: 'Skill03', params: [66000, 1100, 800], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [12, 1.2, 4, 2], shape: 'split', main: 12,
        inferred: '第 1 個參數 12 為全體平均分攤的總倍率（每個目標 12／目標數，削韌取記錄值 20）；【易伤】與參數 1.2／4／2 的對應未確認，未施加',
      },
    },
    unmodelled: ['【战甲】與其恢復', 'Skill03 的 [66000, 1100, 800] 與吸收相鄰目標相關（未使用）', 'Skill04 的【易伤】效果與 Skill05 召喚【天谴斗士】'],
  },

  // -------------------------------------------------------------------------------------------
  // 火花大会@Official（5014016）
  // -------------------------------------------------------------------------------------------
  {
    // 5014016: single-phase variant whose Skill03 has a seventh parameter (10).
    ids: ['5014016'],
    name: '火花大会@Official（單階段變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: '同 5014010：單體→全體→抬你上麦（连麦PK，跳過回合）循環。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3.5], shape: 'single', main: 3.5 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3.5], shape: 'aoe', main: 3.5 },
      Skill03: {
        kind: 'skip', key: 'Skill03', params: [0.6, 0, 4, 0.3, 0.6, 0.3, 10],
        reason: '開啟【连麦PK】（副戰場、倒计时、输出端、人气值；第 7 個參數 10 未對應），副戰場機制未建模',
      },
    },
    unmodelled: ['【连麦PK】與副戰場', '【粉丝的狂欢】、【观众涌入】、弹幕满载與开始控评', '永恒剧目（主／副戰場的韧性保護與減傷）'],
  },

  // -------------------------------------------------------------------------------------------
  // 合金机铠•帕姆王（三階段 5014021、單階段 5014025）
  // -------------------------------------------------------------------------------------------
  {
    // 5014021（三階段）: Skill02 [2.7, 3], Skill03 [0.2, 2, 0.15, 0.1, 2, 0.25], Skill06 [3.5, 8].
    ids: ['5014021'],
    name: '合金机铠•帕姆王（三階段）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'], 2: ['Skill01', 'Skill02', 'Skill03', 'Skill05'], 3: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同 5014020：一階段的單體／全體／高溫消毒；二階段加入蓄力（值日准备中…→饱和式大扫除！）；三階段再加入强效肥皂泡。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3, 0], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0 未使用' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [2.7, 3], shape: 'aoe', main: 2.7, grant: { punchlines: 3 }, inferred: '第 1 個參數 2.7 為全體倍率；第 2 個 3 為笑點（文本未寫數量，推定）' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.2, 2, 0.15, 0.1, 2, 0.25], reason: '【蒸汽洗涤】／【长效抗菌】的狀態與層數未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [1.5, 1, 0.02, 5, 2, 1], shape: 'aoe', main: 1.5, inferred: '第 1 個參數 1.5 為全體倍率；其餘與【劳动最快乐！】及笑點相關（無法辨識笑點數量，未使用）' },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [3.5, 8], shape: 'aoe', main: 3.5, grant: { punchlines: 8 }, inferred: '第 1 個參數 3.5 為全體倍率；第 2 個 8 為笑點（文本未寫數量，推定）' },
    },
    unmodelled: ['【蒸汽洗涤】與【长效抗菌】層數', '【摩拳擦掌】的【弱点无效】與韌性保護', '【劳动最快乐！】與笑點（Skill04）', '會場秩序維持與合金保姆'],
  },
  {
    // 5014025（單階段，強化抗菌變體）: Skill03 [0.3, 0.99, 0.0025000002, 24, 1, 3]; Skill04 [1.5, 1, 0.01, 5, 2, 1].
    ids: ['5014025'],
    name: '合金机铠•帕姆王（單階段變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05'] },
    rotationSource: 'inferred',
    rotationNote: '同 5014023：單體→全體→高溫消毒→肥皂泡→蓄力（饱和式大扫除！）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3, 0], shape: 'single', main: 3, inferred: '第 1 個參數 3 為單體倍率；第 2 個 0 未使用' },
      Skill02: { kind: 'attack', key: 'Skill02', params: [3, 3], shape: 'aoe', main: 3, grant: { punchlines: 3 }, inferred: '第 1 個參數 3 為全體倍率；第 2 個 3 為笑點（文本未寫數量，推定）' },
      Skill03: { kind: 'skip', key: 'Skill03', params: [0.3, 0.99, 0.0025000002, 24, 1, 3], reason: '【蒸汽洗涤】與韌性保護／【长效抗菌】層數未建模（參數 0.0025000002 等未使用）' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [1.5, 1, 0.01, 5, 2, 1], shape: 'aoe', main: 1.5, inferred: '第 1 個參數 1.5 為全體倍率；其餘與【劳动最快乐！】及笑點相關（無法辨識笑點數量，未使用）' },
      Skill05: { kind: 'charge', key: 'Skill05', params: [], next: 'Skill06' },
      Skill06: { kind: 'attack', key: 'Skill06', params: [5, 8], shape: 'aoe', main: 5, grant: { punchlines: 8 }, inferred: '第 1 個參數 5 為全體倍率；第 2 個 8 為笑點（文本未寫數量，推定）' },
    },
    unmodelled: ['【蒸汽洗涤】與【长效抗菌】層數、韌性保護', '【劳动最快乐！】與笑點（Skill04）', '合金保姆'],
  },

  // -------------------------------------------------------------------------------------------
  // 乐变化天人•终（MinionLv2 5022020）
  // -------------------------------------------------------------------------------------------
  {
    // 5022020: the MinionLv2 乐变化天人•终 with its own numbers (Skill01 [3], Skill02 [1,...], Skill04 [3, 0.3, 1]).
    ids: ['5022020'],
    name: '乐变化天人•终（小怪變體）',
    rotation: { 1: ['Skill01', 'Skill02', 'Skill03'] },
    rotationSource: 'inferred',
    rotationNote: '同 5023010：單體狂喜吐息、弹射欢乐笑语、笑蕾（蓄力）→极乐螺旋。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: {
        kind: 'attack', key: 'Skill02', params: [1, 0.5, 0.35, 0.7], shape: 'bounce', hits: 4, main: 1,
        inferred: '第 1 個參數 1 為每段倍率；段數取 4（推定）；第 2–4 個參數未確認（未使用）',
      },
      Skill03: { kind: 'charge', key: 'Skill03', params: [], next: 'Skill04' },
      Skill04: {
        kind: 'attack', key: 'Skill04', params: [3, 0.3, 1], shape: 'aoe', main: 3,
        inferred: '第 1 個參數 3 為全體倍率；其餘為【极乐】相關（行動延後／扣戰技點，未建模）',
      },
    },
    unmodelled: ['【极乐】與极乐螺旋的移除／延後／扣戰技點', '欢乐笑语每段施加【极乐】的概率与段數（4 段為推定）', '其他【乐变化天人】一同施放欢乐笑语'],
  },

  // -------------------------------------------------------------------------------------------
  // 吞神子嗣（5023021、5023022）
  // -------------------------------------------------------------------------------------------
  {
    // 5023021: Skill01 [1.5] (no DEF down), Skill02 [0.25, 501, 6, 0.5], Skill04 [2].
    ids: ['5023021'],
    name: '吞神子嗣（變體一）',
    rotation: { 1: ['Skill01', 'Skill04', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: '同 5023020：單體暴食祭→全體群兽的飨宴→生贽的饱食（【吞噬】，跳過回合）。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [1.5], shape: 'single', main: 1.5 },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.25, 501, 6, 0.5], reason: '施加【吞噬】（奪取攻擊力）與其解除／反芻機制未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [2], shape: 'aoe', main: 2 },
    },
    unmodelled: ['【吞噬】與【神圣反刍】', '赎愆祭（Skill03）', 'Skill02 參數 [0.25, 501, 6, 0.5] 未使用'],
  },
  {
    // 5023022（错误變體）: Skill01 [2, 0.8, 0.2, 1], Skill02 [0.8, 1, 2000, 6, 0.5], Skill04 [2.4].
    ids: ['5023022'],
    name: '吞神子嗣（錯誤變體）',
    rotation: { 1: ['Skill01', 'Skill04', 'Skill02'] },
    rotationSource: 'inferred',
    rotationNote: '同 5023020：單體暴食祭（降防）→全體群兽的飨宴→生贽的饱食（跳過）。',
    skills: {
      Skill01: {
        kind: 'attack', key: 'Skill01', params: [2, 0.8, 0.2, 1], shape: 'single', main: 2,
        debuffs: [{ id: 'enemy:glutton:def-down', name: '防御力降低', turns: 1, chance: 0.8, stats: { DEF_P: -0.2 } }],
        inferred: '第 1 個參數 2 為倍率；第 2 個 0.8 推定為基礎機率、第 3 個 0.2 為防禦力降低、第 4 個 1 為 1 回合（推定）',
      },
      Skill02: { kind: 'skip', key: 'Skill02', params: [0.8, 1, 2000, 6, 0.5], reason: '施加【吞噬】與其解除／反芻機制未建模' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [2.4], shape: 'aoe', main: 2.4 },
    },
    unmodelled: ['【吞噬】與【神圣反刍】', '赎愆祭（Skill03）', 'Skill02 參數 [0.8, 1, 2000, 6, 0.5] 未使用'],
  },
];
