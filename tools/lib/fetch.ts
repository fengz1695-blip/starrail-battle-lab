import { setTimeout as delay } from 'node:timers/promises';

export interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Consecutive failures across all candidates before giving up. */
  attemptsPerCandidate?: number;
}

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export class FetchError extends Error {
  readonly url: string;
  readonly status: number | undefined;
  constructor(url: string, status: number | undefined, message: string) {
    super(`${message} (url=${url}, status=${status ?? 'n/a'})`);
    this.name = 'FetchError';
    this.url = url;
    this.status = status;
  }
}

async function fetchOnce(url: string, timeoutMs: number, headers: Record<string, string>): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { headers: { 'user-agent': BROWSER_UA, ...headers }, signal: controller.signal });
    if (!response.ok) throw new FetchError(url, response.status, `HTTP ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (error instanceof FetchError) throw error;
    // Every connection-level failure surfaces as "fetch failed"; the actual reason is only on `cause`.
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${(error.cause as { code?: string }).code ?? error.cause.message})` : '';
    throw new FetchError(url, undefined, (error instanceof Error ? `${error.name}: ${error.message}` : String(error)) + cause);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch the first URL that succeeds. Candidates are tried in order; each gets `attemptsPerCandidate`
 * tries with exponential backoff, so a flaky host does not abort a whole crawl.
 */
export async function fetchBytes(candidates: string[], options: FetchOptions = {}): Promise<{ data: Uint8Array; url: string }> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const attemptsPerCandidate = options.attemptsPerCandidate ?? 2;
  let lastError: unknown;
  for (const url of candidates) {
    for (let attempt = 0; attempt < attemptsPerCandidate; attempt++) {
      try {
        const data = await fetchOnce(url, timeoutMs, options.headers ?? {});
        return { data, url };
      } catch (error) {
        lastError = error;
        if (error instanceof FetchError && error.status !== undefined && error.status < 500 && error.status !== 429) {
          break; // definite "not here" (404, 403...): try the next candidate immediately
        }
        await delay(300 * 2 ** attempt + Math.floor(Math.random() * 150));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`fetch failed: ${candidates.join(', ')}`);
}

export async function fetchText(candidates: string[], options: FetchOptions = {}): Promise<{ text: string; url: string }> {
  const { data, url } = await fetchBytes(candidates, options);
  return { text: new TextDecoder('utf-8', { fatal: true }).decode(data), url };
}

export async function fetchJson<T>(candidates: string[], options: FetchOptions = {}): Promise<{ json: T; url: string }> {
  const { text, url } = await fetchText(candidates, options);
  try {
    return { json: JSON.parse(text) as T, url };
  } catch (error) {
    throw new FetchError(url, undefined, `invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}
