// SSOT for the `documentation/` lifecycle `status` vocabulary and its alias table
// (doc-governance.md § Status Vocabulary and Transitions). Edits are line-level on the
// frontmatter block; the block is never reserialized.

export const LIFECYCLE_STATUSES = ['current', 'deprecated', 'archived'] as const;

// `template` is a scoped companion-file value, not part of the lifecycle enum.
const EXEMPT_STATUSES: readonly string[] = ['template'];

// `draft` carries no outcome; the others keep their original word as `outcome:`.
export const STATUS_ALIASES: Record<string, { status: 'current'; keepOutcome: boolean }> = {
  draft: { status: 'current', keepOutcome: false },
  final: { status: 'current', keepOutcome: true },
  actioned: { status: 'current', keepOutcome: true },
  done: { status: 'current', keepOutcome: true },
  decided: { status: 'current', keepOutcome: true },
};

export const TERMINAL_OUTCOMES = ['implemented', 'not-planned'] as const;
export type TerminalOutcome = (typeof TERMINAL_OUTCOMES)[number];

const FRONTMATTER = /^(---\r?\n)([\s\S]*?)(\r?\n---)/;
const STATUS_LINE = /^status:[ \t]*(.*?)[ \t]*$/m;
const OUTCOME_LINE = /^outcome:/m;

export const unquote = (raw: string): string => raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

const rewrite = (content: string, status: string, outcome: string | undefined): string => {
  const m = FRONTMATTER.exec(content);
  if (!m || !STATUS_LINE.test(m[2])) return content;
  const eol = m[1].endsWith('\r\n') ? '\r\n' : '\n';
  const withOutcome = outcome !== undefined && !OUTCOME_LINE.test(m[2]);
  const block = m[2].replace(STATUS_LINE, `status: ${status}${withOutcome ? `${eol}outcome: ${outcome}` : ''}`);
  return m[1] + block + content.slice(m[0].length - m[3].length);
};

const statusOf = (content: string): string | undefined => {
  const m = FRONTMATTER.exec(content);
  const s = m ? STATUS_LINE.exec(m[2]) : null;
  return s ? unquote(s[1]) : undefined;
};

// Collapses an aliased status; every other value (enum, template, unknown) is returned byte-identical.
export const normalizeStatusInContent = (content: string): string => {
  const status = statusOf(content);
  const alias = status === undefined ? undefined : STATUS_ALIASES[status];
  return alias ? rewrite(content, alias.status, alias.keepOutcome ? status : undefined) : content;
};

// Marks a doc archived with the given outcome, in place. An existing `outcome:` line is kept;
// `template` docs and docs with no `status:` line are returned byte-identical.
export const archiveDocInContent = (content: string, outcome: TerminalOutcome): string => {
  const status = statusOf(content);
  if (status === undefined || EXEMPT_STATUSES.includes(status)) return content;
  return rewrite(content, 'archived', outcome);
};

// In-PR plan closure: the plan stays in place, marked archived with outcome implemented.
export const archivePlanInContent = (content: string): string => archiveDocInContent(content, 'implemented');

export const isAdrPath = (relPath: string): boolean => /(^|\/)decisions\/ADR-[^/]*\.md$/.test(relPath);

// Detail string for the doc-health advisory, or undefined when every doc is in the enum.
// ADRs use their own enum (adr-status.check.ts) and `template` is exempt.
// Per-doc predicate: a non-empty status outside the lifecycle enum that is not exempt (`template`).
export const isNonEnumStatus = (status: string): boolean =>
  status !== '' && !(LIFECYCLE_STATUSES as readonly string[]).includes(status) && !EXEMPT_STATUSES.includes(status);

export const nonEnumStatusDetail = (docs: { relPath: string; fm: Record<string, string | undefined> }[]): string | undefined => {
  const bad = docs
    .filter((d) => !isAdrPath(d.relPath))
    .map((d) => ({ relPath: d.relPath, status: unquote(d.fm.status ?? '') }))
    .filter((d) => isNonEnumStatus(d.status))
    .map((d) => `${d.relPath} (${d.status})`);
  return bad.length ? `status outside current|deprecated|archived (see doc-governance.md § Status Vocabulary and Transitions): ${bad.join(', ')}` : undefined;
};
