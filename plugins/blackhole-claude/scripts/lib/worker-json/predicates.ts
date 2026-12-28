import { inParetoScale } from '../pareto.ts';

export const GAIN_EFFORT_EXPECTED = 'integer (1-10)';

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isNumber(value: unknown): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number' && !Number.isNaN(item));
}

export function isNonEmptyString(value: unknown): value is string {
  return isString(value) && value.trim().length > 0;
}

export function isGainEffortScore(value: unknown): value is number {
  return isNumber(value) && inParetoScale(value);
}

export function isEvidence(value: unknown): value is { command: string; result: string } {
  return isObject(value) && isNonEmptyString(value.command) && isNonEmptyString(value.result);
}

export function isConfidenceScore(value: unknown): value is number {
  return isNumber(value) && value >= 0 && value <= 100;
}

// Issue #885 — 64-character lowercase hex sha256 digest shape. Domain-specific
// rather than a generic `isSha256Hex` (V-YAGNI-03): `body_hash` is its only
// consumer today. See `queue-dag.md` § `body_hash` algorithm for the convention.
export function isBodyHash(value: unknown): value is string {
  return isString(value) && /^[0-9a-f]{64}$/.test(value);
}

export function pushEnumError(errors: string[], field: string, value: unknown, allowed: readonly string[]) {
  if (!allowed.includes(String(value))) {
    errors.push(`${field}: invalid enum value "${String(value)}" (expected ${allowed.join('|')})`);
  }
}

export function requireField(
  errors: string[],
  obj: Record<string, unknown>,
  field: string,
  predicate: (value: unknown) => boolean,
  typeLabel: string,
) {
  if (!(field in obj)) {
    errors.push(`${field}: required`);
    return;
  }
  if (!predicate(obj[field])) {
    errors.push(`${field}: expected ${typeLabel}`);
  }
}

export function requireEnumField(
  errors: string[],
  obj: Record<string, unknown>,
  field: string,
  allowed: readonly string[],
): boolean {
  requireField(errors, obj, field, isString, 'string');
  if (isString(obj[field])) {
    pushEnumError(errors, field, obj[field], allowed);
    return true;
  }
  return false;
}

export function optionalEnumField(
  errors: string[],
  obj: Record<string, unknown>,
  field: string,
  allowed: readonly string[],
): boolean {
  if (!(field in obj)) return false;
  if (!isString(obj[field])) {
    errors.push(`${field}: expected string`);
    return false;
  }
  pushEnumError(errors, field, obj[field], allowed);
  return true;
}

/**
 * Checks a nested object. `check` writes its messages with bare field names, as `requireField` does;
 * each one leaves here with `path` in front, so a check never writes the path itself.
 */
export function validateObjectAt(
  value: unknown,
  path: string,
  check: (errors: string[], object: Record<string, unknown>) => void,
): string[] {
  if (!isObject(value)) return [`${path}: expected object`];
  const errors: string[] = [];
  check(errors, value);
  return errors.map((error) => `${path}.${error}`);
}
