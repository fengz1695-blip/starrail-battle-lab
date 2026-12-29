/**
 * Download the character, light-cone and relic configuration tables from
 * Dimbreath/TurnBasedGameData — the same ExcelOutput data that private-server emulators load.
 *
 * Tables cover:
 *   characters   AvatarConfig / AvatarConfigEnhanced / AvatarPromotionConfig /
 *                AvatarSkillConfig / AvatarSkillTreeConfig / AvatarRankConfig /
 *                AvatarEnhancedSkill / AvatarEnhancedSkillTree /
 *                AvatarServantConfig / AvatarServantSkillConfig
 *   light cones  EquipmentConfig / EquipmentPromotionConfig / EquipmentSkillConfig
 *   relics       RelicConfig / RelicSetConfig / RelicSetSkillConfig / RelicSetBonusValue /
 *                RelicMainAffixConfig / RelicSubAffixConfig
 *   statuses     StatusConfig
 *   Elation      ElationSkill / ElationBattleConstCommon / ElationBasicLevelDamage /
 *                ElationBattleLevel / ElationBattleModifiedAvatar
 *   monsters     MonsterStatusConfig / MonsterStatusResistanceType / MonsterDamageResistanceType /
 *                MonsterUniqueConfig / MonsterSkillUniqueConfig / MonsterTemplateUniqueConfig /
 *                MonsterAtlasExtraPhase / MonsterAtlasExtraPhases / MonsterGuideSkillText
 *   stages       HardLevelGroup / EliteGroup / DifficultyAdjustmentStage / StageConfig
 *   modes        MazeSkill / AvatarMazeBuff / AvatarDefaultMazeBuff / StageInvasionConfig
 *   text         TextMapCHS / TextMapCHT (the tables' uint64 {Hash} fields resolve here)
 *
 * Same git transport as enemy-skills and endgame (rationale and shared helpers in
 * tools/lib/dimbreath.ts): a blobless shallow clone, one `git sparse-checkout` batch, and
 * `git ls-tree` blob-id verification per file.
 *
 * Usage: node tools/crawl/dimbreath-excel.ts [commit] [--latest] [--refresh]
 *   (no argument)  stay on the revision already in the manifest; newest commit on main otherwise
 *   <commit>       full commit SHA to move to
 *   --latest       resolve the newest commit on main
 *   --refresh      re-copy files even when the cached copy still matches the manifest
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DIMBREATH_GIT_URL, DIMBREATH_LICENSE, DIMBREATH_PROJECT_URL, DIMBREATH_SOURCE, SHA_PATTERN, cloneIfMissing, remoteHead, runGit, treeShas } from '../lib/dimbreath.ts';
import { gitBlobSha } from '../lib/hash.ts';
import { isFresh, type ProvenanceEntry, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { rawDir } from '../lib/paths.ts';

const TABLES = [
  // characters
  'ExcelOutput/AvatarConfig.json',
  'ExcelOutput/AvatarConfigEnhanced.json',
  'ExcelOutput/AvatarPromotionConfig.json',
  'ExcelOutput/AvatarSkillConfig.json',
  'ExcelOutput/AvatarSkillTreeConfig.json',
  'ExcelOutput/AvatarRankConfig.json',
  'ExcelOutput/AvatarEnhancedSkill.json',
  'ExcelOutput/AvatarEnhancedSkillTree.json',
  'ExcelOutput/AvatarServantConfig.json',
  'ExcelOutput/AvatarServantSkillConfig.json',
  // light cones
  'ExcelOutput/EquipmentConfig.json',
  'ExcelOutput/EquipmentPromotionConfig.json',
  'ExcelOutput/EquipmentSkillConfig.json',
  // relics
  'ExcelOutput/RelicConfig.json',
  'ExcelOutput/RelicSetConfig.json',
  'ExcelOutput/RelicSetSkillConfig.json',
  'ExcelOutput/RelicSetBonusValue.json',
  'ExcelOutput/RelicMainAffixConfig.json',
  'ExcelOutput/RelicSubAffixConfig.json',
  // statuses and localized text for the {Hash} references above
  'ExcelOutput/StatusConfig.json',
  // Elation (歡愉) mechanics: skill rows, level scaling, Aha/punchline constants
  'ExcelOutput/ElationSkill.json',
  'ExcelOutput/ElationBattleConstCommon.json',
  'ExcelOutput/ElationBasicLevelDamage.json',
  'ExcelOutput/ElationBattleLevel.json',
  'ExcelOutput/ElationBattleModifiedAvatar.json',
  // monster statuses, resistances, unique mechanics, extra phases and official guide text
  'ExcelOutput/MonsterStatusConfig.json',
  'ExcelOutput/MonsterStatusResistanceType.json',
  'ExcelOutput/MonsterDamageResistanceType.json',
  'ExcelOutput/MonsterUniqueConfig.json',
  'ExcelOutput/MonsterSkillUniqueConfig.json',
  'ExcelOutput/MonsterTemplateUniqueConfig.json',
  'ExcelOutput/MonsterAtlasExtraPhase.json',
  'ExcelOutput/MonsterAtlasExtraPhases.json',
  'ExcelOutput/MonsterGuideSkillText.json',
  // level scaling, elite modifiers, difficulty adjustments and stage lineups
  'ExcelOutput/HardLevelGroup.json',
  'ExcelOutput/EliteGroup.json',
  'ExcelOutput/DifficultyAdjustmentStage.json',
  'ExcelOutput/StageConfig.json',
  // mode buffs and skills (endgame / simulated universe effects)
  'ExcelOutput/MazeSkill.json',
  'ExcelOutput/AvatarMazeBuff.json',
  'ExcelOutput/AvatarDefaultMazeBuff.json',
  'ExcelOutput/StageInvasionConfig.json',
  'TextMap/TextMapCHS.json',
  'TextMap/TextMapCHT.json',
] as const;

function main(): void {
  const baseDir = rawDir('dimbreath');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, { source: DIMBREATH_SOURCE, license: DIMBREATH_LICENSE });
  const args = process.argv.slice(2);
  const refresh = args.includes('--refresh');

  let revision = args.find((arg) => !arg.startsWith('--')) ?? '';
  if (!revision) {
    // Same pinning rule as the other Dimbreath crawls: an interrupted crawl resumes on its revision.
    const pinned = manifest.revision ?? '';
    revision = args.includes('--latest') || !SHA_PATTERN.test(pinned) ? remoteHead() : pinned;
  }
  if (!SHA_PATTERN.test(revision)) throw new Error(`Could not resolve a full commit SHA (got ${revision || 'none'})`);

  const repoDir = path.join(baseDir, 'repo');
  cloneIfMissing(repoDir);
  if (runGit(['-C', repoDir, 'rev-parse', 'HEAD']) !== revision) {
    runGit(['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', revision]);
  }
  // Patterns before checkout: a plain checkout of this repository would pull every blob in it.
  runGit(['-C', repoDir, 'sparse-checkout', 'set', '--no-cone', ...TABLES.map((file) => `/${file}`)]);
  runGit(['-C', repoDir, 'checkout', '--quiet', '--detach', revision]);
  console.log(`[dimbreath-excel] git checkout ${revision.slice(0, 12)}: ${TABLES.length} character / light-cone / relic tables`);

  const revisionDir = path.join(baseDir, revision);
  mkdirSync(revisionDir, { recursive: true });
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const shas = treeShas(repoDir, revision, [...TABLES]);

  /** Verify a checked-out file against its tree entry, then copy it into the revision folder. */
  const take = (relative: string): 'fresh' | 'copied' | 'missing' => {
    const target = path.join(revisionDir, relative);
    const manifestKey = path.relative(baseDir, target).split(path.sep).join('/');
    const cached: ProvenanceEntry | undefined = byFile.get(manifestKey);
    if (!refresh && cached?.gitBlobSha && isFresh(target, cached)) return 'fresh';
    const sha = shas.get(relative);
    if (!sha) return 'missing';
    const data = new Uint8Array(readFileSync(path.join(repoDir, relative)));
    const actual = gitBlobSha(data);
    if (actual !== sha) throw new Error(`hash mismatch for ${relative}: tree says ${sha}, checked out ${actual}`);
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (!parsed || typeof parsed !== 'object') throw new Error(`Unexpected JSON root for ${relative}`);
    const entry = writeVerified(target, data, { url: `${DIMBREATH_PROJECT_URL}/-/raw/${revision}/${relative}`, servedBy: DIMBREATH_GIT_URL, gitBlobSha: sha, relativeTo: baseDir });
    recordEntries(manifest, [entry]);
    byFile.set(manifestKey, entry);
    return 'copied';
  };

  const results = TABLES.map((file) => take(file));
  const missing = TABLES.filter((_, index) => results[index] === 'missing');
  if (missing.length) throw new Error(`Not in the repository at ${revision.slice(0, 12)}: ${missing.join(', ')}`);

  manifest.revision = revision;
  saveManifest(manifestPath, manifest);
  const count = (result: string): number => results.filter((value) => value === result).length;
  console.log(`[dimbreath-excel] done: revision ${revision.slice(0, 12)}, fresh ${count('fresh')}, copied + blob-verified ${count('copied')}, tables ${TABLES.length}/${TABLES.length}`);
}

try {
  main();
} catch (error: unknown) {
  console.error('[dimbreath-excel] failed:', error);
  process.exitCode = 1;
}
