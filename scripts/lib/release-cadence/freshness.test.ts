import { describe, expect, spyOn, test } from 'bun:test';
import * as forgeCli from '../forge-adapter/cli.ts';
import {
  commitVerified,
  defaultCommitVerified,
  listVerifyRuns,
  verifyFreshness,
} from './freshness.ts';

const run = (conclusion: string | null, headSha: string, status = 'completed') => ({
  status,
  conclusion,
  headSha,
});

describe('verifyFreshness', () => {
  test('returns true when newest completed run is green and reaches tip', () => {
    const logs: string[] = [];
    expect(verifyFreshness(() => [run('success', 'aaa')], () => true, (m) => logs.push(m))).toBe(true);
    expect(logs).toEqual([]);
  });

  test('returns false and logs reason when run is red, absent, or off tip', () => {
    const logs: string[] = [];
    expect(verifyFreshness(() => [run('failure', 'bbb')], () => true, (m) => logs.push(m))).toBe(false);
    expect(verifyFreshness(() => [], () => true, (m) => logs.push(m))).toBe(false);
    expect(verifyFreshness(() => [run('success', 'aaa')], () => false, (m) => logs.push(m))).toBe(false);
    expect(logs).toHaveLength(3);
    expect(logs.every((l) => l.startsWith('Verify freshness not met:'))).toBe(true);
  });

  test('fails closed and logs when listing throws', () => {
    const logs: string[] = [];
    const ok = verifyFreshness(
      () => {
        throw new Error('HTTP 503');
      },
      () => true,
      (m) => logs.push(m),
    );
    expect(ok).toBe(false);
    expect(logs[0]).toContain('HTTP 503');
  });
});

describe('commitVerified', () => {
  test('returns true only when green run exists and commit is its ancestor', () => {
    const logs: string[] = [];
    expect(commitVerified(() => [run('success', 'green')], (c, g) => c === 'sha1' && g === 'green', 'sha1', (m) => logs.push(m))).toBe(true);
    expect(logs).toEqual([]);

    expect(commitVerified(() => [run('success', 'green')], () => false, 'sha2', (m) => logs.push(m))).toBe(false);
    expect(logs[0]).toContain('not an ancestor of green run green');

    expect(commitVerified(() => [run('failure', 'red')], () => true, 'sha3', (m) => logs.push(m))).toBe(false);
    expect(logs[1]).toContain('Commit sha3 not verified:');
  });

  test('fails closed and logs when listing throws', () => {
    const logs: string[] = [];
    const ok = commitVerified(
      () => {
        throw new Error('network down');
      },
      () => true,
      'sha4',
      (m) => logs.push(m),
    );
    expect(ok).toBe(false);
    expect(logs[0]).toContain('network down');
  });
});

describe('listVerifyRuns & defaultCommitVerified', () => {
  const gh = (stdout: string, status = 0, stderr = '') => ({ stdout, stderr, status }) as never;

  test('uses GITHUB_REPOSITORY or origin remote and maps workflow_runs fields', () => {
    const api = spyOn(forgeCli, 'runGhApi').mockReturnValue(
      gh(JSON.stringify({ workflow_runs: [{ status: 'completed', conclusion: 'success', head_sha: 'abc' }, {}] })),
    );
    try {
      const fromEnv = listVerifyRuns(() => 'unused', { GITHUB_REPOSITORY: 'org/repo' });
      expect(fromEnv).toEqual([
        { status: 'completed', conclusion: 'success', headSha: 'abc' },
        { status: '', conclusion: null, headSha: '' },
      ]);
      expect(api.mock.calls[0]![1]).toStartWith('repos/org/repo/actions/workflows/verify.yml/runs?');

      listVerifyRuns(() => 'git@github.com:acme/tool.git', {});
      expect(api.mock.calls[1]![1]).toStartWith('repos/acme/tool/actions/workflows/verify.yml/runs?');
    } finally {
      api.mockRestore();
    }
  });

  test('throws on unparseable remote, spawn error, or non-zero status', () => {
    expect(() => listVerifyRuns(() => 'https://example.invalid/not-github', {})).toThrow('Cannot parse GitHub repo');

    const api = spyOn(forgeCli, 'runGhApi').mockReturnValue({ error: new Error('ENOENT') } as never);
    try {
      expect(() => listVerifyRuns(() => '', { GITHUB_REPOSITORY: 'org/repo' })).toThrow('ENOENT');

      api.mockReturnValue(gh('', 1, 'bad gateway'));
      expect(() => listVerifyRuns(() => '', { GITHUB_REPOSITORY: 'org/repo' })).toThrow('bad gateway');
      expect(defaultCommitVerified('abc', () => '', { GITHUB_REPOSITORY: 'org/repo' })).toBe(false);
    } finally {
      api.mockRestore();
    }
  });
});
