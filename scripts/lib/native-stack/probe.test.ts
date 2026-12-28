import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { withTempDir } from '../test-fixtures.ts';
import * as barrel from '../native-stack.ts';
import {
  classifyStackApiResponse,
  isTransient,
  isValidRepoSlug,
  probeStackApi,
  readRecordedStackApi,
  retryCall,
  useNativeStack,
} from './probe.ts';

describe('native-stack/probe barrel re-export parity', () => {
  test('barrel re-exports identical probe runtime functions', () => {
    expect(barrel.classifyStackApiResponse).toBe(classifyStackApiResponse);
    expect(barrel.probeStackApi).toBe(probeStackApi);
    expect(barrel.useNativeStack).toBe(useNativeStack);
    expect(barrel.readRecordedStackApi).toBe(readRecordedStackApi);
  });
});

describe('isValidRepoSlug', () => {
  test('accepts standard owner/repo slugs and rejects traversal or malformed forms', () => {
    expect(isValidRepoSlug('owner/repo')).toBe(true);
    expect(isValidRepoSlug('a.b_c/d-e.f')).toBe(true);
    for (const bad of ['', 'noslash', '-lead/repo', 'owner/-lead', './repo', '../repo', 'owner/.', 'owner/..', 'a/b/c']) {
      expect(isValidRepoSlug(bad)).toBe(false);
    }
  });
});

describe('isTransient and retryCall', () => {
  test('identifies ETIMEDOUT and HTTP 5xx as transient, not 4xx', () => {
    expect(isTransient({ stderr: '', error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) })).toBe(true);
    expect(isTransient({ stderr: 'gh: Service Unavailable (HTTP 503)' })).toBe(true);
    expect(isTransient({ stderr: 'gh: Not Found (HTTP 404)' })).toBe(false);
    expect(isTransient({ stderr: 'gh: Forbidden (HTTP 403)' })).toBe(false);
  });

  test('retries up to twice on retryable non-zero results and stops early on success', () => {
    let n = 0;
    const recovered = retryCall(
      () => (++n < 3 ? { status: 1, stderr: 'HTTP 502' } : { status: 0, stderr: '' }),
      isTransient,
    );
    expect(recovered).toEqual({ result: { status: 0, stderr: '' }, attempts: 3 });

    let m = 0;
    const exhausted = retryCall(() => {
      m++;
      return { status: 1, stderr: 'HTTP 500' };
    }, isTransient);
    expect(exhausted.attempts).toBe(3);
    expect(m).toBe(3);
  });
});

describe('classifyStackApiResponse', () => {
  test('falls back to first line of stdout when stderr is empty, and default message when both are empty', () => {
    expect(classifyStackApiResponse({ status: 1, stdout: 'first line\nsecond line', stderr: '   ' })).toEqual({
      status: 'unknown',
      reason: 'first line',
    });
    expect(classifyStackApiResponse({ status: 1, stdout: '', stderr: '' })).toEqual({
      status: 'unknown',
      reason: 'stack API probe failed',
    });
  });

  test('classifies 200, 404/410, 403, 401, ENOENT, ETIMEDOUT', () => {
    expect(classifyStackApiResponse({ status: 0, stdout: '[]', stderr: '' })).toEqual({ status: 'available', reason: null });
    expect(classifyStackApiResponse({ status: 1, stdout: '', stderr: 'HTTP 410' }).status).toBe('unavailable');
    expect(classifyStackApiResponse({ status: 1, stdout: '', stderr: 'HTTP 403' }).status).toBe('unknown');
    expect(classifyStackApiResponse({ status: 1, stdout: '', stderr: 'HTTP 401' }).status).toBe('unknown');
    expect(
      classifyStackApiResponse({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('x'), { code: 'ENOENT' }) }),
    ).toEqual({ status: 'unknown', reason: 'gh CLI not found' });
  });
});

describe('probeStackApi and readRecordedStackApi', () => {
  test('retries ETIMEDOUT and succeeds if a retry returns 0', () => {
    let calls = 0;
    const res = probeStackApi({
      repo: 'o/r',
      forge: 'github',
      forgeChannel: 'gh',
      probe: () =>
        ++calls === 1
          ? { status: null, stdout: '', stderr: '', error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) }
          : { status: 0, stdout: '[]', stderr: '' },
    });
    expect(calls).toBe(2);
    expect(res).toEqual({ status: 'available', reason: null });
    expect(useNativeStack(res)).toBe(true);
  });

  test('readRecordedStackApi parses available/unavailable and fails closed to unknown', () => {
    withTempDir('probe-ctx-', (dir) => {
      expect(readRecordedStackApi(dir)).toBe('unknown');
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ stack_api: { status: 'available' } }));
      expect(readRecordedStackApi(dir)).toBe('available');
      fs.writeFileSync(path.join(dir, 'run-context.json'), JSON.stringify({ stack_api: { status: 'unavailable' } }));
      expect(readRecordedStackApi(dir)).toBe('unavailable');
      fs.writeFileSync(path.join(dir, 'run-context.json'), 'not-json');
      expect(readRecordedStackApi(dir)).toBe('unknown');
    });
  });
});
