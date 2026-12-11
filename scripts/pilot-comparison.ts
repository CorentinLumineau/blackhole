import * as fs from 'fs';
import { parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { buildComparison, renderComparison, type PilotPrFact } from './lib/pilot-comparison.ts';

// Usage: bun run scripts/pilot-comparison.ts --prs <file> [--queue <path>] [--ledger <path>] [--json]
// Read-only: prints initiative-milestone PRs against singleton PRs; exit 0, 1 on a missing input, 2 on bad usage.
const usage = 'usage: pilot-comparison.ts --prs <file> [--queue <path>] [--ledger <path>] [--json]';

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  const fail = (message: string, code: number): never => {
    console.error(`pilot-comparison: ${message}${code === 2 ? `\n${usage}` : ''}`);
    return process.exit(code);
  };
  if (typeof flags.prs !== 'string') fail('--prs <file> is required', 2);
  for (const key of ['queue', 'ledger']) if (flags[key] === true) fail(`--${key} requires a value`, 2);
  const paths = {
    prs: String(flags.prs),
    queue: typeof flags.queue === 'string' ? flags.queue : '.blackhole/queue.json',
    ledger: typeof flags.ledger === 'string' ? flags.ledger : '.blackhole/findings-ledger.json',
  };
  for (const [name, path] of Object.entries(paths)) if (!fs.existsSync(path)) fail(`${name} not found: ${path}`, 1);
  const prs = readJsonFile(paths.prs, paths.prs) as PilotPrFact[];
  const queue = readJsonFile(paths.queue, paths.queue) as Parameters<typeof buildComparison>[0]['queue'];
  const ledger = readJsonFile(paths.ledger, paths.ledger) as Parameters<typeof buildComparison>[0]['ledger'];
  const table = buildComparison({ prs, queue, ledger });
  console.log(flags.json === true ? JSON.stringify(table, null, 2) : renderComparison(table));
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`pilot-comparison: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
