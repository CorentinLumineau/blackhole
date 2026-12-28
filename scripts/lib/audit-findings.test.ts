import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from './test-fixtures.ts';
import { parseParetoLine } from './pareto.ts';
import {
  computeDedupKey,
  dedupFindings,
  loadContract,
  mapToIssueDrafts,
  mapToLedgerRows,
  scoreFinding,
  splitByWorth,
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
    withTempDir('audit-contract', (dir) => {
      const p = path.join(dir, 'c.json');
      fs.writeFileSync(p, JSON.stringify({ ...contract, contract_version: '2.0.0' }));
      expect(() => loadContract(p)).toThrow(/contract_version/);
    });
  });

  it('throws on malformed JSON', () => {
    withTempDir('audit-contract', (dir) => {
      const p = path.join(dir, 'c.json');
      fs.writeFileSync(p, '{nope');
      expect(() => loadContract(p)).toThrow();
    });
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

  it('accepts a finding with a valid non-empty string rule', () => {
    const r = validateFindingsEnvelope({ findings: [finding({ rule: 'no-hardcoded-secrets' })] }, contract);
    expect(r.ok).toBe(true);
  });

  it.each([[42], [null], [true], [[]], [''], ['   ']])('rejects invalid optional rule=%p', (rule) => {
    const r = validateFindingsEnvelope({ findings: [{ ...finding(), rule }] }, contract);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain('findings[0]: rule must be a non-empty string');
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

  it('falls back to title when rule is blank or non-string so distinct findings do not collide', () => {
    const a = { dimension: 'security', file: 'a.ts', title: 'Hardcoded token' };
    const b = { dimension: 'security', file: 'a.ts', title: 'SQL injection' };
    expect(computeDedupKey({ ...a, rule: '' })).toBe(computeDedupKey(a));
    expect(computeDedupKey({ ...a, rule: '   ' })).toBe(computeDedupKey(a));
    expect(computeDedupKey({ ...a, rule: 42 as unknown as string })).toBe(computeDedupKey(a));
    expect(computeDedupKey({ ...a, rule: '' })).not.toBe(computeDedupKey({ ...b, rule: '' }));
    expect(computeDedupKey({ ...a, rule: '   ' })).not.toBe(computeDedupKey({ ...b, rule: '   ' }));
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
    expect(d.labels).toEqual(['audit/remediation', 'pareto:P3']);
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

describe('optional gain and effort', () => {
  const envelope = (over: Record<string, unknown>) => ({ contract_version: '1.2.0', findings: [{ ...finding(), ...over }] });

  it('accepts a finding with and without gain/effort', () => {
    expect(validateFindingsEnvelope(envelope({}), contract).ok).toBe(true);
    expect(validateFindingsEnvelope(envelope({ gain: 9, effort: 2 }), contract).ok).toBe(true);
  });

  it.each([
    ['gain', 0],
    ['effort', 11],
    ['gain', 5.5],
    ['gain', '5'],
  ])('rejects %s=%p', (key, value) => {
    const r = validateFindingsEnvelope(envelope({ [key]: value }), contract);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors).toContain('findings[0]: gain|effort must be an integer in 1..10');
  });

  it('scores an unscored finding from its severity', () => {
    expect(scoreFinding(finding({ severity: 'HIGH' }))).toEqual({ gain: 7, effort: 5, priority: 42 });
    expect(scoreFinding(finding({ severity: 'LOW' })).priority).toBe(18);
    expect(scoreFinding(finding({ gain: 9, effort: 2 }))).toEqual({ gain: 9, effort: 2, priority: 81 });
  });

  it('puts an unscored LOW below the floor and an unscored MEDIUM at it', () => {
    const { worth, below } = splitByWorth([finding({ id: 'L', severity: 'LOW' }), finding({ id: 'M', severity: 'MEDIUM' })]);
    expect(below.map((f) => f.id)).toEqual(['L']);
    expect(worth.map((f) => f.id)).toEqual(['M']);
  });

  it('drafts one Pareto line and the pareto label', () => {
    const [d] = mapToIssueDrafts([finding()], { skill: 's', mode: 'm', repo: 'a/b' }, contract);
    expect(d.body.split('\n').filter((l) => l.startsWith('Pareto:'))).toEqual(['Pareto: gain=7 effort=5 priority=42']);
    expect(d.labels).toEqual(['audit/remediation', 'pareto:P3']);
    expect(parseParetoLine(d.body)).toEqual({ gain: 7, effort: 5, priority: 42 });
    const [hi] = mapToIssueDrafts([finding({ gain: 9, effort: 2 })], { skill: 's', mode: 'm', repo: 'a/b' }, contract);
    expect(hi.body).toContain('Pareto: gain=9 effort=2 priority=81');
    expect(hi.labels).toEqual(['audit/remediation', 'pareto:P1']);
  });
});
