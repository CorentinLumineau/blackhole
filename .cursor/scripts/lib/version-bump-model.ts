// `release` config model (config-template.md): `release.version_bump` (who bumps a repo's version),
// `release.hold_paths` (extra repo-relative paths/globs held as `release-tag` in merge-risk),
// `release.pr_trailers` (trailer names every PR body carries) and `release.doc` (the repo's own
// release document). `readReleaseContract` is the one resolver for every surface that reads them.
// `discoverTrailers` and `proposeVersionBump` are the pure read side over commit messages.

import { isSetByProfile } from './profile-defaults.ts';
import { classifyBatch, type MergedPr } from './release-cadence.ts';

export type VersionBumpModel = 'per-pr' | 'at-cut';

export const DEFAULT_VERSION_BUMP: VersionBumpModel = 'at-cut';

const KEY = 'release.version_bump';
const HOLD_PATHS_KEY = 'release.hold_paths';
const TRAILERS_KEY = 'release.pr_trailers';
const DOC_KEY = 'release.doc';

/** A PR-body trailer name: a capital letter, then letters, digits or hyphens, 40 characters at most. */
export const TRAILER_NAME = /^[A-Z][A-Za-z0-9-]{0,39}$/;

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

export type ReleaseContract = {
  declared: boolean;
  versionBump: { model: VersionBumpModel; declared: boolean };
  holdPaths: string[];
  prTrailers: string[];
  doc: string | null;
};

const readPrTrailers = (release: Record<string, unknown> | null): string[] => {
  const value = release?.pr_trailers;
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${TRAILERS_KEY}: expected an array of trailer names, got ${describe(value)}`);
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !TRAILER_NAME.test(entry)) {
      throw new Error(`${TRAILERS_KEY}: expected names matching ${TRAILER_NAME}, got ${describe(entry)}`);
    }
    if (seen.has(entry)) throw new Error(`${TRAILERS_KEY}: duplicate trailer ${describe(entry)}`);
    seen.add(entry);
  }
  return [...seen];
};

const readReleaseDoc = (release: Record<string, unknown> | null): string | null => {
  const value = release?.doc;
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${DOC_KEY}: expected a non-empty path, got ${describe(value)}`);
  const normalized = normalizeHoldPath(value);
  if (normalized === '' || normalized === '.' || normalized.endsWith('/') || /[\0\s]/.test(normalized) || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error(`${DOC_KEY}: expected a repo-relative file path without spaces, "..", or a trailing "/", got ${describe(value)}`);
  }
  return normalized;
};

/**
 * Reads the whole release contract from a parsed `.blackhole/config.json`. `declared` is true when
 * the `release` block holds any of the four keys (one a profile wrote does not count, so the owner is still asked); an invalid key throws an `Error` that starts with
 * its full key path.
 */
export function readReleaseContract(config: unknown): ReleaseContract {
  const versionBump = readVersionBump(config);
  const holdPaths = readReleaseHoldPaths(config);
  const release = readReleaseBlock(config);
  const prTrailers = readPrTrailers(release);
  const doc = readReleaseDoc(release);
  const declared = release !== null && ['version_bump', 'hold_paths', 'pr_trailers', 'doc'].some((k) => release[k] !== undefined && !isSetByProfile(config as Record<string, unknown>, `release.${k}`));
  return { declared, versionBump, holdPaths, prTrailers, doc };
}

const TRAILER_LINE = /^([^\s:][^:]*):\s+\S/;

/** Splits a commit message into its subject (first line) and body (the rest, trimmed). */
const splitMessage = (message: string): { subject: string; body: string } => {
  const newline = message.indexOf('\n');
  if (newline === -1) return { subject: message.trim(), body: '' };
  return { subject: message.slice(0, newline).trim(), body: message.slice(newline + 1).trim() };
};

const trailerKeys = (message: string): Set<string> => {
  const paragraphs = message.trim().split(/\n\s*\n/);
  const keys = new Set<string>();
  if (paragraphs.length < 2) return keys;
  for (const line of paragraphs[paragraphs.length - 1].split('\n')) {
    const key = TRAILER_LINE.exec(line)?.[1];
    if (key !== undefined && TRAILER_NAME.test(key)) keys.add(key);
  }
  return keys;
};

/**
 * Trailers found in commit messages: a `Key: value` line of a message's final paragraph (the
 * subject paragraph never counts) whose key matches `TRAILER_NAME`. A key counts once per message;
 * the result is sorted by count descending, then key ascending.
 */
export function discoverTrailers(messages: string[]): { key: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const message of messages) {
    for (const key of trailerKeys(message)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** The version bump `proposeVersionBump` recommends, with a one-line reason. */
export type VersionBumpProposal = { bump: 'major' | 'minor' | 'patch' | 'none'; reason: string };

/**
 * Proposes the version bump the given commit messages call for. `at-cut` repos bump at the cut,
 * not per PR, so they and an empty list propose `none`; otherwise the batch classification of
 * `classifyBatch` applies (a breaking marker is `major`, `feat` is `minor`, anything else `patch`).
 */
export function proposeVersionBump(input: { messages: string[]; model: VersionBumpModel }): VersionBumpProposal {
  if (input.model === 'at-cut') return { bump: 'none', reason: 'release.version_bump is at-cut: the cut bumps, not PRs' };
  if (input.messages.length === 0) return { bump: 'none', reason: 'no commits to classify' };
  const prs: MergedPr[] = input.messages.map((message, index) => ({ number: index, mergedAt: '', title: splitMessage(message).subject, body: splitMessage(message).body }));
  const { bump } = classifyBatch(prs, '0.0.0');
  const trigger = prs.find((pr) => classifyBatch([pr], '0.0.0').bump === bump);
  return { bump, reason: trigger && bump !== 'patch' ? `${bump} from: ${trigger.title}` : `patch: no feat or breaking commit in ${prs.length} messages` };
}
