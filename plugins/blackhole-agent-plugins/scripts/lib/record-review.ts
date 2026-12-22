import { ledgerIdKey } from './ledger-id.ts';

// Pure planning for scripts/record-review.ts: the review-aggregate output plus the two parsed
// state files give the candidate contents of both, or a refusal reason. Writing `last_review`
// is what moves an approved PR from the `review` drain step to the merge gate (`drainStep`).

type State = Record<string, any>;

export type RecordReviewPlan =
  | { ok: false; reason: string }
  | { ok: true; recorded: false }
  | { ok: true; recorded: true; status: string; appended: number; resolved: number; ambiguous: string[]; ledger: State; queue: State };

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

const idNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;
// `issue` is the fallback the append applies, so a finding without an issue_ref compares as the row it would become.
const sameKey = (a: State, b: State, issue: number): boolean =>
  a.vcode === b.vcode &&
  a.file === b.file &&
  (FILE_SCOPED.includes(a.vcode) || (a.line === b.line && (a.issue_ref ?? issue) === (b.issue_ref ?? issue)));

export const planRecordReview = ({ aggregate, reviewer, ledger, queue, issue, pr, head, reviewerAgent, now }: RecordReviewInput): RecordReviewPlan => {
  const agg = aggregate as State | null;
  if (!agg || typeof agg !== 'object') return { ok: false, reason: 'aggregate is not a JSON object' };
  if (!VERDICTS.includes(agg.status)) return { ok: false, reason: `aggregate status is "${agg.status}", not one of ${VERDICTS.join('|')}` };
  if (!Array.isArray(agg.findings)) return { ok: false, reason: 'aggregate has no findings array' };
  const entry = queue?.issues?.[String(issue)];
  if (!queue || !entry) return { ok: false, reason: `issue #${issue} is not in queue.json` };
  // A second record of the same verdict on the same head would double the iteration count and the rows.
  if (entry.last_review?.status === agg.status && entry.last_review?.head_sha === head) return { ok: true, recorded: false };

  const base: State = ledger ?? { next_id: 1, findings: [] };
  const rows: State[] = (base.findings ?? []).map((r: State) => ({ ...r }));

  // A `fixed` recheck resolves its prior row first, so the dedup below never absorbs a distinct new finding.
  let resolved = 0;
  const ambiguous: string[] = [];
  const rechecks: State[] = Array.isArray((reviewer as State | null)?.recheck) ? (reviewer as State).recheck : [];
  for (const check of rechecks) {
    if (check?.verdict !== 'fixed') continue;
    const key = ledgerIdKey(check.finding_id);
    const answerable = rows.filter((r) => key !== undefined && (LIVE.includes(r.status) || AUTHOR_CLOSED.includes(r.status)));
    // The reviewer may have been given an id before a state merge handed it to another finding, or after.
    const ofIssue = answerable.filter((r) => r.issue_ref === issue && [r.id, r.renumbered_from].some((id) => ledgerIdKey(id) === key));
    if (ofIssue.length > 1) {
      ambiguous.push(check.finding_id);
      continue;
    }
    const row = ofIssue[0] ?? answerable.find((r) => ledgerIdKey(r.id) === key);
    if (!row) continue;
    row.recheck = [...(row.recheck ?? []), { verdict: 'fixed', evidence: check.evidence, at: now, reviewer_agent: reviewerAgent, head }];
    // An author-closed row keeps its terminal status: the recheck entry is the independent review's confirmation.
    if (LIVE.includes(row.status)) {
      row.status = 'resolved';
      resolved += 1;
    }
  }

  let next = Math.max(Number(base.next_id) || 1, ...rows.map((r) => idNumber(r.id) + 1));
  let appended = 0;
  for (const finding of agg.findings as State[]) {
    if (rows.some((r) => LIVE.includes(r.status) && sameKey(r, finding, issue))) continue;
    const { id: _temp, status: _prior, ...rest } = finding;
    rows.push({ ...rest, id: `F-${String(next).padStart(5, '0')}`, issue_ref: finding.issue_ref ?? issue, pr_ref: finding.pr_ref ?? pr, phase: 'review', created_at: now, status: 'open' });
    next += 1;
    appended += 1;
  }

  const nextLedger = { ...base, refreshed_at: now, next_id: next, findings: rows };
  const nextEntry = {
    ...entry,
    last_review: { status: agg.status, head_sha: head, at: now },
    ...(agg.status === 'changes_requested' ? { review_iteration: (entry.review_iteration ?? 0) + 1 } : {}),
  };
  const nextQueue = { ...queue, refreshed_at: now, issues: { ...queue.issues, [String(issue)]: nextEntry } };
  return { ok: true, recorded: true, status: agg.status, appended, resolved, ambiguous, ledger: nextLedger, queue: nextQueue };
};
