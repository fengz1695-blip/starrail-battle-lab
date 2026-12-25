/**
 * Build the endgame scenario table (`scenarios.json`) from the crawled per-period prerender-state
 * files (`.cache/raw/hsrtrend/seasons/<mode>/<id>.json`). Keeps only what the simulator needs:
 * per-node waves and their monster rosters (id, level, count, unit HP, multipliers, weaknesses).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { rawDir } from '../lib/paths.ts';

const MODE_ORDER = ['moc', 'fiction', 'doom', 'peak'] as const;

export function buildScenarios(): { generatedAt: string; source: string; modes: Record<string, unknown[]> } {
  const root = rawDir('hsrtrend', 'seasons');
  const modes: Record<string, unknown[]> = {};
  for (const mode of MODE_ORDER) {
    const dir = path.join(root, mode);
    const list: any[] = [];
    if (existsSync(dir)) {
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        let data: any;
        try {
          data = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
        } catch {
          continue;
        }
        const s = data?.season;
        if (!s || s.id == null) continue;
        const stages = (s.stages ?? []).map((st: any) => ({
          key: String(st.key),
          name: st.name ?? '',
          stageNo: st.stageNo ?? 0,
          isBossStage: !!st.isBossStage,
          totalHp: st.totalHp ?? 0,
          groups: (st.groups ?? []).map((g: any) => ({
            key: g.key,
            name: g.name ?? '',
            sideHp: g.sideHp ?? 0,
            waves: (g.waves ?? []).map((w: any) => ({
              waveIndex: w.waveIndex ?? 1,
              waveMultiplier: w.waveMultiplier ?? 1,
              waveHp: w.waveHp ?? 0,
              eliteGroup: w.eliteGroup ?? 1,
              hpEliteGroup: w.hpEliteGroup ?? 1,
              monsters: (w.monsters ?? []).map((m: any) => ({
                id: String(m.id),
                name: m.name ?? '',
                level: m.level ?? 85,
                count: m.count ?? 1,
                unitHp: m.unitHp ?? 0,
                hpMultiplier: m.hpMultiplier ?? 1,
                waveMultiplier: m.waveMultiplier ?? 1,
                hardLevelGroup: m.hardLevelGroup ?? 1,
                eliteGroup: m.eliteGroup ?? 1,
                spd: m.spd ?? 100,
                toughness: m.toughness ?? 0,
                weak: m.weak ?? [],
                resist: m.resist ?? [],
              })),
            })),
            invasion: g.invasion
              ? { level: g.invasion.level, ratio: g.invasion.ratio, name: g.invasion.name ?? '', desc: g.invasion.desc ?? '', totalCount: g.invasion.totalCount ?? 0 }
              : null,
          })),
        }));
        list.push({
          id: String(s.id),
          label: s.label ?? '',
          ver: s.ver ?? data.ver ?? '',
          isStar: !!s.isStar,
          hasInvasion: !!s.hasInvasion,
          effects: (s.effects ?? []).map((e: any) => ({ name: e.name ?? '', desc: e.desc ?? '' })),
          stages,
        });
      }
    }
    list.sort((a, b) => Number(b.id) - Number(a.id));
    modes[mode] = list;
  }
  return { generatedAt: new Date().toISOString(), source: 'hsr-trend.cduyzh.top prerender-state (per-season node/wave roster)', modes };
}
