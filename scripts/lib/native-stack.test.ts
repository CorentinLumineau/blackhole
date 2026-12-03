import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyStackApiResponse,
  guardNativeMember,
  readRecordedStackApi,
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

  test('maps HTTP 403 to unknown, never unavailable (rate limit or scope is not absence)', () => {
    const res = classifyStackApiResponse({
      status: 1,
      stdout: '',
      stderr: 'gh: Resource not accessible by integration (HTTP 403)',
    });
    expect(res.status).toBe('unknown');
    expect(res.reason).toContain('HTTP 403');
  });

  test('maps HTTP 422 to unknown', () => {
    expect(
      classifyStackApiResponse({ status: 1, stdout: '', stderr: 'gh: Unprocessable (HTTP 422)' }).status,
    ).toBe('unknown');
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

describe('probeStackApi forge default', () => {
  test('an absent forge is treated as github and reaches the probe', () => {
    let endpoint = '';
    const res = probeStackApi({
      repo: 'CorentinLumineau/blackhole',
      forgeChannel: 'gh',
      probe: (e) => {
        endpoint = e;
        return { status: 0, stdout: '[]', stderr: '' };
      },
    });
    expect(endpoint).toBe('repos/CorentinLumineau/blackhole/stacks?per_page=1');
    expect(res.status).toBe('available');
  });

  test('a 404 from the probe is unavailable through the shared isUnavailable predicate', () => {
    const res = probeStackApi({
      repo: 'CorentinLumineau/blackhole',
      forge: 'github',
      forgeChannel: 'gh',
      probe: () => ({ status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }),
    });
    expect(res.status).toBe('unavailable');
  });
});

describe('probeStackApi retries', () => {
  const base = { repo: 'CorentinLumineau/blackhole', forge: 'github', forgeChannel: 'gh' } as const;

  test('retries a persistent 502 twice (3 calls) then reports unknown', () => {
    let calls = 0;
    const res = probeStackApi({
      ...base,
      probe: () => {
        calls++;
        return { status: 1, stdout: '', stderr: 'gh: Bad Gateway (HTTP 502)' };
      },
    });
    expect(calls).toBe(3);
    expect(res.status).toBe('unknown');
  });

  test('recovers when a retry succeeds', () => {
    let calls = 0;
    const res = probeStackApi({
      ...base,
      probe: () => {
        calls++;
        return calls === 1
          ? { status: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)' }
          : { status: 0, stdout: '[]', stderr: '' };
      },
    });
    expect(calls).toBe(2);
    expect(res).toEqual({ status: 'available', reason: null });
  });

  test('does not retry 404 or 403 (1 call each)', () => {
    for (const code of [404, 403]) {
      let calls = 0;
      probeStackApi({
        ...base,
        probe: () => {
          calls++;
          return { status: 1, stdout: '', stderr: `gh: x (HTTP ${code})` };
        },
      });
      expect(calls).toBe(1);
    }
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

describe('guardNativeMember', () => {
  const member = (position: number) => ({ number: 100 + position, nativeStack: { number: 7, position, size: 3, bottom: 101 } });

  test('a PR outside any stack is always allowed, null or absent', () => {
    for (const action of ['retarget', 'merge', 'parent'] as const) {
      expect(guardNativeMember(action, { number: 5, nativeStack: null }).allowed).toBe(true);
      expect(guardNativeMember(action, { number: 5 }).allowed).toBe(true);
    }
  });

  test('a member of an unsupported stack is refused for every action', () => {
    const odd = { number: 105, nativeStack: { number: 7, position: 0, size: 0, unsupported: true } };
    for (const action of ['retarget', 'merge', 'parent'] as const) {
      const verdict = guardNativeMember(action, odd);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain('manual handling');
    }
  });

  test('retarget is refused at every position', () => {
    for (const position of [1, 2, 3]) {
      const verdict = guardNativeMember('retarget', member(position));
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain('native stack #7');
    }
  });

  test('merge is allowed at the bottom only and the refusal names the bottom PR', () => {
    expect(guardNativeMember('merge', member(1)).allowed).toBe(true);
    for (const position of [2, 3]) {
      const verdict = guardNativeMember('merge', member(position));
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain('#101');
    }
  });

  test('parent is allowed at the top only', () => {
    expect(guardNativeMember('parent', member(3)).allowed).toBe(true);
    expect(guardNativeMember('parent', member(1)).allowed).toBe(false);
    expect(guardNativeMember('parent', member(2)).allowed).toBe(false);
  });
});

describe('readRecordedStackApi', () => {
  const dirWith = (content: string | null): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-stack-'));
    if (content !== null) fs.writeFileSync(path.join(dir, 'run-context.json'), content);
    return dir;
  };

  test('reads the recorded status', () => {
    expect(readRecordedStackApi(dirWith(JSON.stringify({ stack_api: { status: 'available', reason: null } })))).toBe('available');
    expect(readRecordedStackApi(dirWith(JSON.stringify({ stack_api: { status: 'unavailable', reason: 'x' } })))).toBe('unavailable');
  });

  test('absent file, malformed JSON, missing or unknown value all read as unknown', () => {
    expect(readRecordedStackApi(dirWith(null))).toBe('unknown');
    expect(readRecordedStackApi(dirWith('{not json'))).toBe('unknown');
    expect(readRecordedStackApi(dirWith('{}'))).toBe('unknown');
    expect(readRecordedStackApi(dirWith(JSON.stringify({ stack_api: { status: 'bogus' } })))).toBe('unknown');
  });
});
