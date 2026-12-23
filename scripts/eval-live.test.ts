import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { runCli } from './eval-live.ts';
import type { ClaudeRunRequest } from './eval-record.ts';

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

  it.each([['max'], ['low,low'], ['low,'], ['']])('refuses --effort %p before any run', async (value) => {
    const seen: ClaudeRunRequest[] = [];
    expect(await runCli(['--fixtures', ROUTER, '--effort', value], { runner: fakeRouter(seen), skipAuthCheck: true })).toBe(2);
    expect(seen).toEqual([]);
    expect(String(error.mock.calls[0]?.[0])).toContain('--effort takes each level at most once');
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
