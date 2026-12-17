/**
 * Spawn hardening for `git` commands that talk to a remote (`fetch`, `push`, `ls-remote`, ...). An
 * unattended campaign turn must neither hang on a stalled socket nor block on an interactive
 * credential prompt, so every such spawn gets a wall-clock ceiling and `GIT_TERMINAL_PROMPT=0`.
 */

/** Wall-clock ceiling for one remote git spawn. */
export const GIT_NETWORK_TIMEOUT_MS = 120_000;

/** Subcommands that open a connection to a remote. */
const NETWORK_SUBCOMMANDS: ReadonlySet<string> = new Set(['fetch', 'push', 'ls-remote', 'pull', 'clone']);

/** Top-level git options that consume the next argv token as their value. */
const OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** The git subcommand in `args`, skipping global options such as `-C <dir>` and `-c k=v`; null when none. */
export const gitSubcommand = (args: readonly string[]): string | null => {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (OPTIONS_WITH_VALUE.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith('-')) continue;
    return arg;
  }
  return null;
};

/** Whether `args` is a git command that reaches a remote. */
export const isGitNetworkCommand = (args: readonly string[]): boolean => {
  const sub = gitSubcommand(args);
  return sub !== null && NETWORK_SUBCOMMANDS.has(sub);
};

/** `base` with `GIT_TERMINAL_PROMPT=0`, so git fails fast instead of asking for a credential on a terminal nobody watches. */
export const gitNoPromptEnv = (base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...base, GIT_TERMINAL_PROMPT: '0' });

/**
 * The `spawnSync` `env`/`timeout` for a git call: the hardened pair for a remote command, and just
 * `env` (untouched) for a local one. `env` defaults to `process.env`.
 */
export const gitSpawnGuard = (
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { env: NodeJS.ProcessEnv; timeout?: number } =>
  isGitNetworkCommand(args) ? { env: gitNoPromptEnv(env), timeout: GIT_NETWORK_TIMEOUT_MS } : { env };

/**
 * The `execSync` `env`/`timeout` for a shell `git ...` command string: delegates subcommand
 * detection to `gitSpawnGuard` so remote commands get `GIT_TERMINAL_PROMPT=0` and
 * `GIT_NETWORK_TIMEOUT_MS` while local or non-git commands keep `env` untouched.
 */
export const gitExecGuard = (
  cmd: string,
  env: NodeJS.ProcessEnv = process.env,
): { env: NodeJS.ProcessEnv; timeout?: number } => {
  const tokens = cmd.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  return tokens[0] === 'git' ? gitSpawnGuard(tokens.slice(1), env) : { env };
};

/**
 * Failure text for a finished git spawn: stderr, plus `result.error.message` (`ETIMEDOUT`, `ENOENT`)
 * when the spawn itself failed, which leaves stderr empty or `null`.
 */
export const gitFailureText = (result: { stderr?: string | null; error?: Error | null }): string =>
  [(result.stderr ?? '').trim(), result.error?.message ?? ''].filter(Boolean).join(': ');
