import { describe, expect, it, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { defaultSh, liveOps, numberOfUrl, parseRunNumber, requireGithubForge, type Gh, type Sh } from './audit-route.ts';
import { withTempDir } from './lib/test-fixtures.ts';

const recorder = (
  ghOut: string,
): {
  sh: Sh;
  gh: Gh;
  shCalls: { cmd: string[]; cwd?: string }[];
  ghCalls: { args: string[]; options?: { repo?: string; cwd?: string } }[];
} => {
  const shCalls: { cmd: string[]; cwd?: string }[] = [];
  const ghCalls: { args: string[]; options?: { repo?: string; cwd?: string } }[] = [];
  return {
    shCalls,
    ghCalls,
    sh: (cmd, cwd) => (shCalls.push({ cmd, cwd }), ''),
    gh: (args, options) => (ghCalls.push({ args, options }), ghOut),
  };
};

describe('defaultSh', () => {
  const initRepo = (dir: string) => {
    defaultSh(['git', 'init', '-q', dir]);
    defaultSh(['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x']);
  };

  it('runs a remote git subcommand with GIT_TERMINAL_PROMPT=0 and surfaces its stderr', () => {
    withTempDir('audit-route-sh', (dir) => {
      initRepo(dir);
      const helper = path.join(dir, 'remote-helper.sh');
      const seen = path.join(dir, 'seen.txt');
      fs.writeFileSync(helper, `#!/bin/sh\necho "prompt=$GIT_TERMINAL_PROMPT" > ${seen}\necho helper-says-no >&2\nexit 1\n`, { mode: 0o755 });
      expect(() => defaultSh(['git', '-c', 'protocol.ext.allow=always', '-C', dir, 'push', `ext::${helper}`, 'HEAD:refs/heads/x'])).toThrow('helper-says-no');
      expect(fs.readFileSync(seen, 'utf-8').trim()).toBe('prompt=0');
    });
  });

  it('returns trimmed stdout of a local git command', () => {
    withTempDir('audit-route-sh', (dir) => {
      initRepo(dir);
      expect(defaultSh(['git', '-C', dir, 'rev-parse', '--is-inside-work-tree'])).toBe('true');
    });
  });

  it('surfaces the spawn error message when the binary cannot start', () => {
    expect(() => defaultSh(['blackhole-no-such-binary-xyz'])).toThrow('blackhole-no-such-binary-xyz failed: ');
    expect(() => defaultSh(['blackhole-no-such-binary-xyz'])).toThrow(/not found|ENOENT/i);
  });
});

describe('numberOfUrl', () => {
  it('reads the trailing number and refuses a url without one', () => {
    expect(numberOfUrl('https://github.com/a/b/pull/42\n')).toBe(42);
    expect(() => numberOfUrl('https://github.com/a/b')).toThrow('cannot read a number');
  });
});

describe('liveOps', () => {
  it('opens the PR as a draft on the audited repo with an explicit push refspec', async () => {
    const { sh, gh, shCalls, ghCalls } = recorder('https://github.com/acme/other/pull/9');
    const r = await liveOps('/wt', undefined, sh, gh).openDraftPr('acme/other', { title: 't', body: 'b', head: 'audit/x-run-1', base: 'main' });
    expect(r).toEqual({ number: 9, url: 'https://github.com/acme/other/pull/9' });
    expect(ghCalls).toHaveLength(1);
    expect(ghCalls[0].args.slice(0, 3)).toEqual(['pr', 'create', '--draft']);
    expect(ghCalls[0].args).toContain('--repo');
    expect(ghCalls[0].args[ghCalls[0].args.indexOf('--repo') + 1]).toBe('acme/other');
    expect(ghCalls[0].options).toEqual({ cwd: '/wt' });
    expect(shCalls.find((c) => c.cmd.includes('checkout'))!.cmd).toEqual(['git', '-C', '/wt', 'checkout', '-B', 'audit/x-run-1']);
    expect(shCalls.find((c) => c.cmd.includes('push'))!.cmd.slice(-2)).toEqual(['origin', 'audit/x-run-1:audit/x-run-1']);
  });

  it('ensures the label then files the issue on the audited repo', async () => {
    const { sh, gh, ghCalls } = recorder('https://github.com/acme/other/issues/55');
    const n = await liveOps('/wt', undefined, sh, gh).createIssue('acme/other', { title: 'T', body: 'B', labels: ['audit/remediation'] });
    expect(n).toBe(55);
    expect(ghCalls[0].args).toEqual(['label', 'create', 'audit/remediation', '--repo', 'acme/other', '--force']);
    expect(ghCalls[1].args).toEqual(['issue', 'create', '--repo', 'acme/other', '--title', 'T', '--body', 'B', '--label', 'audit/remediation']);
  });

  it('memoizes ensured (repo, label) pairs across createIssue calls without caching failed calls (#3263)', async () => {
    let failOnce = true;
    const ghCalls: string[][] = [];
    const sh: Sh = () => '';
    const gh: Gh = (args) => {
      ghCalls.push(args);
      if (args[0] === 'label' && args[2] === 'flaky' && failOnce) {
        failOnce = false;
        throw new Error('transient label error');
      }
      return 'https://github.com/acme/other/issues/77';
    };
    const ops = liveOps('/wt', undefined, sh, gh);

    await ops.createIssue('acme/other', { title: 'T1', body: 'B1', labels: ['audit/remediation', 'pareto:P2'] });
    await ops.createIssue('acme/other', { title: 'T2', body: 'B2', labels: ['audit/remediation', 'pareto:P2', 'kind/perf'] });
    await ops.createIssue('acme/second', { title: 'T3', body: 'B3', labels: ['audit/remediation'] });
    await expect(ops.createIssue('acme/other', { title: 'T4', body: 'B4', labels: ['flaky'] })).rejects.toThrow('transient label error');
    await ops.createIssue('acme/other', { title: 'T4', body: 'B4', labels: ['flaky'] });

    const labelCreates = ghCalls.filter((a) => a[0] === 'label').map((a) => `${a[4]}:${a[2]}`);
    expect(labelCreates).toEqual([
      'acme/other:audit/remediation',
      'acme/other:pareto:P2',
      'acme/other:kind/perf',
      'acme/second:audit/remediation',
      'acme/other:flaky',
      'acme/other:flaky',
    ]);
  });

  it('parses openRemediationBodies JSON via gh and fails cleanly on malformed or non-array payloads', async () => {
    const ok = recorder(JSON.stringify([{ body: 'first' }, { body: 'second' }]));
    await expect(liveOps('/wt', undefined, ok.sh, ok.gh).openRemediationBodies('acme/other')).resolves.toEqual(['first', 'second']);
    expect(ok.ghCalls[0].args).toEqual(['issue', 'list', '--repo', 'acme/other', '--label', 'audit/remediation', '--state', 'open', '--limit', '200', '--json', 'body']);

    const badJson = recorder('{not-json');
    await expect(liveOps('/wt', undefined, badJson.sh, badJson.gh).openRemediationBodies('acme/other')).rejects.toThrow(
      'failed to parse gh issue list JSON for acme/other',
    );

    const notArray = recorder('{"body":"x"}');
    await expect(liveOps('/wt', undefined, notArray.sh, notArray.gh).openRemediationBodies('acme/other')).rejects.toThrow(
      'expected JSON array from gh issue list for acme/other',
    );
  });

  it('excludes the current run directory from the prior-run corpus', () => {
    withTempDir('audit-', (dir) => {
      for (const n of [1, 2]) {
        const d = path.join(dir, 'documentation', 'audits', 'security', `run-${n}`);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'findings.json'), JSON.stringify({ findings: [{ id: `F-${n}` }] }));
      }
      const rec = recorder('');
      const prior = liveOps(dir, undefined, rec.sh, rec.gh).priorFindings('acme/other', 'security', 2);
      expect(prior).toEqual([[{ id: 'F-1' }]]);
    });
  });
});

describe('requireGithubForge', () => {
  it('accepts github and refuses gitea and gitlab with a clear message', () => {
    expect(() => requireGithubForge('github', null)).not.toThrow();
    expect(() => requireGithubForge('gitea', null)).toThrow('GitHub-only');
    expect(() => requireGithubForge(undefined, 'https://gitlab.com/a/b.git')).toThrow('GitHub-only');
  });
});

describe('audit-route CLI', () => {
  const cli = (args: string[], stdin = '') =>
    Bun.spawnSync([process.execPath, 'run', path.join(import.meta.dirname, 'audit-route.ts'), ...args], { stdin: Buffer.from(stdin), timeout: 60_000 });

  test('target prints the audited repo; an unknown subcommand exits 2 and a missing file exits 1', () => {
    withTempDir('audit-route-cli-', (dir) => {
      const issue = path.join(dir, 'issue.json');
      const config = path.join(dir, 'config.json');
      fs.writeFileSync(issue, JSON.stringify({ number: 1, title: 'nope', body: '', labels: [] }));
      fs.writeFileSync(config, JSON.stringify({ repo: 'acme/widgets', forge: 'github' }));
      const files = ['--issue-file', issue, '--config-file', config];
      const unknown = cli(['nope', ...files]);
      expect(unknown.exitCode).toBe(2);
      expect(unknown.stderr.toString()).toContain('usage: audit-route.ts route|target|run|ledger');
      const bad = cli(['target', ...files]);
      expect(bad.exitCode).toBe(1);
      expect(bad.stderr.toString()).toContain('not an audit issue title: "nope"');
      expect(cli(['route', '--issue-file', path.join(dir, 'absent.json')]).exitCode).toBe(1);
    });
  });

  test('run rejects invalid --run values before touching the checkout (#3641)', () => {
    withTempDir('audit-route-cli-run-', (dir) => {
      const repoDir = path.join(dir, 'repo');
      defaultSh(['git', 'init', '-q', repoDir]);
      defaultSh(['git', '-C', repoDir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
      defaultSh(['git', '-C', repoDir, 'remote', 'add', 'origin', 'https://github.com/acme/other-repo.git']);
      const headBefore = defaultSh(['git', '-C', repoDir, 'rev-parse', 'HEAD']);
      const branchBefore = defaultSh(['git', '-C', repoDir, 'branch', '--show-current']);

      const issue = path.join(dir, 'issue.json');
      const config = path.join(dir, 'config.json');
      const envelope = path.join(dir, 'envelope.json');
      const report = path.join(dir, 'report.md');
      fs.writeFileSync(
        issue,
        JSON.stringify({
          number: 40,
          title: '[audit] x-analyze full — other-repo',
          body: 'dimension: security\nrepo: acme/other-repo\n',
          labels: [{ name: 'audit' }],
        }),
      );
      fs.writeFileSync(config, JSON.stringify({ repo: 'acme/blackhole', forge: 'github' }));
      fs.writeFileSync(envelope, JSON.stringify({ contract_version: 1, findings: [] }));
      fs.writeFileSync(report, '# Report\n');

      for (const badRun of ['abc', '0', '-1', '1.5', '01', '99999999999999999999']) {
        const res = cli([
          'run',
          '--issue-file',
          issue,
          '--config-file',
          config,
          '--repo-dir',
          repoDir,
          '--envelope-file',
          envelope,
          '--report-file',
          report,
          '--run',
          badRun,
          '--base',
          'main',
        ]);
        expect(res.exitCode).toBe(1);
        expect(res.stderr.toString()).toContain(`--run must be a positive integer, got ${JSON.stringify(badRun)}`);
      }

      expect(fs.existsSync(path.join(repoDir, 'documentation'))).toBe(false);
      expect(defaultSh(['git', '-C', repoDir, 'status', '--porcelain'])).toBe('');
      expect(defaultSh(['git', '-C', repoDir, 'rev-parse', 'HEAD'])).toBe(headBefore);
      expect(defaultSh(['git', '-C', repoDir, 'branch', '--show-current'])).toBe(branchBefore);
    });
  });
});

describe('parseRunNumber', () => {
  it('accepts positive safe integers and rejects non-positive, fractional, padded, or unsafe values', () => {
    expect(parseRunNumber('1')).toBe(1);
    expect(parseRunNumber('42')).toBe(42);
    for (const bad of ['', 'abc', '0', '-1', '1.5', '01', ' 1 ', '99999999999999999999']) {
      expect(() => parseRunNumber(bad)).toThrow('--run must be a positive integer');
    }
  });
});
