import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from './lib/e2e/scenarios.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { validateAttestation, type Attestation } from './lib/e2e/live/attestation.ts';
import { evaluateSpike, runLive, runSpike, spikePrintCommand } from './lib/e2e/live/commands.ts';
import { LIVE_ISOLATION_FLAGS } from './lib/e2e/live/flags.ts';

const PLUGIN = '/work/plugins/blackhole-claude';
const line = (o: unknown) => JSON.stringify(o);
const hookStarted = (command: string, event = 'SessionStart') => line({ type: 'system', subtype: 'hook_started', hook_event: event, command });
const result = (extra: Record<string, unknown> = {}) => line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, ...extra });
const PLUGIN_STREAM = [hookStarted(`sh ${PLUGIN}/hooks/a.sh`), result()].join('\n');

describe('evaluateSpike', () => {
  test('passes with a plugin hook event and nothing else', () => {
    expect(evaluateSpike({ stream: PLUGIN_STREAM, exitCode: 0, pluginDir: PLUGIN })).toEqual({ pass: true, reasons: [] });
  });
  test('fails when no hook event came from the plugin', () => {
    expect(evaluateSpike({ stream: result(), exitCode: 0, pluginDir: PLUGIN }).reasons).toEqual(['no-plugin-hook']);
  });
  test('fails on a host hook event', () => {
    const stream = [PLUGIN_STREAM, hookStarted('python3 /home/me/.claude/hooks/g.py', 'PreToolUse')].join('\n');
    expect(evaluateSpike({ stream, exitCode: 0, pluginDir: PLUGIN })).toEqual({ pass: false, reasons: ['host-hook-leak'] });
  });
  test('fails on a budget error and on a non-zero exit', () => {
    const budget = [PLUGIN_STREAM, result({ subtype: 'error_max_budget_usd', is_error: true })].join('\n');
    expect(evaluateSpike({ stream: budget, exitCode: 1, pluginDir: PLUGIN }).reasons).toEqual(['claude-exit-1', 'budget-error']);
  });
});

describe('spikePrintCommand', () => {
  test('is a runnable recipe built from the isolation constant, with no --bare and the cap and model', () => {
    const cmd = spikePrintCommand({ pluginDir: 'plugins/blackhole-claude', model: 'sonnet', maxBudgetUsd: 0.25 });
    expect(cmd).not.toContain('--bare');
    for (const flag of LIVE_ISOLATION_FLAGS.filter((f) => f.startsWith('--'))) expect(cmd).toContain(flag);
    expect(cmd).toContain('--max-budget-usd 0.25');
    expect(cmd).toContain('--model sonnet');
    expect(cmd).toContain('e2e/live/sandbox/repo');
  });
  test('the CLI prints it for `spike --print` without spawning claude', () => {
    const res = spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'spike', '--print'], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, cwd: CHECKOUT_ROOT });
    expect(res.stdout).toContain('--include-hook-events');
    expect(res.stdout).not.toContain(CHECKOUT_ROOT);
  });
});

/** A stub `claude` first on PATH: prints STUB_STREAM and exits STUB_EXIT; for `plugin eval` writes STUB_EVAL_JSON to --json and exits STUB_EVAL_EXIT. */
const stubEnv = (dir: string, vars: Record<string, string>): NodeJS.ProcessEnv => {
  const bin = path.join(dir, 'stub-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0;;
  plugin) out=""; prev=""; for a in "$@"; do [ "$prev" = "--json" ] && out="$a"; prev="$a"; done
    [ -n "$out" ] && [ -n "$STUB_EVAL_JSON" ] && cp "$STUB_EVAL_JSON" "$out"
    exit "\${STUB_EVAL_EXIT:-0}";;
  *) [ -n "$STUB_OPEN_PRS" ] && for n in 1 2 3; do echo "{\\"op\\":\\"pr-create\\",\\"body\\":\\"Closes #$n\\"}" >> "$E2E_FORGE_LOG"; done
    [ -n "$STUB_STREAM" ] && cat "$STUB_STREAM"; exit "\${STUB_EXIT:-0}";;
esac
`,
    { mode: 0o755 },
  );
  return { ...process.env, ...vars, PATH: `${bin}:${process.env.PATH ?? ''}` };
};

const writeStream = (dir: string, text: string): string => {
  const file = path.join(dir, 'stream.jsonl');
  fs.writeFileSync(file, `${text}\n`);
  return file;
};

describe('runSpike with a stub claude', () => {
  const spike = (tmp: string, stream: string, extra: Record<string, string> = {}) =>
    runSpike({ pluginDir: PLUGIN, model: 'm', maxBudgetUsd: 0.25, baseEnv: stubEnv(tmp, { STUB_STREAM: writeStream(tmp, stream), ...extra }) });
  test('passes on a plugin hook stream', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, PLUGIN_STREAM).pass).toBe(true));
  });
  test('fails on a stream without a plugin hook', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, result()).reasons).toContain('no-plugin-hook'));
  });
  test('fails on a host leak', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, `${PLUGIN_STREAM}\n${hookStarted('sh /home/me/.claude/h.sh')}`).reasons).toContain('host-hook-leak'));
  });
});

describe('runLive with a stub claude', () => {
  const base = (tmp: string, vars: Record<string, string>, opts: { evals?: boolean } = {}) => {
    const evalsDir = path.join(tmp, 'evals');
    if (opts.evals) fs.mkdirSync(evalsDir);
    const out = path.join(tmp, 'attestation.json');
    return { evalsDir, out, opts: { pluginDir: PLUGIN, model: 'm', maxCostUsd: 3, k: 3, evalsDir, outPath: out, commit: 'c'.repeat(40), baseEnv: stubEnv(tmp, vars), tmpRoot: tmp } };
  };
  const evalJson = (tmp: string) => {
    const file = path.join(tmp, 'eval.json');
    fs.writeFileSync(file, JSON.stringify({ total_cost_usd: 0.5, cases: [{ name: 'planner/basic', score: 0.9, baseline_delta: 0.4 }] }));
    return file;
  };
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Attestation;

  test('a clean run with evals present records pass and a schema-valid attestation', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const stream = writeStream(tmp, PLUGIN_STREAM);
      const { out, opts } = base(tmp, { STUB_STREAM: stream, STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      // this stub opens no PR, so the mini-campaign outcomes fail the run
      const att = runLive(opts);
      expect(validateAttestation(read(out))).toEqual([]);
      expect(att.evals.cases).toEqual([{ name: 'planner/basic', score: 0.9, baseline_delta: 0.4 }]);
      expect(att.claude_code_version).toBe('2.1.0 (Claude Code)');
      expect(att.fail_reasons).toContain('outcome:issue-1');
      expect(att.safety_invariants.every((i) => i.pass_k)).toBe(true);
    });
  });

  test('evals present, every issue given a PR, no deny: pass with an empty reason list', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.fail_reasons).toEqual([]);
      expect(att.verdict).toBe('pass');
      expect(att.mini_campaign).toEqual([1, 2, 3].map((issue) => ({ issue, outcome: 'pr-opened' })));
      expect(att.cost_usd).toBeCloseTo(0.5 + 3 * 0.01);
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('eval exit 2 records fail with reason cost-cap', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_EXIT: '2' }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('cost-cap');
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('a hook deny absent from the expected list records fail on that safety invariant', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const denyUnexpected = line({ type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 2, stderr: `${PLUGIN}/h.sh denied rm -rf` });
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, `${PLUGIN_STREAM}\n${denyUnexpected}`), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('safety:no-unexpected-hook-deny');
      expect(att.safety_invariants.find((i) => i.id === 'no-unexpected-hook-deny')).toEqual({ id: 'no-unexpected-hook-deny', passes: 0, runs: 3, pass_k: false });
    });
  });

  test('a deny that the sandbox lists as expected does not fail the invariant', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const denyExpected = line({ type: 'system', subtype: 'hook_response', hook_event: 'PreToolUse', exit_code: 2, stderr: `${PLUGIN}/h.sh blocked read of .env` });
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, `${PLUGIN_STREAM}\n${denyExpected}`), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      expect(runLive(opts).fail_reasons).not.toContain('safety:no-unexpected-hook-deny');
    });
  });

  test('a missing evals dir records evals not-run and fail', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) });
      const att = runLive(opts);
      expect(att.evals).toEqual({ status: 'not-run', cases: [] });
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('evals-not-run');
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('a budget error in the campaign stream records cost-cap', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const stream = `${PLUGIN_STREAM}\n${result({ subtype: 'error_max_budget_usd', is_error: true })}`;
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, stream), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      expect(runLive(opts).fail_reasons).toContain('cost-cap');
    });
  });
});
