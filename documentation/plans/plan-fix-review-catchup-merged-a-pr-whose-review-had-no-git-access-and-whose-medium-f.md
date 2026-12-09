---
type: plan
summary: "Reviewer/judge separation gates: refuse non-git reviewer agent types and author-closed MEDIUM+ findings at merge"
status: archived
outcome: implemented
review_trigger: "on issue-close #2115"
created: 2026-12-09
last_updated: 2026-12-09
related: []
---

# Plan - Issue #2115

## Objective
Close the reviewer/judge separation gap behind the 2026-12-08 catchup incident (a PR merged after a `mercure:x-reviewer` pass with no git access, whose MEDIUM finding the PR's author closed by ruling). Two mechanical gates, both unconditional (not gated by `docs_governance.enabled`, unlike `check-review-artifact.ts`):

1. **Review step**: `review-aggregate.ts` refuses a reviewer agent type outside a closed set of git-capable types (`reviewer`, `blackhole:reviewer`). The orchestrator passes the type it spawned (`--reviewer-agent`), never a value the reviewer reports about itself.
2. **Merge step**: a new `check-review-independence.ts` refuses a PR when a ledger row for that PR with severity `BLOCK` or `WARN` (blackhole's two-tier mapping of "MEDIUM or higher") sits in an author-ruling status (`wrong`, `intentional`, `not-worth`) with no later independent recheck entry at the PR's current head. `phase-loop.md` merge step 2.5 (which already names consumer `merge-pr.sh` / Pattern B paths) runs it next to `check-review-artifact.ts`.

Router-seeded touch_paths named `review-artifact.ts` / `check-review-artifact.ts`; they are docs-governance-gated and about artifact promotion, so this plan leaves them untouched and adds a sibling module.

Violated rule class: `V-UNFALSIFIABLE-01` (BLOCK; the party producing the closure is the party the control checks). No new V-code is added (avoids VCODE_TABLE_ROW_COUNT and mercure parity churn).

Possible out-of-scope remainder: a consumer whose orchestrator never runs `review-aggregate.ts` at all is caught only if its merge path runs the new CLI; the consumer's own `merge-pr.sh` is outside this repo.

## Touch-Paths
- `scripts/lib/merge-gate/review-independence.ts` (new)
- `scripts/lib/merge-gate/review-independence.test.ts` (new)
- `scripts/check-review-independence.ts` (new)
- `scripts/check-review-independence.test.ts` (new)
- `scripts/review-aggregate.ts`
- `scripts/review-aggregate.test.ts`
- `scripts/lib/promote-review-artifact.ts` (extend `RecheckEntry` type only)
- `src/references/phase-loop.md`
- `src/references/merge-gate.md`
- `src/references/findings-ledger.md`
- `src/references/review-core.md`

Plus all generated dist trees per `scripts/lib/build/targets.ts`.

## Documentation Impact
`src/references/merge-gate.md` (new section for the independence gate), `phase-loop.md` step 2.5, `findings-ledger.md` (`recheck[]` entry fields), `review-core.md` aggregate invocation and reviewer-spawn checklist (`--reviewer-agent`; `phase-review.md` already defers to `review-core.md` for the aggregate step, so the checklist item lives there, see Follow-up). No new file under `documentation/`; search-before-write considered, `doc-related.ts` returned no related docs. Plan body is staged as `plan-*.md` per durable plan staging.

## Critical Files
- `scripts/review-aggregate.ts`
- `scripts/lib/promote-review-artifact.ts`
- `scripts/check-review-artifact.ts`

## Codebase Conventions
- CLI shape: `scripts/check-review-artifact.ts` — `parseFlags`/`unknownFlagKeys` from `scripts/lib/argv-flags.ts` (V-ARGV-01 allowlist is closed, so adopting `parseFlags` is optional but matches), every path flag absolute (exit 2 + usage otherwise), invoked as `bun run --cwd <abs repo root> scripts/<file>.ts` (V-CWDPIN-01 applies if the script is later added to `TARGET_SCRIPTS`; do not add it here), pure logic in `scripts/lib/merge-gate/*.ts`, colocated `*.test.ts`, `import.meta.main` guard.
- Playbook prose invokes by source path `scripts/<file>.ts`, never a package.json alias (V-INVOKE-01).
- `review-aggregate.ts` already fails closed on a missing `--audit-context-file`; the `--reviewer-agent` refusal follows the same throw-in-`try` path and exit code.
- Reuse the ledger row's existing `recheck?: RecheckEntry[]` (`scripts/lib/promote-review-artifact.ts:1-5,20`) instead of a parallel field (V-INT-02). Extend `RecheckEntry` with optional `reviewer_agent?: string` and `head?: string`.
- Orchestrator is the sole ledger writer (`blackhole-state.md` § Single-writer invariant); the independent reviewer returns JSON, the orchestrator records it. The gate verifies agent type (closed set) and head match, which makes a stale or non-reviewer confirmation falsifiable.
- Closed set constant lives in the new lib module and is imported by `review-aggregate.ts` (one definition, V-DRY-01). It is a plain string array; membership is tested with `.includes(agentType)` on the agent-type string. Orientation check (issue #917): the type string is the consumed value at the one production site `review-aggregate.ts` CLI `parseArgs` result, not a map key.
- Severity mapping: the `severity` column of a ledger row is `BLOCK`/`WARN`/`INFO` (`findings-ledger.md` field rules); "MEDIUM or higher" = `BLOCK` or `WARN`.
- Ledger statuses that mean "author answered": `wrong`, `intentional`, `not-worth` (`findings-ledger.md` § Status transitions). `fixed-in-pr` and `deferred` are out of scope for the gate.

## Database/API Schema Changes
- `RecheckEntry` (TypeScript type and `findings-ledger.md`): add optional `reviewer_agent: string` and `head: string`. Backward compatible; existing rows unchanged. No queue/config change.
- `review-aggregate.ts` CLI: new flag `--reviewer-agent <type>`, required. Refused (non-zero exit, message names the type and the allowed set) when absent or outside `['reviewer', 'blackhole:reviewer']`. Aggregate JSON output gains `reviewer_agent: string` echo (additive).
- New CLI `scripts/check-review-independence.ts --ledger <abs findings-ledger.json> --pr <P> --head <sha>`: exit 0 ok; exit 1 refusal with one `check-review-independence: <finding id> ...` line per offending row; exit 2 usage.

## Threat Model
| STRIDE | Threat | Severity | Mitigation status |
|---|---|---|---|
| Spoofing | Orchestrator passes `--reviewer-agent blackhole:reviewer` while having spawned a different type | Medium | Accepted Risk: orchestrator-controlled input; narrowed by recording the type it actually spawned (review-core.md checklist) and by the merge-side head check |
| Tampering | Author writes a fabricated `recheck` entry onto its own dismissed finding | High | Mitigated: gate requires closed-set `reviewer_agent` plus `head` equal to the PR's current head, so a confirmation predating the last commit does not count; ledger writes go through `state-write-guard.ts`. Residual: a forged entry at current head is a protocol violation, not mechanically detectable |
| Repudiation | Closure with no record of who judged | Medium | Mitigated: `reason` already required (V-LEDGER-01); gate message names finding id and status |
| Information Disclosure | Ledger text in gate output | Low | Mitigated: output prints ids/severity/status only |
| Denial of Service | Gate blocks every merge on legacy author-closed WARN rows | Medium | Mitigated: scoped to rows with `pr_ref` equal to this PR; absent/malformed ledger path exits 2 not 0; stop condition below |
| Elevation of Privilege | A non-reviewer agent type ruling its own review | High | Mitigated: closed-set refusal in `review-aggregate.ts` (AC1) |

## Execution Strategy & Stop Conditions
- If the existing `review-aggregate.test.ts` suite needs more than the one new required flag threaded through fixtures, then stop and make `--reviewer-agent` required only on the CLI entry (`import.meta.main`) while leaving `aggregateReview` pure.
- If the gate would refuse more than the dismissed-WARN/BLOCK rows for the PR under test when run against the live `.blackhole/findings-ledger.json` with a real `--pr`, then abort and tighten the status/severity filter before wiring into merge step 2.5.
- If `bun run build` shows a generated-tree drift unrelated to the five `src/references/*.md` edits, then stop and revert the drift.
- If the new CLI cannot be invoked as `bun run --cwd <abs> scripts/check-review-independence.ts` from a consumer root (module not found), then halt and fix resolution like `check-review-artifact.ts` before documenting it.

## Task Breakdown
- [ ] **TDD Baseline Verification**: Run affected tests (`scripts/review-aggregate.test.ts`, `scripts/check-review-artifact.test.ts`, `scripts/lib/merge-gate/*.test.ts`) before edits. — **AC**: baseline pass counts quoted in completion evidence.
- [ ] **Write failing tests for the lib**: `review-independence.test.ts` covers `isGitCapableReviewer` (accepts `reviewer`, `blackhole:reviewer`; refuses `mercure:x-reviewer`, `''`) and `authorClosedWithoutRecheck` (BLOCK/WARN row in `wrong|intentional|not-worth` for this PR with no qualifying `recheck` entry is flagged; with a closed-set, head-matching, non-`not_fixed` entry is clean; INFO row, other-PR row, `fixed-in-pr` row are clean; entry at a stale head is flagged). — **AC**: tests exist and fail before the module exists.
- [ ] **Implement `review-independence.ts`** exporting `GIT_CAPABLE_REVIEWER_AGENTS`, `isGitCapableReviewer`, `findAuthorClosedWithoutRecheck`; extend `RecheckEntry` with `reviewer_agent?`/`head?`. — **AC**: lib tests pass; `grep -c "GIT_CAPABLE_REVIEWER_AGENTS" scripts/review-aggregate.ts scripts/lib/merge-gate/review-independence.ts` shows the list defined once (definition only in the lib).
- [ ] **Wire `--reviewer-agent` into `review-aggregate.ts`**: parse flag, refuse missing/outside set before aggregation (same fail-closed path as `--audit-context-file`), echo `reviewer_agent` in output; update usage text. — **AC**: new `review-aggregate.test.ts` cases show exit non-zero for `mercure:x-reviewer` and for absence, exit 0 for `blackhole:reviewer`; existing cases updated to pass the flag.
- [ ] **Write failing CLI tests, then `scripts/check-review-independence.ts`**: absolute-path flag check (exit 2), refusal listing finding ids (exit 1), clean ledger (exit 0), unrelated-PR rows ignored. Reproduces the incident: a ledger row `{severity: "WARN", status: "intentional", pr_ref: 6910}` with no `recheck` exits 1. — **AC**: `bun test scripts/check-review-independence.test.ts` passes and includes the incident-shaped fixture.
- [ ] **Docs**: `merge-gate.md` new section (unconditional, independent of `docs_governance`, states what it does and does not catch), `phase-loop.md` step 2.5 invocation line (with `--cwd` equal repo root, absolute paths), `findings-ledger.md` `recheck[]` fields, `review-core.md` aggregate invocation flag plus checklist item (pass `--reviewer-agent` with the spawned type; a second reviewer's `recheck[]` is how a closed finding is cleared). — **AC**: `grep -n "check-review-independence" src/references/merge-gate.md src/references/phase-loop.md` and `grep -n "reviewer-agent" src/references/review-core.md` each return at least one line.
- [ ] **Build and verify**: `bun run build`, then `bun run verify`. — **AC**: both exit 0, output quoted; no generated tree edited by hand; no file outside Touch-Paths modified.
- [ ] **Scout Check** inside the diff and record it. — **AC**: Improvement Record present in the PR body.

Facts counters (`scripts/lib/build/facts.ts`) are not bumped by this plan; if a new check module were added, re-derive the live count at implement time instead of a frozen number.

## Follow-up
Moved out to respect the 12-file PR budget (R6); separately revertable, docs-only, not needed by V-DOCSYNC-01 for this PR's code because `review-core.md` carries the flag and checklist.
- **Title**: docs(phase-review): mirror `--reviewer-agent` and recheck-clears-closure checklist item
- **Touch-Paths**: `src/references/phase-review.md` (plus generated dist trees per `scripts/lib/build/targets.ts`)
- **AC**: `grep -n "reviewer-agent" src/references/phase-review.md` returns at least one line, stating the orchestrator passes the spawned agent type and that a second reviewer's `recheck[]` clears an author-closed finding; the wording cites `review-core.md` rather than restating it; `bun run build` and `bun run verify` exit 0.

## Sprint Contract
Per-task ACs above stand; the definition of done for the whole issue: (1) `review-aggregate.ts` refuses a reviewer agent type outside the git-capable set; (2) `check-review-independence.ts` exits 1 on an author-closed BLOCK/WARN row for the PR lacking an independent head-matching recheck, and merge step 2.5 invokes it unconditionally; (3) tests, build, and verify green.

## Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS |
| `mitigation_concrete` | PASS |
| `plan_over_budget` | ADVISORY: plan exceeds max_files (12 files after R6 revision, 2 domains, 8 tasks); at the max_files budget, `phase-review.md` moved to the Follow-up |
| `ac_sweep_conflict` | PASS |
| `ac_sweep_scope` | PASS |
| `touch_paths_ssot_gap` | PASS |
