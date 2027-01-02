import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { githubRunReader, recordAgentWait, type ReadRuns } from './lib/agent-wait.ts';
import { booleanFlag, parseFlags, unknownFlagKeys, validateFlagShape } from './lib/argv-flags.ts';
import { readScope } from './forge-scope.ts';
import { ownerGateLabelOf, ownerHoldLabelsOf } from './lib/campaign-status/blocked-classes.ts';
import { REVIEW_LABEL } from './lib/campaign-status/pr-signals.ts';
import { approvalGap, type ApprovalGap } from './lib/merge-gate/pr-readiness.ts';
import { adapterForCampaign } from './lib/forge-adapter/for-campaign.ts';
import type { ForgeAdapter, ForgeIssue, ForgePr } from './lib/forge-adapter/types.ts';
import { ACCEPT_DECISION, isAcceptedOnForge, isOwnerAssociation, readTrustedAuthors, withAssociations } from './lib/author-trust.ts';
import { readJsonFile } from './lib/fs.ts';
import { GIT_REPO_ENV_VARS } from './lib/git-env-guard.ts';
import { COUNT_LIMIT, MERGED_PR_LIMIT } from './lib/campaign-status/forge.ts';
import { oneLine } from './lib/campaign-status/owner-gate.ts';
import { DONE_STATUSES, isSameRepoKey } from './lib/campaign-status/queue.ts';
import { readDecisions } from './lib/campaign-status/record.ts';
import type { QueueJson } from './lib/campaign-status/types.ts';
import { installStateFile, staleTrackedStateReason } from './lib/state-write-guard.ts';
import { claimHolder, gitClaimStore, type ClaimStore, type ClaimTip } from './lib/claim-ref.ts';
import { claimView, tendClaims } from './lib/claim-sync.ts';
import { resolveInitiativeLane } from './lib/initiative-claim.ts';
import { readLaneConfig } from './lib/lane.ts';
import { repairOrphans, settleInitiatives, type Orphan, type RepairView, type SettleResult } from './lib/lifecycle-repair.ts';
import { defaultGit } from './lib/merged-branch-cleanup.ts';
import { acceptancesToRead, BLOCKED_RECHECK_COMMENT_CAP, blockedEntriesToRead, LINKED_PR_LANDED, OWNER_DECISION_COMMENT, prsOutsideWindow, readPromotedReviews, readVerdictDates, syncQueue, type SyncInput, type SyncResult } from './lib/forge-sync.ts';
import { promotionGap } from './lib/merge-gate/review-independence.ts';
import { initiativeMembers } from './lib/initiative-members.ts';
import { campaignLoops } from './lib/initiative-pauses.ts';
import { withoutStaleNotices } from './lib/open-pr-cap.ts';
import { MAX_OPEN_PRS } from './lib/open-pr-snapshot.ts';
import { withAnsweredHolds } from './lib/owner-hold.ts';
import { prHolds, settleDrains, type DrainReport } from './lib/pr-drain.ts';
import { pauseBroken } from './lib/stop-rules.ts';
import { isMilestoneOpen } from './lib/wave-group.ts';
import { worktreeActivity } from './lib/worktree-activity.ts';
import { prRowFetcher, readPrLanding, type PrLanding } from './lib/forge-adapter/pr-landing.ts';
import { addPendingDecision, noteShownIdsLocked, readPendingDecisions, withDecisionsLock, writePendingDecisions, type PendingFile } from './lib/campaign-status/pending-decisions.ts';
import { ISSUE_LIMIT } from './lib/pareto-score.ts';
import { peerClaims, peersUndetermined, type DetectResult } from './lib/peer-campaigns.ts';
import { detectForCampaign, ownerGoneForCampaign, sameCampaignDir, sessionIdentity } from './peer-campaigns.ts';
import { refreshDailySignals } from './lib/daily-signals.ts';
import { reconcileLedgerFromQueue, type LedgerFinding, type QueueReconcileSummary } from './triage-deferred-findings.ts';

// Builds or refreshes `.blackhole/queue.json` from the forge (`forge-sync.md` § Queue builder script):
// open and closed issues plus open and merged PRs, read through the configured forge's adapter.
// Works from a fresh checkout holding only `config.json`: it also creates an empty findings ledger,
// so `scripts/campaign-status.ts` can render the page right after. Nothing is written when a forge list read fails.
//
// Single writer: the orchestrator is the only writer of `queue.json` (`blackhole-state.md`
// § Single-writer invariant). Run this from the orchestrator's own turn, or when no orchestrator
// runs (bootstrap, a fresh checkout). To keep the window for a lost concurrent write small, the
// queue is read again just before the write and the sync is re-applied to that copy.

const USAGE = 'Usage: bun run scripts/forge-sync.ts [--campaign-dir <dir>] [--lane <name>] [--dry-run]';

type Config = { repo?: string; forge?: string; scope_milestone?: string; scope_labels?: string[]; audit_scope_labels?: string[]; default_touch_paths?: string[]; touch_paths_by_label?: Record<string, string[]>; size_label_prefix?: string; trusted_authors?: unknown; catchup?: unknown; decisions?: unknown; merge_mode?: string };

/**
 * Open issues, plus closed ones only when a live queue entry is missing from the open list. A list is read by page, so a
 * close between two pages can hide an open issue: a live entry on neither list is read by number. `gone` holds the queue
 * keys the forge says do not exist; an entry whose read failed is in neither result, so the sync leaves it as it is.
 */
async function readIssues(adapter: ForgeAdapter, queue: QueueJson | null): Promise<{ issues: ForgeIssue[]; gone: Set<string> }> {
  const open = (await adapter.issueList({ state: 'open', limit: ISSUE_LIMIT })).filter((i) => i.state === 'OPEN');
  const openNums = new Set(open.map((i) => String(i.number)));
  const live = Object.entries(queue?.issues ?? {}).filter(([n, e]) => isSameRepoKey(n) && !DONE_STATUSES.includes(e.status ?? '') && !openNums.has(n));
  const gone = new Set<string>();
  if (live.length === 0) return { issues: open, gone };
  const issues = [...open, ...(await adapter.issueList({ state: 'closed', limit: ISSUE_LIMIT })).filter((i) => i.state === 'CLOSED')];
  if (open.length >= ISSUE_LIMIT) return { issues, gone };
  const listed = new Set(issues.map((i) => String(i.number)));
  for (const [n] of live.filter(([key]) => !listed.has(key))) {
    try {
      const issue = await adapter.issueView(Number(n));
      if (issue) issues.push(issue);
      else gone.add(n);
    } catch (error) {
      console.error(`forge-sync: #${n} not read, so its entry stays as it is until the next sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  return { issues, gone };
}

/** The open issues and open fork pull requests with their authors' association read where the forge's rows leave it out (`associationReader`); of the other rows none starts work, so none is read. */
async function withAuthors(adapter: ForgeAdapter, issues: ForgeIssue[], prs: ForgePr[], trusted: ReadonlySet<string>): Promise<{ issues: ForgeIssue[]; prs: ForgePr[] }> {
  const reader = adapter.associationReader?.();
  const unread = new Set<string>();
  const known = async <T extends ForgeIssue | ForgePr>(rows: T[], judged: (row: T) => boolean): Promise<T[]> => {
    const read = new Map((await withAssociations(rows.filter(judged), reader, trusted, (login, error) => {
      if (!unread.has(login)) console.error(`forge-sync: the access of ${login} was not read, so what they filed waits for the owner; \`trusted_authors\` can name them: ${oneLine(error instanceof Error ? error.message : String(error))}`);
      unread.add(login);
    })).map((row) => [row.number, row] as const));
    return rows.map((row) => read.get(row.number) ?? row);
  };
  return { issues: await known(issues, (i) => i.state === 'OPEN'), prs: await known(prs, (p) => p.state === 'OPEN' && p.headRepoIsFork === true) };
}

/** How long the forge gets to work out the mergeability a first read found unknown. */
const MERGEABILITY_WAIT_MS = 1000;

/**
 * The PR rows, with `mergeable` read from the PR itself for each open one in `linked` whose list row does not carry it
 * (GitHub's never does) or leaves it unknown (a Gitea row that is not a draft: a draft has no answer to read). The forge computes it on demand, so after the base moved the first read only starts the work and
 * answers null: those are read once more, after one shared wait. The reads of one pass run together, so a wait inside
 * `prView` (Gitea's) is served once. A read that fails leaves it unknown.
 */
async function withMergeability(adapter: ForgeAdapter, prs: ForgePr[], linked: ReadonlySet<number>, wait: (ms: number) => Promise<void>): Promise<ForgePr[]> {
  const mergeable = new Map<number, ForgePr['mergeable']>();
  const read = async (numbers: number[]): Promise<number[]> => {
    const unknown = await Promise.all(numbers.map(async (n) => {
      try {
        const value = (await adapter.prView(n)).mergeable;
        mergeable.set(n, value);
        return value === null;
      } catch (error) {
        console.error(`forge-sync: mergeability of PR #${n} not read, so it stays unknown until the next sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
        return false;
      }
    }));
    return numbers.filter((_, i) => unknown[i]);
  };
  const unanswered = (row: ForgePr): boolean => row.mergeable === undefined || (row.mergeable === null && !row.draft);
  const pending = await read(prs.filter((row) => row.state === 'OPEN' && unanswered(row) && linked.has(row.number)).map((row) => row.number));
  if (pending.length > 0) {
    await wait(MERGEABILITY_WAIT_MS);
    await read(pending);
  }
  return prs.map((row) => (mergeable.has(row.number) ? { ...row, mergeable: mergeable.get(row.number) } : row));
}

export type ForgeSyncResult = SyncResult & {
  ledgerReconciled?: QueueReconcileSummary;
  /** The initiatives this sync paused, each with its open issues: it broke one of its stop rules. */
  paused?: Array<{ id: string; issues: number[] }>;
  /** The drain milestones this sync judged, each with the pull requests it still waits for; `[]` closed it. */
  drains?: DrainReport[];
  /** The entries whose worker was lost, freed for the next one. */
  orphans?: Orphan[];
  /** The `in-flight` entries nothing shows a worker, a pull request or a worktree for. */
  unproven?: number[];
  /** What this sync wrote on milestones and initiatives because of the state of their issues. */
  settled?: Omit<SettleResult, 'initiatives'>;
};

export function summaryLine(r: ForgeSyncResult, scope: ReturnType<typeof readScope>): string {
  const where = scope.milestone ? ` (scope: milestone ${scope.milestone})` : scope.labels?.length ? ` (scope: labels ${scope.labels.join(', ')})` : '';
  const total = Object.keys(r.queue.issues).length;
  const refs = (ns: number[]) => (ns.length ? ` (${ns.map((n) => `#${n}`).join(', ')})` : '');
  const base = `Forge sync${where}: ${total} in queue, +${r.added.length} new${refs(r.added)}, ${r.closed.length} closed${refs(r.closed)}, ${r.linked.length} PR linked${refs(r.linked)}, ${r.landed.length} landed${refs(r.landed.map((l) => l.issue))}, ${r.released.length} released${refs(r.released.map((l) => l.issue))}, ${r.rechecked.length} rechecked${refs(r.rechecked.map((l) => l.issue))}`;
  const drained = (r.drains ?? []).map(({ initiative, milestone, open }) => `, drain ${initiative}/${milestone} ${open.length ? `waits for${refs(open)}` : 'closed'}`).join('');
  const { moved = [], finished = [], replan = [] } = r.settled ?? {};
  const repaired = [
    r.orphans?.length ? `${r.orphans.length} lost worker${refs(r.orphans.map((o) => o.issue))}` : '',
    r.superseded.length ? `superseded by a merged pull request${refs(r.superseded.map((s) => s.pr))}` : '',
    r.lost.length ? `claim lost to another holder${refs(r.lost)}` : '',
    r.held.length ? `waits for the owner to accept it (${r.held.map(({ issue, author, stop }) => `#${issue} ${author}${stop ? ', stop its worker' : ''}`).join('; ')})` : '',
    r.unproven?.length ? `in-flight with no worker, pull request or worktree${refs(r.unproven)}` : '',
    r.reopened.length ? `reopened on the forge, still finished here${refs(r.reopened)}` : '',
    ...moved.map((m) => `milestone ${m.initiative}/${m.milestone} ${m.status}`),
    ...finished.map((id) => `initiative ${id} done`),
    ...replan.map((id) => `initiative ${id} needs a new design`),
  ].filter(Boolean).map((part) => `, ${part}`).join('');
  const synced = (r.paused ?? []).reduce((line, { id }) => `${line}, initiative ${id} paused (${r.queue.initiatives?.[id]?.pause_reason})`, `${base}${drained}${repaired}`);
  const ledger = r.ledgerReconciled;
  if (!ledger || ledger.changed === 0) return synced;
  const resolved = ledger.deferredResolved + ledger.openResolved;
  const parts: string[] = [];
  if (resolved > 0) parts.push(`${resolved} resolved`);
  if (ledger.deferredReopened > 0) parts.push(`${ledger.deferredReopened} reopened`);
  if (ledger.openManualTriage > 0) parts.push(`${ledger.openManualTriage} manual-triage`);
  if (ledger.openRestored > 0) parts.push(`${ledger.openRestored} deferral restored`);
  return `${synced}, ledger: ${parts.join(', ')}`;
}

const readQueue = (queuePath: string): { raw: string | null; queue: QueueJson | null } => {
  if (!fs.existsSync(queuePath)) return { raw: null, queue: null };
  return { raw: fs.readFileSync(queuePath, 'utf8'), queue: readJsonFile(queuePath, queuePath) as QueueJson };
};

function install(livePath: string, archiveDir: string, value: unknown, entityKey: string): void {
  const written = installStateFile({ livePath, archiveDir, content: `${JSON.stringify(value, null, 2)}\n`, entityKey });
  if (!written.ok) throw new Error(`Refused to write ${livePath}: ${written.reason}`);
}

/** Serial landing reads of the PRs the `prList` window missed; a read that throws is an unreadable PR (null), recorded `unknown`. */
async function readLandings(prs: number[], read: (pr: number) => PrLanding | null | Promise<PrLanding | null>): Promise<Record<number, PrLanding | null>> {
  const out: Record<number, PrLanding | null> = {};
  for (const n of prs) {
    try {
      out[n] = await read(n);
    } catch {
      out[n] = null;
    }
  }
  return out;
}

/** The first decision a comment answers. One comment may accept the text (`ACCEPT_DECISION`) and answer a decision below it. */
const answeredDecision = (body: string): string | undefined =>
  [...body.matchAll(new RegExp(OWNER_DECISION_COMMENT, 'gi'))].map((m) => m[1]!.toUpperCase()).find((id) => id !== ACCEPT_DECISION);

/**
 * The owner-decision recheck's reads: the latest `Owner decision PD-NN` comment of each selected
 * blocked entry's issue, read serially, from an owner, member or collaborator only (`isOwnerAssociation`;
 * the repo may be public, and a bot in `trusted_authors` files issues but decides nothing), and not `ACCEPT_DECISION`, which
 * answers `readAcceptances` alone. Entries a pending decision blocks are not read. Fails closed: a read that throws,
 * an adapter without `issueComments` (nothing is read, the pending holds still apply) and a malformed
 * `pending-decisions.json` (an answered id cannot be told from a pending one) leave the entries blocked,
 * and a failed read is repeated next sync.
 */
async function readOwnerDecisions(adapter: ForgeAdapter, campaignDir: string, queue: QueueJson | null, issues: ForgeIssue[], readAt: string, ownerGateLabel: string): Promise<NonNullable<SyncInput['blockedRecheck']> | undefined> {
  let pendingIds: Set<string>;
  let pendingBlocks: Set<string>;
  try {
    const pending = readPendingDecisions(campaignDir).decisions;
    pendingIds = new Set(pending.map((d) => d.id));
    pendingBlocks = new Set(pending.flatMap((d) => d.blocks.map(String)));
  } catch (error) {
    console.error(`forge-sync: owner-decision recheck skipped: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
  const ownerDecisions: Record<string, { id: string; at: string | null }> = {};
  const read = new Set<string>();
  const readComments = adapter.issueComments?.bind(adapter);
  const selected = readComments ? blockedEntriesToRead(queue, issues, BLOCKED_RECHECK_COMMENT_CAP, pendingBlocks, ownerGateLabel) : [];
  for (const n of selected) {
    try {
      const comments = await (readComments as NonNullable<typeof readComments>)(n);
      read.add(String(n));
      for (const c of [...comments].reverse()) {
        const id = isOwnerAssociation(c.authorAssociation) ? answeredDecision(c.body) : undefined;
        if (!id) continue;
        ownerDecisions[String(n)] = { id, at: c.createdAt };
        break;
      }
    } catch (error) {
      console.error(`forge-sync: comments of #${n} not read, so it stays blocked until the next sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  return { ownerDecisions, pendingIds, pendingBlocks, readAt, read };
}

/** The numbers of the issues of outside authors whose text the owner accepted. One that could not be read waits until the next sync. */
async function readAcceptances(adapter: ForgeAdapter, rows: ForgeIssue[]): Promise<Set<number>> {
  const accepted = new Set<number>();
  for (const row of rows) {
    try {
      if (await isAcceptedOnForge(adapter, row)) accepted.add(row.number);
    } catch (error) {
      console.error(`forge-sync: the acceptance of #${row.number} not read, so it waits for the owner until the next sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  return accepted;
}

/**
 * Installs the parked list and notes each id minted since `before`, under the caller's lock: the owner reads it on the
 * dashboard. The id of a question that was already parked is not noted again, since it may have been told for another one.
 */
function writeParked(campaignDir: string, before: PendingFile, file: PendingFile): void {
  writePendingDecisions(campaignDir, file);
  noteShownIdsLocked(campaignDir, file.decisions.filter((d) => !before.decisions.some((b) => b.id === d.id)));
}

/**
 * Parks one owner decision per entry whose linked PR merged while its issue stays open. Written before
 * the queue install: a failed install re-runs the transition, and the same question is never listed twice.
 */
function parkLanded(campaignDir: string, queuePath: string, result: SyncResult, now: string): void {
  if (result.landed.length === 0) return;
  // pending-decisions.json is exempt from the install guard, so check the queue's freshness first: a stale clone parks nothing.
  const stale = staleTrackedStateReason(queuePath);
  if (stale) throw new Error(`Refused to write ${queuePath}: ${stale}`);
  withDecisionsLock(campaignDir, () => {
    const before = readPendingDecisions(campaignDir);
    let file = before;
    for (const { issue, pr } of result.landed) {
      ({ file } = addPendingDecision(file, {
        question: `PR #${pr} merged but issue #${issue} is still open: close the issue, or re-route the remainder?`,
        options: [
          { label: 'Close the issue', consequence: `#${issue} is done with PR #${pr}; the entry closes on the next sync` },
          { label: 'Re-route the remainder', consequence: `the rest of #${issue} is planned again as a new PR` },
        ],
        recommended: 0,
        evidence: `The queue entry linked PR #${pr}; the forge reports it merged, and the issue has no closing keyword to close it.`,
        blocks: [issue],
        gate: LINKED_PR_LANDED,
        created_at: now,
      }));
    }
    writeParked(campaignDir, before, file);
  });
}

/**
 * Every open pull request when an active initiative has a drain milestone to judge, else null: the sync's own list is a
 * window of the newest ones, and an old open pull request outside it is the very thing a drain looks for. A list at its
 * limit may be cut short, so it judges nothing.
 */
async function readOpenPrs(adapter: ForgeAdapter, queue: QueueJson | null, now: string, lane: string | null | undefined): Promise<ForgePr[] | null> {
  const drains = Object.values(queue?.initiatives ?? {}).flatMap((i) => (i.status === 'active' ? i.milestones.filter((m) => m.drain && isMilestoneOpen(m)) : []));
  if (!drains.length) return null;
  const open = await adapter.prList({ state: 'open', limit: MAX_OPEN_PRS });
  if (open.length >= MAX_OPEN_PRS) {
    console.error(`forge-sync: ${MAX_OPEN_PRS} or more open pull requests; no drain milestone is judged`);
    return null;
  }
  const staleHours = Math.max(0, ...drains.map((m) => m.drain?.stale_hours ?? 0));
  return staleHours > 0 ? withoutStaleNotices(adapter, open, { now: Date.parse(now), staleHours, lane }) : open;
}

/** Parks one owner decision per initiative this sync paused: only the owner resumes it. Written before the queue install, as `parkLanded`. */
function parkPaused(campaignDir: string, queuePath: string, result: ForgeSyncResult, now: string): void {
  const { paused } = result;
  if (!paused?.length) return;
  const stale = staleTrackedStateReason(queuePath);
  if (stale) throw new Error(`Refused to write ${queuePath}: ${stale}`);
  withDecisionsLock(campaignDir, () => {
    const before = readPendingDecisions(campaignDir);
    let file = before;
    for (const { id, issues } of paused) {
      const ini = result.queue.initiatives![id];
      const resume = `initiative-design.ts --resume --initiative ${id}`;
      const question = `Initiative ${id} (${ini.topic}) is paused by its stop rule. Resume it?`;
      // One still parked is about an earlier pause: the owner decides on this one.
      file = { ...file, decisions: file.decisions.filter((d) => d.question !== question || d.evidence === ini.pause_reason) };
      ({ file } = addPendingDecision(file, {
        question,
        options: [
          { label: 'Leave it paused', consequence: 'none of its issues gets a worker; everything else goes on' },
          { label: 'Resume', consequence: `${resume}: work goes on, and earlier failures no longer count` },
          { label: 'Resume with other rules or another brief', consequence: `${resume} with --stop-rules or --brief: name the change in the answer` },
        ],
        recommended: 0,
        evidence: ini.pause_reason,
        blocks: issues,
        gate: 'initiative-paused',
        created_at: now,
      }));
    }
    writeParked(campaignDir, before, file);
  });
}

/** The claim refs of the campaign, read once per sync; null when they cannot be read, undefined when there are none. */
function readClaims(store: ClaimStore | null, shared: boolean): Map<number, ClaimTip> | null | undefined {
  if (!store) return undefined;
  try {
    return store.read();
  } catch (error) {
    console.error(`forge-sync: ${oneLine(error instanceof Error ? error.message : String(error))}; holds of other campaigns are kept as they are${shared ? ' and no worker is freed' : ''}`);
    return null;
  }
}

/** Local branch names (`refs/heads/*`, short form) of the clone `campaignDir` sits in; undefined outside a git repo. */
function readLocalBranches(campaignDir: string): ReadonlySet<string> | undefined {
  const repoRoot = path.dirname(path.resolve(campaignDir));
  const env = { ...process.env };
  for (const name of GIT_REPO_ENV_VARS) delete env[name];
  const res = spawnSync('git', ['-C', repoRoot, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'], { encoding: 'utf8', env });
  if (res.status !== 0) return undefined;
  return new Set((res.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0));
}

/** `SyncInput.prsNumberedApart` for this forge. */
const prsNumberedApart = (adapter: ForgeAdapter): boolean => adapter.forge === 'gitlab';

/**
 * The `depends_on` numbers of live entries that neither the queue nor the lists already read settle, read one by one:
 * those closed on the forge, a pull request only when merged. One recorded on an entry is not read again (`syncQueue`
 * keeps the record while the open list does not hold it). A number that could not be read is left out, so it stays unmet.
 */
async function readLandedDeps(
  adapter: ForgeAdapter,
  entries: NonNullable<QueueJson['issues']>,
  listed: { issues: ForgeIssue[]; prs: ForgePr[] },
  readLanding: (pr: number) => PrLanding | null | Promise<PrLanding | null>,
): Promise<Set<number>> {
  const seen = new Set([...listed.issues, ...(prsNumberedApart(adapter) ? [] : listed.prs)].map((r) => r.number));
  const sameRepo = Object.entries(entries).filter(([k]) => isSameRepoKey(k)).map(([, e]) => e);
  const recorded = new Set(sameRepo.flatMap((e) => e.landed_deps ?? []));
  const landed = new Set(recorded);
  const unread = sameRepo
    .filter((e) => !DONE_STATUSES.includes(e.status ?? ''))
    .flatMap((e) => e.depends_on ?? [])
    .filter((d) => !entries[String(d)] && !seen.has(d) && !recorded.has(d));
  for (const n of new Set(unread)) {
    try {
      const row = await adapter.issueView(n);
      if (row?.state === 'CLOSED' && (!row.pullRequest || (await readLanding(n))?.state === 'merged')) landed.add(n);
    } catch (error) {
      console.error(`forge-sync: dependency #${n} not read, so it stays unmet until the next sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  return landed;
}

/**
 * Reads the forge and writes `queue.json` (and an empty ledger when none exists). `adapter` replaces
 * the configured forge's, `peers` the clone's peer registry read (`peer-campaigns.ts detect`,
 * read-only), `readRuns` the CI runs behind the agent wait record (with an `adapter` alone none is kept), `claimRefs` the claim refs (with an `adapter` alone there are none), `localBranches` the clone's `refs/heads/*` branch list (null disables local-branch
 * ownership gating), `readLanding` the REST landing read of a PR outside the `prList` window,
 * `labelGap` the dating of a PR's review label against its head (GitHub only; with an `adapter` alone, none),
 * `headGap` what makes a head move more than an artifact promotion, `wait` the pause before an unknown mergeability is read again, and
 * `signs` what this host shows of a worker (its worktrees and the session registry), for a test. Outside a git repo there is no registry or local branch set.
 */
export async function runForgeSync(
  campaignDir: string,
  opts: {
    adapter?: ForgeAdapter;
    now?: string;
    dryRun?: boolean;
    lane?: string;
    peers?: DetectResult | null;
    claimRefs?: ClaimStore;
    localBranches?: ReadonlySet<string> | null;
    readLanding?: (pr: number) => PrLanding | null | Promise<PrLanding | null>;
    signs?: Pick<RepairView, 'activityAt' | 'ownerGone'>;
    readRuns?: ReadRuns;
    refreshSignals?: typeof refreshDailySignals;
    labelGap?: (pr: ForgePr, label: string) => ApprovalGap | null;
    headGap?: (from: string, to: string) => string | null;
    wait?: (ms: number) => Promise<void>;
  } = {},
): Promise<ForgeSyncResult> {
  const configPath = path.join(campaignDir, 'config.json');
  if (!fs.existsSync(configPath)) throw new Error(`No ${configPath}: forge-sync builds the queue of an existing campaign config.`);
  const config = readJsonFile(configPath, configPath) as Config;
  if (!config.repo && !opts.adapter) throw new Error(`${configPath} has no "repo": the forge cannot be read.`);
  const queuePath = path.join(campaignDir, 'queue.json');
  const ledgerPath = path.join(campaignDir, 'findings-ledger.json');
  const first = readQueue(queuePath);
  const adapter = opts.adapter ?? adapterForCampaign(campaignDir, { repo: config.repo as string, forge: config.forge });
  const scope = readScope(config);
  const trusted = readTrustedAuthors(config);
  const { issues: listed, gone } = await readIssues(adapter, first.queue);
  const authored = await withAuthors(adapter, listed, await adapter.prList({ state: 'all', limit: MERGED_PR_LIMIT }), trusted);
  const { issues } = authored;
  let { prs } = authored;
  const now = opts.now ?? new Date().toISOString();
  const laneConfig = readLaneConfig(config);
  const lane = opts.lane ?? laneConfig.lane;
  const detected = opts.peers === undefined ? detectForCampaign(campaignDir) : opts.peers;
  // A peer on this same campaign dir shares this queue: it is held out of the queue by `wave-plan`, so no note is written for it.
  const otherPeers = (detected?.peers ?? []).filter((p) => !sameCampaignDir(p, campaignDir));
  const peers = {
    peerClaims: peerClaims(otherPeers),
    peersUnreadable: peersUndetermined(detected),
    selfSession: sessionIdentity(campaignDir).session ?? undefined,
    livePeerSessions: otherPeers.map((p) => p.session),
  };
  const store = opts.claimRefs ?? (opts.adapter ? null : gitClaimStore(path.dirname(path.resolve(campaignDir))));
  const me = claimHolder(campaignDir, resolveInitiativeLane(lane));
  const tips = readClaims(store, me.shared === true);
  const claims = tips && claimView(tips, me, Date.parse(now));
  const readLanding = opts.readLanding ?? ((n: number) => (config.repo ? readPrLanding(adapter.forge, config.repo, n, prRowFetcher(path.dirname(path.resolve(campaignDir)))) : null));
  const landings = await readLandings(prsOutsideWindow(first.queue, issues, prs), readLanding);
  const localBranches = opts.localBranches === undefined ? readLocalBranches(campaignDir) : (opts.localBranches ?? undefined);
  const blockedRecheck = await readOwnerDecisions(adapter, campaignDir, first.queue, issues, now, ownerGateLabelOf(config));
  const accepted = await readAcceptances(adapter, acceptancesToRead(first.queue, issues, scope, trusted, BLOCKED_RECHECK_COMMENT_CAP));
  const openPrs = await readOpenPrs(adapter, first.queue, now, lane);
  // When the all-PR window hit its limit, an older open agent PR can sit outside it; read the open list so `open_agent_prs`
  // matches `claim.ts` (`COUNT_LIMIT`). Reuse `openPrs` when a drain already read it.
  let openPrsForCap: ForgePr[] | undefined = openPrs ?? undefined;
  let openPrsUnread = false;
  if (openPrsForCap === undefined && prs.length >= MERGED_PR_LIMIT) {
    try {
      openPrsForCap = await adapter.prList({ state: 'open', limit: COUNT_LIMIT });
    } catch (error) {
      openPrsUnread = true;
      console.error(`forge-sync: open pull requests beyond the ${MERGED_PR_LIMIT}-PR window not read, so open_agent_prs keeps the older ones of the last sync: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  const signs = opts.signs ?? { activityAt: worktreeActivity(path.dirname(path.resolve(campaignDir)), defaultGit), ownerGone: ownerGoneForCampaign(campaignDir) };
  const updatedAt = new Map(prs.map((p) => [p.number, p.updatedAt] as const));
  const headGap = opts.headGap ?? ((from: string, to: string) => promotionGap(path.dirname(path.resolve(campaignDir)), from, to));
  const promotedReviews = readPromotedReviews(first.queue, prs, headGap);
  let landedDeps: ReadonlySet<number> | undefined;
  const sync = (queue: QueueJson | null, verdictReads?: SyncInput['verdictReads']): ForgeSyncResult => {
    const loops = campaignLoops(campaignDir, queue ?? {});
    const read = syncQueue({ queue, loops, issues, prs, ...(openPrsForCap ? { openPrs: openPrsForCap } : {}), openPrsUnread, scope, config, now, lane, claimLeaseHours: laneConfig.leaseHours, landings, closeIfUnlisted: gone, localBranches, blockedRecheck, claims, verdictReads, promotedReviews, landedDeps, prsNumberedApart: prsNumberedApart(adapter), accepted, noAcceptance: !adapter.textTimes, ...peers });
    const { issues: repaired, orphans, unproven } = repairOrphans(read.queue.issues, { now, prUpdatedAt: (pr) => updatedAt.get(pr), heldElsewhere: (n) => me.shared === true && (claims === null || claims?.held[n] !== undefined), ...signs });
    const synced: ForgeSyncResult & SyncResult = { ...read, queue: { ...read.queue, issues: repaired }, ...(orphans.length ? { orphans } : {}), ...(unproven.length ? { unproven } : {}) };
    if (!synced.queue.initiatives) return synced;
    const rules = pauseBroken(synced.queue.initiatives, loops);
    const { paused } = rules;
    const decisions = readDecisions(campaignDir, true);
    const holds = openPrs && prHolds({ ...synced.queue, initiatives: rules.initiatives }, decisions, openPrs, config, { loops, lane });
    const { initiatives: drained, drains } = holds ? settleDrains(rules.initiatives, { open: openPrs, ...holds, now, lane }, synced.queue.issues) : { ...rules, drains: [] };
    const judged = withAnsweredHolds({ ...synced.queue, initiatives: drained }, decisions, loops).issues ?? {};
    const { initiatives, ...settled } = settleInitiatives(drained, synced.queue.issues, (id) => loops.some((l) => l.manifest.initiative.id === id), ownerHoldLabelsOf(config), judged);
    const members = initiativeMembers(synced.queue.issues, initiatives, loops);
    const openOf = (id: string): number[] => Object.entries(synced.queue.issues).flatMap(([n, e]) => (isSameRepoKey(n) && members.get(n) === id && !DONE_STATUSES.includes(e.status ?? '') ? [Number(n)] : []));
    return { ...synced, queue: { ...synced.queue, initiatives }, ...(paused.length ? { paused: paused.map((id) => ({ id, issues: openOf(id) })) } : {}), ...(drains.length ? { drains } : {}), ...(Object.values(settled).some((l) => l.length) ? { settled } : {}) };
  };
  const repo = config.repo;
  const labelGap = opts.labelGap ?? (!opts.adapter && adapter.forge === 'github' && repo ? (pr: ForgePr, label: string) => approvalGap(repo, pr, label) : null);
  // A first pass finds what the queue ends up holding: the dependencies to read, and the pull requests whose labels are dated.
  const preview = sync(first.queue).queue.issues;
  landedDeps = await readLandedDeps(adapter, preview, { issues, prs }, readLanding);
  const linkedPrs = Object.entries(preview).flatMap(([k, e]) => (isSameRepoKey(k) && typeof e.pr === 'number' ? [e.pr] : []));
  prs = await withMergeability(adapter, prs, new Set(linkedPrs), opts.wait ?? ((ms) => Bun.sleep(ms)));
  const verdictReads = labelGap ? readVerdictDates(first.queue, linkedPrs, prs, (pr, verdict) => labelGap(pr, `${REVIEW_LABEL}${verdict}`), headGap) : undefined;
  if (opts.dryRun) {
    const dryResult: ForgeSyncResult = sync(first.queue, verdictReads);
    if (fs.existsSync(ledgerPath)) {
      const ledger = readJsonFile(ledgerPath, ledgerPath) as { findings?: LedgerFinding[] };
      dryResult.ledgerReconciled = reconcileLedgerFromQueue(ledger.findings ?? [], dryResult.queue.issues ?? {}, now).summary;
    }
    return dryResult;
  }

  // Re-read: a write made while the forge was being read is kept, and the sync applies on top of it.
  const latest = readQueue(queuePath);
  const result: ForgeSyncResult = sync(latest.raw === first.raw ? first.queue : latest.queue, verdictReads);
  const archiveDir = path.join(campaignDir, 'archive');
  parkLanded(campaignDir, queuePath, result, now);
  parkPaused(campaignDir, queuePath, result, now);
  install(queuePath, archiveDir, result.queue, 'issues');
  if (store && tips) {
    try {
      tendClaims(store, tips, result.queue, me, Date.parse(now));
    } catch (error) {
      console.error(`forge-sync: claims not renewed: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    }
  }
  if (!fs.existsSync(ledgerPath)) {
    install(ledgerPath, archiveDir, { refreshed_at: now, next_id: 1, findings: [] }, 'findings');
  } else {
    const ledger = readJsonFile(ledgerPath, ledgerPath) as { findings?: LedgerFinding[]; [key: string]: unknown };
    const { findings: reconciledFindings, summary } = reconcileLedgerFromQueue(
      ledger.findings ?? [],
      result.queue.issues ?? {},
      now,
    );
    result.ledgerReconciled = summary;
    if (summary.changed > 0) {
      install(ledgerPath, archiveDir, { ...ledger, refreshed_at: now, findings: reconciledFindings }, 'findings');
    }
  }
  const readRuns = opts.readRuns ?? (opts.adapter ? null : githubRunReader(config.repo as string));
  if (readRuns) await recordAgentWait({ campaignDir, forge: adapter.forge, prs, queue: result.queue, config, now, readRuns });
  const refreshSignals = opts.refreshSignals ?? (opts.adapter ? null : refreshDailySignals);
  refreshSignals?.({ campaignDir, config, now });
  return result;
}

const VALUE_FLAGS = ['campaign-dir', 'lane'] as const;
const BOOLEAN_FLAGS = ['dry-run'] as const;
const KNOWN_FLAGS = [...VALUE_FLAGS, ...BOOLEAN_FLAGS];

export type ForgeSyncCliArgs = { campaignDir: string; dryRun: boolean; lane?: string };

/** Parses `forge-sync.ts` CLI arguments; an `{ error }` result means print usage and exit 2. */
export function parseCliArgs(argv: string[], cwd: string = process.cwd()): ForgeSyncCliArgs | { error: string } {
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_FLAGS);
  if (unknown.length) return { error: `Unknown flag(s): ${unknown.join(', ')}` };

  const problem = validateFlagShape(argv, {
    valueFlags: VALUE_FLAGS,
    booleanFlags: BOOLEAN_FLAGS,
    unexpectedArgPrefix: 'Unexpected argument',
  });
  if (problem) return { error: problem };

  const dir = typeof flags['campaign-dir'] === 'string' ? flags['campaign-dir'] : '.blackhole';
  const lane = typeof flags.lane === 'string' ? flags.lane : undefined;
  return {
    campaignDir: path.resolve(cwd, dir),
    dryRun: booleanFlag(flags, 'dry-run'),
    ...(lane !== undefined ? { lane } : {}),
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(`${args.error}\n${USAGE}`);
    process.exit(2);
  }
  const { campaignDir, dryRun, lane } = args;
  try {
    const result = await runForgeSync(campaignDir, { dryRun, lane });
    if (dryRun) console.log(JSON.stringify(result.queue, null, 2));
    const config = readJsonFile(path.join(campaignDir, 'config.json'), 'config.json') as Config;
    console.log(summaryLine(result, readScope(config)));
  } catch (error) {
    console.error(`forge-sync: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
