import { PLAN_MODES, ROUTE_STATUSES, ROUTER_RATIONALE_MAX_LENGTH, TASK_TYPES, TRIGGERS } from '../constants.ts';
import {
  isBodyHash,
  isBoolean,
  isConfidenceScore,
  isNumber,
  isObject,
  isString,
  pushEnumError,
  requireField,
  validateObjectAt,
} from '../predicates.ts';
import { validatePartialResult } from '../shared-validators.ts';

export function validateRoute(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, route) => {
    requireField(errors, route, 'needs_split', isBoolean, 'boolean');
    requireField(errors, route, 'needs_clarification', isBoolean, 'boolean');
    requireField(errors, route, 'needs_research', isBoolean, 'boolean');
    requireField(errors, route, 'needs_investigation', isBoolean, 'boolean');
    requireField(errors, route, 'needs_design', isBoolean, 'boolean');
    requireField(errors, route, 'needs_brainstorm', isBoolean, 'boolean');
    requireField(errors, route, 'needs_analysis', isBoolean, 'boolean');

    requireField(errors, route, 'task_type', isString, 'string');
    if (isString(route.task_type)) {
      pushEnumError(errors, 'task_type', route.task_type, TASK_TYPES);
    }

    requireField(errors, route, 'plan_mode', isString, 'string');
    if (isString(route.plan_mode)) {
      pushEnumError(errors, 'plan_mode', route.plan_mode, PLAN_MODES);
    }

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
  const errors: string[] = [];
  if (!isObject(data)) {
    return ['payload: expected object'];
  }

  requireField(errors, data, 'status', isString, 'string');
  if (isString(data.status)) {
    pushEnumError(errors, 'status', data.status, ROUTE_STATUSES);
  }

  if (data.status === 'routed') {
    if (!('route' in data)) {
      errors.push('route: required');
    } else {
      errors.push(...validateRoute(data.route, 'route'));
    }
    requireField(errors, data, 'trigger', isString, 'string');
    if (isString(data.trigger)) {
      pushEnumError(errors, 'trigger', data.trigger, TRIGGERS);
    }
    if ('rationale' in data) {
      if (!isString(data.rationale)) {
        errors.push('rationale: expected string');
      } else {
        if (data.rationale.trim().length === 0) {
          errors.push('rationale: must be non-empty after trim');
        } else if (data.rationale.length > ROUTER_RATIONALE_MAX_LENGTH) {
          errors.push(`rationale: exceeds maximum length ${ROUTER_RATIONALE_MAX_LENGTH}`);
        }
      }
    }
  } else if (data.status === 'error') {
    requireField(errors, data, 'error', isString, 'string');
  } else if (data.status === 'partial') {
    // Issue #492 — stop --now leg B (`worker-schemas.md` § Partial result).
    errors.push(...validatePartialResult(data));
  }

  return errors;
}
