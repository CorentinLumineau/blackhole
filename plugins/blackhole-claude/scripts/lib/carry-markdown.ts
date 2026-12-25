import {
  appendAdrIndexRowIfAbsent,
  appendIndexRowIfAbsent,
  assertIndexFragmentShape,
  isAdrIndexHeader,
  parseIndexTableRows,
  type RootIndexRow,
} from './check-common.ts';
import { parseFrontmatterFields, parseMdFrontmatter } from './build/content.ts';
import { fencedLineMask, markdownHeadings, openFenceAtEnd, sectionEnd, type MarkdownHeading } from './markdown-headings.ts';

// Pure Markdown rewriting helpers used by `carry-staged-artifacts.ts`: the 9-row investigator
// frontmatter rewrite mapping, `ARCHITECTURE.md` constraint-bullet deduplication/insertion, and
// pipe-table row append/deduplication. Strictly acyclic (`carry-staged-artifacts.ts` -> here,
// never back) and free of filesystem I/O.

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
