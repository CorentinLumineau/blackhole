import { awaitsAcceptance } from '../author-trust.ts';
import { listPrs } from '../forge-adapter/github-rest.ts';
import type { ForgePr } from '../forge-adapter/types.ts';
import { approvalGap, type ApprovalGap } from '../merge-gate/pr-readiness.ts';
import { MERGE_ORDER_CYCLE, MERGE_ORDER_CYCLE_WAIT, waitReason } from './blocked-classes.ts';
import { ownerGateBlock } from './owner-gate-block.ts';
import { PARK_REASON, type PendingDecision } from './pending-decisions.ts';
import { ciLimitOf, isSameRepoKey, withoutCiLimit } from './queue.ts';
import type { QueueIssue } from './types.ts';

// The decide round's forge-side decisions (`decision-parking.md` § Decide round): open PRs held by
// the consumer repo's owner gate, and blocked worker returns that carry an owner question. Both are
// read-only and fail-open: a read that fails is reported as unchecked, never as "none waiting".
// Neither is ever written to `pending-decisions.json`; their ids (`PR-<n>`, `BR-<n>`) say where the
// answer goes. The gate's labels are the consumer's (`decisions.owner_gate`, `config-template.md`):
// the plugin knows only that a PR carrying the pending label waits on the owner until the approved one covers its head.

/** The literal the report carries when the gate is configured but its PRs could not be read. */
export const OWNER_GATE_UNCHECKED = 'owner-gated PRs unchecked — forge unavailable';

/** `config.json` `decisions.owner_gate`: the labels the consumer repo's owner gate uses, and the workflow(s) whose run gates a merge (`pr-readiness.ts`). */
export type OwnerGateConfig = { pending_label: string; approved_label: string; gate_workflow?: string; gate_workflows?: string[] };

/**
 * The configured gate, `null` when the block is absent (inert: nothing collected, nothing said), or
 * the reason it is unusable when present but malformed.
 */
export function ownerGateConfig(config: unknown): OwnerGateConfig | null | { invalid: string } {
  const block = ownerGateBlock(config);
  if (block === undefined || block === null) return null;
  const b = block as Record<string, unknown>;
  // `hold_labels` holds issues only (`ownerHoldLabelsOf`): alone it configures no PR gate.
  if (Object.keys(b).join() === 'hold_labels') return null;
  const ok = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
  if (typeof block !== 'object' || !ok(b.pending_label) || !ok(b.approved_label)) {
    return { invalid: 'decisions.owner_gate needs pending_label and approved_label' };
  }
  const out: OwnerGateConfig = { pending_label: b.pending_label.trim(), approved_label: b.approved_label.trim() };
  if (b.gate_workflow !== undefined) {
    if (!ok(b.gate_workflow)) return { invalid: 'decisions.owner_gate.gate_workflow must be a non-empty string' };
    out.gate_workflow = b.gate_workflow.trim();
  }
  if (b.gate_workflows !== undefined) {
    if (!Array.isArray(b.gate_workflows) || b.gate_workflows.length === 0 || b.gate_workflows.some((w) => !ok(w))) {
      return { invalid: 'decisions.owner_gate.gate_workflows must be a non-empty array of non-empty strings' };
    }
    out.gate_workflows = (b.gate_workflows as string[]).map((w) => w.trim());
  }
  return out;
}

export type OwnerGatePr = {
  number: number;
  title: string;
  labels: string[];
  /** The head the question is about, so that a commit pushed before the answer is not approved unseen. */
  head_sha?: string;
  /** Set when the approved label does not cover the current head. */
  approval_gap?: ApprovalGap;
};
export type OwnerGateRead = { status: 'ok'; prs: OwnerGatePr[] } | { status: 'unavailable'; reason: string };
/** Reads the open PRs carrying `gate.pending_label` in `repo`. Sync, so `campaign-record.ts` stays sync. */
export type OwnerGateReader = (repo: { repo?: unknown; forge?: unknown }, gate: OwnerGateConfig) => OwnerGateRead;

/** At most this many open PRs are read; a repo with more is unavailable, never silently truncated. */
const OPEN_PR_LIMIT = 1000;

/** Lists the open PRs of `repo` (`listPrs` in production, a stub in tests). */
export type OpenPrLister = (repo: string) => ForgePr[];

/**
 * Builds a reader over `list`: the open PRs carrying the pending label. Any lister error is unavailable, never a throw.
 * An approval is dated only on a PR that carries both labels, which costs its label history and one read of the head.
 */
export const ownerGateReaderWith =
  (list: OpenPrLister, gapOf: (repo: string, pr: ForgePr, label: string) => ApprovalGap | null = approvalGap): OwnerGateReader =>
  (config, gate) => {
    if (typeof config.repo !== 'string' || !config.repo.includes('/')) return { status: 'unavailable', reason: 'no repo in config.json' };
    const { repo } = config;
    if (config.forge !== undefined && config.forge !== 'github') return { status: 'unavailable', reason: `not read on ${oneLine(String(config.forge))}` };
    try {
      const open = list(repo);
      if (open.length >= OPEN_PR_LIMIT) return { status: 'unavailable', reason: `${OPEN_PR_LIMIT} or more open PRs` };
      const prs = open
        .filter((p) => p.labels?.includes(gate.pending_label))
        .map((p): OwnerGatePr => {
          const gap = p.labels?.includes(gate.approved_label) ? gapOf(repo, p, gate.approved_label) : null;
          return { number: p.number, title: p.title, labels: p.labels ?? [], ...(p.headRefOid ? { head_sha: p.headRefOid } : {}), ...(gap ? { approval_gap: gap } : {}) };
        });
      return { status: 'ok', prs };
    } catch (e) {
      return { status: 'unavailable', reason: oneLine((e instanceof Error ? e.message : String(e)).trim().split('\n')[0]) || 'forge read failed' };
    }
  };

/** GitHub REST through the forge adapter's `listPrs`. Any other forge, or no `repo`, is unavailable without spawning. */
export const systemOwnerGateReader: OwnerGateReader = ownerGateReaderWith((repo) => listPrs(repo, 'open', OPEN_PR_LIMIT));

/** Forge- and queue-derived text is untrusted data: one line, capped, shown as text only (`decision-parking.md` § Decide round). */
const ONE_LINE_MAX = 120;
// Whitespace plus the controls, bidi marks and zero-width characters `\s` misses (NEL, C0/C1, ZW*, LRM/RLM, bidi overrides, BOM).
const LINE_BREAKERS = /[\s\u0085\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2060\u2066-\u2069\u202a-\u202e\u180e\ufeff]+/g;
export const oneLine = (s: string): string => {
  const t = s.replace(LINE_BREAKERS, ' ').trim();
  if (t.length <= ONE_LINE_MAX) return t;
  const cut = t.slice(0, ONE_LINE_MAX - 1);
  // A cut through a surrogate pair leaves a lone high surrogate; drop it so the text stays well-formed.
  return `${cut.isWellFormed() ? cut : cut.slice(0, -1)}…`;
};

/**
 * True when the PR still waits on the owner: it carries the pending label, and not the approved one
 * or one the merge train refuses (`approval_gap`). Who added the label is the consumer repo's
 * merge gate to judge, not the plugin's.
 */
export const awaitsOwner = (pr: OwnerGatePr, gate: OwnerGateConfig): boolean =>
  pr.labels.includes(gate.pending_label) && (!pr.labels.includes(gate.approved_label) || pr.approval_gap !== undefined);

const sameRepo = (issues: Record<string, QueueIssue>): Array<[number, QueueIssue]> =>
  Object.entries(issues)
    .filter(([n]) => isSameRepoKey(n))
    .map(([n, i]) => [Number(n), i]);

/** Queue issues that list any of `items` in `depends_on`. */
const dependents = (queue: Array<[number, QueueIssue]>, items: number[]): number[] =>
  queue.filter(([, i]) => (i.depends_on ?? []).some((d) => items.includes(d))).map(([n]) => n);

const uniqueSorted = (ns: number[]): number[] => [...new Set(ns)].sort((a, b) => a - b);

const GAP_QUESTION: Record<ApprovalGap, string> = {
  stale: ' again? Its approval is older than the head.',
  undated: ' again? Its approval could not be dated against the head.',
};

/**
 * One Approve / Hold question per PR that `awaitsOwner`. It blocks the PR, the queue
 * issues it implements or that stack on it, and the issues that depend on those.
 */
export function ownerGateDecisions(
  prs: OwnerGatePr[],
  gate: OwnerGateConfig,
  issues: Record<string, QueueIssue> | null,
  nowIso: string,
): PendingDecision[] {
  const queue = sameRepo(issues ?? {});
  return prs.filter((pr) => awaitsOwner(pr, gate)).map((pr) => {
    const subject = `PR #${pr.number}`;
    const title = oneLine(pr.title);
    const undated = pr.approval_gap === 'undated';
    const head = pr.head_sha ? `head ${pr.head_sha.slice(0, 9)}` : 'the current head';
    const implementing = queue.filter(([, i]) => i.pr === pr.number || i.stacked_on_pr === pr.number).map(([n]) => n);
    return {
      id: `PR-${pr.number}`,
      question: `Approve owner-gated ${subject}${title ? ` (${title})` : ''}${pr.approval_gap ? GAP_QUESTION[pr.approval_gap] : '?'}`,
      options: [
        {
          label: 'Approve',
          consequence: `the orchestrator ${pr.approval_gap ? `removes ${gate.approved_label} and adds it again` : `adds ${gate.approved_label}`} on ${head} of ${subject}, citing this answer${undated ? '; the merge train still refuses it when the head repository is deleted or closed to its token' : ''}`,
        },
        { label: 'Hold', consequence: `${subject} stays gated; nothing is labelled${undated ? ', and a read that failed only once is not asked again' : ''}` },
      ],
      recommended: undated ? 1 : 0,
      blocks: uniqueSorted([pr.number, ...implementing, ...dependents(queue, implementing)]),
      gate: 'owner-gate',
      created_at: nowIso,
    };
  });
}

/** A question takes four options, and Hold is one of them. */
const CYCLE_OPTIONS = 3;

const cycleOptions = (cycle: number[]): PendingDecision['options'] => [
  ...cycle.slice(0, CYCLE_OPTIONS).map((n) => ({ label: `Merge #${n} first`, consequence: `the orchestrator drops the edge that makes #${n} wait and promotes the issues of the cycle blocked → ready` })),
  { label: 'Hold', consequence: `${cycle.map((n) => `#${n}`).join(', ')} stay blocked` },
];

/** The issues whose cycle notes link them to `start`, lowest first. `next` holds the issue each note names; one with a note of its own that says something else, or none, is not in it. */
function cycleOf(start: number, next: Map<number, number>): number[] {
  const members = new Set([start]);
  for (let size = 0; size !== members.size; ) {
    size = members.size;
    for (const [n, to] of next) if (members.has(n) ? next.has(to) : members.has(to)) members.add(n).add(to);
  }
  return [...members].sort((a, b) => a - b);
}

/**
 * One question per blocked queue issue only the owner can clear (`waitReason(...).owner`: an
 * `awaiting-*` gate, a `blocked-escalated:` note or a merge-order cycle), unless it is already asked: its note is
 * `PARK_REASON`, or a decision in `asked` (parked, or an owner-gated PR) lists it in `blocks`. The issues of one
 * merge-order cycle share a single question, on the lowest of them; one that waits on something else is asked for itself.
 */
export function blockedReturnDecisions(issues: Record<string, QueueIssue> | null, asked: Pick<PendingDecision, 'blocks'>[], nowIso: string, ownerGateLabel?: string): PendingDecision[] {
  const all = issues ?? {};
  const queue = sameRepo(all);
  const parkedItems = new Set(asked.flatMap((d) => d.blocks));
  const askable = queue.filter(([n, i]) => i.status === 'blocked' && !parkedItems.has(n) && !(i.notes ?? '').trim().startsWith(PARK_REASON)
    // The owner answers an audit on the forge; a resumed entry would only run the audit again.
    && i.kind !== 'audit' && waitReason(i, all, ownerGateLabel).owner);
  const next = new Map(askable.filter(([, i]) => waitReason(i, all, ownerGateLabel).waitsOn === MERGE_ORDER_CYCLE_WAIT).map(([n, i]) => [n, Number(MERGE_ORDER_CYCLE.exec(i.notes ?? '')?.[1])]));
  return askable
    .map(([n, i]) => ({ n, i, cycle: next.has(n) ? cycleOf(n, next) : [] }))
    .filter(({ n, cycle }) => !cycle.length || cycle[0] === n)
    .map(({ n, i, cycle }) => {
      const subject = `#${n}`;
      const title = oneLine(i.title ?? '');
      const note = oneLine((i.notes ?? '').replace(/^\s*(awaiting-[\w-]+|blocked-escalated):?\s*/, '')) || oneLine(i.notes ?? '');
      // The note must still name the halt: the marker outlives it, and a later gate on the entry is a plain approval.
      const lowRoi = i.low_roi_asked === true && /\blow ROI\b/.test(i.notes ?? '');
      const unaccepted = awaitsAcceptance(i);
      const limit = ciLimitOf(i.notes);
      const rest = limit && withoutCiLimit(i.notes);
      const after = !rest ? '' : waitReason({ ...i, notes: rest }, all, ownerGateLabel).owner ? `; the other question about ${subject} stays open and is asked next` : `; ${subject} then still waits: ${oneLine(rest)}`;
      return {
        id: `BR-${n}`,
        question: `${subject}${title ? ` (${title})` : ''} waits on you: ${note}`,
        options: cycle.length
          ? cycleOptions(cycle)
          : unaccepted
          ? [
              { label: 'Leave it waiting', consequence: `${subject} stays blocked; nobody reads its text` },
              { label: 'Let it in myself', consequence: `the owner does what the note of ${subject} says, and the next forge sync queues the work; the orchestrator changes nothing itself` },
            ]
          : limit
          ? [
              {
                label: 'More rounds',
                consequence: `the orchestrator records \`settle-review.ts --answer more-rounds\` for PR #${limit.pr ?? i.pr} (review-core.md § Settling a verdict on the same head) and the count starts again at 0${after}`,
              },
              { label: 'Hold', consequence: `${subject} stays blocked` },
            ]
          : lowRoi
          ? [
              { label: 'Keep', consequence: `the orchestrator promotes ${subject} blocked → ready and it is planned anyway` },
              { label: 'Archive', consequence: `the orchestrator closes ${subject}` },
            ]
          : [
              { label: 'Approve', consequence: `the orchestrator resumes ${subject} with this answer and promotes it blocked → ready` },
              { label: 'Hold', consequence: `${subject} stays blocked` },
            ],
        recommended: lowRoi && !unaccepted && !limit ? 1 : 0,
        blocks: uniqueSorted([n, ...cycle, ...dependents(queue, [n, ...cycle])]),
        gate: 'blocked-return',
        created_at: nowIso,
      };
    });
}
