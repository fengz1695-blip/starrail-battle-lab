import { describe, expect, it } from 'vitest';
import type { StatKey } from '../../engine/src/index.ts';
import type { RelicPiece, RelicLoadout } from '../../data/src/index.ts';
import { createSimulation, previewAllyStats, relicThresholdChecks, type AllyBuildConfig, type SimConfig } from './index.ts';

const planar = (setId: string, sphere: StatKey = 'HP_P', rope: StatKey = 'ATK_P', extraSubs: Partial<Record<StatKey, number>> = {}): RelicLoadout => ({
  pieces: [
    { slot: 'sphere', setId, level: 15, main: sphere, subs: Object.entries(extraSubs).map(([stat, value]) => ({ stat: stat as StatKey, value })) },
    { slot: 'rope', setId, level: 15, main: rope },
  ],
});
const info = (over: Partial<{ allyCount: number; samePathAllies: number; hasSummon: boolean; position: number; maxEnergy: number }> = {}) => ({
  allyCount: 4, samePathAllies: 0, hasSummon: false, position: 0, maxEnergy: 120, ...over,
});

describe('threshold / conditional relic checks (report)', () => {
  it('301 Space Sealing Station: SPD ≥ 120', () => {
    const cfg: AllyBuildConfig = { characterId: '1102', relics: planar('301') }; // Seele 115 SPD, no speed boots → <120
    const stats = previewAllyStats(cfg)!;
    expect(relicThresholdChecks(cfg.relics!, stats, info())).toMatchObject([{ setId: '301', met: false }]);
    const fast: AllyBuildConfig = { characterId: '1102', relics: { pieces: [...planar('301').pieces!, { slot: 'feet', setId: '108', level: 15, main: 'SPD' }] } };
    const fastStats = previewAllyStats(fast)!;
    expect(fastStats.SPD!).toBeGreaterThanOrEqual(120);
    expect(relicThresholdChecks(fast.relics!, fastStats, info())).toMatchObject([{ setId: '301', met: true }]);
  });

  it('304 Belobog: EHR ≥ 50%', () => {
    const cfg: AllyBuildConfig = { characterId: '1106', relics: planar('304', 'Ice_DMG', 'ERR', { EHR: 0.41 }) }; // Pela base EHR 0.10 + 0.41 = 0.51
    const stats = previewAllyStats(cfg)!;
    expect(stats.EHR!).toBeGreaterThanOrEqual(0.5);
    expect(relicThresholdChecks(cfg.relics!, stats, info())).toMatchObject([{ setId: '304', met: true }]);
  });

  it('310 Broken Keel: Effect RES ≥ 30%', () => {
    const cfg: AllyBuildConfig = { characterId: '1102', relics: planar('310', 'HP_P', 'ERR', { RES: 0.19 }) }; // set RES 10% + 19% = 29% < 30% → false
    const stats = previewAllyStats(cfg)!;
    expect(relicThresholdChecks(cfg.relics!, stats, info())).toMatchObject([{ setId: '310', met: false }]);
    const cfg2: AllyBuildConfig = { characterId: '1102', relics: planar('310', 'HP_P', 'ERR', { RES: 0.31 }) };
    const stats2 = previewAllyStats(cfg2)!;
    expect(relicThresholdChecks(cfg2.relics!, stats2, info())).toMatchObject([{ setId: '310', met: true }]);
  });

  it('314 Izumo: same-path teammate; 317 Lushaka: not position 1; 318 BananAmusement: summon; 321 ally count; 328 max energy', () => {
    const seele314: AllyBuildConfig = { characterId: '1102', relics: planar('314') };
    const s314 = previewAllyStats(seele314)!;
    expect(relicThresholdChecks(seele314.relics!, s314, info({ samePathAllies: 1 }))).toMatchObject([{ setId: '314', met: true }]);
    expect(relicThresholdChecks(seele314.relics!, s314, info({ samePathAllies: 0 }))).toMatchObject([{ setId: '314', met: false }]);

    const seele317: AllyBuildConfig = { characterId: '1102', relics: planar('317') };
    const s317 = previewAllyStats(seele317)!;
    expect(relicThresholdChecks(seele317.relics!, s317, info({ position: 0 }))).toMatchObject([{ setId: '317', met: false }]);
    expect(relicThresholdChecks(seele317.relics!, s317, info({ position: 2 }))).toMatchObject([{ setId: '317', met: true }]);

    const seele318: AllyBuildConfig = { characterId: '1102', relics: planar('318') };
    const s318 = previewAllyStats(seele318)!;
    expect(relicThresholdChecks(seele318.relics!, s318, info({ hasSummon: true }))).toMatchObject([{ setId: '318', met: true }]);

    const seele321: AllyBuildConfig = { characterId: '1102', relics: planar('321') };
    const s321 = previewAllyStats(seele321)!;
    expect(relicThresholdChecks(seele321.relics!, s321, info({ allyCount: 3 }))).toMatchObject([{ setId: '321', met: true }]);
    expect(relicThresholdChecks(seele321.relics!, s321, info({ allyCount: 4 }))).toMatchObject([{ setId: '321', met: false }]);

    const seele328: AllyBuildConfig = { characterId: '1102', relics: planar('328') };
    const s328 = previewAllyStats(seele328)!;
    const r328 = relicThresholdChecks(seele328.relics!, s328, info({ maxEnergy: 240 }));
    expect(r328[0].met).toBe(true);
    expect(r328[0].detail).toContain('8.0%'); // (240-200)*0.2% = 8%
  });
});

describe('threshold effects actually change battle numbers', () => {
  it('309 Rutilant Arena: CR ≥ 70% adds +20% DMG to Basic and Skill hits', () => {
    const make = (subs: Partial<Record<StatKey, number>>) =>
      createSimulation({
        team: [{ characterId: '1102', technique: false, relics: { pieces: [...planar('309', 'Quantum_DMG', 'ATK_P', subs).pieces!, { slot: 'body', setId: '108', level: 15, main: 'CR' }] } }],
        enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1e6 }],
      }, { log: false });
    // base CR 5% + body CR 32.4% = 37.4% (<70); add 35% sub CR → 72.4% (≥70)
    const low = make({});
    const high = make({ CR: 0.35 });
    const skillLow = low.ctx.hit(0, 1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const skillHigh = high.ctx.hit(0, 1, { element: 'Quantum', kind: 'skill', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(skillHigh - skillLow).toBeCloseTo(0.2, 6);
    // the bonus applies to Basic & Skill only, not Ultimate
    const ultLow = low.ctx.hit(0, 1, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const ultHigh = high.ctx.hit(0, 1, { element: 'Quantum', kind: 'ult', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(ultHigh - ultLow).toBeCloseTo(0, 6);
  });

  it('311 Glamoth: SPD 135→+12%, SPD 160→+18% DMG', () => {
    const make = (spdSub: number) =>
      createSimulation({
        team: [{ characterId: '1102', technique: false, relics: { pieces: [...planar('311', 'Quantum_DMG', 'ATK_P', { SPD: spdSub }).pieces!, { slot: 'feet', setId: '108', level: 15, main: 'SPD' }] } }],
        enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1e6 }],
      }, { log: false });
    // Seele 115 + boots 25.032 = 140.03 (≥135, <160) → +12%; +25 SPD → 165.03 (≥160) → +18%
    const a = make(0);
    const b = make(25);
    expect(a.ctx.stats(0).SPD!).toBeGreaterThan(135);
    expect(b.ctx.stats(0).SPD!).toBeGreaterThan(160);
    const dmgA = a.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const dmgB = b.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(dmgA).toBeGreaterThanOrEqual(0.12);
    expect(dmgB - dmgA).toBeCloseTo(0.06, 6);
  });

  it('321 Lush Dreamland: a 3-ally team gets +12% DMG', () => {
    const mkCfg = (allyCount: number): SimConfig => ({
      team: Array.from({ length: allyCount }, (_, i) => ({
        characterId: '1102', technique: false,
        relics: i === 0 ? planar('321', 'Quantum_DMG', 'ATK_P') : undefined,
      })),
      enemies: [{ enemyId: '501211002', level: 85, growth: 1, hpMult: 1e6 }],
    });
    const three = createSimulation(mkCfg(3), { log: false });
    const four = createSimulation(mkCfg(4), { log: false });
    const d3 = three.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    const d4 = four.ctx.hit(0, 1, { element: 'Quantum', kind: 'basic', scaling: { ATK: 1 } })[0].breakdown.dmgBoost;
    expect(d3 - d4).toBeCloseTo(0.12, 6);
  });
});

// keep the unused import shape happy if RelicPiece type is needed later
export type _P = RelicPiece;
