import { MAX_REVIEW_ITERATIONS } from '../review-aggregate.ts';
<<<<<<< HEAD
import { underHold } from './author-trust.ts';
import { CI_ROUNDS_EXHAUSTED, ciLimitOf, isHandOverNote, isSameRepoKey, openIssuesOfPr, otherPrReason, prReviewOf, withCiLimit } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
=======
import { CI_ROUNDS_EXHAUSTED, ciLimitOf, isHandOverNote, openIssuesOfPr, otherPrReason, prReviewOf, withCiLimit } from './campaign-status/queue.ts';
>>>>>>> 381a7267a64359beeebecce8f42bd8c71e0471f0
import { isPrHeld, standingNoteOf } from './pareto-order.ts';

// Pure planning for scripts/record-ci-fix.ts: the `ci-diagnosis.ts` output plus the two parsed state
// files give the candidate contents of both, or a refusal reason (`ci-diagnosis.md` § Fix-loop routing).
// A CI fix round shares `review_iteration` with the review rounds, so the round limit of
// `review-core.md` § Review convergence also ends a run of CI fix rounds.

type State = Record<string, any>;

export type RecordCiFixPlan =
  | { ok: false; reason: string }
  | { ok: true; recorded: false }
  | { ok: true; recorded: true; round: 'started' | 'exhausted'; reviewIteration: number; ledger: State; queue: State };

export type RecordCiFixInput = {
  diagnosis: unknown;
  ledger: State | null;
  queue: State | null;
  issue: number;
  pr: number;
  head: string;
  /** The caller used the one rerun that `ci-diagnosis.md` § Environment repair allows. */
  environmentRerunUsed?: boolean;
  now: string;
};

const idNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;
const SUMMARY_MAX = 1200;

export const CI_RED_NOTE = 'ci-red';
export const exhaustedNote = (pr: number, rounds: number): string =>
  `${CI_ROUNDS_EXHAUSTED} at ${rounds}/${MAX_REVIEW_ITERATIONS} on PR #${pr}`;

const describeFailure = (diagnosis: State): { file: string; summary: string } => {
  const jobs: State[] = Array.isArray(diagnosis.failing_jobs) ? diagnosis.failing_jobs : [];
  const logs: State[] = Array.isArray(diagnosis.step_logs) ? diagnosis.step_logs : [];
  const checks: State[] = Array.isArray(diagnosis.failing_checks) ? diagnosis.failing_checks : [];
  const path = checks.flatMap((c) => (Array.isArray(c?.failingPaths) ? c.failingPaths : [])).find((p) => typeof p === 'string' && p.length > 0);
  const jobNames = jobs.map((j) => String(j?.name ?? '')).filter(Boolean);
  const steps = logs.map((l) => `${l?.jobName ?? '?'} > ${l?.stepName ?? '?'}`);
  const parts = [`CI ${diagnosis.classification}`, jobNames.length ? `failing job(s): ${jobNames.join(', ')}` : '', steps.length ? `step(s): ${steps.join('; ')}` : ''];
  return { file: path ?? jobNames[0] ?? 'ci', summary: parts.filter(Boolean).join(' | ').slice(0, SUMMARY_MAX) };
};

export const planRecordCiFix = ({ diagnosis, ledger, queue, issue, pr, head, environmentRerunUsed, now }: RecordCiFixInput): RecordCiFixPlan => {
  const diag = diagnosis as State | null;
  if (!diag || typeof diag !== 'object') return { ok: false, reason: 'diagnosis is not a JSON object' };
  if (diag.classification === 'undiagnosed') return { ok: false, reason: 'diagnosis is undiagnosed: no failing job names this PR as the cause, so no fix round starts' };
  if (diag.classification === 'environment' && !environmentRerunUsed) {
    return { ok: false, reason: 'diagnosis is environment: rerun once first, then pass --environment-rerun-used when it is still red' };
  }
  if (diag.classification !== 'genuine' && diag.classification !== 'environment') {
    return { ok: false, reason: `diagnosis classification is "${diag.classification}", not one of genuine|environment|undiagnosed` };
  }
  const entry = queue?.issues?.[String(issue)];
  if (!queue || !entry) return { ok: false, reason: `issue #${issue} is not in queue.json` };
  const otherPr = otherPrReason(issue, entry, pr);
  if (otherPr) return { ok: false, reason: otherPr };
  const members = [...new Set([issue, ...openIssuesOfPr(queue.issues, pr)])];
  // A second record of the same red head, through whichever issue of the PR, would double the iteration count and the rows.
  if (members.map((n) => queue.issues[String(n)].last_ci_fix).some((fix) => fix?.pr === pr && fix.head_sha === head)) return { ok: true, recorded: false };
  const { review_iteration: iteration } = prReviewOf(members.map((n) => queue.issues[String(n)]));
  const exhausted = iteration >= MAX_REVIEW_ITERATIONS;
  // The routing of a round would replace the note and the block the owner's answer is read from. At the limit nothing is routed.
  // A red head takes a hand-over back, on whichever issue of the PR it is noted.
  // With `pr`, since an entry the sync has not linked yet has no step to hold.
  const held = isPrHeld({ ...entry, pr }) && !isHandOverNote(entry.notes);
  if (held && !exhausted) return { ok: false, reason: `issue #${issue} waits for the owner (${entry.notes ?? 'rethink'}): name another issue of PR #${pr}, or record the round after the answer` };

  const base: State = ledger ?? { next_id: 1, findings: [] };
  const rows: State[] = (base.findings ?? []).map((r: State) => ({ ...r }));
  const next = Math.max(Number(base.next_id) || 1, ...rows.map((r) => idNumber(r.id) + 1));
  const { file, summary } = describeFailure(diag);
  rows.push({
    id: `F-${String(next).padStart(5, '0')}`,
    vcode: 'V-CI-01',
    severity: 'BLOCK',
    phase: 'review',
    issue_ref: issue,
    pr_ref: pr,
    file,
    line: 1,
    summary,
    created_at: now,
    status: 'open',
  });
  const nextLedger = { ...base, refreshed_at: now, next_id: next + 1, findings: rows };

  const reviewIteration = exhausted ? iteration : iteration + 1;
  // The count and the stamp belong to the PR. The routing and its token go on the one entry, which then carries the PR
  // (`prCarrier`): on the others they would overwrite a note or a block that is about that issue.
  const shared = { review_iteration: reviewIteration, last_ci_fix: { pr, head_sha: head, at: now } };
  // The limit is written beside an owner note, never instead of it: the once-per-head stamp keeps this head from being recorded again after the answer.
<<<<<<< HEAD
  const stop = (e: QueueIssue): QueueIssue => ({ ...e, status: 'blocked', notes: withCiLimit(exhaustedNote(pr, iteration), standingNoteOf(e)) });
  // One issue holds the question about the pull request, or the owner gets it once per issue. It may not be linked yet. Only a `blocked` one is asked about.
  const asked = exhausted && Object.entries(queue.issues as Record<string, QueueIssue>).some(([key, e]) => isSameRepoKey(key) && e.status === 'blocked' && ciLimitOf(e.notes)?.pr === pr);
=======
  const stopped = withCiLimit(exhaustedNote(pr, iteration), standingNoteOf(entry));
  // One issue holds the question about the pull request, or the owner gets it once per issue. Only a `blocked` one is asked about, and one that is
  // not linked does not hold the pull request (`prCarrier`), so it does not count.
  const asked = exhausted && members.some((n) => queue.issues[String(n)].status === 'blocked' && ciLimitOf(queue.issues[String(n)].notes)?.pr === pr);
>>>>>>> 381a7267a64359beeebecce8f42bd8c71e0471f0
  // `blocked` is what puts the question on the owner's list (`blockedReturnDecisions`); the note alone only holds the entry.
  const routed = (e: QueueIssue): QueueIssue => (exhausted ? underHold(e, stop) : { ...e, phase: 'implement', status: 'ready', notes: CI_RED_NOTE });
  const written = members.map((n) => {
    const e: QueueIssue = queue.issues[String(n)];
    return [String(n), { ...(n === issue && !asked ? routed(e) : isHandOverNote(e.notes) ? { ...e, notes: null } : e), ...shared }];
  });
  const nextQueue = { ...queue, refreshed_at: now, issues: { ...queue.issues, ...Object.fromEntries(written) } };
  return {
    ok: true,
    recorded: true,
    round: exhausted ? 'exhausted' : 'started',
    reviewIteration,
    ledger: nextLedger,
    queue: nextQueue,
  };
};
