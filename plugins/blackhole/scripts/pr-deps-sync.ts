#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { isForgeType, resolveForgeForRepo } from './lib/forge-detection.ts';
import { syncPrDependencies } from './lib/pr-dependencies.ts';

// Two-way PR-dependency sync (forge-sync.md § 6.8): mirrors each open queue PR's dependencies
// onto the forge (stack first, native "blocked by" otherwise, PR-body line as the fallback), the
// edges of an issue with no PR yet as native edges only, and each `epic_parent` as a native
// sub-issue link, and reads the forge's back into `depends_on` and `epic_parent`. Prints the plan as JSON. With `--apply` it writes the
// forge and the updated queue to `--out`, which the orchestrator installs through the
// state-write-guard; it never writes the live queue.json. Exit 0 clean, 1 some PR failed, 2 usage.

const USAGE =
  'Usage: bun run scripts/pr-deps-sync.ts --campaign-dir <.blackhole> [--apply --out <queue.json.tmp>]';

/** The stderr line naming every issue whose forge has no native dependency feature; null when there is none. */
export function bodyOnlyNotice(rows: Array<{ issue: number; native: boolean; pr?: number | null }>): string | null {
  const off = rows.filter((r) => !r.native);
  const withPr = off.filter((r) => r.pr !== null).map((r) => `#${r.issue}`);
  const noPr = off.filter((r) => r.pr === null).map((r) => `#${r.issue}`);
  const parts = [
    withPr.length ? `no native dependency feature (HTTP 404/410) for ${withPr.join(', ')}: their edges are PR-body lines` : null,
    noPr.length ? `no native dependency feature (HTTP 404/410) for ${noPr.join(', ')}: no PR yet, so their edges are not mirrored` : null,
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join('; ') : null;
}

/** The stderr lines for work the forge cannot hold, one per skipped row; null when nothing was skipped. */
export function skippedNotice(skipped: Array<{ kind: string; issue?: number; reason: string }>): string | null {
  return skipped.length ? skipped.map((s) => `skipped ${s.kind}${s.issue === undefined ? '' : ` #${s.issue}`}: ${s.reason}`).join('\n') : null;
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));
  const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : null;
  const apply = booleanFlag(flags, 'apply', (message) => {
    console.error(`${message}\n${USAGE}`);
    return process.exit(2);
  });
  const out = typeof flags.out === 'string' ? flags.out : null;
  if (!dir || (apply && !out)) {
    console.error(USAGE);
    return 2;
  }
  const config = readJsonFile(path.join(dir, 'config.json'), 'config.json') as { repo?: string; forge?: string };
  const queuePath = path.join(dir, 'queue.json');
  const queue = readJsonFile(queuePath, 'queue.json') as Parameters<typeof syncPrDependencies>[1];
  if (!config.repo) {
    console.error('config.json has no repo');
    return 2;
  }
  const checkout = path.dirname(path.resolve(dir));
  const resolved = resolveForgeForRepo(checkout, config.forge);
  const forge = resolved.ok ? resolved.forge : config.forge && isForgeType(config.forge) ? config.forge : 'github';
  const adapter = createForgeAdapter({ repo: config.repo, forge, checkout });
  // Gitea's repo string may carry the host; dependency refs name `owner/name`.
  const repo = config.repo.split('/').slice(-2).join('/');
  const result = await syncPrDependencies(adapter, queue, { apply, repo, queuePath });
  if (result.queue && out) fs.writeFileSync(out, `${JSON.stringify(result.queue, null, 2)}\n`);
  console.log(
    JSON.stringify(
      { rows: result.rows, sub_issue_rows: result.sub_issue_rows, skipped: result.skipped, deferred_reads: result.deferred_reads, errors: result.errors },
      null,
      2,
    ),
  );
  const notice = bodyOnlyNotice(result.rows);
  if (notice) console.error(notice);
  const skippedLines = skippedNotice(result.skipped);
  if (skippedLines) console.error(skippedLines);
  return result.errors.length ? 1 : 0;
}

if (import.meta.main) process.exitCode = await main();
