import { JQ_FLAGS, JQ_PATH, REPO_FLAGS, applyJq, flagValue, forgeCallKind, helpText, parseArgv, unscripted } from './fake-forge-argv.ts';
import { porcelain, resolveBranchPr } from './fake-forge-porcelain.ts';
import { PULL_ROUTES } from './fake-forge-pull-routes.ts';
import { CORE_ROUTES, dispatchApiRoute } from './fake-forge-routes.ts';
import {
  ISSUE_ROW_KEYS,
  PR_ROW_KEYS,
  UNSCRIPTED_STATUS,
  followHeads,
  isOpenPr,
  issueRow,
  prRow,
  type FakeComment,
  type FakeMergeAsyncEntry,
  type FakeReview,
  type FakeStackRow,
  type ForgeContext,
  type ForgeState,
  type ForgeWrite,
  type HandleResult,
} from './fake-forge-state.ts';

// A stateful fake of the GitHub REST surface the adapter calls through `gh api` (ADR-053 D1). It is
// the in-process sibling of `campaign-status/forge-fake.ts`: that one scripts reads for the status
// page, this one also remembers writes so a scenario can run several scripts against one forge.
// `handle` is pure over the state; `scripts/e2e-forge.ts` does the file I/O around it.

export {
  ISSUE_ROW_KEYS,
  PR_ROW_KEYS,
  UNSCRIPTED_STATUS,
  forgeCallKind,
  isOpenPr,
  issueRow,
  prRow,
  type FakeComment,
  type FakeMergeAsyncEntry,
  type FakeReview,
  type FakeStackRow,
  type ForgeContext,
  type ForgeState,
  type ForgeWrite,
  type HandleResult,
};

const ALL_ROUTES = [...CORE_ROUTES, ...PULL_ROUTES];

const handlePorcelain = (state: ForgeState, argv: string[], ctx: ForgeContext): HandleResult => {
  const args = resolveBranchPr(state, argv.filter((a, i, all) => !REPO_FLAGS.has(a) && !REPO_FLAGS.has(all[i - 1])), ctx);
  if (!Array.isArray(args)) return args;
  const mapped = porcelain(state, args, ctx);
  if (!mapped) return unscripted(state, argv);
  if ('answer' in mapped) return { state, ...mapped.answer };
  const res = handle(state, mapped.argv, mapped.stdin, ctx);
  if (res.status !== 0) return res;
  const out = mapped.render(res.stdout);
  if (out === null) return unscripted(state, argv);
  return mapped.jq === undefined ? { ...res, stdout: out } : (applyJq(res, out, mapped.jq, ctx) ?? unscripted(state, argv));
};

const handleApiJq = (state: ForgeState, argv: string[], stdin: string, apiFilter: string, ctx: ForgeContext): HandleResult => {
  // Without a host jq only a plain path is answered, and that is decided before a write is applied.
  if (!ctx.jq && !JQ_PATH.test(apiFilter)) return unscripted(state, argv);
  const res = handle(state, argv.filter((a, i, all) => !JQ_FLAGS.has(a) && !JQ_FLAGS.has(all[i - 1])), stdin, ctx);
  if (res.status === UNSCRIPTED_STATUS) return unscripted(state, argv);
  return res.status === 0 ? (applyJq(res, res.stdout, apiFilter, ctx) ?? unscripted(state, argv)) : res;
};

/** Answers one `gh` argv against `state`; a mutating call returns the new state and a `write` for the log. */
export function handle(given: ForgeState, argv: string[], stdin = '', ctx: ForgeContext = {}): HandleResult {
  const state = followHeads(given, ctx);
  if (argv.length === 2 && argv[0] === 'auth' && argv[1] === 'status') {
    return { state, status: 0, stdout: `github.com\n  ✓ Logged in to github.com account ${state.user?.login ?? 'e2e'} (keyring)\n`, stderr: '' };
  }
  const help = helpText(argv);
  if (help !== undefined) return { state, status: 0, stdout: help, stderr: '' };
  if (argv[0] !== 'api') return handlePorcelain(state, argv, ctx);
  const apiFilter = flagValue(argv, '--jq', '-q');
  if (apiFilter !== undefined) return handleApiJq(state, argv, stdin, apiFilter, ctx);
  // gh fills `:owner` and `:repo` in an api path from the current repo.
  const req = parseArgv(argv.map((a) => a.replace(/^(\/?repos\/):owner\/:repo(?=[/?]|$)/, `$1${state.repo}`)));
  if (!req) return unscripted(state, argv);
  return dispatchApiRoute(state, argv, req, stdin, ctx, ALL_ROUTES);
}
