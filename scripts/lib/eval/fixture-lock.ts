import * as fs from 'fs';
import * as path from 'path';
import { isDeepStrictEqual } from 'node:util';
import { expandIncludes, parseFrontmatterFields, parseMdFrontmatter } from '../build/content.ts';
import { expandVcodeTableKey, readComposedAgentDoc } from '../check-common.ts';
import { readJsonFile } from '../fs.ts';
import { markdownHeadings, sectionEnd } from '../markdown-headings.ts';
import { VCODES_PATH } from './enforcement-inventory.ts';
import {
  assertionsHashOf,
  fileSha256,
  loadReviewerMeta,
  loadWorkerSpec,
  sha256Text,
  workerSpecHash,
} from './fixture-spec.ts';
import {
  type FixtureKind,
  type FixtureLock,
  type FixtureLockEntry,
  type FixtureManifest,
  FixtureError,
  SYNTHETIC_SEED_PROVENANCE,
  toPosixPath,
} from './types.ts';

export const LOCK_FILE = 'fixtures.lock.json';
export const DEFAULT_EVALS_REL = 'fixtures/evals';
const REVIEWER_AGENT = 'src/agents/reviewer.md';
const INLINED_AUDITS_DIR = 'src/references/audits';
const ONDEMAND_AUDITS_DIR = 'src/references/audit-modules';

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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function composeAgentDoc(repoRoot: string, rel: string): string {
  if (path.resolve(repoRoot) === REPO_ROOT) {
    return readComposedAgentDoc(rel);
  }
  const abs = path.join(repoRoot, rel);
  if (!fs.existsSync(abs)) {
    throw new FixtureError(`agent doc "${rel}" does not exist under ${repoRoot}`);
  }
  return expandIncludes(fs.readFileSync(abs, 'utf-8'), abs);
}

function readVcodeRowLines(repoRoot: string): Map<string, string> {
  const abs = path.join(repoRoot, VCODES_PATH);
  if (!fs.existsSync(abs)) {
    throw new FixtureError(`V-code table "${VCODES_PATH}" is missing`);
  }
  const map = new Map<string, string>();
  for (const line of fs.readFileSync(abs, 'utf-8').split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 6) continue;
    const code = cells[1];
    if (code.startsWith('V-')) map.set(code, line.trim());
  }
  return map;
}

interface AuditModuleMeta {
  relPath: string;
  vcodes: string[];
  section?: string;
}

function scanAuditModules(repoRoot: string): AuditModuleMeta[] {
  const modules: AuditModuleMeta[] = [];
  for (const dirRel of [INLINED_AUDITS_DIR, ONDEMAND_AUDITS_DIR]) {
    const absDir = path.join(repoRoot, dirRel);
    if (!fs.existsSync(absDir)) continue;
    for (const file of fs.readdirSync(absDir).filter((f) => f.endsWith('.md')).sort()) {
      const relPath = `${dirRel}/${file}`;
      const content = fs.readFileSync(path.join(absDir, file), 'utf-8');
      const fields = parseFrontmatterFields(parseMdFrontmatter(content).frontmatter);
      const rawVcodes = fields.vcodes ?? '';
      const vcodes = rawVcodes
        .replace(/^\[/, '')
        .replace(/\]$/, '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      modules.push({ relPath, vcodes, section: fields.section });
    }
  }
  return modules;
}

function owningModulesForRow(rowId: string, modules: AuditModuleMeta[]): AuditModuleMeta[] {
  const expanded = new Set(expandVcodeTableKey(rowId));
  expanded.add(rowId);
  return modules.filter((m) => m.vcodes.some((c) => expanded.has(c)));
}

/**
 * Extracts only the `###` sections from composed `reviewer.md` that correspond to the fixture's
 * declared V-codes or owning audit modules. Editing an unrelated audit module or unrelated
 * `###` section leaves this scoped hash unchanged, while editing the rule's own section or
 * stub invalidates this fixture.
 */
function extractScopedComposedSections(
  composedReviewer: string,
  rowIds: string[],
  owningModules: AuditModuleMeta[],
): string {
  const lines = composedReviewer.split('\n');
  const headings = markdownHeadings(lines);
  const tokens = new Set<string>();
  for (const id of rowIds) {
    tokens.add(id);
    for (const code of expandVcodeTableKey(id)) tokens.add(code);
  }
  const sectionTitles = new Set(owningModules.map((m) => m.section).filter((s): s is string => Boolean(s)));

  const matched: string[] = [];
  for (const h of headings) {
    if (h.level !== 3) continue;
    const end = sectionEnd(headings, h, lines.length);
    const body = lines.slice(h.line, end).join('\n');
    const cleanHeading = h.text.replace(/`/g, '').trim();
    const hitsTitle = [...sectionTitles].some((t) => cleanHeading === t || cleanHeading.startsWith(t));
    const hitsCode = [...tokens].some((code) => body.includes(code));
    if (hitsTitle || hitsCode) {
      matched.push(body);
    }
  }
  return matched.join('\n---\n');
}

function resolveGlob(repoRoot: string, glob: string): string[] {
  if (!glob.includes('*')) {
    return fs.existsSync(path.join(repoRoot, glob)) ? [glob] : [];
  }
  const slash = glob.lastIndexOf('/');
  const dir = glob.slice(0, slash);
  const base = glob.slice(slash + 1);
  const re = new RegExp(
    `^${base
      .split('*')
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('[^/]*')}$`,
  );
  const abs = path.join(repoRoot, dir);
  if (!fs.existsSync(abs)) return [];
  return fs
    .readdirSync(abs)
    .filter((n) => re.test(n) && fs.statSync(path.join(abs, n)).isFile())
    .sort()
    .map((n) => `${dir}/${n}`);
}

export function buildEntry(repoRoot: string, fx: DiscoveredFixture): FixtureLockEntry {
  const rel = (p: string) => toPosixPath(path.relative(repoRoot, p));
  const inputs: Record<string, string> = {};
  const vcodeLines = readVcodeRowLines(repoRoot);
  const auditModules = scanAuditModules(repoRoot);

  let rows: string[] = [];
  let canary: string | null = null;
  let assertionsHash: string | null = null;
  let recorded: FixtureLockEntry['recorded'] = null;

  const hashVcodeRow = (rowId: string) => {
    const line = vcodeLines.get(rowId);
    if (!line) {
      throw new FixtureError(`fixture ${fx.id}: declared row "${rowId}" is not in ${VCODES_PATH}`);
    }
    inputs[`vcode:${rowId}`] = sha256Text(line);
  };

  if (fx.kind === 'worker') {
    const spec = loadWorkerSpec(fx.dir, { repoRoot });
    rows = [...spec.rows];
    canary = spec.canary ?? null;
    assertionsHash = assertionsHashOf(spec);

    const agentRel = `src/agents/${spec.agent}.md`;
    const composed = composeAgentDoc(repoRoot, agentRel);
    inputs[`composed:${agentRel}`] = sha256Text(composed);

    for (const r of rows) hashVcodeRow(r);
    for (const modRel of spec.audit_modules ?? []) {
      const abs = path.join(repoRoot, modRel);
      if (!fs.existsSync(abs)) throw new FixtureError(`fixture ${fx.id}: audit_module "${modRel}" not found`);
      inputs[toPosixPath(modRel)] = fileSha256(abs);
    }
    for (const seed of spec.seeds) {
      const abs = path.join(repoRoot, seed);
      if (!fs.existsSync(abs)) throw new FixtureError(`fixture ${fx.id}: seed "${seed}" not found`);
      inputs[toPosixPath(seed)] = fileSha256(abs);
    }
    inputs[`${rel(fx.dir)}/fixture.json`] = workerSpecHash(spec);

    const manifestPath = path.join(fx.dir, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const m = readJsonFile(manifestPath, manifestPath) as FixtureManifest;
      recorded = {
        claudeVersion: m.claudeVersion ?? null,
        modelId: m.modelsUsed?.[0] ?? m.requestedModel ?? null,
        recordedOn: m.recordedOn ?? null,
      };
    }
  } else {
    const meta = loadReviewerMeta(fx.dir);
    rows = [...meta.expected_vcodes];
    canary = meta.canary ?? null;

    const composedReviewer = composeAgentDoc(repoRoot, REVIEWER_AGENT);
    const owning: AuditModuleMeta[] = [];
    for (const r of rows) {
      hashVcodeRow(r);
      owning.push(...owningModulesForRow(r, auditModules));
    }
    for (const modRel of meta.audit_modules ?? []) {
      const abs = path.join(repoRoot, modRel);
      if (!fs.existsSync(abs)) throw new FixtureError(`fixture ${fx.id}: audit_module "${modRel}" not found`);
      inputs[toPosixPath(modRel)] = fileSha256(abs);
    }
    for (const m of owning) {
      inputs[m.relPath] = fileSha256(path.join(repoRoot, m.relPath));
    }

    if (canary || meta.kind === 'clean') {
      // Canaries and clean fixtures hash the full composed reviewer prompt
      inputs[`composed:${REVIEWER_AGENT}`] = sha256Text(composedReviewer);
    } else {
      // Non-canary incident fixtures hash only the composed sections relevant to their declared rules
      const scoped = extractScopedComposedSections(composedReviewer, rows, owning);
      inputs[`composed-scope:${REVIEWER_AGENT}`] = sha256Text(scoped);
    }

    for (const f of ['diff.patch', 'context.md']) {
      const abs = path.join(fx.dir, f);
      if (fs.existsSync(abs)) inputs[`${rel(fx.dir)}/${f}`] = fileSha256(abs);
    }
    inputs[`${rel(fx.dir)}/meta.json`] = sha256Text(
      JSON.stringify({ kind: meta.kind, expected_vcodes: rows, audit_modules: meta.audit_modules ?? [] }),
    );
  }

  if (canary) {
    inputs[`composed:${REVIEWER_AGENT}`] = sha256Text(composeAgentDoc(repoRoot, REVIEWER_AGENT));
    for (const g of ALWAYS_ON_GLOBS) {
      for (const f of resolveGlob(repoRoot, g)) {
        inputs[f] = fileSha256(path.join(repoRoot, f));
      }
    }
  }

  const sortedInputs = Object.fromEntries(Object.keys(inputs).sort().map((k) => [k, inputs[k]]));
  const inputHash = sha256Text(
    Object.entries(sortedInputs)
      .map(([k, v]) => `${k} ${v}`)
      .join('\n'),
  );

  return {
    kind: fx.kind,
    canary,
    dir: rel(fx.dir),
    rows,
    assertionsHash,
    recorded,
    inputHash,
    inputs: sortedInputs,
  };
}

/** The lock inputs a recording's session was prompted with. A `vcode:` row is a declaration, not prompt text. */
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
  for (const fx of all) {
    if (options.only && fx.id !== options.only && options.previous?.fixtures?.[fx.id]) {
      fixtures[fx.id] = options.previous.fixtures[fx.id];
    } else if (!options.only || fx.id === options.only) {
      fixtures[fx.id] = buildEntry(repoRoot, fx);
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
  for (const fx of all) {
    const old = lock.fixtures?.[fx.id];
    const now = buildEntry(repoRoot, fx);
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
