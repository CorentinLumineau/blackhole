import { describe, expect, test } from 'bun:test';
import type { SpawnSyncReturns } from 'node:child_process';
import {
  DEFAULT_FORGE_CLI_TIMEOUT_MS,
  FORGE_CLI_MAX_BUFFER,
  forgeSpawnFailure,
  parseForgeJson,
  toForgeSpawnResult,
  type ForgeSpawnResult,
} from './spawn.ts';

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

const failed = (overrides: Partial<ForgeSpawnResult> = {}): ForgeSpawnResult => ({
  status: 1,
  stdout: '',
  stderr: '',
  error: null,
  ...overrides,
});

describe('forgeSpawnFailure', () => {
  test('names the default timeout on ETIMEDOUT with empty output, and an explicit one when given', () => {
    const error = Object.assign(new Error('spawnSync glab ETIMEDOUT'), { code: 'ETIMEDOUT' });
    const result = failed({ status: null, error });
    expect(forgeSpawnFailure(result, 'glab mr list failed').message).toBe(`glab mr list timed out after ${DEFAULT_FORGE_CLI_TIMEOUT_MS}ms`);
    expect(forgeSpawnFailure(result, 'glab mr list failed', 777).message).toBe('glab mr list timed out after 777ms');
  });

  test('keeps the spawn error message on ENOENT when no output was produced', () => {
    const error = Object.assign(new Error('spawnSync glab ENOENT'), { code: 'ENOENT' });
    expect(forgeSpawnFailure(failed({ status: null, error }), 'glab mr list failed').message).toBe('glab mr list failed: spawnSync glab ENOENT');
  });

  test('prefers stderr, then stdout, then the bare fallback', () => {
    expect(forgeSpawnFailure(failed({ stderr: ' boom\n', stdout: 'out' }), 'x failed').message).toBe('boom');
    expect(forgeSpawnFailure(failed({ stdout: 'out\n' }), 'x failed').message).toBe('out');
    expect(forgeSpawnFailure(failed(), 'x failed').message).toBe('x failed');
  });
});

describe('parseForgeJson', () => {
  test('parses JSON and maps a blank body to null', () => {
    expect(parseForgeJson<{ a: number }>('{"a":1}', 'gh api GET x')).toEqual({ a: 1 });
    expect(parseForgeJson('  \n', 'gh api GET x')).toBeNull();
  });

  test('names the command or endpoint when the body is not JSON', () => {
    expect(() => parseForgeJson('<html>', 'gh api GET repos/o/r/stacks')).toThrow(/^gh api GET repos\/o\/r\/stacks: malformed JSON response \(/);
  });
});
