import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { CLI_TMP_DIRS } from './lib/eval/gate-permission.ts';
import { originCommits, originDiff, originFiles, originHeadSha, originHeadsOnce, originMerge, originPullHeads, runForgeCall } from './e2e-forge.ts';
import type { ForgeState } from './lib/e2e/fake-forge.ts';
import type { ForgePr } from './lib/forge-adapter/types.ts';
import { makeTempDir } from './lib/fs.ts';
import { buildOpenPrSnapshot } from './lib/open-pr-snapshot.ts';

describe('runForgeCall', () => {
  test('persists the new state and logs a write with its origin', () => {
    const dir = makeTempDir('e2e-forge');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [], prs: [] }));
      const argv = ['api', '-X', 'POST', 'repos/a/b/pulls', '--input', '-'];
      const result = runForgeCall({ statePath, logPath, argv, stdin: JSON.stringify({ title: 't', head: 'h', base: 'main', body: 'b' }), via: 'event' });
      expect(result.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs).toHaveLength(1);
      expect(fs.readFileSync(logPath, 'utf8')).toBe(`${JSON.stringify({ op: 'pr-create', number: 1, title: 't', head: 'h', base: 'main', body: 'b', via: 'event' })}\n`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a read leaves the state file and the log untouched', () => {
    const dir = makeTempDir('e2e-forge-read');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      const before = JSON.stringify({ repo: 'a/b', issues: [], prs: [] });
      fs.writeFileSync(statePath, before);
      expect(runForgeCall({ statePath, logPath, argv: ['api', '-X', 'GET', 'repos/a/b/issues?state=open'] }).status).toBe(0);
      expect(fs.readFileSync(statePath, 'utf8')).toBe(before);
      expect(fs.existsSync(logPath)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a gt call is answered by the Gitea face and a gh call is unchanged', () => {
    const dir = makeTempDir('e2e-forge-gt');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));
      const gt = runForgeCall({ statePath, logPath, tool: 'gt', argv: ['api', '-i', '-X', 'GET', 'repos/a/b/issues?state=open&page=1&limit=50'] });
      expect(gt.status).toBe(0);
      expect(gt.stderr).toContain('X-Total-Count: 1');
      const gh = runForgeCall({ statePath, logPath, argv: ['api', '-X', 'GET', 'repos/a/b/issues?state=open'] });
      expect(gh.stderr).toBe('');
      expect(runForgeCall({ statePath, logPath, tool: 'gt', argv: ['pr', 'list'] }).status).toBe(97);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runForgeCall --body-file', () => {
  test('pr create and pr edit read --body-file (or -F) from disk, or from stdin for -, as gh does', () => {
    const dir = makeTempDir('e2e-forge-body-file');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      const body = path.join(dir, 'body.md');
      fs.writeFileSync(body, 'Closes #1\n');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));
      const created = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--head', 'feat', '--body-file', body] });
      expect(created.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[0].body).toBe('Closes #1\n');
      expect(runForgeCall({ statePath, logPath, argv: ['pr', 'edit', '2', '-F', '-'], stdin: 'Closes #1\n\nMore\n' }).status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[0].body).toBe('Closes #1\n\nMore\n');
      const missing = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--head', 'x', '--body-file', path.join(dir, 'nope.md')] });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('no such file');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns status 1 instead of throwing EISDIR when --body-file points to a directory', () => {
    const dir = makeTempDir('e2e-forge-body-dir');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));
      const dot = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--head', 'feat', '--body-file', '.'] });
      expect(dot).toMatchObject({ status: 1, stderr: 'read .: is a directory\n' });
      const sub = runForgeCall({ statePath, logPath, sandbox: dir, argv: ['pr', 'create', '--title', 'T', '--head', 'feat', '-F', dir] });
      expect(sub).toMatchObject({ status: 1, stderr: `read ${dir}: is a directory\n` });
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs).toHaveLength(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('does not misparse -F or --body-file when passed as another flag value or after --', () => {
    const dir = makeTempDir('e2e-forge-body-flag-val');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      const body = path.join(dir, 'body.md');
      fs.writeFileSync(body, 'Closes #1\n');
      fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));

      const titleDashF = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', '-F', '--head', 'feat', '--body', 'Closes #1'] });
      expect(titleDashF.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[0]).toMatchObject({ title: '-F', body: 'Closes #1' });

      const bodyFlagName = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--body', '--body-file', '--head', 'feat2'] });
      expect(bodyFlagName.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[1]).toMatchObject({ title: 'T', body: '--body-file' });

      const editFlagVals = runForgeCall({ statePath, logPath, argv: ['pr', 'edit', '2', '--title', '-F', '--body', '--body-file'] });
      expect(editFlagVals.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[0]).toMatchObject({ title: '-F', body: '--body-file' });

      const afterEndOfOpts = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--', '--body-file', dir] });
      expect(afterEndOfOpts.status).toBe(97);

      const validAfterFlagVal = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', '-F', '--head', 'feat3', '--body-file', body] });
      expect(validAfterFlagVal.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[2]).toMatchObject({ title: '-F', body: 'Closes #1\n' });

      const validShortAfterFlagVal = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', '--body-file', '--head', 'feat4', '-F', body] });
      expect(validShortAfterFlagVal.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[3]).toMatchObject({ title: '--body-file', body: 'Closes #1\n' });

      const equalsForm = runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--head', 'feat5', `--body-file=${body}`] });
      expect(equalsForm.status).toBe(0);
      expect(JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[4]).toMatchObject({ title: 'T', body: 'Closes #1\n' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('runForgeCall --body-file in a recorded run', () => {
  test('reads a file of the sandbox or of its scratchpad, and nothing outside them', () => {
    const dir = makeTempDir('e2e-forge-recorded');
    const sandbox = path.join(dir, 'repo');
    const session = path.join(CLI_TMP_DIRS[0], `claude-${process.getuid?.()}`, sandbox.replace(/[^A-Za-z0-9]/g, '-'));
    const scratchpad = path.join(session, '1f-2e', 'scratchpad');
    try {
      const statePath = path.join(dir, 'forge.json');
      const logPath = path.join(dir, 'log.jsonl');
      for (const made of [sandbox, scratchpad]) fs.mkdirSync(made, { recursive: true });
      const secret = path.join(dir, 'secret.txt');
      for (const file of [secret, path.join(sandbox, 'body.md'), path.join(scratchpad, 'body.md')]) fs.writeFileSync(file, `Closes #1 from ${file}\n`);
      fs.symlinkSync(secret, path.join(sandbox, 'link.md'));
      fs.symlinkSync(dir, path.join(scratchpad, 'up'));
      fs.mkdirSync(path.join(dir, 'other'));
      fs.symlinkSync(path.join(dir, 'other'), path.join(sandbox, 'away'));
      const create = (file: string, stdin?: string) => {
        fs.writeFileSync(statePath, JSON.stringify({ repo: 'a/b', issues: [{ number: 1, title: 't' }], prs: [] }));
        const { status, stderr } = runForgeCall({ statePath, logPath, sandbox, stdin, argv: ['pr', 'create', '--title', 'T', '--head', 'feat', '--body-file', file] });
        return { status, stderr, body: JSON.parse(fs.readFileSync(statePath, 'utf8')).prs[0]?.body };
      };
      for (const file of [path.join(sandbox, 'body.md'), path.join(scratchpad, 'body.md')]) {
        expect(create(file)).toEqual({ status: 0, stderr: '', body: `Closes #1 from ${file}\n` });
      }
      expect(create('-', 'Closes #1\n')).toMatchObject({ status: 0, body: 'Closes #1\n' });
      const outside = [secret, path.join(sandbox, '..', 'secret.txt'), path.relative(process.cwd(), secret), path.join(sandbox, 'link.md'), path.join(scratchpad, 'up', 'secret.txt'), path.join(dir, 'nope.md')];
      for (const file of outside) {
        expect(create(file)).toEqual({ status: 1, stderr: `open ${file}: outside the sandbox of this recorded run\n`, body: undefined });
      }
      // Written out, since `path.join` would drop the `..`: the system follows `away` first, and would open the secret.
      const throughLink = `${sandbox}/away/../secret.txt`;
      expect(fs.existsSync(throughLink)).toBe(true);
      expect(create(throughLink)).toEqual({ status: 1, stderr: `open ${throughLink}: no such file or directory\n`, body: undefined });
      // An empty path would resolve to the current directory.
      expect(runForgeCall({ statePath, logPath, argv: ['pr', 'create', '--title', 'T', '--head', 'feat', '--body-file', ''] })).toMatchObject({ status: 1, stderr: 'open : no such file or directory\n' });
    } finally {
      fs.rmSync(session, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('originDiff', () => {
  const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=e', '-c', 'user.email=e@x.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

  test('reads base...head from a local origin, and nothing from a URL origin or a missing ref', () => {
    const dir = makeTempDir('e2e-forge-diff');
    try {
      const bare = path.join(dir, 'origin.git');
      const work = path.join(dir, 'work');
      git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
      git(dir, 'init', '-q', '-b', 'main', work);
      fs.writeFileSync(path.join(work, 'a.txt'), 'one\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'seed');
      git(work, 'remote', 'add', 'origin', bare);
      git(work, 'push', '-q', 'origin', 'main');
      git(work, 'switch', '-qc', 'feat');
      fs.writeFileSync(path.join(work, 'a.txt'), 'two\n');
      git(work, 'commit', '-qam', 'change');
      git(work, 'push', '-q', 'origin', 'feat');
      expect(originDiff(work)('main', 'feat')).toContain('-one\n+two');
      expect(originDiff(work)('main', 'gone')).toBeUndefined();
      git(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
      expect(originDiff(work)('main', 'feat')).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('originHeadSha and originMerge', () => {
  const git = (cwd: string, ...args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=e', '-c', 'user.email=e@x.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  const bareGit = (bare: string, ...args: string[]) => spawnSync('git', ['--git-dir', bare, ...args], { encoding: 'utf8' }).stdout.trim();
  /** A local bare origin with `main` (a.txt) and `feat` (adds b.txt), and a checkout whose origin is it. */
  const origin = (run: (work: string, bare: string) => void) => {
    const dir = makeTempDir('e2e-forge-origin');
    try {
      const bare = path.join(dir, 'origin.git');
      const work = path.join(dir, 'work');
      git(dir, 'init', '-q', '--bare', '-b', 'main', bare);
      git(dir, 'init', '-q', '-b', 'main', work);
      fs.writeFileSync(path.join(work, 'a.txt'), 'one\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'seed');
      git(work, 'remote', 'add', 'origin', bare);
      git(work, 'push', '-q', 'origin', 'main');
      git(work, 'switch', '-qc', 'feat');
      fs.writeFileSync(path.join(work, 'b.txt'), 'two\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'add b');
      git(work, 'push', '-q', 'origin', 'feat');
      run(work, bare);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const pr = { number: 4, title: 'Add b', base: 'main', head: 'feat' };

  test('originHeadSha reads a branch of a local origin, and nothing for a missing ref or a URL origin', () => {
    origin((work, bare) => {
      expect(originHeadSha(work)('feat')).toBe(bareGit(bare, 'rev-parse', 'refs/heads/feat'));
      expect(originHeadSha(work)('gone')).toBeUndefined();
      expect(originHeadSha(work)('--all')).toBeUndefined();
      git(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
      expect(originHeadSha(work)('feat')).toBeUndefined();
    });
  });

  test('originFiles and originCommits list a PR\'s files and commits, a rename under its new path, and still read a merged PR from its base at merge', () => {
    origin((work) => {
      git(work, 'mv', 'a.txt', 'c.txt');
      git(work, 'commit', '-qm', 'Rename a\n\nso c holds it');
      git(work, 'push', '-q', 'origin', 'feat');
      const files = [{ path: 'b.txt', additions: 1, deletions: 0 }, { path: 'c.txt', additions: 0, deletions: 0 }];
      expect(originFiles(work)('main', 'feat')).toEqual(files);
      const commits = originCommits(work)('main', 'feat');
      expect(commits?.map((c) => [c.messageHeadline, c.messageBody])).toEqual([['add b', ''], ['Rename a', 'so c holds it']]);
      // The author is whatever git recorded: a runner's GIT_AUTHOR_* outranks the `-c user.name` the helper passes.
      const [name, email] = git(work, 'log', '-1', '--format=%an%x00%ae', 'main..feat~1').stdout.trim().split('\0');
      expect(commits?.[0]).toMatchObject({ oid: expect.stringMatching(/^[0-9a-f]{40}$/), authors: [{ name, email, login: '', id: '' }] });
      expect(Object.keys(commits?.[0] ?? {})).toEqual(['authoredDate', 'authors', 'committedDate', 'messageBody', 'messageHeadline', 'oid']);
      expect(commits?.[0].authoredDate).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      const baseAtMerge = originHeadSha(work)('main') ?? '';
      originMerge(work)({ ...pr, method: 'merge' });
      expect(originFiles(work)('main', 'feat')).toEqual([]);
      expect(originFiles(work)(baseAtMerge, 'feat')).toEqual(files);
      expect(originCommits(work)(baseAtMerge, 'feat')).toHaveLength(2);
      const subject = `${'s'.repeat(69)}tail of a long subject`;
      git(work, 'commit', '-q', '--allow-empty', '-m', `${subject}\n\nbody`);
      git(work, 'commit', '-q', '--allow-empty', '-m', 'x'.repeat(72));
      git(work, 'push', '-q', 'origin', 'feat');
      const long = originCommits(work)(baseAtMerge, 'feat')?.slice(2);
      expect(long?.map((c) => [c.messageHeadline, c.messageBody])).toEqual([[`${'s'.repeat(69)}…`, '…tail of a long subject\n\nbody'], ['x'.repeat(72), '']]);
      expect(originFiles(work)('main', 'gone')).toBeUndefined();
      expect(originCommits(work)('main', 'gone')).toBeUndefined();
      git(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
      expect(originFiles(work)('main', 'feat')).toBeUndefined();
      expect(originCommits(work)('main', 'feat')).toBeUndefined();
    });
  });

  /** One gh call against a state file beside the checkout, with the origin helpers the shim passes. */
  const gh = (work: string, state: ForgeState | undefined, ...argv: string[]): ForgeState => {
    const statePath = path.join(path.dirname(work), 'state.json');
    if (state) fs.writeFileSync(statePath, JSON.stringify(state));
    const ctx = { headSha: originHeadsOnce(work), merge: originMerge(work), pullHeads: originPullHeads(work) };
    const result = runForgeCall({ statePath, logPath: path.join(path.dirname(work), 'log.jsonl'), argv, ctx });
    expect([result.status, result.stderr]).toEqual([0, '']);
    return result.state;
  };
  const empty: ForgeState = { repo: 'acme/widgets', issues: [], prs: [] };
  const pull = (bare: string, n: number) => bareGit(bare, 'rev-parse', '--verify', '--quiet', `refs/pull/${n}/head`);
  const push = (work: string, file: string, text: string) => {
    fs.writeFileSync(path.join(work, file), text);
    git(work, 'add', '-A');
    git(work, 'commit', '-qm', `write ${file}`);
    git(work, 'push', '-q', 'origin', 'HEAD');
    return git(work, 'rev-parse', 'HEAD').stdout.trim();
  };

  test('the origin keeps refs/pull/N/head from the creation of a pull request, along its pushes, and past its merge', () => {
    origin((work, bare) => {
      const { prs } = gh(work, empty, 'pr', 'create', '--title', 'Add b', '--body', 'x', '--base', 'main', '--head', 'feat');
      const n = prs[0].number;
      expect(pull(bare, n)).toBe(bareGit(bare, 'rev-parse', 'refs/heads/feat'));
      const second = push(work, 'b.txt', 'three\n');
      gh(work, undefined, 'pr', 'list', '--state', 'open', '--json', 'number');
      expect(pull(bare, n)).toBe(second);
      const third = push(work, 'b.txt', 'four\n');
      gh(work, undefined, 'pr', 'merge', String(n), '--squash');
      expect(pull(bare, n), 'pushed just before the merge').toBe(third);
      push(work, 'b.txt', 'five\n');
      gh(work, undefined, 'pr', 'list', '--state', 'all', '--json', 'number');
      git(work, 'push', '-q', 'origin', '--delete', 'feat');
      gh(work, undefined, 'pr', 'list', '--state', 'all', '--json', 'number');
      expect(pull(bare, n), 'after the merge').toBe(third);
    });
  });

  test('originPullHeads writes nothing for a commit the origin lacks or to a URL origin', () => {
    origin((work, bare) => {
      originPullHeads(work)([{ number: 4, sha: 'f'.repeat(40) }]);
      expect(pull(bare, 4)).toBe('');
      const sha = bareGit(bare, 'rev-parse', 'refs/heads/feat');
      const url = 'https://github.com/acme/widgets.git';
      git(work, 'remote', 'set-url', 'origin', url);
      // A push to the URL would land in the bare repository, so a write by push is seen too.
      git(work, 'config', `url.${bare}.pushInsteadOf`, url);
      originPullHeads(work)([{ number: 4, sha }]);
      expect(pull(bare, 4)).toBe('');
      expect(git(work, 'for-each-ref', 'refs/pull').stdout).toBe('');
    });
  });

  test('originPullHeads still writes the other refs when one of them cannot be written', () => {
    origin((work, bare) => {
      const sha = bareGit(bare, 'rev-parse', 'refs/heads/feat');
      originPullHeads(work)([{ number: 4, sha }, { number: 5, sha: 'f'.repeat(40) }, { number: 6, sha: 'no-sha' }, { number: 7, sha }]);
      expect([4, 5, 6, 7].map((n) => pull(bare, n))).toEqual([sha, '', '', sha]);
      fs.mkdirSync(path.join(bare, 'refs', 'pull', '8'), { recursive: true });
      fs.writeFileSync(path.join(bare, 'refs', 'pull', '8', 'head.lock'), '');
      originPullHeads(work)([{ number: 8, sha }, { number: 9, sha }]);
      expect([8, 9].map((n) => pull(bare, n)), 'a leftover lock holds back its own ref only').toEqual(['', sha]);
    });
  });

  test('originHeadsOnce reads like originHeadSha, and keeps its first read', () => {
    origin((work, bare) => {
      git(work, 'push', '-q', 'origin', 'feat:team/feat');
      const heads = originHeadsOnce(work);
      for (const ref of ['main', 'feat', 'team/feat', 'gone', '--all', 'refs/heads/feat']) expect([ref, heads(ref)]).toEqual([ref, originHeadSha(work)(ref)]);
      const first = bareGit(bare, 'rev-parse', 'refs/heads/feat');
      push(work, 'b.txt', 'three\n');
      expect(heads('feat')).toBe(first);
      git(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
      expect(originHeadsOnce(work)('feat')).toBeUndefined();
    });
  });

  test('the gh program reads the heads and writes the refs with as many git processes for five open pull requests as for one', () => {
    origin((work, bare) => {
      const dir = path.dirname(work);
      const [log, state, bin] = ['git.log', 'state.json', 'bin'].map((name) => path.join(dir, name));
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> '${log}'\nexec '${Bun.which('git')}' "$@"\n`, { mode: 0o755 });
      const feat = bareGit(bare, 'rev-parse', 'refs/heads/feat');
      const count = (open: number): number => {
        for (let i = 1; i <= open; i++) git(work, 'push', '-q', 'origin', `feat:pr-${i}`);
        const prs = Array.from({ length: open }, (_, i) => ({ number: i + 1, title: `PR ${i + 1}`, head: { ref: `pr-${i + 1}`, sha: 'f'.repeat(40) }, base: { ref: 'main' } }));
        fs.writeFileSync(state, JSON.stringify({ ...empty, prs }));
        fs.rmSync(log, { force: true });
        const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, E2E_FORGE_STATE: state, E2E_FORGE_LOG: path.join(dir, 'log.jsonl') };
        const run = spawnSync(process.execPath, [path.join(import.meta.dirname, 'e2e-forge.ts'), 'gh', 'pr', 'list', '--state', 'open', '--json', 'number'], { cwd: work, env, encoding: 'utf8' });
        expect([run.status, run.stderr]).toEqual([0, '']);
        expect(prs.map((p) => pull(bare, p.number))).toEqual(prs.map(() => feat));
        return fs.readFileSync(log, 'utf8').trim().split('\n').length;
      };
      const one = count(1);
      expect(one).toBeGreaterThan(1);
      expect(count(5)).toBe(one);
    });
  });

  test('the gh program resolves pr create without --head to the checked-out branch so an immediate pr view succeeds', () => {
    origin((work, bare) => {
      git(work, 'switch', '-qc', 'feature/issue-4178');
      const headSha = push(work, 'c.txt', 'branch commit\n');
      expect(headSha).toBe(bareGit(bare, 'rev-parse', 'refs/heads/feature/issue-4178'));
      const dir = path.dirname(work);
      const state = path.join(dir, 'state.json');
      const log = path.join(dir, 'log.jsonl');
      fs.writeFileSync(state, JSON.stringify(empty));
      const env = { ...process.env, E2E_FORGE_STATE: state, E2E_FORGE_LOG: log };
      const runGh = (...argv: string[]) =>
        spawnSync(process.execPath, [path.join(import.meta.dirname, 'e2e-forge.ts'), 'gh', ...argv], { cwd: work, env, encoding: 'utf8' });

      const created = runGh('pr', 'create', '--title', 'Branch PR', '--body', 'Closes #4178');
      expect([created.status, created.stderr]).toEqual([0, '']);
      const saved = JSON.parse(fs.readFileSync(state, 'utf8')) as ForgeState;
      expect(saved.prs).toHaveLength(1);
      expect(saved.prs[0].head).toMatchObject({ ref: 'feature/issue-4178', sha: headSha });
      expect(pull(bare, saved.prs[0].number)).toBe(headSha);

      const viewed = runGh('pr', 'view', '--json', 'number,headRefName,headRefOid');
      expect([viewed.status, viewed.stderr]).toEqual([0, '']);
      expect(JSON.parse(viewed.stdout)).toEqual({
        number: saved.prs[0].number,
        headRefName: 'feature/issue-4178',
        headRefOid: headSha,
      });
    });
  });

  test('the open-PR snapshot reads the files of two conflicting pull requests from the refs', async () => {
    const heads: ForgePr[] = [];
    let snapshot: ReturnType<typeof buildOpenPrSnapshot> | undefined;
    const dir = makeTempDir('e2e-forge-snapshot');
    try {
      origin((work, bare) => {
        push(work, 'a.txt', 'from feat\n');
        git(work, 'switch', '-qc', 'other', 'origin/main');
        push(work, 'a.txt', 'from other\n');
        gh(work, empty, 'pr', 'create', '--title', 'One', '--body', 'x', '--base', 'main', '--head', 'feat');
        const { prs } = gh(work, undefined, 'pr', 'create', '--title', 'Two', '--body', 'x', '--base', 'main', '--head', 'other');
        for (const p of prs) heads.push({ number: p.number, headRefName: p.head!.ref, headRefOid: p.head!.sha, baseRefName: 'main', headRepo: 'acme/widgets', headRepoIsFork: false, state: 'OPEN' } as ForgePr);
        // The origin is removed when this callback returns, so the snapshot reads a copy.
        fs.cpSync(bare, path.join(dir, 'origin.git'), { recursive: true });
      });
      const work = path.join(dir, 'work');
      git(dir, 'clone', '-q', path.join(dir, 'origin.git'), work);
      snapshot = buildOpenPrSnapshot({
        listOpenPrs: async () => heads,
        prFiles: async () => [],
        git: (args) => { const r = git(work, ...args); return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }; },
        readCache: () => null,
        writeCache: () => {},
      });
      const read = await snapshot;
      expect(read).toMatchObject({ status: 'ok', filesSource: 'refs' });
      expect(read.status === 'ok' ? read.prs.map((p) => p.files) : []).toEqual([['a.txt', 'b.txt'], ['a.txt']]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a squash merge puts one commit on the base with the head tree, and a merge commit has both parents', () => {
    origin((work, bare) => {
      const before = bareGit(bare, 'rev-parse', 'refs/heads/main');
      const squash = originMerge(work)({ ...pr, method: 'squash' });
      expect(squash).toEqual({ sha: bareGit(bare, 'rev-parse', 'refs/heads/main') });
      expect(bareGit(bare, 'log', '-1', '--format=%P %s', 'main')).toBe(`${before} Add b (#4)`);
      expect(bareGit(bare, 'show', 'main:b.txt')).toBe('two');
      const merged = originMerge(work)({ ...pr, method: 'merge' });
      expect(merged && 'sha' in merged ? bareGit(bare, 'log', '-1', '--format=%P', merged.sha).split(' ') : []).toHaveLength(2);
    });
  });

  test('a conflicting merge is refused and leaves the base where it was; a URL origin merges nothing and a missing branch fails the merge', () => {
    origin((work, bare) => {
      git(work, 'switch', '-q', 'main');
      fs.writeFileSync(path.join(work, 'b.txt'), 'other\n');
      git(work, 'add', '-A');
      git(work, 'commit', '-qm', 'b on main');
      git(work, 'push', '-q', 'origin', 'main');
      const before = bareGit(bare, 'rev-parse', 'refs/heads/main');
      expect(originMerge(work)({ ...pr, method: 'squash' })).toEqual({ conflict: true });
      expect(bareGit(bare, 'rev-parse', 'refs/heads/main')).toBe(before);
      expect(originMerge(work)({ ...pr, head: 'gone', method: 'squash' })).toEqual({ failed: 'head branch gone is not on the origin' });
      expect(originMerge(work)({ ...pr, base: 'gone', method: 'squash' })).toEqual({ failed: 'base branch gone is not on the origin' });
      git(work, 'remote', 'set-url', 'origin', 'https://github.com/acme/widgets.git');
      expect(originMerge(work)({ ...pr, method: 'squash' })).toBeUndefined();
    });
  });
});
