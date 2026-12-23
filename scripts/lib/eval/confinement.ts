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
const USER_FILE_ROOTS = ['/home', '/root', '/Users', '/mnt', '/media', '/srv', '/run/user', '/run/media', '/Volumes', '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp'];

/** The name of a variable that likely holds a secret, such as the CLI's own token. `GIT_AUTHOR_*` is none: git takes the run's identity from it. */
const SECRET_NAME = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|PRIVATE|_KEY$|_PAT$|AUTH(?!OR(?:_|$))/i;

/** The names the settings take. One other name, such as that of an exported shell function, and the CLI refuses all of them. */
const VARIABLE_NAME = /^[A-Za-z_]\w*$/;

/**
 * What the CLI answers to each command once its sandbox has failed: the session goes on, with nothing it ran, and ends as a
 * success. These are the texts of `MIN_CLAUDE_VERSION`, and nothing else in the output tells such a run from a good one.
 */
const SANDBOX_LOST = new RegExp(
  [
    'Sandbox is required\\b.{0,60}(?:stopped being available|failed to initialize)',
    'bridge socket is missing',
    'Sandboxing is disabled for the rest of this session',
    '[Tt]he sandbox could not create a folder',
    'commands that would run in it are refused',
  ].join('|'),
);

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

/** Each path once, followed by the one it really is when a link is on the way: the sandbox may not enforce an entry that names only the link. */
const withRealPaths = (paths: string[]): string[] => [...new Set(paths.flatMap((p) => [p, fs.existsSync(p) ? fs.realpathSync(p) : p]))];

/**
 * A user-file root, followed by its target when the root itself is a link. Only the link is read: on macOS `/home` belongs to
 * the automounter, and a call that opens it can block this process for good.
 */
const withLinkTarget = (root: string): string[] => {
  try {
    return [root, path.resolve(path.dirname(root), fs.readlinkSync(root))];
  } catch {
    return [root];
  }
};

/**
 * The settings that confine the commands of one run: they read no user file but the checkout, the plugin under test, the
 * sandbox and the run's own temporary directory, write only in the last two and where the CLI always lets them
 * (`/tmp/claude`, and `~/.npm/_logs` where the home is not hidden), and reach no host. The CLI does not start when the sandbox cannot.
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
        denyRead: [...new Set([...USER_FILE_ROOTS.flatMap(withLinkTarget), ...withRealPaths(homes)])],
        allowRead: withRealPaths([CHECKOUT_ROOT, path.resolve(pluginDir), bunBinary(), toolsDir, ...own]),
        allowWrite: withRealPaths(own),
      },
      credentials: { envVars: Object.keys(env).filter((name) => SECRET_NAME.test(name) && VARIABLE_NAME.test(name)).sort().map((name) => ({ name, mode: 'deny' })) },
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

/** Throws when `output`, what a session printed, shows that its sandbox failed on the way: a record of refused commands is no evidence. */
export function assertStayedConfined(output: string): void {
  if (SANDBOX_LOST.test(output)) throw new EvalInfraError('cli', 'the command sandbox failed during the run; nothing recorded');
}
