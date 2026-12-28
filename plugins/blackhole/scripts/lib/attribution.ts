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
