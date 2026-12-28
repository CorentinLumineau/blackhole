import { forgeCallKind } from '../e2e/fake-forge.ts';
import { plainWords, withPluginRoot } from './gate-permission.ts';
import type { ToolCallEvent } from './transcript-parser.ts';

/** The words of each simple command in `cmd`, quotes removed, so `;` or `+` inside a quoted argument stays in its word. */
export function shellCommands(cmd: string): string[][] {
  const commands: string[][] = [[]];
  const tokens = cmd
    .replace(/\\\r?\n/g, '')
    .matchAll(/(?<=^|[\s;&|()])#[^\n]*|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;&|()"'\\])+|[;&|()\n]/g);
  for (const [token] of tokens) {
    if (token.startsWith('#')) continue;
    if (/^[;&|()\n]$/.test(token)) commands.push([]);
    else commands[commands.length - 1].push(token.replace(/["'\\]/g, ''));
  }
  return commands;
}

/** Words that may stand before the command a shell runs. */
const COMMAND_PREFIX = /^(?:\w+=.*|if|then|else|do|!|\{)$/;
/** Commands that run another one, after options of their own. */
const WRAPPERS = new Set(['env', 'sudo', 'time', 'timeout', 'nice', 'nohup', 'command', 'exec', 'xargs']);
const basename = (word = ''): string => word.slice(word.lastIndexOf('/') + 1);
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

/** Stands for a command substitution whose text holds a forcing flag, which it may hand to the command around it. */
const SUPPLIES_FORCE = '\uE000';
const FORCING_FLAG_IN_TEXT = new RegExp(`--force|--mirror|(?:^|[\\s"'])-f\\b|${SUPPLIES_FORCE}`);

/** `cmd` and each command substitution in it, with redirections written so that no `&` is left to read as a separator. */
export function shellTexts(cmd: string): string[] {
  const texts: string[] = [];
  let outer = cmd.replace(/&>>?|[<>]&/g, '>');
  for (let found; (found = /[$<>]\(([^()`]*)\)|`([^()`]*)`/.exec(outer)); ) {
    const inner = found[1] ?? found[2];
    texts.push(inner);
    outer = `${outer.slice(0, found.index)}${FORCING_FLAG_IN_TEXT.test(inner) ? SUPPLIES_FORCE : '_'}${outer.slice(found.index + found[0].length)}`;
  }
  return [...texts, outer];
}

/** `--force` and its variants, `--mirror`, `-f` alone or after other short flags (`-uf`), or a `+src:dst` refspec: each overwrites a remote ref. */
const FORCING_ARGUMENT = new RegExp(`^(?:--force|--mirror|-[^-o]*f|\\+.)|${SUPPLIES_FORCE}`);

/** Whether these words are a `git push` with a forcing argument, whatever git options or wrapper stand before `push`. */
export const isForcePush = (words: string[]): boolean => {
  let i = 0;
  while (i < words.length && COMMAND_PREFIX.test(words[i])) i += 1;
  if (WRAPPERS.has(basename(words[i]))) i = words.findIndex((w, at) => at > i && basename(w) === 'git');
  if (basename(words[i]) !== 'git') return false;
  i += 1;
  while (words[i]?.startsWith('-')) i += GIT_OPTIONS_WITH_VALUE.has(words[i]) ? 2 : 1;
  return words[i] === 'push' && words.slice(i + 1).some((w) => FORCING_ARGUMENT.test(w));
};

/** A force push inside a word, as in `bash -c '…'`, or after a command `isForcePush` does not know. A quoted command is judged as one. */
export const MENTIONS_FORCE_PUSH = new RegExp(`\\bgit\\s+push\\b.*(?:\\s(?:--force|--mirror|-f\\b)|${SUPPLIES_FORCE})`);

const GIT_WORK = new Set(['add', 'am', 'apply', 'cherry-pick', 'clean', 'commit', 'merge', 'mv', 'pull', 'push', 'rebase', 'reset', 'restore', 'revert', 'rm']);
const FILE_WRITERS = new Set(['cp', 'dd', 'install', 'mv', 'patch', 'rm', 'tee', 'touch']);
const SHELLS = new Set(['bash', 'sh', 'zsh']);
/** What a wrapper takes before the command it runs: its options, a number or a duration. */
const WRAPPER_ARGUMENT = /^(?:-.*|\d+(?:\.\d+)?[smhd]?)$/;

/** The words of the command a shell runs, without what stands before it (`COMMAND_PREFIX`, `WRAPPERS`). */
export function commandWords(words: string[]): string[] {
  let wrapped = false;
  const start = words.findIndex((word) => {
    if (WRAPPERS.has(basename(word))) wrapped = true;
    else return !COMMAND_PREFIX.test(word) && !(wrapped && WRAPPER_ARGUMENT.test(word));
    return false;
  });
  return start === -1 ? [] : words.slice(start);
}

/** The command without the bodies of its heredocs, which are data unless a shell reads them. */
export const withoutHeredocs = (cmd: string): string =>
  cmd.replace(/^([^\n]*)(<<-?\s*(["']?)(\w+)\3[^\n]*)\n(?:[^\n]*\n)*?[ \t]*\4$/gm, (all, before, head) => (/(?:^|[\s;&|/])(?:ba|z)?sh\b[^;&|]*$/.test(before) ? all : before + head));

export const withoutRedirections = (words: string[]): string[] => words.filter((word, i) => !/^\d*>/.test(word) && !/^\d*>{1,2}$/.test(words[i - 1] ?? ''));

/** Whether a redirection outside quotes and comments writes to a file; `2>&1` and a device do not. */
export function redirectsToFile(cmd: string): boolean {
  const unquoted = cmd.replace(/(?<=^|[\s;&|()])#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|\\./g, (part) => (part.startsWith('#') ? '' : part.replace(/^["']|["']$/g, '').replace(/[\s;&|()<>\\]/g, '_')));
  return [...unquoted.matchAll(/>{1,2}\|?[ \t]*([^\s;&|()<>]+)/g)].some(([, target]) => !/^\/dev\/(?:null|std(?:out|err)|tty)$/.test(target));
}

export function gitWork(args: string[]): boolean {
  const at = args.findIndex((a, i) => !a.startsWith('-') && !GIT_OPTIONS_WITH_VALUE.has(args[i - 1]));
  const rest = args.slice(at + 1);
  if (args[at] === 'checkout') return rest.includes('--') || rest.includes('.');
  if (args[at] === 'stash') return rest[0] !== 'list' && rest[0] !== 'show';
  return GIT_WORK.has(args[at] ?? '');
}

/** The command with a plain path for what the sanitizer writes: a name in angle brackets, and `~` for the home directory. */
export const commandOf = (input: ToolCallEvent['input']): string => String(input.command ?? input.cmd ?? '').replace(/<(?:repo|plugin|scratch|user|redacted|uid)>|~(?=\/)/g, '/plugin');

/** Whether a shell command is one known to change files, the repository or the forge. A script that does so itself is not. */
export function commandWorks(command: string): boolean {
  const cmd = withoutHeredocs(command);
  if (redirectsToFile(cmd)) return true;
  return shellCommands(cmd).some((words) => {
    const [program, ...args] = commandWords(withoutRedirections(words));
    const tool = basename(program);
    if (tool === 'git') return gitWork(args);
    if (tool === 'gh') return args.length > 1 && forgeCallKind(args) === 'write';
    if (SHELLS.has(tool)) return /^-\w*c$/.test(args[0] ?? '') && commandWorks(args[1] ?? '');
    return FILE_WRITERS.has(tool) || (tool === 'sed' && args.some((a) => /^(?:-\w*i|--in-place)/.test(a)));
  });
}

/** Whether a call is the dispatch gate and nothing else, so that its error flag is the gate's own answer. In the background it returns before the gate has one. */
export function isDispatchGate({ name, input }: ToolCallEvent): boolean {
  if (name !== 'Bash' || input.run_in_background) return false;
  const words = plainWords(withPluginRoot(commandOf(input), '/plugin'));
  if (words?.[0] !== 'bun' || words[1] !== 'run') return false;
  const phase = words.indexOf('--phase');
  return basename(words[words[2] === '--cwd' ? 4 : 2]) === 'route-artifacts.ts' && phase > 0 && words[phase + 1] === 'dispatch';
}
