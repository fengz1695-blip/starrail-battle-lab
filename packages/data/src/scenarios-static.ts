// Test/data-maintenance-only synchronous catalog. The browser app should call loadScenarioCatalog()
// so the full 430+ KB scenario season file is fetched only when the UI needs it.
import scenariosJson from './generated/scenarios.json' with { type: 'json' };
import type { ScenarioMode, ScenarioSeason } from './index.ts';

export const SCENARIOS = scenariosJson.modes as unknown as Record<ScenarioMode, ScenarioSeason[]>;
