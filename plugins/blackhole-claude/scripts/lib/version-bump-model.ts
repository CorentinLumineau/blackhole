// `release.version_bump` (config-template.md): who bumps a repo's version. `per-pr` means every PR
// carries its own bump; `at-cut` means only the release cut writes one, so the plugin never
// authors a bump in a repo that declares nothing. The one resolver for every surface that reads it.

export type VersionBumpModel = 'per-pr' | 'at-cut';

export const DEFAULT_VERSION_BUMP: VersionBumpModel = 'at-cut';

const KEY = 'release.version_bump';

const describe = (value: unknown): string => JSON.stringify(value) ?? String(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the declared model from a parsed `.blackhole/config.json`. An absent `release` block or
 * key resolves to `at-cut` with `declared: false`; a wrong type or unknown value throws an `Error`
 * that starts with the full key path.
 */
export function readVersionBump(config: unknown): { model: VersionBumpModel; declared: boolean } {
  if (!isObject(config)) throw new Error(`config: expected an object, got ${describe(config)}`);
  const release = config.release;
  if (release === undefined || release === null) return { model: DEFAULT_VERSION_BUMP, declared: false };
  if (!isObject(release)) throw new Error(`release: expected an object, got ${describe(release)}`);
  const value = release.version_bump;
  if (value === undefined) return { model: DEFAULT_VERSION_BUMP, declared: false };
  if (value !== 'per-pr' && value !== 'at-cut') throw new Error(`${KEY}: expected "per-pr" or "at-cut", got ${describe(value)}`);
  return { model: value, declared: true };
}
