---
type: plan
summary: "Plan for issue #1760: apply-owner-approval CLI that re-labels a PR owner-approved after its head with the owner credential (never the agent App token), refuses on head move or an unresolved decision, and verifies the label event is newer than the head commit"
status: archived
outcome: implemented
review_trigger: "on file change"
created: 2026-12-02
last_updated: 2026-12-02
---

# Plan - Issue #1760

## Objective
Add `scripts/apply-owner-approval.ts --pr <n> --expected-head <sha> --decision <PD-id>`: re-apply the `owner-approved` label on a PR after its head commit, using the owner's credential (never the agent App token), so a monorepo-style merge gate that requires "label newer than head" accepts it. Part of #1757, slice 3 (gain 7, effort 3, priority 56, above the V-PARETO-03 floor of 30).

Track note: the route said `quick`, but the Quick-track threat escalation check applies (`route.security_review_required: true`; the script reads and uses an owner credential, so STRIDE-lite question 1, auth, is "yes"). The plan therefore re-enters Standard and carries a `## Threat Model`.

Constraints from the issue (no owner comments exist; the issue body is the binding text):
- Refuse when the PR head is not `--expected-head`.
- Remove then re-add the label over REST with the owner credential (keyring or env; never printed, never in argv).
- Verify the new `labeled` event is newer than the head commit; comment on the PR citing the decision.
- Print `{pr, head, labeled_at, decision}`.
- Callable only for a decision that exists and is resolved to an approve answer.

Decision-store finding (read from `scripts/campaign-record.ts:331-345`): `resolve` deletes the `PD-n` row from `pending-decisions.json` and appends `{date, text: "<question> → <answer>", refs?}` to `owner-decisions.json`. The id and the bare answer are not kept, so "the decision id must be resolved to an approve answer" is not checkable today. This plan adds optional `id` and `answer` fields to the recorded decision (backward compatible: older rows lack them and are refused, with a message saying so).

Scope exclusions: no change to the label contract of any consumer merge script; no live GitHub call in tests; the script never adds or removes the label on this repo in verification.

## Touch-Paths
- `scripts/apply-owner-approval.ts` (new, thin CLI: flags, exit codes, stdout JSON)
- `scripts/apply-owner-approval.test.ts` (new, CLI usage and exit-code tests)
- `scripts/lib/owner-approval.ts` (new, orchestration with an injected REST function)
- `scripts/lib/owner-approval.test.ts` (new, the behavioural tests listed under AC)
- `scripts/lib/forge-adapter/cli.ts` (add an optional `env` to `runGh` and `runGhApi`, so the owner token goes in the child environment, not argv)
- `scripts/lib/forge-adapter/cli.test.ts` (test that `env` reaches the spawn and no token reaches args)
- `scripts/lib/campaign-status/types.ts` (`OwnerDecision` gains optional `id`, `answer`)
- `scripts/lib/campaign-status/record.ts` (`readDecisions` keeps `id`/`answer`)
- `scripts/lib/campaign-status/record.test.ts` (round-trip of the two fields)
- `scripts/campaign-record.ts` (`resolve` writes `id` and `answer`)
- `src/references/decision-parking.md` (one short section naming the script, its credential sources, and its refusals), plus all generated dist trees per `scripts/lib/build/targets.ts`

## Owner-gated paths
None: this repo has no contributor contract file (checked at the repo root and under `.blackhole/`), so no path is owner-gated. The runtime owner step (supplying the owner credential) is outside the repo and is never exercised by tests.

## Documentation Impact
`docs_governance.enabled` is true. Affected: `src/references/decision-parking.md` (new short section; search-before-write done: no existing doc covers owner-approval re-labelling, `grep -rl owner-approved src/references` hits only `phase-loop.md:87`, which is about a different concept). No new file under `documentation/` other than the carried plan body. `documentation/INDEX.md` is regenerated at carry time from the plan's `summary`.

## Critical Files
- `scripts/campaign-record.ts`
- `scripts/lib/forge-adapter/cli.ts`
- `scripts/lib/campaign-status/record.ts`


## Codebase Conventions
- Flags: `parseFlags`, `unknownFlagKeys` from `scripts/lib/argv-flags.ts`; a `UsageError` class, exit 2 on bad usage, exit 1 on forge failure with the message on stderr, one JSON line on stdout (pattern: `scripts/claim.ts:1-40`). `--campaign-dir` defaults to `.blackhole`; repo comes from `--repo` or `config.json` `repo`.
- Forge calls: `gh api` through `runGhApi`/`runGhApiRestJson` in `scripts/lib/forge-adapter/cli.ts:44-68` (sole `gh` spawn site, ADR-027/048); reuse, do not add a second spawn site (V-INT-02). `isNotFound` (cli.ts:59) distinguishes a 404 from a failure.
- State read: `readDecisions` in `scripts/lib/campaign-status/record.ts:81`; writes stay with `campaign-record.ts` through the write guard.
- Logic as an exported function with an injected REST function so tests need no network or `gh`; tests are `bun:test` (pattern: `scripts/claim.test.ts`).
- Data-structure orientation (planner step 6): `OwnerDecision.text` is `"<question> → <answer>"` (`campaign-record.ts:337`); `pending-decisions.json` rows are removed on resolve (`pending-decisions.ts:148-153`), so a resolved decision is looked up in `owner-decisions.json` by the new `id` field, never in the pending file.
- Approve test: reuse the rejection matcher at `campaign-record.ts:172-173` (`isConceptRejection`) by moving it to `scripts/lib/campaign-status/record.ts` and exporting it, then add one affirmative matcher `^(yes|approve[d]?|ok(ay)?|go|proceed|lgtm|accept(ed)?)\b` next to it. An answer is approve only when affirmative and not a rejection.
- Script paths in playbook prose use `scripts/<file>.ts` (V-INVOKE-01).

## Database/API Schema Changes
No database. Contract changes:
- `owner-decisions.json` row: `{date, text, refs?, concept_approval?, id?: "PD-<n>", answer?: string}`; `id` matches `^PD-\d+$`; both optional on read.
- New CLI contract: `bun run scripts/apply-owner-approval.ts --pr <n> --expected-head <40-hex sha> --decision <PD-n> [--repo <owner/name>] [--campaign-dir <dir>] [--label owner-approved]`. Exit 0 with stdout `{"pr":N,"head":"<sha>","labeled_at":"<iso>","decision":"PD-n"}`; exit 2 usage; exit 1 refusal or forge failure (reason on stderr, token scrubbed).
- REST calls (owner credential): `GET repos/{r}/pulls/{n}`, `GET user`, `DELETE repos/{r}/issues/{n}/labels/{label}`, `POST repos/{r}/issues/{n}/labels`, `GET repos/{r}/issues/{n}/events?per_page=100&page=k`, `GET repos/{r}/commits/{sha}`, `POST repos/{r}/issues/{n}/comments`.

## Threat Model
Asset: the owner's GitHub credential and the integrity of the "owner approved this head" signal.

| STRIDE | Threat | Severity | Mitigation | Status |
|---|---|---|---|---|
| Spoofing | The agent App token applies the approval, faking the owner | Critical | Refuse when the owner token equals `GH_TOKEN`/`GITHUB_TOKEN` of the process; `GET user` must be a `User` (not `Bot`, login not ending `[bot]`); the verified `labeled` event's actor login must equal that user's login | Mitigated |
| Tampering | Head moves between check and label, approving an unreviewed commit | High | Compare PR head to `--expected-head` before any mutation; re-read the head after the label is added and remove the label if it moved | Mitigated |
| Tampering | An unresolved or rejected decision is used to approve | High | Decision must be a recorded row with `id` equal to `--decision` and an affirmative, non-rejecting `answer`; checked before any API call | Mitigated |
| Repudiation | An approval with no audit trail | Medium | PR comment cites the decision id, head sha and label time; stdout JSON records it; comment is posted only after the verified event | Mitigated |
| Information Disclosure | Owner token leaks via argv, stdout, stderr, logs or error text | Critical | Token only in the child process environment (`GH_TOKEN`), never argv; keyring read captured in memory with `gh auth token --user <login>`; every thrown message passes a scrub that replaces the token with `***`; the token is never in the printed JSON | Mitigated |
| Denial of Service | `DELETE` succeeds but `POST` fails, leaving the PR unapproved | Medium | Report the failure (exit 1, no comment); re-running is idempotent because a 404 on `DELETE` is treated as already absent | Mitigated |
| Elevation of Privilege | The script is run for any PR with no owner decision | High | The decision gate above; the credential must be separately configured (`BLACKHOLE_OWNER_GH_TOKEN` or `BLACKHOLE_OWNER_LOGIN` for the keyring), absent means refuse with exit 1 | Mitigated |

Residual accepted risk: anyone who can write `owner-decisions.json` can forge a decision row; that file is campaign state the orchestrator already trusts (`blackhole-state.md`), and the owner credential is still required to act.

## Execution Strategy & Stop Conditions
- Order: failing tests first (red), then the `OwnerDecision` fields and `resolve` change, then `cli.ts` env option, then the lib, then the CLI, then the doc section and `bun run build`.
- If `bun test scripts/lib/campaign-status/record.test.ts` fails on an existing case after the `readDecisions` change, then revert that edit and re-derive; do not edit existing assertions.
- If the owner credential is absent in any test environment, then the code path must return exit 1 "owner credential not configured"; never fall back to the ambient `gh` login. If a test needs the ambient login to pass, abort and fix the test.
- If any test, error message or JSON output contains the fake token string, then halt and fix the scrub before continuing.
- If `bun run build` produces a diff on its second run, then stop and report the nondeterminism.
- If the host has under 2500 MB free or a load ratio above 2.0, then wait and re-check; if still under the floor after 30 minutes, return blocked naming the floor.
- Never run a live `DELETE`/`POST` against GitHub with a real token during verification; the only credential in tests is a fabricated string.

## Task Breakdown
- [ ] **T0 TDD baseline**: run `bun test scripts/lib/campaign-status/record.test.ts scripts/lib/forge-adapter/cli.test.ts` through `with-test-lock`, after the memory and load gates. — **AC**: both files pass; counts quoted in the completion evidence.
- [ ] **T1 Failing tests (red)**: write `scripts/lib/owner-approval.test.ts`, `scripts/apply-owner-approval.test.ts`, and the new cases in `record.test.ts` and `cli.test.ts` before any production edit (V-TEST-01/02). — **AC**: `bun test scripts/lib/owner-approval.test.ts` fails with "module not found" or assertion failures, quoted before implementation lands.
- [ ] **T2 Decision record carries id and answer**: extend `OwnerDecision`, `readDecisions`, and `campaign-record.ts resolve`; move `isConceptRejection` into `record.ts` and export it, add the affirmative matcher. — **AC**: `record.test.ts` has a case that a resolved row round-trips `id: "PD-3"` and `answer: "Approve"`, and a row without them still reads; `isConceptRejection` has exactly one definition (`grep -rn "const isConceptRejection" scripts` returns 1 line).
- [ ] **T3 Env on the gh spawn**: add optional `env` (merged over `process.env`) to `runGh`/`runGhApi`. — **AC**: `cli.test.ts` asserts the spawn receives `env.GH_TOKEN` equal to the supplied value and that no element of the args array contains it.
- [ ] **T4 Lib `runOwnerApproval`**: pure orchestration over `rest(method, path, body?) -> {status, body}` and a decisions list. — **AC**: all of these pass in `owner-approval.test.ts` with a fake `rest`:
  1. head moved: PR head differs from `--expected-head` -> throws "head moved", and the fake recorded zero DELETE/POST calls;
  2. label already present: sequence is DELETE then POST, the verified `labeled_at` is later than a pre-existing older `labeled` event, and the returned object is `{pr, head, labeled_at, decision}`;
  3. remove fails (HTTP 403/500 on DELETE): throws, no POST and no comment call recorded; DELETE 404 instead proceeds;
  4. agent token: owner token equal to `GH_TOKEN` -> refused with no REST call; `GET user` returning `type: "Bot"` or a `[bot]` login -> refused before any DELETE/POST;
  5. decision gate: unknown id, row without `id` (legacy), `answer` "reject" or "no", and an unresolved id each refuse with zero REST calls; "Approve" and "yes" pass;
  6. event not newer than the head commit date, or event actor differs from the owner login: throws, no comment;
  7. head moves after the label is added: the label is removed again, throws, no comment;
  8. success posts exactly one comment whose body contains the decision id and the head sha;
  9. no thrown message, stdout JSON or comment body contains the fake token (scrub test using a token embedded in a fake REST error).
- [ ] **T5 CLI + credential resolution**: `apply-owner-approval.ts` parses flags, reads the decision file, resolves the owner credential (`BLACKHOLE_OWNER_GH_TOKEN`, else `gh auth token --user $BLACKHOLE_OWNER_LOGIN`), builds `rest` with `runGhApi` and the env option, prints one JSON line. — **AC**: `apply-owner-approval.test.ts` shows exit 2 for a missing flag, unknown flag, non-numeric `--pr`, non-40-hex `--expected-head`, or a `--decision` not matching `^PD-\d+$`; exit 1 with "owner credential not configured" when neither source is set (ambient `gh` login not used); `bun test` on both new test files is green.
- [ ] **T6 Docs and build**: add the short section to `src/references/decision-parking.md` (credential sources, refusals, output), then `bun run build` twice. — **AC**: second build run leaves `git status --porcelain` unchanged; `bun run verify` exits 0 with its summary quoted; the section names only `scripts/apply-owner-approval.ts` (V-INVOKE-01).
- [ ] **T7 Verify integrity**: scoped runs only, via `with-test-lock`: the four touched test files, then `bun run verify`; never the full suite (CI runs it). — **AC**: all four files green, `bun run verify` exit 0, outputs quoted.

## Sprint Contract
Done means: every AC above is met with quoted output; no file outside Touch-Paths changed; the script refuses before any mutation for a moved head, a bad decision, an agent token or a missing owner credential; no code path prints or passes the owner token in argv; CI on the pushed head is green and quoted as the final evidence. Accepted divergence: legacy decisions resolved before this change carry no `id` and are refused until re-recorded.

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
