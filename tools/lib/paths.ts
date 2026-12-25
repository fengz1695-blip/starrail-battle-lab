import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** Project root (the folder that holds package.json). */
export const ROOT: string = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Root for every raw third-party download. Each source gets its own sub-folder. */
export const RAW_ROOT: string = path.join(ROOT, '.cache', 'raw');

export function rawDir(source: string, ...segments: string[]): string {
  return path.join(RAW_ROOT, source, ...segments);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
