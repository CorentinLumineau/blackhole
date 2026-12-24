import type { Role } from './types.ts';

// Issue #492 — stop --now leg B: the third top-level worker-return value, structurally exclusive
// with `complete`/`blocked` (`worker-schemas.md` § Partial result Design Decision). Declared once
// and appended to every role's status array below rather than six independent string literals
// (`V-DRY-01`).
export const PARTIAL_STATUS = 'partial' as const;

export const PLANNER_STATUSES = ['ready', 'blocked', 'error', PARTIAL_STATUS] as const;
export const IMPLEMENTER_STATUSES = ['complete', 'blocked', 'error', PARTIAL_STATUS] as const;
export const REVIEWER_STATUSES = ['complete', 'error', PARTIAL_STATUS] as const;
export const TRACKS = ['quick', 'standard', 'skip', 'design', 'brainstorm'] as const;
export const SIZE_ESTIMATES = ['xs', 's', 'm', 'l', 'xl'] as const;
export const EXECUTION_MODES = ['standard', 'refactor-strict', 'docs-only'] as const;
// Router `rationale` length cap: the validator enforces it and `workflows/campaign-chains.js`
// `ROUTE_SCHEMA` repeats the literal (plain JS, cannot import), pinned by a parity test.
export const ROUTER_RATIONALE_MAX_LENGTH = 500;
export const SEVERITIES = ['BLOCK', 'WARN', 'INFO'] as const;
// Mercure's four-tier severities collapse onto blackhole's: CRITICAL|HIGH -> BLOCK, MEDIUM|LOW ->
// WARN (blackhole's INFO is optional, so LOW is not INFO). The one tier map V-MPARITY-01 and the
// ledger aliases below both read.
export const MERCURE_SEVERITY_TIERS: Readonly<Record<string, 'BLOCK' | 'WARN'>> = {
  CRITICAL: 'BLOCK',
  HIGH: 'BLOCK',
  MEDIUM: 'WARN',
  LOW: 'WARN',
};
// The ledger once spelled the optional severity NOTE, and a consumer ledger can carry mercure
// tiers. Readers accept both; nothing writes them (`migrate-ledger-schema.ts` rewrites old rows,
// V-LEDGER-01 reports them).
export const LEGACY_SEVERITY_ALIASES: Readonly<Record<string, (typeof SEVERITIES)[number]>> = {
  NOTE: 'INFO',
  ...MERCURE_SEVERITY_TIERS,
};
/** True when `severity` is an own key of the alias table (not an inherited `toString` etc.). */
export const isLegacySeverity = (severity: unknown): severity is string =>
  typeof severity === 'string' && Object.hasOwn(LEGACY_SEVERITY_ALIASES, severity);
export const normalizeSeverity = (severity: string): string =>
  isLegacySeverity(severity) ? LEGACY_SEVERITY_ALIASES[severity] : severity;
const SEVERITY_RANK: Readonly<Record<string, number>> = { BLOCK: 3, WARN: 2, INFO: 1 };
/** BLOCK 3, WARN 2, INFO 1, legacy aliases as their target, anything else 0. */
export const severityRank = (severity: string | undefined): number => {
  const normalized = normalizeSeverity(severity ?? '');
  return Object.hasOwn(SEVERITY_RANK, normalized) ? SEVERITY_RANK[normalized] : 0;
};
export const ROUTE_STATUSES = ['routed', 'error', PARTIAL_STATUS] as const;
export const TASK_TYPES = ['feature', 'bugfix', 'refactor', 'docs'] as const;
export const DECISION_RECORD_KINDS = ['root-cause', 'approach', 'refactor', 'improvement', 'reuse'] as const;
export const ESCALATION_TRIGGERS = ['failed_attempts', 'touch_paths_overrun', 'hypotheses_exhausted', 'merge_conflict_semantic', 'environmental_blocker', 'dispatch_refused', 'claim_lost'] as const;
export const SPRINT_CONTRACT_STATUSES = ['PASS', 'PARTIAL', 'N/A'] as const;
export const AC_VERDICTS = ['PASS', 'FAIL', 'N/A'] as const;
export const RECHECK_VERDICTS = ['fixed', 'not_fixed'] as const;
export const VERIFICATION_VERDICTS = ['confirmed', 'refuted'] as const;
export const PLAN_MODES = ['skip', 'quick', 'full'] as const;
export const TRIGGERS = ['initial', 'clarify-resolved', 'research-landed', 'investigation-landed', 'analysis-landed', 'adoption'] as const;
export const INVESTIGATOR_STATUSES = ['complete', 'blocked', 'error', PARTIAL_STATUS] as const;
export const HUNTER_STATUSES = ['complete', 'error', PARTIAL_STATUS] as const;
export const AUDITOR_STATUSES = ['complete', 'blocked', 'error', PARTIAL_STATUS] as const;
// Why a remediation row filed no new issue (`dedup`); `new` means an issue was filed. The three
// reasons are `dedupFindings`' `DedupReason` (scripts/lib/audit-findings.ts).
export const AUDITOR_DEDUP_VALUES = ['new', 'open-issue', 'prior-run', 'ledger', 'below-threshold'] as const;

// Issue #492 — `partial_result` field shapes (`worker-schemas.md` § Partial result). A local,
// deliberately separate list from `scripts/lib/build/facts.ts`'s `PHASE_NAMES` — that module is
// build-time doc-generation only and no `scripts/lib/worker-json/*` file imports from
// `scripts/lib/build/*` today; introducing that cross-import for one shared array is a worse
// coupling than the four-string duplication (`V-KISS-01`).
export const PARTIAL_PHASES = ['handle', 'plan', 'implement', 'review'] as const;
export const WORKTREE_DISPOSITIONS = ['pushed', 'clean', 'dirty-uncommitted'] as const;
export const HUNTER_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'BLOCK'] as const;
export const HUNTER_VERIFICATIONS = ['CONFIRMED', 'STALE'] as const;
// ADR-036 — disambiguated from the two existing `verification`-named shapes above
// (`HUNTER_VERIFICATIONS` and the reviewer's own `verification[]` recheck array): whether a
// finding or a `verification_legs[]` entry was backed by a probe/test that actually ran
// (`executed`) or by static analysis / code-reading only (`reasoned`).
export const FINDING_ORIGINS = ['new', 'pre-existing'] as const;
export const VERIFICATION_MODES = ['executed', 'reasoned'] as const;
export const LEGACY_VERIFICATION_MODE_ALIASES: Readonly<Record<string, (typeof VERIFICATION_MODES)[number]>> = {
  read: 'reasoned',
  static: 'reasoned',
};
/** True when `mode` is an own key of the alias table (not an inherited `toString` etc.). */
export const isLegacyVerificationMode = (mode: unknown): mode is string =>
  typeof mode === 'string' && Object.hasOwn(LEGACY_VERIFICATION_MODE_ALIASES, mode);
export const normalizeVerificationMode = (mode: string): string =>
  isLegacyVerificationMode(mode) ? LEGACY_VERIFICATION_MODE_ALIASES[mode] : mode;
export const SUB_MODES = ['research', 'investigate', 'analyze'] as const;
export const BRAINSTORM_CHILDREN_CAP = 5;
export const CAPTURE_STATUSES = ['captured', 'unavailable'] as const;
export const COMPANION_REPAIR_VCODES = ['V-ADA-01', 'V-ADA-05', 'V-ADA-09'] as const;
export const RULING_DISPOSITIONS = ['close', 'amend', 'proceed'] as const;

export const ROLE_FROM_TYPE: Record<string, Role> = {
  planner: 'planner',
  implementer: 'implementer',
  reviewer: 'reviewer',
  router: 'router',
  investigator: 'investigator',
  hunter: 'hunter',
  auditor: 'auditor',
  'blackhole:planner': 'planner',
  'blackhole:implementer': 'implementer',
  'blackhole:reviewer': 'reviewer',
  'blackhole:router': 'router',
  'blackhole:investigator': 'investigator',
  'blackhole:hunter': 'hunter',
  'blackhole:auditor': 'auditor',
};

export const ROLE_PATTERN =
  /\b(?:blackhole:)?(planner|implementer|reviewer|router|investigator|hunter|auditor)\b/i;

// Terminal ledger outcomes recording how a finding was answered; each needs a one-line `reason`.
export const OUTCOME_STATUSES = ['wrong', 'intentional', 'not-worth'] as const;

/** True when an outcome-status row lacks the required one-line `reason` (blank, absent, non-string or multi-line). */
export const isOutcomeReasonMissing = (row: { status?: unknown; reason?: unknown }): boolean =>
  (OUTCOME_STATUSES as readonly unknown[]).includes(row.status) &&
  (typeof row.reason !== 'string' || row.reason.trim() === '' || /[\r\n]/.test(row.reason.trim()));

// The closed ledger status vocabulary; `findings-ledger.md` documents the same seven values.
export const LEDGER_STATUSES = [
  'open',
  'fixed-in-pr',
  'deferred',
  'resolved',
  'wrong',
  'intentional',
  'not-worth',
] as const;
// Spellings older ledgers carry. Only the migration and V-LEDGER-01's hint read this table;
// the write guard does not, so nothing can newly write one of them.
export const LEGACY_STATUS_ALIASES: Readonly<Record<string, (typeof LEDGER_STATUSES)[number]>> = {
  archived: 'resolved',
  retracted: 'wrong',
  wontfix: 'not-worth',
  fixed: 'fixed-in-pr',
  superseded: 'resolved',
  accepted: 'intentional',
  noted: 'not-worth',
  deferred_to_issue: 'deferred',
};
/** True when `status` is an own key of the alias table (not an inherited `toString` etc.). */
export const isLegacyStatus = (status: unknown): status is string =>
  typeof status === 'string' && Object.hasOwn(LEGACY_STATUS_ALIASES, status);
export const normalizeStatus = (status: string): string =>
  isLegacyStatus(status) ? LEGACY_STATUS_ALIASES[status] : status;

/**
 * `manual-triage` records that the rule could not decide, so it is never final: such a row is
 * examined on every pass, and a better rule or a target that changed state settles it.
 */
export const isManualTriage = (f: { status?: unknown; reconciliation_rule?: unknown }): boolean =>
  f.status === 'open' && f.reconciliation_rule === 'manual-triage';
