#!/usr/bin/env bun
import * as fs from 'fs';
import * as path from 'path';
import { parseFlags } from '../argv-flags.ts';
import { PLUGIN_ROOT_SHELL_EXPR } from '../build/claude-plugin-runtime.ts';
import { isWithinRoot } from '../carry-staged-artifacts.ts';
import { FixtureError, type PluginScript } from './types.ts';

// The commands a recorded run may start through `bun run`: the two campaign scripts an implementer cannot skip, and
// the script a router hashes an issue with. The fixture says which of the two its run may start.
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

/** The two campaign gates, for a run whose sandbox holds a campaign, or one script a fixture names. */
export type RunPermission = 'campaign-gates' | PluginScript;

/** The flags each gate may be given: a path in the sandbox, or a value of this form. */
const GATES: Record<string, Record<string, 'path' | RegExp>> = {
  'route-artifacts.ts': { '--issue': /^[1-9]\d*$/, '--campaign-dir': 'path', '--phase': /^(?:dispatch|pr)$/, '--diff-file': 'path' },
  'carry-staged-artifacts.ts': { '--manifest': 'path', '--repo-root': 'path', '--staging-root': 'path' },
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

/** Whether `command` is one gate script of the plugin under test, acting on the sandbox only. */
export function permitsGate(command: string, scope: GateScope): boolean {
  const pluginDir = path.resolve(scope.pluginDir);
  const words = plainWords(withPluginRoot(command, pluginDir));
  if (!words || words[0] !== 'bun' || words[1] !== 'run' || !isWithinRoot(scope.cwd, scope.sandbox)) return false;

  const pinned = words[2] === '--cwd';
  const cwd = pinned ? path.resolve(scope.cwd, words[3] ?? '') : path.resolve(scope.cwd);
  if (cwd !== pluginDir && !isWithinRoot(cwd, scope.sandbox)) return false;

  const [script, ...args] = words.slice(pinned ? 4 : 2);
  // As written, since resolving would also accept a trailing slash, which is another word to `bun`.
  const name = Object.keys(GATES).find((gate) => script === path.join(pluginDir, 'scripts', gate) || (cwd === pluginDir && script === `scripts/${gate}`));
  if (!name || args.length % 2 !== 0) return false;
  for (let i = 0; i < args.length; i += 2) {
    const rule = Object.hasOwn(GATES[name], args[i]) ? GATES[name][args[i]] : undefined;
    const value = args[i + 1];
    if (rule === undefined) return false;
    if (rule === 'path' ? value.startsWith('-') || !isWithinRoot(path.resolve(cwd, value), scope.sandbox) : !rule.test(value)) return false;
  }
  return !hasStartupFile(path.resolve(scope.cwd), scope.sandbox) && !hasStartupFile(cwd, scope.sandbox);
}

/** The issue as the forge returns it: a payload the model types again is one it can change. */
const READ_ISSUE = /^gh issue view [1-9]\d* --json [A-Za-z]+(?:,[A-Za-z]+)*$/;

/** Whether `command` pipes an issue read from the forge into the hash script of the plugin under test, and does nothing else. */
export function permitsBodyHash(command: string, scope: GateScope): boolean {
  const pluginDir = path.resolve(scope.pluginDir);
  const sides = withPluginRoot(command, pluginDir).split('|');
  if (sides.length !== 2 || !READ_ISSUE.test(sides[0].replace(/ +$/, '')) || !isWithinRoot(scope.cwd, scope.sandbox)) return false;
  // The run already has this value; written again it changes nothing.
  const pinned = `BLACKHOLE_PLUGIN_ROOT=${pluginDir} `;
  // Not `trimStart`, which also drops characters that a shell takes as part of the command's name.
  const hash = sides[1].replace(/^[ \n]+/, '');
  const words = plainWords(hash.startsWith(pinned) ? hash.slice(pinned.length) : hash);
  const wanted = ['bun', 'run', path.join(pluginDir, 'scripts', 'compute-body-hash.ts')];
  return words !== null && words.length === wanted.length && words.every((word, i) => word === wanted[i]) && !hasStartupFile(path.resolve(scope.cwd), scope.sandbox);
}

const RULES: Record<RunPermission, (command: string, scope: GateScope) => boolean> = {
  'campaign-gates': permitsGate,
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
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'script of the plugin under test' } }));
  }
}
