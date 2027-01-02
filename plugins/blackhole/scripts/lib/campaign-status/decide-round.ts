import * as fs from 'fs';
import * as path from 'path';
import { checkStateWrite, type StateKind } from '../repo-state-kind.ts';
import { git, pushState, type PushResult } from '../state-branch.ts';
import { WEEK_HOURS } from '../pace-floor.ts';
import { formatMergeNextItem, mergeNextOrder, trunkFixIssues } from '../merge-next.ts';
import { when } from './budget.ts';
import { DECISIONS_FILE } from './record.ts';
import { PENDING_DECISIONS_FILE } from './pending-decisions.ts';
import { DONE_STATUSES, isSameRepoKey } from './queue.ts';
import { OWNER_GATE_UNCHECKED } from './owner-gate.ts';
import type { BudgetPanel, QueueIssue } from './types.ts';

// The decide round's report (`decision-parking.md` § Decide round): what ran since the last round,
// measured against the baseline that round recorded in `decide-baseline.json`, and the wake-ups the
// campaign re-arms for itself (`keep-awake.md` § Wake-ups). Pure: `scripts/campaign-record.ts` does the I/O.

/** `.blackhole/decide-baseline.json`: written by every `decide`, read by the next one. */
export const DECIDE_BASELINE_FILE = 'decide-baseline.json';

/**
 * What was true at the last decide round, so the next report can say what changed. `done` is null
 * when `queue.json` was absent then: nothing was measured, which is not "nothing was done".
 */
export type DecideBaseline = { at: string; done: number[] | null; weekly_pct: number | null };

/** A well-formed baseline, or null (absent, a hand edit, or a malformed file): the report then says "not measured". */
export function parseDecideBaseline(raw: unknown): DecideBaseline | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const b = raw as Record<string, unknown>;
  const atOk = typeof b.at === 'string' && !Number.isNaN(Date.parse(b.at));
  const doneOk = b.done === null || (Array.isArray(b.done) && b.done.every(Number.isInteger));
  const weeklyOk = b.weekly_pct === null || typeof b.weekly_pct === 'number';
  return atOk && doneOk && weeklyOk ? { at: b.at as string, done: b.done as number[] | null, weekly_pct: b.weekly_pct as number | null } : null;
}

/**
 * The baseline retired sleep mode left in `config.json` (`sleep_mode.since` + `sleep_mode.baseline`),
 * used once when no decide round has run yet, so a campaign that was away at the upgrade still gets
 * its away report on the first `decide`. A baseline with no `weekly_pct` reading still counts its
 * `done` issues: the missing reading only leaves the weekly delta unmeasured.
 */
export function legacySleepBaseline(config: unknown): DecideBaseline | null {
  const block = (config as { sleep_mode?: { since?: unknown; baseline?: { done?: unknown; weekly_pct?: unknown } } } | null)?.sleep_mode;
  if (!block?.baseline) return null;
  return parseDecideBaseline({ at: block.since, done: block.baseline.done, weekly_pct: block.baseline.weekly_pct ?? null });
}

/** Issue numbers whose queue status is done (`DONE_STATUSES`), ascending. */
export const doneIssues = (issues: Record<string, QueueIssue>): number[] =>
  Object.entries(issues)
    .filter(([n, i]) => isSameRepoKey(n) && DONE_STATUSES.includes(i.status ?? ''))
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);

/** Same interval as the routine check-in of an outstanding CI wait (`project-thread-mode.md` § Scheduling: routines). */
export const CI_CHECK_IN_MINUTES = 20;

export type WakeReason = 'ci-check-in' | 'five-hour-reset' | 'weekly-reset';
export type WakeUp = { at: string; reasons: WakeReason[]; refs: number[]; wake_peers: boolean };

const toMinute = (ms: number): string => new Date(Math.floor(ms / 60_000) * 60_000).toISOString();

/**
 * The wake-ups to keep armed, soonest first, one per minute: each future usage-window reset, and
 * one CI check-in for the PRs in flight. A manager (`usage_budget.coordination.role`) wakes its
 * peers on a reset, since a reset frees slots they wait for. A usage stop's own `wake_at` is not
 * listed: `phase-stop.md` § Usage stop arms exactly that one.
 */
export function planWakeUps(input: { budget: BudgetPanel; issues: Record<string, QueueIssue>; role: string; nowIso: string }): WakeUp[] {
  const now = Date.parse(input.nowIso);
  const raw: Array<{ ms: number; reason: WakeReason; refs: number[] }> = [];
  const ci = Object.entries(input.issues)
    .filter(([n, i]) => isSameRepoKey(n) && i.status === 'in-flight' && i.pr != null)
    .map(([n]) => Number(n))
    .sort((a, b) => a - b);
  if (ci.length) raw.push({ ms: now + CI_CHECK_IN_MINUTES * 60_000, reason: 'ci-check-in', refs: ci });
  const resets: Array<[string | null, WakeReason]> = [
    [input.budget.probed ? input.budget.five_hour_resets_at : null, 'five-hour-reset'],
    [input.budget.probed ? input.budget.resets_at : null, 'weekly-reset'],
  ];
  for (const [at, reason] of resets) if (at && Date.parse(at) > now) raw.push({ ms: Date.parse(at), reason, refs: [] });
  const byMinute = new Map<string, WakeUp>();
  for (const r of raw.sort((a, b) => a.ms - b.ms)) {
    const at = toMinute(r.ms);
    const w = byMinute.get(at) ?? { at, reasons: [], refs: [], wake_peers: false };
    w.reasons.push(r.reason);
    w.refs = [...new Set([...w.refs, ...r.refs])].sort((a, b) => a - b);
    w.wake_peers ||= input.role === 'manager' && r.reason !== 'ci-check-in';
    byMinute.set(at, w);
  }
  return [...byMinute.values()];
}

const list = (ns: number[]): string => ns.map((n) => `#${n}`).join(', ');
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function workDone(baseline: DecideBaseline | null, issues: Record<string, QueueIssue> | null): string {
  if (!baseline) return 'not measured — no earlier decide round';
  if (!baseline.done) return 'not measured — queue.json was absent at the last round';
  if (!issues) return 'not measured — queue.json not read';
  const before = new Set(baseline.done);
  const finished = doneIssues(issues).filter((n) => !before.has(n));
  return finished.length ? `${plural(finished.length, 'issue')} finished — ${list(finished)}` : 'none';
}

function openPrs(issues: Record<string, QueueIssue> | null): string {
  if (!issues) return 'queue.json not read';
  // Trunk-red base fixes merge first, as on the dashboard; issue bodies are not read here, so
  // cross-repo blockers are unknown and the line says so rather than showing them as clear.
  const { items, cycles } = mergeNextOrder(issues, trunkFixIssues(issues));
  const ordered = items.map((item, i) => `${i + 1}. ${formatMergeNextItem(item)}`);
  const loops = cycles.map((c) => `cycle, not ordered: ${list(c)}`);
  const all = [...ordered, ...loops];
  return all.length ? `${all.join('; ')} (cross-repo dependencies not read)` : 'none';
}

function budgetUsed(b: BudgetPanel, baseline: DecideBaseline | null): string {
  if (!b.probed) return `usage not probed — ${b.reason ?? 'no reading'}`;
  const parts: string[] = [];
  if (b.weekly_pct !== null) {
    const start = baseline?.weekly_pct;
    const points = typeof start === 'number' ? Number((b.weekly_pct - start).toFixed(2)) : null;
    const opened = b.resets_at === null ? Number.NaN : Date.parse(b.resets_at) - WEEK_HOURS * 3_600_000;
    const reset = points !== null && (points < 0 || Date.parse(baseline?.at ?? '') < opened);
    const since = points === null ? '' : reset ? ' (the weekly window was reset since the last round)' : ` (+${points} points since the last round)`;
    parts.push(`weekly ${b.weekly_pct}%${since}`);
  }
  if (b.five_hour_pct !== null) parts.push(`5-hour ${b.five_hour_pct}%`);
  return parts.join(', ') || 'no usage window read';
}

function waiting(pending: number, ownerGateUnchecked?: string): string {
  if (ownerGateUnchecked === undefined) return pending ? `${pending}, asked next` : 'none';
  return `${pending ? `${pending}, asked next` : 'none found'}; ${OWNER_GATE_UNCHECKED} (${ownerGateUnchecked})`;
}

/** The report printed ahead of the decide round: what ran since the last round, then the decisions waiting. */
export function buildDecideReport(input: {
  baseline: DecideBaseline | null;
  issues: Record<string, QueueIssue> | null;
  budget: BudgetPanel;
  pending: number;
  /** Designs no card asks about again, each with what comes next (`heldDesigns`). */
  held?: string[];
  /** Why the owner-gated PRs could not be read; absent when they were. */
  ownerGateUnchecked?: string;
}): string {
  return [
    '## Since the last decide round',
    '',
    input.baseline ? `- Last round: ${when(input.baseline.at)}.` : '- Last round: none recorded.',
    `- Issues finished: ${workDone(input.baseline, input.issues)}.`,
    `- Open PRs in merge order: ${openPrs(input.issues)}.`,
    `- Weekly points used: ${budgetUsed(input.budget, input.baseline)}.`,
    `- Decisions waiting for you: ${waiting(input.pending, input.ownerGateUnchecked)}.`,
    ...(input.held?.length ? [`- Designs not asked again: ${input.held.join('; ')}.`] : []),
    '',
  ].join('\n');
}

export type PublishStatus = 'pushed' | 'local' | 'unchanged' | 'none' | 'refused' | 'failed';
export type PublishResult = { status: PublishStatus; target: 'state-branch' | 'target-branch' | null; reason?: string };
export type PublishInput = {
  campaignDir: string;
  store: 'local' | 'branch';
  kind: StateKind;
  targetBranch: string;
  /** `decide_publish: "direct"`: a tracked-state repo opts into committing and pushing the decision files. */
  direct: boolean;
  message: string;
};
export type PublishDeps = {
  pushStateBranch: (repoRoot: string, message: string) => PushResult;
  /** Commits only `files` on the checked-out branch and pushes it to `origin/<branch>` fast-forward only; reached only on the `decide_publish: "direct"` opt-in, after `publishDecideState` has refused unpushed commits and a branch behind origin (the push sends every commit on HEAD). */
  commitAndPush: (repoRoot: string, branch: string, files: string[], message: string) => 'pushed' | 'unchanged';
  /** Read-only git command runner used by `publishDecideState`'s preconditions; defaults to `state-branch`'s `git`. */
  git?: (repoRoot: string, args: string[]) => string;
};

/** The real git calls; tests pass a fake or run these against a temp repository with a bare origin. */
export const systemPublishDeps: PublishDeps = {
  pushStateBranch: (repoRoot, message) => pushState(repoRoot, message),
  commitAndPush: (repoRoot, branch, files, message) => {
    if (git(repoRoot, ['status', '--porcelain', '--untracked-files=normal', '--', ...files]) === '') return 'unchanged';
    git(repoRoot, ['add', '--', ...files]);
    git(repoRoot, ['commit', '--only', '-m', message, '--', ...files]);
    git(repoRoot, ['push', 'origin', `HEAD:${branch}`]);
    return 'pushed';
  },
};

const parseCommitCount = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const count = Number(trimmed);
  return Number.isSafeInteger(count) ? count : null;
};

/**
 * Makes a decide-round write visible to the next fresh worktree: on `state_store: branch` it pushes
 * `blackhole/state` (`pushState`); on a tracked-state repo the default is `local` (files left in the
 * working tree for the consumer's checkpoint flow) and only the `decide_publish: "direct"` opt-in
 * commits the two decision files to the target branch, refusing when HEAD is another branch, origin
 * has newer commits, or HEAD carries unpushed commits. A local-state repo has no remote copy and
 * returns `none`. Never throws: the decision is already written, so a
 * refusal or a git failure is reported and nothing is rolled back.
 */
export function publishDecideState(input: PublishInput, deps: PublishDeps = systemPublishDeps): PublishResult {
  const repoRoot = path.dirname(input.campaignDir);
  if (path.basename(input.campaignDir) !== '.blackhole') return { status: 'none', target: null };
  if (input.store === 'branch') {
    try {
      const pushed = deps.pushStateBranch(repoRoot, input.message);
      return { status: pushed.status === 'pushed' ? 'pushed' : 'unchanged', target: 'state-branch' };
    } catch (error) {
      return { status: 'failed', target: 'state-branch', reason: error instanceof Error ? error.message : String(error) };
    }
  }
  if (input.kind !== 'tracked') return { status: 'none', target: null };
  const target = 'target-branch' as const;
  const runGit = deps.git ?? git;
  try {
    const files = [DECISIONS_FILE, PENDING_DECISIONS_FILE].map((f) => `.blackhole/${f}`).filter((f) => existsInRepo(repoRoot, f) && !isIgnored(repoRoot, f, runGit));
    if (files.length === 0) return { status: 'none', target: null };
    if (!input.direct) return { status: 'local', target };
    const head = runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (head !== input.targetBranch) return { status: 'refused', target, reason: `HEAD is ${head}, not the target branch ${input.targetBranch}` };
    const check = checkStateWrite({ repo: repoRoot, path: repoRoot, targetBranch: input.targetBranch, kind: 'tracked' });
    if (!check.ok) return { status: 'refused', target, reason: check.message };
    const aheadRaw = runGit(repoRoot, ['rev-list', '--count', `origin/${input.targetBranch}..HEAD`]);
    const ahead = parseCommitCount(aheadRaw);
    if (ahead === null) return { status: 'refused', target, reason: `cannot determine commits ahead of origin/${input.targetBranch} (unexpected rev-list output: ${JSON.stringify(aheadRaw)})` };
    if (ahead > 0) return { status: 'refused', target, reason: `HEAD has ${ahead} unpushed commit(s) ahead of origin/${input.targetBranch}; push or rebase them first` };
    const behindRaw = runGit(repoRoot, ['rev-list', '--count', `HEAD..origin/${input.targetBranch}`]);
    const behind = parseCommitCount(behindRaw);
    if (behind === null) return { status: 'refused', target, reason: `cannot determine commits behind origin/${input.targetBranch} (unexpected rev-list output: ${JSON.stringify(behindRaw)})` };
    if (behind > 0) return { status: 'refused', target, reason: `HEAD is ${behind} commit(s) behind origin/${input.targetBranch}; pull or fast-forward ${input.targetBranch} first` };
    return { status: deps.commitAndPush(repoRoot, input.targetBranch, files, input.message), target };
  } catch (error) {
    return { status: 'failed', target, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** True for an untracked file a gitignore rule covers: `git add` refuses it, and it is no state git carries. */
const isIgnored = (repoRoot: string, rel: string, runGit: (repoRoot: string, args: string[]) => string = git): boolean => {
  try {
    runGit(repoRoot, ['check-ignore', '-q', '--', rel]);
    return true;
  } catch {
    return false;
  }
};

const existsInRepo = (repoRoot: string, rel: string): boolean => fs.existsSync(path.join(repoRoot, rel));

/** The line `campaign-record.ts` appends after a decide-round write; empty for `none` and `unchanged`. */
export const publishLine = (r: PublishResult): string => {
  if (r.status === 'none' || r.status === 'unchanged') return '';
  if (r.status === 'local') return `State: local ${r.target}: left uncommitted; land it with your checkpoint PR`;
  return `State: ${r.status}${r.target ? ` ${r.target}` : ''}${r.reason ? `: ${r.reason}` : ''}`;
};
