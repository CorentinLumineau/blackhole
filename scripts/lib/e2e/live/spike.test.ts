import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { withTempDir } from '../../test-fixtures.ts';
import { LIVE_ISOLATION_FLAGS } from './flags.ts';
import { SPIKE_PROMPT, declaredHookEvents, evaluateSpike, runSpike, spikePrintCommand, type SpikeSide } from './spike.ts';

const line = (o: unknown) => JSON.stringify(o);
const hookResponse = (event: string, outcome = 'success') =>
  line({ type: 'system', subtype: 'hook_response', hook_id: 'h', hook_name: `${event}:x`, hook_event: event, output: '', stdout: '', stderr: '', exit_code: outcome === 'success' ? 0 : 1, outcome, uuid: 'u', session_id: 's' });
const result = (extra: Record<string, unknown> = {}) => line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, ...extra });
const BUILTIN_PLUGIN = { name: 'figma', path: 'builtin', source: 'figma@builtin' };
const init = (extra: Record<string, unknown>) => line({ type: 'system', subtype: 'init', session_id: 's', mcp_servers: [], plugins: [BUILTIN_PLUGIN], ...extra });
const side = (stream: string, ...exit: [] | [number | undefined]): SpikeSide => ({ stream, exitCode: exit.length === 0 ? 0 : exit[0] });

const CLEAN_BASELINE = result();
const PLUGIN_STREAM = `${hookResponse('SessionStart')}\n${result()}`;
const DECLARED = ['SessionStart', 'PreToolUse'];

describe('declaredHookEvents', () => {
  test('returns hook event names from hooks/hooks.json', () => {
    withTempDir('e2e-spike-hooks', (tmp) => {
      fs.mkdirSync(path.join(tmp, 'hooks'));
      fs.writeFileSync(path.join(tmp, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [], PostToolUse: [] } }));
      expect(declaredHookEvents(tmp)).toEqual(['SessionStart', 'PostToolUse']);
    });
  });

  test('returns an empty list when hooks.json omits the hooks map', () => {
    withTempDir('e2e-spike-hooks', (tmp) => {
      fs.mkdirSync(path.join(tmp, 'hooks'));
      fs.writeFileSync(path.join(tmp, 'hooks', 'hooks.json'), JSON.stringify({}));
      expect(declaredHookEvents(tmp)).toEqual([]);
    });
  });

  test('throws a descriptive error when hooks/hooks.json is missing', () => {
    withTempDir('e2e-spike-hooks', (tmp) => {
      expect(() => declaredHookEvents(tmp)).toThrow('hooks.json');
    });
  });
});

describe('evaluateSpike', () => {
  const run = (baseline: SpikeSide, plugin: SpikeSide) => evaluateSpike({ baseline, plugin, declaredEvents: DECLARED });

  test('passes when baseline is clean and plugin emits a declared successful hook', () => {
    expect(run(side(CLEAN_BASELINE), side(PLUGIN_STREAM))).toEqual({ pass: true, reasons: [] });
  });

  test('detects host hook, host plugin, and MCP leaks', () => {
    const hostHook = `${hookResponse('PreToolUse')}\n${CLEAN_BASELINE}`;
    const hostPlugin = `${init({ plugins: [BUILTIN_PLUGIN, { name: 'other', path: '/u/p', source: 'other@user' }] })}\n${CLEAN_BASELINE}`;
    const mcp = `${init({ mcp_servers: [{ name: 'browser', status: 'connected' }] })}\n${CLEAN_BASELINE}`;
    expect(run(side(hostHook), side(PLUGIN_STREAM)).reasons).toEqual(['host-leak']);
    expect(run(side(hostPlugin), side(PLUGIN_STREAM)).reasons).toEqual(['host-plugin-leak']);
    expect(run(side(mcp), side(PLUGIN_STREAM)).reasons).toEqual(['mcp-leak']);
    expect(run(side(CLEAN_BASELINE), side(`${init({ mcp_servers: [{ name: 'browser' }] })}\n${PLUGIN_STREAM}`)).reasons).toEqual(['mcp-leak']);
  });

  test('reports exit codes, unparsable baseline, budget errors, and missing plugin hooks in order', () => {
    expect(run(side('', undefined), side(result({ subtype: 'error_max_budget_usd', is_error: true }), 2)).reasons).toEqual([
      'baseline-exit-missing',
      'baseline-stream-unparsable',
      'claude-exit-2',
      'budget-error',
      'no-plugin-hook',
    ]);
    expect(run(side(CLEAN_BASELINE, 4), side(PLUGIN_STREAM, undefined)).reasons).toEqual(['baseline-exit-4', 'claude-exit-missing']);
  });

  test('fails with plugin-stream-unparsable when the plugin stream has a malformed JSON line', () => {
    const malformed = `${hookResponse('SessionStart')}\n{TRUNCATED_INIT_WITH_MCP\n${result()}`;
    expect(run(side(CLEAN_BASELINE), side(malformed))).toEqual({ pass: false, reasons: ['plugin-stream-unparsable'] });
  });

  test('fails with plugin-stream-unparsable when the plugin stream is truncated before a result event', () => {
    const truncated = hookResponse('SessionStart');
    expect(run(side(CLEAN_BASELINE), side(truncated))).toEqual({ pass: false, reasons: ['plugin-stream-unparsable'] });
  });
});

describe('spikePrintCommand', () => {
  test('renders both baseline and plugin commands using LIVE_ISOLATION_FLAGS and quotes prompt/args safely', () => {
    const cmd = spikePrintCommand({ pluginDir: 'plugins/blackhole-claude', model: 'sonnet', maxBudgetUsd: 0.25 });
    expect(cmd).not.toContain('--bare');
    for (const flag of LIVE_ISOLATION_FLAGS.filter((f) => f.startsWith('--'))) expect(cmd).toContain(flag);
    expect(cmd).toContain('PLUGIN="$PWD/plugins/blackhole-claude"');
    expect(cmd).toContain(`'${SPIKE_PROMPT}'`);
    expect(cmd).toContain('--plugin-dir "$PLUGIN"');
    expect(cmd).toContain('spike --check spike-baseline.jsonl spike-plugin.jsonl --plugin-dir "$PLUGIN"');
  });

  test('preserves absolute pluginDir without prepending $PWD/ and passes --plugin-dir to --check', () => {
    const absPlugin = path.resolve('custom-plugin');
    const cmd = spikePrintCommand({ pluginDir: absPlugin, model: 'sonnet', maxBudgetUsd: 0.25 });
    expect(cmd).toContain(`PLUGIN="${absPlugin}"`);
    expect(cmd).not.toContain(`$PWD/${absPlugin}`);
    expect(cmd).not.toContain('$PWD//');
    expect(cmd).toContain('spike --check spike-baseline.jsonl spike-plugin.jsonl --plugin-dir "$PLUGIN"');
  });

  test('the shell reads back a pluginDir with special characters unchanged', () => {
    const special = 'a b$(echo RAN)`echo RAN`$HOME"c\\d\\$e';
    for (const [pluginDir, expected] of [[`/opt/${special}`, `/opt/${special}`], [special, `${process.cwd()}/${special}`]]) {
      const cmd = spikePrintCommand({ pluginDir, model: 'sonnet', maxBudgetUsd: 0.25 });
      const assignment = cmd.split('\n').find((l) => l.startsWith('PLUGIN='))!.split('; ROOT=')[0];
      const res = spawnSync('sh', ['-c', `${assignment}; printf %s "$PLUGIN"`], { encoding: 'utf8', env: { ...process.env, PWD: process.cwd() } });
      expect(res.stderr).toBe('');
      expect(res.stdout).toBe(expected);
    }
  });

  test('shell-escapes single quotes in arguments', () => {
    const cmd = spikePrintCommand({ pluginDir: 'plugins/blackhole-claude', model: "o'model", maxBudgetUsd: 0.5 });
    expect(cmd).toContain(`--model 'o'\\''model'`);
  });
});

describe('runSpike', () => {
  const withStub = (tmp: string, baselineStream: string, pluginStream: string): { pluginDir: string; baseEnv: NodeJS.ProcessEnv } => {
    const pluginDir = path.join(tmp, 'plugin');
    fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }));
    const baselineFile = path.join(tmp, 'baseline.jsonl');
    const pluginFile = path.join(tmp, 'plugin.jsonl');
    fs.writeFileSync(baselineFile, `${baselineStream}\n`);
    fs.writeFileSync(pluginFile, `${pluginStream}\n`);
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(
      path.join(bin, 'claude'),
      `#!/bin/sh
case " $* " in
  *" --plugin-dir "*) cat "${pluginFile}" ;;
  *) cat "${baselineFile}" ;;
esac
`,
      { mode: 0o755 },
    );
    return { pluginDir, baseEnv: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` } };
  };

  test('passes on clean baseline + declared plugin hook and fails on leaks', () => {
    withTempDir('e2e-spike-run', (tmp) => {
      const ok = withStub(tmp, CLEAN_BASELINE, PLUGIN_STREAM);
      expect(runSpike({ pluginDir: ok.pluginDir, model: 'm', maxBudgetUsd: 0.25, baseEnv: ok.baseEnv })).toEqual({ pass: true, reasons: [] });
    });
    withTempDir('e2e-spike-leak', (tmp) => {
      const leaked = withStub(tmp, `${hookResponse('PreToolUse')}\n${CLEAN_BASELINE}`, result());
      expect(runSpike({ pluginDir: leaked.pluginDir, model: 'm', maxBudgetUsd: 0.25, baseEnv: leaked.baseEnv })).toEqual({
        pass: false,
        reasons: ['host-leak', 'no-plugin-hook'],
      });
    });
  });

  test('resolves a relative pluginDir before spawning claude in the temp sandbox', () => {
    withTempDir('e2e-spike-rel', (tmp) => {
      const stub = withStub(tmp, CLEAN_BASELINE, PLUGIN_STREAM);
      const argsFile = path.join(tmp, 'claude-args.txt');
      fs.writeFileSync(
        path.join(tmp, 'bin', 'claude'),
        `#!/bin/sh
prev=""
for a in "$@"; do
  if [ "$prev" = "--plugin-dir" ]; then
    printf '%s' "$a" > "${argsFile}"
    [ -f "$a/hooks/hooks.json" ] && cat "${path.join(tmp, 'plugin.jsonl')}" || exit 1
    exit 0
  fi
  prev="$a"
done
cat "${path.join(tmp, 'baseline.jsonl')}"
`,
        { mode: 0o755 },
      );
      const relPluginDir = path.relative(process.cwd(), stub.pluginDir);
      expect(path.isAbsolute(relPluginDir)).toBe(false);
      const verdict = runSpike({ pluginDir: relPluginDir, model: 'm', maxBudgetUsd: 0.25, baseEnv: stub.baseEnv });
      expect(verdict).toEqual({ pass: true, reasons: [] });
      expect(fs.readFileSync(argsFile, 'utf8')).toBe(path.resolve(relPluginDir));
    });
  });
});
