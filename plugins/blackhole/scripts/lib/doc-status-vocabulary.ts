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

const DOUBLE_QUOTE_ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  '0': '\0',
  b: '\b',
  f: '\f',
  v: '\v',
};

// Parses a single-line YAML scalar so `#` inside single/double quotes is preserved while trailing
// unquoted `# ...` comments, malformed/unclosed quotes, and empty/whitespace-only quotes yield `""`.
export const parseYamlScalar = (raw: string): string => {
  const s = raw.trim();
  if (s.startsWith('"')) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === '\\' && i + 1 < s.length) {
        const ch = s[++i];
        out += DOUBLE_QUOTE_ESCAPES[ch] ?? ch;
      } else if (s[i] === '"') {
        return /^(?:\s+#.*)?\s*$/.test(s.slice(i + 1)) ? out.trim() : '';
      } else {
        out += s[i];
      }
    }
    return '';
  }
  if (s.startsWith("'")) {
    let out = '';
    for (let i = 1; i < s.length; i++) {
      if (s[i] === "'" && s[i + 1] === "'") {
        out += "'";
        i++;
      } else if (s[i] === "'") {
        return /^(?:\s+#.*)?\s*$/.test(s.slice(i + 1)) ? out.trim() : '';
      } else {
        out += s[i];
      }
    }
    return '';
  }
  return s.replace(/(?:^|\s)#.*$/, '').trim();
};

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

// Per-doc predicate: a non-empty status outside the lifecycle enum that is not exempt (`template`).
export const isNonEnumStatus = (status: string, allowed: readonly string[] = LIFECYCLE_STATUSES): boolean =>
  status !== '' && !allowed.includes(status) && !EXEMPT_STATUSES.includes(status);

type FrontmatterDoc = { relPath: string; fm: Record<string, string | undefined> };
const outside = (docs: FrontmatterDoc[], key: 'status' | 'type', isBad: (value: string) => boolean): string =>
  docs.map((d) => ({ relPath: d.relPath, value: unquote(d.fm[key] ?? '') })).filter((d) => isBad(d.value)).map((d) => `${d.relPath} (${d.value})`).join(', ');

// Detail string for the doc-health advisory, or undefined when every doc is in `allowed`.
// ADRs use their own list (`adrStatusDetail`) and `template` is exempt.
export const nonEnumStatusDetail = (docs: FrontmatterDoc[], allowed: readonly string[] = LIFECYCLE_STATUSES): string | undefined => {
  const bad = outside(docs.filter((d) => !isAdrPath(d.relPath)), 'status', (s) => isNonEnumStatus(s, allowed));
  return bad ? `status outside ${allowed.join('|')} (see doc-governance.md § Status Vocabulary and Transitions): ${bad}` : undefined;
};

// The same detail for ADR files, against the contract's ADR statuses, compared without case.
export const adrStatusDetail = (docs: FrontmatterDoc[], allowed: readonly string[]): string | undefined => {
  const lower = allowed.map((s) => s.toLowerCase());
  const bad = outside(docs.filter((d) => isAdrPath(d.relPath)), 'status', (s) => s !== '' && !lower.includes(s.toLowerCase()));
  return bad ? `ADR status outside ${allowed.join('|')}: ${bad}` : undefined;
};

// The audit contract fixes this type for its reports (`audit-route.ts`), whatever the doc contract lists.
const EXEMPT_TYPES: readonly string[] = ['audit'];

// Docs whose `type` the contract does not list. A missing type is V-DOC-GOV-02's finding, not this one's.
export const docTypeDetail = (docs: FrontmatterDoc[], allowed: readonly string[]): string | undefined => {
  const bad = outside(docs, 'type', (t) => t !== '' && !allowed.includes(t) && !EXEMPT_TYPES.includes(t));
  return bad ? `type outside ${allowed.join('|')}: ${bad}` : undefined;
};
