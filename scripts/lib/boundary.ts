import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { detectForgeFromOrigin, repoPathFromOrigin } from './forge-detection.ts';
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

/**
 * The campaign directory a command acts for: the one beside `queue`, else the checkout's, else that of its main worktree.
 * A copy of the queue has no config beside it, and a linked worktree has no `.blackhole/`.
 */
export function campaignDirOf(checkout: string, queue?: string): string {
  const beside = path.join(path.resolve(checkout), '.blackhole');
  const hasConfig = (dir: string): boolean => fs.existsSync(path.join(dir, 'config.json'));
  const near = [...(queue === undefined ? [] : [path.dirname(path.resolve(queue))]), beside].find(hasConfig);
  if (near) return near;
  const common = spawnSync('git', ['-C', checkout, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf-8' });
  const main = common.status === 0 ? path.join(path.dirname(common.stdout.trim()), '.blackhole') : beside;
  return hasConfig(main) ? main : beside;
}

/** The variables that point each forge CLI at a host. `guardForge` sets the first. */
const FORGE_HOST_ENV: Readonly<Record<string, readonly string[]>> = {
  github: ['GH_HOST'],
  gitea: ['GITEA_CLI_HOST', 'GITEA_INSTANCE_URL'],
  gitlab: ['GITLAB_HOST', 'GL_HOST', 'GITLAB_URI'],
};

const bareHost = (value: string): string => value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0].toLowerCase();
const withoutPort = (host: string): string => host.replace(/:\d+$/, '');

/** On Windows git reads `C:\dir` as a path, elsewhere `C:dir` names a host. */
const DRIVE_PATH = /^[a-z]:[\\/]/i;

/** The host a remote URL reaches, whatever its path looks like; null for a local path. A URL whose host cannot be read gives a name no list holds. */
function remoteHost(url: string): string | null {
  if (/^file:\/\//i.test(url) || (process.platform === 'win32' && DRIVE_PATH.test(url))) return null;
  const read = url.includes('://') ? /^[^:]*:\/\/(?:[^@/]*@)?([^/]*)/.exec(url) : /^(?:[^@/:]*@)?(\[[^\]]*\]|[^/:]*):/.exec(url);
  if (read) return read[1];
  return url.includes('://') ? '(unreadable)' : null;
}

type Remote = { forge: string; /** The host in `repo`: only Gitea takes `host/owner/name`, a GitLab path of that length is a nested group. */ named: string; origins: string[] };

/** The forge of a campaign and every fetch and push URL of its `origin`. A branch or claim push goes to a push URL. */
function remoteOf(campaignDir: string, config: Config): Remote {
  const checkout = path.dirname(path.resolve(campaignDir));
  const origins = [[], ['--push']].flatMap((kind) => {
    const r = spawnSync('git', ['-C', checkout, 'remote', 'get-url', '--all', ...kind, 'origin'], { encoding: 'utf-8' });
    return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  });
  const forge = typeof config.forge === 'string' ? config.forge : ((origins[0] && detectForgeFromOrigin(origins[0])) || 'github');
  return { forge, named: forge === 'gitea' && typeof config.repo === 'string' ? config.repo.split('/').slice(0, -2).join('/') : '', origins };
}

/** Every host a forge or git call of this campaign may reach: the one `repo` names, each of the origin's, and any the environment points the forge CLI at. */
export function forgeHosts(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env): string[] {
  const { forge, named, origins } = remoteOf(campaignDir, config);
  const redirected = (FORGE_HOST_ENV[forge] ?? []).flatMap((name) => env[name] || []);
  return [...new Set([...(named ? [named] : []), ...origins.flatMap((url) => remoteHost(url) ?? []), ...redirected].map(bareHost))];
}

/** An entry without a port allows every port of its host. */
const hostAllowed = (host: string, allowed: readonly string[]): boolean => allowed.some((a) => [host, withoutPort(host)].includes(a.toLowerCase()));

/** Why this campaign's forge host is outside its boundary; null when it is inside or no hosts are declared. */
export function hostIssue(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env): string | null {
  const allowed = readBoundary(config)?.forge_hosts;
  if (!allowed) return null;
  const hosts = forgeHosts(campaignDir, config, env);
  if (!hosts.length) return 'boundary.forge_hosts: the forge host cannot be read from the origin or `repo`';
  const outside = hosts.find((h) => !hostAllowed(h, allowed));
  return outside === undefined ? null : `boundary.forge_hosts: "${outside}" is not an allowed forge host`;
}

type HostPin = { name: string; host: string };

/** The variable that keeps the forge CLI on the campaign's own instance; null when the environment or `gt-cli.ts` names one already. */
function hostPin(campaignDir: string, config: Config, env: NodeJS.ProcessEnv): HostPin | null {
  const { forge, named, origins } = remoteOf(campaignDir, config);
  const names = FORGE_HOST_ENV[forge] ?? [];
  // `gt-cli.ts` picks the login of the named instance, except when all it has is a token that names no host.
  const isSettled = forge === 'gitea' && (!env.GITEA_TOKEN || env.GITEA_SERVER_URL || env.GITEA_ACTIONS);
  if (!names.length || isSettled || names.some((name) => env[name])) return null;
  if (named) return { name: names[0], host: named };
  const host = origins[0] && remoteHost(origins[0]);
  if (!host) return null;
  const scheme = /^https?:/i.exec(origins[0])?.[0];
  // The port of an SSH origin is not the web port. `gt` takes a scheme with the host, `gh` and `glab` need none.
  return { name: names[0], host: scheme ? `${forge === 'gitea' ? `${scheme}//` : ''}${host}` : withoutPort(host) };
}

const pins = new WeakMap<NodeJS.ProcessEnv, HostPin>();

/**
 * Call it before the first forge call for a campaign. Throws when the campaign's forge host is outside its boundary, else points
 * the forge CLIs this process starts at that host: `gh` and `glab` do not read it from the origin and would call their default one.
 * A process keeps one such host, so a second campaign that needs another is refused. Without `boundary.forge_hosts` nothing changes.
 */
export function guardForge(campaignDir: string, config: Config = campaignConfig(campaignDir), env: NodeJS.ProcessEnv = process.env): void {
  const earlier = pins.get(env);
  const ownersEnv = { ...env };
  if (earlier) delete ownersEnv[earlier.name];
  const issue = hostIssue(campaignDir, config, ownersEnv);
  if (issue) throw new Error(issue);
  const pin = readBoundary(config)?.forge_hosts ? hostPin(campaignDir, config, ownersEnv) : null;
  if (earlier && (pin?.name !== earlier.name || pin.host !== earlier.host)) {
    throw new Error('boundary.forge_hosts: this command already works on a campaign with another forge host; run it once per campaign');
  }
  if (!pin) return;
  env[pin.name] = pin.host;
  pins.set(env, pin);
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

/** Why one command may not cover these campaigns: their domains differ, or only some declare one or a boundary. Null when they agree. */
export function mixIssue(configs: readonly Config[]): string | null {
  const domains = new Set(configs.map((c) => {
    const boundary = readBoundary(c);
    return boundary ? (boundary.domain ?? 'a boundary without a domain') : 'undeclared';
  }));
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
const shareEntry = (a: readonly string[] | null, b: readonly string[] | null): boolean => (a ?? []).some((x) => (b ?? []).some((y) => y.toLowerCase() === x.toLowerCase()));
const shareHost = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  (a ?? []).some((x) => hostAllowed(x.toLowerCase(), b ?? [])) || (b ?? []).some((y) => hostAllowed(y.toLowerCase(), a ?? []));

/** The repositories of a campaign's origin without scheme, login and port, so the SSH and HTTPS addresses of one compare equal. */
const repositories = (campaignDir: string, config: Config): string[] =>
  remoteOf(campaignDir, config).origins.flatMap((url) => {
    const at = repoPathFromOrigin(url);
    return [at ? `${withoutPort(at.host)}/${at.path}` : url];
  });

/**
 * What the perso and pro campaigns of one machine share although their data must stay apart: checkout, worktree
 * root, repository, AI account, or a forge login on the same host. A list a side does not declare is reported,
 * since separation then cannot be shown. `worktreeRoot` is `resolveWorktreeRoot` (`scripts/worktree-path.ts`).
 */
export function separationIssues(campaignDirs: readonly string[], worktreeRoot: (config: Config, campaignDir: string) => string): string[] {
  const sides = campaignDirs.map((dir) => {
    const config = campaignConfig(dir);
    return {
      checkout: path.dirname(real(dir)),
      repositories: repositories(dir, config),
      worktrees: real(worktreeRoot(config, real(dir))),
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
    if (shareEntry(a.repositories, b.repositories)) issues.push('a perso and a pro campaign share one repository');
    if (overlap(a.worktrees, b.worktrees)) issues.push('a perso and a pro campaign share a worktree root (scratchpad_dir), or one contains the other');
    for (const list of BOUNDARY_LISTS) if (!x[list] || !y[list]) issues.push(`boundary.${list}: not declared by both a perso and a pro campaign, so separation cannot be shown`);
    if (shareEntry(x.ai_accounts, y.ai_accounts)) issues.push('boundary.ai_accounts: an AI account is allowed in both domains');
    if (shareHost(x.forge_hosts, y.forge_hosts) && shareEntry(x.forge_accounts, y.forge_accounts)) issues.push('boundary.forge_accounts: a forge login on the same host is allowed in both domains');
  }));
  return [...new Set(issues)];
}

/** The repository name a campaign may leave in a file every campaign of the machine reads: a hash once it has a boundary. */
export const sharedRepoName = (config: Config, repo: string): string =>
  readBoundary(config) ? `private-${crypto.createHash('sha256').update(repo).digest('hex').slice(0, 12)}` : repo;
