import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { detectForgeFromOrigin, isForgeType, repoPathFromOrigin } from './forge-detection.ts';
import { readJsonFile } from './fs.ts';
import { BOUNDARY_LISTS, readBoundary, type Boundary } from './profile.ts';
import { accountKey } from './worker-slots.ts';

// The data boundary of a campaign (`profiles.md` § Boundary): which forge hosts, forge logins and AI accounts may
// touch its data, and which campaigns one command may cover. Everything here fails closed: what cannot be read is
// not on the list. A message names the campaign's own values and domain names only, never another campaign's.

type Config = Record<string, unknown>;

/** What is at `p`, a link itself and not its target; undefined for nothing. Throws when that cannot be told, as in a directory this user may not search. */
const entryAt = (p: string): fs.Stats | undefined => {
  try {
    return fs.lstatSync(p, { throwIfNoEntry: false });
  } catch (e) {
    // A parent that is a file or a link to itself holds nothing.
    if (['ENOTDIR', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw e;
  }
};
const isEntry = (p: string): boolean => entryAt(p) !== undefined;

const configFile = (campaignDir: string): string => path.join(campaignDir, 'config.json');
const hasConfig = (campaignDir: string): boolean => isEntry(configFile(campaignDir));

/** The parsed config of a campaign directory, empty without a file. A file that cannot be read or holds no object throws: it does not say what the campaign allows. */
export const campaignConfig = (campaignDir: string): Config => {
  if (!hasConfig(campaignDir)) return {};
  const file = configFile(campaignDir);
  const config = readJsonFile(file, file);
  if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error(`${file}: expected an object`);
  return config as Config;
};

/** The git directory that `gitdir` shares with the main worktree, itself when it has none. */
const sharedDir = (gitdir: string): string => {
  const file = path.join(gitdir, 'commondir');
  return isEntry(file) ? path.resolve(gitdir, fs.readFileSync(file, 'utf-8').trim()) : gitdir;
};

/** Git's own test of a git directory: what fails it here must fail it there, or a directory git skips would hide the campaign around it. */
const isGitDir = (p: string): boolean => {
  const file = path.join(p, 'HEAD');
  const head = entryAt(file);
  const isHead = head?.isSymbolicLink() ? fs.readlinkSync(file).startsWith('refs/') : head?.isFile() && /^(ref:\s*refs\/|[0-9a-f]{40})/i.test(fs.readFileSync(file, 'utf-8'));
  return Boolean(isHead) && ['objects', 'refs'].every((name) => isEntry(path.join(sharedDir(p), name)));
};

/** The shared git directory of a checkout whose `.git` is a file. Throws when the file is not what git writes. */
function sharedDirOfFile(dir: string): string {
  const refuse = (why: string): never => {
    throw new Error(`${path.join(dir, '.git')}: ${why}, so the main checkout and its boundary are unknown; run "git worktree repair" in the main checkout, or remove this one`);
  };
  const [, target = ''] = /^gitdir:([^]*)$/.exec(fs.readFileSync(path.join(dir, '.git'), 'utf-8').trim()) ?? [];
  if (!target.trim()) refuse('names no git directory');
  // Git reads a relative path from where the checkout really is, not from a link to it.
  const gitdir = path.resolve(fs.realpathSync(dir), target.trim());
  if (!isGitDir(gitdir)) refuse('names a git directory that is gone or incomplete');
  const common = sharedDir(gitdir);
  // Git keeps the directory of a linked worktree in `worktrees/<name>` of the shared one.
  if (common !== gitdir && real(path.join(gitdir, '..', '..')) !== real(common)) refuse('belongs to a git directory that names another repository');
  return common;
}

/** The linked worktrees a shared git directory knows, less those that were deleted without `git worktree prune`. */
function linkedWorktrees(common: string): string[] {
  const dir = path.join(common, 'worktrees');
  if (!isEntry(dir)) return [];
  return fs.readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name, 'gitdir');
    const top = isEntry(file) ? path.dirname(path.resolve(dir, name, fs.readFileSync(file, 'utf-8').trim())) : '';
    return top && isEntry(top) ? [top] : [];
  });
}

/** A git setting of a shared git directory, empty when it is not set. */
function setting(common: string, ...key: string[]): string {
  const r = spawnSync('git', [`--git-dir=${common}`, 'config', ...key], { encoding: 'utf-8' });
  // Exit code 1 is a key that is not set.
  if (r.status !== 0 && r.status !== 1) throw new Error(`${common}: git cannot read it, so the main checkout and its boundary are unknown: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}`);
  return r.stdout.trim();
}

/**
 * The checkouts that may hold the campaign of a shared git directory. It sits in the main one, except that of a submodule, which names
 * its checkout itself, and that of a bare repository: all its worktrees are equal, and so is the directory it lies in when that belongs to it.
 */
function checkoutsOf(common: string): string[] {
  const holder = path.dirname(common);
  const linked = linkedWorktrees(common);
  if (path.basename(common) === '.git') return [holder, ...(linked.length && setting(common, '--type=bool', 'core.bare') === 'true' ? linked : [])];
  const own = setting(common, 'core.worktree');
  if (own) return [path.resolve(common, own)];
  // Without a campaign in it a damaged `.git` file beside a bare repository is no reason to refuse the worktrees of that one.
  const isHolder = hasConfig(path.join(holder, '.blackhole')) && entryAt(path.join(holder, '.git'))?.isFile() && real(sharedDirOfFile(holder)) === real(common);
  return [...(isHolder ? [holder] : []), ...linked];
}

/** The checkout `dir` is in and those that may hold its campaign (`checkoutsOf`); empty outside a repository. Throws when they cannot be told, since one of them may declare a boundary. */
function worktreeTops(checkout: string): string[] {
  // The parents git walks up are those of the real directory.
  const dir = real(checkout);
  const dotGit = path.join(dir, '.git');
  const entry = fs.statSync(dotGit, { throwIfNoEntry: false });
  // Like git, which looks further up past a `.git` directory that is no repository.
  if (!entry || (entry.isDirectory() && !isGitDir(dotGit))) return path.dirname(dir) === dir ? [] : worktreeTops(path.dirname(dir));
  const tops = [dir, ...checkoutsOf(entry.isDirectory() ? sharedDir(real(dotGit)) : sharedDirOfFile(dir))];
  // A `.git` directory whose `config` is a link to that of another checkout makes one more worktree of it.
  const configDir = path.dirname(real(path.join(dotGit, 'config')));
  if (entry.isDirectory() && path.basename(configDir) === '.git') tops.push(path.dirname(configDir));
  return [...new Set(tops.map(real))];
}

const isInsideRepository = (dir: string): boolean => isEntry(path.join(dir, '.git')) || (path.dirname(dir) !== dir && isInsideRepository(path.dirname(dir)));

/** The superproject `top` is a submodule of. When git refuses to say (another owner), every checkout of the repository around it may be that. */
function superprojects(top: string): string[] {
  if (!isInsideRepository(path.dirname(top))) return [];
  const r = spawnSync('git', ['-C', top, 'rev-parse', '--show-superproject-working-tree'], { encoding: 'utf-8' });
  return r.status === 0 ? [r.stdout.trim()].filter(Boolean) : worktreeTops(path.dirname(top));
}

/** `worktreeTops` of `dir` and of every superproject of those. Only a repository inside another costs a git call here. */
function allTops(dir: string): string[] {
  const tops = new Set(worktreeTops(dir));
  // A set visits what is added to it while it is walked.
  for (const top of tops) for (const outer of superprojects(top)) for (const found of worktreeTops(outer)) tops.add(found);
  return [...tops];
}

/**
 * Every campaign directory with a config that a command on `checkout` and `queue` touches: the one beside the queue, the checkout's
 * and that of its main worktree. A copy of the queue has no config beside it, and a linked worktree has no `.blackhole/`.
 */
function campaignDirsOf(checkout: string, queue?: string): string[] {
  const beside = path.join(path.resolve(checkout), '.blackhole');
  const tops = worktreeTops(path.resolve(checkout)).map((top) => path.join(top, '.blackhole'));
  const dirs = [...(queue === undefined ? [] : [path.dirname(path.resolve(queue))]), beside, ...tops].filter(hasConfig);
  return dirs.filter((dir, i) => dirs.findIndex((d) => real(d) === real(dir)) === i);
}

/** The campaign directory a command acts for: the first of `campaignDirsOf`, else the checkout's own. */
export const campaignDirOf = (checkout: string, queue?: string): string => campaignDirsOf(checkout, queue)[0] ?? path.join(path.resolve(checkout), '.blackhole');

/**
 * What a campaign directory declares: `config`, by default its own file. A directory without one, as in a linked worktree, takes what
 * `config` leaves out from the campaign its checkout belongs to, so the boundary holds there too.
 */
export function boundConfig(campaignDir: string, config?: Config): Config {
  if (hasConfig(campaignDir)) return config ?? campaignConfig(campaignDir);
  return { ...campaignConfig(campaignDirOf(path.dirname(path.resolve(campaignDir)))), ...config };
}

/** The variables that point each forge CLI at a host. `guardForge` sets the first. */
const FORGE_HOST_ENV: Readonly<Record<string, readonly string[]>> = {
  github: ['GH_HOST'],
  gitea: ['GITEA_CLI_HOST', 'GITEA_INSTANCE_URL'],
  gitlab: ['GITLAB_HOST', 'GL_HOST', 'GITLAB_URI'],
};
/** Variables that move only some calls to another host, so one of them does not replace the pin. */
const SIDE_HOST_ENV: Readonly<Record<string, readonly string[]>> = { gitlab: ['GITLAB_API_HOST', 'GITLAB_URL'] };
/** Variables that name a repository, which may carry its host. */
const REPO_ENV: Readonly<Record<string, readonly string[]>> = { github: ['GH_REPO'], gitea: ['GITEA_CLI_REPO'], gitlab: ['GITLAB_REPO', 'GITLAB_HEAD_REPO'] };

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

/**
 * The host a repository value names, null when it names none. `gh` and `gt` read `host/owner/name`. `glab` reads four parts, or
 * three with a dot in the first, as host first; `own` lists the paths of the campaign's own project, which may be nested that deep.
 */
function repoHost(forge: string, value: string, own: readonly string[]): string | null {
  const repo = value.trim();
  // `host:3000/owner/name` carries a port, any other colon before the path is that of an SSH address.
  const isAddress = repo.includes('://') || /^[^/]*@/.test(repo) || /^[^/]*:(?!\d+\/)/.test(repo.replace(/^\[[^\]]*\]/, ''));
  if (isAddress) return remoteHost(repo);
  const parts = repo.split('/');
  if (parts.length < 3 || own.some((p) => p.toLowerCase() === repo.toLowerCase())) return null;
  if (forge === 'gitea') return parts.slice(0, -2).join('/');
  return forge === 'gitlab' && parts.length === 3 && !/[.:]/.test(parts[0]) ? null : parts[0];
}

/** What one command reaches beside the origin and `repo` of its campaign. */
export type ForgeCall = {
  /** The checkout whose origin it uses, when that is not the campaign's own. */
  checkout?: string;
  /** The git remote it uses, by name or URL, when that is not `origin`. */
  remote?: string;
  /** The repository it was given. */
  repo?: string;
  /** The forge it calls, when that is not the campaign's. */
  forge?: string;
};

type Remote = { forge: string; /** The host in `repo`. */ named: string; /** The origin of the call's checkout first. */ origins: string[]; /** The paths of the campaign's own project. */ own: string[] };

/** The forge `adapterForCampaign` picks: the config's, else the one the origin names, else GitHub. */
const forgeOf = (config: Config, origin: string | undefined): string => {
  if (config.forge) return typeof config.forge === 'string' && isForgeType(config.forge) ? config.forge : 'github';
  return (origin && detectForgeFromOrigin(origin)) || 'github';
};

/** The forge of a campaign and every fetch and push URL it uses. A branch or claim push goes to a push URL. */
function remoteOf(campaignDir: string, config: Config, call: ForgeCall = {}): Remote {
  const home = path.dirname(path.resolve(campaignDir));
  const urls = (checkout: string, remote: string): string[] => [[], ['--push']].flatMap((kind) => {
    const r = spawnSync('git', ['-C', checkout, 'remote', 'get-url', '--all', ...kind, remote], { encoding: 'utf-8' });
    return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : [];
  });
  const checkouts = call.checkout === undefined ? [home] : [path.resolve(call.checkout), home];
  const extra = call.remote === undefined || call.remote === 'origin' ? [] : checkouts.slice(0, 1).flatMap((c) => {
    const known = urls(c, call.remote as string);
    return known.length ? known : [call.remote as string];
  });
  const origins = [...checkouts.flatMap((c) => urls(c, 'origin')), ...extra];
  const forge = call.forge ?? forgeOf(config, origins[0]);
  const own = origins.flatMap((url) => repoPathFromOrigin(url)?.path ?? []);
  return { forge, named: (typeof config.repo === 'string' && repoHost(forge, config.repo, own)) || '', origins, own };
}

/** The hosts the environment points the CLI of `forge` at. */
const envHosts = (forge: string, own: readonly string[], env: NodeJS.ProcessEnv): string[] => [
  ...[...(FORGE_HOST_ENV[forge] ?? []), ...(SIDE_HOST_ENV[forge] ?? [])].flatMap((name) => env[name] || []),
  ...(REPO_ENV[forge] ?? []).flatMap((name) => repoHost(forge, env[name] ?? '', own) ?? []),
];

/** Every host a forge or git call of this campaign may reach: the one `repo` names, each of the origin's, those of `call`, and any the environment points the forge CLI at. */
export function forgeHosts(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env, call: ForgeCall = {}): string[] {
  const { forge, named, origins, own } = remoteOf(campaignDir, config, call);
  const project = typeof config.repo === 'string' ? [...own, config.repo] : own;
  const given = call.repo === undefined ? null : repoHost(forge, call.repo, project);
  return [...new Set([...(named ? [named] : []), ...(given ? [given] : []), ...origins.flatMap((url) => remoteHost(url) ?? []), ...envHosts(forge, project, env)].map(bareHost))];
}

/**
 * Every host list a call must respect: that of `config`, and those of the campaigns around the campaign directory and the checkout of
 * the call. Neither a config kept elsewhere nor the checkout of another campaign replaces a list, and a submodule is held by the
 * list of its superproject.
 */
function hostLists(campaignDir: string, config: Config, call: ForgeCall = {}): string[][] {
  const checkouts = [path.dirname(path.resolve(campaignDir)), ...(call.checkout === undefined ? [] : [path.resolve(call.checkout)])];
  const around = [...new Set(checkouts.flatMap((c) => [c, ...allTops(c)]))].map((top) => campaignConfig(path.join(top, '.blackhole')));
  return [config, ...around].flatMap((c) => {
    const hosts = readBoundary(c)?.forge_hosts;
    return hosts ? [hosts] : [];
  });
}

const allowedByAll = (host: string, lists: readonly string[][]): boolean => lists.every((allowed) => hostAllowed(host, allowed));

/** An entry without a port allows every port of its host. */
const hostAllowed = (host: string, allowed: readonly string[]): boolean => allowed.some((a) => [host, withoutPort(host)].includes(a.toLowerCase()));

/** Why this campaign's forge host is outside its boundary; null when it is inside or no hosts are declared. */
export function hostIssue(campaignDir: string, config: Config, env: NodeJS.ProcessEnv = process.env, call: ForgeCall = {}): string | null {
  const lists = hostLists(campaignDir, config, call);
  if (!lists.length) return null;
  const hosts = forgeHosts(campaignDir, config, env, call);
  if (!hosts.length) return 'boundary.forge_hosts: the forge host cannot be read from the origin or `repo`';
  const outside = hosts.find((h) => !allowedByAll(h, lists));
  return outside === undefined ? null : outsideIssue(outside);
}

const outsideIssue = (host: string): string => `boundary.forge_hosts: "${host}" is not an allowed forge host`;

type CliHostFlags = { forge: string; /** Flags that take a repository. */ repo: readonly string[]; /** Flags that take a host. */ host: readonly string[]; /** Flags that take the repository from another checkout or remote. */ elsewhere: readonly string[] };
const CLI_HOST_FLAGS: Readonly<Record<string, CliHostFlags>> = {
  gh: { forge: 'github', repo: ['repo'], host: ['hostname'], elsewhere: [] },
  glab: { forge: 'gitlab', repo: ['repo'], host: ['hostname'], elsewhere: [] },
  gt: { forge: 'gitea', repo: ['repo'], host: ['host'], elsewhere: ['remote', 'cwd'] },
};
/** The forge a CLI calls. */
export const forgeOfCli = (cli: string): string | undefined => CLI_HOST_FLAGS[cli]?.forge;

/** Flags whose next argument is text or a file, never an address the CLI calls. */
const TEXT_FLAG = /^(?:-[bBtTFlqSm]|--(?:body|body-file|title|template|description|notes|notes-file|label|milestone|message|search|jq|field|raw-field))$/;
const HOST_PATH = /^[^\s/]+(?:\/[^\s/]+){2,}$/;

/**
 * The commands `forge-scope.ts` runs for a campaign that lists its forge hosts, which are those the playbooks give it. Others take a
 * host in more ways than `argsIssue` reads, or keep one for a later call: an alias, an extension, a setting.
 */
const SCOPED_COMMANDS = ['list', 'create'];

/**
 * Why a forge CLI command line would leave the campaign's boundary; null when it stays inside. An argument wins over the
 * variable `guardForge` sets, so every form in which a scoped command names a host is read: a repository or host flag, joined to its
 * value or not, an address, and `host/owner/name`. What only looks like one is refused too.
 */
export function argsIssue(campaignDir: string, config: Config, cli: string, args: readonly string[], checkout?: string): string | null {
  const call = checkout === undefined ? {} : { checkout };
  const lists = hostLists(campaignDir, config, call);
  const flags = CLI_HOST_FLAGS[cli];
  if (!lists.length || !flags) return null;
  if (args[0] !== 'issue' || !SCOPED_COMMANDS.includes(args[1])) {
    return `boundary.forge_hosts: forge-scope runs only ${SCOPED_COMMANDS.map((c) => `"${cli} issue ${c}"`).join(' and ')} for a campaign that lists its forge hosts`;
  }
  const own = [...remoteOf(campaignDir, config, call).own, ...(typeof config.repo === 'string' ? [config.repo] : [])];
  const inRepo = (value: string | undefined): string | null => (value === undefined ? null : repoHost(flags.forge, value, own));
  const hostOf = (arg: string, i: number): string | null => {
    const [, name, joined] = /^--([\w-]+)(?:=([^]*))?$/.exec(arg) ?? [];
    if (name !== undefined) {
      if (flags.host.includes(name)) return joined ?? args[i + 1] ?? null;
      return flags.repo.includes(name) ? inRepo(joined ?? args[i + 1]) : null;
    }
    const short = /^-[A-Za-z]*?R([^]*)$/.exec(arg);
    if (short) return inRepo(short[1].replace(/^=/, '') || args[i + 1]);
    if (arg.startsWith('-') || TEXT_FLAG.test(args[i - 1] ?? '')) return null;
    const isAddress = /^[a-z][a-z0-9+.-]*:\/\//i.test(arg) || /^[^\s@/:]+@(?:\[[^\]\s]*\]|[^\s/:]+):\S+$/.test(arg);
    return isAddress ? remoteHost(arg) : HOST_PATH.test(arg) ? inRepo(arg) : null;
  };
  for (const [i, arg] of args.entries()) {
    const moved = flags.elsewhere.find((name) => arg === `--${name}` || arg.startsWith(`--${name}=`));
    if (moved) return `boundary.forge_hosts: --${moved} can point ${cli} at another forge host; run the command in the campaign's checkout`;
    const host = hostOf(arg, i);
    if (host !== null && !allowedByAll(bareHost(host), lists)) return outsideIssue(bareHost(host));
  }
  return null;
}

/** `ssh`: read from an SSH address, which says nothing of the web port. `own`: the paths of the campaign's own project. */
type HostPin = { name: string; host: string; ssh?: boolean; own?: string[] };

const hostname = (host: string): string => withoutPort(bareHost(host));

/** Whether `gt-cli.ts` itself finds the instance of a campaign: `repo` names it, or it reads it from the origin. */
const gtFindsInstance = (named: string, origin: string | undefined): boolean =>
  named !== '' || (repoPathFromOrigin(origin) !== null && [null, 'gitea'].includes(detectForgeFromOrigin(origin as string)));

/** The variable that keeps the forge CLI on the campaign's own instance; null when the environment or `gt-cli.ts` names one already. */
function hostPin(campaignDir: string, config: Config, env: NodeJS.ProcessEnv, call: ForgeCall): HostPin | null {
  const { forge, named, origins, own } = remoteOf(campaignDir, config, call);
  const names = FORGE_HOST_ENV[forge] ?? [];
  // `gt-cli.ts` picks the login of the instance it finds, except when all it has is a token that names no host.
  const isSettled = forge === 'gitea' && gtFindsInstance(named, origins[0]) && (!env.GITEA_TOKEN || env.GITEA_SERVER_URL || env.GITEA_ACTIONS);
  if (!names.length || isSettled || names.some((name) => env[name])) return null;
  if (named) return { name: names[0], host: named };
  const remotes = origins.flatMap((url) => {
    const host = remoteHost(url);
    // A Gitea instance under a sub-path keeps it in front of `owner/name`, and `gt` needs it.
    const below = forge === 'gitea' ? (repoPathFromOrigin(url)?.path.split('/').slice(0, -2) ?? []) : [];
    return host ? [{ host, below, scheme: /^https?:/i.exec(url)?.[0] }] : [];
  });
  if (!remotes.length) return null;
  const { host, below, scheme } = remotes.find((r) => r.scheme && hostname(r.host) === hostname(remotes[0].host)) ?? remotes[0];
  // `gt` takes a scheme with the host, `gh` and `glab` need none.
  return scheme ? { name: names[0], host: `${forge === 'gitea' ? `${scheme}//` : ''}${[host, ...below].join('/')}`, own } : { name: names[0], host: withoutPort(host), ssh: true, own };
}

/** Whether two pins are one instance. An SSH address fits a web address of its host only for the same project: another one may be on an instance at another port. */
const isSamePin = (a: HostPin, b: HostPin): boolean =>
  a.name === b.name && (a.host === b.host || ((a.ssh || b.ssh) === true && hostname(a.host) === hostname(b.host) && shareEntry(a.own ?? null, b.own ?? null)));

const pins = new WeakMap<NodeJS.ProcessEnv, HostPin>();

/**
 * Call it before the first forge call for a campaign, or the first git call that carries its data. Throws when a host of the campaign or of `call` is outside the boundary, else points
 * the forge CLIs this process starts at that host: `gh` and `glab` do not read it from the origin and would call their default one.
 * A process keeps one such host, so a second campaign that needs another is refused. Without `boundary.forge_hosts` nothing changes.
 */
export function guardForge(campaignDir: string, given?: Config, env: NodeJS.ProcessEnv = process.env, call: ForgeCall = {}): void {
  const config = boundConfig(campaignDir, given);
  const earlier = pins.get(env);
  const ownersEnv = { ...env };
  if (earlier) delete ownersEnv[earlier.name];
  const issue = hostIssue(campaignDir, config, ownersEnv, call);
  if (issue) throw new Error(issue);
  const pin = hostLists(campaignDir, config, call).length ? hostPin(campaignDir, config, ownersEnv, call) : null;
  if (earlier && !(pin && isSamePin(earlier, pin))) {
    throw new Error('boundary.forge_hosts: this command already works on a campaign with another forge host; run it once per campaign');
  }
  if (!pin || (earlier && pin.ssh)) return;
  env[pin.name] = pin.host;
  pins.set(env, pin);
}

/**
 * `guardForge` for a command that takes a checkout and perhaps a queue: every campaign either one belongs to must allow the host, and they must agree on their domain.
 * Without a campaign config anywhere nothing is declared, so nothing is refused. A superproject adds its host list and no domain.
 */
export function guardCheckout(checkout: string, { queue, ...call }: Omit<ForgeCall, 'checkout' | 'remote'> & { queue?: string } = {}, env: NodeJS.ProcessEnv = process.env): void {
  const dirs = campaignDirsOf(checkout, queue);
  const issue = mixIssue(dirs.map(campaignConfig));
  if (issue) throw new Error(issue);
  for (const dir of dirs.length ? dirs : [path.join(path.resolve(checkout), '.blackhole')]) guardForge(dir, undefined, env, { ...call, checkout });
}

/** Whether a campaign may call `host` with `gh` for something other than its own repository, and the environment leaves `gh` on it. */
export function reachesHost(config: Config, host: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const allowed = readBoundary(config)?.forge_hosts;
  return !allowed || (hostAllowed(host.toLowerCase(), allowed) && envHosts('github', [], env).every((h) => bareHost(h) === host.toLowerCase()));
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
  const configs = campaignDirs.map((dir) => boundConfig(dir));
  const issue = mixIssue(configs) ?? campaignDirs.flatMap((dir, i) => offlineIssues(dir, configs[i], env))[0];
  if (issue) throw new Error(issue);
}

/** `p` with its links resolved. A path that does not exist yet is resolved up to its nearest existing parent. */
function real(p: string): string {
  const full = path.resolve(p);
  if (fs.existsSync(full)) return fs.realpathSync(full);
  const parent = path.dirname(full);
  return parent === full ? full : path.join(real(parent), path.basename(full));
}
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

export const hashedRepoName = (repo: string): string => `private-${crypto.createHash('sha256').update(repo).digest('hex').slice(0, 12)}`;

/** The repository name a campaign may leave in a file every campaign of the machine reads: a hash once it has a boundary. */
export const sharedRepoName = (config: Config, repo: string): string => (readBoundary(config) ? hashedRepoName(repo) : repo);
