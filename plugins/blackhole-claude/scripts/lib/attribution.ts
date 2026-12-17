// V-GITATTR-01: the AI attribution lines a campaign must never write into a commit message, PR body, PR comment or
// issue body. Claude Code's `attribution` setting injects the instruction to add them, a plugin cannot turn that
// setting off, and the model follows it over agent prose, so the review gate detects them instead.

const ATTRIBUTION_LINE = [/^(?:🤖\s*)?Generated with \[?Claude Code\b/i, /^Co-Authored-By:\s*Claude\b/i, /^Claude-Session:/i];

/** The lines of `text` that are an AI attribution line, trimmed, in order. A line only mentioning Claude Code is not. */
export const attributionLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => ATTRIBUTION_LINE.some((re) => re.test(line)));
