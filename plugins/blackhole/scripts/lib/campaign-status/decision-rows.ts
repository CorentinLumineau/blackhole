import { ROUTE_KIND, type DecisionJournal, type DecisionRecord } from '../decision-journal.ts';
import type { DecisionRow } from './types.ts';

/** Newest non-route rows a dataset or page keeps; a dataset document has a size ceiling. */
export const DECISION_ROWS_CAP = 200;
/** Newest route rows kept beside them; route records are the most numerous and the least read. */
export const ROUTE_ROWS_CAP = 100;
/** Longest `text` or `reason` a row carries, ellipsis included; owner text is untrusted and unbounded. */
export const DECISION_TEXT_CAP = 300;

const cut = (text: string): string => (text.length > DECISION_TEXT_CAP ? `${text.slice(0, DECISION_TEXT_CAP - 1)}…` : text);

const OWNER_STORE = 'owner-decisions.json';

/** Position of an owner decision in `owner-decisions.json` (the file is append-only, so a higher one is newer); -1 for any other record. */
const ownerIndex = (r: DecisionRecord): number => {
  const m = r.source.store === OWNER_STORE ? /^decisions\[(\d+)\]$/.exec(r.source.locator) : null;
  return m ? Number(m[1]) : -1;
};

/**
 * The journal's records as page rows, newest first: by `at` descending, then, for owner rows of
 * one date, by their numeric position in the file descending. The journal's own tiebreak is
 * lexicographic on the id (`#10` before `#2`), so it is not reused for same-day owner rows.
 */
export function toDecisionRows(journal: DecisionJournal): DecisionRow[] {
  const ordered = [...journal.records].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || ownerIndex(b) - ownerIndex(a));
  return ordered.map((r) => ({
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
