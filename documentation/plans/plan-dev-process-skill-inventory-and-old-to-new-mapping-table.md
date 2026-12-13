---
type: plan
status: archived
outcome: implemented
summary: "Plan for the in-repo dev-process skill inventory and old-to-new mapping table (issue #2300, slice of #2118)"
review_trigger: "on issue-close #2300"
created: 2026-12-12
last_updated: 2026-12-12
---
# Plan - Issue #2300

## Objective
Create `documentation/reference/dev-process-skills.md`: the in-repo inventory of dev-process skills with one row per canonical skill (sources, action, plugin target), plus an explicit excluded list with reasons, linked from `documentation/INDEX.md`. Slice of #2118; edits in other repos, home-directory skill folders, Grok Bot skills and plugin release are out of scope.

## Touch-Paths
- `documentation/reference/dev-process-skills.md` (new)
- `documentation/INDEX.md`

## Documentation Impact
`documentation/INDEX.md` gains one row (carry-step reproduces it from the new doc's `summary`). No other companion docs: the doc is a standalone inventory. Search-before-write done: no existing doc covers skill inventory under `documentation/reference/`.

## Task Steps
1. Sweep the in-repo surfaces named by #2118 scope: `.claude/skills/` (blackhole, prj-create-release, prj-mercure-sync, shadcn), `skills/` (blackhole, shadcn), `.agents/build/`, and `src/` skill sources. Record each skill found as a sweep item.
2. Write the doc with frontmatter (`type: reference`, `status: current`, `summary`, `review_trigger: "on issue-close #2118"`, `created`, `last_updated`, `related`), then a table `| canonical skill | sources | action (move/merge/keep/delete) | plugin target |`, one row per canonical skill. Out-of-repo surfaces named in #2118 (monorepo `tools/antigravity-dispatch/`, `~/.claude*/skills`, Grok Bot skills) are listed as owner-task rows or excluded entries, not inspected.
3. Add an `## Excluded` list: every sweep item not in the table, with its reason (e.g. repo-maintenance skill, generated build output, out of scope per #2300).
4. Use generic wording only: no personal names, hostnames or secrets.
5. Add the INDEX row (`reference/dev-process-skills.md`, type reference, status current) in the `reference/` block of `documentation/INDEX.md`, alphabetical.

## Acceptance Criteria
- **AC1**: `test -f documentation/reference/dev-process-skills.md` and the table has one row per canonical skill with the four columns.
- **AC2**: every item from step 1's sweep (`ls .claude/skills skills` output plus `.agents/build` skills) appears in the table or the Excluded list with a reason (scope: those paths; no exemptions).
- **AC3**: `grep -iE 'corentin|lumineau|morphism' documentation/reference/dev-process-skills.md` returns nothing.
- **AC4**: `documentation/INDEX.md` contains a row for the doc and `bun run verify` passes (links check).

## Task Breakdown
- [ ] **Baseline**: run `bun run verify`. — **AC**: pass/fail quoted.
- [ ] **Sweep and write doc** (steps 1-4). — **AC**: AC1-AC3 greps/commands succeed.
- [ ] **INDEX row** (step 5). — **AC**: `grep -c 'reference/dev-process-skills.md' documentation/INDEX.md` returns 1.
- [ ] **Verify**: `bun run verify`. — **AC**: green, output quoted.

## Sprint Contract
One docs-only PR closing #2300 (`Closes #2300`, `Part of #2118`); no code changes, no #2118 closure.
