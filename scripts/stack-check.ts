#!/usr/bin/env bun
import { scriptCommand } from './lib/script-command.ts';
import path from 'node:path';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { ownsBuildOutput } from './lib/build/paths.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import { campaignSlug } from './lib/forge-adapter/pr-landing.ts';
import type { ForgeType } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { readRecordedStackApi } from './lib/native-stack.ts';
import { adapterSnapshotIo, buildOpenPrSnapshot, prBaseRevs, PR_REF_PREFIX, type GitResult, type OpenPrSnapshot } from './lib/open-pr-snapshot.ts';
import { olderOnly } from './lib/stack-lifecycle.ts';
import { mergeTreeVerdict, pickParent, sharedFiles, type ConflictVerdict } from './lib/stack-overlap.ts';

// V-STACK-02 gate: a PR that would conflict with another open PR must be stacked on it. Exit codes
// follow merge-base-guard.ts: 0 proceed, 1 overlapping and not stacked, 2 usage, 3 could not check
// (an unreadable snapshot is never read as "no overlap").

export type GateResult = { exit: 0 | 1 | 3; message: string; parentBranch?: string; parentPr?: number };

type Conflicts = (
  me: { number: number; headSha: string; files?: readonly string[] | null },
  other: { number: number; headSha: string; files?: readonly string[] | null },
) => ConflictVerdict;

/** The `conflicts` callback over the PR refs: the merge-tree verdict narrowed to the files both PRs changed, each PR also measured against its own bases. */
export const gitConflicts =
  (git: (args: string[]) => GitResult, buildOutput: boolean, baseRevsOf: (pr: number) => readonly string[]): Conflicts =>
  (me, other) =>
    mergeTreeVerdict(git, `${PR_REF_PREFIX}${me.number}`, `${PR_REF_PREFIX}${other.number}`, undefined, undefined, buildOutput, sharedFiles(me, other), [
      baseRevsOf(me.number),
      baseRevsOf(other.number),
    ]);

/** Only older open PRs count: a younger overlapping PR is the one that must stack on this one. */
export const evaluateStackGate = (pr: number, snapshot: OpenPrSnapshot, conflicts: Conflicts, buildOutput = false): GateResult => {
  if (snapshot.status !== 'ok') return { exit: 3, message: `stack-check: could not read the open PRs: ${snapshot.reason}` };
  const result = pickParent(pr, olderOnly(pr, snapshot), { conflicts: (a, b) => conflicts(a, b), buildOutput });
  switch (result.kind) {
    case 'none':
      return { exit: 0, message: `stack-check: ok — PR #${pr} overlaps no open PR outside its own stack` };
    case 'unknown':
      return { exit: 3, message: `stack-check: could not decide for PR #${pr}: ${result.reason}` };
    case 'unstackable':
      return {
        exit: 0,
        message: `stack-check: exempt — PR #${pr} overlaps #${result.parent}, unstackable-parent:${result.reason}:#${result.parent}; hold the merge until #${result.parent} merges or closes`,
      };
    case 'keep':
      return {
        exit: 0,
        message: `stack-check: ok — PR #${pr} is stacked on #${result.parent}; ${result.alsoOverlaps.map((n) => `also-overlaps:#${n}`).join(', ')} in another chain, checked again once #${result.parent} lands`,
      };
    case 'defer':
      return {
        exit: 1,
        message:
          result.reason === 'native-stack'
            ? `V-STACK-02: PR #${pr} overlaps #${result.parent}, which is inside a native stack and not its top; wait for the stack to land or until #${result.parent} is the top`
            : `V-STACK-02: PR #${pr} overlaps #${result.parent} but the stack depth cap is reached; wait for the chain under #${result.parent} to land`,
      };
    case 'stack': {
      const also = result.alsoOverlaps.length > 0 ? ` It also overlaps #${result.alsoOverlaps.join(', #')} in another chain.` : '';
      return {
        exit: 1,
        parentBranch: result.parentBranch,
        parentPr: result.parent,
        message: `V-STACK-02: PR #${pr} overlaps open PR #${result.parent} but is not stacked on it. Retarget it to ${result.parentBranch} and merge that branch in (no rebase, no force push).${also}`,
      };
    }
  }
};

const FORGES = ['github', 'gitea', 'gitlab'];
const KNOWN_KEYS = ['pr', 'open-prs', 'fix', 'repo-slug', 'repo-root', 'forge', 'queue'];

const usage = (): never => {
  console.error(
    'Usage: bun run scripts/stack-check.ts --pr <N> [--fix] [--open-prs <snapshot.json>]\n' +
      '       bun run scripts/stack-check.ts --pr <N> --repo-slug <owner/repo> [--repo-root <abs>] [--queue <abs queue.json>] [--forge github|gitea|gitlab]\n' +
      '--open-prs serves the mcp channel, where scripts cannot reach the forge: a shared file other than a regenerated one counts as the overlap.\n' +
      'Exit: 0 ok, 1 overlapping and not stacked, 2 usage, 3 could not check.',
  );
  return process.exit(2);
};

const readSnapshotFile = (file: string): OpenPrSnapshot | null => {
  try {
    const parsed = readJsonFile(file, file) as OpenPrSnapshot;
    if (!parsed) return null;
    if (parsed.status === 'ok') return Array.isArray(parsed.prs) ? parsed : null;
    return parsed.status === 'unknown' ? parsed : null;
  } catch {
    return null;
  }
};

const main = async (): Promise<number> => {
  const flags = parseFlags(process.argv.slice(2));
  if (unknownFlagKeys(flags, KNOWN_KEYS).length > 0) usage();
  const pr = typeof flags.pr === 'string' ? Number(flags.pr) : NaN;
  if (!Number.isInteger(pr) || pr < 1) usage();

  const queue = typeof flags.queue === 'string' ? flags.queue : undefined;
  const repoRoot = path.resolve(typeof flags['repo-root'] === 'string' ? flags['repo-root'] : process.cwd());
  const buildOutput = ownsBuildOutput(repoRoot);
  let snapshot: OpenPrSnapshot | null;
  let conflicts: Conflicts;
  if (typeof flags['open-prs'] === 'string') {
    snapshot = readSnapshotFile(flags['open-prs']);
    conflicts = () => 'conflict';
  } else {
    if (typeof flags['repo-slug'] !== 'string') usage();
    const forgeFlag = typeof flags.forge === 'string' ? flags.forge : 'github';
    if (!FORGES.includes(forgeFlag)) usage();
    const forge = forgeFlag as ForgeType;
    const adapter = createForgeAdapter({ repo: campaignSlug(forge, flags['repo-slug'] as string, { queue, checkout: repoRoot }), forge, checkout: repoRoot });
    snapshot = await buildOpenPrSnapshot(
      adapterSnapshotIo(adapter, repoRoot, path.join(repoRoot, '.blackhole', 'pr-files-cache.json'), readRecordedStackApi(path.join(repoRoot, '.blackhole'))),
    );
    conflicts = gitConflicts((args) => {
      const r = Bun.spawnSync(['git', ...args], { cwd: repoRoot });
      return { code: r.exitCode ?? 1, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
    }, buildOutput, prBaseRevs(snapshot));
  }

  const result = snapshot
    ? evaluateStackGate(pr, snapshot, conflicts, buildOutput)
    : ({ exit: 3, message: `stack-check: ${flags['open-prs']} is not a readable open-PR snapshot` } as GateResult);
  (result.exit === 0 ? console.log : console.error)(result.message);
  if (result.exit === 1 && flags.fix === true) {
    const parentBranch = result.parentBranch ?? '<parent-branch>';
    console.error(
      `fix: ${scriptCommand('stack-repair.ts')} restack --queue ${queue ?? '.blackhole/queue.json'} --repo-slug <owner/repo> --repo-root <abs> --forge ${typeof flags.forge === 'string' ? flags.forge : 'github'} --child-issue <issue of PR #${pr}> --parent-branch ${parentBranch}${result.parentPr === undefined ? '' : ` --parent-pr ${result.parentPr}`} --apply`,
    );
  }
  return result.exit;
};

// An unexpected throw is "could not check" (3), never the "overlapping and not stacked" refusal (1).
const run = async (): Promise<number> => {
  try {
    return await main();
  } catch (err) {
    console.error(`stack-check: could not check: ${err instanceof Error ? err.message : String(err)}`);
    return 3;
  }
};

if (import.meta.main) process.exit(await run());
