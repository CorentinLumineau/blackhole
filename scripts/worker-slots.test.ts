import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';

const script = path.join(path.resolve(import.meta.dirname), 'worker-slots.ts');
let dir: string;
beforeEach(() => {
  dir = makeTempDir('worker-slots-cli');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) => {
  const r = spawnSync('bun', ['run', script, ...args, '--dir', dir, '--account', 'acct', '--host', 'host'], { encoding: 'utf-8' });
  return { status: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, err: r.stderr };
};
const acquire = (session: string, issue: number, cap = 1) => run('acquire', '--cap', String(cap), '--session', session, '--repo', 'r', '--issue', String(issue), '--json');

describe('worker-slots CLI', () => {
  test('exit 0 with the slot, then exit 1 when the cap is held by another session', () => {
    const first = acquire('a', 1);
    expect(first.status).toBe(0);
    expect(first.out.slot).toMatchObject({ session: 'a', repo: 'r', issue: 1 });
    const second = acquire('b', 2);
    expect(second.status).toBe(1);
    expect(second.out).toMatchObject({ acquired: false, slot: null });
  });

  test('release frees the slot, status lists what is held', () => {
    acquire('a', 1);
    expect(run('status', '--json').out.live).toHaveLength(1);
    expect(run('release', '--session', 'a', '--json').out.released).toHaveLength(1);
    expect(run('status', '--json').out.live).toEqual([]);
  });

  test('a slot file that cannot be read exits 2, never 1: exit 1 means the cap is held', () => {
    fs.mkdirSync(path.join(dir, 'acct@host.json'));
    const r = acquire('a', 1);
    expect(r.status).toBe(2);
    expect(r.err).toContain('worker-slots:');
    expect(run('status').status).toBe(2);
  });

  test('bad usage exits 2', () => {
    expect(run('acquire', '--session', 'a').status).toBe(2);
    expect(run('bogus').status).toBe(2);
    expect(run('release', '--session', 'a', '--issue', '3').status).toBe(2);
  });
});

test('a campaign with a boundary takes and frees its slot without writing its repository name to the shared pool', () => {
  const campaignDir = path.join(dir, 'campaign');
  fs.mkdirSync(campaignDir);
  fs.writeFileSync(path.join(campaignDir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', profile: 'pro' }));
  const slot = ['--session', 's', '--repo', 'acme/widgets', '--issue', '4', '--campaign-dir', campaignDir];
  expect(run('acquire', '--cap', '1', ...slot).status).toBe(0);
  expect(fs.readFileSync(path.join(dir, 'acct@host.json'), 'utf-8')).not.toContain('widgets');
  expect(run('release', ...slot).out.released).toHaveLength(1);
  expect(run('acquire', '--cap', '1', ...slot).status).toBe(0);
  fs.writeFileSync(path.join(campaignDir, 'config.json'), '{');
  expect(run('acquire', '--cap', '2', ...slot).status).toBe(2);
  expect(run('release', ...slot).out.released).toHaveLength(1);
});

test('a --campaign-dir without a config exits 2: whether its name is private cannot be told', () => {
  const r = run('acquire', '--cap', '1', '--session', 's', '--repo', 'r', '--issue', '4', '--campaign-dir', path.join(dir, 'missing'));
  expect(r.status).toBe(2);
  expect(fs.existsSync(path.join(dir, 'acct@host.json'))).toBe(false);
});
