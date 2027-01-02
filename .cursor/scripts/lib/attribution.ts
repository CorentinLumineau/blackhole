// V-GITATTR-01: the AI attribution lines a campaign must never write into a commit message, PR body, PR comment or
// issue body. Claude Code's `attribution` setting injects the instruction to add them, a plugin cannot turn that
// setting off, and the model follows it over agent prose, so the review gate detects them instead.

const ATTRIBUTION_LINE = [/^(?:🤖\s*)?Generated with \[?Claude Code\b/i, /^Co-Authored-By:\s*Claude\b/i, /^Claude-Session:/i];

const FENCE_OPEN = /^(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^(`{3,}|~{3,})$/;

/** The lines of `text` that are an AI attribution line, trimmed, in order. Only a line that starts with one counts. With
 *  `skipFences` (a markdown body), a closed fenced code block is skipped so a body that documents the rule does not trip
 *  it; an unclosed fence skips nothing. A commit message is not markdown: git reads its trailers through any fence. */
export const attributionLines = (text: string, opts: { skipFences?: boolean } = {}): string[] => {
  const skipFences = opts.skipFences ?? true;
  const found: string[] = [];
  let fenced: string[] | null = null;
  let fence = '';
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (skipFences && fenced === null) {
      const open = FENCE_OPEN.exec(line)?.[1];
      if (open) {
        fenced = [];
        fence = open;
        continue;
      }
    } else if (skipFences && fenced !== null) {
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) {
        fenced = null;
        continue;
      }
    }
    if (ATTRIBUTION_LINE.some((re) => re.test(line))) (fenced ?? found).push(line);
  }
  return fenced ? [...found, ...fenced] : found;
};

/** The settings a campaign session needs so the harness asks for no attribution: no commit trailer, no PR line, and no
 *  `Claude-Session` link from a cloud or Remote Control session. `attribution: false` does the same on Claude Code
 *  v2.1.281 and later, but an earlier version skips the whole settings file holding it, so this form is the one advised. */
export const BLANK_ATTRIBUTION = { attribution: { commit: '', pr: '', sessionUrl: false } } as const;

export type AttributionPart = 'commit' | 'pr' | 'sessionUrl';

const asObject = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/**
 * The attribution parts Claude Code still asks for under a chain of settings files, highest precedence first (a
 * missing or unreadable file is null), per the settings reference: `attribution: false` turns all three off; `commit`
 * and `pr` are on unless the empty string, `sessionUrl` unless `false`; and the deprecated `includeCoAuthoredBy: false`
 * turns `commit` and `pr` off only while `attribution` sets neither. The docs do not say whether `attribution` merges
 * across files, so the first file that sets it decides every part: a chain that splits the parts across files is
 * reported on, a deliberate over-warning, since a missed line costs a blocked review round.
 */
export const attributionLinesOn = (chain: Array<Record<string, unknown> | null>): AttributionPart[] => {
  const attribution = chain.find((s) => s !== null && s.attribution !== undefined)?.attribution;
  if (attribution === false) return [];
  const set = asObject(attribution);
  const coAuthorOff = chain.find((s) => s !== null && s.includeCoAuthoredBy !== undefined)?.includeCoAuthoredBy === false && set.commit === undefined && set.pr === undefined;
  const on: Record<AttributionPart, boolean> = { commit: !coAuthorOff && set.commit !== '', pr: !coAuthorOff && set.pr !== '', sessionUrl: set.sessionUrl !== false };
  return (['commit', 'pr', 'sessionUrl'] as const).filter((part) => on[part]);
};

/** One commit of a pull request, as the forge reports its author. `login` is absent when no account is linked. */
export type SquashCommit = { message: string; author: { name: string; email: string; login?: string } };

const CO_AUTHOR_LINE = /^co-authored-by:\s*(.*?)\s*<([^>]*)>$/i;

const isClaudeAuthor = ({ name, email, login }: SquashCommit['author']): boolean =>
  email.toLowerCase() === 'noreply@anthropic.com' || name.toLowerCase() === 'claude' || login?.toLowerCase() === 'claude';

const withoutAttribution = (text: string): string =>
  text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => attributionLines(line).length === 0 && !CO_AUTHOR_LINE.test(line.trim()))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/**
 * The explicit squash commit body for a pull request whose forge default would carry AI attribution, or null when the
 * default is clean. A forge builds its default body from the commits, including a `Co-authored-by` line per commit
 * author, so a commit authored as Claude puts one on the target branch even when no message has it. The body returned
 * keeps the text the repository's `squash_merge_commit_message` setting would give, since release scripts read
 * `BREAKING CHANGE:`, `Release:` and `Changelog:` lines from it, and every other co-author. It is never empty: an empty
 * body may be read as "use the default".
 */
export const squashBody = (input: { commits: SquashCommit[]; setting?: string; prBody: string; prAuthorLogin?: string }): string | null => {
  const { commits, setting, prBody, prAuthorLogin } = input;
  const dirty =
    commits.some((c) => isClaudeAuthor(c.author) || attributionLines(c.message, { skipFences: false }).length > 0) ||
    (setting === 'PR_BODY' && attributionLines(prBody, { skipFences: false }).length > 0);
  if (!dirty) return null;

  const subjects = commits.map((c) => `* ${c.message.split('\n')[0]}`);
  let text = '';
  if (setting === 'PR_BODY') text = withoutAttribution(prBody);
  else if (setting !== 'BLANK') {
    const own = (c: SquashCommit): string => withoutAttribution(c.message.split('\n').slice(1).join('\n'));
    text = commits.length === 1 ? own(commits[0]!) : commits.map((c, i) => [subjects[i], own(c)].filter(Boolean).join('\n\n')).join('\n\n');
  }

  const trailers = commits.flatMap((c) =>
    c.message.split('\n').flatMap((line) => {
      const match = CO_AUTHOR_LINE.exec(line.trim());
      return match ? [{ name: match[1]!, email: match[2]! }] : [];
    }),
  );
  const others = commits.map((c) => c.author).filter((a) => a.login === undefined || a.login !== prAuthorLogin);
  const coAuthors = new Map<string, string>();
  for (const person of [...trailers, ...others]) {
    const line = `Co-authored-by: ${person.name} <${person.email}>`;
    if (!isClaudeAuthor(person) && attributionLines(line).length === 0) coAuthors.set(person.email.toLowerCase(), line);
  }
  const footer = coAuthors.size === 0 ? '' : `---------\n\n${[...coAuthors.values()].join('\n')}`;
  return [text, footer].filter(Boolean).join('\n\n') || subjects.join('\n');
};
