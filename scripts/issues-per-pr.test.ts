import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { main, readRatio } from './issues-per-pr.ts';
import { WINDOW_PR_LIMIT } from './lib/campaign-status/forge.ts';
import { fakeForge, prRow } from './lib/campaign-status/forge-fake.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const dirs: string[] = [];
const campaign = (config: object): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issues-per-pr-'));
  dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  return dir;
};
const run = (...args: string[]) => {
  const r = Bun.spawnSync(['bun', path.join(import.meta.dir, 'issues-per-pr.ts'), ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('issues-per-pr', () => {
  test('reads the merged pull requests of the campaign repository and the issues they close', async () => {
    const forge = fakeForge({
      prs: { all: [prRow(1, { state: 'MERGED', mergedAt: '2026-12-23T08:00:00Z', body: 'Closes #7, closes #8' }), prRow(2, { state: 'MERGED', mergedAt: '2026-12-23T09:00:00Z', body: 'Part of #7' }), prRow(3)] },
    });
    const r = await readRatio(campaign({ repo: 'acme/widgets' }), NOW, forge);
    expect(r).toMatchObject({ repo: 'acme/widgets', week: { merged_prs: 2, issues: 2, ratio: 1, closing_none: 1, closing_several: 1 } });
  });

  test('a listing at its limit that stops inside the window is not read', async () => {
    const rows = Array.from({ length: WINDOW_PR_LIMIT }, (_, i) => prRow(i + 1, { state: 'MERGED', mergedAt: '2026-12-23T08:00:00Z' }));
    expect((await readRatio(campaign({ repo: 'acme/widgets' }), NOW, fakeForge({ prs: { all: rows } }))).week).toBeNull();
    expect((await readRatio(campaign({ repo: 'acme/widgets' }), NOW, fakeForge({ prs: { all: rows.slice(1) } }))).week).toMatchObject({ merged_prs: WINDOW_PR_LIMIT - 1 });
  });

  test('prints every repository, and exits 1 when one of them was not read', async () => {
    const merged = prRow(1, { state: 'MERGED', mergedAt: '2026-12-23T08:00:00Z', body: 'Closes #7' });
    const forges = [fakeForge({ prs: { all: [merged] } }), fakeForge()];
    const read = (which: number[]) => {
      const left = [...which];
      return (dir: string) => readRatio(dir, NOW, forges[left.shift() as number]);
    };
    const dirArgs = ['--campaign-dir', campaign({ repo: 'acme/widgets' })];
    const out = spyOn(console, 'log').mockImplementation(() => {});
    const err = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await main(dirArgs, read([0]))).toBe(0);
      expect(out.mock.calls[0][0]).toStartWith('acme/widgets: 1.00 (target 2): 1 issue in 1 merged pull request');
      expect(await main([...dirArgs, ...dirArgs], read([1, 0]))).toBe(1);
      expect(out.mock.calls[1][0]).toContain('acme/widgets: not read (merged pull requests not read)\n\nacme/widgets: 1.00');
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  test('a campaign without a repository exits 1 and names the file; bad usage exits 2', () => {
    const missing = run('--campaign-dir', campaign({}));
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('config.json has no repo');
    expect(run('--days', '3').code).toBe(2);
    expect(run('--campaign-dir').code).toBe(2);
  });
});

test('an invalid profile is a usage error, not a crash', async () => {
  const err = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await main(['--campaign-dir', campaign({ repo: 'acme/widgets' }), '--campaign-dir', campaign({ repo: 'jo/garden', profile: 'Pro' })])).toBe(2);
    expect(err.mock.calls[0][0]).toContain('profile: expected one of');
  } finally {
    err.mockRestore();
  }
});

test('two domains in one table are refused before any forge read', async () => {
  const err = spyOn(console, 'error').mockImplementation(() => {});
  let reads = 0;
  try {
    const code = await main(['--campaign-dir', campaign({ repo: 'acme/widgets', profile: 'pro' }), '--campaign-dir', campaign({ repo: 'jo/garden', profile: 'perso' })], (async () => { reads++; return null; }) as unknown as typeof readRatio);
    expect(code).toBe(2);
    expect(reads).toBe(0);
  } finally {
    err.mockRestore();
  }
});

test('an unreadable config is reported and the other repository still prints', async () => {
  const broken = campaign({});
  fs.writeFileSync(path.join(broken, 'config.json'), '{ not json');
  const merged = prRow(1, { state: 'MERGED', mergedAt: '2026-12-23T08:00:00Z', body: 'Closes #7' });
  const out = spyOn(console, 'log').mockImplementation(() => {});
  const err = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await main(['--campaign-dir', campaign({ repo: 'acme/widgets' }), '--campaign-dir', broken], (dir) => readRatio(dir, NOW, fakeForge({ prs: { all: [merged] } })))).toBe(1);
    expect(String(out.mock.calls[0][0])).toContain('acme/widgets');
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
});
