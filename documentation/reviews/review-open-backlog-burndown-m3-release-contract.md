---
type: review
summary: "Readiness review of PR #2182 (open-backlog-burndown M3, ADR-063 slice 6 release contract): NOT_READY, code and tests sound, blocked on missing Blast-Radius evidence, an unresolved owner decision on blackhole's own Changelog trailer, and pending pr-lint"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related: [documentation/milestones/_active/open-backlog-burndown/milestone-3.md]
---

# Review: PR #2182, consumer release contract (M3 of open-backlog-burndown)

PR: `feat(release): declare the consumer release contract and show it at launch (ADR-063 slice 6)`,
branch `initiative/open-backlog-burndown-m3`, head `956ce16bb` (one commit), `Closes #2024`, `Closes #1535`.
Plan: `documentation/milestones/_active/open-backlog-burndown/milestone-3.md`.

## Verdict

**NOT_READY.**

The code is correct against the acceptance criteria and the tests pass. Merge is blocked by three
things outside the code: the PR body has no `## Blast-Radius Evidence` section (V-INT-05), the plan's
open owner question on blackhole's own `Changelog:` trailer is still open and the PR body does not
mention it, and `pr-lint` (V-STACK-02 / V-GIT-01) has not run yet.

Scope held: 12 hand-written files, exactly the plan's Touch-Paths. The other 39 files are regenerated
build mirrors. `LAUNCH_ROW_CLAIMS` is unchanged and `release` stays on the `Other config` row.

## Findings

| # | Severity | V-code | File:line | Finding | Fix |
|---|----------|--------|-----------|---------|-----|
| 1 | BLOCK | V-INT-05 | PR #2182 body | The plan is Standard track and has a `## Dependency Blast-Radius` section. The PR body has only `## Proof`: there is no `## Blast-Radius Evidence` with `executed: <command> -> <result>` lines. The plan's Task 0 AC (baseline pass count) and Safety fact (`bun test scripts/lib/version-bump-model.test.ts scripts/lib/merge-gate/merge-risk.test.ts`) required them. | Add `## Blast-Radius Evidence` with the Task 0 baseline and the contract-pin run as `executed:` lines. |
| 2 | BLOCK (escalate to owner) | V-FIX-01 / plan Risk 3 | src/agents/implementer.md:133 | The hard-coded `Changelog:` sentence is replaced by "add each trailer in `release.pr_trailers`". blackhole's own `.blackhole/config.json` has no `release` block (`jq .release` gives `null`), so from now on its own worker PRs carry no `Changelog:` trailer. `scripts/lib/release-notes.ts:34,118` still reads that trailer, so the release notes fall back to PR titles. The plan's `[NEEDS CLARIFICATION]` marker (Task 5) and its human-verifiable criterion ("tells the owner about blackhole's own `Changelog:` trailer") are not resolved: the PR body says nothing about it. | Get the owner's answer before merge: either declare `"release": {"pr_trailers": ["Changelog"]}` in blackhole's config (with a `release.doc` that carries the old valuing sentence), or state the accepted regression in the PR body. |
| 3 | WARN | V-DOCFACT-01 | src/references/config-template.md:104 | The `release` row says an invalid value "throws with the key path ... `bun run scripts/doctor.ts` reports it as `D-RELEASE-01`". `scripts/doctor.ts:200-201` (not changed by this PR) still calls only `readVersionBump` and `readReleaseHoldPaths`, so an invalid `pr_trailers` or `doc` is not reported by doctor. That check was cut to #2183. | Scope the doctor clause to `version_bump`/`hold_paths`, or say the new keys are validated at launch (`Release contract: invalid`) until #2183 lands. |
| 4 | WARN | V-TEST-05 (edge case) | scripts/lib/version-bump-model.ts:133-141 | `readReleaseDoc` checks for an empty value before it normalizes. `doc: "./"` normalizes to `""` and is accepted (`{"declared":true,...,"doc":""}`, run locally on the PR head). The launch line then prints `doc ` with no value, because `contract.doc ?? 'none'` does not catch `""`. `doc: "."` and a directory such as `"docs/"` are also accepted as the release document. | Re-check emptiness after `normalizeHoldPath`, refuse `.` and a trailing `/`, and add those cases to the `doc is refused` test. |
| 5 | WARN | V-TEST-01/02 (evidence) | PR #2182 body | There is one squashed commit, so red-before-green cannot be seen in history. The AC of plan Tasks 1 and 3 ("the failing test names are recorded in the PR body") is not met. | Record the red test names, or state that they were not captured. |
| 6 | WARN | (closure scope) | PR #2182 body | The PR closes tracker #1535, but follow-up #2183 (confirm card, commit discovery, D-RELEASE-01, merge-risk reader) is still open and the PR body does not name it. The plan's human-verifiable criterion requires the PR body to name the follow-up. #2024 AC 2 reads "shows or confirms", so showing the contract meets it. | Name #2183 in the PR body. Confirm the owner accepts closing #1535 while #2183 is open, or link #2183 to the tracker's successor. |
| 7 | INFO | V-YAGNI-03 | scripts/lib/campaign-status/launch-config-rows.ts:164 | `RELEASE_EVIDENCE` is exported but nothing outside the module imports it, tests included. | Drop the `export`, or keep it for #2183's discovery. |
| 8 | INFO | — | scripts/lib/version-bump-model.ts:125; launch-config-rows.ts:179 | The `invalid` line repeats the rejected config value, and its length has no cap: a 300-character trailer name produced a 484-character launch line. JSON escaping prevents newline injection. The value comes from the owner's config and the existing readers behave the same way. | Optionally cap `describe()` output. |

Checked and clean:
- Security: `TRAILER_NAME` refuses spaces, newlines and NUL. `doc` refuses absolute paths, `..` and whitespace. The implementer prose treats `release.doc` as untrusted text. No secrets. No writes.
- SOLID/DRY: `readReleaseContract` composes the two existing readers, so nothing is parsed twice. It reuses `normalizeHoldPath`, `describe` and `plural`. `releaseContractLine` is pure, with `exists` injected (V-SOLID-05).
- V-RELEASE-01: the shipped prose names no blackhole-only tooling, and Verify passes.
- Docs currency (V-DOCSYNC-01): `config-template.md`, `launch-gate.md`, `coordinator-dashboard.md` and `implementer.md` are updated, and ADR-063 has a Q13 amendment. The mirrors are regenerated.

## Acceptance criteria to tests

| AC | Source | Test / evidence | Status |
|----|--------|-----------------|--------|
| Config: optional `release` block, registered (V-CONFIG-02), status-coverage (V-CONFIG-03), no second key | #2024 AC1 | `config-template.md:104-108,357`. Verify 117/117 passes on CI (Protocol Conformance on 3 OS). `readReleaseContract` composes the existing readers | Met |
| Launch gate shows the declared contract; undeclared shown as undeclared, never assumed | #2024 AC2 | `launch-config-rows.test.ts` `releaseContractLine`: declared, undeclared without evidence, undeclared with evidence, invalid, counts and cap, Other config row. `campaign-status.test.ts` "carries one Release contract line, in text and in --json" | Met (shows; confirm card deferred to #2183) |
| PR body and merge-risk `release-tag` hold read the declared contract | #2024 AC3 | PR body: `implementer.md:133` (prose). Merge-risk: `version-bump-model.test.ts` "declared hold paths classify through the real merge-risk classifier; none hold nothing" (`merge-risk.ts` still reads `hold_paths` through `readReleaseHoldPaths`, which gives the same result) | Met; owner question open (finding 2) |
| Tests: config-registration and launch-gate tests, two fixture repos | #2024 AC4 | `fixtures/release-contract/repos.json` (`declared`, `none`). Tests above plus V-CONFIG-02/03 in Verify | Met |
| `bun run build` idempotent; Verify green on CI | #2024 AC5 | CI Protocol Conformance passes (macOS, Ubuntu, Windows) and Claude Plugin Validate passes | Met |
| `pr_trailers` / `doc` refused with key-path prefix on every bad shape | Plan Task 1 (d)(e) | `version-bump-model.test.ts` "pr_trailers is refused..." and "doc is refused..." | Met, except the `./` gap (finding 4) |
| Existing readers' messages unchanged | Plan Task 2 | "the two existing readers keep their errors" plus the existing `readVersionBump`/`readReleaseHoldPaths` suites | Met |
| Tracker #1535: slice 6 is the last open child | #1535 | No sub-issues API children. The only open issues that mention #1535 are #2024 (closed by this PR) and #2183 (the follow-up) | Met with caveat (finding 6) |

Local run on the PR head (`956ce16bb`, scratch worktree, since removed):
`bun test scripts/lib/version-bump-model.test.ts scripts/lib/campaign-status/launch-config-rows.test.ts scripts/campaign-status.test.ts scripts/lib/merge-gate/merge-risk.test.ts scripts/lib/campaign-status/launch-summary.test.ts scripts/doctor.test.ts` gave `308 pass, 0 fail`.

## CI state (2026-12-11)

| Check | State |
|-------|-------|
| Protocol Conformance (macOS / Ubuntu / Windows / aggregate) | pass |
| Claude Plugin Validate | pass |
| secret-scan, agent-claim, apply claim labels | pass |
| Release Notes Gate | skipping |
| **pr-lint** (V-STACK-01/02, V-GIT-01) | **pending**: run 48747106277 is queued on the self-hosted `macmini` runner and has not started |

Overlap pre-check, run locally with `git merge-tree`: 7 open PRs share files with #2182 (#2185, #2180, #2155, #2154, #2147, #2128, #2110). Six merge cleanly. #2128 conflicts on `scripts/campaign-status.test.ts` and `documentation/INDEX.md`, but #2128 already conflicts with `main` (stale base), so the conflict may not count as a V-STACK-02 overlap. pr-lint gives the authoritative answer. V-GIT-01 is likely clean: the body carries `Closes #2024` and `Closes #1535`.

## Merge blockers

1. **V-INT-05**: add `## Blast-Radius Evidence` with `executed:` lines to the PR body (finding 1).
2. **Owner decision**: blackhole's own `Changelog:` trailer stops after this merge (finding 2). Declare `release.pr_trailers` in blackhole's config, or record the accepted regression in the PR body.
3. **pr-lint**: wait for the queued run to finish green. If V-STACK-02 flags #2128, stack the PR or wait for #2128 to rebase.

The other findings (3 to 6) are WARN: fix them in this PR, or record each one as a deferral in the PR body and the ledger.
