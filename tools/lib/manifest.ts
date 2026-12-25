import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './hash.ts';

/** One verified file: where it came from, and hashes proving what we got is what the source has. */
export interface ProvenanceEntry {
  /** Path relative to the source's raw folder. */
  file: string;
  /** Canonical upstream URL (first candidate, not necessarily the mirror that served it). */
  url: string;
  bytes: number;
  sha256: string;
  /** Git blob id when the file comes from a git repository; otherwise absent. */
  gitBlobSha?: string;
  /** Mirror that actually served the bytes (equals `url` when not mirrored). */
  servedBy: string;
  fetchedAt: string;
}

export interface ProvenanceManifest {
  source: string;
  /** Human-readable licence / attribution line copied into the shipped data. */
  license?: string;
  /** Upstream revision the crawl is pinned to (git commit, version string...). */
  revision?: string;
  generatedAt: string;
  files: ProvenanceEntry[];
}

export function readManifest(manifestPath: string, meta: { source: string; license?: string; revision?: string }): ProvenanceManifest {
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProvenanceManifest;
      if (Array.isArray(parsed.files)) {
        return { ...parsed, source: meta.source, license: meta.license ?? parsed.license, revision: meta.revision ?? parsed.revision };
      }
    } catch {
      // Corrupt manifest: rebuild from scratch rather than trusting it.
    }
  }
  return { source: meta.source, license: meta.license, revision: meta.revision, generatedAt: '', files: [] };
}

/** Write bytes to disk atomically and return the provenance entry describing them. */
export function writeVerified(
  targetPath: string,
  data: Uint8Array,
  origin: { url: string; servedBy: string; gitBlobSha?: string; relativeTo: string },
): ProvenanceEntry {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const temporary = `${targetPath}.part`;
  writeFileSync(temporary, data);
  renameSync(temporary, targetPath);
  return {
    file: path.relative(origin.relativeTo, targetPath).split(path.sep).join('/'),
    url: origin.url,
    bytes: data.byteLength,
    sha256: sha256Hex(data),
    ...(origin.gitBlobSha ? { gitBlobSha: origin.gitBlobSha } : {}),
    servedBy: origin.servedBy,
    fetchedAt: new Date().toISOString(),
  };
}

/** Add entries, replacing any that describe the same file. Returns `entries` for chaining. */
export function recordEntries(manifest: ProvenanceManifest, entries: ProvenanceEntry[]): ProvenanceEntry[] {
  const incoming = new Set(entries.map((entry) => entry.file));
  manifest.files = [...manifest.files.filter((entry) => !incoming.has(entry.file)), ...entries];
  return entries;
}

export function saveManifest(manifestPath: string, manifest: ProvenanceManifest): void {
  manifest.files.sort((a, b) => a.file.localeCompare(b.file));
  manifest.generatedAt = new Date().toISOString();
  mkdirSync(path.dirname(manifestPath), { recursive: true });
  const temporary = `${manifestPath}.part`;
  writeFileSync(temporary, JSON.stringify(manifest, null, 2) + '\n');
  renameSync(temporary, manifestPath);
}

/**
 * True when `filePath` exists on disk with exactly the bytes recorded in `manifest`.
 * Re-crawls skip such files, so an interrupted crawl resumes and an unchanged source costs nothing.
 */
export function isFresh(filePath: string, entry: ProvenanceEntry | undefined): boolean {
  if (!entry || !existsSync(filePath)) return false;
  const data = readFileSync(filePath);
  return data.byteLength === entry.bytes && sha256Hex(data) === entry.sha256;
}
