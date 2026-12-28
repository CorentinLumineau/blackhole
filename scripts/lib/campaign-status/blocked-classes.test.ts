import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { formatDashboard } from './dashboard.ts';
import { buildStatusReport } from './report.ts';
import { classifyBlocked, classPreview, foreignLaneLabel, groupBlockedRows, ownerHoldLabelsOf, waitReason } from './blocked-classes.ts';
import type { QueueIssue, QueueJson } from './types.ts';

const blocked = (title: string, notes: string, extra: Partial<QueueIssue> = {}): QueueIssue => ({
  title,
  status: 'blocked',
  notes,
  ...extra,
});

const issues: Record<string, QueueIssue> = {
  '1': blocked('gate', 'awaiting-plan-approval'),
  '2': blocked('escalated', 'blocked-escalated: 3 iterations'),
  '3': blocked('dep a', 'depends on upstream release'),
  '4': blocked('dep b', 'upstream fix'),
  '5': blocked('dep c', 'dependency: zod'),
  '6': blocked('dep d', 'upstream again'),
  '7': blocked('dep e', 'upstream last'),
  '8': blocked('tracker', 'tracking issue, stays open'),
  '9': blocked('lane', 'waiting', { labels: ['agent:cursor'] }),
};
const queue: QueueJson = { refreshed_at: '2026-09-06T00:00:00.000Z', issues };

const render = () =>
  formatDashboard({
    checkpoint: { orchestrator_turn_id: 1 },
    queue,
    ledger: { findings: [] },
    forge: { openIssues: 0, openPrs: 0, ok: true },
  });

const blockedSection = (out: string): string[] => {
  const start = out.split('\n').findIndex((l) => l === '### Blocked');
  const rest = out.split('\n').slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('###') || l === '');
  return rest.slice(0, end === -1 ? undefined : end);
};

describe('dashboard Blocked section groups by reason class (#1132)', () => {
  const report = buildStatusReport({
    config: {},
    queue,
    ledger: { findings: [] },
    checkpoint: { orchestrator_turn_id: 1 },
    forge: { openIssues: 0, openPrs: 0, ok: true },
    paceLine: null,
    hostNotes: [],
    generatedAt: '2026-09-06T00:00:00.000Z',
  });

  test('one line per owner gate plus one line per class', () => {
    const lines = blockedSection(render());
    expect(lines).toHaveLength(report.waiting_on_owner.length + report.blocked_classes.length);
    expect(lines).toHaveLength(2 + 3);
  });

  test('class line carries label, count (matching blocked_classes) and the first 3 issues', () => {
    const lines = blockedSection(render());
    const dep = report.blocked_classes.find((c) => c.class === 'dependency');
    expect(dep?.count).toBe(5);
    const line = lines.find((l) => l.includes(dep?.label ?? '?')) ?? '';
    expect(line).toContain('5');
    expect(line).toContain('#3, #4, #5');
    expect(line).toContain('and 2 more');
    expect(line).not.toContain('#6');
  });

  test('every class matches blocked_classes count', () => {
    const lines = blockedSection(render());
    for (const c of report.blocked_classes) {
      const line = lines.find((l) => l.includes(c.label)) ?? '';
      expect(line).toContain(`${c.count}`);
    }
  });

  test('owner gates stay as individual visible lines', () => {
    const lines = blockedSection(render());
    expect(lines.some((l) => l.includes('#1') && l.includes('awaiting-plan-approval'))).toBe(true);
    expect(lines.some((l) => l.includes('#2'))).toBe(true);
  });
});

describe('single-source classifier (V-DRY)', () => {
  test('report.ts re-exports the very same classifyBlocked function', async () => {
    const report = await import('./report.ts');
    expect(report.classifyBlocked).toBe(classifyBlocked);
  });

  test('the classifier and its rules are defined in blocked-classes.ts only', () => {
    for (const f of ['report.ts', 'dashboard.ts', 'html.ts', 'data.ts']) {
      const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
      expect(src).not.toMatch(/function classifyBlocked\(|tracking issue|OWN_LANES/);
    }
  });

  test('groupBlockedRows and classPreview', () => {
    const rows = Object.entries(issues).map(([num, issue]) => ({ num, issue }));
    const groups = groupBlockedRows(rows, issues);
    expect(groups.map((g) => g.kind)).toEqual(['tracking_issue', 'dependency', 'another_lane']);
    expect(classPreview([1, 2, 3, 4, 5], 5)).toEqual({ first: [1, 2, 3], more: 2 });
    expect(classPreview([1], 1)).toEqual({ first: [1], more: 0 });
  });

  test('foreignLaneLabel follows the configured lane, with the legacy pair as the fallback', () => {
    expect(foreignLaneLabel(['in-progress:cursor'])).toBe('in-progress:cursor');
    expect(foreignLaneLabel(['in-progress:claude'])).toBeNull();
    expect(foreignLaneLabel(['in-progress:claude'], 'acct-a')).toBe('in-progress:claude');
    expect(foreignLaneLabel(['in-progress:acct-a'], 'acct-a')).toBeNull();
  });

  test('classifyBlocked treats the own lane label as not another lane', () => {
    const own = blocked('own', 'depends on upstream', { labels: ['in-progress:acct-a'] });
    expect(classifyBlocked(own, issues, 'acct-a')).toBe('dependency');
    expect(classifyBlocked(own, issues)).toBe('another_lane');
  });

  test('an issue held for a live peer campaign (another session: note) is in the another-lane class', () => {
    const held = blocked('peer', 'another session: a1b2c3d4-0000-4000-8000-000000000001');
    expect(classifyBlocked(held, issues)).toBe('another_lane');
    expect(classifyBlocked(blocked('near miss', 'another sessions: not the hold'), issues)).toBe('other');
  });

  test('phase:* labels are never classified as another lane', () => {
    expect(foreignLaneLabel(['ready', 'phase:handle', 'phase:implement'], 'antigravity')).toBeNull();
    const row = blocked('wait', 'waiting on upstream', { labels: ['ready', 'phase:plan'] });
    expect(classifyBlocked(row, issues, 'antigravity')).toBe('dependency');
  });

  test('blocked issues carrying needs-owner or configured decisions.owner_gate.pending_label classify as owner waits, not Other', () => {
    const gatedQueue: QueueJson = {
      refreshed_at: '2026-12-08T00:00:00.000Z',
      issues: {
        '10': blocked('workflow gate', 'held by workflow rule', { labels: ['needs-owner'] }),
        '11': blocked('other issue', 'unexplained block', { labels: ['blackhole/backlog'] }),
      },
    };
    const report = buildStatusReport({
      config: { decisions: { owner_gate: { pending_label: 'needs-owner', approved_label: 'owner-approved' } } } as Record<string, unknown>,
      queue: gatedQueue,
      ledger: { findings: [] },
      checkpoint: { orchestrator_turn_id: 1 },
      forge: { openIssues: 0, openPrs: 0, ok: true },
      paceLine: null,
      hostNotes: [],
      generatedAt: '2026-12-08T00:00:00.000Z',
    });
    expect(report.waiting_on_owner.map((i) => i.issue)).toEqual([10]);
    const other = report.blocked_classes.find((c) => c.class === 'other');
    expect(other?.issues.map((i) => i.issue)).toEqual([11]);

    const customReport = buildStatusReport({
      config: { decisions: { owner_gate: { pending_label: 'gate:pending', approved_label: 'gate:approved' } } } as Record<string, unknown>,
      queue: {
        refreshed_at: '2026-12-08T00:00:00.000Z',
        issues: {
          '20': blocked('custom gate', 'held', { labels: ['gate:pending'] }),
          '21': blocked('default label not configured', 'held', { labels: ['needs-owner'] }),
        },
      },
      ledger: { findings: [] },
      checkpoint: { orchestrator_turn_id: 1 },
      forge: { openIssues: 0, openPrs: 0, ok: true },
      paceLine: null,
      hostNotes: [],
      generatedAt: '2026-12-08T00:00:00.000Z',
    });
    expect(customReport.waiting_on_owner.map((i) => i.issue)).toEqual([20]);
    expect(customReport.blocked_classes.find((c) => c.class === 'other')?.issues.map((i) => i.issue)).toEqual([21]);
  });
});

describe('ownerHoldLabelsOf', () => {
  const block = (owner_gate: unknown) => ({ decisions: { owner_gate } });

  test('is the configured pending_label then hold_labels, trimmed and without repeats', () => {
    expect(ownerHoldLabelsOf(block({ pending_label: ' gate:pending ', approved_label: 'a' }))).toEqual(['gate:pending']);
    expect(ownerHoldLabelsOf(block({ pending_label: 'gate:pending', hold_labels: [' wait ', 'gate:pending'] }))).toEqual(['gate:pending', 'wait']);
    expect(ownerHoldLabelsOf(block({ hold_labels: ['wait'] }))).toEqual(['wait']);
  });

  test('holds nothing without a configured label, the default park label included', () => {
    for (const config of [{}, { decisions: {} }, block(null), block({}), block({ approved_label: 'a' }), block({ pending_label: '  ' })]) {
      expect(ownerHoldLabelsOf(config)).toEqual([]);
    }
    expect(ownerHoldLabelsOf(block({ hold_labels: 'wait' }))).toEqual([]);
    expect(ownerHoldLabelsOf(block({ hold_labels: ['', 3, 'wait'] }))).toEqual(['wait']);
  });
});

test('a blocked entry waits on the owner under any label of a list', () => {
  const entry = blocked('t', '', { labels: ['wait'] });
  expect(waitReason(entry, {}, ['gate:pending', 'wait'])).toEqual({ waitsOn: 'wait', owner: true });
  expect(waitReason(entry, {}, []).owner).toBe(false);
});

test('#2956 an unread dependency outside the queue is a dependency wait, a landed one is not', () => {
  expect(waitReason({ status: 'ready', depends_on: [5] }, {}).waitsOn).toBe('dependency');
  expect(waitReason({ status: 'ready', depends_on: [5], landed_deps: [5] }, {}).waitsOn).toBe('other');
});
