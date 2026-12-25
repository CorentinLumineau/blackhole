import * as rest from '../forge-adapter/github-rest.ts';
import type { LabelEvent } from '../forge-adapter/github-rest.ts';
import type { ForgePr } from '../forge-adapter/types.ts';

// Fail-closed read results and owner-approval freshness dating shared by `pr-readiness.ts`
// and the decide / forge-sync callers that check whether an approval covers the current head.

export type Failed = { error: string };

export const failed = (e: unknown): Failed => ({ error: e instanceof Error ? e.message : String(e) });

export const isFailed = <T>(v: T | Failed): v is Failed =>
  typeof v === 'object' && v !== null && 'error' in v && typeof (v as Failed).error === 'string';

export const attempt = <T>(read: () => T): T | Failed => {
  try {
    return read();
  } catch (e) {
    return failed(e);
  }
};

export type ApprovalReader = {
  listLabelEvents: (repo: string, pr: number) => LabelEvent[];
  viewHeadArrivalTime: (repo: string, ref: string, sha: string) => string;
};

export const githubApprovalReader: ApprovalReader = {
  listLabelEvents: rest.listLabelEvents,
  viewHeadArrivalTime: rest.viewHeadArrivalTime,
};

/** Latest `labeled` event time of the approved label and the time the head reached its branch, or the failure. */
export type Approval = { labeledAt: string | null; headArrivedAt: string } | Failed;

export const readApproval = (repo: string, pr: ForgePr, label: string, reader: ApprovalReader): Approval =>
  attempt(() => {
    if (!pr.headRepo) throw new Error('head repository unknown');
    const times = reader.listLabelEvents(repo, pr.number).filter((e) => e.label === label).map((e) => e.created_at);
    return { labeledAt: times.sort().at(-1) ?? null, headArrivedAt: reader.viewHeadArrivalTime(pr.headRepo, pr.headRefName, pr.headRefOid ?? '') };
  });

/** Fresh only when labelled strictly after this head was in place (`headArrivalTime`); anything unreadable is stale. */
export const isFresh = (approval: Approval): boolean =>
  !isFailed(approval) && approval.labeledAt !== null && Date.parse(approval.labeledAt) > Date.parse(approval.headArrivedAt);

/**
 * Why the merge train refuses the approved label of `pr`, `null` when the label covers its current head.
 * `undated`: a read failed, which a new label does not cure when the head repository is gone or closed
 * to this token.
 */
export type ApprovalGap = 'stale' | 'undated';

export const approvalGap = (repo: string, pr: ForgePr, label: string, reader: ApprovalReader = githubApprovalReader): ApprovalGap | null => {
  const approval = readApproval(repo, pr, label, reader);
  if (isFresh(approval)) return null;
  return isFailed(approval) ? 'undated' : 'stale';
};
