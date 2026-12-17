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
