import { describe, expect, it } from 'vitest';
import { previewAllyStats, previewStatSources, lightConeStaticStats, type AllyBuildConfig } from './index.ts';
import { getCharacter, getLightCone } from '../../data/src/index.ts';

const piece = (slot: string, setId: string, main: string, subs: { stat: string; value: number }[] = []) =>
  ({ slot, setId, level: 15, main, subs }) as never;

const relic = (pieces: never[]) => ({ pieces });

describe('character stat calculation', () => {
  it('applies base × (1 + percent) + flat: relic/trace flat stats are not multiplied, % speed only scales base speed', () => {
    const cfg: AllyBuildConfig = {
      characterId: '1309',
      technique: false,
      lightConeId: null,
      relics: relic([
        piece('head', '125', 'HP'),
        piece('hands', '114', 'ATK'),
        piece('body', '114', 'ATK_P'),
        piece('feet', '114', 'SPD'),
        piece('sphere', '308', 'ATK_P'),
        piece('rope', '308', 'ERR'),
      ]),
    };
    const c = getCharacter('1309')!;
    const s = previewAllyStats(cfg)!;
    // ATK: base 640.332 × (1 + trace 28% + body 43.2% + sphere 43.2%) + hands 352.8
    expect(s.ATK!).toBeCloseTo(c.stats.ATK * (1 + 0.28 + 0.432 + 0.432) + 352.8, 4);
    // SPD: base 102 × (1 + Messenger 2pc 6%) + trace flat 5 + boots 25.032
    expect(s.SPD!).toBeCloseTo(c.stats.SPD * 1.06 + 5 + 25.032, 4);
    // HP: base × (1 + trace 18%) + head 705.6
    expect(s.HP!).toBeCloseTo(c.stats.HP * 1.18 + 705.6, 4);
    expect(s.DEF!).toBeCloseTo(c.stats.DEF, 6);
  });

  it('matches an in-game Lv.80 Robin panel (screenshot reference) when fed the displayed relic values', () => {
    const cfg: AllyBuildConfig = {
      characterId: '1309', technique: false, lightConeId: '23026', superimposition: 1,
      relics: relic([
        piece('head', '125', 'HP', [{ stat: 'ATK_P', value: 0.116 }, { stat: 'SPD', value: 6 }, { stat: 'CD', value: 0.058 }, { stat: 'BE', value: 0.123 }]),
        piece('hands', '114', 'ATK', [{ stat: 'ATK_P', value: 0.116 }, { stat: 'DEF_P', value: 0.054 }, { stat: 'SPD', value: 4 }, { stat: 'CR', value: 0.084 }]),
        piece('body', '114', 'ATK_P', [{ stat: 'ATK_F', value: 38 }, { stat: 'SPD', value: 9 }, { stat: 'RES', value: 0.073 }, { stat: 'BE', value: 0.058 }]),
        piece('feet', '125', 'SPD', [{ stat: 'ATK_F', value: 71 }, { stat: 'ATK_P', value: 0.034 }, { stat: 'EHR', value: 0.077 }, { stat: 'RES', value: 0.077 }]),
        piece('sphere', '308', 'ATK_P', [{ stat: 'DEF_F', value: 57 }, { stat: 'HP_P', value: 0.043 }, { stat: 'CR', value: 0.029 }, { stat: 'RES', value: 0.108 }]),
        piece('rope', '308', 'ERR', [{ stat: 'HP_F', value: 114 }, { stat: 'DEF_P', value: 0.108 }, { stat: 'SPD', value: 2 }, { stat: 'CR', value: 0.077 }]),
      ]),
    };
    const s = previewAllyStats(cfg)!;
    // Game panel: HP 3551, ATK 3538, DEF 1158, SPD 166, CR 24.1%, CD 55.8%, BE 18.1%.
    expect(s.HP!).toBeCloseTo(3551, -1);
    expect(s.ATK!).toBeCloseTo(3538, -1);
    expect(s.DEF!).toBeCloseTo(1158, -1);
    expect(s.SPD!).toBeCloseTo(166, -1);
    expect(s.CR!).toBeCloseTo(0.241, 2);
    expect(s.CD!).toBeCloseTo(0.558, 3);
    expect(s.BE!).toBeCloseTo(0.181, 3);
  });

  it('extracts unconditional light-cone stat passives (including flat speed and taunt clauses)', () => {
    const get = (id: string, s = 1) => lightConeStaticStats(getLightCone(id)!, s);
    expect(get('24003')).toEqual({ BE: 0.2 });
    expect(get('24003', 5)).toEqual({ BE: 0.4 });
    expect(get('23014')).toEqual({ CD: 0.2 });
    expect(get('23023')).toEqual({ DEF_P: 0.4 });
    expect(get('23019')).toEqual({ BE: 0.6 });
    expect(get('23011')).toEqual({ HP_P: 0.24, ERR: 0.12 });
    expect(get('23005')).toEqual({ DEF_P: 0.24, EHR: 0.24 });
    expect(get('23036')).toEqual({ SPD_F: 12 });
    expect(get('24005')).toEqual({ SPD_P: 0.06 });
    expect(get('23039')).toEqual({ HP_P: 0.18, HEAL_RECEIVED: 0.2 });
    // 23030 leads with a taunt clause, then an unconditional CRIT DMG bonus.
    expect(get('23030')).toEqual({ CD: 0.36 });
    // Conditional-only cones contribute no panel stats.
    expect(get('23004')).toEqual({});
    expect(get('23026')).toEqual({});
  });

  it('feeds light-cone static passives into the panel and exposes a per-source breakdown', () => {
    const relics = relic([piece('head', '102', 'HP'), piece('hands', '102', 'ATK'), piece('body', '102', 'ATK_P'), piece('feet', '102', 'SPD'), piece('sphere', '301', 'Lightning_DMG'), piece('rope', '301', 'ATK_P')]);
    const acheron = previewAllyStats({ characterId: '1308', technique: false, lightConeId: '24003', superimposition: 1, relics })!;
    expect(acheron.BE).toBeCloseTo(0.2, 6); // 24003 unconditional Break Effect
    const dhil = previewAllyStats({ characterId: '1213', technique: false, lightConeId: '23014', superimposition: 1, relics })!;
    expect(dhil.CD).toBeCloseTo(0.5 + 0.2, 6); // 23014 unconditional CRIT DMG
    const aventurine = previewAllyStats({ characterId: '1304', technique: false, lightConeId: '23023', superimposition: 1, relics })!;
    expect(aventurine.DEF!).toBeGreaterThan(0);

    const sources = previewStatSources({ characterId: '1308', technique: false, lightConeId: '24003', superimposition: 1, relics })!;
    expect(sources.rows.some((r) => r.label === '光錐無條件被動')).toBe(true);
    expect(sources.rows.some((r) => r.label === '套裝靜態效果')).toBe(true);
    // Effective rows add up to the panel total (including the conditional/trigger row).
    const keys = ['HP', 'ATK', 'DEF', 'SPD', 'CR', 'CD', 'ERR', 'BE', 'EHR', 'RES'] as const;
    for (const key of keys) {
      const sum = sources.rows.reduce((acc, row) => acc + (row.stats[key] ?? 0), 0);
      expect(sum).toBeCloseTo(sources.total[key] ?? 0, 4);
    }
  });
});
