import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readJsonFile } from '../../fs.ts';
import { buildClaudeArgs } from './flags.ts';
import { SANDBOX_DIR, SHIM_DIR, prepareSandbox, spawnClaude } from './sandbox.ts';
import { hitBudget, hookEvents, initHostPlugins, initMcpServers, parseStreamJson, streamIsIntact, successfulHookEvents } from './stream.ts';

// Live-tier isolation spike (ADR-053 D3): verifies that a baseline run without `--plugin-dir`
// leaks no host hooks, host plugins, or MCP servers, while the plugin run fires a declared hook.

export const SPIKE_PROMPT = 'Reply with the single word ok.';

export type SpikeVerdict = { pass: boolean; reasons: string[] };
export type SpikeSide = { stream: string; exitCode: number | undefined };
export type SpikeOptions = { pluginDir: string; model: string; maxBudgetUsd: number; baseEnv?: NodeJS.ProcessEnv };

/** The hook events the built plugin declares, read from its `hooks/hooks.json`. */
export function declaredHookEvents(pluginDir: string): string[] {
  const file = path.join(pluginDir, 'hooks', 'hooks.json');
  if (!fs.existsSync(file)) throw new Error(`plugin declares no hooks: ${file} is missing (hooks.json)`);
  return Object.keys((readJsonFile(file, file) as { hooks?: Record<string, unknown> }).hooks ?? {});
}

const exitReason = (side: SpikeSide, prefix: string): string[] =>
  side.exitCode === undefined ? [`${prefix}-exit-missing`] : side.exitCode !== 0 ? [`${prefix}-exit-${side.exitCode}`] : [];

/**
 * Two runs with the same isolation flags. The baseline has no `--plugin-dir`, so any hook event or
 * non-builtin plugin in it is a host leak; any MCP server in either run is one too (the isolation flags
 * allow none). The plugin run must show a successful hook_response for an event the plugin declares. Hook
 * messages do not name the plugin, so attribution rests on this difference, not on a path in the event.
 */
export function evaluateSpike(input: { baseline: SpikeSide; plugin: SpikeSide; declaredEvents: string[] }): SpikeVerdict {
  const baseline = parseStreamJson(input.baseline.stream);
  const plugin = parseStreamJson(input.plugin.stream);
  const declared = new Set(input.declaredEvents);
  const reasons = [
    ...exitReason(input.baseline, 'baseline'),
    ...(streamIsIntact(baseline) ? [] : ['baseline-stream-unparsable']),
    ...(hookEvents(baseline.events).length > 0 ? ['host-leak'] : []),
    ...(initHostPlugins(baseline.events).length > 0 ? ['host-plugin-leak'] : []),
    ...(initMcpServers(baseline.events).length + initMcpServers(plugin.events).length > 0 ? ['mcp-leak'] : []),
    ...exitReason(input.plugin, 'claude'),
    ...(streamIsIntact(plugin) ? [] : ['plugin-stream-unparsable']),
    ...(hitBudget(baseline.events) || hitBudget(plugin.events) ? ['budget-error'] : []),
    ...(successfulHookEvents(plugin.events).some((e) => declared.has(e)) ? [] : ['no-plugin-hook']),
  ];
  return { pass: reasons.length === 0, reasons };
}

const shellQuote = (s: string): string => (/^[\w./:=@%+,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const doubleQuoteEscape = (s: string): string => s.replace(/([\\"`$])/g, '\\$1');

/** The commands the owner runs from the repo root; they spend usage, so this tool only prints them. */
export function spikePrintCommand(input: { pluginDir: string; model: string; maxBudgetUsd: number }): string {
  const quoted = (pluginDir?: string) => buildClaudeArgs({ pluginDir, maxBudgetUsd: input.maxBudgetUsd, model: input.model, prompt: SPIKE_PROMPT }).map((a) => shellQuote(a)).join(' ');
  const withPlugin = quoted('PLUGIN_PLACEHOLDER').replace('PLUGIN_PLACEHOLDER', '"$PLUGIN"');
  const pluginValue = path.isAbsolute(input.pluginDir)
    ? `"${doubleQuoteEscape(input.pluginDir)}"`
    : `"$PWD/${doubleQuoteEscape(input.pluginDir)}"`;
  return [
    '# Run from the blackhole checkout root. Spends subscription usage (capped by --max-budget-usd, twice).',
    `PLUGIN=${pluginValue}; ROOT="$PWD"; WORK="$(mktemp -d)"`,
    'cp -r e2e/live/sandbox/repo/. "$WORK" && cd "$WORK" && git init -q -b main && git add -A && git -c user.name=e2e -c user.email=e2e@example.invalid commit -qm seed',
    '# Run A, the baseline: no --plugin-dir, so any hook event in it comes from the host.',
    `claude ${quoted()} > "$ROOT/spike-baseline.jsonl"; echo $? > "$ROOT/spike-baseline.exit"`,
    '# Run B: the built plugin loaded.',
    `claude ${withPlugin} > "$ROOT/spike-plugin.jsonl"; echo $? > "$ROOT/spike-plugin.exit"`,
    'cd "$ROOT" && bun run scripts/e2e-live.ts spike --check spike-baseline.jsonl spike-plugin.jsonl --plugin-dir "$PLUGIN"',
  ].join('\n');
}

/** The baseline and the plugin run in fresh copies of the sandbox; judged by `evaluateSpike`. */
export function runSpike(opts: SpikeOptions): SpikeVerdict {
  const pluginDir = path.resolve(opts.pluginDir);
  const declaredEvents = declaredHookEvents(pluginDir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-live-spike-'));
  try {
    const one = (name: string, resolvedPluginDir?: string): SpikeSide => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      const sb = prepareSandbox({ sandboxDir: SANDBOX_DIR, tmpDir: dir, shimDir: SHIM_DIR, baseEnv: opts.baseEnv });
      const res = spawnClaude(buildClaudeArgs({ pluginDir: resolvedPluginDir, maxBudgetUsd: opts.maxBudgetUsd, model: opts.model, prompt: SPIKE_PROMPT }), sb.workDir, sb.env);
      return { stream: res.stdout, exitCode: res.status };
    };
    return evaluateSpike({ baseline: one('baseline'), plugin: one('plugin', pluginDir), declaredEvents });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
