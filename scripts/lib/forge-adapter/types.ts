import type { ClearPhaseResult, LifecyclePhase, PhaseResult, PhaseTarget } from './phase.ts';

/** Supported forge backends — ADR-027 */
export type ForgeType = 'github' | 'gitea' | 'gitlab';

export interface ForgeIssue {
  number: number;
  title: string;
  body: string;
  labels: Array<{ name: string }>;
  milestone: { title: string } | null;
  state: 'OPEN' | 'CLOSED';
  /** Set when the number is a pull request's: the issue read of a forge answers for both, a list never holds one. */
  pullRequest?: boolean;
  /** Assignee logins; absent when the channel does not report them. */
  assignees?: string[];
  /** Last update time; absent when the channel does not report it. */
  updatedAt?: string | null;
  /** When a closed issue was closed; absent when the channel does not report it. */
  closedAt?: string | null;
  /** Why it was closed (`completed`, `not_planned`, `duplicate`); absent when the channel does not report it (Gitea and GitLab have none). */
  stateReason?: string | null;
  /** Who filed it; absent when the channel does not report it. */
  author?: ForgeAuthor;
  /** The author's association with the repo (`OWNER`, `NONE`, …); absent when the row does not state it (`associationReader`). */
  authorAssociation?: string;
  /** The association was asked for and the read failed (`withAssociations`), so nothing is known about the author. */
  associationUnread?: boolean;
}

/** An account as the forge names it (GitHub: a bot is `name[bot]`); `id` is set where the forge looks a member up by it. */
export interface ForgeAuthor {
  login: string;
  id?: number;
}

/** One comment of an issue as `issueComments` reads it. */
export interface IssueComment {
  id: number;
  body: string;
  createdAt: string | null;
  /** The forge's author-association word (GitHub: OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE, ...); null when the forge did not say. */
  authorAssociation: string | null;
  /** The author's login as the forge spells it (`name[bot]` for a GitHub App); absent when the forge did not say. */
  authorLogin?: string;
}

export interface ForgePr {
  number: number;
  title: string;
  body: string;
  headRefName: string;
  headRefOid?: string;
  /** Branch the PR targets; absent when the channel does not report it. */
  baseRefName?: string;
  /** `owner/name` of the repository holding the head branch; absent when unknown or deleted. */
  headRepo?: string;
  /** True when the head branch lives in another repository, so it can never be a base branch. */
  headRepoIsFork?: boolean;
  /** Who opened it, and their association with the repo: as on `ForgeIssue`. */
  author?: ForgeAuthor;
  authorAssociation?: string;
  associationUnread?: boolean;
  draft?: boolean;
  createdAt?: string | null;
  /** Last update time; absent when the channel does not report it. */
  updatedAt?: string | null;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  mergedAt: string | null;
  /** When a closed or merged PR was closed; absent when the channel does not report it. */
  closedAt?: string | null;
  /** Label names; absent when the channel does not report them. */
  labels?: string[];
  /** False when the forge reports a conflict, true when it reports none, null when it has not computed it yet; absent when the channel does not report it. */
  mergeable?: boolean | null;
  /**
   * Size of the change, read by `prView` where the forge reports it (GitHub and Gitea do; a list row
   * and every GitLab row do not). Absent means unknown, never zero.
   */
  additions?: number;
  deletions?: number;
  changedFiles?: number;
}

/** `ok` is true only when the base read back after the change equals the requested base. */
export interface PrChangeBaseResult {
  ok: boolean;
  base: string | null;
  detail?: string;
}

/**
 * `UPDATED`: the forge accepted the request (merge is asynchronous, the head changes and CI reruns).
 * `CONFLICT`: the base cannot merge into the head cleanly. `STALE-HEAD`: the head moved past
 * `expectedHeadSha`. `UNSUPPORTED`: the backend has no safe equivalent (never a throw, so the caller
 * falls back to the local path). `FAILED`: any other failure, with the forge's text in `detail`.
 */
export interface PrUpdateBranchResult {
  verdict: 'UPDATED' | 'CONFLICT' | 'STALE-HEAD' | 'UNSUPPORTED' | 'FAILED';
  detail?: string;
}

/** The `ForgePr` size fields for the counts a forge row carried; a count it did not carry stays absent. */
export const sizeFacts = (additions?: number, deletions?: number, changedFiles?: number): Pick<ForgePr, 'additions' | 'deletions' | 'changedFiles'> => ({
  ...(additions === undefined ? {} : { additions }),
  ...(deletions === undefined ? {} : { deletions }),
  ...(changedFiles === undefined ? {} : { changedFiles }),
});

export interface ForgeCheck {
  name: string;
  status: 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED';
  conclusion:
    | 'SUCCESS'
    | 'FAILURE'
    | 'NEUTRAL'
    | 'CANCELLED'
    | 'SKIPPED'
    | 'ACTION_REQUIRED'
    | 'TIMED_OUT'
    | 'STARTUP_FAILURE'
    | 'STALE'
    | null;
  /** ISO 8601 start time of the check run. */
  startedAt?: string;
  /** Forge-assigned check-run id. */
  runId?: number;
  /** Forge-assigned id of the check suite the run belongs to. */
  suiteId?: number;
  /** Producer key from `suiteProducers`, set only when proved. */
  producer?: string;
}

export interface ForgeAuthStatus {
  ok: boolean;
  forge: ForgeType;
  host: string | null;
  detail?: string;
}

export interface IssueListFilter {
  state?: 'open' | 'closed' | 'all';
  labels?: string[];
  milestone?: string;
  limit?: number;
}

export interface IssueCreateParams {
  title: string;
  body: string;
  labels?: string[];
}

export interface IssueEditParams {
  title?: string;
  body?: string;
}

export interface PrCreateParams {
  title: string;
  body: string;
  head: string;
  base: string;
}

/** Merge switches of a repository; Gitea spells the merge-commit and rebase switches differently from GitHub. */
export type RepoMergeSettings = {
  allow_squash_merge?: boolean;
  squash_merge_commit_message?: string;
  allow_merge_commit?: boolean;
  allow_merge_commits?: boolean;
  allow_rebase_merge?: boolean;
  allow_rebase?: boolean;
};

/**
 * One "blocked by" edge on the forge: issue or pull request `number` of `repo` (`owner/name`).
 * GitHub and Gitea number issues and PRs in one sequence; GitLab numbers issues (`#N`) and merge
 * requests (`!N`) apart, so `kind` names which one `number` is. `via` is set on a read: the channel
 * the edge was found in, so a write keeps an edge it cannot place anywhere else where it was.
 */
export interface DependencyRef {
  repo: string;
  number: number;
  kind: 'issue' | 'pr';
  via?: 'native' | 'body';
}

/**
 * Whose blockers: a queue issue and its open PR. GitHub's and Gitea's native "blocked by" edges
 * join two ISSUES (GitHub answers 422 "Source issue may only be an issue" for a PR), so they are
 * read and written on `issue`; GitLab's join merge requests, so on `pr`. Body lines live in the PR
 * body. `issue` is null for a PR with no queue issue: its edges are body lines only. `pr` is null
 * for a queue issue with no PR yet: only the native channel acts, the body channel is a no-op.
 */
export interface DependencyTarget {
  issue: number | null;
  pr: number | null;
}

/**
 * The children of one parent issue as the forge lists them; `supported` is false when the forge has no native sub-issues.
 * `unread` says why this one parent could not be read: `children` is then empty and proves nothing.
 */
export interface SubIssueList {
  supported: boolean;
  children: number[];
  unread?: string;
}

/**
 * The blockers declared on the forge: native "blocked by" edges plus the `Blocked by #N` lines of
 * the PR body. `native` is false when the forge answered that the native feature does not exist
 * here (HTTP 404/410), so every edge is a body line; any other failure throws.
 */
export interface ForgeDependencies {
  native: boolean;
  blockedBy: DependencyRef[];
}

/**
 * One claim of an issue for a lane (ADR-054 C4). `HELD`: another lane holds a live claim (`held_by`).
 * `RECLAIMED`: a stale claim was taken over. `CLOSED`: the issue is closed, nothing was written.
 * `CLEAR`: a probe-only call found nothing holding the issue and wrote nothing.
 * `held_by` is one token: a lane, `open-pr`, `branch:<ref>`, or `label:<name>`.
 */
export interface ClaimResult {
  verdict: 'CLAIMED' | 'ALREADY-OWN' | 'RECLAIMED' | 'HELD' | 'CLOSED' | 'CLEAR';
  held_by?: string;
}

export interface ReleaseResult {
  verdict: 'RELEASED' | 'NOT-HELD';
}

export interface ClaimLease {
  leaseHours: number;
  /** Epoch ms; defaults to the clock. */
  now?: number;
  /** What the caller knows beyond the forge snapshot; absent means a plain lane claim. */
  guard?: ClaimGuard;
}

export interface ClaimGuard {
  /** Look for a peer only: no label or assignee write, and `lane` and `user` are never read (pass ''). Own lanes are `ownLanes` when given, else the legacy claude/blackhole pair. */
  probeOnly?: boolean;
  /** The queue entry already links its own PR, so an open PR is not a peer's. */
  hasOwnPr?: boolean;
  /** Remote branches with their committer dates; a recent non-own issue branch holds the issue. */
  branches?: Array<{ ref: string; committedAt: string }>;
  /** The entry carries a live adoption marker: its PR, lane label and head branch are the campaign's to carry, so only a closed issue holds it. */
  adopted?: boolean;
  /** The branch this campaign works the issue on, never a peer's. */
  ownBranch?: string | null;
  /** Lanes whose `in-progress:*` / `agent:*` labels count as this caller's own: added to the claiming lane (e.g. the host lane during an initiative claim), or the whole own set in a probe. */
  ownLanes?: readonly string[];
  /** Lanes whose claim ref on this issue ended: their `in-progress:*` label is a leftover, whatever its age. */
  lapsedLanes?: readonly string[];
  /** Labels under which the issue waits for the owner (`ownerHoldLabelsOf`): one on the issue holds it as `label:<name>`, with nothing written. */
  holdLabels?: readonly string[];
  /** `trusted_authors` of the campaign (`readTrustedAuthors`): an open fork PR of a listed author holds the issue like a member's. */
  trusted?: ReadonlySet<string>;
}

export interface ForgeAdapterConfig {
  repo: string;
  forge?: ForgeType;
  /** The working copy whose origin names a Gitea instance when `repo` carries no host; the working directory by default. */
  checkout?: string;
}

/** One open GitHub native stack: its members in API order (never trusted as stack order) and their head refs. */
export type ForgeStack = {
  number: number;
  open: boolean;
  base: string;
  members: { number: number; state: string; headRef: string; headSha: string }[];
};

export interface ForgeAdapter {
  readonly forge: ForgeType;
  readonly repo: string;

  authStatus(): Promise<ForgeAuthStatus>;

  issueList(filter: IssueListFilter): Promise<ForgeIssue[]>;
  /** One issue by number; null only when the forge says it is not in this repo (HTTP 404/410, or moved). Any other failure throws. */
  issueView(number: number): Promise<ForgeIssue | null>;
  issueCreate(params: IssueCreateParams): Promise<ForgeIssue>;
  issueEdit(number: number, params: IssueEditParams): Promise<void>;
  issueClose(number: number, reason: 'completed' | 'not_planned' | 'duplicate'): Promise<void>;
  issueComment(number: number, body: string): Promise<void>;

  prList(filter?: { state?: 'open' | 'closed' | 'all'; limit?: number }): Promise<ForgePr[]>;
  /**
   * The merged and closed pull requests whose head is one of `branches`, in one read however long the history is; other
   * heads may be among them. `truncated`: the read ended before the history did, so a branch without a row proves nothing.
   */
  closedPrsOf(branches: readonly string[]): Promise<{ prs: ForgePr[]; truncated: boolean }>;
  prView(number: number): Promise<ForgePr>;
  prCreate(params: PrCreateParams): Promise<ForgePr>;
  prComment(number: number, body: string): Promise<void>;
  /** Every comment of a pull request / merge request, oldest first. */
  prComments?(number: number): Promise<IssueComment[]>;
  /** Closes an open pull request without deleting its branch. */
  prClose?(number: number): Promise<void>;

  labelAdd(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void>;
  labelRemove(entity: { type: 'issue' | 'pr'; number: number }, labels: string[]): Promise<void>;

  prChecks(number: number): Promise<ForgeCheck[]>;

  /** Every path the PR changes; both sides of a rename. Throws when the list may be truncated. */
  prFiles(number: number): Promise<string[]>;
  /** Retargets the PR, then reads the base back: exit status is not evidence the base moved. */
  prChangeBase(number: number, base: string): Promise<PrChangeBaseResult>;
  /** Merges the base into the PR head server-side, only while the head is still `expectedHeadSha`. Never force-pushes, never throws on a forge refusal. */
  prUpdateBranch(number: number, expectedHeadSha: string): Promise<PrUpdateBranchResult>;

  /** The target's forge-declared blockers (native edges and PR-body lines), each once. */
  getDependencies(target: DependencyTarget): Promise<ForgeDependencies>;
  /** Open native stacks with their open members; GitHub only, so Gitea and GitLab leave it out. A failed read throws, never `[]`. */
  stacks?(): Promise<ForgeStack[]>;
  /**
   * Makes the target's blockers exactly `blockedBy`: native edges where the forge holds them, a
   * PR-body line otherwise; edges and lines outside the set are removed. Writes nothing when the
   * set already matches. Returns the set read back after the write.
   */
  setDependencies(target: DependencyTarget, blockedBy: DependencyRef[]): Promise<ForgeDependencies>;

  /** The same-repo children of `parent` (native sub-issues); `supported: false` when the forge has none (404/410, or no such API). */
  getSubIssues(parent: number): Promise<SubIssueList>;
  /** Links `child` under `parent`. Refuses a pull request and never replaces a parent the child already has. */
  addSubIssue(parent: number, child: number): Promise<void>;
  removeSubIssue(parent: number, child: number): Promise<void>;

  /**
   * Claims the issue for `lane`: adds `in-progress:<lane>` and assigns `user` (empty skips assignment). A live claim of
   * another lane answers `HELD` and writes nothing; a claim stale past the lease is taken over.
   */
  claim(issue: number, lane: string, user: string, lease?: ClaimLease): Promise<ClaimResult>;
  /** Removes the lane label and the authenticated user's assignment; `NOT-HELD` writes nothing. */
  release(issue: number, lane: string): Promise<ReleaseResult>;
  /** Sets a mutually exclusive `phase:*` label on an issue or PR (adds new before removing old; no-op when already set). */
  setPhase(target: PhaseTarget, phase: LifecyclePhase): Promise<PhaseResult>;
  /** Removes all `phase:*` labels from an issue or PR; no-op when none are present. */
  clearPhase(target: PhaseTarget): Promise<ClearPhaseResult>;
  /** Edits an existing issue comment containing `markerPrefix` in place, or creates one if absent. */
  upsertStateComment(issue: number, markerPrefix: string, body: string): Promise<'created' | 'updated'>;
  /**
   * Every comment of an issue, oldest first. A failed read throws, never `[]` or a part of the thread. Optional; see
   * `readOwnerDecisions` for an adapter without it. With `wants`, only the comments a person wrote whose body it accepts:
   * the forge is then asked for the access of those authors alone. An author whose access this account may not read (HTTP 403)
   * fails the read, or with `unknownAccess` gets a null `authorAssociation`; only a caller that is safe with an unknown author sets it.
   */
  issueComments?(issue: number, wants?: (body: string) => boolean, unknownAccess?: boolean): Promise<IssueComment[]>;
  /**
   * A reader of one author's association with the repo, for a forge whose rows do not state it (Gitea, GitLab). It asks once
   * per author, answers `NONE` for an account with no access, and throws when the access could not be read.
   */
  associationReader?(): (author: ForgeAuthor) => Promise<string>;
  /**
   * When the title or body of an issue was last edited (null: never), and when somebody other than its author last put `label`
   * on it (null: nobody). Only for a forge that states both. An update time is no substitute, because it does not
   * say what was updated. Gitea and GitLab state no edit time, so their adapters leave this out. `title` and `body` are the
   * text those times belong to, from the same read.
   */
  textTimes?(issue: number, label: string): Promise<{ title: string; body: string; edited: string | null; labelled: string | null }>;
  /** The login the forge CLI is authenticated as. */
  viewerLogin(): Promise<string>;
}
