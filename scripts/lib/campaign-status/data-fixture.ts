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


/**
 * Free text that must be withheld for a security-sensitive issue sits beside text that must stay.
 * 201 names `V-SEC-09` in its title, 203 is sensitive only through a ledger route, 205 only through its own
 * `route`; 202, 204 and 206 are clean.
 */
export const SECURITY_QUEUE: QueueJson = {
  refreshed_at: '2026-11-11T11:00:00.000Z',
  issues: {
    '201': { title: 'Harden token V-SEC-09', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval: SECRET-NOTE-201 exploit path' },
    '202': { title: 'Tidy the docs', status: 'blocked', phase: 'plan', notes: 'awaiting-plan-approval: CLEAN-NOTE-202 approve scope' },
    '203': { title: 'Harden login', status: 'blocked', phase: 'handle', notes: 'waiting on SECRET-NOTE-203 upstream fix' },
    '204': { title: 'Harden logout', status: 'blocked', phase: 'handle', notes: 'waiting on CLEAN-NOTE-204 upstream fix' },
    '205': { title: 'Harden sessions', status: 'in-flight', phase: 'implement', notes: 'SECRET-NOTE-205 working', route: { security_review_required: true } },
    '206': { title: 'Rename helper', status: 'in-flight', phase: 'implement', notes: 'CLEAN-NOTE-206 working' },
  },
};

export const SECURITY_LEDGER = {
  findings: [
    { id: 'F-1', vcode: 'V-SEC-03', severity: 'BLOCK', status: 'open', summary: 'SECRET-SUMMARY-1 token leak', issue_ref: 206 },
    { id: 'F-2', vcode: 'V-DRY-02', severity: 'WARN', status: 'open', summary: 'CLEAN-SUMMARY-2 duplicated split', issue_ref: 204 },
    { id: 'F-3', vcode: 'V-DRY-03', severity: 'WARN', status: 'open', summary: 'SECRET-SUMMARY-3 on a routed issue', issue_ref: 203 },
  ],
  routing_decisions: [{ id: 'R-1', issue_ref: 203, route: { security_review_required: true } }],
};

export const SECURITY_PENDING = [
  { id: 'PD-1', question: 'SECRET-QUESTION-1 ship the fix?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, blocks: [201], gate: 'plan-approval', created_at: '2026-11-11T09:00:00.000Z' },
  { id: 'PD-2', question: 'CLEAN-QUESTION-2 rename it?', options: [{ label: 'Yes' }, { label: 'No' }], recommended: 0, blocks: [202], gate: 'plan-approval', created_at: '2026-11-11T09:01:00.000Z' },
];

/** The report for `SECURITY_QUEUE`, `SECURITY_LEDGER` and `SECURITY_PENDING`; `includeSecurityText` keeps the text. */
export function securityFixtureReport(includeSecurityText = false): StatusReport {
  return buildStatusReport({
    config: { repo: 'acme/widgets', scope_milestone: 'v1.0', merge_mode: 'leave-open' },
    queue: SECURITY_QUEUE,
    ledger: SECURITY_LEDGER,
    checkpoint: { orchestrator_turn_id: 7, refreshed_at: '2026-11-11T10:00:00.000Z' },
    forge: { openIssues: 3, openPrs: 0, ok: true },
    paceLine: null,
    hostNotes: [],
    generatedAt: '2026-11-11T12:00:00.000Z',
    pending: SECURITY_PENDING,
    includeSecurityText,
  });
}
