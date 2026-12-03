import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyNativeStack,
  classifyStackApiResponse,
  decideNativeStack,
  guardNativeMember,
  parentFromSnapshot,
  readRecordedStackApi,
  probeStackApi,
  useNativeStack,
  type NativeStackParent,
  type StackApiProbeFn,
  type StackCall,
} from './native-stack.ts';
import type { OpenPrSnapshot, SnapshotPr } from './open-pr-snapshot.ts';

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

describe('decideNativeStack', () => {
  const repo = 'owner/repo';
  const available = { status: 'available', reason: null } as const;
  const parent = (over: Partial<NativeStackParent> = {}): NativeStackParent => ({
    pr: 10,
    headRepo: repo,
    baseRef: 'main',
    headRef: 'blackhole/issue-1',
    nativeStack: null,
    openChildren: [11],
    ...over,
  });
  const decide = (over: { stackApi?: unknown; parent?: NativeStackParent | null } = {}) =>
    decideNativeStack({
      stackApi: 'stackApi' in over ? (over.stackApi as never) : available,
      repo,
      targetBranch: 'main',
      child: { pr: 11, headRepo: repo },
      parent: 'parent' in over ? (over.parent ?? null) : parent(),
    });

  test('linear chain: bottom parent on the target branch creates a stack', () => {
    const d = decide();
    expect(d.action).toBe('create');
    expect(d.reason).toContain('linear');
  });

  test('top of an open stack extends it', () => {
    const d = decide({ parent: parent({ baseRef: 'blackhole/issue-0', nativeStack: { number: 7, position: 2, size: 2, base: 'main' } }) });
    expect(d).toMatchObject({ action: 'extend', stack: 7 });
    expect(d.reason).toContain('top');
  });

  test('tree: a parent with two open children is manual', () => {
    const d = decide({ parent: parent({ openChildren: [11, 12] }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('children');
  });

  test('fan-out: the child is not among the parent open children is manual', () => {
    const d = decide({ parent: parent({ openChildren: [12] }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('children');
  });

  test('foreign parent (fork) is manual', () => {
    const d = decide({ parent: parent({ headRepo: 'fork/repo' }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('same repository');
  });

  test('foreign child (cross-repo) is manual', () => {
    const d = decideNativeStack({ stackApi: available, repo, targetBranch: 'main', child: { pr: 11, headRepo: null }, parent: parent() });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('same repository');
  });

  test('parent mid-stack is manual', () => {
    const d = decide({ parent: parent({ baseRef: 'x', nativeStack: { number: 7, position: 1, size: 3, base: 'main' } }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('top');
  });

  test('parent not based on the target branch (and not in a stack) is manual', () => {
    const d = decide({ parent: parent({ baseRef: 'release/1' }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('target branch');
  });

  test('extend onto a stack whose base is not the target branch is manual', () => {
    const d = decide({ parent: parent({ baseRef: 'x', nativeStack: { number: 7, position: 2, size: 2, base: 'release/1' } }) });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('target branch');
  });

  test('no parent is manual', () => {
    const d = decide({ parent: null });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('no parent');
  });

  test.each([
    ['unknown', { status: 'unknown', reason: 'x' }],
    ['unavailable', { status: 'unavailable', reason: 'x' }],
    ['null', null],
    ['undefined', undefined],
  ])('stack_api %s is manual', (_name, stackApi) => {
    const d = decide({ stackApi });
    expect(d.action).toBe('manual');
    expect(d.reason).toContain('stack API');
  });
});

describe('applyNativeStack', () => {
  const create = { action: 'create', reason: 'linear' } as const;
  const extend = { action: 'extend', stack: 7, reason: 'top' } as const;
  const run = (decision: Parameters<typeof applyNativeStack>[0], stderrs: (string | null)[]) => {
    const calls: { method: string; endpoint: string; body: unknown }[] = [];
    const call: StackCall = (method, endpoint, body) => {
      const stderr = stderrs[Math.min(calls.length, stderrs.length - 1)];
      calls.push({ method, endpoint, body });
      return stderr === null ? { status: 0, stdout: '{}', stderr: '' } : { status: 1, stdout: '', stderr };
    };
    return { result: applyNativeStack(decision, { repo: 'owner/repo', parentPr: 10, childPr: 11, call }), calls };
  };

  test('create posts [parent, child] to /stacks', () => {
    const { result, calls } = run(create, [null]);
    expect(result).toMatchObject({ action: 'created', attempts: 1 });
    expect(calls).toEqual([{ method: 'POST', endpoint: 'repos/owner/repo/stacks', body: { pull_requests: [10, 11] } }]);
  });

  test('extend posts only the child to /stacks/{n}/add', () => {
    const { result, calls } = run(extend, [null]);
    expect(result).toMatchObject({ action: 'extended', attempts: 1 });
    expect(calls).toEqual([{ method: 'POST', endpoint: 'repos/owner/repo/stacks/7/add', body: { pull_requests: [11] } }]);
  });

  test('a manual decision makes no call', () => {
    const { result, calls } = run({ action: 'manual', reason: 'tree' }, [null]);
    expect(result).toEqual({ action: 'manual', reason: 'tree', attempts: 0 });
    expect(calls).toHaveLength(0);
  });

  test('422 is manual after one attempt', () => {
    const { result } = run(create, ['gh: Validation Failed (HTTP 422)']);
    expect(result).toMatchObject({ action: 'manual', attempts: 1 });
    expect(result.reason).toContain('422');
  });

  test('403 is manual after one attempt', () => {
    const { result } = run(create, ['gh: Forbidden (HTTP 403)']);
    expect(result).toMatchObject({ action: 'manual', attempts: 1 });
    expect(result.reason).toContain('403');
  });

  test('409 twice then success is created after 3 attempts', () => {
    const { result } = run(create, ['gh: Conflict (HTTP 409)', 'gh: Conflict (HTTP 409)', null]);
    expect(result).toMatchObject({ action: 'created', attempts: 3 });
  });

  test('409 three times is manual after 3 attempts', () => {
    const { result } = run(create, ['gh: Conflict (HTTP 409)']);
    expect(result).toMatchObject({ action: 'manual', attempts: 3 });
    expect(result.reason).toContain('409');
  });

  test('a persistent 502 follows the probe retry then is manual', () => {
    const { result } = run(extend, ['gh: Bad Gateway (HTTP 502)']);
    expect(result).toMatchObject({ action: 'manual', attempts: 3 });
  });

  test('a timeout is retried then manual', () => {
    let n = 0;
    const call: StackCall = () => {
      n++;
      return { status: null as never, stdout: '', stderr: '', error: Object.assign(new Error('t'), { code: 'ETIMEDOUT' }) };
    };
    const result = applyNativeStack(create, { repo: 'owner/repo', parentPr: 10, childPr: 11, call });
    expect(n).toBe(3);
    expect(result.action).toBe('manual');
  });

  test('an invalid repo slug is manual with no call', () => {
    let n = 0;
    const result = applyNativeStack(create, { repo: '../x', parentPr: 10, childPr: 11, call: () => (n++, { status: 0, stdout: '', stderr: '' }) });
    expect(n).toBe(0);
    expect(result.action).toBe('manual');
  });
});

describe('parentFromSnapshot', () => {
  const pr = (number: number, headRefName: string, baseRefName: string, extra: Partial<SnapshotPr> = {}): SnapshotPr => ({
    number, headRefName, headSha: 'sha', baseRefName, isFork: false, draft: false, createdAt: null, files: [], ...extra,
  });
  const snap = (prs: SnapshotPr[]): OpenPrSnapshot & { status: 'ok' } => ({ status: 'ok', prs, filesSource: 'rest' });

  test('linear: a parent with one child and no native stack', () => {
    const s = snap([pr(10, 'a', 'main'), pr(11, 'b', 'a')]);
    expect(parentFromSnapshot(s, 'o/r', 10)).toEqual({ pr: 10, headRepo: 'o/r', baseRef: 'main', headRef: 'a', nativeStack: null, openChildren: [11] });
  });

  test('extend: the parent is the top of a two-member native stack', () => {
    const s = snap([
      pr(9, 'z', 'main', { nativeStack: { number: 5, position: 1, size: 2, bottom: 9 } }),
      pr(10, 'a', 'z', { nativeStack: { number: 5, position: 2, size: 2, bottom: 9 } }),
    ]);
    expect(parentFromSnapshot(s, 'o/r', 10)?.nativeStack).toEqual({ number: 5, position: 2, size: 2, base: 'main' });
  });

  test('unsupported ref reports position 0 and size 0 so extend refuses', () => {
    const s = snap([pr(10, 'a', 'main', { nativeStack: { number: 5, position: 0, size: 0, unsupported: true } })]);
    const parent = parentFromSnapshot(s, 'o/r', 10);
    expect(parent?.nativeStack).toEqual({ number: 5, position: 0, size: 0, base: '' });
    expect(decideNativeStack({ stackApi: { status: 'available', reason: null }, repo: 'o/r', targetBranch: 'main', child: { pr: 11, headRepo: 'o/r' }, parent: parent && { ...parent, openChildren: [11] } }).action).toBe('manual');
  });

  test('mid-stack: position below size is carried through', () => {
    const s = snap([
      pr(9, 'z', 'main', { nativeStack: { number: 5, position: 1, size: 2, bottom: 9 } }),
      pr(10, 'a', 'z', { nativeStack: { number: 5, position: 1, size: 2, bottom: 9 } }),
    ]);
    const n = parentFromSnapshot(s, 'o/r', 10)?.nativeStack;
    expect(n?.position).toBeLessThan(n?.size ?? 0);
  });

  test('fan-out: every open PR based on the parent head is listed', () => {
    const s = snap([pr(10, 'a', 'main'), pr(11, 'b', 'a'), pr(12, 'c', 'a')]);
    expect(parentFromSnapshot(s, 'o/r', 10)?.openChildren).toEqual([11, 12]);
  });

  test('a fork parent has no head repo and an absent parent is null', () => {
    const s = snap([pr(10, 'a', 'main', { isFork: true })]);
    expect(parentFromSnapshot(s, 'o/r', 10)?.headRepo).toBeNull();
    expect(parentFromSnapshot(s, 'o/r', 99)).toBeNull();
  });
});
