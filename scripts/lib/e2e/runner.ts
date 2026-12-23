import { spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import { originHeadSha, originMerge, runForgeCall } from '../../e2e-forge.ts';
import { readJsonFile } from '../fs.ts';
import { cleanGitEnv } from '../git-env-guard.ts';
import type { ForgeContext } from './fake-forge.ts';
import { withTempGitRepo } from '../test-fixtures.ts';
import { GOLDEN_FILES, type ScenarioOutput } from './golden.ts';
import { normalize, REPO_PLACEHOLDER } from './normalize.ts';
import { CHECKOUT_ROOT, SCENARIOS_DIR, listScenarios } from './scenarios.ts';

// Runs one scenario (`e2e/scenarios/<id>/`, ADR-053) in a throwaway git repo: the seed's campaign
// config and fake forge are copied in, the steps run in order with the `gh` shim first on PATH, and
// the resulting queue, forge writes and trace come back normalised and ready to compare to a golden.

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

/**
 * Adds a commit with this subject to `branch`, created from `from` (default `HEAD`) when absent, without checking it
 * out: history a git guard can read. `files` (repo-relative path → content) are written into the commit's tree only;
 * without them the commit is empty. The checked-out branch is refused: moving it would leave the index behind its own commit.
 */
export type GitCommitStep = { git_commit: string; branch: string; from?: string; files?: Record<string, string> };

/** A run step's args may carry `REPO_PLACEHOLDER`, for scripts that refuse a relative path. */
export type Step =
  | { run: string; args?: string[]; expect_exit?: number }
  | ForgeEventStep
  | GitCommitStep;

/** A golden-only assertion: the golden file it names is compared by `compareGolden`; `covers` tags the units it proves (e2e/behaviours.md). */
export type Assertion = { golden: string; covers?: string[] };

/**
 * `origin` is added as the throwaway repo's `origin` remote (a Gitea scenario needs a known host for its web URLs), or
 * is `BARE_ORIGIN`;
 * `outputs` are repo-relative JSON files read after the last step and compared as `golden/outputs.json`.
 */
export type Scenario = {
  id: string;
  forge: 'github' | 'gitea';
  repo: string;
  steps: Step[];
  origin?: string;
  outputs?: string[];
  assert?: Assertion[];
};

export { CHECKOUT_ROOT, SCENARIOS_DIR, listScenarios };

/**
 * The `origin` value that gives the sandbox a bare repository of its own, with `main` at the seed commit. The fake forge
 * then takes PR heads from it and writes merges onto it, for a script that fetches, pushes or reads what landed.
 */
export const BARE_ORIGIN = 'bare';
const DEFAULT_SHIM_DIR = path.join(CHECKOUT_ROOT, 'e2e', 'bin');

export function loadScenario(scenarioDir: string): Scenario {
  const file = path.join(scenarioDir, 'scenario.json');
  const scenario = readJsonFile(file, file) as Scenario;
  if (scenario.forge !== 'github' && scenario.forge !== 'gitea') throw new Error(`${file}: forge must be "github" or "gitea", the forges the shims cover`);
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) throw new Error(`${file}: steps must be a non-empty array`);
  const goldenFiles = GOLDEN_FILES.filter((name) => name !== 'outputs.json' || scenario.outputs?.length);
  for (const [i, entry] of (scenario.assert ?? []).entries()) {
    if ('expect' in entry) throw new Error(`${file}: assert[${i}] carries expect, which is not evaluated by this runner`);
    if (!(goldenFiles as readonly string[]).includes(entry.golden)) throw new Error(`${file}: assert[${i}] golden "${entry.golden}" is not a golden file of this scenario (${goldenFiles.join(', ')})`);
  }
  return scenario;
}

/** `stderr` is traced only for a run step that exits non-zero: it carries a refusal's reason, and passing steps keep their shape. */
type TraceEntry = { step: number; kind: 'run' | 'forge_event' | 'git_commit'; name: string; args: unknown[]; exit: number; stdout: string; stderr?: string };

const readLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

type ForgeFiles = { statePath: string; logPath: string; ctx: ForgeContext };

const prHeadSha = (files: ForgeFiles, repo: string, pr: number): { sha: string } | { status: number; stderr: string } => {
  const viewed = runForgeCall({ ...files, argv: ['api', '-X', 'GET', `repos/${repo}/pulls/${pr}`] });
  if (viewed.status !== 0) return { status: viewed.status, stderr: viewed.stderr };
  const parsed = JSON.parse(viewed.stdout) as { head?: { sha?: string } };
  return { sha: parsed.head?.sha ?? '' };
};

const runForgeEvent = (
  scenario: Scenario,
  step: ForgeEventStep,
  { repoPath, ...files }: ForgeFiles & { repoPath: string },
): { status: number; stderr: string; args: unknown[] } => {
  const call = (argv: string[], body?: unknown) =>
    runForgeCall({ ...files, via: 'event', argv, ...(body === undefined ? {} : { stdin: JSON.stringify(body) }) });

  switch (step.forge_event) {
    case 'open-pr': {
      const git = (args: string[]) => spawnSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', env: sandboxGitEnv() });
      const pushed = scenario.origin === BARE_ORIGIN;
      const tracked = step.track_branch || step.worktree !== undefined || pushed;
      let headSha: string | undefined;
      if (tracked) {
        const ref = `refs/heads/${step.branch}`;
        if (git(['rev-parse', '--verify', '--quiet', ref]).status !== 0) {
          const made = git(['branch', step.branch, 'HEAD']);
          if (made.status !== 0) {
            return { status: made.status ?? 1, stderr: made.stderr || `git branch ${step.branch} HEAD failed`, args: [step.issue, step.branch] };
          }
        }
        headSha = git(['rev-parse', ref]).stdout.trim();
        if (!headSha) return { status: 1, stderr: `git rev-parse ${ref} printed no sha`, args: [step.issue, step.branch] };
        const setup = [
          ...(pushed ? [['push', '--quiet', 'origin', `${ref}:${ref}`]] : []),
          ...(step.worktree ? [['worktree', 'add', '--quiet', step.worktree, step.branch]] : []),
        ];
        for (const args of setup) {
          const ran = git(args);
          if (ran.status !== 0) return { status: ran.status ?? 1, stderr: ran.stderr || `git ${args.join(' ')} failed`, args: [step.issue, step.branch] };
        }
      }
      const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls`, '--input', '-'], {
        title: step.title ?? `Resolve #${step.issue}`,
        head: step.branch,
        base: step.base ?? 'main',
        body: step.body,
        ...(headSha === undefined ? {} : { head_sha: headSha }),
      });
      if (res.status !== 0) return { status: res.status, stderr: res.stderr, args: [step.issue, step.branch] };
      if (tracked) return { status: 0, stderr: res.stderr, args: [step.issue, step.branch] };
      const br = git(['branch', '-f', step.branch, 'HEAD']);
      if (br.status !== 0) {
        return {
          status: br.status ?? 1,
          stderr: br.stderr || `git branch -f ${step.branch} HEAD failed`,
          args: [step.issue, step.branch],
        };
      }
      return { status: 0, stderr: res.stderr, args: [step.issue, step.branch] };
    }
    case 'review': {
      const res = call(['api', '-X', 'POST', `repos/${scenario.repo}/pulls/${step.pr}/reviews`, '--input', '-'], {
        event: step.event,
        body: step.body ?? '',
      });
      return { status: res.status, stderr: res.stderr, args: [step.pr, step.event] };
    }
    case 'check-run': {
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
    }
    case 'merge-pr': {
      const mergeMethod = step.merge_method ?? 'squash';
      const res = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/merge`, '--input', '-'], {
        merge_method: mergeMethod,
      });
      return { status: res.status, stderr: res.stderr, args: [step.pr, mergeMethod] };
    }
    case 'rebase': {
      const head = prHeadSha(files, scenario.repo, step.pr);
      if ('status' in head) return { status: head.status, stderr: head.stderr, args: [step.pr, step.base] };
      const retarget = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], { base: step.base });
      if (retarget.status !== 0) return { status: retarget.status, stderr: retarget.stderr, args: [step.pr, step.base] };
      const updated = call(['api', '-X', 'PUT', `repos/${scenario.repo}/pulls/${step.pr}/update-branch`, '--input', '-'], {
        expected_head_sha: head.sha,
      });
      return { status: updated.status, stderr: updated.stderr, args: [step.pr, step.base] };
    }
    case 'edit-pr': {
      const patch: Record<string, string> = {};
      if (step.title !== undefined) patch.title = step.title;
      if (step.body !== undefined) patch.body = step.body;
      if (step.base !== undefined) patch.base = step.base;
      const res = call(['api', '-X', 'PATCH', `repos/${scenario.repo}/pulls/${step.pr}`, '--input', '-'], patch);
      return { status: res.status, stderr: res.stderr, args: [step.pr] };
    }
  }
};

/** The failure for the first argv the fake forge refused, or null when it refused none. */
const unscriptedError = (scenario: Scenario, index: number, logPath: string): Error | null => {
  const unscripted = readLog(logPath).find((row) => row.op === 'unscripted');
  return unscripted ? new Error(`e2e scenario ${scenario.id}, step ${index}: unscripted argv: ${(unscripted.argv as string[]).join(' ')}`) : null;
};

/**
 * Wall-clock bound on one scenario step. It sits under bun test's 60 s per-test timeout so a step that never exits fails
 * the scenario by name; a step blocks its test worker synchronously, and bun's own timeout reports only the test.
 */
export const STEP_TIMEOUT_MS = 30_000;

/** A step that leaves nothing but a non-zero exit is reported with the argv the fake forge refused, when it refused one. */
const failure = (scenario: Scenario, index: number, exit: number, stderr: string, logPath: string): Error => {
  return unscriptedError(scenario, index, logPath) ?? new Error(`e2e scenario ${scenario.id}, step ${index} exited ${exit}: ${stderr.trim()}`);
};

/**
 * Pinned for every git call in the sandbox, the runner's own and the steps' alike: fixed commit identity and dates give
 * a commit made with the same content and parent one id on every run and host (the env, not the repo config, because a
 * host GIT_AUTHOR_* or GIT_COMMITTER_* outranks config), and the C locale keeps git's messages untranslated, both in
 * pinned stderr and in scripts that match git's text. The identity matches `withTempGitRepo`'s repo config.
 */
export const SANDBOX_GIT_ENV = {
  GIT_AUTHOR_NAME: 'campaign',
  GIT_AUTHOR_EMAIL: 'campaign@example.invalid',
  GIT_COMMITTER_NAME: 'campaign',
  GIT_COMMITTER_EMAIL: 'campaign@example.invalid',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  LC_ALL: 'C',
} as const;

const sandboxGitEnv = (): NodeJS.ProcessEnv => ({ ...cleanGitEnv(), ...SANDBOX_GIT_ENV });

/** `parent`'s tree with `files` written in, built in a throwaway index so the checkout's own index is never touched. */
const commitTree = (repoPath: string, parent: string, files: Record<string, string>): { sha: string } | { stderr: string } => {
  const index = path.join(repoPath, '.git', 'e2e-commit-index');
  const env = { ...sandboxGitEnv(), GIT_INDEX_FILE: index };
  const git = (args: string[], input?: string) => spawnSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', env, input });
  try {
    const read = git(['read-tree', parent]);
    if (read.status !== 0) return { stderr: read.stderr || `git read-tree ${parent} failed` };
    for (const [rel, content] of Object.entries(files)) {
      const blob = git(['hash-object', '-w', '--stdin'], content);
      if (blob.status !== 0) return { stderr: blob.stderr || `git hash-object failed for ${rel}` };
      const added = git(['update-index', '--add', '--cacheinfo', `100644,${blob.stdout.trim()},${rel}`]);
      if (added.status !== 0) return { stderr: added.stderr || `git update-index failed for ${rel}` };
    }
    const written = git(['write-tree']);
    return written.status === 0 ? { sha: written.stdout.trim() } : { stderr: written.stderr || 'git write-tree failed' };
  } finally {
    fs.rmSync(index, { force: true });
  }
};

/** Prints the new commit's sha on stdout; an invalid branch name or a failed git call is a non-zero status. */
export const runGitCommit = (repoPath: string, step: GitCommitStep): { status: number; stdout: string; stderr: string } => {
  const git = (args: string[]) => spawnSync('git', ['-C', repoPath, ...args], { encoding: 'utf8', env: sandboxGitEnv() });
  const fail = (ran: ReturnType<typeof git>, what: string) => ({ status: ran.status ?? 1, stdout: '', stderr: ran.stderr || `${what} failed` });
  const valid = git(['check-ref-format', '--branch', step.branch]);
  if (valid.status !== 0) return fail(valid, `${step.branch} is not a valid branch name;`);
  const ref = `refs/heads/${step.branch}`;
  if (git(['symbolic-ref', '--quiet', 'HEAD']).stdout.trim() === ref) {
    return { status: 1, stdout: '', stderr: `git_commit: ${step.branch} is the checked-out branch; commit to another branch\n` };
  }
  const parent = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0 ? ref : (step.from ?? 'HEAD');
  const tree = commitTree(repoPath, parent, step.files ?? {});
  if ('stderr' in tree) return { status: 1, stdout: '', stderr: tree.stderr };
  const commit = git(['commit-tree', tree.sha, '-p', parent, '-m', step.git_commit]);
  if (commit.status !== 0) return fail(commit, 'git commit-tree');
  const sha = commit.stdout.trim();
  const moved = git(['update-ref', ref, sha]);
  if (moved.status !== 0) return fail(moved, `git update-ref ${ref}`);
  return { status: 0, stdout: sha, stderr: '' };
};

/** Adds `origin` to the throwaway repo, so forge detection and web URLs see a known host. */
export const applyOrigin = (repoPath: string, url: string): void => {
  const added = spawnSync('git', ['-C', repoPath, 'remote', 'add', 'origin', url], { encoding: 'utf8', env: sandboxGitEnv() });
  if (added.status !== 0) throw new Error(`e2e: git remote add origin failed: ${(added.stderr ?? '').trim()}`);
};

/** Makes the `BARE_ORIGIN` repository inside the sandbox's `.git`, so its path is normalised with the sandbox's own. */
const createBareOrigin = (repoPath: string): void => {
  const bare = path.join(repoPath, '.git', 'e2e-origin.git');
  applyOrigin(repoPath, bare);
  for (const args of [['init', '--quiet', '--bare', bare], ['-C', repoPath, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main']]) {
    const ran = spawnSync('git', args, { encoding: 'utf8', env: sandboxGitEnv() });
    if (ran.status !== 0) throw new Error(`e2e: git ${args.join(' ')} failed: ${(ran.stderr ?? '').trim()}`);
  }
};

/** A step the producer finished with exit 0 can still have met an argv nobody scripted (it swallows forge errors): that fails the scenario too. */
export const assertNoUnscripted = (scenario: Scenario, index: number, logPath: string): void => {
  const error = unscriptedError(scenario, index, logPath);
  if (error) throw error;
};

/** The declared output files, parsed; a path that was not written fails the scenario naming it. */
const readOutputs = (scenario: Scenario, repoPath: string, lenient: boolean): Record<string, unknown> =>
  Object.fromEntries(
    (scenario.outputs ?? []).map((rel) => {
      const file = path.join(repoPath, rel);
      if (!fs.existsSync(file)) {
        if (lenient) return [rel, null];
        throw new Error(`e2e scenario ${scenario.id}: declared output ${rel} was not written`);
      }
      return [rel, readJsonFile(file, rel)];
    }),
  );

/**
 * `shimDir` is where the `gh` shim lives; a runner whose PATH would reach any other `gh` refuses to start.
 * `stub` names scripts whose steps exit as expected without running: the falsifiability proof's mutation. A stubbed
 * run records a failing later step instead of throwing, since what depended on the missing effect is the evidence.
 */
export async function runScenario(
  scenarioDir: string,
  options: { shimDir?: string; stepTimeoutMs?: number; stub?: ReadonlySet<string> } = {},
): Promise<ScenarioOutput> {
  const scenario = loadScenario(scenarioDir);
  const shimDir = options.shimDir ?? DEFAULT_SHIM_DIR;
  const stepTimeoutMs = options.stepTimeoutMs ?? STEP_TIMEOUT_MS;

  const lenient = options.stub !== undefined;

  return withTempGitRepo(`e2e-${scenario.id}-`, async (repoPath) => {
    const stateDir = fs.mkdtempSync(path.join(path.dirname(repoPath), 'e2e-forge-'));
    try {
      const statePath = path.join(stateDir, 'forge.json');
      const logPath = path.join(stateDir, 'forge-writes.jsonl');
      fs.copyFileSync(path.join(scenarioDir, 'seed', 'forge.json'), statePath);
      fs.cpSync(path.join(scenarioDir, 'seed', '.blackhole'), path.join(repoPath, '.blackhole'), { recursive: true });
      const seed = spawnSync('git', ['-C', repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'seed'], { encoding: 'utf8', env: sandboxGitEnv() });
      if (seed.status !== 0) throw new Error(`e2e: git seed commit failed: ${(seed.stderr ?? '').trim()}`);

      const {
        BLACKHOLE_OWNER_GH_TOKEN: _ownerToken,
        BLACKHOLE_OWNER_LOGIN: _ownerLogin,
        GH_TOKEN: _ghToken,
        GITHUB_TOKEN: _githubToken,
        UNHARNESSED_BIN: _unharnessedBin,
        ...hostEnv
      } = process.env;
      // Without `cleanGitEnv` a run inside a git hook hands the scripts the host's `GIT_DIR`, and they push there.
      const env = { ...cleanGitEnv(hostEnv), ...SANDBOX_GIT_ENV, PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ''}`, E2E_FORGE_STATE: statePath, E2E_FORGE_LOG: logPath };
      const bareOrigin = scenario.origin === BARE_ORIGIN;
      if (bareOrigin) createBareOrigin(repoPath);
      else if (scenario.origin) applyOrigin(repoPath, scenario.origin);
      const ctx: ForgeContext = bareOrigin ? { headSha: originHeadSha(repoPath), merge: originMerge(repoPath) } : {};
      for (const tool of ['gh', 'gt']) {
        const resolved = spawnSync('sh', ['-c', `command -v ${tool}`], { env, encoding: 'utf8' }).stdout.trim();
        if (resolved !== path.join(shimDir, tool)) {
          throw new Error(`e2e: ${tool} resolves to "${resolved || 'nothing'}", not ${path.join(shimDir, tool)}; refusing to run against a real forge`);
        }
      }

      const trace: TraceEntry[] = [];
      for (const [i, step] of scenario.steps.entries()) {
        const index = i + 1;
        if ('forge_event' in step) {
          const result = runForgeEvent(scenario, step, { statePath, logPath, repoPath, ctx });
          if (result.status !== 0 && !lenient) throw failure(scenario, index, result.status, result.stderr, logPath);
          trace.push({ step: index, kind: 'forge_event', name: step.forge_event, args: result.args, exit: 0, stdout: '' });
          continue;
        }
        if ('git_commit' in step) {
          const result = runGitCommit(repoPath, step);
          if (result.status !== 0 && !lenient) throw failure(scenario, index, result.status, result.stderr, logPath);
          trace.push({ step: index, kind: 'git_commit', name: step.branch, args: [step.git_commit, step.branch], exit: 0, stdout: result.stdout });
          continue;
        }
        const args = step.args ?? [];
        const expectedExit = step.expect_exit ?? 0;
        if (options.stub?.has(step.run)) {
          trace.push({ step: index, kind: 'run', name: step.run, args, exit: expectedExit, stdout: '' });
          continue;
        }
        const argv = args.map((arg) => arg.split(REPO_PLACEHOLDER).join(repoPath));
        const ran = spawnSync('bun', ['run', path.join(CHECKOUT_ROOT, 'scripts', `${step.run}.ts`), ...argv], {
          cwd: repoPath,
          env,
          encoding: 'utf8',
          timeout: stepTimeoutMs,
          killSignal: 'SIGKILL',
        });
        if ((ran.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
          throw new Error(`e2e scenario ${scenario.id}, step ${index} (${step.run}) did not exit within ${stepTimeoutMs} ms`);
        }
        const exit = ran.status ?? 1;
        if (!lenient) {
          if (exit !== expectedExit) throw failure(scenario, index, exit, ran.stderr, logPath);
          assertNoUnscripted(scenario, index, logPath);
        }
        trace.push({ step: index, kind: 'run', name: step.run, args, exit, stdout: ran.stdout, ...(exit === 0 ? {} : { stderr: ran.stderr }) });
      }

      const shas = new Map<string, number>();
      const clean = (text: string) => normalize(text, { repoPath, shas });
      const queuePath = path.join(repoPath, '.blackhole', 'queue.json');
      const queueText = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, 'utf8') : 'null';
      return {
        'queue.json': JSON.parse(clean(queueText)),
        'forge-writes.jsonl': readLog(logPath).map((row) => JSON.parse(clean(JSON.stringify(row))) as unknown),
        'trace.json': JSON.parse(clean(JSON.stringify(trace))),
        ...(scenario.outputs?.length ? { 'outputs.json': JSON.parse(clean(JSON.stringify(readOutputs(scenario, repoPath, lenient)))) as Record<string, unknown> } : {}),
      };
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
}
