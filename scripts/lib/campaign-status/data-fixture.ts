import { buildStatusReport } from './report.ts';
import type { DecisionJournal, DecisionRecord } from '../decision-journal.ts';
import type { QueueJson, StatusReport } from './types.ts';

/** A populated report: every dataset of the status data has at least one row, every board stage but parked a card. */
export const FIXTURE_QUEUE: QueueJson = {
  refreshed_at: '2026-11-11T11:00:00.000Z',
  issues: {
    '1': { title: 'gate', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval' },
    '2': { title: 'motion', status: 'in-flight', phase: 'implement' },
    '3': { title: 'review me', status: 'in-flight', phase: 'review', pr: 9 },
    '4': { title: 'delivered', status: 'in-flight', phase: 'review', pr: 10, notes: 'delivered-at-LGTM (leave-open) — awaiting human merge' },
    '5': { title: 'dep a', status: 'blocked', phase: 'handle', depends_on: [2] },
    '6': { title: 'dep b', status: 'blocked', phase: 'handle', depends_on: [2] },
    '7': { title: 'dep c', status: 'blocked', phase: 'handle', depends_on: [2] },
    '8': { title: 'dep d', status: 'blocked', phase: 'handle', depends_on: [2] },
    '9': { title: 'next', status: 'ready', phase: 'handle' },
    '10': { title: 'old', status: 'merged', phase: 'done', pr: 5 },
  },
};

const journalRecord = (kind: string, at: string, over: Partial<DecisionRecord>): DecisionRecord => ({
  id: `${kind}:fixture`, kind, at, actor: 'owner', repo: 'acme/widgets', refs: { issues: [], prs: [] },
  text: '', reason: null, outcome: null, pareto: null, source: { store: 'fixture', locator: kind }, ...over,
});

/** One record of every kind, a route record included, newest first; issue 2 holds two non-route records and issue 3 a route one. */
export const FIXTURE_JOURNAL: DecisionJournal = {
  skipped: 0,
  records: [
    journalRecord('route', '2026-11-11T09:00:00Z', { id: 'route:R-1', actor: 'router', refs: { issues: [3], prs: [] }, text: 'needs_design: false, plan_mode: quick', reason: 'small change' }),
    journalRecord('impl', '2026-11-11T08:00:00Z', { id: 'impl:2', actor: 'implementer', refs: { issues: [2], prs: [] }, text: 'Reuse the existing cache', reason: 'same shape', outcome: 'reuse' }),
    journalRecord('pareto', '2026-11-11T07:00:00Z', { id: 'pareto:F-9', actor: 'campaign', refs: { issues: [9], prs: [] }, text: 'Defer the cosmetic cleanup', outcome: 'deferred' }),
    journalRecord('parked', '2026-11-11T06:00:00Z', { id: 'parked:PD-1', actor: 'campaign', refs: { issues: [1], prs: [] }, text: 'Ship the gate as a draft?', outcome: 'open' }),
    journalRecord('owner', '2026-11-10T00:00:00Z', { id: 'owner:0', refs: { issues: [2], prs: [] }, text: 'Leave every PR open for review' }),
  ],
};

export function fixtureReport(queue: QueueJson = FIXTURE_QUEUE): StatusReport {
  return buildStatusReport({
    config: {
      repo: 'acme/widgets',
      scope_milestone: 'v1.0',
      merge_mode: 'leave-open',
      campaign_scope: { entries: [{ kind: 'in', text: 'Open issues in milestone v1.0', set_at: '2026-11-10', reason: 'set at launch', filter: true }] },
    },
    queue,
    ledger: { findings: [{ id: 'F-1', vcode: 'V-SEC-04', severity: 'BLOCK', status: 'open', summary: 'leak', issue_ref: 3 }] },
    checkpoint: { orchestrator_turn_id: 7, refreshed_at: '2026-11-11T10:00:00.000Z' },
    checkpointBody: '---\norchestrator_turn_id: 7\n---\n\n## Notes\n\nMerged #2\n\n## In-flight workers\n\n- worker for #2\n',
    forge: { openIssues: 3, openPrs: 1, ok: true },
    paceLine: 'pace: GO (session 12%)',
    hostNotes: [],
    generatedAt: '2026-11-11T12:00:00.000Z',
    decisionJournal: FIXTURE_JOURNAL,
    prSignals: { 9: { review: 'LGTM', review_read: true, ci: 'running', failing: [], mergeable: true } },
    pluginVersion: '1.2.3',
    pending: [
      { id: 'PD-1', question: 'Ship the gate as a draft?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, blocks: [1], gate: 'plan-approval', created_at: '2026-11-11T09:00:00.000Z' },
    ],
  });
}

