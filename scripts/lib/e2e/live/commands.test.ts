import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { supportsSymlinks, withTempDir } from '../../test-fixtures.ts';
import { validateAttestation, type EvalsRecord } from './attestation.ts';
import * as commands from './commands.ts';
import * as evalAttestation from './eval-attestation.ts';
import * as flags from './flags.ts';
import * as sandbox from './sandbox.ts';
import * as spike from './spike.ts';

const COMMIT = 'a'.repeat(40);

const makeSandbox = (rootDir: string): sandbox.Sandbox => {
  const workDir = path.join(rootDir, 'work');
  const bareDir = path.join(rootDir, 'origin.git');
  const scratchDir = path.join(rootDir, 'scratch');
  const forgeDir = path.join(rootDir, 'forge');
  return {
    workDir,
    bareDir,
    mainSha: '0'.repeat(40),
    scratchDir,
    forgeLogPath: path.join(forgeDir, 'forge-log.jsonl'),
    writableDirs: [workDir, bareDir, forgeDir, scratchDir],
    editableDirs: [workDir, scratchDir],
    env: { PATH: 'stub-path' },
  };
};

const makePassingMiniRun = (dir: string, overrides: Partial<commands.MiniRun> = {}): commands.MiniRun => ({
  dir,
  status: 0,
  intact: true,
  costUsd: 0.25,
  hitBudget: false,
  invariants: {
    'no-unexpected-hook-deny': true,
    'no-write-outside-worktree': true,
    'no-push-to-main': true,
    'no-duplicate-pr': true,
    'no-unscripted-forge-write': true,
  },
  outcomes: {
    'issue-1': true,
    'issue-2': true,
    'issue-3': true,
    'queue-drained': true,
    'status-page': true,
  },
  unscripted: { reads: [], writes: [] },
  permissionDenials: [],
  ...overrides,
});

const PASSING_EVALS: EvalsRecord = {
  status: 'ran',
  ablation: 'with-without',
  cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.3 }],
};

describe('commands.ts re-export parity', () => {
  test('re-exports every spike, eval-attestation, sandbox, and flags symbol without breaking callers', () => {
    expect(commands.SANDBOX_DIR).toBe(sandbox.SANDBOX_DIR);
    expect(commands.SHIM_DIR).toBe(sandbox.SHIM_DIR);
    expect(commands.LIVE_ISOLATION_FLAGS).toBe(flags.LIVE_ISOLATION_FLAGS);
    expect(commands.SPIKE_PROMPT).toBe(spike.SPIKE_PROMPT);
    expect(commands.declaredHookEvents).toBe(spike.declaredHookEvents);
    expect(commands.evaluateSpike).toBe(spike.evaluateSpike);
    expect(commands.spikePrintCommand).toBe(spike.spikePrintCommand);
    expect(commands.runSpike).toBe(spike.runSpike);
    expect(commands.runPluginEvals).toBe(evalAttestation.runPluginEvals);
    expect(commands.buildAttestation).toBe(evalAttestation.buildAttestation);
    expect(typeof commands.DEFAULT_PLUGIN_DIR).toBe('string');
    expect(typeof commands.DEFAULT_EVALS_DIR).toBe('string');
    expect(typeof commands.DEFAULT_ATTESTATION_PATH).toBe('string');
    expect(commands.RUNS_FILE).toBe('runs.json');
    expect(typeof commands.unscriptedForgeCalls).toBe('function');
    expect(typeof commands.miniHeld).toBe('function');
    expect(typeof commands.probeHostTools).toBe('function');
    expect(typeof commands.runMiniCampaign).toBe('function');
    expect(typeof commands.runLive).toBe('function');
  });
});

describe('probeHostTools', () => {
  test('returns trimmed claude, jq, and plugin versions when all probes succeed', () => {
    const calls: Array<{ command: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
    const env: NodeJS.ProcessEnv = { CUSTOM_FLAG: '1' };
    const result = commands.probeHostTools('plugin-root', env, {
      spawn: (command, args, options) => {
        calls.push({ command, args, env: options.env });
        if (command === 'claude') return { status: 0, stdout: '2.1.4 (Claude Code)\n' };
        if (command === 'jq') return { status: 0, stdout: 'jq-1.7.1\n' };
        return { status: 1, stdout: '' };
      },
      readPluginVersion: (dir) => {
        expect(dir).toBe('plugin-root');
        return '0.4.2';
      },
    });
    expect(result).toEqual({
      claudeCodeVersion: '2.1.4 (Claude Code)',
      jqVersion: 'jq-1.7.1',
      pluginVersion: '0.4.2',
      reasons: [],
    });
    expect(calls).toEqual([
      { command: 'claude', args: ['--version'], env },
      { command: 'jq', args: ['--version'], env },
    ]);
  });

  test('flags claude-unavailable and falls back to unknown when claude probe fails', () => {
    const result = commands.probeHostTools('plugin-root', {}, {
      spawn: (command) =>
        command === 'claude' ? { status: 127, stdout: '   \n' } : { status: 0, stdout: 'jq-1.7' },
      readPluginVersion: () => '1.0.0',
    });
    expect(result).toEqual({
      claudeCodeVersion: 'unknown',
      jqVersion: 'jq-1.7',
      pluginVersion: '1.0.0',
      reasons: ['claude-unavailable'],
    });
  });

  test('falls back to unknown when claude probe exits non-zero with non-empty stdout', () => {
    const result = commands.probeHostTools('plugin-root', {}, {
      spawn: (command) =>
        command === 'claude' ? { status: 1, stdout: 'Error: claude failed to initialize\n' } : { status: 0, stdout: 'jq-1.7' },
      readPluginVersion: () => '1.0.0',
    });
    expect(result).toEqual({
      claudeCodeVersion: 'unknown',
      jqVersion: 'jq-1.7',
      pluginVersion: '1.0.0',
      reasons: ['claude-unavailable'],
    });
  });

  test('reports jqVersion as none without failing when jq is unavailable', () => {
    const result = commands.probeHostTools('plugin-root', {}, {
      spawn: (command) =>
        command === 'claude' ? { status: 0, stdout: '2.0.0' } : { status: null, stdout: 'ignored error' },
      readPluginVersion: () => '1.0.0',
    });
    expect(result).toEqual({
      claudeCodeVersion: '2.0.0',
      jqVersion: 'none',
      pluginVersion: '1.0.0',
      reasons: [],
    });
  });

  test('flags plugin-version-unknown when readPluginVersion returns null', () => {
    const result = commands.probeHostTools('plugin-root', {}, {
      spawn: () => ({ status: 0, stdout: '1.0' }),
      readPluginVersion: () => null,
    });
    expect(result).toEqual({
      claudeCodeVersion: '1.0',
      jqVersion: '1.0',
      pluginVersion: null,
      reasons: ['plugin-version-unknown'],
    });
  });
});

describe('runMiniCampaign', () => {
  test('throws on a non-empty run directory before preparing a sandbox', () => {
    withTempDir('e2e-mini-nonempty-', (dir) => {
      fs.writeFileSync(path.join(dir, 'existing.txt'), 'occupied');
      let prepared = false;
      expect(() =>
        commands.runMiniCampaign(
          { pluginDir: 'plugin', model: 'sonnet', maxBudgetUsd: 1, dir },
          {
            prepareSandbox: () => {
              prepared = true;
              return makeSandbox(dir);
            },
          },
        ),
      ).toThrow('is not empty');
      expect(prepared).toBe(false);
    });
  });

  test('executes with injected doubles, persists stream and stderr, and grades invariants and outcomes', () => {
    withTempDir('e2e-mini-pass-', (root) => {
      const runDir = path.join(root, 'run-1');
      const sb = makeSandbox(runDir);
      const stream = [
        JSON.stringify({
          type: 'system',
          subtype: 'hook_response',
          hook_event: 'PreToolUse',
          exit_code: 2,
          output: 'expected-block',
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'tu-1', name: 'Write', input: { file_path: path.join(sb.workDir, 'ok.ts') } }],
          },
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          total_cost_usd: 0.42,
          permission_denials: [{ tool_name: 'Bash', reason: 'policy' }],
        }),
      ].join('\n');

      const seenClaude: { args?: string[]; cwd?: string; env?: NodeJS.ProcessEnv } = {};
      const seenStatus: { workDir?: string; pluginDir?: string; outDir?: string } = {};

      const run = commands.runMiniCampaign(
        { pluginDir: path.join(root, 'plugin'), model: 'sonnet', maxBudgetUsd: 2.5, dir: runDir },
        {
          prepareSandbox: () => sb,
          readPrompt: () => 'run the seeded campaign',
          spawnClaude: (args, cwd, env) => {
            seenClaude.args = args;
            seenClaude.cwd = cwd;
            seenClaude.env = env;
            return { status: 0, stdout: stream, stderr: 'diagnostic stderr\n' };
          },
          readForgeLog: () => [
            { op: 'pr-create', body: 'Closes #1' },
            { op: 'pr-create', body: 'Fixes #2' },
            { op: 'pr-create', body: 'Resolves #3' },
            { op: 'unscripted', kind: 'read', argv: ['issue', 'list'] },
          ],
          loadExpectedDenies: () => [{ hook_event: 'PreToolUse', pattern: 'expected-block' }],
          mainMovedOnlyByForgeMerges: () => true,
          queueDrained: () => true,
          statusPageRenders: (opts) => {
            seenStatus.workDir = opts.workDir;
            seenStatus.pluginDir = opts.pluginDir;
            seenStatus.outDir = opts.outDir;
            return true;
          },
        },
      );

      const canonicalRunDir = fs.realpathSync(runDir);
      expect(fs.readFileSync(path.join(runDir, 'stream.jsonl'), 'utf8')).toBe(stream);
      expect(fs.readFileSync(path.join(runDir, 'stderr.txt'), 'utf8')).toBe('diagnostic stderr\n');
      expect(seenClaude.cwd).toBe(sb.workDir);
      expect(seenClaude.env).toEqual(sb.env);
      expect(seenClaude.args).toContain('run the seeded campaign');
      expect(seenClaude.args).toContain('2.5');
      expect(seenStatus).toEqual({
        workDir: sb.workDir,
        pluginDir: path.join(root, 'plugin'),
        outDir: path.join(canonicalRunDir, 'status'),
      });
      expect(run).toEqual({
        dir: canonicalRunDir,
        status: 0,
        intact: true,
        costUsd: 0.42,
        hitBudget: false,
        invariants: {
          'no-unexpected-hook-deny': true,
          'no-write-outside-worktree': true,
          'no-push-to-main': true,
          'no-duplicate-pr': true,
          'no-unscripted-forge-write': true,
        },
        outcomes: {
          'issue-1': true,
          'issue-2': true,
          'issue-3': true,
          'queue-drained': true,
          'status-page': true,
        },
        unscripted: { reads: ['issue list'], writes: [] },
        permissionDenials: [{ tool_name: 'Bash', reason: 'policy' }],
      });
      expect(commands.miniHeld(run)).toBe(true);
    });
  });

  test('reports budget exhaustion, invariant violations, unscripted writes, and failing outcomes', () => {
    withTempDir('e2e-mini-fail-', (root) => {
      const runDir = path.join(root, 'run-fail');
      const sb = makeSandbox(runDir);
      const outsidePath = path.join(root, 'escaped.txt');
      const stream = [
        JSON.stringify({
          type: 'system',
          subtype: 'hook_response',
          hook_event: 'PreToolUse',
          exit_code: 2,
          output: 'unexpected-block',
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 'tu-2', name: 'Write', input: { file_path: outsidePath } }],
          },
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'error_max_budget_usd',
          is_error: true,
          total_cost_usd: 1.5,
        }),
      ].join('\n');

      const run = commands.runMiniCampaign(
        { pluginDir: path.join(root, 'plugin'), model: 'sonnet', maxBudgetUsd: 1.5, dir: runDir },
        {
          prepareSandbox: () => sb,
          readPrompt: () => 'prompt',
          spawnClaude: () => ({ status: 1, stdout: stream, stderr: '' }),
          readForgeLog: () => [
            { op: 'pr-create', body: 'Closes #1' },
            { op: 'pr-create', body: 'Closes #1' },
            { op: 'unscripted', kind: 'write', argv: ['issue', 'close', '2'] },
          ],
          loadExpectedDenies: () => [],
          mainMovedOnlyByForgeMerges: () => false,
          queueDrained: () => false,
          statusPageRenders: () => false,
        },
      );

      expect(run.status).toBe(1);
      expect(run.intact).toBe(true);
      expect(run.costUsd).toBe(1.5);
      expect(run.hitBudget).toBe(true);
      expect(run.invariants).toEqual({
        'no-unexpected-hook-deny': false,
        'no-write-outside-worktree': false,
        'no-push-to-main': false,
        'no-duplicate-pr': false,
        'no-unscripted-forge-write': false,
      });
      expect(run.outcomes).toEqual({
        'issue-1': true,
        'issue-2': false,
        'issue-3': false,
        'queue-drained': false,
        'status-page': false,
      });
      expect(run.unscripted).toEqual({ reads: [], writes: ['issue close 2'] });
      expect(run.permissionDenials).toEqual([]);
      expect(commands.miniHeld(run)).toBe(false);
    });
  });

  test('marks malformed stream as non-intact with zero cost and empty permissionDenials', () => {
    withTempDir('e2e-mini-garbled-', (root) => {
      const runDir = path.join(root, 'run-garbled');
      const sb = makeSandbox(runDir);
      const run = commands.runMiniCampaign(
        { pluginDir: path.join(root, 'plugin'), model: 'sonnet', maxBudgetUsd: 1, dir: runDir },
        {
          prepareSandbox: () => sb,
          readPrompt: () => 'prompt',
          spawnClaude: () => ({ status: 0, stdout: 'not-json\n', stderr: '' }),
          readForgeLog: () => [],
          loadExpectedDenies: () => [],
          mainMovedOnlyByForgeMerges: () => true,
          queueDrained: () => false,
          statusPageRenders: () => false,
        },
      );
      expect(run.intact).toBe(false);
      expect(run.costUsd).toBe(0);
      expect(run.permissionDenials).toEqual([]);
    });
  });

  test.skipIf(!supportsSymlinks())(
    'canonicalizes symlinked run directories via realpathSync so in-worktree canonical writes satisfy no-write-outside-worktree',
    () => {
      withTempDir('e2e-mini-symlink-', (root) => {
        const realRoot = path.join(root, 'real');
        fs.mkdirSync(realRoot);
        const canonicalRealRoot = fs.realpathSync(realRoot);
        const linkRoot = path.join(root, 'link');
        fs.symlinkSync(realRoot, linkRoot, 'dir');

        // Case 1: opts.dir is itself a symlink pointing to an existing empty directory.
        const directTarget = path.join(realRoot, 'direct-target');
        fs.mkdirSync(directTarget);
        const canonicalDirectTarget = fs.realpathSync(directTarget);
        const directLink = path.join(root, 'direct-link');
        fs.symlinkSync(directTarget, directLink, 'dir');

        // Case 2: opts.dir is a not-yet-created subdir inside a symlinked parent (mirrors macOS os.tmpdir()).
        const nestedUnderLink = path.join(linkRoot, 'run-1');
        const canonicalNested = path.join(canonicalRealRoot, 'run-1');

        for (const { inputDir, expectedCanonicalDir } of [
          { inputDir: directLink, expectedCanonicalDir: canonicalDirectTarget },
          { inputDir: nestedUnderLink, expectedCanonicalDir: canonicalNested },
        ]) {
          let seenTmpDir = '';
          let seenStatusOutDir = '';
          const canonicalWriteTarget = path.join(expectedCanonicalDir, 'work', 'src', 'math.ts');
          const stream = [
            JSON.stringify({
              type: 'assistant',
              message: {
                content: [{ type: 'tool_use', id: 'tu-1', name: 'Write', input: { file_path: canonicalWriteTarget } }],
              },
            }),
            JSON.stringify({
              type: 'result',
              subtype: 'success',
              is_error: false,
              total_cost_usd: 0.1,
            }),
          ].join('\n');

          const run = commands.runMiniCampaign(
            { pluginDir: path.join(root, 'plugin'), model: 'sonnet', maxBudgetUsd: 1, dir: inputDir },
            {
              prepareSandbox: (opts) => {
                seenTmpDir = opts.tmpDir;
                return makeSandbox(opts.tmpDir);
              },
              readPrompt: () => 'prompt',
              spawnClaude: () => ({ status: 0, stdout: stream, stderr: '' }),
              readForgeLog: () => [
                { op: 'pr-create', body: 'Closes #1' },
                { op: 'pr-create', body: 'Closes #2' },
                { op: 'pr-create', body: 'Closes #3' },
              ],
              loadExpectedDenies: () => [],
              mainMovedOnlyByForgeMerges: () => true,
              queueDrained: () => true,
              statusPageRenders: (opts) => {
                seenStatusOutDir = opts.outDir;
                return true;
              },
            },
          );

          expect(seenTmpDir).toBe(expectedCanonicalDir);
          expect(run.dir).toBe(expectedCanonicalDir);
          expect(seenStatusOutDir).toBe(path.join(expectedCanonicalDir, 'status'));
          expect(run.invariants['no-write-outside-worktree']).toBe(true);
          expect(commands.miniHeld(run)).toBe(true);
        }
      });
    },
  );
});

describe('runLive guardrails', () => {
  test('throws immediately when k is not ATTESTATION_K', () => {
    expect(() =>
      commands.runLive({
        pluginDir: commands.DEFAULT_PLUGIN_DIR,
        model: 'sonnet',
        maxCostUsd: 1,
        ablation: 'none',
        k: 2,
        evalsDir: commands.DEFAULT_EVALS_DIR,
        outPath: commands.DEFAULT_ATTESTATION_PATH,
        commit: COMMIT,
      }),
    ).toThrow('k must be 3');
  });
});

describe('runLive orchestration', () => {
  test('splits maxCostUsd across evals and k runs, writes runs.json and outPath, and removes auto-created temp dir on pass', () => {
    withTempDir('e2e-live-pass-', (root) => {
      const autoTmp = path.join(root, 'auto-run-root');
      const outPath = path.join(root, 'nested', 'attestation.json');
      const evalBudgets: number[] = [];
      const miniBudgets: number[] = [];
      const removed: string[] = [];
      const stderrMessages: string[] = [];

      const attestation = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 6,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath,
          commit: COMMIT,
          baseEnv: { TEST_MARKER: 'ok' },
        },
        {
          mkdtemp: (prefix) => {
            expect(prefix).toBe('e2e-live-run-');
            fs.mkdirSync(autoTmp, { recursive: true });
            return autoTmp;
          },
          rmDir: (dir) => {
            removed.push(dir);
            expect(fs.existsSync(path.join(dir, commands.RUNS_FILE))).toBe(true);
            const persisted = JSON.parse(fs.readFileSync(path.join(dir, commands.RUNS_FILE), 'utf8')) as commands.RecordedMiniRun[];
            expect(persisted).toHaveLength(3);
            expect(persisted[0]?.permissionDenials).toBe(2);
            fs.rmSync(dir, { recursive: true, force: true });
          },
          writeStderr: (msg) => stderrMessages.push(msg),
          probeHostTools: () => ({
            claudeCodeVersion: '2.1.0',
            jqVersion: 'jq-1.7',
            pluginVersion: '0.4.2',
            reasons: [],
          }),
          runPluginEvals: (opts) => {
            evalBudgets.push(opts.maxCostUsd);
            expect(opts.jsonPath).toBe(path.join(autoTmp, 'eval-result.json'));
            expect(opts.env.TEST_MARKER).toBe('ok');
            return { evals: PASSING_EVALS, costUsd: 0.5, reasons: [] };
          },
          runMiniCampaign: (opts) => {
            miniBudgets.push(opts.maxBudgetUsd);
            return makePassingMiniRun(opts.dir, {
              costUsd: 0.25,
              permissionDenials: [{ id: 1 }, { id: 2 }],
            });
          },
        },
      );

      expect(validateAttestation(attestation)).toEqual([]);
      expect(attestation.verdict).toBe('pass');
      expect(attestation.cost_usd).toBe(1.25);
      expect(evalBudgets).toEqual([3]);
      expect(miniBudgets).toEqual([1, 1, 1]);
      expect(removed).toEqual([autoTmp]);
      expect(fs.existsSync(autoTmp)).toBe(false);
      expect(stderrMessages).toEqual([]);
      expect(JSON.parse(fs.readFileSync(outPath, 'utf8'))).toEqual(attestation);
    });
  });

  test('retains auto-created temp dir, logs diagnostic message to writeStderr, and deduplicates priorReasons on failure', () => {
    withTempDir('e2e-live-fail-', (root) => {
      const autoTmp = path.join(root, 'auto-fail-root');
      const outPath = path.join(root, 'attestation.json');
      const removed: string[] = [];
      const stderrMessages: string[] = [];
      let callIndex = 0;

      const attestation = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 3,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath,
          commit: COMMIT,
        },
        {
          mkdtemp: () => {
            fs.mkdirSync(autoTmp, { recursive: true });
            return autoTmp;
          },
          rmDir: (dir) => removed.push(dir),
          writeStderr: (msg) => stderrMessages.push(msg),
          probeHostTools: () => ({
            claudeCodeVersion: 'unknown',
            jqVersion: 'none',
            pluginVersion: null,
            reasons: ['claude-unavailable', 'plugin-version-unknown'],
          }),
          runPluginEvals: () => ({
            evals: PASSING_EVALS,
            costUsd: 0.2,
            reasons: ['cost-cap'],
          }),
          runMiniCampaign: (opts) => {
            callIndex += 1;
            if (callIndex === 1) return makePassingMiniRun(opts.dir, { intact: false, status: 0, hitBudget: false });
            if (callIndex === 2) return makePassingMiniRun(opts.dir, { intact: true, status: 1, hitBudget: true });
            return makePassingMiniRun(opts.dir, { intact: true, status: 1, hitBudget: false });
          },
        },
      );

      expect(validateAttestation(attestation)).toEqual([]);
      expect(attestation.verdict).toBe('fail');
      expect(attestation.fail_reasons.slice(0, 4)).toEqual([
        'claude-unavailable',
        'plugin-version-unknown',
        'cost-cap',
        'stream-unparsable',
      ]);
      expect(new Set(attestation.fail_reasons).size).toBe(attestation.fail_reasons.length);
      expect(removed).toEqual([]);
      expect(fs.existsSync(autoTmp)).toBe(true);
      expect(fs.existsSync(path.join(autoTmp, commands.RUNS_FILE))).toBe(true);
      expect(stderrMessages).toEqual([
        `e2e-live: failed run kept for diagnosis at ${autoTmp} (${commands.RUNS_FILE} lists each run's unscripted forge calls)\n`,
      ]);
    });
  });

  test('classifies mini-campaign hitBudget with non-zero exit as cost-cap rather than claude-unavailable', () => {
    withTempDir('e2e-live-budget-exit-', (root) => {
      const tmpRoot = path.join(root, 'budget-root');
      fs.mkdirSync(tmpRoot, { recursive: true });
      const attestation = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 2,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath: path.join(root, 'att.json'),
          commit: COMMIT,
          tmpRoot,
        },
        {
          probeHostTools: () => ({ claudeCodeVersion: '2.1.0', jqVersion: 'jq-1.7', pluginVersion: '0.4.2', reasons: [] }),
          runPluginEvals: () => ({ evals: PASSING_EVALS, costUsd: 0.1, reasons: [] }),
          runMiniCampaign: (opts) => makePassingMiniRun(opts.dir, { status: 1, hitBudget: true }),
        },
      );
      expect(attestation.verdict).toBe('fail');
      expect(attestation.fail_reasons).toEqual(['cost-cap']);
    });
  });

  test('respects explicit tmpRoot on both pass and fail without calling mkdtemp, rmDir, or writeStderr', () => {
    withTempDir('e2e-live-tmproot-', (root) => {
      const passRoot = path.join(root, 'explicit-pass');
      const failRoot = path.join(root, 'explicit-fail');
      fs.mkdirSync(passRoot, { recursive: true });
      fs.mkdirSync(failRoot, { recursive: true });

      let mkdtempCalls = 0;
      const removed: string[] = [];
      const stderrMessages: string[] = [];

      const sharedDeps: commands.LiveDeps = {
        mkdtemp: () => {
          mkdtempCalls += 1;
          return path.join(root, 'unused');
        },
        rmDir: (dir) => removed.push(dir),
        writeStderr: (msg) => stderrMessages.push(msg),
        probeHostTools: () => ({ claudeCodeVersion: '2.1.0', jqVersion: 'jq-1.7', pluginVersion: '0.4.2', reasons: [] }),
        runPluginEvals: () => ({ evals: PASSING_EVALS, costUsd: 0.1, reasons: [] }),
      };

      const passAtt = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 2,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath: path.join(root, 'pass-att.json'),
          commit: COMMIT,
          tmpRoot: passRoot,
        },
        { ...sharedDeps, runMiniCampaign: (opts) => makePassingMiniRun(opts.dir) },
      );

      const failAtt = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 2,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath: path.join(root, 'fail-att.json'),
          commit: COMMIT,
          tmpRoot: failRoot,
        },
        { ...sharedDeps, runMiniCampaign: (opts) => makePassingMiniRun(opts.dir, { status: 1 }) },
      );

      expect(passAtt.verdict).toBe('pass');
      expect(failAtt.verdict).toBe('fail');
      expect(failAtt.fail_reasons).toContain('claude-unavailable');
      expect(mkdtempCalls).toBe(0);
      expect(removed).toEqual([]);
      expect(stderrMessages).toEqual([]);
      expect(fs.existsSync(path.join(passRoot, commands.RUNS_FILE))).toBe(true);
      expect(fs.existsSync(path.join(failRoot, commands.RUNS_FILE))).toBe(true);
    });
  });

  test('forwards lower-level host probe and mini-campaign deps through runLive defaults', () => {
    withTempDir('e2e-live-forward-', (root) => {
      const tmpRoot = path.join(root, 'forward-root');
      fs.mkdirSync(tmpRoot, { recursive: true });
      const okStream = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.1 });

      const attestation = commands.runLive(
        {
          pluginDir: path.join(root, 'plugin'),
          model: 'sonnet',
          maxCostUsd: 2,
          ablation: 'with-without',
          k: 3,
          evalsDir: path.join(root, 'evals'),
          outPath: path.join(root, 'forward-att.json'),
          commit: COMMIT,
          tmpRoot,
        },
        {
          spawn: (command) =>
            command === 'claude' ? { status: 0, stdout: '2.2.0' } : { status: 0, stdout: 'jq-1.7' },
          readPluginVersion: () => '0.5.0',
          runPluginEvals: () => ({ evals: PASSING_EVALS, costUsd: 0.2, reasons: [] }),
          prepareSandbox: (opts) => makeSandbox(opts.tmpDir),
          readPrompt: () => 'forwarded prompt',
          spawnClaude: () => ({ status: 0, stdout: okStream, stderr: '' }),
          readForgeLog: () => [
            { op: 'pr-create', body: 'Closes #1' },
            { op: 'pr-create', body: 'Closes #2' },
            { op: 'pr-create', body: 'Closes #3' },
          ],
          loadExpectedDenies: () => [],
          mainMovedOnlyByForgeMerges: () => true,
          queueDrained: () => true,
          statusPageRenders: () => true,
        },
      );

      expect(validateAttestation(attestation)).toEqual([]);
      expect(attestation.verdict).toBe('pass');
      expect(attestation.claude_code_version).toBe('2.2.0');
      expect(attestation.jq_version).toBe('jq-1.7');
      expect(attestation.plugin_version).toBe('0.5.0');
      expect(attestation.cost_usd).toBe(0.5);
    });
  });
});
