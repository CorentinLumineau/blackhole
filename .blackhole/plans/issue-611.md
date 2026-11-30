---
issue: 611
plan_base_commit: 2a11d6cd933b102743c05964553040e7d3cb0570
track: standard
task_type: refactor
threat_screen_passed: null
ui_gate: null
rulings_checked_at: 4
---

# Plan - Issue #611

## Objective

Stop orchestrator spawn briefs from hand-writing a worker's return-JSON skeleton inline — the
practice that let 7 of 8 `router` spawns emit a schema-invalid `status: "complete"` in turn 8
(`"complete"` is not a member of `ROUTE_STATUSES`,
`scripts/lib/worker-json/constants.ts:16`), and then let the orchestrator "correct" the one
compliant router into the invalid value. Four deliverables map 1:1 to the issue's four ACs:

1. State the SSOT-citation rule explicitly at the delegation-contract section (AC1/AC2).
2. Make explicit and unconditional the invariant that every recovered worker return — direct,
   transcript-recovered, or resend-recovered — passes `scripts/validate-worker-json.ts` before
   the orchestrator applies it to `queue.json`/`findings-ledger.json` (AC3).
3. Add a proportionate, advisory static detector for the exact failure shape (a literal
   `"status": "<value>"` skeleton in a committed doc whose value is outside that role's enum)
   (AC4).
4. Do not touch `router.md`/`validators/router.ts` (issue's own "Explicitly not this issue" —
   verified below: no drift exists) and do not foreclose #613's proposed `rationale` field.

## Verification of the issue's own claims (before planning on top of them)

- `scripts/lib/worker-json/constants.ts:16` — `ROUTE_STATUSES = ['routed', 'error',
  PARTIAL_STATUS]` (`PARTIAL_STATUS = 'partial'`). Confirmed: `complete` is not a member.
- `src/references/worker-schemas.md:540` (compiled table row) confirms the same enum in prose:
  `` | `status` | `routed` \| `error` | yes | ``.
- `src/agents/router.md:218,253` — the agent's own JSON examples already use `"routed"`/`"error"`
  correctly. No drift between `router.md`, `worker-schemas.md`, and `constants.ts` — the issue's
  "explicitly not this issue" framing is verified true, not assumed.
- `src/references/orchestrator-runtime.md:80` (Triage step 1) and
  `src/references/worker-schemas.md:913` (§ Barrier triage item 1) **already** state that a
  worker JSON is validated via `scripts/validate-worker-json.ts` before `queue.json` mutation,
  and this applies uniformly to case A (direct return) and case B (recovered via either rung of
  the Recovery ladder, `orchestrator-runtime.md:53-73`) — confirmed by reading both rungs: rung 1
  runs `--recover-transcript` (which validates internally), and rung 2 falls through to a retry
  of rung 1 on the resent content. **AC3 is therefore substantially already true in the shipped
  #610 mechanism** (`recovery-protocol.md:304-309`, `orchestrator-runtime.md:53-76`) — this
  plan's AC3 work is to make the invariant explicit, unconditional, and citable (a positive
  "do X" statement doesn't by itself forbid the "hand-extract and skip X" anti-pattern the
  incident actually exhibited), not to build new validation machinery from scratch.
- `documentation/reference/product-principles.md` (`rulings_revision: 4`) read in full: R-001
  (documentation floor), R-002 (merge-mode-no-default), R-003 (decision-gate executive
  summaries) — none constrains a spawn-brief/recovery-invariant/advisory-check change with no
  `documentation/` surface, no `merge_mode` interaction, and no owner-facing gate.
  `ruling_conflicts: []`.

## Touch-Paths

- `src/references/orchestrator-delegation.md` — the actual "5-Field Delegation Contract"
  section (`orchestrator.md`'s own copy is a verbatim pointer to this file — verified, no edit
  needed there). Add the no-inline-schema rule (AC1/AC2).
- `src/references/orchestrator-runtime.md` — § Triage step 1 and the Recovery ladder: make the
  validate-before-apply invariant explicit and unconditional across all three arrival paths, cite
  the new `V-BRIEF-01` (AC3).
- `src/references/blackhole-vcodes.md` — add two table rows: `V-BRIEF-01` (BLOCK) and
  `V-BRIEF-02` (WARN).
- `scripts/checks/inline-schema-drift.check.ts` (new file) — the AC4 advisory detector,
  registers `V-BRIEF-02`.
- `scripts/verify.inline-schema-drift.test.ts` (new file) — TDD tests for the above, following
  the existing `scripts/verify.<domain>.test.ts` naming convention (e.g.
  `scripts/verify.adr-status.test.ts`, `scripts/verify.vocabulary.test.ts`).
- `scripts/lib/build/facts.ts` — bump `EXPECTED_CHECK_COUNT` by exactly the number of new checks
  this PR's `runChecks()` contributes, read from a **live** `bun run scripts/verify.ts` run at
  implementation time, never hand-arithmetic (`.blackhole/config.json`
  `wave_scheduling.batched_checks_pr.constraints` — the existing rule for this exact file).
- Plus all generated dist trees per `scripts/lib/build/targets.ts` for the three edited
  `src/references/*.md` source files (`compileFolder('references', ...)` mirrors every
  `src/references/` file into `.claude/`, `.cursor/`, `skills/`, `codex-*`, `.agents/build/`,
  and `plugins/*`, verified at `scripts/lib/build/targets.ts:53-135`) — regenerated by `bun run
  build`, never hand-edited. The two new/edited `scripts/**/*.ts` files are not part of any
  compiled dist tree.

**Explicitly not touched** (verified, not assumed):

- `src/agents/router.md`, `scripts/lib/worker-json/validators/router.ts` — no drift exists (see
  Verification section above); the issue itself says this out of scope.
- `src/references/worker-schemas.md` — deliberately avoided. It is at 941/950 lines (9-line
  hard-ceiling headroom, `CONTENT_GATE_BUDGETS['src/references/worker-schemas.md']`,
  `scripts/lib/build/facts.ts:107`) and #575 is implementing against that same headroom in this
  wave. None of this issue's four ACs require a worker-schemas.md edit: AC1/AC2 target the
  delegation-contract section (a different file), AC3's invariant is already stated there (§
  Barrier triage item 1, § Orchestrator validation) and doesn't need restating, and AC4 reads
  role enums from `constants.ts` directly, never from worker-schemas.md prose.
- `src/references/orchestrator-dispatch.md` — contended with #603 this wave (team-lead
  instruction). AC2's own text offers an explicit alternative — "`orchestrator-dispatch.md` (or
  the delegation-contract section)" — and `orchestrator-delegation.md`'s own H2 heading is
  literally `## 5-Field Delegation Contract`, i.e. it *is* "the delegation-contract section".
  This plan resolves the contention by not touching the file at all, not by a careful minimal
  edit to it.
- `src/references/recovery-protocol.md` — its §10 already documents the recovery ladder
  correctly (verified above); no restatement needed. `orchestrator-runtime.md` is the single
  enforcement-site edit for AC3, per `blackhole-vcodes.md`'s own convention of citing one
  primary enforcement site per code.
- `src/agents/*.md` (all six worker agents) — no agent behavior changes; this is an
  orchestrator-prompt-construction and recovery-invariant fix, not a worker-side change.
- Issue #613 (router `rationale` field) — not solved here. Verified this plan's new rule text
  (Task 1 below) constrains *brief construction* ("what the orchestrator writes into the spawn
  prompt"), never *the return schema's field set* — so it does not foreclose #613 adding an
  optional `rationale` field to the Router return contract later.

## Documentation Impact

`docs_impact: true` (router). This plan's Touch-Paths **are** the affected documentation — the
edited `src/references/*.md` files are the campaign's own protocol specification, compiled
directly into the operative agent/reference dist trees. No separate `documentation/` tree file
needs updating:

- Search-before-write: grepped `documentation/` for "inline schema", "return-JSON skeleton",
  "delegation contract" — no existing doc covers this concern; none created (nothing here rises
  to the bar of a `documentation/` audit/investigation/ADR artifact — it is a protocol-source
  rule change and a small advisory check, both self-documenting in `src/`).
- No new `documentation/decisions/ADR-*.md`: this is not a novel architectural decision — it
  reinforces an existing convention (worker-schemas.md as SSOT, already established) and adds one
  advisory check, following `scripts/checks/`'s existing pattern verbatim. `needs_design: false`
  (router) is consistent with this.
- `ARCHITECTURE.md` § Active Constraints: no `plans/issue-611-analysis.md` exists (verified: not
  present in `.blackhole/plans/`), so the Trigger B seeding path is not reachable — not
  applicable.
- `DESIGN.md`: no UI surface touched — not applicable.

## Critical Files

- `src/references/blackhole-vcodes.md` — a `wave_scheduling.hot_files_max_one_per_wave` entry
  (`.blackhole/config.json`); malformed rows fail `bun run verify`'s `V-CITE-01`/`V-CITE-02`
  (`scripts/checks/vcode-citation.check.ts`) and `V-SEVSYNC-01`/`V-SEVSYNC-02`
  (`scripts/checks/vcode-severity-sync.check.ts`), which gate the whole campaign's verify run,
  not just this issue.
- `scripts/lib/build/facts.ts` — the second `wave_scheduling.hot_files_max_one_per_wave` entry;
  `EXPECTED_CHECK_COUNT` and `CONTENT_GATE_BUDGETS` are read by multiple unrelated checks.
- `src/references/orchestrator-runtime.md` — governs live `queue.json`/`findings-ledger.json`
  mutation triage for every worker role; an imprecise edit here risks changing *when* the
  orchestrator applies a return, not just documenting that it does.

## Codebase Conventions

| Concern | Convention | Touchpoint |
|---|---|---|
| `scripts/checks/*.check.ts` domain module shape | Pure `runChecks(): CheckResult[]` export, no side effects, glob-discovered by `verify.ts` (no central registry) | `scripts/verify.ts:6-25`; e.g. `scripts/checks/doc-health.check.ts`, `scripts/checks/adr-status.check.ts` — follow these two files' shape |
| Advisory (`WARN`) check result shape | `{ id: 'V-XXX', ok: true, detail?: '<findings joined>' }` — `ok` is always `true` for advisory codes; only BLOCK-severity checks ever return `ok: false` | `scripts/checks/doc-health.check.ts` (`evaluateFrontmatterPresence`), `scripts/checks/vcode-severity-sync.check.ts` header comment |
| Markdown tree walking | `walkMdFiles(dir)` / `walkMdFilesAbs(absDir)` — repo-relative or absolute `.md` file lists | `scripts/lib/check-common.ts:52-56` — reuse verbatim, do not re-implement (`V-INT-02`) |
| Role/status enum SSOT | Six `*_STATUSES` arrays (`PLANNER_STATUSES`, `IMPLEMENTER_STATUSES`, `REVIEWER_STATUSES`, `ROUTE_STATUSES`, `INVESTIGATOR_STATUSES`, `HUNTER_STATUSES`) keyed by the `Role` type (`'planner' \| 'implementer' \| 'reviewer' \| 'router' \| 'investigator' \| 'hunter'`) | `scripts/lib/worker-json/constants.ts`, `scripts/lib/worker-json/types.ts` — import and read directly; never hand-copy the enum values into the new check (`V-INT-02`) |
| V-code table row format | `\| V-CODE \| summary \| BLOCK\|WARN \| enforcement-site \|`, one primary enforcement site per code | `src/references/blackhole-vcodes.md` — follow the existing 80+ rows' exact format |
| Citation resolution for new V-codes | `vcode-citation.check.ts` requires the literal code string to appear inside the cited file (whole-file fallback if the `§`-section name doesn't resolve to a heading) | `scripts/checks/vcode-citation.check.ts:59-97` — the new check file's returned `id: 'V-BRIEF-02'` and the orchestrator-runtime.md prose citing `V-BRIEF-01` both satisfy this by construction |
| `EXPECTED_CHECK_COUNT` bump discipline | Set from a live verify run, never hand-arithmetic — explicit owner constraint for this exact hot file | `.blackhole/config.json` `wave_scheduling.batched_checks_pr.constraints[2]`; `scripts/lib/build/facts.ts:139-147` |
| `scripts/checks/*.check.ts` content-gate budget | `{ maxSectionLoc: 68, maxFileLoc: 218 }` glob-class budget | `scripts/lib/build/facts.ts:109` (`CONTENT_GATE_BUDGETS['scripts/checks/*.check.ts']`) |
| Test file naming for a new check domain | `scripts/verify.<domain>.test.ts`, sibling to the `.check.ts` file, not colocated in `scripts/checks/` | `scripts/verify.adr-status.test.ts`, `scripts/verify.vocabulary.test.ts` |
| Issue-number citation in reference prose | Reference docs under `src/references/`/`src/agents/` cite issue numbers freely in parentheses (e.g. `(issue #516)`, `(issue #454)`) — distinct from `mercure-implementation-rules.md`'s V-DOC-06, which scopes to *source code* comments, not protocol reference prose | `src/references/orchestrator-dispatch.md`, `src/references/orchestrator-runtime.md` — dozens of existing examples |

## Task Breakdown

- [ ] **TDD Baseline Verification**: `with-test-lock bun test` and `with-test-lock bun run
  scripts/verify.ts` to confirm current green baseline before any edit; quote pass/fail counts
  and the current `EXPECTED_CHECK_COUNT` mismatch status (if any) in completion evidence. —
  **AC**: baseline counts recorded, 0 pre-existing failures attributable to this issue's scope.

- [ ] **AC1/AC2 — No-inline-schema rule in `orchestrator-delegation.md`**: in the `## 5-Field
  Delegation Contract` section, extend item 2 (Output Format) and/or add a short paragraph
  immediately after the 5-item list (before `### Worker spawn model`) stating: field 2 states
  which fields this spawn needs filled and what to classify — it never restates the return
  schema's shape, field names, or enum values as a literal JSON skeleton; cite the SSOT instead,
  `worker-schemas.md § <Role>`. Include the reasoning: an inlined skeleton is a second source
  that can drift from the SSOT silently, and the worker faithfully follows whichever one it was
  given, wrong or not — cite the turn-8 incident concretely (a brief inlined `"status":
  "complete"` for a `router` spawn; `complete` is not in `ROUTE_STATUSES`; 7 of 8 routers
  correctly followed the brief into a schema-invalid return, and the one compliant router was
  then "corrected" into the invalid value on re-route). State explicitly that this constrains
  *brief construction*, not the return schema's own field set (so a future field addition, e.g.
  #613's proposed `rationale`, is unaffected). — **AC**: the compiled section contains the
  literal string `worker-schemas.md § <Role>` (or the exact per-role form,
  e.g. `worker-schemas.md § Router`) and the phrase "never restates" or equivalent explicit
  prohibition; `bun run build` regenerates every dist mirror without a cross-reference-integrity
  failure.

- [ ] **AC3 — Explicit, unconditional validate-before-apply invariant in
  `orchestrator-runtime.md`**: in § Triage, extend step 1 ("Parse and validate return JSON...")
  with an explicit sentence: this validation is unconditional across every arrival path — direct
  return (case A), transcript-recovered (Recovery ladder rung 1), and resend-recovered (rung 2)
  — the orchestrator never applies a worker's JSON to `queue.json`/`findings-ledger.json` from a
  hand-extracted or otherwise unvalidated payload. Cite the new code: `(V-BRIEF-01, BLOCK)`. —
  **AC**: the literal string `V-BRIEF-01` appears within § Triage's body (grep confirms); `bun
  run build` clean; no change to the Recovery ladder's actual steps (this task only adds an
  explicit prohibition sentence, not new mechanics — `git diff` on this file shows only additive
  lines within step 1's existing paragraph).

- [ ] **Add `V-BRIEF-01`/`V-BRIEF-02` rows to `blackhole-vcodes.md`**: insert two new table rows
  (see Codebase Conventions row format above) — `V-BRIEF-01` (BLOCK, enforcement site
  `orchestrator-runtime.md § Triage`) and `V-BRIEF-02` (WARN, enforcement site
  `scripts/checks/inline-schema-drift.check.ts`) — positioned near the other process/behavioral
  codes (e.g. after the `V-HOOK-01`/`V-HOOK-02` rows, same table). — **AC**: `bun run
  scripts/verify.ts` reports `V-CITE-01`, `V-CITE-02`, `V-SEVSYNC-01`, `V-SEVSYNC-02` all
  `ok: true` after this edit (run only after Tasks 3 and 5 below have landed the literal code
  strings in their cited files).

- [ ] **Write failing tests — `scripts/verify.inline-schema-drift.test.ts`**: cover, using
  in-memory or `fs.mkdtempSync`-fixture markdown content (follow
  `scripts/verify.adr-status.test.ts`'s fixture style):
  (a) a fixture file with a `## Router` heading and a fenced ` ```json ` block containing
  `"status": "complete"` → produces a finding citing role `router`, the found value `complete`,
  and the expected enum;
  (b) the same fixture with `"status": "routed"` → no finding;
  (c) a fenced json block with `"status": "partial"` under any of the six role headings → no
  finding (the shared `PARTIAL_STATUS` is valid on every role);
  (d) a fixture file with **no** role heading preceding a `"status"` literal → no finding
  (insufficient context, skipped by design);
  (e) `worker-schemas.md` itself (or any file explicitly excluded) is never scanned regardless of
  content;
  (f) running against the live `src/agents/*.md` and `src/references/*.md` trees at this plan's
  base commit returns `ok: true` with no `detail` (clean baseline — verified during planning:
  `grep -n '"status"' src/agents/*.md` shows only valid enum values, and none of the 5 reference
  files matching `"status":` — `clarify-gates.md`, `findings-ledger.md`, `forge-sync.md`,
  `hook-schemas.md`, `queue-dag.md` — carry a role heading). — **AC**: tests exist and fail
  (module not yet implemented).

- [ ] **Implement `scripts/checks/inline-schema-drift.check.ts`**: role-detection is
  filename-based for `src/agents/{router,planner,implementer,reviewer,investigator,hunter}.md`
  (basename maps 1:1 to `Role`) and heading-based for `src/references/*.md` excluding
  `worker-schemas.md` (nearest preceding `## <Role>` heading, matched case-insensitively against
  the six role names after stripping backticks/parenthetical suffixes — e.g. "## Router
  (`router`)" matches `router`); a file/block with no resolvable role is skipped, never guessed.
  Scan only within fenced ` ```json ` code blocks for `"status"\s*:\s*"([a-zA-Z_-]+)"`; for each
  match, look up the resolved role's status array from `scripts/lib/worker-json/constants.ts`
  (`PLANNER_STATUSES`/`IMPLEMENTER_STATUSES`/`REVIEWER_STATUSES`/`ROUTE_STATUSES`/
  `INVESTIGATOR_STATUSES`/`HUNTER_STATUSES` — imported directly, never hand-copied, `V-INT-02`);
  flag any value not a member. Return `{ id: 'V-BRIEF-02', ok: true, detail: <joined
  'file:line role="<role>" found="<value>" expected=[...]' entries, omitted when empty> }` —
  advisory shape, matches `doc-health.check.ts`'s pattern. — **AC**: all Task 4 tests pass;
  running the check against the live repo at this plan's base commit returns `ok: true` with no
  `detail` (matches the pre-verified clean baseline).

- [ ] **Bump `EXPECTED_CHECK_COUNT`**: run `bun run scripts/verify.ts` live (post Task 5) and read
  the actual reported check count from its own count-mismatch warning (or a direct count of
  `runChecks()` array lengths across all domain files) — do not hand-add "1" to the pre-change
  63, since a concurrent PR in this wave may have already landed a different check count. Set
  `scripts/lib/build/facts.ts`'s `EXPECTED_CHECK_COUNT` to that live-measured value. — **AC**:
  post-edit `bun run scripts/verify.ts` emits no check-count-mismatch warning.

- [ ] **Regenerate dist trees**: `bun run build`. — **AC**: exit 0; `git status --porcelain`
  shows only the expected mirrors for the 3 edited `src/references/*.md` source files (per
  `scripts/lib/build/targets.ts`) plus the 2 new/edited `scripts/**/*.ts` files (no dist
  counterpart); no unexpected file outside that set.

- [ ] **Verify Integrity**: `with-test-lock bun test` and `with-test-lock bun run
  scripts/verify.ts` full suite green; confirm no coverage regression on
  `scripts/checks/inline-schema-drift.check.ts` (new file, baseline is 0 → must have coverage
  from Task 4's tests) and no regression on any file touched by Tasks 1–3 (`V-TEST-09`). —
  **AC**: 0 test failures; `bun run scripts/verify.ts` exit 0, all checks `ok: true`.

## Execution Strategy & Stop Conditions

- If a live `bun run scripts/verify.ts` run reports a check count different from a hand-computed
  guess → **set `EXPECTED_CHECK_COUNT` to the live-reported value and re-run to confirm** — never
  commit a hand-arithmetic number (`.blackhole/config.json`
  `wave_scheduling.batched_checks_pr.constraints[2]`, this file's own explicit rule).
- If another worker is concurrently modifying `src/references/blackhole-vcodes.md` or
  `scripts/lib/build/facts.ts` in the same wave (both `wave_scheduling.hot_files_max_one_per_wave`
  entries) → **stop and wait for the orchestrator's serialization**, then rebase cleanly against
  the other worker's landed change — never force-merge a blind resolution on either file.
- If the Task 6 baseline run of `inline-schema-drift.check.ts` against the live repo produces any
  non-empty `detail` → **stop and manually verify each flagged `file:line` before proceeding** —
  this plan's pre-implementation grep found zero inline status literals outside valid enum values
  (Task 4(f)'s cited evidence), so a finding here means either a genuine pre-existing drift
  worth surfacing in the PR, or a bug in the role-detection heuristic that must be fixed before
  landing — never suppress or hand-wave a non-empty result.
- If `scripts/checks/inline-schema-drift.check.ts` approaches or exceeds 68 LOC in its longest
  function or 218 LOC total (`CONTENT_GATE_BUDGETS['scripts/checks/*.check.ts']`) →
  **extract the role→enum lookup table into `scripts/lib/worker-json/` instead of inlining it** —
  never hand-raise the budget ceiling.
- If implementation reveals any genuine need to edit `src/references/orchestrator-dispatch.md` or
  `src/references/worker-schemas.md` → **stop and re-scope** — both are deliberately out of this
  plan's Touch-Paths (contention with #603 and #575 respectively, both documented above); do not
  silently expand into either file.
- If the new `V-BRIEF-01`/`V-BRIEF-02` rows fail `vcode-citation.check.ts`'s `V-CITE-01`/`V-CITE-02`
  after Task 3 → **fix the citation text or the cited file's literal code-string presence, do not
  weaken the row to an unresolvable citation** — these checks gate every future `bun run verify`
  run campaign-wide, not just this PR.

## Sprint Contract

Definition of done is the per-task `— **AC**:` conditions above, restated:

1. `orchestrator-delegation.md`'s `## 5-Field Delegation Contract` explicitly forbids inlining a
   worker's return-JSON skeleton, mandates citing `worker-schemas.md § <Role>` instead, and
   states the reasoning (drift risk) — delivered by Task 2 (AC1, AC2).
2. `orchestrator-runtime.md` § Triage states, unconditionally and explicitly, that no worker
   return — direct or recovered by either rung — is applied to persisted state without passing
   `scripts/validate-worker-json.ts`, citable as `V-BRIEF-01` — delivered by Task 3 (AC3).
3. A proportionate, advisory static detector (`V-BRIEF-02`) flags a literal out-of-enum
   `"status"` skeleton in `src/agents/*.md`/`src/references/*.md`, registered in `bun run verify`
   — delivered by Tasks 4–5 (AC4).
4. `router.md`/`validators/router.ts` are confirmed drift-free and left untouched; #613's
   proposed `rationale` field is not foreclosed by this plan's new rule text — verified in this
   plan's own Verification section and Task 2's explicit scoping sentence.
5. Full test suite and `bun run verify` green, `bun run build` clean, no coverage regression,
   `EXPECTED_CHECK_COUNT` set from a live run.

Tasks with no narrower AC than "tests and linters pass" (dist regeneration, integrity
verification) use that as their definition of done.

## Quality Gate Results

| Check | Result |
|---|---|
| `touch_paths_declared` | PASS |
| `schema_baseline` | PASS — no `queue.json`/ledger persisted-state schema change; two new V-code table rows and one new advisory `CheckResult` id, both additive to existing conventions |
| `ac_mapping` | PASS — every `## Task Breakdown` item carries an inline `— **AC**:` |
| `critical_files_exist` | PASS — all three `## Critical Files` paths verified present on disk at plan time (`blackhole-vcodes.md`, `facts.ts`, `orchestrator-runtime.md`) |
| `mitigation_concrete` | PASS — every `## Execution Strategy & Stop Conditions` bullet pairs its risk to a testable "if X then stop/set/extract/fix" action, no bare "monitor"/"watch"/"be careful" language |

## References

- Issue: https://github.com/CorentinLumineau/blackhole/issues/611 (title, body, and the owner's
  priority-escalation comment read in full before planning)
- Sibling issue #613 (router `rationale` field) — read to confirm this plan's rule text doesn't
  foreclose it (see Verification and Touch-Paths sections above)
- Issue #603 (Touch-Paths scope amendments) — read to confirm the contention on
  `orchestrator-dispatch.md` and resolve it by not touching the file at all
- `scripts/lib/worker-json/constants.ts` — enum SSOT (`ROUTE_STATUSES` line 16, all six
  `*_STATUSES` exports)
- `src/references/orchestrator-delegation.md` — `## 5-Field Delegation Contract`, the actual
  delegation-contract section (item 2 edit site)
- `src/references/orchestrator-runtime.md` — § Triage (step 1 edit site), Recovery ladder
  (verified already validates on both rungs)
- `src/references/worker-schemas.md` §§ Orchestrator validation, Barrier triage (verified
  already states the validate-before-apply rule; not edited — see Touch-Paths rationale)
- `src/references/blackhole-vcodes.md` — existing 80+ row table, new rows follow its exact format
- `scripts/checks/doc-health.check.ts`, `scripts/checks/adr-status.check.ts`,
  `scripts/checks/vcode-citation.check.ts`, `scripts/checks/vcode-severity-sync.check.ts` —
  precedent shape for the new check and for how new V-code rows get validated
- `scripts/lib/build/facts.ts` — `CONTENT_GATE_BUDGETS` (`scripts/checks/*.check.ts` glob-class
  budget), `EXPECTED_CHECK_COUNT` (currently 63, bump per live-run discipline)
- `.blackhole/config.json` `wave_scheduling` — `hot_files_max_one_per_wave` (both
  `blackhole-vcodes.md` and `facts.ts` listed) and `batched_checks_pr.constraints` (live-run
  discipline for `EXPECTED_CHECK_COUNT`)
- `documentation/reference/product-principles.md` (`rulings_revision: 4`, checked, no conflicts)
