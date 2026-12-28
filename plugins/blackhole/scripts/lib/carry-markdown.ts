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
 * search-before-write result — the one step this function does not itself decide). `summary` is
 * written as a JSON-quoted scalar (same convention as `review_trigger`) when the caller's entry
 * carries one: `buildDocIndexRows` (`doc-index-generate.ts`) reads it to build this note's root
 * INDEX.md row.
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
// The dedup key is the mandatory trailing `(ADR-{NNN})` / `(analyze: issue #N)` citation suffix, the
// same key as the planner near-duplicate check (planner-tracks/04-design-track.md §4.8 Trigger A /
// planner.md Step 4 Trigger B).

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

/**
 * A line that continues the bullet above it: indented, and not the start of a nested block. An
 * unindented line is left out on purpose: a missed wrap only repeats a rule, while text absorbed
 * from below could make a new rule look carried and drop it.
 */
const CONTINUES_BULLET = /^[ \t]+(?![-*+]\s|1[.)]\s|#{1,6}\s|<!--)\S/;

/** `follows`: only blank lines stand between this bullet and the one before it, no heading, fence or other text. */
type Bullet = { indent: string; text: string; follows: boolean };

/** The unfenced `- ` bullets of `lines` from `start` to before `end`, each joined with its continuation lines. */
const bulletsIn = (lines: string[], start = 0, end = lines.length): Bullet[] => {
  const fenced = fencedLineMask(lines);
  const bullets: Bullet[] = [];
  let open = false;
  let follows = false;
  for (let i = start; i < end; i++) {
    const text = lines[i].trim();
    if (!fenced[i] && text.startsWith('- ')) {
      bullets.push({ indent: lines[i].slice(0, lines[i].indexOf('-')), text, follows });
      open = follows = true;
    } else if (open && !fenced[i] && CONTINUES_BULLET.test(lines[i])) {
      bullets[bullets.length - 1].text += ` ${text}`;
    } else {
      open = false;
      if (text !== '') follows = false;
    }
  }
  return bullets;
};

const constraintBullets = (architectureMd: string): Bullet[] => {
  const lines = architectureMd.split('\n');
  const section = activeConstraintsSection(lines);
  return section ? bulletsIn(lines, section.heading.line + 1, section.end) : [];
};

/** `- ` bullets of ARCHITECTURE.md's `## Active Constraints` section, each joined with its continuation lines. */
export const activeConstraintsBullets = (architectureMd: string): string[] => constraintBullets(architectureMd).map((bullet) => bullet.text);

/**
 * Whether the section already holds the staged fragment. In doubt it does not: a repeated rule is seen and removed, a
 * dropped one is not. So several bullets are carried only as the same run of bullets, since one alone may stand under
 * another parent, and a fragment with text outside its bullets, or with none, is compared as one text.
 */
const isCarried = (architectureMd: string, staged: string): boolean => {
  const present = constraintBullets(architectureMd);
  const isCited = (suffix: string | null): boolean => suffix !== null && present.some((bullet) => citationSuffix(bullet.text) === suffix);
  const stagedLines = staged.split('\n');
  const text = stagedLines.map((line) => line.trim()).filter(Boolean).join(' ');
  const bullets = bulletsIn(stagedLines);
  if (bullets.length < 2 || bullets.map((bullet) => bullet.text).join(' ') !== text) {
    const suffix = citationSuffix(text);
    return suffix !== null ? isCited(suffix) : present.some((bullet) => bullet.text === text);
  }
  const suffixes = bullets.map((bullet) => citationSuffix(bullet.text));
  // A final citation stands for the fragment, whose uncited bullets the section may word differently by now.
  if (suffixes.at(-1) !== null) return suffixes.every((suffix) => suffix === null || isCited(suffix));
  return present.some((_, from) =>
    bullets.every(({ indent, text: wanted }, i) => {
      const found = present[from + i];
      return found?.text === wanted && found.indent === indent && (i === 0 || found.follows);
    }),
  );
};

export const appendConstraintBulletIfAbsent = (
  architectureMd: string,
  stagedBullet: string,
): { content: string; appended: boolean } => {
  if (isCarried(architectureMd, stagedBullet)) return { content: architectureMd, appended: false };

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
