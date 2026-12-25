import { readFileSync } from 'node:fs';

/**
 * `node tools/scan.ts <file> [--find <literal>]... [--list <regex>]... [--ctx <n>] [--max <n>] [--limit <n>] [--min <n>]`
 *
 * Search a (possibly huge) text file without dumping it:
 *   --find  print up to `--max` contexts of `--ctx` characters around each literal occurrence
 *   --list  print the unique matches of a regex, at most `--limit`, each cut to `--min` characters
 * Lives in a file so regexes never have to survive shell quoting.
 */
interface Args {
  file: string;
  find: string[];
  list: string[];
  ctx: number;
  max: number;
  limit: number;
  clamp: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { file: '', find: [], list: [], ctx: 140, max: 3, limit: 30, clamp: 160 };
  const positional: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    const next = (): string => argv[++index];
    if (token === '--find') args.find.push(next());
    else if (token === '--list') args.list.push(next());
    else if (token === '--ctx') args.ctx = Number(next());
    else if (token === '--max') args.max = Number(next());
    else if (token === '--limit') args.limit = Number(next());
    else if (token === '--clamp') args.clamp = Number(next());
    else positional.push(token);
  }
  args.file = positional[0] ?? '';
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.file) {
  console.error('usage: node tools/scan.ts <file> [--find <literal>]... [--list <regex>]... [--ctx n] [--max n] [--limit n] [--clamp n]');
  process.exit(2);
}
const text = readFileSync(args.file, 'utf8');
console.log(`file ${args.file}: ${text.length} chars`);

for (const literal of args.find) {
  let index = -1;
  let shown = 0;
  while ((index = text.indexOf(literal, index + 1)) >= 0 && shown < args.max) {
    const context = text.slice(Math.max(0, index - args.ctx), index + literal.length + args.ctx).replace(/\s+/g, ' ');
    console.log(`[${literal}] @${index}: ${context}`);
    shown++;
  }
  if (shown === 0) console.log(`[${literal}] not found`);
}

for (const pattern of args.list) {
  const regex = new RegExp(pattern, 'g');
  const unique = [...new Set([...text.matchAll(regex)].map((match) => match[1] ?? match[0]))];
  console.log(`[/${pattern}/] ${unique.length} unique`);
  for (const value of unique.slice(0, args.limit)) console.log('  ' + [...value].slice(0, args.clamp).join(''));
}
