---
type: plan
summary: "[Kaizen] loop silent-catches"
status: archived
outcome: implemented
review_trigger: "on issue-close #2810"
created: 2026-12-22
last_updated: 2026-12-22
issue: "#2810"
track: quick
supersedes_adr: null
adopted_pr: 2811
---

# Plan - Issue #2810

## Objective
This plan is retroactive: it was written on 2026-12-23, after PR #2811 was implemented, and it describes the diff of that pull request rather than a plan that preceded it.

This is one attempt of the `silent-catches` improvement loop. Six forge reads turned a failed call into "nothing there", so the operator saw another reason or none. The pull request makes each one name the cause, in its existing reason or note where there is one and on stderr where the reader returns null. The same proposals are still refused and the same merges still held.

The issue allows three attempts. The pull request body closes the issue (`Closes #2810`). The issue text gives 154 as the count left by the previous run, and this attempt records 153 before and 147 after.

## Touch-Paths
- `scripts/ci-diagnosis.ts`
- `scripts/ci-diagnosis.test.ts`
- `scripts/lib/error-line.ts`
- `scripts/lib/backlog-hygiene.ts`
- `scripts/lib/backlog-hygiene.test.ts`
- `scripts/lib/campaign-status/forge.ts`
- `scripts/lib/campaign-status/forge.test.ts`
- `scripts/lib/forge-adapter/merge-settings.ts`
- `scripts/lib/forge-adapter/merge-settings.test.ts`
- `scripts/lib/forge-adapter/pr-landing.ts`
- `scripts/lib/forge-adapter/pr-landing.test.ts`
- `scripts/lib/native-stack.ts`
- `scripts/lib/native-stack.test.ts`
- `.blackhole/metrics/silent-catches.jsonl`

Generated copies of the changed scripts:
- `.cursor/scripts/**/*.ts`
- `codex-skills/scripts/**/*.ts`
- `plugins/*/scripts/**/*.ts`

## Documentation Impact
None — only operator diagnostics change. A search of `documentation/`, `src/` and `README.md` for "merge settings unreadable", "step-log fallback" and "could not be re-read" returned no match.

## Issue acceptance criteria
- Every attempt has a ledger line in `.blackhole/metrics/silent-catches.jsonl`: no test; the line for this attempt is in the diff (step 5).
- `improvement-loop-verify.ts` exits 0 on the pull request: no test in the pull request, so it is listed as step 6.

## Task Steps
1. Add `scripts/lib/error-line.ts` with `errorLine`, which puts a caught error on one line of at most 200 characters. **AC**: the six changed readers use it. The diff adds no spec of its own for it.
2. In `scripts/lib/backlog-hygiene.ts`, keep the read error of a cited PR (`citedPrError`) and report "could not be read" instead of "is not merged". **AC**: the spec shows the refusal carries the read error and the PR is read once.
3. In `scripts/lib/campaign-status/forge.ts`, `forge-adapter/merge-settings.ts` and `forge-adapter/pr-landing.ts`, write one stderr line with the error before returning null. **AC**: their specs assert the fallback value is unchanged and the error reaches stderr.
4. In `scripts/lib/native-stack.ts` and `scripts/ci-diagnosis.ts`, add the cause to the membership re-read reason and to the step-log fallback note, telling a failed call from an empty log. **AC**: their specs assert the cause appears.
5. Add the attempt line to `.blackhole/metrics/silent-catches.jsonl` and regenerate the script copies. **AC**: the line records `before` 153, `after` 147 and verdict `kept`.
6. Run `improvement-loop-verify.ts` on the pull request. **AC**: it exits 0.

The pull request body reports the six specs and `bun run verify` passing, eight one-line reversions each failing a test, and the loop attempt kept; the full suite and e2e are left to CI. Those runs, and `improvement-loop-verify.ts`, were not run while writing this plan.

## Quality Gate Results
Checked on 2026-12-23, after implementation.

- touch_paths_declared: PASS (path comparison: all 63 paths of the pull request diff match an entry above)
- schema_baseline: PASS (judged by hand: no database or API schema change)
- ac_mapping: PASS (`plan-quality-gate.ts`; it reads `## Task Breakdown`, which a quick plan does not have, so the check had nothing to test)
- critical_files_exist: PASS (`plan-quality-gate.ts`; no `## Critical Files` section, nothing to test)
- mitigation_concrete: PASS (`plan-quality-gate.ts`; no stop-conditions section, nothing to test)
- ADVISORY: plan exceeds max_files
- ADVISORY: plan exceeds max_domains
