import { describe, expect, test } from 'bun:test';
import type { SpawnSyncReturns } from 'node:child_process';
import { FORGE_CLI_MAX_BUFFER, toForgeSpawnResult } from './spawn.ts';

const fakeRaw = (overrides: Partial<SpawnSyncReturns<string>> = {}): SpawnSyncReturns<string> => ({
  pid: 1,
  output: [null, '', ''],
  stdout: '',
  stderr: '',
  status: 0,
  signal: null,
  ...overrides,
});

describe('toForgeSpawnResult', () => {
  test('normalizes stdout, stderr, status, and non-ENOBUFS error', () => {
    const err = Object.assign(new Error('not found'), { code: 'ENOENT' });
    const res = toForgeSpawnResult('gh', ['api', 'user'], fakeRaw({ status: null, stdout: undefined as never, stderr: undefined as never, error: err }));
    expect(res).toEqual({ status: null, stdout: '', stderr: '', error: err });
  });

  test('throws descriptive error when spawn fails with ENOBUFS', () => {
    const err = Object.assign(new Error('maxBuffer exceeded'), { code: 'ENOBUFS' });
    expect(() => toForgeSpawnResult('gh', ['api', 'repos/o/r/pulls'], fakeRaw({ error: err }))).toThrow(
      new RegExp(`gh api repos/o/r/pulls: output exceeded the ${FORGE_CLI_MAX_BUFFER}-byte spawn buffer \\(ENOBUFS\\)`),
    );
  });
});
