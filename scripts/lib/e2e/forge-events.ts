import { runForgeCall } from '../../e2e-forge.ts';
import type { ForgeContext } from './fake-forge.ts';
import { BARE_ORIGIN, forceLocalBranch, prepareTrackedBranch } from './sandbox-git.ts';

// Scripted forge-event dispatch for e2e scenarios: maps each `ForgeEventStep` variant to its fake-forge
// API call (and optional sandbox branch/worktree preparation for `open-pr`).

export type ForgeEventStep =
  /**
   * `track_branch`: the PR's head sha is the sandbox branch's real tip (the branch is created from `HEAD` when absent and
   * kept as it is otherwise), for paths that compare a PR head with a branch. Without it the fake forge derives the head
   * sha from the ref name and the branch is forced to `HEAD` after the PR exists, so the two never agree. Under
   * `BARE_ORIGIN` it is always on, and the branch is pushed first.
   * `worktree`: a repo-relative path where the branch stays checked out, as an implementer leaves it; implies `track_branch`.
   */
  | { forge_event: 'open-pr'; issue: number; branch: string; body: string; base?: string; title?: string; track_branch?: boolean; worktree?: string }
  | { forge_event: 'review'; pr: number; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body?: string }
  | { forge_event: 'check-run'; pr: number; name: string; status?: string; conclusion?: string | null }
  | { forge_event: 'merge-pr'; pr: number; merge_method?: 'merge' | 'squash' | 'rebase' }
  | { forge_event: 'rebase'; pr: number; base: string }
  | { forge_event: 'edit-pr'; pr: number; body?: string; title?: string; base?: string };

type ForgeEventKind = ForgeEventStep['forge_event'];
type ForgeEventOf<K extends ForgeEventKind> = Extract<ForgeEventStep, { forge_event: K }>;

type ForgeFiles = { statePath: string; logPath: string; ctx: ForgeContext };
export type ForgeEventScenario = { repo: string; origin?: string };
type ForgeEventResult = { status: number; stderr: string; args: unknown[] };

type ForgeCaller = (argv: string[], body?: unknown) => ReturnType<typeof runForgeCall>;

type ForgeEventHandlerEnv = {
  scenario: ForgeEventScenario;
  repoPath: string;
  files: ForgeFiles;
  call: ForgeCaller;
};

type ForgeEventHandler<K extends ForgeEventKind> = (
  step: ForgeEventOf<K>,
  env: ForgeEventHandlerEnv,
) => ForgeEventResult;

type ForgeEventHandlerMap = {
  [K in ForgeEventStep['forge_event']]: ForgeEventHandler<K>;
};

const prHeadSha = (files: ForgeFiles, repo: string, pr: number): { sha: string } | { status: number; stderr: string } => {
  const viewed = runForgeCall({ ...files, argv: ['api', '-X', 'GET', `repos/${repo}/pulls/${pr}`] });
  if (viewed.status !== 0) return { status: viewed.status, stderr: viewed.stderr };
  const parsed = JSON.parse(viewed.stdout) as { head?: { sha?: string } };
  return { sha: parsed.head?.sha ?? '' };
};

const handleOpenPr: ForgeEventHandler<'open-pr'> = (step, { scenario, repoPath, call }) => {
  const args = [step.issue, step.branch];
  const pushed = scenario.origin === BARE_ORIGIN;
  const tracked = step.track_branch || step.worktree !== undefined || pushed;
  let headSha: string | undefined;
  if (tracked) {
    const prepared = prepareTrackedBranch(repoPath, step.branch, { push: pushed, worktree: step.worktree });
    if ('status' in prepared) return { ...prepared, args };
    headSha = prepared.headSha;
  }
  const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls`, '--input', '-'], {
    title: step.title ?? `Resolve #${step.issue}`,
    head: step.branch,
    base: step.base ?? 'main',
    body: step.body,
    ...(headSha === undefined ? {} : { head_sha: headSha }),
  });
  if (res.status !== 0 || tracked) return { status: res.status, stderr: res.stderr, args };
  const branchErr = forceLocalBranch(repoPath, step.branch);
  if (branchErr) return { ...branchErr, args };
  return { status: 0, stderr: res.stderr, args };
};

const handleReview: ForgeEventHandler<'review'> = (step, { scenario, call }) => {
  const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls/${step.pr}/reviews`, '--input', '-'], {
    event: step.event,
    body: step.body ?? '',
  });
  return { status: res.status, stderr: res.stderr, args: [step.pr, step.event] };
};

const handleCheckRun: ForgeEventHandler<'check-run'> = (step, { scenario, files, call }) => {
  const head = prHeadSha(files, scenario.repo, step.pr);
  if ('status' in head) return { status: head.status, stderr: head.stderr, args: [step.pr, step.name] };
  const conclusion = step.conclusion === undefined ? 'success' : step.conclusion;
  const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/check-runs`, '--input', '-'], {
    head_sha: head.sha,
    name: step.name,
    status: step.status ?? 'completed',
    conclusion,
  });
  return { status: res.status, stderr: res.stderr, args: [step.pr, step.name, conclusion] };
};

const handleMergePr: ForgeEventHandler<'merge-pr'> = (step, { scenario, call }) => {
  const mergeMethod = step.merge_method ?? 'squash';
  const res = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/merge`, '--input', '-'], {
    merge_method: mergeMethod,
  });
  return { status: res.status, stderr: res.stderr, args: [step.pr, mergeMethod] };
};

const handleRebase: ForgeEventHandler<'rebase'> = (step, { scenario, files, call }) => {
  const head = prHeadSha(files, scenario.repo, step.pr);
  if ('status' in head) return { status: head.status, stderr: head.stderr, args: [step.pr, step.base] };
  const retarget = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], { base: step.base });
  if (retarget.status !== 0) return { status: retarget.status, stderr: retarget.stderr, args: [step.pr, step.base] };
  const updated = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/update-branch`, '--input', '-'], {
    expected_head_sha: head.sha,
  });
  return { status: updated.status, stderr: updated.stderr, args: [step.pr, step.base] };
};

const handleEditPr: ForgeEventHandler<'edit-pr'> = (step, { scenario, call }) => {
  const patch: Record<string, string> = {};
  if (step.title !== undefined) patch.title = step.title;
  if (step.body !== undefined) patch.body = step.body;
  if (step.base !== undefined) patch.base = step.base;
  const res = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], patch);
  return { status: res.status, stderr: res.stderr, args: [step.pr] };
};

const FORGE_EVENT_HANDLERS: ForgeEventHandlerMap = {
  'open-pr': handleOpenPr,
  review: handleReview,
  'check-run': handleCheckRun,
  'merge-pr': handleMergePr,
  rebase: handleRebase,
  'edit-pr': handleEditPr,
};

/** Applies one scripted event to the fake forge and returns its failure instead of throwing; `args` is what the trace records. */
export const runForgeEvent = (
  scenario: ForgeEventScenario,
  step: ForgeEventStep,
  { repoPath, ...files }: ForgeFiles & { repoPath: string },
): ForgeEventResult => {
  const call: ForgeCaller = (argv, body) =>
    runForgeCall({ ...files, via: 'event', argv, ...(body === undefined ? {} : { stdin: JSON.stringify(body) }) });
  const handler = FORGE_EVENT_HANDLERS[step.forge_event] as (s: ForgeEventStep, env: ForgeEventHandlerEnv) => ForgeEventResult;
  return handler(step, { scenario, repoPath, files, call });
};
