import { DONE_STATUSES } from './queue.ts';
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

/** The issues of the merge-order cycle that `start` is on, lowest first: each note names the next one. Empty when its note names none. */
export function cycleMembers(start: number, issues: Record<string, QueueIssue>): number[] {
  const members = new Set<number>();
  let at = start;
  while (!members.has(at)) {
    const next = MERGE_ORDER_CYCLE.exec(issues[String(at)]?.notes ?? '')?.[1];
    if (next === undefined && members.size === 0) return [];
    members.add(at);
    if (next !== undefined) at = Number(next);
  }
  return [...members].sort((a, b) => a - b);
}

/** Default label name for owner-gated issues when `decisions.owner_gate.pending_label` is unset. */
export const DEFAULT_OWNER_GATE_LABEL = 'needs-owner';

/** Resolves `decisions.owner_gate.pending_label` from campaign config, falling back to `needs-owner`. */
export function ownerGateLabelOf(config: unknown): string {
  const block = ownerGateBlock(config);
  const label = block && typeof block === 'object' ? (block as { pending_label?: unknown }).pending_label : undefined;
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : DEFAULT_OWNER_GATE_LABEL;
}

/**
 * The label that holds a `ready` entry as owner-gated: only a `decisions.owner_gate.pending_label`
 * the consumer configured. The default `needs-owner` is also the campaign park label, which the
 * campaign never removes, so an unblocked entry still carrying it must not stay held.
 */
export function ownerGateHoldLabelOf(config: unknown): string | null {
  const block = ownerGateBlock(config);
  const label = block && typeof block === 'object' ? (block as { pending_label?: unknown }).pending_label : undefined;
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : null;
}

export type WaitReason = { waitsOn: string; owner: boolean };

export function waitReason(
  issue: QueueIssue,
  issues: Record<string, QueueIssue>,
  ownerGateLabel: string | null = DEFAULT_OWNER_GATE_LABEL,
): WaitReason {
  const notes = (issue.notes ?? '').trim();
  const token = (notes.split(/\s/)[0] ?? '').replace(/:$/, '');
  if (token.startsWith('awaiting-')) return { waitsOn: token, owner: true };
  if (notes.startsWith(ESCALATED_PREFIX)) return { waitsOn: 'blocked-escalated', owner: true };
  if (MERGE_ORDER_CYCLE.test(notes)) return { waitsOn: MERGE_ORDER_CYCLE_WAIT, owner: true };
  if (ownerGateLabel && (issue.labels ?? []).includes(ownerGateLabel)) {
    return { waitsOn: ownerGateLabel, owner: true };
  }
  if (notes.startsWith('merge-conflict-semantic')) return { waitsOn: 'merge-conflict', owner: false };
  if (/overlap with #\d+/.test(notes)) return { waitsOn: 'overlap', owner: false };
  const unmet = (issue.depends_on ?? []).some((d) => {
    const dep = issues[String(d)];
    return dep != null && !DONE_STATUSES.includes(dep.status ?? '');
  });
  return { waitsOn: unmet ? 'dependency' : 'other', owner: false };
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
