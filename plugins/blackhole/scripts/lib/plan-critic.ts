import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { unquote } from './doc-status-vocabulary.ts';
import { ledgerIdNum } from './ledger-id.ts';
import { markdownHeadings, sectionEnd } from './markdown-headings.ts';
import { parseMemberCriteria } from './member-criteria.ts';

// The fresh-context plan critic (worker-schemas.md § Plan Critic): which plans get one, and what its audits leave behind.

export const PLAN_CRITIC_LENSES = ['comprehension', 'implementation-readiness', 'reuse'] as const;
export const PLAN_CRITIC_SEVERITIES = ['blocker', 'major', 'nit'] as const;
export const PLAN_CRITIC_STATUSES = ['completed', 'not_run'] as const;
export const PLAN_CRITIC_HEADING = 'Plan Critic Results';

export type PlanCriticFinding = {
  lens: (typeof PLAN_CRITIC_LENSES)[number];
  severity: (typeof PLAN_CRITIC_SEVERITIES)[number];
  plan_section: string;
  evidence: string;
  note: string;
};
export type PlanCriticAudit = { critic_status: (typeof PLAN_CRITIC_STATUSES)[number]; findings: PlanCriticFinding[]; reason?: string };

const VCODE: Record<PlanCriticFinding['lens'], string> = { comprehension: 'V-DOCFACT-01', 'implementation-readiness': 'V-API-01', reuse: 'V-INT-02' };
const LEDGER_SEVERITY: Record<PlanCriticFinding['severity'], string> = { blocker: 'BLOCK', major: 'WARN', nit: 'INFO' };

/** Whether a plan gets a critic: a standard plan or a group plan, unless `autonomy.plan_critic` is `false`. */
export function planCriticDue(planText: string, config: Record<string, unknown> | null): { due: boolean; reason: string } {
  const autonomy = config?.autonomy as { plan_critic?: unknown } | undefined;
  if (autonomy?.plan_critic === false) return { due: false, reason: 'autonomy.plan_critic is false' };
  const track = unquote(parseFrontmatterFields(parseMdFrontmatter(planText).frontmatter).track ?? 'none');
  if (track === 'standard') return { due: true, reason: 'standard track' };
  if (track === 'quick' && parseMemberCriteria(planText) !== null) return { due: true, reason: 'group plan' };
  return { due: false, reason: `track ${track}` };
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Why `value` is not the list of audits of one plan (one, or two when it was revised), or `null` when it is. */
export function auditsProblem(value: unknown): string | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) return 'audits must be a list of one or two audits';
  for (const [i, audit] of value.entries()) {
    const at = `audit ${i + 1}`;
    if (!PLAN_CRITIC_STATUSES.includes(audit?.critic_status)) return `${at}: critic_status must be ${PLAN_CRITIC_STATUSES.join(' or ')}`;
    if (!Array.isArray(audit.findings)) return `${at}: findings must be a list`;
    if (audit.reason !== undefined && !isText(audit.reason)) return `${at}: reason must be a non-empty string`;
    if (audit.critic_status === 'not_run' && audit.findings.length > 0) return `${at}: an audit that did not run has no findings`;
    for (const f of audit.findings) {
      if (!PLAN_CRITIC_LENSES.includes(f?.lens)) return `${at}: lens must be one of ${PLAN_CRITIC_LENSES.join(', ')}`;
      if (!PLAN_CRITIC_SEVERITIES.includes(f.severity)) return `${at}: severity must be one of ${PLAN_CRITIC_SEVERITIES.join(', ')}`;
      if (![f.plan_section, f.evidence, f.note].every(isText)) return `${at}: plan_section, evidence and note must be non-empty strings`;
    }
  }
  if (value.length === 2 && !holdsPlan(value[0])) return 'a second audit follows only a blocker or major finding of the first';
  return null;
}

const holdsPlan = (audit: PlanCriticAudit): boolean => audit.findings.some((f) => f.severity !== 'nit');

/** `reason` goes to the ledger, which refuses one on a `resolved` row; `note` is for the plan's reader only. */
type Disposition = { status: 'open' | 'resolved' | 'intentional' | 'not-worth'; reason?: string; note?: string };

function dispositionOf(f: PlanCriticFinding, audit: number, audits: PlanCriticAudit[]): Disposition {
  if (f.severity === 'nit') return { status: 'not-worth', reason: 'nit: never holds a plan' };
  if (audits.length === 1) return { status: 'open' };
  if (audit === 1) return { status: 'intentional', reason: 'accepted trade-off: still reported after the one revision' };
  if (audits[1].critic_status === 'completed') return { status: 'resolved', note: 'the plan was revised for it, and audit 2 read the new version' };
  return { status: 'intentional', reason: 'accepted: the plan was revised for it, but the re-audit did not run' };
}

const cell = (text: string): string => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

function renderResults(audits: PlanCriticAudit[]): string {
  const lines = [`## ${PLAN_CRITIC_HEADING}`, ''];
  for (const [i, a] of audits.entries()) {
    const count = `${a.findings.length} finding${a.findings.length === 1 ? '' : 's'}`;
    lines.push(`- Audit ${i + 1}: ${a.critic_status === 'completed' ? `completed, ${count}` : `not_run${a.reason ? ` (${cell(a.reason)})` : ''}, so nobody checked this plan version`}`);
  }
  const rows = audits.flatMap((a, i) =>
    a.findings.map((f) => {
      const { status, reason, note = reason } = dispositionOf(f, i, audits);
      return `| ${[i + 1, f.lens, f.severity, cell(f.plan_section), cell(f.note), cell(f.evidence), note ? `${status}: ${note}` : status].join(' | ')} |`;
    }),
  );
  if (rows.length) lines.push('', '| Audit | Lens | Severity | Section | Finding | Evidence | Disposition |', '|---|---|---|---|---|---|---|', ...rows);
  return lines.join('\n');
}

/** The plan with its `## Plan Critic Results` section written, in place of an earlier one. */
export function withCriticResults(planText: string, audits: PlanCriticAudit[]): string {
  const section = renderResults(audits);
  const lines = planText.split('\n');
  const headings = markdownHeadings(lines);
  const old = headings.find((h) => h.level === 2 && h.text === PLAN_CRITIC_HEADING);
  if (!old) return `${planText.trimEnd()}\n\n${section}\n`;
  const after = lines.slice(sectionEnd(headings, old, lines.length));
  return [...lines.slice(0, old.line), section, '', ...after].join('\n');
}

type Ledger = { next_id?: number; findings?: Array<Record<string, unknown>> } & Record<string, unknown>;

const SUMMARY_PREFIX = '[plan critic ';

/**
 * The ledger with one `phase: plan` row per finding. The audits are the latest word on this issue's plan: a row an earlier record
 * left `open` takes its new disposition, or is `resolved` when a completed audit no longer reports it. Recording the same audits again changes nothing.
 */
export function withCriticRows(ledger: Ledger | null, audits: PlanCriticAudit[], issue: number, now: string): { ledger: Ledger; appended: number; closed: number } {
  const rows = (ledger?.findings ?? []).map((r) => ({ ...r }));
  let next = Math.max(Number(ledger?.next_id) || 1, ...rows.map((r) => (ledgerIdNum(r.id) ?? 0) + 1));
  const own = rows.filter((r) => r.phase === 'plan' && r.issue_ref === issue && String(r.summary).startsWith(SUMMARY_PREFIX));
  const stale = new Set(own.filter((r) => r.status === 'open'));
  let [appended, closed] = [0, 0];
  const close = (row: Record<string, unknown>, status: string, reason?: string) => {
    Object.assign(row, { status, ...(reason ? { reason } : {}), resolved_at: now });
    closed += 1;
  };
  for (const [i, audit] of audits.entries()) {
    for (const f of audit.findings) {
      const summary = `${SUMMARY_PREFIX}${i + 1}, ${f.lens}] ${f.plan_section}: ${f.note}`;
      const { status, reason } = dispositionOf(f, i, audits);
      const same = own.filter((r) => r.summary === summary);
      const live = same.find((r) => stale.has(r));
      if (live) {
        stale.delete(live);
        if (status !== 'open') close(live, status, reason);
        continue;
      }
      if (same.some((r) => r.status === status || r.status === 'deferred')) continue;
      const row = {
        id: `F-${String(next).padStart(5, '0')}`, vcode: VCODE[f.lens], severity: LEDGER_SEVERITY[f.severity], phase: 'plan', issue_ref: issue, pr_ref: null,
        file: `.blackhole/plans/issue-${issue}.md`, line: null, summary, evidence: f.evidence, status, ...(reason ? { reason } : {}),
        deferred_to_issue: null, created_at: now, resolved_at: status === 'open' ? null : now,
      };
      rows.push(row);
      own.push(row);
      next += 1;
      appended += 1;
    }
  }
  // Only a critic that read this plan can say a finding is gone.
  if (audits.some((a) => a.critic_status === 'completed')) for (const row of stale) close(row, 'resolved');
  return { ledger: { ...(ledger ?? {}), refreshed_at: now, next_id: next, findings: rows }, appended, closed };
}

/**
 * What is wrong with a critic's return, or `null` when `value` is not one. Critics are `planner` spawns that return findings
 * and no plan, so the planner contract does not fit them; design-aggregate.ts checks a design critic's scores itself.
 */
export function criticReturnErrors(value: unknown): string[] | null {
  if (typeof value !== 'object' || value === null || !('findings' in value)) return null;
  const others = Object.keys(value).filter((key) => key !== 'findings');
  if (others.includes('per_option_scores') && others.every((key) => ['per_option_scores', 'adr_citations'].includes(key))) return [];
  // A critic that got no issue text judged no plan, so it has nothing to report.
  if (others.length === 1 && 'not_read' in value) {
    return typeof value.not_read === 'string' && value.not_read.trim() && Array.isArray(value.findings) && value.findings.length === 0 ? [] : ['a critic return with not_read says why and has an empty findings list'];
  }
  if (others.length > 0) return null;
  const problem = auditsProblem([{ critic_status: 'completed', findings: value.findings }]);
  return problem === null ? [] : [problem];
}
