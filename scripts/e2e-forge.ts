import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { isRunFile } from './lib/eval/gate-permission.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { cleanGitEnv } from './lib/git-env-guard.ts';
import { handleGitea } from './lib/e2e/fake-gitea.ts';
import { handle, isOpenPr, UNSCRIPTED_STATUS, type ForgeContext, type ForgeState, type HandleResult } from './lib/e2e/fake-forge.ts';
import type { GhCommit, GhFile } from './lib/e2e/fake-forge-json.ts';

// The program the `e2e/bin/gh` and `e2e/bin/gt` shims run: `bun run scripts/e2e-forge.ts gh|gt <argv...>`. It loads the
// fake forge from `E2E_FORGE_STATE`, answers the argv, saves the new state, and appends every mutating
// call (and every argv it does not script) to `E2E_FORGE_LOG` as one JSON line. An unscripted argv
// exits 97, so a scenario that reaches for a call nobody wrote fails loudly instead of guessing. A recorded eval run sets
// `E2E_FORGE_SANDBOX` to its sandbox repository, the bound of what `--body-file` may read.

export type ForgeCall = { statePath: string; logPath: string; argv: string[]; stdin?: string; via?: string; tool?: 'gh' | 'gt'; ctx?: ForgeContext; sandbox?: string };

const BODY_FILE_FLAGS = new Set(['--body-file', '-F']);
const PR_VALUE_FLAGS = new Set([
  '-R', '--repo',
  '-t', '--title',
  '-b', '--body',
  '-H', '--head',
  '-B', '--base',
  '-l', '--label',
  '-a', '--assignee',
  '-m', '--milestone',
  '-p', '--project',
  '-r', '--reviewer',
  '-T', '--template',
  '--recover',
  '--add-assignee', '--remove-assignee',
  '--add-label', '--remove-label',
  '--add-project', '--remove-project',
  '--add-reviewer', '--remove-reviewer',
]);

type BodyFileArg = { at: number; span: number; file: string };

/** Locates `--body-file <path>` / `-F <path>` (or `--body-file=<path>` / `-F=<path>`) in flag position for
 *  `gh pr create|edit`, skipping values of preceding value-taking flags and stopping at `--`. */
const findBodyFileArg = (argv: string[]): BodyFileArg | undefined => {
  if (argv[0] !== 'pr' || (argv[1] !== 'create' && argv[1] !== 'edit')) return undefined;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (BODY_FILE_FLAGS.has(arg)) {
      if (i + 1 >= argv.length) return undefined;
      return { at: i, span: 2, file: argv[i + 1] };
    }
    if (arg.startsWith('--body-file=')) return { at: i, span: 1, file: arg.slice('--body-file='.length) };
    if (arg.startsWith('-F=')) return { at: i, span: 1, file: arg.slice('-F='.length) };
    if (PR_VALUE_FLAGS.has(arg)) i++;
  }
  return undefined;
};

/** `gh pr create|edit --body-file <path>` (or `-F`, `-` for stdin) becomes `--body <text>`, read here so the fake forge
 *  itself stays a function of its argv; a file gh could not open is gh's exit 1. With a `sandbox` (a recorded run, whose
 *  forge state is committed) only a file of that run is read. */
const readBodyFile = (argv: string[], stdin: string, sandbox?: string): { argv: string[] } | { error: string } => {
  const found = findBodyFileArg(argv);
  if (!found) return { argv };
  const { at, span, file } = found;
  if (file === '-') return { argv: [...argv.slice(0, at), '--body', stdin, ...argv.slice(at + span)] };
  // The path that is checked is the one that is read: the system follows a link before a later `..`, `path.resolve` does not.
  const target = path.resolve(file);
  if (sandbox && !isRunFile(target, sandbox)) return { error: `open ${file}: outside the sandbox of this recorded run\n` };
  if (file === '') return { error: `open ${file}: no such file or directory\n` };
  try {
    if (fs.statSync(target).isDirectory()) return { error: `read ${file}: is a directory\n` };
    const body = fs.readFileSync(target, 'utf8');
    return { argv: [...argv.slice(0, at), '--body', body, ...argv.slice(at + span)] };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EISDIR') return { error: `read ${file}: is a directory\n` };
    if (code === 'ENOENT' || code === 'ENOTDIR') return { error: `open ${file}: no such file or directory\n` };
    if (code === 'EACCES' || code === 'EPERM') return { error: `open ${file}: permission denied\n` };
    return { error: `open ${file}: ${err instanceof Error ? err.message : String(err)}\n` };
  }
};

/** One fake-forge call against the state and log files; shared by the shim and the scenario runner's scripted events. */
export function runForgeCall({ statePath, logPath, argv: given, stdin = '', via, tool = 'gh', ctx = {}, sandbox }: ForgeCall): HandleResult {
  const state = readJsonFile(statePath, statePath) as ForgeState;
  const resolved = tool === 'gh' ? readBodyFile(given, stdin, sandbox) : { argv: given };
  if ('error' in resolved) return { state, status: 1, stdout: '', stderr: resolved.error };
  const { argv } = resolved;
  const result = tool === 'gt' ? handleGitea(state, argv, stdin) : handle(state, argv, stdin, ctx);
  // read verbs write too (followHeads), so a concurrent call must never read a half-written file
  if (result.state !== state) writeJsonAtomic(statePath, result.state, { pidScopedTmp: true, cleanupTmpOnError: true });
  // A PR this call merged or closed was open when it began: its last push still counts, a later one does not.
  const wasOpen = new Set(state.prs.filter(isOpenPr).map((p) => p.number));
  const heads = result.state.prs.flatMap((p) => (p.head && (isOpenPr(p) || wasOpen.has(p.number)) ? [{ number: p.number, sha: p.head.sha }] : []));
  if (heads.length > 0) ctx.pullHeads?.(heads);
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
  const url = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', env: cleanGitEnv() });
  const gitDir = url.status === 0 ? url.stdout.trim() : '';
  return gitDir && fs.existsSync(gitDir) ? gitDir : undefined;
};

const originGit = (gitDir: string, args: string[], input?: string) =>
  spawnSync('git', ['--git-dir', gitDir, '-c', 'user.name=e2e-forge', '-c', 'user.email=e2e-forge@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', input });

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

/** A PR's files as GitHub lists them: `git diff --numstat <base>...<head>` on a local origin, a rename under its new
 *  path and a binary file as 0/0; undefined when there is no local origin or a revision is missing. */
export const originFiles =
  (cwd?: string) =>
  (baseRev: string, headRev: string): GhFile[] | undefined => {
    const gitDir = localOrigin(cwd);
    if (!gitDir) return undefined;
    const res = originGit(gitDir, ['diff', '--numstat', '-z', '-M', '--end-of-options', `${baseRev}...${headRev}`, '--']);
    if (res.status !== 0) return undefined;
    const tokens = res.stdout.split('\0');
    const files: GhFile[] = [];
    for (let i = 0; i < tokens.length && tokens[i]; i++) {
      const [added, deleted, path] = tokens[i].split('\t');
      // `-z` writes a rename as an empty path followed by the old and the new path.
      const name = path === '' ? tokens[(i += 2)] : path;
      files.push({ path: name, additions: Number(added) || 0, deletions: Number(deleted) || 0 });
    }
    return files;
  };

/** GitHub keeps a commit subject of up to 72 characters as its headline; a longer one is cut to 69 and an ellipsis, and
 *  the rest opens the body after an ellipsis. */
const HEADLINE_MAX = 72;
const HEADLINE_CUT = 69;

const headlineAndBody = (message: string): { messageHeadline: string; messageBody: string } => {
  const [subject, ...rest] = message.trim().split('\n');
  const body = rest.join('\n').trim();
  if (subject.length <= HEADLINE_MAX) return { messageHeadline: subject, messageBody: body };
  const tail = `…${subject.slice(HEADLINE_CUT)}`;
  return { messageHeadline: `${subject.slice(0, HEADLINE_CUT)}…`, messageBody: body ? `${tail}\n\n${body}` : tail };
};

/** gh prints a commit date in UTC with a `Z`, where git's `%aI` keeps the committer's offset. */
const utc = (iso: string): string => new Date(iso).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A PR's commits as GitHub lists them, oldest first and keys sorted as gh prints them: `git log <base>..<head>` on a
 *  local origin; undefined when there is no local origin or a revision is missing. */
export const originCommits =
  (cwd?: string) =>
  (baseRev: string, headRev: string): GhCommit[] | undefined => {
    const gitDir = localOrigin(cwd);
    if (!gitDir) return undefined;
    const res = originGit(gitDir, ['log', '--reverse', '--format=%H%x00%an%x00%ae%x00%aI%x00%cI%x00%B%x1e', '--end-of-options', `${baseRev}..${headRev}`, '--']);
    if (res.status !== 0) return undefined;
    return res.stdout
      .split('\x1e')
      .map((rec) => rec.replace(/^\n/, ''))
      .filter(Boolean)
      .map((rec) => {
        const [oid, name, email, authoredDate, committedDate, message] = rec.split('\0');
        const { messageHeadline, messageBody } = headlineAndBody(message);
        return { authoredDate: utc(authoredDate), authors: [{ email, id: '', login: '', name }], committedDate: utc(committedDate), messageBody, messageHeadline, oid };
      });
  };

/** The commit a branch of a local origin points at, as GitHub records a PR's head. */
export const originHeadSha =
  (cwd?: string) =>
  (ref: string): string | undefined => {
    const gitDir = localOrigin(cwd);
    return gitDir ? branchSha(gitDir, ref) : undefined;
  };

/** `originHeadSha` for one `gh` call: all branches come from one read at the first lookup, however many PRs are open. A later push or merge is not seen. */
export const originHeadsOnce = (cwd?: string): ((ref: string) => string | undefined) => {
  let heads: Map<string, string> | undefined;
  const read = (): Map<string, string> => {
    const gitDir = localOrigin(cwd);
    const listed = gitDir ? originGit(gitDir, ['for-each-ref', '--format=%(objectname) %(refname:lstrip=2)', 'refs/heads']).stdout : '';
    return new Map(listed.split('\n').filter(Boolean).map((line) => [line.slice(line.indexOf(' ') + 1), line.slice(0, line.indexOf(' '))]));
  };
  return (ref) => (heads ??= read()).get(ref);
};

/** `refs/pull/<number>/head` on a local origin, which the overlap gate fetches; a commit the origin lacks leaves its ref alone. */
export const originPullHeads =
  (cwd?: string) =>
  (heads: Array<{ number: number; sha: string }>): void => {
    const gitDir = localOrigin(cwd);
    if (!gitDir) return;
    const updates = heads.map(({ number, sha }) => `update refs/pull/${number}/head ${sha}\n`).join('');
    if (originGit(gitDir, ['update-ref', '--stdin'], updates).status === 0) return;
    // The write above is all or nothing: one ref that cannot be written would hold back those of the other PRs.
    for (const { number, sha } of heads) originGit(gitDir, ['update-ref', `refs/pull/${number}/head`, sha]);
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


const PR_CONTEXT_VERBS = new Set(['create', 'view', 'checks', 'diff']);

/** The host jq as gh's `--jq` runs it (strings raw, null as an empty line, other values compact JSON); undefined when
 *  the host has none. */
const hostJq = (): ForgeContext['jq'] => {
  if (spawnSync('jq', ['--version'], { encoding: 'utf8' }).status !== 0) return undefined;
  return (filter, json) => {
    const res = spawnSync('jq', ['-r', '-c', `(${filter}\n) | if . == null then "" else . end`], { input: json, encoding: 'utf8' });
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
  const bodyFromStdin = findBodyFileArg(argv)?.file === '-';
  const stdin = argv.includes('--input') || bodyFromStdin ? fs.readFileSync(0, 'utf8') : '';
  const ctx: ForgeContext =
    tool !== 'gh' ? {} : {
          ...(argv[0] === 'pr' && PR_CONTEXT_VERBS.has(argv[1]) ? { branch: currentBranch(), diff: originDiff() } : {}),
          ...(argv.includes('--jq') || argv.includes('-q') ? { jq: hostJq() } : {}),
          headSha: originHeadsOnce(),
          pullHeads: originPullHeads(),
          merge: originMerge(),
          files: originFiles(),
          commits: originCommits(),
        };
  const result = runForgeCall({ statePath, logPath, argv, stdin, tool, ctx, sandbox: process.env.E2E_FORGE_SANDBOX });
  if (result.stdout) await Bun.write(Bun.stdout, result.stdout);
  if (result.stderr) await Bun.write(Bun.stderr, result.stderr);
  process.exit(result.status);
}

if (import.meta.main) void main();
