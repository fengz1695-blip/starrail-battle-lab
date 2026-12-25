import { readFileSync } from 'node:fs';
import { summarizeHtml } from './lib/html.ts';

/** `node tools/peek.ts <file.html> [textClamp]` – summarize a saved HTML page without dumping it. */
const [file, clampArg] = process.argv.slice(2);
if (!file) {
  console.error('usage: node tools/peek.ts <file.html> [textClamp]');
  process.exit(2);
}
const summary = summarizeHtml(readFileSync(file, 'utf8'), clampArg ? Number(clampArg) : 1500);
const { text, ...rest } = summary;
console.log(JSON.stringify(rest, null, 1));
console.log('\n--- visible text ---\n' + text);
