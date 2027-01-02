import * as fs from 'fs';
import * as path from 'path';
import { renderIndexRowLine } from './check-common.ts';
import { readJsonFile } from './fs.ts';
import { writeGovernanceActive, type DocsGovernanceConfig } from './merge-gate/review-artifact.ts';
import { archivePlanInContent, isAdrPath, normalizeStatusInContent } from './doc-status-vocabulary.ts';
import type { TargetOwnership } from './carry-target-ownership.ts';
import { resolveDocContract, type ArchiveRule } from './doc-contract.ts';
import { ROOT_DOC_INDEX_PATH, rootIndexRowFor } from './doc-index-generate.ts';
import {
  parseManifestFile,
  refusedManifestEntries,
  sourceEntryIndex,
  validateEntries,
  type Manifest,
  type ManifestEntry,
  type SkippedEntry,
  type ValidEntry,
} from './carry-manifest.ts';
import { checkCarryPathAccess, isWithinRoot } from './carry-staged-artifacts.path-guard.ts';
import { normalizeCarryTargetPath, safePackageRoot } from './carry-target-allowlist.ts';
import { executeCarryPlan, type PlannedCarryEntry } from './carry-writer.ts';
import {
  activeConstraintsBullets,
  appendConstraintBulletIfAbsent,
  appendPipeTableRowIfAbsent,
  citationSuffix,
  rewriteInvestigatorFrontmatter,
} from './carry-markdown.ts';

export {
  activeConstraintsBullets,
  appendConstraintBulletIfAbsent,
  appendPipeTableRowIfAbsent,
  citationSuffix,
  isWithinRoot,
  rewriteInvestigatorFrontmatter,
  validateEntries,
  type Manifest,
  type ManifestEntry,
  type SkippedEntry,
  type ValidEntry,
};

// Mechanizes the mechanical two-thirds of `implementer.md` § Carry Staged Artifacts: the
// manifest shape guard, `target_kind` dispatch, the 9-row frontmatter rewrite mapping
// (investigator `new_file` entries), and `append_row` dedup for both discriminator shapes. That
// prose is the specification — this module implements it and invents no behavior beyond it.
// Search-before-write (the one live-repo judgment the prose keeps) is deliberately NOT here:
// `implementer.md` states it as the agent's own responsibility around this script's invocation.

/** An existing `new_file` target this run did not overwrite; `reason` says why. */
export type PreservedEntry = { index: number; target_path: string; reason: string };

export type CarryOutcome = {
  carriedPaths: string[];
  skippedEntries: SkippedEntry[];
  /** `new_file` targets left as they are on disk: a normal re-run result, never a skip. */
  preservedEntries: PreservedEntry[];
  /** Correct outcomes worth one line, which need no action. */
  notes: string[];
};

export type CopyMode = 'verbatim' | 'rewrite';

export type CarryManifestOptions = {
  today?: string;
  stagingRoot?: string;
  docsGovernanceActive?: boolean;
  packageRoot?: string;
  ownershipOf?: (targetPath: string) => TargetOwnership;
  /** Names the ref `ownershipOf` compares against, for the `unknown` preservation reason. */
  baseRef?: string;
  /** The pull request leaves the issue open, so its plan is not closed. */
  issueStaysOpen?: boolean;
  /** The repo keeps its own root index: see `resolveOwnRootIndex`. */
  ownRootIndex?: boolean;
};

export type CarryPlanContext = {
  repoRoot: string;
  stagingRoot: string;
  today: string;
  archiveRule: ArchiveRule;
  packageRoot?: string;
  ownershipOf: (targetPath: string) => TargetOwnership;
  baseRef?: string;
  issueStaysOpen?: boolean;
  ownRootIndex?: boolean;
};

export type CarryEntryDecision =
  | { kind: 'write'; targetAbs: string; content: string }
  | { kind: 'skip'; reason: string }
  | { kind: 'preserve'; target_path: string; reason: string }
  | { kind: 'noop' };

/**
 * Manifest shape guard (`implementer.md` § Carry Staged Artifacts, `blackhole-state.md` § Staging).
 * Declared directly here so living-doc citations to `carry-staged-artifacts.ts` `loadManifest` resolve.
 */
export const loadManifest = (manifestPath: string, report?: (message: string) => void): Manifest | null =>
  parseManifestFile(manifestPath, report);

/**
 * `new_file` copy-mode decision. The rewrite cases are investigator `analyze`/`investigate`/
 * `research` notes (ADR-033 added `research`) — every other producer/route already rendered the
 * target doc-governance schema at staging time and is copied verbatim.
 */
export const decideCopyMode = (entry: { produced_by: string; sub_mode: string | null }): CopyMode =>
  entry.produced_by === 'investigator' &&
  (entry.sub_mode === 'analyze' || entry.sub_mode === 'investigate' || entry.sub_mode === 'research')
    ? 'rewrite'
    : 'verbatim';

// Verbatim `new_file` status handling (doc-governance.md § Status Vocabulary and Transitions): a
// `plan` entry is closed in the PR that closes its issue (archived in place); any other doc has an
// aliased status collapsed. ADR files keep their own status enum.
const closeVerbatimStatus = (raw: string, entry: { route: string; target_path: string }, issueStaysOpen = false): string => {
  if (isAdrPath(normalizeCarryTargetPath(entry.target_path))) return raw;
  return entry.route === 'plan' && !issueStaysOpen ? archivePlanInContent(raw) : normalizeStatusInContent(raw);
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
 * True when the campaign config says the repo keeps its own `documentation/INDEX.md`
 * (`config-template.md` § `docs_governance.root_index`): the carry then neither reads nor writes it.
 * An unknown value throws, since reading a typo as the default would let the carry rewrite the file.
 */
export const resolveOwnRootIndex = (configPath: string): boolean => {
  if (!fs.existsSync(configPath)) return false;
  const config = readJsonFile(configPath, configPath) as { docs_governance?: { root_index?: unknown } };
  const value = config.docs_governance?.root_index ?? 'generated';
  if (value !== 'generated' && value !== 'own') {
    throw new Error(`docs_governance.root_index must be "generated" or "own", got ${JSON.stringify(value)}`);
  }
  return value === 'own';
};

const preservationReason = (
  entry: ValidEntry,
  targetAbs: string,
  pendingContent: ReadonlyMap<string, string>,
  ctx: Pick<CarryPlanContext, 'ownershipOf' | 'baseRef'>,
): string | null => {
  // A doc this PR added or changed may have gained sections the staged copy lacks, so only an
  // inherited one is overwritten. The review artifact is exempt; a target planned earlier in this
  // run still chains.
  if (entry.route === 'review' || !fs.existsSync(targetAbs) || pendingContent.has(targetAbs)) return null;
  const ownership = ctx.ownershipOf(entry.target_path);
  if (ownership === 'inherited') return null;
  return ownership === 'pr-owned' ? 'changed by this PR' : `ownership unknown against ${ctx.baseRef ?? 'the base ref'}`;
};

const planNewFileEntry = (
  entry: ValidEntry,
  stagedAbs: string,
  targetAbs: string,
  ctx: CarryPlanContext,
  pendingContent: ReadonlyMap<string, string>,
): CarryEntryDecision => {
  const preserve = preservationReason(entry, targetAbs, pendingContent, ctx);
  if (preserve !== null) return { kind: 'preserve', target_path: entry.target_path, reason: preserve };

  const raw = fs.readFileSync(stagedAbs, 'utf-8');
  const content =
    decideCopyMode(entry) === 'rewrite' ? rewriteInvestigatorFrontmatter(raw, entry, ctx.today) : closeVerbatimStatus(raw, entry, ctx.issueStaysOpen);
  // The root index is regenerated after the writes, so a frontmatter value it cannot render
  // (an embedded newline in `summary`, say) must refuse here, before anything is on disk.
  const normalizedTarget = normalizeCarryTargetPath(entry.target_path);
  if (!ctx.ownRootIndex && normalizedTarget.startsWith('documentation/')) {
    const row = rootIndexRowFor(normalizedTarget.slice('documentation/'.length), content, ctx.archiveRule);
    if (row) renderIndexRowLine(row);
  }
  return { kind: 'write', targetAbs, content };
};

const isArchitectureTarget = (normalizedTarget: string, packageRoot: string | undefined): boolean => {
  if (normalizedTarget === 'ARCHITECTURE.md') return true;
  const pkgRoot = safePackageRoot(packageRoot);
  return pkgRoot !== '' && normalizedTarget === `${pkgRoot}/ARCHITECTURE.md`;
};

const planAppendRowEntry = (
  entry: ValidEntry,
  stagedAbs: string,
  targetAbs: string,
  ctx: Pick<CarryPlanContext, 'today' | 'packageRoot'>,
  pendingContent: ReadonlyMap<string, string>,
): CarryEntryDecision => {
  const normalizedTarget = normalizeCarryTargetPath(entry.target_path);
  // Issue #832 (ADR-031 Phase 2, Task 7a): root documentation/INDEX.md row appends are retired.
  if (normalizedTarget === ROOT_DOC_INDEX_PATH) {
    return {
      kind: 'skip',
      reason: 'root documentation/INDEX.md row appends are retired — regenerated automatically (ADR-031 Phase 2, issue #832)',
    };
  }
  const fragment = fs.readFileSync(stagedAbs, 'utf-8').trim();
  const existing =
    pendingContent.get(targetAbs) ?? (fs.existsSync(targetAbs) ? fs.readFileSync(targetAbs, 'utf-8') : '');
  const result = isArchitectureTarget(normalizedTarget, ctx.packageRoot)
    ? appendConstraintBulletIfAbsent(existing, fragment)
    : appendPipeTableRowIfAbsent(existing, fragment, { today: ctx.today });
  return result.appended ? { kind: 'write', targetAbs, content: result.content } : { kind: 'noop' };
};

/**
 * Plans one validated manifest entry without writing to disk. Enforces path security gates,
 * throws on an absent `staged_path` (named fatal failure), checks PR ownership on existing
 * `new_file` targets, and computes the final chained content in memory.
 */
export const planCarryEntry = (
  index: number,
  entry: ValidEntry,
  ctx: CarryPlanContext,
  pendingContent: ReadonlyMap<string, string>,
): CarryEntryDecision => {
  const stagedAbs = path.join(ctx.stagingRoot, entry.staged_path);
  const targetAbs = path.join(ctx.repoRoot, entry.target_path);

  const pathRefusal = checkCarryPathAccess(stagedAbs, targetAbs, entry, ctx);
  if (pathRefusal !== null) return { kind: 'skip', reason: pathRefusal };

  if (!fs.existsSync(stagedAbs)) {
    throw new Error(
      `carryManifest: entries[${index}].staged_path "${entry.staged_path}" not found under stagingRoot ${ctx.stagingRoot} (repoRoot ${ctx.repoRoot})`,
    );
  }

  return entry.target_kind === 'new_file'
    ? planNewFileEntry(entry, stagedAbs, targetAbs, ctx, pendingContent)
    : planAppendRowEntry(entry, stagedAbs, targetAbs, ctx, pendingContent);
};

/**
 * Runs the full carry: validate entries → plan every entry in memory (all-or-nothing on throws:
 * absent `staged_path`, `IndexFragmentShapeError`, `UnclassifiableAdrFragmentError`) → write each
 * target once and regenerate `documentation/INDEX.md` when triggered.
 */
export const carryManifest = (
  manifest: Manifest,
  repoRoot: string,
  opts: CarryManifestOptions = {},
): CarryOutcome => {
  // The CLI always passes the resolved flag; direct library callers default to active.
  if (opts.docsGovernanceActive === false) return { carriedPaths: [], skippedEntries: [], preservedEntries: [], notes: [] };

  const ctx: CarryPlanContext = {
    repoRoot,
    stagingRoot: opts.stagingRoot ?? repoRoot,
    today: opts.today ?? new Date().toISOString().slice(0, 10),
    archiveRule: resolveDocContract(repoRoot).contract.archive,
    packageRoot: opts.packageRoot,
    ownershipOf: opts.ownershipOf ?? ((): TargetOwnership => 'unknown'),
    baseRef: opts.baseRef,
    issueStaysOpen: opts.issueStaysOpen,
    ownRootIndex: opts.ownRootIndex,
  };

  const entries = manifest.entries ?? [];
  const { valid, skipped: validatedSkipped } = validateEntries(entries);
  const skipped: SkippedEntry[] = [
    ...refusedManifestEntries(manifest),
    ...validatedSkipped.map((s) => ({ ...s, index: sourceEntryIndex(manifest, s.index) })),
  ];
  const preservedEntries: PreservedEntry[] = [];
  const planned: PlannedCarryEntry[] = [];
  const pendingContent = new Map<string, string>();

  for (const entry of valid) {
    const index = sourceEntryIndex(manifest, entries.indexOf(entry));
    const decision = planCarryEntry(index, entry, ctx, pendingContent);
    if (decision.kind === 'skip') {
      skipped.push({ index, reason: decision.reason });
    } else if (decision.kind === 'preserve') {
      preservedEntries.push({ index, target_path: decision.target_path, reason: decision.reason });
    } else if (decision.kind === 'write') {
      planned.push({ index, target_path: entry.target_path, target_kind: entry.target_kind, targetAbs: decision.targetAbs });
      pendingContent.set(decision.targetAbs, decision.content);
    }
  }

  const { carriedPaths, skippedEntries: writeSkipped, notes } = executeCarryPlan(planned, pendingContent, ctx);
  skipped.push(...writeSkipped);
  skipped.sort((a, b) => a.index - b.index);

  return { carriedPaths, skippedEntries: skipped, preservedEntries, notes };
};
