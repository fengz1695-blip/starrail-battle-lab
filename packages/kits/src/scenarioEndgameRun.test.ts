import { describe, expect, it } from 'vitest';
import { advance, autoDriver, getStats } from '../../engine/src/index.ts';
import { loadScenarioCatalog, type ScenarioMode, type ScenarioSeason } from '../../data/src/index.ts';
import {
  createSimulation,
  fictionGauges,
  mocGauges,
  PEAK_HARD_KEY,
  peakChain,
  peakSelection,
  scenarioCycleLimit,
  STALWART_STATUS_ID,
  type EnemyConfig,
  type ScenarioConfig,
  type SimConfig,
} from './index.ts';

/**
 * Whole-battle runs of a crawled season of every mode with real character kits: the mechanics must
 * survive ordinary play (follow-ups, wave changes, cycle boundaries) and their readouts must move.
 */

const NORMAL = '1002011';
const BOSS = '1004010';
const DOOM_BOSS = '401401304';
const TEAM: SimConfig['team'] = ['1101', '1102', '1103', '1104'].map((characterId) => ({ characterId, technique: false }));
/** A sturdy, harmlessly weak line-up: the battle lasts for its action value, not for the enemies' damage. */
const STURDY = (hpMult: number, lead = BOSS): EnemyConfig[] => [
  { enemyId: lead, level: 80, hpMult, atkMult: 0.05 },
  { enemyId: NORMAL, level: 80, hpMult, count: 2, atkMult: 0.05 },
];

async function seasonOf(mode: ScenarioMode, id: string): Promise<ScenarioSeason> {
  return (await loadScenarioCatalog())[mode].find((season) => season.id === id)!;
}

/** Runs the battle with the auto driver until it ends; returns the battle for inspection. */
function play(scenario: ScenarioConfig, enemies: EnemyConfig[], maxAv = 420) {
  const b = createSimulation({ team: TEAM, enemies, scenario }, { log: false, maxSteps: 3000, maxAv });
  const driver = autoDriver();
  for (let n = 0; n < 3000; n++) {
    if (advance(b, driver).kind === 'done') break;
  }
  expect(b.st.outcome).toBeDefined();
  return b;
}

const enemyIndex = (b: ReturnType<typeof createSimulation>, id: string): number => b.defs.findIndex((def) => def.key.startsWith(`enemy:${id}:`));

describe('end-to-end: crawled seasons under the auto driver', () => {
  it('Memory of Chaos #1037: basics feed 記憶紊流 and every cycle opens with a volley', async () => {
    const season = await seasonOf('moc', '1037');
    const scenario: ScenarioConfig = { mode: 'moc', seasonId: season.id, stageId: season.stages[0].key, effects: season.effects };
    const b = play(scenario, STURDY(60));
    const state = mocGauges(b.ctx)!;
    expect(state.cap).toBe(15);
    // 420 AV of play crosses two cycle boundaries; whatever segments basics added are fired at each.
    expect(b.st.cyclesUsed).toBeGreaterThanOrEqual(2);
    expect(state.volleys).toBeGreaterThanOrEqual(1);
    expect(b.st.log.length).toBe(0);
    expect(scenarioCycleLimit(scenario)?.maxCycles).toBe(30);
  });

  it('Pure Fiction #2029: hits and kills fill 戰意值 and 爆裂 detonates in ordinary play', async () => {
    const season = await seasonOf('fiction', '2029');
    const scenario: ScenarioConfig = { mode: 'fiction', seasonId: season.id, stageId: season.stages[0].key, effects: season.effects };
    const b = play(scenario, [
      { enemyId: NORMAL, level: 80, hpMult: 4, count: 5, wave: 0 },
      { enemyId: NORMAL, level: 80, hpMult: 4, count: 5, wave: 1 },
    ]);
    const state = fictionGauges(b.ctx)!;
    expect(state.gaugeMax).toBe(100);
    expect(state.gauge + state.reflow + state.fevers * 100).toBeGreaterThan(0);
    expect(state.bursts).toBeGreaterThan(0);
    // The stage's TurnLimit stops the clock rather than losing the challenge.
    if (b.st.outcomeReason.includes('輪數上限')) expect(b.st.outcome).toBe('limit');
  });

  it('Apocalyptic Shadow #3024: the stage bosses open with 【堅防守備】, other enemies without it', async () => {
    const season = await seasonOf('doom', '3024');
    const scenario: ScenarioConfig = { mode: 'doom', seasonId: season.id, stageId: season.stages[0].key, effects: season.effects };
    const b = createSimulation({ team: TEAM, enemies: STURDY(60, DOOM_BOSS), scenario }, { log: false });
    const holder = enemyIndex(b, DOOM_BOSS);
    expect(b.defs[holder].key).toContain(DOOM_BOSS);
    // battleStart ran inside createSimulation: every deployed holder shows the guard until it is broken.
    expect(b.ctx.status(holder, STALWART_STATUS_ID)?.name).toBe('堅防守備');
    expect(getStats(b, holder).DMG_REDUCTION ?? 0).toBeGreaterThanOrEqual(0.5);
    expect(b.ctx.status(enemyIndex(b, NORMAL), STALWART_STATUS_ID)).toBeUndefined();
    play(scenario, STURDY(60, DOOM_BOSS));
  });

  it('Anomaly Arbitration #12: the king level applies its mechanics at the start and the 絕境 run ends at its cycle limit', async () => {
    const season = await seasonOf('peak', '12');
    const king = season.stages.at(-2)!.key;
    expect(peakChain(peakSelection({ mode: 'peak', seasonId: season.id, stageId: king })!)).toEqual([1201, 1202, 1203, 1204]);
    const scenario: ScenarioConfig = { mode: 'peak', seasonId: season.id, stageId: king, effects: season.effects };
    const b = createSimulation({ team: TEAM, enemies: STURDY(60), scenario }, { log: false });
    // 残秽: every character lost half of their max HP when the battle started.
    for (let i = 0; i < TEAM.length; i++) expect(b.st.units[i].hp).toBeCloseTo(b.st.units[i].maxHp * 0.5, 6);

    const hard: ScenarioConfig = { ...scenario, stageId: PEAK_HARD_KEY };
    expect(scenarioCycleLimit(hard)).toEqual({ maxCycles: 2, outcome: 'lose' });
    const run = play(hard, STURDY(500));
    expect(run.st.outcome).toBe('lose');
    expect(run.st.outcomeReason).toContain('輪數上限 2');
  });
});
