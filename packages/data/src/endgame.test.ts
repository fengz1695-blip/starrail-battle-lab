import { describe, expect, it } from 'vitest';
import { ENDGAME, getEndgameBuff, getEndgameBuffsForSeason, getEndgameStages } from './endgame.ts';

describe('generated endgame data (Dimbreath endgame-mode tables)', () => {
  it('was generated from the pinned Dimbreath crawl, not the not-crawled marker', () => {
    expect(ENDGAME.version).not.toBe('not-crawled');
    expect(ENDGAME.source.project).toContain('TurnBasedGameData');
    expect(ENDGAME.source.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(ENDGAME.buffs.length).toBeGreaterThan(0);
  });

  it('resolves MazeBuff names and params through TextMapCHS', () => {
    expect(getEndgameBuff(3030150)).toMatchObject({ name: '记忆紊流', mazeBuffType: 'Level' });
    expect(getEndgameBuff(3030150)?.params).toEqual([0.5, 1, 15, 0.12, 0.02, 0.012]);
    expect(getEndgameBuff(3030149)?.params).toEqual([5, 20]);
    expect(getEndgameBuff(3031213)).toMatchObject({ name: '战熄潮平', bindingKey: 'FantasticStory_BaseAbility_2110_BeforeFever' });
    expect(getEndgameBuff(3031213)?.params).toEqual([3, 0.35]);
    expect(getEndgameBuff(3031214)?.params).toEqual([0.3, 0.5, 0.25]);
    expect(getEndgameBuff(3110019)).toMatchObject({ name: '末法余烬', bindingKey: 'StrongChallengeEX_Environment_StageAbility_019' });
    expect(getEndgameBuff(3110019)?.params).toEqual([0.25, 0.15]);
  });

  it('keeps the peak stage-mechanic buffs that no stage MazeBuffID column references', () => {
    expect(getEndgameBuff(3033001)).toMatchObject({ name: '韧甲', bindingKey: 'ChallengePeakBattle_BaseAbility_0001' });
    expect(getEndgameBuff(3033001)?.params).toEqual([2, 0.15]);
  });

  it('keeps MoC stage cycle limits and season buff links', () => {
    const stage = getEndgameStages('moc', 1038).find((s) => s.id === 5712);
    expect(stage).toMatchObject({ groupId: 1038, mazeBuffId: 3030151, cycleLimit: 30, name: '往生莲华其十二' });
    expect(getEndgameStages('moc', '1038').length).toBe(12);
    expect(getEndgameBuffsForSeason('moc', 1038).map((b) => b.id)).toEqual([3030151]);
  });

  it('joins Pure Fiction stages with their turn/score table', () => {
    const stage = getEndgameStages('fiction', 2029).find((s) => s.id === 20294);
    expect(stage).toMatchObject({ groupId: 2029, mazeBuffId: 3031210, turnLimit: 4, clearScore: 30000 });
  });

  it('joins Apocalyptic Shadow stages with their boss monster ids', () => {
    const stage = getEndgameStages('doom', 3024).find((s) => s.id === 30244);
    expect(stage).toMatchObject({ groupId: 3024, mazeBuffId: 3110019, bossIds: [401401304, 202401604, 501401404] });
  });

  it('keeps peak levels, groups, bosses and turn-limit consts', () => {
    expect(ENDGAME.peak.levels.find((l) => l.id === 1204)).toMatchObject({ title: '将杀王棋', tags: [3033093, 3033051] });
    expect(ENDGAME.peak.groups.find((g) => g.id === 12)).toMatchObject({ bossLevelId: 1204, preLevelIds: [1201, 1202, 1203] });
    expect(ENDGAME.peak.bosses.find((b) => b.id === 1204)).toMatchObject({
      hardTitle: '将杀王棋•绝境',
      buffIds: [3033096, 3033060, 3033066],
      hardTarget: 3007,
      hardTags: [3033094, 3033052, 3033072],
    });
    expect(ENDGAME.peak.consts).toEqual({ mobTurnLimit: 6, bossTurnLimit: 6, hardBossTurnLimit: 2 });
  });

  it('returns the whole fever family of a fiction season', () => {
    const ids = getEndgameBuffsForSeason('fiction', 2029).map((b) => b.id);
    expect(ids).toEqual([3031210, 3031211, 3031212, 3031213, 3031214]);
    expect(getEndgameBuff(3031212)?.bindingKey).toBe('FantasticStory_BaseAbility_2110_BaseAddOn');
  });

  it('returns nothing for unknown seasons and buffs', () => {
    expect(getEndgameStages('moc', 999999)).toEqual([]);
    expect(getEndgameBuffsForSeason('fiction', 999999)).toEqual([]);
    expect(getEndgameBuff(999999)).toBeUndefined();
  });
});
