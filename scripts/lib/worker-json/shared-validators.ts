import {
  AC_VERDICTS,
  CAPTURE_STATUSES,
  COMPANION_REPAIR_VCODES,
  DECISION_RECORD_KINDS,
  FINDING_ORIGINS,
  PARTIAL_PHASES,
  SEVERITIES,
  VERIFICATION_MODES,
  WORKTREE_DISPOSITIONS,
} from './constants.ts';
import {
  GAIN_EFFORT_EXPECTED,
  isGainEffortScore,
  isNonEmptyString,
  isNumber,
  isObject,
  isString,
  isStringArray,
  pushEnumError,
  requireField,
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

export function validateFinding(finding: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(finding)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

  // requireField emits bare `<field>: ...` messages; prefix them with the finding's path.
  const fieldErrors: string[] = [];
  requireField(fieldErrors, finding, 'vcode', isNonEmptyString, 'non-empty string');
  requireField(fieldErrors, finding, 'severity', isString, 'string');
  requireField(fieldErrors, finding, 'file', isString, 'string');
  requireField(fieldErrors, finding, 'line', isNumber, 'number');
  requireField(fieldErrors, finding, 'summary', isString, 'string');

  if (finding.vcode === 'V-PARETO-02') {
    requireField(fieldErrors, finding, 'gain', isGainEffortScore, GAIN_EFFORT_EXPECTED);
    requireField(fieldErrors, finding, 'effort', isGainEffortScore, GAIN_EFFORT_EXPECTED);
  }
  errors.push(...fieldErrors.map((error) => `${path}.${error}`));
  if (isString(finding.severity)) {
    pushEnumError(errors, `${path}.severity`, finding.severity, SEVERITIES);
  }

  // ADR-036 (issue #815) — optional: absence means "no claim made" (backward compatible).
  if ('verification_mode' in finding && isString(finding.verification_mode)) {
    pushEnumError(errors, `${path}.verification_mode`, finding.verification_mode, VERIFICATION_MODES);
  } else if ('verification_mode' in finding) {
    errors.push(`${path}.verification_mode: expected string`);
  }

  if ('origin' in finding) {
    if (isString(finding.origin)) {
      pushEnumError(errors, `${path}.origin`, finding.origin, FINDING_ORIGINS);
    } else {
      errors.push(`${path}.origin: expected string`);
    }
  }

  // ADR-134 — optional V-UX-09/10 citation; review-aggregate re-checks it before a BLOCK stands.
  if ('cited_value' in finding && !isString(finding.cited_value)) {
    errors.push(`${path}.cited_value: expected string`);
  }
  if ('declared_set_ref' in finding && !(isString(finding.declared_set_ref) && /^[^#]+#[\w-]+$/.test(finding.declared_set_ref))) {
    errors.push(`${path}.declared_set_ref: expected "<set file>#<axis>"`);
  }

  if ('locations' in finding) {
    errors.push(...validateArrayOf(finding.locations, `${path}.locations`, validateFindingLocation));
  }

  if (finding.severity === 'BLOCK' && isString(finding.file) && finding.file.length === 0) {
    errors.push(`${path}.file: a BLOCK finding requires a non-empty file`);
  }

  return errors;
}

function validateFindingLocation(entry: unknown, path: string): string[] {
  const errors: string[] = [];
  if (!isObject(entry)) {
    return [`${path}: expected object`];
  }
  requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
  requireField(errors, entry, 'line', isNumber, 'number');
  return errors.map((error) => `${path}.${error}`);
}

export function validateFindingsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateFinding);
}

export function validateDecisionRecord(record: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(record)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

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

  return errors.map((error) => `${path}.${error}`);
}

export function validateDecisionRecordsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateDecisionRecord);
}

export function validateAcResult(row: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(row)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

  requireField(errors, row, 'criterion', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'check', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'result', isNonEmptyString, 'non-empty string');
  requireField(errors, row, 'verdict', isString, 'string');
  if (isString(row.verdict)) {
    pushEnumError(errors, 'verdict', row.verdict, AC_VERDICTS);
  }

  return errors.map((error) => `${path}.${error}`);
}

// The reviewer's per-`Closes`-member criterion row: an `ac_results[]` row plus the `issue` it belongs to.
export function validateCriterionRow(row: unknown, path: string): string[] {
  const errors = validateAcResult(row, path);
  if (isObject(row)) {
    const issueErrors: string[] = [];
    requireField(issueErrors, row, 'issue', isNumber, 'number');
    errors.push(...issueErrors.map((error) => `${path}.${error}`));
  }
  return errors;
}

export function validateAcResultsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateAcResult);
}

export function validateVisualEvidenceEntry(entry: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(entry)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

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

  return errors.map((error) => `${path}.${error}`);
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
export function validateVerificationLegEntry(entry: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(entry)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

  requireField(errors, entry, 'direction', isNonEmptyString, 'non-empty string');
  requireField(errors, entry, 'mode', isString, 'string');
  if (isString(entry.mode)) {
    pushEnumError(errors, 'mode', entry.mode, VERIFICATION_MODES);
  }
  requireField(errors, entry, 'evidence', isNonEmptyString, 'non-empty string');

  return errors.map((error) => `${path}.${error}`);
}

export function validateVerificationLegsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateVerificationLegEntry);
}

export function validateCompanionRepairEntry(entry: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(entry)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

  requireField(errors, entry, 'vcode', isString, 'string');
  if (isString(entry.vcode)) {
    pushEnumError(errors, 'vcode', entry.vcode, COMPANION_REPAIR_VCODES);
  }
  requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
  requireField(errors, entry, 'action', isNonEmptyString, 'non-empty string');

  return errors.map((error) => `${path}.${error}`);
}

export function validateCompanionRepairsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateCompanionRepairEntry);
}

export function validateConflictHunkEntry(entry: unknown, path: string): string[] {
  const errors: string[] = [];

  if (!isObject(entry)) {
    errors.push(`${path}: expected object`);
    return errors;
  }

  requireField(errors, entry, 'file', isNonEmptyString, 'non-empty string');
  requireField(errors, entry, 'lines', isNonEmptyString, 'non-empty string');
  requireField(errors, entry, 'excerpt', isNonEmptyString, 'non-empty string');

  return errors.map((error) => `${path}.${error}`);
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
  if (!isObject(data.partial_result)) {
    errors.push('partial_result: expected object');
    return errors;
  }

  const partialResult = data.partial_result;
  const resultErrors: string[] = [];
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

  errors.push(...resultErrors.map((error) => `partial_result.${error}`));
  return errors;
}
