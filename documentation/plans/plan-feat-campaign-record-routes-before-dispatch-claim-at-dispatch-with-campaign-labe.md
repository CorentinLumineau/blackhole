---
type: plan
summary: "Plan for S3 of #1688: record the workflow-returned route before dispatch through a new record-route script, claim at dispatch with the campaign label as fallback, and document the record, gate, claim, spawn sequence"
status: archived
outcome: implemented
review_trigger: "on issue-close #1706"
created: 2026-12-03
last_updated: 2026-12-03
related: [documentation/plans/plan-route-flags-must-be-binding-at-dispatch-design-brainstorm-need-owner-concept-app.md]
---

# Plan - Issue #1706

## Objective

Slice S3 of #1688 (S1 `route-artifacts` verdict and S2 implementer refusal are merged on `origin/main`): the orchestrator records a workflow-returned route before dispatch, and dispatch claims the issue with the consumer's claim labels or, failing those, the campaign label. Binding constraints from #1688's owner comment: the orchestrator records routes before dispatch; dispatch claims the issue (contract claim label, else the campaign label); a missing claim at merge is reported as one actionable line.

Done when: `scripts/record-route.ts` writes the route to both stores so `route-artifacts.ts` sees it; `claim-labels.ts` falls back to `issue_labels.campaign`; `orchestrator-dispatch.md` documents record, gate, claim, spawn as one sequence; and S3.4 is resolved or split out per the evidence below.

## Reformulation

- **Understood**: S3 is plumbing for S4's workflow. The workflow returns router JSON; a script (not the workflow) records it, so the single-writer invariant (`blackhole-state.md`) holds and the gate reads the route the orchestrator wrote.
- **Assumed**: the input is the router return shape (`status: routed`, `route`, `trigger`, optional `rationale`/`local_analyze`), validated by the existing `validateRouter`, not a new schema. `issue_labels.campaign` is the fallback label (the issue title's "campaign-lane" wording is read as the campaign label: the lane claim in `scripts/claim.ts` is a different mechanism and stays untouched).
- **If wrong**: a bare-route input would only change the parse step of S3.1; a different fallback label would only change the one lookup in S3.2.

## Evidence for S3.4 (searched on `origin/main` 029f39b34)

No merge code in this repo emits a "lane/approval" refusal: `git grep -n -i "owner-approved\|lane/approval"` over `scripts/` and `src/references/merge-gate.md` finds only `scripts/apply-owner-approval.ts` (applies a label). The nearest in-repo line is `scripts/pr-lint.sh` V-GIT-01 ("closing issue(s) #N lack the 'ready' label or a 'in-progress:*' claim label"), which already names the issue and the accepted claim prefix in one line and which `scripts/pr-lint.test.ts` pins. The generic refusal the owner means lives in the consumer's own merge script, outside this repo. Per #1688's stop condition, S3.4 is not implemented here: it becomes the follow-up below and no dead helper is added (V-YAGNI-01).

## Touch-Paths

- `scripts/record-route.ts` (new)
- `scripts/record-route.test.ts` (new)
- `scripts/lib/record-route.ts` (new, pure planning of the two candidate files)
- `scripts/lib/record-route.test.ts` (new)
- `scripts/claim-labels.ts`
- `scripts/claim-labels.test.ts`
- `scripts/lib/claim-release.ts` (one new exported pure function; `readClaimLabels`, `applyClaimLabels`, `releaseClaimLabels` unchanged)
- `src/references/orchestrator-dispatch.md` (§ Dispatch route-artifact gate and § Contract claim labels)
- `src/references/phase-loop.md` (only the dispatch step wording that lists the claim)
- `src/references/config-template.md` (the `claim_labels` and `issue_labels.campaign` rows state the fallback)
- `src/references/forge-sync.md` (no edit planned; listed only if its `issue_labels.campaign` row contradicts the fallback)

Plus all generated dist trees per `scripts/lib/build/targets.ts` for every `src/**` source above.

Not touched: `scripts/release-claims.ts`, `scripts/lib/claim-cli.ts`, `scripts/pr-lint.sh`, `scripts/lib/merge-gate/**`, `scripts/lib/route-artifacts.ts`, `scripts/checks/single-writer.check.ts` (S3 adds no wording that moves its markers; if a marker in `orchestrator-runtime.md` is edited, stop and file a follow-up). `release-claims.ts` keeps reading only `claim_labels`, so the campaign label is never stripped on stop.

## Documentation Impact

- `src/references/orchestrator-dispatch.md`: the record, gate, claim, spawn sequence and the fallback. Search-before-write: the section already exists (§ Contract claim labels); edited in place, no new file.
- `src/references/config-template.md`: `claim_labels` row notes the fallback to `issue_labels.campaign`. The row's `**Resolution**` sentence (absent key => default; wrong type throws) is kept verbatim (V-GATE-02); only the default's meaning changes.
- No ADR: ADR-069 and the #1688 plan already own the decision; this slice implements S3 of it. No new V-code row, so no counter moves.
- Staged durable plan: `.blackhole/staged/1706/` (route `plan`).

## Critical Files

- `scripts/claim-labels.ts`
- `scripts/lib/claim-release.ts`
- `scripts/lib/state-write-guard.ts`
- `scripts/lib/route-artifacts.ts`
- `scripts/lib/worker-json/validators/router.ts`

## Codebase Conventions

- **Which route wins**: `latestRoute` (`scripts/lib/route-artifacts.ts`, "Highest-id `routing_decisions` route for the issue, else the queue entry's `route`") prefers the highest `R-NNNNN` ledger row over the queue entry. The record step must therefore append the ledger row and set the queue `route` together; the ledger row with the highest id is what the gate reads.
- **Input validation**: reuse `validateRouter` (`scripts/lib/worker-json/validators/router.ts:61`, requires `status: routed`, `route` via `validateRoute`, `trigger` in `TRIGGERS`, optional `rationale` <= 500 chars). Never re-implement route field checks (V-INT-02, V-SHAPE-01).
- **State writes**: snapshot, `.tmp`, `state-write-guard`, `mv` per `blackhole-state.md` § Write protocol; helper `installStateFile` (`scripts/lib/state-write-guard.ts:136`), `--entity-key issues` for `queue.json`, `findings` for the ledger. Run `scripts/repo-state-guard.ts check` semantics are the orchestrator's step 0; the script itself does not re-run it. Bump `refreshed_at`; ledger gets `next_routing_id` incremented and the id zero-padded `R-NNNNN` (`findings-ledger.md` § Field rules).
- **Row shape**: copy `route`, `trigger`, `local_analyze` (null when absent), `rationale` (omit when absent) verbatim; `issue_ref` from `--issue`; `created_at` now (`orchestrator-runtime.md` Triage step 3 describes the same construction; the script is that step's mechanical form).
- **Argv and invocation**: `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts` (V-ARGV-01); exit 0 recorded or identical, 1 refused, 2 usage; invoked as `bun run scripts/<name>.ts` with a `--cwd <plugin root>` pin from a consumer repo (V-INVOKE-01, V-CWDPIN-01).
- **Claim CLI preamble**: `runClaimCli`, `loadClaimConfig`, `claimAdapter`, `UsageError` in `scripts/lib/claim-cli.ts`; `claim-labels.ts` already fails open (exit 1 never blocks dispatch).
- **Comments**: one canonical rationale per concept, no issue numbers in source comments (V-DOC-05/06).
- **Build**: `src/**` edits need `bun run build`, then a second run with no diff; never hand-edit generated trees. Build is generation, not testing, so it is allowed locally.
- **Tests (owner rule, binding)**: write the failing test first, then the code, but run no test, lint or verify on this workstation. CI on the pushed head is the only verifier.

## Database/API Schema Changes

No database. Contract baselines (V-API-01), additive unless flagged:

1. `scripts/record-route.ts` (new CLI): `bun run scripts/record-route.ts --campaign-dir <abs .blackhole> --issue <N> --route-file <path>`. `--route-file` holds the router return JSON. Exit 0: recorded, or the latest route for the issue already deep-equals the input route (no write, nothing changes). Exit 1: `validateRouter` errors, `status` not `routed`, issue absent from `queue.json`, or the write guard refused; message on stderr, both files byte-identical. Exit 2: bad usage. Prints one JSON line `{recorded: boolean, id: "R-NNNNN" | null, issue}` on success.
2. Ledger: one `routing_decisions` row appended with `id` from `next_routing_id`, which is incremented; `refreshed_at` bumped. Queue: `issues[N].route` set to the input route; `refreshed_at` bumped.
3. `scripts/claim-labels.ts` (**contract change, flagged**): the label set is `claim_labels` when set (unchanged), else `[issue_labels.campaign]` when that is a non-empty string, else none. With none, the script exits 0, touches no forge, keeps printing the existing JSON line `{claimed:[],failed:[]}` on stdout and prints exactly one stderr line `claim-labels: no claim_labels and no issue_labels.campaign configured: #N not claimed`. A wrong type for `issue_labels.campaign` throws with the key path, like `claim_labels`.
4. `scripts/lib/claim-release.ts`: new export `claimLabelsOrCampaign(config: {claim_labels?: unknown; issue_labels?: unknown}): string[]`. `readClaimLabels` is unchanged and `release-claims.ts` still uses it, so the campaign label is never released.

## Dependency Blast-Radius

Below the 3-consumer threshold: `claim-release.ts` gains an export only; `readClaimLabels`/`applyClaimLabels` signatures are unchanged and `claim-labels.ts` is the only caller of the new function. Section omitted per the standard-track rule.

## Execution Strategy & Stop Conditions

- One PR, `Closes #1706`, `Part of #1688`; touch only the paths above. If a task needs a path outside them, stop and file a follow-up instead of widening.
- If `scripts/lib/route-artifacts.ts` `latestRoute` no longer prefers the highest ledger id on the base at implement time, stop and re-read it before writing S3.1; the supersede test depends on it.
- If the S3.1 red tests do not fail on `main` for their stated reason, revert them and rewrite them (V-UNFALSIFIABLE-01); the "invalid route leaves both files byte-identical" test must fail when the validation step is removed.
- If installing the ledger succeeds and the queue install is then refused, restore the ledger from its `archive/` snapshot and exit 1; if the restore fails, stop and report corruption rather than continuing.
- If `bun run build` leaves a diff on its second run, halt and fix the source, never a generated tree.
- If a consumer-visible message in this repo is found that does emit the lane/approval refusal (contradicting the S3.4 evidence), stop S3.4's deferral and plan it as a task of this PR instead.
- If CI is red on the pushed head, read the failing job log and fix only that job; never run the suite locally.

## Task Breakdown

- [ ] **S3.1a Failing tests for record-route (write first)**: `scripts/lib/record-route.test.ts` and `scripts/record-route.test.ts` over a temp campaign dir with `queue.json` and `findings-ledger.json`. — **AC**: cases exist and fail on `main` (module missing) for: both stores written and a following `route-artifacts.ts --phase dispatch` verdict sees the new route; second identical run leaves both files byte-identical and exits 0; invalid route (a missing flag), `status` not `routed`, and an unknown issue each exit 1 with both files byte-identical; a pre-existing lower-id ledger row for the issue is superseded (`latestRoute` returns the new route); `next_routing_id` increments and the id is `R-NNNNN`-padded; unknown flag exits 2.
- [ ] **S3.1b Implement record-route**: `scripts/lib/record-route.ts` (pure: input plus the two parsed files gives candidate contents or a refusal reason, using `validateRouter` and `latestRoute`) and the thin CLI `scripts/record-route.ts` (reads files, installs both via `installStateFile`, ledger restore on a queue refusal per the stop condition). — **AC**: the S3.1a cases pass in CI; `git grep -n "validateRouter" scripts/lib/record-route.ts` returns the import (no second validator); the CLI imports `parseFlags` from `scripts/lib/argv-flags.ts` (V-ARGV-01).
- [ ] **S3.2a Failing tests for the claim fallback (write first)**: add cases to `scripts/claim-labels.test.ts` and a `claimLabelsOrCampaign` unit test in the same file. — **AC**: new cases fail on `main` for: `claim_labels` present adds only `claim_labels`; no `claim_labels` with `issue_labels.campaign: "blackhole/backlog"` adds that label once; both unset returns empty sets, makes no adapter call and the one stderr line matches `#10 not claimed`; `issue_labels.campaign: 5` throws naming `issue_labels.campaign`; every pre-existing test in the file is unmodified.
- [ ] **S3.2b Implement the fallback**: add `claimLabelsOrCampaign` to `scripts/lib/claim-release.ts`; `runClaimLabels` in `scripts/claim-labels.ts` uses it and emits the single stderr line when the set is empty; update the header comment. — **AC**: S3.2a cases pass in CI; the existing `release-claims` and `claim-labels` tests pass unmodified (CI); `git diff origin/main -- scripts/release-claims.ts` is empty.
- [ ] **S3.3 One documented dispatch sequence**: in `src/references/orchestrator-dispatch.md` state, as one numbered sequence in § Dispatch route-artifact gate: (1) `bun run scripts/record-route.ts --campaign-dir <abs repo-root>/.blackhole --issue <N> --route-file <path>`, (2) `route-artifacts.ts --phase dispatch`, (3) `claim-labels.ts`, (4) spawn; step 3 runs only after step 2 exits 0. Update § Contract claim labels: applies whenever `claim_labels` or `issue_labels.campaign` is set, fallback wording, release unchanged. Align `phase-loop.md`'s dispatch step and the `config-template.md` rows. — **AC**: `grep -n "record-route.ts" src/references/orchestrator-dispatch.md` returns the sequence line; `bun run build` run twice, the second run leaves `git status --porcelain` empty.
- [ ] **S3.4 One-line missing-claim report (deferred, evidence above)**: no in-repo merge code emits the generic lane/approval message, so this plan changes no merge code. — **AC**: the follow-up issue in the return's `new_issues_to_file` exists with the consumer-side acceptance criterion (a PR whose closing issue lacks the claim label prints one line `#N is missing <label>` and no generic message), and the S3 PR body cites the grep evidence.
- [ ] **S3.5 Build and CI evidence**: `bun run build` (twice; generation only) and push. — **AC**: second build leaves no diff; CI checks on the pushed head are quoted by job name and status in the PR body `## Proof`; no test was run locally.

## Sprint Contract

Scope is S3.1-S3.3 and S3.5; S3.4 is explicitly deferred with evidence. Nothing in S1, S2, S4 or S5 is touched.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
| `ac_facts_literal_bump` | PASS |
