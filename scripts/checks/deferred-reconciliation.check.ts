import * as fs from 'fs';
import * as path from 'path';
import { parseFlags, unknownFlagKeys } from '../lib/argv-flags.ts';
import { readJsonFile } from '../lib/fs.ts';
import { normalizeSeverity } from '../lib/worker-json/constants.ts';
import { root, type CheckResult } from './check-utils.ts';

// Issue #809 / #2263 — deferred-reconciliation.check.ts (V-DEFER-01): surfaces `findings-ledger.json`
// `deferred` rows whose `deferred_to_issue` target closed on the forge (per `queue.json`, already
// forge-synced every turn, `forge-sync.md` § Native auto-sync) with no `reconciled_at` recorded.
// Per owner ruling BR-2263 (#2263), an unreconciled `deferred` BLOCK finding pointing to a merged or
// closed issue in `queue.json` fails (`ok: false`); non-BLOCK findings and untracked targets (absent
// from `queue.json`) stay advisory (`ok: true` with detail). Stays offline — no live `gh` calls.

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

export type UnreconciledDeferral = {
  findingId: string;
  vcode: string;
  target: number;
  blocking: boolean;
  message: string;
};

const CLOSED_STATUSES = new Set(['merged', 'closed']);
const KNOWN_CLI_FLAGS = ['ledger', 'queue'];
const CLI_USAGE =
  'Usage: bun run scripts/checks/deferred-reconciliation.check.ts [--ledger <path>] [--queue <path>]';

// Inspects `deferred` rows whose `deferred_to_issue` target resolved to a closed (`merged`/`closed`)
// `queue.json` status, or is absent from `queueIssues` ("untracked"), with no `reconciled_at` set.
// Only BLOCK-severity rows (canonical or legacy aliases normalized via `normalizeSeverity`) with a
// tracked closed target set `blocking: true`; non-BLOCK rows and untracked targets stay advisory.
export const inspectUnreconciledDeferrals = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
): UnreconciledDeferral[] => {
  const items: UnreconciledDeferral[] = [];
  for (const finding of findings) {
    if (finding.status !== 'deferred') continue;
    if (finding.reconciled_at) continue;
    const target = finding.deferred_to_issue;
    if (target == null) continue;

    const queueEntry = queueIssues[String(target)];
    if (queueEntry === undefined) {
      items.push({
        findingId: finding.id,
        vcode: finding.vcode,
        target,
        blocking: false,
        message: `${finding.id} (${finding.vcode}) deferred to #${target} — target untracked (absent from queue.json)`,
      });
      continue;
    }
    if (queueEntry.status !== undefined && CLOSED_STATUSES.has(queueEntry.status)) {
      const blocking = normalizeSeverity(finding.severity ?? '') === 'BLOCK';
      items.push({
        findingId: finding.id,
        vcode: finding.vcode,
        target,
        blocking,
        message: `${finding.id} (${finding.vcode}${blocking ? ', BLOCK' : ''}) deferred to #${target} — target closed (status: ${queueEntry.status}), unreconciled`,
      });
    }
  }
  return items;
};

export const findUnreconciledDeferrals = (findings: LedgerFinding[], queueIssues: QueueIssues): string[] =>
  inspectUnreconciledDeferrals(findings, queueIssues).map((item) => item.message);

const findUnexpectedArgs = (argv: string[]): string[] => {
  const unexpected: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) continue;
    const prev = i > 0 ? argv[i - 1] : '';
    if (prev === '--ledger' || prev === '--queue') continue;
    unexpected.push(arg);
  }
  return unexpected;
};

export const runCli = (argv: string[]): { exitCode: number; stdout?: string; stderr?: string } => {
  const unexpected = findUnexpectedArgs(argv);
  if (unexpected.length > 0) {
    return {
      exitCode: 2,
      stderr: `deferred-reconciliation: unexpected argument(s): ${unexpected.join(', ')}\n${CLI_USAGE}`,
    };
  }
  const flags = parseFlags(argv);
  const unknown = unknownFlagKeys(flags, KNOWN_CLI_FLAGS);
  if (unknown.length > 0) {
    return {
      exitCode: 2,
      stderr: `deferred-reconciliation: unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}\n${CLI_USAGE}`,
    };
  }
  for (const key of KNOWN_CLI_FLAGS) {
    if (key in flags && (typeof flags[key] !== 'string' || (flags[key] as string).trim() === '')) {
      return {
        exitCode: 2,
        stderr: `deferred-reconciliation: --${key} requires a non-empty path value\n${CLI_USAGE}`,
      };
    }
  }

  const hasLedger = 'ledger' in flags;
  const hasQueue = 'queue' in flags;
  if (hasLedger !== hasQueue) {
    return {
      exitCode: 2,
      stderr: `deferred-reconciliation: --ledger and --queue must be provided together\n${CLI_USAGE}`,
    };
  }
  const hasExplicitFlags = hasLedger && hasQueue;
  const ledgerFile = hasExplicitFlags
    ? path.resolve(flags.ledger as string)
    : path.join(root, '.blackhole', 'findings-ledger.json');
  const queueFile = hasExplicitFlags
    ? path.resolve(flags.queue as string)
    : path.join(root, '.blackhole', 'queue.json');
  if (hasExplicitFlags) {
    if (!fs.existsSync(ledgerFile)) {
      return { exitCode: 2, stderr: `deferred-reconciliation: ledger file not found: ${ledgerFile}` };
    }
    if (!fs.existsSync(queueFile)) {
      return { exitCode: 2, stderr: `deferred-reconciliation: queue file not found: ${queueFile}` };
    }
  }

  try {
    const [result] = checkDeferredReconciliation(ledgerFile, queueFile);
    return { exitCode: result.ok ? 0 : 1, stdout: JSON.stringify(result) };
  } catch (err) {
    return {
      exitCode: 2,
      stderr: `deferred-reconciliation: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
};

// Exported (rather than only the default-path `runChecks` entrypoint below) so tests and the CLI can
// point it at explicit fixtures without touching the live repo tree. File-absent-SKIP on either
// default input: a PR worktree/CI run never has `.blackhole/` (gitignored, main-clone-only).
export const checkDeferredReconciliation = (ledgerFile: string, queueFile: string): CheckResult[] => {
  if (!fs.existsSync(ledgerFile) || !fs.existsSync(queueFile)) {
    return [{ id: 'V-DEFER-01', ok: true }];
  }

  const ledger = readJsonFile(ledgerFile, ledgerFile) as { findings?: LedgerFinding[] };
  const queue = readJsonFile(queueFile, queueFile) as { issues?: QueueIssues };

  const items = inspectUnreconciledDeferrals(ledger.findings ?? [], queue.issues ?? {});
  const hasBlocking = items.some((item) => item.blocking);
  const detail = items.length ? items.map((item) => item.message).join('; ') : undefined;
  return [{ id: 'V-DEFER-01', ok: !hasBlocking, ...(detail ? { detail } : {}) }];
};

// ADR-007 T5/R2': domain entrypoint — pure, no side effects beyond reading the repo tree,
// glob-discovered by scripts/verify.ts.
export const runChecks = (): CheckResult[] =>
  checkDeferredReconciliation(
    path.join(root, '.blackhole', 'findings-ledger.json'),
    path.join(root, '.blackhole', 'queue.json'),
  );

if (import.meta.main) {
  const { exitCode, stdout, stderr } = runCli(process.argv.slice(2));
  if (stdout !== undefined) console.log(stdout);
  if (stderr !== undefined) console.error(stderr);
  process.exit(exitCode);
}
