import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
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
  if (result.state !== state) fs.writeFileSync(statePath, `${JSON.stringify(result.state, null, 2)}\n`);
  if (result.write) fs.appendFileSync(logPath, `${JSON.stringify(via ? { ...result.write, via } : result.write)}\n`);
  return result;
}

/** The checkout's current branch, read the way `gh` reads it for `pr view` with no number (an unborn branch counts); undefined when detached or outside a checkout. */
const currentBranch = (): string | undefined => {
  const res = spawnSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : undefined;
};

/**
 * `gh pr diff`'s text: `git diff <base>...<head>` read from the checkout's origin, which in a live run is the run's bare
 * repo (the github.com URL is rewritten by `insteadOf`). Only an origin that is a local path is read, so the fake never
 * reaches a real remote; undefined when the origin is not one, or a ref is missing.
 */
export const originDiff =
  (cwd?: string) =>
  (baseRef: string, headRef: string): string | undefined => {
    const url = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' });
    const gitDir = url.status === 0 ? url.stdout.trim() : '';
    if (!gitDir || !fs.existsSync(gitDir)) return undefined;
    const res = spawnSync('git', ['--git-dir', gitDir, 'diff', '--end-of-options', `${baseRef}...${headRef}`, '--'], { encoding: 'utf8' });
    return res.status === 0 ? res.stdout : undefined;
  };

const PR_CONTEXT_VERBS = new Set(['view', 'checks', 'diff']);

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
  const ctx = tool === 'gh' && argv[0] === 'pr' && PR_CONTEXT_VERBS.has(argv[1]) ? { branch: currentBranch(), diff: originDiff() } : {};
  const result = runForgeCall({ statePath, logPath, argv, stdin, tool, ctx });
  if (result.stdout) await Bun.write(Bun.stdout, result.stdout);
  if (result.stderr) await Bun.write(Bun.stderr, result.stderr);
  process.exit(result.status);
}

if (import.meta.main) void main();
