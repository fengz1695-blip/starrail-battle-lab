import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set G — 乘間抵隙的煽動者.
 *
 * The source AI profile and skill links are matched/complete, but its decisions are predicate-based
 * and do not expose an executable ordered cycle. The rotation therefore remains explicitly inferred.
 * Lotus summons use the exact source summon IDs; their cooperation abilities, Destruction Lotus guard / life-curse,
 * and mutually exclusive death blessings are modelled. Independent Lotus AI, death resource / boss-damage effects,
 * difficulty-3 form-transition healing and the phase-2 lock / variable finisher remain follow-up work; the difficulty-4 phase-2 Lotus Max HP bonus is modelled.
 */
export const SET_G: readonly BossScript[] = [
  {
    ids: ['801502204'],
    name: '乘間抵隙的煽動者',
    rotation: {
      1: ['Skill01', 'Skill02', 'Skill03', 'Skill04', 'Skill05', 'Skill06', 'Skill07', 'Skill08'],
      2: ['Skill09', 'Skill10', 'Skill11', 'Skill12', 'Skill13', 'Skill14'],
    },
    rotationSource: 'inferred',
    rotationNote: 'AI Profile matched 且 AI Skill Link complete，但原始 Decision 為條件式 Predicate，沒有可驗證的有序循環；此處只依技能描述與兩階段 PhaseList 建立可執行的推定序列，不將 Decision weight 解讀為機率或行動順序。',
    skills: {
      Skill01: { kind: 'attack', key: 'Skill01', params: [3], shape: 'single', main: 3 },
      Skill02: { kind: 'attack', key: 'Skill02', params: [1.5], shape: 'aoe', main: 1.5, inferred: '單一參數按全體風傷倍率解讀。' },
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 0.1, 5], shape: 'single', main: 3, delay: 0.1, cooperate: [{ summonId: '8012204', ability: 'lotus-cooperate' }], inferred: '第 1 個參數 3 為單體風傷倍率；第 2 個 0.1 為受擊目標行動延後 10%；第 3 個 5 未映射。已接通豐饒玄蓮「不生」協同入口。' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [3, 0.1, 0.25, 2, 1.5], shape: 'single', main: 3, delay: 0.1, cooperate: [{ summonId: '8012214', ability: 'lotus-cooperate' }], inferred: '第 1 個參數 3 為單體雷傷倍率；第 2 個 0.1 為受擊目標行動延後 10%；其餘參數未映射。已接通破滅玄蓮協同入口；噬命生命上限效果已建模，持續時間與命中參數映射仍待確認。' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3], shape: 'single', main: 3 },
      Skill06: { kind: 'attack', key: 'Skill06', params: [3.5], shape: 'aoe', main: 3.5, inferred: '單一參數按全體風傷倍率解讀；切換豐饒形態的狀態與被動效果未建模。' },
      Skill07: { kind: 'attack', key: 'Skill07', params: [4], shape: 'aoe', main: 4, inferred: '單一參數按全體雷傷倍率解讀；切換毀滅形態的狀態與被動效果未建模。' },
      Skill08: { kind: 'summon', key: 'Skill08', params: [], summonIds: ['8012204', '8012214'] },
      Skill09: { kind: 'attack', key: 'Skill09', params: [2.5, 1.5], shape: 'blast', main: 2.5, adjacent: 1.5 },
      Skill10: { kind: 'attack', key: 'Skill10', params: [2.5], shape: 'aoe', main: 2.5 },
      Skill11: { kind: 'summon', key: 'Skill11', params: [], summonIds: ['8012204', '8012214'] },
      Skill12: { kind: 'attack', key: 'Skill12', params: [2.5, 0.1, 5], shape: 'aoe', main: 2.5, delay: 0.1, cooperate: [{ summonId: '8012204', ability: 'lotus-cooperate' }, { summonId: '8012214', ability: 'lotus-cooperate' }], inferred: '第 1 個參數 2.5 為全體虛數傷害倍率；第 2 個 0.1 為全體行動延後 10%；第 3 個 5 未映射。已接通兩種玄蓮協同入口。' },
      Skill13: { kind: 'skip', key: 'Skill13', params: [2], reason: '鎖定全體並命令玄蓮下次行動施放萬劫不復；本技能 extraEffectIds／modifierList 均為空，現有同名鎖定狀態屬舊版 Huanlong Part，沒有新原型連結；ParamList [2] 也未證實為持續回合。' },
      Skill14: { kind: 'skip', key: 'Skill14', params: [5.5, 5.5, 6, 6], reason: '傷害依被鎖定目標數變化；目前缺少可驗證的鎖定狀態、玄蓮下次行動命令通道及目標數倍率映射，不能將四個參數猜成固定倍率。' },
    },
    unmodelled: [
      '難度 3「枯木逢春」的一階段形態切換治療及其他尚未映射的形態被動；難度 4「空花陽焰」已在末日幻影 stageId 30034／30064／30134 的第二階段對玄蓮套用生命上限 +20%。玄蓮死亡時提升的豐饒／毀滅增益已接入。',
      '玄蓮獨立行動 AI、破滅玄蓮噬命持續時間／命中參數映射；豐饒玄蓮死亡後的全隊能量恢復與對本體固定傷害、破滅玄蓮死亡後的全隊治療與對本體固定傷害仍待可靠參數映射。兩種死亡增益已接入且依首次擊倒類型互斥。',
      '第二階段空劫鎖定、玄蓮下次行動施放萬劫不復，以及按鎖定目標數變化的傷害；新技能沒有狀態 modifier 連結，舊版同名鎖定狀態不可直接沿用，ParamList [2] 與 [5.5,5.5,6,6] 的欄位語意仍待證實',
      'AI Decision predicate 的實際條件、冷卻與權重語意；目前 rotation 仍為推定',
    ],
  },
];
