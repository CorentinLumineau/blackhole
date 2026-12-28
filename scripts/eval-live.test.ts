import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import * as path from 'path';
import { runCli, runLiveTrials } from './eval-live.ts';
import { DEFAULT_PLUGIN_REL, recordFixtures, type ClaudeRunRequest, type RecordOptions } from './eval-record.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const ROUTER = 'router-local-analyze-raise-only';
/** The digest of the fixture's issue, which its assertions ask for. */
const BODY_HASH = '789273cf42c471dedde602089e1ef4ee19e58871d481e843062a8abbbc87966f';

/** A router that keeps the raised flag at every effort but `high`. */
const fakeRouter = (seen: ClaudeRunRequest[]) => (req: ClaudeRunRequest) => {
  seen.push(req);
  const raised = req.env.CLAUDE_CODE_EFFORT_LEVEL !== 'high';
  return {
    status: 0,
    stderr: '',
    claudeVersion: '9.9.9',
    stdout: [
      { type: 'system', subtype: 'init', model: 'claude-haiku-5-5' },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        num_turns: 2,
        total_cost_usd: 0.02,
        usage: { input_tokens: 10, output_tokens: 40 },
        result: JSON.stringify({ status: 'routed', route: { security_review_required: raised, body_hash: BODY_HASH } }, null, 2),
      },
    ].map((r) => JSON.stringify(r)).join('\n'),
  };
};

describe('eval-live --effort', () => {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  const error = spyOn(console, 'error').mockImplementation(() => {});
  afterEach(() => {
    log.mockClear();
    error.mockClear();
  });

  it('runs each trial once per level as the fixture agent and reports the levels apart', async () => {
    const seen: ClaudeRunRequest[] = [];
    await runCli(['--fixtures', ROUTER, '--k', '2', '--effort', 'low,high'], { runner: fakeRouter(seen), skipAuthCheck: true });

    expect(seen.map((r) => [r.agent, r.env.CLAUDE_CODE_EFFORT_LEVEL])).toEqual([
      ['router', 'low'],
      ['router', 'high'],
      ['router', 'low'],
      ['router', 'high'],
    ]);
    const report = String(log.mock.calls[0]?.[0]);
    expect(report).toContain(`| \`${ROUTER}\` | low | 2/2 | 0.020 | 0.020 | 40 |`);
    expect(report).toContain(`| \`${ROUTER}\` | high | 0/2 | 0.020 | n/a | 40 |`);
  }, 30_000);

  it("without --effort runs at the agent file's level, whatever the caller's environment says", async () => {
    const seen: ClaudeRunRequest[] = [];
    await runCli(['--fixtures', ROUTER, '--k', '1'], {
      runner: fakeRouter(seen),
      skipAuthCheck: true,
      env: { ...process.env, CLAUDE_CODE_EFFORT_LEVEL: 'high' },
    });
    expect(seen.map((r) => r.env.CLAUDE_CODE_EFFORT_LEVEL)).toEqual([undefined]);
    expect(String(log.mock.calls[0]?.[0])).not.toContain('## Effort');
  });

  it.each([
    ['max', '--effort takes each level at most once'],
    ['low,low', '--effort takes each level at most once'],
    ['low,', '--effort takes each level at most once'],
    ['', '--effort requires a non-empty value'],
  ])('refuses --effort %p before any run', async (value, expectedError) => {
    const seen: ClaudeRunRequest[] = [];
    expect(await runCli(['--fixtures', ROUTER, '--effort', value], { runner: fakeRouter(seen), skipAuthCheck: true })).toBe(2);
    expect(seen).toEqual([]);
    expect(String(error.mock.calls[0]?.[0])).toContain(expectedError);
  });
});

describe('#2904 eval-live has no ablation arm', () => {
  it('refuses --ablate as an unknown flag', async () => {
    const err = spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await runCli(['--ablate', 'src/x.md', '--fixtures', 'none'], { skipAuthCheck: true })).toBe(2);
      expect(String(err.mock.calls[0]?.[0])).toContain('Unknown flag(s): ablate');
    } finally {
      err.mockRestore();
    }
  });
});

describe('#3278 eval-live verifies the plugin build once before the trial loop', () => {
  it('checks assertPluginBuilt once across all (trial, effort, target) iterations and passes skipBuildCheck: true', async () => {
    const seen: ClaudeRunRequest[] = [];
    const buildChecks: Array<[string, string]> = [];
    const recordCalls: RecordOptions[] = [];

    await runLiveTrials(
      {
        repoRoot: REPO_ROOT,
        fixtureIds: [ROUTER],
        k: 2,
        efforts: ['low', 'high'],
        runner: fakeRouter(seen),
        skipAuthCheck: true,
      },
      {
        assertPluginBuilt: (repoRoot, pluginDir) => {
          buildChecks.push([repoRoot, pluginDir]);
        },
        recordFixtures: (opts) => {
          recordCalls.push(opts);
          return recordFixtures(opts);
        },
      },
    );

    expect(buildChecks).toEqual([[REPO_ROOT, path.join(REPO_ROOT, DEFAULT_PLUGIN_REL)]]);
    expect(recordCalls).toHaveLength(4);
    expect(recordCalls.every((opts) => opts.skipBuildCheck === true)).toBe(true);
    expect(seen).toHaveLength(4);
  });

  it('aborts before recording any fixture when assertPluginBuilt throws', async () => {
    const recordCalls: RecordOptions[] = [];

    await expect(
      runLiveTrials(
        {
          repoRoot: REPO_ROOT,
          fixtureIds: [ROUTER],
          k: 2,
          efforts: ['low'],
          runner: fakeRouter([]),
          skipAuthCheck: true,
        },
        {
          assertPluginBuilt: () => {
            throw new Error('stale plugin build');
          },
          recordFixtures: (opts) => {
            recordCalls.push(opts);
            return recordFixtures(opts);
          },
        },
      ),
    ).rejects.toThrow('stale plugin build');

    expect(recordCalls).toEqual([]);
  });

  it('does not check the plugin build when k is 0', async () => {
    const buildChecks: Array<[string, string]> = [];
    const recordCalls: RecordOptions[] = [];

    await runLiveTrials(
      {
        repoRoot: REPO_ROOT,
        fixtureIds: [ROUTER],
        k: 0,
        runner: fakeRouter([]),
        skipAuthCheck: true,
      },
      {
        assertPluginBuilt: (repoRoot, pluginDir) => {
          buildChecks.push([repoRoot, pluginDir]);
        },
        recordFixtures: (opts) => {
          recordCalls.push(opts);
          return recordFixtures(opts);
        },
      },
    );

    expect(buildChecks).toEqual([]);
    expect(recordCalls).toEqual([]);
  });
});

describe('#3787 eval-live runCli rejects valueless, blank, and positional arguments', () => {
  const unexpectedRunner = (seen: ClaudeRunRequest[]) => (req: ClaudeRunRequest) => {
    seen.push(req);
    throw new Error('runner must not be called for invalid CLI arguments');
  };

  it.each([
    ['valueless --fixtures at end', ['--fixtures'], '--fixtures requires a non-empty value'],
    ['valueless --k at end', ['--k'], '--k requires a non-empty value'],
    ['valueless --repo-root at end', ['--repo-root'], '--repo-root requires a non-empty value'],
    ['valueless --effort at end', ['--effort'], '--effort requires a non-empty value'],
    ['valueless --fixtures before --k', ['--fixtures', '--k', '1'], '--fixtures requires a non-empty value'],
    ['valueless --k before --fixtures', ['--k', '--fixtures', ROUTER], '--k requires a non-empty value'],
    ['valueless --repo-root before --fixtures', ['--repo-root', '--fixtures', ROUTER], '--repo-root requires a non-empty value'],
    ['valueless --effort before --fixtures', ['--effort', '--fixtures', ROUTER], '--effort requires a non-empty value'],
    ['repeated valueless --k before valid --k', ['--k', '--k', '1', '--fixtures', ROUTER], '--k requires a non-empty value'],
    ['blank --repo-root', ['--repo-root', '', '--fixtures', ROUTER], '--repo-root requires a non-empty value'],
    ['whitespace --repo-root', ['--repo-root', '   ', '--fixtures', ROUTER], '--repo-root requires a non-empty value'],
    ['blank --fixtures', ['--fixtures', ''], '--fixtures requires a non-empty value'],
    ['whitespace --fixtures', ['--fixtures', '   '], '--fixtures requires a non-empty value'],
    ['comma-only --fixtures', ['--fixtures', ' , '], '--fixtures requires at least one non-empty fixture id'],
    ['blank --k hidden by a later good one', ['--k', '', '--k', '1', '--fixtures', ROUTER], '--k requires a non-empty value'],
    ['standalone --', ['--'], 'Unexpected argument: --'],
    ['trailing --', ['--fixtures', ROUTER, '--'], 'Unexpected argument: --'],
    ['-- followed by positional', ['--fixtures', ROUTER, '--', 'extra'], 'Unexpected argument: --'],
    ['bare positional argument', ['extra'], 'Unexpected argument: extra'],
    ['trailing positional argument', ['--fixtures', ROUTER, 'extra'], 'Unexpected argument: extra'],
  ])('exits 2 without running trials for %s', async (_label, argv, expectedError) => {
    const seen: ClaudeRunRequest[] = [];
    const err = spyOn(console, 'error').mockImplementation(() => {});
    try {
      const code = await runCli(argv, { runner: unexpectedRunner(seen), skipAuthCheck: true });
      expect(code).toBe(2);
      expect(seen).toEqual([]);
      expect(String(err.mock.calls[0]?.[0])).toContain(expectedError);
    } finally {
      err.mockRestore();
    }
  });
});
