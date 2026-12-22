import { createGitHubAdapter } from './lib/forge-adapter/index.ts';
import { parseFlags } from './lib/argv-flags.ts';
import * as fs from 'fs';
import { readJsonFile } from './lib/fs.ts';
import { ignoredChecksFromConfig, isIgnoredCheck } from './lib/merge-gate/ci-verdict.ts';
import { failingPaths, fingerprintLog, isPassingTestLine, stripLogPrefix, type TrunkRedFailure } from './lib/trunk-red.ts';


export type GhStep = {
  name: string;
  conclusion: string | null;
  number: number;
};

export type GhJob = {
  id: number;
  name: string;
  conclusion: string | null;
  run_id: number;
  steps?: GhStep[];
};

export type FailingJob = {
  id: number;
  name: string;
  conclusion: string;
  workflowName: string;
  runId: number;
};

export type StepLog = {
  jobId: number;
  jobName: string;
  stepName: string;
  log: string;
};

export type DiagnosisResult = {
  classification: 'genuine' | 'environment';
  failing_jobs: FailingJob[];
  step_logs: StepLog[];
  run_ids: number[];
  /** One entry per failing step log: input for `classifyTrunkRed` across PRs. */
  failing_checks: TrunkRedFailure[];
};

export type GhRunner = {
  getPrHeadSha: (pr: number, repo: string) => Promise<string>;
  listWorkflowRuns: (sha: string, repo: string) => Promise<
    { id: number; name: string; head_sha: string; conclusion: string | null }[]
  >;
  listJobs: (runId: number, repo: string) => Promise<GhJob[]>;
  getJobLog: (jobId: number, repo: string) => Promise<string>;
  getFailedRunLog: (runId: number, repo: string) => Promise<string>;
};

export const ENVIRONMENT_PATTERNS: { id: string; pattern: RegExp }[] = [
  { id: 'disk-oom', pattern: /no space left on device|ENOMEM|out of memory|\bOOM\b/i },
  {
    id: 'network-timeout',
    pattern: /ETIMEDOUT|ECONNRESET|registry timeout|network timeout|i\/o timeout/i,
  },
  {
    id: 'runner-setup',
    pattern: /Error setting up runner|runner .+ not found|setup-node.*failed|npm ERR! code/i,
  },
];

const LOG_FALLBACK_TAIL = 200;


export function passesContextCheck(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^(#|\/\/)/.test(trimmed)) return false;
  if (/^(example|fixture):/i.test(trimmed)) return false;
  if (/^\s*["'`].*["'`]\s*$/.test(trimmed)) return false;
  return true;
}

export function pickFailedStep(steps: GhStep[]): GhStep | null {
  const failed = steps.filter((step) => step.conclusion === 'failure');
  if (failed.length === 0) return null;
  return failed[0];
}

/** A step-header group (`##[group]Run …`) or the post-job cleanup marker: where the previous step's output ends. */
const NEXT_STEP = /^(?:##\[group\]Run |Post job cleanup\.)/;

const STEP_FAILED = /^##\[error\]Process completed with exit code/;

/**
 * Where the failed step starts. GitHub heads a step with its command, so a step that has its own `name:` is not
 * found by that name; it is then the one whose output ends in the first `STEP_FAILED` line. -1 when neither is there.
 */
function stepStart(bare: string[], stepName: string): number {
  const named = bare.findIndex((l) => l.startsWith('##[group]') && l.includes(stepName));
  if (named >= 0) return named;
  const failed = bare.findIndex((l) => STEP_FAILED.test(l));
  return failed < 0 ? -1 : bare.findLastIndex((l, i) => i < failed && l.startsWith('##[group]Run '));
}

/**
 * The failed step's slice of a job log: its `##[group]` header (with the echoed preamble), plus the output GitHub logs
 * after `##[endgroup]`, up to the next step. Falls back to the log tail when the step's start is not found.
 */
export function isolateStepLog(fullLog: string, stepName: string): string {
  const lines = fullLog.split('\n');
  const bare = lines.map(stripLogPrefix);
  const start = stepStart(bare, stepName);
  if (start >= 0) {
    const next = bare.findIndex((l, i) => i > start && NEXT_STEP.test(l));
    const chunk = lines.slice(start, next < 0 ? lines.length : next).join('\n').trim();
    if (chunk) return chunk;
  }
  return lines.slice(-LOG_FALLBACK_TAIL).join('\n').trim();
}

/** Failed jobs, minus those matching the campaign's `merge_ready.ignored_checks` patterns. */
export function listFailingJobs(jobs: GhJob[], ignoredChecks: readonly string[] = []): GhJob[] {
  return jobs.filter(
    (job) => job.conclusion === 'failure' && !isIgnoredCheck(job.name, ignoredChecks),
  );
}

export function classifyStepLogs(stepLogs: StepLog[]): 'genuine' | 'environment' {
  for (const step of stepLogs) {
    for (const line of step.log.split('\n')) {
      if (!passesContextCheck(line) || isPassingTestLine(line)) continue;
      for (const { pattern } of ENVIRONMENT_PATTERNS) {
        if (pattern.test(line)) return 'environment';
      }
    }
  }
  return 'genuine';
}

/** Classifier input: one entry per failing step with a usable fingerprint; paths come from the failure's own log window. */
export function toFailingChecks(stepLogs: StepLog[]): TrunkRedFailure[] {
  return stepLogs
    .map((step) => ({
      check: step.jobName,
      fingerprint: fingerprintLog(step.log),
      failingPaths: failingPaths(step.log),
    }))
    .filter((f) => f.fingerprint !== '');
}

export function createGhRunner(repo?: string): GhRunner {
  const adapter = createGitHubAdapter(repo ?? '');
  return {
    async getPrHeadSha(pr, repoName) {
      const gh = repoName ? createGitHubAdapter(repoName) : adapter;
      return gh.getPrHeadSha(pr);
    },
    async listWorkflowRuns(sha, repoName) {
      const gh = repoName ? createGitHubAdapter(repoName) : adapter;
      return gh.listWorkflowRuns(sha);
    },
    async listJobs(runId, repoName) {
      const gh = repoName ? createGitHubAdapter(repoName) : adapter;
      return gh.listWorkflowJobs(runId);
    },
    async getJobLog(jobId, repoName) {
      const gh = repoName ? createGitHubAdapter(repoName) : adapter;
      return gh.getJobLog(jobId);
    },
    async getFailedRunLog(runId, repoName) {
      const gh = repoName ? createGitHubAdapter(repoName) : adapter;
      return gh.getFailedRunLog(runId);
    },
  };
}

async function fetchStepLog(
  job: GhJob,
  repo: string,
  runner: GhRunner,
  notes: string[],
): Promise<StepLog | null> {
  const failedStep = pickFailedStep(job.steps ?? []);
  const stepName = failedStep?.name ?? job.name;

  try {
    const fullLog = await runner.getJobLog(job.id, repo);
    const isolated = isolateStepLog(fullLog, stepName);
    if (isolated) {
      return { jobId: job.id, jobName: job.name, stepName, log: isolated };
    }
  } catch {
    // fall through to run-level failed log
  }

  notes.push(
    `step-log fallback: using gh run view --log-failed for job ${job.id} (${job.name})`,
  );
  const fallbackLog = await runner.getFailedRunLog(job.run_id, repo);
  const lines = fallbackLog.split('\n').slice(-LOG_FALLBACK_TAIL);
  return {
    jobId: job.id,
    jobName: job.name,
    stepName,
    log: lines.join('\n').trim(),
  };
}

export async function diagnoseCi(
  pr: number,
  repo: string,
  runner: GhRunner = createGhRunner(),
  ignoredChecks: readonly string[] = [],
): Promise<DiagnosisResult> {
  const notes: string[] = [];
  const headSha = await runner.getPrHeadSha(pr, repo);
  const runs = await runner.listWorkflowRuns(headSha, repo);
  const failedRuns = runs.filter((run) => run.conclusion === 'failure');
  const runIds = [...new Set(failedRuns.map((run) => run.id))];

  const failingJobs: FailingJob[] = [];
  const stepLogs: StepLog[] = [];

  for (const run of failedRuns) {
    const jobs = await runner.listJobs(run.id, repo);
    for (const job of listFailingJobs(jobs, ignoredChecks)) {
      failingJobs.push({
        id: job.id,
        name: job.name,
        conclusion: job.conclusion ?? 'failure',
        workflowName: run.name,
        runId: run.id,
      });
      const stepLog = await fetchStepLog(job, repo, runner, notes);
      if (stepLog) stepLogs.push(stepLog);
    }
  }

  if (notes.length > 0) {
    for (const note of notes) {
      console.error(note);
    }
  }

  return {
    classification: classifyStepLogs(stepLogs),
    failing_jobs: failingJobs,
    step_logs: stepLogs,
    run_ids: runIds,
    failing_checks: toFailingChecks(stepLogs),
  };
}

function parseArgs(argv: string[]): { pr: number; repo: string } {
  const flags = parseFlags(argv);
  const pr = typeof flags.pr === 'string' ? Number(flags.pr) : null;
  let repo = typeof flags.repo === 'string' ? flags.repo : '';

  if (!pr || Number.isNaN(pr)) {
    console.error('Usage: bun run scripts/ci-diagnosis.ts --pr <n> [--repo owner/name]');
    process.exit(1);
  }

  if (!repo) {
    try {
      repo = createGitHubAdapter('').resolveDefaultRepo();
    } catch {
      console.error('Could not resolve default repo; pass --repo owner/name');
      process.exit(1);
    }
  }

  return { pr, repo };
}

async function main() {
  const { pr, repo } = parseArgs(process.argv.slice(2));
  const configPath = '.blackhole/config.json';
  const ignoredChecks = fs.existsSync(configPath)
    ? ignoredChecksFromConfig(readJsonFile(configPath, configPath) as Record<string, unknown>)
    : [];
  const result = await diagnoseCi(pr, repo, undefined, ignoredChecks);
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
