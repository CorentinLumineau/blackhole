---
type: review
summary: "Readiness report for ADR-082 PR A (planStateLabels planner, capped executor, run wiring): approved after two fix rounds; first pass found 3 HIGH and 12 MEDIUM"
status: current
review_trigger: "on file change"
created: 2026-12-08
last_updated: 2026-12-08
---

# Review: `claude/adr-082-state-label-repair` (PR A, tasks T1-T4)

Plan: `documentation/plans/plan-adr-082-state-label-repair.md`. ADR:
`documentation/decisions/ADR-082-backlog-hygiene-owns-issue-state-label-repair.md`.

## Verdict

**APPROVED after revision 2.** No CRITICAL or HIGH finding is open. CI has not run yet: the
full suite and `bun run verify` are verified on the pushed head, not here.

| Pass | Result |
|------|--------|
| First review (four reviewers) | CHANGES REQUESTED: 0 CRITICAL, 3 HIGH, 12 MEDIUM, 10 LOW (table below) |
| Fix round 1 | Findings 1 to 16, 18, 19, 20, 22 and 24 fixed. Park labels became add-only (finding 8, owner accepted 2026-12-08) |
| Second review (one reviewer) | Findings 1 to 15 confirmed fixed, 8 and 9 partly. New: two stale sentences that still said a park label is removed (HIGH), the request cost undercounted for the GitHub adapter (MEDIUM), five LOW |
| Fix round 2 | Both sentences corrected; a phase swap now costs three requests plus one per replaced label and a remove costs one per label; one hold per issue; duplicate comment removed; plan counts aligned. An in-flight entry in phase `done` plans no phase change: a removal was tried and dropped, since no playbook writes that state and it could fight `phase:loop` |
| Third review (one reviewer, round-2 changes only) | No CRITICAL or HIGH. Two LOW code or comment items and three stale sentences, all fixed: one hold per issue also holds with unreadable peers, the `done` comment carries its reason, plan D5 and risk R10 reworded |
| Check after the last fixes | Both scoped test files green. The fixes made after the third review were not reviewed again |

Accepted and left open (LOW): the closed-issue branch skips the open-PR and lease guards (17);
forge error text is copied as is and `deferred` lines are unbounded (21); the lane predicate is
inline because it also counts the lanes of `claim_labels` as own (23); a failing closed-issue read
stops the whole run before any write, where it could skip only the state-label pass; the plan is
over the 400-line advisory ceiling. Open for a later slice: the Gitea and GitLab adapters ignore
the label filter of the closed-issue read (plan risk R10).

## Scope

Hand-written: `scripts/lib/backlog-hygiene.ts`, `scripts/backlog-hygiene.ts`, their two test
files, `scripts/lib/campaign-status/types.ts`, `scripts/lib/config-defaults.ts`,
`src/references/forge-sync.md`, `src/references/queue-dag.md`, the two INDEX files, the ADR and
the plan. Generated trees (`references/`, `skills/`, `plugins/`, `.claude/`, `.cursor/`,
`.agents/`, `codex-skills/`) are rebuilt by `scripts/build.ts` and not reviewed by hand.

Reviewers: spec compliance, security, docs audit, code quality (all read-only), then one
aggregation pass. The quality-gates and tests-regression reviewers were skipped because the full
suite runs on CI only.

## Gates

| Gate | Status | Evidence |
|------|--------|----------|
| Scoped tests | pass | `scripts/lib/backlog-hygiene.test.ts`: 78 pass, 0 fail. `scripts/backlog-hygiene.test.ts`: 22 pass, 0 fail |
| Full suite, `bun run verify` | not run | CI only (plan § Verification Policy) |
| Lint, typecheck | n/a | The repo has no such script |
| Tests first | pass with caveat | First round: tests written before the code, red run not observed. Fix round 1: six new library tests observed failing before the fix; the new CLI tests were written first but first run after the fix. Fix round 2: tests and code changed together |
| Spec compliance | pass | T1-T4; the D7 failure (finding 1) is fixed and tested |
| Security | pass | No CRITICAL or HIGH; one MEDIUM (finding 8) |

### Observed Artifact

`backlog-hygiene.ts run --dry-run` against blackhole's own campaign (reads only):

```
held state labels on #2046: peer-claimed
Backlog hygiene: released 0, closed 0, relabelled 3, held 3, unresolved 1; app labels skipped: issue_labels.apps unset; state labels 30; deferred 34 (cap 30); state held 1
```

## Findings (first review)

LIB is `scripts/lib/backlog-hygiene.ts`; CLI is `scripts/backlog-hygiene.ts`.

| # | Severity | Area | Location | Finding | Fix |
|---|----------|------|----------|---------|-----|
| 1 | HIGH | code | CLI:308-334, LIB:729 | The `touched` filter runs before the planner counts open rows against `ISSUE_LIMIT`, so a truncated list can pass the completeness guard. Raised by three reviewers; it is the T4 failure on D7. | Run the guard on the unfiltered open list, then apply `touched`. |
| 2 | HIGH | docs | ADR summary, `decisions/INDEX.md` row | Both say the check "blocks the checkpoint write"; decision 4 says the checkpoint is always written. | Reword both: the check reports drift and never blocks. |
| 3 | HIGH | docs | ADR § Refactoring Impact | A row says "a turn with drift no longer checkpoints". | Reword: always written, drift recorded as a line. |
| 4 | MEDIUM | code | CLI:312-318 | The closed-issue reads run after earlier writes and outside any try/catch; a throw loses the action lines and report for writes already made. | Move the reads into the initial read batch, or catch and report as `stateAbortedReason`. |
| 5 | MEDIUM | code | CLI:308-311 | `touched` includes closed issues whose stray phase label was cleared this run, so their claim label needs a second run; it also omits issues closed this run. | Exclude only released and just-closed issues. |
| 6 | MEDIUM | code | CLI:322-345 | The planner's per-issue holds (`another-lane`, `open-pr`, `live`, `invalid park_kind`) produce no action line and no count. | Emit one action line per hold and a count. |
| 7 | MEDIUM | code | LIB:784-799 | An invalid `park_kind` holds the whole issue, so claim and phase repair stay suppressed. | Skip only the park family. |
| 8 | MEDIUM | code | LIB:784-791 | Once `park_kind` is recorded and the entry is no longer `blocked`, the planner removes `needs-owner` or `awaiting-decision` even when a person set it. | Design choice to settle; see below. |
| 9 | MEDIUM | code | LIB:835, 847 | The cap counts `setPhase` as one write though it makes 2 to 6 forge requests. | Count its real cost, or document the unit. |
| 10 | MEDIUM | docs | `src/references/queue-dag.md` | The `park_kind` row says a hand-set park label is never stripped. | Align with the outcome of finding 8. |
| 11 | MEDIUM | docs | `src/references/forge-sync.md` | Hardcodes "cap 30", omits the held note, describes `park_kind` as already written by park steps. | Name the constant, add the note, say park steps write it from PR C. |
| 12 | MEDIUM | docs | ADR | Five more leftovers of the blocking wording: one heading, one diagram edge, two sentences, one Key Assumption naming `lib/state-write-guard.ts`. | Rewrite each to the non-blocking design. |
| 13 | MEDIUM | docs | ADR, plan | Neither says PR A delivers only part of the decision. | Add a delivery-slices note. |
| 14 | MEDIUM | docs | plan | T4, T7 and T10 no longer match what PR A did; T1's claim about a generated root INDEX is unverified. | Sync the tasks; verify the INDEX claim first. |
| 15 | MEDIUM | tests | CLI test:52-57, 407 | The fake `issueList` ignores `labels`; no test covers `touched`, the guard with `touched`, a closed-read failure, held surfacing, or phase labels dropped from `remove`. | Make the fake honour `labels`; add those cases, the guard case first. |
| 16 | LOW | code | LIB:847 | A `PARTIAL` `setPhase` result is reported as applied. | Push it to `failed`. |
| 17 | LOW | code | LIB:756-757 | The closed-issue branch skips the open-PR and live-lease guards; a reopen between read and write loses its claim. | Add the guard or record the exemption. |
| 18 | LOW | code | LIB:764 | An in-flight `review` entry with both `phase:review` and `phase:loop` keeps two phase labels; an in-flight `done` keeps a stale one. | Remove `phase:review` in that case; fix `done`. |
| 19 | LOW | code | LIB:795 | `peer-claimed` overwrites an earlier hold reason. | Use `??=`. |
| 20 | LOW | code | LIB | `entry.phase` is not type-checked before the Set test. | Add `typeof === 'string'`. |
| 21 | LOW | code | CLI, LIB | Raw forge error text in action lines; unbounded `deferred` lines. | Truncate the text; cap the lines. |
| 22 | LOW | code | LIB:716, 770 | `'merged'` and `'closed'` hardcoded though `DONE_STATUSES` exists. | Import it. |
| 23 | LOW | code | LIB:796 | Inline foreign-lane predicate duplicates `foreignLaneLabel`. | Extend and call `foreignLaneLabel`. |
| 24 | LOW | tests | LIB test:681-694 | Test 18 depends on fixtures filled by earlier tests. | Build fixtures inside the test. |
| 25 | LOW | docs | plan, ADR, comments | Plan over the 400-line advisory ceiling; `decision_kind` unused by other ADRs here; "forge writes" wording imprecise. | Trim and reword. |

### Design choice (finding 8)

The planner treats `park_kind` as proof that the campaign owns that park label on that issue.
Two ways to keep a person's label safe: never remove a park label and only add one (simplest,
leaves stale park labels for a person to clear), or remove it only when the queue entry also
records that the campaign added it. The first was applied.
