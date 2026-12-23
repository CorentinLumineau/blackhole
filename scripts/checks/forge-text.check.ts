import { read, type CheckResult } from './check-utils.ts';
import { findMissingForgeTextRule } from '../lib/forge-text-rule.ts';

// V-FORGETEXT-01: every agent role that reads forge text carries the shared rule word for word.
const checkForgeTextRule = (): CheckResult => {
  const missing = findMissingForgeTextRule(read);
  return missing.length ? { id: 'V-FORGETEXT-01', ok: false, detail: missing.join('; ') } : { id: 'V-FORGETEXT-01', ok: true };
};

export const runChecks = (): CheckResult[] => [checkForgeTextRule()];
