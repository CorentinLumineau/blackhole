// The one place the live tier (ADR-053 D3, T5) names how `claude -p` is isolated from the host.
// `--bare` is not used: it reads auth only from ANTHROPIC_API_KEY or apiKeyHelper, never the
// subscription login, so it cannot spend the owner's surplus. `--no-chrome` keeps the host browser's
// MCP server out, which `--strict-mcp-config` alone does not. The spike's `--check` proves the set
// keeps the host's hooks, MCP servers and plugins out.
export const LIVE_ISOLATION_FLAGS = [
  '-p',
  '--setting-sources',
  'project,local',
  '--strict-mcp-config',
  '--no-chrome',
  '--no-session-persistence',
  '--output-format',
  'stream-json',
  '--include-hook-events',
  '--verbose',
] as const;

// What a mini-campaign may call in its sandbox. `dontAsk` denies everything not listed here, so the
// run never needs a bypass permission mode. `Skill` is listed because the campaign starts by loading a plugin skill.
export const LIVE_CAMPAIGN_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Agent', 'Skill', 'Bash(git *)', 'Bash(gh *)', 'Bash(bun *)'] as const;

// The model that grades `claude plugin eval` cases; the default judge (haiku) split on a clear pass.
export const LIVE_EVAL_JUDGE_MODEL = 'sonnet';

/** `pluginDir` is omitted for the spike's baseline run; `allowedTools` is set only for a mini-campaign run. */
export type ClaudeArgsInput = { pluginDir?: string; maxBudgetUsd: number; model: string; prompt: string; allowedTools?: readonly string[] };

export const buildClaudeArgs = ({ pluginDir, maxBudgetUsd, model, prompt, allowedTools }: ClaudeArgsInput): string[] => [
  ...LIVE_ISOLATION_FLAGS,
  ...(pluginDir === undefined ? [] : ['--plugin-dir', pluginDir]),
  ...(allowedTools === undefined ? [] : ['--permission-mode', 'dontAsk', '--allowedTools', allowedTools.join(',')]),
  '--max-budget-usd',
  String(maxBudgetUsd),
  '--model',
  model,
  prompt,
];
