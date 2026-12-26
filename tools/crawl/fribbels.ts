/**
 * Check out the one fribbels/hsr-optimizer file the build reads: `src/data/game_data.json`
 * (level-80 character stats, traces, light-cone stats), at the commit the shipped provenance is
 * pinned to. The build reads it straight from the working tree in `.cache/raw/fribbels-sparse/repo`.
 *
 * Same shape as the mar7th crawl: a blobless shallow clone brings the trees, so the file's git
 * blob id is known before its content is, and sparse-checkout fetches nothing beyond `src/data/`.
 * Usage: node tools/crawl/fribbels.ts [commit]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gitBlobSha } from '../lib/hash.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { rawDir } from '../lib/paths.ts';

const REPO = 'fribbels/hsr-optimizer';
/** Commit recorded in the provenance block of tools/build-data/index.ts; pass another SHA to move. */
const PINNED_COMMIT = 'd777202f0eaf414736e0886db18d78117f374c77';
const SPARSE_DIR = 'src/data';
const FILE = `${SPARSE_DIR}/game_data.json`;
const META = { source: 'fribbels/hsr-optimizer', license: 'MIT License (https://github.com/fribbels/hsr-optimizer)' };
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

/** Run git without prompts and return stdout. stderr is passed through so clone / fetch progress stays visible. */
function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function main(): void {
  const baseDir = rawDir('fribbels-sparse');
  const repoDir = path.join(baseDir, 'repo');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, META);
  const commit = process.argv.slice(2).find((arg) => !arg.startsWith('--')) ?? PINNED_COMMIT;
  if (!SHA_PATTERN.test(commit)) throw new Error(`Expected a full commit SHA (got ${commit})`);

  if (!existsSync(path.join(repoDir, '.git'))) {
    // Trees only: the sparse checkout below pulls the blobs of `src/data/` alone.
    runGit(['clone', '--depth', '1', '--filter=blob:none', '--sparse', `https://github.com/${REPO}.git`, repoDir]);
  }
  if (runGit(['-C', repoDir, 'rev-parse', 'HEAD']) !== commit) {
    runGit(['-C', repoDir, 'fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', commit]);
  }
  runGit(['-C', repoDir, 'sparse-checkout', 'set', SPARSE_DIR]);
  runGit(['-C', repoDir, 'checkout', '--quiet', '--detach', commit]);

  // "<mode> blob <sha>\t<path>" straight from the tree; the checked-out file is verified against it.
  const sha = runGit(['-C', repoDir, 'ls-tree', commit, '--', FILE]).split(/\s+/)[2];
  if (!sha || !SHA_PATTERN.test(sha)) throw new Error(`${FILE} is not in ${REPO} at ${commit}`);

  const target = path.join(repoDir, FILE);
  const relative = path.relative(baseDir, target).split(path.sep).join('/');
  const cached = manifest.files.find((entry) => entry.file === relative);
  manifest.revision = commit;
  if (cached?.gitBlobSha === sha && isFresh(target, cached)) {
    saveManifest(manifestPath, manifest);
    console.log(`[fribbels] fresh ${relative} at ${commit.slice(0, 12)}`);
    return;
  }
  const data = new Uint8Array(readFileSync(target));
  const actual = gitBlobSha(data);
  if (actual !== sha) throw new Error(`hash mismatch for ${FILE}: tree says ${sha}, checked out ${actual}`);
  recordEntries(manifest, [writeVerified(target, data, { url: `https://github.com/${REPO}/blob/${commit}/${FILE}`, servedBy: `https://github.com/${REPO}.git`, gitBlobSha: sha, relativeTo: baseDir })]);
  saveManifest(manifestPath, manifest);
  console.log(`[fribbels] saved ${relative} at ${commit.slice(0, 12)} (${data.byteLength} bytes, blob ${sha.slice(0, 12)})`);
}

try {
  main();
} catch (error: unknown) {
  console.error('[fribbels] failed:', error);
  process.exitCode = 1;
}
