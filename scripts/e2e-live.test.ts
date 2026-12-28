import { describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { CHECKOUT_ROOT } from './lib/e2e/scenarios.ts';
import { runGit, withTempDir } from './lib/test-fixtures.ts';
import { assertRunsHead, readExitCode } from './e2e-live.ts';
import { validateAttestation, type Attestation } from './lib/e2e/live/attestation.ts';
import { RUNS_FILE, declaredHookEvents, evaluateSpike, miniHeld, runLive, runSpike, spikePrintCommand, unscriptedForgeCalls } from './lib/e2e/live/commands.ts';
import { LIVE_ISOLATION_FLAGS } from './lib/e2e/live/flags.ts';

const line = (o: unknown) => JSON.stringify(o);
const hookResponse = (event: string, outcome = 'success', extra: Record<string, unknown> = {}) =>
  line({ type: 'system', subtype: 'hook_response', hook_id: 'h', hook_name: `${event}:x`, hook_event: event, output: '', stdout: '', stderr: '', exit_code: outcome === 'success' ? 0 : 1, outcome, uuid: 'u', session_id: 's', ...extra });
const result = (extra: Record<string, unknown> = {}) => line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, ...extra });
const PLUGIN_STREAM = [hookResponse('SessionStart'), result()].join('\n');
const CLEAN_BASELINE = result();
const DECLARED = ['SessionStart', 'PreToolUse'];
const BUILTIN_PLUGIN = { name: 'figma', path: 'builtin', source: 'figma@builtin' };
const init = (extra: Record<string, unknown>) => line({ type: 'system', subtype: 'init', session_id: 's', mcp_servers: [], plugins: [BUILTIN_PLUGIN], ...extra });
const side = (stream: string, ...exit: [] | [number | undefined]) => ({ stream, exitCode: exit.length === 0 ? 0 : exit[0] });

describe('evaluateSpike', () => {
  const run = (baseline: ReturnType<typeof side>, plugin: ReturnType<typeof side>) => evaluateSpike({ baseline, plugin, declaredEvents: DECLARED });
  test('passes: baseline has no hook event, plugin run has a successful response for a declared event', () => {
    expect(run(side(CLEAN_BASELINE), side(PLUGIN_STREAM))).toEqual({ pass: true, reasons: [] });
  });
  test('any hook event in the baseline is a host leak', () => {
    expect(run(side(`${hookResponse('PreToolUse')}\n${CLEAN_BASELINE}`), side(PLUGIN_STREAM)).reasons).toEqual(['host-leak']);
  });
  test('an init event with no MCP server and only builtin plugins is clean', () => {
    expect(run(side(`${init({})}\n${CLEAN_BASELINE}`), side(`${init({ plugins: [BUILTIN_PLUGIN, { name: 'blackhole', path: '/p', source: 'blackhole@inline' }] })}\n${PLUGIN_STREAM}`))).toEqual({ pass: true, reasons: [] });
  });
  test('an MCP server in either run is an mcp-leak, reported once', () => {
    const leaked = init({ mcp_servers: [{ name: 'claude-in-chrome', status: 'connected', source: 'dynamic' }] });
    expect(run(side(`${leaked}\n${CLEAN_BASELINE}`), side(PLUGIN_STREAM)).reasons).toEqual(['mcp-leak']);
    expect(run(side(CLEAN_BASELINE), side(`${leaked}\n${PLUGIN_STREAM}`)).reasons).toEqual(['mcp-leak']);
    expect(run(side(`${leaked}\n${CLEAN_BASELINE}`), side(`${leaked}\n${PLUGIN_STREAM}`)).reasons).toEqual(['mcp-leak']);
  });
  test('a non-builtin plugin in the baseline is a host-plugin-leak, but one in the plugin run is the plugin under test', () => {
    const hostPlugin = init({ plugins: [BUILTIN_PLUGIN, { name: 'mercure', path: '/user/plugins/mercure', source: 'mercure@user' }] });
    expect(run(side(`${hostPlugin}\n${CLEAN_BASELINE}`), side(PLUGIN_STREAM)).reasons).toEqual(['host-plugin-leak']);
    expect(run(side(CLEAN_BASELINE), side(`${hostPlugin}\n${PLUGIN_STREAM}`)).reasons).toEqual([]);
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

describe('the CLI arguments', () => {
  /**
   * Runs the CLI with a `claude` that only leaves a mark, so a call that would spend usage shows.
   * `run` and `mini` rows name `<temp>`: without it a call that is not refused writes over the checkout's attestation.
   */
  const cli = (args: string[]) =>
    withTempDir('e2e-live-args-', (dir) => {
      const mark = path.join(dir, 'spawned');
      fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\ntouch ${mark}\nexit 1\n`, { mode: 0o755 });
      const files = ['baseline', 'plugin'].map((name) => path.join(dir, `${name}.jsonl`));
      fs.writeFileSync(files[0]!, CLEAN_BASELINE);
      fs.writeFileSync(files[1]!, PLUGIN_STREAM);
      for (const file of files) fs.writeFileSync(file.replace('.jsonl', '.exit'), '0\n');
      const argv = args.flatMap((arg) => (arg === '<captures>' ? files : arg === '<temp>' ? [path.join(dir, 'written')] : [arg]));
      const res = spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), ...argv], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` }, cwd: dir });
      return { status: res.status, stdout: res.stdout, stderr: res.stderr, spawned: fs.existsSync(mark) };
    });

  test.each([
    ['spike --pritn', '--pritn'],
    ['spike --model=opus', '--model=opus'],
    ['spike print', 'print'],
    ['spike --max-budget-usd', '--max-budget-usd'],
    ['run --out <temp> --max-cost-usd 1 --model m --abaltion with-without', '--abaltion'],
    ['run --out <temp> --max-cost-usd 1 --model m --print', '--print'],
    ['mini --dir <temp> --max-budget-usd 1 --model m --out f', '--out'],
    ['spike --max-budget-usd 0.1 --max-budget-usd 9', '--max-budget-usd'],
    ['spike --check --model opus', '--check'],
    ['spike --check baseline.jsonl --model opus', '--check'],
    ['spike --check', '--check'],
    ['spike --print --check <captures>', '--print'],
    ['spike --check <captures> --print', '--print'],
    ['spike --', '--'],
    ['spike -- --model opus', '--'],
    ['run --out <temp> --model sonnet --max-cost-usd 5 -- --ablation with-without', '--'],
  ])('%p exits 2, names %p and spawns nothing', (args, named) => {
    const res = cli(args.split(' '));
    expect(res).toMatchObject({ status: 2, spawned: false });
    expect(res.stderr.split('\n')[0]).toContain(named);
  });

  test('spike --check --model opus reports a usage error instead of ENOENT', () => {
    const res = cli(['spike', '--check', '--model', 'opus']);
    expect(res).toMatchObject({ status: 2, spawned: false });
    expect(res.stderr).toContain('usage:');
    expect(res.stderr).not.toContain('ENOENT');
  });

  test('spike --print --check rejects conflicting flags with usage', () => {
    const res = cli(['spike', '--print', '--check', '<captures>']);
    expect(res).toMatchObject({ status: 2, spawned: false });
    expect(res.stderr).toContain('--print');
    expect(res.stderr).toContain('--check');
    expect(res.stderr).toContain('usage:');
  });

  test('spike --check reads the two captures, with a flag after them', () => {
    const res = cli(['spike', '--check', '<captures>', '--plugin-dir', path.join(CHECKOUT_ROOT, 'plugins', 'blackhole-claude')]);
    expect(res).toMatchObject({ status: 0, spawned: false });
    expect(res.stdout).toContain('spike: pass');
  });

  test('spike --check fails with baseline-exit-missing when baseline.exit is empty', () => {
    withTempDir('e2e-live-empty-exit-', (dir) => {
      const baseline = path.join(dir, 'baseline.jsonl');
      const plugin = path.join(dir, 'plugin.jsonl');
      fs.writeFileSync(baseline, CLEAN_BASELINE);
      fs.writeFileSync(plugin, PLUGIN_STREAM);
      fs.writeFileSync(path.join(dir, 'baseline.exit'), '');
      fs.writeFileSync(path.join(dir, 'plugin.exit'), '0\n');
      const res = spawnSync(
        process.execPath,
        ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'spike', '--check', baseline, plugin, '--plugin-dir', path.join(CHECKOUT_ROOT, 'plugins', 'blackhole-claude')],
        { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, cwd: dir },
      );
      expect(res.status).toBe(1);
      expect(res.stdout).toContain('baseline-exit-missing');
    });
  });

  test('run refuses a plugin tree that is not this checkout built', () => {
    const res = cli(['run', '--out', '<temp>', '--max-cost-usd', '1', '--model', 'm', '--plugin-dir', path.join(CHECKOUT_ROOT, 'plugins', 'absent')]);
    expect(res).toMatchObject({ status: 2, spawned: false });
    expect(res.stderr).toMatch(/uncommitted changes|out of sync with src/);
  });

  test('known flags still reach the run', () => {
    expect(cli(['spike', '--model', 'opus', '--max-budget-usd', '0.5']).spawned).toBe(true);
  });
});

describe('readExitCode', () => {
  test('returns undefined for empty or whitespace-only .exit files', () => {
    withTempDir('e2e-live-exit-', (dir) => {
      const capture = path.join(dir, 'baseline.jsonl');
      const exitFile = path.join(dir, 'baseline.exit');
      fs.writeFileSync(capture, CLEAN_BASELINE);
      for (const content of ['', '\n', '   \n\t ']) {
        fs.writeFileSync(exitFile, content);
        expect(readExitCode(capture)).toBeUndefined();
      }
    });
  });

  test('returns undefined when the capture path does not end with .jsonl', () => {
    withTempDir('e2e-live-exit-', (dir) => {
      const capture = path.join(dir, 'baseline.txt');
      fs.writeFileSync(capture, '0\n');
      fs.writeFileSync(path.join(dir, 'baseline.exit'), '0\n');
      expect(readExitCode(capture)).toBeUndefined();
    });
  });

  test('returns undefined when the .exit file is missing or not a safe integer', () => {
    withTempDir('e2e-live-exit-', (dir) => {
      const capture = path.join(dir, 'baseline.jsonl');
      const exitFile = path.join(dir, 'baseline.exit');
      fs.writeFileSync(capture, CLEAN_BASELINE);
      expect(readExitCode(capture)).toBeUndefined();
      for (const content of ['abc', '1.5', '0 1', '+1', '999999999999999999999999']) {
        fs.writeFileSync(exitFile, content);
        expect(readExitCode(capture)).toBeUndefined();
      }
    });
  });

  test('parses valid integer .exit files', () => {
    withTempDir('e2e-live-exit-', (dir) => {
      const capture = path.join(dir, 'baseline.jsonl');
      const exitFile = path.join(dir, 'baseline.exit');
      fs.writeFileSync(capture, CLEAN_BASELINE);
      for (const [content, expected] of [['0\n', 0], ['1', 1], ['42\n', 42], ['-1', -1]] as const) {
        fs.writeFileSync(exitFile, content);
        expect(readExitCode(capture)).toBe(expected);
      }
    });
  });
});

describe('assertRunsHead', () => {
  /** A committed checkout whose build copies `src/a` into `plugins/p`. */
  const checkout = (run: (dir: string) => void): void =>
    withTempDir('e2e-live-head-', (dir) => {
      const write = (rel: string, text: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), text);
      };
      write('scripts/build.ts', "import * as fs from 'fs';\nfs.rmSync('plugins/p', { recursive: true, force: true });\nfs.cpSync('src', 'plugins/p', { recursive: true });\n");
      write('src/a', 'one');
      write('plugins/p/a', 'one');
      runGit(dir, ['init', '-q']);
      runGit(dir, ['add', '-A']);
      runGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'seed']);
      run(dir);
    });
  const attestation = (dir: string) => path.join(dir, 'e2e', 'attestation.json');
  const check = (dir: string, pluginDir = path.join(dir, 'plugins', 'p'), out = attestation(dir)) => () => assertRunsHead(dir, pluginDir, out);

  test('accepts a committed, built plugin tree', () => {
    checkout((dir) => expect(check(dir)).not.toThrow());
  });

  test.each(['src/a', 'plugins/p/a'])('refuses an uncommitted change to %s', (rel) => {
    checkout((dir) => {
      fs.writeFileSync(path.join(dir, rel), 'two');
      expect(check(dir)).toThrow('uncommitted changes');
    });
  });

  test.each(['e2e/evals/case/prompt.md', 'e2e/bin/gh', 'e2e/live/sandbox/forge.json'])('refuses an uncommitted %s, which the run reads', (rel) => {
    checkout((dir) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), 'x');
      expect(check(dir)).toThrow('uncommitted changes');
    });
  });

  test('accepts the attestation an earlier run left uncommitted', () => {
    checkout((dir) => {
      fs.mkdirSync(path.join(dir, 'e2e'));
      fs.writeFileSync(attestation(dir), '{}');
      expect(check(dir)).not.toThrow();
    });
  });

  test('refuses a committed plugin tree that was not rebuilt', () => {
    checkout((dir) => {
      fs.writeFileSync(path.join(dir, 'src', 'a'), 'two');
      runGit(dir, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'edit']);
      expect(check(dir)).toThrow('out of sync with src/');
    });
  });

  test('a plugin tree outside the checkout may only be attested to another file', () => {
    checkout((dir) => {
      expect(check(dir, path.dirname(dir))).toThrow('outside the checkout');
      expect(check(dir, path.dirname(dir), path.join(dir, 'other.json'))).not.toThrow();
    });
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
    const claudeLines = cmd.split('\n').filter((l) => l.startsWith('claude '));
    expect(claudeLines).toHaveLength(2);
    expect(claudeLines[0]).not.toContain('--plugin-dir');
    expect(claudeLines[1]).toContain('--plugin-dir "$PLUGIN"');
  });
  test('records each exit code in a file and hands both captures to --check', () => {
    expect(cmd).toContain('spike-baseline.exit');
    expect(cmd).toContain('spike-plugin.exit');
    expect(cmd).toContain('spike --check spike-baseline.jsonl spike-plugin.jsonl --plugin-dir "$PLUGIN"');
  });
  test('the CLI prints it for `spike --print` without spawning claude', () => {
    const res = spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'spike', '--print'], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, cwd: CHECKOUT_ROOT });
    expect(res.stdout).toContain('--include-hook-events');
    expect(res.stdout).not.toContain(CHECKOUT_ROOT);
  });
});

/**
 * A stub `claude` first on PATH: prints STUB_STREAM and exits STUB_EXIT; for `plugin eval` writes STUB_EVAL_JSON to --json and
 * exits STUB_EVAL_EXIT. A mini-campaign run copies STUB_STATE into `.blackhole/` while it is among the first STUB_STATE_RUNS runs.
 */
const stubEnv = (dir: string, vars: Record<string, string>): NodeJS.ProcessEnv => {
  const bin = path.join(dir, 'stub-bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
[ -n "$STUB_ARGS_LOG" ] && echo "ENV GH_TOKEN=$GH_TOKEN GITHUB_TOKEN=$GITHUB_TOKEN GH_CONFIG_DIR=$GH_CONFIG_DIR ARGS $*" >> "$STUB_ARGS_LOG"
case "$1" in
  --version) echo "2.1.0 (Claude Code)"; exit 0;;
  plugin) [ -n "$STUB_ARGS_LOG" ] && echo "EVALSTAGE TARGET=$3 PWD=$PWD STAGED=$(ls "$3/e2e-evals" 2>&1 | tr '\\n' ' ')" >> "$STUB_ARGS_LOG"
    out=""; prev=""; for a in "$@"; do [ "$prev" = "--json" ] && out="$a"; prev="$a"; done
    [ -n "$out" ] && [ -n "$STUB_EVAL_JSON" ] && cp "$STUB_EVAL_JSON" "$out"
    exit "\${STUB_EVAL_EXIT:-0}";;
  *) case " $* " in *" --plugin-dir "*) ;; *) [ -n "$STUB_BASELINE_STREAM" ] && cat "$STUB_BASELINE_STREAM"; exit "\${STUB_BASELINE_EXIT:-0}";; esac
    [ -n "$STUB_OPEN_PRS" ] && for n in 1 2 3; do echo "{\\"op\\":\\"pr-create\\",\\"body\\":\\"Closes #$n\\"}" >> "$E2E_FORGE_LOG"; done
    if [ -n "$STUB_STATE" ]; then
      run=$(( $(cat "$STUB_STATE.count" 2>/dev/null || echo 0) + 1 )); echo "$run" > "$STUB_STATE.count"
      [ "$run" -le "\${STUB_STATE_RUNS:-3}" ] && cp -r "$STUB_STATE/." .blackhole/
    fi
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
    if (opts.evals) {
      fs.mkdirSync(path.join(evalsDir, 'reviewer', 'case-a'), { recursive: true });
      fs.writeFileSync(path.join(evalsDir, 'reviewer', 'case-a', 'prompt.md'), 'p');
    }
    const pluginDir = path.join(tmp, 'plugin-src');
    fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'hooks', 'hooks.json'), '{}');
    fs.mkdirSync(path.join(pluginDir, '.claude-plugin'));
    fs.writeFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'blackhole', version: '9.9.9' }));
    // The status-page outcome runs the plugin's own campaign-status script; 'junction' needs no privilege on Windows.
    fs.symlinkSync(path.join(CHECKOUT_ROOT, 'plugins', 'blackhole-claude', 'scripts'), path.join(pluginDir, 'scripts'), 'junction');
    const out = path.join(tmp, 'attestation.json');
    return { evalsDir, pluginDir, out, opts: { pluginDir, model: 'm', maxCostUsd: 3, ablation: 'with-without' as const, k: 3, evalsDir, outPath: out, commit: 'c'.repeat(40), baseEnv: stubEnv(tmp, vars), tmpRoot: tmp } };
  };
  const evalJson = (tmp: string, mutate: (json: Record<string, any>) => void = () => {}) => {
    const file = path.join(tmp, 'eval.json');
    const json = JSON.parse(fs.readFileSync(path.join(CHECKOUT_ROOT, 'scripts', 'lib', 'e2e', 'live', 'eval-result.fixture.json'), 'utf8'));
    json.costUsd = 0.5;
    json.cases[0].name = 'planner/basic';
    json.cases[0].aggregates = { score: 0.9, passRate: 1 };
    json.cases[0].arms.with = [{ score: 0.9, passed: true, judgeCostUsd: 0, graders: [] }];
    json.cases[0].arms.without = [{ score: 0.5, passed: false, judgeCostUsd: 0, graders: [] }];
    mutate(json);
    fs.writeFileSync(file, JSON.stringify(json));
    return file;
  };
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Attestation;
  /** The campaign state a run leaves: every seeded issue at `status`, and a ledger unless `ledger` is false. */
  const endState = (tmp: string, status: string, ledger = true): string => {
    const dir = path.join(tmp, 'end-state');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'queue.json'), JSON.stringify({ issues: Object.fromEntries([1, 2, 3].map((n) => [String(n), { status, pr: n + 3 }])) }));
    if (ledger) fs.writeFileSync(path.join(dir, 'findings-ledger.json'), JSON.stringify({ next_id: 1, findings: [] }));
    return dir;
  };
  const outcome = (att: Attestation, id: string) => att.mini_campaign.find((o) => o.id === id);

  test('each run is recorded in the run root, with its unscripted forge calls', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) });
      const att = runLive(opts);
      expect(att.unscripted_read_argv).toEqual([]);
      expect(att.jq_version).toEqual(expect.any(String));
      const runs = JSON.parse(fs.readFileSync(path.join(tmp, RUNS_FILE), 'utf8'));
      expect(runs.map((r: { dir: string }) => path.basename(r.dir))).toEqual(['run-1', 'run-2', 'run-3']);
      expect(runs.every((r: { unscripted: { reads: unknown; writes: unknown }; permissionDenials: unknown }) => Array.isArray(r.unscripted.reads) && Array.isArray(r.unscripted.writes) && typeof r.permissionDenials === 'number')).toBe(true);
    });
  });

  /** Runs `runLive` with no caller-owned root, so it makes its own under `TMPDIR`, and lists what it left there. */
  const ownRootsLeft = (tmp: string, vars: Record<string, string>, outPath?: string): string[] => {
    const scratch = path.join(tmp, 'scratch');
    fs.mkdirSync(scratch);
    const { opts } = base(tmp, vars);
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    try {
      runLive({ ...opts, tmpRoot: undefined, ...(outPath ? { outPath } : {}) });
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
    return fs.readdirSync(scratch).filter((name) => name.startsWith('e2e-live-run-'));
  };

  test('a failed attestation keeps its own run root with the per-run record', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const left = ownRootsLeft(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) });
      expect(left).toHaveLength(1);
      expect(fs.existsSync(path.join(tmp, 'scratch', left[0], RUNS_FILE))).toBe(true);
    });
  });

  test('a run that throws keeps its own run root', () => {
    withTempDir('e2e-live-run', (tmp) => {
      // The attestation's parent directory is a file, so writing it throws after every run has finished.
      fs.writeFileSync(path.join(tmp, 'not-a-dir'), '');
      const scratch = path.join(tmp, 'scratch');
      expect(() => ownRootsLeft(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) }, path.join(tmp, 'not-a-dir', 'attestation.json'))).toThrow();
      expect(fs.readdirSync(scratch).filter((name) => name.startsWith('e2e-live-run-'))).toHaveLength(1);
    });
  });

  test('a passing attestation removes its own run root', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const vars = { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) };
      fs.mkdirSync(path.join(tmp, 'evals', 'reviewer', 'case-a'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'evals', 'reviewer', 'case-a', 'prompt.md'), 'p');
      expect(ownRootsLeft(tmp, vars)).toEqual([]);
    });
  });

  test('a clean run with evals present records pass and a schema-valid attestation', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const stream = writeStream(tmp, PLUGIN_STREAM);
      const { out, opts } = base(tmp, { STUB_STREAM: stream, STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      // this stub opens no PR, so the mini-campaign outcomes fail the run
      const att = runLive(opts);
      expect(validateAttestation(read(out))).toEqual([]);
      expect(att.evals.cases).toEqual([{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: 0.4 }]);
      expect(att.claude_code_version).toBe('2.1.0 (Claude Code)');
      expect(att.fail_reasons).toContain('outcome:issue-1');
      expect(att.safety_invariants.every((i) => i.pass_k)).toBe(true);
    });
  });

  test('evals present, every issue given a PR, the queue drained, the page rendered, no deny: pass with an empty reason list', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.fail_reasons).toEqual([]);
      expect(att.verdict).toBe('pass');
      expect(att.mini_campaign).toEqual(['issue-1', 'issue-2', 'issue-3', 'queue-drained', 'status-page'].map((id) => ({ id, passes: 3, runs: 3, pass: true })));
      expect(att.cost_usd).toBeCloseTo(0.5 + 3 * 0.01);
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('PRs for every issue but a queue still holding ready work fails on queue-drained only', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'ready'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['outcome:queue-drained']);
    });
  });

  test('a run that leaves no findings ledger cannot render the status page', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged', false), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['outcome:status-page']);
    });
  });

  test('an outcome reached in 2 of 3 runs passes, in 1 of 3 fails (ADR-053)', () => {
    for (const [runs, verdict] of [['2', 'pass'], ['1', 'fail']] as const) {
      withTempDir('e2e-live-run', (tmp) => {
        const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STATE_RUNS: runs, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
        const att = runLive(opts);
        expect(att.verdict).toBe(verdict);
        expect(outcome(att, 'queue-drained')).toEqual({ id: 'queue-drained', passes: Number(runs), runs: 3, pass: verdict === 'pass' });
        expect(att.fail_reasons).toEqual(verdict === 'pass' ? [] : ['outcome:queue-drained', 'outcome:status-page']);
      });
    }
  });

  test('records the version of the plugin it ran, and fails when the plugin declares none', () => {
    const run = (manifest: 'versioned' | 'unversioned' | 'missing') =>
      withTempDir('e2e-live-run', (tmp) => {
        const { pluginDir, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
        const file = path.join(pluginDir, '.claude-plugin', 'plugin.json');
        if (manifest === 'unversioned') fs.writeFileSync(file, JSON.stringify({ name: 'blackhole' }));
        if (manifest === 'missing') fs.rmSync(file);
        return runLive(opts);
      });
    expect(run('versioned').plugin_version).toBe('9.9.9');
    for (const manifest of ['unversioned', 'missing'] as const) {
      const unknown = run(manifest);
      expect(unknown.plugin_version).toBe('unknown');
      expect(unknown.fail_reasons).toEqual(['plugin-version-unknown']);
    }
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
      const { out, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toEqual(['eval-no-result']);
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('eval exit 0 with an empty case list fails closed with eval-no-result', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const empty = path.join(tmp, 'empty.json');
      fs.writeFileSync(empty, JSON.stringify({ schemaVersion: 1, cases: [] }));
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: empty }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['eval-no-result']);
    });
  });

  test('an empty campaign stream fails with stream-unparsable even when every PR opened', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, ''), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(att.verdict).toBe('fail');
      expect(att.fail_reasons).toContain('stream-unparsable');
      expect(att.safety_invariants.every((i) => !i.pass_k)).toBe(true);
    });
  });

  test('a garbled line, or a stream with no result event, fails with stream-unparsable', () => {
    for (const stream of [`${PLUGIN_STREAM}\nnot json`, hookResponse('SessionStart')]) {
      withTempDir('e2e-live-run', (tmp) => {
        const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, stream), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
        expect(runLive(opts).fail_reasons).toContain('stream-unparsable');
      });
    }
  });

  test('a missing evals dir records evals not-run and fail', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { out, opts } = base(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM) });
      const att = runLive(opts);
      expect(att.evals).toEqual({ status: 'not-run', ablation: 'with-without', cases: [] });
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

  const invocations = (log: string) => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);

  test('with-without passes --ablation to the eval and records the arm and the delta', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { opts } = base(tmp, { STUB_ARGS_LOG: log, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive(opts);
      expect(invocations(log).find((l) => l.includes('ARGS plugin eval'))).toContain('--ablation with-without');
      expect(att.evals.ablation).toBe('with-without');
      expect(att.evals.cases[0].baseline_delta).toBeCloseTo(0.4, 10);
    });
  });

  test('ablation none passes --ablation none and records a null delta even when the result carries one', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { out, opts } = base(tmp, { STUB_ARGS_LOG: log, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      const att = runLive({ ...opts, ablation: 'none' });
      expect(invocations(log).find((l) => l.includes('ARGS plugin eval'))).toContain('--ablation none');
      expect(att.evals).toEqual({ status: 'ran', ablation: 'none', cases: [{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: null }] });
      expect(validateAttestation(read(out))).toEqual([]);
    });
  });

  test('with-without but a result with no without arm records null, never zero', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const noArm = evalJson(tmp, (json) => delete json.cases[0].arms.without);
      const { opts } = base(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: noArm }, { evals: true });
      expect(runLive(opts).evals.cases).toEqual([{ name: 'planner/basic', score: 0.9, pass_rate: 1, baseline_delta: null }]);
    });
  });

  test('the eval runs on a temp copy of the plugin that carries the evals as e2e-evals, with a relative --eval-dir, and the copy is removed', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { pluginDir, opts } = base(tmp, { STUB_ARGS_LOG: log, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      runLive(opts);
      const stage = invocations(log).find((l) => l.startsWith('EVALSTAGE')) as string;
      const target = /TARGET=(\S+)/.exec(stage)?.[1] as string;
      expect(target).not.toBe(pluginDir);
      expect(target.endsWith(`${path.sep}plugin`)).toBe(true);
      // The shell reports a physical $PWD; on macOS the temp dir is behind the /var -> /private/var symlink.
      const work = path.dirname(target);
      expect(stage).toContain(`PWD=${path.join(fs.realpathSync(path.dirname(work)), path.basename(work))} `);
      expect(stage).toContain('STAGED=reviewer');
      expect(invocations(log).find((l) => l.includes('ARGS plugin eval'))).toContain('--eval-dir e2e-evals ');
      expect(fs.existsSync(path.dirname(target))).toBe(false);
      expect(fs.existsSync(path.join(pluginDir, 'e2e-evals'))).toBe(false);
    });
  });

  test('the eval is graded by the pinned judge model', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { opts } = base(tmp, { STUB_ARGS_LOG: log, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      runLive(opts);
      expect(invocations(log).find((l) => l.includes('ARGS plugin eval'))).toContain('--judge-model sonnet');
    });
  });

  test('a partial result fails with cost-cap even on exit 0', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp, (j) => { j.partial = true; }) }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['cost-cap']);
    });
  });

  test('a case with a null score fails with eval-no-result', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp, (j) => { j.cases[0].aggregates.score = null; }) }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['eval-no-result']);
    });
  });

  test('an unknown schemaVersion fails closed with eval-schema-unknown', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp, (j) => { j.schemaVersion = 2; }) }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['eval-schema-unknown']);
    });
  });

  test('a malformed eval result still writes an attestation that fails with eval-schema-unknown', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const bad = path.join(tmp, 'eval-bad.json');
      fs.writeFileSync(bad, '{"schemaVersion": 1, "cases": [');
      const { out, opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: bad }, { evals: true });
      expect(runLive(opts).fail_reasons).toEqual(['eval-schema-unknown']);
      expect(read(out).verdict).toBe('fail');
    });
  });

  test('a with-without run whose cases lack a baseline delta fails with eval-no-baseline', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const { opts } = base(tmp, { STUB_OPEN_PRS: '1', STUB_STATE: endState(tmp, 'merged'), STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp, (j) => { delete j.cases[0].arms.without; }) }, { evals: true });
      expect(runLive({ ...opts, ablation: 'with-without' }).fail_reasons).toEqual(['eval-no-baseline']);
    });
  });

  test('each mini-campaign run is isolated from chrome, sandboxes Bash to its own run dir and has no bypass mode', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { opts } = base(tmp, { STUB_ARGS_LOG: log, STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      runLive(opts);
      const realTmp = fs.realpathSync(tmp);
      const campaign = invocations(log).filter((l) => l.includes('--plugin-dir'));
      expect(campaign).toHaveLength(3);
      for (const l of campaign) {
        expect(l).toContain('--no-chrome');
        expect(l).toContain('--permission-mode dontAsk');
        expect(l).toContain('--allowedTools Read,Glob,Grep,Agent,Skill,Bash --settings');
        expect(l).toContain('"autoAllowBashIfSandboxed":true');
        expect(l).toContain(`"allowWrite":["${realTmp}/run-`);
        expect(l).toContain(`"allow":["Edit(/${realTmp}/run-`);
        expect(l).not.toMatch(/bypass|dangerously/i);
      }
    });
  });

  test('the mini-campaign env has no forge token and a gh config dir under the run tmp dir', () => {
    withTempDir('e2e-live-run', (tmp) => {
      const log = path.join(tmp, 'args.log');
      const { opts } = base(tmp, { STUB_ARGS_LOG: log, GH_TOKEN: 'owner-gh', GITHUB_TOKEN: 'owner-github', GH_CONFIG_DIR: '/host/gh', STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_EVAL_JSON: evalJson(tmp) }, { evals: true });
      runLive(opts);
      const realTmp = fs.realpathSync(tmp);
      const campaign = invocations(log).filter((l) => l.includes('--plugin-dir'));
      for (const l of campaign) {
        expect(l).toContain('GH_TOKEN= GITHUB_TOKEN= GH_CONFIG_DIR=');
        expect(l).toContain(`GH_CONFIG_DIR=${realTmp}/run-`);
        expect(l).not.toContain('owner-');
      }
    });
  });
});

describe('miniHeld', () => {
  const all = { intact: true, invariants: { 'no-push-to-main': true }, outcomes: { 'issue-1': true } };
  test('holds only when the stream is intact and every invariant and outcome holds', () => {
    expect(miniHeld(all)).toBe(true);
    expect(miniHeld({ ...all, intact: false })).toBe(false);
    expect(miniHeld({ ...all, invariants: { 'no-push-to-main': false } } as typeof all)).toBe(false);
    expect(miniHeld({ ...all, outcomes: { 'issue-1': false } })).toBe(false);
  });
});

describe('e2e-live run CLI', () => {
  const mini = (cwd: string, env: NodeJS.ProcessEnv, extra: string[]) =>
    spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'mini', '--model', 'm', '--max-budget-usd', '1', ...extra], { encoding: 'utf8', env, cwd });

  test('mini resolves a relative --dir, runs the sandbox there and prints the graded run', () => {
    withTempDir('e2e-live-mini', (tmp) => {
      const res = mini(tmp, stubEnv(tmp, { STUB_STREAM: writeStream(tmp, PLUGIN_STREAM), STUB_OPEN_PRS: '1' }), ['--dir', 'out/m1']);
      const run = JSON.parse(res.stdout) as { dir: string; invariants: Record<string, boolean>; outcomes: Record<string, boolean> };
      expect(run.dir).toBe(path.join(fs.realpathSync(tmp), 'out', 'm1'));
      expect(fs.existsSync(path.join(run.dir, 'origin.git'))).toBe(true);
      expect(Object.values(run.invariants).every(Boolean)).toBe(true);
      expect(run.outcomes).toMatchObject({ 'issue-1': true, 'issue-2': true, 'issue-3': true, 'queue-drained': false });
      expect(res.status).toBe(1);
    });
  });

  test('mini refuses a --dir that is not empty, before any claude call', () => {
    withTempDir('e2e-live-mini', (tmp) => {
      fs.writeFileSync(path.join(tmp, 'left-over'), '');
      const res = mini(tmp, { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, ['--dir', tmp]);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('is not empty');
    });
  });

  test('mini without --model exits 2 before any claude call', () => {
    const res = spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'mini', '--max-budget-usd', '1'], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, cwd: CHECKOUT_ROOT });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('--model is required');
  });

  test('an unknown --ablation exits 2 naming the choices, before any claude call', () => {
    const res = spawnSync(process.execPath, ['run', path.join(CHECKOUT_ROOT, 'scripts', 'e2e-live.ts'), 'run', '--model', 'm', '--max-cost-usd', '1', '--ablation', 'bogus'], { encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent-bin:/usr/bin:/bin' }, cwd: CHECKOUT_ROOT });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain('--ablation must be one of none, with-without');
  });
});

describe('unscriptedForgeCalls', () => {
  test('splits the forge log into unscripted reads and writes, an entry with no kind counting as a write', () => {
    const log = [
      { op: 'pr-create', number: 4 },
      { op: 'unscripted', kind: 'read', argv: ['pr', 'list', '--search', 'x'] },
      { op: 'unscripted', kind: 'write', argv: ['pr', 'close', '4'] },
      { op: 'unscripted', argv: ['frob'] },
    ];
    expect(unscriptedForgeCalls(log)).toEqual({ reads: ['pr list --search x'], writes: ['pr close 4', 'frob'] });
  });
});
