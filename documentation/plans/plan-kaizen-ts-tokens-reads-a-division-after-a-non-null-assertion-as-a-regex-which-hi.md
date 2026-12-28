---
type: plan
summary: "The shared TypeScript tokenizer tells a division from a regex after a parenthesis and after a non-null assertion, and an unclosed quote no longer hides the next lines"
status: archived
outcome: implemented
review_trigger: "on issue-close #3907"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3907"
track: quick
supersedes_adr: null
related: []
adopted_pr: null
---

# Plan - Issue #3907

## Objective
The checks that read TypeScript through `scripts/lib/ts-tokens.ts` see every line of code after a division by a non-null operand, after a regex that starts a statement, and after an unclosed quote.

## Root cause
`canStartRegex` decides from the previous token alone. `)`, `!` and a keyword each stand for two things there: a condition or an operand, a non-null assertion or a negation, a keyword or a property name. `STRING_RE` then turns a wrong guess into lost lines, because it accepts raw newlines.

## Touch-Paths
- `scripts/lib/ts-tokens.ts`
- `scripts/lib/ts-tokens.test.ts`

## Documentation Impact
None.

## Approach
- `OperandTracker` replaces `canStartRegex`. It holds whether the last token closes an operand:
  - `)` does, unless its `(` follows `if`, `while`, `for`, `for await` or `with`;
  - `!` does when an operand ends before it on the same line;
  - a keyword after a single `.` is a property and does; after a spread (`...`) it is a keyword;
  - a name after `#` is a private name and does, whatever it is.
- `IDENT_RE` accepts letters outside ASCII, so `préfor(a)` holds no `for`.
- `default` joins the keywords before a regex, since `export default !/x/` would otherwise be read as an assertion.
- `STRING_RE` stops at a raw newline and takes `\` with a following LF or CRLF as a line continuation.

## Acceptance Criteria
- #3907.1: a `/` after a postfix `!` is a division, and the next line stays visible - test: `scripts/lib/ts-tokens.test.ts::keeps the line after a division by a non-null operand and after a regex statement`
- #3907.2: a string ends at a raw newline, and a line continuation is accepted - test: `scripts/lib/ts-tokens.test.ts::ends a string at a raw newline and accepts a line continuation`
- #3907.3: a `/` after `)` is a regex only when the matching `(` follows `if`, `while`, `for` or `with` - test: `scripts/lib/ts-tokens.test.ts::what a slash means after`

## Task Breakdown
- [ ] **T1 Failing tests** - **AC**: the rows for the two failure scenarios of the issue fail on the base commit.
- [ ] **T2 Tokenizer** - **AC**: #3907.1 to #3907.3; the tokens of every tracked `.ts`, `.js` and `.mjs` file stay the same, and the regex literals found are those the TypeScript parser finds.

## Rollback
Revert the pull request.

## Sprint Contract
Done when CI is green on the head and an independent review found no open blocker.
