// `release` config model (config-template.md): `release.version_bump` (who bumps a repo's version)
// and `release.hold_paths` (extra repo-relative paths/globs held as `release-tag` in merge-risk).
// The one resolver for every surface that reads either key.

export type VersionBumpModel = 'per-pr' | 'at-cut';

export const DEFAULT_VERSION_BUMP: VersionBumpModel = 'at-cut';

const KEY = 'release.version_bump';
const HOLD_PATHS_KEY = 'release.hold_paths';

const describe = (value: unknown): string => JSON.stringify(value) ?? String(value);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const readReleaseBlock = (config: unknown): Record<string, unknown> | null => {
  if (!isObject(config)) throw new Error(`config: expected an object, got ${describe(config)}`);
  const release = config.release;
  if (release === undefined || release === null) return null;
  if (!isObject(release)) throw new Error(`release: expected an object, got ${describe(release)}`);
  return release;
};

/** Normalizes backslashes to POSIX `/` and strips any leading `./` segments. */
export const normalizeHoldPath = (p: string): string => p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

const hasInvalidGlobSyntax = (pattern: string): boolean => {
  if (pattern.includes('\0')) return true;
  let inBracket = false;
  let bracketEmpty = false;
  let braceDepth = 0;
  let braceEmpty = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (inBracket) {
      if (ch === ']') {
        if (bracketEmpty) return true;
        inBracket = false;
      } else {
        bracketEmpty = false;
      }
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      bracketEmpty = true;
    } else if (ch === ']') {
      return true;
    } else if (ch === '{') {
      braceDepth++;
      braceEmpty = true;
    } else if (ch === '}') {
      if (braceDepth === 0 || braceEmpty) return true;
      braceDepth--;
    } else {
      braceEmpty = false;
    }
  }
  return inBracket || braceDepth !== 0;
};

/**
 * Reads the declared model from a parsed `.blackhole/config.json`. An absent `release` block or
 * key resolves to `at-cut` with `declared: false`; a wrong type or unknown value throws an `Error`
 * that starts with the full key path.
 */
export function readVersionBump(config: unknown): { model: VersionBumpModel; declared: boolean } {
  const release = readReleaseBlock(config);
  if (release === null) return { model: DEFAULT_VERSION_BUMP, declared: false };
  const value = release.version_bump;
  if (value === undefined) return { model: DEFAULT_VERSION_BUMP, declared: false };
  if (value !== 'per-pr' && value !== 'at-cut') throw new Error(`${KEY}: expected "per-pr" or "at-cut", got ${describe(value)}`);
  return { model: value, declared: true };
}

/**
 * Reads `release.hold_paths` from a parsed `.blackhole/config.json`. An absent `release` block or
 * `hold_paths` key resolves to `[]`; a non-array, non-string/empty entry, or invalid glob pattern
 * throws an `Error` prefixed with `release.hold_paths:`.
 */
export function readReleaseHoldPaths(config: unknown): string[] {
  const release = readReleaseBlock(config);
  if (release === null) return [];
  const value = release.hold_paths;
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${HOLD_PATHS_KEY}: expected an array of non-empty strings, got ${describe(value)}`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new Error(`${HOLD_PATHS_KEY}: expected non-empty string entries, got ${describe(entry)}`);
    }
    const normalized = normalizeHoldPath(entry);
    if (normalized.trim() === '') {
      throw new Error(`${HOLD_PATHS_KEY}: expected non-empty path after normalization, got ${describe(entry)}`);
    }
    if (hasInvalidGlobSyntax(normalized)) {
      throw new Error(`${HOLD_PATHS_KEY}: invalid glob pattern ${describe(entry)}`);
    }
    new Bun.Glob(normalized);
    out.push(normalized);
  }
  return out;
}
