import type { Initiative, QueueIssue, QueueJson } from './campaign-status/types.ts';
import { terminalOf } from './lifecycle.ts';
import { resumed } from './stop-rules.ts';

export type Move =
  | { kind: 'issue'; issue: number; to: string; phase?: string; notes?: string }
  | { kind: 'milestone'; initiative: string; milestone: string; to: string }
  | { kind: 'initiative'; initiative: string; to: string; reason?: string };

export type Moved = { queue: QueueJson; moved: string; from: string };

/**
 * The queue with one entry in its new state and the fields that follow from it: work that leaves `in-flight` loses its
 * dispatch stamp, finished work is in phase `done`, a paused initiative carries its reason. Pure. Whether the move is
 * allowed is for the state write guard, which sees every write.
 */
export function moveEntry(queue: QueueJson, move: Move, at: string): Moved {
  const next = structuredClone(queue);
  if (move.kind === 'issue') {
    const entry = next.issues?.[String(move.issue)];
    if (!entry) throw new Error(`issue #${move.issue} is not in the queue`);
    const from = String(entry.status);
    const set: Partial<QueueIssue> = { status: move.to };
    if (move.phase !== undefined) set.phase = move.phase;
    if (terminalOf('issue').includes(move.to)) set.phase = 'done';
    if (move.notes !== undefined) set.notes = move.notes;
    Object.assign(entry, set);
    if (move.to !== 'in-flight') delete entry.dispatch;
    return { queue: { ...next, refreshed_at: at }, moved: `#${move.issue}`, from };
  }
  const ini = next.initiatives?.[move.initiative];
  if (!ini) throw new Error(`initiative ${move.initiative} is not in the queue`);
  if (move.kind === 'milestone') {
    const m = ini.milestones.find((x) => x.id === move.milestone);
    if (!m) throw new Error(`initiative ${move.initiative} has no milestone ${move.milestone}`);
    const from = m.status;
    m.status = move.to;
    return { queue: { ...next, refreshed_at: at }, moved: `${move.initiative}/${move.milestone}`, from };
  }
  const from = ini.status;
  const { pause_reason: _reason, ...rest } = ini;
  const changed: Initiative =
    from === 'paused' && move.to === 'active' ? resumed(ini, at) : { ...rest, status: move.to, ...(move.to === 'paused' && move.reason ? { pause_reason: move.reason } : {}) };
  next.initiatives = { ...next.initiatives, [move.initiative]: changed };
  return { queue: { ...next, refreshed_at: at }, moved: move.initiative, from };
}
