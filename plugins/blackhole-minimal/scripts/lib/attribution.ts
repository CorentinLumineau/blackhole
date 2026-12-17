// V-GITATTR-01: the AI attribution lines a campaign must never write into a commit message, PR body, PR comment or
// issue body. Claude Code's `attribution` setting injects the instruction to add them, a plugin cannot turn that
// setting off, and the model follows it over agent prose, so the review gate detects them instead.

const ATTRIBUTION_LINE = [/^(?:🤖\s*)?Generated with \[?Claude Code\b/i, /^Co-Authored-By:\s*Claude\b/i, /^Claude-Session:/i];

const FENCE = /^(`{3,}|~{3,})/;

/** The lines of `text` that are an AI attribution line, trimmed, in order. Only a line that starts with one counts, and
 *  a fenced code block is skipped, so a body that quotes or documents the rule does not trip it. */
export const attributionLines = (text: string): string[] => {
  const found: string[] = [];
  let fence: string | null = null;
  for (const line of text.split('\n').map((l) => l.trim())) {
    const marker = FENCE.exec(line)?.[1];
    if (marker && (fence === null || marker.startsWith(fence))) fence = fence === null ? marker : null;
    else if (fence === null && ATTRIBUTION_LINE.some((re) => re.test(line))) found.push(line);
  }
  return found;
};
