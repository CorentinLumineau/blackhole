import * as path from 'path';
import { conceptApprovalsFor, DESIGN_NEXT_STEP, designAnswerKind, isDesignApproval } from '../concept-approval.ts';
import { heldDesigns } from '../design-approval.ts';
import { latestRoute } from '../route-artifacts.ts';
import { needsDesign } from '../route-flags.ts';
import {
  addPendingDecision,
  readPendingDecisions,
  withDecisionsLock,
  writePendingDecisions,
  type PendingDecision,
} from '../campaign-status/pending-decisions.ts';
import { type QueueIssue } from '../campaign-status/types.ts';
import { readOptionalJson } from './flags.ts';
import { type Publisher } from './publish.ts';

type PendingDecisionsFile = ReturnType<typeof readPendingDecisions>;

const DESIGN_GATES = ['concept-approval', 'design-approval'];

export type DesignTarget = { issue: number; bodyHash: string };
export type ConceptResolution = { approvals: { issue: number; body_hash: string }[]; notes: string[]; held: number[] };

/** The blocked issues a design gate's approval covers. A `design-approval` on no design or brainstorm issue (a plan-time UI gate) approves no concept. */
export function designTargets(campaignDir: string, decision: Pick<PendingDecision, 'gate' | 'blocks'>): DesignTarget[] {
  if (!DESIGN_GATES.includes(decision.gate ?? '')) return [];
  const ledger = readOptionalJson(path.join(campaignDir, 'findings-ledger.json')) as Parameters<typeof latestRoute>[0];
  const queue = readOptionalJson(path.join(campaignDir, 'queue.json')) as Parameters<typeof latestRoute>[1];
  const routes = decision.blocks.map((issue) => ({ issue, route: latestRoute(ledger, queue, issue) }));
  const flagged = routes.filter(({ route }) => needsDesign(route) || route?.needs_brainstorm === true);
  const targets = flagged.length || decision.gate === 'design-approval' ? flagged : routes.slice(0, 1);
  return targets.map(({ issue, route }) => ({ issue, bodyHash: typeof route?.body_hash === 'string' ? route.body_hash.trim() : '' }));
}

function waitingDesignTarget(
  campaignDir: string,
  file: PendingDecisionsFile,
  held: Map<number, string>,
  key: string,
  issue: QueueIssue,
): { n: number; bodyHash: string } | null {
  const n = Number(key);
  if (!Number.isInteger(n) || issue.status !== 'blocked' || !issue.notes?.trim().startsWith('awaiting-design-approval')) return null;
  if (held.has(n) || file.decisions.some((d) => d.blocks.includes(n))) return null;
  const [target] = designTargets(campaignDir, { gate: 'design-approval', blocks: [n] });
  if (!target?.bodyHash || conceptApprovalsFor(campaignDir, n).some((a) => a.body_hash === target.bodyHash)) return null;
  return { n, bodyHash: target.bodyHash };
}

/**
 * Parks the approval card of every blocked design that waits with no parked question, so that the
 * answer is recorded: only `resolve` writes it. An issue with no `route.body_hash` keeps its blocked-return card,
 * and a held one (`heldDesigns`) gets none.
 */
export function parkWaitingDesigns(campaignDir: string, issues: Record<string, QueueIssue> | null, nowIso: string, publish: Publisher): void {
  const parked = withDecisionsLock(campaignDir, () => {
    const held = heldDesigns(campaignDir, issues);
    let file = readPendingDecisions(campaignDir);
    const ids: string[] = [];
    for (const [key, issue] of Object.entries(issues ?? {})) {
      const target = waitingDesignTarget(campaignDir, file, held, key, issue);
      if (!target) continue;
      const added = addPendingDecision(file, {
        question: `#${target.n}${issue.title ? ` (${issue.title.replace(/\s+/g, ' ').slice(0, 120)})` : ''}: approve the design?`,
        options: [
          { label: 'Approve', consequence: `#${target.n} may be built from this design` },
          { label: 'Revise', consequence: `#${target.n} stays blocked; the campaign revises the note with your text and asks again` },
          { label: 'Reject', consequence: `#${target.n} stays blocked and is not asked again: close the issue, or answer Revise later with what to change` },
        ],
        recommended: 0,
        blocks: [target.n],
        gate: 'design-approval',
        body_hashes: { [key]: target.bodyHash },
        created_at: nowIso,
      });
      file = added.file;
      ids.push(added.decision.id);
    }
    if (ids.length) writePendingDecisions(campaignDir, file);
    return ids;
  });
  if (parked.length) publish(campaignDir, `chore(state): park ${parked.join(', ')}`);
}

function nonApprovalResult(targets: DesignTarget[], answer: string): ConceptResolution {
  const held = targets.map((t) => t.issue);
  const names = held.map((n) => `#${n}`).join(', ');
  const kind = designAnswerKind(answer);
  const next = kind === 'revise'
    ? `Revise the design note of ${names} with the owner's text, then park the question again.`
    : kind === 'reject'
      ? `Nothing to build: the owner rejected the design of ${names}. ${DESIGN_NEXT_STEP.reject}.`
      : `Ask again about ${names}: the answer neither approves, revises nor rejects.`;
  return { approvals: [], notes: [`No design approval recorded: "${answer}" is not a bare approval ("Approve", "Approve option B").`, next], held };
}

function collectTargetApprovals(decision: PendingDecision, targets: DesignTarget[]): ConceptResolution {
  const approvals: { issue: number; body_hash: string }[] = [];
  const notes: string[] = [];
  const held: number[] = [];
  for (const { issue, bodyHash } of targets) {
    const asked = decision.body_hashes?.[String(issue)];
    const hash = asked ?? bodyHash;
    if (!hash) {
      notes.push(`No design approval recorded for #${issue}: it has no route.body_hash. Record its route, then park the question again.`);
      held.push(issue);
      continue;
    }
    approvals.push({ issue, body_hash: hash });
    if (bodyHash && hash !== bodyHash) {
      held.push(issue);
      if (asked) notes.push(`#${issue} changed since the question was parked: this approval does not cover the new body.`);
    }
  }
  return { approvals, notes, held };
}

/**
 * The `(issue, body_hash)` approvals resolving `decision` records, for `route-artifacts.ts` to verify against the
 * issue's current `route.body_hash`, and why any is missing. The hash is the one the question was parked on.
 */
export function conceptApprovalsForResolve(campaignDir: string, decision: PendingDecision, answer: string): ConceptResolution {
  if (!DESIGN_GATES.includes(decision.gate ?? '')) return { approvals: [], notes: [], held: [] };
  if (decision.gate === 'concept-approval' && decision.blocks.length === 0) {
    throw new Error(`Cannot resolve concept-approval ${decision.id}: no blocked issue in blocks.`);
  }
  const targets = designTargets(campaignDir, decision);
  if (targets.length === 0) return { approvals: [], notes: [], held: [] };
  if (!isDesignApproval(answer)) return nonApprovalResult(targets, answer);
  return collectTargetApprovals(decision, targets);
}
