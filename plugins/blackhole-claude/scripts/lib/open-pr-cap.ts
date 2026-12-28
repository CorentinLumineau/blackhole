import type { ForgePr } from './forge-adapter/types.ts';
import {
  AGENT_BRANCH_PREFIXES,
  executeStaleAgentPrHygiene,
  isAgentPr,
  isStaleAgentPrCandidate,
  planStaleAgentPrAction,
  readOwnerApprovedLabels,
  STALE_AGENT_PR,
  withoutStaleNotices,
} from './stale-agent-pr.ts';

// Open agent PR cap policy (#2339, #3395).
// Pure predicates; stale/superseded agent PR hygiene lives in `./stale-agent-pr.ts`
// and is re-exported below for backwards compatibility.

/** Default cap on simultaneously open agent PRs (`wave_scheduling.max_open_agent_prs`). */
export const DEFAULT_MAX_OPEN_AGENT_PRS = 6;

/** Issue label exempt from the open agent PR cap. */
export const OPEN_PR_CAP_EXEMPT_LABEL = 'priority:P0';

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

/** Counts the open agent PRs in a PR list. A draft that `isHeld` names does not count: it waits on the owner, so no work of the campaign can close it. */
export function countOpenAgentPrs(
  prs: readonly ForgePr[],
  opts: { lane?: string | null; isHeld?: (pr: number) => boolean } = {},
): number {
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

// Backwards-compatible re-exports from `./stale-agent-pr.ts`.
export const STALE_AGENT_PR_WARN_DAYS = STALE_AGENT_PR.WARN_DAYS;
export const STALE_AGENT_PR_CLOSE_DAYS = STALE_AGENT_PR.CLOSE_DAYS;
export const MARKER_STALE_AGENT_PR = STALE_AGENT_PR.MARKER_STALE;
export const DEFAULT_OWNER_APPROVED_LABEL = STALE_AGENT_PR.DEFAULT_OWNER_APPROVED_LABEL;
export const MARKER_SUPERSEDED_PR = STALE_AGENT_PR.MARKER_SUPERSEDED;
export const staleAgentPrWarnBody = STALE_AGENT_PR.warnBody;
export const staleAgentPrCloseBody = STALE_AGENT_PR.closeBody;
export const supersededPrBody = STALE_AGENT_PR.supersededBody;

export {
  AGENT_BRANCH_PREFIXES,
  executeStaleAgentPrHygiene,
  isAgentPr,
  isStaleAgentPrCandidate,
  planStaleAgentPrAction,
  readOwnerApprovedLabels,
  withoutStaleNotices,
};

export type { StaleAgentPrAction, StaleAgentPrReport } from './stale-agent-pr.ts';
