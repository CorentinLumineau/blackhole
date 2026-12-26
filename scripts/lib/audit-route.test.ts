import { closedIssues } from './campaign-status/merged.ts';
import { describe, expect, it } from 'bun:test';
import { attributionLines } from './attribution.ts';
import * as fs from 'fs';
import * as path from 'path';
import { loadContract, validateFindingsEnvelope, type AuditFinding, type IssueDraft } from './audit-findings.ts';
import { assertCheckoutMatches, dispatchRoute, ledgerRowsFor, reportDir, resolveAuditTarget, runAudit, slugOfRemote, type AuditOps, type AuditRouteIssue } from './audit-route.ts';
import { validateAuditor } from './worker-json/validators/auditor.ts';

const contract = loadContract();
const scope = { auditLabels: ['audit'] };

const issue = (over: Partial<AuditRouteIssue> = {}): AuditRouteIssue => ({
  number: 40,
  title: '[audit] x-analyze full — other-repo (run après 12 PRs)',
  body: 'dimension: security\nrepo: acme/other-repo\n',
  labels: [{ name: 'audit' }, { name: 'ready' }],
  ...over,
});

const finding = (id: string, over: Partial<AuditFinding> = {}): AuditFinding => ({
  id,
  dimension: 'security',
  severity: 'HIGH',
  title: `Finding ${id}`,
  file: `src/${id}.ts`,
  evidence: 'e',
  remediation: 'r',
  dedup_key: `key-${id}`,
  ...over,
});

type Calls = { writes: Record<string, string>; prs: unknown[]; issues: IssueDraft[]; repos: string[] };

const stub = (over: Partial<AuditOps> = {}): { ops: AuditOps; calls: Calls } => {
  const calls: Calls = { writes: {}, prs: [], issues: [], repos: [] };
  const ops: AuditOps = {
    writeFile: (repo, rel, content) => {
      calls.repos.push(repo);
      calls.writes[rel] = content;
    },
    priorFindings: () => [],
    openRemediationBodies: async () => [],
    ledgerSummaries: () => [],
    openDraftPr: async (repo, p) => {
      calls.repos.push(repo);
      calls.prs.push(p);
      return { number: 7, url: `https://github.com/${repo}/pull/7` };
    },
    createIssue: async (repo, d) => {
      calls.repos.push(repo);
      calls.issues.push(d);
      return 100 + calls.issues.length;
    },
    ...over,
  };
  return { ops, calls };
};

const run = (ops: AuditOps, findings: AuditFinding[], configRepo = 'acme/blackhole') =>
  runAudit({ issue: issue(), configRepo, envelope: { contract_version: contract.contract_version, findings }, run: 3, base: 'main', now: new Date('2026-12-04T00:00:00Z'), reportBody: '# Report' }, ops);

describe('dispatchRoute', () => {
  it('routes an audit-labelled issue to audit and any other issue to feature', () => {
    expect(dispatchRoute(issue(), scope)).toBe('audit');
    expect(dispatchRoute(issue({ labels: [{ name: 'ready' }] }), scope)).toBe('feature');
  });

  it('routes everything to feature when the audit bypass is turned off', () => {
    expect(dispatchRoute(issue(), { auditLabels: [] })).toBe('feature');
  });
});

describe('resolveAuditTarget', () => {
  it('reads skill, mode, dimension and the issue repo, not the campaign repo', () => {
    expect(resolveAuditTarget(issue(), 'acme/blackhole', contract)).toEqual({ skill: 'x-analyze', mode: 'full', repo: 'acme/other-repo', dimension: 'security' });
  });

  it('qualifies a bare title repo with the campaign owner', () => {
    expect(resolveAuditTarget(issue({ body: 'dimension: docs\n' }), 'acme/blackhole', contract).repo).toBe('acme/other-repo');
  });

  it('rejects a dimension outside the contract and a missing dimension', () => {
    expect(() => resolveAuditTarget(issue({ body: 'dimension: vibes\n' }), 'a/b', contract)).toThrow('not in the audit contract');
    expect(() => resolveAuditTarget(issue({ body: '' }), 'a/b', contract)).toThrow('no "dimension');
  });

  it('builds the report directory from the contract pattern', () => {
    expect(reportDir(contract, 'security', 3)).toBe('documentation/audits/security/run-3/');
    for (const bad of [NaN, 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => reportDir(contract, 'security', bad)).toThrow('audit run number must be a positive integer');
    }
  });
});

describe('runAudit', () => {
  it('writes a contract-valid findings.json and a report, opens exactly one draft PR on the issue repo', async () => {
    const { ops, calls } = stub();
    const result = await run(ops, [finding('A-1'), finding('A-2')]);
    const dir = 'documentation/audits/security/run-3/';
    expect(Object.keys(calls.writes).sort()).toEqual([`${dir}findings.json`, `${dir}report.md`]);
    const written = JSON.parse(calls.writes[`${dir}findings.json`]);
    expect(validateFindingsEnvelope(written, contract).ok).toBe(true);
    expect(calls.writes[`${dir}report.md`]).toContain('type: audit');
    expect(calls.prs).toHaveLength(1);
    expect(result.pr).toEqual({ number: 7, url: 'https://github.com/acme/other-repo/pull/7', draft: true });
    expect(validateAuditor(result)).toEqual([]);
  });

  it('writes no AI attribution line into the draft PR body or a remediation issue body', async () => {
    const { ops, calls } = stub();
    await run(ops, [finding('A-1'), finding('A-2')]);
    const bodies = [...(calls.prs as Array<{ body: string }>).map((p) => p.body), ...calls.issues.map((d) => d.body)];
    expect(bodies).toHaveLength(3);
    expect(bodies.flatMap(attributionLines)).toEqual([]);
  });

  it('targets the issue repo for every forge call even when config.repo differs', async () => {
    const { ops, calls } = stub();
    await run(ops, [finding('A-1')], 'someone/else');
    expect(new Set(calls.repos)).toEqual(new Set(['acme/other-repo']));
  });

  it('files N audit/remediation issues on the first run and none on an identical second run', async () => {
    const first = stub();
    const findings = [finding('A-1'), finding('A-2'), finding('A-3')];
    const r1 = await run(first.ops, findings);
    expect(first.calls.issues).toHaveLength(3);
    expect(first.calls.issues.every((d) => d.labels.includes('audit/remediation'))).toBe(true);
    expect(r1.remediations.every((r) => r.dedup === 'new' && typeof r.issue === 'number')).toBe(true);

    const second = stub({ priorFindings: () => [findings], openRemediationBodies: async () => first.calls.issues.map((d) => d.body) });
    const r2 = await run(second.ops, findings);
    expect(second.calls.issues).toHaveLength(0);
    expect(r2.remediations.map((r) => r.dedup)).toEqual(['prior-run', 'prior-run', 'prior-run']);
    expect(validateAuditor(r2)).toEqual([]);
  });

  it('drops a finding already held by an open remediation issue', async () => {
    const holder = stub();
    await run(holder.ops, [finding('A-1')]);
    const { ops, calls } = stub({ openRemediationBodies: async () => holder.calls.issues.map((d) => d.body) });
    const r = await run(ops, [finding('A-1'), finding('A-9')]);
    expect(calls.issues).toHaveLength(1);
    expect(r.remediations).toEqual([
      { finding_id: 'A-1', issue: null, dedup: 'open-issue' },
      { finding_id: 'A-9', issue: 101, dedup: 'new' },
    ]);
  });

  it('refuses an envelope the contract rejects before writing anything', async () => {
    const { ops, calls } = stub();
    await expect(runAudit({ issue: issue(), configRepo: 'a/b', envelope: { findings: [{ id: 'x' }] }, run: 1, base: 'main', now: new Date(), reportBody: '' }, ops)).rejects.toThrow('findings envelope rejected');
    expect(Object.keys(calls.writes)).toHaveLength(0);
    expect(calls.prs).toHaveLength(0);
  });

  it('refuses a non-positive or non-integer run number before any file or forge write (#3641)', async () => {
    for (const bad of [NaN, 0, -1, 1.5, Infinity]) {
      const { ops, calls } = stub();
      await expect(
        runAudit({ issue: issue(), configRepo: 'acme/blackhole', envelope: { contract_version: contract.contract_version, findings: [finding('A-1')] }, run: bad, base: 'main', now: new Date(), reportBody: '# Report' }, ops),
      ).rejects.toThrow('audit run number must be a positive integer');
      expect(Object.keys(calls.writes)).toHaveLength(0);
      expect(calls.issues).toHaveLength(0);
      expect(calls.prs).toHaveLength(0);
    }
  });

  it('exposes exactly the declared AuditOps surface, with no merge or ready operation', () => {
    expect(Object.keys(stub().ops).sort()).toEqual(['createIssue', 'ledgerSummaries', 'openDraftPr', 'openRemediationBodies', 'priorFindings', 'writeFile']);
    for (const f of ['audit-route.ts', '../audit-route.ts']) {
      const src = fs.readFileSync(path.join(import.meta.dirname, f), 'utf-8');
      expect(src).not.toMatch(/gh['",\s]+pr['",\s]+(merge|ready)|--draft=false|\/merge|mergePull|--auto|markReady/);
    }
  });

  it('files issues before opening the draft PR and passes this run to priorFindings', async () => {
    const order: string[] = [];
    let excluded = -1;
    const { ops } = stub({
      priorFindings: (_r, _d, ex) => {
        excluded = ex;
        return [];
      },
      createIssue: async () => (order.push('issue'), 1),
      openDraftPr: async () => (order.push('pr'), { number: 7, url: 'u' }),
    });
    await run(ops, [finding('A-1')]);
    expect(order).toEqual(['issue', 'pr']);
    expect(excluded).toBe(3);
  });
});

describe('target safety', () => {
  it('rejects a skill or mode outside [A-Za-z0-9_-]', () => {
    expect(() => resolveAuditTarget(issue({ title: '[audit] x;rm full — acme/r' }), 'a/b')).toThrow('skill/mode');
    expect(() => resolveAuditTarget(issue({ title: '[audit] x-analyze fu$ll — acme/r' }), 'a/b')).toThrow('skill/mode');
  });
  it('rejects a repo that is not an owner/name slug', () => {
    expect(() => resolveAuditTarget(issue({ body: 'dimension: security\nrepo: acme/o/r\n' }), 'a/b')).toThrow('owner/name');
  });
  it('compares the target repo with the checkout origin', () => {
    expect(slugOfRemote('git@github.com:acme/other-repo.git')).toBe('acme/other-repo');
    expect(slugOfRemote('https://github.com/acme/other-repo')).toBe('acme/other-repo');
    expect(() => assertCheckoutMatches('acme/other-repo', 'https://github.com/acme/other-repo.git')).not.toThrow();
    expect(() => assertCheckoutMatches('acme/other-repo', 'https://github.com/acme/blackhole.git')).toThrow('does not match');
  });
});

describe('below-threshold findings', () => {
  it('files only the worth finding, keeps both in findings.json and ledger rows', async () => {
    const { ops, calls } = stub();
    const findings = [finding('A-1'), finding('A-2', { severity: 'LOW' })];
    const r = await run(ops, findings);
    expect(calls.issues).toHaveLength(1);
    expect(r.remediations).toEqual([
      { finding_id: 'A-1', issue: 101, dedup: 'new' },
      { finding_id: 'A-2', issue: null, dedup: 'below-threshold' },
    ]);
    const saved = JSON.parse(Object.entries(calls.writes).find(([k]) => k.endsWith('findings.json'))![1]);
    expect(saved.findings.map((f: AuditFinding) => f.id)).toEqual(['A-1', 'A-2']);
    expect(ledgerRowsFor(findings, r, new Date('2026-12-04T00:00:00Z'))).toHaveLength(2);
    expect(validateAuditor(r)).toEqual([]);
  });
});

describe('ledgerRowsFor', () => {
  it('drafts a row only for findings filed as new issues', () => {
    const rows = ledgerRowsFor([finding('A-1'), finding('A-2')], { issue: 40, pr: { number: 7, url: 'u', draft: true }, remediations: [
      { finding_id: 'A-1', issue: null, dedup: 'open-issue' },
      { finding_id: 'A-2', issue: 101, dedup: 'new' },
    ] }, new Date('2026-12-04T00:00:00Z'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ issue_ref: 40, pr_ref: 7, file: 'src/A-2.ts', status: 'open' });
  });
});

describe('validateAuditor', () => {
  const ok = {
    status: 'complete', issue: 1, audited_repo: 'a/b', dimension: 'docs', mode: 'full', report_path: 'r', findings_path: 'f',
    pr: { number: 2, url: 'u', draft: true }, remediations: [{ finding_id: 'A', issue: 5, dedup: 'new' }],
  };
  it('accepts a complete return', () => expect(validateAuditor(ok)).toEqual([]));
  it('rejects a non-draft PR', () => expect(validateAuditor({ ...ok, pr: { ...ok.pr, draft: false } })).toContain('pr.draft: must be true (the audit PR is always a draft)'));
  it('rejects a deduped row that carries an issue number', () =>
    expect(validateAuditor({ ...ok, remediations: [{ finding_id: 'A', issue: 5, dedup: 'ledger' }] }).join()).toContain('expected null'));
  it('rejects an unknown status and requires a note when blocked', () => {
    expect(validateAuditor({ ...ok, status: 'ready' }).join()).toContain('invalid enum value');
    expect(validateAuditor({ status: 'blocked', issue: 1 })).toContain('note: required');
  });
});

describe('the audit pull request body', () => {
  const bodyFor = async (configRepo: string, over: Partial<AuditRouteIssue>) => {
    const { ops, calls } = stub();
    await runAudit({ issue: issue(over), configRepo, envelope: { contract_version: contract.contract_version, findings: [] }, run: 3, base: 'main', now: new Date('2026-12-04T00:00:00Z'), reportBody: '# Report' }, ops);
    return (calls.prs[0] as { body: string }).body;
  };

  it('closes the audit issue on merge, qualified when the audited repo is another one', async () => {
    expect(closedIssues(await bodyFor('acme/blackhole', { body: 'dimension: security\nrepo: acme/blackhole\n' }))).toEqual([40]);
    expect(await bodyFor('acme/blackhole', {})).toContain('Closes acme/blackhole#40');
  });
});
