import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { COUNT_LIMIT } from './lib/campaign-status/forge.ts';
import { closedIssues } from './lib/campaign-status/merged.ts';
import { acquireClaims, checkClaim, claimHolder, gitClaimStore, holderName, releaseClaims, standingOf, type ClaimStore } from './lib/claim-ref.ts';
import { guardAfterClaim } from './lib/claim-sync.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ClaimGuard, ClaimResult, ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { LANE_NAME, readLaneConfig } from './lib/lane.ts';
import { countOpenAgentPrs, evaluateOpenPrCap, OPEN_PR_CAP_EXEMPT_LABEL, readMaxOpenAgentPrs } from './lib/open-pr-cap.ts';
import { liveMarker } from './lib/record-adoption.ts';

// Usage: bun run scripts/claim.ts (--claim <N> | --release <N> | --check <N>) [--campaign-dir <dir>] [--lane <name>]
//        [--user <login>] [--lease-hours <h>] [--now <epoch ms>]
// Claims or releases one issue for this campaign and prints one JSON line `{verdict, issue, lane, user?, held_by?}`.
// The claim ref decides who holds it (`lib/claim-ref.ts`), with or without a lane; `held_by` is then `<lane>@<holder>`.
// The lane's label and assignee (ADR-054 C4) follow. `warning` says the forge took no ref and only the labels protect
// the issue. `--check`, run before a push and before a merge, answers `OWN` (and renews), `LOST`, `NONE` (no claim)
// or `UNAVAILABLE` (no repository with an `origin`): on `LOST` stop, the issue is another holder's. `HELD` also answers for an open PR linking the issue
// (`open-pr`) and a recently pushed issue branch that is not this campaign's own (`branch:<ref>`);
// the branch leg reads the remote refs fetched at turn start. `CAP-REACHED` refuses new work when
// open agent PRs reach `wave_scheduling.max_open_agent_prs` (default 6; fixing an existing open PR
// and `priority:P0` issues stay exempt). No lane (flag, then `catchup.lane`) writes nothing: it
// probes the forge for those peers and prints `SKIP` with `probed: true` when none holds the issue,
// or `probed: false` when the config has no `repo` to read. Exit 0 on every verdict, 2 on bad
// usage, 1 on a forge failure (message on stderr): the orchestrator never dispatches an issue it
// could not claim.
const USAGE = 'usage: claim.ts (--claim <N> | --release <N> | --check <N>) [--campaign-dir <dir>] [--lane <name>] [--user <login>] [--lease-hours <h>] [--now <epoch ms>]';

export class UsageError extends Error {}

const issueNumber = (value: string | true | undefined, flag: string): number | null => {
  if (value === undefined) return null;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`--${flag} needs an issue number`);
  return n;
};

type Config = { repo?: string; forge?: string; catchup?: unknown; wave_scheduling?: unknown };

/** Runs `git <args>` in `cwd`; stdout, or null when git fails or is absent. */
export type GitRunner = (cwd: string, args: string[]) => string | null;

export const runGit: GitRunner = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};

/** The queue entry's own view of the issue and the remote refs, for the claim guard. */
export const guardFor = (
  campaignDir: string,
  issue: number,
  git: GitRunner,
): { guard: Omit<ClaimGuard, 'probeOnly'>; entryPr: number | null; adoptedPr: number | null } => {
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as { issues?: Record<string, { pr?: unknown; worktree?: unknown; adopted?: unknown }> }) : {};
  const entry = queue.issues?.[String(issue)];
  const worktree = typeof entry?.worktree === 'string' && fs.existsSync(entry.worktree) ? entry.worktree : null;
  const ownBranch = worktree ? (git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null) : null;
  const refs = git(path.dirname(path.resolve(campaignDir)), ['for-each-ref', '--format=%(refname:short)%09%(committerdate:iso-strict)', 'refs/remotes/origin']) ?? '';
  const branches = refs.split(/\r?\n/).map((line) => line.split('\t')).filter((cols) => cols.length === 2 && cols[0] !== '').map(([ref, committedAt]) => ({ ref, committedAt }));
  const marker = entry ? liveMarker(entry as Parameters<typeof liveMarker>[0]) : null;
  const adopted = marker !== null;
  const entryPr = typeof entry?.pr === 'number' ? entry.pr : null;
  const adoptedPr = marker ? marker.pr : null;
  return {
    guard: { hasOwnPr: entryPr !== null, ...(adopted ? { adopted } : {}), branches, ownBranch },
    entryPr,
    adoptedPr,
  };
};

/** Asks the forge whether a peer holds `issue` (an open linking PR, another lane's label, a recent non-own issue branch) without writing anything; the claim result is `HELD` or `CLEAR`. */
export async function probeIssue(
  adapter: ForgeAdapter,
  issue: number,
  guard: Omit<ClaimGuard, 'probeOnly'>,
  opts: { leaseHours: number; now?: number },
): Promise<Awaited<ReturnType<ForgeAdapter['claim']>>> {
  return adapter.claim(issue, '', '', { leaseHours: opts.leaseHours, now: opts.now, guard: { probeOnly: true, ...guard } });
}

/**
 * Runs one claim, release or check and returns the line to print. `adapter`, `git` and `store` replace the configured forge, the
 * git calls and the claim refs, for a test; with an `adapter` and no `store` there are no claim refs.
 */
export async function runClaim(argv: string[], opts: { adapter?: ForgeAdapter; git?: GitRunner; store?: ClaimStore } = {}): Promise<Record<string, unknown>> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['claim', 'release', 'check', 'campaign-dir', 'lane', 'user', 'lease-hours', 'now']);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const claim = issueNumber(flags.claim, 'claim');
  const release = issueNumber(flags.release, 'release');
  const check = issueNumber(flags.check, 'check');
  const asked = [claim, release, check].filter((n) => n !== null);
  if (asked.length !== 1) throw new UsageError('give exactly one of --claim, --release or --check');
  const [issue] = asked;
  for (const key of ['campaign-dir', 'lane', 'user', 'lease-hours', 'now'] as const) if (flags[key] === true) throw new UsageError(`--${key} needs a value`);

  const campaignDir = path.resolve(process.cwd(), typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole');
  const configPath = path.join(campaignDir, 'config.json');
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Config) : {};
  const fromConfig = readLaneConfig(config);
  if (typeof flags.lane === 'string' && !LANE_NAME.test(flags.lane)) throw new UsageError('--lane must match [a-z0-9][a-z0-9._-]*');
  const lane = typeof flags.lane === 'string' ? flags.lane : fromConfig.lane;
  const leaseHours = typeof flags['lease-hours'] === 'string' ? Number(flags['lease-hours']) : fromConfig.leaseHours;
  if (!(leaseHours > 0)) throw new UsageError('--lease-hours must be a number > 0');
  const now = typeof flags.now === 'string' ? Number(flags.now) : undefined;
  if (now !== undefined && !Number.isFinite(now)) throw new UsageError('--now must be epoch milliseconds');

  const claimedAt = now ?? Date.now();
  const me = claimHolder(campaignDir, resolveInitiativeLane(lane));
  const store = opts.store ?? (opts.adapter ? null : gitClaimStore(path.dirname(campaignDir)));
  if (check !== null) {
    if (!store) return { verdict: 'UNAVAILABLE', issue };
    const found = checkClaim(store, issue, me, claimedAt);
    return found.verdict === 'LOST' ? { verdict: 'LOST', held_by: holderName(found.by), issue } : { ...found, issue };
  }
  if (release !== null && store) releaseClaims(store, [issue], me, claimedAt);

  if (lane === null && (release !== null || !config.repo)) return { verdict: 'SKIP', reason: 'no lane configured', ...(release === null ? { probed: false } : {}) };
  const cap = release === null ? readMaxOpenAgentPrs(config) : null;
  if (!config.repo && !opts.adapter) throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
  const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge });
  if (release !== null) return { ...(await adapter.release(issue, lane as string)), issue, lane };

  const { guard, entryPr, adoptedPr } = guardFor(campaignDir, issue, opts.git ?? runGit);
  const openPrs = typeof adapter.prList === 'function' ? await adapter.prList({ state: 'open', limit: COUNT_LIMIT }) : [];
  const listTruncated = openPrs.length >= COUNT_LIMIT;
  // Confirm an existing PR is actually open on the forge; a stale closed PR number in queue.json never bypasses the cap.
  const isFixingExistingPr = openPrs.some(
    (p) =>
      p.state === 'OPEN' &&
      ((entryPr !== null && p.number === entryPr) ||
        (adoptedPr !== null && p.number === adoptedPr) ||
        closedIssues(p.body ?? '').includes(issue)),
  );
  const openAgentPrs = countOpenAgentPrs(openPrs, { lane });
  if (cap !== null && (openAgentPrs >= cap || listTruncated) && !isFixingExistingPr) {
    const p0Issues =
      typeof adapter.issueList === 'function'
        ? await adapter.issueList({ state: 'open', labels: [OPEN_PR_CAP_EXEMPT_LABEL], limit: COUNT_LIMIT })
        : [];
    const isPriorityP0 = p0Issues.some(
      (i) => i.number === issue && i.labels.some((l) => l.name === OPEN_PR_CAP_EXEMPT_LABEL),
    );
    const decision = evaluateOpenPrCap({
      openPrs,
      issue,
      cap,
      isFixingExistingPr,
      isPriorityP0,
      lane,
      listTruncated,
    });
    if (!decision.allowed) {
      return {
        verdict: 'CAP-REACHED',
        issue,
        lane,
        open_agent_prs: decision.openAgentPrs,
        cap: decision.cap,
        reason: decision.reason,
      };
    }
  }

  const got = store ? acquireClaims(store, [issue], me, claimedAt) : null;
  if (got?.lost.length) return { verdict: 'HELD', held_by: holderName(got.lost[0].by), issue, lane };
  const before = got?.before.get(issue) ?? null;
  const label = async (): Promise<{ claim: ClaimResult; user?: string }> => {
    const known = guardAfterClaim(guard, before, me);
    if (lane === null) return { claim: await probeIssue(adapter, issue, known, { leaseHours, now }) };
    const user = typeof flags.user === 'string' ? flags.user : await adapter.viewerLogin();
    return { claim: await adapter.claim(issue, lane, user, { leaseHours, now, guard: known }), user };
  };
  // A ref won just now is given back when the issue turns out not to be ours to work.
  const undo = (): void => {
    if (store && got?.won.length && standingOf(before, me, claimedAt) !== 'mine') releaseClaims(store, [issue], me, claimedAt);
  };
  let labelled: Awaited<ReturnType<typeof label>>;
  try {
    labelled = await label();
  } catch (error) {
    undo();
    throw error;
  }
  const { claim: result, user } = labelled;
  if (result.verdict === 'HELD' || result.verdict === 'CLOSED') undo();
  const warning = got?.refused ? { warning: `the forge took no claim ref (${got.refused}); only the labels protect #${issue}` } : {};
  if (lane === null) return result.verdict === 'HELD' ? { ...result, issue, lane } : { verdict: 'SKIP', reason: 'no lane configured', probed: true, ...warning };
  return { ...result, issue, lane, user, ...warning };
}

const main = async (): Promise<void> => {
  try {
    console.log(JSON.stringify(await runClaim(process.argv.slice(2))));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) {
      console.error(`claim: ${message}\n${USAGE}`);
      process.exit(2);
    }
    console.error(`claim: ${message}`);
    process.exit(1);
  }
};

if (import.meta.main) await main();
