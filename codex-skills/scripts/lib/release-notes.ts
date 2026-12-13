// Pure release-notes helpers: decide which merged PRs are user-facing, group them by area,
// and render plain-language bullets. No PR numbers, V-codes, ADR ids or paths reach the output.
// Semantics follow the monorepo changelog (`Changelog:` trailer, opt-out, area override).
import type { MergedPr } from './release-cadence.ts';

/** Group order in the notes; `General` is the catch-all and always last. */
export const RELEASE_AREAS = [
  'Launch gate',
  'Merging',
  'Status page',
  'Hooks and safety',
  'Releases',
  'Decisions',
  'General',
] as const;

export type ReleaseArea = (typeof RELEASE_AREAS)[number];

/** Conventional-commit scope to area. */
export const AREA_BY_SCOPE: Readonly<Record<string, ReleaseArea>> = {
  'launch-gate': 'Launch gate',
  'merge-gate': 'Merging',
  stack: 'Merging',
  status: 'Status page',
  hooks: 'Hooks and safety',
  release: 'Releases',
  decisions: 'Decisions',
};

export type ChangelogTrailer = { kind: 'sentence'; text: string } | { kind: 'opt-out' };

export type PublicEntry = { pr: MergedPr; area: ReleaseArea; sentence: string };

const TRAILER_LINE = /^Changelog:[ \t]*(\S.*?)[ \t]*$/im;
const AREA_LINE = /^Changelog-Area:[ \t]*(\S.*?)[ \t]*$/im;
// `none`, `internal`, `skip`, `n/a` or `-`, alone or followed by a dash/colon reason.
const OPT_OUT = /^(?:none|internal|skip|n\/a|-)[ \t]*(?:$|[—–:-][ \t]*.*$)/i;
const TITLE = /^([a-z]+)(?:\(([^)]*)\))?(!)?:[ \t]*(.*)$/i;
const INTERNAL_TYPES = new Set(['perf', 'refactor', 'docs', 'chore', 'test', 'tests', 'ci', 'build', 'style', 'memory']);

const JARGON: readonly RegExp[] = [
  /#\d+/,
  /\bV-[A-Z]+-\d+/,
  /\bADR-\d+/i,
  /`/,
  /\/pull\//,
  /https?:\/\//i,
  /(?:^|[\s(])(?:scripts|src|documentation|templates|\.github|\.claude|\.blackhole|dist)\//,
  /\b[\w-]+\.(?:ts|tsx|js|mjs|md|mdc|json|ya?ml|sh)\b/i,
];

/** True when the text carries an identifier a reader of the release page cannot use. */
export function hasJargon(text: string): boolean {
  return JARGON.some((re) => re.test(text));
}

// Allow-list for AI-written notes: a line is a group heading or a bold-title bullet built only
// from letters (any script), digits, spaces and a few punctuation marks. Anything else (HTML,
// links, images, mentions, tables, quotes, fences, emphasis, underscores) is rejected, so no
// markup GitHub renders can ride along.
const TEXT = String.raw`[\p{L}\p{N} .,;:'’"“”()\-–—!?%€]`;
const HEADING_LINE = /^#### [\p{L}\p{N}][\p{L}\p{N} &,-]*$/u;
const BULLET_LINE = new RegExp(String.raw`^- \*\*${TEXT}+\*\* [\p{L}\p{N}]${TEXT}*$`, 'u');
// A dot glued to a letter is a file name or bare domain (www.example.com autolinks on GitHub).
const GLUED_DOT = /\p{L}\.\p{L}/u;
// Issue references (GH-12, ABC-345) and :shortcode: emoji render as links or images.
const ISSUE_REF = /\b[A-Za-z]+-\d+\b/;
const SHORTCODE = /:[A-Za-z0-9_+-]+:/;
const SENTENCE_LINE = new RegExp(String.raw`^[\p{L}\p{N}]${TEXT}*$`, 'u');

function carriesHiddenMarkup(text: string): boolean {
  return hasJargon(text) || GLUED_DOT.test(text) || ISSUE_REF.test(text) || SHORTCODE.test(text);
}

/** True when a plain sentence (trailer or PR title) is safe to publish: same allow-list as the AI path. */
export function isAllowedPublicSentence(text: string): boolean {
  return !carriesHiddenMarkup(text) && SENTENCE_LINE.test(text);
}

/** True when the line is an allowed group heading or bold-title bullet of a public notes body. */
export function isAllowedPublicLine(line: string): boolean {
  if (carriesHiddenMarkup(line)) return false;
  return HEADING_LINE.test(line) || BULLET_LINE.test(line);
}

/** Lines of a notes body (between the What's new heading and the rule) that carry jargon. */
export function scanPublicLines(body: string): string[] {
  return body.split('\n').filter((line) => hasJargon(line));
}

export function stripTrailingPrRef(title: string): string {
  return title.replace(/(?:\s*\(#\d+\))+$/g, '').trim();
}

export function readChangelogTrailer(body: string): ChangelogTrailer | null {
  const text = TRAILER_LINE.exec(body)?.[1];
  if (!text) return null;
  return OPT_OUT.test(text) ? { kind: 'opt-out' } : { kind: 'sentence', text };
}

function parseTitle(title: string): { type: string; scope: string; subject: string } {
  const m = TITLE.exec(title.trim());
  return m
    ? { type: m[1].toLowerCase(), scope: (m[2] ?? '').toLowerCase(), subject: m[4] }
    : { type: '', scope: '', subject: title.trim() };
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cleanedTitle(title: string): string {
  return upperFirst(stripTrailingPrRef(parseTitle(title).subject));
}

/** The trailer sentence, only when it is itself free of identifiers. */
function usableTrailerSentence(pr: MergedPr): string | null {
  const trailer = readChangelogTrailer(pr.body);
  return trailer?.kind === 'sentence' && isAllowedPublicSentence(trailer.text) ? trailer.text : null;
}

/**
 * Precedence (monorepo parity): opt-out beats everything; a usable trailer promotes a PR out of
 * the internal types; internal types and `[skip release]` bookkeeping stay out; a feat/fix or
 * untyped title is public only when its cleaned text is free of identifiers.
 */
export function isPublicPr(pr: MergedPr): boolean {
  if (readChangelogTrailer(pr.body)?.kind === 'opt-out') return false;
  if (usableTrailerSentence(pr)) return true;
  if (pr.title.includes('[skip release]')) return false;
  const { type } = parseTitle(pr.title);
  if (INTERNAL_TYPES.has(type)) return false;
  return isAllowedPublicSentence(cleanedTitle(pr.title));
}

export function areaForPr(pr: MergedPr): ReleaseArea {
  const override = AREA_LINE.exec(pr.body)?.[1]?.toLowerCase();
  const named = RELEASE_AREAS.find((area) => area.toLowerCase() === override);
  if (named) return named;
  return AREA_BY_SCOPE[parseTitle(pr.title).scope] ?? 'General';
}

/** Public PRs in PR-number order, each with its area and the one plain sentence that describes it. */
export function publicEntries(prs: MergedPr[]): PublicEntry[] {
  return [...prs]
    .sort((a, b) => a.number - b.number)
    .filter(isPublicPr)
    .map((pr) => ({
      pr,
      area: areaForPr(pr),
      sentence: usableTrailerSentence(pr) ?? cleanedTitle(pr.title),
    }));
}

export function groupByArea(entries: PublicEntry[]): Array<{ area: ReleaseArea; entries: PublicEntry[] }> {
  return RELEASE_AREAS.map((area) => ({ area, entries: entries.filter((e) => e.area === area) })).filter(
    (g) => g.entries.length > 0,
  );
}

/** `#### <area>` groups of `- <sentence>` lines, ready to splice between the notes frame lines. */
export function renderGroupedBullets(entries: PublicEntry[]): string[] {
  return groupByArea(entries).flatMap((g) => [
    `#### ${g.area}`,
    '',
    ...g.entries.map((e) => `- ${e.sentence}`),
    '',
  ]);
}
