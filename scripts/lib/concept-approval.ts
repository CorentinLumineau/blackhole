import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';

// V-AUTO-03 — concept approval reader (`owner-decisions.json`). One approved `(issue, body_hash)`
// covers both `needs_design` and `needs_brainstorm` and invalidates only when `route.body_hash`
// changes. A malformed file or row never passes.

export type ConceptApproval = {
  issue: number;
  body_hash: string;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** An answer that declines: the owner did not approve, so nothing is recorded against it. */
export const isConceptRejection = (answer: string): boolean =>
  /^(no|reject(?:ed)?|rework|hold|declin(?:e|ed)|cancel|den(?:y|ied)|abort|stop)\b/i.test(answer.trim());

/**
 * An answer that approves a design or concept. The whole answer is the approval: a condition, a
 * question or another choice after the approval word is none.
 */
export const isDesignApproval = (answer: string): boolean =>
  /^(?:approve|approved|yes|ok|lgtm|oui|approuvé|d['’]accord|validé)(?: option [\p{L}\p{N}-]+)?(?: \(recommended\))?\s*[.!]*$/iu.test(
    answer.normalize('NFC').replace(/[*_`]|[✅✔☑✓]\uFE0F?/gu, '').trim(),
  );

const GO_AHEAD = String.raw`(?:approve[ds]?|yes|y|ok(?:ay)?|go(?: ahead)?|lgtm|accept(?:ed)?|confirm(?:ed)?|ship(?: it)?)`;
const GO_AHEADS = new RegExp(String.raw`^${GO_AHEAD}(?:,? ${GO_AHEAD})*\s*[.!]*$`, 'i');

/** An answer that approves anything but a design: `isDesignApproval`, or go-ahead words and nothing else ("yes, go"). */
export const isAffirmativeAnswer = (answer: string): boolean => isDesignApproval(answer) || GO_AHEADS.test(answer.trim());

/** What a design card's answer asks for; `ask` is an unclear answer. */
export const designAnswerKind = (answer: string): 'approve' | 'revise' | 'reject' | 'ask' => {
  if (isDesignApproval(answer)) return 'approve';
  if (/^(revise|rework|change)\b/i.test(answer.trim())) return 'revise';
  return isConceptRejection(answer) ? 'reject' : 'ask';
};

/** Who moves next on a design answered `revise` or `reject`: the card is not asked again for that body. */
export const DESIGN_NEXT_STEP = {
  revise: 'Campaign: revise the design, then park it again',
  reject: 'Owner: close the issue, or answer Revise with what to change',
} as const;

type AnswerRow = { id?: unknown; date?: unknown; text?: unknown; answer?: unknown; renumbered_from?: unknown; refs?: unknown };

/** The question an answer row records (`campaign-record.ts resolve` writes `<question> → <answer>`). */
export const questionOf = (row: AnswerRow): string | undefined => {
  const suffix = ` → ${String(row.answer)}`;
  return typeof row.text === 'string' && row.text.endsWith(suffix) ? row.text.slice(0, -suffix.length) : undefined;
};

type AskedRow = { id?: unknown; question: unknown; renumbered_from?: unknown };
const idsOf = ({ id, renumbered_from }: AskedRow): unknown[] => [id, ...(Array.isArray(renumbered_from) ? renumbered_from : [])];

/**
 * Whether two rows are one question that two copies parked under one id for different reasons, before a state merge
 * moved one of them to another id. An answer to either is one about the other too, when it refuses.
 */
export const isTwinAsk = (a: AskedRow, b: AskedRow): boolean =>
  a.id !== b.id && a.question !== undefined && a.question === b.question && idsOf(a).some((id) => idsOf(b).includes(id));

/** Whether two lists of `refs` or `blocks` have an item in common; an empty or absent list names none, so it is about any. */
export const shareItem = (a: unknown, b: unknown): boolean =>
  !Array.isArray(a) || !Array.isArray(b) || a.length === 0 || b.length === 0 || a.some((item) => b.includes(item));

/**
 * What `id` was answered on its latest date: `latest` is the last such row, `refusal` the first that does not approve.
 * A date cannot order two answers of one day, so an id is approved only when every answer on its latest date approves.
 * A refusal of its twin (`isTwinAsk`) about `item` counts as one of `id`.
 */
export const latestAnswers = <T extends AnswerRow>(rows: T[], id: string, item: number, approves: (row: T) => boolean): { latest?: T; refusal?: T } => {
  const own = rows.filter((row) => row.id === id);
  const asked = (row: T): AskedRow => ({ ...row, question: questionOf(row) });
  const isTwinRefusal = (row: T): boolean => !approves(row) && shareItem(row.refs, [item]) && own.some((o) => isTwinAsk(asked(o), asked(row)));
  const of = [...own, ...rows.filter(isTwinRefusal)].filter((row): row is T & { date: string } => typeof row.date === 'string' && DATE_RE.test(row.date));
  const date = of.reduce((max, row) => (row.date > max ? row.date : max), '');
  const today = of.filter((row) => row.date === date);
  return { latest: today.at(-1), refusal: today.find((row) => !approves(row)) };
};

/** Validates a `concept_approval` object; returns null on any malformed input. */
export const parseConceptApproval = (raw: unknown): ConceptApproval | null => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.issue !== 'number' || !Number.isInteger(r.issue) || r.issue <= 0) return null;
  if (typeof r.body_hash !== 'string' || r.body_hash.length === 0 || /\s/.test(r.body_hash)) return null;
  return { issue: r.issue, body_hash: r.body_hash };
};

/**
 * Valid concept approvals recorded for `issue` in `<campaignDir>/owner-decisions.json`.
 * An absent file and malformed rows hold no approval. A file that does not parse throws: reported as
 * "no approval", it would have the owner asked again for one the file may hold.
 */
export function conceptApprovalsFor(campaignDir: string, issue: number): ConceptApproval[] {
  if (!Number.isInteger(issue) || issue <= 0) return [];
  const file = path.join(campaignDir, 'owner-decisions.json');
  return fs.existsSync(file) ? conceptApprovalsIn(readJsonFile(file, file), issue) : [];
}

/** `conceptApprovalsFor` on the parsed content of `owner-decisions.json`. */
export function conceptApprovalsIn(ownerDecisions: unknown, issue: number): ConceptApproval[] {
  const list = (ownerDecisions as { decisions?: unknown } | null)?.decisions;
  if (!Array.isArray(list)) return [];

  const rows = list.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null && !Array.isArray(row));
  const approves = (row: Record<string, unknown>): boolean => typeof row.answer !== 'string' || isDesignApproval(row.answer);
  const out: ConceptApproval[] = [];
  for (const d of rows) {
    if (typeof d.text !== 'string' || !d.text.trim() || typeof d.date !== 'string' || !DATE_RE.test(d.date)) continue;
    const approval = parseConceptApproval(d.concept_approval);
    if (!approval || approval.issue !== issue) continue;
    if (!approves(d) || (typeof d.id === 'string' && latestAnswers(rows, d.id, issue, approves).refusal)) continue;
    out.push(approval);
  }
  return out;
}
