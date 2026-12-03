import { createHash } from 'node:crypto';
import * as path from 'path';
import { root } from '../checks/check-utils.ts';
import { readJsonFile } from './fs.ts';
import { MERCURE_SEVERITY_TIERS } from './worker-json/constants.ts';

// Adapter for the Mercure-owned audit contract vendored at documentation/audits/mercure-audit-contract.json.
// Pure: no network and no ledger write; the orchestrator stays the single writer of the ledger.

export type AuditContract = {
  contract_version: string;
  synced_at: string;
  source: string;
  source_status: string;
  envelope: { required_fields: string[] };
  severity_scale: string[];
  dimensions: string[];
  labels: { audit: string; remediation: string };
  issue_title_format: string;
  report_path_pattern: string;
  report_frontmatter_keys: string[];
  category: string;
};

export type AuditFinding = {
  id: string;
  dimension: string;
  severity: string;
  title: string;
  file: string;
  evidence: string;
  remediation: string;
  dedup_key: string;
  rule?: string;
};

export type LedgerRowDraft = {
  vcode: 'V-AUDIT-04';
  severity: 'BLOCK' | 'WARN';
  file: string;
  line: null;
  issue_ref: number;
  pr_ref: number | null;
  phase: 'hunt' | 'review';
  status: 'open';
  summary: string;
  created_at: string;
};

export type IssueDraft = { title: string; labels: string[]; body: string };

export const CONTRACT_PATH = path.join(root, 'documentation', 'audits', 'mercure-audit-contract.json');

const SUPPORTED_MAJOR = /^1\.\d+\.\d+$/;
const MAJOR_OF = /^(\d+)\./;

export const loadContract = (contractPath: string = CONTRACT_PATH): AuditContract => {
  const c = readJsonFile(contractPath, contractPath) as AuditContract;
  if (typeof c?.contract_version !== 'string' || !SUPPORTED_MAJOR.test(c.contract_version)) {
    throw new Error(`${contractPath}: unsupported contract_version ${JSON.stringify(c?.contract_version)} (only major 1 is accepted)`);
  }
  return c;
};

export const validateFindingsEnvelope = (
  input: unknown,
  contract: AuditContract,
): { ok: true; findings: AuditFinding[] } | { ok: false; errors: string[] } => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, errors: ['envelope must be an object with a findings array'] };
  }
  const env = input as { contract_version?: unknown; findings?: unknown };
  const errors: string[] = [];
  if (env.contract_version !== undefined) {
    const major = typeof env.contract_version === 'string' ? MAJOR_OF.exec(env.contract_version)?.[1] : undefined;
    if (major !== '1') errors.push(`unsupported contract_version ${JSON.stringify(env.contract_version)}`);
  }
  if (!Array.isArray(env.findings)) {
    return { ok: false, errors: [...errors, 'findings must be an array'] };
  }
  env.findings.forEach((raw, i) => {
    const f = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    for (const field of contract.envelope.required_fields) {
      if (typeof f[field] !== 'string' || f[field] === '') errors.push(`findings[${i}]: missing or empty field ${field}`);
    }
    if (typeof f.severity === 'string' && !contract.severity_scale.includes(f.severity)) {
      errors.push(`findings[${i}]: severity ${f.severity} not in scale`);
    }
    if (typeof f.dimension === 'string' && !contract.dimensions.includes(f.dimension)) {
      errors.push(`findings[${i}]: dimension ${f.dimension} not in contract`);
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, findings: env.findings as AuditFinding[] };
};

const normalize = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

export const computeDedupKey = (f: Pick<AuditFinding, 'dimension' | 'file' | 'title'> & { rule?: string }): string =>
  createHash('sha256')
    .update(`${f.dimension}|${f.file}|${normalize(f.rule ?? f.title)}`, 'utf-8')
    .digest('hex')
    .slice(0, 16);

export const mapToLedgerRows = (
  findings: AuditFinding[],
  ctx: { issue_ref: number; pr_ref: number | null; phase: 'hunt' | 'review'; now: Date },
): LedgerRowDraft[] =>
  findings.map((f) => ({
    vcode: 'V-AUDIT-04',
    severity: MERCURE_SEVERITY_TIERS[f.severity] ?? 'WARN',
    file: f.file,
    line: null,
    issue_ref: ctx.issue_ref,
    pr_ref: ctx.pr_ref,
    phase: ctx.phase,
    status: 'open',
    summary: `[audit:${computeDedupKey(f)}] ${f.dimension} ${f.severity}: ${f.title}`,
    created_at: ctx.now.toISOString(),
  }));

export const mapToIssueDrafts = (
  findings: AuditFinding[],
  ctx: { skill: string; mode: string; repo: string },
  contract: AuditContract = loadContract(),
): IssueDraft[] =>
  findings.map((f) => ({
    title: contract.issue_title_format
      .replace('<skill>', ctx.skill)
      .replace('<mode>', ctx.mode)
      .replace('<repo>', ctx.repo)
      .replace(/ …$/, ` ${f.title}`),
    labels: [contract.labels.remediation],
    body: [
      `<!-- audit-dedup: ${computeDedupKey(f)} -->`,
      `category: ${contract.category}`,
      `dimension: ${f.dimension}`,
      `severity: ${f.severity}`,
      `file: ${f.file}`,
      '',
      '## Evidence',
      f.evidence,
      '',
      '## Remediation',
      f.remediation,
    ].join('\n'),
  }));

export type DedupReason = 'prior-run' | 'open-issue' | 'ledger';

export const dedupFindings = (
  findings: AuditFinding[],
  corpora: { priorRuns: AuditFinding[][]; openIssueBodies: string[]; ledgerSummaries: string[] },
): { kept: AuditFinding[]; dropped: { finding: AuditFinding; reason: DedupReason }[] } => {
  const prior = new Set(corpora.priorRuns.flat().flatMap((p) => [p.dedup_key, computeDedupKey(p)]));
  const kept: AuditFinding[] = [];
  const dropped: { finding: AuditFinding; reason: DedupReason }[] = [];
  for (const f of findings) {
    const keys = [f.dedup_key, computeDedupKey(f)];
    let reason: DedupReason | null = null;
    if (keys.some((k) => prior.has(k))) reason = 'prior-run';
    else if (corpora.openIssueBodies.some((b) => keys.some((k) => b.includes(`<!-- audit-dedup: ${k} -->`)))) reason = 'open-issue';
    else if (corpora.ledgerSummaries.some((s) => keys.some((k) => s.includes(`[audit:${k}]`)))) reason = 'ledger';
    if (reason) dropped.push({ finding: f, reason });
    else kept.push(f);
  }
  return { kept, dropped };
};
