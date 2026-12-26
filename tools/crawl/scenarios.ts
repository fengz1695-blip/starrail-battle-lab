/**
 * Crawl every endgame period page (MoC 混沌回憶 / Pure Fiction 虛構敘事 / Apocalyptic Shadow 末日幻影 /
 * Anomaly Arbitration 異相仲裁) from hsr-trend.cduyzh.top and keep the embedded prerender-state JSON
 * (per-node, per-wave monster rosters: id, level, count, unit HP, multipliers, weaknesses...).
 *
 * The site is a small community statistics page with no stated licence; we store only the extracted
 * state JSON with the source URL and hash (attribution in provenance) for personal, non-commercial use.
 * Politeness: 3 concurrent requests, 200 ms apart.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fetchText } from '../lib/fetch.ts';
import { sha256Hex } from '../lib/hash.ts';
import { rawDir, sleep } from '../lib/paths.ts';
import { PINNED_DATA_VERSION } from '../lib/version.ts';

const BASE = 'https://hsr-trend.cduyzh.top';
const MODES = [
  { mode: 'moc', list: 'maze.json' },
  { mode: 'fiction', list: 'maze_extra.json' },
  { mode: 'doom', list: 'maze_boss.json' },
  { mode: 'peak', list: 'maze_peak.json' },
] as const;
const OUT = rawDir('hsrtrend');
const MANIFEST = path.join(OUT, 'hsr-trend-manifest.json');
const CONCURRENCY = 3;
const DELAY_MS = 200;

interface Entry {
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  fetchedAt: string;
  mode: string;
  id: string;
}

function readManifest(): Entry[] {
  if (!existsSync(MANIFEST)) return [];
  try {
    const parsed = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { files?: Entry[] };
    return Array.isArray(parsed.files) ? parsed.files : [];
  } catch {
    return [];
  }
}

function writeManifest(entries: Entry[]): void {
  entries.sort((a, b) => a.file.localeCompare(b.file));
  mkdirSync(path.dirname(MANIFEST), { recursive: true });
  writeFileSync(MANIFEST, JSON.stringify({
    source: 'hsr-trend.cduyzh.top (終局觀測站)',
    license: 'Site states no licence; scenario rosters reproduced from its prerender-state with source URL and hash for personal, non-commercial use. Game data © miHoYo / HoYoverse.',
    generatedAt: new Date().toISOString(),
    files: entries,
  }, null, 2) + '\n');
}

(async () => {
  const manifest = readManifest();
  const byFile = new Map(manifest.map((entry) => [entry.file, entry]));
  const jobs: { mode: string; id: string }[] = [];
  for (const { mode, list } of MODES) {
    const raw = JSON.parse(readFileSync(path.join(rawDir('nanoka', `hsr-${PINNED_DATA_VERSION}`), list), 'utf8')) as Record<string, unknown>;
    for (const [key, value] of Object.entries(raw)) {
      const id = value && typeof value === 'object' && 'id' in value && (value as { id?: unknown }).id != null ? String((value as { id: unknown }).id) : key;
      if (/^\d+$/.test(id)) jobs.push({ mode, id });
    }
  }
  console.log(`[scenarios] ${jobs.length} period pages to crawl`);
  let cursor = 0;
  let fetched = 0;
  let skipped = 0;
  let failed = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const file = `seasons/${job.mode}/${job.id}.json`;
      const target = path.join(OUT, file);
      const url = `${BASE}/season/${job.mode}/${job.id}`;
      if (byFile.has(file) && existsSync(target)) {
        skipped++;
        continue;
      }
      try {
        const { text } = await fetchText([url], { timeoutMs: 30_000, attemptsPerCandidate: 3 });
        const m = text.match(/<script id="prerender-state" type="application\/json">([\s\S]*?)<\/script>/);
        if (!m) throw new Error('no prerender-state');
        const state = JSON.parse(m[1].replace(/\\u003c/g, '<').replace(/\\u003e/g, '>')) as { path?: string; mode?: string; ver?: string; generatedAt?: string; season?: { id?: unknown; label?: string } };
        if (!state.season || state.mode !== job.mode || String(state.season.id) !== job.id) {
          console.warn(`[scenarios] mismatch ${job.mode}/${job.id}: mode=${state.mode} id=${state.season?.id}`);
          failed++;
          continue;
        }
        const kept = JSON.stringify({ path: state.path, mode: state.mode, ver: state.ver, generatedAt: state.generatedAt, season: state.season });
        const bytes = new TextEncoder().encode(kept);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, bytes);
        const entry: Entry = { file, url, bytes: bytes.byteLength, sha256: sha256Hex(bytes), fetchedAt: new Date().toISOString(), mode: job.mode, id: job.id };
        byFile.set(file, entry);
        if (!manifest.some((e) => e.file === file)) manifest.push(entry);
        else manifest[manifest.findIndex((e) => e.file === file)] = entry;
        fetched++;
        if (fetched % 20 === 0) console.log(`[scenarios] fetched ${fetched} (${job.mode}/${job.id})`);
      } catch (error) {
        failed++;
        console.warn(`[scenarios] FAILED ${job.mode}/${job.id}: ${(error as Error).message.slice(0, 100)}`);
      }
      await sleep(DELAY_MS);
    }
  });
  await Promise.all(workers);
  writeManifest(manifest);
  console.log(`[scenarios] done: fetched ${fetched}, fresh ${skipped}, failed ${failed}, manifest ${manifest.length}`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
