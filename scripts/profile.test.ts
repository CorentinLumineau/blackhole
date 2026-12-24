import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { makeTempDir } from './lib/fs.ts';
import { run } from './profile.ts';

const roots: string[] = [];
afterEach(() => { for (const d of roots.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

const boundary = (domain: string, n: string) => ({ domain, forge_hosts: [`forge.${n}.example`], forge_accounts: [n], ai_accounts: [n] });
const campaign = (config: Record<string, unknown>, host: string): string => {
  const root = makeTempDir('profile');
  roots.push(root);
  spawnSync('git', ['init', '--quiet'], { cwd: root });
  spawnSync('git', ['remote', 'add', 'origin', `https://${host}/acme/${path.basename(root)}.git`], { cwd: root });
  const dir = path.join(root, '.blackhole');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ repo: 'acme/widgets', forge: 'gitea', target_branch: 'main', ...config }));
  return dir;
};
const work = (host = 'forge.work.example') => campaign({ profile: 'hybride', boundary: boundary('pro', 'work') }, host);
const deps = (login: string | Error, account: string | null = 'work') => {
  let calls = 0;
  return {
    calls: () => calls,
    env: account ? { BLACKHOLE_ACCOUNT: account } : {},
    adapter: () => ({ viewerLogin: async () => { calls++; if (login instanceof Error) throw login; return login; } }),
  };
};

describe('profile check', () => {
  test('the allowed host, login and AI account pass', async () => {
    const r = await run(['check', '--campaign-dir', work()], deps('work'));
    expect(r).toEqual({ code: 0, out: JSON.stringify({ ok: true, issues: [] }) });
  });

  test('another login, or one that cannot be read, is outside', async () => {
    expect((await run(['check', '--campaign-dir', work()], deps('home'))).out).toContain('is not an allowed forge login');
    const unread = await run(['check', '--campaign-dir', work()], deps(new Error('offline')));
    expect(unread.code).toBe(1);
    expect(unread.out).toContain('cannot be read');
  });

  test('a host outside the boundary is not asked for a login', async () => {
    const d = deps('work');
    const r = await run(['check', '--campaign-dir', work('forge.home.example')], d);
    expect(r.code).toBe(1);
    expect(d.calls()).toBe(0);
  });

  test('a campaign without a boundary passes with no forge call', async () => {
    const d = deps('work', null);
    expect((await run(['check', '--campaign-dir', campaign({}, 'forge.work.example')], d)).code).toBe(0);
    expect(d.calls()).toBe(0);
  });
});

test('separation passes for apart campaigns and fails on a shared account', async () => {
  const home = campaign({ repo: 'jo/garden', profile: 'hybride', boundary: boundary('perso', 'home') }, 'forge.home.example');
  expect((await run(['separation', '--campaign-dir', work(), '--campaign-dir', home])).code).toBe(0);
  const mixed = campaign({ profile: 'hybride', boundary: { ...boundary('perso', 'home'), ai_accounts: ['work'] } }, 'forge.home.example');
  expect(await run(['separation', '--campaign-dir', work(), '--campaign-dir', mixed])).toMatchObject({ code: 1 });
});

test('show prints the profile, this session and who set each value', async () => {
  const r = await run(['show', '--campaign-dir', campaign({ profile: 'pro', parallel_max: 3 }, 'forge.work.example')], deps('work', null));
  expect(JSON.parse(r.out as string)).toMatchObject({ profile: 'pro', session: { forge_hosts: ['forge.work.example'], ai_account: null } });
  expect(JSON.parse(r.out as string).values).toContainEqual({ key: 'parallel_max', profile_value: 2, value: 3, set_by: 'owner' });
});

test('a directory without a config is an error, never a pass', async () => {
  const checkout = path.dirname(work());
  for (const command of ['show', 'check']) expect(await run([command, '--campaign-dir', checkout])).toMatchObject({ code: 2, err: expect.stringContaining('no config.json in') });
  expect((await run(['separation', '--campaign-dir', work(), '--campaign-dir', checkout])).code).toBe(2);
});

test('bad usage and an unreadable profile exit 2', async () => {
  for (const argv of [[], ['bogus'], ['check', '--nope'], ['separation', '--campaign-dir', 'x'], ['check', '--campaign-dir', 'a', '--campaign-dir', 'b']]) expect((await run(argv)).code).toBe(2);
  expect(await run(['check', '--campaign-dir', campaign({ profile: 'work' }, 'forge.work.example')])).toMatchObject({ code: 2, err: expect.stringContaining('profile: expected one of') });
});
