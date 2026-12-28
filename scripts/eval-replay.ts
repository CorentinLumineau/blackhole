import * as path from 'path';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { DEFAULT_EVALS_REL } from './lib/eval/fixture-lock.ts';
import { replayAll } from './lib/eval/replay.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const USAGE = 'Usage: bun run eval:replay [--evals-root <dir>] [--repo-root <dir>] [--json]';

export function runCli(argv: string[]): number {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['evals-root', 'repo-root', 'json']);
  if (unknown.length > 0) {
    console.error(`Unknown flag(s): ${unknown.join(', ')}\n${USAGE}`);
    return 2;
  }

  let json: boolean;
  try {
    json = booleanFlag(flags, 'json');
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
    return 2;
  }

  const rawRepoRoot = flags['repo-root'];
  if (rawRepoRoot !== undefined && (typeof rawRepoRoot !== 'string' || rawRepoRoot.trim() === '')) {
    console.error(`--repo-root requires a non-empty value\n${USAGE}`);
    return 2;
  }

  const rawEvalsRoot = flags['evals-root'];
  if (rawEvalsRoot !== undefined && (typeof rawEvalsRoot !== 'string' || rawEvalsRoot.trim() === '')) {
    console.error(`--evals-root requires a non-empty value\n${USAGE}`);
    return 2;
  }

  const repoRoot = rawRepoRoot !== undefined ? path.resolve(rawRepoRoot) : REPO_ROOT;
  const evalsRoot =
    rawEvalsRoot !== undefined ? path.resolve(rawEvalsRoot) : path.join(repoRoot, DEFAULT_EVALS_REL);

  const res = replayAll(evalsRoot, { repoRoot });
  if (json) {
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }

  for (const r of res.reviewers) {
    const icon = r.pass ? '✓' : '✗';
    const detail = r.pass
      ? `${r.reviewerKind} (${r.expected_vcodes.length} codes)`
      : r.error ??
        [
          r.missing.length ? `missing: ${r.missing.join(', ')}` : '',
          r.underSeverity.length ? `under-severity: ${r.underSeverity.join(', ')}` : '',
          r.cleanBlocksCount ? `clean blocks: ${r.cleanBlocksCount}` : '',
        ]
          .filter(Boolean)
          .join('; ');
    console.log(`  ${icon} reviewer/${r.id} — ${detail}`);
  }

  for (const w of res.workers) {
    const icon = w.pass ? '✓' : '✗';
    const passed = w.results.filter((x) => x.status === 'pass' || x.status === 'known').length;
    console.log(`  ${icon} worker/${w.id} — ${passed}/${w.results.length} assertions passed`);
    for (const item of w.results) {
      if (item.status === 'fail' || item.status === 'error') {
        console.log(`      ✗ ${item.row} ${item.name}: ${item.message}`);
      }
    }
  }

  const total = res.reviewers.length + res.workers.length;
  const passedCount = res.reviewers.filter((r) => r.pass).length + res.workers.filter((w) => w.pass).length;
  console.log(`\nOffline replay: ${passedCount}/${total} fixtures passed`);
  return res.ok ? 0 : 1;
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
