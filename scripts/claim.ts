import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { awaitsAcceptance, isOutsidePr, readTrustedAuthors, waitsOnForge } from './lib/author-trust.ts';
import { ACCEPTANCE_WAIT } from './lib/campaign-status/blocked-classes.ts';
import { COUNT_LIMIT } from './lib/campaign-status/forge.ts';
import { closedIssues } from './lib/campaign-status/merged.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import type { QueueIssue, QueueJson } from './lib/campaign-status/types.ts';
import { acquireClaims, checkClaim, claimHolder, gitClaimStore, holderName, releaseClaims, standingOf, type ClaimStore } from './lib/claim-ref.ts';
import { hasClaimMarker, otherMarkerHolder, readMarkerAuthors, readMarkerLeaseMs, SESSION_ID, sessionFromEnv } from './lib/claim-marker.ts';
import { guardAfterClaim } from './lib/claim-sync.ts';
import { errorLine } from './lib/error-line.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import { claimUser } from './lib/forge-adapter/claim.ts';
import type { ClaimGuard, ClaimResult, ForgeAdapter } from './lib/forge-adapter/types.ts';
import { readJsonFile } from './lib/fs.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { LANE_NAME, readLaneConfig } from './lib/lane.ts';
import { notBeforeHold } from './lib/not-before.ts';
import { countOpenAgentPrs, evaluateOpenPrCap, OPEN_PR_CAP_EXEMPT_LABEL, readMaxOpenAgentPrs } from './lib/open-pr-cap.ts';
import { answeredPrHolds } from './lib/owner-hold.ts';
import { liveMarker } from './lib/record-adoption.ts';
import { resolveCampaignDir, UsageError } from './lib/claim-cli.ts';

// Usage: bun run scripts/claim.ts (--claim <N>[,<N>...] | --release <N> | --check <N>) [--campaign-dir <dir>] [--lane <name>]
//        [--user <login>] [--session <id>] [--lease-hours <h>] [--now <epoch ms>]
// Claims or releases one issue for this campaign and prints one JSON line `{verdict, issue, lane, user?, held_by?}`.
// `--claim` with several issues claims a group as one: every issue or none. The line then also has `issues`, and `issue` is
// the lead, or the one that stopped the claim.
// The claim ref decides who holds it (`lib/claim-ref.ts`), with or without a lane; `held_by` is then `<lane>@<holder>`.
// Claim and release also honour a host repository's per-session claim markers (`lib/claim-marker.ts`) as `--session`, else
// the harness session id from the env: when another session holds the oldest live marker for this lane, `--claim` answers
// `HELD` (`<lane>@<session>`) without writing a ref or label, and `--release` answers `HELD` and leaves both in place.
// The lane's label and assignee (ADR-054 C4) follow. `warning` says the forge took no ref and only the labels protect
// the issue, or which refs and labels a refused claim could not give back.
// `--check`, run before a push and before a merge, answers `OWN` (and renews), `LOST`, `NONE` (no claim)
// or `UNAVAILABLE` (no repository with an `origin`): on `LOST` stop, the issue is another holder's. `HELD` also answers for an open PR linking the issue
// (`open-pr`) and a recently pushed issue branch that is not this campaign's own (`branch:<ref>`);
// the branch leg reads the remote refs fetched at turn start. An issue the owner has not accepted (`lib/author-trust.ts`) is
// `HELD` by `awaiting-acceptance` before anything is written; one with no queue entry, or with a text edited since
// the owner accepted it, is judged by what the forge says now. One whose synced `Not before:` time is still ahead is `HELD` by
// `not-before:<time>`, also before anything is written (`lib/not-before.ts`). `CAP-REACHED` refuses new work when
// open agent PRs reach `wave_scheduling.max_open_agent_prs` (default 6; a draft an owner
// decision holds does not count, and fixing an existing open PR and `priority:P0` issues stay exempt). No lane (flag, then `catchup.lane`) writes nothing: it
// probes the forge for those peers and prints `SKIP` with `probed: true` when none holds the issue,
// or `probed: false` when the config has no `repo` to read. Exit 0 on every verdict, 2 on bad
// usage, 1 on a forge failure (message on stderr): the orchestrator never dispatches an issue it
// could not claim.
const USAGE = 'usage: claim.ts (--claim <N>[,<N>...] | --release <N> | --check <N>) [--campaign-dir <dir>] [--lane <name>] [--user <login>] [--session <id>] [--lease-hours <h>] [--now <epoch ms>]';

export { UsageError };

const issueNumber = (value: string | true | undefined, flag: string): number | null => {
  if (value === undefined) return null;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`--${flag} needs an issue number`);
  return n;
};

/** The issues of `--claim`, lowest first; one number, or the comma-separated members of a group. */
const issueList = (value: string | true | undefined): number[] | null =>
  value === undefined ? null : [...new Set((typeof value === 'string' ? value.split(',') : [value]).map((part) => issueNumber(part, 'claim') as number))].sort((a, b) => a - b);

type Config = { repo?: string; forge?: string; trusted_authors?: unknown; trusted_marker_authors?: unknown; claim_marker_lease_hours?: unknown; catchup?: unknown; wave_scheduling?: unknown };

/** Runs `git <args>` in `cwd`; stdout, or null when git fails or is absent. */
export type GitRunner = (cwd: string, args: string[]) => string | null;

export const runGit: GitRunner = (cwd, args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};

type GuardQueueIssues = Record<string, { pr?: unknown; worktree?: unknown; adopted?: unknown }>;

/** Shared snapshot of `queue.json` issues and `refs/remotes/origin` branches for batch claim guards. */
export type GuardContext = {
  issues: GuardQueueIssues;
  branches: Array<{ ref: string; committedAt: string }>;
};

/** Loads `queue.json` and enumerates `refs/remotes/origin` once so batch callers avoid N+1 disk/git reads. */
export const readGuardContext = (campaignDir: string, git: GitRunner): GuardContext => {
  const queuePath = path.join(campaignDir, 'queue.json');
  const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as { issues?: GuardQueueIssues }) : {};
  const refs = git(path.dirname(path.resolve(campaignDir)), ['for-each-ref', '--format=%(refname:short)%09%(committerdate:iso-strict)', 'refs/remotes/origin']) ?? '';
  const branches = refs
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter((cols) => cols.length === 2 && cols[0] !== '')
    .map(([ref, committedAt]) => ({ ref, committedAt }));
  return { issues: queue.issues ?? {}, branches };
};

/** The queue entry's own view of the issue and the remote refs, for the claim guard. */
export const guardFor = (
  campaignDir: string,
  issue: number,
  git: GitRunner,
  context?: GuardContext,
): { guard: Omit<ClaimGuard, 'probeOnly'>; entryPr: number | null; adoptedPr: number | null } => {
  const { issues, branches } = context ?? readGuardContext(campaignDir, git);
  const entry = issues[String(issue)];
  const worktree = typeof entry?.worktree === 'string' && fs.existsSync(entry.worktree) ? entry.worktree : null;
  const ownBranch = worktree ? (git(worktree, ['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() || null) : null;
  const marker = entry ? liveMarker(entry as Parameters<typeof liveMarker>[0]) : null;
  const adopted = marker !== null;
  const entryPr = typeof entry?.pr === 'number' ? entry.pr : null;
  const adoptedPr = marker ? marker.pr : null;
  return {
    guard: { hasOwnPr: entryPr !== null, ...(adopted ? { adopted } : {}), branches: [...branches], ownBranch },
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

/** The issues of the campaign's queue; none before the first sync wrote it. */
function queuedIssues(campaignDir: string): Record<string, QueueIssue> {
  const queuePath = path.join(campaignDir, 'queue.json');
  return fs.existsSync(queuePath) ? ((readJsonFile(queuePath, queuePath) as QueueJson).issues ?? {}) : {};
}

/** The pull requests the owner holds. Decisions that cannot be read in full hold none: a release among them could be the row that is lost. */
function readHolds(campaignDir: string, issues: Record<string, QueueIssue>): (pr: number) => boolean {
  try {
    return answeredPrHolds(issues, readDecisions(campaignDir, true));
  } catch (error) {
    console.error(`claim: owner holds not read, so held drafts count toward the open pull request cap: ${errorLine(error)}`);
    return () => false;
  }
}

/**
 * Runs one claim, release or check and returns the line to print. `adapter`, `git` and `store` replace the configured forge, the
 * git calls and the claim refs, for a test; with an `adapter` and no `store` there are no claim refs.
 */
export async function runClaim(
  argv: string[],
  opts: { adapter?: ForgeAdapter; git?: GitRunner; store?: ClaimStore; env?: Record<string, string | undefined> } = {},
): Promise<Record<string, unknown>> {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, ['claim', 'release', 'check', 'campaign-dir', 'lane', 'user', 'session', 'lease-hours', 'now']);
  if (unknown.length) throw new UsageError(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
  const claim = issueList(flags.claim);
  const release = issueNumber(flags.release, 'release');
  const check = issueNumber(flags.check, 'check');
  const asked = [claim, release, check].filter((n) => n !== null).map((n) => (Array.isArray(n) ? n : [n]));
  if (asked.length !== 1) throw new UsageError('give exactly one of --claim, --release or --check');
  const [issues] = asked;
  const [issue] = issues;
  const named = issues.length > 1 ? { issues } : {};
  for (const key of ['lane', 'user', 'session', 'lease-hours', 'now'] as const) if (flags[key] === true) throw new UsageError(`--${key} needs a value`);

  const campaignDir = resolveCampaignDir(flags['campaign-dir']);
  const configPath = path.join(campaignDir, 'config.json');
  const config = fs.existsSync(configPath) ? (readJsonFile(configPath, configPath) as Config) : {};
  const fromConfig = readLaneConfig(config);
  if (typeof flags.lane === 'string' && !LANE_NAME.test(flags.lane)) throw new UsageError('--lane must match [a-z0-9][a-z0-9._-]*');
  if (typeof flags.session === 'string' && !SESSION_ID.test(flags.session)) throw new UsageError(`--session must match ${SESSION_ID.source}`);
  const lane = typeof flags.lane === 'string' ? flags.lane : fromConfig.lane;
  const leaseHours = typeof flags['lease-hours'] === 'string' ? Number(flags['lease-hours']) : fromConfig.leaseHours;
  if (!(leaseHours > 0)) throw new UsageError('--lease-hours must be a number > 0');
  const now = typeof flags.now === 'string' ? Number(flags.now) : undefined;
  if (now !== undefined && !Number.isFinite(now)) throw new UsageError('--now must be epoch milliseconds');

  const claimedAt = now ?? Date.now();
  const queued = queuedIssues(campaignDir);
  const markerLane = resolveInitiativeLane(lane);
  const me = claimHolder(campaignDir, markerLane);
  const store = opts.store ?? (opts.adapter ? null : gitClaimStore(path.dirname(campaignDir)));
  if (check !== null) {
    if (!store) return { verdict: 'UNAVAILABLE', issue };
    const found = checkClaim(store, issue, me, claimedAt);
    return found.verdict === 'LOST' ? { verdict: 'LOST', held_by: holderName(found.by), issue } : { ...found, issue };
  }
  const session = typeof flags.session === 'string' ? flags.session : sessionFromEnv(opts.env ?? process.env);
  const markerAuthors = readMarkerAuthors(config);
  const markerLeaseMs = readMarkerLeaseMs(config);
  const markerHolder = async (adapter: ForgeAdapter, n: number): Promise<string | null> =>
    adapter.issueComments === undefined ? null : otherMarkerHolder(await adapter.issueComments(n, hasClaimMarker, true), markerLane, session, claimedAt, markerAuthors, markerLeaseMs);

  if (release !== null) {
    if (lane === null) {
      if (!store) return { verdict: 'SKIP', reason: 'no lane configured' };
      if (config.repo || opts.adapter) {
        const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge });
        const holder = await markerHolder(adapter, issue);
        if (holder !== null) return { verdict: 'HELD', held_by: `${markerLane}@${holder}`, issue, lane };
      }
      releaseClaims(store, [issue], me, claimedAt);
      return { verdict: 'SKIP', reason: 'no lane configured' };
    }
    if (!config.repo && !opts.adapter) throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
    const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge });
    const holder = await markerHolder(adapter, issue);
    if (holder !== null) return { verdict: 'HELD', held_by: `${markerLane}@${holder}`, issue, lane };
    const result = await adapter.release(issue, lane);
    if (store) releaseClaims(store, [issue], me, claimedAt);
    return { ...result, issue, lane };
  }

  const unaccepted = issues.find((n) => awaitsAcceptance(queued[String(n)]));
  const waits = (n: number) => ({ verdict: 'HELD', held_by: ACCEPTANCE_WAIT, issue: n, ...named, lane });
  if (unaccepted !== undefined) return waits(unaccepted);
  for (const n of issues) {
    const until = notBeforeHold(queued[String(n)], claimedAt);
    if (until !== null) return { verdict: 'HELD', held_by: `not-before:${until}`, issue: n, ...named, lane };
  }

  if (lane === null && !config.repo) return { verdict: 'SKIP', reason: 'no lane configured', probed: false };
  const cap = readMaxOpenAgentPrs(config);
  if (!config.repo && !opts.adapter) throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
  const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge });
  const trusted = readTrustedAuthors(config);
  const unread = (n: number) => (what: string, error: unknown) => console.error(`claim: ${what} was not read, so #${n} waits for the owner: ${errorLine(error)}`);
  for (const n of issues) if (await waitsOnForge(adapter, n, queued[String(n)], trusted, unread(n))) return waits(n);
  for (const n of issues) {
    const holder = await markerHolder(adapter, n);
    if (holder !== null) return { verdict: 'HELD', held_by: `${markerLane}@${holder}`, issue: n, ...named, lane };
  }

  const git = opts.git ?? runGit;
  const guardContext = readGuardContext(campaignDir, git);
  const views = new Map(issues.map((n) => {
    const view = guardFor(campaignDir, n, git, guardContext);
    return [n, { ...view, guard: { ...view.guard, ...(trusted.size ? { trusted } : {}) } }] as const;
  }));
  const ownPrs = new Set([...views.values()].flatMap(({ entryPr, adoptedPr }) => [entryPr, adoptedPr]).filter((n) => n !== null));
  const openPrs = typeof adapter.prList === 'function' ? await adapter.prList({ state: 'open', limit: COUNT_LIMIT }) : [];
  const listTruncated = openPrs.length >= COUNT_LIMIT;
  // Confirm an existing PR is actually open on the forge; a stale closed PR number in queue.json never bypasses the cap.
  const isFixingExistingPr = openPrs.some(
    (p) =>
      p.state === 'OPEN' &&
      (ownPrs.has(p.number) || (!isOutsidePr(p, trusted) && closedIssues(p.body ?? '').some((n) => issues.includes(n)))),
  );
  const isHeld = readHolds(campaignDir, queued);
  const openAgentPrs = countOpenAgentPrs(openPrs, { lane, isHeld });
  if (cap !== null && (openAgentPrs >= cap || listTruncated) && !isFixingExistingPr) {
    const p0Issues =
      typeof adapter.issueList === 'function'
        ? await adapter.issueList({ state: 'open', labels: [OPEN_PR_CAP_EXEMPT_LABEL], limit: COUNT_LIMIT })
        : [];
    const isPriorityP0 = p0Issues.some(
      (i) => issues.includes(i.number) && i.labels.some((l) => l.name === OPEN_PR_CAP_EXEMPT_LABEL),
    );
    const decision = evaluateOpenPrCap({
      openPrs,
      issue,
      cap,
      isFixingExistingPr,
      isPriorityP0,
      lane,
      isHeld,
      listTruncated,
    });
    if (!decision.allowed) {
      return {
        verdict: 'CAP-REACHED',
        issue,
        ...named,
        lane,
        open_agent_prs: decision.openAgentPrs,
        cap: decision.cap,
        reason: decision.reason,
      };
    }
  }

  const got = store ? acquireClaims(store, issues, me, claimedAt) : null;
  const wasOurs = (n: number): boolean => standingOf(got?.before.get(n) ?? null, me, claimedAt) === 'mine';
  // Refs won just now are given back when the work turns out not to be ours.
  const freeRefs = (): void => {
    const won = got?.won.filter((n) => !wasOurs(n)) ?? [];
    if (store && won.length) releaseClaims(store, won, me, claimedAt);
  };
  const warning: { warning?: string } = got?.refused ? { warning: `the forge took no claim ref (${got.refused}); only the labels protect ${issues.map((n) => `#${n}`).join(', ')}` } : {};
  /** The issues this call may have labelled and must give back; one that was ours before the call is never among them. */
  const labelled = new Set<number>();
  /** Gives back what the call won and says what could not be. */
  const undo = async (): Promise<string> => {
    const left: string[] = [];
    try {
      freeRefs();
    } catch (error) {
      left.push(`the claim refs may still be held (${error instanceof Error ? error.message : String(error)})`);
    }
    for (const n of labelled) {
      try {
        await adapter.release(n, lane as string);
        labelled.delete(n);
      } catch (error) {
        left.push(`#${n} may keep its label (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return left.length ? `the claim was not fully undone: ${left.join(', ')}` : '';
  };
  if (got?.lost.length) {
    const left = await undo();
    return { verdict: 'HELD', held_by: holderName(got.lost[0].by), issue: got.lost[0].issue, ...named, lane, ...(left ? { warning: left } : {}) };
  }
  let user: string | undefined;
  const verdicts: ClaimResult['verdict'][] = [];
  try {
    if (lane !== null) user = typeof flags.user === 'string' ? flags.user : await claimUser(adapter);
    for (const n of issues) {
      const { guard } = views.get(n) as ReturnType<typeof guardFor>;
      const known = guardAfterClaim(guard, got?.before.get(n) ?? null, me);
      // A label write can fail halfway. Only a ref shows the issue was not ours before, so without one nothing is taken back.
      if (lane !== null && got?.won.includes(n) && !wasOurs(n)) labelled.add(n);
      const result = lane === null ? await probeIssue(adapter, n, known, { leaseHours, now }) : await adapter.claim(n, lane, user as string, { leaseHours, now, guard: known });
      const isLabelled = result.verdict === 'CLAIMED' || result.verdict === 'RECLAIMED';
      if (!isLabelled) labelled.delete(n);
      else if (!wasOurs(n)) labelled.add(n);
      if (result.verdict === 'HELD' || result.verdict === 'CLOSED') {
        const left = await undo();
        const note = [warning.warning, left].filter(Boolean).join('; ');
        return { ...result, issue: n, ...named, lane, ...(lane === null ? {} : { user }), ...(note ? { warning: note } : {}) };
      }
      verdicts.push(result.verdict);
      if (issues.length === 1 && lane !== null) return { ...result, issue: n, lane, user, ...warning };
    }
  } catch (error) {
    const left = await undo();
    if (left) throw new Error(`${error instanceof Error ? error.message : String(error)}; ${left}`);
    throw error;
  }
  if (lane === null) return { verdict: 'SKIP', reason: 'no lane configured', ...named, probed: true, ...warning };
  return { verdict: verdicts.every((v) => v === verdicts[0]) ? verdicts[0] : 'CLAIMED', issue, ...named, lane, user, ...warning };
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
