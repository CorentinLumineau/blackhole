import { AUDITOR_DEDUP_VALUES, AUDITOR_STATUSES } from '../constants.ts';
import {
  isBoolean,
  isNonEmptyString,
  isNumber,
  isObject,
  isString,
  pushEnumError,
  requireField,
  validateObjectAt,
} from '../predicates.ts';
import { validateArrayOf, validatePartialResult } from '../shared-validators.ts';

function validateRemediation(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, entry) => {
    requireField(errors, entry, 'finding_id', isNonEmptyString, 'non-empty string');
    if (!('issue' in entry) || (entry.issue !== null && !isNumber(entry.issue))) {
      errors.push('issue: required (number or null)');
    }
    requireField(errors, entry, 'dedup', isString, 'string');
    if (isString(entry.dedup)) pushEnumError(errors, 'dedup', entry.dedup, AUDITOR_DEDUP_VALUES);
    if (entry.dedup === 'new' && !isNumber(entry.issue)) errors.push('issue: a "new" remediation needs the filed issue number');
    if (entry.dedup !== 'new' && entry.issue !== null && 'issue' in entry) errors.push('issue: a deduped remediation files no issue (expected null)');
  });
}

function validateDraftPr(pr: unknown): string[] {
  if (pr === null) return [];
  if (!isObject(pr)) return ['pr: expected object or null'];
  return validateObjectAt(pr, 'pr', (errors, draftPr) => {
    requireField(errors, draftPr, 'number', isNumber, 'number');
    requireField(errors, draftPr, 'url', isNonEmptyString, 'non-empty string');
    requireField(errors, draftPr, 'draft', isBoolean, 'boolean');
    // The audit route never merges and never marks ready: a non-draft PR is refused outright.
    if (draftPr.draft !== true) errors.push('draft: must be true (the audit PR is always a draft)');
  });
}

export function validateAuditor(data: unknown): string[] {
  const errors: string[] = [];
  if (!isObject(data)) return ['payload: expected object'];

  requireField(errors, data, 'status', isString, 'string');
  if (isString(data.status)) pushEnumError(errors, 'status', data.status, AUDITOR_STATUSES);

  if (data.status === 'partial') {
    errors.push(...validatePartialResult(data));
    return errors;
  }

  requireField(errors, data, 'issue', isNumber, 'number');

  if (data.status === 'complete') {
    requireField(errors, data, 'audited_repo', isNonEmptyString, 'non-empty string');
    requireField(errors, data, 'dimension', isNonEmptyString, 'non-empty string');
    requireField(errors, data, 'mode', isNonEmptyString, 'non-empty string');
    requireField(errors, data, 'report_path', isNonEmptyString, 'non-empty string');
    requireField(errors, data, 'findings_path', isNonEmptyString, 'non-empty string');
    if (!('pr' in data)) errors.push('pr: required (object or null)');
    else errors.push(...validateDraftPr(data.pr));
    if (!('remediations' in data)) errors.push('remediations: required');
    else errors.push(...validateArrayOf(data.remediations, 'remediations', validateRemediation));
  } else if (data.status === 'blocked' || data.status === 'error') {
    requireField(errors, data, 'note', isNonEmptyString, 'non-empty string');
  }
  return errors;
}
