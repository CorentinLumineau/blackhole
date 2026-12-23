import { describe, expect, test } from 'bun:test';
import { handleGitea } from './fake-gitea.ts';
import type { ForgeState } from './fake-forge.ts';

const SHA = 'a'.repeat(40);
const state = (): ForgeState => ({
  repo: 'acme/widgets',
  issues: [
    { number: 1, title: 'one' },
    { number: 2, title: 'two' },
    { number: 3, title: 'closed', state: 'closed' },
  ],
  prs: [{ number: 9, title: 'pr', head: { ref: 'b', sha: SHA, repo: { full_name: 'acme/widgets' } } }],
  statuses: { [SHA]: [{ context: 'ci', state: 'failure' }] } as ForgeState['statuses'],
});

describe('handleGitea', () => {
  test('--version carries the Gitea CLI marker the adapter checks', () => {
    expect(handleGitea(state(), ['--version']).stdout).toContain('gitea.com/gitea/cli');
  });

  test('a paged issue list returns the open issues, the total header and an empty second page', () => {
    const page1 = handleGitea(state(), ['api', '-i', '-X', 'GET', 'repos/acme/widgets/issues?type=issues&state=open&page=1&limit=50']);
    expect((JSON.parse(page1.stdout) as Array<{ number: number }>).map((r) => r.number)).toEqual([1, 2]);
    expect(page1.stderr).toContain('X-Total-Count: 2');
    const page2 = handleGitea(state(), ['api', '-i', '-X', 'GET', 'repos/acme/widgets/issues?type=issues&state=open&page=2&limit=50']);
    expect(JSON.parse(page2.stdout)).toEqual([]);
    expect(page2.stderr).toContain('X-Total-Count: 2');
  });

  test('the page size follows limit, not the GitHub default', () => {
    const rows = handleGitea(state(), ['api', '-i', '-X', 'GET', 'repos/acme/widgets/issues?state=open&page=1&limit=1']);
    expect(JSON.parse(rows.stdout)).toHaveLength(1);
    expect(rows.stderr).toContain('X-Total-Count: 2');
  });

  test('commit status rows carry status, not state', () => {
    const res = handleGitea(state(), ['api', '-i', '-X', 'GET', `repos/acme/widgets/commits/${SHA}/status?page=1&limit=50`]);
    const body = JSON.parse(res.stdout) as { statuses: Array<{ context: string; status: string }> };
    expect(body.statuses).toMatchObject([{ context: 'ci', status: 'failure' }]);
  });

  test('a missing resource exits 1 with the HTTP code on stderr', () => {
    const res = handleGitea(state(), ['api', '-i', '-X', 'GET', 'repos/acme/widgets/pulls/999']);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('HTTP 404');
  });

  test('auth status --json lists the login of the scenario origin, which the adapter needs to pick the instance', () => {
    const rows = JSON.parse(handleGitea(state(), ['auth', 'status', '--json', 'host,user']).stdout) as Array<{ host: string }>;
    expect(rows.map((r) => r.host)).toEqual(['https://gitea.e2e.invalid']);
  });

  test('any other argv exits 97 and logs an unscripted row naming gt', () => {
    const res = handleGitea(state(), ['auth', 'status']);
    expect(res.status).toBe(97);
    expect(res.write).toEqual({ op: 'unscripted', argv: ['gt', 'auth', 'status'] });
  });

  test('an endpoint the GitHub handlers do not answer is unscripted too', () => {
    const res = handleGitea(state(), ['api', '-i', '-X', 'GET', 'repos/acme/widgets/labels?page=1&limit=50']);
    expect(res.status).toBe(97);
    expect(res.write).toMatchObject({ op: 'unscripted', argv: ['gt', 'api', '-i', '-X', 'GET', 'repos/acme/widgets/labels?page=1&limit=50'] });
  });
});
