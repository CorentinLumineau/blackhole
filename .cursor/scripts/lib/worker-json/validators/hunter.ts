import {
  HUNTER_SEVERITIES,
  HUNTER_STATUSES,
  HUNTER_VERIFICATIONS,
} from '../constants.ts';
import {
  isBoolean,
  GAIN_EFFORT_EXPECTED,
  isGainEffortScore,
  isNonEmptyString,
  isNumber,
  isObject,
  isString,
  isStringArray,
  requireEnumField,
  requireField,
  validateObjectAt,
} from '../predicates.ts';
import { validateArrayOf, validateRoleEnvelope } from '../shared-validators.ts';

function validateHunterFinding(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, finding) => {
    requireField(errors, finding, 'kind', isNonEmptyString, 'non-empty string');
    requireField(errors, finding, 'file', isString, 'string');
    requireField(errors, finding, 'line', isNumber, 'number');
    requireField(errors, finding, 'summary', isString, 'string');
    requireField(errors, finding, 'evidence_snippet', isString, 'string');
    requireField(errors, finding, 'rationale', isString, 'string');
    requireField(errors, finding, 'gain', isGainEffortScore, GAIN_EFFORT_EXPECTED);
    requireField(errors, finding, 'effort', isGainEffortScore, GAIN_EFFORT_EXPECTED);
    requireEnumField(errors, finding, 'severity', HUNTER_SEVERITIES);
    requireEnumField(errors, finding, 'verification', HUNTER_VERIFICATIONS);
  });
}

function validateHunterFindingsArray(value: unknown, path: string): string[] {
  return validateArrayOf(value, path, validateHunterFinding);
}

function validateHunterTerritory(value: unknown, path: string): string[] {
  return validateObjectAt(value, path, (errors, territory) => {
    requireField(errors, territory, 'bands_scanned', isStringArray, 'string[]');
    requireField(errors, territory, 'exhausted', isBoolean, 'boolean');
  });
}

/** A wave that could not run read nothing, so it may neither report findings nor close territory. */
function validateDegraded(data: Record<string, unknown>): string[] {
  if (!isBoolean(data.degraded)) return ['degraded: expected boolean'];
  if (!data.degraded) return [];
  const errors: string[] = [];
  const territory = isObject(data.territory) ? data.territory : {};
  if (Array.isArray(territory.bands_scanned) && territory.bands_scanned.length > 0) errors.push('territory.bands_scanned: expected [] when degraded is true');
  if (territory.exhausted === true) errors.push('territory.exhausted: expected false when degraded is true');
  if (Array.isArray(data.findings) && data.findings.length > 0) errors.push('findings: expected [] when degraded is true');
  return errors;
}

export function validateHunter(data: unknown): string[] {
  // Issue #492 — stop --now leg B: `partial` skips the `kind`/`findings` shape entirely
  // (`worker-schemas.md` § Partial result — not a smaller `complete`).
  return validateRoleEnvelope(data, HUNTER_STATUSES, (payload, errors) => {
    requireField(errors, payload, 'kind', isNonEmptyString, 'non-empty string');

    if (payload.status === 'complete') {
      requireField(errors, payload, 'wave', isNumber, 'number');
      if (!('territory' in payload)) {
        errors.push('territory: required');
      } else {
        errors.push(...validateHunterTerritory(payload.territory, 'territory'));
      }
      if (!('findings' in payload)) {
        errors.push('findings: required');
      } else {
        errors.push(...validateHunterFindingsArray(payload.findings, 'findings'));
      }
      if ('degraded' in payload) errors.push(...validateDegraded(payload));
    } else if (payload.status === 'error') {
      requireField(errors, payload, 'error', isString, 'string');
      if (!('findings' in payload)) {
        errors.push('findings: required');
      } else {
        errors.push(...validateHunterFindingsArray(payload.findings, 'findings'));
      }
    }
  });
}
