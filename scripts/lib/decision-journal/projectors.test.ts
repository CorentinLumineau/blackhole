import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from '../doc-contract.ts';
import { withTempDir } from '../test-fixtures.ts';
import type { DecisionRecord, Sink } from './schema.ts';
import {
  loadJson,
  projectLedger,
  projectLedgerFindings,
  projectOwner,
  projectParked,
  projectQueue,
  projectRoutingDecisions,
  projectScope,
} from './projectors.ts';
import { DECISION_LOG_RELATIVE, projectImplLog } from './impl-log.ts';

const SECTION = BUNDLED_DOC_CONTRACT.decision_record;
const LOG_HEAD = '---\ntype: reference\nlast_updated: 2026-12-01\n---\n# Decision Log\n\n| PR/Issue | Kind | Touch Paths | Decision | Why |\n|---|---|---|---|---|\n';

const write = (root: string, rel: string, content: unknown): void => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

function makeSink(root: string, overrides: Partial<Sink> = {}): {
  sink: Sink;
  added: Omit<DecisionRecord, 'repo'>[];
  skipped: () => number;
} {
  const added: Omit<DecisionRecord, 'repo'>[] = [];
  let skipCount = 0;
  const sink: Sink = {
    campaignDir: path.join(root, '.blackhole'),
    repoRoot: root,
    section: SECTION,
    configValue: {},
    opts: {},
    ledger: { state: 'absent' },
    queue: { state: 'absent' },
    issueFor: () => null,
    routeFor: () => null,
    withheld: () => false,
    add: (rec) => added.push(rec),
    skip: (n = 1) => {
      skipCount += n;
    },
    ...overrides,
  };
  return { sink, added, skipped: () => skipCount };
}

describe('decision-journal/projectors loadJson', () => {
  test('distinguishes absent, bad, and ok JSON files', () => {
    withTempDir('proj-load', (root) => {
      expect(loadJson(path.join(root, 'missing.json'))).toEqual({ state: 'absent' });
      write(root, 'bad.json', '{invalid');
      expect(loadJson(path.join(root, 'bad.json'))).toEqual({ state: 'bad' });
      write(root, 'ok.json', { a: 1 });
      expect(loadJson(path.join(root, 'ok.json'))).toEqual({ state: 'ok', value: { a: 1 } });
    });
  });
});

describe('decision-journal/projectors projectOwner', () => {
  test('projects owner rows, merges concept_approval refs, counts invalid rows, and redacts withheld issues', () => {
    withTempDir('proj-owner', (root) => {
      const dir = path.join(root, '.blackhole');
      write(dir, 'owner-decisions.json', {
        decisions: [
          { date: '2026-11-21', text: 'Approve #7', id: 'PD-1', answer: 'yes', refs: [7], concept_approval: { issue: 9 } },
          { date: '2026-11-22', text: 'Secret owner note', id: 'PD-2', answer: 'secret', refs: [8] },
          { date: 'bad-row' },
        ],
      });
      const { sink, added, skipped } = makeSink(root, { withheld: (issues) => issues.includes(8) });
      projectOwner(sink);
      expect(skipped()).toBe(1);
      expect(added).toHaveLength(2);
      expect(added[0]).toMatchObject({ id: 'owner:PD-1', refs: { issues: [7, 9], prs: [] }, outcome: 'yes' });
      expect(added[1]).toMatchObject({ id: 'owner:PD-2', text: 'Security-sensitive decision (details withheld)', outcome: null });
    });
  });

  test('counts malformed owner-decisions.json as 1 skip', () => {
    withTempDir('proj-owner-bad', (root) => {
      write(path.join(root, '.blackhole'), 'owner-decisions.json', '{bad');
      const { sink, added, skipped } = makeSink(root);
      projectOwner(sink);
      expect(added).toHaveLength(0);
      expect(skipped()).toBe(1);
    });
  });
});

describe('decision-journal/projectors projectParked', () => {
  test('projects pending decisions and redacts withheld ones', () => {
    withTempDir('proj-parked', (root) => {
      write(path.join(root, '.blackhole'), 'pending-decisions.json', {
        next_id: 3,
        decisions: [
          { id: 'PD-1', question: 'Q1?', options: [{ label: 'a' }, { label: 'b' }], recommended: 0, evidence: 'E1', blocks: [11], created_at: '2026-11-23T10:00:00Z' },
          { id: 'PD-2', question: 'Secret Q', options: [{ label: 'a' }, { label: 'b' }], recommended: 0, evidence: 'Secret E', blocks: [8], created_at: '2026-11-23T11:00:00Z' },
        ],
      });
      const { sink, added, skipped } = makeSink(root, { withheld: (issues) => issues.includes(8) });
      projectParked(sink);
      expect(skipped()).toBe(0);
      expect(added[0]).toMatchObject({ id: 'parked:PD-1', text: 'Q1?', reason: 'E1', outcome: 'open' });
      expect(added[1]).toMatchObject({ id: 'parked:PD-2', text: 'Security-sensitive decision (details withheld)', reason: null });
    });
  });
});

describe('decision-journal/projectors projectScope', () => {
  test('maps parked/deferred to pareto and others to owner with hyphenated outcomes', () => {
    withTempDir('proj-scope', (root) => {
      const { sink, added, skipped } = makeSink(root, {
        configValue: {
          campaign_scope: {
            entries: [
              { kind: 'out', text: 'Skip mobile', set_at: '2026-11-18' },
              { kind: 'parked', text: 'Park #8', reason: 'Secret reason', set_at: '2026-11-19', refs: [8] },
              { kind: 'in' },
            ],
          },
        },
        withheld: (issues) => issues.includes(8),
      });
      projectScope(sink);
      expect(skipped()).toBe(1);
      expect(added).toHaveLength(2);
      expect(added[0]).toMatchObject({ kind: 'owner', outcome: 'out', text: 'Skip mobile' });
      expect(added[1]).toMatchObject({ kind: 'pareto', outcome: 'parked', text: 'Security-sensitive decision (details withheld)', reason: null });
    });
  });
});

describe('decision-journal/projectors ledger (routing_decisions & findings)', () => {
  test('projectRoutingDecisions formats flags, skips non-objects, and redacts security rationales', () => {
    withTempDir('proj-routes', (root) => {
      const { sink, added, skipped } = makeSink(root, {
        issueFor: (n) => (n === 8 ? { title: 'Fix V-SEC-01' } : null),
      });
      projectRoutingDecisions(sink, {
        refreshed_at: '2026-12-02T00:00:00Z',
        routing_decisions: [
          { id: 'R-1', issue_ref: 12, route: { plan_mode: 'quick', task_type: 'bug', needs_design: true, ui: true }, rationale: 'ok', created_at: '2026-11-24T09:00:00Z' },
          { id: 'R-2', issue_ref: 8, route: { security_review_required: false }, rationale: 'secret rationale' },
          'bad-row',
        ],
      });
      expect(skipped()).toBe(1);
      expect(added[0]).toMatchObject({ id: 'route:R-1', text: 'Route quick/bug: needs_design, ui', reason: 'ok' });
      expect(added[1]).toMatchObject({ id: 'route:R-2', text: 'Route: no flags set', reason: null, at: '2026-12-02T00:00:00Z' });
    });
  });

  test('projectLedgerFindings computes priority fallback, skips non-decisions, and redacts V-SEC and withheld issues', () => {
    withTempDir('proj-findings', (root) => {
      const { sink, added, skipped } = makeSink(root, {
        withheld: (issues) => issues.includes(8),
      });
      projectLedgerFindings(sink, {
        refreshed_at: '2026-12-02T00:00:00Z',
        findings: [
          { id: 'F-1', vcode: 'V-QUAL-01', summary: 'Defer refactor', note: 'from note', issue_ref: 13, deferred_to_issue: 15, gain: 6, effort: 3, status: 'deferred' },
          { id: 'F-2', vcode: 'V-SEC-09', summary: 'Secret vuln', reason: 'Secret detail', issue_ref: 16, status: 'not-worth' },
          { id: 'F-3', vcode: 'V-QUAL-02', summary: 'Tied to #8', reason: 'Hidden', issue_ref: 8, status: 'not-worth' },
          { id: 'F-4', vcode: 'V-X-01', summary: 'Unscored deferred', status: 'deferred' },
          42,
        ],
      });
      expect(skipped()).toBe(1);
      expect(added).toHaveLength(3);
      expect(added[0]).toMatchObject({ id: 'pareto:F-1', reason: 'from note', pareto: { gain: 6, effort: 3, priority: 48 } });
      expect(added[1]).toMatchObject({ id: 'pareto:F-2', text: 'V-SEC-09', reason: null });
      expect(added[2]).toMatchObject({ id: 'pareto:F-3', text: 'V-QUAL-02', reason: null });
    });
  });

  test('projectLedger counts bad ledger as 1 skip and delegates ok ledger', () => {
    withTempDir('proj-ledger', (root) => {
      const bad = makeSink(root, { ledger: { state: 'bad' } });
      projectLedger(bad.sink);
      expect(bad.skipped()).toBe(1);

      const ok = makeSink(root, {
        ledger: {
          state: 'ok',
          value: {
            refreshed_at: '2026-12-02T00:00:00Z',
            routing_decisions: [{ id: 'R-1', issue_ref: 1, route: {}, created_at: '2026-12-01' }],
            findings: [{ id: 'F-1', vcode: 'V-QUAL-01', summary: 's', status: 'not-worth', updated_at: '2026-12-01' }],
          },
        },
      });
      projectLedger(ok.sink);
      expect(ok.added.map((r) => r.id)).toEqual(['route:R-1', 'pareto:F-1']);
    });
  });
});

describe('decision-journal/projectors projectQueue', () => {
  test('skips P4 silently, counts malformed pareto, and redacts security-sensitive rationales', () => {
    withTempDir('proj-queue', (root) => {
      const { sink, added, skipped } = makeSink(root, {
        queue: {
          state: 'ok',
          value: {
            refreshed_at: '2026-12-03T00:00:00Z',
            issues: {
              5: { title: 'Add search', pr: 50, pareto: { gain: 7, effort: 5, priority: 42, rationale: 'good ROI' } },
              6: { title: 'Low prio', pareto: { gain: 2, effort: 9, priority: 4 } },
              7: { title: 'Bad pareto', pareto: { gain: 'x', effort: 2, priority: 40 } },
              8: { title: 'Auth fix', pareto: { gain: 7, effort: 4, priority: 49, rationale: 'secret' } },
            },
          },
        },
        routeFor: (n) => (n === 8 ? { security_review_required: true } : null),
      });
      projectQueue(sink);
      expect(skipped()).toBe(1);
      expect(added).toHaveLength(2);
      expect(added[0]).toMatchObject({ id: 'pareto:5', reason: 'good ROI', refs: { issues: [5], prs: [50] } });
      expect(added[1]).toMatchObject({ id: 'pareto:8', reason: null });
    });
  });
});

describe('decision-journal/projectors projectImplLog', () => {
  test('parses live + archived pipe tables, handles escaped pipes, PR/issue cells, skips malformed rows, and redacts withheld issues', () => {
    withTempDir('proj-impl', (root) => {
      write(
        root,
        DECISION_LOG_RELATIVE,
        `${LOG_HEAD}| PR #428 / #421 | reuse | a.ts | Keep \\| pipe | shared |\n| 421 | approach | b.ts | Second on 421 | why |\n| 8 | root-cause | c.ts | Secret fix | Secret why |\n| malformed | row |\n`,
      );
      write(root, 'documentation/reference/_archive/decision-log-1-100.md', `${LOG_HEAD}| 77 | approach | d.ts | Archived row | old |\n`);
      const { sink, added, skipped } = makeSink(root, {
        opts: { includeArchives: true },
        withheld: (issues) => issues.includes(8),
      });
      projectImplLog(sink);
      expect(skipped()).toBe(1);
      expect(added.map((r) => r.id)).toEqual(['impl:421#1', 'impl:421#2', 'impl:8#1', 'impl:77#1']);
      expect(added[0]).toMatchObject({ text: 'Keep | pipe', refs: { issues: [421], prs: [428] } });
      expect(added[2]).toMatchObject({ text: 'Security-sensitive decision (details withheld)', reason: null });
      expect(added[3]).toMatchObject({ text: 'Archived row', source: { store: 'documentation/reference/_archive/decision-log-1-100.md', locator: 'line 9' } });
    });
  });
});
