// `merge_ready.*` configuration readers and check-name ignore matching (fail closed on bad input).

export const REQUIRED_CHECKS_KEY = 'merge_ready.required_checks';
export const TARGET_REQUIRED_CHECKS_KEY = 'merge_ready.target_required_checks';
export const IGNORED_CHECKS_KEY = 'merge_ready.ignored_checks';
export const TARGET_HEALTH_POLICY_KEY = 'merge_ready.target_health_policy';
export const IGNORED_PATHS_KEY = 'merge_ready.ignored_paths';
export const CANCELLED_CLEARS_KEY = 'merge_ready.cancelled_clears_on_later_skip';

export type TargetHealthPolicy = 'strict' | 'red_only';

const readMergeReadyField = (config: Record<string, unknown>, field: string): unknown => {
  const merge = config.merge_ready;
  if (merge === null || merge === undefined) return undefined;
  if (typeof merge !== 'object' || Array.isArray(merge)) {
    throw new Error('config merge_ready must be an object');
  }
  return (merge as Record<string, unknown>)[field];
};

/**
 * True when a check name matches one of the campaign's `merge_ready.ignored_checks` patterns
 * (case-insensitive regular expressions). Nothing is ignored by default: which checks are noise is
 * the consumer repo's own policy (e.g. `["^Vercel"]` for preview deploys expected to fail).
 */
export function isIgnoredCheck(name: string, patterns: readonly string[] = []): boolean {
  return patterns.some((p) => new RegExp(p, 'i').test(name));
}

/** Reads a list of exact check names; absent is an empty list, a wrong type throws (fail closed). */
const checkNamesFromConfig = (config: Record<string, unknown>, field: string, key: string): string[] => {
  const value = readMergeReadyField(config, field);
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((n) => typeof n !== 'string' || n === '')) {
    throw new Error(`config ${key} must be an array of non-empty check names`);
  }
  return value as string[];
};

/** Reads `merge_ready.required_checks`, the checks a pull request head must have passed. */
export const requiredChecksFromConfig = (config: Record<string, unknown>): string[] =>
  checkNamesFromConfig(config, 'required_checks', REQUIRED_CHECKS_KEY);

/**
 * The checks the tip of the target branch must have passed: `merge_ready.target_required_checks`, or
 * `required_checks` while that is absent or empty. `targetOnly` says which. The shared list also holds
 * checks that run on a pull request alone, so there a name the tip lacks says nothing; in the target's
 * own list it is a check that did not run.
 */
export const targetRequiredChecksFromConfig = (config: Record<string, unknown>): { names: string[]; targetOnly: boolean } => {
  const names = checkNamesFromConfig(config, 'target_required_checks', TARGET_REQUIRED_CHECKS_KEY);
  return names.length > 0 ? { names, targetOnly: true } : { names: requiredChecksFromConfig(config), targetOnly: false };
};

/**
 * Reads `merge_ready.cancelled_clears_on_later_skip`, the exact job names a later skip may clear
 * (`withoutCancelledDuplicates`), less every name of the two required lists: readiness is not given
 * them, so a required name is removed here. A wrong type throws (fail closed).
 */
export const cancelledClearsOnLaterSkipFromConfig = (config: Record<string, unknown>): string[] => {
  const names = checkNamesFromConfig(config, 'cancelled_clears_on_later_skip', CANCELLED_CLEARS_KEY);
  if (names.length === 0) return [];
  const required = [...requiredChecksFromConfig(config), ...targetRequiredChecksFromConfig(config).names];
  return names.filter((n) => !required.includes(n));
};

/** Reads `merge_ready.ignored_checks`; absent is an empty list, a wrong type or an invalid pattern throws (fail closed). */
export const ignoredChecksFromConfig = (config: Record<string, unknown>): string[] => {
  const value = readMergeReadyField(config, 'ignored_checks');
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p === '')) {
    throw new Error(`config ${IGNORED_CHECKS_KEY} must be an array of non-empty regular expressions`);
  }
  for (const p of value as string[]) {
    try {
      new RegExp(p, 'i');
    } catch {
      throw new Error(`config ${IGNORED_CHECKS_KEY}: invalid regular expression ${JSON.stringify(p)}`);
    }
  }
  return value as string[];
};

/** Reads `merge_ready.target_health_policy`; defaults to `'strict'`, throws on any other value (fail closed). */
export const targetHealthPolicyFromConfig = (config: Record<string, unknown>): TargetHealthPolicy => {
  const value = readMergeReadyField(config, 'target_health_policy');
  if (value === undefined) return 'strict';
  if (value !== 'strict' && value !== 'red_only') {
    throw new Error(`config ${TARGET_HEALTH_POLICY_KEY} must be "strict" or "red_only"`);
  }
  return value;
};

/** Reads `merge_ready.ignored_paths`; absent is an empty list, a wrong type or empty glob throws (fail closed). */
export const ignoredPathsFromConfig = (config: Record<string, unknown>): string[] => {
  const value = readMergeReadyField(config, 'ignored_paths');
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((p) => typeof p !== 'string' || p.trim() === '')) {
    throw new Error(`config ${IGNORED_PATHS_KEY} must be an array of non-empty path globs`);
  }
  return (value as string[]).map((p) => p.trim());
};
