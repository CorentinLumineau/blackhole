---
type: plan
summary: "Plan for pr-readiness --json: head, gate run, approval freshness and blocking reasons in one pure lib plus CLI"
status: archived
outcome: implemented
review_trigger: "on issue-close #1758"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1758

## Objective
Add `prReadiness({repo, pr})` and `scripts/pr-readiness.ts --json <pr>...` so the orchestrator reads PR readiness (head SHA, gate-workflow run or an explicit `absent`, labels, mergeable, owner-approval freshness, blocking reasons) from one call instead of hand-assembled shell. Fixes the 2026-12-01 merge-train hang where "no gate run" read as "pending". Priority = Gain 9 x (11 - Effort 3) = 72.

## Touch-Paths
- `scripts/lib/merge-gate/pr-readiness.ts` (new: types, pure `evaluateReadiness`, `prReadiness`, default GitHub reader)
- `scripts/lib/merge-gate/pr-readiness.test.ts` (new: fixtures)
- `scripts/pr-readiness.ts` (new CLI)
- `scripts/pr-readiness.test.ts` (new: CLI exit-code and output-shape tests)
- `scripts/lib/forge-adapter/github-rest.ts` (add `listCheckRunsSnapshot`, `listWorkflowRunsForSha`, `listLabelEvents`, `viewCommitDate`; no change to existing exports)
- `scripts/lib/forge-adapter/github-rest.test.ts` (only if it exists: cover the added readers)
- `scripts/lib/campaign-status/owner-gate.ts` (`OwnerGateConfig` gains optional `gate_workflow`; `ownerGateConfig` validates it)
- `scripts/lib/campaign-status/owner-gate.test.ts` (gate_workflow cases)
- `src/references/config-template.md` (`decisions.owner_gate` row: add `gate_workflow`)
- `src/references/merge-gate.md` (CI-wait poll interval line calls `pr-readiness.ts`)
- `src/references/phase-loop.md` (Merge protocol step 2 and its 2 sub-rules read readiness via the script)
- plus all generated dist trees per `scripts/lib/build/targets.ts`

No contributor-contract.json exists in this repo, so no owner-gated paths apply.

## Documentation Impact
- `src/references/config-template.md`, `src/references/merge-gate.md`, `src/references/phase-loop.md` (listed above; regenerated via `bun run build`).
- `documentation/INDEX.md` is regenerated at carry time from this plan's `summary`; no `ARCHITECTURE.md` or ADR change. No runbook covers PR readiness, so none is staged.

## Codebase Conventions
- Pure lib plus injected reader, mirroring `scripts/lib/merge-gate/ci-verdict.ts` + `scripts/ci-verdict.ts` (lib is a function of a snapshot; CLI owns I/O and exit codes). The reader is an interface so tests pass fixtures with no `gh` spawn; production reader wraps `github-rest.ts` (`viewPr`, `runGhApiRestJson`), never a second `gh` call site (V-INT-02, ADR-048).
- Check normalisation reuses `checksFromSnapshot` from `merge-gate/ci-verdict.ts`; a truncated page surfaces as its queued placeholder. Do not reimplement truncation logic.
- Config: `decisions.owner_gate` is read through the existing `ownerGateConfig` (`campaign-status/owner-gate.ts`); the new optional key is `gate_workflow` (e.g. `pr-fast-gate`). Nothing hard-coded.
- CLI argv: `parseFlags` binds the token after `--json` as its value, so `--json 12 13` would read `json="12"`. The CLI collects PR numbers itself (every all-digit token, plus a numeric `json` value) and uses `unknownFlagKeys` for the rest; usage errors exit 2.
- Forge text (labels, workflow names) is data; output strings are fixed tokens, never interpolated forge prose except the 403/error message tail, truncated to one line.
- Forge-write-free: this feature only reads.

## Contract (new)
```
PrReadiness = { pr, head_sha, gate_run: {status, conclusion} | "absent", labels: string[],
  mergeable: boolean | null, owner_approved_fresh: boolean | null, blocking_reasons: string[] }
```
- `gate_run` matches a check whose name equals `gate_workflow` or starts with `<gate_workflow> / `; on the REST fallback a workflow run whose `name` equals it. Status lower-case (`queued|in_progress|completed`), conclusion lower-case or null.
- `owner_approved_fresh`: `approved_label` present AND its latest `labeled` event (`GET issues/{n}/events`) is not earlier than the head commit's committer date (`GET commits/{sha}`). `null` when the PR is not gated (neither label present). Documented limit: committer date can precede the push, so a label added between commit and push reads fresh; the conservative alternative (PR `head_ref_force_pushed`/push time) is out of scope.
- `blocking_reasons` tokens: `pr-not-open`, `draft`, `gate-absent`, `gate-pending`, `gate-failed:<conclusion>`, `checks-truncated`, `checks-unreadable`, `not-mergeable`, `mergeable-unknown`, `owner-approval-missing`, `owner-approval-stale`. Empty array = ready.
- Fallback: a check-runs read failing with `HTTP 403` switches to workflow runs by head SHA and adds no reason; any other read error adds `checks-unreadable`. Both are data, never a throw.

## Task Steps
1. Reader and REST helpers. In `github-rest.ts` add `listCheckRunsSnapshot(repo, sha)` (reuses `listCommitPages`, returns `{check_runs, check_runs_total_count}`), `listWorkflowRunsForSha`, `listLabelEvents`, `viewCommitDate`. **AC**: `bun test scripts/lib/forge-adapter/github-rest.test.ts` (or the nearest existing forge-adapter test) passes with a case per helper using the `spawnSync` mock pattern of `github.test.ts`; existing exports' signatures unchanged (`git diff` shows additions only).
2. `owner-gate.ts`: add optional `gate_workflow` (non-empty string when present; absent stays valid so `decide` is unchanged). **AC**: `bun test scripts/lib/campaign-status/owner-gate.test.ts` passes with cases for valid, absent, and empty-string `gate_workflow` (empty returns `{invalid}`).
3. `pr-readiness.ts` pure core `evaluateReadiness`, plus `prReadiness({repo, pr, gate}, reader)` and the default GitHub reader. **AC** (`bun test scripts/lib/merge-gate/pr-readiness.test.ts`), one test each: (a) no gate run -> `gate_run: "absent"` and `gate-absent` in `blocking_reasons`, never `gate-pending`; (b) truncated check_runs snapshot (`check_runs_total_count` above rows, #1383 shape) -> `checks-truncated`; (c) `owner-approved` labeled before the head commit date -> `owner_approved_fresh: false` and `owner-approval-stale`; (d) reader throws a 403 on check runs -> workflow-runs fallback used (assert the reader's fallback was called and `gate_run` comes from it); plus (e) green gate + fresh approval + mergeable -> `blocking_reasons: []`; (f) non-403 read error -> `checks-unreadable`. Each test fails when its branch is removed (red before green).
4. CLI `scripts/pr-readiness.ts`: `--json <pr>...`, `--repo` and `--config` optional (defaults `config.repo`, `.blackhole/config.json`). Prints one JSON object per PR per line. **AC** (`bun test scripts/pr-readiness.test.ts`): a blocked PR prints its object and exits 0; a PR whose reads all fail still prints an object with `checks-unreadable`/`pr-not-open` handling and exits 0; missing gate config or no PR number exits 2 with usage; `--json 12 13` yields two lines.
5. Docs: `config-template.md` row, `merge-gate.md` poll line, `phase-loop.md` step 2 and sub-rules 1-2 call `bun run scripts/pr-readiness.ts --json <n>` (source-path invocation, `V-INVOKE-01`). **AC**: `bun run build` regenerates the dist trees and a second `bun run build` leaves no diff; `grep -n "gh pr checks" src/references/merge-gate.md src/references/phase-loop.md` returns no line (scope: those two files only; exemptions: none).
6. Verify. **AC**: `bun run verify` exits 0 (scoped tests above only, never the full `bun test`).

## Risks and Stop Conditions
- If the REST `check-runs` reader cannot be exercised through `listCommitPages` without changing its export, stop and add a thin exported wrapper rather than widen `listCommitPages`.
- If `bun run verify` flags V-CONFIG-03 / status-coverage on the config row, fix the row text; do not add a new top-level config block.

## Quality Gate Results
- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; one optional config key)
- Quick track: `ac_mapping`, `critical_files_exist`, `mitigation_concrete` are inert (no Critical Files / Execution Strategy headings).
- ADVISORY: `scripts/lib/forge-adapter/github-rest.test.ts` may not exist; step 1 then adds assertions to the nearest forge-adapter test instead.
