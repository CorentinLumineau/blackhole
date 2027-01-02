import type { LastReview, LedgerFinding, QueueIssue, Route, StatusCounts } from './types.ts';
import { MACHINES, statesOf, terminalOf } from '../lifecycle.ts';
import { needsDesign } from '../route-flags.ts';
import { normalizeSeverity } from '../worker-json/constants.ts';

export function countLedgerByStatus(findings: LedgerFinding[]) {
  const open = findings.filter((f) => f.status === 'open');
  const deferred = findings.filter((f) => f.status === 'deferred');
  const tier = (severity: string) => open.filter((f) => normalizeSeverity(f.severity ?? '') === severity).length;
  return { open: open.length, deferred: deferred.length, block: tier('BLOCK'), warn: tier('WARN'), info: tier('INFO') };
}

// The `status` and `phase` values and the legal `status` edges, read off the one declaration in `lifecycle.ts`.
// `state-write-guard.ts` refuses any other value or edge; `groupIssuesByPhase` lists an unknown value it meets
// anyway as `unclassified`, so an entry outside the set is never silently dropped from the status page.
export const QUEUE_STATUSES: readonly string[] = statesOf('issue');
export const QUEUE_PHASES: readonly string[] = statesOf('phase');
export const QUEUE_TRANSITIONS: readonly (readonly [string, string])[] = MACHINES.issue.edges.map((e) => [e.from, e.to] as const);
export const INITIATIVE_STATUSES: readonly string[] = statesOf('initiative');
export const MILESTONE_STATUSES: readonly string[] = statesOf('milestone');

// Terminal queue statuses — single source shared by every "is this issue active?" check
// (groupIssuesByPhase, computeWaves). Adding a new terminal status here keeps the dashboard
// sections and the wave computation in agreement (prevents a silent active/done split).
export const DONE_STATUSES: string[] = [...terminalOf('issue')];

/** The label that holds a pull request for a person, and the bare note the forge sync mirrors it with. */
export const NEEDS_CHEF_LABEL = 'needs-chef';

const ACTIVE_HOLD_NOTE = /^(?:another lane|open PR|another session):|^(?:delivered-at-LGTM|needs-chef|needs-owner)\b|\bawaiting-[\w-]+|\blinked-pr-landed\b|\bwaiting-on-trunk-fix\b|^blocked-escalated:/i;

/** Active hold notes that a forge `needs-chef` PR label must not clobber (foreign/peer holds, owner/trunk gates, or an existing delivery/needs-chef hold). */
export const isActiveHoldNote = (notes: unknown): boolean => typeof notes === 'string' && ACTIVE_HOLD_NOTE.test(notes.trim());

const isDone = (issue: QueueIssue) => DONE_STATUSES.includes(issue.status ?? '');

/**
 * The `depends_on` numbers `issue` still waits on. A dependency the queue lists is met when its entry is finished; one it
 * does not list is met only when the forge sync read it as closed or merged (`landed_deps`), so an unread one stays unmet.
 */
export const unmetDependencies = (issue: QueueIssue, issues: Record<string, QueueIssue>): number[] =>
  (issue.depends_on ?? []).filter((d) => {
    const entry = issues[String(d)];
    return entry ? !isDone(entry) : !issue.landed_deps?.includes(d);
  });
const SECTIONED_ACTIVE_STATUSES = ['in-flight', 'blocked', 'ready'];

// The dashboard tracks same-repo issues, keyed by a bare issue number. A cross-repo key such as
// `blackhole#1162` has no number, so `Number(key)` is NaN; every key-to-number conversion goes
// through this guard and lists the skipped keys via `crossRepoKeys` instead of dropping them.
export const isSameRepoKey = (key: string): boolean => /^\d+$/.test(key);

/**
 * The unfinished issues pull request `pr` closes, lowest first. Its review verdict, its round count and a hold on its merge
 * belong to the pull request, so who writes or reads one of them goes through all of these.
 */
export const openIssuesOfPr = (issues: Record<string, QueueIssue>, pr: number): number[] =>
  Object.keys(issues)
    .filter((key) => isSameRepoKey(key) && issues[key].pr === pr && !isDone(issues[key]))
    .map(Number)
    .sort((a, b) => a - b);

/**
 * Why nothing about pull request `pr` is recorded through this entry, or null when it may be. An entry linked to another one holds the verdict and
 * the rounds of that one: they would count for `pr`, and be overwritten.
 */
export const otherPrReason = (issue: number, entry: QueueIssue, pr: number): string | null =>
  typeof entry.pr === 'number' && entry.pr !== pr ? `issue #${issue} is linked to PR #${entry.pr}, not #${pr}: run the forge sync first; when the old link stays, record PR #${pr} with \`record-adoption.ts adopt\`` : null;

/**
 * The review state of one pull request, read off its entries: the newest verdict and the highest round count.
 * An unreadable date is the oldest; equal-timestamp ties fail closed (`rethink` > `changes_requested` > other non-approved > `approved`).
 */
export const prReviewOf = (entries: QueueIssue[]): { last_review?: LastReview; review_iteration: number } => {
  const time = (review: LastReview): number => Date.parse(review.at) || 0;
  const severity = (review: LastReview): number => {
    if (review.status === 'rethink') return 3;
    if (review.status === 'changes_requested') return 2;
    if (review.status === 'approved') return 0;
    return 1;
  };
  const [newest] = entries.flatMap((e) => e.last_review ?? []).sort((a, b) => time(b) - time(a) || severity(b) - severity(a));
  return { ...(newest ? { last_review: newest } : {}), review_iteration: Math.max(0, ...entries.map((e) => Number(e.review_iteration) || 0)) };
};

/**
 * How the note starts that asks the owner about a pull request with all its fix rounds used and CI still red (`ci-diagnosis.md` § Fix-loop routing).
 * The question is about the pull request: only `settle-review.ts` answers it, and it ends with the pull request. What else the note says is about the issue.
 */
export const CI_ROUNDS_EXHAUSTED = 'awaiting-user: CI fix rounds exhausted';
const NOTE_JOIN = '; ';
const isCiLimit = (part: string): boolean => part.startsWith(CI_ROUNDS_EXHAUSTED);

/** The part of a note that asks about exhausted CI fix rounds, with the pull request it names, or null. */
export const ciLimitOf = (notes: string | null | undefined): { note: string; pr: number | null } | null => {
  const note = (notes ?? '').split(NOTE_JOIN).find(isCiLimit);
  return note === undefined ? null : { note, pr: Number(/ on PR #(\d+)/.exec(note)?.[1]) || null };
};

/** What a part of a note says behind the limit, for one that was added without the separator. */
const behindLimit = (part: string): string => part.slice(CI_ROUNDS_EXHAUSTED.length).replace(/^(?: at \d+\/\d+)?(?: on PR #\d+)?\s*/, '');

/** The note without that question and without a `ci-diagnosis:` line, which only informs, or null when it says nothing else. */
export const withoutCiLimit = (notes: string | null | undefined): string | null => (notes ?? '').split(NOTE_JOIN).map((part) => (isCiLimit(part) ? behindLimit(part) : part)).filter((part) => part && !part.startsWith('ci-diagnosis:')).join(NOTE_JOIN) || null;

/** The note with that question once, before what it says already: a reader takes the kind of wait from the start (`waitReason`). */
export const withCiLimit = (limit: string, notes: string | null | undefined): string => [limit, withoutCiLimit(notes)].filter(Boolean).join(NOTE_JOIN);

/** The entry without its review state, for a change of its pull request: a verdict, the rounds and a stop at the round limit belong to the PR they were given for. */
export const withoutPrReview = <T extends QueueIssue>(entry: T): T => {
  const { last_review: _review, last_ci_fix: _round, ...rest } = entry;
  const notes = withoutCiLimit(entry.notes);
  const released = ciLimitOf(entry.notes) ? { notes, ...(notes === null && entry.status === 'blocked' ? { status: 'ready' } : {}) } : {};
  return { ...rest, ...(entry.review_iteration ? { review_iteration: 0 } : {}), ...released } as T;
};

/** The pull request the rounds of an entry belong to: its own, or the one that the limit or a CI round names before the forge sync has linked the entry. */
export const roundsPrOf = (entry: QueueIssue): number | undefined => (typeof entry.pr === 'number' ? entry.pr : ciLimitOf(entry.notes)?.pr ?? entry.last_ci_fix?.pr);

/**
 * The entry as pull request `pr` takes it: with its review state when that is about `pr`, else without. A verdict
 * recorded before the link names no pull request and, without a round that does, counts for the first one linked.
 */
export const takenBy = <T extends QueueIssue>(entry: T, pr: number): T => {
  const named = roundsPrOf(entry);
  return named === pr || (named === undefined && entry.last_review !== undefined) ? entry : withoutPrReview(entry);
};

/** A note the merge protocol leaves when it hands the merge of a green PR to a person. It writes it again at its next pass, so it is no open question. */
export const isHandOverNote = (notes: string | null | undefined): boolean => /^(?:delivered-at-LGTM|needs-chef)\b/.test(notes ?? '');

export const crossRepoKeys = (issues: Record<string, QueueIssue>): string[] =>
  Object.keys(issues).filter((key) => !isSameRepoKey(key));

export function groupIssuesByPhase(issues: Record<string, QueueIssue>) {
  const rows: { num: number; issue: QueueIssue }[] = Object.entries(issues)
    .filter(([key]) => isSameRepoKey(key))
    .map(([num, issue]) => ({ num: Number(num), issue }))
    .sort((a, b) => a.num - b.num);

  const active = rows.filter((r) => !isDone(r.issue));
  const done = rows.filter((r) => isDone(r.issue));
  const inFlight = active.filter((r) => r.issue.status === 'in-flight');
  const blocked = active.filter((r) => r.issue.status === 'blocked');
  const ready = active.filter((r) => r.issue.status === 'ready');
  // Active entries no section above claims: a missing or undocumented `status`.
  const unclassified = active.filter((r) => !SECTIONED_ACTIVE_STATUSES.includes(r.issue.status ?? ''));

  return { active, done, inFlight, blocked, ready, unclassified, crossRepo: crossRepoKeys(issues) };
}

// The one count computation behind the dashboard's Queue/Ledger lines and the --json report,
// so the two can never disagree.
export function computeStatusCounts(issues: Record<string, QueueIssue>, findings: LedgerFinding[]): StatusCounts {
  const { active, done, inFlight, blocked, ready, unclassified } = groupIssuesByPhase(issues);
  const by_status: Record<string, number> = {};
  for (const [issueKey, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(issueKey)) continue;
    const key = issue.status ?? 'unknown';
    by_status[key] = (by_status[key] ?? 0) + 1;
  }
  return {
    queue: {
      active: active.length,
      done: done.length,
      in_flight: inFlight.length,
      blocked: blocked.length,
      ready: ready.length,
      unclassified: unclassified.length,
      by_status,
    },
    ledger: countLedgerByStatus(findings),
  };
}

// Render the PLANNED conditional route chain for one issue, marking the current phase.
// Honest scope: this shows the planned path + where the issue currently is — NOT a
// reconstructed history of the actual path taken (route{} carries no transition log).
export function renderRouteChain(
  route: Route | undefined,
  phase: string | undefined,
): string {
  if (!route) return '(not yet routed)';

  const mark = (label: string, stepPhase?: string) =>
    stepPhase && stepPhase === phase ? `▸${label}◂` : label;

  const steps: string[] = [];
  if (route.needs_split) {
    // A true split voids every sibling flag — children re-enter with their own route.
    steps.push(mark('Handle', 'handle'), 'Split', '(children re-enter)');
  } else {
    steps.push(mark('Handle', 'handle'));
    if (route.needs_research) steps.push('research');
    if (route.needs_investigation) steps.push('investigate');
    if (route.needs_analysis) steps.push('analyze');
    if (route.needs_brainstorm) steps.push('brainstorm');
    if (route.needs_brainstorm || needsDesign(route)) steps.push('design-gate');
    steps.push(mark(`Plan(${route.plan_mode ?? 'full'})`, 'plan'));
    steps.push(mark('Implement', 'implement'));
    steps.push(mark(route.security_review_required ? 'Review(security)' : 'Review', 'review'));
  }

  const chain = steps.join(' → ');

  const c = route.confidence;
  const conf = c
    ? [
        c.split != null ? `split:${c.split}` : null,
        c.design != null ? `design:${c.design}` : null,
        c.plan_mode != null ? `plan:${c.plan_mode}` : null,
        c.security != null ? `sec:${c.security}` : null,
      ]
        .filter(Boolean)
        .join(' ')
    : '';

  return conf ? `${chain}  ·  conf ${conf}` : chain;
}

// Compute display execution waves via topological sort on `depends_on`, mirroring
// `queue-dag.md` § Steps 4-5 semantics (Wave 0 = no unsatisfied deps; Wave N = deps placed
// in prior waves). Merged/closed issues are excluded and count as already-satisfied deps.
// Unresolvable issues (dependency cycles) are surfaced in `unresolved`, never dropped.
//
// Known limitation: a `depends_on` id that is absent from `issues` (e.g. a cross-scope
// dependency outside the campaign's milestone/label filter) is treated as satisfied — this
// is display-only and cannot see forge state for out-of-scope issues. Scheduling readiness
// (queue-dag.md § Step 2) still consults the forge; this function only groups in-scope work.
export function computeWaves(issues: Record<string, QueueIssue>): {
  waves: number[][];
  unresolved: number[];
} {
  const active = Object.entries(issues)
    .filter(([key]) => isSameRepoKey(key))
    .map(([num, issue]) => ({ num: Number(num), issue }))
    .filter((r) => !isDone(r.issue));
  const activeNums = new Set(active.map((r) => r.num));

  const placed = new Set<number>();
  const waves: number[][] = [];
  let remaining = active.map((r) => r.num);

  while (remaining.length > 0) {
    const wave = remaining.filter((num) => {
      const deps = issues[String(num)].depends_on ?? [];
      // A dep blocks only if it is another active issue not yet placed in a prior wave.
      return deps.every((d) => !activeNums.has(d) || placed.has(d));
    });
    if (wave.length === 0) break; // dependency cycle — remaining are unresolvable
    wave.sort((a, b) => a - b);
    waves.push(wave);
    wave.forEach((n) => placed.add(n));
    remaining = remaining.filter((n) => !placed.has(n));
  }

  return { waves, unresolved: remaining.sort((a, b) => a - b) };
}

export function discoveryFilings(findings: LedgerFinding[]) {
  return findings
    .filter((f) => f.status === 'deferred' && f.deferred_to_issue != null)
    .map((f) => ({
      issue: f.deferred_to_issue as number,
      summary: f.summary ?? '',
      vcode: f.vcode ?? '',
    }));
}
