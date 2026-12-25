import { createHash } from 'node:crypto';

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Git blob object id: sha1("blob <size>\0" + bytes).
 * Lets us verify a file downloaded through a CDN mirror against the SHA recorded in the
 * repository's tree object, so a mirror cannot tamper with data undetected.
 */
export function gitBlobSha(data: Uint8Array): string {
  const header = Buffer.from(`blob ${data.byteLength}\0`, 'utf8');
  return createHash('sha1').update(header).update(data).digest('hex');
}

/** SHA-1 of a git tree entry list, used to fingerprint a whole fetched tree for provenance. */
export function fingerprint(values: string[]): string {
  return createHash('sha256').update(values.sort().join('\n')).digest('hex');
}
