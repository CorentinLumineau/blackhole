import * as fs from 'fs';
import * as path from 'path';
import { readPendingDecisions } from './campaign-status/pending-decisions.ts';
import { readDecisions } from './campaign-status/record.ts';
import type { QueueIssue, QueueJson } from './campaign-status/types.ts';
import { loadManifest, resolveDocsGovernanceActive } from './carry-staged-artifacts.ts';
import { conceptApprovalsFor, DESIGN_NEXT_STEP, designAnswerKind } from './concept-approval.ts';
import { readJsonFile } from './fs.ts';
import { dispatchGaps, latestRoute } from './route-artifacts.ts';
import { needsDesign } from './route-flags.ts';

/** The design is done: its note is written, staged when the dispatch gate asks for that, and approved by the owner for the route's body. */
const designApproved = (campaignDir: string, issue: number, route: Record<string, unknown>): boolean => {
  if (!needsDesign(route) && route.needs_brainstorm !== true) return false;
  if (!fs.existsSync(path.join(campaignDir, 'plans', `issue-${issue}-design.md`))) return false;
  if (!conceptApprovalsFor(campaignDir, issue).some((a) => a.body_hash === route.body_hash)) return false;
  if (!needsDesign(route) || !resolveDocsGovernanceActive(path.join(campaignDir, 'config.json'))) return true;
  return dispatchGaps(['design'], loadManifest(path.join(campaignDir, 'staged', String(issue), 'manifest.json'))).length === 0;
};

/** The queue with `design_approved` set, in memory only, on each entry whose design is done: its chain starts at the plan. */
export const withApprovedDesigns = (campaignDir: string, queue: QueueJson): QueueJson => ({
  ...queue,
  issues: Object.fromEntries(
    Object.entries(queue.issues ?? {}).map(([n, entry]): [string, QueueIssue] => [
      n,
      entry.route && designApproved(campaignDir, Number(n), entry.route as Record<string, unknown>) ? { ...entry, design_approved: true } : entry,
    ]),
  ),
});

/**
 * The blocked designs the owner answered `revise` or `reject` for the current body, with no card
 * parked since: the queue note that says what comes next.
 */
export function heldDesigns(campaignDir: string, issues: Record<string, QueueIssue> | null | undefined): Map<number, string> {
  const waiting = Object.entries(issues ?? {}).filter(([, i]) => i.status === 'blocked' && i.notes?.trim().startsWith('awaiting-design-approval'));
  const held = new Map<number, string>();
  if (!waiting.length) return held;
  const ledgerPath = path.join(campaignDir, 'findings-ledger.json');
  const ledger = fs.existsSync(ledgerPath) ? (readJsonFile(ledgerPath, ledgerPath) as Parameters<typeof latestRoute>[0]) : null;
  const carded = new Set(readPendingDecisions(campaignDir).decisions.flatMap((d) => d.blocks));
  // Stable sort: the last row of the latest date is the latest answer.
  const answers = readDecisions(campaignDir).sort((a, b) => a.date.localeCompare(b.date));
  for (const [key] of waiting) {
    const n = Number(key);
    const hash = latestRoute(ledger, { issues: issues as Record<string, QueueIssue> } as Parameters<typeof latestRoute>[1], n)?.body_hash;
    const answer = typeof hash === 'string' ? answers.findLast((d) => d.body_hashes?.[key] === hash.trim())?.answer : undefined;
    if (answer === undefined || carded.has(n)) continue;
    const kind = designAnswerKind(answer);
    if (kind === 'revise') held.set(n, `revision asked ("${answer.replace(/\s+/g, ' ').slice(0, 120)}"). ${DESIGN_NEXT_STEP.revise}`);
    if (kind === 'reject') held.set(n, `design rejected. ${DESIGN_NEXT_STEP.reject}`);
  }
  return held;
}

/** The queue with each held design's note saying what comes next, in memory only. */
export const withDesignAnswers = (campaignDir: string, queue: QueueJson): QueueJson => {
  const held = heldDesigns(campaignDir, queue.issues);
  if (!held.size) return queue;
  return {
    ...queue,
    issues: Object.fromEntries(
      Object.entries(queue.issues ?? {}).map(([n, entry]): [string, QueueIssue] => {
        const next = held.get(Number(n));
        return [n, next ? { ...entry, notes: `awaiting-design-approval: ${next}` } : entry];
      }),
    ),
  };
};
