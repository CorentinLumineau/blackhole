import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { readJsonFile } from '../fs.ts';
import { VCODES_PATH } from './enforcement-inventory.ts';
import {
  assertionsHashOf,
  loadReviewerMeta,
  loadWorkerSpec,
  sha256Text,
  workerSpecHash,
} from './fixture-spec.ts';
import {
  type AuditModuleMeta,
  type LockBuildCache,
  composeAgentDoc,
  createLockBuildCache,
  extractScopedComposedSections,
  hashFile,
  owningModulesForRow,
  readVcodeRowLines,
  resolveGlob,
  scanAuditModules,
} from './lock-inputs.ts';
import {
  type FixtureKind,
  type FixtureLock,
  type FixtureLockEntry,
  type FixtureManifest,
  FixtureError,
  SYNTHETIC_SEED_PROVENANCE,
  toPosixPath,
} from './types.ts';

export { type AuditModuleMeta, type LockBuildCache, createLockBuildCache } from './lock-inputs.ts';

export const LOCK_FILE = 'fixtures.lock.json';
export const DEFAULT_EVALS_REL = 'fixtures/evals';
const REVIEWER_AGENT = 'src/agents/reviewer.md';

export const ALWAYS_ON_GLOBS = [
  'src/references/audits/*.md',
  'src/references/audit-modules/*.md',
  VCODES_PATH,
];

export const lockPath = (evalsRoot: string): string => path.join(evalsRoot, LOCK_FILE);

export interface DiscoveredFixture {
  id: string;
  kind: FixtureKind;
  dir: string;
}

export function discoverFixtures(evalsRoot: string): DiscoveredFixture[] {
  const found: DiscoveredFixture[] = [];
  if (!fs.existsSync(evalsRoot)) return found;

  const workersDir = path.join(evalsRoot, 'workers');
  if (fs.existsSync(workersDir)) {
    for (const name of fs.readdirSync(workersDir).sort()) {
      const dir = path.join(workersDir, name);
      if (
        fs.statSync(dir).isDirectory() &&
        fs.existsSync(path.join(dir, 'fixture.json')) &&
        (fs.existsSync(path.join(dir, 'transcript.jsonl')) || fs.existsSync(path.join(dir, 'manifest.json')))
      ) {
        found.push({ id: name, kind: 'worker', dir });
      }
    }
  }

  for (const sub of ['incidents', 'clean']) {
    const subDir = path.join(evalsRoot, sub);
    if (!fs.existsSync(subDir)) continue;
    for (const name of fs.readdirSync(subDir).sort()) {
      const dir = path.join(subDir, name);
      if (
        fs.statSync(dir).isDirectory() &&
        fs.existsSync(path.join(dir, 'meta.json')) &&
        fs.existsSync(path.join(dir, 'transcript.jsonl'))
      ) {
        found.push({ id: name, kind: 'reviewer', dir });
      }
    }
  }

  return found;
}

interface EntryInputsResult {
  rows: string[];
  canary: string | null;
  assertionsHash: string | null;
  recorded: FixtureLockEntry['recorded'];
}

function hashVcodeRows(
  fxId: string,
  rows: string[],
  vcodeLines: Map<string, string>,
  inputs: Record<string, string>,
): void {
  for (const rowId of rows) {
    const line = vcodeLines.get(rowId);
    if (!line) {
      throw new FixtureError(`fixture ${fxId}: declared row "${rowId}" is not in ${VCODES_PATH}`);
    }
    inputs[`vcode:${rowId}`] = sha256Text(line);
  }
}

function hashDeclaredPaths(
  repoRoot: string,
  fxId: string,
  kindLabel: string,
  relPaths: string[],
  inputs: Record<string, string>,
  cache?: LockBuildCache,
): void {
  for (const relPath of relPaths) {
    const abs = path.join(repoRoot, relPath);
    if (!fs.existsSync(abs)) {
      throw new FixtureError(`fixture ${fxId}: ${kindLabel} "${relPath}" not found`);
    }
    inputs[toPosixPath(relPath)] = hashFile(abs, cache);
  }
}

function readWorkerRecordedMeta(fxDir: string): FixtureLockEntry['recorded'] {
  const manifestPath = path.join(fxDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  const m = readJsonFile(manifestPath, manifestPath) as FixtureManifest;
  return {
    claudeVersion: m.claudeVersion ?? null,
    modelId: m.modelsUsed?.[0] ?? m.requestedModel ?? null,
    recordedOn: m.recordedOn ?? null,
  };
}

function buildWorkerEntryInputs(
  repoRoot: string,
  fx: DiscoveredFixture,
  vcodeLines: Map<string, string>,
  inputs: Record<string, string>,
  cache?: LockBuildCache,
): EntryInputsResult {
  const spec = loadWorkerSpec(fx.dir, { repoRoot });
  const rows = [...spec.rows];
  const agentRel = `src/agents/${spec.agent}.md`;

  inputs[`composed:${agentRel}`] = sha256Text(composeAgentDoc(repoRoot, agentRel, cache));
  hashVcodeRows(fx.id, rows, vcodeLines, inputs);
  hashDeclaredPaths(repoRoot, fx.id, 'audit_module', spec.audit_modules ?? [], inputs, cache);
  hashDeclaredPaths(repoRoot, fx.id, 'seed', spec.seeds, inputs, cache);
  inputs[`${toPosixPath(path.relative(repoRoot, fx.dir))}/fixture.json`] = workerSpecHash(spec);

  return {
    rows,
    canary: spec.canary ?? null,
    assertionsHash: assertionsHashOf(spec),
    recorded: readWorkerRecordedMeta(fx.dir),
  };
}

function buildReviewerEntryInputs(
  repoRoot: string,
  fx: DiscoveredFixture,
  vcodeLines: Map<string, string>,
  auditModules: AuditModuleMeta[],
  inputs: Record<string, string>,
  cache?: LockBuildCache,
): EntryInputsResult {
  const meta = loadReviewerMeta(fx.dir);
  const rows = [...meta.expected_vcodes];
  const canary = meta.canary ?? null;
  const declaredModules = meta.audit_modules ?? [];
  const composedReviewer = composeAgentDoc(repoRoot, REVIEWER_AGENT, cache);

  hashVcodeRows(fx.id, rows, vcodeLines, inputs);
  const owning = rows.flatMap((r) => owningModulesForRow(r, auditModules));
  hashDeclaredPaths(repoRoot, fx.id, 'audit_module', declaredModules, inputs, cache);
  for (const m of owning) {
    inputs[m.relPath] = hashFile(path.join(repoRoot, m.relPath), cache);
  }

  if (canary || meta.kind === 'clean') {
    // Canaries and clean fixtures hash the full composed reviewer prompt
    inputs[`composed:${REVIEWER_AGENT}`] = sha256Text(composedReviewer);
  } else {
    // Non-canary incident fixtures hash only the composed sections relevant to their declared rules
    const scoped = extractScopedComposedSections(composedReviewer, rows, owning);
    inputs[`composed-scope:${REVIEWER_AGENT}`] = sha256Text(scoped);
  }

  const fxRel = toPosixPath(path.relative(repoRoot, fx.dir));
  for (const f of ['diff.patch', 'context.md']) {
    const abs = path.join(fx.dir, f);
    if (fs.existsSync(abs)) inputs[`${fxRel}/${f}`] = hashFile(abs, cache);
  }
  inputs[`${fxRel}/meta.json`] = sha256Text(
    JSON.stringify({ kind: meta.kind, expected_vcodes: rows, audit_modules: declaredModules }),
  );

  return { rows, canary, assertionsHash: null, recorded: null };
}

function addCanaryInputs(
  repoRoot: string,
  inputs: Record<string, string>,
  cache?: LockBuildCache,
): void {
  inputs[`composed:${REVIEWER_AGENT}`] = sha256Text(composeAgentDoc(repoRoot, REVIEWER_AGENT, cache));
  for (const g of ALWAYS_ON_GLOBS) {
    for (const f of resolveGlob(repoRoot, g, cache)) {
      inputs[f] = hashFile(path.join(repoRoot, f), cache);
    }
  }
}

export function buildEntry(
  repoRoot: string,
  fx: DiscoveredFixture,
  cache?: LockBuildCache,
): FixtureLockEntry {
  const inputs: Record<string, string> = {};
  const vcodeLines = readVcodeRowLines(repoRoot, cache);
  const auditModules = scanAuditModules(repoRoot, cache);

  const entry =
    fx.kind === 'worker'
      ? buildWorkerEntryInputs(repoRoot, fx, vcodeLines, inputs, cache)
      : buildReviewerEntryInputs(repoRoot, fx, vcodeLines, auditModules, inputs, cache);

  if (entry.canary) {
    addCanaryInputs(repoRoot, inputs, cache);
  }

  const sortedInputs = Object.fromEntries(Object.keys(inputs).sort().map((k) => [k, inputs[k]]));
  const inputHash = sha256Text(
    Object.entries(sortedInputs)
      .map(([k, v]) => `${k} ${v}`)
      .join('\n'),
  );

  return {
    kind: fx.kind,
    canary: entry.canary,
    dir: toPosixPath(path.relative(repoRoot, fx.dir)),
    rows: entry.rows,
    assertionsHash: entry.assertionsHash,
    recorded: entry.recorded,
    inputHash,
    inputs: sortedInputs,
  };
}

/** The lock inputs a new session is needed for. A `vcode:` row change is re-declared instead (`redeclare`). */
export const promptInputs = (inputs: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(inputs).filter(([k]) => !k.startsWith('vcode:')));

/**
 * `eval:record` stores `promptInputs` beside the recording (`recordedInputs` in a worker's `manifest.json`, a
 * reviewer's `meta.json`). The lock cannot serve: `eval:lock write` rewrites it without a session.
 */
function isNotReRecorded(repoRoot: string, fx: DiscoveredFixture, inputs: Record<string, string>): boolean {
  const { provenance } = fx.kind === 'worker' ? loadWorkerSpec(fx.dir, { repoRoot }) : loadReviewerMeta(fx.dir);
  if (provenance === SYNTHETIC_SEED_PROVENANCE) return false;
  const file = path.join(fx.dir, fx.kind === 'worker' ? 'manifest.json' : 'meta.json');
  if (!fs.existsSync(file)) return true;
  const stored = (readJsonFile(file, file) as { recordedInputs?: Record<string, string> }).recordedInputs;
  return !isDeepStrictEqual(stored, promptInputs(inputs));
}

export function buildLock(
  repoRoot: string,
  evalsRoot: string,
  options: { only?: string; previous?: FixtureLock } = {},
): FixtureLock {
  const all = discoverFixtures(evalsRoot);
  if (options.only && !all.some((f) => f.id === options.only)) {
    throw new FixtureError(`no recorded fixture "${options.only}" under ${evalsRoot}`);
  }
  const fixtures: Record<string, FixtureLockEntry> = {};
  const cache = createLockBuildCache();
  for (const fx of all) {
    if (options.only && fx.id !== options.only && options.previous?.fixtures?.[fx.id]) {
      fixtures[fx.id] = options.previous.fixtures[fx.id];
    } else if (!options.only || fx.id === options.only) {
      fixtures[fx.id] = buildEntry(repoRoot, fx, cache);
    }
  }
  return { schema: 1, alwaysOn: [...ALWAYS_ON_GLOBS], fixtures };
}

export function readLock(evalsRoot: string): FixtureLock {
  const p = lockPath(evalsRoot);
  try {
    return readJsonFile(p, p) as FixtureLock;
  } catch (e) {
    throw new FixtureError(`lock ${p} unreadable (${(e as Error).message})`);
  }
}

export function serializeLock(lock: FixtureLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export interface FixtureLockCheckItem {
  ok: boolean;
  stale: string[];
  declChanged: boolean;
  missing: boolean;
  /** A recording made against other prompt inputs, or with none stored. Leaves `ok` alone. */
  notReRecorded: boolean;
}

export interface LockCheckResult {
  ok: boolean;
  fixtures: Record<string, FixtureLockCheckItem>;
  orphans: string[];
}

export function checkLock(repoRoot: string, evalsRoot: string, lock: FixtureLock): LockCheckResult {
  const all = discoverFixtures(evalsRoot);
  const fixtures: Record<string, FixtureLockCheckItem> = {};
  const cache = createLockBuildCache();
  for (const fx of all) {
    const old = lock.fixtures?.[fx.id];
    const now = buildEntry(repoRoot, fx, cache);
    const notReRecorded = isNotReRecorded(repoRoot, fx, now.inputs);
    if (!old) {
      fixtures[fx.id] = { ok: false, stale: [], declChanged: false, missing: true, notReRecorded };
      continue;
    }
    const allKeys = new Set([...Object.keys(now.inputs), ...Object.keys(old.inputs)]);
    const stale = [...allKeys].filter((k) => now.inputs[k] !== old.inputs[k]).sort();
    const declChanged =
      JSON.stringify(now.rows) !== JSON.stringify(old.rows) || now.assertionsHash !== old.assertionsHash;
    fixtures[fx.id] = { ok: stale.length === 0 && !declChanged, stale, declChanged, missing: false, notReRecorded };
  }
  const ids = new Set(all.map((f) => f.id));
  const orphans = Object.keys(lock.fixtures ?? {}).filter((id) => !ids.has(id)).sort();
  return {
    ok: orphans.length === 0 && Object.values(fixtures).every((f) => f.ok),
    fixtures,
    orphans,
  };
}

export function staleFor(
  lock: FixtureLock,
  changedFiles: string[],
): { stale: Array<{ id: string; reasons: string[] }> } {
  const normalized = changedFiles.map(toPosixPath);
  const stale: Array<{ id: string; reasons: string[] }> = [];
  for (const [id, entry] of Object.entries(lock.fixtures)) {
    const reasons = normalized.filter(
      (f) =>
        f in entry.inputs ||
        `composed:${f}` in entry.inputs ||
        `composed-scope:${f}` in entry.inputs ||
        (entry.canary !== null && f === REVIEWER_AGENT),
    );
    if (reasons.length > 0) stale.push({ id, reasons: [...new Set(reasons)] });
  }
  return { stale };
}

export function redeclare(repoRoot: string, evalsRoot: string, id: string): FixtureLockEntry {
  const lock = readLock(evalsRoot);
  const old = lock.fixtures[id];
  if (!old) throw new FixtureError(`fixture "${id}" is not in the lock; record it first`);
  const fx = discoverFixtures(evalsRoot).find((f) => f.id === id);
  if (!fx) throw new FixtureError(`no fixture "${id}" under ${evalsRoot}`);
  const now = buildEntry(repoRoot, fx);
  const changed = Object.keys(promptInputs(now.inputs)).filter((k) => old.inputs[k] !== now.inputs[k]);
  if (changed.length > 0) {
    throw new FixtureError(
      `fixture ${id}: inputs changed (${changed.join(', ')}); re-record with: bun run eval:record --only ${id}`,
    );
  }
  lock.fixtures[id] = {
    ...old,
    rows: now.rows,
    assertionsHash: now.assertionsHash,
    inputs: now.inputs,
    inputHash: now.inputHash,
  };
  fs.writeFileSync(lockPath(evalsRoot), serializeLock(lock), 'utf-8');
  return lock.fixtures[id];
}
