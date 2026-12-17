import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { handleGitea } from './lib/e2e/fake-gitea.ts';
import { handle, UNSCRIPTED_STATUS, type ForgeContext, type ForgeState, type HandleResult } from './lib/e2e/fake-forge.ts';

// The program the `e2e/bin/gh` and `e2e/bin/gt` shims run: `bun run scripts/e2e-forge.ts gh|gt <argv...>`. It loads the
// fake forge from `E2E_FORGE_STATE`, answers the argv, saves the new state, and appends every mutating
// call (and every argv it does not script) to `E2E_FORGE_LOG` as one JSON line. An unscripted argv
// exits 97, so a scenario that reaches for a call nobody wrote fails loudly instead of guessing.

export type ForgeCall = { statePath: string; logPath: string; argv: string[]; stdin?: string; via?: string; tool?: 'gh' | 'gt'; ctx?: ForgeContext };

const BODY_FILE_FLAGS = new Set(['--body-file', '-F']);

/** `gh pr create|edit --body-file <path>` (or `-F`, `-` for stdin) becomes `--body <text>`, read here so the fake forge
 *  itself stays a function of its argv; a file gh could not open is gh's exit 1. */
const readBodyFile = (argv: string[], stdin: string): { argv: string[] } | { error: string } => {
  const at = argv.findIndex((a) => BODY_FILE_FLAGS.has(a));
  if (argv[0] !== 'pr' || (argv[1] !== 'create' && argv[1] !== 'edit') || at < 0 || at + 1 >= argv.length) return { argv };
  const file = argv[at + 1];
  if (file !== '-' && !fs.existsSync(file)) return { error: `open ${file}: no such file or directory\n` };
  const body = file === '-' ? stdin : fs.readFileSync(file, 'utf8');
  return { argv: [...argv.slice(0, at), '--body', body, ...argv.slice(at + 2)] };
};

/** One fake-forge call against the state and log files; shared by the shim and the scenario runner's scripted events. */
export function runForgeCall({ statePath, logPath, argv: given, stdin = '', via, tool = 'gh', ctx = {} }: ForgeCall): HandleResult {
  const state = readJsonFile(statePath, statePath) as ForgeState;
  const resolved = tool === 'gh' ? readBodyFile(given, stdin) : { argv: given };
  if ('error' in resolved) return { state, status: 1, stdout: '', stderr: resolved.error };
  const { argv } = resolved;
  const result = tool === 'gt' ? handleGitea(state, argv, stdin) : handle(state, argv, stdin, ctx);
  // read verbs write too (followHeads), so a concurrent call must never read a half-written file
  if (result.state !== state) writeJsonAtomic(statePath, result.state, { pidScopedTmp: true, cleanupTmpOnError: true });
  if (result.write) fs.appendFileSync(logPath, `${JSON.stringify(via ? { ...result.write, via } : result.write)}\n`);
  return result;
}

/** The checkout's current branch, read the way `gh` reads it for `pr view` with no number (an unborn branch counts); undefined when detached or outside a checkout. */
const currentBranch = (): string | undefined => {
  const res = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : undefined;
};

/**
 * The checkout's origin when it is a local repository: in a live run, the run's bare repo (the github.com URL is
 * rewritten by `insteadOf`). The origin helpers below read and write only such an origin, so the fake never reaches a
 * real remote; a scenario's URL origin gets undefined from each of them.
 */
const localOrigin = (cwd?: string): string | undefined => {
  const url = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' });
  const gitDir = url.status === 0 ? url.stdout.trim() : '';
  return gitDir && fs.existsSync(gitDir) ? gitDir : undefined;
};

const originGit = (gitDir: string, args: string[]) =>
  spawnSync('git', ['--git-dir', gitDir, '-c', 'user.name=e2e-forge', '-c', 'user.email=e2e-forge@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

const branchSha = (gitDir: string, ref: string): string | undefined => {
  const res = originGit(gitDir, ['rev-parse', '--verify', '--quiet', '--end-of-options', `refs/heads/${ref}^{commit}`]);
  return res.status === 0 ? res.stdout.trim() : undefined;
};

/** `gh pr diff`'s text: `git diff <base>...<head>` read from a local origin; undefined when there is none or a ref is missing. */
export const originDiff =
  (cwd?: string) =>
  (baseRef: string, headRef: string): string | undefined => {
    const gitDir = localOrigin(cwd);
    if (!gitDir) return undefined;
    const res = originGit(gitDir, ['diff', '--end-of-options', `${baseRef}...${headRef}`, '--']);
    return res.status === 0 ? res.stdout : undefined;
  };

/** The commit a branch of a local origin points at, as GitHub records a PR's head. */
export const originHeadSha =
  (cwd?: string) =>
  (ref: string): string | undefined => {
    const gitDir = localOrigin(cwd);
    return gitDir ? branchSha(gitDir, ref) : undefined;
  };

/** Tries at a merge whose base a concurrent merge keeps moving. */
const MERGE_ATTEMPTS = 3;

/**
 * A PR's merge written onto a local origin's base branch, as GitHub writes it: `merge` makes a two-parent merge commit,
 * and `squash` or `rebase` one commit on the base with the merged tree (the fake does not replay a rebase commit by
 * commit). A conflict leaves the base where it was. Undefined only when there is no local origin: with one, a missing
 * branch or a git failure is a `failed` the call reports, so the forge never records a merge the origin lacks. A base
 * that moved under the merge (a concurrent merge won the compare-and-swap) is retried from its new tip.
 */
export const originMerge =
  (cwd?: string) =>
  (pr: { number: number; title: string; base: string; head: string; method: string }): { sha: string } | { conflict: true } | { failed: string } | undefined => {
    const gitDir = localOrigin(cwd);
    if (!gitDir) return undefined;
    const head = branchSha(gitDir, pr.head);
    if (!head) return { failed: `head branch ${pr.head} is not on the origin` };
    const message = pr.method === 'merge' ? `Merge pull request #${pr.number} from ${pr.head}` : `${pr.title} (#${pr.number})`;
    for (let attempt = 0; attempt < MERGE_ATTEMPTS; attempt++) {
      const base = branchSha(gitDir, pr.base);
      if (!base) return { failed: `base branch ${pr.base} is not on the origin` };
      const tree = originGit(gitDir, ['merge-tree', '--write-tree', base, head]);
      if (tree.status === 1) return { conflict: true };
      if (tree.status !== 0) return { failed: `merge-tree failed: ${tree.stderr.trim()}` };
      const parents = pr.method === 'merge' ? ['-p', base, '-p', head] : ['-p', base];
      const commit = originGit(gitDir, ['commit-tree', tree.stdout.split('\n')[0], ...parents, '-m', message]);
      if (commit.status !== 0) return { failed: `commit-tree failed: ${commit.stderr.trim()}` };
      const sha = commit.stdout.trim();
      if (originGit(gitDir, ['update-ref', `refs/heads/${pr.base}`, sha, base]).status === 0) return { sha };
    }
    return { failed: `base branch ${pr.base} kept moving during the merge` };
  };


const PR_CONTEXT_VERBS = new Set(['view', 'checks', 'diff']);

/** The host jq as gh's `--jq` runs it (strings raw, other values compact JSON); undefined when the host has none. */
const hostJq = (): ForgeContext['jq'] => {
  if (spawnSync('jq', ['--version'], { encoding: 'utf8' }).status !== 0) return undefined;
  return (filter, json) => {
    const res = spawnSync('jq', ['-r', '-c', filter], { input: json, encoding: 'utf8' });
    return res.status === 0 ? { ok: true, out: res.stdout } : { ok: false, err: res.stderr || `jq exited ${res.status}\n` };
  };
};

async function main(): Promise<void> {
  const [tool, ...argv] = process.argv.slice(2);
  const statePath = process.env.E2E_FORGE_STATE;
  const logPath = process.env.E2E_FORGE_LOG;
  if (!statePath || !logPath) {
    console.error('e2e fake forge: E2E_FORGE_STATE and E2E_FORGE_LOG must be set');
    process.exit(UNSCRIPTED_STATUS);
  }
  if (tool !== 'gh' && tool !== 'gt') {
    console.error(`e2e fake forge: unscripted argv: ${[tool, ...argv].join(' ')}`);
    fs.appendFileSync(logPath, `${JSON.stringify({ op: 'unscripted', argv: [tool, ...argv] })}\n`);
    process.exit(UNSCRIPTED_STATUS);
  }
  const bodyFromStdin = argv.some((a, i) => BODY_FILE_FLAGS.has(a) && argv[i + 1] === '-');
  const stdin = argv.includes('--input') || bodyFromStdin ? fs.readFileSync(0, 'utf8') : '';
  const ctx: ForgeContext =
    tool !== 'gh' ? {} : {
          ...(argv[0] === 'pr' && PR_CONTEXT_VERBS.has(argv[1]) ? { branch: currentBranch(), diff: originDiff() } : {}),
          ...(argv.includes('--jq') || argv.includes('-q') ? { jq: hostJq() } : {}),
          headSha: originHeadSha(),
          merge: originMerge(),
        };
  const result = runForgeCall({ statePath, logPath, argv, stdin, tool, ctx });
  if (result.stdout) await Bun.write(Bun.stdout, result.stdout);
  if (result.stderr) await Bun.write(Bun.stderr, result.stderr);
  process.exit(result.status);
}

if (import.meta.main) void main();
