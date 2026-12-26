/**
 * Download version-pinned enemy combat configuration from Dimbreath/TurnBasedGameData.
 * Besides skill multipliers, this follows MonsterConfig.OverrideAIPath and
 * MonsterTemplateConfig.AIPath so the build step can retain actual enemy AI files.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fetchJson, fetchText } from '../lib/fetch.ts';
import { isFresh, readManifest, recordEntries, saveManifest, writeVerified } from '../lib/manifest.ts';
import { ROOT, rawDir } from '../lib/paths.ts';

const PROJECT_ID = '62701613';
const PROJECT_URL = 'https://gitlab.com/Dimbreath/turnbasedgamedata';
const API = `https://gitlab.com/api/v4/projects/${PROJECT_ID}`;
const SOURCE = 'Dimbreath / TurnBasedGameData';
const LICENSE = 'Upstream does not state an explicit data licence in the repository. Game configuration and text are © miHoYo / HoYoverse; retained for local non-commercial simulation and source attribution.';
const BASE_FILES = [
  'ExcelOutput/MonsterConfig.json',
  'ExcelOutput/MonsterTemplateConfig.json',
  'ExcelOutput/MonsterSkillConfig.json',
  'TextMap/TextMapCHS.json',
  'TextMap/TextMapCHT.json',
] as const;

type JsonRow = Record<string, any>;
type CommitRow = { id?: string; short_id?: string; title?: string };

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
  if (!trimmed.startsWith('Config/ConfigAI/') || !trimmed.endsWith('.json') || trimmed.includes('..')) return null;
  return trimmed;
}

async function main(): Promise<void> {
  const baseDir = rawDir('dimbreath');
  const manifestPath = path.join(baseDir, 'manifest.json');
  const manifest = readManifest(manifestPath, { source: SOURCE, license: LICENSE });

  let revision = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  if (!revision) {
    const { json } = await fetchJson<CommitRow[]>([`${API}/repository/commits?ref_name=main&per_page=1`], { timeoutMs: 45_000, attemptsPerCandidate: 3 });
    revision = json[0]?.id;
  }
  if (!revision || !/^[0-9a-f]{40}$/i.test(revision)) throw new Error(`Could not resolve a full commit SHA (got ${revision ?? 'none'})`);

  const revisionDir = path.join(baseDir, revision);
  mkdirSync(revisionDir, { recursive: true });
  const newEntries: ReturnType<typeof writeVerified>[] = [];

  async function ensureJson(relative: string): Promise<void> {
    const target = path.join(revisionDir, relative);
    const manifestKey = path.relative(baseDir, target).split(path.sep).join('/');
    const cachedEntry = manifest.files.find((entry) => entry.file === manifestKey);
    if (existsSync(target) && !process.argv.includes('--refresh') && isFresh(target, cachedEntry)) {
      console.log(`[enemy-skills] fresh  ${relative}`);
      return;
    }
    const encodedPath = encodeURIComponent(relative);
    const apiUrl = `${API}/repository/files/${encodedPath}/raw?ref=${encodeURIComponent(revision)}`;
    const webUrl = `${PROJECT_URL}/-/raw/${revision}/${relative}`;
    const { text, url } = await fetchText([apiUrl, webUrl], {
      timeoutMs: 180_000,
      attemptsPerCandidate: 3,
      headers: { accept: 'application/json, text/plain, */*' },
    });
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') throw new Error(`Unexpected JSON root for ${relative}`);
    const bytes = new TextEncoder().encode(text);
    newEntries.push(writeVerified(target, bytes, { url: webUrl, servedBy: url, relativeTo: baseDir }));
    console.log(`[enemy-skills] downloaded ${relative} (${bytes.byteLength} bytes)`);
  }

  for (const file of BASE_FILES) await ensureJson(file);

  const monsterConfig = parseJsonFile(path.join(revisionDir, 'ExcelOutput/MonsterConfig.json'));
  const templateConfig = parseJsonFile(path.join(revisionDir, 'ExcelOutput/MonsterTemplateConfig.json'));
  let selectedIds = new Set<string>();
  const generatedEnemyPath = path.join(ROOT, 'packages/data/src/generated/enemies.json');
  if (existsSync(generatedEnemyPath)) {
    const generated = JSON.parse(readFileSync(generatedEnemyPath, 'utf8')) as { enemies?: Record<string, unknown> };
    selectedIds = new Set(Object.keys(generated.enemies ?? {}));
  }
  const allAi = process.argv.includes('--all-ai');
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
  let fetched = 0;
  for (const aiPath of paths) {
    try {
      await ensureJson(aiPath);
      fetched++;
    } catch (error) {
      console.warn(`[enemy-skills] AI path unavailable ${aiPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  manifest.revision = revision;
  recordEntries(manifest, newEntries);
  saveManifest(manifestPath, manifest);
  console.log(`[enemy-skills] done: revision ${revision.slice(0, 12)}, cached/downloaded ${newEntries.length} files, AI paths ${fetched}/${paths.length}`);
}

main().catch((error: unknown) => {
  console.error('[enemy-skills] failed:', error);
  process.exitCode = 1;
});
