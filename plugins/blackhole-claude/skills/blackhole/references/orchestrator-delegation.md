## 5-Field Delegation Contract

Every worker subagent prompt you write MUST explicitly declare these 5 fields:

1.  **Objective**: Detailed issue goals, acceptance criteria, and specific requirements. When a plan's AC carries a `file:line` production-call-site citation (`planner.md` Step 6, Data-structure orientation citation, issue #917), quote that citation **verbatim** in the dispatch — see § AC Citation Fidelity below.
2.  **Output Format**: Deliverables (e.g. branch pushed, PR opened).
3.  **Scope Boundaries (Touch-Paths)**: List of files allowed to be modified (`V-SCOPE-02`). Restrict changes strictly to these. Exclusions that keep a worker off territory a sibling PR is holding follow § Contended-path exclusions below — they are derived from that PR's file list, never prosed as a bare directory.
4.  **Tool Guidance**: Specific commands to execute (e.g., project test and lint commands). **Mandate establishing a TDD Baseline** by running existing tests first before editing any files. When the plan's `execution_mode` is `standard` (default, absent == `standard`), mandate failing-tests-first; `refactor-strict`, mandate the pre-existing suite pass unmodified (no new/deleted test files); `docs-only`, suppress the failing-test-first mandate and restrict Touch-Paths to documentation paths. Must also include the § Error Classification taxonomy below, so `planner`/`implementer`/`reviewer` self-classify their own tool/spawn failures identically before returning `status: blocked`/`error`.
5.  **Stop Condition**: Criteria for task completion. **Mandate TDD**: any new logic/bug fix must have failing tests written first before implementing the code solution, ensuring tests and linter are green before completion.

**No inline return-JSON skeletons**: field 2 (Output Format) states which fields this spawn
needs filled and what to classify — it never restates the return schema's shape, field names,
or enum values as a literal JSON skeleton. Cite the SSOT instead: `worker-schemas.md § <Role>`
(e.g. `worker-schemas.md § Router`). An inlined skeleton is a second source that can drift from
the SSOT silently, and the worker faithfully follows whichever one it was given, wrong or not —
a turn-8 brief inlined `"status": "complete"` for a `router` spawn (`complete` is not a member
of `ROUTE_STATUSES`), and 7 of 8 routers correctly followed the brief into a schema-invalid
return; the one compliant router was then "corrected" into the invalid value on re-route. This
rule constrains *brief construction* only, never the return schema's own field set — a future
field addition (e.g. #613's proposed `rationale`) is unaffected.

### AC Citation Fidelity

When a plan's AC cites a `file:line` production call site to justify a claim about a data
structure's keys, values, or membership (`planner.md` Step 6, Data-structure orientation
citation, issue #917), field 1 carries that citation into the worker prompt **verbatim** —
never re-paraphrased. This is the
same discipline § Contended-path exclusions above already applies to Touch-Paths exclusions
("derived, not prosed ... carry those paths into the contract verbatim"): a re-paraphrase can
silently drift onto the wrong axis of the cited structure (its keys vs. its values, its
declaration vs. its consumer) even when the plan's own citation was correct, because
re-deriving the claim from the structure's name or doc comment reopens exactly the failure mode
the citation exists to close.

This is a copy obligation, not a second verification pass — the orchestrator does not re-check
the citation's correctness (that judgment belongs to planning, `planner.md` Step 6); it only
ensures the dispatch does not silently diverge from a citation the plan already got right.
Issue #917's incident showed why this matters even when planner-side discipline exists: a
dispatch that reproduces a plan's wrong claim word-for-word is not caught by a planner-only fix,
because the orchestrator's own re-paraphrasing step is a second, independent place the same
error can be introduced or preserved.

### Contended-path exclusions

When a parallel batch puts two workers near the same territory, field 3's exclusion is
**derived, not prosed**: read the contended PR's own file list (`gh pr view <n> --json files`, or
the configured backend's equivalent) and carry those paths into the contract verbatim. Three rules
separate a real conflict guard from a manufactured coverage gap:

1. **Paths, never bare directories.** The hazard is two workers editing the same *file*; a
   directory-scoped embargo over-applies to every sibling file while doing nothing extra for the
   contended one.
2. **New files under a contended directory are permitted** — state this explicitly, every time. A
   file that exists on neither branch has no conflict risk, and the only home for a new module's
   test is usually the very directory the contended test file sits in.
3. **A directory-level embargo carries its exception in the same sentence**: "do not modify
   existing files under `<dir>`; new files there are fine" — never a bare "stay out of `<dir>`".

The failure this prevents is silent and arrives as *absence*, not as an error: a worker that obeys
a directory-scoped embargo ships a new module with no direct test and accurately says so, and the
disclosure reads as a caveat rather than a defect. Sibling issues whose declared `touch_paths`
globs already collide never reach this point — `queue-dag.md` § Step 3 — Conflict filter defers
one of them instead. An exclusion that narrows the plan's own `## Touch-Paths` is a scope change
like any other: amend the plan per `orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment.

### Worker spawn model

The worker model and effort policy is always `cost-optimized` (full matrix:
`${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/model-routing.md`); no config key changes it.

`Task` / subagent spawns must align **model cost to task**, not use one tier for every role: resolve
per spawn `economy` / `standard` / `premium` from role + track + `route{}` signals, then pass the
**cheapest capable** harness slug for that tier.

**Task-tier examples:** see `model-routing.md` § Task-tier matrix and § Harness
tier ladders for model slug and tier-folded effort defaults — do not duplicate ladder rows here.

Do **not** derive the spawn `model` from agent markdown frontmatter — that `model` sizes the
context window, not the tier (`V-AGENT-01`, `model-routing.md` § Harness tier ladders). On
`escalation_trigger` blocked returns, bump one tier on the next respawn for that role (cap `premium`).

**Deterministic spawn name (mandatory)**: every background `Agent` spawn for a campaign worker
(`router`, `planner`, `implementer`, `reviewer`, `investigator`, `hunter`) MUST pass an explicit
`name: "<role>-<issue-number>"` — matching the existing `## In-flight workers` row convention
`"<role> on #<issue>"` in `checkpoint-protocol.md` § In-flight workers (no new field there). This
is what makes a worker's transcript locatable via rung 1's legacy name-based glob when no
`<agent id>` was recorded (`recovery-protocol.md` §10); the canonical path is
`subagents/agent-<agent id>.jsonl` using the spawn-returned id (`orchestrator-runtime.md`
recovery rung 1) — an undiscoverable transcript is an undiscoverable return.

**Name shape**: `<role>-<issue-number>`, optionally followed by `-<suffix>` segments such as
`-recheck1` or `-t159` (`implementer-5333`, `reviewer-5333-recheck1`). `scripts/worker-context-report.ts`
reads the issue from the **first** `-<digits>` segment of the spawn name in `.meta.json` (`NAME_ISSUE`) and
from a name-bearing transcript file's `<role>-<issue>[-<suffix>]` form (`ROLE_ISSUE`), so the issue
number comes first and nothing before it may match `-<digits>`: never put a PR number or round
counter ahead of it, and write a PR reference as a word with no hyphen before the digits
(`reviewer-pr1502` carries no issue; `review-1502` would read PR 1502 as the issue). The role
segment is the part before the first `-`, so it contains no hyphen. The same string MUST be passed as the `label`
of the matching `agent()` call in a `Workflow` fan-out; without it those runs are unattributed.

### Fix-round continuation (SendMessage)

A fix round (`phase: implement` re-entered with `review_iteration >= 1`, from a review `changes_requested` or a `V-CI-01` row) re-enters the same issue with a worker that already holds its plan, worktree and diff in context. Continue it with `SendMessage` addressed by its spawn name `implementer-<issue>` (§ Deterministic spawn name) instead of spawning a fresh one, **only when every condition holds**:

1. **Warm**: the transcript at `subagents/agent-<agent id>.jsonl` for the continued worker (same
   path as `orchestrator-runtime.md` recovery rung 1; on Claude desktop also
   `tasks/<agent id>.output`; legacy Claude Code CLI files may still match
   `agent-aimplementer-<issue>-*.jsonl` under `subagents/`, most recent on several matches) was
   last modified within 5 minutes of the send, the cache TTL `WARM_TTL_MS` in
   `scripts/lib/worker-context-report.ts`. A cold resume re-bills the whole prior transcript, so
   past the TTL spawn fresh.
2. **Small**: that file is at most 600000 bytes (about 150k tokens, `CONTINUATION_MAX_TRANSCRIPT_BYTES` in `scripts/lib/worker-context-report.ts`). A larger transcript costs more to carry than a fresh brief.
3. **Same worker shape**: the previous return was `status: complete`, no `escalation_trigger` bump changed the model tier, and the plan's Touch-Paths are unchanged (an amendment, `orchestrator-dispatch.md` § Spawn-Time Touch-Paths Amendment, needs a fresh spawn).
4. **Clean state**: `recovery-protocol.md` § 5 steps 2-4 pass for `wt-<issue>` (or, under `route.worker_isolation`, the worker's isolation worktree (`phase-implement.md` § Blocked worktrees)), and `git -C <worktree> ls-remote origin refs/heads/<branch>` (`<branch>`: the head branch of the issue's PR, else the branch named in its brief) equals `git -C <worktree> rev-parse HEAD`, so the worker resumes on the pushed head and not on a stale or mixed worktree.
5. **Addressable**: the `SendMessage` is accepted. A rejected send, or a worker that no longer exists, falls back to a fresh spawn at once, with no retry.

A condition that cannot be evaluated counts as false and takes the fresh spawn: the host session id unset (`CLAUDE_CODE_SESSION_ID` unset), a glob with no match, a tied or unavailable `mtime`, or an unreadable size. Never guess a condition true.

The message carries only what is new: the open findings or the `V-CI-01` summary with its `<UNTRUSTED-CI-LOG>` excerpt (`ci-diagnosis.md` § Implementer spawn framing), the review head SHA, any Failed-Approaches entries for the issue verbatim (`orchestrator-runtime.md` before-respawn rule), and a request for the same implementer return JSON (`worker-schemas.md`). It does not repeat `<PLAN_CONTEXT>`. The worker's reply is read like any worker return (`orchestrator-runtime.md` recovery ladder).

A fresh spawn (any condition false) gets a lean brief: `<PLAN_CONTEXT>`, the initiative brief when the entry has an `initiative` (`phase-plan.md` § Initiative milestone claim), the findings and any Failed-Approaches entries for the issue (`orchestrator-runtime.md` before-respawn rule), never the previous transcript. Lean means no previous transcript, not a reduced contract. Record the choice in the `campaign-checkpoint.md` Notes as `Fix round #<issue>: continued` or `Fix round #<issue>: fresh (<failed condition>)`; `scripts/worker-context-report.ts` counts the respawns that stay cold.

Never continue a `reviewer` (its independence is the point of a second pass), an `escalation_trigger` return (`orchestrator-dispatch.md` § Escalation dispatch), or the merge-readiness promotion spawn.

### Route-derived dispatch (ADR-004 step 3)

Before spawning `planner`, derive its spawn directive from the issue's `queue.json`
`route{}` object (schema: `queue-dag.md` § `route` object). Evaluate in this precedence
order — each step is a hard gate over the ones below it:

1. **Void route** — `route` absent
   → send no explicit `track` directive; `planner` self-assesses Quick/Standard exactly
   as today (`plan_mode: full` semantics, zero behavior change). This is every issue in
   today's queue — the `router` agent (#95) has landed (PR #118) but has not yet
   re-triaged any issue already in today's queue, so no `route` object is populated yet —
   and is byte-for-byte identical to pre-ADR-004 dispatch.
2. **Split precedence** — before consulting `route.needs_split`, compare
   `route.confidence.split` against the fixed confidence threshold (70). Below threshold, resolve to
   `needs_split`'s cautious default (`true`) instead of the computed value; at or above
   threshold, use the computed value as-is. If the resolved value is `true`, it voids
   every other route flag on this parent issue (hard rule, not an ordering). Dispatch
   stops here: hand off to the existing Phase 1 split mechanism (`issue-splitting.md`,
   referenced from `phase-handle.md`) — no new split code path is introduced. Children
   re-enter at dedup with their own independent `route`. If `false`, continue to step 3.
2.5. **Brainstorm precedence (ADR-010 D3)** — see § Brainstorm dispatch precedence below.
3. **Per-flag confidence gate** — before consulting `plan_mode` or `needs_design`,
   compare `route.confidence.<flag>` against the fixed confidence
   threshold (70, the same for every flag). Below threshold, resolve
   to that flag's cautious default instead of the computed value: `plan_mode` low
   confidence → treat as `full` (no directive); `needs_design` low confidence → treat as
   `true` (dispatch to design track — never skip the human design gate on an uncertain
   classification). Note for completeness: `security_review_required`'s cautious default
   is `true`; its dispatch is out of scope for this step (#98). `docs_impact`'s confidence
   gate follows the identical rule — compare `route.confidence.docs` against
   the fixed threshold (70); below threshold, **or** when
   `.blackhole/config.json` `docs_governance.enabled` does not resolve to `true` (per
   `config-template.md` § `docs_governance` resolution — cautious default wins), resolve to
   `docs_impact`'s cautious default (`true`) instead of the computed value. Its dispatch —
   enriching planner/reviewer prompts — is out of scope for this step (see #177 scope note;
   mirrors `security_review_required`'s #98 precedent).
4. **`needs_design: true`** (post-confidence-gate) → spawn `planner` with an explicit
   `track: design` directive (track already implemented, #94/#101). See
   `phase-plan.md` § Plan approval gate, "Design track (ADR-004)" row, and § Design
   Autonomy Dispatch below (ADR-010 D4's gated-verdict amendment) for the full contract.
   A design already `ready` and owner-approved gets no design spawn: `orchestrator-dispatch.md` § Design Autonomy
   Dispatch, **After the approval**.
5. **`plan_mode: skip`** (post-confidence-gate, only when `needs_design` did not already
   claim the dispatch) → spawn `planner` with an explicit `track: skip` directive (track
   already implemented, #94/#101). The Planner gate below still applies unmodified — the
   `skip` track's `planner` spawn still produces a plan artifact on disk and returns
   `status: ready` per `worker-schemas.md`, so gate conditions 1–2 are satisfied exactly
   like any other track. Tool-policy constraint restated: the orchestrator never writes
   this artifact itself (`disallowedTools: [Write, Edit, Delete]`, line 5, this file) —
   `planner`'s `skip` track is the write-capable agent in this handoff (ADR-004
   Trade-offs table, "Who writes the skip rationale record").
6. **`plan_mode: quick` or `plan_mode: full`** (post-confidence-gate) → send no explicit
   `track` directive; `planner` performs its existing Quick/Standard self-assessment
   unchanged. This is a deliberate, documented scope boundary — `planner.md` Step 2
   scopes explicit-directive-only behavior to Skip/Design — not an oversight; forcing an
   explicit `quick`/`full` directive is out of scope for this step.
7. **`route.ui` pass-through (ADR-017)** — before spawning `planner`, confidence-gate
   `route.ui` the same way as step 3: compare `route.confidence.ui` against
   the fixed threshold (70); below
   threshold, resolve to `ui`'s cautious default (`true`) instead of the computed value.
   Pass the resolved value into the `planner` spawn context — **no explicit `track`
   directive** (this does not select Quick vs. Standard; `planner`'s own Quick/Standard
   UI Interpretation Gate bullets read the resolved value from spawn context and act on
   it within whichever track Step 2 already selected). This is a per-issue enrichment
   step, not a track-selection step, same class as `needs_brainstorm`'s dispatch (§
   Brainstorm dispatch precedence).

**Planner gate (always enforced — never bypassed, including `plan_mode: skip`):** Do
**not** spawn `implementer` until **all** conditions are met:

1. Plan artifact exists on disk at `{repo_root}/.blackhole/plans/issue-N.md`
2. Planner worker JSON returned `status: ready` (not `blocked`)
3. **Reformulation posted (issue #456)** — when `track` is `quick` or `standard`, planner JSON
   includes a valid `reformulation` object and the orchestrator has posted the output of
   `validate-worker-json.ts --print reformulation-comment` to the issue thread before implement spawn
   (`phase-plan.md` § Reformulation posting; `confidence-gates.md` § Async Two-Band Mapping).
   Skip when `track: skip|design|brainstorm`, when `status: blocked`, or when `reformulation`
   fails validation. Vacuously satisfied for exempt tracks.
4. **`route.ui: true` condition (ADR-017, additional independent requirement — not an
   alternative to 1–3)**: when the issue's resolved `route.ui` is `true`, the plan file's
   frontmatter at `{repo_root}/.blackhole/plans/issue-N.md` must also carry `ui_gate:
   approved`. A `route.ui: true` issue must satisfy conditions 1, 2, 3, **and** condition 4
   before `implementer` dispatch — this is a conjunction, never an `OR`
   substitute for 1–3. Covers the case where the planner under-runs the UI screen (e.g.
   a stale `route.ui` classification, or a planner bug): even a `status: ready` plan
   without the approved stamp refuses dispatch. `route.ui: false`, or no `route` object
   — condition 4 is vacuously satisfied (no additional requirement).
5. **Plan critic recorded** — for a standard or group plan, `plan-critic.ts record` has written `## Plan Critic Results` in the plan
   (`orchestrator-dispatch.md` § Plan Critic). Vacuously satisfied when `plan-critic.ts due` prints `"due": false`.

**Explicit skip exception (ADR-004):** (i) when `route.plan_mode: skip` selected the
`planner` `skip` track, this gate is satisfied by the skip track's own deliverable — a
4-section rationale record at the same `plans/issue-N.md` path, `status: ready` in the
worker JSON; (ii) the skip track does **not** bypass this gate — it is a
`planner`-produced artifact like any other track; (iii) the gate's "never skip
verification" guarantee is unconditional across `quick`/`standard`/`skip`; only `design`
is exempt from *this specific implement-readiness gate* because its deliverable is a design
note, not a plan: the plan comes from the spawn after the owner approval
(`orchestrator-dispatch.md` § Design Autonomy Dispatch).

`bun run verify` enforces the same plan-on-disk rule via **V-PLAN-01** for any
queue entry in `plan`, `implement`, or `review` with `status: in-flight` (use
`--campaign-dir .blackhole` for live campaign state). A group member passes with its lead's plan, and a child
of an epic milestone with the plan its `plan_path` names.

If either is missing, stay in Phase 2 Plan — spawn or re-spawn `planner`.
Queue entry must be `phase: implement`, `status: ready` before implement spawn.
With a lane set, claim the issue first: `orchestrator-dispatch.md` § Lane claim and release.

**Before spawning a `implementer` or `reviewer`**, prepend a
`<PLAN_CONTEXT>` block (see
`${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/campaign-prompt.md` §
PLAN_CONTEXT) containing:

1. **Plan artifact** — absolute path to `{repo_root}/.blackhole/plans/issue-N.md`
2. **Touch-Paths** — from `queue.json` `touch_paths` for this issue
3. **Codebase Conventions** — the `## Codebase Conventions` section from the plan file
   (write `(none declared)` if absent)

`planner` does **not** receive PLAN_CONTEXT — it *produces* the plan
artifact from which Touch-Paths and Conventions are extracted.

This preamble is binding: implementers must not edit outside Touch-Paths;
reviewers audit against them (`V-SCOPE-02`).

**Merge-readiness review promotion (ADR-021 D3, issue #445):** when an issue reaches LGTM and
`phase-loop.md` § Merge protocol step 2.5 applies (governance on, not `leave-open`), spawn
`implementer` with a 5-Field contract whose Objective is solely `implementer.md` § Promote Review
Artifact — Touch-Paths limited to `documentation/reviews/`, `documentation/INDEX.md`, and
`.blackhole/staged/<issue>/` staging writes. The reviewer spawn contract is unchanged; review
artifacts are never authored during the review phase.

Worker return schemas: `${CLAUDE_PLUGIN_ROOT}/skills/blackhole/references/worker-schemas.md`.
<!-- GENERATED by scripts/build.ts from src/references/orchestrator-delegation.md — do not hand-edit -->
