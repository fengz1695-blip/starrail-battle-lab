/**
 * Print the shape of a JSON document: object keys with sample scalar values, arrays with
 * their length and the shape of their first element. Used to explore freshly crawled data.
 */
export function shape(value: unknown, options: { depth?: number; maxKeys?: number } = {}): string[] {
  const maxDepth = options.depth ?? 3;
  const maxKeys = options.maxKeys ?? 40;
  const lines: string[] = [];
  const walk = (node: unknown, depth: number): void => {
    const indent = '  '.repeat(depth);
    if (Array.isArray(node)) {
      lines.push(`${indent}[array ${node.length}]`);
      if (node.length > 0 && depth / 2 < maxDepth) walk(node[0], depth + 1);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node).slice(0, maxKeys)) {
        if (child !== null && typeof child === 'object') {
          lines.push(`${indent}${key}:`);
          if (depth / 2 < maxDepth) walk(child, depth + 1);
          else lines.push(`${indent}  ...`);
        } else {
          lines.push(`${indent}${key}: ${JSON.stringify(child)}`);
        }
      }
      return;
    }
    lines.push(`${indent}${JSON.stringify(node)}`);
  };
  walk(value, 0);
  return lines;
}

export function shapeJson(text: string, options: { depth?: number; maxKeys?: number; lineClamp?: number } = {}): string {
  const clamp = options.lineClamp ?? 160;
  const json = JSON.parse(text) as unknown;
  const root = Array.isArray(json) ? json : json;
  const keys = Object.keys(root as object);
  const head = [`<${Array.isArray(json) ? `array ${keys.length}` : `object ${keys.length} keys`}> first keys: ${keys.slice(0, 8).join(', ')}`];
  const body = shape(Array.isArray(json) ? json[0] : (root as Record<string, unknown>)[keys[0]], options);
  return [...head, ...body].map((line) => (line.length > clamp ? line.slice(0, clamp) + '…' : line)).join('\n');
}
