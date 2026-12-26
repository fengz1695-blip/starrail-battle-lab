/**
 * JSON.parse converts 64-bit game TextMap hashes to imprecise IEEE-754 numbers.
 * Preserve numeric values of properties named `Hash` as decimal strings so they
 * can be used as exact TextMap keys. Other numeric fields retain normal JSON types.
 */
export function parseJsonPreservingHashIntegers(source: string): unknown {
  const lossless = source.replace(
    /("Hash"\s*:\s*)(-?\d{16,})(?=\s*[,}])/g,
    (_match, prefix: string, integer: string) => `${prefix}"${integer}"`,
  );
  return JSON.parse(lossless) as unknown;
}
