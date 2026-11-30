---
issue: #96
plan_base_commit: 1a9905c68ce9e3baa37a6aeb92697837cc4a1adf
track: standard
---

# Plan - Issue #96

## Objective

Add the **`investigator` agent** — blackhole's 7th agent and the evidence-gathering half of
ADR-004 (`documentation/decisions/ADR-004-adaptive-phase-routing.md`, Implementation Order
step 6). Investigator's sole job is evidence-gathering, never deciding: two sub-modes,
`research` (external docs/changelog/migration lookup, multi-source, cited) and `investigate`
(root-cause hunting via a ranked-hypothesis loop), each producing a fixed-schema note that
feeds the router's re-route checkpoints (ADR-004 "Re-route checkpoints" table, already landed
in `router.md`/`recovery-protocol.md`/`queue-dag.md`). It never plans, never implements, never
spawns workers, and never mutates `queue.json`/`findings-ledger.json` — that stays router's
exclusive privilege (ADR-004 Trade-offs table: "deciding vs discovering is a real SRP
boundary").

**Issue body was corrected 2026-07-08** (verified via `gh issue view 96` — `updatedAt`
2026-07-08T08:47:43Z vs `createdAt` 2026-07-07T14:42:58Z) following a 7-agent fidelity audit
appended to ADR-004 as "## Amendment: Skill-Portage Fidelity Audit". The original 4-sentence
spec was found "severely under-specified — no hypothesis loop, no evidence structure, no note
schema, no model tier, no tool policy" (both sub-modes). This plan implements the **corrected**
spec verbatim from the amendment section, not the original 4-sentence version — same pattern
already observed once this session for a sibling issue in the same ADR-004 sequence.

Pareto (from issue body): Gain 8 × (11 − Effort 6) = 40 ≥ 30 — gate passes. Effort 6 matches
#95's sizing (new agent + 2 behavioral sub-modes + note schema + build/verify wiring +
fixtures + phase-handle wiring) — same shape, `size: m` label consistent.

**Explicit scope exclusions** (verified against what has/has not landed at base commit
`1a9905c`):
- **Router's own re-route re-invocation logic** — investigator's notes are the checkpoint
  *trigger*, but the re-validation itself (router re-running, bumping `revision`) is entirely
  `router.md`'s job (already landed, #95) and `orchestrator.md`'s dispatch concern (not a
  declared touch-path here). This plan documents the trigger relationship in `phase-handle.md`
  (declared touch-path) without touching `orchestrator.md` or `router.md`.
- **`security_review_required` → reviewer security-mode dispatch** (#98, not yet landed) —
  unaffected by this issue.
- **Rewiring `recovery-protocol.md`'s "investigator ships in issue #96" prose to drop the
  future-tense framing.** See "Discovered documentation staleness" below — `recovery-
  protocol.md` is not a declared touch-path (mirrors #95's identical treatment of the same
  file for router's own staleness).

## Discovered pre-existing defect — `bun run verify` is currently RED on `main` (unrelated to this issue)

**Verified by running `VERIFY_SKIP_BUILD=1 bun run verify` and `bun test` at base commit
`1a9905c` before any edits**:

```
✗ V-AGENT-01 — router.md: missing model: sonnet
✗ V-CODEX-04 — router.yaml: model must be sonnet, got absent
16/18 checks passed
```

`bun test` is fully green (195 pass, 0 fail) — only `verify` is affected, by exactly one root
cause. `git log` shows PR #117 ("fix(agents): pin `model: sonnet` on all 5 blackhole roster
agents") landed **after** router.md's own PR (#95/`4add187`) but its title says "5" agents —
it pinned `model: sonnet` on the original 5-agent roster and missed the 6th (`router.md`,
freshly landed). `checkAgentFrontmatter` (V-AGENT-01) now **requires** `model: sonnet` on every
`src/agents/*.md` file — the opposite polarity of #95's own Decision Record 1, which (correctly,
at the time) said `model:` was forbidden. **That premise is now stale**; PR #117 flipped it.

**Consequences for this plan**:
1. Issue #96's own AC1 ("model: sonnet, not haiku") is **not** a conflict with any codebase
   invariant — it now matches the mandatory, already-enforced `V-AGENT-01` rule exactly.
   `investigator.md` gets `model: sonnet` in frontmatter from the start, no Decision Record
   needed (contrast with #95's now-superseded Decision Record 1).
2. **`router.md` is not a declared touch-path for #96** and fixing its missing `model: sonnet`
   is a one-line, unrelated, already-merged-file change — touching it here would be a scope
   violation (`V-SCOPE-02`) against an issue that isn't this one. **Recommendation**: file a
   separate quick-fix issue (`Gain ~9 × (11 − Effort 1) = 90`, trivial one-line fix, high
   priority) — flagged in this plan's final message, not filed by this planning pass.
3. **TDD Baseline Verification** (Task Breakdown, first item) must record these exact 2
   pre-existing failures as the known-red baseline and treat the Sprint Contract's "verify
   green" criterion as "zero **new** failures beyond these 2 known, unrelated ones" — never
   silently absorb them into this issue's own scope, and never let the implementer believe
   their own `investigator.md` work caused them.

## Split assessment

**Not split.** Same reasoning class as #95 (`issue-splitting.md`): the areas this issue
touches — new agent file, build/verify script registration (agent count 6→7), validator +
fixture wiring, `worker-schemas.md` + `phase-handle.md` documentation — are not independently
landable. `investigator.md` alone fails `bun run build`/`bun run verify` immediately (tree-shape
throw + `V-GROUND-01` agent-count mismatch); fixtures without validator wiring are orphaned
(the exact anti-pattern PR #87 fixed for the synthesizer agent, and #95's own Decision Record 4
fixed identically for router). One coherent "introduce and fully wire a new
worker-JSON-emitting concept" deliverable — `size: m` matches the existing label. One worktree,
one PR.

## CLARIFY assessment

**No clarification gate needed.** The one genuinely underspecified point in the issue/ADR —
where investigator's note files physically live on disk (ADR-004's flowchart and
`recovery-protocol.md` reference bare filenames `issue-N-research.md`/`issue-N-investigation.md`
with no directory prefix) — is resolved via direct, already-merged precedent rather than a
product ambiguity requiring a human decision: `planner.md`'s **Design Track** (#94, already
merged) established the exact sibling pattern — a same-issue artifact family distinguished by
filename suffix, co-located in `plans/` (`plans/issue-N.md` for the plan itself,
`plans/issue-N-design.md` for the design note). See Decision Record 1 below. This is a low-risk,
easily-revisable internal file-path decision with a concrete in-repo precedent, not an ambiguous
product/UX/data requirement — the Hard Choice Protocol's Decision Record mechanism is the
correct tool here, not a `[NEEDS CLARIFICATION]` marker.

## Touch-Paths

Issue-declared touch-paths:

- `src/agents/investigator.md` (new)
- `src/references/worker-schemas.md`
- `src/references/phase-handle.md`
- `scripts/build.ts`
- `scripts/verify.ts`
- `fixtures/worker-json/**` (investigator fixtures)

**Additional touch-paths — justified minimal extensions** (Decision Records 2–4 below; all
within `.blackhole/config.json`'s `default_touch_paths: ["src/**", "scripts/**",
"fixtures/**"]`, same precedent class as #93 Decision Record 1, #94's validator/test extension,
and #95's Decision Records 3–5 — **#95 is a same-ADR-sequence, same-repo, directly-on-point
precedent for this exact class of extension**, stronger grounding than #95 itself had):

- `scripts/tree-shape.ts` — two one-line constant changes (`agentFiles.length !== 6` → `!==
  7`, in `geminiWorkspaceTreeErrors` and `codexTreeErrors`), plus their adjacent "expected N
  agents" message literals and doc comments. **Mechanically required**: `build.ts` calls both
  functions and `throw`s on mismatch — `bun run build` itself fails the moment a 7th agent
  file exists.
- `scripts/validate-worker-json.ts` + `scripts/validate-worker-json.test.ts` — add
  `'investigator'` to the `Role` union, a `validateInvestigator()` function, and matching
  fixture-driven tests. **Required** for the issue's own declared
  `fixtures/worker-json/ (investigator fixtures)` touch-path to mean anything — without this,
  `investigator-*.json` fixtures are unvalidated and unreferenced by any test (orphaned-fixture
  anti-pattern, PR #87 / #95 Decision Record 4).
- `src/references/ground-truth.md` — `agent_count`: `6` → `7`, plus a new
  `| investigator | \`src/agents/investigator.md\` |` table row. **Mechanically required**:
  `checkGroundTruth()` (`V-GROUND-01`) compares `gt.agent_count` against
  `listFiles('src/agents').length` — without this edit, `bun run verify` fails the moment
  `investigator.md` exists on disk, independent of and in addition to the pre-existing
  router.md defect documented above.

**Explicitly NOT touched** (known, accepted, documented gaps — not required to satisfy this
issue's AC, deferred, mirroring #95's identical treatment of the same class of staleness):

- `src/references/recovery-protocol.md` — its §6(d), §8, and closing "Non-goal for this issue"
  language ("investigator ships in issue #96", "investigator ships in issue #96", "no dispatch
  code acts on it yet") becomes stale once this PR lands. The staleness-check *logic* is
  already fully specified and correct (confirmed by reading §8 in full) — fixing the "not yet
  landed" tense is pure documentation accuracy with no automated check depending on it (grep
  confirms no `verify.ts` check reads this file's prose for currency). Deferred to a follow-up
  documentation pass, flagged as a Pareto-low-effort discovery.
- `src/agents/router.md` — line 49 ("not reachable until the `investigator` agent exists (not
  yet landed)") becomes stale once this PR lands, for the identical reason. Also not a declared
  touch-path; also the file with the pre-existing `model: sonnet` defect documented above —
  doubly out of scope to avoid conflating two unrelated staleness/defect fixes into this PR's
  diff.
- `src/references/queue-dag.md` — the "Consumer status" paragraph's "`needs_research`,
  `needs_investigation`... remain documented-but-unactioned flags (steps 6/8 — #96/#98, not yet
  implemented)" line becomes partially stale (the *flags* remain unconsumed by dispatch logic
  even after this PR — only the *agent that would act on them* now exists; the "not yet
  implemented" framing is about the agent, and needs a one-word tense fix). Not a declared
  touch-path; deferred with the two items above.
- `src/agents/orchestrator.md` — the actual dispatch/spawn instruction for investigator (when
  Handle's checklist should spawn it, mid-phase) is self-contained in `phase-handle.md` instead
  (Decision Record 5), precisely because `orchestrator.md` is not a declared touch-path here —
  mirrors #95's identical treatment.

Build-output mirrors (`.claude/`, `.cursor/`, `codex-*`, `skills/`, `agents/`,
`references/` outside `src/`, `plugins/`, `.agents/build/`) change as a **mechanical
side-effect** of `bun run build` — expected, not a manual touch-path violation.

## Critical Files

- `scripts/build.ts` — `AGENT_NAMES` (line 224) is the single source of truth for the
  agent-file list consumed by all 5 build targets. Touch only the array literal — do not
  restructure `compileFolder`/`processFile`. Current value:
  `['coordinator', 'orchestrator', 'planner', 'implementer', 'reviewer', 'router']` → append
  `'investigator'` (7 entries).
- `scripts/verify.ts` — `checkAgentToolPolicy`'s `denyMatrix` (line ~49, `V-TOOLS-01`) and
  `checkGeminiBuild`'s hardcoded agent count (line ~350, delegates to `runGeminiBuild`/
  `tree-shape.ts`) both gate real CI behavior. Also `checkAgentFrontmatter` (line 91,
  `V-AGENT-01`) — `investigator.md` **must** carry `model: sonnet` verbatim (see "Discovered
  pre-existing defect" above; this is not optional the way it was ambiguous for router). Also
  `checkDelegationContracts`'s `outputAgents` array (line 127) — add `'investigator.md'`
  (**not** the `workers` array, line 117 — investigator has no Touch-Paths-scoped 5-field
  spawn contract, mirrors `router.md`'s identical precedent of `outputAgents`-only membership).
- `scripts/tree-shape.ts` — shared build-time/verify-time source of truth for tree shape.
  Touch **only** the two `6` → `7` literals (`geminiWorkspaceTreeErrors` line 65,
  `codexTreeErrors` line 106) plus their adjacent comments — do not touch
  `distributionTreeErrors` (deliberately agent-count-independent, unrelated invariant).
- `scripts/validate-worker-json.ts` — `Role` union and `ROLE_PATTERN` regex are consumed by
  both the CLI and the Cursor SubagentStop hook's `resolveRole()`. Adding `'investigator'` to
  the union without adding it to `ROLE_FROM_TYPE` **and** widening `ROLE_PATTERN` leaves the
  hook silently unable to recognize investigator subagent stops (falls through to pass-through
  exit 0 — a false-negative validation gap, not a crash).

## Codebase Conventions

- **Agent frontmatter shape** (`src/agents/*.md`, all 6 existing files, base commit): `name`,
  `description`, `model: sonnet` (**mandatory** as of PR #117 — see "Discovered pre-existing
  defect" above; the codebase-wide invariant flipped since #95's Decision Record 1), `
  permissionMode: default`, `disallowedTools: [...]` — never a `tools:` allowlist
  (`V-TOOLS-01`). `investigator.md` follows this exactly.
- **Deny-list precedent for coordinate-only agents**: `coordinator.md`, `orchestrator.md`,
  `reviewer.md`, `router.md` all use `disallowedTools: [Write, Edit, Delete]` and mutate state
  exclusively via `jq`/bash (never via the `Edit`/`Write` tool). AC2's "except its own note
  file" carve-out is satisfied the same way, not via a per-path frontmatter exception (the
  `denyMatrix` schema has no such concept — confirmed by reading `checkAgentToolPolicy`):
  `investigator.md` keeps the blanket `disallowedTools: [Write, Edit, Delete]` and writes its
  note file via the **Bash** tool (heredoc + `mv`, mirroring `blackhole-state.md`'s atomic
  write pattern), never the `Write`/`Edit` tool. See Decision Record 2.
- **Worker-JSON dual-documentation convention** (`planner.md`/`reviewer.md`/`router.md` +
  `worker-schemas.md`, base commit): every worker agent documents its own return-format JSON
  inline in its own `.md` **and** has an SSOT section in `worker-schemas.md`. `investigator.md`
  follows this exactly.
- **`outputAgents`-only membership for non-code-writing workers** (`checkDelegationContracts`,
  base commit): `router.md` is in `outputAgents` (worker-schemas cross-reference required) but
  **not** in `workers` (no 5-field Touch-Paths contract required) — because it doesn't receive
  a `<PLAN_CONTEXT>` block or operate against declared Touch-Paths, it self-directs from issue
  content alone. `investigator.md` is the same shape: it self-directs from issue content + any
  prior-checkpoint evidence artifacts, never receives `<PLAN_CONTEXT>`. Same membership.
- **Sibling-artifact co-location in `plans/`** (`planner.md` Design Track, #94, already merged):
  `plans/issue-N.md` (the plan) and `plans/issue-N-design.md` (the design note) are the same
  issue's artifact family, distinguished by filename suffix, same directory. Investigator's
  notes extend this family: `plans/issue-N-research.md` / `plans/issue-N-investigation.md`.
  See Decision Record 1.
- **`route` schema is read-only here** (`queue-dag.md` § `route` object, landed #91/#99/#93):
  investigator reads `route.revision` (to stamp `computed_at_revision` in its own note
  frontmatter) but never writes `route` or any `queue.json`/`findings-ledger.json` field — that
  stays `router.md`'s exclusive privilege (ADR-004 Trade-offs: "deciding vs discovering is a
  real SRP boundary"). Do not add a write-protocol section to `investigator.md` — its only
  filesystem write is its own note file.
- **`bun run verify`'s hardcoded literals are substring/count-based, not derived from
  `AGENT_NAMES.length`** (same known, pre-existing repo pattern #95 already documented): three
  separate hardcoded agent-count literals exist across `verify.ts`/`tree-shape.ts`. Update all
  to `7` consistently; do not refactor them into one shared constant under this issue's
  touch-paths (out of scope — file as a Pareto discovery if warranted).

## Database/API Schema Changes

No `route{}`/`routing_decisions{}` schema changes — those stay frozen (#91/#99, read-only for
this issue). The behavioral contracts this issue changes:

| Surface | Before | After | Breaking? |
|---------|--------|-------|-----------|
| `src/agents/investigator.md` | Does not exist | New agent: evidence-gathering only (`research`/`investigate` sub-modes); writes exactly one note file per invocation via Bash (never `Write`/`Edit`/`Delete` tool); never mutates `queue.json`/`findings-ledger.json` | No — additive, new agent |
| `scripts/build.ts` `AGENT_NAMES` | 6 entries (`..., 'router'`) | + `'investigator'` (7 entries) | No — additive; propagates mechanically to all 5 build targets |
| `scripts/verify.ts` `checkAgentToolPolicy` `denyMatrix` | 6 entries | + `'investigator.md': ['Write', 'Edit', 'Delete']` | No — additive |
| `scripts/verify.ts` `checkDelegationContracts` `outputAgents` | `['reviewer.md', 'planner.md', 'implementer.md', 'router.md']` | + `'investigator.md'` (NOT `workers` — mirrors router precedent) | No — additive |
| `scripts/verify.ts` `checkGeminiBuild`/`tree-shape.ts` expected agent count | `6` | `7` | No — count correction; **without this, `bun run build` throws** |
| `scripts/validate-worker-json.ts` `Role` union | `'planner' \| 'implementer' \| 'reviewer' \| 'router'` | + `'investigator'` | No — additive; new `validateInvestigator()`, `ROLE_FROM_TYPE`/`ROLE_PATTERN` gain `investigator`/`blackhole:investigator` |
| `src/references/ground-truth.md` `agent_count` | `6` | `7` (+ new `| investigator | \`src/agents/investigator.md\` |` row) | No — count + row correction |
| `src/references/phase-handle.md` | "Router agent (ADR-004)" section only; no investigator spawn instruction | New "## Investigator agent (ADR-004)" section: spawn condition (`route.needs_research`/`route.needs_investigation`), note-landing → router re-route-checkpoint trigger relationship, explicit scope note (investigator never mutates queue state) | No — additive |
| `src/references/worker-schemas.md` | No Investigator section | New `## Investigator` section: return-JSON contract (`status: complete\|error`, `note_path`, `sub_mode`, `confidence`, `computed_at_revision`, `error`) + note-file frontmatter/section schema | No — additive |

## Execution Strategy & Stop Conditions

- Edit only the 6 declared touch-path files/globs + the 3 justified minimal extensions above
  (`tree-shape.ts`, `validate-worker-json.ts` + test file, `ground-truth.md`) — 9 files total.
  If implementing this reveals that `orchestrator.md`, `router.md`, or `recovery-protocol.md`
  needs a *behavioral* (not doc-tense) change to make investigator "fully" wired — **stop**,
  that is out of scope (the note-landing → router-re-route wiring is fully documented as a
  trigger relationship in `phase-handle.md`; the re-route re-invocation logic itself already
  exists in `router.md`, landed #95).
- **Do not touch `src/agents/router.md`** to fix its pre-existing missing `model: sonnet`
  defect — confirmed pre-existing, confirmed unrelated, confirmed out of this issue's declared
  scope. Flag for a separate quick-fix issue (see "Discovered pre-existing defect" above).
- **`investigator.md` frontmatter MUST include `model: sonnet` verbatim.** Unlike #95's router
  (where the ADR's haiku-tier guidance conflicted with a since-superseded `V-AGENT-01` reading),
  this is now a direct, unconditional codebase requirement (`checkAgentFrontmatter`) — no
  Decision Record needed, just correct execution.
- **`investigator.md` keeps the blanket `disallowedTools: [Write, Edit, Delete]`.** Do not
  invent a per-path tool-scoping mechanism in frontmatter — none exists in this codebase's
  `denyMatrix` schema. The note file is written via Bash. See Decision Record 2.
- **Investigator never touches `queue.json` or `findings-ledger.json`.** Its only filesystem
  write is its own note file. If implementing this reveals investigator "needs" to log
  something to the ledger, **stop** — that is router's job (ADR-004 SRP boundary), not a gap
  in this plan.
- **Zero new re-route dispatch code.** The router-side "am I stale, should I re-run" logic
  already exists (`router.md`'s re-route checkpoint table, `recovery-protocol.md` §8). This
  issue produces the *evidence* that trigger relies on — it does not implement the trigger's
  consumption logic.
- If `bun run build` or `bun run verify` fails on a check unrelated to this diff (i.e., either
  of the 2 pre-existing router.md failures documented above), do not attempt to fix them —
  confirm they are exactly those 2, unchanged, and report them as pre-existing in the PR
  description rather than treating them as a regression this PR introduced.
- After editing all touch-path files, run `bun run build` to regenerate every mirror before
  running `bun run verify` — never hand-edit a mirror file.

### Decision Record 1 — Note file path: `plans/issue-N-{research,investigation}.md` (Hard Choice Protocol)

- **Context**: ADR-004's flowchart and `recovery-protocol.md` (§6(d), §8) reference bare
  filenames `issue-N-research.md` / `issue-N-investigation.md` with no directory prefix —
  genuinely unspecified in the source documents. `blackhole-state.md`'s canonical `.blackhole/*`
  path table doesn't enumerate a notes directory. `planner.md`'s Design Track (#94, merged)
  already established a direct, concrete precedent for exactly this class of artifact: a
  same-issue sibling artifact distinguished by filename suffix, co-located with the plan itself
  (`plans/issue-N.md` vs `plans/issue-N-design.md`).
- **Alternatives**: (a) invent a new top-level notes directory (e.g. `.blackhole/notes/`); (b)
  co-locate in `plans/`, following the design-note precedent exactly (`plans/issue-N-research.md`
  / `plans/issue-N-investigation.md`).
- **Choice**: (b).
- **Rationale**: (a) invents a new directory not present anywhere in `blackhole-state.md`'s
  canonical path table, with no precedent to ground it and no automated check that would catch
  drift from an ad hoc choice. (b) reuses an already-merged, already-verified convention
  field-for-field — same directory, same suffix-based naming scheme, same "artifact family for
  one issue" semantics `planner.md` already documents for the design track. Lower risk (proven
  pattern), zero new schema surface, and trivially discoverable by anyone who already knows
  where plans live.
- **Confidence**: High — direct structural mirroring of an already-merged, already-verified
  precedent in the same repo, same ADR-004 sequence.

### Decision Record 2 — Note-file write via Bash, not a per-path tool exception (Hard Choice Protocol)

- **Context**: AC2 says "disallowedTools: [Write, Edit, Delete] except its own note file". The
  `denyMatrix` schema (`scripts/verify.ts` `checkAgentToolPolicy`, base commit) is a flat
  per-agent-file list — no per-path exception mechanism exists or is checked for. `router.md`
  already established the precedent that "coordinate-only" agents (blanket
  `disallowedTools: [Write, Edit, Delete]`) can still produce filesystem artifacts by using the
  **Bash** tool (which is not in the deny-list) for the mutation, instead of the `Write`/`Edit`
  tool.
- **Alternatives**: (a) invent a path-scoped tool-policy syntax (e.g.
  `disallowedTools: [Write(except: notes/*), Edit, Delete]`) requiring a new `denyMatrix`
  parsing capability in `verify.ts`; (b) keep the blanket `disallowedTools: [Write, Edit,
  Delete]` and document that the note file is produced via Bash heredoc + atomic write, exactly
  mirroring `router.md`'s `queue.json`/ledger write protocol.
- **Choice**: (b).
- **Rationale**: (a) requires inventing new `verify.ts` parsing logic under a touch-path
  (`scripts/verify.ts` is declared, but a schema-syntax invention is a materially larger,
  speculative change than this issue's AC calls for — `V-YAGNI-01`) for a capability the ADR
  never actually requires (the ADR's "read-only investigation tool" framing is about *not*
  editing arbitrary codebase files, which the blanket deny-list already guarantees — it does
  not require literal `Write`-tool access to one specific path). (b) delivers the exact same
  functional guarantee (investigator can produce its note, cannot touch anything else) using a
  mechanism already proven correct and already verified for `router.md`'s two writes.
- **Confidence**: High — `router.md`'s write protocol is the direct, already-merged precedent
  for "coordinate-only agent that still needs to produce exactly one artifact."

### Decision Record 3 — `scripts/tree-shape.ts` touch-path extension (Hard Choice Protocol)

- **Context**: `geminiWorkspaceTreeErrors` and `codexTreeErrors` both hardcode
  `agentFiles.length !== 6` (post-#95 baseline). `build.ts` calls both and `throw`s on
  mismatch as part of `bun run build` itself, not just `bun run verify`.
- **Alternatives**: (a) leave `tree-shape.ts` untouched (issue body's literal 6-item list); (b)
  update the two `6` → `7` literals plus adjacent doc comments.
- **Choice**: (b).
- **Rationale**: identical to #95's own Decision Record 3 for the same file — (a) makes `bun
  run build` literally throw the moment `investigator.md` exists; (b) is two one-line literal
  changes, within `default_touch_paths`, and is the exact extension class #93/#95 already
  established as acceptable practice.
- **Confidence**: High — verified by reading `build.ts`'s call sites directly.

### Decision Record 4 — `scripts/validate-worker-json.ts` + test file + `ground-truth.md` touch-path extensions (Hard Choice Protocol)

- **Context**: `Role` union has no `investigator` member; `ground-truth.md`'s `agent_count: 6`
  is compared against the live filesystem count by `checkGroundTruth()` (`V-GROUND-01`). The
  issue's own declared touch-path includes `fixtures/worker-json/ (investigator fixtures)`.
- **Alternatives**: (a) add fixtures/skip ground-truth without touching the validator/
  ground-truth (satisfies the issue body's literal 6-item list); (b) add `'investigator'` to
  `Role`, a `validateInvestigator()` function, matching test cases, and bump `ground-truth.md`'s
  `agent_count` + table row.
- **Choice**: (b).
- **Rationale**: (a) produces orphaned, untested fixtures (same anti-pattern PR #87 fixed, and
  #95's own Decision Record 4 fixed identically for router — direct, on-point, same-sequence
  precedent) **and** leaves `bun run verify` broken (`V-GROUND-01` agent-count mismatch)
  independent of the pre-existing router.md defect. (b) is the same scope and justification
  #95's plan already used for the identical `validate-worker-json.ts` pair, plus the mechanical
  `ground-truth.md` correction `checkGroundTruth()`'s source read directly requires.
- **Confidence**: High — both failure modes (orphaned fixtures, `V-GROUND-01` mismatch)
  verified directly against this repo's code, not inferred.

### Decision Record 5 — Investigator spawn/trigger wiring lives in `phase-handle.md`, not `orchestrator.md` (Hard Choice Protocol)

- **Context**: mirrors #95's own Decision Record 2 exactly. ADR-004's flowchart shows
  `RouterA -->|"needs_research"| Research["investigator..."]` — read literally this could
  suggest `orchestrator.md`'s dispatch logic needs a new branch. But `orchestrator.md` is not a
  declared touch-path for #96, and `phase-handle.md`'s existing "Router agent (ADR-004)"
  section already established the pattern of self-contained Handle-phase checklist items (spawn
  point, checkpoint triggers) without touching `orchestrator.md`.
- **Alternatives**: (a) add investigator dispatch branches to `orchestrator.md`'s Route-derived
  dispatch section; (b) document the spawn condition and note-landing → re-route relationship
  entirely within `phase-handle.md`'s new "Investigator agent (ADR-004)" section, cross-
  referencing `investigator.md` and `router.md` without duplicating their content.
- **Choice**: (b).
- **Rationale**: identical reasoning to #95 Decision Record 2 — (a) is a materially larger
  blast radius than a declared touch-path permits; (b) is the literal, conservative reading of
  this issue's own declared touch-path list and mirrors the exact pattern #95 already
  established, one issue prior, in the same ADR-004 sequence.
- **Confidence**: High — direct precedent from #95, same file, same section-naming convention
  (`## {Agent} agent (ADR-004)`).

## Task Breakdown

- [ ] **TDD Baseline Verification**: On base commit `1a9905c`, run `bun test` (confirm 195
      pass / 0 fail) and `VERIFY_SKIP_BUILD=1 bun run verify` (confirm exactly the 2 known
      pre-existing failures — `V-AGENT-01`/`V-CODEX-04` on `router.md`, 16/18 checks passed —
      and no others). Record this as the known-red baseline before touching any file; do not
      attempt to fix it (see "Discovered pre-existing defect" and Stop Conditions above).
- [ ] **AC1/AC2/AC3/AC4 — `src/agents/investigator.md` (new)**: Frontmatter `name: investigator`,
      `description` (one line, mirrors issue title), `model: sonnet` (mandatory, see Discovered
      pre-existing defect), `permissionMode: default`, `disallowedTools: [Write, Edit, Delete]`
      (Decision Record 2). Body sections, mirroring `router.md`'s proven structure:
      1. Binding rules line (`{{VCODES_PATH}}`).
      2. **Role**: evidence-gathering only; reads issue title/body/labels + `route` (read-only,
         for `computed_at_revision`); sub-mode (`research` or `investigate`) is set by an
         explicit spawn-context directive (mirrors `planner.md`'s `track: skip`/`track: design`
         directive pattern) — never self-selected from issue content; never plans, never
         implements, never spawns workers, never mutates `queue.json`/`findings-ledger.json`
         (AC4 wiring note: notes are the re-route-checkpoint *trigger*, not investigator's own
         responsibility to consume — that's router's job, cross-reference `router.md`).
      3. **Tool policy**: state explicitly that the blanket `disallowedTools` list is
         unchanged from other coordinate-only agents; the one note-file write happens via Bash
         heredoc + atomic write (`blackhole-state.md`'s `.tmp` + `mv` pattern), never via the
         `Write`/`Edit` tool (Decision Record 2, cross-reference `router.md`'s write protocol
         for the mechanism precedent — do not duplicate the write-protocol prose itself,
         `V-DRY-01`).
      4. **`investigate` sub-mode** (AC3): minimum 2–3 ranked hypotheses with evidence-for/
         evidence-against per hypothesis; cheapest test first; loop until confirmed or
         exhausted (on full refutation, re-examine assumptions rather than dead-ending);
         delegates test execution to another agent/tool rather than asserting outcomes itself.
      5. **`research` sub-mode** (AC3): multi-source (codebase search + external docs/
         changelog — not docs-lookup alone); every claim cites its source and is
         cross-referenced against actual code; uncertainty stated explicitly, never smoothed
         over.
      6. **Note schema** (AC4): fixed frontmatter — `issue` (number), `sub_mode` (`research` |
         `investigate`), `confidence` (0–100), `computed_at_revision` (number, = `route.revision`
         read at spawn time) — plus required sections per sub-mode: `investigate` →
         Symptoms/Hypotheses/Root Cause/Resolution; `research` → Executive
         Summary/Findings/Sources. State the file path convention (Decision Record 1):
         `plans/issue-N-research.md` / `plans/issue-N-investigation.md`.
      7. **Return format**: JSON envelope `{ "status": "complete" | "error", "note_path":
         string | null, "sub_mode": "research" | "investigate", "confidence": number | null,
         "computed_at_revision": number | null, "error": "..." }` (`error` only when
         `status: error`) — matches `worker-schemas.md` § Investigator.
- [ ] **AC5 — `scripts/build.ts` `AGENT_NAMES`**: Append `'investigator'` to the array literal
      (line 224). No other edit in this file.
- [ ] **AC5/AC6 — `scripts/verify.ts`**:
      - `checkAgentToolPolicy` `denyMatrix`: add `'investigator.md': ['Write', 'Edit',
        'Delete']`.
      - `checkDelegationContracts` `outputAgents`: add `'investigator.md'` (NOT `workers`).
      - `checkGeminiBuild` (delegates to `tree-shape.ts`): confirm 7-agent count propagates
        after the `tree-shape.ts` edit below — no separate hardcoded literal in `verify.ts`
        itself for this check (verified by reading the call site).
- [ ] **Decision Record 3 — `scripts/tree-shape.ts`**: `geminiWorkspaceTreeErrors` (line 65)
      and `codexTreeErrors` (line 106): `agentFiles.length !== 6` → `!== 7`; update the two
      adjacent "expected 6 agents"/"expected 6 agent YAML files" message literals and the
      "requires exactly 6 agents" doc comments to say 7. Touch nothing else in this file.
- [ ] **Decision Record 4 — `scripts/validate-worker-json.ts` + test file**:
      - `Role` union: add `'investigator'`.
      - New constants: `INVESTIGATOR_STATUSES = ['complete', 'error']`, `SUB_MODES =
        ['research', 'investigate']` (reuse existing `pushEnumError`/`requireField` helpers —
        `V-INT-02`, do not reimplement).
      - New `validateInvestigator(data)`: `status` required enum (`INVESTIGATOR_STATUSES`);
        when `status: complete`, `note_path` required string, `sub_mode` required enum
        (`SUB_MODES`), `confidence` required number 0–100, `computed_at_revision` required
        number; when `status: error`, `error` required string.
      - `validateWorker()` switch: add `case 'investigator': return validateInvestigator(data);`.
      - `ROLE_FROM_TYPE`: add `investigator: 'investigator'`, `'blackhole:investigator':
        'investigator'`.
      - `ROLE_PATTERN`: widen to
        `/\b(?:blackhole:)?(planner|implementer|reviewer|router|investigator)\b/i`.
      - Test file: mirror existing `describe('validateWorker router', ...)` block — add
        `describe('validateWorker investigator', ...)` with valid-complete-research,
        valid-complete-investigate, invalid-sub-mode, invalid-confidence-range, valid-error,
        invalid-error-missing-error-field cases (6 total); add a `resolveRole` case asserting
        `{ subagent_type: 'investigator' }` → `'investigator'` and `{ subagent_type:
        'blackhole:investigator' }` → `'investigator'`.
- [ ] **AC5 — `fixtures/worker-json/` investigator fixtures**: `investigator-complete-
      research.json` (valid), `investigator-complete-investigate.json` (valid),
      `investigator-complete-invalid-sub-mode.json` (invalid enum),
      `investigator-complete-invalid-confidence-range.json` (confidence outside 0-100),
      `investigator-error.json` (valid error shape), `investigator-error-missing-error-
      field.json` (invalid — `status: error` without `error` string). 6 fixtures, matching 6
      new test cases above.
- [ ] **AC5 — `src/references/worker-schemas.md`**: New `## Investigator` section (placed
      after `## Router`, before `## Review aggregate`) mirroring the existing sections'
      structure: return-JSON example, field table (`status`, `note_path`, `sub_mode`,
      `confidence`, `computed_at_revision`, `error`), a short prose note on the note-file's own
      frontmatter/section schema (cross-reference `investigator.md` for the full sub-mode
      behavioral spec — do not duplicate, `V-DRY-01`), and the `plans/issue-N-{research,
      investigation}.md` path convention (Decision Record 1).
- [ ] **Decision Record 4 (cont.) — `src/references/ground-truth.md`**: `agent_count`: `6` →
      `7`; add table row `| investigator | \`src/agents/investigator.md\` |` (append last —
      `V-GROUND-01` only checks count, not row order, confirmed by reading `checkGroundTruth`).
- [ ] **Decision Record 5 — `src/references/phase-handle.md`**: New "## Investigator agent
      (ADR-004)" section (after the existing "## Router agent (ADR-004)" section): (1) spawn
      condition — `route.needs_research` or `route.needs_investigation` true (computed by
      router's initial pass), Handle spawns `investigator` for that sub-mode; (2) note-landing
      → router re-route-checkpoint trigger relationship, cross-referencing `router.md`'s
      already-existing checkpoint table (state which checkpoints become reachable now:
      `research-landed`/`investigation-landed`, per `recovery-protocol.md` §6(d)/§8 — do not
      duplicate the staleness-check logic itself, `V-DRY-01`); (3) explicit scope note:
      investigator never mutates `queue.json`/`findings-ledger.json`, only produces its note
      file (Decision Record 5, cross-reference the SRP-boundary rationale from ADR-004
      Trade-offs table).
- [ ] **Verify Integrity — Build**: Run `bun run build && bun run verify`; confirm exactly the
      2 known pre-existing failures remain (`V-AGENT-01`/`V-CODEX-04` on `router.md`,
      unchanged) and no new failures. Specifically re-check `V-GROUND-01` (agent_count 7
      matches filesystem), `V-TOOLS-01` (investigator.md deny-list correct), `V-AGENT-01`
      (investigator.md **has** `model: sonnet` — contrast with router.md's known gap),
      `V-DELEG-01` (investigator.md in `outputAgents`, not `workers`), `V-GEMINI-01`/
      `V-CODEX-01..03` (7-agent count propagates through Gemini workspace + Codex builds
      without the `tree-shape.ts` `throw`), `V-SCHEMA-01` (unaffected), `V-PLAN-01`
      (unaffected). Confirm regenerated mirrors are committed alongside the `src/` diff.
- [ ] **Verify Integrity — Tests**: Run `bun test` (full suite); confirm the 6 new investigator
      test cases pass and no existing test regresses (196 → 202 total, approximately).
- [ ] **Documentation cross-check**: Confirm `documentation/decisions/ADR-004-adaptive-
      phase-routing.md` needs no edit (source of truth this plan implements from); confirm PR
      description explicitly documents: the 3 touch-path extensions (Decision Records 3–4),
      the 2 note-file/tool-policy design decisions (Decision Records 1–2), the spawn-wiring
      scope decision (Decision Record 5), the 3 explicitly-deferred documentation staleness
      gaps (`recovery-protocol.md`, `router.md`, `queue-dag.md`), and the pre-existing
      `router.md model: sonnet` defect with a recommendation to file it separately — rather
      than leaving any of them silent.

## Sprint Contract

Done when:
1. All 6 declared touch-paths + 3 justified extensions (`scripts/tree-shape.ts`,
   `scripts/validate-worker-json.ts` + test file, `src/references/ground-truth.md`) reflect
   the API Contract table exactly as specified.
2. `investigator.md` exists with the frontmatter/body shape specified in Task Breakdown;
   `model: sonnet` present; `disallowedTools: [Write, Edit, Delete]`.
3. `bun run build && bun run verify` exits with **exactly the 2 known pre-existing failures**
   (`V-AGENT-01`/`V-CODEX-04` on `router.md`, unrelated to this PR) and zero new failures;
   `V-GROUND-01`, `V-TOOLS-01`, `V-DELEG-01`, `V-GEMINI-01`, `V-GEMINI-02`, `V-CODEX-01..03`
   all pass with the 7-agent count; regenerated mirrors committed alongside the `src/` diff.
4. `bun test` passes (full suite, including 6 new investigator-role test cases, no
   regressions).
5. `phase-handle.md` documents the investigator spawn condition and note-landing →
   re-route-checkpoint trigger relationship, with an explicit scope note that investigator
   never mutates `queue.json`/`findings-ledger.json` (Decision Record 5).
6. `worker-schemas.md` contains an `## Investigator` section consistent with the
   Planner/Implementer/Reviewer/Router sections' format, plus the note-file schema and path
   convention.
7. PR description documents all 5 Decision Records, the 3 deferred documentation staleness
   gaps, and the pre-existing `router.md` defect recommendation, and links `Closes #96`.
8. No edits anywhere to `src/agents/orchestrator.md`, `src/agents/router.md`, `src/references/
   recovery-protocol.md`, `src/references/queue-dag.md`, or `src/references/config-template.md`
   — diff review confirms zero drift into #93/#95/#98 scope or into the pre-existing router.md
   defect's fix.
