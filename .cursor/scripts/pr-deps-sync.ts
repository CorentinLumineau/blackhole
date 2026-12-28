#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { readJsonFile } from './lib/fs.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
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

const KNOWN_FLAGS = ['campaign-dir', 'apply', 'out'];

/** Parses CLI flags; returns `{ error }` on invalid usage (exit 2), with `null` for bare USAGE. */
export function parseCliArgs(argv: string[]): { dir: string; apply: boolean; out: string | null } | { error: string | null } {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length > 0) return { error: `Unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}` };
  let apply: boolean;
  try {
    apply = booleanFlag(flags, 'apply');
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  const dirFlag = flags['campaign-dir'];
  if (dirFlag === undefined) return { error: null };
  if (typeof dirFlag !== 'string' || dirFlag.trim() === '') {
    return { error: `Invalid --campaign-dir: ${String(dirFlag)}` };
  }
  const outFlag = flags.out;
  if (outFlag === true || (typeof outFlag === 'string' && outFlag.trim() === '')) {
    return { error: `Invalid --out: ${String(outFlag)}` };
  }
  if (outFlag !== undefined && !apply) {
    return { error: '--out requires --apply' };
  }
  if (apply && outFlag === undefined) return { error: null };
  return { dir: dirFlag, apply, out: outFlag ?? null };
}

async function main(): Promise<number> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if ('error' in parsed) {
    console.error(parsed.error ? `${parsed.error}\n${USAGE}` : USAGE);
    return 2;
  }
  const { dir, apply, out } = parsed;
  const config = readJsonFile(path.join(dir, 'config.json'), 'config.json') as { repo?: string; forge?: string };
  const queuePath = path.join(dir, 'queue.json');
  const queue = readJsonFile(queuePath, 'queue.json') as Parameters<typeof syncPrDependencies>[1];
  if (!config.repo) {
    console.error('config.json has no repo');
    return 2;
  }
  const adapter = adapterForCampaign(dir, { repo: config.repo, forge: config.forge });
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
