import { isSecuritySensitive } from '../decision-journal.ts';
import type { LedgerFinding, LedgerJson, QueueJson } from './types.ts';

/** The one placeholder shown in place of free text that may describe an unfixed vulnerability. */
export const SECURITY_WITHHELD = 'details withheld (security-sensitive)';

/** Whether an issue's free text must be withheld; `false` for an unknown or absent issue. */
export type SecurityLookup = (issueNumber: number | null | undefined) => boolean;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const GATE_TOKEN = /^\s*(awaiting-[\w-]+|blocked-escalated)(:?)(\s*)/;
const SECURITY_FINDING = /^V-SEC-/i;

const routeIdNumber = (id: unknown): number => Number(String(id ?? '').replace(/\D/g, '')) || 0;

/**
 * A lookup over the queue and ledger, built once per report. A route resolves as the journal does:
 * the newest `routing_decisions[]` entry per `issue_ref`, with `issue.route` read by the predicate.
 */
export function buildSecurityLookup(queue: QueueJson, ledger: LedgerJson): SecurityLookup {
  const issues = isRecord(queue.issues) ? queue.issues : {};
  const decisions = (ledger as { routing_decisions?: unknown }).routing_decisions;
  const newest = new Map<number, { order: number; route: Record<string, unknown> }>();
  for (const r of Array.isArray(decisions) ? decisions : []) {
    if (!isRecord(r) || !Number.isInteger(r.issue_ref) || (r.issue_ref as number) <= 0 || !isRecord(r.route)) continue;
    const order = routeIdNumber(r.id);
    const prev = newest.get(r.issue_ref as number);
    if (prev === undefined || order >= prev.order) newest.set(r.issue_ref as number, { order, route: r.route });
  }
  const memo = new Map<number, boolean>();
  return (n) => {
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return false;
    let hit = memo.get(n);
    if (hit === undefined) {
      const issue = issues[String(n)];
      hit = isSecuritySensitive(isRecord(issue) ? issue : null, newest.get(n)?.route ?? null);
      memo.set(n, hit);
    }
    return hit;
  };
}

/** A note with its leading `awaiting-*` / `blocked-escalated` gate token kept and the rest withheld. */
export function redactNote(note: string | null): string | null {
  if (note === null || note.trim() === '') return note;
  const gate = GATE_TOKEN.exec(note);
  if (gate && note.slice(gate[0].length).trim() === '') return note;
  return gate ? `${gate[1]}: ${SECURITY_WITHHELD}` : SECURITY_WITHHELD;
}

/** The item with its notes withheld when its issue is security-sensitive; the same object otherwise. */
export function redactItemNotes<T extends { issue: number; notes: string | null }>(item: T, lookup: SecurityLookup | null): T {
  return lookup && lookup(item.issue) ? { ...item, notes: redactNote(item.notes) } : item;
}

/** A finding's summary, withheld for a `V-SEC-*` code or a finding on a security-sensitive issue. */
export function redactFindingSummary(finding: Pick<LedgerFinding, 'vcode' | 'issue_ref' | 'summary'>, lookup: SecurityLookup | null): string {
  const summary = finding.summary ?? '';
  if (!lookup || summary === '') return summary;
  return SECURITY_FINDING.test(finding.vcode ?? '') || lookup(finding.issue_ref) ? SECURITY_WITHHELD : summary;
}
