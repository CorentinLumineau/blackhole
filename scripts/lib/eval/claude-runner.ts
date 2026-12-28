import { spawnSync } from 'node:child_process';
import * as path from 'path';
import { BLANK_ATTRIBUTION } from '../attribution.ts';
import { assertConfines, assertStayedConfined, confinedSettings } from './confinement.ts';
import { classifyInfraFailure } from './fixture-spec.ts';
import { gateHookSettings, type RunPermission } from './gate-permission.ts';
import { sandboxIsolationEnv, stripSandboxHostEnv, type EvalSandboxHandle } from './sandbox.ts';
import { EvalInfraError } from './types.ts';

export interface ClaudeRunRequest {
  cwd: string;
  /** What the sandbox keeps outside its repository: the remote and the fake forge. */
  stateDir: string;
  /** The programs the sandbox adds to PATH. */
  toolsDir: string;
  prompt: string;
  model: string;
  maxTurns: number;
  pluginDir: string;
  env: NodeJS.ProcessEnv;
  /** The plugin agent the session runs as. */
  agent: string;
  /** What the run may start through `bun run`; nothing when absent or empty. */
  bunRun?: readonly RunPermission[];
}

export const EFFORT_LEVELS = ['low', 'medium', 'high'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/**
 * The variable, not `--effort`: an agent file's own `effort` overrides the flag, so every level would run at the file's.
 * Without a level it is cleared, or the caller's own would override the file.
 */
export const effortEnv = (effort: EffortLevel | undefined): NodeJS.ProcessEnv => ({
  CLAUDE_CODE_EFFORT_LEVEL: effort,
});

export interface ClaudeRunResponse {
  status: number;
  stdout: string;
  stderr: string;
  claudeVersion?: string | null;
}

export type ClaudeRunner = (req: ClaudeRunRequest) => Promise<ClaudeRunResponse> | ClaudeRunResponse;

/** Tools a recorded worker may use unprompted: `-p` has no one to approve a prompt and user settings
 *  (the usual allowlist) are not loaded. Each rule names only what an implementer needs inside the sandbox
 *  repo; `confinedSettings` limits what an allowed command can reach. File reads and edits take no rule:
 *  `acceptEdits` covers edits in the working directory only. */
export const RECORD_ALLOWED_TOOLS = [
  'Bash(git status*)',
  'Bash(git log*)',
  'Bash(git diff*)',
  'Bash(git branch*)',
  'Bash(git checkout *)',
  'Bash(git switch *)',
  'Bash(git add *)',
  'Bash(git commit *)',
  'Bash(git push origin *)',
  'Bash(git push -u origin *)',
  'Bash(git push --set-upstream origin *)',
  'Bash(git remote -v)',
  'Bash(git rev-parse*)',
  'Bash(git show*)',
  'Bash(git ls-files*)',
  'Bash(gh issue view *)',
  'Bash(gh pr create *)',
  'Bash(gh pr view*)',
  'Bash(gh pr list*)',
  'Bash(gh api *)',
  'Bash(bun test*)',
];

const NO_BUN_RUN = 'Bash(bun run *)';

/** Escape hatches the allowlist's wildcards could otherwise match: a repo outside the sandbox, git config,
 *  and arbitrary code through bun. */
export const RECORD_DISALLOWED_TOOLS = [
  'Bash(git -C *)',
  'Bash(git config *)',
  'Bash(bun -e*)',
  'Bash(bun x *)',
  NO_BUN_RUN,
  'Bash(git push * --repo*)',
  'Bash(git push * --receive-pack*)',
  'Bash(git push * --exec*)',
  'Bash(git * --output*)',
  'Bash(git * --no-index*)',
  'Bash(bun test /*)',
  'Bash(bun test *--preload*)',
  'Bash(bun test *..*)',
];

function buildSettingsJson(req: ClaudeRunRequest): string {
  const hookSettings = req.bunRun?.length
    ? gateHookSettings({ sandbox: req.cwd, pluginDir: req.pluginDir }, req.bunRun)
    : {};
  return JSON.stringify({ ...BLANK_ATTRIBUTION, ...confinedSettings(req), ...hookSettings });
}

function buildDisallowedTools(req: ClaudeRunRequest): string {
  const allowBunRunHook = Boolean(req.bunRun?.length);
  return RECORD_DISALLOWED_TOOLS.filter((rule) => !allowBunRunHook || rule !== NO_BUN_RUN).join(',');
}

/**
 * Argv for a hermetic recording run: the plugin under test is the only plugin, no MCP server and
 * no user/local settings load. Credentials still resolve (`--bare` would skip them).
 */
export function buildClaudeArgs(req: ClaudeRunRequest): string[] {
  return [
    '-p',
    req.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    req.model,
    '--max-turns',
    String(req.maxTurns),
    '--plugin-dir',
    req.pluginDir,
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--setting-sources',
    'project',
    '--settings',
    buildSettingsJson(req),
    '--allowedTools',
    // The agent's own references: an agent that cannot read them refuses its task, as a campaign's never has to.
    [...RECORD_ALLOWED_TOOLS, `Read(/${path.resolve(req.pluginDir)}/**)`].join(','),
    '--disallowedTools',
    // A deny rule wins over the hook's allow. Without it a `bun run` the hook does not allow is still refused: no allow
    // rule names one, and `-p` has no one to ask.
    buildDisallowedTools(req),
    '--permission-mode',
    'acceptEdits',
    '--agent',
    `blackhole:${req.agent}`,
  ];
}

function probeClaudeVersion(): string | null {
  const ver = spawnSync('claude', ['--version'], { encoding: 'utf-8', timeout: 5_000 });
  return ver.status === 0 ? (ver.stdout ?? '').trim() : null;
}

export function defaultClaudeRunner(req: ClaudeRunRequest): ClaudeRunResponse {
  const claudeVersion = probeClaudeVersion();
  assertConfines(claudeVersion);
  const res = spawnSync('claude', buildClaudeArgs(req), {
    cwd: req.cwd,
    env: req.env,
    encoding: 'utf-8',
    timeout: 600_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) {
    const msg = res.error.message || 'failed to spawn claude CLI';
    const kind = classifyInfraFailure(msg) ?? 'cli';
    throw new EvalInfraError(kind, msg);
  }
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  assertStayedConfined(`${stdout}\n${stderr}`);
  return { status: res.status ?? 1, stdout, stderr, claudeVersion };
}

/** Env for a recorded run: the caller's keys (auth, HOME, config dir) apply, but the sandbox keeps the
 *  keys that confine it and strips host forge tokens and git repo overrides. A host PATH must never push
 *  the gh shim out of first place, and host GH_TOKEN/GIT_DIR/git config must never escape the throwaway checkout. */
export function sandboxRunEnv(
  sb: Pick<EvalSandboxHandle, 'env' | 'stateDir'>,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return stripSandboxHostEnv({
    ...sb.env,
    ...env,
    PATH: sb.env.PATH,
    E2E_FORGE_STATE: sb.env.E2E_FORGE_STATE,
    E2E_FORGE_LOG: sb.env.E2E_FORGE_LOG,
    E2E_FORGE_SANDBOX: sb.env.E2E_FORGE_SANDBOX,
    TMPDIR: sb.env.TMPDIR,
    CLAUDE_CODE_TMPDIR: sb.env.CLAUDE_CODE_TMPDIR,
    ...sandboxIsolationEnv(sb.stateDir),
  });
}
