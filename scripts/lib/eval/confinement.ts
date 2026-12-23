import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { compareVersions } from '../plugin-drift.ts';
import { EvalInfraError } from './types.ts';

// How the shell commands of a recorded run, and the tests the model writes, are kept from the user's files. Claude Code's
// own command sandbox does it (Seatbelt on macOS, bubblewrap on Linux): it covers the commands and not the CLI, so the CLI
// reads its login and a command cannot. The Read, Edit and Write tools run outside it, under the run's permission rules.

/** The oldest CLI these settings were tried on. An older one can ignore a setting it does not know, and then confines less without a word. */
export const MIN_CLAUDE_VERSION = '2.1.357';

/** Where a computer keeps the files of its users. A command sees none of it but the paths `confinedSettings` opens again. */
const USER_FILE_ROOTS = ['/home', '/root', '/Users', '/mnt', '/media', '/srv', '/run/user', '/run/media', '/Volumes', '/tmp', '/private/tmp', '/var/tmp'];

/** The name of a variable that likely holds a secret, such as the CLI's own token. */
const SECRET_NAME = /TOKEN|SECRET|PASSW|CREDENTIAL|API_?KEY|PRIVATE/i;

/**
 * Names the sandbox puts in the working directory while a command runs, to keep it from creating them. git would list them as
 * untracked, and `git add -A` fails on them.
 */
export const SANDBOX_PLACEHOLDERS = ['.bash_profile', '.bashrc', '.claude', '.gitconfig', '.gitmodules', '.idea', '.mcp.json', '.profile', '.ripgreprc', '.vscode', '.zprofile', '.zshrc'];

/** The start of a run's own temporary directory. Short, because the CLI ignores a long one and uses the directory that all sessions of the user share. */
export const RUN_TMP_PREFIX = '/tmp/bh-';

/** The `bun` this process runs on: the one on PATH can be a link inside a home directory, which a command cannot follow. */
export const bunBinary = (): string => fs.realpathSync(process.execPath);

export interface ConfinedRun {
  /** The sandbox repository, where the session starts. */
  cwd: string;
  /** The remote and the fake forge of the sandbox. */
  stateDir: string;
  /** The programs the sandbox adds to PATH; a command may not change them. */
  toolsDir: string;
  pluginDir: string;
  env: NodeJS.ProcessEnv;
}

const CHECKOUT_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

/**
 * The settings that confine the commands of one run: they read no user file but the checkout, the plugin under test, the
 * sandbox and the run's own temporary directory, write only in the last two, and reach no host. The CLI does not start when
 * the sandbox cannot.
 */
export function confinedSettings({ cwd, stateDir, toolsDir, pluginDir, env }: ConfinedRun): { sandbox: Record<string, unknown> } {
  const homes = [os.homedir(), os.tmpdir(), env.HOME].filter((dir): dir is string => !!dir);
  const own = [cwd, stateDir, env.CLAUDE_CODE_TMPDIR].filter((dir): dir is string => !!dir);
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // The run's allow and deny lists decide what may run; the sandbox only limits it.
      autoAllowBashIfSandboxed: false,
      filesystem: {
        denyRead: [...new Set([...USER_FILE_ROOTS, ...homes])],
        allowRead: [...new Set([CHECKOUT_ROOT, path.resolve(pluginDir), bunBinary(), toolsDir, ...own])],
        allowWrite: own,
      },
      credentials: { envVars: Object.keys(env).filter((name) => SECRET_NAME.test(name)).sort().map((name) => ({ name, mode: 'deny' })) },
      network: { allowedDomains: [], strictAllowlist: true },
    },
  };
}

/** Throws unless `reported`, the output of `claude --version`, is a version that is known to confine a run. */
export function assertConfines(reported: string | null): void {
  const version = /^\d+\.\d+\.\d+/.exec(reported ?? '')?.[0];
  if (!version || compareVersions(version, MIN_CLAUDE_VERSION) < 0) {
    throw new EvalInfraError('cli', `claude ${version ?? '(unknown version)'} is not known to confine the commands of a run; nothing recorded. Install ${MIN_CLAUDE_VERSION} or newer.`);
  }
}
