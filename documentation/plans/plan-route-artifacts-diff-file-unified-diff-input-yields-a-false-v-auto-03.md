---
type: plan
summary: "Plan for issue 2625: route-artifacts --diff-file refuses a unified diff with a usage error naming --name-only instead of a false V-AUTO-03"
status: archived
outcome: implemented
review_trigger: "on issue-close #2625"
created: 2026-12-20
last_updated: 2026-12-20
related: []
---

# Plan: issue 2625

## Objective
`scripts/route-artifacts.ts --phase pr --diff-file` takes one changed path per line (`gh pr diff <P> --name-only`). A raw unified diff makes every line a "path" and yields a false, unwaivable `V-AUTO-03`. Option 1 of the issue: detect unified-diff input (a `diff --git ` or `+++ ` line) in the CLI and fail with a usage error (exit 2) naming `--name-only`; state the input format in the usage text and in the playbook steps that call it. Refuse rather than parse: one input format, no second parser (`V-KISS-01`).

## Touch-Paths
- `scripts/route-artifacts.ts`
- `scripts/lib/route-artifacts.ts`
- `scripts/lib/route-artifacts.test.ts`
- `src/references/audit-modules/25-staged-artifact-carry-audit.md`
- `src/references/phase-review.md`

plus all generated dist trees per `scripts/lib/build/targets.ts`

## Documentation Impact
`25-staged-artifact-carry-audit.md` (the `--diff-file <changed files>` placeholder) and `phase-review.md` (V-AUTO-03 line) name `gh pr diff <P> --name-only`.

## Task Steps
1. Red-first tests in `route-artifacts.test.ts` for a pure `looksLikeUnifiedDiff(lines)` (true on `diff --git a/x b/x` and `+++ b/x`, false on a plain path list, false on a path that merely contains `diff`) and a CLI case: unified-diff file with `--phase pr` exits 2, stderr contains `--name-only`, stderr does not contain `V-AUTO-03`. **AC**: `bun test scripts/lib/route-artifacts.test.ts` passes these cases.
2. Add `looksLikeUnifiedDiff` to `scripts/lib/route-artifacts.ts`; in `route-artifacts.ts` call it on the read lines before `checkRouteArtifacts` and exit 2 with a usage message. Update the usage string to `[--diff-file <path: one changed path per line, gh pr diff <P> --name-only>]`. **AC**: usage text contains `--name-only`.
3. Update the two docs. **AC**: `grep -c -- "--name-only" src/references/audit-modules/25-staged-artifact-carry-audit.md src/references/phase-review.md` >= 1 each.

## TDD Test List
- looksLikeUnifiedDiff: `diff --git` header, `+++ ` line, plain path list, path containing "diff"
- CLI: unified diff -> exit 2 + `--name-only`; name-only list with target present -> exit 0; target absent -> exit 1 V-AUTO-03 (unchanged)

## Quality Gate
Quick track. Pareto: gain 4, effort 2, priority 36 (>= 30). Sweep scope: `src/references/**`, no exemptions, for any `--diff-file` of route-artifacts lacking the format.
