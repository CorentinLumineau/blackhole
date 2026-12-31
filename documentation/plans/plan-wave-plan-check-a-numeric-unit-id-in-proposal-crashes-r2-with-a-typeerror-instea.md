---
type: plan
summary: "wave-plan check refuses a --proposal unit whose id is not a repo#N string with exit 2, instead of crashing in R2"
status: archived
outcome: implemented
review_trigger: "on issue-close #4136"
created: 2026-12-31
last_updated: 2026-12-31
issue: "#4136"
track: quick
---

# Plan - Issue #4136

## Objective
`wave-plan.ts check --proposal` exits 2 with its usage line, and writes no receipt, when any unit has no
well-formed string `id`. Today a numeric id throws `TypeError: id.startsWith is not a function` in
`checkR2DrainFirst` and exits 1, which this command uses for a refused proposal.

**Accepted id shape** (the issue writes `owner/repo#N`): a non-empty repo part, a final `#`, then digits,
i.e. `/^.+#\d+$/`. A literal two-segment pattern would refuse ids that `plan` itself emits, all built in
`loadInput` of `scripts/wave-plan.ts`:
- GitLab nested groups: `group/sub/repo#N`;
- no `config.repo`: the bare directory name, `name#N`;
- two campaign dirs sharing a repo name: `<base>@<absolute dir>#N`.

Consumers split on the last `#` (`sizeContext`, `buildSizedUnit`), which this shape matches. A well-formed id
that names no candidate stays a rule refusal (exit 1), as today. No existing predicate fits (`V-INT-02`):
`CROSS_REPO_REF` in `scripts/migrate-ledger-schema.ts` is local and stricter.

## Touch-Paths
- `scripts/wave-plan.ts`
- `scripts/wave-plan.test.ts`
- `scripts/lib/wave-plan-rules.ts`
- `scripts/lib/wave-plan.ts`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

The review of the first version found that a string `chain` (as in the issue's own example) and a
malformed `actions` or `skips` list crash the same way. The check is therefore one guard, `isProposal`,
beside the `Proposal` type; `checkMain` calls it before any rule runs. The rules themselves do not change.

## Documentation Impact
None — the CLI's contract (exit 2 on bad input) and its usage line do not change.

## Task Breakdown
- [ ] **TDD Baseline Verification**: before editing, run the existing `wave-plan check` tests only, through `with-test-lock` (full suites are left to CI). — **AC**: pass/fail counts of that run quoted in the completion evidence.
- [ ] **Write Failing Tests**: in `scripts/wave-plan.test.ts`, add one test inside `describe('wave-plan check')`, directly after the test `a missing or malformed --proposal file exits 2 cleanly, ...`. For each of the units `{ id: 4047, step: 'plan', chain: ['plan'] }`, `null`, `'o/a#1'` (not an object) and `{ id: 'o/a' }`, assert exit 2, empty stdout, `--proposal needs` and `Usage:` (case as printed by `USAGE`) in stderr, and no `wave-receipt.json`. In the same test assert that `repo#1` (no slash) and `group/sub/repo#1` are not refused as usage errors (exit code 1, a rule refusal, against the `drain` campaign). — **AC**: the new test fails on the unfixed source because the malformed cases do not exit 2.
- [ ] **Implement Minimal Logic**: in `checkMain`, add the guard `isProposal` beside the `Proposal` type in `scripts/lib/wave-plan-rules.ts`, reusing `isRecord` (`scripts/lib/decision-journal/schema.ts`), and use it for the existing `--proposal needs {...}` refusal in `checkMain`, before `loadInput` maps `u.id`. Absent or null `chain`, `actions` and `skips` stay accepted. — **AC**: the new test passes; the refusal message keeps one copy.
- [ ] **Rebuild mirrors**: run `bun run build` (through `with-test-lock`) and commit the generated copies. — **AC**: `git status` is clean after the commit and a second build changes nothing.
- [ ] **Verify Integrity**: run the `wave-plan check` tests again and lint/typecheck the two changed files. — **AC**: results quoted; CI on the pushed head is the full-suite evidence.
- [ ] **Merge note (report only, never blocks)**: open PRs #4121 and #4122 (`antigravity/issue-4117`, `antigravity/issue-4118`) edit `checkMain`, `sizeContext` and this test file. After committing, run `git merge-tree --write-tree HEAD origin/antigravity/issue-4117` and the same for `issue-4118`. — **AC**: each result (clean or the conflicting file) is stated in the completion evidence.
