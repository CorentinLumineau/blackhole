---
issue: 970
plan_base_commit: 104fd5f6b9a7994ccc280208900d3db1119634ae
track: design
rulings_checked_at: 5
ruling_conflicts: []
design_verdict: critics-pending
decision_type: architecture-choice
---

# Design Note - Issue #970

## 1. Requirements Framing

**Issue body (verbatim source)**: follow-up from issue #870 (Option A-prime, merged as PR #971
earlier this session). The sibling-plugin-defer mechanism writes one `recordEvent`-produced file
per deferred call under `<main-clone>/.blackhole/hook-events/`, including in an interactive,
non-campaign session (no `.blackhole/config.json`) — exactly the session shape where nothing ever
reads or archives that directory, since Triage only runs inside a campaign session. In a
long-lived interactive repo with mercure co-installed, the directory can accumulate an unbounded
number of defer-event files with no rotation. Fix direction (issue text): "Add a size- or
age-based rotation/cleanup step for `.blackhole/hook-events/` that runs independently of a
campaign session (or ships as a small periodic maintenance script / first-write housekeeping
check)."

**Routing context**: `needs_design: TRUE` at confidence 85 — above the router's design
threshold, a considered judgment (not a threshold-triggered cautious default): the issue body
explicitly asks for "its own design pass on how much verification is proportionate" regarding
size-based vs. age-based rotation and trigger timing. `needs_clarification: TRUE` at confidence
65 (below the 70 clarify threshold) was resolved into this design pass rather than a live
`AskQuestion` gate, per the standing ADR-004 flow (Clarify → RE-ROUTE → Design) `phase-plan.md`'s
Route-derived-spawn-precedence note already documents — this design note is the resolution
mechanism, not a bypass of it. `plan_mode: "standard"`, `task_type: "feature"`,
`security_review_required: TRUE` at confidence 75: "file I/O operations on cleanup carry risk of
over-deletion or leaving sensitive data" — both risks are addressed structurally below (§2 Risk
column, §7 Assumption Audit) and will resurface as a `## Threat Model` section in the Standard-
track implementation plan this design note feeds, per `blackhole-vcodes.md`'s `V-THREAT-01`
binding.

**Binding inherited constraint** (from the orchestrator's spawn prompt, restated so it is not
lost in this artifact alone): the sibling-plugin-defer event written by `recordEvent` is
human-greppable only. Orchestrator Triage is its sole existing consumer and runs only when
`.blackhole/config.json` is present, while the non-campaign context this issue targets requires
that same file to be **absent** — mutually exclusive by construction. No design decision below
may weaken or contradict this: the rotation mechanism must never touch a directory a live
campaign might still be consuming, and must never claim Triage/V-HOOK-0N coverage for what it
does.

**Scope**: the issue's own title says "in the non-campaign context," and its body frames the
problem specifically around the high-volume defer-tier event (fires on nearly every gated
Bash/Write/Edit call in a co-install session). §6 below shows all four `recordEvent` call sites —
`block`, `warn`, and two `defer`-tier sites — funnel through one write path, and a solo blackhole
install with no campaign ever started already accumulates unread `block`/`warn` events the same
way (Triage requires `.blackhole/config.json` present regardless of tier). This design therefore
scopes the rotation mechanism to the whole `.blackhole/hook-events/` directory, gated on campaign
absence, not to the `defer` tier alone — narrower scoping would leave the pre-existing
`block`/`warn` accumulation problem (not new to this issue, but real) unaddressed by the same fix
that is already touching this exact code path.

## 2. Options + Trade-off Matrix

**Decision type**: `architecture-choice` (`design-rubric.md`) — the three options below are
structurally distinct choices of *where the check lives* and *what triggers it*, not
alternative implementations of one agreed mechanism. Fixed columns/weights for this type: Risk
(30), Maintainability (25), Complexity (20), Reversibility (15), Consistency-with-existing-
pattern (10). Scores are 1-5 per `design-rubric.md`'s anchors (5 = best plausible outcome for
that column); this is the **primary's own provisional scoring only** — see §3.

An external, user-run maintenance script (mirroring #870's eliminated Option B shape: correct in
principle, but not self-triggering) was considered and dropped before reaching the matrix: the
issue's own problem statement is that *nothing invokes anything* in the non-campaign context —
shipping a script nobody calls does not close that gap, it relocates it. Not scored as a fourth
option for the same reason #870 round 2 didn't revive Option B: it fails the "unilaterally
self-contained" bar the other three clear.

| Option | Trigger | Policy | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | Weighted |
|---|---|---|---|---|---|---|---|---|
| 1 — Per-write cap | Every `recordEvent` call, unconditionally | Count-cap eviction (delete oldest beyond N files) | 3 | 4 | 5 | 5 | 3 | **3.95** |
| 2 — Daily sweep, age-only | Sentinel-gated (once/24h) | Delete files older than N days | 3 | 4 | 5 | 5 | 3 | **3.95** |
| 3 — Daily sweep, hybrid | Sentinel-gated (once/24h) | Delete files older than N days, **then** hard-cap evict any remaining excess | 4 | 4 | 4 | 5 | 4 | **4.15** |

**Primary's provisional Chosen: Option 3.** Margin over the tied runner-ups is 4.8% —
**narrow, not dominant**, reported honestly rather than rounded up; this is exactly the kind of
score `design-aggregate.ts`'s dominance check exists to catch, and §8 below does not claim a
`ready` verdict on this basis.

**Why Option 1 and 2 tie at 3.95 for different reasons, not the same reason**: Option 1's Risk
penalty is a hot-path cost concern — it runs a `readdir`+sort on literally every `recordEvent`
call (i.e., every gated tool call in a busy co-install session), which this workstation's own
resource-frugal doctrine would flag as unnecessary work paid on every call rather than amortized.
Option 2's Risk penalty is a coverage-gap concern — it bounds long-tail accumulation but not a
single high-volume day (the defer tier can fire on nearly every tool call; a burst day is not
capped until the next scheduled sweep). Option 3 amortizes cost like Option 2 (sentinel-gated,
not per-call) while still bounding worst-case single-day growth like Option 1 would (the hard cap
runs as the second half of the same daily sweep) — it inherits the cheap trigger of one and the
bounded worst case of the other, which is why it scores strictly better on Risk without paying
Option 1's per-call cost or accepting Option 2's burst gap.

**Consistency-with-existing-pattern**, all three options: none matches ADR-042's own "archive,
never delete" convention for `.blackhole/hook-events/` — that convention exists because Triage
needs a durable record of what it consumed. The non-campaign context this issue targets has zero
consumers by construction (§1's binding constraint), so preserving files would only relocate the
unbounded-growth problem to a differently-named directory, not solve it; all three options
therefore deliberately diverge from ADR-042 on this specific point (named explicitly here, not
silently). Option 3 scores one point higher than 1/2 on this column because its sentinel-gated,
amortized-check shape better matches this same file's own "best-effort, minimal incremental cost
per call" doctrine (`hook-event-log.js`'s module docstring: recording is best-effort, the
decision never is) — an unconditional per-call scan (Option 1) or an unconditional per-call
sentinel-mtime read with no combined safety cap (Option 2, still cheaper but structurally
thinner) fit that doctrine less well than a single amortized check that closes both gaps at once.

## 3. Adversarial Evaluation

**Pending — not run by this planner invocation.** Per this spawn's explicit instruction and
`planner.md` §4.8's binding rule, the primary planner must not score blind critics itself or
fabricate critic input to compute a `design-aggregate.ts` verdict — self-certifying that gate is
exactly the `V-UNFALSIFIABLE-01` shape (the party producing a control's input must not be the
party the control checks). The orchestrator will spawn 2 independent `planner` invocations in
critique-only mode, blind to this note's "Primary's provisional Chosen" line above, scoring all
three options against the same `architecture-choice` rubric (§2's columns/weights) and returning
`worker-schemas.md` § Design Track Critic JSON. This note's §2 matrix is the primary's own
scoring only, clearly labelled as such, and is not yet cross-validated.

## 4. Component Decomposition

Multi-component: this is not a single-file change. Three moving pieces, one new, one modified,
one refactored-in-place.

```mermaid
flowchart TD
    V["validate-bash-command.js /\nvalidate-file-changes.js"] -->|"denyAndRecord / warnAndRecord /\ndirect defer-tier call"| RE["recordEvent()\n(hook-event-log.js)"]
    RE --> W["fs.writeFileSync\n(new event file)"]
    W --> GATE{"Rotation gate:\nno BLACKHOLE_HOOK_EVENT_DIR override AND\ndestRoot resolved (real main clone) AND\nhasNoCampaignConfig(destRoot)?"}
    GATE -- "no (override / anomalous / campaign active)" --> SKIP["skip — no rotation"]
    GATE -- yes --> ROT["rotateHookEvents(dir)\n(new: hook-event-rotation.js)"]
    ROT --> SENT{"sentinel stale\n(>24h since last sweep)?"}
    SENT -- no --> SKIP
    SENT -- yes --> AGE["delete files older than\nretention window"]
    AGE --> CAP{"remaining count\nstill over hard cap?"}
    CAP -- yes --> EVICT["delete oldest-first\ndown to watermark"]
    CAP -- no --> TOUCH["touch sentinel"]
    EVICT --> TOUCH

    SPG["sibling-plugin-guard.js\nshouldDeferToMercure()"] -.->|"reuses (extracted, TRANSPARENT)"| HNC["hasNoCampaignConfig(mainClone)\n(hook-event-log.js, extracted helper)"]
    GATE -.->|"reuses (same helper)"| HNC
```

- **New**: `templates/hooks/pretooluse/utils/hook-event-rotation.js` — one small,
  independently-callable function, `rotateHookEvents(dir)`, matching the established "one guard
  module per file under `utils/`, no class, no state" convention (`sibling-plugin-guard.js`,
  `git-main-clone-guard.js`, `worktree-removal-guard.js`, `bash-write-target-guard.js` — the same
  convention #870's plan already cites; not re-derived here, `V-INT-02`).
- **Modified**: `hook-event-log.js`'s `recordEvent` — one guarded call to `rotateHookEvents(dir)`
  inserted immediately after the existing `fs.writeFileSync`, inside its own `try/catch` so a
  rotation bug can never propagate into the crash-recovery path the module's own docstring
  already documents as load-bearing (§6, §7).
- **Refactored in place**: the gating logic itself needs the same "is this a real main clone with
  `.blackhole/config.json` absent" check `sibling-plugin-guard.js` already computes inline (its
  final `try { fs.statSync(...) }` block) — extracting that into a shared
  `hasNoCampaignConfig(mainClone)` helper and having both call sites use it avoids a second,
  drifting copy of the same fail-closed stat pattern (`V-DRY-01`).

## 5. Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Rotation policy lives in its own module (`hook-event-rotation.js`); `recordEvent` gains one guarded call, not inline sweep logic — the write funnel and the retention policy stay separately reasoned-about. |
| DRY | ✓ | The campaign-absence check (`.blackhole/config.json` stat, fail-closed on any non-ENOENT error) is extracted once (`hasNoCampaignConfig`) and reused by both `sibling-plugin-guard.js` (existing) and the new rotation gate, instead of a second inline copy of the same try/catch. |
| KISS | ~ | Option 3's hybrid policy (age + hard cap) is one axis more than the simplest alternative (Option 1 or 2 alone); justified in §2 by closing a real bounded-worst-case gap neither single-axis option closes on its own, not added speculatively. |
| YAGNI | ✓ | Thresholds are hard-coded defaults with `BLACKHOLE_<PURPOSE>` env-var overrides (matching the established naming convention), not a new `.blackhole/config.json`-driven config surface — that file is definitionally absent on the only branch this mechanism runs on, so a config-driven surface would be unreachable by construction. |
| Pattern check | ✓ | New module matches the repo's own "one small independently-callable guard per file under `utils/`" convention; no new architectural shape introduced. |

## 6. Refactoring Impact Analysis

`recordEvent(` call sites (`grep -n "recordEvent("`, confirmed live):

| Consumer | Classification | Note |
|---|---|---|
| `hook-event-log.js:521` — `denyAndRecord` (`tier: 'block'`) | TRANSPARENT | No signature change; the new rotation call is internal to `recordEvent`, wrapped in its own `try/catch`, best-effort exactly like the existing `fs.mkdirSync`/`fs.writeFileSync` pair three lines above it. |
| `hook-event-log.js:540` — `warnAndRecord` (`tier: 'warn'`) | TRANSPARENT | Same as above. |
| `validate-bash-command.js:50` — direct `recordEvent` call (`tier: 'defer'`, #870) | TRANSPARENT | Same as above — this is the specific call site issue #970 was filed about; it gets the fix automatically by virtue of funneling through the same `recordEvent`, no separate insertion needed at this call site. |
| `validate-file-changes.js:62` — direct `recordEvent` call (`tier: 'defer'`, #870) | TRANSPARENT | Same as above. |
| `sibling-plugin-guard.js`'s inline `.blackhole/config.json` stat check | TRANSPARENT (behavior-preserving extraction) | Becomes a call to the shared `hasNoCampaignConfig` helper; same fail-closed semantics (ENOENT → true/absent, any other error → ambiguous → ...), same return contract, verified by the existing test matrix in `hooks-validate-bash.test.ts`/`hooks-validate-file.test.ts` staying green. |
| `test-fixtures.ts`'s `runPreToolUseHook` `eventDir`/`BLACKHOLE_HOOK_EVENT_DIR` override path (all existing test call sites) | TRANSPARENT | The rotation gate explicitly excludes the override branch (§4 diagram) — an override always means "test/explicit sink," never "resolved main clone," so no existing fixture-driven test observes any behavior change. |
| `orchestrator-runtime.md` § Triage step 1b / § Session resume step 6 (`hook-event-triage.ts`'s `ingestHookEvents`) | TRANSPARENT (by construction, not merely observed) | Both only ever run inside an active campaign, which requires `.blackhole/config.json` present. Rotation only ever deletes when that same file is **absent**. The two conditions are mutually exclusive — not "usually don't overlap," but structurally cannot overlap — so no in-flight `V-HOOK-01`/`V-HOOK-02`/`V-HOOK-03` finding can ever be deleted before Triage ingests it. |
| `claude-native-settings.ts`'s bash-wrapper direct write (`hook-exec-error-$(date +%s%N).json`, the `error`/fail-open tier) | **Not a `recordEvent` consumer — a gap, not a classification** | This writer bypasses `recordEvent` entirely (a bash heredoc writes the file directly, confirmed live at `claude-native-settings.ts:69,85`), so it never triggers the rotation gate on its own. It is still swept by a *later* `recordEvent`-driven rotation pass, since `rotateHookEvents` operates on the whole directory, not only files it wrote — but a session in which the validator process crashes on literally every call, and never once completes a normal `recordEvent` write, would never trigger rotation at all. Named in §7 as a Blind Spot, not fixed here: a validator crashing on every single call is already a severe, directly-debuggable operational failure, not a silent-accumulation risk this design needs to additionally solve. |

## 7. Assumption Audit

| # | Assumption | Status | Note |
|---|---|---|---|
| 1 | The only existing readers of `.blackhole/hook-events/` (Triage step 1b, turn-start step 6) require `.blackhole/config.json` present to run at all, so a rotation pass gated on that file's absence can never race a consumer. | ✓ Validated | Confirmed by a repo-wide grep for `hook-events` (18 files) — every code reader is inside `orchestrator-runtime.md`'s campaign-loop steps; every writer (`hook-event-log.js`, `claude-native-settings.ts`'s wrapper) is accounted for in §6. No reader exists outside the campaign loop. |
| 2 | Event-file count is a valid proxy for event-file size, so a count-based hard cap bounds disk usage without a `fs.statSync` per file. | ✓ Validated | `hook-event-log.js:48`'s `MAX_DETAIL_CHARS = 300` bounds `detail`/`reason` per event; each JSON file is a few hundred bytes to ~2KB including formatting — a 500-file cap bounds the directory to roughly 1MB, not an unbounded byte count. |
| 3 | A sentinel-mtime check (one extra `fs.statSync`) adds negligible overhead relative to the git subprocess call `recordEvent` already pays via `mainCloneRoot`. | ~ Contestable | Plausible by construction (one stat vs. one subprocess spawn), not benchmarked in this design pass — worth a cheap assertion in the Standard-track plan's Execution Strategy rather than taken purely on faith. |
| 4 | Retention-window length (age cap) is a genuine proportionality judgment, not a fact derivable from the code — how long a human operator needs to grep a defer/block/warn event before it ages out, traded against how long a `redact()`-masked (but not zero-risk, per `hook-schemas.md`'s documented `error`-tier redaction gap) fragment sits on disk. | ~ Contestable — the core question this design pass exists to answer | Resolved by this note's own recommendation (Option 3, §2) with illustrative defaults (14-day retention, 500-file/~1MB hard cap, 24h sentinel cadence, no deletion of anything newer than 1 hour regardless of cap/age — a safety margin against a config.json-creation race), pinned as defaults in the Standard-track plan's Task Breakdown, not re-litigated there. |
| 5 | A total, permanent validator-crash loop (every call fails before reaching `recordEvent`) would starve rotation of its own trigger. | ◐ Blind spot | Named explicitly in §6 rather than silently accepted; not fixed by this design because the crash loop itself is a far more severe, directly-observable failure than the disk growth it would incidentally cause. |
| 6 | No consumer-machine-local tooling outside this repo (a user's own cron entry, shell alias, IDE extension) already rotates or reads this directory in a way this mechanism could conflict with. | ◐ Blind spot | Cannot be verified from this repo alone; the design's own deletion is scoped and bounded (§2, §7-4) so a conflict would manifest as "fewer files than expected," never as data corruption or a crash. |

## 8. Gate

status: blocked

**`design-aggregate.ts` was not invoked by this planner spawn.** Per this spawn's explicit
instruction, the orchestrator runs the 2 blind-critic invocations and the real
`design-aggregate.ts` verdict out-of-band — this planner must not self-certify that gate
(`V-UNFALSIFIABLE-01`: the party producing a control's input must not be the party the control
checks). `design_verdict: critics-pending` (frontmatter) records this precisely, distinct from
an actual `blocked` verdict computed from real critic scores.

### What the owner needs to decide (R-003 executive summary)

**What, in substance**: whether `.blackhole/hook-events/` should gain an automatic, self-
triggered rotation/cleanup mechanism for the non-campaign context — where nothing currently ever
reads or prunes it — and if so, which of three structurally distinct trigger+policy shapes:
**Option 1** (per-write count-cap eviction, no sentinel), **Option 2** (daily sentinel-gated
sweep, age-only), or **Option 3** (daily sentinel-gated sweep, age-then-hard-cap hybrid — this
note's provisional recommendation).

**Why this gate fired**: `needs_design` resolved TRUE at confidence 85 (a considered judgment,
not a threshold default) because the issue body explicitly asked for a design pass on
proportionality and trigger timing, not just an implementation. `needs_clarification` at 65
(sub-threshold) was folded into this same design pass per the standing ADR-004 routing flow,
rather than a separate live gate.

**Evidence**: issue #970 body (verbatim in §1); `.blackhole/plans/issue-870-design.md` § 9
("Gate — round 2 verdict (turn 19)"), naming this exact rotation gap as an explicit follow-up,
not absorbed into #870's own scope; `.blackhole/plans/issue-870.md` § Objective's "Out of scope"
list, same citation; `templates/hooks/pretooluse/utils/hook-event-log.js:48` (`MAX_DETAIL_CHARS`),
`:454-507` (`recordEvent`'s full write path, its best-effort try/catch framing, and its
crash-recovery-path load-bearing comment at `:434-441`); `templates/hooks/pretooluse/utils/
sibling-plugin-guard.js:47-63` (the existing `.blackhole/config.json` fail-closed stat pattern
this design extracts and reuses); `src/references/orchestrator-runtime.md:82` (Triage step 1b's
campaign-gated precondition) and its § Session resume & recovery step 6 (same precondition);
`scripts/lib/build/claude-native-settings.ts:69,85` (the bash-wrapper's direct, `recordEvent`-
bypassing write — §6's named gap); `documentation/decisions/ADR-042-hook-event-finding-
cardinality-and-visibility.md` (the "archive, never delete" convention this design deliberately,
explicitly diverges from, §2).

**Per-option consequence, including the strongest case for what is not recommended**:

- **Option 1 (per-write count-cap)** — strongest case for it: the simplest possible mental
  model ("keep the newest N files"), trivially reversible, zero new sentinel-file surface.
  Strongest case against: runs a `readdir`+sort on every single `recordEvent` call — in a busy
  co-install session where the defer tier can fire on nearly every gated tool call, this is
  recurring, un-amortized work on the exact hot path this workstation's own resource-frugal
  doctrine already treats as scarce; it also has no age guarantee (a file could persist far
  longer than any operator would actually want it to, purely because the count never crossed the
  cap).
- **Option 2 (daily sweep, age-only)** — strongest case for it: cheapest possible hot-path cost
  (one sentinel-mtime stat on every call, a full sweep only once/24h), simplest single-axis
  policy, matches common log-rotation intuition ("keep N days"). Strongest case against: does not
  bound a single high-volume day — the defer tier's fire-on-nearly-every-call frequency means a
  busy session could accumulate a meaningfully larger burst before the next scheduled sweep than
  Option 1 or 3 would ever allow to persist.
- **Option 3 (daily sweep, hybrid — recommended)** — strongest case for it: inherits Option 2's
  amortized, low-hot-path-cost trigger while also inheriting Option 1's bounded worst case,
  closing the one gap each single-axis option leaves open, per §2's Risk-column reasoning.
  Strongest case against: one more threshold to reason about and tune (both age and count/size),
  and its margin over the tied Options 1/2 on the primary's own single-pass scoring is narrow
  (4.8%) — not the kind of decisive dominance that would justify skipping adversarial validation
  even if this planner had a path to self-certify one, which it does not (§8 above).

<!-- design_verdict: critics-pending — orchestrator to run 2 blind planner critics against the
     architecture-choice rubric (§2 columns/weights), then scripts/design-aggregate.ts, per
     planner.md §4.8. This note's own matrix (§2) is the primary's provisional input only. -->

---

## Gate — blind-critic verdict and owner ruling (turn 19)

`scripts/design-aggregate.ts` over the primary plus two blind critics (`mercure:x-architect`,
mutually blind, blind to the primary; input at `.blackhole/plans/issue-970-aggregate-input.json`):

```
status: blocked   winner: null   reasons: [dominance, disagreement]
  primary  -> 3  margin  4.82%
  critic_a -> 3  margin 10.81%
  critic_b -> 2  margin 11.84%
weighted:  1 3.95/2.95/2.15 | 2 3.95/3.30/3.80 | 3 4.15/3.70/3.35
```

Genuine scorer disagreement on the winner, no dominance anywhere. Escalated to the owner, not
overridden — the same shape as issue #870's round-1 gate.

**OWNER RULING (turn 19): Option 2 (sentinel-gated, age-only sweep), reshaped to archive rather
than delete.**

### Binding constraints this gate imposes on the implementation

1.  **Archive, never delete — the reshape is the point of this ruling.** Both critics
    independently found that all three options as briefed `unlink` event files, while this repo
    already has an archive-not-delete lifecycle for **this exact file class**:
    `scripts/lib/hook-event-triage.ts`'s `archiveConsumedFiles` renames consumed hook-event files
    into `.blackhole/archive/hook-events-<ts>/` and never deletes. Shipping deletion would
    introduce a second, inconsistent lifecycle for one artifact type (`V-INT-01`/`V-INT-03`).
    Reuse that rename-to-archive shape with an age trigger swapped in — do not reinvent it
    (`V-INT-02`).
2.  **This is also what makes the TOCTOU race benign, and that is why it is binding rather than
    cosmetic.** All three options gate the sweep on a non-atomic "`.blackhole/config.json`
    absent" check, so a campaign bootstrap writing that file between the check and the sweep can
    catch pre-campaign events that Triage would otherwise have ingested. Under deletion that race
    is unrecoverable data loss; under archive-to-`.blackhole/archive/` it is recoverable and
    inspectable. Do not "optimize" the archive back into a delete.
3.  **One tunable only.** Age/retention window, and nothing else. Option 3's second knob (hard
    file cap) is deliberately not adopted: critic B's objection is that it becomes dead
    configuration nobody revisits, and the burst scenario it defends is bounded anyway once
    sweeping archives rather than destroys.
4.  **Sentinel-gated, not per-write.** The trigger is an O(1) sentinel-mtime check, not a
    `readdir`+sort on every call. `recordEvent` now fires on essentially **every** Bash / Write /
    Edit call in a co-installed session (confirmed live at `validate-bash-command.js`:49-63 and
    `validate-file-changes.js`:61 — it is called unconditionally once `shouldDeferToMercure()` is
    true, not only on pattern-matched calls), so per-write eviction would put permanent latency on
    the hottest hook path and would spam stderr on every subsequent call under a persistent
    permissions failure instead of once daily.
5.  **Persist the sentinel only after the sweep completes**, so a process killed mid-sweep
    self-heals on the next attempt rather than recording the work as done.
6.  **Do not restate the problem as disk growth.** Live math: `MAX_DETAIL_CHARS = 300` bounds each
    event to a few hundred bytes to ~2KB, so disk reaches only tens of MB per **year** even at
    heavy use. The real constraint is directory-**entry** count (`readdir`/glob cost on a flat
    directory of tens of thousands of small files). Frame the plan, the code comments and the
    retention default around entry count; a byte-cap framing would justify machinery this ruling
    deliberately declines.

### Recorded, deliberately not adopted

A **SessionStart-hook** trigger shape — genuinely self-triggering with zero added latency on the
Bash/Write/Edit hot path — was absent from the option space entirely, so the hot-path-vs-cadence
trade-off was only ever explored inside the PreToolUse design space. Confirmed live that no
SessionStart hook exists under `templates/hooks/`, making it real net-new work rather than a free
win. Not adopted here; worth revisiting if the sentinel-gated approach proves noisy in practice.
