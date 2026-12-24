// Issue #492 — stop --now leg B. The orchestrator's `notes` string for a `status: partial`
// worker return (`orchestrator-runtime.md` § Partial-result ingest, `worker-schemas.md` §
// Partial result). Reuses `queue.json`'s existing free-form `notes` convention
// (`queue-dag.md` § Field rules) rather than adding a new queue schema field — this is the
// codebase's single source for that string's format; `orchestrator-runtime.md`'s prose cites it
// rather than re-deriving the format independently (`V-DRY-01`).

const NEEDS_RECOVERY = 'dirty-uncommitted';

/** Pushed or untouched work goes on in the next wave; uncommitted work waits for the owner (`recovery-protocol.md` §4). */
export const partialFlushStatus = (disposition: string): 'ready' | 'blocked' => (disposition === NEEDS_RECOVERY ? 'blocked' : 'ready');

/**
 * Builds the `partial-flush:<phase>:branch=<b|none>:disposition=<d>:done=<w>:remaining=<r>` `notes`
 * string for a queue entry whose worker returned `status: partial`. `awaiting-recovery-approval:`
 * goes in front of uncommitted work, so the entry is shown as an owner wait.
 */
export function buildPartialFlushNotes(
  phaseReached: string,
  branch: string | null,
  disposition: string,
  workDone: string,
  workRemaining: string,
): string {
  // `notes` is a single-line queue field.
  const oneLine = (text: string): string => text.replace(/\r?\n/g, ' ').trim();
  const gate = disposition === NEEDS_RECOVERY ? 'awaiting-recovery-approval: ' : '';
  return `${gate}partial-flush:${phaseReached}:branch=${branch ?? 'none'}:disposition=${disposition}:done=${oneLine(workDone)}:remaining=${oneLine(workRemaining)}`;
}
