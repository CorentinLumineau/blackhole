import { openIssuesOfPr, otherPrReason, prReviewOf } from './campaign-status/queue.ts';
import { ambiguousIdReason, citedRows, ledgerIdKey } from './ledger-id.ts';
import { isClosedFinding } from './promote-review-artifact.ts';
import { normalizeStatus } from './worker-json/constants.ts';

// Pure planning for scripts/record-review.ts: the review-aggregate output plus the two parsed
// state files give the candidate contents of both, or a refusal reason. Writing `last_review`
// is what moves an approved PR from the `review` drain step to the merge gate (`drainStep`).

type State = Record<string, any>;

export type RecordReviewPlan =
  | { ok: false; reason: string }
  | { ok: true; recorded: false }
  | { ok: true; recorded: true; status: string; appended: number; resolved: number; ledger: State; queue: State };

export type RecordReviewInput = {
  aggregate: unknown;
  reviewer: unknown;
  ledger: State | null;
  queue: State | null;
  issue: number;
  pr: number;
  head: string;
  reviewerAgent?: string;
  now: string;
};

const VERDICTS = ['approved', 'changes_requested', 'rethink'];
const LIVE = ['open', 'deferred'];
const AUTHOR_CLOSED = ['wrong', 'intentional', 'not-worth'];
// Structural-presence checks dedup on (vcode, file) under any issue_ref (findings-ledger.md § Write protocol step 3).
const FILE_SCOPED = ['V-ADA-01', 'V-ADA-05'];

const isClosedRow = (row: State): boolean => isClosedFinding({ status: normalizeStatus(String(row.status)), recheck: row.recheck });

const idNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;
// `issue` is the fallback the append applies, so a finding without an issue_ref compares as the row it would become.
const sameKey = (a: State, b: State, issue: number): boolean =>
  a.vcode === b.vcode &&
  a.file === b.file &&
  (FILE_SCOPED.includes(a.vcode) || (a.line === b.line && (a.issue_ref ?? issue) === (b.issue_ref ?? issue)));
// The aggregate hands prior rows back with their ledger id and status; a reviewer's own id is a temporary one and carries no status.
const echoes = (finding: State, row: State): boolean =>
  finding.status !== undefined && finding.id !== undefined && finding.id === row.id && finding.vcode === row.vcode && finding.file === row.file;

export const planRecordReview = ({ aggregate, reviewer, ledger, queue, issue, pr, head, reviewerAgent, now }: RecordReviewInput): RecordReviewPlan => {
  const agg = aggregate as State | null;
  if (!agg || typeof agg !== 'object') return { ok: false, reason: 'aggregate is not a JSON object' };
  if (!VERDICTS.includes(agg.status)) return { ok: false, reason: `aggregate status is "${agg.status}", not one of ${VERDICTS.join('|')}` };
  if (!Array.isArray(agg.findings)) return { ok: false, reason: 'aggregate has no findings array' };
  const entry = queue?.issues?.[String(issue)];
  if (!queue || !entry) return { ok: false, reason: `issue #${issue} is not in queue.json` };
  const otherPr = otherPrReason(issue, entry, pr);
  if (otherPr) return { ok: false, reason: otherPr };
  const members = [...new Set([issue, ...openIssuesOfPr(queue.issues, pr)])];
  const before = prReviewOf(members.map((n) => queue.issues[String(n)]));
  // A second record of the same verdict on the same head, through whichever issue of the PR, would double the iteration count and the rows.
  if (before.last_review?.status === agg.status && before.last_review?.head_sha === head) return { ok: true, recorded: false };

  const base: State = ledger ?? { next_id: 1, findings: [] };
  const rows: State[] = (base.findings ?? []).map((r: State) => ({ ...r }));

  // A `fixed` recheck resolves its prior row first, so the dedup below never absorbs a distinct new finding.
  // A `not_fixed` one reopens a closed row, so the fix round has work.
  let resolved = 0;
  const reopened = new Set<State>();
  const rechecks: State[] = Array.isArray((reviewer as State | null)?.recheck) ? (reviewer as State).recheck : [];
  for (const check of rechecks) {
    const verdict: unknown = check?.verdict;
    if (verdict !== 'fixed' && verdict !== 'not_fixed') continue;
    const key = ledgerIdKey(check.finding_id);
    const named = citedRows(rows.filter((r) => r.issue_ref === issue || r.pr_ref === pr), check.finding_id, rechecks.map((c) => c?.finding_id));
    if (verdict === 'not_fixed' && !(named.length ? named : rows.filter((r) => ledgerIdKey(r.id) === key)).some(isClosedRow)) continue;
    // Recording the rest would make a corrected repeat on this head a no-op.
    if (named.length > 1) return { ok: false, reason: `recheck ${check.finding_id}: ${ambiguousIdReason(named)}, then aggregate and record again` };
    const row = named[0] ?? rows.find((r) => key !== undefined && ledgerIdKey(r.id) === key);
    const closed = !!row && verdict === 'not_fixed' && isClosedRow(row);
    if (!row || !(closed || LIVE.includes(row.status) || AUTHOR_CLOSED.includes(row.status))) continue;
    row.recheck = [...(row.recheck ?? []), { verdict, evidence: check.evidence, at: now, reviewer_agent: reviewerAgent, head }];
    // An author-closed row keeps its terminal status: the recheck entry is the independent review's confirmation.
    if (verdict === 'not_fixed') {
      delete row.reason;
      // What a rule once concluded is refuted; a row that kept it would count as reconciled and never be looked at again.
      delete row.reconciled_at;
      delete row.reconciliation_rule;
      row.status = 'open';
      // Like a closed row, it absorbs no other defect at its key.
      if (closed) reopened.add(row);
    } else if (LIVE.includes(row.status)) {
      row.status = 'resolved';
      resolved += 1;
    }
  }

  let next = Math.max(Number(base.next_id) || 1, ...rows.map((r) => idNumber(r.id) + 1));
  let appended = 0;
  for (const finding of agg.findings as State[]) {
    if (rows.some((r) => echoes(finding, r) || (LIVE.includes(r.status) && !reopened.has(r) && sameKey(r, finding, issue)))) continue;
    const { id: _temp, status: _prior, ...rest } = finding;
    rows.push({ ...rest, id: `F-${String(next).padStart(5, '0')}`, issue_ref: finding.issue_ref ?? issue, pr_ref: finding.pr_ref ?? pr, phase: 'review', created_at: now, status: 'open' });
    next += 1;
    appended += 1;
  }

  const nextLedger = { ...base, refreshed_at: now, next_id: next, findings: rows };
  const verdict = {
    last_review: { status: agg.status, head_sha: head, at: now },
    ...(agg.status === 'changes_requested' ? { review_iteration: before.review_iteration + 1 } : {}),
  };
  const nextQueue = { ...queue, refreshed_at: now, issues: { ...queue.issues, ...Object.fromEntries(members.map((n) => [String(n), { ...queue.issues[String(n)], ...verdict }])) } };
  return { ok: true, recorded: true, status: agg.status, appended, resolved, ledger: nextLedger, queue: nextQueue };
};
