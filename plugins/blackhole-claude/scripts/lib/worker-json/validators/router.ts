import { PLAN_MODES, ROUTE_STATUSES, ROUTER_RATIONALE_MAX_LENGTH, TASK_TYPES, TRIGGERS } from '../constants.ts';
import {
  isBodyHash,
  isBoolean,
  isConfidenceScore,
  isNumber,
  isString,
  requireEnumField,
  requireField,
  validateObjectAt,
} from '../predicates.ts';
import { validateRoleEnvelope } from '../shared-validators.ts';

export function validateRoute(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, route) => {
    requireField(errors, route, 'needs_split', isBoolean, 'boolean');
    requireField(errors, route, 'needs_clarification', isBoolean, 'boolean');
    requireField(errors, route, 'needs_research', isBoolean, 'boolean');
    requireField(errors, route, 'needs_investigation', isBoolean, 'boolean');
    requireField(errors, route, 'needs_design', isBoolean, 'boolean');
    requireField(errors, route, 'needs_brainstorm', isBoolean, 'boolean');
    requireField(errors, route, 'needs_analysis', isBoolean, 'boolean');

    requireEnumField(errors, route, 'task_type', TASK_TYPES);
    requireEnumField(errors, route, 'plan_mode', PLAN_MODES);

    requireField(errors, route, 'security_review_required', isBoolean, 'boolean');
    requireField(errors, route, 'docs_impact', isBoolean, 'boolean');
    requireField(errors, route, 'ui', isBoolean, 'boolean');

    if (!('confidence' in route)) {
      errors.push('confidence: required');
    } else {
      errors.push(...validateObjectAt(route.confidence, 'confidence', (scoreErrors, confidence) => {
        for (const field of ['split', 'design', 'plan_mode', 'security', 'docs', 'brainstorm', 'analysis', 'ui'] as const) {
          requireField(scoreErrors, confidence, field, isConfidenceScore, 'number (0-100)');
        }
      }));
    }

    requireField(errors, route, 'body_hash', isBodyHash, '64-character lowercase hex sha256 digest');
    requireField(errors, route, 'computed_at_phase', isString, 'string');
    requireField(errors, route, 'revision', isNumber, 'number');
  });
}

export function validateRouter(data: unknown): string[] {
  return validateRoleEnvelope(data, ROUTE_STATUSES, (payload, errors) => {
    if (payload.status === 'routed') {
      if (!('route' in payload)) {
        errors.push('route: required');
      } else {
        errors.push(...validateRoute(payload.route, 'route'));
      }
      requireEnumField(errors, payload, 'trigger', TRIGGERS);
      if ('rationale' in payload) {
        if (!isString(payload.rationale)) {
          errors.push('rationale: expected string');
        } else {
          if (payload.rationale.trim().length === 0) {
            errors.push('rationale: must be non-empty after trim');
          } else if (payload.rationale.length > ROUTER_RATIONALE_MAX_LENGTH) {
            errors.push(`rationale: exceeds maximum length ${ROUTER_RATIONALE_MAX_LENGTH}`);
          }
        }
      }
    } else if (payload.status === 'error') {
      requireField(errors, payload, 'error', isString, 'string');
    }
  });
}
