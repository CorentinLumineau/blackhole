---
type: plan
summary: "ci-verdict: a newer run of the same proved PR workflow replaces an older FAILURE or CANCELLED run, and pull_request_target suites prove a producer (issue #1796)"
status: archived
outcome: implemented
review_trigger: "on issue-close #1796"
created: 2026-12-02
last_updated: 2026-12-02
related: [documentation/plans/plan-merge-gate-civerdict-reads-a-superseded-cancelled-run-as-failing-although-a-late.md]
---

# Plan - Issue #1796: ci-verdict, a newer run of the same PR workflow supersedes an older FAILURE

## Objective

`scripts/ci-verdict.ts` returned red on PR #1782 (head 47d1ecca6) while `gh pr checks` and
mergeStateStatus were CLEAN, because an older `apply claim labels` FAILURE (09:43:44) in an
earlier check suite still counted beside the newer SUCCESS (09:55:09) of the same check in a later
suite (label and edit events create extra suites on one head). Make `withoutSupersededCancelled`
also drop an older COMPLETED non-passing run (FAILURE, TIMED_OUT, ACTION_REQUIRED, STARTUP_FAILURE,
CANCELLED) once a newer run of the same proved producer replaced it. Priority (V-PARETO-03):
Gain 8 x (11 - Effort 3) = 64 (>= 30).

Root cause (V-FIX-01): replacement is provable only for `pull_request` suites
(`suiteProducers`), and the rule drops only CANCELLED. The incident's stale check
(`apply claim labels`, `.github/workflows/agent-claim.yml`) runs on `pull_request_target`, so it has
no producer and could never be superseded, and a FAILURE is never dropped even when proved
replaced.

### Hard choice (V-CHOICE-01 / issue direction rejected)

The issue proposes collapsing rows to the newest per `(name, app)` on `started_at`. Rejected: it
is failed approach 1 of the #1381 plan (a name does not identify a producer; two workflows sharing
a job name hide an older FAILURE, matrix row 2) and a timestamp must only veto, never order. The
harder, safe alternative keeps the proof (same `producer`, same name, strictly higher `suiteId` and
`runId`, start veto, newer run executed or running) and widens only (a) what a proved replacement
may drop and (b) which event proves a producer.

### Owner decision reversed (surface at review, no `R-NNN` ruling in conflict)

The #1381 plan (§ Owner decision, 2026-11-23) chose "cancelled only" and recorded
failed-then-passed staying red as an accepted limitation. #1796 is a later bug report showing that
limitation blocks a CLEAN PR at the merge gate. `product-principles.md` holds no ruling on this
(rulings_revision 8, R-001..R-007), so `ruling_conflicts` is empty, but the PR body must cite the
2026-11-23 decision and state it is reversed by #1796.

## Touch-Paths

- `scripts/lib/merge-gate/ci-verdict.ts`: rename `withoutSupersededCancelled` to
  `withoutSupersededRuns`; `replaced(c)` accepts any COMPLETED run whose conclusion is not in
  `PASSING` (all other conditions unchanged); rewrite the single doc comment; `NOT_EXECUTED`
  comment names the renamed function
- `scripts/lib/campaign-status/pr-signals.ts` (import + one call site of the renamed function)
- `scripts/lib/forge-adapter/github-rest.ts` (`suiteProducers` proves a producer for `pull_request`
  and `pull_request_target`; key embeds the event; doc comment)
- `scripts/ci-verdict.ts` (`--runs` usage line reworded)
- `scripts/lib/merge-gate/ci-verdict.test.ts`, `scripts/lib/forge-adapter/github.test.ts`
- `fixtures/ci-verdict/failed-then-passed.json`, `fixtures/ci-verdict/failed-then-passed-runs.json`
  (new, red-first, the PR #1782 shape, labelled constructed in `description`)
- `src/references/merge-gate.md` (lines 30-38 only, one clause: a newer same-workflow run replaces
  an older failing or cancelled run; no line added) and `src/references/forge-channels.md`
  "PR checks" row only if its wording contradicts the new rule
- plus all generated dist trees per `scripts/lib/build/targets.ts`
- carry-step outputs: the staged durable plan and its regenerated `documentation/INDEX.md` row
- Must stay equal to origin/main: `scripts/lib/forge-adapter/gitea.ts`, `gitlab.ts` and their tests

Owner-gated paths: none found (no `contributor-contract.json` in the repo).

## Documentation Impact

- `src/references/merge-gate.md` § CI-wait poller contract: one clause (above).
- `scripts/ci-verdict.ts` USAGE `--runs` line: replace "an older CANCELLED run" with "an older
  failing or cancelled run".
- No ADR amended (ADR-050 states the pure-verdict contract only).

## Codebase Conventions

- Verdict logic stays a pure function of a snapshot (ADR-050); no new CLI flag, no I/O added.
- Fail closed: anything unproved keeps every run (matrix row 7). Reuse `PASSING`, `canReplace`,
  `startMs` and the matrix-row test style in `ci-verdict.test.ts` (`run`, `older`, `newer`,
  `suiteRun`, `workflowRun`, `verdictOf`); no second helper (V-INT-02).
- Rationale comment lives once, on the exported function (V-DOC-05); no issue numbers in source
  comments (V-DOC-06); issue number only in test names.
- NO LOCAL TESTS (owner rule): write tests first, never run them; CI verifies. Run
  `bun run build` once because `src/` changes (generation only).

## Task Steps

1. **Red tests first** (`ci-verdict.test.ts`, `github.test.ts`, fixtures). 
   **AC**: CI log shows these fail on the base commit and pass after step 2.
   - Flip matrix row 14 to: `older('FAILURE')` + `newer('SUCCESS')` of one proved producer is
     green, with and without `requiredChecks: ['pr-lint']`; the reverse order (older SUCCESS,
     newer FAILURE) stays red naming `pr-lint` (issue's red-first pair).
   - New rows, each asserted: newer run in a different suite with a lower run id keeps the FAILURE
     (red); start veto (higher ids, earlier start) keeps it; newer SKIPPED/NEUTRAL/CANCELLED run
     keeps it (red); newer queued run gives pending; TIMED_OUT and ACTION_REQUIRED older runs drop
     under the same proof; different producer (row 2/3 shapes) and unproved producer stay red;
     same-suite rerun stays red (row 12); chain FAILURE, FAILURE, SUCCESS is green.
   - Incident fixture: three suites on one head, `apply claim labels` as `pull_request_target`
     (FAILURE 09:43:44 then SUCCESS 09:55:09), `pr-lint` and `agent-claim` SUCCESS, plus cancelled
     rows; with `--runs` the CLI exits 0, without `--runs` it exits 1.
   - `github.test.ts`: the `pull_request_target` row at line 538 moves from "proves no producer" to
     "keys the suite" (one PR listed, string differs from the `pull_request` key of the same
     workflow); `push`, `workflow_dispatch`, `repository_dispatch`, empty or two-entry
     `pull_requests` still prove none.
2. **Implement** `ci-verdict.ts`, `github-rest.ts`, `pr-signals.ts`.
   **AC**: `replaced(c)` is `c.status === 'COMPLETED' && !PASSING.has(c.conclusion ?? '')` followed
   by the unchanged producer/suite/run/start/`canReplace` proof; the old name has zero references
   (`grep -rn withoutSupersededCancelled scripts src` returns nothing; scope `scripts/` and `src/`,
   no exemptions); `suiteProducers` accepts event in `{pull_request, pull_request_target}` and
   still skips every other event.
3. **Docs and generated trees**. **AC**: `merge-gate.md` and the `ci-verdict.ts` usage line state
   the widened rule; `bun run build` leaves the generated trees in the commit, and CI `verify`
   passes on the pushed head.
4. **Push and read CI** (`gh pr checks`), report the head state in `worker_json`.
   **AC**: required checks green on the pushed head, quoted by job name and status.

## Risks and stop conditions

- If a GitHub `pull_request_target` run lists `pull_requests: []` for same-repo PRs (not observed;
  inferred like the #1381 plan), the incident's `apply claim labels` stays unproved and red: then
  stop, keep the `pull_request` widening and the new tests, and file a follow-up for a
  commit-status or `head_sha` based proof rather than guessing a producer.
- If any test expecting FAILURE to stay red other than matrix row 14 flips, stop and re-read the
  proof: a flip means the widening admitted an unproved producer.
- Accepted cost: a genuinely flaky job that failed then passed on the same PR workflow now reads
  green. That is the PR #1782 observation (GitHub mergeState CLEAN); a newer FAILURE, a newer
  unfinished run and a different producer all stay red or pending.

## Quality Gate Results

- touch_paths_declared: PASS
- schema_baseline: PASS (no schema change; `ForgeCheck` unchanged)
- ADVISORY: touch_paths_ssot_gap not evaluated by CLI (Quick Track)
