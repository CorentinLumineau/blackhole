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

  if ('new_findings' in data && data.new_findings !== undefined && !Array.isArray(data.new_findings)) {
    errors.push('new_findings: expected array');
  }

  if ('filed_issues' in data && data.filed_issues !== undefined && !isNumberArray(data.filed_issues)) {
    errors.push('filed_issues: expected number[]');
  }

  if ('blocked_step' in data && data.blocked_step !== undefined && !isString(data.blocked_step)) {
    errors.push('blocked_step: expected string');
  }

  if ('decision_records' in data && data.decision_records !== undefined) {
    errors.push(...validateDecisionRecordsArray(data.decision_records, 'decision_records'));
  }

  if (optionalEnumField(errors, data, 'sprint_contract_status', SPRINT_CONTRACT_STATUSES)) {
    if (data.sprint_contract_status !== 'N/A') {
      if (!Array.isArray(data.ac_results) || data.ac_results.length === 0) {
        errors.push('ac_results: required non-empty array when sprint_contract_status is not N/A');
      }
    }
  }

  if ('ac_results' in data && data.ac_results !== undefined) {
    errors.push(...validateAcResultsArray(data.ac_results, 'ac_results'));
  }

  if ('visual_evidence' in data && data.visual_evidence !== undefined) {
    errors.push(...validateVisualEvidenceArray(data.visual_evidence, 'visual_evidence'));
  }

  if ('companion_repairs' in data && data.companion_repairs !== undefined) {
    errors.push(...validateCompanionRepairsArray(data.companion_repairs, 'companion_repairs'));
  }

  if ('conflict_hunks' in data && data.conflict_hunks !== undefined) {
    errors.push(...validateConflictHunksArray(data.conflict_hunks, 'conflict_hunks'));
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
