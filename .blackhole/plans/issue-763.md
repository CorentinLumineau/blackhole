---
issue: #763
plan_base_commit: 0a7ec157
track: quick
task_type: bugfix
threat_screen_passed: null
ui_gate: null
---

# Plan - Issue #763

## Objective
Add `environmental_blocker` to the `escalation_trigger` enum (`ESCALATION_TRIGGERS`) so an
`implementer` whose work is already complete and verified — only blocked on a delivery-boundary
command (`git push`, `gh pr create`, a dependency install) failing because of network/DNS/
forge/registry unavailability — can report that distinctly from `failed_attempts` (a code-level
fix that is still wrong). `orchestrator-dispatch.md` § Escalation dispatch currently routes any
`escalation_trigger` other than `merge_conflict_semantic` to a root-cause `investigator` spawn;
without this value, an environmental outage is forced into `failed_attempts` and wastes an
investigator spawn root-causing a PR that has no code defect. The new branch is modeled on the
existing `merge_conflict_semantic` branch — the precedent non-investigator path.

**Resolved from repo, not escalated** (full-autonomy mode):
- **Enum value name** → `environmental_blocker`. Matches the issue title's own phrasing and the
  existing `genuine | environment` classification vocabulary `ci-diagnosis.md`'s
  `scripts/ci-diagnosis.ts` already emits (`src/references/ci-diagnosis.md:14-34`) — reusing the
  established "environment" term rather than inventing a new one (`V-INT-01`).
- **`blocked_step` field** → optional string, not required. Unlike `conflict_hunks[]` (required
  for `merge_conflict_semantic` because the orchestrator needs per-hunk detail to hand the owner
  at the HITL gate), the orchestrator's new branch needs no per-field payload to decide its
  action — `blocked_step` is a human-readable hint only (e.g. `"git push"`, `"gh pr create"`).
- **Dispatch action for the new branch** → do not invent a bespoke retry-then-escalate counter.
  The campaign already has one: `checkpoint-protocol.md` § Blocked-Iteration Counter /
  `src/agents/orchestrator.md` § HITL's "Blocked-Iteration Escalation" bullet auto-escalates any
  issue stuck at `status: blocked` for 3 consecutive turns to `blocked-escalated:<class>:<reason>`
  and surfaces it to the coordinator. Reusing that as the backstop (classified `Transient` per
  `orchestrator-runtime.md` § Error Classification, which already lists "network timeouts") means
  the new branch only needs to (a) not spawn `investigator`, (b) re-spawn `implementer` to retry
  the blocked step, and (c) let the existing counter escalate to a human if it keeps failing —
  no new schema field, no new counter (`V-DRY-01`, `V-KISS-01`).

## Touch-Paths
- `scripts/lib/worker-json/constants.ts`
- `scripts/lib/worker-json/validators/implementer.ts`
- `scripts/validate-worker-json.test.ts`
- `fixtures/worker-json/implementer-blocked-environmental-blocker.json` (new)
- `fixtures/worker-json/implementer-blocked-environmental-blocker-no-step.json` (new)
- `fixtures/worker-json/implementer-blocked-environmental-blocker-bad-step-type.json` (new)
- `src/references/worker-schemas.md`
- `src/references/orchestrator-dispatch.md`
- `src/agents/implementer.md`

**Narrowed from the router's set**: `scripts/validate-worker-json.ts` is excluded — it is a
thin CLI re-export wrapper (`export { ..., validateWorker }` plus stdin/hook plumbing) with no
inline enum literal or help text listing trigger values (verified: zero matches for
`escalation|trigger|blocked_step` in the file). No line in it needs to change.

**Added beyond the router's set**: the three new `fixtures/worker-json/*.json` files. The new
tests in `scripts/validate-worker-json.test.ts` are fixture-driven (`expectValid`/
`expectInvalid` read JSON from `fixtures/worker-json/` — see Codebase Conventions below); they
cannot exist without their fixture files landing in the same PR.

**Deliberately out of scope**: `src/agents/orchestrator.md` § Human-in-the-Loop (HITL) &
Blocker Gating carries a "Semantic Merge-Conflict Blocker" bullet that mirrors
`orchestrator-dispatch.md`'s `merge_conflict_semantic` branch. A parallel "Environmental
Blocker" bullet there would be a nice-to-have symmetry, not a functional requirement — the
routing logic itself lives entirely in `orchestrator-dispatch.md`, which this plan does update.
Left as a discovery (see the JSON return `discoveries`), not touched, to keep this diff to the
router's declared surface (`V-SCOPE-02`).

## [docs_governance.enabled] Documentation Impact
`docs_governance.enabled: true` for this campaign. The three affected companion docs
(`worker-schemas.md`, `orchestrator-dispatch.md`, `implementer.md`) are themselves the
Touch-Paths above — this issue's entire change *is* a documentation-and-schema update, so there
is no additional consumer doc outside the declared scope. No `ARCHITECTURE.md` /
`documentation/decisions/INDEX.md` entry is needed: this is an enum-widening + dispatch-branch
addition to an existing, already-documented mechanism (ADR-004's `escalation_trigger` field),
not a new architectural decision or constraint.

## Codebase Conventions

| Touchpoint | Existing pattern | Cite |
|---|---|---|
| Enum extension | Append a new string literal to the `as const` array — no per-value comment unless the value needs disambiguating prose (compare `PARTIAL_STATUS`/`PARTIAL_PHASES`, which do have prose, vs. the bare `ESCALATION_TRIGGERS` list, which doesn't) | `scripts/lib/worker-json/constants.ts:19` |
| Optional-field type-only validation | `validateImplementerOptionalFields` checks presence + type only, no trigger-scoping — same shape as `new_findings`/`filed_issues` | `scripts/lib/worker-json/validators/implementer.ts:74-80` |
| Required-when-trigger validation (the pattern **not** reused here, and why) | `merge_conflict_semantic` requires non-empty `conflict_hunks[]` inside `validateImplementerBlockedFields` — reserved for fields the orchestrator's branch cannot act without; `blocked_step` is a hint, not a dependency, so it stays in the generic-optional bucket above | `scripts/lib/worker-json/validators/implementer.ts:54-59` |
| Fixture-driven enum/field tests | One JSON fixture per case under `fixtures/worker-json/`, loaded via `readFixture()`/`expectValid()`/`expectInvalid()` | `scripts/validate-worker-json.test.ts:17-28`, `:270-279`; fixture shape model: `fixtures/worker-json/implementer-blocked-merge-conflict.json` |
| Worker-schemas field documentation | Top-level field table row (enum values pipe-joined) + a dedicated `### <field>` subsection with a worked JSON example | `src/references/worker-schemas.md:261` (table row), `:300-317` (`escalation_trigger` / `conflict_hunks[]` subsections) |
| Non-investigator dispatch branch | A named `**<value>** branch` inside § Escalation dispatch, with its own numbered `queue.json` mutation / resume-rule steps, explicitly stating "do not spawn `investigator`" | `src/references/orchestrator-dispatch.md:104-115` (`merge_conflict_semantic` branch — the precedent this issue's hint names directly) |
| Campaign-wide error classification vocabulary | `Transient` \| `Permanent` \| `Partial/Corruption`, "network timeouts" already classified `Transient` — cite, never restate the table | `src/references/orchestrator-runtime.md:1-11` |
| Backstop escalation-to-human for an issue stuck `blocked` | Blocked-Iteration Counter, auto-escalates at count 3 via `notes: blocked-escalated:<class>:<reason>` | `checkpoint-protocol.md` § Blocked-Iteration Counter; `src/agents/orchestrator.md:134` |
| Delivery-boundary command that already exists in `implementer.md` | The push mechanics and post-push verification this new gate sits beside | `src/agents/implementer.md:345-364` (Explicit Git Targeting Gate) |
| Bugfix Gate's own escalation triggers (the thing `environmental_blocker` must not be conflated with) | `failed_attempts` / `touch_paths_overrun`, both `task_type: bugfix`-scoped | `src/agents/implementer.md:213-217` |

## Task Breakdown

- [ ] **TDD Baseline Verification**: Run the project's test suite scoped to
  `scripts/validate-worker-json.test.ts` first to verify all existing tests pass before touching
  any file. — **AC**: baseline run quoted in completion evidence (pass count, 0 fail).

- [ ] **Write Failing Tests + Fixtures (`V-TEST-01/02`)**: Add three fixtures under
  `fixtures/worker-json/`:
  - `implementer-blocked-environmental-blocker.json` — `{"status":"blocked","escalation_trigger":"environmental_blocker","blocked_step":"git push"}`
  - `implementer-blocked-environmental-blocker-no-step.json` — `{"status":"blocked","escalation_trigger":"environmental_blocker"}` (proves `blocked_step` is optional)
  - `implementer-blocked-environmental-blocker-bad-step-type.json` — `{"status":"blocked","escalation_trigger":"environmental_blocker","blocked_step":123}`

  Add three `test(...)` cases to `scripts/validate-worker-json.test.ts` inside
  `describe('validateWorker implementer', ...)`, immediately after the existing
  `merge_conflict_semantic` test pair (after line 279): `'valid blocked with
  environmental_blocker'` → `expectValid(...)`, `'valid blocked with environmental_blocker no
  blocked_step'` → `expectValid(...)`, `'invalid environmental_blocker blocked_step type
  confusion'` → `expectInvalid(...)`. Do not embed `#763` in the test description strings —
  match the existing untagged naming style in this `describe` block exactly (`V-DOC-06`; a
  regression test may carry its issue number in the function/test name only when the file's own
  convention already does that, and this file's convention does not).
  — **AC**: `bun test scripts/validate-worker-json.test.ts -t environmental_blocker` run and
  all three new cases fail (RED) — enum/field don't exist yet — with the failure output quoted
  in completion evidence.

- [ ] **Extend the enum (`scripts/lib/worker-json/constants.ts:19`)**: append
  `'environmental_blocker'` to the `ESCALATION_TRIGGERS` array. One-line change, no new comment
  (matches the bare-array convention row in Codebase Conventions above; do not add an
  issue-number comment — `V-DOC-06`).
  — **AC**: line 19 reads
  `['failed_attempts', 'touch_paths_overrun', 'hypotheses_exhausted', 'merge_conflict_semantic', 'environmental_blocker']`.

- [ ] **Validate `blocked_step` (`scripts/lib/worker-json/validators/implementer.ts`)**: in
  `validateImplementerOptionalFields`, add a presence+type-only check for `blocked_step`
  (mirrors the `new_findings`/`filed_issues` block at lines 74-80 — do not add trigger-scoping,
  per the Codebase Conventions row above):
  ```ts
  if ('blocked_step' in data && data.blocked_step !== undefined && !isString(data.blocked_step)) {
    errors.push('blocked_step: expected string');
  }
  ```
  — **AC**: `bun test scripts/validate-worker-json.test.ts -t environmental_blocker` — all three
  new cases pass (GREEN), quoted in completion evidence; no other test in the file regresses
  (full-file run also quoted).

- [ ] **Document the field (`src/references/worker-schemas.md`)**:
  1. Top-level field table row (currently `` | `escalation_trigger` | `failed_attempts` \|
     `touch_paths_overrun` \| `merge_conflict_semantic` | no, optional... | ``): append
     `` \| `environmental_blocker` `` to the enum-values cell.
  2. Add a new row `` | `blocked_step` | string | no, optional — only meaningful when
     `escalation_trigger === "environmental_blocker"` | ``.
  3. In the `### escalation_trigger` subsection (currently listing `failed_attempts` \|
     `touch_paths_overrun` \| `merge_conflict_semantic`), append `environmental_blocker` to the
     value list and one sentence: a delivery-boundary command (push, PR creation, dependency
     install) failed for an infrastructure/environment reason, not a code defect; the
     implementation itself may already be complete and verified. Cross-reference
     `orchestrator-dispatch.md` § Escalation dispatch's new branch — never `investigator` for
     this value, same "Consumers:" line style already used for `merge_conflict_semantic`.
  4. Add a `### blocked_step` subsection (optional field) modeled on the existing
     `### conflict_hunks[]` subsection's structure (one-line field table, one sentence of
     semantics) — `blocked_step` is optional even when `escalation_trigger ===
     "environmental_blocker"` (contrast explicitly with `conflict_hunks[]`, which is required
     for its trigger value).
  — **AC**: all four edits present; grep for `environmental_blocker` in
  `src/references/worker-schemas.md` returns at least 3 matches (table row, subsection value
  list, cross-reference sentence).

- [ ] **Add the dispatch branch (`src/references/orchestrator-dispatch.md` § Escalation
  dispatch)**:
  1. Update the "Trigger condition" line (currently `(failed_attempts, touch_paths_overrun, or
     merge_conflict_semantic — worker-schemas.md § escalation_trigger)`) to append
     `, or environmental_blocker`.
  2. Insert a new `**environmental_blocker` branch** (issue #763)** immediately after the
     existing `merge_conflict_semantic` branch (after line 115) and before the "For
     `failed_attempts` or `touch_paths_overrun` only" paragraph, with these steps:
     - **Do not spawn `investigator`** — the failure has no code to root-cause.
     - `queue.json` mutation (atomic `.tmp` + `mv`, `blackhole-state.md` § Write protocol): set
       `status: blocked`, `notes: "environmental-blocker:<blocked_step or 'unspecified'>"` —
       reusing the existing free-form `notes` convention, not a new schema field.
     - Re-spawn `implementer` directly (not `investigator`) on the same issue/branch/worktree,
       using the same 5-Field Delegation Contract shape as the `failed_attempts`/
       `touch_paths_overrun` branch's investigator spawn below it, but scoped narrowly: Objective
       = "retry the blocked delivery step only — `<blocked_step>` — the implementation itself is
       already complete and verified; do not re-run the TDD cycle."
     - **Backstop, no new counter**: cross-reference (never restate) `checkpoint-protocol.md` §
       Blocked-Iteration Counter / `src/agents/orchestrator.md` § HITL's existing
       "Blocked-Iteration Escalation" bullet — an issue that stays `blocked` for 3 consecutive
       turns already auto-escalates to `blocked-escalated:<class>:<reason>` and surfaces to the
       coordinator, so a repeatedly-failing environmental retry converges on the same HITL path
       `merge_conflict_semantic` reaches directly, without a bespoke counter. Classify this
       trigger's class as `Transient` per `orchestrator-runtime.md` § Error Classification
       (which already lists "network timeouts" — cite, do not restate the table).
  — **AC**: `grep -n "environmental_blocker" src/references/orchestrator-dispatch.md` returns at
  least 2 matches (trigger-condition line, new branch heading); the new branch text contains the
  literal phrase `do not spawn` (case-insensitive) confirming the non-investigator routing is
  stated explicitly, not left implicit.

- [ ] **Document the escalation source (`src/agents/implementer.md`)**: add a new subsection
  `### Environmental Blocker Escalation (unconditional, issue #763)` immediately after
  `### Explicit Git Targeting Gate (unconditional, issue #516)` (after line 364, before `##
  Carry Staged Artifacts`), stating:
  - **Unconditional** — applies to every execution mode and plan track, not gated on
    `task_type: bugfix` (contrast with the Bugfix Gate's `failed_attempts`/
    `touch_paths_overrun`, which are `task_type: bugfix`-scoped).
  - **Trigger**: a delivery-boundary command (the push covered by the Explicit Git Targeting
    Gate above, PR creation, or a required dependency install) fails on a network/DNS/forge/
    registry-unavailability error — not a test failure, not a merge conflict, not a lint/type
    error, and not the Explicit Git Targeting Gate's own SHA-mismatch case (that stays a
    wrong-branch finding, unrelated to this trigger).
  - **Return**: `status: blocked`, `escalation_trigger: "environmental_blocker"`, optional
    `blocked_step` naming the failed step in a few words (`"git push"`, `"gh pr create"`,
    `"bun install"`).
  - **Never conflate with `failed_attempts`**: `failed_attempts` means the fix itself is still
    wrong after repeated attempts and belongs to a root-cause investigation;
    `environmental_blocker` means the fix is already right and verified, only its delivery is
    blocked — using the wrong one misroutes a finished PR into a root-cause investigator spawn
    with nothing to investigate (the exact incident this issue was filed from).

  Also update the `## Return format` section's existing `escalation_trigger` sentence (currently
  `` escalation_trigger (optional, failed_attempts | touch_paths_overrun) is present only on
  status: blocked, set by the Bugfix Gate's escalation triggers above `` — line ~589) to append
  `` | environmental_blocker (set by the Environmental Blocker Escalation gate, not the Bugfix
  Gate) `` and note `blocked_step` is optional alongside it.
  — **AC**: `grep -n "environmental_blocker" src/agents/implementer.md` returns at least 3
  matches (new subsection heading, trigger bullet, Return-format sentence); no `#763` or any
  other issue/PR number appears inside the new subsection's body text (heading line is exempt —
  matches this doc's existing `(issue #NNN)` heading-labeling convention, e.g. line 345's
  `### Explicit Git Targeting Gate (unconditional, issue #516)`).

- [ ] **Verify Integrity**: run the full `scripts/validate-worker-json.test.ts` suite plus a
  repo-wide `bun test` scoped to `scripts/` (not the whole monorepo, to respect the resource
  policy) and confirm no regression. — **AC**: full suite green, quoted in completion evidence
  (command + pass/fail counts).

## Sprint Contract
Quick track — the blanket "all tests and linters pass" definition of done applies; the
per-task `— **AC**:` markers above are the narrower conditions each task must additionally
satisfy before the blanket check is trusted.

## Risk Mitigations (concrete, not advisory language)

- **Risk**: widening `ESCALATION_TRIGGERS` breaks the `investigator` validator, which imports
  the same constant. — **Mitigation**: `investigator.ts`'s validator only requires
  `escalation_trigger` to be a member of `ESCALATION_TRIGGERS` (`isString` + `pushEnumError`,
  `scripts/lib/worker-json/validators/investigator.ts:31-34`) and the investigator's own
  `escalation_trigger` is always hardcoded to `hypotheses_exhausted` at the call site
  (`worker-schemas.md:625-634`) — widening the shared enum cannot change investigator behavior.
  — **If false** (investigator test suite shows any failure after the enum change): halt and
  re-open this as a blocking finding before touching `orchestrator-dispatch.md` — do not proceed
  past the enum-widening task.
- **Risk**: the new orchestrator-dispatch.md branch is documentation-only prose — nothing
  mechanically enforces the orchestrator actually follows it at runtime. — **Mitigation**: this
  is the same enforcement model every existing branch in this section already has (the
  `merge_conflict_semantic` branch is prose too); no code path in this repo executes
  `orchestrator-dispatch.md` directly, so there is no different or weaker guarantee being
  introduced here. — **If false** (a future issue adds a mechanical dispatch-branch checker):
  that checker's own test suite is the gate, not this plan.
- **Risk**: a future `implementer` session reports `environmental_blocker` for something that is
  actually a code defect (misuse of the new trigger to dodge the Bugfix Gate's
  Root-Cause-Verification obligation). — **Mitigation**: the new implementer.md subsection's
  "Never conflate with `failed_attempts`" bullet states the discriminator explicitly
  (fix-is-wrong vs. fix-is-right-but-undeliverable); `reviewer.md` is out of this issue's
  declared Touch-Paths, so no reviewer-side audit is added by this plan — flagged as a
  discovery, not fixed here.
- **Risk**: the new fixtures collide with an existing filename under `fixtures/worker-json/`.
  — **Mitigation**: `ls fixtures/worker-json/ | grep -i environmental` returns nothing today
  (verified during planning) — the three new filenames are novel. — **If false** at implement
  time (a same-named fixture now exists from a concurrent PR): stop and rename before writing,
  do not overwrite silently.

## [Standard Only — advisory, run anyway for visibility] Quality Gate Results
| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — `escalation_trigger`/`blocked_step` shapes fully specified above (`V-API-01`) |
| `ac_mapping` | PASS — every task carries a machine-verifiable `— **AC**:` |
| `critical_files_exist` | PASS — no `## Critical Files` section (Quick track never emits one; all Touch-Paths files already exist except the three new fixtures, which are correctly listed under Touch-Paths, not Critical Files) |
| `mitigation_concrete` | PASS — every § Risk Mitigations bullet pairs its risk to a testable "if false → halt/stop/flag" condition, no bare "monitor"/"watch"/"be careful" |
