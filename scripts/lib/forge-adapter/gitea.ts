import { probeGt, runGtApiJson } from './gt-cli.ts';
import { claimIssue, latestClosingPrActivity, releaseIssue, type ClaimOps } from './claim.ts';
import {
  clearPhase as clearTargetPhase,
  setPhase as setTargetPhase,
  upsertStateCommentWithOps,
  type ClearPhaseResult,
  type LifecyclePhase,
  type PhaseLabelSpec,
  type PhaseOps,
  type PhaseResult,
  type PhaseTarget,
} from './phase.ts';
import { isUnavailable, readDependencies, writeDependencies, type BodyChannel, type NativeDependencyChannel, type NativeEdge } from './dependencies.ts';
import {
  sizeFacts,
  type ClaimLease,
  type ClaimResult,
  type ReleaseResult,
  type DependencyRef,
  type DependencyTarget,
  type ForgeAdapter,
  type ForgeDependencies,
  type SubIssueList,
  type ForgeAuthStatus,
  type ForgeCheck,
  type ForgeIssue,
  type ForgePr,
  type IssueCreateParams,
  type IssueComment,
  type IssueEditParams,
  type IssueListFilter,
  type PrChangeBaseResult,
  type PrUpdateBranchResult,
  type PrCreateParams,
} from './types.ts';

type GiteaApiComment = { id: number; body?: string | null; created_at?: string | null; user?: { login?: string } | null };

/** Collaborator permission to the association word `forge-sync` gates owner decisions on; an unknown permission maps to `NONE`. */
const GITEA_PERMISSION_ASSOCIATION: Record<string, string> = { owner: 'OWNER', admin: 'OWNER', write: 'COLLABORATOR' };

/** Gitea REST issue row, as `gt api` prints it. */
type GiteaApiIssueRow = {
  number: number;
  title: string;
  body?: string | null;
  labels?: Array<{ id?: number; name: string }> | null;
  milestone?: { title: string } | null;
  state?: string;
  updated_at?: string | null;
  assignees?: Array<{ login?: string }> | null;
  pull_request?: unknown;
};

/** Gitea REST pull request row, as `gt api` prints it. */
type GiteaApiPrRow = {
  number: number;
  title: string;
  body?: string | null;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  closed_at?: string | null;
  draft?: boolean;
  created_at?: string | null;
  updated_at?: string | null;
  mergeable?: boolean | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  labels?: Array<{ name: string }> | null;
  head: { ref: string; sha: string; repo?: { full_name: string } | null };
  base: { ref: string; repo?: { full_name: string } | null };
};

/** One row of `GET issues/{n}/dependencies`: the blocking issue or pull request. */
type GiteaBlockerRow = { number: number; pull_request?: unknown; repository?: { full_name: string } | null };

const MAX_BLOCKER_PAGES = 20;

type GiteaApiFile = { filename: string; previous_filename?: string };

/** One commit status as Gitea reports it; `status` is pending, success, failure, error, warning or skipped. */
type GiteaCommitStatus = { context: string; status: string };

type GiteaCombinedStatus = { total_count?: number; statuses?: GiteaCommitStatus[] | null };

const API_PAGE = 50;
// Gitea caps a page at its configured MAX_RESPONSE_ITEMS and 3000 files is GitHub's own cap, so
// both walks stop at a bounded page count; the open-PR walk also checks the server's own total.
const MAX_FILE_PAGES = 60;
const MAX_STATUS_PAGES = 20;
const MAX_LABEL_PAGES = 20;

const MAX_LIST_PAGES = 100;

/** A repo's label name -> id map, read on first use and re-read after `invalidate`. */
type LabelIndex = { get(): Map<string, number>; invalidate(): void };

const STATUS_CONCLUSION: Record<string, ForgeCheck['conclusion']> = {
  success: 'SUCCESS',
  failure: 'FAILURE',
  error: 'FAILURE',
  warning: 'NEUTRAL',
  skipped: 'SKIPPED',
};

/** A state this adapter does not know reads as still running: never as a pass, never as a failure. */
export const mapGiteaStatus = (row: GiteaCommitStatus): ForgeCheck => {
  const conclusion = STATUS_CONCLUSION[row.status];
  return conclusion ? { name: row.context, status: 'COMPLETED', conclusion } : { name: row.context, status: 'IN_PROGRESS', conclusion: null };
};

export const mapGiteaApiPr = (row: GiteaApiPrRow): ForgePr => {
  const baseRepo = row.base.repo?.full_name;
  const merged = row.merged === true || !!row.merged_at;
  return {
    number: row.number,
    title: row.title,
    body: row.body ?? '',
    headRefName: row.head.ref,
    headRefOid: row.head.sha,
    baseRefName: row.base.ref,
    headRepoIsFork: baseRepo && row.head.repo !== undefined ? row.head.repo === null || row.head.repo.full_name !== baseRepo : undefined,
    draft: row.draft,
    createdAt: row.created_at,
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
    state: merged ? 'MERGED' : (row.state ?? 'open').toLowerCase() === 'closed' ? 'CLOSED' : 'OPEN',
    mergedAt: row.merged_at ?? null,
    ...(row.closed_at ? { closedAt: row.closed_at } : {}),
    labels: row.labels?.map((l) => l.name),
    mergeable: row.mergeable,
    ...sizeFacts(row.additions, row.deletions, row.changed_files),
  };
};

const totalCount = (headers: string): number | null => {
  const m = headers.match(/x-total-count:\s*(\d+)/i);
  return m ? Number(m[1]) : null;
};

/** `owner/name` without the host prefix a `host/owner/name` repo string may carry. */
export const giteaApiSlug = (repo: string): string => repo.split('/').slice(-2).join('/');

/**
 * Retargets a pull request through `gt api` (`PATCH repos/{owner}/{repo}/pulls/N` with `{base}`),
 * then reads `base.ref` back with a `GET`: the PATCH's exit status is not evidence the base moved.
 * Synchronous so the stack-repair CLI can call it; throws when either call fails.
 */
export const changeGiteaPrBase = (repo: string, number: number, base: string): PrChangeBaseResult => {
  const endpoint = `repos/${giteaApiSlug(repo)}/pulls/${number}`;
  runGtApiJson('PATCH', endpoint, { base });
  const actual = runGtApiJson<GiteaApiPrRow>('GET', endpoint).data.base.ref;
  return actual === base
    ? { ok: true, base: actual }
    : { ok: false, base: actual, detail: `base is ${actual} after the change, expected ${base}` };
};

function mapIssue(row: GiteaApiIssueRow): ForgeIssue {
  const assignees = row.assignees?.map((a) => a.login ?? '').filter(Boolean);
  return {
    number: row.number,
    title: row.title,
    body: row.body ?? '',
    labels: row.labels ?? [],
    milestone: row.milestone ?? null,
    state: (row.state ?? 'open').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN',
    ...(row.pull_request ? { pullRequest: true } : {}),
    ...(assignees ? { assignees } : {}),
    ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
  };
}

export class GiteaForgeAdapter implements ForgeAdapter {
  readonly forge = 'gitea' as const;

  constructor(readonly repo: string) {}

  async authStatus(): Promise<ForgeAuthStatus> {
    const segments = this.repo.split('/');
    const host = segments.length > 2 ? segments[0] : null;
    const probe = probeGt(host);
    return probe.ok ? { ok: true, forge: 'gitea', host } : { ok: false, forge: 'gitea', host: null, detail: probe.detail };
  }

  async issueList(filter: IssueListFilter = {}): Promise<ForgeIssue[]> {
    const labels = filter.labels?.length ? `&labels=${encodeURIComponent(filter.labels.join(','))}` : '';
    const query = `type=issues&state=${filter.state ?? 'open'}${labels}`;
    return this.listRest<GiteaApiIssueRow>('issues', query, filter.limit ?? 200, 'issue').map(mapIssue);
  }

  async issueView(number: number): Promise<ForgeIssue | null> {
    try {
      return mapIssue(runGtApiJson<GiteaApiIssueRow>('GET', `repos/${this.apiSlug()}/issues/${number}`).data);
    } catch (error) {
      if (isUnavailable(String(error))) return null;
      throw error;
    }
  }

  async issueCreate(params: IssueCreateParams): Promise<ForgeIssue> {
    const body: Record<string, unknown> = { title: params.title, body: params.body };
    if (params.labels?.length) body.labels = this.labelIds(params.labels);
    return mapIssue(runGtApiJson<GiteaApiIssueRow>('POST', `repos/${this.apiSlug()}/issues`, body).data);
  }

  /** Gitea's REST create takes label ids; an unknown name fails here rather than filing the issue unlabelled. */
  private labelIds(names: string[], index: LabelIndex = this.labelIndex()): number[] {
    return names.map((name) => {
      const id = index.get().get(name);
      if (id === undefined) throw new Error(`label "${name}" does not exist in ${this.repo}`);
      return id;
    });
  }

  /**
   * Gitea (1.24 at least) stores a second label under a name already taken instead of rejecting the
   * create, so a repo can hold duplicates: the lowest id is the canonical one, so every caller
   * resolves a name to the same label and never spreads issues across its copies.
   */
  private listLabels(): Map<string, number> {
    const ids = new Map<string, number>();
    let read = 0;
    let done = false;
    for (let page = 1; !done; page++) {
      if (page > MAX_LABEL_PAGES) throw new Error(`label list passed ${MAX_LABEL_PAGES} pages`);
      const { data, headers } = runGtApiJson<Array<{ id: number; name: string }>>('GET', `repos/${this.apiSlug()}/labels?page=${page}&limit=${API_PAGE}`);
      for (const l of data) {
        const known = ids.get(l.name);
        if (known === undefined || l.id < known) ids.set(l.name, l.id);
      }
      read += data.length;
      // A server may cap a page below the requested limit, so a short page is not the last one.
      const total = totalCount(headers);
      done = data.length === 0 || (total !== null && read >= total);
    }
    return ids;
  }

  /** One lazily read label listing, shared by every ensure and id lookup of a single adapter call. */
  private labelIndex(): LabelIndex {
    let names: Map<string, number> | null = null;
    return {
      get: () => (names ??= this.listLabels()),
      invalidate: () => {
        names = null;
      },
    };
  }

  async issueEdit(number: number, params: IssueEditParams): Promise<void> {
    const body: Record<string, string> = {};
    if (params.title) body.title = params.title;
    if (params.body) body.body = params.body;
    runGtApiJson('PATCH', `repos/${this.apiSlug()}/issues/${number}`, body);
  }

  async issueClose(number: number, _reason: 'completed' | 'not_planned' | 'duplicate'): Promise<void> {
    runGtApiJson('PATCH', `repos/${this.apiSlug()}/issues/${number}`, { state: 'closed' });
  }

  /** A pull request shares its index with the issues, so one comment endpoint serves both. */
  async issueComment(number: number, body: string): Promise<void> {
    runGtApiJson('POST', `repos/${this.apiSlug()}/issues/${number}/comments`, { body });
  }

  private apiSlug(): string {
    return giteaApiSlug(this.repo);
  }

  /**
   * One REST list, paged until the server's X-Total-Count is read; an empty page before that total
   * is an error, so a server page cap never truncates the list silently.
   */
  private listRest<T>(resource: 'issues' | 'pulls', query: string, limit: number, noun: string): T[] {
    const out: T[] = [];
    let total: number | null = null;
    for (let page = 1; page <= MAX_LIST_PAGES; page++) {
      const { data, headers } = runGtApiJson<T[]>('GET', `repos/${this.apiSlug()}/${resource}?${query}&page=${page}&limit=${API_PAGE}`);
      total ??= totalCount(headers);
      if (data.length === 0) {
        if (total !== null && out.length < total) {
          throw new Error(`${noun} list ended at ${out.length} rows before the server total of ${total}`);
        }
        return out;
      }
      out.push(...data);
      if (out.length >= limit || (total !== null && out.length >= total)) return out.slice(0, limit);
    }
    throw new Error(`${noun} list passed ${MAX_LIST_PAGES} pages`);
  }

  private listPrsRest(state: 'open' | 'closed' | 'all', limit: number): ForgePr[] {
    return this.listRest<GiteaApiPrRow>('pulls', `state=${state}`, limit, `${state} PR`).map(mapGiteaApiPr);
  }

  async prFiles(number: number): Promise<string[]> {
    const files: string[] = [];
    for (let page = 1; page <= MAX_FILE_PAGES; page++) {
      const { data } = runGtApiJson<GiteaApiFile[]>(
        'GET',
        `repos/${this.apiSlug()}/pulls/${number}/files?page=${page}&limit=${API_PAGE}`,
      );
      if (data.length === 0) return files;
      for (const row of data) {
        files.push(row.filename);
        if (row.previous_filename) files.push(row.previous_filename);
      }
    }
    throw new Error(`PR #${number} file list passed ${MAX_FILE_PAGES} pages and may be truncated`);
  }

  async prChangeBase(number: number, base: string): Promise<PrChangeBaseResult> {
    return changeGiteaPrBase(this.repo, number, base);
  }

  async prUpdateBranch(_number: number, _expectedHeadSha: string): Promise<PrUpdateBranchResult> {
    return { verdict: 'UNSUPPORTED', detail: 'gitea pulls/{n}/update has no expected-head guard, so a stale-head race cannot be excluded' };
  }

  async getDependencies(target: DependencyTarget): Promise<ForgeDependencies> {
    return readDependencies('gitea', this.apiSlug(), target, this.nativeDependencies(), this.prBodies());
  }

  async setDependencies(target: DependencyTarget, blockedBy: DependencyRef[]): Promise<ForgeDependencies> {
    return writeDependencies('gitea', this.apiSlug(), target, blockedBy, this.nativeDependencies(), this.prBodies());
  }

  /**
   * Gitea's issue dependencies, read and written on the queue issue with a same-repo issue as the
   * blocker, the same issue-to-issue shape as GitHub; a PR, cross-repo or issue-less blocker is a
   * PR-body line. A repo with dependencies turned off answers 404; any other failure, a 403
   * included, throws. Add and remove name the blocker by owner, repo and number.
   */
  private nativeDependencies(): NativeDependencyChannel {
    const endpoint = (issue: number) => `repos/${this.apiSlug()}/issues/${issue}/dependencies`;
    const meta = (ref: DependencyRef) => {
      const [owner, repo] = ref.repo.split('/');
      return { owner, repo, index: ref.number };
    };
    return {
      list: ({ issue }) => {
        if (issue == null) return [];
        const edges: NativeEdge[] = [];
        for (let page = 1; page <= MAX_BLOCKER_PAGES; page++) {
          let rows: GiteaBlockerRow[];
          try {
            rows = runGtApiJson<GiteaBlockerRow[]>('GET', `${endpoint(issue)}?page=${page}&limit=${API_PAGE}`).data ?? [];
          } catch (error) {
            if (page === 1 && isUnavailable(String(error))) return null;
            throw error;
          }
          for (const row of rows) {
            const ref: DependencyRef = { repo: row.repository?.full_name ?? this.apiSlug(), number: row.number, kind: row.pull_request ? 'pr' : 'issue' };
            edges.push({ ref, handle: ref.number });
          }
          if (rows.length < API_PAGE) return edges;
        }
        throw new Error(`issue #${issue} blocker list passed ${MAX_BLOCKER_PAGES} pages`);
      },
      holds: (ref, target) => target.issue != null && ref.repo === this.apiSlug() && ref.kind === 'issue',
      add: ({ issue }, ref) => {
        runGtApiJson('POST', endpoint(issue as number), meta(ref));
      },
      remove: ({ issue }, edge) => {
        runGtApiJson('DELETE', endpoint(issue as number), meta(edge.ref));
      },
    };
  }

  // Gitea has no sub-issue API: the sync reports the forge as unsupported and writes nothing.
  async getSubIssues(_parent: number): Promise<SubIssueList> {
    return { supported: false, children: [] };
  }

  async addSubIssue(_parent: number, _child: number): Promise<void> {}

  async removeSubIssue(_parent: number, _child: number): Promise<void> {}

  private prBodies(): BodyChannel {
    const endpoint = (pr: number) => `repos/${this.apiSlug()}/pulls/${pr}`;
    return {
      read: (pr) => runGtApiJson<GiteaApiPrRow>('GET', endpoint(pr)).data.body ?? '',
      write: (pr, body) => {
        runGtApiJson('PATCH', endpoint(pr), { body });
      },
    };
  }

  async prList(filter: { state?: 'open' | 'closed' | 'all'; limit?: number } = {}): Promise<ForgePr[]> {
    return this.listPrsRest(filter.state ?? 'open', filter.limit ?? 100);
  }

  async prView(number: number): Promise<ForgePr> {
    return mapGiteaApiPr(runGtApiJson<GiteaApiPrRow>('GET', `repos/${this.apiSlug()}/pulls/${number}`).data);
  }

  async prCreate(params: PrCreateParams): Promise<ForgePr> {
    const body = { title: params.title, body: params.body, head: params.head, base: params.base };
    return mapGiteaApiPr(runGtApiJson<GiteaApiPrRow>('POST', `repos/${this.apiSlug()}/pulls`, body).data);
  }

  async prComment(number: number, body: string): Promise<void> {
    await this.issueComment(number, body);
  }

  async prComments(number: number): Promise<IssueComment[]> {
    return this.issueComments(number);
  }

  async prClose(number: number): Promise<void> {
    runGtApiJson('PATCH', `repos/${this.apiSlug()}/pulls/${number}`, { state: 'closed' });
  }

  /** Gitea fails a label add on a name the repo lacks (GitHub and GitLab create it), so a missing one is created first. */
  async labelAdd(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    const index = this.labelIndex();
    for (const label of labels) this.ensureLabel(label, undefined, index);
    this.addLabels(entity, labels, index);
  }

  private addLabels(entity: { type: 'issue' | 'pr'; number: number }, labels: string[], index: LabelIndex = this.labelIndex()): void {
    if (labels.length === 0) return;
    runGtApiJson('POST', `repos/${this.apiSlug()}/issues/${entity.number}/labels`, { labels: this.labelIds(labels, index) });
  }

  /** Creates the label only when the listing lacks it: a create is never the existence check (see `listLabels`). */
  private ensureLabel(label: string, spec: PhaseLabelSpec | undefined, index: LabelIndex): void {
    if (index.get().has(label)) return;
    try {
      const { data } = runGtApiJson<{ id?: number } | null>('POST', `repos/${this.apiSlug()}/labels`, {
        name: label,
        color: spec ? `#${spec.color}` : '#1d76db',
        ...(spec?.description ? { description: spec.description } : {}),
      });
      if (typeof data?.id === 'number') index.get().set(label, data.id);
      else index.invalidate();
    } catch (error) {
      // A concurrent session may have created it between the listing and the create.
      if (!/already exists|HTTP\s*(?:409|422)/i.test(String(error))) throw error;
      index.invalidate();
    }
  }

  async labelRemove(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void> {
    this.removeLabels(entity, labels);
  }

  /**
   * Detaches by the ids the issue itself carries, not by the repo listing: under duplicate names
   * (see `listLabels`) an issue may carry any copy, or several, and each must go.
   */
  private removeLabels(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): void {
    if (labels.length === 0) return;
    const wanted = new Set(labels);
    const row = runGtApiJson<GiteaApiIssueRow>('GET', `repos/${this.apiSlug()}/issues/${entity.number}`).data;
    for (const label of row.labels ?? []) {
      if (!wanted.has(label.name)) continue;
      if (typeof label.id !== 'number') throw new Error(`#${entity.number} label "${label.name}" has no id to detach in ${this.repo}`);
      runGtApiJson('DELETE', `repos/${this.apiSlug()}/issues/${entity.number}/labels/${label.id}`);
    }
  }

  // CI is the combined commit status of the PR's head commit, read through the REST API (`gt pr
  // checks` would add a porcelain surface with no consumer here). A failed read throws rather than returning `[]`: an empty list means "no status was
  // reported" and a caller must never be able to mistake a swallowed failure for it (issue #864).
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

  private listCommentsRaw(issue: number): GiteaApiComment[] {
    return runGtApiJson<GiteaApiComment[]>('GET', `repos/${this.apiSlug()}/issues/${issue}/comments?limit=100`).data;
  }

  /**
   * Gitea comments carry no author-association field, so it comes from the author's permission on
   * this repo (one lookup per distinct author). A 404 means "not a collaborator" (`NONE`); any other
   * failure throws, so the caller never treats an unread permission as an owner's.
   */
  async issueComments(issue: number): Promise<IssueComment[]> {
    const associations = new Map<string, string>();
    const associationOf = (login: string): string => {
      const known = associations.get(login);
      if (known) return known;
      let permission = 'none';
      try {
        permission = runGtApiJson<{ permission?: string }>('GET', `repos/${this.apiSlug()}/collaborators/${encodeURIComponent(login)}/permission`).data?.permission ?? 'none';
      } catch (error) {
        if (!isUnavailable(String(error))) throw error;
      }
      const association = GITEA_PERMISSION_ASSOCIATION[permission] ?? 'NONE';
      associations.set(login, association);
      return association;
    };
    return this.listCommentsRaw(issue).map((c) => ({
      id: c.id,
      body: c.body ?? '',
      createdAt: c.created_at ?? null,
      authorAssociation: c.user?.login ? associationOf(c.user.login) : null,
    }));
  }

  async upsertStateComment(issue: number, markerPrefix: string, body: string): Promise<'created' | 'updated'> {
    return upsertStateCommentWithOps(
      {
        listComments: async () => this.listCommentsRaw(issue).map((c) => ({ id: c.id, body: c.body ?? '' })),
        createComment: async (text) => {
          await this.issueComment(issue, text);
        },
        updateComment: async (id, text) => {
          runGtApiJson('PATCH', `repos/${this.apiSlug()}/issues/comments/${id}`, { body: text });
        },
      },
      markerPrefix,
      body,
    );
  }

  private phaseOps(): PhaseOps {
    const index = this.labelIndex();
    return {
      readLabels: async (target) => {
        const row = runGtApiJson<GiteaApiIssueRow>('GET', `repos/${this.apiSlug()}/issues/${target.number}`).data;
        return (row.labels ?? []).map((l) => l.name);
      },
      ensureLabel: async (label, spec) => this.ensureLabel(label, spec, index),
      labelAdd: async (target, label) => this.addLabels(target, [label], index),
      labelRemove: async (target, label) => this.removeLabels(target, [label]),
    };
  }

  async viewerLogin(): Promise<string> {
    return runGtApiJson<{ login: string }>('GET', 'user').data.login;
  }

  /** Gitea resolves labels by name and fails on an unknown one, so `ensureLabel` creates it; assignees are replaced as a whole list. */
  private claimOps(): ClaimOps {
    const endpoint = (issue: number) => `repos/${this.apiSlug()}/issues/${issue}`;
    const index = this.labelIndex();
    const setAssignees = (issue: number, assignees: string[]) => {
      runGtApiJson('PATCH', endpoint(issue), { assignees });
    };
    return {
      read: async (issue) => {
        const row = runGtApiJson<GiteaApiIssueRow>('GET', endpoint(issue)).data;
        const mapped = mapIssue(row);
        return { state: mapped.state, labels: mapped.labels.map((l) => l.name), assignees: mapped.assignees ?? [], updatedAt: mapped.updatedAt };
      },
      prActivity: async (issue) => latestClosingPrActivity(this.listPrsRest('open', 100), issue),
      ensureLabel: async (label) => this.ensureLabel(label, undefined, index),
      labelAdd: async (issue, label) => this.addLabels({ type: 'issue', number: issue }, [label], index),
      labelRemove: async (issue, label) => this.removeLabels({ type: 'issue', number: issue }, [label]),
      assign: async (issue, user, current) => setAssignees(issue, [...current, user]),
      unassign: async (issue, user, current) => setAssignees(issue, current.filter((a) => a !== user)),
    };
  }

  async prChecks(number: number): Promise<ForgeCheck[]> {
    const sha = (await this.prView(number)).headRefOid;
    if (!sha) throw new Error(`PR #${number} reports no head commit to read CI for`);
    const rows: GiteaCommitStatus[] = [];
    for (let page = 1; page <= MAX_STATUS_PAGES; page++) {
      const { data } = runGtApiJson<GiteaCombinedStatus>('GET', `repos/${this.apiSlug()}/commits/${sha}/status?page=${page}&limit=${API_PAGE}`);
      const statuses = data?.statuses ?? [];
      if (statuses.length === 0) return rows.map(mapGiteaStatus);
      rows.push(...statuses);
      // `total_count` is the length of this page, not of the whole list: only a short page ends the read.
      if (statuses.length < API_PAGE) return rows.map(mapGiteaStatus);
    }
    throw new Error(`PR #${number} status list passed ${MAX_STATUS_PAGES} pages and may be truncated`);
  }
}

export function createGiteaAdapter(repo: string): GiteaForgeAdapter {
  return new GiteaForgeAdapter(repo);
}
