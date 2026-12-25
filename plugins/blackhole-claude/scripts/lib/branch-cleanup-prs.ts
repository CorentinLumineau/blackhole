import type { ForgeAdapter, ForgePr } from './forge-adapter/types.ts';
import type { PrListReader } from './worktree-removal.ts';

/** The forge reads of a sweep. */
export type PrReads = Pick<ForgeAdapter, 'prList' | 'closedPrsOf'>;

export type OpenPrIndex = { byHead: Map<string, ForgePr>; bases: Set<string> };
export type ClosedPrIndex = { latestMergedByHead: Map<string, ForgePr>; firstClosedByHead: Map<string, ForgePr> };

const PR_LIST_START_LIMIT = 100;
const PR_LIST_MAX_LIMIT = 6400;

/**
 * Reads the whole open PR list. `prList` takes only a limit, so a list is complete when it comes back
 * shorter than the limit asked for; a full page grows the limit (x4) and re-reads, up to
 * PR_LIST_MAX_LIMIT, past which the list is reported `truncated` rather than trusted.
 */
export async function listOpenPrs(
  adapter: Pick<ForgeAdapter, 'prList'>,
): Promise<{ prs: ForgePr[]; truncated: boolean }> {
  for (let limit = PR_LIST_START_LIMIT; ; limit *= 4) {
    const prs = await adapter.prList({ state: 'open', limit });
    if (prs.length < limit) return { prs, truncated: false };
    if (limit >= PR_LIST_MAX_LIMIT) return { prs, truncated: true };
  }
}

/**
 * The PR lists the passes of one sweep share: the open list is read once, and the closed PRs once per branch. The first
 * read also covers `later`, the branches a later pass will ask for, because not every forge can look up a single branch.
 */
export const prListReader = (adapter: PrReads, later: () => readonly string[] = () => []): PrListReader => {
  let open: ReturnType<typeof listOpenPrs> | undefined;
  const asked = new Set<string>();
  const closed: ForgePr[] = [];
  let closedTruncated = false;
  return async (branches) => {
    const extra = asked.size === 0 ? later() : [];
    const missing = [...new Set([...branches, ...extra])].filter((branch) => !asked.has(branch));
    const [openList, found] = await Promise.all([
      (open ??= listOpenPrs(adapter)),
      missing.length > 0 ? adapter.closedPrsOf(missing) : { prs: [], truncated: false },
    ]);
    for (const branch of missing) asked.add(branch);
    closed.push(...found.prs);
    closedTruncated ||= found.truncated;
    return { open: openList.prs, closed, openTruncated: openList.truncated, closedTruncated };
  };
};

const isNewerMergedPr = (candidate: ForgePr, current: ForgePr): boolean => {
  const tc = candidate.mergedAt ? Date.parse(candidate.mergedAt) : 0;
  const tcur = current.mergedAt ? Date.parse(current.mergedAt) : 0;
  if (tc !== tcur) return tc > tcur;
  return candidate.number > current.number;
};

/** Indexes open PRs by head branch and collects all base branches targeted by open PRs. */
export const indexOpenPrs = (openPrs: readonly ForgePr[]): OpenPrIndex => {
  const byHead = new Map<string, ForgePr>();
  const bases = new Set<string>();
  for (const pr of openPrs) {
    if (!byHead.has(pr.headRefName)) byHead.set(pr.headRefName, pr);
    if (pr.baseRefName) bases.add(pr.baseRefName);
  }
  return { byHead, bases };
};

/** Indexes closed PRs by head branch, keeping both the latest merged PR and the first closed PR seen. */
export const indexClosedPrs = (closedPrs: readonly ForgePr[]): ClosedPrIndex => {
  const latestMergedByHead = new Map<string, ForgePr>();
  const firstClosedByHead = new Map<string, ForgePr>();
  for (const pr of closedPrs) {
    if (!firstClosedByHead.has(pr.headRefName)) firstClosedByHead.set(pr.headRefName, pr);
    if (pr.state === 'MERGED') {
      const prev = latestMergedByHead.get(pr.headRefName);
      if (!prev || isNewerMergedPr(pr, prev)) latestMergedByHead.set(pr.headRefName, pr);
    }
  }
  return { latestMergedByHead, firstClosedByHead };
};
