#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags } from '../argv-flags.ts';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import { isWithinRoot } from '../carry-staged-artifacts.ts';
import { FixtureError, type PluginScript } from './types.ts';

// The commands a recorded run may start beside the session's own rules: the campaign scripts a worker cannot skip
// and the two git commands that read its remote, or the script a router hashes an issue with. The fixture says which.
// Run as a script this is the run's PreToolUse hook. It prints an allow decision for such a command and nothing
// for any other, so the session's own rules decide those, and a hook that crashes allows nothing.

export interface GateScope {
  /** The sandbox repository, the only place a path argument may point to. */
  sandbox: string;
  /** The plugin under test, the only place a script may come from. */
  pluginDir: string;
  /** Where the session's shell stands. */
  cwd: string;
}

/** The steps of a campaign worker, for a run whose sandbox holds a campaign, or one script a fixture names. */
export type RunPermission = 'campaign-gates' | PluginScript;

/** A ref name. It cannot start as an option does. It holds no `:` and is not the word `tag`, which would both write a local ref. */
const REF = /^(?!tag$)\w[\w@+./-]*$/;

/**
 * The flags each script may be given: a path in the sandbox, a file it only reads (`isRunFile`), a value of this form,
 * or a switch, which takes no value.
 * `claim.ts` may only check. A path or campaign flag must be there: left out, a script can fall back to its own directory,
 * which is in the host checkout. A campaign directory is never the sandbox itself, since the scripts run git in its parent.
 */
const GATES: Record<string, Record<string, 'path' | 'campaign' | 'read' | 'switch' | RegExp>> = {
  'route-artifacts.ts': { '--issue': /^[1-9]\d*$/, '--campaign-dir': 'campaign', '--phase': /^(?:dispatch|pr)$/, '--diff-file': 'read', '--base-ref': REF },
  'carry-staged-artifacts.ts': { '--manifest': 'path', '--repo-root': 'path', '--staging-root': 'path' },
  'claim.ts': { '--check': /^[1-9]\d*$/, '--campaign-dir': 'campaign', '--lane': /^[a-z0-9][a-z0-9-]*$/ },
  'issue-text.ts': { '--issue': /^[1-9]\d*$/, '--campaign-dir': 'campaign', '--json': 'switch' },
  'lib/companion-file-sync.ts': { '--repo-root': 'path', '--diff-file': 'read' },
};

/**
 * The git commands that only read a remote, each with the options it may take. A list of what is accepted: both also take
 * options that start a program (`--upload-pack`, `--exec`), and git accepts any unique start of an option's name.
 */
const REMOTE_READS: Record<string, readonly string[]> = {
  fetch: ['-q', '--quiet', '-p', '--prune'],
  'ls-remote': ['-q', '--quiet', '--heads', '--refs', '--exit-code'],
};

/** The ways an agent writes the plugin root: the expression the build compiles in, and the variable it reads. */
const PLUGIN_ROOT_FORMS = [PLUGIN_ROOT_SHELL_EXPR.slice(1, -1), '${BLACKHOLE_PLUGIN_ROOT}', '$BLACKHOLE_PLUGIN_ROOT'];

/** Characters no shell gives a meaning to. */
const PLAIN_PATH = /^[\w@+./-]+$/;

/** Files `bun` reads from its working directory before the script runs, and which can load code or set variables. In any case, since a disk may ignore it. */
const BUN_STARTUP_FILE = /^(?:\.?bunfig\.toml|\.env.*)$/i;

/**
 * The command with its joined lines and the plugin root filled in. A backslash before a newline joins two lines without
 * a space, as in a shell. Apply it once: a second pass would join lines that the shell keeps apart.
 */
export function withPluginRoot(command: string, pluginDir: string): string {
  let line = command.replace(/\\\n/g, '').replace(/^[ \n]+|[ \n]+$/g, '');
  for (const form of PLUGIN_ROOT_FORMS) line = line.replaceAll(form, () => pluginDir);
  return line;
}

/**
 * The words of a line from `withPluginRoot` that is only plain characters, spaces and balanced double quotes, else null.
 * A list of what is accepted, so an operator, a substitution, an assignment, a glob, an escape or
 * a single quote needs no rule of its own.
 */
export function plainWords(line: string): string[] | null {
  if (!/^[\w@+./ "-]+$/.test(line)) return null;
  const words = line.split(/ +/);
  if (words.some((word) => word.split('"').length % 2 === 0)) return null;
  const bare = words.map((word) => word.replaceAll('"', ''));
  return bare.some((word) => word === '' || word.split('/').includes('..')) ? null : bare;
}

/** Whether `bun`, started in `dir`, could read a startup file that the run wrote. */
function hasStartupFile(dir: string, sandbox: string): boolean {
  for (let at = dir; isWithinRoot(at, sandbox); at = path.dirname(at)) {
    if (fs.existsSync(at) && fs.readdirSync(at).some((name) => BUN_STARTUP_FILE.test(name))) return true;
  }
  return false;
}

/** Where the CLI keeps the files of its sessions by default; the second is its real path on macOS. `CLAUDE_CODE_TMPDIR` names another place, as it does for a recorded run. */
export const CLI_TMP_DIRS = ['/tmp', '/private/tmp'] as const;

/**
 * Whether `file` lies in the sandbox or in the session's own scratchpad. The CLI tells a session to keep its temporary files
 * there, in a folder named after the directory the session runs in, so a run writes its file list outside the sandbox.
 */
export function isRunFile(file: string, sandbox: string): boolean {
  const own = `claude-${process.getuid?.()}/${path.resolve(sandbox).replace(/[^A-Za-z0-9]/g, '-')}`;
  const named = process.env.CLAUDE_CODE_TMPDIR;
  return isWithinRoot(file, sandbox) || [...CLI_TMP_DIRS, ...(named ? [named] : [])].some((tmp) => /^[\w-]+\/scratchpad\/./.test(path.relative(path.join(tmp, own), file)) && isWithinRoot(file, path.join(tmp, own)));
}

/** The script and the flags of a line from `withPluginRoot` that is one gate script of the plugin under test, acting on the sandbox only, else null. */
function readGate(line: string, scope: GateScope): { script: string; flags: ReadonlySet<string> } | null {
  const pluginDir = path.resolve(scope.pluginDir);
  const words = plainWords(line);
  if (!words || words[0] !== 'bun' || words[1] !== 'run' || !isWithinRoot(scope.cwd, scope.sandbox)) return null;

  const pinned = words[2] === '--cwd';
  const cwd = pinned ? path.resolve(scope.cwd, words[3] ?? '') : path.resolve(scope.cwd);
  if (cwd !== pluginDir && !isWithinRoot(cwd, scope.sandbox)) return null;

  const [written, ...args] = words.slice(pinned ? 4 : 2);
  // As written, since resolving would also accept a trailing slash, which is another word to `bun`.
  const script = Object.keys(GATES).find((gate) => written === path.join(pluginDir, 'scripts', gate) || (cwd === pluginDir && written === `scripts/${gate}`));
  if (!script) return null;
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const rule = Object.hasOwn(GATES[script], args[i]) ? GATES[script][args[i]] : undefined;
    if (rule === undefined) return null;
    flags.add(args[i]);
    if (rule === 'switch') continue;
    const value = args[++i];
    if (value === undefined || (rule instanceof RegExp ? !rule.test(value) : value.startsWith('-'))) return null;
    const target = path.resolve(cwd, value);
    if (rule === 'read' && !isRunFile(target, scope.sandbox)) return null;
    if ((rule === 'path' || rule === 'campaign') && !isWithinRoot(target, scope.sandbox)) return null;
    if (rule === 'campaign' && !isWithinRoot(path.dirname(target), scope.sandbox)) return null;
  }
  if (Object.entries(GATES[script]).some(([flag, rule]) => (rule === 'path' || rule === 'campaign') && !flags.has(flag))) return null;
  return hasStartupFile(path.resolve(scope.cwd), scope.sandbox) || hasStartupFile(cwd, scope.sandbox) ? null : { script, flags };
}

/** Whether `command` is one gate script of the plugin under test, acting on the sandbox only. */
export const permitsGate = (command: string, scope: GateScope): boolean => readGate(withPluginRoot(command, path.resolve(scope.pluginDir)), scope) !== null;

/** Whether `command` reads refs of the sandbox's `origin`, and does nothing else. The remote is named, so no URL can stand in for it. */
export function permitsRemoteRead(command: string, scope: GateScope): boolean {
  const words = plainWords(command.replace(/^ +| +$/g, ''));
  if (!words || words[0] !== 'git' || !Object.hasOwn(REMOTE_READS, words[1] ?? '') || !isWithinRoot(scope.cwd, scope.sandbox)) return false;
  const [remote, ...refs] = words.slice(2).filter((word) => !REMOTE_READS[words[1]].includes(word));
  return remote === 'origin' && refs.every((ref) => REF.test(ref));
}

/**
 * Whether `command` pipes an issue, as `issue-text.ts --json` prints it, into the hash script of the plugin under test, and
 * does nothing else. No other input: a payload the model types again is one it can change.
 */
export function permitsBodyHash(command: string, scope: GateScope): boolean {
  const pluginDir = path.resolve(scope.pluginDir);
  const sides = withPluginRoot(command, pluginDir).split('|');
  if (sides.length !== 2) return false;
  const read = readGate(sides[0].replace(/ +$/, ''), scope);
  if (read?.script !== 'issue-text.ts' || !read.flags.has('--json')) return false;
  // The run already has this value; written again it changes nothing.
  const pinned = `BLACKHOLE_PLUGIN_ROOT=${pluginDir} `;
  // Not `trimStart`, which also drops characters that a shell takes as part of the command's name.
  const hash = sides[1].replace(/^[ \n]+/, '');
  const words = plainWords(hash.startsWith(pinned) ? hash.slice(pinned.length) : hash);
  const wanted = ['bun', 'run', path.join(pluginDir, 'scripts', 'compute-body-hash.ts')];
  return words !== null && words.length === wanted.length && words.every((word, i) => word === wanted[i]);
}

const RULES: Record<RunPermission, (command: string, scope: GateScope) => boolean> = {
  'campaign-gates': (command, scope) => permitsGate(command, scope) || permitsRemoteRead(command, scope),
  'compute-body-hash.ts': permitsBodyHash,
};

/** Whether one of the run's `permissions` allows `command`. */
export const permitsRun = (command: string, scope: GateScope, permissions: readonly string[]): boolean =>
  permissions.some((name) => Object.hasOwn(RULES, name) && RULES[name as RunPermission](command, scope));

/**
 * The settings that install the hook for one run. It starts in this file's own directory, because `bun` started in the
 * sandbox would read a startup file the run wrote there, and could then print any decision.
 */
export function gateHookSettings(scope: Pick<GateScope, 'sandbox' | 'pluginDir'>, permissions: readonly RunPermission[]): { hooks: Record<string, unknown> } {
  const paths = [import.meta.dirname, process.execPath, path.resolve(scope.sandbox), path.resolve(scope.pluginDir)];
  const odd = paths.find((p) => !PLAIN_PATH.test(p));
  if (odd !== undefined) throw new FixtureError(`gate permission: "${odd}" holds a character a shell could interpret`);
  const [here, bun, sandbox, pluginDir] = paths;
  const command = `cd ${here} && ${bun} run ./${path.basename(import.meta.path)} --sandbox ${sandbox} --plugin-dir ${pluginDir} --permit ${permissions.join(',')}`;
  return { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command, timeout: 30 }] }] } };
}

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const input = JSON.parse(await Bun.stdin.text()) as { cwd: string; tool_input: { command: string } };
  const scope = { sandbox: String(flags.sandbox), pluginDir: String(flags['plugin-dir']), cwd: input.cwd };
  if (permitsRun(input.tool_input.command, scope, String(flags.permit).split(','))) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'step of the worker under test' } }));
  }
}
