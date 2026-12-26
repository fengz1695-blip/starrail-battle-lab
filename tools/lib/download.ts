import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BROWSER_UA, FetchError } from './fetch.ts';

export interface ResumableOptions {
  /** A connection that delivers no bytes for this long is cut and resumed from where it stopped. */
  stallMs?: number;
  /** Give up after this many connections. */
  maxAttempts?: number;
  headers?: Record<string, string>;
  onProgress?: (received: number, total: number | undefined) => void;
}

const isPermanent = (error: unknown): boolean => error instanceof FetchError && error.status !== undefined && error.status !== 408 && error.status !== 429 && error.status < 500;

/**
 * Download `url` to `targetPath` over a slow or flaky link.
 *
 * Each connection is cut when it stalls; the next one continues from the bytes already on disk
 * (HTTP Range). The `.part` file is only renamed to `targetPath` once its length matches the
 * length the server announced, so a truncated file never looks complete.
 */
export async function downloadResumable(url: string, targetPath: string, options: ResumableOptions = {}): Promise<{ bytes: number; attempts: number }> {
  const stallMs = options.stallMs ?? 45_000;
  const maxAttempts = options.maxAttempts ?? 60;
  const partPath = `${targetPath}.part`;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  let expected: number | undefined;
  let attempts = 0;
  let lastError: unknown;

  while (attempts < maxAttempts) {
    attempts++;
    const have = existsSync(partPath) ? statSync(partPath).size : 0;
    if (expected !== undefined && have >= expected) break;

    const controller = new AbortController();
    let stallTimer = setTimeout(() => controller.abort(), stallMs);
    const touch = (): void => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => controller.abort(), stallMs);
    };
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': BROWSER_UA, ...(options.headers ?? {}), ...(have > 0 ? { range: `bytes=${have}-` } : {}) },
        signal: controller.signal,
      });
      if (response.status === 416) {
        // The server refuses our range: either we already hold the whole object or it changed underneath us.
        if (expected !== undefined && have >= expected) break;
        unlinkSync(partPath);
        continue;
      }
      if (!response.ok) throw new FetchError(url, response.status, `HTTP ${response.status}`);
      const range = response.headers.get('content-range')?.split('/')[1];
      const total = range && range !== '*' ? Number(range) : response.status === 200 ? Number(response.headers.get('content-length')) : NaN;
      if (Number.isFinite(total) && total > 0) expected = total;
      if (expected !== undefined && have >= expected) break;

      const reader = response.body?.getReader();
      if (!reader) throw new FetchError(url, undefined, 'empty body');
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > 0) {
          appendFileSync(partPath, value);
          touch();
          if (options.onProgress) options.onProgress(statSync(partPath).size, expected);
        }
      }
    } catch (error) {
      if (isPermanent(error)) throw error;
      // Transient (stall, reset, timeout): fall through and resume.
      lastError = error;
    } finally {
      clearTimeout(stallTimer);
    }

    const haveNow = existsSync(partPath) ? statSync(partPath).size : 0;
    if (expected !== undefined && haveNow >= expected) break;
    await delay(400);
  }

  const size = existsSync(partPath) ? statSync(partPath).size : 0;
  if (expected === undefined || size < expected) {
    // Name the last failure: a reason that never changes across attempts is not a flaky link.
    const reason = lastError instanceof Error ? `${lastError.name}: ${lastError.message}` : 'connection closed early';
    throw new FetchError(url, undefined, `incomplete download after ${attempts} attempts: ${size}/${expected ?? '?'} bytes (last error: ${reason})`);
  }
  if (size > expected) {
    // More bytes than announced: the object changed mid-download. Start over once, cleanly.
    unlinkSync(partPath);
    if (maxAttempts !== 1) return downloadResumable(url, targetPath, { ...options, maxAttempts: 1 });
    throw new FetchError(url, undefined, 'object changed during download');
  }
  renameSync(partPath, targetPath);
  return { bytes: size, attempts };
}

/** Write small content atomically. */
export function writeAtomic(targetPath: string, data: Uint8Array): void {
  writeFileSync(`${targetPath}.part`, data);
  renameSync(`${targetPath}.part`, targetPath);
}
