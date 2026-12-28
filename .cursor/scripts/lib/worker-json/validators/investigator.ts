import { ESCALATION_TRIGGERS, INVESTIGATOR_STATUSES, SUB_MODES } from '../constants.ts';
import {
  isConfidenceScore,
  isNumber,
  isString,
  requireEnumField,
  requireField,
} from '../predicates.ts';
import { validateRoleEnvelope } from '../shared-validators.ts';

// `complete` and `blocked` share the same note-file shape — the investigator always writes
// exactly one note per invocation regardless of whether a root cause was confirmed
// (investigator.md § Note schema), so both statuses require the same core fields.
function validateInvestigatorCoreFields(data: Record<string, unknown>, errors: string[]): void {
  requireField(errors, data, 'note_path', isString, 'string');
  requireEnumField(errors, data, 'sub_mode', SUB_MODES);
  requireField(errors, data, 'confidence', isConfidenceScore, 'number (0-100)');
  requireField(errors, data, 'computed_at_revision', isNumber, 'number');
}

// `escalation_trigger` is always present on `blocked` — the investigator sets it identically
// on every hypothesis-set exhaustion and never tracks its own escalation history
// (investigator.md § `investigate` sub-mode Escalation). Whether the orchestrator escalates
// again or blocks the issue is state it alone tracks via `queue.json` notes, invisible here
// (`orchestrator-dispatch.md` § Investigator Escalation Dispatch).
function validateInvestigatorBlockedFields(data: Record<string, unknown>, errors: string[]): void {
  requireEnumField(errors, data, 'escalation_trigger', ESCALATION_TRIGGERS);
}

export function validateInvestigator(data: unknown): string[] {
  return validateRoleEnvelope(data, INVESTIGATOR_STATUSES, (payload, errors) => {
    if (payload.status === 'complete' || payload.status === 'blocked') {
      validateInvestigatorCoreFields(payload, errors);
    }
    if (payload.status === 'blocked') {
      validateInvestigatorBlockedFields(payload, errors);
    }
    if (payload.status === 'error') {
      requireField(errors, payload, 'error', isString, 'string');
    }
  });
}
