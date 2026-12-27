/**
 * Download the endgame-mode configuration tables from Dimbreath/TurnBasedGameData: the per-season
 * stage lists and MazeBuff environment buffs of Memory of Chaos (Maze* tables, 记忆紊流), Pure
 * Fiction (ChallengeStory* tables, FantasticStory fever buffs), Apocalyptic Shadow (ChallengeBoss*
 * tables, 坚防守备) and Anomaly Arbitration (ChallengePeak* tables), plus StageInvasionBuff for
 * the MoC invasion debuffs.
 *
 * Same git transport as enemy-skills (rationale and shared helpers in tools/lib/dimbreath.ts): a
 * blobless shallow clone, one `git sparse-checkout` batch, and `git ls-tree` blob-id verification
 * per file.
 *
 * Usage: node tools/crawl/endgame.ts [commit] [--latest] [--refresh]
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
  'ExcelOutput/MazeBuff.json',
  'ExcelOutput/ChallengeMazeConfig.json',
  'ExcelOutput/ChallengeStoryMazeConfig.json',
  'ExcelOutput/ChallengeStoryMazeExtra.json',
  'ExcelOutput/ChallengeBossMazeConfig.json',
  'ExcelOutput/ChallengeBossMazeExtra.json',
  'ExcelOutput/ChallengePeakConfig.json',
  'ExcelOutput/ChallengePeakGroupConfig.json',
  'ExcelOutput/ChallengePeakBossConfig.json',
  'ExcelOutput/ChallengePeakCommonConst.json',
  'ExcelOutput/StageInvasionBuff.json',
] as const;

function main(): void {
  const baseDir = rawDir('dimbreath');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, { source: DIMBREATH_SOURCE, license: DIMBREATH_LICENSE });
  const args = process.argv.slice(2);
  const refresh = args.includes('--refresh');

  let revision = args.find((arg) => !arg.startsWith('--')) ?? '';
  if (!revision) {
    // Same pinning rule as the enemy-skills crawl: an interrupted crawl resumes on its revision.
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
  console.log(`[endgame] git checkout ${revision.slice(0, 12)}: ${TABLES.length} endgame tables`);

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
  console.log(`[endgame] done: revision ${revision.slice(0, 12)}, fresh ${count('fresh')}, copied + blob-verified ${count('copied')}, tables ${TABLES.length}/${TABLES.length}`);
}

try {
  main();
} catch (error: unknown) {
  console.error('[endgame] failed:', error);
  process.exitCode = 1;
}
