import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { aiAccountIssue, assertBoundary, forgeHosts, guardForge, hostIssue, loginIssue, mixIssue, offlineIssues, reachesHost, separationIssues, sharedRepoName } from './boundary.ts';
import { makeTempDir } from './fs.ts';
import { readBoundary } from './profile.ts';
import { resolveWorktreeRoot } from '../worktree-path.ts';

type Config = Record<string, unknown>;
const roots: string[] = [];
afterEach(() => { for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const PRO: Config = { repo: 'acme/widgets', forge: 'gitea', profile: 'hybride', boundary: { domain: 'pro', forge_hosts: ['forge.work.example'], forge_accounts: ['work-login'], ai_accounts: ['work'] } };
const PERSO: Config = { repo: 'jo/garden', forge: 'github', profile: 'hybride', boundary: { domain: 'perso', forge_hosts: ['forge.home.example'], forge_accounts: ['jo'], ai_accounts: ['home'] } };
const separation = (dirs: string[]) => separationIssues(dirs, resolveWorktreeRoot);
const WORK_ENV = { BLACKHOLE_ACCOUNT: 'work' };

/** A checkout with `origin` and a campaign directory holding `config`. */
const campaign = (config: Config, origin: string | null, root = makeTempDir('boundary')): string => {
  roots.push(root);
  const dir = path.join(root, '.blackhole');
  fs.mkdirSync(dir, { recursive: true });
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  if (origin) spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: root });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  return dir;
};
const pro = (over: Config = {}, origin = 'ssh://git@forge.work.example:2222/acme/widgets.git') => campaign({ ...PRO, ...over }, origin);
const perso = (over: Config = {}, origin = 'https://forge.home.example/jo/garden.git') => campaign({ ...PERSO, ...over }, origin);

describe('hostIssue', () => {
  test('the origin host decides, any port when the entry names none', () => {
    expect(hostIssue(pro(), PRO, {})).toBeNull();
    expect(hostIssue(pro({}, 'git@forge.home.example:acme/widgets.git'), PRO, {})).toBe('boundary.forge_hosts: "forge.home.example" is not an allowed forge host');
  });

  test('an entry with a port allows that port only, and a look-alike host is another host', () => {
    const strict = { ...PRO, boundary: { ...(PRO.boundary as Config), forge_hosts: ['forge.work.example:8443'] } };
    expect(hostIssue(pro(), strict, {})).toContain('"forge.work.example:2222"');
    expect(hostIssue(pro({}, 'https://forge.work.example.evil.example/acme/widgets.git'), PRO, {})).toContain('not an allowed forge host');
  });

  test('a host in `repo` and one in the environment count too', () => {
    const dir = pro();
    expect(hostIssue(dir, { ...PRO, repo: 'forge.home.example/acme/widgets' }, {})).toContain('"forge.home.example"');
    expect(hostIssue(dir, PRO, { GITEA_INSTANCE_URL: 'https://forge.home.example/' })).toContain('"forge.home.example"');
    expect(hostIssue(dir, PRO, { GH_HOST: 'forge.home.example' })).toBeNull();
    expect(forgeHosts(dir, { repo: 'group/sub/project', forge: 'gitlab' }, {})).toEqual(['forge.work.example:2222']);
  });

  test('a second fetch URL, a push URL and the host in `repo` count beside the origin', () => {
    const dir = pro();
    spawnSync('git', ['remote', 'set-url', '--push', 'origin', 'git@forge.home.example:acme/widgets.git'], { cwd: path.dirname(dir) });
    expect(hostIssue(dir, PRO, {})).toContain('"forge.home.example"');
    const elsewhere = pro({}, 'git@forge.home.example:acme/widgets.git');
    expect(hostIssue(elsewhere, { ...PRO, repo: 'forge.work.example/acme/widgets' }, {})).toContain('"forge.home.example"');
  });

  test.each(['10.20.30.40', '[fd00::10]', 'forge_internal'])('a forge at %s can be listed', (host) => {
    const config = { ...PRO, boundary: { ...(PRO.boundary as Config), forge_hosts: [host] } };
    expect(hostIssue(campaign(config, `https://${host}:3000/acme/widgets.git`), config, {})).toBeNull();
    expect(hostIssue(campaign(config, `git@${host}:acme/widgets.git`), config, {})).toBeNull();
  });

  test('no readable host is refused, and no declared list restricts nothing', () => {
    const dir = campaign(PRO, null);
    expect(hostIssue(dir, PRO, {})).toContain('cannot be read');
    expect(hostIssue(dir, { repo: 'acme/widgets' }, {})).toBeNull();
    expect(hostIssue(dir, { repo: 'acme/widgets', profile: 'pro' }, {})).toBeNull();
  });

  test('reachesHost judges a forge other than the campaign its own', () => {
    expect(reachesHost(PRO, 'github.com')).toBe(false);
    expect(reachesHost({ profile: 'pro' }, 'github.com')).toBe(true);
    expect(reachesHost({}, 'github.com')).toBe(true);
  });
});

describe('accounts', () => {
  const boundary = readBoundary(PRO);
  test('a login must be listed and readable', () => {
    expect(loginIssue(boundary, 'Work-Login')).toBeNull();
    expect(loginIssue(boundary, 'jo')).toBe('boundary.forge_accounts: "jo" is not an allowed forge login');
    expect(loginIssue(boundary, null)).toContain('cannot be read');
    expect(loginIssue(null, null)).toBeNull();
  });

  test('an AI account needs its own label: the hash of a local path identifies nobody', () => {
    expect(aiAccountIssue(boundary, WORK_ENV)).toBeNull();
    expect(aiAccountIssue(boundary, { BLACKHOLE_ACCOUNT: 'home' })).toBe('boundary.ai_accounts: "home" is not an allowed AI account');
    expect(aiAccountIssue(boundary, {})).toContain('BLACKHOLE_ACCOUNT is not set');
    expect(aiAccountIssue(null, {})).toBeNull();
  });
});

describe('campaigns of one command', () => {
  test('campaigns without a domain mix as before', () => {
    expect(mixIssue([{}, { profile: 'custom' }])).toBeNull();
    expect(() => assertBoundary([campaign({ repo: 'a/b' }, null), campaign({ repo: 'c/d' }, null)], {})).not.toThrow();
  });

  test('two domains, or one declared and one not, are refused without a repository name', () => {
    expect(mixIssue([PRO, PRO])).toBeNull();
    expect(mixIssue([PRO, PERSO])).toBe('boundary.domain: one command cannot cover campaigns of different domains (perso, pro); run it once per domain');
    expect(mixIssue([{ profile: 'pro' }, {}])).toContain('(pro, undeclared)');
    expect(mixIssue([{ boundary: { ai_accounts: ['work'] } }, {}])).toContain('(a boundary without a domain, undeclared)');
    expect(() => assertBoundary([pro(), perso()], WORK_ENV)).toThrow('different domains');
  });

  test('assertBoundary checks each campaign of an agreed domain', () => {
    expect(() => assertBoundary([pro(), pro()], WORK_ENV)).not.toThrow();
    expect(() => assertBoundary([pro(), pro({}, 'https://forge.home.example/a/b.git')], WORK_ENV)).toThrow('"forge.home.example"');
    expect(() => assertBoundary([pro()], { BLACKHOLE_ACCOUNT: 'home' })).toThrow('"home"');
    expect(offlineIssues(pro(), PRO, {})).toHaveLength(1);
  });
});

describe('separationIssues', () => {
  test('a perso and a pro campaign with nothing in common are separate', () => {
    expect(separation([pro(), perso()])).toEqual([]);
  });

  test('a shared AI account, forge login, repository, worktree directory or checkout is reported', () => {
    const b = (over: Config) => ({ boundary: { ...(PERSO.boundary as Config), ...over } });
    expect(separation([pro(), perso(b({ ai_accounts: ['home', 'work'] }))])).toEqual(['boundary.ai_accounts: an AI account is allowed in both domains']);
    expect(separation([pro(), perso(b({ forge_accounts: ['WORK-login'] }))])).toEqual([]);
    expect(separation([pro(), perso(b({ forge_accounts: ['WORK-login'], forge_hosts: ['forge.work.example'] }))])).toEqual(['boundary.forge_accounts: a forge login on the same host is allowed in both domains']);
    expect(separation([pro(), perso({}, 'ssh://git@forge.work.example:2222/acme/widgets.git')])).toEqual(['a perso and a pro campaign share one repository']);
    const shared = makeTempDir('boundary-wt');
    roots.push(shared);
    expect(separation([pro({ scratchpad_dir: shared }), perso({ scratchpad_dir: path.join(shared, 'in') })])).toEqual(['a perso and a pro campaign share a worktree root (scratchpad_dir), or one contains the other']);
    const outer = pro();
    const inner = campaign(PERSO, 'https://forge.home.example/jo/garden.git', fs.mkdtempSync(path.join(path.dirname(outer), 'nested-')));
    expect(separation([outer, inner])).toEqual(['a perso and a pro campaign share a checkout, or one contains the other']);
  });

  test('what is not declared cannot be shown separate', () => {
    expect(separation([pro(), campaign({ repo: 'jo/garden' }, null)])).toEqual(['a campaign declares no domain, so nothing separates it from the others']);
    expect(separation([pro(), campaign({ repo: 'jo/garden', profile: 'perso' }, null)])).toHaveLength(3);
  });
});

test('a campaign with a boundary leaves no repository name in a shared file', () => {
  expect(sharedRepoName({}, 'acme/widgets')).toBe('acme/widgets');
  expect(sharedRepoName(PRO, 'acme/widgets')).toMatch(/^private-[0-9a-f]{12}$/);
  expect(sharedRepoName(PRO, 'acme/widgets')).toBe(sharedRepoName(PRO, 'acme/widgets'));
});

describe('guardForge', () => {
  const at = (forge: string, origin: string, host = 'forge.work.example') => {
    const config = { repo: 'acme/widgets', forge, boundary: { forge_hosts: [host] } };
    return campaign(config, origin);
  };
  const pinnedEnv = (dir: string, env: NodeJS.ProcessEnv = {}) => {
    guardForge(dir, undefined, env);
    return env;
  };

  test('points gh and glab at the checked host, without the SSH port', () => {
    expect(pinnedEnv(at('github', 'https://forge.work.example/acme/widgets.git'))).toEqual({ GH_HOST: 'forge.work.example' });
    expect(pinnedEnv(at('gitlab', 'ssh://git@forge.work.example:2222/acme/widgets.git'))).toEqual({ GITLAB_HOST: 'forge.work.example' });
    expect(pinnedEnv(at('github', 'git@github.com:acme/widgets.git', 'github.com'))).toEqual({ GH_HOST: 'github.com' });
  });

  test('for Gitea only a token that names no host needs it', () => {
    const dir = at('gitea', 'http://forge.work.example:3000/acme/widgets.git');
    expect(pinnedEnv(dir)).toEqual({});
    expect(pinnedEnv(dir, { GITEA_TOKEN: 't' })).toEqual({ GITEA_TOKEN: 't', GITEA_CLI_HOST: 'http://forge.work.example:3000' });
    expect(pinnedEnv(dir, { GITEA_TOKEN: 't', GITEA_SERVER_URL: 'x' })).not.toHaveProperty('GITEA_CLI_HOST');
  });

  test('a variable of the owner wins when listed, and is refused when not', () => {
    const dir = at('gitlab', 'https://forge.work.example/acme/widgets.git');
    expect(pinnedEnv(dir, { GL_HOST: 'forge.work.example' })).toEqual({ GL_HOST: 'forge.work.example' });
    expect(() => guardForge(dir, undefined, { GITLAB_URI: 'https://gitlab.com' })).toThrow('"gitlab.com" is not an allowed forge host');
  });

  test('without a declared host nothing is set', () => {
    expect(pinnedEnv(campaign({ repo: 'acme/widgets' }, 'https://github.com/acme/widgets.git'))).toEqual({});
    expect(pinnedEnv(campaign({ repo: 'acme/widgets', profile: 'pro' }, 'https://github.com/acme/widgets.git'))).toEqual({});
  });

  test('one process serves one host: the same campaign again passes, another host or an unguarded campaign does not', () => {
    const env: NodeJS.ProcessEnv = {};
    const first = at('github', 'https://forge.work.example/acme/widgets.git');
    guardForge(first, undefined, env);
    guardForge(first, undefined, env);
    expect(() => guardForge(at('github', 'https://two.work.example/a/b.git', 'two.work.example'), undefined, env)).toThrow('run it once per campaign');
    expect(() => guardForge(campaign({ repo: 'a/b' }, 'https://github.com/a/b.git'), undefined, env)).toThrow('run it once per campaign');
    expect(env).toEqual({ GH_HOST: 'forge.work.example' });
  });
});

test('separation sees one repository under two address forms, a host with and without its port, and the default worktree root', () => {
  const b = (over: Config) => ({ boundary: { ...(PERSO.boundary as Config), ...over } });
  expect(separation([pro(), perso({}, 'https://FORGE.work.example/acme/widgets')])).toContain('a perso and a pro campaign share one repository');
  expect(separation([pro(), perso(b({ forge_accounts: ['work-login'], forge_hosts: ['forge.work.example:443'] }))])).toContain('boundary.forge_accounts: a forge login on the same host is allowed in both domains');
  expect(separation([pro(), perso({ repo: 'acme/widgets' })])).toEqual(['a perso and a pro campaign share a worktree root (scratchpad_dir), or one contains the other']);
});

/** Forge calls outside the guard: the caller knows no campaign directory (`profiles.md` § Boundary), or its own caller guards. */
const UNGUARDED: Record<string, string> = {
  'audit-route.ts': 'the audited repository comes from the issue',
  'cancel-stale-queued-runs.ts': 'takes a repository name',
  'ci-diagnosis.ts': 'takes a repository name',
  'doctor.ts': 'a function of its own by that name; reads the login state through lib/forge-doctor.ts',
  'gh-budget.ts': 'reads the rate limit of the login, no repository',
  'pr-update-branch.ts': 'takes a repository name',
  'release-cadence.ts': 'the repository of the checkout, for its maintainer',
  'mercure-drift-issue.ts': 'checks the host of the plugin repository with reachesHost',
  'lib/agent-wait.ts': 'called by forge-sync, which holds the campaign adapter',
  'lib/doc-lifecycle-apply.ts': 'called by doc-lifecycle-sweep, which guards',
  'lib/forge-doctor.ts': 'reads the login state, no repository',
  'lib/native-stack.ts': 'called by merge-stacks, native-stack and stack-native, which guard',
  'lib/release-gate-io.ts': 'called by the release scripts',
};

test('every script that calls a forge guards it first, or is listed with its reason', () => {
  const scripts = path.resolve(import.meta.dir, '..');
  const calls = /\bcreate(Forge|GitHub|Gitea|GitLab)Adapter\(|\brun(Gh|Glab|Gt)\w*(<[^(]*>)?\(/;
  const found = [...new Bun.Glob('**/*.ts').scanSync(scripts)].filter((file) => {
    if (/\.test\.ts$|-fake\.ts$|test-fixtures|^lib\/forge-adapter\//.test(file)) return false;
    const text = fs.readFileSync(path.join(scripts, file), 'utf-8');
    return calls.test(text) && !/\b(guardForge|adapterForCampaign)\(/.test(text);
  });
  expect(found.sort()).toEqual(Object.keys(UNGUARDED).sort());
});
