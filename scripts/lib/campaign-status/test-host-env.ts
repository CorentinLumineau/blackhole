/**
 * Shared test-only helpers for isolating ambient host, usage-probe, peer-detection,
 * and plugin-cache environment markers in campaign-status tests.
 */

export const HOST_ENV_PATTERN = /^(?:ANTIGRAVITY|AGY|CLAUDECODE|CLAUDE|CURSOR|GROKBOT|UNHARNESSED)(?:_|$)/;

export type SavedHostEnv = Map<string, string | undefined>;

export type HermeticEnvOptions = {
  ceilingDir?: string;
  overrides?: Record<string, string>;
  source?: Record<string, string | undefined>;
};

/**
 * Deletes every env key matching `HOST_ENV_PATTERN` from `target` and returns their prior values
 * so `restoreHostEnv` can restore exact pre-test state.
 */
export function stripHostEnv(target: Record<string, string | undefined>): SavedHostEnv {
  const saved: SavedHostEnv = new Map();
  for (const key of Object.keys(target)) {
    if (HOST_ENV_PATTERN.test(key)) {
      saved.set(key, target[key]);
      delete target[key];
    }
  }
  return saved;
}

/**
 * Restores host env keys in `target` to `saved`, removing any `HOST_ENV_PATTERN` keys added
 * after `stripHostEnv` ran.
 */
export function restoreHostEnv(
  target: Record<string, string | undefined>,
  saved: Iterable<[string, string | undefined]>,
): void {
  for (const key of Object.keys(target)) {
    if (HOST_ENV_PATTERN.test(key)) delete target[key];
  }
  for (const [key, value] of saved) {
    if (value === undefined) delete target[key];
    else target[key] = value;
  }
}

/**
 * Builds a subprocess env object with all `HOST_ENV_PATTERN` keys stripped, optionally setting
 * `GIT_CEILING_DIRECTORIES` (e.g. to stop peer detection from walking into the checkout) and
 * merging `overrides`.
 */
export function hermeticEnv(options: HermeticEnvOptions = {}): Record<string, string> {
  const { ceilingDir, overrides = {}, source = process.env } = options;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined) env[k] = v;
  }
  stripHostEnv(env);
  if (ceilingDir !== undefined) env.GIT_CEILING_DIRECTORIES = ceilingDir;
  return { ...env, ...overrides };
}
