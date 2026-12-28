import { read, type CheckResult } from './check-utils.ts';
import { buildInputModuleDirs, listFiles } from '../lib/check-common.ts';

// A step whose output is a pure function of files or JSON belongs in a `scripts/<name>.ts`
// invocation, not agent prose (ADR-003) — this check keeps that absence enforced instead of
// incidental: a fenced code block in `src/agents/*.md` containing a `cat <<` heredoc that
// writes (directly or via `mv`) into `documentation/` or `.blackhole/staged/` is flagged.

const CAT_HEREDOC = /cat\s*<<(-)?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w-]*))/;
const FLAGGED_REDIRECT = /(>{1,2}|mv\s+\S+\s+)\s*['"]?[^\s'"]*(documentation\/|\.blackhole\/staged\/)/;

// Fence-scoped and redirect-line-scoped, not whole-block substring matching: the word
// "documentation/" appearing only in heredoc *body* prose (never on a redirect/`mv` line) must
// never flag. One flag per heredoc, at the `cat <<` line (1-indexed).
export const findHeredocDocWrites = (mdContent: string): number[] => {
  const lines = mdContent.split(/\r?\n/);
  const hits: number[] = [];
  let inFence = false;
  let fenceIndent = '';
  let pendingHeredocLine: number | null = null;
  let heredocDelim: string | null = null;
  let heredocStripTabs = false;
  let pendingDelim: string | null = null;
  let pendingStripTabs = false;

  for (let i = 0; i < lines.length; i++) {
    // The indent of a fence inside a list item is Markdown's, not part of the shell lines.
    const line = inFence && lines[i].startsWith(fenceIndent) ? lines[i].slice(fenceIndent.length) : lines[i];
    if (/^```/.test(line.trim())) {
      inFence = !inFence;
      fenceIndent = inFence ? line.slice(0, line.length - line.trimStart().length) : '';
      if (!inFence) {
        pendingHeredocLine = null;
        heredocDelim = null;
        heredocStripTabs = false;
        pendingDelim = null;
        pendingStripTabs = false;
      }
      continue;
    }
    if (!inFence) continue;

    if (heredocDelim !== null) {
      const candidate = heredocStripTabs ? line.trim() : line;
      if (candidate === heredocDelim) {
        heredocDelim = null;
        heredocStripTabs = false;
      }
      continue;
    }

    const heredocMatch = CAT_HEREDOC.exec(line);
    if (heredocMatch) {
      pendingHeredocLine = i + 1;
      const delim = heredocMatch[2] ?? heredocMatch[3] ?? heredocMatch[4] ?? null;
      const stripTabs = heredocMatch[1] === '-';
      if (delim !== null) {
        if (/\\\s*$/.test(line)) {
          pendingDelim = delim;
          pendingStripTabs = stripTabs;
        } else {
          heredocDelim = delim;
          heredocStripTabs = stripTabs;
        }
      }
    } else if (pendingDelim !== null && !/\\\s*$/.test(line)) {
      heredocDelim = pendingDelim;
      heredocStripTabs = pendingStripTabs;
      pendingDelim = null;
      pendingStripTabs = false;
    }

    if (pendingHeredocLine !== null && FLAGGED_REDIRECT.test(line)) {
      hits.push(pendingHeredocLine);
      pendingHeredocLine = null;
    }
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
