import * as fs from 'fs';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { readJsonFile } from './lib/fs.ts';
import { repoSlugFromOrigin } from './lib/forge-adapter/github-rest.ts';
import { detectForgeFromOrigin, readOriginUrl } from './lib/forge-detection.ts';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import {
  classifyDeferredFinding,
  manualTriageBatch,
  resolveClosureInfo,
  triageFindings,
  type ClassificationOutcome,
  type ClosureInfo,
  type FetchedIssue,
  type LedgerFinding,
  type QueueIssues,
  type TriageResult,
  type TriageSummary,
} from './lib/triage-deferred/classify.ts';
import {
  fetchUntrackedIssue,
  installTriagedLedger,
  reconcileLedgerFromQueue,
  reconcileOpenFindings,
  type OpenReconcileSummary,
  type QueueReconcileSummary,
} from './lib/triage-deferred/reconcile.ts';
import { PATTERN_FLAGS, runPatternMode, strayArguments } from './lib/triage-deferred/pattern-mode.ts';

const USAGE = [
  'Usage: bun run scripts/triage-deferred-findings.ts [--dry-run] [--offline] [--ledger <path>] [--queue <path>]',
  '       bun run scripts/triage-deferred-findings.ts --tag-pattern <slug> --ids <id>,<id> --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --promote [--dry-run] --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --manual-batch <count> --ledger <abs path>',
].join('\n');

// Issue #809 — triage of `findings-ledger.json`'s `deferred` backlog: reconciles every
// `deferred` row whose `deferred_to_issue` target has closed with no `reconciled_at` recorded
// yet, via the reproducible rule in `./lib/triage-deferred/classify.ts`. Idempotent and safe to
// re-invoke as new closed-target backlog accumulates — it skips a row whose reconciliation is
// final. Not a per-turn check (that's `scripts/checks/deferred-reconciliation.check.ts`,
// V-DEFER-01) — it mutates the live ledger and so is run by the orchestrator alone (single-writer
// invariant, `blackhole-state.md` § Single-writer invariant), never by an implementer worker.

export {
  classifyDeferredFinding,
  fetchUntrackedIssue,
  installTriagedLedger,
  manualTriageBatch,
  reconcileLedgerFromQueue,
  reconcileOpenFindings,
  resolveClosureInfo,
  runPatternMode,
  triageFindings,
  type ClassificationOutcome,
  type ClosureInfo,
  type FetchedIssue,
  type LedgerFinding,
  type OpenReconcileSummary,
  type QueueIssues,
  type QueueReconcileSummary,
  type TriageResult,
  type TriageSummary,
};

type LedgerDoc = { findings?: LedgerFinding[]; [key: string]: unknown };
type TriagePassOutcome = { findings: LedgerFinding[]; changed: number };

function parseCliArgs(argv: string[]): { dryRun: boolean; offline: boolean; ledgerPath: string; queuePath: string } {
  const flags = parseFlags(argv);
  const refuse = (message: string): never => {
    console.error(`${message}\n${USAGE}`);
    return process.exit(2);
  };
  return {
    dryRun: booleanFlag(flags, 'dry-run', refuse),
    offline: booleanFlag(flags, 'offline', refuse),
    ledgerPath: typeof flags.ledger === 'string' ? flags.ledger : path.join(root, '.blackhole', 'findings-ledger.json'),
    queuePath: typeof flags.queue === 'string' ? flags.queue : path.join(root, '.blackhole', 'queue.json'),
  };
}

const loadLedgerAndQueue = (
  ledgerPath: string,
  queuePath: string,
): { ledger: LedgerDoc; findings: LedgerFinding[]; queueIssues: QueueIssues } | null => {
  if (!fs.existsSync(ledgerPath)) {
    console.error(`Ledger file not found: ${ledgerPath}`);
    return null;
  }
  const ledger = readJsonFile(ledgerPath, ledgerPath) as LedgerDoc;
  const queue = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as { issues?: QueueIssues }) : { issues: {} };
  return { ledger, findings: ledger.findings ?? [], queueIssues: queue.issues ?? {} };
};

const runOfflineTriage = (findings: LedgerFinding[], queueIssues: QueueIssues, now: string): TriagePassOutcome => {
  const res = reconcileLedgerFromQueue(findings, queueIssues, now);
  console.log(`Examined (deferred): ${res.summary.deferredExamined}`);
  console.log(`Resolved (deferred): ${res.summary.deferredResolved}`);
  console.log(`Reopened (flagged manual-triage): ${res.summary.deferredReopened}`);
  console.log(`Untracked (deferred, skipped offline): ${res.summary.deferredUntracked}`);
  console.log(`Examined (open): ${res.summary.openExamined}`);
  console.log(`Resolved (open): ${res.summary.openResolved}`);
  console.log(`Flagged manual-triage (open): ${res.summary.openManualTriage}`);
  console.log(`Deferral restored (open): ${res.summary.openRestored}`);
  return { findings: res.findings, changed: res.summary.changed };
};

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Resolves the GitHub `owner/name` slug for online triage from the campaign holding `--ledger`,
 * never from `process.cwd()` — playbooks invoke this script with `--cwd "$BLACKHOLE_PLUGIN_ROOT"`.
 * Prefers `config.json` beside the ledger (failing closed on non-GitHub forges or malformed `repo`),
 * then falls back to the git `origin` remote of the ledger's directory.
 */
export const resolveOnlineRepo = (ledgerPath: string): string | null => {
  const campaignDir = path.dirname(path.resolve(ledgerPath));
  const configPath = path.join(campaignDir, 'config.json');
  const origin = readOriginUrl(campaignDir);
  if (fs.existsSync(configPath)) {
    let raw: unknown;
    try {
      raw = readJsonFile(configPath, configPath);
    } catch (error) {
      console.error(`triage-deferred-findings: unreadable ${configPath}: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const { forge, repo } = raw as { repo?: unknown; forge?: unknown };
    if (forge !== undefined && forge !== null) {
      if (typeof forge !== 'string') return null;
      const trimmedForge = forge.trim();
      if (trimmedForge !== '' && trimmedForge !== 'github') return null;
    }
    if (origin) {
      const detected = detectForgeFromOrigin(origin);
      if (detected !== null && detected !== 'github') return null;
    }
    if (repo !== undefined && repo !== null) {
      if (typeof repo !== 'string') return null;
      const trimmedRepo = repo.trim();
      if (trimmedRepo !== '') return REPO_SLUG_RE.test(trimmedRepo) ? trimmedRepo : null;
    }
  }
  return repoSlugFromOrigin(origin);
};

const runOnlineTriage = (findings: LedgerFinding[], queueIssues: QueueIssues, ledgerPath: string, now: string): TriagePassOutcome | null => {
  const repo = resolveOnlineRepo(ledgerPath);
  const deferredPass = triageFindings(findings, queueIssues, (n) => fetchUntrackedIssue(n, repo), now);
  const { summary } = deferredPass;

  console.log(`Examined: ${summary.examined}`);
  console.log(`Resolved: ${summary.resolved}`);
  console.log(`Reopened (flagged manual-triage): ${summary.reopened}`);
  console.log(`Untracked/unreachable: ${summary.untrackedOrUnreachable}`);

  if (summary.aborted) {
    console.error(
      `Aborted: reading issue #${summary.abortedAt} from the forge failed (rate limit, auth failure or no GitHub origin) — stopping run, ` +
        'reporting the partial result above rather than risking a false classification. No write performed.',
    );
    return null;
  }

  const openPass = reconcileOpenFindings(deferredPass.findings, queueIssues, now);
  const changed =
    summary.resolved + summary.reopened + openPass.summary.resolved + openPass.summary.manualTriage + openPass.summary.restored;
  if (openPass.summary.examined > 0) {
    console.log(`Examined (open): ${openPass.summary.examined}`);
    console.log(`Resolved (open): ${openPass.summary.resolved}`);
    console.log(`Flagged manual-triage (open): ${openPass.summary.manualTriage}`);
    console.log(`Deferral restored (open): ${openPass.summary.restored}`);
  }
  return { findings: openPass.findings, changed };
};

const persistTriagedLedger = (ledger: LedgerDoc, findings: LedgerFinding[], ledgerPath: string, now: string): number => {
  const updatedLedger = { ...ledger, findings, refreshed_at: now };
  const archiveDir = path.join(path.dirname(ledgerPath), 'archive');
  const result = installTriagedLedger(ledgerPath, archiveDir, updatedLedger);
  if (!result.ok) {
    console.error(`state-write-guard refused install: ${result.reason}`);
    return 1;
  }
  console.log('Ledger updated.');
  return 0;
};

function main(): number {
  const argv = process.argv.slice(2);
  // This mode writes, so a misspelt read-only flag must not land in it.
  const unknown = unknownFlagKeys(parseFlags(argv), ['dry-run', 'offline', 'ledger', 'queue']);
  const refused = [...unknown.map((k) => `--${k}`), ...strayArguments(argv)];
  if (refused.length) {
    console.error(`unknown argument(s): ${refused.join(', ')}\n${USAGE}`);
    return 2;
  }
  const { dryRun, offline, ledgerPath, queuePath } = parseCliArgs(argv);
  const loaded = loadLedgerAndQueue(ledgerPath, queuePath);
  if (!loaded) return 1;

  const now = new Date().toISOString();
  const outcome = offline
    ? runOfflineTriage(loaded.findings, loaded.queueIssues, now)
    : runOnlineTriage(loaded.findings, loaded.queueIssues, ledgerPath, now);
  if (!outcome) return 1;

  if (dryRun) {
    console.log('Dry run — no write performed.');
    return 0;
  }
  if (outcome.changed === 0) {
    console.log('No changes — ledger untouched.');
    return 0;
  }
  return persistTriagedLedger(loaded.ledger, outcome.findings, ledgerPath, now);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flags = parseFlags(argv);
  process.exit(PATTERN_FLAGS.some((name) => name in flags) ? await runPatternMode(argv) : main());
}
