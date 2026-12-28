import { unmetDependencies } from './queue.ts';
import { awaitsAcceptance } from '../author-trust.ts';
import { laneOfLabel, ownLanes } from '../lane.ts';
import { ownerGateBlock } from './owner-gate-block.ts';
import { isPeerHold } from '../peer-campaigns.ts';
import type { BlockedClassKind, IssueRow, QueueIssue } from './types.ts';

// Shared by report.ts (the page and `--data`/`--json` feed) and dashboard.ts (the text view). It sits
// below both: report.ts imports dashboard.ts, so the classifier cannot live in either of them.

/** Blocked-Iteration escalation note (checkpoint-protocol.md § Blocked-Iteration Counter). */
const ESCALATED_PREFIX = 'blocked-escalated:';

/** The note of an issue on a merge-order cycle (`merge-gate.md` § 2): the owner picks the edge to break. */
export const MERGE_ORDER_CYCLE = /merge-order cycle with #(\d+)/;

export const MERGE_ORDER_CYCLE_WAIT = 'merge-order-cycle';

/** What an entry waits on while its issue is not accepted (`author-trust.ts`), whatever else its note says. */
export const ACCEPTANCE_WAIT = 'awaiting-acceptance';

/** Someone else is already on the item: the investigator, or the orchestrator that runs the refused gate again. Whoever set the note clears it. */
export const BEING_RESOLVED = /^(?:investigator-escalated|dispatch-refused)\b/;

/** Default label name for owner-gated issues when `decisions.owner_gate.pending_label` is unset. */
export const DEFAULT_OWNER_GATE_LABEL = 'needs-owner';

/** The configured `decisions.owner_gate.pending_label`, or null when the campaign config names none. */
export function ownerPendingLabelOf(config: unknown): string | null {
  const block = ownerGateBlock(config);
  const label = block && typeof block === 'object' ? (block as { pending_label?: unknown }).pending_label : undefined;
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : null;
}

/** `ownerPendingLabelOf`, falling back to `needs-owner`. */
export const ownerGateLabelOf = (config: unknown): string => ownerPendingLabelOf(config) ?? DEFAULT_OWNER_GATE_LABEL;

/**
 * The issue labels that hold an entry for the owner: a configured `decisions.owner_gate.pending_label`
 * plus `decisions.owner_gate.hold_labels`. Never the default `needs-owner`, which is also the campaign
 * park label: the campaign never removes it, so an unblocked entry still carrying it must not stay held.
 */
export function ownerHoldLabelsOf(config: unknown): string[] {
  const block = ownerGateBlock(config) as { hold_labels?: unknown } | null | undefined;
  const named = [ownerPendingLabelOf(config), ...(Array.isArray(block?.hold_labels) ? block.hold_labels : [])];
  return [...new Set(named.flatMap((l) => (typeof l === 'string' && l.trim() !== '' ? [l.trim()] : [])))];
}

/** One label or several; null or an empty list holds nothing. */
export type HoldLabels = string | readonly string[] | null;

/** The first of `holds` the entry carries. */
export const holdingLabelOf = (issue: QueueIssue, holds: HoldLabels): string | undefined =>
  (typeof holds === 'string' ? [holds] : (holds ?? [])).find((label) => (issue.labels ?? []).includes(label));

export type WaitReason = { waitsOn: string; owner: boolean };

export function waitReason(
  issue: QueueIssue,
  issues: Record<string, QueueIssue>,
  ownerGateLabel: HoldLabels = DEFAULT_OWNER_GATE_LABEL,
): WaitReason {
  if (awaitsAcceptance(issue)) return { waitsOn: ACCEPTANCE_WAIT, owner: true };
  const notes = (issue.notes ?? '').trim();
  const token = (notes.split(/\s/)[0] ?? '').replace(/:$/, '');
  if (token.startsWith('awaiting-')) return { waitsOn: token, owner: true };
  if (notes.startsWith(ESCALATED_PREFIX)) return { waitsOn: 'blocked-escalated', owner: true };
  if (MERGE_ORDER_CYCLE.test(notes)) return { waitsOn: MERGE_ORDER_CYCLE_WAIT, owner: true };
  const holding = holdingLabelOf(issue, ownerGateLabel);
  if (holding) return { waitsOn: holding, owner: true };
  if (notes.startsWith('merge-conflict-semantic')) return { waitsOn: 'merge-conflict', owner: false };
  if (/overlap with #\d+/.test(notes)) return { waitsOn: 'overlap', owner: false };
  return { waitsOn: unmetDependencies(issue, issues).length ? 'dependency' : 'other', owner: false };
}

/** The first `in-progress:*` / `agent:*` label naming a lane other than the campaign's own, or null. Without a lane the own set is the legacy `claude` and `blackhole`. */
export function foreignLaneLabel(labels: readonly string[], lane?: string | null): string | null {
  const own = ownLanes(lane);
  return (
    labels.find((label) => {
      const named = laneOfLabel(label);
      return named !== null && !own.has(named);
    }) ?? null
  );
}

/** A branch of the campaign's own lanes: the configured `lane/…`, or the legacy `claude/…` and `blackhole/…` when no lane is set (V-BRANCH-03). Every other branch, a fork's `patch-1` included, is someone else's. */
export function isOwnLaneBranch(branch: string, lane?: string | null): boolean {
  const prefix = /^([^/]+)\//.exec(branch)?.[1];
  return prefix != null && ownLanes(lane).has(prefix);
}

function inForeignLane(issue: QueueIssue, lane?: string | null): boolean {
  return foreignLaneLabel(issue.labels ?? [], lane) !== null;
}

// Display order: the campaign's own waits first, another lane's last (not the campaign's work).
export const BLOCKED_CLASS_LABELS: [BlockedClassKind, string][] = [
  ['tracking_issue', 'Tracking issue'],
  ['dependency', 'Dependency / upstream'],
  ['merge_conflict', 'Merge conflict'],
  ['overlap', 'Overlapping issue'],
  ['sequenced_phase', 'Sequenced phase'],
  ['other', 'Other'],
  ['another_lane', 'Another lane'],
];

/** The one classifier for a blocked non-owner issue. First match wins: lane or peer session, tracking, sequence, dependency. */
export function classifyBlocked(
  issue: QueueIssue,
  issues: Record<string, QueueIssue>,
  lane?: string | null,
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): BlockedClassKind {
  if (inForeignLane(issue, lane) || isPeerHold(issue.notes)) return 'another_lane';
  const notes = issue.notes ?? '';
  if (/\btracking issue\b/i.test(notes)) return 'tracking_issue';
  if (/\bin sequence\b/i.test(notes)) return 'sequenced_phase';
  const waits = waitReason(issue, issues, ownerGateLabel).waitsOn;
  if (waits === 'merge-conflict') return 'merge_conflict';
  if (waits === 'overlap') return 'overlap';
  if (waits === 'dependency' || /^(?:dependency|upstream)\b|\bupstream\b|\bdepends on\b/i.test(notes.trim())) {
    return 'dependency';
  }
  return 'other';
}

export type BlockedRowGroup = { kind: BlockedClassKind; label: string; rows: IssueRow[] };

/** Non-owner blocked rows grouped by reason class, in display order; empty classes are left out. */
export function groupBlockedRows(
  blocked: IssueRow[],
  issues: Record<string, QueueIssue>,
  lane?: string | null,
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): BlockedRowGroup[] {
  const byKind = new Map<BlockedClassKind, IssueRow[]>();
  for (const row of blocked) {
    if (waitReason(row.issue, issues, ownerGateLabel).owner) continue;
    const kind = classifyBlocked(row.issue, issues, lane, ownerGateLabel);
    byKind.set(kind, [...(byKind.get(kind) ?? []), row]);
  }
  return BLOCKED_CLASS_LABELS.filter(([kind]) => byKind.has(kind)).map(([kind, label]) => ({
    kind,
    label,
    rows: byKind.get(kind) ?? [],
  }));
}

/** How many issue numbers a class line names before "and N more". */
export const CLASS_PREVIEW = 3;

export function classPreview<T>(items: T[], count: number): { first: T[]; more: number } {
  return { first: items.slice(0, CLASS_PREVIEW), more: Math.max(0, count - CLASS_PREVIEW) };
}
