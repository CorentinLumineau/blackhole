#!/usr/bin/env bun
import path from 'node:path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { guardNativeMember, readRecordedStackApi, type NativeAction } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot, type OpenPrSnapshot } from './lib/open-pr-snapshot.ts';

// Guards on a PR that belongs to an open GitHub native stack (ADR-078). Exit codes follow
// stack-check.ts: 0 allowed, 1 refused, 2 usage, 3 could not decide (an unreadable snapshot is
// never read as "not in a stack").

export type GuardResult = { exit: 0 | 1 | 3; message: string };

const ACTIONS: NativeAction[] = ['merge', 'retarget', 'parent', 'fold'];
const KNOWN_KEYS = ['action', 'pr', 'repo-slug', 'repo-root'];
const REPO_SLUG_RE = /^[^/\s]+\/[^/\s]+$/;

/** Decide a guard `action` for PR `pr` from the open-PR `snapshot`: exit 3 when it cannot decide (unreadable snapshot or PR absent), 1 when a native-stack rule refuses, else 0. */
export const evaluateGuard = (action: NativeAction, pr: number, snapshot: OpenPrSnapshot): GuardResult => {
  if (snapshot.status !== 'ok') return { exit: 3, message: `native-stack: could not read the open PRs: ${snapshot.reason}` };
  const member = snapshot.prs.find((p) => p.number === pr);
  if (!member) return { exit: 3, message: `native-stack: PR #${pr} is not in the open-PR snapshot` };
  const verdict = guardNativeMember(action, member);
  return verdict.allowed
    ? { exit: 0, message: `native-stack: ${action} of PR #${pr} allowed` }
    : { exit: 1, message: `native-stack: ${action} of PR #${pr} refused: ${verdict.reason}` };
};

const usage = (): never => {
  console.error(
    'Usage: bun run scripts/native-stack.ts guard --action merge|retarget|parent|fold --pr <N> --repo-slug <owner/repo> --repo-root <abs>\n' +
      'Exit: 0 allowed, 1 refused, 2 usage, 3 could not decide.',
  );
  return process.exit(2);
};

const main = async (argv: string[]): Promise<number> => {
  if (argv[0] !== 'guard') usage();
  const flags = parseFlags(argv.slice(1));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  const action = flags.action as NativeAction;
  const pr = typeof flags.pr === 'string' ? Number(flags.pr) : NaN;
  if (!ACTIONS.includes(action) || !Number.isInteger(pr) || pr < 1) usage();
  const repoSlug = flags['repo-slug'];
  const rawRepoRoot = flags['repo-root'];
  if (
    typeof repoSlug !== 'string' ||
    !REPO_SLUG_RE.test(repoSlug) ||
    typeof rawRepoRoot !== 'string' ||
    !path.isAbsolute(rawRepoRoot)
  ) {
    return usage();
  }

  const repoRoot = path.resolve(rawRepoRoot);
  const campaignDir = path.join(repoRoot, '.blackhole');
  // Without a recorded `available` stack API no PR is treated as a stack member: behaviour before native stacks.
  const stackApi = readRecordedStackApi(campaignDir);
  if (stackApi !== 'available') {
    console.log(`native-stack: stack API ${stackApi}; ${action} of PR #${pr} allowed`);
    return 0;
  }
  const adapter = createForgeAdapter({ repo: repoSlug, forge: 'github' });
  const snapshot = await buildOpenPrSnapshot(adapterSnapshotIo(adapter, repoRoot, path.join(campaignDir, 'pr-files-cache.json'), stackApi));
  const result = evaluateGuard(action, pr, snapshot);
  (result.exit === 1 || result.exit === 3 ? console.error : console.log)(result.message);
  return result.exit;
};

const run = async (): Promise<number> => {
  try {
    return await main(process.argv.slice(2));
  } catch (err) {
    console.error(`native-stack: could not decide: ${err instanceof Error ? err.message : String(err)}`);
    return 3;
  }
};

if (import.meta.main) process.exit(await run());
