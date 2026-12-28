import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { root, read } from '../checks/check-utils.ts';
import { walkFilesAbs } from './fs.ts';
import { expandIncludes } from './build/content.ts';
import { AGENT_NAMES, BUILD_INPUT_ONLY_DIRS, PLATFORM_TARGETS } from './build/facts.ts';
import { splitUnescapedPipes, unescapeTableCell } from './markdown-index-table.ts';

// ADR-007 R6 / issue #375 — shared cross-domain check helpers extracted from domain
// *.check.ts modules so checks no longer act as an informal shared library (V-INT-02).
// Imports only check-utils (root), lib/fs (walkFilesAbs), and lib/build/facts.ts (PLATFORM_TARGETS) —
// never any *.check.ts module, to avoid import cycles.

// Shared filter: which of `required` are absent from `content`. Used by agents.check.ts's
// V-GATE-01 check and by config-gate, design-track, single-writer, and coverage-regression
// gate-marker checks — one definition, ADR-007 R6/V-INT-02 (no local reimplementation).
export const findMissingGateMarkers = (content: string, required: string[]): string[] =>
  required.filter((marker) => !content.includes(marker));

/** The 1-based line of `offset` in `text`. Only `\n` ends a line, so a CRLF ending counts once. */
export const lineNumberAt = (text: string, offset: number): number => {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
};

// ADR-034: an agent shell composes its body from `{{INCLUDE:<dir>/*}}` modules at build time, so
// a marker-presence scan that reads the shell alone sees only the shell and passes vacuously the
// moment a gate moves into a module. Returns what the compiled agent actually contains — the
// same expansion `processFile` performs — so every such scan keeps its pre-seam surface. A file
// with no marker is returned unchanged, so this is safe for any agent doc.
// ADR-039 (issue #882): `read(rel)` already expands any marker at a declared site, so the
// `expandIncludes` call below is a provable no-op for a declared site (its expanded output has
// no `{{INCLUDE:...}}` substring left to match) and an equally-inert no-op for a non-declared one
// (the site gate itself returns the input unchanged). Do not delete either call on the strength
// of this duplication alone — which of the two helpers should own composition is a separate,
// deliberately deferred question (a rejected ADR-039 alternative's territory).
export const readComposedAgentDoc = (rel: string): string =>
  expandIncludes(read(rel), path.join(root, rel));

// `planner.md` keeps one stub per track and the track bodies live in
// `PLANNER_TRACK_MODULE_DIR`, read on demand. A content scan of "what the planner instructs"
// reads the shell plus every track module (directory order = track order), each through
// `read()` so a fixture override of a single module still takes effect.
export const PLANNER_TRACK_MODULE_DIR = 'src/references/planner-tracks';

export const readPlannerTrackModules = (): string[] =>
  fs
    .readdirSync(path.join(root, PLANNER_TRACK_MODULE_DIR))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => read(`${PLANNER_TRACK_MODULE_DIR}/${f}`));

export const readPlannerWithTracks = (): string =>
  [readComposedAgentDoc('src/agents/planner.md'), ...readPlannerTrackModules()].join('\n');

// ADR-034: the repo-relative form (`src/<dir>`) of every declared build-input-only module
// directory, for a prose sweep whose declared scope is "agent instruction text". A sweep over
// `src/agents`/`src/references` alone stops covering a gate the moment it becomes a module;
// unlike `readComposedAgentDoc` above, this keeps each module's own file:line coordinates, which
// a violation-reporting sweep needs.
export const buildInputModuleDirs = (): string[] => BUILD_INPUT_ONLY_DIRS.map((dir) => `src/${dir}`);

// Platform-conditional-leak scan (V-GEMINI-01): compiled output for `activeTarget`
// must contain no unresolved {{#<platform>}} marker for any *other* platform — a leaked marker
// means applyPlatformConditionals failed to strip it. Iterates PLATFORM_TARGETS (build.ts's
// § facts SSOT, issue #327) instead of a hardcoded cursor/claude pair, so a leak from any of the
// platforms is caught — previously only 2 were checked, silently missing e.g. a leaked
// {{#skills}} block in Gemini output or a leaked {{#gemini}} block in Cursor output. Exported for
// direct unit coverage: call
// sites close over the repo-root filesystem and can't be exercised in isolation otherwise.
export const leakedPlatformConditionalMarkers = (
  content: string,
  activeTarget: (typeof PLATFORM_TARGETS)[number]
): string[] =>
  PLATFORM_TARGETS.filter((platform) => platform !== activeTarget).filter((platform) =>
    new RegExp(`\\{\\{#${platform}\\}\\}`).test(content)
  );

// Reference files allowed to mention `.cursor/agents/` in non-Cursor bundles because they
// document it as a cross-harness diff-trigger prefix rather than a Cursor spawn instruction.
export const CURSOR_AGENT_PATH_EXEMPT_FILES: ReadonlySet<string> = new Set([
  'companion-file-sync.md',
]);

// Retired pre-Blackhole `bc-*` agent/role identifiers (replaced by bare `AGENT_NAMES` since #64).
const RETIRED_BC_IDENTIFIER_RE = new RegExp(
  `\\bbc-(?:(?:${AGENT_NAMES.join('|')})\\b|<agent>|<role>|\\*)`,
  'g',
);

export type CompiledReferenceLeakOptions = {
  /** True for Cursor-compiled trees where `.cursor/agents/` spawn paths are valid. */
  allowCursorAgentPaths?: boolean;
  /** Basenames exempted from `.cursor/agents/` leak checks in non-Cursor trees. */
  exemptCursorPathFiles?: ReadonlySet<string>;
};

/**
 * Scan one compiled reference markdown file for cross-harness regressions:
 * 1. Leaked `.cursor/agents/` paths in non-Cursor bundles (unless basename is exempted).
 * 2. Retired `bc-<agent>` / `bc-<role>` / `bc-*` identifiers.
 * 3. Empty `##` sections left behind after platform-conditional stripping.
 */
export const findCompiledReferenceLeakViolations = (
  content: string,
  relFile: string,
  options: CompiledReferenceLeakOptions = {},
): string[] => {
  const {
    allowCursorAgentPaths = false,
    exemptCursorPathFiles = CURSOR_AGENT_PATH_EXEMPT_FILES,
  } = options;
  const normalizedRel = relFile.replace(/\\/g, '/');
  const basename = path.posix.basename(normalizedRel);
  const violations: string[] = [];

  if (!allowCursorAgentPaths && !exemptCursorPathFiles.has(basename) && content.includes('.cursor/agents/')) {
    violations.push(`${normalizedRel}: contains leaked Cursor agent path (.cursor/agents/)`);
  }

  const retiredMatches = [...new Set([...content.matchAll(RETIRED_BC_IDENTIFIER_RE)].map((m) => m[0]))];
  if (retiredMatches.length > 0) {
    violations.push(`${normalizedRel}: contains retired agent identifier (${retiredMatches.join(', ')})`);
  }

  const lines = content.split(/\r?\n/);
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    if (/^##\s+/.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length) {
        const nextTrimmed = lines[j].trim();
        if (nextTrimmed === '' || /^<!--[\s\S]*?-->$/.test(nextTrimmed)) {
          j++;
          continue;
        }
        break;
      }
      if (j === lines.length || /^#{1,2}\s+/.test(lines[j])) {
        violations.push(`${normalizedRel}: empty section "${lines[i].trim()}" (possible stripped platform conditional)`);
      }
    }
  }

  return violations;
};

/** Walk all `.md` files under `treeRootAbs` and collect compiled reference leak violations. */
export const scanCompiledReferenceTree = (
  treeRootAbs: string,
  repoRoot: string,
  options: CompiledReferenceLeakOptions = {},
): string[] => {
  if (!fs.existsSync(treeRootAbs)) return [];
  const violations: string[] = [];
  for (const abs of walkMdFilesAbs(treeRootAbs)) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
    violations.push(...findCompiledReferenceLeakViolations(fs.readFileSync(abs, 'utf-8'), rel, options));
  }
  return violations;
};

// checkGeminiBuild, checkGeminiDistributionBundle, checkClaudeDistributionBundle and checkBuild
// all need `bun run build` to have run before asserting file shape /
// diffing porcelain — memoize so a full `bun run verify` pass only builds once.
// ADR-007 T2: plain `bun run build` regenerates every git-tracked target; deprecated
// --gemini/--all flags are no-ops per DEPRECATED_BUILD_FLAGS in build.ts.
let fullBuildResult: { ok: boolean; output: string } | null = null;

export const runFullBuildOnce = (): { ok: boolean; output: string } => {
  if (!fullBuildResult) {
    const build = spawnSync('bun', ['run', 'build'], { cwd: root, encoding: 'utf-8' });
    fullBuildResult = { ok: build.status === 0, output: build.stderr || build.stdout || '' };
  }
  return fullBuildResult;
};

// Thin .md-filtering wrapper over scripts/lib/fs.ts's shared, directory-safe walker
// (ADR-007 R6 — one tree-walker, no local reimplementation, V-INT-02).
export const walkMdFilesAbs = (absDir: string): string[] =>
  walkFilesAbs(absDir).filter((f) => f.endsWith('.md'));

export const walkMdFiles = (dir: string): string[] =>
  walkMdFilesAbs(path.join(root, dir)).map((f) => path.relative(root, f));

// Resolves an ADR reference (e.g. "ADR-007") to its file under `decisionsDir` by prefix match on
// `${adrRef}-`. The trailing hyphen is load-bearing: without it "ADR-007" also matches
// "ADR-0071-...". Returns `null` on no match or a missing `decisionsDir` — never throws.
//
// `links.check.ts` resolves ADRs by a directory-listing Set rather than a per-number lookup, so it
// is not a consumer of this function.
export const findAdrFileByNumber = (decisionsDir: string, adrRef: string): string | null => {
  if (!fs.existsSync(decisionsDir)) return null;
  const found = fs.readdirSync(decisionsDir).find((f) => f.startsWith(`${adrRef}-`));
  return found ? path.join(decisionsDir, found) : null;
};

/** Escapes `value` for literal use inside a `RegExp` source. */
export const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const JS_TS_EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

const TEST_OR_DECLARATION = /\.(?:test\.[cm]?[jt]sx?|d\.[cm]?ts)$/;

/** By name only: a file with one of `extensions` that is neither a test nor a type declaration. */
export const isSourceFile = (file: string, extensions: readonly string[] = ['.ts']): boolean =>
  extensions.includes(path.extname(file)) && !TEST_OR_DECLARATION.test(file);

export const listFiles = (dir: string, ext = '.md'): string[] => {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full).filter((f) => f.endsWith(ext));
};

export interface VcodeTableRow {
  code: string;
  rule: string;
  severity: string;
  site: string;
  /** 1-indexed line number in `vcodesContent`. */
  line: number;
  /** Trimmed raw markdown table row line. */
  rawLine: string;
}

// `blackhole-vcodes.md`'s `| Code | Rule | Severity | Primary enforcement site |` table parser:
// single shared extraction for all checks, eval inventory/lock builders, and V-code parity (V-INT-02).
// Skips non-`|`-leading lines, splits on unescaped `|` and unescapes/trims each cell (matching
// parseIndexTableRows); the first data cell's `V-` prefix discriminates real rows from
// header/separator rows.
export const parseVcodeTableRows = (vcodesContent: string): VcodeTableRow[] => {
  const rows: VcodeTableRow[] = [];
  const lines = vcodesContent.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine.startsWith('|')) continue;
    const cells = splitUnescapedPipes(lines[i]).map((c) => unescapeTableCell(c.trim()));
    if (cells.length < 6) continue;
    const code = cells[1];
    if (!code.startsWith('V-')) continue;
    rows.push({ code, rule: cells[2], severity: cells[3], site: cells[4], line: i + 1, rawLine });
  }
  return rows;
};

// The code *family* a `V-…` id belongs to — everything ahead of its numeric suffix, so
// multi-segment names (`V-DOC-GOV-02` -> `V-DOC-GOV`) survive intact. Ownership of a family is
// what tells a campaign V-code apart from a check-internal result id; see
// vcode-citation.check.ts's `findUndocumentedEmittedCodes` for the judgment that consumes it.
export const vcodeFamily = (code: string): string => code.replace(/-\d+$/, '');

// One `blackhole-vcodes.md` row key can bundle several codes (`V-ADA-05/06/07`, `V-KISS-01 /
// V-YAGNI-01`). Expands a key into whole codes, carrying the last seen family across bare
// numeric continuations, so callers reasoning about individual codes never see a half-code.
export const expandVcodeTableKey = (key: string): string[] => {
  let family = '';
  return key.split(/[/,\s]+/).filter(Boolean).flatMap((part) => {
    const whole = part.match(/^(V-[A-Z0-9-]*[A-Z][A-Z0-9]*)-\d+$/);
    if (whole) family = whole[1];
    return whole ? [part] : /^\d+$/.test(part) && family ? [`${family}-${part}`] : [];
  });
};

// Markdown pipe-table and INDEX/ADR-index engine extracted to scripts/lib/markdown-index-table.ts
// (issue #3315); re-exported here so existing check-common.ts importers keep working unchanged.
export {
  IndexFragmentShapeError, UnclassifiableAdrFragmentError, appendAdrIndexRowIfAbsent,
  appendIndexRowIfAbsent, assertIndexFragmentShape, assertNoEmbeddedNewline, byPathByteOrder,
  escapeTableCell, findPipeTableViolations, findTableBlock, isAdrIndexHeader, lookupIndexStatus,
  parseDecisionsIndexStatusMap, parseIndexTableRows, readIndexColumns, renderIndexRowLine,
  splitUnescapedPipes, unescapeTableCell, type RootIndexRow,
} from './markdown-index-table.ts';
