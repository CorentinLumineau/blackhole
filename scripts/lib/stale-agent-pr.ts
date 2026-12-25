import { LANE_NAME } from './lane.ts';
import type { ForgeAdapter, ForgePr, IssueComment } from './forge-adapter/types.ts';

// Stale and superseded agent PR hygiene (#2339, #3395).
// Pure predicates and a single adapter executor; no filesystem or process access.

const DAY_MS = 86_400_000;
const COMMENT_UPDATE_TOLERANCE_MS = 60_000;
const WARN_DAYS = 7;
const CLOSE_DAYS = 3;
const MARKER_STALE = '<!-- blackhole:stale-agent-pr -->';
const MARKER_SUPERSEDED = '<!-- blackhole:superseded-pr -->';
const DEFAULT_OWNER_APPROVED_LABEL = 'owner-approved';

/** Known agent branch prefixes counted toward the cap and stale agent PR hygiene. */
export const AGENT_BRANCH_PREFIXES: readonly string[] = Object.freeze([
  'blackhole/', 'claude/', 'cursor/', 'antigravity/', 'grokbot/', 'stitch/', 'codex/', 'initiative/',
]);

const EXEMPT_BOT_PREFIXES: readonly string[] = Object.freeze(['renovate/', 'dependabot/']);

/** Stale and superseded agent PR constants, HTML markers, and comment body templates. */
export const STALE_AGENT_PR = Object.freeze({
  WARN_DAYS,
  CLOSE_DAYS,
  MARKER_STALE,
  MARKER_SUPERSEDED,
  DEFAULT_OWNER_APPROVED_LABEL,
  warnBody: (warnDays: number = WARN_DAYS, closeDays: number = CLOSE_DAYS): string =>
    `${MARKER_STALE}\nThis agent PR has had no activity for ${warnDays} days. It will be closed in ${closeDays} days if there is no further activity (the branch will be kept).`,
  closeBody: (closeDays: number = CLOSE_DAYS): string =>
    `Closing this stale agent PR after ${closeDays} days with no activity since the stale notice. The branch has been kept so work can resume at any time.`,
  supersededBody: (by: number): string =>
    `${MARKER_SUPERSEDED}\nClosing: #${by} finished the work of this pull request. The branch has been kept, so anything still missing can be taken from it.`,
});

type StaleCheckOpts = {
  now: number;
  approvedLabels: ReadonlySet<string>;
  lane?: string | null;
  warnDays?: number;
  closeDays?: number;
};
type NoticeCheckOpts = { now: number; staleHours: number; lane?: string | null };
type HygieneContext = StaleCheckOpts & { dryRun: boolean; warnDays: number; closeDays: number; keep?: (pr: ForgePr) => boolean };

export type StaleAgentPrAction = {
  kind: 'warn' | 'close';
  pr: number;
  headRefName: string;
  inactiveDays: number;
  warnedDays?: number;
};

export type StaleAgentPrReport = {
  warned: StaleAgentPrAction[];
  closed: StaleAgentPrAction[];
  failed: Array<{ pr: number; kind: 'warn' | 'close' | 'read'; error: string }>;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const matchesCustomLane = (ref: string, lane?: string | null): boolean => Boolean(lane && LANE_NAME.test(lane) && ref.startsWith(`${lane}/`));

/** True when the PR's head branch belongs to an agent lane (excludes forks, human branches, and dependency bots). */
export function isAgentPr(
  pr: Pick<ForgePr, 'headRefName' | 'headRepoIsFork'>,
  opts: { lane?: string | null } = {},
): boolean {
  if (pr.headRepoIsFork === true) return false;
  const ref = (pr.headRefName ?? '').replace(/^refs\/heads\//, '').replace(/^origin\//, '');
  if (!ref) return false;
  if (EXEMPT_BOT_PREFIXES.some((prefix) => ref.startsWith(prefix))) return false;
  return AGENT_BRANCH_PREFIXES.some((prefix) => ref.startsWith(prefix)) || matchesCustomLane(ref, opts.lane);
}

/** Labels that mark a PR as owner-approved and therefore excluded from stale auto-close. */
export function readOwnerApprovedLabels(config: { decisions?: unknown }): ReadonlySet<string> {
  const labels = new Set<string>([DEFAULT_OWNER_APPROVED_LABEL]);
  const decisions = config.decisions;
  if (isPlainObject(decisions) && isPlainObject(decisions.owner_gate)) {
    const configured = decisions.owner_gate.approved_label;
    if (typeof configured === 'string' && configured.trim()) labels.add(configured.trim());
  }
  return labels;
}

const parseEpoch = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

const resolveThresholds = (opts: { warnDays?: number; closeDays?: number }) => ({
  warnDays: opts.warnDays ?? WARN_DAYS,
  closeDays: opts.closeDays ?? CLOSE_DAYS,
});

const isExcludedFromStale = (pr: ForgePr, approvedLabels: ReadonlySet<string>, lane?: string | null): boolean => {
  if (pr.state !== 'OPEN') return true;
  if (!isAgentPr(pr, { lane })) return true;
  return (pr.labels ?? []).some((label) => approvedLabels.has(label));
};

/** Cheap pre-filter before fetching comments: true only for open, non-owner-approved agent PRs idle >= min(warnDays, closeDays). */
export function isStaleAgentPrCandidate(pr: ForgePr, opts: StaleCheckOpts): boolean {
  if (isExcludedFromStale(pr, opts.approvedLabels, opts.lane)) return false;
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  if (updatedMs === null) return false;
  const { warnDays, closeDays } = resolveThresholds(opts);
  return opts.now - updatedMs >= Math.min(warnDays, closeDays) * DAY_MS;
}

/** When the stale notice on `pr` was posted, if nothing happened on it since; the forge counts the notice itself as an update. */
function unansweredNoticeMs(pr: ForgePr, comments: readonly IssueComment[]): number | null {
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  const at = comments.findLastIndex((c) => c.body.includes(MARKER_STALE));
  const noticeMs = at < 0 ? null : parseEpoch(comments[at].createdAt);
  if (updatedMs === null || noticeMs === null || at < comments.length - 1) return null;
  return updatedMs - noticeMs > COMMENT_UPDATE_TOLERANCE_MS ? null : noticeMs;
}

/** Decides whether an open PR should receive a stale warning, be closed after an unanswered warning, or be left alone. */
export function planStaleAgentPrAction(
  pr: ForgePr,
  comments: readonly IssueComment[],
  opts: StaleCheckOpts,
): StaleAgentPrAction | null {
  if (isExcludedFromStale(pr, opts.approvedLabels, opts.lane)) return null;
  const updatedMs = parseEpoch(pr.updatedAt ?? pr.createdAt);
  if (updatedMs === null) return null;

  const { warnDays, closeDays } = resolveThresholds(opts);
  const warnMs = unansweredNoticeMs(pr, comments);
  if (warnMs !== null) {
    const warnedMs = opts.now - warnMs;
    if (warnedMs < closeDays * DAY_MS) return null;
    return {
      kind: 'close',
      pr: pr.number,
      headRefName: pr.headRefName,
      inactiveDays: Math.floor((opts.now - updatedMs) / DAY_MS),
      warnedDays: Math.floor(warnedMs / DAY_MS),
    };
  }

  const inactiveMs = opts.now - updatedMs;
  if (inactiveMs < warnDays * DAY_MS) return null;
  return { kind: 'warn', pr: pr.number, headRefName: pr.headRefName, inactiveDays: Math.floor(inactiveMs / DAY_MS) };
}

const readPrComments = (adapter: ForgeAdapter): ((pr: number) => Promise<IssueComment[]>) | null => {
  if (typeof adapter.prComments === 'function') return (pr) => adapter.prComments!(pr);
  if (adapter.forge !== 'gitlab' && typeof adapter.issueComments === 'function') return (pr) => adapter.issueComments!(pr);
  return null;
};

const needsNoticeCheck = (pr: ForgePr, opts: NoticeCheckOpts): boolean => {
  if (!isAgentPr(pr, opts)) return false;
  const isRecent = opts.now - (parseEpoch(pr.updatedAt) ?? 0) <= opts.staleHours * 3_600_000;
  const canHaveNotice = opts.now - (parseEpoch(pr.createdAt) ?? 0) >= WARN_DAYS * DAY_MS;
  return isRecent && canHaveNotice;
};

async function stripUnansweredNotice(
  fetchComments: ((pr: number) => Promise<IssueComment[]>) | null,
  pr: ForgePr,
  opts: NoticeCheckOpts,
): Promise<ForgePr> {
  if (!fetchComments || !needsNoticeCheck(pr, opts)) return pr;
  try {
    const isNotice = unansweredNoticeMs(pr, await fetchComments(pr.number)) !== null;
    return isNotice ? { ...pr, updatedAt: pr.createdAt } : pr;
  } catch (error) {
    console.error(`PR #${pr.number}: comments not read, taken as idle since it was opened: ${errorMessage(error)}`);
    return { ...pr, updatedAt: pr.createdAt };
  }
}

/**
 * Where a PR's last update is the campaign's own unanswered stale notice (or comments cannot be read),
 * `updatedAt` falls back to `createdAt`. Reads comments only for agent PRs a notice could make look active.
 */
export async function withoutStaleNotices(
  adapter: ForgeAdapter,
  prs: readonly ForgePr[],
  opts: NoticeCheckOpts,
): Promise<ForgePr[]> {
  const fetchComments = readPrComments(adapter);
  const out: ForgePr[] = [];
  for (const pr of prs) out.push(await stripUnansweredNotice(fetchComments, pr, opts));
  return out;
}

async function applyStaleWarn(
  adapter: ForgeAdapter,
  action: StaleAgentPrAction,
  ctx: HygieneContext,
  report: StaleAgentPrReport,
): Promise<void> {
  if (ctx.dryRun) {
    report.warned.push(action);
    return;
  }
  try {
    await adapter.prComment(action.pr, STALE_AGENT_PR.warnBody(ctx.warnDays, ctx.closeDays));
    report.warned.push(action);
  } catch (error) {
    report.failed.push({ pr: action.pr, kind: 'warn', error: errorMessage(error) });
  }
}

async function applyStaleClose(
  adapter: ForgeAdapter,
  action: StaleAgentPrAction,
  ctx: HygieneContext,
  report: StaleAgentPrReport,
): Promise<void> {
  if (ctx.dryRun) {
    report.closed.push(action);
    return;
  }
  if (typeof adapter.prClose !== 'function') {
    report.failed.push({ pr: action.pr, kind: 'close', error: 'forge adapter does not support prClose' });
    return;
  }
  try {
    // Close before commenting so a failed close never posts a comment that resets the stale clock.
    await adapter.prClose(action.pr);
    await adapter.prComment(action.pr, STALE_AGENT_PR.closeBody(ctx.closeDays));
    report.closed.push(action);
  } catch (error) {
    report.failed.push({ pr: action.pr, kind: 'close', error: errorMessage(error) });
  }
}

async function processStalePr(
  adapter: ForgeAdapter,
  fetchComments: (pr: number) => Promise<IssueComment[]>,
  pr: ForgePr,
  ctx: HygieneContext,
  report: StaleAgentPrReport,
): Promise<void> {
  if (ctx.keep?.(pr) || !isStaleAgentPrCandidate(pr, ctx)) return;
  let comments: IssueComment[];
  try {
    comments = await fetchComments(pr.number);
  } catch (error) {
    report.failed.push({ pr: pr.number, kind: 'read', error: errorMessage(error) });
    return;
  }
  const action = planStaleAgentPrAction(pr, comments, ctx);
  if (!action) return;
  if (action.kind === 'warn') await applyStaleWarn(adapter, action, ctx, report);
  else await applyStaleClose(adapter, action, ctx, report);
}

/** Warns or closes stale agent PRs via `adapter`; never deletes branches. `keep` names PRs left alone however old. */
export async function executeStaleAgentPrHygiene(
  adapter: ForgeAdapter,
  prs: readonly ForgePr[],
  opts: StaleCheckOpts & { dryRun?: boolean; keep?: (pr: ForgePr) => boolean },
): Promise<StaleAgentPrReport> {
  const report: StaleAgentPrReport = { warned: [], closed: [], failed: [] };
  const fetchComments = readPrComments(adapter);
  if (!fetchComments) return report;

  const { warnDays, closeDays } = resolveThresholds(opts);
  const ctx: HygieneContext = { ...opts, dryRun: opts.dryRun === true, warnDays, closeDays };
  for (const pr of prs) await processStalePr(adapter, fetchComments, pr, ctx, report);
  return report;
}
