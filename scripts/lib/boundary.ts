import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { detectForgeFromOrigin, readOriginUrl, repoPathFromOrigin } from './forge-detection.ts';
import { readJsonFile } from './fs.ts';
import { BOUNDARY_LISTS, readBoundary, type Boundary } from './profile.ts';
import { accountKey } from './worker-slots.ts';

// The data boundary of a campaign (`profiles.md` § Boundary): which forge hosts, forge logins and AI accounts may
// touch its data, and which campaigns one command may cover. Everything here fails closed: what cannot be read is
// not on the list. A message names the campaign's own values and domain names only, never another campaign's.

type Config = Record<string, unknown>;

/** The parsed config of a campaign directory, empty without a file. */
export const campaignConfig = (campaignDir: string): Config => {
  const file = path.join(campaignDir, 'config.json');
  return fs.existsSync(file) ? (readJsonFile(file, file) as Config) : {};
};

const FORGE_HOST_ENV: Readonly<Record<string, readonly string[]>> = {
  github: ['GH_HOST'],
  gitea: ['GITEA_CLI_HOST', 'GITEA_INSTANCE_URL'],
  gitlab: ['GITLAB_HOST'],
};

const bareHost = (value: string): string => value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0].toLowerCase();

/** Every host a forge call of this campaign may reach: the one `repo` names, else the origin's, and any the environment points the forge CLI at. */
export function forgeHosts(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env): string[] {
  const origin = readOriginUrl(path.dirname(path.resolve(campaignDir)));
  const forge = typeof config.forge === 'string' ? config.forge : ((origin && detectForgeFromOrigin(origin)) || 'github');
  // Only Gitea takes `host/owner/name`; a GitLab path of that length is a nested group.
  const named = forge === 'gitea' && typeof config.repo === 'string' ? config.repo.split('/').slice(0, -2).join('/') : '';
  const from = named || repoPathFromOrigin(origin)?.host;
  const redirected = (FORGE_HOST_ENV[forge] ?? []).flatMap((name) => env[name] || []);
  return [...new Set([...(from ? [from] : []), ...redirected].map(bareHost))];
}

/** An entry without a port allows every port of its host. */
const hostAllowed = (host: string, allowed: readonly string[]): boolean => allowed.some((a) => [host, host.replace(/:\d+$/, '')].includes(a.toLowerCase()));

/** Why this campaign's forge host is outside its boundary; null when it is inside or no hosts are declared. */
export function hostIssue(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env): string | null {
  const allowed = readBoundary(config)?.forge_hosts;
  if (!allowed) return null;
  const hosts = forgeHosts(campaignDir, config, env);
  if (!hosts.length) return 'boundary.forge_hosts: the forge host cannot be read from the origin or `repo`';
  const outside = hosts.find((h) => !hostAllowed(h, allowed));
  return outside === undefined ? null : `boundary.forge_hosts: "${outside}" is not an allowed forge host`;
}

/** Whether a campaign may call `host` for something other than its own repository. */
export function reachesHost(config: Config, host: string): boolean {
  const allowed = readBoundary(config)?.forge_hosts;
  return !allowed || hostAllowed(host.toLowerCase(), allowed);
}

/** Why a login may not write to this campaign's forge; `login` is null when it could not be read. */
export function loginIssue(boundary: Boundary | null, login: string | null): string | null {
  const allowed = boundary?.forge_accounts;
  if (!allowed) return null;
  if (!login) return 'boundary.forge_accounts: the forge login cannot be read';
  return allowed.some((a) => a.toLowerCase() === login.toLowerCase()) ? null : `boundary.forge_accounts: "${login}" is not an allowed forge login`;
}

/** Only the owner's own label identifies an AI account: the fallback of `accountKey` is a hash of a local path, which differs per machine. */
export function aiAccountIssue(boundary: Boundary | null, env: NodeJS.ProcessEnv = process.env): string | null {
  const allowed = boundary?.ai_accounts;
  if (!allowed) return null;
  if (!env.BLACKHOLE_ACCOUNT) return 'boundary.ai_accounts: BLACKHOLE_ACCOUNT is not set, so the AI account of this session is unknown';
  const label = accountKey(env);
  return allowed.includes(label) ? null : `boundary.ai_accounts: "${label}" is not an allowed AI account`;
}

/** The boundary problems that can be told without a forge call. An unreadable boundary throws with its key path. */
export const offlineIssues = (campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env): string[] =>
  [hostIssue(campaignDir, config, env), aiAccountIssue(readBoundary(config), env)].filter((i) => i !== null);

/** Why one command may not cover these campaigns: their domains differ, or only some declare one. Null when none does. */
export function mixIssue(configs: readonly Config[]): string | null {
  const domains = new Set(configs.map((c) => readBoundary(c)?.domain ?? 'undeclared'));
  return domains.size > 1 ? `boundary.domain: one command cannot cover campaigns of different domains (${[...domains].sort().join(', ')}); run it once per domain` : null;
}

/** `mixIssue` and `offlineIssues` of every campaign a command covers; throws the first. Call it before the command reads or writes anything else. */
export function assertBoundary(campaignDirs: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const configs = campaignDirs.map(campaignConfig);
  const issue = mixIssue(configs) ?? campaignDirs.flatMap((dir, i) => offlineIssues(dir, configs[i], env))[0];
  if (issue) throw new Error(issue);
}

const real = (p: string): string => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
const contains = (a: string, b: string): boolean => a === b || b.startsWith(a.endsWith(path.sep) ? a : `${a}${path.sep}`);
const overlap = (a: string, b: string): boolean => contains(a, b) || contains(b, a);
const shared = (a: readonly string[] | null, b: readonly string[] | null): string[] => (a ?? []).filter((x) => (b ?? []).some((y) => y.toLowerCase() === x.toLowerCase()));

/**
 * What the perso and pro campaigns of one machine share although their data must stay apart: checkout, worktree
 * directory, repository, AI account, or a forge login on the same host. A list a side does not declare is reported,
 * since separation then cannot be shown.
 */
export function separationIssues(campaignDirs: readonly string[]): string[] {
  const sides = campaignDirs.map((dir) => {
    const config = campaignConfig(dir);
    const checkout = path.dirname(real(dir));
    return {
      checkout,
      origin: readOriginUrl(checkout),
      scratchpad: typeof config.scratchpad_dir === 'string' ? real(path.resolve(checkout, config.scratchpad_dir)) : null,
      boundary: readBoundary(config),
    };
  });
  const issues: string[] = [];
  sides.forEach((a, i) => sides.slice(i + 1).forEach((b) => {
    const [x, y] = [a.boundary, b.boundary];
    if (!x?.domain || !y?.domain) {
      issues.push('a campaign declares no domain, so nothing separates it from the others');
      return;
    }
    if (x.domain === y.domain) return;
    if (overlap(a.checkout, b.checkout)) issues.push('a perso and a pro campaign share a checkout, or one contains the other');
    if (a.origin !== null && a.origin === b.origin) issues.push('a perso and a pro campaign share one repository');
    if (a.scratchpad && b.scratchpad && overlap(a.scratchpad, b.scratchpad)) issues.push('a perso and a pro campaign share a scratchpad_dir, or one contains the other');
    for (const list of BOUNDARY_LISTS) if (!x[list] || !y[list]) issues.push(`boundary.${list}: not declared by both a perso and a pro campaign, so separation cannot be shown`);
    if (shared(x.ai_accounts, y.ai_accounts).length) issues.push('boundary.ai_accounts: an AI account is allowed in both domains');
    if (shared(x.forge_hosts, y.forge_hosts).length && shared(x.forge_accounts, y.forge_accounts).length) issues.push('boundary.forge_accounts: a forge login on the same host is allowed in both domains');
  }));
  return [...new Set(issues)];
}

/** The repository name a campaign may leave in a file every campaign of the machine reads: a hash once it has a boundary. */
export const sharedRepoName = (config: Config, repo: string): string =>
  readBoundary(config) ? `private-${crypto.createHash('sha256').update(repo).digest('hex').slice(0, 12)}` : repo;
