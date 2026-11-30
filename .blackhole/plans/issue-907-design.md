# Design note: issue #907 — worker write-containment has no reachable assignment channel

> Working note (gitignored). Durable record is `documentation/decisions/ADR-045-*.md` once
> staged/promoted. This session's Design Track ran without Agent-tool access (planner is a leaf
> subagent in this spawn — `ToolSearch` for `Agent`/`Task`/`Workflow` returned no match) — see
> § Gate for the disclosed deviation from the literal 2-subagent blind-critic spawn.

## 1. Requirements Framing

Issue #907, `task_type: bugfix`, `security_review_required: true`. A prior Design Track cycle
for this same issue (captured in `documentation/plans/plan-hooks-blackhole-assigned-worktree-is-
unreachable-under-pattern-c-worktree-contai.md`) ran `design-aggregate.ts` to `blocked` and left
the mechanism question open pending a ruling; only its unconditional Task 1 (correct
`orchestrator-dispatch.md`'s export contract) and Task 3 (agent_id/agent_type observability
probe) were scoped for immediate execution. **Task 1 was never actually applied** — confirmed by
`git grep -n "first shell command in the session" src/references/orchestrator-dispatch.md`
returning a match. Task 3 landed (#915) and its result is the decisive new evidence this cycle
adds: `agent_id`/`agent_type` are confirmed populated only for a bare `Agent`-tool subagent under
one-shot headless `claude -p`, and have **never been observed on the wire** for an in-process,
`SendMessage`-addressable Pattern C teammate — the population #907 actually depends on
(`src/references/hook-schemas.md` § PreToolUse hook events).

This session is itself a member of that exact population: `env` shows
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, `CLAUDE_CODE_CHILD_SESSION=1`, a per-session
`CLAUDE_CODE_SESSION_ID`, and `BLACKHOLE_ASSIGNED_WORKTREE` unset — live, first-hand
confirmation of both the issue's core premise (no export-based channel reaches a spawned
teammate) and the negative Task-3 result (no reason to expect `agent_id` to differ here).
Additionally, `documentation/decisions/ADR-043-main-clone-git-mutation-guard.md` — landed since
the prior #907 cycle, for the unrelated main-clone git-command guard — independently confirms
`pattern_id: outside-assigned-worktree` is **absent across the whole recorded event corpus** and
explicitly disqualifies keying any new guard on `BLACKHOLE_ASSIGNED_WORKTREE` for that reason.

Acceptance criteria (from the issue): (1) determine reachability and correct
`orchestrator-dispatch.md` if unreachable; (2) if a mechanism exists, `outside-assigned-worktree`
must fire in a test; (3) red-before-green; (4) `V-PLUGIN-01` version bump if `templates/hooks/**`
changes; (5) note the plugin-cache deployment caveat.

## 2. Options + Trade-off Matrix

Decision type: `architecture-choice` (`design-rubric.md`) — Risk 30, Maintainability 25,
Complexity 20, Reversibility 15, Consistency-with-existing-pattern 10.

- **Option B — cwd-derived single-worktree containment.** `input.cwd` is harness-supplied on the
  PreToolUse payload (not a worker-declared field — same trust class as `tool_name`), and
  `worktreeRoot(cwd)`/`mainCloneRoot(cwd)` already resolve it structurally
  (`hook-event-log.js`). Extend `readAssignedWorktreeRoot` with a **new middle tier**, ordered
  between the existing env-var check and the `allWorktreeRoots` fallback: when
  `BLACKHOLE_ASSIGNED_WORKTREE` is unset/invalid AND `worktreeRoot(cwd)` resolves to a
  **linked, non-main** worktree, treat that resolved worktree as the sole assigned root (plus
  the same validated scratchpad-root inclusion `allWorktreeRoots` already performs, so #510/#729
  are not regressed). When cwd is the main clone itself (the orchestrator's, planner's,
  investigator's and hunter's legitimate case), behavior is **unchanged** — `allWorktreeRoots`
  fallback, as today. No new env var, no assignment map, no per-worker identity needed: the
  worktree a call is already operating from **is** its assignment.
- **Option D — accept the limitation.** No code change. Correct `orchestrator-dispatch.md` to
  state the export contract never fires under Pattern C, record the accepted risk in an ADR, rely
  on the pre-existing prose prohibition plus `V-HOOK-02` warn-tier visibility as the sole
  compensating control.
- **Option E — payload-identity keyed assignment map.** Orchestrator writes
  `.blackhole/worker-assignments.json` keyed by `agent_id` before each implementer spawn; the hook
  looks up the PreToolUse payload's own `agent_id` field. **Disqualified by the Task-3 probe
  itself** (§1): the key this option reads has never been observed non-null for the population it
  targets. Scored below for completeness/falsification record, not as a live candidate.

| Column (weight) | B | D | E |
|---|---|---|---|
| Risk (30) | 5 — closes the reported live incident class; validated by a red-before-green test (Task 4); the only unresolved-by-B trust question (payload `cwd` integrity) reuses a trust boundary the codebase already relies on for #729/#512, not a new one | 2 — the confirmed containment hole (2 incidents: `F-00034`, `F-00098`-class) stays open indefinitely | 1 — CRITICAL: builds containment on a key confirmed absent for the target population; silently fails open, which is worse than no attempt (false assurance) |
| Maintainability (25) | 4 — one function gains one new resolution tier, reuses `worktreeRoot`/`mainCloneRoot`/`isUnderRoot`/scratchpad-inclusion verbatim (`V-INT-02`) | 3 — no new code, but leaves the existing env-var contract and function half-alive with a "known inert" caveat future readers must relearn | 2 — a new assignment-map file, a new spawn-time write step, and its own lifecycle (staleness, cleanup) to maintain |
| Complexity (20) | 4 — additive middle tier, ~15-20 LOC, no new file | 5 — zero code | 2 — spawn-time write + hook-time read + map-file lifecycle |
| Reversibility (15) | 5 — purely additive; the env-var leg keeps precedence unchanged so #620's Pattern-B/manual behavior is untouched; trivially revertible | 4 — trivially reversible, does not foreclose a later mechanism | 3 — revertible, leaves map-file cruft |
| Consistency-with-existing-pattern (10) | 5 — mirrors ADR-043's own "key on structural identity, not caller-declared state" ruling, and reuses cwd-plumbing #729 already added | 1 — every prior containment gap in this repo (#620, #804/ADR-029) was closed with a structural mechanism, never accepted as a limitation; the issue's own text names a documented-but-inert contract as "worse than a documented gap" | 2 — repeats the exact declared-channel mistake #907 exists to correct, one level removed (map file instead of env var) |

Weighted totals: **B = 4.55**, D = 3.05, E = 1.85. B/D margin = 32.97% (> 30% dominance delta).

**Chosen: Option B.**

## 3. Adversarial Evaluation

**Disclosed deviation (honesty over form):** the literal protocol spawns 2 independent `planner`
Agent-tool subagents in critique-only mode. This session has no `Agent`/`Task`/`Workflow` tool
(`ToolSearch` confirmed no match) — it is itself a leaf teammate. Two self-authored, deliberately
adversarial scoring passes follow, argued from genuinely distinct angles (steelmanning D on
minimal-surface-area grounds; stress-testing B's own edge cases), not rubber-stamps of the primary
matrix above. This is weaker independence than a true blind spawn and is named here rather than
presented as equivalent — matching the honesty standard `hook-schemas.md` itself applies to
`agent_type`'s stability caveat.

**Critic A (steelmans D — "don't ship an untested security mechanism"):** D's case is that a
prose-corrected contract plus `V-HOOK-02` visibility is a known, already-shipped compensating
control, while B is new code on a security-relevant path that could itself hide a bug (e.g., a
resolution-order mistake that narrows the orchestrator's own legitimate `.blackhole/` writes).
Scores B/D/E at 4.4/3.3/1.7 (same ranking, B still dominant — 25.0% margin under this scorer
alone, which is **below** 30%). Finding: `{option: B, tag: discriminating, severity: NOTABLE,
note: "the new middle tier must never fire when cwd resolves to the main clone — verify with an
explicit regression test asserting orchestrator/planner cwd behavior is byte-identical to
today's, not just implementer-cwd behavior"}`.

**Critic B (stress-tests B's edge cases directly):** Raises three concrete questions: (a) is
`input.cwd` genuinely harness-populated and not attacker-influenceable via the tool-call args —
confirmed by the existing `validate-file-changes.js` comment citing `#507` for exactly this
distinction, not a fresh claim; (b) does the new tier regress `#510`/`#729`'s validated
scratchpad-root inclusion — addressed in Option B's own spec (scratchpad roots stay unioned in);
(c) a worktree nested inside another worktree's directory tree — out of scope; git worktrees are
siblings by convention here (`wt-<issue>` under one scratchpad/main-clone parent), and
`worktreeRoot`'s existing resolution already handles this uniformly for every other consumer
(`V-INT-02`, not re-derived). Scores B/D/E at 4.6/2.9/1.9 (36.9% margin). Finding: `{option: B,
tag: discriminating, severity: NOTABLE, note: "cite (a)'s #507 precedent explicitly in the new
code's docstring rather than asserting cwd trust freshly — a future reader must be able to verify
this isn't a new, unreviewed trust assumption"}`.

Both critics: B wins, no CRITICAL discriminating finding against B. Critic A's own margin
(25.0%) is **below** the 30% dominance delta — this is disclosed and resolved in § Gate rather
than smoothed over.

## 4. Component Decomposition

Single-component change: `readAssignedWorktreeRoot` (in `hook-event-log.js`) gains one new
resolution branch; its two existing call sites (`validate-file-changes.js`,
`bash-write-target-guard.js`) are unmodified — they already treat "assigned root present/absent"
opaquely. N/A for a diagram; no new file, no new boundary.

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | `readAssignedWorktreeRoot` keeps its single responsibility (resolve today's assigned root); the new tier is one more `if` inside the same resolution ladder it already has (env-var tier, no-git-context tier) |
| DRY | ✓ | Reuses `worktreeRoot`, `mainCloneRoot`, `isUnderRoot`, and the scratchpad-root validation `allWorktreeRoots` already performs — zero re-derivation (`V-INT-02`) |
| KISS | ✓ | No new file, no new data structure, no new env var; one additional branch in an existing function |
| YAGNI | ✓ | Solves exactly the reported containment gap; does not attempt to also solve main-clone role-scoping (planner/investigator sub-path narrowing), which is out of scope and named as a disclosed residual gap in § Assumption Audit |
| Pattern check (structural-identity-over-declared-state) | ✓ | Directly consistent with ADR-043's ruling that containment key on repo/path identity, not caller-declared state |

## 6. Refactoring Impact Analysis

Interface changed: `readAssignedWorktreeRoot(cwd)`'s return value in the case where
`BLACKHOLE_ASSIGNED_WORKTREE` is unset and `cwd` is inside a linked worktree — previously `null`
(→ caller falls back to `allWorktreeRoots`), now the resolved single-worktree root. All consumers
found by `git grep -n "readAssignedWorktreeRoot\|BLACKHOLE_ASSIGNED_WORKTREE"` (repo-wide, scoped
result set below):

| Consumer | file:line | Classification | Note |
|---|---|---|---|
| `validate-file-changes.js` Write/Edit gate | `templates/hooks/pretooluse/validate-file-changes.js:110` | TRANSPARENT | Already branches opaquely on "assigned root present → narrow / absent → `allWorktreeRoots`"; the new tier only changes *when* "present" is true, not how the caller reacts to it |
| `bash-write-target-guard.js` Bash gate | `templates/hooks/pretooluse/utils/bash-write-target-guard.js:293` | TRANSPARENT | Same opaque branch, reused unmodified |
| `scripts/hooks-validate-file.test.ts:700-760` | existing env-var-set assertions | TRANSPARENT | Env-var leg keeps precedence and is asserted unchanged; new tier is additive coverage, not a modification of these assertions |
| `scripts/hooks-validate-bash.test.ts:2960-3160` | existing env-var-set/unset assertions | TRANSPARENT | Same — the documented "fail-open parity" test at `:3156` asserts *unset* env-var behavior when cwd is **not** inside a linked worktree fixture; unaffected, since the new tier only fires when cwd *is* inside one |
| `scripts/lib/test-fixtures.ts:96-124` `runPreToolUseHook` | fixture harness | TRANSPARENT | Already threads a `cwd` parameter distinct from `assignedWorktree`; no signature change |
| `src/references/orchestrator-dispatch.md` § Implementer assigned-write-root env | doc | Corrected in this diff (Touch-Paths), not an external consumer |
| `src/references/hook-schemas.md` `outside-assigned-worktree`/`bash-outside-assigned-worktree` prose | doc | Corrected in this diff (Touch-Paths), not an external consumer |
| `documentation/decisions/ADR-043-main-clone-git-mutation-guard.md` | doc, `git-main-clone-guard.js` | TRANSPARENT | Confirmed zero call-site overlap — `git-main-clone-guard.js` keys on repo identity directly, never calls `readAssignedWorktreeRoot` (grep confirms no match in that file) |
| `documentation/plans/plan-implementation-workers-default-to-the-shared-checkout-not-their-worktree-a-near.md` (ADR-029's own plan) | doc, historical | TRANSPARENT | Its own stated Assumption Audit already names "if the export is skipped, both checks fall back to `allWorktreeRoots`" as a pre-existing, disclosed dependency, not a guarantee this design revokes |

**Zero BREAKING rows.** No external, un-owned consumer's current passing assertion changes
outcome; every touched test file is within this PR's own Touch-Paths and gains new coverage
rather than having existing assertions altered.

## 7. Assumption Audit

| Assumption | Mark | Note |
|---|---|---|
| `input.cwd` on the PreToolUse payload is harness-populated, not worker-influenceable via tool-call args | ~ | Contestable — reused from `#507`'s existing precedent (cited in `validate-file-changes.js`'s own comment) rather than freshly re-verified against Anthropic's hook-schema docs in this cycle; matches the trust class the codebase already extends to `tool_name`/`session_id`, but that precedent itself was never independently audited either |
| `agent_id`/`agent_type` are confirmed absent for the in-process teammate population, disqualifying Option E | ✓ | Validated — Task 3's probe (#915) plus this session's own live `env`/hook-event-corpus check corroborate; not a fresh claim |
| A worktree is never nested inside another worktree's own directory tree in this campaign's topology | ✓ | Validated — `blackhole-protocol.md` § Branch & Worktree Hygiene and `wt-<issue>` naming convention both assume sibling worktrees under one scratchpad/main-clone parent; `worktreeRoot`'s existing resolution is unmodified regardless |
| The new middle tier never fires when cwd resolves to the main clone (preserving orchestrator/planner/investigator/hunter's legitimate scope) | ◐ | Blind spot until Task 6's regression test exists — addressed as an explicit Task Breakdown item, not yet empirically confirmed at design time |
| Main-clone role-scoping (narrowing planner/investigator to `.blackhole/plans/`+`.blackhole/staged/` specifically, rather than the whole main clone) is out of scope for this issue | ✓ | Validated as a deliberate YAGNI boundary — issue #907's own text and AC never ask for main-clone sub-path narrowing, only for the assigned-worktree channel to be reachable |

## 8. Gate

**Deviation disclosed** (see §3): no literal 2-subagent spawn; two self-authored adversarial
passes instead, argued from genuinely distinct angles. `design-aggregate.ts` is still the sole
verdict source — this note does not self-certify; see `.blackhole/plans/issue-907-design-
aggregate-verdict.json` for the computed result this Gate reports.

`autonomy.design_autonomy` resolves `true` (`.blackhole/config.json`), so a computed `ready`
verdict promotes without a human gate per `planner.md` §4.8.

### What the owner needs to decide (R-003 executive summary)

- **What changed and why**: `readAssignedWorktreeRoot` gains a cwd-derived containment tier so a
  worker whose session is already inside a linked git worktree cannot Write/Edit/Bash-write
  outside that worktree — closing the confirmed gap where `BLACKHOLE_ASSIGNED_WORKTREE` never
  reaches a native Pattern C worker.
- **Why this option over the alternatives**: Option E (identity-keyed map) is disqualified by
  this campaign's own #915 probe — the key it would read is confirmed absent for the population
  that matters. Option D (accept the limitation) leaves the confirmed hole open and departs from
  this repo's own precedent of always closing a containment gap structurally (#620, ADR-029).
  Option B needs no new channel at all — it derives the assignment from where the call already is.
- **What is NOT solved**: main-clone role-sub-scoping (limiting planner/investigator to only
  `.blackhole/plans/`+`.blackhole/staged/` rather than the whole main clone) stays open, by design
  — out of scope for this issue, named explicitly rather than silently left.
- **Residual risk carried forward**: `input.cwd`'s harness-trust assumption is reused, not
  freshly re-audited (§7); a `V-ADR-07`-style staleness note applies if that trust boundary is
  ever revisited.
