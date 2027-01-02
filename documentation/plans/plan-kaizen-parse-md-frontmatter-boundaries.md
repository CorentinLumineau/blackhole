---
type: plan
summary: "Fix parseMdFrontmatter empty-frontmatter and closing-fence boundary bugs (issue #4180)"
status: current
review_trigger: "on issue-close #4180"
created: 2027-01-02
last_updated: 2027-01-02
---

# Plan: Fix `parseMdFrontmatter` empty-frontmatter and closing-fence boundaries

Issue #4180. `parseMdFrontmatter` (`scripts/lib/build/content.ts`) had two boundary defects in its frontmatter regex (`/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/`):

1. Requiring `\r?\n---` forced a newline before the closing fence, so empty frontmatter (`---\n---`) either consumed body content up to the next horizontal rule `---` or failed to match and leaked both fences into `body`.
2. Leaving `\r?\n?` optional after the closing `---` without anchoring to end-of-line caused any line starting with `---` (such as `----`) inside frontmatter to split mid-frontmatter and leak raw YAML into `body`.

## Changes

1. Update `parseMdFrontmatter` in `scripts/lib/build/content.ts` to use `/^---\r?\n(?:([\s\S]*?)\r?\n)??---(?!-)[ \t]*(?:\r?\n)?([\s\S]*)$/` (lazy optional frontmatter block so empty frontmatter closes immediately before any later horizontal rule, negative lookahead `(?!-)` so `----` inside frontmatter does not split prematurely while `---# Plan` / `--- # end` still close at the first fence, and strict opening `^---\r?\n` so a `--- ` horizontal rule is not parsed as frontmatter) and return `{ frontmatter: match[1] ?? '', body: match[2] }`.
2. Add falsifiable unit tests in `scripts/build.test.ts` covering empty frontmatter with and without later horizontal rules, CRLF and EOF boundaries, `----` lines inside frontmatter, trailing horizontal whitespace on the closing fence, closing fences with trailing text (`---# Plan`, `--- # end`) followed by a later `---` rule, opening `--- ` non-frontmatter, and non-frontmatter inputs.
3. Rebuild compiled plugin mirrors (`bun run build`) and regenerate `documentation/INDEX.md` (`bun run scripts/generate-doc-index.ts --write`).
