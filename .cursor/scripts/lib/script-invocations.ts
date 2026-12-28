import * as fs from 'fs';
import { walkFilesAbs } from './fs.ts';

// `bun scripts/x.ts`, `bun run scripts/x.ts`, or `bun run --cwd <dir> scripts/x.ts` (also
// `--cwd=<dir>`). The `--cwd` pin names the tree the script operates on (cwd-pin-guard.check.ts)
// and is kept as written; only the script path moves to the plugin root. `<dir>` takes the same
// shapes cwd-pin-guard.check.ts accepts.
export const INVOCATION_RE =
  /\bbun(\s+run(?:\s+--cwd(?:=|\s+)(?:<[^>]*>|`[^`]*`|"[^"]*"|\S+))?)?\s+scripts\/([\w./-]+\.ts)/g;

// `bash scripts/x.sh`: the shell-script form of the same invocation. Only this exact form counts, so
// a bare citation of a script and a consumer-owned `./scripts/setup.sh` are never shipped or rewritten.
export const SHELL_INVOCATION_RE = /\bbash(\s+)scripts\/([\w./-]+\.sh)\b/g;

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
