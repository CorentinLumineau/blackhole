import { describe, expect, test } from 'bun:test';
import {
  classifyStackApiResponse,
  probeStackApi,
  useNativeStack,
  type StackApiProbeFn,
} from './native-stack.ts';

describe('classifyStackApiResponse', () => {
  test('maps HTTP 200 (status 0) to available', () => {
    expect(classifyStackApiResponse({ status: 0, stdout: '[]', stderr: '' })).toEqual({
      status: 'available',
      reason: null,
    });
  });

  test('maps HTTP 404 and 410 to unavailable', () => {
    for (const code of [404, 410]) {
      const res = classifyStackApiResponse({
        status: 1,
        stdout: '',
        stderr: `gh: Not Found (HTTP ${code})`,
      });
      expect(res.status).toBe('unavailable');
      expect(res.reason).toContain('404/410');
    }
  });

  test('maps HTTP 403 to unavailable', () => {
    const res = classifyStackApiResponse({
      status: 1,
      stdout: '',
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
    });
    expect(res.status).toBe('unavailable');
    expect(res.reason).toContain('HTTP 403');
  });

  test('maps HTTP 401, ENOENT, ETIMEDOUT, and 5xx to unknown', () => {
    expect(
      classifyStackApiResponse({ status: 1, stdout: '', stderr: 'gh: Bad credentials (HTTP 401)' }),
    ).toEqual({
      status: 'unknown',
      reason: 'REST stacks probe unauthorized (HTTP 401)',
    });
    expect(
      classifyStackApiResponse({
        status: null,
        stdout: '',
        stderr: '',
        error: Object.assign(new Error('enoent'), { code: 'ENOENT' }),
      }),
    ).toEqual({
      status: 'unknown',
      reason: 'gh CLI not found',
    });
    expect(
      classifyStackApiResponse({
        status: null,
        stdout: '',
        stderr: '',
        error: Object.assign(new Error('etimedout'), { code: 'ETIMEDOUT' }),
      }),
    ).toEqual({
      status: 'unknown',
      reason: 'stack API probe timed out',
    });
    expect(
      classifyStackApiResponse({
        status: 1,
        stdout: '',
        stderr: 'gh: Internal Server Error (HTTP 500)\nmore details',
      }),
    ).toEqual({
      status: 'unknown',
      reason: 'gh: Internal Server Error (HTTP 500)',
    });
  });
});

describe('probeStackApi', () => {
  const unexpectedProbe: StackApiProbeFn = () => {
    throw new Error('probe should not have been called');
  };

  test('returns unavailable for non-github forges without calling probe', () => {
    expect(
      probeStackApi({
        repo: 'org/repo',
        forge: 'gitlab',
        forgeChannel: 'gh',
        probe: unexpectedProbe,
      }),
    ).toEqual({
      status: 'unavailable',
      reason: 'native stack API is GitHub-only (forge=gitlab)',
    });
  });

  test('returns unknown for missing or invalid repo slugs without calling probe', () => {
    expect(
      probeStackApi({ repo: null, forge: 'github', forgeChannel: 'gh', probe: unexpectedProbe }),
    ).toEqual({ status: 'unknown', reason: 'no repository configured' });
    expect(
      probeStackApi({ repo: '-evil/repo', forge: 'github', forgeChannel: 'gh', probe: unexpectedProbe }),
    ).toEqual({ status: 'unknown', reason: 'invalid repository slug' });
    expect(
      probeStackApi({ repo: 'no-slash', forge: 'github', forgeChannel: 'gh', probe: unexpectedProbe }),
    ).toEqual({ status: 'unknown', reason: 'invalid repository slug' });
    for (const dotSlug of ['../users', './repo', 'owner/..', 'owner/.', '../..', './.']) {
      expect(
        probeStackApi({ repo: dotSlug, forge: 'github', forgeChannel: 'gh', probe: unexpectedProbe }),
      ).toEqual({ status: 'unknown', reason: 'invalid repository slug' });
    }
  });

  test('returns unknown when forgeChannel is null or mcp without calling probe', () => {
    for (const forgeChannel of [null, 'mcp'] as const) {
      expect(
        probeStackApi({
          repo: 'CorentinLumineau/blackhole',
          forge: 'github',
          forgeChannel,
          probe: unexpectedProbe,
        }),
      ).toEqual({ status: 'unknown', reason: 'no GitHub REST channel available' });
    }
  });

  test('calls repos/<repo>/stacks?per_page=1 for gh or rest channels and classifies result', () => {
    const seen: Array<{ endpoint: string; timeoutMs?: number }> = [];
    const probe: StackApiProbeFn = (endpoint, options) => {
      seen.push({ endpoint, timeoutMs: options?.timeoutMs });
      return { status: 0, stdout: '[]', stderr: '' };
    };
    const res = probeStackApi({
      repo: 'CorentinLumineau/blackhole',
      forgeChannel: 'rest',
      probe,
      timeoutMs: 2500,
    });
    expect(res).toEqual({ status: 'available', reason: null });
    expect(seen).toEqual([{ endpoint: 'repos/CorentinLumineau/blackhole/stacks?per_page=1', timeoutMs: 2500 }]);
  });
});

describe('useNativeStack', () => {
  test('returns true only when status is available (fails closed otherwise)', () => {
    expect(useNativeStack({ status: 'available', reason: null })).toBe(true);
    expect(useNativeStack({ status: 'unavailable', reason: 'HTTP 404' })).toBe(false);
    expect(useNativeStack({ status: 'unknown', reason: 'timeout' })).toBe(false);
    expect(useNativeStack(null)).toBe(false);
    expect(useNativeStack(undefined)).toBe(false);
  });
});
