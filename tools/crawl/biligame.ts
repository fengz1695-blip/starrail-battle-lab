import path from 'node:path';
import { fetchJson } from '../lib/fetch.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { rawDir, sleep } from '../lib/paths.ts';

/**
 * Crawl wiki.biligame.com/sr (Bilibili 崩坏：星穹铁道 WIKI, MediaWiki 1.37). All numbers there
 * live in page wikitext as template arguments, so we store each page's raw API JSON.
 *
 * Role in this project: second, independent source. The build step compares its numbers with the
 * official wiki / StarRailRes and reports every disagreement instead of silently picking one.
 */
const API = 'https://wiki.biligame.com/sr/api.php';
const HEADERS = { referer: 'https://wiki.biligame.com/sr/', origin: 'https://wiki.biligame.com' };
/** Categories whose members are crawled. Key = raw sub-folder. */
const CATEGORIES: Record<string, string> = {
  characters: 'Category:角色',
  lightCones: 'Category:光锥',
  relics: 'Category:遗器',
  planars: 'Category:位面饰品',
  enemies: 'Category:敌人',
};
const META = { source: 'wiki.biligame.com/sr', license: '© BILIBILI. Community wiki content; used to cross-check game numbers with attribution.' };
const CONCURRENCY = 3;
const DELAY_MS = 350;
/** The site sits behind a WAF that sometimes answers with an HTML block page instead of JSON. */
const ATTEMPTS = 6;

interface QueryRevisionSlot {
  '*': string;
}
interface QueryRevision {
  slots: { main: QueryRevisionSlot };
}
interface QueryPage {
  pageid: number;
  title: string;
  missing?: boolean;
  revisions?: QueryRevision[];
}
interface QueryPages {
  query?: { pages?: Record<string, QueryPage> };
}
interface CategoryMember {
  pageid: number;
  title: string;
  ns: number;
}
interface CategoryMembers {
  query?: { categorymembers?: CategoryMember[]; continue?: { cmcontinue: string } };
}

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

function apiUrl(params: Record<string, string | number>): string {
  const search = new URLSearchParams({ format: 'json', ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])) });
  return `${API}?${search.toString()}`;
}

async function main(): Promise<void> {
  const only = new Set(process.argv.slice(2));
  const baseDir = rawDir('biligame');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, META);
  const byFile = new Map(manifest.files.map((entry) => [entry.file, entry]));
  const save = (relative: string, text: string, url: string) => {
    const [entry] = recordEntries(manifest, [writeVerified(path.join(baseDir, relative), new TextEncoder().encode(text), { url, servedBy: url, relativeTo: baseDir })]);
    byFile.set(relative, entry);
  };
  let downloaded = 0;

  for (const [kind, category] of Object.entries(CATEGORIES)) {
    if (only.size && !only.has(kind)) continue;
    // 1. enumerate the category (follow cmcontinue)
    const members: { pageid: number; title: string }[] = [];
    let cmcontinue: string | undefined;
    do {
      const url = apiUrl({ action: 'query', list: 'categorymembers', cmtitle: category, cmlimit: 500, cmtype: 'page', ...(cmcontinue ? { cmcontinue } : {}) });
      const { json } = await fetchJson<CategoryMembers>([url], { headers: HEADERS, attemptsPerCandidate: ATTEMPTS });
      members.push(...(json.query?.categorymembers ?? []).filter((member) => member.ns === 0));
      cmcontinue = json.query?.continue?.cmcontinue;
    } while (cmcontinue);
    const listFile = `lists/${kind}.json`;
    save(listFile, JSON.stringify({ category, members }, null, 1), apiUrl({ action: 'query', list: 'categorymembers', cmtitle: category }));
    console.log(`[biligame] ${category}: ${members.length} pages`);

    // 2. fetch each page's wikitext
    await pool(members, CONCURRENCY, async (member) => {
      const file = `${kind}/${member.pageid}.json`;
      if (isFresh(path.join(baseDir, file), byFile.get(file))) return;
      const url = apiUrl({ action: 'query', titles: member.title, prop: 'revisions', rvprop: 'content', rvslots: 'main' });
      const { json } = await fetchJson<QueryPages>([url], { headers: HEADERS, attemptsPerCandidate: ATTEMPTS });
      const page = Object.values(json.query?.pages ?? {})[0];
      if (!page || page.missing || !page.revisions?.[0]) throw new Error(`no wikitext for ${member.title}`);
      save(file, JSON.stringify({ pageid: page.pageid, title: page.title, wikitext: page.revisions[0].slots.main['*'] }, null, 1), url);
      downloaded++;
      if (downloaded % 50 === 0) console.log(`[biligame]   ${downloaded} pages fetched`);
    });
    saveManifest(manifestPath, manifest);
  }
  saveManifest(manifestPath, manifest);
  console.log(`[biligame] downloaded ${downloaded}, manifest entries ${manifest.files.length}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
