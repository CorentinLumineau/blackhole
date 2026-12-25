import { isDeepStrictEqual } from 'node:util';
import { awaitsAcceptance } from './author-trust.ts';
import { withoutPrReview } from './campaign-status/queue.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import type { Manifest } from './carry-staged-artifacts.ts';
import { checkRouteArtifacts, dispatchGaps } from './route-artifacts.ts';
import { designFlagText, needsDesign } from './route-flags.ts';

// Pure planning for scripts/record-adoption.ts: the parsed queue plus the files named on the command
// line give the next queue or a refusal reason. Nothing here trusts a worker's claim: `advance`
// reads the manifest and the PR's changed-files list itself (`adopted` shape: `QueueIssue.adopted`).

type Queue = { issues?: Record<string, QueueIssue>; refreshed_at?: string };
type Adopted = NonNullable<QueueIssue['adopted']>;

export type AdoptionPlan = { ok: false; reason: string } | { ok: true; recorded: false } | { ok: true; recorded: true; queue: Queue };

const REFUSE = (reason: string): AdoptionPlan => ({ ok: false, reason });

// Notes that exist only because the PR looked like someone else's work, and the bare `awaiting-plan`
// token the parked adoption left behind; `awaiting-plan-approval` is an owner hold and is kept.
const ADOPTION_NOTE = /^(?:another lane:|open PR:|awaiting-plan(?!-))/;
const LIVE_SESSION = /^another session:/;
const ROUTE_FLAGS = ['needs_split', 'needs_clarification', 'needs_design', 'needs_brainstorm', 'needs_research', 'needs_investigation', 'needs_analysis'];
const STAGE_ORDER: Array<Adopted['stage']> = ['plan', 'carry', 'done'];
const PLAN_ATTEMPT_LIMIT = 2;

const entryOf = (queue: Queue, issue: number): QueueIssue | undefined => queue.issues?.[String(issue)];

const withEntry = (queue: Queue, issue: number, entry: QueueIssue, now: string): AdoptionPlan => ({
  ok: true,
  recorded: true,
  queue: { ...queue, refreshed_at: now, issues: { ...queue.issues, [String(issue)]: entry } },
});

/** The entry's marker while it is live: it names the entry's current PR. */
/** The entry's adoption marker while it is live: its `pr` is the entry's own, numeric `pr`. */
export const liveMarker = (entry: QueueIssue): Adopted | null =>
  entry.adopted && typeof entry.pr === 'number' && entry.adopted.pr === entry.pr ? entry.adopted : null;

export type AdoptInput = { queue: Queue | null; issue: number; pr: number; headRef: string; prView: unknown; now: string };

export function planAdopt({ queue, issue, pr, headRef, prView, now }: AdoptInput): AdoptionPlan {
  const entry = queue ? entryOf(queue, issue) : undefined;
  if (!queue || !entry) return REFUSE(`issue #${issue} is not in queue.json`);
  if (awaitsAcceptance(entry)) return REFUSE(`issue #${issue} waits for the owner to accept it`);
  const v = (prView ?? {}) as Record<string, unknown>;
  if (v.isCrossRepository !== false) return REFUSE(`PR #${pr} may be cross-repository (isCrossRepository must be false): its head branch is not ours to push to`);
  if (v.state !== 'OPEN') return REFUSE(`PR #${pr} state is ${JSON.stringify(v.state)}, not OPEN`);
  if (v.number !== pr) return REFUSE(`PR view number ${JSON.stringify(v.number)} does not match --pr ${pr}`);
  if (v.headRefName !== headRef) return REFUSE(`PR #${pr} head branch is ${JSON.stringify(v.headRefName)}, not --head-ref ${JSON.stringify(headRef)}`);
  if (LIVE_SESSION.test(entry.notes ?? '')) return REFUSE(`issue #${issue} carries a live "another session:" hold`);

  const existing = entry.adopted;
  if (existing && existing.pr === pr && existing.head_ref === headRef && entry.pr === pr) return { ok: true, recorded: false };

  const next: QueueIssue = { ...(typeof entry.pr === 'number' && entry.pr !== pr ? withoutPrReview(entry) : entry), pr, adopted: { pr, head_ref: headRef, at: now, stage: 'plan' } };
  if (ADOPTION_NOTE.test(entry.notes ?? '')) next.notes = null;
  return withEntry(queue, issue, next, now);
}

export type AdvanceInput = { queue: Queue | null; issue: number; to: 'carry' | 'done'; manifest: Manifest | null; diffLines: string[]; now: string };

export function planAdvance({ queue, issue, to, manifest, diffLines, now }: AdvanceInput): AdoptionPlan {
  const entry = queue ? entryOf(queue, issue) : undefined;
  if (!queue || !entry) return REFUSE(`issue #${issue} is not in queue.json`);
  const marker = liveMarker(entry);
  if (!marker) return REFUSE(`issue #${issue} has no live adoption marker (adopted.pr must equal pr)`);
  if (marker.stage === to) return { ok: true, recorded: false };
  const from = STAGE_ORDER.indexOf(marker.stage);
  if (STAGE_ORDER.indexOf(to) !== from + 1) return REFUSE(`cannot advance adoption of #${issue} from ${marker.stage} to ${to}; stages move one step forward (plan, carry, done)`);

  if (dispatchGaps(['plan'], manifest).length > 0) return REFUSE(`no valid staged "plan" manifest entry for issue #${issue}`);
  if (to === 'carry') {
    const route = entry.route as Record<string, unknown> | null | undefined;
    if (!route || typeof route !== 'object') return REFUSE(`issue #${issue} has no recorded route; run record-route.ts first`);
    const open = ROUTE_FLAGS.filter((flag) => (flag === 'needs_design' ? needsDesign(route) : route[flag] === true));
    if (open.length > 0) return REFUSE(`route of #${issue} still sets ${open.map((flag) => (flag === 'needs_design' ? designFlagText(route) : flag)).join(', ')}; resolve and record a new route before carrying the plan`);
  } else {
    const missing = checkRouteArtifacts(manifest, diffLines);
    if (missing.length > 0) return REFUSE(`the PR's changed files lack staged target(s): ${missing.join(', ')}`);
  }
  return withEntry(queue, issue, { ...entry, adopted: { ...marker, stage: to } }, now);
}

export type AttemptInput = { queue: Queue | null; issue: number; outcome: 'blocked' | 'failed'; now: string };

export function planAttempt({ queue, issue, outcome, now }: AttemptInput): AdoptionPlan {
  const entry = queue ? entryOf(queue, issue) : undefined;
  if (!queue || !entry) return REFUSE(`issue #${issue} is not in queue.json`);
  const marker = liveMarker(entry);
  if (!marker) return REFUSE(`issue #${issue} has no live adoption marker (adopted.pr must equal pr)`);
  if (marker.stage !== 'plan') return REFUSE(`issue #${issue} adoption is at stage ${marker.stage}, not plan`);
  const attempts = (marker.plan_attempts ?? 0) + 1;
  const next: QueueIssue = { ...entry, adopted: { ...marker, plan_attempts: attempts } };
  if (outcome === 'blocked' || attempts >= PLAN_ATTEMPT_LIMIT) next.notes = `awaiting-plan-approval: adoption plan ${outcome}`;
  return isDeepStrictEqual(next, entry) ? { ok: true, recorded: false } : withEntry(queue, issue, next, now);
}
