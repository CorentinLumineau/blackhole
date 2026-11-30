---
issue: #95
plan_base_commit: da45156bc0b22b9c1171223d5e327c325e3cb095
track: standard
---

# Plan - Issue #95

## Objective

Add the **`router` agent** — blackhole's 6th agent and the core of ADR-004
(`documentation/decisions/ADR-004-adaptive-phase-routing.md`, Implementation Order step
5). Router's sole job is classification: on the initial Handle pass (right after Dedup)
it fills the **complete** `route{}` object for an issue in one evaluation (schema already
landed, #91/#99: `queue-dag.md` § `route` object) and persists it — `route` written to the
issue's `queue.json` entry, and a `routing_decisions` record appended to
`findings-ledger.json` (schema already landed, #91/#99: `findings-ledger.md` §
"Routing decision records"). It never spawns workers and never writes artifacts other
than these two state mutations (`Write`/`Edit`/`Delete` tools stay disallowed — mutation
happens via the same `jq` + `.tmp`/`mv` atomic bash pattern already used by
`orchestrator`/`reviewer` for `queue.json`/ledger writes, per `blackhole-state.md`).

Router is also **re-invoked at three re-route checkpoints** (ADR-004 verbatim table):
clarify resolved → all flags; research note landed → downstream flags; investigation note
landed → design/plan/security flags. Each re-route bumps `revision` and re-hashes;
flags already acted on (an artifact exists) are never retroactively changed.

Pareto (from issue body, verified consistent with this scope): Gain 10 × (11 − Effort 6)
= 50 ≥ 30 — gate passes, no re-scoring needed.

**Explicit scope exclusions** (verified against what has/has not landed at base commit
`da45156`):
- The `investigator` agent that acts on `needs_research`/`needs_investigation` and produces
  the research/investigation notes the second and third re-route checkpoints key off of
  (#96, not yet landed — `recovery-protocol.md` already documents this dependency). This
  plan wires the checkpoint *trigger* (router re-runs when a note lands) but does not
  invent investigator's evidence-gathering behavior.
- `security_review_required` → reviewer security-mode dispatch (#98, not yet landed).
  Router computes and persists the flag; nothing consumes it for review-mode selection yet
  (unchanged consumer status from `queue-dag.md`, already documented in #93's plan).
- Rewiring Handle's *existing* Split/Clarify triage (`issue-splitting.md`,
  `clarify-gates.md`) to literally branch on `route.needs_split`/`route.needs_clarification`
  computed by router. See Decision Record 2 below — this plan computes and persists both
  flags accurately, but Handle's own manual triage remains authoritative for #95 (mirrors
  the incremental per-flag consumer-status rollout `queue-dag.md` already established for
  `needs_research`/`needs_investigation`/`security_review_required`).
- A `model:` frontmatter override for router's "haiku-tier by default" ADR guidance. See
  Decision Record 1 below — `V-AGENT-01` (already enforced, `scripts/verify.ts`) blocks any
  agent frontmatter from declaring `model:`. This is a hard, already-landed codebase
  invariant, not a product ambiguity.

## Split assessment (queue.json note: "core of ADR-004; split gate may apply")

**Not split.** Per `issue-splitting.md`, splitting is warranted when an issue bundles
independently-valuable, independently-reviewable concerns. Here, the six areas this issue
touches — new agent file, ground-truth registration, Handle-phase wiring, build/verify
script registration, validator/fixture wiring, worker-schemas documentation — are **not**
independently landable: `router.md` alone fails `bun run verify` immediately (agent count
mismatch, `V-GROUND-01`/`V-TOOLS-01`/`V-AGENT-01`); fixtures without validator wiring are
orphaned and untested (the exact anti-pattern PR #87 fixed for the synthesizer agent).
This is the same shape as #94 (2 planner tracks + validator + fixtures + doc updates,
landed as one PR, `size: m`) — one coherent "introduce and fully wire a new
worker-JSON-emitting concept" deliverable. Sizing this issue `size: m` matches queue.json's
existing label; one worktree, one PR.

## Touch-Paths

Issue-declared touch-paths:

- `src/agents/router.md` (new)
- `src/references/phase-handle.md`
- `src/references/ground-truth.md`
- `scripts/build.ts`
- `scripts/verify.ts`
- `fixtures/worker-json/**` (router fixtures)

**Additional touch-paths — justified minimal extensions** (Decision Records 3–5 below; all
within `.blackhole/config.json`'s `default_touch_paths: ["src/**", "scripts/**",
"fixtures/**"]`, same precedent class as #93 Decision Record 1 and #94's validator/test
extension):

- `scripts/tree-shape.ts` — two one-line constant changes (`agentFiles.length !== 5` → `!==
  6`, in `geminiWorkspaceTreeErrors` and `codexTreeErrors`). **Mechanically required**:
  `build.ts` calls both functions and `throw`s on mismatch (lines ~498, ~543) — `bun run
  build` itself fails the moment a 6th agent file exists, not just `bun run verify`.
- `scripts/validate-worker-json.ts` + `scripts/validate-worker-json.test.ts` — add `router`
  to the `Role` union, a `validateRouter()` function, and matching fixture-driven tests.
  **Required** for the issue's own declared `fixtures/worker-json/ (router fixtures)`
  touch-path to mean anything: without this, `router-*.json` fixtures are unvalidated and
  unreferenced by any test — the orphaned-fixture anti-pattern PR #87 already fixed once
  for the synthesizer agent.
- `src/references/worker-schemas.md` — new `## Router` section documenting the return-JSON
  contract, mirroring the existing Planner/Implementer/Reviewer sections exactly (same
  dual-documentation convention: every worker's return format lives both inline in its own
  agent `.md` and as an SSOT section here — `V-INT-01/03`, no third way to document a
  solved concern).

**Explicitly NOT touched** (known, accepted, documented gaps — not required to satisfy this
issue's AC, deferred):

- `src/references/recovery-protocol.md` — its §8 "Route staleness check" and the closing
  "Non-goal for this issue" paragraph (lines 159–179) say "router ships in issue #95" /
  "router... does not exist yet"; these become stale once this PR lands (line 176's "no
  orchestrator/agent logic reads or writes `route` yet" is *already* stale today, predating
  this issue — `orchestrator.md`'s dispatch section has read `route` since #93). Recovery
  correctness does not depend on this prose being current (the staleness-check *logic* is
  already fully specified and correct); fixing the "not yet landed" language is pure
  documentation accuracy with no automated check depending on it. Deferred to a follow-up
  documentation pass rather than expanding this issue's touch-path a fourth time — flag as
  a Pareto-low-effort discovery for the orchestrator to file post-merge if not already
  covered by #96/#98's own plans.
- `src/agents/orchestrator.md` — the actual *spawn* instruction for router (when/how the
  orchestrator invokes it during Handle) is self-contained in `phase-handle.md` instead
  (see Decision Record 2) precisely because `orchestrator.md` is not a declared touch-path
  here, mirroring how #93 kept its new dispatch logic inside `orchestrator.md` because
  *that* was its declared touch-path.
- `src/references/config-template.md` — `adaptive_routing` / `router_confidence_thresholds`
  already exist (landed #91/#99); router reads them but invents no new keys (`V-CONFIG-01`).

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`,
`references/` outside `src/`, `plugins/`, `.agents/build/`) change as a **mechanical
side-effect** of `bun run build` — expected, not a manual touch-path violation.

## Critical Files

- `scripts/build.ts` — `AGENT_NAMES` (line 224) is the single source of truth for the
  agent-file list consumed by **five** build targets (skills.sh, Cursor, Claude native,
  Gemini workspace + distribution, Codex). A wrong edit here silently breaks every
  non-Claude target's agent count, not just Claude's. Touch only the `AGENT_NAMES` array
  literal — do not restructure `compileFolder`/`processFile`.
- `scripts/verify.ts` — `checkAgentToolPolicy`'s `denyMatrix` (V-TOOLS-01) and
  `checkGeminiBuild`'s hardcoded `agentFiles.length !== 5` (line ~359) both gate real CI
  behavior. Get the `router.md` deny-list entry right (`[Write, Edit, Delete]`, matching
  `orchestrator.md`/`reviewer.md` — see Decision Record 1) or every future verify run
  reports a false V-TOOLS-01 failure.
- `scripts/tree-shape.ts` — shared build-time (`throw`-on-invalid) and verify-time
  (collect-and-report) source of truth for tree shape, per its own header comment. Touch
  **only** the two `5` → `6` literals (`geminiWorkspaceTreeErrors` line 65,
  `codexTreeErrors` line 106) plus their adjacent comments claiming "exactly 5 agents" —
  do not touch `distributionTreeErrors` (deliberately agent-count-independent, "must not
  contain agents/", AC4 — unrelated invariant, do not conflate).
- `scripts/validate-worker-json.ts` — `Role` union and `ROLE_PATTERN` regex are consumed by
  both the CLI (`--role router`) and the Cursor SubagentStop hook's `resolveRole()`. Adding
  `router` to the union without adding it to `ROLE_FROM_TYPE` **and** `ROLE_PATTERN` leaves
  the hook silently unable to recognize router subagent stops (falls through to pass-through
  exit 0 — a false-negative validation gap, not a crash, so it fails silently if missed).

## Codebase Conventions

- **Agent frontmatter shape** (`src/agents/*.md`, all 5 existing files, base commit): `name`,
  `description`, `permissionMode: default`, `disallowedTools: [...]` — **never** a `tools:`
  allowlist (`V-TOOLS-01`), **never** a `model:` key (`V-AGENT-01`, enforced by
  `checkAgentFrontmatter`). `router.md` must follow this exactly — see Decision Record 1.
- **Deny-list precedent for coordinate-only agents**: `coordinator.md`, `orchestrator.md`,
  `reviewer.md` all use `disallowedTools: [Write, Edit, Delete]` — they mutate
  `queue.json`/`findings-ledger.json` via `jq` + bash (`blackhole-state.md` write protocol:
  "Read-modify-write via `.tmp` + `mv` (atomic)"), never via the `Edit`/`Write` tool. Router's
  mutations (`route` write, `routing_decisions` append) are the same class of state mutation
  — same deny-list, not `implementer`'s full-access pattern (`V-TOOLS-01` `denyMatrix`,
  `verify.ts`, base commit).
- **`route` schema is read/write here, but the schema itself is frozen** (`queue-dag.md` §
  `route` object, landed #91/#99): field names (`needs_split`, `needs_clarification`,
  `needs_research`, `needs_investigation`, `needs_design`, `task_type`, `plan_mode`,
  `security_review_required`, `confidence.{split,design,plan_mode,security}`, `body_hash`,
  `computed_at_phase`, `revision`) are already finalized. `router.md` references this table
  as SSOT (`{{AGENT_DIR}}/skills/blackhole/references/queue-dag.md` link, matching how
  `orchestrator.md`'s dispatch section cites it) — it does **not** re-tabulate the full
  schema inline (`V-DRY-01`), only the fields it actively computes.
- **Routing decision ledger schema is frozen** (`findings-ledger.md` § "Routing decision
  records", landed #91/#99): `routing_decisions` array, `next_routing_id` counter, row shape
  `{ id: "R-NNNNN", issue_ref, trigger, route, created_at }`, `trigger` enum `initial |
  clarify-resolved | research-landed | investigation-landed`. Router's write step is the
  literal "no write logic ships in this issue (that lands in step 5)" deferred work the doc
  already names — implement it exactly as specified, append-only, never mutated.
- **Confidence-gate defaults are already normative** (`orchestrator.md` § Route-derived
  dispatch, landed #93, verbatim): "low confidence... resolve to that flag's cautious
  default instead of the computed value: `plan_mode` low confidence → treat as `full`;
  `needs_design` low confidence → treat as `true`... `security_review_required`'s cautious
  default is `true`". Router does not invent new cautious-default semantics — it computes
  the confidence score; the *consumer* (already-landed dispatch logic) does the gating. Do
  not duplicate the gating logic inside `router.md`.
- **Worker-JSON dual-documentation convention** (`src/agents/planner.md` +
  `src/references/worker-schemas.md`, `src/agents/reviewer.md` + `worker-schemas.md`, both
  base commit): every worker agent documents its own return-format JSON inline in its own
  `.md` file **and** has an SSOT section in `worker-schemas.md`. `router.md` follows this
  exactly (Decision Record 5) — do not choose to document only one location.
- **`bun run verify`'s hardcoded literals are substring/count-based, not derived from
  `AGENT_NAMES.length`** (`scripts/verify.ts` line ~359 `checkGeminiBuild`,
  `scripts/tree-shape.ts` lines 65/106): three separate hardcoded `5`s exist across two
  files for what is conceptually one invariant ("how many agents exist"). This is a known,
  pre-existing repo pattern (not introduced by this issue) — update all three to `6`
  consistently; do not attempt to refactor them into one shared constant under this issue's
  touch-paths (that refactor would touch files beyond scope — file as a Pareto discovery if
  warranted, do not do it inline here).

## Database/API Schema Changes

No database/runtime schema changes — `route{}` and `routing_decisions{}` schemas were
already fully specified in #91/#99 and are **read/write-consumed**, not modified, by this
issue. The behavioral contracts this issue changes:

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `src/agents/router.md` | Does not exist | New agent: classification-only, writes `route` to `queue.json` + `routing_decisions` to `findings-ledger.json` via bash/`jq` (no `Write`/`Edit`/`Delete` tool use) | No — additive, new agent |
| `scripts/build.ts` `AGENT_NAMES` | `['coordinator', 'orchestrator', 'planner', 'implementer', 'reviewer']` | `[..., 'router']` (6 entries) | No — additive; propagates mechanically to all 5 build targets |
| `scripts/verify.ts` `checkAgentToolPolicy` `denyMatrix` | 5 entries | + `'router.md': ['Write', 'Edit', 'Delete']` | No — additive |
| `scripts/verify.ts` `checkGeminiBuild` expected agent count | `5` | `6` | No — count correction, tracks `AGENT_NAMES` |
| `scripts/verify.ts` `checkDelegationContracts` `outputAgents` | `['reviewer.md', 'planner.md', 'implementer.md']` | + `'router.md'` (requires `worker-schemas\|Output format\|Return format` reference in router.md body) | No — additive; router NOT added to the `workers` array (no Touch-Paths-scoped spawn contract — mirrors `reviewer.md`'s existing precedent of being in `outputAgents` only) |
| `scripts/tree-shape.ts` `geminiWorkspaceTreeErrors` / `codexTreeErrors` | `agentFiles.length !== 5` | `!== 6` (both) | No — count correction; **without this, `bun run build` throws** |
| `scripts/validate-worker-json.ts` `Role` union | `'planner' \| 'implementer' \| 'reviewer'` | + `'router'` | No — additive; new `validateRouter()`, `ROLE_FROM_TYPE`/`ROLE_PATTERN` gain `router`/`blackhole:router` |
| `src/references/ground-truth.md` `agent_count` | `5` | `6` (+ new `| router \| src/agents/router.md |` table row) | No — count + row correction |
| `src/references/phase-handle.md` | `"Workers: read-only explore only"`; `route` described only as future/`#95` | New "## Router agent (ADR-004)" section: spawn point (after Dedup, before existing Split/Clarify checklist items), re-route checkpoint trigger list, explicit scope note (Decision Record 2); "Workers: read-only `explore` only" line annotated — router is a state-mutating exception, scoped narrowly | No — additive; existing Split/Clarify checklist items and their outputs are unchanged |
| `src/references/worker-schemas.md` | No Router section | New `## Router` section: return-JSON contract (`status: routed\|error`, `route`, `trigger`) | No — additive |

## Execution Strategy & Stop Conditions

- Edit only the 6 declared touch-path files/globs + the 3 justified minimal extensions
  above (5 files total beyond the declared 6, all mechanical/schema-completion edits). If
  implementing this reveals that `src/agents/orchestrator.md`, `src/references/
  recovery-protocol.md`, or an `investigator` agent file needs a *behavioral* (not
  doc-accuracy) change to make router "fully" wired — **stop**. That is out of scope
  (investigator ships in #96; orchestrator.md's spawn-model section already documents that
  Task-tool spawns inherit harness default model with no per-agent override, which fully
  covers router's spawn — no orchestrator.md edit is needed for that).
- **Do not add a `model:` frontmatter field to `router.md`.** See Decision Record 1 — this
  would fail `V-AGENT-01` (`checkAgentFrontmatter`, already enforced, unconditional
  `if (/\bmodel:/.test(fm[1])) missing.push(...)`). The ADR's "haiku-tier by default" guidance
  is advisory prose inside `router.md`'s body only.
- **Do not rewire Handle's existing Split/Clarify triage to branch on `route.needs_split`/
  `route.needs_clarification`.** See Decision Record 2. Router computes and persists both
  flags accurately (part of AC1); consuming them to *replace* Handle's own manual
  clarify-gates.md/issue-splitting.md judgment is future work, exactly mirroring the
  incremental per-flag rollout `queue-dag.md`'s "Consumer status" paragraph already
  established for other flags.
- **Zero new split/clarify code path.** `needs_split: true` still routes to the existing
  Phase 1 split mechanism (`issue-splitting.md`) if/when consumed — this issue does not
  invent a second one.
- **Router's own return-JSON envelope is new** (no prior art to zero-regress against, unlike
  #93/#94's "void route" fallback requirement) — instead, the correctness bar is: every
  field in `route` matches `queue-dag.md`'s frozen schema **exactly** (names, enum values,
  types) — do not rename or add fields.
- **Re-route checkpoint triggers are documented, but two of three are not yet reachable.**
  "Clarify resolved" is reachable today (Handle's existing clarify gate already produces a
  resume-after-answer flow). "Research note landed" / "investigation note landed" are not
  reachable until `investigator` (#96) exists — document the trigger condition in
  `router.md` and `phase-handle.md` exactly as ADR-004's table states, but do not invent a
  file-watch mechanism for artifacts that no agent yet produces.
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff
  (pre-existing failure), stop and report — do not attempt to fix unrelated failures.
- After editing all touch-path files, run `bun run build` to regenerate every mirror before
  running `bun run verify` — never hand-edit a mirror file.

### Decision Record 1 — No `model:` frontmatter override for router (Hard Choice Protocol)

- **Context**: ADR-004 states router's "Model: cheapest capable (haiku-tier)... Escalate to
  sonnet-tier only when per-flag confidence gating repeatedly forces cautious defaults."
  `scripts/verify.ts`'s `checkAgentFrontmatter` (V-AGENT-01, base commit, already enforced
  against all 5 existing agents) unconditionally fails any agent file whose frontmatter
  contains `model:`. `orchestrator.md`'s own "Worker spawn model" section (base commit)
  states the same invariant in prose: "plugin agents omit `model:` by design so the
  workstation/session preference applies."
- **Alternatives**: (a) add `model: haiku` to `router.md`'s frontmatter, matching the ADR's
  literal wording; (b) omit `model:` entirely, documenting the haiku-tier preference as
  advisory prose in `router.md`'s body only.
- **Choice**: (b).
- **Rationale**: (a) fails `V-AGENT-01` immediately — this is not a soft convention but a
  machine-enforced check already passing for all 5 existing agents; violating it for the
  6th would be a regression in this repo's own build health, not a feature. (b) fully
  preserves the ADR's *intent* (an implementer/operator reading router.md's body still
  learns "haiku-tier is sufficient; escalate only on repeated low-confidence") without
  fighting an already-landed, already-verified invariant. This is not a product ambiguity —
  it is a direct conflict between an ADR's aspirational wording and a hard, pre-existing,
  machine-checked repo rule, resolved in favor of the machine-checked rule per this
  project's own precedent (the ADR itself predates and does not attempt to override
  `V-AGENT-01`).
- **Confidence**: High — `V-AGENT-01` is unconditional and already passing; no code path
  in `verify.ts` treats router differently from the other 5 agents.

### Decision Record 2 — Router computes `needs_split`/`needs_clarification`; Handle's existing triage stays authoritative for #95 (Hard Choice Protocol)

- **Context**: ADR-004's flow diagram shows `RouterA -->|"needs_split"| Split` and
  `RouterA -->|"needs_clarification"| Clarify` — read literally, this suggests Handle's
  existing Split/Clarify checklist items should become router-flag-driven. But
  `phase-handle.md`'s already-landed "Route awareness (ADR-004)" section (from #93) states:
  "`route.needs_split` reuses the existing Split mechanism described above — route-derived
  dispatch does not introduce a new split code path... Downstream track selection... is
  entirely a Phase 2 Plan concern" — i.e., #93 already scoped Handle's own Split/Clarify
  triage as staying self-directed, with only *Phase 2* (`plan_mode`/`needs_design`)
  becoming flag-consumed. `queue-dag.md`'s "Consumer status" paragraph independently
  confirms an incremental per-flag rollout is this ADR's established pattern, not a defect.
- **Alternatives**: (a) rewrite Handle's Split/Clarify checklist items to branch on
  `route.needs_split`/`route.needs_clarification` computed by the newly-landed router; (b)
  router computes and persists both flags accurately (satisfying AC1's "fills all route
  fields"), but Handle's checklist items continue exactly as today (unchanged), with the
  flags available for a future issue to wire as the actual triage driver.
- **Choice**: (b).
- **Rationale**: (a) would require editing `phase-handle.md`'s pre-existing Split/Clarify
  checklist items in a way that changes their *behavior* (not just adds a cross-reference),
  a materially larger blast radius than "add router" — and would contradict #93's own
  already-landed "does not introduce a new split code path" language without a corresponding
  ADR amendment. (b) is the literal, conservative reading of AC1 ("fills the complete route{}
  ... in one evaluation") — the AC requires router to *compute* every field, not that every
  field immediately drives new behavior elsewhere (mirrors `needs_research`/
  `needs_investigation`/`security_review_required`'s already-accepted "computed, not yet
  consumed" status for #96/#98). Zero regression risk: Handle's existing, human-trusted
  Split/Clarify judgment is unchanged for every issue, including ones router now classifies.
- **Confidence**: High — grounded directly in #93's own landed prose, not a fresh
  interpretation of the ADR's shorthand diagram labels.

### Decision Record 3 — `scripts/tree-shape.ts` touch-path extension (Hard Choice Protocol)

- **Context**: `geminiWorkspaceTreeErrors` and `codexTreeErrors` both hardcode
  `agentFiles.length !== 5`. `build.ts` calls both and `throw`s an `Error` on mismatch
  (Gemini workspace build, line ~498; Codex build, line ~543) — this runs as part of `bun
  run build --gemini`/`bun run build` themselves, not just `bun run verify`.
- **Alternatives**: (a) leave `tree-shape.ts` untouched (satisfies the issue body's literal
  6-item touch-path list); (b) update the two `5` → `6` literals, scoped to exactly those
  two lines plus their adjacent "exactly 5 agents" doc comments.
- **Choice**: (b).
- **Rationale**: (a) makes the issue's own Sprint Contract line ("`bun run build && bun run
  verify` green") **literally unsatisfiable** the moment `router.md` exists as a 6th agent
  file — this is not a style preference, it is a build-breaking omission. (b) is two
  one-line literal changes, far below any complexity threshold, within
  `default_touch_paths: ["src/**", "scripts/**", "fixtures/**"]`, and is the exact class of
  extension #93's Decision Record 1 already established as acceptable practice in this repo.
- **Confidence**: High — verified by reading `build.ts`'s call sites directly (not
  inferred); the `throw new Error(...)` on mismatch is unconditional.

### Decision Record 4 — `scripts/validate-worker-json.ts` + test file touch-path extension (Hard Choice Protocol)

- **Context**: `Role = 'planner' | 'implementer' | 'reviewer'` (base commit) has no `router`
  member; `validateWorker()`'s `default` case returns `role: unsupported role "..."` for
  anything else. The issue's own declared touch-path includes `fixtures/worker-json/**
  (router fixtures)`.
- **Alternatives**: (a) add `fixtures/worker-json/router-*.json` fixtures without touching
  the validator (satisfies the issue body's literal 6-item touch-path list); (b) add
  `'router'` to the `Role` union, a `validateRouter()` function, `ROLE_FROM_TYPE`/
  `ROLE_PATTERN` entries, and matching `scripts/validate-worker-json.test.ts` cases.
- **Choice**: (b).
- **Rationale**: (a) produces fixtures that `validateWorker('router', ...)` would reject as
  an unsupported role and that no test references — i.e., orphaned, untested fixtures. This
  repo has already treated exactly this class of defect as worth a dedicated fix (commit
  `0393b32`, "chore: delete orphaned synthesizer fixture files (#87)"). (b) is the same
  scope and justification #94's own plan already used for this identical pair of files
  (`validate-worker-json.ts` + its test file), citing the same `default_touch_paths`
  coverage — direct precedent, not a novel extension.
- **Confidence**: High — the orphaned-fixture failure mode has concrete prior-art (#87) in
  this exact repo, not a hypothetical risk.

### Decision Record 5 — `src/references/worker-schemas.md` touch-path extension (Hard Choice Protocol)

- **Context**: `worker-schemas.md` documents "Structured JSON contracts for campaign worker
  agents" with one `##` section per agent (Planner, Implementer, Reviewer) plus an
  "Orchestrator validation" section. Every existing worker agent's return-format JSON is
  documented **both** inline in its own `.md` **and** as an SSOT section here.
- **Alternatives**: (a) document router's return format only inline in `router.md` (satisfies
  the issue body's literal 6-item touch-path list); (b) add a `## Router` section to
  `worker-schemas.md` mirroring the existing three sections' structure exactly.
- **Choice**: (b).
- **Rationale**: (a) leaves `worker-schemas.md` — the file whose own opening sentence claims
  coverage of "campaign worker agents" (plural, unscoped) — silently incomplete for the 6th
  one, and diverges from the established dual-documentation convention with no stated
  reason (`V-INT-01/03`: no third way to document a solved concern). (b) is additive,
  mirrors existing structure field-for-field, and keeps `worker-schemas.md` accurate as the
  cross-agent SSOT the way `queue-dag.md`/`findings-ledger.md` already are for the `route`/
  `routing_decisions` schemas themselves.
- **Confidence**: High — direct structural mirroring of 3 already-landed precedents in the
  same file, not an invented format.

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `da45156`, run `bun test`, `bun run
      verify`, and `bun run build` once (confirm clean git diff) to establish a green
      baseline before touching any file.
- [ ] **AC1/AC2 — `src/agents/router.md` (new)**: Frontmatter `name: router`, `description`
      (one line, mirrors issue title), `permissionMode: default`, `disallowedTools: [Write,
      Edit, Delete]` (Decision Record: Codebase Conventions § deny-list precedent), no
      `model:` key (Decision Record 1). Body sections, mirroring `planner.md`'s proven
      structure:
      1. Binding rules line (`{{VCODES_PATH}}`).
      2. **Role**: classification-only; reads issue title/body/labels + any evidence
         artifacts from prior checkpoints; fills the complete `route{}` object in one pass
         (AC1); `task_type` computed from issue content, forge labels only a cautious
         tie-break — conflict resolves to the more cautious classification (AC2, verbatim
         from ADR-004); never spawns workers, never writes any artifact beyond the two
         state mutations below.
      3. **Schema reference**: cite `queue-dag.md` § `route` object as the frozen field-name
         SSOT (do not re-tabulate — `V-DRY-01`).
      4. **Re-route checkpoints** table, verbatim from ADR-004 (`trigger` → re-validated
         flags → why), matching `findings-ledger.md`'s `trigger` enum (`initial |
         clarify-resolved | research-landed | investigation-landed`) exactly. State
         explicitly: executed steps are never retroactively changed; each re-route bumps
         `revision` and re-hashes `body_hash`.
      5. **Confidence**: compute `confidence.{split,design,plan_mode,security}` (0-100
         each); cross-reference (do not duplicate) the already-landed cautious-default
         gating logic in `orchestrator.md` § Route-derived dispatch.
      6. **Write protocol**: (a) `queue.json` — set/update the issue's `route` object via
         `jq` read-modify-write + `.tmp`/`mv` atomic write (`blackhole-state.md`); (b)
         `findings-ledger.json` — append one `routing_decisions` row per
         `findings-ledger.md` § "Routing decision records" schema, incrementing
         `next_routing_id`, append-only, never mutated.
      7. **Return format**: JSON envelope `{ "status": "routed" | "error", "route": {...}
         | null, "trigger": "initial" | "clarify-resolved" | "research-landed" |
         "investigation-landed", "error": "..." }` (`error` only when `status: error`) —
         matches `worker-schemas.md` § Router (Decision Record 5).
- [ ] **AC5 — `scripts/build.ts` `AGENT_NAMES`**: Append `'router'` to the array literal
      (line 224). No other edit in this file.
- [ ] **AC5/AC6 — `scripts/verify.ts`**:
      - `checkAgentToolPolicy` `denyMatrix`: add `'router.md': ['Write', 'Edit', 'Delete']`.
      - `checkDelegationContracts` `outputAgents`: add `'router.md'` (NOT `workers` — see
        API Contract table row; router.md's body must contain `worker-schemas` or `Output
        format` or `Return format` text to pass).
      - `checkGeminiBuild`: change `agentFiles.length !== 5` → `!== 6` and the adjacent
        error-message literal.
- [ ] **Decision Record 3 — `scripts/tree-shape.ts`**: `geminiWorkspaceTreeErrors` (line
      65) and `codexTreeErrors` (line 106): `agentFiles.length !== 5` → `!== 6`; update the
      two adjacent "expected 5 agents"/"expected 5 agent YAML files" message literals and
      the "requires exactly 5 agents" doc comments to say 6. Touch nothing else in this
      file (leave `validatePluginTreeShape`/`distributionTreeErrors` untouched).
- [ ] **Decision Record 4 — `scripts/validate-worker-json.ts` + test file**:
      - `Role` union: add `'router'`.
      - New constants: `ROUTE_STATUSES = ['routed', 'error']`, `TASK_TYPES = ['feature',
        'bugfix', 'refactor', 'docs']`, `PLAN_MODES = ['skip', 'quick', 'full']`,
        `TRIGGERS = ['initial', 'clarify-resolved', 'research-landed',
        'investigation-landed']` (reuse existing `pushEnumError`/`requireField` helpers —
        `V-INT-02`, do not reimplement).
      - New `validateRoute(route, path)` helper validating the `route` object's fields
        against `queue-dag.md`'s frozen schema (booleans for `needs_*`, enums for
        `task_type`/`plan_mode`, `confidence` sub-object with 4 numeric 0-100 fields,
        strings for `body_hash`/`computed_at_phase`, number for `revision`).
      - New `validateRouter(data)`: `status` required enum (`ROUTE_STATUSES`); when
        `status: routed`, `route` required + `validateRoute`, `trigger` required enum
        (`TRIGGERS`); when `status: error`, `error` required string.
      - `validateWorker()` switch: add `case 'router': return validateRouter(data);`.
      - `ROLE_FROM_TYPE`: add `router: 'router'`, `'blackhole:router': 'router'`.
      - `ROLE_PATTERN`: widen to `/\b(?:blackhole:)?(planner|implementer|reviewer|router)\b/i`.
      - Test file: mirror existing `describe('validateWorker planner', ...)` blocks — add
        `describe('validateWorker router', ...)` with valid-routed, invalid-task_type,
        invalid-confidence-range, valid-error, invalid-error-missing-error-field cases; add
        a `resolveRole` case asserting `{ subagent_type: 'router' }` → `'router'` and
        `{ subagent_type: 'blackhole:router' }` → `'router'`.
- [ ] **AC5 — `fixtures/worker-json/` router fixtures**: `router-routed.json` (valid, all
      `route` fields present and well-typed), `router-routed-invalid-task-type.json`
      (invalid enum), `router-routed-invalid-confidence-range.json` (confidence value
      outside 0-100), `router-error.json` (valid error shape), `router-error-missing-error
      -field.json` (invalid — `status: error` without `error` string). 5 fixtures, matching
      5 new test cases above.
- [ ] **Decision Record 5 — `src/references/worker-schemas.md`**: New `## Router` section
      (placed after `## Reviewer`, before `## Review aggregate`) with the return-JSON
      example, a field table (`status`, `route`, `trigger`, `error`), and a short prose
      note cross-referencing `queue-dag.md` § `route` object and `findings-ledger.md` §
      "Routing decision records" as the frozen schema SSOTs (do not re-tabulate `route`'s
      own fields here — link, don't duplicate).
- [ ] **AC3/AC4 — `src/references/ground-truth.md`**: `agent_count`: `5` → `6`; add table
      row `| router | \`src/agents/router.md\` |` (alphabetical-by-role-order position,
      matching existing table's ordering convention — after `coordinator`/`orchestrator`,
      before `planner`, since router is Handle-phase like coordinator/orchestrator — or
      append last if simpler; either is acceptable, `V-GROUND-01` only checks count, not
      row order).
- [ ] **AC3 — `src/references/phase-handle.md`**: (1) Update line 3 ("Workers: read-only
      `explore` only") to note router as a scoped, state-mutating exception (queue.json +
      ledger, no filesystem `Write`/`Edit`) — do not remove the `explore`-only guarantee
      for read/analysis workers, just annotate router's carve-out. (2) New checklist item
      immediately after "Dedup", before "Triage size label": "Spawn `router` (initial
      pass) → writes `route{}` to `queue.json` + `routing_decisions` row to
      `findings-ledger.json` (see § Router agent (ADR-004))". (3) New "## Router agent
      (ADR-004)" section (replacing the "Route awareness (ADR-004)" section's "future
      `router` agent, #95" language with concrete instructions): spawn point, the 3
      re-route checkpoints (state which is reachable today — clarify-resolved — vs. blocked
      on #96 — research/investigation-landed), and Decision Record 2's explicit scope note
      (Handle's own Split/Clarify triage stays self-directed for this issue). Cross-
      reference `router.md` for the full write-protocol details — do not duplicate
      (`V-DRY-01`).
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exit 0.
      Specifically re-check `V-GROUND-01` (agent_count 6 matches filesystem), `V-TOOLS-01`
      (router.md deny-list correct), `V-AGENT-01` (router.md has no `model:` key),
      `V-DELEG-01` (router.md in `outputAgents`, not `workers`), `V-GEMINI-01`/`V-CODEX-04`
      (6-agent count propagates through Gemini workspace + Codex builds without the
      `tree-shape.ts` `throw`), `V-SCHEMA-01` (unaffected — worker-json fixtures are not
      in its scan list), `V-PLAN-01` (unaffected). Confirm regenerated mirrors are
      committed alongside the `src/` diff.
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm the 5 new router
      test cases pass and no existing test regresses.
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-
      phase-routing.md` needs no edit (source of truth this plan implements from); confirm
      `documentation/decisions/INDEX.md` already lists ADR-004 (unchanged by this step);
      confirm PR description explicitly documents all 3 touch-path extensions (Decision
      Records 3–5), the 2 scope-narrowing decisions (Decision Records 1–2), and the one
      explicitly-deferred documentation gap (`recovery-protocol.md`) rather than leaving
      any of them silent.

## Sprint Contract

Done when:
1. All 6 declared touch-paths + 3 justified extensions (`scripts/tree-shape.ts`,
   `scripts/validate-worker-json.ts` + test file, `src/references/worker-schemas.md`)
   reflect the API Contract table exactly as specified.
2. `router.md` exists with the frontmatter/body shape specified in Task Breakdown; no
   `model:` key; `disallowedTools: [Write, Edit, Delete]`.
3. `bun run build && bun run verify` exits 0 with regenerated mirrors committed alongside
   the `src/` diff; `V-GROUND-01`, `V-TOOLS-01`, `V-AGENT-01`, `V-DELEG-01`, `V-GEMINI-01`,
   `V-GEMINI-02`, `V-CODEX-01..04` all pass with the 6-agent count.
4. `bun test` passes (full suite, including 5 new router-role test cases, no regressions).
5. `phase-handle.md` documents the router spawn point and re-route checkpoint triggers,
   with an explicit scope note that Handle's existing Split/Clarify triage is unchanged
   (Decision Record 2) — no duplication of write-protocol detail living in `router.md`.
6. `worker-schemas.md` contains a `## Router` section consistent with the Planner/
   Implementer/Reviewer sections' format.
7. PR description documents all 5 Decision Records (2 scope-narrowing, 3 touch-path
   extensions) with explicit rationale, notes the one deferred documentation gap
   (`recovery-protocol.md`), and links `Closes #95`.
8. No edits anywhere to `src/agents/orchestrator.md`, `src/references/recovery-
   protocol.md`, `src/references/config-template.md`, or any `investigator` agent file —
   diff review confirms zero drift into #96/#98 scope.
