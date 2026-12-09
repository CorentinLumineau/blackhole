---
type: plan
summary: "Quick-track bugfix plan for issue #2098: exclude hyphenated issue-close #N prose from CLOSING in merged.ts and pr-lint.sh"
status: archived
outcome: implemented
review_trigger: "on issue-close #2098"
created: 2026-12-08
last_updated: 2026-12-08
related:
  - documentation/plans/plan-feat-review-per-closes-acceptance-criteria-audit-for-multi-issue-prs.md
  - documentation/plans/plan-review-trigger-grammar.md
---

# Plan - Issue #2098

## Objective
Guard the leading keyword boundary of both `CLOSING` (`scripts/lib/campaign-status/merged.ts:14`) and `closing_issues` (`scripts/pr-lint.sh:24`) against preceding hyphens and word characters (`A-Za-z0-9_-`) so quoting Blackhole's canonical `review_trigger` grammar (`"on issue-close #1626"`, defined in `scripts/lib/review-trigger-grammar.ts:9`) or hyphenated prose (`"pre-closes #4"`) inside a PR body is no longer misclassified as closing `#1626` or `#4`, while genuine standalone closing keywords (`Closes #2093`, `Closes #1, fixes #2`, `Closes #1 fixes #2`, `(closes #3)`, `Resolved: #14`) continue to match on both GNU `grep` (`ubuntu-latest`) and macOS BSD `grep` (`macmini`).

- **Verified root cause**:
  - `scripts/lib/campaign-status/merged.ts:14` defines `const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi;`, which `closedIssues(body)` (`:17-19`) evaluates and shares across `scripts/review-aggregate.ts:716`, `scripts/lib/group-closes.ts:16`, `scripts/lib/forge-sync.ts:114,129,306`, `scripts/lib/claim-release.ts:18`, `scripts/lib/forge-adapter/claim.ts:25`, and `scripts/lib/campaign-status/forge.ts:46`. Because JS regex `\b` treats `-` as a non-word character, `issue-close #1626` matches right after the hyphen, causing `closedIssues()` and `review-aggregate.ts:716` to treat `#1626` as a closed member of a multi-issue batch PR.
  - `scripts/pr-lint.sh:24` uses `grep -oiE '\b(close[sd]?|fix(es|ed)?|resolve[sd]?):? +#[0-9]+'` with the same `\b` defect, causing `V-GIT-01` (`scripts/pr-lint.sh:29-60`) to count `#1626` in `closing_issues`, run `READY_LABEL` checks against `#1626`, and trigger `scripts/lib/group-closes.ts` commit-set mismatch errors when `closing > 1`.
- **Design choice & rejected alternative**:
  - Replace `\b` with `(?:^|[^A-Za-z0-9_-])` in `merged.ts:14` (keeping `(\d+)` as capture group `1` so `closedIssues` and all consumers stay untouched) and `(^|[^A-Za-z0-9_-])` in `pr-lint.sh:24` paired with the existing `| grep -oE '[0-9]+$'` (portable POSIX ERE on both BSD `grep` and GNU `grep`, which lack lookbehind and `\b`-excluding-`-`). Using a JS lookbehind `(?<![A-Za-z0-9_-])` in `merged.ts` was rejected so both TypeScript and POSIX ERE share the exact same boundary class and matching semantics (`"Closes #1 fixes #2"` still matches twice because match 1 stops at `1`, leaving the space as the prefix for `" fixes #2"`).
- **Pareto**: Gain 5, Effort 2, Priority = `5 * (11 - 2) = 45` (`>= 30`, proceed).
- **Product Principles** (`documentation/reference/product-principles.md`, `rulings_revision: 9`): `0` conflicts (`ruling_conflicts: []`).

## Touch-Paths
- `scripts/lib/campaign-status/merged.ts`, plus all generated dist trees per `scripts/lib/build/targets.ts`
- `scripts/lib/campaign-status/merged.test.ts`
- `scripts/pr-lint.sh`
- `scripts/pr-lint.test.ts`

## Documentation Impact
- `docs_impact: false`: no `src/` or `documentation/reference/` prose edits are needed.
- **Generated dist mirrors (`scripts/lib/build/targets.ts`)**: `scripts/lib/campaign-status/merged.ts` is part of `runtimeScriptClosure(listRuntimeScriptEntrypoints())` (`scripts/lib/build/claude-plugin-runtime.ts` / `antigravity-plugin-runtime.ts`), so `bun run build` regenerates `plugins/blackhole/scripts/lib/campaign-status/merged.ts` and `plugins/blackhole-claude/scripts/lib/campaign-status/merged.ts`. `scripts/pr-lint.sh` is not in the runtime closure and is not mirrored under `plugins/`.
- **Durable plan staging**: staged at `.blackhole/staged/2098/plan-discovery-closing-regex-matches-hyphenated-issue-close-n-in-review-trigger-prose.md` (with `manifest.json`) for `implementer` carry into `documentation/plans/plan-discovery-closing-regex-matches-hyphenated-issue-close-n-in-review-trigger-prose.md` and automatic `documentation/INDEX.md` regeneration (`scripts/detect-doc-schema.sh index documentation/INDEX.md` returned `schema=blackhole`).
- **Search-before-write**: `scripts/doc-related.ts` returned `duplicate_plan: null` and surfaced `documentation/plans/plan-feat-review-per-closes-acceptance-criteria-audit-for-multi-issue-prs.md` and `documentation/plans/plan-review-trigger-grammar.md` (both listed in `related:`).

## Task Steps
1. **T0 TDD Baseline & Root-Cause Decision Record (`V-FIX-01`)**:
   - Inspect `scripts/lib/campaign-status/merged.ts:12-19`, `scripts/lib/campaign-status/merged.test.ts:63-75`, `scripts/pr-lint.sh:22-26,61-65`, and `scripts/pr-lint.test.ts:88-111` in the clean implementer worktree.
   - Author the Root-Cause Decision Record (`Root cause identified` / `Alternatives considered` / `Why this fix`) before the first code edit (`task_type: bugfix`, `V-FIX-01`), append it to `findings-ledger.json` (`decision_records[]`, `kind: "root-cause"`), and carry it under `## Root-Cause Decision Record` in the PR body.
   - Check `MemAvailable >= 2000MB` and run the targeted baseline suite serially per `.blackhole/config.json` `resource_policy.testlock_carveout`:
     `bun test scripts/lib/campaign-status/merged.test.ts scripts/pr-lint.test.ts scripts/lib/group-closes.test.ts scripts/lib/forge-sync.test.ts scripts/lib/forge-adapter/claim.test.ts scripts/review-aggregate.test.ts`
     (Planner baseline recorded on `7cf7178f9`-identical `scripts/` tree: `merged.test.ts` `19 pass`, `pr-lint.test.ts` `9 pass`, `group-closes.test.ts` `6 pass`, `forge-sync.test.ts` `96 pass`, `claim.test.ts` `16 pass`, `review-aggregate.test.ts` `96 pass` -> `242 pass, 0 fail` across 6 files).
2. **T1 Write Failing Regression Tests (`V-TEST-01/02`, `V-TEST-11`)**:
   - In `scripts/lib/campaign-status/merged.test.ts` (`describe('closedIssues, the issues a PR body closes', ...)`), add regression assertions verifying:
     - `'review_trigger: "on issue-close #1626"\nCloses #2093'` returns `[2093]` (never `[1626, 2093]`).
     - `'on issue-close #1626'`, `'pre-closes #4'`, `'foo_closes #5'`, and `'recloses #6'` return `[]`.
     - `'Closes #1, fixes #2'`, `'Closes #1 fixes #2'`, `'Closes #1,fixes #2'`, `'(closes #3)'`, and `'- Closes #12'` continue to return their closing issue numbers.
   - In `scripts/pr-lint.test.ts`, add regression tests using the existing `lint` / `group` harness verifying:
     - `FAKE_BODY: 'review_trigger: "on issue-close #1626"\n\nCloses #7'` with `FAKE_COMMITS: ['fix: x\n\nCloses #7']` exits `0` (`pr-lint: OK`) rather than triggering a false batch `V-GIT-01: extra {#1626}` failure.
     - `FAKE_BODY: 'on issue-close #1626'` and `FAKE_BODY: 'pre-closes #4'` (with `FAKE_COMMITS: []`) exit `1` with `'no issue link'` instead of falsely accepting `#1626` or `#4` as a closing keyword.
     - `'Closes #1, fixes #2'` (commits `Closes #1`, `Closes #2`), `'Closes #1 fixes #2'` (commits `Closes #1`, `Closes #2`), and `'(closes #3)'` (with single commit `Closes #3`) exit `0`.
   - Run `bun test scripts/lib/campaign-status/merged.test.ts scripts/pr-lint.test.ts` and observe the new tests fail for the `\b` boundary defect before making any production edit (`V-TEST-11`).
3. **T2 Fix `CLOSING` in `merged.ts` and `closing_issues` Grep in `pr-lint.sh`**:
   - Update `scripts/lib/campaign-status/merged.ts:14` to:
     `const CLOSING = /(?:^|[^A-Za-z0-9_-])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi;`
     preserving capture group `1` (`(\d+)`) and updating the comment above it to explain why `\b` is insufficient for hyphenated identifiers such as `issue-close`. All shared callers (`scripts/review-aggregate.ts:716`, `scripts/lib/group-closes.ts:16`, `scripts/lib/forge-sync.ts`, `scripts/lib/claim-release.ts`, `scripts/lib/forge-adapter/claim.ts`, `scripts/lib/campaign-status/forge.ts`) benefit automatically (`V-INT-02`, `V-DRY-01`).
   - Update `scripts/pr-lint.sh:24` to POSIX ERE:
     `closing_issues=$(grep -oiE '(^|[^A-Za-z0-9_-])(close[sd]?|fix(es|ed)?|resolve[sd]?):? +#[0-9]+' <<<"$body" | grep -oE '[0-9]+$' | sort -un | paste -sd' ' - || true)`
     Verified compatible on macOS BSD `grep` (`macmini`) and GNU `grep` (`ubuntu-latest`). Leave out-of-scope siblings (`scripts/pr-lint.sh:62` `\brefs?`, `scripts/pr-lint.sh:63` stacked-PR bare `#N` warning, `scripts/lib/group-closes.ts:9` `\bpart of`, and `scripts/agent_claim.py:35` synced from `CorentinLumineau/monorepo`) untouched (`V-SCOPE-02`).
   - Re-run `bun test scripts/lib/campaign-status/merged.test.ts scripts/pr-lint.test.ts` and confirm all tests pass.
4. **T3 Rebuild Plugin Mirrors, Carry Staged Plan & Full Verification**:
   - Run `bun run build` in the worktree so `plugins/blackhole/scripts/lib/campaign-status/merged.ts` and `plugins/blackhole-claude/scripts/lib/campaign-status/merged.ts` stay synced with `scripts/lib/campaign-status/merged.ts` (required by `verify.yml`'s `Verify build is in sync` gate).
   - Run `bun run scripts/carry-staged-artifacts.ts --manifest <main-repo-root>/.blackhole/staged/2098/manifest.json --repo-root <worktree-abs> --staging-root <main-repo-root>` to carry the durable plan into `documentation/plans/plan-discovery-closing-regex-matches-hyphenated-issue-close-n-in-review-trigger-prose.md` and regenerate `documentation/INDEX.md`.
   - Serially (with `MemAvailable >= 2000MB`): run `bun run lint`, `bun run verify`, and `bun test`, confirming 0 failures, clean `git status --porcelain`, and `git diff --name-only origin/main..HEAD` limited to `## Touch-Paths` (+ compiled `plugins/` copies of `merged.ts` and carried plan/`documentation/INDEX.md`).
   - Open PR with `Closes #2098`, `## Root-Cause Decision Record`, `Reuse Check`, `Improvement Record`, `Carried Artifact: documentation/plans/plan-discovery-closing-regex-matches-hyphenated-issue-close-n-in-review-trigger-prose.md (new_file, from plan)`, and exact quoted command outputs.
