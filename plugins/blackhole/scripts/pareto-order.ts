import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { checkBatch, selectBatch, unscoredIn } from './lib/pareto-order.ts';

// Prints the next batch of issue numbers as a JSON array, in `queue-dag.md` Step 4-5 order
// (wave, drain-first, stored Pareto priority, effort, oldest). Read-only: `queue.json` has a single writer.

const USAGE = 'Usage: bun run scripts/pareto-order.ts [--campaign-dir <dir>] [--limit <n>] [--require-scored] [--check-batch <n,n,...> [--light-only]]';
const DEFAULT_LIMIT = 4;

function main(): void {
  const flags = parseFlags(process.argv.slice(2));
  const unknown = unknownFlagKeys(flags, ['campaign-dir', 'limit', 'require-scored', 'check-batch', 'light-only']);
  const limit = flags.limit === undefined ? DEFAULT_LIMIT : Number(flags.limit);
  if (unknown.length || !Number.isInteger(limit) || limit < 1) {
    console.error(`${unknown.length ? `Unknown flag(s): ${unknown.join(', ')}` : `Invalid --limit: ${String(flags.limit)}`}\n${USAGE}`);
    process.exit(2);
  }
  const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole';
  const queuePath = path.join(path.resolve(process.cwd(), dir), 'queue.json');
  if (!fs.existsSync(queuePath)) {
    console.error(`pareto-order: no queue at ${queuePath}`);
    process.exit(1);
  }
  const queue = readJsonFile(queuePath, queuePath) as QueueJson & { user_queue_order?: number[] };
  if (flags['check-batch'] !== undefined) {
    const proposed = String(flags['check-batch']).split(',').filter(Boolean).map(Number);
    if (!proposed.length || proposed.some((n) => !Number.isInteger(n) || n < 1)) {
      console.error(`Invalid --check-batch: ${String(flags['check-batch'])}\n${USAGE}`);
      process.exit(2);
    }
    const r = checkBatch(queue.issues ?? {}, proposed, flags['light-only'] === true);
    if (!r.ok) {
      console.error(`pareto-order: drain first. The batch holds new issue(s) ${r.offenders.map((n) => `#${n}`).join(', ')} while spawnable drain item(s) ${r.skipped.map((n) => `#${n}`).join(', ')} are left out.`);
      process.exit(1);
    }
    console.log(JSON.stringify(proposed));
    return;
  }
  const batch = selectBatch(queue.issues ?? {}, limit, queue.user_queue_order ?? []);
  const unscored = flags['require-scored'] ? unscoredIn(queue.issues ?? {}, batch) : [];
  if (unscored.length) {
    console.error(`pareto-order: unscored ready issue(s) in the batch: ${unscored.map((n) => `#${n}`).join(', ')}. Run scripts/pareto-score.ts detect and apply first (forge-sync.md § Score on ingest).`);
    process.exit(1);
  }
  console.log(JSON.stringify(batch));
}

if (import.meta.main) main();
