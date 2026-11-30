---
issue: #492
plan_base_commit: ac80755
track: standard
task_type: feature
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #492

## Objective

Specify and implement the **partial-result schema** a worker returns when the `stop --now`
tier's Flush Request (`worker-schemas.md` § Flush request, landed in `9716ee3`/PR #531, leg A
#491) asks it to stop mid-work, plus the orchestrator's ingest of that return: `queue.json`
mutation, interaction with the two existing completion holds (#204 unverified-claim, #309
Sprint Contract), resume semantics, and worktree/branch disposition. Leg B of the #479 split
(itself leg B of #476), owner sign-off 2026-08-07.

**Ground truth used for this plan**: `git show 9716ee3` (what leg A actually shipped), not
#491's issue body — the two differ in one place worth flagging: 9716ee3 fixed the grace window
at 20 minutes (not a config value) and defines `worker_state: drained`/`stop_kind:
drained|killed` as the only two values leg A emits, explicitly reserving `flushed` for this
issue. This plan's design is built against that shipped shape.

## Scope note — Touch-Paths had to be widened beyond the delegation boundary

The delegation's Touch-Paths (`src/references/worker-schemas.md`, `orchestrator-runtime.md`,
`fixtures/`, `tests/`) cannot satisfy #492's own acceptance criteria. Three of the issue's eight
checklist items name obligations that live in files outside that list:

1. *"`scripts/validate-worker-json.ts` accepts the partial shape, with a test."* The actual enum
   + validation logic lives in `scripts/lib/worker-json/{constants.ts, shared-validators.ts,
   validators/*.ts}` and the test file is `scripts/validate-worker-json.test.ts` — none of these
   are under `fixtures/` or `tests/`.
2. *"The six Exit Invariants in `phase-stop.md` hold for this tier, verified explicitly."* Those
   invariants, and the `stop --now` tier's own checkpoint-emission logic (step 6, which
   hardcodes "no third value" and explicitly reserves `flushed` for this issue), live in
   `src/references/phase-stop.md`.
3. `checkpoint-protocol.md` § Fields documents `stop_kind`/`worker_state` as **not yet** valid
   for `flushed` — landing `flushed` here without updating that one table row leaves the
   companion doc self-contradicting the moment this PR merges.

Touch-Paths below include these three additions plus the `scripts/lib/build/facts.ts` content-
gate budget (see Risks — the budget is nearly exhausted) and `scripts/lib/worker-json/*` files
the AC explicitly names. This is stated up front rather than silently expanded or silently left
unsatisfied.

## Touch-Paths

- `src/references/worker-schemas.md` — new `## Partial result` section
- `src/references/orchestrator-runtime.md` — § Triage: partial-ingest procedure + hold
  interaction
- `src/references/phase-stop.md` — `stop --now` tier steps 3/6, Exit Invariants, Checkpoint
  fields, Non-goal
- `src/references/checkpoint-protocol.md` — § Fields: `stop_kind`/`worker_state` enum rows only
- `scripts/lib/worker-json/constants.ts` — `PARTIAL_STATUS`, per-role enum append, two new local
  enums
- `scripts/lib/worker-json/shared-validators.ts` — `validatePartialResult()`
- `scripts/lib/worker-json/validators/{implementer,planner,reviewer,router,investigator,hunter}.ts`
  — dispatch `status === 'partial'` branch
- `scripts/lib/worker-json/partial-ingest.ts` (new) — `buildPartialFlushNotes()` pure helper
- `scripts/lib/worker-json/partial-ingest.test.ts` (new)
- `scripts/lib/build/facts.ts` — bump `CONTENT_GATE_BUDGETS['src/references/worker-schemas.md'].maxFileLoc`
- `fixtures/worker-json/*.json` — new partial-shape fixtures (valid + invalid, see Task 6)
- `scripts/validate-worker-json.test.ts` — wire new fixtures
- plus all generated dist trees per `scripts/lib/build/targets.ts`

**Explicitly not touched**: `src/agents/implementer.md` (owned by #558 this wave — no change
required here; the implementer's existing return-shape obligations are satisfied by the schema
addition alone, since the new fields are additive), `src/references/queue-dag.md` (no schema
change — reuses the existing free-form `notes` string, see Design Decision below),
`src/references/phase-implement.md` (the #204/#309 hold-interaction AC is resolved in
`orchestrator-runtime.md` by citation, not by editing the hold definitions themselves — they are
unchanged), `phase-implement.md`'s own file, `scripts/checks/schema.check.ts` (V-SCHEMA-01
validates a fixed list of `fixtures/*.example.json` files, not `fixtures/worker-json/*` — no
change needed there).

## Documentation Impact

`documentation/` is not touched — this is a `src/references/` (build-source) and `scripts/`
change. `checkpoint-protocol.md` and `phase-stop.md` are companion/consumer docs of
`worker-schemas.md`'s schema change and are both updated in-place above (not left stale).

## Critical Files

None. `scripts/validate-worker-json.ts` and `scripts/lib/worker-json/validate.ts` are
pre-existing sensitive validation-gate files this plan touches indirectly (via their
`validators/*.ts` and `constants.ts` dependents) — both exist on disk already, confirmed by the
codebase scan above.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| New worker-return status value | Add one string to the role's `*_STATUSES` array in `scripts/lib/worker-json/constants.ts`; dispatch on it in that role's `validators/<role>.ts` top-level function (same pattern as the existing `complete`/`blocked` branches) | `scripts/lib/worker-json/constants.ts`, `validators/implementer.ts:104-115` |
| Cross-role shared sub-object validation | A shared validator function in `shared-validators.ts` (see `validateAcResultsArray`, `validateDecisionRecordsArray`, `validateVisualEvidenceArray`), never re-implemented per role | `scripts/lib/worker-json/shared-validators.ts` |
| Queue-state annotations that don't need a new schema field | Reuse the free-form `notes` string with a colon-delimited convention (`awaiting-ruling-recheck`, `blocked-escalated:Permanent:<reason>`) rather than adding a new `queue.json` field | `queue-dag.md` § Field rules |
| Cite, don't restate, across `.md` reference files | Every cross-file reference in this repo's `src/references/*.md` is a citation (`` `file.md` § Section ``), never a paraphrase-and-drift copy | pervasive — see any `src/references/*.md` file |
| Fixture-per-shape testing | One fixture JSON per valid/invalid shape variant under `fixtures/worker-json/`, wired into `scripts/validate-worker-json.test.ts` via the `expectValid`/`expectInvalid` helpers | `scripts/validate-worker-json.test.ts:20-27` |

## Database/API Schema Changes

**Worker JSON return contract** (not a database schema, but the codebase's own `V-API-01`-audited
contract): additive only. New enum member `partial` on six existing `status` fields
(`PLANNER_STATUSES`, `IMPLEMENTER_STATUSES`, `REVIEWER_STATUSES`, `ROUTE_STATUSES`,
`INVESTIGATOR_STATUSES`, `HUNTER_STATUSES`); new optional top-level fields `phase_reached` and
`partial_result` (object), present only when `status === 'partial'`. No existing field is
renamed, removed, or has its meaning changed — every existing fixture and every existing
`status: complete|blocked|error|ready` payload validates identically before and after.

`queue.json`: no schema change. `notes` (already `string | null`) carries the new
`partial-flush:<phase>:branch=<b>:disposition=<d>:remaining=<r>` convention as a value, not a
new field.

`checkpoint-protocol.md`: `stop_kind` gains one enum member (`flushed`); `worker_state` gains one
enum member (`flushed`). Both are existing fields (`checkpoint-protocol.md` § Fields).

### Design Decision — new `status` value, not a qualifier

The issue asks explicitly whether this is a new status value or a qualifier on an existing one.
**Decision: new value (`partial`), not a qualifier on `complete` or `blocked`.**

- **Alternatives considered**: (a) `status: complete` + a `completeness: partial` qualifier —
  rejected because `phase-implement.md`'s #204/#309 holds key specifically on `status:
  complete`, and a qualifier would force every future hold-reader to check two fields instead of
  one to know whether completion claims apply; a worker or a future reviewer misreading the
  qualifier would silently re-trigger both holds' evidence bar for work that was never claimed
  finished. (b) `status: blocked` + a `blocked_reason: partial-flush` — rejected because
  `blocked` already means "the worker could not proceed and is asking for help" (Bugfix Gate
  escalation, hypotheses-exhausted); a `stop --now` interrupt is not that — the worker did not
  get stuck, it was told to stop.
- **Choice**: a third top-level value, structurally exclusive with both, so every existing
  `if (status === 'complete')` / `if (status === 'blocked')` branch in the six validators
  continues to mean exactly what it already means with zero re-audit, and the new `partial`
  branch is purely additive.
- **Confidence**: High — this is the same shape decision `stop --now` leg A already made one
  level up (a third **tier**, not a flag on the existing two), and reusing that shape at the
  worker-return layer keeps the two legs consistent (`V-INT-01`).

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run `bun run verify` and `bun test` on `ac80755` through
  `with-test-lock`. — **AC**: `52/52` checks, `1107 pass / 0 fail`, both quoted verbatim in
  completion evidence.

- [ ] **Write failing tests for the schema** (`scripts/validate-worker-json.test.ts` +
  `fixtures/worker-json/`): add fixtures `implementer-partial.json` (valid: `status: partial`,
  `phase_reached: implement`, full `partial_result` object with `worktree_disposition: pushed`),
  `implementer-partial-missing-work-done.json` (invalid: empty `work_done`),
  `implementer-partial-missing-branch-when-pushed.json` (invalid: `worktree_disposition: pushed`
  with `branch: null`), `planner-partial.json`, `reviewer-partial.json`, `router-partial.json`,
  `investigator-partial.json`, `hunter-partial.json` (one valid fixture per remaining role,
  minimal `partial_result`). Add matching `test()` calls in
  `scripts/validate-worker-json.test.ts`'s six `describe` blocks — **AC**: `bun test
  scripts/validate-worker-json.test.ts` fails (new tests reference an enum value and object shape
  that do not exist yet).

- [ ] **`scripts/lib/worker-json/constants.ts`**: add
  `export const PARTIAL_STATUS = 'partial' as const;`, append `PARTIAL_STATUS` to
  `PLANNER_STATUSES`, `IMPLEMENTER_STATUSES`, `REVIEWER_STATUSES`, `ROUTE_STATUSES`,
  `INVESTIGATOR_STATUSES`, `HUNTER_STATUSES`; add
  `export const WORKTREE_DISPOSITIONS = ['pushed', 'clean', 'dirty-uncommitted'] as const;` and
  `export const PARTIAL_PHASES = ['handle', 'plan', 'implement', 'review'] as const;` (a local,
  deliberately separate list from `scripts/lib/build/facts.ts`'s `PHASE_NAMES` — that module is
  build-time doc-generation only and no `scripts/lib/worker-json/*` file imports from
  `scripts/lib/build/*` today; introducing that cross-import for one shared array is a worse
  coupling than the four-string duplication, `V-KISS-01`). — **AC**: file compiles
  (`bun run scripts/lib/worker-json/constants.ts` has no syntax errors); the six status arrays
  each include `'partial'` (grep-verifiable).

- [ ] **`scripts/lib/worker-json/shared-validators.ts`**: add
  `validatePartialResult(data: Record<string, unknown>): string[]` validating: `phase_reached`
  present, string, member of `PARTIAL_PHASES`; `partial_result` present, object; within it,
  `work_done` non-empty string, `work_remaining` non-empty string, `worktree_disposition`
  present and a member of `WORKTREE_DISPOSITIONS`; `branch` is a non-empty string when
  `worktree_disposition === 'pushed'`, else `null`. Mirror the existing style of
  `validateAcResultsArray`/`validateVisualEvidenceArray` in the same file (array-of-strings
  return, one message per violation). — **AC**: unit-testable in isolation via the new
  `partial-ingest.test.ts` (Task 8) importing it directly.

- [ ] **Wire the six validators**: in each of
  `validators/{implementer,planner,reviewer,router,investigator,hunter}.ts`'s top-level
  `validate<Role>()` function, add `if (data.status === 'partial') { errors.push(...
  validatePartialResult(data)); }` alongside the existing `status === 'complete'`/`'blocked'`
  branches (implementer's is at `validators/implementer.ts:109-115`; the other five follow the
  same dispatch shape — reviewer/router/hunter currently have no `blocked` branch, so `partial`
  is their first non-`complete` branch). — **AC**: `bun test
  scripts/validate-worker-json.test.ts` — every fixture added in Task 2 now passes/fails as
  intended (valid fixtures produce `[]`, invalid ones produce a non-empty error array).

- [ ] **`scripts/lib/worker-json/partial-ingest.ts`** (new file): export
  `buildPartialFlushNotes(phaseReached: string, branch: string | null, disposition: string,
  workRemaining: string): string`, a pure function producing the
  `partial-flush:<phase>:branch=<b|none>:disposition=<d>:remaining=<r>` string documented in
  `orchestrator-runtime.md` § Partial-result ingest (Task 9), truncating `workRemaining` to one
  line (strip newlines) — this is the codebase's single source for the `notes` convention this
  feature introduces, cited by the orchestrator-runtime.md prose rather than the prose
  re-deriving the format independently (`V-DRY-01`). — **AC**: exported and importable.

- [ ] **`scripts/lib/worker-json/partial-ingest.test.ts`** (new file, end-to-end AC): (a) unit
  tests for `buildPartialFlushNotes` covering `branch: null` → `branch=none`, and newline
  stripping in `workRemaining`; (b) a **validation-into-queue-mutation** test: read
  `implementer-partial.json`, assert `validateWorker('implementer', data)` returns `[]`, then
  call `buildPartialFlushNotes(data.phase_reached, data.partial_result.branch,
  data.partial_result.worktree_disposition, data.partial_result.work_remaining)` and assert the
  resulting string matches the documented format, then construct a minimal in-memory
  `queue.json`-shaped object (`{ issues: { '492': { phase: 'implement', status: 'in-flight',
  notes: null, ... } } }`), apply the ingest procedure's step 1/2 by hand (`phase` stays
  `'implement'`, `status` becomes `'blocked'`, `notes` becomes the built string), and run it
  through `bun run scripts/lib/state-write-guard.ts`-equivalent shape checks (entity count
  unchanged, `issues` key present) to confirm a partial-flush mutation is a valid queue write per
  `blackhole-state.md` § Write protocol. — **AC**: this test passes and is the artifact satisfying
  the issue's "test exercising a partial return end-to-end through validation and into queue
  mutation" checklist item.

- [ ] **`src/references/worker-schemas.md`**: add the `## Partial result (\`status: partial\`,
  \`stop --now\` leg B, issue #492)` section (full text specified below — insert immediately
  after the existing `## Flush request` section, before `## Orchestrator validation`). —
  **AC**: `grep -c "^## Partial result" src/references/worker-schemas.md` → `1`; the JSON example
  block validates against the schema built in Tasks 3-5 (copy it into a fixture and run
  `validateWorker`).

  ~~~markdown
  ## Partial result (`status: partial`, `stop --now` leg B, issue #492)

  A worker's answer to the Flush Request (§ Flush request above) — the response shape that
  section deliberately left undefined. `status: partial` is now a valid value on every role's
  status enum (`planner`, `implementer`, `reviewer`, `router`, `investigator`, `hunter`) via one
  shared `PARTIAL_STATUS` constant appended to each role's enum array
  (`scripts/lib/worker-json/constants.ts`) — composed onto each role's existing return shape,
  never a parallel schema (`V-DRY-01`, the issue's own framing: "a partial result is not a
  smaller complete result").

  ```json
  {
    "status": "partial",
    "phase_reached": "implement",
    "partial_result": {
      "work_done": "Implemented the endpoint and its unit tests; PR not yet opened.",
      "work_remaining": "Open PR, run lint, write PR description.",
      "worktree_disposition": "pushed",
      "branch": "blackhole/issue-492"
    }
  }
  ```

  | Field | Values | Required |
  |-------|--------|----------|
  | `status` | `partial` | yes |
  | `phase_reached` | `handle` \| `plan` \| `implement` \| `review` (`queue-dag.md`'s phase enum, reused) | yes |
  | `partial_result.work_done` | non-empty string | yes |
  | `partial_result.work_remaining` | non-empty string | yes |
  | `partial_result.worktree_disposition` | `pushed` \| `clean` \| `dirty-uncommitted` | yes |
  | `partial_result.branch` | string \| `null` | required when `worktree_disposition: pushed`, else `null` |

  **Not a smaller `complete`.** `evidence` and `sprint_contract_status`/`ac_results[]` (§§ above)
  stay absent — both hold conditions key on `status: complete` specifically
  (`phase-implement.md` §§ Unverified-claim hold, Sprint Contract hold), which a partial return
  never claims. The honesty bar is narrative (`work_done`/`work_remaining` non-empty,
  structurally enforced by `scripts/validate-worker-json.ts`), deliberately weaker than
  `evidence`'s `{command,result}` pair: a worker mid-flush inside its 20-minute grace window
  (`phase-stop.md` § `stop --now` tier step 2) cannot always re-run verification before
  returning.

  **`worktree_disposition: dirty-uncommitted`** names the genuinely-incomplete case the issue
  calls out — the Flush Request's obligation 3 ("commit and push whatever is already changed")
  was not satisfiable in the grace window. It never authorizes worktree removal:
  `blackhole-protocol.md` § Branch & Worktree Hygiene's dirty-check refusal applies exactly as to
  any other dirty tree.

  **Consumer**: `orchestrator-runtime.md` § Triage's Partial-result ingest procedure — queue
  phase never advances past `phase_reached`; disposition and branch are recorded via the
  existing free-form `notes` convention (`queue-dag.md`), never a new queue schema field.
  ~~~

- [ ] **`src/references/orchestrator-runtime.md`**: (a) in the existing Triage step 3 sentence
  ("Apply queue/ledger mutations per role..."), append: "**Exception**: a completed worker
  returning `status: partial` (`worker-schemas.md` § Partial result) skips this per-role branch
  entirely — see § Partial-result ingest below." (b) insert two new subsections between the
  numbered Triage list and `### Turn-end gate`:

  ~~~markdown
  ### Partial-result ingest (`status: partial`, `stop --now` leg B, issue #492)

  Applies instead of step 3's normal per-role mutation branch, still serially, one worker at a
  time (`blackhole-state.md` § Single-writer invariant, unchanged):

  1. **Phase**: leave `queue.json`'s `phase` at `partial_result.phase_reached` — never advance on
     a partial return, however much work looks done.
  2. **Status & notes**: set `status: blocked`, `notes:` the string built by
     `scripts/lib/worker-json/partial-ingest.ts`'s `buildPartialFlushNotes()` — reusing the
     existing free-form `notes` convention (`queue-dag.md`), same pattern as
     `awaiting-ruling-recheck`/`blocked-escalated:Permanent:<reason>`, not a new queue schema
     field. `status: blocked` is a scheduling label ("needs a human or a resumed worker"), not a
     claim about the work.
  3. **Worktree safety**: `worktree_disposition: dirty-uncommitted` never authorizes worktree
     removal — `blackhole-protocol.md` § Branch & Worktree Hygiene's dirty-check refusal applies
     unchanged. `pushed` leaves the worktree eligible for the same mergeable-release conditions
     as any other worktree; a partial branch with no open PR simply never meets them yet.
  4. **Never drop**: append `new_findings` (if any) exactly as any other return would
     (`blackhole-protocol.md` § Never drop findings does not suspend for a partial return).
  5. **Resume**: the next turn that dispatches this issue reads the `notes` string from step 2,
     re-spawns the same role at `phase_reached`, and briefs it with `work_done`/`work_remaining`
     verbatim in the 5-Field Delegation Contract's Objective field — the same
     Failed-Approaches-entries convention already used to avoid re-attempting dead ends (§ Error
     Classification above, cited not restated) — so the resumed worker continues instead of
     restarting from zero.

  ### Interaction with the Unverified-claim hold (#204) and Sprint Contract hold (#309)

  Both holds key on `status: complete` specifically (`phase-implement.md` §§ Unverified-claim
  hold, Sprint Contract hold) — a `status: partial` return never claims completion, so neither
  hold can fire on it; this is the direct consequence of each hold's own stated trigger, not a
  bypass by omission. The gap that would otherwise open — a worker dodging both holds' evidence
  bar by returning `partial` instead of an under-verified `complete` — is closed structurally:
  `scripts/validate-worker-json.ts` requires `partial_result.work_done`/`work_remaining`
  non-empty (`worker-schemas.md` § Partial result), and step 1 above's phase-freeze means the
  issue re-enters the very same phase's `complete`-time gate (evidence, Sprint Contract) on its
  next genuine completion — #204 and #309 are deferred past a partial return, never permanently
  bypassed.
  ~~~

  — **AC**: `grep -c "### Partial-result ingest" src/references/orchestrator-runtime.md` → `1`;
  prose explicitly names both #204 and #309 (grep-verifiable).

- [ ] **`src/references/phase-stop.md`** — five targeted edits to the already-shipped `stop
  --now` tier text:
  1. Step 3 ("Cooperative return"): replace with — a worker that returns within its grace window
     is triaged by its actual `status` (`worker-schemas.md` § Partial result, issue #492): a
     genuine `complete`/`ready` return is triaged like a drain-tier natural return, tag
     `worker_state: drained`; a `status: partial` return runs `orchestrator-runtime.md` §
     Triage's Partial-result ingest procedure instead, tag `worker_state: flushed`.
  2. Step 6 (checkpoint `stop_kind`): replace the two-branch rule with a three-way priority —
     `killed` if any worker fell through to step 4 (unchanged, worst case wins); else `flushed`
     if any cooperative worker returned `status: partial` (issue #492 — the common case, since
     `stop --now` exists to interrupt unfinished work); else `drained` if every cooperative
     return was a genuine `complete`/`ready` (the edge case leg A left open).
  3. Exit Invariants: extend invariant 1's bolded clause to note a `flushed` entry clears via the
     Partial-result ingest procedure; extend invariant 2's clause to note a flushed return's
     `work_done`/`work_remaining` (not fresh `evidence`) is the persisted record; extend
     invariant 3's clause to note `stop_kind: flushed` is now a real, emitted value; extend the
     resume-report invariant to enumerate three per-worker outcomes (`drained`/`flushed`/
     `killed`) instead of two.
  4. Checkpoint fields section: replace the "`flushed` stays reserved... do not emit" sentence
     with — `stop_kind` values now `drained` \| `killed` \| `flushed` \| `null`; `worker_state`
     values now `drained` \| `flushed` \| `killed`; `flushed` is emitted per step 6's priority
     rule above.
  5. Non-goal section: replace "The partial-result response schema and its orchestrator-side
     ingest are #492's job, not this issue's." with "The partial-result response schema and its
     orchestrator-side ingest now live at `worker-schemas.md` § Partial result and
     `orchestrator-runtime.md` § Partial-result ingest (issue #492) — this section's non-goal was
     scoped to leg A (#491) only."
  — **AC**: `grep -c "flushed" src/references/phase-stop.md` increases from its current count;
  no remaining occurrence of the string "reserved for #492" in the file (grep returns 0).

- [ ] **`src/references/checkpoint-protocol.md`** § Fields: update the `stop_kind` row to
  `` `drained` \| `killed` \| `flushed` \| `null` `` with a citation to `phase-stop.md`'s step 6
  priority rule; update the `worker_state` row to `` `drained` \| `flushed` \| `killed` `` with a
  citation to `phase-stop.md`'s step 3 (fixing the row's stale "tags a killed worker's row"
  phrasing to "tags a stopped worker's row" while touched — Scout Check, in-diff-boundary only).
  — **AC**: both table rows list `flushed`; `grep -c "flushed" checkpoint-protocol.md` → ≥1.

- [ ] **`scripts/lib/build/facts.ts`**: bump
  `CONTENT_GATE_BUDGETS['src/references/worker-schemas.md'].maxFileLoc` from `918` to the actual
  post-edit line count (`wc -l src/references/worker-schemas.md`) plus a small margin (target:
  the smallest multiple of 10 at or above `actual + 10`, mirroring PR #523's restore-headroom
  approach rather than shaving the margin to zero). Do not touch `maxSectionLoc` (179) unless the
  new section alone exceeds it (it should not — the drafted section above is ~50 lines). — **AC**:
  `bun run verify` includes a passing `V-CONTENTGATE-01` result for this file post-edit (see
  Risks — this is the constraint most likely to actually block CI if skipped).

- [ ] **Verify Integrity**: `bun run verify` (52/52) and `bun test` (full suite, 0 fail) through
  `with-test-lock`, plus `bun run build` to regenerate the dist trees named in Touch-Paths. —
  **AC**: both green, full output quoted in completion evidence; `git status` shows only the
  Touch-Paths files (plus generated trees) changed.

## Sprint Contract

Every Task Breakdown item above carries its own `— **AC**:` condition; this section is the
closure checklist an implementer resolves each to `PASS`/`FAIL`/`N/A` before returning
`status: complete`:

1. Baseline suite green on `ac80755` — PASS/FAIL.
2. New fixtures + tests fail before the schema lands — PASS/FAIL.
3. `constants.ts` compiles, six status arrays include `partial` — PASS/FAIL.
4. `validatePartialResult` exists and is unit-testable — PASS/FAIL.
5. All six validators dispatch `partial` correctly — PASS/FAIL.
6. `buildPartialFlushNotes` exported and correct — PASS/FAIL.
7. End-to-end validation-into-queue-mutation test passes — PASS/FAIL.
8. `worker-schemas.md` § Partial result present and schema-valid — PASS/FAIL.
9. `orchestrator-runtime.md` § Partial-result ingest present, cites #204 and #309 — PASS/FAIL.
10. `phase-stop.md`'s five edits land, no stale "reserved for #492" text remains — PASS/FAIL.
11. `checkpoint-protocol.md` § Fields updated — PASS/FAIL.
12. Content-gate budget bumped and passing — PASS/FAIL.
13. Full verify + test + build green — PASS/FAIL.

Definition of done for any task without a narrower AC: all tests and linters pass.

## Execution Strategy & Stop Conditions

| Risk | Mitigation | Stop condition |
|---|---|---|
| `src/references/worker-schemas.md` content-gate ceiling (918 LOC, currently 886 LOC — only **32 lines of headroom**) is breached invisibly, exactly as happened at turn 4 when #514 hit 918/918 and #515's +1 line would have silently broken `V-CONTENTGATE-01` (caught only by simulating the merge, not by git/MERGEABLE/CI) | Task "facts.ts" above bumps `maxFileLoc` in the same PR as the section addition, computed from the real post-edit `wc -l`, not estimated in advance | If `bun run verify` reports a `V-CONTENTGATE-01` FAIL for `worker-schemas.md` after the section lands and before the budget bump, halt and fix the budget before any other task — never merge with this check red |
| The drafted `## Partial result` section (~50 lines) pushes the file from 886 to ~936 LOC, already past today's 918 ceiling before any budget change | Explicit numbers stated here and in Task "facts.ts"; the bump is a Touch-Path in this plan, not an afterthought | If the actual diff lands materially larger than ~50 lines (e.g. >80), reconsider trimming the new section rather than only raising the ceiling further — a growing ceiling with no corresponding trim is the same failure mode `#473`/PR #523 already had to fix once |
| Cross-cutting change to 6 validator files + constants.ts risks a typo silently widening one role's enum incorrectly (e.g. pasting the wrong array name) | Each role's fixture (Task 2/5) exercises its own enum member independently — a wrong-role paste fails that role's specific test, not a shared one | If any of the 6 `expectValid('<role>', '<role>-partial.json')` tests fail after wiring, stop and re-check the specific validator file's dispatch branch before proceeding to the next role |
| `#558` is editing `src/agents/implementer.md` this wave; this plan's schema addition is purely additive to `worker-schemas.md`/validators and does not require an implementer.md change, but a merge race is still possible if #558 also touches `worker-schemas.md` | Confirmed via `git show 9716ee3` and current `worker-schemas.md` content that #558's likely scope (implementer prompt/gate prose) does not overlap the new `## Partial result` section's insertion point (end of file, after § Flush request) | If `bun run verify`/merge shows a conflict in `worker-schemas.md` against #558's branch, resolve by keeping both sections — they are additive and independent, not competing edits |
| #566 (8 read-only agents' returns lost this wave, on-disk transcripts were dangling symlinks) is a live instance of the exact failure mode a partial-result-via-return-value-only design inherits | This plan's design already routes the durable half of the signal through `queue.json`'s `notes` field (written by the *orchestrator*, once the return is received) rather than relying solely on the worker's return surviving transport — but it does **not** solve #566 itself: if the return never reaches the orchestrator, no ingest happens regardless of this schema's shape | Do not treat this plan as a fix for #566 — it is out of scope (per the delegation's explicit instruction not to block on or absorb #566). If #566 recurs during this issue's own implementation (a partial-return worker's transcript goes missing), that is new evidence for #566, not evidence this plan is wrong |
| `partial_result.branch`/`worktree_disposition` fields describe worker self-reported state, not verified state | The orchestrator's existing dirty-check (`recovery-protocol.md` §2, cited in the ingest procedure) is the actual verification; the worker's self-report is documentation for the resume operator, never a substitute for that check | If a resumed operator finds `worktree_disposition: pushed` but the branch has unpushed commits (a worker lied or the push itself failed silently), the dirty-check/drift-heal machinery (unchanged by this plan) is what catches it — not this schema |

## Verification section

- `bun run verify` — baseline: **52/52** green on `ac80755`. Post-change: must remain 52/52
  (content-gate check re-evaluated against the bumped budget, `EXPECTED_CHECK_COUNT` unchanged —
  no new check file is added by this plan).
- `bun test` — baseline: **1107 pass / 0 fail** on `ac80755`. Post-change: full suite green plus
  the new tests in `scripts/validate-worker-json.test.ts` and `scripts/lib/worker-json/partial-ingest.test.ts`.
- Both run through the `with-test-lock` wrapper (mandatory per `resource-frugal-testing.md` on
  this workstation) — never bare `bun test`/`bun run verify`.
- `V-SCHEMA-01` is unaffected (it validates a fixed list of `fixtures/*.example.json` files, not
  `fixtures/worker-json/*` — confirmed by reading `scripts/checks/schema.check.ts`); the new
  `fixtures/worker-json/*.json` files are exercised solely by
  `scripts/validate-worker-json.test.ts`, per existing convention.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS |
| `ac_mapping` | PASS |
| `critical_files_exist` | PASS — no `## Critical Files` entries to Glob (section explicitly empty) |
| `mitigation_concrete` | PASS — every Execution Strategy row pairs its risk with a testable "if X then halt/fix/reconsider" stop condition |
