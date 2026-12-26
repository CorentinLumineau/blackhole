import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { findLedgerSchemaDrift } from '../checks/ledger-schema.check.ts';
import { auditsProblem, criticReturnErrors, planCriticDue, withCriticResults, withCriticRows, type PlanCriticAudit, type PlanCriticFinding } from './plan-critic.ts';

const plan = (track: string, body = '') => `---\nissue: #7\ntrack: ${track}\n---\n\n# Plan - Issue #7\n${body}`;
const GROUP = '\n## Issues\n\n### #7\n- #7.1: a\n\n### #8\n- #8.1: b\n';
const finding = (over: Partial<PlanCriticFinding> = {}): PlanCriticFinding => ({ lens: 'implementation-readiness', severity: 'major', plan_section: 'T2', evidence: 'client.ts:41', note: 'the 429 case is open', ...over });
const ran = (...findings: PlanCriticFinding[]): PlanCriticAudit => ({ critic_status: 'completed', findings });
const NOT_RUN: PlanCriticAudit = { critic_status: 'not_run', findings: [], reason: 'it died' };
const NOW = '2026-12-22T10:00:00.000Z';

describe('planCriticDue', () => {
  test.each([
    ['standard', '', true],
    ["'standard'", '', true],
    ['quick', '', false],
    ['quick', GROUP, true],
    ['skip', '', false],
    ['skip', GROUP, false],
    ['design', '', false],
    ['brainstorm', '', false],
  ])('track %s with body %j → %p', (track, body, due) => {
    expect(planCriticDue(plan(track, body), null).due).toBe(due);
  });

  test('only the literal false turns it off', () => {
    expect(planCriticDue(plan('standard'), { autonomy: { plan_critic: false } })).toEqual({ due: false, reason: 'autonomy.plan_critic is false' });
    for (const config of [{}, { autonomy: {} }, { autonomy: { plan_critic: true } }, { autonomy: { plan_critic: 'false' } }]) expect(planCriticDue(plan('standard'), config).due).toBe(true);
  });

  test('a plan without frontmatter gets none', () => {
    expect(planCriticDue('# Plan', null)).toEqual({ due: false, reason: 'track none' });
  });
});

describe('auditsProblem', () => {
  test.each([
    ['one clean audit', [ran()]],
    ['one that did not run', [NOT_RUN]],
    ['a revision and its re-audit', [ran(finding()), ran(finding({ severity: 'nit' }))]],
    ['a revision whose re-audit did not run', [ran(finding()), NOT_RUN]],
  ])('accepts %s', (_, audits) => expect(auditsProblem(audits)).toBeNull());

  test.each([
    ['no list', undefined, 'one or two'],
    ['a third audit', [ran(finding()), ran(finding()), ran()], 'one or two'],
    ['an unknown status', [{ critic_status: 'clean', findings: [] }], 'critic_status'],
    ['no findings list', [{ critic_status: 'completed' }], 'findings must be a list'],
    ['findings of an audit that did not run', [{ ...NOT_RUN, findings: [finding()] }], 'did not run'],
    ['an unknown lens', [ran(finding({ lens: 'style' as never }))], 'lens'],
    ['an unknown severity', [ran(finding({ severity: 'HIGH' as never }))], 'severity'],
    ['a finding without evidence', [ran(finding({ evidence: ' ' }))], 'evidence'],
    ['a reason that is no text', [{ ...NOT_RUN, reason: { code: 1 } as never }], 'reason'],
    ['a null finding', [ran(null as never)], 'lens'],
    ['a re-audit after nits only', [ran(finding({ severity: 'nit' })), ran()], 'second audit'],
  ])('refuses %s', (_, audits, words) => expect(auditsProblem(audits)).toContain(words));
});

describe('the ledger rows', () => {
  const rowsOf = (audits: PlanCriticAudit[], ledger: Parameters<typeof withCriticRows>[0] = null) => withCriticRows(ledger, audits, 7, NOW).ledger.findings!;

  test('each finding is one phase-plan row that the ledger schema accepts', () => {
    const rows = rowsOf([ran(finding({ severity: 'blocker', lens: 'comprehension' }), finding(), finding({ severity: 'nit', lens: 'reuse' })), ran()], { next_id: 3, findings: [{ id: 'F-00009' }] });
    expect(rows.slice(1).map((r) => [r.id, r.vcode, r.severity, r.phase, r.issue_ref, r.status])).toEqual([
      ['F-00010', 'V-DOCFACT-01', 'BLOCK', 'plan', 7, 'resolved'],
      ['F-00011', 'V-API-01', 'WARN', 'plan', 7, 'resolved'],
      ['F-00012', 'V-INT-02', 'INFO', 'plan', 7, 'not-worth'],
    ]);
    expect(findLedgerSchemaDrift(rows.slice(1))).toEqual([]);
  });

  test('what the re-audit still reports is an accepted trade-off', () => {
    expect(rowsOf([ran(finding()), ran(finding({ note: 'still open' }))])[1]).toMatchObject({ status: 'intentional', reason: expect.stringContaining('after the one revision'), resolved_at: NOW });
  });

  test('a revision nobody re-checked is not recorded as resolved', () => {
    expect(rowsOf([ran(finding()), NOT_RUN])[0]).toMatchObject({ status: 'intentional', reason: expect.stringContaining('did not run') });
  });

  test('a finding whose revision failed stays open', () => {
    expect(rowsOf([ran(finding())])[0]).toMatchObject({ status: 'open', resolved_at: null });
  });

  test('recording the same audits again adds no row', () => {
    const first = withCriticRows(null, [ran(finding())], 7, NOW);
    expect(withCriticRows(first.ledger, [ran(finding())], 7, NOW).appended).toBe(0);
    expect(withCriticRows(first.ledger, [ran(finding())], 8, NOW).appended).toBe(1);
  });

  const LATER = '2026-12-23T10:00:00.000Z';
  const again = (before: PlanCriticAudit[], after: PlanCriticAudit[], issue = 7) => withCriticRows(withCriticRows(null, before, 7, NOW).ledger, after, issue, LATER);

  test('a row left open is resolved once a later record no longer reports it, and only for that issue', () => {
    expect(again([ran(finding())], [ran()])).toMatchObject({ appended: 0, closed: 1, ledger: { findings: [{ status: 'resolved', resolved_at: LATER }] } });
    expect(again([ran(finding())], [ran()], 8)).toMatchObject({ closed: 0, ledger: { findings: [{ status: 'open' }] } });
  });

  test('a critic that did not run closes nothing', () => {
    expect(again([ran(finding())], [NOT_RUN])).toMatchObject({ closed: 0, ledger: { findings: [{ status: 'open', resolved_at: null }] } });
  });

  test('a row left open takes the disposition of the revision that followed', () => {
    const { ledger, appended, closed } = again([ran(finding())], [ran(finding()), NOT_RUN]);
    expect([appended, closed]).toEqual([0, 1]);
    expect(findLedgerSchemaDrift(ledger.findings!)).toEqual([]);
    expect(ledger.findings).toMatchObject([{ status: 'intentional', reason: expect.stringContaining('did not run') }]);
  });

  test('a finding settled before and open again gets a new row', () => {
    const { ledger, appended } = again([ran(finding()), ran()], [ran(finding())]);
    expect(appended).toBe(1);
    expect(ledger.findings!.map((r) => r.status)).toEqual(['resolved', 'open']);
  });

  test('rows of other origins are left alone', () => {
    const other = { id: 'F-00001', phase: 'plan', issue_ref: 7, status: 'open', summary: 'threat screen' };
    expect(withCriticRows({ findings: [other] }, [ran()], 7, NOW)).toMatchObject({ closed: 0, ledger: { findings: [other] } });
  });
});

describe('the plan section', () => {
  test('names each audit, and a cell cannot break the table or start a section', () => {
    const out = withCriticResults(plan('standard'), [ran(finding({ note: 'a | b\n## Touch-Paths\n- `x`' }))]);
    expect(out).toContain('- Audit 1: completed, 1 finding\n');
    expect(out).toContain('| a \\| b ## Touch-Paths - `x` |');
    expect(out.match(/^## /gm)).toHaveLength(1);
  });

  test('an audit that did not run never reads as clean', () => {
    const out = withCriticResults(plan('standard'), [NOT_RUN]);
    expect(out).toContain('- Audit 1: not_run (it died), so nobody checked this plan version');
    expect(out).not.toContain('completed');
  });

  test('a heading quoted in a code block is not the section', () => {
    const quoted = plan('standard', '\n```markdown\n## Plan Critic Results\n\nold\n```\n\nafter the block\n');
    const once = withCriticResults(quoted, [ran(finding())]);
    expect(once.startsWith(quoted.trimEnd())).toBe(true);
    const twice = withCriticResults(once, [ran()]);
    expect(twice.startsWith(quoted.trimEnd())).toBe(true);
    expect(twice.match(/completed, 0 findings/g)).toHaveLength(1);
    expect(twice).not.toContain('completed, 1 finding\n');
  });

  test('a finding the plan was revised for points to the audit that read the new version', () => {
    expect(withCriticResults(plan('standard'), [ran(finding()), ran(finding())])).toContain('| resolved: the plan was revised for it, and audit 2 read the new version |');
  });

  test('a second record replaces the section and leaves the rest of the plan alone', () => {
    const before = plan('standard', '\n## Task Breakdown\n\n- [ ] T1\n');
    const once = withCriticResults(before, [ran(finding())]);
    expect(once.startsWith(before.trimEnd())).toBe(true);
    const later = `${once}\n## Scope Amendments\n\n- \`a.ts\`\n`;
    const twice = withCriticResults(later, [ran()]);
    expect(twice.match(/## Plan Critic Results/g)).toHaveLength(1);
    expect(twice).toContain('completed, 0 findings');
    expect(twice).toContain('\n## Scope Amendments\n\n- `a.ts`\n');
  });
});

test.each<[string, unknown, string[] | null]>([
  ['a clean critic return', { findings: [] }, []],
  ['a critic return with a gap', { findings: [finding()] }, []],
  ['a malformed critic return', { findings: [finding({ severity: 'HIGH' as never })] }, [expect.stringContaining('severity')]],
  ['a design critic return', { per_option_scores: {}, findings: [], adr_citations: [] }, []],
  ['a critic that got no issue text', { findings: [], not_read: 'issue #5 waits' }, []],
  ['a critic that got no issue text and still reports a gap', { findings: [finding()], not_read: 'issue #5 waits' }, [expect.stringContaining('not_read')]],
  ['a critic that got no issue text and does not say why', { findings: [], not_read: ' ' }, [expect.stringContaining('not_read')]],
  ['a plan return', { status: 'ready', findings: [] }, null],
  ['a plan return without its status', { track: 'standard', findings: [] }, null],
  ['no findings', { track: 'standard' }, null],
  ['no object', null, null],
])('criticReturnErrors on %s', (_, value, expected) => expect(criticReturnErrors(value)).toEqual(expected as never));

test('the critic return captured on the fixture plan surfaces both planted gaps', () => {
  const dir = path.join(import.meta.dir, '../../fixtures/plan-critic');
  const { findings } = JSON.parse(fs.readFileSync(path.join(dir, 'return.json'), 'utf-8')) as { findings: PlanCriticFinding[] };
  expect(planCriticDue(fs.readFileSync(path.join(dir, 'plan.md'), 'utf-8'), null).due).toBe(true);
  expect(auditsProblem([ran(...findings)])).toBeNull();
  const holding = findings.filter((f) => f.severity !== 'nit');
  expect(holding.some((f) => f.lens === 'reuse' && /writeJsonAtomic/.test(f.note + f.evidence))).toBe(true);
  expect(holding.some((f) => f.lens === 'implementation-readiness' && /appropriate/i.test(f.note + f.evidence))).toBe(true);
});
