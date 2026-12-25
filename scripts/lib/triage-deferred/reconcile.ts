import { errorLine } from '../error-line.ts';
import { installStateFile } from '../state-write-guard.ts';
import { mapRestIssue, viewIssue } from '../forge-adapter/github-rest.ts';
import { isManualTriage } from '../worker-json/constants.ts';
import { isRecheckNotFixed } from '../promote-review-artifact.ts';
import {
  classifyDeferredFinding,
  isClosedQueueStatus,
  isDeferredTriageCandidate,
  isIssueNumber,
  type FetchedIssue,
  type LedgerFinding,
  type QueueIssues,
} from './classify.ts';

export type OpenReconcileSummary = {
  examined: number;
  resolved: number;
  manualTriage: number;
  /** Parked rows put back to `deferred` because their target issue is live again. */
  restored: number;
};

/**
 * The outcome of a second look at a parked row; null when it stays parked. Only a deferral target can
 * settle a row: `issue_ref` says where the finding was found, and the title of that issue often names
 * the file it was found in, so neither its state nor its title says the finding was fixed. A target the
 * queue does not hold proves nothing and leaves the row parked. So does a last recheck of `not_fixed`: a
 * reviewer saw the defect in the code, which outranks what a rule reads from an issue.
 */
const settleParked = (f: LedgerFinding, queueIssues: QueueIssues, now: string): LedgerFinding | null => {
  if (isRecheckNotFixed(f) || !isIssueNumber(f.deferred_to_issue)) return null;
  const entry = queueIssues[String(f.deferred_to_issue)];
  if (!entry) return null;
  if (!isClosedQueueStatus(entry.status)) {
    const { reconciled_at: _at, reconciliation_rule: _rule, ...rest } = f;
    return { ...rest, status: 'deferred' } as LedgerFinding;
  }
  const c = classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: entry.status === 'merged', title: entry.title });
  return c.outcome === 'resolved' ? { ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: c.rule } : null;
};

const shouldParkOpenFinding = (f: LedgerFinding, queueIssues: QueueIssues): boolean => {
  if (f.status !== 'open') return false;
  const isRefuted = isRecheckNotFixed(f);
  if (f.reconciled_at && !isRefuted) return false;
  const entry = isIssueNumber(f.issue_ref) ? queueIssues[String(f.issue_ref)] : undefined;
  return entry ? isClosedQueueStatus(entry.status) : isRefuted;
};

const reconcileSingleOpenFinding = (
  f: LedgerFinding,
  queueIssues: QueueIssues,
  now: string,
  summary: OpenReconcileSummary,
): LedgerFinding => {
  if (isManualTriage(f)) {
    const settled = settleParked(f, queueIssues, now);
    if (!settled) return f;
    summary.examined++;
    if (settled.status === 'deferred') summary.restored++;
    else summary.resolved++;
    return settled;
  }
  if (!shouldParkOpenFinding(f, queueIssues)) return f;
  summary.examined++;
  summary.manualTriage++;
  return { ...f, reconciled_at: now, reconciliation_rule: 'manual-triage' };
};

/**
 * Parks stale `open` findings: a row whose `issue_ref` is `merged` or `closed` in `queue.json` and which
 * does not yet carry `reconciled_at` stays `status: 'open'` with `reconciled_at` and
 * `reconciliation_rule: 'manual-triage'`. So does one whose last recheck is `not_fixed`, whatever rule it
 * still carries, and also when the queue holds no issue for it: nothing else would show it again. A parked
 * row goes through `settleParked`, the only way out of `open` here; it is counted only when its outcome changes.
 */
export const reconcileOpenFindings = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  now = new Date().toISOString(),
): { findings: LedgerFinding[]; summary: OpenReconcileSummary } => {
  const summary: OpenReconcileSummary = { examined: 0, resolved: 0, manualTriage: 0, restored: 0 };
  const out = findings.map((f) => reconcileSingleOpenFinding(f, queueIssues, now, summary));
  return { findings: out, summary };
};

export type QueueReconcileSummary = {
  deferredExamined: number;
  deferredResolved: number;
  deferredReopened: number;
  deferredUntracked: number;
  openExamined: number;
  openResolved: number;
  openManualTriage: number;
  openRestored: number;
  changed: number;
};

type DeferredQueueCounts = { examined: number; resolved: number; reopened: number; untracked: number };

const reconcileDeferredFromQueueRow = (
  f: LedgerFinding,
  queueIssues: QueueIssues,
  now: string,
  counts: DeferredQueueCounts,
): LedgerFinding => {
  if (!isDeferredTriageCandidate(f)) return f;
  const entry = queueIssues[String(f.deferred_to_issue)];
  if (!entry) {
    counts.untracked++;
    return f;
  }
  if (!isClosedQueueStatus(entry.status)) return f;

  counts.examined++;
  const classification = classifyDeferredFinding(f, {
    kind: 'tracked',
    closed: true,
    merged: entry.status === 'merged',
    title: entry.title,
  });
  if (classification.outcome === 'resolved') {
    counts.resolved++;
    return { ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: classification.rule };
  }
  counts.reopened++;
  return { ...f, status: 'open', reconciled_at: now, reconciliation_rule: 'manual-triage' };
};

/**
 * Offline, deterministic closure reconciliation using only `queue.json` (no forge/network calls).
 * Reconciles `deferred` rows whose `deferred_to_issue` is `merged`/`closed` in `queueIssues`
 * (skipping and counting untracked targets without aborting) and stale `open` rows whose
 * `issue_ref` is `merged`/`closed` in `queueIssues`. A deferred row reopened in the first pass
 * keeps its `deferred_to_issue`, so the second pass reaches the same verdict and leaves it untouched.
 */
export const reconcileLedgerFromQueue = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  now = new Date().toISOString(),
): { findings: LedgerFinding[]; summary: QueueReconcileSummary } => {
  const counts: DeferredQueueCounts = { examined: 0, resolved: 0, reopened: 0, untracked: 0 };
  const afterDeferred = findings.map((f) => reconcileDeferredFromQueueRow(f, queueIssues, now, counts));
  const openPass = reconcileOpenFindings(afterDeferred, queueIssues, now);
  return {
    findings: openPass.findings,
    summary: {
      deferredExamined: counts.examined,
      deferredResolved: counts.resolved,
      deferredReopened: counts.reopened,
      deferredUntracked: counts.untracked,
      openExamined: openPass.summary.examined,
      openResolved: openPass.summary.resolved,
      openManualTriage: openPass.summary.manualTriage,
      openRestored: openPass.summary.restored,
      changed:
        counts.resolved + counts.reopened + openPass.summary.resolved + openPass.summary.manualTriage + openPass.summary.restored,
    },
  };
};

// The one forge read this script makes — only for a target absent from `queueIssues` entirely.
// A GitHub REST call through the forge adapter (ADR-048, V-FORGE-01). Any failure (auth, rate
// limit, issue truly gone, no GitHub origin) returns `null`, which `resolveClosureInfo` turns into
// `{ kind: 'unreachable' }` and `triageFindings` turns into an immediate run abort — see the
// Stop Condition note in `classify.ts`.
export const fetchUntrackedIssue = (n: number, repo: string | null): FetchedIssue | null => {
  if (!repo) return null;
  try {
    const issue = mapRestIssue(viewIssue(repo, n));
    return { state: issue.state, title: issue.title, body: issue.body };
  } catch (error) {
    console.error(`issue #${n} of ${repo} not read: ${errorLine(error)}`);
    return null;
  }
};

// Snapshot-before-mutate, per `blackhole-state.md` § Write protocol — every install of a `.tmp`
// file over `findings-ledger.json` must archive the live content first. Isolated from `main()`
// so the test suite can exercise the full protocol against a `makeTempDir()` fixture, never live
// `.blackhole/` state (mirrors `migrate-ledger-schema.ts`'s `runMigration` split).
export function installTriagedLedger(
  ledgerPath: string,
  archiveDir: string,
  updatedLedger: { findings: LedgerFinding[]; [key: string]: unknown },
): { ok: true } | { ok: false; reason: string } {
  return installStateFile({
    livePath: ledgerPath,
    archiveDir,
    content: JSON.stringify(updatedLedger, null, 2),
    entityKey: 'findings',
  });
}
