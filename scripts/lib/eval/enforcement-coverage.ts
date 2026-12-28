import * as fs from 'fs';
import * as path from 'path';
import { expandVcodeTableKey } from '../check-common.ts';
import { readJsonFile } from '../fs.ts';
import {
  COVERAGE_MAP_PATH,
  EXEMPTION_BUDGET_PATH,
  INVENTORY_JSON_PATH,
  REGENERATE_COMMAND,
  type InventoryDriftResult,
  checkInventoryDrift,
  generateInventory,
} from './enforcement-inventory.ts';
import {
  DEFAULT_EVALS_REL,
  checkLock,
  lockPath,
  readLock,
} from './fixture-lock.ts';
import {
  assertionsHashOf,
  checkManifestFreshness,
  loadReviewerMeta,
  loadWorkerSpec,
  normalizeAssertions,
} from './fixture-spec.ts';
import { type TestProof, readTestProof } from './test-proof.ts';
import {
  type ReviewerReplayResult,
  type WorkerReplayResult,
  replayReviewerFixture,
  replayWorkerFixture,
} from './replay.ts';
import {
  CLOSED_EXEMPTION_REASONS,
  type AssertionSpecItem,
  type ExemptionBudget,
  type InventoryRow,
  type ReviewerFixtureMeta,
  type RowExemption,
  type TestCitation,
  type WorkerFixtureSpec,
} from './types.ts';

interface CachedTestFile {
  text: string;
  lines: string[];
  proof?: TestProof;
}

interface CachedWorkerFixture {
  kind: 'worker';
  spec?: WorkerFixtureSpec;
  assertions?: Record<string, AssertionSpecItem[]>;
  assertionsHash?: string;
  fresh?: { fresh: boolean; reason: string };
  replayed?: WorkerReplayResult;
}

interface CachedReviewerFixture {
  kind: 'reviewer';
  meta?: ReviewerFixtureMeta;
  replayed?: ReviewerReplayResult;
}

type CachedFixture = { kind: 'none' } | CachedWorkerFixture | CachedReviewerFixture;

type LockEntry = { rows: string[]; assertionsHash: string | null };
type LockEntryMap = Record<string, LockEntry> | null;

type RowClassification =
  | 'provenBehavioural'
  | 'provenRegistration'
  | 'permanentExempt'
  | 'pendingExempt'
  | 'unmapped';

interface CoverageRunCache {
  testFiles: Map<string, CachedTestFile>;
  fixtures: Map<string, CachedFixture>;
  severityByRow: Map<string, 'BLOCK' | 'WARN'>;
}

const TEST_FILE_RE = /\.(test|spec)\.[A-Za-z]+$/;
const COMMENT_LINE_RE = /^\s*(\/\/|\/\*|\*)/;

const escapeRe = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const holdsToken = (text: string, id: string): boolean =>
  new RegExp(`(^|[^\\w-])${escapeRe(id)}(?![\\w-])`).test(text);

function rowIdentifiers(row: InventoryRow): string[] {
  const ids = new Set<string>([row.id, ...row.codes, ...expandVcodeTableKey(row.id)]);
  return [...ids];
}

function needleNamesRow(row: InventoryRow, needle: string): boolean {
  return rowIdentifiers(row).some((id) => holdsToken(needle, id));
}

function checkTestFileProof(
  repoRoot: string,
  row: InventoryRow,
  citation: TestCitation,
  cache: CoverageRunCache,
  failures: string[],
): void {
  const abs = path.join(repoRoot, citation.path);
  if (!cache.testFiles.has(abs) && !fs.existsSync(abs)) {
    failures.push(`${row.id}: cited test file "${citation.path}" does not exist`);
    return;
  }
  if (!TEST_FILE_RE.test(citation.path)) {
    failures.push(`${row.id}: row-level citation "${citation.path}" must be a .test.ts/.spec.ts file or a fixture dir`);
    return;
  }
  const needle = citation.needle ?? '';
  if (!needle) {
    failures.push(`${row.id}: unit test citation "${citation.path}" must specify a non-empty needle`);
    return;
  }
  if (!needleNamesRow(row, needle)) {
    failures.push(`${row.id}: needle "${needle}" in ${citation.path} does not name ${row.id}`);
    return;
  }

  let cached = cache.testFiles.get(abs);
  if (!cached) {
    const text = fs.readFileSync(abs, 'utf-8');
    cached = { text, lines: text.split('\n') };
    cache.testFiles.set(abs, cached);
  }
  const liveHits: number[] = [];
  let lineStart = 0;
  for (const line of cached.lines) {
    if (!COMMENT_LINE_RE.test(line) && line.includes(needle)) liveHits.push(lineStart + line.indexOf(needle));
    lineStart += line.length + 1;
  }
  if (liveHits.length === 0) {
    failures.push(`${row.id}: needle "${needle}" not found in live code of ${citation.path}`);
    return;
  }

  const proof = (cached.proof ??= readTestProof(abs, cached.text));
  if (!liveHits.some((hit) => proof.isProofAt(hit))) {
    failures.push(`${row.id}: needle "${needle}" in ${citation.path} only appears in skipped/empty tests`);
  }

  if (citation.kind === 'behavioural') {
    if (!citation.executes) {
      failures.push(`${row.id}: behavioural unit test citation "${citation.path}" must declare "executes"`);
    } else if (!fs.existsSync(path.join(repoRoot, citation.executes))) {
      failures.push(`${row.id}: executes target "${citation.executes}" does not exist`);
    } else if (!proof.namesModule(citation.executes)) {
      failures.push(`${row.id}: cited test ${citation.path} neither imports nor spawns executes target "${citation.executes}"`);
    }
  }
}

function getFixtureEntry(abs: string, cache: CoverageRunCache): CachedFixture {
  let entry = cache.fixtures.get(abs);
  if (!entry) {
    const isWorker = fs.existsSync(path.join(abs, 'fixture.json'));
    const isReviewer = !isWorker && fs.existsSync(path.join(abs, 'meta.json'));
    entry = isWorker ? { kind: 'worker' } : isReviewer ? { kind: 'reviewer' } : { kind: 'none' };
    cache.fixtures.set(abs, entry);
  }
  return entry;
}

interface FixtureTarget {
  repoRoot: string;
  abs: string;
  fxId: string;
  rowId: string;
  citationPath: string;
}

function formatWorkerReplayFailure(replayed: WorkerReplayResult): string {
  return replayed.results
    .filter((r) => r.status === 'fail' || r.status === 'error')
    .map((b) => b.message)
    .join('; ');
}

function checkWorkerReplayAndLock(
  target: FixtureTarget,
  spec: WorkerFixtureSpec,
  entry: CachedWorkerFixture,
  lockEntry: LockEntry | undefined,
  failures: string[],
): void {
  const { repoRoot, abs, fxId, rowId, citationPath } = target;
  const fresh = (entry.fresh ??= checkManifestFreshness(abs, spec));
  if (!fresh.fresh) {
    failures.push(`${rowId}: worker fixture "${citationPath}" manifest stale (${fresh.reason})`);
  }
  const replayed = (entry.replayed ??= replayWorkerFixture(abs, { repoRoot }));
  if (!replayed.pass) {
    failures.push(`${rowId}: worker fixture "${citationPath}" failed replay (${formatWorkerReplayFailure(replayed)})`);
  }
  if (lockEntry && lockEntry.assertionsHash !== (entry.assertionsHash ??= assertionsHashOf(spec))) {
    failures.push(`${rowId}: fixture lock assertionsHash mismatch for ${fxId}`);
  }
}

function checkWorkerFixtureProof(
  target: FixtureTarget,
  entry: CachedWorkerFixture,
  lockEntry: LockEntry | undefined,
  failures: string[],
): void {
  const { repoRoot, abs, rowId, citationPath } = target;
  const spec = (entry.spec ??= loadWorkerSpec(abs, { repoRoot }));
  if (!spec.rows.includes(rowId)) {
    failures.push(`${rowId}: worker fixture "${citationPath}" does not declare ${rowId} in fixture.json rows`);
    return;
  }
  const assertions = (entry.assertions ??= normalizeAssertions(spec));
  if (!assertions[rowId]?.length) {
    failures.push(`${rowId}: worker fixture "${citationPath}" maps no assertions for ${rowId}`);
    return;
  }
  checkWorkerReplayAndLock(target, spec, entry, lockEntry, failures);
}

function checkReviewerFixtureProof(
  target: FixtureTarget,
  entry: CachedReviewerFixture,
  severityByRow: Map<string, 'BLOCK' | 'WARN'>,
  failures: string[],
): void {
  const { repoRoot, abs, rowId, citationPath } = target;
  const meta = (entry.meta ??= loadReviewerMeta(abs));
  if (!meta.expected_vcodes.includes(rowId)) {
    failures.push(`${rowId}: reviewer fixture "${citationPath}" does not declare ${rowId} in expected_vcodes`);
    return;
  }
  const replayed = (entry.replayed ??= replayReviewerFixture(abs, {
    repoRoot,
    severityByRow,
  }));
  if (!replayed.pass) {
    const detail = replayed.error ?? [...replayed.missing, ...replayed.underSeverity].join('; ');
    failures.push(`${rowId}: reviewer fixture "${citationPath}" failed replay (${detail})`);
  }
}

function checkFixtureDirProof(
  repoRoot: string,
  row: InventoryRow,
  citation: TestCitation,
  lockEntryMap: LockEntryMap,
  cache: CoverageRunCache,
  failures: string[],
): void {
  const abs = path.join(repoRoot, citation.path);
  if (citation.kind !== 'behavioural') {
    failures.push(`${row.id}: fixture citation "${citation.path}" must carry kind "behavioural"`);
  }
  const entry = getFixtureEntry(abs, cache);
  if (entry.kind === 'none') {
    failures.push(`${row.id}: fixture directory "${citation.path}" has neither fixture.json nor meta.json`);
    return;
  }

  const fxId = path.basename(abs);
  const lockEntry = lockEntryMap?.[fxId];
  if (!lockEntry) {
    failures.push(`${row.id}: fixture "${citation.path}" is not in ${DEFAULT_EVALS_REL}/fixtures.lock.json`);
  }

  const target: FixtureTarget = { repoRoot, abs, fxId, rowId: row.id, citationPath: citation.path };
  if (entry.kind === 'worker') {
    checkWorkerFixtureProof(target, entry, lockEntry, failures);
  } else {
    checkReviewerFixtureProof(target, entry, cache.severityByRow, failures);
  }
}

function appendDriftFailures(drift: InventoryDriftResult, failures: string[]): void {
  if (drift.missing) {
    failures.push(`${INVENTORY_JSON_PATH} is missing; regenerate with: ${REGENERATE_COMMAND}`);
    return;
  }
  if (drift.ok) return;

  const parts: string[] = [];
  if (drift.added.length) parts.push(`added: ${drift.added.join(', ')}`);
  if (drift.removed.length) parts.push(`removed: ${drift.removed.join(', ')}`);
  if (drift.changed.length) parts.push(`changed: ${drift.changed.join(', ')}`);
  failures.push(`${INVENTORY_JSON_PATH} is out of date (${parts.join('; ')}); run: ${REGENERATE_COMMAND}`);
}

function validateExemption(
  rowId: string,
  exemption: RowExemption,
  failures: string[],
): 'pending' | 'permanent' {
  const { reason, note, milestone } = exemption;
  if (!(CLOSED_EXEMPTION_REASONS as readonly string[]).includes(reason)) {
    failures.push(
      `${rowId}: exemption reason "${String(reason)}" is not in the closed list (${CLOSED_EXEMPTION_REASONS.join(', ')})`,
    );
  }
  if (!note?.trim()) {
    failures.push(`${rowId}: exemption requires a non-empty note`);
  }
  if (reason === 'pending-fixture') {
    if (!milestone?.trim()) {
      failures.push(`${rowId}: pending-fixture exemption requires a milestone`);
    }
    return 'pending';
  }
  return 'permanent';
}

function checkExactBudget(
  label: string,
  field: string,
  actual: number,
  budget: number,
  failures: string[],
): void {
  if (actual > budget) {
    failures.push(`${label} (${actual}) exceed budget (${budget})`);
  } else if (actual < budget) {
    failures.push(`${label} (${actual}) are below budget (${budget}) — ratchet ${field} down in ${EXEMPTION_BUDGET_PATH}`);
  }
}

function checkBudgetRatchets(
  rowCount: number,
  permanentExempt: number,
  pendingExempt: number,
  budgetDoc: ExemptionBudget,
  failures: string[],
): void {
  if (!Number.isInteger(budgetDoc.minRows) || budgetDoc.minRows <= 0) {
    failures.push(`${EXEMPTION_BUDGET_PATH}: minRows must be a positive integer`);
  } else if (rowCount < budgetDoc.minRows) {
    failures.push(`inventory row count ${rowCount} dropped below minRows floor ${budgetDoc.minRows}`);
  }

  checkExactBudget('permanent exemptions', 'budget', permanentExempt, budgetDoc.budget, failures);
  checkExactBudget('pending-fixture rows', 'pendingFixture', pendingExempt, budgetDoc.pendingFixture, failures);
}

function isFixtureDir(abs: string, cache: CoverageRunCache): boolean {
  if (cache.fixtures.has(abs)) return true;
  if (cache.testFiles.has(abs)) return false;
  return fs.existsSync(abs) && fs.statSync(abs).isDirectory();
}

function checkRowCitations(
  repoRoot: string,
  row: InventoryRow,
  rowCitations: TestCitation[],
  lockFixtures: LockEntryMap,
  cache: CoverageRunCache,
  failures: string[],
): 'provenBehavioural' | 'provenRegistration' {
  if (row.exemption) {
    failures.push(`${row.id}: has row-level proof and must not also carry an exemption`);
  }
  for (const citation of rowCitations) {
    const abs = path.join(repoRoot, citation.path);
    if (isFixtureDir(abs, cache)) {
      checkFixtureDirProof(repoRoot, row, citation, lockFixtures, cache, failures);
    } else {
      checkTestFileProof(repoRoot, row, citation, cache, failures);
    }
  }
  return rowCitations.some((c) => c.kind === 'behavioural') ? 'provenBehavioural' : 'provenRegistration';
}

function checkInventoryRow(
  repoRoot: string,
  row: InventoryRow,
  lockFixtures: LockEntryMap,
  cache: CoverageRunCache,
  failures: string[],
): RowClassification {
  const rowCitations = row.tests.filter((t) => t.strength === 'row');
  if (rowCitations.length > 0) {
    return checkRowCitations(repoRoot, row, rowCitations, lockFixtures, cache, failures);
  }
  if (row.exemption) {
    return validateExemption(row.id, row.exemption, failures) === 'pending'
      ? 'pendingExempt'
      : 'permanentExempt';
  }
  failures.push(
    `${row.id}: unmapped — add row-level proof or a budgeted exemption in ${COVERAGE_MAP_PATH} and run: ${REGENERATE_COMMAND}`,
  );
  return 'unmapped';
}

export interface CoverageCheckResult {
  ok: boolean;
  failures: string[];
  rows: number;
  provenBehavioural: number;
  provenRegistration: number;
  permanentExempt: number;
  pendingExempt: number;
  unmapped: number;
  budget: number;
  pendingBudget: number;
  minRows: number;
}

export function checkEnforcementCoverage(repoRoot: string): CoverageCheckResult {
  const failures: string[] = [];

  const budgetAbs = path.join(repoRoot, EXEMPTION_BUDGET_PATH);
  const hasBudget = fs.existsSync(budgetAbs);
  const inv = hasBudget ? generateInventory(repoRoot) : undefined;

  appendDriftFailures(checkInventoryDrift(repoRoot, inv), failures);

  if (!hasBudget || !inv) {
    failures.push(`${EXEMPTION_BUDGET_PATH} is missing`);
    return {
      ok: false,
      failures,
      rows: 0,
      provenBehavioural: 0,
      provenRegistration: 0,
      permanentExempt: 0,
      pendingExempt: 0,
      unmapped: 0,
      budget: 0,
      pendingBudget: 0,
      minRows: 0,
    };
  }

  const budgetDoc = readJsonFile(budgetAbs, EXEMPTION_BUDGET_PATH) as ExemptionBudget;
  const evalsRoot = path.join(repoRoot, DEFAULT_EVALS_REL);
  const lock = fs.existsSync(lockPath(evalsRoot)) ? readLock(evalsRoot) : null;
  const lockFixtures = lock?.fixtures ?? null;

  const cache: CoverageRunCache = {
    testFiles: new Map(),
    fixtures: new Map(),
    severityByRow: new Map(inv.rows.map((r) => [r.id, r.severity])),
  };

  const counts: Record<RowClassification, number> = {
    provenBehavioural: 0,
    provenRegistration: 0,
    permanentExempt: 0,
    pendingExempt: 0,
    unmapped: 0,
  };

  for (const row of inv.rows) {
    counts[checkInventoryRow(repoRoot, row, lockFixtures, cache, failures)] += 1;
  }

  checkBudgetRatchets(inv.rows.length, counts.permanentExempt, counts.pendingExempt, budgetDoc, failures);

  return {
    ok: failures.length === 0,
    failures,
    rows: inv.rows.length,
    ...counts,
    budget: budgetDoc.budget,
    pendingBudget: budgetDoc.pendingFixture,
    minRows: budgetDoc.minRows,
  };
}

export function checkEvalFixtureLocks(repoRoot: string): { ok: boolean; failures: string[] } {
  const evalsRoot = path.join(repoRoot, DEFAULT_EVALS_REL);
  if (!fs.existsSync(lockPath(evalsRoot))) {
    return {
      ok: false,
      failures: [`${DEFAULT_EVALS_REL}/fixtures.lock.json is missing; run: bun run eval:lock write`],
    };
  }
  const lock = readLock(evalsRoot);
  const res = checkLock(repoRoot, evalsRoot, lock);
  if (res.ok) return { ok: true, failures: [] };

  const failures: string[] = [];
  for (const [id, f] of Object.entries(res.fixtures)) {
    if (f.ok) continue;
    if (f.missing) failures.push(`${id}: not in fixtures.lock.json`);
    else if (f.stale.length) failures.push(`${id}: stale inputs (${f.stale.join(', ')}) — re-record with: bun run eval:record --only ${id}`);
    else if (f.declChanged) failures.push(`${id}: declared rows or assertions changed — run: bun run eval:lock redeclare ${id}`);
  }
  for (const orphan of res.orphans) {
    failures.push(`${orphan}: in fixtures.lock.json but no longer on disk`);
  }
  return { ok: false, failures };
}
