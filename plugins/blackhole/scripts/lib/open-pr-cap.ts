import { LANE_NAME } from './lane.ts';
import type { ForgeAdapter, ForgePr, IssueComment } from './forge-adapter/types.ts';

// Open agent PR cap and stale agent PR hygiene (#2339).
// Pure predicates and a single adapter executor; no filesystem or process access.

/** Default cap on simultaneously open agent PRs (`wave_scheduling.max_open_agent_prs`). */
export const DEFAULT_MAX_OPEN_AGENT_PRS = 6;

/** Issue label exempt from the open agent PR cap. */
export const OPEN_PR_CAP_EXEMPT_LABEL = 'priority:P0';

/** Days of inactivity before a stale agent PR receives a warning comment. */
export const STALE_AGENT_PR_WARN_DAYS = 7;

/** Days after the warning comment with no further activity before closing the PR (branch kept). */
export const STALE_AGENT_PR_CLOSE_DAYS = 3;

/** HTML marker identifying a stale-PR warning comment posted by Blackhole. */
export const MARKER_STALE_AGENT_PR = '<!-- blackhole:stale-agent-pr -->';

/** Default label marking an owner-approved PR excluded from stale auto-close. */
export const DEFAULT_OWNER_APPROVED_LABEL = 'owner-approved';

const DAY_MS = 86_400_000;
/** Tolerance between posting the warning comment and GitHub bumping the PR's `updatedAt`. */
const COMMENT_UPDATE_TOLERANCE_MS = 60_000;

/** Known agent branch prefixes counted toward the cap and stale agent PR hygiene. */
export const AGENT_BRANCH_PREFIXES: readonly string[] = Object.freeze([
  'blackhole/',
  'claude/',
  'cursor/',
  'antigravity/',
  'grokbot/',
  'stitch/',
  'codex/',
  'initiative/',
]);

/** Dependency-bot prefixes excluded from agent PR accounting. */
const EXEMPT_BOT_PREFIXES: readonly string[] = Object.freeze(['renovate/', 'dependabot/']);

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads `wave_scheduling.max_open_agent_prs` from campaign config.
 * Absent block or absent key returns `DEFAULT_MAX_OPEN_AGENT_PRS` (6).
 * Invalid types or values < 1 throw with the full key path.
 */
export function readMaxOpenAgentPrs(config: { wave_scheduling?: unknown }): number {
  const ws = config.wave_scheduling;
  if (ws === undefined) return DEFAULT_MAX_OPEN_AGENT_PRS;
  if (!isPlainObject(ws)) throw new Error('wave_scheduling: expected an object');
  const raw = ws.max_open_agent_prs;
  if (raw === undefined) return DEFAULT_MAX_OPEN_AGENT_PRS;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new Error(`wave_scheduling.max_open_agent_prs: expected a positive integer, got ${JSON.stringify(raw)}`);
  }
  return raw;
}

/**
 * Labels that mark a PR as owner-approved and therefore excluded from stale auto-close.
 * Always includes `owner-approved` plus `decisions.owner_gate.approved_label` when configured.
 */
export function readOwnerApprovedLabels(config: { decisions?: unknown }): ReadonlySet<string> {
  const labels = new Set<string>([DEFAULT_OWNER_APPROVED_LABEL]);
  const decisions = config.decisions;
  if (isPlainObject(decisions) && isPlainObject(decisions.owner_gate)) {
    const configured = decisions.owner_gate.approved_label;
    if (typeof configured === 'string' && configured.trim()) labels.add(configured.trim());
  }
  return labels;
}

/**
 * True when the PR's head branch belongs to an agent lane.
 * External fork PRs (`headRepoIsFork: true`), human branches (including `fix/issue-N` or `feat/issue-N`),
 * and dependency-bot branches (`renovate/`, `dependabot/`) return false.
 * Pass `lane` when a custom campaign lane name is configured so `<lane>/...` also counts.
 */
export function isAgentPr(
  pr: Pick<ForgePr, 'headRefName' | 'headRepoIsFork'>,
  opts: { lane?: string | null } = {},
): boolean {
  if (pr.headRepoIsFork === true) return false;
  const ref = (pr.headRefName ?? '').replace(/^refs\/heads\//, '').replace(/^origin\//, '');
  if (!ref) return false;
  if (EXEMPT_BOT_PREFIXES.some((prefix) => ref.startsWith(prefix))) return false;
  if (AGENT_BRANCH_PREFIXES.some((prefix) => ref.startsWith(prefix))) return true;
  if (opts.lane && LANE_NAME.test(opts.lane) && ref.startsWith(`${opts.lane}/`)) return true;
  return false;
}

/** Counts the open agent PRs in a PR list. A draft that `isHeld` names does not count: it waits on the owner, so no work of the campaign can close it. */
export function countOpenAgentPrs(prs: readonly ForgePr[], opts: { lane?: string | null; isHeld?: (pr: number) => boolean } = {}): number {
  return prs.filter((pr) => pr.state === 'OPEN' && isAgentPr(pr, opts) && !(pr.draft === true && opts.isHeld?.(pr.number))).length;
}

export type OpenPrCapDecision =
  | { allowed: true; openAgentPrs: number; cap: number }
  | { allowed: false; openAgentPrs: number; cap: number; reason: string };

/** Evaluates whether claiming `issue` is allowed under the open agent PR cap. */
export function evaluateOpenPrCap(input: {
  openPrs: readonly ForgePr[];
  issue: number;
  cap: number;
  isFixingExistingPr: boolean;
  isPriorityP0: boolean;
  lane?: string | null;
  isHeld?: (pr: number) => boolean;
  listTruncated?: boolean;
}): OpenPrCapDecision {
  const openAgentPrs = countOpenAgentPrs(input.openPrs, { lane: input.lane, isHeld: input.isHeld });
  if (input.isFixingExistingPr || input.isPriorityP0) {
    return { allowed: true, openAgentPrs, cap: input.cap };
  }
  if (openAgentPrs >= input.cap) {
    return {
      allowed: false,
      openAgentPrs,
      cap: input.cap,
      reason: `open agent PR cap reached (${openAgentPrs}/${input.cap}): finish or close an existing PR before claiming #${input.issue} (fixing existing PRs and ${OPEN_PR_CAP_EXEMPT_LABEL} are exempt)`,
    };
  }
  if (input.listTruncated) {
    return {
      allowed: false,
      openAgentPrs,
      cap: input.cap,
      reason: `open PR list truncated at ${input.openPrs.length}; cannot verify open agent PR cap (${openAgentPrs}/${input.cap}) before claiming #${input.issue} (fixing existing PRs and ${OPEN_PR_CAP_EXEMPT_LABEL} are exempt)`,
    };
  }
  return { allowed: true, openAgentPrs, cap: input.cap };
}

const parseEpoch = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

const isExcludedFromStale = (
  pr: ForgePr,
  approvedLabels: ReadonlySet<string>,
  lane?: string | null,
): boolean => {
  if (pr.state !== 'OPEN') return true;
  if (!isAgentPr(pr, { lane })) return true;
  if ((pr.labels ?? []).some((label) => approvedLabels.has(label))) return true;
  return false;
};

/**
 * Cheap pre-filter before fetching comments: returns true only for open, non-owner-approved
 * agent PRs whose last activity is at least `min(warnDays, closeDays)` old.
 */
export function isStaleAgentPrCandidate(
  pr: ForgePr,
  opts: {
    now: number;
    approvedLabels: ReadonlySet<string>;
    lane?: string | null;
    warnDays?: number;
    closeDays?: number;
  },
): boolean {
  if (isExcludedFromStale(pr, opts.approvedLabels, opts.lane)) return false;
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  if (updatedMs === null) return false;
  const warnDays = opts.warnDays ?? STALE_AGENT_PR_WARN_DAYS;
  const closeDays = opts.closeDays ?? STALE_AGENT_PR_CLOSE_DAYS;
  const minDays = Math.min(warnDays, closeDays);
  return opts.now - updatedMs >= minDays * DAY_MS;
}

export type StaleAgentPrAction = {
  kind: 'warn' | 'close';
  pr: number;
  headRefName: string;
  inactiveDays: number;
  warnedDays?: number;
};

/** When the stale notice on `pr` was posted, if nothing happened on it since; the forge counts the notice itself as an update. */
function unansweredNoticeMs(pr: ForgePr, comments: readonly IssueComment[]): number | null {
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  const at = comments.findLastIndex((c) => c.body.includes(MARKER_STALE_AGENT_PR));
  const noticeMs = at < 0 ? null : parseEpoch(comments[at].createdAt);
  if (updatedMs === null || noticeMs === null || at < comments.length - 1) return null;
  return updatedMs - noticeMs > COMMENT_UPDATE_TOLERANCE_MS ? null : noticeMs;
}

/**
 * Decides whether a single open PR should receive a 7-day stale warning, be closed 3 days after
 * that warning with no further activity, or be left alone.
 */
export function planStaleAgentPrAction(
  pr: ForgePr,
  comments: readonly IssueComment[],
  opts: {
    now: number;
    approvedLabels: ReadonlySet<string>;
    lane?: string | null;
    warnDays?: number;
    closeDays?: number;
  },
): StaleAgentPrAction | null {
  if (isExcludedFromStale(pr, opts.approvedLabels, opts.lane)) return null;
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  if (updatedMs === null) return null;

  const warnDays = opts.warnDays ?? STALE_AGENT_PR_WARN_DAYS;
  const closeDays = opts.closeDays ?? STALE_AGENT_PR_CLOSE_DAYS;

  const warnMs = unansweredNoticeMs(pr, comments);
  if (warnMs !== null) {
    const warnedMs = opts.now - warnMs;
    if (warnedMs >= closeDays * DAY_MS) {
      return {
        kind: 'close',
        pr: pr.number,
        headRefName: pr.headRefName,
        inactiveDays: Math.floor((opts.now - updatedMs) / DAY_MS),
        warnedDays: Math.floor(warnedMs / DAY_MS),
      };
    }
    return null;
  }

  const inactiveMs = opts.now - updatedMs;
  if (inactiveMs >= warnDays * DAY_MS) {
    return {
      kind: 'warn',
      pr: pr.number,
      headRefName: pr.headRefName,
      inactiveDays: Math.floor(inactiveMs / DAY_MS),
    };
  }
  return null;
}

export const staleAgentPrWarnBody = (
  warnDays: number = STALE_AGENT_PR_WARN_DAYS,
  closeDays: number = STALE_AGENT_PR_CLOSE_DAYS,
): string =>
  `${MARKER_STALE_AGENT_PR}\nThis agent PR has had no activity for ${warnDays} days. It will be closed in ${closeDays} days if there is no further activity (the branch will be kept).`;

export const staleAgentPrCloseBody = (closeDays: number = STALE_AGENT_PR_CLOSE_DAYS): string =>
  `Closing this stale agent PR after ${closeDays} days with no activity since the stale notice. The branch has been kept so work can resume at any time.`;

export type StaleAgentPrReport = {
  warned: StaleAgentPrAction[];
  closed: StaleAgentPrAction[];
  failed: Array<{ pr: number; kind: 'warn' | 'close' | 'read'; error: string }>;
};

const readPrComments = (adapter: ForgeAdapter): ((pr: number) => Promise<IssueComment[]>) | null => {
  if (typeof adapter.prComments === 'function') return (pr) => adapter.prComments!(pr);
  if (adapter.forge !== 'gitlab' && typeof adapter.issueComments === 'function') {
    return (pr) => adapter.issueComments!(pr);
  }
  return null;
};

/**
 * The PRs as a reader that asks "idle for more than `staleHours`?" takes them: where the last update is the campaign's own
 * unanswered stale notice, or the comments that would tell cannot be read, `updatedAt` falls back to the creation time, since
 * the activity before it is unknown. Reads comments only of the agent PRs a notice can make look active.
 */
export async function withoutStaleNotices(adapter: ForgeAdapter, prs: readonly ForgePr[], opts: { now: number; staleHours: number; lane?: string | null }): Promise<ForgePr[]> {
  const fetchComments = readPrComments(adapter);
  const out: ForgePr[] = [];
  for (const pr of prs) {
    const isRecent = opts.now - (parseEpoch(pr.updatedAt) ?? 0) <= opts.staleHours * 3_600_000;
    const canHaveNotice = opts.now - (parseEpoch(pr.createdAt) ?? 0) >= STALE_AGENT_PR_WARN_DAYS * DAY_MS;
    let isNotice = false;
    if (fetchComments && isRecent && canHaveNotice && isAgentPr(pr, opts)) {
      try {
        isNotice = unansweredNoticeMs(pr, await fetchComments(pr.number)) !== null;
      } catch (error) {
        console.error(`PR #${pr.number}: comments not read, taken as idle since it was opened: ${error instanceof Error ? error.message : String(error)}`);
        isNotice = true;
      }
    }
    out.push(isNotice ? { ...pr, updatedAt: pr.createdAt } : pr);
  }
  return out;
}

/** HTML marker of the comment on a pull request closed because another one finished its issues. */
export const MARKER_SUPERSEDED_PR = '<!-- blackhole:superseded-pr -->';

export const supersededPrBody = (by: number): string =>
  `${MARKER_SUPERSEDED_PR}\nClosing: #${by} finished the work of this pull request. The branch has been kept, so anything still missing can be taken from it.`;

/** Warns or closes stale agent PRs via `adapter`; never deletes branches. `keep` names the ones left alone however old: their work is still to do, or a person has to answer. */
export async function executeStaleAgentPrHygiene(
  adapter: ForgeAdapter,
  prs: readonly ForgePr[],
  opts: {
    now: number;
    approvedLabels: ReadonlySet<string>;
    lane?: string | null;
    dryRun?: boolean;
    warnDays?: number;
    closeDays?: number;
    keep?: (pr: ForgePr) => boolean;
  },
): Promise<StaleAgentPrReport> {
  const warned: StaleAgentPrAction[] = [];
  const closed: StaleAgentPrAction[] = [];
  const failed: Array<{ pr: number; kind: 'warn' | 'close' | 'read'; error: string }> = [];
  const fetchComments = readPrComments(adapter);
  if (!fetchComments) return { warned, closed, failed };

  const warnDays = opts.warnDays ?? STALE_AGENT_PR_WARN_DAYS;
  const closeDays = opts.closeDays ?? STALE_AGENT_PR_CLOSE_DAYS;
  const dryRun = opts.dryRun === true;

  for (const pr of prs) {
    if (
      opts.keep?.(pr) ||
      !isStaleAgentPrCandidate(pr, {
        now: opts.now,
        approvedLabels: opts.approvedLabels,
        lane: opts.lane,
        warnDays,
        closeDays,
      })
    ) {
      continue;
    }
    let comments: IssueComment[];
    try {
      comments = await fetchComments(pr.number);
    } catch (error) {
      failed.push({ pr: pr.number, kind: 'read', error: error instanceof Error ? error.message : String(error) });
      continue;
    }

    const action = planStaleAgentPrAction(pr, comments, {
      now: opts.now,
      approvedLabels: opts.approvedLabels,
      lane: opts.lane,
      warnDays,
      closeDays,
    });
    if (!action) continue;

    if (action.kind === 'warn') {
      if (dryRun) {
        warned.push(action);
        continue;
      }
      try {
        await adapter.prComment(action.pr, staleAgentPrWarnBody(warnDays, closeDays));
        warned.push(action);
      } catch (error) {
        failed.push({ pr: action.pr, kind: 'warn', error: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }

    if (dryRun) {
      closed.push(action);
      continue;
    }
    if (typeof adapter.prClose !== 'function') {
      failed.push({ pr: action.pr, kind: 'close', error: 'forge adapter does not support prClose' });
      continue;
    }
    try {
      // Close before commenting so a failed close never posts a comment that resets the stale clock.
      await adapter.prClose(action.pr);
      await adapter.prComment(action.pr, staleAgentPrCloseBody(closeDays));
      closed.push(action);
    } catch (error) {
      failed.push({ pr: action.pr, kind: 'close', error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { warned, closed, failed };
}
