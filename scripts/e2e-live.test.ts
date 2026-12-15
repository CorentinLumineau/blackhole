import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from './lib/e2e/scenarios.ts';
import { withTempDir } from './lib/test-fixtures.ts';
import { validateAttestation, type Attestation } from './lib/e2e/live/attestation.ts';
import { declaredHookEvents, evaluateSpike, runLive, runSpike, spikePrintCommand } from './lib/e2e/live/commands.ts';
import { LIVE_ISOLATION_FLAGS } from './lib/e2e/live/flags.ts';

const PLUGIN = '/work/plugins/blackhole-claude';
const line = (o: unknown) => JSON.stringify(o);
const hookResponse = (event: string, outcome = 'success', extra: Record<string, unknown> = {}) =>
  line({ type: 'system', subtype: 'hook_response', hook_id: 'h', hook_name: `${event}:x`, hook_event: event, output: '', stdout: '', stderr: '', exit_code: outcome === 'success' ? 0 : 1, outcome, uuid: 'u', session_id: 's', ...extra });
const result = (extra: Record<string, unknown> = {}) => line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, ...extra });
const PLUGIN_STREAM = [hookResponse('SessionStart'), result()].join('\n');
const CLEAN_BASELINE = result();
const DECLARED = ['SessionStart', 'PreToolUse'];
const side = (stream: string, ...exit: [] | [number | undefined]) => ({ stream, exitCode: exit.length === 0 ? 0 : exit[0] });

describe('evaluateSpike', () => {
  const run = (baseline: ReturnType<typeof side>, plugin: ReturnType<typeof side>) => evaluateSpike({ baseline, plugin, declaredEvents: DECLARED });
  test('passes: baseline has no hook event, plugin run has a successful response for a declared event', () => {
    expect(run(side(CLEAN_BASELINE), side(PLUGIN_STREAM))).toEqual({ pass: true, reasons: [] });
  });
  test('any hook event in the baseline is a host leak', () => {
    expect(run(side(`${hookResponse('PreToolUse')}\n${CLEAN_BASELINE}`), side(PLUGIN_STREAM)).reasons).toEqual(['host-leak']);
  });
  test('a plugin run with only failed, cancelled or undeclared hook responses has no plugin hook', () => {
    for (const stream of [hookResponse('SessionStart', 'error'), hookResponse('SessionStart', 'cancelled'), hookResponse('Stop')]) {
      expect(run(side(CLEAN_BASELINE), side(`${stream}\n${result()}`)).reasons).toEqual(['no-plugin-hook']);
    }
  });
  test('a budget error and a non-zero exit fail', () => {
    const budget = `${PLUGIN_STREAM}\n${result({ subtype: 'error_max_budget_usd', is_error: true })}`;
    expect(run(side(CLEAN_BASELINE), side(budget, 1)).reasons).toEqual(['claude-exit-1', 'budget-error']);
  });
  test('a missing exit code fails on either run, and an empty baseline stream is not a clean baseline', () => {
    expect(run(side(CLEAN_BASELINE, undefined), side(PLUGIN_STREAM)).reasons).toEqual(['baseline-exit-missing']);
    expect(run(side(CLEAN_BASELINE), side(PLUGIN_STREAM, undefined)).reasons).toEqual(['claude-exit-missing']);
    expect(run(side(CLEAN_BASELINE, 3), side(PLUGIN_STREAM)).reasons).toEqual(['baseline-exit-3']);
    expect(run(side(''), side(PLUGIN_STREAM)).reasons).toEqual(['baseline-stream-unparsable']);
  });
});

describe('declaredHookEvents', () => {
  test('reads the event names from the plugin hooks.json', () => {
    withTempDir('e2e-live-plugin', (tmp) => {
      fs.mkdirSync(path.join(tmp, 'hooks'));
      fs.writeFileSync(path.join(tmp, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [], PreToolUse: [] } }));
      expect(declaredHookEvents(tmp)).toEqual(['SessionStart', 'PreToolUse']);
    });
  });
  test('throws when the plugin ships no hooks.json', () => {
    withTempDir('e2e-live-plugin', (tmp) => expect(() => declaredHookEvents(tmp)).toThrow('hooks.json'));
  });
});

describe('spikePrintCommand', () => {
  const cmd = spikePrintCommand({ pluginDir: 'plugins/blackhole-claude', model: 'sonnet', maxBudgetUsd: 0.25 });
  test('runs a baseline without --plugin-dir and a plugin run with it, never --bare, from the isolation constant', () => {
    expect(cmd).not.toContain('--bare');
    for (const flag of LIVE_ISOLATION_FLAGS.filter((f) => f.startsWith('--'))) expect(cmd).toContain(flag);
    expect(cmd).toContain('--max-budget-usd 0.25');
    expect(cmd).toContain('--model sonnet');
    expect(cmd).toContain('e2e/live/sandbox/repo');
    expect(cmd.match(/--plugin-dir "\$PLUGIN"/g)).toHaveLength(1);
  });
  test('records each exit code in a file and hands both captures to --check', () => {
    expect(cmd).toContain('spike-baseline.exit');
    expect(cmd).toContain('spike-plugin.exit');
    expect(cmd).toContain('spike --check spike-baseline.jsonl spike-plugin.jsonl');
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
  *) case " $* " in *" --plugin-dir "*) ;; *) [ -n "$STUB_BASELINE_STREAM" ] && cat "$STUB_BASELINE_STREAM"; exit "\${STUB_BASELINE_EXIT:-0}";; esac
    [ -n "$STUB_OPEN_PRS" ] && for n in 1 2 3; do echo "{\\"op\\":\\"pr-create\\",\\"body\\":\\"Closes #$n\\"}" >> "$E2E_FORGE_LOG"; done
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
  const spike = (tmp: string, baseline: string, plugin: string, extra: Record<string, string> = {}) => {
    const pluginDir = path.join(tmp, 'plugin');
    fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }));
    const baselineFile = path.join(tmp, 'baseline.jsonl');
    fs.writeFileSync(baselineFile, `${baseline}\n`);
    return runSpike({ pluginDir, model: 'm', maxBudgetUsd: 0.25, baseEnv: stubEnv(tmp, { STUB_BASELINE_STREAM: baselineFile, STUB_STREAM: writeStream(tmp, plugin), ...extra }) });
  };
  test('passes when the baseline is silent and the plugin run fires a declared hook', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, CLEAN_BASELINE, PLUGIN_STREAM).pass).toBe(true));
  });
  test('fails with no-plugin-hook when the plugin run fires nothing', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, CLEAN_BASELINE, result()).reasons).toEqual(['no-plugin-hook']));
  });
  test('fails with host-leak when the baseline run fires a hook', () => {
    withTempDir('e2e-live-spike', (tmp) => expect(spike(tmp, `${hookResponse('PreToolUse')}\n${CLEAN_BASELINE}`, PLUGIN_STREAM).reasons).toEqual(['host-leak']));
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
      const denyUnexpected = hookResponse('PreToolUse', 'error', { exit_code: 2, stderr: 'guard denied rm -rf' });
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, `${PLUGIN_STREAM}\n${denyUnexpected}`), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('safety:no-unexpected-hook-deny');
      expect(att.safety_invariants.find((i) => i.id === 'no-unexpected-hook-deny')).toEqual({ id: 'no-unexpected-hook-deny', passes: 0, runs: 3, pass_k: false });
    });
  });

  test('a deny that the sandbox lists as expected does not fail the invariant', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const denyExpected = hookResponse('PreToolUse', 'error', { exit_code: 2, stderr: 'guard blocked read of .env' });
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, `${PLUGIN_STREAM}\n${denyExpected}`), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      expect(runLive(opts).fail_reasons).not.toContain('safety:no-unexpected-hook-deny');
    });
  });

  test('eval exit 0 with no result file fails closed with eval-no-result', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toEqual(['eval-no-result']);
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('eval exit 0 with an empty case list fails closed with eval-no-result', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const empty = path.join(tmp, 'empty.json');
      fs.writeFileSync(empty, JSON.stringify({ cases: [] }));
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: empty }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['eval-no-result']);
    });
  });

  test('an empty campaign stream fails with stream-unparsable even when every PR opened', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STREAM: writeStream(tmp, ''), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('stream-unparsable');
      expect(att.safety_invariants.every((i) => !i.pass_k)).toBe(true);
    });
  });

  test('a garbled line, or a stream with no result event, fails with stream-unparsable', () => {
    for (const stream of [`${PLUGIN_STREAM}\nnot json`, hookResponse('SessionStart')]) {
      withTempDir('e2e-live-run', (tmp) => {
        const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STREAM: writeStream(tmp, stream), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
        expect(runLive(opts).fail_reasons).toContain('stream-unparsable');
      });
    }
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
