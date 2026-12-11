---
type: review
summary: "Readiness review of PR #2178 (M2, closes #2138): the decide-mode design fan-out works and is well tested, but it is NOT_READY because design_verdict.status ignores design_autonomy and the promote result, and pr-lint is still queued"
status: current
review_trigger: "on file change"
created: 2026-12-11
last_updated: 2026-12-11
related: [documentation/milestones/_active/open-backlog-burndown/milestone-2.md]
---

# Review: PR #2178, design-track critics run in decide (M2)

PR head `c81776336e2d97e58527f071923842535d6b725e`, branch `initiative/open-backlog-burndown-m2`, resolves #2138.
Scope reviewed: the 6 source files (`workflows/campaign-chains.js`, `workflows/campaign-chains.test.ts`,
`src/references/{planner-tracks/04-design-track,claude-code-native,orchestrator-dispatch,worker-schemas}.md`)
plus the 31 regenerated mirrors. The touch-paths match the plan exactly, and the size is about 280 changed source lines across 6 files, within the 600-line and 12-file budget.

## Verdict

**NOT_READY**

The code meets the issue's single acceptance criterion and every planned test case. Two things stop the merge:

1. One contract defect: the outcome's `design_verdict.status` is the raw script verdict. It ignores both
   `autonomy.design_autonomy` and the promote result, and the PR's own docs tell the orchestrator to act on it.
2. CI is not finished: `pr-lint` is still queued.

## Findings

| # | Severity | V-code | file:line | Finding | Fix |
|---|---|---|---|---|---|
| 1 | BLOCK | V-API-01 (contract), V-AUTO-03 adjacent | `workflows/campaign-chains.js:248-257`; `src/references/claude-code-native.md:121-122`; `src/references/orchestrator-dispatch.md:279-280` | `design_verdict.status` is copied from `design-aggregate.ts` before the promote runs. A promote that returns `blocked` (for example `autonomy.design_autonomy: false`, `04-design-track.md` § 4.8 promote branch) still yields `design_verdict.status: "ready"`, and test `a promote returning blocked keeps design-concept with the ready verdict` pins that behaviour. The new docs say "a `ready` one follows § Design Autonomy Dispatch", and that section proceeds toward implement *without an AskQuestion gate* and "applies its `status` only". So an owner who set `design_autonomy: false` gets a `ready` outcome routed down the autonomous path. Today only `route-artifacts.ts` (V-AUTO-03, no `concept_approval`) stops it, as a refusal instead of a parked owner question. The same file also contradicts itself: `claude-code-native.md:136` (an unchanged line outside the diff hunks, which the PR left as it was) still says a `design-concept` outcome is the orchestrator's "to record and park". | Make the status the orchestrator reads the *gated* one. Either set it to `ready` only when the promote returned `complete` and to `blocked` otherwise (keep the raw verdict under `design_verdict.aggregate_status`, or add `promoted: boolean`), or skip the critics and aggregate when `design_autonomy` is `false`, as § 4.8 runs the script only when it is `true`. Update test (j) to assert the gated status, and reconcile `claude-code-native.md:121-122` with `:136`. |
| 2 | WARN | V-SEC-01 (hardening of plan Threat T, HIGH) | `workflows/campaign-chains.js:226` | The critic JSON is placed in the haiku prompt with `JSON.stringify(critics)`, which does not escape `<` or `/`. If a critic `findings[].note` contains the literal `</UNTRUSTED-CRITIC-OUTPUT>`, the quarantine block closes early, and the text after it reads as instructions to a `general-purpose` agent that has shell access. Attack path: issue body (forge, attacker-writable), then the draft options brief, then a critic note that echoes it, then the closing tag, then an injected command. Two opus hops make this unlikely, but the plan's STRIDE row (Tampering, HIGH) relies on this block. Test (d) only checks that the *command string* holds no critic text, which is true by construction. | Use `JSON.stringify(critics).replace(/</g, '\\u003c')`; the result is still valid JSON, and the copy is byte-for-byte the same once parsed. Add a test whose critic note holds `</UNTRUSTED-CRITIC-OUTPUT>` and assert the block appears exactly once. |
| 3 | WARN | V-DOCSYNC-01 / plan Task 3 | `src/references/planner-tracks/04-design-track.md:89-101` | The draft runs subsections 1, 2 and 4 to 7. Neither the draft prompt nor the prose names the design note (`plans/issue-N-design.md`) as an output. Nothing writes subsection 3 (critic results) or the § 8 owner executive summary into the note on a `blocked` verdict, which is exactly the case the orchestrator parks for the owner. The owner's decision material then has no critic scores or verdict reasons unless the orchestrator surfaces `design_verdict`. | Have the draft prompt name the note path and say it still writes the § 8 executive summary. Either the promote, or a short note in `claude-code-native.md`, should say that the parked question cites `design_verdict.reasons`. |
| 4 | WARN | V-INT-01 (doc placement) | `src/references/planner-tracks/04-design-track.md:89` | The "Caller-orchestrated critics" block sits inside item 7 (Assumption Audit), indented as part of it. The plan placed it in § 4.8 (item 8, Gate), and the block refers to "the `ready` branch below". | Move the block under item 8, or make it a sibling paragraph before the numbered list. |
| 5 | WARN | plan Task 1/Task 5 AC, Human-verifiable | PR body | The plan requires the PR body to record the red-before-green failing test names (Task 1 AC), quote `bun run verify` (Task 5 AC), and name the Pattern B follow-up issue. None is present. The follow-up exists as #2179. | Add `Follow-up: #2179`, the red test names, and the `bun run verify` line (`117/117 checks passed`, reproduced below). |
| 6 | INFO | V-DOC-05 (stale comment) | `workflows/campaign-chains.test.ts:53` | `// Agent stub: dispatches on the call's label prefix.` now sits above the new `CRITIC` fixture, not above `answer` (line 69). | Move the comment back above `answer`. |
| 7 | INFO | V-PARETO-01 | `workflows/campaign-chains.js:233-245` | A draft that returns `blocked` still spends two opus critic turns, even if it wrote no options brief. The plan made this choice on purpose (an owner question must not block scoring), and a missing brief ends in a critic error. | Optional: run the critics only when the options brief exists, using the aggregate step's shell. |

No V-SOLID, V-DRY-01, V-INT-02 or V-PAT-05 finding. `designOne` reuses `unwrapStatus`, `failed`, `bun()`, `role()` and `withRouter`, and follows the `planGateIssue` haiku-step idiom. The old single-planner branch is removed in the same diff. `dispatchOne`, `planOne` and the investigate branch are untouched (the `grep -c dispatchOne` count is 0). No TODO comments, and no issue numbers in comments.

## Acceptance criterion to test map

| Criterion | Source | Test (`workflows/campaign-chains.test.ts`, `design-track fan-out` block) | Status |
|---|---|---|---|
| A decide run for a `needs_design` issue produces a `design-aggregate.ts` verdict without `malformed-input` | #2138 AC-1 | `the stubbed critics satisfy the real aggregate contract, an empty list does not` (contract pin on the real `aggregateDesign`), `the aggregate is a haiku general-purpose step ...` | Met |
| Draft, then two critics, then aggregate, in order; the aggregate prompt holds both critic JSONs | Sprint 1 | `a blocked verdict runs draft, both critics and the aggregate, then stops`; `the aggregate is a haiku ...` | Met |
| Critics in flight together; opus planners; see the brief, never the primary or Chosen | Sprint 2 | `the two critics are in flight together`; `critics are opus planners that see the options brief ...` | Met |
| Two-critic input passes, `critics: []` reproduces `malformed-input` | Sprint 3 | contract pin test | Met |
| `ready` spawns exactly one promote; `blocked` spawns none | Sprint 4 | `a ready verdict adds one promote planner after the aggregate`; the blocked-order test | Met |
| Missing or malformed critic, `malformed-input` verdict, failed draft or promote each end as a named error; the aggregate never runs on fewer than 2 valid critics | Sprint 5 | `a critic returning %s ...` (3 cases), `a malformed-input verdict is an error carrying its detail`, `an aggregate returning nothing is an error`, `a draft returning %s ...` (2), `a promote returning %s is an error` (2) | Met |
| Outcome is `design-concept` with `design_verdict`; a pre-routed issue has no `router` key | Sprint 6 | `a ready verdict adds one promote planner ...` | Met, but see Finding 1 on what `status` means |
| No critic text in the aggregate command | Sprint 7 | `the aggregate is a haiku ...` (command regex) | Met as written; Finding 2 covers the block that test does not reach |
| A blocked draft still reaches the critics | Edge case | `a blocked draft still reaches the critics` | Met |
| Promote `blocked` keeps `design-concept` | Edge case | `a promote returning blocked keeps design-concept with the ready verdict` | Pins the Finding 1 defect |
| `design_stage` at least 4 times in `04-design-track.md` | Task 3 AC | grep | 4, met |
| `design_verdict` in both docs; marker sentence kept | Task 4 AC | grep plus `V-DESIGN-02` in verify | Met |

Coverage: every new branch of `designOne` is exercised (draft ok, blocked and failed; each critic guard; verdict missing, malformed and ready/blocked; promote complete, blocked and failed). The existing design tests were rewritten through `designAware`, and none was deleted. The old test `a blocked design planner is an error` was replaced on purpose (plan Task 1 (i)).

## Verification evidence (run in this review, PR head c81776336, scratch worktree)

- `bun test workflows/campaign-chains.test.ts scripts/design-aggregate.test.ts scripts/verify.design-track.test.ts scripts/validate-worker-json.test.ts`: `392 pass, 0 fail, 771 expect() calls`
- `bun run scripts/verify.ts`: `117/117 checks passed`
- `bun run scripts/generate-doc-index.ts --check`: `OK — generated output matches committed documentation/INDEX.md`
- `bun run build` exited 0 and left `git status --porcelain` empty, so the committed mirrors are fresh.

## CI state

| Check | State |
|---|---|
| Protocol Conformance (ubuntu, macos, windows, aggregate) | pass |
| Claude Plugin Validate | pass |
| secret-scan, agent-claim, apply claim labels | pass |
| Release Notes Gate | skipping |
| **pr-lint** | **queued, no result** (run 48745757780). V-STACK-02 overlap and V-GIT-01 linkage are therefore not proven by CI. The body carries `Closes #2138`, so V-GIT-01 should pass. |

## Merge blockers

1. **Finding 1** (BLOCK, V-API-01): make `design_verdict.status` (or the field the orchestrator reads) reflect `design_autonomy` and the promote result, and reconcile `claude-code-native.md:121-122` with `:136`. Otherwise escalate to the owner with a justification.
2. **pr-lint** must complete green. It is queued with no runner yet, and a V-STACK-02 overlap with the other open initiative PRs (#2175, #2182, #2186, #2187) has not been checked.
3. Before merge, record WARN Findings 2 to 5 in the ledger, either fixed or deferred to a filed issue. Finding 2 is small enough to fix in this PR.
