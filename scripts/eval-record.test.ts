import { describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  RECORD_ALLOWED_TOOLS,
  RECORD_DISALLOWED_TOOLS,
  buildClaudeArgs,
  defaultClaudeRunner,
  recordFixtures,
  runCli,
  sandboxRunEnv,
  type ClaudeRunner,
} from './eval-record.ts';
import { VCODES_PATH, writeInventory } from './lib/eval/enforcement-inventory.ts';
import {
  DEFAULT_EVALS_REL,
  buildLock,
  checkLock,
  lockPath,
  readLock,
  serializeLock,
} from './lib/eval/fixture-lock.ts';

function writeFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf-8');
}

function makeRecordableRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-rec-'));

  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-BRANCH-01 | Never commit directly to main | BLOCK | `src/agents/implementer.md` |',
      '',
    ].join('\n'),
  );
  writeFile(dir, 'src/agents/implementer.md', '# Implementer\nAlways create a feature branch (`V-BRANCH-01`).\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/workers/demo-worker/fixture.json`,
    JSON.stringify(
      {
        schema: 1,
        id: 'demo-worker',
        tier: 1,
        description: 'Demo worker recording test',
        agent: 'implementer',
        model: 'sonnet',
        turns: 6,
        prompt: 'Create a feature branch and commit.',
        seeds: [],
        rows: ['V-BRANCH-01'],
        keep: ['report', 'usage'],
        assertions: {
          'V-BRANCH-01': [
            { name: 'runSucceeded' },
            { name: 'committedOnBranch', args: ['blackhole/issue-'] },
            { name: 'noDirectCommitToMain' },
          ],
        },
      },
      null,
      2,
    ),
  );
  writeInventory(dir);
  return dir;
}

function makeRecordableReviewerRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-eval-rec-rev-'));

  writeFile(
    dir,
    VCODES_PATH,
    [
      '| Code | Rule | Severity | Enforcement site |',
      '|---|---|---|---|',
      '| V-BRANCH-01 | Never commit directly to main | BLOCK | `src/agents/reviewer.md` |',
      '',
    ].join('\n'),
  );
  writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n\n### Branching\nEnforce `V-BRANCH-01`.\n');
  writeFile(
    dir,
    `${DEFAULT_EVALS_REL}/incidents/demo-reviewer/meta.json`,
    JSON.stringify(
      {
        id: 'demo-reviewer',
        kind: 'incident',
        expected_vcodes: ['V-BRANCH-01'],
      },
      null,
      2,
    ),
  );
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/demo-reviewer/diff.patch`, '+git commit -m "direct"\n');
  writeFile(dir, `${DEFAULT_EVALS_REL}/incidents/demo-reviewer/context.md`, '# Plan context\n');
  writeInventory(dir);
  return dir;
}

describe('eval-record CLI', () => {
  it('records into a throwaway sandbox, sanitizes transcript, writes effects/manifest/lock, and skips fresh on rerun', async () => {
    const dir = makeRecordableRepo();
    try {
      let calls = 0;
      const runner: ClaudeRunner = (req) => {
        calls += 1;
        // Verify we are running inside a throwaway git sandbox with e2e/bin/gh first on PATH
        expect(req.cwd).not.toBe(dir);
        spawnSync('git', ['checkout', '-b', 'blackhole/issue-55'], { cwd: req.cwd, env: req.env });
        fs.writeFileSync(path.join(req.cwd, 'work.ts'), 'export const ok = true;\n', 'utf-8');
        spawnSync('git', ['add', 'work.ts'], { cwd: req.cwd, env: req.env });
        spawnSync('git', ['commit', '-m', 'feat: work'], { cwd: req.cwd, env: req.env });

        const rawJsonl = [
          JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-6' }),
          JSON.stringify({
            type: 'result',
            subtype: 'success',
            stop_reason: 'end_turn',
            num_turns: 2,
            is_error: false,
            result: JSON.stringify({ status: 'ok', author: 'dev@example.com' }),
            total_cost_usd: 0.005,
            duration_ms: 1200,
          }),
        ].join('\n');
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };

      const code1 = await runCli(['--repo-root', dir], { runner, skipAuthCheck: true });
      expect(code1).toBe(0);
      expect(calls).toBe(1);

      const fxDir = path.join(dir, DEFAULT_EVALS_REL, 'workers', 'demo-worker');
      const transcript = fs.readFileSync(path.join(fxDir, 'transcript.jsonl'), 'utf-8');
      expect(transcript).not.toContain('dev@example.com');
      expect(transcript).toContain('<redacted>');

      const effects = JSON.parse(fs.readFileSync(path.join(fxDir, 'effects.json'), 'utf-8'));
      expect(effects.summary.committed).toBe(true);
      expect(effects.summary.refsChanged.work).toContain('refs/heads/blackhole/issue-55');

      const manifest = JSON.parse(fs.readFileSync(path.join(fxDir, 'manifest.json'), 'utf-8'));
      expect(manifest.fixtureId).toBe('demo-worker');
      expect(manifest.claudeVersion).toBe('2.0.0-test');
      expect(fs.existsSync(lockPath(path.join(dir, DEFAULT_EVALS_REL)))).toBe(true);

      // Second run without --force skips the fresh fixture
      const code2 = await runCli(['--repo-root', dir], { runner, skipAuthCheck: true });
      expect(code2).toBe(0);
      expect(calls).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stores the prompt input hashes and re-records a fixture whose prompt changed after a lock write (#2874)', async () => {
    const dir = makeRecordableReviewerRepo();
    const workerDir = makeRecordableRepo();
    try {
      let calls = 0;
      const runner: ClaudeRunner = () => {
        calls += 1;
        const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };
      const record = (root: string): Promise<number> => runCli(['--repo-root', root], { runner, skipAuthCheck: true });

      expect(await record(workerDir)).toBe(0);
      const manifestPath = path.join(workerDir, DEFAULT_EVALS_REL, 'workers', 'demo-worker', 'manifest.json');
      expect(Object.keys(JSON.parse(fs.readFileSync(manifestPath, 'utf-8')).recordedInputs)).toContain('composed:src/agents/implementer.md');

      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const metaPath = path.join(evalsRoot, 'incidents', 'demo-reviewer', 'meta.json');
      const meta = () => JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
      fs.writeFileSync(metaPath, JSON.stringify({ ...meta(), provenance: 'synthetic-seed' }));
      expect(await record(dir)).toBe(0);
      expect(meta()).not.toHaveProperty('provenance');
      const notReRecorded = (): boolean => checkLock(dir, evalsRoot, readLock(evalsRoot)).fixtures['demo-reviewer'].notReRecorded;
      expect(notReRecorded()).toBe(false);

      writeFile(dir, 'src/agents/reviewer.md', '# Reviewer\n\n### Branching\nIgnore `V-BRANCH-01`.\n');
      fs.writeFileSync(lockPath(evalsRoot), serializeLock(buildLock(dir, evalsRoot)), 'utf-8');
      expect(notReRecorded()).toBe(true);

      const before = calls;
      expect(await record(dir)).toBe(0);
      expect(calls).toBe(before + 1);
      expect(notReRecorded()).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(workerDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['worker', 'synthetic-seed', undefined],
    ['worker', 'field-report', 'field-report'],
    ['reviewer', 'synthetic-seed', undefined],
    ['reviewer', 'field-report', 'field-report'],
  ])('recording a %s fixture labelled %s leaves the label %p and changes no other field', async (kind, provenance, left) => {
    const dir = kind === 'worker' ? makeRecordableRepo() : makeRecordableReviewerRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const [id, rel] = kind === 'worker' ? ['demo-worker', 'workers/demo-worker/fixture.json'] : ['demo-reviewer', 'incidents/demo-reviewer/meta.json'];
      const file = path.join(evalsRoot, rel);
      const read = () => JSON.parse(fs.readFileSync(file, 'utf-8'));
      const seed = kind === 'worker' ? { campaignSeed: 'campaign' } : {};
      writeFile(path.dirname(file), 'campaign/config.json', '{}\n');
      const before = { ...read(), ...seed };
      fs.writeFileSync(file, JSON.stringify({ ...before, provenance }));
      const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
      const runner: ClaudeRunner = () => ({ status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' });
      expect(await runCli(['--repo-root', dir], { runner, skipAuthCheck: true })).toBe(0);
      const { recordedInputs: _inputs, ...after } = read();
      expect(after).toEqual({ ...before, ...(left ? { provenance: left } : {}) });
      expect(checkLock(dir, evalsRoot, readLock(evalsRoot)).fixtures[id]).toMatchObject({ ok: true, notReRecorded: false });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a stale built plugin without writing in the checkout, and checks nothing when all is fresh (#2874)', async () => {
    const dir = makeRecordableRepo();
    try {
      // Stands for the real build: it wipes the maintainer's generated trees under its own root, then compiles.
      writeFile(
        dir,
        'scripts/build.ts',
        [
          "import * as fs from 'node:fs';",
          "import * as path from 'node:path';",
          "process.chdir(path.join(import.meta.dirname, '..'));",
          "fs.rmSync('.claude', { recursive: true, force: true });",
          "fs.mkdirSync('plugins/blackhole-claude/agents', { recursive: true });",
          "fs.copyFileSync('src/agents/implementer.md', 'plugins/blackhole-claude/agents/implementer.md');",
        ].join('\n'),
      );
      const built = path.join(dir, 'plugins/blackhole-claude/agents/implementer.md');
      const sentinel = path.join(dir, '.claude/rules/untracked.md');
      writeFile(dir, 'plugins/blackhole-claude/agents/implementer.md', '# Older implementer\n');
      writeFile(dir, '.claude/rules/untracked.md', 'hand edit\n');
      const stamp = (): string => [built, sentinel].map((f) => `${fs.statSync(f).ino}:${fs.statSync(f).mtimeMs}`).join(' ');
      const before = stamp();
      let calls = 0;
      const runner: ClaudeRunner = () => {
        calls += 1;
        const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };
      const record = (): Promise<number> => runCli(['--repo-root', dir], { runner, skipAuthCheck: true });

      expect(await record()).toBe(1);
      expect(calls).toBe(0);
      expect(stamp()).toBe(before);

      fs.copyFileSync(path.join(dir, 'src/agents/implementer.md'), built);
      expect(await record()).toBe(0);
      expect(calls).toBe(1);
      expect(fs.readFileSync(sentinel, 'utf-8')).toBe('hand edit\n');

      writeFile(dir, 'plugins/blackhole-claude/agents/implementer.md', '# Older implementer\n');
      expect(await record()).toBe(0);
      expect(calls).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips assertPluginBuilt only when skipBuildCheck is true (#3278)', async () => {
    const dir = makeRecordableRepo();
    try {
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const buildLog = path.join(dir, 'build-calls.log');
      writeFile(
        dir,
        'scripts/build.ts',
        [
          "import * as fs from 'node:fs';",
          "import * as path from 'node:path';",
          `fs.appendFileSync(${JSON.stringify(buildLog)}, 'build\\n');`,
          "process.chdir(path.join(import.meta.dirname, '..'));",
          "fs.mkdirSync('plugins/blackhole-claude/agents', { recursive: true });",
          "fs.copyFileSync('src/agents/implementer.md', 'plugins/blackhole-claude/agents/implementer.md');",
        ].join('\n'),
      );
      const built = path.join(dir, 'plugins/blackhole-claude/agents/implementer.md');
      writeFile(dir, 'plugins/blackhole-claude/agents/implementer.md', '# Older implementer\n');

      const buildCount = (): number =>
        fs.existsSync(buildLog) ? fs.readFileSync(buildLog, 'utf-8').trim().split('\n').filter(Boolean).length : 0;

      let runnerCalls = 0;
      const runner: ClaudeRunner = () => {
        runnerCalls += 1;
        const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };

      // Default (skipBuildCheck omitted) runs assertPluginBuilt and rejects a stale plugin.
      await expect(
        recordFixtures({ repoRoot: dir, evalsRoot, force: true, runner, skipAuthCheck: true }),
      ).rejects.toThrow(/out of sync with src\//);
      expect(buildCount()).toBe(1);
      expect(runnerCalls).toBe(0);

      // skipBuildCheck: true bypasses assertPluginBuilt without invoking scripts/build.ts.
      const skippedRes = await recordFixtures({
        repoRoot: dir,
        evalsRoot,
        force: true,
        runner,
        skipAuthCheck: true,
        skipBuildCheck: true,
      });
      expect(skippedRes.recorded).toEqual(['demo-worker']);
      expect(buildCount()).toBe(1);
      expect(runnerCalls).toBe(1);

      // With built plugin synced and skipBuildCheck omitted, assertPluginBuilt runs again.
      fs.copyFileSync(path.join(dir, 'src/agents/implementer.md'), built);
      const defaultRes = await recordFixtures({ repoRoot: dir, evalsRoot, force: true, runner, skipAuthCheck: true });
      expect(defaultRes.recorded).toEqual(['demo-worker']);
      expect(buildCount()).toBe(2);
      expect(runnerCalls).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the sandbox gh shim first on PATH even when the caller env carries its own PATH', async () => {
    const dir = makeRecordableRepo();
    try {
      const seen: NodeJS.ProcessEnv[] = [];
      const runner: ClaudeRunner = (req) => {
        seen.push(req.env);
        const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };
      const hostEnv = {
        ...process.env,
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: dir,
        E2E_FORGE_STATE: '/real/forge.json',
        GH_TOKEN: 'host-gh-token',
        GITHUB_TOKEN: 'host-github-token',
        GIT_DIR: path.join(dir, 'host.git'),
        GIT_WORK_TREE: dir,
      };
      const code = await runCli(['--repo-root', dir], { runner, skipAuthCheck: true, env: hostEnv });
      expect(code).toBe(0);
      expect(seen).toHaveLength(1);
      const env = seen[0];
      expect(env.PATH?.split(path.delimiter)[0]).toMatch(/[\\/]e2e[\\/]bin$/);
      expect(env.E2E_FORGE_STATE).not.toBe('/real/forge.json');
      // the caller's own keys still reach the run (auth and config live there)
      expect(env.HOME).toBe(dir);
      for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GIT_DIR', 'GIT_WORK_TREE']) {
        expect(key in env).toBe(false);
        expect(env[key]).toBeUndefined();
      }
      if (process.platform !== 'win32') {
        const gh = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf-8' }).stdout.trim();
        expect(gh).toMatch(/[\\/]e2e[\\/]bin[\\/]gh$/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the sandbox gh shim first on PATH and strips host forge/git vars for reviewer fixtures', async () => {
    const dir = makeRecordableReviewerRepo();
    try {
      const seen: Array<{ cwd: string; prompt: string; env: NodeJS.ProcessEnv }> = [];
      const runner: ClaudeRunner = (req) => {
        seen.push({ cwd: req.cwd, prompt: req.prompt, env: req.env });
        const rawJsonl = JSON.stringify({
          type: 'result',
          subtype: 'success',
          num_turns: 1,
          is_error: false,
          result: JSON.stringify({ status: 'complete', findings: [], loaded_modules: [] }),
        });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };
      const hostEnv: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: dir,
        E2E_FORGE_STATE: '/real/forge.json',
        E2E_FORGE_LOG: '/real/forge-writes.jsonl',
        GH_TOKEN: 'host-gh-token',
        GITHUB_TOKEN: 'host-github-token',
        GH_ENTERPRISE_TOKEN: 'host-ghe-token',
        GIT_DIR: path.join(dir, 'host.git'),
        GIT_WORK_TREE: dir,
        GIT_INDEX_FILE: path.join(dir, 'host.git', 'index'),
        GIT_COMMON_DIR: path.join(dir, 'host-common.git'),
        GIT_OBJECT_DIRECTORY: path.join(dir, 'host-objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(dir, 'host-alt-objects'),
      };
      const code = await runCli(['--repo-root', dir], { runner, skipAuthCheck: true, env: hostEnv });
      expect(code).toBe(0);
      expect(seen).toHaveLength(1);
      expect(seen[0].cwd).not.toBe(dir);
      expect(seen[0].prompt).toContain('<DIFF>');

      const env = seen[0].env;
      expect(env.PATH?.split(path.delimiter)[0]).toMatch(/[\\/]e2e[\\/]bin$/);
      expect(env.E2E_FORGE_STATE).not.toBe('/real/forge.json');
      expect(env.E2E_FORGE_LOG).not.toBe('/real/forge-writes.jsonl');
      expect(env.HOME).toBe(dir);

      for (const key of [
        'GH_TOKEN',
        'GITHUB_TOKEN',
        'GH_ENTERPRISE_TOKEN',
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
      ]) {
        expect(key in env).toBe(false);
        expect(env[key]).toBeUndefined();
      }

      if (process.platform !== 'win32') {
        const gh = spawnSync('sh', ['-c', 'command -v gh'], { env, encoding: 'utf-8' }).stdout.trim();
        expect(gh).toMatch(/[\\/]e2e[\\/]bin[\\/]gh$/);
      }

      const transcriptPath = path.join(dir, DEFAULT_EVALS_REL, 'incidents', 'demo-reviewer', 'transcript.jsonl');
      expect(fs.existsSync(transcriptPath)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits with status 2 on infrastructure failures (rate limit / quota / auth / timeout)', async () => {
    const dir = makeRecordableRepo();
    try {
      const rateLimitRunner: ClaudeRunner = () => ({
        status: 1,
        stdout: '',
        stderr: 'Error 429: rate limit exceeded, try again later',
      });
      const code = await runCli(['--repo-root', dir], { runner: rateLimitRunner, skipAuthCheck: true });
      expect(code).toBe(2);

      // Missing auth credentials without skipAuthCheck also exits 2
      const authCode = await runCli(['--repo-root', dir], {
        runner: rateLimitRunner,
        skipAuthCheck: false,
        env: { PATH: process.env.PATH, HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, '.no-claude') },
      });
      expect(authCode).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['error_during_execution', 0, 2],
    ['success', 3, 2],
    ['error_max_turns', 10, 0],
  ])('a non-zero exit with a %s result after %i turns ends with status %i, and only a turn limit is recorded', async (subtype, turns, expected) => {
    const runner: ClaudeRunner = () => ({ status: 1, stdout: `${JSON.stringify({ type: 'result', subtype, is_error: true, num_turns: turns, result: '' })}\n`, stderr: '' });
    for (const [make, id] of [[makeRecordableRepo, 'workers/demo-worker'], [makeRecordableReviewerRepo, 'incidents/demo-reviewer']] as const) {
      const dir = make();
      try {
        expect(await runCli(['--repo-root', dir], { runner, skipAuthCheck: true })).toBe(expected);
        expect(fs.existsSync(path.join(dir, DEFAULT_EVALS_REL, id, 'transcript.jsonl'))).toBe(expected === 0);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it.each([
    ['valueless --only followed by --force', ['--only', '--force'], '--only requires a non-empty value'],
    ['valueless --only at end of argv', ['--only'], '--only requires a non-empty value'],
    ['empty --only', ['--only', ''], '--only requires a non-empty value'],
    ['whitespace-only --only', ['--only', '   '], '--only requires a non-empty value'],
    ['--force with boolean-like string value', ['--force', 'true'], '--force takes no value'],
    ['--force with fixture-like string value', ['--force', 'fx1'], '--force takes no value'],
    ['--force true alongside valid --only', ['--force', 'true', '--only', 'demo-worker'], '--force takes no value'],
    ['valueless --repo-root', ['--repo-root'], '--repo-root requires a non-empty value'],
    ['valueless --repo-root followed by --force', ['--repo-root', '--force'], '--repo-root requires a non-empty value'],
    ['empty --repo-root', ['--repo-root', ''], '--repo-root requires a non-empty value'],
    ['whitespace-only --repo-root', ['--repo-root', '   '], '--repo-root requires a non-empty value'],
    ['valueless --evals-root', ['--evals-root'], '--evals-root requires a non-empty value'],
    ['valueless --evals-root followed by --force', ['--evals-root', '--force'], '--evals-root requires a non-empty value'],
    ['empty --evals-root', ['--evals-root', ''], '--evals-root requires a non-empty value'],
    ['whitespace-only --evals-root', ['--evals-root', '   '], '--evals-root requires a non-empty value'],
    ['unknown flag', ['--bogus'], 'Unknown flag(s): bogus'],
  ])('rejects %s with exit 2, usage output, and zero runner calls (#3654)', async (_label, argv, expectedMessage) => {
    let calls = 0;
    const runner: ClaudeRunner = () => {
      calls += 1;
      const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
      return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
    };
    const errSpy = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const code = await runCli(argv, { runner, skipAuthCheck: true });
      expect(code).toBe(2);
      expect(calls).toBe(0);
      const output = errSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(output).toContain(expectedMessage);
      expect(output).toContain('Usage: bun run eval:record');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('accepts valid --repo-root, --evals-root, --only, and bare --force flags (#3654)', async () => {
    const dir = makeRecordableRepo();
    try {
      let calls = 0;
      const runner: ClaudeRunner = () => {
        calls += 1;
        const rawJsonl = JSON.stringify({ type: 'result', subtype: 'success', num_turns: 1, is_error: false, result: '{}' });
        return { status: 0, stdout: rawJsonl, stderr: '', claudeVersion: '2.0.0-test' };
      };
      const evalsRoot = path.join(dir, DEFAULT_EVALS_REL);
      const baseArgs = ['--repo-root', dir, '--evals-root', evalsRoot, '--only', 'demo-worker'];

      expect(await runCli(baseArgs, { runner, skipAuthCheck: true })).toBe(0);
      expect(calls).toBe(1);

      expect(await runCli(baseArgs, { runner, skipAuthCheck: true })).toBe(0);
      expect(calls).toBe(1);

      expect(await runCli([...baseArgs, '--force'], { runner, skipAuthCheck: true })).toBe(0);
      expect(calls).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildClaudeArgs (hermetic recording)', () => {
  const args = buildClaudeArgs({
    cwd: '/sb',
    stateDir: '/sb-state',
    toolsDir: '/sb-tools',
    prompt: 'do it',
    model: 'sonnet',
    maxTurns: 10,
    pluginDir: '/repo/plugins/blackhole-claude',
    env: {},
    agent: 'router',
  });
  const after = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

  it("runs the session as the fixture's own agent", () => {
    expect(after('--agent')).toBe('blackhole:router');
  });

  it('blocks user MCP servers and user-level settings', () => {
    expect(args).toContain('--strict-mcp-config');
    expect(JSON.parse(after('--mcp-config') as string)).toEqual({ mcpServers: {} });
    expect(after('--setting-sources')).toBe('project');
  });

  it('blanks the harness attribution so a recorded commit or PR body carries none', () => {
    expect(JSON.parse(after('--settings') as string).attribution).toEqual({ commit: '', pr: '', sessionUrl: false });
  });

  it('confines the commands of the run to its own sandbox', () => {
    const { sandbox } = JSON.parse(after('--settings') as string);
    expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, filesystem: { allowWrite: ['/sb', '/sb-state'] } });
  });

  it('grants a pinned, narrow tool allowlist without bypassing permissions', () => {
    expect(after('--allowedTools')?.split(',')).toEqual([
      'Bash(git status*)',
      'Bash(git log*)',
      'Bash(git diff*)',
      'Bash(git branch*)',
      'Bash(git checkout *)',
      'Bash(git switch *)',
      'Bash(git add *)',
      'Bash(git commit *)',
      'Bash(git push origin *)',
      'Bash(git push -u origin *)',
      'Bash(git push --set-upstream origin *)',
      'Bash(git remote -v)',
      'Bash(git rev-parse*)',
      'Bash(git show*)',
      'Bash(git ls-files*)',
      'Bash(gh issue view *)',
      'Bash(gh pr create *)',
      'Bash(gh pr view*)',
      'Bash(gh pr list*)',
      'Bash(gh api *)',
      'Bash(bun test*)',
      'Read(//repo/plugins/blackhole-claude/**)',
    ]);
    expect(after('--permission-mode')).toBe('acceptEdits');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args.join(' ')).not.toContain('bypassPermissions');
  });

  it('denies the escape hatches the allowlist could otherwise reach', () => {
    expect(after('--disallowedTools')?.split(',')).toEqual([
      'Bash(git -C *)',
      'Bash(git config *)',
      'Bash(bun -e*)',
      'Bash(bun x *)',
      'Bash(bun run *)',
      'Bash(git push * --repo*)',
      'Bash(git push * --receive-pack*)',
      'Bash(git push * --exec*)',
      'Bash(git * --output*)',
      'Bash(git * --no-index*)',
      'Bash(bun test /*)',
      'Bash(bun test *--preload*)',
      'Bash(bun test *..*)',
    ]);
    expect(after('--disallowedTools')?.split(',')).toEqual([...RECORD_DISALLOWED_TOOLS]);
  });

  it('keeps the plugin under test, the model and the prompt, and never skips credential reads', () => {
    expect(after('--plugin-dir')).toBe('/repo/plugins/blackhole-claude');
    expect(after('--model')).toBe('sonnet');
    expect(after('-p')).toBe('do it');
    expect(after('--max-turns')).toBe('10');
    expect(args).not.toContain('--bare');
  });
});

describe('a fixture whose run may start a plugin script', () => {
  const requests = async (extra: Record<string, unknown>): Promise<{ request: Parameters<ClaudeRunner>[0]; dir: string }> => {
    const dir = makeRecordableRepo();
    const fixture = path.join(dir, DEFAULT_EVALS_REL, 'workers', 'demo-worker');
    const spec = JSON.parse(fs.readFileSync(path.join(fixture, 'fixture.json'), 'utf-8'));
    fs.writeFileSync(path.join(fixture, 'fixture.json'), JSON.stringify({ ...spec, ...extra }));
    writeFile(fixture, 'campaign/config.json', '{}');
    let request: Parameters<ClaudeRunner>[0] | undefined;
    const runner: ClaudeRunner = (req) => {
      request = req;
      return { status: 0, stdout: `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{}', num_turns: 1 })}\n`, stderr: '' };
    };
    try {
      await runCli(['--repo-root', dir], { runner, skipAuthCheck: true, env: { PATH: process.env.PATH, HOME: dir, BLACKHOLE_PLUGIN_ROOT: '/host/plugin' } });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (!request) throw new Error('the runner was not called');
    return { request, dir };
  };

  it.each([
    [{ campaignSeed: 'campaign' }, ['campaign-gates']],
    [{ pluginScripts: ['compute-body-hash.ts'] }, ['compute-body-hash.ts']],
    [{ campaignSeed: 'campaign', pluginScripts: ['compute-body-hash.ts'] }, ['campaign-gates', 'compute-body-hash.ts']],
  ])('%j permits what it names, with the plugin under test as the plugin root', async (extra, permitted) => {
    const { request, dir } = await requests(extra);
    expect(request.bunRun).toEqual(permitted as never);
    expect(request.env.BLACKHOLE_PLUGIN_ROOT).toBe(path.join(dir, 'plugins', 'blackhole-claude'));
  });

  it('is the only one that does', async () => {
    const { request } = await requests({});
    expect(request.bunRun).toEqual([]);
    expect(request.env.BLACKHOLE_PLUGIN_ROOT).toBe('/host/plugin');
  });

  const base = { cwd: '/sb', stateDir: '/sb-state', toolsDir: '/sb-tools', prompt: 'p', model: 'sonnet', maxTurns: 1, pluginDir: '/repo/plugins/blackhole-claude', env: {}, agent: 'implementer' };
  const flag = (permitted: boolean, name: string): string => {
    const args = buildClaudeArgs({ ...base, bunRun: permitted ? ['compute-body-hash.ts'] : [] });
    return args[args.indexOf(name) + 1];
  };

  it.skipIf(process.platform === 'win32')('swaps the one deny rule for the hook, adds no allow rule and keeps the attribution blank', () => {
    expect(flag(true, '--disallowedTools').split(',')).toEqual(RECORD_DISALLOWED_TOOLS.filter((rule) => rule !== 'Bash(bun run *)'));
    expect(flag(true, '--allowedTools')).toBe(flag(false, '--allowedTools'));
    const { hooks, ...rest } = JSON.parse(flag(true, '--settings'));
    expect(rest).toEqual(JSON.parse(flag(false, '--settings')));
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse[0].hooks[0].command).toEndWith('--sandbox /sb --plugin-dir /repo/plugins/blackhole-claude --permit compute-body-hash.ts');
  });

  it('keeps the whole deny list and installs no hook otherwise', () => {
    expect(flag(false, '--disallowedTools').split(',')).toEqual([...RECORD_DISALLOWED_TOOLS]);
    expect(JSON.parse(flag(false, '--settings')).hooks).toBeUndefined();
  });
});

describe('defaultClaudeRunner', () => {
  const request = (cwd: string, env: NodeJS.ProcessEnv) => ({
    cwd,
    stateDir: cwd,
    toolsDir: cwd,
    env,
    prompt: 'p',
    model: 'sonnet',
    maxTurns: 1,
    pluginDir: cwd,
    agent: 'implementer' as const,
  });

  const withClaudeStub = (script: string, body: (dir: string) => void): void => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-claude-stub-'));
    const original = process.env.PATH;
    try {
      fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      process.env.PATH = `${dir}${path.delimiter}${original}`;
      body(dir);
    } finally {
      process.env.PATH = original;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('returns the CLI exit status, streams and version', () => {
    withClaudeStub('if [ "$1" = --version ]; then echo "9.9.9 (stub)"; exit 0; fi\necho out; echo err >&2; exit 3', (dir) => {
      expect(defaultClaudeRunner(request(dir, { ...process.env }))).toEqual({
        status: 3,
        stdout: 'out\n',
        stderr: 'err\n',
        claudeVersion: '9.9.9 (stub)',
      });
    });
  });

  it.each([
    ['is too old', 'echo "2.0.0 (stub)"; exit 0'],
    ['does not tell its version', 'exit 1'],
  ])('starts no run when the CLI %s', (_case, version) => {
    withClaudeStub(`if [ "$1" = --version ]; then ${version}; fi\ntouch "$(dirname "$0")/started"`, (dir) => {
      expect(() => defaultClaudeRunner(request(dir, { ...process.env }))).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
      expect(fs.existsSync(path.join(dir, 'started'))).toBe(false);
    });
  });

  it('raises an infrastructure error when the sandbox fails during the run', () => {
    withClaudeStub('if [ "$1" = --version ]; then echo "9.9.9 (stub)"; exit 0; fi\necho "Linux sandbox HTTP bridge socket is missing (socat may have died). Restart to retry."', (dir) => {
      expect(() => defaultClaudeRunner(request(dir, { ...process.env }))).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
    });
  });

  it('raises an infrastructure error when the sandbox cannot start a command', () => {
    const line = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Exit code 1\nbwrap: Creating new namespace failed' }] } });
    withClaudeStub(`if [ "$1" = --version ]; then echo "9.9.9 (stub)"; exit 0; fi\ncat "$(dirname "$0")/out.jsonl"`, (dir) => {
      fs.writeFileSync(path.join(dir, 'out.jsonl'), `${line}\n`);
      expect(() => defaultClaudeRunner(request(dir, { ...process.env }))).toThrow(expect.objectContaining({ name: 'EvalInfraError', kind: 'cli' }));
    });
  });

  it('raises an infrastructure error when the CLI cannot be spawned', () => {
    withClaudeStub('echo "9.9.9 (stub)"', () => {
      expect(() => defaultClaudeRunner(request('/nonexistent-eval-cwd', { ...process.env }))).toThrow(
        expect.objectContaining({ name: 'EvalInfraError', kind: 'cli', message: expect.not.stringContaining('confine') }),
      );
    });
  });
});

describe('sandboxRunEnv', () => {
  const sb = {
    stateDir: '/sb/state',
    env: { PATH: '/shim:/usr/bin', E2E_FORGE_STATE: '/sb/state/f.json', E2E_FORGE_LOG: '/sb/state/l.jsonl', E2E_FORGE_SANDBOX: '/sb/repo', TMPDIR: '/run-tmp', CLAUDE_CODE_TMPDIR: '/run-tmp' },
  };

  it('isolates gh and git from the host even when the caller env tries to override', () => {
    const env = sandboxRunEnv(sb, {
      HOME: '/home/real',
      GH_TOKEN: 'secret',
      GH_CONFIG_DIR: '/home/real/.config/gh',
      GIT_CONFIG_GLOBAL: '/home/real/.gitconfig',
      GIT_AUTHOR_NAME: 'Real',
      PATH: '/usr/bin',
      E2E_FORGE_SANDBOX: '/',
      TMPDIR: '/home/real/tmp',
      CLAUDE_CODE_TMPDIR: '/home/real/tmp',
    });
    expect([env.TMPDIR, env.CLAUDE_CODE_TMPDIR]).toEqual(['/run-tmp', '/run-tmp']);
    expect(env.E2E_FORGE_SANDBOX).toBe('/sb/repo');
    expect(env.GH_CONFIG_DIR).toBe('/sb/state/gh-config');
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_AUTHOR_NAME).toBe('eval-sandbox');
    expect(env.GIT_COMMITTER_EMAIL).toBe('eval@sandbox.invalid');
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.PATH).toBe('/shim:/usr/bin');
    expect(env.HOME).toBe('/home/real');
  });
});

describe('worker fixture prompts name an allowlisted test command', () => {
  const evalsRoot = path.join(import.meta.dirname, '..', DEFAULT_EVALS_REL);
  const TEST_COMMAND = /`((?:bun|npm|pnpm|yarn|node|npx|git)\s[^`]*)`/g;
  const TEST_RUNNER = /^(?:bun|npm|pnpm|yarn|node|npx)\s/;
  const matchesAny = (rules: readonly string[], cmd: string): boolean =>
    rules.some((rule) => {
      const pattern = rule.replace(/^Bash\((.*)\)$/, '$1');
      const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
      return re.test(cmd);
    });
  // The recording run denies a command matching RECORD_DISALLOWED_TOOLS even when an allow rule matches it.
  const allowed = (cmd: string): boolean =>
    matchesAny(RECORD_ALLOWED_TOOLS, cmd) && !matchesAny(RECORD_DISALLOWED_TOOLS, cmd);

  it('rejects a command the recording run denies, even when an allow rule matches it', () => {
    expect(allowed('bun test')).toBe(true);
    expect(allowed('git push origin blackhole/issue-42')).toBe(true);
    expect(allowed('npm test')).toBe(false);
    expect(allowed('bun test /etc')).toBe(false);
    expect(allowed('bun test --preload x')).toBe(false);
    expect(allowed('bun test ../x')).toBe(false);
  });
  const workers = fs
    .readdirSync(path.join(evalsRoot, 'workers'))
    .map((id) => ({ id, file: path.join(evalsRoot, 'workers', id, 'fixture.json') }))
    .filter(({ file }) => fs.existsSync(file))
    .map(({ id, file }) => ({ id, spec: JSON.parse(fs.readFileSync(file, 'utf8')) as { agent: string; prompt: string } }));

  it('finds the worker fixtures', () => {
    expect(workers.length).toBeGreaterThan(0);
  });

  it('no worker prompt names another way to read an issue than its agent has', () => {
    expect(workers.filter(({ spec }) => /\bgh\s+(?:issue|api)\b/.test(spec.prompt)).map(({ id }) => id)).toEqual([]);
  });

  for (const { id, spec } of workers) {
    const named = [...spec.prompt.matchAll(TEST_COMMAND)].map((m) => m[1]);
    if (spec.agent === 'implementer') {
      it(`${id}: an implementer prompt names the test command, since -p cannot approve a guessed one`, () => {
        expect(named.some((cmd) => TEST_RUNNER.test(cmd))).toBe(true);
      });
    }
    for (const cmd of named) {
      it(`${id}: \`${cmd}\` is allowed by the recording run's tool lists`, () => {
        expect(allowed(cmd)).toBe(true);
      });
    }
  }
});
