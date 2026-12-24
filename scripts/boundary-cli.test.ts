import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { systemPublisher } from './campaign-record.ts';
import { makeTempDir } from './lib/fs.ts';
import { GH_CMD_STUB_UNRESOLVED, writeBunCliStub } from './lib/test-fixtures.ts';

// The scripts that take a checkout, a queue, a remote or a repository beside the campaign directory: none may start a forge CLI
// or send campaign data when what they are given is on a host the boundary leaves out.

const root = makeTempDir('boundary-cli');
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const bin = path.join(root, 'bin');
const called = path.join(root, 'called');
fs.mkdirSync(bin);
for (const cli of ['gh', 'glab', 'gt']) writeBunCliStub(bin, cli, `require('fs').writeFileSync(${JSON.stringify(called)}, '1'); console.log('[]')`);

const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.example', ...args], { cwd, encoding: 'utf-8' });
const checkout = (name: string, origin: string): string => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  git(dir, 'init', '--quiet', '-b', 'main');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'commit', '--quiet', '--allow-empty', '-m', 'x');
  return dir;
};
const campaign = (name: string, origin: string): string => {
  const dir = checkout(name, origin);
  const state = path.join(dir, '.blackhole');
  fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'github', boundary: { forge_hosts: ['forge.work.example', '10.20.30.40'] } }));
  fs.writeFileSync(path.join(state, 'queue.json'), JSON.stringify({ issues: { 1: { status: 'ready' } }, initiatives: { a: { milestones: [{ id: 'M1', issues: [1] }] } } }));
  fs.writeFileSync(path.join(state, 'run-context.json'), JSON.stringify({ stack_api: { status: 'available' } }));
  return dir;
};

const listed = campaign('listed', 'https://forge.work.example/acme/widgets.git');
const intranet = campaign('intranet', 'http://10.20.30.40:3000/acme/widgets.git');
const outside = campaign('outside', 'https://forge.home.example/acme/widgets.git');
const elsewhere = checkout('elsewhere', 'https://forge.home.example/a/b.git');
const linked = path.join(root, 'linked');
git(listed, 'worktree', 'add', '--quiet', linked);

const auditIssue = path.join(root, 'issue.json');
fs.writeFileSync(auditIssue, JSON.stringify({ number: 1, title: '[audit] x-analyze full — b', body: 'dimension: security\nrepo: a/b\n', labels: [{ name: 'audit' }] }));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GH_|GITHUB_|GITLAB_|GL_|GITEA_|CAMPAIGN_CONFIG|BLACKHOLE_)/.test(k)));
const run = (cwd: string, script: string, ...given: (string | Record<string, string>)[]) => {
  fs.rmSync(called, { force: true });
  const args = given.filter((a) => typeof a === 'string');
  const extra = given.find((a) => typeof a === 'object') ?? {};
  const r = spawnSync('bun', [path.join(import.meta.dir, `${script}.ts`), ...args], { cwd, encoding: 'utf-8', env: { ...env, ...(extra as Record<string, string>), PATH: `${bin}${path.delimiter}${env.PATH}` } });
  return { code: r.status, out: `${r.stdout}${r.stderr}`.replaceAll('\\"', '"'), called: fs.existsSync(called) };
};
const state = (dir: string, file = ''): string => path.join(dir, '.blackhole', file);
const REFUSED = { out: expect.stringContaining('"forge.home.example" is not an allowed forge host'), called: false };

describe('a campaign whose origin is off the list', () => {
  const dir = state(outside);
  test.each([
    ['claim', '--check', '1'],
    ['claim', '--release', '1'],
    ['claim', '--claim', '1', '--lane', 'a'],
    ['initiative-claim', '--initiative', 'a', '--milestone', 'M1'],
    ['state-branch', 'push'],
    ['state-branch', 'pull'],
    ['push-recovered', '--issue', '1', '--worktree', outside, '--campaign-dir', dir, '--worker-stopped'],
    ['merged-branch-cleanup', '--dry-run'],
    ['wave-plan', 'check-batch', '1'],
    ['wave-plan', 'plan'],
    ['ci-diagnosis', '--pr', '1'],
    ['ci-diagnosis', '--pr', '1', '--repo', 'acme/widgets'],
    ['doc-lifecycle-sweep', '--repo-root', outside, '--apply'],
  ])('%s %s is refused', (script, ...args) => {
    const r = run(outside, script, ...args);
    expect(r).toMatchObject(REFUSED);
    expect(r.code).not.toBe(0);
  }, 30_000);

  test('publishing the decide state fails without a push', () => {
    expect(systemPublisher(dir, 'm')).toMatchObject({ status: 'failed', reason: expect.stringContaining('"forge.home.example"') });
  });
});

describe('a linked worktree without a config keeps the boundary of the main checkout', () => {
  const away = path.join(root, 'outside-linked');
  git(outside, 'worktree', 'add', '--quiet', away);
  test.each([
    ['claim', '--check', '1'],
    ['claim', '--release', '1'],
    ['claim', '--claim', '1', '--lane', 'a'],
    ['state-branch', 'push'],
    ['state-branch', 'pull'],
    ['merged-branch-cleanup', '--dry-run'],
    ['wave-plan', 'check-batch', '1'],
    ['forge-scope', 'list', 'gh', 'issue', 'list'],
  ])('%s %s is refused', (script, ...args) => {
    const env = script === 'forge-scope' ? { CAMPAIGN_CONFIG: state(outside, 'config.json') } : {};
    const r = run(away, script, ...args, env);
    expect(r).toMatchObject(REFUSED);
    expect(r.code).not.toBe(0);
  }, 30_000);
});

describe('a listed campaign that is given something off the list', () => {
  const queue = state(listed, 'queue.json');
  const slug = ['--repo-slug', 'acme/widgets'];
  const away = ['--repo-root', elsewhere];
  test.each([
    ['another checkout', 'stack-check', '--pr', '1', '--queue', queue, ...slug, ...away],
    ['another checkout', 'stack-parent', '--issue', '1', '--queue', queue, ...slug, ...away],
    ['another checkout', 'stack-repair', 'parent-landed', '--queue', queue, ...slug, ...away, '--parent-pr', '1'],
    ['another repository', 'stack-check', '--pr', '1', '--queue', queue, '--repo-slug', 'forge.home.example/a/b', '--repo-root', listed],
    ['another repository', 'native-stack', 'guard', '--action', 'merge', '--pr', '1', '--repo-slug', 'forge.home.example/a/b', '--repo-root', listed],
    ['another repository', 'stack-native', '--repo-slug', 'forge.home.example/a/b', '--target-branch', 'main', '--child-pr', '2', '--parent-pr', '1', '--repo-root', listed],
    ['another repository', 'merge-stacks', 'merge', '--repo-slug', 'forge.home.example/a/b', '--pr', '1', '--sha', '0'.repeat(40), '--merge-method', 'merge', '--repo-root', listed],
    ['another remote', 'state-branch', 'push', '--remote', 'https://forge.home.example/a/b.git'],
    ['another remote', 'merged-branch-cleanup', '--remote', 'https://forge.home.example/a/b.git', '--dry-run'],
    ['another worktree', 'push-recovered', '--issue', '1', '--worktree', elsewhere, '--campaign-dir', state(listed), '--worker-stopped'],
    ['another repository', 'ci-diagnosis', '--pr', '1', '--repo', 'forge.home.example/a/b'],
    ['another repository', 'doc-lifecycle-sweep', '--repo-root', linked, '--apply', '--repo', 'forge.home.example/a/b'],
    ['another checkout', 'audit-route', 'run', '--issue-file', auditIssue, '--config-file', state(listed, 'config.json'), '--repo-dir', elsewhere],
    ['another host in -R', 'forge-scope', 'list', 'gh', 'issue', 'list', '-R', 'forge.home.example/a/b'],
    ['another host in --hostname', 'forge-scope', 'list', 'glab', 'issue', 'list', '--hostname=forge.home.example'],
    ['another host in --host', 'forge-scope', 'list', 'gt', 'issue', 'list', '--host', 'https://forge.home.example'],
  ])('%s: %s is refused', (_, script, ...args) => {
    const r = run(listed, script, ...args);
    expect(r).toMatchObject(REFUSED);
    expect(r.code === 0 && script !== 'stack-native').toBe(false);
  }, 30_000);

  test('forge-scope runs no command that could keep a host for a later call', () => {
    for (const args of [['alias', 'set', 'x', 'issue list -R forge.home.example/a/b'], ['x'], ['repo', 'view', 'localhost:9999/a/b']]) {
      const r = run(listed, 'forge-scope', 'list', 'gh', ...args);
      expect(r).toMatchObject({ code: 1, out: expect.stringContaining('only "gh issue list" and "gh issue create"'), called: false });
    }
    expect(run(listed, 'forge-scope', 'list', 'gh', 'issue', 'list', 'LOCALHOST:9999/A/B')).toMatchObject({ code: 1, out: expect.stringContaining('"localhost:9999" is not an allowed forge host'), called: false });
  }, 30_000);

  test('audit-route respects the boundary of the audited checkout too', () => {
    const other = checkout('audited', 'https://10.20.30.40/a/b.git');
    fs.mkdirSync(state(other));
    fs.writeFileSync(state(other, 'config.json'), JSON.stringify({ repo: 'a/b', boundary: { forge_hosts: ['forge.home.example'] } }));
    const r = run(listed, 'audit-route', 'run', '--issue-file', auditIssue, '--config-file', state(listed, 'config.json'), '--repo-dir', other);
    expect(r).toMatchObject({ code: 1, out: expect.stringContaining('is not an allowed forge host'), called: false });
  });

  test('forge-scope with a config kept elsewhere whose boundary names no hosts keeps the list of the checkout', () => {
    const scratch = path.join(root, 'domain-only.json');
    fs.writeFileSync(scratch, JSON.stringify({ boundary: { domain: 'pro' } }));
    expect(run(listed, 'forge-scope', 'list', 'gh', 'issue', 'list', '-R', 'forge.home.example/a/b', { CAMPAIGN_CONFIG: scratch })).toMatchObject(REFUSED);
    expect(run(outside, 'forge-scope', 'list', 'gh', 'issue', 'list', { CAMPAIGN_CONFIG: scratch })).toMatchObject(REFUSED);
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED)('doc-lifecycle-sweep points gh at the origin host when the config names no forge', () => {
    const dir = campaign('gitea-origin', 'https://gitea.work.example/acme/widgets.git');
    fs.writeFileSync(state(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', boundary: { forge_hosts: ['gitea.work.example'] } }));
    fs.writeFileSync(state(dir, 'queue.json'), JSON.stringify({ issues: { 7: { status: 'merged' } } }));
    const seen = path.join(root, 'gh-host');
    const own = path.join(root, 'gh-bin');
    fs.mkdirSync(own);
    writeBunCliStub(own, 'gh', `require('fs').writeFileSync(${JSON.stringify(seen)}, String(process.env.GH_HOST)); console.log('[]')`);
    fs.mkdirSync(path.join(dir, 'documentation', 'plans'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'documentation', 'plans', 'a.md'), '---\ntype: plan\nstatus: current\nissue: 7\nreview_trigger: on release\ncreated: 2026-01-01\nlast_updated: 2026-01-01\n---\n\n# Plan - Issue #7\n');
    const r = spawnSync('bun', [path.join(import.meta.dir, 'doc-lifecycle-sweep.ts'), '--repo-root', dir, '--apply'], { cwd: dir, encoding: 'utf-8', env: { ...env, PATH: `${own}${path.delimiter}${env.PATH}` } });
    expect({ status: r.status, host: fs.existsSync(seen) ? fs.readFileSync(seen, 'utf-8') : null }).toEqual({ status: 0, host: 'gitea.work.example' });
  });

  test('initiative-claim given the campaign by --campaign-dir checks the checkout it runs in', () => {
    expect(run(elsewhere, 'initiative-claim', '--campaign-dir', state(listed), '--initiative', 'a', '--milestone', 'M1')).toMatchObject(REFUSED);
  });

  test('forge-scope with a config that declares a profile and no boundary keeps the boundary of the checkout', () => {
    const scratch = path.join(root, 'profile-only.json');
    fs.writeFileSync(scratch, JSON.stringify({ profile: 'pro', scope_labels: ['x'] }));
    fs.rmSync(called, { force: true });
    const r = spawnSync('bun', [path.join(import.meta.dir, 'forge-scope.ts'), 'list', 'gh', 'issue', 'list'], { cwd: outside, encoding: 'utf-8', env: { ...env, CAMPAIGN_CONFIG: scratch, PATH: `${bin}${path.delimiter}${env.PATH}` } });
    expect({ out: r.stderr, called: fs.existsSync(called) }).toMatchObject(REFUSED);
  });

  test.skipIf(GH_CMD_STUB_UNRESOLVED)('forge-scope checks the checkout it runs in when the config is kept elsewhere', () => {
    const scratch = path.join(root, 'scratch.json');
    fs.copyFileSync(state(listed, 'config.json'), scratch);
    const scoped = (cwd: string) => {
      fs.rmSync(called, { force: true });
      const r = spawnSync('bun', [path.join(import.meta.dir, 'forge-scope.ts'), 'list', 'gh', 'issue', 'list'], { cwd, encoding: 'utf-8', env: { ...env, CAMPAIGN_CONFIG: scratch, PATH: `${bin}${path.delimiter}${env.PATH}` } });
      return { out: r.stderr, called: fs.existsSync(called) };
    };
    expect(scoped(elsewhere)).toMatchObject(REFUSED);
    expect(scoped(listed)).toEqual({ out: '', called: true });
    fs.writeFileSync(scratch, JSON.stringify({ scope_labels: ['x'] }));
    expect(scoped(outside)).toMatchObject(REFUSED);
    expect(scoped(elsewhere)).toEqual({ out: '', called: true });
  });
});

test('state-branch with a damaged config fails without a git call and says how to restore the file', () => {
  const dir = campaign('damaged', 'https://forge.work.example/acme/widgets.git');
  fs.writeFileSync(state(dir, 'config.json'), '{');
  const r = run(dir, 'state-branch', 'pull', '--force');
  expect(r.code).toBe(1);
  expect(r.out).toContain('git show FETCH_HEAD:.blackhole/config.json');
});

describe.skipIf(GH_CMD_STUB_UNRESOLVED)('what stays inside the boundary still reaches the forge', () => {
  test.each([
    ['a linked worktree', 'stack-check', '--pr', '1', '--queue', state(listed, 'queue.json'), '--repo-slug', 'acme/widgets', '--repo-root', linked],
    ['a private address', 'stack-check', '--pr', '1', '--queue', state(intranet, 'queue.json'), '--repo-slug', 'acme/widgets', '--repo-root', intranet],
    ['a listed checkout', 'ci-diagnosis', '--pr', '1', '--repo', 'acme/widgets'],
    ['a listed host in -R', 'forge-scope', 'list', 'gh', 'issue', 'list', '-R', '10.20.30.40:3000/acme/widgets'],
  ])('%s: %s', (_, script, ...args) => {
    const r = run(listed, script, ...args);
    expect(r.out).not.toContain('boundary.');
    expect(r.called).toBe(true);
  }, 30_000);
});
