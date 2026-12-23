import * as fs from 'fs';
import * as path from 'path';
import { appendAdrIndexRowIfAbsent, appendIndexRowIfAbsent, assertIndexFragmentShape, isAdrIndexHeader, parseIndexTableRows, renderIndexRowLine, type RootIndexRow } from './check-common.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { readJsonFile } from './fs.ts';
import { fencedLineMask, markdownHeadings, openFenceAtEnd, sectionEnd, type MarkdownHeading } from './markdown-headings.ts';
import { writeGovernanceActive, type DocsGovernanceConfig } from './merge-gate/review-artifact.ts';
import { archivePlanInContent, isAdrPath, normalizeStatusInContent } from './doc-status-vocabulary.ts';
import { isCarryTargetAllowed } from './carry-target-allowlist.ts';
import type { TargetOwnership } from './carry-target-ownership.ts';
import { resolveDocContract } from './doc-contract.ts';
import { ROOT_DOC_INDEX_PATH, isRegenerableRootIndex, renderRootIndexFile, rootIndexRowFor } from './doc-index-generate.ts';

// Mechanizes the mechanical two-thirds of `implementer.md` § Carry Staged Artifacts: the
// manifest shape guard, `target_kind` dispatch, the 9-row frontmatter rewrite mapping
// (investigator `new_file` entries), and `append_row` dedup for both discriminator shapes. That
// prose is the specification — this module implements it and invents no behavior beyond it.
// Search-before-write (the one live-repo judgment the prose keeps) is deliberately NOT here:
// `implementer.md` states it as the agent's own responsibility around this script's invocation.

export type ManifestEntry = {
  route: string;
  sub_mode: string | null;
  produced_by: string;
  declared_at: string;
  staged_path: string;
  target_path: string;
  target_kind: string;
  // Issue #832 (ADR-031 Phase 2, Task 7c): optional — authored directly on a `new_file` entry
  // (investigator notes, durable plans) in place of the retired paired `append_row` root-INDEX
  // entry. `rewriteInvestigatorFrontmatter` writes it onto the promoted note when present.
  summary?: string;
  [key: string]: unknown;
};

export type Manifest = {
  issue: number;
  updated_at: string;
  entries: ManifestEntry[];
};

export type ValidEntry = ManifestEntry & { target_kind: 'new_file' | 'append_row' };

export type SkippedEntry = { index: number; reason: string };

/** An existing `new_file` target this run did not overwrite; `reason` says why. */
export type PreservedEntry = { index: number; target_path: string; reason: string };

export type CarryOutcome = {
  carriedPaths: string[];
  skippedEntries: SkippedEntry[];
  /** `new_file` targets left as they are on disk: a normal re-run result, never a skip. */
  preservedEntries: PreservedEntry[];
};

const REQUIRED_FIELDS = [
  'route',
  'sub_mode',
  'produced_by',
  'declared_at',
  'staged_path',
  'target_path',
  'target_kind',
] as const;

/**
 * Manifest shape guard (`implementer.md` § Carry Staged Artifacts, Defensive shape guard). An
 * absent manifest is a distinct, non-error no-op ("nothing was staged for this issue") —
 * `readJsonFile` covers the zero-byte/unparseable case once existence is confirmed, closing the
 * `jq empty` pitfall documented at `blackhole-state.md` § Write protocol (never conflate the two
 * — a failed staging write must not be silently read as "nothing staged").
 */
export const loadManifest = (manifestPath: string): Manifest | null => {
  if (!fs.existsSync(manifestPath)) return null;
  let parsed: unknown;
  try {
    parsed = readJsonFile(manifestPath, manifestPath);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} — staging write failed; do not skip the carry (zero-byte or unparseable manifest)`);
  }
  const shape = Array.isArray(parsed) ? 'a bare array' : parsed === null ? 'null' : typeof parsed;
  if (shape !== 'object' || !Array.isArray((parsed as { entries?: unknown }).entries)) {
    throw new Error(
      `${manifestPath}: a staging manifest is an object {issue, updated_at, entries: [...]} ` +
        `(blackhole-state.md § Staging), got ${shape === 'object' ? 'an object with no entries array' : shape}`,
    );
  }
  return parsed as Manifest;
};

/**
 * Per-entry field validation. A malformed entry (missing required field, or an out-of-enum
 * `target_kind`) is skipped with a reason and never fatal to the rest of the manifest.
 */
export const validateEntries = (
  entries: unknown[],
): { valid: ValidEntry[]; skipped: SkippedEntry[] } => {
  const valid: ValidEntry[] = [];
  const skipped: SkippedEntry[] = [];

  entries.forEach((raw, index) => {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const missing = REQUIRED_FIELDS.filter((field) => {
      if (field === 'sub_mode') return !(field in entry); // sub_mode may be null but must be present
      const value = entry[field];
      return value === undefined || value === null || value === '';
    });
    if (missing.length > 0) {
      skipped.push({ index, reason: `missing required field(s): ${missing.join(', ')}` });
      return;
    }
    if (entry.target_kind !== 'new_file' && entry.target_kind !== 'append_row') {
      skipped.push({
        index,
        reason: `target_kind must be "new_file" or "append_row", got ${JSON.stringify(entry.target_kind)}`,
      });
      return;
    }
    valid.push(entry as ValidEntry);
  });

  return { valid, skipped };
};

export type CopyMode = 'verbatim' | 'rewrite';

/**
 * `new_file` copy-mode decision. The rewrite cases are investigator `analyze`/`investigate`/
 * `research` notes (ADR-033 added `research`) — every other producer/route (`planner`+plan,
 * `planner`+design, `implementer`+review, and any future route that follows the same shape)
 * already rendered the target doc-governance schema at staging time and is copied verbatim
 * (`implementer.md` § Carry Staged Artifacts).
 */
export const decideCopyMode = (entry: { produced_by: string; sub_mode: string | null }): CopyMode =>
  entry.produced_by === 'investigator' &&
  (entry.sub_mode === 'analyze' || entry.sub_mode === 'investigate' || entry.sub_mode === 'research')
    ? 'rewrite'
    : 'verbatim';

// Verbatim `new_file` status handling (doc-governance.md § Status Vocabulary and Transitions): a
// `plan` entry is closed in its own issue's PR (archived in place); any other doc has an aliased
// status collapsed. ADR files keep their own status enum.
const closeVerbatimStatus = (raw: string, entry: { route: string; target_path: string }): string => {
  if (isAdrPath(entry.target_path)) return raw;
  return entry.route === 'plan' ? archivePlanInContent(raw) : normalizeStatusInContent(raw);
};

const SUB_MODE_TO_TYPE: Record<string, string> = { analyze: 'analysis', investigate: 'analysis', research: 'research' };
const PASSTHROUGH_FRONTMATTER_KEYS = ['issue', 'confidence', 'computed_at_revision'] as const;

/**
 * The frontmatter rewrite mapping (`implementer.md` § Carry Staged Artifacts) — the investigator
 * working-note schema (`investigator.md` § Note schema) rewritten into the `doc-governance.md`
 * lifecycle schema. `related`/`supersedes` are omitted unless a caller supplies `supersedes` (a
 * search-before-write result — the one step this function does not itself decide). Issue #832
 * (ADR-031 Phase 2, Task 7c): `summary` is written as a JSON-quoted scalar (same convention as
 * `review_trigger`) when the caller's entry carries one — the field the generator
 * (`doc-index-generate.ts`'s `buildDocIndexRows`) reads to reproduce this note's root INDEX.md
 * row automatically, in place of the retired paired `append_row` staging entry.
 */
export const rewriteInvestigatorFrontmatter = (
  stagedContent: string,
  entry: { sub_mode: string | null; declared_at: string; summary?: string },
  today: string,
  supersedes?: string,
): string => {
  const { frontmatter, body } = parseMdFrontmatter(stagedContent);
  const fields = parseFrontmatterFields(frontmatter);
  const type = SUB_MODE_TO_TYPE[entry.sub_mode ?? ''] ?? 'analysis';
  const created = entry.declared_at.slice(0, 10);

  const lines = [
    `type: ${type}`,
    ...(entry.summary !== undefined ? [`summary: ${JSON.stringify(entry.summary)}`] : []),
    'status: current',
    `created: ${created}`,
    `last_updated: ${today}`,
    'review_trigger: "on file change"',
  ];
  for (const key of PASSTHROUGH_FRONTMATTER_KEYS) {
    if (fields[key] !== undefined) lines.push(`${key}: ${fields[key]}`);
  }
  if (supersedes) lines.push(`supersedes: ${supersedes}`);

  return `---\n${lines.join('\n')}\n---\n${body}`;
};

// --- append_row dedup, bullet-list discriminator (`target_path === "ARCHITECTURE.md"`) ---
// Ported verbatim from the planner near-duplicate check (planner-tracks/04-design-track.md §4.8 Trigger A / planner.md Step 4 Trigger
// B) — the mandatory trailing `(ADR-{NNN})` / `(analyze: issue #N)` citation suffix — reused
// rather than a second mechanism (V-INT-02, issue #557).

/** Trailing `(...)` citation of a constraint bullet, or null when it carries none. */
export const citationSuffix = (bulletLine: string): string | null => {
  const match = bulletLine.match(/\(([^()]+)\)\s*$/);
  return match ? `(${match[1]})` : null;
};

const ACTIVE_CONSTRAINTS_HEADING = '## Active Constraints';

/** The unfenced `## Active Constraints` h2 and the line its section ends on, or null when absent. */
const activeConstraintsSection = (lines: string[]): { heading: MarkdownHeading; end: number } | null => {
  const headings = markdownHeadings(lines);
  const heading = headings.find((h) => h.level === 2 && h.text === 'Active Constraints');
  return heading ? { heading, end: sectionEnd(headings, heading, lines.length) } : null;
};

/** `- ` bullet lines of ARCHITECTURE.md's `## Active Constraints` section, trimmed. */
export const activeConstraintsBullets = (architectureMd: string): string[] => {
  const lines = architectureMd.split('\n');
  const section = activeConstraintsSection(lines);
  if (!section) return [];
  const fenced = fencedLineMask(lines);
  const bullets: string[] = [];
  for (let i = section.heading.line + 1; i < section.end; i++) {
    const trimmed = lines[i].trim();
    if (!fenced[i] && trimmed.startsWith('- ')) bullets.push(trimmed);
  }
  return bullets;
};

export const appendConstraintBulletIfAbsent = (
  architectureMd: string,
  stagedBullet: string,
): { content: string; appended: boolean } => {
  const suffix = citationSuffix(stagedBullet);
  const alreadyCarried = activeConstraintsBullets(architectureMd).some((bullet) => citationSuffix(bullet) === suffix);
  if (alreadyCarried) return { content: architectureMd, appended: false };

  const fileEol = architectureMd.includes('\r\n') ? '\r\n' : '\n';
  const lines = architectureMd.split('\n');
  const section = activeConstraintsSection(lines);
  if (!section) {
    // No section to insert into: append one at end of file, leaving every existing byte intact.
    // A fence left open at end of file would swallow the new section (and every later carry would
    // append another), so close it first.
    const openFence = openFenceAtEnd(lines);
    let prefix = architectureMd;
    if (openFence) prefix += `${prefix.endsWith('\n') ? '' : fileEol}${openFence}${fileEol}`;
    const separator = prefix === '' ? '' : prefix.endsWith('\n') ? fileEol : `${fileEol}${fileEol}`;
    return { content: `${prefix}${separator}${ACTIVE_CONSTRAINTS_HEADING}${fileEol}${stagedBullet}${fileEol}`, appended: true };
  }
  // Insert right after the heading text, reusing the heading line's own line ending.
  const headingLine = section.heading.line;
  const headingRaw = lines[headingLine];
  const headingStart = lines.slice(0, headingLine).reduce((offset, line) => offset + line.length + 1, 0);
  const insertAt = headingStart + headingRaw.length - (headingRaw.endsWith('\r') ? 1 : 0);
  const eol = headingRaw.endsWith('\r') ? '\r\n' : headingLine < lines.length - 1 ? '\n' : fileEol;
  const content = `${architectureMd.slice(0, insertAt)}${eol}${stagedBullet}${architectureMd.slice(insertAt)}`;
  return { content, appended: true };
};

/**
 * `append_row` dedup, pipe-table discriminator (`documentation/decisions/INDEX.md`; root
 * `documentation/INDEX.md` append_row entries are skipped as retired before reaching here) — the
 * row's `path` column value. Delegates to `check-common.ts`'s
 * `appendIndexRowIfAbsent` (V-INT-02); an index whose header is ADR-schema goes to
 * `appendAdrIndexRowIfAbsent` instead, which renders by that header's columns and needs `today`.
 */
export const appendPipeTableRowIfAbsent = (
  existingContent: string,
  stagedFragment: string,
  opts: { today?: string } = {},
): { content: string; appended: boolean } => {
  if (isAdrIndexHeader(existingContent)) {
    return appendAdrIndexRowIfAbsent(existingContent, stagedFragment, {
      today: opts.today ?? new Date().toISOString().slice(0, 10),
    });
  }
  assertIndexFragmentShape(existingContent, stagedFragment);
  const [row] = parseIndexTableRows(stagedFragment);
  if (!row) throw new Error(`staged append_row fragment did not parse as a table row: ${stagedFragment}`);
  return appendIndexRowIfAbsent(existingContent, row as RootIndexRow);
};

/**
 * Realpath of the nearest existing ancestor of `p` — `p` itself when it already exists (resolved
 * through, if it is itself a symlink), otherwise the nearest parent that does. A `new_file`
 * target routinely does not exist yet, so a bare `fs.realpathSync` would throw, while any
 * intermediate directory on the way to it may be a symlink pointing out of the root — the walk-up
 * is what lets the containment comparison below run on resolved paths in both cases.
 */
const resolveExistingAncestor = (p: string): string => {
  let current = path.resolve(p);
  for (;;) {
    try {
      return fs.realpathSync(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
};

/** True when `candidate` resolves inside (or as) `root`, both sides resolved through
 * `resolveExistingAncestor` first — either side may traverse a symlink (an OS tmpdir routinely
 * is one), so a raw `path.resolve` + `startsWith` comparison decides containment on unresolved
 * strings and misses exactly the symlinked-ancestor case. */
export const isWithinRoot = (candidate: string, root: string): boolean => {
  const realCandidate = resolveExistingAncestor(candidate);
  const realRoot = resolveExistingAncestor(root);
  return realCandidate === realRoot || realCandidate.startsWith(realRoot + path.sep);
};

// Trees the campaign or CI executes; a carry never lands under one, whatever the allowlist says
// about the raw string (a `--package-root` of `hooks` admits `hooks/documentation/**`).
const PROTECTED_CARRY_PREFIXES = ['.git', '.github', 'package.json', 'hooks'] as const;

const isProtectedCarryPath = (relPath: string): boolean =>
  PROTECTED_CARRY_PREFIXES.some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));

/**
 * The target's real path relative to the real repo root (posix), or null when it cannot be
 * judged: a dangling symlink on the way, or an unreadable component. Resolves the deepest
 * existing ancestor and re-appends the not-yet-existing tail, so a symlinked directory or file is
 * judged by where it really lands, not by its lexical name.
 */
const realTargetRelative = (targetAbs: string, repoRoot: string): string | null => {
  let existing = targetAbs;
  const tail: string[] = [];
  for (;;) {
    let stat: fs.Stats | undefined;
    try {
      stat = fs.lstatSync(existing);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = path.dirname(existing);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === existing) return null;
      tail.unshift(path.basename(existing));
      existing = parent;
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        fs.realpathSync(existing);
      } catch {
        return null;
      }
    }
    break;
  }
  const realTarget = path.join(resolveExistingAncestor(existing), ...tail);
  return path.relative(resolveExistingAncestor(repoRoot), realTarget).split(path.sep).join('/');
};

/**
 * The refusal reason when a write to `targetAbs` would land outside the carry allowlist or inside
 * a protected tree once symlinks are resolved (or the path cannot be resolved), else null. The one
 * gate every carry write passes: the per-entry loop and the root index regeneration.
 */
const realPathRefusal = (
  targetAbs: string,
  displayPath: string,
  repoRoot: string,
  packageRoot: string | undefined,
): string | null => {
  const realRel = realTargetRelative(targetAbs, repoRoot);
  if (realRel === null) {
    return `target_path "${displayPath}" cannot be resolved (dangling symlink or unreadable component)`;
  }
  if (!isCarryTargetAllowed(realRel, packageRoot) || isProtectedCarryPath(realRel)) {
    return `target_path "${displayPath}" resolves through a symlink outside the carry allowlist (real path "${realRel}", protected or non-allowlisted)`;
  }
  return null;
};

// Shared write step for both the `new_file` and `append_row` branches below — identical
// mkdir/write/catch shape, differing only in the content variable written. Never throws: it
// resolves to `{ ok: false }` and the caller pushes onto `skipped`. See the `new_file` call site
// for why a write failure is entry-scoped rather than fatal.
const writeCarryTarget = (
  targetAbs: string,
  content: string,
): { ok: true } | { ok: false; message: string } => {
  try {
    fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
    fs.writeFileSync(targetAbs, content);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message };
  }
};

/**
 * Resolves the `docs_governance` kill switch from the campaign config (`config-template.md`
 * § `docs_governance.enabled` is the SSOT for the default). A missing config file is an absent
 * block, hence on; a malformed one throws via `readJsonFile`.
 */
export const resolveDocsGovernanceActive = (configPath: string): boolean => {
  if (!fs.existsSync(configPath)) return writeGovernanceActive(undefined);
  const config = readJsonFile(configPath, configPath) as { docs_governance?: DocsGovernanceConfig };
  return writeGovernanceActive(config.docs_governance);
};

/**
 * Runs the full carry: shape guard already applied by the caller (`loadManifest`) → validate →
 * dispatch per entry. Returns carried target paths (manifest order) and skipped-entry reasons
 * for the caller to log as `new_findings[]` — this function never writes to the ledger itself.
 *
 * Path containment (issue #752): a manifest entry's `staged_path`/`target_path` are free JSON
 * text written by an LLM producer whose context includes untrusted forge issue bodies, and
 * nothing upstream forces them through `concern-slug.ts`'s sanitizer. Each is therefore bounded
 * against its own root before any `fs` call touches it. A violation is entry-scoped adversarial
 * content — the same class as a malformed field, so it joins the `skipped` array and the rest of
 * the manifest still carries — deliberately not the fatal throw below, which signals a broken
 * invocation and so invalidates every entry's result at once.
 *
 * An existing `new_file` target that is not safe to overwrite is returned in `preservedEntries`,
 * in neither `carriedPaths` nor `skippedEntries`.
 *
 * Two-root resolution: `staged_path` and `target_path` never share a tree in an
 * implementer's actual working environment — `staged_path` lives under the gitignored,
 * main-clone-only `.blackhole/` (`blackhole-state.md` § Staging), while `target_path` must land
 * in the worktree checked out for the PR. `opts.stagingRoot` (default `repoRoot`, matching the
 * existing `opts.today` optional-parameter shape) resolves `staged_path` only — `target_path`
 * always resolves against `repoRoot`, since that is where the PR branch lives.
 *
 * All-or-nothing on a refusal: every entry's content is computed before any target is written,
 * so a throw (an absent staged_path, an `IndexFragmentShapeError`, an
 * `UnclassifiableAdrFragmentError`) leaves the PR worktree exactly as it was rather than holding
 * an ADR body without its index row. Entries that append to the same target chain in memory, each
 * applied on top of the previous one's result. A write failure in the second pass stays
 * entry-scoped, as below.
 */
export const carryManifest = (
  manifest: Manifest,
  repoRoot: string,
  opts: {
    today?: string;
    stagingRoot?: string;
    docsGovernanceActive?: boolean;
    packageRoot?: string;
    ownershipOf?: (targetPath: string) => TargetOwnership;
    /** Names the ref `ownershipOf` compares against, for the `unknown` preservation reason. */
    baseRef?: string;
  } = {},
): CarryOutcome => {
  // The CLI always passes the resolved flag; direct library callers default to active.
  if (opts.docsGovernanceActive === false) return { carriedPaths: [], skippedEntries: [], preservedEntries: [] };
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const stagingRoot = opts.stagingRoot ?? repoRoot;
  const archiveRule = resolveDocContract(repoRoot).contract.archive;
  const entries = manifest.entries ?? [];
  const { valid, skipped } = validateEntries(entries);
  const carriedPaths: string[] = [];
  const preservedEntries: PreservedEntry[] = [];
  const ownershipOf = opts.ownershipOf ?? ((): TargetOwnership => 'unknown');
  // Issue #832 (ADR-031 Phase 2, Task 7b): set when this run carried a `new_file` entry into the
  // root documentation/ tree (excluding decisions/**, governed by its own per-folder INDEX.md) —
  // the trigger to auto-regenerate documentation/INDEX.md once, after the loop, instead of the
  // retired per-entry `append_row` staging convention.
  let regenerateRootIndex = false;
  const planned: { index: number; entry: ValidEntry; targetAbs: string }[] = [];
  const pendingContent = new Map<string, string>();

  for (const entry of valid) {
    const index = entries.indexOf(entry);
    const stagedAbs = path.join(stagingRoot, entry.staged_path);
    const targetAbs = path.join(repoRoot, entry.target_path);

    if (!isWithinRoot(stagedAbs, stagingRoot)) {
      skipped.push({
        index,
        reason: `staged_path "${entry.staged_path}" resolves outside stagingRoot ${stagingRoot}`,
      });
      continue;
    }
    if (!isWithinRoot(targetAbs, repoRoot)) {
      skipped.push({
        index,
        reason: `target_path "${entry.target_path}" resolves outside repoRoot ${repoRoot}`,
      });
      continue;
    }

    // Allowlist (issue #784 AC1): containment alone leaves every in-repo path writable —
    // `package.json`, `.github/workflows/*.yml`, `.git/hooks/*` all pass `isWithinRoot` and reach
    // an unconditional write below. Entry-scoped, same as the containment checks above: joins
    // `skipped` and the rest of the manifest still carries.
    if (!isCarryTargetAllowed(entry.target_path, opts.packageRoot)) {
      skipped.push({
        index,
        reason: `target_path "${entry.target_path}" is outside the carry allowlist (documentation/** or root ARCHITECTURE.md, or the same under --package-root)`,
      });
      continue;
    }

    // Real-path gate: the checks above judge the raw string; a symlinked directory or file on the
    // way makes the write land elsewhere in the repo (`documentation` -> `.github`). The allowlist
    // and protected trees are re-judged on the resolved path, and a dangling link is refused.
    const realRefusal = realPathRefusal(targetAbs, entry.target_path, repoRoot, opts.packageRoot);
    if (realRefusal !== null) {
      skipped.push({ index, reason: realRefusal });
      continue;
    }

    // Named, non-bare failure (never a raw ENOENT — `readJsonFile`'s convention,
    // `scripts/lib/fs.ts:53-60`): a declared staged_path that does not resolve under
    // stagingRoot is always fatal, distinguishable from a validation-level skip.
    if (!fs.existsSync(stagedAbs)) {
      throw new Error(
        `carryManifest: entries[${index}].staged_path "${entry.staged_path}" not found under stagingRoot ${stagingRoot} (repoRoot ${repoRoot})`,
      );
    }

    if (entry.target_kind === 'new_file') {
      // A doc this PR added or changed may have gained sections the staged copy lacks, so only an
      // inherited one is overwritten. The review artifact is exempt: it is re-rendered from the
      // ledger and the committed file must equal that render. A target planned earlier in this run
      // still chains.
      if (entry.route !== 'review' && fs.existsSync(targetAbs) && !pendingContent.has(targetAbs)) {
        const ownership = ownershipOf(entry.target_path);
        if (ownership !== 'inherited') {
          const reason =
            ownership === 'pr-owned' ? 'changed by this PR' : `ownership unknown against ${opts.baseRef ?? 'the base ref'}`;
          preservedEntries.push({ index, target_path: entry.target_path, reason });
          continue;
        }
      }
      const raw = fs.readFileSync(stagedAbs, 'utf-8');
      const content = decideCopyMode(entry) === 'rewrite' ? rewriteInvestigatorFrontmatter(raw, entry, today) : closeVerbatimStatus(raw, entry);
      // The root index is regenerated after the writes, so a frontmatter value it cannot render
      // (an embedded newline in `summary`, say) must refuse here, before anything is on disk.
      if (entry.target_path.startsWith('documentation/')) {
        const row = rootIndexRowFor(entry.target_path.slice('documentation/'.length), content, archiveRule);
        if (row) renderIndexRowLine(row);
      }
      planned.push({ index, entry, targetAbs });
      pendingContent.set(targetAbs, content);
      continue;
    }

    // Issue #832 (ADR-031 Phase 2, Task 7a): root documentation/INDEX.md row appends are
    // retired — the row is reproduced automatically from the promoted doc's own frontmatter
    // (see `regenerateRootIndex` below) rather than hand-appended from a paired staged fragment.
    // `documentation/decisions/INDEX.md` and `ARCHITECTURE.md` append_row entries are unaffected.
    if (entry.target_path === ROOT_DOC_INDEX_PATH) {
      skipped.push({
        index,
        reason: 'root documentation/INDEX.md row appends are retired — regenerated automatically (ADR-031 Phase 2, issue #832)',
      });
      continue;
    }

    const fragment = fs.readFileSync(stagedAbs, 'utf-8').trim();
    const existing =
      pendingContent.get(targetAbs) ?? (fs.existsSync(targetAbs) ? fs.readFileSync(targetAbs, 'utf-8') : '');
    const result =
      entry.target_path === 'ARCHITECTURE.md'
        ? appendConstraintBulletIfAbsent(existing, fragment)
        : appendPipeTableRowIfAbsent(existing, fragment, { today });
    if (result.appended) {
      planned.push({ index, entry, targetAbs });
      pendingContent.set(targetAbs, result.content);
    }
  }

  // Write-step FS errors (issue #784 AC2/AC3) are entry-scoped, not invocation-scoped — a
  // worktree-shaped `.git` (ENOTDIR) or any other write failure skips this one entry instead of
  // throwing and denying the rest of the manifest. Distinct from the throws in the planning pass
  // above, which stay fatal and fire before anything is written.
  // Each target is written once, with its final content; a later entry on the same target shares
  // that one write's outcome.
  const writeOutcomes = new Map<string, ReturnType<typeof writeCarryTarget>>();
  for (const { index, entry, targetAbs } of planned) {
    let written = writeOutcomes.get(targetAbs);
    if (!written) {
      written = writeCarryTarget(targetAbs, pendingContent.get(targetAbs) ?? '');
      writeOutcomes.set(targetAbs, written);
    }
    if (!written.ok) {
      skipped.push({ index, reason: `write failed for target_path "${entry.target_path}": ${written.message}` });
      continue;
    }
    carriedPaths.push(entry.target_path);
    if (
      entry.target_kind === 'new_file' &&
      entry.target_path.startsWith('documentation/') &&
      !entry.target_path.startsWith('documentation/decisions/')
    ) {
      regenerateRootIndex = true;
    }
  }

  // Issue #832 (ADR-031 Phase 2, Task 7b): auto-regenerate documentation/INDEX.md once, after the
  // per-entry loop, instead of the retired per-route `append_row` staging convention. Preserves
  // whatever the file's own leading title block already says (never invents/duplicates the
  // heading text here) — only the generated table portion (`renderRootIndexFile`) is replaced.
  if (regenerateRootIndex) {
    const indexAbs = path.join(repoRoot, ROOT_DOC_INDEX_PATH);
    const existing = fs.existsSync(indexAbs) ? fs.readFileSync(indexAbs, 'utf-8') : null;
    const indexRefusal = realPathRefusal(indexAbs, ROOT_DOC_INDEX_PATH, repoRoot, opts.packageRoot);
    if (indexRefusal !== null) {
      skipped.push({ index: -1, reason: indexRefusal });
    } else if (!isRegenerableRootIndex(existing)) {
      skipped.push({
        index: -1,
        reason: `${ROOT_DOC_INDEX_PATH} is not a blackhole-generated index (foreign header, link-style path cells, prose, or a second table); regeneration skipped to keep the consumer index intact (V-INT-01 WARN)`,
      });
    } else {
      const written = writeCarryTarget(indexAbs, renderRootIndexFile(existing, path.join(repoRoot, 'documentation'), archiveRule));
      if (written.ok) {
        carriedPaths.push(ROOT_DOC_INDEX_PATH);
      } else {
        skipped.push({ index: -1, reason: `write failed for target_path "${ROOT_DOC_INDEX_PATH}": ${written.message}` });
      }
    }
  }

  return { carriedPaths, skippedEntries: skipped, preservedEntries };
};
