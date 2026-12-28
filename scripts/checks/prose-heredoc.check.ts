import { read, type CheckResult } from './check-utils.ts';
import { buildInputModuleDirs, listFiles } from '../lib/check-common.ts';

// A step whose output is a pure function of files or JSON belongs in a `scripts/<name>.ts`
// invocation, not agent prose (ADR-003) — this check keeps that absence enforced instead of
// incidental: a fenced code block in `src/agents/*.md` containing a `cat <<` heredoc that
// writes (directly or via `mv`) into `documentation/` or `.blackhole/staged/` is flagged.

const CAT_HEREDOC = /cat\s*<</g;
// The shell word after `<<`, with an optional `-`. A here-string (`<<<`) has none.
const HEREDOC_WORD = /^(-)?[ \t]*((?:'[^']*'|"[^"]*"|\\.|[^\s'"\\;&|<>()])+)/;
const FLAGGED_REDIRECT = /(>{1,2}|mv\s+\S+\s+)\s*['"]?[^\s'"]*(documentation\/|\.blackhole\/staged\/)/;

type Delimiter = { word: string; stripTabs: boolean };

// Whether text after `before` on the same line is in a comment or a quoted string. A command substitution
// in double quotes (`"$(cat <<EOF`) is code again only while it is still open.
const isQuotedOrComment = (before: string): boolean => {
  const stack: ('"' | '$(' | '(' | '`')[] = [];
  let escapedAt = -1; // an escaped character is part of a word, so no comment starts after it
  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    // `$$` is the process id, so `$$(` opens no substitution.
    if (ch === '$' && before[i + 1] === '$') {
      i++;
      continue;
    }
    if (stack[stack.length - 1] === '"') {
      if (ch === '\\') i++;
      else if (ch === '"') stack.pop();
      else if (ch === '$' && before[i + 1] === '(') {
        stack.push('$(');
        i++;
      } else if (ch === '`') stack.push('`');
      continue;
    }
    if (ch === '\\') escapedAt = ++i;
    else if (ch === "'") {
      const end = before.indexOf("'", i + 1);
      if (end === -1) return true;
      i = end;
    } else if (ch === '"') stack.push('"');
    else if (ch === '#' && (i === 0 || (escapedAt !== i - 1 && /[\s;&|()]/.test(before[i - 1])))) return true;
    else if (ch === '$' && before[i + 1] === '(') {
      stack.push('$(');
      i++;
    } else if (ch === '(') stack.push('(');
    else if (ch === ')') {
      if (stack[stack.length - 1] === '(' || stack[stack.length - 1] === '$(') stack.pop();
    } else if (ch === '`') {
      if (stack[stack.length - 1] === '`') stack.pop();
      else stack.push('`');
    }
  }
  return stack[stack.length - 1] === '"';
};

const heredocDelimiters = (line: string): Delimiter[] =>
  [...line.matchAll(CAT_HEREDOC)].flatMap((opener) => {
    if (isQuotedOrComment(line.slice(0, opener.index))) return [];
    const word = HEREDOC_WORD.exec(line.slice(opener.index + opener[0].length));
    return word ? [{ word: word[2].replace(/['"]|\\(.)/g, '$1'), stripTabs: word[1] === '-' }] : [];
  });

// The index after the heredoc bodies that start at `from`, one per delimiter. An opener can still be
// misread (for example, in a string that spans lines): its closing delimiter can be missing, belong
// to a later heredoc, or be a plain word line such as `done`. Keeping a body checked when it has no
// closing delimiter or holds a `<<` of its own catches the first two cases.
const afterBodies = (block: string[], from: number, delimiters: Delimiter[]): number => {
  let next = from;
  for (const { word, stripTabs } of delimiters) {
    const end = block.findIndex((l, i) => i >= next && (stripTabs ? l.replace(/^\t+/, '') : l) === word);
    if (end === -1 || block.slice(next, end).some((l) => l.includes('<<'))) return next;
    next = end + 1;
  }
  return next;
};

const isFence = (line: string): boolean => /^```/.test(line.trim());

// Fence-scoped and redirect-line-scoped, not whole-block substring matching: the word
// "documentation/" appearing only in heredoc *body* prose (never on a redirect/`mv` line) must
// never flag. One flag per heredoc, at the `cat <<` line, as an index into `block`.
const findWritesInBlock = (block: string[]): number[] => {
  const hits: number[] = [];
  let opener: number | null = null;
  let delimiters: Delimiter[] = [];
  for (let i = 0; i < block.length; ) {
    const line = block[i];
    if (line.search(CAT_HEREDOC) !== -1) opener = i;
    delimiters.push(...heredocDelimiters(line));
    if (opener !== null && FLAGGED_REDIRECT.test(line)) {
      hits.push(opener);
      opener = null;
    }
    i++;
    if (/\\\s*$/.test(line)) continue;
    i = afterBodies(block, i, delimiters);
    delimiters = [];
  }
  return hits;
};

/** The 1-indexed `cat <<` lines of the fenced heredocs that write into a flagged directory. */
export const findHeredocDocWrites = (mdContent: string): number[] => {
  const lines = mdContent.split(/\r?\n/);
  const hits: number[] = [];
  for (let open = lines.findIndex(isFence); open !== -1; ) {
    const close = lines.findIndex((l, i) => i > open && isFence(l));
    // The indent of a fence inside a list item is Markdown's, not part of the shell lines.
    const indent = /^\s*/.exec(lines[open])![0];
    const block = lines
      .slice(open + 1, close === -1 ? undefined : close)
      .map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l));
    hits.push(...findWritesInBlock(block).map((i) => open + 2 + i));
    open = close === -1 ? -1 : lines.findIndex((l, i) => i > close && isFence(l));
  }
  return hits;
};

// Default scope is `src/agents/*.md` plus every declared build-input-only module directory
// (ADR-034) — a gate whose prose moved into its own module is still agent prose.
export const agentProseFiles = (): Record<string, string> =>
  Object.fromEntries(
    ['src/agents', ...buildInputModuleDirs()].flatMap((dir) =>
      listFiles(dir).map((f) => [`${dir}/${f}`, read(`${dir}/${f}`)] as const),
    ),
  );

export const checkProseHeredocInAgentProse = (
  files: Record<string, string> = agentProseFiles(),
): CheckResult => {
  const allHits: string[] = [];
  for (const [file, content] of Object.entries(files)) {
    for (const line of findHeredocDocWrites(content)) {
      allHits.push(`${file}:${line}`);
    }
  }
  if (allHits.length === 0) return { id: 'V-PROSE-01', ok: true };
  return { id: 'V-PROSE-01', ok: false, detail: allHits.join('; ') };
};

// ADR-007 T5/R2': domain entrypoint — see agents.check.ts's runChecks doc comment for the shared
// contract (pure, no side effects, glob-discovered by scripts/verify.ts).
export const runChecks = (): CheckResult[] => [checkProseHeredocInAgentProse()];
