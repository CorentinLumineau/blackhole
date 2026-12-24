import { isObject } from './worker-json/predicates.ts';

// `profile` and `boundary` of a campaign config (`profiles.md`, `schemas/config-profile.json`): typed readers.
// What a profile sets is in `profile-defaults.ts`, what a boundary refuses in `boundary.ts`.

export const PROFILES = ['perso', 'pro', 'hybride', 'custom'] as const;
export type Profile = (typeof PROFILES)[number];

/** Whose data a campaign holds. */
export const DOMAINS = ['perso', 'pro'] as const;
export type Domain = (typeof DOMAINS)[number];

/** The allowlists of a boundary. A null list was not declared and restricts nothing. */
export const BOUNDARY_LISTS = ['forge_hosts', 'forge_accounts', 'ai_accounts'] as const;
export type Boundary = { domain: Domain | null } & Record<(typeof BOUNDARY_LISTS)[number], string[] | null>;

const show = (value: unknown): string => JSON.stringify(value) ?? String(value);
const quoted = (values: readonly string[]): string => values.map((v) => `"${v}"`).join(', ');

const oneOf = <T extends string>(value: unknown, values: readonly T[], key: string): T => {
  const known = values.find((v) => v === value);
  if (known === undefined) throw new Error(`${key}: expected one of ${quoted(values)}, got ${show(value)}`);
  return known;
};

/** The declared profile, null without one. An unknown name throws. */
export const readProfile = (config: Record<string, unknown>): Profile | null => (config.profile === undefined ? null : oneOf(config.profile, PROFILES, 'profile'));

const ENTRY = {
  forge_hosts: { pattern: /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:\d+)?$/, want: 'a host name such as "forge.example"' },
  forge_accounts: { pattern: /^\S+$/, want: 'a forge login' },
  ai_accounts: { pattern: /^[A-Za-z0-9._-]{1,64}$/, want: 'a BLACKHOLE_ACCOUNT label ([A-Za-z0-9._-], 64 characters at most)' },
} as const;

const readList = (value: unknown, name: (typeof BOUNDARY_LISTS)[number]): string[] | null => {
  if (value === undefined) return null;
  const key = `boundary.${name}`;
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${key}: expected a non-empty array, got ${show(value)}`);
  const { pattern, want } = ENTRY[name];
  const bad = value.findIndex((v) => typeof v !== 'string' || !pattern.test(v));
  if (bad !== -1) throw new Error(`${key}[${bad}]: expected ${want}, got ${show(value[bad])}`);
  return [...value] as string[];
};

/**
 * The campaign's boundary, null when neither the profile nor a `boundary` block gives one. The domain of `perso` and
 * `pro` is the profile's own; `hybride` names no domain, so it must declare one and every list. Any gap, wrong type,
 * unknown key or contradiction throws with the key path.
 */
export function readBoundary(config: Record<string, unknown>): Boundary | null {
  const profile = readProfile(config);
  const block = config.boundary;
  if (block !== undefined && !isObject(block)) throw new Error(`boundary: expected an object, got ${show(block)}`);
  const own: Domain | null = profile === 'perso' || profile === 'pro' ? profile : null;
  if (block === undefined && profile !== 'hybride') return own && { domain: own, forge_hosts: null, forge_accounts: null, ai_accounts: null };

  const raw = block ?? {};
  const extra = Object.keys(raw).find((k) => k !== 'domain' && !(BOUNDARY_LISTS as readonly string[]).includes(k));
  if (extra !== undefined) throw new Error(`boundary.${extra}: unknown key`);
  if (profile === 'hybride') {
    const missing = ['domain', ...BOUNDARY_LISTS].filter((k) => raw[k] === undefined);
    if (missing.length) throw new Error(`boundary.${missing[0]}: required by profile "hybride" (missing: ${missing.join(', ')})`);
  }
  const domain = raw.domain === undefined ? own : oneOf(raw.domain, DOMAINS, 'boundary.domain');
  if (own && domain !== own) throw new Error(`boundary.domain: "${domain}" contradicts profile "${own}"`);
  return {
    domain,
    forge_hosts: readList(raw.forge_hosts, 'forge_hosts'),
    forge_accounts: readList(raw.forge_accounts, 'forge_accounts'),
    ai_accounts: readList(raw.ai_accounts, 'ai_accounts'),
  };
}
