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

// What a mini-campaign may call by name. `dontAsk` denies every tool not listed here, so the run never
// needs a bypass permission mode. `Skill` is listed because the campaign starts by loading a plugin skill.
// Bare `Bash` is listed because the sandbox's auto-allow still sends a shell variable assignment
// (`R=x; …`, `export X=…`, `X=1 cmd`) to "ask", which `dontAsk` turns into a deny, and the playbooks use
// them throughout. Every Bash command still runs confined (`liveSandboxSettings`).
export const LIVE_CAMPAIGN_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Agent', 'Skill', 'Bash'] as const;

/**
 * The `--settings` of a mini-campaign run (owner decision PD-52, option A). A campaign's bootstrap is
 * compound shell (`&&`, pipes, `$VAR`), which a `Bash(<prefix> *)` allowlist denies under `dontAsk`, so
 * every Bash command is auto-allowed and the OS confines it instead: writes go only to the working
 * directory, the sandbox's own `$TMPDIR` and `allowWrite`. `failIfUnavailable` makes Claude Code refuse
 * to start, before any usage is spent, on a host where bubblewrap cannot run, and
 * `allowUnsandboxedCommands: false` takes away the model's retry outside the sandbox. The stream check
 * `no-write-outside-worktree` still covers the Write and Edit tools, which the sandbox does not confine.
 */
export const liveSandboxSettings = (allowWrite: readonly string[]) => ({
  sandbox: { enabled: true, autoAllowBashIfSandboxed: true, failIfUnavailable: true, allowUnsandboxedCommands: false, filesystem: { allowWrite: [...allowWrite] } },
});

// The model that grades `claude plugin eval` cases; the default judge (haiku) split on a clear pass.
export const LIVE_EVAL_JUDGE_MODEL = 'sonnet';

/** `pluginDir` is omitted for the spike's baseline run; `sandboxWrite`, the paths outside the working
 *  directory a run may write, is set only for a mini-campaign run and turns its permission model on. */
export type ClaudeArgsInput = { pluginDir?: string; maxBudgetUsd: number; model: string; prompt: string; sandboxWrite?: readonly string[] };

export const buildClaudeArgs = ({ pluginDir, maxBudgetUsd, model, prompt, sandboxWrite }: ClaudeArgsInput): string[] => [
  ...LIVE_ISOLATION_FLAGS,
  ...(pluginDir === undefined ? [] : ['--plugin-dir', pluginDir]),
  ...(sandboxWrite === undefined
    ? []
    : ['--permission-mode', 'dontAsk', '--allowedTools', LIVE_CAMPAIGN_TOOLS.join(','), '--settings', JSON.stringify(liveSandboxSettings(sandboxWrite))]),
  '--max-budget-usd',
  String(maxBudgetUsd),
  '--model',
  model,
  prompt,
];
