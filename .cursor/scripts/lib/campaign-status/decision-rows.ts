import { ROUTE_KIND, type DecisionJournal } from '../decision-journal.ts';
import type { DecisionRow } from './types.ts';

/** Newest non-route rows a status report or page keeps so `--json` and `--html` stay bounded. */
export const DECISION_ROWS_CAP = 200;
/** Newest route rows kept beside them; route records are the most numerous and the least read. */
export const ROUTE_ROWS_CAP = 100;
/** Longest `text` or `reason` a row carries, ellipsis included; owner text is untrusted and unbounded. */
export const DECISION_TEXT_CAP = 300;

const cut = (text: string): string => (text.length > DECISION_TEXT_CAP ? `${text.slice(0, DECISION_TEXT_CAP - 1)}…` : text);

/** The journal's records as page rows, in the journal's own newest-first order (`buildDecisionJournal` is the ordering source). */
export function toDecisionRows(journal: DecisionJournal): DecisionRow[] {
  return journal.records.map((r) => ({
    id: r.id,
    kind: r.kind,
    at: r.at,
    actor: r.actor,
    issues: r.refs.issues,
    prs: r.refs.prs,
    text: cut(r.text),
    reason: r.reason === null ? null : cut(r.reason),
    outcome: r.outcome,
  }));
}

/** The newest `DECISION_ROWS_CAP` non-route and `ROUTE_ROWS_CAP` route rows of a newest-first list, order kept. */
export function capDecisionRows(rows: DecisionRow[]): DecisionRow[] {
  let routes = 0;
  let others = 0;
  return rows.filter((r) => (r.kind === ROUTE_KIND ? ++routes <= ROUTE_ROWS_CAP : ++others <= DECISION_ROWS_CAP));
}

/** How many non-route rows name each issue; route rows are left out because the default view hides them. */
export function decisionCountsByIssue(rows: DecisionRow[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const r of rows) {
    if (r.kind === ROUTE_KIND) continue;
    for (const issue of new Set(r.issues)) counts[issue] = (counts[issue] ?? 0) + 1;
  }
  return counts;
}
