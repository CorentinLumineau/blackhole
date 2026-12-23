import * as fs from 'fs';
import * as path from 'path';
import { expandVcodeTableKey } from '../check-common.ts';
import { readJsonFile } from '../fs.ts';
import {
  COVERAGE_MAP_PATH,
  EXEMPTION_BUDGET_PATH,
  INVENTORY_JSON_PATH,
  REGENERATE_COMMAND,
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
import { replayReviewerFixture, replayWorkerFixture } from './replay.ts';
import {
  CLOSED_EXEMPTION_REASONS,
  type ExemptionBudget,
  type InventoryRow,
  type TestCitation,
} from './types.ts';

const TEST_FILE_RE = /\.(test|spec)\.[A-Za-z]+$/;
const TITLE_RE = /^(\s*)(describe|it|test|xit|xdescribe|xtest)((?:\.[A-Za-z]+(?:\((?:[^()]|\([^()]*\))*\))?)*)\s*\(/;
const NOT_PROOF_MODIFIERS = ['skip', 'todo', 'skipIf', 'failing'];
const COMMENT_LINE_RE = /^\s*(\/\/|\/\*|\*)/;
const EMPTY_BODY_RE = /(=>|function\s*\w*\s*\([^)]*\))\s*\{\s*\}\s*(,\s*[\d_]+\s*)?\)\s*;?\s*(\/\/.*)?$/;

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

function notProofModifier(line: string): string | null {
  const m = TITLE_RE.exec(line);
  if (!m) return null;
  if (m[2].startsWith('x')) return `${m[2]}(`;
  const mod = [...m[3].matchAll(/\.([A-Za-z]+)/g)]
    .map((x) => x[1])
    .find((x) => NOT_PROOF_MODIFIERS.includes(x));
  return mod ? `.${mod}` : null;
}

const STRING_LITERAL_RE = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
/** A line that closes a block; `])(` only carries an `each` table on to its title. */
const CLOSER_RE = /^\s*[})\]](?![\])}]*\()/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** A quoted import specifier or path whose last segment is the module, with or without its extension. */
function namesModule(lines: string[], modulePath: string): boolean {
  const stem = escapeRe(path.basename(modulePath).replace(/\.[cm]?[jt]sx?$/, ''));
  const re = new RegExp(`['"\`](?:[^'"\`]*/)?${stem}(?:\\.[cm]?[jt]sx?)?['"\`]`);
  return lines.some((line) => !COMMENT_LINE_RE.test(line) && re.test(line));
}

/** Last line of the `describe`/`it`/`test` block opened at `head`, read from indentation. */
function blockEnd(lines: string[], head: number): number {
  const bare = lines[head].replace(STRING_LITERAL_RE, '');
  if (bare.split('(').length === bare.split(')').length) return head;
  const indent = indentOf(lines[head]);
  for (let i = head + 1; i < lines.length; i += 1) {
    if (!lines[i].trim() || indentOf(lines[i]) > indent) continue;
    if (CLOSER_RE.test(lines[i])) return i;
    if (TITLE_RE.test(lines[i])) return i - 1;
  }
  return lines.length - 1;
}

const enclosingHeads = (lines: string[], at: number): number[] =>
  lines.slice(0, at + 1).flatMap((line, i) => (TITLE_RE.test(line) && blockEnd(lines, i) >= at ? [i] : []));

const isSkipped = (lines: string[], at: number): boolean =>
  enclosingHeads(lines, at).some((head) => notProofModifier(lines[head]) !== null);

function isLiveTest(lines: string[], head: number): boolean {
  const kind = TITLE_RE.exec(lines[head])?.[2];
  if (kind !== 'it' && kind !== 'test') return false;
  const block = lines.slice(head, blockEnd(lines, head) + 1).filter((l) => !COMMENT_LINE_RE.test(l));
  return !EMPTY_BODY_RE.test(block.join('\n')) && !isSkipped(lines, head);
}

/** Proof is a line inside a test that runs and does something, or the title of a `describe` holding one. */
function isProofLine(lines: string[], at: number): boolean {
  if (isSkipped(lines, at)) return false;
  if (enclosingHeads(lines, at).some((head) => isLiveTest(lines, head))) return true;
  if (TITLE_RE.exec(lines[at])?.[2] !== 'describe') return false;
  const end = blockEnd(lines, at);
  return lines.slice(at + 1, end + 1).some((_, i) => TITLE_RE.test(lines[at + 1 + i]) && isLiveTest(lines, at + 1 + i));
}

function checkTestFileProof(
  repoRoot: string,
  row: InventoryRow,
  citation: TestCitation,
  failures: string[],
): void {
  const abs = path.join(repoRoot, citation.path);
  if (!fs.existsSync(abs)) {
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

  const text = fs.readFileSync(abs, 'utf-8');
  const lines = text.split('\n');
  const liveHits: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (COMMENT_LINE_RE.test(lines[i])) continue;
    if (lines[i].includes(needle)) liveHits.push(i);
  }
  if (liveHits.length === 0) {
    failures.push(`${row.id}: needle "${needle}" not found in live code of ${citation.path}`);
    return;
  }

  if (!liveHits.some((hit) => isProofLine(lines, hit))) {
    failures.push(`${row.id}: needle "${needle}" in ${citation.path} only appears in skipped/empty tests`);
  }

  if (citation.kind === 'behavioural') {
    if (!citation.executes) {
      failures.push(`${row.id}: behavioural unit test citation "${citation.path}" must declare "executes"`);
    } else if (!fs.existsSync(path.join(repoRoot, citation.executes))) {
      failures.push(`${row.id}: executes target "${citation.executes}" does not exist`);
    } else if (!namesModule(lines, citation.executes)) {
      failures.push(`${row.id}: cited test ${citation.path} neither imports nor spawns executes target "${citation.executes}"`);
    }
  }
}

function checkFixtureDirProof(
  repoRoot: string,
  row: InventoryRow,
  citation: TestCitation,
  evalsRoot: string,
  lockEntryMap: Record<string, { rows: string[]; assertionsHash: string | null }> | null,
  failures: string[],
): void {
  const abs = path.join(repoRoot, citation.path);
  if (citation.kind !== 'behavioural') {
    failures.push(`${row.id}: fixture citation "${citation.path}" must carry kind "behavioural"`);
  }
  const isWorker = fs.existsSync(path.join(abs, 'fixture.json'));
  const isReviewer = fs.existsSync(path.join(abs, 'meta.json'));
  if (!isWorker && !isReviewer) {
    failures.push(`${row.id}: fixture directory "${citation.path}" has neither fixture.json nor meta.json`);
    return;
  }

  const fxId = path.basename(abs);
  const lockEntry = lockEntryMap?.[fxId];
  if (!lockEntry) {
    failures.push(`${row.id}: fixture "${citation.path}" is not in ${DEFAULT_EVALS_REL}/fixtures.lock.json`);
  }

  if (isWorker) {
    const spec = loadWorkerSpec(abs, { repoRoot });
    if (!spec.rows.includes(row.id)) {
      failures.push(`${row.id}: worker fixture "${citation.path}" does not declare ${row.id} in fixture.json rows`);
      return;
    }
    const mapped = normalizeAssertions(spec)[row.id];
    if (!mapped?.length) {
      failures.push(`${row.id}: worker fixture "${citation.path}" maps no assertions for ${row.id}`);
      return;
    }
    const fresh = checkManifestFreshness(abs, spec);
    if (!fresh.fresh) {
      failures.push(`${row.id}: worker fixture "${citation.path}" manifest stale (${fresh.reason})`);
    }
    const replayed = replayWorkerFixture(abs, { repoRoot });
    if (!replayed.pass) {
      const bad = replayed.results.filter((r) => r.status === 'fail' || r.status === 'error');
      failures.push(`${row.id}: worker fixture "${citation.path}" failed replay (${bad.map((b) => b.message).join('; ')})`);
    }
    if (lockEntry && lockEntry.assertionsHash !== assertionsHashOf(spec)) {
      failures.push(`${row.id}: fixture lock assertionsHash mismatch for ${fxId}`);
    }
  } else {
    const meta = loadReviewerMeta(abs);
    if (!meta.expected_vcodes.includes(row.id)) {
      failures.push(`${row.id}: reviewer fixture "${citation.path}" does not declare ${row.id} in expected_vcodes`);
      return;
    }
    const replayed = replayReviewerFixture(abs, { repoRoot });
    if (!replayed.pass) {
      failures.push(
        `${row.id}: reviewer fixture "${citation.path}" failed replay (${replayed.error ?? [...replayed.missing, ...replayed.underSeverity].join('; ')})`,
      );
    }
  }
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

  const drift = checkInventoryDrift(repoRoot);
  if (drift.missing) {
    failures.push(`${INVENTORY_JSON_PATH} is missing; regenerate with: ${REGENERATE_COMMAND}`);
  } else if (!drift.ok) {
    const parts: string[] = [];
    if (drift.added.length) parts.push(`added: ${drift.added.join(', ')}`);
    if (drift.removed.length) parts.push(`removed: ${drift.removed.join(', ')}`);
    if (drift.changed.length) parts.push(`changed: ${drift.changed.join(', ')}`);
    failures.push(`${INVENTORY_JSON_PATH} is out of date (${parts.join('; ')}); run: ${REGENERATE_COMMAND}`);
  }

  const budgetAbs = path.join(repoRoot, EXEMPTION_BUDGET_PATH);
  if (!fs.existsSync(budgetAbs)) {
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

  const inv = generateInventory(repoRoot);
  let provenBehavioural = 0;
  let provenRegistration = 0;
  let permanentExempt = 0;
  let pendingExempt = 0;
  let unmapped = 0;

  for (const row of inv.rows) {
    const rowCitations = row.tests.filter((t) => t.strength === 'row');
    if (rowCitations.length > 0) {
      if (row.exemption) {
        failures.push(`${row.id}: has row-level proof and must not also carry an exemption`);
      }
      const hasBehavioural = rowCitations.some((c) => c.kind === 'behavioural');
      if (hasBehavioural) provenBehavioural += 1;
      else provenRegistration += 1;

      for (const c of rowCitations) {
        const abs = path.join(repoRoot, c.path);
        if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
          checkFixtureDirProof(repoRoot, row, c, evalsRoot, lock?.fixtures ?? null, failures);
        } else {
          checkTestFileProof(repoRoot, row, c, failures);
        }
      }
    } else if (row.exemption) {
      const reason = row.exemption.reason;
      if (!(CLOSED_EXEMPTION_REASONS as readonly string[]).includes(reason)) {
        failures.push(`${row.id}: exemption reason "${String(reason)}" is not in the closed list (${CLOSED_EXEMPTION_REASONS.join(', ')})`);
      }
      if (!row.exemption.note || !row.exemption.note.trim()) {
        failures.push(`${row.id}: exemption requires a non-empty note`);
      }
      if (reason === 'pending-fixture') {
        if (!row.exemption.milestone || !row.exemption.milestone.trim()) {
          failures.push(`${row.id}: pending-fixture exemption requires a milestone`);
        }
        pendingExempt += 1;
      } else {
        permanentExempt += 1;
      }
    } else {
      unmapped += 1;
      failures.push(
        `${row.id}: unmapped — add row-level proof or a budgeted exemption in ${COVERAGE_MAP_PATH} and run: ${REGENERATE_COMMAND}`,
      );
    }
  }

  // Ratcheted numeric budgets
  if (!Number.isInteger(budgetDoc.minRows) || budgetDoc.minRows <= 0) {
    failures.push(`${EXEMPTION_BUDGET_PATH}: minRows must be a positive integer`);
  } else if (inv.rows.length < budgetDoc.minRows) {
    failures.push(`inventory row count ${inv.rows.length} dropped below minRows floor ${budgetDoc.minRows}`);
  }

  if (permanentExempt > budgetDoc.budget) {
    failures.push(`permanent exemptions (${permanentExempt}) exceed budget (${budgetDoc.budget})`);
  } else if (permanentExempt < budgetDoc.budget) {
    failures.push(`permanent exemptions (${permanentExempt}) are below budget (${budgetDoc.budget}) — ratchet budget down in ${EXEMPTION_BUDGET_PATH}`);
  }

  if (pendingExempt > budgetDoc.pendingFixture) {
    failures.push(`pending-fixture rows (${pendingExempt}) exceed budget (${budgetDoc.pendingFixture})`);
  } else if (pendingExempt < budgetDoc.pendingFixture) {
    failures.push(`pending-fixture rows (${pendingExempt}) are below budget (${budgetDoc.pendingFixture}) — ratchet pendingFixture down in ${EXEMPTION_BUDGET_PATH}`);
  }

  return {
    ok: failures.length === 0,
    failures,
    rows: inv.rows.length,
    provenBehavioural,
    provenRegistration,
    permanentExempt,
    pendingExempt,
    unmapped,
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
