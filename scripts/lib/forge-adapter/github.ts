import { readOriginUrl } from '../forge-detection.ts';
import { mapWithConcurrency } from '../bounded-concurrency.ts';
import {
  DEFAULT_GH_CONCURRENCY,
  getGhConcurrencyLimit,
  runGhApi,
  runGhApiAsync,
  runGhApiJsonAsync,
  runGhApiRestJsonAsync,
  runGhApiTextAsync,
} from './cli.ts';
import { forgeSpawnFailure, parseForgeJson, type ForgeSpawnResult } from './spawn.ts';
import {
  changePrBaseAsync,
  updatePrBranchAsync,
  listChecksAsync,
  listClosedPrsOfAsync,
  listPrFilesAsync,
  listIssuesAsync,
  listAllPagedAsync,
  listPrsAsync,
  mapRestIssue,
  mapRestPr,
  removeLabelAsync,
  repoSlugFromOrigin,
  viewIssueAsync,
  viewPrAsync,
  type RestIssueRow,
  type RestPrRow,
} from './github-rest.ts';
import { claimIssue, latestClosingPrActivity, releaseIssue, type ClaimOps } from './claim.ts';
import { readTextTimes, textTimesRequest, type TextTimes } from './text-times.ts';
import {
  clearPhase as clearTargetPhase,
  setPhase as setTargetPhase,
  requireLabels,
  upsertStateCommentWithOps,
  type ClearPhaseResult,
  type LifecyclePhase,
  type PhaseLabelSpec,
  type PhaseOps,
  type PhaseResult,
  type PhaseTarget,
} from './phase.ts';
import { isUnavailable, readDependencies, repoAsNamed, writeDependencies, type BodyChannel, type NativeDependencyChannel, type NativeEdge } from './dependencies.ts';
import type {
  ClaimLease,
  ClaimResult,
  ReleaseResult,
  DependencyRef,
  DependencyTarget,
  ForgeAdapter,
  IssueComment,
  ForgeDependencies,
  SubIssueList,
  ForgeStack,
  ForgeAuthStatus,
  ForgeCheck,
  ForgeIssue,
  ForgePr,
  IssueCreateParams,
  IssueEditParams,
  IssueListFilter,
  PrChangeBaseResult,
  PrUpdateBranchResult,
  PrCreateParams,
} from './types.ts';

/** One row of `GET issues/{n}/dependencies/blocked_by`: the blocking issue or pull request. */
type RestBlockerRow = { id: number; number: number; repository_url?: string; pull_request?: unknown };

const BLOCKER_PAGE = 100;
const BLOCKER_MAX_PAGES = 10;

/** One row of `GET repos/{repo}/stacks`; only the fields the snapshot reads. */
type RestStackRow = {
  number: number;
  open: boolean;
  base?: { ref?: string };
  pull_requests?: { number: number; state: string; head?: { ref?: string; sha?: string } }[];
};

/** Open stacks of one page of rows, each with its open members. */
const openStacksOf = (rows: RestStackRow[]): ForgeStack[] =>
  rows
    .filter((row) => row.open === true)
    .map((row) => ({
      number: row.number,
      open: true,
      base: row.base?.ref ?? '',
      members: (row.pull_requests ?? [])
        .filter((pr) => pr.state === 'open')
        .map((pr) => ({ number: pr.number, state: pr.state, headRef: pr.head?.ref ?? '', headSha: pr.head?.sha ?? '' })),
    }));

const stacksEndpoint = (repo: string, page: number): string => `repos/${repo}/stacks?per_page=${BLOCKER_PAGE}&page=${page}`;
const stacksReadError = (result: ForgeSpawnResult): Error => forgeSpawnFailure(result, 'reading the native stacks failed');
const parseStacks = (result: ForgeSpawnResult, endpoint: string): RestStackRow[] =>
  parseForgeJson<RestStackRow[]>(result.stdout, `gh api GET ${endpoint}`) ?? [];
/** Closed pull requests read per head branch: one page, far above any branch's real count. */
const CLOSED_PRS_PER_BRANCH = 100;

const stacksOverrun = (repo: string): Error => new Error(`${repo} lists more than ${BLOCKER_PAGE * BLOCKER_MAX_PAGES} native stacks`);

/**
 * Every open native stack of `repo`, with its open members. Pages of 100, at most
 * `BLOCKER_MAX_PAGES`; an overrun or any non-zero status throws, because an unread stack list must
 * never look like "no stacks". Blocking: `scripts/stack-repair.ts` is a synchronous call chain.
 */
export function listNativeStacks(repo: string): ForgeStack[] {
  const stacks: ForgeStack[] = [];
  for (let page = 1; page <= BLOCKER_MAX_PAGES; page++) {
    const endpoint = stacksEndpoint(repo, page);
    const result = runGhApi('GET', endpoint);
    if (result.status !== 0) throw stacksReadError(result);
    const rows = parseStacks(result, endpoint);
    stacks.push(...openStacksOf(rows));
    if (rows.length < BLOCKER_PAGE) return stacks;
  }
  throw stacksOverrun(repo);
}

/** Async counterpart to `listNativeStacks`. */
export async function listNativeStacksAsync(repo: string): Promise<ForgeStack[]> {
  const stacks: ForgeStack[] = [];
  for (let page = 1; page <= BLOCKER_MAX_PAGES; page++) {
    const endpoint = stacksEndpoint(repo, page);
    const result = await runGhApiAsync('GET', endpoint);
    if (result.status !== 0) throw stacksReadError(result);
    const rows = parseStacks(result, endpoint);
    stacks.push(...openStacksOf(rows));
    if (rows.length < BLOCKER_PAGE) return stacks;
  }
  throw stacksOverrun(repo);
}

// Every call but `textTimes`, which has no REST row to read, is a REST call through `gh api` (ADR-048). The porcelain commands (`gh issue list`,
// `gh pr view`, `gh pr checks`, `gh repo view`) use GraphQL, which fails where GraphQL is blocked
// (cloud sessions) or a classic Project is attached to the repo; REST works with a plain token.

export class GitHubForgeAdapter implements ForgeAdapter {
  readonly forge = 'github' as const;
  private readonly prBodyCache = new Map<number, string>();
  private readonly nativeEdgesCache = new Map<number, NativeEdge[] | null>();
  private readonly issueIdCache = new Map<string, { id: number; isPr: boolean }>();

  constructor(readonly repo: string) {}

  async authStatus(): Promise<ForgeAuthStatus> {
    const result = await runGhApiAsync('GET', this.repo ? `repos/${this.repo}` : 'rate_limit');
    if (result.error?.code === 'ENOENT') {
      return {
        ok: false,
        forge: 'github',
        host: null,
        detail: 'GitHub CLI not found — install gh, then run `gh auth login` or set GH_TOKEN',
      };
    }
    if (result.status !== 0) {
      return {
        ok: false,
        forge: 'github',
        host: null,
        detail: forgeSpawnFailure(result, 'gh api failed').message,
      };
    }
    return { ok: true, forge: 'github', host: 'github.com' };
  }

  async issueList(filter: IssueListFilter = {}): Promise<ForgeIssue[]> {
    return listIssuesAsync(this.repo, filter);
  }

  /** A transferred issue redirects to its new home, where it carries another number. */
  async issueView(number: number): Promise<ForgeIssue | null> {
    try {
      const row = await viewIssueAsync(this.repo, number);
      return row.number === number ? mapRestIssue(row) : null;
    } catch (error) {
      if (isUnavailable(String(error))) return null;
      throw error;
    }
  }

  async issueCreate(params: IssueCreateParams): Promise<ForgeIssue> {
    const body = { title: params.title, body: params.body, labels: params.labels ?? [] };
    return mapRestIssue(await runGhApiRestJsonAsync<RestIssueRow>('POST', `repos/${this.repo}/issues`, body));
  }

  async issueEdit(number: number, params: IssueEditParams): Promise<void> {
    const body: IssueEditParams = {};
    if (params.title) body.title = params.title;
    if (params.body) body.body = params.body;
    await runGhApiRestJsonAsync('PATCH', `repos/${this.repo}/issues/${number}`, body);
  }

  async issueClose(number: number, reason: 'completed' | 'not_planned' | 'duplicate'): Promise<void> {
    const state_reason = reason === 'duplicate' ? 'not_planned' : reason;
    await runGhApiRestJsonAsync('PATCH', `repos/${this.repo}/issues/${number}`, { state: 'closed', state_reason });
  }

  async issueComment(number: number, body: string): Promise<void> {
    await runGhApiRestJsonAsync('POST', `repos/${this.repo}/issues/${number}/comments`, { body });
  }

  async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number } = {}): Promise<ForgePr[]> {
    const prs = await listPrsAsync(this.repo, filter.state ?? 'open', filter.limit ?? 100);
    for (const pr of prs) this.prBodyCache.set(pr.number, pr.body);
    return prs;
  }

  async closedPrsOf(branches: readonly string[]): Promise<{ prs: ForgePr[]; truncated: boolean }> {
    const concurrency = Math.min(DEFAULT_GH_CONCURRENCY, getGhConcurrencyLimit());
    const lists = await mapWithConcurrency([...branches], concurrency, (branch) => listClosedPrsOfAsync(this.repo, branch, CLOSED_PRS_PER_BRANCH));
    return { prs: lists.flat(), truncated: lists.some((list) => list.length >= CLOSED_PRS_PER_BRANCH) };
  }

  async prView(number: number): Promise<ForgePr> {
    const pr = await viewPrAsync(this.repo, number);
    this.prBodyCache.set(pr.number, pr.body);
    return pr;
  }

  async prCreate(params: PrCreateParams): Promise<ForgePr> {
    return mapRestPr(await runGhApiRestJsonAsync<RestPrRow>('POST', `repos/${this.repo}/pulls`, params));
  }

  /** A pull request's conversation is an issue thread, so this is the issue comment endpoint. */
  async prComment(number: number, body: string): Promise<void> {
    await this.issueComment(number, body);
  }

  /** A pull request's conversation is an issue thread, so this delegates to `issueComments`. */
  async prComments(number: number): Promise<IssueComment[]> {
    return this.issueComments(number);
  }

  /** Closes an open pull request without deleting its head branch. */
  async prClose(number: number): Promise<void> {
    await runGhApiRestJsonAsync('PATCH', `repos/${this.repo}/pulls/${number}`, { state: 'closed' });
  }

  async labelAdd(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    await runGhApiRestJsonAsync('POST', `repos/${this.repo}/issues/${entity.number}/labels`, { labels });
  }

  async labelRemove(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    for (const label of labels) await removeLabelAsync(this.repo, entity.number, label);
  }

  async claim(issue: number, lane: string, user: string, lease?: ClaimLease): Promise<ClaimResult> {
    return claimIssue(this.claimOps(), issue, lane, user, lease);
  }

  async release(issue: number, lane: string): Promise<ReleaseResult> {
    return releaseIssue(this.claimOps(), issue, lane, await this.releaseUser());
  }

  /**
   * The login whose assignment `release` drops. A GitHub App installation token cannot call
   * `GET /user` (403 "Resource not accessible by integration"); the lane label is the claim, so an
   * empty login skips only the unassign and the label is still removed. Any other failure propagates.
   */
  private async releaseUser(): Promise<string> {
    try {
      return await this.viewerLogin();
    } catch (err) {
      if (/Resource not accessible by integration/i.test(String(err))) return '';
      throw err;
    }
  }

  async setPhase(target: PhaseTarget, phase: LifecyclePhase): Promise<PhaseResult> {
    return setTargetPhase(this.phaseOps(), target, phase);
  }

  async clearPhase(target: PhaseTarget): Promise<ClearPhaseResult> {
    return clearTargetPhase(this.phaseOps(), target);
  }

  /** Every comment of an issue, oldest first; a failed call throws. */
  issueComments(issue: number): Promise<IssueComment[]> {
    return listAllPagedAsync<{ id: number; body?: string | null; created_at?: string | null; author_association?: string | null }, IssueComment>(
      `repos/${this.repo}/issues/${issue}/comments`,
      (c) => ({ id: c.id, body: c.body ?? '', createdAt: c.created_at ?? null, authorAssociation: c.author_association ?? null }),
    );
  }

  async upsertStateComment(issue: number, markerPrefix: string, body: string): Promise<'created' | 'updated'> {
    return upsertStateCommentWithOps(
      {
        listComments: async () => (await this.issueComments(issue)).map(({ id, body: text }) => ({ id, body: text })),
        createComment: async (text) => {
          await runGhApiRestJsonAsync('POST', `repos/${this.repo}/issues/${issue}/comments`, { body: text });
        },
        updateComment: async (id, text) => {
          await runGhApiRestJsonAsync('PATCH', `repos/${this.repo}/issues/comments/${id}`, { body: text });
        },
      },
      markerPrefix,
      body,
    );
  }

  private async ensurePhaseLabel(label: string, spec: PhaseLabelSpec): Promise<void> {
    const res = await runGhApiAsync('POST', `repos/${this.repo}/labels`, {
      name: label,
      color: spec.color,
      description: spec.description,
    });
    if (res.status !== 0 && !/already_exists|HTTP\s*422/i.test(`${res.stderr}\n${res.stdout}`)) {
      throw forgeSpawnFailure(res, `creating label ${label} failed`);
    }
  }

  private phaseOps(): PhaseOps {
    return {
      readLabels: async (target) =>
        target.type === 'issue'
          ? mapRestIssue(await viewIssueAsync(this.repo, target.number)).labels.map((l) => l.name)
          : requireLabels((await viewPrAsync(this.repo, target.number)).labels, target),
      ensureLabel: async (label, spec) => this.ensurePhaseLabel(label, spec),
      labelAdd: (target, label) => this.labelAdd(target, [label]),
      labelRemove: (target, label) => this.labelRemove(target, [label]),
    };
  }

  async textTimes(issue: number, label: string): Promise<TextTimes> {
    return readTextTimes(await runGhApiRestJsonAsync('POST', 'graphql', textTimesRequest(this.repo, issue)), label);
  }

  async viewerLogin(): Promise<string> {
    return (await runGhApiRestJsonAsync<{ login: string }>('GET', 'user')).login;
  }

  /** GitHub creates a label on first use, so `ensureLabel` is a no-op. */
  private claimOps(): ClaimOps {
    const assignees = (issue: number) => `repos/${this.repo}/issues/${issue}/assignees`;
    return {
      read: async (issue) => {
        const row = mapRestIssue(await viewIssueAsync(this.repo, issue));
        return { state: row.state, labels: row.labels.map((l) => l.name), assignees: row.assignees ?? [], updatedAt: row.updatedAt };
      },
      prActivity: async (issue, trusted) => latestClosingPrActivity(await listPrsAsync(this.repo, 'open', 100), issue, trusted),
      ensureLabel: async () => {},
      labelAdd: (issue, label) => this.labelAdd({ type: 'issue', number: issue }, [label]),
      labelRemove: (issue, label) => this.labelRemove({ type: 'issue', number: issue }, [label]),
      assign: async (issue, user) => {
        await runGhApiRestJsonAsync('POST', assignees(issue), { assignees: [user] });
      },
      unassign: async (issue, user) => {
        await runGhApiRestJsonAsync('DELETE', assignees(issue), { assignees: [user] });
      },
    };
  }

  async prChecks(number: number): Promise<ForgeCheck[]> {
    const pr = await viewPrAsync(this.repo, number);
    return listChecksAsync(this.repo, pr.headRefOid ?? '');
  }

  async prFiles(number: number): Promise<string[]> {
    return listPrFilesAsync(this.repo, number);
  }

  async prChangeBase(number: number, base: string): Promise<PrChangeBaseResult> {
    return changePrBaseAsync(this.repo, number, base);
  }

  async prUpdateBranch(number: number, expectedHeadSha: string): Promise<PrUpdateBranchResult> {
    return updatePrBranchAsync(this.repo, number, expectedHeadSha);
  }

  async stacks(): Promise<ForgeStack[]> {
    return listNativeStacksAsync(this.repo);
  }

  async getDependencies(target: DependencyTarget): Promise<ForgeDependencies> {
    return readDependencies('github', this.repo, target, this.nativeDependencies(), this.prBodies());
  }

  async setDependencies(target: DependencyTarget, blockedBy: DependencyRef[]): Promise<ForgeDependencies> {
    const hasCachedEdges = target.issue == null || this.nativeEdgesCache.has(target.issue);
    const cachedBody = target.pr != null ? this.prBodyCache.get(target.pr) : undefined;
    const initial = hasCachedEdges
      ? {
          edges: target.issue == null ? [] : this.nativeEdgesCache.get(target.issue)!,
          ...(cachedBody !== undefined ? { body: cachedBody } : {}),
        }
      : undefined;
    try {
      return await writeDependencies('github', this.repo, target, blockedBy, this.nativeDependencies(), this.prBodies(), initial);
    } finally {
      if (target.issue != null) this.nativeEdgesCache.delete(target.issue);
    }
  }

  /**
   * GitHub's native sub-issues: the children of `parent` are paged from `sub_issues`; a repo
   * without the feature answers 404 or 410 and reads as unsupported, any other failure, a 403
   * included, throws. An add names the child by its global issue `id`, so it reads the child first
   * and refuses a pull request; it never sends `replace_parent`, so a child that already has
   * another parent fails with the forge's 422 instead of being moved.
   */
  async getSubIssues(parent: number): Promise<SubIssueList> {
    const children: number[] = [];
    for (let page = 1; page <= BLOCKER_MAX_PAGES; page++) {
      const endpoint = `repos/${this.repo}/issues/${parent}/sub_issues?per_page=${BLOCKER_PAGE}&page=${page}`;
      const result = await runGhApiAsync('GET', endpoint);
      if (result.status !== 0) {
        if (page === 1 && isUnavailable(result.stderr)) return this.withoutSubIssues(parent);
        throw forgeSpawnFailure(result, `reading the sub-issues of issue #${parent} failed`);
      }
      const rows = parseForgeJson<Array<{ number: number; repository_url?: string }>>(result.stdout, `gh api GET ${endpoint}`) ?? [];
      children.push(...rows.filter((row) => this.repoOf(row) === this.repo).map((row) => row.number));
      if (rows.length < BLOCKER_PAGE) return { supported: true, children };
    }
    throw new Error(`issue #${parent} lists more than ${BLOCKER_PAGE * BLOCKER_MAX_PAGES} sub-issues`);
  }

  /**
   * What a 404 or 410 for the sub-issues of `parent` means: no such feature only when the issue itself can be read. A deleted
   * issue, missing access and issues turned off all answer alike, so none of them says that `parent` has no children.
   */
  private async withoutSubIssues(parent: number): Promise<SubIssueList> {
    try {
      if (await this.issueView(parent)) return { supported: false, children: [] };
      return { supported: true, children: [], unread: 'deleted, moved, or not readable with this access' };
    } catch (error) {
      return { supported: true, children: [], unread: error instanceof Error ? error.message : String(error) };
    }
  }

  private repoOf(row: { repository_url?: string }): string {
    return repoAsNamed(row.repository_url?.split('/repos/')[1], this.repo);
  }

  private async subIssueId(child: number): Promise<number> {
    const row = await runGhApiRestJsonAsync<{ id: number; pull_request?: unknown }>('GET', `repos/${this.repo}/issues/${child}`);
    if (row.pull_request) throw new Error(`#${child} is a pull request; GitHub sub-issues join issues only`);
    return row.id;
  }

  async addSubIssue(parent: number, child: number): Promise<void> {
    await runGhApiRestJsonAsync('POST', `repos/${this.repo}/issues/${parent}/sub_issues`, { sub_issue_id: await this.subIssueId(child) });
  }

  async removeSubIssue(parent: number, child: number): Promise<void> {
    await runGhApiRestJsonAsync('DELETE', `repos/${this.repo}/issues/${parent}/sub_issue`, { sub_issue_id: await this.subIssueId(child) });
  }

  /**
   * GitHub's issue dependencies ("blocked by") join two ISSUES: a pull request on either end is
   * refused with 422 "Source issue may only be an issue". So edges are read and written on the
   * queue issue, and only a same-repo issue can be the blocker; a PR, cross-repo or issue-less
   * blocker is a PR-body line. The POST names the blocker by its global issue `id`, so each add
   * reads the blocker first and refuses one that turns out to be a pull request. A repo without
   * the feature answers 404 (or 410); any other failure, a 403 included, throws.
   */
  private nativeDependencies(): NativeDependencyChannel {
    const endpoint = (issue: number) => `repos/${this.repo}/issues/${issue}/dependencies/blocked_by`;
    return {
      list: async ({ issue }) => {
        if (issue == null) return [];
        const edges: NativeEdge[] = [];
        for (let page = 1; page <= BLOCKER_MAX_PAGES; page++) {
          const url = `${endpoint(issue)}?per_page=${BLOCKER_PAGE}&page=${page}`;
          const result = await runGhApiAsync('GET', url);
          if (result.status !== 0) {
            if (page === 1 && isUnavailable(result.stderr)) {
              this.nativeEdgesCache.set(issue, null);
              return null;
            }
            throw forgeSpawnFailure(result, `reading the blockers of issue #${issue} failed`);
          }
          const rows = parseForgeJson<RestBlockerRow[]>(result.stdout, `gh api GET ${url}`) ?? [];
          for (const row of rows) {
            const repo = this.repoOf(row);
            this.issueIdCache.set(`${repo}#${row.number}`, { id: row.id, isPr: Boolean(row.pull_request) });
            edges.push({ ref: { repo, number: row.number, kind: row.pull_request ? 'pr' : 'issue' }, handle: row.id });
          }
          if (rows.length < BLOCKER_PAGE) {
            this.nativeEdgesCache.set(issue, edges);
            return edges;
          }
        }
        throw new Error(`issue #${issue} lists more than ${BLOCKER_PAGE * BLOCKER_MAX_PAGES} blockers`);
      },
      holds: (ref, target) => target.issue != null && ref.repo === this.repo && ref.kind === 'issue',
      add: async ({ issue }, ref) => {
        const key = `${ref.repo}#${ref.number}`;
        let info = this.issueIdCache.get(key);
        if (!info) {
          const row = await runGhApiRestJsonAsync<{ id: number; pull_request?: unknown }>('GET', `repos/${ref.repo}/issues/${ref.number}`);
          info = { id: row.id, isPr: Boolean(row.pull_request) };
          this.issueIdCache.set(key, info);
        }
        if (info.isPr) throw new Error(`#${ref.number} is a pull request; GitHub blocked_by joins issues only`);
        await runGhApiRestJsonAsync('POST', endpoint(issue as number), { issue_id: info.id });
      },
      remove: async ({ issue }, edge) => {
        await runGhApiRestJsonAsync('DELETE', `${endpoint(issue as number)}/${edge.handle}`);
      },
    };
  }

  private prBodies(): BodyChannel {
    return {
      read: async (pr) => {
        const cached = this.prBodyCache.get(pr);
        if (cached !== undefined) return cached;
        const body = (await viewPrAsync(this.repo, pr)).body;
        this.prBodyCache.set(pr, body);
        return body;
      },
      write: async (pr, body) => {
        await runGhApiRestJsonAsync('PATCH', `repos/${this.repo}/pulls/${pr}`, { body });
        this.prBodyCache.set(pr, body);
      },
    };
  }

  getPrHeadSha(pr: number): Promise<string> {
    return this.prView(pr).then((row) => {
      if (!row.headRefOid) {
        throw new Error(`pr ${pr} missing headRefOid`);
      }
      return row.headRefOid;
    });
  }

  async listWorkflowRuns(sha: string): Promise<
    { id: number; name: string; head_sha: string; conclusion: string | null }[]
  > {
    return (
      await runGhApiJsonAsync<{
        workflow_runs: { id: number; name: string; head_sha: string; conclusion: string | null }[];
      }>(`repos/${this.repo}/actions/runs?head_sha=${sha}&per_page=20`)
    ).workflow_runs;
  }

  async listWorkflowJobs(runId: number): Promise<
    {
      id: number;
      name: string;
      conclusion: string | null;
      run_id: number;
      steps?: { name: string; conclusion: string | null; number: number; completed_at?: string | null }[];
    }[]
  > {
    return (
      await runGhApiJsonAsync<{
        jobs: {
          id: number;
          name: string;
          conclusion: string | null;
          run_id: number;
          steps?: { name: string; conclusion: string | null; number: number; completed_at?: string | null }[];
        }[];
      }>(`repos/${this.repo}/actions/runs/${runId}/jobs?per_page=100`)
    ).jobs;
  }

  getJobLog(jobId: number): Promise<string> {
    return runGhApiTextAsync(`repos/${this.repo}/actions/jobs/${jobId}/logs`);
  }

  /** The logs of every failed job in the run, joined (REST equivalent of `gh run view --log-failed`). */
  async getFailedRunLog(runId: number): Promise<string> {
    const jobs = await this.listWorkflowJobs(runId);
    const failed = jobs.filter((job) => job.conclusion === 'failure');
    const logs = await Promise.all(failed.map(async (job) => `=== ${job.name} ===\n${await this.getJobLog(job.id)}`));
    return logs.join('\n');
  }

  resolveDefaultRepo(): string {
    const slug = repoSlugFromOrigin(readOriginUrl(process.cwd()));
    if (!slug) throw new Error('origin is not a GitHub remote; pass --repo owner/name');
    return slug;
  }
}

export function createGitHubAdapter(repo: string): GitHubForgeAdapter {
  return new GitHubForgeAdapter(repo);
}
