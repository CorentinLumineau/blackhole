import { severityRank } from '../worker-json/constants.ts';
import type { LedgerFinding } from './types.ts';

// Recency key for the sort's tiebreak: last_seen_at when present (a hook-derived row bumped by
// a repeat), else created_at, else 0 (sorts last within its severity tier rather than throwing).
const ledgerRecencyKey = (f: LedgerFinding): number => {
  const ts = f.last_seen_at ?? f.created_at;
  if (!ts) return 0;
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? 0 : parsed;
};

// Open findings, BLOCK first then most recent — shared by the Ledger open section and the
// --json report's `ledger_open`.
export function sortOpenFindings(findings: LedgerFinding[]): LedgerFinding[] {
  return findings
    .filter((f) => f.status === 'open')
    .slice()
    .sort((a, b) => {
      const rankDiff = severityRank(b.severity) - severityRank(a.severity);
      if (rankDiff !== 0) return rankDiff;
      return ledgerRecencyKey(b) - ledgerRecencyKey(a);
    });
}

export type QueueHealth = 'healthy' | 'stalled' | 'degraded';

/**
 * Queue health verdict for the dashboard's Counts block. Deliberately narrow: inputs are the
 * three counts `formatDashboard()` already has in hand (forge availability, blocked count,
 * in-flight count) — not doc-health, which `bun run status` never reads, so folding it in would
 * assert something true about a signal this function cannot see. The label stays scoped to what
 * it actually covers.
 *
 * Priority order is load-bearing: an unreachable forge means the counts below cannot be trusted,
 * so `degraded` is checked first and overrides everything else regardless of blocked/in-flight.
 */
export function computeQueueHealth(input: {
  forgeOk: boolean;
  blockedCount: number;
  inFlightCount: number;
}): QueueHealth {
  if (!input.forgeOk) return 'degraded';
  if (input.blockedCount > 0 && input.inFlightCount === 0) return 'stalled';
  return 'healthy';
}
