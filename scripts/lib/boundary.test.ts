import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { aiAccountIssue, assertBoundary, forgeHosts, hostIssue, loginIssue, mixIssue, offlineIssues, reachesHost, separationIssues, sharedRepoName } from './boundary.ts';
import { makeTempDir } from './fs.ts';
import { readBoundary } from './profile.ts';

type Config = Record<string, unknown>;
const roots: string[] = [];
afterEach(() => { for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const PRO: Config = { repo: 'acme/widgets', forge: 'gitea', profile: 'hybride', boundary: { domain: 'pro', forge_hosts: ['forge.work.example'], forge_accounts: ['work-login'], ai_accounts: ['work'] } };
const PERSO: Config = { repo: 'jo/garden', forge: 'github', profile: 'hybride', boundary: { domain: 'perso', forge_hosts: ['forge.home.example'], forge_accounts: ['jo'], ai_accounts: ['home'] } };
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
    expect(separationIssues([pro(), perso()])).toEqual([]);
  });

  test('a shared AI account, forge login, repository, worktree directory or checkout is reported', () => {
    const b = (over: Config) => ({ boundary: { ...(PERSO.boundary as Config), ...over } });
    expect(separationIssues([pro(), perso(b({ ai_accounts: ['home', 'work'] }))])).toEqual(['boundary.ai_accounts: an AI account is allowed in both domains']);
    expect(separationIssues([pro(), perso(b({ forge_accounts: ['WORK-login'] }))])).toEqual([]);
    expect(separationIssues([pro(), perso(b({ forge_accounts: ['WORK-login'], forge_hosts: ['forge.work.example'] }))])).toEqual(['boundary.forge_accounts: a forge login on the same host is allowed in both domains']);
    expect(separationIssues([pro(), perso({}, 'ssh://git@forge.work.example:2222/acme/widgets.git')])).toEqual(['a perso and a pro campaign share one repository']);
    const shared = makeTempDir('boundary-wt');
    roots.push(shared);
    expect(separationIssues([pro({ scratchpad_dir: shared }), perso({ scratchpad_dir: path.join(shared, 'in') })])).toEqual(['a perso and a pro campaign share a scratchpad_dir, or one contains the other']);
    const outer = pro();
    const inner = campaign(PERSO, 'https://forge.home.example/jo/garden.git', fs.mkdtempSync(path.join(path.dirname(outer), 'nested-')));
    expect(separationIssues([outer, inner])).toEqual(['a perso and a pro campaign share a checkout, or one contains the other']);
  });

  test('what is not declared cannot be shown separate', () => {
    expect(separationIssues([pro(), campaign({ repo: 'jo/garden' }, null)])).toEqual(['a campaign declares no domain, so nothing separates it from the others']);
    expect(separationIssues([pro(), campaign({ repo: 'jo/garden', profile: 'perso' }, null)])).toHaveLength(3);
  });
});

test('a campaign with a boundary leaves no repository name in a shared file', () => {
  expect(sharedRepoName({}, 'acme/widgets')).toBe('acme/widgets');
  expect(sharedRepoName(PRO, 'acme/widgets')).toMatch(/^private-[0-9a-f]{12}$/);
  expect(sharedRepoName(PRO, 'acme/widgets')).toBe(sharedRepoName(PRO, 'acme/widgets'));
});
