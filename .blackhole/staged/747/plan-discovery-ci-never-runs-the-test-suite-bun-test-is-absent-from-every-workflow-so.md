---
type: plan
status: current
review_trigger: "on release"
created: 2026-09-02
last_updated: 2026-09-02
related: [.github/workflows/verify.yml, src/references/phase-review.md, src/references/merge-gate.md]
---

# Plan - Issue #747

## Objective
Add `bun test` to `.github/workflows/verify.yml` so the ~1560-test suite runs on every push and
PR and a failing test blocks CI (and therefore the merge gate), then update `phase-review.md` /
`merge-gate.md` so CI's green signal is documented as already covering the suite. Dependency
(#746 / PR #751, red-main fix) is merged — main measured green at 2fe253e9 (1570 pass / 0 fail,
13.9s) — so the new step will not start red.

## Touch-Paths
- `.github/workflows/verify.yml`
- `src/references/phase-review.md`
- `src/references/merge-gate.md`
- plus all generated dist trees per `scripts/lib/build/targets.ts` (the two `src/references/*.md`
  edits are build sources; `verify.yml` itself is not a build source and is edited directly)

## [docs_governance.enabled] Documentation Impact
None — the AC's own documentation requirement ("`phase-review.md` / `merge-gate.md` state that
CI's green signal now includes the suite") is satisfied by the two Touch-Paths above; no
additional consumer/companion doc needs updating. Not a `documentation/`-tree change, so
`doc-governance.md` search-before-write/canonical-naming do not apply.

## Codebase Conventions
- **Workflow step style**: every existing `verify.yml` step under the `verify` job uses `run:
  bun run <script>` naming (`bun run build`, `bun run verify`, `bun run install:verify`) — the
  new step follows the same convention: `run: bun run test` (package.json `scripts.test` = `bun
  test`, confirmed at `package.json:14`), not a bare `bun test` invocation.
- **No new structural check**: `rg -l "verify.yml" scripts/ src/` returns only
  `src/references/hunt/ci.md` — no `scripts/checks/*.check.ts` or `facts.ts` export currently
  asserts on `verify.yml`'s step list, so this change needs no new check module, no new V-code
  row, and does not touch `scripts/lib/build/facts.ts` (V-INT-02: nothing to extend, nothing to
  duplicate).
- **Doc-prose cross-reference style**: existing cross-references between `merge-gate.md` and
  `phase-review.md`/`phase-loop.md` cite the mechanism by heading name (e.g. "C3 CI green —
  step 1") rather than restating it — the new CI-includes-tests note follows the same
  cite-don't-restate pattern (`V-DRY-01`).

## Critical Files
None — `.github/workflows/verify.yml`, `phase-review.md`, and `merge-gate.md` are all in
Touch-Paths (none is a pre-existing sensitive touchpoint like an auth/db config outside the
edited set).

## Execution Strategy & Stop Conditions
- Add the new `Run test suite` step to `verify.yml` **between** "Install dependencies" and "Run
  build" (fail fast on a broken test before spending time on the build+verify+install:verify
  chain that follows it). If placing it there causes `bun run test` to fail on a currently-green
  `main` baseline (i.e. a test failure unrelated to this change surfaces), halt and re-verify the
  #746/PR #751 dependency actually merged into the branch this plan is built on — do not adjust
  or skip failing tests to force the step green.
- After editing the two `src/references/*.md` files, run `bun run build` and diff the regenerated
  dist trees against what's committed; if `git status --porcelain` is non-empty after `bun run
  build`, the sync-check step in `verify.yml` itself would fail in CI — commit the regenerated
  output in the same commit as the source edit (V-BUILD-01), never split across two commits.
- `bun run verify` runs 74 structural checks unrelated to the workflow YAML's own runtime
  behavior (it does not execute GitHub Actions). If `bun run verify` reports a failure after this
  change, it is not evidence the workflow change is wrong — it means the doc-prose edits broke an
  unrelated content-gate or citation check; re-read the specific failing check's output before
  assuming the fix is in `verify.yml`.
- The "deliberately broken test" AC is a manual trial, not a fixture landed in the repo (issue
  Scope explicitly excludes "changing any test"): locally flip one assertion in an existing spec,
  run `bun run test`, confirm non-zero exit + a printed failure, then revert the flip before
  committing. If `bun run test` exits 0 on a known-broken assertion, halt — the step is not
  wired correctly and must not be reported as satisfying the AC.

## Sprint Contract
Every task below carries its own `— **AC**:`; the blanket "all tests and linters pass" phrasing
applies only where a task has no narrower AC (none here — every task has one).

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run `bun run test` and `bun run verify` locally before
  touching any file, to confirm the pre-change baseline is green (per orchestrator's own
  1570/0/13.9s measurement at 2fe253e9, re-confirm on the implementer's actual branch head).
  — **AC**: baseline `bun run test` exit code 0, pass/fail counts quoted in the completion
  evidence; baseline `bun run verify` exit code 0.
- [ ] **Add `bun run test` step to `verify.yml`**: Insert a `Run test suite` step (`run: bun run
  test`) into the `verify` job, positioned between "Install dependencies" and "Run build".
  — **AC**: `grep -A1 "name: Run test suite" .github/workflows/verify.yml` shows `run: bun run
  test`; the step appears after "Install dependencies" and before "Run build" in file order
  (`grep -n "name:" .github/workflows/verify.yml` shows the three names in that sequence).
- [ ] **Manual broken-test trial**: Temporarily flip one assertion in any existing `*.test.ts`
  spec, run `bun run test`, capture the non-zero exit and failure output, then revert the flip.
  — **AC**: captured terminal output showing a non-zero exit code and a named failing test,
  followed by `git diff --stat` showing zero net changes to the flipped test file after revert.
- [ ] **Record runtime impact**: Run `bun run test` once more on the final (test-step-added,
  revert-confirmed) tree and record wall-clock time and pass count in the PR description.
  — **AC**: PR description contains a line of the shape "`bun test`: N pass / 0 fail in Ts" with
  N and T taken from the actual command output, not copied from the issue body's estimate.
- [ ] **Update `phase-review.md`**: Add one sentence to `## Gating` (after the severity table)
  stating CI green now includes the full `bun test` suite, so reviewers may keep citing CI
  instead of running tests locally.
  — **AC**: `grep -i "bun test" src/references/phase-review.md` matches at least one line under
  `## Gating`.
- [ ] **Update `merge-gate.md`**: Add one sentence to `## CI-wait poller contract` stating the
  polled CI run now includes `bun test`, so C3 ("CI green") already covers the suite.
  — **AC**: `grep -i "bun test" src/references/merge-gate.md` matches at least one line under
  `## CI-wait poller contract`.
- [ ] **Rebuild dist trees**: Run `bun run build` after the two doc edits above.
  — **AC**: `git status --porcelain` after the build is either empty (already in sync) or shows
  only the regenerated dist-tree files for `phase-review.md`/`merge-gate.md`'s compiled targets
  (per `scripts/lib/build/targets.ts`) plus the two source edits — nothing else.
- [ ] **Full verify + full test pass**: Run `bun run verify` and `bun run test` on the final
  tree (source + regenerated dist, all committed).
  — **AC**: `bun run verify` exit code 0 (74/74); `bun run test` exit code 0 with the same or
  higher pass count as the baseline task's measurement.

## AC → Task Mapping
| Issue AC | Task | Verification command |
|---|---|---|
| Full suite runs in CI on every PR, failing test blocks merge gate | Add `bun run test` step | `grep -n "name:" .github/workflows/verify.yml` (ordering); merge gate already treats any failed required check as non-green — no `merge-gate.md` code change needed for the blocking behavior itself, only the doc-prose update task below |
| Deliberately broken test shown to fail the workflow | Manual broken-test trial | captured `bun run test` non-zero exit + failing test name, `git diff --stat` clean after revert |
| `phase-review.md` / `merge-gate.md` state CI green includes the suite | Update `phase-review.md` / Update `merge-gate.md` | `grep -i "bun test" src/references/phase-review.md` and `src/references/merge-gate.md` |
| Runtime impact measured and recorded | Record runtime impact | PR description line with actual N pass / T seconds |

## References
- Issue: #747 (dependency #746 / PR #751, merged — main green 1570/0/13.9s at 2fe253e9)
- `.github/workflows/verify.yml`, `.github/workflows/release.yml` (release.yml is out of this
  issue's declared Scope — not touched)
- `package.json` `scripts.test` = `bun test` (line 14)
