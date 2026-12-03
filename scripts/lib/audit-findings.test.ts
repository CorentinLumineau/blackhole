import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './fs.ts';
import {
  computeDedupKey,
  dedupFindings,
  loadContract,
  mapToIssueDrafts,
  mapToLedgerRows,
  validateFindingsEnvelope,
  type AuditFinding,
} from './audit-findings.ts';

const contract = loadContract();

const finding = (over: Partial<AuditFinding> = {}): AuditFinding => ({
  id: 'A-1',
  dimension: 'security',
  severity: 'HIGH',
  title: 'Hardcoded token',
  file: 'src/a.ts',
  evidence: 'const t = "x"',
  remediation: 'move to env',
  dedup_key: 'contract-key-1',
  ...over,
});

const ctx = { issue_ref: 12, pr_ref: null, phase: 'hunt' as const, now: new Date('2026-12-03T00:00:00Z') };

describe('loadContract', () => {
  it('loads the vendored snapshot at major 1', () => {
    expect(contract.contract_version).toMatch(/^1\./);
    expect(contract.envelope.required_fields).toContain('dedup_key');
  });

  it('throws on a 2.0.0 fixture', () => {
    const dir = makeTempDir('audit-contract');
    const p = path.join(dir, 'c.json');
    fs.writeFileSync(p, JSON.stringify({ ...contract, contract_version: '2.0.0' }));
    expect(() => loadContract(p)).toThrow(/contract_version/);
  });

  it('throws on malformed JSON', () => {
    const dir = makeTempDir('audit-contract');
    const p = path.join(dir, 'c.json');
    fs.writeFileSync(p, '{nope');
    expect(() => loadContract(p)).toThrow();
  });
});

describe('validateFindingsEnvelope', () => {
  it('accepts a valid envelope', () => {
    const r = validateFindingsEnvelope({ contract_version: '1.2.0', findings: [finding()] }, contract);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.findings).toHaveLength(1);
  });

  it('rejects an unknown major', () => {
    const r = validateFindingsEnvelope({ contract_version: '2.0.0', findings: [finding()] }, contract);
    expect(r.ok).toBe(false);
  });

  it('rejects a missing required field', () => {
    const { remediation: _r, ...broken } = finding();
    const r = validateFindingsEnvelope({ findings: [broken] }, contract);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(' ')).toContain('remediation');
  });

  it('rejects a severity outside the scale', () => {
    const r = validateFindingsEnvelope({ findings: [finding({ severity: 'SEVERE' })] }, contract);
    expect(r.ok).toBe(false);
  });

  it('rejects an unknown dimension', () => {
    const r = validateFindingsEnvelope({ findings: [finding({ dimension: 'vibes' })] }, contract);
    expect(r.ok).toBe(false);
  });

  it('rejects a non-object input', () => {
    expect(validateFindingsEnvelope(null, contract).ok).toBe(false);
  });
});

describe('computeDedupKey', () => {
  it('is 16 hex chars and ignores case and whitespace', () => {
    const a = computeDedupKey({ dimension: 'security', file: 'a.ts', title: 'Hardcoded  Token' });
    const b = computeDedupKey({ dimension: 'security', file: 'a.ts', title: ' hardcoded token ' });
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
  });

  it('prefers rule over title and differs by file', () => {
    const base = { dimension: 'security', file: 'a.ts', title: 't' };
    expect(computeDedupKey({ ...base, rule: 'R1' })).not.toBe(computeDedupKey(base));
    expect(computeDedupKey({ ...base, file: 'b.ts' })).not.toBe(computeDedupKey(base));
  });
});

describe('mapToLedgerRows', () => {
  it('valid envelope maps to ledger rows', () => {
    const rows = mapToLedgerRows([finding(), finding({ id: 'A-2', severity: 'LOW', title: 'other' })], ctx);
    expect(rows).toHaveLength(2);
    expect(rows[0].vcode).toBe('V-AUDIT-04');
    expect(rows[0].severity).toBe('BLOCK');
    expect(rows[1].severity).toBe('WARN');
    expect(rows[0].summary).toContain('[audit:');
    expect(rows[0].status).toBe('open');
    expect(rows[0].issue_ref).toBe(12);
    expect(rows[0].file).toBe('src/a.ts');
  });
});

describe('mapToIssueDrafts', () => {
  it('builds title, label and dedup marker', () => {
    const [d] = mapToIssueDrafts([finding()], { skill: 'x-analyze', mode: 'quality', repo: 'org/repo' });
    expect(d.title.startsWith('[audit] x-analyze quality')).toBe(true);
    expect(d.title).toContain('org/repo');
    expect(d.labels).toEqual(['audit/remediation']);
    expect(d.body).toContain(`<!-- audit-dedup: ${computeDedupKey(finding())} -->`);
    expect(d.body).toContain('category: audit');
  });
});

describe('dedupFindings', () => {
  it('duplicates against ledger, open issues and a prior run are dropped', () => {
    const a = finding({ id: 'a', title: 'alpha', dedup_key: 'ka' });
    const b = finding({ id: 'b', title: 'beta', dedup_key: 'kb' });
    const c = finding({ id: 'c', title: 'gamma', dedup_key: 'kc' });
    const fresh = finding({ id: 'd', title: 'delta', dedup_key: 'kd' });
    const r = dedupFindings([a, b, c, fresh], {
      priorRuns: [[finding({ id: 'old', title: 'alpha', dedup_key: 'zz' })]],
      openIssueBodies: [`x <!-- audit-dedup: ${computeDedupKey(b)} --> y`],
      ledgerSummaries: ['something [audit:kc] else'],
    });
    expect(r.kept.map((f) => f.id)).toEqual(['d']);
    const reasons = Object.fromEntries(r.dropped.map((x) => [x.finding.id, x.reason]));
    expect(reasons).toEqual({ a: 'prior-run', b: 'open-issue', c: 'ledger' });
  });

  it('keeps everything when corpora are empty', () => {
    const r = dedupFindings([finding()], { priorRuns: [], openIssueBodies: [], ledgerSummaries: [] });
    expect(r.kept).toHaveLength(1);
    expect(r.dropped).toHaveLength(0);
  });
});
