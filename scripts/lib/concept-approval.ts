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
  if (!fs.existsSync(file)) return [];
  const list = (readJsonFile(file, file) as { decisions?: unknown } | null)?.decisions;
  if (!Array.isArray(list)) return [];

  const out: ConceptApproval[] = [];
  for (const row of list) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) continue;
    const d = row as Record<string, unknown>;
    if (typeof d.text !== 'string' || !d.text.trim() || typeof d.date !== 'string' || !DATE_RE.test(d.date)) continue;
    const approval = parseConceptApproval(d.concept_approval);
    if (approval && approval.issue === issue) out.push(approval);
  }
  return out;
}
