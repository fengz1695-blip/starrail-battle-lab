import type { BossScript } from '../bossScript.ts';

/**
 * Behaviour scripts, set G — 乘間抵隙的煽動者.
 *
 * The source AI profile and skill links are matched/complete, but its decisions are predicate-based
 * and do not expose an executable ordered cycle. The rotation therefore remains explicitly inferred.
 * Lotus summons use the exact source summon IDs; lotus-specific passives, coordinated attacks, form bonuses,
 * and the phase-2 lock/variable finisher remain separate follow-up work.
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
      Skill03: { kind: 'attack', key: 'Skill03', params: [3, 0.1, 5], shape: 'single', main: 3, delay: 0.1, inferred: '第 1 個參數 3 為單體風傷倍率；第 2 個 0.1 依描述為受擊目標行動延後 10%；第 3 個 5 未映射至已驗證效果。玄蓮協同攻擊未建模。' },
      Skill04: { kind: 'attack', key: 'Skill04', params: [3, 0.1, 0.25, 2, 1.5], shape: 'single', main: 3, delay: 0.1, inferred: '第 1 個參數 3 為單體雷傷倍率；第 2 個 0.1 依描述為受擊目標行動延後 10%；其餘參數未映射。玄蓮協同攻擊未建模。' },
      Skill05: { kind: 'attack', key: 'Skill05', params: [3], shape: 'single', main: 3 },
      Skill06: { kind: 'attack', key: 'Skill06', params: [3.5], shape: 'aoe', main: 3.5, inferred: '單一參數按全體風傷倍率解讀；切換豐饒形態的狀態與被動效果未建模。' },
      Skill07: { kind: 'attack', key: 'Skill07', params: [4], shape: 'aoe', main: 4, inferred: '單一參數按全體雷傷倍率解讀；切換毀滅形態的狀態與被動效果未建模。' },
      Skill08: { kind: 'summon', key: 'Skill08', params: [], summonIds: ['8012204', '8012214'] },
      Skill09: { kind: 'attack', key: 'Skill09', params: [2.5, 1.5], shape: 'blast', main: 2.5, adjacent: 1.5 },
      Skill10: { kind: 'attack', key: 'Skill10', params: [2.5], shape: 'aoe', main: 2.5 },
      Skill11: { kind: 'summon', key: 'Skill11', params: [], summonIds: ['8012204', '8012214'] },
      Skill12: { kind: 'attack', key: 'Skill12', params: [2.5, 0.1, 5], shape: 'aoe', main: 2.5, delay: 0.1, inferred: '第 1 個參數 2.5 為全體虛數傷害倍率；第 2 個 0.1 依描述為全體行動延後 10%；第 3 個 5 未映射。玄蓮協同攻擊未建模。' },
      Skill13: { kind: 'skip', key: 'Skill13', params: [2], reason: '鎖定全體並排定玄蓮下次行動施放萬劫不復；鎖定標記與玄蓮行動佇列未建模。' },
      Skill14: { kind: 'skip', key: 'Skill14', params: [5.5, 5.5, 6, 6], reason: '傷害依被鎖定目標數變化；目前缺少鎖定狀態與目標數倍率映射，不能將多個參數猜成固定倍率。' },
    },
    unmodelled: [
      '豐饒／毀滅形態切換後的被動增益及形態相關狀態（PassiveSkill02／03、SkillEX）',
      '豐饒玄蓮與破滅玄蓮的獨立行動 AI、被擊破被動、固定傷害及隊伍增益等級（召喚入口已接通）',
      'Skill03／04／12 使場上可行動玄蓮協同攻擊的事件鏈',
      '第二階段空劫鎖定、玄蓮下次行動施放萬劫不復，以及按鎖定目標數變化的傷害',
      'AI Decision predicate 的實際條件、冷卻與權重語意；目前 rotation 仍為推定',
    ],
  },
];
