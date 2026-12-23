import * as fs from 'fs';
import * as os from 'node:os';
import * as path from 'path';
import { compareVersions } from '../plugin-drift.ts';
import { failedReturns } from './transcript-parser.ts';
import { EvalInfraError } from './types.ts';

// How the shell commands of a recorded run, and the tests the model writes, are kept from the user's files. Claude Code's
// own command sandbox does it (Seatbelt on macOS, bubblewrap on Linux): it covers the commands and not the CLI, so the CLI
// reads its login and a command cannot. The Read, Edit and Write tools run outside it, under the run's permission rules.

/** The oldest CLI these settings were tried on. An older one can ignore a setting it does not know, and then confines less without a word. */
export const MIN_CLAUDE_VERSION = '2.1.357';

/** Where a computer keeps the files of its users. A command sees none of it but the paths `confinedSettings` opens again. */
const USER_FILE_ROOTS = ['/home', '/root', '/Users', '/mnt', '/media', '/srv', '/run/user', '/run/media', '/Volumes', '/tmp', '/private/tmp', '/var/tmp'];

/** The name of a variable that likely holds a secret, such as the CLI's own token. `GIT_AUTHOR_*` is none: git takes the run's identity from it. */
const SECRET_NAME = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|API_?KEY|PRIVATE|_KEY$|_PAT$|AUTH(?!OR(?:_|$))/i;

/** The names the settings take. One other name, such as that of an exported shell function, and the CLI refuses all of them. */
const VARIABLE_NAME = /^[A-Za-z_]\w*$/;

/**
 * What the CLI says when the sandbox of a session has failed. The session goes on, each command is refused, and it ends as a
 * success, so only the text tells such a run from a good one. The CLI has many such texts; `COMMAND_REFUSED` is for the rest.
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

const NOT_RUN = "(?:not run|n['\u2019]t run|never ran|not started|nothing ran|no confinement)";

/**
 * A failed tool result that shows a command its sandbox did not run: the error of a sandbox program, or a sentence of the CLI. On
 * Linux `apply-seccomp` starts after `bwrap` and before the command; its `could not set` line is a warning, and the command runs.
 */
const COMMAND_REFUSED = new RegExp(`^(?:bwrap|sandbox-exec|apply-seccomp(?!: could not set)): |sandboxed commands are refused|sandbox[^\\n]{0,200}${NOT_RUN}|${NOT_RUN}[^\\n]{0,200}sandbox`, 'im');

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
 * `p` with each link on the way followed, read with `readlink` alone. For the user-file roots: on macOS `/home` belongs to the
 * automounter, and a call that opens it, as `realpathSync` does, can block this process for good.
 */
export const realPathByLinks = (p: string, hops = 0): string => {
  let at = path.parse(p).root;
  let linked = false;
  for (const part of p.slice(at.length).split(/[\\/]/).filter(Boolean)) {
    const next = path.join(at, part);
    let target: string | null = null;
    try {
      target = fs.readlinkSync(next);
    } catch {
      // No link, or nothing there: the name stands as it is.
    }
    linked ||= target !== null;
    at = target === null || hops >= 40 ? next : realPathByLinks(path.resolve(at, target), hops + 1);
  }
  return linked ? at : p;
};

/**
 * The settings that confine the commands of one run: they read no user file but the checkout, the plugin under test, the
 * sandbox and the run's own temporary directory, write only in the last two and where the CLI always lets them
 * (`/tmp/claude`, and `~/.npm/_logs` where the home is not hidden), and reach no host. The CLI does not start when it finds no
 * sandbox; one that cannot run a command shows only then, which `assertStayedConfined` looks for.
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
        denyRead: [...new Set([...USER_FILE_ROOTS.flatMap((dir) => [dir, realPathByLinks(dir)]), ...withRealPaths(homes)])],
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

/** Throws when `output`, what a session printed, shows that its sandbox did not work: a record of refused commands is no evidence. */
export function assertStayedConfined(output: string): void {
  if (SANDBOX_LOST.test(output) || failedReturns(output).some((text) => COMMAND_REFUSED.test(text))) throw new EvalInfraError('cli', 'the command sandbox failed during the run; nothing recorded');
}
