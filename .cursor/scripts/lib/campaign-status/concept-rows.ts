import type { PendingRead } from './run-state.ts';

/** One parked concept approval the owner owes: the decision id, the issue it holds and where one tap opens it. */
export type ConceptApprovalRow = { id: string; issue: number; title: string; url: string | null };

/** The gate value `campaign-record.ts park` uses for a concept approval. */
export const CONCEPT_APPROVAL_GATE = 'concept-approval';

/** The count line of the "Your move" panel; every renderer prints it from here. */
export const conceptHeadText = (n: number): string => `awaiting your concept approval: ${n}`;

/** A row's list text, shared by the text view and the HTML status page. */
export const conceptRowText = (r: ConceptApprovalRow): string => (r.title ? `#${r.issue} ${r.title}` : `#${r.issue}`);

const HTTP_URL = /https?:\/\/[^\s<>()"']+/;

/** Sentence punctuation and markdown that trails a URL pasted into prose is not part of the link. */
const TRAILING_URL_PUNCT = /[.,;:!?*\]`]+$/;
const evidenceUrl = (evidence: string | undefined): string | undefined => evidence?.match(HTTP_URL)?.[0].replace(TRAILING_URL_PUNCT, '');

/**
 * One row per parked `concept-approval` decision, in file order. The link is the first http(s) URL
 * in the decision's evidence, else the issue's page, else none; a decision holding no issue is skipped.
 */
export function conceptApprovalRows(
  pending: PendingRead,
  ctx: { titleOf: (issue: number) => string; issueUrl: (issue: number) => string | null },
): ConceptApprovalRow[] {
  if (!Array.isArray(pending)) return [];
  const rows: ConceptApprovalRow[] = [];
  for (const d of pending) {
    if (d.gate !== CONCEPT_APPROVAL_GATE) continue;
    const issue = d.blocks[0];
    if (issue === undefined) continue;
    rows.push({ id: d.id, issue, title: ctx.titleOf(issue), url: evidenceUrl(d.evidence) ?? (ctx.issueUrl(issue) || null) });
  }
  return rows;
}
