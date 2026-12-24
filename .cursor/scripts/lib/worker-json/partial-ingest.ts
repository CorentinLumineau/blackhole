// Issue #492 — stop --now leg B. The orchestrator's `notes` string for a `status: partial`
// worker return (`orchestrator-runtime.md` § Partial-result ingest, `worker-schemas.md` §
// Partial result). Reuses `queue.json`'s existing free-form `notes` convention
// (`queue-dag.md` § Field rules) rather than adding a new queue schema field — this is the
// codebase's single source for that string's format; `orchestrator-runtime.md`'s prose cites it
// rather than re-deriving the format independently (`V-DRY-01`).

import { parseCampaignWorkerBranch } from '../campaign-branch.ts';

const NEEDS_RECOVERY = 'dirty-uncommitted';

/** Pushed or untouched work goes on in the next wave; uncommitted work waits for the owner (`recovery-protocol.md` §4). */
export const partialFlushStatus = (disposition: string): 'ready' | 'blocked' => (disposition === NEEDS_RECOVERY ? 'blocked' : 'ready');

/**
 * The `partial-flush:<phase>:branch=<b|none>:disposition=<d>` `notes` string for a queue entry whose worker returned
 * `status: partial`. `awaiting-recovery-approval:` goes in front of uncommitted work, so the entry is shown as an owner wait.
 * The worker's own words stay out (`buildPartialBrief`): the planner and the sync read `notes` for hold phrases.
 */
export function buildPartialFlushNotes(phaseReached: string, branch: string | null, disposition: string): string {
  const gate = disposition === NEEDS_RECOVERY ? 'awaiting-recovery-approval: ' : '';
  return `${gate}partial-flush:${phaseReached}:branch=${branch && parseCampaignWorkerBranch(branch) ? branch : 'none'}:disposition=${disposition}`;
}

/** What the next worker is told: the text of `plans/issue-<N>-partial.md`. */
export const buildPartialBrief = (workDone: string, workRemaining: string): string =>
  `## Done\n\n${workDone.trim()}\n\n## Remaining\n\n${workRemaining.trim()}`;
