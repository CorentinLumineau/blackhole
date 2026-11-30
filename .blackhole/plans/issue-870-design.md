---
issue: 870
plan_base_commit: f4d6ce54728a0b17ca2ccb93f836591c1eeb05a7
track: design
task_type: bugfix
ui_gate: null
rulings_checked_at: 5
---

# Design: Issue #870 — hooks: mercure co-install runs two divergent PreToolUse validators

## 1. Requirements Framing

**Issue body (verbatim source)**: #447 forked mercure's two PreToolUse hooks into
`templates/hooks/pretooluse/`. A user with both plugins installed now runs two validators per
tool call, and the two pattern files have drifted — 194 differing code lines / 122 differing
`bash-patterns.json` lines on the Bash gate, 441 differing code lines / 166 differing
`file-patterns.json` lines on the Write|Edit gate (blackhole adds worktree containment, mercure
adds an ask→review flow). Either hook's deny blocks the call, so the effective policy is the
union of two lists nobody maintains as one. Fix direction, "cheapest first": **(a)** blackhole's
hooks exit 0 early when a sibling mercure install is detected **and** no `.blackhole/config.json`
is present (interactive session → mercure owns); mercure does the inverse, tracked as a separate
counterpart issue on Gitea, out of this repo's scope. **(b)** converge `bash-patterns.json` /
`file-patterns.json` into one shared file both forks load. Record the decision as an ADR
amendment to ADR-030 or a new ADR. `gain: 6 | effort: 3 | Priority: 48`.

**Routing context**: `needs_design: TRUE` at confidence 75 — below the router's design
threshold (rationale: "design confidence 75 is below threshold [X]; cautious full design flag
applies" — a threshold-triggered cautious default, not a computed judgment per ruling R-003
below). `plan_mode: "quick"` at 80 (exceeds threshold — would have been the track absent the
design flag; per `phase-plan.md` § Route-derived planner spawn precedence, `needs_design` outranks
`plan_mode` when both are live, so this plan runs the Design Track only, not a separate Quick-track
plan). `task_type: "bugfix"` at unspecified-but-live confidence. `security_review_required:
FALSE` at 75 — low-confidence false "due to touching security infrastructure; base classification
holds" per the router's own rationale. `route.ui: FALSE` at 98 (genuine — no UI surface; no
`## UI Interpretation Gate` warranted). `docs_impact: FALSE` at 95.

**Ruling check** (`rulings_revision: 5`, `documentation/reference/product-principles.md`):
**R-001** (documentation floor) is not implicated — this design, if approved, would add an ADR
(exceeding, not falling short of, mercure's own documentation posture). **R-002** (`merge_mode`
no default) is unrelated. **R-003** (executive summary at decision gates) is the standard this
document's § 8 is written to meet. **R-004** (campaign implements, ActionMan reviews) is
unrelated — no forge-review-bot surface here. No conflict found — `ruling_conflicts: []`.

**Pareto gating** (Step 5): issue-stated Gain 6 × (11 − Effort 3) = **48** ≥ 30. Proceeds, and
the issue's own Effort 3 estimate is a real constraint on scope: this design is required to find
the *cheapest* correct fix, not the most thorough one, and treats Option B's higher-effort shape
as a discriminator against it, not merely a preference (see § 2).

**Ground truth verified this session** (`grep`/`Read`,
`/home/clumineau@e-xpertsolutions.lan/Documents/Git/perso/blackhole`): the two hook validators
(`templates/hooks/pretooluse/validate-bash-command.js`, `validate-file-changes.js`) each read
`readHookInput()` then immediately load their pattern set (`loadBashPatterns()` /
`loadFilePatterns()`) before any other check runs — the natural first-line insertion point for an
ownership guard. `hook-event-log.js` already exports `mainCloneRoot(cwd)` (used identically by
`git-main-clone-guard.js`) and `allowSilently()` (`process.exit(0)`, currently the sole
"no pattern matched" fallthrough at the end of each validator — i.e. already the codebase's
convention for "nothing to report, plain allow"). `hook-event-log.js`'s existing
`readScratchpadDir()` already reads `<mainClone>/.blackhole/config.json` and fails closed (returns
`null`, never throws, never trusts an unreadable/malformed file) on every degradation — the exact
pattern this design's config-presence check reuses. Separately, `scripts/lib/hook-sources.ts`
(ADR-044, issue #912) already established that `~/.claude/plugins/installed_plugins.json` is the
authoritative, previously-verified-on-this-workstation source for "which plugins are registered"
— confirmed again this session: its `plugins` object carries the literal key `"mercure@mercure"`
on this machine. That script is orchestrator-side (`scripts/lib/`, consumed by
`plugin-drift-signal.ts`, a once-per-turn advisory signal) and is **not** copied into any plugin's
shipped `hooks/` tree (`scripts/lib/build/trees.ts`'s `copyHooksDir` copies only
`templates/hooks/pretooluse/`) — so a hook validator cannot `require` it at runtime; the detection
primitive this design needs must be re-declared inside `templates/hooks/pretooluse/utils/`,
independently reading the same `installed_plugins.json` file (small, single-purpose, not a
`V-DRY-01` violation — see § 6).

## 2. Options + Trade-off Matrix

**Decision type**: `architecture-choice` (`design-rubric.md`) — this is a dispatch-mechanism
choice between two co-installed, independently-versioned plugins, not a one-off code edit. Fixed
columns/weights: **Risk 30, Maintainability 25, Complexity 20, Reversibility 15,
Consistency-with-existing-pattern 10**. "Risk" reads as the compound of (a) residual risk that the
issue's own failure scenario (a worker seeing a refusal from a hook it cannot reason about, or —
the mirror case an incorrect design would introduce — a call proceeding with *zero* validation
because the guard silently stood down when it should not have) recurs, and (b) collateral risk the
option itself introduces.

**Option A — Ownership early-exit (issue's option (a))**. Add
`templates/hooks/pretooluse/utils/sibling-plugin-guard.js`, a new small guard module in the
existing `utils/*-guard.js` family (`worktree-removal-guard.js`, `git-main-clone-guard.js`,
`bash-write-target-guard.js`). It exports `shouldDeferToMercure(cwd)`: `true` only when (1) a
sibling mercure plugin is registered in `~/.claude/plugins/installed_plugins.json` (any key whose
plugin-name segment, split on `@`, equals `"mercure"` — Assumption 1 below) **and** (2)
`mainCloneRoot(cwd)` resolves to an actual git repository **and** (3) that repository has no
`.blackhole/config.json`. Both `validate-bash-command.js` and `validate-file-changes.js` call this
as the very first check after `readHookInput()`/`cwd` resolution, before pattern loading; a `true`
result calls the existing `allowSilently()` (bare `process.exit(0)`, no event recorded — see
Assumption 3) and returns immediately, so blackhole contributes nothing to that call's validation
and mercure's own hook (already independently registered and already running in parallel — hooks
compose deny-wins with no cross-hook visibility, confirmed by
`documentation/investigations/research-cross-plugin-hook-denial-visibility.md`) is the sole gate.
Any read failure (missing/unreadable/malformed `installed_plugins.json`, no git context, an
anomalous `mainCloneRoot` throw) fails closed toward **not** deferring — blackhole stays active,
mirroring `readScratchpadDir`'s existing fail-closed discipline exactly.

**Option B — Converge pattern files (issue's option (b))**. Merge `bash-patterns.json` /
`file-patterns.json` into one shared file both forks load, so at least the deny lists cannot
drift, without changing which hook(s) run.

**Option C — No detection, no convergence, ADR-record-only.** Document the drift as accepted
risk (an ADR narrating the split ownership intent) with no code change. Included as the
zero-effort baseline the other two must beat, not as a genuine candidate — see the primary's own
critique of it in § 3.


**Option A′ — Option A, with the defer recorded as an auditable hook event (OWNER RULING,
turn 19).** Identical to Option A in detection and effect: blackhole's two PreToolUse validators
exit early and let mercure's own hook be the sole gate, when a sibling mercure install is
detected AND no `.blackhole/config.json` is present. It differs in exactly one respect: the
defer is NOT taken via the existing `allowSilently()` bare `process.exit(0)`. Instead it writes
a hook event (the same `.blackhole/hook-events/` channel `V-HOOK-02` already uses for
risky-but-allowed calls) recording that blackhole stood down, which sibling plugin it stood down
for, and the resolved detection inputs — then exits 0.

Rationale for the delta, stated as the two critic findings it answers:
- Blind critic A, CRITICAL #1: A's defer is structurally indistinguishable from "no pattern
  matched" in any operator-facing log, so nobody can audit whether or when blackhole stood
  down. A′ makes the defer a first-class, greppable event. This finding is CLOSED by A′, not
  mitigated.
- Blind critic A, CRITICAL #2: detection is registration-based, not health-based, so a stale
  plugin-cache entry (the failure class ADR-030 / issue #800 documented empirically — three
  merged hook fixes absent from the installed copy while it reported an identical version
  string) reads as "mercure present" and blackhole stands down while mercure validates nothing.
  A′ does NOT fix this — no hook can observe a sibling hook's per-call outcome (hard platform
  constraint, confirmed in
  `documentation/investigations/research-cross-plugin-hook-denial-visibility.md`). What A′ does
  is convert it from an INVISIBLE protection gap into a VISIBLE one: the event trail shows every
  call blackhole declined to validate, so a stale-registration standdown is detectable after the
  fact instead of silent. Score this as partial, not resolved.

Cost delta over A: one extra call into the existing hook-event writer per deferred call, on a
path that already reads `installed_plugins.json`. No new dependency, no new file format, no
bilateral coordination with mercure.

**Primary's provisional trade-off matrix** (1-5 scale, `design-rubric.md` anchors — drafted
before the (attempted) blind critics, left unrevised after §3's tooling-forced substitution):

| Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | Weighted total |
|---|---|---|---|---|---|---|
| A | 4 | 5 | 4 | 5 | 5 | **4.50** |
| B | 2 | 2 | 2 | 3 | 2 | 2.15 |
| C | 1 | 2 | 5 | 5 | 3 | 2.85 |

Primary's provisional Chosen: **Option A**. Margin over runner-up (C, 2.85): (4.50 − 2.85) /
4.50 = **36.7%** — clears the 30% dominance threshold on the primary's own scoring alone.

**Why B scores low, concretely (not just "harder")**: B does not actually solve the issue's own
failure scenario (a pattern relaxed in one fork's list while the other's stricter copy still
denies it) — it only prevents the *pattern text* from drifting, while the two validators'
underlying *logic* (441 differing code lines on the file gate — blackhole's worktree containment
vs. mercure's ask→review flow) stays genuinely different and would keep producing divergent
decisions on inputs the pattern lists agree on but the surrounding code branches on differently.
Mechanically, B also requires either (i) a new published shared package both independently-
versioned, independently-released plugins install from — infrastructure neither repo has today
and which this issue's Effort-3 sizing does not budget for — or (ii) blackhole's hook reading
mercure's *installed* pattern file directly by path (resolvable via the same
`installed_plugins.json` enumeration Option A already needs), which couples blackhole's runtime
behavior to mercure's internal file layout, a contract mercure has never published and could
relocate without notice. Either shape is **bilateral** (needs a matching change inside mercure's
own repo, which this issue cannot make) where Option A is **unilateral** (entirely containable in
this repo's own `templates/hooks/pretooluse/`).

## 3. Adversarial Evaluation

> **Process note (transparency, not a shortcut)**: `planner.md` § Design Track subsection 3 calls
> for spawning 2 additional parallel `planner` invocations as blind critics, scored against a
> fixed rubric via `scripts/design-aggregate.ts`. The `Agent`/`Task` tool is not present in this
> session's toolset — confirmed via `ToolSearch` (`select:Agent,Task` and a second broad query for
> `Dispatch`/`Delegate`/`Subagent`/`Workflow`-shaped names both returned no match) — so that
> multiplicity step could not run, the same limitation the `#485` and `#496` design notes recorded
> for this same worker role. **This case is not identical to those two**: `.blackhole/config.json`
> here *does* carry an `autonomy` block with `mode: "full"`, and `autonomy.design_autonomy` is
> absent from it — per `config-template.md`'s documented default, an unset sub-field resolves to
> `design_autonomy: true` (the same resolution `#808`'s design note verified for this identical
> repo state). So, unlike `#485`/`#496` where the config gate alone already forced `blocked`
> regardless of tooling, **here the tooling gap is the sole reason `status: "blocked"` is returned
> below** — the config path to an autonomous `ready` is open, but `scripts/design-aggregate.ts`
> requires exactly 2 independent `CriticScore` entries (`isCriticScore` in
> `scripts/design-aggregate.ts` rejects anything else), and this planner has no way to produce two
> that are genuinely independent of its own reasoning. Fabricating two critic-shaped JSON blocks
> from within this same single-pass session and feeding them to the aggregator would be exactly
> the self-certification `V-UNFALSIFIABLE-01` and ADR-010 D4's "the planner never self-certifies"
> exist to rule out — the party producing the input would be the same party the control checks.
> What follows instead is single-pass self-adversarial critique: per-option failure mode and
> misfire cost, not an aggregated multi-scorer verdict.

Per-option failure mode and misfire cost, consolidated from § 2 above:

| Option | Failure mode | Cost when it misfires |
|---|---|---|
| A | The three-condition guard mis-detects: (i) `installed_plugins.json` names a plugin literally `"mercure"` that is *not* actually the co-developed mercure plugin (name collision), or (ii) the guard defers when it should not have | (i) is a false-positive stand-down — a legitimate blackhole-owned call gets zero blackhole validation for that session. Bounded by the fail-closed defaults (any read ambiguity → do **not** defer) and by the second condition (`.blackhole/config.json` presence) already narrowing the window to non-campaign sessions only — this repo's own campaign sessions are entirely unaffected, verified: `.blackhole/config.json` exists here, so `shouldDeferToMercure` always returns `false` on this repo regardless of mercure's install state |
| B | The two validators' surrounding logic (worktree containment vs. ask→review) keeps diverging even after patterns converge, on inputs the merged pattern list doesn't discriminate between | The issue's own cited failure scenario (a relaxed pattern in one fork still denied by the other) is only *partially* closed — recurs the moment either fork's non-pattern logic (not just its pattern list) diverges again, which the issue's own evidence table shows is the larger share of the drift (441 code lines vs. 166 pattern lines on the file gate) |
| C | Drift continues indefinitely; the next `#839`-style incident (a pattern relaxed in one fork, still denying in the other) recurs with no mechanism to prevent it, only a paper record admitting it will | Compounding, unbounded — status quo is exactly the state the issue was filed against |

**Convergent conclusion (single-pass, not independently corroborated)**: Option A is the only
candidate that (1) is unilaterally implementable inside this repo, matching the issue's own
Effort-3 sizing, (2) directly closes the specific failure scenario the issue names for the
majority case (interactive, non-campaign, both plugins installed) rather than only narrowing it,
and (3) fails closed by construction — every detection ambiguity resolves toward "stay active,"
never toward "silently go dark." This is the primary's own single-pass judgment, presented for the
human reviewer to weigh on its merits, not as a multi-scorer aggregate.

## 4. Component Decomposition

N/A — single-concern change. Option A adds one new guard module to the existing
`templates/hooks/pretooluse/utils/*-guard.js` family (`worktree-removal-guard.js`,
`git-main-clone-guard.js`, `bash-write-target-guard.js` already establish this exact shape: a
small, independently-testable predicate consumed by both validator entry points) and two
one-line call-site insertions in the validators that already exist — no new boundary within the
system, the same conclusion `#808`'s design note reached for an analogous single-guard addition.

## 5. Design Principles Validation

Scored against the primary's Chosen (Option A) — single-pass, not independently corroborated (§3).

| Axis | Score | Justification |
|---|---|---|
| SRP | `✓` Validated | `sibling-plugin-guard.js` does exactly one thing (compute "should this call defer to mercure"), matching the single-predicate shape every sibling guard module in `utils/` already uses. |
| DRY | `✓` Validated | Reuses `mainCloneRoot` and `allowSilently` from `hook-event-log.js` verbatim (no re-derivation); reuses `readScratchpadDir`'s exact fail-closed-on-any-read-error shape for the new `.blackhole/config.json` presence check, rather than inventing a new error-handling convention. |
| KISS | `✓` Validated | Three conditions, one new file, two one-line call sites, zero new config keys, zero changes to `hooks.json`'s wiring. No factory/strategy/provider indirection. |
| YAGNI | `✓` Validated | Does not attempt Option B's shared-pattern-file convergence (a genuinely bilateral, cross-repo concern this issue's Effort-3 sizing does not budget for) and does not attempt to enumerate every `installed_plugins.json` scope row `hook-sources.ts` tracks (project-scope overrides) — scoped to the single condition the issue actually asks for, with the narrower scope named as a Blind spot (Assumption 4) rather than silently absorbed. |
| Pattern check (established guard-module precedent) | `✓` Validated | Same file location, same `require('./hook-event-log')` import shape, same "one small predicate, called first, before pattern loading" placement as `git-main-clone-guard.js`'s own dynamic checks. |

## 6. Refactoring Impact Analysis

Grepped every existing consumer of the exports and files this design touches or depends on:

| Consumer | Classification | Note |
|---|---|---|
| `templates/hooks/pretooluse/utils/git-main-clone-guard.js:45` (`require('./hook-event-log')` → `mainCloneRoot`) | TRANSPARENT | The only other current consumer of `mainCloneRoot`; Option A adds a second, using the identical import shape — the exported function itself is unmodified. |
| `templates/hooks/pretooluse/validate-bash-command.js`, `validate-file-changes.js` (both `allowSilently()` call sites, currently the sole "no pattern matched" fallthrough) | TRANSPARENT | Option A calls the same existing `allowSilently()` from a new, earlier call site; the function's own behavior (`process.exit(0)`, no event) is unmodified. |
| `scripts/lib/build/trees.ts:29-33` (`copyHooksDir`, recursive `fs.cpSync` of the whole `templates/hooks/pretooluse/` tree into every build target's `hooks/` subtree) | TRANSPARENT | A new file under `utils/` is picked up automatically by every existing build target with zero changes to `targets.ts`/`trees.ts` — verified by reading `copyHooksDir`'s implementation directly. |
| `scripts/hooks-validate-bash.test.ts`, `scripts/hooks-validate-file.test.ts` (the only test suites that exercise these two validators — no per-util-module test files exist for any sibling guard, confirmed by `find`) | TRANSPARENT, requires an addition | New test cases would be added to both existing suites (matching the established convention: `worktree-removal-guard.js`/`git-main-clone-guard.js`/`bash-write-target-guard.js` have no dedicated unit-test files of their own either — coverage is end-to-end through the real validator script via `runPreToolUseHook`). `scripts/lib/test-fixtures.ts`'s `runPreToolUseHook` would need one more optional env-override parameter (e.g. `BLACKHOLE_CLAUDE_HOME`, mirroring its existing `BLACKHOLE_HOOK_EVENT_DIR`/`BLACKHOLE_SCRATCHPAD_DIR` convention) so a test can point the new guard's `installed_plugins.json` read at a fixture file instead of the real machine's `~/.claude/plugins/`. |
| `templates/hooks/pretooluse/README.md` (`V-PLUGIN-01`'s own stated scope: "every PR that touches a file under `templates/hooks/**` must also bump `package.json`'s `version` field in the same diff") | TRANSPARENT, requires compliance | This design's implementation is itself a `templates/hooks/**`-touching diff and would trip this existing BLOCK-severity reviewer gate unless `package.json`'s version is bumped in the same PR — an existing obligation, not a new one, named here so implementation does not miss it. |
| Zero hits: no other file in `src/`, `documentation/`, or `scripts/` references `sibling-plugin-guard.js`, `shouldDeferToMercure`, or a "mercure co-install" detection mechanism today | — | Confirmed by grep — this is new machinery, not a patch to an existing one. |

Zero `BREAKING` consumers.

## 7. Assumption Audit

| # | Assumption | Status | Note |
|---|---|---|---|
| 1 | mercure's installed-plugin manifest name is literally `"mercure"` (matched as the `@`-split plugin-name segment of any `installed_plugins.json` key) | `~` Contestable | Verified empirically on this workstation (`"mercure@mercure"` present in `~/.claude/plugins/installed_plugins.json`) and consistent with the CLAUDE.md-documented Cursor plugin id `mercure/mercure` — but not a portable, specification-backed guarantee across every user's install (a self-hosted fork under a different plugin name would not match). Accepted as reasonable for a pairwise blackhole/mercure coordination fix, not a generic n-plugin negotiation protocol. |
| 2 | No git context at all (`mainCloneRoot(cwd)` resolves `null`) should resolve to "stay active," not "defer" — a narrower reading than the issue's literal "no `.blackhole/config.json` is present" (which a no-git context technically also satisfies) | `~` Contestable | This design's own engineering choice, not stated by the issue text. Chosen because deferring turns off *all* of blackhole's protections for that call with no positive confirmation that this is even a legitimate interactive session, matching the codebase's dominant fail-closed tenor elsewhere in `hook-event-log.js` (e.g. `readScratchpadDir`'s comment: "failing OPEN here... would silently re-widen the allow-list"). |
| 3 | `installed_plugins.json` unreadable/malformed/absent should fail closed toward "not detected" (stay active), never toward "detected" (defer) | `✓` Validated | Directly mirrors `readScratchpadDir`'s existing, already-shipped fail-closed shape (`catch { return null; }`, callers narrow to the safer default) — same convention, new call site, not a new judgment call. |
| 4 | Scoping detection to the user-scope-shaped read of `installed_plugins.json` (any matching key, regardless of scope) without separately enumerating project-scope `enabledPlugins` overrides (the distinction `scripts/lib/hook-sources.ts`/ADR-044 Assumption A-1 found real and left unresolved even at the orchestrator-side signal) is sufficient for this fix's scope | `◐` Blind spot | ADR-044's own Assumption A-1 found this precedence question live on real data (project-scope rows for other plugins existed alongside a user-scope row) but never adjudicated it, choosing instead to report every candidate row rather than pick one. This design's simpler read (`Object.keys(plugins).some(...)`, ignoring scope) treats any matching key as sufficient regardless of scope — correct for "is mercure registered at all" (this design's actual question), but would not correctly answer "is mercure registered *for this specific project*" if that distinction ever mattered here. Named explicitly rather than silently absorbed, per YAGNI (§5) — generalizing to full scope-aware enumeration is deferred until a concrete case needs it. |
| 5 | This fix is intentionally directional — only blackhole's own hook stands down; mercure shipping the mirror-image change (deferring to blackhole when `.blackhole/config.json` *is* present) is a separate, already-filed counterpart issue outside this repo | `✓` Validated | Stated verbatim in the issue body ("mercure does the inverse... counterpart issue is filed on Gitea"). Until mercure ships its half, a campaign session (`.blackhole/config.json` present) still runs both hooks unchanged — an accepted, explicitly-scoped transitional state, not a defect in this design. |

## 8. Gate

`.blackhole/config.json` carries an `autonomy` block (`mode: "full"`) without an explicit
`autonomy.design_autonomy` key; per `config-template.md`'s documented default, an unset
sub-field resolves to `design_autonomy: true` — the same resolution independently verified for
this identical repo state by `#808`'s design note. The config-gated path to an autonomous
`ready` verdict is therefore open in principle. It is not reachable in practice this turn:
`scripts/design-aggregate.ts` requires exactly 2 independent `CriticScore` JSON entries as input
(`isCriticScore`/the `critics.length !== 2` check both reject anything else), and this planner
worker has no `Agent`/`Task` tool available to produce two genuinely independent blind-critic
invocations (§3). Per `planner.md` §4.8, "the planner MUST NOT substitute its own judgment" for
the script's verdict, and skipping the invocation while claiming `ready` is itself a
`V-AUTO-01` BLOCK finding — so this design note returns `status: "blocked"` honestly, the same
outcome `design-aggregate.ts` would be required to gate on had it run, rather than either
fabricating critic input to force a `ready` or silently degrading to an unconditional block that
misattributes the cause to config. **Recommended next step for the orchestrator**: either
re-dispatch this planner spawn from a session configuration that has genuine subagent-spawn
capability so the multiplicity step (§3) can run for real and `design-aggregate.ts` can compute
an honest verdict, or route this design note to a human/owner approval gate given the strength of
the primary's single-pass analysis (§2-§3: Option A dominates by 36.7% margin on the primary's own
scoring, and the two blocked-precedent design notes this session cites, `#485`/`#496`, both used
identical wording for the identical tooling gap — this is not a novel or surprising failure mode
for this worker role).

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: whether blackhole's own two PreToolUse validators
(`validate-bash-command.js`, `validate-file-changes.js`) should gain a small ownership-detection
guard that makes them exit silently (cede to mercure's own hook) when a sibling mercure plugin is
installed and the current repo is *not* running a blackhole campaign (`.blackhole/config.json`
absent) — Option A — versus attempting to converge the two forks' pattern files into one shared
source — Option B — versus recording the drift as an accepted risk with no code change — Option C.

**Why this gate fired**: `needs_design` resolved `TRUE` at confidence 75, below the router's
design threshold — a threshold-triggered cautious default, not a computed judgment that this
issue is unusually hard (ruling R-003). Having done the analysis, the substantive question turned
out to be genuinely worth a design pass: the issue's own two named options trade off differently
on unilateral-vs-bilateral feasibility (§2) in a way the issue text itself only gestures at
("cheapest first") without fully spelling out why B is materially harder, not merely
less-preferred.

**Evidence**: issue #870 body (verbatim in §1); `templates/hooks/pretooluse/validate-bash-command.js`
and `validate-file-changes.js` (both validators' existing structure — read input, load patterns,
run checks, `allowSilently()` fallthrough); `templates/hooks/pretooluse/utils/hook-event-log.js:86`
(`mainCloneRoot`), `:191-208` (`readScratchpadDir`'s fail-closed shape), `:506`
(`allowSilently`); `templates/hooks/pretooluse/utils/git-main-clone-guard.js:45` (the one existing
consumer of `mainCloneRoot`, confirming Option A's import shape has precedent);
`scripts/lib/hook-sources.ts` and `documentation/decisions/ADR-044-hook-source-enumeration-and-provable-ordering.md`
(the `installed_plugins.json` enumeration precedent, and its own unresolved Assumption A-1 on
scope precedence, carried into this design's Assumption 4);
`documentation/investigations/research-cross-plugin-hook-denial-visibility.md` (confirms hooks run
in parallel with no cross-hook visibility — the reason Option A must be a *local*,
unilaterally-decidable guard rather than anything requiring runtime coordination with mercure's
hook); `scripts/lib/build/trees.ts:29-33` (`copyHooksDir`, confirming zero build-target wiring
changes needed); `templates/hooks/pretooluse/README.md` (the existing `V-PLUGIN-01` version-bump
obligation this diff would trip).

**Per-option consequence, including the strongest case for what is not recommended**:

- **Option A (ownership early-exit)** — the primary's single-pass recommendation, dominant by
  36.7% margin on its own scoring (§2), not independently corroborated (§3). Strongest case for
  it: unilaterally implementable inside this repo alone, matching the issue's own Effort-3 sizing,
  reuses three already-shipped primitives (`mainCloneRoot`, `allowSilently`,
  `readScratchpadDir`'s fail-closed shape) rather than inventing new ones, and fails closed by
  construction (every detection ambiguity resolves toward "stay active"). Strongest case against:
  it is directional and incomplete on its own — until mercure ships its counterpart, a campaign
  session (the case blackhole itself runs in) still executes both hooks unchanged, and the fix's
  correctness rests on an unenforced assumption (Assumption 1) that mercure's plugin manifest name
  stays `"mercure"`.
- **Option B (converge pattern files)** — recommended by no analysis pass in this note. Strongest
  case for it: if achievable, it would be the more complete fix, closing drift for *any* future
  co-installed pair, not just this specific ownership question, and would not depend on either
  plugin correctly detecting the other. Strongest case against: genuinely bilateral (needs a
  matching change inside mercure's own, independently-versioned repo, which this issue cannot
  make), addresses only the pattern-list share of the drift (166 of the 607 total differing lines
  on the file gate) while leaving the larger code-logic share (441 lines: worktree containment vs.
  ask→review) fully divergent, and has no existing shared-package infrastructure to build on —
  all of which sit well outside the issue's own Effort-3 sizing.
- **Option C (record-only)** — recommended by no analysis pass. Strongest case for it: zero
  implementation risk, trivially reversible (nothing to reverse). Strongest case against: it is
  the status-quo-with-a-name — the issue's own cited failure scenario (a relaxed pattern in one
  fork, still denied by the other) recurs with unchanged probability, which is precisely the
  outcome the issue was filed to prevent.

## Blast Radius (every surface that must move together, if approved as-is)

- `templates/hooks/pretooluse/utils/sibling-plugin-guard.js` — new file, Option A only.
- `templates/hooks/pretooluse/validate-bash-command.js`,
  `templates/hooks/pretooluse/validate-file-changes.js` — one new `require` + one new early-exit
  call each, inserted immediately after `cwd` resolution and before pattern loading, Option A
  only.
- `package.json` — `version` field bump in the same diff, per the pre-existing `V-PLUGIN-01` gate
  (`templates/hooks/pretooluse/README.md` § Enforcement) — mandatory for any
  `templates/hooks/**`-touching diff, Option A (and, were it chosen, Option B) alike.
- `scripts/lib/test-fixtures.ts` — `runPreToolUseHook` gains one more optional env-override
  parameter for the new guard's `installed_plugins.json` read path, Option A only.
- `scripts/hooks-validate-bash.test.ts`, `scripts/hooks-validate-file.test.ts` — new test cases
  exercising the defer/stay-active branches through the real validator scripts, Option A only.
- plus all generated dist trees per `scripts/lib/build/targets.ts` for the `templates/hooks/**`
  changes above (verified transparent via `copyHooksDir`, § 6 — no `targets.ts` edit itself
  needed).
- Option B only (not chosen by this note): a new shared pattern-file package or an
  installed-path read into mercure's own plugin cache directory, plus a matching change inside
  mercure's separately-owned repository — outside this repo's Touch-Paths entirely.
- Not touched by any option: `templates/hooks/pretooluse/hooks.json` (no matcher/wiring change —
  the guard lives inside the already-invoked validator scripts); `bash-patterns.json`,
  `file-patterns.json` (Option A does not touch pattern content at all).

---

## 9. Gate — round 2 verdict (turn 19)

`scripts/design-aggregate.ts --input-file <v2>` over one primary (planner) and two blind critics
(x-architect, mutually blind, blind to the primary), four options:

```
status: blocked   winner: null   reasons: [dominance, disagreement]
  primary  -> APRIME  margin  8.99%
  critic_a -> A       margin 22.47%
  critic_b -> C       margin  8.67%
weighted:  A 4.05/4.45/3.42 | APRIME 4.45/3.45/2.90 | C 3.30/3.45/3.75 | B 2.00/2.10/3.08
```

**Disposition: proceed with Option A-prime under the turn-19 owner ruling.** This is not an
autonomous override of a blocked verdict — the owner was shown the round-1 blocked verdict and
both CRITICAL findings, and ruled A-prime specifically. Round 2 was run to test that ruling, not
to re-open it. Recorded here because the verdict is still `blocked` and that must not be silent.

What round 2 changed:

1.  **B is eliminated.** Unanimously last on mean weighted score (2.39), with CRITICAL
    discriminating findings from two independent scorers: "converge into one shared file both
    forks load" is not unilaterally deliverable from this repo — blackhole and mercure are
    independently versioned, independently installed plugins with no shared-package or submodule
    mechanism between them, and the counterpart change is explicitly out of scope on another
    forge. Do not revive B without first standing up that distribution mechanism.
2.  **A-prime is feasible — verified, not assumed.** `recordEvent` / `warnAndRecord`
    (`templates/hooks/pretooluse/utils/hook-event-log.js`) are already exported and already
    invoked from each validator's own `main()`. The guard's insertion point (after cwd
    resolution, before `loadBashPatterns()` / `loadFilePatterns()`) already has `hook`, `tool`
    and `cwd` in scope. No new I/O primitive, no new file format.
3.  **A-prime's audit gain is narrower than the ruling assumed — binding correction.**
    Orchestrator Triage (`orchestrator-runtime.md` § Triage step 1b), the only existing consumer
    of `.blackhole/hook-events/`, runs only while a campaign is active, which requires
    `.blackhole/config.json` to be **present**. The defer condition requires that same file to be
    **absent**. The two are mutually exclusive by construction, so Triage can never ingest a
    defer event. The implementation and its docs MUST describe this record as *human-greppable*,
    never as "auditable via V-HOOK-02" or as monitored by any existing process. Claiming Triage
    coverage here would be a false control — exactly the `V-UNFALSIFIABLE-01` shape.
4.  **Stale-registration exposure is unresolved and shared by A and A-prime** (domain-inherent,
    not a discriminator). Detection is registration-based, not health-based, so the ADR-030 /
    issue #800 stale-plugin-cache class still reads as "mercure present". A-prime converts this
    from an invisible gap to a visible one; it does not close it. File as a follow-up rather than
    pretending the design resolves it.

Two implementation decisions this gate pins, so the implementer does not pick by reflex:

*   **Use the exported `recordEvent()` followed by the existing silent exit — NOT
    `warnAndRecord()`.** `warnAndRecord` emits a visible `systemMessage` and applies
    `tier: 'warn'` / `V-HOOK-02` semantics. On this path that would fire on *every* Bash, Write
    and Edit call in a co-install session, which is transcript spam, and it would file a
    ceded-to-sibling event under a code scoped to "risky-but-allowed" calls.
*   **Do not fold plugin-defer under `V-HOOK-02`.** It is a different class of event. Either give
    it its own `pattern_id` carve-out or state explicitly in `blackhole-vcodes.md` that the row
    does not cover it.

Follow-ups to file rather than absorb into this issue: (a) health-based (not registration-based)
sibling detection, closing finding 4; (b) rotation/cleanup for `.blackhole/hook-events/` in the
non-campaign context, where nothing prunes it and one JSON file accumulates per deferred call.
