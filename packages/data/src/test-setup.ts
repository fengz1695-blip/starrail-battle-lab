import { loadAllEnemySkillData } from './enemySkills-loader.ts';
import { loadAllCharacterKits } from '../../kits/src/registry.ts';

await Promise.all([loadAllEnemySkillData(), loadAllCharacterKits()]);
