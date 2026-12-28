import {
  ESCALATION_TRIGGERS,
  EXECUTION_MODES,
  IMPLEMENTER_STATUSES,
  SPRINT_CONTRACT_STATUSES,
  TASK_TYPES,
} from '../constants.ts';
import {
  isBoolean,
  isEvidence,
  isNumber,
  isNumberArray,
  isString,
  optionalEnumField,
  requireField,
} from '../predicates.ts';
import {
  validateAcResultsArray,
  validateCompanionRepairsArray,
  validateConflictHunksArray,
  validateDecisionRecordsArray,
  validateRoleEnvelope,
  validateVisualEvidenceArray,
} from '../shared-validators.ts';

function validateImplementerCompleteFields(data: Record<string, unknown>, errors: string[]): void {
  requireField(errors, data, 'pr_number', isNumber, 'number');
  requireField(errors, data, 'branch', isString, 'string');
  requireField(errors, data, 'tests_passed', isBoolean, 'boolean');
  requireField(errors, data, 'touch_paths_honored', isBoolean, 'boolean');
  requireField(
    errors,
    data,
    'evidence',
    isEvidence,
    'object { command: string, result: string } with non-empty command and result',
  );
  optionalEnumField(errors, data, 'execution_mode', EXECUTION_MODES);
}

function validateImplementerBlockedFields(data: Record<string, unknown>, errors: string[]): void {
  if (optionalEnumField(errors, data, 'escalation_trigger', ESCALATION_TRIGGERS)) {
    if (data.escalation_trigger === 'merge_conflict_semantic') {
      if (!Array.isArray(data.conflict_hunks) || data.conflict_hunks.length === 0) {
        errors.push(
          'conflict_hunks: required non-empty array when escalation_trigger is merge_conflict_semantic',
        );
      }
    }
  }
}

const OPTIONAL_FIELD_CHECKS: ReadonlyArray<
  readonly [field: string, predicate: (value: unknown) => boolean, typeLabel: string]
> = [
  ['new_findings', Array.isArray, 'array'],
  ['filed_issues', isNumberArray, 'number[]'],
  ['blocked_step', isString, 'string'],
];

const POST_CONTRACT_ARRAY_VALIDATORS: ReadonlyArray<
  readonly [field: string, validate: (value: unknown, field: string) => string[]]
> = [
  ['ac_results', validateAcResultsArray],
  ['visual_evidence', validateVisualEvidenceArray],
  ['companion_repairs', validateCompanionRepairsArray],
  ['conflict_hunks', validateConflictHunksArray],
];

function validateOptionalField(
  errors: string[],
  data: Record<string, unknown>,
  field: string,
  predicate: (value: unknown) => boolean,
  typeLabel: string,
): void {
  if (field in data && data[field] !== undefined && !predicate(data[field])) {
    errors.push(`${field}: expected ${typeLabel}`);
  }
}

function validateOptionalWith(
  errors: string[],
  data: Record<string, unknown>,
  field: string,
  validate: (value: unknown, name: string) => string[],
): void {
  if (field in data && data[field] !== undefined) {
    errors.push(...validate(data[field], field));
  }
}

function validateSprintContractFields(data: Record<string, unknown>, errors: string[]): void {
  if (!optionalEnumField(errors, data, 'sprint_contract_status', SPRINT_CONTRACT_STATUSES)) return;
  if (data.sprint_contract_status === 'N/A') return;
  if (!Array.isArray(data.ac_results) || data.ac_results.length === 0) {
    errors.push('ac_results: required non-empty array when sprint_contract_status is not N/A');
  }
}

function validateImplementerOptionalFields(data: Record<string, unknown>, errors: string[]): void {
  // `pr` is legitimate one level down, inside a decision_records[] row, so the near-miss reads
  // as plausible at the top level. Diagnose it by name instead of letting the payload fail with
  // a bare `pr_number: required` (implementer-schemas.md § `pr_number`).
  if ('pr' in data) {
    errors.push(
      'pr: unknown field — the canonical top-level PR number is `pr_number` (`decision_records[].pr` is the separate nested field)',
    );
  }

  optionalEnumField(errors, data, 'task_type', TASK_TYPES);

  for (const [field, predicate, typeLabel] of OPTIONAL_FIELD_CHECKS) {
    validateOptionalField(errors, data, field, predicate, typeLabel);
  }
  validateOptionalWith(errors, data, 'decision_records', validateDecisionRecordsArray);
  validateSprintContractFields(data, errors);
  for (const [field, validate] of POST_CONTRACT_ARRAY_VALIDATORS) {
    validateOptionalWith(errors, data, field, validate);
  }
}

export function validateImplementer(data: unknown): string[] {
  // Issue #492 — stop --now leg B: a completed worker's answer to the Flush Request
  // (`worker-schemas.md` § Partial result), structurally exclusive with `complete`/`blocked`,
  // while still validating top-level optional fields on partial returns.
  return validateRoleEnvelope(
    data,
    IMPLEMENTER_STATUSES,
    (payload, errors) => {
      if (payload.status === 'complete') {
        validateImplementerCompleteFields(payload, errors);
      }

      if (payload.status === 'blocked') {
        validateImplementerBlockedFields(payload, errors);
      }

      validateImplementerOptionalFields(payload, errors);
    },
    { runBodyOnPartial: true },
  );
}
