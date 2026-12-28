import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as childProcess from 'child_process';
import { execFileSync, execSync } from 'child_process';
import { GIT_NETWORK_TIMEOUT_MS } from './lib/git-network.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import {
  findManifestVersionMismatches,
  MANIFEST_PATHS,
  bumpVersionAndBuild,
  normalizeTag,
  pushRelease,
  tagRelease,
  validateRelease,
  runGateCli,
} from './release.ts';
import type { ReleaseGateIo } from './lib/release-gate.ts';

const TAG = 'v9.9.9';
const VERSION = '9.9.9';
const LONG_NOTES = 'x'.repeat(100);
import { remoteTagExists } from './release.ts';

class ProcessExitError extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${code})`);
    this.name = 'ProcessExitError';
  }
}

function withExitMocked(
  run: (
    exitSpy: ReturnType<typeof spyOn>,
    errorSpy: ReturnType<typeof spyOn>,
    warnSpy: ReturnType<typeof spyOn>,
    logSpy: ReturnType<typeof spyOn>,
  ) => void,
): void {
  const exitSpy = spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ProcessExitError(code);
  }) as never);
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
  const logSpy = spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    run(exitSpy, errorSpy, warnSpy, logSpy);
  } finally {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    logSpy.mockRestore();
  }
}

type SeedRepoOptions = {
  pkgVersion: string;
  notesContent?: string;
  localTag?: boolean;
  remoteTag?: boolean;
  dirty?: boolean;
};

const tempDirs: string[] = [];

function seedRepo(opts: SeedRepoOptions): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-test-'));
  tempDirs.push(root);

  fs.mkdirSync(path.join(root, '.github', 'releases'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'blackhole-test', version: opts.pkgVersion }, null, 2) + '\n',
    'utf-8',
  );

  if (opts.notesContent !== undefined) {
    fs.writeFileSync(path.join(root, '.github', 'releases', `${TAG}.md`), opts.notesContent, 'utf-8');
  }

  return root;
}

function defaultExecGit(opts: {
  localTag?: boolean;
  remoteTag?: boolean;
  dirty?: boolean;
  calls?: string[];
}): (cmd: string) => string {
  return (cmd: string) => {
    opts.calls?.push(cmd);
    if (cmd === `git tag -l ${TAG}`) {
      return opts.localTag ? TAG : '';
    }
    if (cmd === `git ls-remote --tags origin refs/tags/${TAG}`) {
      return opts.remoteTag ? `${'a'.repeat(40)}\trefs/tags/${TAG}` : '';
    }
    if (cmd === 'git status --porcelain') {
      return opts.dirty ? ' M package.json' : '';
    }
    if (cmd.startsWith('git rev-parse --short ')) {
      return 'abc1234';
    }
    if (cmd.startsWith('git tag -a')) {
      return '';
    }
    if (cmd.startsWith('git push --atomic origin')) {
      return '';
    }
    throw new Error(`unexpected git command: ${cmd}`);
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('findManifestVersionMismatches', () => {
  test('returns [] when package.json and every registered manifest shares the same version', () => {
    const manifests: Record<string, unknown> = {};
    for (const { path } of MANIFEST_PATHS) {
      manifests[path] = { version: '0.8.0' };
    }
    manifests['.claude-plugin/marketplace.json'] = { plugins: [{ version: '0.8.0' }] };

    expect(findManifestVersionMismatches('0.8.0', manifests)).toEqual([]);
  });

  test('regression shape: one stale manifest (.gemini-plugin/plugin.json) is detected while the others match', () => {
    const manifests: Record<string, unknown> = {};
    for (const { path } of MANIFEST_PATHS) {
      manifests[path] = { version: '0.4.2' };
    }
    manifests['.claude-plugin/marketplace.json'] = { plugins: [{ version: '0.4.2' }] };
    manifests['.gemini-plugin/plugin.json'] = { version: '0.4.1' };

    expect(findManifestVersionMismatches('0.4.2', manifests)).toEqual(['.gemini-plugin/plugin.json']);
  });

  test('reads marketplace.json version from the nested plugins[0].version field, not a top-level version', () => {
    const manifests: Record<string, unknown> = {};
    for (const { path } of MANIFEST_PATHS) {
      manifests[path] = { version: '1.0.0' };
    }
    manifests['.claude-plugin/marketplace.json'] = { version: '1.0.0', plugins: [{ version: '0.9.0' }] };

    expect(findManifestVersionMismatches('1.0.0', manifests)).toEqual(['.claude-plugin/marketplace.json']);
  });
});

describe('MANIFEST_PATHS registry coverage', () => {
  const repoRoot = path.resolve(import.meta.dir, '..');
  const readJson = (rel: string): unknown => JSON.parse(fs.readFileSync(path.join(repoRoot, rel), 'utf8'));
  const pkgVersion = (readJson('package.json') as { version: string }).version;

  test('lists exactly the 5 version-carrying manifests', () => {
    expect(MANIFEST_PATHS.map((m) => m.path).sort()).toEqual([
      '.claude-plugin/marketplace.json',
      '.claude-plugin/plugin.json',
      '.gemini-plugin/plugin.json',
      'plugins/blackhole-claude/.claude-plugin/plugin.json',
      'plugins/blackhole/plugin.json',
    ]);
  });

  test('live docs never state a version-carrying manifest count other than the registry length', () => {
    const sources = [
      ...execSync('git ls-files src', { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.md')),
      'templates/hooks/README.md',
    ];
    const stale: string[] = [];
    for (const rel of sources) {
      const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      for (const m of text.matchAll(/\b(\d+) version-carrying manifests\b/g)) {
        if (Number(m[1]) !== MANIFEST_PATHS.length) stale.push(`${rel}: "${m[0]}"`);
      }
    }
    expect(stale).toEqual([]);
  });

  test('every tracked versioned manifest is registered and every registered one matches package.json', () => {
    const registered = new Set(MANIFEST_PATHS.map((m) => m.path));
    const tracked = execSync('git ls-files', { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .filter((f) => /(^|\/)(plugin|marketplace)\.json$/.test(f) && !f.includes('fixtures/'));
    const versioned = tracked.filter((f) => {
      const json = readJson(f) as { version?: unknown; plugins?: Array<{ version?: unknown }> };
      return json.version !== undefined || json.plugins?.[0]?.version !== undefined;
    });
    expect(versioned.filter((f) => !registered.has(f))).toEqual([]);
    for (const { path: p, versionOf } of MANIFEST_PATHS) {
      expect(versionOf(readJson(p))).toBe(pkgVersion);
    }
  });

  test.each([
    'plugins/blackhole-claude/.claude-plugin/plugin.json',
    'plugins/blackhole/plugin.json',
  ])('flags a stale %s', (stale) => {
    const manifests: Record<string, unknown> = {};
    for (const { path: p } of MANIFEST_PATHS) manifests[p] = { version: '2.0.0' };
    manifests['.claude-plugin/marketplace.json'] = { plugins: [{ version: '2.0.0' }] };
    manifests[stale] = { version: '1.0.0' };
    expect(findManifestVersionMismatches('2.0.0', manifests)).toEqual([stale]);
  });
});

describe('normalizeTag', () => {
  function withNormalizeExitMocked(
    run: (exitSpy: ReturnType<typeof spyOn>, errorSpy: ReturnType<typeof spyOn>) => void,
  ): void {
    withExitMocked((exitSpy, errorSpy) => {
      run(exitSpy, errorSpy);
    });
  }

  test('accepts a valid vX.Y.Z tag and returns it unchanged', () => {
    withNormalizeExitMocked((exitSpy, errorSpy) => {
      expect(normalizeTag('v1.2.3')).toBe('v1.2.3');
      expect(exitSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  test('rejects a tag missing the leading "v"', () => {
    withNormalizeExitMocked((exitSpy, errorSpy) => {
      expect(() => normalizeTag('1.2.3')).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid tag "1.2.3"'));
    });
  });

  test('rejects a tag with an extra version segment', () => {
    withNormalizeExitMocked((exitSpy, errorSpy) => {
      expect(() => normalizeTag('v1.2.3.4')).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid tag "v1.2.3.4"'));
    });
  });

  test('rejects a tag with a non-numeric segment', () => {
    withNormalizeExitMocked((exitSpy, errorSpy) => {
      expect(() => normalizeTag('v1.2.x')).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid tag "v1.2.x"'));
    });
  });

  test('rejects a tag missing the patch segment', () => {
    withNormalizeExitMocked((exitSpy, errorSpy) => {
      expect(() => normalizeTag('v1.2')).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid tag "v1.2"'));
    });
  });
});

describe('remoteTagExists and remote git execSync guard (#2552)', () => {
  test('returns false only on empty ls-remote output and true when a ref line is returned', () => {
    expect(remoteTagExists(() => '', TAG)).toBe(false);
    expect(remoteTagExists(() => '   \n', TAG)).toBe(false);
    expect(remoteTagExists(() => `${'a'.repeat(40)}\trefs/tags/${TAG}\n`, TAG)).toBe(true);
  });

  test('fails closed by rethrowing git ls-remote errors instead of returning false', () => {
    const netErr = new Error('fatal: unable to access origin: Could not resolve host');
    expect(() =>
      remoteTagExists(() => {
        throw netErr;
      }, TAG),
    ).toThrow(netErr);
  });

  test('validateRelease propagates git ls-remote failures instead of treating the tag as absent', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    const base = defaultExecGit({});
    const failingLsRemote = (cmd: string) => {
      if (cmd.startsWith('git ls-remote')) throw new Error('ls-remote ETIMEDOUT');
      return base(cmd);
    };
    withExitMocked((exitSpy) => {
      expect(() => validateRelease(root, TAG, { deps: { execGit: failingLsRemote } })).toThrow('ls-remote ETIMEDOUT');
      expect(exitSpy).not.toHaveBeenCalled();
    });
  });

  test('default git runner applies GIT_TERMINAL_PROMPT=0 and GIT_NETWORK_TIMEOUT_MS to remote commands only', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    const calls: Array<{ cmd: string; opts: { env?: NodeJS.ProcessEnv; timeout?: number } }> = [];
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation(((cmd: string, opts?: Record<string, unknown>) => {
      calls.push({ cmd, opts: (opts ?? {}) as { env?: NodeJS.ProcessEnv; timeout?: number } });
      if (cmd.startsWith('git tag -l')) return `${TAG}\n`;
      if (cmd.startsWith('git push')) return '';
      throw new Error(`unexpected cmd: ${cmd}`);
    }) as never);
    try {
      withExitMocked((exitSpy) => {
        pushRelease(root, TAG);
        expect(exitSpy).not.toHaveBeenCalled();
      });
    } finally {
      execSpy.mockRestore();
    }

    const tagRead = calls.find((c) => c.cmd.startsWith('git tag -l'));
    expect(tagRead).toBeDefined();
    expect(tagRead!.opts.timeout).toBeUndefined();
    expect(tagRead!.opts.env?.GIT_TERMINAL_PROMPT).toBe(process.env.GIT_TERMINAL_PROMPT);

    const pushCall = calls.find((c) => c.cmd.startsWith('git push --atomic'));
    expect(pushCall).toBeDefined();
    expect(pushCall!.opts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(pushCall!.opts.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });

  test('default git runner guards git ls-remote and rethrows execSync failures in validateRelease', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    const calls: Array<{ cmd: string; opts: { env?: NodeJS.ProcessEnv; timeout?: number } }> = [];
    const execSpy = spyOn(childProcess, 'execSync').mockImplementation(((cmd: string, opts?: Record<string, unknown>) => {
      calls.push({ cmd, opts: (opts ?? {}) as { env?: NodeJS.ProcessEnv; timeout?: number } });
      if (cmd.startsWith('git tag -l')) return '';
      if (cmd.startsWith('git ls-remote')) throw new Error('spawnSync ETIMEDOUT');
      throw new Error(`unexpected cmd: ${cmd}`);
    }) as never);
    try {
      withExitMocked(() => {
        expect(() => validateRelease(root, TAG)).toThrow('spawnSync ETIMEDOUT');
      });
    } finally {
      execSpy.mockRestore();
    }

    const lsRemote = calls.find((c) => c.cmd.startsWith('git ls-remote'));
    expect(lsRemote).toBeDefined();
    expect(lsRemote!.opts.timeout).toBe(GIT_NETWORK_TIMEOUT_MS);
    expect(lsRemote!.opts.env?.GIT_TERMINAL_PROMPT).toBe('0');
  });
});

describe('validateRelease', () => {
  test('exits when release notes file is missing', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() => validateRelease(root, TAG, { deps: { execGit: defaultExecGit({}) } })).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Missing release notes'));
    });
  });

  test('exits when release notes are shorter than 100 characters', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: 'too short' });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() => validateRelease(root, TAG, { deps: { execGit: defaultExecGit({}) } })).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Release notes too short'));
    });
  });

  test('exits when package.json version does not match the tag', () => {
    const root = seedRepo({ pkgVersion: '0.0.1', notesContent: LONG_NOTES });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() => validateRelease(root, TAG, { deps: { execGit: defaultExecGit({}) } })).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('does not match tag'));
    });
  });

  test('exits when the tag already exists locally', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() =>
        validateRelease(root, TAG, { deps: { execGit: defaultExecGit({ localTag: true }) } }),
      ).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('already exists locally'));
    });
  });

  test('exits when the tag already exists on origin', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() =>
        validateRelease(root, TAG, { deps: { execGit: defaultExecGit({ remoteTag: true }) } }),
      ).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('already exists on origin'));
    });
  });

  test('warns on a dirty working tree but still succeeds', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    withExitMocked((exitSpy, _errorSpy, warnSpy, logSpy) => {
      validateRelease(root, TAG, { deps: { execGit: defaultExecGit({ dirty: true }) } });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith('Warning: working tree is not clean:');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('validated'));
    });
  });

  test('succeeds when all checks pass', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    withExitMocked((exitSpy, errorSpy, warnSpy, logSpy) => {
      validateRelease(root, TAG, { deps: { execGit: defaultExecGit({}) } });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(`✓ ${TAG} validated — notes file OK, package.json ${VERSION}`);
    });
  });
});

describe('tagRelease', () => {
  test('propagates validate failure when release notes are missing', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() => tagRelease(root, TAG, { execGit: defaultExecGit({}) })).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Missing release notes'));
    });
  });

  test('creates an annotated local tag on the happy path', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    const calls: string[] = [];
    withExitMocked((exitSpy, _errorSpy, _warnSpy, logSpy) => {
      tagRelease(root, TAG, { execGit: defaultExecGit({ calls }) });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(calls.some((cmd) => cmd.startsWith(`git tag -a ${TAG}`))).toBe(true);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(`Created annotated tag ${TAG}`));
    });
  });

  test('tags the given revision instead of HEAD', () => {
    const root = seedRepo({ pkgVersion: VERSION, notesContent: LONG_NOTES });
    const calls: string[] = [];
    withExitMocked(() => {
      tagRelease(root, TAG, { execGit: defaultExecGit({ calls }) }, 'abc1234');
      expect(calls.some((cmd) => cmd.startsWith(`git tag -a ${TAG}`) && cmd.endsWith(' abc1234'))).toBe(true);
    });
  });
});

describe('pushRelease', () => {
  test('rethrows a failed tag read instead of reporting the tag as missing', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const execGit = () => {
      throw new Error('fatal: not a git repository');
    };
    withExitMocked((exitSpy) => {
      expect(() => pushRelease(root, TAG, { execGit })).toThrow('fatal: not a git repository');
      expect(exitSpy).not.toHaveBeenCalled();
    });
  });

  test('exits when the local tag does not exist', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    withExitMocked((exitSpy, errorSpy) => {
      expect(() => pushRelease(root, TAG, { execGit: defaultExecGit({}) })).toThrow(ProcessExitError);
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('does not exist locally'));
    });
  });

  test('pushes main and the tag to origin atomically on the happy path', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const calls: string[] = [];
    withExitMocked((exitSpy, _errorSpy, _warnSpy, logSpy) => {
      pushRelease(root, TAG, { execGit: defaultExecGit({ localTag: true, calls }) });
      expect(exitSpy).not.toHaveBeenCalled();
      expect(calls).toContain(`git push --atomic origin main ${TAG}`);
      expect(calls).not.toContain('git push origin main');
      expect(calls).not.toContain(`git push origin ${TAG}`);
      expect(calls.filter((cmd) => cmd.startsWith('git push'))).toHaveLength(1);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Pushed main'));
    });
  });

  function flakyPush(failures: number, calls: string[]): (cmd: string) => string {
    const base = defaultExecGit({ localTag: true, calls });
    let failed = 0;
    return (cmd) => {
      if (cmd.startsWith('git push --atomic origin') && failed < failures) {
        failed++;
        calls.push(cmd);
        throw new Error('remote rejected');
      }
      return base(cmd);
    };
  }

  test('retries once after a rejected push and succeeds', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const calls: string[] = [];
    const sleeps: number[] = [];
    withExitMocked(() => {
      pushRelease(root, TAG, { execGit: flakyPush(1, calls), sleep: (ms) => sleeps.push(ms) });
    });
    expect(calls.filter((cmd) => cmd.startsWith('git push'))).toHaveLength(2);
    expect(sleeps).toHaveLength(1);
  });

  test('rethrows after the third rejected push', () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const calls: string[] = [];
    withExitMocked(() => {
      expect(() =>
        pushRelease(root, TAG, { execGit: flakyPush(5, calls), sleep: () => undefined }),
      ).toThrow('remote rejected');
    });
    expect(calls.filter((cmd) => cmd.startsWith('git push'))).toHaveLength(3);
  });

  /** A clone with the release commit and its tag, whose origin refuses the push or has a newer main. */
  function realRelease(arrange: (git: (cwd: string, ...args: string[]) => string, dirs: { root: string; origin: string }) => void) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-push-'));
    tempDirs.push(dir);
    const [origin, root] = ['origin.git', 'clone'].map((name) => path.join(dir, name)) as [string, string];
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, encoding: 'utf-8', stdio: 'pipe' }).trim();
    git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
    git(dir, 'clone', '-q', origin, root);
    git(root, 'checkout', '-q', '-B', 'main');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(root, 'push', '-q', 'origin', 'main');
    arrange(git, { root, origin });
    git(root, 'commit', '-q', '--allow-empty', '-m', 'release');
    git(root, 'tag', '-a', TAG, '-m', TAG);
    const tip = git(origin, 'rev-parse', 'main');
    const pushes: string[] = [];
    const execGit = (cmd: string) => {
      if (cmd.startsWith('git push')) pushes.push(cmd);
      return execSync(cmd, { cwd: root, encoding: 'utf-8', stdio: 'pipe' });
    };
    const push = () => pushRelease(root, TAG, { execGit, sleep: () => undefined });
    return { push, pushes, untouched: () => git(origin, 'rev-parse', 'main') === tip && git(origin, 'tag', '-l') === '' };
  }

  test('a push refused because main moved is sent once and leaves the origin as it is', () => {
    const { push, pushes, untouched } = realRelease((git, { root }) => {
      git(root, 'commit', '-q', '--allow-empty', '-m', 'a merge during the cut');
      git(root, 'push', '-q', 'origin', 'main');
      git(root, 'reset', '-q', '--hard', 'HEAD~1');
    });
    expect(push()).toBe(false);
    expect(pushes).toHaveLength(1);
    expect(untouched()).toBe(true);
  });

  test('a push that arrived although git reports a failure is not taken for a superseded cut', () => {
    const base = defaultExecGit({ localTag: true, remoteTag: true });
    const execGit = (cmd: string) => {
      if (cmd.startsWith('git push')) throw new Error('connection lost');
      return cmd.startsWith('git fetch') ? '' : cmd.startsWith('git rev-list') ? '1' : base(cmd);
    };
    expect(() => pushRelease(seedRepo({ pkgVersion: VERSION }), TAG, { execGit, sleep: () => undefined })).toThrow('connection lost');
  });

  test('a push refused for another reason is still retried and fails', () => {
    const { push, pushes, untouched } = realRelease((git, { root, origin }) => git(root, 'remote', 'set-url', '--push', 'origin', path.join(origin, 'gone')));
    expect(push).toThrow('git push --atomic');
    expect(pushes).toHaveLength(3);
    expect(untouched()).toBe(true);
  });
});

describe("release.ts's build() step (ADR-007 T2/R5′)", () => {
  test('invokes plain `bun run build`, never a --all/--gemini/--no-codex flag', () => {
    const releaseSrc = fs.readFileSync(path.join(import.meta.dirname, 'release.ts'), 'utf-8');
    expect(releaseSrc).toContain("execSync('bun run build', { cwd: repoRoot, stdio: 'inherit' });");
    expect(releaseSrc).not.toMatch(/bun run build --all/);
    expect(releaseSrc).not.toMatch(/bun run build --gemini/);
    expect(releaseSrc).not.toMatch(/bun run build --no-codex/);
  });
});

describe('runGateCli (report only)', () => {
  const capture = async (run: () => Promise<number>): Promise<{ code: number; errors: string[]; logs: string[] }> => {
    const errors: string[] = [];
    const logs: string[] = [];
    const err = spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.join(' ')));
    const log = spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.join(' ')));
    try {
      return { code: await run(), errors, logs };
    } finally {
      err.mockRestore();
      log.mockRestore();
    }
  };

  const gateIo = (over: Partial<ReleaseGateIo> = {}): ReleaseGateIo => ({
    readFile: (rel) => (rel.endsWith('coverage-baseline.json') ? '{"version":1,"uncovered":[]}' : null),
    runScenarios: () => ({ ok: true, output: '' }),
    runFalsifiable: () => ({ ok: true, output: '' }),
    runHookReplay: () => ({ ok: true, output: '' }),
    loadErrors: () => [],
    isAncestor: () => true,
    changedPaths: () => [],
    prBodies: async () => '',
    ...over,
  });

  const failing = gateIo({
    runScenarios: () => ({ ok: false, output: 'FAIL singleton-dispatch\n  queue.json differs' }),
    loadErrors: () => ['claude: agent reviewer does not resolve'],
  });

  test('exits 0 with findings, printing each and appending the same list to the summary file', async () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const summary = path.join(root, 'summary.md');
    fs.writeFileSync(summary, 'earlier step\n');
    const out = await capture(() => runGateCli(['--rev', 'v2.0.0', '--previous-tag', 'v1.0.0', '--summary', summary], root, failing));

    expect(out.code).toBe(0);
    expect(out.errors).toEqual(['t2-golden: FAIL singleton-dispatch\n  queue.json differs', 't4-load: claude: agent reviewer does not resolve']);
    expect(out.logs).toEqual(['release gate report: 2 finding(s) on v2.0.0 (previous tag v1.0.0)']);
    const written = fs.readFileSync(summary, 'utf-8');
    expect(written.startsWith('earlier step\n## Release gate report: v2.0.0\n')).toBe(true);
    for (const finding of out.errors) expect(written).toContain(finding);
  });

  test('says so in the summary when there is no finding', async () => {
    const root = seedRepo({ pkgVersion: VERSION });
    const summary = path.join(root, 'summary.md');
    const out = await capture(() => runGateCli(['--previous-tag', 'v1.0.0', '--summary', summary], root, gateIo()));

    expect(out.code).toBe(0);
    expect(out.errors).toEqual([]);
    expect(fs.readFileSync(summary, 'utf-8')).toContain('No findings.');
  });

  test('exits 2 on an unknown flag or a flag with no value', async () => {
    expect((await capture(() => runGateCli(['--bogus'], '/nonexistent', gateIo()))).code).toBe(2);
    expect((await capture(() => runGateCli(['--summary'], '/nonexistent', gateIo()))).code).toBe(2);
  });
});

describe('bumpVersionAndBuild', () => {
  test('writes the new version before regenerating manifests', () => {
    const root = seedRepo({ pkgVersion: '1.0.0' });
    const read = (): { name: string; version: string } => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
    const seenByBuild: string[] = [];
    bumpVersionAndBuild(root, VERSION, { build: () => void seenByBuild.push(read().version) });
    expect(seenByBuild).toEqual([VERSION]);
    expect(read()).toEqual({ name: 'blackhole-test', version: VERSION });
  });

  test('runs fallback bun run build in repoRoot instead of module-level root and respects deps.build override', () => {
    const moduleRoot = path.resolve(import.meta.dirname, '..');
    withTempDir('release-bump-build-', (tempRepoRoot) => {
      const pkgPath = path.join(tempRepoRoot, 'package.json');
      fs.writeFileSync(pkgPath, JSON.stringify({ name: 'blackhole-test', version: '1.0.0' }, null, 2) + '\n', 'utf-8');

      const calls: Array<{ cmd: string; opts?: Record<string, unknown> }> = [];
      const execSpy = spyOn(childProcess, 'execSync').mockImplementation(((cmd: string, opts?: Record<string, unknown>) => {
        calls.push({ cmd, opts });
        return '';
      }) as never);
      try {
        bumpVersionAndBuild(tempRepoRoot, '1.2.3');

        expect(JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))).toEqual({ name: 'blackhole-test', version: '1.2.3' });
        expect(calls).toEqual([{ cmd: 'bun run build', opts: { cwd: tempRepoRoot, stdio: 'inherit' } }]);
        expect(calls[0]!.opts?.cwd).not.toBe(moduleRoot);

        let overrideCalled = 0;
        bumpVersionAndBuild(tempRepoRoot, '1.2.4', { build: () => void (overrideCalled += 1) });
        expect(overrideCalled).toBe(1);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(fs.readFileSync(pkgPath, 'utf-8'))).toEqual({ name: 'blackhole-test', version: '1.2.4' });
      } finally {
        execSpy.mockRestore();
      }
    });
  });
});
