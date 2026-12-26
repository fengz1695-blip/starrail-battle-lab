import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fetchJson } from '../lib/fetch.ts';
import { downloadResumable } from '../lib/download.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { rawDir } from '../lib/paths.ts';
import { PINNED_DATA_VERSION } from '../lib/version.ts';

/**
 * Crawl the static game-config tables that the community trend site (hsr-trend.cduyzh.top) reads,
 * from the CDN it reads them from: https://static.nanoka.cc.
 *
 * These are the game's own configuration tables (monster templates, per-level hard-mode growth,
 * elite multipliers, endgame stage rosters). They are the only source that publishes enemy
 * HP / ATK / DEF bases, which no wiki lists. The CDN publishes no license text; attribution is
 * recorded in the manifest and shipped with the data.
 *
 * The link is slow from some networks, so files are downloaded with resume + length verification.
 * Usage: node tools/crawl/nanoka.ts [version]
 *   (no argument)  the data version the build is pinned to (tools/lib/version.ts)
 *   latest         upstream's newest package, which may describe a game build this project does not model yet
 *   <version>      a specific package, e.g. 4.8.51
 */
const CDN = 'https://static.nanoka.cc';
const META = {
  source: 'static.nanoka.cc (via hsr-trend.cduyzh.top)',
  license: 'No license stated by the host. Game configuration data © miHoYo/HoYoverse, republished by nanoka.cc; used for personal, non-commercial simulation with attribution.',
};
/** Files the trend site's bundle reads for every page (names taken from its code, not guessed). */
const TABLES = [
  'monster.json',
  'monstervalue.json',
  'HardLevelGroup.json',
  'EliteGroup.json',
  'InfiniteEliteGroup.json',
  'maze.json',
  'maze_extra.json',
  'maze_boss.json',
  'maze_peak.json',
];

async function main(): Promise<void> {
  const baseDir = rawDir('nanoka');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, META);
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const record = (relative: string, url: string, data: Uint8Array) => {
    const [entry] = recordEntries(manifest, [writeVerified(path.join(baseDir, relative), data, { url, servedBy: url, relativeTo: baseDir })]);
    byFile.set(relative, entry);
  };

  // 1. manifest: which data version is live, and which older ones remain available
  const manifestUrl = `${CDN}/manifest.json`;
  if (!isFresh(path.join(baseDir, 'manifest.json'), byFile.get('nanoka-manifest.json'))) {
    const { json, url } = await fetchJson<{ hsr: { latest: string; live?: string; available?: string[] } }>([manifestUrl], { attemptsPerCandidate: 4 });
    record('nanoka-manifest.json', url, new TextEncoder().encode(JSON.stringify(json, null, 1)));
    console.log(`[nanoka] manifest: hsr latest=${json.hsr.latest} live=${json.hsr.live} available=${(json.hsr.available ?? []).join(',')}`);
    saveManifest(manifestPath, manifest);
  }
  const requested = process.argv[2] ?? PINNED_DATA_VERSION;
  const version = requested === 'latest'
    ? (JSON.parse(readFileSync(path.join(baseDir, 'nanoka-manifest.json'), 'utf8')) as { hsr: { latest: string } }).hsr.latest
    : requested;
  const revision = `${CDN}/manifest.json → hsr version=${version}`;

  // 2. the tables of the requested version
  for (const table of TABLES) {
    const relative = `hsr-${version}/${table}`;
    const targetPath = path.join(baseDir, relative);
    const url = `${CDN}/hsr/${version}/${table}`;
    if (isFresh(targetPath, byFile.get(relative))) {
      console.log(`[nanoka] fresh   ${relative}`);
      continue;
    }
    const started = Date.now();
    try {
      const { bytes, attempts } = await downloadResumable(url, targetPath, { maxAttempts: 200 });
      record(relative, url, new Uint8Array(readFileSync(targetPath)));
      manifest.revision = revision;
      saveManifest(manifestPath, manifest);
      console.log(`[nanoka] saved   ${relative} (${bytes} bytes, ${attempts} connections, ${Math.round((Date.now() - started) / 1000)}s)`);
    } catch (error) {
      const status = error instanceof Error && 'status' in error ? (error as { status?: number }).status : undefined;
      if (status === 404) {
        console.log(`[nanoka] absent  ${relative} (404)`);
        continue;
      }
      throw error;
    }
  }
  saveManifest(manifestPath, manifest);
  console.log(`[nanoka] done, manifest entries ${manifest.files.length}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
