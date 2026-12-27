import { loadAllEnemyData, loadAllCharacterData } from './index.ts';
import { loadAllEnemySkillData } from './enemySkills-loader.ts';
import { loadAllCharacterKits } from '../../kits/src/registry.ts';

await Promise.all([loadAllEnemySkillData(), loadAllEnemyData(), loadAllCharacterData()]);
await loadAllCharacterKits();
