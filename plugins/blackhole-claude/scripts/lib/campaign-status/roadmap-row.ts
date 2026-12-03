import { drainStep, heldOf, orderReady } from '../pareto-order.ts';
import type { LaunchRow, QueueJson } from './types.ts';

// The launch summary's Roadmap row: the first issues the run will take, in the order
// `scripts/lib/pareto-order.ts` orders them (drain, wave, owner pins, priority), the entries held back
// and why, and how many scores the bootstrap re-score wrote. Display only: it reads `queue.json` and ranks nothing itself.

/** How many issues the row names. */
export const ROADMAP_TOP = 5;

/**
 * Scores written since the bootstrap sync: the sync stamps `refreshed_at` before the re-score runs,
 * and `pareto-score.ts apply` stamps each score it writes `scored_at`. A queue with no sync time
 * counts none rather than every score ever made.
 */
export function rescoredCount(queue: QueueJson | undefined): number {
  const since = Date.parse(queue?.refreshed_at ?? '');
  if (Number.isNaN(since)) return 0;
  return Object.values(queue?.issues ?? {}).filter((i) => Date.parse(i.pareto?.scored_at ?? '') >= since).length;
}

/** `#12 merge-gate` for drain work, `#4 P56` / `#4 unscored` for a new issue. */
function entryLabel(n: number, issues: NonNullable<QueueJson['issues']>): string {
  const issue = issues[String(n)];
  const step = drainStep(issue);
  if (step?.kind === 'worker') return `#${n} ${step.step}`;
  if (step?.kind === 'action') return `#${n} ${step.action}`;
  return `#${n} ${issue?.pareto ? `P${issue.pareto.priority}` : 'unscored'}`;
}

export function roadmapRow(queue: QueueJson | undefined): LaunchRow {
  const issues = queue?.issues ?? {};
  const ready = orderReady(issues, queue?.user_queue_order ?? []);
  const top = ready.slice(0, ROADMAP_TOP).map((n) => entryLabel(n, issues));
  const held = heldOf(issues);
  const heldShown = held.slice(0, ROADMAP_TOP).map((h) => `#${h.issue} ${h.reason}`);
  const heldText = held.length ? [`held: ${heldShown.join(', ')}${held.length > heldShown.length ? ` +${held.length - heldShown.length}` : ''}`] : [];
  const rescored = `${rescoredCount(queue)} re-scored this run`;
  const rest = ready.length - top.length;
  return {
    key: 'roadmap',
    label: 'Roadmap',
    header: 'Roadmap',
    value: [...(top.length ? top : ['no ready issue']), ...heldText, rescored, ...(rest > 0 ? [`${rest} more ready`] : [])].join(' · '),
    consequence: 'Open PRs go first: merge actions, then workers; held ones wait on the owner or a lane. New issues: wave, pins, priority, effort.',
    adjustable: false,
  };
}
