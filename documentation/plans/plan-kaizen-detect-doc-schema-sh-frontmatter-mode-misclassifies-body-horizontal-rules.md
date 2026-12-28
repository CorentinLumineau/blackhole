---
type: plan
summary: "Frontmatter detection requires the opening delimiter on the first line"
status: archived
review_trigger: "on issue-close #3895"
created: 2026-12-28
last_updated: 2026-12-28
issue: "#3895"
outcome: implemented
track: quick
supersedes_adr: null
---

# Plan - Issue #3895

## Objective
`detect-doc-schema.sh` in frontmatter mode reads only a real frontmatter block, never the text between two horizontal rules of the body.

## Root cause
`detect_frontmatter` takes the first two `---` lines of the file, wherever they are. Frontmatter exists only when the first one is line 1.

## Design decisions
- **Answer `ambiguous`** when the first delimiter is not on line 1, the answer the script already gives for a file without frontmatter.
- **The header contract of the script** says "first pair of `---` lines"; it is corrected with the code.
- **A byte order mark** before the first delimiter keeps the answer `ambiguous`, as today.
- **Line ends stay as they are**: the delimiter pattern already accepts trailing white space, a carriage return included.

## Touch-Paths
- `scripts/detect-doc-schema.sh`
- `scripts/detect-doc-schema.test.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
None: the output values and their meaning do not change.

## Issue acceptance criteria, red tests and mutations
In `scripts/detect-doc-schema.test.ts`.

| # | criterion | red test | mutation it must kill |
|---|---|---|---|
| 1 | Horizontal rules are not frontmatter | the file of the issue, no frontmatter and two rules around `scope:` and `title:` lines, gives `schema=ambiguous` | drop the line check |
| 2 | Real frontmatter is still read | a file with frontmatter on line 1 and rules in its body keeps its schema | compare with the last delimiter |

## Task Breakdown
- [ ] **Failing test**: row 1; row 2 guards the present behaviour. — **AC**: row 1 fails on the base commit.
- [ ] **Script**: check that the first delimiter is line 1. — **AC**: both rows and the existing cases pass.
- [ ] **Generated copies**: `bun run build`. — **AC**: a second build changes nothing.

## Execution Strategy & Stop Conditions
- If a caller relies on frontmatter that starts below line 1, stop and list it.

## Rollback
Revert the pull request.
