// The one place the live tier (ADR-053 D3, T5) names how `claude -p` is isolated from the host.
// `--bare` is not used: it reads auth only from ANTHROPIC_API_KEY or apiKeyHelper, never the
// subscription login, so it cannot spend the owner's surplus. Whether this set keeps the host's
// hooks, CLAUDE.md, auto-memory and user plugins out is unproven until the owner's spike passes.
export const LIVE_ISOLATION_FLAGS = [
  '-p',
  '--setting-sources',
  'project,local',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--output-format',
  'stream-json',
  '--include-hook-events',
  '--verbose',
] as const;

/** `pluginDir` is omitted for the spike's baseline run. */
export type ClaudeArgsInput = { pluginDir?: string; maxBudgetUsd: number; model: string; prompt: string };

export const buildClaudeArgs = ({ pluginDir, maxBudgetUsd, model, prompt }: ClaudeArgsInput): string[] => [
  ...LIVE_ISOLATION_FLAGS,
  ...(pluginDir === undefined ? [] : ['--plugin-dir', pluginDir]),
  '--max-budget-usd',
  String(maxBudgetUsd),
  '--model',
  model,
  prompt,
];
