/**
 * Download version-pinned enemy combat configuration from Dimbreath/TurnBasedGameData.
 * Besides skill multipliers, this follows MonsterConfig.OverrideAIPath and
 * MonsterTemplateConfig.AIPath so the build step can retain actual enemy AI files.
 *
 * Transport is git, not HTTP. GitLab.com serves an unauthenticated IP at most 60 API and web
 * requests per hour (a full crawl is ~400 files) and answers `/-/raw/` with a Cloudflare
 * challenge, so per-file downloads cannot complete. A blobless shallow clone costs a handful of
 * requests instead: trees arrive with the clone, `git sparse-checkout` pulls every wanted blob in
 * one batch, and `git ls-tree` names the blob id each file is verified against before it is copied.
 *
 * Usage: node tools/crawl/enemy-skills.ts [commit] [--latest] [--refresh] [--all-ai]
 *   (no argument)  stay on the revision already in the manifest; newest commit on main otherwise
 *   <commit>       full commit SHA to move to
 *   --latest       resolve the newest commit on main
 *   --refresh      re-copy files even when the cached copy still matches the manifest
 *   --all-ai       take every monster's AI file, not only the generated enemy list's
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gitBlobSha } from '../lib/hash.ts';
import { isFresh, type ProvenanceEntry, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { ROOT, rawDir } from '../lib/paths.ts';

const PROJECT_URL = 'https://gitlab.com/Dimbreath/turnbasedgamedata';
const GIT_URL = `${PROJECT_URL}.git`;
const SOURCE = 'Dimbreath / TurnBasedGameData';
const LICENSE = 'Upstream does not state an explicit data licence in the repository. Game configuration and text are © miHoYo / HoYoverse; retained for local non-commercial simulation and source attribution.';
const AI_DIR = 'Config/ConfigAI';
const BASE_FILES = [
  'ExcelOutput/MonsterConfig.json',
  'ExcelOutput/MonsterTemplateConfig.json',
  'ExcelOutput/MonsterSkillConfig.json',
  'TextMap/TextMapCHS.json',
  'TextMap/TextMapCHT.json',
] as const;
/** Sparse-checkout patterns: the whole AI folder (small files, and `--all-ai` wants them all) plus the tables. */
const SPARSE_PATTERNS = [`/${AI_DIR}/`, ...BASE_FILES.map((file) => `/${file}`)];
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

type JsonRow = Record<string, any>;

/** Run git without prompts and return stdout. stderr is passed through so clone / fetch progress stays visible. */
function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function cloneIfMissing(repoDir: string): void {
  if (existsSync(path.join(repoDir, '.git'))) return;
  // Trees only: the blobs are pulled later, in one batch, for the sparse paths alone.
  runGit(['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', GIT_URL, repoDir]);
}

function remoteHead(): string {
  const sha = runGit(['ls-remote', GIT_URL, 'refs/heads/main']).split(/\s+/)[0];
  return SHA_PATTERN.test(sha) ? sha : '';
}

/** repo path → git blob id, read straight from the tree of `revision` (no blob content needed). */
function treeShas(repoDir: string, revision: string, pathspecs: string[]): Map<string, string> {
  const shas = new Map<string, string>();
  for (const line of runGit(['-C', repoDir, 'ls-tree', '-r', revision, '--', ...pathspecs]).split('\n')) {
    const [meta, file] = line.split('\t');
    const [, type, sha] = meta.split(' ');
    if (type === 'blob') shas.set(file, sha);
  }
  return shas;
}

function parseJsonFile(file: string): Record<string, JsonRow> {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (Array.isArray(parsed)) {
    const basename = path.basename(file);
    const idField = basename === 'MonsterConfig.json' ? 'MonsterID'
      : basename === 'MonsterTemplateConfig.json' ? 'MonsterTemplateID'
        : basename === 'MonsterSkillConfig.json' ? 'SkillID' : 'ID';
    return Object.fromEntries(parsed.map((value, index) => {
      const row = value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRow : {};
      return [String(row[idField] ?? row.ID ?? index), row];
    }));
  }
  return parsed && typeof parsed === 'object' ? parsed as Record<string, JsonRow> : {};
}

function normalizeRepoPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().replace(/^\/+/, '').replace(/\\/g, '/');
  if (!trimmed.startsWith(`${AI_DIR}/`) || !trimmed.endsWith('.json') || trimmed.includes('..')) return null;
  return trimmed;
}

function main(): void {
  const baseDir = rawDir('dimbreath');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, { source: SOURCE, license: LICENSE });
  const args = process.argv.slice(2);
  const refresh = args.includes('--refresh');
  const allAi = args.includes('--all-ai');

  let revision = args.find((arg) => !arg.startsWith('--')) ?? '';
  if (!revision) {
    // An interrupted crawl resumes on the revision it started with; upstream moving on must not restart it.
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
  runGit(['-C', repoDir, 'sparse-checkout', 'set', '--no-cone', ...SPARSE_PATTERNS]);
  runGit(['-C', repoDir, 'checkout', '--quiet', '--detach', revision]);
  console.log(`[enemy-skills] git checkout ${revision.slice(0, 12)}: ${AI_DIR}/ + ${BASE_FILES.length} tables`);

  const revisionDir = path.join(baseDir, revision);
  mkdirSync(revisionDir, { recursive: true });
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const shas = treeShas(repoDir, revision, [AI_DIR, ...BASE_FILES]);

  /** Verify a checked-out file against its tree entry, then copy it into the revision folder. */
  const take = (relative: string): 'fresh' | 'copied' | 'missing' => {
    const target = path.join(revisionDir, relative);
    const manifestKey = path.relative(baseDir, target).split(path.sep).join('/');
    const cached: ProvenanceEntry | undefined = byFile.get(manifestKey);
    // Entries recorded before the git transport carry no blob id: take those once more so the whole manifest is tree-verified.
    if (!refresh && cached?.gitBlobSha && isFresh(target, cached)) return 'fresh';
    const sha = shas.get(relative);
    if (!sha) return 'missing';
    const data = new Uint8Array(readFileSync(path.join(repoDir, relative)));
    const actual = gitBlobSha(data);
    if (actual !== sha) throw new Error(`hash mismatch for ${relative}: tree says ${sha}, checked out ${actual}`);
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (!parsed || typeof parsed !== 'object') throw new Error(`Unexpected JSON root for ${relative}`);
    const entry = writeVerified(target, data, { url: `${PROJECT_URL}/-/raw/${revision}/${relative}`, servedBy: GIT_URL, gitBlobSha: sha, relativeTo: baseDir });
    recordEntries(manifest, [entry]);
    byFile.set(manifestKey, entry);
    return 'copied';
  };

  const baseResults = BASE_FILES.map((file) => take(file));
  const missingBase = BASE_FILES.filter((_, index) => baseResults[index] === 'missing');
  if (missingBase.length) throw new Error(`Not in the repository at ${revision.slice(0, 12)}: ${missingBase.join(', ')}`);

  const monsterConfig = parseJsonFile(path.join(revisionDir, 'ExcelOutput/MonsterConfig.json'));
  const templateConfig = parseJsonFile(path.join(revisionDir, 'ExcelOutput/MonsterTemplateConfig.json'));
  let selectedIds = new Set<string>();
  const generatedEnemyPath = path.join(ROOT, 'packages/data/src/generated/enemies.json');
  if (existsSync(generatedEnemyPath)) {
    const generated = JSON.parse(readFileSync(generatedEnemyPath, 'utf8')) as { enemies?: Record<string, unknown> };
    selectedIds = new Set(Object.keys(generated.enemies ?? {}));
  }
  const selectedRows = Object.values(monsterConfig).filter((row) => allAi || selectedIds.has(String(row.MonsterID ?? '')));
  const wantedTemplateIds = new Set<string>();
  const aiPaths = new Set<string>();
  for (const row of selectedRows) {
    const templateId = row.MonsterTemplateID;
    if (templateId != null) wantedTemplateIds.add(String(templateId));
    const overridePath = normalizeRepoPath(row.OverrideAIPath);
    if (overridePath) aiPaths.add(overridePath);
    // Summoned monsters also need their own action definitions; include their MonsterConfig rows.
    for (const summonId of Array.isArray(row.SummonIDList) ? row.SummonIDList : []) {
      const summonRow = monsterConfig[String(summonId)];
      const summonTemplate = summonRow?.MonsterTemplateID;
      if (summonTemplate != null) wantedTemplateIds.add(String(summonTemplate));
      const summonOverride = normalizeRepoPath(summonRow?.OverrideAIPath);
      if (summonOverride) aiPaths.add(summonOverride);
    }
  }
  const selectedTemplates = Object.entries(templateConfig).filter(([key, row]) => allAi || wantedTemplateIds.has(String(row.ID ?? row.MonsterTemplateID ?? key))).map(([, row]) => row);
  for (const row of selectedTemplates) {
    const aiPath = normalizeRepoPath(row.AIPath);
    if (aiPath) aiPaths.add(aiPath);
  }

  const paths = [...aiPaths].sort();
  console.log(`[enemy-skills] ${selectedRows.length} monster rows, ${selectedTemplates.length} templates, ${paths.length} AI files selected${allAi ? ' (all)' : ''}`);
  const aiResults = paths.map((aiPath) => take(aiPath));
  for (const [index, result] of aiResults.entries()) {
    if (result === 'missing') console.warn(`[enemy-skills] AI path not in tree at ${revision.slice(0, 12)}: ${paths[index]}`);
  }

  manifest.revision = revision;
  saveManifest(manifestPath, manifest);
  const count = (results: string[], result: string): number => results.filter((value) => value === result).length;
  console.log(`[enemy-skills] done: revision ${revision.slice(0, 12)}, fresh ${count(baseResults, 'fresh') + count(aiResults, 'fresh')}, copied + blob-verified ${count(baseResults, 'copied') + count(aiResults, 'copied')}, AI paths ${count(aiResults, 'fresh') + count(aiResults, 'copied')}/${paths.length}`);
}

try {
  main();
} catch (error: unknown) {
  console.error('[enemy-skills] failed:', error);
  process.exitCode = 1;
}
