import { describe, expect, it } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { liveOps, numberOfUrl, requireGithubForge, type Sh } from './audit-route.ts';

const recorder = (url: string): { sh: Sh; calls: { cmd: string[]; cwd?: string }[] } => {
  const calls: { cmd: string[]; cwd?: string }[] = [];
  return { calls, sh: (cmd, cwd) => (calls.push({ cmd, cwd }), cmd[0] === 'gh' ? url : '') };
};

describe('numberOfUrl', () => {
  it('reads the trailing number and refuses a url without one', () => {
    expect(numberOfUrl('https://github.com/a/b/pull/42\n')).toBe(42);
    expect(() => numberOfUrl('https://github.com/a/b')).toThrow('cannot read a number');
  });
});

describe('liveOps', () => {
  it('opens the PR as a draft on the audited repo with an explicit push refspec', async () => {
    const { sh, calls } = recorder('https://github.com/acme/other/pull/9');
    const r = await liveOps('/wt', undefined, sh).openDraftPr('acme/other', { title: 't', body: 'b', head: 'audit/x-run-1', base: 'main' });
    expect(r).toEqual({ number: 9, url: 'https://github.com/acme/other/pull/9' });
    const gh = calls.find((c) => c.cmd[0] === 'gh')!.cmd;
    expect(gh.slice(0, 4)).toEqual(['gh', 'pr', 'create', '--draft']);
    expect(gh).toContain('--repo');
    expect(gh[gh.indexOf('--repo') + 1]).toBe('acme/other');
    expect(calls.find((c) => c.cmd.includes('checkout'))!.cmd).toEqual(['git', '-C', '/wt', 'checkout', '-B', 'audit/x-run-1']);
    expect(calls.find((c) => c.cmd.includes('push'))!.cmd.slice(-2)).toEqual(['origin', 'audit/x-run-1:audit/x-run-1']);
  });

  it('ensures the label then files the issue on the audited repo', async () => {
    const { sh, calls } = recorder('https://github.com/acme/other/issues/55');
    const n = await liveOps('/wt', undefined, sh).createIssue('acme/other', { title: 'T', body: 'B', labels: ['audit/remediation'] });
    expect(n).toBe(55);
    expect(calls[0].cmd).toEqual(['gh', 'label', 'create', 'audit/remediation', '--repo', 'acme/other', '--force']);
    expect(calls[1].cmd).toEqual(['gh', 'issue', 'create', '--repo', 'acme/other', '--title', 'T', '--body', 'B', '--label', 'audit/remediation']);
  });

  it('excludes the current run directory from the prior-run corpus', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
    for (const n of [1, 2]) {
      const d = path.join(dir, 'documentation', 'audits', 'security', `run-${n}`);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'findings.json'), JSON.stringify({ findings: [{ id: `F-${n}` }] }));
    }
    const prior = liveOps(dir, undefined, recorder('').sh).priorFindings('acme/other', 'security', 2);
    expect(prior).toEqual([[{ id: 'F-1' }]]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('requireGithubForge', () => {
  it('accepts github and refuses gitea and gitlab with a clear message', () => {
    expect(() => requireGithubForge('github', null)).not.toThrow();
    expect(() => requireGithubForge('gitea', null)).toThrow('GitHub-only');
    expect(() => requireGithubForge(undefined, 'https://gitlab.com/a/b.git')).toThrow('GitHub-only');
  });
});
