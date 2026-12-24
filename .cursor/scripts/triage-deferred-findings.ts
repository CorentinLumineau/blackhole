import * as fs from 'fs';
import * as path from 'path';
import { root } from './checks/check-utils.ts';
import { errorLine } from './lib/error-line.ts';
import { readJsonFile } from './lib/fs.ts';
import { installStateFile } from './lib/state-write-guard.ts';
import { mapRestIssue, repoSlugFromOrigin, viewIssue } from './lib/forge-adapter/github-rest.ts';
import { isManualTriage, severityRank } from './lib/worker-json/constants.ts';
import { readOriginUrl, resolveForgeForRepo } from './lib/forge-detection.ts';
import { booleanFlag, parseFlags, unknownFlagKeys } from './lib/argv-flags.ts';
import { isRecheckNotFixed, type LedgerFinding as ReviewedFinding } from './lib/promote-review-artifact.ts';
import { promoteFindings, tagPattern, type PromotionAdapter } from './lib/finding-promotion.ts';
import { guardForge } from './lib/boundary.ts';
import { createForgeAdapter } from './lib/forge-adapter/index.ts';
import type { ForgeAdapterConfig } from './lib/forge-adapter/types.ts';

// Issue #809 — triage of `findings-ledger.json`'s `deferred` backlog: reconciles every
// `deferred` row whose `deferred_to_issue` target has closed with no `reconciled_at` recorded
// yet, via the reproducible rule below. Idempotent and safe to re-invoke as new closed-target
// backlog accumulates — it skips a row whose reconciliation is final (`isReconciled`). Not a per-turn check
// (that's `scripts/checks/deferred-reconciliation.check.ts`, V-DEFER-01) — it mutates the live
// ledger and so is run by the orchestrator alone (single-writer invariant, `blackhole-state.md`
// § Single-writer invariant), never by an implementer worker.

export type LedgerFinding = {
  id: string;
  vcode: string;
  severity?: string;
  file?: string;
  issue_ref?: number | null;
  status: string;
  deferred_to_issue?: number | null;
  reconciled_at?: string | null;
  reconciliation_rule?: string | null;
  recheck?: ReviewedFinding['recheck'];
  [key: string]: unknown;
};

const isIssueNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

const isReconciled = (f: LedgerFinding): boolean => Boolean(f.reconciled_at) && f.reconciliation_rule !== 'manual-triage';

const isClosedQueueStatus = (status: string | undefined): boolean =>
  status === 'merged' || status === 'closed';

export type QueueIssues = Record<string, { status?: string; title?: string }>;

export type FetchedIssue = { state: 'OPEN' | 'CLOSED'; title?: string; body?: string };

export type ClosureInfo =
  | { kind: 'tracked'; closed: boolean; merged: boolean; title?: string }
  | { kind: 'untracked'; closed: boolean; title?: string; body?: string }
  | { kind: 'unreachable' };

// `.blackhole/queue.json` is already forge-synced every turn (`forge-sync.md` § Native
// auto-sync) — resolving closure state from it first, and calling `fetchUntracked` (the sole,
// scoped `gh issue view` exception, Codebase Conventions row 2) only when the target key is
// entirely absent from `queueIssues` (e.g. #624 — never ingested into queue.json).
export const resolveClosureInfo = (
  target: number,
  queueIssues: QueueIssues,
  fetchUntracked: (n: number) => FetchedIssue | null,
): ClosureInfo => {
  const entry = queueIssues[String(target)];
  if (entry !== undefined) {
    return { kind: 'tracked', closed: isClosedQueueStatus(entry.status), merged: entry.status === 'merged', title: entry.title };
  }
  const fetched = fetchUntracked(target);
  if (fetched === null) return { kind: 'unreachable' };
  return { kind: 'untracked', closed: fetched.state === 'CLOSED', title: fetched.title, body: fetched.body };
};

export type ClassificationOutcome =
  | { outcome: 'still-open' }
  | { outcome: 'unreachable' }
  | { outcome: 'resolved'; rule: 'closed-pr-title-match' | 'closed-pr-body-match' | 'merged-deferral-target' }
  | { outcome: 'reopen'; rule: 'manual-triage' };

const mentionsFinding = (text: string | undefined, f: LedgerFinding): boolean => {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (f.vcode && lower.includes(f.vcode.toLowerCase())) return true;
  if (f.file) {
    const base = f.file.split('/').pop() ?? f.file;
    if (base && lower.includes(base.toLowerCase())) return true;
  }
  return false;
};

// The reproducible classification rule (AC4): a closed target whose title (or, for an untracked
// target, body — the only case a body is available at all) explicitly references the finding's
// `vcode` or `file` basename is classified as the work having shipped (`resolved`). Every other
// closed target reopens to `open` (dropping the stale `deferred_to_issue` — it no longer covers
// the finding) flagged `manual-triage` for human confirmation, per this plan's Stop Condition on
// false-shipped risk: an unmatched title/body is not proof the work didn't ship, only that this
// heuristic can't confirm it did, so it defers to a human rather than guessing "resolved".
// Exception: a tracked target with queue status `merged` is a `deferred_to_issue` the finding was
// deferred into, so a landed PR means the deferral shipped whatever the title says. A plain
// `closed` target (e.g. wontfix) still needs the title match. `reconcileOpenFindings` passes
// `merged: false`: its `issue_ref` is where the finding was found, not a fix target.
export const classifyDeferredFinding = (f: LedgerFinding, closure: ClosureInfo): ClassificationOutcome => {
  if (closure.kind === 'unreachable') return { outcome: 'unreachable' };
  if (!closure.closed) return { outcome: 'still-open' };
  if (mentionsFinding(closure.title, f)) return { outcome: 'resolved', rule: 'closed-pr-title-match' };
  if (closure.kind === 'untracked' && mentionsFinding(closure.body, f)) {
    return { outcome: 'resolved', rule: 'closed-pr-body-match' };
  }
  if (closure.kind === 'tracked' && closure.merged) return { outcome: 'resolved', rule: 'merged-deferral-target' };
  return { outcome: 'reopen', rule: 'manual-triage' };
};

export type TriageSummary = {
  examined: number;
  resolved: number;
  reopened: number;
  untrackedOrUnreachable: number;
  aborted: boolean;
  abortedAt?: number;
};

export type TriageResult = { findings: LedgerFinding[]; summary: TriageSummary };

// Pure orchestration core: no fs/gh access — `fetchUntracked` is injected so this stays
// in-memory-testable (Codebase Conventions row 4, mirrors `findAdrWatchViolations`'s split).
// On an unreachable target, the Stop Condition ("never silently treat an unreachable target as
// open, and never let it produce a false resolved") applies at the run level, not the row level:
// the whole run aborts immediately, leaving every remaining row — including this one — untouched,
// rather than risking a wrong classification on an unverifiable target.
export const triageFindings = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  fetchUntracked: (n: number) => FetchedIssue | null,
  now = new Date().toISOString(),
): TriageResult => {
  const out: LedgerFinding[] = [];
  const summary: TriageSummary = { examined: 0, resolved: 0, reopened: 0, untrackedOrUnreachable: 0, aborted: false };

  for (let i = 0; i < findings.length; i++) {
    const f = findings[i];
    if (f.status !== 'deferred' || isReconciled(f) || !isIssueNumber(f.deferred_to_issue)) {
      out.push(f);
      continue;
    }

    summary.examined++;
    const closure = resolveClosureInfo(f.deferred_to_issue, queueIssues, fetchUntracked);
    const classification = classifyDeferredFinding(f, closure);

    if (classification.outcome === 'unreachable') {
      summary.aborted = true;
      summary.abortedAt = f.deferred_to_issue;
      out.push(f, ...findings.slice(i + 1));
      return { findings: out, summary };
    }

    if (classification.outcome === 'still-open') {
      out.push(f);
      continue;
    }

    if (closure.kind === 'untracked') summary.untrackedOrUnreachable++;

    if (classification.outcome === 'resolved') {
      summary.resolved++;
      out.push({ ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: classification.rule });
    } else {
      summary.reopened++;
      out.push({ ...f, status: 'open', reconciled_at: now, reconciliation_rule: classification.rule });
    }
  }

  return { findings: out, summary };
};

export type OpenReconcileSummary = {
  examined: number;
  resolved: number;
  manualTriage: number;
  /** Parked rows put back to `deferred` because their target issue is live again. */
  restored: number;
};

/**
 * The outcome of a second look at a parked row; null when it stays parked. A row that still names
 * its deferral target is judged as that deferral, never against `issue_ref`: a merged `issue_ref`
 * says where the finding was found, not that it was fixed. A target the queue does not hold proves
 * nothing and leaves the row parked. So does a last recheck of `not_fixed`: a reviewer saw the defect in
 * the code, which outranks what a rule reads from an issue.
 */
const settleParked = (f: LedgerFinding, queueIssues: QueueIssues, now: string): LedgerFinding | null => {
  if (isRecheckNotFixed(f)) return null;
  const deferral = isIssueNumber(f.deferred_to_issue);
  const target = deferral ? f.deferred_to_issue : f.issue_ref;
  const entry = isIssueNumber(target) ? queueIssues[String(target)] : undefined;
  if (!entry) return null;
  const closed = isClosedQueueStatus(entry.status);
  if (!closed) {
    if (!deferral) return null;
    const { reconciled_at: _at, reconciliation_rule: _rule, ...rest } = f;
    return { ...rest, status: 'deferred' } as LedgerFinding;
  }
  const c = classifyDeferredFinding(f, { kind: 'tracked', closed, merged: deferral && entry.status === 'merged', title: entry.title });
  return c.outcome === 'resolved' ? { ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: c.rule } : null;
};

/**
 * Reconciles stale `open` findings whose `issue_ref` is `merged` or `closed` in `queue.json` and
 * which do not yet carry `reconciled_at`. A closed issue whose title mentions the finding's `vcode`
 * or `file` basename resolves (`status: 'resolved'`, `reconciliation_rule: 'closed-pr-title-match'`);
 * any unmatched row — including an unmatched `BLOCK` row, which is never auto-closed — stays
 * `status: 'open'` with `reconciled_at` and `reconciliation_rule: 'manual-triage'`, and so does one whose
 * last recheck is `not_fixed`, whatever the title says and whatever rule it still carries. Such a row is parked also when
 * the queue holds no issue for it: nothing else would show it again. A row parked that way earlier goes through `settleParked`; it is counted only when its outcome changes.
 */
export const reconcileOpenFindings = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  now = new Date().toISOString(),
): { findings: LedgerFinding[]; summary: OpenReconcileSummary } => {
  const out: LedgerFinding[] = [];
  const summary: OpenReconcileSummary = { examined: 0, resolved: 0, manualTriage: 0, restored: 0 };

  for (const f of findings) {
    if (isManualTriage(f)) {
      const settled = settleParked(f, queueIssues, now);
      if (settled) {
        summary.examined++;
        if (settled.status === 'deferred') summary.restored++;
        else summary.resolved++;
      }
      out.push(settled ?? f);
      continue;
    }
    const isRefuted = isRecheckNotFixed(f);
    const entry = isIssueNumber(f.issue_ref) ? queueIssues[String(f.issue_ref)] : undefined;
    const isDue = entry ? isClosedQueueStatus(entry.status) : isRefuted;
    if (f.status !== 'open' || (f.reconciled_at && !isRefuted) || !isDue) {
      out.push(f);
      continue;
    }

    summary.examined++;
    const classification = classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: false, title: entry?.title });
    if (classification.outcome === 'resolved' && !isRefuted) {
      summary.resolved++;
      out.push({ ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: classification.rule });
    } else {
      summary.manualTriage++;
      out.push({ ...f, status: 'open', reconciled_at: now, reconciliation_rule: 'manual-triage' });
    }
  }

  return { findings: out, summary };
};

export type QueueReconcileSummary = {
  deferredExamined: number;
  deferredResolved: number;
  deferredReopened: number;
  deferredUntracked: number;
  openExamined: number;
  openResolved: number;
  openManualTriage: number;
  openRestored: number;
  changed: number;
};

/**
 * Offline, deterministic closure reconciliation using only `queue.json` (no forge/network calls).
 * Reconciles `deferred` rows whose `deferred_to_issue` is `merged`/`closed` in `queueIssues`
 * (skipping and counting untracked targets without aborting) and stale `open` rows whose
 * `issue_ref` is `merged`/`closed` in `queueIssues`. A deferred row reopened in the first pass
 * keeps its `deferred_to_issue`, so the second pass reaches the same verdict and leaves it untouched.
 */
export const reconcileLedgerFromQueue = (
  findings: LedgerFinding[],
  queueIssues: QueueIssues,
  now = new Date().toISOString(),
): { findings: LedgerFinding[]; summary: QueueReconcileSummary } => {
  let deferredExamined = 0;
  let deferredResolved = 0;
  let deferredReopened = 0;
  let deferredUntracked = 0;

  const afterDeferred = findings.map((f) => {
    if (f.status !== 'deferred' || isReconciled(f) || !isIssueNumber(f.deferred_to_issue)) return f;
    const entry = queueIssues[String(f.deferred_to_issue)];
    if (!entry) {
      deferredUntracked++;
      return f;
    }
    if (!isClosedQueueStatus(entry.status)) return f;

    deferredExamined++;
    const classification = classifyDeferredFinding(f, { kind: 'tracked', closed: true, merged: entry.status === 'merged', title: entry.title });
    if (classification.outcome === 'resolved') {
      deferredResolved++;
      return { ...f, status: 'resolved', reconciled_at: now, reconciliation_rule: classification.rule };
    }
    deferredReopened++;
    return { ...f, status: 'open', reconciled_at: now, reconciliation_rule: 'manual-triage' };
  });

  const openPass = reconcileOpenFindings(afterDeferred, queueIssues, now);
  return {
    findings: openPass.findings,
    summary: {
      deferredExamined,
      deferredResolved,
      deferredReopened,
      deferredUntracked,
      openExamined: openPass.summary.examined,
      openResolved: openPass.summary.resolved,
      openManualTriage: openPass.summary.manualTriage,
      openRestored: openPass.summary.restored,
      changed:
        deferredResolved + deferredReopened + openPass.summary.resolved + openPass.summary.manualTriage + openPass.summary.restored,
    },
  };
};

/**
 * The parked rows a person or the orchestrator has to settle, BLOCK first, then oldest. Ids are
 * assigned in filing order, and many old rows carry no `created_at`, so the id is the age.
 */
export const manualTriageBatch = (findings: LedgerFinding[], limit: number): LedgerFinding[] => {
  const filed = (f: LedgerFinding): number => Number(String(f.id).replace(/^F-/, ''));
  return findings
    .filter(isManualTriage)
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || filed(a) - filed(b))
    .slice(0, limit);
};

// The one forge read this script makes — only for a target absent from `queueIssues` entirely.
// A GitHub REST call through the forge adapter (ADR-048, V-FORGE-01). Any failure (auth, rate
// limit, issue truly gone, no GitHub origin) returns `null`, which `resolveClosureInfo` turns into
// `{ kind: 'unreachable' }` and `triageFindings` turns into an immediate run abort — see the
// Stop Condition note above.
export const fetchUntrackedIssue = (n: number, repo: string | null): FetchedIssue | null => {
  if (!repo) return null;
  try {
    const issue = mapRestIssue(viewIssue(repo, n));
    return { state: issue.state, title: issue.title, body: issue.body };
  } catch (error) {
    console.error(`issue #${n} of ${repo} not read: ${errorLine(error)}`);
    return null;
  }
};

// Snapshot-before-mutate, per `blackhole-state.md` § Write protocol — every install of a `.tmp`
// file over `findings-ledger.json` must archive the live content first. Isolated from `main()`
// so the test suite can exercise the full protocol against a `makeTempDir()` fixture, never live
// `.blackhole/` state (mirrors `migrate-ledger-schema.ts`'s `runMigration` split).
export function installTriagedLedger(
  ledgerPath: string,
  archiveDir: string,
  updatedLedger: { findings: LedgerFinding[]; [key: string]: unknown },
): { ok: true } | { ok: false; reason: string } {
  return installStateFile({
    livePath: ledgerPath,
    archiveDir,
    content: JSON.stringify(updatedLedger, null, 2),
    entityKey: 'findings',
  });
}

/** Tokens that are neither a flag nor the value of one: `-dry-run`, `manual-batch 5`. */
const strayArguments = (argv: string[]): string[] => argv.filter((token, i) => !token.startsWith('--') && !argv[i - 1]?.startsWith('--'));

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

  if (!fs.existsSync(ledgerPath)) {
    console.error(`Ledger file not found: ${ledgerPath}`);
    return 1;
  }
  const ledger: { findings?: LedgerFinding[]; [key: string]: unknown } = readJsonFile(ledgerPath, ledgerPath) as { findings?: LedgerFinding[]; [key: string]: unknown };
  const queue: { issues?: QueueIssues } = fs.existsSync(queuePath) ? (readJsonFile(queuePath, queuePath) as { issues?: QueueIssues }) : { issues: {} };
  const now = new Date().toISOString();

  let findings: LedgerFinding[];
  let changed: number;
  if (offline) {
    const res = reconcileLedgerFromQueue(ledger.findings ?? [], queue.issues ?? {}, now);
    findings = res.findings;
    changed = res.summary.changed;
    console.log(`Examined (deferred): ${res.summary.deferredExamined}`);
    console.log(`Resolved (deferred): ${res.summary.deferredResolved}`);
    console.log(`Reopened (flagged manual-triage): ${res.summary.deferredReopened}`);
    console.log(`Untracked (deferred, skipped offline): ${res.summary.deferredUntracked}`);
    console.log(`Examined (open): ${res.summary.openExamined}`);
    console.log(`Resolved (open): ${res.summary.openResolved}`);
    console.log(`Flagged manual-triage (open): ${res.summary.openManualTriage}`);
    console.log(`Deferral restored (open): ${res.summary.openRestored}`);
  } else {
    const repo = repoSlugFromOrigin(readOriginUrl(process.cwd()));
    const deferredPass = triageFindings(ledger.findings ?? [], queue.issues ?? {}, (n) => fetchUntrackedIssue(n, repo), now);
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
      return 1;
    }

    const openPass = reconcileOpenFindings(deferredPass.findings, queue.issues ?? {}, now);
    findings = openPass.findings;
    changed = summary.resolved + summary.reopened + openPass.summary.resolved + openPass.summary.manualTriage + openPass.summary.restored;
    if (openPass.summary.examined > 0) {
      console.log(`Examined (open): ${openPass.summary.examined}`);
      console.log(`Resolved (open): ${openPass.summary.resolved}`);
      console.log(`Flagged manual-triage (open): ${openPass.summary.manualTriage}`);
      console.log(`Deferral restored (open): ${openPass.summary.restored}`);
    }
  }

  if (dryRun) {
    console.log('Dry run — no write performed.');
    return 0;
  }

  if (changed === 0) {
    console.log('No changes — ledger untouched.');
    return 0;
  }

  const updatedLedger = { ...ledger, findings, refreshed_at: now };
  const archiveDir = path.join(path.dirname(ledgerPath), 'archive');
  const result = installTriagedLedger(ledgerPath, archiveDir, updatedLedger);
  if (!result.ok) {
    console.error(`state-write-guard refused install: ${result.reason}`);
    return 1;
  }

  console.log('Ledger updated.');
  return 0;
}

// `--manual-batch`, `--tag-pattern <slug> --ids <a>,<b>` and `--promote` (lib/finding-promotion.ts) take an absolute
// `--ledger`: this script's default ledger sits in its own checkout, and the playbooks run it from
// the plugin root. The repository and forge of `--promote` likewise come from the campaign that
// holds the ledger, never from the working directory, or a consumer's findings would be filed on
// the plugin's repository. A token that no flag takes is refused, so a misspelt `--dry-run` cannot file.
const PATTERN_FLAGS = ['tag-pattern', 'ids', 'promote', 'manual-batch'];
const USAGE = [
  'Usage: bun run scripts/triage-deferred-findings.ts [--dry-run] [--offline] [--ledger <path>] [--queue <path>]',
  '       bun run scripts/triage-deferred-findings.ts --tag-pattern <slug> --ids <id>,<id> --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --promote [--dry-run] --ledger <abs path>',
  '       bun run scripts/triage-deferred-findings.ts --manual-batch <count> --ledger <abs path>',
].join('\n');

export async function runPatternMode(
  argv: string[],
  createAdapter: (target: ForgeAdapterConfig) => PromotionAdapter = createForgeAdapter,
): Promise<number> {
  const flags = parseFlags(argv);
  try {
    const unknown = unknownFlagKeys(flags, [...PATTERN_FLAGS, 'ledger', 'dry-run']);
    if (unknown.length) throw new Error(`unknown flag(s): ${unknown.map((k) => `--${k}`).join(', ')}`);
    const stray = strayArguments(argv);
    if ('promote' in flags && flags.promote !== true) stray.push(flags.promote);
    if (stray.length) throw new Error(`unexpected argument(s): ${stray.join(', ')}`);
    const ledgerPath = flags.ledger;
    if (typeof ledgerPath !== 'string' || !path.isAbsolute(ledgerPath)) throw new Error('--ledger <absolute path> is required');
    const dryRun = booleanFlag(flags, 'dry-run');

    if ('manual-batch' in flags) {
      if ('promote' in flags || 'tag-pattern' in flags || 'ids' in flags || dryRun) throw new Error('--manual-batch takes only --ledger');
      const count = typeof flags['manual-batch'] === 'string' ? Number(flags['manual-batch']) : NaN;
      if (!Number.isInteger(count) || count < 1) throw new Error('--manual-batch needs a count of 1 or more');
      const all = (readJsonFile(ledgerPath, ledgerPath) as { findings?: LedgerFinding[] }).findings ?? [];
      const rows = manualTriageBatch(all, count).map(({ id, severity, vcode, file, line, summary, issue_ref, pr_ref, deferred_to_issue }) => ({
        id, severity, vcode, file, line, summary, issue_ref, pr_ref, deferred_to_issue,
      }));
      console.log(JSON.stringify({ parked: all.filter(isManualTriage).length, rows }, null, 2));
      return 0;
    }

    if ('tag-pattern' in flags || 'ids' in flags) {
      if ('promote' in flags || dryRun) throw new Error('--tag-pattern takes only --ids and --ledger');
      const { 'tag-pattern': slug, ids } = flags;
      if (typeof slug !== 'string' || typeof ids !== 'string') throw new Error('--tag-pattern <slug> and --ids <a>,<b> go together');
      const list = ids.split(',').map((id) => id.trim()).filter(Boolean);
      tagPattern(ledgerPath, list, slug);
      console.log(`Tagged ${list.join(', ')} as ${slug}.`);
      return 0;
    }

    const campaignDir = path.dirname(ledgerPath);
    const configPath = path.join(campaignDir, 'config.json');
    const config = readJsonFile(configPath, configPath) as { repo?: string; forge?: string; scope_milestone?: string };
    if (typeof config.repo !== 'string' || config.repo === '') throw new Error(`${configPath} has no repo`);
    const checkout = path.dirname(campaignDir);
    const forge = resolveForgeForRepo(checkout, config.forge);
    if (!forge.ok) throw new Error(forge.detail);
    guardForge(campaignDir);
    const adapter = createAdapter({ repo: config.repo, forge: forge.forge, checkout });

    const { due, filed, reused } = await promoteFindings({ ledgerPath, adapter, config, dryRun });
    if (due.length === 0) console.log('No pattern is due for promotion.');
    else if (dryRun) console.log(`Due (dry run): ${due.join(', ')}`);
    for (const { pattern, number } of reused) console.log(`Promotion of ${pattern} reuses #${number}.`);
    for (const { pattern, number } of filed) console.log(`Filed #${number} to promote ${pattern}.`);
    // A reused issue too: the run that filed it may have died before this line.
    for (const { number } of [...filed, ...reused]) {
      if (config.scope_milestone) console.log(`Set milestone ${config.scope_milestone} on #${number}.`);
    }
    return 0;
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 1;
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flags = parseFlags(argv);
  process.exit(PATTERN_FLAGS.some((name) => name in flags) ? await runPatternMode(argv) : main());
}
