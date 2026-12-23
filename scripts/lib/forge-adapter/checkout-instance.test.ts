import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from '../fs.ts';
import { writeBunCliStub } from '../test-fixtures.ts';

// Each script that takes a checkout asks the instance of that checkout, whatever directory it is started in. Run as
// processes from this repository, whose own origin names no Gitea instance, with a stub `gt` that writes down what it was told.

const REPO_ROOT = path.resolve(import.meta.dir, '../../..');
const CORP = 'https://git.corp.test';

describe('the Gitea instance of a script started outside its checkout', () => {
  let dir: string;
  let checkout: string;
  let queue: string;
  /** A campaign whose config names the instance, in a checkout whose origin names another. */
  let named: string;
  const log = () => path.join(dir, 'hosts.log');

  beforeAll(() => {
    dir = makeTempDir('blackhole-checkout-instance');
    checkout = path.join(dir, 'checkout');
    fs.mkdirSync(path.join(checkout, '.blackhole'), { recursive: true });
    spawnSync('git', ['init', '--quiet'], { cwd: checkout });
    spawnSync('git', ['remote', 'add', 'origin', `${CORP}/team/app.git`], { cwd: checkout });
    queue = path.join(checkout, '.blackhole', 'queue.json');
    fs.writeFileSync(queue, JSON.stringify({ issues: { '7': { status: 'in-flight', pr: 70 }, '9': { status: 'in-flight', pr: 90, stacked_on: 7 } } }));
    fs.writeFileSync(path.join(checkout, '.blackhole', 'config.json'), JSON.stringify({ repo: 'team/app', forge: 'gitea' }));
    named = path.join(dir, 'named');
    fs.cpSync(checkout, named, { recursive: true });
    spawnSync('git', ['remote', 'set-url', 'origin', 'https://gitea.com/team/app.git'], { cwd: named });
    fs.writeFileSync(path.join(named, '.blackhole', 'config.json'), JSON.stringify({ repo: 'git.corp.test/team/app', forge: 'gitea' }));
    fs.writeFileSync(path.join(checkout, '.blackhole', 'findings-ledger.json'), JSON.stringify({ findings: [] }));
    writeBunCliStub(dir, 'gt', `
const [cmd, ...rest] = process.argv.slice(2);
if (cmd === '--version') console.log('gt version 2.0.0\\nhttps://gitea.com/gitea/cli/releases/tag/v2.0.0');
else if (cmd === 'auth') console.log(JSON.stringify([{ host: 'https://gitea.com', active: true, credential_available: true }, { host: '${CORP}', active: true, credential_available: true }]));
else {
  require('fs').appendFileSync(${JSON.stringify(log())}, (process.env.GITEA_CLI_HOST ?? 'none') + '\\n');
  process.stderr.write('HTTP/1.1 200 OK\\nX-Total-Count: 0\\n');
  console.log(/\\/pulls\\/\\d+$/.test(rest.join(' ')) ? '{"number":70,"state":"open","title":"t","head":{"ref":"b","sha":"a"},"base":{"ref":"main"}}' : /\\?/.test(rest.join(' ')) ? '[]' : '{}');
}
`);
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const run = (script: string, args: string[], cwd = REPO_ROOT, bin = dir): { hosts: string[]; stdout: string; stderr: string } => {
    fs.rmSync(log(), { force: true });
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const name of ['GITEA_CLI_HOST', 'GITEA_INSTANCE_URL', 'GITEA_SERVER_URL', 'GITEA_TOKEN']) delete env[name];
    const { stdout, stderr } = spawnSync(process.execPath, ['run', path.join(REPO_ROOT, 'scripts', script), ...args], { cwd, env, encoding: 'utf-8' });
    return { hosts: fs.existsSync(log()) ? fs.readFileSync(log(), 'utf-8').trim().split('\n') : [], stdout, stderr };
  };

  const forge = ['--repo-slug', 'team/app', '--forge', 'gitea'];
  test.each([
    ['stack-check.ts', () => ['--pr', '70', '--repo-root', checkout, ...forge]],
    ['stack-parent.ts', () => ['--queue', queue, '--pr', '70', '--repo-root', checkout, ...forge]],
    ['stack-repair.ts', () => ['merge-method', '--queue', queue, '--issue', '7', ...forge]],
    ['stack-repair.ts', () => ['parent-landed', '--parent-pr', '70', '--repo-root', checkout, ...forge]],
    ['stack-repair.ts', () => ['repair', '--apply', '--queue', queue, '--repo-root', checkout, '--base', 'main', '--parent-issue', '7', '--child-issue', '9', ...forge]],
    ['campaign-status.ts', () => ['--campaign-dir', path.join(checkout, '.blackhole')]],
  ])('is the one of the checkout: %s %#', (script, args) => {
    const { hosts, stderr } = run(script, args());
    expect([[...new Set(hosts)], stderr.includes('no gt login')]).toEqual([[CORP], false]);
  });

  test('is named in the commands a dry run prints', () => {
    const { stdout } = run('stack-repair.ts', ['restack', '--queue', queue, '--repo-root', checkout, '--child-issue', '9', '--parent-branch', 'b', ...forge]);
    expect(stdout).toContain(`gt api --host ${CORP} -X PATCH repos/team/app/pulls/90`);
  });

  const namedQueue = () => path.join(named, '.blackhole', 'queue.json');
  test.each([
    ['stack-check.ts', () => ['--pr', '70', '--repo-root', named, ...forge]],
    ['stack-parent.ts', () => ['--queue', namedQueue(), '--pr', '70', '--repo-root', named, ...forge]],
    ['stack-repair.ts', () => ['merge-method', '--queue', namedQueue(), '--issue', '7', ...forge]],
    ['stack-repair.ts', () => ['parent-landed', '--parent-pr', '70', '--repo-root', named, ...forge]],
    ['stack-repair.ts', () => ['repair', '--apply', '--queue', namedQueue(), '--repo-root', named, '--base', 'main', '--parent-issue', '7', '--child-issue', '9', ...forge]],
  ])('is the one config.repo names before the origin: %s %#', (script, args) => {
    expect([...new Set(run(script, args()).hosts)]).toEqual([CORP]);
  });

  test('is the one the config beside the queue names when the checkout holds none, as a linked worktree does', () => {
    const worktree = path.join(dir, 'worktree');
    fs.mkdirSync(worktree);
    spawnSync('git', ['init', '--quiet'], { cwd: worktree });
    spawnSync('git', ['remote', 'add', 'origin', 'https://gitea.com/team/app.git'], { cwd: worktree });
    const args = ['--pr', '70', '--repo-root', worktree, ...forge];
    expect(run('stack-check.ts', [...args, '--queue', namedQueue()]).hosts).toEqual([CORP]);
  });

  test('is the one the config of --repo-root names when the queue is a copy with no config beside it', () => {
    const copy = path.join(dir, 'copy', 'queue.json');
    fs.mkdirSync(path.dirname(copy));
    fs.copyFileSync(queue, copy);
    expect(run('stack-repair.ts', ['merge-method', '--queue', copy, '--issue', '7', '--repo-root', named, ...forge]).hosts).toEqual([CORP]);
  });

  test('a dry run with the gt of Graphite on PATH prints its plan and starts nothing but gt --version', () => {
    const graphite = path.join(dir, 'graphite');
    const started = path.join(dir, 'graphite.log');
    fs.mkdirSync(graphite);
    writeBunCliStub(graphite, 'gt', `require('fs').appendFileSync(${JSON.stringify(started)}, process.argv.slice(2).join(' ') + '\\n'); console.log('1.4.3');`);
    const { stdout } = run('stack-repair.ts', ['restack', '--queue', queue, '--repo-root', checkout, '--child-issue', '9', '--parent-branch', 'b', ...forge], REPO_ROOT, graphite);
    expect(stdout).toContain('PATCH repos/team/app/pulls/90');
    expect([...new Set(fs.readFileSync(started, 'utf-8').trim().split('\n'))]).toEqual(['--version']);
  });

  test('is the one of the working directory when the queue lies outside a checkout', () => {
    const outside = path.join(dir, 'queue.json');
    fs.copyFileSync(queue, outside);
    expect(run('stack-repair.ts', ['merge-method', '--queue', outside, '--issue', '7', ...forge], checkout).hosts).toEqual([CORP]);
  });
});
