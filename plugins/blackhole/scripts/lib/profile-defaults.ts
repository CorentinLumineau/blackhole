import { isDeepStrictEqual } from 'util';
import { deletePath, getPath, setPath } from './dotted-path.ts';
import { readBoundary, readProfile, type Domain, type Profile } from './profile.ts';
import { isObject } from './worker-json/predicates.ts';

// What each profile sets (`profiles.md`). `config-migrate.ts` writes these values into `config.json` at a run start,
// because playbooks and scripts read that file directly: a default that lived only here would reach neither.
// A key that decides a gate may only take a value at least as strict as the one that applies without a profile.

type Defaults = Readonly<Record<string, unknown>>;

const PERSO: Defaults = {
  parallel_max: 4,
  'wave_scheduling.max_open_agent_prs': 6,
  'orchestrator_session.granularity': 'batch',
  'autonomy.design_autonomy': true,
  'autonomy.plan_critic': true,
};

const PRO: Defaults = {
  parallel_max: 2,
  'wave_scheduling.max_open_agent_prs': 3,
  'orchestrator_session.granularity': 'single',
  'autonomy.design_autonomy': false,
  'autonomy.plan_critic': true,
  'decisions.resolve': 'ask-user',
  'release.version_bump': 'at-cut',
};

const OF_DOMAIN: Record<Domain, Defaults> = { perso: PERSO, pro: PRO };

/** `hybride` is its domain's profile on a machine both domains share, so each campaign runs fewer workers. */
const HYBRIDE_PARALLEL_MAX = 2;

/** The defaults of a profile by dotted key; none for `custom`. */
export function profileDefaults(profile: Profile | null, domain: Domain | null): Defaults {
  switch (profile) {
    case null:
    case 'custom':
      return {};
    case 'perso':
    case 'pro':
      return OF_DOMAIN[profile];
    case 'hybride':
      if (domain === null) throw new Error('boundary.domain: required by profile "hybride"');
      return { ...OF_DOMAIN[domain], parallel_max: HYBRIDE_PARALLEL_MAX };
    default: {
      const _exhaustive: never = profile;
      throw new Error(`profile: ${_exhaustive}`);
    }
  }
}

/** One value a profile wrote. A key whose value no longer equals it belongs to the owner. */
export type AppliedDefault = { key: string; value: unknown };

const RECORD = 'profile_applied';

const readApplied = (config: Record<string, unknown>): AppliedDefault[] => {
  const raw = config[RECORD];
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((e) => !isObject(e) || typeof e.key !== 'string' || !('value' in e))) throw new Error(`${RECORD}: expected an array of {key, value}; remove it to make every value the owner's`);
  return raw as AppliedDefault[];
};

/** A null block reads as an absent one everywhere, so a default may replace it. */
const dropNullParent = (config: Record<string, unknown>, key: string): void => {
  const parent = key.split('.')[0];
  if (parent !== key && config[parent] === null) delete config[parent];
};

/**
 * Applies the declared profile to `config` in place and returns one line per change, none when nothing changed. A value the owner
 * set is never touched. Values an earlier profile wrote are replaced by the current one's, or removed when it has none.
 */
export function applyProfile(config: Record<string, unknown>): string[] {
  const profile = readProfile(config);
  const defaults = profileDefaults(profile, readBoundary(config)?.domain ?? null);
  const before = readApplied(config);
  const managed = before.filter(({ key, value }) => isDeepStrictEqual(getPath(config, key), value));
  const was = new Map(managed.map(({ key, value }) => [key, value]));
  const label = profile === null ? 'no profile' : `profile ${profile}`;
  const lines: string[] = [];
  const applied: AppliedDefault[] = [];

  for (const { key, value } of managed) {
    if (Object.hasOwn(defaults, key)) continue;
    deletePath(config, key);
    lines.push(`${label}: removed ${key} (the former profile set ${JSON.stringify(value)})`);
  }
  for (const [key, value] of Object.entries(defaults)) {
    if (!was.has(key) && getPath(config, key) !== undefined) continue;
    if (!was.has(key) || !isDeepStrictEqual(was.get(key), value)) {
      dropNullParent(config, key);
      if (!setPath(config, key, value)) throw new Error(`${key}: ${label} cannot set it, a parent key holds a value that is not an object`);
      lines.push(`${label}: set ${key}=${JSON.stringify(value)}${was.has(key) ? ` (the former profile set ${JSON.stringify(was.get(key))})` : ''}`);
    }
    applied.push({ key, value });
  }
  for (const { key } of before) {
    if (!was.has(key) && !applied.some((a) => a.key === key) && getPath(config, key) !== undefined) lines.push(`${label}: kept ${key}=${JSON.stringify(getPath(config, key))}, the owner changed it`);
  }
  if (applied.length) config[RECORD] = applied;
  else delete config[RECORD];
  if (!lines.length && !isDeepStrictEqual(before, applied)) lines.push(`${label}: updated ${RECORD}`);
  return lines;
}

export type ExplainedDefault = { key: string; profile_value: unknown; value: unknown; set_by: 'profile' | 'owner' | 'pending' };

/** Each key the declared profile sets: the value in force and who set it. `pending` waits for the next `config-migrate`. */
export function explainProfile(config: Record<string, unknown>): ExplainedDefault[] {
  const applied = new Map(readApplied(config).map(({ key, value }) => [key, value]));
  const defaults = profileDefaults(readProfile(config), readBoundary(config)?.domain ?? null);
  return Object.entries(defaults).map(([key, profile_value]) => {
    const value = getPath(config, key);
    const isOwners = value !== undefined && !(applied.has(key) && isDeepStrictEqual(applied.get(key), value));
    const isInForce = isDeepStrictEqual(value, profile_value);
    return { key, profile_value, value: value ?? null, set_by: isOwners ? 'owner' : isInForce ? 'profile' : 'pending' };
  });
}

/** One line for the doctor and the status page, such as `pro, 5 defaults applied, not applied yet: release.version_bump, kept from the config: parallel_max`. Names no host or account. */
export function formatProfile(config: Record<string, unknown>): string {
  const profile = readProfile(config);
  if (profile === null) return 'none, every key is the owner\'s';
  const domain = readBoundary(config)?.domain;
  const explained = explainProfile(config);
  const count = explained.filter((e) => e.set_by === 'profile').length;
  const named = (label: string, keys: ExplainedDefault[]): string => (keys.length ? `, ${label}: ${keys.map((e) => e.key).join(', ')}` : '');
  const pending = named('not applied yet', explained.filter((e) => e.set_by === 'pending'));
  const kept = named('kept from the config', explained.filter((e) => e.set_by === 'owner' && !isDeepStrictEqual(e.value, e.profile_value)));
  return `${profile}${profile === 'hybride' ? ` (${domain})` : ''}, ${count} default${count === 1 ? '' : 's'} applied${pending}${kept}`;
}

/** `config` with every value below `block` the owner's: a profile no longer replaces or removes them. For an answer the owner gave to a question about the block. */
export function claimForOwner(config: Record<string, unknown>, block: string): Record<string, unknown> {
  const { [RECORD]: _, ...rest } = config;
  const kept = readApplied(config).filter((a) => !a.key.startsWith(`${block}.`));
  return kept.length ? { ...rest, [RECORD]: kept } : rest;
}

/** Whether the value in force at `key` was written by a profile, so nobody has decided it for this repository. */
export const isSetByProfile = (config: Record<string, unknown>, key: string): boolean =>
  readApplied(config).some((a) => a.key === key && isDeepStrictEqual(a.value, getPath(config, key)));
