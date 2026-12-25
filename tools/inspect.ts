import { readFileSync } from 'node:fs';
import { shapeJson } from './lib/shape.ts';

/** `node tools/inspect.ts <file.json> [depth]` – print the shape of a JSON file (first element / first key). */
const [file, depthArg] = process.argv.slice(2);
if (!file) {
  console.error('usage: node tools/inspect.ts <file.json> [depth]');
  process.exit(2);
}
const depth = depthArg ? Number(depthArg) : 3;
for (const name of file.split(',')) {
  console.log(`\n##### ${name}`);
  console.log(shapeJson(readFileSync(name, 'utf8'), { depth }));
}
