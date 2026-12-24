import { describe, expect, test } from 'bun:test';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { BUNDLED_DOC_CONTRACT } from './doc-contract.ts';
import { buildDecisionJournal, checkRecord, filterRecords, isSecuritySensitive, type DecisionRecord } from './decision-journal.ts';
import { withTempDir } from './test-fixtures.ts';

const SECTION = BUNDLED_DOC_CONTRACT.decision_record;
const write = (root: string, rel: string, content: unknown): void => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const LOG_HEAD = '---\ntype: reference\nlast_updated: 2026-12-01\n---\n# Decision Log\n\n| PR/Issue | Kind | Touch Paths | Decision | Why |\n|---|---|---|---|---|\n';
const SEC_SUMMARY = 'token pattern leaks in the hook';
const QUEUE_SEC_RATIONALE_A = 'unauthenticated token check bypass';
const QUEUE_SEC_RATIONALE_B = 'path traversal in the staging writer';
const SEC_REASON = 'attacker reads the secret store';
const ROUTE_SEC_RATIONALE = 'the token check is bypassable without credentials';

/** A repo root holding a campaign dir with at least one row of every kind and Pareto outcome. */
const buildFixture = (root: string): string => {
  const dir = path.join(root, '.blackhole');
  write(dir, 'config.json', {
    repo: 'o/r',
    campaign_scope: { entries: [
      { kind: 'in', text: 'all open issues', set_at: '2026-11-18' },
      { kind: 'parked', text: '#6 parked', set_at: '2026-11-19', reason: 'Pareto 27', refs: [6] },
      { kind: 'deferred', text: '#10 deferred', set_at: '2026-11-20', refs: [10] },
    ] },
  });
  write(dir, 'owner-decisions.json', { decisions: [
    { date: '2026-11-21', text: 'Approve design for #7', id: 'PD-1', answer: 'approve', refs: [7] },
    { date: '2026-11-22', text: 'Merge: keep leave-open' },
  ] });
  write(dir, 'pending-decisions.json', { next_id: 3, decisions: [
    { id: 'PD-2', question: 'Which storage?', options: [{ label: 'a' }, { label: 'b' }], recommended: 0, evidence: 'cost differs', blocks: [11], created_at: '2026-11-23T10:00:00Z' },
  ] });
  write(dir, 'findings-ledger.json', {
    refreshed_at: '2026-12-02T00:00:00Z',
    routing_decisions: [{ id: 'R-00001', issue_ref: 12, route: { needs_design: true, plan_mode: 'quick', task_type: 'feature' }, rationale: 'small change', created_at: '2026-11-24T09:00:00Z' }],
    findings: [
      { id: 'F-00001', vcode: 'V-PARETO-02', summary: 'tighten slug', issue_ref: 13, pr_ref: 14, status: 'deferred', gain: 6, effort: 2, priority: 54, deferred_to_issue: 15, reconciled_at: '2026-11-25T00:00:00Z' },
      { id: 'F-00002', vcode: 'V-PARETO-02', summary: 'minor wording', issue_ref: 13, status: 'not-worth', reason: 'kept as is', updated_at: '2026-11-26T00:00:00Z' },
      { id: 'F-00003', vcode: 'V-SEC-03', summary: SEC_SUMMARY, reason: SEC_REASON, issue_ref: 16, pr_ref: 17, status: 'deferred', gain: 5, effort: 5, priority: 30, updated_at: '2026-11-27T00:00:00Z' },
      { id: 'F-00004', vcode: 'V-X-01', summary: 'open finding is not a decision', status: 'open' },
    ],
  });
  write(dir, 'queue.json', { refreshed_at: '2026-12-03T00:00:00Z', issues: {
    5: { title: 'Add search', pr: 50, pareto: { gain: 7, effort: 5, priority: 42, scored_at: '2026-11-28T00:00:00Z', rationale: 'one PR' } },
    6: { title: 'Polish', pareto: { gain: 2, effort: 9, priority: 4 } },
    8: { title: 'Harden token check (V-SEC-03)', pareto: { gain: 7, effort: 4, priority: 49, scored_at: '2026-11-29T00:00:00Z', rationale: QUEUE_SEC_RATIONALE_A } },
    9: { title: 'Tighten staging writer', labels: ['V-SEC-04'], pareto: { gain: 6, effort: 5, priority: 36, scored_at: '2026-11-29T00:00:00Z', rationale: QUEUE_SEC_RATIONALE_B } },
  } });
  write(root, 'documentation/reference/decision-log.md', `${LOG_HEAD}| 2018 | root-cause | a.ts | Skip the check | decideOne ran early |\n| 2018 | reuse | b.ts | Reuse helper \\| pipe | exists already |\n| PR #428 / #421 | reuse | d.ts | Reused parity shape | one-file-per-kind |\n`);
  write(root, 'documentation/reference/_archive/decision-log-1-100.md', `${LOG_HEAD}| 77 | approach | c.ts | Old approach | history |\n`);
  return dir;
};

const kinds = (records: DecisionRecord[]): string[] => [...new Set(records.map((r) => r.kind))].sort();
const OUTCOME_BY_ID = (records: DecisionRecord[]): Record<string, string | null> => Object.fromEntries(records.map((r) => [r.id, r.outcome]));

describe('buildDecisionJournal projection', () => {
  test('one record per fixture row, covering every kind and Pareto outcome, all passing the contract check', () => {
    withTempDir('journal', (root) => {
      const { records, skipped } = buildDecisionJournal(buildFixture(root));
      expect(skipped).toBe(0);
      expect(records).toHaveLength(16);
      for (const r of records) expect(checkRecord(r, SECTION)).toEqual([]);
      expect(kinds(records)).toEqual(['impl', 'owner', 'pareto', 'parked', 'route']);
      expect(records.filter((r) => r.kind === 'pareto').map((r) => r.outcome).sort()).toEqual(['deferred', 'deferred', 'deferred', 'filed', 'filed', 'filed', 'not-worth', 'parked']);
      expect(new Set(records.map((r) => r.id)).size).toBe(records.length);
      expect(records.every((r) => r.repo === 'o/r')).toBe(true);
    });
  });

  test('maps each store row to the ADR-083 D2 kind, outcome, refs and id', () => {
    withTempDir('journal', (root) => {
      const byId = Object.fromEntries(buildDecisionJournal(buildFixture(root)).records.map((r) => [r.id, r]));
      expect(byId['owner:PD-1']).toMatchObject({ kind: 'owner', outcome: 'approve', actor: 'owner', refs: { issues: [7], prs: [] } });
      expect(byId['parked:PD-2']).toMatchObject({ outcome: 'open', reason: 'cost differs', refs: { issues: [11], prs: [] } });
      expect(byId['route:R-00001']).toMatchObject({ kind: 'route', actor: 'router', text: 'Route quick/feature: needs_design', reason: 'small change', outcome: null });
      expect(byId['pareto:F-00001']).toMatchObject({ outcome: 'deferred', pareto: { gain: 6, effort: 2, priority: 54 }, refs: { issues: [13, 15], prs: [14] } });
      expect(byId['pareto:5']).toMatchObject({ outcome: 'filed', reason: 'one PR', refs: { issues: [5], prs: [50] }, pareto: { priority: 42 } });
      expect(byId['pareto:6']).toBeUndefined();
      expect(byId['campaign_scope#0']).toMatchObject({ kind: 'owner', outcome: 'in' });
      expect(byId['campaign_scope#1']).toMatchObject({ kind: 'pareto', outcome: 'parked', reason: 'Pareto 27' });
      expect(byId['impl:2018#1']).toMatchObject({ kind: 'impl', outcome: 'root-cause', actor: 'implementer', at: '2026-12-01' });
      expect(byId['impl:2018#2'].text).toBe('Reuse helper | pipe');
      expect(byId['impl:421#1']).toMatchObject({ kind: 'impl', refs: { issues: [421], prs: [428] } });
      expect(OUTCOME_BY_ID(Object.values(byId))['owner-decisions.json#1']).toBeNull();
    });
  });

  test('is newest first, ties broken by id', () => {
    withTempDir('journal', (root) => {
      const { records } = buildDecisionJournal(buildFixture(root));
      const times = records.map((r) => Date.parse(r.at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const sameDay = records.filter((r) => r.at === '2026-12-01').map((r) => r.id);
      expect(sameDay).toEqual([...sameDay].sort());
    });
  });

  test('same-day owner decisions list the later file position first, numerically (#10, #9, #2)', () => {
    withTempDir('journal', (root) => {
      const dir = path.join(root, '.blackhole');
      const decisions = Array.from({ length: 11 }, (_, i) => ({ date: [2, 9, 10].includes(i) ? '2026-12-05' : '2026-11-01', text: `decision ${i}` }));
      write(dir, 'owner-decisions.json', { decisions });
      const sameDay = buildDecisionJournal(dir).records.filter((r) => r.at === '2026-12-05').map((r) => r.source.locator);
      expect(sameDay).toEqual(['decisions[10]', 'decisions[9]', 'decisions[2]']);
    });
  });
});

describe('filterRecords', () => {
  const journal = (): DecisionRecord[] => withTempDir('journal', (root) => buildDecisionJournal(buildFixture(root), { includeArchives: true }).records);

  test('route records appear only under kind route', () => {
    const records = journal();
    expect(filterRecords(records).some((r) => r.kind === 'route')).toBe(false);
    expect(filterRecords(records, { kind: 'route' }).map((r) => r.id)).toEqual(['route:R-00001']);
  });
  test('kind', () => expect(filterRecords(journal(), { kind: 'parked' }).map((r) => r.id)).toEqual(['parked:PD-2']));
  test('issue', () => expect(filterRecords(journal(), { issue: 13 }).map((r) => r.id).sort()).toEqual(['pareto:F-00001', 'pareto:F-00002']));
  test('pr', () => expect(filterRecords(journal(), { pr: 50 }).map((r) => r.id)).toEqual(['pareto:5']));
  test('a decision-log PR cell matches --pr, never --issue', () => {
    expect(filterRecords(journal(), { pr: 428 }).map((r) => r.id)).toEqual(['impl:421#1']);
    expect(filterRecords(journal(), { issue: 428 })).toEqual([]);
    expect(filterRecords(journal(), { issue: 421 }).map((r) => r.id)).toEqual(['impl:421#1']);
  });
  test('actor', () => expect(new Set(filterRecords(journal(), { actor: 'implementer' }).map((r) => r.kind))).toEqual(new Set(['impl'])));
  test('since keeps records on or after the date', () => {
    const ids = filterRecords(journal(), { since: '2026-11-27' }).map((r) => r.id);
    expect(ids).toContain('pareto:F-00003');
    expect(ids).not.toContain('pareto:F-00001');
  });
  test('text matches text and reason case-insensitively', () => {
    expect(filterRecords(journal(), { text: 'COST DIFFERS' }).map((r) => r.id)).toEqual(['parked:PD-2']);
    expect(filterRecords(journal(), { text: 'which storage' }).map((r) => r.id)).toEqual(['parked:PD-2']);
  });
  test('an unparseable since throws', () => expect(() => filterRecords(journal(), { since: 'soon' })).toThrow(RangeError));
});

describe('archives', () => {
  test('rotated decision-log rows load only with includeArchives', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      expect(buildDecisionJournal(dir).records.some((r) => r.id === 'impl:77#1')).toBe(false);
      const withArchive = buildDecisionJournal(dir, { includeArchives: true }).records.find((r) => r.id === 'impl:77#1');
      expect(withArchive).toMatchObject({ text: 'Old approach', outcome: 'approach' });
    });
  });
});

describe('malformed stores', () => {
  test('a malformed owner row, an unreadable pending file and a broken log row are counted, never thrown', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      write(dir, 'owner-decisions.json', { decisions: [{ date: '2026-11-21', text: 'valid' }, { date: 'nope' }] });
      write(dir, 'pending-decisions.json', '{ not json');
      write(root, 'documentation/reference/decision-log.md', `${LOG_HEAD}| 1 | root-cause | a.ts | fine | ok |\n| 2 | bogus-kind | a.ts | bad kind | x |\n| 3 | only | three |\n`);
      const { records, skipped } = buildDecisionJournal(dir);
      expect(skipped).toBe(4);
      expect(records.some((r) => r.text === 'valid')).toBe(true);
      expect(records.some((r) => r.id === 'impl:1#1')).toBe(true);
      expect(records.some((r) => r.kind === 'parked')).toBe(false);
    });
  });

  test('a malformed scope entry and an unreadable ledger are counted and valid siblings still project', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      write(dir, 'config.json', { repo: 'o/r', campaign_scope: { entries: [{ kind: 'in', text: 'ok', set_at: '2026-11-18' }, { kind: 'in' }] } });
      write(dir, 'findings-ledger.json', 'nope');
      const { records, skipped } = buildDecisionJournal(dir);
      expect(skipped).toBe(2);
      expect(records.some((r) => r.id === 'campaign_scope#0')).toBe(true);
    });
  });

  test('an absent campaign dir projects nothing and skips nothing', () => {
    withTempDir('journal', (root) => expect(buildDecisionJournal(path.join(root, '.blackhole'))).toEqual({ records: [], skipped: 0 }));
  });
});

describe('security findings', () => {
  test('a V-SEC finding keeps only its code and refs unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const hidden = buildDecisionJournal(dir);
      const text = JSON.stringify(hidden);
      expect(text).not.toContain(SEC_SUMMARY);
      expect(text).not.toContain(SEC_REASON);
      expect(hidden.records.find((r) => r.id === 'pareto:F-00003')).toMatchObject({ text: 'V-SEC-03', reason: null, refs: { issues: [16], prs: [17] } });
      const shown = buildDecisionJournal(dir, { includeSecurityText: true }).records.find((r) => r.id === 'pareto:F-00003');
      expect(shown).toMatchObject({ text: SEC_SUMMARY, reason: SEC_REASON });
    });
  });

  test('a queue issue naming a V-SEC code in its title or labels withholds its Pareto rationale unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const hidden = buildDecisionJournal(dir);
      const text = JSON.stringify(hidden);
      expect(text).not.toContain(QUEUE_SEC_RATIONALE_A);
      expect(text).not.toContain(QUEUE_SEC_RATIONALE_B);
      const byId = Object.fromEntries(hidden.records.map((r) => [r.id, r]));
      expect(byId['pareto:8']).toMatchObject({ outcome: 'filed', reason: null, pareto: { priority: 49 } });
      expect(byId['pareto:8'].text).toContain('Harden token check (V-SEC-03)');
      expect(byId['pareto:9']).toMatchObject({ outcome: 'filed', reason: null, pareto: { priority: 36 } });
      expect(byId['pareto:9'].text).toContain('Tighten staging writer');
      expect(byId['pareto:5']).toMatchObject({ reason: 'one PR' });
      const shown = Object.fromEntries(buildDecisionJournal(dir, { includeSecurityText: true }).records.map((r) => [r.id, r]));
      expect(shown['pareto:8'].reason).toBe(QUEUE_SEC_RATIONALE_A);
      expect(shown['pareto:9'].reason).toBe(QUEUE_SEC_RATIONALE_B);
    });
  });

  test('a route record with security_review_required withholds its rationale unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const file = path.join(dir, 'findings-ledger.json');
      const ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
      ledger.routing_decisions.push({ id: 'R-00002', issue_ref: 18, route: { security_review_required: true, plan_mode: 'quick' }, rationale: ROUTE_SEC_RATIONALE, created_at: '2026-11-28T09:00:00Z' });
      fs.writeFileSync(file, JSON.stringify(ledger));
      const hidden = buildDecisionJournal(dir);
      expect(JSON.stringify(hidden)).not.toContain(ROUTE_SEC_RATIONALE);
      const byId = Object.fromEntries(hidden.records.map((r) => [r.id, r]));
      expect(byId['route:R-00002']).toMatchObject({ reason: null, text: expect.stringContaining('security_review_required') });
      expect(byId['route:R-00001']).toMatchObject({ reason: 'small change' });
      const shown = buildDecisionJournal(dir, { includeSecurityText: true }).records.find((r) => r.id === 'route:R-00002');
      expect(shown?.reason).toBe(ROUTE_SEC_RATIONALE);
    });
  });

  test('isSecuritySensitive matches V-SEC in title/labels or security_review_required on issue.route or route', () => {
    expect(isSecuritySensitive({ title: 'Fix X (V-SEC-03)' })).toBe(true);
    expect(isSecuritySensitive({ title: 'Tighten writer', labels: ['V-SEC-04'] })).toBe(true);
    expect(isSecuritySensitive({ title: 'Harden staging writer', route: { security_review_required: true } })).toBe(true);
    expect(isSecuritySensitive({ title: 'Plain' }, { security_review_required: true })).toBe(true);
    expect(isSecuritySensitive(null, { security_review_required: true })).toBe(true);
    expect(isSecuritySensitive({ title: 'Plain', labels: ['bug'], route: { security_review_required: false } }, { security_review_required: false })).toBe(false);
    expect(isSecuritySensitive(null, null)).toBe(false);
    expect(isSecuritySensitive(undefined, undefined)).toBe(false);
  });

  test('a route record for a V-SEC issue with security_review_required false still withholds its rationale unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const file = path.join(dir, 'findings-ledger.json');
      const ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
      const rationale = 'token check can be bypassed in header parser';
      ledger.routing_decisions.push({ id: 'R-00003', issue_ref: 8, route: { security_review_required: false, plan_mode: 'quick' }, rationale, created_at: '2026-11-28T09:30:00Z' });
      fs.writeFileSync(file, JSON.stringify(ledger));
      const hidden = buildDecisionJournal(dir);
      expect(JSON.stringify(hidden)).not.toContain(rationale);
      const rec = hidden.records.find((r) => r.id === 'route:R-00003');
      expect(rec).toMatchObject({ reason: null, text: expect.stringContaining('Route quick:') });
      const shown = buildDecisionJournal(dir, { includeSecurityText: true }).records.find((r) => r.id === 'route:R-00003');
      expect(shown?.reason).toBe(rationale);
    });
  });

  test('a queue issue without V-SEC routed security_review_required (on issue.route or ledger) withholds Pareto rationale unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const queuePath = path.join(dir, 'queue.json');
      const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
      const rationaleIssueRoute = 'auth header forged via X-Forwarded-User';
      const rationaleLedgerRoute = 'session cookie missing HttpOnly flag';
      queue.issues['20'] = { title: 'Harden staging writer', route: { security_review_required: true }, pareto: { gain: 7, effort: 4, priority: 49, scored_at: '2026-11-29T00:00:00Z', rationale: rationaleIssueRoute } };
      queue.issues['21'] = { title: 'Tighten cookie parser', pareto: { gain: 7, effort: 4, priority: 49, scored_at: '2026-11-29T00:00:00Z', rationale: rationaleLedgerRoute } };
      fs.writeFileSync(queuePath, JSON.stringify(queue));

      const ledgerPath = path.join(dir, 'findings-ledger.json');
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      ledger.routing_decisions.push({ id: 'R-00021', issue_ref: 21, route: { security_review_required: true, plan_mode: 'full' }, rationale: 'needs audit', created_at: '2026-11-28T10:00:00Z' });
      fs.writeFileSync(ledgerPath, JSON.stringify(ledger));

      const hidden = buildDecisionJournal(dir);
      const text = JSON.stringify(hidden);
      expect(text).not.toContain(rationaleIssueRoute);
      expect(text).not.toContain(rationaleLedgerRoute);
      expect(hidden.records.find((r) => r.id === 'pareto:20')).toMatchObject({ reason: null });
      expect(hidden.records.find((r) => r.id === 'pareto:21')).toMatchObject({ reason: null });

      const shown = buildDecisionJournal(dir, { includeSecurityText: true });
      expect(shown.records.find((r) => r.id === 'pareto:20')?.reason).toBe(rationaleIssueRoute);
      expect(shown.records.find((r) => r.id === 'pareto:21')?.reason).toBe(rationaleLedgerRoute);
    });
  });

  test('parked decisions blocking a security-sensitive issue withhold question and evidence without skipping unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const queuePath = path.join(dir, 'queue.json');
      const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
      queue.issues['30'] = { title: 'Harden auth middleware', route: { security_review_required: true } };
      fs.writeFileSync(queuePath, JSON.stringify(queue));

      const qVsec = 'Should we disable fallback JWT algo?';
      const eVsec = 'HS256 key confusion allows token forgery';
      const qRoute = 'Rotate signing secret immediately?';
      const eRoute = 'compromised staging key found in logs';
      const pendingPath = path.join(dir, 'pending-decisions.json');
      const pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
      pending.next_id = 5;
      pending.decisions.push(
        { id: 'PD-3', question: qVsec, options: [{ label: 'yes' }, { label: 'no' }], recommended: 0, evidence: eVsec, blocks: [8], created_at: '2026-11-23T11:00:00Z' },
        { id: 'PD-4', question: qRoute, options: [{ label: 'yes' }, { label: 'no' }], recommended: 0, evidence: eRoute, blocks: [30], created_at: '2026-11-23T12:00:00Z' },
      );
      fs.writeFileSync(pendingPath, JSON.stringify(pending));

      const hidden = buildDecisionJournal(dir);
      expect(hidden.skipped).toBe(0);
      const json = JSON.stringify(hidden);
      expect(json).not.toContain(qVsec);
      expect(json).not.toContain(eVsec);
      expect(json).not.toContain(qRoute);
      expect(json).not.toContain(eRoute);
      const byId = Object.fromEntries(hidden.records.map((r) => [r.id, r]));
      expect(byId['parked:PD-3']).toMatchObject({ text: 'Security-sensitive decision (details withheld)', reason: null });
      expect(byId['parked:PD-4']).toMatchObject({ text: 'Security-sensitive decision (details withheld)', reason: null });
      expect(byId['parked:PD-2']).toMatchObject({ text: 'Which storage?', reason: 'cost differs' });

      const shown = Object.fromEntries(buildDecisionJournal(dir, { includeSecurityText: true }).records.map((r) => [r.id, r]));
      expect(shown['parked:PD-3']).toMatchObject({ text: qVsec, reason: eVsec });
      expect(shown['parked:PD-4']).toMatchObject({ text: qRoute, reason: eRoute });
    });
  });

  test('owner, scope, finding and decision-log rows on a security-sensitive issue withhold their text unless includeSecurityText', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const change = (file: string, apply: (json: any) => void): void => {
        const json = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        apply(json);
        fs.writeFileSync(path.join(dir, file), JSON.stringify(json));
      };
      change('owner-decisions.json', (j) => j.decisions.push({ date: '2026-11-23', text: 'LEAK owner text', id: 'PD-9', answer: 'LEAK owner answer', refs: [7, 8] }));
      change('config.json', (j) => j.campaign_scope.entries.push({ kind: 'in', text: 'LEAK scope text', reason: 'LEAK scope reason', set_at: '2026-11-21', refs: [8] }));
      change('findings-ledger.json', (j) => j.findings.push(
        { id: 'F-00008', vcode: 'V-QUAL-01', summary: 'LEAK summary', reason: 'LEAK reason', issue_ref: 8, status: 'not-worth', updated_at: '2026-11-27T00:00:00Z' },
        { id: 'F-00009', vcode: 'V-QUAL-01', summary: 'LEAK deferred', reason: 'LEAK reason', issue_ref: 13, deferred_to_issue: 8, gain: 5, effort: 5, status: 'deferred', updated_at: '2026-11-27T00:00:00Z' },
      ));
      const log = path.join(root, 'documentation/reference/decision-log.md');
      fs.appendFileSync(log, '| 8 | reuse | b.ts | LEAK decision | LEAK why |\n');

      const hidden = buildDecisionJournal(dir);
      expect(hidden.skipped).toBe(0);
      expect(JSON.stringify(hidden)).not.toContain('LEAK');
      const byId = Object.fromEntries(hidden.records.map((r) => [r.id, r]));
      const withheld = 'Security-sensitive decision (details withheld)';
      expect(byId['owner:PD-9']).toMatchObject({ text: withheld, outcome: null, refs: { issues: [7, 8] } });
      expect(byId['campaign_scope#3']).toMatchObject({ text: withheld, reason: null, outcome: 'in' });
      expect(byId['pareto:F-00008']).toMatchObject({ text: 'V-QUAL-01', reason: null, outcome: 'not-worth' });
      expect(byId['pareto:F-00009']).toMatchObject({ text: 'V-QUAL-01', reason: null });
      expect(byId['impl:8#1']).toMatchObject({ text: withheld, reason: null, outcome: 'reuse' });
      expect(byId['owner:PD-1']).toMatchObject({ text: 'Approve design for #7', outcome: 'approve' });

      const shown = buildDecisionJournal(dir, { includeSecurityText: true });
      expect(JSON.stringify(shown).match(/LEAK/g)).toHaveLength(10);
    });
  });

  test('out-of-order and malformed routing_decisions rows still keep the highest-id route for security redaction', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const queuePath = path.join(dir, 'queue.json');
      const queue = JSON.parse(fs.readFileSync(queuePath, 'utf8'));
      const secretPareto = 'SSRF vector in webhook fetcher';
      queue.issues['22'] = { title: 'Harden webhook fetcher', pareto: { gain: 7, effort: 4, priority: 49, scored_at: '2026-11-29T00:00:00Z', rationale: secretPareto } };
      fs.writeFileSync(queuePath, JSON.stringify(queue));

      const ledgerPath = path.join(dir, 'findings-ledger.json');
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      ledger.routing_decisions.push(
        { id: 'R-00022', issue_ref: 22, route: { security_review_required: true, plan_mode: 'full' }, rationale: 'needs security audit', created_at: '2026-11-28T10:00:00Z' },
        { id: 'R-00021', issue_ref: 22, route: { security_review_required: false, plan_mode: 'quick' }, rationale: 'initial pass', created_at: '2026-11-28T09:00:00Z' },
        { id: 'R-00023', issue_ref: 22, route: null, rationale: 'malformed row', created_at: '2026-11-28T11:00:00Z' },
      );
      fs.writeFileSync(ledgerPath, JSON.stringify(ledger));

      const qSecret = 'Allow private IP webhook targets?';
      const eSecret = 'metadata endpoint reachable via redirect';
      const pendingPath = path.join(dir, 'pending-decisions.json');
      const pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
      pending.next_id = 6;
      pending.decisions.push({ id: 'PD-5', question: qSecret, options: [{ label: 'no' }, { label: 'yes' }], recommended: 0, evidence: eSecret, blocks: [22], created_at: '2026-11-29T01:00:00Z' });
      fs.writeFileSync(pendingPath, JSON.stringify(pending));

      const hidden = buildDecisionJournal(dir);
      expect(hidden.skipped).toBe(0);
      const json = JSON.stringify(hidden);
      expect(json).not.toContain(secretPareto);
      expect(json).not.toContain(qSecret);
      expect(json).not.toContain(eSecret);
      expect(hidden.records.find((r) => r.id === 'pareto:22')).toMatchObject({ reason: null });
      expect(hidden.records.find((r) => r.id === 'parked:PD-5')).toMatchObject({ text: 'Security-sensitive decision (details withheld)', reason: null });

      const shown = buildDecisionJournal(dir, { includeSecurityText: true });
      expect(shown.records.find((r) => r.id === 'pareto:22')?.reason).toBe(secretPareto);
      expect(shown.records.find((r) => r.id === 'parked:PD-5')).toMatchObject({ text: qSecret, reason: eSecret });
    });
  });
});

describe('read-only', () => {
  const snapshot = (root: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (d: string): void => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(root, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    });
    walk(root);
    return out;
  };
  test('building the journal leaves every file under the repo unchanged', () => {
    withTempDir('journal', (root) => {
      const dir = buildFixture(root);
      const before = snapshot(root);
      buildDecisionJournal(dir, { includeArchives: true, includeSecurityText: true });
      expect(snapshot(root)).toEqual(before);
    });
  });
});

describe('checkRecord', () => {
  const good = (): DecisionRecord => ({
    id: 'owner:PD-1', kind: 'owner', at: '2026-12-01', actor: 'owner', repo: 'o/r', refs: { issues: [], prs: [] },
    text: 't', reason: null, outcome: null, pareto: null, source: { store: 's', locator: 'l' },
  });
  test('accepts a well-formed record', () => expect(checkRecord(good(), SECTION)).toEqual([]));
  test.each([
    ['an unknown kind', { kind: 'nope' }, 'kind must be one of'],
    ['an outcome outside the kind enum', { kind: 'pareto', outcome: 'maybe' }, 'outcome must be one of'],
    ['a bad date', { at: 'yesterday' }, 'at must be an ISO date'],
    ['non-numeric refs', { refs: { issues: ['x'], prs: [] } }, 'refs must be'],
    ['an empty text', { text: '' }, 'text must be a non-empty string'],
  ])('rejects %s', (_l, patch, message) => {
    expect(checkRecord({ ...good(), ...patch }, SECTION).join(';')).toContain(message);
  });
  test('rejects a missing required field', () => {
    const { source: _omit, ...rest } = good();
    expect(checkRecord(rest, SECTION)).toContain('source is missing');
  });
});
