---
issue: #969
plan_base_commit: 104fd5f6b9a7994ccc280208900d3db1119634ae
track: design
decision_type: architecture-choice
---

# Design Note - Issue #969

## Requirements Framing

**Origin.** Follow-up from issue #870, carved out explicitly rather than absorbed into that
plan: `.blackhole/plans/issue-870-design.md` § 9 "Gate — round 2 verdict (turn 19)", finding 4
("Stale-registration exposure is unresolved and shared by A and A-prime ... File as a follow-up
rather than pretending the design resolves it."). Router confirms: `task_type: bugfix`,
`needs_design: true` (confidence 75 — at threshold), `security_review_required: true`
(confidence 75, "explicitly addresses a stale-plugin-cache containment gap, a
security-adjacent follow-up to #870"), `plan_mode: quick` (confidence 40, below threshold —
cautious default pending this gate).

**The gap, precisely.** `shouldDeferToMercure` (`templates/hooks/pretooluse/utils/
sibling-plugin-guard.js:27-64`) currently defers to a sibling mercure plugin's own PreToolUse
hook on three conditions: (1) a key in `~/.claude/plugins/installed_plugins.json` whose
`@`-split first segment is `mercure`, (2) the calling repo resolves to a real git main clone,
(3) that main clone has no `.blackhole/config.json`. None of the three verify that mercure's
*actual installed hook code* is present and functional — a **registration** check only. The
ADR-030/issue #800 failure class (plugin cache is version-keyed, not content-addressed; three
merged hook fixes shipped inert to an installed copy for weeks while both it and the repo build
reported an identical version string) means a registered-but-broken mercure install reads as
"mercure present," blackhole stands down, and — per issue #870's own Elevation-of-Privilege
threat row — **no functioning validator backstops the deferred call at all**.

**Binding constraints inherited from #870 (do not contradict)**:
- The defer condition's fail-closed-toward-**not**-deferring discipline (module docstring,
  `sibling-plugin-guard.js:11-16`) is unconditional and this design extends it, never relaxes
  it: any new ambiguity this health check introduces (unreadable manifest, malformed JSON,
  unresolvable command string) must resolve to **stay active**, exactly like the three existing
  ambiguity branches.
- The `.blackhole/hook-events/` defer record is **human-greppable only**. Orchestrator Triage is
  its sole existing consumer and only runs while `.blackhole/config.json` is present, which is
  mutually exclusive with the defer condition by construction. This design does not touch the
  defer *effect* (`recordEvent` + `allowSilently()` in the two validator `main()`s) at all — only
  the *predicate* `shouldDeferToMercure` evaluates before reaching that effect. No plan, code
  comment, or doc produced from this design may claim the health check makes these events
  Triage-ingested or otherwise monitored — that would be exactly the `V-UNFALSIFIABLE-01` shape
  issue #870 already fenced off.
- **Explicit non-goal, confirmed impossible, not merely deferred**: no hook can observe a
  sibling hook's own per-call decision outcome — "hooks run in parallel with no aggregated-
  decision indicator exposed" (`documentation/investigations/
  research-cross-plugin-hook-denial-visibility.md`, verified 2026-09-06 against the primary
  Claude Code hooks doc and corroborating sources). This design's whole reachable target is
  **pre-flight** health (does mercure's own hook artifact exist and look intact *before* the
  call), never runtime verification that mercure's hook actually ran or actually vetoed anything
  for this specific call — that channel does not exist on this platform.

**Proportionality, as the issue itself frames it**: "it needs its own design pass on how much
verification is proportionate before every Bash/Write/Edit call." This gate runs on the hot path
of every interactive Bash/Write/Edit call in a co-install session (bounded by the hook's own
5s `timeout` in `hooks.json`), and each hook invocation is a fresh `bun run` subprocess with no
cross-call cache (`hook-event-log.js:311-319`'s module-scope-per-process note) — so "proportionate"
here means bounded, synchronous, read-only filesystem I/O only. No `require()`/`eval()` of the
sibling plugin's own code (that would trade a detection gap for a real code-execution risk,
categorically worse), no network, no subprocess spawn.

## Options + Trade-off Matrix

Decision type: **`architecture-choice`** (`design-rubric.md`) — this replaces the trust
mechanism that decides whether blackhole's own containment stands down, not a data-model or
library choice. Fixed columns/weights: Risk (30), Maintainability (25), Complexity (20),
Reversibility (15), Consistency-with-existing-pattern (10).

**Option A — Manifest-resolved health check.** Read `<installPath>/hooks/hooks.json` (the
Claude Code **platform's own** plugin-hook manifest — confirmed against blackhole's own compiled
`plugins/blackhole-claude/hooks/hooks.json`, a platform convention every installed plugin must
ship to register hooks at all, not a mercure-internal choice). Parse its `hooks.PreToolUse[]`
entries, substitute `${CLAUDE_PLUGIN_ROOT}` → `installPath` in each `command` string, extract the
script-path token (first `.js`/`.ts`/`.mjs`-suffixed argument), and `fs.statSync` it for
existence + non-zero size. Healthy only when the manifest parses, at least one PreToolUse entry
resolves, and every resolved script stats non-empty.

**Option B — Shallow manifest-presence check.** Confirm `<installPath>/hooks/hooks.json` exists,
parses as JSON, and declares at least one `hooks.PreToolUse[]` entry — no path resolution, no
stat on the referenced script.

**Option C — Hardcoded mirrored-path check.** Skip manifest parsing; assume mercure's on-disk
hook layout mirrors blackhole's own convention (`hooks/validate-bash-command.js`,
`hooks/validate-file-changes.js` directly under `installPath`) and `fs.statSync` those two paths
directly.

**Option D — Baseline: no change (registration-only, status quo).** Included per this repo's own
precedent (issue #870's design note included an analogous zero-effort baseline) as the bar the
real options must beat, not a genuine candidate.

**Primary's provisional trade-off matrix** (1-5 scale, `design-rubric.md` anchors — drafted
before blind critics; the orchestrator runs those out-of-band, see Adversarial Evaluation below):

| Option | Risk (30) | Maintainability (25) | Complexity (20) | Reversibility (15) | Consistency (10) | Weighted total |
|---|---|---|---|---|---|---|
| A | 5 | 4 | 2 | 5 | 4 | **4.05** |
| B | 2 | 4 | 4 | 5 | 4 | 3.55 |
| C | 3 | 2 | 5 | 5 | 2 | 3.35 |
| D | 1 | 5 | 5 | 5 | 3 | 3.60 |

Primary's provisional Chosen: **Option A**. Margin over runner-up (D, 3.60):
(4.05 − 3.60) / 4.05 = **11.1%** — this does **not** clear the 30% dominance threshold
(`autonomy.design_dominance_delta`) on the primary's own scoring alone. Stated plainly rather
than smoothed over: B and C, the two options that add real complexity without closing the
issue's actual target gap, score *below* the do-nothing baseline once Complexity/Maintainability/
Consistency costs are weighed against their thin Risk gain — B in particular does not detect the
#800 failure class at all (a stale/broken script under an untouched, still-valid `hooks.json`
reads identically to a healthy one under Option B). Only A clears the baseline, and its own
margin is thin — exactly the kind of close call blind critics exist to pressure-test, not a
rubber-stamped foregone conclusion.

**Why B is weaker than it looks**: the #800 incident's actual failure mode was stale/broken
*script content* under an untouched, still-parseable `hooks.json` — the manifest is a routing
table, not the artifact that broke. B verifies the routing table exists; it does not verify what
the table points to still exists. It closes "mercure plugin dir deleted or corrupted wholesale,"
a narrower and rarer failure than #800's documented one.

**Why C is riskier than "simplest, so safest"**: a hardcoded path guess that happens to be wrong
(mercure restructures its own `hooks/` layout independently — a repo blackhole has no visibility
into and no coordination channel with) does not fail loudly; it silently stats a nonexistent (or,
worse, an unrelated but coincidentally non-empty) path, either falsely reading "unhealthy" (safe
direction, but a false alarm that makes blackhole never defer at all — defeating #870's redundant-
validator-avoidance goal) or falsely reading "healthy" via a coincidental hit (the exact false
positive this issue exists to prevent). C also violates this file's own established idiom —
`readScratchpadDir` and its siblings in `hook-event-log.js` read an authoritative declared source
and fail closed on absence/ambiguity, never assume an un-declared convention holds.

## Adversarial Evaluation

**Not run by the primary — critics-pending, out-of-band by design.** Per this issue's explicit
routing (turn-19 instruction, mirroring the orchestrator's own correction to a planner earlier
this session): the primary MUST NOT self-score blind critics or fabricate critic JSON to compute
a `design-aggregate.ts` verdict. `V-UNFALSIFIABLE-01`'s exact shape — the party producing a
control's input must not be the party the control checks — applies directly: the primary is the
scorer whose own dominance margin is thin (11.1%, see above), so self-certifying the second and
third scorers would be circular.

The orchestrator spawns 2 independent `planner` invocations, blind to this note's provisional
Chosen field (stripped per `planner.md` §4.3), each receiving the Options list above and the
`architecture-choice` rubric, returning the `worker-schemas.md` § Design Track Critic JSON shape
(`per_option_scores`, `findings` tagged `discriminating`/`domain-inherent`, `adr_citations`).
`scripts/design-aggregate.ts` then computes the real verdict from the primary's matrix above plus
both critics' JSON plus this note's Refactoring Impact Analysis (below) — never a verdict this
note asserts on its own authority.

Open questions worth flagging for the critics explicitly, since they bear directly on where A's
thin margin could flip:
1. Is the command-string path-extraction heuristic in Option A (first `.js`/`.ts`/`.mjs` token)
   robust enough, or does its failure-to-parse rate in practice collapse Option A toward Option
   B's weaker coverage on any command shape mercure might plausibly use (a `sh -c` wrapper, a
   `node --loader` prefix, an env-var-prefixed invocation)?
2. Does Option A's Complexity cost (score 2, the primary's own lowest mark on the matrix) in fact
   dominate its Risk gain once weighed at `architecture-choice`'s 30/20 Risk/Complexity split, or
   is the primary underweighting Complexity's downstream maintenance cost?
3. Is there a fourth option — e.g., a byte-for-byte content hash comparison against a value
   recorded at mercure's own `installedAt`/`lastUpdated` timestamp in `installed_plugins.json` —
   that the primary did not consider and that dominates A?

## Component Decomposition

Genuinely multi-component: this introduces a boundary between two distinct responsibilities that
today live in one function. `shouldDeferToMercure` currently does everything itself (read
registration, resolve main-clone, stat config presence). The chosen direction (Option A) adds a
*health-verification* responsibility that has its own I/O surface (manifest read, JSON parse,
path resolution, script stat) and its own independent failure modes — extracting it into a
sibling module keeps `sibling-plugin-guard.js` as pure orchestration of three boolean gates
(registration / health / non-campaign-session) rather than growing it into a second responsibility
inline.

```mermaid
flowchart TD
    A["validate-bash-command.js / validate-file-changes.js<br/>main()"] --> B["sibling-plugin-guard.js<br/>shouldDeferToMercure(cwd)"]
    B --> C{"installed_plugins.json<br/>has mercure@* key?"}
    C -- no --> Z["false — stay active"]
    C -- yes --> D["sibling-plugin-health.js (new)<br/>isPluginHealthy(installPath)"]
    D --> E{"hooks/hooks.json<br/>reads + parses?"}
    E -- no / ambiguous --> Z
    E -- yes --> F{"resolved script(s)<br/>exist + non-empty?"}
    F -- no / ambiguous --> Z
    F -- yes --> G{"mainCloneRoot(cwd)<br/>resolves?"}
    G -- no --> Z
    G -- yes --> H{".blackhole/config.json<br/>present?"}
    H -- yes --> Z
    H -- no --> Y["true — defer to mercure"]
```

New module: `templates/hooks/pretooluse/utils/sibling-plugin-health.js`, exporting a single
`isPluginHealthy(installPath): boolean` — same shape and same fail-closed-on-ambiguity contract
as every other predicate in this file family, importable in isolation for unit tests without
pulling in the registration/config-presence legs.

## Design Principles Validation

| Axis | Score | Justification |
|---|---|---|
| SRP | ✓ | Health verification (new I/O surface, new failure modes) moves to its own module; `shouldDeferToMercure` stays a pure composition of three boolean gates, unchanged in shape. |
| OCP | ✓ | `shouldDeferToMercure(cwd): boolean`'s external contract is unchanged — both call sites (`validate-bash-command.js:49`, `validate-file-changes.js:61`) need zero edits; the health leg is added *inside* the existing function body / its new helper, not by widening the public surface. |
| DRY | ✓ | Reuses the existing read-and-validate-or-null idiom (`hook-event-log.js`'s `readScratchpadDir`) rather than inventing a new validation shape; reuses `fs`/`path` primitives already imported the same way throughout this file family. |
| KISS | ~ | Contestable, not clean — Option A's Complexity score (2/5, the primary's own lowest mark) is a real cost from manifest parsing + heuristic path extraction. The issue's own text ("needs its own design pass on how much verification is proportionate") anticipates exactly this tension; the primary judges it worth paying because B/C's simpler shapes score below the do-nothing baseline (see matrix), but this is precisely the axis blind critics should pressure most. |
| YAGNI | ✓ | Scoped to `PreToolUse` entries only (the one event type these two validators care about) — no speculative generalization to `PostToolUse`/`Stop`/other hook events mercure's manifest might also declare. |
| Pattern check | ✓ | Extends the existing fail-closed-on-ambiguity idiom already governing every other branch in this file; introduces no new decision framework. |

## Refactoring Impact Analysis

Every consumer of `shouldDeferToMercure` / `sibling-plugin-guard.js`, found by direct grep
(`grep -rn "shouldDeferToMercure\|sibling-plugin-guard"`), scoped to source (excluding generated
dist trees, which are TRANSPARENT by construction — see below):

| Consumer | Classification | Note |
|---|---|---|
| `templates/hooks/pretooluse/validate-bash-command.js:18,49` | TRANSPARENT | Calls `shouldDeferToMercure(cwd): boolean`; contract unchanged, only the function's internal logic gains a 4th (health) condition. No edit needed at this call site itself. |
| `templates/hooks/pretooluse/validate-file-changes.js:18,61` | TRANSPARENT | Same. |
| `templates/hooks/pretooluse/utils/hook-event-log.js` | TRANSPARENT | `sibling-plugin-guard.js` already imports `mainCloneRoot` from here; the new health module adds no new dependency *on* this file, and nothing here depends on the guard. |
| `scripts/lib/test-fixtures.ts:297-305` (`writeInstalledPlugins`) | BREAKING (fixture) | Stubs every plugin entry with `installPath: '/fake/path'` — no real `hooks.json` exists there. Every existing #870 "defer" test path will silently degrade from `true` (defer) to `false` (stay-active, health check finds no manifest at `/fake/path`) once the health leg lands, unless this fixture also lays down a matching healthy `hooks.json` + non-empty script (or a sibling `writeHealthyMercurePlugin`-style helper is added). Must be caught by the TDD baseline task, not discovered at review time. |
| `scripts/hooks-validate-bash.test.ts` (#870 describe block, `~3638` onward) | BREAKING (fixture-dependent) | Every "defer" assertion in this block currently relies on `writeInstalledPlugins`'s `/fake/path` stub reading as healthy under registration-only detection; each needs either the fixture fix above or an explicit unhealthy-vs-healthy pair of new tests. |
| `scripts/hooks-validate-file.test.ts:1284-1470ish` (`#870` describe block) | BREAKING (fixture-dependent) | Same, mirrored for the Write\|Edit validator per that file's own comment ("mirrored from hooks-validate-bash.test.ts"). |
| `templates/hooks/pretooluse/README.md` § "Sibling mercure defer (issue #870)" | DEPRECATION (doc) | States the "three-condition contract" explicitly; needs a fourth bullet (health) in the same diff — stale prose here is exactly the kind of doc drift `V-DOC-01`/`V-DOCFACT-01` exist to catch. |
| `src/references/hook-schemas.md:122` (defer-tier paragraph) | DEPRECATION (doc) | Same three-condition restatement (`"when a sibling mercure plugin is registered ... and the calling repo's main clone has no .blackhole/config.json"`); needs the health condition folded in. |
| `sibling-plugin-guard.js`'s own module docstring (lines 5-17, 24-26) | DEPRECATION (doc, same file being edited) | "Three-condition contract" phrasing lives here too; trivially kept in sync since it is edited in the same diff as the logic it describes. |
| Generated dist trees (`.claude/hooks/`, `.agents/build/hooks/`, `plugins/*/hooks/`, `skills/*/`, `codex-*`) | TRANSPARENT | Regenerated wholesale by `bun run build` from `templates/hooks/pretooluse/` per `scripts/lib/build/trees.ts:22-30` — never hand-edited; not a plan-time touch path, cited via the standard "plus all generated dist trees per `scripts/lib/build/targets.ts`" convention. |
| `package.json` `version` | BLOCKING (release gate, not a code consumer) | Any diff touching `templates/hooks/**` requires a version bump in the same diff (`V-PLUGIN-01`, BLOCK) — read live at implement time, never a hardcoded target (see #870/#907's rebase-voided-the-bump incident this session already hit once). |

7 non-transparent consumers total (2 test files + their shared fixture, 3 docs, 1 release gate) —
above the 3-consumer threshold that would trigger a `## Dependency Blast-Radius` section on a
Standard-track plan; recorded here in full since Design Track's own Refactoring Impact Analysis
subsection already is that section for this track.

## Assumption Audit

| # | Assumption | Mark | Note |
|---|---|---|---|
| 1 | The Claude Code plugin `hooks/hooks.json` manifest shape (`{"hooks":{"PreToolUse":[{"matcher":...,"hooks":[{"type":"command","command":"...","timeout":N}]}]}}`) is a stable, platform-owned convention every installed plugin — mercure included — must ship to register hooks at all. | ✓ | Directly observed in this repo's own compiled `plugins/blackhole-claude/hooks/hooks.json`; the shape is required by the platform's plugin-installation mechanism itself, not a mercure-internal choice — a materially safer coupling than guessing mercure's own file layout (Option C). |
| 2 | mercure's own `hooks.json` `command` string is of an extractable shape (a `.js`/`.ts`/`.mjs`-suffixed path token findable in the string, e.g. `bun run ${CLAUDE_PLUGIN_ROOT}/hooks/validate-bash-command.js`). | ~ | Contestable — mercure is not installed in this environment (confirmed: no `mercure@*` key in this workstation's live `installed_plugins.json`), so this is inferred from the platform convention and this repo's own mirrored structure, not independently verified against mercure's actual manifest. A parse/extraction failure must fail closed toward "unhealthy" (stay active) per the binding discipline above — the failure mode is safe-directional, not silent, but it could make Option A degrade toward Option B's weaker coverage on an unanticipated command shape (see Adversarial Evaluation question 1). |
| 3 | A resolved script file existing on disk and non-empty (byte count > 0) is a sufficient proxy for "the hook will actually run correctly." | ~ | Contestable by construction — a non-empty file could still be truncated mid-write or syntactically broken. Deliberately not closed further: `require()`-loading or syntax-checking a foreign plugin's own code from inside blackhole's PreToolUse hook would trade a detection gap for a real code-execution risk, which is categorically worse than the gap being closed. This is the proportionality floor the issue itself asks for, not an oversight. |
| 4 | Reading a co-installed plugin's cache directory (`installPath`, sourced from `installed_plugins.json`) from blackhole's own hook process carries no materially different trust/security posture than the registration-only read already performed today. | ✓ | Both are read-only `fs.readFileSync`/`fs.statSync` calls against the same `~/.claude/plugins/` tree, no code execution, no privilege change — adding a `hooks.json` read and a stat call does not cross a new trust boundary. |
| 5 | `scripts/lib/test-fixtures.ts`'s `writeInstalledPlugins` and the two `#870` test blocks in `scripts/hooks-validate-bash.test.ts` / `scripts/hooks-validate-file.test.ts` are in-scope touch paths for this issue, not out of scope. | ✓ | Confirmed by direct grep (Refactoring Impact Analysis, above) — the router's suggested touch paths omitted all three; this design note corrects that omission before it reaches a Quick/Standard plan. |
| 6 | Health-check failure (unreadable manifest, malformed JSON, unresolvable path, missing/empty script) must fail closed toward NOT deferring (stay active), mirroring every other ambiguity branch already in `shouldDeferToMercure`. | ✓ | Directly inherited from #870's binding, already-ruled-on discipline (module docstring lines 11-16) — this design extends the existing posture, it does not introduce a new judgment call. |

## Gate

### What the owner needs to decide (R-003 executive summary)

**What.** Whether blackhole's sibling-mercure defer check (`shouldDeferToMercure`) should stop
trusting mercure's mere *registration* in `installed_plugins.json` and instead verify mercure's
*actual installed hook artifact* is present and non-empty before standing down — and, if so,
which of the three candidate verification depths (manifest-resolved health check / shallow
manifest-presence check / hardcoded mirrored-path check) to build.

**Why.** Router `needs_design: true` at confidence 75 (at-threshold) plus
`security_review_required: true` (confidence 75) — this issue directly targets a residual
Elevation-of-Privilege gap issue #870's own threat model named and explicitly declined to close
("File as a follow-up rather than pretending the design resolves it"). The primary's own
provisional scoring margin for its Chosen option (Option A, 11.1%) does not clear the 30%
dominance threshold, so this is not a rubber-stamp case — the orchestrator's blind-critic round
is a substantive check, not a formality.

**Evidence.** `.blackhole/plans/issue-870-design.md` § 9 (round-2 verdict, finding 4, the origin
of this issue); `templates/hooks/pretooluse/utils/sibling-plugin-guard.js:27-64` (the predicate
being extended); `templates/hooks/pretooluse/README.md` § "The cache is version-keyed, not
content-addressed" (the ADR-030/#800 failure class this closes exposure to); this note's Options
+ Trade-off Matrix and Refactoring Impact Analysis sections above.

**Per-option consequence.**
- **Option A (manifest-resolved, primary's Chosen)** — closes the real #800-shaped gap (a
  registered-but-broken script now reads as unhealthy); costs the most implementation and
  maintenance complexity (command-string parsing heuristic, weakest Design Principles Validation
  mark at KISS) and touches the most files (7 non-transparent consumers, see Refactoring Impact
  Analysis). If wrong: the heuristic misparses an unanticipated mercure command shape and the
  check silently degrades toward Option B's weaker coverage — safe-directional (fails closed to
  stay-active) but not the intended improvement.
- **Option B (shallow manifest-presence)** — cheapest of the two real detection options, but
  does **not** detect the #800 failure class this issue exists to close (a stale/broken script
  under an untouched, still-parseable manifest reads as healthy) — scores below even the
  do-nothing baseline in the primary's matrix. Choosing B would close the issue nominally without
  closing the gap it names.
- **Option C (hardcoded mirrored path)** — simplest to implement, but couples to an
  **unverified, undeclared** assumption about mercure's own file layout with no coordination
  channel to catch drift; carries the risk of a coincidental false-positive "healthy" read that
  Option A's manifest-derived resolution does not. Scores lowest of the three real options.
- **Option D (do nothing)** — leaves the Elevation-of-Privilege gap issue #870 already flagged
  fully open; zero implementation cost, zero risk of a new false reading, but the issue stays
  unresolved and the residual gap stays invisible until another incident like #800 surfaces it
  again.

### Verdict

```
status: blocked
design_verdict: critics-pending
```

Not run against `scripts/design-aggregate.ts` by this primary invocation — per this issue's
explicit routing instruction and the binding `V-UNFALSIFIABLE-01` discipline, the primary must
not self-certify this gate by scoring its own blind critics or fabricating their JSON. The
orchestrator dispatches 2 independent `planner` critic invocations out-of-band (blind to this
note's provisional Chosen field), and `scripts/design-aggregate.ts` computes the real verdict
from the primary's matrix above plus both critics' returned JSON plus the Refactoring Impact
Analysis rows. No ADR or `documentation/decisions/INDEX.md` row is staged by this invocation —
per `planner.md` §4.8, staging happens only on a `status: "ready"` verdict from that script or an
explicit `resume_context: design_approved` promotion, neither of which applies to this blocked,
critics-pending state.

---

## Gate — blind-critic verdict and owner ruling (turn 19)

`scripts/design-aggregate.ts` over the primary plus two blind critics (`mercure:x-architect`,
mutually blind, blind to the primary; briefs at `.blackhole/plans/issue-969-aggregate-input.json`):

```
status: blocked   winner: null   reasons: [dominance, breaking-consumer]
  primary  -> A  margin 11.11%
  critic_a -> A  margin  4.23%
  critic_b -> A  margin  0.00%   (A and B exactly tied)
weighted:  A 4.05/3.55/3.77 | B 3.55/3.40/3.77 | C 3.35/2.65/2.77 | D 3.60/3.20/3.35
```

The winner is **unanimous** (all three scorers chose A) but no scorer clears the 30% dominance
delta, and a BREAKING consumer exists. Escalated to the owner rather than auto-overridden — unlike
issue #907 (dominance-only, unanimous, clean), this carries a CRITICAL finding against the entire
option set.

**OWNER RULING (turn 19): ship Option A as an honest partial fix.**

### Binding constraints this gate imposes on the implementation

1.  **Scope the claim precisely — this is the load-bearing constraint.** Both critics
    independently found that **none of A/B/C detect the ADR-030/#800 stale-cache class** that
    motivates this issue: a file-exists or manifest-declares check cannot distinguish
    correctly-patched code from three-months-stale code, which is exactly the #800 shape. What
    Option A genuinely closes is the narrower **manifest-declared-but-script-missing** layer that
    the status quo leaves open. No code comment, docstring, ADR, plan, PR body or issue comment
    may describe this change as closing the #800 / stale-cache class. Such a claim is a control
    that cannot fire — `V-UNFALSIFIABLE-01`, BLOCK.
2.  **Reuse `extractCommandPath`, do not write a second one.**
    `scripts/lib/hook-sources.ts`'s `extractCommandPath` (ADR-044 / issue #912) already extracts a
    script path from a hook command string, and `enumeratePluginCacheSources` already walks
    `installed_plugins.json` `installPath` rows and `hooks.PreToolUse[]` entries. Option A as
    briefed described fresh parsing logic; two independent regexes for one job will drift
    (`V-INT-02`). Note the existing helper lacks the `.mjs` support Option A assumes, so this
    means **extending** the shared helper, not copying it.
3.  **Fix the test fixture BEFORE the health leg lands.**
    `scripts/lib/test-fixtures.ts`'s `writeInstalledPlugins` (≈:297-305) stubs
    `installPath: '/fake/path'` for every plugin row, with no real `hooks.json` there. Landing any
    health check silently flips every existing issue-#870 defer-path assertion in
    `hooks-validate-bash.test.ts` / `hooks-validate-file.test.ts` from defer to stay-active — the
    tests keep **passing** while asserting the opposite of what they were written to assert
    (`V-TEST-11`). Extend the fixture first, then re-verify the #870 defer tests red-before-green
    against it.
4.  **Resolve the `installed_plugins.json` row ambiguity.** That file stores an **array** of
    scope-differentiated rows per key (user vs project + `projectPath`), not one `installPath`.
    Reuse `hook-sources.ts`'s existing scope/`projectPath` filtering rather than picking a row
    arbitrarily; picking wrong risks reading a stale project-scope leftover.
5.  **Fail closed toward staying active.** Any probe failure — unreadable/malformed/partially
    written manifest, missing `installPath`, resolution error — means blackhole does NOT defer.
    Standing down when mercure is broken is a silent total loss of containment; staying active
    when mercure is healthy is merely redundant.

### Recorded for the record, not actioned here

Critic B observed that the fixed rubric flatters the do-nothing baseline: Risk carries 30 of 100
points while Complexity + Reversibility + Consistency + Maintainability let a no-op score near-max
on the other 70, so D lands within ~0.35 of A despite leaving a diagnosed, security-adjacent gap
fully open. Noted as a property of `design-rubric.md`'s `architecture-choice` weights, not
re-weighted mid-decision.

Follow-up to file: the undetectable stale-cache class itself (version/content-hash comparison
against the installed manifest), which is out of scope for Option A by construction.
