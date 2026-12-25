import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fetchBytes } from '../lib/fetch.ts';
import { gitBlobSha } from '../lib/hash.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { RAW_ROOT, rawDir } from '../lib/paths.ts';

const REPO = 'Mar-7th/StarRailRes';
const LICENSE = 'MIT License, Copyright (c) 2023 Mar-7th (https://github.com/Mar-7th/StarRailRes)';
/** Language folders to crawl: `cht` is the game's official Traditional Chinese text, `en` the English one. */
const LANGS = ['cht', 'en'] as const;
const CDN_HOSTS = ['https://cdn.jsdelivr.net', 'https://fastly.jsdelivr.net', 'https://gcore.jsdelivr.net'];

interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  path: string;
}

function cloneIfMissing(repoDir: string): void {
  if (existsSync(path.join(repoDir, '.git'))) return;
  execFileSync(
    'git',
    ['clone', '--depth', '1', '--filter=blob:none', '--sparse', `https://github.com/${REPO}.git`, repoDir],
    { stdio: 'inherit', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
  );
}

/** Trees are fetched with the clone; blobs are not, which is exactly what we want (hashes only). */
function listTree(repoDir: string): { commit: string; entries: TreeEntry[] } {
  const commit = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const out = execFileSync('git', ['-C', repoDir, 'ls-tree', '-r', 'HEAD'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const entries: TreeEntry[] = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [meta, ...rest] = line.split('\t');
    const [mode, type, sha] = meta.split(' ');
    entries.push({ mode, type, sha, path: rest.join('\t') });
  }
  return { commit, entries };
}

async function pool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const runners = Array.from({ length: concurrency }, async () => {
    while (cursor < items.length) {
      await worker(items[cursor++]);
    }
  });
  await Promise.all(runners);
}

async function main(): Promise<void> {
  const repoDir = path.join(RAW_ROOT, 'mar7th', 'repo');
  cloneIfMissing(repoDir);
  const { commit, entries } = listTree(repoDir);
  const wanted = entries.filter((entry) => entry.type === 'blob' && LANGS.some((lang) => entry.path.startsWith(`index_min/${lang}/`)) && entry.path.endsWith('.json'));
  console.log(`[mar7th] commit ${commit}: ${wanted.length} index files across ${LANGS.join(', ')}`);

  const baseDir = rawDir('mar7th');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, { source: 'Mar-7th/StarRailRes', license: LICENSE, revision: commit });
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const fresh: string[] = [];
  const downloaded: string[] = [];

  await pool(wanted, 6, async (entry) => {
    const targetPath = path.join(baseDir, entry.path);
    const candidates = CDN_HOSTS.map((host) => `${host}/gh/${REPO}@${commit}/${entry.path}`);
    if (isFresh(targetPath, byFile.get(entry.path))) {
      fresh.push(entry.path);
      return;
    }
    const { data, url } = await fetchBytes(candidates, { attemptsPerCandidate: 3 });
    const actual = gitBlobSha(data);
    if (actual !== entry.sha) {
      throw new Error(`hash mismatch for ${entry.path}: tree says ${entry.sha}, got ${actual} (served by ${url})`);
    }
    recordEntries(manifest, [
      writeVerified(targetPath, data, { url: candidates[0], servedBy: url, gitBlobSha: entry.sha, relativeTo: baseDir }),
    ]);
    downloaded.push(entry.path);
  });

  saveManifest(manifestPath, manifest);
  console.log(`[mar7th] fresh ${fresh.length}, downloaded+verified ${downloaded.length}, manifest entries ${manifest.files.length}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
