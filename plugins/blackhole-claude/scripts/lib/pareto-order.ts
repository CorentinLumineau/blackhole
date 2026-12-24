import { BEING_RESOLVED, DEFAULT_OWNER_GATE_LABEL, waitReason } from './campaign-status/blocked-classes.ts';
import { DONE_STATUSES, unmetDependencies } from './campaign-status/queue.ts';
import type { Initiative, QueueIssue } from './campaign-status/types.ts';
import { mergeNextOrder, trunkFixIssues } from './merge-next.ts';
import type { PaceGateVerdict } from './pace-gate.ts';
import type { GhBudgetInput } from './pace-log.ts';
import { ROUTER_ATTEMPT_LIMIT } from './record-route.ts';
import { sessionRequestsAffinityGroups, type OrchestratorSession } from './orchestrator-session.ts';
import { PR_SIZING_HARD_CEILINGS, resolveEffectiveMode, type PrSizing } from './pr-sizing.ts';
import type { ResourceGateVerdict } from './resource-gate.ts';
import { decideScale, type ScaleDecision, type ScaleInput } from './scale.ts';
import { globsMatchFiles, narrowPaths, touchPathsOverlap } from './stack-parent.ts';
import type { UsageVerdict, UsageVerdictName } from './usage-budget.ts';
import { OPEN_PR_CAP_EXEMPT_LABEL } from './open-pr-cap.ts';
import { milestoneUnits, needsOwnPr, proposeGroups, waitingOnMilestones, type MilestoneDrop, type SoloZones } from './wave-group.ts';
import { disjointParts, nextRepo } from './wave-share.ts';
import { chainFor, STEP_WEIGHT, stepAfterPhase, writesCode, type ChainStep, type DrainAction, type DrainWorkerStep } from './wave-shape.ts';

export type { DrainAction, DrainWorkerStep } from './wave-shape.ts';

// Batch order of `queue-dag.md` § Scheduling algorithm, as a pure function over the queue's issues:
// drain -> wave -> pin -> priority -> effort -> number. Drain work (an own open PR that still needs
// a step) outranks every new issue whatever its wave; merge actions come first, in `mergeNextOrder`
// order. The priority is the one the forge sync stored, never recomputed here.

type Issues = Record<string, QueueIssue>;

const isDone = (i: QueueIssue | undefined): boolean => DONE_STATUSES.includes(i?.status ?? '');

// Notes that decide who may act on an open PR (`queue-dag.md` § notes, the closed token list).
const FOREIGN_HOLD = /^(?:another lane|open PR|another session):/;
const DELIVERED = /^(?:delivered-at-LGTM|needs-chef|needs-owner)/;
// `awaiting-owner-on-return` repeats `PARK_REASON` (campaign-status/pending-decisions.ts), which cannot be imported here: it closes a load cycle through state-write-guard -> wave-receipt -> wave-plan; pareto-order.test.ts pins the two equal.
const OWNER_GATE = /awaiting-user|awaiting-plan|linked-pr-landed|awaiting-owner-on-return/;
const TRUNK_GATE = /waiting-on-trunk-fix/;
// The note `audit-route.md` step 5 writes: the audit ran and its draft PR waits for the owner.
const AUDIT_DONE = /^awaiting-audit-pr\b/;
const SESSION_HOLD = /^another session:/;
const CI_RED = /\bci-red\b/;
const REBASE = /\brestack\b|merge-conflict-semantic/;
const ARTIFACT_UNPROMOTED = /\bartifact-unpromoted\b/;
const LABEL_MISSING = /\blabel-missing\b/;
const CAMPAIGN_VERDICT = { approved: 'LGTM', changes_requested: 'NEEDS_CHANGES', rethink: null } as const;

/**
 * A copy of `issues` with the `another session: <id>` note cleared where `<id>` is one of `own`
 * (this session or one it supersedes): a hold this session wrote about itself is not a peer's.
 * Other notes, and the input, are untouched.
 */
export function releaseOwnSessionHolds(issues: Issues, own: readonly string[]): Issues {
  if (!own.length) return issues;
  const out: Issues = {};
  for (const [key, issue] of Object.entries(issues)) {
    const id = /^another session: (\S+)/.exec(issue.notes ?? '')?.[1];
    if (id !== undefined && own.includes(id)) {
      const { notes: _released, ...rest } = issue;
      out[key] = rest as QueueIssue;
    } else out[key] = issue;
  }
  return out;
}

export type HeldReason = 'running' | 'awaiting-ci' | 'owner-merge' | 'owner' | 'trunk-fix' | 'foreign' | 'pr-state-unknown';
export type DrainStep =
  | { kind: 'worker'; step: DrainWorkerStep; weight: 'light' | 'heavy' }
  | { kind: 'action'; action: DrainAction; weight: 'light' }
  | { kind: 'held'; reason: HeldReason; weight: null };

const worker = (step: DrainWorkerStep, weight: 'light' | 'heavy'): DrainStep => ({ kind: 'worker', step, weight });
const held = (reason: HeldReason): DrainStep => ({ kind: 'held', reason, weight: null });

/**
 * The owner gates of an open PR. The `OWNER_GATE` tokens hold whatever the status. The other owner waits (`waitReason`)
 * hold only while `blocked`, since a note left behind by an unblock holds nothing. No label is read:
 * the default owner label is also the park label, which outlives the park.
 */
const isOwnerHeld = (issue: QueueIssue, notes: string): boolean =>
  OWNER_GATE.test(notes) || (issue.status === 'blocked' && waitReason(issue, {}, null).owner);

/** An `ai-review:*` label verdict wins (ADR-026); the campaign's own `last_review` is the fallback for a repo with no such labels. */
export const reviewVerdict = (issue: QueueIssue) => issue.pr_facts?.verdict ?? (issue.last_review ? CAMPAIGN_VERDICT[issue.last_review.status] : null);

/**
 * What an open own PR needs next, from its notes and `pr_facts`; first match wins. Null when the
 * entry is done or has neither a PR nor a live `dispatch` stamp. An absent `pr_facts` reads as an
 * open PR with no verdict. `mergeable: null` is never clean: only an explicit false asks for a rebase.
 * A `ci_watch` (`ci-watch.ts`) counts for the PR it was read on: red is a fix round, and one still waiting holds back only the merge, which needs no worker until CI answers.
 */
export function drainStep(issue: QueueIssue): DrainStep | null {
  if (isDone(issue) || (typeof issue.pr !== 'number' && !issue.dispatch)) return null;
  const notes = issue.notes ?? '';
  if (issue.dispatch) return held('running');
  // An audit entry's only pull request is the audit's draft, which the owner alone merges or closes.
  if (issue.kind === 'audit') return held('owner');
  // An adopted PR is not foreign work: its lane or bot note must not strand it, so the adoption steps
  // run ahead of FOREIGN_HOLD. A live session, the owner and a trunk fix still hold it.
  if (issue.adopted && issue.adopted.pr === issue.pr && issue.adopted.stage !== 'done') {
    if (SESSION_HOLD.test(notes)) return held('foreign');
    if (isOwnerHeld(issue, notes)) return held('owner');
    if (TRUNK_GATE.test(notes)) return held('trunk-fix');
    if (DELIVERED.test(notes)) return held('owner-merge');
    if (issue.pr_facts && issue.pr_facts.state !== 'open') return held('pr-state-unknown');
    return worker(issue.adopted.stage === 'plan' ? 'plan' : 'promote-artifact', 'light');
  }
  if (FOREIGN_HOLD.test(notes)) return held('foreign');
  if (isOwnerHeld(issue, notes)) return held('owner');
  if (TRUNK_GATE.test(notes)) return held('trunk-fix');
  if (DELIVERED.test(notes)) return held('owner-merge');
  if (issue.pr_facts && issue.pr_facts.state !== 'open') return held('pr-state-unknown');
  // An own PR with no recorded route is routed first: `route-artifacts.ts --phase pr` refuses to merge it (`V-AUTO-03`), and a review spawned before the route runs without `security_review_required` / `plan_mode`.
  if (!issue.route) return (issue.router_attempts ?? 0) >= ROUTER_ATTEMPT_LIMIT ? held('owner') : worker('router', 'light');
  if ((issue.pr_facts?.verdict ?? null) === null && issue.last_review?.status === 'rethink') return held('owner');
  const verdict = reviewVerdict(issue);
  if (verdict !== 'LGTM' && verdict !== 'NEEDS_CHANGES' && verdict !== 'CRITICAL_ISSUES') return worker('review', 'light');
  if (verdict !== 'LGTM') return issue.status === 'blocked' && BEING_RESOLVED.test(notes) ? held('running') : worker('fix-round', 'heavy');
  const ci = issue.ci_watch?.pr === issue.pr ? issue.ci_watch?.state : undefined;
  if (CI_RED.test(notes) || ci === 'needs-fix') return worker('ci-fix', 'heavy');
  if (issue.pr_facts?.mergeable === false || REBASE.test(notes)) return worker('rebase', 'heavy');
  if (ARTIFACT_UNPROMOTED.test(notes)) return worker('promote-artifact', 'light');
  if (LABEL_MISSING.test(notes)) return { kind: 'action', action: 'fix-metadata', weight: 'light' };
  // Ahead of `merge_hold`: a red answer still needs a fix round, so the run must come back for it.
  // A head stuck past `STUCK_AFTER_MS` waits for a person: waiting longer answers nothing (`ci-diagnosis.md` § Stuck head).
  if (ci === 'awaiting-ci' && issue.ci_watch?.stuck === true) return held('owner');
  if (ci === 'awaiting-ci') return held('awaiting-ci');
  // `merge_hold` gates the merge alone, so every earlier step still runs.
  if (issue.merge_hold === true) return held('owner-merge');
  return { kind: 'action', action: 'merge-gate', weight: 'light' };
}

/** The steps that work on the PR itself, the earliest first. `router` is not one: it routes one issue. */
const PR_STEPS: ReadonlyArray<DrainWorkerStep | DrainAction> = ['plan', 'fix-round', 'review', 'ci-fix', 'rebase', 'promote-artifact', 'fix-metadata', 'merge-gate'];
const prStepOf = (issue: QueueIssue): number => {
  const step = drainStep(issue);
  return !step || step.kind === 'held' ? -1 : PR_STEPS.indexOf(step.kind === 'action' ? step.action : step.step);
};

/**
 * A PR that closes several issues is worked on once. For an issue whose next step is on such a PR: the other issue that
 * carries it, or null when this one does. A sibling with a live worker carries it, else the one with the earliest step,
 * since a note such as `ci-red` may be on one entry only.
 */
export function prCarrier(issues: Issues, n: number): number | null {
  const pr = issues[String(n)]?.pr;
  if (typeof pr !== 'number' || prStepOf(issues[String(n)]) === -1) return null;
  const siblings = Object.keys(issues).map(Number).filter((m) => issues[String(m)].pr === pr && !isDone(issues[String(m)]));
  const live = siblings.find((m) => m !== n && issues[String(m)].dispatch);
  if (live !== undefined) return live;
  const [lead] = siblings.filter((m) => prStepOf(issues[String(m)]) !== -1).sort((a, b) => prStepOf(issues[String(a)]) - prStepOf(issues[String(b)]) || a - b);
  return lead === n ? null : lead;
}

/** Why a `ready` entry with no PR is not dispatched; null when it is free to take. */
export function readyHold(
  issue: QueueIssue,
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): 'owner' | 'foreign' | 'trunk-fix' | null {
  const notes = issue.notes ?? '';
  if (FOREIGN_HOLD.test(notes)) return 'foreign';
  if (OWNER_GATE.test(notes) || (issue.kind === 'audit' && AUDIT_DONE.test(notes))) return 'owner';
  if (ownerGateLabel && (issue.labels ?? []).includes(ownerGateLabel)) return 'owner';
  if (TRUNK_GATE.test(notes)) return 'trunk-fix';
  return null;
}

/** The entries held back, by issue number, with the reason: a held drain entry, or a held `ready` one. */
export function heldOf(
  issues: Issues,
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): Array<{ issue: number; reason: HeldReason }> {
  const out: Array<{ issue: number; reason: HeldReason }> = [];
  for (const [key, issue] of Object.entries(issues)) {
    const step = drainStep(issue);
    const reason = step ? (step.kind === 'held' ? step.reason : null) : issue.status === 'ready' ? readyHold(issue, ownerGateLabel) : null;
    if (reason) out.push({ issue: Number(key), reason });
  }
  return out.sort((a, b) => a.issue - b.issue);
}

/** Spawnable or runnable now: an action, a worker step, or a `ready` entry nothing holds. */
const isCandidate = (issue: QueueIssue, ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL): boolean => {
  const step = drainStep(issue);
  return step ? step.kind !== 'held' : issue.status === 'ready' && readyHold(issue, ownerGateLabel) === null;
};

/**
 * Wave 0: no unmet dependency (`unmetDependencies`). Wave N: 1 + the highest wave of an unmet one;
 * one the queue does not list counts at wave 0. An issue
 * on a dependency cycle takes wave 0 for the edge that closes the cycle, and is reported in `cycles`.
 */
export function waveOf(issues: Issues): { waves: Record<number, number>; cycles: number[] } {
  const waves: Record<number, number> = {};
  const cycles = new Set<number>();
  const visiting = new Set<number>();
  const visit = (n: number): number => {
    if (waves[n] !== undefined) return waves[n];
    if (visiting.has(n)) {
      cycles.add(n);
      return -1;
    }
    visiting.add(n);
    let wave = 0;
    const issue = issues[String(n)];
    for (const dep of issue ? unmetDependencies(issue, issues) : []) {
      wave = Math.max(wave, visit(dep) + 1);
    }
    visiting.delete(n);
    waves[n] = wave;
    return wave;
  };
  for (const key of Object.keys(issues).map(Number).sort((a, b) => a - b)) visit(key);
  return { waves, cycles: [...cycles].sort((a, b) => a - b) };
}

/**
 * The issue numbers `include` accepts, in selection order: group (merge actions in `mergeNextOrder`
 * order, then worker steps, then everything else), wave (drain work is wave 0), owner pin
 * (`userQueueOrder` position, unpinned last), stored priority desc, effort asc, oldest. A pin moves
 * an issue to the front of its group in its own wave only; it never lifts an issue over a drain
 * step or an unmet dependency.
 */
export function orderIssues(issues: Issues, include: (issue: QueueIssue) => boolean, userQueueOrder: number[] = []): number[] {
  const { waves } = waveOf(issues);
  const merge = new Map(mergeNextOrder(issues, trunkFixIssues(issues)).items.flatMap((m, at) => [m.issue, ...(m.also ?? [])].map((n) => [n, at] as const)));
  const rank = (n: number) => {
    const issue = issues[String(n)];
    const step = drainStep(issue);
    const pareto = issue.pareto;
    const pin = userQueueOrder.indexOf(n);
    return {
      group: step?.kind === 'action' ? 0 : step?.kind === 'worker' ? 1 : 2,
      merge: (step?.kind === 'action' ? merge.get(n) : undefined) ?? Number.POSITIVE_INFINITY,
      wave: step ? 0 : waves[n],
      pin: pin === -1 ? Number.POSITIVE_INFINITY : pin,
      priority: pareto?.priority ?? -1,
      effort: pareto?.effort ?? Number.POSITIVE_INFINITY,
    };
  };
  return Object.entries(issues)
    .filter(([, i]) => include(i))
    .map(([n]) => Number(n))
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      return x.group - y.group || x.merge - y.merge || x.wave - y.wave || x.pin - y.pin || y.priority - x.priority || x.effort - y.effort || a - b;
    });
}

/** Merge actions, own open PRs that need a worker, and `ready` issues nothing holds, in selection order. */
export const orderReady = (
  issues: Issues,
  userQueueOrder: number[] = [],
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): number[] =>
  orderIssues(issues, (issue) => isCandidate(issue, ownerGateLabel), userQueueOrder);

export type WaveInput = {
  /** One entry per campaign dir, in flag order; `repo` names its units (`repo#issue`). */
  campaigns: Array<{ repo: string; issues: Issues; userQueueOrder?: number[]; hotFiles?: string[]; ownerGateLabel?: string | null; initiatives?: Record<string, Initiative>;
    /** Issue number (string key) to the live same-dir peer session claiming it; `planWave` holds such a unit as `peer-claim`. */
    peerClaims?: Record<string, string>;
    /** Issue keys of a shared queue that another holder holds: their workers take none of this holder's slots. */
    otherHolders?: string[];
    /** The config's `default_touch_paths`: an issue that still carries one has no known paths. */
    defaultTouchPaths?: string[];
    /** The config's `pr_sizing.solo_paths`; absent reads `sizing`, which holds the first campaign's. */
    soloPaths?: readonly string[];
    /** Open agent pull requests this repo may have (`readMaxOpenAgentPrs`); a new unit past it is held `open-pr-cap`. */
    openPrCap?: number;
    /** Draft pull requests an answered owner decision holds (`answeredPrHolds`); they take no room under `openPrCap`. */
    heldPrs?: readonly number[];
    /** When a unit of this repo was last dispatched, epoch ms; absent means never. */
    lastServed?: number }>;
  parallelMax: number;
  /** The auto-scaling block, a lower ceiling for this wave and the last decision (`decideScale`); absent keeps `parallelMax` as the cap. */
  scaling?: ScaleInput['scaling'];
  ceiling?: ScaleInput['ceiling'];
  previousScale?: ScaleInput['previous'];
  pace?: PaceGateVerdict | null;
  usage?: UsageVerdict | null;
  resource?: ResourceGateVerdict | null;
  /** The dispatch verdict (`dispatchVerdict`), asked only for an implement step; the CLI wires the I/O. */
  verdictFor?: (repo: string, issue: number) => { ok: boolean; reasons: string[] };
  /** Unit ids (`repo#issue`) the orchestrator declares skipped (`checkProposal` R3); they take no part in the fill. */
  skip?: string[];
  /** The gh-budget verdict: `back-off` caps the wave to one slot, `stop` pauses it; absent or `ok`/`unavailable` changes nothing. */
  ghBudget?: GhBudgetInput | null;
  /** The `pr_sizing` budgets; in effective `milestone` mode related candidates form one unit (`proposeGroups`). */
  sizing?: PrSizing;
  /** When `granularity` is `batch`, related candidates form one unit even if effective pr_sizing mode is `issue`. */
  session?: OrchestratorSession;
  /**
   * Set by the optimizer (`tightenWave`), whose lot size changes from wave to wave. A started lot takes no issue from outside the
   * plan it was made with, and new or continuing work that writes code never starts beside other such work of its repo, a peer's
   * included, while the paths of either are unknown (`unknown-paths`). A drain unit is held by neither: its code is written already.
   */
  strictLots?: boolean;
};
type Ref = { id: string; repo: string; issue: number };
export type WaveUnit = Ref & { kind: 'drain' | 'continue' | 'new'; step: DrainWorkerStep | ChainStep; weight: 'light' | 'heavy'; chain: Array<DrainWorkerStep | ChainStep>;
  /** A group unit (id = its lead): every member issue number, the lead first. Absent on a one-issue unit. */
  members?: number[];
};
export type WaveHold = Pick<Ref, 'id' | 'issue'> & { reason: string; detail?: string[] };
export type WavePlan = {
  actions: Array<Ref & { action: DrainAction }>;
  units: WaveUnit[];
  held: WaveHold[];
  deferred: Array<Pick<Ref, 'id' | 'issue'> & { step: string; reason: 'resource-defer' | 'test-slots' }>;
  /** Workers the wave has room for, live ones taken off. */
  slots: number;
  /** How many workers this wave aims at, and what limits them. */
  scale: ScaleDecision;
  testSlots: number;
  lightOnly: boolean;
  noNewStarts: boolean;
  pause: boolean;
  idle: boolean;
  /**
   * Set when nothing runs and nothing can start: `wait-ci` while an own reviewed pull request waits for its CI (`pipeline.ci_mode: async`), `wait-foreign` while another lane or session holds work here (plan again
   * later), `parked` when what is left waits for a person or another issue, `empty` when nothing is left.
   */
  rest?: 'wait-ci' | 'wait-foreign' | 'parked' | 'empty';
  /** Listed issues that left an initiative milestone this wave; absent when none did (`wave-group.ts` `milestoneUnits`). */
  milestoneDrops?: Array<MilestoneDrop & { repo: string }>;
  missingGates: Array<'pace' | 'usage' | 'resource'>;
};

const USAGE_PAUSE: UsageVerdictName[] = ['NO-SPAWN', 'STOP-WORKERS', 'PACE-WAIT', 'STOP-CAMPAIGN', 'SKIP'];

/** The tokens term: null when usage was not read, or when its verdict is a stop (`stopReason`) or a stop for new issues only, which `planWave` holds one by one: the 0 they carry is no size to grow from. */
const tokensFit = (usage: UsageVerdict | null | undefined, parallelMax: number): number | null => {
  if (!usage || usage.verdict === 'NO-NEW-STARTS' || USAGE_PAUSE.includes(usage.verdict)) return null;
  if (usage.verdict === 'unavailable') return usage.fit === undefined && usage.workers < parallelMax ? usage.workers : null;
  return usage.fit ?? usage.workers;
};

/** The pause a gate asks for, as a sentence; null when workers may start. */
const stopReason = ({ pace, usage, ghBudget }: WaveInput): string | null => {
  if (pace?.verdict === 'STOP-NEW') return `pace gate STOP-NEW${pace.reasons[0] ? `: ${pace.reasons[0]}` : ''}`;
  if (usage && USAGE_PAUSE.includes(usage.verdict)) return `usage ${usage.verdict}${usage.reasons[0] ? `: ${usage.reasons[0]}` : ''}`;
  return ghBudget?.verdict === 'stop' ? 'no forge API calls left' : null;
};

/** Affinity grouping budgets: effective `milestone` mode, or a `batch` orchestrator session. A batch lot uses `batch_max_issues` (hard ceiling 10). */
function groupingSizing(input: WaveInput): PrSizing | undefined {
  if (!input.sizing) return undefined;
  const milestone = resolveEffectiveMode(input.sizing).effective === 'milestone';
  const batch = input.session !== undefined && sessionRequestsAffinityGroups(input.session);
  if (!milestone && !batch) return undefined;
  if (batch && input.session !== undefined) {
    return { ...input.sizing, max_issues: Math.min(PR_SIZING_HARD_CEILINGS.max_issues, input.session.batch_max_issues) };
  }
  return input.sizing;
}

const holdsStamp = (i: QueueIssue): boolean => Boolean(i.dispatch) && !isDone(i);
const noPr = (i: QueueIssue): boolean => typeof i.pr !== 'number';
/** Facts that were never read count as open. */
const hasOpenPr = (i: QueueIssue): boolean => !noPr(i) && (i.pr_facts?.state ?? 'open') === 'open';
const liveIn = (c: WaveInput['campaigns'][number]): number => Object.entries(c.issues).filter(([key, i]) => holdsStamp(i) && !c.otherHolders?.includes(key)).length;
/** The workers of this holder that run now, over every campaign. */
export const liveWorkers = (campaigns: WaveInput['campaigns']): number => campaigns.reduce((n, c) => n + liveIn(c), 0);

/** An issue with the paths and the migration slot of the others in its lot. */
const withLot = (issue: QueueIssue, others: QueueIssue[]): QueueIssue => {
  const all = [issue, ...others];
  return { ...issue, touch_paths: all.flatMap((i) => i.touch_paths ?? []), migration_slot: all.some((i) => i.migration_slot) };
};

/** Whether every issue of a unit names paths somebody narrowed (`narrowPaths`). */
export const hasKnownPaths = (c: WaveInput['campaigns'][number], members: number[]): boolean =>
  members.every((n) => narrowPaths(c.issues[String(n)]?.touch_paths ?? [], c.defaultTouchPaths));

/**
 * One wave: the gates, then the fill. `slots` is `decideScale`'s capacity less the live dispatch stamps of every
 * campaign; a pause verdict (`stop` included) gives 0 and keeps the
 * merge actions. Fill order: actions (no slot), then per repo drain units, continuing units, new units, each in
 * `orderReady` order; between repos `nextRepo` gives out each slot. A heavy step needs a test slot and is deferred
 * while the resource gate defers. Overlap, migration and hot-file holds compare only units of the same repo and name
 * the blocking peer (`repo#N`) in the hold's `detail`.
 */
export function planWave(input: WaveInput): WavePlan {
  const { campaigns, parallelMax, pace, usage, resource, ghBudget, verdictFor } = input;
  const skipped = new Set(input.skip ?? []);
  const live = liveWorkers(campaigns);
  const stop = stopReason(input);
  const pause = stop !== null;
  const lightOnly = resource?.verdict === 'defer';
  const noNewStarts = usage?.verdict === 'NO-NEW-STARTS';

  const actions: WavePlan['actions'] = [];
  const held: WaveHold[] = [];
  const cands: Array<{ unit: WaveUnit; issue: QueueIssue; hot: string[] }> = [];
  for (const c of campaigns) {
    const ref = (n: number): Ref => ({ id: `${c.repo}#${n}`, repo: c.repo, issue: n });
    const hold = (n: number, reason: string, detail?: string[]) => held.push({ id: ref(n).id, issue: n, reason, ...(detail ? { detail } : {}) });
    for (const h of heldOf(c.issues, c.ownerGateLabel)) hold(h.issue, h.reason);
    const p0 = Object.keys(c.issues).map(Number).filter((n) => c.issues[String(n)].labels?.includes(OPEN_PR_CAP_EXEMPT_LABEL));
    const waiting = waitingOnMilestones(c.issues, c.initiatives ?? {}, [...trunkFixIssues(c.issues), ...p0]);
    for (const n of orderReady(c.issues, c.userQueueOrder, c.ownerGateLabel)) {
      if (skipped.has(ref(n).id)) continue;
      const peer = c.peerClaims?.[String(n)];
      if (peer) {
        hold(n, 'peer-claim', [peer]);
        continue;
      }
      const issue = c.issues[String(n)];
      const step = drainStep(issue);
      const carrier = prCarrier(c.issues, n);
      if (carrier !== null) hold(n, 'grouped', [ref(carrier).id]);
      else if (step?.kind === 'action') actions.push({ ...ref(n), action: step.action });
      else if (step?.kind === 'worker') cands.push({ unit: { ...ref(n), kind: 'drain', step: step.step, weight: step.weight, chain: [step.step] }, issue, hot: c.hotFiles ?? [] });
      else if (unmetDependencies(issue, c.issues).length) hold(n, 'unmet-dependency', unmetDependencies(issue, c.issues).map((d) => ref(d).id));
      else {
        const chain = chainFor(issue.route, issue.kind, issue.design_approved);
        const next = stepAfterPhase(chain.steps, issue.phase);
        const kind = issue.phase === undefined || issue.phase === 'handle' ? 'new' : 'continue';
        if (chain.park) hold(n, 'park', [chain.park]);
        else if (!issue.pareto) hold(n, 'unscored');
        else if (!next) hold(n, 'no-next-step');
        else if (kind === 'new' && noNewStarts) hold(n, 'no-new-starts');
        else if (kind === 'new' && waiting.has(n)) hold(n, 'milestone-dependency', waiting.get(n));
        else cands.push({ unit: { ...ref(n), kind, step: next, weight: STEP_WEIGHT[next], chain: chain.steps }, issue, hot: c.hotFiles ?? [] });
      }
    }
  }
  type Cand = (typeof cands)[number];
  // While a part of a recorded lot is at work, skipped or has its pull request open, the rest waits for it instead of becoming a second lot.
  for (const c of input.strictLots ? campaigns : []) {
    const busy = (n: number): boolean => {
      const i = c.issues[String(n)];
      return i !== undefined && !isDone(i) && (holdsStamp(i) || hasOpenPr(i) || c.peerClaims?.[String(n)] !== undefined || skipped.has(`${c.repo}#${n}`));
    };
    for (const x of cands.filter((y) => y.unit.repo === c.repo && y.unit.kind !== 'drain')) {
      const other = x.issue.group_members?.find((n) => n !== x.unit.issue && busy(n));
      if (other === undefined) continue;
      cands.splice(cands.indexOf(x), 1);
      held.push({ id: x.unit.id, issue: x.unit.issue, reason: 'grouped', detail: [`${c.repo}#${other}`] });
    }
  }
  // Folds `rest` into `lead`'s unit: the unit lists every member, claims their union of paths and holds the rest `grouped`.
  const absorb = (c: WaveInput['campaigns'][number], lead: Cand, members: number[]) => {
    const rest = members.map((m) => c.issues[String(m)]);
    lead.unit.members = members;
    lead.issue = withLot(lead.issue, rest.slice(1));
    for (const m of members.slice(1)) {
      cands.splice(cands.findIndex((x) => x.unit.repo === c.repo && x.unit.issue === m), 1);
      held.push({ id: `${c.repo}#${m}`, issue: m, reason: 'grouped', detail: [lead.unit.id] });
    }
  };
  const shapeOf = (x: Cand): string => `${x.unit.kind}:${x.unit.step}:${x.unit.chain.join()}`;
  // One unit out of the milestone members `mine`, led by the first; a member at another step or on another route waits.
  const team = (c: WaveInput['campaigns'][number], mine: Cand[]) => {
    if (mine.length < 2) return;
    const lead = mine[0];
    const same = (x: Cand) => shapeOf(x) === shapeOf(lead);
    const members = mine.filter(same);
    if (members.length >= 2) absorb(c, lead, members.map((x) => x.unit.issue));
    for (const x of mine.filter((y) => !same(y))) mismatch(x, lead);
  };
  const mismatch = (x: Cand, lead: Cand) => {
    cands.splice(cands.indexOf(x), 1);
    held.push({ id: x.unit.id, issue: x.unit.issue, reason: 'milestone-mismatch', detail: [lead.unit.id] });
  };
  const zonesOf = (c: WaveInput['campaigns'][number]): SoloZones => ({ solo_paths: c.soloPaths ?? input.sizing?.solo_paths ?? [], defaultTouchPaths: c.defaultTouchPaths });
  // Takes out of a milestone what cannot share its unit. A risky member that was already planned with others stays with those, whose plan covers it, and with nobody else.
  const sharedPart = (c: WaveInput['campaigns'][number], all: Cand[]): Cand[] => {
    const able = all.filter((x) => x.issue.group_demoted !== true);
    const risky = able.filter((x) => needsOwnPr(x.issue, c.issues, zonesOf(c)));
    const groups = new Set(risky.flatMap((x) => x.issue.group_id ?? []));
    for (const id of groups) team(c, able.filter((x) => x.issue.group_id === id));
    return able.filter((x) => !risky.includes(x) && !(x.issue.group_id !== undefined && groups.has(x.issue.group_id)));
  };
  // With auto-scaling, the issues of a milestone nobody started yet, as they were before they were teamed (`splitMilestones`).
  const unstarted: Array<{ c: WaveInput['campaigns'][number]; fresh: Cand[]; begun: number[] }> = [];
  // Continuing members that were planned alone or in another group: a plan covers its own members, so they are not grouped again.
  const apart = new Set<string>();
  const milestoneDrops: NonNullable<WavePlan['milestoneDrops']> = [];
  for (const c of campaigns) {
    if (!c.initiatives) continue;
    const probe = {
      done: isDone,
      foreign: (i: QueueIssue) => { const s = drainStep(i); return s ? s.kind === 'held' && s.reason === 'foreign' : i.status === 'ready' && readyHold(i) === 'foreign'; },
      candidate: isCandidate,
    };
    for (const m of milestoneUnits(c.issues, c.initiatives, probe)) {
      for (const d of m.drops) milestoneDrops.push({ repo: c.repo, initiative: m.initiative, milestone: m.milestone, ...d });
      const all = m.candidates.map((n) => cands.find((x) => x.unit.repo === c.repo && x.unit.issue === n && x.unit.kind !== 'drain')).filter((x): x is Cand => x !== undefined).sort((a, b) => a.unit.issue - b.unit.issue);
      const mine = sharedPart(c, all);
      if (!input.scaling) {
        team(c, mine);
        continue;
      }
      const begun = mine.filter((x) => x.unit.kind === 'continue');
      const fresh = mine.filter((x) => x.unit.kind === 'new');
      for (const x of begun) apart.add(x.unit.id);
      for (const group of Map.groupBy(begun, (x) => x.issue.group_id ?? x.unit.id).values()) team(c, group);
      if (fresh.length) unstarted.push({ c, fresh: fresh.map((x) => ({ ...x, unit: { ...x.unit } })), begun: begun.map((x) => x.unit.issue) });
      if (begun.length) for (const x of fresh) mismatch(x, begun[0]);
      else team(c, fresh);
    }
  }
  const grouping = groupingSizing(input);
  if (grouping) {
    for (const c of campaigns) {
      const mine = cands.filter((x) => x.unit.repo === c.repo && x.unit.kind !== 'drain' && !x.unit.members && !apart.has(x.unit.id));
      const keys = new Set(mine.map((x) => `${x.unit.kind}:${x.unit.step}`));
      for (const key of keys) {
        const same = mine.filter((x) => `${x.unit.kind}:${x.unit.step}` === key);
        if (input.strictLots && same[0].unit.kind === 'continue') {
          for (const lot of Map.groupBy(same, (x) => x.issue.group_id ?? x.unit.id).values()) {
            const members = lot.map((x) => x.unit.issue).sort((a, b) => a - b);
            const lead = lot.find((x) => x.unit.issue === (x.issue.group_lead ?? members[0])) ?? lot.find((x) => x.unit.issue === members[0])!;
            if (members.length >= 2) absorb(c, lead, [lead.unit.issue, ...members.filter((n) => n !== lead.unit.issue)]);
          }
          continue;
        }
        for (const g of proposeGroups(c.issues, { ...grouping, solo_paths: zonesOf(c).solo_paths }, same.map((x) => x.unit.issue), { defaultTouchPaths: c.defaultTouchPaths })) {
          if (g.members.length >= 2) absorb(c, same.find((x) => x.unit.issue === g.lead)!, g.members);
        }
      }
    }
  }
  const missingGates = cands.some((x) => x.unit.weight === 'heavy')
    ? (['pace', 'usage', 'resource'] as const).filter((g) => !input[g])
    : [];

  const verdicts = new Map<string, { ok: boolean; reasons: string[] } | undefined>();
  const verdictOf = (u: WaveUnit) => {
    if (!verdicts.has(u.id)) verdicts.set(u.id, verdictFor?.(u.repo, u.issue));
    return verdicts.get(u.id);
  };
  /** The pull requests a repo has open and the owner does not hold, plus one per unit at work that has none yet. */
  const pullRequestsOf = ({ issues, heldPrs = [] }: WaveInput['campaigns'][number]): number => {
    const left = Object.entries(issues).filter(([, i]) => !isDone(i));
    const open = new Set(left.filter(([, i]) => hasOpenPr(i) && !heldPrs.includes(i.pr as number)).map(([, i]) => i.pr));
    return open.size + new Set(left.filter(([, i]) => noPr(i) && holdsStamp(i)).map(([key, i]) => i.group_id ?? key)).size;
  };
  const urgent = (issues: Issues, u: WaveUnit): boolean => (u.members ?? [u.issue]).some((n) => issues[String(n)]?.labels?.includes(OPEN_PR_CAP_EXEMPT_LABEL));
  /** What a unit at work claims. With `strictLots` that is its whole lot and every issue of its pull request, and a peer's claim counts as a step that writes code: its step is not known here. */
  const atWork = (c: WaveInput['campaigns'][number], n: number, issue: QueueIssue) => {
    const sameUnit = (m: number, i: QueueIssue): boolean => m !== n && !isDone(i) && (issue.group_members?.includes(m) || (!noPr(issue) && i.pr === issue.pr));
    const lot = input.strictLots ? Object.entries(c.issues).filter(([key, i]) => sameUnit(Number(key), i)).map(([key]) => Number(key)) : [];
    return {
      id: `${c.repo}#${n}`,
      issue: lot.length ? withLot(issue, lot.map((m) => c.issues[String(m)])) : issue,
      writes: issue.dispatch ? writesCode(issue.dispatch.step) : true,
      known: hasKnownPaths(c, [n, ...lot]),
    };
  };
  const fill = (slots: number, testSlots: number, lightOnly: boolean, wants: Map<string, number> = new Map()) => {
    const units: WaveUnit[] = [];
    const held: WaveHold[] = [];
    const deferred: WavePlan['deferred'] = [];
    const claimed = new Map(campaigns.map((c) => [c.repo, Object.entries(c.issues).filter(([key, i]) => holdsStamp(i) || (input.strictLots && !isDone(i) && c.peerClaims?.[key] !== undefined)).map(([key, issue]) => atWork(c, Number(key), issue))]));
    const lines = campaigns.map((c) => ({
      c,
      queue: (['drain', 'continue', 'new'] as const).flatMap((kind) => cands.filter((x) => x.unit.repo === c.repo && x.unit.kind === kind)),
      running: liveIn(c),
      pullRequests: pullRequestsOf(c),
    }));
    const waitingLine = () => {
      const open = lines.filter((l) => l.queue.length);
      const repo = nextRepo(open.map((l) => ({ repo: l.c.repo, running: l.running, wants: wants.get(l.c.repo) ?? 0, drain: l.queue[0].unit.kind === 'drain', lastServed: l.c.lastServed ?? 0 })));
      return open.find((l) => l.c.repo === repo);
    };
    let heavy = 0;
    for (let line = waitingLine(); line; line = waitingLine()) {
      // The repo's turn lasts until one of its units takes the slot, or would have.
      const before = line.running;
      while (line.running === before && line.queue.length) {
        const { unit, issue, hot } = line.queue.shift()!;
        const kind = unit.kind;
        const cap = line.c.openPrCap;
        const hold = (reason: string, detail?: string[]) => held.push({ id: unit.id, issue: unit.issue, reason, ...(detail ? { detail } : {}) });
        const paths = issue.touch_paths ?? [];
        const peers = kind === 'drain' ? [] : claimed.get(unit.repo)!;
        const overlap = paths.length ? peers.find((o) => o.issue.touch_paths && touchPathsOverlap(paths, o.issue.touch_paths)) : undefined;
        const migration = issue.migration_slot ? peers.find((o) => o.issue.migration_slot) : undefined;
        const hotPeer = paths.length && globsMatchFiles(paths, hot) ? peers.find((o) => o.issue.touch_paths && globsMatchFiles(o.issue.touch_paths, hot)) : undefined;
        const writes = writesCode(unit.step);
        const known = hasKnownPaths(line.c, unit.members ?? [unit.issue]);
        const unknown = input.strictLots && writes ? peers.find((o) => o.writes && !(known && o.known)) : undefined;
        if (units.length >= slots) {
          hold('no-slot');
          line.running++;
        } else if (kind === 'new' && cap !== undefined && line.pullRequests >= cap && !urgent(line.c.issues, unit)) hold('open-pr-cap', [`${line.pullRequests} of ${cap} pull requests open or on the way`]);
        else if (overlap) hold('overlap', [overlap.id]);
        else if (migration) hold('migration-slot', [migration.id]);
        else if (hotPeer) hold('hot-file', [hotPeer.id]);
        else if (unknown) hold('unknown-paths', [unknown.id]);
        else {
          const verdict = unit.step === 'implement' || unit.step === 'implement-docs' ? verdictOf(unit) : undefined;
          if (verdict && !verdict.ok) hold('dispatch-refused', verdict.reasons);
          else if (unit.weight === 'heavy' && (lightOnly || heavy >= testSlots)) deferred.push({ id: unit.id, issue: unit.issue, step: unit.step, reason: lightOnly ? 'resource-defer' : 'test-slots' });
          else {
            if (unit.weight === 'heavy') heavy++;
            if (noPr(issue)) line.pullRequests++;
            line.running++;
            units.push(unit);
            claimed.get(unit.repo)!.push(unit.members ? { id: unit.id, issue, writes, known } : { ...atWork(line.c, unit.issue, issue), writes });
          }
        }
      }
    }
    return { units, held, deferred, heavy, prRoom: (repo: string) => { const l = lines.find((x) => x.c.repo === repo)!; return (l.c.openPrCap ?? Number.POSITIVE_INFINITY) - l.pullRequests; } };
  };
  /** The units that could start with no limit, in total and with the live ones per repo. */
  const demand = () => {
    const units = fill(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, false).units;
    return { ready: units.length, wants: new Map(campaigns.map((c) => [c.repo, liveIn(c) + units.filter((u) => u.repo === c.repo).length])) };
  };
  /**
   * Gives slots nothing else can use to parts of a milestone that do not touch the rest of it (`disjointParts`). Only issues
   * nobody started: a plan covers every member of its unit. True when a part was cut off.
   */
  const splitMilestones = (wave: ReturnType<typeof fill>, slots: number, testSlots: number): boolean => {
    let free = slots - wave.units.length;
    let freeHeavy = lightOnly ? 0 : testSlots - wave.heavy;
    const prRoom = new Map(campaigns.map((c) => [c.repo, wave.prRoom(c.repo)]));
    let split = false;
    for (const { c, fresh, begun } of unstarted) {
      const numbers = fresh.map((x) => x.unit.issue);
      // Milestone mode may have grouped one of them with an issue from outside: that unit is not this milestone's to cut.
      const grouped = cands.some((x) => x.unit.repo === c.repo && x.unit.members?.some((n) => numbers.includes(n)) && !x.unit.members.every((n) => numbers.includes(n)));
      if (grouped) continue;
      const parts = disjointParts(c.issues, [...begun, ...numbers], { begun, defaultTouchPaths: c.defaultTouchPaths, hotFiles: c.hotFiles }).slice(1);
      // Members the milestone's unit already had lead their part, so none of them now waits for one on another route.
      const had = (x: Cand): boolean => !begun.length && shapeOf(x) === shapeOf(fresh[0]);
      const cut = parts.map((p) => fresh.filter((x) => p.includes(x.unit.issue))).map((p) => [...p.filter(had), ...p.filter((x) => !had(x))]).filter((p) => {
        const isHeavy = p[0].unit.weight === 'heavy';
        if (free < 1 || prRoom.get(c.repo)! < 1 || (isHeavy && freeHeavy < 1)) return false;
        free--;
        prRoom.set(c.repo, prRoom.get(c.repo)! - 1);
        if (isHeavy) freeHeavy--;
        return true;
      });
      if (!cut.length) continue;
      split = true;
      const gone = cut.flat();
      const stay = fresh.filter((x) => !gone.includes(x));
      const back = begun.length ? gone : fresh;
      // A part ranks right behind its milestone, so a lower issue the whole milestone held back does not pass it.
      let next = cands.length;
      for (const x of back) {
        const row = held.findIndex((h) => h.id === x.unit.id && (h.reason === 'grouped' || h.reason === 'milestone-mismatch'));
        if (row !== -1) held.splice(row, 1);
        const at = cands.findIndex((y) => y.unit.id === x.unit.id);
        if (at === -1) cands.splice(next++, 0, x);
        else {
          cands[at] = x;
          next = at + 1;
        }
      }
      if (!begun.length) team(c, stay);
      for (const part of cut) team(c, part);
    }
    return split;
  };

  const sized = (ready: number) => decideScale({
    live,
    ready,
    parallel_max: parallelMax,
    scaling: input.scaling ?? null,
    ceiling: input.ceiling ?? null,
    previous: input.previousScale ?? null,
    tokens_fit: tokensFit(usage, parallelMax),
    pace: pace?.verdict === 'THROTTLE' ? 'throttle' : 'ok',
    forge_api: ghBudget?.verdict === 'back-off' ? 'back-off' : 'ok',
    stop,
    host: resource?.host ?? null,
    ci: usage?.ci ?? null,
    free_slots: usage?.free_slots ?? null,
  });
  let { ready, wants } = demand();
  let scale = sized(ready);
  const slots = pause ? 0 : Math.max(0, scale.capacity - live);
  // With auto-scaling the gate was asked before the size of the wave was known, so only a verdict that cuts is a limit.
  const uncut = Boolean(input.scaling) && (resource?.verdict === 'go' || resource?.verdict === 'unavailable');
  const testSlots = resource && !uncut ? Math.min(slots, resource.batch_size) : slots;
  let wave = fill(slots, testSlots, lightOnly, wants);
  if (splitMilestones(wave, slots, testSlots)) {
    ({ ready, wants } = demand());
    scale = sized(ready);
    wave = fill(slots, testSlots, lightOnly, wants);
  }
  const { units, deferred } = wave;
  held.push(...wave.held);
  const stopped = held.some((h) => h.reason === 'no-slot' || h.reason === 'no-new-starts');
  const still = !pause && !live && !stopped && !units.length && !actions.length && !deferred.length;
  const left = campaigns.flatMap((c) => Object.values(c.issues).filter((i) => !isDone(i)));
  // With `strictLots` a peer's claim also holds work under other reasons, which name the claimed issue.
  const claimedByPeer = new Set(input.strictLots ? campaigns.flatMap((c) => Object.keys(c.peerClaims ?? {}).map((n) => `${c.repo}#${n}`)) : []);
  const rest = !left.length ? 'empty' : held.some((h) => h.reason === 'awaiting-ci') ? 'wait-ci' : left.some((i) => FOREIGN_HOLD.test(i.notes ?? '')) || held.some((h) => h.reason === 'peer-claim' || h.detail?.some((d) => claimedByPeer.has(d))) ? 'wait-foreign' : 'parked';
  return { actions, units, held, deferred, slots, scale, testSlots, lightOnly, noNewStarts, pause, idle: !pause && slots > 0 && units.length === 0, ...(still ? { rest } : {}), ...(milestoneDrops.length ? { milestoneDrops } : {}), missingGates };
}

/**
 * Drain-first check of a proposed spawn batch: the new issues it holds (`offenders`) while an own
 * open PR that needs a worker is left out (`skipped`). `lightOnly` is the resource-gate `defer`
 * case, where only light worker steps count as spawnable. `peerClaims` are the units a live peer holds: they cannot be spawned, so they are never `skipped`. `ok` is false only when both are non-empty.
 */
export function checkBatch(
  issues: Issues,
  batch: number[],
  lightOnly = false,
  peerClaims: Record<string, string> = {},
): { ok: boolean; offenders: number[]; skipped: number[] } {
  const inBatch = new Set(batch);
  const offenders = batch.filter((n) => !drainStep(issues[String(n)] ?? {}));
  const skipped = orderReady(issues).filter((n) => {
    const step = drainStep(issues[String(n)]);
    return step?.kind === 'worker' && (!lightOnly || step.weight === 'light') && !inBatch.has(n) && peerClaims[String(n)] === undefined && prCarrier(issues, n) === null;
  });
  return { ok: !(offenders.length && skipped.length), offenders, skipped };
}
