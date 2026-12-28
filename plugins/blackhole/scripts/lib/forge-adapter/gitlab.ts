import { runGlab, runGlabJson, runGlabText } from './glab-cli.ts';
import { forgeSpawnFailure } from './spawn.ts';
import { claimIssue, readClosingPrActivity, releaseIssue, type ClaimOps } from './claim.ts';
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
import { isForbidden, isUnavailable, readDependencies, repoAsNamed, writeDependencies, type BodyChannel, type NativeDependencyChannel } from './dependencies.ts';
import type {
  ClaimLease,
  ClaimResult,
  ReleaseResult,
  DependencyRef,
  DependencyTarget,
  ForgeAdapter,
  ForgeDependencies,
  SubIssueList,
  ForgeAuthor,
  ForgeAuthStatus,
  ForgeCheck,
  ForgeIssue,
  ForgePr,
  IssueCreateParams,
  IssueComment,
  IssueEditParams,
  IssueListFilter,
  PrChangeBaseResult,
  PrUpdateBranchResult,
  PrCreateParams,
} from './types.ts';

type GlabIssueRow = {
  iid?: number;
  number?: number;
  title: string;
  description?: string;
  body?: string;
  labels?: string[];
  milestone?: { title: string } | null;
  state?: string;
  closed_at?: string | null;
  updated_at?: string | null;
  assignees?: Array<{ id?: number; username?: string }> | null;
  author?: GlabUser | null;
};

type GlabUser = { id?: number; username?: string };

type GlabMrRow = {
  iid?: number;
  number?: number;
  title: string;
  description?: string;
  body?: string;
  source_branch?: string;
  headRefName?: string;
  /** Head commit of the source branch. */
  sha?: string;
  target_branch?: string;
  source_project_id?: number | null;
  target_project_id?: number;
  state?: string;
  merged_at?: string | null;
  mergedAt?: string | null;
  closed_at?: string | null;
  labels?: string[];
  updated_at?: string | null;
  has_conflicts?: boolean;
  merge_status?: string;
  draft?: boolean;
  author?: GlabUser | null;
};

/** One row of a merge-request or issue notes listing. */
type GlabNote = { id: number; body?: string | null; created_at?: string | null; system?: boolean; author?: GlabUser | null };

/** One row of `GET merge_requests/:iid/blocks`: a merge request that blocks this one. */
type GlabBlockRow = { id: number; blocking_merge_request: { iid: number; references?: { full?: string } } };

type GlabPipelineRow = { id: number; sha: string; ref?: string; status?: string };
type GlabJobRow = { name: string; status: string; allow_failure?: boolean };

/** The ref of a merge request pipeline: on the head itself (`head`), on the merged result (`merge`) or in a merge train (`train`). */
const MR_PIPELINE_REF = /^refs\/merge-requests\/\d+\/(head|merge|train)$/;

const JOB_CONCLUSION: Record<string, ForgeCheck['conclusion']> = {
  success: 'SUCCESS',
  failed: 'FAILURE',
  canceled: 'CANCELLED',
  skipped: 'SKIPPED',
};
// `manual` starts only when a person starts it, and its pipeline waits for that unless the job is allowed to fail.
const JOB_NOT_STARTED = new Set(['created', 'manual', 'pending', 'preparing', 'scheduled', 'waiting_for_resource']);

/** A job status this adapter does not know reads as still running, as in `mapGiteaStatus`. */
const mapGitlabJob = ({ name, status, allow_failure }: GlabJobRow): ForgeCheck => {
  const conclusion = status === 'manual' && allow_failure === true ? 'SKIPPED' : JOB_CONCLUSION[status];
  if (!conclusion) return { name, status: JOB_NOT_STARTED.has(status) ? 'QUEUED' : 'IN_PROGRESS', conclusion: null };
  const tolerated = allow_failure === true && (conclusion === 'FAILURE' || conclusion === 'CANCELLED');
  return { name, status: 'COMPLETED', conclusion: tolerated ? 'NEUTRAL' : conclusion };
};

/**
 * A pipeline's own state as one more check, when its listed jobs do not tell it: GitLab lists neither trigger jobs nor
 * external statuses among them. Empty for a pipeline that passed or was skipped.
 */
const unlistedState = (pipeline: GlabPipelineRow, jobs: ForgeCheck[]): ForgeCheck[] => {
  if (!pipeline.status || jobs.some((j) => j.status !== 'COMPLETED' || j.conclusion === 'FAILURE' || j.conclusion === 'CANCELLED')) return [];
  const own = mapGitlabJob({ name: `pipeline ${pipeline.id}, trigger jobs included`, status: pipeline.status });
  return own.conclusion === 'SUCCESS' || own.conclusion === 'SKIPPED' ? [] : [own];
};

/** A `body` goes in as JSON on standard input: `glab api` reads a field's value for `@file`, numbers and lists, and a query string has a size limit. */
const glabApiJson = <T>(endpoint: string, method = 'GET', body?: Record<string, string>): T => {
  const args = ['api', endpoint, '--method', method];
  const text = body
    ? runGlabText([...args, '--header', 'Content-Type: application/json', '--input', '-'], { input: JSON.stringify(body) })
    : runGlabText(args);
  return (text.trim() ? JSON.parse(text) : null) as T;
};

// GitLab answers at most this many rows, whatever page size is asked for.
const API_PAGE = 100;
const MAX_PAGES = 50;

/** Up to `limit` rows of a list, read page by page until one is short. */
const readRows = <T>(limit: number, readPage: (page: number, perPage: number) => T[]): T[] => {
  // The page size stays the same for the whole walk: a change would shift the later pages.
  const perPage = Math.min(limit, API_PAGE);
  const rows: T[] = [];
  for (let page = 1; rows.length < limit; page++) {
    const got = readPage(page, perPage);
    rows.push(...got);
    if (got.length < perPage) break;
  }
  return rows.slice(0, limit);
};

/** A whole list. Throws past the page cap, because callers read what they get as complete. */
const readAllRows = <T>(what: string, readPage: (page: number, perPage: number) => T[]): T[] =>
  readRows(Infinity, (page, perPage) => {
    if (page > MAX_PAGES) throw new Error(`${what} passed ${MAX_PAGES} pages`);
    return readPage(page, perPage);
  });

const listCli = <T>(args: string[], limit: number): T[] =>
  readRows(limit, (page, perPage) => runGlabJson<T[]>([...args, '--per-page', String(perPage), '--page', String(page)]));

function issueNumber(row: GlabIssueRow): number {
  return row.iid ?? row.number ?? 0;
}

function mrNumber(row: GlabMrRow): number {
  return row.iid ?? row.number ?? 0;
}

const authorFacts = ({ author }: { author?: GlabUser | null }): Pick<ForgeIssue, 'author'> =>
  author?.username ? { author: { login: author.username, ...(author.id === undefined ? {} : { id: author.id }) } } : {};

function mapIssue(row: GlabIssueRow): ForgeIssue {
  const state = (row.state ?? 'opened').toUpperCase();
  return {
    number: issueNumber(row),
    title: row.title,
    body: row.body ?? row.description ?? '',
    labels: (row.labels ?? []).map((name) => ({ name })),
    milestone: row.milestone ?? null,
    state: state === 'CLOSED' ? 'CLOSED' : 'OPEN',
    ...(row.assignees ? { assignees: row.assignees.map((a) => a.username ?? '').filter(Boolean) } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    ...(row.closed_at ? { closedAt: row.closed_at } : {}),
    ...authorFacts(row),
  };
}

/** GitLab answers `has_conflicts: false` also while it has not checked, so a row without conflicts leaves `mergeable` unknown (`prView` decides). */
function mapMr(row: GlabMrRow): ForgePr {
  const stateRaw = (row.state ?? 'opened').toLowerCase();
  const state =
    stateRaw === 'merged' ? 'MERGED' : stateRaw === 'closed' ? 'CLOSED' : 'OPEN';
  return {
    number: mrNumber(row),
    title: row.title,
    body: row.body ?? row.description ?? '',
    headRefName: row.headRefName ?? row.source_branch ?? '',
    ...(row.sha ? { headRefOid: row.sha } : {}),
    ...(row.target_branch ? { baseRefName: row.target_branch } : {}),
    // A deleted fork reads as a null source project; it is a fork all the same.
    ...(row.source_project_id !== undefined && row.target_project_id !== undefined ? { headRepoIsFork: row.source_project_id !== row.target_project_id } : {}),
    state,
    mergedAt: row.mergedAt ?? row.merged_at ?? null,
    ...(row.closed_at ? { closedAt: row.closed_at } : {}),
    labels: row.labels,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    mergeable: row.has_conflicts ? false : undefined,
    draft: row.draft,
    ...authorFacts(row),
  };
}

export class GitLabForgeAdapter implements ForgeAdapter {
  readonly forge = 'gitlab' as const;

  constructor(readonly repo: string) {}

  async authStatus(): Promise<ForgeAuthStatus> {
    const result = runGlab(['auth', 'status']);
    if (result.error?.code === 'ENOENT') {
      return {
        ok: false,
        forge: 'gitlab',
        host: null,
        detail: 'GitLab CLI (glab) not found — install glab and run `glab auth login`',
      };
    }
    if (result.status !== 0) {
      return {
        ok: false,
        forge: 'gitlab',
        host: null,
        detail: forgeSpawnFailure(result, 'glab auth status failed').message,
      };
    }
    const hostMatch = result.stdout.match(/GitLab:\s*(\S+)/);
    return {
      ok: true,
      forge: 'gitlab',
      host: hostMatch?.[1] ?? null,
    };
  }

  private repoFlag(): string[] {
    return ['--repo', this.repo];
  }

  // Stacking is built for the GitHub and Gitea PR graph; a merge request's file list and target
  // branch change are not wired here, so the engine reads these as an unsupported forge.
  async prFiles(_number: number): Promise<string[]> {
    throw new Error('not-supported: prFiles on the gitlab forge');
  }

  async prChangeBase(_number: number, _base: string): Promise<PrChangeBaseResult> {
    throw new Error('not-supported: prChangeBase on the gitlab forge');
  }

  async prUpdateBranch(_number: number, _expectedHeadSha: string): Promise<PrUpdateBranchResult> {
    return { verdict: 'UNSUPPORTED', detail: 'gitlab merge_requests/{iid}/rebase rewrites history and force-pushes' };
  }

  async getDependencies(target: DependencyTarget): Promise<ForgeDependencies> {
    return readDependencies('gitlab', this.repo, target, this.nativeDependencies(), this.mrBodies());
  }

  async setDependencies(target: DependencyTarget, blockedBy: DependencyRef[]): Promise<ForgeDependencies> {
    return writeDependencies('gitlab', this.repo, target, blockedBy, this.nativeDependencies(), this.mrBodies());
  }

  /**
   * Merge request dependencies ("blocked by" merge requests, GitLab Premium) join two merge
   * requests, so edges are read and written on the merge request with a same-project merge
   * request as the blocker; an issue or cross-project blocker is a body line. A project without
   * the feature answers 404; any other failure, a 403 included, throws. The POST names the
   * blocker by its global `id`, so each add reads the blocking merge request first.
   */
  private nativeDependencies(): NativeDependencyChannel {
    const project = (repo: string) => encodeURIComponent(repo);
    const blocks = (mr: number) => `projects/${project(this.repo)}/merge_requests/${mr}/blocks`;
    return {
      list: ({ pr }) => {
        if (pr == null) return [];
        let rows: GlabBlockRow[];
        try {
          rows = readAllRows(`!${pr} blocker list`, (page, perPage) => glabApiJson<GlabBlockRow[]>(`${blocks(pr)}?per_page=${perPage}&page=${page}`) ?? []);
        } catch (error) {
          if (isUnavailable(String(error))) return null;
          throw error;
        }
        return rows.map((row) => {
          const full = row.blocking_merge_request.references?.full?.match(/^(.+)!\d+$/);
          return { ref: { repo: repoAsNamed(full?.[1], this.repo), number: row.blocking_merge_request.iid, kind: 'pr' as const }, handle: row.id };
        });
      },
      holds: (ref, target) => target.pr != null && ref.kind === 'pr' && ref.repo === this.repo,
      add: ({ pr }, ref) => {
        const { id } = glabApiJson<{ id: number }>(`projects/${project(ref.repo)}/merge_requests/${ref.number}`);
        glabApiJson(`${blocks(pr as number)}?blocking_merge_request_id=${id}`, 'POST');
      },
      remove: ({ pr }, edge) => {
        glabApiJson(`${blocks(pr as number)}/${edge.handle}`, 'DELETE');
      },
    };
  }

  // GitLab epics and linked-item hierarchies are not issue sub-issues a queue `epic_parent` can mirror.
  async getSubIssues(_parent: number): Promise<SubIssueList> {
    return { supported: false, children: [] };
  }

  async addSubIssue(_parent: number, _child: number): Promise<void> {}

  async removeSubIssue(_parent: number, _child: number): Promise<void> {}

  private mrBodies(): BodyChannel {
    return {
      read: (pr) => mapMr(runGlabJson<GlabMrRow>(['mr', 'view', String(pr), ...this.repoFlag()])).body,
      write: (pr, body) => {
        runGlabText(['mr', 'update', String(pr), ...this.repoFlag(), '--description', body]);
      },
    };
  }

  async issueList(filter: IssueListFilter = {}): Promise<ForgeIssue[]> {
    // Open is what `glab issue list` and `glab mr list` show with no state flag; `--opened` is deprecated.
    const args = ['issue', 'list', ...this.repoFlag()];
    if (filter.state === 'closed') args.push('--closed');
    if (filter.state === 'all') args.push('--all');
    if (filter.labels?.length) args.push('--label', filter.labels.join(','));
    return listCli<GlabIssueRow>(args, filter.limit ?? 200).map(mapIssue);
  }

  async issueView(number: number): Promise<ForgeIssue | null> {
    try {
      return mapIssue(glabApiJson<GlabIssueRow>(`projects/${encodeURIComponent(this.repo)}/issues/${number}`));
    } catch (error) {
      if (isUnavailable(String(error))) return null;
      throw error;
    }
  }

  async issueCreate(params: IssueCreateParams): Promise<ForgeIssue> {
    return mapIssue(
      glabApiJson<GlabIssueRow>(`projects/${encodeURIComponent(this.repo)}/issues`, 'POST', {
        title: params.title,
        description: params.body,
        ...(params.labels?.length ? { labels: params.labels.join(',') } : {}),
      }),
    );
  }

  async issueEdit(number: number, params: IssueEditParams): Promise<void> {
    const args = ['issue', 'update', String(number), ...this.repoFlag()];
    if (params.title) args.push('--title', params.title);
    if (params.body) args.push('--description', params.body);
    runGlabText(args);
  }

  async issueClose(number: number, _reason: 'completed' | 'not_planned' | 'duplicate'): Promise<void> {
    const result = runGlab(['issue', 'close', String(number), ...this.repoFlag()]);
    if (result.status !== 0 && !/already closed/i.test(`${result.stderr}\n${result.stdout}`)) {
      throw forgeSpawnFailure(result, `glab issue close ${number} failed`);
    }
  }

  async issueComment(number: number, body: string): Promise<void> {
    runGlabText(['issue', 'note', String(number), ...this.repoFlag(), '--message', body]);
  }

  async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number } = {}): Promise<ForgePr[]> {
    const base = ['mr', 'list', ...this.repoFlag()];
    const limit = filter.limit ?? 100;
    // `glab mr list --closed` excludes merged merge requests, but a closed list is every non-open one
    // on the other forges, so read merged and closed separately (a full list of either grows the
    // caller's limit, keeping the truncation check honest).
    if (filter.state === 'closed') {
      return [...listCli<GlabMrRow>([...base, '--merged'], limit), ...listCli<GlabMrRow>([...base, '--closed'], limit)].map(mapMr);
    }
    const args = [...base];
    // `glab mr list` shows opened merge requests only unless told otherwise; merged ones need --all.
    if (filter.state === 'all') args.push('--all');
    return listCli<GlabMrRow>(args, limit).map(mapMr);
  }

  async closedPrsOf(branches: readonly string[]): Promise<{ prs: ForgePr[]; truncated: boolean }> {
    const lists = branches.flatMap((branch) =>
      ['--merged', '--closed'].map((state) => listCli<GlabMrRow>(['mr', 'list', ...this.repoFlag(), '--source-branch', branch, state], API_PAGE)),
    );
    return { prs: lists.flat().map(mapMr), truncated: lists.some((list) => list.length >= API_PAGE) };
  }

  /** Read from the API, because `glab mr view` prints no `merge_status`. Any status but the two settled ones is a check still to come. */
  async prView(number: number): Promise<ForgePr> {
    const row = runGlabJson<GlabMrRow>(['api', `projects/${encodeURIComponent(this.repo)}/merge_requests/${number}`]);
    const pr = mapMr(row);
    if (pr.state !== 'OPEN' || pr.mergeable === false) return pr;
    return { ...pr, mergeable: row.merge_status === 'can_be_merged' ? true : row.merge_status === 'cannot_be_merged' ? false : null };
  }

  async prCreate(params: PrCreateParams): Promise<ForgePr> {
    return mapMr(
      glabApiJson<GlabMrRow>(`projects/${encodeURIComponent(this.repo)}/merge_requests`, 'POST', {
        title: params.title,
        description: params.body,
        source_branch: params.head,
        target_branch: params.base,
      }),
    );
  }

  async prComment(number: number, body: string): Promise<void> {
    runGlabText(['mr', 'note', String(number), ...this.repoFlag(), '--message', body]);
  }

  async prClose(number: number): Promise<void> {
    runGlabText(['mr', 'close', String(number), ...this.repoFlag()]);
  }

  async labelAdd(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    const kind = entity.type === 'issue' ? 'issue' : 'mr';
    runGlabText([kind, 'update', String(entity.number), ...this.repoFlag(), '--label', labels.join(',')]);
  }

  async labelRemove(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    const kind = entity.type === 'issue' ? 'issue' : 'mr';
    runGlabText([
      kind,
      'update',
      String(entity.number),
      ...this.repoFlag(),
      '--unlabel',
      labels.join(','),
    ]);
  }

  // A `glab ci status` failure used to collapse to `[]` — indistinguishable from "no pipeline
  // configured" (issue #864). The merge gate reads an empty check list as nothing blocking the
  // merge, so a swallowed CLI failure here reads as CI green it never actually observed. Let the
  // error propagate instead, matching `GitHubForgeAdapter.prChecks` (github.ts), which has never
  // caught here — the caller must fail closed on a rejected `prChecks()`, not treat it as a clean
  // check list (V-INT-01: one adapter behavior for the shared `ForgeAdapter` interface method).
  //
  // `glab ci status` wraps GitLab's `GetPipeline` — a single aggregate object, not a per-job
  // array — so synthesizing checks from it can only ever produce one `{ name: 'pipeline' }` row
  // regardless of how many jobs actually ran, violating the `ForgeAdapter` contract's per-check
  // shape that `gitea.ts`/`github.ts` both honor (V-SOLID-03). Reading GitLab's public REST API
  // directly via `glab api` (parallel to `runGhApiJsonAsync` in cli.ts) gives one row per real
  // pipeline job instead.
  async claim(issue: number, lane: string, user: string, lease?: ClaimLease): Promise<ClaimResult> {
    return claimIssue(this.claimOps(), issue, lane, user, lease);
  }

  async release(issue: number, lane: string): Promise<ReleaseResult> {
    return releaseIssue(this.claimOps(), issue, lane, await this.viewerLogin());
  }

  async setPhase(target: PhaseTarget, phase: LifecyclePhase): Promise<PhaseResult> {
    return setTargetPhase(this.phaseOps(), target, phase);
  }

  async clearPhase(target: PhaseTarget): Promise<ClearPhaseResult> {
    return clearTargetPhase(this.phaseOps(), target);
  }

  private listNotesRaw(issue: number): GlabNote[] {
    return this.readNotes(this.notesEndpoint(issue));
  }

  private listMrNotesRaw(mr: number): GlabNote[] {
    return this.readNotes(`projects/${encodeURIComponent(this.repo)}/merge_requests/${mr}/notes`);
  }

  private readNotes(endpoint: string): GlabNote[] {
    return readAllRows(
      'note list',
      (page, perPage) => glabApiJson<GlabNote[]>(`${endpoint}?per_page=${perPage}&page=${page}&sort=asc&order_by=created_at`) ?? [],
    );
  }

  private notesEndpoint(issue: number): string {
    return `projects/${encodeURIComponent(this.repo)}/issues/${issue}/notes`;
  }

  associationReader(): (author: ForgeAuthor) => Promise<string> {
    const read = this.accessReader();
    return async ({ login, id }) => {
      if (id === undefined) throw new Error(`GitLab gave no user id for ${login}`);
      return read(id);
    };
  }

  /**
   * No GitLab row carries an author-association field, so it comes from the project access level: a 404 means "not a member"
   * (`NONE`), with `unknownAccess` a 403 answers `null`, and any other failure throws, so an unread level is never an owner's.
   */
  private accessReader(): (authorId: number) => string;
  private accessReader(unknownAccess: boolean): (authorId: number) => string | null;
  private accessReader(unknownAccess = false): (authorId: number) => string | null {
    const associations = new Map<number, string | null>();
    return (authorId) => {
      const known = associations.get(authorId);
      if (known !== undefined) return known;
      let level = 0;
      try {
        level = glabApiJson<{ access_level?: number }>(`projects/${encodeURIComponent(this.repo)}/members/all/${authorId}`)?.access_level ?? 0;
      } catch (error) {
        if (unknownAccess && isForbidden(String(error))) {
          associations.set(authorId, null);
          return null;
        }
        if (!isUnavailable(String(error))) throw error;
      }
      const association = level >= 50 ? 'OWNER' : level >= 30 ? 'COLLABORATOR' : 'NONE';
      associations.set(authorId, association);
      return association;
    };
  }

  private mapGlabNotes(notes: GlabNote[], unknownAccess = false): IssueComment[] {
    const associationOf = this.accessReader(unknownAccess);
    return notes.map((n) => ({
      id: n.id,
      body: n.body ?? '',
      createdAt: n.created_at ?? null,
      authorAssociation: n.system || n.author?.id == null ? null : associationOf(n.author.id),
      ...(n.author?.username ? { authorLogin: n.author.username } : {}),
    }));
  }

  /** One access lookup per distinct author (`accessReader`). A system note or an author-less note answers `null`. */
  async issueComments(issue: number, wants?: (body: string) => boolean, unknownAccess = false): Promise<IssueComment[]> {
    const notes = this.listNotesRaw(issue);
    return this.mapGlabNotes(wants ? notes.filter((n) => !n.system && wants(n.body ?? '')) : notes, unknownAccess);
  }

  async prComments(mr: number): Promise<IssueComment[]> {
    return this.mapGlabNotes(this.listMrNotesRaw(mr));
  }

  async upsertStateComment(issue: number, markerPrefix: string, body: string): Promise<'created' | 'updated'> {
    const base = this.notesEndpoint(issue);
    return upsertStateCommentWithOps(
      {
        listComments: async () => this.listNotesRaw(issue).map((n) => ({ id: n.id, body: n.body ?? '' })),
        createComment: async (text) => {
          await this.issueComment(issue, text);
        },
        updateComment: async (id, text) => {
          glabApiJson(`${base}/${id}?body=${encodeURIComponent(text)}`, 'PUT');
        },
      },
      markerPrefix,
      body,
    );
  }

  private ensurePhaseLabel(label: string, spec: PhaseLabelSpec): void {
    const query = `name=${encodeURIComponent(label)}&color=${encodeURIComponent(`#${spec.color}`)}&description=${encodeURIComponent(spec.description)}`;
    try {
      glabApiJson(`projects/${encodeURIComponent(this.repo)}/labels?${query}`, 'POST');
    } catch (error) {
      if (!/already exists|409/i.test(String(error))) throw error;
    }
  }

  private phaseOps(): PhaseOps {
    return {
      readLabels: async (target) => {
        if (target.type === 'issue') {
          const row = glabApiJson<GlabIssueRow>(`projects/${encodeURIComponent(this.repo)}/issues/${target.number}`);
          return mapIssue(row).labels.map((l) => l.name);
        }
        return requireLabels((await this.prView(target.number)).labels, target);
      },
      ensureLabel: async (label, spec) => this.ensurePhaseLabel(label, spec),
      labelAdd: (target, label) => this.labelAdd(target, [label]),
      labelRemove: (target, label) => this.labelRemove(target, [label]),
    };
  }

  async viewerLogin(): Promise<string> {
    return glabApiJson<{ username: string }>('user').username;
  }

  /**
   * GitLab creates a label on first use, so `ensureLabel` is a no-op. Assignees are set as a whole
   * id list in the query string, so the existing `glabApiJson` helper needs no body flag.
   */
  private claimOps(): ClaimOps {
    const endpoint = (issue: number) => `projects/${encodeURIComponent(this.repo)}/issues/${issue}`;
    const userId = (username: string): number => {
      const [found] = glabApiJson<Array<{ id: number }>>(`users?username=${encodeURIComponent(username)}`);
      if (!found) throw new Error(`GitLab user ${username} not found`);
      return found.id;
    };
    const setAssignees = (issue: number, ids: number[]) => {
      glabApiJson(`${endpoint(issue)}?${ids.length ? ids.map((id) => `assignee_ids[]=${id}`).join('&') : 'assignee_ids[]='}`, 'PUT');
    };
    const idsOf = (issue: number): number[] => (glabApiJson<GlabIssueRow>(endpoint(issue)).assignees ?? []).flatMap((a) => (a.id === undefined ? [] : [a.id]));
    return {
      read: async (issue) => {
        const mapped = mapIssue(glabApiJson<GlabIssueRow>(endpoint(issue)));
        return { state: mapped.state, labels: mapped.labels.map((l) => l.name), assignees: mapped.assignees ?? [], updatedAt: mapped.updatedAt };
      },
      prActivity: async (issue, trusted) => readClosingPrActivity(await this.prList({ state: 'open', limit: 100 }), issue, this.associationReader(), trusted),
      ensureLabel: async () => {},
      labelAdd: (issue, label) => this.labelAdd({ type: 'issue', number: issue }, [label]),
      labelRemove: (issue, label) => this.labelRemove({ type: 'issue', number: issue }, [label]),
      assign: async (issue, user) => setAssignees(issue, [...new Set([...idsOf(issue), userId(user)])]),
      unassign: async (issue, user) => {
        const id = userId(user);
        setAssignees(issue, idsOf(issue).filter((x) => x !== id));
      },
    };
  }

  /**
   * The pipeline GitLab judges `head` by: the newest merge request pipeline that ran on it, else the newest branch one. A
   * merged-results pipeline runs on a merge commit made of the target branch and the head, so that commit's parents tell
   * which head it tested; only the newest one of each ref is asked, because an older one tested the same head or an earlier
   * one. A merge train that squashes, rebases or fast-forwards has no commit with the head as a parent. An older pipeline of
   * the head makes it likely that the train started from it, but a force push back to that head looks the same. So such a
   * train can hold the merge request while it runs or when it failed, and a passed one is left out.
   */
  private headPipeline(pipelines: GlabPipelineRow[], head: string): GlabPipelineRow | undefined {
    const asked = new Set<string>();
    let ofBranch: GlabPipelineRow | undefined;
    let unprovenTrain: GlabPipelineRow | undefined;
    for (const pipeline of pipelines.slice().sort((a, b) => b.id - a.id)) {
      const kind = MR_PIPELINE_REF.exec(pipeline.ref ?? '')?.[1];
      if (pipeline.sha !== head) {
        if (!kind || kind === 'head' || asked.has(kind)) continue;
        asked.add(kind);
        const commit = runGlabJson<{ parent_ids?: string[] }>(['api', `projects/${encodeURIComponent(this.repo)}/repository/commits/${pipeline.sha}`]);
        if (!commit.parent_ids?.includes(head)) {
          if (kind === 'train' && pipeline.status !== 'success') unprovenTrain = pipeline;
          continue;
        }
      }
      if (unprovenTrain) return unprovenTrain;
      if (kind) return pipeline;
      ofBranch ??= pipeline;
    }
    return ofBranch;
  }

  /** The jobs of the head commit's pipeline, and its own state when they do not tell it. A merge request whose pipelines all ran on another commit has one queued check. */
  async prChecks(number: number): Promise<ForgeCheck[]> {
    const project = encodeURIComponent(this.repo);
    const pipelines = readAllRows(`merge request !${number} pipeline list`, (page, perPage) =>
      runGlabJson<GlabPipelineRow[]>(['api', `projects/${project}/merge_requests/${number}/pipelines?per_page=${perPage}&page=${page}`]),
    );
    if (pipelines.length === 0) return [];
    const { sha: head } = runGlabJson<GlabMrRow>(['api', `projects/${project}/merge_requests/${number}`]);
    if (!head) throw new Error(`merge request !${number} has no head commit, so no pipeline can be matched to it`);
    const latest = this.headPipeline(pipelines, head);
    if (!latest) return [{ name: 'pipeline for the head commit', status: 'QUEUED', conclusion: null }];
    const jobs = readAllRows(`pipeline ${latest.id} job list`, (page, perPage) =>
      runGlabJson<GlabJobRow[]>(['api', `projects/${project}/pipelines/${latest.id}/jobs?per_page=${perPage}&page=${page}`]),
    ).map(mapGitlabJob);
    return [...jobs, ...unlistedState(latest, jobs)];
  }
}

export function createGitLabAdapter(repo: string): GitLabForgeAdapter {
  return new GitLabForgeAdapter(repo);
}
