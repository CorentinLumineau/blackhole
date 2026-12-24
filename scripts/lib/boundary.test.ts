import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { aiAccountIssue, argsIssue, assertBoundary, campaignDirOf, forgeHosts, guardCheckout, guardForge, hostIssue, loginIssue, mixIssue, offlineIssues, reachesHost, separationIssues, sharedRepoName } from './boundary.ts';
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

  test('a repository value names its host the way the forge CLI reads it', () => {
    const issue = (forge: string, repo: string, env: NodeJS.ProcessEnv = {}, origin = 'https://forge.work.example/acme/widgets.git') => {
      const config = { repo, forge, boundary: { forge_hosts: ['forge.work.example'] } };
      return hostIssue(campaign(config, origin), config, env);
    };
    expect(issue('github', 'forge.home.example/acme/widgets')).toContain('"forge.home.example"');
    expect(issue('github', 'forge.work.example/acme/widgets')).toBeNull();
    expect(issue('gitlab', 'forge.home.example/acme/widgets')).toContain('"forge.home.example"');
    expect(issue('gitlab', 'group/sub/project')).toBeNull();
    expect(issue('gitlab', 'my.group/sub/project', {}, 'git@forge.work.example:my.group/sub/project.git')).toBeNull();
    expect(issue('github', 'acme/widgets', { GH_REPO: 'forge.home.example/acme/widgets' })).toContain('"forge.home.example"');
    expect(issue('github', 'acme/widgets', { GH_REPO: 'acme/other' })).toBeNull();
    expect(issue('gitlab', 'acme/widgets', { GITLAB_REPO: 'https://forge.home.example/acme/widgets' })).toContain('"forge.home.example"');
    expect(issue('gitlab', 'acme/widgets', { GITLAB_API_HOST: 'api.home.example' })).toContain('"api.home.example"');
    expect(issue('gitea', 'acme/widgets', { GITEA_CLI_REPO: 'forge.home.example/acme/widgets' })).toContain('"forge.home.example"');
  });

  test('a second fetch URL, a push URL and the host in `repo` count beside the origin', () => {
    const dir = pro();
    spawnSync('git', ['remote', 'set-url', '--push', 'origin', 'git@forge.home.example:acme/widgets.git'], { cwd: path.dirname(dir) });
    expect(hostIssue(dir, PRO, {})).toContain('"forge.home.example"');
    const elsewhere = pro({}, 'git@forge.home.example:acme/widgets.git');
    expect(hostIssue(elsewhere, { ...PRO, repo: 'forge.work.example/acme/widgets' }, {})).toContain('"forge.home.example"');
  });

  test.each([
    'git@forge.home.example:/srv/git/widgets.git',
    'forge.home.example:widgets.git',
    'ssh://git@forge.home.example/widgets.git',
    'https://user:secret@forge.home.example/',
    'ext::ssh forge.home.example x',
    'ext::https://forge.home.example/acme/widgets.git',
  ])('a push URL %s is judged by its host, whatever its path', (url) => {
    const dir = pro();
    spawnSync('git', ['remote', 'set-url', '--push', 'origin', url], { cwd: path.dirname(dir) });
    const issue = hostIssue(dir, PRO, {});
    expect(issue).toContain('is not an allowed forge host');
    expect(issue).not.toContain('secret');
  });

  test('a local push path and an allowed host with a bare path pass', () => {
    for (const url of ['/srv/backup/widgets.git', '../backup:x', 'file:///srv/widgets.git', 'git@forge.work.example:/srv/git/widgets.git']) {
      const dir = pro();
      spawnSync('git', ['remote', 'set-url', '--push', 'origin', url], { cwd: path.dirname(dir) });
      expect(hostIssue(dir, PRO, {})).toBeNull();
    }
  });

  test.each(['10.20.30.40', '[fd00::10]', 'forge_internal'])('a forge at %s can be listed', (host) => {
    const config = { ...PRO, boundary: { ...(PRO.boundary as Config), forge_hosts: [host] } };
    expect(hostIssue(campaign(config, `https://${host}:3000/acme/widgets.git`), config, {})).toBeNull();
    expect(hostIssue(campaign(config, `git@${host}:acme/widgets.git`), config, {})).toBeNull();
  });

  test('no readable host is refused, and no declared list restricts nothing', () => {
    const dir = campaign(PRO, null);
    expect(hostIssue(dir, PRO, {})).toContain('cannot be read');
    for (const config of [{ repo: 'acme/widgets' }, { repo: 'acme/widgets', profile: 'pro' }]) {
      expect(hostIssue(campaign(config, null), config, {})).toBeNull();
      expect(hostIssue(dir, config, {})).toContain('cannot be read');
    }
  });

  test('reachesHost judges a forge other than the campaign its own', () => {
    expect(reachesHost(PRO, 'github.com')).toBe(false);
    expect(reachesHost({ profile: 'pro' }, 'github.com')).toBe(true);
    expect(reachesHost({}, 'github.com')).toBe(true);
    const both = { boundary: { forge_hosts: ['github.com', 'forge.work.example'] } };
    expect(reachesHost(both, 'github.com', {})).toBe(true);
    for (const env of [{ GH_HOST: 'forge.work.example' }, { GH_REPO: 'forge.work.example/acme/widgets' }]) {
      expect(reachesHost(both, 'github.com', env)).toBe(false);
      expect(reachesHost({}, 'github.com', env)).toBe(true);
    }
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
    const link = path.join(makeTempDir('boundary-link'), 'to-shared');
    roots.push(path.dirname(link));
    fs.symlinkSync(shared, link, 'junction');
    expect(separation([pro({ scratchpad_dir: shared }), perso({ scratchpad_dir: path.join(link, 'not', 'yet') })])).toEqual(['a perso and a pro campaign share a worktree root (scratchpad_dir), or one contains the other']);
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

test('campaignDirOf finds the campaign of a queue copy and of a linked worktree', () => {
  const dir = pro();
  const checkout = path.dirname(dir);
  const copy = makeTempDir('boundary-copy');
  const linked = path.join(copy, 'wt');
  roots.push(copy);
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.example', ...args], { cwd: checkout });
  git('commit', '--quiet', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '--quiet', linked);
  expect(campaignDirOf(checkout, path.join(dir, 'queue.json'))).toBe(dir);
  expect(campaignDirOf(checkout, path.join(copy, 'queue.json'))).toBe(dir);
  fs.mkdirSync(path.join(linked, 'sub'));
  for (const inside of [linked, path.join(linked, 'sub')]) expect(fs.realpathSync(campaignDirOf(inside))).toBe(fs.realpathSync(dir));
  expect(campaignDirOf(copy)).toBe(path.join(copy, '.blackhole'));
});

test('campaignDirOf finds the campaign of a submodule and of a worktree beside a bare repository', () => {
  const root = fs.realpathSync(makeTempDir('boundary-layouts'));
  roots.push(root);
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.example', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const state = (checkout: string): string => {
    const dir = path.join(checkout, '.blackhole');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'config.json'), '{}');
    return dir;
  };
  const [source, outer, bare] = ['source', 'outer', 'bare.git'].map((name) => path.join(root, name));
  for (const dir of [source, outer]) {
    fs.mkdirSync(dir);
    git(dir, 'init', '--quiet');
    git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'x');
  }
  git(outer, 'submodule', '--quiet', 'add', source, 'sub');
  const sub = path.join(outer, 'sub');
  const inner = state(sub);
  git(sub, 'worktree', 'add', '--quiet', path.join(root, 'sub-linked'));
  expect(campaignDirOf(path.join(root, 'sub-linked'))).toBe(inner);

  // The superproject's host list holds the submodule, with and without a campaign of its own.
  const outerDir = path.join(outer, '.blackhole');
  fs.mkdirSync(outerDir);
  fs.writeFileSync(path.join(outerDir, 'config.json'), JSON.stringify({ boundary: { forge_hosts: ['forge.work.example'] } }));
  git(sub, 'remote', 'set-url', 'origin', 'https://forge.home.example/a/b.git');
  const guards = [() => guardCheckout(sub, {}, {}), () => guardCheckout(path.join(root, 'sub-linked'), {}, {}), () => guardForge(inner, undefined, {})];
  for (const guard of guards) expect(guard).toThrow('"forge.home.example"');
  fs.rmSync(inner, { recursive: true });
  for (const guard of guards) expect(guard).toThrow('"forge.home.example"');
  expect(campaignDirOf(sub)).toBe(inner);
  git(sub, 'remote', 'set-url', 'origin', 'https://forge.work.example/a/b.git');
  const env: NodeJS.ProcessEnv = {};
  guardCheckout(sub, {}, env);
  expect(env).toEqual({ GH_HOST: 'forge.work.example' });

  git(root, 'clone', '--quiet', '--bare', source, bare);
  git(bare, 'worktree', 'add', '--quiet', '-b', 'one', path.join(root, 'one'));
  git(bare, 'worktree', 'add', '--quiet', '-b', 'two', path.join(root, 'two'));
  const first = state(path.join(root, 'one'));
  expect(campaignDirOf(path.join(root, 'two'))).toBe(first);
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

  test('uses the first address with a host, and the web address of that host before its SSH one', () => {
    const dir = at('github', 'https://forge.work.example:8443/acme/widgets.git');
    const remote = (...args: string[]) => spawnSync('git', ['remote', ...args], { cwd: path.dirname(dir) });
    remote('set-url', '--push', 'origin', 'ssh://git@forge.work.example:2222/acme/widgets.git');
    expect(pinnedEnv(dir)).toEqual({ GH_HOST: 'forge.work.example:8443' });
    remote('set-url', 'origin', path.dirname(dir));
    expect(pinnedEnv(dir)).toEqual({ GH_HOST: 'forge.work.example' });
    remote('set-url', '--push', 'origin', 'https://forge.work.example:8443/acme/widgets.git');
    expect(pinnedEnv(dir)).toEqual({ GH_HOST: 'forge.work.example:8443' });
  });

  test('the SSH and the web address of one host are one instance, and the web port is kept', () => {
    const web = at('github', 'https://forge.work.example:8443/acme/widgets.git');
    const ssh = at('github', 'git@forge.work.example:acme/widgets.git');
    for (const order of [[web, ssh, web], [ssh, web, ssh]]) {
      const env: NodeJS.ProcessEnv = {};
      for (const dir of order) guardForge(dir, undefined, env);
      expect(env).toEqual({ GH_HOST: 'forge.work.example:8443' });
    }
    const env: NodeJS.ProcessEnv = {};
    guardForge(web, undefined, env);
    expect(() => guardForge(at('github', 'https://forge.work.example:9443/a/b.git'), undefined, env)).toThrow('run it once per campaign');
  });

  test('an SSH address does not send another project to the web port of the first one', () => {
    const web = at('github', 'http://10.20.30.40:8888/o/a.git', '10.20.30.40');
    const ssh = at('github', 'git@10.20.30.40:o/b.git', '10.20.30.40');
    for (const order of [[web, ssh], [ssh, web]]) {
      const env: NodeJS.ProcessEnv = {};
      guardForge(order[0], undefined, env);
      expect(() => guardForge(order[1], undefined, env)).toThrow('run it once per campaign');
    }
  });

  test('a listed private address passes with and without a port', () => {
    for (const host of ['10.20.30.40', '192.168.7.7', '172.16.0.9', '[fd00::10]']) {
      for (const [entry, origin] of [[host, `http://${host}:3000/o/a.git`], [host, `https://${host}/o/a.git`], [host, `ssh://git@${host}:2222/o/a.git`], [`${host}:3000`, `http://${host}:3000/o/a.git`]]) {
        expect(() => pinnedEnv(at('github', origin, entry))).not.toThrow();
      }
    }
  });

  test('pins the CLI of the forge the config names, as the adapter does, and else that of the origin', () => {
    const origin = 'https://gitlab.work.example/acme/widgets.git';
    const pinned = (forge?: unknown) => pinnedEnv(campaign({ repo: 'acme/widgets', ...(forge === undefined ? {} : { forge }), boundary: { forge_hosts: ['gitlab.work.example'] } }, origin));
    expect(pinned('github')).toEqual({ GH_HOST: 'gitlab.work.example' });
    expect(pinned('sourcehut')).toEqual({ GH_HOST: 'gitlab.work.example' });
    expect(pinned()).toEqual({ GITLAB_HOST: 'gitlab.work.example' });
  });

  test('for Gitea an origin that gt cannot read an instance from is pinned without a token too', () => {
    expect(pinnedEnv(at('gitea', 'http://forge.work.example:3000/widgets.git'))).toEqual({ GITEA_CLI_HOST: 'http://forge.work.example:3000' });
    expect(pinnedEnv(at('gitea', 'https://gitlab.work.example/acme/widgets.git', 'gitlab.work.example'))).toEqual({ GITEA_CLI_HOST: 'https://gitlab.work.example' });
  });

  test('for Gitea only a token that names no host needs it', () => {
    const dir = at('gitea', 'http://forge.work.example:3000/acme/widgets.git');
    expect(pinnedEnv(dir)).toEqual({});
    expect(pinnedEnv(dir, { GITEA_TOKEN: 't' })).toEqual({ GITEA_TOKEN: 't', GITEA_CLI_HOST: 'http://forge.work.example:3000' });
    expect(pinnedEnv(dir, { GITEA_TOKEN: 't', GITEA_SERVER_URL: 'x' })).not.toHaveProperty('GITEA_CLI_HOST');
    expect(pinnedEnv(at('gitea', 'https://forge.work.example/gitea/acme/widgets.git'), { GITEA_TOKEN: 't' })).toMatchObject({ GITEA_CLI_HOST: 'https://forge.work.example/gitea' });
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

describe('guardForge with the call it is for', () => {
  const HOSTS = { forge_hosts: ['forge.work.example', '10.20.30.40'] };
  const bounded = (origin = 'https://forge.work.example/acme/widgets.git') => campaign({ repo: 'acme/widgets', boundary: HOSTS }, origin);
  const plain = (origin: string) => {
    const root = makeTempDir('boundary-plain');
    roots.push(root);
    spawnSync('git', ['init', '--quiet'], { cwd: root });
    spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: root });
    return root;
  };

  test('the checkout, the remote and the repository of the call are checked too', () => {
    const dir = bounded();
    const away = plain('https://forge.home.example/a/b.git');
    expect(() => guardForge(dir, undefined, {}, { checkout: away })).toThrow('"forge.home.example"');
    expect(() => guardForge(dir, undefined, {}, { checkout: plain('http://10.20.30.40:3000/a/b.git') })).not.toThrow();
    expect(() => guardForge(dir, undefined, {}, { repo: 'forge.home.example/a/b' })).toThrow('"forge.home.example"');
    expect(() => guardForge(dir, undefined, {}, { remote: 'https://forge.home.example/a/b.git' })).toThrow('"forge.home.example"');
    spawnSync('git', ['remote', 'add', 'mirror', 'git@forge.home.example:a/b.git'], { cwd: path.dirname(dir) });
    expect(() => guardForge(dir, undefined, {}, { remote: 'mirror' })).toThrow('"forge.home.example"');
    expect(() => guardForge(dir, undefined, {}, { remote: 'origin' })).not.toThrow();
  });

  test('a call to another forge than the campaign its own is pinned with the variable of that CLI', () => {
    const env: NodeJS.ProcessEnv = {};
    guardForge(bounded(), undefined, env, { forge: 'gitlab' });
    expect(env).toEqual({ GITLAB_HOST: 'forge.work.example' });
    expect(() => guardForge(bounded(), undefined, { GL_HOST: 'forge.home.example' }, { forge: 'gitlab' })).toThrow('"forge.home.example"');
  });

  test('guardCheckout holds every campaign of the queue and of the checkout', () => {
    const dir = bounded();
    const queue = path.join(dir, 'queue.json');
    const env: NodeJS.ProcessEnv = {};
    guardCheckout(path.dirname(dir), { queue }, env);
    expect(env).toEqual({ GH_HOST: 'forge.work.example' });
    expect(() => guardCheckout(plain('https://forge.home.example/a/b.git'), { queue }, {})).toThrow('"forge.home.example"');
    const open = campaign({ repo: 'a/b' }, 'https://forge.home.example/a/b.git');
    expect(() => guardCheckout(path.dirname(dir), { queue: path.join(open, 'queue.json') }, {})).toThrow('different domains');
    expect(() => guardCheckout(path.dirname(open), { queue }, {})).toThrow('different domains');
    const second = campaign({ repo: 'a/b', boundary: { forge_hosts: ['two.work.example'] } }, 'https://two.work.example/a/b.git');
    expect(() => guardCheckout(path.dirname(dir), { queue: path.join(second, 'queue.json') }, {})).toThrow('is not an allowed forge host');
  });

  test('guardCheckout finds the campaign from a linked worktree, and refuses nothing without one', () => {
    const dir = bounded();
    const checkout = path.dirname(dir);
    const linked = path.join(makeTempDir('boundary-linked'), 'wt');
    roots.push(path.dirname(linked));
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.example', ...args], { cwd: checkout });
    git('commit', '--quiet', '--allow-empty', '-m', 'x');
    git('worktree', 'add', '--quiet', linked);
    const env: NodeJS.ProcessEnv = {};
    guardCheckout(linked, { queue: path.join(dir, 'queue.json') }, env);
    expect(env).toEqual({ GH_HOST: 'forge.work.example' });
    git('remote', 'set-url', 'origin', 'https://forge.home.example/a/b.git');
    expect(() => guardCheckout(linked, {}, {})).toThrow('"forge.home.example"');
    // A repository of another owner: git refuses it, the campaign is still found.
    const owner = process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
    process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
    try {
      expect(() => guardCheckout(linked, {}, {})).toThrow('boundary.forge_hosts');
    } finally {
      if (owner === undefined) delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
      else process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = owner;
    }
    expect(() => guardCheckout(plain('https://forge.home.example/a/b.git'), {}, {})).not.toThrow();
  });
});

describe('argsIssue', () => {
  const issue = (cli: string, args: string[], repo = 'acme/widgets') => {
    const config = { repo, boundary: { forge_hosts: ['forge.work.example', '10.20.30.40', '[fd00::10]'] } };
    return argsIssue(campaign(config, `https://forge.work.example/${repo}.git`), config, cli, args);
  };
  const refused = expect.stringContaining('is not an allowed forge host');

  test.each(['gh', 'glab', 'gt'])('every form that gives %s another host is refused, and the same form with a listed host passes', (cli) => {
    const host = cli === 'gt' ? '--host' : '--hostname';
    const forms = (h: string): string[][] => [
      ['-R', `${h}/o/n`], [`-R${h}/o/n`], [`-R=${h}/o/n`], [`-wR${h}/o/n`], ['-wR', `${h}/o/n`],
      ['--repo', `${h}/o/n`], [`--repo=${h}/o/n`], ['--repo', `https://${h}/o/n`], ['-R', `git@${h}:o/n.git`], [`--repo=ssh://git@${h}:22/o/n`],
      [host, h], [`${host}=${h}`], [host, `https://${h}/`],
      [`https://${h}/o/n/issues/1`], [`git@${h}:o/n.git`], [`${h}/o/n`], ['--draft', `https://${h}/o/n/pull/1`],
    ];
    for (const form of forms('forge.home.example')) expect({ form, issue: issue(cli, ['issue', 'list', ...form]) }).toEqual({ form, issue: refused });
    for (const listed of ['forge.work.example', '10.20.30.40', '[fd00::10]']) {
      for (const form of forms(listed)) expect({ form, issue: issue(cli, ['issue', 'list', ...form]) }).toEqual({ form, issue: null });
    }
    expect(issue(cli, ['issue', 'list', '-R', '10.20.30.40:3000/o/n'])).toBeNull();
    expect(issue(cli, ['issue', 'list', '-R', '10.20.30.41:3000/o/n'])).toContain('"10.20.30.41:3000"');
  });

  test('text that holds an address is no address', () => {
    for (const args of [['--body', 'https://forge.home.example/o/n'], ['-b', 'see git@forge.home.example:o/n'], ['--title=https://forge.home.example'], ['-t', 'a.b/c/d'], ['--search', 'label:bug sort:created'], ['--head', 'me:branch'], ['--body-file', '/srv/a.b/c/d.md']]) {
      expect({ args, issue: issue('gh', ['issue', 'create', ...args]) }).toEqual({ args, issue: null });
    }
    expect(issue('gh', ['issue', 'list', '-R', 'acme/other', '--label', 'type: bug'])).toBeNull();
  });

  test('glab: a nested group is no host, a dotted one only when it is the campaign its own', () => {
    expect(issue('glab', ['issue', 'list', '-R', 'group/sub/project'])).toBeNull();
    expect(issue('glab', ['issue', 'list', '-R', 'my.group/sub/project'], 'my.group/sub/project')).toBeNull();
    expect(issue('glab', ['issue', 'list', '-R', 'My.Group/sub/project'], 'my.group/sub/project')).toBeNull();
    expect(issue('glab', ['issue', 'list', '-R', 'my.group/sub/project'])).toEqual(refused);
    expect(issue('glab', ['issue', 'list', '-R', 'intranet/group/sub/project'])).toEqual(refused);
  });

  test.each(['gh', 'glab', 'gt'])('%s: a host without a dot is a host', (cli) => {
    for (const h of ['localhost:9999', 'LOCALHOST:9999', 'intranet:3000']) {
      for (const form of [['-R', `${h}/o/n`], [`--repo=${h}/o/n`], [`${h}/o/n`]]) expect({ form, issue: issue(cli, ['issue', 'list', ...form]) }).toEqual({ form, issue: refused });
    }
    if (cli !== 'glab') expect(issue(cli, ['issue', 'list', '-R', 'intranet/o/n'])).toEqual(refused);
    const config = { repo: 'acme/widgets', boundary: { forge_hosts: ['intranet'] } };
    expect(argsIssue(campaign(config, 'http://intranet:3000/acme/widgets.git'), config, cli, ['issue', 'list', '-R', 'intranet:3000/o/n'])).toBeNull();
  });

  test.each(['gh', 'glab', 'gt'])('%s: only issue list and issue create run for a campaign that lists its hosts', (cli) => {
    const only = expect.stringContaining(`only "${cli} issue list" and "${cli} issue create"`);
    for (const args of [['alias', 'set', 'x', 'issue list -R forge.home.example/o/n'], ['x'], ['extension', 'install', 'o/gh-x'], ['config', 'set', 'editor', 'x'], ['api', 'user'], ['repo', 'view'], ['issue', 'view', '1'], ['issue list'], ['-R', 'o/n', 'issue', 'list'], ['pr', 'list'], []]) {
      expect({ args, issue: issue(cli, args) }).toEqual({ args, issue: only });
    }
    expect(argsIssue(campaign({}, null), {}, cli, ['alias', 'list'])).toBeNull();
  });

  test('gt: another checkout or remote is refused, and nothing is without a declared host', () => {
    for (const flag of ['--cwd', '--cwd=/srv/other', '--remote', '--remote=mirror']) expect(issue('gt', ['issue', 'list', flag])).toContain('run the command in the campaign');
    const config = { repo: 'acme/widgets' };
    expect(argsIssue(campaign(config, null), config, 'gh', ['-R', 'forge.home.example/o/n'])).toBeNull();
  });
});

test('separation sees one repository under two address forms, a host with and without its port, and the default worktree root', () => {
  const b = (over: Config) => ({ boundary: { ...(PERSO.boundary as Config), ...over } });
  expect(separation([pro(), perso({}, 'https://FORGE.work.example/acme/widgets')])).toContain('a perso and a pro campaign share one repository');
  expect(separation([pro(), perso(b({ forge_accounts: ['work-login'], forge_hosts: ['forge.work.example:443'] }))])).toContain('boundary.forge_accounts: a forge login on the same host is allowed in both domains');
  expect(separation([pro(), perso({ repo: 'acme/widgets' })])).toEqual(['a perso and a pro campaign share a worktree root (scratchpad_dir), or one contains the other']);
});

// Exports of the forge modules that call no forge. Any other import from them, a new one included, needs a guard.
const PURE = new Set([
  'approvalGap', 'campaignSlug', 'decideNativeStack', 'dedupeRefs', 'formatStateMarker', 'getGhConcurrencyLimit', 'giteaApiSlug', 'guardNativeMember', 'headArrivalPath',
  'headArrivalTime', 'isNotFound', 'isPhaseLabel', 'isUnavailable', 'latestClosingPrActivity', 'mapRestCheckRun', 'mapRestIssue', 'mapRestStatus', 'mapStackMergeAfter',
  'mergeAfterFromStackNative', 'ownerGateConfig', 'parentFromSnapshot', 'parseFoldMarker', 'phaseLabelFor', 'qualifiedRepo', 'readAgentWait', 'readRecordedStackApi', 'refKey',
  'repoSlugFromOrigin', 'suiteProducers', 'summarizeAgentWait', 'useNativeStack',
]);
const CONSTANT = /^[A-Z][A-Z_]+$/;
// Git calls that carry campaign data to a remote: they need the guard as much as a forge call.
const GIT_DATA = new Set(['gitClaimStore', 'pullState', 'publishDecideState', 'pushRecovered', 'pushState', 'sweepMergedBranches']);

// Files that reach a forge without a guard of their own. The callers of a `lib/` file here are checked like callers of a forge module.
const UNGUARDED: Record<string, string> = {
  'cancel-stale-queued-runs.ts': 'takes a repository name',
  'gh-budget.ts': 'reads the rate limit of the login, no repository',
  'pr-update-branch.ts': 'takes a repository name',
  'release-cadence.ts': 'the repository of the checkout, for its maintainer',
  'release.ts': 'the repository of the checkout, for its maintainer',
  'doctor.ts': 'reads the login state, no repository',
  'mercure-drift-issue.ts': 'checks the host of the plugin repository with reachesHost',
  'lib/agent-wait.ts': 'its callers guard',
  'lib/campaign-status/owner-gate.ts': 'its callers guard',
  'lib/doc-lifecycle-apply.ts': 'its callers guard',
  'lib/forge-doctor.ts': 'its callers guard',
  'lib/merge-gate/pr-readiness.ts': 'its callers guard',
  'lib/native-stack.ts': 'its callers guard',
  'lib/pareto-score.ts': 'its callers guard',
  'lib/release-gate-io.ts': 'its callers guard',
};

test('every file that can reach a forge guards it first, or is listed with its reason', () => {
  const scripts = path.resolve(import.meta.dir, '..');
  const isForgeModule = (file: string) => /^lib\/forge-adapter\/(?!for-campaign)/.test(file) || (file.startsWith('lib/') && file in UNGUARDED);
  const found = [...new Bun.Glob('**/*.ts').scanSync(scripts)].map((f) => f.replaceAll('\\', '/')).filter((file) => {
    if (/\.test\.ts$|-fake\.ts$|test-fixtures|^lib\/forge-adapter\//.test(file)) return false;
    const text = fs.readFileSync(path.join(scripts, file), 'utf-8');
    const imported = (names: string): string[] =>
      (names.startsWith('{') ? names.slice(1, -1).split(',') : [names]).map((n) => n.trim()).filter((n) => n && !n.startsWith('type ')).map((n) => n.split(' ')[0]);
    const imports = [...text.matchAll(/\bimport\s+(type\s+)?([^;'"]*?)\s+from\s+'(\.[^']+)'/g)].filter(([, type]) => !type);
    const isGuarded = /\b(guardForge|guardCheckout|adapterForCampaign)\(/.test(text);
    const wrapsGitData = [...GIT_DATA].some((n) => new RegExp(`export (?:const|(?:async )?function) ${n}\\b`).test(text));
    // These need no pinned forge CLI, so the check of `assertBoundary` is enough for them.
    if (!isGuarded && !wrapsGitData && !text.includes('assertBoundary(') && imports.some(([, , names]) => imported(names).some((n) => GIT_DATA.has(n)))) return true;
    const reaches = imports.some(([, , names, from]) => isForgeModule(path.posix.join(path.posix.dirname(file), from)) && imported(names).some((n) => !PURE.has(n) && !CONSTANT.test(n)))
      || [...text.matchAll(/\bimport\('(\.[^']+)'\)/g)].some(([, from]) => isForgeModule(path.posix.join(path.posix.dirname(file), from)));
    return reaches && !isGuarded;
  });
  expect(found.sort()).toEqual(Object.keys(UNGUARDED).sort());
});

describe('the list of the main checkout holds in every layout of git', () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.example', ...args], { cwd, encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  /** A main checkout that lists one host, and a linked worktree whose own campaign lists none and whose repository is elsewhere. */
  const layout = () => {
    const base = fs.realpathSync(makeTempDir('boundary-gitfile'));
    roots.push(base);
    const [main, linked, other] = ['main', 'linked', 'other'].map((name) => path.join(base, name));
    for (const dir of [main, other]) {
      fs.mkdirSync(dir);
      git(dir, 'init', '--quiet');
      git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'x');
    }
    git(main, 'remote', 'add', 'origin', 'https://10.20.30.40:3000/a/b.git');
    git(main, 'worktree', 'add', '--quiet', linked);
    const state = (dir: string, config: Config): string => {
      const at = path.join(dir, '.blackhole');
      fs.mkdirSync(at, { recursive: true });
      fs.writeFileSync(path.join(at, 'config.json'), JSON.stringify(config));
      return at;
    };
    state(main, { boundary: { forge_hosts: ['10.20.30.40'] } });
    const config = { repo: 'a/b', forge: 'github' };
    return { base, main, linked, other, state, dir: state(linked, config), config };
  };
  const off = { repo: '127.0.0.2:9999/o/p' };
  const gitdir = (l: { main: string }) => path.join(l.main, '.git', 'worktrees', 'linked');

  test('a sound linked worktree is held by it, with an absolute or a relative gitdir, and a private address on it passes', () => {
    const l = layout();
    for (const target of [gitdir(l), path.relative(l.linked, gitdir(l))]) {
      fs.writeFileSync(path.join(l.linked, '.git'), `gitdir: ${target}\n`);
      expect(() => guardForge(l.dir, undefined, {}, off)).toThrow('"127.0.0.2:9999" is not an allowed forge host');
      expect(argsIssue(l.dir, l.config, 'gh', ['issue', 'list', '-R', off.repo])).toContain('"127.0.0.2:9999"');
      expect(argsIssue(l.dir, l.config, 'gh', ['issue', 'list', '-R', '10.20.30.40:3000/a/b'])).toBeNull();
      const env: NodeJS.ProcessEnv = {};
      guardForge(l.dir, undefined, env);
      expect(env).toEqual({ GH_HOST: '10.20.30.40:3000' });
    }
  });

  test.each<[string, (l: ReturnType<typeof layout>) => void, string]>([
    ['is garbage', (l) => fs.writeFileSync(path.join(l.linked, '.git'), 'garbage\n'), 'names no git directory'],
    ['is empty', (l) => fs.writeFileSync(path.join(l.linked, '.git'), ''), 'names no git directory'],
    ['names no path', (l) => fs.writeFileSync(path.join(l.linked, '.git'), 'gitdir:\n'), 'names no git directory'],
    ['names a directory that is gone', (l) => fs.rmSync(gitdir(l), { recursive: true }), 'names a git directory that is gone'],
    ['names one that lost its link to the main checkout', (l) => fs.rmSync(path.join(gitdir(l), 'commondir')), 'gone or incomplete'],
    ['names one that shares another repository', (l) => fs.writeFileSync(path.join(gitdir(l), 'commondir'), `${path.join(l.other, '.git')}\n`), 'names another repository'],
    ['names one that shares a repository that is gone', (l) => fs.writeFileSync(path.join(gitdir(l), 'commondir'), '../../gone\n'), 'gone or incomplete'],
  ])('a worktree whose .git file %s is refused, not read as a checkout of its own', (_name, damage, why) => {
    const l = layout();
    damage(l);
    for (const call of [() => guardForge(l.dir, undefined, {}, off), () => argsIssue(l.dir, l.config, 'gh', ['issue', 'list', '-R', off.repo]), () => guardCheckout(l.linked, {}, {})]) {
      expect(call).toThrow(why);
      expect(call).toThrow('its boundary are unknown');
    }
  });

  const offList = '"127.0.0.2:9999" is not an allowed forge host';
  /** Runs `fn` with variables set for the git calls of the guard. */
  const withEnv = (vars: Record<string, string>, fn: () => void) => {
    const before = Object.keys(vars).map((key) => [key, process.env[key]] as const);
    Object.assign(process.env, vars);
    try {
      fn();
    } finally {
      for (const [key, value] of before) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };

  test('a .git directory that is no repository hides the checkout around it no more than it does from git', () => {
    const l = layout();
    const inner = path.join(l.main, 'inner');
    fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
    const dir = l.state(inner, l.config);
    expect(() => guardForge(dir, undefined, {}, off)).toThrow(offList);
    const files: [string, string][] = [['HEAD', 'junk\n'], ['commondir', '.\n'], ['objects/x', ''], ['HEAD', 'ref: refs/heads/main\n']];
    for (const [name, content] of files) {
      fs.mkdirSync(path.dirname(path.join(inner, '.git', name)), { recursive: true });
      fs.writeFileSync(path.join(inner, '.git', name), content);
      expect(() => guardForge(dir, undefined, {}, off)).toThrow(offList);
    }
  });

  test('a detached checkout and one with a file in place of the campaign directory work', () => {
    const l = layout();
    git(l.main, 'checkout', '--quiet', '--detach');
    expect(() => guardForge(l.dir, undefined, {}, off)).toThrow(offList);
    fs.writeFileSync(path.join(l.other, '.blackhole'), '');
    expect(() => guardCheckout(l.other, {}, {})).not.toThrow();
  });

  test('worktrees of a bare repository share a list also when it is named .git, and what lies broken beside them refuses none', () => {
    const l = layout();
    const [dotGit, named] = [path.join(l.base, 'c', '.git'), path.join(l.base, 'd', 'r.git')];
    for (const bare of [dotGit, named]) {
      const tree = (name: string): string => path.join(l.base, `${path.basename(path.dirname(bare))}-${name}`);
      git(l.base, 'clone', '--quiet', '--bare', l.other, bare);
      for (const name of ['one', 'two']) git(bare, 'worktree', 'add', '--quiet', '-b', name, tree(name));
      git(bare, 'worktree', 'add', '--quiet', '-b', 'lost', path.join(tree('par'), 'lost'));
      fs.rmSync(tree('par'), { recursive: true });
      fs.writeFileSync(tree('par'), '');
      if (bare === named) fs.writeFileSync(path.join(l.base, 'd', '.git'), 'junk\n');
      const dir = l.state(tree('two'), l.config);
      expect(() => guardForge(dir, undefined, {}, off)).not.toThrow();
      l.state(tree('one'), { boundary: { forge_hosts: ['10.20.30.40'] } });
      expect(() => guardForge(dir, undefined, {}, off)).toThrow(offList);
    }
  });

  test.skipIf(process.platform === 'win32')('a checkout whose .git, or the config in it, is that of another one is a worktree of it', () => {
    const l = layout();
    const shared = path.join(l.main, '.git');
    const twin = path.join(l.base, 'twin');
    fs.mkdirSync(twin);
    fs.symlinkSync(shared, path.join(twin, '.git'));
    expect(() => guardForge(l.state(twin, l.config), undefined, {}, off)).toThrow(offList);

    // What the git-new-workdir script makes.
    const workdir = path.join(l.base, 'workdir');
    fs.mkdirSync(path.join(workdir, '.git'), { recursive: true });
    for (const name of ['config', 'objects', 'refs']) fs.symlinkSync(path.join(shared, name), path.join(workdir, '.git', name));
    fs.copyFileSync(path.join(shared, 'HEAD'), path.join(workdir, '.git', 'HEAD'));
    expect(() => guardForge(l.state(workdir, l.config), undefined, {}, off)).toThrow(offList);

    const pointed = path.join(l.base, 'pointed');
    fs.mkdirSync(path.join(pointed, '.git'), { recursive: true });
    fs.copyFileSync(path.join(shared, 'HEAD'), path.join(pointed, '.git', 'HEAD'));
    fs.writeFileSync(path.join(pointed, '.git', 'commondir'), `${shared}\n`);
    expect(() => guardForge(l.state(pointed, l.config), undefined, {}, off)).toThrow(offList);
  });

  test.skipIf(process.platform === 'win32')('a checkout reached through a link is the one the link leads to', () => {
    const l = layout();
    git(l.main, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', l.other, 'sub');
    const sub = path.join(l.main, 'sub');
    l.state(sub, l.config);
    fs.writeFileSync(path.join(l.linked, '.git'), `gitdir: ${path.relative(l.linked, gitdir(l))}\n`);
    fs.mkdirSync(path.join(l.main, 'plain'));
    l.state(path.join(l.main, 'plain'), l.config);
    fs.mkdirSync(path.join(l.base, 'deep', 'er'), { recursive: true });
    for (const [name, target] of Object.entries({ sub, linked: l.linked, plain: path.join(l.main, 'plain') })) {
      const link = path.join(l.base, 'deep', 'er', name);
      fs.symlinkSync(target, link);
      expect(() => guardForge(path.join(link, '.blackhole'), undefined, {}, off)).toThrow(offList);
    }
  });

  test('a worktree of a bare repository inside another checkout works where git reads a bare one only when named', () => {
    const l = layout();
    const project = path.join(l.main, 'project');
    git(l.base, 'clone', '--quiet', '--bare', l.other, path.join(project, '.bare'));
    fs.writeFileSync(path.join(project, '.git'), 'gitdir: ./.bare\n');
    const tree = path.join(project, 'tree');
    git(path.join(project, '.bare'), 'worktree', 'add', '--quiet', '-b', 'tree', tree);
    const dir = l.state(tree, l.config);
    withEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.bareRepository', GIT_CONFIG_VALUE_0: 'explicit' }, () => {
      expect(() => guardForge(dir, undefined, {}, off)).not.toThrow();
      // The directory that holds the bare repository is one of its checkouts.
      l.state(project, { boundary: { forge_hosts: ['10.20.30.40'] } });
      expect(() => guardForge(dir, undefined, {}, off)).toThrow(offList);
    });
  });

  test('a repository of another owner inside a checkout works, and is held by the list around it', () => {
    const l = layout();
    for (const [outer, refused] of [[l.other, false], [l.main, true]] as const) {
      const inner = path.join(outer, 'inner');
      git(outer, 'init', '--quiet', inner);
      const dir = l.state(inner, l.config);
      // Without the settings of the machine, which may trust every directory.
      withEnv({ GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, () => {
        const call = expect(() => guardForge(dir, undefined, {}, off));
        if (refused) call.toThrow(offList);
        else call.not.toThrow();
      });
    }
  });

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a campaign that cannot be read is refused, not taken for none', () => {
    const l = layout();
    const state = path.join(l.main, '.blackhole');
    fs.chmodSync(state, 0o000);
    try {
      expect(() => guardForge(l.dir, undefined, {}, off)).toThrow('EACCES');
    } finally {
      fs.chmodSync(state, 0o700);
    }
    fs.rmSync(path.join(state, 'config.json'));
    fs.symlinkSync(path.join(l.base, 'nowhere.json'), path.join(state, 'config.json'));
    expect(() => guardForge(l.dir, undefined, {}, off)).toThrow('config.json');
  });

  test('a checkout with its git directory elsewhere works, and a bare repository keeps a list whose sibling was deleted', () => {
    const l = layout();
    const apart = path.join(l.base, 'apart');
    git(l.base, 'init', '--quiet', '--separate-git-dir', path.join(l.base, 'store'), apart);
    guardForge(l.state(apart, l.config), undefined, {}, off);

    const bare = path.join(l.main, 'bare.git');
    git(l.base, 'clone', '--quiet', '--bare', l.other, bare);
    const [one, two, gone] = ['one', 'two', 'gone'].map((name) => path.join(l.base, name));
    for (const [n, dir] of [one, two, gone].entries()) git(bare, 'worktree', 'add', '--quiet', '-b', `b${n}`, dir);
    fs.rmSync(gone, { recursive: true });
    l.state(one, { boundary: { forge_hosts: ['10.20.30.40'] } });
    expect(() => guardForge(l.state(two, l.config), undefined, {}, off)).toThrow('"127.0.0.2:9999" is not an allowed forge host');
  });
});

test('a config that holds no object is unreadable, not a campaign without a boundary', () => {
  for (const content of ['[]', '"x"', 'null', '3']) {
    const dir = campaign({}, 'https://forge.home.example/a/b.git');
    fs.writeFileSync(path.join(dir, 'config.json'), content);
    expect(() => guardForge(dir, undefined, {})).toThrow('expected an object');
    expect(() => guardForge(dir, { repo: 'a/b' }, {})).toThrow('expected an object');
  }
});
