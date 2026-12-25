import { awaitsAcceptance, underHold, withoutHold } from './author-trust.ts';
import { ciLimitOf, DONE_STATUSES, isSameRepoKey, openIssuesOfPr, prReviewOf, withoutCiLimit } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { CI_RED_NOTE } from './record-ci-fix.ts';

// Pure planning for scripts/settle-review.ts. A new commit clears a verdict by itself (forge sync); this is for what changes
// while the head stays: a fix in the pull request body, or the owner's answer to a stop at the round limit.

export const SETTLE_ANSWERS = ['body-fixed', 'accept', 'manual-fix', 'replan', 'more-rounds'] as const;
export type SettleAnswer = (typeof SETTLE_ANSWERS)[number];

type State = Record<string, any>;
export type SettlePlan = { ok: false; reason: string } | { ok: true; issues: number[]; queue: State };

const withoutVerdict = ({ last_review: _settled, ...entry }: QueueIssue): QueueIssue => entry;
const asChangesRequested = (verdict: QueueIssue['last_review'], now: string): QueueIssue['last_review'] => verdict && { ...verdict, status: 'changes_requested', at: now };

/** What each answer to a verdict needs it to be, and what it makes of one entry of the pull request. */
const TO_VERDICT: Record<Exclude<SettleAnswer, 'more-rounds'>, { verdict: 'changes_requested' | 'rethink'; settle: (entry: QueueIssue, now: string) => QueueIssue }> = {
  // The round stays counted, or a body that is never right would be reviewed without end.
  'body-fixed': { verdict: 'changes_requested', settle: withoutVerdict },
  accept: { verdict: 'rethink', settle: (entry) => ({ ...withoutVerdict(entry), review_iteration: 0 }) },
  'manual-fix': { verdict: 'rethink', settle: (entry) => ({ ...withoutVerdict(entry), review_iteration: 0 }) },
  // The findings still stand, so the next step is a fix round and not a review of the same code.
  replan: {
    verdict: 'rethink',
    settle: (entry, now) => ({ ...entry, last_review: asChangesRequested(entry.last_review, now), review_iteration: 0 }),
  },
};

/** The open issues that hold something of pull request `pr` without a link to it, lowest first: a recorder wrote it before the forge sync linked them. */
const unlinkedOf = (issues: Record<string, QueueIssue>, pr: number, heads: string[]): number[] =>
  Object.entries(issues)
    .filter(([key, e]) => isSameRepoKey(key) && typeof e.pr !== 'number' && !DONE_STATUSES.includes(e.status ?? ''))
    .filter(([, e]) => ciLimitOf(withoutHold(e).notes)?.pr === pr || e.last_ci_fix?.pr === pr || heads.includes(e.last_review?.head_sha ?? ''))
    .map(([key]) => Number(key))
    .sort((a, b) => a - b);

/** Writes one answer on every open entry of pull request `pr`: one left out would give its verdict or count back at the next forge sync. */
export function planSettleReview({ queue, pr, answer, now }: { queue: State | null; pr: number; answer: SettleAnswer; now: string }): SettlePlan {
  const members = queue?.issues ? openIssuesOfPr(queue.issues, pr) : [];
  if (!queue || !members.length) return { ok: false, reason: `no open issue of PR #${pr} is in queue.json: when a round was recorded before the entry got its link, run the forge sync first` };
  const entries: QueueIssue[] = members.map((n) => queue.issues[String(n)]);
  const [unlinked] = unlinkedOf(queue.issues, pr, entries.flatMap((entry) => entry.last_review?.head_sha ?? []));
  if (unlinked !== undefined) return { ok: false, reason: `issue #${unlinked} holds a round of PR #${pr} and is not linked to it yet, so the next sync would undo the answer: run the forge sync first; when that does not link it, record the pull request on it with \`record-adoption.ts adopt\`` };
  const settled = (settle: (entry: QueueIssue) => QueueIssue): SettlePlan => ({
    ok: true,
    issues: members,
    queue: { ...queue, refreshed_at: now, issues: { ...queue.issues, ...Object.fromEntries(members.map((n, i) => [String(n), settle(entries[i])])) } },
  });

  if (answer === 'more-rounds') {
    const isStopped = (entry: QueueIssue): boolean => ciLimitOf(entry.notes)?.pr === pr;
    const stopped = entries.filter((entry) => isStopped(withoutHold(entry)));
    if (!stopped.length) return { ok: false, reason: `the CI fix rounds of PR #${pr} are not exhausted` };
    // Another question on the issue holds the CI fix, and its answer takes the note away. Without the once-per-head stamp the red head starts a round then.
    const waits = stopped.some((entry) => awaitsAcceptance(entry) || withoutCiLimit(entry.notes) !== null);
    return settled((held) =>
      underHold(held, (entry) => {
        const { last_ci_fix: stamp, ...rest } = entry;
        const next: QueueIssue = { ...rest, ...(stamp && !waits ? { last_ci_fix: stamp } : {}), review_iteration: 0 };
        if (!isStopped(entry)) return next;
        const notes = withoutCiLimit(entry.notes);
        return { ...next, ...(notes === null ? { phase: 'implement', status: 'ready', notes: CI_RED_NOTE } : { notes }) };
      }),
    );
  }

  const label = entries.flatMap((entry) => entry.pr_facts?.verdict ?? [])[0];
  if (label) return { ok: false, reason: `the ai-review label of PR #${pr} says ${label} and wins over the recorded verdict: change it on the forge` };
  const { verdict, settle } = TO_VERDICT[answer];
  const { last_review: current } = prReviewOf(entries);
  if (current?.status !== verdict) return { ok: false, reason: `"${answer}" answers a ${verdict} verdict, and PR #${pr} has ${current ? current.status : 'none'}` };
  return settled((entry) => settle({ ...entry, last_review: current }, now));
}
