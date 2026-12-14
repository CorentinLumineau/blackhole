import * as fs from 'fs';
import * as path from 'path';
import { readJsonFile } from './fs.ts';

// V-AUTO-03 — concept approval reader (`owner-decisions.json`). One approved `(issue, body_hash)`
// covers both `needs_design` and `needs_brainstorm` and invalidates only when `route.body_hash`
// changes. Malformed files or rows return no approvals (fail closed, never pass).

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
 * Absent, unreadable, or malformed files/rows fail closed as an empty list.
 */
export function conceptApprovalsFor(campaignDir: string, issue: number): ConceptApproval[] {
  if (!Number.isInteger(issue) || issue <= 0) return [];
  const file = path.join(campaignDir, 'owner-decisions.json');
  if (!fs.existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = readJsonFile(file, file);
  } catch {
    return [];
  }
  const list = (parsed as { decisions?: unknown } | null)?.decisions;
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
