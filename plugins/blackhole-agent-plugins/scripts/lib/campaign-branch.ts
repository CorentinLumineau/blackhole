// The one definition of a campaign worker branch name: `issue-<N>` with an optional `-<slug>`.
// Callers add a lane prefix (`blackhole/`, `claude/`, `antigravity/`, `refs/heads/blackhole/`).
import { LANE_NAME, ownLanes } from './lane.ts';

export const CAMPAIGN_BRANCH_TAIL = String.raw`issue-(\d+)(?:-[A-Za-z0-9][A-Za-z0-9._-]*)?`;

const BLACKHOLE_BRANCH = new RegExp(String.raw`^blackhole\/${CAMPAIGN_BRANCH_TAIL}$`);
const WORKER_BRANCH = new RegExp(String.raw`^([a-z0-9][a-z0-9._-]*)\/${CAMPAIGN_BRANCH_TAIL}$`);

/** True for `blackhole/issue-<N>` or `blackhole/issue-<N>-<slug>`; any other prefix or a missing number is false. */
export const isBlackholeBranchName = (name: string): boolean => BLACKHOLE_BRANCH.test(name);

/** `${lane}/issue-<N>` when a catchup lane is set, otherwise `blackhole/issue-<N>`. */
export const workerBranchFor = (issue: number, lane?: string | null): string =>
  `${lane && LANE_NAME.test(lane) ? lane : 'blackhole'}/issue-${issue}`;

export type CampaignWorkerBranch = { lane: string; issue: number };

/** Parse a `lane/issue-N[-slug]` worker branch (optional `refs/heads/` or `origin/` prefix). */
export const parseCampaignWorkerBranch = (name: string): CampaignWorkerBranch | null => {
  const trimmed = name.replace(/^refs\/heads\//, '').replace(/^origin\//, '');
  const match = WORKER_BRANCH.exec(trimmed);
  return match ? { lane: match[1], issue: Number(match[2]) } : null;
};

/** True when `name` is a worker branch owned by `lane` (or the legacy claude/blackhole pair when lane is unset). */
export const isCampaignWorkerBranch = (name: string, lane?: string | null): boolean => {
  const parsed = parseCampaignWorkerBranch(name);
  return parsed !== null && ownLanes(lane).has(parsed.lane);
};
