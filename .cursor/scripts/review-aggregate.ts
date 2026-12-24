import { execFileSync } from 'child_process';
import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
import { parseFlags } from './lib/argv-flags.ts';
import { decide, gitIo } from './lib/slop-citation/slop-citation-check.mjs';
import { OUTCOME_STATUSES, RECHECK_VERDICTS, SEVERITIES, VERIFICATION_VERDICTS, normalizeSeverity, normalizeStatus, severityRank } from './lib/worker-json/constants.ts';
import { validateRecheckArray } from './lib/worker-json/shared-validators.ts';
import { isClosedFinding, type LedgerFinding } from './lib/promote-review-artifact.ts';
import { isGainEffortScore, isNonEmptyString } from './lib/worker-json/predicates.ts';
import { paretoPriority } from './lib/pareto.ts';
import { closedIssues } from './lib/campaign-status/merged.ts';
import { attributionLines } from './lib/attribution.ts';
import { ambiguousIdReason, citedRows } from './lib/ledger-id.ts';
import { auditMemberCriteria, parseMemberCriteria, type CriteriaGap, type CriterionRow } from './lib/member-criteria.ts';
import { GIT_CAPABLE_REVIEWER_AGENTS, isGitCapableReviewer } from './lib/merge-gate/review-independence.ts';
import { directReviewBlockers, findUnloadedAuditModules, type AuditContext } from './lib/audit-module-triggers.ts';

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

// Queue `review_iteration` value (incremented after each changes_requested run) at which an
// aggregate that is still not LGTM returns `rethink`.
export const MAX_REVIEW_ITERATIONS = 3;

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
  // below, not consumed from this field directly by aggregateReview itself.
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

function dedupKey(finding: Finding): string {
  return `${finding.vcode}\0${finding.file}\0${finding.line}\0${finding.issue_ref ?? ''}`;
}

function stampIssueRef(findings: Finding[], issueRef: number): Finding[] {
  return findings.map((finding) => ({
    ...finding,
    issue_ref: finding.issue_ref ?? issueRef,
  }));
}

// Mirrors stampIssueRef's "own value wins" shape — see that function's own comment for the
// dedup-key rationale this stamping order preserves.
function stampPrRef(findings: Finding[], prRef: number | null): Finding[] {
  return findings.map((finding) => ({
    ...finding,
    pr_ref: finding.pr_ref ?? prRef,
  }));
}

// Stable idempotency marker: matches a previously-applied caveat regardless of
// the interpolated confidence value, so re-running the gate over an
// already-gated finding never appends a second caveat (V-API-01 fix).
const LOW_CONFIDENCE_CAVEAT_RE =
  /\[low-confidence finding: verify before acting — confidence \d+\]/;

function lowConfidenceCaveat(confidence: number): string {
  return `[low-confidence finding: verify before acting — confidence ${confidence}]`;
}

/**
 * Clamps/validates a raw `confidence` value read from (possibly external)
 * finding data: values below 0 clamp to 0, values above 100 clamp to 100,
 * and anything that isn't a finite number (including `NaN`) is treated as
 * absent (`undefined`, i.e. full confidence). `undefined` stays `undefined`.
 */
function clampConfidence(confidence: unknown): number | undefined {
  if (confidence === undefined) {
    return undefined;
  }
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) {
    return undefined;
  }
  return Math.min(100, Math.max(0, confidence));
}

/**
 * Confidence-band gate (AC1): findings with `confidence < 50` are dropped
 * entirely; `confidence` in `[50, 80]` (inclusive on both ends) survive but
 * are downgraded from `BLOCK` to `WARN` (never BLOCK in this band) and carry
 * an explicit caveat in `summary` naming the finding's actual confidence
 * value; `confidence > 80` (or absent, i.e. full confidence) pass through
 * unchanged. Mirrors `reviewer.md` §11 / `review-core.md`'s documented band
 * boundaries as the deterministic backstop. Idempotent: re-running the gate
 * over findings that already carry the caveat marker is a no-op — it does
 * not append the marker a second time.
 */
export function applyConfidenceGate(findings: Finding[]): Finding[] {
  return findings
    .map((finding) => {
      const clamped = clampConfidence(finding.confidence);
      return clamped === finding.confidence ? finding : { ...finding, confidence: clamped };
    })
    .filter((finding) => finding.confidence === undefined || finding.confidence >= 50)
    .map((finding) => {
      if (finding.confidence === undefined || finding.confidence > 80) {
        return finding;
      }

      const alreadyGated = LOW_CONFIDENCE_CAVEAT_RE.test(finding.summary);

      return {
        ...finding,
        severity: finding.severity === 'BLOCK' ? 'WARN' : finding.severity,
        summary: alreadyGated
          ? finding.summary
          : `${finding.summary} ${lowConfidenceCaveat(finding.confidence)}`,
      };
    });
}

const UNLINKED_RECHECK = 'no prior finding matched finding_id — linkage could not be resolved';

/**
 * Excludes a prior finding from the collision set when the reviewer's
 * `recheck[]` names it `verdict: fixed` via the ledger `id` — the same
 * "recognize a prior pass's artifact, don't re-collide with it" idempotency
 * pattern as `LOW_CONFIDENCE_CAVEAT_RE` above, applied to a second signal.
 * Exclusion happens before dedup and before the LGTM computation, so a
 * recheck-fixed finding never collides with or suppresses a fresh one at the
 * same file:line. A `recheck` entry whose `finding_id` matches no prior
 * finding (`citedRows`), or more than one, is fail-loud, not silently dropped: it is returned in
 * `unresolved`, and the caller forces `lgtm: false` when `unresolved` is
 * non-empty — an unresolvable linkage must escalate, never pass silently.
 */
function resolveRecheckExclusions(
  prior: Finding[],
  recheck: RecheckEntry[],
  stillOpen: ReadonlySet<Finding>,
): { resolvedPrior: Finding[]; unresolved: UnresolvedRecheckEntry[] } {
  const citedIds = recheck.map((r) => r.finding_id);
  const fixed = new Set<Finding>();
  const unresolved: UnresolvedRecheckEntry[] = [];
  for (const finding_id of new Set(recheck.filter((r) => r.verdict === 'fixed').map((r) => r.finding_id))) {
    const named = citedRows(prior, finding_id, citedIds);
    if (named.length === 1) {
      if (!stillOpen.has(named[0]!)) fixed.add(named[0]!);
    } else {
      unresolved.push({
        finding_id,
        verdict: 'fixed',
        reason: named.length === 0
          ? UNLINKED_RECHECK
          : ambiguousIdReason(named),
      });
    }
  }
  const resolvedPrior = prior.filter((f) => !isFixedPrior(f) && !fixed.has(f));
  return { resolvedPrior, unresolved };
}

/**
 * Downgrades a primary finding when the independent verification spawn (V-SEC-07,
 * issue #439) returns `verdict: 'refuted'` for its `finding_id` — mirrors
 * `resolveRecheckExclusions`'s pre-dedup special-casing of a named `finding_id`, but
 * downgrades rather than excludes: an independently-unreproducible finding stays
 * visible at `WARN` (a paper trail) instead of vanishing, since "could not reproduce"
 * is weaker evidence than "confirmed fixed in a later commit" (recheck's own exclusion
 * case). Only `BLOCK` findings are downgraded (to `WARN`, same one-tier step
 * `applyConfidenceGate` already uses below) — a `confirmed` verdict, or an unmatched
 * `finding_id`, is a no-op.
 */
function applyVerificationDowngrades(
  findings: Finding[],
  verification: VerificationEntry[],
): Finding[] {
  const refutedIds = new Set(
    verification.filter((v) => v.verdict === 'refuted').map((v) => v.finding_id),
  );
  if (refutedIds.size === 0) {
    return findings;
  }
  return findings.map((finding) =>
    finding.severity === 'BLOCK' && finding.id !== undefined && refutedIds.has(finding.id)
      ? { ...finding, severity: 'WARN' }
      : finding,
  );
}

const SLOP_CODES = new Set(['V-UX-09', 'V-UX-10']);
const SLOP_CAVEAT_RE = /\s?\[unverified slop citation: [\w-]+\]/;

/**
 * ADR-134: a V-UX-09/10 BLOCK stands only when the deterministic citation check verifies it.
 * Everything else, including a row with no citation or a run with no check (no --base-ref),
 * downgrades to WARN with the check's reason, so the reviewer's judgment alone never blocks.
 */
export function applySlopCitationCheck(findings: Finding[], check?: SlopCheck): Finding[] {
  return findings.map((finding) => {
    if (finding.severity !== 'BLOCK' || !SLOP_CODES.has(finding.vcode)) return finding;
    const cited =
      typeof finding.cited_value === 'string' &&
      finding.cited_value !== '' &&
      (finding.vcode === 'V-UX-10' || typeof finding.declared_set_ref === 'string');
    const outcome = !cited
      ? { verified: false, reason: 'missing-citation' }
      : check
        ? check(finding)
        : { verified: false, reason: 'no-base-ref' };
    if (outcome.verified) return finding;
    const summary = SLOP_CAVEAT_RE.test(finding.summary)
      ? finding.summary
      : `${finding.summary} [unverified slop citation: ${outcome.reason ?? 'not-verified'}]`;
    return { ...finding, severity: 'WARN', summary };
  });
}

function normalizeSummary(summary: string): string {
  return summary
    .replace(SLOP_CAVEAT_RE, '')
    .replace(LOW_CONFIDENCE_CAVEAT_RE, '')
    .replace(UNVERIFIED_CAVEAT, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Root-cause identity for the no-repeat rule: vcode + file + (explicit root_cause, else the
// normalized summary). Line is excluded so a moved occurrence still matches.
function rootCauseKey(finding: Finding): string {
  return `${finding.vcode}\0${finding.file}\0${finding.root_cause ?? normalizeSummary(finding.summary)}`;
}

const isRuled = (finding: Finding): boolean => (OUTCOME_STATUSES as readonly string[]).includes(finding.status ?? '');
/** A closed row that is no ruling: it neither stays listed nor suppresses a repeat, so a regression stays visible. */
const isFixedPrior = (finding: Finding): boolean => isClosedFinding(finding) && !isRuled(finding);
/** Listed or not, a settled row never counts as a blocker. */
const isSettled = (finding: Finding): boolean => finding.status === 'deferred' || isClosedFinding(finding);

const isKnownSeverity = (severity: string): boolean => (SEVERITIES as readonly string[]).includes(severity);
/**
 * A row this round's reviewer re-checked as `not_fixed` is live again whatever closed it, as `record-review.ts` writes it
 * back. One naming no prior row is unresolved: the defect it reports may be in no finding here.
 */
function reopenNotFixed(rows: Finding[], recheck: RecheckEntry[]): { prior: Finding[]; live: Set<Finding>; unresolved: UnresolvedRecheckEntry[] } {
  const citedIds = recheck.map((r) => r.finding_id);
  const named = new Set<Finding>();
  const unresolved: UnresolvedRecheckEntry[] = [];
  for (const finding_id of new Set(recheck.filter((r) => r.verdict === 'not_fixed').map((r) => r.finding_id))) {
    const matches = citedRows(rows, finding_id, citedIds);
    for (const row of matches) named.add(row);
    if (matches.length === 0) unresolved.push({ finding_id, verdict: 'not_fixed', reason: UNLINKED_RECHECK });
  }
  const live = new Set<Finding>();
  const prior = rows.map((row) => {
    if (!named.has(row)) return row;
    const reopened = isClosedFinding(row) ? { ...row, status: 'open', recheck: undefined } : row;
    live.add(reopened);
    return reopened;
  });
  return { prior, live, unresolved };
}

/** A legacy spelling reads as its tier, so the blocker count below sees it. */
const withTier = (finding: Finding): Finding => ({ ...finding, severity: normalizeSeverity(finding.severity) });

// Same root cause in one file is one finding (review-core.md § Review convergence rule 3):
// distinct occurrences are folded into the first finding's `locations[]`.
function mergeSameRootCause(findings: Finding[]): Finding[] {
  const byKey = new Map<string, Finding>();
  for (const f of findings) {
    const key = rootCauseKey(f);
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, f);
      continue;
    }
    const locations = existing.locations ?? [{ file: existing.file, line: existing.line }];
    if (!locations.some((l) => l.file === f.file && l.line === f.line)) {
      locations.push({ file: f.file, line: f.line });
    }
    byKey.set(key, {
      ...existing,
      locations,
      severity: severityRank(f.severity) > severityRank(existing.severity) ? f.severity : existing.severity,
    });
  }
  return [...byKey.values()];
}

// Only still-open priors suppress a repeat; a prior already fixed/resolved must not hide a
// regression, so an identical new finding is kept.
function dropRepeatsOfPrior(
  fresh: Finding[],
  prior: Finding[],
): { kept: Finding[]; rechecked: NonNullable<AggregateOutput['rechecked']> } {
  const priorByKey = new Map<string, Finding>();
  for (const p of prior) {
    if (p.id && !isFixedPrior(p)) priorByKey.set(rootCauseKey(p), p);
  }
  const kept: Finding[] = [];
  const rechecked: NonNullable<AggregateOutput['rechecked']> = [];
  for (const f of mergeSameRootCause(fresh)) {
    const match = priorByKey.get(rootCauseKey(f));
    if (match) {
      rechecked.push({ ledger_id: match.id!, vcode: f.vcode, file: f.file });
    } else {
      kept.push(f);
    }
  }
  return { kept, rechecked };
}

const UNVERIFIED_CAVEAT = ' [unverified BLOCK: no independent confirmation — downgraded]';

// A refuted BLOCK is already WARN by applyVerificationDowngrades; this step only flags coverage gaps.
// With no verification file a BLOCK stays BLOCK (fail-closed); a BLOCK missing from a
// supplied file also stays BLOCK and is reported in `unverified`. Pre-existing findings
// never block.
function applyConvergenceSeverity(
  findings: Finding[],
  verification: VerificationEntry[] | undefined,
): { findings: Finding[]; unverified: string[] } {
  const verdicts = new Map((verification ?? []).map((v) => [v.finding_id, v.verdict]));
  const unverified: string[] = [];
  const out = findings.map((f) => {
    if (f.severity !== 'BLOCK') return f;
    if (f.origin === 'pre-existing') return { ...f, severity: 'WARN' };
    if (verification === undefined || f.id === undefined) return f;
    if (!verdicts.has(f.id)) unverified.push(f.id);
    return f;
  });
  return { findings: out, unverified };
}

export function dedupeFindings(findings: Finding[]): Finding[] {
  const byKey = new Map<string, Finding>();

  // A settled row answers its own defect only: at its key, another root cause stays a finding of its own.
  const settled = new Set(findings.filter(isSettled).map(dedupKey));
  for (const finding of findings) {
    const base = dedupKey(finding);
    const key = settled.has(base) ? `${base}\0${rootCauseKey(finding)}` : base;
    const existing = byKey.get(key);
    const rise = existing ? severityRank(finding.severity) - severityRank(existing.severity) : 1;
    // At equal rank an open ledger row outlives a settled one, so it still counts.
    if (!existing || rise > 0 || (rise === 0 && finding.status === 'open' && isSettled(existing))) {
      byKey.set(key, finding);
    }
  }

  return [...byKey.values()];
}

/** Priority of a `V-PARETO-02` finding; null for any other V-code and for a ledger row whose scores are missing or off the scale. */
function candidatePriority({ vcode, gain, effort }: Finding): number | null {
  return vcode === 'V-PARETO-02' && isGainEffortScore(gain) && isGainEffortScore(effort) ? paretoPriority(gain, effort) : null;
}

export function buildParetoCandidates(findings: Finding[]): ParetoCandidate[] {
  return findings
    .flatMap((finding) => {
      const priority = candidatePriority(finding);
      return priority === null ? [] : [{ summary: finding.summary, priority, file: finding.file }];
    })
    .sort((a, b) => b.priority - a.priority);
}

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const severityDiff = severityRank(b.severity) - severityRank(a.severity);
    if (severityDiff !== 0) return severityDiff;

    if (a.vcode === 'V-PARETO-02' && b.vcode === 'V-PARETO-02') {
      return (candidatePriority(b) ?? 0) - (candidatePriority(a) ?? 0);
    }

    return 0;
  });
}

export function aggregateReview(input: {
  reviewer: ReviewerInput;
  issueRef: number;
  prRef?: number | null;
  priorFindings?: Finding[];
  // The independent verification spawn's own `verification[]` array (issue #439,
  // V-SEC-07), extracted by the caller from that separate spawn's returned JSON — not
  // read from `input.reviewer.verification`, which is reserved for the raw shape of
  // that spawn's own output, never the primary reviewer's.
  verification?: VerificationEntry[];
  // Opts into review-convergence rules (review-core.md § Review convergence); absent keeps the
  // legacy behaviour. `reviewIteration` is the queue value read before this run.
  convergence?: { reviewIteration: number };
  // Deterministic V-UX-09/10 citation check (ADR-134); the CLI builds it from --base-ref.
  slopCheck?: SlopCheck;
  // Issues the PR body closes; with `groupMembers` they form the member set audited per criterion.
  members?: number[];
  // The queue's `group_members` for this PR: a member missing from `members` is a V-GIT-01 BLOCK.
  groupMembers?: number[];
  // Criterion ids the plan's `## Member Criteria` lists per member.
  expectedCriteria?: Record<number, string[]> | null;
  // The PR body and each commit message, by source label: an AI attribution line in one is a V-GITATTR-01 BLOCK.
  attributionSources?: Array<{ source: string; text: string }>;
}): AggregateOutput {
  if (input.reviewer.status === 'error') {
    return {
      status: 'error',
      findings: [],
      blockers_count: 0,
      lgtm: false,
      pareto_candidates: [],
      unresolved_recheck: [],
      error: input.reviewer.error ?? 'reviewer error',
    };
  }

  // The ledger dedup key leads with `vcode`; an uncoded finding cannot be appended, so refuse it.
  const uncoded = input.reviewer.findings.filter((f) => !isNonEmptyString(f.vcode));
  if (uncoded.length > 0) {
    const where = uncoded.map((f) => `${f.file}:${f.line}`).join(', ');
    return {
      status: 'error',
      findings: [],
      blockers_count: 0,
      lgtm: false,
      pareto_candidates: [],
      unresolved_recheck: [],
      error: `reviewer returned ${uncoded.length} finding(s) with no vcode (${where}) — re-spawn the reviewer`,
    };
  }

  const offScale = input.reviewer.findings.filter(
    (f) => f.vcode === 'V-PARETO-02' && [f.gain, f.effort].some((score) => score !== undefined && !isGainEffortScore(score)),
  );
  if (offScale.length > 0) {
    const where = offScale.map((f) => `${f.file}:${f.line} gain=${f.gain} effort=${f.effort}`).join(', ');
    return {
      status: 'error',
      findings: [],
      blockers_count: 0,
      lgtm: false,
      pareto_candidates: [],
      unresolved_recheck: [],
      error: `reviewer returned ${offScale.length} V-PARETO-02 finding(s) scored off the 1-10 scale (${where}) — re-spawn the reviewer`,
    };
  }

  const reported = input.reviewer.findings.map(({ status: _status, recheck: _recheck, ...f }) => withTier(f));
  const recheck = input.reviewer.recheck ?? [];
  const reopening = reopenNotFixed(
    (input.priorFindings ?? []).map((f) => withTier(f.status === undefined ? f : { ...f, status: normalizeStatus(f.status) })),
    recheck,
  );
  // A prior row with no status is open; it is written out only where a settled row could absorb it.
  const settledKeys = new Set(reopening.prior.filter(isSettled).map(dedupKey));
  const prior = reopening.prior.map((f) => (f.status === undefined && settledKeys.has(dedupKey(f)) ? { ...f, status: 'open' } : f));
  // Only a live row must name a tier: a closed one may keep its own words.
  const untiered = [...reported, ...prior.filter((f) => !isSettled(f))].filter((f) => !isKnownSeverity(f.severity));
  if (untiered.length > 0) {
    const where = untiered.map((f) => `${f.id ?? `${f.file}:${f.line}`} severity=${JSON.stringify(f.severity)}`).join(', ');
    return {
      status: 'error',
      findings: [],
      blockers_count: 0,
      lgtm: false,
      pareto_candidates: [],
      unresolved_recheck: [],
      error: `${untiered.length} finding(s) with a severity other than ${SEVERITIES.join('|')} (${where}) — re-spawn the reviewer, or correct the ledger row`,
    };
  }

  const stampedIssueRef = stampIssueRef(reported, input.issueRef);
  const stamped = stampPrRef(stampedIssueRef, input.prRef ?? null);
  const { kept: fresh, rechecked } = input.convergence
    ? dropRepeatsOfPrior(stamped, prior)
    : { kept: stamped, rechecked: [] };
  const verifiedDowngrades = applySlopCitationCheck(
    input.verification?.length ? applyVerificationDowngrades(fresh, input.verification) : fresh,
    input.slopCheck,
  );
  const { findings: verified, unverified } = input.convergence
    ? applyConvergenceSeverity(verifiedDowngrades, input.verification)
    : { findings: verifiedDowngrades, unverified: [] as string[] };
  const exclusions = resolveRecheckExclusions(prior, recheck, reopening.live);
  const { resolvedPrior } = exclusions;
  const unresolved = [...exclusions.unresolved, ...reopening.unresolved];
  const closes = input.members ?? [];
  const memberSet = [...new Set([...closes, ...(input.groupMembers ?? [])])];
  const criteriaGaps = auditMemberCriteria({
    members: memberSet,
    criteria: input.reviewer.criteria ?? [],
    expected: input.expectedCriteria,
  });
  const unlinked = memberSet.length >= 2 ? (input.groupMembers ?? []).filter((m) => !closes.includes(m)) : [];
  const linkageFindings = stampPrRef(
    stampIssueRef(
      unlinked.map((m) => ({
        vcode: 'V-GIT-01',
        severity: 'BLOCK',
        file: 'PR body',
        line: 1,
        summary: `PR body has no Closes #${m} for group member #${m}`,
      })),
      input.issueRef,
    ),
    input.prRef ?? null,
  );
  const attributionFindings = stampPrRef(
    stampIssueRef(
      (input.attributionSources ?? []).flatMap(({ source, text }) => {
        const lines = attributionLines(text, { skipFences: source === 'PR body' });
        return lines.length === 0 ? [] : [{ vcode: 'V-GITATTR-01', severity: 'BLOCK', file: source, line: 1, summary: `${source} carries AI attribution: ${lines.join(' | ')}` }];
      }),
      input.issueRef,
    ),
    input.prRef ?? null,
  );
  const gated = applyConfidenceGate([...resolvedPrior, ...verified, ...linkageFindings, ...attributionFindings]);
  const deduped = dedupeFindings(gated);
  const findings = sortFindings(deduped);
  const blockers_count = findings.filter((f) => f.severity === 'BLOCK' && !isSettled(f)).length;
  const lgtm =
    input.reviewer.status === 'complete' && blockers_count === 0 && unresolved.length === 0 && criteriaGaps.length === 0;
  const rethink = !lgtm && (input.convergence?.reviewIteration ?? 0) >= MAX_REVIEW_ITERATIONS;
  const status = lgtm ? 'approved' : rethink ? 'rethink' : 'changes_requested';

  return {
    status,
    findings,
    blockers_count,
    lgtm,
    pareto_candidates: buildParetoCandidates(findings),
    unresolved_recheck: unresolved,
    ...(memberSet.length >= 2 ? { criteria_gaps: criteriaGaps } : {}),
    ...(input.convergence ? { rechecked, unverified } : {}),
  };
}

const gitOut = (cwd: string, args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** Each commit message on `<base>..head`, labelled `commit <short sha>`, with `origin/<base>` preferred so a stale
 *  local base does not count commits already merged as the PR's own; an error when no range resolves. */
export function commitMessages(cwd: string, base: string, head: string): { sources: Array<{ source: string; text: string }> } | { error: string } {
  const resolved = [`refs/remotes/origin/${base}`, base].find((ref) => {
    try {
      gitOut(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  });
  if (!resolved) return { error: `--base-ref ${base} does not resolve in ${cwd}` };
  try {
    const out = gitOut(cwd, ['log', '--format=%h%x00%B%x1e', `${resolved}..${head}`]);
    const sources = out
      .split('\x1e')
      .map((entry) => entry.replace(/^\n/, ''))
      .filter((entry) => entry.includes('\0'))
      .map((entry) => {
        const [sha, text] = entry.split('\0');
        return { source: `commit ${sha}`, text };
      });
    return { sources };
  } catch (error) {
    return { error: `git log ${resolved}..${head} failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` };
  }
}

function parseArgs(argv: string[]): {
  reviewerFile?: string;
  issueRef?: string;
  prRef?: string;
  priorFile?: string;
  verificationFile?: string;
  reviewIteration?: string;
  baseRef?: string;
  repoDir?: string;
  head?: string;
  auditContextFile?: string;
  prBodyFile?: string;
  groupMembers?: string;
  planFile?: string;
  reviewerAgent?: string;
  directReview: boolean;
} {
  const flags = parseFlags(argv.slice(2));
  return {
    reviewerFile: typeof flags['reviewer-file'] === 'string' ? flags['reviewer-file'] : undefined,
    issueRef: typeof flags['issue-ref'] === 'string' ? flags['issue-ref'] : undefined,
    prRef: typeof flags['pr-ref'] === 'string' ? flags['pr-ref'] : undefined,
    priorFile: typeof flags['prior-file'] === 'string' ? flags['prior-file'] : undefined,
    verificationFile: typeof flags['verification-file'] === 'string' ? flags['verification-file'] : undefined,
    reviewIteration: typeof flags['review-iteration'] === 'string' ? flags['review-iteration'] : undefined,
    baseRef: typeof flags['base-ref'] === 'string' ? flags['base-ref'] : undefined,
    repoDir: typeof flags['repo-dir'] === 'string' ? flags['repo-dir'] : undefined,
    head: typeof flags['head'] === 'string' ? flags['head'] : undefined,
    auditContextFile: typeof flags['audit-context-file'] === 'string' ? flags['audit-context-file'] : undefined,
    prBodyFile: typeof flags['pr-body-file'] === 'string' ? flags['pr-body-file'] : undefined,
    groupMembers: typeof flags['group-members'] === 'string' ? flags['group-members'] : undefined,
    planFile: typeof flags['plan-file'] === 'string' ? flags['plan-file'] : undefined,
    reviewerAgent: typeof flags['reviewer-agent'] === 'string' ? flags['reviewer-agent'] : undefined,
    directReview: flags['direct-review'] === true,
  };
}

/** Validates the reviewer return shape `{status: complete|error, findings[]}` that `--reviewer-file` reads. */
export function isReviewerInput(value: unknown): value is ReviewerInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    (obj.status === 'complete' || obj.status === 'error') &&
    Array.isArray(obj.findings)
  );
}

function isFindingArray(value: unknown): value is Finding[] {
  return Array.isArray(value);
}

function isVerificationEntryArray(value: unknown): value is VerificationEntry[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (typeof entry !== 'object' || entry === null) return false;
      const obj = entry as Record<string, unknown>;
      return (
        typeof obj.finding_id === 'string' &&
        (obj.verdict === 'confirmed' || obj.verdict === 'refuted')
      );
    })
  );
}

if (import.meta.main) {
  const { reviewerFile, issueRef, prRef, priorFile, verificationFile, reviewIteration, baseRef, repoDir, head, auditContextFile, prBodyFile, groupMembers, planFile, reviewerAgent, directReview } = parseArgs(process.argv);

  if (!reviewerFile || !issueRef) {
    console.error(
      'Usage: bun run scripts/review-aggregate.ts --reviewer-file <path> --issue-ref <N> [--pr-ref <P>] [--prior-file <ledger-rows.json>] [--verification-file <verification-entries.json>] [--review-iteration <N>] [--base-ref <PR base ref>] [--repo-dir <PR checkout>] [--head <PR head ref>] [--pr-body-file <path>] [--group-members <a,b,...>] [--plan-file <path>] --audit-context-file <audit-context.json> --reviewer-agent <agent type spawned> [--direct-review]',
    );
    process.exit(1);
  }

  const issueRefNum = Number(issueRef);
  if (!Number.isInteger(issueRefNum)) {
    console.error(`--issue-ref must be an integer, got: ${issueRef}`);
    process.exit(1);
  }

  let prRefNum: number | null = null;
  if (prRef !== undefined) {
    prRefNum = Number(prRef);
    if (!Number.isInteger(prRefNum)) {
      console.error(`--pr-ref must be an integer, got: ${prRef}`);
      process.exit(1);
    }
  }

  try {
    const reviewerRaw = readJsonFile(reviewerFile, 'reviewer file');
    if (!isReviewerInput(reviewerRaw)) {
      throw new Error('reviewer file: invalid reviewer JSON shape');
    }
    const recheckErrors = reviewerRaw.recheck === undefined ? [] : validateRecheckArray(reviewerRaw.recheck, 'recheck');
    if (recheckErrors.length > 0) {
      throw new Error(`reviewer file: ${recheckErrors.join('; ')} — ask the reviewer for a corrected return`);
    }

    // See GIT_CAPABLE_REVIEWER_AGENTS.
    if (!reviewerAgent) {
      throw new Error(`--reviewer-agent is required (one of: ${GIT_CAPABLE_REVIEWER_AGENTS.join(', ')})`);
    }
    if (!isGitCapableReviewer(reviewerAgent)) {
      throw new Error(
        `--reviewer-agent ${reviewerAgent} is not git-capable (allowed: ${GIT_CAPABLE_REVIEWER_AGENTS.join(', ')}) — re-spawn the reviewer`,
      );
    }

    // Fail closed: a review whose diff matches an on-demand module's trigger but whose
    // `loaded_modules` omits that module skipped an audit (ADR-034 amendment, V-AUDIT-01). The
    // context comes from `scripts/audit-context.ts`. `--direct-review` (the orchestrator's own
    // review, no reviewer spawned) is not an opt-out: it is accepted only when that same context
    // shows a docs-only diff with no other module trigger holding.
    if (!auditContextFile) {
      throw new Error('--audit-context-file is required (build it with scripts/audit-context.ts)');
    }
    const auditContext = readJsonFile(auditContextFile, 'audit context file') as AuditContext;
    if (directReview) {
      const blockers = directReviewBlockers(auditContext);
      if (blockers.length > 0) {
        throw new Error(`--direct-review refused: ${blockers.join('; ')} — spawn a reviewer instead`);
      }
    } else {
      const unloaded = findUnloadedAuditModules(auditContext, reviewerRaw.loaded_modules);
      if (unloaded.length > 0) {
        throw new Error(`reviewer skipped on-demand audit module(s) whose trigger holds: ${unloaded.join(', ')} — re-spawn the reviewer`);
      }
    }

    let priorFindings: Finding[] | undefined;
    if (priorFile) {
      const priorRaw = readJsonFile(priorFile, 'prior file');
      if (!isFindingArray(priorRaw)) {
        throw new Error('prior file: expected JSON array');
      }
      priorFindings = priorRaw;
    }

    let verification: VerificationEntry[] | undefined;
    if (verificationFile) {
      const verificationRaw = readJsonFile(verificationFile, 'verification file');
      if (!isVerificationEntryArray(verificationRaw)) {
        throw new Error(
          'verification file: expected JSON array of { finding_id, verdict, evidence }',
        );
      }
      verification = verificationRaw;
    }

    let convergence: { reviewIteration: number } | undefined;
    if (reviewIteration === undefined) {
      console.error(
        'warning: --review-iteration omitted — convergence rules (rethink, no-repeat, same-root-cause merge, BLOCK verification) are not applied',
      );
    } else {
      const n = Number(reviewIteration);
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`--review-iteration must be a non-negative integer, got: ${reviewIteration}`);
      }
      convergence = { reviewIteration: n };
      if (!verificationFile) {
        console.error(
          'warning: --verification-file omitted on a convergence run — every BLOCK stays BLOCK (fail-closed, unverified)',
        );
      }
    }

    let slopCheck: SlopCheck | undefined;
    if (baseRef) {
      // One git snapshot per run; the PR checkout is the working tree's HEAD.
      let io: ReturnType<typeof gitIo> | null = null;
      try {
        // The PR checkout and head, not the orchestrator's cwd: citations name the PR's files.
        io = gitIo({ base: baseRef, head: head ?? 'HEAD', cwd: repoDir ?? process.cwd() });
      } catch {
        console.error(`warning: --base-ref ${baseRef} does not resolve — V-UX-09/10 BLOCK findings downgrade to WARN`);
      }
      slopCheck = (f) => {
        if (!io) return { verified: false, reason: 'ref-unresolved' };
        const [setFile, axis] = (f.declared_set_ref ?? '').split('#');
        try {
          const r = decide({ code: f.vcode, file: f.file, line: f.line, value: f.cited_value, axis, setFile }, io);
          return r.verdict === 'VERIFIED' ? { verified: true } : { verified: false, reason: r.reason };
        } catch {
          return { verified: false, reason: 'internal-error' };
        }
      };
    } else {
      console.error('warning: --base-ref omitted — V-UX-09/10 BLOCK findings downgrade to WARN (ADR-134)');
    }

    const prBody = prBodyFile ? fs.readFileSync(prBodyFile, 'utf-8') : undefined;
    const members = prBody === undefined ? undefined : closedIssues(prBody);
    const commits = baseRef ? commitMessages(repoDir ?? process.cwd(), baseRef, head ?? 'HEAD') : { error: 'no --base-ref' };
    if (prBody === undefined) console.error('warning: --pr-body-file omitted — the PR body is not scanned for V-GITATTR-01');
    if ('error' in commits) console.error(`warning: ${commits.error} — the branch commits are not scanned for V-GITATTR-01`);
    const attributionSources = [
      ...(prBody === undefined ? [] : [{ source: 'PR body', text: prBody }]),
      ...('sources' in commits ? commits.sources : []),
    ];
    const group = groupMembers?.split(',').filter((m) => m !== '').map(Number);
    if (group?.some((m) => !Number.isInteger(m) || m <= 0)) {
      throw new Error(`--group-members must be comma-separated issue numbers, got: ${groupMembers}`);
    }
    const expectedCriteria = planFile ? parseMemberCriteria(fs.readFileSync(planFile, 'utf-8')) : undefined;

    const result = aggregateReview({
      attributionSources,
      members,
      groupMembers: group,
      expectedCriteria,
      slopCheck,
      convergence,
      reviewer: reviewerRaw,
      issueRef: issueRefNum,
      prRef: prRefNum,
      priorFindings,
      verification,
    });
    if (result.unresolved_recheck.length > 0) {
      console.error(
        `${result.unresolved_recheck.length} unresolved_recheck entr${result.unresolved_recheck.length === 1 ? 'y' : 'ies'} — see the "unresolved_recheck" field in stdout output`,
      );
    }
    if (result.criteria_gaps && result.criteria_gaps.length > 0) {
      const issues = [...new Set(result.criteria_gaps.map((g) => `#${g.issue}`))].join(', ');
      console.error(`${result.criteria_gaps.length} criteria_gaps for ${issues} — see the "criteria_gaps" field in stdout output`);
    }
    if (result.status === 'error' && result.error) console.error(result.error);
    const echoed = {
      ...result,
      reviewer_agent: reviewerAgent,
      ...(auditContext.noPlanReason ? { no_plan_reason: auditContext.noPlanReason } : {}),
    };
    process.stdout.write(`${JSON.stringify(echoed, null, 2)}\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  }
}
