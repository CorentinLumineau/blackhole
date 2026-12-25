import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from '../fs.ts';
import { DECISIONS_FILE, readDecisions, readScopeEntries } from '../campaign-status/record.ts';
import { readPendingDecisions } from '../campaign-status/pending-decisions.ts';
import { paretoBucket } from '../pareto.ts';
import {
  ROUTE_KIND,
  WITHHELD_TEXT,
  dateOf,
  isRecord,
  isSecuritySensitive,
  num,
  posInts,
  str,
  type DecisionPareto,
  type DecisionRecord,
  type Loaded,
  type Sink,
} from './schema.ts';

const LEDGER_FILE = 'findings-ledger.json';
const ROUTE_FLAG_KEYS = new Set(['security_review_required', 'docs_impact', 'ui']);

export const loadJson = (file: string): Loaded => {
  if (!fs.existsSync(file)) return { state: 'absent' };
  try {
    return { state: 'ok', value: readJsonFile(file, file) };
  } catch {
    return { state: 'bad' };
  }
};

const scopeOutcome = (kind: string): string => kind.replace(/_/g, '-');

function toOwnerRecord(
  d: ReturnType<typeof readDecisions>[number],
  i: number,
  sink: Sink,
): Omit<DecisionRecord, 'repo'> {
  const conceptIssue = d.concept_approval ? [d.concept_approval.issue] : [];
  const issues = [...new Set([...(d.refs ?? []), ...conceptIssue])].filter((n) => Number.isInteger(n) && n > 0);
  const redacted = sink.withheld(issues);
  return {
    id: d.id ? `owner:${d.id}` : `${DECISIONS_FILE}#${i}`,
    kind: 'owner',
    at: d.date,
    actor: 'owner',
    refs: { issues, prs: [] },
    text: redacted ? WITHHELD_TEXT : d.text,
    reason: null,
    outcome: redacted ? null : str(d.answer),
    pareto: null,
    source: { store: DECISIONS_FILE, locator: `decisions[${i}]` },
  };
}

/** Owner rows. `readDecisions` validates and drops rows silently, so the raw row count is read only to count what it dropped. */
export function projectOwner(sink: Sink): void {
  const owner = loadJson(path.join(sink.campaignDir, DECISIONS_FILE));
  if (owner.state === 'bad') return void sink.skip();
  if (owner.state !== 'ok') return;
  const rows = isRecord(owner.value) && Array.isArray(owner.value.decisions) ? owner.value.decisions.length : null;
  const valid = readDecisions(sink.campaignDir);
  sink.skip(rows === null ? 1 : rows - valid.length);
  valid.forEach((d, i) => sink.add(toOwnerRecord(d, i, sink)));
}

/** Parked questions: a malformed file makes the reader throw, which counts as one skipped source. */
export function projectParked(sink: Sink): void {
  try {
    for (const d of readPendingDecisions(sink.campaignDir).decisions) {
      const refs = posInts(d.blocks);
      const redacted = sink.withheld(refs);
      sink.add({
        id: `parked:${d.id}`,
        kind: 'parked',
        at: d.created_at,
        actor: 'orchestrator',
        refs: { issues: refs, prs: [] },
        text: redacted ? WITHHELD_TEXT : d.question,
        reason: redacted ? null : str(d.evidence),
        outcome: 'open',
        pareto: null,
        source: { store: 'pending-decisions.json', locator: d.id },
      });
    }
  } catch {
    sink.skip();
  }
}

/** Scope arbitration. Parked and deferred entries are Pareto arbitrations, the rest owner decisions. */
export function projectScope(sink: Sink): void {
  const { configValue } = sink;
  const entries = isRecord(configValue.campaign_scope) && Array.isArray(configValue.campaign_scope.entries)
    ? configValue.campaign_scope.entries
    : null;
  const scope = readScopeEntries(configValue);
  if (entries) sink.skip(entries.length - scope.length);
  scope.forEach((e, i) => {
    const arbitration = e.kind === 'parked' || e.kind === 'deferred';
    const refs = e.refs ?? [];
    const redacted = sink.withheld(refs);
    sink.add({
      id: `campaign_scope#${i}`,
      kind: arbitration ? 'pareto' : 'owner',
      at: e.set_at,
      actor: 'owner',
      refs: { issues: refs, prs: [] },
      text: redacted ? WITHHELD_TEXT : e.text,
      reason: redacted ? null : e.reason ?? null,
      outcome: scopeOutcome(e.kind),
      pareto: null,
      source: { store: 'config.json', locator: `campaign_scope.entries[${i}]` },
    });
  });
}

const isRouteFlag = (k: string, v: unknown): boolean => v === true && (k.startsWith('needs_') || ROUTE_FLAG_KEYS.has(k));

const formatRouteText = (flags: Record<string, unknown>): string => {
  const set = Object.keys(flags).filter((k) => isRouteFlag(k, flags[k]));
  const shape = [str(flags.plan_mode), str(flags.task_type)].filter(Boolean).join('/');
  return `Route${shape ? ` ${shape}` : ''}: ${set.length ? set.join(', ') : 'no flags set'}`;
};

/** Ledger routing decisions projected as `route` records. */
export function projectRoutingDecisions(sink: Sink, ledgerValue: Record<string, unknown>): void {
  const routes = Array.isArray(ledgerValue.routing_decisions) ? ledgerValue.routing_decisions : [];
  routes.forEach((r: unknown, i: number) => {
    if (!isRecord(r)) return void sink.skip();
    const flags = isRecord(r.route) ? r.route : {};
    const redacted = isSecuritySensitive(sink.issueFor(r.issue_ref), flags) && !sink.opts.includeSecurityText;
    sink.add({
      id: str(r.id) ? `route:${String(r.id)}` : `${LEDGER_FILE}#${i}`,
      kind: ROUTE_KIND,
      at: dateOf(r.created_at, ledgerValue.refreshed_at),
      actor: 'router',
      refs: { issues: posInts([r.issue_ref]), prs: [] },
      text: formatRouteText(flags),
      reason: redacted ? null : str(r.rationale),
      outcome: null,
      pareto: null,
      source: { store: LEDGER_FILE, locator: `routing_decisions[${i}]` },
    });
  });
}

const findingOutcome = (f: Record<string, unknown>, scored: boolean): string | null =>
  f.status === 'not-worth' || (f.status === 'deferred' && scored) ? String(f.status) : null;

const findingPareto = (f: Record<string, unknown>, scored: boolean): DecisionPareto | null => {
  if (!scored) return null;
  const gain = f.gain as number;
  const effort = f.effort as number;
  return { gain, effort, priority: num(f.priority) ? f.priority : gain * (11 - effort) };
};

const isFindingRedacted = (vcode: string | null, issues: readonly number[], sink: Sink): boolean =>
  (Boolean(vcode?.startsWith('V-SEC-')) && !sink.opts.includeSecurityText) || sink.withheld(issues);

const findingTextAndReason = (
  f: Record<string, unknown>,
  vcode: string | null,
  redacted: boolean,
): { text: string; reason: string | null } => {
  if (redacted) return { text: vcode ?? 'finding', reason: null };
  return { text: str(f.summary) ?? vcode ?? 'finding', reason: str(f.reason) ?? str(f.note) };
};

/** Ledger findings projected as Pareto arbitrations (`not-worth` or scored `deferred`). */
export function projectLedgerFindings(sink: Sink, ledgerValue: Record<string, unknown>): void {
  const findings = Array.isArray(ledgerValue.findings) ? ledgerValue.findings : [];
  findings.forEach((f: unknown, i: number) => {
    if (!isRecord(f)) return void sink.skip();
    const scored = num(f.gain) && num(f.effort);
    const outcome = findingOutcome(f, scored);
    if (!outcome) return;
    const vcode = str(f.vcode);
    const issues = [...new Set([...posInts([f.issue_ref]), ...posInts([f.deferred_to_issue])])];
    const { text, reason } = findingTextAndReason(f, vcode, isFindingRedacted(vcode, issues, sink));
    sink.add({
      id: str(f.id) ? `pareto:${String(f.id)}` : `${LEDGER_FILE}#${i}`,
      kind: 'pareto',
      at: dateOf(f.reconciled_at, f.updated_at, f.created_at, ledgerValue.refreshed_at),
      actor: 'orchestrator',
      refs: { issues, prs: posInts([f.pr_ref]) },
      text,
      reason,
      outcome,
      pareto: findingPareto(f, scored),
      source: { store: LEDGER_FILE, locator: `findings[${i}]` },
    });
  });
}

/** Ledger: route records and Pareto arbitrations on findings. */
export function projectLedger(sink: Sink): void {
  if (sink.ledger.state === 'bad') return void sink.skip();
  if (sink.ledger.state !== 'ok' || !isRecord(sink.ledger.value)) return;
  projectRoutingDecisions(sink, sink.ledger.value);
  projectLedgerFindings(sink, sink.ledger.value);
}

const isValidPareto = (p: unknown): p is Record<string, unknown> & DecisionPareto =>
  isRecord(p) && num(p.gain) && num(p.effort) && num(p.priority);

function projectQueueIssue(key: string, issue: unknown, refreshedAt: unknown, sink: Sink): void {
  if (!isRecord(issue) || issue.pareto == null) return;
  const p = issue.pareto;
  if (!isValidPareto(p)) return void sink.skip();
  if (paretoBucket(p.priority) === 'P4') return;
  const redacted = isSecuritySensitive(issue, sink.routeFor(Number(key))) && !sink.opts.includeSecurityText;
  const title = str(issue.title);
  sink.add({
    id: `pareto:${key}`,
    kind: 'pareto',
    at: dateOf(p.scored_at, refreshedAt),
    actor: 'orchestrator',
    refs: { issues: posInts([Number(key)]), prs: posInts([issue.pr]) },
    text: `#${key} filed at Pareto ${p.priority}${title ? `: ${title}` : ''}`,
    reason: redacted ? null : str(p.rationale),
    outcome: 'filed',
    pareto: { gain: p.gain, effort: p.effort, priority: p.priority },
    source: { store: 'queue.json', locator: `issues.${key}.pareto` },
  });
}

/** Issues filed at a Pareto priority of 30 or more (the P4 bucket is below the filing gate). */
export function projectQueue(sink: Sink): void {
  const { queue } = sink;
  if (queue.state === 'bad') return void sink.skip();
  if (queue.state !== 'ok' || !isRecord(queue.value) || !isRecord(queue.value.issues)) return;
  for (const [key, issue] of Object.entries(queue.value.issues)) {
    projectQueueIssue(key, issue, queue.value.refreshed_at, sink);
  }
}
