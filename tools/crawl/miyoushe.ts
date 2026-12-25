import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { FetchError, fetchJson } from '../lib/fetch.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { MIYO_CHANNELS, MIYO_HEADERS, miyoChannelListUrl, miyoContentInfoUrl, type MiyoChannelList, type MiyoContentInfo } from '../lib/miyoushe.ts';
import { rawDir, sleep } from '../lib/paths.ts';

/**
 * Crawl the official miyoushe Star Rail wiki: the channel lists and every entry of the
 * character / light-cone / enemy / relic catalogues. Every file is stored as fetched (JSON) with
 * its URL and SHA-256 in the manifest, so the build step can re-verify what it consumes.
 *
 * Politeness: the detail endpoint sits on the wiki's own CDN; we use 4 concurrent requests with a
 * short delay and never re-download a file whose hash still matches the manifest.
 */
const CONCURRENCY = 4;
const DELAY_MS = 150;
const META = { source: 'miyoushe-sr-wiki', license: '© miHoYo/HoYoverse. Official wiki content, fetched for mechanic reference with attribution.' };

async function pool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < items.length) {
        await worker(items[cursor++]);
        await sleep(DELAY_MS);
      }
    }),
  );
}

async function main(): Promise<void> {
  const only = new Set(process.argv.slice(2));
  const baseDir = rawDir('miyoushe');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, META);
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const save = (relative: string, text: string, url: string) => {
    const bytes = new TextEncoder().encode(text);
    const [entry] = recordEntries(manifest, [writeVerified(path.join(baseDir, relative), bytes, { url, servedBy: url, relativeTo: baseDir })]);
    byFile.set(relative, entry);
  };

  let totalDownloaded = 0;
  let totalFresh = 0;

  for (const [key, channelId] of Object.entries(MIYO_CHANNELS)) {
    if (only.size && !only.has(key)) continue;
    const listUrl = miyoChannelListUrl(channelId);
    const listFile = `channels/${key}.json`;
    let channel: MiyoChannelList;
    if (isFresh(path.join(baseDir, listFile), byFile.get(listFile))) {
      totalFresh++;
      channel = (JSON.parse(readFileSync(path.join(baseDir, listFile), 'utf8')) as { data: { list: MiyoChannelList[] } }).data.list[0];
    } else {
      const { json } = await fetchJson<{ data: { list: MiyoChannelList[] } }>([listUrl], { headers: MIYO_HEADERS });
      if (!json.data?.list?.[0]) throw new Error(`unexpected channel list payload for ${channelId}`);
      channel = json.data.list[0];
      save(listFile, JSON.stringify(json, null, 1), listUrl);
      totalDownloaded++;
    }
    const entries = channel.list;
    console.log(`[miyoushe] channel ${key}(${channelId}) "${channel.name}": ${entries.length} entries`);

    let done = 0;
    await pool(entries, CONCURRENCY, async (entry) => {
      const file = `${key}/${entry.content_id}.json`;
      if (isFresh(path.join(baseDir, file), byFile.get(file))) {
        totalFresh++;
        return;
      }
      const url = miyoContentInfoUrl(entry.content_id);
      try {
        const { json } = await fetchJson<MiyoContentInfo>([url], { headers: MIYO_HEADERS, attemptsPerCandidate: 4 });
        if (json.retcode !== 0 || !json.data?.content) throw new Error(`retcode ${json.retcode}: ${json.message}`);
        save(file, JSON.stringify(json, null, 1), url);
        totalDownloaded++;
      } catch (error) {
        const status = error instanceof FetchError ? error.status : undefined;
        // A withdrawn entry is a permanent "not here"; record it so the build does not wait for it.
        if (status !== undefined && status >= 400 && status < 500) {
          save(`${key}/_missing/${entry.content_id}.json`, JSON.stringify({ missing: true, id: entry.content_id, title: entry.title, status }), url);
          console.warn(`[miyoushe] ${key}/${entry.content_id} missing (HTTP ${status})`);
          return;
        }
        throw error;
      }
      done++;
      if (done % 50 === 0) console.log(`[miyoushe]   ${key}: ${done} fetched`);
    });
    saveManifest(manifestPath, manifest);
  }

  saveManifest(manifestPath, manifest);
  console.log(`[miyoushe] downloaded ${totalDownloaded}, fresh ${totalFresh}, manifest entries ${manifest.files.length}`);
  if (existsSync(manifestPath) === false) console.warn('[miyoushe] nothing crawled (no channel selected)');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
