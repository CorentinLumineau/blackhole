import { REVIEWER_STATUSES } from '../constants.ts';
import { isString, isStringArray, requireField } from '../predicates.ts';
import { AUDIT_MODULE_TRIGGERS } from '../../audit-module-triggers.ts';
import {
  validateArrayOf,
  validateCriterionRow,
  validateFindingsArray,
  validateRecheckArray,
  validateRoleEnvelope,
  validateVerificationArray,
  validateVerificationLegsArray,
} from '../shared-validators.ts';

export function validateReviewer(data: unknown): string[] {
  // Issue #492 — stop --now leg B: `partial` carries `partial_result` instead of `findings`
  // (`worker-schemas.md` § Partial result — not a smaller `complete`).
  return validateRoleEnvelope(data, REVIEWER_STATUSES, (payload, errors) => {
    if (!('findings' in payload)) {
      errors.push('findings: required');
    } else {
      errors.push(...validateFindingsArray(payload.findings, 'findings'));
    }

    if ('recheck' in payload) {
      errors.push(...validateRecheckArray(payload.recheck, 'recheck'));
    }
    if ('verification' in payload) {
      errors.push(...validateVerificationArray(payload.verification, 'verification'));
    }

    // ADR-036 (issue #815) — sibling to recheck[]/verification[], optional.
    if ('verification_legs' in payload) {
      errors.push(...validateVerificationLegsArray(payload.verification_legs, 'verification_legs'));
    }

    // Per-`Closes`-member criterion verdicts; `review-aggregate.ts` refuses LGTM on a batch PR without them.
    if ('criteria' in payload) {
      errors.push(...validateArrayOf(payload.criteria, 'criteria', validateCriterionRow));
    }

    // Issue #1387 — on-demand audit modules the reviewer Read; `review-aggregate.ts
    // --audit-context-file` compares it against the modules whose trigger holds for the diff.
    if ('loaded_modules' in payload) {
      if (!isStringArray(payload.loaded_modules)) {
        errors.push('loaded_modules: expected string[]');
      } else {
        for (const m of payload.loaded_modules) {
          if (!(m in AUDIT_MODULE_TRIGGERS)) errors.push(`loaded_modules: unknown audit module "${m}"`);
        }
      }
    }

    if (payload.status === 'error') {
      requireField(errors, payload, 'error', isString, 'string');
    }
  });
}
