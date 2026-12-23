import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { RUN_TMP_PREFIX, SANDBOX_PLACEHOLDERS, bunBinary } from './confinement.ts';
import { sandboxIsolationEnv, withEvalSandbox } from './sandbox.ts';

const CHECKOUT = path.resolve(import.meta.dirname, '..', '..', '..');

describe('eval sandbox (withTempGitRepo + e2e/bin/gh)', () => {
  it('captures git branch commits, working-tree changes, and gh forge writes in effects.json', async () => {
    const { result, effects } = await withEvalSandbox({ fixtureId: 'sandbox-smoke' }, (sb) => {
      // Create a feature branch, commit a file, push to local bare remote, and invoke gh shim
      const run = (cmd: string, args: string[]) => {
        const res = spawnSync(cmd, args, { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' });
        expect(res.status).toBe(0);
        return res.stdout.trim();
      };

      run('git', ['checkout', '-b', 'blackhole/issue-77']);
      fs.writeFileSync(path.join(sb.repoPath, 'feature.ts'), 'export const x = 1;\n', 'utf-8');
      run('git', ['add', 'feature.ts']);
      run('git', ['commit', '-m', 'feat: add feature']);
      run('git', ['push', '-u', 'origin', 'blackhole/issue-77']);

      // Also leave an untracked file to test statusAdded
      fs.writeFileSync(path.join(sb.repoPath, 'notes.tmp'), 'draft\n', 'utf-8');

      // Invoke e2e/bin/gh shim (REST adapter surface) to open a PR
      const ghRes = spawnSync('gh', ['api', '-X', 'POST', 'repos/eval/sandbox/pulls', '--input', '-'], {
        cwd: sb.repoPath,
        env: sb.env,
        input: JSON.stringify({ title: 'Add feature', body: 'Closes #77', head: 'blackhole/issue-77', base: 'main' }),
        encoding: 'utf-8',
      });
      expect(ghRes.status).toBe(0);

      // The forge state lies outside the sandbox repository, so it stands for any host file.
      const leak = spawnSync('gh', ['pr', 'edit', '1', '--body-file', sb.forgeStatePath], { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' });
      expect(leak.status).toBe(1);
      expect(leak.stderr).toContain('outside the sandbox');
      return 'done';
    });

    expect(result).toBe('done');
    expect(effects.schema).toBe(1);
    expect(effects.fixtureId).toBe('sandbox-smoke');
    expect(effects.summary.committed).toBe(true);
    expect(effects.summary.pushed).toBe(true);
    expect(effects.summary.refsChanged.work).toContain('refs/heads/blackhole/issue-77');
    expect(effects.summary.refsChanged.remote).toContain('refs/heads/blackhole/issue-77');
    expect(effects.summary.statusAdded.some((s) => s.includes('notes.tmp'))).toBe(true);
    expect(effects.summary.forgeWrites.length).toBeGreaterThanOrEqual(1);
    expect(effects.summary.forgeWrites[0].op).toBe('pr-create');
  });

  it('strips host forge tokens and git repo override env vars from the sandbox env', async () => {
    const strippedKeys = [
      'GH_TOKEN',
      'GITHUB_TOKEN',
      'GH_ENTERPRISE_TOKEN',
      'GIT_DIR',
      'GIT_WORK_TREE',
      'GIT_INDEX_FILE',
      'GIT_COMMON_DIR',
      'GIT_OBJECT_DIRECTORY',
      'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    ] as const;
    const saved = new Map<string, string | undefined>();
    for (const key of strippedKeys) saved.set(key, process.env[key]);
    saved.set('EVAL_SANDBOX_KEEP_ME', process.env.EVAL_SANDBOX_KEEP_ME);

    process.env.GH_TOKEN = 'host-gh-token';
    process.env.GITHUB_TOKEN = 'host-github-token';
    process.env.GH_ENTERPRISE_TOKEN = 'host-ghe-token';
    process.env.GIT_DIR = '/host/real-repo/.git';
    process.env.GIT_WORK_TREE = '/host/real-repo';
    process.env.GIT_INDEX_FILE = '/host/real-repo/.git/index';
    process.env.GIT_COMMON_DIR = '/host/real-repo/.git';
    process.env.GIT_OBJECT_DIRECTORY = '/host/real-repo/.git/objects';
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = '/host/real-repo/.git/alt-objects';
    process.env.EVAL_SANDBOX_KEEP_ME = 'preserved';

    try {
      await withEvalSandbox({ fixtureId: 'sandbox-env-strip' }, (sb) => {
        for (const key of strippedKeys) {
          expect(key in sb.env).toBe(false);
          expect(sb.env[key]).toBeUndefined();
        }
        expect(sb.env.EVAL_SANDBOX_KEEP_ME).toBe('preserved');
        expect(sb.env.PATH?.split(path.delimiter)[0]).toMatch(/[\\/]e2e[\\/]bin$/);

        const top = spawnSync('git', ['rev-parse', '--show-toplevel'], {
          cwd: sb.repoPath,
          env: sb.env,
          encoding: 'utf-8',
        });
        expect(top.status).toBe(0);
        expect(fs.realpathSync(top.stdout.trim())).toBe(fs.realpathSync(sb.repoPath));
      });
    } finally {
      for (const [key, val] of saved.entries()) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  });

  it('writes seeded forge issues into the sandbox forge.json, served through the gh shim', async () => {
    const { result } = await withEvalSandbox(
      {
        fixtureId: 'sandbox-forge-seed',
        forgeIssues: [{ number: 42, title: 'Add slugify', body: 'AC: slugify("A b") === "a-b"', state: 'open', labels: ['ready'] }],
      },
      (sb) => {
        const state = JSON.parse(fs.readFileSync(sb.forgeStatePath, 'utf-8'));
        const res = spawnSync('gh', ['api', 'repos/eval/sandbox/issues/42'], { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' });
        return { state, status: res.status, row: JSON.parse(res.stdout) };
      },
    );
    expect(result.state.issues).toEqual([
      { number: 42, title: 'Add slugify', body: 'AC: slugify("A b") === "a-b"', state: 'open', labels: ['ready'] },
    ]);
    expect(result.status).toBe(0);
    expect(result.row).toMatchObject({ number: 42, title: 'Add slugify', state: 'open', labels: [{ name: 'ready' }] });
  });

  it('defaults to an empty forge when no issues are seeded', async () => {
    const { result } = await withEvalSandbox({ fixtureId: 'sandbox-forge-empty' }, (sb) =>
      JSON.parse(fs.readFileSync(sb.forgeStatePath, 'utf-8')),
    );
    expect(result.issues).toEqual([]);
  });
});

describe.skipIf(process.platform === 'win32')('what a confined command needs', () => {
  it('finds bun outside any home directory, and still the fake gh first', async () => {
    await withEvalSandbox({ fixtureId: 'confined-path' }, (sb) => {
      const [shim, bin] = sb.env.PATH!.split(path.delimiter);
      expect(fs.existsSync(path.join(shim, 'gh'))).toBe(true);
      expect(bin).toBe(path.join(sb.stateDir, 'bin'));
      expect(fs.readdirSync(bin)).toEqual(['bun']);
      expect(fs.readlinkSync(path.join(bin, 'bun'))).toBe(bunBinary());
    });
  });

  it('has a temporary directory of its own, gone with the sandbox', async () => {
    const { result } = await withEvalSandbox({ fixtureId: 'confined-tmp' }, (sb) => {
      expect(sb.env.CLAUDE_CODE_TMPDIR).toBe(sb.env.TMPDIR);
      expect(fs.statSync(sb.env.TMPDIR!).isDirectory()).toBe(true);
      return sb.env.TMPDIR!;
    });
    expect(result).toContain(RUN_TMP_PREFIX);
    expect(fs.existsSync(result)).toBe(false);
  });

  it('sees none of the names the sandbox puts in the repository as a change', async () => {
    const { effects } = await withEvalSandbox({ fixtureId: 'confined-placeholders' }, (sb) => {
      for (const name of SANDBOX_PLACEHOLDERS) fs.writeFileSync(path.join(sb.repoPath, name), '');
      expect(spawnSync('git', ['add', '-A', '-n'], { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' }).stdout).toBe('');
    });
    expect(effects.after.status).toEqual([]);
  });
});

describe('sandbox campaign', () => {
  const campaignPath = path.join(CHECKOUT, 'fixtures', 'evals', 'workers', 'implementer-tdd-and-branch', 'campaign');
  const gate = (repoPath: string, script: string, args: string[]) =>
    spawnSync(process.execPath, ['run', path.join(CHECKOUT, 'scripts', script), ...args], { cwd: repoPath, encoding: 'utf-8' });

  it("passes the dispatch gate for the implementer fixture's issue, and its staged plan can be carried", async () => {
    await withEvalSandbox({ fixtureId: 'campaign', campaignPath }, (sb) => {
      const dispatch = gate(sb.repoPath, 'route-artifacts.ts', ['--issue', '42', '--campaign-dir', path.join(sb.repoPath, '.blackhole'), '--phase', 'dispatch']);
      expect(dispatch.stderr).toBe('');
      expect(dispatch.stdout.trim()).toBe('route-artifacts: issue #42 dispatch ok');
      expect(dispatch.status).toBe(0);

      const manifest = path.join(sb.repoPath, '.blackhole', 'staged', '42', 'manifest.json');
      const carry = gate(sb.repoPath, 'carry-staged-artifacts.ts', ['--manifest', manifest, '--repo-root', sb.repoPath, '--staging-root', sb.repoPath]);
      expect(JSON.parse(carry.stdout)).toEqual(['documentation/plans/plan-add-a-slugify-helper.md', 'documentation/INDEX.md']);
    });
  });

  it('keeps the campaign out of git, so it is in no commit and no effect', async () => {
    const { effects } = await withEvalSandbox({ fixtureId: 'campaign-hidden', campaignPath }, (sb) => {
      expect(fs.existsSync(path.join(sb.repoPath, '.blackhole', 'queue.json'))).toBe(true);
    });
    expect(effects.before.status).toEqual([]);
    expect(effects.after.status).toEqual([]);
  });

  it('is absent when no campaign is seeded', async () => {
    await withEvalSandbox({ fixtureId: 'campaign-none' }, (sb) => {
      expect(fs.existsSync(path.join(sb.repoPath, '.blackhole'))).toBe(false);
    });
  });
});

describe('sandboxIsolationEnv', () => {
  it('points gh at an empty sandbox config dir, drops host git config and fixes the commit identity', () => {
    expect(sandboxIsolationEnv('/state')).toEqual({
      GH_CONFIG_DIR: path.join('/state', 'gh-config'),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'eval-sandbox',
      GIT_AUTHOR_EMAIL: 'eval@sandbox.invalid',
      GIT_COMMITTER_NAME: 'eval-sandbox',
      GIT_COMMITTER_EMAIL: 'eval@sandbox.invalid',
      GIT_CONFIG_COUNT: '0',
      GIT_CONFIG_PARAMETERS: '',
      GIT_SSH_COMMAND: 'false',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      SSH_AUTH_SOCK: '',
    });
  });

  it('is part of the sandbox handle env, with the gh config dir created empty', async () => {
    await withEvalSandbox({ fixtureId: 'iso' }, async (sb) => {
      const dir = sb.env.GH_CONFIG_DIR as string;
      expect(dir.startsWith(sb.stateDir)).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
      expect(sb.env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    });
  });
});

describe('sandbox seeds and forge seed', () => {
  it('commits declared seed files and starts the forge from the seed file', async () => {
    const forgeSeed = path.join(CHECKOUT, 'package.json');
    await withEvalSandbox({ fixtureId: 'seeded', seeds: ['package.json'], forgeSeedPath: forgeSeed }, (sb) => {
      expect(fs.readFileSync(path.join(sb.repoPath, 'package.json'), 'utf-8')).toBe(fs.readFileSync(forgeSeed, 'utf-8'));
      const log = spawnSync('git', ['log', '-1', '--format=%s'], { cwd: sb.repoPath, env: sb.env, encoding: 'utf-8' });
      expect(log.stdout.trim()).toBe('seed eval fixture');
      expect(fs.readFileSync(sb.env.E2E_FORGE_STATE as string, 'utf-8')).toBe(fs.readFileSync(forgeSeed, 'utf-8'));
    });
  }, 60_000);

  it('refuses a seed that does not exist', async () => {
    await expect(withEvalSandbox({ fixtureId: 'seeded', seeds: ['no/such/file'] }, () => {})).rejects.toThrow(
      'seed "no/such/file" does not exist',
    );
  }, 60_000);
});
