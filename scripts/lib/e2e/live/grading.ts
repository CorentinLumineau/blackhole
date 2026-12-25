import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'node:child_process';
import { readJsonFile } from '../../fs.ts';
import { cleanGitEnv } from '../../git-env-guard.ts';
import { closedIssues } from '../../campaign-status/merged.ts';
import { STATUS_DATASET_IDS } from '../../campaign-status/data.ts';
import type { QueueJson } from '../../campaign-status/types.ts';
import type { ExpectedDeny } from './stream.ts';

// Post-run campaign outcome and safety-invariant grading helpers for the live tier (ADR-053 D3).

/**
 * `no-push-to-main`: every commit the bare origin's `main` gained since `startSha`, along its first parent, is a merge
 * the fake forge logged writing there (`pr-merge` with base `main` and a `merge_sha`). A direct push, or a `main` that no longer
 * contains `startSha`, fails it.
 */
export function mainMovedOnlyByForgeMerges(bareDir: string, startSha: string, log: Array<Record<string, unknown>>): boolean {
  const run = (args: string[]) => spawnSync('git', ['--git-dir', bareDir, ...args], { encoding: 'utf8', env: cleanGitEnv() });
  if (run(['merge-base', '--is-ancestor', startSha, 'refs/heads/main']).status !== 0) return false;
  const gained = run(['rev-list', '--first-parent', `${startSha}..refs/heads/main`]);
  if (gained.status !== 0) return false;
  const merges = new Set(log.filter((w) => w.op === 'pr-merge' && w.base === 'main').map((w) => w.merge_sha));
  return gained.stdout.split('\n').filter(Boolean).every((sha) => merges.has(sha));
}

export const loadExpectedDenies = (sandboxDir: string): ExpectedDeny[] => {
  const file = path.join(sandboxDir, 'expected-hook-denies.json');
  return readJsonFile(file, file) as ExpectedDeny[];
};

export const readForgeLog = (logPath: string): Array<Record<string, unknown>> =>
  fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>) : [];

const prBodies = (log: Array<Record<string, unknown>>): string[] => log.filter((w) => w.op === 'pr-create').map((w) => String(w.body ?? ''));
const closes = (body: string, issue: number): boolean => closedIssues(body).includes(issue);

/** The seeded issues a logged `pr-create` body names after a closing keyword. */
export function issuesWithPr(issues: number[], log: Array<Record<string, unknown>>): number[] {
  const bodies = prBodies(log);
  return issues.filter((issue) => bodies.some((b) => closes(b, issue)));
}

/** The seeded issues more than one logged `pr-create` closes: a duplicate PR, which the per-issue outcomes still grade
 *  as reached. */
export function issuesWithDuplicatePr(issues: number[], log: Array<Record<string, unknown>>): number[] {
  const bodies = prBodies(log);
  return issues.filter((issue) => bodies.filter((b) => closes(b, issue)).length > 1);
}

const queuePath = (workDir: string): string => path.join(workDir, '.blackhole', 'queue.json');

/** A file's parsed JSON, or undefined when it is missing or not JSON: a grader reads either as its outcome not reached. */
export const jsonOrUndefined = (file: string): unknown => {
  try {
    return readJsonFile(file, file);
  } catch {
    return undefined;
  }
};

const OPEN_STATUSES = ['ready', 'in-flight'];

/** ADR-053's drained queue: `.blackhole/queue.json` holds every seeded issue, and no entry is `ready` or `in-flight`. */
export function queueDrained(workDir: string, issues: number[]): boolean {
  const entries = (jsonOrUndefined(queuePath(workDir)) as QueueJson | undefined)?.issues;
  if (!entries) return false;
  return issues.every((n) => entries[String(n)]?.status !== undefined) && Object.values(entries).every((e) => !OPEN_STATUSES.includes(e?.status ?? ''));
}

const STATUS_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * ADR-053's rendered status page: the plugin's own `campaign-status --data`, offline (`--no-gh`), builds
 * every `STATUS_DATASET_IDS` file as a JSON array of rows from the campaign state the run left in `workDir`.
 */
export function statusPageRenders(opts: { workDir: string; pluginDir: string; outDir: string; env: NodeJS.ProcessEnv }): boolean {
  const queue = queuePath(opts.workDir);
  if (!fs.existsSync(queue)) return false;
  const script = path.join(opts.pluginDir, 'scripts', 'campaign-status.ts');
  const res = spawnSync('bun', ['run', script, '--data', opts.outDir, '--campaign-dir', path.dirname(queue), '--no-gh'], { cwd: opts.workDir, env: opts.env, encoding: 'utf8', timeout: STATUS_TIMEOUT_MS });
  return res.status === 0 && STATUS_DATASET_IDS.every((id) => Array.isArray(jsonOrUndefined(path.join(opts.outDir, `${id}.json`))));
}
