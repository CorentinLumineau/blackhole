import type { ReplayResult, RestackResult } from '../stack-merge.ts';

export type MergeOutcome = ReplayResult | RestackResult;

export type MergeOutcomeHandlers<R extends MergeOutcome, T> = {
  [S in MergeOutcome['status']]: (result: Extract<R, { status: S }>) => T;
};

/**
 * Exhaustive typed dispatcher for `ReplayResult` / `RestackResult`. Every status variant must be
 * handled at compile time, and an unexpected runtime status fails closed instead of falling
 * through to a success path.
 */
export function dispatchMergeOutcome<R extends MergeOutcome, T>(
  result: R,
  handlers: MergeOutcomeHandlers<R, T>,
): T {
  const outcome: MergeOutcome = result;
  switch (outcome.status) {
    case 'conflict':
      return handlers.conflict(result as Extract<R, { status: 'conflict' }>);
    case 'unsupported':
      return handlers.unsupported(result as Extract<R, { status: 'unsupported' }>);
    case 'refused':
      return handlers.refused(result as Extract<R, { status: 'refused' }>);
    case 'merged':
      return handlers.merged(result as Extract<R, { status: 'merged' }>);
    case 'up-to-date':
      return handlers['up-to-date'](result as Extract<R, { status: 'up-to-date' }>);
    default: {
      const exhaustive: never = outcome;
      throw new Error(`Unexpected merge outcome status: ${String((exhaustive as { status?: unknown })?.status)}`);
    }
  }
}

export const formatUnsupportedOutcome = (issue: number, reason: string): string => `#${issue}: ${reason}`;

export const formatRefusedOutcome = (
  issue: number,
  verb: 'restack' | 'replay',
  code: string,
  reason: string,
): string => `#${issue}: ${verb} refused (${code}): ${reason}`;
