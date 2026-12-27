import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as path from 'path';
import type { ForgeAdapter, ForgeType, PrUpdateBranchResult } from './lib/forge-adapter/types.ts';
import { exitCodeFor, runPrUpdateBranch } from './pr-update-branch.ts';

const SCRIPT = path.join(import.meta.dir, 'pr-update-branch.ts');

const stub = (result: PrUpdateBranchResult) => {
  const calls: Array<[number, string]> = [];
  const adapter = {
    prUpdateBranch: async (n: number, sha: string) => {
      calls.push([n, sha]);
      return result;
    },
  } as unknown as ForgeAdapter;
  return { adapter, calls };
};

describe('exitCodeFor', () => {
  test('0 for UPDATED, 3 for UNSUPPORTED, 1 for every other verdict', () => {
    expect(exitCodeFor('UPDATED')).toBe(0);
    expect(exitCodeFor('UNSUPPORTED')).toBe(3);
    expect(exitCodeFor('CONFLICT')).toBe(1);
    expect(exitCodeFor('STALE-HEAD')).toBe(1);
    expect(exitCodeFor('FAILED')).toBe(1);
  });
});

describe('runPrUpdateBranch', () => {
  test('passes the PR number and expected head sha to the injected adapter and prints the result JSON', async () => {
    const { adapter, calls } = stub({ verdict: 'UPDATED' });
    const adapterCalls: Array<[string, ForgeType]> = [];
    const out: string[] = [];
    const code = await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef'], {
      adapterFor: (repo, forge) => {
        adapterCalls.push([repo, forge]);
        return adapter;
      },
      print: (line) => out.push(line),
    });
    expect(code).toBe(0);
    expect(adapterCalls).toEqual([['o/r', 'github']]);
    expect(calls).toEqual([[7, 'deadbeef']]);
    expect(JSON.parse(out[0])).toEqual({ verdict: 'UPDATED' });
  });

  test('forwards explicit valid --forge values to adapterFor', async () => {
    for (const forge of ['github', 'gitea', 'gitlab'] as const) {
      const { adapter } = stub({ verdict: 'UPDATED' });
      const seen: Array<[string, ForgeType]> = [];
      const code = await runPrUpdateBranch(
        ['--repo-slug', 'o/r', '--forge', forge, '--pr', '7', '--expected-head-sha', 'deadbeef'],
        {
          adapterFor: (repo, f) => {
            seen.push([repo, f]);
            return adapter;
          },
          print: () => {},
        },
      );
      expect(code).toBe(0);
      expect(seen).toEqual([['o/r', forge]]);
    }
  });

  test('exit code follows the verdict', async () => {
    for (const [verdict, expected] of [['CONFLICT', 1], ['STALE-HEAD', 1], ['FAILED', 1], ['UNSUPPORTED', 3]] as const) {
      const { adapter } = stub({ verdict, detail: 'x' });
      const code = await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'abc'], { adapterFor: () => adapter, print: () => {} });
      expect(code).toBe(expected);
    }
  });

  test('a missing --expected-head-sha, a non-numeric --pr, or an unknown flag exits 2 without calling the forge', async () => {
    const { adapter, calls } = stub({ verdict: 'UPDATED' });
    let adapterLookups = 0;
    const deps = {
      adapterFor: () => {
        adapterLookups += 1;
        return adapter;
      },
      print: () => {},
      printErr: () => {},
    };
    expect(await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7'], deps)).toBe(2);
    expect(await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', 'abc', '--expected-head-sha', 'abc'], deps)).toBe(2);
    expect(await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'abc', '--force'], deps)).toBe(2);
    expect(await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'abc', '--force', '1'], deps)).toBe(2);
    expect(adapterLookups).toBe(0);
    expect(calls).toEqual([]);
  });

  test('rejects valueless, empty, whitespace, or unknown --forge with exit 2 without calling the forge', async () => {
    const { adapter, calls } = stub({ verdict: 'UPDATED' });
    let adapterLookups = 0;
    const errors: string[] = [];
    const deps = {
      adapterFor: () => {
        adapterLookups += 1;
        return adapter;
      },
      print: () => {},
      printErr: (line: string) => errors.push(line),
    };
    const invalidCases = [
      ['--repo-slug', 'o/r', '--forge', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef', '--forge'],
      ['--repo-slug', 'o/r', '--forge', '', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--forge', '   ', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--forge', 'bitbucket', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--forge', '--forge', 'github', '--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef'],
    ];
    for (const argv of invalidCases) {
      expect(await runPrUpdateBranch(argv, deps)).toBe(2);
    }
    expect(errors.length).toBe(invalidCases.length);
    expect(adapterLookups).toBe(0);
    expect(calls).toEqual([]);
  });

  test('rejects empty or whitespace --repo-slug, --expected-head-sha, and malformed --pr with exit 2', async () => {
    const { adapter, calls } = stub({ verdict: 'UPDATED' });
    let adapterLookups = 0;
    const deps = {
      adapterFor: () => {
        adapterLookups += 1;
        return adapter;
      },
      print: () => {},
      printErr: () => {},
    };
    const invalidCases = [
      ['--repo-slug', '', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', '   ', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', ''],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', '   '],
      ['--repo-slug', '', '--pr', '7', '--expected-head-sha', ''],
      ['--repo-slug', 'o/r', '--pr', '', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '   ', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '0', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '-1', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '1.5', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '1e2', '--expected-head-sha', 'deadbeef'],
    ];
    for (const argv of invalidCases) {
      expect(await runPrUpdateBranch(argv, deps)).toBe(2);
    }
    expect(adapterLookups).toBe(0);
    expect(calls).toEqual([]);
  });

  test('rejects stray positional arguments and -- end-of-options tokens with exit 2', async () => {
    const { adapter, calls } = stub({ verdict: 'UPDATED' });
    let adapterLookups = 0;
    const deps = {
      adapterFor: () => {
        adapterLookups += 1;
        return adapter;
      },
      print: () => {},
      printErr: () => {},
    };
    const invalidCases = [
      ['extra', '--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef', 'extra'],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef', '--'],
      ['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'deadbeef', '--', '--unknown', '1'],
    ];
    for (const argv of invalidCases) {
      expect(await runPrUpdateBranch(argv, deps)).toBe(2);
    }
    expect(adapterLookups).toBe(0);
    expect(calls).toEqual([]);
  });

  test('CLI entrypoint exits 2 on valueless --forge and empty required flags', () => {
    for (const args of [
      ['--repo-slug', 'o/r', '--forge', '--pr', '7', '--expected-head-sha', 'deadbeef'],
      ['--repo-slug', '', '--pr', '7', '--expected-head-sha', ''],
    ]) {
      const res = spawnSync('bun', ['run', SCRIPT, ...args], { encoding: 'utf-8' });
      expect(res.status).toBe(2);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain('Usage: bun run scripts/pr-update-branch.ts');
    }
  });

  test('an adapter that throws is reported as FAILED, exit 1', async () => {
    const adapter = {
      prUpdateBranch: async () => {
        throw new Error('boom');
      },
    } as unknown as ForgeAdapter;
    const out: string[] = [];
    const code = await runPrUpdateBranch(['--repo-slug', 'o/r', '--pr', '7', '--expected-head-sha', 'abc'], { adapterFor: () => adapter, print: (l) => out.push(l) });
    expect(code).toBe(1);
    expect(JSON.parse(out[0])).toEqual({ verdict: 'FAILED', detail: 'boom' });
  });
});
