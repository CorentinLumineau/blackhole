import * as fs from 'fs';
import * as path from 'path';
import { evaluateDocTreeHealth } from './checks/doc-health.check.ts';
import { root } from './checks/check-utils.ts';
import { parseDecisionLogIds } from './decision-log-append.ts';
import { readJsonFile, writeJsonAtomic } from './lib/fs.ts';
import { FOREIGN_INDEX_NOTE } from './lib/doc-index-generate.ts';
import { sweepDocLifecycle } from './lib/doc-lifecycle-sweep.ts';
import { parseFlags } from './lib/argv-flags.ts';
import { hashDocContract, resolveDocContract, type ResolveDocContractOptions } from './lib/doc-contract.ts';

// Issue #499 (ADR-021 D6 residual) — the always-on-channel half of the Scope-1 doc-tree health
// signal. `doc-health.check.ts` (PR #494 / issue #462) delivered detection; nothing read it
// anywhere (verified: `grep -rln "doc-health\|doc_debt\|DOC_HEALTH" src/references/*.md
// src/agents/*.md` on ac80755 returns only doc-governance.md itself). This script closes that
// gap by writing `.blackhole/doc-health.json`, daily through the forge sync (see blackhole-state.md
// § Doc-Health Signal), reusing `evaluateDocTreeHealth` (V-INT-02) rather than re-deriving the
// four-threshold aggregation.

export type DocHealthSignal = {
  version: 1;
  refreshed_at: string;
  doc_debt: 'yes' | 'no';
  detail: string | null;
  decision_log_silent_prs: number;
  lifecycle_debt: number;
  doc_contract: { source: string; path: string | null; schema_version: number; fellBackBecause: string | null };
  doc_contract_hash: string;
};

export type DocHealthSignalOptions = {
  /** Hash recorded by the previous run; absent or empty means first run, which never reports a change. */
  previousContractHash?: string | null;
  contractOptions?: ResolveDocContractOptions;
};

type QueueJsonShape = { issues?: Record<string, { status?: string; pr?: number | null }> };

// Issue #717 (R-12) — advisory count of merged PRs whose decisions never reached
// decision-log.md's Records table, additive to doc_debt/detail (Execution Strategy item 3: this
// must never change their derivation). Existence-gated no-op on either file missing, matching
// evaluateIndexDangling/evaluateOrphanFiles' idiom — a decision log predates most campaigns and
// a missing queue.json is a valid state outside the campaign runtime, not a hard error.
export const computeDecisionLogSilentPrs = (decisionLogPath: string, queueJsonPath: string): number => {
  if (!fs.existsSync(decisionLogPath) || !fs.existsSync(queueJsonPath)) return 0;
  const loggedIds = parseDecisionLogIds(fs.readFileSync(decisionLogPath, 'utf-8'));
  const queue = readJsonFile(queueJsonPath, queueJsonPath) as QueueJsonShape;
  let silent = 0;
  for (const issue of Object.values(queue.issues ?? {})) {
    if (issue.status === 'merged' && typeof issue.pr === 'number' && !loggedIds.has(issue.pr)) silent++;
  }
  return silent;
};

export const computeDocHealthSignal = (
  docsDir: string,
  now: Date = new Date(),
  queueJsonPath = '',
  options: DocHealthSignalOptions = {},
): DocHealthSignal => {
  const resolved = resolveDocContract(path.dirname(docsDir), options.contractOptions);
  const result = evaluateDocTreeHealth(docsDir, resolved.contract);
  const contractHash = hashDocContract(resolved.contract);
  const previous = options.previousContractHash;
  const changeNote = typeof previous === 'string' && previous !== '' && previous !== contractHash
    ? `V-DOCHEALTH-03: doc contract changed (${previous.slice(0, 12)} -> ${contractHash.slice(0, 12)}, source ${resolved.source})`
    : null;
  const fallbackNote = resolved.fellBackBecause ? `V-DOCHEALTH-03: doc contract fell back to ${resolved.source} (${resolved.fellBackBecause})` : null;
  const detail = [result.detail, changeNote, fallbackNote].filter((d): d is string => !!d).join('; ') || null;
  const decisionLogPath = path.join(docsDir, 'reference/decision-log.md');
  const sweep = sweepDocLifecycle(path.dirname(docsDir), { docsDir, queuePath: queueJsonPath });
  return {
    version: 1,
    refreshed_at: now.toISOString(),
    doc_debt: (detail ?? '').split('; ').some((d) => d && d !== FOREIGN_INDEX_NOTE) ? 'yes' : 'no',
    detail,
    decision_log_silent_prs: computeDecisionLogSilentPrs(decisionLogPath, queueJsonPath),
    lifecycle_debt: sweep.lifecycle_debt,
    doc_contract: {
      source: resolved.source,
      path: resolved.path,
      schema_version: resolved.contract.schema_version,
      fellBackBecause: resolved.fellBackBecause,
    },
    doc_contract_hash: contractHash,
  };
};

// Same lightweight tmp+rename idiom as campaign-resume-signal.ts:writeResumeRequestAtomic —
// deliberately not the heavier state-write-guard.ts, since this file is fully recomputed from
// source every time and never read as authoritative campaign state (blackhole-state.md §
// Write protocol scopes that guard to queue.json/findings-ledger.json only).
export const writeDocHealthSignalAtomic = (campaignDir: string, signal: DocHealthSignal): void => {
  writeJsonAtomic(path.join(campaignDir, 'doc-health.json'), signal, { ensureDir: true });
};

// `--repo-root <abs>` points the signal at a consumer checkout (Scope-2 read-only evaluation, its
// signal written to that checkout's own `.blackhole/`); absent, it stays blackhole's own root.
export const resolveRepoRoot = (argv: string[], ownRoot: string): string => {
  const value = parseFlags(argv)['repo-root'];
  if (value === undefined) return ownRoot;
  if (typeof value !== 'string') throw new Error('--repo-root requires a directory path');
  const resolved = path.resolve(value);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`--repo-root is not an existing directory: ${resolved}`);
  }
  return resolved;
};

const readPreviousContractHash = (file: string): string | null => {
  try {
    const parsed = readJsonFile(file, 'doc-health.json') as { doc_contract_hash?: unknown };
    return typeof parsed.doc_contract_hash === 'string' ? parsed.doc_contract_hash : null;
  } catch {
    return null;
  }
};

// Computes the signal for one repo root and writes <repoRoot>/.blackhole/doc-health.json.
// The previous file's doc_contract_hash is the last-seen store; an unreadable file means no prior hash.
export const runDocHealthSignal = (repoRoot: string, contractOptions?: ResolveDocContractOptions): DocHealthSignal => {
  const campaignDir = path.join(repoRoot, '.blackhole');
  const signal = computeDocHealthSignal(
    path.join(repoRoot, 'documentation'),
    new Date(),
    path.join(campaignDir, 'queue.json'),
    { previousContractHash: readPreviousContractHash(path.join(campaignDir, 'doc-health.json')), contractOptions },
  );
  writeDocHealthSignalAtomic(campaignDir, signal);
  return signal;
};

function main(): void {
  let repoRoot: string;
  try {
    repoRoot = resolveRepoRoot(process.argv.slice(2), root);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
  const signal = runDocHealthSignal(repoRoot);
  console.log(
    `doc_debt=${signal.doc_debt}${signal.detail ? ` detail=${signal.detail}` : ''} decision_log_silent_prs=${signal.decision_log_silent_prs} lifecycle_debt=${signal.lifecycle_debt} doc_contract=${signal.doc_contract.source} doc_contract_hash=${signal.doc_contract_hash.slice(0, 12)}`,
  );
}

if (import.meta.main) {
  main();
}
