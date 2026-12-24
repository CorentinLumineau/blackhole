import {
  AC_VERDICTS,
  CAPTURE_STATUSES,
  COMPANION_REPAIR_VCODES,
  DECISION_RECORD_KINDS,
  FINDING_ORIGINS,
  PARTIAL_PHASES,
  RECHECK_VERDICTS,
  SEVERITIES,
  VERIFICATION_MODES,
  VERIFICATION_VERDICTS,
  WORKTREE_DISPOSITIONS,
} from './constants.ts';
import {
  GAIN_EFFORT_EXPECTED,
  isGainEffortScore,
  isNonEmptyString,
  isNumber,
  isString,
  isStringArray,
  pushEnumError,
  requireField,
  validateObjectAt,
} from './predicates.ts';

export function validateArrayOf(
  value: unknown,
  path: string,
  validateEntry: (entry: unknown, entryPath: string) => string[],
): string[] {
  const errors: string[] = [];
  if (!Array.isArray(value)) {
    errors.push(`${path}: expected array`);
    return errors;
  }
  value.forEach((entry, index) => {
    errors.push(...validateEntry(entry, `${path}[${index}]`));
  });
  return errors;
}

export function validateFinding(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, finding) => {
    requireField(errors, finding, 'vcode', isNonEmptyString, 'non-empty string');
    requireField(errors, finding, 'severity', isString, 'string');
    requireField(errors, finding, 'file', isString, 'string');
    requireField(errors, finding, 'line', isNumber, 'number');
    requireField(errors, finding, 'summary', isString, 'string');

    if (finding.vcode === 'V-PARETO-02') {
      requireField(errors, finding, 'gain', isGainEffortScore, GAIN_EFFORT_EXPECTED);
      requireField(errors, finding, 'effort', isGainEffortScore, GAIN_EFFORT_EXPECTED);
    }
    if (isString(finding.severity)) {
      pushEnumError(errors, 'severity', finding.severity, SEVERITIES);
    }

    // ADR-036 (issue #815) — optional: absence means "no claim made" (backward compatible).
    if ('verification_mode' in finding && isString(finding.verification_mode)) {
      pushEnumError(errors, 'verification_mode', finding.verification_mode, VERIFICATION_MODES);
    } else if ('verification_mode' in finding) {
      errors.push('verification_mode: expected string');
    }

    if ('origin' in finding) {
      if (isString(finding.origin)) {
        pushEnumError(errors, 'origin', finding.origin, FINDING_ORIGINS);
      } else {
        errors.push('origin: expected string');
      }
    }

    // ADR-134 — optional V-UX-09/10 citation; review-aggregate re-checks it before a BLOCK stands.
    if ('cited_value' in finding && !isString(finding.cited_value)) {
      errors.push('cited_value: expected string');
    }
    if ('declared_set_ref' in finding && !(isString(finding.declared_set_ref) && /^[^#]+#[\w-]+$/.test(finding.declared_set_ref))) {
      errors.push('declared_set_ref: expected "<set file>#<axis>"');
    }

    if ('locations' in finding) {
      errors.push(...validateArrayOf(finding.locations, 'locations', validateFindingLocation));
    }

    if (finding.severity === 'BLOCK' && isString(finding.file) && finding.file.length === 0) {
      errors.push('file: a BLOCK finding requires a non-empty file');
    }
  });
}

function validateFindingLocation(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
    requireField(errors, entry, 'line', isNumber, 'number');
  });
}

export function validateFindingsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateFinding);
}

export function validateDecisionRecord(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, record) => {
    requireField(errors, record, 'kind', isString, 'string');
    if (isString(record.kind)) {
      pushEnumError(errors, 'kind', record.kind, DECISION_RECORD_KINDS);
    }
    requireField(errors, record, 'touch_paths', isStringArray, 'string[]');
    requireField(errors, record, 'decision', isNonEmptyString, 'non-empty string');
    requireField(errors, record, 'why', isNonEmptyString, 'non-empty string');

    const hasPr = isNumber(record.pr);
    const hasIssue = isNumber(record.issue);
    if (hasPr === hasIssue) {
      errors.push('pr/issue: exactly one of pr or issue is required');
    }
  });
}

export function validateDecisionRecordsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateDecisionRecord);
}

function checkAcResult(errors: string[], row: Record<string, unknown>): void {
  requireField(errors, row, 'criterion', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'check', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'result', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'verdict', isString, 'string');
  if (isString(row.verdict)) {
    pushEnumError(errors, 'verdict', row.verdict, AC_VERDICTS);
  }
}

export function validateAcResult(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, checkAcResult);
}

// The reviewer's per-`Closes`-member criterion row: an `ac_results[]` row plus the `issue` it belongs to.
export function validateCriterionRow(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, row) => {
    checkAcResult(errors, row);
    requireField(errors, row, 'issue', isNumber, 'number');
  });
}

export function validateAcResultsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateAcResult);
}

export function validateVisualEvidenceEntry(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'target', isNumber, 'number');
    requireField(errors, entry, 'capture_status', isString, 'string');
    if (isString(entry.capture_status)) {
      pushEnumError(errors, 'capture_status', entry.capture_status, CAPTURE_STATUSES);
    }

    if (entry.capture_status === 'captured') {
      requireField(errors, entry, 'path', isNonEmptyString, 'non-empty string');
      requireField(errors, entry, 'route', isNonEmptyString, 'non-empty string');
      requireField(errors, entry, 'state', isNonEmptyString, 'non-empty string');
    }

    if (entry.capture_status === 'unavailable') {
      requireField(errors, entry, 'note', isNonEmptyString, 'non-empty string');
    }
  });
}

export function validateVisualEvidenceArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateVisualEvidenceEntry);
}

// ADR-036 (issue #815) — a clean/negative investigation leg (one that produces no `Finding`
// object) gets a structural home to disclose its verification basis into, sibling to
// `recheck[]`/`verification[]` (`reviewer-schemas.md` § Reviewer). Deliberately not named
// `verification` — that name is already claimed twice in this codebase for different meanings
// (the reviewer's own `verification[]` recheck array and `hunter`'s per-finding
// `CONFIRMED`/`STALE` field).
export function validateVerificationLegEntry(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'direction', isNonEmptyString, 'non-empty string');
    requireField(errors, entry, 'mode', isString, 'string');
    if (isString(entry.mode)) {
      pushEnumError(errors, 'mode', entry.mode, VERIFICATION_MODES);
    }
    requireField(errors, entry, 'evidence', isNonEmptyString, 'non-empty string');
  });
}

export function validateVerificationLegsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateVerificationLegEntry);
}

const validateFindingVerdict =
  (verdicts: readonly string[]) =>
  (value: unknown, path: string): string[] =>
    validateObjectAt(value, path, (errors, entry) => {
      requireField(errors, entry, 'finding_id', isNonEmptyString, 'non-empty string');
      pushEnumError(errors, 'verdict', entry.verdict, verdicts);
      requireField(errors, entry, 'evidence', isNonEmptyString, 'non-empty string');
    });

/** `recheck[]`: a misspelled `not_fixed` would leave its finding closed. */
export function validateRecheckArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateFindingVerdict(RECHECK_VERDICTS));
}

/** `verification[]`: a `refuted` entry downgrades a BLOCK, so it needs its evidence. */
export function validateVerificationArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateFindingVerdict(VERIFICATION_VERDICTS));
}

export function validateCompanionRepairEntry(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'vcode', isString, 'string');
    if (isString(entry.vcode)) {
      pushEnumError(errors, 'vcode', entry.vcode, COMPANION_REPAIR_VCODES);
    }
    requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
    requireField(errors, entry, 'action', isNonEmptyString, 'non-empty string');
  });
}

export function validateCompanionRepairsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateCompanionRepairEntry);
}

export function validateConflictHunkEntry(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
    requireField(errors, entry, 'lines', isNonEmptyString, 'non-empty string');
    requireField(errors, entry, 'excerpt', isNonEmptyString, 'non-empty string');
  });
}

export function validateConflictHunksArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateConflictHunkEntry);
}

// Issue #492 — stop --now leg B: shared `status: partial` payload shape, dispatched identically
// by all six role validators (`worker-schemas.md` § Partial result). Mirrors the array-of-strings
// return style of `validateAcResultsArray`/`validateVisualEvidenceArray` above rather than a
// per-role reimplementation (`V-DRY-01`).
export function validatePartialResult(data: Record<string, unknown>): string[] {
  const errors: string[] = [];

  requireField(errors, data, 'phase_reached', isString, 'string');
  if (isString(data.phase_reached)) {
    pushEnumError(errors, 'phase_reached', data.phase_reached, PARTIAL_PHASES);
  }

  if (!('partial_result' in data)) {
    errors.push('partial_result: required');
    return errors;
  }
  errors.push(...validateObjectAt(data.partial_result, 'partial_result', (resultErrors, partialResult) => {
    requireField(resultErrors, partialResult, 'work_done', isNonEmptyString, 'non-empty string');
    requireField(resultErrors, partialResult, 'work_remaining', isNonEmptyString, 'non-empty string');
    requireField(resultErrors, partialResult, 'worktree_disposition', isString, 'string');
    if (isString(partialResult.worktree_disposition)) {
      pushEnumError(resultErrors, 'worktree_disposition', partialResult.worktree_disposition, WORKTREE_DISPOSITIONS);
    }

    if (partialResult.worktree_disposition === 'pushed') {
      requireField(resultErrors, partialResult, 'branch', isNonEmptyString, 'non-empty string');
    } else if ('branch' in partialResult && partialResult.branch !== null) {
      resultErrors.push('branch: expected null when worktree_disposition is not "pushed"');
    }
  }));
  return errors;
}
