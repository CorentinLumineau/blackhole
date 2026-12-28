import * as fs from 'fs';
import { walkFilesAbs } from './fs.ts';

/** Pattern source of Bun's `--cwd` option up to its value: Bun takes `--cwd <dir>` and `--cwd=<dir>`. */
export const CWD_FLAG = String.raw`--cwd(?:=|\s+)`;

/**
 * Pattern source of a whole `--cwd` pin in a documented call. A `<...>` placeholder, a backticked command
 * and a double-quoted text may hold spaces. Every pattern that reads such a call is built from it, so that
 * no guard skips a form the build bundles and rewrites. It captures nothing and holds no white space
 * around the pin.
 */
export const CWD_CLAUSE = `${CWD_FLAG}(?:<[^>]*>|\`[^\`]*\`|"[^"]*"|\\S+)`;

// `bun scripts/x.ts`, `bun run scripts/x.ts`, or `bun run --cwd <dir> scripts/x.ts`. The `--cwd` pin names
// the tree the script operates on (cwd-pin-guard.check.ts) and is kept as written; only the script path
// moves to the plugin root.
export const INVOCATION_RE = new RegExp(String.raw`\bbun(\s+run(?:\s+${CWD_CLAUSE})?)?\s+scripts\/([\w./-]+\.ts)`, 'g');

// `bash scripts/x.sh`: the shell-script form of the same invocation. Only this exact form counts, so
// a bare citation of a script and a consumer-owned `./scripts/setup.sh` are never shipped or rewritten.
export const SHELL_INVOCATION_RE = /\bbash(\s+)scripts\/([\w./-]+\.sh)\b/g;

// The form the `.claude` build writes for a call that runs in the plugin root (`rewriteRootPinnedInvocations`). `INVOCATION_RE`
// leaves it out because the build rewrites what that pattern matches.
const ROOTED_INVOCATION_RE = new RegExp(String.raw`\bbun\s+run\s+${CWD_CLAUSE}\s+"\$\{BLACKHOLE_PLUGIN_ROOT[^"]*"\/(scripts\/[\w./-]+\.ts)`, 'g');

/** Repo-relative paths of the scripts that compiled markdown under `sourceRoot` runs through the plugin root. */
export const listRootedScripts = (sourceRoot: string): string[] =>
  [...new Set(walkFilesAbs(sourceRoot)
    .filter((file) => file.endsWith('.md'))
    .flatMap((file) => [...fs.readFileSync(file, 'utf-8').matchAll(ROOTED_INVOCATION_RE)].map((match) => match[1]!)))].sort();

/** Repo-relative `scripts/...` paths that the markdown under `sourceRoot` tells an agent to run with bun or bash.
 * A bare citation of a script is not an invocation and never counts. */
export const listInvokedScripts = (sourceRoot: string): string[] => {
  const found = new Set<string>();
  for (const file of walkFilesAbs(sourceRoot)) {
    if (!file.endsWith('.md')) continue;
    const text = fs.readFileSync(file, 'utf-8');
    for (const match of [...text.matchAll(INVOCATION_RE), ...text.matchAll(SHELL_INVOCATION_RE)]) {
      found.add(`scripts/${match[2]}`);
    }
  }
  return [...found].sort();
};
