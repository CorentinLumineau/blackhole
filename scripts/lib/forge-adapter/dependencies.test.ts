import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'child_process';
import { EventEmitter } from 'events';
import { DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit, setGhConcurrencyLimit } from './cli.ts';
import {
  isUnavailable,
  parseBodyRefs,
  readDependencies,
  refKey,
  writeBodyRefs,
  writeDependencies,
  type BodyChannel,
  type NativeDependencyChannel,
  type NativeEdge,
} from './dependencies.ts';
import { syncSubIssues, type SubIssueEntry } from '../sub-issues.ts';
import * as glabCli from './glab-cli.ts';
import { GitHubForgeAdapter } from './github.ts';
import { GiteaForgeAdapter } from './gitea.ts';
import { GitLabForgeAdapter } from './gitlab.ts';
import * as gtCli from './gt-cli.ts';
import type { DependencyRef } from './types.ts';

const REPO = 'acme/app';
const issue = (number: number, repo = REPO): DependencyRef => ({ repo, number, kind: 'issue' });
const pr = (number: number, repo = REPO): DependencyRef => ({ repo, number, kind: 'pr' });

describe('refKey', () => {
  test('GitHub and Gitea share one number sequence, so kind does not change the key', () => {
    expect(refKey(issue(4), 'github')).toBe(refKey(pr(4), 'github'));
    expect(refKey(pr(4), 'gitea')).toBe('acme/app#4');
  });

  test('GitLab numbers issues and merge requests apart', () => {
    expect(refKey(issue(4), 'gitlab')).toBe('acme/app#4');
    expect(refKey(pr(4), 'gitlab')).toBe('acme/app!4');
  });
});

describe('PR body dependency lines', () => {
  test('reads same-repo, cross-repo and alias lines; ignores Part of and Closes', () => {
    const body = 'Closes #9\nPart of #1\n\n## Dependencies\nBlocked by #11\nDepends on other/lib#185\nAfter #12 merges\n';
    expect(parseBodyRefs(body, REPO, 'github')).toEqual([issue(11), issue(185, 'other/lib'), issue(12)]);
  });

  test('GitLab reads `!N` as a merge request and allows a nested group path', () => {
    const body = 'Blocked by !7\nBlocked by #8\nBlocked by group/sub/proj!3';
    expect(parseBodyRefs(body, 'group/app', 'gitlab')).toEqual([pr(7, 'group/app'), issue(8, 'group/app'), pr(3, 'group/sub/proj')]);
  });

  test('reads its own repo in another letter case as same-repo', () => {
    expect(parseBodyRefs('Blocked by ACME/App#11\nBlocked by Other/Lib#4', REPO, 'github')).toEqual([issue(11), issue(4, 'Other/Lib')]);
  });

  test('GitHub ignores a three-segment repo path, as the issue-body parser does', () => {
    expect(parseBodyRefs('Depends on acme/workflows/extra#3', REPO, 'github')).toEqual([]);
  });

  test('writes canonical lines under ## Dependencies and keeps every other line', () => {
    const body = 'Closes #9\n\n## Dependencies\nDepends on #11\nWhy: shared schema.\n\n## Notes\nx';
    const out = writeBodyRefs(body, [pr(12), pr(185, 'other/lib')], REPO, 'github');
    expect(out).toBe('Closes #9\n\n## Dependencies\nBlocked by #12\nBlocked by other/lib#185\nWhy: shared schema.\n\n## Notes\nx');
    expect(parseBodyRefs(out, REPO, 'github').map((r) => refKey(r, 'github'))).toEqual(['acme/app#12', 'other/lib#185']);
  });

  test('a line with a note stays while its ref is wanted and goes with it', () => {
    const noted = 'Closes #9\nDepends on #12 (shared schema)\nBlocked by other/lib#185.';
    expect(writeBodyRefs(noted, [pr(12), pr(185, 'other/lib')], REPO, 'github')).toBe(
      'Closes #9\nDepends on #12 (shared schema)\n\n## Dependencies\nBlocked by other/lib#185',
    );
    expect(writeBodyRefs(noted, [], REPO, 'github')).toBe('Closes #9');
  });

  test('GitLab writes a merge request as `!N`', () => {
    expect(writeBodyRefs('', [pr(7, 'group/app')], 'group/app', 'gitlab')).toBe('## Dependencies\nBlocked by !7');
  });

  test('an empty set removes every dependency line', () => {
    expect(writeBodyRefs('Closes #9\n\n## Dependencies\nBlocked by #11', [], REPO, 'github')).toBe('Closes #9\n\n## Dependencies');
  });
});

const T = { issue: 9, pr: 5 };
const native = (r: DependencyRef): DependencyRef => ({ ...r, via: 'native' });
const body = (r: DependencyRef): DependencyRef => ({ ...r, via: 'body' });

/** An in-memory forge: native edges of one target (native: false = no native feature) and its PR body. */
function fakeForge(opts: { native: boolean; holds?: (ref: DependencyRef) => boolean; edges?: DependencyRef[]; body?: string }) {
  const log: string[] = [];
  let edges: NativeEdge[] = (opts.edges ?? []).map((ref, i) => ({ ref, handle: i + 100 }));
  let text = opts.body ?? 'Closes #9';
  const channel: NativeDependencyChannel = {
    list: () => (opts.native ? edges : null),
    holds: opts.holds ?? (() => true),
    add: (_t, ref) => {
      log.push(`add ${refKey(ref, 'github')}`);
      edges = [...edges, { ref: { repo: ref.repo, number: ref.number, kind: ref.kind }, handle: edges.length + 200 }];
    },
    remove: (_t, edge) => {
      log.push(`remove ${refKey(edge.ref, 'github')}`);
      edges = edges.filter((e) => e.handle !== edge.handle);
    },
  };
  const bodies: BodyChannel = {
    read: () => text,
    write: (_pr, next) => {
      log.push('write body');
      text = next;
    },
  };
  return { channel, bodies, log, body: () => text };
}

describe('readDependencies / writeDependencies', () => {
  test('the read is native edges plus body lines, each once, each tagged with its channel', async () => {
    const f = fakeForge({ native: true, edges: [issue(12)], body: 'Blocked by #12\nBlocked by #13' });
    expect(await readDependencies('github', REPO, T, f.channel, f.bodies)).toEqual({ native: true, blockedBy: [native(issue(12)), body(issue(13))] });
  });

  test('native edges are added and removed to match the set, and stray body lines are cleared', async () => {
    const f = fakeForge({ native: true, edges: [issue(12)], body: 'Closes #9\nBlocked by #13' });
    const after = await writeDependencies('github', REPO, T, [issue(14)], f.channel, f.bodies);
    expect(f.log).toEqual(['remove acme/app#12', 'add acme/app#14', 'write body']);
    expect(after).toEqual({ native: true, blockedBy: [native(issue(14))] });
    expect(f.body()).toBe('Closes #9');
  });

  test('a second write of the same set writes nothing', async () => {
    const f = fakeForge({ native: true, edges: [issue(14)] });
    await writeDependencies('github', REPO, T, [issue(14), issue(14)], f.channel, f.bodies);
    expect(f.log).toEqual([]);
  });

  test('without a native feature every edge is a body line', async () => {
    const f = fakeForge({ native: false });
    const after = await writeDependencies('github', REPO, T, [issue(12)], f.channel, f.bodies);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #12');
    expect(after).toEqual({ native: false, blockedBy: [body(issue(12))] });
  });

  test('a same-repo body line passed back without its channel tag is promoted to a native edge', async () => {
    const f = fakeForge({ native: true, body: 'Closes #9\nBlocked by #3' });
    await writeDependencies('github', REPO, T, [issue(3)], f.channel, f.bodies);
    expect(f.log).toEqual(['add acme/app#3', 'write body']);
    expect(f.body()).toBe('Closes #9');
  });

  test('an edge the native channel cannot hold goes to the body; an edge read from a channel stays in it', async () => {
    const f = fakeForge({ native: true, holds: (r) => r.kind === 'issue', edges: [issue(4, 'other/lib')] });
    await writeDependencies('github', REPO, T, [issue(3), pr(8), native(issue(4, 'other/lib'))], f.channel, f.bodies);
    expect(f.log).toEqual(['add acme/app#3', 'write body']);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #8');
  });

  test('supports async NativeDependencyChannel and BodyChannel implementations', async () => {
    const f = fakeForge({ native: true, edges: [issue(12)], body: 'Closes #9\nBlocked by #13' });
    const asyncNative: NativeDependencyChannel = {
      list: async (t) => Promise.resolve(f.channel.list(t)),
      holds: f.channel.holds,
      add: async (t, r) => Promise.resolve(f.channel.add(t, r)),
      remove: async (t, e) => Promise.resolve(f.channel.remove(t, e)),
    };
    const asyncBodies: BodyChannel = {
      read: async (p) => Promise.resolve(f.bodies.read(p)),
      write: async (p, text) => Promise.resolve(f.bodies.write(p, text)),
    };
    expect(await readDependencies('github', REPO, T, asyncNative, asyncBodies)).toEqual({
      native: true,
      blockedBy: [native(issue(12)), body(issue(13))],
    });
    const after = await writeDependencies('github', REPO, T, [issue(14)], asyncNative, asyncBodies);
    expect(f.log).toEqual(['remove acme/app#12', 'add acme/app#14', 'write body']);
    expect(after).toEqual({ native: true, blockedBy: [native(issue(14))] });
  });

  test('writeDependencies with initial state performs zero extra reads and returns identical ForgeDependencies', async () => {
    const f = fakeForge({ native: true, holds: (r) => r.repo === REPO && r.kind === 'issue', edges: [issue(12)], body: 'Closes #9\nBlocked by #13' });
    let listCalls = 0;
    let bodyReadCalls = 0;
    const initialEdges = await f.channel.list(T);
    const initialBody = await f.bodies.read(T.pr);
    const countingNative: NativeDependencyChannel = {
      ...f.channel,
      list: (t) => (listCalls++, f.channel.list(t)),
    };
    const countingBodies: BodyChannel = {
      ...f.bodies,
      read: (p) => (bodyReadCalls++, f.bodies.read(p)),
    };
    const after = await writeDependencies(
      'github',
      REPO,
      T,
      [issue(14), pr(20, 'other/lib')],
      countingNative,
      countingBodies,
      { edges: initialEdges, body: initialBody },
    );
    expect(listCalls).toBe(0);
    expect(bodyReadCalls).toBe(0);
    expect(after).toEqual(await readDependencies('github', REPO, T, f.channel, f.bodies));
    expect(after).toEqual({ native: true, blockedBy: [native(issue(14)), body(issue(20, 'other/lib'))] });

    // Unavailable native feature (edges: null) with initial body performs zero extra reads.
    const fNoNative = fakeForge({ native: false, body: 'Closes #9' });
    let noNativeLists = 0;
    let noNativeReads = 0;
    const afterNoNative = await writeDependencies(
      'github',
      REPO,
      T,
      [issue(12)],
      { ...fNoNative.channel, list: (t) => (noNativeLists++, fNoNative.channel.list(t)) },
      { ...fNoNative.bodies, read: (p) => (noNativeReads++, fNoNative.bodies.read(p)) },
      { edges: null, body: 'Closes #9' },
    );
    expect(noNativeLists).toBe(0);
    expect(noNativeReads).toBe(0);
    expect(afterNoNative).toEqual({ native: false, blockedBy: [body(issue(12))] });

    // Pre-PR target (pr: null) with initial edges performs zero extra reads and never touches bodies.
    const fPrePr = fakeForge({ native: true });
    let prePrLists = 0;
    let prePrReads = 0;
    const afterPrePr = await writeDependencies(
      'github',
      REPO,
      { issue: 9, pr: null },
      [issue(12)],
      { ...fPrePr.channel, list: (t) => (prePrLists++, fPrePr.channel.list(t)) },
      { ...fPrePr.bodies, read: (p) => (prePrReads++, fPrePr.bodies.read(p)) },
      { edges: [] },
    );
    expect(prePrLists).toBe(0);
    expect(prePrReads).toBe(0);
    expect(afterPrePr).toEqual({ native: true, blockedBy: [native(issue(12))] });
  });
});

describe('isUnavailable', () => {
  test('404 and 410 mean no such feature; a 403 (rate limit, token scope) does not', () => {
    expect(isUnavailable('gh: Not Found (HTTP 404)')).toBe(true);
    expect(isUnavailable('gt api GET x failed: HTTP 410')).toBe(true);
    expect(isUnavailable('gh: API rate limit exceeded (HTTP 403)')).toBe(false);
  });

  test('a 403 on issue #404 or on a slug ending -404 is not a missing feature: only the HTTP status counts', () => {
    expect(isUnavailable('gh: Resource not accessible by integration for repos/o/r/issues/404/dependencies/blocked_by (HTTP 403)')).toBe(false);
    expect(isUnavailable('gt api GET repos/o/app-404/issues/9/dependencies failed: HTTP 403')).toBe(false);
    expect(isUnavailable('glab: 410 Gone (HTTP 410)')).toBe(true);
  });
});

// ---- Backends: each test drives the real adapter against a recorded forge (fixture replies). ----

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  while (spies.length) spies.pop()!.mockRestore();
  setGhConcurrencyLimit(DEFAULT_GH_CONCURRENCY);
});

/** Creates a fake async child process that captures stdin before resolving via `handler`. */
function mockAsyncSpawn(
  handler: (cmd: string, args: string[], input?: string) => { status: number; stdout: string; stderr: string; delayMs?: number },
): ReturnType<typeof spyOn> {
  return spyOn(childProcess, 'spawn').mockImplementation(((cmd: string, args: string[]) => {
    const child = new EventEmitter() as childProcess.ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: EventEmitter & { write: (chunk: string | Buffer) => boolean; end: (chunk?: string | Buffer) => void };
      kill: () => boolean;
    };
    child.stdout = new EventEmitter() as never;
    child.stderr = new EventEmitter() as never;
    let stdinBuf = '';
    let dispatched = false;
    const finish = () => {
      if (dispatched) return;
      dispatched = true;
      const res = handler(cmd, args, stdinBuf || undefined);
      const emit = () => {
        if (res.stdout) child.stdout.emit('data', Buffer.from(res.stdout, 'utf-8'));
        if (res.stderr) child.stderr.emit('data', Buffer.from(res.stderr, 'utf-8'));
        child.emit('close', res.status, null);
      };
      if (res.delayMs && res.delayMs > 0) setTimeout(emit, res.delayMs);
      else queueMicrotask(emit);
    };
    child.stdin = Object.assign(new EventEmitter(), {
      write: (chunk: string | Buffer) => {
        stdinBuf += String(chunk);
        return true;
      },
      end: (chunk?: string | Buffer) => {
        if (chunk !== undefined) stdinBuf += String(chunk);
        finish();
      },
    }) as never;
    child.kill = () => true;
    return child;
  }) as never);
}

describe('GitHub getDependencies / setDependencies (REST)', () => {
  /**
   * A GitHub repo as the REST API behaves: issues 9, 12 and 13, pull requests 5 and 20. blocked_by
   * joins issues only: on a PR, or with a PR as the blocker, it answers 422 "Source issue may only
   * be an issue". `mode` 404 is a repo without the feature, 403 a rate limit.
   */
  function github(mode: 'ok' | '404' | '403' = 'ok', named = 'o/r') {
    const calls: string[] = [];
    const ISSUES: Record<number, { id: number; pull_request?: unknown }> = { 9: { id: 909 }, 12: { id: 912 }, 13: { id: 913 }, 5: { id: 905, pull_request: {} }, 20: { id: 920, pull_request: {} } };
    const byId = (id: number) => Number(Object.entries(ISSUES).find(([, v]) => v.id === id)![0]);
    let blockers: number[] = [12];
    let text = 'Closes #9';
    const syncSpy = spyOn(childProcess, 'spawnSync').mockImplementation(() => {
      throw new Error('unexpected synchronous spawnSync call');
    });
    spies.push(
      syncSpy,
      mockAsyncSpawn((_cmd, args, input) => {
        const [, , method, endpoint] = args;
        calls.push(`${method} ${endpoint}${input ? ` ${input}` : ''}`);
        const ok = (stdout: unknown) => ({ status: 0, stdout: JSON.stringify(stdout), stderr: '' });
        const fail = (stderr: string) => ({ status: 1, stdout: '', stderr });
        const dep = endpoint.match(/^repos\/o\/r\/issues\/(\d+)\/dependencies\/blocked_by/);
        if (dep) {
          if (mode === '404') return fail('gh: Not Found (HTTP 404)');
          if (mode === '403') return fail('gh: API rate limit exceeded (HTTP 403)');
          if (ISSUES[Number(dep[1])]?.pull_request) return fail('gh: Validation Failed: Source issue may only be an issue (HTTP 422)');
          if (method === 'GET') return ok(blockers.map((n) => ({ id: ISSUES[n]!.id, number: n, repository_url: `https://api.github.com/repos/${named}` })));
          if (method === 'POST') {
            const n = byId(JSON.parse(input!).issue_id);
            if (ISSUES[n]?.pull_request) return fail('gh: Validation Failed: Source issue may only be an issue (HTTP 422)');
            blockers = [...blockers, n];
          }
          if (method === 'DELETE') blockers = blockers.filter((n) => !endpoint.endsWith(`/${ISSUES[n]!.id}`));
          return ok(null);
        }
        const one = endpoint.match(/^repos\/o\/r\/issues\/(\d+)$/);
        if (one) return ok({ number: Number(one[1]), ...ISSUES[Number(one[1])] });
        if (endpoint === 'repos/o/r/pulls/5') {
          if (method === 'PATCH') text = JSON.parse(input!).body;
          return ok({ number: 5, title: 'p', body: text, head: { ref: 'f', sha: 's' }, state: 'open', merged_at: null });
        }
        throw new Error(`unexpected gh api ${method} ${endpoint}`);
      }),
    );
    return { calls, body: () => text, syncSpy };
  }
  const gh = () => new GitHubForgeAdapter('o/r');

  test('an edge that names this repo in another letter case is this repo\'s; another repo stays another', async () => {
    github('ok', 'O/R');
    expect((await gh().getDependencies({ issue: 9, pr: 5 })).blockedBy).toEqual([native(issue(12, 'o/r'))]);
    spies.splice(0).forEach((s) => s.mockRestore());
    github('ok', 'O/R2');
    expect((await gh().getDependencies({ issue: 9, pr: 5 })).blockedBy).toEqual([native(issue(12, 'O/R2'))]);
  });

  test('reads blocked_by on the ISSUE, not on its PR', async () => {
    const f = github();
    expect(await gh().getDependencies({ issue: 9, pr: 5 })).toEqual({ native: true, blockedBy: [native(issue(12, 'o/r'))] });
    expect(f.calls[0]).toBe('GET repos/o/r/issues/9/dependencies/blocked_by?per_page=100&page=1');
    expect(f.syncSpy).not.toHaveBeenCalled();
  });

  test('the fixture refuses a PR-sourced edge with 422, as GitHub does', async () => {
    github();
    await expect(gh().getDependencies({ issue: 5, pr: 5 })).rejects.toThrow('Source issue may only be an issue');
  });

  test('issue 9 blocked by issue 13: DELETE and POST on the issue, posting the blocker issue id', async () => {
    const f = github();
    const after = await gh().setDependencies({ issue: 9, pr: 5 }, [issue(13, 'o/r')]);
    expect(f.calls).toContain('DELETE repos/o/r/issues/9/dependencies/blocked_by/912');
    expect(f.calls).toContain('POST repos/o/r/issues/9/dependencies/blocked_by {"issue_id":913}');
    expect(f.calls.some((c) => c.includes('issues/5/dependencies'))).toBe(false);
    expect(after).toEqual({ native: true, blockedBy: [native(issue(13, 'o/r'))] });
    expect(f.syncSpy).not.toHaveBeenCalled();
  });

  test('a PR blocker, a cross-repo blocker and a PR with no queue issue are PR-body lines', async () => {
    const f = github();
    await gh().setDependencies({ issue: 9, pr: 5 }, [issue(12, 'o/r'), pr(20, 'o/r'), pr(185, 'other/lib')]);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #20\nBlocked by other/lib#185');
    expect(f.calls.some((c) => c.startsWith('POST'))).toBe(false);
    const f2 = github();
    await gh().setDependencies({ issue: null, pr: 5 }, [issue(12, 'o/r')]);
    expect(f2.calls.some((c) => c.includes('/dependencies/'))).toBe(false);
    expect(f2.body()).toContain('Blocked by #12');
  });

  test('a repo without the feature (404) gets body lines, and the read says native: false', async () => {
    const f = github('404');
    const after = await gh().setDependencies({ issue: 9, pr: 5 }, [issue(12, 'o/r')]);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #12');
    expect(after).toEqual({ native: false, blockedBy: [body(issue(12, 'o/r'))] });
  });

  test('a 403 on issue #404 fails loudly too: the number in the path is not a status', async () => {
    const calls: string[] = [];
    spies.push(
      mockAsyncSpawn((_cmd, args) => {
        const [, , method, endpoint] = args;
        calls.push(`${method} ${endpoint}`);
        if (endpoint.includes('/dependencies/')) {
          return { status: 1, stdout: '', stderr: 'gh: Resource not accessible for repos/o/r/issues/404/dependencies/blocked_by (HTTP 403)' };
        }
        const pr = { number: 5, title: 'p', body: 'Closes #404', head: { ref: 'f', sha: 's' }, state: 'open', merged_at: null };
        return { status: 0, stdout: JSON.stringify(pr), stderr: '' };
      }),
    );
    await expect(gh().setDependencies({ issue: 404, pr: 5 }, [issue(12, 'o/r')])).rejects.toThrow('HTTP 403');
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false);
  });

  test('a 403 fails loudly and never switches to body lines', async () => {
    const f = github('403');
    await expect(gh().setDependencies({ issue: 9, pr: 5 }, [issue(12, 'o/r')])).rejects.toThrow('HTTP 403');
    expect(f.body()).toBe('Closes #9');
  });

  test('10-PR, 5-write sync sharing one blocker drops REST calls to 18 with zero GET /pulls/{pr}', async () => {
    const calls: string[] = [];
    const prs = Array.from({ length: 10 }, (_, idx) => {
      const issueNum = idx + 1;
      const prNum = 101 + idx;
      return {
        number: prNum,
        title: `PR #${prNum}`,
        body: `Closes #${issueNum}`,
        head: { ref: `feat-${issueNum}`, sha: `sha-${issueNum}` },
        base: { ref: 'main' },
        state: 'open',
        merged_at: null,
      };
    });
    const issues = Array.from({ length: 10 }, (_, idx) => ({
      number: idx + 1,
      title: `Issue #${idx + 1}`,
      body: '',
      labels: [],
      milestone: null,
      state: 'open',
    }));
    const blockersByIssue = new Map<number, number[]>();
    const syncSpy = spyOn(childProcess, 'spawnSync');
    spies.push(
      syncSpy,
      mockAsyncSpawn((_cmd, args, input) => {
        const [, , method, endpoint] = args;
        calls.push(`${method} ${endpoint}${input ? ` ${input}` : ''}`);
        const ok = (stdout: unknown) => ({ status: 0, stdout: JSON.stringify(stdout), stderr: '' });
        if (method === 'GET' && endpoint.startsWith('repos/o/r/pulls?')) return ok(prs);
        if (method === 'GET' && endpoint.startsWith('repos/o/r/issues?')) return ok(issues);
        const dep = endpoint.match(/^repos\/o\/r\/issues\/(\d+)\/dependencies\/blocked_by/);
        if (dep) {
          const n = Number(dep[1]);
          if (method === 'GET') {
            return ok((blockersByIssue.get(n) ?? []).map((b) => ({ id: 9000 + b, number: b, repository_url: 'https://api.github.com/repos/o/r' })));
          }
          if (method === 'POST') {
            const id = JSON.parse(input!).issue_id as number;
            blockersByIssue.set(n, [...(blockersByIssue.get(n) ?? []), id - 9000]);
            return ok(null);
          }
        }
        if (method === 'GET' && endpoint === 'repos/o/r/issues/99') return ok({ id: 9099, number: 99 });
        throw new Error(`unexpected gh api ${method} ${endpoint}`);
      }),
    );

    const adapter = gh();
    await Promise.all([adapter.prList({ state: 'open' }), adapter.issueList({ state: 'open' })]);
    for (let i = 1; i <= 10; i++) {
      expect(await adapter.getDependencies({ issue: i, pr: 100 + i })).toEqual({ native: true, blockedBy: [] });
    }
    for (let i = 1; i <= 5; i++) {
      expect(await adapter.setDependencies({ issue: i, pr: 100 + i }, [issue(99, 'o/r')])).toEqual({
        native: true,
        blockedBy: [native(issue(99, 'o/r'))],
      });
    }

    // 2 list + 10 native planning + 1 cached blocker lookup + 5 native posts = 18 calls.
    expect(calls.length).toBe(18);
    expect(calls.filter((c) => /^GET repos\/o\/r\/pulls\/\d+/.test(c))).toEqual([]);
    expect(calls.filter((c) => c === 'GET repos/o/r/issues/99').length).toBe(1);
    expect(calls.filter((c) => c.startsWith('POST ')).length).toBe(5);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  test('partial write failure evicts nativeEdgesCache and does not update prBodyCache', async () => {
    const calls: string[] = [];
    let failPost = true;
    let failPatch = true;
    let blockers: number[] = [];
    let text = 'Closes #9';
    spies.push(
      mockAsyncSpawn((_cmd, args, input) => {
        const [, , method, endpoint] = args;
        calls.push(`${method} ${endpoint}`);
        const ok = (stdout: unknown) => ({ status: 0, stdout: JSON.stringify(stdout), stderr: '' });
        const fail = (stderr: string) => ({ status: 1, stdout: '', stderr });
        if (method === 'GET' && endpoint.startsWith('repos/o/r/pulls?')) {
          return ok([{ number: 5, title: 'p', body: text, head: { ref: 'f', sha: 's' }, state: 'open', merged_at: null }]);
        }
        if (endpoint.startsWith('repos/o/r/issues/9/dependencies/blocked_by')) {
          if (method === 'GET') return ok(blockers.map((n) => ({ id: 900 + n, number: n, repository_url: 'https://api.github.com/repos/o/r' })));
          if (method === 'POST') {
            if (failPost) return fail('gh: Internal Server Error (HTTP 500)');
            blockers = [...blockers, 13];
            return ok(null);
          }
        }
        if (endpoint === 'repos/o/r/issues/13') return ok({ id: 913, number: 13 });
        if (endpoint === 'repos/o/r/pulls/5' && method === 'PATCH') {
          if (failPatch) return fail('gh: Internal Server Error (HTTP 500)');
          text = JSON.parse(input!).body;
          return ok({ number: 5, title: 'p', body: text, head: { ref: 'f', sha: 's' }, state: 'open', merged_at: null });
        }
        throw new Error(`unexpected gh api ${method} ${endpoint}`);
      }),
    );

    const adapter = gh();
    await adapter.prList({ state: 'open' });
    await adapter.getDependencies({ issue: 9, pr: 5 });

    // First write fails on POST -> nativeEdgesCache must be evicted.
    await expect(adapter.setDependencies({ issue: 9, pr: 5 }, [issue(13, 'o/r')])).rejects.toThrow('HTTP 500');
    const callsBeforeRetry = calls.length;
    failPost = false;
    await adapter.setDependencies({ issue: 9, pr: 5 }, [issue(13, 'o/r')]);
    // Retry must have re-listed native blockers live instead of using evicted cache.
    expect(calls.slice(callsBeforeRetry)).toContain('GET repos/o/r/issues/9/dependencies/blocked_by?per_page=100&page=1');

    // Body PATCH failure must not poison prBodyCache.
    await adapter.getDependencies({ issue: 9, pr: 5 });
    await expect(adapter.setDependencies({ issue: 9, pr: 5 }, [issue(13, 'o/r'), pr(185, 'other/lib')])).rejects.toThrow('HTTP 500');
    const afterFailedPatch = await adapter.getDependencies({ issue: 9, pr: 5 });
    expect(afterFailedPatch).toEqual({ native: true, blockedBy: [native(issue(13, 'o/r'))] });
  });

  test('cached pull-request blocker in issueIdCache still throws before any POST', async () => {
    const f = github();
    const adapter = gh();
    // Passing PR #20 typed as kind: 'issue' triggers native.add's GET /issues/20 check.
    await expect(adapter.setDependencies({ issue: 9, pr: 5 }, [issue(12, 'o/r'), issue(20, 'o/r')])).rejects.toThrow(
      '#20 is a pull request; GitHub blocked_by joins issues only',
    );
    await expect(adapter.setDependencies({ issue: 9, pr: 5 }, [issue(12, 'o/r'), issue(20, 'o/r')])).rejects.toThrow(
      '#20 is a pull request; GitHub blocked_by joins issues only',
    );
    expect(f.calls.filter((c) => c === 'GET repos/o/r/issues/20').length).toBe(1);
    expect(f.calls.some((c) => c.startsWith('POST '))).toBe(false);
  });

  test('12 concurrent getDependencies calls overlap on the event loop without exceeding getGhConcurrencyLimit()', async () => {
    let active = 0;
    let peak = 0;
    const syncSpy = spyOn(childProcess, 'spawnSync');
    spies.push(
      syncSpy,
      spyOn(childProcess, 'spawn').mockImplementation(((_cmd: string, args: string[]) => {
        active++;
        peak = Math.max(peak, active);
        const [, , , endpoint] = args;
        const child = new EventEmitter() as childProcess.ChildProcess & { stdout: EventEmitter; stderr: EventEmitter };
        child.stdout = new EventEmitter() as never;
        child.stderr = new EventEmitter() as never;
        (child as unknown as { stdin: unknown }).stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
        (child as unknown as { kill: () => boolean }).kill = () => true;
        setTimeout(() => {
          active--;
          const body = endpoint.includes('/dependencies/blocked_by')
            ? JSON.stringify([])
            : JSON.stringify({ number: 1, title: 'p', body: '', head: { ref: 'f', sha: 's' }, state: 'open', merged_at: null });
          child.stdout.emit('data', Buffer.from(body, 'utf-8'));
          child.emit('close', 0, null);
        }, 40);
        return child;
      }) as never),
    );

    const adapter = gh();
    const start = performance.now();
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, idx) => adapter.getDependencies({ issue: idx + 1, pr: null })),
    );
    const elapsed = performance.now() - start;

    expect(results).toHaveLength(12);
    expect(results.every((r) => r.native)).toBe(true);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(getGhConcurrencyLimit());
    // 12 x 40ms sequentially = 480ms; at concurrency 6 it finishes in ~80ms.
    expect(elapsed).toBeLessThan(300);
    expect(syncSpy).not.toHaveBeenCalled();
  });
});

describe('Gitea getDependencies / setDependencies (gt api)', () => {
  const blocker = (number: number, repo = 'owner/repo') => ({ number, pull_request: null, repository: { full_name: repo } });
  function gitea(mode: 'ok' | '404' | '403' = 'ok', blockers = [blocker(12)], cap = 50) {
    const calls: string[] = [];
    let text = 'Closes #9';
    spies.push(
      spyOn(gtCli, 'runGtApiJsonAsync').mockImplementation((async (method: string, endpoint: string, body?: unknown) => {
        const data = body === undefined ? undefined : JSON.stringify(body);
        calls.push(`${method} ${endpoint}${data ? ` ${data}` : ''}`);
        const ok = (reply: unknown) => ({ data: reply, headers: 'HTTP/1.1 200 OK\n' });
        if (endpoint.startsWith('repos/owner/repo/issues/9/dependencies')) {
          if (mode !== 'ok') throw new Error(`Error: x (HTTP ${mode} ${method} /api/v1/${endpoint})`);
          const meta = body as { index: number; owner: string; repo: string } | undefined;
          if (method === 'DELETE') blockers = blockers.filter((b) => b.number !== meta!.index);
          if (method === 'POST') blockers = [...blockers, { number: meta!.index, pull_request: null, repository: { full_name: `${meta!.owner}/${meta!.repo}` } }];
          const page = Number(/page=(\d+)/.exec(endpoint)?.[1]);
          return ok(method === 'GET' ? blockers.slice((page - 1) * cap, page * cap) : null);
        }
        if (endpoint === 'repos/owner/repo/pulls/5') {
          if (method === 'PATCH') text = (body as { body: string }).body;
          return ok({ number: 5, title: 'p', body: text, head: { ref: 'f', sha: 's' }, base: { ref: 'main' } });
        }
        throw new Error(`unexpected gt api ${method} ${endpoint}`);
      }) as never),
    );
    return { calls, body: () => text };
  }
  const giteaAdapter = () => new GiteaForgeAdapter('host/owner/repo');

  test('reads the issue dependencies with the host stripped from the repo', async () => {
    gitea();
    expect(await giteaAdapter().getDependencies({ issue: 9, pr: 5 })).toEqual({ native: true, blockedBy: [native(issue(12, 'owner/repo'))] });
  });

  test('reads its own repo in another letter case as this repo', async () => {
    gitea('ok', [blocker(12, 'Owner/Repo'), blocker(13, 'Owner/Other')]);
    expect((await giteaAdapter().getDependencies({ issue: 9, pr: 5 })).blockedBy).toEqual([native(issue(12, 'owner/repo')), native(issue(13, 'Owner/Other'))]);
  });

  test('reads every blocker on a server that caps its pages', async () => {
    gitea('ok', [blocker(12), blocker(13), blocker(14)], 2);
    expect((await giteaAdapter().getDependencies({ issue: 9, pr: 5 })).blockedBy).toEqual([12, 13, 14].map((n) => native(issue(n, 'owner/repo'))));
  });

  test('adds and removes on the issue by owner, repo and index', async () => {
    const f = gitea();
    const after = await giteaAdapter().setDependencies({ issue: 9, pr: 5 }, [issue(30, 'owner/repo')]);
    expect(f.calls).toContain('DELETE repos/owner/repo/issues/9/dependencies {"owner":"owner","repo":"repo","index":12}');
    expect(f.calls).toContain('POST repos/owner/repo/issues/9/dependencies {"owner":"owner","repo":"repo","index":30}');
    expect(after.blockedBy).toEqual([native(issue(30, 'owner/repo'))]);
  });

  test('dependencies turned off (404) fall back to body lines; a 403 throws', async () => {
    const f = gitea('404');
    await giteaAdapter().setDependencies({ issue: 9, pr: 5 }, [issue(12, 'owner/repo'), pr(4, 'other/lib')]);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #12\nBlocked by other/lib#4');
    spies.pop()!.mockRestore();
    gitea('403');
    await expect(giteaAdapter().getDependencies({ issue: 9, pr: 5 })).rejects.toThrow('HTTP 403');
  });
});

describe('GitLab getDependencies / setDependencies (glab api)', () => {
  function gitlab(mode: 'ok' | '404' | '403' = 'ok', named = 'group/app') {
    const calls: string[] = [];
    let blocks = [{ id: 81, blocking_merge_request: { iid: 12, references: { full: `${named}!12` } } }];
    let text = 'Closes #9';
    spies.push(
      spyOn(glabCli, 'runGlabText').mockImplementation((args: string[]) => {
        calls.push(args.join(' '));
        if (args[0] === 'mr' && args[1] === 'update') {
          text = args[args.indexOf('--description') + 1];
          return '';
        }
        const [, endpoint, , method] = args;
        if (endpoint.startsWith('projects/group%2Fapp/merge_requests/5/blocks')) {
          if (mode !== 'ok') throw new Error(`glab: (HTTP ${mode})`);
          if (method === 'DELETE') blocks = blocks.filter((b) => !endpoint.endsWith(`/${b.id}`));
          if (method === 'POST') blocks = [...blocks, { id: 90, blocking_merge_request: { iid: 7, references: { full: 'group/app!7' } } }];
          return JSON.stringify(method === 'GET' ? blocks : {});
        }
        if (endpoint === 'projects/group%2Fapp/merge_requests/7') return JSON.stringify({ id: 4007, iid: 7 });
        throw new Error(`unexpected glab ${args.join(' ')}`);
      }),
      spyOn(glabCli, 'runGlabJson').mockImplementation(() => ({ iid: 5, title: 'm', description: text, state: 'opened' })),
    );
    return { calls, body: () => text };
  }
  const glab = () => new GitLabForgeAdapter('group/app');

  test('reads blocking merge requests of the MR', async () => {
    gitlab();
    expect(await glab().getDependencies({ issue: 9, pr: 5 })).toEqual({ native: true, blockedBy: [native(pr(12, 'group/app'))] });
  });

  test('reads its own project in another letter case as this project', async () => {
    gitlab('ok', 'Group/App');
    expect((await glab().getDependencies({ issue: 9, pr: 5 })).blockedBy).toEqual([native(pr(12, 'group/app'))]);
  });

  test('a merge request blocker is native (by global id); an issue blocker is a body line', async () => {
    const f = gitlab();
    const after = await glab().setDependencies({ issue: 9, pr: 5 }, [pr(7, 'group/app'), issue(3, 'group/app')]);
    expect(f.calls).toContain('api projects/group%2Fapp/merge_requests/5/blocks/81 --method DELETE');
    expect(f.calls).toContain('api projects/group%2Fapp/merge_requests/5/blocks?blocking_merge_request_id=4007 --method POST');
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by #3');
    expect(after.blockedBy).toEqual([native(pr(7, 'group/app')), body(issue(3, 'group/app'))]);
  });

  test('a project without the feature (404) writes `!N` body lines', async () => {
    const f = gitlab('404');
    const after = await glab().setDependencies({ issue: 9, pr: 5 }, [pr(12, 'group/app')]);
    expect(f.body()).toBe('Closes #9\n\n## Dependencies\nBlocked by !12');
    expect(after).toEqual({ native: false, blockedBy: [body(pr(12, 'group/app'))] });
  });

  test('a 403 fails loudly and writes no body line', async () => {
    const f = gitlab('403');
    await expect(glab().setDependencies({ issue: 9, pr: 5 }, [pr(12, 'group/app')])).rejects.toThrow('HTTP 403');
    expect(f.body()).toBe('Closes #9');
  });
});

describe('an issue with no PR yet (pr: null)', () => {
  const NO_PR = { issue: 9, pr: null };

  function spyBodies(f: ReturnType<typeof fakeForge>) {
    const calls: string[] = [];
    const bodies: BodyChannel = {
      read: (n) => (calls.push(`read ${n}`), f.bodies.read(n)),
      write: (n, text) => (calls.push(`write ${n}`), f.bodies.write(n, text)),
    };
    return { calls, bodies };
  }

  test('native available: the edge is written and read back, the body channel is never touched', async () => {
    const f = fakeForge({ native: true });
    const s = spyBodies(f);
    const after = await writeDependencies('github', REPO, NO_PR, [issue(12)], f.channel, s.bodies);
    expect(f.log).toEqual(['add acme/app#12']);
    expect(after).toEqual({ native: true, blockedBy: [native(issue(12))] });
    expect(s.calls).toEqual([]);
  });

  test('native unavailable (404): nothing is written and the read says native: false', async () => {
    const f = fakeForge({ native: false });
    const s = spyBodies(f);
    const after = await writeDependencies('github', REPO, NO_PR, [issue(12)], f.channel, s.bodies);
    expect(f.log).toEqual([]);
    expect(after).toEqual({ native: false, blockedBy: [] });
    expect(s.calls).toEqual([]);
  });
});

describe('GitHub sub-issues (REST)', () => {
  const calls: string[] = [];
  function fakeChild(status: number, stdout: string, stderr: string, onStdin?: (data: string) => void): childProcess.ChildProcess {
    const child = new EventEmitter() as childProcess.ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: EventEmitter & { write: (chunk: string | Buffer) => boolean; end: (chunk?: string | Buffer) => void };
      kill: () => boolean;
    };
    child.stdout = new EventEmitter() as never;
    child.stderr = new EventEmitter() as never;
    let stdinBuf = '';
    child.stdin = Object.assign(new EventEmitter(), {
      write: (chunk: string | Buffer) => {
        stdinBuf += String(chunk);
        return true;
      },
      end: (chunk?: string | Buffer) => {
        if (chunk !== undefined) stdinBuf += String(chunk);
        onStdin?.(stdinBuf);
      },
    }) as never;
    child.kill = () => true;
    queueMicrotask(() => {
      if (stdout) child.stdout.emit('data', Buffer.from(stdout, 'utf-8'));
      if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf-8'));
      child.emit('close', status, null);
    });
    return child;
  }
  /** `unread`: the sub-issues of epic #1 answer 410 and the epic itself `failure`; epic #2 starts without children. */
  function sub(mode: 'ok' | '404' | '403' | 'pr' | 'foreign' | 'unread' = 'ok', failure = '') {
    calls.length = 0;
    const linked: number[] = [];
    spies.push(
      spyOn(childProcess, 'spawn').mockImplementation((_cmd, args) => {
        const [, , method, endpoint] = args as string[];
        const idx = calls.push(`${method} ${endpoint}`) - 1;
        const onStdin = (input: string) => {
          if (input) calls[idx] = `${method} ${endpoint} ${input}`;
        };
        const ok = (stdout: unknown) => fakeChild(0, JSON.stringify(stdout), '', onStdin);
        const fail = (stderr: string) => fakeChild(1, '', stderr, onStdin);
        if (mode === 'unread' && endpoint.startsWith('repos/o/r/issues/1/')) return fail('gh: Gone (HTTP 410)');
        if (mode === 'unread' && endpoint === 'repos/o/r/issues/1') return fail(failure);
        if (mode === 'unread' && endpoint.startsWith('repos/o/r/issues/2/sub_issues')) {
          if (method === 'POST') linked.push(linked.length === 0 ? 8 : 9);
          return ok(linked.map((number) => ({ number })));
        }
        if (endpoint.startsWith('repos/o/r/issues/1/sub_issue')) {
          if (mode === '404') return fail('gh: Not Found (HTTP 404)');
          if (mode === '403') return fail('gh: API rate limit exceeded (HTTP 403)');
          if (mode === 'foreign') {
            return ok([
              { number: 7, repository_url: 'https://api.github.com/repos/o/r' },
              { number: 8, repository_url: 'https://api.github.com/repos/O/R' },
              { number: 9, repository_url: 'https://api.github.com/repos/other/repo' },
            ]);
          }
          return method === 'GET' ? ok([{ number: 7 }, { number: 8 }]) : ok(null);
        }
        const one = endpoint.match(/^repos\/o\/r\/issues\/(\d+)$/);
        if (one) return ok({ number: Number(one[1]), title: 't', labels: [], state: 'open', id: 1000 + Number(one[1]), ...(mode === 'pr' ? { pull_request: {} } : {}) });
        throw new Error(`unexpected gh api ${method} ${endpoint}`);
      }),
    );
  }
  const gh = () => new GitHubForgeAdapter('o/r');

  test('lists the children of a parent', async () => {
    sub();
    expect(await gh().getSubIssues(1)).toEqual({ supported: true, children: [7, 8] });
    expect(calls).toEqual(['GET repos/o/r/issues/1/sub_issues?per_page=100&page=1']);
  });

  test('a child that lives in another repo is dropped from the list', async () => {
    sub('foreign');
    expect(await gh().getSubIssues(1)).toEqual({ supported: true, children: [7, 8] });
  });

  test('a repo without the feature (404) is unsupported, a 403 throws', async () => {
    sub('404');
    expect(await gh().getSubIssues(1)).toEqual({ supported: false, children: [] });
    spies.pop()!.mockRestore();
    sub('403');
    await expect(gh().getSubIssues(1)).rejects.toThrow('HTTP 403');
  });

  describe('an epic whose sub-issues answer 404 or 410', () => {
    const issues = {
      '7': { status: 'ready', epic_parent: 1, forge_parent: { synced: 1, read_at: 'old' } },
      '8': { status: 'ready', epic_parent: 2 },
      '9': { status: 'ready', epic_parent: 2, forge_parent: { synced: 1, read_at: 'old' } },
    };

    test.each([
      ['deleted (410)', 'gh: This issue was deleted (HTTP 410)', 'deleted, moved, or not readable'],
      ['not readable with this token (404)', 'gh: Not Found (HTTP 404)', 'deleted, moved, or not readable'],
      ['in a rate-limited repo (403)', 'gh: API rate limit exceeded (HTTP 403)', 'HTTP 403'],
      ['on a failing server (502)', 'gh: Bad Gateway (HTTP 502)', 'HTTP 502'],
    ])('%s keeps its links, is reported, and the other epics are synced', async (_name, failure, reason) => {
      sub('unread', failure);
      const next: Record<string, SubIssueEntry> = { ...issues };
      const r = await syncSubIssues(gh(), issues, next, 'now');
      expect(r).toMatchObject({ skipped: null, errors: [], unread: { '1': expect.stringContaining(reason) } });
      expect(next['7']).toEqual({ status: 'ready', epic_parent: 1, forge_parent: { synced: 1, read_at: 'now' } });
      expect(next['8']).toMatchObject({ epic_parent: 2, forge_parent: { synced: 2, read_at: 'now' } });
      // The queue moved #9 away from the epic that cannot be read.
      expect(next['9']).toMatchObject({ epic_parent: 2, forge_parent: { synced: 2 } });
    });
  });

  test('add posts the child global id and never sends replace_parent', async () => {
    sub();
    await gh().addSubIssue(1, 9);
    expect(calls).toEqual(['GET repos/o/r/issues/9', 'POST repos/o/r/issues/1/sub_issues {"sub_issue_id":1009}']);
  });

  test('remove deletes on the singular sub_issue endpoint with the child id', async () => {
    sub();
    await gh().removeSubIssue(1, 7);
    expect(calls).toEqual(['GET repos/o/r/issues/7', 'DELETE repos/o/r/issues/1/sub_issue {"sub_issue_id":1007}']);
  });

  test('a pull request is refused before any write', async () => {
    sub('pr');
    await expect(gh().addSubIssue(1, 5)).rejects.toThrow('is a pull request');
    expect(calls.some((c) => c.startsWith('POST'))).toBe(false);
  });
});

describe('Gitea and GitLab have no sub-issues', () => {
  test('every method answers unsupported or no-ops without spawning a command', async () => {
    const spawnSync = spyOn(childProcess, 'spawnSync');
    const spawn = spyOn(childProcess, 'spawn');
    const gt = spyOn(gtCli, 'runGtApiJson');
    const gtAsync = spyOn(gtCli, 'runGtApiJsonAsync');
    const glab = spyOn(glabCli, 'runGlabText');
    spies.push(spawnSync, spawn, gt, gtAsync, glab);
    for (const adapter of [new GiteaForgeAdapter('host/owner/repo'), new GitLabForgeAdapter('group/app')]) {
      expect(await adapter.getSubIssues(1)).toEqual({ supported: false, children: [] });
      await adapter.addSubIssue(1, 2);
      await adapter.removeSubIssue(1, 2);
    }
    expect(spawnSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(gt).not.toHaveBeenCalled();
    expect(gtAsync).not.toHaveBeenCalled();
    expect(glab).not.toHaveBeenCalled();
  });
});
