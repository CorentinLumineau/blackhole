import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'util';
import { validateConfigJson } from '../doctor.ts';
import { deletePath, getPath, setPath } from './dotted-path.ts';
import { writeJsonAtomic } from './fs.ts';
import { applyProfile } from './profile-defaults.ts';
import { isObject } from './worker-json/predicates.ts';
import { findRetiredConfigKeys, loadRetiredRegistry, type RetiredRegistry } from './retired-config-registry.ts';

/** Keys the migration never reads, writes or defaults: `merge_mode` has no default (R-002) and the rest identify the target. */
export const PROTECTED_TOP_KEYS = ['repo', 'target_branch', 'forge', 'merge_mode'] as const;

const LINE = 'config migrated:';

/** The migrated config (a copy; the input is never mutated) and one `config migrated: …` line per change. */
export type MigrationResult = { config: Record<string, unknown>; lines: string[] };

const isProtected = (dotted: string): boolean => (PROTECTED_TOP_KEYS as readonly string[]).includes(dotted.split('.')[0]);

const assertNoProtectedKeys = (registry: RetiredRegistry): void => {
  const named = [...registry.keys, ...Object.keys(registry.successors ?? {}), ...Object.values(registry.successors ?? {}), ...Object.keys(registry.added ?? {})];
  const hit = named.find(isProtected);
  if (hit) throw new Error(`retired-config-keys registry names ${hit}: ${PROTECTED_TOP_KEYS.join(', ')} are never migrated`);
};

/**
 * Pure migration of one parsed `config.json`: removes registry-listed retired keys, moves a retired
 * owner value to its registered successor, records any other non-default removed value in the report
 * line, adds registered settings that are absent, then applies the declared profile (`applyProfile`). One report line per change; no change, no line.
 * An owner-set value is never dropped without its value in a line, and an existing value is never overwritten.
 */
export function migrateConfig(config: Record<string, unknown>, registry: RetiredRegistry): MigrationResult {
  assertNoProtectedKeys(registry);
  const out = structuredClone(config);
  const lines: string[] = [];

  for (const key of findRetiredConfigKeys(out, registry.keys)) {
    const value = getPath(out, key);
    if (value === undefined) continue;
    const was = JSON.stringify(value);
    const successor = registry.successors?.[key];
    if (successor === undefined) {
      const fixed = registry.defaults !== undefined && Object.hasOwn(registry.defaults, key) && isDeepStrictEqual(value, registry.defaults[key]);
      const emptyBlock = isObject(value) && Object.keys(value).length === 0;
      lines.push(`${LINE} removed ${key}${fixed || emptyBlock ? '' : ` (was ${was})`}`);
    } else if (getPath(out, successor) !== undefined) {
      lines.push(`${LINE} removed ${key} (was ${was}; kept ${successor})`);
    } else if (setPath(out, successor, value)) {
      lines.push(`${LINE} moved ${key} -> ${successor}`);
    } else {
      lines.push(`${LINE} removed ${key} (was ${was}; ${successor} is blocked by a non-object value)`);
    }
    deletePath(out, key);
  }

  for (const [key, value] of Object.entries(registry.added ?? {})) {
    if (getPath(out, key) === undefined && setPath(out, key, structuredClone(value))) lines.push(`${LINE} added ${key}=${JSON.stringify(value)}`);
  }
  lines.push(...applyProfile(out).map((line) => `${LINE} ${line}`));
  return { config: out, lines };
}

/** Inputs of `migrateConfigFile`: the campaign directory, plus test seams for the registry and the snapshot clock. */
export type MigrateFileOptions = {
  campaignDir: string;
  registry?: RetiredRegistry;
  now?: Date;
  /** Report the changes without writing the config or a snapshot. */
  dryRun?: boolean;
};

/** `migrated` with its report lines and the snapshot path (null on a dry run), or `up-to-date` with neither. */
export type MigrateFileResult = { status: 'migrated' | 'up-to-date'; lines: string[]; snapshot: string | null };

const utcStamp = (d: Date): string => d.toISOString().replace(/\.\d+Z$/, '').replace(/[-:]/g, '').replace('T', '-');

/**
 * Migrates `<campaignDir>/config.json` in place: the original is archived to
 * `<campaignDir>/archive/config-<UTC yyyymmdd-hhmmss>.json`, then the result is written atomically
 * with a read-back check. Throws, writing nothing, when the file is unreadable, not JSON, or fails
 * `validateConfigJson`; an unchanged config is left byte-identical with no snapshot.
 */
export function migrateConfigFile({ campaignDir, registry = loadRetiredRegistry(), now = new Date(), dryRun = false }: MigrateFileOptions): MigrateFileResult {
  const configPath = path.join(campaignDir, 'config.json');
  let text: string;
  try {
    text = fs.readFileSync(configPath, 'utf-8');
  } catch (error) {
    throw new Error(`${configPath}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${configPath}: invalid JSON`);
  }
  if (!isObject(parsed)) throw new Error(`${configPath}: not a JSON object`);
  const valid = validateConfigJson(text);
  if (!valid.ok) throw new Error(`${configPath}: ${valid.detail}`);

  const { config, lines } = migrateConfig(parsed, registry);
  if (lines.length === 0) return { status: 'up-to-date', lines, snapshot: null };
  if (dryRun) return { status: 'migrated', lines, snapshot: null };

  const snapshot = path.join(campaignDir, 'archive', `config-${utcStamp(now)}.json`);
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  fs.writeFileSync(snapshot, text, 'utf-8');
  writeJsonAtomic(configPath, config, { verifyReadBack: true, cleanupTmpOnError: true });
  return { status: 'migrated', lines, snapshot };
}
