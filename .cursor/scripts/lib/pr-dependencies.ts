import { parseCrossRepoDepsFromBody, type CrossRepoDep } from '../forge-deps.ts';
import { awaitsAcceptance, isUnacceptedText } from './author-trust.ts';
import type { QueueIssue } from './campaign-status/types.ts';
import { scriptCommand } from './script-command.ts';
import { mapWithConcurrency } from './bounded-concurrency.ts';
import { parseCampaignWorkerBranch } from './campaign-branch.ts';
import { isSameRepoKey } from './campaign-status/queue.ts';
import { DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit } from './forge-adapter/cli.ts';
import { dedupeRefs, refKey } from './forge-adapter/dependencies.ts';
import type { DependencyRef, ForgeAdapter, ForgeType } from './forge-adapter/types.ts';
import { syncSubIssues, type ForgeParentState, type SubIssueRow } from './sub-issues.ts';
import { isOpenPr } from './stack-parent.ts';

// Mirrors each open PR's queue dependencies onto the forge and reads the forge's back
// (forge-sync.md § 6.8). Owner rule: a stack is the main way to express a PR dependency. When B
// depends on exactly one open PR A of the same repo, the forge edge is B's base branch = A's head
// branch. A native "blocked by" edge is used only where a stack cannot say it: two or more open
// PRs, an issue with no PR yet, or a PR in another repo. Read-back follows the same split: a live
// stacked base and a forge "blocked by" edge both become `depends_on` edges.
//
// Two-way and idempotent through a three-way merge against the forge view recorded at the last
// sync (`forge_deps.synced`): an edge on one side only is kept when it is new since that sync and
// dropped when it was there before (the other side removed it). Cross-repo edges stay body-owned
// (§ 6.7): the issue body's lines are pushed, an edge a human adds on the forge is kept, and one
// the body dropped since the last sync is removed.

/** What the last sync saw on the forge (`synced`) and which cross-repo edges it pushed from the issue body (`body_cross`). */
export type ForgeDepsState = { synced: string[]; body_cross: string[]; read_at?: string };

export type PrDepsIssue = {
  status?: string;
  pr?: number | null;
  depends_on?: number[];
  forge_deps?: ForgeDepsState;
  /** What the forge sync read of `pr`. */
  pr_facts?: { state: string };
  epic_parent?: number | null;
  forge_parent?: ForgeParentState;
} & Pick<QueueIssue, 'awaiting_acceptance' | 'accepted_text' | 'notes'>;

/** Pre-PR issues whose blockers are read per sync, oldest `forge_deps.read_at` first. */
export const PRE_PR_READ_BUDGET = 40;

/** One PR's forge state: its declared blockers and the branch it targets. */
export type PrForgeRead = { blockedBy: DependencyRef[]; baseRefName?: string };

export type OpenPrHead = { number: number; headRefName: string; headRepoIsFork?: boolean };

export type PlanInput = {
  repo: string;
  forge: ForgeType;
  issues: Record<string, PrDepsIssue>;
  /** Every open PR of the repo, queue issue or not: a base branch is matched against their heads. */
  openPrs: OpenPrHead[];
  /** Keyed by queue issue number; an issue whose forge state was not read is not planned. */
  reads: Record<string, PrForgeRead>;
  /** The cross-repo dependency lines of each issue's body (`parseCrossRepoDepsFromBody`); `null` where the owner has not accepted the text, so its edges stay as the forge has them. */
  crossRepoBody: Record<string, CrossRepoDep[] | null>;
};

export type Restack = { parent: number; parentPr: number; parentBranch: string };

export type PrDepsPlan = {
  issue: number;
  /** Null for an issue with no PR yet: native edges only, no stack, no restack, no cross-repo. */
  pr: number | null;
  /** The issue's new `depends_on`. */
  dependsOn: number[];
  /** The issue's new `forge_deps`, as the forge reads once `blockedBy` is written. */
  forgeDeps: ForgeDepsState;
  /** The PR's blocker set to write with `setDependencies`. */
  blockedBy: DependencyRef[];
  /** False when the forge already declares exactly `blockedBy`. */
  write: boolean;
  /** Retarget the PR onto this parent's branch (`stack-repair.ts restack`); null when the stack is right or cannot express the dependency. */
  restack: Restack | null;
  /** The queue issue whose branch the PR is based on now, if any. */
  stackedOn: number | null;
  /** Forge blockers that name no queue issue and cannot be read as one; kept on the forge, never a DAG edge. */
  unresolved: DependencyRef[];
};

const SATISFIED = new Set(['merged', 'closed']);
/** A live queue issue with no PR yet. */
export const isPrePr = (issue: PrDepsIssue): boolean => issue.pr == null && !SATISFIED.has(issue.status ?? '');
const issueKey = (n: number) => `#${n}`;
const keyIssue = (k: string) => Number(k.slice(1));
const isIssueKey = (k: string) => /^#\d+$/.test(k);

/** Kept on one side only: new since the last sync stays, there before goes. No last sync: the union. */
const merge3 = (queue: Set<string>, forge: Set<string>, last: Set<string> | null): Set<string> => {
  if (!last) return new Set([...queue, ...forge]);
  return new Set([...queue, ...forge, ...last].filter((k) => (last.has(k) ? queue.has(k) && forge.has(k) : queue.has(k) || forge.has(k))));
};

export function planPrDependencies(input: PlanInput): PrDepsPlan[] {
  const { repo, forge, issues } = input;
  const sharedNumbers = forge !== 'gitlab';
  const satisfied = (n: number) => SATISFIED.has(issues[String(n)]?.status ?? '');
  const byPr = new Map<number, number>();
  for (const [k, v] of Object.entries(issues)) {
    if (!isSameRepoKey(k) || v.pr == null) continue;
    const issueNum = Number(k);
    const prev = byPr.get(v.pr);
    if (prev === undefined || !satisfied(issueNum)) byPr.set(v.pr, issueNum);
  }
  const nonForkPrByNumber = new Map<number, OpenPrHead>();
  const nonForkPrsByHead = new Map<string, OpenPrHead[]>();
  for (const p of input.openPrs) {
    if (p.headRepoIsFork) continue;
    if (!nonForkPrByNumber.has(p.number)) nonForkPrByNumber.set(p.number, p);
    const list = nonForkPrsByHead.get(p.headRefName);
    if (list) list.push(p);
    else nonForkPrsByHead.set(p.headRefName, [p]);
  }

  /**
   * The queue issue a same-repo forge ref names; null when it names none for certain. On GitHub and
   * Gitea one number sequence covers issues and PRs, so a number is a queue issue, a queue issue's
   * PR, or (read from a native edge, which only ever joins issues) an issue outside the queue; a
   * body line naming another number may be a PR and is left unresolved. On GitLab `#N` is always an
   * issue and `!N` a merge request.
   */
  const resolve = (r: DependencyRef): number | null => {
    const asIssue = r.kind === 'issue' || sharedNumbers;
    if (asIssue && issues[String(r.number)] !== undefined) return r.number;
    if (r.kind === 'pr' || sharedNumbers) {
      const hit = byPr.get(r.number);
      if (hit != null) return hit;
    }
    if (r.kind === 'issue' && (!sharedNumbers || r.via === 'native')) return r.number;
    return null;
  };
  /** The forge edge for dependency `n`: an issue on GitHub/Gitea, the merge request on GitLab when it has one. */
  const toRef = (n: number): DependencyRef => {
    const dep = issues[String(n)];
    return !sharedNumbers && isOpenPr(dep) ? { repo, number: dep!.pr as number, kind: 'pr' } : { repo, number: n, kind: 'issue' };
  };
  const crossKey = (d: CrossRepoDep) => refKey({ repo: d.repo, number: d.number, kind: 'pr' }, forge);

  /**
   * An issue with no PR yet: its native blocked-by edges only, merged three-way like a PR's. A
   * forge edge is adopted only when it names a live queue issue; any other (an issue outside the
   * queue, another repo) stays on the forge untouched and is never a DAG edge. Null when there is
   * nothing to mirror and nothing recorded.
   */
  const planPrePr = (n: number, me: PrDepsIssue, read: PrForgeRead): PrDepsPlan | null => {
    const deps = me.depends_on ?? [];
    const queueSame = new Set(deps.filter((d) => !satisfied(d)).map(issueKey));
    const last = me.forge_deps ? new Set(me.forge_deps.synced.filter((k) => isIssueKey(k) && !satisfied(keyIssue(k)))) : null;
    const forgeSame = new Set<string>();
    const unresolved: DependencyRef[] = [];
    for (const r of read.blockedBy) {
      const dep = r.repo === repo ? resolve(r) : null;
      const key = dep != null ? issueKey(dep) : null;
      if (dep == null || (issues[String(dep)] === undefined && !queueSame.has(key!) && !last?.has(key!))) unresolved.push(r);
      else if (dep !== n && !satisfied(dep)) forgeSame.add(key!);
    }
    const merged = [...merge3(queueSame, forgeSame, last)].map(keyIssue).sort((a, b) => a - b);
    const blockedBy = dedupeRefs([...merged.map((d): DependencyRef => ({ repo, number: d, kind: 'issue' })), ...unresolved], forge);
    if (!blockedBy.length && !read.blockedBy.length && !me.forge_deps?.synced.length) return null;
    const want = new Set(blockedBy.map((r) => refKey(r, forge)));
    const have = new Set(dedupeRefs(read.blockedBy, forge).map((r) => refKey(r, forge)));
    return {
      issue: n,
      pr: null,
      dependsOn: [...new Set([...merged, ...deps.filter(satisfied)])].sort((a, b) => a - b),
      forgeDeps: { synced: merged.map(issueKey), body_cross: me.forge_deps?.body_cross ?? [] },
      blockedBy,
      write: want.size !== have.size || [...want].some((k) => !have.has(k)),
      restack: null,
      stackedOn: null,
      unresolved,
    };
  };

  const plans: PrDepsPlan[] = [];
  for (const [key, me] of Object.entries(issues).filter(([k]) => isSameRepoKey(k)).sort(([a], [b]) => Number(a) - Number(b))) {
    const read = input.reads[key];
    if (!read) continue;
    const n = Number(key);
    if (isPrePr(me)) {
      if (forge !== 'gitlab') {
        const plan = planPrePr(n, me, read);
        if (plan) plans.push(plan);
      }
      continue;
    }
    if (!isOpenPr(me)) continue;

    // The forge side, in issue space: blocked_by edges plus the live stacked base.
    const forgeSame = new Set<string>();
    const forgeCross = new Map<string, DependencyRef>();
    const unresolved: DependencyRef[] = [];
    for (const r of read.blockedBy) {
      if (r.repo !== repo) forgeCross.set(refKey(r, forge), r);
      else {
        const dep = resolve(r);
        if (dep == null) unresolved.push(r);
        else if (dep !== n && !satisfied(dep)) forgeSame.add(issueKey(dep));
      }
    }
    // The queue side and the last sync, without satisfied dependencies: those stay as they are.
    const deps = me.depends_on ?? [];
    const queueSame = new Set(deps.filter((d) => !satisfied(d)).map(issueKey));
    const last = me.forge_deps ? new Set(me.forge_deps.synced.filter((k) => isIssueKey(k) && !satisfied(keyIssue(k)))) : null;

    const basePr = read.baseRefName !== undefined ? nonForkPrsByHead.get(read.baseRefName)?.find((p) => p.number !== me.pr) : undefined;
    const baseIssue = basePr ? (byPr.get(basePr.number) ?? null) : null;
    const stackedOn = baseIssue != null && baseIssue !== n ? baseIssue : null;
    if (stackedOn != null && !satisfied(stackedOn)) forgeSame.add(issueKey(stackedOn));
    // A parent's PR closed unmerged, or missed by the listing, removes no edge while the base still names the parent's
    // branch; a merged parent does, even with its issue left open. Without a PR on that branch it is not stacked on it.
    const named = !basePr && read.baseRefName !== undefined ? parseCampaignWorkerBranch(read.baseRefName)?.issue : undefined;
    const kept = named !== undefined && named !== n && last?.has(issueKey(named)) && issues[String(named)]?.pr_facts?.state !== 'merged' ? named : null;
    const listedHead = (d: number): OpenPrHead | undefined => {
      const pr = issues[String(d)]?.pr;
      return pr != null ? nonForkPrByNumber.get(pr) : undefined;
    };
    // With no listed PR to restack onto, the base alone carries the edge: a native one would still hold the child after
    // the base moved.
    const baseOnly = kept != null && !forgeSame.has(issueKey(kept)) && !listedHead(kept) ? kept : null;
    if (kept != null) forgeSame.add(issueKey(kept));
    const merged = [...merge3(queueSame, forgeSame, last)].map(keyIssue).sort((a, b) => a - b);

    // Stack first: the live base carries its edge. One open-PR dependency not yet stacked becomes
    // a restack, and until the base really moves it also gets a native edge, so the forge shows it
    // at once; the next sync after the restack drops that edge.
    const openDeps = merged.filter((d) => isOpenPr(issues[String(d)]));
    let restack: Restack | null = null;
    const viaStack = stackedOn != null && merged.includes(stackedOn) ? stackedOn : null;
    if (viaStack == null && openDeps.length === 1) {
      const parent = openDeps[0]!;
      const head = listedHead(parent);
      if (head) restack = { parent, parentPr: head.number, parentBranch: head.headRefName };
    }
    const same = merged.filter((d) => d !== viaStack && d !== baseOnly).map(toRef);

    // Cross-repo: the body's lines, plus forge-only edges the body never pushed.
    const body = (input.crossRepoBody[key] ?? []).map((d) => ({ key: crossKey(d), ref: { repo: d.repo, number: d.number, kind: 'pr' as const } }));
    const lastCross = me.forge_deps?.body_cross ?? [];
    const isUnread = input.crossRepoBody[key] === null;
    const pushed = new Set(isUnread ? [] : lastCross);
    const bodyKeys = new Set(body.map((b) => b.key));
    const cross = [...body.map((b) => b.ref), ...[...forgeCross].filter(([k]) => !bodyKeys.has(k) && !pushed.has(k)).map(([, r]) => r)];

    const blockedBy = dedupeRefs([...same, ...cross, ...unresolved], forge);
    const want = new Set(blockedBy.map((r) => refKey(r, forge)));
    const have = new Set(dedupeRefs(read.blockedBy, forge).map((r) => refKey(r, forge)));
    const write = want.size !== have.size || [...want].some((k) => !have.has(k));

    const synced = [...merged.map(issueKey), ...cross.map((r) => refKey(r, forge))];
    plans.push({
      issue: n,
      pr: me.pr as number,
      dependsOn: [...new Set([...merged, ...deps.filter(satisfied)])].sort((a, b) => a - b),
      forgeDeps: { synced, body_cross: isUnread ? lastCross : [...bodyKeys] },
      blockedBy,
      write,
      restack,
      stackedOn,
      unresolved,
    });
  }
  return plans;
}

const CROSS_KEY = /^([^#!\s]+\/[^#!\s]+)[#!](\d+)$/;

/**
 * The cross-repo blockers each queue issue's PR declares on the forge, from `forge_deps.synced`
 * (written by the last sync), keyed by issue. The status page adds them to the issue-body ones so
 * "Merge next" names a forge-declared cross-repo blocker as it names a body-declared one.
 */
export function forgeDeclaredCrossRepo(issues: Record<string, PrDepsIssue>): Map<number, CrossRepoDep[]> {
  const out = new Map<number, CrossRepoDep[]>();
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key)) continue;
    const deps = (issue.forge_deps?.synced ?? []).flatMap((k) => {
      const m = k.match(CROSS_KEY);
      return m ? [{ repo: m[1]!, number: Number(m[2]) }] : [];
    });
    if (deps.length) out.set(Number(key), deps);
  }
  return out;
}

/** One planned PR (or pre-PR issue, `pr: null`) as the CLI reports it; `applied` is false on a dry run or when the write did not read back. */
export type PrDepsReportRow = {
  issue: number;
  pr: number | null;
  depends_on: number[];
  blocked_by: string[];
  write: boolean;
  applied: boolean;
  /** False when the forge said it has no native dependency feature (404/410): every edge is a PR-body line, or none is mirrored for an issue with no PR. Never silent. */
  native: boolean;
  restack: (Restack & { command: string }) | null;
  unresolved: string[];
};

/** Work the forge cannot hold, reported rather than dropped. */
export type SkippedRow = { kind: 'pre-pr-dependency' | 'sub-issues'; issue?: number; reason: string };

export type PrDepsSyncResult = {
  /** The queue with each planned issue's `depends_on`, `forge_deps`, `epic_parent` and `forge_parent` updated; null on a dry run. */
  queue: { issues?: Record<string, PrDepsIssue>; refreshed_at?: string } | null;
  rows: PrDepsReportRow[];
  sub_issue_rows: SubIssueRow[];
  skipped: SkippedRow[];
  /** Pre-PR issues and sub-issue parents whose read waits for the next sync (per-sync budgets). */
  deferred_reads: { pre_pr: number[]; parents: number[] };
  errors: string[];
};

const FORGE_LIMIT = 1000;

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A 403 is a rate limit or a token without the scope: the whole run stops rather than guessing. */
const isForbidden = (error: unknown): boolean => /\bHTTP\s*403\b/.test(message(error));

/** Live pre-PR issues with a queue edge or a recorded forge view, in read order: oldest `read_at` first (never read first), then number, so none is starved. */
const prePrCandidates = (issues: Record<string, PrDepsIssue>): number[] =>
  Object.entries(issues)
    .filter(([k, v]) => isSameRepoKey(k) && isPrePr(v) && ((v.depends_on?.length ?? 0) > 0 || (v.forge_deps?.synced.length ?? 0) > 0))
    .map(([k, v]) => ({ n: Number(k), at: v.forge_deps?.read_at ?? '' }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.n - b.n))
    .map((c) => c.n);

const targetLabel = (issue: number, pr: number | null): string => (pr == null ? `#${issue} (no PR yet)` : `#${issue} (PR #${pr})`);

/**
 * Reads every open queue PR's and pre-PR issue's forge dependencies, plans the two-way sync, and
 * with `apply` writes the planned blocker sets and returns the updated queue (the orchestrator
 * installs it through the state-write-guard: blackhole-state.md § Single-writer invariant). A PR
 * whose read fails is left out of the plan; a write that does not read back as planned keeps that
 * issue's old queue state, so the next sync retries it rather than recording an edge the forge
 * does not hold. A 403 on a pre-PR or sub-issue read aborts the run with no queue change.
 */
export async function syncPrDependencies(
  adapter: ForgeAdapter,
  queue: { issues?: Record<string, PrDepsIssue>; refreshed_at?: string },
  opts: { apply: boolean; repo: string; queuePath: string; now?: string },
): Promise<PrDepsSyncResult> {
  const issues = queue.issues ?? {};
  const now = opts.now ?? new Date().toISOString();
  const errors: string[] = [];
  const skipped: SkippedRow[] = [];
  const [openPrs, openIssues] = await Promise.all([
    adapter.prList({ state: 'open', limit: FORGE_LIMIT }),
    adapter.issueList({ state: 'open', limit: FORGE_LIMIT }),
  ]);
  const openPrByNumber = new Map(openPrs.map((p) => [p.number, p]));
  const crossRepoBody: PlanInput['crossRepoBody'] = {};
  for (const i of openIssues) {
    const entry = issues[String(i.number)];
    if (entry) crossRepoBody[String(i.number)] = awaitsAcceptance(entry) || isUnacceptedText(entry, i) ? null : parseCrossRepoDepsFromBody(i.body, adapter.forge);
  }

  const readConcurrency = Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit());

  const reads: Record<string, PrForgeRead> = {};
  const native: Record<string, boolean> = {};
  const openPrTargets: Array<{ key: string; issue: number; pr: (typeof openPrs)[number] }> = [];
  for (const [key, issue] of Object.entries(issues)) {
    if (!isSameRepoKey(key)) continue;
    const pr = issue.pr != null ? openPrByNumber.get(issue.pr) : undefined;
    if (!isOpenPr(issue) || !pr) continue;
    openPrTargets.push({ key, issue: Number(key), pr });
  }
  const openPrResults = await mapWithConcurrency(openPrTargets, readConcurrency, async ({ key, issue, pr }) => {
    try {
      const deps = await adapter.getDependencies({ issue, pr: pr.number });
      return { ok: true as const, key, deps, baseRefName: pr.baseRefName };
    } catch (error) {
      return { ok: false as const, error: `#${key} (PR #${pr.number}): reading dependencies failed: ${message(error)}` };
    }
  });
  for (const outcome of openPrResults) {
    if (outcome.ok) {
      reads[outcome.key] = { blockedBy: outcome.deps.blockedBy, baseRefName: outcome.baseRefName };
      native[outcome.key] = outcome.deps.native;
    } else {
      errors.push(outcome.error);
    }
  }

  const rows: PrDepsReportRow[] = [];
  const prePrRead: number[] = [];
  const unconfirmed = new Set<number>();
  const candidates = prePrCandidates(issues);
  if (adapter.forge === 'gitlab') {
    for (const n of candidates) {
      if (!(issues[String(n)]!.depends_on?.length ?? 0)) continue;
      skipped.push({ kind: 'pre-pr-dependency', issue: n, reason: 'unsupported: gitlab has no pre-PR native edge' });
    }
  } else {
    const prePrResults = await mapWithConcurrency(candidates.slice(0, PRE_PR_READ_BUDGET), readConcurrency, async (n) => {
      try {
        const deps = await adapter.getDependencies({ issue: n, pr: null });
        return { ok: true as const, n, deps };
      } catch (error) {
        if (isForbidden(error)) throw error;
        return { ok: false as const, error: `${targetLabel(n, null)}: reading dependencies failed: ${message(error)}` };
      }
    });
    for (const outcome of prePrResults) {
      if (outcome.ok) {
        if (outcome.deps.native) {
          reads[String(outcome.n)] = { blockedBy: outcome.deps.blockedBy };
          native[String(outcome.n)] = true;
        } else {
          rows.push({ issue: outcome.n, pr: null, depends_on: issues[String(outcome.n)]!.depends_on ?? [], blocked_by: [], write: false, applied: false, native: false, restack: null, unresolved: [] });
        }
        prePrRead.push(outcome.n);
      } else {
        errors.push(outcome.error);
      }
    }
  }
  const deferredPrePr = adapter.forge === 'gitlab' ? [] : candidates.slice(PRE_PR_READ_BUDGET);

  const plans = planPrDependencies({ repo: opts.repo, forge: adapter.forge, issues, openPrs, reads, crossRepoBody });
  const next = opts.apply ? structuredClone(issues) : null;
  for (const plan of plans) {
    let applied = false;
    if (opts.apply) {
      try {
        const back = plan.write ? await adapter.setDependencies({ issue: plan.issue, pr: plan.pr }, plan.blockedBy) : { blockedBy: plan.blockedBy };
        const want = new Set(plan.blockedBy.map((r) => refKey(r, adapter.forge)));
        const got = new Set(dedupeRefs(back.blockedBy, adapter.forge).map((r) => refKey(r, adapter.forge)));
        applied = want.size === got.size && [...want].every((k) => got.has(k));
        if (!applied) errors.push(`${targetLabel(plan.issue, plan.pr)}: the blockers read back as ${[...got].join(', ') || 'none'}, not as planned`);
      } catch (error) {
        errors.push(`${targetLabel(plan.issue, plan.pr)}: writing dependencies failed: ${message(error)}`);
      }
      if (!applied && plan.pr == null) unconfirmed.add(plan.issue);
      if (applied) {
        const readAt = plan.pr == null ? { read_at: now } : {};
        next![String(plan.issue)] = { ...next![String(plan.issue)], depends_on: plan.dependsOn, forge_deps: { ...plan.forgeDeps, ...readAt } };
      }
    }
    rows.push({
      issue: plan.issue,
      pr: plan.pr,
      depends_on: plan.dependsOn,
      blocked_by: plan.blockedBy.map((r) => refKey(r, adapter.forge)),
      write: plan.write,
      applied,
      native: native[String(plan.issue)] ?? false,
      restack: plan.restack && {
        ...plan.restack,
        command: `${scriptCommand('stack-repair.ts')} restack --queue ${opts.queuePath} --repo-slug ${opts.repo} --repo-root <abs> --forge ${adapter.forge} --child-issue ${plan.issue} --parent-issue ${plan.restack.parent} --parent-pr ${plan.restack.parentPr} --apply`,
      },
      unresolved: plan.unresolved.map((r) => refKey(r, adapter.forge)),
    });
  }
  // A pre-PR issue read cleanly but with nothing to mirror still gets its read stamped, so the
  // oldest-first rotation reaches every issue instead of re-reading the same ones.
  if (next) {
    for (const n of prePrRead) {
      if (unconfirmed.has(n)) continue;
      const entry = next[String(n)]!;
      if (entry.forge_deps?.read_at !== now) {
        next[String(n)] = { ...entry, forge_deps: { synced: entry.forge_deps?.synced ?? [], body_cross: entry.forge_deps?.body_cross ?? [], read_at: now } };
      }
    }
  }

  const sub = await syncSubIssues(adapter, issues, next, now);
  if (sub.skipped) skipped.push({ kind: 'sub-issues', reason: sub.skipped });
  for (const [parent, reason] of Object.entries(sub.unread)) skipped.push({ kind: 'sub-issues', issue: Number(parent), reason: `not read, so its links stay as they are: ${reason}` });
  errors.push(...sub.errors);
  return {
    queue: next ? { ...queue, issues: next, refreshed_at: now } : null,
    rows,
    sub_issue_rows: sub.rows,
    skipped,
    deferred_reads: { pre_pr: deferredPrePr, parents: sub.deferredReads },
    errors,
  };
}
