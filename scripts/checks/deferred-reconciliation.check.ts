import * as fs from 'fs';
import * as path from 'path';
import { parseFlags } from '../lib/argv-flags.ts';
import { normalizeSeverity } from '../lib/worker-json/constants.ts';
import { root, type CheckResult } from './check-utils.ts';
import { readJsonFile } from '../lib/fs.ts';

// Issue #809 — deferred-reconciliation.check.ts: `findings-ledger.json`'s `deferred → resolved`
// transition was documented as "optional cleanup" and nothing ever reconciled a `deferred`
// finding whose `deferred_to_issue` target closed — the ledger's never-drop invariant was
// enforced at filing time (§ Write protocol step 5) but not at closure time. This enforces
// reconciliation mechanically: any unreconciled `deferred` finding with `severity: "BLOCK"` whose
// target is `merged`/`closed` in `queue.json` fails verification (`ok: false`), while non-`BLOCK`
// and untracked deferrals remain advisory warnings (`ok: true` with `detail`). Reads only
// `.blackhole/findings-ledger.json` + `.blackhole/queue.json` (both already forge-synced every
// turn, `forge-sync.md` § Native auto-sync) — no live `gh` call in this recurring check, matching
// every other `scripts/checks/*.check.ts`'s no-network convention.

export type LedgerFinding = {
  id: string;
  vcode: string;
  severity?: string;
  status: string;
  deferred_to_issue: number | null;
  reconciled_at?: string | null;
  file?: string;
};

export type QueueIssues = Record<string, { status?: string }>;

const CLOSED_STATUSES = new Set(['merged', 'closed']);

export type UnreconciledDeferral = {
  finding: LedgerFinding;
  target: number;
  closed: boolean;
  blocking: boolean;
  message: string;
};

const collectUnreconciledDeferrals = (findings: LedgerFinding[], queueIssues: QueueIssues): UnreconciledDeferral[] => {
  const items: UnreconciledDeferral[] = [];
  for (const finding of findings) {
    if (finding.status !== 'deferred') continue;
    if (finding.reconciled_at) continue;
    const target = finding.deferred_to_issue;
    if (target == null) continue;

    const queueEntry = queueIssues[String(target)];
    if (queueEntry === undefined) {
      items.push({
        finding,
        target,
        closed: false,
        blocking: false,
        message: `${finding.id} (${finding.vcode}) deferred to #${target} — target untracked (absent from queue.json)`,
      });
      continue;
    }
    if (queueEntry.status !== undefined && CLOSED_STATUSES.has(queueEntry.status)) {
      const blocking = normalizeSeverity(finding.severity ?? '') === 'BLOCK';
      items.push({
        finding,
        target,
        closed: true,
        blocking,
        message: `${finding.id} (${finding.vcode}) deferred to #${target} — target closed (status: ${queueEntry.status}), unreconciled`,
      });
    }
  }
  return items;
};

// Reports one description string per `deferred` row whose `deferred_to_issue` target resolves
// to a closed (`merged`/`closed`) `queue.json` status, or is absent from `queueIssues` entirely
// (the "untracked" category — e.g. #624, a target that was never ingested into queue.json), and
// has no `reconciled_at` set yet. A row already carrying `reconciled_at` was reconciled by a
// prior triage/check pass and is never re-flagged — recorded, not re-inferred (AC1).
export const findUnreconciledDeferrals = (findings: LedgerFinding[], queueIssues: QueueIssues): string[] =>
  collectUnreconciledDeferrals(findings, queueIssues).map((item) => item.message);

// Exported (rather than only the default-path `runChecks` entrypoint below) so tests can point
// it at a temp-dir fixture without touching the live repo tree — same pattern as
// `checkAdrWatch`/`checkQueueCoherence`. File-absent-SKIP on either input: a PR worktree/CI run
// never has `.blackhole/` (gitignored, main-clone-only) — same discipline as
// `queue-coherence.check.ts`/`parity-matrix.check.ts`.
export const checkDeferredReconciliation = (ledgerFile: string, queueFile: string): CheckResult[] => {
  if (!fs.existsSync(ledgerFile) || !fs.existsSync(queueFile)) {
    return [{ id: 'V-DEFER-01', ok: true }];
  }

  const ledger: { findings?: LedgerFinding[] } = readJsonFile(ledgerFile, ledgerFile) as { findings?: LedgerFinding[] };
  const queue: { issues?: QueueIssues } = readJsonFile(queueFile, queueFile) as { issues?: QueueIssues };

  const items = collectUnreconciledDeferrals(ledger.findings ?? [], queue.issues ?? {});
  const hasBlocking = items.some((item) => item.blocking);
  const warnings = items.map((item) => item.message);
  return [{ id: 'V-DEFER-01', ok: !hasBlocking, ...(warnings.length ? { detail: warnings.join('; ') } : {}) }];
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects beyond reading the repo tree, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] =>
  checkDeferredReconciliation(
    path.join(root, '.blackhole', 'findings-ledger.json'),
    path.join(root, '.blackhole', 'queue.json'),
  );

if (import.meta.main) {
  const flags = parseFlags(process.argv.slice(2));
  const ledgerFile =
    typeof flags.ledger === 'string'
      ? path.resolve(process.cwd(), flags.ledger)
      : path.join(root, '.blackhole', 'findings-ledger.json');
  const queueFile =
    typeof flags.queue === 'string'
      ? path.resolve(process.cwd(), flags.queue)
      : path.join(root, '.blackhole', 'queue.json');
  const [result] = checkDeferredReconciliation(ledgerFile, queueFile);
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}
