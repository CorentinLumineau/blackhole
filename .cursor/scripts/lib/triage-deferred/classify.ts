import { isManualTriage, severityRank } from '../worker-json/constants.ts';
import type { LedgerFinding as ReviewedFinding } from '../promote-review-artifact.ts';

// Issue #809 — closure resolution and deferred finding classification primitives.
// Pure functions only (no fs/forge I/O) so they stay in-memory-testable.

export type LedgerFinding = {
  id: string;
  vcode: string;
  severity?: string;
  file?: string;
  issue_ref?: number | null;
  status: string;
  deferred_to_issue?: number | null;
  reconciled_at?: string | null;
  reconciliation_rule?: string | null;
  recheck?: ReviewedFinding['recheck'];
  [key: string]: unknown;
};

export const isIssueNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

export const isReconciled = (f: LedgerFinding): boolean =>
  Boolean(f.reconciled_at) && f.reconciliation_rule !== 'manual-triage';

export const isClosedQueueStatus = (status: string | undefined): boolean =>
  status === 'merged' || status === 'closed';

export const isDeferredTriageCandidate = (
  f: LedgerFinding,
): f is LedgerFinding & { deferred_to_issue: number } =>
  f.status === 'deferred' && !isReconciled(f) && isIssueNumber(f.deferred_to_issue);

export type QueueIssues = Record<string, { status?: string; title?: string }>;

export type FetchedIssue = { state: 'OPEN' | 'CLOSED'; title?: string; body?: string };

export type ClosureInfo =
  | { kind: 'tracked'; closed: boolean; merged: boolean; title?: string }
  | { kind: 'untracked'; closed: boolean; title?: string; body?: string }
  | { kind: 'unreachable' };

// `.blackhole/queue.json` is already forge-synced every turn (`forge-sync.md` § Native
// auto-sync) — resolving closure state from it first, and calling `fetchUntracked` (the sole,
// scoped `gh issue view` exception, Codebase Conventions row 2) only when the target key is
// entirely absent from `queueIssues` (e.g. #624 — never ingested into queue.json).
export const resolveClosureInfo = (
  target: number,
  queueIssues: QueueIssues,
  fetchUntracked: (n: number) => FetchedIssue | null,
): ClosureInfo => {
  const entry = queueIssues[String(target)];
  if (entry !== undefined) {
    return { kind: 'tracked', closed: isClosedQueueStatus(entry.status), merged: entry.status === 'merged', title: entry.title };
  }
  const fetched = fetchUntracked(target);
  if (fetched === null) return { kind: 'unreachable' };
  return { kind: 'untracked', closed: fetched.state === 'CLOSED', title: fetched.title, body: fetched.body };
};

export type ClassificationOutcome =
  | { outcome: 'still-open' }
  | { outcome: 'unreachable' }
  | { outcome: 'resolved'; rule: 'closed-pr-title-match' | 'closed-pr-body-match' | 'merged-deferral-target' }
  | { outcome: 'reopen'; rule: 'manual-triage' };

const mentionsFinding = (text: string | undefined, f: LedgerFinding): boolean => {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (f.vcode && lower.includes(f.vcode.toLowerCase())) return true;
  const base = f.file ? (f.file.split('/').pop() ?? f.file) : '';
  return Boolean(base) && lower.includes(base.toLowerCase());
};

// The reproducible classification rule (AC4): a closed target whose title (or, for an untracked
// target, body — the only case a body is available at all) explicitly references the finding's
// `vcode` or `file` basename is classified as the work having shipped (`resolved`). Every other
// closed target reopens to `open` (dropping the stale `deferred_to_issue` — it no longer covers
// the finding) flagged `manual-triage` for human confirmation, per this plan's Stop Condition on
// false-shipped risk: an unmatched title/body is not proof the work didn't ship, only that this
// heuristic can't confirm it did, so it defers to a human rather than guessing "resolved".
// Exception: a tracked target with queue status `merged` is a `deferred_to_issue` the finding was
// deferred into, so a landed PR means the deferral shipped whatever the title says. A plain
// `closed` target (e.g. wontfix) still needs the title match.
export const classifyDeferredFinding = (f: LedgerFinding, closure: ClosureInfo): ClassificationOutcome => {
  if (closure.kind === 'unreachable') return { outcome: 'unreachable' };
  if (!closure.closed) return { outcome: 'still-open' };
  if (mentionsFinding(closure.title, f)) return { outcome: 'resolved', rule: 'closed-pr-title-match' };
  if (closure.kind === 'untracked' && mentionsFinding(closure.body, f)) {
    return { outcome: 'resolved', rule: 'closed-pr-body-match' };
  }
  if (closure.kind === 'tracked' && closure.merged) return { outcome: 'resolved', rule: 'merged-deferral-target' };
  return { outcome: 'reopen', rule: 'manual-triage' };
};

export type TriageSummary = {
  examined: number;
  resolved: number;
  reopened: number;
  untrackedOrUnreachable: number;
  aborted: boolean;
  abortedAt?: number;
};

export type TriageResult = { findings: LedgerFinding[]; summary: TriageSummary };

const applyClosedOutcome = (
  f: LedgerFinding,
  closure: ClosureInfo,
  classification: Extract<ClassificationOutcome, { outcome: 'resolved' | 'reopen' }>,
  summary: TriageSummary,
  now: string,
): LedgerFinding => {
  if (closure.kind === 'untracked') summary.untrackedOrUnreachable++;
  if (classification.outcome === 'resolved') {
    summary.resolved++;
    return { ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: classification.rule };
  }
  summary.reopened++;
  return { ...f, status: 'open', reconciled_at: now, reconciliation_rule: classification.rule };
};

// Pure orchestration core: no fs/gh access — `fetchUntracked` is injected so this stays
// in-memory-testable (Codebase Conventions row 4, mirrors `findAdrWatchViolations`'s split).
// On an unreachable target, the Stop Condition ("never silently treat an unreachable target as
// open, and never let it produce a false resolved") applies at the run level, not the row level:
// the whole run aborts immediately, leaving every remaining row — including this one — untouched,
// rather than risking a wrong classification on an unverifiable target.
export const triageFindings = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  fetchUntracked: (n: number) => FetchedIssue | null,
  now = new Date().toISOString(),
): TriageResult => {
  const out: LedgerFinding[] = [];
  const summary: TriageSummary = { examined: 0, resolved: 0, reopened: 0, untrackedOrUnreachable: 0, aborted: false };

  for (let i = 0; i < findings.length; i++) {
    const f = findings[i];
    if (!isDeferredTriageCandidate(f)) {
      out.push(f);
      continue;
    }

    summary.examined++;
    const closure = resolveClosureInfo(f.deferred_to_issue, queueIssues, fetchUntracked);
    const classification = classifyDeferredFinding(f, closure);

    if (classification.outcome === 'unreachable') {
      summary.aborted = true;
      summary.abortedAt = f.deferred_to_issue;
      out.push(f, ...findings.slice(i + 1));
      return { findings: out, summary };
    }

    if (classification.outcome === 'still-open') {
      out.push(f);
      continue;
    }

    out.push(applyClosedOutcome(f, closure, classification, summary, now));
  }

  return { findings: out, summary };
};

/**
 * The parked rows a person or the orchestrator has to settle, BLOCK first, then oldest. Ids are
 * assigned in filing order, and many old rows carry no `created_at`, so the id is the age.
 */
export const manualTriageBatch = (findings: LedgerFinding[], limit: number): LedgerFinding[] => {
  const filed = (f: LedgerFinding): number => Number(String(f.id).replace(/^F-/, ''));
  return findings
    .filter(isManualTriage)
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || filed(a) - filed(b))
    .slice(0, limit);
};
