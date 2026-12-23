import * as fs from 'fs';
import * as path from 'path';
import type { QueueIssue, QueueJson } from './campaign-status/types.ts';
import { loadManifest, resolveDocsGovernanceActive } from './carry-staged-artifacts.ts';
import { conceptApprovalsFor } from './concept-approval.ts';
import { dispatchGaps } from './route-artifacts.ts';

/** The design is done: its note is written, staged when the dispatch gate asks for that, and approved by the owner for the route's body. */
const designApproved = (campaignDir: string, issue: number, route: Record<string, unknown>): boolean => {
  if (route.needs_design !== true && route.needs_brainstorm !== true) return false;
  if (!fs.existsSync(path.join(campaignDir, 'plans', `issue-${issue}-design.md`))) return false;
  if (!conceptApprovalsFor(campaignDir, issue).some((a) => a.body_hash === route.body_hash)) return false;
  if (route.needs_design !== true || !resolveDocsGovernanceActive(path.join(campaignDir, 'config.json'))) return true;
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
