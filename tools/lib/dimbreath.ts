/**
 * Shared git transport for the crawls of Dimbreath/TurnBasedGameData (enemy skills, endgame
 * mode tables).
 *
 * Transport is git, not HTTP. GitLab.com serves an unauthenticated IP at most 60 API and web
 * requests per hour and answers `/-/raw/` with a Cloudflare challenge, so per-file downloads
 * cannot complete. A blobless shallow clone costs a handful of requests instead: trees arrive
 * with the clone, `git sparse-checkout` pulls every wanted blob in one batch, and `git ls-tree`
 * names the blob id each file is verified against before it is copied.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

export const DIMBREATH_PROJECT_URL = 'https://gitlab.com/Dimbreath/turnbasedgamedata';
export const DIMBREATH_GIT_URL = `${DIMBREATH_PROJECT_URL}.git`;
export const DIMBREATH_SOURCE = 'Dimbreath / TurnBasedGameData';
export const DIMBREATH_LICENSE = 'Upstream does not state an explicit data licence in the repository. Game configuration and text are © miHoYo / HoYoverse; retained for local non-commercial simulation and source attribution.';

export const SHA_PATTERN = /^[0-9a-f]{40}$/i;

/** Run git without prompts and return stdout. stderr is passed through so clone / fetch progress stays visible. */
export function runGit(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

/**
 * Clone the blobless shallow working copy when it is not there yet. A plain (non-git) copy of the
 * repository left at this path — e.g. a hand-unpacked download holding only Config/ExcelOutput/TextMap
 * — cannot be hash-verified and blocks cloning (git refuses non-empty targets), so it is removed here;
 * the authoritative verified copies live in the revision folders next to it.
 */
export function cloneIfMissing(repoDir: string): void {
  if (existsSync(path.join(repoDir, '.git'))) return;
  if (existsSync(repoDir)) rmSync(repoDir, { recursive: true, force: true });
  // Trees only: the blobs are pulled later, in one batch, for the sparse paths alone.
  runGit(['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', DIMBREATH_GIT_URL, repoDir]);
}

export function remoteHead(): string {
  const sha = runGit(['ls-remote', DIMBREATH_GIT_URL, 'refs/heads/main']).split(/\s+/)[0];
  return SHA_PATTERN.test(sha) ? sha : '';
}

/** repo path → git blob id, read straight from the tree of `revision` (no blob content needed). */
export function treeShas(repoDir: string, revision: string, pathspecs: string[]): Map<string, string> {
  const shas = new Map<string, string>();
  for (const line of runGit(['-C', repoDir, 'ls-tree', '-r', revision, '--', ...pathspecs]).split('\n')) {
    const [meta, file] = line.split('\t');
    const [, type, sha] = meta.split(' ');
    if (type === 'blob') shas.set(file, sha);
  }
  return shas;
}
