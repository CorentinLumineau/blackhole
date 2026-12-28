import { isAuditIssue, type CampaignScope } from '../forge-scope.ts';
import {
  dedupFindings,
  loadContract,
  mapToIssueDrafts,
  validateFindingsEnvelope,
  type AuditContract,
  type AuditFinding,
  type DedupReason,
  type IssueDraft,
  type LedgerRowDraft,
  mapToLedgerRows,
  splitByWorth,
} from './audit-findings.ts';

// The audit route: a claimed audit issue bypasses plan/implement. This module holds
// the deterministic parts: the dispatch predicate, target resolution from the issue, and the
// orchestration of report -> findings.json -> ONE draft PR -> deduped remediation issues behind an
// injected `AuditOps`. `AuditOps` deliberately has no merge or ready-for-review operation, so the
// route cannot merge by construction. The findings contract itself is `audit-findings.ts`'s.

export type AuditRouteIssue = { number: number; title: string; body: string; labels: { name: string }[] };

export type AuditTarget = { skill: string; mode: string; repo: string; dimension: string };

export type PriorFindings = AuditFinding[][];

export type AuditOps = {
  /** Writes `content` at repo-relative `relPath` inside the audited repo's checkout. */
  writeFile(repo: string, relPath: string, content: string): void;
  /** The `findings.json` envelopes of earlier runs of this dimension, never run `excludeRun` (this run's own, left by an earlier attempt). */
  priorFindings(repo: string, dimension: string, excludeRun: number): PriorFindings;
  /** Bodies of the audited repo's open `audit/remediation` issues. */
  openRemediationBodies(repo: string): Promise<string[]>;
  /** Summaries of the campaign ledger rows. */
  ledgerSummaries(): string[];
  /** Opens a DRAFT pull request on `repo`; the implementation must create it as a draft. */
  openDraftPr(repo: string, params: { title: string; body: string; head: string; base: string }): Promise<{ number: number; url: string }>;
  /** Files one remediation issue on `repo`. */
  createIssue(repo: string, draft: IssueDraft): Promise<number>;
};

export type AuditRemediation = { finding_id: string; issue: number | null; dedup: 'new' | 'below-threshold' | DedupReason };

export type AuditorReturn = {
  status: 'complete';
  issue: number;
  audited_repo: string;
  dimension: string;
  mode: string;
  report_path: string;
  findings_path: string;
  pr: { number: number; url: string; draft: true } | null;
  remediations: AuditRemediation[];
};

/** `audit` for an issue carrying one of the scope's audit labels (the ingest marker), else `feature`. */
export const dispatchRoute = (issue: Pick<AuditRouteIssue, 'labels'>, scope: CampaignScope): 'audit' | 'feature' =>
  isAuditIssue(issue, scope) ? 'audit' : 'feature';

const TITLE = /^\s*\[audit\]\s+(\S+)\s+(.+?)\s+—\s+(.+?)(?:\s*\(run\b[^)]*\))?\s*$/i;
const SAFE_TOKEN = /^[A-Za-z0-9_-]+$/;
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BODY_FIELD = (name: string): RegExp => new RegExp(`^\\s*${name}\\s*:\\s*(\\S+)\\s*$`, 'im');

/**
 * Skill, mode, repo and dimension of an audit issue. The repo is the issue's own `repo:` body line
 * or, failing that, its title; a bare name is qualified with the owner of `configRepo`. The
 * campaign's `config.repo` is never the target on its own.
 */
export const resolveAuditTarget = (
  issue: Pick<AuditRouteIssue, 'title' | 'body'>,
  configRepo: string,
  contract: AuditContract = loadContract(),
): AuditTarget => {
  const m = TITLE.exec(issue.title);
  if (!m) throw new Error(`not an audit issue title: ${JSON.stringify(issue.title)}`);
  const [, skill, mode, titleRepo] = m;
  if (!SAFE_TOKEN.test(skill) || !SAFE_TOKEN.test(mode)) throw new Error(`audit issue skill/mode must match ${SAFE_TOKEN}: ${JSON.stringify(`${skill} ${mode}`)}`);
  const rawRepo = BODY_FIELD('repo').exec(issue.body)?.[1] ?? titleRepo.trim();
  const repo = rawRepo.includes('/') ? rawRepo : `${configRepo.split('/')[0]}/${rawRepo}`;
  if (!REPO_SLUG.test(repo)) throw new Error(`audit issue repo is not an owner/name slug: ${JSON.stringify(repo)}`);
  const dimension = BODY_FIELD('dimension').exec(issue.body)?.[1];
  if (!dimension) throw new Error('audit issue body has no "dimension: <name>" line');
  if (!contract.dimensions.includes(dimension)) throw new Error(`dimension ${dimension} is not in the audit contract`);
  return { skill, mode, repo, dimension };
};

/** `owner/name` of a git remote URL (https or scp-style ssh), else null. */
export const slugOfRemote = (url: string): string | null =>
  /[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null;

/** The audited repo must be the checkout the runner writes into and pushes from. */
export const assertCheckoutMatches = (repo: string, originUrl: string): void => {
  const slug = slugOfRemote(originUrl);
  if (slug?.toLowerCase() !== repo.toLowerCase()) throw new Error(`audit target ${repo} does not match the --repo-dir checkout origin ${JSON.stringify(originUrl)}`);
};

/** Ledger rows for the findings this run filed as new issues or held below the filing floor; deduped findings are already tracked. */
export const ledgerRowsFor = (findings: AuditFinding[], ret: Pick<AuditorReturn, 'issue' | 'pr' | 'remediations'>, now: Date): LedgerRowDraft[] => {
  const fresh = new Set(ret.remediations.filter((r) => r.dedup === 'new' || r.dedup === 'below-threshold').map((r) => r.finding_id));
  return mapToLedgerRows(findings.filter((f) => fresh.has(f.id)), { issue_ref: ret.issue, pr_ref: ret.pr?.number ?? null, phase: 'hunt', now });
};

const assertPositiveRun = (run: number): void => {
  if (!Number.isSafeInteger(run) || run < 1) throw new Error(`audit run number must be a positive integer, got ${String(run)}`);
};

/** `documentation/audits/<dimension>/run-<N>/` from the contract's pattern. */
export const reportDir = (contract: AuditContract, dimension: string, run: number): string => {
  assertPositiveRun(run);
  return contract.report_path_pattern.replace('<dimension>', dimension).replace('<N>', String(run));
};

export type RunAuditInput = {
  issue: AuditRouteIssue;
  configRepo: string;
  /** The audit's findings envelope, as the auditor produced it. */
  envelope: unknown;
  /** This dimension's next run number in the audited repo. */
  run: number;
  /** The audited repo's default branch: the draft PR's base. */
  base: string;
  now: Date;
  /** The report body the auditor wrote (markdown, no frontmatter). */
  reportBody: string;
};

const reportDocument = (c: AuditContract, t: AuditTarget, now: Date, body: string): string => {
  const fm: Record<string, string> = { type: c.category, skill: t.skill, mode: t.mode, created: now.toISOString().slice(0, 10), target: t.repo, status: 'draft' };
  const lines = c.report_frontmatter_keys.map((k) => `${k}: ${fm[k] ?? ''}`);
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`;
};

/**
 * Report and `findings.json` into the audited repo, one deduped `audit/remediation` issue per new
 * finding at or above the Pareto filing floor, then one draft PR on it (issues first, so a rerun after a failed PR step dedups against them). Throws on an envelope the contract rejects before any
 * write happens.
 */
export const runAudit = async (input: RunAuditInput, ops: AuditOps, contract: AuditContract = loadContract()): Promise<AuditorReturn> => {
  assertPositiveRun(input.run);
  const validated = validateFindingsEnvelope(input.envelope, contract);
  if (!validated.ok) throw new Error(`findings envelope rejected: ${validated.errors.join('; ')}`);
  const target = resolveAuditTarget(input.issue, input.configRepo, contract);
  const dir = reportDir(contract, target.dimension, input.run);
  const reportPath = `${dir}report.md`;
  const findingsPath = `${dir}findings.json`;

  const corpora = {
    priorRuns: ops.priorFindings(target.repo, target.dimension, input.run),
    openIssueBodies: await ops.openRemediationBodies(target.repo),
    ledgerSummaries: ops.ledgerSummaries(),
  };
  const { kept, dropped } = dedupFindings(validated.findings, corpora);

  ops.writeFile(target.repo, reportPath, reportDocument(contract, target, input.now, input.reportBody));
  ops.writeFile(target.repo, findingsPath, `${JSON.stringify({ contract_version: contract.contract_version, findings: validated.findings }, null, 2)}\n`);

  const remediations: AuditRemediation[] = dropped.map((d) => ({ finding_id: d.finding.id, issue: null, dedup: d.reason }));
  const { worth, below } = splitByWorth(kept);
  const drafts = mapToIssueDrafts(worth, { skill: target.skill, mode: target.mode, repo: target.repo }, contract);
  for (const [i, draft] of drafts.entries()) {
    remediations.push({ finding_id: worth[i].id, issue: await ops.createIssue(target.repo, draft), dedup: 'new' });
  }

  remediations.push(...below.map((f): AuditRemediation => ({ finding_id: f.id, issue: null, dedup: 'below-threshold' })));

  // Merging the draft ends the audit issue. `closedIssues` reads only the bare form for the campaign's own repo.
  const audited = target.repo.toLowerCase() === input.configRepo.toLowerCase() ? '' : input.configRepo;
  const pr = await ops.openDraftPr(target.repo, {
    title: `docs(audit): ${target.dimension} run-${input.run} (${target.skill} ${target.mode})`,
    body: `Audit report and findings for ${target.repo}, dimension ${target.dimension}, run ${input.run}.\n\nCloses ${audited}#${input.issue.number}. Draft: never merged by the campaign.`,
    head: `audit/${target.dimension}-run-${input.run}`,
    base: input.base,
  });

  return {
    status: 'complete',
    issue: input.issue.number,
    audited_repo: target.repo,
    dimension: target.dimension,
    mode: target.mode,
    report_path: reportPath,
    findings_path: findingsPath,
    pr: { number: pr.number, url: pr.url, draft: true },
    remediations,
  };
};
