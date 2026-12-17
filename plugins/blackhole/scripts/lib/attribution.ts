// V-GITATTR-01: the AI attribution lines a campaign must never write into a commit message, PR body, PR comment or
// issue body. Claude Code's `attribution` setting injects the instruction to add them, a plugin cannot turn that
// setting off, and the model follows it over agent prose, so the review gate detects them instead.

const ATTRIBUTION_LINE = [/^(?:🤖\s*)?Generated with \[?Claude Code\b/i, /^Co-Authored-By:\s*Claude\b/i, /^Claude-Session:/i];

const FENCE = /^(`{3,}|~{3,})/;

/** The lines of `text` that are an AI attribution line, trimmed, in order. Only a line that starts with one counts. With
 *  `skipFences` (a markdown body), a closed fenced code block is skipped so a body that documents the rule does not trip
 *  it; an unclosed fence skips nothing. A commit message is not markdown: git reads its trailers through any fence. */
export const attributionLines = (text: string, opts: { skipFences?: boolean } = {}): string[] => {
  const skipFences = opts.skipFences ?? true;
  const found: string[] = [];
  let fenced: string[] | null = null;
  let fence = '';
  for (const line of text.split('\n').map((l) => l.trim())) {
    const marker = skipFences ? FENCE.exec(line)?.[1] : undefined;
    if (marker && fenced === null) {
      fenced = [];
      fence = marker;
    } else if (marker && marker.startsWith(fence)) fenced = null;
    else if (ATTRIBUTION_LINE.some((re) => re.test(line))) (fenced ?? found).push(line);
  }
  return fenced ? [...found, ...fenced] : found;
};

/** The settings a campaign session needs so the harness asks for neither attribution line. */
export const BLANK_ATTRIBUTION = { attribution: { commit: '', pr: '' } } as const;

/**
 * The attribution lines Claude Code still asks for under a chain of settings files, highest precedence first (a
 * missing or unreadable file is null). The first file that sets `attribution` decides both lines, each on unless it is
 * the empty string; a file setting only the deprecated `includeCoAuthoredBy: false` turns both off. Read this way, a
 * chain that splits `commit` and `pr` across files reports a line on even if the harness merged them, so the doctor
 * warns rather than misses.
 */
export const attributionLinesOn = (chain: Array<Record<string, unknown> | null>): Array<'commit' | 'pr'> => {
  const decides = chain.find((s) => s !== null && (s.attribution !== undefined || s.includeCoAuthoredBy !== undefined));
  if (decides?.attribution !== undefined) {
    const set = (typeof decides.attribution === 'object' && decides.attribution !== null ? decides.attribution : {}) as Record<string, unknown>;
    return (['commit', 'pr'] as const).filter((line) => set[line] !== '');
  }
  return decides?.includeCoAuthoredBy === false ? [] : ['commit', 'pr'];
};
