import * as fs from 'fs';
import * as path from 'path';
import { root, type CheckResult } from './check-utils.ts';
import { walkFilesAbs } from '../lib/fs.ts';
import { gitSubcommand, isGitNetworkCommand } from '../lib/git-network.ts';

// V-GITNET-01: an unattended campaign turn must never hang on a stalled remote or a git credential
// prompt. Every `git` spawn under `scripts/**` that can reach a remote (`fetch`, `push`, `ls-remote`,
// `pull`, `clone`, or a wrapper whose argv is a variable in a file that passes a network subcommand
// literal to it) must take its `env`/`timeout` from
// `gitSpawnGuard` / `gitExecGuard` (`scripts/lib/git-network.ts`), or set `GIT_TERMINAL_PROMPT=0`
// (`gitNoPromptEnv`) beside a `timeout`. A spawn whose argv is a literal local subcommand is fine.
// A deliberate exception carries `// git-network-guard: local-only` on the spawn line or the line above.

const scriptsDir = path.join(root, 'scripts');

// - `scripts/lib/git-network.ts`: the SSOT that defines the guard and spawns nothing itself.
// - the eval and e2e sandboxes: their `origin` is a local bare repository (or an `insteadOf` rewrite to
//   one), so a `push` there never leaves the machine.
// A pattern, not a list: a new exception list must start empty and carry an approver (V-EXCEPT-01), and
// a local sandbox is not an exception to the invariant (nothing there reaches a remote).
const NO_REMOTE_MODULE_RE = /^scripts\/lib\/(?:git-network|eval\/sandbox|e2e\/live\/sandbox|e2e\/sandbox-git)\.ts$/;

const SPAWN_CALL_RE = /\b(?:Bun\.spawnSync|Bun\.spawn|child_process\.\w+|spawnSync|execFileSync|execSync|execFile|spawn)\s*\(/g;
const GIT_HEAD_RE = /^\(\s*(?:\{[^]*?\bcmd:\s*)?\[?\s*(['"`])git(?:\1|\s)/;
// `Bun.spawnSync({ cmd, ... })`: a generic wrapper whose argv is a variable.
const CMD_WRAPPER_RE = /^\(\s*\{\s*(?:cmd\s*[,}]|[^{}]*?\bcmd:\s*[A-Za-z_$][\w$]*\s*[,}])/;
const GUARD_RE = /\b(?:gitSpawnGuard|gitExecGuard)\b/;
const NOPROMPT_RE = /\b(?:gitNoPromptEnv|GIT_TERMINAL_PROMPT)\b/;
const TIMEOUT_RE = /\b(?:timeout|GIT_NETWORK_TIMEOUT_MS)\b/;
// A literal argv that opens with (or follows `-C <dir>` and then names) a network subcommand, as a wrapper call passes it.
const NETWORK_ARGV_LITERAL_RE = /\[\s*(?:['"]git['"]\s*,\s*)?(?:'-C'\s*,\s*[^,\]]+,\s*)?['"](?:fetch|push|ls-remote|pull|clone)['"]/;
const LOCAL_ONLY_RE = /git-network-guard:\s*local-only/;

// Index of the `)` closing the call whose `(` is at `open`, skipping string and template literals.
const closingParen = (src: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return src.length - 1;
};

// Splits `text` on top-level commas into trimmed parts.
const splitTopLevel = (text: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === '\\') i++;
      continue;
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
};

const DYNAMIC = '<dynamic>';
const literalOf = (part: string): string => {
  const m = /^(['"`])([^]*)\1$/.exec(part);
  return m && !(m[1] === '`' && m[2].includes('${')) ? m[2] : DYNAMIC;
};

// The argv tokens of a git spawn after `git`, with a placeholder for every non-literal token. A
// spread, a variable argv or an `execSync` string with an interpolated subcommand reads as dynamic.
const gitArgvTokens = (call: string): string[] => {
  const shell = /^\(\s*(['"`])git\s+([^]*)\1/.exec(call);
  if (shell) return shell[2].split(/\s+/).filter(Boolean).map((t) => (t.includes('${') ? DYNAMIC : t));
  // `spawnSync('git', [argv...])` or `Bun.spawnSync({ cmd: ['git', argv...] })`.
  const array = /^\(\s*(['"`])git\1\s*,\s*\[|\[\s*(['"`])git\2\s*(?:,|\])/.exec(call);
  if (!array) return [DYNAMIC];
  const start = array.index + array[0].length;
  let depth = 1;
  let end = start;
  for (; end < call.length && depth > 0; end++) {
    const ch = call[end];
    if (ch === "'" || ch === '"' || ch === '`') {
      for (end++; end < call.length && call[end] !== ch; end++) if (call[end] === '\\') end++;
    } else if (ch === '[') depth++;
    else if (ch === ']') depth--;
  }
  return splitTopLevel(call.slice(start, end - 1)).map((p) => (p.startsWith('...') ? DYNAMIC : literalOf(p)));
};

// Spawn calls whose callee is a `git` invocation that reaches a remote, or might, without a guard.
// Returns `label:lineNumber` locations. Calls with a literal local subcommand (`rev-parse`, `-C d status`)
// and calls marked `// git-network-guard: local-only` are ignored.
export const findUnguardedRemoteGitSpawns = (content: string, label: string): string[] => {
  const lines = content.split('\n');
  const fileHasNetworkArgv = NETWORK_ARGV_LITERAL_RE.test(content);
  const violations: string[] = [];
  for (const match of content.matchAll(SPAWN_CALL_RE)) {
    const open = match.index + match[0].length - 1;
    const call = content.slice(open, closingParen(content, open) + 1);
    if (!GIT_HEAD_RE.test(call) && !CMD_WRAPPER_RE.test(call)) continue;
    const lineNo = content.slice(0, match.index).split('\n').length;
    if (LOCAL_ONLY_RE.test(lines[lineNo - 1] ?? '') || LOCAL_ONLY_RE.test(lines[lineNo - 2] ?? '')) continue;
    const tokens = gitArgvTokens(call);
    const sub = gitSubcommand(tokens);
    const remoteCapable = isGitNetworkCommand(tokens) || ((sub === null || sub === DYNAMIC) && fileHasNetworkArgv);
    if (!remoteCapable) continue;
    if (GUARD_RE.test(call) || (NOPROMPT_RE.test(call) && TIMEOUT_RE.test(call))) continue;
    violations.push(`${label}:${lineNo}`);
  }
  return violations;
};

const checkGitNetworkGuard = (): CheckResult => {
  const violations = walkFilesAbs(scriptsDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => path.relative(root, f).split(path.sep).join('/'))
    .filter((rel) => !NO_REMOTE_MODULE_RE.test(rel))
    .flatMap((rel) => findUnguardedRemoteGitSpawns(fs.readFileSync(path.join(root, rel), 'utf-8'), rel));
  if (violations.length) {
    return {
      id: 'V-GITNET-01',
      ok: false,
      detail: `remote git spawn without gitSpawnGuard/gitExecGuard (scripts/lib/git-network.ts): ${violations.join('; ')}`,
    };
  }
  return { id: 'V-GITNET-01', ok: true };
};

// ADR-007 T5/R2': domain entrypoint — pure, no side effects, glob-discovered by scripts/verify.ts.
export const runChecks = (): CheckResult[] => [checkGitNetworkGuard()];
