import type { CriteriaGap, CriterionRow } from './member-criteria.ts';
import type { LedgerFinding } from './promote-review-artifact.ts';
import type { RECHECK_VERDICTS, VERIFICATION_VERDICTS } from './worker-json/constants.ts';

export type Finding = {
  id?: string;
  vcode: string;
  severity: string;
  file: string;
  line: number;
  summary: string;
  issue_ref?: number;
  pr_ref?: number | null;
  gain?: number;
  effort?: number;
  confidence?: number;
  locations?: { file: string; line: number }[];
  origin?: 'new' | 'pre-existing';
  root_cause?: string;
  // Ledger status and re-checks of a prior row; dropped from a reviewer's findings, which cannot settle themselves.
  status?: string;
  recheck?: LedgerFinding['recheck'];
  // Ids a prior row had before a state-branch merge gave them to another finding.
  renumbered_from?: string[];
  // V-UX-09/10 citation (ADR-134): the literal value, and for V-UX-09 `<set file>#<axis>`.
  cited_value?: string;
  declared_set_ref?: string;
};

export type SlopCheck = (finding: Finding) => { verified: boolean; reason?: string };

export type RecheckEntry = {
  finding_id: string;
  verdict: (typeof RECHECK_VERDICTS)[number];
  evidence: string;
};

// Sibling shape to RecheckEntry, distinct meaning (issue #439, V-SEC-07): a recheck
// verdict resolves whether a *prior, already-ledgered* finding was fixed by a later
// commit; a verification verdict resolves whether a primary reviewer's
// *fresh, same-pass* finding survives an independent second reviewer's attempt to
// disprove it. Kept as its own type — not a repurposing of RecheckEntry, which already
// has a fixed meaning tied to fix-verification (review-core.md § Recheck mode).
export type VerificationEntry = {
  finding_id: string;
  verdict: (typeof VERIFICATION_VERDICTS)[number];
  evidence: string;
};

export type UnresolvedRecheckEntry = {
  finding_id: string;
  verdict: string;
  reason: string;
};

export type ReviewerInput = {
  status: 'complete' | 'error';
  findings: Finding[];
  recheck?: RecheckEntry[];
  // Present only on the raw JSON a verification spawn (review-core.md § Independent
  // security verification) returns — never on a primary reviewer's own output. Read by
  // the orchestrator and passed to aggregateReview's separate `verification` input
  // in `scripts/review-aggregate.ts`, not consumed from this field directly by aggregateReview itself.
  verification?: VerificationEntry[];
  // On-demand audit modules the reviewer Read (`reviewer.md` § On-demand audit modules).
  loaded_modules?: string[];
  // Per-criterion verdicts, one row per acceptance criterion and `Closes` member
  // (`reviewer-schemas.md` § `criteria`); audited only on a batch PR.
  criteria?: CriterionRow[];
  error?: string;
};

export type ParetoCandidate = {
  summary: string;
  priority: number;
  file: string;
};

export type AggregateOutput = {
  status: 'approved' | 'changes_requested' | 'rethink' | 'error';
  findings: Finding[];
  blockers_count: number;
  lgtm: boolean;
  rechecked?: { ledger_id: string; vcode: string; file: string }[];
  // Ids of BLOCK findings kept at BLOCK because a supplied verification file did not cover them.
  unverified?: string[];
  pareto_candidates: ParetoCandidate[];
  unresolved_recheck: UnresolvedRecheckEntry[];
  // Present only on a batch PR (two or more members); a non-empty list forces `lgtm: false`.
  criteria_gaps?: CriteriaGap[];
  error?: string;
};
