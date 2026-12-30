import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectStatusReport } from './collect.ts';
import { WITHHELD_TEXT } from '../decision-journal/schema.ts';
import { SECURITY_WITHHELD } from './security-text.ts';

const tmp: string[] = [];
afterAll(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

const GENERATED_AT = '2026-11-11T12:00:00.000Z';

function createSecurityCampaign(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-collect-sec-'));
  tmp.push(root);
  const dir = path.join(root, '.blackhole');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', scope_milestone: 'v1.0' }));
  fs.writeFileSync(
    path.join(dir, 'queue.json'),
    JSON.stringify({
      refreshed_at: '2026-11-11T11:00:00.000Z',
      issues: {
        '201': {
          title: 'Harden token V-SEC-03',
          status: 'blocked',
          phase: 'plan',
          notes: 'awaiting-plan-approval: SECRET-NOTE-201 exploit path',
        },
        '202': {
          title: 'Tidy the docs',
          status: 'blocked',
          phase: 'plan',
          notes: 'awaiting-plan-approval: CLEAN-NOTE-202 approve scope',
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'findings-ledger.json'),
    JSON.stringify({
      refreshed_at: '2026-11-11T11:00:00.000Z',
      findings: [
        {
          id: 'F-1',
          vcode: 'V-SEC-03',
          severity: 'BLOCK',
          status: 'deferred',
          summary: 'SECRET-FINDING-SUMMARY token leak',
          reason: 'SECRET-FINDING-REASON exploit path',
          gain: 9,
          effort: 3,
          issue_ref: 201,
          created_at: '2026-11-11T08:00:00.000Z',
        },
      ],
      routing_decisions: [
        {
          id: 'R-1',
          issue_ref: 201,
          created_at: '2026-11-11T08:30:00.000Z',
          rationale: 'SECRET-ROUTE-RATIONALE token validation gap',
          route: { security_review_required: true, plan_mode: 'full', task_type: 'bug' },
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'pending-decisions.json'),
    JSON.stringify({
      version: 1,
      next_id: 3,
      decisions: [
        {
          id: 'PD-1',
          question: 'SECRET-QUESTION-1 disable fallback JWT?',
          options: [{ label: 'Yes' }, { label: 'No' }],
          recommended: 0,
          evidence: 'SECRET-EVIDENCE-1 HS256 key confusion',
          blocks: [201],
          gate: 'plan-approval',
          created_at: '2026-11-11T09:00:00.000Z',
        },
        {
          id: 'PD-2',
          question: 'CLEAN-QUESTION-2 rename helper?',
          options: [{ label: 'Yes' }, { label: 'No' }],
          recommended: 0,
          evidence: 'CLEAN-EVIDENCE-2 naming consistency',
          blocks: [202],
          gate: 'plan-approval',
          created_at: '2026-11-11T09:01:00.000Z',
        },
      ],
    }),
  );
  return dir;
}

describe('collectStatusReport includeSecurityText forwarding to decision journal', () => {
  test('default call withholds security-sensitive entries in report.decisions while keeping non-security entries', async () => {
    const dir = createSecurityCampaign();
    const { report } = await collectStatusReport(dir, true, GENERATED_AT);

    const byId = Object.fromEntries(report.decisions.map((d) => [d.id, d]));
    expect(byId['parked:PD-1']).toMatchObject({ text: WITHHELD_TEXT, reason: null });
    expect(byId['parked:PD-2']).toMatchObject({
      text: 'CLEAN-QUESTION-2 rename helper?',
      reason: 'CLEAN-EVIDENCE-2 naming consistency',
    });
    expect(byId['pareto:F-1']).toMatchObject({ text: 'V-SEC-03', reason: null });
    expect(byId['route:R-1']?.reason).toBeNull();

    const decisionsJson = JSON.stringify(report.decisions);
    expect(decisionsJson).not.toContain('SECRET-QUESTION-1');
    expect(decisionsJson).not.toContain('SECRET-EVIDENCE-1');
    expect(decisionsJson).not.toContain('SECRET-FINDING-SUMMARY');
    expect(decisionsJson).not.toContain('SECRET-FINDING-REASON');
    expect(decisionsJson).not.toContain('SECRET-ROUTE-RATIONALE');

    expect(report.pending_decisions.find((p) => p.id === 'PD-1')?.question).toBe(SECURITY_WITHHELD);
    expect(report.waiting_on_owner.find((w) => w.issue === 201)?.notes).toBe(`awaiting-plan-approval: ${SECURITY_WITHHELD}`);
  });

  test('explicit includeSecurityText: false keeps security-sensitive entries in report.decisions withheld', async () => {
    const dir = createSecurityCampaign();
    const { report } = await collectStatusReport(dir, true, GENERATED_AT, undefined, { includeSecurityText: false });

    const byId = Object.fromEntries(report.decisions.map((d) => [d.id, d]));
    expect(byId['parked:PD-1']).toMatchObject({ text: WITHHELD_TEXT, reason: null });
    expect(byId['pareto:F-1']).toMatchObject({ text: 'V-SEC-03', reason: null });
    expect(byId['route:R-1']?.reason).toBeNull();

    const decisionsJson = JSON.stringify(report.decisions);
    expect(decisionsJson).not.toContain('SECRET-QUESTION-1');
    expect(decisionsJson).not.toContain('SECRET-EVIDENCE-1');
    expect(decisionsJson).not.toContain('SECRET-FINDING-SUMMARY');
    expect(decisionsJson).not.toContain('SECRET-ROUTE-RATIONALE');
  });

  test('includeSecurityText: true preserves security-sensitive text in report.decisions alongside pending_decisions and waiting_on_owner', async () => {
    const dir = createSecurityCampaign();
    const { report } = await collectStatusReport(dir, true, GENERATED_AT, undefined, { includeSecurityText: true });

    const byId = Object.fromEntries(report.decisions.map((d) => [d.id, d]));
    expect(byId['parked:PD-1']).toMatchObject({
      text: 'SECRET-QUESTION-1 disable fallback JWT?',
      reason: 'SECRET-EVIDENCE-1 HS256 key confusion',
    });
    expect(byId['parked:PD-2']).toMatchObject({
      text: 'CLEAN-QUESTION-2 rename helper?',
      reason: 'CLEAN-EVIDENCE-2 naming consistency',
    });
    expect(byId['pareto:F-1']).toMatchObject({
      text: 'SECRET-FINDING-SUMMARY token leak',
      reason: 'SECRET-FINDING-REASON exploit path',
    });
    expect(byId['route:R-1']?.reason).toBe('SECRET-ROUTE-RATIONALE token validation gap');

    expect(report.pending_decisions.find((p) => p.id === 'PD-1')?.question).toBe('SECRET-QUESTION-1 disable fallback JWT?');
    expect(report.waiting_on_owner.find((w) => w.issue === 201)?.notes).toBe('awaiting-plan-approval: SECRET-NOTE-201 exploit path');
  });
});
