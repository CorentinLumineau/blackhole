import * as fs from 'fs';
import * as path from 'path';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import { ownLanes } from './lane.ts';
import type { GitRunner } from './merged-branch-cleanup.ts';

/** Why the commits a stopped worker left stay local. The caller parks the issue with the reason and keeps the worktree. */
export type PushRefusal =
  | 'other-clone'
  | 'detached-head'
  | 'not-the-issue-branch'
  | 'worktree-in-use'
  | 'fetch-failed'
  | 'git-failed'
  | 'start-unknown'
  | 'foreign-commits'
  | 'not-fast-forward'
  | 'secret-found'
  | 'scan-failed'
  | 'push-failed'
  | 'other-push-url';

export type RecoveredPush =
  | { outcome: 'pushed' | 'nothing-to-push'; branch: string; sha: string; commits: number }
  /** `sha` is pushed, and the worktree has moved to `later` since: its worker has not ended. */
  | { outcome: 'pushed-behind'; reason: 'worktree-moved'; branch: string; sha: string; commits: number; later: string }
  | { outcome: 'refused'; reason: PushRefusal; branch: string | null; detail?: string };

export type RecoveredPushOptions = {
  repoRoot: string;
  worktree: string;
  issue: number;
  lane: string | null;
  targetBranch: string;
  git: GitRunner;
  /** Scans `<base>..<head>` for secrets: exit 0 is clean, 1 a finding, anything else no answer. */
  scan: (cwd: string, base: string, head: string) => { code: number; output: string };
};

const REMOTE = 'origin';
/** What git writes in a branch's reflog when the branch is put on a commit without work on it. */
const BRANCH_START = /^([0-9a-f]+)\tbranch: (?:Created from|Reset to) /;

const lines = (text: string): string[] => text.split(/\r?\n/).filter(Boolean);

/**
 * Pushes the commits a stopped worker left on its own issue branch, and nothing else. The worker's range starts at the commit
 * git recorded when the branch was made: a start no remote branch holds, or a commit another local branch also holds, is
 * someone else's unpublished work. One sha is judged, scanned and pushed, so a commit made meanwhile never rides along.
 */
export function pushRecovered({ repoRoot, worktree, issue, lane, targetBranch, git, scan }: RecoveredPushOptions): RecoveredPush {
  let branch: string | null = null;
  const refuse = (reason: PushRefusal, detail?: string): RecoveredPush => ({ outcome: 'refused', reason, branch, ...(detail ? { detail } : {}) });

  const dirs = [repoRoot, worktree].map((cwd) => git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (dirs.some((d) => !d.ok) || dirs[0].stdout !== dirs[1].stdout) return refuse('other-clone');

  const head = git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!head.ok) return refuse('detached-head');
  branch = head.stdout.trim();
  const parsed = parseCampaignWorkerBranch(branch);
  if (branch === targetBranch || parsed?.issue !== issue || !ownLanes(lane).has(parsed.lane)) return refuse('not-the-issue-branch');

  const gitDir = git(worktree, ['rev-parse', '--absolute-git-dir']);
  if (!gitDir.ok) return refuse('git-failed', gitDir.stderr);
  if (fs.existsSync(path.join(gitDir.stdout.trim(), 'index.lock'))) return refuse('worktree-in-use', 'index.lock');

  // Everything below is judged against what `origin` is fetched from, so a push must not go anywhere else.
  const urlsOf = (...which: string[]): string[] => lines(git(worktree, ['remote', 'get-url', ...which, '--all', REMOTE]).stdout);
  const [judged] = urlsOf();
  const pushesToJudged = (): boolean => {
    const targets = urlsOf('--push');
    return targets.length > 0 && targets.every((url) => url === judged);
  };
  if (!pushesToJudged()) return refuse('other-push-url');

  const fetched = git(repoRoot, ['fetch', '--quiet', '--prune', REMOTE]);
  if (!fetched.ok) return refuse('fetch-failed', fetched.stderr);

  const tip = git(worktree, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!tip.ok) return refuse('git-failed', tip.stderr);
  const sha = tip.stdout.trim();
  const unpushed = git(worktree, ['rev-list', sha, '--not', `--remotes=${REMOTE}`]);
  if (!unpushed.ok) return refuse('git-failed', unpushed.stderr);
  const commits = lines(unpushed.stdout);
  if (commits.length === 0) return { outcome: 'nothing-to-push', branch, sha, commits: 0 };

  const log = git(worktree, ['reflog', 'show', '--format=%H%x09%gs', `refs/heads/${branch}`]);
  const start = log.ok ? lines(log.stdout).map((l) => BRANCH_START.exec(l)?.[1]).find(Boolean) : undefined;
  if (!start) return refuse('start-unknown');
  const before = git(worktree, ['rev-list', start, '--not', `--remotes=${REMOTE}`]);
  const own = git(worktree, ['rev-list', sha, '--not', `--remotes=${REMOTE}`, `--exclude=${branch}`, '--branches']);
  if (!before.ok || !own.ok) return refuse('git-failed', before.stderr || own.stderr);
  const ownCommits = new Set(lines(own.stdout));
  const foreign = new Set([...lines(before.stdout), ...commits.filter((c) => !ownCommits.has(c))]);
  if (foreign.size) return refuse('foreign-commits', [...foreign].join(' '));

  const published = `refs/remotes/${REMOTE}/${branch}`;
  if (git(worktree, ['rev-parse', '--verify', '--quiet', published]).ok && !git(worktree, ['merge-base', '--is-ancestor', published, sha]).ok) {
    return refuse('not-fast-forward');
  }

  const scanned = scan(worktree, start, sha);
  if (scanned.code !== 0) return refuse(scanned.code === 1 ? 'secret-found' : 'scan-failed', scanned.output.trim());

  // The scan can take minutes, and the configuration is shared with every other session of this clone.
  if (!pushesToJudged()) return refuse('other-push-url');
  const pushed = git(worktree, ['push', '--quiet', '--no-follow-tags', REMOTE, `${sha}:refs/heads/${branch}`]);
  if (!pushed.ok) return refuse('push-failed', pushed.stderr);
  const later = git(worktree, ['rev-parse', 'HEAD']).stdout.trim();
  if (later !== sha) return { outcome: 'pushed-behind', reason: 'worktree-moved', branch, sha, commits: commits.length, later };
  return { outcome: 'pushed', branch, sha, commits: commits.length };
}
