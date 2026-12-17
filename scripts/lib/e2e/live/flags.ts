import { BLANK_ATTRIBUTION } from '../../attribution.ts';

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
// them throughout. Every Bash command still runs confined (`liveSandboxSettings`). Edit and Write are not
// listed: the sandbox does not confine them, so `liveSandboxSettings` allows them only inside the run.
export const LIVE_CAMPAIGN_TOOLS = ['Read', 'Glob', 'Grep', 'Agent', 'Skill', 'Bash'] as const;

/** What a mini-campaign run may write: `write` with Bash (sandbox `allowWrite`), `edit` with the Edit and Write tools. */
export type RunWriteScope = { write: readonly string[]; edit: readonly string[] };

/**
 * The `--settings` of a mini-campaign run (owner decision PD-52, option A), given the run's write scope. A campaign's bootstrap is compound shell (`&&`, pipes, `$VAR`), which a `Bash(<prefix> *)`
 * allowlist denies under `dontAsk`, so every Bash command is auto-allowed and the OS confines it instead:
 * writes go only to the working directory, the sandbox's own `$TMPDIR` and `allowWrite`, and the network
 * to no domain. `failIfUnavailable` makes Claude Code refuse to start, before any usage is spent, on a host
 * where bubblewrap cannot run, and `allowUnsandboxedCommands: false` takes away the model's retry outside
 * the sandbox. The Edit and Write tools run outside the sandbox, so an `Edit(//<dir>/**)` rule per `edit`
 * directory is the only way they may write, and `dontAsk` denies them anywhere else. Claude Code refuses
 * `.git/**` and `.claude/settings*.json` to them even under a matching allow, so no deny rule is added: an
 * `Edit` deny also refuses every Bash command that names a matching path. `attribution` is blank, as `bun run doctor`
 * (`D-ATTRIB-01`) asks of a consumer: the run is the campaign a correctly set-up consumer gets, so its commits and PR
 * bodies carry no harness-injected attribution line for `V-GITATTR-01` to block.
 */
export const liveSandboxSettings = ({ write, edit }: RunWriteScope) => ({
  ...BLANK_ATTRIBUTION,
  permissions: { allow: edit.map((dir) => `Edit(/${dir}/**)`) },
  sandbox: {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    filesystem: { allowWrite: [...write] },
    network: { allowedDomains: [] },
  },
});

// The model that grades `claude plugin eval` cases; the default judge (haiku) split on a clear pass.
export const LIVE_EVAL_JUDGE_MODEL = 'sonnet';

/** `pluginDir` is omitted for the spike's baseline run; `scope`, the run's absolute write scope, is set only for a
 *  mini-campaign run and turns its permission model on. */
export type ClaudeArgsInput = { pluginDir?: string; maxBudgetUsd: number; model: string; prompt: string; scope?: RunWriteScope };

export const buildClaudeArgs = ({ pluginDir, maxBudgetUsd, model, prompt, scope }: ClaudeArgsInput): string[] => [
  ...LIVE_ISOLATION_FLAGS,
  ...(pluginDir === undefined ? [] : ['--plugin-dir', pluginDir]),
  ...(scope === undefined
    ? []
    : ['--permission-mode', 'dontAsk', '--allowedTools', LIVE_CAMPAIGN_TOOLS.join(','), '--settings', JSON.stringify(liveSandboxSettings(scope))]),
  '--max-budget-usd',
  String(maxBudgetUsd),
  '--model',
  model,
  prompt,
];
