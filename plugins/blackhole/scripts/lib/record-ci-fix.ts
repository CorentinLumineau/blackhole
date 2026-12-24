import { MAX_REVIEW_ITERATIONS } from '../review-aggregate.ts';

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
  `awaiting-user: CI fix rounds exhausted at ${rounds}/${MAX_REVIEW_ITERATIONS} on PR #${pr}`;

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
  // A second record of the same red head would double the iteration count and the rows.
  if (entry.last_ci_fix?.pr === pr && entry.last_ci_fix?.head_sha === head) return { ok: true, recorded: false };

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

  const iteration = Number(entry.review_iteration ?? 0) || 0;
  const exhausted = iteration >= MAX_REVIEW_ITERATIONS;
  const stamp = { last_ci_fix: { pr, head_sha: head, at: now } };
  const nextEntry = exhausted
    ? { ...entry, notes: exhaustedNote(pr, iteration), ...stamp }
    : { ...entry, phase: 'implement', status: 'ready', notes: CI_RED_NOTE, review_iteration: iteration + 1, ...stamp };
  const nextQueue = { ...queue, refreshed_at: now, issues: { ...queue.issues, [String(issue)]: nextEntry } };
  return {
    ok: true,
    recorded: true,
    round: exhausted ? 'exhausted' : 'started',
    reviewIteration: exhausted ? iteration : iteration + 1,
    ledger: nextLedger,
    queue: nextQueue,
  };
};
