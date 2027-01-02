import { acceptanceOf, asHeld, awaitsAcceptance, holdNoteOf, INGEST_NOTE, isOutsidePr, isTrustedAuthor, isUnacceptedText, readTrustedAuthors, withoutHold, withoutText, type Acceptance } from './author-trust.ts';
import { extractPathTokens } from './backlog-hygiene.ts';
import { CAMPAIGN_BRANCH_TAIL, parseCampaignWorkerBranch } from './campaign-branch.ts';
import { parseDependsFromBody, parseEpicParentFromBody } from '../forge-deps.ts';
import { auditKey, isAuditIssue, issueMatchesScope, openAuditIssue, type CampaignScope } from '../forge-scope.ts';
import type { ForgeIssue, ForgePr } from './forge-adapter/types.ts';
import { parseFoldMarker, type PrLanding } from './forge-adapter/pr-landing.ts';
import { reviewOf } from './campaign-status/pr-signals.ts';
import { BEING_RESOLVED, DEFAULT_OWNER_GATE_LABEL, MERGE_ORDER_CYCLE_WAIT, foreignLaneLabel, isOwnLaneBranch, ownerGateLabelOf, ownerPendingLabelOf, waitReason } from './campaign-status/blocked-classes.ts';
import { closedIssues } from './campaign-status/merged.ts';
import { latestClosingPrActivity } from './forge-adapter/claim.ts';
import { STALE_PR_HOURS, supersededBy } from './pr-state.ts';
import type { ClaimView } from './claim-sync.ts';
import { DEFAULT_CLAIM_LEASE_HOURS, isClaimStale, LANE_LABEL_PREFIX, laneLabel, laneOfLabel } from './lane.ts';
import { parseParetoLine } from './pareto.ts';
import { liveMarker } from './record-adoption.ts';
import { ciLimitOf, DONE_STATUSES, isActiveHoldNote, isSameRepoKey, NEEDS_CHEF_LABEL, openIssuesOfPr, prReviewOf, roundsPrOf, takenBy, unmetDependencies, withoutPrReview } from './campaign-status/queue.ts';
import { hasNeedsChefLabel } from './merge-gate/merge-risk.ts';
import { ANOTHER_SESSION, isPeerHold } from './peer-campaigns.ts';
import { PARK_REASON } from './campaign-status/pending-decisions.ts';
import type { OpenAgentPr, PrFacts, QueueIssue, QueueJson, VerdictRead } from './campaign-status/types.ts';
import { isAgentPr } from './open-pr-cap.ts';
import { acceptanceItems } from './acceptance-criteria.ts';
import { loopIssueTitle } from './improvement-loop/next.ts';
import type { Loop } from './improvement-loop/read-loops.ts';
import { initiativeMembers } from './initiative-members.ts';
import { recordPrOutcomes } from './stop-rules.ts';

// `forge-sync.md` § Sync protocol steps 4, 5, 6 and 7 as one pure function: the queue as the forge
// has it. `scripts/forge-sync.ts` reads the forge and writes the result through the state write
// guard. Entries are never removed; an entry the forge did not list is kept unchanged.

/** A queue entry as the sync writes it: the fields `QueueIssue` reads plus the ingest-only ones. */
export type SyncedEntry = QueueIssue & Record<string, unknown>;

export type SyncInput = {
  /** The current `queue.json`; null on a fresh checkout. Not mutated. */
  queue: (QueueJson & { user_queue_order?: number[] }) | null;
  /** Open and closed issues; `state` tells them apart. */
  issues: ForgeIssue[];
  /** Open and merged PRs. */
  prs: ForgePr[];
  /** Every open pull request on the forge when read separately (e.g. `prs` hit `MERGED_PR_LIMIT` or a drain read them); absent reads the open rows of `prs`. */
  openPrs?: ForgePr[];
  /** The separate read of the open pull requests failed and `prs` is cut off: `open_agent_prs` keeps the earlier entries that neither `prs` nor `landings` shows as closed. */
  openPrsUnread?: boolean;
  scope: CampaignScope;
  config: { default_touch_paths?: string[]; touch_paths_by_label?: Record<string, string[]>; size_label_prefix?: string; trusted_authors?: unknown };
  /** `AcceptanceRules.accepted`: the issues of `acceptancesToRead` the owner accepted. Absent: none. */
  accepted?: ReadonlySet<number>;
  /** `AcceptanceRules.noAcceptance`. */
  noAcceptance?: boolean;
  now: string;
  /** The account's lane (ADR-054 C4). Absent or null: the legacy `claude`/`blackhole` ownership. */
  lane?: string | null;
  /** Hours without issue or PR activity before another lane's `in-progress:*` claim is stale (with or without a lane). */
  claimLeaseHours?: number;
  /** What the claim refs say (`claimView`); null when they could not be read, so a hold they gave is kept. Absent: no claim refs. */
  claims?: ClaimView | null;
  /** Issue number (queue key) → the live peer session claiming it (ADR-057, `peerClaims`). Absent: no peer. */
  peerClaims?: Record<string, string>;
  /** Peer records exist that could not be read: an `another session:` hold is kept, since its peer may be one of them. */
  peersUnreadable?: boolean;
  /** This session's id; with `livePeerSessions` it breaks a mutual hold (the higher id yields while the peer is live). */
  selfSession?: string;
  /** Sessions of the live peers, claiming or not. */
  livePeerSessions?: string[];
  /** PR number → its landing read for a PR outside the `prs` window (`readPrLanding`); null is an unreadable PR, absent a PR not read. */
  /**
   * Per PR number, the dating of its `ai-review:*` label (`readVerdictDates`). Present: the forge can date a label, and one
   * set before the current head, or not dated, records no verdict. Absent: the label is taken as it stands.
   */
  verdictReads?: Record<number, VerdictRead>;
  /** Issue number (queue key) → the reviewed head its approved review carries over from (`readPromotedReviews`). Absent: none carries. */
  promotedReviews?: Record<string, string>;
  landings?: Record<number, PrLanding | null>;
  /** Pull requests have a number series of their own (GitLab), so a dependency number names an issue and never one of `prs` or `landings`. */
  prsNumberedApart?: boolean;
  /** Dependency numbers outside the queue and both lists that the forge says are closed or merged (`readLandedDeps`). */
  landedDeps?: ReadonlySet<number>;
  /** Queue keys the forge says do not exist (`readIssues`): such an entry is closed. An entry absent from `issues` and from this set is unread and kept. */
  closeIfUnlisted?: ReadonlySet<string>;
  /** The improvement loops of the checkout: a loop's issue counts for the initiative of its loop. */
  loops?: Loop[];
  /** Local branch names (`refs/heads/*`, short form) present in this clone; when set, a same-lane open PR is own only if already linked or matching a local branch. */
  localBranches?: ReadonlySet<string>;
  /**
   * What the owner-decision recheck read (`readOwnerDecisions`, `scripts/forge-sync.ts`): the latest
   * `Owner decision PD-NN` comment per queue key from a trusted author only, the ids still open in
   * `pending-decisions.json`, the queue keys those decisions block, when it was read, and the keys whose
   * comments were read at all. Fail closed: an unread entry, an entry a pending decision blocks, or an
   * absent `blockedRecheck` leaves the entry as it is; on an entry with `recheck_at` a comment not strictly newer than it (or with a null or unparseable `at`) is stale and releases nothing; the blocker-landed recheck needs no read and always runs.
   */
  blockedRecheck?: { ownerDecisions: Record<string, { id: string; at: string | null }>; pendingIds: ReadonlySet<string>; pendingBlocks: ReadonlySet<string>; readAt: string; read?: ReadonlySet<string> };
};

export type SyncResult = {
  queue: QueueJson & { issues: Record<string, SyncedEntry>; user_queue_order: number[] };
  added: number[];
  closed: number[];
  linked: number[];
  /** Entries whose linked PR merged while the issue stays open, newly parked this turn (`linked-pr-landed`). */
  landed: Array<{ issue: number; pr: number }>;
  /** Entries whose linked PR was closed unmerged, released back to `ready`. */
  released: Array<{ issue: number; pr: number }>;
  /** Blocked entries released to `ready` because their owner decision was answered or their blockers landed. */
  rechecked: Array<{ issue: number; reason: 'owner-decision' | 'blocker-landed'; ref: string }>;
  /** Finished entries whose issue is open again on the forge. They stay finished: what is left to do is in a person's words. */
  reopened: number[];
  /** Open agent pull requests whose every issue another pull request finished; the hygiene pass closes them. */
  superseded: Array<{ pr: number; by: number }>;
  /** Entries in flight here whose claim another holder took over: they are held now, and their worker must stop. */
  lost: number[];
  /** Entries that began to wait for the owner to accept their author this turn; `stop` when a worker was on one, which must stop. */
  held: Array<{ issue: number; author: string; stop: boolean }>;
};

/** The notes this sync writes on a ready entry held elsewhere (with `ANOTHER_SESSION` for a peer campaign); only these exact notes are cleared again. */
export const ANOTHER_LANE = 'another lane:';
export const OPEN_PR = 'open PR:';
const LANE_NOTE = /^(?:another lane|open PR|another session): \S+$/;
/** A campaign branch names its issue: `<lane>/issue-N…` (claude, blackhole, antigravity, or any catchup lane). */
const BRANCH_ISSUE_RE = new RegExp(String.raw`^[a-z0-9][a-z0-9._-]*\/${CAMPAIGN_BRANCH_TAIL}$`);
/** Dependency bots: their PR is an open PR, not another agent lane. */
const BOT_BRANCH = /^(?:renovate|dependabot)\//;

/** An entry with an own open PR is reviewed, not planned or implemented again; an in-flight worker still holds its phase at handle/plan, and an implement entry already linked to the PR was sent back to implement on purpose. */
const advancesToReview = (entry: { phase?: string | null; status?: string | null; pr?: number | null }, ownPr: number): boolean =>
  (entry.phase === 'implement' && entry.pr !== ownPr) || ((entry.phase === 'handle' || entry.phase === 'plan') && entry.status !== 'in-flight');

/** The notes the PR reconcile writes: `linked-pr-landed #P` parks the entry for the owner, `pr-closed-unmerged #P` is informational. */
export const LINKED_PR_LANDED = 'linked-pr-landed';
export const PR_CLOSED_UNMERGED = 'pr-closed-unmerged';

/** The note the recheck writes on a released entry, followed by its reason. */
export const RECHECK_RELEASED = 'recheck-released';
/** Issues whose comments one sync reads for the owner-decision recheck; the rest wait for the next sync. */
export const BLOCKED_RECHECK_COMMENT_CAP = 25;
/** The comment that answers a pending decision on its issue: a manual convention, not written by `campaign-record.ts resolve`. A comment older than the block still counts (the entry records no block time), so only an id that is no longer pending releases an entry. */
export const OWNER_DECISION_COMMENT = /\bOwner decision (PD-\d+)\b/i;
/** Notes the recheck never releases: each one carries its own decision (a close-or-reroute, a needs-chef hold, a conflict, a trunk fix, a drain refusal, a permanent escalation) or cites an issue as context rather than as a blocker (a tracker, a sequence, a duplicate). */
const NEVER_RELEASE = /^linked-pr-landed\b|^needs-chef\b|merge-conflict-semantic|waiting-on-trunk-fix|\bci-red\b|\brestack\b|\bartifact-unpromoted\b|\blabel-missing\b|^blocked-escalated:Permanent|\btracking issue\b|\bin sequence\b|\bduplicate of\b/i;

export const isLaneNote = (notes: string | null | undefined): boolean => LANE_NOTE.test(notes ?? '');
/** A lane note that names a claim-ref holder (`lane@holder`), not a label. */
const isClaimNote = (notes: string | null | undefined): boolean => (notes ?? '').startsWith(ANOTHER_LANE) && (notes ?? '').includes('@');

/** The acceptance-criteria count of an issue body: the number of `acceptanceItems`. */
export const parseAcCount = (body: string): number => acceptanceItems(body).length;

function forgeFields(i: ForgeIssue, sizePrefix: string) {
  const labels = i.labels.map((l) => l.name);
  const size = labels.find((l) => l.startsWith(sizePrefix))?.slice(sizePrefix.length) ?? null;
  return { title: i.title, labels, milestone: i.milestone?.title ?? null, size, epic_parent: parseEpicParentFromBody(i.body ?? '') };
}

/** How an issue's labels settle who owns a PR closing it; only consulted when a lane is configured. */
type LaneLabels = (issue: number) => readonly string[];

/**
 * Open PRs per issue. With a lane, the issue's lane label decides: the own lane label makes the PR
 * the campaign's own, another lane's label makes it foreign, and only an issue with no lane label
 * falls back to the branch prefix (ADR-054 C4). Without a lane the prefix always decides. When
 * `isOwnedPr` is provided, a same-lane PR that fails the ownership predicate is held as a peer
 * `open PR:` unless an owned PR or a higher-precedence foreign hold already exists for that issue.
 * Own PRs: closing keyword first, then an `…/issue-N` branch, then lowest number. A foreign PR
 * holds the issue elsewhere, with the note to write. A head in a fork is never the campaign's own,
 * whatever its branch or the issue's lane label says: the campaign cannot push there. It counts only
 * when it closes the issue by keyword.
 */
function openPrIndex(
  prs: ForgePr[],
  lane: string | null,
  labelsOf: LaneLabels,
  isOwnedPr?: (issue: number, pr: ForgePr) => boolean,
  currentPr?: (issue: number) => number | null | undefined,
  isInherited: (issue: number, branch: string) => boolean = () => false,
): { own: Map<number, ForgePr>; foreign: Map<number, string> } {
  const own = new Map<number, ForgePr>();
  const foreign = new Map<number, string>();
  const peerPr = new Map<number, string>();
  const open = prs.filter((p) => p.state === 'OPEN').sort((a, b) => a.number - b.number);
  const isOwn = (n: number, branch: string): boolean => {
    if (isInherited(n, branch)) return true;
    if (lane === null) return isOwnLaneBranch(branch);
    const lanes = labelsOf(n).map(laneOfLabel).filter((l): l is string => l !== null);
    if (lanes.length === 0) return isOwnLaneBranch(branch, lane);
    return lanes.includes(lane);
  };
  for (const byKeyword of [true, false]) {
    for (const p of open) {
      const branch = p.headRefName ?? '';
      const named = BRANCH_ISSUE_RE.exec(branch);
      const fork = p.headRepoIsFork === true;
      const targets = byKeyword ? closedIssues(p.body ?? '') : named && !fork ? [Number(named[1])] : [];
      for (const n of targets) {
        if (fork || !isOwn(n, branch)) {
          if (!foreign.has(n)) foreign.set(n, `${BOT_BRANCH.test(branch) ? OPEN_PR : ANOTHER_LANE} ${branch}`);
        } else if (isOwnedPr && !isOwnedPr(n, p)) {
          if (!peerPr.has(n)) peerPr.set(n, `${OPEN_PR} ${branch || `#${p.number}`}`);
        } else if (!own.has(n) || p.number === currentPr?.(n)) own.set(n, p);
      }
    }
  }
  for (const [n, note] of peerPr) if (!own.has(n) && !foreign.has(n)) foreign.set(n, note);
  return { own, foreign };
}

/** Merged PRs per issue, the latest merge first, by closing keyword only: a `Part of #N` or branch match never closes an issue. */
function mergedPrIndex(prs: ForgePr[]): Map<number, ForgePr[]> {
  const merged = new Map<number, ForgePr[]>();
  const at = (p: ForgePr) => Date.parse(p.mergedAt ?? '') || 0;
  for (const p of prs.filter((x) => x.state === 'MERGED').sort((a, b) => at(b) - at(a) || b.number - a.number)) {
    for (const n of new Set(closedIssues(p.body ?? ''))) merged.set(n, [...(merged.get(n) ?? []), p]);
  }
  return merged;
}

/**
 * The merged PR that finished a closed issue: the one merged when the issue closed, else the entry's own, which the
 * owner may close by hand much later. None finished an issue closed as not planned or as a duplicate; a forge that gives no
 * reason cannot tell that apart, so there its own merged PR counts.
 */
function closingPr(merged: ForgePr[], issue: ForgeIssue | undefined, ownPr: number | null | undefined): ForgePr | undefined {
  if (issue?.stateReason === 'not_planned' || issue?.stateReason === 'duplicate') return undefined;
  const own = merged.find((p) => p.number === ownPr);
  const closed = Date.parse(issue?.closedAt ?? '');
  if (Number.isNaN(closed)) return own ?? merged[0];
  const gap = (p: ForgePr) => Math.abs(closed - Date.parse(p.mergedAt ?? ''));
  const [closest] = merged.filter((p) => gap(p) <= CLOSE_LAG_MS).sort((a, b) => gap(a) - gap(b));
  return closest ?? own;
}

/**
 * A hold for a peer that no longer claims the entry. Two sessions holding one issue for each other
 * both stop claiming it, so both would release it in the same turn and hold it again the next: the
 * higher session id keeps the hold while the peer is live, so the lower id reclaims it alone.
 */
function yieldsToPeer(notes: string | null | undefined, input: SyncInput): boolean {
  const peer = (notes ?? '').slice(ANOTHER_SESSION.length).trim();
  return input.selfSession !== undefined && input.selfSession > peer && (input.livePeerSessions ?? []).includes(peer);
}

/** `touch_paths_by_label`, validated: a label name to the globs its issues touch. Absent is an empty map. */
export function readTouchPathsByLabel(config: SyncInput['config']): Record<string, string[]> {
  const map = config.touch_paths_by_label;
  if (map === undefined) return {};
  if (map === null || typeof map !== 'object' || Array.isArray(map)) throw new Error('touch_paths_by_label must be an object');
  for (const [label, paths] of Object.entries(map)) {
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) throw new Error(`touch_paths_by_label.${label} must be a string array`);
  }
  return map;
}

const WORKSPACE_ROOT_SEGMENTS = new Set([
  'apps',
  'services',
  'tools',
  'packages',
  'scripts',
  'lib',
  'src',
  'components',
  'docs',
  'documentation',
  '.github',
  'secrets',
  'e2e',
  'tests',
]);

const CLEAN_REPO_PATH_RE = /^(?:\.[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)(?:\/[A-Za-z0-9._-]+)+(?:\/\*\*)?$/;
// An extension is 1-8 chars, needs a letter (not a `v1.2` version) and is not `.git` (an `org/repo.git` remote).
const FILE_EXT_RE = /\.(?!git$)(?=[A-Za-z0-9]{1,8}$)[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/;
const LINE_SUFFIX_RE = /:\d+(?:[:-]\d+)?$/;

/**
 * Deterministic repo-relative touch paths extracted from issue title/body tokens via `extractPathTokens`.
 * Ignores URLs, absolute/parent paths, label/branch tokens, and prose; normalizes directory-only
 * workspace paths (e.g. `apps/voyage` or `apps/voyage/`) to `apps/voyage/**`.
 */
export function extractRepoTouchPaths(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of extractPathTokens(text)) {
    if (!raw || raw.includes('://') || raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../') || raw.startsWith('~') || raw.startsWith('#') || raw.startsWith('@')) {
      continue;
    }
    const token = raw.replace(LINE_SUFFIX_RE, '');
    const hadTrailingSlash = token.endsWith('/');
    const trimmed = hadTrailingSlash ? token.replace(/\/+$/, '') : token;
    if (!trimmed.includes('/')) continue;
    const firstSegment = trimmed.split('/')[0] ?? '';
    if (!CLEAN_REPO_PATH_RE.test(trimmed)) continue;
    const isFile = !hadTrailingSlash && FILE_EXT_RE.test(trimmed);
    const isGlob = trimmed.endsWith('/**');
    const isWorkspacePath = WORKSPACE_ROOT_SEGMENTS.has(firstSegment);
    if (!isFile && !isGlob && !isWorkspacePath) continue;
    const normalized = isFile || isGlob ? trimmed : `${trimmed}/**`;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/** The ingest stamp for a label set: the union of the paths its labels map to, else extracted path tokens, else `default_touch_paths`. */
function stampTouchPaths(labels: string[], config: SyncInput['config'], byLabel: Record<string, string[]>, text?: string): string[] {
  const mapped = [...new Set(labels.flatMap((l) => (Object.hasOwn(byLabel, l) ? byLabel[l] : [])))];
  if (mapped.length > 0) return mapped;
  if (text) {
    const extracted = extractRepoTouchPaths(text);
    if (extracted.length > 0) return extracted;
  }
  return [...(config.default_touch_paths ?? [])];
}

/** `depends_on` with the part of it that came from the body; `body_deps` is absent when none did. */
function depFields(dependsOn: number[], fromBody: number[]): { depends_on: number[]; body_deps?: number[] } {
  return { depends_on: dependsOn, ...(fromBody.length > 0 ? { body_deps: fromBody } : {}) };
}

/** A line that starts with a dependency keyword and its `#N` list, whatever follows: wider than `DEP_LINE_RE`, which reads a list, a bullet or a trailing text as prose. */
const REWORDED_DEP_LINE_RE = /^\s*(?:[-*+]\s+(?:\[[ x]\]\s+)?)?\**(?:blocked by|depends on|after)\**:?\s+(#\d+\b(?:\s*(?:,|&|and)\s*#\d+\b)*)/i;

/**
 * `depends_on` after this read of the body: a line added there joins it, and one that `body_deps` recorded and that is gone
 * leaves it. An edge only the queue knows stays. A recorded edge also stays while the PR is stacked on that issue, or while
 * `REWORDED_DEP_LINE_RE` still finds it: releasing on a typo would start the issue too early.
 */
function reconcileDeps(entry: SyncedEntry, body: string): { depends_on: number[]; body_deps?: number[] } {
  const named = parseDependsFromBody(body);
  const reworded = body.split('\n').flatMap((line) => (REWORDED_DEP_LINE_RE.exec(line)?.[1].match(/\d+/g) ?? []).map(Number));
  const stays = (d: number): boolean => named.includes(d) || entry.stacked_on === d || reworded.includes(d);
  const before = entry.body_deps ?? [];
  const kept = (entry.depends_on ?? []).filter((d) => !before.includes(d) || stays(d));
  const recorded = kept.filter((d) => before.includes(d));
  return depFields([...new Set([...kept, ...named])], [...new Set([...recorded, ...named])]);
}

function ingest(row: ForgeIssue, input: SyncInput, sizePrefix: string, byLabel: Record<string, string[]>, acceptance: Acceptance): SyncedEntry {
  const i = acceptance.held ? withoutText(row) : row;
  const f = forgeFields(i, sizePrefix);
  const accepted = !acceptance.held && acceptance.accepted_text ? { accepted_text: acceptance.accepted_text } : null;
  const pareto = accepted ? null : parseParetoLine(i.body ?? '');
  const text = `${i.title}\n${i.body ?? ''}`;
  const touchPaths = stampTouchPaths(f.labels, input.config, byLabel, text);
  const bodyDeps = parseDependsFromBody(i.body ?? '');
  return {
    title: f.title,
    phase: 'handle',
    status: 'ready',
    ...depFields(bodyDeps, bodyDeps),
    blocks: [],
    worktree: null,
    pr: null,
    migration_slot: false,
    touch_paths: touchPaths,
    touch_paths_stamp: touchPaths,
    size: f.size,
    labels: f.labels,
    milestone: f.milestone,
    epic_parent: f.epic_parent,
    ...(pareto ? { pareto } : {}),
    ...(!acceptance.held && isAuditIssue(i, input.scope) ? { kind: 'audit' as const } : {}),
    ac_count: parseAcCount(i.body ?? ''),
    ...accepted,
    notes: INGEST_NOTE,
  };
}

/**
 * The entry under the hold while its issue waits: nothing of the text gets into it, and no worker is on it. What an earlier sync
 * took from a text nobody accepted is dropped. It stays where the text is not in doubt: one the owner accepted before it
 * changed, an author whose access could not be read this time, a closed issue. An entry with no `touch_paths_stamp` has its text
 * compared, not kept: only that tells paths an earlier sync took from it, which go, from a planner's, which stay.
 */
function reconcileHeld(entry: SyncedEntry, row: ForgeIssue, input: SyncInput, sizePrefix: string, byLabel: Record<string, string[]>): SyncedEntry {
  const f = forgeFields(withoutText(row), sizePrefix);
  const { dispatch: _stamp, ...rest } = entry;
  const kept: SyncedEntry = { ...rest, labels: f.labels, milestone: f.milestone, size: f.size ?? entry.size ?? null };
  if (DONE_STATUSES.includes(entry.status ?? '')) return kept;
  const waiting: SyncedEntry = { ...kept, status: entry.status === 'in-flight' ? 'ready' : entry.status };
  if (entry.accepted_text !== undefined || row.associationUnread || row.state !== 'OPEN') return waiting;
  const { pareto: _priority, kind: _kind, body_deps: _deps, ...bare } = waiting;
  const stamped = JSON.stringify(entry.touch_paths) === JSON.stringify(entry.touch_paths_stamp ?? stampTouchPaths(entry.labels ?? [], input.config, byLabel, `${row.title}\n${row.body ?? ''}`));
  const touchPaths = stampTouchPaths(f.labels, input.config, byLabel);
  return { ...bare, title: f.title, depends_on: [], epic_parent: null, ac_count: 0, ...(stamped ? { touch_paths: touchPaths, touch_paths_stamp: touchPaths } : {}) };
}

function reconcile(judged: SyncedEntry, i: ForgeIssue, { accepted_text: accepted }: Extract<Acceptance, { held: false }>, sizePrefix: string, scope: CampaignScope, config: SyncInput['config'], byLabel: Record<string, string[]>): SyncedEntry {
  const { accepted_text: _before, ...entry } = judged;
  const f = forgeFields(i, sizePrefix);
  const text = `${i.title}\n${i.body ?? ''}`;
  // Re-stamp only an entry holding the stamp this sync last wrote (`touch_paths_stamp`, so a body edit is followed), the stamp its previous labels/text produced, or `default_touch_paths` (a legacy ingest); any other value is a planner's and is kept.
  const current = JSON.stringify(entry.touch_paths);
  const stamped =
    Array.isArray(entry.touch_paths) &&
    (current === JSON.stringify(entry.touch_paths_stamp) ||
      current === JSON.stringify(stampTouchPaths(entry.labels ?? [], config, byLabel, text)) ||
      current === JSON.stringify(stampTouchPaths(entry.labels ?? [], config, byLabel)) ||
      current === JSON.stringify(config.default_touch_paths ?? []));
  const restamp = stamped ? stampTouchPaths(f.labels, config, byLabel, text) : null;
  const touchPaths = restamp ? { touch_paths: restamp, touch_paths_stamp: restamp } : {};
  const { pareto: stored, kind: _kind, body_deps: _deps, ...rest } = entry;
  const parsed = parseParetoLine(i.body ?? '');
  // scored_at/rationale describe one score: keep them only while the forge line still says the same.
  const followed = parsed && stored && stored.priority === parsed.priority && stored.gain === parsed.gain && stored.effort === parsed.effort ? { ...stored, ...parsed } : parsed;
  // The author of an accepted text wrote its line too, so only a score the campaign gave counts.
  const own = stored?.scored_at ? stored : undefined;
  const pareto = accepted ? own : followed;
  return { ...rest, ...(accepted ? { accepted_text: accepted } : {}), ...touchPaths, ...(pareto ? { pareto } : {}), ...(isAuditIssue(i, scope) ? { kind: 'audit' as const } : {}), title: f.title, labels: f.labels, milestone: f.milestone, size: f.size ?? entry.size ?? null, ac_count: parseAcCount(i.body ?? ''), ...reconcileDeps(entry, i.body ?? ''), ...(f.epic_parent !== null ? { epic_parent: f.epic_parent } : {}) };
}

/**
 * Held elsewhere: a `ready` entry turns blocked with the lane note; a note this sync wrote follows
 * the lane, and goes back to ready once it is gone. Any other note (an owner gate, a trunk fix, an
 * overlap) is never touched, and in-flight work is never taken over.
 */
function applyLane(entry: SyncedEntry, note: string | null): SyncedEntry {
  const ours = entry.status === 'blocked' && isLaneNote(entry.notes);
  if (note) return entry.status === 'ready' || ours ? { ...entry, status: 'blocked', notes: note } : entry;
  return ours ? { ...entry, status: 'ready', notes: null } : entry;
}

/**
 * A window row's landing, in the vocabulary `prLandingFromRow` gives a row outside the window: a closed
 * unmerged PR is `folded-into` only when its `Folded-Into: #T` trailer names a row `T` in the same window
 * that is open or merged; any other closed PR stays `closed-unmerged` (fail closed).
 */
const landingState = (p: ForgePr, rows: Map<number, ForgePr>): PrFacts['state'] => {
  if (p.state === 'MERGED') return 'merged';
  if (p.state !== 'CLOSED') return 'open';
  const top = parseFoldMarker(p.body);
  const topState = top !== null && top !== p.number ? rows.get(top)?.state : undefined;
  return topState === 'OPEN' || topState === 'MERGED' ? 'folded-into' : 'closed-unmerged';
};

/** What the sync read of PR `n`: its window row, else its landing read, else `unknown` (never read as clean). */
function prFactsOf(n: number, rows: Map<number, ForgePr>, input: SyncInput): PrFacts {
  const { landings, now, verdictReads } = input;
  const row = rows.get(n);
  if (row) {
    const state = landingState(row, rows);
    const label = reviewOf(row.labels);
    const read = label ? verdictReads?.[n] : undefined;
    const matches = read?.label === label && read?.head === row.headRefOid;
    const current = !verdictReads || (matches && read?.current);
    // An undatable label only holds a merge: the two refusals need no date, `LGTM` does.
    const held = label !== 'LGTM' && matches && read?.undated;
    return { state, verdict: current || held ? label : null, mergeable: state === 'open' ? (row.mergeable ?? null) : null, read_at: now, ...(row.draft === undefined ? {} : { draft: row.draft }), ...(read ? { verdict_read: read } : {}) };
  }
  const landing = landings?.[n];
  return { state: landing?.state ?? 'unknown', verdict: null, mergeable: null, read_at: now };
}

/**
 * The `verdictReads` of a sync: each of `prs` that is open and labelled, dated by `gapOf` (`approvalGap`). The read kept on
 * a queue entry is reused while the label and head are the same and, for one that was not current, the PR is unchanged
 * since: a re-added label changes it. `promoted_from` is the head the label was current on, while `headGap`
 * (`promotionGap`) finds that only promoted artifacts were pushed since.
 */
export function readVerdictDates(
  queue: SyncInput['queue'],
  linked: number[],
  prs: ForgePr[],
  gapOf: (pr: ForgePr, verdict: string) => 'stale' | 'undated' | null,
  headGap: (from: string, to: string) => string | null,
): Record<number, VerdictRead> {
  const kept = new Map<number, VerdictRead>();
  const rank = (v: VerdictRead): number => (v.current ? 2 : v.promoted_from ? 1 : 0);
  for (const [key, e] of Object.entries(queue?.issues ?? {})) {
    if (!isSameRepoKey(key) || typeof e.pr !== 'number') continue;
    const read = (e as SyncedEntry).pr_facts?.verdict_read;
    if (read === undefined) continue;
    const prev = kept.get(e.pr);
    if (!prev || rank(read) > rank(prev)) kept.set(e.pr, read);
  }
  const out: Record<number, VerdictRead> = {};
  for (const row of prs.filter((p) => p.state === 'OPEN' && linked.includes(p.number))) {
    const label = reviewOf(row.labels);
    if (!label) continue;
    const head = row.headRefOid ?? '';
    const last = kept.get(row.number);
    if (last && last.label === label && last.head === head && (last.current || (last.updated_at !== null && last.updated_at === row.updatedAt))) {
      out[row.number] = last;
      continue;
    }
    const gap = gapOf(row, label);
    const origin = last?.label !== label || gap === null ? undefined : last.current ? last.head : last.promoted_from;
    const promoted = origin && origin !== head && headGap(origin, head) === null;
    out[row.number] = { label, head, current: gap === null, updated_at: gap === 'undated' ? null : (row.updatedAt ?? null), ...(gap === 'undated' ? { undated: true } : {}), ...(promoted ? { promoted_from: origin } : {}) };
  }
  return out;
}

/** An entry waiting on `promote-artifact`: that step pushes docs to a PR already reviewed. */
const awaitsPromotion = (e: SyncedEntry): boolean =>
  /\bartifact-unpromoted\b/.test(e.notes ?? '') || (e.adopted?.pr === e.pr && e.adopted?.stage === 'carry');

/** The PR an entry waits on: its own, or the one its note about exhausted CI fix rounds names when the entry is not linked yet. */
const waitedPrOf = (e: SyncedEntry): number | null => (typeof e.pr === 'number' ? e.pr : (ciLimitOf(withoutHold(e).notes)?.pr ?? null));

/** The `promotedReviews` of a sync: approved reviews on an entry awaiting the promotion whose PR head moved only by one (`headGap`, null). */
export function readPromotedReviews(queue: SyncInput['queue'], prs: ForgePr[], headGap: (from: string, to: string) => string | null): Record<string, string> {
  const heads = new Map(prs.map((p) => [p.number, p.headRefOid] as const));
  const out: Record<string, string> = {};
  for (const [key, e] of Object.entries((queue?.issues ?? {}) as Record<string, SyncedEntry>)) {
    const from = e.last_review?.status === 'approved' && awaitsPromotion(e) ? e.last_review.head_sha : undefined;
    const head = typeof e.pr === 'number' ? heads.get(e.pr) : undefined;
    if (from && head && from !== head && headGap(from, head) === null) out[key] = from;
  }
  return out;
}

/** The PR numbers of live entries on an open issue that the `prs` window has no row for: the ones to read through `readPrLanding`. */
export function prsOutsideWindow(queue: SyncInput['queue'], issues: ForgeIssue[], prs: ForgePr[]): number[] {
  const open = new Set(issues.filter((i) => i.state === 'OPEN').map((i) => String(i.number)));
  const inWindow = new Set(prs.map((p) => p.number));
  const out = new Set<number>();
  for (const [key, e] of Object.entries(queue?.issues ?? {})) {
    if (!open.has(key) || DONE_STATUSES.includes(e.status ?? '')) continue;
    const waited = waitedPrOf(e as SyncedEntry);
    if (waited !== null && !inWindow.has(waited)) out.add(waited);
  }
  return [...out].sort((a, b) => a - b);
}

/** A `blocked` entry the recheck may look at: no lane or peer hold, nobody at work on it, and none of the notes that carry their own decision. */
/** A `blocked` entry in phase `done` is a split parent: it only tracks its children, so there is nothing to release. */
const rechecks = (e: SyncedEntry): boolean => e.status === 'blocked' && e.phase !== 'done' && ciLimitOf(e.notes) === null && !isLaneNote(e.notes) && !isPeerHold(e.notes) && !NEVER_RELEASE.test((e.notes ?? '').trim()) && !BEING_RESOLVED.test((e.notes ?? '').trim());

/** Blocked entries waiting on an owner answer, whose comments the sync reads (`BLOCKED_RECHECK_COMMENT_CAP`). */
const ownerGated = (e: SyncedEntry, queue: Record<string, SyncedEntry>, ownerGateLabel: string): boolean => !awaitsAcceptance(e) && rechecks(e) && waitReason(e, queue, ownerGateLabel).owner;

/**
 * The queue keys whose issue comments to read for the owner-decision recheck: owner-gated blocked entries
 * on an open issue updated since the entry last read it (`recheck_at`), newest update first, at most `cap`;
 * `skip` holds the keys a pending decision blocks, which the sync will not release however they read.
 */
export function blockedEntriesToRead(queue: SyncInput['queue'], issues: ForgeIssue[], cap: number, skip: ReadonlySet<string> = new Set(), ownerGateLabel: string = DEFAULT_OWNER_GATE_LABEL): number[] {
  const all = (queue?.issues ?? {}) as Record<string, SyncedEntry>;
  const open = new Map(issues.filter((i) => i.state === 'OPEN').map((i) => [String(i.number), i.updatedAt ?? null] as const));
  return Object.entries(all)
    .filter(([key, e]) => {
      if (!open.has(key) || skip.has(key) || !ownerGated(e, all, ownerGateLabel)) return false;
      const updated = open.get(key);
      const read = typeof e.recheck_at === 'string' ? Date.parse(e.recheck_at) : Number.NaN;
      return Number.isNaN(read) || updated == null || Date.parse(updated) > read;
    })
    .sort(([a], [b]) => Date.parse(open.get(b) ?? '') - Date.parse(open.get(a) ?? '') || Number(b) - Number(a))
    .slice(0, cap)
    .map(([key]) => Number(key));
}

/**
 * The open issues whose acceptance the sync reads on the forge (`isAcceptedOnForge`): of an author who is not trusted, queued or
 * in scope, and with a text the owner did not accept yet. At most `cap`: the newest updates, since an acceptance is one, and a
 * fifth drawn from the rest (`draw`, 0 to 1), or later updates of others would keep an accepted issue from ever being read. A
 * finished entry is asked about only while it has the mark, which an acceptance takes off.
 */
export function acceptancesToRead(queue: SyncInput['queue'], issues: ForgeIssue[], scope: CampaignScope, trusted: ReadonlySet<string>, cap: number, draw: () => number = Math.random): ForgeIssue[] {
  const due = issues
    .filter((i) => {
      const entry = queue?.issues?.[String(i.number)];
      if (i.state !== 'OPEN' || isTrustedAuthor(i, trusted) || (DONE_STATUSES.includes(entry?.status ?? '') && !awaitsAcceptance(entry))) return false;
      return entry ? entry.accepted_text === undefined || isUnacceptedText(entry, i) : issueMatchesScope(i, scope);
    })
    .sort((a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0) || b.number - a.number);
  if (due.length <= cap) return due;
  const drawn = Math.floor(cap / 5);
  const rest = due.slice(cap - drawn);
  const start = Math.floor(draw() * rest.length);
  return [...due.slice(0, cap - drawn), ...Array.from({ length: drawn }, (_, i) => rest[(start + i) % rest.length])];
}

/** The same-repo issue and PR numbers an entry waits on: its `depends_on` plus every `#N` in its notes, other than itself and its own PR. */
function blockersOf(key: string, e: SyncedEntry): number[] {
  const own = new Set([Number(key), typeof e.pr === 'number' ? e.pr : -1]);
  const named = [...(e.notes ?? '').matchAll(/(?<![\w/.-])#(\d+)\b/g)].map((m) => Number(m[1]));
  return [...new Set([...(e.depends_on ?? []), ...named])].filter((n) => !own.has(n)).sort((a, b) => a - b);
}

/** How long a forge may take to close the issues of a merged pull request. */
const CLOSE_LAG_MS = 60 * 60_000;

/** Whether a finished entry's open issue was opened again, and is not one the forge has yet to close or that its pull request left open on purpose. */
const isReopened = (entry: SyncedEntry, issue: number, closing: ForgePr | undefined, now: number): boolean =>
  entry.status === 'closed' || (closing !== undefined && closedIssues(closing.body ?? '').includes(issue) && now - Date.parse(closing.mergedAt ?? '') > CLOSE_LAG_MS);

/** The round count of an entry finished by the merge of `pr`, put away: kept as `rounds_to_lgtm` when it is that pull request's own. */
const countedRounds = (entry: SyncedEntry, pr: number | null | undefined): Partial<SyncedEntry> => {
  const rounds = Number(entry.review_iteration) || 0;
  if (rounds === 0) return {};
  return { review_iteration: 0, ...((roundsPrOf(entry) ?? pr) !== pr ? {} : { rounds_to_lgtm: entry.rounds_to_lgtm ?? rounds }) };
};

export function syncQueue(input: SyncInput): SyncResult {
  const sizePrefix = input.config.size_label_prefix ?? 'size:';
  const byLabel = readTouchPathsByLabel(input.config);
  const issues: Record<string, SyncedEntry> = {};
  for (const [n, e] of Object.entries(input.queue?.issues ?? {})) issues[n] = { ...(e as SyncedEntry) };
  const added: number[] = [];
  const closed: number[] = [];
  const linked: number[] = [];
  const landed: Array<{ issue: number; pr: number }> = [];
  const released: Array<{ issue: number; pr: number }> = [];
  const closures: Array<{ issue: number; pr: number; at: string }> = [];
  const rechecked: SyncResult['rechecked'] = [];
  const reopened: number[] = [];
  const lost: number[] = [];
  const forgeState = new Map<string, ForgeIssue['state']>();
  const issueRows = new Map(input.issues.map((i) => [String(i.number), i] as const));
  for (const i of input.issues) forgeState.set(String(i.number), i.state);
  const trusted = readTrustedAuthors(input.config);
  const held: SyncResult['held'] = [];
  const acceptance = new Map(input.issues.map((i) => [String(i.number), acceptanceOf(i, issues[String(i.number)], { trusted, accepted: input.accepted, noAcceptance: input.noAcceptance })] as const));
  // The hold comes off here and back on after the last step, so every step in between sees what lies under it and none can end it.
  const waiting = new Map<string, string>();
  const waited = new Set<string>();
  for (const [key, entry] of Object.entries(issues)) {
    if (!awaitsAcceptance(entry)) continue;
    waited.add(key);
    waiting.set(key, holdNoteOf(entry));
    issues[key] = withoutHold(entry);
  }

  // An audit x repo pair is one queue entry: the lowest-numbered open issue holding its key, whether
  // queued (live and not closed on the forge) or listed this pass, wins; a later duplicate is not ingested.
  const auditHolders = (): { number: number; title: string; state: string }[] => [
    ...Object.entries(issues)
      .filter(([n, e]) => e.kind === 'audit' && !DONE_STATUSES.includes(e.status ?? '') && forgeState.get(n) !== 'CLOSED')
      .map(([n, e]) => ({ number: Number(n), title: e.title ?? '', state: 'OPEN' })),
    ...input.issues.filter((i) => i.state === 'OPEN' && isAuditIssue(i, input.scope) && !acceptance.get(String(i.number))?.held),
  ];
  const isDuplicateAudit = (i: ForgeIssue): boolean => {
    const key = isAuditIssue(i, input.scope) ? auditKey(i.title) : null;
    return key !== null && openAuditIssue(key, auditHolders()) !== i.number;
  };

  for (const i of [...input.issues].sort((a, b) => a.number - b.number)) {
    const key = String(i.number);
    const accepted = acceptance.get(key) as Acceptance;
    const entry = issues[key];
    if (accepted.held) waiting.set(key, accepted.note);
    else waiting.delete(key);
    if (entry) {
      if (accepted.held) {
        if (i.state === 'OPEN' && !DONE_STATUSES.includes(entry.status ?? '') && !waited.has(key)) {
          held.push({ issue: i.number, author: withoutText(i).title, stop: entry.status === 'in-flight' || entry.dispatch !== undefined });
        }
        issues[key] = reconcileHeld(entry, i, input, sizePrefix, byLabel);
      } else issues[key] = reconcile(entry, i, accepted, sizePrefix, input.scope, input.config, byLabel);
    } else if (i.state === 'OPEN' && issueMatchesScope(i, input.scope) && (accepted.held || !isDuplicateAudit(i))) {
      issues[key] = ingest(i, input, sizePrefix, byLabel, accepted);
      added.push(i.number);
      if (accepted.held) held.push({ issue: i.number, author: withoutText(i).title, stop: false });
    }
  }

  const insidePrs = input.prs.filter((p) => !isOutsidePr(p, trusted));
  const merged = mergedPrIndex(input.prs);
  const lane = input.lane ?? null;
  const updatedAt = new Map(input.issues.map((i) => [String(i.number), i.updatedAt] as const));
  const nowMs = Date.parse(input.now);
  // Lease staleness is decided once, before the PR index, so an expired claim stops deciding
  // ownership there too: its PRs are inactive by definition (their activity feeds the lease).
  const stale = new Set<string>();
  for (const key of Object.keys(issues)) {
    if (isClaimStale({ updatedAt: updatedAt.get(key), activityAt: latestClosingPrActivity(input.prs, Number(key), trusted), now: nowMs, leaseHours: input.claimLeaseHours ?? DEFAULT_CLAIM_LEASE_HOURS })) stale.add(key);
  }
  // A stale lease frees the issue from `in-progress:*` claims only; `agent:*` never leases.
  const liveLabels = (key: string): string[] => {
    const lapsed = input.claims?.lapsed[key];
    const labels = (issues[key]?.labels ?? []).filter((l) => lapsed === undefined || l !== laneLabel(lapsed));
    return stale.has(key) ? labels.filter((l) => !l.startsWith(LANE_LABEL_PREFIX)) : labels;
  };
  const prRows = new Map(input.prs.map((p) => [p.number, p] as const));
  const localBranches = input.localBranches;
  const isOwnedPr = localBranches
    ? (n: number, p: ForgePr): boolean =>
        issues[String(n)]?.pr === p.number ||
        (Boolean(p.headRefName) && localBranches.has(p.headRefName)) ||
        // Adopted: whoever pushed it holds the issue no more, by the claim ref or, without one, by its silence.
        input.claims?.takeable.has(String(n)) === true ||
        isClaimStale({ updatedAt: updatedAt.get(String(n)), activityAt: p.updatedAt, now: nowMs, leaseHours: STALE_PR_HOURS })
    : undefined;
  const open = openPrIndex(
    insidePrs,
    lane,
    (n) => liveLabels(String(n)),
    isOwnedPr,
    (n) => issues[String(n)]?.pr,
    (n, branch) => {
      const lapsed = input.claims?.lapsed[String(n)];
      return lapsed !== undefined && parseCampaignWorkerBranch(branch)?.lane === lapsed;
    },
  );
  for (const [key, entry] of Object.entries(issues)) {
    const n = Number(key);
    const state = forgeState.get(key);
    if (DONE_STATUSES.includes(entry.status ?? '')) {
      if (state === 'OPEN' && isReopened(entry, n, merged.get(n)?.[0], nowMs)) reopened.push(n);
      // Whoever merged the pull request may have set the status before this sync.
      if (entry.status === 'merged') issues[key] = { ...entry, ...countedRounds(entry, entry.pr) };
      continue;
    }
    const unlisted = state === undefined && input.closeIfUnlisted?.has(key) === true;
    // An issue that could not be read may be open: a merged PR that names it finishes it only once the forge says it is closed or gone.
    const mergedPr = state === 'CLOSED' || unlisted ? closingPr(merged.get(n) ?? [], issueRows.get(key), entry.pr) : undefined;
    if (mergedPr || state === 'CLOSED' || unlisted) {
      const { dispatch: _stamp, ...rest } = entry;
      issues[key] = { ...rest, ...(mergedPr ? countedRounds(entry, mergedPr.number) : {}), status: mergedPr ? 'merged' : 'closed', phase: 'done', pr: mergedPr?.number ?? entry.pr ?? null };
      closed.push(n);
      continue;
    }
    let current = entry;
    const waited = waitedPrOf(entry);
    if (state === 'OPEN' && waited !== null) {
      const facts = prFactsOf(waited, prRows, input);
      const tag = `#${waited}`;
      // A PR that closes this issue by keyword and has just merged is the forge's own close lagging: the forge OPEN state wins and the entry stays as it is.
      const row = prRows.get(waited);
      const closeLags = closedIssues(row?.body ?? '').includes(n) && nowMs - Date.parse(row?.mergedAt ?? '') <= CLOSE_LAG_MS;
      if (facts.state === 'merged' && !closeLags) {
        const note = `${LINKED_PR_LANDED} ${tag}`;
        if (entry.notes !== note) landed.push({ issue: n, pr: waited });
        const { dispatch: _stamp, ...rest } = entry;
        issues[key] = { ...rest, pr: waited, status: 'blocked', notes: note, pr_facts: facts };
        continue;
      }
      if (facts.state === 'closed-unmerged') {
        const { pr_facts: _dropped, dispatch: _stamp, ...rest } = withoutPrReview(entry);
        const gated = entry.status === 'blocked' && waitReason({ ...entry, notes: rest.notes }, issues, ownerPendingLabelOf(input.config)).owner;
        // A closed PR answers no owner question: an entry waiting on one stays parked until its decision releases it.
        if (gated || input.blockedRecheck?.pendingBlocks.has(key)) {
          current = { ...rest, pr: null, status: 'blocked', phase: 'handle', notes: gated ? rest.notes : PARK_REASON };
        } else {
          current = { ...rest, pr: null, status: 'ready', phase: 'handle', notes: `${PR_CLOSED_UNMERGED} ${tag}` };
          released.push({ issue: n, pr: waited });
        }
        closures.push({ issue: n, pr: waited, at: prRows.get(waited)?.closedAt ?? input.landings?.[waited]?.closedAt ?? input.now });
      }
    }
    // An adopted foreign PR is the campaign's to carry: its lane label and foreign PR are no hold, and its PR link stays as recorded. Every stage counts, `done` included, so `drainStep` never strands a finished adoption on the foreign hold.
    const adopting = liveMarker(current) !== null;
    const claimedBy = input.claims?.held[key];
    const keptClaim = input.claims === null && isClaimNote(entry.notes) ? entry.notes : null;
    const label = state && !adopting ? foreignLaneLabel(liveLabels(key), lane) : null;
    // The PR hold keeps the campaign off an issue someone else already works on, not off its own open PR.
    const hasOwnPr = typeof current.pr === 'number' && open.own.get(n)?.number === current.pr;
    const prHold = adopting || hasOwnPr ? null : (open.foreign.get(n) ?? null);
    const peer = input.peerClaims?.[key];
    const keptPeerHold = isPeerHold(entry.notes) && (input.peersUnreadable || yieldsToPeer(entry.notes, input)) ? entry.notes : null;
    const peerHold = peer ? `${ANOTHER_SESSION} ${peer}` : keptPeerHold;
    const shared = input.claims?.shared === true;
    const laneHold = claimedBy && !shared ? `${ANOTHER_LANE} ${claimedBy}` : (keptClaim ?? (label ? `${ANOTHER_LANE} ${label}` : null));
    // A private queue holds only this holder's work. In a shared one a worker is this holder's only if it lost the claim,
    // and only when the stamp is not from after the new holder got it.
    const since = input.claims?.takenOver[key];
    const ownWork = !shared || (since !== undefined && !(Date.parse(current.dispatch?.at ?? '') >= Date.parse(since)));
    if (state && claimedBy && ownWork && (current.status === 'in-flight' || current.dispatch)) {
      const { dispatch: _stamp, ...rest } = current;
      current = { ...rest, status: rest.status === 'in-flight' ? 'ready' : rest.status };
      lost.push(n);
    }
    let next = state ? applyLane(current, laneHold ?? peerHold ?? prHold) : entry;
    const ownPr = adopting ? undefined : open.own.get(n);
    // A peer's PR is never adopted as this session's own, whatever the entry's status or note.
    if (ownPr && !isLaneNote(next.notes) && !peer && !claimedBy) {
      const phase = advancesToReview(next, ownPr.number) ? 'review' : next.phase;
      if (next.pr !== ownPr.number) linked.push(n);
      next = { ...takenBy(next, ownPr.number), pr: ownPr.number, phase };
    }
    if (state === 'OPEN') {
      const { pr_facts: _stale, ...bare } = next;
      next = typeof next.pr === 'number' ? { ...bare, pr_facts: prFactsOf(next.pr, prRows, input) } : bare;
      // A verdict is stale once the head moved; only an approved one waiting on `promote-artifact` keeps it, and only across a push that is a promotion.
      const reviewed = next.last_review?.head_sha;
      const head = typeof next.pr === 'number' ? prRows.get(next.pr)?.headRefOid : undefined;
      const promoting = awaitsPromotion(next);
      if (promoting && entry.pr === next.pr && next.pr_facts?.verdict_read?.label === 'LGTM' && next.pr_facts.verdict_read.promoted_from) {
        next = { ...next, pr_facts: { ...next.pr_facts, verdict: 'LGTM' } };
      }
      const carried = promoting && next.last_review?.status === 'approved' && input.promotedReviews?.[key] === reviewed;
      if (next.last_review && reviewed && head && reviewed !== head && !carried) {
        const { last_review: _moved, ...fresh } = next;
        next = fresh;
      }
      // So is a CI verdict. The drain replaces it, but not for a pull request it cannot read.
      if (next.ci_watch && head && next.ci_watch.head !== head) {
        const { ci_watch: _older, ...fresh } = next;
        next = fresh;
      }
      // Preserve a forge `needs-chef` label hold on an open own PR so `drainStep` / `wave-plan`
      // does not reschedule it for review; removing the label clears only the bare sync marker.
      const openRow = typeof next.pr === 'number' ? prRows.get(next.pr) : undefined;
      if (openRow && openRow.state === 'OPEN' && !isLaneNote(next.notes) && !isPeerHold(next.notes) && !peer) {
        if (hasNeedsChefLabel(openRow.labels)) {
          if (!isActiveHoldNote(next.notes)) {
            next = { ...next, notes: NEEDS_CHEF_LABEL };
          }
        } else if (Array.isArray(openRow.labels) && next.notes === NEEDS_CHEF_LABEL) {
          next = { ...next, notes: null };
        }
      }
    }
    issues[key] = next;
  }

  // An issue that joined a pull request later takes its verdict and round count from the others (`prReviewOf`). Only entries of an open
  // issue give or take: the loop above cleared their outdated verdicts, and left those of an issue it did not read. Such an old verdict is
  // cleared here, since on one issue it holds the PR; one awaiting the promotion stays, as the check of that push was not read either.
  const read = Object.fromEntries(Object.entries(issues).filter(([key]) => forgeState.get(key) === 'OPEN'));
  for (const pr of new Set(Object.values(read).flatMap((e) => e.pr ?? []))) {
    const head = prRows.get(pr)?.headRefOid;
    for (const key of openIssuesOfPr(issues, pr).map(String).filter((k) => !read[k])) {
      const { last_review: old, ...rest } = issues[key];
      if (head && old?.head_sha && old.head_sha !== head && !awaitsPromotion(issues[key])) issues[key] = rest;
    }
    const members = openIssuesOfPr(read, pr);
    if (members.length < 2) continue;
    const { review_iteration: rounds, ...verdict } = prReviewOf(members.map((n) => read[String(n)]));
    for (const n of members) issues[String(n)] = { ...read[String(n)], ...verdict, ...(rounds > 0 ? { review_iteration: rounds } : {}) };
  }

  // One recorded before and on no list now is not read again, so the record stands.
  const mergedPr = (n: number): boolean => !input.prsNumberedApart && (prRows.get(n)?.state === 'MERGED' || input.landings?.[n]?.state === 'merged');
  const landedDep = (entry: SyncedEntry, d: number): boolean =>
    forgeState.get(String(d)) === 'CLOSED' || mergedPr(d) || (!forgeState.has(String(d)) && (input.landedDeps?.has(d) === true || entry.landed_deps?.includes(d) === true));
  for (const [key, entry] of Object.entries(issues)) {
    if (DONE_STATUSES.includes(entry.status ?? '')) continue;
    const { landed_deps: _read, ...rest } = entry;
    const met = (entry.depends_on ?? []).filter((d) => !issues[String(d)] && landedDep(entry, d));
    issues[key] = met.length ? { ...rest, landed_deps: met } : rest;
  }

  // A blocked entry whose wait is over goes back to `ready`; the fail-closed rules are on `SyncInput.blockedRecheck`.
  const rc = input.blockedRecheck;
  const ownerGateLabel = ownerGateLabelOf(input.config);
  const landedOnForge = (entry: SyncedEntry, n: number): boolean => !unmetDependencies({ ...entry, depends_on: [n] }, issues).length || forgeState.get(String(n)) === 'CLOSED' || mergedPr(n);
  for (const [key, entry] of Object.entries(issues)) {
    if (forgeState.get(key) !== 'OPEN' || waiting.has(key) || !rechecks(entry)) continue;
    const n = Number(key);
    if (rc?.pendingBlocks.has(key)) continue;
    if (waitReason(entry, issues, ownerGateLabel).owner) {
      const decision = rc?.ownerDecisions[key];
      // Freshness rule: `SyncInput.blockedRecheck`.
      const fresh = !!decision && (!entry.recheck_at || (decision.at !== null && Date.parse(decision.at) > Date.parse(String(entry.recheck_at))));
      if (decision && fresh && !rc.pendingIds.has(decision.id) && decision.id !== entry.recheck_decision) {
        issues[key] = { ...entry, status: 'ready', notes: `${RECHECK_RELEASED} owner-decision ${decision.id}`, recheck_decision: decision.id, recheck_at: rc.readAt };
        rechecked.push({ issue: n, reason: 'owner-decision', ref: decision.id });
      } else if (rc?.read?.has(key) && (!decision || !fresh || decision.id === entry.recheck_decision)) {
        issues[key] = { ...entry, recheck_at: rc.readAt };
      }
      // The other side of a cycle landing ends the wait without an answer, unless the owner label holds the entry too.
      const onlyCycle = waitReason(entry, issues, ownerGateLabel).waitsOn === MERGE_ORDER_CYCLE_WAIT && !waitReason({ ...entry, notes: null }, issues, ownerGateLabel).owner;
      if (issues[key].status === 'ready' || !onlyCycle) continue;
    }
    const blockers = blockersOf(key, entry);
    if (blockers.length > 0 && blockers.every((b) => landedOnForge(entry, b))) {
      const ref = blockers.map((b) => `#${b}`).join(',');
      issues[key] = { ...entry, status: 'ready', notes: `${RECHECK_RELEASED} blocker-landed ${ref}` };
      rechecked.push({ issue: n, reason: 'blocker-landed', ref });
    }
  }

  for (const [key, note] of waiting) {
    const entry = issues[key];
    if (entry) issues[key] = asHeld(entry, note);
  }

  // Owner pins only: ingest never writes `user_queue_order` (`queue-dag.md` § Per-issue fields).
  const order = [...(input.queue?.user_queue_order ?? [])];
  // The pull request of a loop may carry nothing but discarded attempts: its ledger says whether it ends a run of failures, not its merge.
  const loopTitles = new Set((input.loops ?? []).map((l) => loopIssueTitle(l.manifest.id)));
  const merges = Object.entries(issues).flatMap(([key, e]) => {
    if (loopTitles.has(e.title ?? '')) return [];
    const row = typeof e.pr === 'number' ? prRows.get(e.pr) : undefined;
    return row?.state === 'MERGED' && row.mergedAt ? [{ issue: Number(key), at: row.mergedAt }] : [];
  });
  const initiatives = input.queue?.initiatives && recordPrOutcomes(input.queue.initiatives, initiativeMembers(issues, input.queue.initiatives, input.loops), { merged: merges, closed: closures });
  const shownOpen = (input.openPrs ?? input.prs).filter((p) => p.state === 'OPEN' && isAgentPr(p, { lane }));
  const openAgentPrMap = new Map<number, OpenAgentPr>(shownOpen.map((p) => [p.number, { number: p.number, ...(p.draft === undefined ? {} : { draft: p.draft }) }]));
  const earlier = input.openPrsUnread ? input.queue?.open_agent_prs : [];
  const mayBeOpen = (n: number): boolean => !prRows.has(n) && (input.landings?.[n]?.state ?? 'open') === 'open';
  for (const p of earlier ?? []) if (mayBeOpen(p.number)) openAgentPrMap.set(p.number, p);
  // A cut-off list with no earlier one to fill it is not written: `planWave` then counts the queue entries, as before the first sync.
  const openAgentPrs = earlier && [...openAgentPrMap.values()].sort((a, b) => a.number - b.number);
  return {
    queue: { ...(input.queue ?? {}), ...(initiatives ? { initiatives } : {}), refreshed_at: input.now, campaign_started_at: input.queue?.campaign_started_at ?? input.now, user_queue_order: order, ...(openAgentPrs ? { open_agent_prs: openAgentPrs } : {}), issues },
    added,
    closed: closed.sort((a, b) => a - b),
    linked: linked.sort((a, b) => a - b),
    landed,
    released,
    rechecked,
    reopened,
    lost,
    held,
    superseded: input.prs.flatMap((p) => {
      const by = supersededBy(p, issues, lane);
      return by === null ? [] : [{ pr: p.number, by }];
    }),
  };
}
